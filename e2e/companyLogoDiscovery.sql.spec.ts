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
      link TEXT,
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

  const files = [
    'migrations/add_companies_and_job_companies.sql',
    'migrations/add_company_backfill.sql',
    'migrations/add_company_identity_controls.sql',
    'migrations/add_company_logo_resolution.sql',
    'migrations/add_company_logo_discovery.sql',
  ];
  for (const file of files) {
    await db.exec(readFileSync(file, 'utf8'));
  }
  // Verify rerunnable idempotency
  await db.exec(readFileSync('migrations/add_company_logo_discovery.sql', 'utf8'));

  return db;
}

async function createJobAndCompany(
  db: PGlite,
  userId: string,
  companyName: string,
  link: string | null = null,
  domainHint: string | null = null
): Promise<{ jobId: string; companyId: string; revision: number }> {
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  const { rows: jobRows } = await db.query<{ id: string }>(
    `INSERT INTO public.jobs (user_id, company, link) VALUES ($1, $2, $3) RETURNING id`,
    [userId, companyName, link]
  );
  const jobId = jobRows[0].id;
  await db.query(
    `INSERT INTO public.application_events (job_id, user_id, from_status, to_status, occurred_on)
     VALUES ($1, $2, NULL, 'RESEARCH', DATE '2026-06-01')`,
    [jobId, userId]
  );

  const { rows: assocRows } = await db.query<{ company_id: string; company_revision: number }>(
    `SELECT company_id, company_revision FROM public.associate_job_company($1, $2, 'automatic', NULL, $3, NULL, NULL)`,
    [jobId, companyName, domainHint]
  );
  return {
    jobId,
    companyId: assocRows[0].company_id,
    revision: assocRows[0].company_revision,
  };
}

test('Phase 3 discovery SQL (#120): unconfirmed claim surfaces links/hints, provider_exact never confirms or merges, ambiguous stores bounded candidates and stops auto-retries', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();

  try {
    const t0 = '2026-12-20T10:00:00Z';
    const zalando = await createJobAndCompany(
      db,
      OWNER_A,
      'Zalando',
      'https://www.linkedin.com/jobs/view/123456'
    );
    const mercury = await createJobAndCompany(
      db,
      OWNER_A,
      'Mercury',
      null
    );
    const otherOwner = await createJobAndCompany(
      db,
      OWNER_B,
      'Mercury',
      null
    );

    const beforeJobs = await db.query(`SELECT id, company, link, updated_at FROM public.jobs ORDER BY id`);
    const beforeEvents = await db.query(`SELECT COUNT(*)::int AS cnt FROM public.application_events`);

    // 1. Unconfirmed Company (Zalando on LinkedIn) can now claim and returns display_name + listing_links.
    const zClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, zalando.companyId, zalando.revision, t0]
      )
    ).rows[0];
    expect(zClaim.status).toBe('claimed');
    expect(zClaim.display_name).toBe('Zalando');
    expect(zClaim.website_domain).toBeNull();
    expect(zClaim.listing_links).toEqual(['https://www.linkedin.com/jobs/view/123456']);

    // 2. Committing discovered artwork sets domain_provenance = 'provider_exact' (never confirmed!)
    const zPath = `${OWNER_A}/${zalando.companyId}/v1.webp`;
    const zCommit = (
      await db.query<any>(
        `SELECT * FROM public.commit_company_logo_resolution($1, $2, $3, $4, 'zalando.de', 'logo_dev', $5, 'etag-z1', $6::timestamptz, 'provider_exact')`,
        [OWNER_A, zalando.companyId, zalando.revision, zClaim.claim_token, zPath, '2026-12-20T10:00:05Z']
      )
    ).rows[0];
    expect(zCommit.committed).toBe(true);
    expect(zCommit.website_domain).toBe('zalando.de');
    expect(zCommit.domain_provenance).toBe('provider_exact');

    // A provider_exact domain NEVER merges a different-named job sharing that domain hint!
    const zalandoPayments = await createJobAndCompany(
      db,
      OWNER_A,
      'Zalando Payments',
      null,
      'zalando.de'
    );
    expect(zalandoPayments.companyId).not.toBe(zalando.companyId);

    // 3. Ambiguous release stores at most 5 sanitized {name, domain} candidates (stripping logo_url & shared hosts)
    //    and marks review_state = 'ambiguous' with revision bump.
    const mClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, mercury.companyId, mercury.revision, '2026-12-20T10:01:00Z']
      )
    ).rows[0];
    expect(mClaim.status).toBe('claimed');

    const rawCandidates = [
      { name: 'Mercury', domain: 'mercury.com', logo_url: 'https://img.logo.dev/evil.png' },
      { name: 'Mercury UK', domain: 'mercury.co.uk', extra: 'strip-me' },
      { name: 'LinkedIn Bad', domain: 'linkedin.com' },
      { name: 'Mercury 3', domain: 'mercury3.com' },
      { name: 'Mercury 4', domain: 'mercury4.com' },
      { name: 'Mercury 5', domain: 'mercury5.com' },
      { name: 'Mercury 6 (over cap)', domain: 'mercury6.com' },
    ];
    const mRel = (
      await db.query<any>(
        `SELECT * FROM public.release_company_logo_claim($1, $2, $3, 'ambiguous', 'search_ambiguous', NULL, 'logo_dev', NULL, NULL, TRUE, NULL, $4::timestamptz, $5::jsonb, $6)`,
        [OWNER_A, mercury.companyId, mClaim.claim_token, '2026-12-20T10:01:02Z', JSON.stringify(rawCandidates), mercury.revision]
      )
    ).rows[0];
    expect(mRel.outcome).toBe('ambiguous');
    expect(mRel.company_revision).toBe(mercury.revision + 1);

    // Subsequent claim for ambiguous Mercury returns done/ambiguous immediately with zero outbound call!
    const mSecondClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, mercury.companyId, mRel.company_revision, '2026-12-20T10:05:00Z']
      )
    ).rows[0];
    expect(mSecondClaim.status).toBe('done');
    expect(mSecondClaim.outcome).toBe('ambiguous');
    expect(mSecondClaim.candidates).toEqual([
      { name: 'Mercury', domain: 'mercury.com' },
      { name: 'Mercury UK', domain: 'mercury.co.uk' },
      { name: 'Mercury 3', domain: 'mercury3.com' },
      { name: 'Mercury 4', domain: 'mercury4.com' },
      { name: 'Mercury 5', domain: 'mercury5.com' },
    ]);

    // 4. Owner-scoped list_company_logo_states() exposes ONLY Owner A's ambiguous/missing states
    //    while company_logo_resolutions remains strictly permission denied for authenticated.
    const otherClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_B, otherOwner.companyId, otherOwner.revision, '2026-12-20T10:02:00Z']
      )
    ).rows[0];
    await db.query(
      `SELECT * FROM public.release_company_logo_claim($1, $2, $3, 'missing', 'search_no_results', NULL, 'logo_dev', NULL, NULL, TRUE, NULL, $4::timestamptz)`,
      [OWNER_B, otherOwner.companyId, otherClaim.claim_token, '2026-12-20T10:02:02Z']
    );

    await db.exec('BEGIN');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, true)`, [OWNER_A]);
    await db.exec('SET LOCAL ROLE authenticated');

    const statesA = (await db.query<any>(`SELECT * FROM public.list_company_logo_states()`)).rows;
    expect(statesA).toEqual([
      {
        company_id: mercury.companyId,
        outcome: 'ambiguous',
        candidates: [
          { name: 'Mercury', domain: 'mercury.com' },
          { name: 'Mercury UK', domain: 'mercury.co.uk' },
          { name: 'Mercury 3', domain: 'mercury3.com' },
          { name: 'Mercury 4', domain: 'mercury4.com' },
          { name: 'Mercury 5', domain: 'mercury5.com' },
        ],
      },
    ]);

    await db.exec('SAVEPOINT sp_denied');
    await expect(db.query(`SELECT * FROM public.company_logo_resolutions`)).rejects.toThrow(/permission denied/i);
    await db.exec('ROLLBACK TO SAVEPOINT sp_denied');
    await db.exec('ROLLBACK');

    // 5. Confirming a candidate via update_company_website sets domain_provenance = 'candidate_confirmed',
    //    clears review_state = 'none' and removes the ambiguous resolution row so logo resolution can proceed!
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OWNER_A]);
    const confirmedMercury = (
      await db.query<any>(
        `SELECT * FROM public.update_company_website($1, 'mercury.com', $2, NULL, NULL, 'candidate_confirmed')`,
        [mercury.companyId, mRel.company_revision]
      )
    ).rows[0];
    expect(confirmedMercury.website_domain).toBe('mercury.com');
    expect(confirmedMercury.domain_provenance).toBe('candidate_confirmed');
    expect(confirmedMercury.review_state).toBe('none');

    const statesAfterConfirm = (await db.query<any>(`SELECT * FROM public.list_company_logo_states()`)).rows;
    expect(statesAfterConfirm).toEqual([]);

    const mConfirmedClaim = (
      await db.query<any>(
        `SELECT * FROM public.claim_company_logo_resolution($1, $2, $3, 'logo_dev', 30, 2, 90, 250, $4::timestamptz)`,
        [OWNER_A, mercury.companyId, confirmedMercury.revision, '2026-12-20T10:10:00Z']
      )
    ).rows[0];
    expect(mConfirmedClaim.status).toBe('claimed');
    expect(mConfirmedClaim.website_domain).toBe('mercury.com');
    expect(mConfirmedClaim.domain_provenance).toBe('candidate_confirmed');

    // 6. Atomic provider budget reserve/finish helpers respect monthly cap and refund unbilled calls.
    const r1 = (
      await db.query<any>(
        `SELECT * FROM public.reserve_company_logo_provider_call('logo_dev', 5, '2026-12-20T10:15:00Z'::timestamptz)`
      )
    ).rows[0];
    expect(r1.allowed).toBe(true);
    const beforeRefund = (
      await db.query<{ monthly_calls: number }>(`SELECT monthly_calls FROM public.company_logo_provider_budgets WHERE provider = 'logo_dev'`)
    ).rows[0].monthly_calls;
    await db.query(
      `SELECT public.finish_company_logo_provider_call('logo_dev', FALSE, NULL, NULL, '2026-12-20T10:15:01Z'::timestamptz)`
    );
    const afterRefund = (
      await db.query<{ monthly_calls: number }>(`SELECT monthly_calls FROM public.company_logo_provider_budgets WHERE provider = 'logo_dev'`)
    ).rows[0].monthly_calls;
    expect(afterRefund).toBe(beforeRefund - 1);

    // 7. Original jobs and application events remain completely untouched!
    const afterJobs = await db.query(
      `SELECT id, company, link, updated_at FROM public.jobs WHERE id <> $1 ORDER BY id`,
      [zalandoPayments.jobId]
    );
    expect(afterJobs.rows).toEqual(beforeJobs.rows);
    const afterEvents = await db.query(
      `SELECT COUNT(*)::int AS cnt FROM public.application_events WHERE job_id <> $1`,
      [zalandoPayments.jobId]
    );
    expect(afterEvents.rows).toEqual(beforeEvents.rows);
  } finally {
    await db.close();
  }
});
