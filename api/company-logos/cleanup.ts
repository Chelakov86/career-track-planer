import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { SupabaseClient } from '@supabase/supabase-js';
import { createCompanyLogoServiceClient, setNoStoreHeaders } from '../_utils/companyLogos/auth.js';
import { drainCompanyLogoCleanupQueue } from '../_utils/companyLogos/cleanup.js';

interface CleanupDependencies {
  env?: NodeJS.ProcessEnv;
  supabase?: SupabaseClient | null;
  now?: () => Date;
}

export async function handleCompanyLogoCleanup(
  req: VercelRequest,
  res: VercelResponse,
  deps: CleanupDependencies = {}
) {
  setNoStoreHeaders(res);
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ code: 'method_not_allowed' });
  }

  const env = deps.env ?? process.env;
  if (!env.CRON_SECRET || req.headers.authorization !== `Bearer ${env.CRON_SECRET}`) {
    return res.status(401).json({ code: 'unauthorized' });
  }
  const supabase = deps.supabase === undefined ? createCompanyLogoServiceClient(env) : deps.supabase;
  if (!supabase) return res.status(500).json({ code: 'server_configuration_error' });

  try {
    const result = await drainCompanyLogoCleanupQueue(supabase, deps.now?.());
    return res.status(200).json(result);
  } catch {
    console.error('scheduled_company_logo_cleanup_failed');
    return res.status(500).json({ code: 'internal_error' });
  }
}

export default function handler(req: VercelRequest, res: VercelResponse) {
  return handleCompanyLogoCleanup(req, res);
}
