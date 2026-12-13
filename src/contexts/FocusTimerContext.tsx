import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { formatLocalDate } from '../lib/date';
import {
  FocusTimerSession,
  pauseFocusTimerSession,
  readFocusTimerSession,
  reconcileFocusTimerSession,
  resumeFocusTimerSession,
  startFocusTimerSession,
  writeFocusTimerSession,
} from '../lib/focusTimer';

export interface FocusTimerContextValue {
  session: FocusTimerSession | null;
  saveFailed: boolean;
  dismissSaveWarning: () => void;
  startSession: (blockId: string, nowMs?: number) => void;
  pauseSession: (nowMs?: number) => void;
  resumeSession: (nowMs?: number) => void;
  resetSession: () => void;
  reconcile: (nowMs?: number) => void;
}

const FocusTimerContext = createContext<FocusTimerContextValue | null>(null);

interface FocusTimerProviderProps {
  userId: string | null;
  validFocusBlockIds: ReadonlySet<string>;
  children: React.ReactNode;
}

export const FocusTimerProvider: React.FC<FocusTimerProviderProps> = ({
  userId,
  validFocusBlockIds,
  children,
}) => {
  const [session, setSession] = useState<FocusTimerSession | null>(() => {
    const now = new Date();
    return readFocusTimerSession(userId, formatLocalDate(now), now.getTime(), validFocusBlockIds);
  });
  const [saveFailed, setSaveFailed] = useState(false);

  const sessionRef = useRef<FocusTimerSession | null>(session);
  sessionRef.current = session;

  const prevUserIdRef = useRef<string | null>(userId);

  // Sync focus timer state when authenticated user or eligible block set changes.
  useEffect(() => {
    if (prevUserIdRef.current !== userId) {
      prevUserIdRef.current = userId;
      const now = new Date();
      const loaded = readFocusTimerSession(userId, formatLocalDate(now), now.getTime(), validFocusBlockIds);
      sessionRef.current = loaded;
      setSession(loaded);
      setSaveFailed(false);
      return;
    }

    if (sessionRef.current && !validFocusBlockIds.has(sessionRef.current.blockId)) {
      sessionRef.current = null;
      setSession(null);
      writeFocusTimerSession(userId, null, validFocusBlockIds);
    }
  }, [userId, validFocusBlockIds]);

  const dismissSaveWarning = useCallback(() => {
    setSaveFailed(false);
  }, []);

  const startSession = useCallback(
    (blockId: string, nowMs: number = Date.now()) => {
      const localDate = formatLocalDate(new Date(nowMs));
      const next = startFocusTimerSession(blockId, localDate, nowMs, validFocusBlockIds);
      if (!next) return;

      sessionRef.current = next;
      setSession(next);
      const saved = writeFocusTimerSession(userId, next, validFocusBlockIds);
      setSaveFailed(!saved);
    },
    [userId, validFocusBlockIds]
  );

  const pauseSession = useCallback(
    (nowMs: number = Date.now()) => {
      const localDate = formatLocalDate(new Date(nowMs));
      const next = pauseFocusTimerSession(sessionRef.current, nowMs, localDate, validFocusBlockIds);
      sessionRef.current = next;
      setSession(next);
      const saved = writeFocusTimerSession(userId, next, validFocusBlockIds);
      setSaveFailed(!saved);
    },
    [userId, validFocusBlockIds]
  );

  const resumeSession = useCallback(
    (nowMs: number = Date.now()) => {
      const localDate = formatLocalDate(new Date(nowMs));
      const next = resumeFocusTimerSession(sessionRef.current, nowMs, localDate, validFocusBlockIds);
      sessionRef.current = next;
      setSession(next);
      const saved = writeFocusTimerSession(userId, next, validFocusBlockIds);
      setSaveFailed(!saved);
    },
    [userId, validFocusBlockIds]
  );

  const resetSession = useCallback(() => {
    sessionRef.current = null;
    setSession(null);
    const saved = writeFocusTimerSession(userId, null, validFocusBlockIds);
    setSaveFailed(!saved);
  }, [userId, validFocusBlockIds]);

  const reconcile = useCallback(
    (nowMs: number = Date.now()) => {
      const current = sessionRef.current;
      if (!current) return;

      const localDate = formatLocalDate(new Date(nowMs));
      const next = reconcileFocusTimerSession(current, nowMs, localDate, validFocusBlockIds);
      if (next !== current) {
        sessionRef.current = next;
        setSession(next);
        writeFocusTimerSession(userId, next, validFocusBlockIds);
      }
    },
    [userId, validFocusBlockIds]
  );

  const value = useMemo<FocusTimerContextValue>(
    () => ({
      session,
      saveFailed,
      dismissSaveWarning,
      startSession,
      pauseSession,
      resumeSession,
      resetSession,
      reconcile,
    }),
    [session, saveFailed, dismissSaveWarning, startSession, pauseSession, resumeSession, resetSession, reconcile]
  );

  return <FocusTimerContext.Provider value={value}>{children}</FocusTimerContext.Provider>;
};

export const useFocusTimer = (): FocusTimerContextValue => {
  const ctx = useContext(FocusTimerContext);
  if (!ctx) {
    throw new Error('useFocusTimer must be used within a FocusTimerProvider');
  }
  return ctx;
};
