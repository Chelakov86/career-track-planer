import { InterviewRound, JobApplication, Language } from '../types';
import { formatLocalDate, formatLocalizedDateOnly } from './date';

export type BoardViewMode = 'board' | 'table';

export const TABLE_PAGE_SIZE = 25;
export const MISSING_VALUE_PLACEHOLDER = '—';

const BOARD_VIEW_STORAGE_PREFIX = 'careertrack.boardView.';

export const getBoardViewStorageKey = (userId?: string | null): string | null => {
  const trimmed = userId?.trim();
  return trimmed ? `${BOARD_VIEW_STORAGE_PREFIX}${trimmed}` : null;
};

export const readBoardViewMode = (
  userId?: string | null,
  storage?: Pick<Storage, 'getItem'> | null
): BoardViewMode => {
  const key = getBoardViewStorageKey(userId);
  if (!key) return 'board';

  try {
    const store = storage === undefined ? window.localStorage : storage;
    const saved = store?.getItem(key);
    return saved === 'table' ? 'table' : 'board';
  } catch {
    return 'board';
  }
};

export const writeBoardViewMode = (
  userId: string | null | undefined,
  mode: BoardViewMode,
  storage?: Pick<Storage, 'setItem'> | null
): void => {
  const key = getBoardViewStorageKey(userId);
  if (!key) return;

  try {
    const store = storage === undefined ? window.localStorage : storage;
    store?.setItem(key, mode);
  } catch {
    // Keep view switching usable when browser storage is unavailable.
  }
};

export const getNextScheduledInterviewRound = (
  job: JobApplication,
  currentTime: Date = new Date()
): InterviewRound | undefined => {
  const today = formatLocalDate(currentTime);
  const now = currentTime.toTimeString().slice(0, 5);

  return job.interviewRounds
    ?.filter((round) => round.status === 'scheduled' && (
      round.interviewDate > today ||
      (round.interviewDate === today && (!round.startTime || round.startTime.slice(0, 5) >= now))
    ))
    .sort((a, b) => (
      a.interviewDate.localeCompare(b.interviewDate)
      || (a.startTime || '').localeCompare(b.startTime || '')
      || a.id.localeCompare(b.id)
    ))[0];
};

export const formatNextScheduledInterview = (
  round: InterviewRound | undefined,
  language: Language
): string | null => {
  if (!round) return null;
  const formattedDate = formatLocalizedDateOnly(round.interviewDate, language) || round.interviewDate;
  const formattedTime = round.startTime?.slice(0, 5);
  return formattedTime ? `${formattedDate} ${formattedTime}` : formattedDate;
};

export const formatLastUpdatedDate = (
  job: JobApplication,
  language: Language
): string => {
  if (job.updatedAt) {
    const parsed = new Date(job.updatedAt);
    if (!Number.isNaN(parsed.getTime())) {
      const formatted = formatLocalizedDateOnly(formatLocalDate(parsed), language);
      if (formatted) return formatted;
    }
  }

  return formatLocalizedDateOnly(job.lastUpdated, language) || job.lastUpdated || MISSING_VALUE_PLACEHOLDER;
};

export interface PaginatedResult<T> {
  page: number;
  totalPages: number;
  pageItems: T[];
  startIndex: number;
  endIndex: number;
  totalItems: number;
}

export function paginateItems<T>(
  items: T[],
  requestedPage: number,
  pageSize: number = TABLE_PAGE_SIZE
): PaginatedResult<T> {
  const safePageSize = Math.max(1, pageSize);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const normalizedRequested = Number.isFinite(requestedPage) ? Math.floor(requestedPage) : 1;
  const page = Math.min(Math.max(1, normalizedRequested), totalPages);
  const offset = (page - 1) * safePageSize;
  const pageItems = items.slice(offset, offset + safePageSize);
  const startIndex = totalItems === 0 ? 0 : offset + 1;
  const endIndex = offset + pageItems.length;

  return {
    page,
    totalPages,
    pageItems,
    startIndex,
    endIndex,
    totalItems,
  };
}
