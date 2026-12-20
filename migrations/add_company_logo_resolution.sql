-- Private Logo.dev resolution state, account preferences, orphan cleanup queue,
-- and private Storage policies for Phase 3 (#119).
-- Prerequisites:
--   1. public.jobs exists
--   2. migrations/add_companies_and_job_companies.sql has been applied
--   3. migrations/add_company_backfill.sql has been applied
--   4. migrations/add_company_identity_controls.sql has been applied
--
-- Keeps all logo resolution metadata and claims separate from public.jobs so
-- automatic lookups never mutate jobs.updated_at or trigger Application Events.
-- Safe to re-run.

-- 1. Account-level automatic lookup preference with owner-scoped RLS and revision.
--    A successfully read absent row means automatic lookup defaults ON.
CREATE TABLE IF NOT EXISTS public.company_logo_preferences (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  automatic_lookup_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS set_company_logo_preferences_updated_at ON public.company_logo_preferences;
CREATE TRIGGER set_company_logo_preferences_updated_at
  BEFORE UPDATE ON public.company_logo_preferences
  FOR EACH ROW
  EXECUTE FUNCTION public.set_company_tables_updated_at();

ALTER TABLE public.company_logo_preferences ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.company_logo_preferences FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.company_logo_preferences TO authenticated;
GRANT ALL ON TABLE public.company_logo_preferences TO service_role;

DROP POLICY IF EXISTS "Users can view their own company logo preferences" ON public.company_logo_preferences;
CREATE POLICY "Users can view their own company logo preferences"
  ON public.company_logo_preferences FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

-- 2. Partial index on companies.logo_object_path so Storage RLS checks stay fast.
CREATE INDEX IF NOT EXISTS idx_companies_user_logo_object_path
  ON public.companies (user_id, logo_object_path)
  WHERE logo_object_path IS NOT NULL;

-- 3. Server-only per-Company resolution claim and retry/cooldown state.
CREATE TABLE IF NOT EXISTS public.company_logo_resolutions (
  company_id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  claim_token UUID,
  claim_expires_at TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  last_outcome TEXT CHECK (
    last_outcome IS NULL OR last_outcome IN (
      'ready',
      'pending',
      'missing',
      'deferred',
      'disabled',
      'ambiguous'
    )
  ),
  next_eligible_at TIMESTAMPTZ,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT company_logo_resolutions_company_owner_fkey
    FOREIGN KEY (user_id, company_id)
    REFERENCES public.companies (user_id, id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_company_logo_resolutions_user_active_claim
  ON public.company_logo_resolutions (user_id, claim_expires_at)
  WHERE claim_token IS NOT NULL;

DROP TRIGGER IF EXISTS set_company_logo_resolutions_updated_at ON public.company_logo_resolutions;
CREATE TRIGGER set_company_logo_resolutions_updated_at
  BEFORE UPDATE ON public.company_logo_resolutions
  FOR EACH ROW
  EXECUTE FUNCTION public.set_company_tables_updated_at();

ALTER TABLE public.company_logo_resolutions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.company_logo_resolutions FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.company_logo_resolutions TO service_role;

-- 4. Server-only provider free-allowance / rate-limit state (no paid overages).
CREATE TABLE IF NOT EXISTS public.company_logo_provider_budgets (
  provider TEXT PRIMARY KEY CHECK (provider IN ('logo_dev', 'hunter')),
  paused_until TIMESTAMPTZ,
  pause_reason TEXT CHECK (
    pause_reason IS NULL OR pause_reason IN ('rate_limited', 'credits_exhausted')
  ),
  monthly_calls INTEGER NOT NULL DEFAULT 0 CHECK (monthly_calls >= 0),
  budget_window_start TIMESTAMPTZ NOT NULL DEFAULT (pg_catalog.date_trunc('month', NOW() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DROP TRIGGER IF EXISTS set_company_logo_provider_budgets_updated_at ON public.company_logo_provider_budgets;
CREATE TRIGGER set_company_logo_provider_budgets_updated_at
  BEFORE UPDATE ON public.company_logo_provider_budgets
  FOR EACH ROW
  EXECUTE FUNCTION public.set_company_tables_updated_at();

ALTER TABLE public.company_logo_provider_budgets ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.company_logo_provider_budgets FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.company_logo_provider_budgets TO service_role;

-- 5. Server-only orphaned Storage object cleanup queue with retry tracking.
CREATE TABLE IF NOT EXISTS public.company_logo_storage_cleanup_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bucket_id TEXT NOT NULL DEFAULT 'company-logos',
  object_path TEXT NOT NULL UNIQUE,
  user_id UUID,
  company_id UUID,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_company_logo_cleanup_due
  ON public.company_logo_storage_cleanup_queue (next_attempt_at, id);

DROP TRIGGER IF EXISTS set_company_logo_storage_cleanup_queue_updated_at ON public.company_logo_storage_cleanup_queue;
CREATE TRIGGER set_company_logo_storage_cleanup_queue_updated_at
  BEFORE UPDATE ON public.company_logo_storage_cleanup_queue
  FOR EACH ROW
  EXECUTE FUNCTION public.set_company_tables_updated_at();

ALTER TABLE public.company_logo_storage_cleanup_queue ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.company_logo_storage_cleanup_queue FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.company_logo_storage_cleanup_queue TO service_role;

-- 6. Automatically enqueue replaced or deleted Company logo paths for Storage
--    cleanup and reset resolution cooldowns whenever website_domain changes.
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

  IF OLD.website_domain IS DISTINCT FROM NEW.website_domain THEN
    DELETE FROM public.company_logo_resolutions
    WHERE company_id = NEW.id
      AND user_id = NEW.user_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_company_logo_lifecycle() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_company_logo_lifecycle ON public.companies;
CREATE TRIGGER trg_company_logo_lifecycle
  AFTER UPDATE OR DELETE ON public.companies
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_company_logo_lifecycle();

-- 7. Server-only transactional claim RPC.
--    Enforces ownership, revision, preference, valid confirmed domain, active
--    non-stale link, freshness window, cooldowns, provider budget pause,
--    cross-tab coalescing via expiring claim, and per-account concurrency cap.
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
  attempt_count INTEGER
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
BEGIN
  IF p_user_id IS NULL OR p_company_id IS NULL THEN
    RETURN QUERY
    SELECT 'not_found'::TEXT, NULL::TEXT, NULL::INTEGER, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, 0;
    RETURN;
  END IF;

  IF p_provider IS NULL OR p_provider NOT IN ('logo_dev', 'hunter') THEN
    RAISE EXCEPTION 'invalid_provider' USING ERRCODE = '22023';
  END IF;

  -- Serialize claim decisions per account so the 2-concurrent cap and cross-tab
  -- coalescing are atomic.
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
           NULL::TIMESTAMPTZ, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, 0;
    RETURN;
  END IF;

  IF p_expected_revision IS NULL OR v_company.revision <> p_expected_revision THEN
    RETURN QUERY
    SELECT 'revision_conflict'::TEXT, NULL::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0;
    RETURN;
  END IF;

  -- Read account preference; absent row defaults ON.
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
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0;
    RETURN;
  END IF;

  -- Manual mode, review flags, or missing/unconfirmed domain stop outbound work.
  IF v_company.logo_mode <> 'automatic'
     OR v_company.review_state <> 'none'
     OR v_company.website_domain IS NULL
     OR v_company.domain_provenance NOT IN ('user_confirmed', 'candidate_confirmed')
     OR NOT public.is_valid_company_website_domain(v_company.website_domain) THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'disabled'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0;
    RETURN;
  END IF;

  -- Require at least one non-stale, non-review-flagged link to a persisted job.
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

  IF NOT v_has_valid_link THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'disabled'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0;
    RETURN;
  END IF;

  -- Serve fresh cached provider artwork without an outbound provider call.
  IF v_company.logo_object_path IS NOT NULL
     AND v_company.logo_verified_at IS NOT NULL
     AND v_company.logo_verified_at > (p_now - pg_catalog.make_interval(days => v_fresh_days)) THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'ready'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, 0;
    RETURN;
  END IF;

  SELECT r.*
  INTO v_res
  FROM public.company_logo_resolutions AS r
  WHERE r.company_id = p_company_id
    AND r.user_id = p_user_id
  FOR UPDATE;

  v_has_res := FOUND;

  -- Coalesce concurrent requests across tabs while an unexpired claim exists.
  IF v_has_res
     AND v_res.claim_token IS NOT NULL
     AND v_res.claim_expires_at IS NOT NULL
     AND v_res.claim_expires_at > p_now THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'pending'::TEXT, v_company.revision, NULL::UUID, v_res.claim_expires_at,
           v_res.claim_expires_at, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, v_res.attempt_count;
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
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, v_res.attempt_count;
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
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at, v_res.attempt_count;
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
           COALESCE(v_res.attempt_count, 0);
    RETURN;
  END IF;

  -- Lock the provider budget row and reserve one call atomically so concurrent
  -- accounts cannot overshoot the monthly free-credit cap.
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
           COALESCE(v_res.attempt_count, 0);
    RETURN;
  END IF;

  IF v_has_budget
     AND v_budget.budget_window_start >= v_window_start
     AND v_budget.monthly_calls >= v_monthly_limit THEN
    RETURN QUERY
    SELECT 'done'::TEXT, 'deferred'::TEXT, v_company.revision, NULL::UUID, NULL::TIMESTAMPTZ,
           v_next_window_start, v_company.website_domain, v_company.logo_object_path,
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
           COALESCE(v_res.attempt_count, 0);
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
    last_error_code
  )
  VALUES (
    p_company_id,
    p_user_id,
    v_new_claim_token,
    v_new_claim_expires,
    COALESCE(v_res.attempt_count, 0),
    'pending',
    NULL,
    NULL
  )
  ON CONFLICT (company_id) DO UPDATE
  SET
    claim_token = EXCLUDED.claim_token,
    claim_expires_at = EXCLUDED.claim_expires_at,
    last_outcome = 'pending',
    next_eligible_at = NULL,
    last_error_code = NULL;

  RETURN QUERY
  SELECT 'claimed'::TEXT, 'pending'::TEXT, v_company.revision, v_new_claim_token, v_new_claim_expires,
         NULL::TIMESTAMPTZ, v_company.website_domain, v_company.logo_object_path,
         v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at,
         COALESCE(v_res.attempt_count, 0);
END;
$$;

REVOKE ALL ON FUNCTION public.claim_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_company_logo_resolution(UUID, UUID, INTEGER, TEXT, INTEGER, INTEGER, INTEGER, INTEGER, TIMESTAMPTZ)
  TO service_role;

-- 8. Server-only transactional commit RPC.
--    Re-verifies owner, active claim, revision, unchanged domain, automatic
--    mode, preference, and active link before swapping the pointer. Enqueues
--    any unreferenced staged object on rejection so orphans never accumulate.
CREATE OR REPLACE FUNCTION public.commit_company_logo_resolution(
  p_user_id UUID,
  p_company_id UUID,
  p_expected_revision INTEGER,
  p_claim_token UUID,
  p_expected_domain TEXT,
  p_provider TEXT,
  p_staged_object_path TEXT,
  p_logo_etag TEXT,
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE (
  committed BOOLEAN,
  outcome TEXT,
  company_revision INTEGER,
  logo_object_path TEXT,
  logo_provider TEXT,
  logo_etag TEXT,
  logo_verified_at TIMESTAMPTZ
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
BEGIN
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
    IF p_staged_object_path IS NOT NULL THEN
      INSERT INTO public.company_logo_storage_cleanup_queue (bucket_id, object_path, user_id, company_id)
      VALUES ('company-logos', p_staged_object_path, p_user_id, p_company_id)
      ON CONFLICT (object_path) DO NOTHING;
    END IF;
    RETURN QUERY
    SELECT FALSE, 'not_found'::TEXT, NULL::INTEGER, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ;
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
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at;
    RETURN;
  END IF;

  IF v_company.revision <> p_expected_revision
     OR v_company.website_domain IS DISTINCT FROM p_expected_domain
     OR v_company.domain_provenance NOT IN ('user_confirmed', 'candidate_confirmed')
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
           v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at;
    RETURN;
  END IF;

  -- Swap pointer (trg_company_logo_lifecycle automatically enqueues the old path).
  -- Clear any previous ETag when replacing the object with an ETag-less response.
  UPDATE public.companies AS c
  SET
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

  UPDATE public.company_logo_resolutions
  SET
    claim_token = NULL,
    claim_expires_at = NULL,
    attempt_count = 0,
    last_outcome = 'ready',
    next_eligible_at = NULL,
    last_error_code = NULL
  WHERE company_id = p_company_id
    AND user_id = p_user_id;

  RETURN QUERY
  SELECT TRUE, 'ready'::TEXT, v_company.revision, v_company.logo_object_path,
         v_company.logo_provider, v_company.logo_etag, v_company.logo_verified_at;
END;
$$;

REVOKE ALL ON FUNCTION public.commit_company_logo_resolution(UUID, UUID, INTEGER, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.commit_company_logo_resolution(UUID, UUID, INTEGER, UUID, TEXT, TEXT, TEXT, TEXT, TIMESTAMPTZ)
  TO service_role;

-- 9. Server-only release RPC for misses, temporary errors, indexing, rate limits
--    and exhausted free credits.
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
  p_now TIMESTAMPTZ DEFAULT NOW()
)
RETURNS TABLE (
  outcome TEXT,
  retry_at TIMESTAMPTZ,
  attempt_count INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_res public.company_logo_resolutions%ROWTYPE;
  v_owns_claim BOOLEAN := FALSE;
  v_next_attempts INTEGER := 0;
  v_next_eligible TIMESTAMPTZ := NULL;
  v_provider_delay TIMESTAMPTZ := NULL;
  v_window_start TIMESTAMPTZ := pg_catalog.date_trunc('month', p_now AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('missing', 'deferred', 'disabled') THEN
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
      paused_until = GREATEST(COALESCE(public.company_logo_provider_budgets.paused_until, EXCLUDED.paused_until), EXCLUDED.paused_until),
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
    -- Refund the call reserved by claim_company_logo_resolution when no billed
    -- provider call actually occurred in the active budget window.
    UPDATE public.company_logo_provider_budgets
    SET monthly_calls = GREATEST(0, monthly_calls - 1)
    WHERE provider = p_provider
      AND budget_window_start = v_window_start;
  END IF;

  IF NOT v_owns_claim THEN
    RETURN QUERY
    SELECT p_outcome, p_pause_until, COALESCE(v_res.attempt_count, 0);
    RETURN;
  END IF;

  IF p_retry_after_seconds IS NOT NULL AND p_retry_after_seconds > 0 THEN
    v_provider_delay := p_now + pg_catalog.make_interval(secs => LEAST(p_retry_after_seconds, 2592000));
  END IF;

  IF p_outcome = 'missing' THEN
    v_next_attempts := 0;
    v_next_eligible := GREATEST(p_now + interval '30 days', COALESCE(v_provider_delay, p_now + interval '30 days'));
  ELSIF p_outcome = 'disabled' THEN
    v_next_attempts := v_res.attempt_count;
    v_next_eligible := NULL;
  ELSIF p_pause_provider_reason IS NOT NULL THEN
    -- Provider rate limit or credit exhaustion does not consume per-Company retries.
    v_next_attempts := v_res.attempt_count;
    v_next_eligible := COALESCE(p_pause_until, v_provider_delay, p_now + interval '15 minutes');
  ELSE
    -- Transient failure / indexing / invalid image backoff: 15m -> 24h -> 7d,
    -- then stop automatic retries until manual retry or changed evidence.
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
    last_error_code = p_error_code
  WHERE company_id = p_company_id
    AND user_id = p_user_id;

  RETURN QUERY
  SELECT p_outcome, v_next_eligible, v_next_attempts;
END;
$$;

REVOKE ALL ON FUNCTION public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_company_logo_claim(UUID, UUID, UUID, TEXT, TEXT, INTEGER, TEXT, TEXT, TIMESTAMPTZ, BOOLEAN, TEXT, TIMESTAMPTZ)
  TO service_role;

-- 10. Private company-logos Storage bucket and owner-scoped current-reference
--     SELECT-only RLS policy (writes are server-only via service_role).
DO $$
BEGIN
  IF to_regclass('storage.buckets') IS NOT NULL
     AND to_regclass('storage.objects') IS NOT NULL THEN
    INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    VALUES (
      'company-logos',
      'company-logos',
      FALSE,
      524288,
      ARRAY['image/webp', 'image/png']
    )
    ON CONFLICT (id) DO UPDATE
    SET
      public = FALSE,
      file_size_limit = EXCLUDED.file_size_limit,
      allowed_mime_types = EXCLUDED.allowed_mime_types;

    DROP POLICY IF EXISTS "Users can view their own current company logos" ON storage.objects;
    CREATE POLICY "Users can view their own current company logos"
      ON storage.objects FOR SELECT
      TO authenticated
      USING (
        bucket_id = 'company-logos'
        AND (storage.foldername(name))[1] = (select auth.uid())::text
        AND EXISTS (
          SELECT 1
          FROM public.companies AS c
          WHERE c.user_id = (select auth.uid())
            AND c.logo_object_path = storage.objects.name
        )
      );
  END IF;
END
$$;

COMMENT ON TABLE public.company_logo_preferences IS
  'Owner-scoped automatic logo lookup preference with revision; absent row defaults enabled';
COMMENT ON TABLE public.company_logo_resolutions IS
  'Server-only per-Company resolution claim, retry count, and cooldown metadata';
COMMENT ON TABLE public.company_logo_provider_budgets IS
  'Server-only provider quota and rate-limit pause state to prevent paid overages';
COMMENT ON TABLE public.company_logo_storage_cleanup_queue IS
  'Server-only queue of unreferenced company-logos Storage paths pending deletion';
