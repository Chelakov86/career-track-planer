-- Apply after add_company_logo_refresh.sql.
ALTER TABLE public.company_logo_resolutions
  ADD COLUMN IF NOT EXISTS manual_retry_claim_token UUID;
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
  v_start_attempts INTEGER;
  v_next_attempts INTEGER := 0;
  v_next_outcome TEXT := p_outcome;
  v_next_error_code TEXT := p_error_code;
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
    SET claim_token = NULL, claim_expires_at = NULL, manual_retry_claim_token = NULL
    WHERE company_id = p_company_id AND user_id = p_user_id;

    RETURN QUERY
    SELECT 'disabled'::TEXT, NULL::TIMESTAMPTZ, v_res.attempt_count, v_current_revision;
    RETURN;
  END IF;

  IF p_retry_after_seconds IS NOT NULL AND p_retry_after_seconds > 0 THEN
    v_provider_delay := p_now + pg_catalog.make_interval(secs => p_retry_after_seconds);
  END IF;

  -- A completed manual retry starts a new retry sequence. The prior state
  -- remains available on the claimed row until the manual retry settles.
  v_start_attempts := CASE WHEN v_res.manual_retry_claim_token = p_claim_token
    THEN 0 ELSE v_res.attempt_count END;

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
        claim_expires_at = NULL,
        manual_retry_claim_token = NULL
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
    v_next_attempts := v_start_attempts;
    v_next_eligible := NULL;
  ELSIF p_outcome = 'deferred' AND p_error_code = 'client_disconnected' THEN
    -- A disconnected caller does not consume an automatic retry. Keep any
    -- explicit retry delay learned from a provider before the disconnect.
    v_next_attempts := v_res.attempt_count;
    v_next_eligible := GREATEST(v_res.next_eligible_at, v_provider_delay);
    IF v_res.manual_retry_claim_token = p_claim_token THEN
      v_next_outcome := v_res.last_outcome;
      v_next_error_code := v_res.last_error_code;
    END IF;
  ELSIF p_pause_provider_reason IS NOT NULL THEN
    v_next_attempts := v_start_attempts;
    v_next_eligible := COALESCE(p_pause_until, v_provider_delay, p_now + interval '15 minutes');
  ELSE
    v_next_attempts := v_start_attempts + 1;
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
    manual_retry_claim_token = NULL,
    attempt_count = v_next_attempts,
    last_outcome = v_next_outcome,
    next_eligible_at = v_next_eligible,
    provider_retry_at = CASE WHEN p_outcome = 'deferred' AND p_error_code = 'client_disconnected'
      THEN GREATEST(v_res.provider_retry_at, p_pause_until, v_provider_delay)
      ELSE GREATEST(p_pause_until, v_provider_delay)
    END,
    last_error_code = v_next_error_code,
    candidates = CASE WHEN p_outcome = 'ambiguous' THEN v_clean_candidates ELSE '[]'::jsonb END
  WHERE company_id = p_company_id
    AND user_id = p_user_id;

  RETURN QUERY
  SELECT v_next_outcome, v_next_eligible, v_next_attempts, v_current_revision;
END;
$$;

REVOKE ALL ON FUNCTION public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ, JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ, JSONB, INTEGER)
  TO service_role;

-- Only the authenticated server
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
        AND (claim_token IS NULL OR claim_expires_at <= p_now)
        AND last_outcome IN ('missing', 'deferred')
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

  IF previous.company_id IS NOT NULL THEN
    -- The temporary reset lets the common claim gate consider a manual retry.
    -- Restore the previous state in this transaction even if a claim was granted.
    -- Only its exact token can treat a completed retry as a fresh sequence.
    UPDATE public.company_logo_resolutions
      SET next_eligible_at = previous.next_eligible_at,
          attempt_count = previous.attempt_count,
          last_outcome = previous.last_outcome,
          last_error_code = previous.last_error_code,
          manual_retry_claim_token = CASE WHEN result->>'status' = 'claimed'
            THEN (result->>'claim_token')::UUID ELSE previous.manual_retry_claim_token END
      WHERE company_id = p_company_id AND user_id = p_user_id;
  END IF;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.retry_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.retry_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  TO service_role;
