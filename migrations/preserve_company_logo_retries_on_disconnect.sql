-- Apply after add_company_logo_refresh.sql.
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
  ELSIF p_outcome = 'deferred' AND p_error_code = 'client_disconnected' THEN
    -- A disconnected caller does not consume an automatic retry. Keep any
    -- explicit retry delay learned from a provider before the disconnect.
    v_next_attempts := v_res.attempt_count;
    v_next_eligible := GREATEST(v_res.next_eligible_at, v_provider_delay);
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
    provider_retry_at = CASE WHEN p_outcome = 'deferred' AND p_error_code = 'client_disconnected'
      THEN GREATEST(v_res.provider_retry_at, p_pause_until, v_provider_delay)
      ELSE GREATEST(p_pause_until, v_provider_delay)
    END,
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
