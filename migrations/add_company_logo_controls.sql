-- Apply after add_company_logo_refresh.sql.
CREATE OR REPLACE FUNCTION public.set_company_logo_preference(
  p_expected_user_id UUID, p_enabled BOOLEAN, p_expected_revision INTEGER
) RETURNS TABLE (automatic_lookup_enabled BOOLEAN, revision INTEGER)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_owner UUID := auth.uid();
  v_preference public.company_logo_preferences%ROWTYPE;
BEGIN
  IF v_owner IS NULL OR v_owner IS DISTINCT FROM p_expected_user_id THEN
    RAISE EXCEPTION 'unauthorized' USING ERRCODE = '42501';
  END IF;
  IF p_enabled IS NULL OR p_expected_revision IS NULL OR p_expected_revision < 0 THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  -- Serialize opt-out with claims and commits, including the default-on account
  -- that has no preference row yet.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('company_logo_resolution:' || v_owner::TEXT, 0)
  );
  SELECT p.* INTO v_preference
    FROM public.company_logo_preferences p WHERE p.user_id = v_owner;
  IF COALESCE(v_preference.revision, 0) <> p_expected_revision THEN
    RAISE EXCEPTION 'company_logo_preference_conflict' USING ERRCODE = '40001';
  END IF;
  IF COALESCE(v_preference.automatic_lookup_enabled, TRUE) = p_enabled THEN
    RETURN QUERY SELECT p_enabled, p_expected_revision;
    RETURN;
  END IF;

  INSERT INTO public.company_logo_preferences AS p (user_id, automatic_lookup_enabled, revision)
    VALUES (v_owner, p_enabled, 1)
    ON CONFLICT (user_id) DO UPDATE SET
      automatic_lookup_enabled = EXCLUDED.automatic_lookup_enabled, revision = p.revision + 1
    RETURNING p.* INTO v_preference;

  IF NOT p_enabled THEN
    -- Retain claim tokens for quota settlement, but make results obsolete even
    -- if lookup gets enabled again before an earlier worker finishes.
    UPDATE public.company_logo_resolutions
      SET claim_expires_at = '-infinity'::TIMESTAMPTZ
      WHERE user_id = v_owner AND claim_token IS NOT NULL;
  END IF;

  RETURN QUERY SELECT v_preference.automatic_lookup_enabled, v_preference.revision;
END;
$$;
REVOKE ALL ON FUNCTION public.set_company_logo_preference(UUID, BOOLEAN, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_company_logo_preference(UUID, BOOLEAN, INTEGER) TO authenticated;

CREATE OR REPLACE FUNCTION public.save_company_logo_mode(
  p_user_id UUID, p_company_id UUID, p_expected_revision INTEGER, p_mode TEXT,
  p_job_id UUID DEFAULT NULL, p_expected_association_revision INTEGER DEFAULT NULL
) RETURNS public.companies
LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  v_company public.companies%ROWTYPE;
  v_job_company TEXT;
BEGIN
  IF p_mode IS NULL OR p_mode NOT IN ('generated', 'automatic')
     OR p_expected_revision IS NULL OR p_expected_revision < 1 THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('associate_job_company:' || p_user_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('company_logo_resolution:' || p_user_id::TEXT, 0)
  );
  IF p_job_id IS NOT NULL THEN
    SELECT j.company INTO v_job_company FROM public.jobs j
      WHERE j.user_id = p_user_id AND j.id = p_job_id FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'association_revision_conflict' USING ERRCODE = '40001';
    END IF;
  END IF;
  SELECT c.* INTO v_company FROM public.companies c
    WHERE c.user_id = p_user_id AND c.id = p_company_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'company_not_found' USING ERRCODE = 'P0002';
  END IF;
  IF v_company.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'company_revision_conflict' USING ERRCODE = '40001';
  END IF;

  IF p_job_id IS NOT NULL THEN
    PERFORM 1 FROM public.job_companies jc
      WHERE jc.user_id = p_user_id AND jc.job_id = p_job_id AND jc.company_id = p_company_id
        AND jc.revision = p_expected_association_revision AND NOT jc.needs_review
        AND jc.normalized_company_name_snapshot = public.normalize_company_name(COALESCE(v_job_company, ''))
      FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'association_revision_conflict' USING ERRCODE = '40001';
    END IF;
  END IF;
  IF v_company.logo_mode = p_mode THEN
    RETURN v_company;
  END IF;

  -- The existing lifecycle trigger queues any displaced private image.
  UPDATE public.companies c SET
    logo_mode = p_mode, logo_provider = NULL, logo_object_path = NULL,
    logo_etag = NULL, logo_verified_at = NULL,
    review_state = CASE WHEN c.review_state = 'ambiguous' THEN 'none' ELSE c.review_state END,
    revision = c.revision + 1
    WHERE c.user_id = p_user_id AND c.id = p_company_id
    RETURNING c.* INTO v_company;

  UPDATE public.company_logo_resolutions r SET
    claim_expires_at = CASE WHEN r.claim_token IS NOT NULL THEN '-infinity'::TIMESTAMPTZ END,
    last_outcome = NULL, last_error_code = NULL, candidates = '[]'::jsonb,
    attempt_count = 0, next_eligible_at = r.provider_retry_at
    WHERE r.user_id = p_user_id AND r.company_id = p_company_id;
  RETURN v_company;
END;
$$;
REVOKE ALL ON FUNCTION public.save_company_logo_mode(UUID, UUID, INTEGER, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_logo_mode(UUID, UUID, INTEGER, TEXT, UUID, INTEGER)
  TO service_role;
