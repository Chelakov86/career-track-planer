import { JobCompanyLogo } from './JobCompanyLogo';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ApplicationStatus, JobApplication, Language, ScheduleBlock } from '../types';
import { generateTaskAdvice } from '../services/geminiService';
import { TRANSLATIONS } from '../constants';
import { formatLocalDate } from '../lib/date';
import { downloadFile } from '../lib/csvExport';
import { APPLICATION_STATUS_THEME, INTERVIEW_ROUND_STATUS_THEME } from '../lib/statusTheme';
import {
  getActiveBlockId,
  getMillisecondsUntilNextLocalMinute,
  getOverlappingBlocksForInterview,
  getOverlappingInterviewsForBlock,
  getTodayScheduledInterviews,
  readScheduleProgress,
  ScheduledInterviewItem,
  writeScheduleProgress,
} from '../lib/schedule';
import {
  formatFocusRemainingTime,
  getFocusTimerDelayUntilNextTickMs,
  getFocusTimerProgressPercent,
  getFocusTimerRemainingMs,
  hasActiveFocusProgress,
} from '../lib/focusTimer';
import { useFocusTimer } from '../contexts/FocusTimerContext';
import { FocusSwitchConfirmModal } from './FocusSwitchConfirmModal';
import { JobModal } from './JobModal';
import {
  AlertCircle,
  BookOpen,
  Briefcase,
  Calendar,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Coffee,
  Download,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Share2,
  Sparkles,
  Timer,
  Video,
  X,
  Zap,
} from 'lucide-react';

interface ScheduleViewProps {
  schedule: ScheduleBlock[];
  language: Language;
  jobs?: JobApplication[];
  jobsLoading?: boolean;
  jobsError?: boolean;
  onRetryJobs?: () => void;
  userId?: string | null;
}

const CATEGORY_THEME: Record<ScheduleBlock['category'], typeof APPLICATION_STATUS_THEME[ApplicationStatus]> = {
  Research: APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH],
  'Deep Work': APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED],
  Break: APPLICATION_STATUS_THEME[ApplicationStatus.OFFER],
  Learning: APPLICATION_STATUS_THEME[ApplicationStatus.TO_APPLY],
  Network: APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW],
  Admin: APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH],
};

const CategoryIcon = ({ category }: { category: ScheduleBlock['category'] }) => {
  const colorClass = CATEGORY_THEME[category]?.text ?? APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH].text;
  switch (category) {
    case 'Research':
      return <Briefcase className={`w-4 h-4 shrink-0 ${colorClass}`} aria-hidden="true" />;
    case 'Deep Work':
      return <Zap className={`w-4 h-4 shrink-0 ${colorClass}`} aria-hidden="true" />;
    case 'Break':
      return <Coffee className={`w-4 h-4 shrink-0 ${colorClass}`} aria-hidden="true" />;
    case 'Learning':
      return <BookOpen className={`w-4 h-4 shrink-0 ${colorClass}`} aria-hidden="true" />;
    case 'Network':
      return <Share2 className={`w-4 h-4 shrink-0 ${colorClass}`} aria-hidden="true" />;
    default:
      return <Clock className={`w-4 h-4 shrink-0 ${colorClass}`} aria-hidden="true" />;
  }
};

interface AdviceState {
  text: string;
  error: boolean;
}

const ADVICE_STORAGE_KEY = (lang: Language) => `careertrack.advice.${lang}`;

const writeStoredAdvice = (lang: Language, advice: Record<string, AdviceState>, localDate: string = formatLocalDate()) => {
  try {
    const persistable: Record<string, AdviceState> = {};
    for (const [blockId, entry] of Object.entries(advice)) {
      if (entry && !entry.error && typeof entry.text === 'string' && entry.text.trim().length > 0) {
        persistable[blockId] = { text: entry.text, error: false };
      }
    }

    if (Object.keys(persistable).length === 0) {
      localStorage.removeItem(ADVICE_STORAGE_KEY(lang));
      return;
    }

    localStorage.setItem(
      ADVICE_STORAGE_KEY(lang),
      JSON.stringify({
        date: localDate,
        advice: persistable,
      })
    );
  } catch {
    // Ignore storage quota or restricted-mode errors
  }
};

const readStoredAdvice = (lang: Language, localDate: string = formatLocalDate()): Record<string, AdviceState> => {
  try {
    const raw = localStorage.getItem(ADVICE_STORAGE_KEY(lang));
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || parsed.date !== localDate) return {};
    if (!parsed.advice || typeof parsed.advice !== 'object') return {};

    const cleaned: Record<string, AdviceState> = {};
    let hadInvalidEntries = false;

    for (const [blockId, entry] of Object.entries(parsed.advice as Record<string, unknown>)) {
      if (
        entry &&
        typeof entry === 'object' &&
        !(entry as AdviceState).error &&
        typeof (entry as AdviceState).text === 'string' &&
        (entry as AdviceState).text.trim().length > 0
      ) {
        cleaned[blockId] = { text: (entry as AdviceState).text, error: false };
      } else {
        hadInvalidEntries = true;
      }
    }

    if (hadInvalidEntries) {
      writeStoredAdvice(lang, cleaned, localDate);
    }

    return cleaned;
  } catch {
    return {};
  }
};

const FOCUS_RING = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';

export const ScheduleView: React.FC<ScheduleViewProps> = ({
  schedule,
  language,
  jobs = [],
  jobsLoading = false,
  jobsError = false,
  onRetryJobs,
  userId = null,
}) => {
  const [now, setNow] = useState<Date>(() => new Date());
  const [focusNowMs, setFocusNowMs] = useState<number>(() => Date.now());
  const localDate = formatLocalDate(now);
  const validBlockIds = useMemo(() => new Set(schedule.map(block => block.id)), [schedule]);

  const {
    session: focusSession,
    saveFailed: focusSaveFailed,
    dismissSaveWarning: dismissFocusSaveWarning,
    startSession: startFocusSession,
    pauseSession: pauseFocusSession,
    resumeSession: resumeFocusSession,
    resetSession: resetFocusSession,
    reconcile: reconcileFocusSession,
  } = useFocusTimer();

  const [loadingIds, setLoadingIds] = useState<Record<string, boolean>>({});
  const [advice, setAdvice] = useState<Record<string, AdviceState>>(() => readStoredAdvice(language, localDate));
  const [completedIds, setCompletedIds] = useState<Set<string>>(() =>
    readScheduleProgress(userId, localDate, validBlockIds)
  );
  const [progressSaveFailed, setProgressSaveFailed] = useState(false);
  const [viewingJobId, setViewingJobId] = useState<string | null>(null);
  const [pendingSwitchBlockId, setPendingSwitchBlockId] = useState<string | null>(null);

  const generationRef = useRef(0);
  const prevAdviceScopeRef = useRef({ language, localDate, userId });
  const prevProgressScopeRef = useRef({ userId, localDate });
  const blockRequestTokenRef = useRef<Record<string, number>>({});
  const focusControlTargetRef = useRef<{ blockId: string; kind: 'start' | 'primary' } | null>(null);
  const startTimerButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const primaryTimerButtonRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const t = TRANSLATIONS[language];

  // Reconcile any persisted or in-memory focus timer immediately on mount.
  useEffect(() => {
    const currentMs = Date.now();
    setFocusNowMs(currentMs);
    reconcileFocusSession(currentMs);
  }, [reconcileFocusSession]);

  // Update clock on every local minute boundary so active block and midnight rollover update without reload.
  useEffect(() => {
    const delay = getMillisecondsUntilNextLocalMinute(now);
    const timer = window.setTimeout(() => {
      const current = new Date();
      setNow(current);
      setFocusNowMs(current.getTime());
      reconcileFocusSession(current.getTime());
    }, delay);
    return () => window.clearTimeout(timer);
  }, [now, reconcileFocusSession]);

  // Tick the active focus timer once per second while running, aligned to the deadline, and clean up on unmount.
  useEffect(() => {
    if (!focusSession || focusSession.status !== 'running') return;

    const delay = getFocusTimerDelayUntilNextTickMs(focusSession, focusNowMs);
    if (delay === null) return;

    const timer = window.setTimeout(() => {
      const currentMs = Date.now();
      const currentDate = new Date(currentMs);
      setFocusNowMs(currentMs);
      reconcileFocusSession(currentMs);
      if (formatLocalDate(currentDate) !== localDate) {
        setNow(currentDate);
      }
    }, Math.max(0, delay));

    return () => window.clearTimeout(timer);
  }, [focusSession, focusNowMs, localDate, reconcileFocusSession]);

  // Refresh immediately when the user returns to the tab or window.
  useEffect(() => {
    const refreshClock = () => {
      const current = new Date();
      setNow(current);
      setFocusNowMs(current.getTime());
      reconcileFocusSession(current.getTime());
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        refreshClock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', refreshClock);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', refreshClock);
    };
  }, [reconcileFocusSession]);

  // Close switch confirmation if the underlying active session completes or resets (e.g. expiry or midnight).
  useEffect(() => {
    if (pendingSwitchBlockId && !hasActiveFocusProgress(focusSession)) {
      setPendingSwitchBlockId(null);
    }
  }, [pendingSwitchBlockId, focusSession]);

  // Restore keyboard focus cleanly when a focus timer transition replaces the triggering button.
  useEffect(() => {
    const target = focusControlTargetRef.current;
    if (!target) return;

    focusControlTargetRef.current = null;
    const element =
      target.kind === 'primary'
        ? primaryTimerButtonRefs.current[target.blockId]
        : startTimerButtonRefs.current[target.blockId];

    element?.focus();
  }, [focusSession, pendingSwitchBlockId]);

  // Sync advice cache across language, day rollover, or account changes and invalidate stale requests.
  useEffect(() => {
    if (
      prevAdviceScopeRef.current.language !== language ||
      prevAdviceScopeRef.current.localDate !== localDate ||
      prevAdviceScopeRef.current.userId !== userId
    ) {
      prevAdviceScopeRef.current = { language, localDate, userId };
      blockRequestTokenRef.current = {};
      setLoadingIds({});
      setAdvice(readStoredAdvice(language, localDate));
    }

    return () => {
      generationRef.current += 1;
    };
  }, [language, localDate, userId]);

  // Sync persisted daily progress across authenticated user changes and local midnight rollover.
  useEffect(() => {
    if (
      prevProgressScopeRef.current.userId !== userId ||
      prevProgressScopeRef.current.localDate !== localDate
    ) {
      prevProgressScopeRef.current = { userId, localDate };
      setCompletedIds(readScheduleProgress(userId, localDate, validBlockIds));
      setProgressSaveFailed(false);
      setViewingJobId(null);
      setPendingSwitchBlockId(null);
      reconcileFocusSession(now.getTime());
    }
  }, [userId, localDate, validBlockIds, now, reconcileFocusSession]);

  const activeBlockId = useMemo(() => getActiveBlockId(schedule, now), [schedule, now]);

  const { timed: timedInterviews, untimed: untimedInterviews } = useMemo(
    () => getTodayScheduledInterviews(jobs, localDate),
    [jobs, localDate]
  );

  const totalInterviewsToday = timedInterviews.length + untimedInterviews.length;

  const totalBlocks = schedule.length;
  const completedCount = useMemo(
    () => schedule.reduce((count, block) => count + (completedIds.has(block.id) ? 1 : 0), 0),
    [schedule, completedIds]
  );
  const progressPercent = totalBlocks > 0 ? Math.round((completedCount / totalBlocks) * 100) : 0;
  const progressSummaryText = t.schedule.progressSummary
    .replace('{completed}', String(completedCount))
    .replace('{total}', String(totalBlocks));

  const viewingJob = useMemo(
    () => (viewingJobId ? jobs.find(job => job.id === viewingJobId) ?? null : null),
    [jobs, viewingJobId]
  );

  const focusRemainingMs = useMemo(
    () => getFocusTimerRemainingMs(focusSession, focusNowMs),
    [focusSession, focusNowMs]
  );
  const formattedFocusRemaining = useMemo(
    () => formatFocusRemainingTime(focusRemainingMs),
    [focusRemainingMs]
  );
  const focusProgressPercent = useMemo(
    () => getFocusTimerProgressPercent(focusSession, focusNowMs),
    [focusSession, focusNowMs]
  );

  const pendingSwitchTargetBlock = useMemo(
    () => (pendingSwitchBlockId ? schedule.find(block => block.id === pendingSwitchBlockId) ?? null : null),
    [pendingSwitchBlockId, schedule]
  );
  const activeFocusBlock = useMemo(
    () => (focusSession ? schedule.find(block => block.id === focusSession.blockId) ?? null : null),
    [focusSession, schedule]
  );

  const handleRequestStartFocus = (blockId: string) => {
    const currentNow = new Date();
    const currentMs = currentNow.getTime();
    if (formatLocalDate(currentNow) !== localDate) {
      setNow(currentNow);
    }
    setFocusNowMs(currentMs);
    reconcileFocusSession(currentMs);

    const activeOnSameDay =
      focusSession &&
      focusSession.date === formatLocalDate(currentNow) &&
      hasActiveFocusProgress(focusSession) &&
      getFocusTimerRemainingMs(focusSession, currentMs) > 0;

    if (activeOnSameDay && focusSession.blockId !== blockId) {
      setPendingSwitchBlockId(blockId);
      return;
    }

    focusControlTargetRef.current = { blockId, kind: 'primary' };
    startFocusSession(blockId, currentMs);
  };

  const handleConfirmSwitchFocus = () => {
    if (!pendingSwitchBlockId) return;
    const targetBlockId = pendingSwitchBlockId;
    const currentNow = new Date();
    const currentMs = currentNow.getTime();
    if (formatLocalDate(currentNow) !== localDate) {
      setNow(currentNow);
    }
    setFocusNowMs(currentMs);
    setPendingSwitchBlockId(null);
    focusControlTargetRef.current = { blockId: targetBlockId, kind: 'primary' };
    startFocusSession(targetBlockId, currentMs);
  };

  const handlePauseFocus = () => {
    const currentNow = new Date();
    const currentMs = currentNow.getTime();
    if (formatLocalDate(currentNow) !== localDate) {
      setNow(currentNow);
    }
    setFocusNowMs(currentMs);
    pauseFocusSession(currentMs);
  };

  const handleResumeFocus = () => {
    const currentNow = new Date();
    const currentMs = currentNow.getTime();
    if (formatLocalDate(currentNow) !== localDate) {
      setNow(currentNow);
    }
    setFocusNowMs(currentMs);
    resumeFocusSession(currentMs);
  };

  const handleResetFocus = (blockId: string) => {
    setPendingSwitchBlockId(null);
    focusControlTargetRef.current = { blockId, kind: 'start' };
    resetFocusSession();
  };

  const handleRestartFocus = (blockId: string) => {
    const currentNow = new Date();
    const currentMs = currentNow.getTime();
    if (formatLocalDate(currentNow) !== localDate) {
      setNow(currentNow);
    }
    setFocusNowMs(currentMs);
    focusControlTargetRef.current = { blockId, kind: 'primary' };
    startFocusSession(blockId, currentMs);
  };

  const handleToggleBlock = (blockId: string) => {
    const currentNow = new Date();
    const currentLocalDate = formatLocalDate(currentNow);
    const dateRolledOver = currentLocalDate !== localDate;

    if (dateRolledOver) {
      setNow(currentNow);
    }

    const baseSet = dateRolledOver
      ? readScheduleProgress(userId, currentLocalDate, validBlockIds)
      : completedIds;
    const next = new Set<string>(baseSet);
    if (next.has(blockId)) {
      next.delete(blockId);
    } else {
      next.add(blockId);
    }

    prevProgressScopeRef.current = { userId, localDate: currentLocalDate };
    setCompletedIds(next);

    const saved = writeScheduleProgress(userId, currentLocalDate, next, validBlockIds);
    setProgressSaveFailed(!saved);
  };

  const handleDismissAdvice = (blockId: string) => {
    blockRequestTokenRef.current[blockId] = (blockRequestTokenRef.current[blockId] ?? 0) + 1;
    setLoadingIds(prev => {
      if (!prev[blockId]) return prev;
      const next = { ...prev };
      delete next[blockId];
      return next;
    });
    setAdvice(prev => {
      if (!(blockId in prev)) return prev;
      const next = { ...prev };
      delete next[blockId];
      writeStoredAdvice(language, next);
      return next;
    });
  };

  const handleGetAdvice = async (block: ScheduleBlock) => {
    const requestGen = generationRef.current;
    const requestLanguage = language;
    const requestToken = (blockRequestTokenRef.current[block.id] ?? 0) + 1;
    blockRequestTokenRef.current[block.id] = requestToken;

    const isCurrentRequest = () =>
      generationRef.current === requestGen &&
      blockRequestTokenRef.current[block.id] === requestToken;

    setLoadingIds(prev => ({ ...prev, [block.id]: true }));
    try {
      const result = await generateTaskAdvice(block, requestLanguage);
      if (!isCurrentRequest()) return;
      setAdvice(prev => {
        const next = { ...prev, [block.id]: { text: result, error: false } };
        writeStoredAdvice(requestLanguage, next);
        return next;
      });
    } catch (error) {
      if (!isCurrentRequest()) return;
      console.error('Error generating advice:', error);
      setAdvice(prev => ({
        ...prev,
        [block.id]: { text: '', error: true },
      }));
    } finally {
      if (isCurrentRequest()) {
        setLoadingIds(prev => {
          if (!prev[block.id]) return prev;
          const next = { ...prev };
          delete next[block.id];
          return next;
        });
      }
    }
  };

  const handleGoogleCalendar = (block: ScheduleBlock) => {
    const today = formatLocalDate().replace(/-/g, '');

    const start = `${today}T${block.startTime.replace(':', '')}00`;
    const end = `${today}T${block.endTime.replace(':', '')}00`;

    const url = new URL('https://calendar.google.com/calendar/render');
    url.searchParams.append('action', 'TEMPLATE');
    url.searchParams.append('text', `CareerTrack: ${block.title}`);
    url.searchParams.append('details', `${block.description}\n\nCategory: ${t.categories[block.category]}`);
    url.searchParams.append('dates', `${start}/${end}`);

    window.open(url.toString(), '_blank', 'noopener,noreferrer');
  };

  // Routine calendar exports intentionally export only routine blocks and never duplicate imported appointments.
  const handleExportCalendar = () => {
    let icsContent = `BEGIN:VCALENDAR\nVERSION:2.0\nPRODID:-//CareerTrack//Scheduler//${language.toUpperCase()}\n`;

    const exportDate = formatLocalDate();
    const today = exportDate.replace(/-/g, '');

    schedule.forEach(block => {
      const start = `${today}T${block.startTime.replace(':', '')}00`;
      const end = `${today}T${block.endTime.replace(':', '')}00`;

      icsContent += 'BEGIN:VEVENT\n';
      icsContent += `SUMMARY:CareerTrack: ${block.title}\n`;
      icsContent += `DTSTART:${start}\n`;
      icsContent += `DTEND:${end}\n`;
      icsContent += `DESCRIPTION:${block.description} (${t.categories[block.category]})\n`;
      icsContent += 'END:VEVENT\n';
    });

    icsContent += 'END:VCALENDAR';

    downloadFile(icsContent, `career_track_${exportDate}.ics`, 'text/calendar;charset=utf-8');
  };

  const renderInterviewRow = (item: ScheduledInterviewItem, isTimed: boolean) => {
    const { job, round, formattedTime, safeMeetingUrl } = item;
    const overlappingBlocks = isTimed ? getOverlappingBlocksForInterview(item, schedule) : [];
    const titleId = `scheduled-interview-title-${round.id}`;
    const interviewTheme = INTERVIEW_ROUND_STATUS_THEME.scheduled;
    const overlapTheme = APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED];

    return (
      <li
        key={round.id}
        data-testid={`scheduled-interview-${round.id}`}
        className="rounded-xl border border-gray-200 dark:border-slate-700 border-l-4 border-l-purple-500 bg-gray-50/70 dark:bg-slate-800/70 p-3.5 transition-shadow hover:shadow-sm"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border tabular-nums ${interviewTheme.pill}`}
              >
                <Clock className="w-3 h-3 shrink-0" aria-hidden="true" />
                {formattedTime ?? t.schedule.timeTbd}
              </span>
              {round.roundName?.trim() && (
                <span className="text-xs font-medium text-gray-600 dark:text-slate-300 [overflow-wrap:anywhere]">
                  {round.roundName}
                </span>
              )}
            </div>

            <div id={titleId} className="min-w-0">
              <p className="flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-white">
                <JobCompanyLogo job={job} />
                <span className="min-w-0 [overflow-wrap:anywhere]">{job.company}</span>
              </p>
              <p className="text-sm text-gray-600 dark:text-slate-300 [overflow-wrap:anywhere]">
                {job.position}
              </p>
            </div>

            {overlappingBlocks.length > 0 && (
              <div className="pt-1">
                <span
                  data-testid={`interview-overlap-${round.id}`}
                  className={`inline-flex items-center gap-1 text-xs font-medium px-2 py-0.5 rounded-full border [overflow-wrap:anywhere] ${overlapTheme.pill}`}
                >
                  <AlertCircle className="w-3 h-3 shrink-0" aria-hidden="true" />
                  {t.schedule.overlapsBlock.replace(
                    '{blocks}',
                    overlappingBlocks.map(block => `${block.startTime}–${block.endTime} ${block.title}`).join(', ')
                  )}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {safeMeetingUrl && (
              <a
                href={safeMeetingUrl}
                target="_blank"
                rel="noopener noreferrer"
                aria-describedby={titleId}
                className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-blue-700 transition-colors shadow-sm ${FOCUS_RING}`}
              >
                <Video className="w-4 h-4 shrink-0" aria-hidden="true" />
                {t.schedule.joinMeeting}
              </a>
            )}
            <button
              type="button"
              aria-describedby={titleId}
              onClick={e => {
                e.currentTarget.focus({ preventScroll: true });
                setViewingJobId(job.id);
              }}
              className={`inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 text-sm font-medium hover:border-primary/50 hover:text-primary dark:hover:text-blue-400 transition-colors shadow-sm ${FOCUS_RING}`}
            >
              {t.schedule.viewDetails}
            </button>
          </div>
        </div>
      </li>
    );
  };

  return (
    <div className="max-w-3xl mx-auto pb-10 space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t.schedule.title}</h1>
          <p className="text-gray-600 dark:text-slate-400 text-sm">{t.schedule.subtitle}</p>
        </div>
        <button
          type="button"
          onClick={handleExportCalendar}
          className={`inline-flex items-center gap-2 px-4 py-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 text-gray-700 dark:text-slate-200 rounded-lg hover:border-primary/50 dark:hover:border-blue-400/50 hover:text-primary dark:hover:text-blue-400 transition-colors text-sm font-medium shadow-sm shrink-0 ${FOCUS_RING}`}
        >
          <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
          {t.schedule.export}
        </button>
      </div>

      {/* Daily Progress Summary */}
      <section
        aria-labelledby="schedule-progress-heading"
        className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-700 p-4 sm:p-5 shadow-sm"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2
              className={`w-4 h-4 shrink-0 ${
                totalBlocks > 0 && completedCount === totalBlocks
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-primary dark:text-blue-400'
              }`}
              aria-hidden="true"
            />
            <h2 id="schedule-progress-heading" className="text-sm font-bold text-gray-900 dark:text-white">
              {t.schedule.progressHeading}
            </h2>
          </div>
          <span
            data-testid="schedule-progress-count"
            className="text-sm font-semibold tabular-nums text-gray-700 dark:text-slate-200"
          >
            {progressSummaryText}
          </span>
        </div>

        <div
          role="progressbar"
          aria-label={t.schedule.progressAriaLabel}
          aria-valuenow={completedCount}
          aria-valuemin={0}
          aria-valuemax={totalBlocks}
          aria-valuetext={progressSummaryText}
          className="mt-3 h-2 w-full rounded-full bg-gray-100 dark:bg-slate-800 overflow-hidden"
        >
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              totalBlocks > 0 && completedCount === totalBlocks
                ? 'bg-emerald-500'
                : 'bg-primary'
            }`}
            style={{ width: `${progressPercent}%` }}
          />
        </div>

        {progressSaveFailed && (
          <div
            role="status"
            data-testid="schedule-progress-warning"
            className="mt-3 flex items-start justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{t.schedule.progressSaveWarning}</span>
            </div>
            <button
              type="button"
              onClick={() => setProgressSaveFailed(false)}
              aria-label={t.schedule.dismissWarning}
              title={t.schedule.dismissWarning}
              className={`p-0.5 rounded text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors shrink-0 ${FOCUS_RING}`}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}
      </section>

      {/* Today's Scheduled Interview Rounds */}
      <section
        aria-labelledby="todays-interviews-heading"
        className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-700 p-4 sm:p-5 shadow-sm space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <h2
            id="todays-interviews-heading"
            className="text-base font-bold text-gray-900 dark:text-white flex items-center gap-2"
          >
            <Calendar className="w-4 h-4 text-purple-600 dark:text-purple-400 shrink-0" aria-hidden="true" />
            <span>{t.schedule.todaysInterviews}</span>
          </h2>
          {!jobsLoading && !jobsError && totalInterviewsToday > 0 && (
            <span
              className={`text-xs font-semibold tabular-nums px-2 py-0.5 rounded-full ${INTERVIEW_ROUND_STATUS_THEME.scheduled.countBadge}`}
            >
              {totalInterviewsToday}
            </span>
          )}
        </div>

        {jobsLoading ? (
          <p role="status" className="text-sm text-gray-600 dark:text-slate-400 py-2">
            {t.schedule.interviewsLoading}
          </p>
        ) : jobsError ? (
          <div
            role="alert"
            className="rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50 dark:bg-red-900/20 p-3.5 text-sm text-red-700 dark:text-red-300 flex flex-wrap items-center justify-between gap-3"
          >
            <span>{t.schedule.interviewsLoadError}</span>
            {onRetryJobs && (
              <button
                type="button"
                onClick={onRetryJobs}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 text-sm font-medium hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors ${FOCUS_RING}`}
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                {t.schedule.retryInterviews}
              </button>
            )}
          </div>
        ) : totalInterviewsToday === 0 ? (
          <div
            data-testid="scheduled-interviews-empty"
            className="rounded-2xl border border-dashed border-gray-200 dark:border-slate-700 px-4 py-5 text-center text-sm text-gray-600 dark:text-slate-400"
          >
            {t.schedule.noInterviewsToday}
          </div>
        ) : (
          <div className="space-y-4">
            {timedInterviews.length > 0 && (
              <ul data-testid="scheduled-interviews-timed" className="space-y-2.5">
                {timedInterviews.map(item => renderInterviewRow(item, true))}
              </ul>
            )}

            {untimedInterviews.length > 0 && (
              <div
                data-testid="scheduled-interviews-untimed-section"
                className={timedInterviews.length > 0 ? 'pt-3 border-t border-gray-200 dark:border-slate-700' : ''}
              >
                <h3 className="text-xs font-semibold text-gray-600 dark:text-slate-400 mb-2">
                  {t.schedule.untimedInterviews}
                </h3>
                <ul data-testid="scheduled-interviews-untimed" className="space-y-2.5">
                  {untimedInterviews.map(item => renderInterviewRow(item, false))}
                </ul>
              </div>
            )}
          </div>
        )}
      </section>

      {/* Routine Blocks */}
      <section aria-labelledby="routine-blocks-heading" className="space-y-3">
        <h2 id="routine-blocks-heading" className="text-base font-bold text-gray-900 dark:text-white">
          {t.schedule.routineHeading}
        </h2>

        {focusSaveFailed && (
          <div
            role="status"
            data-testid="focus-timer-save-warning"
            className="flex items-start justify-between gap-2 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-900/30 px-3 py-2 text-xs text-amber-800 dark:text-amber-200"
          >
            <div className="flex items-start gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{t.schedule.focusTimer.saveWarning}</span>
            </div>
            <button
              type="button"
              onClick={dismissFocusSaveWarning}
              aria-label={t.schedule.dismissWarning}
              title={t.schedule.dismissWarning}
              className={`p-0.5 rounded text-amber-800 dark:text-amber-200 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors shrink-0 ${FOCUS_RING}`}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="space-y-3">
          {schedule.map(block => {
            const isActive = activeBlockId === block.id;
            const isDone = completedIds.has(block.id);
            const isFocusEligible = block.category !== 'Break';
            const blockFocusSession =
              isFocusEligible && focusSession?.blockId === block.id ? focusSession : null;
            const categoryTheme = CATEGORY_THEME[block.category] ?? APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH];
            const overlappingInterviews = getOverlappingInterviewsForBlock(timedInterviews, block);
            const overlapBadgeText = (
              overlappingInterviews.length === 1
                ? t.schedule.blockOverlapBadge
                : t.schedule.blockOverlapBadgePlural
            ).replace('{count}', String(overlappingInterviews.length));

            return (
              <div
                key={block.id}
                data-testid={`schedule-block-${block.id}`}
                data-active={isActive ? 'true' : 'false'}
                aria-current={isActive ? 'time' : undefined}
                className={`rounded-xl border p-4 sm:p-5 shadow-sm hover:shadow-md transition-all ${
                  isActive
                    ? 'border-primary dark:border-blue-400 ring-1 ring-primary/25 dark:ring-blue-400/25 bg-white dark:bg-slate-900'
                    : isDone
                    ? 'border-gray-200 dark:border-slate-700 bg-gray-50/80 dark:bg-slate-900/70'
                    : 'border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900'
                }`}
              >
                <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                  <div className="flex items-start gap-3 flex-1 min-w-0">
                    <div className="pt-0.5 shrink-0">
                      <input
                        type="checkbox"
                        id={`schedule-block-check-${block.id}`}
                        checked={isDone}
                        onChange={() => handleToggleBlock(block.id)}
                        aria-label={t.schedule.markBlockDone.replace('{title}', block.title)}
                        className={`h-5 w-5 rounded border-gray-300 dark:border-slate-600 text-primary accent-primary cursor-pointer ${FOCUS_RING}`}
                      />
                    </div>

                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center gap-2 mb-1.5">
                        <span className="text-xs font-medium tabular-nums text-gray-600 dark:text-slate-400">
                          {block.startTime} - {block.endTime}
                        </span>
                        <span
                          className={`text-xs font-medium px-2.5 py-0.5 rounded-full border ${categoryTheme.pill}`}
                        >
                          {t.categories[block.category]}
                        </span>
                        {isActive && (
                          <span
                            data-testid="active-block-badge"
                            className="text-xs font-semibold px-2.5 py-0.5 rounded-full border bg-primary/10 dark:bg-primary/20 border-primary/30 dark:border-blue-400/30 text-primary dark:text-blue-400"
                          >
                            {t.schedule.nowBadge}
                          </span>
                        )}
                        {overlappingInterviews.length > 0 && (
                          <span
                            data-testid={`block-overlap-badge-${block.id}`}
                            className={`inline-flex items-center gap-1 text-xs font-medium px-2.5 py-0.5 rounded-full border ${INTERVIEW_ROUND_STATUS_THEME.scheduled.pill}`}
                          >
                            <Calendar className="w-3 h-3 shrink-0" aria-hidden="true" />
                            {overlapBadgeText}
                          </span>
                        )}
                      </div>

                      <h3
                        id={`schedule-block-title-${block.id}`}
                        className={`text-base font-bold mb-1 flex items-center gap-2 [overflow-wrap:anywhere] ${
                          isDone
                            ? 'line-through text-gray-500 dark:text-slate-400'
                            : 'text-gray-900 dark:text-white'
                        }`}
                      >
                        <CategoryIcon category={block.category} />
                        <span>{block.title}</span>
                      </h3>
                      <p
                        className={`text-sm leading-relaxed max-w-prose ${
                          isDone ? 'text-gray-500 dark:text-slate-400' : 'text-gray-600 dark:text-slate-400'
                        }`}
                      >
                        {block.description}
                      </p>

                      {isFocusEligible && (
                        <div className="mt-3">
                          {!blockFocusSession ? (
                            <button
                              ref={el => {
                                startTimerButtonRefs.current[block.id] = el;
                              }}
                              type="button"
                              data-testid={`focus-timer-start-${block.id}`}
                              aria-describedby={`schedule-block-title-${block.id}`}
                              onClick={e => {
                                e.currentTarget.focus({ preventScroll: true });
                                handleRequestStartFocus(block.id);
                              }}
                              className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 text-sm font-medium hover:text-primary dark:hover:text-blue-400 hover:border-primary/40 dark:hover:border-blue-400/50 transition-colors shadow-sm ${FOCUS_RING}`}
                            >
                              <Timer className="w-4 h-4 shrink-0 text-primary dark:text-blue-400" aria-hidden="true" />
                              <span>{t.schedule.focusTimer.start}</span>
                              <span className="text-xs font-medium tabular-nums text-gray-500 dark:text-slate-400">
                                {t.schedule.focusTimer.durationBadge}
                              </span>
                            </button>
                          ) : blockFocusSession.status === 'completed' ? (
                            <div
                              data-testid="focus-timer-completed"
                              className="rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-900/20 p-3.5 space-y-2.5"
                            >
                              <div className="flex items-start justify-between gap-2">
                                <div
                                  role="status"
                                  aria-live="polite"
                                  aria-atomic="true"
                                  data-testid="focus-timer-completed-status"
                                  className="flex items-start gap-2.5 min-w-0"
                                >
                                  <CheckCircle2
                                    className="w-4 h-4 shrink-0 mt-0.5 text-emerald-700 dark:text-emerald-300"
                                    aria-hidden="true"
                                  />
                                  <div className="min-w-0 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-2">
                                      <span
                                        data-testid="focus-timer-display"
                                        className="text-sm font-bold tabular-nums text-emerald-800 dark:text-emerald-200"
                                      >
                                        00:00
                                      </span>
                                      <span className="text-xs font-medium px-2 py-0.5 rounded-full border bg-emerald-100/80 dark:bg-emerald-900/40 border-emerald-300 dark:border-emerald-700 text-emerald-800 dark:text-emerald-300">
                                        {t.schedule.focusTimer.completed}
                                      </span>
                                    </div>
                                    <p className="text-sm font-medium text-emerald-900 dark:text-emerald-100 [overflow-wrap:anywhere]">
                                      {t.schedule.focusTimer.completedMessage.replace('{title}', block.title)}
                                    </p>
                                    <p className="text-xs text-emerald-800/90 dark:text-emerald-200/90">
                                      {t.schedule.focusTimer.completedHint}
                                    </p>
                                  </div>
                                </div>
                                <button
                                  type="button"
                                  data-testid="focus-timer-dismiss"
                                  onClick={() => handleResetFocus(block.id)}
                                  aria-label={t.schedule.focusTimer.dismiss}
                                  title={t.schedule.focusTimer.dismiss}
                                  className={`p-1 -m-1 rounded-lg text-emerald-800 dark:text-emerald-200 hover:bg-emerald-100 dark:hover:bg-emerald-900/40 transition-colors shrink-0 ${FOCUS_RING}`}
                                >
                                  <X className="w-4 h-4" aria-hidden="true" />
                                </button>
                              </div>
                              <div className="flex flex-wrap items-center gap-2">
                                <button
                                  type="button"
                                  data-testid="focus-timer-restart"
                                  onClick={() => handleRestartFocus(block.id)}
                                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-blue-700 transition-colors shadow-sm ${FOCUS_RING}`}
                                >
                                  <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                  <span>{t.schedule.focusTimer.restart}</span>
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div
                              data-testid={`focus-timer-panel-${block.id}`}
                              data-status={blockFocusSession.status}
                              aria-label={t.schedule.focusTimer.regionLabel.replace('{title}', block.title)}
                              className={`rounded-lg border p-3 space-y-2.5 ${
                                blockFocusSession.status === 'running'
                                  ? 'border-primary/30 dark:border-blue-400/30 bg-primary/5 dark:bg-primary/10'
                                  : 'border-amber-200 dark:border-amber-800/70 bg-amber-50/70 dark:bg-amber-900/20'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2.5">
                                <div className="flex flex-wrap items-center gap-2 min-w-0">
                                  <Timer
                                    className={`w-4 h-4 shrink-0 ${
                                      blockFocusSession.status === 'running'
                                        ? 'text-primary dark:text-blue-400'
                                        : 'text-amber-700 dark:text-amber-300'
                                    }`}
                                    aria-hidden="true"
                                  />
                                  <span
                                    data-testid="focus-timer-display"
                                    aria-label={t.schedule.focusTimer.remainingLabel.replace(
                                      '{time}',
                                      formattedFocusRemaining
                                    )}
                                    className="text-base font-bold tabular-nums text-gray-900 dark:text-white"
                                  >
                                    {formattedFocusRemaining}
                                  </span>
                                  <span
                                    data-testid="focus-timer-status-badge"
                                    className={`text-xs font-medium px-2 py-0.5 rounded-full border ${
                                      blockFocusSession.status === 'running'
                                        ? 'bg-primary/10 dark:bg-primary/20 border-primary/30 dark:border-blue-400/30 text-primary dark:text-blue-400'
                                        : 'bg-amber-50 dark:bg-amber-900/30 border-amber-200 dark:border-amber-800 text-amber-800 dark:text-amber-300'
                                    }`}
                                  >
                                    {blockFocusSession.status === 'running'
                                      ? t.schedule.focusTimer.running
                                      : t.schedule.focusTimer.paused}
                                  </span>
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  <button
                                    ref={el => {
                                      primaryTimerButtonRefs.current[block.id] = el;
                                    }}
                                    type="button"
                                    data-testid={
                                      blockFocusSession.status === 'running'
                                        ? 'focus-timer-pause'
                                        : 'focus-timer-resume'
                                    }
                                    onClick={() =>
                                      blockFocusSession.status === 'running'
                                        ? handlePauseFocus()
                                        : handleResumeFocus()
                                    }
                                    className={
                                      blockFocusSession.status === 'running'
                                        ? `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 text-sm font-medium hover:border-primary/40 hover:text-primary dark:hover:text-blue-400 transition-colors shadow-sm ${FOCUS_RING}`
                                        : `inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-blue-700 transition-colors shadow-sm ${FOCUS_RING}`
                                    }
                                  >
                                    {blockFocusSession.status === 'running' ? (
                                      <>
                                        <Pause className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                        <span>{t.schedule.focusTimer.pause}</span>
                                      </>
                                    ) : (
                                      <>
                                        <Play className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                        <span>{t.schedule.focusTimer.resume}</span>
                                      </>
                                    )}
                                  </button>

                                  <button
                                    type="button"
                                    data-testid="focus-timer-reset"
                                    onClick={() => handleResetFocus(block.id)}
                                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 text-sm font-medium hover:border-red-300 dark:hover:border-red-700 hover:text-red-700 dark:hover:text-red-300 transition-colors shadow-sm ${FOCUS_RING}`}
                                  >
                                    <RotateCcw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                    <span>{t.schedule.focusTimer.reset}</span>
                                  </button>
                                </div>
                              </div>

                              <div
                                aria-hidden="true"
                                className="h-1.5 w-full rounded-full bg-gray-200/80 dark:bg-slate-800 overflow-hidden"
                              >
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${
                                    blockFocusSession.status === 'running' ? 'bg-primary' : 'bg-amber-500'
                                  }`}
                                  style={{ width: `${focusProgressPercent}%` }}
                                />
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {overlappingInterviews.length > 0 && (
                        <div
                          data-testid={`block-overlap-list-${block.id}`}
                          className="mt-3 rounded-lg border border-purple-200 dark:border-purple-800/60 bg-purple-50/70 dark:bg-purple-900/20 px-3 py-2 text-xs text-purple-800 dark:text-purple-200 space-y-1"
                        >
                          {overlappingInterviews.map(item => (
                            <div key={item.round.id} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                              <span className="font-semibold tabular-nums shrink-0">{item.formattedTime}</span>
                              <span className="flex items-center gap-2 min-w-0 font-medium">
                                <JobCompanyLogo job={item.job} />
                                <span className="min-w-0 [overflow-wrap:anywhere]">{item.job.company}</span>
                              </span>
                              <span className="text-purple-700/80 dark:text-purple-300/90 [overflow-wrap:anywhere]">
                                — {item.job.position}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {advice[block.id] && advice[block.id].error && (
                        <div
                          role="alert"
                          className="mt-4 p-4 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-900/50 animate-fadeIn"
                        >
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <h4 className="text-sm font-bold text-red-700 dark:text-red-300 flex items-center gap-2">
                              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {t.schedule.coachAdvice}
                            </h4>
                            <button
                              type="button"
                              onClick={() => handleDismissAdvice(block.id)}
                              aria-label={t.schedule.dismissAdvice}
                              title={t.schedule.dismissAdvice}
                              className={`p-1 -m-1 rounded-lg text-red-700 dark:text-red-300 hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors ${FOCUS_RING}`}
                            >
                              <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="text-sm text-red-700 dark:text-red-300 whitespace-pre-wrap leading-relaxed">
                            {t.schedule.coachAdviceFailed}
                          </div>
                          <button
                            type="button"
                            onClick={() => handleGetAdvice(block)}
                            disabled={Boolean(loadingIds[block.id])}
                            className={`mt-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 text-sm font-medium hover:bg-red-100 dark:hover:bg-red-900/40 transition-colors disabled:opacity-50 ${FOCUS_RING}`}
                          >
                            <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                            {t.schedule.coachAdviceErrorRetry}
                          </button>
                        </div>
                      )}

                      {advice[block.id] && !advice[block.id].error && (
                        <div className="mt-4 p-4 bg-primary/5 dark:bg-primary/10 rounded-lg border border-primary/20 dark:border-primary/30 animate-fadeIn">
                          <div className="flex items-start justify-between gap-2 mb-2">
                            <h4 className="text-sm font-bold text-primary dark:text-blue-400 flex items-center gap-2">
                              <Sparkles className="w-3.5 h-3.5 shrink-0" aria-hidden="true" /> {t.schedule.coachAdvice}
                            </h4>
                            <button
                              type="button"
                              onClick={() => handleDismissAdvice(block.id)}
                              aria-label={t.schedule.dismissAdvice}
                              title={t.schedule.dismissAdvice}
                              className={`p-1 -m-1 rounded-lg text-gray-600 dark:text-slate-300 hover:text-gray-800 dark:hover:text-white hover:bg-primary/10 dark:hover:bg-primary/20 transition-colors ${FOCUS_RING}`}
                            >
                              <X className="w-4 h-4" aria-hidden="true" />
                            </button>
                          </div>
                          <div className="text-sm text-gray-700 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                            {advice[block.id].text}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-row sm:flex-col gap-2 shrink-0 sm:self-start pl-8 sm:pl-0">
                    <button
                      type="button"
                      onClick={() => handleGoogleCalendar(block)}
                      className={`inline-flex items-center justify-center gap-2 px-3 py-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-slate-200 rounded-lg text-sm font-medium hover:text-primary dark:hover:text-blue-400 hover:border-primary/30 dark:hover:border-blue-400/50 transition-colors flex-1 sm:flex-none sm:w-auto ${FOCUS_RING}`}
                      title={t.schedule.addToCal}
                    >
                      <CalendarPlus className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>{t.schedule.addToCal}</span>
                    </button>

                    {block.category !== 'Break' && (
                      <button
                        type="button"
                        onClick={() => handleGetAdvice(block)}
                        disabled={Boolean(loadingIds[block.id])}
                        aria-label={t.schedule.aiCoach}
                        className={`inline-flex items-center justify-center gap-2 px-3 py-2 bg-white dark:bg-slate-800 border border-primary/40 dark:border-blue-400/40 text-primary dark:text-blue-400 rounded-lg text-sm font-medium hover:bg-primary/10 dark:hover:bg-primary/20 transition-colors disabled:opacity-50 flex-1 sm:flex-none sm:w-auto ${FOCUS_RING}`}
                      >
                        {loadingIds[block.id] ? (
                          <span className="animate-pulse">{t.schedule.thinking}</span>
                        ) : (
                          <>
                            <Sparkles className="w-4 h-4 shrink-0" aria-hidden="true" />
                            <span>{t.schedule.aiCoach}</span>
                          </>
                        )}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {viewingJob && (
        <JobModal
          initialData={viewingJob}
          language={language}
          mode="view"
          initialShowInterviews
          onSave={() => {}}
          onCancel={() => setViewingJobId(null)}
        />
      )}

      {pendingSwitchTargetBlock && activeFocusBlock && hasActiveFocusProgress(focusSession) && (
        <FocusSwitchConfirmModal
          language={language}
          currentBlockTitle={activeFocusBlock.title}
          targetBlockTitle={pendingSwitchTargetBlock.title}
          remainingDisplay={formattedFocusRemaining}
          onConfirm={handleConfirmSwitchFocus}
          onCancel={() => setPendingSwitchBlockId(null)}
        />
      )}
    </div>
  );
};
