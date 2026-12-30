import { fetchAllRows } from '../lib/fetchAllRows';
import { useState, useEffect, useCallback, useRef } from 'react';
import { JobApplication, ApplicationStatus, User } from '../types';
import { supabase } from '../lib/supabase';
import { formatLocalDate } from '../lib/date';

const mapJobsWithRounds = (jobsData: any[], roundsData: any[] | null): JobApplication[] =>
    jobsData.map((job: any) => {
        const jobRounds = roundsData
            ?.filter((round: any) => round.job_id === job.id)
            .map((round: any) => ({
                id: round.id,
                jobId: round.job_id,
                roundName: round.round_name,
                interviewDate: round.interview_date,
                startTime: round.start_time,
                endTime: round.end_time,
                status: round.status,
                notes: round.notes,
                meetingLink: round.meeting_link,
                sourceProvider: round.source_provider,
                sourceCalendarId: round.source_calendar_id,
                sourceEventId: round.source_event_id,
                sourceEventUrl: round.source_event_url,
                createdAt: round.created_at,
                updatedAt: round.updated_at
            })) || [];

        return {
            id: job.id,
            company: job.company,
            position: job.position,
            location: job.location,
            status: job.status as ApplicationStatus,
            dateAdded: job.date_added,
            lastUpdated: job.last_updated,
            updatedAt: job.updated_at ?? undefined,
            notes: job.notes,
            salary: job.salary,
            // Preserve link value - keep strings, convert null to undefined for consistency
            link: job.link != null ? job.link : undefined,
            interviewRounds: jobRounds
        };
    });

type JobsResult = { jobs: JobApplication[]; roundsFailed: boolean };
type JobsFetchSource = 'load' | 'visibility' | 'manual';

export interface PersistedJobsSnapshot {
    userId: string;
    jobs: JobApplication[];
    version: number;
}

export const useJobs = (user: User | null) => {
    const userId = user?.id ?? null;
    const [jobs, setJobs] = useState<JobApplication[]>([]);
    const [persistedJobsSnapshot, setPersistedJobsSnapshot] = useState<PersistedJobsSnapshot | null>(null);
    const [jobsSnapshotFailed, setJobsSnapshotFailed] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [loading, setLoading] = useState(false);
    const [jobsRevision, setJobsRevision] = useState(0);
    const lastUserIdRef = useRef<string | null>(null);
    const activeUserIdRef = useRef<string | null>(userId);
    activeUserIdRef.current = userId;
    const isMountedRef = useRef(true);
    const requestIdRef = useRef(0);
    const persistedSnapshotVersionRef = useRef(0);
    const hasPersistedSnapshotForUserRef = useRef(false);
    const lastJobsFetchFailedRef = useRef(false);
    const inFlightRef = useRef<{
        userId: string;
        promise: Promise<JobsResult | null>;
    } | null>(null);

    const markJobsPersisted = useCallback(() => {
        setJobsRevision(revision => revision + 1);
    }, []);

    const applyServerUpdatedAt = (jobId: string, updatedAt: string | null | undefined) => {
        setJobs(prev => prev.map(job => job.id === jobId ? {
            ...job,
            updatedAt: updatedAt ?? undefined
        } : job));
    };

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    const loadJobsData = useCallback((targetUserId: string, force: boolean): Promise<JobsResult | null> => {
        if (!force && inFlightRef.current?.userId === targetUserId) {
            return inFlightRef.current.promise;
        }

        const promise = (async (): Promise<JobsResult | null> => {
            try {
                const [jobsData, roundsData] = await Promise.all([
                    fetchAllRows((from, to) => supabase
                        .from('jobs')
                        .select('*', { count: 'exact' })
                        .eq('user_id', targetUserId)
                        .order('date_added', { ascending: false })
                        .order('id', { ascending: true })
                        .range(from, to)),
                    fetchAllRows((from, to) => supabase
                        .from('interview_rounds')
                        .select('*', { count: 'exact' })
                        .eq('user_id', targetUserId)
                        .order('interview_date')
                        .order('id')
                        .range(from, to)).catch(error => {
                            // The board can still show applications, but the activity feed is incomplete.
                            console.error('Error fetching interview rounds:', error);
                            return null;
                        }),
                ]);

                return { jobs: mapJobsWithRounds(jobsData, roundsData), roundsFailed: !roundsData };
            } catch (error) {
                console.error('Error fetching jobs:', error);
                return null;
            }
        })().finally(() => {
            if (inFlightRef.current?.promise === promise) {
                inFlightRef.current = null;
            }
        });

        inFlightRef.current = { userId: targetUserId, promise };
        return promise;
    }, []);

    const fetchJobs = useCallback(async (
        targetUserId: string,
        options: { force?: boolean; silent?: boolean; bumpRevisionOnSuccess?: boolean; source?: JobsFetchSource } = {}
    ) => {
        if (!isMountedRef.current || activeUserIdRef.current !== targetUserId) {
            return;
        }
        const {
            force = false,
            silent = false,
            bumpRevisionOnSuccess = false,
            source = 'manual',
        } = options;
        const requestId = ++requestIdRef.current;

        if (!silent) {
            setLoading(true);
        }

        const result = await loadJobsData(targetUserId, force);

        if (!isMountedRef.current || requestIdRef.current !== requestId || activeUserIdRef.current !== targetUserId) {
            return;
        }

        const wasJobsFetchFailed = lastJobsFetchFailedRef.current;
        lastJobsFetchFailedRef.current = !result;
        setLoadFailed(!result || result.roundsFailed);
        setJobsSnapshotFailed(!result);
        if (result) {
            setJobs(result.jobs);
            // Populate the repair snapshot on initial load, tab return, or recovery
            // after an initial/previous jobs fetch failure (e.g. clicking Retry),
            // while skipping routine post-save refetches handled by JobBoard.
            if (
                source === 'load' ||
                source === 'visibility' ||
                !hasPersistedSnapshotForUserRef.current ||
                wasJobsFetchFailed
            ) {
                hasPersistedSnapshotForUserRef.current = true;
                persistedSnapshotVersionRef.current += 1;
                setPersistedJobsSnapshot({
                    userId: targetUserId,
                    jobs: result.jobs,
                    version: persistedSnapshotVersionRef.current,
                });
            }
            if (bumpRevisionOnSuccess) {
                markJobsPersisted();
            }
        }
        setLoading(false);
    }, [loadJobsData, markJobsPersisted]);

    // Fetch jobs from Supabase with interview rounds
    useEffect(() => {
        if (lastUserIdRef.current !== userId) {
            lastUserIdRef.current = userId;
            inFlightRef.current = null;
            requestIdRef.current += 1;
            hasPersistedSnapshotForUserRef.current = false;
            lastJobsFetchFailedRef.current = false;
            setLoadFailed(false);
            setJobsSnapshotFailed(false);
            setJobs([]);
            setPersistedJobsSnapshot(null);
            setLoading(false);
        }

        if (!userId) {
            return;
        }

        void fetchJobs(userId, { source: 'load' });

        return () => {
            requestIdRef.current += 1;
        };
    }, [userId, fetchJobs]);

    // Refresh jobs when the tab becomes visible again to pick up external edits
    useEffect(() => {
        if (!userId) return;

        let lastHandledEvent: Event | null = null;
        const handleVisibilityChange = (event: Event) => {
            if (event === lastHandledEvent) return;
            lastHandledEvent = event;
            if (document.visibilityState === 'visible') {
                void fetchJobs(userId, {
                    force: true,
                    silent: true,
                    bumpRevisionOnSuccess: true,
                    source: 'visibility',
                });
            }
        };

        document.addEventListener('visibilitychange', handleVisibilityChange);
        window.addEventListener('visibilitychange', handleVisibilityChange);
        return () => {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            window.removeEventListener('visibilitychange', handleVisibilityChange);
        };
    }, [userId, fetchJobs]);

    const refetchJobs = useCallback(async (reason?: 'retry') => {
        if (userId && activeUserIdRef.current === userId) {
            await fetchJobs(userId, { force: true, bumpRevisionOnSuccess: reason === 'retry', source: 'manual' });
        }
    }, [userId, fetchJobs]);

    const addJob = async (job: JobApplication): Promise<JobApplication> => {
        const ownerId = userId;
        if (!ownerId || activeUserIdRef.current !== ownerId) {
            throw new Error('User is not authenticated');
        }

        // Optimistic update
        const tempId = crypto.randomUUID();
        const newJobWithTempId = { ...job, id: tempId };
        setJobs(prev => [newJobWithTempId, ...prev]);

        const dbJob = {
            user_id: ownerId,
            company: job.company,
            position: job.position,
            location: job.location,
            status: job.status,
            date_added: job.dateAdded,
            last_updated: job.lastUpdated,
            notes: job.notes,
            salary: job.salary,
            link: job.link
        };

        const { data, error } = await supabase
            .from('jobs')
            .insert(dbJob)
            .select()
            .single();

        if (error || !data) {
            console.error('Error adding job:', error);
            // Revert optimistic update only if still on the same account
            if (isMountedRef.current && activeUserIdRef.current === ownerId) {
                setJobs(prev => prev.filter(j => j.id !== tempId));
            }
            throw new Error(error?.message || 'Failed to add job');
        }

        const persistedJob: JobApplication = {
            ...job,
            id: data.id,
            company: data.company ?? job.company,
            position: data.position ?? job.position,
            location: data.location ?? job.location,
            status: (data.status as ApplicationStatus) ?? job.status,
            dateAdded: data.date_added ?? job.dateAdded,
            lastUpdated: data.last_updated ?? job.lastUpdated,
            updatedAt: data.updated_at ?? undefined,
            notes: data.notes ?? job.notes,
            salary: data.salary ?? job.salary,
            link: data.link != null ? data.link : undefined,
            interviewRounds: job.interviewRounds ?? []
        };

        // Replace temp ID with durable server ID only if still on the same account
        if (isMountedRef.current && activeUserIdRef.current === ownerId) {
            setJobs(prev => prev.map(j => j.id === tempId ? persistedJob : j));
            markJobsPersisted();
        }
        return persistedJob;
    };

    const editJob = async (updatedJob: JobApplication): Promise<JobApplication> => {
        const ownerId = userId;
        if (!ownerId || activeUserIdRef.current !== ownerId) {
            throw new Error('User is not authenticated');
        }

        const previousJobs = [...jobs];
        setJobs(prev => prev.map(j => j.id === updatedJob.id ? updatedJob : j));
        const existingJob = jobs.find(job => job.id === updatedJob.id);
        const statusChanged = existingJob ? existingJob.status !== updatedJob.status : false;
        const date = formatLocalDate();
        const timezoneOffsetMinutes = new Date().getTimezoneOffset();

        const dbUpdate = {
            company: updatedJob.company,
            position: updatedJob.position,
            location: updatedJob.location,
            status: updatedJob.status,
            last_updated: date,
            notes: updatedJob.notes,
            salary: updatedJob.salary,
            link: updatedJob.link,
            ...(statusChanged ? {
                status_changed_on: date,
                status_change_token: crypto.randomUUID(),
                status_timezone_offset_minutes: timezoneOffsetMinutes
            } : {})
        };

        const { data, error } = await supabase
            .from('jobs')
            .update(dbUpdate)
            .eq('id', updatedJob.id)
            .select('updated_at')
            .single();

        if (error) {
            console.error('Error updating job:', error);
            if (isMountedRef.current && activeUserIdRef.current === ownerId) {
                setJobs(previousJobs);
            }
            throw new Error(error.message);
        }

        if (isMountedRef.current && activeUserIdRef.current === ownerId) {
            applyServerUpdatedAt(updatedJob.id, data?.updated_at);
            if (statusChanged || !existingJob) {
                markJobsPersisted();
            }
        }
        return {
            ...updatedJob,
            lastUpdated: date,
            updatedAt: data?.updated_at ?? updatedJob.updatedAt
        };
    };

    const updateStatus = async (id: string, status: ApplicationStatus) => {
        const ownerId = userId;
        if (!ownerId || activeUserIdRef.current !== ownerId) return;

        const previousJobs = [...jobs];
        const existingJob = jobs.find(job => job.id === id);
        const statusChanged = existingJob ? existingJob.status !== status : true;
        const date = formatLocalDate();
        const timezoneOffsetMinutes = new Date().getTimezoneOffset();
        setJobs(prev => prev.map(j => j.id === id ? { ...j, status, lastUpdated: date } : j));

        const { data, error } = await supabase
            .from('jobs')
            .update({
                status,
                last_updated: date,
                status_changed_on: date,
                status_change_token: crypto.randomUUID(),
                status_timezone_offset_minutes: timezoneOffsetMinutes
            })
            .eq('id', id)
            .select('updated_at')
            .single();

        if (error) {
            console.error('Error updating status:', error);
            if (isMountedRef.current && activeUserIdRef.current === ownerId) {
                setJobs(previousJobs);
            }
            throw new Error(error.message);
        } else if (isMountedRef.current && activeUserIdRef.current === ownerId) {
            applyServerUpdatedAt(id, data?.updated_at);
            if (statusChanged) {
                markJobsPersisted();
            }
        }
    };

    const deleteJob = async (id: string) => {
        const ownerId = userId;
        if (!ownerId || activeUserIdRef.current !== ownerId) return;

        const previousJobs = [...jobs];
        setJobs(prev => prev.filter(j => j.id !== id));

        const { error } = await supabase
            .from('jobs')
            .delete()
            .eq('id', id);

        if (error) {
            console.error('Error deleting job:', error);
            if (isMountedRef.current && activeUserIdRef.current === ownerId) {
                setJobs(previousJobs); // Revert
            }
            throw new Error(error.message);
        } else if (isMountedRef.current && activeUserIdRef.current === ownerId) {
            markJobsPersisted();
        }
    };

    return {
        jobs,
        persistedJobsSnapshot,
        jobsSnapshotFailed,
        loading,
        loadFailed,
        jobsRevision,
        addJob,
        editJob,
        updateStatus,
        deleteJob,
        refetchJobs
    };
};
