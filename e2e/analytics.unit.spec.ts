import { test, expect } from '@playwright/test';
import {
  bucketKey,
  bucketLabel,
  buildActivitySeries,
  CohortConversionRate,
  computeCohortConversionRates,
  computePipelineSnapshotKpis,
  computeRejectionDepth,
  findEarliestDataDate,
  listBuckets,
  listJobActivities,
  resolvePeriod,
} from '../src/lib/analytics';
import { ApplicationEvent, ApplicationStatus, InterviewRound, JobApplication } from '../src/types';
import { getMillisecondsUntilNextLocalMidnight } from '../src/lib/date';

const makeEvent = (overrides: Partial<ApplicationEvent> = {}): ApplicationEvent => ({
  id: 'event-1',
  createdAt: '2026-07-27T00:00:00Z',
  jobId: 'job-1',
  fromStatus: null,
  toStatus: ApplicationStatus.RESEARCH,
  occurredOn: '2026-07-27',
  backfilled: false,
  ...overrides,
});

const makeRound = (overrides: Partial<InterviewRound> = {}): InterviewRound => ({
  id: 'round-1',
  jobId: 'job-1',
  roundName: 'Screening',
  interviewDate: '2026-07-29',
  status: 'scheduled',
  createdAt: '2026-07-01T00:00:00.000Z',
  updatedAt: '2026-07-01T00:00:00.000Z',
  ...overrides,
});

const makeJob = (overrides: Partial<JobApplication> = {}): JobApplication => ({
  id: 'job-1',
  company: 'Example GmbH',
  position: 'Engineer',
  location: 'Remote',
  status: ApplicationStatus.APPLIED,
  dateAdded: '2026-07-01',
  lastUpdated: '2026-07-01',
  notes: '',
  interviewRounds: [],
  ...overrides,
});

test.describe('analytics date helpers', () => {
  test('uses Monday-start ISO weeks and calendar months', () => {
    expect(bucketKey('2026-07-26', 'week')).toBe('2026-07-20');
    expect(bucketKey('2026-07-27', 'week')).toBe('2026-07-27');
    expect(bucketKey('2026-07-31', 'day')).toBe('2026-07-31');
    expect(bucketKey('2026-07-31', 'month')).toBe('2026-07');
  });

  test('resolves fixed-date presets and inclusive custom ranges', () => {
    const today = new Date(2026, 6, 31, 23, 45);

    expect(resolvePeriod('this_week', null, today)).toEqual({ from: '2026-07-27', to: '2026-07-31' });
    expect(resolvePeriod('last_4_weeks', null, today)).toEqual({ from: '2026-07-06', to: '2026-07-31' });
    expect(resolvePeriod('last_8_weeks', null, today)).toEqual({ from: '2026-06-08', to: '2026-07-31' });
    expect(resolvePeriod('last_3_months', null, today)).toEqual({ from: '2026-05-01', to: '2026-07-31' });
    expect(resolvePeriod('this_year', null, today)).toEqual({ from: '2026-01-01', to: '2026-07-31' });
    const earliestData = findEarliestDataDate(
      [makeEvent({ occurredOn: '2025-12-12' })],
      [makeJob({ interviewRounds: [makeRound({ interviewDate: '2026-01-01' })] })]
    );
    expect(resolvePeriod('all_time', null, today, earliestData)).toEqual({ from: '2025-12-12', to: '2026-07-31' });
    expect(resolvePeriod('all_time', null, today)).toEqual({ from: '2026-07-31', to: '2026-07-31' });
    expect(resolvePeriod('custom', { from: '2026-07-20', to: '2026-07-31' }, today)).toEqual({
      from: '2026-07-20',
      to: '2026-07-31',
    });
  });

  test('zero-fills all buckets intersecting a selected range', () => {
    expect(listBuckets({ from: '2026-07-26', to: '2026-08-05' }, 'week')).toEqual([
      '2026-07-20',
      '2026-07-27',
      '2026-08-03',
    ]);

    expect(listBuckets({ from: '2026-07-30', to: '2026-08-01' }, 'day')).toEqual([
      '2026-07-30',
      '2026-07-31',
      '2026-08-01',
    ]);
  });

  test('returns stable zero values for an empty data set', () => {
    const period = { from: '2026-07-30', to: '2026-07-31' };

    expect(buildActivitySeries([], [], period, 'day')).toEqual([
      { bucket: '2026-07-30', added: 0, applied: 0, rejected: 0, interviews: 0 },
      { bucket: '2026-07-31', added: 0, applied: 0, rejected: 0, interviews: 0 },
    ]);
    expect(computeRejectionDepth([], [], period)).toEqual({ zero: 0, one: 0, two: 0, threePlus: 0 });
  });

  test('formats bucket labels for both supported languages', () => {
    expect(bucketLabel('2026-07-27', 'week', 'en')).toContain('27');
    expect(bucketLabel('2026-07-27', 'week', 'de')).toContain('27');
    expect(bucketLabel('2026-07', 'month', 'en')).toContain('2026');
    expect(bucketLabel('2026-07', 'month', 'de')).toContain('2026');
  });

  test('calculates the delay until the next local midnight', () => {
    expect(getMillisecondsUntilNextLocalMidnight(new Date(2026, 6, 31, 23, 59, 50))).toBe(10_000);
  });
});

test.describe('buildActivitySeries', () => {
  test('counts event facts independently, including backfilled and repeated outcomes', () => {
    const events = [
      makeEvent({ id: 'created-applied', toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-27' }),
      makeEvent({
        id: 'backward-move',
        fromStatus: ApplicationStatus.APPLIED,
        toStatus: ApplicationStatus.TO_APPLY,
        occurredOn: '2026-07-28',
        backfilled: true,
      }),
      makeEvent({
        id: 'reapplication',
        fromStatus: ApplicationStatus.TO_APPLY,
        toStatus: ApplicationStatus.APPLIED,
        occurredOn: '2026-07-29',
      }),
      makeEvent({
        id: 'backfilled-applied',
        fromStatus: ApplicationStatus.RESEARCH,
        toStatus: ApplicationStatus.APPLIED,
        occurredOn: '2026-07-28',
        backfilled: true,
      }),
      makeEvent({
        id: 'rejection',
        fromStatus: ApplicationStatus.APPLIED,
        toStatus: ApplicationStatus.REJECTED,
        occurredOn: '2026-07-30',
        backfilled: true,
      }),
      makeEvent({
        id: 'repeated-rejection',
        fromStatus: ApplicationStatus.APPLIED,
        toStatus: ApplicationStatus.REJECTED,
        occurredOn: '2026-07-30',
      }),
      makeEvent({ id: 'outside', occurredOn: '2026-07-31' }),
    ];

    expect(buildActivitySeries(events, [], { from: '2026-07-27', to: '2026-07-30' }, 'day')).toEqual([
      { bucket: '2026-07-27', added: 1, applied: 1, rejected: 0, interviews: 0 },
      { bucket: '2026-07-28', added: 0, applied: 1, rejected: 0, interviews: 0 },
      { bucket: '2026-07-29', added: 0, applied: 1, rejected: 0, interviews: 0 },
      { bucket: '2026-07-30', added: 0, applied: 0, rejected: 2, interviews: 0 },
    ]);
  });

  test('places current interview rounds in their date grain regardless of status', () => {
    const job = makeJob({
      interviewRounds: [
        makeRound({ id: 'scheduled', interviewDate: '2026-07-27', status: 'scheduled' }),
        makeRound({ id: 'completed', interviewDate: '2026-07-29', status: 'completed' }),
      ],
    });
    const period = { from: '2026-07-27', to: '2026-07-31' };

    expect(buildActivitySeries([], [job], period, 'day')).toEqual([
      { bucket: '2026-07-27', added: 0, applied: 0, rejected: 0, interviews: 1 },
      { bucket: '2026-07-28', added: 0, applied: 0, rejected: 0, interviews: 0 },
      { bucket: '2026-07-29', added: 0, applied: 0, rejected: 0, interviews: 1 },
      { bucket: '2026-07-30', added: 0, applied: 0, rejected: 0, interviews: 0 },
      { bucket: '2026-07-31', added: 0, applied: 0, rejected: 0, interviews: 0 },
    ]);

    const rescheduledJob = makeJob({
      interviewRounds: [makeRound({ id: 'scheduled', interviewDate: '2026-07-31' })],
    });
    expect(buildActivitySeries([], [rescheduledJob], period, 'day').map(bucket => bucket.interviews)).toEqual([
      0, 0, 0, 0, 1,
    ]);
    expect(buildActivitySeries([], [makeJob()], period, 'day').every(bucket => bucket.interviews === 0)).toBe(true);
  });
});

test.describe('computeRejectionDepth', () => {
  test('classifies rounds reached on or before each rejection date', () => {
    const jobs = [
      makeJob({ id: 'zero', interviewRounds: [] }),
      makeJob({
        id: 'one',
        interviewRounds: [
          makeRound({ id: 'one-before', jobId: 'one', interviewDate: '2026-07-10' }),
          makeRound({ id: 'one-after', jobId: 'one', interviewDate: '2026-07-11' }),
        ],
      }),
      makeJob({
        id: 'two',
        interviewRounds: [
          makeRound({ id: 'two-first', jobId: 'two', interviewDate: '2026-07-08' }),
          makeRound({ id: 'two-second', jobId: 'two', interviewDate: '2026-07-10' }),
          makeRound({ id: 'two-after', jobId: 'two', interviewDate: '2026-07-11' }),
        ],
      }),
      makeJob({
        id: 'three-plus',
        interviewRounds: [0, 1, 2, 3].map(index =>
          makeRound({ id: `three-${index}`, jobId: 'three-plus', interviewDate: `2026-07-0${index + 1}` })
        ),
      }),
    ];
    const events = [
      makeEvent({ id: 'zero-rejection', jobId: 'zero', toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-10' }),
      makeEvent({ id: 'one-rejection', jobId: 'one', toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-10' }),
      makeEvent({ id: 'two-rejection', jobId: 'two', toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-10' }),
      makeEvent({ id: 'three-rejection', jobId: 'three-plus', toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-10' }),
      makeEvent({ id: 'outside-rejection', jobId: 'zero', toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-08-01' }),
    ];

    expect(computeRejectionDepth(events, jobs, { from: '2026-07-01', to: '2026-07-31' })).toEqual({
      zero: 1,
      one: 1,
      two: 1,
      threePlus: 1,
    });
  });

  test('counts repeated rejection events separately using each event date', () => {
    const job = makeJob({
      id: 'reapplied',
      interviewRounds: [
        makeRound({ id: 'first-round', jobId: 'reapplied', interviewDate: '2026-07-05' }),
        makeRound({ id: 'second-round', jobId: 'reapplied', interviewDate: '2026-07-15' }),
      ],
    });
    const events = [
      makeEvent({ id: 'first-rejection', jobId: 'reapplied', toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-05' }),
      makeEvent({ id: 'second-rejection', jobId: 'reapplied', toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-15' }),
    ];

    expect(computeRejectionDepth(events, [job], { from: '2026-07-01', to: '2026-07-31' })).toEqual({
      zero: 0,
      one: 1,
      two: 1,
      threePlus: 0,
    });
  });
});

test.describe('listJobActivities', () => {
  test('counts each activity type for a job with events and interview rounds in the period', () => {
    const job = makeJob({
      id: 'job-1',
      interviewRounds: [makeRound({ id: 'round-1', jobId: 'job-1', interviewDate: '2026-07-15' })],
    });
    const events = [
      makeEvent({ id: 'added', jobId: 'job-1', fromStatus: null, toStatus: ApplicationStatus.RESEARCH, occurredOn: '2026-07-10' }),
      makeEvent({ id: 'applied', jobId: 'job-1', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-12' }),
      makeEvent({ id: 'rejected', jobId: 'job-1', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-14' }),
    ];
    const period = { from: '2026-07-01', to: '2026-07-31' };

    expect(listJobActivities(events, [job], period)).toEqual([
      {
        job,
        added: 1,
        applied: 1,
        rejected: 1,
        interviews: 1,
        lastActivity: '2026-07-15',
      },
    ]);
  });

  test('skips events whose job no longer exists', () => {
    const job = makeJob({ id: 'job-1' });
    const events = [
      makeEvent({ id: 'added', jobId: 'job-1', occurredOn: '2026-07-10' }),
      makeEvent({ id: 'ghost-added', jobId: 'deleted-job', occurredOn: '2026-07-11' }),
    ];
    const period = { from: '2026-07-01', to: '2026-07-31' };

    const activities = listJobActivities(events, [job], period);

    expect(activities).toHaveLength(1);
    expect(activities[0].job.id).toBe('job-1');
  });

  test('excludes jobs with no activity in the period', () => {
    const inside = makeJob({ id: 'inside', dateAdded: '2026-07-10' });
    const outside = makeJob({
      id: 'outside',
      dateAdded: '2026-06-01',
      interviewRounds: [makeRound({ id: 'outside-round', jobId: 'outside', interviewDate: '2026-06-15' })],
    });
    const events = [
      makeEvent({ id: 'added-inside', jobId: 'inside', occurredOn: '2026-07-10' }),
      makeEvent({ id: 'added-outside', jobId: 'outside', occurredOn: '2026-06-01' }),
    ];
    const period = { from: '2026-07-01', to: '2026-07-31' };

    const activities = listJobActivities(events, [inside, outside], period);

    expect(activities).toHaveLength(1);
    expect(activities[0].job.id).toBe('inside');
  });

  test('counts repeated events of the same type as facts', () => {
    const job = makeJob({ id: 'reapplied' });
    const events = [
      makeEvent({ id: 'applied-1', jobId: 'reapplied', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-05' }),
      makeEvent({ id: 'backward', jobId: 'reapplied', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.TO_APPLY, occurredOn: '2026-07-06' }),
      makeEvent({ id: 'applied-2', jobId: 'reapplied', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-07' }),
      makeEvent({ id: 'rejected-1', jobId: 'reapplied', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-08' }),
      makeEvent({ id: 'rejected-2', jobId: 'reapplied', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.REJECTED, occurredOn: '2026-07-09' }),
    ];
    const period = { from: '2026-07-01', to: '2026-07-31' };

    const activities = listJobActivities(events, [job], period);

    expect(activities[0].added).toBe(0);
    expect(activities[0].applied).toBe(2);
    expect(activities[0].rejected).toBe(2);
    expect(activities[0].lastActivity).toBe('2026-07-09');
  });

  test('counts interview rounds regardless of their status', () => {
    const job = makeJob({
      id: 'interviews',
      interviewRounds: [
        makeRound({ id: 'scheduled', jobId: 'interviews', interviewDate: '2026-07-10', status: 'scheduled' }),
        makeRound({ id: 'completed', jobId: 'interviews', interviewDate: '2026-07-12', status: 'completed' }),
        makeRound({ id: 'awaiting', jobId: 'interviews', interviewDate: '2026-07-14', status: 'awaiting_feedback' }),
      ],
    });
    const period = { from: '2026-07-01', to: '2026-07-31' };

    const activities = listJobActivities([], [job], period);

    expect(activities[0].interviews).toBe(3);
    expect(activities[0].lastActivity).toBe('2026-07-14');
  });

  test('respects inclusive period boundaries and ignores out-of-range activity', () => {
    const job = makeJob({ id: 'boundaries' });
    const events = [
      makeEvent({ id: 'on-from', jobId: 'boundaries', fromStatus: null, occurredOn: '2026-07-01' }),
      makeEvent({ id: 'on-to', jobId: 'boundaries', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-31' }),
      makeEvent({ id: 'before', jobId: 'boundaries', fromStatus: null, occurredOn: '2026-06-30' }),
      makeEvent({ id: 'after', jobId: 'boundaries', fromStatus: null, occurredOn: '2026-08-01' }),
    ];
    const period = { from: '2026-07-01', to: '2026-07-31' };

    const activities = listJobActivities(events, [job], period);

    expect(activities[0].added).toBe(1);
    expect(activities[0].applied).toBe(1);
    expect(activities[0].lastActivity).toBe('2026-07-31');
  });

  test('sorts results by most recent activity first', () => {
    const newer = makeJob({ id: 'newer' });
    const older = makeJob({ id: 'older' });
    const events = [
      makeEvent({ id: 'older-added', jobId: 'older', occurredOn: '2026-07-05' }),
      makeEvent({ id: 'newer-added', jobId: 'newer', occurredOn: '2026-07-20' }),
    ];
    const period = { from: '2026-07-01', to: '2026-07-31' };

    const activities = listJobActivities(events, [newer, older], period);

    expect(activities.map(activity => activity.job.id)).toEqual(['newer', 'older']);
  });

  test('returns an empty list for an invalid or empty period', () => {
    const job = makeJob({ id: 'job-1' });
    const events = [makeEvent({ id: 'added', jobId: 'job-1', occurredOn: '2026-07-10' })];

    expect(listJobActivities(events, [job], { from: '', to: '' })).toEqual([]);
    expect(listJobActivities(events, [job], { from: '2026-07-31', to: '2026-07-01' })).toEqual([]);
  });

  test('does not surface jobs whose only in-period event is a non-counted transition', () => {
    const job = makeJob({ id: 'only-backward' });
    const events = [
      makeEvent({ id: 'backward', jobId: 'only-backward', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.TO_APPLY, occurredOn: '2026-07-10' }),
    ];
    const period = { from: '2026-07-01', to: '2026-07-31' };

    expect(listJobActivities(events, [job], period)).toEqual([]);
  });
});

const expectValidConversionRate = (metric: CohortConversionRate) => {
  expect(metric.numerator).toBe(metric.numeratorJobIds.length);
  expect(metric.denominator).toBe(metric.cohortJobIds.length);
  expect(new Set(metric.cohortJobIds).size).toBe(metric.cohortJobIds.length);
  expect(new Set(metric.numeratorJobIds).size).toBe(metric.numeratorJobIds.length);
  const cohortSet = new Set(metric.cohortJobIds);
  for (const jobId of metric.numeratorJobIds) {
    expect(cohortSet.has(jobId)).toBe(true);
  }
  if (metric.denominator === 0) {
    expect(metric.rate).toBeUndefined();
  } else {
    expect(metric.rate).toBeGreaterThanOrEqual(0);
    expect(metric.rate).toBeLessThanOrEqual(100);
  }
};

test.describe('computePipelineSnapshotKpis', () => {
  test('counts current active pipeline and active interviews with drill-down IDs', () => {
    const jobs = [
      makeJob({ id: 'research-1', status: ApplicationStatus.RESEARCH }),
      makeJob({ id: 'to-apply-1', status: ApplicationStatus.TO_APPLY }),
      makeJob({ id: 'applied-1', status: ApplicationStatus.APPLIED }),
      makeJob({ id: 'interview-1', status: ApplicationStatus.INTERVIEW }),
      makeJob({ id: 'interview-2', status: ApplicationStatus.INTERVIEW }),
      makeJob({ id: 'offer-1', status: ApplicationStatus.OFFER }),
      makeJob({ id: 'rejected-1', status: ApplicationStatus.REJECTED }),
      makeJob({ id: 'interview-2', status: ApplicationStatus.INTERVIEW }),
    ];

    const snapshot = computePipelineSnapshotKpis(jobs);

    expect(snapshot.activePipeline).toEqual({
      count: 5,
      jobIds: ['to-apply-1', 'applied-1', 'interview-1', 'interview-2', 'offer-1'],
    });
    expect(snapshot.activeInterviews).toEqual({
      count: 2,
      jobIds: ['interview-1', 'interview-2'],
    });
  });

  test('returns zero counts and empty IDs when there are no jobs', () => {
    expect(computePipelineSnapshotKpis([])).toEqual({
      activePipeline: { count: 0, jobIds: [] },
      activeInterviews: { count: 0, jobIds: [] },
    });
  });
});

test.describe('computeCohortConversionRates', () => {
  test('never exceeds 100% when older applications produce interviews in a week with two submissions', () => {
    const period = { from: '2026-07-27', to: '2026-07-31' };
    const today = new Date(2026, 6, 31, 12, 0);
    const newJobs = [
      makeJob({ id: 'new-1', status: ApplicationStatus.APPLIED }),
      makeJob({ id: 'new-2', status: ApplicationStatus.APPLIED }),
    ];
    const olderJobs = ['old-1', 'old-2', 'old-3', 'old-4', 'old-5'].map(id =>
      makeJob({ id, status: ApplicationStatus.INTERVIEW })
    );
    const jobs = [...newJobs, ...olderJobs];

    const events: ApplicationEvent[] = [
      makeEvent({ id: 'new-1-applied', jobId: 'new-1', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-28' }),
      makeEvent({ id: 'new-2-applied', jobId: 'new-2', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-29' }),
      ...olderJobs.flatMap((job, index) => [
        makeEvent({
          id: `${job.id}-applied`,
          jobId: job.id,
          fromStatus: ApplicationStatus.TO_APPLY,
          toStatus: ApplicationStatus.APPLIED,
          occurredOn: '2026-06-15',
        }),
        makeEvent({
          id: `${job.id}-interview`,
          jobId: job.id,
          fromStatus: ApplicationStatus.APPLIED,
          toStatus: ApplicationStatus.INTERVIEW,
          occurredOn: `2026-07-${27 + (index % 5)}`,
        }),
      ]),
    ];

    const kpis = computeCohortConversionRates(events, jobs, period, today);

    expectValidConversionRate(kpis.interviewRate);
    expectValidConversionRate(kpis.offerRate);
    expect(kpis.cohortSize).toBe(2);
    expect(kpis.cohortJobIds).toEqual(['new-2', 'new-1']);
    expect(kpis.hasIncompleteBackfilledHistory).toBe(false);
    expect(kpis.interviewRate).toEqual({
      numerator: 0,
      denominator: 2,
      rate: 0,
      numeratorJobIds: [],
      cohortJobIds: ['new-2', 'new-1'],
      hasIncompleteBackfilledHistory: false,
    });
    expect(kpis.offerRate).toEqual({
      numerator: 0,
      denominator: 2,
      rate: 0,
      numeratorJobIds: [],
      cohortJobIds: ['new-2', 'new-1'],
      hasIncompleteBackfilledHistory: false,
    });
  });

  test('includes jobs created directly in APPLIED and tracks their outcomes', () => {
    const period = { from: '2026-07-01', to: '2026-07-31' };
    const today = new Date(2026, 6, 31, 12, 0);
    const jobs = [
      makeJob({ id: 'direct-applied', status: ApplicationStatus.OFFER }),
      makeJob({ id: 'direct-interview', status: ApplicationStatus.INTERVIEW }),
    ];
    const events: ApplicationEvent[] = [
      makeEvent({ id: 'e1', jobId: 'direct-applied', fromStatus: null, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-10' }),
      makeEvent({ id: 'e2', jobId: 'direct-applied', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-15' }),
      makeEvent({ id: 'e3', jobId: 'direct-applied', fromStatus: ApplicationStatus.INTERVIEW, toStatus: ApplicationStatus.OFFER, occurredOn: '2026-07-20' }),
      makeEvent({ id: 'e4', jobId: 'direct-interview', fromStatus: null, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-12' }),
    ];

    const kpis = computeCohortConversionRates(events, jobs, period, today);

    expectValidConversionRate(kpis.interviewRate);
    expectValidConversionRate(kpis.offerRate);
    expect(kpis.cohortJobIds).toEqual(['direct-applied']);
    expect(kpis.interviewRate.numeratorJobIds).toEqual(['direct-applied']);
    expect(kpis.interviewRate.rate).toBe(100);
    expect(kpis.offerRate.numeratorJobIds).toEqual(['direct-applied']);
    expect(kpis.offerRate.rate).toBe(100);
  });

  test('uses the first qualifying APPLIED date per job, handles repeated and backward moves, and preserves raw activity counts', () => {
    const period = { from: '2026-07-01', to: '2026-07-31' };
    const today = new Date(2026, 6, 31, 12, 0);
    const jobs = [
      makeJob({ id: 'reapplied', status: ApplicationStatus.APPLIED }),
      makeJob({ id: 'moved-back', status: ApplicationStatus.TO_APPLY }),
    ];
    // Intentionally unsorted to verify first qualifying date does not depend on array order.
    const events: ApplicationEvent[] = [
      makeEvent({ id: 'reapplied-second', jobId: 'reapplied', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-20' }),
      makeEvent({ id: 'reapplied-interview-between', jobId: 'reapplied', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-15' }),
      makeEvent({ id: 'reapplied-back', jobId: 'reapplied', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.TO_APPLY, occurredOn: '2026-07-12' }),
      makeEvent({ id: 'reapplied-first', jobId: 'reapplied', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-10' }),
      makeEvent({ id: 'moved-back-applied', jobId: 'moved-back', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-08' }),
      makeEvent({ id: 'moved-back-revert', jobId: 'moved-back', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.TO_APPLY, occurredOn: '2026-07-09' }),
    ];

    const kpis = computeCohortConversionRates(events, jobs, period, today);
    const series = buildActivitySeries(events, jobs, period, 'month');

    expectValidConversionRate(kpis.interviewRate);
    expectValidConversionRate(kpis.offerRate);
    expect(kpis.cohortSize).toBe(2);
    expect(kpis.cohortJobIds).toEqual(['reapplied', 'moved-back']);
    expect(kpis.interviewRate.numerator).toBe(1);
    expect(kpis.interviewRate.denominator).toBe(2);
    expect(kpis.interviewRate.rate).toBe(50);
    expect(kpis.interviewRate.numeratorJobIds).toEqual(['reapplied']);
    // Raw activity still counts both APPLIED transitions on the re-applied job plus moved-back.
    expect(series).toEqual([
      { bucket: '2026-07', added: 0, applied: 3, rejected: 0, interviews: 0 },
    ]);
  });

  test('counts same-day outcomes, excludes earlier outcomes and unrelated or deleted jobs', () => {
    const period = { from: '2026-07-01', to: '2026-07-31' };
    const today = new Date(2026, 6, 31, 12, 0);
    const jobs = [
      makeJob({ id: 'same-day', status: ApplicationStatus.OFFER }),
      makeJob({ id: 'earlier-only', status: ApplicationStatus.APPLIED }),
      makeJob({ id: 'unrelated', status: ApplicationStatus.OFFER }),
    ];
    const events: ApplicationEvent[] = [
      makeEvent({ id: 'same-day-applied', jobId: 'same-day', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-15' }),
      makeEvent({ id: 'same-day-interview', jobId: 'same-day', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-15' }),
      makeEvent({ id: 'same-day-offer', jobId: 'same-day', fromStatus: ApplicationStatus.INTERVIEW, toStatus: ApplicationStatus.OFFER, occurredOn: '2026-07-15' }),
      makeEvent({ id: 'earlier-interview', jobId: 'earlier-only', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-14' }),
      makeEvent({ id: 'earlier-offer', jobId: 'earlier-only', fromStatus: ApplicationStatus.INTERVIEW, toStatus: ApplicationStatus.OFFER, occurredOn: '2026-06-25' }),
      makeEvent({ id: 'earlier-reapplied', jobId: 'earlier-only', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-15' }),
      makeEvent({ id: 'unrelated-applied', jobId: 'unrelated', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-06-20' }),
      makeEvent({ id: 'unrelated-interview', jobId: 'unrelated', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-16' }),
      makeEvent({ id: 'unrelated-offer', jobId: 'unrelated', fromStatus: ApplicationStatus.INTERVIEW, toStatus: ApplicationStatus.OFFER, occurredOn: '2026-07-18' }),
      makeEvent({ id: 'ghost-applied', jobId: 'deleted-job', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-15' }),
    ];

    const kpis = computeCohortConversionRates(events, jobs, period, today);

    expectValidConversionRate(kpis.interviewRate);
    expectValidConversionRate(kpis.offerRate);
    expect(kpis.cohortJobIds).toEqual(['earlier-only', 'same-day']);
    expect(kpis.interviewRate.numeratorJobIds).toEqual(['same-day']);
    expect(kpis.interviewRate.rate).toBe(50);
    expect(kpis.offerRate.numeratorJobIds).toEqual(['same-day']);
    expect(kpis.offerRate.rate).toBe(50);
  });

  test('respects inclusive period and local today boundaries and allows late outcomes to mature rates', () => {
    const period = { from: '2026-07-01', to: '2026-07-07' };
    const jobs = [
      makeJob({ id: 'before-from' }),
      makeJob({ id: 'on-from' }),
      makeJob({ id: 'on-to' }),
      makeJob({ id: 'after-to' }),
    ];
    const events: ApplicationEvent[] = [
      makeEvent({ id: 'e-before', jobId: 'before-from', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-06-30' }),
      makeEvent({ id: 'e-from', jobId: 'on-from', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-01' }),
      makeEvent({ id: 'e-to', jobId: 'on-to', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-07' }),
      makeEvent({ id: 'e-after', jobId: 'after-to', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-08' }),
      // Outcomes after the selected period ended
      makeEvent({ id: 'late-interview', jobId: 'on-from', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-20' }),
      makeEvent({ id: 'late-offer', jobId: 'on-to', fromStatus: ApplicationStatus.INTERVIEW, toStatus: ApplicationStatus.OFFER, occurredOn: '2026-08-05' }),
    ];

    const earlyCheck = computeCohortConversionRates(events, jobs, period, new Date(2026, 6, 19, 23, 59));
    expectValidConversionRate(earlyCheck.interviewRate);
    expectValidConversionRate(earlyCheck.offerRate);
    expect(earlyCheck.cohortJobIds).toEqual(['on-to', 'on-from']);
    expect(earlyCheck.interviewRate.rate).toBe(0);
    expect(earlyCheck.offerRate.rate).toBe(0);

    const midCheck = computeCohortConversionRates(events, jobs, period, new Date(2026, 6, 20, 0, 1));
    expectValidConversionRate(midCheck.interviewRate);
    expectValidConversionRate(midCheck.offerRate);
    expect(midCheck.interviewRate.numeratorJobIds).toEqual(['on-from']);
    expect(midCheck.interviewRate.rate).toBe(50);
    expect(midCheck.offerRate.numeratorJobIds).toEqual([]);
    expect(midCheck.offerRate.rate).toBe(0);

    const maturedCheck = computeCohortConversionRates(events, jobs, period, new Date(2026, 7, 5, 12, 0));
    expectValidConversionRate(maturedCheck.interviewRate);
    expectValidConversionRate(maturedCheck.offerRate);
    expect(maturedCheck.interviewRate.numeratorJobIds).toEqual(['on-from']);
    expect(maturedCheck.interviewRate.rate).toBe(50);
    expect(maturedCheck.offerRate.numeratorJobIds).toEqual(['on-to']);
    expect(maturedCheck.offerRate.rate).toBe(50);
  });

  test('counts a cohort member only once across multiple outcome events and multiple interview rounds', () => {
    const period = { from: '2026-07-01', to: '2026-07-31' };
    const today = new Date(2026, 7, 10, 12, 0);
    const jobs = [
      makeJob({
        id: 'multi-live',
        interviewRounds: [
          makeRound({ id: 'r1', jobId: 'multi-live', interviewDate: '2026-07-10', status: 'completed' }),
          makeRound({ id: 'r2', jobId: 'multi-live', interviewDate: '2026-07-15', status: 'awaiting_feedback' }),
        ],
      }),
      makeJob({
        id: 'multi-legacy',
        interviewRounds: [
          makeRound({ id: 'r3', jobId: 'multi-legacy', interviewDate: '2026-07-11', status: 'completed' }),
          makeRound({ id: 'r4', jobId: 'multi-legacy', interviewDate: '2026-07-18', status: 'completed' }),
          makeRound({ id: 'r5', jobId: 'multi-legacy', interviewDate: '2026-07-25', status: 'awaiting_feedback' }),
        ],
      }),
    ];
    const events: ApplicationEvent[] = [
      makeEvent({ id: 'live-applied', jobId: 'multi-live', fromStatus: ApplicationStatus.TO_APPLY, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-05', backfilled: false }),
      makeEvent({ id: 'live-int-1', jobId: 'multi-live', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-10', backfilled: false }),
      makeEvent({ id: 'live-int-2', jobId: 'multi-live', fromStatus: ApplicationStatus.APPLIED, toStatus: ApplicationStatus.INTERVIEW, occurredOn: '2026-07-16', backfilled: false }),
      makeEvent({ id: 'live-offer-1', jobId: 'multi-live', fromStatus: ApplicationStatus.INTERVIEW, toStatus: ApplicationStatus.OFFER, occurredOn: '2026-07-20', backfilled: false }),
      makeEvent({ id: 'live-offer-2', jobId: 'multi-live', fromStatus: ApplicationStatus.INTERVIEW, toStatus: ApplicationStatus.OFFER, occurredOn: '2026-07-22', backfilled: false }),
      makeEvent({ id: 'legacy-applied', jobId: 'multi-legacy', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-04', backfilled: true }),
    ];

    const kpis = computeCohortConversionRates(events, jobs, period, today);

    expectValidConversionRate(kpis.interviewRate);
    expectValidConversionRate(kpis.offerRate);
    expect(kpis.cohortSize).toBe(2);
    expect(kpis.hasIncompleteBackfilledHistory).toBe(true);
    expect(kpis.interviewRate.numerator).toBe(2);
    expect(kpis.interviewRate.rate).toBe(100);
    expect(kpis.interviewRate.numeratorJobIds).toEqual(['multi-live', 'multi-legacy']);
    expect(kpis.offerRate.numerator).toBe(1);
    expect(kpis.offerRate.rate).toBe(50);
    expect(kpis.offerRate.numeratorJobIds).toEqual(['multi-live']);
  });

  test('applies legacy Interview Round evidence strictly within window, rejects future or scheduled appointments, and never infers offers', () => {
    const period = { from: '2026-07-01', to: '2026-07-31' };
    const today = new Date(2026, 6, 20, 12, 0);
    const jobs = [
      makeJob({
        id: 'legacy-completed',
        status: ApplicationStatus.OFFER,
        interviewRounds: [
          makeRound({ id: 'r-completed', jobId: 'legacy-completed', interviewDate: '2026-07-10', status: 'completed' }),
        ],
      }),
      makeJob({
        id: 'legacy-awaiting',
        status: ApplicationStatus.INTERVIEW,
        interviewRounds: [
          makeRound({ id: 'r-awaiting', jobId: 'legacy-awaiting', interviewDate: '2026-07-20', status: 'awaiting_feedback' }),
        ],
      }),
      makeJob({
        id: 'legacy-future-and-scheduled',
        status: ApplicationStatus.INTERVIEW,
        interviewRounds: [
          makeRound({ id: 'r-past-scheduled', jobId: 'legacy-future-and-scheduled', interviewDate: '2026-07-12', status: 'scheduled' }),
          makeRound({ id: 'r-future-scheduled', jobId: 'legacy-future-and-scheduled', interviewDate: '2026-07-25', status: 'scheduled' }),
          makeRound({ id: 'r-future-completed', jobId: 'legacy-future-and-scheduled', interviewDate: '2026-07-21', status: 'completed' }),
          makeRound({ id: 'r-before-applied', jobId: 'legacy-future-and-scheduled', interviewDate: '2026-07-04', status: 'completed' }),
        ],
      }),
      makeJob({
        id: 'legacy-missing-outcomes',
        status: ApplicationStatus.OFFER,
        interviewRounds: [],
      }),
      makeJob({
        id: 'live-round-only',
        status: ApplicationStatus.APPLIED,
        interviewRounds: [
          makeRound({ id: 'r-live-completed', jobId: 'live-round-only', interviewDate: '2026-07-15', status: 'completed' }),
        ],
      }),
    ];

    const events: ApplicationEvent[] = [
      makeEvent({ id: 'e1', jobId: 'legacy-completed', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-05', backfilled: true }),
      makeEvent({ id: 'e2', jobId: 'legacy-awaiting', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-06', backfilled: true }),
      makeEvent({ id: 'e3', jobId: 'legacy-future-and-scheduled', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-05', backfilled: true }),
      makeEvent({ id: 'e4', jobId: 'legacy-missing-outcomes', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-02', backfilled: true }),
      // Pre-migration RESEARCH creation followed by a live APPLIED event is NOT a legacy applied cohort member.
      makeEvent({ id: 'e5-created', jobId: 'live-round-only', fromStatus: null, toStatus: ApplicationStatus.RESEARCH, occurredOn: '2026-06-01', backfilled: true }),
      makeEvent({ id: 'e5-applied', jobId: 'live-round-only', fromStatus: ApplicationStatus.RESEARCH, toStatus: ApplicationStatus.APPLIED, occurredOn: '2026-07-10', backfilled: false }),
    ];

    const kpis = computeCohortConversionRates(events, jobs, period, today);

    expectValidConversionRate(kpis.interviewRate);
    expectValidConversionRate(kpis.offerRate);
    expect(kpis.cohortSize).toBe(5);
    expect(kpis.hasIncompleteBackfilledHistory).toBe(true);
    expect(kpis.interviewRate.numerator).toBe(2);
    expect(kpis.interviewRate.denominator).toBe(5);
    expect(kpis.interviewRate.rate).toBe(40);
    expect(kpis.interviewRate.numeratorJobIds).toEqual(['legacy-awaiting', 'legacy-completed']);
    expect(kpis.interviewRate.hasIncompleteBackfilledHistory).toBe(true);
    // Offers are never inferred from current status (even for legacy-completed & legacy-missing-outcomes in OFFER).
    expect(kpis.offerRate.numerator).toBe(0);
    expect(kpis.offerRate.denominator).toBe(5);
    expect(kpis.offerRate.rate).toBe(0);
    expect(kpis.offerRate.numeratorJobIds).toEqual([]);
    expect(kpis.offerRate.hasIncompleteBackfilledHistory).toBe(true);

    // Live-only cohort does not flag incomplete backfilled history or accept rounds without INTERVIEW events.
    const liveOnlyKpis = computeCohortConversionRates(
      events.filter(event => event.jobId === 'live-round-only'),
      jobs.filter(job => job.id === 'live-round-only'),
      period,
      today
    );
    expectValidConversionRate(liveOnlyKpis.interviewRate);
    expect(liveOnlyKpis.hasIncompleteBackfilledHistory).toBe(false);
    expect(liveOnlyKpis.interviewRate.numerator).toBe(0);
    expect(liveOnlyKpis.interviewRate.rate).toBe(0);
  });

  test('returns undefined rates for empty cohorts and invalid ranges, distinct from 0% when submissions have no outcomes', () => {
    const today = new Date(2026, 6, 31, 12, 0);
    const job = makeJob({ id: 'job-1', status: ApplicationStatus.APPLIED });
    const appliedEvent = makeEvent({
      id: 'applied-1',
      jobId: 'job-1',
      fromStatus: ApplicationStatus.TO_APPLY,
      toStatus: ApplicationStatus.APPLIED,
      occurredOn: '2026-07-15',
    });

    const emptyCohort = computeCohortConversionRates([], [job], { from: '2026-07-01', to: '2026-07-31' }, today);
    expectValidConversionRate(emptyCohort.interviewRate);
    expectValidConversionRate(emptyCohort.offerRate);
    expect(emptyCohort.cohortSize).toBe(0);
    expect(emptyCohort.hasIncompleteBackfilledHistory).toBe(false);
    expect(emptyCohort.interviewRate.rate).toBeUndefined();
    expect(emptyCohort.offerRate.rate).toBeUndefined();

    const emptyRange = computeCohortConversionRates([appliedEvent], [job], { from: '', to: '' }, today);
    expectValidConversionRate(emptyRange.interviewRate);
    expect(emptyRange.cohortSize).toBe(0);
    expect(emptyRange.interviewRate.rate).toBeUndefined();
    expect(emptyRange.offerRate.rate).toBeUndefined();

    const reversedRange = computeCohortConversionRates([appliedEvent], [job], { from: '2026-07-31', to: '2026-07-01' }, today);
    expectValidConversionRate(reversedRange.interviewRate);
    expect(reversedRange.cohortSize).toBe(0);
    expect(reversedRange.interviewRate.rate).toBeUndefined();

    const impossibleDateRange = computeCohortConversionRates([appliedEvent], [job], { from: '2026-02-30', to: '2026-07-31' }, today);
    expectValidConversionRate(impossibleDateRange.interviewRate);
    expect(impossibleDateRange.cohortSize).toBe(0);
    expect(impossibleDateRange.interviewRate.rate).toBeUndefined();

    const noOutcomesYet = computeCohortConversionRates([appliedEvent], [job], { from: '2026-07-01', to: '2026-07-31' }, today);
    expectValidConversionRate(noOutcomesYet.interviewRate);
    expectValidConversionRate(noOutcomesYet.offerRate);
    expect(noOutcomesYet.cohortSize).toBe(1);
    expect(noOutcomesYet.interviewRate.rate).toBe(0);
    expect(noOutcomesYet.offerRate.rate).toBe(0);
  });
});
