-- Company website confirmation, domain validation, and explicit conflict
-- resolution for Phase 2 (#118).
-- Prerequisites:
--   1. public.jobs exists
--   2. migrations/add_companies_and_job_companies.sql has been applied
--   3. migrations/add_company_backfill.sql has been applied
--
-- Guards shared domain updates by owner and Company revision, rejects shared
-- hiring hosts / local hosts / IPs at the database boundary, clears conflict
-- review state on explicit confirmation, and never mutates public.jobs or
-- application history.
-- Safe to re-run.

-- 1. Validate normalized ASCII lowercase public employer domains at the DB
--    boundary, rejecting IPs, local/private suffixes, and known shared hiring
--    platforms (and all of their subdomains).
CREATE OR REPLACE FUNCTION public.is_valid_company_website_domain(p_domain TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  v_domain TEXT := p_domain;
  v_tld TEXT;
  v_hiring_host TEXT;
  v_shared_hiring_hosts CONSTANT TEXT[] := ARRAY[
    'linkedin.com',
    'lnkd.in',
    'indeed.com',
    'indeed.de',
    'indeed.co.uk',
    'indeed.fr',
    'indeed.at',
    'indeed.ch',
    'indeed.nl',
    'indeed.ca',
    'indeed.es',
    'indeed.it',
    'indeed.com.au',
    'indeed.co.jp',
    'indeed.co.in',
    'indeed.com.br',
    'indeed.com.mx',
    'indeed.be',
    'indeed.ie',
    'indeed.pl',
    'indeed.se',
    'indeed.dk',
    'indeed.no',
    'indeed.fi',
    'indeed.pt',
    'indeed.sg',
    'indeed.nz',
    'indeed.hk',
    'stepstone.de',
    'stepstone.com',
    'stepstone.at',
    'stepstone.be',
    'stepstone.nl',
    'stepstone.fr',
    'stepstone.co.uk',
    'stepstone.ie',
    'greenhouse.io',
    'lever.co',
    'workday.com',
    'myworkdayjobs.com',
    'myworkdaysite.com'
  ];
BEGIN
  IF v_domain <> pg_catalog.lower(pg_catalog.btrim(v_domain)) THEN
    RETURN FALSE;
  END IF;

  IF pg_catalog.char_length(v_domain) < 1 OR pg_catalog.char_length(v_domain) > 253 THEN
    RETURN FALSE;
  END IF;

  IF v_domain ~ '[[:space:]]'
     OR v_domain ~ '\.[0-9]+$'
     OR v_domain !~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$' THEN
    RETURN FALSE;
  END IF;

  v_tld := pg_catalog.split_part(v_domain, '.', pg_catalog.array_length(pg_catalog.string_to_array(v_domain, '.'), 1));
  IF v_tld IN (
    'localhost',
    'local',
    'internal',
    'lan',
    'localdomain',
    'intranet',
    'corp',
    'private',
    'home',
    'arpa',
    'invalid',
    'test'
  ) THEN
    RETURN FALSE;
  END IF;

  FOREACH v_hiring_host IN ARRAY v_shared_hiring_hosts LOOP
    IF v_domain = v_hiring_host OR v_domain LIKE '%.' || v_hiring_host THEN
      RETURN FALSE;
    END IF;
  END LOOP;

  RETURN TRUE;
END;
$$;

REVOKE ALL ON FUNCTION public.is_valid_company_website_domain(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_valid_company_website_domain(TEXT) TO authenticated, service_role;

-- 2. Revision-guarded, owner-scoped RPC to set or clear a Company's confirmed
--    website domain. Never renames the Company and never touches public.jobs.
--    Invalidates cached provider artwork when an automatic-mode Company's
--    domain changes, while preserving uploaded or generated preferences.
CREATE OR REPLACE FUNCTION public.update_company_website(
  p_company_id UUID,
  p_website_domain TEXT,
  p_expected_revision INTEGER
)
RETURNS TABLE (
  id UUID,
  display_name TEXT,
  normalized_name TEXT,
  website_domain TEXT,
  domain_provenance TEXT,
  logo_mode TEXT,
  review_state TEXT,
  revision INTEGER,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID;
  v_domain TEXT;
  v_company public.companies%ROWTYPE;
  v_next_provenance TEXT;
  v_domain_changed BOOLEAN;
  v_clear_provider_logo BOOLEAN;
BEGIN
  v_user_id := (select auth.uid());
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  IF p_company_id IS NULL THEN
    RAISE EXCEPTION 'company_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF p_expected_revision IS NULL OR p_expected_revision < 1 THEN
    RAISE EXCEPTION 'company_revision_conflict' USING ERRCODE = 'P0001';
  END IF;

  v_domain := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_website_domain, ''))), '');
  IF v_domain IS NOT NULL AND NOT public.is_valid_company_website_domain(v_domain) THEN
    RAISE EXCEPTION 'invalid_website_domain' USING ERRCODE = '22023';
  END IF;

  -- Serialize with associate_job_company for this owner.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('associate_job_company:' || v_user_id::TEXT, 0)
  );

  SELECT c.*
  INTO v_company
  FROM public.companies AS c
  WHERE c.id = p_company_id
    AND c.user_id = v_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'company_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_company.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'company_revision_conflict' USING ERRCODE = 'P0001';
  END IF;

  v_next_provenance := CASE WHEN v_domain IS NOT NULL THEN 'user_confirmed' ELSE NULL END;
  v_domain_changed := v_company.website_domain IS DISTINCT FROM v_domain;
  v_clear_provider_logo := v_domain_changed AND v_company.logo_mode = 'automatic';

  IF NOT v_domain_changed
     AND v_company.domain_provenance IS NOT DISTINCT FROM v_next_provenance
     AND v_company.review_state = 'none' THEN
    RETURN QUERY
    SELECT
      v_company.id,
      v_company.display_name,
      v_company.normalized_name,
      v_company.website_domain,
      v_company.domain_provenance,
      v_company.logo_mode,
      v_company.review_state,
      v_company.revision,
      v_company.created_at,
      v_company.updated_at;
    RETURN;
  END IF;

  UPDATE public.companies AS c
  SET
    website_domain = v_domain,
    domain_provenance = v_next_provenance,
    review_state = 'none',
    logo_provider = CASE WHEN v_clear_provider_logo THEN NULL ELSE c.logo_provider END,
    logo_object_path = CASE WHEN v_clear_provider_logo THEN NULL ELSE c.logo_object_path END,
    logo_etag = CASE WHEN v_clear_provider_logo THEN NULL ELSE c.logo_etag END,
    logo_verified_at = CASE WHEN v_clear_provider_logo THEN NULL ELSE c.logo_verified_at END,
    revision = c.revision + 1
  WHERE c.id = v_company.id
    AND c.user_id = v_user_id
  RETURNING * INTO v_company;

  RETURN QUERY
  SELECT
    v_company.id,
    v_company.display_name,
    v_company.normalized_name,
    v_company.website_domain,
    v_company.domain_provenance,
    v_company.logo_mode,
    v_company.review_state,
    v_company.revision,
    v_company.created_at,
    v_company.updated_at;
END;
$$;

REVOKE ALL ON FUNCTION public.update_company_website(UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_company_website(UUID, TEXT, INTEGER) TO authenticated;

-- 3. Update the shared owner-scoped matcher to:
--    a) enforce is_valid_company_website_domain on domain hints,
--    b) clear conflict review_state when a Company is explicitly selected, and
--    c) reuse a confirmed domain when a unique compatible-name Company shares
--       it (keeping distinct names on a shared corporate domain separate).
CREATE OR REPLACE FUNCTION public.associate_job_company_for_owner(
  p_user_id UUID,
  p_job_id UUID,
  p_expected_company_name TEXT,
  p_mode TEXT DEFAULT 'automatic',
  p_selected_company_id UUID DEFAULT NULL,
  p_domain_hint TEXT DEFAULT NULL,
  p_expected_association_revision INTEGER DEFAULT NULL
)
RETURNS TABLE (
  job_id UUID,
  company_id UUID,
  company_display_name TEXT,
  company_normalized_name TEXT,
  company_website_domain TEXT,
  company_domain_provenance TEXT,
  company_logo_mode TEXT,
  company_review_state TEXT,
  company_revision INTEGER,
  association_source TEXT,
  normalized_company_name_snapshot TEXT,
  needs_review BOOLEAN,
  domain_hint TEXT,
  association_revision INTEGER,
  created_company BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_user_id UUID := p_user_id;
  v_job RECORD;
  v_display_name TEXT;
  v_job_norm TEXT;
  v_expected_norm TEXT;
  v_domain_hint TEXT;
  v_existing_assoc public.job_companies%ROWTYPE;
  v_has_existing BOOLEAN := FALSE;
  v_company public.companies%ROWTYPE;
  v_assoc public.job_companies%ROWTYPE;
  v_name_match_count INTEGER := 0;
  v_name_match_id UUID := NULL;
  v_domain_match_count INTEGER := 0;
  v_domain_match_id UUID := NULL;
  v_compat_domain_match_count INTEGER := 0;
  v_compat_domain_match_id UUID := NULL;
  v_target_company_id UUID := NULL;
  v_target_source TEXT := 'automatic';
  v_target_needs_review BOOLEAN := FALSE;
  v_target_domain_hint TEXT := NULL;
  v_created_company BOOLEAN := FALSE;
  v_is_conflict BOOLEAN := FALSE;
BEGIN
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('automatic', 'select', 'separate') THEN
    RAISE EXCEPTION 'invalid_association_mode' USING ERRCODE = '22023';
  END IF;

  v_domain_hint := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_domain_hint, ''))), '');
  IF v_domain_hint IS NOT NULL AND NOT public.is_valid_company_website_domain(v_domain_hint) THEN
    RAISE EXCEPTION 'invalid_domain_hint' USING ERRCODE = '22023';
  END IF;

  -- Serialize concurrent identity matching per owner for the duration of this transaction.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('associate_job_company:' || v_user_id::TEXT, 0)
  );

  -- Lock the job FOR SHARE only (never modifies jobs or bumps updated_at).
  SELECT j.id, j.company
  INTO v_job
  FROM public.jobs AS j
  WHERE j.id = p_job_id
    AND j.user_id = v_user_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'job_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_display_name := pg_catalog.btrim(
    pg_catalog.regexp_replace(
      normalize(COALESCE(v_job.company, ''), NFC),
      E'[\u0009-\u000D\u0020\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+',
      ' ',
      'g'
    )
  );
  v_job_norm := public.normalize_company_name(COALESCE(v_job.company, ''));
  v_expected_norm := public.normalize_company_name(COALESCE(p_expected_company_name, ''));

  IF v_job_norm = '' OR v_expected_norm = '' THEN
    RAISE EXCEPTION 'empty_company_name' USING ERRCODE = '22023';
  END IF;

  IF v_job_norm <> v_expected_norm THEN
    RAISE EXCEPTION 'expected_name_mismatch' USING ERRCODE = 'P0001';
  END IF;

  SELECT jc.*
  INTO v_existing_assoc
  FROM public.job_companies AS jc
  WHERE jc.job_id = p_job_id
    AND jc.user_id = v_user_id
  FOR UPDATE;

  v_has_existing := FOUND;

  -- A lost response can lead to a replay with the pre-separation revision.
  -- Reuse the read-only existing-link path only for the same requested state.
  IF p_mode = 'separate' AND v_has_existing
     AND v_existing_assoc.association_source = 'separated'
     AND v_existing_assoc.normalized_company_name_snapshot = v_job_norm
     AND v_existing_assoc.domain_hint IS NOT DISTINCT FROM v_domain_hint
     AND (p_expected_association_revision IS NULL
          OR p_expected_association_revision IN (v_existing_assoc.revision, v_existing_assoc.revision - 1)) THEN
    p_mode := 'automatic';
  ELSIF p_expected_association_revision IS NOT NULL THEN
    IF NOT v_has_existing OR v_existing_assoc.revision <> p_expected_association_revision THEN
      RAISE EXCEPTION 'association_revision_conflict' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF p_mode = 'select' THEN
    IF p_selected_company_id IS NULL THEN
      RAISE EXCEPTION 'selected_company_required' USING ERRCODE = '22023';
    END IF;

    SELECT c.*
    INTO v_company
    FROM public.companies AS c
    WHERE c.id = p_selected_company_id
      AND c.user_id = v_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'company_not_found' USING ERRCODE = 'P0002';
    END IF;

    -- Explicitly selecting/confirming a conflict Company clears its conflict review state.
    IF v_company.review_state = 'conflict' THEN
      UPDATE public.companies AS c
      SET
        review_state = 'none',
        revision = c.revision + 1
      WHERE c.id = v_company.id
        AND c.user_id = v_user_id
      RETURNING * INTO v_company;
    END IF;

    v_target_company_id := v_company.id;
    v_target_source := 'explicit';
    v_target_needs_review := FALSE;
    v_target_domain_hint := COALESCE(v_domain_hint, CASE WHEN v_has_existing THEN v_existing_assoc.domain_hint ELSE NULL END);

    IF v_has_existing
       AND v_existing_assoc.company_id = v_target_company_id
       AND v_existing_assoc.association_source = 'explicit'
       AND v_existing_assoc.normalized_company_name_snapshot = v_job_norm
       AND v_existing_assoc.needs_review = FALSE
       AND v_existing_assoc.domain_hint IS NOT DISTINCT FROM v_target_domain_hint THEN
      RETURN QUERY
      SELECT
        v_existing_assoc.job_id,
        v_company.id,
        v_company.display_name,
        v_company.normalized_name,
        v_company.website_domain,
        v_company.domain_provenance,
        v_company.logo_mode,
        v_company.review_state,
        v_company.revision,
        v_existing_assoc.association_source,
        v_existing_assoc.normalized_company_name_snapshot,
        v_existing_assoc.needs_review,
        v_existing_assoc.domain_hint,
        v_existing_assoc.revision,
        FALSE;
      RETURN;
    END IF;

  ELSIF p_mode = 'separate' THEN
    INSERT INTO public.companies (
      user_id,
      display_name,
      normalized_name,
      review_state
    )
    VALUES (
      v_user_id,
      v_display_name,
      v_job_norm,
      'none'
    )
    RETURNING * INTO v_company;

    v_created_company := TRUE;
    v_target_company_id := v_company.id;
    v_target_source := 'separated';
    v_target_needs_review := FALSE;
    v_target_domain_hint := v_domain_hint;

  ELSE
    -- Automatic mode: preserve unchanged explicit/separated or compatible existing link.
    IF v_has_existing THEN
      SELECT c.*
      INTO v_company
      FROM public.companies AS c
      WHERE c.id = v_existing_assoc.company_id
        AND c.user_id = v_user_id;

      IF v_existing_assoc.association_source IN ('explicit', 'separated') THEN
        IF v_existing_assoc.normalized_company_name_snapshot = v_job_norm
           OR v_existing_assoc.needs_review THEN
          RETURN QUERY
          SELECT
            v_existing_assoc.job_id,
            v_company.id,
            v_company.display_name,
            v_company.normalized_name,
            v_company.website_domain,
            v_company.domain_provenance,
            v_company.logo_mode,
            v_company.review_state,
            v_company.revision,
            v_existing_assoc.association_source,
            v_existing_assoc.normalized_company_name_snapshot,
            v_existing_assoc.needs_review,
            v_existing_assoc.domain_hint,
            v_existing_assoc.revision,
            FALSE;
          RETURN;
        END IF;

        UPDATE public.job_companies AS jc
        SET
          needs_review = TRUE,
          revision = jc.revision + 1
        WHERE jc.job_id = p_job_id
          AND jc.user_id = v_user_id
        RETURNING * INTO v_assoc;

        RETURN QUERY
        SELECT
          v_assoc.job_id,
          v_company.id,
          v_company.display_name,
          v_company.normalized_name,
          v_company.website_domain,
          v_company.domain_provenance,
          v_company.logo_mode,
          v_company.review_state,
          v_company.revision,
          v_assoc.association_source,
          v_assoc.normalized_company_name_snapshot,
          v_assoc.needs_review,
          v_assoc.domain_hint,
          v_assoc.revision,
          FALSE;
        RETURN;
      END IF;

      IF v_existing_assoc.normalized_company_name_snapshot = v_job_norm THEN
        IF v_domain_hint IS NULL
           OR v_domain_hint IS NOT DISTINCT FROM v_existing_assoc.domain_hint
           OR v_company.website_domain IS NULL
           OR v_company.domain_provenance NOT IN ('user_confirmed', 'candidate_confirmed')
           OR v_company.website_domain = v_domain_hint THEN
          RETURN QUERY
          SELECT
            v_existing_assoc.job_id,
            v_company.id,
            v_company.display_name,
            v_company.normalized_name,
            v_company.website_domain,
            v_company.domain_provenance,
            v_company.logo_mode,
            v_company.review_state,
            v_company.revision,
            v_existing_assoc.association_source,
            v_existing_assoc.normalized_company_name_snapshot,
            v_existing_assoc.needs_review,
            v_existing_assoc.domain_hint,
            v_existing_assoc.revision,
            FALSE;
          RETURN;
        END IF;
      END IF;
    END IF;

    -- Re-read account-owned candidates under the advisory lock.
    SELECT COUNT(*)::INTEGER, MIN(c.id::TEXT)::UUID
    INTO v_name_match_count, v_name_match_id
    FROM public.companies AS c
    WHERE c.user_id = v_user_id
      AND c.normalized_name = v_job_norm;

    IF v_domain_hint IS NOT NULL THEN
      SELECT COUNT(*)::INTEGER, MIN(c.id::TEXT)::UUID
      INTO v_domain_match_count, v_domain_match_id
      FROM public.companies AS c
      WHERE c.user_id = v_user_id
        AND c.website_domain = v_domain_hint
        AND c.domain_provenance IN ('user_confirmed', 'candidate_confirmed');

      SELECT COUNT(*)::INTEGER, MIN(c.id::TEXT)::UUID
      INTO v_compat_domain_match_count, v_compat_domain_match_id
      FROM public.companies AS c
      WHERE c.user_id = v_user_id
        AND c.website_domain = v_domain_hint
        AND c.domain_provenance IN ('user_confirmed', 'candidate_confirmed')
        AND c.normalized_name = v_job_norm
        AND c.review_state <> 'conflict';
    END IF;

    IF v_domain_hint IS NOT NULL AND v_domain_match_count > 0 THEN
      -- Reuse a confirmed domain only when there is a unique compatible-name
      -- Company for it. Different names on a shared corporate domain (e.g.
      -- Google GmbH vs Google Cloud) never auto-merge.
      IF v_compat_domain_match_count = 1 THEN
        SELECT c.*
        INTO v_company
        FROM public.companies AS c
        WHERE c.id = v_compat_domain_match_id
          AND c.user_id = v_user_id;

        v_target_company_id := v_company.id;
      ELSE
        v_is_conflict := TRUE;
      END IF;
    ELSIF v_name_match_count > 1 THEN
      v_is_conflict := TRUE;
    ELSIF v_name_match_count = 1 THEN
      SELECT c.*
      INTO v_company
      FROM public.companies AS c
      WHERE c.id = v_name_match_id
        AND c.user_id = v_user_id;

      IF v_company.review_state = 'conflict'
         OR (
           v_domain_hint IS NOT NULL
           AND v_company.website_domain IS NOT NULL
           AND v_company.domain_provenance IN ('user_confirmed', 'candidate_confirmed')
           AND v_company.website_domain <> v_domain_hint
         ) THEN
        v_is_conflict := TRUE;
      ELSE
        v_target_company_id := v_company.id;
      END IF;
    END IF;

    v_target_source := 'automatic';
    v_target_domain_hint := v_domain_hint;

    IF v_is_conflict THEN
      INSERT INTO public.companies (
        user_id,
        display_name,
        normalized_name,
        review_state
      )
      VALUES (
        v_user_id,
        v_display_name,
        v_job_norm,
        'conflict'
      )
      RETURNING * INTO v_company;

      v_created_company := TRUE;
      v_target_company_id := v_company.id;
      v_target_needs_review := TRUE;
    ELSIF v_target_company_id IS NULL THEN
      INSERT INTO public.companies (
        user_id,
        display_name,
        normalized_name,
        review_state
      )
      VALUES (
        v_user_id,
        v_display_name,
        v_job_norm,
        'none'
      )
      RETURNING * INTO v_company;

      v_created_company := TRUE;
      v_target_company_id := v_company.id;
      v_target_needs_review := FALSE;
    ELSE
      v_target_needs_review := FALSE;
    END IF;
  END IF;

  INSERT INTO public.job_companies (
    job_id,
    user_id,
    company_id,
    normalized_company_name_snapshot,
    association_source,
    needs_review,
    domain_hint,
    revision
  )
  VALUES (
    p_job_id,
    v_user_id,
    v_target_company_id,
    v_job_norm,
    v_target_source,
    v_target_needs_review,
    v_target_domain_hint,
    1
  )
  ON CONFLICT ON CONSTRAINT job_companies_pkey DO UPDATE
  SET
    company_id = EXCLUDED.company_id,
    normalized_company_name_snapshot = EXCLUDED.normalized_company_name_snapshot,
    association_source = EXCLUDED.association_source,
    needs_review = EXCLUDED.needs_review,
    domain_hint = EXCLUDED.domain_hint,
    revision = public.job_companies.revision + 1
  RETURNING * INTO v_assoc;

  RETURN QUERY
  SELECT
    v_assoc.job_id,
    v_company.id,
    v_company.display_name,
    v_company.normalized_name,
    v_company.website_domain,
    v_company.domain_provenance,
    v_company.logo_mode,
    v_company.review_state,
    v_company.revision,
    v_assoc.association_source,
    v_assoc.normalized_company_name_snapshot,
    v_assoc.needs_review,
    v_assoc.domain_hint,
    v_assoc.revision,
    v_created_company;
END;
$$;

REVOKE ALL ON FUNCTION public.associate_job_company_for_owner(UUID, UUID, TEXT, TEXT, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.associate_job_company_for_owner(UUID, UUID, TEXT, TEXT, UUID, TEXT, INTEGER)
  TO service_role;

COMMENT ON FUNCTION public.is_valid_company_website_domain(TEXT) IS
  'Validates normalized ASCII lowercase employer domains and rejects IPs, local hosts, and shared hiring platforms';
COMMENT ON FUNCTION public.update_company_website(UUID, TEXT, INTEGER) IS
  'Owner-scoped, revision-guarded RPC to set or clear a Company confirmed website without mutating display_name or public.jobs';
