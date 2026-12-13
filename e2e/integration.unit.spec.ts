import { test, expect } from '@playwright/test';
import {
  findDuplicateJob,
  hasAnyScope,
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
} from '../api/utils/integration';

const TOKEN = `ct_live_${'a'.repeat(43)}`;

test.describe('integration token helpers', () => {
  test('hashes tokens as stable SHA-256 hex, never the plaintext', () => {
    const hash = hashIntegrationToken(TOKEN);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toBe(hashIntegrationToken(TOKEN));
    expect(hash).not.toContain(TOKEN);
    expect(hashIntegrationToken(`${TOKEN}x`)).not.toBe(hash);
  });

  test('parses only well-formed bearer tokens', () => {
    expect(parseBearerToken(`Bearer ${TOKEN}`)).toBe(TOKEN);
    expect(parseBearerToken(`bearer ${TOKEN}`)).toBe(TOKEN);
    expect(parseBearerToken(undefined)).toBeNull();
    expect(parseBearerToken(TOKEN)).toBeNull();
    expect(parseBearerToken('Bearer ct_live_short')).toBeNull();
    expect(parseBearerToken(`Bearer ${'a'.repeat(43)}`)).toBeNull();
    expect(parseBearerToken(`Bearer ${TOKEN} extra`)).toBeNull();
  });

  test('scopes are exact and imply nothing', () => {
    expect(hasScope(['jobs:read'], 'jobs:read')).toBe(true);
    expect(hasScope(['jobs:read'], 'jobs:create')).toBe(false);
    expect(hasScope(['jobs:create'], 'jobs:read')).toBe(false);
    expect(hasScope(['jobs:update-status'], 'jobs:update-notes')).toBe(false);
    expect(hasScope(['interviews:read'], 'jobs:read')).toBe(false);
    expect(hasScope([], 'jobs:read')).toBe(false);
    expect(hasScope('jobs:read', 'jobs:read')).toBe(false);
    expect(hasScope(undefined, 'jobs:read')).toBe(false);
    expect(hasAnyScope(['jobs:update-notes'], ['jobs:update-status', 'jobs:update-notes']))
      .toBe(true);
    expect(hasAnyScope(['jobs:read'], ['jobs:update-status', 'jobs:update-notes']))
      .toBe(false);
  });

  test('expiry: null never expires, past and reached instants are expired', () => {
    const now = new Date('2026-12-13T12:00:00Z');
    expect(isTokenExpired(null, now)).toBe(false);
    expect(isTokenExpired(undefined, now)).toBe(false);
    expect(isTokenExpired('2027-03-13T12:00:00Z', now)).toBe(false);
    expect(isTokenExpired('2026-12-13T11:59:59Z', now)).toBe(true);
    expect(isTokenExpired('2026-12-13T12:00:00Z', now)).toBe(true);
    expect(isTokenExpired('not-a-date', now)).toBe(true);
  });
});

test.describe('validateCreateJob', () => {
  test('applies defaults and trims fields', () => {
    expect(validateCreateJob({ company: ' Acme ', position: 'Scrum Master' })).toEqual({
      company: 'Acme',
      position: 'Scrum Master',
      location: '',
      status: 'RESEARCH',
      notes: ''
    });
  });

  test('rejects missing required fields, bad status, bad link, bad date', () => {
    expect(validateCreateJob({ position: 'X' })).toHaveProperty('code', 'invalid_request');
    expect(validateCreateJob({ company: 'A', position: 'X', status: 'DONE' }))
      .toHaveProperty('code', 'invalid_request');
    expect(validateCreateJob({ company: 'A', position: 'X', link: 'not a url' }))
      .toHaveProperty('code', 'invalid_request');
    expect(validateCreateJob({ company: 'A', position: 'X', link: 'javascript:alert(1)' }))
      .toHaveProperty('code', 'invalid_request');
    expect(validateCreateJob({ company: 'A', position: 'X', dateAdded: '2026-02-30' }))
      .toHaveProperty('code', 'invalid_request');
    expect(validateCreateJob({ company: 'x'.repeat(201), position: 'X' }))
      .toHaveProperty('code', 'invalid_request');
    expect(validateCreateJob(null)).toHaveProperty('code', 'invalid_request');
  });

  test('accepts a full payload', () => {
    const result = validateCreateJob({
      company: 'Acme',
      position: 'Agile Master',
      location: 'Munich',
      status: 'TO_APPLY',
      notes: 'From Muse',
      salary: '80k',
      link: 'https://example.com/job/1',
      dateAdded: '2026-12-13'
    });
    expect(result).toEqual({
      company: 'Acme',
      position: 'Agile Master',
      location: 'Munich',
      status: 'TO_APPLY',
      notes: 'From Muse',
      salary: '80k',
      link: 'https://example.com/job/1',
      dateAdded: '2026-12-13'
    });
  });
});

test.describe('validatePatchJob', () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';

  test('accepts status/notes updates and defaults the timezone offset to UTC', () => {
    expect(validatePatchJob({ id, status: 'APPLIED' }, undefined)).toEqual({
      id,
      status: 'APPLIED',
      timezoneOffsetMinutes: 0
    });
    expect(validatePatchJob({ notes: '' }, id)).toEqual({
      id,
      notes: '',
      timezoneOffsetMinutes: 0
    });
  });

  test('rejects bad ids, empty updates, and out-of-range offsets', () => {
    expect(validatePatchJob({ id: 'nope', status: 'APPLIED' }, undefined))
      .toHaveProperty('code', 'invalid_request');
    expect(validatePatchJob({ id }, undefined)).toHaveProperty('code', 'invalid_request');
    expect(validatePatchJob({ id, status: 'APPLIED', timezoneOffsetMinutes: 900 }, undefined))
      .toHaveProperty('code', 'invalid_request');
    expect(validatePatchJob({ id, lastUpdated: '13.12.2026' }, undefined))
      .toHaveProperty('code', 'invalid_request');
  });

  test('local date matches the trigger arithmetic for a Berlin offset', () => {
    // 2026-12-13T23:30Z is already 2026-12-14 in Berlin (UTC+1, offset -60).
    const now = new Date('2026-12-13T23:30:00Z');
    expect(localDateForOffset(now, -60)).toBe('2026-12-14');
    expect(localDateForOffset(now, 0)).toBe('2026-12-13');
  });
});

test.describe('requiredPatchScopes', () => {
  const id = '123e4567-e89b-12d3-a456-426614174000';
  const patch = (body: Record<string, unknown>) => {
    const result = validatePatchJob({ id, ...body }, undefined);
    if ('code' in result) throw new Error(result.error);
    return result;
  };

  test('status needs update-status, notes need update-notes, both need both', () => {
    expect(requiredPatchScopes(patch({ status: 'APPLIED' })))
      .toEqual({ allOf: ['jobs:update-status'], anyOf: [] });
    expect(requiredPatchScopes(patch({ notes: 'hi' })))
      .toEqual({ allOf: ['jobs:update-notes'], anyOf: [] });
    expect(requiredPatchScopes(patch({ status: 'APPLIED', notes: 'hi' })))
      .toEqual({ allOf: ['jobs:update-status', 'jobs:update-notes'], anyOf: [] });
    expect(satisfiesPatchScopes(['jobs:update-status'], patch({ status: 'APPLIED', notes: 'hi' })))
      .toBe(false);
    expect(satisfiesPatchScopes(
      ['jobs:update-status', 'jobs:update-notes'],
      patch({ status: 'APPLIED', notes: 'hi' })
    )).toBe(true);
  });

  test('lastUpdated-only needs either update scope', () => {
    const input = patch({ lastUpdated: '2026-12-13' });
    expect(requiredPatchScopes(input)).toEqual({
      allOf: [],
      anyOf: ['jobs:update-status', 'jobs:update-notes']
    });
    expect(satisfiesPatchScopes(['jobs:update-status'], input)).toBe(true);
    expect(satisfiesPatchScopes(['jobs:update-notes'], input)).toBe(true);
    expect(satisfiesPatchScopes(['jobs:read', 'jobs:create'], input)).toBe(false);
  });
});

test.describe('findDuplicateJob', () => {
  const existing = [
    { id: '1', company: 'Acme GmbH', position: 'Scrum Master', link: 'https://example.com/a' },
    { id: '2', company: 'Beta', position: 'PM', link: null }
  ];

  test('matches by link first, case-insensitively', () => {
    expect(findDuplicateJob(existing, {
      company: 'Other', position: 'Other', link: 'HTTPS://EXAMPLE.COM/A'
    })?.id).toBe('1');
  });

  test('matches by company + position, case-insensitively', () => {
    expect(findDuplicateJob(existing, { company: ' beta ', position: 'pm' })?.id).toBe('2');
  });

  test('returns undefined for a genuinely new job', () => {
    expect(findDuplicateJob(existing, { company: 'Beta', position: 'Designer' })).toBeUndefined();
    expect(findDuplicateJob(existing, {
      company: 'Gamma', position: 'PM', link: 'https://example.com/new'
    })).toBeUndefined();
  });
});

test('mapJob converts snake_case rows to camelCase with rounds', () => {
  const job = mapJob(
    {
      id: '1', company: 'Acme', position: 'PM', location: 'Munich', status: 'APPLIED',
      date_added: '2026-12-01', last_updated: '2026-12-02', notes: null,
      salary: null, link: null, updated_at: '2026-12-02T10:00:00Z'
    },
    [{
      id: 'r1', job_id: '1', round_name: 'Intro', interview_date: '2026-12-20',
      start_time: '10:00', end_time: null, status: 'scheduled', notes: null,
      meeting_link: null, created_at: 'x', updated_at: 'y'
    }, {
      id: 'r2', job_id: 'other', round_name: 'Nope', interview_date: '2026-12-21',
      status: 'scheduled', created_at: 'x', updated_at: 'y'
    }]
  );
  expect(job.dateAdded).toBe('2026-12-01');
  expect(job.notes).toBe('');
  expect(job.link).toBeUndefined();
  expect(job.interviewRounds).toHaveLength(1);
  expect(job.interviewRounds[0].roundName).toBe('Intro');
});
