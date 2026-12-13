import { ScheduleBlock } from '../types';

export const FOCUS_SESSION_DURATION_MS = 25 * 60 * 1000;
export const FOCUS_TIMER_STORAGE_PREFIX = 'careertrack.schedule.focusTimer.';

export const getFocusTimerStorageKey = (userId: string): string =>
  `${FOCUS_TIMER_STORAGE_PREFIX}${userId}`;

export const getFocusEligibleBlockIds = (schedule: readonly ScheduleBlock[]): Set<string> =>
  new Set(schedule.filter(block => block.category !== 'Break').map(block => block.id));

export type FocusTimerSession =
  | {
      blockId: string;
      date: string;
      status: 'running';
      endTimeMs: number;
      durationMs: number;
    }
  | {
      blockId: string;
      date: string;
      status: 'paused';
      remainingMs: number;
      durationMs: number;
    }
  | {
      blockId: string;
      date: string;
      status: 'completed';
      completedAtMs: number;
      durationMs: number;
    };

export const hasActiveFocusProgress = (session: FocusTimerSession | null): boolean =>
  Boolean(session && (session.status === 'running' || session.status === 'paused'));

export const startFocusTimerSession = (
  blockId: string,
  localDate: string,
  nowMs: number,
  validFocusBlockIds: ReadonlySet<string>,
  durationMs: number = FOCUS_SESSION_DURATION_MS
): FocusTimerSession | null => {
  if (!validFocusBlockIds.has(blockId) || !Number.isFinite(nowMs) || !Number.isFinite(durationMs) || durationMs <= 0) {
    return null;
  }

  return {
    blockId,
    date: localDate,
    status: 'running',
    endTimeMs: nowMs + durationMs,
    durationMs,
  };
};

export const getFocusTimerRemainingMs = (
  session: FocusTimerSession | null,
  nowMs: number
): number => {
  if (!session || !Number.isFinite(nowMs)) return 0;

  if (session.status === 'completed') return 0;

  if (session.status === 'paused') {
    return Math.max(0, Math.min(session.durationMs, session.remainingMs));
  }

  return Math.max(0, Math.min(session.durationMs, session.endTimeMs - nowMs));
};

export const getFocusTimerProgressPercent = (
  session: FocusTimerSession | null,
  nowMs: number
): number => {
  if (!session || session.durationMs <= 0) return 0;
  const remainingMs = getFocusTimerRemainingMs(session, nowMs);
  const elapsedMs = Math.max(0, session.durationMs - remainingMs);
  return Math.min(100, Math.max(0, Math.round((elapsedMs / session.durationMs) * 100)));
};

export const getFocusTimerDelayUntilNextTickMs = (
  session: FocusTimerSession | null,
  nowMs: number
): number | null => {
  if (!session || session.status !== 'running' || !Number.isFinite(nowMs)) {
    return null;
  }

  const remainingMs = session.endTimeMs - nowMs;
  if (remainingMs <= 0) return 0;

  const remainder = remainingMs % 1000;
  return remainder === 0 ? 1000 : remainder;
};

export const formatFocusRemainingTime = (remainingMs: number): string => {
  const clampedMs = Math.max(0, Number.isFinite(remainingMs) ? remainingMs : 0);
  const totalSeconds = Math.ceil(clampedMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
};

export const reconcileFocusTimerSession = (
  session: FocusTimerSession | null,
  nowMs: number,
  currentLocalDate: string,
  validFocusBlockIds: ReadonlySet<string>
): FocusTimerSession | null => {
  if (!session) return null;
  if (!validFocusBlockIds.has(session.blockId)) return null;
  if (session.date !== currentLocalDate) return null;
  if (!Number.isFinite(nowMs)) return session;

  if (session.status === 'running') {
    const remainingMs = session.endTimeMs - nowMs;
    if (remainingMs <= 0) {
      return {
        blockId: session.blockId,
        date: session.date,
        status: 'completed',
        completedAtMs: session.endTimeMs,
        durationMs: session.durationMs,
      };
    }
    return session;
  }

  if (session.status === 'paused') {
    if (session.remainingMs <= 0) {
      return {
        blockId: session.blockId,
        date: session.date,
        status: 'completed',
        completedAtMs: nowMs,
        durationMs: session.durationMs,
      };
    }
    if (session.remainingMs > session.durationMs) {
      return {
        ...session,
        remainingMs: session.durationMs,
      };
    }
    return session;
  }

  return session;
};

export const pauseFocusTimerSession = (
  session: FocusTimerSession | null,
  nowMs: number,
  currentLocalDate: string,
  validFocusBlockIds: ReadonlySet<string>
): FocusTimerSession | null => {
  const current = reconcileFocusTimerSession(session, nowMs, currentLocalDate, validFocusBlockIds);
  if (!current) return null;
  if (current.status !== 'running') return current;

  const remainingMs = Math.max(0, Math.min(current.durationMs, current.endTimeMs - nowMs));
  if (remainingMs <= 0) {
    return {
      blockId: current.blockId,
      date: current.date,
      status: 'completed',
      completedAtMs: current.endTimeMs,
      durationMs: current.durationMs,
    };
  }

  return {
    blockId: current.blockId,
    date: current.date,
    status: 'paused',
    remainingMs,
    durationMs: current.durationMs,
  };
};

export const resumeFocusTimerSession = (
  session: FocusTimerSession | null,
  nowMs: number,
  currentLocalDate: string,
  validFocusBlockIds: ReadonlySet<string>
): FocusTimerSession | null => {
  const current = reconcileFocusTimerSession(session, nowMs, currentLocalDate, validFocusBlockIds);
  if (!current) return null;
  if (current.status !== 'paused') return current;

  const remainingMs = Math.max(0, Math.min(current.durationMs, current.remainingMs));
  if (remainingMs <= 0) {
    return {
      blockId: current.blockId,
      date: current.date,
      status: 'completed',
      completedAtMs: nowMs,
      durationMs: current.durationMs,
    };
  }

  return {
    blockId: current.blockId,
    date: current.date,
    status: 'running',
    endTimeMs: nowMs + remainingMs,
    durationMs: current.durationMs,
  };
};

const getBrowserLocalStorage = (): Storage | null => {
  try {
    return typeof globalThis !== 'undefined' && 'localStorage' in globalThis
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
};

type FocusTimerStorage = Pick<Storage, 'getItem'> & Partial<Pick<Storage, 'setItem' | 'removeItem'>>;

const parseStoredFocusTimerSession = (
  raw: string,
  validFocusBlockIds: ReadonlySet<string>
): { session: FocusTimerSession | null; isStaleDate?: boolean; parsedDate?: string } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { session: null };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { session: null };
  }

  const record = parsed as Record<string, unknown>;
  const blockId = record.blockId;
  const date = record.date;
  const status = record.status;
  const durationMs = record.durationMs;

  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return { session: null };
  }

  if (typeof blockId !== 'string' || !validFocusBlockIds.has(blockId)) {
    return { session: null, parsedDate: date };
  }

  if (
    typeof durationMs !== 'number' ||
    !Number.isFinite(durationMs) ||
    durationMs <= 0 ||
    durationMs > FOCUS_SESSION_DURATION_MS
  ) {
    return { session: null, parsedDate: date };
  }

  if (status === 'running') {
    const endTimeMs = record.endTimeMs;
    if (typeof endTimeMs !== 'number' || !Number.isFinite(endTimeMs) || endTimeMs <= 0) {
      return { session: null, parsedDate: date };
    }
    return {
      session: {
        blockId,
        date,
        status: 'running',
        endTimeMs,
        durationMs,
      },
      parsedDate: date,
    };
  }

  if (status === 'paused') {
    const remainingMs = record.remainingMs;
    if (
      typeof remainingMs !== 'number' ||
      !Number.isFinite(remainingMs) ||
      remainingMs < 0 ||
      remainingMs > durationMs
    ) {
      return { session: null, parsedDate: date };
    }
    return {
      session: {
        blockId,
        date,
        status: 'paused',
        remainingMs,
        durationMs,
      },
      parsedDate: date,
    };
  }

  if (status === 'completed') {
    const completedAtMs = record.completedAtMs;
    if (typeof completedAtMs !== 'number' || !Number.isFinite(completedAtMs) || completedAtMs <= 0) {
      return { session: null, parsedDate: date };
    }
    return {
      session: {
        blockId,
        date,
        status: 'completed',
        completedAtMs,
        durationMs,
      },
      parsedDate: date,
    };
  }

  return { session: null, parsedDate: date };
};

export const readFocusTimerSession = (
  userId: string | null | undefined,
  localDate: string,
  nowMs: number,
  validFocusBlockIds: ReadonlySet<string>,
  storage?: FocusTimerStorage | null
): FocusTimerSession | null => {
  if (!userId) return null;

  try {
    const target = storage === undefined ? getBrowserLocalStorage() : storage;
    if (!target) return null;

    const key = getFocusTimerStorageKey(userId);
    const raw = target.getItem(key);
    if (!raw) return null;

    const { session, parsedDate } = parseStoredFocusTimerSession(raw, validFocusBlockIds);

    if (parsedDate && parsedDate !== localDate) {
      try {
        target.removeItem?.(key);
      } catch {
        // Ignore cleanup failure in restricted storage
      }
      return null;
    }

    if (!session) return null;

    if (
      session.status === 'running' &&
      Number.isFinite(nowMs) &&
      session.endTimeMs > nowMs + session.durationMs + 5_000
    ) {
      return null;
    }

    const reconciled = reconcileFocusTimerSession(session, nowMs, localDate, validFocusBlockIds);
    if (!reconciled) {
      try {
        target.removeItem?.(key);
      } catch {
        // Ignore cleanup failure in restricted storage
      }
      return null;
    }

    if (reconciled !== session && target.setItem) {
      try {
        target.setItem(key, JSON.stringify(reconciled));
      } catch {
        // Keep reconciled session in memory even when storage write fails
      }
    }

    return reconciled;
  } catch {
    return null;
  }
};

export const writeFocusTimerSession = (
  userId: string | null | undefined,
  session: FocusTimerSession | null,
  validFocusBlockIds: ReadonlySet<string>,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null
): boolean => {
  if (!userId) return false;

  try {
    const target = storage === undefined ? getBrowserLocalStorage() : storage;
    if (!target) return false;

    const key = getFocusTimerStorageKey(userId);
    if (!session || !validFocusBlockIds.has(session.blockId)) {
      target.removeItem(key);
      return true;
    }

    target.setItem(key, JSON.stringify(session));
    return true;
  } catch {
    return false;
  }
};
