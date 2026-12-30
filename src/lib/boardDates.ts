import { ApplicationEvent, ApplicationStatus as Status, JobApplication } from '../types';
import { calendarDaysBetween, formatLocalDate, lastUpdatedDay } from './date';

export const dateFields = ['dateAdded', 'lastUpdated', 'appliedOn', 'rejectedOn', 'nextInterview'] as const;
export type DateField = typeof dateFields[number];
export const periods = ['today', 'yesterday', 'thisWeek', 'lastWeek', 'thisMonth', 'lastMonth'] as const;
export type Period = typeof periods[number] | number;
export type Bounds = { from: string; to: string };
export type DateRule = Bounds | Period;
export const ages = ['statusDays', 'appliedDays'] as const;
export type Age = typeof ages[number];
export type Duration = { min?: number; max?: number };
export interface BoardDates {
  dates?: Partial<Record<DateField, DateRule>>;
  statusDays?: Duration;
  appliedDays?: Duration;
}

export function resolveDates(rule: DateRule, today: string, future = false): Bounds {
  if (typeof rule === 'object') return rule;
  const anchor = new Date(today + 'T12:00:00');
  const shift = (days: number) => {
    const day = new Date(anchor);
    day.setDate(day.getDate() + days);
    return formatLocalDate(day);
  };
  if (typeof rule === 'number') return future ? { from: today, to: shift(rule - 1) } : { from: shift(1 - rule), to: today };
  switch (rule) {
    case 'today': return { from: today, to: today };
    case 'yesterday': return { from: shift(-1), to: shift(-1) };
    case 'thisWeek':
    case 'lastWeek': {
      const monday = -(anchor.getDay() + 6) % 7 - (rule === 'lastWeek' ? 7 : 0);
      return { from: shift(monday), to: shift(monday + 6) };
    }
    default: {
      const month = anchor.getMonth() - Number(rule === 'lastMonth');
      const day = (offset: number, date: number) => formatLocalDate(new Date(anchor.getFullYear(), month + offset, date));
      return { from: day(0, 1), to: day(1, 0) };
    }
  }
}

export function historyScope(criteria: BoardDates, jobs: JobApplication[]) {
  const statuses = new Set<Status>();
  if (criteria.dates?.appliedOn || criteria.appliedDays) statuses.add(Status.APPLIED);
  if (criteria.dates?.rejectedOn) statuses.add(Status.REJECTED);
  if (criteria.statusDays) jobs.forEach(job => statuses.add(job.status));
  return [...statuses].sort().join(',');
}

export function indexEvents(events: ApplicationEvent[]) {
  const index = new Map<string, ApplicationEvent[]>();
  for (const event of events) {
    const entries = index.get(event.jobId) ?? [];
    entries.push(event);
    index.set(event.jobId, entries);
  }
  return index;
}

export type DateContext = { today: string; now?: Date; history?: ReturnType<typeof indexEvents> };

export function datePredicate(criteria: BoardDates, { today, history }: DateContext) {
  const { dates = {}, appliedDays, statusDays } = criteria;
  const within = (rule?: DateRule) => {
    if (!rule) return undefined;
    const { from, to } = resolveDates(rule, today);
    return (date: string) => (!from || date >= from) && (!to || date <= to);
  };
  const added = within(dates.dateAdded);
  const updated = within(dates.lastUpdated);
  const applied = within(dates.appliedOn);
  const rejected = within(dates.rejectedOn);
  const evidence = { unknown: 0, approximate: 0 };
  function matches(job: JobApplication) {
    if (added && !added(job.dateAdded)) return false;
    if (updated && !updated(lastUpdatedDay(job.updatedAt, job.lastUpdated))) return false;
    if (!applied && !rejected && !appliedDays && !statusDays) return true;
    const events = history?.get(job.id) ?? [];
    let approximate = false;
    let unknown = false;
    function check(status: Status, range?: (date: string) => boolean, duration?: Duration) {
      if (!range && !duration) return true;
      const entries = events.filter(event => event.toStatus === status);
      if (!entries.length) {
        unknown = true;
        return false;
      }
      if (range) {
        const hits = entries.filter(event => range(event.occurredOn));
        if (!hits.length) return false;
        if (hits.every(event => event.backfilled)) approximate = true;
      }
      if (duration) {
        const last = entries.reduce((a, b) => a.occurredOn > b.occurredOn ? a : b);
        const days = calendarDaysBetween(last.occurredOn, today);
        if (last.backfilled) approximate = true;
        if (days < (duration.min ?? 0) || days > (duration.max ?? Infinity)) return false;
      }
      return true;
    }
    const hit = check(Status.APPLIED, applied, appliedDays) && check(Status.REJECTED, rejected)
      && check(job.status, undefined, statusDays);
    if (unknown) evidence.unknown++;
    if (hit && approximate) evidence.approximate++;
    return hit;
  }
  return { matches, evidence };
}
