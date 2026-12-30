import type { Language } from '../types';
import { RELATIVE_TIME_LABELS } from '../constants';

export const formatLocalDate = (date: Date = new Date()): string => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');

  return `${year}-${month}-${day}`;
};

const parseLocalDateOnly = (dateOnly: string | null | undefined): Date | null => {
  if (!dateOnly) return null;

  const isoDateMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateOnly);
  if (isoDateMatch) {
    const year = Number(isoDateMatch[1]);
    const month = Number(isoDateMatch[2]);
    const day = Number(isoDateMatch[3]);
    const date = new Date(year, month - 1, day);
    if (
      date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day
    ) {
      return date;
    }
    return null;
  }

  const date = new Date(`${dateOnly}T00:00:00`);
  return Number.isNaN(date.getTime()) ? null : date;
};

export const formatLocalizedDateOnly = (
  dateOnly: string | null | undefined,
  language: Language
): string | null => {
  const date = parseLocalDateOnly(dateOnly);
  if (!date) return null;

  return new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-US', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(date);
};

export const formatLocalizedLongDate = (
  dateOnly: string | null | undefined,
  language: Language
): string | null => {
  const date = parseLocalDateOnly(dateOnly);
  if (!date) return null;

  return new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric'
  }).format(date);
};

export const formatLocalizedDateTime = (
  timestamp: string | null | undefined,
  language: Language
): string | null => {
  if (!timestamp) return null;

  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;

  return new Intl.DateTimeFormat(language === 'de' ? 'de-DE' : 'en-US', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  }).format(date);
};

export const formatUpdatedAt = (
  updatedAt: string | null | undefined,
  fallbackDate: string,
  language: Language
): string => {
  return formatLocalizedDateTime(updatedAt, language)
    || formatLocalizedDateOnly(fallbackDate, language)
    || fallbackDate;
};

export const getLastUpdatedTimestamp = (
  updatedAt: string | null | undefined,
  fallbackDate: string
): number => {
  if (updatedAt) {
    const preciseTimestamp = Date.parse(updatedAt);
    if (!Number.isNaN(preciseTimestamp)) return preciseTimestamp;
  }

  const fallbackTimestamp = Date.parse(`${fallbackDate}T00:00:00`);
  return Number.isNaN(fallbackTimestamp) ? 0 : fallbackTimestamp;
};

export function lastUpdatedDay(updatedAt: string | null | undefined, fallback: string) {
  const stamp = updatedAt && new Date(updatedAt);
  return stamp && Number.isFinite(stamp.getTime()) ? formatLocalDate(stamp) : fallback;
}

// ISO date-only strings are UTC coordinates. Subtracting these counts local
// calendar boundaries even when the intervening day had 23 or 25 hours.
export function calendarDaysBetween(from: string, to: string) {
  return (Date.parse(to) - Date.parse(from)) / 86400000;
}

export const formatRelativeTime = (
  updatedAt: string | null | undefined,
  fallbackDate: string,
  language: Language,
  now: Date = new Date()
): string => {
  const updatedDate = updatedAt ? new Date(updatedAt) : null;
  if (!updatedDate || Number.isNaN(updatedDate.getTime())) {
    return formatLocalizedDateOnly(fallbackDate, language) || fallbackDate;
  }

  const labels = RELATIVE_TIME_LABELS[language];
  const elapsedMilliseconds = Math.max(0, now.getTime() - updatedDate.getTime());
  const elapsedMinutes = Math.floor(elapsedMilliseconds / (60 * 1000));

  if (elapsedMinutes < 1) return labels.justNow;
  if (elapsedMinutes < 60) return labels.minutes(elapsedMinutes);

  const elapsedHours = Math.floor(elapsedMinutes / 60);
  const calendarDays = calendarDaysBetween(formatLocalDate(updatedDate), formatLocalDate(now));

  if (calendarDays === 0 && elapsedHours < 24) return labels.hours(elapsedHours);
  if (calendarDays === 1) return labels.yesterday;

  return formatLocalizedDateOnly(formatLocalDate(updatedDate), language) || fallbackDate;
};

export const getMillisecondsUntilNextLocalMidnight = (date: Date = new Date()): number => {
  const nextMidnight = new Date(date);
  nextMidnight.setHours(24, 0, 0, 0);
  return nextMidnight.getTime() - date.getTime();
};
