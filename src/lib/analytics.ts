import {
  ApplicationEvent,
  ApplicationStatus,
  Grain,
  InterviewRound,
  JobApplication,
  Language,
  PeriodPreset,
} from '../types';
import { formatLocalDate } from './date';

export interface PeriodRange {
  from: string;
  to: string;
}

export interface ActivityBucket {
  bucket: string;
  added: number;
  applied: number;
  rejected: number;
  interviews: number;
}

export interface RejectionDepth {
  zero: number;
  one: number;
  two: number;
  threePlus: number;
}

export interface JobActivity {
  job: JobApplication;
  added: number;
  applied: number;
  rejected: number;
  interviews: number;
  lastActivity: string;
}

export interface SnapshotKpi {
  count: number;
  jobIds: string[];
}

export interface PipelineSnapshotKpis {
  activePipeline: SnapshotKpi;
  activeInterviews: SnapshotKpi;
}

export interface CohortConversionRate {
  numerator: number;
  denominator: number;
  rate: number | undefined;
  numeratorJobIds: string[];
  cohortJobIds: string[];
  hasIncompleteBackfilledHistory: boolean;
}

export interface CohortConversionKpis {
  cohortSize: number;
  cohortJobIds: string[];
  hasIncompleteBackfilledHistory: boolean;
  interviewRate: CohortConversionRate;
  offerRate: CohortConversionRate;
}

const ACTIVE_PIPELINE_STATUSES = new Set<ApplicationStatus>([
  ApplicationStatus.TO_APPLY,
  ApplicationStatus.APPLIED,
  ApplicationStatus.INTERVIEW,
  ApplicationStatus.OFFER,
]);

const LEGACY_INTERVIEW_ROUND_EVIDENCE_STATUSES = new Set<InterviewRound['status']>([
  'completed',
  'awaiting_feedback',
]);

const parseLocalDate = (dateString: string): Date | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateString);
  if (!match) return null;

  const [, yearString, monthString, dayString] = match;
  const year = Number(yearString);
  const month = Number(monthString);
  const day = Number(dayString);
  const date = new Date(2000, 0, 1);
  date.setFullYear(year, month - 1, day);
  date.setHours(0, 0, 0, 0);

  if (
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day
  ) {
    return null;
  }

  return date;
};

const startOfIsoWeek = (date: Date): Date => {
  const start = new Date(date.getTime());
  start.setHours(0, 0, 0, 0);
  const dayOfWeek = start.getDay();
  const daysSinceMonday = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  start.setDate(start.getDate() - daysSinceMonday);
  return start;
};

const startOfMonth = (date: Date): Date => {
  const start = new Date(date.getTime());
  start.setDate(1);
  start.setHours(0, 0, 0, 0);
  return start;
};

const startOfToday = (today: Date): Date => {
  if (Number.isNaN(today.getTime())) {
    const fallback = new Date();
    fallback.setHours(0, 0, 0, 0);
    return fallback;
  }

  const result = new Date(today.getTime());
  result.setHours(0, 0, 0, 0);
  return result;
};

const isValidDateString = (dateString: string): boolean => parseLocalDate(dateString) !== null;

const formatDate = (date: Date): string => formatLocalDate(date);

const isInPeriod = (dateString: string, period: PeriodRange): boolean => {
  return (
    isValidDateString(dateString) &&
    isValidDateString(period.from) &&
    isValidDateString(period.to) &&
    period.from <= period.to &&
    dateString >= period.from &&
    dateString <= period.to
  );
};

const getEarliestDate = (dates: string[]): string | null => {
  const validDates = dates.filter(isValidDateString).sort();
  return validDates[0] || null;
};

/**
 * Resolve the inclusive local-date range used by an analytics view.
 * The optional earliest date is supplied by the caller for the All Time preset.
 */
export const resolvePeriod = (
  preset: PeriodPreset,
  custom: PeriodRange | null,
  today: Date,
  earliestDate?: string | null
): PeriodRange => {
  const todayDate = startOfToday(today);
  const todayString = formatDate(todayDate);

  switch (preset) {
    case 'this_week':
      return { from: formatDate(startOfIsoWeek(todayDate)), to: todayString };
    case 'last_4_weeks': {
      const from = startOfIsoWeek(todayDate);
      from.setDate(from.getDate() - 21);
      return { from: formatDate(from), to: todayString };
    }
    case 'last_8_weeks': {
      const from = startOfIsoWeek(todayDate);
      from.setDate(from.getDate() - 49);
      return { from: formatDate(from), to: todayString };
    }
    case 'last_3_months': {
      const from = startOfMonth(todayDate);
      from.setMonth(from.getMonth() - 2);
      return { from: formatDate(from), to: todayString };
    }
    case 'this_year':
      return { from: `${todayDate.getFullYear()}-01-01`, to: todayString };
    case 'all_time': {
      const earliest = earliestDate && isValidDateString(earliestDate)
        ? earliestDate
        : todayString;
      return { from: earliest <= todayString ? earliest : todayString, to: todayString };
    }
    case 'custom':
      if (
        custom &&
        isValidDateString(custom.from) &&
        isValidDateString(custom.to) &&
        custom.from <= custom.to
      ) {
        return { from: custom.from, to: custom.to };
      }
      return { from: todayString, to: todayString };
  }
};

export const bucketKey = (dateString: string, grain: Grain): string => {
  const date = parseLocalDate(dateString);
  if (!date) return '';

  if (grain === 'day') return formatDate(date);
  if (grain === 'month') {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
  }

  return formatDate(startOfIsoWeek(date));
};

export const bucketLabel = (key: string, grain: Grain, language: Language): string => {
  const date = grain === 'month'
    ? parseLocalDate(`${key}-01`)
    : parseLocalDate(key);

  if (!date) return key;

  return date.toLocaleDateString(language === 'de' ? 'de-DE' : 'en-US', grain === 'month'
    ? { month: 'short', year: 'numeric' }
    : { month: 'short', day: 'numeric' });
};

export const listBuckets = (period: PeriodRange, grain: Grain): string[] => {
  const from = parseLocalDate(period.from);
  const to = parseLocalDate(period.to);
  if (!from || !to || period.from > period.to) return [];

  const cursor = grain === 'week'
    ? startOfIsoWeek(from)
    : grain === 'month'
      ? startOfMonth(from)
      : from;
  const lastBucket = grain === 'week'
    ? startOfIsoWeek(to)
    : grain === 'month'
      ? startOfMonth(to)
      : to;
  const buckets: string[] = [];

  while (cursor <= lastBucket) {
    buckets.push(bucketKey(formatDate(cursor), grain));
    if (grain === 'week') {
      cursor.setDate(cursor.getDate() + 7);
    } else if (grain === 'month') {
      cursor.setMonth(cursor.getMonth() + 1);
    } else {
      cursor.setDate(cursor.getDate() + 1);
    }
  }

  return buckets;
};

const emptyActivityBucket = (bucket: string): ActivityBucket => ({
  bucket,
  added: 0,
  applied: 0,
  rejected: 0,
  interviews: 0,
});

const countInterviewRounds = (rounds: InterviewRound[] | undefined, period: PeriodRange, series: Map<string, ActivityBucket>, grain: Grain) => {
  rounds?.forEach(round => {
    if (!isInPeriod(round.interviewDate, period)) return;
    const bucket = series.get(bucketKey(round.interviewDate, grain));
    if (bucket) bucket.interviews += 1;
  });
};

export const buildActivitySeries = (
  events: ApplicationEvent[],
  jobs: JobApplication[],
  period: PeriodRange,
  grain: Grain
): ActivityBucket[] => {
  const series = new Map(listBuckets(period, grain).map(bucket => [bucket, emptyActivityBucket(bucket)]));

  events.forEach(event => {
    if (!isInPeriod(event.occurredOn, period)) return;
    const bucket = series.get(bucketKey(event.occurredOn, grain));
    if (!bucket) return;

    if (event.fromStatus === null) bucket.added += 1;
    if (event.toStatus === ApplicationStatus.APPLIED) bucket.applied += 1;
    if (event.toStatus === ApplicationStatus.REJECTED) bucket.rejected += 1;
  });

  jobs.forEach(job => countInterviewRounds(job.interviewRounds, period, series, grain));

  return [...series.values()];
};

export type RejectionDepthBucketKey = 'zero' | 'one' | 'two' | 'threePlus';

export const classifyRejectionDepth = (
  job: JobApplication | undefined,
  rejectionDate: string
): { bucket: RejectionDepthBucketKey; roundsReached: number } => {
  const roundsReached = job?.interviewRounds?.filter(round => {
    return isValidDateString(round.interviewDate) && round.interviewDate <= rejectionDate;
  }).length || 0;

  let bucket: RejectionDepthBucketKey = 'zero';
  if (roundsReached === 1) bucket = 'one';
  else if (roundsReached === 2) bucket = 'two';
  else if (roundsReached >= 3) bucket = 'threePlus';

  return { bucket, roundsReached };
};

export const computeRejectionDepth = (
  events: ApplicationEvent[],
  jobs: JobApplication[],
  period: PeriodRange
): RejectionDepth => {
  const jobsById = new Map(jobs.map(job => [job.id, job]));
  const depth: RejectionDepth = { zero: 0, one: 0, two: 0, threePlus: 0 };

  events.forEach(event => {
    if (event.toStatus !== ApplicationStatus.REJECTED || !isInPeriod(event.occurredOn, period)) return;

    const job = jobsById.get(event.jobId);
    const { bucket } = classifyRejectionDepth(job, event.occurredOn);
    depth[bucket] += 1;
  });

  return depth;
};

export interface RejectionDepthJob {
  job: JobApplication;
  rejectionDate: string;
  roundsReached: number;
}

export const listRejectionDepthJobs = (
  events: ApplicationEvent[],
  jobs: JobApplication[],
  period: PeriodRange,
  bucket: RejectionDepthBucketKey
): RejectionDepthJob[] => {
  const jobsById = new Map(jobs.map(job => [job.id, job]));
  const results: RejectionDepthJob[] = [];

  events.forEach(event => {
    if (event.toStatus !== ApplicationStatus.REJECTED || !isInPeriod(event.occurredOn, period)) return;

    const job = jobsById.get(event.jobId);
    if (!job) return;

    const { bucket: itemBucket, roundsReached } = classifyRejectionDepth(job, event.occurredOn);

    if (itemBucket === bucket) {
      results.push({ job, rejectionDate: event.occurredOn, roundsReached });
    }
  });

  return results.sort((a, b) => b.rejectionDate.localeCompare(a.rejectionDate));
};

export const findEarliestDataDate = (
  events: ApplicationEvent[],
  jobs: JobApplication[]
): string | null => {
  const eventDates = events.map(event => event.occurredOn);
  const roundDates = jobs.flatMap(job => job.interviewRounds?.map(round => round.interviewDate) || []);
  return getEarliestDate([...eventDates, ...roundDates]);
};

export const listJobActivities = (
  events: ApplicationEvent[],
  jobs: JobApplication[],
  period: PeriodRange
): JobActivity[] => {
  const jobsById = new Map(jobs.map(job => [job.id, job]));
  const activities = new Map<string, JobActivity>();

  const ensure = (jobId: string): JobActivity | null => {
    const job = jobsById.get(jobId);
    if (!job) return null;

    let entry = activities.get(jobId);
    if (!entry) {
      entry = {
        job,
        added: 0,
        applied: 0,
        rejected: 0,
        interviews: 0,
        lastActivity: '',
      };
      activities.set(jobId, entry);
    }
    return entry;
  };

  const trackLastActivity = (entry: JobActivity, date: string) => {
    if (date > entry.lastActivity) entry.lastActivity = date;
  };

  events.forEach(event => {
    if (!isInPeriod(event.occurredOn, period)) return;

    const entry = ensure(event.jobId);
    if (!entry) return;

    if (event.fromStatus === null) entry.added += 1;
    if (event.toStatus === ApplicationStatus.APPLIED) entry.applied += 1;
    if (event.toStatus === ApplicationStatus.REJECTED) entry.rejected += 1;
    trackLastActivity(entry, event.occurredOn);
  });

  jobs.forEach(job => {
    job.interviewRounds?.forEach(round => {
      if (!isInPeriod(round.interviewDate, period)) return;

      const entry = ensure(job.id);
      if (!entry) return;

      entry.interviews += 1;
      trackLastActivity(entry, round.interviewDate);
    });
  });

  return [...activities.values()]
    .filter(activity =>
      activity.added > 0 ||
      activity.applied > 0 ||
      activity.rejected > 0 ||
      activity.interviews > 0
    )
    .sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
};

/**
 * Current pipeline snapshot counts over Job Application status.
 * Independent of Selected Period and Grain.
 */
export const computePipelineSnapshotKpis = (
  jobs: JobApplication[]
): PipelineSnapshotKpis => {
  const seen = new Set<string>();
  const activePipelineJobIds: string[] = [];
  const activeInterviewJobIds: string[] = [];

  jobs.forEach(job => {
    if (seen.has(job.id)) return;
    seen.add(job.id);

    if (ACTIVE_PIPELINE_STATUSES.has(job.status)) {
      activePipelineJobIds.push(job.id);
    }
    if (job.status === ApplicationStatus.INTERVIEW) {
      activeInterviewJobIds.push(job.id);
    }
  });

  return {
    activePipeline: {
      count: activePipelineJobIds.length,
      jobIds: activePipelineJobIds,
    },
    activeInterviews: {
      count: activeInterviewJobIds.length,
      jobIds: activeInterviewJobIds,
    },
  };
};

/**
 * Cohort conversion KPIs for Job Applications with an APPLIED Application Event
 * in the inclusive Selected Period (including creation directly in APPLIED).
 * Outcomes are evaluated from each job's first qualifying application date in
 * that period through local today, including outcomes after the period ends.
 */
export const computeCohortConversionRates = (
  events: ApplicationEvent[],
  jobs: JobApplication[],
  period: PeriodRange,
  today: Date = new Date()
): CohortConversionKpis => {
  const todayString = formatDate(startOfToday(today));
  const jobsById = new Map<string, JobApplication>();
  jobs.forEach(job => {
    if (!jobsById.has(job.id)) jobsById.set(job.id, job);
  });

  const cohort = new Map<string, { firstAppliedOn: string; hasBackfilledApplied: boolean }>();

  events.forEach(event => {
    if (event.toStatus !== ApplicationStatus.APPLIED) return;
    if (!isInPeriod(event.occurredOn, period)) return;
    if (!jobsById.has(event.jobId)) return;

    const existing = cohort.get(event.jobId);
    if (!existing) {
      cohort.set(event.jobId, {
        firstAppliedOn: event.occurredOn,
        hasBackfilledApplied: event.backfilled,
      });
      return;
    }

    if (event.occurredOn < existing.firstAppliedOn) {
      existing.firstAppliedOn = event.occurredOn;
    }
    if (event.backfilled) {
      existing.hasBackfilledApplied = true;
    }
  });

  const isInOutcomeWindow = (dateString: string, firstAppliedOn: string): boolean => (
    isValidDateString(dateString) &&
    dateString >= firstAppliedOn &&
    dateString <= todayString
  );

  const interviewedJobIds = new Set<string>();
  const offeredJobIds = new Set<string>();

  events.forEach(event => {
    const member = cohort.get(event.jobId);
    if (!member) return;
    if (!isInOutcomeWindow(event.occurredOn, member.firstAppliedOn)) return;

    if (event.toStatus === ApplicationStatus.INTERVIEW) {
      interviewedJobIds.add(event.jobId);
    } else if (event.toStatus === ApplicationStatus.OFFER) {
      offeredJobIds.add(event.jobId);
    }
  });

  cohort.forEach((member, jobId) => {
    if (!member.hasBackfilledApplied || interviewedJobIds.has(jobId)) return;

    const job = jobsById.get(jobId);
    const hasLegacyRoundEvidence = job?.interviewRounds?.some(round =>
      LEGACY_INTERVIEW_ROUND_EVIDENCE_STATUSES.has(round.status) &&
      isInOutcomeWindow(round.interviewDate, member.firstAppliedOn)
    );

    if (hasLegacyRoundEvidence) {
      interviewedJobIds.add(jobId);
    }
  });

  const cohortEntries = [...cohort.entries()].sort(([idA, a], [idB, b]) =>
    b.firstAppliedOn.localeCompare(a.firstAppliedOn) || idA.localeCompare(idB)
  );
  const cohortJobIds = cohortEntries.map(([jobId]) => jobId);
  const denominator = cohortJobIds.length;
  const hasIncompleteBackfilledHistory = cohortEntries.some(([, member]) => member.hasBackfilledApplied);

  const buildMetric = (matchedIds: Set<string>): CohortConversionRate => {
    const numeratorJobIds = cohortJobIds.filter(jobId => matchedIds.has(jobId));
    const numerator = numeratorJobIds.length;
    return {
      numerator,
      denominator,
      rate: denominator > 0 ? (numerator / denominator) * 100 : undefined,
      numeratorJobIds,
      cohortJobIds: [...cohortJobIds],
      hasIncompleteBackfilledHistory,
    };
  };

  return {
    cohortSize: denominator,
    cohortJobIds,
    hasIncompleteBackfilledHistory,
    interviewRate: buildMetric(interviewedJobIds),
    offerRate: buildMetric(offeredJobIds),
  };
};
