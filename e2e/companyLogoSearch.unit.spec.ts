import { EventEmitter } from 'node:events';
import { mock } from 'node:test';
import { normalizeCompanyWebsite } from '../src/lib/companyDomain';
import { isAllowedPublicLookupDomain } from '../api/_utils/companyLogos/logoDev';
import { test, expect } from '@playwright/test';
import sharp from 'sharp';
import { handleResolveCompanyLogo } from '../api/company-logos/resolve';
import { handleSearchCompanyLogos } from '../api/company-logos/search';
import { handleSaveCompanyLogo } from '../api/company-logos/save';
import { createSlidingWindowRateLimiter } from '../api/_utils/companyLogos/auth';
import { evaluateAutomaticSearchResult } from '../api/_utils/companyLogos/matching';
import {
  doesDomainPlausiblyMatchEmployerName,
  evaluateDomainHints,
  extractListingRegistrableDomain,
  prepareServerExplicitSearchQuery,
  sanitizeServerCompanySearchName,
  sanitizeProviderSearchCandidates,
} from '../api/_utils/companyLogos/search';
import {
  buildEditorOutgoingSearchPreview,
  prepareExplicitSearchInput,
  sanitizeCompanySearchName,
} from '../src/lib/companySearchQuery';

const USER_A = '00000000-0000-4000-8000-0000000000a1';
const COMPANY_ID = '00000000-0000-4000-8000-000000000301';
const CLAIM_TOKEN = '00000000-0000-4000-8000-000000000901';
const VALID_JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyIn0.sig';
const SECRET_KEY = 'sk_test_logo_dev_secret_123';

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
  const { headers: overrideHeaders, body: overrideBody, ...rest } = overrides;
  return {
    method: 'POST',
    ...rest,
    headers: {
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      'sec-fetch-site': 'same-origin',
      authorization: `Bearer ${VALID_JWT}`,
      ...(overrideHeaders ?? {}),
    },
    body: overrideBody ?? { query: 'Zalando' },
  };
}

async function makePngBuffer(): Promise<Buffer> {
  return sharp({
    create: {
      width: 128,
      height: 128,
      channels: 4,
      background: { r: 255, g: 105, b: 0, alpha: 1 },
    },
  })
    .png()
    .toBuffer();
}

function createFakeSupabase(options: {
  authUserId?: string | null;
  preferenceRow?: { automatic_lookup_enabled: boolean; revision?: number } | null;
  preferenceError?: { message: string } | null;
  budgetRow?: { allowed: boolean; retry_at: string | null; pause_reason: string | null };
  claimRow?: Record<string, any>;
  commitRow?: Record<string, any>;
  releaseRow?: Record<string, any>;
  releaseError?: { message: string };
} = {}) {
  const calls: {
    rpcs: Array<{ fn: string; args: Record<string, any> }>;
    uploads: Array<{ path: string }>;
    writesToTables: string[];
  } = {
    rpcs: [],
    uploads: [],
    writesToTables: [],
  };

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
      if (fn === 'can_continue_company_logo_resolution') return { data: true, error: null };
      if (fn === 'reserve_company_logo_provider_call' || fn === 'reserve_company_logo_followup') {
        return {
          data: [options.budgetRow ?? { allowed: true, retry_at: null, pause_reason: null }],
          error: null,
        };
      }
      if (fn === 'finish_company_logo_provider_call') {
        return { data: null, error: null };
      }
      if (fn === 'claim_company_logo_resolution' || fn === 'retry_company_logo_resolution') {
        return {
          data: [
            options.claimRow ?? {
              status: 'claimed',
              outcome: 'pending',
              company_revision: 1,
              claim_token: CLAIM_TOKEN,
              claim_expires_at: '2026-12-20T10:00:30Z',
              retry_at: null,
              website_domain: null,
              domain_provenance: null,
              display_name: 'Zalando',
              normalized_name: 'zalando',
              logo_object_path: null,
              logo_provider: null,
              logo_etag: null,
              logo_verified_at: null,
              attempt_count: 0,
              candidates: [],
              hint_domains: [],
              listing_links: ['https://www.linkedin.com/jobs/view/99999'],
            },
          ],
          error: null,
        };
      }
      if (fn === 'commit_company_logo_resolution') {
        return {
          data: [
            options.commitRow ?? {
              committed: true,
              outcome: 'ready',
              company_revision: 2,
              logo_object_path: args.p_staged_object_path,
              logo_provider: 'logo_dev',
              logo_etag: args.p_logo_etag,
              logo_verified_at: args.p_now,
              website_domain: args.p_expected_domain,
              domain_provenance: args.p_resolved_domain_provenance ?? 'user_confirmed',
            },
          ],
          error: null,
        };
      }
      if (fn === 'release_company_logo_claim') {
        if (options.releaseError) return { data: null, error: options.releaseError };
        return {
          data: [
            options.releaseRow ?? {
              outcome: args.p_outcome,
              retry_at: args.p_outcome === 'ambiguous' ? null : (args.p_pause_until ?? '2027-01-19T10:00:00Z'),
              attempt_count: args.p_outcome === 'deferred' ? 1 : 0,
              company_revision: args.p_outcome === 'ambiguous' ? (args.p_expected_revision ?? 1) + 1 : 1,
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: `Unexpected RPC ${fn}` } };
    },
    from(table: string) {
      if (table === 'company_logo_preferences') {
        return {
          select() {
            return {
              eq() {
                return {
                  async maybeSingle() {
                    if (options.preferenceError) {
                      return { data: null, error: options.preferenceError };
                    }
                    return {
                      data: options.preferenceRow === undefined ? null : options.preferenceRow,
                      error: null,
                    };
                  },
                };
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
                            return { data: [], error: null };
                          },
                        };
                      },
                    };
                  },
                };
              },
            };
          },
          async upsert() {
            return { error: null };
          },
        };
      }
      return {
        insert() {
          calls.writesToTables.push(`insert:${table}`);
          return Promise.resolve({ error: null });
        },
        update() {
          calls.writesToTables.push(`update:${table}`);
          return Promise.resolve({ error: null });
        },
      };
    },
    storage: {
      from() {
        return {
          async upload(path: string) {
            calls.uploads.push({ path });
            return { error: null };
          },
        };
      },
    },
  };

  return { supabase, calls };
}

test.describe('Company logo search sanitization, hint validation & discovery (#120)', () => {
  test('sanitizes company names, rejects contact info/pasted notes/shared hiring hosts, and stays in parity between client and server', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');

    // Clean company names pass identically on client & server
    for (const validName of ['Zalando SE', 'Deutsche Bahn', 'Dr. Oetker', 'Mercury', 'Spotify']) {
      expect(sanitizeServerCompanySearchName(validName)).toEqual({ ok: true, query: validName });
      expect(sanitizeCompanySearchName(validName)).toEqual({ ok: true, query: validName });
    }

    // Embedded URLs stripped from company text (including realistic 10-digit job IDs and long URLs)
    for (const withUrl of [
      'Zalando https://www.linkedin.com/jobs/view/123',
      'Zalando https://www.linkedin.com/jobs/view/4012345678',
      `Zalando https://www.linkedin.com/jobs/view/senior-software-engineer-at-zalando-berlin-4012345678?trk=${'a'.repeat(90)}`,
    ]) {
      expect(sanitizeServerCompanySearchName(withUrl)).toEqual({ ok: true, query: 'Zalando' });
      expect(sanitizeCompanySearchName(withUrl)).toEqual({ ok: true, query: 'Zalando' });
    }

    // Contact info & pasted notes rejected on both client & server
    for (const unsafe of [
      'hr@zalando.de',
      'Contact recruiting@acme.com for details',
      'Call +49 30 12345678',
      'Line 1\nLine 2',
      'Great role with €95k salary in Berlin',
      'This is a very long pasted note about the interview process with way too many words here',
      'First sentence about the company. Second sentence about compensation.',
      'Company: Zalando',
    ]) {
      expect(sanitizeServerCompanySearchName(unsafe).ok).toBe(false);
      expect(sanitizeCompanySearchName(unsafe).ok).toBe(false);
      expect(prepareServerExplicitSearchQuery(unsafe).ok).toBe(false);
      expect(prepareExplicitSearchInput(unsafe).ok).toBe(false);
    }

    // Explicit search accepts clean public domains/URLs and rejects shared hiring platforms
    expect(prepareServerExplicitSearchQuery('https://www.zalando.de/jobs/123')).toEqual({
      ok: true,
      kind: 'domain',
      query: 'zalando.de',
    });
    expect(prepareExplicitSearchInput('https://www.zalando.de/jobs/123')).toEqual({
      ok: true,
      kind: 'domain',
      query: 'zalando.de',
    });
    for (const shared of [
      'https://www.linkedin.com/jobs/view/12345',
      'https://de.indeed.com/viewjob?jk=abc',
      'https://www.stepstone.de/stellenangebote--123',
      'https://boards.greenhouse.io/zalando/jobs/1',
      'https://jobs.lever.co/spotify/123',
      'https://spotify.wd3.myworkdayjobs.com/en-US/careers',
    ]) {
      expect(extractListingRegistrableDomain(shared)).toBeNull();
      expect(prepareServerExplicitSearchQuery(shared)).toEqual({ ok: false, error: 'shared_hiring_host' });
      expect(prepareExplicitSearchInput(shared)).toEqual({ ok: false, error: 'shared_hiring_host' });
    }

    // Editor outgoing preview prefers valid employer website over name, and never reads listing links
    expect(buildEditorOutgoingSearchPreview('Zalando', 'https://www.zalando.de/about')).toEqual({
      ok: true,
      kind: 'domain',
      query: 'zalando.de',
    });
    expect(buildEditorOutgoingSearchPreview('Zalando', '')).toEqual({
      ok: true,
      kind: 'name',
      query: 'Zalando',
    });
  });

  test('validates Spotify recruiting site and employer domains without guessing suffixes', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');

    // Spotify with separate recruiting sites
    expect(doesDomainPlausiblyMatchEmployerName('Spotify', 'spotify.com')).toBe(true);
    expect(doesDomainPlausiblyMatchEmployerName('Spotify', 'lifeatspotify.com')).toBe(true);
    expect(doesDomainPlausiblyMatchEmployerName('Spotify', 'spotifyjobs.com')).toBe(true);
    expect(doesDomainPlausiblyMatchEmployerName('Spotify', 'careers-spotify.com')).toBe(true);
    // Unrelated agency/recruiting host does NOT match Spotify
    expect(doesDomainPlausiblyMatchEmployerName('Spotify', 'awesome-recruiters.de')).toBe(false);
    // Shared hiring host never matches
    expect(doesDomainPlausiblyMatchEmployerName('Zalando', 'linkedin.com')).toBe(false);
    // Partial prefix/unrelated company name does not falsely match homonyms
    expect(doesDomainPlausiblyMatchEmployerName('Mercury', 'mercuryinsurance.com')).toBe(false);
    expect(doesDomainPlausiblyMatchEmployerName('Spotify', 'spot.com')).toBe(false);

    // Hint evaluation: Spotify on lifeatspotify.com validates cleanly without search
    expect(
      evaluateDomainHints('Spotify', [], ['https://www.lifeatspotify.com/jobs/senior-engineer'])
    ).toMatchObject({
      kind: 'validated',
      domain: 'lifeatspotify.com',
      provenance: 'job_link_hint',
    });

    // Zalando on LinkedIn ignores LinkedIn completely
    expect(
      evaluateDomainHints('Zalando', [], ['https://www.linkedin.com/jobs/view/5555'])
    ).toMatchObject({
      kind: 'none',
    });

    // Conflicting validated hints return conflicting rather than picking one
    expect(
      evaluateDomainHints('Mercury', ['mercury.com'], ['https://mercury.co.uk/careers'])
    ).toMatchObject({
      kind: 'conflicting',
      conflictingCandidates: [
        { name: 'Mercury', domain: 'mercury.com' },
        { name: 'Mercury', domain: 'mercury.co.uk' },
      ],
    });
  });

  test('evaluates exact, conflicting, multiple, non-exact and empty search results strictly', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');

    // Unique exact normalized match (even alongside non-exact sub-brands)
    expect(
      evaluateAutomaticSearchResult('Zalando', [
        { name: 'Zalando', domain: 'zalando.de' },
        { name: 'Zalando Lounge', domain: 'zalando-lounge.de' },
      ])
    ).toMatchObject({
      kind: 'exact',
      domain: 'zalando.de',
      provenance: 'provider_exact',
    });

    // Multiple exact normalized matches with different domains (homonym) -> ambiguous
    expect(
      evaluateAutomaticSearchResult('Mercury', [
        { name: 'Mercury', domain: 'mercury.com' },
        { name: 'Mercury', domain: 'mercury.co.uk' },
      ])
    ).toMatchObject({
      kind: 'ambiguous',
      candidates: [
        { name: 'Mercury', domain: 'mercury.com' },
        { name: 'Mercury', domain: 'mercury.co.uk' },
      ],
    });

    // Single non-exact match -> ambiguous (provider #1 ranking alone never proves identity)
    expect(
      evaluateAutomaticSearchResult('Mercury', [
        { name: 'Mercury Financial', domain: 'mercuryfinancial.com' },
      ])
    ).toMatchObject({
      kind: 'ambiguous',
      candidates: [{ name: 'Mercury Financial', domain: 'mercuryfinancial.com' }],
    });

    // Conflicting explicit agent hint disagrees with exact search match -> ambiguous
    expect(
      evaluateAutomaticSearchResult(
        'Acme',
        [{ name: 'Acme', domain: 'acme.com' }],
        { unvalidatedAgentDomains: ['acme-other-brand.de'] }
      )
    ).toMatchObject({
      kind: 'ambiguous',
    });

    // Empty search results -> missing
    expect(evaluateAutomaticSearchResult('Unknown GmbH', [])).toEqual({
      kind: 'missing',
      candidates: [],
    });
  });

  test('POST /api/company-logos/search enforces auth, origin, preference, rate limits, no-store, max 5 candidates without image URLs and never persists drafts', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const env = { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY };

    // 1. Cross-origin rejected (403)
    {
      const { supabase } = createFakeSupabase();
      const res = createMockResponse();
      await handleSearchCompanyLogos(
        createMockRequest({ headers: { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site' } }),
        res,
        { supabase, env }
      );
      expect(res.result.statusCode).toBe(403);
      expect(res.result.headers['cache-control']).toContain('no-store');
    }

    // 2. Integration token rejected (401)
    {
      const { supabase } = createFakeSupabase();
      const res = createMockResponse();
      await handleSearchCompanyLogos(
        createMockRequest({ headers: { authorization: 'Bearer ct_live_secret_agent_token' } }),
        res,
        { supabase, env }
      );
      expect(res.result.statusCode).toBe(401);
      expect(res.result.body.code).toBe('integration_token_not_allowed');
    }

    // 3. Disabled account preference stops outbound search
    {
      const { supabase } = createFakeSupabase({ preferenceRow: { automatic_lookup_enabled: false } });
      let fetchCalled = false;
      const res = createMockResponse();
      await handleSearchCompanyLogos(createMockRequest({ body: { query: 'Mercury' } }), res, {
        supabase,
        env,
        fetchImpl: async () => {
          fetchCalled = true;
          throw new Error('Should not call provider when disabled');
        },
      });
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body).toEqual({ outcome: 'disabled', candidates: [] });
      expect(fetchCalled).toBe(false);
    }

    // 4. Rejects contact info & shared hiring hosts with 400 before provider call
    {
      const { supabase } = createFakeSupabase();
      let fetchCalled = false;
      const res = createMockResponse();
      await handleSearchCompanyLogos(
        createMockRequest({ body: { query: 'https://www.linkedin.com/jobs/view/123' } }),
        res,
        {
          supabase,
          env,
          fetchImpl: async () => {
            fetchCalled = true;
            throw new Error('Should not call provider');
          },
        }
      );
      expect(res.result.statusCode).toBe(400);
      expect(res.result.body.reason).toBe('shared_hiring_host');
      expect(fetchCalled).toBe(false);
    }

    // 5. Successful unsaved-draft search returns at most 5 {name, domain} items, strips logo_url, sends only sanitized query, and writes nothing to DB tables
    {
      const seenRequests: Array<{ url: string; auth: string | null }> = [];
      const { supabase, calls } = createFakeSupabase();
      const res = createMockResponse();
      await handleSearchCompanyLogos(createMockRequest({ body: { query: '  Mercury  ' } }), res, {
        supabase,
        env,
        fetchImpl: async (input, init) => {
          const url = String(input);
          const headers = new Headers(init?.headers);
          seenRequests.push({ url, auth: headers.get('authorization') });
          return new Response(
            JSON.stringify({
              data: [
                { name: 'Mercury', domain: 'mercury.com', logo_url: 'https://img.logo.dev/mercury.com?token=pk_1' },
                { name: 'Mercury UK', domain: 'mercury.co.uk', logo_url: 'https://img.logo.dev/mercury.co.uk?token=pk_1' },
                { name: 'LinkedIn', domain: 'linkedin.com', logo_url: 'https://img.logo.dev/linkedin.com' },
                { name: 'Mercury 3', domain: 'mercury3.com', logo_url: 'https://img.logo.dev/3' },
                { name: 'Mercury 4', domain: 'mercury4.com', logo_url: 'https://img.logo.dev/4' },
                { name: 'Mercury 5', domain: 'mercury5.com', logo_url: 'https://img.logo.dev/5' },
                { name: 'Mercury 6', domain: 'mercury6.com', logo_url: 'https://img.logo.dev/6' },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        },
      });

      expect(res.result.statusCode).toBe(200);
      expect(res.result.headers['cache-control']).toContain('no-store');
      expect(seenRequests).toEqual([
        { url: 'https://api.logo.dev/v2/search?q=Mercury&limit=5&method=match', auth: `Bearer ${SECRET_KEY}` },
      ]);
      expect(res.result.body).toEqual({
        outcome: 'candidates',
        query: 'Mercury',
        candidates: [
          { name: 'Mercury', domain: 'mercury.com' },
          { name: 'Mercury UK', domain: 'mercury.co.uk' },
          { name: 'Mercury 3', domain: 'mercury3.com' },
          { name: 'Mercury 4', domain: 'mercury4.com' },
          { name: 'Mercury 5', domain: 'mercury5.com' },
        ],
      });
      // Ensure zero third-party image URLs appear anywhere in response body
      expect(JSON.stringify(res.result.body)).not.toContain('logo_url');
      expect(JSON.stringify(res.result.body)).not.toContain('img.logo.dev');
      // Draft search must never persist companies or associations
      expect(calls.writesToTables).toEqual([]);
    }

    // 6. Rate limiter returns 429 with Retry-After and retryAt
    {
      const limiter = createSlidingWindowRateLimiter(1, 60_000);
      const { supabase } = createFakeSupabase();
      const first = createMockResponse();
      await handleSearchCompanyLogos(createMockRequest({ body: { query: 'Stripe' } }), first, {
        supabase,
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'false' },
        rateLimiter: limiter,
        now: () => new Date('2026-12-20T10:00:00Z'),
      });
      expect(first.result.statusCode).toBe(200);

      const second = createMockResponse();
      await handleSearchCompanyLogos(createMockRequest({ body: { query: 'Stripe' } }), second, {
        supabase,
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'false' },
        rateLimiter: limiter,
        now: () => new Date('2026-12-20T10:00:05Z'),
      });
      expect(second.result.statusCode).toBe(429);
      expect(second.result.headers['retry-after']).toBeTruthy();
      expect(second.result.body.retryAt).toBeTruthy();
    }
  });

  test('POST /api/company-logos/resolve handles Zalando on LinkedIn, Spotify recruiting site, homonyms, empty search, unsafe company names and captures provider payloads', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const env = { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY };
    const pngBytes = await makePngBuffer();

    // 1. Zalando with LinkedIn listing -> ignores LinkedIn, sends ONLY sanitized name "Zalando" to /v2/search,
    //    then fetches artwork for zalando.de and commits with provider_exact (never confirmed!).
    {
      const seenUrls: string[] = [];
      const { supabase, calls } = createFakeSupabase({
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 1,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: null,
          domain_provenance: null,
          display_name: 'Zalando',
          normalized_name: 'zalando',
          logo_object_path: null,
          logo_provider: null,
          logo_etag: null,
          logo_verified_at: null,
          attempt_count: 0,
          candidates: [],
          hint_domains: [],
          listing_links: ['https://www.linkedin.com/jobs/view/zalando-senior-eng-12345'],
        },
      });
      const res = createMockResponse();
      await handleResolveCompanyLogo(
        createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }),
        res,
        {
          supabase,
          env,
          uuid: () => '22222222-3333-4444-8555-666666666666',
          fetchImpl: async (input) => {
            const url = String(input);
            seenUrls.push(url);
            if (url === 'https://api.logo.dev/v2/search?q=Zalando&limit=5&method=match') {
              return new Response(
                JSON.stringify({
                  data: [
                    { name: 'Zalando', domain: 'zalando.de', logo_url: 'https://img.logo.dev/zalando.de' },
                    { name: 'Zalando Lounge', domain: 'zalando-lounge.de' },
                  ],
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (url === 'https://api.logo.dev/v2/brands/logo?domain=zalando.de') {
              return new Response(
                JSON.stringify({
                  metadata: { resolution: { type: 'domain', method: 'direct', value: 'zalando.de' } },
                  data: { status: 'ready', url: 'https://img.logo.dev/assets/z1', etag: 'ez1' },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (url === 'https://img.logo.dev/assets/z1') {
              return new Response(new Uint8Array(pngBytes), { status: 200, headers: { 'Content-Type': 'image/png' } });
            }
            throw new Error(`Unexpected outbound URL: ${url}`);
          },
        }
      );

      expect(res.result.statusCode).toBe(200);
      expect(res.result.body).toMatchObject({
        outcome: 'ready',
        revision: 2,
        websiteDomain: 'zalando.de',
        domainProvenance: 'provider_exact',
      });
      expect(seenUrls).toEqual([
        'https://api.logo.dev/v2/search?q=Zalando&limit=5&method=match',
        'https://api.logo.dev/v2/brands/logo?domain=zalando.de',
        'https://img.logo.dev/assets/z1',
      ]);
      // Never sends LinkedIn, listing URL, user ID, or session to Logo.dev
      expect(seenUrls.join(' ')).not.toContain('linkedin');
      expect(seenUrls.join(' ')).not.toContain('12345');
      expect(seenUrls.join(' ')).not.toContain(USER_A);

      const commitCall = calls.rpcs.find((r) => r.fn === 'commit_company_logo_resolution');
      expect(commitCall?.args.p_resolved_domain_provenance).toBe('provider_exact');
    }

    // 2. Spotify with separate recruiting site lifeatspotify.com -> validated by name, fetches artwork directly without search
    {
      const seenUrls: string[] = [];
      const { supabase, calls } = createFakeSupabase({
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 1,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: null,
          domain_provenance: null,
          display_name: 'Spotify',
          normalized_name: 'spotify',
          logo_object_path: null,
          logo_provider: null,
          logo_etag: null,
          logo_verified_at: null,
          attempt_count: 0,
          candidates: [],
          hint_domains: [],
          listing_links: ['https://www.lifeatspotify.com/jobs/backend-engineer'],
        },
      });
      const res = createMockResponse();
      await handleResolveCompanyLogo(
        createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }),
        res,
        {
          supabase,
          env,
          fetchImpl: async (input) => {
            const url = String(input);
            seenUrls.push(url);
            if (url === 'https://api.logo.dev/v2/brands/logo?domain=lifeatspotify.com') {
              return new Response(
                JSON.stringify({
                  metadata: { resolution: { type: 'domain', method: 'direct', value: 'lifeatspotify.com' } },
                  data: { status: 'ready', url: 'https://img.logo.dev/assets/sp1', etag: 'esp1' },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (url === 'https://img.logo.dev/assets/sp1') {
              return new Response(new Uint8Array(pngBytes), { status: 200, headers: { 'Content-Type': 'image/png' } });
            }
            throw new Error(`Unexpected URL: ${url}`);
          },
        }
      );

      expect(res.result.statusCode).toBe(200);
      expect(res.result.body).toMatchObject({
        outcome: 'ready',
        websiteDomain: 'lifeatspotify.com',
        domainProvenance: 'job_link_hint',
      });
      expect(seenUrls).toEqual([
        'https://api.logo.dev/v2/brands/logo?domain=lifeatspotify.com',
        'https://img.logo.dev/assets/sp1',
      ]);
      expect(calls.rpcs.find((r) => r.fn === 'commit_company_logo_resolution')?.args.p_resolved_domain_provenance).toBe(
        'job_link_hint'
      );
    }

    // 2b. A recruiting domain miss allows one search for the full saved name.
    for (const displayName of ['Spotify', 'Spotify GmbH']) {
      const searchUrl = `https://api.logo.dev/v2/search?q=${encodeURIComponent(displayName)}&limit=5&method=match`;
      const seenUrls: string[] = [];
      const { supabase, calls } = createFakeSupabase({
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 1,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: null,
          domain_provenance: null,
          display_name: displayName,
          normalized_name: displayName.toLowerCase(),
          logo_object_path: null,
          logo_provider: null,
          logo_etag: null,
          logo_verified_at: null,
          attempt_count: 0,
          candidates: [],
          hint_domains: [],
          listing_links: ['https://www.lifeatspotify.com/jobs/backend-engineer'],
        },
      });
      const res = createMockResponse();
      await handleResolveCompanyLogo(
        createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }),
        res,
        {
          supabase,
          env,
          fetchImpl: async (input) => {
            const url = String(input);
            seenUrls.push(url);
            if (url === 'https://api.logo.dev/v2/brands/logo?domain=lifeatspotify.com') {
              return new Response(JSON.stringify({ data: { status: 'not_found' } }), { status: 404 });
            }
            if (url === searchUrl) {
              return new Response(
                JSON.stringify({ data: [{ name: 'Spotify', domain: 'spotify.com' }] }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (url === 'https://api.logo.dev/v2/brands/logo?domain=spotify.com') {
              return new Response(
                JSON.stringify({
                  metadata: { resolution: { type: 'domain', method: 'direct', value: 'spotify.com' } },
                  data: { status: 'ready', url: 'https://img.logo.dev/assets/sp2', etag: 'esp2' },
                }),
                { status: 200, headers: { 'Content-Type': 'application/json' } }
              );
            }
            if (url === 'https://img.logo.dev/assets/sp2') {
              return new Response(new Uint8Array(pngBytes), { status: 200, headers: { 'Content-Type': 'image/png' } });
            }
            throw new Error(`Unexpected URL: ${url}`);
          },
        }
      );

      expect(res.result.statusCode).toBe(200);
      expect(res.result.body).toMatchObject({
        outcome: 'ready',
        websiteDomain: 'spotify.com',
        domainProvenance: 'provider_exact',
      });
      expect(seenUrls).toEqual([
        'https://api.logo.dev/v2/brands/logo?domain=lifeatspotify.com',
        searchUrl,
        'https://api.logo.dev/v2/brands/logo?domain=spotify.com',
        'https://img.logo.dev/assets/sp2',
      ]);
      expect(calls.rpcs.filter((r) => r.fn === 'reserve_company_logo_followup')).toHaveLength(2);
      expect(calls.rpcs.find((r) => r.fn === 'commit_company_logo_resolution')?.args.p_resolved_domain_provenance).toBe(
        'provider_exact'
      );
    }

    // 2c. Reaching local monthly cap on the 2nd budget slot releases deferred without persisting pause_until
    {
      const { supabase, calls } = createFakeSupabase({
        budgetRow: {
          allowed: false,
          retry_at: '2027-01-01T00:00:00Z',
          pause_reason: 'credits_exhausted',
        },
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 1,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: null,
          domain_provenance: null,
          display_name: 'Zalando',
          normalized_name: 'zalando',
          logo_object_path: null,
          logo_provider: null,
          logo_etag: null,
          logo_verified_at: null,
          attempt_count: 0,
          candidates: [],
          hint_domains: [],
          listing_links: [],
        },
      });
      const res = createMockResponse();
      await handleResolveCompanyLogo(
        createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }),
        res,
        {
          supabase,
          env,
          now: () => new Date('2026-12-20T10:00:00Z'),
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ data: [{ name: 'Zalando', domain: 'zalando.de' }] }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            ),
        }
      );

      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('deferred');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_error_code).toBe('provider_budget_exhausted');
      expect(rel?.args.p_pause_provider_reason).toBeNull();
      expect(rel?.args.p_pause_until).toBeNull();
      expect(rel?.args.p_retry_after_seconds).toBeGreaterThan(0);
    }

    // 3. Homonym (Mercury) -> multiple matches -> released as ambiguous with bounded {name, domain} candidates, no logo download
    {
      const seenUrls: string[] = [];
      const { supabase, calls } = createFakeSupabase({
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 1,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: null,
          domain_provenance: null,
          display_name: 'Mercury',
          normalized_name: 'mercury',
          logo_object_path: null,
          logo_provider: null,
          logo_etag: null,
          logo_verified_at: null,
          attempt_count: 0,
          candidates: [],
          hint_domains: [],
          listing_links: [],
        },
      });
      const res = createMockResponse();
      await handleResolveCompanyLogo(
        createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }),
        res,
        {
          supabase,
          env,
          fetchImpl: async (input) => {
            seenUrls.push(String(input));
            return new Response(
              JSON.stringify({
                data: [
                  { name: 'Mercury', domain: 'mercury.com', logo_url: 'https://img.logo.dev/mercury.com' },
                  { name: 'Mercury', domain: 'mercury.co.uk', logo_url: 'https://img.logo.dev/mercury.co.uk' },
                ],
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          },
        }
      );

      expect(res.result.statusCode).toBe(200);
      expect(res.result.body).toEqual({
        outcome: 'ambiguous',
        revision: 2,
        candidates: [
          { name: 'Mercury', domain: 'mercury.com' },
          { name: 'Mercury', domain: 'mercury.co.uk' },
        ],
      });
      expect(seenUrls).toEqual(['https://api.logo.dev/v2/search?q=Mercury&limit=5&method=match']);
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_outcome).toBe('ambiguous');
      expect(rel?.args.p_candidates).toEqual([
        { name: 'Mercury', domain: 'mercury.com' },
        { name: 'Mercury', domain: 'mercury.co.uk' },
      ]);
    }

    // 4. Empty search -> missing with 30-day suppression
    {
      const { supabase, calls } = createFakeSupabase({
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 1,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: null,
          domain_provenance: null,
          display_name: 'Kleine Bäckerei Nord',
          normalized_name: 'kleine bäckerei nord',
          logo_object_path: null,
          logo_provider: null,
          logo_etag: null,
          logo_verified_at: null,
          attempt_count: 0,
          candidates: [],
          hint_domains: [],
          listing_links: [],
        },
      });
      const res = createMockResponse();
      await handleResolveCompanyLogo(
        createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }),
        res,
        {
          supabase,
          env,
          fetchImpl: async () => new Response(JSON.stringify({ data: [] }), { status: 200 }),
        }
      );
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('missing');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_outcome).toBe('missing');
      expect(rel?.args.p_error_code).toBe('search_no_results');
      expect(rel?.args.p_count_provider_call).toBe(true);
    }

    // 5. Contact info in company display name -> ZERO outbound calls, released as missing without billing
    {
      let fetchCalled = false;
      const { supabase, calls } = createFakeSupabase({
        claimRow: {
          status: 'claimed',
          outcome: 'pending',
          company_revision: 1,
          claim_token: CLAIM_TOKEN,
          claim_expires_at: '2026-12-20T10:00:30Z',
          retry_at: null,
          website_domain: null,
          domain_provenance: null,
          display_name: 'Recruiter hr@secret.example +49 30 9876543',
          normalized_name: 'recruiter hr@secret.example +49 30 9876543',
          logo_object_path: null,
          logo_provider: null,
          logo_etag: null,
          logo_verified_at: null,
          attempt_count: 0,
          candidates: [],
          hint_domains: [],
          listing_links: [],
        },
      });
      const res = createMockResponse();
      await handleResolveCompanyLogo(
        createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }),
        res,
        {
          supabase,
          env,
          fetchImpl: async () => {
            fetchCalled = true;
            throw new Error('Unsafe company name must never leave server');
          },
        }
      );
      expect(fetchCalled).toBe(false);
      expect(res.result.statusCode).toBe(200);
      expect(res.result.body.outcome).toBe('missing');
      const rel = calls.rpcs.find((r) => r.fn === 'release_company_logo_claim');
      expect(rel?.args.p_error_code).toBe('unsafe_search_query');
      expect(rel?.args.p_count_provider_call).toBe(false);
    }
  });
});

test.describe('#122 company logo API controls', () => {
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== 'chromium', 'API checks run once'));

  test('search sends zero requests when preferences fail and drops results from an older revision', async () => {
    const env = { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY };
    for (const scenario of ['unreadable', 'redirect', 'late_result'] as const) {
      const preference = {
        preferenceError: scenario === 'unreadable' ? { message: 'unavailable' } : null,
        preferenceRow: { automatic_lookup_enabled: true, revision: 1 },
      };
      const { supabase, calls } = createFakeSupabase(preference);
      let providerCalls = 0;
      const res = createMockResponse();
      await handleSearchCompanyLogos(createMockRequest(), res, {
        supabase,
        env,
        fetchImpl: async () => {
          providerCalls += 1;
          preference.preferenceRow = { automatic_lookup_enabled: true, revision: 3 };
          if (scenario === 'redirect') return new Response(null, {
            status: 302, headers: { Location: 'https://api.logo.dev/v2/search?q=Zalando' },
          });
          return Response.json({ data: [{ name: 'Zalando', domain: 'zalando.de' }] });
        },
      });
      expect(res.result.body).toEqual({ outcome: 'disabled', candidates: [] });
      expect(providerCalls).toBe(scenario === 'unreadable' ? 0 : 1);
      expect(calls.rpcs.filter(call => call.fn === 'finish_company_logo_provider_call')).toHaveLength(providerCalls);
    }
  });

  test('resolution with an unsettled claim never returns provider candidates', async () => {
    const { supabase } = createFakeSupabase({ releaseError: { message: 'preference read failed' } });
    const res = createMockResponse();
    await handleResolveCompanyLogo(createMockRequest({ body: { companyId: COMPANY_ID, expectedRevision: 1 } }), res, {
      supabase,
      env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
      fetchImpl: async () => Response.json({ data: [
        { name: 'Zalando', domain: 'zalando.de' }, { name: 'Zalando', domain: 'zalando.com' },
      ] }),
    });
    expect(res.result.body).toEqual({ outcome: 'deferred', revision: 1 });
  });

  test('save accepts a verified owner, scopes the write and rejects stale, foreign and unauthenticated requests', async () => {
    const requests: Record<string, unknown>[] = [];
    const { supabase } = createFakeSupabase();
    supabase.rpc = async (_: string, args: Record<string, unknown>) => {
      requests.push(args);
      if (args.p_company_id !== COMPANY_ID) return { data: null, error: { code: 'P0002' } };
      if (args.p_expected_revision !== 1) return { data: null, error: { code: '40001' } };
      return { data: [{ id: COMPANY_ID, logo_mode: args.p_mode, revision: 2 }], error: null };
    };
    const payload = { companyId: COMPANY_ID, expectedRevision: 1, mode: 'generated', userId: 'ignored' };
    for (const [headers, body, status] of [
      [{ authorization: '' }, payload, 401],
      [{ authorization: 'Bearer ct_live_test' }, payload, 401],
      [{ origin: 'https://other.invalid' }, payload, 403],
      [{}, { ...payload, mode: 'uploaded' }, 400],
      [{}, { ...payload, companyId: USER_A }, 404],
      [{}, { ...payload, expectedRevision: 5 }, 409],
      [{}, payload, 200],
    ] as const) {
      const res = createMockResponse();
      await handleSaveCompanyLogo(createMockRequest({ headers, body }), res, { supabase, env: {} });
      expect(res.result.statusCode).toBe(status);
      expect(res.result.headers['cache-control']).toContain('no-store');
      if (status === 200) expect(res.result.body.company).toMatchObject({ logo_mode: 'generated', revision: 2 });
    }
    expect(requests).toHaveLength(3);
    expect(requests.every(args => args.p_user_id === USER_A)).toBe(true);
  });
});

test.describe('#142 Logo.dev provider comparison', () => {
  const de = { name: 'Nebelfink', domain: 'nebelfink.de' };
  const com = { name: 'Nebelfink', domain: 'nebelfink.com' };
  const suffixVariants = [
    'Nebelfink GmbH',
    'Nebelfink, A.G.',
    'Nebelfink (GmbH & Co. KG)',
    'Nebelfink G.m.b.H. & Co. K.G.',
    'Nebelfink GmbH&Co.KG',
    'Nebelfink KGaA',
    'Nebelfink KG',
    'Nebelfink SE',
    'Nebelfink UG (haftungsbeschränkt)',
    'Nebelfink OHG',
    'Nebelfink GbR',
  ];

  for (const name of suffixVariants) {
    test('compares ' + name + ' against a distinctive brand and preserves the outgoing name', ({}, testInfo) => {
      test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
      expect(sanitizeServerCompanySearchName(name)).toEqual({ ok: true, query: name });
      expect(sanitizeCompanySearchName(name)).toEqual({ ok: true, query: name });
      expect(evaluateAutomaticSearchResult(name, [de])).toMatchObject({
        kind: 'matched', domain: 'nebelfink.de', provenance: 'provider_exact',
      });
    });
  }

  test('still rejects sentence breaks before a trailing legal form', ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    for (const name of ['Great. GmbH & Co. KG', 'Call tomorrow! G.m.b.H. & Co. K.G.']) {
      const expected = { ok: false, error: 'pasted_notes' };
      expect(sanitizeServerCompanySearchName(name)).toEqual(expected);
      expect(sanitizeCompanySearchName(name)).toEqual(expected);
    }
  });

  test('matches German names against transliterated and internationalized domains', ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    for (const host of ['aehrenfink.de', 'ährenfink.de']) {
      const domain = new URL('https://' + host).hostname;
      expect(evaluateAutomaticSearchResult('Ährenfink GmbH', [{ name: 'Ährenfink', domain }]))
        .toMatchObject({ kind: 'matched', domain });
    }
  });

  test('explicit search returns ranked suggestions without downloading or persisting them', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const { supabase, calls } = createFakeSupabase();
    const res = createMockResponse();
    const alias = { name: 'Quellwind', domain: 'quellwind.de' };
    const initials = { name: 'NA', domain: 'na.de' };
    const query = 'Nebelfink Anlagen (Quellwind) GmbH';
    const requests: string[] = [];
    await handleSearchCompanyLogos(createMockRequest({ body: { query } }), res, {
      supabase, env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
      fetchImpl: async (input) => {
        requests.push(String(input));
        return Response.json({ data: [initials, { ...alias, logo_url: 'https://img.logo.dev/quellwind.de' }, de] });
      },
    });
    expect(res.result.body).toEqual({ outcome: 'candidates', query, candidates: [alias, de, initials] });
    expect(requests).toHaveLength(1);
    expect(new URL(requests[0]).searchParams.get('q')).toBe(query);
    expect(calls.writesToTables).toEqual([]);
    expect(calls.uploads).toEqual([]);
  });

  test('keeps legal-form collisions, mismatches and competing regions for review', ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    for (const [name, candidates] of [
      ['Nebelfink GmbH', [com, de]],
      ['Nebelfink GmbH', [{ name: 'Nebelfink AG', domain: de.domain }]],
      ['Nebelfink GmbH', [{ name: 'Nebelfink', domain: 'nebelfink-payments.de' }]],
      ['Nebelfink GmbH', [{ name: 'Nebelfink', domain: 'unrelatedbrand.de' }]],
      ['Nebelfink GmbH Service', [de]],
      ['GmbH & Co. KG', [{ name: 'KG', domain: 'kg.de' }]],
      ['Services GmbH', [{ name: 'Services', domain: 'services.de' }]],
      ['NF AG', [{ name: 'NF', domain: 'nf.de' }]],
    ] as const) {
      expect(evaluateAutomaticSearchResult(name, candidates), name).toMatchObject({ kind: 'ambiguous' });
    }
    const subsidiary = { name: 'Nebelfink Payments', domain: 'nebelfinkpayments.de' };
    expect(evaluateAutomaticSearchResult('Nebelfink GmbH', [subsidiary, de, com], {
      unvalidatedAgentDomains: ['nebelfink.de'],
    })).toMatchObject({ kind: 'matched', domain: de.domain, provenance: 'agent_hint' });
    expect(evaluateAutomaticSearchResult('Nebelfink GmbH', [de], {
      unvalidatedListingDomains: ['nebelfink.com'],
    })).toMatchObject({
      kind: 'ambiguous',
      candidates: [de, { name: 'Nebelfink GmbH', domain: 'nebelfink.com' }],
    });
    const exact = { name: 'Nebelfink GmbH', domain: de.domain };
    expect(evaluateAutomaticSearchResult('Nebelfink GmbH', [com, exact])).toMatchObject({
      kind: 'exact', domain: exact.domain,
    });
    expect(evaluateAutomaticSearchResult('Nebelfink GmbH', [
      de, { ...de, domain: 'careers.nebelfink.de' },
    ])).toMatchObject({ kind: 'matched', domain: de.domain });
  });

  test('ranks aliases, whole-word shortened brands and initials without treating rank as evidence', ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const misleading = { name: 'Nebel', domain: 'nebel.de' };
    const initials = { name: 'NAA', domain: 'naa.de' };
    const alias = { name: 'Quellwind', domain: 'quellwind.de' };
    const displayName = 'Nebelfink Antrieb Anlagen (Quellwind) GmbH';
    expect(evaluateAutomaticSearchResult(displayName, [misleading, initials, de, alias])).toEqual({
      kind: 'ambiguous', candidates: [alias, de, initials, misleading],
    });
    expect(evaluateAutomaticSearchResult(displayName, [alias], {
      unvalidatedListingDomains: [alias.domain],
    })).toMatchObject({ kind: 'matched', domain: alias.domain, provenance: 'job_link_hint' });
    expect(evaluateAutomaticSearchResult(displayName, [alias], {
      unvalidatedAgentDomains: ['quellwind.com'], unvalidatedListingDomains: [alias.domain],
    })).toMatchObject({ kind: 'ambiguous' });
    expect(evaluateAutomaticSearchResult(displayName, [{ ...alias, domain: 'unrelatedbrand.de' }], {
      unvalidatedAgentDomains: ['unrelatedbrand.de'],
    })).toMatchObject({ kind: 'ambiguous' });
    expect(evaluateAutomaticSearchResult(displayName, [initials], {
      unvalidatedListingDomains: [initials.domain],
    })).toMatchObject({ kind: 'ambiguous' });
    expect(evaluateAutomaticSearchResult('Nebelfink Payments GmbH', [de], {
      unvalidatedAgentDomains: [de.domain],
    })).toMatchObject({ kind: 'ambiguous', candidates: [de] });
  });

  test('ranks aliases in any position, a single-word main brand, and partial abbreviations', ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const alias = { name: 'Quellwind', domain: 'quellwind.de' };
    const other = { name: 'Andere Marke', domain: 'anderemarke.de' };
    const abbreviation = { name: 'Nebel Anl', domain: 'nebelanl.de' };
    for (const displayName of ['Nebelfink (Quellwind) Anlagen GmbH', '(Quellwind) Nebelfink Anlagen GmbH']) {
      expect(evaluateAutomaticSearchResult(displayName, [other, abbreviation, alias])).toEqual({
        kind: 'ambiguous', candidates: [alias, abbreviation, other],
      });
      expect(evaluateAutomaticSearchResult(displayName, [abbreviation], {
        unvalidatedAgentDomains: [abbreviation.domain],
      })).toMatchObject({ kind: 'ambiguous' });
    }
    expect(evaluateAutomaticSearchResult('Nebelfink (Deutschland) GmbH', [other, de])).toEqual({
      kind: 'ambiguous', candidates: [de, other],
    });
  });

  test('requires review for a corroborated alias with a conflicting legal form and a plausible competing listing domain', ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const alias = { name: 'Quellwind AG', domain: 'quellwind.de' };
    expect(evaluateAutomaticSearchResult('Nebelfink (Quellwind) Anlagen GmbH', [alias], {
      unvalidatedAgentDomains: [alias.domain],
    })).toMatchObject({ kind: 'ambiguous', candidates: [alias] });
    expect(evaluateAutomaticSearchResult('Nebelfink G.m.b.H.', [{ ...de, name: 'Nebelfink G.m.b.H.' }], {
      unvalidatedListingDomains: [com.domain],
    })).toMatchObject({ kind: 'ambiguous' });
    expect(evaluateAutomaticSearchResult('Nebelfink', [de], {
      unvalidatedListingDomains: ['jobboard-portal.de'],
    })).toMatchObject({ kind: 'exact', domain: de.domain });
  });

  test('keeps competing country domains for review after a validated listing logo miss', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    for (const candidateName of ['Nebelfink', 'Nebelfink GmbH']) {
      const displayName = 'Nebelfink GmbH';
      const { supabase, calls } = createFakeSupabase({ claimRow: {
        status: 'claimed', outcome: 'pending', company_revision: 1, claim_token: CLAIM_TOKEN,
        display_name: displayName, hint_domains: [], listing_links: ['https://nebelfink.com/jobs/42'],
      } });
      const res = createMockResponse();
      const requests: string[] = [];
      await handleResolveCompanyLogo(createMockRequest({ body: {
        companyId: COMPANY_ID, expectedRevision: 1,
      } }), res, {
        supabase,
        rateLimiter: createSlidingWindowRateLimiter(),
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          requests.push(url.pathname + url.search);
          if (url.searchParams.get('domain') === com.domain) return new Response(null, { status: 404 });
          if (url.pathname === '/v2/search') {
            return Response.json({ data: [{ name: candidateName, domain: de.domain }] });
          }
          throw new Error('Unexpected artwork request for competing domain');
        },
      });
      const candidates = [
        { name: candidateName, domain: de.domain },
        { name: displayName, domain: com.domain },
      ];
      expect(res.result.body).toMatchObject({ outcome: 'ambiguous', candidates });
      expect(requests).toEqual([
        '/v2/brands/logo?domain=nebelfink.com',
        '/v2/search?q=Nebelfink%20GmbH&limit=5&method=match',
      ]);
      expect(calls.rpcs.find(({ fn }) => fn === 'release_company_logo_claim')?.args.p_candidates).toEqual(candidates);
      expect(calls.uploads).toEqual([]);
    }
  });

  test('reuses stored ambiguity and applies the same matching and metadata checks on explicit resolution retry', async ({}, testInfo) => {
    test.skip(testInfo.project.name !== 'chromium', 'Unit checks run once');
    const env = { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY };
    const displayName = 'Nebelfink G.m.b.H. & Co. K.G.';
    const noise = { name: 'Different Employer', domain: 'differentemployer.de' };
    const claimRow = {
      company_revision: 1, claim_token: CLAIM_TOKEN, display_name: displayName,
      hint_domains: [], listing_links: ['https://linkedin.com/jobs/view/12345'],
    };
    for (const intent of ['automatic', 'refresh']) {
      const { supabase, calls } = createFakeSupabase({
        claimRow: { ...claimRow, status: 'done', outcome: 'ambiguous', candidates: [noise, de, com] },
      });
      const res = createMockResponse();
      const fetchImpl = async () => { throw new Error('Stored candidates must not call Logo.dev'); };
      await handleResolveCompanyLogo(createMockRequest({ body: {
        companyId: COMPANY_ID, expectedRevision: 1, ...(intent === 'refresh' ? { intent } : {}),
      } }), res, { supabase, env, fetchImpl });
      expect(res.result.body).toEqual({ outcome: 'ambiguous', revision: 1, candidates: [de, com, noise] });
      expect(calls.rpcs.map(({ fn }) => fn)).toEqual([
        intent === 'refresh' ? 'retry_company_logo_resolution' : 'claim_company_logo_resolution',
      ]);
    }

    const png = await makePngBuffer();
    for (const metadataDomain of [de.domain, com.domain]) {
      const { supabase, calls } = createFakeSupabase({
        claimRow: { ...claimRow, status: 'claimed', outcome: 'pending' },
      });
      const res = createMockResponse();
      const requests: string[] = [];
      await handleResolveCompanyLogo(createMockRequest({ body: {
        companyId: COMPANY_ID, expectedRevision: 1, intent: 'refresh',
      } }), res, {
        supabase, env,
        fetchImpl: async (input) => {
          const url = new URL(String(input));
          requests.push(url.pathname);
          if (url.pathname === '/v2/search') {
            expect(url.searchParams.get('q')).toBe(displayName);
            expect(url.searchParams.get('limit')).toBe('5');
            return Response.json({ data: [noise, de] });
          }
          if (url.pathname === '/v2/brands/logo') {
            expect(url.searchParams.get('domain')).toBe(de.domain);
            return Response.json({
              metadata: { resolution: { type: 'domain', method: 'direct', value: metadataDomain } },
              data: { status: 'ready', url: 'https://img.logo.dev/assets/nebelfink', etag: 'etag' },
            });
          }
          return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } });
        },
      });
      expect(calls.rpcs[0]).toMatchObject({
        fn: 'retry_company_logo_resolution', args: { p_monthly_call_limit: 250 },
      });
      expect(calls.rpcs.filter(({ fn }) => fn === 'reserve_company_logo_followup')).toHaveLength(1);
      expect(calls.writesToTables).toEqual([]);
      if (metadataDomain === de.domain) {
        expect(res.result.body).toMatchObject({ outcome: 'ready', websiteDomain: de.domain });
        expect(requests).toEqual(['/v2/search', '/v2/brands/logo', '/assets/nebelfink']);
        expect(calls.uploads).toHaveLength(1);
      } else {
        expect(res.result.body).toMatchObject({ outcome: 'deferred' });
        expect(requests).toEqual(['/v2/search', '/v2/brands/logo']);
        expect(calls.uploads).toHaveLength(0);
        expect(calls.rpcs.some(({ fn }) => fn === 'commit_company_logo_resolution')).toBe(false);
      }
    }
  });
});

test('reserved example domains cannot become websites, queries, listing hints or search candidates', () => {
  for (const host of ['example.com', 'example.net', 'example.org', 'rollout-miss-127.example.org']) {
    expect(normalizeCompanyWebsite('https://WWW.' + host + './careers').ok).toBe(false);
    expect(isAllowedPublicLookupDomain(host)).toBe(false);
    expect(prepareExplicitSearchInput(host).ok).toBe(false);
    expect(prepareServerExplicitSearchQuery(host).ok).toBe(false);
    expect(extractListingRegistrableDomain('https://' + host + '/jobs')).toBeNull();
    expect(sanitizeProviderSearchCandidates([{ name: 'Example', domain: host }])).toEqual([]);
  }
  expect(isAllowedPublicLookupDomain('myexample.com')).toBe(true);
});

for (const mode of ['explicit', 'automatic', 'refresh', 'artwork'] as const) {
  test(mode + ' keeps the budget reservation when a dispatched Logo.dev call times out', async () => {
    const { supabase, calls } = createFakeSupabase(mode === 'artwork' ? {
      claimRow: {
        status: 'claimed', company_revision: 1, claim_token: CLAIM_TOKEN,
        website_domain: 'zalando.com', domain_provenance: 'user_confirmed',
      },
    } : {});
    const res = createMockResponse();
    const urls: string[] = [];
    const deps = {
      supabase, providerTimeoutMs: 30, rateLimiter: createSlidingWindowRateLimiter(),
      env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
      fetchImpl: async (url: RequestInfo | URL) => {
        urls.push(String(url));
        return new Promise<Response>(() => {});
      },
    };
    if (mode === 'explicit') {
      await handleSearchCompanyLogos(createMockRequest(), res, deps);
    } else {
      await handleResolveCompanyLogo(createMockRequest({ body: {
        companyId: COMPANY_ID, expectedRevision: 1, ...(mode === 'refresh' ? { intent: 'refresh' } : {}),
      } }), res, deps);
    }
    expect(res.result.body.outcome).toBe('deferred');
    expect(urls).toHaveLength(1);
    expect(new URL(urls[0]).pathname).toBe(mode === 'artwork' ? '/v2/brands/logo' : '/v2/search');
    const rpc = mode === 'explicit' ? 'finish_company_logo_provider_call' : 'release_company_logo_claim';
    const settlements = calls.rpcs.filter(c => c.fn === rpc);
    expect(settlements).toHaveLength(1);
    expect(settlements[0].args.p_count_provider_call).toBe(true);
    if (mode !== 'explicit') {
      expect(settlements[0].args.p_error_code).toBe('provider_timeout');
      expect(res.result.body.retryAt).toBe('2027-01-19T10:00:00Z');
    }
    expect(calls.uploads).toEqual([]);
  });
}

test('#143 a timeout while awaiting the final claim guard refunds the undispatched call', async () => {
  const { supabase, calls } = createFakeSupabase();
  const originalRpc = supabase.rpc.bind(supabase);
  let allowDispatch!: (value: { data: boolean; error: null }) => void;
  const guard = new Promise((resolve) => { allowDispatch = resolve; });
  supabase.rpc = (fn: string, args: Record<string, unknown>) =>
    fn === 'can_continue_company_logo_resolution' ? guard : originalRpc(fn, args);
  const res = createMockResponse();
  const requests: string[] = [];
  const warn = mock.method(console, 'warn', (_message: string) => {});
  try {
    await handleResolveCompanyLogo(createMockRequest({ body: {
      companyId: COMPANY_ID, expectedRevision: 1,
    } }), res, {
      supabase, providerTimeoutMs: 30, rateLimiter: createSlidingWindowRateLimiter(),
      env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
      fetchImpl: async (url) => {
        requests.push(String(url));
        return Response.json([]);
      },
    });
    expect(warn.mock.calls.map(({ arguments: [message] }) => JSON.parse(message))).toEqual([{
      event: 'company_logo_dispatch_check_timeout', stage: 'brand_search',
      timeoutMs: 30, elapsedMs: expect.any(Number),
    }]);
  } finally {
    allowDispatch({ data: true, error: null });
    warn.mock.restore();
  }
  await Promise.resolve();
  expect(requests).toEqual([]);
  expect(res.result.body.outcome).toBe('deferred');
  const releases = calls.rpcs.filter(({ fn }) => fn === 'release_company_logo_claim');
  expect(releases).toHaveLength(1);
  expect(releases[0].args).toMatchObject({ p_error_code: 'provider_timeout', p_count_provider_call: false });
});

for (const mode of ['automatic search', 'artwork', 'artwork after a search'] as const) {
  for (const dispatched of [false, true]) {
    test(`${mode} releases a client disconnect with dispatched=${dispatched}`, async () => {
      const { supabase, calls } = createFakeSupabase(mode === 'artwork' ? {
        claimRow: {
          status: 'claimed', company_revision: 1, claim_token: CLAIM_TOKEN,
          website_domain: 'zalando.com', domain_provenance: 'user_confirmed',
        },
      } : {});
      const res = createMockResponse();
      const connection = new EventEmitter();
      res.once = connection.once.bind(connection);
      res.off = connection.off.bind(connection);

      const originalRpc = supabase.rpc.bind(supabase);
      const afterSearch = mode === 'artwork after a search';
      const priorRequests = afterSearch ? 1 : 0;
      let requests = 0;
      supabase.rpc = (fn: string, args: Record<string, unknown>) => {
        if (!dispatched && fn === 'can_continue_company_logo_resolution' && requests === priorRequests) {
          connection.emit('close');
        }
        return originalRpc(fn, args);
      };
      await handleResolveCompanyLogo(createMockRequest({ body: {
        companyId: COMPANY_ID, expectedRevision: 1,
      } }), res, {
        supabase, rateLimiter: createSlidingWindowRateLimiter(),
        env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
        fetchImpl: async () => {
          requests++;
          if (afterSearch && requests === 1) {
            return Response.json({ data: [{ name: 'Zalando', domain: 'zalando.com' }] });
          }
          connection.emit('close');
          return new Promise<Response>(() => {});
        },
      });

      expect(requests).toBe(priorRequests + Number(dispatched));
      const releases = calls.rpcs.filter(({ fn }) => fn === 'release_company_logo_claim');
      expect(releases).toHaveLength(1);
      expect(releases[0].args).toMatchObject({
        p_error_code: 'client_disconnected', p_count_provider_call: afterSearch || dispatched,
        p_retry_after_seconds: null,
      });
      const refunds = calls.rpcs.filter(({ fn }) => fn === 'finish_company_logo_provider_call');
      expect(refunds.map(({ args }) => args.p_count_provider_call)).toEqual(afterSearch && !dispatched ? [false] : []);
      expect(calls.uploads).toEqual([]);
      expect(connection.listenerCount('close')).toBe(0);
    });
  }
}

test('#143 a dispatched explicit search aborts on a client disconnect and settles once', async () => {
  const { supabase, calls } = createFakeSupabase();
  const res = createMockResponse();
  const connection = new EventEmitter();
  res.once = connection.once.bind(connection);
  res.off = connection.off.bind(connection);
  let upstreamSignal: AbortSignal | undefined;
  await handleSearchCompanyLogos(createMockRequest(), res, {
    supabase, rateLimiter: createSlidingWindowRateLimiter(),
    env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
    fetchImpl: (_url, init) => {
      upstreamSignal = init?.signal ?? undefined;
      connection.emit('close');
      return new Promise<Response>(() => {});
    },
  });
  expect(upstreamSignal?.aborted).toBe(true);
  expect(res.result.body).toEqual({ outcome: 'deferred', candidates: [] });
  const settlements = calls.rpcs.filter(({ fn }) => fn === 'finish_company_logo_provider_call');
  expect(settlements).toHaveLength(1);
  expect(settlements[0].args.p_count_provider_call).toBe(true);
  expect(connection.listenerCount('close')).toBe(0);
});

test('#143 exhausted monthly budget preserves the UTC retry date without sending a request', async () => {
  const retry_at = '2027-01-01T00:00:00.000Z';
  const { supabase, calls } = createFakeSupabase({
    budgetRow: { allowed: false, retry_at, pause_reason: 'credits_exhausted' },
  });
  const res = createMockResponse();
  let requests = 0;
  await handleSearchCompanyLogos(createMockRequest(), res, {
    supabase, rateLimiter: createSlidingWindowRateLimiter(),
    env: { COMPANY_LOGOS_LOOKUP_ENABLED: 'true', LOGO_DEV_SECRET_KEY: SECRET_KEY },
    now: () => new Date('2026-12-31T23:59:50.000Z'),
    fetchImpl: async () => { requests++; return Response.json([]); },
  });
  expect(requests).toBe(0);
  expect(res.result.body).toEqual({ outcome: 'deferred', candidates: [], retryAt: retry_at });
  expect(calls.rpcs).toEqual([{
    fn: 'reserve_company_logo_provider_call',
    args: { p_provider: 'logo_dev', p_monthly_call_limit: 250, p_now: '2026-12-31T23:59:50.000Z' },
  }]);
});
