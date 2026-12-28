import { ApplicationStatus, type JobApplication } from '../types';

export interface BoardSelection {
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
  const query = criteria.searchQuery.trim().toLowerCase();

  return jobs.filter(job => {
    if (statuses?.length && statuses.includes(job.status) === Boolean(criteria.excludeStatuses)) return false;
    if (!inRange(job.dateAdded, dateAddedFrom, dateAddedTo)) return false;
    if (!inRange(job.lastUpdated, lastUpdatedFrom, lastUpdatedTo)) return false;

    return !query ||
      job.company.toLowerCase().includes(query) ||
      job.position.toLowerCase().includes(query) ||
      job.location?.toLowerCase().includes(query) ||
      job.notes?.toLowerCase().includes(query);
  });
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
