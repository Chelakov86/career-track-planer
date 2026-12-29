import { test, expect } from '@playwright/test';
import { BoardSelection, emptySelection, quickFilters, selectBoardJobs, toggleStatus } from '../src/lib/jobBoardSelection';
import { ApplicationStatus, JobApplication } from '../src/types';
import {
  formatLastUpdatedDate,
  formatNextScheduledInterview,
  getBoardViewStorageKey,
  getNextScheduledInterviewRound,
  MISSING_VALUE_PLACEHOLDER,
  paginateItems,
  readBoardViewMode,
  TABLE_PAGE_SIZE,
  writeBoardViewMode,
} from '../src/lib/jobBoardView';

const makeJob = (overrides: Partial<JobApplication> = {}): JobApplication => ({
  id: 'job-1',
  company: 'Acme Corp',
  position: 'Software Engineer',
  location: 'Berlin',
  status: ApplicationStatus.RESEARCH,
  dateAdded: '2026-05-01',
  lastUpdated: '2026-05-02',
  updatedAt: '2026-05-02T10:30:00.000Z',
  notes: '',
  ...overrides,
});

test.describe('Job Board table/list view utilities', () => {
  test('persists view mode per user with safe fallback on invalid or throwing storage', () => {
    const store = new Map<string, string>();
    const memoryStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    };

    expect(getBoardViewStorageKey('user-a')).toBe('careertrack.boardView.user-a');
    expect(getBoardViewStorageKey('')).toBeNull();
    expect(getBoardViewStorageKey(null)).toBeNull();

    // Default to board
    expect(readBoardViewMode('user-a', memoryStorage)).toBe('board');
    expect(readBoardViewMode(undefined, memoryStorage)).toBe('board');

    // User-scoped persistence
    writeBoardViewMode('user-a', 'table', memoryStorage);
    expect(readBoardViewMode('user-a', memoryStorage)).toBe('table');
    expect(readBoardViewMode('user-b', memoryStorage)).toBe('board');

    // Corrupt stored values fall back to board
    store.set('careertrack.boardView.user-b', 'unexpected');
    expect(readBoardViewMode('user-b', memoryStorage)).toBe('board');

    // Throwing storage never crashes
    const brokenStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readBoardViewMode('user-a', brokenStorage)).toBe('board');
    expect(() => writeBoardViewMode('user-a', 'table', brokenStorage)).not.toThrow();
  });

  test('selects and formats the next scheduled Interview Round accurately', () => {
    const now = new Date(2026, 4, 10, 14, 0, 0); // 2026-05-10 14:00 local
    const job = makeJob({
      interviewRounds: [
        {
          id: 'r-past',
          jobId: 'job-1',
          roundName: 'Past Screen',
          interviewDate: '2026-05-09',
          startTime: '10:00',
          status: 'scheduled',
          createdAt: '2026-05-01T10:00:00Z',
          updatedAt: '2026-05-01T10:00:00Z',
        },
        {
          id: 'r-earlier-today',
          jobId: 'job-1',
          roundName: 'Morning Call',
          interviewDate: '2026-05-10',
          startTime: '11:00',
          status: 'scheduled',
          createdAt: '2026-05-01T10:00:00Z',
          updatedAt: '2026-05-01T10:00:00Z',
        },
        {
          id: 'r-completed',
          jobId: 'job-1',
          roundName: 'Completed Future',
          interviewDate: '2026-05-11',
          startTime: '09:00',
          status: 'completed',
          createdAt: '2026-05-01T10:00:00Z',
          updatedAt: '2026-05-01T10:00:00Z',
        },
        {
          id: 'r-next',
          jobId: 'job-1',
          roundName: 'Technical Round',
          interviewDate: '2026-05-10',
          startTime: '15:30:00',
          status: 'scheduled',
          createdAt: '2026-05-01T10:00:00Z',
          updatedAt: '2026-05-01T10:00:00Z',
        },
        {
          id: 'r-later',
          jobId: 'job-1',
          roundName: 'Final Round',
          interviewDate: '2026-05-14',
          startTime: '10:00',
          status: 'scheduled',
          createdAt: '2026-05-01T10:00:00Z',
          updatedAt: '2026-05-01T10:00:00Z',
        },
      ],
    });

    const next = getNextScheduledInterviewRound(job, now);
    expect(next?.id).toBe('r-next');
    expect(formatNextScheduledInterview(next, 'de')).toBe('10.05.2026 15:30');
    expect(formatNextScheduledInterview(next, 'en')).toBe('05/10/2026 15:30');
    expect(formatNextScheduledInterview(undefined, 'en')).toBeNull();
  });

  test('formats localized last updated date with fallback placeholder', () => {
    const withUpdatedAt = makeJob({
      updatedAt: new Date(2026, 4, 6, 12, 0, 0).toISOString(),
      lastUpdated: '2026-05-01',
    });
    expect(formatLastUpdatedDate(withUpdatedAt, 'de')).toBe('06.05.2026');
    expect(formatLastUpdatedDate(withUpdatedAt, 'en')).toBe('05/06/2026');

    const dateOnly = makeJob({ updatedAt: undefined, lastUpdated: '2026-05-06' });
    expect(formatLastUpdatedDate(dateOnly, 'de')).toBe('06.05.2026');
    expect(formatLastUpdatedDate(dateOnly, 'en')).toBe('05/06/2026');

    const missing = makeJob({ updatedAt: undefined, lastUpdated: '' });
    expect(formatLastUpdatedDate(missing, 'en')).toBe(MISSING_VALUE_PLACEHOLDER);
  });

  test('paginates globally at 25 items per page and clamps out-of-range pages', () => {
    const items = Array.from({ length: 105 }, (_, i) => i + 1);
    expect(TABLE_PAGE_SIZE).toBe(25);

    const p1 = paginateItems(items, 1);
    expect(p1.page).toBe(1);
    expect(p1.totalPages).toBe(5);
    expect(p1.startIndex).toBe(1);
    expect(p1.endIndex).toBe(25);
    expect(p1.pageItems).toHaveLength(25);
    expect(p1.pageItems[0]).toBe(1);

    const p5 = paginateItems(items, 5);
    expect(p5.page).toBe(5);
    expect(p5.startIndex).toBe(101);
    expect(p5.endIndex).toBe(105);
    expect(p5.pageItems).toEqual([101, 102, 103, 104, 105]);

    // Clamping after deletion shrinks total pages
    const clamped = paginateItems(items.slice(0, 25), 5);
    expect(clamped.page).toBe(1);
    expect(clamped.totalPages).toBe(1);
    expect(clamped.endIndex).toBe(25);

    // Clamping below 1 and empty array
    expect(paginateItems(items, 0).page).toBe(1);
    const empty = paginateItems([], 3);
    expect(empty.page).toBe(1);
    expect(empty.totalPages).toBe(1);
    expect(empty.startIndex).toBe(0);
    expect(empty.endIndex).toBe(0);
    expect(empty.pageItems).toEqual([]);
  });
});

test.describe('Existing board selection (#149)', () => {
  const criteria: BoardSelection = {
    searchQuery: '',
    dateAddedFrom: '',
    dateAddedTo: '',
    lastUpdatedFrom: '',
    lastUpdatedTo: '',
  };

  test('returns a separate array in source order even without filters', () => {
    const jobs = Object.freeze([makeJob({ id: 'b' }), makeJob({ id: 'a' })]);
    const result = selectBoardJobs(jobs, { ...criteria, searchQuery: '   ' });
    expect(result).not.toBe(jobs);
    expect(result).toEqual(jobs);
  });

  test('matches every query term in company, position, location or notes', () => {
    const jobs = ['company', 'position', 'location', 'notes', 'salary'].map(field =>
      makeJob({ id: field, location: undefined, [field]: 'A Remote Team in Berlin' })
    );
    const result = selectBoardJobs(jobs, { ...criteria, searchQuery: '  remote TEAM  ' });
    expect(result.map(job => job.id)).toEqual(['company', 'position', 'location', 'notes']);
    expect(selectBoardJobs([makeJob()], { ...criteria, searchQuery: 'Acme Berlin' })).toHaveLength(1);
  });

  test('searches German spellings across fields without approximate matches (#151)', () => {
    const job = makeJob({ company: 'Siemens', position: 'Sales Manager', location: 'München', notes: 'Straße' });
    for (const searchQuery of ['Siemens Manager', 'MUNCHEN', 'muenchen', 'strasse', 'siemens   Manager münchen STRASSE']) {
      expect(selectBoardJobs([job], { ...criteria, searchQuery })).toEqual([job]);
    }
    for (const searchQuery of ['Siemans', 'Siemens Missing', 'Munchne']) {
      expect(selectBoardJobs([job], { ...criteria, searchQuery })).toEqual([]);
    }
  });

  test('combines multiple locations with status and excludes empty values by default (#151)', () => {
    const jobs = ['Berlin', 'Hamburg', 'Berlin (Hybrid)', 'Köln', '  ', undefined].map(location =>
      makeJob({ location, status: ApplicationStatus.APPLIED }));
    jobs.push(makeJob({ location: 'Berlin' }));
    const filter = (operator: 'include' | 'exclude' | 'contains' | 'notContains', includeEmpty = false) =>
      selectBoardJobs(jobs, { ...criteria, statuses: [ApplicationStatus.APPLIED],
        textRules: { location: { operator, values: ['Berlin', 'Hamburg'], includeEmpty } },
      }).map(job => job.location);
    expect(filter('include')).toEqual(['Berlin', 'Hamburg']);
    expect(filter('contains')).toEqual(['Berlin', 'Hamburg', 'Berlin (Hybrid)']);
    expect(filter('exclude')).toEqual(['Berlin (Hybrid)', 'Köln']);
    expect(filter('notContains')).toEqual(['Köln']);
    expect(filter('notContains', true)).toEqual(['Köln', '  ', undefined]);
  });

  test('combines alternative statuses with both inclusive date ranges using lastUpdated, not updatedAt', () => {
    const jobs = [
      makeJob({ id: 'start', lastUpdated: '2026-05-03' }),
      makeJob({ id: 'end', status: ApplicationStatus.OFFER, dateAdded: '2026-05-02', lastUpdated: '2026-05-04' }),
      makeJob({ status: ApplicationStatus.APPLIED, lastUpdated: '2026-05-03' }),
      makeJob({ lastUpdated: '2026-05-02' }),
      makeJob({ lastUpdated: '2026-05-05' }),
      makeJob({ dateAdded: '2026-05-03', lastUpdated: '2026-05-03' }),
    ];
    const result = selectBoardJobs(jobs, {
      statuses: [ApplicationStatus.RESEARCH, ApplicationStatus.OFFER],
      searchQuery: 'acme',
      dateAddedFrom: '2026-05-01',
      dateAddedTo: '2026-05-02',
      lastUpdatedFrom: '2026-05-03',
      lastUpdatedTo: '2026-05-04',
    });
    expect(result.map(job => job.id)).toEqual(['start', 'end']);
  });
});

test('status exclusions reject every listed value and leave the Active preset intact', () => {
  const jobs = Object.values(ApplicationStatus).map(status => makeJob({ id: status, status }));
  const active = { ...emptySelection, statuses: quickFilters.active };
  const withoutOffers = toggleStatus(active, ApplicationStatus.OFFER, false);
  expect(selectBoardJobs(jobs, withoutOffers)).toHaveLength(3);
  expect(selectBoardJobs(jobs, active).map(job => job.status)).toEqual([
    ApplicationStatus.TO_APPLY, ApplicationStatus.APPLIED, ApplicationStatus.INTERVIEW, ApplicationStatus.OFFER,
  ]);
  const excluded = toggleStatus(toggleStatus(emptySelection, ApplicationStatus.RESEARCH, true), ApplicationStatus.REJECTED, true);
  expect(selectBoardJobs(jobs, excluded)).toEqual(selectBoardJobs(jobs, active));
  const all = jobs.reduce((criteria, job) => toggleStatus(criteria, job.status, false), emptySelection);
  expect(all.statuses).toBeUndefined();
});

test('mixed umlaut spellings work independently within words and field rules (#151)', () => {
  const job = makeJob({ company: 'Müller-Lüdenscheidt', location: 'München Süd' });
  for (const searchQuery of ['mueller-ludenscheidt', 'muller-luedenscheidt']) {
    expect(selectBoardJobs([job], { ...emptySelection, searchQuery })).toEqual([job]);
  }
  for (const operator of ['include', 'contains', 'exclude', 'notContains'] as const) {
    for (const text of ['Muenchen Sud', 'Munchen Sued']) {
      const selection = { ...emptySelection, textRules: { location: { operator, values: [text] } } };
      expect(selectBoardJobs([job], selection)).toEqual(['include', 'contains'].includes(operator) ? [job] : []);
    }
  }
  const literal = makeJob({ company: 'Müller (A+B) [GmbH]' });
  expect(selectBoardJobs([literal], { ...emptySelection, searchQuery: 'Mueller (A+B) [GmbH]' })).toEqual([literal]);
  expect(selectBoardJobs([literal], { ...emptySelection, searchQuery: '.*' })).toEqual([]);
  expect(selectBoardJobs([makeJob({ company: 'Blur' })], { ...emptySelection, searchQuery: 'Blue' })).toEqual([]);
});
