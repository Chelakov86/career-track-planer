import { createHash } from 'node:crypto';
import { MAX_COMPANY_WEBSITE_LENGTH, normalizeCompanyWebsite } from '../../src/lib/companyDomain.js';

// Pure helpers for the /api/integration/jobs endpoint: token handling,
// request validation, deduplication, and snake_case -> camelCase mapping.
// Kept free of Supabase/Vercel imports so it is unit-testable.

export const INTEGRATION_TOKEN_PREFIX = 'ct_live_';
export const APPLICATION_STATUSES = [
  'RESEARCH', 'TO_APPLY', 'APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'
] as const;
export const INTEGRATION_SCOPES = [
  'jobs:read',
  'jobs:create',
  'jobs:update-status',
  'jobs:update-notes',
  'interviews:read'
] as const;
export type IntegrationScope = typeof INTEGRATION_SCOPES[number];

export const hashIntegrationToken = (token: string): string =>
  createHash('sha256').update(token, 'utf8').digest('hex');

/** Extract a well-formed ct_live_ token from an Authorization header. */
export const parseBearerToken = (header: string | string[] | undefined): string | null => {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  if (!match) return null;
  const token = match[1];
  // 32 random bytes, base64url-encoded, is 43 chars; allow some slack.
  if (!new RegExp(`^${INTEGRATION_TOKEN_PREFIX}[A-Za-z0-9_-]{32,128}$`).test(token)) {
    return null;
  }
  return token;
};

/** Scopes are exact: no scope implies another. */
export const hasScope = (scopes: unknown, required: IntegrationScope): boolean =>
  Array.isArray(scopes) && scopes.includes(required);

export const hasAnyScope = (scopes: unknown, required: IntegrationScope[]): boolean =>
  required.some(scope => hasScope(scopes, scope));

/** A token is expired once its expiry instant is reached; null never expires. */
export const isTokenExpired = (
  expiresAt: string | null | undefined,
  now: Date = new Date()
): boolean => {
  if (!expiresAt) return false;
  const expiry = Date.parse(expiresAt);
  return Number.isNaN(expiry) || expiry <= now.getTime();
};

export interface ValidationError {
  code: string;
  error: string;
}

const fail = (error: string): ValidationError => ({ code: 'invalid_request', error });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const optionalString = (
  body: Record<string, unknown>,
  field: string,
  maxLength: number
): string | undefined | ValidationError => {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return fail(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > maxLength) return fail(`${field} must be at most ${maxLength} characters`);
  return trimmed || undefined;
};

const requiredString = (
  body: Record<string, unknown>,
  field: string,
  maxLength: number
): string | ValidationError => {
  const value = optionalString(body, field, maxLength);
  if (value === undefined) return fail(`${field} is required`);
  return value;
};

const isValidationError = (value: unknown): value is ValidationError =>
  isRecord(value) && typeof value.code === 'string' && typeof value.error === 'string';

export const isValidDateOnly = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year
    && date.getUTCMonth() === month - 1
    && date.getUTCDate() === day;
};

const optionalDate = (
  body: Record<string, unknown>,
  field: string
): string | undefined | ValidationError => {
  const value = body[field];
  if (value === undefined || value === null) return undefined;
  if (!isValidDateOnly(value)) return fail(`${field} must be a YYYY-MM-DD date`);
  return value;
};

const optionalStatus = (
  body: Record<string, unknown>
): string | undefined | ValidationError => {
  const value = body.status;
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string'
    || !(APPLICATION_STATUSES as readonly string[]).includes(value)) {
    return fail(`status must be one of ${APPLICATION_STATUSES.join(', ')}`);
  }
  return value;
};

const optionalLink = (
  body: Record<string, unknown>
): string | undefined | ValidationError => {
  const link = optionalString(body, 'link', 2048);
  if (link === undefined || isValidationError(link)) return link;
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return fail('link must be a valid URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return fail('link must be an http(s) URL');
  }
  return link;
};

export interface CreateJobInput {
  company: string;
  position: string;
  location: string;
  status: string;
  notes: string;
  salary?: string;
  link?: string;
  companyDomainHint?: string;
  dateAdded?: string;
}

export const validateCreateJob = (body: unknown): CreateJobInput | ValidationError => {
  if (!isRecord(body)) return fail('Request body must be a JSON object');
  const company = requiredString(body, 'company', 200);
  if (isValidationError(company)) return company;
  const position = requiredString(body, 'position', 200);
  if (isValidationError(position)) return position;
  const location = optionalString(body, 'location', 200);
  if (isValidationError(location)) return location;
  const status = optionalStatus(body);
  if (isValidationError(status)) return status;
  const notes = optionalString(body, 'notes', 10000);
  if (isValidationError(notes)) return notes;
  const salary = optionalString(body, 'salary', 100);
  if (isValidationError(salary)) return salary;
  const link = optionalLink(body);
  if (isValidationError(link)) return link;
  const companyWebsite = optionalString(body, 'companyWebsite', MAX_COMPANY_WEBSITE_LENGTH);
  if (isValidationError(companyWebsite)) return companyWebsite;
  const website = normalizeCompanyWebsite(companyWebsite);
  if (!website.ok) return fail('companyWebsite must be a public employer domain or HTTP(S) URL');
  const dateAdded = optionalDate(body, 'dateAdded');
  if (isValidationError(dateAdded)) return dateAdded;

  return {
    company,
    position,
    location: location ?? '',
    status: status ?? 'RESEARCH',
    notes: notes ?? '',
    ...(salary !== undefined ? { salary } : {}),
    ...(link !== undefined ? { link } : {}),
    ...(website.domain !== null ? { companyDomainHint: website.domain } : {}),
    ...(dateAdded !== undefined ? { dateAdded } : {})
  };
};

export interface PatchJobInput {
  id: string;
  status?: string;
  notes?: string;
  lastUpdated?: string;
  timezoneOffsetMinutes: number;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const validatePatchJob = (
  body: unknown,
  queryId: unknown
): PatchJobInput | ValidationError => {
  if (!isRecord(body)) return fail('Request body must be a JSON object');
  const id = typeof body.id === 'string' ? body.id : queryId;
  if (typeof id !== 'string' || !UUID_PATTERN.test(id)) {
    return fail('id must be the UUID of a job application');
  }
  const status = optionalStatus(body);
  if (isValidationError(status)) return status;
  // Notes may intentionally be cleared with an empty string.
  let notes: string | undefined;
  if (body.notes !== undefined && body.notes !== null) {
    if (typeof body.notes !== 'string' || body.notes.length > 10000) {
      return fail('notes must be a string of at most 10000 characters');
    }
    notes = body.notes;
  }
  const lastUpdated = optionalDate(body, 'lastUpdated');
  if (isValidationError(lastUpdated)) return lastUpdated;

  // Same convention as the browser: getTimezoneOffset() minutes, so the
  // Application Event trigger can derive the user's local date. Defaults to
  // UTC when the caller does not say.
  let timezoneOffsetMinutes = 0;
  if (body.timezoneOffsetMinutes !== undefined && body.timezoneOffsetMinutes !== null) {
    const value = body.timezoneOffsetMinutes;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < -840 || value > 840) {
      return fail('timezoneOffsetMinutes must be an integer between -840 and 840');
    }
    timezoneOffsetMinutes = value;
  }

  if (status === undefined && notes === undefined && lastUpdated === undefined) {
    return fail('Provide at least one of status, notes, lastUpdated');
  }
  return {
    id,
    ...(status !== undefined ? { status } : {}),
    ...(notes !== undefined ? { notes } : {}),
    ...(lastUpdated !== undefined ? { lastUpdated } : {}),
    timezoneOffsetMinutes
  };
};

export interface PatchScopeRequirement {
  /** Every one of these scopes is required. */
  allOf: IntegrationScope[];
  /** At least one of these scopes is required (empty = no extra requirement). */
  anyOf: IntegrationScope[];
}

/**
 * Scope requirement for a PATCH, based on the fields it touches: a status
 * field needs jobs:update-status, a notes field needs jobs:update-notes
 * (both fields need both scopes). A lastUpdated-only patch needs either
 * update scope.
 */
export const requiredPatchScopes = (input: PatchJobInput): PatchScopeRequirement => {
  const allOf: IntegrationScope[] = [];
  if (input.status !== undefined) allOf.push('jobs:update-status');
  if (input.notes !== undefined) allOf.push('jobs:update-notes');
  return {
    allOf,
    anyOf: allOf.length === 0 ? ['jobs:update-status', 'jobs:update-notes'] : []
  };
};

export const satisfiesPatchScopes = (scopes: unknown, input: PatchJobInput): boolean => {
  const requirement = requiredPatchScopes(input);
  return requirement.allOf.every(scope => hasScope(scopes, scope))
    && (requirement.anyOf.length === 0 || hasAnyScope(scopes, requirement.anyOf));
};

/**
 * The plain local date for a getTimezoneOffset()-style offset, matching the
 * arithmetic in the log_application_event trigger:
 * (CURRENT_TIMESTAMP AT TIME ZONE 'UTC') - offset.
 */
export const localDateForOffset = (now: Date, timezoneOffsetMinutes: number): string =>
  new Date(now.getTime() - timezoneOffsetMinutes * 60_000).toISOString().slice(0, 10);

export interface ExistingJobRef {
  id: string;
  company: string;
  position: string;
  link?: string | null;
}

const normalize = (value: string): string => value.trim().toLowerCase();

/**
 * A create is a duplicate when the user already tracks the same non-empty
 * link, or the same company + position (case-insensitive).
 */
export const findDuplicateJob = <T extends ExistingJobRef>(
  existing: T[],
  candidate: { company: string; position: string; link?: string }
): T | undefined => {
  const link = candidate.link ? normalize(candidate.link) : '';
  if (link) {
    const byLink = existing.find(job => job.link && normalize(job.link) === link);
    if (byLink) return byLink;
  }
  const company = normalize(candidate.company);
  const position = normalize(candidate.position);
  return existing.find(job =>
    normalize(job.company) === company && normalize(job.position) === position);
};

export const mapInterviewRound = (round: any) => ({
  id: round.id,
  jobId: round.job_id,
  roundName: round.round_name,
  interviewDate: round.interview_date,
  startTime: round.start_time ?? undefined,
  endTime: round.end_time ?? undefined,
  status: round.status,
  notes: round.notes ?? undefined,
  meetingLink: round.meeting_link ?? undefined,
  createdAt: round.created_at,
  updatedAt: round.updated_at
});

export const mapJob = (job: any, rounds: any[] = []) => ({
  id: job.id,
  company: job.company,
  position: job.position,
  location: job.location,
  status: job.status,
  dateAdded: job.date_added,
  lastUpdated: job.last_updated,
  updatedAt: job.updated_at ?? undefined,
  notes: job.notes ?? '',
  salary: job.salary ?? undefined,
  link: job.link ?? undefined,
  interviewRounds: rounds
    .filter(round => round.job_id === job.id)
    .map(mapInterviewRound)
});
