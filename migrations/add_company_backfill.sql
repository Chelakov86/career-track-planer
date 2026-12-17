-- Rerunnable owner-scoped Company backfill for Phase 2 (#117).
-- Prerequisites:
--   1. public.jobs exists
--   2. migrations/add_companies_and_job_companies.sql has been applied
--
-- Reuses the exact transactional matching rules of public.associate_job_company
-- without ever mutating public.jobs, public.interview_rounds, or
-- public.application_events, and makes zero external provider calls.
-- Safe to re-run.

-- 1. Extract the transactional owner-scoped association logic into an internal
--    helper shared by both the authenticated RPC and the manual backfill.
--    Revoked from PUBLIC, anon, and authenticated so browser clients can only
--    act on auth.uid() via public.associate_job_company.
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
    -- Automatic repair must never override an explicit or separated choice: if an older
    -- client changed the job's company text on an explicit/separated association, preserve
    -- the chosen Company and association_source while flagging needs_review = TRUE.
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

REVOKE ALL ON FUNCTION public.associate_job_company_for_owner(UUID, UUID, TEXT, TEXT, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.associate_job_company_for_owner(UUID, UUID, TEXT, TEXT, UUID, TEXT, INTEGER)
  TO service_role;

-- 2. Keep public.associate_job_company as the authenticated wrapper delegating
--    to the shared owner-scoped matcher.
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
BEGIN
  v_user_id := (select auth.uid());
  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'not_authenticated' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT *
  FROM public.associate_job_company_for_owner(
    v_user_id,
    p_job_id,
    p_expected_company_name,
    p_mode,
    p_selected_company_id,
    p_domain_hint,
    p_expected_association_revision
  );
END;
$$;

REVOKE ALL ON FUNCTION public.associate_job_company(UUID, TEXT, TEXT, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.associate_job_company(UUID, TEXT, TEXT, UUID, TEXT, INTEGER)
  TO authenticated;

-- 3. Rerunnable manual backfill scoped strictly by owner.
--    Pass p_user_id to backfill a single account, or NULL to iterate owners
--    deterministically one account at a time. Never modifies public.jobs,
--    public.interview_rounds, or public.application_events.
CREATE OR REPLACE FUNCTION public.backfill_job_companies(
  p_user_id UUID DEFAULT NULL
)
RETURNS TABLE (
  user_id UUID,
  total_jobs INTEGER,
  linked_count INTEGER,
  repaired_count INTEGER,
  preserved_count INTEGER,
  created_companies_count INTEGER,
  conflict_count INTEGER,
  skipped_blank_count INTEGER,
  error_count INTEGER,
  exceptions JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_owner RECORD;
  v_job RECORD;
  v_existing_assoc RECORD;
  v_result RECORD;
  v_had_existing BOOLEAN;
  v_seen_any_owner BOOLEAN := FALSE;
  v_job_norm TEXT;
  v_total_jobs INTEGER;
  v_linked_count INTEGER;
  v_repaired_count INTEGER;
  v_preserved_count INTEGER;
  v_created_companies_count INTEGER;
  v_conflict_count INTEGER;
  v_skipped_blank_count INTEGER;
  v_error_count INTEGER;
  v_exceptions JSONB;
BEGIN
  FOR v_owner IN
    SELECT DISTINCT j.user_id AS owner_id
    FROM public.jobs AS j
    WHERE p_user_id IS NULL OR j.user_id = p_user_id
    ORDER BY j.user_id ASC
  LOOP
    v_seen_any_owner := TRUE;
    v_total_jobs := 0;
    v_linked_count := 0;
    v_repaired_count := 0;
    v_preserved_count := 0;
    v_created_companies_count := 0;
    v_conflict_count := 0;
    v_skipped_blank_count := 0;
    v_error_count := 0;
    v_exceptions := '[]'::jsonb;

    -- Serialize with live association calls for this owner only.
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('associate_job_company:' || v_owner.owner_id::TEXT, 0)
    );

    FOR v_job IN
      SELECT j.id, j.company
      FROM public.jobs AS j
      WHERE j.user_id = v_owner.owner_id
      ORDER BY j.date_added ASC NULLS LAST, j.id ASC
    LOOP
      v_total_jobs := v_total_jobs + 1;
      v_job_norm := public.normalize_company_name(COALESCE(v_job.company, ''));

      IF v_job_norm = '' THEN
        v_skipped_blank_count := v_skipped_blank_count + 1;
        v_exceptions := v_exceptions || pg_catalog.jsonb_build_array(
          pg_catalog.jsonb_build_object(
            'job_id', v_job.id,
            'reason', 'blank_company_name',
            'detail', 'Skipped job with blank company name'
          )
        );
        CONTINUE;
      END IF;

      SELECT
        jc.company_id,
        jc.normalized_company_name_snapshot,
        jc.association_source,
        jc.needs_review,
        jc.revision
      INTO v_existing_assoc
      FROM public.job_companies AS jc
      WHERE jc.job_id = v_job.id
        AND jc.user_id = v_owner.owner_id;

      v_had_existing := FOUND;

      -- Preserve already-valid links, explicit/separated choices already flagged
      -- for review, and existing conflict links so repeated runs create no duplicates.
      IF v_had_existing
         AND (
           v_existing_assoc.normalized_company_name_snapshot = v_job_norm
           OR (
             v_existing_assoc.association_source IN ('explicit', 'separated')
             AND v_existing_assoc.needs_review
           )
         ) THEN
        v_preserved_count := v_preserved_count + 1;
        IF v_existing_assoc.needs_review THEN
          v_exceptions := v_exceptions || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'job_id', v_job.id,
              'company_id', v_existing_assoc.company_id,
              'reason', CASE
                WHEN v_existing_assoc.normalized_company_name_snapshot <> v_job_norm
                  THEN 'existing_explicit_stale_needs_review'
                ELSE 'existing_conflict_needs_review'
              END,
              'detail', CASE
                WHEN v_existing_assoc.normalized_company_name_snapshot <> v_job_norm
                  THEN 'Preserved explicit/separated association whose employer text changed; awaiting manual review'
                ELSE 'Preserved existing conflict link awaiting manual review'
              END
            )
          );
        END IF;
        CONTINUE;
      END IF;

      BEGIN
        SELECT *
        INTO v_result
        FROM public.associate_job_company_for_owner(
          v_owner.owner_id,
          v_job.id,
          v_job.company,
          'automatic',
          NULL,
          NULL,
          CASE WHEN v_had_existing THEN v_existing_assoc.revision ELSE NULL END
        );

        IF v_result.created_company THEN
          v_created_companies_count := v_created_companies_count + 1;
        END IF;

        IF v_result.needs_review THEN
          v_conflict_count := v_conflict_count + 1;
          v_exceptions := v_exceptions || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'job_id', v_job.id,
              'company_id', v_result.company_id,
              'reason', CASE
                WHEN v_had_existing AND v_existing_assoc.association_source IN ('explicit', 'separated')
                  THEN 'explicit_stale_needs_review'
                WHEN v_had_existing
                  THEN 'repaired_conflict_needs_review'
                ELSE 'conflict_needs_review'
              END,
              'detail', CASE
                WHEN v_had_existing AND v_existing_assoc.association_source IN ('explicit', 'separated')
                  THEN 'Preserved explicit/separated association and flagged for review after employer text changed'
                ELSE 'Flagged for manual review due to ambiguous or conflicting company match'
              END
            )
          );
        ELSIF v_had_existing THEN
          v_repaired_count := v_repaired_count + 1;
        ELSE
          v_linked_count := v_linked_count + 1;
        END IF;
      EXCEPTION
        WHEN OTHERS THEN
          v_error_count := v_error_count + 1;
          v_exceptions := v_exceptions || pg_catalog.jsonb_build_array(
            pg_catalog.jsonb_build_object(
              'job_id', v_job.id,
              'reason', 'error',
              'detail', SQLERRM
            )
          );
      END;
    END LOOP;

    RETURN QUERY
    SELECT
      v_owner.owner_id,
      v_total_jobs,
      v_linked_count,
      v_repaired_count,
      v_preserved_count,
      v_created_companies_count,
      v_conflict_count,
      v_skipped_blank_count,
      v_error_count,
      v_exceptions;
  END LOOP;

  IF p_user_id IS NOT NULL AND NOT v_seen_any_owner THEN
    RETURN QUERY
    SELECT
      p_user_id,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      '[]'::jsonb;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.backfill_job_companies(UUID)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.backfill_job_companies(UUID)
  TO service_role;

COMMENT ON FUNCTION public.associate_job_company_for_owner(UUID, UUID, TEXT, TEXT, UUID, TEXT, INTEGER) IS
  'Internal owner-scoped transactional matcher shared by associate_job_company and backfill_job_companies';
COMMENT ON FUNCTION public.backfill_job_companies(UUID) IS
  'Rerunnable manual backfill scoped per owner; reuses transactional matching rules without mutating public.jobs or history';

-- Manual execution & reconciliation queries (run in Supabase SQL Editor):
--
-- Single owner:
--   SELECT * FROM public.backfill_job_companies('00000000-0000-0000-0000-000000000000'::uuid);
--
-- All owners (iterated owner-by-owner):
--   SELECT * FROM public.backfill_job_companies(NULL);
--
-- Reconciliation check (unlinked_non_blank and stale_links should be 0):
--   SELECT
--     j.user_id,
--     COUNT(*) AS total_jobs,
--     COUNT(*) FILTER (WHERE public.normalize_company_name(COALESCE(j.company, '')) = '') AS blank_company_jobs,
--     COUNT(*) FILTER (
--       WHERE public.normalize_company_name(COALESCE(j.company, '')) <> ''
--         AND jc.job_id IS NULL
--     ) AS unlinked_non_blank,
--     COUNT(*) FILTER (
--       WHERE public.normalize_company_name(COALESCE(j.company, '')) <> ''
--         AND jc.job_id IS NOT NULL
--         AND jc.normalized_company_name_snapshot <> public.normalize_company_name(COALESCE(j.company, ''))
--         AND NOT (jc.association_source IN ('explicit', 'separated') AND jc.needs_review IS TRUE)
--     ) AS stale_links,
--     COUNT(*) FILTER (WHERE jc.needs_review IS TRUE) AS needs_review_links,
--     COUNT(*) FILTER (
--       WHERE jc.job_id IS NOT NULL
--         AND jc.normalized_company_name_snapshot = public.normalize_company_name(COALESCE(j.company, ''))
--         AND jc.needs_review IS FALSE
--     ) AS clean_valid_links
--   FROM public.jobs AS j
--   LEFT JOIN public.job_companies AS jc
--     ON jc.job_id = j.id
--    AND jc.user_id = j.user_id
--   GROUP BY j.user_id
--   ORDER BY j.user_id;
