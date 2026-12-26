import { isReservedExampleDomain } from '../../../src/lib/companyDomain.js';
import { parse as parseDomain } from 'tldts';
import {
  LogoImageError,
  MAX_LOGO_INPUT_BYTES,
  readBoundedResponseBytes,
} from './image.js';
import {
  MAX_SEARCH_CANDIDATES,
  sanitizeProviderSearchCandidates,
  type CompanyLogoCandidate,
} from './search.js';

export const LOGO_DEV_REQUEST_TIMEOUT_MS = 10_000;
export const LOGO_DEV_API_ORIGIN = 'https://api.logo.dev';

const TRUSTED_LOGO_DEV_DOWNLOAD_HOSTS = new Set<string>([
  'img.logo.dev',
  'cdn.logo.dev',
]);

const ASCII_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const NON_PUBLIC_TLDS = new Set<string>([
  'localhost',
  'local',
  'internal',
  'lan',
  'localdomain',
  'intranet',
  'corp',
  'private',
  'home',
  'arpa',
  'example',
  'invalid',
  'test',
]);

export const SHARED_HIRING_DOMAINS = new Set<string>([
  'linkedin.com',
  'lnkd.in',
  'indeed.com',
  'indeed.de',
  'indeed.co.uk',
  'indeed.fr',
  'indeed.at',
  'indeed.ch',
  'indeed.nl',
  'indeed.ca',
  'indeed.es',
  'indeed.it',
  'indeed.com.au',
  'indeed.co.jp',
  'indeed.co.in',
  'indeed.com.br',
  'indeed.com.mx',
  'indeed.be',
  'indeed.ie',
  'indeed.pl',
  'indeed.se',
  'indeed.dk',
  'indeed.no',
  'indeed.fi',
  'indeed.pt',
  'indeed.sg',
  'indeed.nz',
  'indeed.hk',
  'stepstone.de',
  'stepstone.com',
  'stepstone.at',
  'stepstone.be',
  'stepstone.nl',
  'stepstone.fr',
  'stepstone.co.uk',
  'stepstone.ie',
  'greenhouse.io',
  'lever.co',
  'workday.com',
  'myworkdayjobs.com',
  'myworkdaysite.com',
]);

/**
 * Re-validates that a stored Company domain is a clean public domain before
 * ever issuing an outbound provider request.
 */
export function isAllowedPublicLookupDomain(domain: string | null | undefined): domain is string {
  if (!domain || typeof domain !== 'string') return false;
  const normalized = domain.trim().toLowerCase();
  if (!normalized || normalized !== domain || normalized.length > 253) return false;
  if (!ASCII_HOSTNAME_RE.test(normalized)) return false;

  const labels = normalized.split('.');
  const lastLabel = labels[labels.length - 1];
  if (NON_PUBLIC_TLDS.has(lastLabel) || isReservedExampleDomain(normalized)) return false;

  const parsed = parseDomain(normalized, { allowPrivateDomains: false });
  if (parsed.isIp || !parsed.isIcann || !parsed.domain || !parsed.publicSuffix) {
    return false;
  }
  if (SHARED_HIRING_DOMAINS.has(normalized) || SHARED_HIRING_DOMAINS.has(parsed.domain.toLowerCase())) {
    return false;
  }
  return true;
}

/**
 * Parses an optional local-only test fixture origin (e.g. http://127.0.0.1:4123)
 * used exclusively in vercel dev / E2E tests. Production HTTPS hosts are always
 * restricted to Logo.dev's documented origins.
 */
export function parseLocalTestFixtureOrigin(raw: string | undefined): URL | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost') return null;
    if (parsed.username || parsed.password) return null;
    return new URL(parsed.origin);
  } catch {
    return null;
  }
}

export function isTrustedLogoDevApiUrl(rawUrl: string, fixtureOrigin: URL | null): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password) return false;

  if (fixtureOrigin) {
    return parsed.origin === fixtureOrigin.origin;
  }

  return parsed.protocol === 'https:' && parsed.hostname === 'api.logo.dev' && parsed.port === '';
}

export function isTrustedLogoDevDownloadUrl(rawUrl: string, fixtureOrigin: URL | null): boolean {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }

  if (parsed.username || parsed.password) return false;

  if (fixtureOrigin) {
    return parsed.origin === fixtureOrigin.origin;
  }

  return (
    parsed.protocol === 'https:' &&
    parsed.port === '' &&
    TRUSTED_LOGO_DEV_DOWNLOAD_HOSTS.has(parsed.hostname.toLowerCase())
  );
}

export function parseRetryAfterSeconds(headerValue: string | null, nowMs: number = Date.now()): number | null {
  if (!headerValue) return null;
  const trimmed = headerValue.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 2_147_483_647) : null;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaSeconds = Math.ceil((parsedDateMs - nowMs) / 1000);
    return deltaSeconds > 0 ? Math.min(deltaSeconds, 2_147_483_647) : null;
  }

  return null;
}

export type LogoDevFetchResult =
  | {
      kind: 'downloaded';
      bytes: Buffer;
      etag: string | null;
    }
  | {
      kind: 'unchanged';
      etag: string;
    }
  | {
      kind: 'missing';
    }
  | {
      kind: 'indexing';
      retryAfterSeconds: number | null;
    }
  | {
      kind: 'rate_limited';
      retryAfterSeconds: number | null;
      providerCallBilled?: boolean;
    }
  | {
      kind: 'credits_exhausted';
    }
  | {
      kind: 'transient_error';
      errorCode: string;
      retryAfterSeconds?: number | null;
      providerCallBilled?: boolean;
    };

// A lost response does not mean the provider missed the request. Keep the
// reservation only if the outbound call passed the final privacy guard.
export function countLogoDevFailure(
  result: Extract<LogoDevFetchResult, { kind: 'transient_error' }>,
  dispatched: boolean
): boolean {
  return Boolean(result.providerCallBilled) ||
    (dispatched && ['provider_timeout', 'provider_cancelled', 'provider_network_error'].includes(result.errorCode));
}

export interface FetchLogoDevOptions {
  domain: string;
  secretKey: string;
  existingEtag?: string | null;
  hasExistingObject?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  fixtureOrigin?: URL | null;
  fetchImpl?: typeof fetch;
  isCheckingDispatch?: () => boolean;
  nowMs?: number;
}

type LogoDevRequestStage = 'brand_search' | 'logo_metadata' | 'image_download';

class ProviderRequestTimeout extends Error {}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function requestErrorCode(error: unknown, fallback: string): string {
  if (error instanceof ProviderRequestTimeout) return 'provider_timeout';
  return isAbortError(error) ? 'provider_cancelled' : fallback;
}

export async function withRequestTimeout<T>(
  timeoutMs: number,
  fn: (signal: AbortSignal) => Promise<T>,
  { stage, signal, isCheckingDispatch }: {
    stage?: LogoDevRequestStage;
    signal?: AbortSignal;
    isCheckingDispatch?: () => boolean;
  } = {}
): Promise<T> {
  const controller = new AbortController();
  const startedAt = performance.now();
  const cancel = () => controller.abort(new DOMException('Provider request cancelled', 'AbortError'));
  if (signal?.aborted) cancel();
  controller.signal.throwIfAborted();

  const aborted = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true });
  });
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(() => {
    if (stage) {
      console.warn(JSON.stringify({
        ...(isCheckingDispatch?.()
          ? { event: 'company_logo_dispatch_check_timeout' }
          : { event: 'company_logo_provider_timeout', provider: 'logo_dev' }),
        stage,
        elapsedMs: Math.round(performance.now() - startedAt),
        timeoutMs,
      }));
    }
    controller.abort(new ProviderRequestTimeout('Provider request timed out'));
  }, timeoutMs);

  try {
    const result = await Promise.race([fn(controller.signal), aborted]);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}

async function fetchWithTrustedRedirect(
  url: string,
  init: RequestInit,
  signal: AbortSignal,
  isAllowedUrl: (candidate: string) => boolean,
  fetchImpl: typeof fetch
): Promise<{ response: Response } | { errorCode: string }> {
  let currentUrl = url;

  for (let hop = 0; hop <= 1; hop += 1) {
    if (!isAllowedUrl(currentUrl)) {
      return { errorCode: 'untrusted_destination' };
    }

    let response: Response;
    try {
      response = await fetchImpl(currentUrl, {
        ...init,
        redirect: 'manual',
        signal,
      });
    } catch (error) {
      signal.throwIfAborted();
      return { errorCode: requestErrorCode(error, 'provider_network_error') };
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => {});
      if (!location || hop === 1) {
        return { errorCode: 'untrusted_redirect' };
      }
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).toString();
      } catch {
        return { errorCode: 'untrusted_redirect' };
      }
      if (!isAllowedUrl(nextUrl)) {
        return { errorCode: 'untrusted_redirect' };
      }
      // Never forward Authorization across redirects.
      const nextHeaders = new Headers(init.headers);
      nextHeaders.delete('authorization');
      init = { ...init, headers: nextHeaders };
      currentUrl = nextUrl;
      continue;
    }

    return { response };
  }

  return { errorCode: 'untrusted_redirect' };
}

interface LogoDevApiPayload {
  metadata?: {
    resolution?: { type?: string; value?: string; method?: string };
  };
  data?: {
    status?: string;
    url?: string | null;
    etag?: string | null;
  } | null;
}

/**
 * Fetches a brand logo for a confirmed public domain via Logo.dev's v2 server
 * download API (`GET /v2/brands/logo?domain=<domain>`). Sends only the domain
 * as lookup data, validates the temporary download URL against trusted provider
 * HTTPS hosts, rejects untrusted redirects, bounds response bytes and timeout,
 * retains ETag, and discards the temporary URL immediately.
 */
export async function fetchLogoFromLogoDev(options: FetchLogoDevOptions): Promise<LogoDevFetchResult> {
  const {
    domain,
    secretKey,
    existingEtag = null,
    hasExistingObject = false,
    timeoutMs = LOGO_DEV_REQUEST_TIMEOUT_MS,
    signal: requestSignal,
    fixtureOrigin = null,
    fetchImpl = fetch,
    isCheckingDispatch,
    nowMs = Date.now(),
  } = options;

  if (!isAllowedPublicLookupDomain(domain)) {
    return { kind: 'transient_error', errorCode: 'invalid_lookup_domain' };
  }

  const baseOrigin = fixtureOrigin ? fixtureOrigin.origin : LOGO_DEV_API_ORIGIN;
  const apiUrl = `${baseOrigin}/v2/brands/logo?domain=${encodeURIComponent(domain)}`;

  // Enforce the request deadline across both the API request and reading its JSON body.
  let apiStepResult:
    | { kind: 'parsed'; payload: LogoDevApiPayload; retryAfterSeconds: number | null }
    | { kind: 'done'; result: LogoDevFetchResult };
  try {
    apiStepResult = await withRequestTimeout(timeoutMs, async (signal) => {
      const apiCall = await fetchWithTrustedRedirect(
        apiUrl,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${secretKey}`,
            Accept: 'application/json',
          },
        },
        signal,
        (candidate) => isTrustedLogoDevApiUrl(candidate, fixtureOrigin),
        fetchImpl
      );

      if ('errorCode' in apiCall) {
        return { kind: 'done', result: { kind: 'transient_error', errorCode: apiCall.errorCode } };
      }

      const { response: apiResponse } = apiCall;
      const retryAfterSeconds = parseRetryAfterSeconds(apiResponse.headers.get('retry-after'), nowMs);

      if (apiResponse.status === 404) {
        await apiResponse.body?.cancel().catch(() => {});
        return { kind: 'done', result: { kind: 'missing' } };
      }
      if (apiResponse.status === 202) {
        await apiResponse.body?.cancel().catch(() => {});
        return { kind: 'done', result: { kind: 'indexing', retryAfterSeconds } };
      }
      if (apiResponse.status === 429) {
        await apiResponse.body?.cancel().catch(() => {});
        return { kind: 'done', result: { kind: 'rate_limited', retryAfterSeconds } };
      }
      if (apiResponse.status === 402) {
        await apiResponse.body?.cancel().catch(() => {});
        return { kind: 'done', result: { kind: 'credits_exhausted' } };
      }
      if (apiResponse.status === 401 || apiResponse.status === 403) {
        await apiResponse.body?.cancel().catch(() => {});
        return { kind: 'done', result: { kind: 'transient_error', errorCode: 'provider_auth_error' } };
      }
      if (!apiResponse.ok) {
        await apiResponse.body?.cancel().catch(() => {});
        return {
          kind: 'done',
          result: { kind: 'transient_error', errorCode: 'provider_http_error', retryAfterSeconds },
        };
      }

      try {
        const parsed = (await apiResponse.json()) as LogoDevApiPayload;
        return { kind: 'parsed', payload: parsed, retryAfterSeconds };
      } catch (error) {
        signal.throwIfAborted();
        return {
          kind: 'done',
          result: {
            kind: 'transient_error',
            errorCode: error instanceof SyntaxError
              ? 'provider_invalid_json'
              : requestErrorCode(error, 'provider_network_error'),
            providerCallBilled: true,
          },
        };
      }
    }, { stage: 'logo_metadata', signal: requestSignal, isCheckingDispatch });
  } catch (error) {
    return { kind: 'transient_error', errorCode: requestErrorCode(error, 'provider_network_error') };
  }

  if (apiStepResult.kind === 'done') {
    return apiStepResult.result;
  }

  const { payload, retryAfterSeconds } = apiStepResult;
  const data = payload?.data;
  if (!data || typeof data !== 'object') {
    return { kind: 'transient_error', errorCode: 'provider_invalid_payload', providerCallBilled: true };
  }

  const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
  if (status === 'not_found' || status === 'missing') {
    return { kind: 'missing' };
  }
  if (status === 'indexing' || status === 'pending' || status === 'processing' || status === 'not_indexed') {
    return { kind: 'indexing', retryAfterSeconds };
  }
  if (status !== 'ready') {
    return { kind: 'transient_error', errorCode: 'provider_unknown_status', providerCallBilled: true };
  }

  // A ready response can silently resolve a subdomain to its parent brand.
  // Check identity before trusting even a matching ETag on a refresh.
  const resolution = payload.metadata?.resolution;
  if (resolution?.type !== 'domain' || resolution.method !== 'direct' || resolution.value !== domain) {
    return { kind: 'transient_error', errorCode: 'provider_domain_mismatch', providerCallBilled: true };
  }

  const etag = typeof data.etag === 'string' && data.etag.trim() ? data.etag.trim() : null;
  if (etag && existingEtag && hasExistingObject && etag === existingEtag) {
    return { kind: 'unchanged', etag };
  }

  const temporaryDownloadUrl = typeof data.url === 'string' ? data.url.trim() : '';
  if (!temporaryDownloadUrl) {
    return { kind: 'missing' };
  }

  if (!isTrustedLogoDevDownloadUrl(temporaryDownloadUrl, fixtureOrigin)) {
    return { kind: 'transient_error', errorCode: 'untrusted_download_host', providerCallBilled: true };
  }

  // Never send LOGO_DEV_SECRET_KEY to the temporary download URL.
  // Enforce the request deadline across both the asset request and streaming its bytes.
  try {
    return await withRequestTimeout(timeoutMs, async (signal) => {
      const downloadCall = await fetchWithTrustedRedirect(
        temporaryDownloadUrl,
        {
          method: 'GET',
          headers: {
            Accept: 'image/png, image/webp, image/jpeg;q=0.9',
          },
        },
        signal,
        (candidate) => isTrustedLogoDevDownloadUrl(candidate, fixtureOrigin),
        fetchImpl
      );

      if ('errorCode' in downloadCall) {
        return { kind: 'transient_error', errorCode: downloadCall.errorCode, providerCallBilled: true };
      }

      const { response: assetResponse } = downloadCall;
      if (assetResponse.status === 404) {
        await assetResponse.body?.cancel().catch(() => {});
        return { kind: 'missing' };
      }
      if (assetResponse.status === 429) {
        await assetResponse.body?.cancel().catch(() => {});
        return {
          kind: 'rate_limited',
          retryAfterSeconds: parseRetryAfterSeconds(assetResponse.headers.get('retry-after'), nowMs),
          providerCallBilled: true,
        };
      }
      if (!assetResponse.ok) {
        await assetResponse.body?.cancel().catch(() => {});
        return { kind: 'transient_error', errorCode: 'download_http_error', providerCallBilled: true };
      }

      const responseEtag =
        etag ??
        (assetResponse.headers.get('etag')?.trim() || null);

      try {
        const bytes = await readBoundedResponseBytes(assetResponse, MAX_LOGO_INPUT_BYTES, signal);
        return {
          kind: 'downloaded',
          bytes,
          etag: responseEtag,
        };
      } catch (error) {
        signal.throwIfAborted();
        const errorCode = error instanceof LogoImageError ? error.code : requestErrorCode(error, 'download_read_error');
        return { kind: 'transient_error', errorCode, providerCallBilled: true };
      }
    }, { stage: 'image_download', signal: requestSignal, isCheckingDispatch });
  } catch (error) {
    // The metadata request was already billed even if the image request never started.
    return { kind: 'transient_error', errorCode: requestErrorCode(error, 'download_read_error'), providerCallBilled: true };
  }
}

export type LogoDevSearchResult =
  | {
      kind: 'ok';
      candidates: CompanyLogoCandidate[];
    }
  | {
      kind: 'rate_limited';
      retryAfterSeconds: number | null;
      providerCallBilled?: boolean;
    }
  | {
      kind: 'credits_exhausted';
    }
  | {
      kind: 'transient_error';
      errorCode: string;
      retryAfterSeconds?: number | null;
      providerCallBilled?: boolean;
    };

export interface SearchLogoDevOptions {
  query: string;
  secretKey: string;
  limit?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  fixtureOrigin?: URL | null;
  fetchImpl?: typeof fetch;
  isCheckingDispatch?: () => boolean;
  nowMs?: number;
}

const MAX_SEARCH_RESPONSE_BYTES = 256 * 1024;

/**
 * Calls Logo.dev's server-side Brand Search API (`GET /v2/search?q=<query>&limit=5&method=match`).
 * Sends ONLY the sanitized company name or normalized public domain in `q` —
 * never a listing URL, position, notes, salary, status, session, or user ID.
 * Returns at most 5 validated `{ name, domain }` pairs with all third-party
 * image URLs and extra provider fields stripped.
 */
export async function searchBrandsFromLogoDev(
  options: SearchLogoDevOptions
): Promise<LogoDevSearchResult> {
  const {
    query,
    secretKey,
    limit = MAX_SEARCH_CANDIDATES,
    timeoutMs = LOGO_DEV_REQUEST_TIMEOUT_MS,
    signal: requestSignal,
    fixtureOrigin = null,
    fetchImpl = fetch,
    isCheckingDispatch,
    nowMs = Date.now(),
  } = options;

  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    return { kind: 'transient_error', errorCode: 'invalid_search_query' };
  }

  const boundedLimit = Math.max(1, Math.min(Math.trunc(limit), MAX_SEARCH_CANDIDATES));
  const baseOrigin = fixtureOrigin ? fixtureOrigin.origin : LOGO_DEV_API_ORIGIN;
  const searchUrl = `${baseOrigin}/v2/search?q=${encodeURIComponent(trimmedQuery)}&limit=${boundedLimit}&method=match`;

  try {
    return await withRequestTimeout(timeoutMs, async (signal) => {
      const apiCall = await fetchWithTrustedRedirect(
        searchUrl,
        {
          method: 'GET',
          headers: {
            Authorization: `Bearer ${secretKey}`,
            Accept: 'application/json',
          },
        },
        signal,
        (candidate) => isTrustedLogoDevApiUrl(candidate, fixtureOrigin),
        fetchImpl
      );

      if ('errorCode' in apiCall) {
        return { kind: 'transient_error', errorCode: apiCall.errorCode };
      }

      const { response } = apiCall;
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('retry-after'), nowMs);

      if (response.status === 404) {
        await response.body?.cancel().catch(() => {});
        return { kind: 'ok', candidates: [] };
      }
      if (response.status === 429) {
        await response.body?.cancel().catch(() => {});
        return { kind: 'rate_limited', retryAfterSeconds };
      }
      if (response.status === 402) {
        await response.body?.cancel().catch(() => {});
        return { kind: 'credits_exhausted' };
      }
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        return { kind: 'transient_error', errorCode: 'provider_auth_error' };
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return {
          kind: 'transient_error',
          errorCode: 'provider_http_error',
          retryAfterSeconds,
        };
      }

      let rawBytes: Buffer;
      try {
        rawBytes = await readBoundedResponseBytes(response, MAX_SEARCH_RESPONSE_BYTES, signal);
      } catch (error) {
        signal.throwIfAborted();
        const errorCode = error instanceof LogoImageError
          ? 'provider_response_too_large'
          : requestErrorCode(error, 'provider_network_error');
        return { kind: 'transient_error', errorCode, providerCallBilled: true };
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(rawBytes.toString('utf8'));
      } catch {
        return { kind: 'transient_error', errorCode: 'provider_invalid_json', providerCallBilled: true };
      }

      const rawItems = Array.isArray(parsed)
        ? parsed
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as { data?: unknown }).data)
          ? ((parsed as { data: unknown[] }).data)
          : null;

      if (!rawItems) {
        return { kind: 'transient_error', errorCode: 'provider_invalid_payload', providerCallBilled: true };
      }

      const candidates = sanitizeProviderSearchCandidates(rawItems).slice(0, boundedLimit);
      return { kind: 'ok', candidates };
    }, { stage: 'brand_search', signal: requestSignal, isCheckingDispatch });
  } catch (error) {
    return { kind: 'transient_error', errorCode: requestErrorCode(error, 'provider_network_error') };
  }
}
