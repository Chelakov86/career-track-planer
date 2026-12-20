import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import {
  createSlidingWindowRateLimiter,
  isSameOriginRequest,
  setNoStoreHeaders,
  validateResolvePayload,
  verifySupabaseSessionOwner,
  type RateLimiter,
} from '../utils/companyLogos/auth.js';
import {
  COMPANY_LOGOS_BUCKET,
  drainCompanyLogoCleanupQueue,
  enqueueStorageCleanup,
} from '../utils/companyLogos/cleanup.js';
import { LogoImageError, processCompanyLogoImage } from '../utils/companyLogos/image.js';
import {
  fetchLogoFromLogoDev,
  parseLocalTestFixtureOrigin,
  PROVIDER_REQUEST_TIMEOUT_MS,
} from '../utils/companyLogos/logoDev.js';

const DEFAULT_CLAIM_TTL_SECONDS = 30;
const DEFAULT_MAX_CONCURRENT_CLAIMS = 2;
const DEFAULT_FRESHNESS_DAYS = 90;
const DEFAULT_MONTHLY_CALL_LIMIT = 250;
const DEFAULT_RATE_LIMIT_PAUSE_SECONDS = 15 * 60;

const sharedRateLimiter = createSlidingWindowRateLimiter();

interface ClaimRpcRow {
  status: 'not_found' | 'revision_conflict' | 'done' | 'claimed';
  outcome: 'ready' | 'pending' | 'disabled' | 'deferred' | 'missing' | null;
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
}

interface CommitRpcRow {
  committed: boolean;
  outcome: 'ready' | 'disabled' | 'conflict' | 'not_found';
  company_revision: number | null;
  logo_object_path: string | null;
  logo_provider: string | null;
  logo_etag: string | null;
  logo_verified_at: string | null;
}

interface ReleaseRpcRow {
  outcome: 'missing' | 'deferred' | 'disabled';
  retry_at: string | null;
  attempt_count: number;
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

function createServiceClient(env: NodeJS.ProcessEnv): SupabaseClient | null {
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const serviceRoleKey = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) return null;
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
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

  const supabase = deps.supabase ?? createServiceClient(env);
  if (!supabase) {
    console.error('company_logo_resolve_misconfigured');
    return res.status(500).json({ code: 'server_configuration_error', error: 'Service unavailable' });
  }

  const auth = await verifySupabaseSessionOwner(supabase, req);
  if (auth.ok === false) {
    return res.status(auth.status).json({ code: auth.code, error: auth.error });
  }

  const nowDate = (deps.now ?? (() => new Date()))();
  const nowIso = nowDate.toISOString();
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
  const secretKey = env.LOGO_DEV_SECRET_KEY?.trim() || '';

  // Keep outbound provider traffic behind a deployment switch that defaults off,
  // while still enforcing ownership (404) and revision guards (409).
  if (!lookupSwitchEnabled || !secretKey) {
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

  const { data: claimData, error: claimError } = await supabase.rpc('claim_company_logo_resolution', {
    p_user_id: auth.userId,
    p_company_id: companyId,
    p_expected_revision: expectedRevision,
    p_provider: 'logo_dev',
    p_claim_ttl_seconds: DEFAULT_CLAIM_TTL_SECONDS,
    p_max_concurrent: DEFAULT_MAX_CONCURRENT_CLAIMS,
    p_freshness_days: DEFAULT_FRESHNESS_DAYS,
    p_monthly_call_limit: parseMonthlyCallLimit(env),
    p_now: nowIso,
  });

  if (claimError) {
    console.error('company_logo_resolve_claim_failed');
    return res.status(500).json({ code: 'internal_error', error: 'Failed to claim logo resolution' });
  }

  const claim = unwrapSingleRow<ClaimRpcRow>(claimData);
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

    return res.status(200).json({
      outcome: claim.outcome ?? 'disabled',
      revision: claim.company_revision,
      ...(claim.retry_at ? { retryAt: claim.retry_at } : {}),
    });
  }

  // Claim acquired: dispatch bounded Logo.dev server download for the confirmed domain.
  const claimToken = claim.claim_token!;
  const domain = claim.website_domain!;
  const fixtureOrigin =
    env.VERCEL_ENV === 'production'
      ? null
      : parseLocalTestFixtureOrigin(env.COMPANY_LOGOS_TEST_FIXTURE_ORIGIN);
  const fetchImpl = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.providerTimeoutMs ?? PROVIDER_REQUEST_TIMEOUT_MS;
  const generateUuid = deps.uuid ?? randomUUID;

  const releaseClaim = async (params: {
    outcome: 'missing' | 'deferred' | 'disabled';
    errorCode?: string | null;
    retryAfterSeconds?: number | null;
    pauseReason?: 'rate_limited' | 'credits_exhausted' | null;
    pauseUntil?: Date | null;
    countProviderCall?: boolean;
    stagedObjectPath?: string | null;
  }): Promise<{ outcome: 'missing' | 'deferred' | 'disabled'; retryAt: string | null }> => {
    const releaseNow = (deps.now ?? (() => new Date()))();
    const { data: relData, error: relError } = await supabase.rpc('release_company_logo_claim', {
      p_user_id: auth.userId,
      p_company_id: companyId,
      p_claim_token: claimToken,
      p_outcome: params.outcome,
      p_error_code: params.errorCode ?? null,
      p_retry_after_seconds: params.retryAfterSeconds ?? null,
      p_provider: 'logo_dev',
      p_pause_provider_reason: params.pauseReason ?? null,
      p_pause_until: params.pauseUntil ? params.pauseUntil.toISOString() : null,
      p_count_provider_call: Boolean(params.countProviderCall),
      p_staged_object_path: params.stagedObjectPath ?? null,
      p_now: releaseNow.toISOString(),
    });

    if (relError) {
      console.error('company_logo_resolve_release_failed');
      if (params.stagedObjectPath) {
        await enqueueStorageCleanup(supabase, params.stagedObjectPath, auth.userId, companyId);
      }
      return {
        outcome: params.outcome,
        retryAt: params.pauseUntil ? params.pauseUntil.toISOString() : null,
      };
    }

    const row = unwrapSingleRow<ReleaseRpcRow>(relData);
    return {
      outcome: row?.outcome ?? params.outcome,
      retryAt: row?.retry_at ?? null,
    };
  };

  let stagedObjectPath: string | null = null;
  let providerCallBilled = false;

  try {
    const providerResult = await fetchLogoFromLogoDev({
      domain,
      secretKey,
      existingEtag: claim.logo_etag,
      hasExistingObject: Boolean(claim.logo_object_path),
      timeoutMs,
      fixtureOrigin,
      fetchImpl,
      nowMs: nowDate.getTime(),
    });

    if (providerResult.kind === 'missing') {
      providerCallBilled = true;
      const released = await releaseClaim({
        outcome: 'missing',
        errorCode: 'logo_not_found',
        countProviderCall: true,
      });
      return res.status(200).json({
        outcome: released.outcome,
        revision: claim.company_revision,
        ...(released.retryAt ? { retryAt: released.retryAt } : {}),
      });
    }

    if (providerResult.kind === 'indexing') {
      providerCallBilled = true;
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: 'provider_indexing',
        retryAfterSeconds: providerResult.retryAfterSeconds,
        countProviderCall: true,
      });
      return res.status(200).json({
        outcome: released.outcome,
        revision: claim.company_revision,
        ...(released.retryAt ? { retryAt: released.retryAt } : {}),
      });
    }

    if (providerResult.kind === 'rate_limited') {
      providerCallBilled = Boolean(providerResult.providerCallBilled);
      const pauseSeconds = providerResult.retryAfterSeconds ?? DEFAULT_RATE_LIMIT_PAUSE_SECONDS;
      const pauseUntil = new Date((deps.now ?? (() => new Date()))().getTime() + pauseSeconds * 1000);
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: 'provider_rate_limited',
        retryAfterSeconds: pauseSeconds,
        pauseReason: 'rate_limited',
        pauseUntil,
        countProviderCall: providerCallBilled,
      });
      return res.status(200).json({
        outcome: released.outcome,
        revision: claim.company_revision,
        ...(released.retryAt ? { retryAt: released.retryAt } : {}),
      });
    }

    if (providerResult.kind === 'credits_exhausted') {
      const pauseUntil = startOfNextUtcMonth((deps.now ?? (() => new Date()))());
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: 'provider_credits_exhausted',
        pauseReason: 'credits_exhausted',
        pauseUntil,
        countProviderCall: false,
      });
      return res.status(200).json({
        outcome: released.outcome,
        revision: claim.company_revision,
        ...(released.retryAt ? { retryAt: released.retryAt } : {}),
      });
    }

    if (providerResult.kind === 'transient_error') {
      providerCallBilled = Boolean(providerResult.providerCallBilled);
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: providerResult.errorCode,
        retryAfterSeconds: providerResult.retryAfterSeconds ?? null,
        countProviderCall: providerCallBilled,
      });
      return res.status(200).json({
        outcome: released.outcome,
        revision: claim.company_revision,
        ...(released.retryAt ? { retryAt: released.retryAt } : {}),
      });
    }

    providerCallBilled = true;

    let nextEtag: string | null = null;
    if (providerResult.kind === 'unchanged') {
      nextEtag = providerResult.etag;
    } else {
      let processed;
      try {
        processed = await processCompanyLogoImage(providerResult.bytes);
      } catch (imageError) {
        const errorCode = imageError instanceof LogoImageError ? imageError.code : 'invalid_image';
        const released = await releaseClaim({
          outcome: 'deferred',
          errorCode,
          countProviderCall: true,
        });
        return res.status(200).json({
          outcome: released.outcome,
          revision: claim.company_revision,
          ...(released.retryAt ? { retryAt: released.retryAt } : {}),
        });
      }

      nextEtag = providerResult.etag;
      const candidatePath = `${auth.userId}/${companyId}/${generateUuid()}.${processed.extension}`;

      const { error: uploadError } = await supabase.storage
        .from(COMPANY_LOGOS_BUCKET)
        .upload(candidatePath, processed.buffer, {
          contentType: processed.contentType,
          cacheControl: '31536000',
          upsert: false,
        });

      if (uploadError) {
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

    const commitNow = (deps.now ?? (() => new Date()))();
    const { data: commitData, error: commitError } = await supabase.rpc('commit_company_logo_resolution', {
      p_user_id: auth.userId,
      p_company_id: companyId,
      p_expected_revision: expectedRevision,
      p_claim_token: claimToken,
      p_expected_domain: domain,
      p_provider: 'logo_dev',
      p_staged_object_path: stagedObjectPath,
      p_logo_etag: nextEtag,
      p_now: commitNow.toISOString(),
    });

    if (commitError) {
      console.error('company_logo_resolve_commit_failed');
      const released = await releaseClaim({
        outcome: 'deferred',
        errorCode: 'commit_failed',
        countProviderCall: providerCallBilled,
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
    });
  } catch {
    console.error('company_logo_resolve_unexpected_error');
    const released = await releaseClaim({
      outcome: 'deferred',
      errorCode: 'unexpected_error',
      countProviderCall: providerCallBilled,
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
  }
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handleResolveCompanyLogo(req, res);
}
