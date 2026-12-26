import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fetchHunterLogo, HUNTER_REQUEST_TIMEOUT_MS } from '../api/_utils/companyLogos/hunter';
import { COMPANY_LOGO_CLAIM_TTL_SECONDS } from '../src/lib/companyLogoResolution';
import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { handleResolveCompanyLogo } from '../api/company-logos/resolve';
import {
  createSlidingWindowRateLimiter,
  isSameOriginRequest,
} from '../api/_utils/companyLogos/auth';
import { drainCompanyLogoCleanupQueue } from '../api/_utils/companyLogos/cleanup';
import {
  LogoImageError,
  processCompanyLogoImage,
} from '../api/_utils/companyLogos/image';
import {
  fetchLogoFromLogoDev,
  isAllowedPublicLookupDomain,
  isTrustedLogoDevDownloadUrl,
  LOGO_DEV_REQUEST_TIMEOUT_MS,
} from '../api/_utils/companyLogos/logoDev';

const USER_A = '00000000-0000-4000-8000-0000000000a1';
const COMPANY_ID = '00000000-0000-4000-8000-000000000301';
const CLAIM_TOKEN = '00000000-0000-4000-8000-000000000901';
const VALID_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig';
const SECRET_KEY = 'sk_test_super_secret_logo_dev_key';

function createMockResponse() {
  const headers: Record<string, string> = {};
  let statusCode = 200;
  let body: any = null;
  const res: any = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return res;
    },
    status(code: number) {
      statusCode = code;
      return res;
    },
    json(payload: any) {
      body = payload;
      return res;
    },
    get result() {
      return { statusCode, headers, body };
    },
  };
  return res;
}

function createMockRequest(overrides: Partial<any> = {}): any {
  return {
    method: 'POST',
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      'sec-fetch-site': 'same-origin',
      authorization: `Bearer ${VALID_JWT}`,
      ...(overrides.headers ?? {}),
    },
    body: overrides.body ?? { companyId: COMPANY_ID, expectedRevision: 2 },
    ...overrides,
  };
}

async function makePngBuffer(width = 320, height = 160, withExif = false): Promise<Buffer> {
  let pipeline = sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 22, g: 115, b: 230, alpha: 0.75 },
    },
  }).png();
  if (withExif) {
    pipeline = pipeline.withExif({ IFD0: { ImageDescription: 'SecretCameraTag' } });
  }
  return pipeline.toBuffer();
}

function createFakeSupabase(options: {
  authUserId?: string | null;
  companyRow?: { id: string; revision: number } | null;
  claimRow?: Record<string, any>;
  claimRowsByProvider?: Record<string, Record<string, any>>;
  followup?: () => { allowed: boolean; pause_reason?: string; retry_at?: string };
  canContinue?: () => boolean;
  settlementError?: { message: string };
  commitRow?: Record<string, any>;
  commitError?: { message: string } | null;
  releaseRow?: Record<string, any>;
  uploadError?: { message: string } | null;
  cleanupRows?: Array<{ id: string; bucket_id: string; object_path: string; user_id?: string | null; attempts: number }>;
  removeError?: { message: string } | null;
} = {}) {
  const calls: {
    rpcs: Array<{ fn: string; args: Record<string, any> }>;
    uploads: Array<{ bucket: string; path: string; size: number; contentType?: string }>;
    removes: Array<{ bucket: string; paths: string[] }>;
    cleanupUpdates: Array<{ id: string; values: Record<string, any> }>;
    cleanupDeletes: string[][];
    companyInFilters: Array<{ column: string; values: string[] }>;
  } = {
    rpcs: [],
    uploads: [],
    removes: [],
    cleanupUpdates: [],
    cleanupDeletes: [],
    companyInFilters: [],
  };

  const cleanupRows = options.cleanupRows ? [...options.cleanupRows] : [];

  const supabase: any = {
    auth: {
      async getUser(jwt: string) {
        if (options.authUserId === null || jwt !== VALID_JWT) {
          return { data: { user: null }, error: { message: 'Invalid JWT' } };
        }
        return { data: { user: { id: options.authUserId ?? USER_A } }, error: null };
      },
    },
    async rpc(fn: string, args: Record<string, any>) {
      calls.rpcs.push({ fn, args });
      if (fn === 'reserve_company_logo_followup') {
        return { data: [options.followup?.() ?? { allowed: true }], error: null };
      }
      if (fn === 'can_continue_company_logo_resolution') {
        return { data: options.canContinue?.() ?? true, error: null };
      }
      if (fn === 'finish_company_logo_provider_call') {
        return { data: null, error: options.settlementError ?? null };
      }
      if (fn === 'claim_company_logo_resolution' || fn === 'retry_company_logo_resolution') {
        return {
          data: [
            options.claimRowsByProvider?.[args.p_provider] ?? options.claimRow ?? {
              status: 'claimed',
              outcome: 'pending',
              company_revision: 2,
              claim_token: CLAIM_TOKEN,
              claim_expires_at: '2026-12-20T10:00:30Z',
              retry_at: null,
              website_domain: 'stripe.com',
              logo_object_path: null,
              logo_provider: null,
              logo_etag: null,
              logo_verified_at: null,
              attempt_count: 0,
            },
          ],
          error: null,
        };
      }
      if (fn === 'commit_company_logo_resolution') {
        if (options.commitError) {
          return { data: null, error: options.commitError };
        }
        return {
          data: [
            options.commitRow ?? {
              committed: true,
              outcome: 'ready',
              company_revision: 3,
              logo_object_path: args.p_staged_object_path ?? `${USER_A}/${COMPANY_ID}/existing.webp`,
              logo_provider: 'logo_dev',
              logo_etag: args.p_logo_etag,
              logo_verified_at: args.p_now,
            },
          ],
          error: null,
        };
      }
      if (fn === 'release_company_logo_claim') {
        return {
          data: [
            options.releaseRow ?? {
              outcome: args.p_outcome,
              retry_at: args.p_pause_until ?? '2026-12-20T10:15:00Z',
              attempt_count: 1,
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: `Unexpected RPC ${fn}` } };
    },
    from(table: string) {
      if (table === 'companies') {
        return {
          select() {
            const makeInChain = () => {
              const chain: any = {
                in(column: string, values: string[]) {
                  calls.companyInFilters.push({ column, values });
                  return chain;
                },
                then(resolve: (value: any) => any, reject?: (reason: any) => any) {
                  return Promise.resolve({ data: [], error: null }).then(resolve, reject);
                },
              };
              return chain;
            };
            return {
              eq() {
                return {
                  eq() {
                    return {
                      async maybeSingle() {
                        return { data: options.companyRow === undefined ? { id: COMPANY_ID, revision: 2 } : options.companyRow, error: null };
                      },
                    };
                  },
                };
              },
              in(column: string, values: string[]) {
                calls.companyInFilters.push({ column, values });
                return makeInChain();
              },
            };
          },
        };
      }
      if (table === 'company_logo_storage_cleanup_queue') {
        return {
          select() {
            return {
              lte() {
                return {
                  order() {
                    return {
                      order() {
                        return {
                          async limit() {
                            return { data: cleanupRows, error: null };
                          },
                        };
                      },
                    };
                  },
                };
              },
            };
          },
          delete() {
            return {
              async in(_col: string, ids: string[]) {
                calls.cleanupDeletes.push(ids);
                return { error: null };
              },
            };
          },
          update(values: Record<string, any>) {
            return {
              async eq(_col: string, id: string) {
                calls.cleanupUpdates.push({ id, values });
                return { error: null };
              },
            };
          },
          async upsert() {
            return { error: null };
          },
        };
      }
      throw new Error(`Unexpected table ${table}`);
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, body: Buffer, opts: { contentType?: string }) {
            calls.uploads.push({ bucket, path, size: body.length, contentType: opts?.contentType });
            return { data: options.uploadError ? null : { path }, error: options.uploadError ?? null };
          },
          async remove(paths: string[]) {
            calls.removes.push({ bucket, paths });
            return { data: options.removeError ? null : paths, error: options.removeError ?? null };
          },
        };
      },
    },
  };

  return { supabase, calls };
}

test.describe('Image validation & Logo.dev domain/URL guards (#119)', () => {
  test('validates, strips metadata, preserves transparency and resizes raster images to <=256px static WebP', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const source = await makePngBuffer(600, 300, true);
    expect(source.includes(Buffer.from('SecretCameraTag'))).toBe(true);

    const processed = await processCompanyLogoImage(source);
    expect(processed.contentType).toBe('image/webp');
    expect(processed.width).toBe(256);
    expect(processed.height).toBe(128);
    expect(processed.buffer.includes(Buffer.from('SecretCameraTag'))).toBe(false);

    const meta = await sharp(processed.buffer).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.hasAlpha).toBe(true);
    expect(meta.exif).toBeUndefined();
    expect(meta.pages ?? 1).toBe(1);
  });

  test('rejects SVG, HTML, empty bytes, >4MP dimensions, animated PNG/WebP and corrupted bytes', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');

    await expect(processCompanyLogoImage(Buffer.alloc(0))).rejects.toMatchObject({ code: 'empty_image' });
    await expect(processCompanyLogoImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))).rejects.toMatchObject({
      code: 'unsupported_format',
    });
    await expect(processCompanyLogoImage(Buffer.from('<html><body>not an image</body></html>'))).rejects.toMatchObject({
      code: 'unsupported_format',
    });

    // Animated PNG signature containing acTL before IDAT.
    const fakeApng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.from([0x00, 0x00, 0x00, 0x08]),
      Buffer.from('acTL', 'ascii'),
      Buffer.alloc(12),
    ]);
    await expect(processCompanyLogoImage(fakeApng)).rejects.toMatchObject({ code: 'animated_image_not_allowed' });

    // Animated WebP signature with VP8X animation flag bit (0x02).
    const fakeAnimWebp = Buffer.alloc(24);
    fakeAnimWebp.write('RIFF', 0, 'ascii');
    fakeAnimWebp.writeUInt32LE(16, 4);
    fakeAnimWebp.write('WEBP', 8, 'ascii');
    fakeAnimWebp.write('VP8X', 12, 'ascii');
    fakeAnimWebp.writeUInt32LE(10, 16);
    fakeAnimWebp[20] = 0x02;
    await expect(processCompanyLogoImage(fakeAnimWebp)).rejects.toMatchObject({ code: 'animated_image_not_allowed' });

    // >4 megapixels image (2500 x 2000 = 5,000,000 pixels).
    const hugePng = await sharp({
      create: { width: 2500, height: 2000, channels: 3, background: { r: 10, g: 20, b: 30 } },
    }).png().toBuffer();
    await expect(processCompanyLogoImage(hugePng)).rejects.toBeInstanceOf(LogoImageError);
  });

  test('enforces public domains and trusted HTTPS Logo.dev destinations', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');

    expect(isAllowedPublicLookupDomain('stripe.com')).toBe(true);
    expect(isAllowedPublicLookupDomain('db.de')).toBe(true);
    expect(isAllowedPublicLookupDomain('linkedin.com')).toBe(false);
    expect(isAllowedPublicLookupDomain('jobs.lever.co')).toBe(false);
    expect(isAllowedPublicLookupDomain('localhost')).toBe(false);
    expect(isAllowedPublicLookupDomain('internal.local')).toBe(false);
    expect(isAllowedPublicLookupDomain('127.0.0.1')).toBe(false);

    expect(isTrustedLogoDevDownloadUrl('https://img.logo.dev/assets/sealed_abc', null)).toBe(true);
    expect(isTrustedLogoDevDownloadUrl('http://img.logo.dev/assets/sealed_abc', null)).toBe(false);
    expect(isTrustedLogoDevDownloadUrl('https://evil.example/logo.png', null)).toBe(false);
    expect(isTrustedLogoDevDownloadUrl('https://user:pass@img.logo.dev/assets/sealed', null)).toBe(false);
  });

  test('requires a direct domain match before downloading or reusing cached artwork', async () => {
    for (const resolution of [
      undefined,
      { type: 'domain', method: 'direct', value: 'stripe.com' },
      { type: 'domain', method: 'indirect', value: 'jobs.stripe.com' },
      { type: 'name', method: 'direct', value: 'jobs.stripe.com' },
    ]) {
      for (const hasExistingObject of [true, false]) {
        let calls = 0;
        const result = await fetchLogoFromLogoDev({
          domain: 'jobs.stripe.com', secretKey: SECRET_KEY, existingEtag: 'cached', hasExistingObject,
          fetchImpl: async () => {
            calls++;
            return Response.json({
              metadata: { resolution },
              data: { status: 'ready', etag: 'cached', url: 'https://img.logo.dev/assets/wrong' },
            });
          },
        });
        expect(result).toEqual({ kind: 'transient_error', errorCode: 'provider_domain_mismatch', providerCallBilled: true });
        expect(calls).toBe(1);
      }
    }
  });

  test('Logo.dev client rejects untrusted redirects, strips Authorization on download and enforces request deadlines', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');

    // Untrusted redirect on temporary asset download
    const untrustedRedirectFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.logo.dev/v2/brands/logo')) {
        return new Response(
          JSON.stringify({
            metadata: { resolution: { type: 'domain', method: 'direct', value: 'stripe.com' } },
            data: { status: 'ready', url: 'https://img.logo.dev/assets/tok', etag: 'e1' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(null, {
        status: 302,
        headers: { Location: 'https://evil.example/redirected.png' },
      });
    };

    const redirectResult = await fetchLogoFromLogoDev({
      domain: 'stripe.com',
      secretKey: SECRET_KEY,
      fetchImpl: untrustedRedirectFetch,
    });
    expect(redirectResult).toEqual({
      kind: 'transient_error',
      errorCode: 'untrusted_redirect',
      providerCallBilled: true,
    });

    // Timeout enforcement
    const slowFetch: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          const err = new Error('Aborted');
          err.name = 'AbortError';
          reject(err);
        });
      });

    const timeoutResult = await fetchLogoFromLogoDev({
      domain: 'stripe.com',
      secretKey: SECRET_KEY,
      timeoutMs: 40,
      fetchImpl: slowFetch,
    });
    expect(timeoutResult).toEqual({ kind: 'transient_error', errorCode: 'provider_timeout' });

    // Body-read stall timeout enforcement (headers resolve immediately, stream stalls)
    const stalledBodyFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.startsWith('https://api.logo.dev/v2/brands/logo')) {
        return new Response(
          JSON.stringify({
            metadata: { resolution: { type: 'domain', method: 'direct', value: 'stripe.com' } },
            data: { status: 'ready', url: 'https://img.logo.dev/assets/slow-body', etag: 'e-slow' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      const stalledStream = new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
        },
        pull() {
          return new Promise(() => {});
        },
      });
      return new Response(stalledStream, {
        status: 200,
        headers: { 'Content-Type': 'image/png' },
      });
    };

    const bodyTimeoutResult = await fetchLogoFromLogoDev({
      domain: 'stripe.com',
      secretKey: SECRET_KEY,
      timeoutMs: 50,
      fetchImpl: stalledBodyFetch,
    });
    expect(bodyTimeoutResult).toEqual({
      kind: 'transient_error',
      errorCode: 'provider_timeout',
      providerCallBilled: true,
    });
  });
});

test.describe('POST /api/company-logos/resolve contract (#119)', () => {
  test('enforces POST, same-origin, Supabase JWT (rejecting Integration Tokens), no-store, validation and rate limits', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const { supabase } = createFakeSupabase();
    const env = { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY };

    // GET -> 405 + no-store
    const res405 = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest({ method: 'GET' }), res405, { supabase, env });
    expect(res405.result.statusCode).toBe(405);
    expect(res405.result.headers['cache-control']).toContain('no-store');

    // Cross-origin -> 403
    expect(isSameOriginRequest(createMockRequest({ headers: { host: 'app.example', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }))).toBe(false);
    const res403 = createMockResponse();
    await handleResolveCompanyLogo(
      createMockRequest({ headers: { host: 'localhost:3000', origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }),
      res403,
      { supabase, env }
    );
    expect(res403.result.statusCode).toBe(403);
    expect(res403.result.headers['cache-control']).toContain('no-store');

    // Integration Token -> explicitly rejected with 401
    const resIntegration = createMockResponse();
    await handleResolveCompanyLogo(
      createMockRequest({ headers: { host: 'localhost:3000', origin: 'http://localhost:3000', authorization: `Bearer ct_live_${'a'.repeat(43)}` } }),
      resIntegration,
      { supabase, env }
    );
    expect(resIntegration.result.statusCode).toBe(401);
    expect(resIntegration.result.body.code).toBe('integration_token_not_allowed');

    // Malformed body -> 400 (including > 32-bit int expectedRevision)
    const res400 = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest({ body: { companyId: 'not-a-uuid', expectedRevision: 0 } }), res400, { supabase, env });
    expect(res400.result.statusCode).toBe(400);

    const res400Overflow = createMockResponse();
    await handleResolveCompanyLogo(
      createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 2_147_483_648 } }),
      res400Overflow,
      { supabase, env }
    );
    expect(res400Overflow.result.statusCode).toBe(400);

    // Rate limit -> 429 + Retry-After
    const tightLimiter = createSlidingWindowRateLimiter(1, 60_000);
    const envOff = { COMPANY_LOGOS_LOOKUP_ENABLED: 'false' };
    const r1 = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest(), r1, { supabase, env: envOff, rateLimiter: tightLimiter });
    expect(r1.result.statusCode).toBe(200);
    expect(r1.result.body).toEqual({ outcome: 'disabled', revision: 2 });

    const r2 = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest(), r2, { supabase, env: envOff, rateLimiter: tightLimiter });
    expect(r2.result.statusCode).toBe(429);
    expect(r2.result.headers['retry-after']).toBeTruthy();
    expect(r2.result.body.retryAt).toBeTruthy();
  });

  test('defaults disabled when switch is off or credentials are missing, while still enforcing 404/409', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    let fetchCalled = false;
    const guardFetch: typeof fetch = async () => {
      fetchCalled = true;
      throw new Error('Should not call outbound fetch');
    };

    // Missing credentials with switch on -> disabled, no outbound fetch
    const { supabase: sbOk } = createFakeSupabase({ companyRow: { id: COMPANY_ID, revision: 2 } });
    const resDisabled = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest(), resDisabled, {
      supabase: sbOk,
      env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: '' },
      fetchImpl: guardFetch,
    });
    expect(resDisabled.result.statusCode).toBe(200);
    expect(resDisabled.result.body).toEqual({ outcome: 'disabled', revision: 2 });
    expect(fetchCalled).toBe(false);

    // Foreign company -> 404 even when switch is off
    const { supabase: sbForeign } = createFakeSupabase({ companyRow: null });
    const res404 = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest(), res404, {
      supabase: sbForeign,
      env: {},
      fetchImpl: guardFetch,
    });
    expect(res404.result.statusCode).toBe(404);

    // Stale revision -> 409 even when switch is off
    const { supabase: sbStale } = createFakeSupabase({ companyRow: { id: COMPANY_ID, revision: 5 } });
    const res409 = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest(), res409, {
      supabase: sbStale,
      env: {},
      fetchImpl: guardFetch,
    });
    expect(res409.result.statusCode).toBe(409);
  });

  test('resolves Logo.dev image end-to-end, strips secret from download, discards temporary URL and logs no sensitive values', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const pngBytes = await makePngBuffer(512, 512, true);
    const seenRequests: Array<{ url: string; auth: string | null }> = [];
    const tempDownloadUrl = 'https://img.logo.dev/assets/sealed_ephemeral_token_12345';

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenRequests.push({ url, auth: headers.get('authorization') });

      if (url === 'https://api.logo.dev/v2/brands/logo?domain=stripe.com') {
        return new Response(
          JSON.stringify({
            metadata: { resolution: { type: 'domain', method: 'direct', value: 'stripe.com' } },
            data: { status: 'ready', url: tempDownloadUrl, etag: 'etag-abc' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (url === tempDownloadUrl) {
        return new Response(new Uint8Array(pngBytes), {
          status: 200,
          headers: { 'Content-Type': 'image/png' },
        });
      }
      throw new Error(`Unexpected URL ${url}`);
    };

    const loggedLines: string[] = [];
    const origError = console.error;
    const origLog = console.log;
    console.error = (...args: any[]) => loggedLines.push(args.map(String).join(' '));
    console.log = (...args: any[]) => loggedLines.push(args.map(String).join(' '));

    try {
      const { supabase, calls } = createFakeSupabase();
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
        fetchImpl: mockFetch,
        uuid: () => '11111111-2222-4333-8444-555555555555',
        now: () => new Date('2026-12-20T10:00:00Z'),
      });

      expect(res.result.statusCode).toBe(200);
      expect(res.result.headers['cache-control']).toContain('no-store');
      expect(res.result.body).toEqual({
        outcome: 'ready',
        revision: 3,
        logoObjectPath: `${USER_A}/${COMPANY_ID}/11111111-2222-4333-8444-555555555555.webp`,
        logoProvider: 'logo_dev',
        logoVerifiedAt: '2026-12-20T10:00:00.000Z',
      });

      // Secret sent ONLY to api.logo.dev, never to img.logo.dev download URL.
      expect(seenRequests).toEqual([
        { url: 'https://api.logo.dev/v2/brands/logo?domain=stripe.com', auth: `Bearer ${SECRET_KEY}` },
        { url: tempDownloadUrl, auth: null },
      ]);

      // Uploaded static WebP under versioned owner/company path.
      expect(calls.uploads).toHaveLength(1);
      expect(calls.uploads[0].bucket).toBe('company-logos');
      expect(calls.uploads[0].contentType).toBe('image/webp');
      expect(calls.uploads[0].path).toBe(`${USER_A}/${COMPANY_ID}/11111111-2222-4333-8444-555555555555.webp`);

      // Temporary download URL never appears in response or logs.
      const serialized = JSON.stringify(res.result.body) + loggedLines.join('\n');
      expect(serialized).not.toContain(tempDownloadUrl);
      expect(serialized).not.toContain(SECRET_KEY);
      expect(serialized).not.toContain(VALID_JWT);
    } finally {
      console.error = origError;
      console.log = origLog;
    }
  });

  test('handles 404 miss, 202 indexing, 429 rate limit, 402 exhausted credits and unchanged ETag reuse', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const env = { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY };

    // 404 -> missing
    {
      const { supabase, calls } = createFakeSupabase();
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env,
        fetchImpl: async () => new Response(null, { status: 404 }),
      });
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('missing');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_outcome).toBe('missing');
      expect(rel?.args.p_count_provider_call).toBe(true);
    }

    // 202 indexing -> deferred with Retry-After
    {
      const { supabase, calls } = createFakeSupabase();
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env,
        fetchImpl: async () => new Response(JSON.stringify({ data: { status: 'indexing' } }), { status: 202, headers: { 'Retry-After': '45' } }),
      });
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('deferred');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_error_code).toBe('provider_indexing');
      expect(rel?.args.p_retry_after_seconds).toBe(45);
    }

    // 402 credits exhausted -> pauses provider until next month, no paid overage
    {
      const { supabase, calls } = createFakeSupabase();
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env,
        now: () => new Date('2026-12-20T10:00:00Z'),
        fetchImpl: async () => new Response(null, { status: 402 }),
      });
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('deferred');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_pause_provider_reason).toBe('credits_exhausted');
      expect(rel?.args.p_pause_until).toBe('2027-01-01T00:00:00.000Z');
    }

    // 429 rate limited -> pauses provider honoring Retry-After
    {
      const { supabase, calls } = createFakeSupabase();
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env,
        now: () => new Date('2026-12-20T10:00:00Z'),
        fetchImpl: async () => new Response(null, { status: 429, headers: { 'Retry-After': '120' } }),
      });
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('deferred');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_pause_provider_reason).toBe('rate_limited');
      expect(rel?.args.p_pause_until).toBe('2026-12-20T10:02:00.000Z');
    }

    // Unchanged ETag -> commits without downloading or re-uploading Storage object
    {
      const existingPath = `${USER_A}/${COMPANY_ID}/existing.webp`;
      const { supabase, calls } = createFakeSupabase({
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 2,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: 'stripe.com',
          logo_object_path: existingPath,
          logo_provider: 'logo_dev',
          logo_etag: 'etag-same',
          logo_verified_at: '2026-08-01T00:00:00Z',
          attempt_count: 0,
        },
      });
      let downloadAttempted = false;
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env,
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes('/v2/brands/logo')) {
            return new Response(
              JSON.stringify({
                metadata: { resolution: { type: 'domain', method: 'direct', value: 'stripe.com' } },
                data: { status: 'ready', url: 'https://img.logo.dev/assets/x', etag: 'etag-same' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          downloadAttempted = true;
          throw new Error('Should not re-download unchanged asset');
        },
      });
      expect(downloadAttempted).toBe(false);
      expect(calls.uploads).toHaveLength(0);
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('ready');
      expect(res.result.body.logoObjectPath).toBe(existingPath);
    }
  });

  test('counts billed provider calls on post-API download/commit failures and ignores test fixture origin in production', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const pngBytes = await makePngBuffer(128, 128);

    // 1. Download HTTP 500 after API 200 -> counts billed call.
    {
      const { supabase, calls } = createFakeSupabase();
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes('/v2/brands/logo')) {
            return new Response(
              JSON.stringify({
                metadata: { resolution: { type: 'domain', method: 'direct', value: 'stripe.com' } },
                data: { status: 'ready', url: 'https://img.logo.dev/assets/dl-fail', etag: 'e1' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(null, { status: 502 });
        },
      });
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('deferred');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_error_code).toBe('download_http_error');
      expect(rel?.args.p_count_provider_call).toBe(true);
    }

    // 2. DB commit RPC failure after API 200 + upload -> counts billed call and queues staged object cleanup.
    {
      const { supabase, calls } = createFakeSupabase({ commitError: { message: 'DB unavailable' } });
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
        fetchImpl: async (input) => {
          const url = String(input);
          if (url.includes('/v2/brands/logo')) {
            return new Response(
              JSON.stringify({
                metadata: { resolution: { type: 'domain', method: 'direct', value: 'stripe.com' } },
                data: { status: 'ready', url: 'https://img.logo.dev/assets/ok', etag: 'e1' },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(new Uint8Array(pngBytes), { status: 200, headers: { 'Content-Type': 'image/png' } });
        },
      });
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('deferred');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_error_code).toBe('commit_failed');
      expect(rel?.args.p_count_provider_call).toBe(true);
      expect(rel?.args.p_staged_object_path).toBeTruthy();
    }

    // 3. Production ignores COMPANY_LOGOS_TEST_FIXTURE_ORIGIN and still calls https://api.logo.dev.
    {
      const seenUrls: string[] = [];
      const { supabase } = createFakeSupabase();
      const res = createMockResponse();
      await handleResolveCompanyLogo(createMockRequest(), res, {
        supabase,
        env: {
          VERCEL_ENV: 'production',
          COMPANY_LOGOS_LOOKUP_ENABLED: 'true',
          LOGO_DEV_SECRET_KEY: SECRET_KEY,
          COMPANY_LOGOS_TEST_FIXTURE_ORIGIN: 'http://127.0.0.1:4123',
        },
        fetchImpl: async (input) => {
          seenUrls.push(String(input));
          return new Response(null, { status: 404 });
        },
      });
      expect(res.result.statusCode).toBe(200);
      expect(seenUrls).toEqual(['https://api.logo.dev/v2/brands/logo?domain=stripe.com']);
    }
  });

  test('Storage orphan cleanup deletes unreferenced paths, scopes check by user_id, and retries on Storage API failure', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const orphanRow = {
      id: '00000000-0000-4000-8000-000000000701',
      bucket_id: 'company-logos',
      object_path: `${USER_A}/${COMPANY_ID}/orphan.webp`,
      user_id: USER_A,
      attempts: 0,
    };

    // Success path
    {
      const { supabase, calls } = createFakeSupabase({ cleanupRows: [orphanRow] });
      const result = await drainCompanyLogoCleanupQueue(supabase, new Date('2026-12-20T10:00:00Z'));
      expect(result).toEqual({ deletedCount: 1, retriedCount: 0 });
      expect(calls.companyInFilters).toEqual([
        { column: 'user_id', values: [USER_A] },
        { column: 'logo_object_path', values: [orphanRow.object_path] },
      ]);
      expect(calls.removes).toEqual([{ bucket: 'company-logos', paths: [orphanRow.object_path] }]);
      expect(calls.cleanupDeletes).toEqual([[orphanRow.id]]);
    }

    // Failure path -> schedules retry backoff instead of dropping the queue item
    {
      const { supabase, calls } = createFakeSupabase({
        cleanupRows: [orphanRow],
        removeError: { message: 'Temporary storage outage' },
      });
      const result = await drainCompanyLogoCleanupQueue(supabase, new Date('2026-12-20T10:00:00Z'));
      expect(result).toEqual({ deletedCount: 0, retriedCount: 1 });
      expect(calls.cleanupDeletes).toHaveLength(0);
      expect(calls.cleanupUpdates).toHaveLength(1);
      expect(calls.cleanupUpdates[0].values.attempts).toBe(1);
      expect(calls.cleanupUpdates[0].values.next_attempt_at).toBe('2026-12-20T10:05:00.000Z');
    }
  });
});

test('#121: fallback uses only the validated domain, independent budgets and verified raster artwork', async () => {
  const logo = await makePngBuffer();
  const placeholder = await makePngBuffer(32, 32);
  const env = {
    COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY,
    COMPANY_LOGOS_HUNTER_ENABLED: 'true', COMPANY_LOGOS_HUNTER_MONTHLY_CALL_LIMIT: '42',
    COMPANY_LOGOS_HUNTER_PLACEHOLDER_SHA256: createHash('sha256').update(placeholder).digest('hex'),
  };
  const run = async (status: number, image: Buffer, overrides = {}, domain: string | null = 'stripe.com') => {
    const { supabase, calls } = createFakeSupabase({ claimRow: {
      status: 'claimed', claim_token: CLAIM_TOKEN, company_revision: 2,
      website_domain: domain, display_name: 'Stripe', logo_provider: 'logo_dev',
      logo_object_path: 'old.webp', logo_etag: 'old',
    } });
    const res = createMockResponse();
    const urls: string[] = [];
    await handleResolveCompanyLogo(createMockRequest({ body: {
      companyId: COMPANY_ID, expectedRevision: 2, intent: 'refresh',
    } }), res, {
      supabase, env: { ...env, ...overrides }, rateLimiter: createSlidingWindowRateLimiter(),
      now: () => new Date('2026-01-01T00:00:00Z'),
      fetchImpl: async (url, init) => {
        urls.push(String(url));
        if (String(url).startsWith('https://api.logo.dev/')) return new Response(null, { status });
        expect(new Headers(init?.headers).get('Authorization')).toBeNull();
        expect(new Headers(init?.headers).get('If-None-Match')).toBeNull();
        return new Response(new Uint8Array(image), { headers: { etag: 'hunter-tag' } });
      },
    });
    expect(calls.rpcs[0].fn).toBe('retry_company_logo_resolution');
    return { calls, urls, outcome: res.result.body.outcome };
  };
  for (const status of [404, 402, 429, 500, 200]) {
    const { calls, urls, outcome } = await run(status, logo);
    expect(urls).toEqual(['https://api.logo.dev/v2/brands/logo?domain=stripe.com', 'https://logos.hunter.io/stripe.com']);
    expect(outcome).toBe('ready');
    expect(calls.rpcs.find(c => c.fn === 'reserve_company_logo_followup')?.args)
      .toMatchObject({ p_user_id: USER_A, p_claim_token: CLAIM_TOKEN, p_monthly_call_limit: 42 });
    expect(calls.rpcs.find(c => c.fn === 'commit_company_logo_resolution')?.args)
      .toMatchObject({ p_provider: 'hunter', p_logo_etag: 'hunter-tag' });
    if (status === 402 || status === 429) {
      expect(calls.rpcs.find(c => c.fn === 'finish_company_logo_provider_call')?.args)
        .toMatchObject({ p_provider: 'logo_dev', p_pause_provider_reason: status === 402 ? 'credits_exhausted' : 'rate_limited' });
    }
  }
  for (const bytes of [placeholder, Buffer.alloc(0), Buffer.from('broken')]) {
    const { calls, outcome } = await run(404, bytes);
    expect(outcome).not.toBe('ready');
    expect(calls.uploads).toHaveLength(0);
  }
  expect((await run(404, logo, { COMPANY_LOGOS_HUNTER_PLACEHOLDER_SHA256: '' })).urls).toHaveLength(1);
  expect((await run(404, logo, { COMPANY_LOGOS_LOGO_DEV_ENABLED: 'false' })).urls).toEqual(['https://logos.hunter.io/stripe.com']);
  expect((await run(404, logo, {}, null)).urls).toHaveLength(1);
  expect((await run(404, logo, {}, 'localhost')).urls).toEqual([]);
  expect((await run(202, logo)).urls).toHaveLength(1);
});

test('#121: Hunter conditional requests, timeout and long provider delays', async () => {
  const request = (fetchImpl: typeof fetch) => fetchHunterLogo({
    domain: 'stripe.com', existingEtag: '"cached"', placeholders: ['a'.repeat(64)],
    nowMs: Date.parse('2026-01-01T00:00:00Z'), fixtureOrigin: null, timeoutMs: 50, fetchImpl,
  });
  const result = await request(async (_, init) => {
    expect(new Headers(init?.headers).get('if-none-match')).toBe('"cached"');
    expect(init?.redirect).toBe('error');
    return new Response(null, { status: 304 });
  });
  expect(result).toEqual({ kind: 'unchanged', etag: '"cached"' });
  expect(await request(async () => new Response(null, {
    status: 429, headers: { 'Retry-After': 'Sun, 01 Feb 2026 00:00:00 GMT' },
  }))).toEqual({ kind: 'rate_limited', retryAfterSeconds: 31 * 86400 });
  expect((await request(() => new Promise<Response>(() => {}))).kind).toBe('transient_error');
});

test.describe('#121 review regressions', () => {
  const env = {
    COMPANY_LOGOS_LOOKUP_ENABLED: 'true',
    LOGO_DEV_SECRET_KEY: SECRET_KEY,
    COMPANY_LOGOS_HUNTER_ENABLED: 'true',
    COMPANY_LOGOS_HUNTER_PLACEHOLDER_SHA256: 'a'.repeat(64),
  };
  const time = '2026-01-01T00:00:00Z';
  const hintClaim = {
    status: 'claimed', claim_token: CLAIM_TOKEN, company_revision: 2,
    website_domain: null, display_name: 'Spotify',
    listing_links: ['https://lifeatspotify.com/jobs/123'],
  };
  const artworkMetadata = () => Response.json({
    metadata: { resolution: { type: 'domain', method: 'direct', value: 'stripe.com' } },
    data: { status: 'ready', url: 'https://img.logo.dev/assets/artwork' },
  });

  async function resolve(options: Parameters<typeof createFakeSupabase>[0], fetchImpl: typeof fetch) {
    const { supabase, calls } = createFakeSupabase(options);
    const res = createMockResponse();
    const urls: string[] = [];
    await handleResolveCompanyLogo(createMockRequest(), res, {
      supabase, env, now: () => new Date(time),
      rateLimiter: createSlidingWindowRateLimiter(),
      fetchImpl: async (url, init) => {
        urls.push(String(url));
        return fetchImpl(url, init);
      },
    });
    const released = calls.rpcs.find(c => c.fn === 'release_company_logo_claim')?.args;
    return { calls, urls, released, outcome: res.result.body.outcome };
  }

  test.beforeEach(({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Resolver fixtures run once');
  });

  test('uses validated listing hints when the primary budget is exhausted', async () => {
    const image = await makePngBuffer();
    const { urls, outcome } = await resolve({
      claimRowsByProvider: {
        logo_dev: { status: 'done', outcome: 'deferred', retry_at: '2026-02-01T00:00:00Z' },
        hunter: hintClaim,
      },
    }, async () => new Response(new Uint8Array(image)));
    expect(urls).toEqual(['https://logos.hunter.io/lifeatspotify.com']);
    expect(outcome).toBe('ready');
  });

  test('retains the primary Retry-After when Hunter has no quota', async () => {
    const { urls, released, outcome } = await resolve({
      followup: () => ({ allowed: false, pause_reason: 'rate_limited', retry_at: '2026-01-01T00:10:00Z' }),
    }, async () => new Response(null, { status: 503, headers: { 'Retry-After': '86400' } }));
    expect(urls).toHaveLength(1);
    expect(outcome).toBe('deferred');
    expect(released?.p_retry_after_seconds).toBe(86400);
  });

  test('retains the original charge if settlement fails on a billed asset 429', async () => {
    const { urls, released, calls } = await resolve({
      settlementError: { message: 'settlement unavailable' },
    }, async url => String(url).includes('img.logo.dev')
      ? new Response(null, { status: 429, headers: { 'Retry-After': '3600' } })
      : artworkMetadata());
    expect(urls).toHaveLength(2);
    expect(calls.rpcs.filter(c => c.fn === 'finish_company_logo_provider_call')).toHaveLength(1);
    expect(released).toMatchObject({ p_count_provider_call: true, p_retry_after_seconds: 3600 });
  });

  test('rechecks privacy before downloading asset bytes', async () => {
    let enabled = true;
    const { urls, released, outcome } = await resolve({ canContinue: () => enabled }, async () => {
      enabled = false;
      return artworkMetadata();
    });
    expect(urls).toHaveLength(1);
    expect(outcome).toBe('disabled');
    expect(released?.p_count_provider_call).toBe(true);
  });

  test('opt-out after claiming blocks the first provider call and releases the reservation', async () => {
    const { urls, released, outcome } = await resolve({ canContinue: () => false }, async () => artworkMetadata());
    expect(urls).toEqual([]);
    expect(outcome).toBe('disabled');
    expect(released?.p_count_provider_call).toBe(false);
  });

  test('rechecks privacy before artwork after a successful name search', async () => {
    let enabled = true;
    const { urls, outcome } = await resolve({
      claimRow: { ...hintClaim, listing_links: [] },
      followup: () => enabled ? { allowed: true } : { allowed: false, pause_reason: 'disabled' },
    }, async () => {
      enabled = false;
      return Response.json({ data: [{ name: 'Spotify', domain: 'spotify.com' }] });
    });
    expect(urls).toEqual(['https://api.logo.dev/v2/search?q=Spotify&limit=5&method=match']);
    expect(outcome).toBe('disabled');
  });

  test('rechecks privacy before sending a name after Hunter misses a listing domain', async () => {
    let enabled = true;
    const { urls, outcome } = await resolve({
      claimRow: hintClaim,
      followup: () => enabled ? { allowed: true } : { allowed: false, pause_reason: 'disabled' },
    }, async url => {
      if (String(url).startsWith('https://logos.hunter.io')) enabled = false;
      return new Response(null, { status: 404 });
    });
    expect(urls).toEqual([
      'https://api.logo.dev/v2/brands/logo?domain=lifeatspotify.com',
      'https://logos.hunter.io/lifeatspotify.com',
    ]);
    expect(outcome).toBe('disabled');
  });

  test('allows both Hunter fallbacks during listing hint correction with time for settlement', async () => {
    const { calls, urls, released, outcome } = await resolve({ claimRow: hintClaim }, async url => {
      const request = new URL(String(url));
      const domain = request.searchParams.get('domain');
      if (domain) {
        return Response.json({
          metadata: { resolution: { type: 'domain', method: 'direct', value: domain } },
          data: { status: 'ready', url: `https://img.logo.dev/assets/${domain}` },
        });
      }
      if (request.pathname === '/v2/search') {
        return Response.json({ data: [{ name: 'Spotify', domain: 'spotify.com' }] });
      }
      return new Response(null, { status: 404 });
    });
    expect(urls).toEqual([
      'https://api.logo.dev/v2/brands/logo?domain=lifeatspotify.com',
      'https://img.logo.dev/assets/lifeatspotify.com',
      'https://logos.hunter.io/lifeatspotify.com',
      'https://api.logo.dev/v2/search?q=Spotify&limit=5&method=match',
      'https://api.logo.dev/v2/brands/logo?domain=spotify.com',
      'https://img.logo.dev/assets/spotify.com',
      'https://logos.hunter.io/spotify.com',
    ]);
    expect(outcome).toBe('missing');
    expect(released?.p_count_provider_call).toBe(true);

    const providerMs = urls.reduce((total, url) => total + (
      new URL(url).hostname === 'logos.hunter.io' ? HUNTER_REQUEST_TIMEOUT_MS : LOGO_DEV_REQUEST_TIMEOUT_MS
    ), 0);
    const { functions } = JSON.parse(readFileSync('vercel.json', 'utf8'));
    const functionSeconds = functions['api/company-logos/resolve.ts'].maxDuration;
    expect(functionSeconds * 1000 - providerMs).toBeGreaterThanOrEqual(30_000);
    expect(COMPANY_LOGO_CLAIM_TTL_SECONDS).toBeGreaterThan(functionSeconds);
    const claim = calls.rpcs.find(({ fn }) => fn === 'claim_company_logo_resolution');
    expect(claim?.args.p_claim_ttl_seconds).toBe(COMPANY_LOGO_CLAIM_TTL_SECONDS);
  });
});
