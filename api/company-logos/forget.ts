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

export async function handleForgetCompany(
  req: VercelRequest,
  res: VercelResponse,
  supabase: SupabaseClient | null = createCompanyLogoServiceClient(process.env)
) {
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return res.status(405).json({ code: 'method_not_allowed' });
  }
  if (!isSameOriginRequest(req)) return res.status(403).json({ code: 'forbidden_origin' });
  if (!supabase) return res.status(500).json({ code: 'server_configuration_error' });

  const auth = await verifySupabaseSessionOwner(supabase, req);
  if (auth.ok === false) return res.status(auth.status).json({ code: auth.code });

  const { companyId, expectedRevision } = req.body ?? {};
  if (!isCompanyLogoUuid(companyId) || !isCompanyLogoRevision(expectedRevision)) {
    return res.status(400).json({ code: 'invalid_request' });
  }

  const limit = rateLimiter.consume(auth.userId);
  if (limit.allowed === false) {
    res.setHeader('Retry-After', String(limit.retryAfterSeconds));
    return res.status(429).json({ code: 'rate_limited', retryAt: limit.retryAt });
  }

  const { error } = await supabase.rpc('forget_company', {
    p_user_id: auth.userId,
    p_company_id: companyId,
    p_expected_revision: expectedRevision,
  });
  if (error?.code === 'P0002') return res.status(404).json({ code: 'company_not_found' });
  if (error?.code === '40001' || error?.code === '23503') {
    const code = error.message === 'company_revision_conflict' ? 'company_revision_conflict' : 'company_in_use';
    return res.status(409).json({ code });
  }
  if (error) {
    console.error('forget_company_failed');
    return res.status(500).json({ code: 'internal_error' });
  }

  await drainCompanyLogoCleanupQueue(supabase).catch(() => {
    console.error('forget_company_cleanup_failed');
  });
  return res.status(204).end();
}

export default function handler(req: VercelRequest, res: VercelResponse) {
  return handleForgetCompany(req, res);
}
