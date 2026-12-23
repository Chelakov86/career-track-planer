import { JobCompanyLogo } from './JobCompanyLogo';
import React from 'react';
import { JobActivity } from '../lib/analytics';
import { ApplicationStatus, JobApplication, Language } from '../types';
import { TRANSLATIONS } from '../constants';
import { formatLocalizedDateOnly } from '../lib/date';
import { APPLICATION_STATUS_THEME } from '../lib/statusTheme';

export type ActivityType = 'added' | 'applied' | 'rejected' | 'interviews';

interface AnalyticsJobListProps {
  items: JobActivity[];
  activeFilter: ActivityType | null;
  onSelectJob: (job: JobApplication) => void;
  language: Language;
}

interface BadgeStyle {
  label: string;
  classes: string;
}

export const AnalyticsJobList: React.FC<AnalyticsJobListProps> = ({
  items,
  activeFilter,
  onSelectJob,
  language,
}) => {
  const t = TRANSLATIONS[language];

  const badgeStyles: Record<ActivityType, BadgeStyle> = {
    added: { label: t.dashboard.added, classes: APPLICATION_STATUS_THEME[ApplicationStatus.TO_APPLY].pill },
    applied: { label: t.dashboard.applied, classes: APPLICATION_STATUS_THEME[ApplicationStatus.APPLIED].pill },
    rejected: { label: t.dashboard.rejected, classes: APPLICATION_STATUS_THEME[ApplicationStatus.REJECTED].pill },
    interviews: { label: t.dashboard.interviewsSeries, classes: APPLICATION_STATUS_THEME[ApplicationStatus.INTERVIEW].pill },
  };

  const visibleItems = activeFilter
    ? items.filter(item => item[activeFilter] > 0)
    : items;

  if (visibleItems.length === 0) {
    return (
      <p
        className="text-sm text-gray-500 dark:text-slate-400"
        data-testid="analytics-job-list-empty"
      >
        {t.dashboard.noApplicationDataInPeriod}
      </p>
    );
  }

  return (
    <ul className="space-y-2 max-h-72 overflow-y-auto custom-scrollbar" data-testid="analytics-job-list">
      {visibleItems.map(item => {
        const showBadges = !activeFilter;
        const allBadges: { type: ActivityType; count: number }[] = [
          { type: 'added', count: item.added },
          { type: 'applied', count: item.applied },
          { type: 'rejected', count: item.rejected },
          { type: 'interviews', count: item.interviews },
        ];
        const badges = showBadges ? allBadges.filter(badge => badge.count > 0) : [];

        return (
          <li key={item.job.id}>
            <button
              type="button"
              data-testid="analytics-job-row"
              onClick={event => {
                event.currentTarget.focus({ preventScroll: true });
                onSelectJob(item.job);
              }}
              className="w-full flex items-center gap-3 text-left p-2 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/60 hover:border-primary/40 dark:hover:border-primary/40 hover:bg-white dark:hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 transition-colors"
            >
              <div className="flex-1 min-w-0">
                <p className="text-sm font-medium text-gray-800 dark:text-white truncate">
                  {item.job.position}
                </p>
                <p className="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
                  <JobCompanyLogo job={item.job} />
                  <span className="truncate">{item.job.company}</span>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1 justify-end">
                {badges.map(badge => (
                  <span
                    key={badge.type}
                    data-testid={`analytics-badge-${badge.type}`}
                    className={`text-xs px-2 py-0.5 rounded-full border font-medium ${badgeStyles[badge.type].classes}`}
                  >
                    {badgeStyles[badge.type].label}{badge.count > 1 ? ` ×${badge.count}` : ''}
                  </span>
                ))}
              </div>
              <span className="text-xs text-gray-500 dark:text-slate-400 flex-shrink-0">
                {formatLocalizedDateOnly(item.lastActivity, language) || item.lastActivity}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
};
