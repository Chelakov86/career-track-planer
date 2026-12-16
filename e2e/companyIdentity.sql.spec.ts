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
