-- Apply after add_company_logo_discovery.sql. Separate mandatory provider
-- delays from ordinary backoff, even after the last automatic retry.
ALTER TABLE public.company_logo_resolutions ADD COLUMN IF NOT EXISTS provider_retry_at TIMESTAMPTZ;

-- Recheck eligibility between provider requests and before publishing a result.
CREATE OR REPLACE FUNCTION public.can_continue_company_logo_resolution(
  p_user_id UUID, p_company_id UUID, p_claim_token UUID, p_expected_revision INTEGER,
  p_now TIMESTAMPTZ
) RETURNS BOOLEAN
LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.companies c
    JOIN public.company_logo_resolutions r ON r.company_id = c.id AND r.user_id = c.user_id
    JOIN public.job_companies jc ON jc.company_id = c.id AND jc.user_id = c.user_id
    JOIN public.jobs j ON j.id = jc.job_id AND j.user_id = jc.user_id
    LEFT JOIN public.company_logo_preferences p ON p.user_id = c.user_id
    WHERE c.user_id = p_user_id AND c.id = p_company_id AND c.revision = p_expected_revision
      AND c.logo_mode = 'automatic' AND c.review_state = 'none'
      AND r.claim_token = p_claim_token AND r.claim_expires_at > p_now
      AND (p.user_id IS NULL OR p.automatic_lookup_enabled)
      AND NOT jc.needs_review
      AND jc.normalized_company_name_snapshot = public.normalize_company_name(COALESCE(j.company, ''))
  );
$$;
REVOKE ALL ON FUNCTION public.can_continue_company_logo_resolution(UUID, UUID, UUID, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_continue_company_logo_resolution(UUID, UUID, UUID, INTEGER, TIMESTAMPTZ)
  TO service_role;

CREATE OR REPLACE FUNCTION public.reserve_company_logo_followup(
  p_user_id UUID, p_company_id UUID, p_claim_token UUID, p_expected_revision INTEGER,
  p_provider TEXT, p_monthly_call_limit INTEGER, p_now TIMESTAMPTZ
) RETURNS TABLE (allowed BOOLEAN, retry_at TIMESTAMPTZ, pause_reason TEXT)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  IF NOT public.can_continue_company_logo_resolution(
    p_user_id, p_company_id, p_claim_token, p_expected_revision, p_now
  ) THEN
    RETURN QUERY SELECT FALSE, NULL::TIMESTAMPTZ, 'disabled'::TEXT;
    RETURN;
  END IF;
  RETURN QUERY SELECT * FROM public.reserve_company_logo_provider_call(p_provider, p_monthly_call_limit, p_now);
END;
$$;
REVOKE ALL ON FUNCTION public.reserve_company_logo_followup(UUID, UUID, UUID, INTEGER, TEXT, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_company_logo_followup(UUID, UUID, UUID, INTEGER, TEXT, INTEGER, TIMESTAMPTZ)
  TO service_role;

CREATE OR REPLACE FUNCTION public.release_company_logo_claim(
  p_user_id UUID,
  p_company_id UUID,
  p_claim_token UUID,
  p_outcome TEXT,
  p_error_code TEXT DEFAULT NULL,
  p_retry_after_seconds INTEGER DEFAULT NULL,
  p_provider TEXT DEFAULT 'logo_dev',
  p_pause_provider_reason TEXT DEFAULT NULL,
  p_pause_until TIMESTAMPTZ DEFAULT NULL,
  p_count_provider_call BOOLEAN DEFAULT FALSE,
  p_staged_object_path TEXT DEFAULT NULL,
  p_now TIMESTAMPTZ DEFAULT NOW(),
  p_candidates JSONB DEFAULT '[]'::jsonb,
  p_expected_revision INTEGER DEFAULT NULL
)
RETURNS TABLE (
  outcome TEXT,
  retry_at TIMESTAMPTZ,
  attempt_count INTEGER,
  company_revision INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res public.company_logo_resolutions%ROWTYPE;
  v_company public.companies%ROWTYPE;
  v_owns_claim BOOLEAN := FALSE;
  v_next_attempts INTEGER := 0;
  v_next_eligible TIMESTAMPTZ := NULL;
  v_provider_delay TIMESTAMPTZ := NULL;
  v_clean_candidates JSONB := '[]'::jsonb;
  v_current_revision INTEGER := NULL;
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('missing', 'deferred', 'disabled', 'ambiguous') THEN
    RAISE EXCEPTION 'invalid_outcome' USING ERRCODE = '22023';
  END IF;

  IF p_provider IS NULL OR p_provider NOT IN ('logo_dev', 'hunter') THEN
    RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('company_logo_resolution:' || p_user_id::TEXT, 0)
  );

  IF p_staged_object_path IS NOT NULL THEN
    INSERT INTO public.company_logo_storage_cleanup_queue (bucket_id, object_path, user_id, company_id)
    VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
    ON CONFLICT (object_path) DO NOTHING;
  END IF;

  SELECT c.*
  INTO v_company
  FROM public.companies AS c
  WHERE c.id = p_company_id
    AND c.user_id = p_user_id
  FOR UPDATE;

  v_current_revision := v_company.revision;

  SELECT r.*
  INTO v_res
  FROM public.company_logo_resolutions AS r
  WHERE r.company_id = p_company_id
    AND r.user_id = p_user_id
  FOR UPDATE;

  v_owns_claim := FOUND AND p_claim_token IS NOT NULL AND v_res.claim_token IS NOT DISTINCT FROM p_claim_token;

  PERFORM public.finish_company_logo_provider_call(
    p_provider, NOT v_owns_claim OR p_count_provider_call,
    p_pause_provider_reason, p_pause_until, p_now
  );

  IF NOT v_owns_claim THEN
    RETURN QUERY
    SELECT 'disabled'::TEXT, NULL::TIMESTAMPTZ, COALESCE(v_res.attempt_count, 0), v_current_revision;
    RETURN;
  END IF;

  IF NOT public.can_continue_company_logo_resolution(
    p_user_id, p_company_id, p_claim_token, COALESCE(p_expected_revision, v_current_revision), p_now
  ) THEN
    UPDATE public.company_logo_resolutions
    SET claim_token = NULL, claim_expires_at = NULL
    WHERE company_id = p_company_id AND user_id = p_user_id;

    RETURN QUERY
    SELECT 'disabled'::TEXT, NULL::TIMESTAMPTZ, v_res.attempt_count, v_current_revision;
    RETURN;
  END IF;

  IF p_retry_after_seconds IS NOT NULL AND p_retry_after_seconds > 0 THEN
    v_provider_delay := p_now + pg_catalog.make_interval(secs => p_retry_after_seconds);
  END IF;

  IF p_outcome = 'ambiguous' THEN
    v_clean_candidates := public.sanitize_company_logo_candidates(p_candidates);
    v_next_attempts := 0;
    v_next_eligible := NULL;

    IF v_company.domain_provenance IS NULL
       OR v_company.domain_provenance NOT IN ('user_confirmed', 'candidate_confirmed') THEN
      UPDATE public.companies AS c
      SET
        review_state = 'ambiguous',
        revision = c.revision + 1
      WHERE c.id = p_company_id
        AND c.user_id = p_user_id
      RETURNING c.revision INTO v_current_revision;
    ELSE
      -- Stale company revision or confirmed domain: do not mark ambiguous.
      UPDATE public.company_logo_resolutions
      SET
        claim_token = NULL,
        claim_expires_at = NULL
      WHERE company_id = p_company_id
        AND user_id = p_user_id;

      RETURN QUERY
      SELECT 'deferred'::TEXT, NULL::TIMESTAMPTZ, v_res.attempt_count, v_current_revision;
      RETURN;
    END IF;
  ELSIF p_outcome = 'missing' THEN
    v_next_attempts := 0;
    v_next_eligible := GREATEST(p_now + interval '30 days', COALESCE(v_provider_delay, p_now + interval '30 days'));
  ELSIF p_outcome = 'disabled' THEN
    v_next_attempts := v_res.attempt_count;
    v_next_eligible := NULL;
  ELSIF p_pause_provider_reason IS NOT NULL THEN
    v_next_attempts := v_res.attempt_count;
    v_next_eligible := COALESCE(p_pause_until, v_provider_delay, p_now + interval '15 minutes');
  ELSE
    v_next_attempts := v_res.attempt_count + 1;
    IF v_next_attempts = 1 THEN
      v_next_eligible := p_now + interval '15 minutes';
    ELSIF v_next_attempts = 2 THEN
      v_next_eligible := p_now + interval '24 hours';
    ELSIF v_next_attempts = 3 THEN
      v_next_eligible := p_now + interval '7 days';
    ELSE
      v_next_eligible := NULL;
    END IF;

    IF v_next_eligible IS NOT NULL AND v_provider_delay IS NOT NULL THEN
      v_next_eligible := GREATEST(v_next_eligible, v_provider_delay);
    END IF;
  END IF;

  UPDATE public.company_logo_resolutions
  SET
    claim_token = NULL,
    claim_expires_at = NULL,
    attempt_count = v_next_attempts,
    last_outcome = p_outcome,
    next_eligible_at = v_next_eligible,
    provider_retry_at = GREATEST(p_pause_until, v_provider_delay),
    last_error_code = p_error_code,
    candidates = CASE WHEN p_outcome = 'ambiguous' THEN v_clean_candidates ELSE '[]'::jsonb END
  WHERE company_id = p_company_id
    AND user_id = p_user_id;

  RETURN QUERY
  SELECT p_outcome, v_next_eligible, v_next_attempts, v_current_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ, JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ, JSONB, INTEGER)
  TO service_role;

-- Apply after add_company_logo_discovery.sql. Only the authenticated server
-- endpoint may request an explicit retry. Keep the claim RPC as the single
-- authority for ownership, active claims, freshness, privacy and budgets.
CREATE OR REPLACE FUNCTION public.retry_company_logo_resolution(
  p_user_id UUID, p_company_id UUID, p_expected_revision INTEGER,
  p_provider TEXT, p_claim_ttl_seconds INTEGER, p_max_concurrent INTEGER,
  p_freshness_days INTEGER, p_monthly_call_limit INTEGER, p_now TIMESTAMPTZ
) RETURNS JSONB LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  previous public.company_logo_resolutions%ROWTYPE;
  result JSONB;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('company_logo_resolution:' || p_user_id::TEXT, 0)
  );
  PERFORM 1 FROM public.companies
    WHERE user_id = p_user_id AND id = p_company_id AND revision = p_expected_revision
    FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO previous FROM public.company_logo_resolutions
      WHERE user_id = p_user_id AND company_id = p_company_id
        AND claim_token IS NULL AND last_outcome IN ('missing', 'deferred')
        AND (provider_retry_at IS NULL OR provider_retry_at <= p_now)
      FOR UPDATE;
    IF FOUND THEN
      UPDATE public.company_logo_resolutions SET next_eligible_at = NULL, attempt_count = 0
        WHERE company_id = p_company_id AND user_id = p_user_id;
    END IF;
  END IF;

  SELECT to_jsonb(c) INTO result FROM public.claim_company_logo_resolution(
    p_user_id, p_company_id, p_expected_revision, p_provider, p_claim_ttl_seconds,
    p_max_concurrent, p_freshness_days, p_monthly_call_limit, p_now
  ) AS c;

  IF previous.company_id IS NOT NULL AND result->>'status' IS DISTINCT FROM 'claimed' THEN
    UPDATE public.company_logo_resolutions SET next_eligible_at = previous.next_eligible_at,
      attempt_count = previous.attempt_count
      WHERE company_id = p_company_id AND user_id = p_user_id;
  END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.retry_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  TO service_role;
