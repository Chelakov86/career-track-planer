import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createCompanyLogoServiceClient,
  createSlidingWindowRateLimiter,
  isCompanyLogoRevision,
  isCompanyLogoUuid,
  isSameOriginRequest,
  setNoStoreHeaders,
  verifySupabaseSessionOwner,
} from '../_utils/companyLogos/auth.js';
import { drainCompanyLogoCleanupQueue } from '../_utils/companyLogos/cleanup.js';

const rateLimiter = createSlidingWindowRateLimiter();

export async function handleSaveCompanyLogo(
  req: VercelRequest,
  res: VercelResponse,
  { env = process.env, supabase = createCompanyLogoServiceClient(env) }: {
    env?: NodeJS.ProcessEnv;
    supabase?: SupabaseClient | null;
  } = {}
) {
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ code: 'method_not_allowed' });
  }
  if (!isSameOriginRequest(req, env)) {
    return res.status(403).json({ code: 'forbidden_origin' });
  }
  if (!supabase) {
    return res.status(500).json({ code: 'server_configuration_error' });
  }
  const auth = await verifySupabaseSessionOwner(supabase, req);
  if (auth.ok === false) {
    return res.status(auth.status).json({ code: auth.code, error: auth.error });
  }

  const { companyId, expectedRevision, mode, jobId, expectedAssociationRevision } = req.body ?? {};
  const hasJobGuard = jobId !== undefined || expectedAssociationRevision !== undefined;
  if (!isCompanyLogoUuid(companyId) || !isCompanyLogoRevision(expectedRevision) ||
      (mode !== 'automatic' && mode !== 'generated') ||
      (hasJobGuard && (!isCompanyLogoUuid(jobId) || !isCompanyLogoRevision(expectedAssociationRevision)))) {
    return res.status(400).json({ code: 'invalid_request' });
  }

  const limit = rateLimiter.consume(auth.userId);
  if (limit.allowed === false) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    return res.status(429).json({ code: 'rate_limited', retryAt: limit.retryAt });
  }

  const { data, error } = await supabase.rpc('save_company_logo_mode', {
    p_user_id: auth.userId,
    p_company_id: companyId,
    p_expected_revision: expectedRevision,
    p_mode: mode,
    p_job_id: jobId ?? null,
    p_expected_association_revision: expectedAssociationRevision ?? null,
  });
  const company = Array.isArray(data) ? data[0] : data;
  if (error?.code === 'P0002') return res.status(404).json({ code: 'company_not_found' });
  if (error?.code === '40001') {
    const code = error.message === 'association_revision_conflict'
      ? 'association_revision_conflict'
      : 'company_revision_conflict';
    return res.status(409).json({ code });
  }
  if (error || !company) {
    console.error('company_logo_mode_save_failed');
    return res.status(500).json({ code: 'internal_error' });
  }
  await drainCompanyLogoCleanupQueue(supabase).catch(() => {});
  return res.status(200).json({ company });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handleSaveCompanyLogo(req, res);
}
