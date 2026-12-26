import { mock } from 'node:test';
import { expect, test } from '@playwright/test';
import { fetchLogoFromLogoDev, searchBrandsFromLogoDev } from '../api/_utils/companyLogos/logoDev';

const domain = 'quellwind.de';
const secretKey = 'synthetic-secret';
const privateQuery = 'Quellwind GmbH';
const assetUrl = 'https://img.logo.dev/assets/synthetic-asset';

function metadataResponse() {
  return Response.json({
    metadata: { resolution: { type: 'domain', method: 'direct', value: domain } },
    data: { status: 'ready', url: assetUrl },
  });
}

function startLookup(
  stage: 'brand_search' | 'logo_metadata' | 'image_download',
  fetchImpl: typeof fetch,
  signal?: AbortSignal
) {
  if (stage === 'brand_search') {
    return searchBrandsFromLogoDev({ query: privateQuery, secretKey, fetchImpl, signal });
  }
  return fetchLogoFromLogoDev({
    domain, secretKey, signal,
    fetchImpl: (url, init) => stage === 'image_download' && String(url) !== assetUrl
      ? Promise.resolve(metadataResponse())
      : fetchImpl(url, init),
  });
}

function controlledClock() {
  let elapsedMs = 0;
  const warnings: string[] = [];
  mock.method(performance, 'now', () => elapsedMs);
  mock.method(console, 'warn', (value: string) => warnings.push(value));
  mock.timers.enable({ apis: ['setTimeout'] });
  return {
    warnings,
    tick(ms: number) {
      elapsedMs += ms;
      mock.timers.tick(ms);
    },
    restore() { mock.reset(); },
  };
}

for (const stage of ['brand_search', 'logo_metadata', 'image_download'] as const) {
  for (const stall of ['headers', 'body'] as const) {
    test(`#143 ${stage} aborts stalled ${stall} at 10 seconds and logs only safe fields`, async ({}, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
      const clock = controlledClock();
      try {
        let signal: AbortSignal | undefined;
        let observeStall!: () => void;
        const stalled = new Promise<void>((resolve) => { observeStall = resolve; });
        const pending = startLookup(stage, async (_url, init) => {
          signal = init?.signal ?? undefined;
          if (stall === 'headers') {
            observeStall();
            return new Promise<Response>(() => {});
          }
          return new Response(new ReadableStream({
            start(controller) {
              signal?.addEventListener('abort', () => {
                if (stage === 'logo_metadata') controller.error(signal?.reason);
              }, { once: true });
            },
            pull() {
              observeStall();
              return new Promise<void>(() => {});
            },
          }));
        });

        await stalled;
        clock.tick(9_999);
        expect(signal?.aborted).toBe(false);
        expect(clock.warnings).toEqual([]);
        clock.tick(1);
        await expect(pending).resolves.toMatchObject({ kind: 'transient_error', errorCode: 'provider_timeout' });
        expect(signal?.aborted).toBe(true);
        clock.tick(10_000);
        expect(clock.warnings.map((value) => JSON.parse(value))).toEqual([{
          event: 'company_logo_provider_timeout',
          provider: 'logo_dev',
          stage,
          elapsedMs: 10_000,
          timeoutMs: 10_000,
        }]);
      } finally {
        clock.restore();
      }
    });
  }
}

test('#143 a response between five and ten seconds succeeds and clears its deadline', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
  const clock = controlledClock();
  try {
    let signal: AbortSignal | undefined;
    const pending = startLookup('brand_search', async (_url, init) => {
      signal = init?.signal ?? undefined;
      return new Promise<Response>((resolve) => {
        setTimeout(() => resolve(Response.json({ data: [{ name: 'Quellwind', domain }] })), 8_000);
      });
    });
    clock.tick(8_000);
    await expect(pending).resolves.toMatchObject({ kind: 'ok', candidates: [{ name: 'Quellwind', domain }] });
    clock.tick(10_000);
    expect(signal?.aborted).toBe(false);
    expect(clock.warnings).toEqual([]);
  } finally {
    clock.restore();
  }
});

test('#143 cancellation, network errors and provider rate limits do not log a timeout', async ({}, testInfo) => {
  test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
  const clock = controlledClock();
  try {
    const client = new AbortController();
    const cancelled = startLookup('brand_search', () => new Promise<Response>(() => {}), client.signal);
    client.abort();
    await expect(cancelled).resolves.toMatchObject({ kind: 'transient_error', errorCode: 'provider_cancelled' });

    const aborted = await startLookup('logo_metadata', async () => { throw new DOMException('Aborted', 'AbortError'); });
    expect(aborted).toMatchObject({ kind: 'transient_error', errorCode: 'provider_cancelled' });
    const network = await startLookup('brand_search', async () => { throw new Error('Connection reset'); });
    expect(network).toMatchObject({ kind: 'transient_error', errorCode: 'provider_network_error' });
    const brokenMetadata = await startLookup('logo_metadata', async () =>
      new Response(new ReadableStream({
        start(controller) { controller.error(new TypeError('Connection reset while reading')); },
      }))
    );
    expect(brokenMetadata).toMatchObject({ kind: 'transient_error', errorCode: 'provider_network_error' });
    const limited = await startLookup('brand_search', async () =>
      new Response(null, { status: 429, headers: { 'Retry-After': '60' } })
    );
    expect(limited).toMatchObject({ kind: 'rate_limited', retryAfterSeconds: 60 });

    clock.tick(10_000);
    expect(clock.warnings).toEqual([]);
  } finally {
    clock.restore();
  }
});
