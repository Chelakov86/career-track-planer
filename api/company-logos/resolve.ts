import { evaluateAutomaticSearchResult, rankCompanyLogoCandidates } from '../_utils/companyLogos/matching.js';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { COMPANY_LOGO_CLAIM_TTL_SECONDS } from '../../src/lib/companyLogoResolution.js';
import {
  createCompanyLogoServiceClient,
  createSlidingWindowRateLimiter,
  isSameOriginRequest,
  setNoStoreHeaders,
  trackClientDisconnect,
  validateResolvePayload,
  verifySupabaseSessionOwner,
  type RateLimiter,
} from '../_utils/companyLogos/auth.js';
import {
  COMPANY_LOGOS_BUCKET,
  drainCompanyLogoCleanupQueue,
  enqueueStorageCleanup,
} from '../_utils/companyLogos/cleanup.js';
import { LogoImageError, processCompanyLogoImage } from '../_utils/companyLogos/image.js';
import {
  fetchLogoFromLogoDev,
  isAllowedPublicLookupDomain,
  type LogoDevFetchResult,
  countLogoDevFailure,
  parseLocalTestFixtureOrigin,
  LOGO_DEV_REQUEST_TIMEOUT_MS,
  searchBrandsFromLogoDev,
} from '../_utils/companyLogos/logoDev.js';
import {
  evaluateDomainHints,
  MAX_SEARCH_CANDIDATES,
  sanitizeProviderSearchCandidates,
  sanitizeServerCompanySearchName,
  type CompanyLogoCandidate,
} from '../_utils/companyLogos/search.js';

import { fetchHunterLogo, HUNTER_REQUEST_TIMEOUT_MS, hunterPlaceholders } from '../_utils/companyLogos/hunter.js';

const DEFAULT_MAX_CONCURRENT_CLAIMS = 2;
const DEFAULT_FRESHNESS_DAYS = 90;
const DEFAULT_MONTHLY_CALL_LIMIT = 250;
const DEFAULT_RATE_LIMIT_PAUSE_SECONDS = 15 * 60;

const sharedRateLimiter = createSlidingWindowRateLimiter();

type DiscoveredDomainProvenance = 'provider_exact' | 'agent_hint' | 'job_link_hint';

interface ClaimRpcRow {
  status: 'not_found' | 'revision_conflict' | 'done' | 'claimed';
  outcome: 'ready' | 'pending' | 'disabled' | 'deferred' | 'missing' | 'ambiguous' | null;
  company_revision: number | null;
  claim_token: string | null;
  claim_expires_at: string | null;
  retry_at: string | null;
  website_domain: string | null;
  logo_object_path: string | null;
  logo_provider: string | null;
  logo_etag: string | null;
  logo_verified_at: string | null;
  attempt_count: number;
  display_name?: string | null;
  normalized_name?: string | null;
  domain_provenance?: string | null;
  candidates?: unknown;
  hint_domains?: string[] | null;
  listing_links?: string[] | null;
}

interface CommitRpcRow {
  committed: boolean;
  outcome: 'ready' | 'disabled' | 'conflict' | 'not_found';
  company_revision: number | null;
  logo_object_path: string | null;
  logo_provider: string | null;
  logo_etag: string | null;
  logo_verified_at: string | null;
  website_domain?: string | null;
  domain_provenance?: string | null;
}

interface ReleaseRpcRow {
  outcome: 'missing' | 'deferred' | 'disabled' | 'ambiguous';
  retry_at: string | null;
  attempt_count: number;
  company_revision?: number | null;
}

interface ReserveBudgetRow {
  allowed: boolean;
  retry_at: string | null;
  pause_reason: 'rate_limited' | 'credits_exhausted' | 'disabled' | null;
}

export interface ResolveCompanyLogoDependencies {
  supabase?: SupabaseClient;
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  rateLimiter?: RateLimiter;
  now?: () => Date;
  uuid?: () => string;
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

function isConfirmedClaimDomain(claim: ClaimRpcRow): boolean {
  if (!claim.website_domain) return false;
  // Treat omitted domain_provenance (from pre-#120 unit test fixtures) as confirmed.
  if (claim.domain_provenance === undefined) return true;
  return (
    claim.domain_provenance === 'user_confirmed' ||
    claim.domain_provenance === 'candidate_confirmed'
  );
}

export async function handleResolveCompanyLogo(
  req: VercelRequest,
  res: VercelResponse,
  deps: ResolveCompanyLogoDependencies = {}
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
    console.error('company_logo_resolve_misconfigured');
    return res.status(500).json({ code: 'server_configuration_error', error: 'Service unavailable' });
  }

  const auth = await verifySupabaseSessionOwner(supabase, req);
  if (auth.ok === false) {
    return res.status(auth.status).json({ code: auth.code, error: auth.error });
  }

  const nowDate = (deps.now ?? (() => new Date()))();
  const rateLimiter = deps.rateLimiter ?? sharedRateLimiter;
  const rateDecision = rateLimiter.consume(auth.userId, nowDate.getTime());
  if (rateDecision.allowed === false) {
    res.setHeader('Retry-After', String(rateDecision.retryAfterSeconds));
    return res.status(429).json({
      code: 'rate_limited',
      error: 'Too many requests',
      retryAt: rateDecision.retryAt,
    });
  }

  const validated = validateResolvePayload(req.body);
  if (validated.ok === false) {
    return res.status(400).json({ code: 'invalid_request', error: validated.error });
  }

  const { companyId, expectedRevision } = validated.value;
  const lookupSwitchEnabled = env.COMPANY_LOGOS_LOOKUP_ENABLED === 'true';
  const secretKey = env.COMPANY_LOGOS_LOGO_DEV_ENABLED === 'false' ? '' : env.LOGO_DEV_SECRET_KEY?.trim() || '';
  const placeholders = hunterPlaceholders(env);
  const hunterLimit = Number(env.COMPANY_LOGOS_HUNTER_MONTHLY_CALL_LIMIT ?? 250);
  const hunterEnabled = placeholders.length > 0 && Number.isSafeInteger(hunterLimit) && hunterLimit > 0;

  // Keep outbound provider traffic behind a deployment switch that defaults off,
  // while still enforcing ownership (404) and revision guards (409).
  if (!lookupSwitchEnabled || (!secretKey && !hunterEnabled)) {
    const { data: companyRow, error: companyError } = await supabase
      .from('companies')
      .select('id, revision')
      .eq('id', companyId)
      .eq('user_id', auth.userId)
      .maybeSingle();

    if (companyError) {
      console.error('company_logo_resolve_company_lookup_failed');
      return res.status(500).json({ code: 'internal_error', error: 'Failed to inspect company' });
    }
    if (!companyRow) {
      return res.status(404).json({ code: 'not_found', error: 'Company not found' });
    }
    if (companyRow.revision !== expectedRevision) {
      return res.status(409).json({
        code: 'revision_conflict',
        error: 'Company revision is stale',
        revision: companyRow.revision,
      });
    }

    return res.status(200).json({
      outcome: 'disabled',
      revision: companyRow.revision,
    });
  }

  const monthlyLimit = parseMonthlyCallLimit(env);
  type Provider = 'logo_dev' | 'hunter';
  const claimRpc = validated.value.intent === 'refresh'
    ? 'retry_company_logo_resolution' : 'claim_company_logo_resolution';
  const acquire = async (provider: Provider) => {
    const { data, error } = await supabase.rpc(claimRpc, {
      p_user_id: auth.userId,
      p_company_id: companyId,
      p_expected_revision: expectedRevision,
      p_provider: provider,
      p_claim_ttl_seconds: COMPANY_LOGO_CLAIM_TTL_SECONDS,
      p_max_concurrent: DEFAULT_MAX_CONCURRENT_CLAIMS,
      p_freshness_days: DEFAULT_FRESHNESS_DAYS,
      p_monthly_call_limit: provider === 'hunter' ? hunterLimit : monthlyLimit,
      p_now: (deps.now ?? (() => new Date()))().toISOString(),
    });
    return error ? undefined : unwrapSingleRow<ClaimRpcRow>(data);
  };

  let reservedProvider: Provider = secretKey ? 'logo_dev' : 'hunter';
  let claim = await acquire(reservedProvider);
  let primaryRetryAt: string | null = null;
  // Re-run the claim guards for Hunter. The primary's quota response
  // omits listing and agent hints, so inspect those on the new claim.
  if (secretKey && hunterEnabled && claim?.outcome === 'deferred' && claim.retry_at) {
    const primary = claim;
    claim = await acquire('hunter');
    if (claim?.status === 'claimed') {
      reservedProvider = 'hunter';
      primaryRetryAt = primary.retry_at;
    }
  }
  if (claim === undefined) {
    console.error('company_logo_resolve_claim_failed');
    return res.status(500).json({ code: 'internal_error', error: 'Failed to claim logo resolution' });
  }
  if (!claim || claim.status === 'not_found') {
    return res.status(404).json({ code: 'not_found', error: 'Company not found' });
  }

  if (claim.status === 'revision_conflict') {
    return res.status(409).json({
      code: 'revision_conflict',
      error: 'Company revision is stale',
      revision: claim.company_revision,
    });
  }

  if (claim.status === 'done') {
    if (claim.outcome === 'ready') {
      return res.status(200).json({
        outcome: 'ready',
        revision: claim.company_revision,
        logoObjectPath: claim.logo_object_path,
        logoProvider: claim.logo_provider,
        logoVerifiedAt: claim.logo_verified_at,
      });
    }

    if (claim.outcome === 'ambiguous') {
      const cachedCandidates = sanitizeProviderSearchCandidates(
        Array.isArray(claim.candidates) ? claim.candidates : []
      );
      const candidates = rankCompanyLogoCandidates(claim.display_name ?? '', cachedCandidates);
      return res.status(200).json({
        outcome: 'ambiguous',
        revision: claim.company_revision,
        candidates,
      });
    }

    return res.status(200).json({
      outcome: claim.outcome ?? 'disabled',
      revision: claim.company_revision,
      ...(claim.retry_at ? { retryAt: claim.retry_at } : {}),
    });
  }

  // Claim acquired. Resolve target domain in strict priority order:
  // 1. Confirmed website domain (never triggers Search).
  // 2. Validated non-shared agent/listing domain hint matching employer name.
  // 3. Logo.dev Brand Search with sanitized company name only (unique exact match).
  const claimToken = claim.claim_token!;
  const fixtureOrigin =
    env.VERCEL_ENV === 'production'
      ? null
      : parseLocalTestFixtureOrigin(env.COMPANY_LOGOS_TEST_FIXTURE_ORIGIN);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.providerTimeoutMs ?? LOGO_DEV_REQUEST_TIMEOUT_MS;
  const generateUuid = deps.uuid ?? randomUUID;

  const releaseClaim = async (params: {
    outcome: 'missing' | 'deferred' | 'disabled' | 'ambiguous';
    errorCode?: string | null;
    retryAfterSeconds?: number | null;
    pauseReason?: 'rate_limited' | 'credits_exhausted' | null;
    pauseUntil?: Date | null;
    countProviderCall?: boolean;
    stagedObjectPath?: string | null;
    candidates?: CompanyLogoCandidate[];
  }): Promise<{
    outcome: 'missing' | 'deferred' | 'disabled' | 'ambiguous';
    retryAt: string | null;
    companyRevision: number | null;
  }> => {
    const releaseNow = (deps.now ?? (() => new Date()))();
    const rpcArgs: Record<string, unknown> = {
      p_user_id: auth.userId,
      p_company_id: companyId,
      p_claim_token: claimToken,
      p_outcome: params.outcome,
      p_error_code: params.errorCode ?? null,
      p_retry_after_seconds: params.retryAfterSeconds ?? null,
      p_provider: reservedProvider,
      p_pause_provider_reason: params.pauseReason ?? null,
      p_pause_until: params.pauseUntil ? params.pauseUntil.toISOString() : null,
      p_count_provider_call: Boolean(params.countProviderCall),
      p_staged_object_path: params.stagedObjectPath ?? null,
      p_now: releaseNow.toISOString(),
      p_expected_revision: expectedRevision,
    };
    if (params.outcome === 'ambiguous') {
      rpcArgs.p_candidates = (params.candidates ?? [])
        .slice(0, MAX_SEARCH_CANDIDATES)
        .map((c) => ({ name: c.name, domain: c.domain }));
    }

    const { data: relData, error: relError } = await supabase.rpc('release_company_logo_claim', rpcArgs);

    if (relError) {
      console.error('company_logo_resolve_release_failed');
      if (params.stagedObjectPath) {
        await enqueueStorageCleanup(supabase, params.stagedObjectPath, auth.userId, companyId);
      }
      return {
        outcome: params.outcome === 'ambiguous' ? 'deferred' : params.outcome,
        retryAt: params.pauseUntil ? params.pauseUntil.toISOString() : null,
        companyRevision: claim.company_revision,
      };
    }

    const row = unwrapSingleRow<ReleaseRpcRow>(relData);
    return {
      outcome: row?.outcome ?? (params.outcome === 'ambiguous' ? 'deferred' : params.outcome),
      retryAt: row?.retry_at ?? null,
      companyRevision: row?.company_revision ?? claim.company_revision,
    };
  };

  const currentTime = deps.now ?? (() => new Date());
  const claimIdentity = {
    p_user_id: auth.userId,
    p_company_id: companyId,
    p_claim_token: claimToken,
    p_expected_revision: expectedRevision,
  };

  const computeRetryAfterSeconds = (retryAt: string | null | undefined, now: Date): number | null => {
    if (!retryAt) return null;
    const seconds = Math.ceil((Date.parse(retryAt) - now.getTime()) / 1000);
    return seconds > 0 ? Math.min(seconds, 2_147_483_647) : null;
  };

  let stagedObjectPath: string | null = null;
  let primaryCallBilled = false;

  const reserveExtraBudgetCall = async (provider: Provider) => {
    const { data, error } = await supabase.rpc('reserve_company_logo_followup', {
      ...claimIdentity,
      p_provider: provider,
      p_monthly_call_limit: provider === 'hunter' ? hunterLimit : monthlyLimit,
      p_now: currentTime().toISOString(),
    });
    return error ? null : unwrapSingleRow<ReserveBudgetRow>(data);
  };

  const settleBudgetCall = async (params: {
    provider: Provider;
    billed: boolean;
    separateReservation: boolean;
    pauseReason?: 'rate_limited' | 'credits_exhausted' | null;
    pauseUntil?: Date | null;
  }) => {
    if (!params.separateReservation) primaryCallBilled = params.billed;
    if (params.billed && !params.pauseReason) return;

    // Release must never refund a reservation managed by this RPC. A failed
    // response leaves its disposition uncertain, so retain the reservation.
    if (!params.separateReservation) primaryCallBilled = true;
    const { error } = await supabase.rpc('finish_company_logo_provider_call', {
      p_provider: params.provider,
      p_count_provider_call: params.billed,
      p_pause_provider_reason: params.pauseReason ?? null,
      p_pause_until: params.pauseUntil?.toISOString() ?? null,
      p_now: currentTime().toISOString(),
    });
    if (error) throw new Error('provider settlement failed');
  };

  const guardedProviderFetch = () => {
    let started = false;
    let blocked = false;
    let checkingDispatch = false;
    const guardedFetch: typeof fetch = async (url, init) => {
      checkingDispatch = true;
      try {
        const { data, error } = await supabase.rpc('can_continue_company_logo_resolution', {
          ...claimIdentity,
          p_now: currentTime().toISOString(),
        });
        if (error || data !== true) {
          blocked = true;
          throw new Error('company logo claim no longer eligible');
        }
      } finally {
        checkingDispatch = false;
      }
      init?.signal?.throwIfAborted();
      started = true;
      return fetchImpl(url, init);
    };
    return {
      fetch: guardedFetch,
      wasBlocked: () => blocked,
      wasStarted: () => started,
      isCheckingDispatch: () => checkingDispatch,
    };
  };

  const client = trackClientDisconnect(res);

  type SearchStepOutcome =
    | { ok: true; domain: string; provenance: DiscoveredDomainProvenance }
    | { ok: false; response: unknown };

  const executeBrandSearchStep = async (
    displayName: string,
    hints: ReturnType<typeof evaluateDomainHints>,
    useExtraBudget: boolean,
    alreadyTriedMissingDomain?: string
  ): Promise<SearchStepOutcome> => {
    const sanitized = sanitizeServerCompanySearchName(displayName);
    if (sanitized.ok === false) {
      const released = await releaseClaim({
        outcome: 'missing',
        errorCode: alreadyTriedMissingDomain ? 'logo_not_found' : 'unsafe_search_query',
        countProviderCall: primaryCallBilled,
      });
      return {
        ok: false,
        response: res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        }),
      };
    }

    if (useExtraBudget) {
      const reservation = await reserveExtraBudgetCall('logo_dev');
      if (!reservation?.allowed) {
        client.signal.throwIfAborted();
        const released = await releaseClaim({
          outcome: reservation?.pause_reason === 'disabled' ? 'disabled' : 'deferred',
          errorCode: 'provider_budget_exhausted',
          retryAfterSeconds: computeRetryAfterSeconds(reservation?.retry_at, currentTime()),
          countProviderCall: primaryCallBilled,
        });
        return {
          ok: false,
          response: res.status(200).json({
            outcome: released.outcome,
            revision: claim.company_revision,
            ...(released.retryAt ? { retryAt: released.retryAt } : {}),
          }),
        };
      }
    }

    const providerFetch = guardedProviderFetch();
    if (!useExtraBudget) primaryCallBilled = true;
    const searchResult = await searchBrandsFromLogoDev({
      query: sanitized.query,
      secretKey,
      limit: MAX_SEARCH_CANDIDATES,
      timeoutMs,
      signal: client.signal,
      fixtureOrigin,
      fetchImpl: providerFetch.fetch,
      isCheckingDispatch: providerFetch.isCheckingDispatch,
      nowMs: currentTime().getTime(),
    });

    if (providerFetch.wasBlocked()) {
      if (useExtraBudget) {
        await settleBudgetCall({ provider: 'logo_dev', separateReservation: true, billed: providerFetch.wasStarted() });
      } else {
        primaryCallBilled = providerFetch.wasStarted();
      }
      await releaseClaim({ outcome: 'disabled', countProviderCall: primaryCallBilled });
      return { ok: false, response: res.status(200).json({ outcome: 'disabled', revision: claim.company_revision }) };
    }

    if (searchResult.kind === 'rate_limited') {
      const billed = Boolean(searchResult.providerCallBilled);
      const pauseSeconds = searchResult.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_PAUSE_SECONDS;
      const pauseUntil = new Date((deps.now ?? (() => new Date()))().getTime() + pauseSeconds * 1000);
      if (useExtraBudget) {
        await settleBudgetCall({
          provider: 'logo_dev',
          separateReservation: true,
          billed: billed,
          pauseReason: 'rate_limited',
          pauseUntil,
        });
      } else {
        primaryCallBilled = billed;
      }
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: 'provider_rate_limited',
        retryAfterSeconds: pauseSeconds,
        pauseReason: 'rate_limited',
        pauseUntil,
        countProviderCall: useExtraBudget ? primaryCallBilled : billed,
      });
      return {
        ok: false,
        response: res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        }),
      };
    }

    if (searchResult.kind === 'credits_exhausted') {
      const pauseUntil = startOfNextUtcMonth((deps.now ?? (() => new Date()))());
      if (useExtraBudget) {
        await settleBudgetCall({
          provider: 'logo_dev',
          separateReservation: true,
          billed: false,
          pauseReason: 'credits_exhausted',
          pauseUntil,
        });
      }
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: 'provider_credits_exhausted',
        pauseReason: 'credits_exhausted',
        pauseUntil,
        countProviderCall: useExtraBudget ? primaryCallBilled : false,
      });
      return {
        ok: false,
        response: res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        }),
      };
    }

    if (searchResult.kind === 'transient_error') {
      const billed = countLogoDevFailure(searchResult, providerFetch.wasStarted());
      if (useExtraBudget) {
        await settleBudgetCall({ provider: 'logo_dev', separateReservation: true, billed });
      } else {
        primaryCallBilled = billed;
      }
      client.signal.throwIfAborted();
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: searchResult.errorCode,
        retryAfterSeconds: searchResult.retryAfterSeconds ?? null,
        countProviderCall: useExtraBudget ? primaryCallBilled : billed,
      });
      return {
        ok: false,
        response: res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        }),
      };
    }

    if (!useExtraBudget) primaryCallBilled = true;

    const evaluation = evaluateAutomaticSearchResult(displayName, searchResult.candidates, {
      unvalidatedAgentDomains: hints.unvalidatedAgentDomains,
      unvalidatedListingDomains: hints.unvalidatedListingDomains,
      missingListingDomain: alreadyTriedMissingDomain,
    });

    if (evaluation.kind === 'missing') {
      const released = await releaseClaim({
        outcome: 'missing',
        errorCode: alreadyTriedMissingDomain ? 'logo_not_found' : 'search_no_results',
        countProviderCall: true,
      });
      return {
        ok: false,
        response: res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        }),
      };
    }

    if (evaluation.kind === 'ambiguous') {
      const released = await releaseClaim({
        outcome: 'ambiguous',
        errorCode: 'search_ambiguous',
        countProviderCall: true,
        candidates: evaluation.candidates,
      });
      return {
        ok: false,
        response: res.status(200).json({
          outcome: released.outcome,
          revision: released.companyRevision ?? claim.company_revision,
          ...(released.outcome === 'ambiguous' ? { candidates: evaluation.candidates } : {}),
        }),
      };
    }

    if (alreadyTriedMissingDomain && evaluation.domain === alreadyTriedMissingDomain) {
      const released = await releaseClaim({
        outcome: 'missing',
        errorCode: 'logo_not_found',
        countProviderCall: true,
      });
      return {
        ok: false,
        response: res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        }),
      };
    }

    return {
      ok: true,
      domain: evaluation.domain,
      provenance: alreadyTriedMissingDomain ? 'provider_exact' : evaluation.provenance,
    };
  };

  try {
    client.signal.throwIfAborted();
    let domain: string;
    let resolvedDomainProvenance: DiscoveredDomainProvenance | null = null;
    let needsReservation = false;
    let evaluatedHints: ReturnType<typeof evaluateDomainHints> | null = null;
    const displayName = claim.display_name?.trim() || '';

    if (isConfirmedClaimDomain(claim)) {
      domain = claim.website_domain!;
    } else if (claim.website_domain && claim.domain_provenance &&
        ['provider_exact', 'agent_hint', 'job_link_hint'].includes(claim.domain_provenance)) {
      domain = claim.website_domain;
      resolvedDomainProvenance = claim.domain_provenance as DiscoveredDomainProvenance;
    } else {
      evaluatedHints = evaluateDomainHints(
        displayName,
        Array.isArray(claim.hint_domains) ? claim.hint_domains : [],
        Array.isArray(claim.listing_links) ? claim.listing_links : []
      );

      if (evaluatedHints.kind === 'conflicting') {
        const candidates = evaluatedHints.conflictingCandidates ?? [];
        const released = await releaseClaim({
          outcome: 'ambiguous',
          errorCode: 'conflicting_domain_hints',
          countProviderCall: false,
          candidates,
        });
        return res.status(200).json({
          outcome: released.outcome,
          revision: released.companyRevision ?? claim.company_revision,
          ...(released.outcome === 'ambiguous' ? { candidates } : {}),
        });
      }

      if (evaluatedHints.kind === 'validated' && evaluatedHints.domain && evaluatedHints.provenance) {
        domain = evaluatedHints.domain;
        resolvedDomainProvenance = evaluatedHints.provenance;
      } else {
        if (reservedProvider === 'hunter') {
          const released = await releaseClaim({
            outcome: primaryRetryAt ? 'deferred' : 'disabled',
            retryAfterSeconds: computeRetryAfterSeconds(primaryRetryAt, currentTime()),
            countProviderCall: false,
          });
          return res.status(200).json({
            outcome: released.outcome, revision: claim.company_revision,
            ...(released.retryAt ? { retryAt: released.retryAt } : {}),
          });
        }
        const searchStep = await executeBrandSearchStep(displayName, evaluatedHints, false);
        if (searchStep.ok === false) {
          return searchStep.response;
        }

        needsReservation = true;
        domain = searchStep.domain;
        resolvedDomainProvenance = searchStep.provenance;
      }
    }

    let provider = reservedProvider;
    let processed: Awaited<ReturnType<typeof processCompanyLogoImage>> | undefined;
    let nextEtag: string | null = null;
    let primaryFailure = primaryRetryAt ? 'provider_budget_exhausted' : null;
    const retryDelay = (retryAt?: string | null, seconds = 0) => {
      const now = currentTime();
      return Math.max(
        seconds,
        computeRetryAfterSeconds(retryAt, now) ?? 0,
        computeRetryAfterSeconds(primaryRetryAt, now) ?? 0,
      ) || null;
    };

    // At most one hint correction and one secondary request per target.
    for (;;) {
      const now = (deps.now ?? (() => new Date()))();
      const existingEtag = claim.logo_provider === provider && claim.website_domain === domain &&
        claim.logo_object_path ? claim.logo_etag : null;
      if (needsReservation) {
        const budget = await reserveExtraBudgetCall(provider);
        if (!budget?.allowed) client.signal.throwIfAborted();
        if (budget?.pause_reason === 'disabled') {
          await releaseClaim({ outcome: 'disabled', countProviderCall: primaryCallBilled });
          return res.status(200).json({ outcome: 'disabled', revision: claim.company_revision });
        }
        if (!budget?.allowed) {
          if (budget && provider === 'logo_dev' && hunterEnabled && isAllowedPublicLookupDomain(domain)) {
            primaryFailure = 'provider_budget_exhausted';
            primaryRetryAt = budget.retry_at;
            provider = 'hunter';
            continue;
          }
          const released = await releaseClaim({
            outcome: 'deferred', errorCode: 'provider_budget_exhausted',
            retryAfterSeconds: retryDelay(budget?.retry_at), countProviderCall: primaryCallBilled,
          });
          return res.status(200).json({ outcome: released.outcome, revision: claim.company_revision, retryAt: released.retryAt });
        }
      }

      const providerFetch = guardedProviderFetch();
      const options = { domain, existingEtag, signal: client.signal, fixtureOrigin, fetchImpl: providerFetch.fetch, nowMs: now.getTime() };
      if (!needsReservation) primaryCallBilled = true;
      let result: LogoDevFetchResult = provider === 'hunter'
        ? await fetchHunterLogo({ ...options, placeholders, timeoutMs: deps.providerTimeoutMs ?? HUNTER_REQUEST_TIMEOUT_MS })
        : await fetchLogoFromLogoDev({
          ...options, secretKey, timeoutMs, hasExistingObject: Boolean(existingEtag),
          isCheckingDispatch: providerFetch.isCheckingDispatch,
        });
      if (providerFetch.wasBlocked()) {
        if (needsReservation) {
          await settleBudgetCall({ provider, separateReservation: true, billed: providerFetch.wasStarted() });
        } else {
          primaryCallBilled = providerFetch.wasStarted();
        }
        await releaseClaim({ outcome: 'disabled', countProviderCall: primaryCallBilled });
        return res.status(200).json({ outcome: 'disabled', revision: claim.company_revision });
      }
      if (result.kind === 'downloaded') {
        try {
          processed = await processCompanyLogoImage(result.bytes);
        } catch (error) {
          result = { kind: 'transient_error', providerCallBilled: true,
            errorCode: error instanceof LogoImageError ? error.code : 'invalid_image' };
        }
      }
      if (result.kind === 'downloaded' || result.kind === 'unchanged') {
        nextEtag = result.etag;
        primaryCallBilled = true;
        break;
      }

      const billed = (provider === 'hunter' && providerFetch.wasStarted()) || result.kind === 'missing' || result.kind === 'indexing' ||
        (result.kind === 'transient_error' && countLogoDevFailure(result, providerFetch.wasStarted())) ||
        (result.kind === 'rate_limited' && Boolean(result.providerCallBilled));
      const pauseReason = result.kind === 'rate_limited' || result.kind === 'credits_exhausted' ? result.kind : null;
      const delay = 'retryAfterSeconds' in result ? result.retryAfterSeconds : null;
      const failedAt = (deps.now ?? (() => new Date()))();
      const pauseUntil = pauseReason === 'credits_exhausted' ? startOfNextUtcMonth(failedAt)
        : pauseReason ? new Date(failedAt.getTime() + (delay ?? DEFAULT_RATE_LIMIT_PAUSE_SECONDS) * 1000) : null;
      const code = result.kind === 'transient_error' ? result.errorCode
        : result.kind === 'missing' ? 'logo_not_found' : 'provider_' + result.kind;
      const fallback = !client.signal.aborted && provider === 'logo_dev' && hunterEnabled && result.kind !== 'indexing' &&
        isAllowedPublicLookupDomain(domain);

      if (fallback && result.kind !== 'missing') {
        primaryFailure = code;
        primaryRetryAt = pauseUntil?.toISOString() ??
          (delay ? new Date(failedAt.getTime() + delay * 1000).toISOString() : null);
      }

      if (needsReservation || fallback) {
        await settleBudgetCall({ provider, billed, separateReservation: needsReservation, pauseReason, pauseUntil });
      } else {
        primaryCallBilled = billed;
      }
      if (!pauseReason) client.signal.throwIfAborted();
      if (fallback) {
        provider = 'hunter';
        needsReservation = true;
        continue;
      }

      if (result.kind === 'missing' && !primaryFailure && resolvedDomainProvenance === 'job_link_hint' &&
          evaluatedHints && reservedProvider === 'logo_dev') {
        const search = await executeBrandSearchStep(displayName, evaluatedHints, true, domain);
        if (search.ok === false) return search.response;
        domain = search.domain;
        resolvedDomainProvenance = search.provenance;
        provider = 'logo_dev';
        needsReservation = true;
        continue;
      }

      const released = await releaseClaim({
        outcome: result.kind === 'missing' && !primaryFailure ? 'missing' : 'deferred',
        errorCode: result.kind === 'missing' && primaryFailure ? primaryFailure : code,
        retryAfterSeconds: retryDelay(pauseUntil?.toISOString(), delay ?? 0),
        pauseReason: needsReservation ? null : pauseReason,
        pauseUntil: needsReservation ? null : pauseUntil,
        countProviderCall: primaryCallBilled,
      });
      return res.status(200).json({
        outcome: released.outcome, revision: claim.company_revision,
        ...(released.retryAt ? { retryAt: released.retryAt } : {}),
      });
    }

    client.signal.throwIfAborted();
    if (processed) {
      const candidatePath = `${auth.userId}/${companyId}/${generateUuid()}.${processed.extension}`;

      const { error: uploadError } = await supabase.storage
        .from(COMPANY_LOGOS_BUCKET)
        .upload(candidatePath, processed.buffer, {
          contentType: processed.contentType,
          cacheControl: '31536000',
          upsert: false,
        });

      if (uploadError) {
        client.signal.throwIfAborted();
        console.error('company_logo_storage_upload_failed');
        const released = await releaseClaim({
          outcome: 'deferred',
          errorCode: 'storage_upload_failed',
          countProviderCall: true,
        });
        return res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        });
      }

      stagedObjectPath = candidatePath;
    }

    client.signal.throwIfAborted();
    const commitNow = (deps.now ?? (() => new Date()))();
    const commitArgs: Record<string, unknown> = {
      p_user_id: auth.userId,
      p_company_id: companyId,
      p_expected_revision: expectedRevision,
      p_claim_token: claimToken,
      p_expected_domain: domain,
      p_provider: provider,
      p_staged_object_path: stagedObjectPath,
      p_logo_etag: nextEtag,
      p_now: commitNow.toISOString(),
    };
    if (resolvedDomainProvenance !== null) {
      commitArgs.p_resolved_domain_provenance = resolvedDomainProvenance;
    }

    const { data: commitData, error: commitError } = await supabase.rpc(
      'commit_company_logo_resolution',
      commitArgs
    );

    if (commitError) {
      console.error('company_logo_resolve_commit_failed');
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: 'commit_failed',
        countProviderCall: true,
        stagedObjectPath,
      });
      await drainCompanyLogoCleanupQueue(supabase, commitNow).catch(() => {});
      return res.status(200).json({
        outcome: released.outcome,
        revision: claim.company_revision,
        ...(released.retryAt ? { retryAt: released.retryAt } : {}),
      });
    }

    const committed = unwrapSingleRow<CommitRpcRow>(commitData);

    // Best-effort cleanup of replaced or rejected staged objects via Storage API.
    await drainCompanyLogoCleanupQueue(supabase, commitNow).catch(() => {});

    if (!committed || committed.outcome === 'not_found') {
      return res.status(404).json({ code: 'not_found', error: 'Company not found' });
    }

    if (!committed.committed) {
      if (committed.outcome === 'disabled') {
        return res.status(200).json({
          outcome: 'disabled',
          revision: committed.company_revision,
        });
      }

      return res.status(409).json({
        code: 'revision_conflict',
        error: 'Company changed before logo commit',
        revision: committed.company_revision,
      });
    }

    return res.status(200).json({
      outcome: 'ready',
      revision: committed.company_revision,
      logoObjectPath: committed.logo_object_path,
      logoProvider: committed.logo_provider,
      logoVerifiedAt: committed.logo_verified_at,
      ...(resolvedDomainProvenance !== null
        ? {
            websiteDomain: committed.website_domain ?? domain,
            domainProvenance: committed.domain_provenance ?? resolvedDomainProvenance,
          }
        : {}),
    });
  } catch {
    const errorCode = client.signal.aborted ? 'client_disconnected' : 'unexpected_error';
    if (!client.signal.aborted) console.error('company_logo_resolve_unexpected_error');
    const released = await releaseClaim({
      outcome: 'deferred',
      errorCode,
      retryAfterSeconds: computeRetryAfterSeconds(primaryRetryAt, currentTime()),
      countProviderCall: primaryCallBilled,
      stagedObjectPath,
    });
    if (stagedObjectPath) {
      await drainCompanyLogoCleanupQueue(supabase, (deps.now ?? (() => new Date()))()).catch(() => {});
    }
    return res.status(200).json({
      outcome: released.outcome,
      revision: claim.company_revision,
      ...(released.retryAt ? { retryAt: released.retryAt } : {}),
    });
  } finally {
    client.dispose();
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handleResolveCompanyLogo(req, res);
}
