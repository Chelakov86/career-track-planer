import { fetchAllRows } from '../lib/fetchAllRows';
import React, { useEffect, useRef, useState } from 'react';
import { ApplicationEvent, ApplicationStatus, User } from '../types';
import { supabase } from '../lib/supabase';

interface DbApplicationEvent {
  id: string;
  job_id: string;
  user_id: string;
  from_status: ApplicationStatus | null;
  to_status: ApplicationStatus;
  occurred_on: string;
  created_at: string;
  backfilled: boolean;
}

export type EventSnapshot = { key: string; byStatus: Map<string, ApplicationEvent[]> };

interface UseApplicationEventsOptions {
  enabled?: boolean;
  scope?: string;
  // Share one successful snapshot between the mobile preview and committed board.
  snapshot?: { current: EventSnapshot | null };
}

interface FetchResult {
  events: ApplicationEvent[] | null;
  error: string | null;
}

const mapDbToUi = (event: DbApplicationEvent): ApplicationEvent => ({
  id: event.id,
  jobId: event.job_id,
  fromStatus: event.from_status,
  toStatus: event.to_status,
  occurredOn: event.occurred_on,
  createdAt: event.created_at,
  backfilled: event.backfilled,
});

export const useApplicationEvents = (
  user: Pick<User, 'id'> | null,
  jobsRevision: number,
  options: UseApplicationEventsOptions = {}
) => {
  const { enabled = true, scope = '', snapshot } = options;
  const userId = user?.id ?? null;
  const [events, setEvents] = useState<ApplicationEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [attempt, retry] = React.useReducer(n => n + 1, 0);
  const snapshotKey = JSON.stringify([userId, jobsRevision]);
  const key = JSON.stringify([snapshotKey, scope, attempt]);
  const lastUserIdRef = useRef<string | null>(null);
  const lastFetchedRef = useRef<string | null>(null);
  const inFlightRef = useRef<{
    key: string;
    promise: Promise<FetchResult>;
  } | null>(null);

  useEffect(() => {
    if (lastUserIdRef.current !== userId) {
      lastUserIdRef.current = userId;
      lastFetchedRef.current = null;
      inFlightRef.current = null;
      setEvents([]);
      setError(null);
      setLoading(false);
    }

    if (!userId || !enabled) {
      setLoading(false);
      return;
    }

    if (lastFetchedRef.current === key) {
      setLoading(false);
      setError(null);
      return;
    }

    // An empty bucket is also complete evidence for this revision.
    const requested = scope ? scope.split(',') : [];
    const cached = snapshot?.current?.key === snapshotKey ? snapshot.current.byStatus : new Map<string, ApplicationEvent[]>();
    const missing = requested.filter(status => !cached.has(status));
    const selected = () => requested.flatMap(status => cached.get(status) ?? []);
    if (scope && !missing.length) {
      lastFetchedRef.current = key;
      setEvents(selected());
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;

    const loadEvents = (): Promise<FetchResult> => {
      if (inFlightRef.current?.key === key) {
        return inFlightRef.current.promise;
      }

      const promise: Promise<FetchResult> = (async () => {
        try {
          const data = await fetchAllRows<DbApplicationEvent>((from, to) => {
            const query = supabase
              .from('application_events')
              .select('id, job_id, user_id, from_status, to_status, occurred_on, created_at, backfilled', { count: 'exact' })
              .eq('user_id', userId);
            if (scope) query.in('to_status', missing);
            return query
              .order('occurred_on')
              .order('created_at')
              .order('id')
              .range(from, to);
          });
          return { events: data.map(mapDbToUi), error: null };
        } catch (err) {
          console.error('Error fetching application events:', err);
          return {
            events: null,
            error: err instanceof Error ? err.message : 'Failed to fetch application events',
          };
        }
      })().finally(() => {
        if (inFlightRef.current?.promise === promise) {
          inFlightRef.current = null;
        }
      });

      inFlightRef.current = { key, promise };
      return promise;
    };

    const fetchEvents = async () => {
      setLoading(true);
      setError(null);

      const result = await loadEvents();

      if (cancelled) return;

      if (result.error) {
        lastFetchedRef.current = null;
        setEvents([]);
        setError(result.error);
      } else {
        const rows = result.events ?? [];
        if (scope && snapshot) {
          for (const status of missing) cached.set(status, rows.filter(row => row.toStatus === status));
          snapshot.current = { key: snapshotKey, byStatus: cached };
          setEvents(selected());
        } else {
          setEvents(rows);
        }
        lastFetchedRef.current = key;
      }

      setLoading(false);
    };

    void fetchEvents();

    return () => {
      cancelled = true;
    };
  }, [userId, key, scope, enabled, snapshot, snapshotKey]);

  const pending = enabled && userId && !error && lastFetchedRef.current !== key;
  return { events, loading: loading || Boolean(pending), error, retry };
};
