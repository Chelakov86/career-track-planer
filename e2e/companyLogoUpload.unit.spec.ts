import { test, expect } from '@playwright/test';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { handleSaveCompanyLogo } from '../api/company-logos/save';
import { createSlidingWindowRateLimiter } from '../api/_utils/companyLogos/auth';
import { MAX_LOGO_INPUT_BYTES } from '../api/_utils/companyLogos/image';

const USER_A = '00000000-0000-4000-8000-0000000000a1';
const COMPANY_ID = '00000000-0000-4000-8000-000000000301';
const JOB_ID = '00000000-0000-4000-8000-000000000101';
const VALID_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig';
const OBJECT_UUID = '00000000-0000-4000-8000-000000000777';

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

async function buildMultipartRequest(
  fields: Record<string, string>,
  files: Array<{ field: string; buffer: Buffer; filename: string; contentType: string }>,
  options: {
    headers?: Record<string, string>;
    asStream?: boolean;
  } = {}
) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    form.append(k, v);
  }
  for (const file of files) {
    form.append(file.field, new Blob([new Uint8Array(file.buffer)], { type: file.contentType }), file.filename);
  }
  const encoded = new Response(form);
  const contentType = encoded.headers.get('content-type')!;
  const rawBuffer = Buffer.from(await encoded.arrayBuffer());

  const headers: Record<string, string> = {
    host: 'localhost:3000',
    origin: 'http://localhost:3000',
    'sec-fetch-site': 'same-origin',
    authorization: `Bearer ${VALID_JWT}`,
    'content-type': contentType,
    'content-length': String(rawBuffer.length),
    ...(options.headers ?? {}),
  };

  if (options.asStream) {
    const stream = Readable.from([rawBuffer.subarray(0, Math.floor(rawBuffer.length / 2)), rawBuffer.subarray(Math.floor(rawBuffer.length / 2))]) as any;
    stream.method = 'POST';
    stream.headers = headers;
    return stream;
  }

  return {
    method: 'POST',
    headers,
    body: rawBuffer,
  } as any;
}

async function makePng(width = 512, height = 256, withExif = false, alpha = 0.5): Promise<Buffer> {
  let pipeline = sharp({
    create: {
      width,
      height,
      channels: 4,
      background: { r: 24, g: 120, b: 220, alpha },
    },
  }).png();
  if (withExif) {
    pipeline = pipeline.withExif({ IFD0: { ImageDescription: 'PrivateCameraMeta' } });
  }
  return pipeline.toBuffer();
}

async function makeJpeg(width = 400, height = 200): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 190, g: 40, b: 60 } },
  })
    .withExif({ IFD0: { Make: 'SecretDevice' } })
    .jpeg()
    .toBuffer();
}

async function makeWebp(width = 128, height = 64): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 4, background: { r: 10, g: 180, b: 90, alpha: 0.6 } },
  })
    .webp()
    .toBuffer();
}

function makeAnimatedPngFake(basePng: Buffer): Buffer {
  // Insert an acTL chunk right after IHDR (offset 33) to simulate an APNG header.
  const ihdrEnd = 8 + 4 + 4 + 13 + 4;
  const acTl = Buffer.alloc(4 + 4 + 8 + 4);
  acTl.writeUInt32BE(8, 0);
  acTl.write('acTL', 4, 'ascii');
  acTl.writeUInt32BE(2, 8);
  acTl.writeUInt32BE(0, 12);
  return Buffer.concat([basePng.subarray(0, ihdrEnd), acTl, basePng.subarray(ihdrEnd)]);
}

function makeAnimatedWebpFake(): Buffer {
  // Minimal RIFF....WEBP header with VP8X animation flag (0x02).
  const buf = Buffer.alloc(30);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(22, 4);
  buf.write('WEBP', 8, 'ascii');
  buf.write('VP8X', 12, 'ascii');
  buf.writeUInt32LE(10, 16);
  buf[20] = 0x02;
  return buf;
}

function createFakeUploadSupabase(options: {
  authUserId?: string | null;
  companyRow?: { id: string; revision: number; review_state?: string } | null;
  assocRow?: { company_id: string; revision: number; needs_review: boolean } | null;
  uploadError?: { message: string } | null;
  rpcResult?: { data: any; error: any };
  cleanupQueue?: Array<{ id: string; bucket_id: string; object_path: string; user_id: string; attempts: number }>;
  removeError?: { message: string } | null;
} = {}) {
  const calls = {
    uploads: [] as Array<{ bucket: string; path: string; body: Buffer; contentType?: string }>,
    removes: [] as Array<{ bucket: string; paths: string[] }>,
    enqueuedCleanup: [] as string[],
    rpcs: [] as Array<{ fn: string; args: Record<string, any> }>,
  };

  const cleanupQueue = options.cleanupQueue ? [...options.cleanupQueue] : [];
  const referencedPaths = new Set<string>();

  const supabase: any = {
    auth: {
      async getUser(jwt: string) {
        if (options.authUserId === null || jwt !== VALID_JWT) {
          return { data: { user: null }, error: { message: 'Invalid JWT' } };
        }
        return { data: { user: { id: options.authUserId ?? USER_A } }, error: null };
      },
    },
    storage: {
      from(bucket: string) {
        return {
          async upload(path: string, body: Buffer, opts?: { contentType?: string }) {
            calls.uploads.push({ bucket, path, body: Buffer.from(body), contentType: opts?.contentType });
            if (options.uploadError) {
              return { data: null, error: options.uploadError };
            }
            return { data: { path }, error: null };
          },
          async remove(paths: string[]) {
            calls.removes.push({ bucket, paths: [...paths] });
            if (options.removeError) {
              return { data: null, error: options.removeError };
            }
            return { data: paths, error: null };
          },
        };
      },
    },
    from(table: string) {
      if (table === 'companies') {
        const filters: Record<string, any> = {};
        const builder: any = {
          select() {
            return builder;
          },
          eq(col: string, val: any) {
            filters[col] = val;
            return builder;
          },
          in(col: string, vals: string[]) {
            if (col === 'logo_object_path') {
              return Promise.resolve({
                data: vals.filter((p) => referencedPaths.has(p)).map((p) => ({ logo_object_path: p })),
                error: null,
              });
            }
            return builder;
          },
          async maybeSingle() {
            if (options.companyRow === null) return { data: null, error: null };
            const row = options.companyRow ?? { id: COMPANY_ID, revision: 1 };
            if (filters.id && filters.id !== row.id) return { data: null, error: null };
            if (filters.user_id && filters.user_id !== (options.authUserId ?? USER_A)) return { data: null, error: null };
            return { data: row, error: null };
          },
        };
        return builder;
      }

      if (table === 'job_companies') {
        const builder: any = {
          select() { return builder; },
          eq() { return builder; },
          async maybeSingle() {
            if (options.assocRow === null) return { data: null, error: null };
            return {
              data: options.assocRow ?? { company_id: COMPANY_ID, revision: 1, needs_review: false },
              error: null,
            };
          },
        };
        return builder;
      }

      if (table === 'company_logo_storage_cleanup_queue') {
        const builder: any = {
          async upsert(row: any) {
            calls.enqueuedCleanup.push(row.object_path);
            cleanupQueue.push({
              id: `cleanup-${cleanupQueue.length + 1}`,
              bucket_id: row.bucket_id ?? 'company-logos',
              object_path: row.object_path,
              user_id: row.user_id ?? USER_A,
              attempts: 0,
            });
            return { data: null, error: null };
          },
          select() { return builder; },
          lte() { return builder; },
          order() { return builder; },
          async limit() {
            return { data: [...cleanupQueue], error: null };
          },
          delete() {
            return {
              async in(_col: string, ids: string[]) {
                for (let i = cleanupQueue.length - 1; i >= 0; i -= 1) {
                  if (ids.includes(cleanupQueue[i].id)) cleanupQueue.splice(i, 1);
                }
                return { data: null, error: null };
              },
            };
          },
          update() {
            return {
              async eq() {
                return { data: null, error: null };
              },
            };
          },
        };
        return builder;
      }

      throw new Error(`Unexpected table ${table}`);
    },
    async rpc(fn: string, args: Record<string, any>) {
      calls.rpcs.push({ fn, args });
      if (options.rpcResult) return options.rpcResult;
      if (fn === 'save_company_logo_upload') {
        referencedPaths.add(args.p_staged_object_path);
        return {
          data: [
            {
              committed: true,
              error_code: null,
              company: {
                id: args.p_company_id,
                user_id: args.p_user_id,
                display_name: 'Acme',
                normalized_name: 'acme',
                website_domain: 'acme.com',
                domain_provenance: 'user_confirmed',
                logo_mode: 'uploaded',
                logo_provider: null,
                logo_object_path: args.p_staged_object_path,
                logo_verified_at: null,
                review_state: 'none',
                revision: args.p_expected_revision + 1,
                created_at: '2026-12-01T00:00:00Z',
                updated_at: '2026-12-22T00:00:00Z',
              },
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: `Unexpected RPC ${fn}` } };
    },
  };

  return { supabase, calls, cleanupQueue, referencedPaths };
}

test.describe('POST /api/company-logos/save multipart upload (#123)', () => {
  test('validates, strips metadata, preserves transparency & aspect ratio, resizes <= 256x256, and never retains originals or calls external providers', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const originalFetch = globalThis.fetch;
    let externalFetchCount = 0;
    globalThis.fetch = (async () => {
      externalFetchCount += 1;
      throw new Error('Uploads must never call external providers');
    }) as typeof fetch;

    try {
      // 1. PNG with EXIF metadata, 512x256 (2:1 aspect ratio), and semi-transparency (sent as Node stream)
      const pngBuffer = await makePng(512, 256, true, 0.5);
      const oldPath = `${USER_A}/${COMPANY_ID}/00000000-0000-4000-8000-000000000001.webp`;
      const { supabase, calls } = createFakeUploadSupabase({
        cleanupQueue: [{ id: 'old-1', bucket_id: 'company-logos', object_path: oldPath, user_id: USER_A, attempts: 0 }],
      });
      const req = await buildMultipartRequest(
        {
          mode: 'uploaded',
          companyId: COMPANY_ID,
          expectedRevision: '1',
          jobId: JOB_ID,
          expectedAssociationRevision: '1',
        },
        [{ field: 'file', buffer: pngBuffer, filename: 'logo.png', contentType: 'image/png' }],
        { asStream: true }
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, {
        supabase,
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'false' },
        rateLimiter: createSlidingWindowRateLimiter(),
        uuid: () => OBJECT_UUID,
      });

      expect(res.result.statusCode).toBe(200);
      expect(res.result.headers['cache-control']).toContain('no-store');
      expect(res.result.body.company).toMatchObject({
        id: COMPANY_ID,
        logo_mode: 'uploaded',
        logo_provider: null,
        logo_object_path: `${USER_A}/${COMPANY_ID}/${OBJECT_UUID}.webp`,
        revision: 2,
      });
      expect(calls.uploads).toHaveLength(1);
      expect(calls.uploads[0].contentType).toBe('image/webp');
      expect(calls.uploads[0].body.equals(pngBuffer)).toBe(false);
      // Verify re-encoded output: static WebP, <= 256x256, 2:1 aspect ratio, alpha preserved, EXIF stripped
      const outMeta = await sharp(calls.uploads[0].body).metadata();
      expect(outMeta.format).toBe('webp');
      expect(outMeta.width).toBe(256);
      expect(outMeta.height).toBe(128);
      expect(outMeta.hasAlpha).toBe(true);
      expect(outMeta.exif).toBeUndefined();
      expect(outMeta.icc).toBeUndefined();
      expect(outMeta.xmp).toBeUndefined();
      // Previous stale object drained via Storage deletion API
      expect(calls.removes).toEqual([{ bucket: 'company-logos', paths: [oldPath] }]);
      expect(externalFetchCount).toBe(0);

      // 2. JPEG with EXIF and WebP smaller than 256 (no enlargement) both succeed
      for (const [buf, name, mime, expectedW, expectedH] of [
        [await makeJpeg(400, 200), 'brand.jpg', 'image/jpeg', 256, 128],
        [await makeWebp(128, 64), 'brand.webp', 'image/webp', 128, 64],
      ] as const) {
        const fake = createFakeUploadSupabase();
        const r = createMockResponse();
        const mreq = await buildMultipartRequest(
          { mode: 'uploaded', companyId: COMPANY_ID, expectedRevision: '1' },
          [{ field: 'file', buffer: buf, filename: name, contentType: mime }]
        );
        await handleSaveCompanyLogo(mreq, r, {
          supabase: fake.supabase,
          env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'false' },
          rateLimiter: createSlidingWindowRateLimiter(),
          uuid: () => OBJECT_UUID,
        });
        expect(r.result.statusCode).toBe(200);
        const meta = await sharp(fake.calls.uploads[0].body).metadata();
        expect(meta.format).toBe('webp');
        expect(meta.width).toBe(expectedW);
        expect(meta.height).toBe(expectedH);
        expect(meta.exif).toBeUndefined();
      }
      expect(externalFetchCount).toBe(0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('rejects oversized (413), >4MP (413), active/unsupported/animated (415), and malformed/multi-file/empty (400) uploads without writing Storage', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const basePng = await makePng(64, 64);

    // > 2 MiB -> 413
    {
      const { supabase, calls } = createFakeUploadSupabase();
      const oversized = Buffer.concat([basePng, Buffer.alloc(MAX_LOGO_INPUT_BYTES + 1024, 0)]);
      const req = await buildMultipartRequest(
        { mode: 'uploaded', companyId: COMPANY_ID, expectedRevision: '1' },
        [{ field: 'file', buffer: oversized, filename: 'huge.png', contentType: 'image/png' }]
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(413);
      expect(res.result.body.code).toBe('image_too_large');
      expect(calls.uploads).toHaveLength(0);
    }

    // > 4 megapixels (2048 x 2048 = 4,194,304 pixels) -> 413
    {
      const { supabase, calls } = createFakeUploadSupabase();
      const hugeDimensions = await sharp({
        create: { width: 2048, height: 2048, channels: 3, background: { r: 255, g: 255, b: 255 } },
      }).png({ compressionLevel: 9 }).toBuffer();
      expect(hugeDimensions.length).toBeLessThan(MAX_LOGO_INPUT_BYTES);
      const req = await buildMultipartRequest(
        { mode: 'uploaded', companyId: COMPANY_ID, expectedRevision: '1' },
        [{ field: 'file', buffer: hugeDimensions, filename: '4mp.png', contentType: 'image/png' }]
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(413);
      expect(res.result.body.code).toBe('dimensions_exceeded');
      expect(calls.uploads).toHaveLength(0);
    }

    // Active SVG disguised as PNG, HTML script, GIF, APNG, Animated WebP -> 415
    for (const [label, buf, mime, expectedCode] of [
      ['svg-as-png', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 'image/png', 'unsupported_format'],
      ['html-active', Buffer.from('<!doctype html><script>alert(1)</script>'), 'image/jpeg', 'unsupported_format'],
      ['gif89a', Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;'), 'image/gif', 'unsupported_format'],
      ['apng', makeAnimatedPngFake(basePng), 'image/png', 'animated_image_not_allowed'],
      ['animated-webp', makeAnimatedWebpFake(), 'image/webp', 'animated_image_not_allowed'],
    ] as const) {
      const { supabase, calls } = createFakeUploadSupabase();
      const req = await buildMultipartRequest(
        { mode: 'uploaded', companyId: COMPANY_ID, expectedRevision: '1' },
        [{ field: 'file', buffer: buf, filename: `${label}.png`, contentType: mime }]
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode, label).toBe(415);
      expect(res.result.body.code, label).toBe(expectedCode);
      expect(calls.uploads, label).toHaveLength(0);
    }

    // Malformed PNG header with corrupted body -> 400
    {
      const { supabase, calls } = createFakeUploadSupabase();
      const corruptPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xde, 0xad, 0xbe, 0xef]);
      const req = await buildMultipartRequest(
        { mode: 'uploaded', companyId: COMPANY_ID, expectedRevision: '1' },
        [{ field: 'file', buffer: corruptPng, filename: 'corrupt.png', contentType: 'image/png' }]
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(400);
      expect(res.result.body.code).toBe('invalid_image');
      expect(calls.uploads).toHaveLength(0);
    }

    // Malformed Content-Type whose lazy @vercel/node req.body getter throws TypeError -> 400 (never 500)
    {
      const { supabase, calls } = createFakeUploadSupabase();
      const req: any = {
        method: 'POST',
        headers: {
          host: 'localhost:3000',
          origin: 'http://localhost:3000',
          'sec-fetch-site': 'same-origin',
          authorization: `Bearer ${VALID_JWT}`,
          'content-type': 'multipart/form-data; broken',
        },
        get body() {
          throw new TypeError('invalid parameter format');
        },
      };
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(400);
      expect(res.result.body.code).toBe('invalid_request');
      expect(calls.uploads).toHaveLength(0);
    }

    // Multiple files -> 400; empty file -> 400
    {
      const { supabase, calls } = createFakeUploadSupabase();
      const req = await buildMultipartRequest(
        { mode: 'uploaded', companyId: COMPANY_ID, expectedRevision: '1' },
        [
          { field: 'file', buffer: basePng, filename: 'a.png', contentType: 'image/png' },
          { field: 'file', buffer: basePng, filename: 'b.png', contentType: 'image/png' },
        ]
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(400);
      expect(calls.uploads).toHaveLength(0);
    }
    {
      const { supabase, calls } = createFakeUploadSupabase();
      const req = await buildMultipartRequest(
        { mode: 'uploaded', companyId: COMPANY_ID, expectedRevision: '1' },
        [{ field: 'file', buffer: Buffer.alloc(0), filename: 'empty.png', contentType: 'image/png' }]
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(400);
      expect(res.result.body.code).toBe('empty_image');
      expect(calls.uploads).toHaveLength(0);
    }
  });

  test('enforces auth, same-origin, owner/revision guards, failed replacement preservation, and orphan cleanup on race or RPC error', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const png = await makePng(64, 64);
    const baseFields = {
      mode: 'uploaded',
      companyId: COMPANY_ID,
      expectedRevision: '1',
      jobId: JOB_ID,
      expectedAssociationRevision: '1',
    };

    // Unauthenticated & Integration Token -> 401; Cross-origin -> 403
    for (const [headers, expectedStatus] of [
      [{ authorization: '' }, 401],
      [{ authorization: 'Bearer ct_live_secret' }, 401],
      [{ origin: 'https://evil.invalid' }, 403],
    ] as const) {
      const { supabase, calls } = createFakeUploadSupabase();
      const req = await buildMultipartRequest(
        baseFields,
        [{ field: 'file', buffer: png, filename: 'logo.png', contentType: 'image/png' }],
        { headers }
      );
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(expectedStatus);
      expect(calls.uploads).toHaveLength(0);
    }

    // Foreign company -> 404 without staging to Storage
    {
      const { supabase, calls } = createFakeUploadSupabase({ companyRow: null });
      const req = await buildMultipartRequest(baseFields, [
        { field: 'file', buffer: png, filename: 'logo.png', contentType: 'image/png' },
      ]);
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(404);
      expect(calls.uploads).toHaveLength(0);
    }

    // Fast-path stale company revision -> 409 without staging to Storage
    {
      const { supabase, calls } = createFakeUploadSupabase({ companyRow: { id: COMPANY_ID, revision: 3 } });
      const req = await buildMultipartRequest(baseFields, [
        { field: 'file', buffer: png, filename: 'logo.png', contentType: 'image/png' },
      ]);
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(409);
      expect(res.result.body.code).toBe('company_revision_conflict');
      expect(calls.uploads).toHaveLength(0);
    }

    // Fast-path review_state = 'conflict' -> 409 company_review_required without staging to Storage
    {
      const { supabase, calls } = createFakeUploadSupabase({
        companyRow: { id: COMPANY_ID, revision: 1, review_state: 'conflict' },
      });
      const req = await buildMultipartRequest(baseFields, [
        { field: 'file', buffer: png, filename: 'logo.png', contentType: 'image/png' },
      ]);
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(409);
      expect(res.result.body.code).toBe('company_review_required');
      expect(calls.uploads).toHaveLength(0);
    }

    // Concurrent race caught in RPC -> 409 AND staged object drained from Storage
    {
      const stagedPath = `${USER_A}/${COMPANY_ID}/${OBJECT_UUID}.webp`;
      const { supabase, calls } = createFakeUploadSupabase({
        rpcResult: { data: [{ committed: false, error_code: 'company_revision_conflict', company: null }], error: null },
        cleanupQueue: [{ id: 'race-1', bucket_id: 'company-logos', object_path: stagedPath, user_id: USER_A, attempts: 0 }],
      });
      const req = await buildMultipartRequest(baseFields, [
        { field: 'file', buffer: png, filename: 'logo.png', contentType: 'image/png' },
      ]);
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, {
        supabase,
        env: {},
        rateLimiter: createSlidingWindowRateLimiter(),
        uuid: () => OBJECT_UUID,
      });
      expect(res.result.statusCode).toBe(409);
      expect(calls.removes).toEqual([{ bucket: 'company-logos', paths: [stagedPath] }]);
    }

    // Storage upload failure -> 500, RPC never called (last good image untouched)
    {
      const { supabase, calls } = createFakeUploadSupabase({ uploadError: { message: 'storage down' } });
      const req = await buildMultipartRequest(baseFields, [
        { field: 'file', buffer: png, filename: 'logo.png', contentType: 'image/png' },
      ]);
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, { supabase, env: {}, rateLimiter: createSlidingWindowRateLimiter() });
      expect(res.result.statusCode).toBe(500);
      expect(res.result.body.code).toBe('storage_upload_failed');
      expect(calls.rpcs).toHaveLength(0);
    }

    // RPC error after Storage staging -> 500 AND staged object enqueued & removed
    {
      const stagedPath = `${USER_A}/${COMPANY_ID}/${OBJECT_UUID}.webp`;
      const { supabase, calls } = createFakeUploadSupabase({
        rpcResult: { data: null, error: { message: 'db timeout' } },
      });
      const req = await buildMultipartRequest(baseFields, [
        { field: 'file', buffer: png, filename: 'logo.png', contentType: 'image/png' },
      ]);
      const res = createMockResponse();
      await handleSaveCompanyLogo(req, res, {
        supabase,
        env: {},
        rateLimiter: createSlidingWindowRateLimiter(),
        uuid: () => OBJECT_UUID,
      });
      expect(res.result.statusCode).toBe(500);
      expect(calls.enqueuedCleanup).toContain(stagedPath);
      expect(calls.removes).toEqual([{ bucket: 'company-logos', paths: [stagedPath] }]);
    }
  });
});
