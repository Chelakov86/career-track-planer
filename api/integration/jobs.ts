import type { VercelRequest, VercelResponse } from '@vercel/node';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import {
  APPLICATION_STATUSES,
  findDuplicateJob,
  hasScope,
  hashIntegrationToken,
  isTokenExpired,
  localDateForOffset,
  mapJob,
  parseBearerToken,
  requiredPatchScopes,
  satisfiesPatchScopes,
  validateCreateJob,
  validatePatchJob
} from '../_utils/integration.js';

// Token-authenticated access to one user's Job Applications for external
// agents (e.g. Muse). The caller presents an Integration Token created in
// the app; only its SHA-256 hash is stored. The service-role client below
// bypasses RLS, so every query is explicitly scoped to the token owner's
// user_id. Application Events are written by the log_application_event
// database trigger on jobs insert/status update, exactly as for the UI:
// this endpoint never inserts into application_events itself.

interface TokenRow {
  id: string;
  user_id: string;
  name: string;
  scopes: string[];
  expires_at: string | null;
  revoked_at: string | null;
}

type AuthFailure = { status: number; code: string; error: string };

const insufficientScope = (required: string): AuthFailure => ({
  status: 403,
  code: 'insufficient_scope',
  error: `This token does not have the ${required} scope`
});

const createServiceClient = (): SupabaseClient | null => {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceRoleKey) return null;
  return createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false }
  });
};

const authenticate = async (
  supabase: SupabaseClient,
  req: VercelRequest
): Promise<{ token: TokenRow } | AuthFailure> => {
  const token = parseBearerToken(req.headers.authorization);
  if (!token) {
    return { status: 401, code: 'unauthorized', error: 'Missing or malformed bearer token' };
  }
  const { data, error } = await supabase
    .from('integration_tokens')
    .select('id, user_id, name, scopes, expires_at, revoked_at')
    .eq('token_hash', hashIntegrationToken(token))
    .maybeSingle();
  if (error) {
    console.error('Integration token lookup failed:', error.message);
    return { status: 500, code: 'internal_error', error: 'Token lookup failed' };
  }
  if (!data || data.revoked_at) {
    return { status: 401, code: 'unauthorized', error: 'Invalid or revoked token' };
  }
  if (isTokenExpired(data.expires_at)) {
    return { status: 401, code: 'token_expired', error: 'This token has expired' };
  }
  // Best-effort bookkeeping; never fail the request over it.
  void supabase
    .from('integration_tokens')
    .update({ last_used_at: new Date().toISOString() })
    .eq('id', data.id)
    .eq('user_id', data.user_id)
    .then(({ error: updateError }) => {
      if (updateError) console.error('last_used_at update failed:', updateError.message);
    });
  return { token: data as TokenRow };
};

type AuditAction =
  | 'job.created' | 'job.deduplicated'
  | 'job.status_updated' | 'job.notes_updated' | 'job.updated';

/**
 * Best-effort audit entry for a write. A failed audit insert is logged
 * server-side but never fails the request itself. details stays minimal:
 * company/position and from/to status only, never notes content.
 */
const writeAudit = async (
  supabase: SupabaseClient,
  token: TokenRow,
  action: AuditAction,
  job: { id: string; company: string; position: string },
  details: Record<string, unknown> = {}
): Promise<void> => {
  const { error } = await supabase.from('integration_audit_log').insert({
    user_id: token.user_id,
    token_id: token.id,
    token_name: token.name,
    action,
    job_id: job.id,
    details: { company: job.company, position: job.position, ...details }
  });
  if (error) console.error('Integration audit insert failed:', error.message);
};

// PostgREST can cap a single response; page through with an exact count,
// mirroring fetchAllRows in the frontend. Callers order by a unique final key.
const fetchAll = async (
  buildQuery: (from: number, to: number) => PromiseLike<{
    data: any[] | null;
    count: number | null;
    error: { message: string } | null;
  }>
): Promise<any[]> => {
  const rows: any[] = [];
  let total: number | null = null;
  do {
    const { data, count, error } = await buildQuery(rows.length, rows.length + 999);
    if (error) throw new Error(error.message);
    if (!data || count == null || (total !== null && total !== count)
      || (!data.length && rows.length < count)) {
      throw new Error('Incomplete or inconsistent query result');
    }
    total = count;
    rows.push(...data);
  } while (rows.length < total);
  return rows;
};

const fetchJobsWithRounds = async (
  supabase: SupabaseClient,
  userId: string,
  status: string | undefined,
  includeRounds: boolean
) => {
  const [jobs, rounds] = await Promise.all([
    fetchAll((from, to) => {
      let query = supabase
        .from('jobs')
        .select('*', { count: 'exact' })
        .eq('user_id', userId)
        .order('date_added', { ascending: false })
        .order('id', { ascending: true })
        .range(from, to);
      if (status) query = query.eq('status', status);
      return query;
    }),
    // Interview rounds are only read with the interviews:read scope;
    // without it jobs come back with an empty interviewRounds list.
    includeRounds ? fetchAll((from, to) => supabase
      .from('interview_rounds')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .order('interview_date', { ascending: true })
      .order('id', { ascending: true })
      .range(from, to)) : Promise.resolve([])
  ]);
  return jobs.map(job => mapJob(job, rounds));
};

const fetchJobWithRounds = async (
  supabase: SupabaseClient,
  userId: string,
  job: any,
  includeRounds: boolean
) => {
  if (!includeRounds) return mapJob(job, []);
  const { data: rounds, error } = await supabase
    .from('interview_rounds')
    .select('*')
    .eq('user_id', userId)
    .eq('job_id', job.id)
    .order('interview_date', { ascending: true })
    .order('id', { ascending: true });
  if (error) throw new Error(error.message);
  return mapJob(job, rounds ?? []);
};

const fetchJobById = async (
  supabase: SupabaseClient,
  userId: string,
  jobId: string
) => {
  const { data, error } = await supabase
    .from('jobs')
    .select('*')
    .eq('id', jobId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data;
};

export async function handleIntegrationJobs(
  req: VercelRequest,
  res: VercelResponse,
  createClientFn: () => SupabaseClient | null = createServiceClient
) {
  res.setHeader('Cache-Control', 'no-store');

  if (req.method !== 'GET' && req.method !== 'POST' && req.method !== 'PATCH') {
    res.setHeader('Allow', 'GET, POST, PATCH');
    return res.status(405).json({ code: 'method_not_allowed', error: 'Method not allowed' });
  }

  const supabase = createClientFn();
  if (!supabase) {
    console.error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not configured');
    return res.status(500).json({ code: 'not_configured', error: 'Integration API is not configured' });
  }

  const auth = await authenticate(supabase, req);
  if (!('token' in auth)) {
    return res.status(auth.status).json({ code: auth.code, error: auth.error });
  }
  const token = auth.token;
  const userId = token.user_id;
  const canReadJobs = hasScope(token.scopes, 'jobs:read');
  // Interview rounds are part of the job payload, so they require both
  // scopes. In particular, a write-only token must not receive job data
  // (including rounds) in a POST/PATCH response.
  const includeRounds = canReadJobs && hasScope(token.scopes, 'interviews:read');

  try {
    if (req.method === 'GET') {
      if (!canReadJobs) {
        const failure = insufficientScope('jobs:read');
        return res.status(failure.status).json({ code: failure.code, error: failure.error });
      }
      const statusParam = req.query.status;
      const status = Array.isArray(statusParam) ? statusParam[0] : statusParam;
      if (status !== undefined
        && !(APPLICATION_STATUSES as readonly string[]).includes(status)) {
        return res.status(400).json({
          code: 'invalid_request',
          error: `status must be one of ${APPLICATION_STATUSES.join(', ')}`
        });
      }
      const jobs = await fetchJobsWithRounds(supabase, userId, status, includeRounds);
      return res.status(200).json({ jobs });
    }

    if (req.method === 'POST') {
      if (!hasScope(token.scopes, 'jobs:create')) {
        const failure = insufficientScope('jobs:create');
        return res.status(failure.status).json({ code: failure.code, error: failure.error });
      }
      const input = validateCreateJob(req.body);
      if ('code' in input) {
        return res.status(400).json({ code: input.code, error: input.error });
      }

      // Deduplication only needs the match keys (plus company/position for
      // the audit entry); do not load private fields such as notes/salary
      // for a token that may not have jobs:read.
      const existing = await fetchAll((from, to) => supabase
        .from('jobs')
        .select('id, company, position, link', { count: 'exact' })
        .eq('user_id', userId)
        .order('id', { ascending: true })
        .range(from, to));

      const duplicate = findDuplicateJob(existing, input);
      if (duplicate) {
        await writeAudit(supabase, token, 'job.deduplicated', duplicate);
        if (!canReadJobs) {
          return res.status(200).json({
            job: { id: duplicate.id },
            deduplicated: true
          });
        }
        const fullDuplicate = await fetchJobById(supabase, userId, duplicate.id);
        return res.status(200).json({
          job: fullDuplicate
            ? await fetchJobWithRounds(supabase, userId, fullDuplicate, includeRounds)
            : { id: duplicate.id },
          deduplicated: true
        });
      }

      const today = localDateForOffset(new Date(), 0);
      const dateAdded = input.dateAdded ?? today;
      // The insert trigger records the creation Application Event with
      // occurred_on = date_added, mirroring addJob in the UI.
      const { data, error } = await supabase
        .from('jobs')
        .insert({
          user_id: userId,
          company: input.company,
          position: input.position,
          location: input.location,
          status: input.status,
          date_added: dateAdded,
          last_updated: dateAdded,
          notes: input.notes,
          salary: input.salary ?? null,
          link: input.link ?? null
        })
        .select()
        .single();
      if (error) throw new Error(error.message);
      if (input.companyDomainHint) {
        // A failed association leaves the saved job available for repair in
        // the app. A retry of POST still takes the existing deduplication path.
        try {
          const { error: associationError } = await supabase.rpc('associate_integration_job_company', {
            p_user_id: userId,
            p_job_id: data.id,
            p_expected_company_name: data.company,
            p_domain_hint: input.companyDomainHint
          });
          if (associationError) {
            console.error('Integration company association failed:', associationError.code);
          }
        } catch {
          console.error('Integration company association request failed');
        }
      }
      await writeAudit(supabase, token, 'job.created', data, { status: data.status });
      return res.status(201).json({
        job: canReadJobs ? mapJob(data) : { id: data.id },
        deduplicated: false
      });
    }

    // PATCH
    const input = validatePatchJob(req.body, req.query.id);
    if ('code' in input) {
      return res.status(400).json({ code: input.code, error: input.error });
    }
    if (!satisfiesPatchScopes(token.scopes, input)) {
      const requirement = requiredPatchScopes(input);
      const missing = requirement.allOf.find(scope => !hasScope(token.scopes, scope))
        ?? requirement.anyOf.join(' or ');
      const failure = insufficientScope(missing);
      return res.status(failure.status).json({ code: failure.code, error: failure.error });
    }

    const { data: existing, error: existingError } = await supabase
      .from('jobs')
      .select('id, company, position, status, notes, updated_at')
      .eq('id', input.id)
      .eq('user_id', userId)
      .maybeSingle();
    if (existingError) throw new Error(existingError.message);
    if (!existing) {
      return res.status(404).json({ code: 'not_found', error: 'Job application not found' });
    }

    const statusChanged = input.status !== undefined && input.status !== existing.status;
    const notesChanged = input.notes !== undefined
      && input.notes !== (existing.notes ?? '');
    const localDate = localDateForOffset(new Date(), input.timezoneOffsetMinutes);
    const update: Record<string, unknown> = {
      last_updated: input.lastUpdated ?? localDate
    };
    if (input.notes !== undefined) update.notes = input.notes;
    if (input.status !== undefined) update.status = input.status;
    if (statusChanged) {
      // Same transport fields useJobs sends, so the trigger records the
      // Application Event on the caller's local date.
      update.status_changed_on = localDate;
      update.status_change_token = randomUUID();
      update.status_timezone_offset_minutes = input.timezoneOffsetMinutes;
    }

    // Every PATCH writes last_updated. Guard the entire snapshot with the
    // trigger-managed row version, even when only the date or status changes.
    // Never filter on private notes: PostgREST puts filters in the URL.
    let updateQuery = supabase
      .from('jobs')
      .update(update)
      .eq('id', input.id)
      .eq('user_id', userId);
    if (input.status !== undefined) {
      updateQuery = updateQuery.eq('status', existing.status);
    }
    updateQuery = existing.updated_at == null
      ? updateQuery.is('updated_at', null)
      : updateQuery.eq('updated_at', existing.updated_at);
    const { data, error } = await updateQuery.select().maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) {
      return res.status(409).json({
        code: 'conflict',
        error: 'Job application was modified concurrently; retry the request'
      });
    }

    if (statusChanged) {
      await writeAudit(supabase, token, 'job.status_updated', data, {
        fromStatus: existing.status,
        toStatus: data.status
      });
    }
    if (notesChanged) {
      await writeAudit(supabase, token, 'job.notes_updated', data);
    }
    if (!statusChanged && !notesChanged) {
      await writeAudit(supabase, token, 'job.updated', data);
    }

    return res.status(200).json({
      job: canReadJobs
        ? await fetchJobWithRounds(supabase, userId, data, includeRounds)
        : { id: data.id }
    });
  } catch (error) {
    console.error('Integration jobs API error:', error);
    return res.status(500).json({ code: 'internal_error', error: 'An internal error occurred' });
  }
}

export default handleIntegrationJobs;
