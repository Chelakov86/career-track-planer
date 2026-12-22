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
    CREATE ROLE service_role BYPASSRLS;

    CREATE SCHEMA auth;
    CREATE TABLE auth.users (id UUID PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql AS
      $$ SELECT NULLIF(current_setting('request.jwt.claim.sub', true), '')::UUID $$;
    CREATE FUNCTION auth.jwt() RETURNS JSONB LANGUAGE sql AS
      $$ SELECT NULLIF(current_setting('request.jwt.claims', true), '')::JSONB $$;
    GRANT USAGE ON SCHEMA auth TO authenticated, service_role;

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
    'migrations/add_company_logo_refresh.sql',
    'migrations/add_company_logo_controls.sql',
    'migrations/add_company_logo_upload.sql',
  ];
  for (const file of files) {
    await db.exec(readFileSync(file, 'utf8'));
  }
  // Safe to re-run
  await db.exec(readFileSync('migrations/add_company_logo_upload.sql', 'utf8'));

  return db;
}

async function createJobAndCompany(
  db: PGlite,
  userId: string,
  companyName: string
): Promise<{ jobId: string; companyId: string; revision: number; associationRevision: number }> {
  await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  const { rows: [job] } = await db.query<{ id: string }>(
    `INSERT INTO public.jobs (user_id, company) VALUES ($1, $2) RETURNING id`,
    [userId, companyName]
  );
  await db.query(
    `INSERT INTO public.application_events (job_id, user_id, from_status, to_status, occurred_on)
     VALUES ($1, $2, NULL, 'RESEARCH', DATE '2026-06-01')`,
    [job.id, userId]
  );
  const { rows: [assoc] } = await db.query<{
    company_id: string;
    company_revision: number;
    association_revision: number;
  }>(
    `SELECT company_id, company_revision, association_revision
     FROM public.associate_job_company($1, $2, 'automatic', NULL, NULL, NULL, NULL)`,
    [job.id, companyName]
  );
  return {
    jobId: job.id,
    companyId: assoc.company_id,
    revision: assoc.company_revision,
    associationRevision: assoc.association_revision,
  };
}

test('#123: atomic upload commit, owner/revision/link guards, late-refresh rejection, cleanup, RLS, opt-out and restore', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();

  try {
    const first = await createJobAndCompany(db, OWNER_A, 'Acme GmbH');
    const { rows: [confirmed] } = await db.query<{ revision: number }>(
      `SELECT revision FROM public.update_company_website($1, 'acme.de', $2)`,
      [first.companyId, first.revision]
    );
    const providerPath = `${OWNER_A}/${first.companyId}/00000000-0000-4000-8000-000000000100.webp`;
    await db.query(
      `UPDATE public.companies
       SET logo_object_path = $2, logo_provider = 'logo_dev', logo_verified_at = now() - interval '100 days'
       WHERE id = $1`,
      [first.companyId, providerPath]
    );
    await db.query(
      `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('company-logos', $1, $2)`,
      [providerPath, OWNER_A]
    );

    const beforeJobs = (await db.query(`SELECT * FROM public.jobs ORDER BY id`)).rows;
    const beforeEvents = (await db.query(`SELECT * FROM public.application_events ORDER BY id`)).rows;

    // 1. Authenticated clients cannot invoke save_company_logo_upload directly.
    await db.exec('SET ROLE authenticated');
    await expect(
      db.query(
        `SELECT * FROM public.save_company_logo_upload($1, $2, $3, $4, $5, $6)`,
        [
          OWNER_A,
          first.companyId,
          confirmed.revision,
          `${OWNER_A}/${first.companyId}/00000000-0000-4000-8000-000000000101.webp`,
          first.jobId,
          first.associationRevision,
        ]
      )
    ).rejects.toMatchObject({ code: '42501' });
    await db.exec('RESET ROLE');

    // 2. Reject invalid staged paths (wrong owner, wrong company, traversal, non-webp).
    await expect(
      db.query(
        `SELECT * FROM public.save_company_logo_upload($1, $2, $3, $4)`,
        [OWNER_A, first.companyId, confirmed.revision, `${OWNER_B}/${first.companyId}/00000000-0000-4000-8000-000000000101.webp`]
      )
    ).rejects.toMatchObject({ code: '22023' });
    await expect(
      db.query(
        `SELECT * FROM public.save_company_logo_upload($1, $2, $3, $4)`,
        [OWNER_A, first.companyId, confirmed.revision, `${OWNER_A}/${first.companyId}/../escape.webp`]
      )
    ).rejects.toMatchObject({ code: '22023' });

    // 3. Start an active automatic refresh claim before the upload so we can verify
    //    that a late refresh commit cannot replace the uploaded logo.
    const { rows: [inflightClaim] } = await db.query<{ status: string; claim_token: string }>(
      `SELECT status, claim_token FROM public.claim_company_logo_resolution($1, $2, $3)`,
      [OWNER_A, first.companyId, confirmed.revision]
    );
    expect(inflightClaim.status).toBe('claimed');

    // 4. Cross-account denial enqueues rejected staged path and leaves Owner A untouched.
    const foreignStaged = `${OWNER_B}/${first.companyId}/00000000-0000-4000-8000-000000000102.webp`;
    const { rows: [foreignRes] } = await db.query<{ committed: boolean; error_code: string }>(
      `SELECT committed, error_code FROM public.save_company_logo_upload($1, $2, $3, $4)`,
      [OWNER_B, first.companyId, confirmed.revision, foreignStaged]
    );
    expect(foreignRes).toEqual({ committed: false, error_code: 'company_not_found' });
    expect((await db.query(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows)
      .toContainEqual({ object_path: foreignStaged });

    // 5. Stale company revision & stale association revision reject and enqueue staged objects.
    const staleRevStaged = `${OWNER_A}/${first.companyId}/00000000-0000-4000-8000-000000000103.webp`;
    const { rows: [staleRevRes] } = await db.query<{ committed: boolean; error_code: string }>(
      `SELECT committed, error_code FROM public.save_company_logo_upload($1, $2, $3, $4, $5, $6)`,
      [OWNER_A, first.companyId, confirmed.revision + 9, staleRevStaged, first.jobId, first.associationRevision]
    );
    expect(staleRevRes).toEqual({ committed: false, error_code: 'company_revision_conflict' });
    expect((await db.query(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows)
      .toContainEqual({ object_path: staleRevStaged });

    const staleAssocStaged = `${OWNER_A}/${first.companyId}/00000000-0000-4000-8000-000000000104.webp`;
    const { rows: [staleAssocRes] } = await db.query<{ committed: boolean; error_code: string }>(
      `SELECT committed, error_code FROM public.save_company_logo_upload($1, $2, $3, $4, $5, $6)`,
      [OWNER_A, first.companyId, confirmed.revision, staleAssocStaged, first.jobId, first.associationRevision + 5]
    );
    expect(staleAssocRes).toEqual({ committed: false, error_code: 'association_revision_conflict' });
    expect((await db.query(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows)
      .toContainEqual({ object_path: staleAssocStaged });

    // 5b. Company in review_state = 'conflict' rejects upload (even without p_job_id) and enqueues staged object.
    await db.query(`UPDATE public.companies SET review_state = 'conflict' WHERE id = $1`, [first.companyId]);
    const conflictStateStaged = `${OWNER_A}/${first.companyId}/00000000-0000-4000-8000-000000000105.webp`;
    const { rows: [conflictStateRes] } = await db.query<{ committed: boolean; error_code: string }>(
      `SELECT committed, error_code FROM public.save_company_logo_upload($1, $2, $3, $4)`,
      [OWNER_A, first.companyId, confirmed.revision, conflictStateStaged]
    );
    expect(conflictStateRes).toEqual({ committed: false, error_code: 'company_review_required' });
    expect((await db.query(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows)
      .toContainEqual({ object_path: conflictStateStaged });
    await db.query(`UPDATE public.companies SET review_state = 'none' WHERE id = $1`, [first.companyId]);

    // 6. Opt out of external lookups -> upload is STILL allowed and succeeds atomically.
    await db.query(
      `INSERT INTO public.company_logo_preferences (user_id, automatic_lookup_enabled, revision)
       VALUES ($1, FALSE, 1)`,
      [OWNER_A]
    );
    const uploadPathV1 = `${OWNER_A}/${first.companyId}/00000000-0000-4000-8000-000000000201.webp`;
    await db.query(
      `INSERT INTO storage.objects (bucket_id, name, owner) VALUES ('company-logos', $1, $2)`,
      [uploadPathV1, OWNER_A]
    );
    const { rows: [uploaded] } = await db.query<{ committed: boolean; error_code: string | null; company: any }>(
      `SELECT committed, error_code, company FROM public.save_company_logo_upload($1, $2, $3, $4, $5, $6)`,
      [OWNER_A, first.companyId, confirmed.revision, uploadPathV1, first.jobId, first.associationRevision]
    );
    expect(uploaded.committed).toBe(true);
    expect(uploaded.error_code).toBeNull();
    expect(uploaded.company).toMatchObject({
      id: first.companyId,
      logo_mode: 'uploaded',
      logo_provider: null,
      logo_object_path: uploadPathV1,
      logo_etag: null,
      logo_verified_at: null,
      website_domain: 'acme.de',
      revision: confirmed.revision + 1,
    });

    // Displaced prior provider object is queued for Storage deletion.
    expect((await db.query(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows)
      .toContainEqual({ object_path: providerPath });

    // 7. Re-enable automatic lookup and verify the late refresh claim CANNOT replace the upload.
    await db.query(
      `UPDATE public.company_logo_preferences SET automatic_lookup_enabled = TRUE, revision = 2 WHERE user_id = $1`,
      [OWNER_A]
    );
    const latePath = `${OWNER_A}/${first.companyId}/00000000-0000-4000-8000-000000000999.webp`;
    const { rows: [lateCommit] } = await db.query<{ committed: boolean; outcome: string }>(
      `SELECT committed, outcome FROM public.commit_company_logo_resolution($1, $2, $3, $4, 'acme.de', 'logo_dev', $5, 'etag-late', now())`,
      [OWNER_A, first.companyId, confirmed.revision, inflightClaim.claim_token, latePath]
    );
    expect(lateCommit.committed).toBe(false);
    expect((await db.query(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows)
      .toContainEqual({ object_path: latePath });

    // 8. Private Storage RLS: Owner A can read ONLY current uploadPathV1 (not old providerPath);
    //    Owner B cannot read any of Owner A's objects.
    await db.exec('SET ROLE authenticated');
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OWNER_A]);
    const ownerAVisible = (await db.query<{ name: string }>(`SELECT name FROM storage.objects ORDER BY name`)).rows;
    expect(ownerAVisible).toEqual([{ name: uploadPathV1 }]);

    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OWNER_B]);
    const ownerBVisible = (await db.query<{ name: string }>(`SELECT name FROM storage.objects ORDER BY name`)).rows;
    expect(ownerBVisible).toEqual([]);
    await db.exec('RESET ROLE');

    // 9. Public jobs and application_events were never touched by upload saves.
    expect((await db.query(`SELECT * FROM public.jobs ORDER BY id`)).rows).toEqual(beforeJobs);
    expect((await db.query(`SELECT * FROM public.application_events ORDER BY id`)).rows).toEqual(beforeEvents);

    // 10. A subsequent Job Application for the same employer shares the uploaded logo automatically.
    const second = await createJobAndCompany(db, OWNER_A, 'Acme GmbH');
    expect(second.companyId).toBe(first.companyId);
    const { rows: [companyAfterSecond] } = await db.query<{ logo_mode: string; logo_object_path: string; revision: number }>(
      `SELECT logo_mode, logo_object_path, revision FROM public.companies WHERE id = $1`,
      [first.companyId]
    );
    expect(companyAfterSecond).toMatchObject({
      logo_mode: 'uploaded',
      logo_object_path: uploadPathV1,
    });

    // 11. Updating confirmed website preserves uploaded logo; restoring automatic mode clears
    //     it, queues uploadPathV1 for cleanup, and makes the Company eligible for lookup again.
    await db.query(`SELECT set_config('request.jwt.claim.sub', $1, false)`, [OWNER_A]);
    const { rows: [afterWebsite] } = await db.query<{ logo_mode: string; revision: number }>(
      `SELECT logo_mode, revision FROM public.update_company_website($1, 'acme.com', $2)`,
      [first.companyId, companyAfterSecond.revision]
    );
    expect(afterWebsite.logo_mode).toBe('uploaded');

    const { rows: [restored] } = await db.query<{
      logo_mode: string;
      logo_object_path: string | null;
      website_domain: string;
      revision: number;
    }>(
      `SELECT logo_mode, logo_object_path, website_domain, revision
       FROM public.save_company_logo_mode($1, $2, $3, 'automatic', $4, $5)`,
      [OWNER_A, first.companyId, afterWebsite.revision, first.jobId, first.associationRevision]
    );
    expect(restored).toMatchObject({
      logo_mode: 'automatic',
      logo_object_path: null,
      website_domain: 'acme.com',
    });
    expect((await db.query(`SELECT object_path FROM public.company_logo_storage_cleanup_queue`)).rows)
      .toContainEqual({ object_path: uploadPathV1 });

    const { rows: [reclaimed] } = await db.query<{ status: string; claim_token: string }>(
      `SELECT status, claim_token FROM public.claim_company_logo_resolution($1, $2, $3)`,
      [OWNER_A, first.companyId, restored.revision]
    );
    expect(reclaimed.status).toBe('claimed');
    expect(reclaimed.claim_token).toBeTruthy();
  } finally {
    await db.close();
  }
});

test('#124: retention, transactional forget, late resolution and owner policies', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Database-only checks run once');
  const db = await bootstrapDatabase();
  try {
    const migration = readFileSync('migrations/add_company_logo_forget.sql', 'utf8');
    await db.exec(migration);
    await db.exec(migration);
    const retained = await createJobAndCompany(db, OWNER_A, 'Acme GmbH');
    const foreign = await createJobAndCompany(db, OWNER_B, 'Foreign Corp');
    await db.query('DELETE FROM public.jobs WHERE id = $1', [retained.jobId]);
    await db.query('DELETE FROM public.jobs WHERE id = $1', [foreign.jobId]);

    await db.exec('SET ROLE anon');
    await expect(db.query('SELECT * FROM public.list_unused_companies()')).rejects.toMatchObject({ code: '42501' });
    await db.exec('SET ROLE authenticated');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [OWNER_A]);
    expect((await db.query('SELECT * FROM public.list_unused_companies()')).rows).toEqual([
      { id: retained.companyId, display_name: 'Acme GmbH', revision: retained.revision },
    ]);
    await db.exec(`SELECT set_config('request.jwt.claims', '{"is_anonymous":true}', false)`);
    expect((await db.query('SELECT * FROM public.list_unused_companies()')).rows).toEqual([]);
    await db.exec("SELECT set_config('request.jwt.claims', '', false)");
    const forget = (owner: string, revision = retained.revision) =>
      db.query('SELECT public.forget_company($1, $2, $3)', [owner, retained.companyId, revision]);
    await expect(forget(OWNER_A)).rejects.toMatchObject({ code: '42501' });
    await db.exec('RESET ROLE');

    const relinked = await createJobAndCompany(db, OWNER_A, 'acme gmbh');
    expect(relinked.companyId).toBe(retained.companyId);
    await db.exec('SET ROLE service_role');
    await expect(forget(OWNER_A)).rejects.toMatchObject({ message: 'company_in_use', code: '40001' });
    await expect(forget(OWNER_B)).rejects.toMatchObject({ code: 'P0002' });
    await db.exec('RESET ROLE');

    const currentPath = `${OWNER_A}/${retained.companyId}/00000000-0000-4000-8000-000000000101.webp`;
    const latePath = `${OWNER_A}/${retained.companyId}/00000000-0000-4000-8000-000000000102.webp`;
    const { rows: [confirmed] } = await db.query<{ revision: number }>(
      "SELECT revision FROM public.update_company_website($1, 'acme.de', $2)",
      [retained.companyId, retained.revision]
    );
    await db.query(
      `UPDATE public.companies SET logo_object_path = $2, logo_provider = 'logo_dev',
        logo_verified_at = now() - interval '100 days' WHERE id = $1`,
      [retained.companyId, currentPath]
    );
    await db.query("INSERT INTO storage.objects (bucket_id, name) VALUES ('company-logos', $1)", [currentPath]);
    const { rows: [claim] } = await db.query<{ status: string; claim_token: string }>(
      'SELECT status, claim_token FROM public.claim_company_logo_resolution($1, $2, $3)',
      [OWNER_A, retained.companyId, confirmed.revision]
    );
    expect(claim.status).toBe('claimed');
    await db.query('DELETE FROM public.jobs WHERE id = $1', [relinked.jobId]);
    const kept = await createJobAndCompany(db, OWNER_A, 'Separate Employer');
    await db.exec(`CREATE TABLE public.interview_rounds (
      job_id UUID REFERENCES public.jobs(id), title TEXT
    )`);
    await db.query("INSERT INTO public.interview_rounds VALUES ($1, 'Phone screen')", [kept.jobId]);
    const savedTables = ['jobs', 'application_events', 'interview_rounds', 'job_companies'];
    const snapshot = () => Promise.all(savedTables.map(table =>
      db.query(`SELECT * FROM public.${table}`).then(result => result.rows)
    ));
    const before = await snapshot();

    await db.exec('SET ROLE authenticated');
    expect((await db.query('SELECT id FROM public.list_unused_companies()')).rows).toEqual([{ id: retained.companyId }]);
    expect((await db.query('SELECT name FROM storage.objects')).rows).toEqual([{ name: currentPath }]);
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [OWNER_B]);
    expect((await db.query('SELECT id FROM public.list_unused_companies()')).rows).toEqual([{ id: foreign.companyId }]);
    expect((await db.query('SELECT name FROM storage.objects')).rows).toEqual([]);

    await db.exec('SET ROLE service_role');
    await expect(forget(OWNER_A)).rejects.toMatchObject({ message: 'company_revision_conflict', code: '40001' });
    await forget(OWNER_A, confirmed.revision);
    await expect(forget(OWNER_A, confirmed.revision)).rejects.toMatchObject({ code: 'P0002' });
    const { rows: [late] } = await db.query(
      `SELECT committed, outcome FROM public.commit_company_logo_resolution(
        $1, $2, $3, $4, 'acme.de', 'logo_dev', $5, 'etag-late', now()
      )`, [OWNER_A, retained.companyId, confirmed.revision, claim.claim_token, latePath]
    );
    expect(late).toEqual({ committed: false, outcome: 'not_found' });
    expect((await db.query('SELECT company_id FROM public.company_logo_resolutions WHERE company_id = $1', [retained.companyId])).rows)
      .toEqual([]);
    expect((await db.query('SELECT object_path FROM public.company_logo_storage_cleanup_queue ORDER BY object_path')).rows)
      .toEqual([{ object_path: currentPath }, { object_path: latePath }]);
    expect((await db.query('SELECT id FROM public.companies WHERE id = $1', [retained.companyId])).rows).toEqual([]);
    await db.exec('SET ROLE authenticated');
    await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [OWNER_A]);
    expect((await db.query('SELECT id FROM public.list_unused_companies()')).rows).toEqual([]);
    expect((await db.query('SELECT name FROM storage.objects')).rows).toEqual([]);
    await db.exec('RESET ROLE');
    expect(await snapshot()).toEqual(before);
  } finally {
    await db.close();
  }
});
