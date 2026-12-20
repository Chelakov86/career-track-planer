-- Company logo discovery from job links, Logo.dev Search disambiguation,
-- bounded candidate storage, and atomic provider budget helpers for Phase 3 (#120).
-- Prerequisites:
--   1. public.jobs exists
--   2. migrations/add_companies_and_job_companies.sql has been applied
--   3. migrations/add_company_backfill.sql has been applied
--   4. migrations/add_company_identity_controls.sql has been applied
--   5. migrations/add_company_logo_resolution.sql has been applied
--
-- Keeps all discovery state and candidate lists separate from public.jobs so
-- automatic lookups and candidate confirmation never mutate jobs.updated_at or
-- trigger Application Events. Never promotes provider results to confirmed
-- domains or merges employers automatically.
-- Safe to re-run.

-- 1. Store bounded candidate name/domain pairs (at most 5, never third-party
--    image URLs or raw payloads) on server-only company_logo_resolutions.
ALTER TABLE public.company_logo_resolutions
  ADD COLUMN IF NOT EXISTS candidates JSONB NOT NULL DEFAULT '[]'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.company_logo_resolutions'::regclass
      AND conname = 'company_logo_resolutions_candidates_bounded'
  ) THEN
    ALTER TABLE public.company_logo_resolutions
      ADD CONSTRAINT company_logo_resolutions_candidates_bounded CHECK (
        pg_catalog.jsonb_typeof(candidates) = 'array'
        AND pg_catalog.jsonb_array_length(candidates) <= 5
      );
  END IF;
END
$$;

-- 2. Helper to sanitize bounded candidate arrays at the database boundary:
--    keeps at most 5 distinct valid public domains with non-empty display names,
--    stripping any extra fields (including image URLs).
CREATE OR REPLACE FUNCTION public.sanitize_company_logo_candidates(p_candidates JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_result JSONB := '[]'::jsonb;
  v_seen TEXT[] := ARRAY[]::TEXT[];
  v_elem JSONB;
  v_name TEXT;
  v_domain TEXT;
BEGIN
  IF p_candidates IS NULL OR pg_catalog.jsonb_typeof(p_candidates) <> 'array' THEN
    RETURN '[]'::jsonb;
  END IF;

  FOR v_elem IN
    SELECT elem
    FROM pg_catalog.jsonb_array_elements(p_candidates) AS elem
  LOOP
    EXIT WHEN pg_catalog.jsonb_array_length(v_result) >= 5;
    IF pg_catalog.jsonb_typeof(v_elem) <> 'object' THEN
      CONTINUE;
    END IF;

    v_name := pg_catalog.btrim(COALESCE(v_elem ->> 'name', ''));
    v_domain := pg_catalog.lower(pg_catalog.btrim(COALESCE(v_elem ->> 'domain', '')));

    IF v_name = '' OR pg_catalog.char_length(v_name) > 160 THEN
      CONTINUE;
    END IF;
    IF v_domain = '' OR NOT public.is_valid_company_website_domain(v_domain) THEN
      CONTINUE;
    END IF;
    IF v_domain = ANY(v_seen) THEN
      CONTINUE;
    END IF;

    v_seen := pg_catalog.array_append(v_seen, v_domain);
    v_result := v_result || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('name', v_name, 'domain', v_domain)
    );
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.sanitize_company_logo_candidates(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sanitize_company_logo_candidates(JSONB) TO service_role;

-- 3. Update lifecycle trigger: enqueue replaced/deleted Storage objects and
--    clear resolution state when a user confirms/changes/clears a website or
--    resolves ambiguity, without wiping resolution state when an automatic
--    commit records an unconfirmed discovered domain.
CREATE OR REPLACE FUNCTION public.handle_company_logo_lifecycle()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.logo_object_path IS NOT NULL THEN
      INSERT INTO public.company_logo_storage_cleanup_queue (
        bucket_id,
        object_path,
        user_id,
        company_id
      )
      VALUES (
        'company-logos',
        OLD.logo_object_path,
        OLD.user_id,
        OLD.id
      )
      ON CONFLICT (object_path) DO NOTHING;
    END IF;
    RETURN OLD;
  END IF;

  IF OLD.logo_object_path IS NOT NULL
     AND OLD.logo_object_path IS DISTINCT FROM NEW.logo_object_path THEN
    INSERT INTO public.company_logo_storage_cleanup_queue (
      bucket_id,
      object_path,
      user_id,
      company_id
    )
    VALUES (
      'company-logos',
      OLD.logo_object_path,
      OLD.user_id,
      OLD.id
    )
    ON CONFLICT (object_path) DO NOTHING;
  END IF;

  IF (
    OLD.website_domain IS DISTINCT FROM NEW.website_domain
    AND (
      NEW.domain_provenance IS NULL
      OR NEW.domain_provenance IN ('user_confirmed', 'candidate_confirmed')
    )
  ) OR (
    OLD.domain_provenance IS DISTINCT FROM NEW.domain_provenance
    AND NEW.domain_provenance IN ('user_confirmed', 'candidate_confirmed')
  ) OR (
    OLD.review_state = 'ambiguous'
    AND NEW.review_state = 'none'
  ) THEN
    DELETE FROM public.company_logo_resolutions
    WHERE company_id = NEW.id
      AND user_id = NEW.user_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_company_logo_lifecycle() FROM PUBLIC, anon, authenticated;

-- 4. Owner-scoped read-only RPC returning ONLY safe UI states ('ambiguous' or
--    'missing') and bounded {name, domain} candidates for the signed-in owner.
--    public.company_logo_resolutions itself remains strictly server-only.
CREATE OR REPLACE FUNCTION public.list_company_logo_states()
RETURNS TABLE (
  company_id UUID,
  outcome TEXT,
  candidates JSONB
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
  SELECT
    r.company_id,
    r.last_outcome AS outcome,
    CASE
      WHEN r.last_outcome = 'ambiguous' THEN COALESCE(r.candidates, '[]'::jsonb)
      ELSE '[]'::jsonb
    END AS candidates
  FROM public.company_logo_resolutions AS r
  WHERE r.user_id = v_user_id
    AND r.last_outcome IN ('ambiguous', 'missing')
  ORDER BY r.company_id ASC;
END;
$$;

REVOKE ALL ON FUNCTION public.list_company_logo_states() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_company_logo_states() TO authenticated;

-- 5. Extend update_company_website to accept optional p_domain_provenance
--    ('user_confirmed' or 'candidate_confirmed') while preserving backwards
--    compatibility for 5-argument callers. Clears review_state and stale
--    company_logo_resolutions rows so confirmed choices fix the domain for
--    subsequent refreshes.
DROP FUNCTION IF EXISTS public.update_company_website(UUID, TEXT, INTEGER, UUID, INTEGER);
DROP FUNCTION IF EXISTS public.update_company_website(UUID, TEXT, INTEGER, UUID, INTEGER, TEXT);

CREATE OR REPLACE FUNCTION public.update_company_website(
  p_company_id UUID,
  p_website_domain TEXT,
  p_expected_revision INTEGER,
  p_job_id UUID DEFAULT NULL,
  p_expected_association_revision INTEGER DEFAULT NULL,
  p_domain_provenance TEXT DEFAULT 'user_confirmed'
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
  v_assoc public.job_companies%ROWTYPE;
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

  IF p_domain_provenance IS NULL
     OR p_domain_provenance NOT IN ('user_confirmed', 'candidate_confirmed') THEN
    RAISE EXCEPTION 'invalid_domain_provenance' USING ERRCODE = '22023';
  END IF;

  v_domain := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_website_domain, ''))), '');
  IF v_domain IS NOT NULL AND NOT public.is_valid_company_website_domain(v_domain) THEN
    RAISE EXCEPTION 'invalid_website_domain' USING ERRCODE = '22023';
  END IF;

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

  IF p_job_id IS NOT NULL OR p_expected_association_revision IS NOT NULL THEN
    IF p_job_id IS NULL THEN
      RAISE EXCEPTION 'association_revision_conflict' USING ERRCODE = 'P0001';
    END IF;

    SELECT jc.*
    INTO v_assoc
    FROM public.job_companies AS jc
    WHERE jc.job_id = p_job_id
      AND jc.user_id = v_user_id
    FOR UPDATE;

    IF NOT FOUND
       OR v_assoc.company_id <> v_company.id
       OR v_assoc.needs_review
       OR (p_expected_association_revision IS NOT NULL
           AND v_assoc.revision <> p_expected_association_revision) THEN
      RAISE EXCEPTION 'association_revision_conflict' USING ERRCODE = 'P0001';
    END IF;
  END IF;

  IF v_company.revision <> p_expected_revision THEN
    RAISE EXCEPTION 'company_revision_conflict' USING ERRCODE = 'P0001';
  END IF;

  v_next_provenance := CASE WHEN v_domain IS NOT NULL THEN p_domain_provenance ELSE NULL END;
  v_domain_changed := v_company.website_domain IS DISTINCT FROM v_domain;
  v_clear_provider_logo := v_domain_changed AND v_company.logo_mode = 'automatic';

  UPDATE public.job_companies AS jc
  SET domain_hint = NULL
  WHERE jc.user_id = v_user_id
    AND jc.company_id = v_company.id
    AND jc.domain_hint IS NOT NULL;

  IF NOT v_domain_changed
     AND v_company.domain_provenance IS NOT DISTINCT FROM v_next_provenance
     AND v_company.review_state = 'none' THEN
    DELETE FROM public.company_logo_resolutions
    WHERE company_id = v_company.id
      AND user_id = v_user_id
      AND last_outcome IN ('ambiguous', 'missing');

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

  DELETE FROM public.company_logo_resolutions
  WHERE company_id = v_company.id
    AND user_id = v_user_id;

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

REVOKE ALL ON FUNCTION public.update_company_website(UUID, TEXT, INTEGER, UUID, INTEGER, TEXT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_company_website(UUID, TEXT, INTEGER, UUID, INTEGER, TEXT) TO authenticated;

-- 6. Server-only atomic provider budget reservation/completion RPCs shared by
--    explicit /api/company-logos/search and the logo-download step after an
--    exact search match in /api/company-logos/resolve.
CREATE OR REPLACE FUNCTION public.reserve_company_logo_provider_call(
  p_provider TEXT DEFAULT 'logo_dev',
  p_monthly_call_limit INTEGER DEFAULT 250,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE (
  allowed BOOLEAN,
  retry_at TIMESTAMPTZ,
  pause_reason TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_budget public.company_logo_provider_budgets%ROWTYPE;
  v_monthly_limit INTEGER := GREATEST(1, COALESCE(p_monthly_call_limit, 250));
  v_window_start TIMESTAMPTZ := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_next_window_start TIMESTAMPTZ := (pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('logo_dev', 'hunter') THEN
    RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.company_logo_provider_budgets (
    provider,
    monthly_calls,
    budget_window_start
  )
  VALUES (
    p_provider,
    0,
    v_window_start
  )
  ON CONFLICT (provider) DO NOTHING;

  SELECT b.*
  INTO v_budget
  FROM public.company_logo_provider_budgets AS b
  WHERE b.provider = p_provider
  FOR UPDATE;

  IF v_budget.paused_until IS NOT NULL AND v_budget.paused_until > p_now THEN
    RETURN QUERY
    SELECT FALSE, v_budget.paused_until, v_budget.pause_reason;
    RETURN;
  END IF;

  IF v_budget.budget_window_start >= v_window_start
     AND v_budget.monthly_calls >= v_monthly_limit THEN
    RETURN QUERY
    SELECT FALSE, v_next_window_start, 'credits_exhausted'::TEXT;
    RETURN;
  END IF;

  UPDATE public.company_logo_provider_budgets
  SET
    monthly_calls = CASE
      WHEN budget_window_start < v_window_start THEN 1
      ELSE monthly_calls + 1
    END,
    budget_window_start = CASE
      WHEN budget_window_start < v_window_start THEN v_window_start
      ELSE budget_window_start
    END
  WHERE provider = p_provider;

  RETURN QUERY
  SELECT TRUE, NULL::TIMESTAMPTZ, NULL::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION public.reserve_company_logo_provider_call(TEXT, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_company_logo_provider_call(TEXT, INTEGER, TIMESTAMPTZ)
  TO service_role;

CREATE OR REPLACE FUNCTION public.finish_company_logo_provider_call(
  p_provider TEXT DEFAULT 'logo_dev',
  p_count_provider_call BOOLEAN DEFAULT TRUE,
  p_pause_provider_reason TEXT DEFAULT NULL,
  p_pause_until TIMESTAMPTZ DEFAULT NULL,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_window_start TIMESTAMPTZ := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('logo_dev', 'hunter') THEN
    RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023';
  END IF;

  IF p_pause_provider_reason IS NOT NULL AND p_pause_until IS NOT NULL THEN
    INSERT INTO public.company_logo_provider_budgets (
      provider,
      paused_until,
      pause_reason,
      monthly_calls,
      budget_window_start
    )
    VALUES (
      p_provider,
      p_pause_until,
      p_pause_provider_reason,
      0,
      v_window_start
    )
    ON CONFLICT (provider) DO UPDATE
    SET
      paused_until = GREATEST(
        COALESCE(public.company_logo_provider_budgets.paused_until, EXCLUDED.paused_until),
        EXCLUDED.paused_until
      ),
      pause_reason = CASE
        WHEN public.company_logo_provider_budgets.paused_until IS NOT NULL
             AND public.company_logo_provider_budgets.paused_until > EXCLUDED.paused_until
          THEN public.company_logo_provider_budgets.pause_reason
        ELSE EXCLUDED.pause_reason
      END,
      monthly_calls = CASE
        WHEN NOT p_count_provider_call
             AND public.company_logo_provider_budgets.budget_window_start = v_window_start
          THEN GREATEST(0, public.company_logo_provider_budgets.monthly_calls - 1)
        ELSE public.company_logo_provider_budgets.monthly_calls
      END;
  ELSIF NOT p_count_provider_call THEN
    UPDATE public.company_logo_provider_budgets
    SET monthly_calls = GREATEST(0, monthly_calls - 1)
    WHERE provider = p_provider
      AND budget_window_start = v_window_start;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.finish_company_logo_provider_call(TEXT, BOOLEAN, TEXT, TIMESTAMPTZ, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finish_company_logo_provider_call(TEXT, BOOLEAN, TEXT, TIMESTAMPTZ, TIMESTAMPTZ)
  TO service_role;

-- 7. Update claim_company_logo_resolution to support Companies without a
--    confirmed website, return stored ambiguous outcomes immediately without
--    outbound retries, and surface display_name, domain_provenance, agent
--    domain hints, and listing links from valid linked jobs.
DROP FUNCTION IF EXISTS public.claim_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ);

CREATE OR REPLACE FUNCTION public.claim_company_logo_resolution(
  p_user_id UUID,
  p_company_id UUID,
  p_expected_revision INTEGER,
  p_provider TEXT DEFAULT 'logo_dev',
  p_claim_ttl_seconds INTEGER DEFAULT 30,
  p_max_concurrent INTEGER DEFAULT 2,
  p_freshness_days INTEGER DEFAULT 90,
  p_monthly_call_limit INTEGER DEFAULT 250,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE (
  status TEXT,
  outcome TEXT,
  company_revision INTEGER,
  claim_token UUID,
  claim_expires_at TIMESTAMPTZ,
  retry_at TIMESTAMPTZ,
  website_domain TEXT,
  logo_object_path TEXT,
  logo_provider TEXT,
  logo_etag TEXT,
  logo_verified_at TIMESTAMPTZ,
  attempt_count INTEGER,
  display_name TEXT,
  normalized_name TEXT,
  domain_provenance TEXT,
  candidates JSONB,
  hint_domains TEXT[],
  listing_links TEXT[]
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company public.companies%ROWTYPE;
  v_pref_enabled BOOLEAN := TRUE;
  v_has_valid_link BOOLEAN := FALSE;
  v_res public.company_logo_resolutions%ROWTYPE;
  v_has_res BOOLEAN := FALSE;
  v_budget public.company_logo_provider_budgets%ROWTYPE;
  v_has_budget BOOLEAN := FALSE;
  v_active_claims INTEGER := 0;
  v_earliest_claim_expiry TIMESTAMPTZ := NULL;
  v_new_claim_token UUID := NULL;
  v_new_claim_expires TIMESTAMPTZ := NULL;
  v_claim_ttl INTEGER := GREATEST(5, LEAST(COALESCE(p_claim_ttl_seconds, 30), 120));
  v_max_conc INTEGER := GREATEST(1, LEAST(COALESCE(p_max_concurrent, 2), 10));
  v_fresh_days INTEGER := GREATEST(1, COALESCE(p_freshness_days, 90));
  v_monthly_limit INTEGER := GREATEST(1, COALESCE(p_monthly_call_limit, 250));
  v_window_start TIMESTAMPTZ := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
  v_next_window_start TIMESTAMPTZ := (pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC') + interval '1 month') AT TIME ZONE 'UTC';
  v_is_confirmed_domain BOOLEAN := FALSE;
  v_hint_domains TEXT[] := ARRAY[]::TEXT[];
  v_listing_links TEXT[] := ARRAY[]::TEXT[];
BEGIN
  IF p_user_id IS NULL OR p_company_id IS NULL THEN
    RETURN QUERY
    SELECT 'not_found'::TEXT, NULL::TEXT, NULL::INTEGER, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, 0,
           NULL::TEXT, NULL::TEXT, NULL::TEXT, '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  IF p_provider IS NULL OR p_provider NOT IN ('logo_dev', 'hunter') THEN
    RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('company_logo_resolution:' || p_user_id::TEXT, 0)
  );

  SELECT c.*
  INTO v_company
  FROM public.companies AS c
  WHERE c.id = p_company_id
    AND c.user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY
    SELECT 'not_found'::TEXT, NULL::TEXT, NULL::INTEGER, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, 0,
           NULL::TEXT, NULL::TEXT, NULL::TEXT, '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  IF p_expected_revision IS NULL OR v_company.revision <> p_expected_revision THEN
    RETURN QUERY
    SELECT 'revision_conflict'::TEXT, NULL::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  SELECT p.automatic_lookup_enabled
  INTO v_pref_enabled
  FROM public.company_logo_preferences AS p
  WHERE p.user_id = p_user_id;

  IF NOT FOUND THEN
    v_pref_enabled := TRUE;
  END IF;

  IF NOT v_pref_enabled THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'disabled'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  SELECT r.*
  INTO v_res
  FROM public.company_logo_resolutions AS r
  WHERE r.company_id = p_company_id
    AND r.user_id = p_user_id
  FOR UPDATE;

  v_has_res := FOUND;

  -- Manual mode or identity conflict stop outbound work.
  IF v_company.logo_mode <> 'automatic'
     OR v_company.review_state = 'conflict' THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'disabled'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  -- Ambiguous Companies wait for explicit user choice without automatic retries.
  IF v_company.review_state = 'ambiguous'
     OR (v_has_res AND v_res.last_outcome = 'ambiguous') THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'ambiguous'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
           COALESCE(v_res.attempt_count, 0),
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           COALESCE(v_res.candidates, '[]'::jsonb), ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  v_is_confirmed_domain := (
    v_company.website_domain IS NOT NULL
    AND v_company.domain_provenance IN ('user_confirmed', 'candidate_confirmed')
  );

  IF v_is_confirmed_domain
     AND NOT public.is_valid_company_website_domain(v_company.website_domain) THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'disabled'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  -- Require at least one non-stale, non-review-flagged link to a persisted job
  -- and collect distinct domain hints and listing links from valid links.
  SELECT
    COUNT(*) > 0,
    COALESCE(
      ARRAY_AGG(DISTINCT jc.domain_hint ORDER BY jc.domain_hint)
        FILTER (WHERE jc.domain_hint IS NOT NULL),
      ARRAY[]::TEXT[]
    ),
    COALESCE(
      ARRAY_AGG(
        DISTINCT NULLIF(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(j) ->> 'link', '')), '')
        ORDER BY NULLIF(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(j) ->> 'link', '')), '')
      ) FILTER (
        WHERE NULLIF(pg_catalog.btrim(COALESCE(pg_catalog.to_jsonb(j) ->> 'link', '')), '') IS NOT NULL
      ),
      ARRAY[]::TEXT[]
    )
  INTO v_has_valid_link, v_hint_domains, v_listing_links
  FROM public.job_companies AS jc
  JOIN public.jobs AS j
    ON j.id = jc.job_id
   AND j.user_id = jc.user_id
  WHERE jc.user_id = p_user_id
    AND jc.company_id = p_company_id
    AND jc.needs_review = FALSE
    AND jc.normalized_company_name_snapshot = public.normalize_company_name(COALESCE(j.company, ''));

  IF NOT v_has_valid_link THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'disabled'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  -- Serve fresh cached provider artwork without an outbound provider call.
  IF v_company.logo_object_path IS NOT NULL
     AND v_company.logo_verified_at IS NOT NULL
     AND v_company.logo_verified_at > (p_now - pg_catalog.make_interval(days => v_fresh_days)) THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'ready'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  -- Coalesce concurrent requests across tabs while an unexpired claim exists.
  IF v_has_res
     AND v_res.claim_token IS NOT NULL
     AND v_res.claim_expires_at IS NOT NULL
     AND v_res.claim_expires_at > p_now THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'pending'::TEXT, v_company.revision, NULL::UUID, v_res.claim_expires_at,
           v_res.claim_expires_at, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, v_res.attempt_count,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  -- Honor persisted miss suppression and retry backoff across reloads.
  IF v_has_res
     AND v_res.next_eligible_at IS NOT NULL
     AND v_res.next_eligible_at > p_now THEN
    RETURN QUERY
    SELECT 'done'::TEXT,
           CASE WHEN v_res.last_outcome = 'missing' THEN 'missing'::TEXT ELSE 'deferred'::TEXT END,
           v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ, v_res.next_eligible_at,
           v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, v_res.attempt_count,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  -- After 3 retries (4 failed attempts total), wait for manual retry or changed evidence.
  IF v_has_res
     AND v_res.last_outcome = 'deferred'
     AND v_res.attempt_count >= 4
     AND v_res.next_eligible_at IS NULL THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'deferred'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, v_res.attempt_count,
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  -- Cap active concurrent resolutions per account before locking the shared
  -- provider budget row.
  SELECT COUNT(*)::INTEGER, MIN(r.claim_expires_at)
  INTO v_active_claims, v_earliest_claim_expiry
  FROM public.company_logo_resolutions AS r
  WHERE r.user_id = p_user_id
    AND r.company_id <> p_company_id
    AND r.claim_token IS NOT NULL
    AND r.claim_expires_at > p_now;

  IF v_active_claims >= v_max_conc THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'deferred'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           LEAST(COALESCE(v_earliest_claim_expiry, p_now + interval '5 seconds'), p_now + interval '5 seconds'),
           v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
           COALESCE(v_res.attempt_count, 0),
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  INSERT INTO public.company_logo_provider_budgets (
    provider,
    monthly_calls,
    budget_window_start
  )
  VALUES (
    p_provider,
    0,
    v_window_start
  )
  ON CONFLICT (provider) DO NOTHING;

  SELECT b.*
  INTO v_budget
  FROM public.company_logo_provider_budgets AS b
  WHERE b.provider = p_provider
  FOR UPDATE;

  v_has_budget := FOUND;

  IF v_has_budget
     AND v_budget.paused_until IS NOT NULL
     AND v_budget.paused_until > p_now THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'deferred'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           v_budget.paused_until, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
           COALESCE(v_res.attempt_count, 0),
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  IF v_has_budget
     AND v_budget.budget_window_start >= v_window_start
     AND v_budget.monthly_calls >= v_monthly_limit THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'deferred'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           v_next_window_start, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
           COALESCE(v_res.attempt_count, 0),
           v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
           '[]'::jsonb, ARRAY[]::TEXT[], ARRAY[]::TEXT[];
    RETURN;
  END IF;

  UPDATE public.company_logo_provider_budgets
  SET
    monthly_calls = CASE
      WHEN budget_window_start < v_window_start THEN 1
      ELSE monthly_calls + 1
    END,
    budget_window_start = CASE
      WHEN budget_window_start < v_window_start THEN v_window_start
      ELSE budget_window_start
    END
  WHERE provider = p_provider;

  v_new_claim_token := gen_random_uuid();
  v_new_claim_expires := p_now + pg_catalog.make_interval(secs => v_claim_ttl);

  INSERT INTO public.company_logo_resolutions (
    company_id,
    user_id,
    claim_token,
    claim_expires_at,
    attempt_count,
    last_outcome,
    next_eligible_at,
    last_error_code,
    candidates
  )
  VALUES (
    p_company_id,
    p_user_id,
    v_new_claim_token,
    v_new_claim_expires,
    COALESCE(v_res.attempt_count, 0),
    'pending',
    NULL,
    NULL,
    '[]'::jsonb
  )
  ON CONFLICT (company_id) DO UPDATE
  SET
    claim_token = EXCLUDED.claim_token,
    claim_expires_at = EXCLUDED.claim_expires_at,
    last_outcome = 'pending',
    next_eligible_at = NULL,
    last_error_code = NULL,
    candidates = '[]'::jsonb;

  RETURN QUERY
  SELECT 'claimed'::TEXT, 'pending'::TEXT, v_company.revision, v_new_claim_token, v_new_claim_expires,
         NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
         v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
         COALESCE(v_res.attempt_count, 0),
         v_company.display_name, v_company.normalized_name, v_company.domain_provenance,
         '[]'::jsonb, v_hint_domains, v_listing_links;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  TO service_role;

-- 8. Update commit_company_logo_resolution to support committing artwork for an
--    unconfirmed discovered domain ('provider_exact', 'job_link_hint',
--    'agent_hint') without ever promoting it to a confirmed domain or
--    overwriting a user/candidate-confirmed domain.
DROP FUNCTION IF EXISTS public.commit_company_logo_resolution(UUID, UUID, INTEGER, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.commit_company_logo_resolution(UUID, UUID, INTEGER, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT);

CREATE OR REPLACE FUNCTION public.commit_company_logo_resolution(
  p_user_id UUID,
  p_company_id UUID,
  p_expected_revision INTEGER,
  p_claim_token UUID,
  p_expected_domain TEXT,
  p_provider TEXT,
  p_staged_object_path TEXT,
  p_logo_etag TEXT,
  p_now TIMESTAMPTZ DEFAULT NOW(),
  p_resolved_domain_provenance TEXT DEFAULT NULL
)
RETURNS TABLE (
  committed BOOLEAN,
  outcome TEXT,
  company_revision INTEGER,
  logo_object_path TEXT,
  logo_provider TEXT,
  logo_etag TEXT,
  logo_verified_at TIMESTAMPTZ,
  website_domain TEXT,
  domain_provenance TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_company public.companies%ROWTYPE;
  v_res public.company_logo_resolutions%ROWTYPE;
  v_has_res BOOLEAN := FALSE;
  v_pref_enabled BOOLEAN := TRUE;
  v_has_valid_link BOOLEAN := FALSE;
  v_is_confirmed BOOLEAN := FALSE;
  v_clean_domain TEXT := NULLIF(pg_catalog.lower(pg_catalog.btrim(COALESCE(p_expected_domain, ''))), '');
  v_next_domain TEXT;
  v_next_provenance TEXT;
BEGIN
  IF p_provider IS NULL OR p_provider NOT IN ('logo_dev', 'hunter') THEN
    RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023';
  END IF;

  IF p_resolved_domain_provenance IS NOT NULL
     AND p_resolved_domain_provenance NOT IN ('provider_exact', 'job_link_hint', 'agent_hint') THEN
    RAISE EXCEPTION 'invalid_resolved_domain_provenance' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('company_logo_resolution:' || p_user_id::TEXT, 0)
  );

  SELECT c.*
  INTO v_company
  FROM public.companies AS c
  WHERE c.id = p_company_id
    AND c.user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    IF p_staged_object_path IS NOT NULL THEN
      INSERT INTO public.company_logo_storage_cleanup_queue (bucket_id, object_path, user_id, company_id)
      VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
      ON CONFLICT (object_path) DO NOTHING;
    END IF;
    RETURN QUERY
    SELECT FALSE, 'not_found'::TEXT, NULL::INTEGER, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ,
           NULL::TEXT, NULL::TEXT;
    RETURN;
  END IF;

  SELECT r.*
  INTO v_res
  FROM public.company_logo_resolutions AS r
  WHERE r.company_id = p_company_id
    AND r.user_id = p_user_id
  FOR UPDATE;

  v_has_res := FOUND;

  SELECT p.automatic_lookup_enabled
  INTO v_pref_enabled
  FROM public.company_logo_preferences AS p
  WHERE p.user_id = p_user_id;

  IF NOT FOUND THEN
    v_pref_enabled := TRUE;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.job_companies AS jc
    JOIN public.jobs AS j
      ON j.id = jc.job_id
     AND j.user_id = jc.user_id
    WHERE jc.user_id = p_user_id
      AND jc.company_id = p_company_id
      AND jc.needs_review = FALSE
      AND jc.normalized_company_name_snapshot = public.normalize_company_name(COALESCE(j.company, ''))
  )
  INTO v_has_valid_link;

  IF NOT v_pref_enabled
     OR v_company.logo_mode <> 'automatic'
     OR v_company.review_state <> 'none'
     OR NOT v_has_valid_link THEN
    IF p_staged_object_path IS NOT NULL THEN
      INSERT INTO public.company_logo_storage_cleanup_queue (bucket_id, object_path, user_id, company_id)
      VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
      ON CONFLICT (object_path) DO NOTHING;
    END IF;
    IF v_has_res AND v_res.claim_token = p_claim_token THEN
      UPDATE public.company_logo_resolutions
      SET claim_token = NULL, claim_expires_at = NULL, last_outcome = 'disabled'
      WHERE company_id = p_company_id AND user_id = p_user_id;
    END IF;
    RETURN QUERY
    SELECT FALSE, 'disabled'::TEXT, v_company.revision, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
           v_company.website_domain, v_company.domain_provenance;
    RETURN;
  END IF;

  v_is_confirmed := (
    v_company.website_domain IS NOT NULL
    AND v_company.domain_provenance IN ('user_confirmed', 'candidate_confirmed')
  );

  IF v_company.revision <> p_expected_revision
     OR v_clean_domain IS NULL
     OR NOT public.is_valid_company_website_domain(v_clean_domain)
     OR (v_is_confirmed AND v_company.website_domain IS DISTINCT FROM v_clean_domain)
     OR (NOT v_is_confirmed AND p_resolved_domain_provenance IS NULL)
     OR NOT v_has_res
     OR v_res.claim_token IS DISTINCT FROM p_claim_token
     OR v_res.claim_expires_at IS NULL
     OR v_res.claim_expires_at <= p_now THEN
    IF p_staged_object_path IS NOT NULL THEN
      INSERT INTO public.company_logo_storage_cleanup_queue (bucket_id, object_path, user_id, company_id)
      VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
      ON CONFLICT (object_path) DO NOTHING;
    END IF;
    IF v_has_res AND v_res.claim_token = p_claim_token THEN
      UPDATE public.company_logo_resolutions
      SET claim_token = NULL, claim_expires_at = NULL
      WHERE company_id = p_company_id AND user_id = p_user_id;
    END IF;
    RETURN QUERY
    SELECT FALSE, 'conflict'::TEXT, v_company.revision, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
           v_company.website_domain, v_company.domain_provenance;
    RETURN;
  END IF;

  IF v_is_confirmed THEN
    v_next_domain := v_company.website_domain;
    v_next_provenance := v_company.domain_provenance;
  ELSE
    v_next_domain := v_clean_domain;
    v_next_provenance := p_resolved_domain_provenance;
  END IF;

  UPDATE public.companies AS c
  SET
    website_domain = v_next_domain,
    domain_provenance = v_next_provenance,
    logo_provider = p_provider,
    logo_object_path = COALESCE(p_staged_object_path, c.logo_object_path),
    logo_etag = CASE
      WHEN p_staged_object_path IS NOT NULL THEN p_logo_etag
      ELSE COALESCE(p_logo_etag, c.logo_etag)
    END,
    logo_verified_at = p_now,
    revision = c.revision + 1
  WHERE c.id = p_company_id
    AND c.user_id = p_user_id
  RETURNING * INTO v_company;

  INSERT INTO public.company_logo_resolutions (
    company_id,
    user_id,
    claim_token,
    claim_expires_at,
    attempt_count,
    last_outcome,
    next_eligible_at,
    last_error_code,
    candidates
  )
  VALUES (
    p_company_id,
    p_user_id,
    NULL,
    NULL,
    0,
    'ready',
    NULL,
    NULL,
    '[]'::jsonb
  )
  ON CONFLICT (company_id) DO UPDATE
  SET
    claim_token = NULL,
    claim_expires_at = NULL,
    attempt_count = 0,
    last_outcome = 'ready',
    next_eligible_at = NULL,
    last_error_code = NULL,
    candidates = '[]'::jsonb;

  RETURN QUERY
  SELECT TRUE, 'ready'::TEXT, v_company.revision, v_company.logo_object_path,
         v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
         v_company.website_domain, v_company.domain_provenance;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_company_logo_resolution(UUID, UUID, INTEGER, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_company_logo_resolution(UUID, UUID, INTEGER, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ, TEXT)
  TO service_role;

-- 9. Update release_company_logo_claim to support 'ambiguous' outcomes with
--    bounded {name, domain} candidates and revision-guarded review_state update.
DROP FUNCTION IF EXISTS public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ, JSONB, INTEGER);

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
  v_has_company BOOLEAN := FALSE;
  v_owns_claim BOOLEAN := FALSE;
  v_next_attempts INTEGER := 0;
  v_next_eligible TIMESTAMPTZ := NULL;
  v_provider_delay TIMESTAMPTZ := NULL;
  v_window_start TIMESTAMPTZ := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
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

  v_has_company := FOUND;
  v_current_revision := CASE WHEN v_has_company THEN v_company.revision ELSE NULL END;

  SELECT r.*
  INTO v_res
  FROM public.company_logo_resolutions AS r
  WHERE r.company_id = p_company_id
    AND r.user_id = p_user_id
  FOR UPDATE;

  v_owns_claim := FOUND AND v_res.claim_token IS NOT DISTINCT FROM p_claim_token;

  IF p_pause_provider_reason IS NOT NULL AND p_pause_until IS NOT NULL THEN
    INSERT INTO public.company_logo_provider_budgets (
      provider,
      paused_until,
      pause_reason,
      monthly_calls,
      budget_window_start
    )
    VALUES (
      p_provider,
      p_pause_until,
      p_pause_provider_reason,
      0,
      v_window_start
    )
    ON CONFLICT (provider) DO UPDATE
    SET
      paused_until = GREATEST(
        COALESCE(public.company_logo_provider_budgets.paused_until, EXCLUDED.paused_until),
        EXCLUDED.paused_until
      ),
      pause_reason = CASE
        WHEN public.company_logo_provider_budgets.paused_until IS NOT NULL
             AND public.company_logo_provider_budgets.paused_until > EXCLUDED.paused_until
          THEN public.company_logo_provider_budgets.pause_reason
        ELSE EXCLUDED.pause_reason
      END,
      monthly_calls = CASE
        WHEN v_owns_claim
             AND NOT p_count_provider_call
             AND public.company_logo_provider_budgets.budget_window_start = v_window_start
          THEN GREATEST(0, public.company_logo_provider_budgets.monthly_calls - 1)
        ELSE public.company_logo_provider_budgets.monthly_calls
      END;
  ELSIF v_owns_claim AND NOT p_count_provider_call THEN
    UPDATE public.company_logo_provider_budgets
    SET monthly_calls = GREATEST(0, monthly_calls - 1)
    WHERE provider = p_provider
      AND budget_window_start = v_window_start;
  END IF;

  IF NOT v_owns_claim THEN
    RETURN QUERY
    SELECT p_outcome, p_pause_until, COALESCE(v_res.attempt_count, 0), v_current_revision;
    RETURN;
  END IF;

  IF p_retry_after_seconds IS NOT NULL AND p_retry_after_seconds > 0 THEN
    v_provider_delay := p_now + pg_catalog.make_interval(secs => LEAST(p_retry_after_seconds, 2592000));
  END IF;

  IF p_outcome = 'ambiguous' THEN
    v_clean_candidates := public.sanitize_company_logo_candidates(p_candidates);
    v_next_attempts := 0;
    v_next_eligible := NULL;

    -- Guard review_state update so a late ambiguous search can never overwrite
    -- a user-confirmed domain or concurrent company edit.
    IF v_has_company
       AND (p_expected_revision IS NULL OR v_company.revision = p_expected_revision)
       AND v_company.logo_mode = 'automatic'
       AND v_company.review_state = 'none'
       AND (
         v_company.domain_provenance IS NULL
         OR v_company.domain_provenance NOT IN ('user_confirmed', 'candidate_confirmed')
       ) THEN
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

COMMENT ON FUNCTION public.list_company_logo_states() IS
  'Owner-scoped read-only RPC returning safe ambiguous/missing resolution states and bounded candidate name/domain pairs';
COMMENT ON FUNCTION public.reserve_company_logo_provider_call(TEXT, INTEGER, TIMESTAMPTZ) IS
  'Server-only atomic monthly budget reservation and provider pause check';
COMMENT ON FUNCTION public.finish_company_logo_provider_call(TEXT, BOOLEAN, TEXT, TIMESTAMPTZ, TIMESTAMPTZ) IS
  'Server-only provider call completion helper for unbilled refunds and rate-limit/credit pauses';
