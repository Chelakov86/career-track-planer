import { createHash } from 'node:crypto';
import { MAX_LOGO_INPUT_BYTES, readBoundedResponseBytes } from './image.js';
import {
  isAllowedPublicLookupDomain, parseRetryAfterSeconds, withRequestTimeout,
  type LogoDevFetchResult,
} from './logoDev.js';

// Hunter can serve a successful raster response even for a missing domain.
// Require an operator-verified set of known placeholder fingerprints.
export function hunterPlaceholders(env: NodeJS.ProcessEnv): string[] {
  const hashes = env.COMPANY_LOGOS_HUNTER_PLACEHOLDER_SHA256?.split(',').map(s => s.trim().toLowerCase());
  return env.COMPANY_LOGOS_HUNTER_ENABLED === 'true' && hashes?.every(h => /^[a-f0-9]{64}$/.test(h))
    ? hashes : [];
}

export const HUNTER_REQUEST_TIMEOUT_MS = 5_000;

export async function fetchHunterLogo(options: {
  domain: string;
  placeholders: string[];
  existingEtag: string | null;
  timeoutMs: number;
  signal?: AbortSignal;
  nowMs: number;
  fixtureOrigin: URL | null;
  fetchImpl: typeof fetch;
}): Promise<LogoDevFetchResult> {
  const { domain, placeholders, existingEtag, timeoutMs, nowMs, fixtureOrigin, fetchImpl } = options;
  if (!isAllowedPublicLookupDomain(domain) || !placeholders.length) return { kind: 'missing' };
  try {
    return await withRequestTimeout<LogoDevFetchResult>(timeoutMs, async signal => {
      const response = await fetchImpl(`${fixtureOrigin?.origin ?? 'https://logos.hunter.io'}/${domain}`, {
        signal, redirect: 'error', credentials: 'omit',
        headers: { Accept: 'image/png, image/webp, image/jpeg', ...(existingEtag ? { 'If-None-Match': existingEtag } : {}) },
      });
      const retryAfterSeconds = parseRetryAfterSeconds(response.headers.get('retry-after'), nowMs);
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => {});
        if (response.status === 304 && existingEtag) return { kind: 'unchanged', etag: existingEtag };
        if (response.status === 404) return { kind: 'missing' };
        if (response.status === 202) return { kind: 'indexing', retryAfterSeconds };
        if (response.status === 429) return { kind: 'rate_limited', retryAfterSeconds };
        if (response.status === 402) return { kind: 'credits_exhausted' };
        return { kind: 'transient_error', errorCode: 'hunter_http_error', retryAfterSeconds };
      }
      const bytes = await readBoundedResponseBytes(response, MAX_LOGO_INPUT_BYTES, signal);
      if (!bytes.length || placeholders.includes(createHash('sha256').update(bytes).digest('hex'))) {
        return { kind: 'missing' };
      }
      return { kind: 'downloaded', bytes, etag: response.headers.get('etag') };
    }, { signal: options.signal });
  } catch {
    return { kind: 'transient_error', errorCode: 'hunter_download_failed' };
  }
}
