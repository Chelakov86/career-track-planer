import { test, expect } from '@playwright/test';
import { buildActivity } from '../src/lib/activity';
import { ApplicationStatus as Status, JobApplication } from '../src/types';
import { fetchAllRows } from '../src/lib/fetchAllRows';

const job: JobApplication = {
  id: 'one', company: 'Acme', position: 'Developer', status: Status.OFFER,
  dateAdded: '2026-01-01', lastUpdated: '2026-09-01', location: '', notes: '',
};
const now = new Date(2026, 6, 29, 12);

test('newest dates first, creation before transitions, timestamps then IDs within a day', () => {
  const change = {
    jobId: job.id, occurredOn: '2026-07-28', fromStatus: Status.APPLIED,
    toStatus: Status.INTERVIEW, createdAt: '2026-07-28T10:00:00Z', backfilled: false,
  };
  const events = [
    { ...change, id: 'b' },
    { ...change, id: 'later', createdAt: '2026-07-28T12:00:00Z', toStatus: Status.OFFER },
    { ...change, id: 'a' },
    { ...change, id: 'creation', fromStatus: null, createdAt: '2026-07-28T14:00:00Z' },
    { ...change, id: 'orphan', jobId: 'deleted' },
    { ...change, id: 'today', occurredOn: '2026-07-29' },
  ];
  expect(buildActivity([job], events, now).history.map(item => item.event.id))
    .toEqual(['today', 'creation', 'a', 'b', 'later']);
});

test('same-day scheduled appointments move out of upcoming after their local time', () => {
  const interviewRounds = ['14:00', '11:59:00', undefined, '12:00'].map((startTime, i) => ({
    id: String(i), jobId: job.id, roundName: 'Round', interviewDate: '2026-07-29',
    createdAt: '', updatedAt: '', status: 'scheduled' as const, startTime,
  }));
  const feed = buildActivity([{ ...job, interviewRounds }], [], now);
  expect(feed.upcoming.map(item => item.round.id)).toEqual(['2', '3', '0']);
  expect(feed.history.map(item => item.round.id)).toEqual(['1']);
});

test('rejects incomplete or overlapping pages', async () => {
  for (const second of [[], [{ id: 'a' }]]) {
    await expect(fetchAllRows(async offset => ({
      data: offset ? second : [{ id: 'a' }], count: 2, error: null,
    }))).rejects.toThrow();
  }
});
