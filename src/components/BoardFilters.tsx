import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, X } from 'lucide-react';
import { TRANSLATIONS } from '../constants';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { formatLocalDate, formatLocalizedDateOnly } from '../lib/date';
import { BoardSelection, emptySelection, quickFilters, selectBoardJobs, toggleStatus } from '../lib/jobBoardSelection';
import { ApplicationStatus, JobApplication, Language } from '../types';

type Field = 'status' | 'dateAdded' | 'lastUpdated' | 'search';
export type FilterEditor = Field | 'menu';
type Quick = keyof typeof quickFilters;

interface Props {
  language: Language;
  jobs: JobApplication[];
  unavailable: boolean;
  mobile: boolean;
  value: BoardSelection;
  onChange: (selection: BoardSelection) => void;
  editor: FilterEditor | null;
  open: (field: FilterEditor | null) => void;
}

const fields: Field[] = ['status', 'dateAdded', 'lastUpdated', 'search'];
const shortcuts: Quick[] = ['toApply', 'offers', 'rejected'];
const tabs: Quick[] = ['all', 'active'];
const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 min-h-11 sm:min-h-9 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-700 focus-visible:ring-2 focus-visible:ring-primary';
const selected = 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300';
const input = 'min-w-0 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 dark:bg-slate-900 dark:border-slate-600 focus:ring-2 focus:ring-primary';

function clearField(value: BoardSelection, field: Field): BoardSelection {
  switch (field) {
    case 'status': return { ...value, statuses: undefined, excludeStatuses: false };
    case 'search': return { ...value, searchQuery: '' };
    case 'dateAdded': return { ...value, dateAddedFrom: '', dateAddedTo: '' };
    case 'lastUpdated': return { ...value, lastUpdatedFrom: '', lastUpdatedTo: '' };
  }
}

export function activeFields(value: BoardSelection) {
  return fields.filter(field => {
    switch (field) {
      case 'status': return value.statuses?.length;
      case 'search': return value.searchQuery.trim();
      case 'dateAdded': return value.dateAddedFrom || value.dateAddedTo;
      case 'lastUpdated': return value.lastUpdatedFrom || value.lastUpdatedTo;
    }
  });
}

function preset(key: Quick): BoardSelection {
  return { ...emptySelection, statuses: quickFilters[key] };
}

export function BoardFilters(props: Props) {
  const { language, jobs, value, onChange, editor, open, mobile, unavailable } = props;
  const { filters: f, labels, status } = TRANSLATIONS[language].board;
  const names = { ...labels, search: f.search };
  const quickNames = { all: f.allStatuses, active: f.active, toApply: status.TO_APPLY, offers: f.offers, rejected: status.REJECTED };
  const active = activeFields(value);
  const activeCount = React.useMemo(() => selectBoardJobs(jobs, preset('active')).length, [jobs]);
  const [expanded, setExpanded] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const all = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (active.length <= 2) setExpanded(false);
  }, [active.length]);

  useEffect(() => {
    if (!editor || mobile) return;
    const outside = (e: PointerEvent) => {
      const target = e.target as HTMLElement;
      if (!root.current?.contains(target) && !target.closest('[aria-controls="desktop-filters-panel"]')) open(null);
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [mobile, editor, open]);

  function describe(field: Field) {
    if (field === 'search') return value.searchQuery.trim();
    if (field === 'status') return [value.excludeStatuses && f.exclude, value.statuses?.map(s => status[s]).join(', ')].filter(Boolean).join(' · ');
    const date = (day: string) => day ? formatLocalizedDateOnly(day, language) : '…';
    return date(value[`${field}From`]) + ' – ' + date(value[`${field}To`]);
  }

  return <div ref={root} className="relative shrink-0 text-sm text-slate-700 dark:text-slate-200">
    <div role="group" aria-label={f.quick} className="flex items-center gap-2 border-b border-gray-200 dark:border-slate-700">
      {tabs.map(key => {
        const statuses = quickFilters[key];
        const pressed = key === 'all' ? !active.length : active.length === 1 && !value.excludeStatuses &&
          value.statuses?.length === statuses.length && statuses.every(s => value.statuses?.includes(s));
        return <button key={key} ref={key === 'all' ? all : undefined} type="button" aria-pressed={pressed}
          className={`${button} !rounded-none border-b-2 ${pressed ? 'border-primary text-primary dark:text-blue-400' : 'border-transparent'}`}
          onClick={() => { onChange(preset(key)); open(null); }}>
          {quickNames[key]}
          <span className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${pressed ? selected : 'bg-gray-100 dark:bg-slate-800'}`}>
            {unavailable ? '–' : key === 'all' ? jobs.length : activeCount}
          </span>
        </button>;
      })}
      <button type="button" className={`${button} ml-auto`} aria-expanded={editor === 'status'}
        onClick={() => open(editor === 'status' ? null : 'status')}>
        {labels.status} <ChevronDown size={15} />
      </button>
    </div>
    {active.length > 0 && <div className="flex flex-wrap gap-2 items-center pt-2" data-testid="filter-chips">
      {active.slice(0, expanded ? undefined : 2).map(field => (
        <div key={field} className={`inline-flex max-w-full items-center rounded-lg border border-blue-200 dark:border-blue-900 ${selected}`}>
          <button type="button" className={`${button} min-w-0 !pr-0`} aria-expanded={editor === field}
            onClick={() => open(field)}>
            <span className="truncate max-w-[14rem]">{names[field]} · {describe(field)}</span>
            <ChevronDown size={14} className="shrink-0" />
          </button>
          <button type="button" className={button} aria-label={f.removeFilter + ': ' + names[field]}
            onClick={() => { onChange(clearField(value, field)); open(null); all.current?.focus(); }}><X size={15} /></button>
        </div>
      ))}
      {active.length > 2 && <button type="button" className={button} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? f.fewerRules : f.moreRules.replace('{count}', String(active.length - 2))}
      </button>}
    </div>}
    {editor && <Editor key={mobile ? 'sheet' : editor} {...props} fallback={all} initial={editor} quickNames={quickNames} />}
  </div>;
}

const Editor: React.FC<Props & {
  initial: FilterEditor;
  fallback: { current: HTMLButtonElement | null };
  quickNames: Record<Quick, string>;
}> = ({
  value, onChange, jobs, language, mobile, unavailable, open, initial, fallback, quickNames,
}) => {
  const board = TRANSLATIONS[language].board;
  const { filters: f, labels, status } = board;
  const names = { ...labels, search: f.search };
  const [draft, setDraft] = useState(value);
  const current = mobile ? draft : value;
  const update = mobile ? setDraft : onChange;
  const [field, setField] = useState(initial);
  const [query, setQuery] = useState('');
  const [exclude, setExclude] = useState(Boolean(current.excludeStatuses));
  const panel = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Keep the original opener even when Strict Mode replays the focus effects.
  const [trigger] = useState(() => document.activeElement as HTMLElement | null);
  useEffect(() => () => {
    if (document.activeElement === document.body) {
      (trigger?.isConnected ? trigger : fallback.current)?.focus();
    }
  }, [fallback, trigger]);
  useFocusTrap(panel, mobile, heading);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [field]);
  const count = mobile ? selectBoardJobs(jobs, current).length : 0;
  const matches = (name: string) => name.toLowerCase().includes(query.trim().toLowerCase());
  const quick = shortcuts.filter(key => matches(quickNames[key]));
  const groups = [
    { title: f.application, keys: ['status', 'search'] as const },
    { title: f.period, keys: ['dateAdded', 'lastUpdated'] as const },
  ].map(group => ({ ...group, keys: group.keys.filter(key => matches(names[key])) }));

  const content = <div ref={panel} role="dialog" aria-modal={mobile || undefined} aria-labelledby="filter-sheet-title"
    id={mobile ? undefined : 'desktop-filters-panel'} data-testid={mobile ? undefined : 'desktop-filters-panel'}
    className={`flex flex-col rounded-xl bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 shadow-xl p-4 gap-3 ${mobile
      ? 'absolute inset-x-0 bottom-0 max-h-[85dvh] pb-[max(1rem,env(safe-area-inset-bottom))]'
      : 'absolute right-0 top-full z-30 mt-1 w-96 max-h-[55vh]'}`}>
    <div className="flex items-center gap-2">
      {field !== 'menu' && <button type="button" className={button} onClick={() => { setQuery(''); setField('menu'); }}>← {f.status}</button>}
      <h3 ref={heading} tabIndex={-1} id="filter-sheet-title" className="font-semibold focus:outline-none">{field === 'menu' ? f.status : names[field]}</h3>
      <button type="button" aria-label={board.close} className={`${button} ml-auto`} onClick={() => open(null)}><X size={18} /></button>
    </div>
    <div className="overflow-y-auto overscroll-contain space-y-3 p-1">
      {field === 'menu' && <>
        <input type="search" className={input} placeholder={f.fields} aria-label={f.fields} value={query} onChange={e => setQuery(e.target.value)} />
        {!!quick.length && <fieldset><legend className="font-semibold">{f.quick}</legend>
          {quick.map(key => <button key={key} type="button"
            onClick={() => { update(preset(key)); setExclude(false); if (!mobile) open(null); }}
            className={`${button} aria-pressed:bg-blue-100 dark:aria-pressed:bg-blue-950`}
            aria-pressed={activeFields(current).length === 1 && current.statuses?.length === 1 && current.statuses[0] === quickFilters[key][0] && !current.excludeStatuses}>
            {quickNames[key]}
          </button>)}
        </fieldset>}
        {groups.map(group => group.keys.length > 0 && <fieldset key={group.title}>
          <legend className="font-semibold">{group.title}</legend>
          {group.keys.map(key => <button key={key} type="button" className={button} onClick={() => setField(key)}>
            {activeFields(current).includes(key) && <Check size={14} />}{names[key]}
          </button>)}
        </fieldset>)}
        {!quick.length && groups.every(group => !group.keys.length) && <p role="status">{f.noFields}</p>}
      </>}
      {field === 'status' && <>
        <div className="flex gap-2">
          {[false, true].map(mode => <button type="button" key={String(mode)} aria-pressed={exclude === mode}
            className={`${button} ${exclude === mode ? selected : ''}`}
            onClick={() => {
              setExclude(mode);
              if (current.statuses?.length) {
                update(!mode && current.statuses.length === Object.values(ApplicationStatus).length
                  ? clearField(current, 'status')
                  : { ...current, excludeStatuses: mode });
              }
            }}>{exclude === mode && <Check size={15} />}{mode ? f.exclude : f.include}</button>)}
        </div>
        <div className="flex flex-wrap gap-2">
          {Object.values(ApplicationStatus).map(s => {
            const checked = Boolean(current.statuses?.includes(s));
            return <button key={s} type="button" aria-pressed={checked}
              className={`${button} border dark:border-slate-600 ${checked ? selected : ''}`}
              onClick={() => update(toggleStatus(current, s, exclude))}>
              {checked && <Check size={15} />}{status[s]}
            </button>;
          })}
        </div>
      </>}
      {field === 'search' && <input className={input} aria-label={f.search} value={current.searchQuery}
        onChange={e => update({ ...current, searchQuery: e.target.value })} />}
      {(field === 'dateAdded' || field === 'lastUpdated') &&
        <DateEditor field={field} language={language} value={current} onChange={update} />}
      {field !== 'menu' && <button type="button" className={button} onClick={() => {
        update(clearField(current, field));
        if (field === 'status') setExclude(false);
      }}>{f.removeFilter}</button>}
    </div>
    <button type="button" className={`${button} text-primary dark:text-blue-300`} onClick={() => {
      update(emptySelection);
      setExclude(false);
    }}>{f.reset}</button>
    {mobile && <div className="flex gap-2">
      <button type="button" className={button} onClick={() => open(null)}>{board.cancel}</button>
      <button type="button" disabled={unavailable} className={`${button} flex-1 bg-primary text-white hover:!bg-blue-700`}
        onClick={() => { onChange(draft); open(null); }}>
        <span aria-live="polite">{unavailable ? '–' : count === 1 ? f.applyOne : f.apply.replace('{count}', String(count))}</span>
      </button>
    </div>}
  </div>;

  return mobile ? <div className="fixed inset-0 z-50 bg-black/40" onClick={e => {
    if (e.target === e.currentTarget) open(null);
  }}>{content}</div> : content;
}

function DateEditor({ field, language, value, onChange }: Pick<Props, 'language' | 'value' | 'onChange'> & { field: 'dateAdded' | 'lastUpdated' }) {
  const { filters: f, labels } = TRANSLATIONS[language].board;
  const from = value[`${field}From`];
  const to = value[`${field}To`];
  function range(start: string, end: string) {
    onChange({ ...value, [field + 'From']: start, [field + 'To']: end });
  }
  return <>
    <div className="grid grid-cols-2 gap-2">
      <label>{f.from}<input className={input} type="date" aria-label={labels[field] + ' ' + f.from} value={from}
        onChange={({ target: { value: start } }) => range(start, to && start > to ? start : to)} /></label>
      <label>{f.to}<input className={input} type="date" aria-label={labels[field] + ' ' + f.to} value={to}
        onChange={({ target: { value: end } }) => range(end && end < from ? end : from, end)} /></label>
    </div>
    <div className="flex flex-wrap">
      {[7, 30, 0].map(days => <button key={days} type="button" className={button} onClick={() => {
        const today = new Date();
        const start = new Date(today);
        start.setDate(days ? today.getDate() - days : 1);
        range(formatLocalDate(start), formatLocalDate(today));
      }}>{days === 7 ? f.last7Days : days === 30 ? f.last30Days : f.thisMonth}</button>)}
    </div>
  </>;
}
