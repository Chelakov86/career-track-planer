-- Account-owned Companies and Job Application associations for Phase 2 (#116).
-- Keep company identity metadata separate from public.jobs so association writes
-- never mutate jobs.updated_at or trigger Application Events.
-- Run this in your Supabase SQL Editor (after public.jobs exists).
-- Safe to re-run.

-- 1. Ensure public.jobs has a composite unique key on (user_id, id) so
--    job_companies can enforce same-owner foreign keys at the database layer.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.jobs'::regclass
      AND conname = 'jobs_user_id_id_key'
  ) THEN
    ALTER TABLE public.jobs
      ADD CONSTRAINT jobs_user_id_id_key UNIQUE (user_id, id);
  END IF;
END
$$;

-- 2. Normalize company names with Unicode NFC, whitespace folding, and case
--    folding while preserving punctuation and legal suffixes. Matches
--    src/lib/companyMonogram.ts (normalizeCompanyName).
CREATE OR REPLACE FUNCTION public.normalize_company_name(p_name TEXT)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
STRICT
SET search_path = ''
AS $$
DECLARE
  v_text TEXT;
BEGIN
  v_text := normalize(p_name, NFC);
  v_text := pg_catalog.btrim(
    pg_catalog.regexp_replace(
      v_text,
      E'[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+',
      ' ',
      'g'
    )
  );
  IF v_text = '' THEN
    RETURN '';
  END IF;

  v_text := pg_catalog.lower(v_text);
  v_text := pg_catalog.replace(v_text, 'ß', 'ss');
  v_text := pg_catalog.replace(v_text, 'ς', 'σ');
  v_text := pg_catalog.replace(v_text, 'ſ', 's');
  v_text := pg_catalog.replace(v_text, 'ﬁ', 'fi');
  v_text := pg_catalog.replace(v_text, 'ﬂ', 'fl');
  v_text := pg_catalog.replace(v_text, 'ﬀ', 'ff');
  v_text := pg_catalog.replace(v_text, 'ﬃ', 'ffi');
  v_text := pg_catalog.replace(v_text, 'ﬄ', 'ffl');
  v_text := pg_catalog.replace(v_text, 'ﬅ', 'st');
  v_text := pg_catalog.replace(v_text, 'ﬆ', 'st');

  RETURN normalize(v_text, NFC);
END;
$$;

REVOKE ALL ON FUNCTION public.normalize_company_name(TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.normalize_company_name(TEXT) TO authenticated, service_role;

-- 3. Account-owned Company table. Homonyms (same normalized_name) and shared
--    corporate domains (same website_domain) are explicitly permitted.
CREATE TABLE IF NOT EXISTS public.companies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  display_name TEXT NOT NULL CHECK (char_length(btrim(display_name)) > 0),
  normalized_name TEXT NOT NULL CHECK (char_length(normalized_name) > 0),
  website_domain TEXT CHECK (
    website_domain IS NULL OR (
      website_domain = lower(btrim(website_domain))
      AND char_length(website_domain) BETWEEN 1 AND 253
      AND website_domain !~ '[[:space:]]'
    )
  ),
  domain_provenance TEXT CHECK (
    domain_provenance IS NULL OR domain_provenance IN (
      'user_confirmed',
      'candidate_confirmed',
      'provider_exact',
      'agent_hint',
      'job_link_hint'
    )
  ),
  logo_mode TEXT NOT NULL DEFAULT 'automatic' CHECK (
    logo_mode IN ('automatic', 'uploaded', 'generated')
  ),
  logo_provider TEXT CHECK (
    logo_provider IS NULL OR logo_provider IN ('logo_dev', 'hunter')
  ),
  logo_object_path TEXT,
  logo_etag TEXT,
  logo_verified_at TIMESTAMPTZ,
  review_state TEXT NOT NULL DEFAULT 'none' CHECK (
    review_state IN ('none', 'ambiguous', 'conflict')
  ),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT companies_user_id_id_key UNIQUE (user_id, id),
  CONSTRAINT companies_domain_provenance_consistency CHECK (
    (website_domain IS NULL) = (domain_provenance IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_companies_user_normalized_name
  ON public.companies (user_id, normalized_name);

CREATE INDEX IF NOT EXISTS idx_companies_user_domain
  ON public.companies (user_id, website_domain)
  WHERE website_domain IS NOT NULL;

-- 4. One-to-one Job Application -> Company association table with same-owner
--    composite FKs. Deleting a job cascades only its link; deleting a
--    referenced Company is restricted.
CREATE TABLE IF NOT EXISTS public.job_companies (
  job_id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  company_id UUID NOT NULL,
  normalized_company_name_snapshot TEXT NOT NULL CHECK (
    char_length(normalized_company_name_snapshot) > 0
  ),
  association_source TEXT NOT NULL DEFAULT 'automatic' CHECK (
    association_source IN ('automatic', 'explicit', 'separated')
  ),
  needs_review BOOLEAN NOT NULL DEFAULT FALSE,
  domain_hint TEXT CHECK (
    domain_hint IS NULL OR (
      domain_hint = lower(btrim(domain_hint))
      AND char_length(domain_hint) BETWEEN 1 AND 253
      AND domain_hint !~ '[[:space:]]'
    )
  ),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT job_companies_job_owner_fkey
    FOREIGN KEY (user_id, job_id)
    REFERENCES public.jobs (user_id, id)
    ON DELETE CASCADE,
  CONSTRAINT job_companies_company_owner_fkey
    FOREIGN KEY (user_id, company_id)
    REFERENCES public.companies (user_id, id)
    ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_job_companies_user_job
  ON public.job_companies (user_id, job_id);

CREATE INDEX IF NOT EXISTS idx_job_companies_user_company
  ON public.job_companies (user_id, company_id);

-- 5. Keep updated_at current on company tables without ever touching public.jobs.
CREATE OR REPLACE FUNCTION public.set_company_tables_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS set_companies_updated_at ON public.companies;
CREATE TRIGGER set_companies_updated_at
  BEFORE UPDATE ON public.companies
  FOR EACH ROW
  EXECUTE FUNCTION public.set_company_tables_updated_at();

DROP TRIGGER IF EXISTS set_job_companies_updated_at ON public.job_companies;
CREATE TRIGGER set_job_companies_updated_at
  BEFORE UPDATE ON public.job_companies
  FOR EACH ROW
  EXECUTE FUNCTION public.set_company_tables_updated_at();

-- 6. Owner-scoped RLS and least-privilege grants.
--    Browser clients receive SELECT only; mutations flow through the
--    transactional RPC or server-side endpoints so server-managed logo fields,
--    owner invariants, and concurrency locks cannot be bypassed.
ALTER TABLE public.companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_companies ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.companies FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.job_companies FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.companies TO authenticated;
GRANT SELECT ON TABLE public.job_companies TO authenticated;
GRANT ALL ON TABLE public.companies TO service_role;
GRANT ALL ON TABLE public.job_companies TO service_role;

DROP POLICY IF EXISTS "Users can view their own companies" ON public.companies;
CREATE POLICY "Users can view their own companies"
  ON public.companies FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

DROP POLICY IF EXISTS "Users can view their own job company associations" ON public.job_companies;
CREATE POLICY "Users can view their own job company associations"
  ON public.job_companies FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

-- 7. Transactional association RPC.
--    Serializes concurrent same-owner matches, preserves explicit/separated
--    associations, reuses unique compatible names, flags conflicts without
--    fuzzy merging, and never edits public.jobs.
CREATE OR REPLACE FUNCTION public.associate_job_company(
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
  v_user_id UUID;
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
  v_target_company_id UUID := NULL;
  v_target_source TEXT := 'automatic';
  v_target_needs_review BOOLEAN := FALSE;
  v_target_domain_hint TEXT := NULL;
  v_created_company BOOLEAN := FALSE;
  v_is_conflict BOOLEAN := FALSE;
BEGIN
  v_user_id := (select auth.uid());
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  IF p_mode IS NULL OR p_mode NOT IN ('automatic', 'select', 'separate') THEN
    RAISE EXCEPTION 'invalid_association_mode' USING ERRCODE = '22023';
  END IF;

  v_domain_hint := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_domain_hint, ''))), '');
  IF v_domain_hint IS NOT NULL THEN
    IF pg_catalog.char_length(v_domain_hint) > 253
       OR v_domain_hint ~ '[[:space:]]'
       OR v_domain_hint ~ '\.[0-9]+$'
       OR v_domain_hint !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' THEN
      RAISE EXCEPTION 'invalid_domain_hint' USING ERRCODE = '22023';
    END IF;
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
      E'[[:space:]\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF]+',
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

  IF p_expected_association_revision IS NOT NULL THEN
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
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'company_not_found' USING ERRCODE = 'P0002';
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
    IF v_has_existing AND v_existing_assoc.normalized_company_name_snapshot = v_job_norm THEN
      SELECT c.*
      INTO v_company
      FROM public.companies AS c
      WHERE c.id = v_existing_assoc.company_id
        AND c.user_id = v_user_id;

      IF v_existing_assoc.association_source IN ('explicit', 'separated')
         OR v_domain_hint IS NULL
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
    END IF;

    IF v_domain_hint IS NOT NULL AND v_domain_match_count > 1 THEN
      v_is_conflict := TRUE;
    ELSIF v_domain_hint IS NOT NULL AND v_domain_match_count = 1 THEN
      SELECT c.*
      INTO v_company
      FROM public.companies AS c
      WHERE c.id = v_domain_match_id
        AND c.user_id = v_user_id;

      IF v_company.normalized_name = v_job_norm
         AND v_name_match_count <= 1
         AND v_company.review_state <> 'conflict' THEN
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

REVOKE ALL ON FUNCTION public.associate_job_company(UUID, TEXT, TEXT, UUID, TEXT, INTEGER) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.associate_job_company(UUID, TEXT, TEXT, UUID, TEXT, INTEGER) TO authenticated;

COMMENT ON TABLE public.companies IS
  'Account-owned employer identities shared across Job Applications';
COMMENT ON TABLE public.job_companies IS
  'One-to-one same-owner association between a Job Application and its Company';
COMMENT ON FUNCTION public.associate_job_company(UUID, TEXT, TEXT, UUID, TEXT, INTEGER) IS
  'Transactionally associates a persisted job with an account-owned Company without mutating public.jobs';
