import { ApplicationStatus, type JobApplication } from '../types';

export const textFields = ['company', 'position', 'location', 'notes'] as const;
export type TextField = typeof textFields[number];
export type TextRule = {
  operator: 'contains' | 'notContains' | 'include' | 'exclude';
  values: string[];
  includeEmpty?: boolean;
};

export interface BoardSelection {
  textRules?: Partial<Record<TextField, TextRule>>;
  statuses?: readonly ApplicationStatus[];
  excludeStatuses?: boolean;
  searchQuery: string;
  dateAddedFrom: string;
  dateAddedTo: string;
  lastUpdatedFrom: string;
  lastUpdatedTo: string;
}

// Always return a fresh array so the caller can sort without reordering the source.
export function selectBoardJobs(jobs: readonly JobApplication[], criteria: BoardSelection): JobApplication[] {
  const { statuses, dateAddedFrom, dateAddedTo, lastUpdatedFrom, lastUpdatedTo } = criteria;
  const terms = criteria.searchQuery.trim().split(/\s+/).filter(Boolean).map(spellings);
  const rules = textFields.flatMap(field => {
    const rule = criteria.textRules?.[field];
    if (!rule) return [];
    const negative = rule.operator === 'exclude' || rule.operator === 'notContains';
    const exact = rule.operator === 'include' || rule.operator === 'exclude';
    const values = rule.values.filter(value => value.trim()).map(spellings);
    if (!values.length) return [];
    return [(job: JobApplication) => {
      const actual = job[field]?.trim();
      if (!actual) return negative && Boolean(rule.includeEmpty);
      const variants = spellings(actual);
      return negative !== values.some(value => compareText(variants, value, exact));
    }];
  });

  return jobs.filter(job => {
    if (statuses?.length && statuses.includes(job.status) === Boolean(criteria.excludeStatuses)) return false;
    if (!inRange(job.dateAdded, dateAddedFrom, dateAddedTo)) return false;
    if (!inRange(job.lastUpdated, lastUpdatedFrom, lastUpdatedTo)) return false;

    if (!rules.every(matches => matches(job))) return false;
    if (!terms.length) return true;
    const fields = textFields.map(field => spellings(job[field]));
    return terms.every(term => fields.some(value => compareText(value, term)));
  });
}

// Expand actual umlauts only. Collapsing every "ue" would make "Blue" match "Blur".
function spellings(value?: string) {
  const lower = (value ?? '').trim().normalize('NFC').toLowerCase().replace(/ß/g, 'ss');
  if (!/[äöü]/.test(lower)) return [lower];
  return [
    lower.replace(/ä/g, 'a').replace(/ö/g, 'o').replace(/ü/g, 'u'),
    lower.replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue'),
  ];
}

function compareText(actual: string[], query: string[], exact = false) {
  return actual.some(text => query.some(term => exact ? text === term : text.includes(term)));
}

export function matchesText(actual: string, query: string) {
  return compareText(spellings(actual), spellings(query));
}

export function withTextRule(selection: BoardSelection, field: TextField, rule?: TextRule): BoardSelection {
  const textRules = { ...selection.textRules };
  if (rule?.values.some(value => value.trim())) textRules[field] = rule;
  else delete textRules[field];
  return { ...selection, textRules };
}

function inRange(date: string, from: string, to: string): boolean {
  return (!from || date >= from) && (!to || date <= to);
}

export const emptySelection: BoardSelection = {
  searchQuery: '', dateAddedFrom: '', dateAddedTo: '', lastUpdatedFrom: '', lastUpdatedTo: '',
};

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
