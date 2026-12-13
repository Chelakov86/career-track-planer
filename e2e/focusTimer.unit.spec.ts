import { test, expect } from '@playwright/test';
import { getSchedule } from '../src/constants';
import {
  FOCUS_SESSION_DURATION_MS,
  formatFocusRemainingTime,
  getFocusEligibleBlockIds,
  getFocusTimerDelayUntilNextTickMs,
  getFocusTimerProgressPercent,
  getFocusTimerRemainingMs,
  getFocusTimerStorageKey,
  hasActiveFocusProgress,
  pauseFocusTimerSession,
  readFocusTimerSession,
  reconcileFocusTimerSession,
  resumeFocusTimerSession,
  startFocusTimerSession,
  writeFocusTimerSession,
} from '../src/lib/focusTimer';

const createMemoryStorage = (initial: Record<string, string> = {}) => {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => (data.has(key) ? data.get(key)! : null),
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
};

test.describe('focusTimer lib unit tests', () => {
  const validIds = getFocusEligibleBlockIds(getSchedule('en'));

  test('getFocusEligibleBlockIds includes only non-break blocks', () => {
    expect(Array.from(validIds).sort()).toEqual(['1', '2', '4', '5']);
    expect(validIds.has('3')).toBe(false);
  });

  test('formatFocusRemainingTime and delay helpers clamp and align cleanly', () => {
    expect(formatFocusRemainingTime(FOCUS_SESSION_DURATION_MS)).toBe('25:00');
    expect(formatFocusRemainingTime(FOCUS_SESSION_DURATION_MS - 1)).toBe('25:00');
    expect(formatFocusRemainingTime(FOCUS_SESSION_DURATION_MS - 1000)).toBe('24:59');
    expect(formatFocusRemainingTime(500)).toBe('00:01');
    expect(formatFocusRemainingTime(0)).toBe('00:00');
    expect(formatFocusRemainingTime(-5000)).toBe('00:00');
    expect(formatFocusRemainingTime(Number.NaN)).toBe('00:00');

    const startMs = Date.UTC(2026, 11, 12, 9, 0, 0);
    const session = startFocusTimerSession('1', '2026-12-12', startMs, validIds)!;
    expect(getFocusTimerDelayUntilNextTickMs(session, startMs)).toBe(1000);
    expect(getFocusTimerDelayUntilNextTickMs(session, startMs + 350)).toBe(650);
    expect(getFocusTimerDelayUntilNextTickMs(session, startMs + FOCUS_SESSION_DURATION_MS)).toBe(0);
    expect(getFocusTimerDelayUntilNextTickMs(null, startMs)).toBeNull();
  });

  test('start, pause, resume, progress, and expiry transitions work deterministically', () => {
    const t0 = Date.UTC(2026, 11, 12, 9, 0, 0);
    expect(startFocusTimerSession('3', '2026-12-12', t0, validIds)).toBeNull();
    expect(startFocusTimerSession('unknown', '2026-12-12', t0, validIds)).toBeNull();

    const running = startFocusTimerSession('2', '2026-12-12', t0, validIds)!;
    expect(running).toEqual({
      blockId: '2',
      date: '2026-12-12',
      status: 'running',
      endTimeMs: t0 + FOCUS_SESSION_DURATION_MS,
      durationMs: FOCUS_SESSION_DURATION_MS,
    });
    expect(hasActiveFocusProgress(running)).toBe(true);
    expect(getFocusTimerRemainingMs(running, t0)).toBe(FOCUS_SESSION_DURATION_MS);
    expect(getFocusTimerProgressPercent(running, t0)).toBe(0);

    // Pause after 5 minutes
    const t5m = t0 + 5 * 60 * 1000;
    const paused = pauseFocusTimerSession(running, t5m, '2026-12-12', validIds)!;
    expect(paused).toEqual({
      blockId: '2',
      date: '2026-12-12',
      status: 'paused',
      remainingMs: 20 * 60 * 1000,
      durationMs: FOCUS_SESSION_DURATION_MS,
    });
    expect(hasActiveFocusProgress(paused)).toBe(true);
    expect(getFocusTimerProgressPercent(paused, t5m + 10 * 60 * 1000)).toBe(20);
    expect(getFocusTimerDelayUntilNextTickMs(paused, t5m)).toBeNull();

    // Resume 10 minutes later -> new deadline is now + 20m
    const t15m = t0 + 15 * 60 * 1000;
    const resumed = resumeFocusTimerSession(paused, t15m, '2026-12-12', validIds)!;
    const expectedResumedDeadline = t15m + 20 * 60 * 1000;
    expect(resumed).toEqual({
      blockId: '2',
      date: '2026-12-12',
      status: 'running',
      endTimeMs: expectedResumedDeadline,
      durationMs: FOCUS_SESSION_DURATION_MS,
    });

    // Reconcile past deadline clamps to 0 and completes
    const tAfterExpiry = t15m + 25 * 60 * 1000;
    const completed = reconcileFocusTimerSession(resumed, tAfterExpiry, '2026-12-12', validIds)!;
    expect(completed).toEqual({
      blockId: '2',
      date: '2026-12-12',
      status: 'completed',
      completedAtMs: expectedResumedDeadline,
      durationMs: FOCUS_SESSION_DURATION_MS,
    });
    expect(hasActiveFocusProgress(completed)).toBe(false);
    expect(getFocusTimerRemainingMs(completed, tAfterExpiry)).toBe(0);
    expect(getFocusTimerProgressPercent(completed, tAfterExpiry)).toBe(100);

    // Pausing an already-expired running session completes it instead of pausing
    const pausedAfterExpiry = pauseFocusTimerSession(resumed, tAfterExpiry, '2026-12-12', validIds)!;
    expect(pausedAfterExpiry.status).toBe('completed');

    // Day rollover clears active and completed sessions
    expect(reconcileFocusTimerSession(running, t5m, '2026-12-13', validIds)).toBeNull();
    expect(reconcileFocusTimerSession(paused, t5m, '2026-12-13', validIds)).toBeNull();
    expect(reconcileFocusTimerSession(completed, tAfterExpiry, '2026-12-13', validIds)).toBeNull();
  });

  test('storage helpers isolate users, clear stale dates, transition expired sessions, and handle corrupt or throwing storage', () => {
    const storage = createMemoryStorage();
    const t0 = Date.UTC(2026, 11, 12, 10, 0, 0);
    const sessionA = startFocusTimerSession('1', '2026-12-12', t0, validIds)!;

    expect(writeFocusTimerSession('user-a', sessionA, validIds, storage)).toBe(true);
    expect(storage.data.has(getFocusTimerStorageKey('user-a'))).toBe(true);

    // Same user & date restores running session
    expect(readFocusTimerSession('user-a', '2026-12-12', t0 + 60_000, validIds, storage)).toEqual(sessionA);
    // Different user does not see user-a's session
    expect(readFocusTimerSession('user-b', '2026-12-12', t0 + 60_000, validIds, storage)).toBeNull();

    // Reading after deadline on same day transitions to completed and updates storage
    const expiredRead = readFocusTimerSession(
      'user-a',
      '2026-12-12',
      t0 + FOCUS_SESSION_DURATION_MS + 10_000,
      validIds,
      storage
    );
    expect(expiredRead?.status).toBe('completed');
    expect(JSON.parse(storage.data.get(getFocusTimerStorageKey('user-a'))!).status).toBe('completed');

    // Reading on next local date clears stale session from storage
    expect(readFocusTimerSession('user-a', '2026-12-13', t0 + 24 * 60 * 60 * 1000, validIds, storage)).toBeNull();
    expect(storage.data.has(getFocusTimerStorageKey('user-a'))).toBe(false);

    // Corrupt payloads, break block IDs, and unrealistic deadlines are rejected cleanly
    storage.data.set(getFocusTimerStorageKey('u-corrupt'), '{bad-json');
    expect(readFocusTimerSession('u-corrupt', '2026-12-12', t0, validIds, storage)).toBeNull();

    storage.data.set(
      getFocusTimerStorageKey('u-break'),
      JSON.stringify({ blockId: '3', date: '2026-12-12', status: 'running', endTimeMs: t0 + 60_000, durationMs: FOCUS_SESSION_DURATION_MS })
    );
    expect(readFocusTimerSession('u-break', '2026-12-12', t0, validIds, storage)).toBeNull();

    storage.data.set(
      getFocusTimerStorageKey('u-far-future'),
      JSON.stringify({
        blockId: '1',
        date: '2026-12-12',
        status: 'running',
        endTimeMs: t0 + FOCUS_SESSION_DURATION_MS * 10,
        durationMs: FOCUS_SESSION_DURATION_MS,
      })
    );
    expect(readFocusTimerSession('u-far-future', '2026-12-12', t0, validIds, storage)).toBeNull();

    storage.data.set(
      getFocusTimerStorageKey('u-bad-remaining'),
      JSON.stringify({
        blockId: '1',
        date: '2026-12-12',
        status: 'paused',
        remainingMs: FOCUS_SESSION_DURATION_MS + 1000,
        durationMs: FOCUS_SESSION_DURATION_MS,
      })
    );
    expect(readFocusTimerSession('u-bad-remaining', '2026-12-12', t0, validIds, storage)).toBeNull();

    // Clearing removes storage key
    expect(writeFocusTimerSession('user-a', sessionA, validIds, storage)).toBe(true);
    expect(writeFocusTimerSession('user-a', null, validIds, storage)).toBe(true);
    expect(storage.data.has(getFocusTimerStorageKey('user-a'))).toBe(false);

    // Throwing storage is tolerated cleanly
    const throwingStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(readFocusTimerSession('user-a', '2026-12-12', t0, validIds, throwingStorage)).toBeNull();
    expect(writeFocusTimerSession('user-a', sessionA, validIds, throwingStorage)).toBe(false);
    expect(writeFocusTimerSession('user-a', null, validIds, throwingStorage)).toBe(false);
  });
});
