import { InterviewRound, JobApplication, ScheduleBlock } from '../types';

export const SCHEDULE_PROGRESS_STORAGE_PREFIX = 'careertrack.schedule.progress.';

export const getScheduleProgressStorageKey = (userId: string): string =>
  `${SCHEDULE_PROGRESS_STORAGE_PREFIX}${userId}`;

const TIME_PATTERN = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/;

export const parseTimeToMinutes = (value?: string | null): number | null => {
  if (!value) return null;
  const match = TIME_PATTERN.exec(value);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] !== undefined ? Number(match[3]) : 0;

  if (
    !Number.isInteger(hours) ||
    !Number.isInteger(minutes) ||
    !Number.isInteger(seconds) ||
    hours < 0 ||
    hours > 23 ||
    minutes < 0 ||
    minutes > 59 ||
    seconds < 0 ||
    seconds > 59
  ) {
    return null;
  }

  return hours * 60 + minutes;
};

export const formatTimeHHMM = (value?: string | null): string | null => {
  const totalMinutes = parseTimeToMinutes(value);
  if (totalMinutes === null) return null;

  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`;
};

export const formatInterviewTimeRange = (
  startTime?: string | null,
  endTime?: string | null
): string | null => {
  const formattedStart = formatTimeHHMM(startTime);
  if (!formattedStart) return null;

  const formattedEnd = formatTimeHHMM(endTime);
  if (!formattedEnd) return formattedStart;

  return `${formattedStart} – ${formattedEnd}`;
};

/**
 * A routine block is active from its start time (inclusive) to its end time (exclusive)
 * in the user's local timezone.
 */
export const isBlockActiveAt = (
  block: Pick<ScheduleBlock, 'startTime' | 'endTime'>,
  now: Date
): boolean => {
  const startMinutes = parseTimeToMinutes(block.startTime);
  const endMinutes = parseTimeToMinutes(block.endTime);
  if (startMinutes === null || endMinutes === null || endMinutes <= startMinutes) {
    return false;
  }

  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  return currentMinutes >= startMinutes && currentMinutes < endMinutes;
};

export const getActiveBlockId = (schedule: ScheduleBlock[], now: Date): string | null => {
  const active = schedule.find(block => isBlockActiveAt(block, now));
  return active ? active.id : null;
};

export const getMillisecondsUntilNextLocalMinute = (now: Date = new Date()): number => {
  const msIntoMinute = now.getSeconds() * 1000 + now.getMilliseconds();
  return 60_000 - msIntoMinute;
};

export const getSafeMeetingUrl = (raw?: string | null): string | null => {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
};

export interface ScheduledInterviewItem {
  job: JobApplication;
  round: InterviewRound;
  startMinutes: number | null;
  endMinutes: number | null;
  formattedTime: string | null;
  safeMeetingUrl: string | null;
}

export interface TodayScheduledInterviews {
  timed: ScheduledInterviewItem[];
  untimed: ScheduledInterviewItem[];
}

export const getTodayScheduledInterviews = (
  jobs: JobApplication[],
  localDate: string
): TodayScheduledInterviews => {
  const timed: ScheduledInterviewItem[] = [];
  const untimed: ScheduledInterviewItem[] = [];

  for (const job of jobs) {
    for (const round of job.interviewRounds ?? []) {
      if (round.status !== 'scheduled' || round.interviewDate !== localDate) {
        continue;
      }

      const startMinutes = parseTimeToMinutes(round.startTime);
      const endMinutes = parseTimeToMinutes(round.endTime);
      const item: ScheduledInterviewItem = {
        job,
        round,
        startMinutes,
        endMinutes,
        formattedTime: formatInterviewTimeRange(round.startTime, round.endTime),
        safeMeetingUrl: getSafeMeetingUrl(round.meetingLink),
      };

      if (startMinutes !== null) {
        timed.push(item);
      } else {
        untimed.push(item);
      }
    }
  }

  timed.sort((a, b) =>
    (a.startMinutes! - b.startMinutes!) ||
    ((a.endMinutes ?? a.startMinutes!) - (b.endMinutes ?? b.startMinutes!)) ||
    a.job.company.localeCompare(b.job.company) ||
    a.job.position.localeCompare(b.job.position) ||
    a.round.id.localeCompare(b.round.id)
  );

  untimed.sort((a, b) =>
    a.job.company.localeCompare(b.job.company) ||
    a.job.position.localeCompare(b.job.position) ||
    (a.round.roundName || '').localeCompare(b.round.roundName || '') ||
    a.round.id.localeCompare(b.round.id)
  );

  return { timed, untimed };
};

export const doesInterviewOverlapBlock = (
  interview: Pick<ScheduledInterviewItem, 'startMinutes' | 'endMinutes'>,
  block: Pick<ScheduleBlock, 'startTime' | 'endTime'>
): boolean => {
  if (interview.startMinutes === null) return false;

  const blockStart = parseTimeToMinutes(block.startTime);
  const blockEnd = parseTimeToMinutes(block.endTime);
  if (blockStart === null || blockEnd === null || blockEnd <= blockStart) {
    return false;
  }

  if (interview.endMinutes !== null && interview.endMinutes > interview.startMinutes) {
    return interview.startMinutes < blockEnd && blockStart < interview.endMinutes;
  }

  return interview.startMinutes >= blockStart && interview.startMinutes < blockEnd;
};

export const getOverlappingInterviewsForBlock = (
  timedInterviews: ScheduledInterviewItem[],
  block: ScheduleBlock
): ScheduledInterviewItem[] =>
  timedInterviews.filter(interview => doesInterviewOverlapBlock(interview, block));

export const getOverlappingBlocksForInterview = (
  interview: ScheduledInterviewItem,
  schedule: ScheduleBlock[]
): ScheduleBlock[] =>
  schedule.filter(block => doesInterviewOverlapBlock(interview, block));

const getBrowserLocalStorage = (): Storage | null => {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
};

export const readScheduleProgress = (
  userId: string | null | undefined,
  localDate: string,
  validBlockIds: ReadonlySet<string>,
  storage?: Pick<Storage, 'getItem'> | null
): Set<string> => {
  if (!userId) return new Set();

  try {
    const target = storage === undefined ? getBrowserLocalStorage() : storage;
    if (!target) return new Set();

    const raw = target.getItem(getScheduleProgressStorageKey(userId));
    if (!raw) return new Set();

    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return new Set();
    }

    const record = parsed as { date?: unknown; completedBlockIds?: unknown };
    if (record.date !== localDate || !Array.isArray(record.completedBlockIds)) {
      return new Set();
    }

    const completed = new Set<string>();
    for (const id of record.completedBlockIds) {
      if (typeof id === 'string' && validBlockIds.has(id)) {
        completed.add(id);
      }
    }
    return completed;
  } catch {
    return new Set();
  }
};

export const writeScheduleProgress = (
  userId: string | null | undefined,
  localDate: string,
  completedBlockIds: ReadonlySet<string>,
  validBlockIds: ReadonlySet<string>,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
): boolean => {
  if (!userId) return false;

  const filtered = Array.from(completedBlockIds)
    .filter(id => validBlockIds.has(id))
    .sort();

  try {
    const target = storage === undefined ? getBrowserLocalStorage() : storage;
    if (!target) return false;

    const key = getScheduleProgressStorageKey(userId);
    if (filtered.length === 0) {
      target.removeItem(key);
      return true;
    }

    target.setItem(
      key,
      JSON.stringify({
        date: localDate,
        completedBlockIds: filtered,
      })
    );
    return true;
  } catch {
    return false;
  }
};
