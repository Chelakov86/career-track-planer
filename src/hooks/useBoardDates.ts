import { useEffect, useMemo, useRef, useState } from 'react';
import { formatLocalDate, getMillisecondsUntilNextLocalMidnight } from '../lib/date';
import { indexEvents } from '../lib/boardDates';
import { EventSnapshot, useApplicationEvents } from './useApplicationEvents';

export function useBoardDates(userId: string, revision: number, scope: string) {
  const [today, setToday] = useState(() => formatLocalDate());
  useEffect(() => {
    let timer: number;
    function refresh() {
      window.clearTimeout(timer);
      const now = new Date();
      setToday(formatLocalDate(now));
      timer = window.setTimeout(refresh, getMillisecondsUntilNextLocalMidnight(now));
    }
    refresh();
    window.addEventListener('focus', refresh);
    window.addEventListener('pageshow', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('pageshow', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, []);
  const snapshot = useRef<EventSnapshot | null>(null);
  return useBoardHistory({ userId, revision, today, snapshot }, scope);
}

export function useBoardHistory({ userId, revision, today, snapshot }: {
  userId: string; revision: number; today: string;
  snapshot: { current: EventSnapshot | null };
}, scope: string) {
  const { events, loading, error, retry } = useApplicationEvents({ id: userId }, revision, {
    enabled: !!scope, scope, snapshot,
  });
  const pending = !!scope && (loading || !!error);
  const history = useMemo(() => scope && !pending ? indexEvents(events) : undefined, [scope, pending, events]);
  const context = useMemo(() => ({ today, history }), [today, history]);
  return { context, scope, pending, error: scope && error, retry, userId, revision, today, snapshot };
}

export type BoardClock = ReturnType<typeof useBoardDates>;
