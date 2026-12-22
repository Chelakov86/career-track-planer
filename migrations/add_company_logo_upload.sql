-- Server-side private company logo upload commit RPC for Phase 4 (#123).
-- Apply after migrations/add_company_logo_controls.sql.
--
-- Atomically replaces a Company's logo with a staged private Storage object
-- under owner, Company revision, and optional Job Application association
-- guards. Enqueues any rejected staged object inside the transaction so
-- orphans never accumulate, lets trg_company_logo_lifecycle enqueue any
-- displaced prior object, invalidates in-flight automatic resolution claims
-- so a late refresh cannot overwrite an upload, and never touches public.jobs
-- or public.application_events.
-- Safe to re-run.

CREATE OR REPLACE FUNCTION public.save_company_logo_upload(
  p_user_id UUID,
  p_company_id UUID,
  p_expected_revision INTEGER,
  p_staged_object_path TEXT,
  p_job_id UUID DEFAULT NULL,
  p_expected_association_revision INTEGER DEFAULT NULL
)
RETURNS TABLE (
  committed BOOLEAN,
  error_code TEXT,
  company JSONB
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_company public.companies%ROWTYPE;
  v_job_company TEXT;
  v_expected_prefix TEXT;
  v_filename TEXT;
BEGIN
  IF p_user_id IS NULL
     OR p_company_id IS NULL
     OR p_expected_revision IS NULL
     OR p_expected_revision < 1
     OR p_staged_object_path IS NULL
     OR btrim(p_staged_object_path) = '' THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  IF (p_job_id IS NULL) <> (p_expected_association_revision IS NULL) THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  IF p_expected_association_revision IS NOT NULL AND p_expected_association_revision < 1 THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  -- Enforce strict versioned path under <user_id>/<company_id>/<uuid>.webp.
  v_expected_prefix := p_user_id::TEXT || '/' || p_company_id::TEXT || '/';
  IF pg_catalog.left(p_staged_object_path, pg_catalog.length(v_expected_prefix)) <> v_expected_prefix THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  v_filename := pg_catalog.substr(p_staged_object_path, pg_catalog.length(v_expected_prefix) + 1);
  IF v_filename !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\.webp$' THEN
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = '22023';
  END IF;

  -- Acquire advisory locks in the same order as save_company_logo_mode to avoid deadlocks.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('associate_job_company:' || p_user_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('company_logo_resolution:' || p_user_id::TEXT, 0)
  );

  IF p_job_id IS NOT NULL THEN
    SELECT j.company INTO v_job_company
    FROM public.jobs AS j
    WHERE j.user_id = p_user_id
      AND j.id = p_job_id
    FOR SHARE;

    IF NOT FOUND THEN
      INSERT INTO public.company_logo_storage_cleanup_queue (
        bucket_id, object_path, user_id, company_id
      )
      VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
      ON CONFLICT (object_path) DO NOTHING;

      RETURN QUERY SELECT FALSE, 'association_revision_conflict'::TEXT, NULL::JSONB;
      RETURN;
    END IF;
  END IF;

  SELECT c.* INTO v_company
  FROM public.companies AS c
  WHERE c.user_id = p_user_id
    AND c.id = p_company_id
  FOR UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.company_logo_storage_cleanup_queue (
      bucket_id, object_path, user_id, company_id
    )
    VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
    ON CONFLICT (object_path) DO NOTHING;

    RETURN QUERY SELECT FALSE, 'company_not_found'::TEXT, NULL::JSONB;
    RETURN;
  END IF;

  IF v_company.revision <> p_expected_revision THEN
    INSERT INTO public.company_logo_storage_cleanup_queue (
      bucket_id, object_path, user_id, company_id
    )
    VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
    ON CONFLICT (object_path) DO NOTHING;

    RETURN QUERY SELECT FALSE, 'company_revision_conflict'::TEXT, to_jsonb(v_company);
    RETURN;
  END IF;

  IF v_company.review_state = 'conflict' THEN
    INSERT INTO public.company_logo_storage_cleanup_queue (
      bucket_id, object_path, user_id, company_id
    )
    VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
    ON CONFLICT (object_path) DO NOTHING;

    RETURN QUERY SELECT FALSE, 'company_review_required'::TEXT, to_jsonb(v_company);
    RETURN;
  END IF;

  IF p_job_id IS NOT NULL THEN
    PERFORM 1
    FROM public.job_companies AS jc
    WHERE jc.user_id = p_user_id
      AND jc.job_id = p_job_id
      AND jc.company_id = p_company_id
      AND jc.revision = p_expected_association_revision
      AND NOT jc.needs_review
      AND jc.normalized_company_name_snapshot = public.normalize_company_name(COALESCE(v_job_company, ''))
    FOR UPDATE;

    IF NOT FOUND THEN
      INSERT INTO public.company_logo_storage_cleanup_queue (
        bucket_id, object_path, user_id, company_id
      )
      VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
      ON CONFLICT (object_path) DO NOTHING;

      RETURN QUERY SELECT FALSE, 'association_revision_conflict'::TEXT, to_jsonb(v_company);
      RETURN;
    END IF;
  END IF;

  -- Atomically swap pointer to the staged object. trg_company_logo_lifecycle
  -- enqueues any displaced prior logo_object_path for Storage deletion.
  UPDATE public.companies AS c
  SET
    logo_mode = 'uploaded',
    logo_provider = NULL,
    logo_object_path = p_staged_object_path,
    logo_etag = NULL,
    logo_verified_at = NULL,
    review_state = CASE WHEN c.review_state = 'ambiguous' THEN 'none' ELSE c.review_state END,
    revision = c.revision + 1
  WHERE c.user_id = p_user_id
    AND c.id = p_company_id
  RETURNING c.* INTO v_company;

  -- Invalidate any active automatic resolution claim so a late provider
  -- response can never replace the uploaded logo, while keeping claim_token
  -- for quota settlement.
  UPDATE public.company_logo_resolutions AS r
  SET
    claim_expires_at = CASE WHEN r.claim_token IS NOT NULL THEN '-infinity'::TIMESTAMPTZ END,
    last_outcome = NULL,
    last_error_code = NULL,
    candidates = '[]'::jsonb,
    attempt_count = 0,
    next_eligible_at = r.provider_retry_at
  WHERE r.user_id = p_user_id
    AND r.company_id = p_company_id;

  RETURN QUERY SELECT TRUE, NULL::TEXT, to_jsonb(v_company);
END;
$$;

REVOKE ALL ON FUNCTION public.save_company_logo_upload(UUID, UUID, INTEGER, TEXT, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_company_logo_upload(UUID, UUID, INTEGER, TEXT, UUID, INTEGER)
  TO service_role;

COMMENT ON FUNCTION public.save_company_logo_upload(UUID, UUID, INTEGER, TEXT, UUID, INTEGER) IS
  'Server-only transactional commit for private uploaded company logos with owner, revision, and link guards plus automatic cleanup enqueue on rejection or replacement';
