import { fetchAllRows } from '../lib/fetchAllRows';
import { useEffect, useRef, useState } from 'react';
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

interface UseApplicationEventsOptions {
  enabled?: boolean;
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
  user: User | null,
  jobsRevision: number,
  options: UseApplicationEventsOptions = {}
) => {
  const { enabled = true } = options;
  const userId = user?.id ?? null;
  const [events, setEvents] = useState<ApplicationEvent[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const lastUserIdRef = useRef<string | null>(null);
  const lastFetchedRef = useRef<{ userId: string; revision: number } | null>(null);
  const inFlightRef = useRef<{
    userId: string;
    revision: number;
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

    if (
      lastFetchedRef.current?.userId === userId &&
      lastFetchedRef.current.revision === jobsRevision
    ) {
      return;
    }

    let cancelled = false;

    const loadEvents = (): Promise<FetchResult> => {
      if (
        inFlightRef.current?.userId === userId &&
        inFlightRef.current.revision === jobsRevision
      ) {
        return inFlightRef.current.promise;
      }

      const promise: Promise<FetchResult> = (async () => {
        try {
          const data = await fetchAllRows<DbApplicationEvent>((from, to) => supabase
            .from('application_events')
            .select('id, job_id, user_id, from_status, to_status, occurred_on, created_at, backfilled', { count: 'exact' })
            .eq('user_id', userId)
            .order('occurred_on')
            .order('created_at')
            .order('id')
            .range(from, to));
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

      inFlightRef.current = { userId, revision: jobsRevision, promise };
      return promise;
    };

    const fetchEvents = async () => {
      setLoading(true);
      setError(null);

      const result = await loadEvents();

      if (cancelled) return;

      if (result.error) {
        setEvents([]);
        setError(result.error);
      } else {
        setEvents(result.events || []);
        lastFetchedRef.current = { userId, revision: jobsRevision };
      }

      setLoading(false);
    };

    void fetchEvents();

    return () => {
      cancelled = true;
    };
  }, [userId, jobsRevision, enabled]);

  const pending = enabled && userId && !error && (
    lastFetchedRef.current?.userId !== userId || lastFetchedRef.current.revision !== jobsRevision
  );
  return { events, loading: loading || Boolean(pending), error };
};
