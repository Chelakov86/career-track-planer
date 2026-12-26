import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createCompanyLogoServiceClient,
  createSlidingWindowRateLimiter,
  isSameOriginRequest,
  setNoStoreHeaders,
  trackClientDisconnect,
  validateSearchPayload,
  verifySupabaseSessionOwner,
  type RateLimiter,
} from '../_utils/companyLogos/auth.js';
import {
  countLogoDevFailure,
  parseLocalTestFixtureOrigin,
  LOGO_DEV_REQUEST_TIMEOUT_MS,
  searchBrandsFromLogoDev,
} from '../_utils/companyLogos/logoDev.js';
import {
  MAX_RAW_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_CANDIDATES,
  prepareServerExplicitSearchQuery,
} from '../_utils/companyLogos/search.js';

const DEFAULT_MONTHLY_CALL_LIMIT = 250;
const DEFAULT_RATE_LIMIT_PAUSE_SECONDS = 15 * 60;
const SEARCH_RATE_LIMIT_MAX_REQUESTS = 15;
const SEARCH_RATE_LIMIT_WINDOW_MS = 60_000;

const sharedSearchRateLimiter = createSlidingWindowRateLimiter(
  SEARCH_RATE_LIMIT_MAX_REQUESTS,
  SEARCH_RATE_LIMIT_WINDOW_MS
);

interface ReserveBudgetRow {
  allowed: boolean;
  retry_at: string | null;
  pause_reason: 'rate_limited' | 'credits_exhausted' | null;
}

export interface SearchCompanyLogosDependencies {
  supabase?: SupabaseClient;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  rateLimiter?: RateLimiter;
  now?: () => Date;
  providerTimeoutMs?: number;
}

function startOfNextUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1, 0, 0, 0, 0));
}

function parseMonthlyCallLimit(env: NodeJS.ProcessEnv): number {
  const raw = env.COMPANY_LOGOS_MONTHLY_CALL_LIMIT;
  if (!raw) return DEFAULT_MONTHLY_CALL_LIMIT;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) return DEFAULT_MONTHLY_CALL_LIMIT;
  return parsed;
}

function unwrapSingleRow<T>(data: unknown): T | null {
  if (!data) return null;
  if (Array.isArray(data)) {
    return (data[0] as T | undefined) ?? null;
  }
  return data as T;
}

/**
 * Explicit user-initiated company search (`POST /api/company-logos/search`).
 * Supports saved companies and unsaved drafts without persisting anything.
 * Requires verified same-origin Supabase session, enabled lookup preference,
 * sanitized company name or public domain, and bounded monthly/rate limits.
 * Returns at most 5 `{ name, domain }` pairs with zero third-party image URLs.
 */
export async function handleSearchCompanyLogos(
  req: VercelRequest,
  res: VercelResponse,
  deps: SearchCompanyLogosDependencies = {}
) {
  setNoStoreHeaders(res);

  if (req.method !== 'POST') {
    return res.status(405).json({ code: 'method_not_allowed', error: 'Method not allowed' });
  }

  const env = deps.env ?? process.env;
  if (!isSameOriginRequest(req, env)) {
    return res.status(403).json({ code: 'forbidden_origin', error: 'Cross-origin request rejected' });
  }

  const supabase = deps.supabase ?? createCompanyLogoServiceClient(env);
  if (!supabase) {
    console.error('company_logo_search_misconfigured');
    return res.status(500).json({ code: 'server_configuration_error', error: 'Service unavailable' });
  }

  const auth = await verifySupabaseSessionOwner(supabase, req);
  if (auth.ok === false) {
    return res.status(auth.status).json({ code: auth.code, error: auth.error });
  }

  const nowDate = (deps.now ?? (() => new Date()))();
  const nowIso = nowDate.toISOString();
  const rateLimiter = deps.rateLimiter ?? sharedSearchRateLimiter;
  const rateDecision = rateLimiter.consume(auth.userId, nowDate.getTime());
  if (rateDecision.allowed === false) {
    res.setHeader('Retry-After', String(rateDecision.retryAfterSeconds));
    return res.status(429).json({
      code: 'rate_limited',
      error: 'Too many requests',
      retryAt: rateDecision.retryAt,
    });
  }

  const validated = validateSearchPayload(req.body, MAX_RAW_SEARCH_QUERY_LENGTH);
  if (validated.ok === false) {
    return res.status(validated.status).json({ code: validated.code, error: validated.error });
  }

  const prepared = prepareServerExplicitSearchQuery(validated.value.query);
  if (prepared.ok === false) {
    const status = prepared.error === 'too_long' ? 413 : 400;
    return res.status(status).json({
      code: prepared.error === 'too_long' ? 'payload_too_large' : 'invalid_search_query',
      reason: prepared.error,
      error: 'Search query must be a company name or public employer website',
    });
  }

  // Always check the owner's lookup preference on the server (fail closed on read error).
  const readEnabledRevision = async () => {
    try {
      const { data, error } = await supabase
        .from('company_logo_preferences')
        .select('automatic_lookup_enabled, revision')
        .eq('user_id', auth.userId)
        .maybeSingle();
      if (error) return null;
      if (!data) return 0;
      return data.automatic_lookup_enabled === true && Number.isInteger(data.revision)
        ? data.revision as number : null;
    } catch {
      return null;
    }
  };
  const disabled = () => res.status(200).json({ outcome: 'disabled', candidates: [] });
  const preferenceRevision = await readEnabledRevision();
  if (preferenceRevision === null) return disabled();

  const lookupSwitchEnabled = env.COMPANY_LOGOS_LOOKUP_ENABLED === 'true';
  const secretKey = env.LOGO_DEV_SECRET_KEY?.trim() || '';
  if (!lookupSwitchEnabled || env.COMPANY_LOGOS_LOGO_DEV_ENABLED === 'false' || !secretKey) {
    return res.status(200).json({
      outcome: 'disabled',
      candidates: [],
    });
  }

  const { data: reserveData, error: reserveError } = await supabase.rpc('reserve_company_logo_provider_call', {
    p_provider: 'logo_dev',
    p_monthly_call_limit: parseMonthlyCallLimit(env),
    p_now: nowIso,
  });

  if (reserveError) {
    console.error('company_logo_search_budget_reserve_failed');
    return res.status(500).json({ code: 'internal_error', error: 'Search unavailable' });
  }

  const budget = unwrapSingleRow<ReserveBudgetRow>(reserveData);
  if (!budget || !budget.allowed) {
    return res.status(200).json({
      outcome: 'deferred',
      candidates: [],
      ...(budget?.retry_at ? { retryAt: budget.retry_at } : {}),
    });
  }

  const fixtureOrigin =
    env.VERCEL_ENV === 'production'
      ? null
      : parseLocalTestFixtureOrigin(env.COMPANY_LOGOS_TEST_FIXTURE_ORIGIN);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.providerTimeoutMs ?? LOGO_DEV_REQUEST_TIMEOUT_MS;

  let settlementStarted = false;
  const finishBudgetCall = async (params: {
    countProviderCall: boolean;
    pauseReason?: 'rate_limited' | 'credits_exhausted' | null;
    pauseUntil?: Date | null;
  }) => {
    if (settlementStarted) return;
    settlementStarted = true;
    const finishNow = (deps.now ?? (() => new Date()))();
    const { error } = await supabase.rpc('finish_company_logo_provider_call', {
      p_provider: 'logo_dev',
      p_count_provider_call: params.countProviderCall,
      p_pause_provider_reason: params.pauseReason ?? null,
      p_pause_until: params.pauseUntil ? params.pauseUntil.toISOString() : null,
      p_now: finishNow.toISOString(),
    });
    if (error) {
      console.error('company_logo_search_budget_finish_failed');
    }
  };

  let blockedByPreference = false;
  let providerStarted = false;
  let checkingDispatch = false;
  const guardedFetch: typeof fetch = async (url, init) => {
    checkingDispatch = true;
    try {
      if (await readEnabledRevision() !== preferenceRevision) {
        blockedByPreference = true;
        throw new Error('company logo preference changed');
      }
    } finally {
      checkingDispatch = false;
    }
    init?.signal?.throwIfAborted();
    providerStarted = true;
    return fetchImpl(url, init);
  };

  const client = trackClientDisconnect(res);
  try {
    const searchResult = await searchBrandsFromLogoDev({
      query: prepared.query,
      secretKey,
      limit: MAX_SEARCH_CANDIDATES,
      timeoutMs,
      signal: client.signal,
      fixtureOrigin,
      fetchImpl: guardedFetch,
      isCheckingDispatch: () => checkingDispatch,
      nowMs: nowDate.getTime(),
    });

    if (blockedByPreference) {
      await finishBudgetCall({ countProviderCall: providerStarted });
      return disabled();
    }

    if (searchResult.kind === 'rate_limited') {
      const pauseSeconds = searchResult.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_PAUSE_SECONDS;
      const pauseUntil = new Date((deps.now ?? (() => new Date()))().getTime() + pauseSeconds * 1000);
      await finishBudgetCall({
        countProviderCall: Boolean(searchResult.providerCallBilled),
        pauseReason: 'rate_limited',
        pauseUntil,
      });
      return res.status(200).json({
        outcome: 'deferred',
        candidates: [],
        retryAt: pauseUntil.toISOString(),
      });
    }

    if (searchResult.kind === 'credits_exhausted') {
      const pauseUntil = startOfNextUtcMonth((deps.now ?? (() => new Date()))());
      await finishBudgetCall({
        countProviderCall: false,
        pauseReason: 'credits_exhausted',
        pauseUntil,
      });
      return res.status(200).json({
        outcome: 'deferred',
        candidates: [],
        retryAt: pauseUntil.toISOString(),
      });
    }

    if (searchResult.kind === 'transient_error') {
      await finishBudgetCall({
        countProviderCall: countLogoDevFailure(searchResult, providerStarted),
      });
      return res.status(200).json({
        outcome: 'deferred',
        candidates: [],
      });
    }

    // Explicitly strip to at most 5 { name, domain } pairs — never return image URLs.
    const candidates = searchResult.candidates
      .slice(0, MAX_SEARCH_CANDIDATES)
      .map((candidate) => ({ name: candidate.name, domain: candidate.domain }));

    await finishBudgetCall({ countProviderCall: true });
    if (await readEnabledRevision() !== preferenceRevision) return disabled();

    if (candidates.length === 0) {
      return res.status(200).json({
        outcome: 'missing',
        query: prepared.query,
        candidates: [],
      });
    }

    return res.status(200).json({
      outcome: 'candidates',
      query: prepared.query,
      candidates,
    });
  } catch {
    console.error('company_logo_search_unexpected_error');
    await finishBudgetCall({ countProviderCall: providerStarted });
    return res.status(200).json({
      outcome: 'deferred',
      candidates: [],
    });
  } finally {
    client.dispose();
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handleSearchCompanyLogos(req, res);
}
