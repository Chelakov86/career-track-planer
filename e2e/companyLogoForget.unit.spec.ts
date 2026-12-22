import { createClient } from '@supabase/supabase-js';
import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { handleCompanyLogoCleanup } from '../api/company-logos/cleanup';
import { handleForgetCompany } from '../api/company-logos/forget';

const ownerId = '00000000-0000-4000-8000-000000000001';
const companyId = '00000000-0000-4000-8000-000000000002';
const objectPath = `${ownerId}/${companyId}/saved.webp`;

test('forget authenticates the owner, maps conflicts and the scheduled endpoint retries Storage cleanup', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'API checks run once');
  let anonymous = false;
  let rpcError: { code: string; message: string } | null = null;
  let rpcArgs: unknown;
  let attempts = 0;
  let nextAttempt = '';
  let queued = false;
  let storageCalls = 0;
  let queueReads = 0;
  let dbFailure: 'queue-read' | 'reference-read' | 'queue-delete' | null = null;
  const supabase = createClient('https://db.example.test', 'service-role-test', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname === '/auth/v1/user') {
          return Response.json({ id: ownerId, is_anonymous: anonymous });
        }
        if (url.pathname === '/rest/v1/rpc/forget_company') {
          rpcArgs = JSON.parse(String(init?.body));
          if (rpcError) return Response.json(rpcError, { status: 400 });
          queued = true;
          return new Response(null, { status: 204 });
        }
        if (url.pathname === '/rest/v1/company_logo_storage_cleanup_queue') {
          if (init?.method === 'PATCH') {
            const update = JSON.parse(String(init.body));
            attempts = update.attempts;
            nextAttempt = update.next_attempt_at;
            return new Response(null, { status: 204 });
          }
          if (init?.method === 'DELETE') {
            if (dbFailure === 'queue-delete') return Response.json({ message: 'Unavailable' }, { status: 503 });
            queued = false;
            return new Response(null, { status: 204 });
          }
          queueReads += 1;
          if (dbFailure === 'queue-read') return Response.json({ message: 'Unavailable' }, { status: 503 });
          const dueAt = url.searchParams.get('next_attempt_at')!.slice(4);
          return Response.json(queued && dueAt >= nextAttempt
            ? [{ id: 'queue-id', bucket_id: 'company-logos', object_path: objectPath, user_id: ownerId, attempts }]
            : []);
        }
        if (url.pathname === '/rest/v1/companies') {
          expect(url.searchParams.get('user_id')).toContain(ownerId);
          if (dbFailure === 'reference-read') return Response.json({ message: 'Unavailable' }, { status: 503 });
          return Response.json([]);
        }
        if (url.pathname === '/storage/v1/object/company-logos') {
          expect(init?.method).toBe('DELETE');
          expect(JSON.parse(String(init?.body))).toEqual({ prefixes: [objectPath] });
          storageCalls += 1;
          return storageCalls === 1
            ? Response.json({ message: 'Unavailable' }, { status: 503 })
            : Response.json([{ name: objectPath }]);
        }
        throw new Error(`Unexpected call to ${url.pathname}`);
      },
    },
  });

  async function send({ authorization = 'Bearer session.jwt.test', origin = 'http://localhost:3000',
    revision = 1 as unknown, method = 'POST' } = {}) {
    const request = {
      method,
      headers: { authorization, origin, host: 'localhost:3000' },
      body: { companyId, expectedRevision: revision, userId: 'ignored' },
    } as VercelRequest;
    const result = { status: 0, code: undefined as string | undefined };
    const response = {
      setHeader() {},
      status(status: number) { result.status = status; return this; },
      json(body: { code: string }) { result.code = body.code; return this; },
      end() { return this; },
    };
    await handleForgetCompany(request, response as unknown as VercelResponse, supabase);
    return result;
  }

  expect(await send({ method: 'GET' })).toMatchObject({ status: 405 });
  expect(await send({ origin: 'https://other.example.test' })).toMatchObject({ status: 403 });
  expect(await send({ authorization: '' })).toMatchObject({ status: 401 });
  expect(await send({ authorization: 'Bearer ct_live_test' })).toMatchObject({ status: 401, code: 'integration_token_not_allowed' });
  anonymous = true;
  expect(await send()).toMatchObject({ status: 401 });
  anonymous = false;
  expect(await send({ revision: 0 })).toMatchObject({ status: 400 });
  expect(rpcArgs).toBeUndefined();

  rpcError = { code: 'P0002', message: 'company_not_found' };
  expect(await send()).toMatchObject({ status: 404, code: 'company_not_found' });
  expect(rpcArgs).toEqual({ p_user_id: ownerId, p_company_id: companyId, p_expected_revision: 1 });
  rpcError = { code: '40001', message: 'company_revision_conflict' };
  expect(await send()).toMatchObject({ status: 409, code: 'company_revision_conflict' });
  rpcError = { code: '40001', message: 'company_in_use' };
  expect(await send()).toMatchObject({ status: 409, code: 'company_in_use' });
  expect(storageCalls).toBe(0);

  rpcError = null;
  expect(await send()).toMatchObject({ status: 204 });
  expect(storageCalls).toBe(1);
  expect(queued).toBe(true);
  expect(attempts).toBe(1);
  expect(new Date(nextAttempt).getTime()).toBeGreaterThan(Date.now());
  expect(JSON.parse(readFileSync('vercel.json', 'utf8')).crons).toContainEqual({
    path: '/api/company-logos/cleanup', schedule: '0 3 * * *',
  });
  async function runScheduledCleanup({
    authorization = 'Bearer test-cron-secret',
    secret = 'test-cron-secret',
    method = 'GET',
    now = new Date(),
  } = {}) {
    const request = { method, headers: { authorization } } as VercelRequest;
    const result = { status: 0, body: undefined as unknown };
    const response = {
      setHeader() {},
      status(status: number) { result.status = status; return this; },
      json(body: unknown) { result.body = body; return this; },
    };
    await handleCompanyLogoCleanup(request, response as unknown as VercelResponse, {
      env: { CRON_SECRET: secret, COMPANY_LOGOS_LOOKUP_ENABLED: 'false' },
      supabase,
      now: () => now,
    });
    return result;
  }
  const readsAfterForget = queueReads;
  expect(await runScheduledCleanup({ method: 'POST' })).toMatchObject({ status: 405 });
  expect(await runScheduledCleanup({ authorization: '' })).toMatchObject({ status: 401 });
  expect(await runScheduledCleanup({ authorization: 'Bearer session.jwt.test' })).toMatchObject({ status: 401 });
  expect(await runScheduledCleanup({ secret: '', authorization: 'Bearer undefined' })).toMatchObject({ status: 401 });
  expect(queueReads).toBe(readsAfterForget);
  expect(await runScheduledCleanup()).toEqual({ status: 200, body: { deletedCount: 0, retriedCount: 0 } });
  for (const step of ['queue-read', 'reference-read'] as const) {
    dbFailure = step;
    expect(await runScheduledCleanup({ now: new Date(nextAttempt) })).toMatchObject({ status: 500 });
    expect(queued).toBe(true);
    expect(storageCalls).toBe(1);
  }
  dbFailure = 'queue-delete';
  expect(await runScheduledCleanup({ now: new Date(nextAttempt) })).toMatchObject({ status: 500 });
  expect(queued).toBe(true);
  expect(storageCalls).toBe(2);
  dbFailure = null;
  expect(await runScheduledCleanup({ now: new Date(nextAttempt) })).toEqual({
    status: 200, body: { deletedCount: 1, retriedCount: 0 },
  });
  expect(storageCalls).toBe(3);
  expect(queued).toBe(false);
});
