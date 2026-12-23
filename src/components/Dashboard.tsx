import { JobCompanyLogo } from './JobCompanyLogo';
import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, Calendar, Info, X } from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  LabelList,
  Legend,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { ApplicationEvent, ApplicationStatus, Grain, JobApplication, Language, PeriodPreset } from '../types';
import { TRANSLATIONS } from '../constants';
import {
  buildActivitySeries,
  bucketLabel,
  computeCohortConversionRates,
  computePipelineSnapshotKpis,
  computeRejectionDepth,
  findEarliestDataDate,
  listJobActivities,
  listRejectionDepthJobs,
  RejectionDepthBucketKey,
  PeriodRange,
  resolvePeriod,
} from '../lib/analytics';
import { formatLocalDate, formatLocalizedDateOnly, getMillisecondsUntilNextLocalMidnight } from '../lib/date';
import { useActivity } from '../hooks/useActivity';
import { APPLICATION_STATUS_THEME, getTimelineEventTheme } from '../lib/statusTheme';
import { useTheme } from '../contexts/ThemeContext';
import { AnalyticsJobList, ActivityType } from './AnalyticsJobList';
import { JobModal } from './JobModal';

interface DashboardProps {
  jobs: JobApplication[];
  jobsLoading?: boolean;
  jobsError?: boolean;
  events: ApplicationEvent[];
  eventsLoading: boolean;
  eventsError: boolean;
  language: Language;
}

type KpiKey = 'activePipeline' | 'activeInterviews' | 'interviewRate' | 'offerRate';
type CohortDrilldownTab = 'matched' | 'cohort';

const PERIOD_PRESETS: PeriodPreset[] = [
  'this_week',
  'last_4_weeks',
  'last_8_weeks',
  'last_3_months',
  'this_year',
  'all_time',
  'custom',
];

const GRAINS: Grain[] = ['day', 'week', 'month'];

const ALL_STATUSES: ApplicationStatus[] = [
  ApplicationStatus.RESEARCH,
  ApplicationStatus.TO_APPLY,
  ApplicationStatus.APPLIED,
  ApplicationStatus.INTERVIEW,
  ApplicationStatus.OFFER,
  ApplicationStatus.REJECTED,
];

const getInitialCustomRange = (): PeriodRange => resolvePeriod('last_8_weeks', null, new Date());

const focusRing = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';
const scopeBadgeClass = 'inline-flex items-center rounded-full border border-gray-200 dark:border-slate-700 bg-gray-100 dark:bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap';

interface ActivityTotals {
  added: number;
  applied: number;
  rejected: number;
  interviews: number;
}

const formatRate = (rate: number | undefined, language: Language): string => {
  if (rate === undefined) return '—';
  const formatted = new Intl.NumberFormat(language === 'de' ? 'de-DE' : 'en-US', {
    maximumFractionDigits: 1,
  }).format(rate);
  return language === 'de' ? `${formatted} %` : `${formatted}%`;
};

const interpolate = (template: string, values: Record<string, string | number>): string =>
  Object.entries(values).reduce(
    (result, [key, value]) => result.replace(`{${key}}`, String(value)),
    template
  );

export const Dashboard: React.FC<DashboardProps> = ({
  jobs,
  jobsLoading = false,
  jobsError = false,
  events,
  eventsLoading,
  eventsError,
  language,
}) => {
  const t = TRANSLATIONS[language];
  const { theme } = useTheme();
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>('last_8_weeks');
  const [grain, setGrain] = useState<Grain>('week');
  const [customRange, setCustomRange] = useState<PeriodRange>(getInitialCustomRange);
  const [today, setToday] = useState(() => new Date());
  const [activeKpi, setActiveKpi] = useState<KpiKey | null>(null);
  const [cohortDrilldownTab, setCohortDrilldownTab] = useState<CohortDrilldownTab>('matched');
  const [activityFilter, setActivityFilter] = useState<ActivityType | null>(null);
  const [rejectionDepthFilter, setRejectionDepthFilter] = useState<RejectionDepthBucketKey | null>(null);
  const [viewingJob, setViewingJob] = useState<JobApplication | null>(null);

  useEffect(() => {
    const now = new Date();
    const timeout = window.setTimeout(
      () => setToday(new Date()),
      getMillisecondsUntilNextLocalMidnight(now)
    );

    return () => window.clearTimeout(timeout);
  }, [today]);

  const jobsById = useMemo(
    () => new Map(jobs.map(job => [job.id, job])),
    [jobs]
  );

  const snapshotKpis = useMemo(
    () => computePipelineSnapshotKpis(jobs),
    [jobs]
  );

  // All 6 statuses are always shown in canonical order, including 0-count statuses.
  const funnelData = useMemo(
    () => ALL_STATUSES.map(status => ({
      status,
      name: t.board.status[status],
      count: jobs.filter(job => job.status === status).length,
    })),
    [jobs, t.board.status]
  );
  const maxFunnelCount = useMemo(
    () => funnelData.reduce((max, entry) => Math.max(max, entry.count), 0),
    [funnelData]
  );

  const earliestDataDate = useMemo(
    () => findEarliestDataDate(events, jobs),
    [events, jobs]
  );
  const selectedPeriod = useMemo(
    () => resolvePeriod(
      periodPreset,
      periodPreset === 'custom' ? customRange : null,
      today,
      earliestDataDate
    ),
    [periodPreset, customRange, today, earliestDataDate]
  );
  const customRangeIsInvalid = periodPreset === 'custom' && (
    !customRange.from ||
    !customRange.to ||
    customRange.from > customRange.to
  );
  const analyticsPeriod = customRangeIsInvalid
    ? { from: '', to: '' }
    : selectedPeriod;

  const cohortKpis = useMemo(
    () => computeCohortConversionRates(events, jobs, analyticsPeriod, today),
    [events, jobs, analyticsPeriod.from, analyticsPeriod.to, today]
  );

  const activitySeries = useMemo(
    () => buildActivitySeries(events, jobs, analyticsPeriod, grain),
    [events, jobs, analyticsPeriod.from, analyticsPeriod.to, grain]
  );
  const chartData = useMemo(
    () => activitySeries.map(bucket => ({
      ...bucket,
      label: bucketLabel(bucket.bucket, grain, language),
    })),
    [activitySeries, grain, language]
  );
  const activityTotals = useMemo<ActivityTotals>(() => activitySeries.reduce<ActivityTotals>((totals, bucket) => ({
    added: totals.added + bucket.added,
    applied: totals.applied + bucket.applied,
    rejected: totals.rejected + bucket.rejected,
    interviews: totals.interviews + bucket.interviews,
  }), { added: 0, applied: 0, rejected: 0, interviews: 0 }), [activitySeries]);
  const rejectionDepth = useMemo(
    () => computeRejectionDepth(events, jobs, analyticsPeriod),
    [events, jobs, analyticsPeriod.from, analyticsPeriod.to]
  );
  const rejectionTotal = rejectionDepth.zero + rejectionDepth.one + rejectionDepth.two + rejectionDepth.threePlus;
  const jobActivities = useMemo(
    () => listJobActivities(events, jobs, analyticsPeriod),
    [events, jobs, analyticsPeriod.from, analyticsPeriod.to]
  );
  const filteredRejectionJobs = useMemo(
    () => rejectionDepthFilter
      ? listRejectionDepthJobs(events, jobs, analyticsPeriod, rejectionDepthFilter)
      : [],
    [events, jobs, analyticsPeriod.from, analyticsPeriod.to, rejectionDepthFilter]
  );

  const chartTextColor = theme === 'dark' ? '#94a3b8' : '#6b7280';
  const chartValueColor = theme === 'dark' ? '#f8fafc' : '#111827';
  const chartGridColor = theme === 'dark' ? '#334155' : '#e5e7eb';
  const chartTooltipStyle = {
    borderRadius: '8px',
    border: `1px solid ${theme === 'dark' ? '#334155' : '#e5e7eb'}`,
    backgroundColor: theme === 'dark' ? '#1e293b' : '#ffffff',
    color: theme === 'dark' ? '#f8fafc' : '#111827',
    boxShadow: '0 4px 6px -1px rgba(0, 0, 0, 0.1)',
  };

  const { history, now: activityNow } = useActivity(jobs, events);
  const todayKey = formatLocalDate(activityNow);
  const recentTransitions = useMemo(
    () => history.filter(item => item.date <= todayKey).slice(0, 5),
    [history, todayKey]
  );

  const periodPresetLabels: Record<PeriodPreset, string> = {
    this_week: t.dashboard.periodPresets.thisWeek,
    last_4_weeks: t.dashboard.periodPresets.last4Weeks,
    last_8_weeks: t.dashboard.periodPresets.last8Weeks,
    last_3_months: t.dashboard.periodPresets.last3Months,
    this_year: t.dashboard.periodPresets.thisYear,
    all_time: t.dashboard.periodPresets.allTime,
    custom: t.dashboard.periodPresets.custom,
  };
  const grainLabels: Record<Grain, string> = {
    day: t.dashboard.day,
    week: t.dashboard.week,
    month: t.dashboard.month,
  };

  const resolvedRangeLabel = !customRangeIsInvalid && analyticsPeriod.from && analyticsPeriod.to
    ? `${formatLocalizedDateOnly(analyticsPeriod.from, language)} – ${formatLocalizedDateOnly(analyticsPeriod.to, language)}`
    : '';

  const updateCustomRange = (part: keyof PeriodRange, value: string) => {
    setCustomRange(previous => ({ ...previous, [part]: value }));
  };

  const toggleKpi = (key: KpiKey) => {
    if (activeKpi === key) {
      setActiveKpi(null);
      return;
    }
    setActiveKpi(key);
    setCohortDrilldownTab('matched');
  };

  const activeKpiDetails = useMemo(() => {
    if (!activeKpi) return null;

    const resolveJobs = (ids: string[]) =>
      ids.map(id => jobsById.get(id)).filter((job): job is JobApplication => Boolean(job));

    if (activeKpi === 'activePipeline') {
      const matchedJobs = resolveJobs(snapshotKpis.activePipeline.jobIds);
      return {
        title: t.dashboard.active,
        scopeLabel: t.dashboard.scopeCurrent,
        description: interpolate(t.dashboard.kpiDrilldown.activePipelineDesc, { count: matchedJobs.length }),
        jobs: matchedJobs,
        loading: jobsLoading,
        error: jobsError,
        isRate: false,
        emptyMessage: t.dashboard.kpiDrilldown.emptySnapshot,
        matchedCount: matchedJobs.length,
        cohortCount: matchedJobs.length,
      };
    }

    if (activeKpi === 'activeInterviews') {
      const matchedJobs = resolveJobs(snapshotKpis.activeInterviews.jobIds);
      return {
        title: t.dashboard.activeInterviews,
        scopeLabel: t.dashboard.scopeCurrent,
        description: interpolate(t.dashboard.kpiDrilldown.activeInterviewsDesc, { count: matchedJobs.length }),
        jobs: matchedJobs,
        loading: jobsLoading,
        error: jobsError,
        isRate: false,
        emptyMessage: t.dashboard.kpiDrilldown.emptySnapshot,
        matchedCount: matchedJobs.length,
        cohortCount: matchedJobs.length,
      };
    }

    const metric = activeKpi === 'interviewRate' ? cohortKpis.interviewRate : cohortKpis.offerRate;
    const isInterview = activeKpi === 'interviewRate';
    const showingCohort = cohortDrilldownTab === 'cohort';
    const selectedIds = showingCohort ? metric.cohortJobIds : metric.numeratorJobIds;
    const matchedJobs = resolveJobs(selectedIds);
    const descriptionTemplate = isInterview
      ? (showingCohort ? t.dashboard.kpiDrilldown.interviewRateCohortDesc : t.dashboard.kpiDrilldown.interviewRateMatchedDesc)
      : (showingCohort ? t.dashboard.kpiDrilldown.offerRateCohortDesc : t.dashboard.kpiDrilldown.offerRateMatchedDesc);
    const emptyMessage = metric.denominator === 0
      ? t.dashboard.kpiDrilldown.emptyNoSubmissions
      : interpolate(t.dashboard.kpiDrilldown.emptyNoOutcomes, { denominator: metric.denominator });

    return {
      title: isInterview ? t.dashboard.interviewRate : t.dashboard.offerRate,
      scopeLabel: t.dashboard.scopeCohort,
      description: interpolate(descriptionTemplate, {
        numerator: metric.numerator,
        denominator: metric.denominator,
      }),
      jobs: matchedJobs,
      loading: eventsLoading,
      error: eventsError,
      isRate: true,
      emptyMessage,
      matchedCount: metric.numerator,
      cohortCount: metric.denominator,
    };
  }, [
    activeKpi,
    cohortDrilldownTab,
    cohortKpis,
    eventsError,
    eventsLoading,
    jobsById,
    jobsError,
    jobsLoading,
    snapshotKpis,
    t.dashboard,
  ]);

  const activityFilterLabels: Record<ActivityType, string> = {
    added: t.dashboard.added,
    applied: t.dashboard.applied,
    rejected: t.dashboard.rejected,
    interviews: t.dashboard.interviewsSeries,
  };

  return (
    <div className="space-y-6 animate-fadeIn">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{t.dashboard.title}</h1>
        <p className="text-gray-600 dark:text-slate-400 text-sm">{t.dashboard.subtitle}</p>
      </div>

      {/* Shared Selected Period & Grain Controls Bar */}
      <section
        data-testid="analytics-controls"
        aria-label={t.dashboard.period}
        className="bg-white dark:bg-slate-900 p-4 md:p-5 rounded-xl border border-gray-200 dark:border-slate-700 space-y-3 transition-colors"
      >
        <div className="flex flex-col lg:flex-row lg:items-end gap-4">
          <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-end gap-3">
            <label className="flex-1 min-w-[180px]">
              <span className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1">
                {t.dashboard.period}
              </span>
              <select
                aria-label={t.dashboard.period}
                data-testid="analytics-period"
                value={periodPreset}
                onChange={event => setPeriodPreset(event.target.value as PeriodPreset)}
                className={`w-full p-2 border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-white rounded-lg text-sm ${focusRing}`}
              >
                {PERIOD_PRESETS.map(preset => (
                  <option key={preset} value={preset}>{periodPresetLabels[preset]}</option>
                ))}
              </select>
            </label>

            {periodPreset === 'custom' && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 flex-1 min-w-0">
                <label className="min-w-0">
                  <span className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1">{t.dashboard.from}</span>
                  <input
                    aria-label={t.dashboard.from}
                    type="date"
                    value={customRange.from}
                    onChange={event => updateCustomRange('from', event.target.value)}
                    className={`w-full p-2 border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-white rounded-lg text-sm ${focusRing}`}
                  />
                </label>
                <label className="min-w-0">
                  <span className="block text-xs font-medium text-gray-600 dark:text-slate-400 mb-1">{t.dashboard.to}</span>
                  <input
                    aria-label={t.dashboard.to}
                    type="date"
                    value={customRange.to}
                    onChange={event => updateCustomRange('to', event.target.value)}
                    className={`w-full p-2 border border-gray-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-gray-900 dark:text-white rounded-lg text-sm ${focusRing}`}
                  />
                </label>
              </div>
            )}

            {resolvedRangeLabel && (
              <p
                data-testid="analytics-date-range"
                className="text-xs font-medium tabular-nums text-gray-600 dark:text-slate-300 bg-gray-50 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg px-3 py-2.5 whitespace-nowrap self-start sm:self-end"
              >
                {resolvedRangeLabel}
              </p>
            )}
          </div>

          <div className="flex flex-col items-start lg:items-end gap-1 shrink-0">
            <span className="text-xs font-medium text-gray-600 dark:text-slate-400">
              {t.dashboard.grain} <span className="text-gray-500 dark:text-slate-500">· {t.dashboard.grainHint}</span>
            </span>
            <div
              role="group"
              aria-label={t.dashboard.grain}
              className="flex rounded-lg bg-gray-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-1"
            >
              {GRAINS.map(option => (
                <button
                  key={option}
                  type="button"
                  data-testid={`analytics-grain-${option}`}
                  aria-pressed={grain === option}
                  onClick={() => setGrain(option)}
                  className={`px-3 py-1.5 rounded-md text-sm font-medium transition-colors ${focusRing} ${
                    grain === option
                      ? 'bg-primary text-white shadow-sm'
                      : 'text-gray-700 dark:text-slate-300 hover:bg-gray-200/70 dark:hover:bg-slate-700'
                  }`}
                >
                  {grainLabels[option]}
                </button>
              ))}
            </div>
          </div>
        </div>

        {customRangeIsInvalid && (
          <p className="text-sm text-red-600 dark:text-red-400" role="alert">
            {t.dashboard.invalidDateRange}
          </p>
        )}

        <p className="text-xs text-gray-600 dark:text-slate-400 leading-relaxed" data-testid="analytics-scope-hint">
          {t.dashboard.controlsScopeHint}
        </p>
      </section>

      {/* Top KPI Strip: 4 Equal Cards */}
      <div className="space-y-3">
        <div
          data-testid="kpi-strip"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-stretch"
        >
          {/* KPI 1: Active Pipeline (Current Snapshot) */}
          <button
            type="button"
            data-testid="kpi-active-pipeline"
            aria-pressed={activeKpi === 'activePipeline'}
            onClick={() => toggleKpi('activePipeline')}
            className={`h-full w-full text-left flex flex-col justify-between gap-3 p-4 rounded-xl border transition-all ${focusRing} ${
              activeKpi === 'activePipeline'
                ? 'border-primary dark:border-primary bg-primary/10 dark:bg-primary/20 ring-1 ring-primary shadow-sm'
                : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 shadow-sm hover:shadow-md hover:border-primary/40 dark:hover:border-primary/40'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm font-semibold text-gray-800 dark:text-slate-100">
                {t.dashboard.active}
              </span>
              <span className={scopeBadgeClass}>{t.dashboard.scopeCurrent}</span>
            </div>
            <div>
              <p
                data-testid="kpi-active-pipeline-value"
                className="text-2xl font-bold tabular-nums text-gray-900 dark:text-white"
              >
                {jobsLoading ? '…' : jobsError ? '—' : snapshotKpis.activePipeline.count}
              </p>
              <p className="text-xs text-gray-600 dark:text-slate-400 mt-1">
                {jobsError ? t.dashboard.jobsError : t.dashboard.activePipelineHint}
              </p>
            </div>
          </button>

          {/* KPI 2: Active Interviews (Current Snapshot) */}
          <button
            type="button"
            data-testid="kpi-active-interviews"
            aria-pressed={activeKpi === 'activeInterviews'}
            onClick={() => toggleKpi('activeInterviews')}
            className={`h-full w-full text-left flex flex-col justify-between gap-3 p-4 rounded-xl border transition-all ${focusRing} ${
              activeKpi === 'activeInterviews'
                ? 'border-primary dark:border-primary bg-primary/10 dark:bg-primary/20 ring-1 ring-primary shadow-sm'
                : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 shadow-sm hover:shadow-md hover:border-primary/40 dark:hover:border-primary/40'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm font-semibold text-gray-800 dark:text-slate-100">
                {t.dashboard.activeInterviews}
              </span>
              <span className={scopeBadgeClass}>{t.dashboard.scopeCurrent}</span>
            </div>
            <div>
              <p
                data-testid="kpi-active-interviews-value"
                className={`text-2xl font-bold tabular-nums ${APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW].text}`}
              >
                {jobsLoading ? '…' : jobsError ? '—' : snapshotKpis.activeInterviews.count}
              </p>
              <p className="text-xs text-gray-600 dark:text-slate-400 mt-1">
                {jobsError ? t.dashboard.jobsError : t.dashboard.activeInterviewsHint}
              </p>
            </div>
          </button>

          {/* KPI 3: Interview Rate (Selected Period Cohort) */}
          <button
            type="button"
            data-testid="kpi-interview-rate"
            aria-pressed={activeKpi === 'interviewRate'}
            onClick={() => toggleKpi('interviewRate')}
            className={`h-full w-full text-left flex flex-col justify-between gap-3 p-4 rounded-xl border transition-all ${focusRing} ${
              activeKpi === 'interviewRate'
                ? 'border-primary dark:border-primary bg-primary/10 dark:bg-primary/20 ring-1 ring-primary shadow-sm'
                : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 shadow-sm hover:shadow-md hover:border-primary/40 dark:hover:border-primary/40'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm font-semibold text-gray-800 dark:text-slate-100">
                {t.dashboard.interviewRate}
              </span>
              <span className={scopeBadgeClass}>{t.dashboard.scopeCohort}</span>
            </div>
            <div>
              <div className="flex items-baseline gap-2 flex-wrap">
                <p
                  data-testid="kpi-interview-rate-value"
                  className={`text-2xl font-bold tabular-nums ${
                    !eventsLoading && !eventsError && cohortKpis.interviewRate.rate !== undefined
                      ? APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW].text
                      : 'text-gray-500 dark:text-slate-400'
                  }`}
                >
                  {eventsLoading ? '…' : eventsError ? '—' : formatRate(cohortKpis.interviewRate.rate, language)}
                </p>
                {!eventsLoading && !eventsError && cohortKpis.interviewRate.hasIncompleteBackfilledHistory && (
                  <span
                    data-testid="kpi-interview-rate-legacy-badge"
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].pill}`}
                  >
                    {t.dashboard.incompleteHistoryBadge}
                  </span>
                )}
              </div>
              <p
                data-testid="kpi-interview-rate-ratio"
                className="text-xs text-gray-600 dark:text-slate-400 mt-1 tabular-nums"
              >
                {eventsLoading
                  ? t.dashboard.loadingAnalytics
                  : eventsError
                    ? t.dashboard.analyticsError
                    : cohortKpis.interviewRate.denominator === 0
                      ? `0 / 0 · ${t.dashboard.noSubmissionsInPeriod}`
                      : interpolate(t.dashboard.cohortSubmissions, {
                          numerator: cohortKpis.interviewRate.numerator,
                          denominator: cohortKpis.interviewRate.denominator,
                        })}
              </p>
            </div>
          </button>

          {/* KPI 4: Offer Rate (Selected Period Cohort) */}
          <button
            type="button"
            data-testid="kpi-offer-rate"
            aria-pressed={activeKpi === 'offerRate'}
            onClick={() => toggleKpi('offerRate')}
            className={`h-full w-full text-left flex flex-col justify-between gap-3 p-4 rounded-xl border transition-all ${focusRing} ${
              activeKpi === 'offerRate'
                ? 'border-primary dark:border-primary bg-primary/10 dark:bg-primary/20 ring-1 ring-primary shadow-sm'
                : 'bg-white dark:bg-slate-900 border-gray-200 dark:border-slate-700 shadow-sm hover:shadow-md hover:border-primary/40 dark:hover:border-primary/40'
            }`}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="text-sm font-semibold text-gray-800 dark:text-slate-100">
                {t.dashboard.offerRate}
              </span>
              <span className={scopeBadgeClass}>{t.dashboard.scopeCohort}</span>
            </div>
            <div>
              <div className="flex items-baseline gap-2 flex-wrap">
                <p
                  data-testid="kpi-offer-rate-value"
                  className={`text-2xl font-bold tabular-nums ${
                    !eventsLoading && !eventsError && cohortKpis.offerRate.rate !== undefined
                      ? APPLICATION_STATUS_THEME[ApplicationStatus.OFFER].text
                      : 'text-gray-500 dark:text-slate-400'
                  }`}
                >
                  {eventsLoading ? '…' : eventsError ? '—' : formatRate(cohortKpis.offerRate.rate, language)}
                </p>
                {!eventsLoading && !eventsError && cohortKpis.offerRate.hasIncompleteBackfilledHistory && (
                  <span
                    data-testid="kpi-offer-rate-legacy-badge"
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].pill}`}
                  >
                    {t.dashboard.incompleteHistoryBadge}
                  </span>
                )}
              </div>
              <p
                data-testid="kpi-offer-rate-ratio"
                className="text-xs text-gray-600 dark:text-slate-400 mt-1 tabular-nums"
              >
                {eventsLoading
                  ? t.dashboard.loadingAnalytics
                  : eventsError
                    ? t.dashboard.analyticsError
                    : cohortKpis.offerRate.denominator === 0
                      ? `0 / 0 · ${t.dashboard.noSubmissionsInPeriod}`
                      : interpolate(t.dashboard.cohortSubmissions, {
                          numerator: cohortKpis.offerRate.numerator,
                          denominator: cohortKpis.offerRate.denominator,
                        })}
              </p>
            </div>
          </button>
        </div>

        <div className="space-y-2">
          <p data-testid="kpi-maturing-note" className="text-xs text-gray-600 dark:text-slate-400 flex items-start gap-1.5">
            <Info size={14} className="shrink-0 mt-0.5 text-gray-500 dark:text-slate-400" aria-hidden="true" />
            <span>{t.dashboard.maturingCohortHint}</span>
          </p>
          {!eventsLoading && !eventsError && cohortKpis.hasIncompleteBackfilledHistory && (
            <p
              data-testid="kpi-legacy-history-note"
              className={`text-xs rounded-lg border px-3 py-2 ${APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].pill}`}
            >
              {t.dashboard.incompleteHistoryHint}
            </p>
          )}
        </div>

        {/* KPI Drill-down Panel (outside the 4-card strip so cards keep equal height) */}
        {activeKpiDetails && (
          <section
            data-testid="kpi-drilldown"
            aria-label={activeKpiDetails.title}
            className="bg-white dark:bg-slate-900 p-4 md:p-5 rounded-xl border border-gray-200 dark:border-slate-700 space-y-3 transition-colors"
          >
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-bold text-gray-900 dark:text-white">{activeKpiDetails.title}</h3>
                  <span className={scopeBadgeClass}>{activeKpiDetails.scopeLabel}</span>
                </div>
                <p data-testid="kpi-drilldown-description" className="text-xs text-gray-600 dark:text-slate-400">
                  {activeKpiDetails.description}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {activeKpiDetails.isRate && !activeKpiDetails.loading && !activeKpiDetails.error && activeKpiDetails.cohortCount > 0 && (
                  <div
                    role="group"
                    aria-label={activeKpiDetails.title}
                    className="flex rounded-lg bg-gray-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-0.5"
                  >
                    <button
                      type="button"
                      data-testid="kpi-drilldown-tab-matched"
                      aria-pressed={cohortDrilldownTab === 'matched'}
                      onClick={() => setCohortDrilldownTab('matched')}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${focusRing} ${
                        cohortDrilldownTab === 'matched'
                          ? 'bg-primary text-white'
                          : 'text-gray-700 dark:text-slate-300 hover:bg-gray-200/70 dark:hover:bg-slate-700'
                      }`}
                    >
                      {interpolate(t.dashboard.kpiDrilldown.tabMatched, { count: activeKpiDetails.matchedCount })}
                    </button>
                    <button
                      type="button"
                      data-testid="kpi-drilldown-tab-cohort"
                      aria-pressed={cohortDrilldownTab === 'cohort'}
                      onClick={() => setCohortDrilldownTab('cohort')}
                      className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${focusRing} ${
                        cohortDrilldownTab === 'cohort'
                          ? 'bg-primary text-white'
                          : 'text-gray-700 dark:text-slate-300 hover:bg-gray-200/70 dark:hover:bg-slate-700'
                      }`}
                    >
                      {interpolate(t.dashboard.kpiDrilldown.tabCohort, { count: activeKpiDetails.cohortCount })}
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  data-testid="kpi-drilldown-close"
                  aria-label={t.dashboard.kpiDrilldown.closeList}
                  onClick={() => setActiveKpi(null)}
                  className={`p-1.5 rounded-lg text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-800 hover:text-gray-800 dark:hover:text-white transition-colors ${focusRing}`}
                >
                  <X size={16} />
                </button>
              </div>
            </div>

            {activeKpiDetails.loading ? (
              <p role="status" className="text-sm text-gray-600 dark:text-slate-400">
                {activeKpiDetails.isRate ? t.dashboard.loadingAnalytics : t.dashboard.loadingJobs}
              </p>
            ) : activeKpiDetails.error ? (
              <p role="alert" className="text-sm text-red-600 dark:text-red-400">
                {activeKpiDetails.isRate ? t.dashboard.analyticsError : t.dashboard.jobsError}
              </p>
            ) : activeKpiDetails.jobs.length === 0 ? (
              <p data-testid="kpi-drilldown-empty" className="text-sm text-gray-600 dark:text-slate-400">
                {activeKpiDetails.emptyMessage}
              </p>
            ) : (
              <ul
                data-testid="kpi-drilldown-list"
                className="space-y-2 max-h-72 overflow-y-auto custom-scrollbar"
              >
                {activeKpiDetails.jobs.map(job => (
                  <li key={job.id}>
                    <button
                      type="button"
                      data-testid="kpi-drilldown-row"
                      onClick={event => {
                        event.currentTarget.focus({ preventScroll: true });
                        setViewingJob(job);
                      }}
                      className={`w-full flex items-center gap-3 text-left p-2.5 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/60 hover:border-primary/40 dark:hover:border-primary/40 hover:bg-white dark:hover:bg-slate-800 transition-colors ${focusRing}`}
                    >
                      <div className="flex-1 min-w-0">
                        <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                          {job.position}
                        </p>
                        <p className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-400">
                          <JobCompanyLogo job={job} />
                          <span className="truncate">{job.company}</span>
                        </p>
                      </div>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-xs font-medium shrink-0 ${APPLICATION_STATUS_THEME[job.status].pill}`}
                      >
                        {t.board.status[job.status]}
                      </span>
                      <span className="text-xs tabular-nums text-gray-600 dark:text-slate-400 shrink-0 hidden sm:inline">
                        {formatLocalizedDateOnly(job.lastUpdated, language) || job.lastUpdated}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>

      {/* Equal-Height Bento Row 1: Pipeline Distribution & Application Activity */}
      <div className="space-y-4">
        <div
          data-testid="analytics-primary-row"
          className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch"
        >
          {/* Left: Pipeline Distribution (All 6 Current Statuses) */}
          <section
            data-testid="funnel-chart"
            aria-labelledby="pipeline-distribution-title"
            className="bg-white dark:bg-slate-900 p-4 md:p-6 rounded-xl border border-gray-200 dark:border-slate-700 flex flex-col transition-colors"
          >
            <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
              <div>
                <h2 id="pipeline-distribution-title" className="text-lg font-bold text-gray-900 dark:text-white">
                  {t.dashboard.funnel}
                </h2>
                <p className="text-xs text-gray-600 dark:text-slate-400 mt-0.5">
                  {t.dashboard.funnelSubtitle}
                </p>
              </div>
              <span className={scopeBadgeClass}>{t.dashboard.scopeCurrent}</span>
            </div>

            {jobsLoading ? (
              <div className="flex-1 min-h-[260px] flex items-center justify-center text-sm text-gray-600 dark:text-slate-400" role="status">
                {t.dashboard.loadingJobs}
              </div>
            ) : jobsError ? (
              <div className="flex-1 min-h-[260px] flex items-center justify-center text-sm text-red-600 dark:text-red-400" role="alert">
                {t.dashboard.jobsError}
              </div>
            ) : (
              <div className="flex-1 flex flex-col justify-center">
                <div className="h-[260px] w-full">
                  <ResponsiveContainer width="100%" height={260}>
                    <BarChart
                      data={funnelData}
                      layout="vertical"
                      margin={{ top: 6, right: 48, left: 4, bottom: 6 }}
                    >
                      <CartesianGrid strokeDasharray="3 3" horizontal={true} vertical={false} stroke={chartGridColor} />
                      <XAxis type="number" hide domain={[0, maxFunnelCount > 0 ? maxFunnelCount : 1]} />
                      <YAxis
                        dataKey="name"
                        type="category"
                        width={108}
                        interval={0}
                        axisLine={false}
                        tickLine={false}
                        tick={{ fontSize: 12, fill: chartTextColor }}
                      />
                      <Tooltip
                        cursor={{ fill: theme === 'dark' ? 'rgba(148, 163, 184, 0.08)' : 'rgba(15, 23, 42, 0.04)' }}
                        contentStyle={chartTooltipStyle}
                        itemStyle={{ color: theme === 'dark' ? '#f8fafc' : '#111827' }}
                        labelStyle={{ color: chartTextColor, fontWeight: 600 }}
                      />
                      <Bar
                        dataKey="count"
                        name={t.dashboard.funnelCountLabel}
                        radius={[0, 4, 4, 0]}
                        barSize={22}
                        minPointSize={(value) => (value && value > 0 ? 6 : 0)}
                        isAnimationActive={false}
                      >
                        {funnelData.map(entry => (
                          <Cell key={entry.status} fill={APPLICATION_STATUS_THEME[entry.status].chartHex} />
                        ))}
                        <LabelList
                          dataKey="count"
                          position="right"
                          offset={8}
                          fill={chartValueColor}
                          fontSize={12}
                          fontWeight={600}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                </div>
                {jobs.length === 0 && (
                  <p data-testid="funnel-empty" className="text-xs text-gray-600 dark:text-slate-400 mt-2">
                    {t.dashboard.funnelEmpty}
                  </p>
                )}
              </div>
            )}
          </section>

          {/* Right: Application Activity (Selected Period + Grain) */}
          <section
            className="bg-white dark:bg-slate-900 p-4 md:p-6 rounded-xl border border-gray-200 dark:border-slate-700 flex flex-col transition-colors"
            aria-labelledby="activity-title"
          >
            <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
              <h2 id="activity-title" className="text-lg font-bold text-gray-900 dark:text-white">
                {t.dashboard.analyticsTitle}
              </h2>
              <span className={scopeBadgeClass}>{t.dashboard.scopePeriod}</span>
            </div>

            <div className="mb-4">
              <p className="text-xs font-medium text-gray-600 dark:text-slate-400 mb-2">
                {t.dashboard.periodTotals}
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" aria-label={t.dashboard.periodTotals}>
                {([
                  { key: 'added', label: t.dashboard.added, value: activityTotals.added, color: APPLICATION_STATUS_THEME[ApplicationStatus.TO_APPLY].text },
                  { key: 'applied', label: t.dashboard.applied, value: activityTotals.applied, color: APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].text },
                  { key: 'rejected', label: t.dashboard.rejected, value: activityTotals.rejected, color: APPLICATION_STATUS_THEME[ApplicationStatus.REJECTED].text },
                  { key: 'interviews', label: t.dashboard.interviewsSeries, value: activityTotals.interviews, color: APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW].text },
                ] as { key: ActivityType; label: string; value: number; color: string }[]).map(total => {
                  const isActive = activityFilter === total.key;
                  return (
                    <button
                      key={total.key}
                      type="button"
                      data-testid={`analytics-total-${total.key}`}
                      aria-pressed={isActive}
                      onClick={() => setActivityFilter(isActive ? null : total.key)}
                      className={`rounded-lg border px-3 py-2 text-left transition-colors ${focusRing} ${
                        isActive
                          ? 'border-primary dark:border-primary bg-primary/10 dark:bg-primary/20 ring-1 ring-primary'
                          : 'border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/60 hover:bg-gray-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <p className="text-xs text-gray-600 dark:text-slate-400 truncate">{total.label}</p>
                      <p className={`text-xl font-bold tabular-nums ${total.color}`}>{total.value}</p>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex-1 flex flex-col justify-center min-h-[245px]">
              {eventsLoading && (
                <div className="h-[245px] flex items-center justify-center text-sm text-gray-600 dark:text-slate-400" role="status">
                  {t.dashboard.loadingAnalytics}
                </div>
              )}
              {!eventsLoading && eventsError && (
                <div className="h-[245px] flex items-center justify-center text-sm text-red-600 dark:text-red-400" role="alert">
                  {t.dashboard.analyticsError}
                </div>
              )}
              {!eventsLoading && !eventsError && (
                <div
                  className="h-[245px]"
                  data-testid="activity-chart"
                  data-added-count={activityTotals.added}
                  data-applied-count={activityTotals.applied}
                  data-rejected-count={activityTotals.rejected}
                  data-interviews-count={activityTotals.interviews}
                  role="img"
                  aria-label={`${t.dashboard.analyticsTitle}: ${activityTotals.added} ${t.dashboard.added}, ${activityTotals.applied} ${t.dashboard.applied}, ${activityTotals.rejected} ${t.dashboard.rejected}, ${activityTotals.interviews} ${t.dashboard.interviewsSeries}`}
                >
                  {chartData.length > 0 ? (
                    <ResponsiveContainer width="100%" height={245}>
                      <BarChart data={chartData} margin={{ top: 8, right: 10, left: -15, bottom: 5 }}>
                        <CartesianGrid strokeDasharray="3 3" stroke={chartGridColor} />
                        <XAxis dataKey="label" tick={{ fontSize: 11, fill: chartTextColor }} interval="preserveStartEnd" />
                        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: chartTextColor }} />
                        <Tooltip
                          contentStyle={chartTooltipStyle}
                          itemStyle={{ color: theme === 'dark' ? '#f8fafc' : '#111827' }}
                          labelStyle={{ color: chartTextColor, fontWeight: 600 }}
                        />
                        <Legend
                          wrapperStyle={{ color: chartTextColor, fontSize: '12px' }}
                          formatter={(value) => <span style={{ color: chartTextColor }}>{value}</span>}
                        />
                        <Bar dataKey="added" name={t.dashboard.added} fill={APPLICATION_STATUS_THEME[ApplicationStatus.TO_APPLY].chartHex} radius={[4, 4, 0, 0]} maxBarSize={18} />
                        <Bar dataKey="applied" name={t.dashboard.applied} fill={APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].chartHex} radius={[4, 4, 0, 0]} maxBarSize={18} />
                        <Bar dataKey="rejected" name={t.dashboard.rejected} fill={APPLICATION_STATUS_THEME[ApplicationStatus.REJECTED].chartHex} radius={[4, 4, 0, 0]} maxBarSize={18} />
                        <Bar dataKey="interviews" name={t.dashboard.interviewsSeries} fill={APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW].chartHex} radius={[4, 4, 0, 0]} maxBarSize={18} />
                      </BarChart>
                    </ResponsiveContainer>
                  ) : (
                    <div className="h-full flex items-center justify-center text-sm text-gray-600 dark:text-slate-400">
                      {t.dashboard.noApplicationDataInPeriod}
                    </div>
                  )}
                </div>
              )}
            </div>
          </section>
        </div>

        {/* Expanding Activity Job List kept outside the equal-height chart row */}
        {activityFilter && (
          <section
            data-testid="analytics-jobs"
            aria-label={t.dashboard.jobsInPeriod}
            className="bg-white dark:bg-slate-900 p-4 md:p-5 rounded-xl border border-gray-200 dark:border-slate-700 transition-colors"
          >
            <div className="flex items-center justify-between gap-3 mb-3">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-bold text-gray-900 dark:text-white">{t.dashboard.jobsInPeriod}</h3>
                <span className={scopeBadgeClass}>{activityFilterLabels[activityFilter]}</span>
                <span className="text-xs tabular-nums text-gray-600 dark:text-slate-400">
                  {jobActivities.filter(item => item[activityFilter] > 0).length}
                </span>
              </div>
              <button
                type="button"
                aria-label={t.dashboard.kpiDrilldown.closeList}
                onClick={() => setActivityFilter(null)}
                className={`p-1.5 rounded-lg text-gray-500 dark:text-slate-400 hover:bg-gray-100 dark:hover:bg-slate-800 hover:text-gray-800 dark:hover:text-white transition-colors ${focusRing}`}
              >
                <X size={16} />
              </button>
            </div>
            <AnalyticsJobList
              items={jobActivities}
              activeFilter={activityFilter}
              onSelectJob={setViewingJob}
              language={language}
            />
          </section>
        )}
      </div>

      {/* Bottom Row: Rejection Depth & Recent Transitions */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        <section
          className="bg-white dark:bg-slate-900 p-4 md:p-6 rounded-xl border border-gray-200 dark:border-slate-700 min-h-[220px] transition-colors"
          data-testid="rejection-depth"
        >
          <div className="flex flex-wrap items-start justify-between gap-2 mb-4">
            <h2 className="text-lg font-bold text-gray-900 dark:text-white">{t.dashboard.rejectionDepth}</h2>
            <span className={scopeBadgeClass}>{t.dashboard.scopePeriod}</span>
          </div>

          {eventsLoading ? (
            <p role="status" className="text-sm text-gray-600 dark:text-slate-400">{t.dashboard.loadingAnalytics}</p>
          ) : eventsError ? (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t.dashboard.analyticsError}</p>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                {[
                  { key: 'zero', label: t.dashboard.zeroRounds, value: rejectionDepth.zero, color: APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH].text },
                  { key: 'one', label: t.dashboard.oneRound, value: rejectionDepth.one, color: APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].text },
                  { key: 'two', label: t.dashboard.twoRounds, value: rejectionDepth.two, color: APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW].text },
                  { key: 'threePlus', label: t.dashboard.threePlusRounds, value: rejectionDepth.threePlus, color: APPLICATION_STATUS_THEME[ApplicationStatus.REJECTED].text },
                ].map(bucket => {
                  const key = bucket.key as RejectionDepthBucketKey;
                  const isActive = rejectionDepthFilter === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      data-testid={`rejection-depth-total-${key}`}
                      aria-pressed={isActive}
                      onClick={() => setRejectionDepthFilter(isActive ? null : key)}
                      className={`rounded-lg border p-3 text-center transition-colors ${focusRing} ${
                        isActive
                          ? 'border-primary dark:border-primary bg-primary/10 dark:bg-primary/20 ring-1 ring-primary'
                          : 'border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/60 hover:bg-gray-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <p className="text-xs text-gray-600 dark:text-slate-400">{bucket.label}</p>
                      <p className={`text-2xl font-bold tabular-nums mt-1 ${bucket.color}`}>{bucket.value}</p>
                    </button>
                  );
                })}
              </div>
              {rejectionTotal === 0 && (
                <p className="text-sm text-gray-600 dark:text-slate-400 mt-4" data-testid="rejection-depth-empty">
                  {t.dashboard.noRejectionsInPeriod}
                </p>
              )}

              {rejectionDepthFilter && (
                <div className="mt-5 border-t border-gray-100 dark:border-slate-700 pt-4" data-testid="rejection-depth-jobs">
                  <div className="flex items-center justify-between mb-3">
                    <h3 className="text-sm font-semibold text-gray-700 dark:text-slate-200">
                      {t.dashboard.jobsInPeriod}
                    </h3>
                    <span className="text-xs tabular-nums text-gray-600 dark:text-slate-400">{filteredRejectionJobs.length}</span>
                  </div>
                  {filteredRejectionJobs.length === 0 ? (
                    <p className="text-sm text-gray-600 dark:text-slate-400" data-testid="rejection-depth-jobs-empty">
                      {t.dashboard.noApplicationDataInPeriod}
                    </p>
                  ) : (
                    <ul className="space-y-2 max-h-72 overflow-y-auto custom-scrollbar" data-testid="rejection-depth-job-list">
                      {filteredRejectionJobs.map((item, index) => (
                        <li key={`${item.job.id}-${item.rejectionDate}-${index}`}>
                          <button
                            type="button"
                            data-testid="rejection-depth-job-row"
                            onClick={event => {
                              event.currentTarget.focus({ preventScroll: true });
                              setViewingJob(item.job);
                            }}
                            className={`w-full flex items-center gap-3 text-left p-2 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/60 hover:border-primary/40 dark:hover:border-primary/40 hover:bg-white dark:hover:bg-slate-800 transition-colors ${focusRing}`}
                          >
                            <div className="flex-1 min-w-0">
                              <p className="text-sm font-medium text-gray-900 dark:text-white truncate">
                                {item.job.position}
                              </p>
                              <p className="flex items-center gap-2 text-xs text-gray-600 dark:text-slate-400">
                                <JobCompanyLogo job={item.job} />
                                <span className="truncate">{item.job.company}</span>
                              </p>
                            </div>
                            <span className="text-xs tabular-nums text-gray-600 dark:text-slate-400 shrink-0">
                              {formatLocalizedDateOnly(item.rejectionDate, language) || item.rejectionDate}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </>
          )}
        </section>

        {/* Right: Recent Transitions (5 Latest Non-Future Across All History) */}
        <section
          data-testid="recent-transitions"
          className="bg-white dark:bg-slate-900 p-4 md:p-6 rounded-xl border border-gray-200 dark:border-slate-700 min-h-[220px] transition-colors"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-gray-900 dark:text-white">{t.dashboard.recentActivity}</h2>
              <span className={scopeBadgeClass}>{t.dashboard.scopeAllHistory}</span>
            </div>
            <Link
              to="/timeline"
              data-testid="recent-transitions-timeline-link"
              className={`inline-flex items-center gap-1 text-sm font-medium text-primary dark:text-blue-400 hover:underline rounded-md px-1 py-0.5 ${focusRing}`}
            >
              <span>{t.dashboard.viewTimeline}</span>
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>

          {eventsLoading ? (
            <p role="status" className="text-sm text-gray-600 dark:text-slate-400">{t.dashboard.loadingAnalytics}</p>
          ) : eventsError ? (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">{t.dashboard.analyticsError}</p>
          ) : recentTransitions.length === 0 ? (
            <p data-testid="recent-transitions-empty" className="text-sm text-gray-600 dark:text-slate-400">
              {t.dashboard.noActivity}
            </p>
          ) : (
            <ul className="space-y-2.5" data-testid="recent-transitions-list">
              {recentTransitions.map(item => {
                const { id, type, job, date, event, round } = item;
                const entryTheme = getTimelineEventTheme(type, event?.toStatus);
                const pill = 'inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium';
                return (
                  <li key={id}>
                    <button
                      type="button"
                      data-testid="recent-transition-row"
                      data-entry-kind={round ? 'round' : 'transition'}
                      onClick={clickEvent => {
                        clickEvent.currentTarget.focus({ preventScroll: true });
                        setViewingJob(job);
                      }}
                      className={`w-full text-left p-3 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50/70 dark:bg-slate-800/50 hover:border-primary/40 dark:hover:border-primary/40 hover:bg-white dark:hover:bg-slate-800 transition-colors ${focusRing}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-start gap-2.5 min-w-0">
                          {round ? (
                            <span
                              className={`mt-0.5 inline-flex items-center justify-center w-5 h-5 rounded-full shrink-0 ${entryTheme.iconBadge}`}
                              aria-hidden="true"
                            >
                              <Calendar size={12} />
                            </span>
                          ) : (
                            <span
                              className={`mt-1.5 w-2.5 h-2.5 rounded-full shrink-0 ${entryTheme.dot}`}
                              aria-hidden="true"
                            />
                          )}
                          <div className="min-w-0">
                            <p className="flex items-center gap-2 text-sm font-semibold text-gray-900 dark:text-white">
                              <JobCompanyLogo job={job} />
                              <span className="truncate">{job.company}</span>
                            </p>
                            <p className="text-xs text-gray-600 dark:text-slate-400 truncate">
                              {job.position}
                            </p>
                          </div>
                        </div>

                        <div className="flex flex-col items-end gap-0.5 shrink-0">
                          <time
                            dateTime={date}
                            className="text-xs tabular-nums text-gray-600 dark:text-slate-400 whitespace-nowrap"
                          >
                            {formatLocalizedDateOnly(date, language)}
                            {round?.startTime ? ` · ${round.startTime.slice(0, 5)}` : ''}
                          </time>
                          {event?.backfilled && (
                            <span
                              data-testid="recent-transition-approximate"
                              className="text-[11px] font-medium text-amber-700 dark:text-amber-300 whitespace-nowrap"
                            >
                              {t.timeline.approximate}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="mt-2 pl-5 flex flex-wrap items-center gap-1.5 text-xs text-gray-700 dark:text-slate-300">
                        {event ? (
                          <>
                            {event.fromStatus === null ? (
                              <span className="text-gray-600 dark:text-slate-400">
                                {t.timeline.eventTypes.jobAdded}
                              </span>
                            ) : (
                              <>
                                <span className={`${pill} ${APPLICATION_STATUS_THEME[event.fromStatus].pill}`}>
                                  {t.board.status[event.fromStatus]}
                                </span>
                                <span aria-hidden="true" className="text-gray-400 dark:text-slate-500">→</span>
                              </>
                            )}
                            <span className={`${pill} ${APPLICATION_STATUS_THEME[event.toStatus].pill}`}>
                              {t.board.status[event.toStatus]}
                            </span>
                          </>
                        ) : (
                          <>
                            <span className={`${pill} ${entryTheme.pill}`}>
                              {t.dashboard.roundLabel} · {t.interviewRound.statuses[round.status]}
                            </span>
                            {round.roundName && (
                              <span className="text-gray-700 dark:text-slate-300 truncate">
                                {round.roundName}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>

      {viewingJob && (
        <JobModal
          key={viewingJob.id}
          initialData={viewingJob}
          language={language}
          mode="view"
          onSave={() => {}}
          onCancel={() => setViewingJob(null)}
        />
      )}
    </div>
  );
};
