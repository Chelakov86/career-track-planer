import type { VercelRequest, VercelResponse } from '@vercel/node';
import type { SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import {
  createCompanyLogoServiceClient,
  createSlidingWindowRateLimiter,
  isCompanyLogoRevision,
  isCompanyLogoUuid,
  isSameOriginRequest,
  setNoStoreHeaders,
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
  isMultipartFormDataRequest,
  parseMultipartLogoUpload,
} from '../_utils/companyLogos/upload.js';

const sharedRateLimiter = createSlidingWindowRateLimiter();

interface SaveUploadRpcRow {
  committed: boolean;
  error_code: string | null;
  company: Record<string, unknown> | null;
}

export interface SaveCompanyLogoDependencies {
  env?: NodeJS.ProcessEnv;
  supabase?: SupabaseClient | null;
  rateLimiter?: RateLimiter;
  uuid?: () => string;
  now?: () => Date;
}

function mapImageErrorToStatus(code: LogoImageError['code']): 400 | 413 | 415 {
  switch (code) {
    case 'image_too_large':
    case 'dimensions_exceeded':
      return 413;
    case 'unsupported_format':
    case 'animated_image_not_allowed':
      return 415;
    case 'empty_image':
    case 'invalid_image':
      return 400;
  }
}

export async function handleSaveCompanyLogo(
  req: VercelRequest,
  res: VercelResponse,
  deps: SaveCompanyLogoDependencies = {}
) {
  setNoStoreHeaders(res);
  if (req.method !== 'POST') {
    return res.status(405).json({ code: 'method_not_allowed' });
  }
  const env = deps.env ?? process.env;
  if (!isSameOriginRequest(req, env)) {
    return res.status(403).json({ code: 'forbidden_origin' });
  }
  const supabase = deps.supabase === undefined ? createCompanyLogoServiceClient(env) : deps.supabase;
  if (!supabase) {
    return res.status(500).json({ code: 'server_configuration_error' });
  }
  const auth = await verifySupabaseSessionOwner(supabase, req);
  if (auth.ok === false) {
    return res.status(auth.status).json({ code: auth.code, error: auth.error });
  }

  const nowDate = (deps.now ?? (() => new Date()))();
  const rateLimiter = deps.rateLimiter ?? sharedRateLimiter;

  if (isMultipartFormDataRequest(req)) {
    const limit = rateLimiter.consume(auth.userId, nowDate.getTime());
    if (limit.allowed === false) {
      res.setHeader('Retry-After', String(limit.retryAfterSeconds));
      return res.status(429).json({ code: 'rate_limited', retryAt: limit.retryAt });
    }

    const parsed = await parseMultipartLogoUpload(req);
    if (parsed.ok === false) {
      return res.status(parsed.status).json({ code: parsed.code });
    }

    const { companyId, expectedRevision, jobId, expectedAssociationRevision, fileBuffer } = parsed.value;

    let processed: Awaited<ReturnType<typeof processCompanyLogoImage>>;
    try {
      processed = await processCompanyLogoImage(fileBuffer);
    } catch (error) {
      if (error instanceof LogoImageError) {
        return res.status(mapImageErrorToStatus(error.code)).json({ code: error.code });
      }
      return res.status(400).json({ code: 'invalid_image' });
    }

    // Fast-path owner, revision, and association pre-checks before staging bytes
    // in Storage. The transactional RPC re-verifies all guards under locks.
    const { data: existingCompany, error: lookupError } = await supabase
      .from('companies')
      .select('id, revision, review_state')
      .eq('id', companyId)
      .eq('user_id', auth.userId)
      .maybeSingle();

    if (lookupError) {
      console.error('company_logo_upload_lookup_failed');
      return res.status(500).json({ code: 'internal_error' });
    }
    if (!existingCompany) {
      return res.status(404).json({ code: 'company_not_found' });
    }
    if (existingCompany.revision !== expectedRevision) {
      return res.status(409).json({ code: 'company_revision_conflict' });
    }
    if (existingCompany.review_state === 'conflict') {
      return res.status(409).json({ code: 'company_review_required' });
    }

    if (jobId !== null && expectedAssociationRevision !== null) {
      const { data: assocRow, error: assocError } = await supabase
        .from('job_companies')
        .select('company_id, revision, needs_review')
        .eq('user_id', auth.userId)
        .eq('job_id', jobId)
        .maybeSingle();

      if (assocError) {
        console.error('company_logo_upload_assoc_lookup_failed');
        return res.status(500).json({ code: 'internal_error' });
      }
      if (
        !assocRow ||
        assocRow.company_id !== companyId ||
        assocRow.revision !== expectedAssociationRevision ||
        assocRow.needs_review
      ) {
        return res.status(409).json({ code: 'association_revision_conflict' });
      }
    }

    const generateUuid = deps.uuid ?? randomUUID;
    const stagedObjectPath = `${auth.userId}/${companyId}/${generateUuid()}.${processed.extension}`;

    const { error: uploadError } = await supabase.storage
      .from(COMPANY_LOGOS_BUCKET)
      .upload(stagedObjectPath, processed.buffer, {
        contentType: processed.contentType,
        cacheControl: '31536000',
        upsert: false,
      });

    if (uploadError) {
      console.error('company_logo_upload_storage_failed');
      return res.status(500).json({ code: 'storage_upload_failed' });
    }

    const { data: commitData, error: commitError } = await supabase.rpc('save_company_logo_upload', {
      p_user_id: auth.userId,
      p_company_id: companyId,
      p_expected_revision: expectedRevision,
      p_staged_object_path: stagedObjectPath,
      p_job_id: jobId,
      p_expected_association_revision: expectedAssociationRevision,
    });

    if (commitError) {
      console.error('company_logo_upload_commit_failed');
      await enqueueStorageCleanup(supabase, stagedObjectPath, auth.userId, companyId);
      await drainCompanyLogoCleanupQueue(supabase, nowDate).catch(() => {});
      return res.status(500).json({ code: 'internal_error' });
    }

    const commitRow = (Array.isArray(commitData) ? commitData[0] : commitData) as
      | SaveUploadRpcRow
      | null
      | undefined;

    await drainCompanyLogoCleanupQueue(supabase, nowDate).catch(() => {});

    if (!commitRow) {
      await enqueueStorageCleanup(supabase, stagedObjectPath, auth.userId, companyId);
      await drainCompanyLogoCleanupQueue(supabase, nowDate).catch(() => {});
      return res.status(500).json({ code: 'internal_error' });
    }

    if (!commitRow.committed) {
      if (commitRow.error_code === 'company_not_found') {
        return res.status(404).json({ code: 'company_not_found' });
      }
      const conflictCode =
        commitRow.error_code === 'association_revision_conflict'
          ? 'association_revision_conflict'
          : commitRow.error_code === 'company_review_required'
            ? 'company_review_required'
            : 'company_revision_conflict';
      return res.status(409).json({ code: conflictCode });
    }

    if (!commitRow.company) {
      return res.status(500).json({ code: 'internal_error' });
    }

    return res.status(200).json({ company: commitRow.company });
  }

  const { companyId, expectedRevision, mode, jobId, expectedAssociationRevision } = req.body ?? {};
  const hasJobGuard = jobId !== undefined || expectedAssociationRevision !== undefined;
  if (!isCompanyLogoUuid(companyId) || !isCompanyLogoRevision(expectedRevision) ||
      (mode !== 'automatic' && mode !== 'generated') ||
      (hasJobGuard && (!isCompanyLogoUuid(jobId) || !isCompanyLogoRevision(expectedAssociationRevision)))) {
    return res.status(400).json({ code: 'invalid_request' });
  }

  const limit = rateLimiter.consume(auth.userId, nowDate.getTime());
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
  await drainCompanyLogoCleanupQueue(supabase, nowDate).catch(() => {});
  return res.status(200).json({ company });
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  return handleSaveCompanyLogo(req, res);
}
