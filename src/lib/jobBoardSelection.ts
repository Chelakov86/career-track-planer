import type { ApplicationStatus, JobApplication } from '../types';

export interface BoardSelection {
  statuses?: readonly ApplicationStatus[];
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
    if (statuses && !statuses.includes(job.status)) return false;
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
