import { JobCompanyLogo } from './JobCompanyLogo';
import React, { useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Inbox,
  Plus,
} from 'lucide-react';
import { JobApplication, Language } from '../types';
import { TRANSLATIONS } from '../constants';
import { APPLICATION_STATUS_THEME } from '../lib/statusTheme';
import { formatUpdatedAt } from '../lib/date';
import {
  boardScrollBehavior,
  formatLastUpdatedDate,
  formatNextScheduledInterview,
  getNextScheduledInterviewRound,
  MISSING_VALUE_PLACEHOLDER,
  paginateItems,
  TABLE_PAGE_SIZE,
} from '../lib/jobBoardView';

export type SortField = 'dateAdded' | 'lastUpdated' | 'company' | 'position';
export type SortDirection = 'asc' | 'desc';
export type TableSortableField = 'company' | 'position' | 'lastUpdated';

interface JobTableViewProps {
  jobs: JobApplication[];
  totalJobsCount: number;
  language: Language;
  currentTime: Date;
  isMobile: boolean;
  page: number;
  onPageChange: (page: number) => void;
  sortField: SortField;
  sortDirection: SortDirection;
  onToggleSort: (field: TableSortableField) => void;
  onView: (job: JobApplication) => void;
  onMoveTo: (job: JobApplication, trigger: HTMLButtonElement) => void;
  onAddJob: () => void;
  activeMoveJobId?: string | null;
}

const focusRing =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50';

const formatTemplate = (template: string, values: Record<string, number | string>): string =>
  Object.entries(values).reduce(
    (result, [key, value]) => result.replace(`{${key}}`, String(value)),
    template
  );

export const JobTableView: React.FC<JobTableViewProps> = ({
  jobs,
  totalJobsCount,
  language,
  currentTime,
  isMobile,
  page,
  onPageChange,
  sortField,
  sortDirection,
  onToggleSort,
  onView,
  onMoveTo,
  onAddJob,
  activeMoveJobId = null,
}) => {
  const t = TRANSLATIONS[language];
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const mobileTopRef = useRef<HTMLDivElement>(null);

  const {
    page: currentPage,
    totalPages,
    pageItems,
    startIndex,
    endIndex,
    totalItems,
  } = paginateItems<JobApplication>(jobs, page, TABLE_PAGE_SIZE);

  const handlePageSelect = (nextPage: number) => {
    const clamped = Math.min(Math.max(1, nextPage), totalPages);
    if (clamped === currentPage) return;
    onPageChange(clamped);

    if (isMobile) {
      mobileTopRef.current?.scrollIntoView({ behavior: boardScrollBehavior(), block: 'start' });
    } else {
      tableScrollRef.current?.scrollTo({ top: 0 });
    }
  };

  const getAriaSort = (field: TableSortableField): 'ascending' | 'descending' | 'none' => {
    if (sortField !== field) return 'none';
    return sortDirection === 'asc' ? 'ascending' : 'descending';
  };

  const renderSortIcon = (field: TableSortableField) => {
    if (sortField !== field) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-gray-400 dark:text-slate-500 shrink-0" aria-hidden="true" />;
    }
    return sortDirection === 'asc'
      ? <ArrowUp className="w-3.5 h-3.5 text-primary dark:text-blue-400 shrink-0" aria-hidden="true" />
      : <ArrowDown className="w-3.5 h-3.5 text-primary dark:text-blue-400 shrink-0" aria-hidden="true" />;
  };

  const handleRowClick = (event: React.MouseEvent<HTMLElement>, job: JobApplication) => {
    const target = event.target as HTMLElement;
    if (target.closest('button') || target.closest('a')) return;
    if (window.getSelection()?.toString()) return;
    onView(job);
  };

  // True empty dataset (no jobs at all; filtered-empty is handled by JobBoard).
  if (totalItems === 0 && totalJobsCount === 0) {
    return (
      <div
        data-testid="job-table-empty"
        className="flex-1 flex flex-col items-center justify-center py-12 px-4"
      >
        <div className="w-full max-w-md rounded-2xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-white/70 dark:bg-slate-900/50 p-8 text-center">
          <div className="w-14 h-14 mx-auto mb-4 rounded-full bg-slate-100 dark:bg-slate-800 flex items-center justify-center border border-gray-200 dark:border-slate-700">
            <Inbox className="w-7 h-7 text-slate-400 dark:text-slate-500" aria-hidden="true" />
          </div>
          <h2 className="text-base font-bold text-slate-900 dark:text-white mb-1.5">
            {t.board.table.emptyTitle}
          </h2>
          <p className="text-sm text-gray-600 dark:text-slate-400 mb-5">
            {t.board.table.emptyMessage}
          </p>
          <button
            type="button"
            onClick={onAddJob}
            className={`inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium shadow-sm hover:bg-blue-700 transition-colors ${focusRing}`}
          >
            <Plus className="w-4 h-4" aria-hidden="true" />
            <span>{t.board.addJob}</span>
          </button>
        </div>
      </div>
    );
  }

  const paginationNav = totalPages > 1 && (
    <nav
      aria-label={t.board.pagination.label}
      data-testid="table-pagination"
      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2.5 sm:px-4 border-t border-gray-200 dark:border-slate-700 bg-gray-50/80 dark:bg-slate-900/90 text-xs text-gray-600 dark:text-slate-400 shrink-0"
    >
      <span className="tabular-nums" data-testid="table-pagination-range">
        {formatTemplate(t.board.pagination.showingRange, {
          start: startIndex,
          end: endIndex,
          total: totalItems,
        })}
      </span>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => handlePageSelect(currentPage - 1)}
          disabled={currentPage <= 1}
          className={`inline-flex items-center justify-center gap-1 min-h-[44px] sm:min-h-8 px-3 sm:px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-gray-700 dark:text-slate-200 shadow-sm hover:bg-gray-50 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors ${focusRing}`}
        >
          <ChevronLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          <span>{t.board.pagination.previous}</span>
        </button>

        <span
          className="px-2 font-medium text-gray-700 dark:text-slate-200 tabular-nums whitespace-nowrap"
          data-testid="table-pagination-page"
        >
          {formatTemplate(t.board.pagination.pageOf, {
            page: currentPage,
            totalPages,
          })}
        </span>

        <button
          type="button"
          onClick={() => handlePageSelect(currentPage + 1)}
          disabled={currentPage >= totalPages}
          className={`inline-flex items-center justify-center gap-1 min-h-[44px] sm:min-h-8 px-3 sm:px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-gray-700 dark:text-slate-200 shadow-sm hover:bg-gray-50 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors ${focusRing}`}
        >
          <span>{t.board.pagination.next}</span>
          <ChevronRight className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        </button>
      </div>
    </nav>
  );

  if (isMobile) {
    return (
      <div ref={mobileTopRef} className="flex flex-col gap-3 pb-24 min-w-0">
        <div className="bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm overflow-hidden min-w-0">
          <ul
            data-testid="job-mobile-list"
            className="divide-y divide-gray-200 dark:divide-slate-700"
          >
            {pageItems.map((job) => {
              const nextRound = getNextScheduledInterviewRound(job, currentTime);
              const nextInterviewText = formatNextScheduledInterview(nextRound, language);
              const localizedUpdated = formatLastUpdatedDate(job, language);
              const exactUpdated = formatUpdatedAt(job.updatedAt, job.lastUpdated, language);
              const salaryText = job.salary?.trim() || MISSING_VALUE_PLACEHOLDER;
              const locationText = job.location?.trim() || MISSING_VALUE_PLACEHOLDER;

              return (
                <li
                  key={job.id}
                  data-testid="job-list-row"
                  onClick={(event) => handleRowClick(event, job)}
                  className="p-3 space-y-2.5 min-w-0 hover:bg-gray-50/70 dark:hover:bg-slate-800/40 transition-colors"
                >
                  {/* Primary facts: position, company, status */}
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0 flex-1">
                      <h2 className="text-sm font-bold text-slate-900 dark:text-white break-words leading-snug">
                        {job.position}
                      </h2>
                      <p className="flex items-center gap-2 text-xs font-medium text-gray-600 dark:text-slate-300 mt-0.5">
                        <JobCompanyLogo job={job} />
                        <span className="min-w-0 break-words">{job.company}</span>
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap shrink-0 ${APPLICATION_STATUS_THEME[job.status].pill}`}
                    >
                      {t.board.status[job.status]}
                    </span>
                  </div>

                  {/* Next scheduled interview (prominent when present) */}
                  {nextInterviewText && (
                    <div className="inline-flex items-center gap-1.5 px-2 py-1 rounded-md bg-slate-100 dark:bg-slate-800 border border-gray-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 max-w-full">
                      <Calendar className="w-3.5 h-3.5 shrink-0 text-gray-500 dark:text-slate-400" aria-hidden="true" />
                      <span className="font-medium text-gray-500 dark:text-slate-400 shrink-0">
                        {t.board.table.columns.nextInterview}:
                      </span>
                      <span className="truncate tabular-nums">{nextInterviewText}</span>
                    </div>
                  )}

                  {/* Secondary fields without horizontal overflow */}
                  <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs min-w-0">
                    <div className="min-w-0">
                      <dt className="text-gray-500 dark:text-slate-400">
                        {t.board.table.columns.location}
                      </dt>
                      <dd
                        className={`break-words ${
                          locationText === MISSING_VALUE_PLACEHOLDER
                            ? 'text-gray-400 dark:text-slate-500'
                            : 'text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {locationText}
                      </dd>
                    </div>
                    <div className="min-w-0">
                      <dt className="text-gray-500 dark:text-slate-400">
                        {t.board.table.columns.salary}
                      </dt>
                      <dd
                        className={`break-words ${
                          salaryText === MISSING_VALUE_PLACEHOLDER
                            ? 'text-gray-400 dark:text-slate-500'
                            : 'text-slate-700 dark:text-slate-200'
                        }`}
                      >
                        {salaryText}
                      </dd>
                    </div>
                    <div className="col-span-2 flex items-center gap-1.5 min-w-0">
                      <dt className="text-gray-500 dark:text-slate-400 shrink-0">
                        {t.board.table.columns.lastUpdated}:
                      </dt>
                      <dd className="text-slate-700 dark:text-slate-300 tabular-nums truncate">
                        <time dateTime={job.updatedAt || job.lastUpdated} title={exactUpdated}>
                          {localizedUpdated}
                        </time>
                      </dd>
                    </div>
                  </dl>

                  {/* Row actions: reuse Move sheet + open existing View Modal */}
                  <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-gray-100 dark:border-slate-800">
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        onMoveTo(job, event.currentTarget);
                      }}
                      aria-label={`${t.board.moveTo} ${job.company}`}
                      aria-haspopup="dialog"
                      aria-expanded={activeMoveJobId === job.id}
                      className={`min-h-[44px] px-2 -ml-2 text-xs font-medium text-gray-600 dark:text-slate-300 hover:text-primary dark:hover:text-blue-400 rounded-lg transition-colors whitespace-nowrap ${focusRing}`}
                    >
                      {t.board.moveCompact}
                    </button>
                    <button
                      type="button"
                      onClick={(event) => {
                        event.stopPropagation();
                        event.currentTarget.focus({ preventScroll: true });
                        onView(job);
                      }}
                      aria-label={`${t.board.viewDetails}: ${job.company} — ${job.position}`}
                      className={`min-h-[44px] px-2 -mr-2 text-xs font-medium text-primary dark:text-blue-400 hover:underline rounded-lg transition-colors whitespace-nowrap ${focusRing}`}
                    >
                      {t.board.viewDetails}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
          {paginationNav}
        </div>
      </div>
    );
  }

  return (
    <div
      data-testid="job-table-container"
      className="flex-1 min-h-0 flex flex-col bg-white dark:bg-slate-900 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm overflow-hidden"
    >
      <div ref={tableScrollRef} className="flex-1 min-h-0 overflow-auto">
        <table
          data-testid="job-table"
          className="w-full text-left border-collapse"
        >
          <caption className="sr-only">{t.board.table.caption}</caption>
          <thead className="sticky top-0 z-10 bg-gray-50 dark:bg-slate-800/95 border-b border-gray-200 dark:border-slate-700">
            <tr>
              <th
                scope="col"
                aria-sort={getAriaSort('company')}
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap"
              >
                <button
                  type="button"
                  onClick={() => onToggleSort('company')}
                  className={`inline-flex items-center gap-1.5 rounded px-1 -ml-1 py-0.5 hover:text-slate-900 dark:hover:text-white transition-colors ${focusRing}`}
                >
                  <span>{t.board.table.columns.company}</span>
                  {renderSortIcon('company')}
                </button>
              </th>
              <th
                scope="col"
                aria-sort={getAriaSort('position')}
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap"
              >
                <button
                  type="button"
                  onClick={() => onToggleSort('position')}
                  className={`inline-flex items-center gap-1.5 rounded px-1 -ml-1 py-0.5 hover:text-slate-900 dark:hover:text-white transition-colors ${focusRing}`}
                >
                  <span>{t.board.table.columns.position}</span>
                  {renderSortIcon('position')}
                </button>
              </th>
              <th
                scope="col"
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap"
              >
                {t.board.table.columns.status}
              </th>
              <th
                scope="col"
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap"
              >
                {t.board.table.columns.salary}
              </th>
              <th
                scope="col"
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap"
              >
                {t.board.table.columns.location}
              </th>
              <th
                scope="col"
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap"
              >
                {t.board.table.columns.nextInterview}
              </th>
              <th
                scope="col"
                aria-sort={getAriaSort('lastUpdated')}
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 whitespace-nowrap"
              >
                <button
                  type="button"
                  onClick={() => onToggleSort('lastUpdated')}
                  className={`inline-flex items-center gap-1.5 rounded px-1 -ml-1 py-0.5 hover:text-slate-900 dark:hover:text-white transition-colors ${focusRing}`}
                >
                  <span>{t.board.table.columns.lastUpdated}</span>
                  {renderSortIcon('lastUpdated')}
                </button>
              </th>
              <th
                scope="col"
                className="px-3 py-2.5 text-xs font-semibold text-gray-600 dark:text-slate-300 text-right whitespace-nowrap"
              >
                <span className="sr-only">{t.board.table.columns.actions}</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100 dark:divide-slate-800">
            {pageItems.map((job) => {
              const nextRound = getNextScheduledInterviewRound(job, currentTime);
              const nextInterviewText = formatNextScheduledInterview(nextRound, language);
              const localizedUpdated = formatLastUpdatedDate(job, language);
              const exactUpdated = formatUpdatedAt(job.updatedAt, job.lastUpdated, language);
              const salaryText = job.salary?.trim() || null;
              const locationText = job.location?.trim() || null;

              return (
                <tr
                  key={job.id}
                  data-testid="job-table-row"
                  onClick={(event) => handleRowClick(event, job)}
                  className="hover:bg-gray-50/80 dark:hover:bg-slate-800/60 transition-colors cursor-pointer"
                >
                  <td className="px-3 py-2.5 align-middle">
                    <div
                      className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2 max-w-[150px] xl:max-w-[190px]"
                      title={job.company}
                    >
                      <JobCompanyLogo job={job} />
                      <span className="truncate">{job.company}</span>
                    </div>
                  </td>
                  <td className="px-3 py-2.5 align-middle">
                    <div
                      className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate max-w-[175px] xl:max-w-[230px]"
                      title={job.position}
                    >
                      {job.position}
                    </div>
                  </td>
                  <td className="px-3 py-2.5 align-middle whitespace-nowrap">
                    <span
                      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border whitespace-nowrap ${APPLICATION_STATUS_THEME[job.status].pill}`}
                    >
                      {t.board.status[job.status]}
                    </span>
                  </td>
                  <td className="px-3 py-2.5 align-middle">
                    {salaryText ? (
                      <div
                        className="text-xs font-medium text-slate-700 dark:text-slate-200 truncate max-w-[110px]"
                        title={salaryText}
                      >
                        {salaryText}
                      </div>
                    ) : (
                      <span className="text-xs text-gray-400 dark:text-slate-500">
                        {MISSING_VALUE_PLACEHOLDER}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 align-middle">
                    {locationText ? (
                      <div
                        className="text-xs text-gray-600 dark:text-slate-300 truncate max-w-[120px]"
                        title={locationText}
                      >
                        {locationText}
                      </div>
                    ) : (
                      <span className="text-xs text-gray-400 dark:text-slate-500">
                        {MISSING_VALUE_PLACEHOLDER}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 align-middle whitespace-nowrap">
                    {nextInterviewText ? (
                      <span className="inline-flex items-center gap-1.5 text-xs text-slate-700 dark:text-slate-200 tabular-nums">
                        <Calendar className="w-3.5 h-3.5 text-gray-400 dark:text-slate-400 shrink-0" aria-hidden="true" />
                        <span>{nextInterviewText}</span>
                      </span>
                    ) : (
                      <span className="text-xs text-gray-400 dark:text-slate-500">
                        {MISSING_VALUE_PLACEHOLDER}
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 align-middle whitespace-nowrap">
                    <time
                      dateTime={job.updatedAt || job.lastUpdated}
                      title={exactUpdated}
                      className="text-xs text-gray-600 dark:text-slate-400 tabular-nums"
                    >
                      {localizedUpdated}
                    </time>
                  </td>
                  <td className="px-3 py-2.5 align-middle whitespace-nowrap text-right">
                    <div className="inline-flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          onMoveTo(job, event.currentTarget);
                        }}
                        aria-label={`${t.board.moveTo} ${job.company}`}
                        aria-haspopup="dialog"
                        aria-expanded={activeMoveJobId === job.id}
                        className={`min-h-8 px-2 py-1 rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-medium text-gray-700 dark:text-slate-200 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors ${focusRing}`}
                      >
                        {t.board.moveCompact}
                      </button>
                      <button
                        type="button"
                        onClick={(event) => {
                          event.stopPropagation();
                          event.currentTarget.focus({ preventScroll: true });
                          onView(job);
                        }}
                        aria-label={`${t.board.viewDetails}: ${job.company} — ${job.position}`}
                        className={`min-h-8 px-2 py-1 rounded-lg text-xs font-medium text-primary dark:text-blue-400 hover:bg-primary/10 dark:hover:bg-primary/20 transition-colors ${focusRing}`}
                      >
                        {t.board.table.detailsButton}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {paginationNav}
    </div>
  );
};
