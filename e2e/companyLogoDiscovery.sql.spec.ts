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
  await db.exec(readFileSync('migrations/add_company_logo_refresh.sql', 'utf8'));
  const controls = readFileSync('migrations/add_company_logo_controls.sql', 'utf8');
  await db.exec(controls);
  await db.exec(controls);
  await db.exec(readFileSync('migrations/preserve_company_logo_retries_on_disconnect.sql', 'utf8'));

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

test('#122: the account switch expires old work and the Company mode preserves job history', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();
  try {
    const { companyId, jobId } = await createJobAndCompany(db, OWNER_A, 'Stripe');
    const { rows: [confirmed] } = await db.query<{ revision: number }>(
      "SELECT revision FROM public.update_company_website($1, 'stripe.com', 1)", [companyId]
    );
    const artwork = `${OWNER_A}/${companyId}/saved.webp`;
    await db.query(
      "UPDATE public.companies SET logo_object_path = $2, logo_provider = 'logo_dev', logo_verified_at = now() - interval '100 days' WHERE id = $1",
      [companyId, artwork]
    );
    const beforeJobs = (await db.query('SELECT * FROM public.jobs')).rows;
    const beforeEvents = (await db.query('SELECT * FROM public.application_events')).rows;
    const claim = async (revision: number) => (await db.query<{ outcome: string; claim_token: string }>(
      'SELECT outcome, claim_token FROM public.claim_company_logo_resolution($1, $2, $3)', [OWNER_A, companyId, revision]
    )).rows[0];
    const { claim_token: oldToken } = await claim(confirmed.revision);
    expect(oldToken).toBeTruthy();

    await db.exec('SET ROLE authenticated');
    await expect(db.query('SELECT * FROM public.set_company_logo_preference($1, false, 0)', [OWNER_B]))
      .rejects.toMatchObject({ code: '42501' });
    const preference = (enabled: boolean, revision: number) => db.query(
      'SELECT * FROM public.set_company_logo_preference($1, $2, $3)', [OWNER_A, enabled, revision]
    );
    expect((await preference(false, 0)).rows).toEqual([{ automatic_lookup_enabled: false, revision: 1 }]);
    await expect(preference(true, 0)).rejects.toMatchObject({ code: '40001' });
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [OWNER_B]);
    expect((await db.query('SELECT * FROM public.company_logo_preferences')).rows).toHaveLength(0);
    await expect(db.query("SELECT public.save_company_logo_mode($1,$2,$3,'generated')",
      [OWNER_A, companyId, confirmed.revision])).rejects.toMatchObject({ code: '42501' });
    await db.exec('RESET ROLE');
    expect((await claim(confirmed.revision)).outcome).toBe('disabled');
    expect((await db.query<{ logo_object_path: string }>('SELECT logo_object_path FROM public.companies WHERE id = $1', [companyId])).rows[0].logo_object_path)
      .toBe(artwork);

    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [OWNER_A]);
    expect((await preference(true, 1)).rows).toEqual([{ automatic_lookup_enabled: true, revision: 2 }]);
    const lateCommit = await db.query(
      "SELECT committed FROM public.commit_company_logo_resolution($1,$2,$3,$4,'stripe.com','logo_dev',NULL,'late',now())",
      [OWNER_A, companyId, confirmed.revision, oldToken]
    );
    expect(lateCommit.rows).toEqual([{ committed: false }]);

    await expect(db.query("SELECT public.save_company_logo_mode($1,$2,$3,'generated')",
      [OWNER_B, companyId, confirmed.revision])).rejects.toMatchObject({ code: 'P0002' });
    await expect(db.query("SELECT public.save_company_logo_mode($1,$2,$3,'generated',$4,2)",
      [OWNER_A, companyId, confirmed.revision, jobId])).rejects.toMatchObject({ code: '40001' });
    const pending = await claim(confirmed.revision);
    expect(pending.claim_token).toBeTruthy();
    const saveMode = (mode: string, revision: number) => db.query<{ revision: number }>(
      'SELECT logo_mode, website_domain, logo_object_path, revision FROM public.save_company_logo_mode($1,$2,$3,$4,$5,1)',
      [OWNER_A, companyId, revision, mode, jobId]
    );
    const generated = (await saveMode('generated', confirmed.revision)).rows[0];
    expect(generated).toMatchObject({ logo_mode: 'generated', website_domain: 'stripe.com', logo_object_path: null });
    expect((await db.query(
      "SELECT committed FROM public.commit_company_logo_resolution($1,$2,$3,$4,'stripe.com','logo_dev',NULL,'late',now())",
      [OWNER_A, companyId, confirmed.revision, pending.claim_token]
    )).rows).toEqual([{ committed: false }]);
    await expect(saveMode('automatic', confirmed.revision)).rejects.toMatchObject({ code: '40001' });
    expect((await claim(generated.revision)).outcome).toBe('disabled');
    expect((await db.query('SELECT object_path FROM public.company_logo_storage_cleanup_queue')).rows)
      .toContainEqual({ object_path: artwork });
    expect((await db.query('SELECT * FROM public.jobs')).rows).toEqual(beforeJobs);
    expect((await db.query('SELECT * FROM public.application_events')).rows).toEqual(beforeEvents);

    const newLink = await createJobAndCompany(db, OWNER_A, 'Stripe');
    expect(newLink.companyId).toBe(companyId);
    expect((await claim(newLink.revision)).outcome).toBe('disabled');
    const { rows: [changedWebsite] } = await db.query<{ revision: number }>(
      "SELECT logo_mode, revision FROM public.update_company_website($1, 'stripe.de', $2)", [companyId, generated.revision]
    );
    expect(changedWebsite).toMatchObject({ logo_mode: 'generated' });
    const restored = (await saveMode('automatic', changedWebsite.revision)).rows[0];
    expect(restored).toMatchObject({ logo_mode: 'automatic', website_domain: 'stripe.de' });
    expect((await claim(restored.revision)).claim_token).toBeTruthy();
    await db.query("UPDATE public.jobs SET company = 'Different employer' WHERE id = $1", [jobId]);
    await expect(saveMode('generated', restored.revision)).rejects.toMatchObject({ code: '40001' });
  } finally {
    await db.close();
  }
});

test('disconnects preserve the failure count and settle the provider reservation', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();
  try {
    const { companyId, revision } = await createJobAndCompany(db, OWNER_A, 'Stripe');
    const claim = async (now: string) => (await db.query<{ status: string; claim_token: string }>(
      `SELECT status, claim_token FROM public.claim_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4)`,
      [OWNER_A, companyId, revision, now],
    )).rows[0];
    const release = async (token: string, now: string, code: string, billed: boolean) => (await db.query(
      `SELECT attempt_count, retry_at::text FROM public.release_company_logo_claim(
        $1,$2,$3,'deferred',$4,NULL,'logo_dev',NULL,NULL,$5,NULL,$6,p_expected_revision => $7
      )`,
      [OWNER_A, companyId, token, code, billed, now, revision],
    )).rows[0];

    const start = '2026-01-01T10:00:00Z';
    const first = await claim(start);
    expect(await release(first.claim_token, start, 'provider_timeout', true)).toEqual({
      attempt_count: 1, retry_at: '2026-01-01 10:15:00+00',
    });

    const afterCooldown = '2026-01-01T10:15:00Z';
    for (const billed of [false, true, false, true, false]) {
      const current = await claim(afterCooldown);
      expect(current.status).toBe('claimed');
      expect(await release(current.claim_token, afterCooldown, 'client_disconnected', billed)).toEqual({
        attempt_count: 1, retry_at: null,
      });
    }

    expect((await db.query(
      `SELECT monthly_calls FROM public.company_logo_provider_budgets WHERE provider = 'logo_dev'`,
    )).rows[0]).toEqual({ monthly_calls: 3 });
    expect((await claim(afterCooldown)).status).toBe('claimed');
  } finally {
    await db.close();
  }
});

test('a disconnected manual retry preserves the prior automatic cooldown and failure count', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();
  try {
    const { companyId, revision } = await createJobAndCompany(db, OWNER_A, 'Nebelfink');
    const start = '2026-01-01T10:00:00Z';
    const during = '2026-01-01T10:01:00Z';
    const claimRow = (await db.query<{ claim_token: string }>(
      `SELECT claim_token FROM public.claim_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4)`,
      [OWNER_A, companyId, revision, start],
    )).rows[0];
    const release = async (token: string, now: string, code: string, billed: boolean, outcome = 'deferred') =>
      (await db.query(
        `SELECT attempt_count, retry_at::text FROM public.release_company_logo_claim(
          $1,$2,$3,$4,$5,NULL,'logo_dev',NULL,NULL,$6,NULL,$7,p_expected_revision => $8
        )`,
        [OWNER_A, companyId, token, outcome, code, billed, now, revision],
      )).rows[0];
    const manualRetry = async (now: string) => (await db.query<{ result: { status: string; claim_token: string } }>(
      `SELECT public.retry_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4) AS result`,
      [OWNER_A, companyId, revision, now],
    )).rows[0].result;
    expect(await release(claimRow.claim_token, start, 'provider_timeout', true)).toEqual({
      attempt_count: 1, retry_at: '2026-01-01 10:15:00+00',
    });
    const retry = await manualRetry(during);
    expect(retry.status).toBe('claimed');
    const pending = (await db.query(
      `SELECT status, outcome FROM public.claim_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4)`,
      [OWNER_A, companyId, revision, during],
    )).rows[0];
    expect(pending).toEqual({ status: 'done', outcome: 'pending' });
    const disconnected = await release(retry.claim_token, during, 'client_disconnected', false);
    const automatic = (await db.query(
      `SELECT status, outcome FROM public.claim_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4)`,
      [OWNER_A, companyId, revision, during],
    )).rows[0];
    expect({ disconnected, automatic }).toEqual({
      disconnected: { attempt_count: 1, retry_at: '2026-01-01 10:15:00+00' },
      automatic: { status: 'done', outcome: 'deferred' },
    });

    const nextAt = '2026-01-01T10:15:00Z';
    const next = (await db.query<{ claim_token: string }>(
      `SELECT claim_token FROM public.claim_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4)`,
      [OWNER_A, companyId, revision, nextAt],
    )).rows[0];
    expect(await release(next.claim_token, nextAt, 'provider_timeout', true)).toEqual({
      attempt_count: 2, retry_at: '2026-01-02 10:15:00+00',
    });

    const completeAt = '2026-01-01T10:16:00Z';
    const completedRetry = await manualRetry(completeAt);
    expect(completedRetry.status).toBe('claimed');
    expect(await release(completedRetry.claim_token, completeAt, 'provider_timeout', true)).toEqual({
      attempt_count: 1, retry_at: '2026-01-01 10:31:00+00',
    });

    const missAt = '2026-01-01T10:31:00Z';
    const missed = (await db.query<{ claim_token: string }>(
      `SELECT claim_token FROM public.claim_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4)`,
      [OWNER_A, companyId, revision, missAt],
    )).rows[0];
    const miss = { attempt_count: 0, retry_at: '2026-01-31 10:31:00+00' };
    expect(await release(missed.claim_token, missAt, 'logo_not_found', true, 'missing')).toEqual(miss);
    const retryMissAt = '2026-01-01T10:32:00Z';
    const retryMiss = await manualRetry(retryMissAt);
    expect(retryMiss.status).toBe('claimed');
    expect(await release(retryMiss.claim_token, retryMissAt, 'client_disconnected', false)).toEqual(miss);
    expect((await db.query(
      `SELECT status, outcome FROM public.claim_company_logo_resolution($1,$2,$3,'logo_dev',105,2,90,250,$4)`,
      [OWNER_A, companyId, revision, retryMissAt],
    )).rows[0]).toEqual({ status: 'done', outcome: 'missing' });
  } finally {
    await db.close();
  }
});

test('#121: exact freshness, miss and retry boundaries, manual retry and obsolete claims', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();
  try {
    const { companyId, revision } = await createJobAndCompany(db, OWNER_A, 'Stripe');
    const start = Date.parse('2026-01-01T00:00:00Z');
    const day = 86400_000;
    const at = (ms: number) => new Date(start + ms).toISOString();
    const claim = async (ms: number, manual = false, rev = revision) => {
      const fn = manual ? 'retry_company_logo_resolution' : 'claim_company_logo_resolution';
      return (await db.query<any>(`SELECT to_jsonb(c) AS result FROM public.${fn}($1,$2,$3,'logo_dev',30,2,90,250,$4) c`,
        [OWNER_A, companyId, rev, at(ms)])).rows[0].result;
    };
    const release = async (token: string, ms: number, outcome: string, delay = 0) =>
      db.query(`SELECT * FROM public.release_company_logo_claim($1,$2,$3,$4,'provider_indexing',$5,'logo_dev',NULL,NULL,true,NULL,$6)`,
        [OWNER_A, companyId, token, outcome, delay, at(ms)]);
    const first = await claim(0);
    await release(first.claim_token, 0, 'missing');
    expect((await claim(30 * day - 1)).outcome).toBe('missing');
    let elapsed = 30 * day;
    for (const wait of [900000, day, 7 * day]) {
      const next = await claim(elapsed);
      expect(next.status).toBe('claimed');
      await release(next.claim_token, elapsed, 'deferred');
      elapsed += wait;
      expect((await claim(elapsed - 1)).outcome).toBe('deferred');
    }
    const last = await claim(elapsed);
    await release(last.claim_token, elapsed, 'deferred', 3600);
    expect((await claim(elapsed + 3599999, true)).outcome).toBe('deferred');
    elapsed += 3600000;
    expect((await claim(elapsed)).outcome).toBe('deferred');
    const manual = await claim(elapsed, true);
    expect(manual.status).toBe('claimed');
    const commit = async (token: string) => (await db.query<any>(
      `SELECT * FROM public.commit_company_logo_resolution($1,$2,$3,$4,'stripe.com','hunter',$5,'etag',$6,'provider_exact')`,
      [OWNER_A, companyId, revision, token, OWNER_A + '/' + companyId + '/' + token + '.webp', at(elapsed)])).rows[0];
    expect((await commit(last.claim_token)).committed).toBe(false);
    const saved = await commit(manual.claim_token);
    expect(saved.committed).toBe(true);
    elapsed += 90 * day;
    expect((await claim(elapsed - 1, true, saved.company_revision)).outcome).toBe('ready');
    const stale = await claim(elapsed, false, saved.company_revision);
    expect(stale.status).toBe('claimed');
    await release(stale.claim_token, elapsed, 'deferred', 86400);
    for (const manual of [false, true]) {
      const blocked = await claim(elapsed + day - 1, manual, saved.company_revision);
      expect(blocked.outcome).toBe('deferred');
      expect(new Date(blocked.retry_at).toISOString()).toBe(at(elapsed + day));
    }
    elapsed += day;
    const retry = await claim(elapsed, true, saved.company_revision);
    expect(retry.status).toBe('claimed');
    expect(retry.logo_object_path).toBe(saved.logo_object_path);
    const reserve = async () => (await db.query<any>(
      `SELECT * FROM public.reserve_company_logo_followup($1,$2,$3,$4,'hunter',1,$5)`,
      [OWNER_A, companyId, retry.claim_token, saved.company_revision, at(elapsed)])).rows[0];
    expect((await reserve()).allowed).toBe(true);
    expect((await reserve()).allowed).toBe(false);
    await db.query(`INSERT INTO public.company_logo_preferences(user_id, automatic_lookup_enabled) VALUES ($1,false)`, [OWNER_A]);
    expect((await reserve()).pause_reason).toBe('disabled');
    expect((await claim(elapsed, true, saved.company_revision)).outcome).toBe('disabled');
  } finally {
    await db.close();
  }
});

test('#121: discards late ambiguity after the account disables lookups', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();
  try {
    const { companyId, revision } = await createJobAndCompany(db, OWNER_A, 'Mercury');
    const { rows: [claim] } = await db.query<{ claim_token: string }>(
      'SELECT claim_token FROM public.claim_company_logo_resolution($1,$2,$3)',
      [OWNER_A, companyId, revision]
    );
    await db.query('INSERT INTO public.company_logo_preferences(user_id, automatic_lookup_enabled) VALUES ($1,false)', [OWNER_A]);
    for (const provider of ['logo_dev', 'hunter']) {
      const { rows } = await db.query(
        'SELECT allowed, pause_reason FROM public.reserve_company_logo_followup($1,$2,$3,$4,$5,250,now())',
        [OWNER_A, companyId, claim.claim_token, revision, provider]
      );
      expect(rows).toEqual([{ allowed: false, pause_reason: 'disabled' }]);
    }
    const { rows } = await db.query(
      `SELECT outcome FROM public.release_company_logo_claim($1,$2,$3,'ambiguous',
        p_candidates => $4, p_expected_revision => $5, p_count_provider_call => true)`,
      [OWNER_A, companyId, claim.claim_token, JSON.stringify([{ name: 'Mercury', domain: 'mercury.com' }]), revision]
    );
    expect(rows).toEqual([{ outcome: 'disabled' }]);
    const snapshot = await db.query(`SELECT c.revision, c.review_state, r.candidates, r.claim_token
      FROM public.companies c JOIN public.company_logo_resolutions r ON c.id = r.company_id
      WHERE c.id = $1`, [companyId]);
    expect(snapshot.rows).toEqual([{ revision, review_state: 'none', candidates: [], claim_token: null }]);
  } finally {
    await db.close();
  }
});
