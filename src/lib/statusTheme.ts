import { ApplicationStatus, InterviewRoundStatus, TimelineEventType } from '../types';

export interface ApplicationStatusTheme {
  /** Tinted status pill classes (background, text, border) for light and dark mode. */
  pill: string;
  /** Column header and mobile accordion count badge classes for light and dark mode. */
  countBadge: string;
  /** 4px left-edge rail background class on JobCard; null for non-active statuses. */
  cardAccent: string | null;
  /** Solid dot background class for timeline and activity indicators. */
  dot: string;
  /** Tinted icon badge classes for TimelineView event rows. */
  iconBadge: string;
  /** Foreground text classes for metric values and status text on neutral surfaces. */
  text: string;
  /** Hex fill color for Recharts visualizations (Funnel, Activity bars). */
  chartHex: string;
}

/**
 * Single source of truth for Application Status visual tokens across all views.
 *
 * Canonical palette (see DESIGN.md):
 * - RESEARCH: Slate / Gray
 * - TO_APPLY: Sky (non-primary blue so Signal Blue #135bec stays reserved for actions/focus)
 * - APPLIED: Amber
 * - INTERVIEW: Purple
 * - OFFER: Emerald
 * - REJECTED: Red
 *
 * All light and dark foreground/background pairings meet WCAG AA (>= 4.5:1) contrast.
 */
export const APPLICATION_STATUS_THEME: Record<ApplicationStatus, ApplicationStatusTheme> = {
  [ApplicationStatus.RESEARCH]: {
    pill: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700',
    countBadge: 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:border dark:border-slate-700',
    cardAccent: null,
    dot: 'bg-slate-500 dark:bg-slate-400',
    iconBadge: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
    text: 'text-slate-700 dark:text-slate-300',
    chartHex: '#64748b',
  },
  [ApplicationStatus.TO_APPLY]: {
    pill: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-900/30 dark:text-sky-300 dark:border-sky-800',
    countBadge: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300 dark:border dark:border-sky-800/60',
    cardAccent: null,
    dot: 'bg-sky-500 dark:bg-sky-400',
    iconBadge: 'bg-sky-50 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300',
    text: 'text-sky-700 dark:text-sky-300',
    chartHex: '#0ea5e9',
  },
  [ApplicationStatus.APPLIED]: {
    pill: 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300 dark:border-amber-800',
    countBadge: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300 dark:border dark:border-amber-800/60',
    cardAccent: 'bg-amber-500',
    dot: 'bg-amber-500 dark:bg-amber-400',
    iconBadge: 'bg-amber-50 text-amber-800 dark:bg-amber-900/30 dark:text-amber-300',
    text: 'text-amber-700 dark:text-amber-300',
    chartHex: '#f59e0b',
  },
  [ApplicationStatus.INTERVIEW]: {
    pill: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-900/30 dark:text-purple-300 dark:border-purple-800',
    countBadge: 'bg-purple-100 text-purple-700 dark:bg-purple-900/40 dark:text-purple-300 dark:border dark:border-purple-800/60',
    cardAccent: 'bg-purple-500',
    dot: 'bg-purple-500 dark:bg-purple-400',
    iconBadge: 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
    text: 'text-purple-700 dark:text-purple-300',
    chartHex: '#a855f7',
  },
  [ApplicationStatus.OFFER]: {
    pill: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300 dark:border-emerald-800',
    countBadge: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300 dark:border dark:border-emerald-800/60',
    cardAccent: 'bg-emerald-500',
    dot: 'bg-emerald-500 dark:bg-emerald-400',
    iconBadge: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300',
    text: 'text-emerald-700 dark:text-emerald-300',
    chartHex: '#10b981',
  },
  [ApplicationStatus.REJECTED]: {
    pill: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-300 dark:border-red-800',
    countBadge: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300 dark:border dark:border-red-800/60',
    cardAccent: null,
    dot: 'bg-red-500 dark:bg-red-400',
    iconBadge: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300',
    text: 'text-red-700 dark:text-red-300',
    chartHex: '#ef4444',
  },
};

export const INTERVIEW_ROUND_STATUS_THEME: Record<InterviewRoundStatus, ApplicationStatusTheme> = {
  scheduled: APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW],
  completed: APPLICATION_STATUS_THEME[ApplicationStatus.OFFER],
  awaiting_feedback: APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED],
};

export function getTimelineEventTheme(
  eventType: TimelineEventType,
  status?: ApplicationStatus
): ApplicationStatusTheme {
  switch (eventType) {
    case 'job_added':
      return APPLICATION_STATUS_THEME[ApplicationStatus.TO_APPLY];
    case 'job_applied':
      return APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED];
    case 'job_offer':
      return APPLICATION_STATUS_THEME[ApplicationStatus.OFFER];
    case 'job_rejected':
      return APPLICATION_STATUS_THEME[ApplicationStatus.REJECTED];
    case 'interview_scheduled':
      return APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW];
    case 'interview_completed':
      return APPLICATION_STATUS_THEME[ApplicationStatus.OFFER];
    case 'interview_feedback':
      return APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED];
    case 'status_changed':
      return status
        ? APPLICATION_STATUS_THEME[status]
        : APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH];
    default:
      return APPLICATION_STATUS_THEME[ApplicationStatus.RESEARCH];
  }
}
