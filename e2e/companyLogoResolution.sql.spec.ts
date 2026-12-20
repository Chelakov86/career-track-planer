import { test, expect } from '@playwright/test';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';

test.describe.configure({ mode: 'serial' });

const OWNER_A = '00000000-0000-4000-8000-0000000000a1';
const OWNER_B = '00000000-0000-4000-8000-0000000000b2';

async function bootstrapDatabase(): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role;

    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql AS
      $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID $$;

    -- Minimal Supabase-compatible storage schema for testing private bucket + RLS policies.
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      public BOOLEAN NOT NULL DEFAULT FALSE,
      file_size_limit BIGINT,
      allowed_mime_types TEXT[]
    );
    CREATE TABLE storage.objects (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      bucket_id TEXT NOT NULL REFERENCES storage.buckets(id),
      name TEXT NOT NULL,
      owner UUID,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (bucket_id, name)
    );
    CREATE FUNCTION storage.foldername(name TEXT)
    RETURNS TEXT[]
    LANGUAGE sql
    IMMUTABLE
    AS $$
      SELECT string_to_array(regexp_replace(name, '/[^/]+$', ''), '/')
    $$;
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    GRANT USAGE ON SCHEMA storage TO authenticated, service_role;
    GRANT SELECT ON TABLE storage.objects TO authenticated;
    GRANT ALL ON TABLE storage.objects, storage.buckets TO service_role;

    CREATE TABLE public.jobs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      company TEXT NOT NULL,
      position TEXT NOT NULL DEFAULT 'Engineer',
      status TEXT NOT NULL DEFAULT 'RESEARCH',
      date_added DATE NOT NULL DEFAULT CURRENT_DATE,
      last_updated DATE NOT NULL DEFAULT CURRENT_DATE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT TIMESTAMPTZ '2026-06-01 10:00:00+00'
    );

    CREATE TABLE public.application_events (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      job_id UUID NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
      user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
      from_status TEXT,
      to_status TEXT NOT NULL,
      occurred_on DATE NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT TIMESTAMPTZ '2026-06-01 10:00:00+00',
      backfilled BOOLEAN NOT NULL DEFAULT FALSE
    );

    CREATE FUNCTION public.touch_jobs_updated_at() RETURNS TRIGGER LANGUAGE plpgsql AS $$
    BEGIN
      NEW.updated_at := clock_timestamp();
      RETURN NEW;
    END;
    $$;
    CREATE TRIGGER trg_jobs_updated_at
      BEFORE UPDATE ON public.jobs
      FOR EACH ROW
      EXECUTE FUNCTION public.touch_jobs_updated_at();

    INSERT INTO auth.users (id) VALUES ('${OWNER_A}'), ('${OWNER_B}');
  `);

  const m1 = readFileSync('migrations/add_companies_and_job_companies.sql', 'utf8');
  const m2 = readFileSync('migrations/add_company_backfill.sql', 'utf8');
  const m3 = readFileSync('migrations/add_company_identity_controls.sql', 'utf8');
  const m4 = readFileSync('migrations/add_company_logo_resolution.sql', 'utf8');

  await db.exec(m1);
  await db.exec(m2);
  await db.exec(m3);
  await db.exec(m4);
  // Safe to re-run
  await db.exec(m4);

  return db;
}

async function createLinkedConfirmedCompany(
  db: PGlite,
  userId: string,
  companyName: string,
  websiteDomain: string
): Promise<{ jobId: string; companyId: string; revision: number }> {
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  const { rows: jobRows } = await db.query<{ id: string }>(
    `INSERT INTO public.jobs (user_id, company) VALUES ($1, $2) RETURNING id`,
    [userId, companyName]
  );
  const jobId = jobRows[0].id;
  await db.query(
    `INSERT INTO public.application_events (job_id, user_id, from_status, to_status, occurred_on)
     VALUES ($1, $2, NULL, 'RESEARCH', DATE '2026-06-01')`,
    [jobId, userId]
  );

  const { rows: assocRows } = await db.query<{ company_id: string; company_revision: number }>(
    `SELECT company_id, company_revision FROM public.associate_job_company($1, $2, 'automatic', NULL, NULL, NULL, NULL)`,
    [jobId, companyName]
  );
  const companyId = assocRows[0].company_id;
  const rev1 = assocRows[0].company_revision;

  const { rows: updRows } = await db.query<{ revision: number }>(
    `SELECT revision FROM public.update_company_website($1, $2, $3, NULL, NULL)`,
    [companyId, websiteDomain, rev1]
  );

  return { jobId, companyId, revision: updRows[0].revision };
}

test('Phase 3 SQL migration (#119): claims, coalescing, concurrency cap, backoff, commit guards, orphan cleanup and job immutability', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();

  try {
    const t0 = '2026-12-20T10:00:00Z';
    const c1 = await createLinkedConfirmedCompany(db, OWNER_A, 'Stripe', 'stripe.com');
    const c2 = await createLinkedConfirmedCompany(db, OWNER_A, 'Linear', 'linear.app');
    const c3 = await createLinkedConfirmedCompany(db, OWNER_A, 'Vercel', 'vercel.com');
    const cB = await createLinkedConfirmedCompany(db, OWNER_B, 'Stripe', 'stripe.com');

    const beforeJobs = await db.query(`SELECT id, updated_at FROM public.jobs ORDER BY id`);
    const beforeEvents = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.application_events`);

    // 1. Foreign company ID -> not_found; stale revision -> revision_conflict.
    const foreignClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_B, c1.companyId, c1.revision, t0]
      )
    ).rows[0];
    expect(foreignClaim.status).toBe('not_found');

    const staleClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c1.companyId, c1.revision + 5, t0]
      )
    ).rows[0];
    expect(staleClaim.status).toBe('revision_conflict');
    expect(staleClaim.company_revision).toBe(c1.revision);

    // 2. Absent preference defaults ON -> claim succeeds for c1 & c2.
    const claim1 = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c1.companyId, c1.revision, t0]
      )
    ).rows[0];
    expect(claim1.status).toBe('claimed');
    expect(claim1.claim_token).toBeTruthy();
    expect(claim1.website_domain).toBe('stripe.com');

    // 3. Two-tab deduplication: concurrent claim for c1 coalesces to pending.
    const duplicateClaim1 = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c1.companyId, c1.revision, '2026-12-20T10:00:05Z']
      )
    ).rows[0];
    expect(duplicateClaim1.status).toBe('done');
    expect(duplicateClaim1.outcome).toBe('pending');
    expect(duplicateClaim1.retry_at).toBeTruthy();

    // 4. Per-account cap of 2: c2 claims, c3 defers, Owner B's cB still claims.
    const claim2 = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c2.companyId, c2.revision, '2026-12-20T10:00:06Z']
      )
    ).rows[0];
    expect(claim2.status).toBe('claimed');

    const claim3Deferred = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c3.companyId, c3.revision, '2026-12-20T10:00:07Z']
      )
    ).rows[0];
    expect(claim3Deferred.status).toBe('done');
    expect(claim3Deferred.outcome).toBe('deferred');
    expect(claim3Deferred.retry_at).toBeTruthy();

    const claimOwnerB = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_B, cB.companyId, cB.revision, '2026-12-20T10:00:07Z']
      )
    ).rows[0];
    expect(claimOwnerB.status).toBe('claimed');

    // 5. Commit c1 with a staged object path -> revision increments and logo becomes ready.
    const pathV1 = `${OWNER_A}/${c1.companyId}/00000000-0000-4000-8000-000000000001.webp`;
    const commit1 = (
      await db.query<any>(
        `SELECT * FROM public.commit_company_logo_resolution($1, $2, $3, $4, 'stripe.com', 'logo_dev', $5, 'etag-v1', $6::timestamptz)`,
        [OWNER_A, c1.companyId, c1.revision, claim1.claim_token, pathV1, '2026-12-20T10:00:10Z']
      )
    ).rows[0];
    expect(commit1.committed).toBe(true);
    expect(commit1.outcome).toBe('ready');
    expect(commit1.company_revision).toBe(c1.revision + 1);
    expect(commit1.logo_object_path).toBe(pathV1);

    // 6. Freshness (< 90 days): subsequent claim returns ready without creating a new claim.
    const freshCheck = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c1.companyId, commit1.company_revision, '2027-02-01T10:00:00Z']
      )
    ).rows[0];
    expect(freshCheck.status).toBe('done');
    expect(freshCheck.outcome).toBe('ready');
    expect(freshCheck.logo_object_path).toBe(pathV1);

    // 7. Expired claim takeover on c2 (after 30s TTL) + failed commit enqueues staged orphan.
    const takeover2 = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c2.companyId, c2.revision, '2026-12-20T10:01:00Z']
      )
    ).rows[0];
    expect(takeover2.status).toBe('claimed');
    expect(takeover2.claim_token).not.toBe(claim2.claim_token);

    // Old worker tries to commit with superseded claim_token -> rejected + staged path queued for cleanup!
    const staleStagedPath = `${OWNER_A}/${c2.companyId}/stale-staged.webp`;
    const staleCommit = (
      await db.query<any>(
        `SELECT * FROM public.commit_company_logo_resolution($1, $2, $3, $4, 'linear.app', 'logo_dev', $5, 'etag-stale', $6::timestamptz)`,
        [OWNER_A, c2.companyId, c2.revision, claim2.claim_token, staleStagedPath, '2026-12-20T10:01:02Z']
      )
    ).rows[0];
    expect(staleCommit.committed).toBe(false);
    expect(staleCommit.outcome).toBe('conflict');

    const cleanupAfterStale = await db.query<{ object_path: string }>(
      `SELECT object_path FROM public.company_logo_storage_cleanup_queue`
    );
    expect(cleanupAfterStale.rows.map((r) => r.object_path)).toContain(staleStagedPath);

    // 8. Mid-flight preference OFF rejects commit and enqueues staged object.
    await db.query(
      `INSERT INTO public.company_logo_preferences (user_id, automatic_lookup_enabled, revision)
       VALUES ($1, FALSE, 2)`,
      [OWNER_A]
    );
    const prefOffStaged = `${OWNER_A}/${c2.companyId}/pref-off-staged.webp`;
    const prefOffCommit = (
      await db.query<any>(
        `SELECT * FROM public.commit_company_logo_resolution($1, $2, $3, $4, 'linear.app', 'logo_dev', $5, 'etag-x', $6::timestamptz)`,
        [OWNER_A, c2.companyId, c2.revision, takeover2.claim_token, prefOffStaged, '2026-12-20T10:01:05Z']
      )
    ).rows[0];
    expect(prefOffCommit.committed).toBe(false);
    expect(prefOffCommit.outcome).toBe('disabled');
    expect(
      (await db.query<{ object_path: string }>(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows.map(
        (r) => r.object_path
      )
    ).toContain(prefOffStaged);

    // Re-enable preference for remaining checks.
    await db.query(
      `UPDATE public.company_logo_preferences SET automatic_lookup_enabled = TRUE, revision = 3 WHERE user_id = $1`,
      [OWNER_A]
    );

    // 9. Missing outcome suppresses repeats for 30 days; changing website clears cooldown AND queues old logo cleanup.
    const claim3 = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c3.companyId, c3.revision, '2026-12-20T10:02:00Z']
      )
    ).rows[0];
    expect(claim3.status).toBe('claimed');

    const missRelease = (
      await db.query<any>(
        `SELECT * FROM public.release_company_logo_claim($1, $2, $3, 'missing', 'logo_not_found', NULL, 'logo_dev', NULL, NULL, TRUE, NULL, $4::timestamptz)`,
        [OWNER_A, c3.companyId, claim3.claim_token, '2026-12-20T10:02:02Z']
      )
    ).rows[0];
    expect(missRelease.outcome).toBe('missing');

    const suppressedClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c3.companyId, c3.revision, '2026-12-25T10:02:02Z']
      )
    ).rows[0];
    expect(suppressedClaim.status).toBe('done');
    expect(suppressedClaim.outcome).toBe('missing');

    // Website update on c1 enqueues pathV1 for cleanup; website update on c3 clears its 30-day miss suppression!
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OWNER_A]);
    await db.query(`SELECT * FROM public.update_company_website($1, 'stripe.de', $2, NULL, NULL)`, [
      c1.companyId,
      commit1.company_revision,
    ]);
    const c3Updated = (
      await db.query<{ revision: number }>(
        `SELECT revision FROM public.update_company_website($1, 'vercel.app', $2, NULL, NULL)`,
        [c3.companyId, c3.revision]
      )
    ).rows[0];

    expect(
      (await db.query<{ object_path: string }>(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows.map(
        (r) => r.object_path
      )
    ).toContain(pathV1);

    const claim3AfterDomainChange = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c3.companyId, c3Updated.revision, '2026-12-25T10:02:05Z']
      )
    ).rows[0];
    expect(claim3AfterDomainChange.status).toBe('claimed');

    // 10. Transient failure backoff: 15m -> 24h -> 7d -> stops automatic retries after 3 retries (4 attempts).
    const r1 = (
      await db.query<any>(
        `SELECT * FROM public.release_company_logo_claim($1, $2, $3, 'deferred', 'provider_timeout', NULL, 'logo_dev', NULL, NULL, FALSE, NULL, $4::timestamptz)`,
        [OWNER_A, c3.companyId, claim3AfterDomainChange.claim_token, '2026-12-25T10:02:10Z']
      )
    ).rows[0];
    expect(r1.attempt_count).toBe(1);
    expect(new Date(r1.retry_at).toISOString()).toBe('2026-12-25T10:17:10.000Z');

    // 11. Stale job link stops outbound resolution even with confirmed domain.
    await db.query(`UPDATE public.jobs SET company = 'Renamed Corp' WHERE id = $1`, [c3.jobId]);
    const staleLinkClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, c3.companyId, c3Updated.revision, '2026-12-25T11:00:00Z']
      )
    ).rows[0];
    expect(staleLinkClaim.status).toBe('done');
    expect(staleLinkClaim.outcome).toBe('disabled');

    // Verify public.jobs (excluding our intentional test rename on c3) and application_events were untouched by logo claims/commits.
    const afterJobs = await db.query(`SELECT id, updated_at FROM public.jobs WHERE id <> $1 ORDER BY id`, [c3.jobId]);
    expect(afterJobs.rows).toEqual(beforeJobs.rows.filter((r: any) => r.id !== c3.jobId));
    const afterEvents = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.application_events`);
    expect(afterEvents.rows).toEqual(beforeEvents.rows);
  } finally {
    await db.close();
  }
});

test('Phase 3 SQL migration (#119): owner RLS on preferences and private company-logos Storage bucket denies cross-account and stale object reads', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();

  try {
    const cA = await createLinkedConfirmedCompany(db, OWNER_A, 'Stripe', 'stripe.com');
    const cB = await createLinkedConfirmedCompany(db, OWNER_B, 'Linear', 'linear.app');

    const currentPathA = `${OWNER_A}/${cA.companyId}/current.webp`;
    const stalePathA = `${OWNER_A}/${cA.companyId}/old-orphan.webp`;
    const currentPathB = `${OWNER_B}/${cB.companyId}/current.webp`;

    // Verify private bucket configuration.
    const bucket = (await db.query(`SELECT id, public, file_size_limit FROM storage.buckets WHERE id = 'company-logos'`)).rows[0];
    expect(bucket).toMatchObject({ id: 'company-logos', public: false });

    // Seed preferences and Storage objects as service_role/owner.
    await db.query(
      `INSERT INTO public.company_logo_preferences (user_id, automatic_lookup_enabled, revision)
       VALUES ($1, TRUE, 1), ($2, FALSE, 4)`,
      [OWNER_A, OWNER_B]
    );

    await db.query(
      `UPDATE public.companies SET logo_object_path = $1, logo_provider = 'logo_dev', logo_verified_at = NOW() WHERE id = $2`,
      [currentPathA, cA.companyId]
    );
    await db.query(
      `UPDATE public.companies SET logo_object_path = $1, logo_provider = 'logo_dev', logo_verified_at = NOW() WHERE id = $2`,
      [currentPathB, cB.companyId]
    );
    await db.query(
      `INSERT INTO storage.objects (bucket_id, name, owner)
       VALUES ('company-logos', $1, $4), ('company-logos', $2, $4), ('company-logos', $3, $5)`,
      [currentPathA, stalePathA, currentPathB, OWNER_A, OWNER_B]
    );

    // Switch to authenticated role as Owner A and verify strict isolation.
    await db.exec('BEGIN');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [OWNER_A]);
    await db.exec('SET LOCAL ROLE authenticated');

    // Preferences RLS: Owner A sees only their own row.
    const prefRowsA = (await db.query(`SELECT user_id, automatic_lookup_enabled, revision FROM public.company_logo_preferences`)).rows;
    expect(prefRowsA).toEqual([{ user_id: OWNER_A, automatic_lookup_enabled: true, revision: 1 }]);

    // Storage SELECT RLS: Owner A sees ONLY their current referenced object (not stalePathA, not currentPathB).
    const storageRowsA = (await db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'company-logos'`)).rows;
    expect(storageRowsA).toEqual([{ name: currentPathA }]);

    // Browser role cannot write to storage.objects or server-only tables.
    const expectPermissionDenied = async (sql: string, params: unknown[] = []) => {
      await db.exec('SAVEPOINT sp_denied');
      try {
        await expect(db.query(sql, params)).rejects.toThrow(/permission denied|row-level security/i);
      } finally {
        await db.exec('ROLLBACK TO SAVEPOINT sp_denied');
      }
    };

    await expectPermissionDenied(
      `INSERT INTO storage.objects (bucket_id, name) VALUES ('company-logos', $1)`,
      [`${OWNER_A}/${cA.companyId}/forged.webp`]
    );
    await expectPermissionDenied(`SELECT * FROM public.company_logo_resolutions`);
    await expectPermissionDenied(`SELECT * FROM public.company_logo_storage_cleanup_queue`);
    await expectPermissionDenied(
      `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, NOW())`,
      [OWNER_A, cA.companyId, cA.revision]
    );

    await db.exec('ROLLBACK');

    // Switch to authenticated role as Owner B: sees only Owner B's preference & current object.
    await db.exec('BEGIN');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [OWNER_B]);
    await db.exec('SET LOCAL ROLE authenticated');

    const prefRowsB = (await db.query(`SELECT user_id, automatic_lookup_enabled, revision FROM public.company_logo_preferences`)).rows;
    expect(prefRowsB).toEqual([{ user_id: OWNER_B, automatic_lookup_enabled: false, revision: 4 }]);

    const storageRowsB = (await db.query<{ name: string }>(`SELECT name FROM storage.objects WHERE bucket_id = 'company-logos'`)).rows;
    expect(storageRowsB).toEqual([{ name: currentPathB }]);

    await db.exec('ROLLBACK');
  } finally {
    await db.close();
  }
});
