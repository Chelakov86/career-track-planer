import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const INTEGRATION_TOKEN_PREFIX = 'ct_live_';
const MAX_PG_INT32 = 2_147_483_647;

export function trackClientDisconnect(res: VercelResponse) {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableFinished) controller.abort();
  };
  res.once?.('close', onClose);
  if (res.destroyed) onClose();
  return { signal: controller.signal, dispose: () => res.off?.('close', onClose) };
}

export function createCompanyLogoServiceClient(env: NodeJS.ProcessEnv): SupabaseClient | null {
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) return null;
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export function isCompanyLogoUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_RE.test(value);
}

export function isCompanyLogoRevision(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_PG_INT32;
}

export const ACCOUNT_RATE_LIMIT_WINDOW_MS = 60_000;
export const ACCOUNT_RATE_LIMIT_MAX_REQUESTS = 30;

export interface ResolveCompanyLogoPayload {
  companyId: string;
  expectedRevision: number;
  intent?: 'automatic' | 'refresh';
}

export interface SearchCompanyLogosPayload {
  query: string;
}

export function setNoStoreHeaders(res: VercelResponse): void {
  res.setHeader('Cache-Control', 'no-store, private');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Vary', 'Authorization, Origin');
}

function getHeaderValue(req: VercelRequest, name: string): string | null {
  const raw = req.headers?.[name.toLowerCase()];
  if (Array.isArray(raw)) {
    return raw[0]?.trim() || null;
  }
  return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
}

function normalizeOrigin(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function getAllowedOrigins(req: VercelRequest, env: NodeJS.ProcessEnv): Set<string> {
  const allowed = new Set<string>();

  const forwardedHost = getHeaderValue(req, 'x-forwarded-host');
  const host = (forwardedHost ?? getHeaderValue(req, 'host') ?? '').split(',')[0].trim();
  const forwardedProto = (getHeaderValue(req, 'x-forwarded-proto') ?? '').split(',')[0].trim().toLowerCase();

  if (host) {
    const isLocalHost = host.startsWith('localhost:') || host === 'localhost' || host.startsWith('127.0.0.1:') || host === '127.0.0.1';
    const proto = forwardedProto === 'http' || forwardedProto === 'https'
      ? forwardedProto
      : isLocalHost
        ? 'http'
        : 'https';
    const derived = normalizeOrigin(`${proto}://${host}`);
    if (derived) allowed.add(derived);
  }

  for (const candidate of [env.SITE_URL, env.VITE_SITE_URL, env.VERCEL_URL ? `https://${env.VERCEL_URL}` : undefined]) {
    const normalized = normalizeOrigin(candidate);
    if (normalized) allowed.add(normalized);
  }

  return allowed;
}

/**
 * Enforces same-origin requests using Sec-Fetch-Site and Origin/Referer headers.
 * Rejects explicit cross-site / cross-origin calls.
 */
export function isSameOriginRequest(req: VercelRequest, env: NodeJS.ProcessEnv = process.env): boolean {
  const secFetchSite = getHeaderValue(req, 'sec-fetch-site')?.toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return false;
  }

  const originHeader = getHeaderValue(req, 'origin');
  const refererHeader = getHeaderValue(req, 'referer');
  const allowedOrigins = getAllowedOrigins(req, env);

  if (originHeader) {
    const normalizedOrigin = normalizeOrigin(originHeader);
    if (!normalizedOrigin) return false;
    return allowedOrigins.has(normalizedOrigin);
  }

  if (refererHeader) {
    const normalizedReferer = normalizeOrigin(refererHeader);
    if (!normalizedReferer) return false;
    return allowedOrigins.has(normalizedReferer);
  }

  // Require at least Origin, Referer, or Sec-Fetch-Site: same-origin for browser POSTs.
  return secFetchSite === 'same-origin';
}

export function extractBearerJwt(req: VercelRequest): { ok: true; token: string } | { ok: false; code: 'unauthorized' | 'integration_token_rejected' } {
  const authHeader = getHeaderValue(req, 'authorization');
  if (!authHeader) {
    return { ok: false, code: 'unauthorized' };
  }

  const match = /^Bearer\s+(\S+)$/i.exec(authHeader);
  if (!match) {
    return { ok: false, code: 'unauthorized' };
  }

  const token = match[1];
  // Explicitly reject Integration Tokens; they never grant access to company logo endpoints.
  if (token.startsWith(INTEGRATION_TOKEN_PREFIX)) {
    return { ok: false, code: 'integration_token_rejected' };
  }

  // Basic JWT 3-segment shape check before hitting Supabase Auth.
  if (token.split('.').length !== 3) {
    return { ok: false, code: 'unauthorized' };
  }

  return { ok: true, token };
}

export async function verifySupabaseSessionOwner(
  supabase: SupabaseClient,
  req: VercelRequest
): Promise<{ ok: true; userId: string } | { ok: false; status: number; code: string; error: string }> {
  const extracted = extractBearerJwt(req);
  if (extracted.ok === false) {
    return {
      ok: false,
      status: 401,
      code: extracted.code === 'integration_token_rejected' ? 'integration_token_not_allowed' : 'unauthorized',
      error: extracted.code === 'integration_token_rejected'
        ? 'Integration tokens cannot access company logo operations'
        : 'Authentication required',
    };
  }

  const { data, error } = await supabase.auth.getUser(extracted.token);
  if (error || !data?.user?.id || data.user.is_anonymous) {
    return {
      ok: false,
      status: 401,
      code: 'unauthorized',
      error: 'Invalid or expired session',
    };
  }

  return { ok: true, userId: data.user.id };
}

export function validateResolvePayload(
  body: unknown
): { ok: true; value: ResolveCompanyLogoPayload } | { ok: false; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }

  const record = body as Record<string, unknown>;
  const companyId = typeof record.companyId === 'string' ? record.companyId.trim() : '';
  if (!isCompanyLogoUuid(companyId)) {
    return { ok: false, error: 'companyId must be a valid UUID' };
  }

  const expectedRevision = record.expectedRevision;
  if (record.intent !== undefined && record.intent !== 'automatic' && record.intent !== 'refresh') {
    return { ok: false, error: 'Invalid resolution intent' };
  }
  if (!isCompanyLogoRevision(expectedRevision)) {
    return { ok: false, error: 'expectedRevision must be a positive 32-bit integer' };
  }

  return {
    ok: true,
    value: {
      companyId,
      expectedRevision,
      ...(record.intent === 'refresh' ? { intent: 'refresh' } : {}),
    },
  };
}

export function validateSearchPayload(
  body: unknown,
  maxQueryLength: number = 2048
):
  | { ok: true; value: SearchCompanyLogosPayload }
  | { ok: false; status: 400 | 413; code: string; error: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, status: 400, code: 'invalid_request', error: 'Request body must be a JSON object' };
  }

  const record = body as Record<string, unknown>;
  if (typeof record.query !== 'string') {
    return { ok: false, status: 400, code: 'invalid_request', error: 'query must be a string' };
  }

  if (record.query.length > maxQueryLength) {
    return { ok: false, status: 413, code: 'payload_too_large', error: 'Search query is too long' };
  }

  const trimmed = record.query.trim();
  if (!trimmed) {
    return { ok: false, status: 400, code: 'invalid_request', error: 'query must not be empty' };
  }

  return {
    ok: true,
    value: {
      query: record.query,
    },
  };
}

export interface RateLimiter {
  consume(key: string, nowMs?: number): { allowed: true } | { allowed: false; retryAfterSeconds: number; retryAt: string };
}

export function createSlidingWindowRateLimiter(
  maxRequests: number = ACCOUNT_RATE_LIMIT_MAX_REQUESTS,
  windowMs: number = ACCOUNT_RATE_LIMIT_WINDOW_MS
): RateLimiter {
  const buckets = new Map<string, number[]>();

  return {
    consume(key: string, nowMs: number = Date.now()) {
      const cutoff = nowMs - windowMs;
      const existing = buckets.get(key) ?? [];
      const active = existing.filter((ts) => ts > cutoff);

      if (active.length >= maxRequests) {
        const oldestActive = active[0] ?? nowMs;
        const retryMs = Math.max(1000, oldestActive + windowMs - nowMs);
        const retryAfterSeconds = Math.ceil(retryMs / 1000);
        buckets.set(key, active);
        return {
          allowed: false,
          retryAfterSeconds,
          retryAt: new Date(nowMs + retryAfterSeconds * 1000).toISOString(),
        };
      }

      active.push(nowMs);
      buckets.set(key, active);

      // Bound memory footprint on warm serverless instances.
      if (buckets.size > 1000) {
        for (const [k, timestamps] of buckets.entries()) {
          if (timestamps.every((ts) => ts <= cutoff)) {
            buckets.delete(k);
          }
        }
      }

      return { allowed: true };
    },
  };
}
