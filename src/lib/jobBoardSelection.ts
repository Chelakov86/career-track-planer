import { BoardDates, DateContext, Duration, datePredicate, resolveDates } from './boardDates';
import { formatLocalDate } from './date';
import { getNextScheduledInterviewRound } from './jobBoardView';
import { ApplicationStatus, type InterviewRoundStatus, type JobApplication } from '../types';

export const textFields = ['company', 'position', 'location', 'notes'] as const;
export type TextField = typeof textFields[number];
export const ruleFields = [...textFields, 'salary', 'link'] as const;
export type RuleField = typeof ruleFields[number];
export type TextRule = {
  operator: 'contains' | 'notContains' | 'include' | 'exclude' | 'empty' | 'present';
  values: string[];
  includeEmpty?: boolean;
};

export interface BoardSelection extends BoardDates {
  roundCount?: Duration;
  roundStatuses?: readonly InterviewRoundStatus[];
  textRules?: Partial<Record<RuleField, TextRule>>;
  statuses?: readonly ApplicationStatus[];
  excludeStatuses?: boolean;
  searchQuery: string;
}

// Upgrade fixed ranges from board sessions opened before relative rules.
export function restoreSelection(saved: BoardSelection & Partial<Record<'dateAddedFrom' | 'dateAddedTo' | 'lastUpdatedFrom' | 'lastUpdatedTo', string>>) {
  const { dateAddedFrom, dateAddedTo, lastUpdatedFrom, lastUpdatedTo, ...value } = saved;
  if (value.dates) return value;
  return { ...value, dates: {
    dateAdded: dateAddedFrom || dateAddedTo ? { from: dateAddedFrom || '', to: dateAddedTo || '' } : undefined,
    lastUpdated: lastUpdatedFrom || lastUpdatedTo ? { from: lastUpdatedFrom || '', to: lastUpdatedTo || '' } : undefined,
  } };
}

export function needsRounds(value: BoardSelection) {
  return Boolean(value.dates?.nextInterview || value.roundCount || value.roundStatuses?.length);
}

export function selectBoardJobs(jobs: readonly JobApplication[], criteria: BoardSelection, context?: DateContext) {
  return evaluateBoard(jobs, criteria, context).items;
}

export function evaluateBoard(jobs: readonly JobApplication[], criteria: BoardSelection, context: DateContext = { today: formatLocalDate() }) {
  const { statuses } = criteria;
  const { matches, evidence } = datePredicate(criteria, context);
  const now = context.now ?? new Date();
  const next = criteria.dates?.nextInterview;
  const window = next && resolveDates(next, context.today, true);
  const { roundStatuses } = criteria;
  const terms = criteria.searchQuery.trim().split(/\s+/).filter(Boolean).map(term => textMatcher(term));
  const rules = ruleFields.flatMap(field => {
    const rule = criteria.textRules?.[field];
    if (!rule) return [];
    if (rule.operator === 'empty' || rule.operator === 'present') {
      return [(job: JobApplication) => Boolean(job[field]?.trim()) === (rule.operator === 'present')];
    }
    const negative = rule.operator === 'exclude' || rule.operator === 'notContains';
    const exact = rule.operator === 'include' || rule.operator === 'exclude';
    const values = rule.values.filter(value => value.trim()).map(value => textMatcher(value, exact));
    if (!values.length) return [];
    return [(job: JobApplication) => {
      const actual = job[field]?.trim();
      if (!actual) return negative && Boolean(rule.includeEmpty);
      const normalized = normalizeText(actual);
      return negative !== values.some(matches => matches(normalized));
    }];
  });

  const items = jobs.filter(job => {
    if (statuses?.length && statuses.includes(job.status) === Boolean(criteria.excludeStatuses)) return false;
    if (!rules.every(matches => matches(job))) return false;
    if (criteria.roundCount) {
      const count = job.interviewRounds?.length;
      if (count == null || count < (criteria.roundCount.min ?? 0) || count > (criteria.roundCount.max ?? Infinity)) return false;
    }
    if (window) {
      const round = getNextScheduledInterviewRound(job, now);
      if (!round || round.interviewDate < window.from || (window.to && round.interviewDate > window.to)) return false;
      if (roundStatuses?.length && !roundStatuses.includes(round.status)) return false;
    } else if (roundStatuses?.length && !job.interviewRounds?.some(round => roundStatuses.includes(round.status))) {
      return false;
    }
    if (!terms.length) return matches(job);
    const fields = textFields.map(field => normalizeText(job[field]));
    return terms.every(matches => fields.some(matches)) && matches(job);
  });
  return { items, evidence };
}

function normalizeText(value?: string) {
  return (value ?? '').trim().normalize('NFC').toLowerCase().replace(/ß/g, 'ss');
}

// Match each umlaut independently without enumerating every spelling of a long note.
// Only a real umlaut can bridge a plain vowel and a digraph ("Blue" never matches "Blur").
const alternatives: Record<string, string> = {
  a: '[aä]', o: '[oö]', u: '[uü]',
  ae: '(?:ae|ä)', oe: '(?:oe|ö)', ue: '(?:ue|ü)',
  ä: '(?:ä|ae?)', ö: '(?:ö|oe?)', ü: '(?:ü|ue?)',
};

function textMatcher(query: string, exact = false) {
  const normalized = normalizeText(query);
  const pattern = normalized.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[aou]e?|[äöü]/g, token => alternatives[token]);
  const regex = new RegExp(exact ? '^' + pattern + '$' : pattern);
  return (actual: string) => regex.test(actual);
}

export function textFilter(query: string) {
  const matches = textMatcher(query);
  return (actual: string) => matches(normalizeText(actual));
}

export function withTextRule(selection: BoardSelection, field: RuleField, rule?: TextRule): BoardSelection {
  const textRules = { ...selection.textRules };
  if (rule?.operator === 'empty' || rule?.operator === 'present' || rule?.values.some(value => value.trim())) textRules[field] = rule;
  else delete textRules[field];
  return { ...selection, textRules };
}

export const emptySelection: BoardSelection = { searchQuery: '' };

export const quickFilters = {
  all: [],
  active: [ApplicationStatus.TO_APPLY, ApplicationStatus.APPLIED, ApplicationStatus.INTERVIEW, ApplicationStatus.OFFER],
  toApply: [ApplicationStatus.TO_APPLY],
  offers: [ApplicationStatus.OFFER],
  rejected: [ApplicationStatus.REJECTED],
} as const;

export function toggleStatus(criteria: BoardSelection, status: ApplicationStatus, exclude: boolean): BoardSelection {
  const values = Boolean(criteria.excludeStatuses) === exclude ? criteria.statuses ?? [] : [];
  const next = values.includes(status) ? values.filter(value => value !== status) : [...values, status];
  const unrestricted = !next.length || (!exclude && next.length === Object.values(ApplicationStatus).length);
  return { ...criteria, statuses: unrestricted ? undefined : next, excludeStatuses: !unrestricted && exclude };
}
