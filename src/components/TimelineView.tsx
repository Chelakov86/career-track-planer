import { JobCompanyLogo } from './JobCompanyLogo';
import { useState } from 'react';
import { Calendar, ChevronDown, Search } from 'lucide-react';
import { ApplicationEvent, ApplicationStatus, JobApplication, Language, TimelineEventType } from '../types';
import { TRANSLATIONS } from '../constants';
import { useActivity } from '../hooks/useActivity';
import { Activity } from '../lib/activity';
import { bucketKey } from '../lib/analytics';
import { getGoogleCalendarUrl } from '../lib/calendar';
import { formatLocalDate, formatLocalizedDateOnly } from '../lib/date';
import { APPLICATION_STATUS_THEME, getTimelineEventTheme } from '../lib/statusTheme';
import { JobModal } from './JobModal';

interface TimelineViewProps {
  jobs: JobApplication[];
  events: ApplicationEvent[];
  language: Language;
  loading: boolean;
  failed: boolean;
}

const PAGE_SIZE = 50;
const focus = 'focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

function ActivityRow({ item, language, open }: {
  item: Activity;
  language: Language;
  open: (job: JobApplication) => void;
}) {
  const { event, round, job, date, type } = item;
  const t = TRANSLATIONS[language];
  const theme = getTimelineEventTheme(type, event?.toStatus);
  const pill = 'rounded-full border px-2 py-0.5 text-xs font-medium';
  const status = (value: ApplicationStatus) => (
    <span className={`${pill} ${APPLICATION_STATUS_THEME[value].pill}`}>{t.board.status[value]}</span>
  );

  return (
    <>
      <span className={`absolute -left-1.5 top-6 w-3 h-3 rounded-full ring-4 ring-background-light dark:ring-background-dark ${theme.dot}`} />
      <div className="flex items-center rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-primary dark:hover:border-primary">
        <button type="button" data-testid="activity-row" className={`flex-1 min-w-0 text-left p-4 rounded-xl [overflow-wrap:anywhere] ${focus}`}
          onClick={e => {
            e.currentTarget.focus({ preventScroll: true });
            open(job);
          }}>
          <span className="flex flex-wrap justify-between items-baseline gap-x-4 gap-y-1">
            <span className="flex items-center gap-2 min-w-0 font-bold">
              <JobCompanyLogo job={job} />
              <span className="min-w-0">{job.company}</span>
            </span>
            <time dateTime={date} className="text-xs tabular-nums text-gray-600 dark:text-slate-400">
              {event?.backfilled && <span className="mr-2">{t.timeline.approximate}</span>}
              {formatLocalizedDateOnly(date, language)} {round?.startTime?.slice(0, 5)}
            </time>
          </span>
          <span className="block text-gray-600 dark:text-slate-300">{job.position}</span>
          <span className="mt-2 flex flex-wrap items-center gap-2">
            {event ? <>
              {event.fromStatus === null ? t.timeline.eventTypes.jobAdded : <>{status(event.fromStatus)} →</>}
              {status(event.toStatus)}
            </> : <>
              <span className={`${pill} ${theme.pill}`}>{t.interviewRound.statuses[round.status]}</span>
              {round.roundName}
            </>}
          </span>
        </button>
        {round?.status === 'scheduled' && (
          <a className={`p-3 mr-1 rounded-lg text-primary dark:text-blue-400 ${focus}`}
            href={getGoogleCalendarUrl(round)} target="_blank" rel="noopener noreferrer"
            aria-label={t.interviewRound.addToCalendar} title={t.interviewRound.addToCalendar}>
            <Calendar size={20} />
          </a>
        )}
      </div>
    </>
  );
}

export function TimelineView({ jobs, events, language, loading, failed }: TimelineViewProps) {
  const t = TRANSLATIONS[language];
  const labels = t.timeline;
  const types = labels.eventTypes;
  const filters: Record<TimelineEventType, string> = {
    job_added: types.jobAdded,
    job_applied: types.jobApplied,
    job_offer: t.board.status.OFFER,
    job_rejected: types.jobRejected,
    status_changed: types.statusChanged,
    interview_scheduled: types.interviewScheduled,
    interview_completed: types.interviewCompleted,
    interview_feedback: types.awaitingFeedback,
  };
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<TimelineEventType[]>([]);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [collapsed, setCollapsed] = useState<string[]>([]);
  const [viewing, setViewing] = useState<JobApplication | null>(null);
  const { upcoming, history, now } = useActivity(jobs, events);
  const search = query.trim().toLocaleLowerCase(language);
  const counts = new Map<TimelineEventType, number>();
  const matching = [...upcoming, ...history].filter(({ job, type }) => {
    if (search && ![job.position, job.company].some(value => value.toLocaleLowerCase(language).includes(search))) return false;
    counts.set(type, (counts.get(type) ?? 0) + 1);
    return true;
  });
  const results = matching.filter(item => !selected.length || selected.includes(item.type));
  const today = formatLocalDate(now);
  const monday = bucketKey(today, 'week');
  const pinned = new Set(upcoming);
  const groups = new Map<string, Activity[]>();
  for (const item of results.slice(0, limit)) {
    const key = pinned.has(item) ? 'upcoming' : item.date === today ? 'today'
      : item.date >= monday && item.date < today ? 'week' : item.date.slice(0, 7);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }

  function jump() {
    const key = groups.has('today') ? 'today' : [...groups.keys()].find(k => k !== 'upcoming') ?? 'upcoming';
    setCollapsed(previous => previous.filter(k => k !== key));
    const heading = document.getElementById('heading-' + key);
    heading?.focus({ preventScroll: true });
    heading?.scrollIntoView({ block: 'start' });
  }

  function chip(type: TimelineEventType | null) {
    const active = type ? selected.includes(type) : !selected.length;
    return (
      <button type="button" key={type ?? 'all'} aria-pressed={active} onClick={() => {
        setSelected(!type ? [] : active ? selected.filter(value => value !== type) : [...selected, type]);
        setLimit(PAGE_SIZE);
      }} className={`shrink-0 flex items-center gap-2 rounded-full px-3 py-2 text-xs font-semibold ${focus} ${active
        ? 'bg-primary text-white' : 'bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 hover:border-primary'}`}>
        {type ? filters[type] : labels.allEvents}
        <span className="tabular-nums rounded-full px-1.5 bg-black/10 dark:bg-white/10">{type ? counts.get(type) ?? 0 : matching.length}</span>
      </button>
    );
  }

  return (
    <div className="max-w-4xl mx-auto pb-10 text-sm text-gray-900 dark:text-white">
      <div className="flex flex-wrap gap-4 items-center justify-between mb-4">
        <h1 className="text-2xl font-bold">{labels.title}</h1>
        <label className="relative w-full lg:w-80">
          <Search size={16} className="absolute left-3 top-3 text-gray-500 dark:text-slate-400" />
          <input value={query} aria-label={t.board.filters.search} placeholder={labels.search}
            onChange={e => { setQuery(e.target.value); setLimit(PAGE_SIZE); }}
            className={`h-10 w-full pl-10 pr-3 rounded-lg bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 ${focus}`} />
        </label>
      </div>
      {loading ? <p role="status" className="text-gray-600 dark:text-slate-400">{labels.loading}</p> : failed ? <p role="alert" className="text-red-600 dark:text-red-400">{labels.error}</p> : <>
        <div role="group" aria-label={labels.filters} className="flex gap-2 p-1 overflow-x-auto md:flex-wrap">
          {chip(null)}
          {(Object.keys(filters) as TimelineEventType[]).map(chip)}
        </div>
        <div className="flex justify-between items-center py-4">
          <span role="status" className="text-gray-600 dark:text-slate-400">
            {results.length ? labels.eventCount.replace('{count}', String(results.length))
              : query.trim() || selected.length ? labels.noMatches : labels.noEvents}
          </span>
          {!!results.length && <button type="button" className={`font-semibold text-primary dark:text-blue-400 py-2 ${focus}`} onClick={jump}>{labels.jump}</button>}
        </div>
        {[...groups].map(([key, items]) => {
          const expanded = !collapsed.includes(key);
          const title = key === 'today' || key === 'week' || key === 'upcoming' ? labels[key]
            : new Date(key + '-01T00:00:00').toLocaleDateString(language, { month: 'long', year: 'numeric' });
          return (
            <section key={key} className="mb-5">
              <h2>
                <button type="button" id={'heading-' + key} aria-expanded={expanded} aria-controls={'group-' + key}
                  className={`flex items-center gap-2 py-2 text-lg font-bold scroll-mt-4 ${focus}`}
                  onClick={() => setCollapsed(expanded ? [...collapsed, key] : collapsed.filter(k => k !== key))}>
                  <ChevronDown size={18} className={expanded ? '' : '-rotate-90'} />{title}
                </button>
              </h2>
              <ul id={'group-' + key} hidden={!expanded} className="ml-2 border-l-2 border-gray-300 dark:border-slate-700">
                {items.map(item => (
                  <li key={item.id} className="relative pl-5 py-1.5">
                    <ActivityRow item={item} language={language} open={setViewing} />
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {limit < results.length && <button type="button" onClick={() => setLimit(limit + PAGE_SIZE)}
          className={`block mx-auto px-5 py-3 bg-primary text-white font-semibold rounded-lg ${focus}`}>{labels.more}</button>}
      </>}
      {viewing && <JobModal initialData={viewing} language={language} mode="view" onSave={() => {}} onCancel={() => setViewing(null)} />}
    </div>
  );
}
