import { test, expect } from '@playwright/test';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { normalizeCompanyName } from '../src/lib/companyMonogram';

test('Company migration preserves Unicode identity, replayed separations and confirmed domain matches', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT current_setting('request.jwt.claim.sub')::uuid $$;
      CREATE TABLE jobs(id uuid PRIMARY KEY, user_id uuid, company text);
      SET request.jwt.claim.sub = '00000000-0000-4000-8000-000000000001';
      INSERT INTO auth.users VALUES (auth.uid());
    `);
    const migration = readFileSync('migrations/add_companies_and_job_companies.sql', 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    for (const name of ['µTech', 'μTECH', 'İstanbul', ' Straße\u00a0AG ', 'Cafe\u0301 GmbH', 'ΟΣ', 'ﬃ', 'Ꭰꭰ']) {
      const result = await db.query('SELECT normalize_company_name($1) AS name', [name]);
      expect(result.rows).toEqual([{ name: normalizeCompanyName(name) }]);
    }

    const { rows: jobs } = await db.query<{ id: string }>(`
      INSERT INTO jobs SELECT gen_random_uuid(), auth.uid(), 'Mercury'
      FROM generate_series(1, 4) RETURNING id
    `);
    const link = async (index: number, mode = 'automatic', hint: string | null = null, revision: number | null = null) =>
      (await db.query<{ company_id: string; association_revision: number; needs_review: boolean; created_company: boolean }>(
        "SELECT * FROM associate_job_company($1, 'Mercury', $2, NULL, $3, $4)",
        [jobs[index].id, mode, hint, revision]
      )).rows[0];

    const first = await link(0);
    const shared = await link(1);
    expect(shared.company_id).toBe(first.company_id);
    const separate = await link(1, 'separate', null, shared.association_revision);
    expect(separate.company_id).not.toBe(first.company_id);
    for (const revision of [shared.association_revision, null]) {
      expect(await link(1, 'separate', null, revision)).toEqual({ ...separate, created_company: false });
    }
    expect((await db.query('SELECT id FROM companies')).rows).toHaveLength(2);
    await db.query(`UPDATE companies SET domain_provenance = 'user_confirmed',
      website_domain = CASE WHEN id = $1 THEN 'first.example' ELSE 'second.example' END`, [first.company_id]);
    expect(await link(2, 'automatic', 'second.example')).toMatchObject({
      company_id: separate.company_id, needs_review: false, created_company: false,
    });
    expect(await link(3)).toMatchObject({ needs_review: true, created_company: true });
  } finally {
    await db.close();
  }
});

test('Owner-scoped backfill (#117) handles two accounts, conflicts, blank names, older-client edits, reruns and preserves full job history', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = new PGlite();
  const ownerA = '00000000-0000-4000-8000-0000000000a1';
  const ownerB = '00000000-0000-4000-8000-0000000000b2';

  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

      CREATE TABLE public.jobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        company TEXT NOT NULL,
        position TEXT NOT NULL,
        location TEXT DEFAULT '',
        status TEXT NOT NULL DEFAULT 'RESEARCH',
        date_added DATE NOT NULL DEFAULT CURRENT_DATE,
        last_updated DATE NOT NULL DEFAULT CURRENT_DATE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT TIMESTAMPTZ '2026-06-01 10:00:00+00',
        notes TEXT DEFAULT '',
        salary TEXT,
        link TEXT
      );

      CREATE TABLE public.interview_rounds (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id UUID NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        round_name TEXT NOT NULL,
        interview_date DATE NOT NULL,
        status TEXT NOT NULL DEFAULT 'scheduled',
        updated_at TIMESTAMPTZ NOT NULL DEFAULT TIMESTAMPTZ '2026-06-02 10:00:00+00'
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

      -- Mirror jobs.updated_at and application_events triggers so any accidental mutation to jobs is caught.
      CREATE FUNCTION public.touch_jobs_updated_at() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        NEW.updated_at := clock_timestamp();
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_jobs_updated_at
        BEFORE UPDATE ON public.jobs
        FOR EACH ROW EXECUTE FUNCTION public.touch_jobs_updated_at();

      CREATE FUNCTION public.record_job_event() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'INSERT' THEN
          INSERT INTO public.application_events (job_id, user_id, from_status, to_status, occurred_on)
          VALUES (NEW.id, NEW.user_id, NULL, NEW.status, NEW.date_added);
        ELSIF TG_OP = 'UPDATE' AND OLD.status IS DISTINCT FROM NEW.status THEN
          INSERT INTO public.application_events (job_id, user_id, from_status, to_status, occurred_on)
          VALUES (NEW.id, NEW.user_id, OLD.status, NEW.status, NEW.last_updated);
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_jobs_events
        AFTER INSERT OR UPDATE ON public.jobs
        FOR EACH ROW EXECUTE FUNCTION public.record_job_event();
    `);

    await db.query('INSERT INTO auth.users (id) VALUES ($1), ($2)', [ownerA, ownerB]);

    // Apply both Phase 2 migrations twice to confirm safe rerunnability.
    const schemaMigration = readFileSync('migrations/add_companies_and_job_companies.sql', 'utf8');
    const backfillMigration = readFileSync('migrations/add_company_backfill.sql', 'utf8');
    await db.exec(schemaMigration);
    await db.exec(backfillMigration);
    await db.exec(backfillMigration);

    // Verify least-privilege function grants.
    const grants = await db.query<{
      auth_backfill: boolean;
      anon_backfill: boolean;
      svc_backfill: boolean;
      auth_internal: boolean;
      auth_public_rpc: boolean;
      anon_public_rpc: boolean;
    }>(`
      SELECT
        has_function_privilege('authenticated', 'public.backfill_job_companies(uuid)', 'EXECUTE') AS auth_backfill,
        has_function_privilege('anon', 'public.backfill_job_companies(uuid)', 'EXECUTE') AS anon_backfill,
        has_function_privilege('service_role', 'public.backfill_job_companies(uuid)', 'EXECUTE') AS svc_backfill,
        has_function_privilege('authenticated', 'public.associate_job_company_for_owner(uuid,uuid,text,text,uuid,text,integer)', 'EXECUTE') AS auth_internal,
        has_function_privilege('authenticated', 'public.associate_job_company(uuid,text,text,uuid,text,integer)', 'EXECUTE') AS auth_public_rpc,
        has_function_privilege('anon', 'public.associate_job_company(uuid,text,text,uuid,text,integer)', 'EXECUTE') AS anon_public_rpc
    `);
    expect(grants.rows[0]).toEqual({
      auth_backfill: false,
      anon_backfill: false,
      svc_backfill: true,
      auth_internal: false,
      auth_public_rpc: true,
      anon_public_rpc: false,
    });

    // Seed Owner A:
    // - 2 already-linked Mercury jobs on separate confirmed domains (creating a homonym conflict for a 3rd Mercury job)
    // - 1 explicitly chosen link that must be preserved
    // - 1 separated link whose job text is later changed by an older client (must preserve separated Company & flag needs_review)
    // - 1 stale automatic link (older client edited jobs.company from 'Old Corp' to 'Microsoft')
    // - 2 unlinked case/whitespace variants of Microsoft ('  Microsoft  ', 'microsoft')
    // - 1 unlinked Mercury job (must be flagged needs_review = true because Owner A has 2 confirmed Mercury companies)
    // - 2 blank/whitespace legacy company names (must be skipped and reported in exceptions)
    const { rows: aJobs } = await db.query<{ id: string; tag: string }>(`
      INSERT INTO public.jobs (user_id, company, position, status, date_added, last_updated, updated_at)
      VALUES
        ('${ownerA}', 'Mercury', 'a-mercury-1', 'APPLIED', '2026-06-01', '2026-06-01', '2026-06-01T10:00:00Z'),
        ('${ownerA}', 'Mercury', 'a-mercury-2', 'INTERVIEW', '2026-06-02', '2026-06-02', '2026-06-02T10:00:00Z'),
        ('${ownerA}', 'Mercury', 'a-mercury-conflict', 'RESEARCH', '2026-06-03', '2026-06-03', '2026-06-03T10:00:00Z'),
        ('${ownerA}', 'Explicit Co', 'a-explicit', 'TO_APPLY', '2026-06-04', '2026-06-04', '2026-06-04T10:00:00Z'),
        ('${ownerA}', 'Separated Co', 'a-separated-stale', 'TO_APPLY', '2026-06-04', '2026-06-04', '2026-06-04T10:30:00Z'),
        ('${ownerA}', 'Old Corp', 'a-stale-older-client', 'APPLIED', '2026-06-05', '2026-06-05', '2026-06-05T10:00:00Z'),
        ('${ownerA}', '  Microsoft  ', 'a-ms-1', 'RESEARCH', '2026-06-06', '2026-06-06', '2026-06-06T10:00:00Z'),
        ('${ownerA}', 'microsoft', 'a-ms-2', 'APPLIED', '2026-06-07', '2026-06-07', '2026-06-07T10:00:00Z'),
        ('${ownerA}', '', 'a-blank-1', 'RESEARCH', '2026-06-08', '2026-06-08', '2026-06-08T10:00:00Z'),
        ('${ownerA}', '   ', 'a-blank-2', 'RESEARCH', '2026-06-09', '2026-06-09', '2026-06-09T10:00:00Z'),
        ('${ownerA}', 'Former Linked Co', 'a-linked-renamed-blank', 'RESEARCH', '2026-06-10', '2026-06-10', '2026-06-10T10:00:00Z')
      RETURNING id, position AS tag
    `);
    const byTag = Object.fromEntries(aJobs.map((r) => [r.tag, r.id]));

    // Add an interview round on Owner A's job to confirm rounds stay untouched.
    await db.query(
      `INSERT INTO public.interview_rounds (job_id, user_id, round_name, interview_date, status)
       VALUES ($1, $2, 'Technical Screen', '2026-06-15', 'scheduled')`,
      [byTag['a-mercury-2'], ownerA]
    );

    // Pre-associate Mercury 1 & 2 as distinct confirmed-domain companies, Explicit Co as explicit, and Old Corp before older-client edit.
    await db.query(`SET request.jwt.claim.sub = '${ownerA}'`);
    const m1 = (await db.query<{ company_id: string }>(
      `SELECT company_id FROM public.associate_job_company($1, 'Mercury', 'automatic')`,
      [byTag['a-mercury-1']]
    )).rows[0];
    const m2 = (await db.query<{ company_id: string }>(
      `SELECT company_id FROM public.associate_job_company($1, 'Mercury', 'separate')`,
      [byTag['a-mercury-2']]
    )).rows[0];
    await db.query(
      `UPDATE public.companies
       SET domain_provenance = 'user_confirmed',
           website_domain = CASE WHEN id = $1 THEN 'mercury-one.example' ELSE 'mercury-two.example' END
       WHERE id IN ($1, $2)`,
      [m1.company_id, m2.company_id]
    );

    // Explicit choice pointing to an explicitly chosen company record (even with a different display name).
    const explicitTarget = (await db.query<{ id: string }>(
      `INSERT INTO public.companies (user_id, display_name, normalized_name)
       VALUES ($1, 'Explicit Holdings GmbH', 'explicit holdings gmbh')
       RETURNING id`,
      [ownerA]
    )).rows[0];
    await db.query(
      `SELECT * FROM public.associate_job_company($1, 'Explicit Co', 'select', $2)`,
      [byTag['a-explicit'], explicitTarget.id]
    );

    // Manually separate Separated Co, then simulate an older client editing jobs.company to 'Microsoft'.
    const separatedStale = (await db.query<{ company_id: string }>(
      `SELECT company_id FROM public.associate_job_company($1, 'Separated Co', 'separate')`,
      [byTag['a-separated-stale']]
    )).rows[0];
    await db.query(
      `UPDATE public.jobs SET company = 'Microsoft' WHERE id = $1`,
      [byTag['a-separated-stale']]
    );

    // Link Old Corp then simulate an older client updating jobs.company directly to 'Microsoft' without touching job_companies.
    await db.query(
      `SELECT * FROM public.associate_job_company($1, 'Old Corp', 'automatic')`,
      [byTag['a-stale-older-client']]
    );
    await db.query(
      `UPDATE public.jobs SET company = 'Microsoft' WHERE id = $1`,
      [byTag['a-stale-older-client']]
    );

    // Link Former Linked Co then rename jobs.company to whitespace (backfill skips blank names; reconciliation must not count it as stale).
    await db.query(
      `SELECT * FROM public.associate_job_company($1, 'Former Linked Co', 'automatic')`,
      [byTag['a-linked-renamed-blank']]
    );
    await db.query(
      `UPDATE public.jobs SET company = '   ' WHERE id = $1`,
      [byTag['a-linked-renamed-blank']]
    );

    // Seed Owner B with overlapping names ('Mercury', 'Microsoft') + 12 extra jobs.
    await db.query(`
      INSERT INTO public.jobs (user_id, company, position, status, date_added, last_updated, updated_at)
      VALUES
        ('${ownerB}', 'Mercury', 'b-mercury-1', 'APPLIED', '2026-06-01', '2026-06-01', '2026-06-01T11:00:00Z'),
        ('${ownerB}', 'mercury', 'b-mercury-2', 'RESEARCH', '2026-06-02', '2026-06-02', '2026-06-02T11:00:00Z'),
        ('${ownerB}', 'Microsoft', 'b-ms-1', 'OFFER', '2026-06-03', '2026-06-03', '2026-06-03T11:00:00Z')
    `);

    // Clear JWT claim to simulate manual execution in SQL Editor (postgres/service_role).
    await db.query(`RESET request.jwt.claim.sub`);

    // Capture full before-snapshots of jobs, interview_rounds, and application_events.
    const jobsBefore = (await db.query('SELECT * FROM public.jobs ORDER BY id')).rows;
    const roundsBefore = (await db.query('SELECT * FROM public.interview_rounds ORDER BY id')).rows;
    const eventsBefore = (await db.query('SELECT * FROM public.application_events ORDER BY id')).rows;

    // 1. Run owner-scoped backfill for Owner A only -> Owner B must remain untouched.
    const runA = (await db.query<any>('SELECT * FROM public.backfill_job_companies($1)', [ownerA])).rows;
    expect(runA).toHaveLength(1);
    expect(runA[0]).toMatchObject({
      user_id: ownerA,
      total_jobs: 11,
      preserved_count: 3, // m1, m2, explicit
      repaired_count: 1, // stale automatic older-client edit -> Microsoft
      linked_count: 2, // a-ms-1, a-ms-2 reuse Microsoft
      created_companies_count: 2, // Microsoft + Mercury conflict
      conflict_count: 2, // a-mercury-conflict + a-separated-stale flagged for review
      skipped_blank_count: 3, // a-blank-1, a-blank-2, a-linked-renamed-blank
      error_count: 0,
    });
    expect(runA[0].exceptions).toHaveLength(5);
    expect(runA[0].exceptions.map((e: any) => e.reason).sort()).toEqual([
      'blank_company_name',
      'blank_company_name',
      'blank_company_name',
      'conflict_needs_review',
      'explicit_stale_needs_review',
    ]);

    // Verify manually separated link whose job text changed was PRESERVED (not overwritten by Microsoft) and flagged for review.
    const separatedStaleAssoc = (await db.query<{
      company_id: string;
      association_source: string;
      needs_review: boolean;
      normalized_company_name_snapshot: string;
      revision: number;
    }>(
      'SELECT company_id, association_source, needs_review, normalized_company_name_snapshot, revision FROM public.job_companies WHERE job_id = $1',
      [byTag['a-separated-stale']]
    )).rows[0];
    expect(separatedStaleAssoc).toEqual({
      company_id: separatedStale.company_id,
      association_source: 'separated',
      needs_review: true,
      normalized_company_name_snapshot: 'separated co',
      revision: 2,
    });

    // Direct automatic RPC call on the stale separated link also preserves it without overwriting or bumping revision.
    await db.query(`SET request.jwt.claim.sub = '${ownerA}'`);
    const directRepairSeparated = (await db.query<any>(
      `SELECT company_id, association_source, needs_review, association_revision, created_company
       FROM public.associate_job_company($1, 'Microsoft', 'automatic')`,
      [byTag['a-separated-stale']]
    )).rows[0];
    expect(directRepairSeparated).toEqual({
      company_id: separatedStale.company_id,
      association_source: 'separated',
      needs_review: true,
      association_revision: 2,
      created_company: false,
    });
    await db.query(`RESET request.jwt.claim.sub`);

    // Verify Owner B still has 0 companies and 0 associations after Owner A's run.
    expect((await db.query('SELECT id FROM public.companies WHERE user_id = $1', [ownerB])).rows).toHaveLength(0);
    expect((await db.query('SELECT job_id FROM public.job_companies WHERE user_id = $1', [ownerB])).rows).toHaveLength(0);

    // Verify Owner A's explicit link was preserved untouched.
    const explicitAssoc = (await db.query<{ company_id: string; association_source: string }>(
      'SELECT company_id, association_source FROM public.job_companies WHERE job_id = $1',
      [byTag['a-explicit']]
    )).rows[0];
    expect(explicitAssoc).toEqual({
      company_id: explicitTarget.id,
      association_source: 'explicit',
    });

    // Verify Owner A's stale older-client job + both Microsoft variants share ONE Microsoft Company.
    const msLinksA = (await db.query<{ company_id: string }>(
      `SELECT DISTINCT company_id FROM public.job_companies WHERE job_id = ANY($1::uuid[])`,
      [[byTag['a-stale-older-client'], byTag['a-ms-1'], byTag['a-ms-2']]]
    )).rows;
    expect(msLinksA).toHaveLength(1);

    // 2. Run all-owners backfill -> Owner A is idempotent (0 new writes), Owner B gets cleanly backfilled.
    const runAll = (await db.query<any>('SELECT * FROM public.backfill_job_companies(NULL)')).rows;
    expect(runAll).toHaveLength(2);
    expect(runAll[0]).toMatchObject({
      user_id: ownerA,
      total_jobs: 11,
      preserved_count: 8,
      linked_count: 0,
      repaired_count: 0,
      created_companies_count: 0,
      conflict_count: 0,
      skipped_blank_count: 3,
      error_count: 0,
    });
    expect(runAll[0].exceptions.map((e: any) => e.reason).sort()).toEqual([
      'blank_company_name',
      'blank_company_name',
      'blank_company_name',
      'existing_conflict_needs_review',
      'existing_explicit_stale_needs_review',
    ]);
    expect(runAll[1]).toMatchObject({
      user_id: ownerB,
      total_jobs: 3,
      preserved_count: 0,
      linked_count: 3,
      repaired_count: 0,
      created_companies_count: 2, // Mercury + Microsoft (isolated from Owner A!)
      conflict_count: 0,
      skipped_blank_count: 0,
      error_count: 0,
      exceptions: [],
    });

    // Owner B's Mercury and Microsoft companies must be completely distinct from Owner A's.
    const sharedCompanyIds = await db.query(`
      SELECT a.company_id
      FROM public.job_companies a
      JOIN public.job_companies b ON a.company_id = b.company_id
      WHERE a.user_id = $1 AND b.user_id = $2
    `, [ownerA, ownerB]);
    expect(sharedCompanyIds.rows).toHaveLength(0);

    // 3. Re-run all-owners backfill again -> zero new companies, zero duplicates.
    const companiesCountAfterRun2 = (await db.query('SELECT COUNT(*)::int AS c FROM public.companies')).rows[0];
    const runAllAgain = (await db.query<any>('SELECT * FROM public.backfill_job_companies(NULL)')).rows;
    expect(runAllAgain[0].created_companies_count).toBe(0);
    expect(runAllAgain[1].created_companies_count).toBe(0);
    expect((await db.query('SELECT COUNT(*)::int AS c FROM public.companies')).rows[0]).toEqual(companiesCountAfterRun2);

    // 4. Reconciliation query: zero unlinked non-blank jobs and zero stale links.
    const reconciliation = (await db.query<any>(`
      SELECT
        j.user_id,
        COUNT(*)::int AS total_jobs,
        COUNT(*) FILTER (WHERE public.normalize_company_name(COALESCE(j.company, '')) = '')::int AS blank_company_jobs,
        COUNT(*) FILTER (
          WHERE public.normalize_company_name(COALESCE(j.company, '')) <> ''
            AND jc.job_id IS NULL
        )::int AS unlinked_non_blank,
        COUNT(*) FILTER (
          WHERE public.normalize_company_name(COALESCE(j.company, '')) <> ''
            AND jc.job_id IS NOT NULL
            AND jc.normalized_company_name_snapshot <> public.normalize_company_name(COALESCE(j.company, ''))
            AND NOT (jc.association_source IN ('explicit', 'separated') AND jc.needs_review IS TRUE)
        )::int AS stale_links,
        COUNT(*) FILTER (WHERE jc.needs_review IS TRUE)::int AS needs_review_links
      FROM public.jobs AS j
      LEFT JOIN public.job_companies AS jc
        ON jc.job_id = j.id
       AND jc.user_id = j.user_id
      GROUP BY j.user_id
      ORDER BY j.user_id
    `)).rows;
    expect(reconciliation).toEqual([
      {
        user_id: ownerA,
        total_jobs: 11,
        blank_company_jobs: 3,
        unlinked_non_blank: 0,
        stale_links: 0,
        needs_review_links: 2,
      },
      {
        user_id: ownerB,
        total_jobs: 3,
        blank_company_jobs: 0,
        unlinked_non_blank: 0,
        stale_links: 0,
        needs_review_links: 0,
      },
    ]);

    // 5. Exact before/after snapshot equality on jobs, interview_rounds, and application_events.
    expect((await db.query('SELECT * FROM public.jobs ORDER BY id')).rows).toEqual(jobsBefore);
    expect((await db.query('SELECT * FROM public.interview_rounds ORDER BY id')).rows).toEqual(roundsBefore);
    expect((await db.query('SELECT * FROM public.application_events ORDER BY id')).rows).toEqual(eventsBefore);

    // Keep the new rows in one Company to check reuse beyond the 1,000-row API page.
    await db.query(`
      INSERT INTO public.jobs (user_id, company, position, status, date_added, last_updated)
      SELECT $1, 'Rerunnable Backfill GmbH', 'bulk-' || n, 'RESEARCH', '2026-06-11', '2026-06-11'
      FROM generate_series(1, 1001) AS n
    `, [ownerA]);
    const bulkJobsBefore = (await db.query('SELECT * FROM public.jobs ORDER BY id')).rows;
    const bulkEventsBefore = (await db.query('SELECT * FROM public.application_events ORDER BY id')).rows;

    const backfill = 'SELECT * FROM public.backfill_job_companies($1)';
    expect((await db.query(backfill, [ownerA])).rows).toMatchObject([
      { total_jobs: 1012, linked_count: 1001, created_companies_count: 1, error_count: 0 },
    ]);
    expect((await db.query(backfill, [ownerA])).rows).toMatchObject([
      { total_jobs: 1012, preserved_count: 1009, linked_count: 0, created_companies_count: 0, error_count: 0 },
    ]);
    expect((await db.query('SELECT * FROM public.jobs ORDER BY id')).rows).toEqual(bulkJobsBefore);
    expect((await db.query('SELECT * FROM public.interview_rounds ORDER BY id')).rows).toEqual(roundsBefore);
    expect((await db.query('SELECT * FROM public.application_events ORDER BY id')).rows).toEqual(bulkEventsBefore);
  } finally {
    await db.close();
  }
});

test('Company identity controls migration (#118) guards shared domains by owner/revision, rejects hiring hosts, keeps distinct names separate, and preserves jobs', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = new PGlite();
  const ownerA = '00000000-0000-4000-8000-0000000000a1';
  const ownerB = '00000000-0000-4000-8000-0000000000b2';

  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS
        $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::uuid $$;

      CREATE TABLE public.jobs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        company TEXT NOT NULL,
        position TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'RESEARCH',
        date_added DATE NOT NULL DEFAULT CURRENT_DATE,
        last_updated DATE NOT NULL DEFAULT CURRENT_DATE,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT TIMESTAMPTZ '2026-06-01 10:00:00+00',
        location TEXT, notes TEXT, salary TEXT, link TEXT
      );

      CREATE TABLE public.application_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        job_id UUID NOT NULL REFERENCES public.jobs(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
        from_status TEXT,
        to_status TEXT NOT NULL,
        occurred_on DATE NOT NULL
      );

      CREATE FUNCTION public.touch_jobs_updated_at() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        NEW.updated_at := clock_timestamp();
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_jobs_updated_at
        BEFORE UPDATE ON public.jobs
        FOR EACH ROW EXECUTE FUNCTION public.touch_jobs_updated_at();
    `);

    await db.query('INSERT INTO auth.users (id) VALUES ($1), ($2)', [ownerA, ownerB]);

    // Apply all three Phase 2 migrations; re-apply #118 migration for rerunnability.
    await db.exec(readFileSync('migrations/add_companies_and_job_companies.sql', 'utf8'));
    await db.exec(readFileSync('migrations/add_company_backfill.sql', 'utf8'));
    const controlsMigration = readFileSync('migrations/add_company_identity_controls.sql', 'utf8');
    await db.exec(controlsMigration);
    await db.exec(controlsMigration);

    // Verify least-privilege grants on update_company_website and icann_public_suffix_rules.
    const grants = (await db.query<{
      auth_exec: boolean;
      anon_exec: boolean;
      auth_psl_select: boolean;
      anon_psl_select: boolean;
    }>(`
      SELECT
        has_function_privilege('authenticated', 'public.update_company_website(uuid, text, integer, uuid, integer)', 'EXECUTE') AS auth_exec,
        has_function_privilege('anon', 'public.update_company_website(uuid, text, integer, uuid, integer)', 'EXECUTE') AS anon_exec,
        has_table_privilege('authenticated', 'public.icann_public_suffix_rules', 'SELECT') AS auth_psl_select,
        has_table_privilege('anon', 'public.icann_public_suffix_rules', 'SELECT') AS anon_psl_select
    `)).rows[0];
    expect(grants).toEqual({
      auth_exec: true,
      anon_exec: false,
      auth_psl_select: false,
      anon_psl_select: false,
    });

    // Seed jobs for Owner A.
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [ownerA]);
    const seededJobs = (await db.query<{ id: string; company: string }>(`
      INSERT INTO public.jobs (user_id, company, position) VALUES
        ($1, 'Google GmbH', 'Staff Engineer'),
        ($1, 'Google Cloud', 'Solutions Architect'),
        ($1, 'Google Cloud', 'Cloud Engineer'),
        ($1, 'Mercury', 'Backend Engineer'),
        ($1, 'Mercury', 'Frontend Engineer'),
        ($1, 'Mercury', 'Mobile Engineer')
      RETURNING id, company
    `, [ownerA])).rows;
    const [googleGmbhJob, googleCloudJob1, googleCloudJob2, mercuryJob1, mercuryJob2, mercuryJob3] = seededJobs;

    const jobsSnapshotBefore = (await db.query('SELECT * FROM public.jobs ORDER BY id')).rows;
    const eventsSnapshotBefore = (await db.query('SELECT * FROM public.application_events ORDER BY id')).rows;

    // 1. Link Google GmbH and confirm google.com via revision-guarded update_company_website.
    const googleGmbhAssoc = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Google GmbH', 'automatic', NULL, NULL, NULL)`,
      [googleGmbhJob.id]
    )).rows[0];
    const updatedGoogle = (await db.query<any>(
      `SELECT * FROM public.update_company_website($1, 'google.com', $2)`,
      [googleGmbhAssoc.company_id, googleGmbhAssoc.company_revision]
    )).rows[0];
    expect(updatedGoogle).toMatchObject({
      id: googleGmbhAssoc.company_id,
      display_name: 'Google GmbH',
      website_domain: 'google.com',
      domain_provenance: 'user_confirmed',
      review_state: 'none',
      revision: 2,
    });

    // 2. Stale revision raises company_revision_conflict.
    await expect(
      db.query(`SELECT * FROM public.update_company_website($1, 'alphabet.com', $2)`, [
        googleGmbhAssoc.company_id,
        1,
      ])
    ).rejects.toThrow(/company_revision_conflict/);

    // 3. Bare public suffixes, non-ICANN/local/IP hosts, and shared hiring hosts
    //    are all rejected at the DB boundary using the ICANN Public Suffix List.
    for (const badDomain of [
      'co.uk',
      'org.uk',
      'com.au',
      'co.jp',
      'foo.ck',
      'a.kawasaki.jp',
      'foo.example',
      'foo.invalid',
      'foo.notarealtld',
      'linkedin.com',
      'de.linkedin.com',
      'boards.greenhouse.io',
      'jobs.lever.co',
      'acme.wd3.myworkdayjobs.com',
      'stepstone.de',
      'indeed.de',
      'localhost',
      'app.local',
      'home.arpa',
      'router.home.arpa',
      '127.0.0.1',
    ]) {
      await expect(
        db.query(`SELECT * FROM public.update_company_website($1, $2, $3)`, [
          googleGmbhAssoc.company_id,
          badDomain,
          updatedGoogle.revision,
        ])
      ).rejects.toThrow(/invalid_website_domain/);
    }

    // Valid multi-label ICANN domains and PSL exceptions pass DB validation.
    for (const goodDomain of [
      'example.co.uk',
      'bar.foo.ck',
      'www.ck',
      'city.kawasaki.jp',
      'xn--mnchen-3ya.de',
    ]) {
      const check = (await db.query<{ ok: boolean }>(
        `SELECT public.is_valid_company_website_domain($1) AS ok`,
        [goodDomain]
      )).rows[0];
      expect(check.ok, `DB should accept valid ICANN domain ${goodDomain}`).toBe(true);
    }

    // 4. Updating domain invalidates cached provider artwork in automatic mode,
    //    but preserves uploaded artwork.
    await db.query(
      `UPDATE public.companies SET logo_provider = 'logo_dev', logo_object_path = 'u/c/v1.png', logo_etag = '"e1"', logo_verified_at = NOW() WHERE id = $1`,
      [googleGmbhAssoc.company_id]
    );
    const changedDomain = (await db.query<any>(
      `SELECT * FROM public.update_company_website($1, 'google.de', $2)`,
      [googleGmbhAssoc.company_id, updatedGoogle.revision]
    )).rows[0];
    const afterDomainChangeRow = (await db.query<any>(
      `SELECT logo_provider, logo_object_path, logo_etag, logo_verified_at FROM public.companies WHERE id = $1`,
      [googleGmbhAssoc.company_id]
    )).rows[0];
    expect(afterDomainChangeRow).toEqual({
      logo_provider: null,
      logo_object_path: null,
      logo_etag: null,
      logo_verified_at: null,
    });
    // Switch back to google.com and test uploaded preservation.
    const backToGoogle = (await db.query<any>(
      `SELECT * FROM public.update_company_website($1, 'google.com', $2)`,
      [googleGmbhAssoc.company_id, changedDomain.revision]
    )).rows[0];
    await db.query(
      `UPDATE public.companies SET logo_mode = 'uploaded', logo_object_path = 'u/c/upload.png' WHERE id = $1`,
      [googleGmbhAssoc.company_id]
    );
    const uploadedDomainChange = (await db.query<any>(
      `SELECT * FROM public.update_company_website($1, 'google.com', $2)`,
      [googleGmbhAssoc.company_id, backToGoogle.revision]
    )).rows[0];
    expect(uploadedDomainChange.logo_mode).toBe('uploaded');
    const uploadedRow = (await db.query<any>(
      `SELECT logo_object_path FROM public.companies WHERE id = $1`,
      [googleGmbhAssoc.company_id]
    )).rows[0];
    expect(uploadedRow.logo_object_path).toBe('u/c/upload.png');

    // 5. Google Cloud on google.com stays separate from Google GmbH unless explicitly selected.
    const googleCloud1 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Google Cloud', 'separate', NULL, NULL, NULL)`,
      [googleCloudJob1.id]
    )).rows[0];
    expect(googleCloud1.company_id).not.toBe(googleGmbhAssoc.company_id);
    await db.query(`SELECT * FROM public.update_company_website($1, 'google.com', $2)`, [
      googleCloud1.company_id,
      googleCloud1.company_revision,
    ]);

    // A second Google Cloud job with domain_hint google.com reuses Google Cloud (compatible name),
    // never Google GmbH!
    const googleCloud2 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Google Cloud', 'automatic', NULL, 'google.com', NULL)`,
      [googleCloudJob2.id]
    )).rows[0];
    expect(googleCloud2.company_id).toBe(googleCloud1.company_id);
    expect(googleCloud2.needs_review).toBe(false);

    // 6. Mercury homonyms: separate second Mercury, assign distinct domains, conflict on 3rd name-only,
    //    and explicitly resolve the conflict via select.
    const m1 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'automatic', NULL, NULL, NULL)`,
      [mercuryJob1.id]
    )).rows[0];
    await db.query(`SELECT * FROM public.update_company_website($1, 'mercury.com', $2)`, [
      m1.company_id,
      m1.company_revision,
    ]);
    const m2 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'separate', NULL, NULL, NULL)`,
      [mercuryJob2.id]
    )).rows[0];
    expect(m2.company_id).not.toBe(m1.company_id);
    await db.query(`SELECT * FROM public.update_company_website($1, 'mercury.co.uk', $2)`, [
      m2.company_id,
      m2.company_revision,
    ]);
    const m3Conflict = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'automatic', NULL, NULL, NULL)`,
      [mercuryJob3.id]
    )).rows[0];
    expect(m3Conflict.needs_review).toBe(true);
    expect(m3Conflict.company_review_state).toBe('conflict');

    // Explicitly confirming m3Conflict's own conflict Company clears conflict state and needs_review.
    const m3Resolved = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'select', $2, NULL, $3)`,
      [mercuryJob3.id, m3Conflict.company_id, m3Conflict.association_revision]
    )).rows[0];
    expect(m3Resolved.needs_review).toBe(false);
    expect(m3Resolved.company_review_state).toBe('none');
    expect(m3Resolved.association_source).toBe('explicit');

    // 6b. Fresh second separation after a sibling joins a previously separated Company
    //     must create a new Company rather than being treated as a lost-response replay.
    //     First verify true lost-response replay still works with pre-separation revision (rev - 1)
    //     or NULL while exclusive (1 job).
    const m2ReplayPreRev = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'separate', NULL, NULL, $2)`,
      [mercuryJob2.id, m2.association_revision - 1]
    )).rows[0];
    expect(m2ReplayPreRev.company_id).toBe(m2.company_id);
    expect(m2ReplayPreRev.created_company).toBe(false);

    const m2ReplayNullExclusive = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'separate', NULL, NULL, NULL)`,
      [mercuryJob2.id]
    )).rows[0];
    expect(m2ReplayNullExclusive.company_id).toBe(m2.company_id);
    expect(m2ReplayNullExclusive.created_company).toBe(false);

    // Now mercuryJob3 explicitly joins m2's previously separated Company (now 2 siblings share it).
    await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'select', $2, NULL, $3)`,
      [mercuryJob3.id, m2.company_id, m3Resolved.association_revision]
    );

    // Separating mercuryJob2 at its CURRENT revision must create a fresh Company and leave
    // mercuryJob3 untouched on m2's Company.
    const m2FreshSeparate = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Mercury', 'separate', NULL, NULL, $2)`,
      [mercuryJob2.id, m2.association_revision]
    )).rows[0];
    expect(m2FreshSeparate.created_company).toBe(true);
    expect(m2FreshSeparate.company_id).not.toBe(m2.company_id);
    expect(m2FreshSeparate.association_revision).toBe(m2.association_revision + 1);
    const siblingAfterReseparate = (await db.query<{ company_id: string }>(
      `SELECT company_id FROM public.job_companies WHERE job_id = $1`,
      [mercuryJob3.id]
    )).rows[0];
    expect(siblingAfterReseparate.company_id).toBe(m2.company_id);

    // 6c. Pending domain hints on concurrent same-name saves prevent grouping
    //     before either website is confirmed, and p_expected_company_revision
    //     rejects confirming a conflict Company whose revision already advanced.
    const concurrentJobs = (await db.query<{ id: string }>(`
      INSERT INTO public.jobs (user_id, company, position) VALUES
        ($1, 'Nova', 'Nova US'),
        ($1, 'Nova', 'Nova UK'),
        ($1, 'Nova', 'Nova US 2')
      RETURNING id
    `, [ownerA])).rows;
    const [novaUsJob, novaUkJob, novaUsJob2] = concurrentJobs;

    const nova1 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Nova', 'automatic', NULL, 'nova.com', NULL)`,
      [novaUsJob.id]
    )).rows[0];
    expect(nova1.created_company).toBe(true);
    expect(nova1.needs_review).toBe(false);

    // Same domain_hint before confirmation still reuses nova1 cleanly.
    const nova1Same = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Nova', 'automatic', NULL, 'nova.com', NULL)`,
      [novaUsJob2.id]
    )).rows[0];
    expect(nova1Same.company_id).toBe(nova1.company_id);
    expect(nova1Same.needs_review).toBe(false);

    // Different domain_hint before confirmation must NOT reuse nova1!
    const nova2 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Nova', 'automatic', NULL, 'nova.co.uk', NULL)`,
      [novaUkJob.id]
    )).rows[0];
    expect(nova2.company_id).not.toBe(nova1.company_id);
    expect(nova2.needs_review).toBe(true);
    expect(nova2.company_review_state).toBe('conflict');

    // Another tab updates nova2's website first (clearing conflict and bumping revision 1 -> 2).
    await db.query(`SELECT * FROM public.update_company_website($1, 'nova-concurrent.co.uk', $2)`, [
      nova2.company_id,
      nova2.company_revision,
    ]);

    // Selecting/confirming nova2 with stale p_expected_company_revision = 1 must raise company_revision_conflict!
    await expect(
      db.query(
        `SELECT * FROM public.associate_job_company($1, 'Nova', 'select', $2, NULL, $3, $4)`,
        [novaUkJob.id, nova2.company_id, nova2.association_revision, nova2.company_revision]
      )
    ).rejects.toThrow(/company_revision_conflict/);

    // 6d. Confirming then clearing a website clears stale job_companies.domain_hint
    //     (without bumping association revision) so a later same-name job with a
    //     new domain_hint reuses the Company cleanly instead of spawning a conflict.
    const clearHintJobs = (await db.query<{ id: string }>(`
      INSERT INTO public.jobs (user_id, company, position) VALUES
        ($1, 'Pulse', 'Pulse Role 1'),
        ($1, 'Pulse', 'Pulse Role 2')
      RETURNING id
    `, [ownerA])).rows;
    const [pulseJob1, pulseJob2] = clearHintJobs;

    const pulse1 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Pulse', 'automatic', NULL, 'pulse.com', NULL)`,
      [pulseJob1.id]
    )).rows[0];
    const pulseConfirmed = (await db.query<any>(
      `SELECT * FROM public.update_company_website($1, 'pulse.com', $2, $3, $4)`,
      [pulse1.company_id, pulse1.company_revision, pulseJob1.id, pulse1.association_revision]
    )).rows[0];
    const pulseCleared = (await db.query<any>(
      `SELECT * FROM public.update_company_website($1, NULL, $2, $3, $4)`,
      [pulse1.company_id, pulseConfirmed.revision, pulseJob1.id, pulse1.association_revision]
    )).rows[0];
    expect(pulseCleared.website_domain).toBeNull();
    const pulse1AssocAfterClear = (await db.query<{ domain_hint: string | null; revision: number }>(
      `SELECT domain_hint, revision FROM public.job_companies WHERE job_id = $1`,
      [pulseJob1.id]
    )).rows[0];
    expect(pulse1AssocAfterClear).toEqual({
      domain_hint: null,
      revision: pulse1.association_revision,
    });

    const pulse2 = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Pulse', 'automatic', NULL, 'pulse.io', NULL)`,
      [pulseJob2.id]
    )).rows[0];
    expect(pulse2.company_id).toBe(pulse1.company_id);
    expect(pulse2.needs_review).toBe(false);

    // 6e. update_company_website with p_job_id rejects un-refreshed concurrent relink/separation
    //     or needs_review even when the old Company's revision did not change.
    const pulseSeparated = (await db.query<any>(
      `SELECT * FROM public.associate_job_company($1, 'Pulse', 'separate', NULL, NULL, $2)`,
      [pulseJob1.id, pulse1.association_revision]
    )).rows[0];
    expect(pulseSeparated.company_id).not.toBe(pulse1.company_id);

    // Old Company pulse1.company_id is STILL at pulseCleared.revision, but pulseJob1 moved to pulseSeparated!
    await expect(
      db.query(
        `SELECT * FROM public.update_company_website($1, 'stale-relink.io', $2, $3, $4)`,
        [pulse1.company_id, pulseCleared.revision, pulseJob1.id, pulse1.association_revision]
      )
    ).rejects.toThrow(/association_revision_conflict/);
    const pulse1AfterRejectedWrite = (await db.query<{ website_domain: string | null }>(
      `SELECT website_domain FROM public.companies WHERE id = $1`,
      [pulse1.company_id]
    )).rows[0];
    expect(pulse1AfterRejectedWrite.website_domain).toBeNull();

    // Also reject when the link is flagged needs_review = TRUE (e.g. concurrent rename of explicit link).
    await db.query(`UPDATE public.job_companies SET needs_review = TRUE WHERE job_id = $1`, [pulseJob1.id]);
    await expect(
      db.query(
        `SELECT * FROM public.update_company_website($1, 'flagged-write.io', $2, $3, $4)`,
        [pulseSeparated.company_id, pulseSeparated.company_revision, pulseJob1.id, pulseSeparated.association_revision]
      )
    ).rejects.toThrow(/association_revision_conflict/);

    // 7. Cross-account denial: Owner B cannot update Owner A's Company or select it.
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [ownerB]);
    const ownerBJob = (await db.query<{ id: string }>(
      `INSERT INTO public.jobs (user_id, company, position) VALUES ($1, 'Google GmbH', 'SRE') RETURNING id`,
      [ownerB]
    )).rows[0];
    await expect(
      db.query(`SELECT * FROM public.update_company_website($1, 'evil.com', $2)`, [
        googleGmbhAssoc.company_id,
        uploadedDomainChange.revision,
      ])
    ).rejects.toThrow(/company_not_found/);
    await expect(
      db.query(`SELECT * FROM public.associate_job_company($1, 'Google GmbH', 'select', $2, NULL, NULL)`, [
        ownerBJob.id,
        googleGmbhAssoc.company_id,
      ])
    ).rejects.toThrow(/company_not_found/);

    // Integration POST writes the job and the optional hint in one RPC.
    await db.exec(`
      CREATE FUNCTION public.record_integration_test_event() RETURNS TRIGGER LANGUAGE plpgsql
      SECURITY DEFINER SET search_path = '' AS $$
      BEGIN
        INSERT INTO public.application_events (job_id, user_id, to_status, occurred_on)
        VALUES (NEW.id, NEW.user_id, NEW.status, NEW.date_added);
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER integration_test_event AFTER INSERT ON public.jobs
        FOR EACH ROW EXECUTE FUNCTION public.record_integration_test_event();
      ALTER ROLE service_role BYPASSRLS;
      GRANT INSERT, SELECT ON public.jobs TO service_role;
    `);
    const integrationMigration = readFileSync('migrations/add_integration_company_website.sql', 'utf8');
    await db.exec(integrationMigration);
    await db.exec(integrationMigration);

    const createAgentJob = `SELECT * FROM public.create_integration_job_with_company_hint($1, $2::jsonb, $3)`;
    const agentPayload = {
      company: 'Mercury', position: 'Agent Role', location: 'Munich',
      status: 'RESEARCH', date_added: '2026-12-22', last_updated: '2026-12-22',
      notes: 'Private', salary: null, link: 'https://linkedin.com/jobs/view/125',
      id: mercuryJob1.id, user_id: ownerB
    };
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [ownerA]);
    await db.exec('SET ROLE authenticated');
    await expect(db.query(createAgentJob, [ownerA, agentPayload, 'mercury.com']))
      .rejects.toThrow(/permission denied/);
    await db.exec('RESET ROLE');

    await db.exec('SET ROLE service_role');
    const agentJob = (await db.query<{ id: string; updated_at: Date }>(
      createAgentJob, [ownerA, agentPayload, 'mercury.com']
    )).rows[0];
    const ownerBAgentJob = (await db.query<{ id: string }>(
      createAgentJob, [ownerB, agentPayload, 'mercury.com']
    )).rows[0];
    const repairableJob = (await db.query<{ id: string }>(
      createAgentJob, [ownerA, { ...agentPayload, position: 'Repairable' }, 'home.arpa']
    )).rows[0];
    await db.exec('RESET ROLE');
    expect(agentJob).toMatchObject({ user_id: ownerA, link: agentPayload.link, notes: agentPayload.notes });
    expect(agentJob.id).not.toBe(mercuryJob1.id);

    await db.exec('SET ROLE authenticated');
    const appAssociations = (await db.query(`
      SELECT jc.job_id, jc.company_id, jc.domain_hint, jc.needs_review,
             c.website_domain, c.domain_provenance
      FROM public.job_companies jc
      JOIN public.companies c ON c.id = jc.company_id
      WHERE jc.job_id = ANY($1::uuid[])
    `, [[agentJob.id, ownerBAgentJob.id, repairableJob.id]])).rows;
    expect(appAssociations).toEqual([{
      job_id: agentJob.id, company_id: m1.company_id, domain_hint: 'mercury.com',
      needs_review: false, website_domain: 'mercury.com', domain_provenance: 'user_confirmed',
    }]);
    // App repair sees the resolved link immediately and leaves it in place.
    const repaired = (await db.query(
      'SELECT company_id, domain_hint, created_company FROM public.associate_job_company($1, $2)',
      [agentJob.id, agentPayload.company]
    )).rows[0];
    expect(repaired).toEqual({ company_id: m1.company_id, domain_hint: 'mercury.com', created_company: false });
    await db.exec('RESET ROLE');

    const agentEvents = (await db.query(`
      SELECT job_id, to_status, occurred_on FROM public.application_events ORDER BY job_id
    `)).rows;
    expect(agentEvents).toHaveLength(3);
    expect(agentEvents).toEqual(expect.arrayContaining(
      [agentJob.id, ownerBAgentJob.id, repairableJob.id].map(job_id =>
        expect.objectContaining({ job_id, to_status: 'RESEARCH', occurred_on: new Date('2026-12-22') }))
    ));
    const ownerBAssociation = (await db.query<{ user_id: string; company_id: string }>(
      'SELECT user_id, company_id FROM public.job_companies WHERE job_id = $1', [ownerBAgentJob.id]
    )).rows[0];
    expect(ownerBAssociation.user_id).toBe(ownerB);
    expect(ownerBAssociation.company_id).not.toBe(m1.company_id);
    expect((await db.query('SELECT updated_at FROM public.jobs WHERE id = $1', [agentJob.id])).rows)
      .toEqual([{ updated_at: agentJob.updated_at }]);

    // 8. Owner A's initial jobs and the Event Log remain unchanged.
    const ownerAJobsAfter = (await db.query(
      `SELECT * FROM public.jobs WHERE id = ANY($1::uuid[]) ORDER BY id`,
      [seededJobs.map((j) => j.id)]
    )).rows;
    const eventsAfter = (await db.query(
      'SELECT * FROM public.application_events WHERE NOT (job_id = ANY($1::uuid[])) ORDER BY id',
      [[agentJob.id, ownerBAgentJob.id, repairableJob.id]]
    )).rows;
    expect(ownerAJobsAfter).toEqual(jobsSnapshotBefore);
    expect(eventsAfter).toEqual(eventsSnapshotBefore);
  } finally {
    await db.close();
  }
});
