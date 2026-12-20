import { parse as parseDomain } from 'tldts';
import {
  LogoImageError,
  MAX_LOGO_INPUT_BYTES,
  readBoundedResponseBytes,
} from './image.js';

export const PROVIDER_REQUEST_TIMEOUT_MS = 5_000;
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

const SHARED_HIRING_DOMAINS = new Set<string>([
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
  if (NON_PUBLIC_TLDS.has(lastLabel)) return false;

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
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 2_592_000) : null;
  }

  const parsedDateMs = Date.parse(trimmed);
  if (Number.isFinite(parsedDateMs)) {
    const deltaSeconds = Math.ceil((parsedDateMs - nowMs) / 1000);
    return deltaSeconds > 0 ? Math.min(deltaSeconds, 2_592_000) : null;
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
    }
  | {
      kind: 'credits_exhausted';
    }
  | {
      kind: 'transient_error';
      errorCode: string;
      retryAfterSeconds?: number | null;
    };

export interface FetchLogoDevOptions {
  domain: string;
  secretKey: string;
  existingEtag?: string | null;
  hasExistingObject?: boolean;
  timeoutMs?: number;
  fixtureOrigin?: URL | null;
  fetchImpl?: typeof fetch;
  nowMs?: number;
}

async function fetchWithTimeoutAndTrustedRedirect(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  isAllowedUrl: (candidate: string) => boolean,
  fetchImpl: typeof fetch
): Promise<{ response: Response } | { errorCode: string }> {
  let currentUrl = url;

  for (let hop = 0; hop <= 1; hop += 1) {
    if (!isAllowedUrl(currentUrl)) {
      return { errorCode: 'untrusted_destination' };
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    let response: Response;
    try {
      response = await fetchImpl(currentUrl, {
        ...init,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error: any) {
      clearTimeout(timer);
      if (error?.name === 'AbortError') {
        return { errorCode: 'provider_timeout' };
      }
      return { errorCode: 'provider_network_error' };
    }
    clearTimeout(timer);

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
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
    timeoutMs = PROVIDER_REQUEST_TIMEOUT_MS,
    fixtureOrigin = null,
    fetchImpl = fetch,
    nowMs = Date.now(),
  } = options;

  if (!isAllowedPublicLookupDomain(domain)) {
    return { kind: 'transient_error', errorCode: 'invalid_lookup_domain' };
  }

  const baseOrigin = fixtureOrigin ? fixtureOrigin.origin : LOGO_DEV_API_ORIGIN;
  const apiUrl = `${baseOrigin}/v2/brands/logo?domain=${encodeURIComponent(domain)}`;

  const apiCall = await fetchWithTimeoutAndTrustedRedirect(
    apiUrl,
    {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${secretKey}`,
        Accept: 'application/json',
      },
    },
    timeoutMs,
    (candidate) => isTrustedLogoDevApiUrl(candidate, fixtureOrigin),
    fetchImpl
  );

  if ('errorCode' in apiCall) {
    return { kind: 'transient_error', errorCode: apiCall.errorCode };
  }

  const { response: apiResponse } = apiCall;
  const retryAfterSeconds = parseRetryAfterSeconds(apiResponse.headers.get('retry-after'), nowMs);

  if (apiResponse.status === 404) {
    return { kind: 'missing' };
  }
  if (apiResponse.status === 202) {
    return { kind: 'indexing', retryAfterSeconds };
  }
  if (apiResponse.status === 429) {
    return { kind: 'rate_limited', retryAfterSeconds };
  }
  if (apiResponse.status === 402) {
    return { kind: 'credits_exhausted' };
  }
  if (apiResponse.status === 401 || apiResponse.status === 403) {
    return { kind: 'transient_error', errorCode: 'provider_auth_error' };
  }
  if (!apiResponse.ok) {
    return { kind: 'transient_error', errorCode: 'provider_http_error', retryAfterSeconds };
  }

  let payload: LogoDevApiPayload;
  try {
    payload = (await apiResponse.json()) as LogoDevApiPayload;
  } catch {
    return { kind: 'transient_error', errorCode: 'provider_invalid_json' };
  }

  const data = payload?.data;
  if (!data || typeof data !== 'object') {
    return { kind: 'transient_error', errorCode: 'provider_invalid_payload' };
  }

  const status = typeof data.status === 'string' ? data.status.toLowerCase() : '';
  if (status === 'not_found' || status === 'missing') {
    return { kind: 'missing' };
  }
  if (status === 'indexing' || status === 'pending' || status === 'processing' || status === 'not_indexed') {
    return { kind: 'indexing', retryAfterSeconds };
  }
  if (status && status !== 'ready') {
    return { kind: 'transient_error', errorCode: 'provider_unknown_status' };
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
    return { kind: 'transient_error', errorCode: 'untrusted_download_host' };
  }

  // Never send LOGO_DEV_SECRET_KEY to the temporary download URL.
  const downloadCall = await fetchWithTimeoutAndTrustedRedirect(
    temporaryDownloadUrl,
    {
      method: 'GET',
      headers: {
        Accept: 'image/png, image/webp, image/jpeg;q=0.9',
      },
    },
    timeoutMs,
    (candidate) => isTrustedLogoDevDownloadUrl(candidate, fixtureOrigin),
    fetchImpl
  );

  if ('errorCode' in downloadCall) {
    return { kind: 'transient_error', errorCode: downloadCall.errorCode };
  }

  const { response: assetResponse } = downloadCall;
  if (assetResponse.status === 404) {
    return { kind: 'missing' };
  }
  if (assetResponse.status === 429) {
    return {
      kind: 'rate_limited',
      retryAfterSeconds: parseRetryAfterSeconds(assetResponse.headers.get('retry-after'), nowMs),
    };
  }
  if (!assetResponse.ok) {
    return { kind: 'transient_error', errorCode: 'download_http_error' };
  }

  const responseEtag =
    etag ??
    (assetResponse.headers.get('etag')?.trim() || null);

  try {
    const bytes = await readBoundedResponseBytes(assetResponse, MAX_LOGO_INPUT_BYTES);
    return {
      kind: 'downloaded',
      bytes,
      etag: responseEtag,
    };
  } catch (error) {
    if (error instanceof LogoImageError) {
      return { kind: 'transient_error', errorCode: error.code };
    }
    return { kind: 'transient_error', errorCode: 'download_read_error' };
  }
}
