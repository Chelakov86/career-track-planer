import { test, expect } from '@playwright/test';
import { handleIntegrationJobs } from '../api/integration/jobs';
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
} from '../api/_utils/integration';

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

// ---------------------------------------------------------------------------
// Handler-level regression tests with an in-memory Supabase stand-in. These
// pin the scope boundary on write responses (no job data without jobs:read),
// the audit fallback for unchanged-notes PATCHes, and optimistic concurrency
// on PATCH (a concurrent status/notes change must 409, not write stale audit
// history).
// ---------------------------------------------------------------------------

type Row = Record<string, any>;

const USER_ID = 'user-1';
const JOB_ID = '123e4567-e89b-12d3-a456-426614174000';

class FakeQuery {
  private operation: 'select' | 'insert' | 'update' = 'select';
  private payload: Row = {};
  private filters: { column: string; value: unknown }[] = [];
  private rangeFrom = 0;
  private rangeTo = Number.MAX_SAFE_INTEGER;
  private countExact = false;

  constructor(private db: FakeDb, private table: string) {}

  select(_columns?: string, options?: { count?: string }) {
    if (options?.count === 'exact') this.countExact = true;
    return this;
  }

  insert(payload: Row) {
    this.operation = 'insert';
    this.payload = payload;
    return this;
  }

  update(payload: Row) {
    this.operation = 'update';
    this.payload = payload;
    return this;
  }

  eq(column: string, value: unknown) {
    this.filters.push({ column, value });
    this.db.filterLog.push({
      table: this.table, operation: this.operation, column, value
    });
    return this;
  }

  is(column: string, value: unknown) {
    this.filters.push({ column, value });
    this.db.filterLog.push({
      table: this.table, operation: this.operation, column, value
    });
    return this;
  }

  order() {
    return this;
  }

  range(from: number, to: number) {
    this.rangeFrom = from;
    this.rangeTo = to;
    return this;
  }

  private matching(): Row[] {
    return this.db.tables[this.table].filter(row =>
      this.filters.every(filter => row[filter.column] === filter.value));
  }

  private async execute(): Promise<{ data: any; count: number | null; error: null }> {
    if (this.operation === 'insert') {
      const row: Row = {
        id: `generated-${this.table}-${this.db.tables[this.table].length + 1}`,
        created_at: '2026-12-14T00:00:00Z',
        updated_at: '2026-12-14T00:00:00Z',
        ...structuredClone(this.payload)
      };
      this.db.tables[this.table].push(row);
      return { data: structuredClone(row), count: null, error: null };
    }
    const matched = this.matching();
    if (this.operation === 'update') {
      for (const row of matched) Object.assign(row, structuredClone(this.payload));
      return { data: structuredClone(matched), count: null, error: null };
    }
    if (this.countExact) {
      return {
        data: structuredClone(matched.slice(this.rangeFrom, this.rangeTo + 1)),
        count: matched.length,
        error: null
      };
    }
    return { data: structuredClone(matched), count: null, error: null };
  }

  async maybeSingle() {
    const { data, error } = await this.execute();
    const row = Array.isArray(data) ? (data[0] ?? null) : data;
    // Simulate a concurrent writer landing between the handler's snapshot
    // read of the job and its update.
    if (this.table === 'jobs' && this.operation === 'select' && this.db.onJobRead) {
      const hook = this.db.onJobRead;
      this.db.onJobRead = undefined;
      hook(this.db.tables.jobs[0]);
    }
    return { data: row, error };
  }

  async single() {
    const { data, error } = await this.execute();
    return { data: Array.isArray(data) ? data[0] : data, error };
  }

  then(
    onFulfilled?: ((value: any) => any) | null,
    onRejected?: ((reason: any) => any) | null
  ) {
    return this.execute().then(onFulfilled, onRejected);
  }
}

class FakeDb {
  tables: Record<string, Row[]>;
  onJobRead?: (job: Row) => void;
  onAssociate = async (_args: Row): Promise<{ error: { code: string } | null }> =>
    ({ error: null });
  associations: Row[] = [];
  /** Every eq/is filter the handler sent; PostgREST puts these in the URL. */
  filterLog: { table: string; operation: string; column: string; value: unknown }[] = [];

  constructor(scopes: string[], jobOverrides: Row = {}) {
    this.tables = {
      integration_tokens: [{
        id: 'token-1',
        user_id: USER_ID,
        name: 'Test Agent',
        token_hash: hashIntegrationToken(TOKEN),
        scopes,
        expires_at: null,
        revoked_at: null
      }],
      jobs: [{
        id: JOB_ID,
        user_id: USER_ID,
        company: 'Acme GmbH',
        position: 'Scrum Master',
        location: 'Munich',
        status: 'RESEARCH',
        date_added: '2026-12-01',
        last_updated: '2026-12-01',
        notes: 'private note',
        salary: '120k',
        link: 'https://example.com/job/1',
        updated_at: '2026-12-01T10:00:00Z',
        ...jobOverrides
      }],
      interview_rounds: [{
        id: 'round-1',
        job_id: JOB_ID,
        user_id: USER_ID,
        round_name: 'Intro',
        interview_date: '2026-12-20',
        start_time: '10:00',
        end_time: null,
        status: 'scheduled',
        notes: 'private round note',
        meeting_link: null,
        created_at: '2026-12-01T10:00:00Z',
        updated_at: '2026-12-01T10:00:00Z'
      }],
      integration_audit_log: []
    };
  }

  get job(): Row {
    return this.tables.jobs[0];
  }

  get audit(): Row[] {
    return this.tables.integration_audit_log;
  }

  client() {
    return {
      from: (table: string) => new FakeQuery(this, table),
      rpc: async (name: string, args: Row) => {
        expect(name).toBe('associate_integration_job_company');
        expect(this.tables.jobs).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: args.p_job_id, user_id: args.p_user_id })
        ]));
        this.associations.push(args);
        return this.onAssociate(args);
      }
    };
  }
}

const callHandler = async (
  db: FakeDb,
  method: string,
  body?: unknown,
  query: Record<string, string> = {}
) => {
  let status = 0;
  let responseBody: any;
  const res: any = {
    setHeader: () => res,
    status: (code: number) => {
      status = code;
      return res;
    },
    json: (payload: unknown) => {
      responseBody = payload;
      return res;
    }
  };
  const req: any = {
    method,
    headers: { authorization: `Bearer ${TOKEN}` },
    body,
    query
  };
  await handleIntegrationJobs(req, res, () => db.client() as any);
  return { status, body: responseBody };
};

test.describe('integration jobs handler scope boundary', () => {
  test('duplicate POST without jobs:read returns only the job id', async () => {
    // interviews:read alone must not unlock job data either.
    const db = new FakeDb(['jobs:create', 'interviews:read']);
    const { status, body } = await callHandler(db, 'POST', {
      company: 'Other', position: 'Other', link: 'https://example.com/job/1'
    });
    expect(status).toBe(200);
    expect(body).toEqual({ job: { id: JOB_ID }, deduplicated: true });
    expect(JSON.stringify(body)).not.toContain('private');
    expect(JSON.stringify(body)).not.toContain('120k');
    expect(db.audit.map(entry => entry.action)).toEqual(['job.deduplicated']);
  });

  test('duplicate POST with jobs:read returns the full job, rounds gated separately', async () => {
    const db = new FakeDb(['jobs:create', 'jobs:read']);
    const { status, body } = await callHandler(db, 'POST', {
      company: 'acme gmbh', position: 'scrum master'
    });
    expect(status).toBe(200);
    expect(body.deduplicated).toBe(true);
    expect(body.job.notes).toBe('private note');
    expect(body.job.salary).toBe('120k');
    expect(body.job.interviewRounds).toEqual([]);
  });

  test('create POST without jobs:read returns only the new job id', async () => {
    const db = new FakeDb(['jobs:create']);
    const { status, body } = await callHandler(db, 'POST', {
      company: 'Beta', position: 'Agile Master', notes: 'hello', salary: '90k'
    });
    expect(status).toBe(201);
    expect(body.deduplicated).toBe(false);
    expect(Object.keys(body.job)).toEqual(['id']);
    expect(db.associations).toEqual([]);
    expect(db.audit.map(entry => entry.action)).toEqual(['job.created']);
  });

  test('PATCH without jobs:read returns only the job id', async () => {
    const db = new FakeDb(['jobs:update-status', 'interviews:read']);
    const { status, body } = await callHandler(db, 'PATCH', {
      id: JOB_ID, status: 'APPLIED'
    });
    expect(status).toBe(200);
    expect(body).toEqual({ job: { id: JOB_ID } });
    expect(db.job.status).toBe('APPLIED');
    expect(db.audit).toHaveLength(1);
    expect(db.audit[0].action).toBe('job.status_updated');
    expect(db.audit[0].details).toMatchObject({
      fromStatus: 'RESEARCH', toStatus: 'APPLIED'
    });
  });

  test('PATCH with jobs:read and interviews:read returns job and rounds', async () => {
    const db = new FakeDb(['jobs:read', 'interviews:read', 'jobs:update-status']);
    const { status, body } = await callHandler(db, 'PATCH', {
      id: JOB_ID, status: 'APPLIED'
    });
    expect(status).toBe(200);
    expect(body.job.status).toBe('APPLIED');
    expect(body.job.notes).toBe('private note');
    expect(body.job.interviewRounds).toHaveLength(1);
    expect(body.job.interviewRounds[0].roundName).toBe('Intro');
  });
});

test.describe('integration company website hints', () => {
  const listing = 'https://www.linkedin.com/jobs/view/123';
  const application = { company: 'Acme GmbH', position: 'Developer', link: listing };

  test('validates public websites under the editor rules', () => {
    for (const companyWebsite of [undefined, null, '', ' \t ']) {
      expect(validateCreateJob({ ...application, companyWebsite })).not.toHaveProperty('companyDomainHint');
    }
    for (const companyWebsite of ['münchen.de', 'http://www.münchen.de./jobs?ref=private#apply']) {
      expect(validateCreateJob({ ...application, companyWebsite })).toMatchObject({
        companyDomainHint: 'xn--mnchen-3ya.de', link: listing
      });
    }
    const prefix = 'https://acme.de/';
    expect(validateCreateJob({ ...application, companyWebsite: prefix.padEnd(2048, 'a') }))
      .toHaveProperty('companyDomainHint', 'acme.de');
    expect(validateCreateJob({ ...application, companyWebsite: prefix.padEnd(2049, 'a') }))
      .toHaveProperty('code', 'invalid_request');
  });

  test('rejects hostile or non-public explicit websites before creation', async () => {
    const db = new FakeDb(['jobs:create']);
    for (const companyWebsite of [
      42, {}, 'file:///etc/hosts', 'https://user:pass@acme.de', 'http://127.0.0.1',
      'https://[::1]', 'router.home.arpa', 'co.uk', 'acme.de:8080', 'boards.greenhouse.io'
    ]) {
      expect(await callHandler(db, 'POST', { ...application, companyWebsite })).toMatchObject({
        status: 400, body: { code: 'invalid_request' }
      });
    }
    expect(db.tables.jobs).toHaveLength(1);
    expect(db.associations).toEqual([]);
    expect(db.audit).toEqual([]);
  });

  test('checks exact scope, expiry and revocation before accepting a hint', async () => {
    for (const [scopes, token, status, code] of [
      [['jobs:read', 'interviews:read'], {}, 403, 'insufficient_scope'],
      [['jobs:create'], { expires_at: '2000-01-01T00:00:00Z' }, 401, 'token_expired'],
      [['jobs:create'], { revoked_at: '2026-01-01T00:00:00Z' }, 401, 'unauthorized']
    ] as const) {
      const db = new FakeDb([...scopes]);
      Object.assign(db.tables.integration_tokens[0], token);
      expect(await callHandler(db, 'POST', { ...application, companyWebsite: 'acme.de' }))
        .toMatchObject({ status, body: { code } });
      expect(db.tables.jobs).toHaveLength(1);
      expect(db.associations).toEqual([]);
      expect(db.audit).toEqual([]);
    }
  });

  test('uses the persisted job and token owner, redacts the hint and deduplicates before association', async () => {
    const db = new FakeDb(['jobs:create', 'jobs:read'], { user_id: 'user-2', ...application });
    const result = await callHandler(db, 'POST', {
      ...application, companyWebsite: 'https://www.acme.de/path?secret=private#fragment',
      user_id: 'user-2', id: JOB_ID
    });
    expect(result.status).toBe(201);
    const newJob = db.tables.jobs[1];
    expect(result.body).toEqual({ job: mapJob(newJob), deduplicated: false });
    expect(newJob).toMatchObject({ user_id: USER_ID, link: listing });
    expect(newJob).not.toHaveProperty('company_website');
    expect(db.associations).toEqual([{
      p_user_id: USER_ID, p_job_id: newJob.id,
      p_expected_company_name: application.company, p_domain_hint: 'acme.de'
    }]);
    expect(db.audit[0]).toMatchObject({ user_id: USER_ID, job_id: newJob.id, action: 'job.created' });
    expect(db.audit[0].details).toEqual({
      company: application.company, position: application.position, status: 'RESEARCH'
    });

    for (const duplicate of [{ ...application, position: 'Other' }, { ...application, link: '' }]) {
      expect(await callHandler(db, 'POST', { ...duplicate, companyWebsite: 'other.de' }))
        .toEqual({ status: 200, body: { job: mapJob(newJob), deduplicated: true } });
    }
    expect(db.associations).toHaveLength(1);
    expect(db.tables.jobs).toHaveLength(2);
    expect(await callHandler(db, 'GET')).toEqual({ status: 200, body: { jobs: [mapJob(newJob)] } });
    expect(db.audit.map(row => row.action)).toEqual(['job.created', 'job.deduplicated', 'job.deduplicated']);
  });

  for (const failure of ['RPC error', 'thrown error']) {
    test(`acknowledges the created job if association fails with a ${failure}`, async () => {
      const db = new FakeDb(['jobs:create', 'interviews:read']);
      db.onAssociate = async () => {
        if (failure === 'thrown error') throw new Error('RPC unavailable');
        return { error: { code: 'P0001' } };
      };
      const payload = { ...application, companyWebsite: 'acme.de' };
      const result = await callHandler(db, 'POST', payload);
      const id = db.tables.jobs[1].id;
      expect(result).toEqual({ status: 201, body: { job: { id }, deduplicated: false } });
      expect(await callHandler(db, 'POST', payload))
        .toEqual({ status: 200, body: { job: { id }, deduplicated: true } });
      expect(db.associations).toHaveLength(1);
      expect(db.tables.jobs).toHaveLength(2);
      expect(db.audit.map(row => row.action)).toEqual(['job.created', 'job.deduplicated']);
    });
  }
});

test.describe('integration jobs handler audit log', () => {
  test('unchanged notes plus a new lastUpdated still writes job.updated', async () => {
    const db = new FakeDb(['jobs:update-notes']);
    const { status, body } = await callHandler(db, 'PATCH', {
      id: JOB_ID, notes: 'private note', lastUpdated: '2026-12-14'
    });
    expect(status).toBe(200);
    expect(body).toEqual({ job: { id: JOB_ID } });
    expect(db.job.last_updated).toBe('2026-12-14');
    expect(db.audit.map(entry => entry.action)).toEqual(['job.updated']);
  });

  for (const patch of [{ lastUpdated: '2026-12-10' }, { status: 'APPLIED' }]) {
    test(`${Object.keys(patch)[0]}-only PATCH rejects a concurrent date change`, async () => {
      const db = new FakeDb(['jobs:update-status']);
      db.onJobRead = job => {
        job.last_updated = '2026-12-14';
        job.updated_at = '2026-12-14T10:00:01Z';
      };
      const { status, body } = await callHandler(db, 'PATCH', { id: JOB_ID, ...patch });
      expect(status).toBe(409);
      expect(body.code).toBe('conflict');
      expect(db.job.last_updated).toBe('2026-12-14');
      expect(db.job.status).toBe('RESEARCH');
      expect(db.audit).toEqual([]);
    });
  }

  test('concurrent status change yields 409 and no audit entry', async () => {
    const db = new FakeDb(['jobs:update-status']);
    db.onJobRead = job => {
      job.status = 'INTERVIEW';
      // The set_jobs_updated_at trigger bumps the row version on any update.
      job.updated_at = '2026-12-14T10:00:01Z';
    };
    const { status, body } = await callHandler(db, 'PATCH', {
      id: JOB_ID, status: 'APPLIED'
    });
    expect(status).toBe(409);
    expect(body.code).toBe('conflict');
    // The concurrent update wins; ours did not land and was not audited.
    expect(db.job.status).toBe('INTERVIEW');
    expect(db.audit).toEqual([]);
  });

  test('concurrent notes change yields 409 and no audit entry', async () => {
    const db = new FakeDb(['jobs:update-notes']);
    db.onJobRead = job => {
      job.notes = 'concurrent note';
      job.updated_at = '2026-12-14T10:00:01Z';
    };
    const { status, body } = await callHandler(db, 'PATCH', {
      id: JOB_ID, notes: 'my note'
    });
    expect(status).toBe(409);
    expect(body.code).toBe('conflict');
    expect(db.job.notes).toBe('concurrent note');
    expect(db.audit).toEqual([]);
  });

  test('notes PATCH never puts the previous notes text into a filter', async () => {
    // PostgREST filters travel in the request URL, so comparing the old
    // notes text would leak private notes into logs and blow URL limits
    // for long notes. The version check must use updated_at instead.
    const longNotes = 'ü'.repeat(10000);
    const db = new FakeDb(['jobs:update-notes'], { notes: longNotes });
    const { status, body } = await callHandler(db, 'PATCH', {
      id: JOB_ID, notes: 'replacement note'
    });
    expect(status).toBe(200);
    expect(body).toEqual({ job: { id: JOB_ID } });
    expect(db.job.notes).toBe('replacement note');
    expect(db.audit.map(entry => entry.action)).toEqual(['job.notes_updated']);
    const jobUpdateFilters = db.filterLog.filter(
      filter => filter.table === 'jobs' && filter.operation === 'update'
    );
    expect(jobUpdateFilters.map(filter => filter.column)).not.toContain('notes');
    expect(jobUpdateFilters).toContainEqual({
      table: 'jobs',
      operation: 'update',
      column: 'updated_at',
      value: '2026-12-01T10:00:00Z'
    });
    for (const filter of db.filterLog) {
      expect(String(filter.value)).not.toContain('üü');
    }
  });

  test('last_used_at bookkeeping is scoped to the token owner', async () => {
    const db = new FakeDb(['jobs:read']);
    const { status } = await callHandler(db, 'GET');
    expect(status).toBe(200);
    expect(db.filterLog).toContainEqual({
      table: 'integration_tokens',
      operation: 'update',
      column: 'user_id',
      value: USER_ID
    });
  });
});
