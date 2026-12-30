import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { TRANSLATIONS } from '../constants';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { BoardClock, useBoardHistory } from '../hooks/useBoardDates';
import { Age, ages, Bounds, DateContext, DateField, dateFields, DateRule, historyScope, periods, resolveDates } from '../lib/boardDates';
import { calendarDaysBetween, formatLocalizedDateOnly } from '../lib/date';
import { BoardSelection, emptySelection, quickFilters, evaluateBoard, selectBoardJobs, toggleStatus, needsRounds, ruleFields, RuleField, textFilter, textFields, TextField, TextRule, withTextRule } from '../lib/jobBoardSelection';
import { ApplicationStatus, JobApplication, Language } from '../types';

type Field = RuleField | 'roundCount' | 'roundStatuses' | 'status' | DateField | Age | 'search';
export type FilterEditor = Field | 'menu';
type Quick = keyof typeof quickFilters | 'interviews' | 'feedback';
const roundStatuses = ['scheduled', 'completed', 'awaiting_feedback'] as const;

interface Props {
  shortcutsEnabled: boolean;
  onShortcutsChange: (enabled: boolean) => void;
  clock: BoardClock;
  roundsUnavailable: boolean;
  retryRounds: () => void;
  evidence: { approximate: number; unknown: number };
  language: Language;
  jobs: JobApplication[];
  unavailable: boolean;
  mobile: boolean;
  value: BoardSelection;
  onChange: (selection: BoardSelection) => void;
  editor: FilterEditor | null;
  open: (field: FilterEditor | null) => void;
}

const fields: Field[] = ['status', ...ruleFields, 'roundCount', 'roundStatuses', ...dateFields, ...ages, 'search'];
const shortcuts: (keyof typeof quickFilters)[] = ['toApply', 'offers', 'rejected'];
const tabs = ['all', 'active', 'interviews', 'feedback'] as const;
const button = 'inline-flex items-center justify-center gap-1.5 rounded-lg px-3 min-h-11 sm:min-h-9 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-700 focus:ring-2 focus:ring-primary/50';
const iconButton = button + ' min-w-11 sm:min-w-0 shrink-0';
const selected = 'bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300';
const input = 'min-h-11 sm:min-h-0 min-w-0 w-full rounded-lg border border-gray-300 bg-white px-2 py-2 dark:bg-slate-800 dark:border-slate-600 focus:border-transparent dark:focus:border-transparent focus:ring-2 focus:ring-primary/50';

function isDateField(field: FilterEditor): field is DateField {
  return dateFields.some(key => field === key);
}

function clearField(value: BoardSelection, field: Field): BoardSelection {
  if (isDateField(field)) return { ...value, dates: { ...value.dates, [field]: undefined } };
  switch (field) {
    default: return withTextRule(value, field);
    case 'status': return { ...value, statuses: undefined, excludeStatuses: false };
    case 'search': return { ...value, searchQuery: '' };
    case 'roundCount': case 'roundStatuses': case 'statusDays': case 'appliedDays': return { ...value, [field]: undefined };
  }
}

export function activeFields(value: BoardSelection) {
  return fields.filter(field => {
    if (isDateField(field)) return value.dates?.[field];
    switch (field) {
      default: return value.textRules?.[field];
      case 'status': return value.statuses?.length;
      case 'search': return value.searchQuery.trim();
      case 'roundCount': case 'roundStatuses': case 'statusDays': case 'appliedDays': return value[field];
    }
  });
}

function preset(key: Quick): BoardSelection {
  if (key === 'interviews') return { ...emptySelection, dates: { nextInterview: { from: '', to: '' } } };
  if (key === 'feedback') return { ...emptySelection, roundStatuses: ['awaiting_feedback'] };
  return { ...emptySelection, statuses: quickFilters[key] };
}

export function BoardFilters(props: Props) {
  const { language, jobs, value, onChange, editor, open, mobile, unavailable } = props;
  const { filters: f, status } = TRANSLATIONS[language].board;
  const names = fieldNames(language);
  const quickNames = { interviews: f.interviews, feedback: f.feedback, all: f.allStatuses, active: f.active, toApply: status.TO_APPLY, offers: f.offers, rejected: status.REJECTED };
  const active = activeFields(value);
  const counts = React.useMemo(() => ({
    all: jobs.length,
    active: selectBoardJobs(jobs, preset('active')).length,
    interviews: selectBoardJobs(jobs, preset('interviews'), props.clock.context).length,
    feedback: selectBoardJobs(jobs, preset('feedback')).length,
  }), [jobs, props.clock.context]);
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
    if (field === 'roundStatuses') return value.roundStatuses.map(s => TRANSLATIONS[language].interviewRound.statuses[s]).join(', ');
    if (field === 'roundCount' || field === 'statusDays' || field === 'appliedDays') {
      const { min, max } = value[field];
      return min == null ? f.atMost + ' ' + max : max == null ? f.atLeast + ' ' + min : min + ' – ' + max;
    }
    if (!isDateField(field)) {
      const rule = value.textRules[field];
      if (rule.operator === 'empty' || rule.operator === 'present') return f[rule.operator];
      return [f[rule.operator], rule.values.join(', ')].filter(Boolean).join(' · ');
    }
    const date = (day: string) => day ? formatLocalizedDateOnly(day, language) : '…';
    const range = value.dates[field];
    if (typeof range === 'number') return (field === 'nextInterview' ? f.future : f.rolling).replace('{count}', String(range));
    if (typeof range === 'string') return f[range];
    if (!range.from && !range.to) return f.upcoming;
    return date(range.from) + ' – ' + date(range.to);
  }

  return <div ref={root} className="relative shrink-0 text-sm text-slate-700 dark:text-slate-200">
    <div role="group" aria-label={f.quick} className="flex items-center gap-1 overflow-x-auto whitespace-nowrap border-b border-gray-200 dark:border-slate-700">
      {tabs.map(key => {
        const next = value.dates?.nextInterview;
        const pressed = key === 'all' ? !active.length : active.length === 1 && (
          key === 'interviews' ? Boolean(next && typeof next === 'object' && !next.from && !next.to) :
          key === 'feedback' ? value.roundStatuses?.length === 1 && value.roundStatuses[0] === 'awaiting_feedback' :
          !value.excludeStatuses && value.statuses?.length === quickFilters.active.length &&
            quickFilters.active.every(s => value.statuses?.includes(s))
        );
        const unknown = unavailable || (props.roundsUnavailable && needsRounds(preset(key)));
        return <button key={key} title={key === 'interviews' ? f.upcoming : undefined} ref={key === 'all' ? all : undefined} type="button" aria-pressed={pressed}
          className={`${button} !rounded-none border-b-2 ${pressed ? 'border-primary text-primary dark:text-blue-400' : 'border-transparent'}`}
          onClick={() => { onChange(preset(key)); open(null); }}>
          {quickNames[key]}
          <span className={`rounded-full px-2 py-0.5 text-xs tabular-nums ${pressed ? selected : 'bg-gray-100 dark:bg-slate-800'}`}>
            {unknown ? '–' : counts[key]}
          </span>
        </button>;
      })}
      {(['status', 'location', 'appliedOn', 'nextInterview'] as const).map(field =>
        <button key={field} type="button" className={button + (field === 'status' ? ' ml-auto' : '')}
          aria-expanded={editor === field} onClick={() => open(editor === field ? null : field)}>
          {names[field]} <ChevronDown size={15} />
        </button>)}
    </div>
    {active.length > 0 && <div className="flex flex-wrap gap-2 items-center pt-2" data-testid="filter-chips">
      {active.slice(0, expanded ? undefined : 2).map(field => (
        <div key={field} className={`inline-flex max-w-full items-center rounded-lg border border-primary/30 bg-primary/10 text-primary dark:bg-primary/20 dark:text-blue-400`}>
          <button type="button" className={`${button} min-w-0 !pr-0`} aria-expanded={editor === field}
            onClick={() => open(field)}>
            <span className="truncate max-w-[14rem]">{names[field]} · {describe(field)}</span>
            <ChevronDown size={14} className="shrink-0" />
          </button>
          <button type="button" className={iconButton} aria-label={f.removeFilter + ': ' + names[field]}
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
  value, onChange, jobs, language, mobile, unavailable: jobsUnavailable, roundsUnavailable, retryRounds, clock, evidence, open, initial, fallback, quickNames, shortcutsEnabled, onShortcutsChange,
}) => {
  const board = TRANSLATIONS[language].board;
  const { filters: f, status } = board;
  const names = fieldNames(language);
  const [draft, setDraft] = useState(value);
  const current = mobile ? draft : value;
  const update = mobile ? setDraft : onChange;
  const [field, setField] = useState(initial);
  // Remount editors on reset so invalid drafts are discarded too.
  const [editorRevision, resetEditor] = React.useReducer(n => n + 1, 0);
  const [query, setQuery] = useState('');
  const [exclude, setExclude] = useState(Boolean(current.excludeStatuses));
  const panel = useRef<HTMLDivElement>(null);
  useFocusTrap(panel, true, undefined, fallback);
  useEffect(() => { panel.current?.querySelector('button')?.focus({ preventScroll: true }); }, [field]);
  const scope = mobile ? historyScope(current, jobs) : clock.scope;
  const preview = useBoardHistory(clock, scope === clock.scope ? '' : scope);
  const source = scope === clock.scope ? clock : preview;
  const missingRounds = roundsUnavailable && needsRounds(current);
  const unavailable = jobsUnavailable || source.pending || missingRounds;
  const applyButton = useRef<HTMLButtonElement>(null);
  const hadRetry = useRef(false);
  React.useLayoutEffect(() => {
    // Removing the focused retry button can leave keyboard focus on the page body.
    if (mobile && hadRetry.current && !missingRounds && document.activeElement === document.body) {
      const target = unavailable ? panel.current?.querySelector('button') : applyButton.current;
      target?.focus();
    }
    hadRetry.current = mobile && missingRounds;
  }, [mobile, missingRounds, unavailable]);
  const result = mobile && !unavailable ? evaluateBoard(jobs, current, source.context) : null;
  const count = result?.items.length ?? 0;
  const matches = textFilter(query);
  const quick = shortcuts.filter(key => matches(quickNames[key]));
  const groups = [
    { title: f.application, keys: ['status', 'search', ...ruleFields] as const },
    { title: f.period, keys: [...dateFields.filter(key => key !== 'nextInterview'), ...ages] as const },
    { title: f.interviews, keys: ['nextInterview', 'roundCount', 'roundStatuses'] as const },
  ].map(group => ({ ...group, keys: group.keys.filter(key => matches(names[key])) }));

  const content = <div ref={panel} role="dialog" aria-modal={mobile || undefined} aria-labelledby="filter-sheet-title"
    id={mobile ? undefined : 'desktop-filters-panel'} data-testid={mobile ? undefined : 'desktop-filters-panel'}
    className={`flex flex-col rounded-xl bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 shadow-xl p-4 gap-3 ${mobile
      ? 'absolute inset-x-0 bottom-0 max-h-[85dvh] pb-[max(1rem,env(safe-area-inset-bottom))]'
      : 'absolute right-0 top-full z-30 mt-1 w-96 max-h-[55vh]'}`}>
    <div className="flex items-center gap-2">
      {field !== 'menu' && <button type="button" className={button} onClick={() => { setQuery(''); setField('menu'); }}>← {f.status}</button>}
      <h3 id="filter-sheet-title" className="font-semibold">{field === 'menu' ? f.status : names[field]}</h3>
      <button type="button" aria-label={board.close} className={`${iconButton} ml-auto`} onClick={() => open(null)}><X size={18} /></button>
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
        <label className="flex items-center gap-2 min-h-11 sm:min-h-9 cursor-pointer">
          <input type="checkbox" className="focus:ring-2 focus:ring-primary/50" checked={shortcutsEnabled} onChange={event => onShortcutsChange(event.target.checked)} />
          {f.keyboardShortcuts}
        </label>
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
      {field === 'search' && <BoardSearch context={source.context} language={language} jobs={jobs} unavailable={unavailable}
        value={current} onChange={update} onChooseField={setField} />}
      {textFields.some(key => field === key) && <React.Fragment key={editorRevision}>
        <TextEditor field={field as TextField} language={language} jobs={jobs} value={current} onChange={update} />
      </React.Fragment>}
      {(field === 'salary' || field === 'link') && (['empty', 'present'] as const).map(operator =>
        <button key={operator} type="button" className={button + (current.textRules?.[field]?.operator === operator ? ' ' + selected : '')}
          aria-pressed={current.textRules?.[field]?.operator === operator}
          onClick={() => update(withTextRule(current, field, { operator, values: [] }))}>{f[operator]}</button>)}
      {field === 'roundStatuses' && roundStatuses.map(s => {
        const existing = current.roundStatuses ?? [];
        const checked = existing.includes(s);
        const next = checked ? existing.filter(item => item !== s) : [...existing, s];
        return <button key={s} type="button" className={button + (checked ? ' ' + selected : '')}
          aria-pressed={checked} onClick={() => update({ ...current, roundStatuses: next.length ? next : undefined })}>
          {checked && <Check size={15} />}{TRANSLATIONS[language].interviewRound.statuses[s]}
        </button>;
      })}
      {isDateField(field) &&
        <React.Fragment key={editorRevision}><DateEditor today={source.context.today} field={field} language={language} value={current} onChange={update} /></React.Fragment>}
      {(field === 'roundCount' || field === 'statusDays' || field === 'appliedDays') &&
        <React.Fragment key={editorRevision}><DurationEditor field={field} language={language} value={current} onChange={update} /></React.Fragment>}
      {field !== 'menu' && <button type="button" className={button} onClick={() => {
        update(clearField(current, field));
        resetEditor();
        if (field === 'status') setExclude(false);
      }}>{f.removeFilter}</button>}
    </div>
    <button type="button" className={`${button} text-primary dark:text-blue-300`} onClick={() => {
      update(emptySelection);
      resetEditor();
      setExclude(false);
    }}>{f.reset}</button>
    {mobile && missingRounds && <div role="alert">{board.roundsUnavailable}
      <button type="button" className={button + ' underline'} onClick={retryRounds}>{board.retry}</button>
    </div>}
    <HistoryNotice clock={source} evidence={result?.evidence ?? evidence} language={language} />
    {mobile && <div className="flex gap-2">
      <button type="button" className={button} onClick={() => open(null)}>{board.cancel}</button>
      <button ref={applyButton} type="button" disabled={unavailable} className={`${button} flex-1 bg-primary text-white hover:!bg-blue-700 disabled:opacity-50`}
        onClick={() => { onChange(draft); open(null); }}>
        <span aria-live="polite">{unavailable ? '–' : count === 1 ? f.applyOne : f.apply.replace('{count}', String(count))}</span>
      </button>
    </div>}
  </div>;

  return mobile ? <div className="fixed inset-0 z-50 bg-black/40" onClick={e => {
    if (e.target === e.currentTarget) open(null);
  }}>{content}</div> : content;
}

export function HistoryNotice({ clock, evidence, language }: Pick<Props, 'clock' | 'language' | 'evidence'>) {
  const { filters: f, retry, loading } = TRANSLATIONS[language].board;
  if (!clock.scope) return null;
  if (clock.error) return <div role="alert" className="text-sm text-amber-800 dark:text-amber-300">
    {f.historyError} <button type="button" className={button + ' underline'} onClick={clock.retry}>{retry}</button>
  </div>;
  if (clock.pending) return <p role="status">{loading}</p>;
  if (!evidence.approximate && !evidence.unknown) return null;
  return <div role="status" className="text-sm text-amber-800 dark:text-amber-300">
    {evidence.approximate > 0 && f.approximateHistory}{' '}
    {evidence.unknown > 0 && f.unknownHistory.replace('{count}', String(evidence.unknown))}
  </div>;
}

type RuleProps = Pick<Props, 'language' | 'value' | 'onChange'>;

function DateEditor({ field, language, value, onChange, today }: RuleProps & { field: DateField; today: string }) {
  const f = TRANSLATIONS[language].board.filters;
  const name = fieldNames(language)[field];
  const rule = value.dates?.[field];
  const [draft, setDraft] = useState<Bounds>();
  const [custom, setCustom] = useState<string>();
  const [error, setError] = useState('');
  const future = field === 'nextInterview';
  const options = future ? ['today', 'thisWeek', 'thisMonth'] as const : periods;
  const bounds = draft ?? (rule ? resolveDates(rule, today, future) : { from: '', to: '' });
  function commit(next?: DateRule) {
    setError('');
    setDraft(undefined);
    setCustom(undefined);
    onChange({ ...value, dates: { ...value.dates, [field]: next } });
  }
  return <>
    <div className="grid grid-cols-2 gap-2">
      {(['from', 'to'] as const).map(key => <label className="min-w-0" key={key}>{f[key]}
        <input className={input} type="date" aria-label={name + ' ' + f[key]} value={bounds[key]}
          min="0100-01-01" max="9999-12-31" onChange={({ target }) => {
            const next = { ...bounds, [key]: target.value };
            if (!target.validity.valid || (next.to && next.from > next.to)) {
              setDraft(next);
              setError(f.invalidRange);
            } else commit(next.from || next.to ? next : undefined);
          }} />
      </label>)}
    </div>
    <div className="flex flex-wrap gap-1">
      {future && <button type="button" className={button} aria-pressed={Boolean(rule && !bounds.from && !bounds.to)}
        onClick={() => commit({ from: '', to: '' })}>{f.upcoming}</button>}
      {[...options, 7, 14, 30, 90].map(period =>
        <button key={period} type="button" className={button + (period === rule ? ' ' + selected : '')}
          aria-pressed={period === rule} onClick={() => commit(period)}>
          {typeof period === 'number' ? (future ? f.future : f.rolling).replace('{count}', String(period)) : f[period]}
        </button>)}
    </div>
    <label className="flex items-center gap-2">{future ? f.futureDays : f.customDays}
      <input type="number" min={1} className={input + ' max-w-28'} value={custom ?? (typeof rule === 'number' ? rule : '')}
        onChange={({ target }) => {
          const n = target.valueAsNumber;
          if (!Number.isSafeInteger(n) || n < 1 || n > (future ? calendarDaysBetween(today, '9999-12-31') : calendarDaysBetween('0100-01-01', today)) + 1) {
            setCustom(target.value);
            setError(f.invalidWindow);
          } else commit(n);
        }} />
    </label>
    {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
  </>;
}

function DurationEditor({ field, language, value, onChange }: RuleProps & { field: Age | 'roundCount' }) {
  const f = TRANSLATIONS[language].board.filters;
  const rule = value[field];
  const [mode, setMode] = useState(rule?.max == null ? 'atLeast' : rule.min == null ? 'atMost' : 'between');
  const [min, setMin] = useState(String(rule?.min ?? ''));
  const [max, setMax] = useState(String(rule?.max ?? ''));
  const [invalid, setInvalid] = useState(false);
  function update(operator: string, low: string, high: string) {
    setMode(operator);
    setMin(low);
    setMax(high);
    const min = operator === 'atMost' ? undefined : Number(low);
    const max = operator === 'atLeast' ? undefined : Number(high);
    const incomplete = (min != null && !low) || (max != null && !high);
    const bad = [min, max].some(n => n != null && (!Number.isSafeInteger(n) || n < 0))
      || (!incomplete && min != null && max != null && min > max);
    setInvalid(bad || (incomplete && !!rule));
    if (!bad && !incomplete) onChange({ ...value, [field]: { min, max } });
  }
  return <>
    <select aria-label={f[field]} className={input} value={mode} onChange={e => update(e.target.value, min, max)}>
      {(['atLeast', 'atMost', 'between'] as const).map(key => <option key={key} value={key}>{f[key]}</option>)}
    </select>
    {mode !== 'atMost' && <label>{f.atLeast}<input className={input} type="number" min={0} value={min}
      onChange={e => update(mode, e.target.value, max)} /></label>}
    {mode !== 'atLeast' && <label>{f.atMost}<input className={input} type="number" min={0} value={max}
      onChange={e => update(mode, min, e.target.value)} /></label>}
    {invalid && <p role="alert" className="text-red-700 dark:text-red-300">{field === 'roundCount' ? f.invalidCount : f.invalidDays}</p>}
  </>;
}

function fieldNames(language: Language) {
  const { labels, filters, table } = TRANSLATIONS[language].board;
  return { ...labels, nextInterview: filters.nextInterview, roundCount: filters.roundCount,
    roundStatuses: filters.roundStatuses, appliedOn: filters.appliedOn, rejectedOn: filters.rejectedOn,
    statusDays: filters.statusDays, appliedDays: filters.appliedDays, company: table.columns.company, position: table.columns.position,
    location: filters.location, search: filters.search };
}

type SearchProps = Pick<Props, 'language' | 'jobs' | 'value' | 'onChange' | 'unavailable'> & { context?: DateContext };

export function BoardSearch({ context, language, jobs, value, onChange, unavailable, onChooseField, shortcutsEnabled }: SearchProps & { shortcutsEnabled?: boolean; onChooseField?: (field: TextField) => void }) {
  const f = TRANSLATIONS[language].board.filters;
  const names = fieldNames(language);
  const id = React.useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(-1);
  const query = value.searchQuery.trim();
  const expanded = open && Boolean(query);
  const embedded = Boolean(onChooseField);
  // Keep the option order available for arrow keys even when the list is closed.
  const fields = React.useMemo(() => textFields.filter(field => !value.textRules?.[field]), [value.textRules]);
  // Closing on pointer-down or blur shifts the mobile controls before the click lands.
  useEffect(() => {
    if (!expanded) return;
    const dismiss = (event: MouseEvent) => {
      if (event.target !== inputRef.current) {
        setOpen(false);
        setIndex(-1);
      }
    };
    document.addEventListener('click', dismiss);
    return () => document.removeEventListener('click', dismiss);
  }, [expanded]);
  const options = React.useMemo(() => {
    if (!expanded) return [];
    // Preserve existing constraints, including any rule already set on this field.
    const candidates = [{ field: undefined, label: f.freeText, selection: value },
      ...fields.map(field => ({
        field,
        label: names[field],
        selection: withTextRule({ ...value, searchQuery: '' }, field, { operator: 'contains', values: [query] }),
      }))];
    return candidates.map(option => ({ ...option,
      count: unavailable ? '–' : selectBoardJobs(jobs, option.selection, context).length }));
  }, [expanded, jobs, value, language, unavailable, fields, context]);
  function change(searchQuery: string) {
    setIndex(-1);
    setOpen(Boolean(searchQuery));
    onChange({ ...value, searchQuery });
  }
  function choose(i: number) {
    setOpen(false);
    setIndex(-1);
    const option = options[i];
    if (option?.field) {
      onChange(option.selection);
      onChooseField?.(option.field);
    }
  }
  return <div className={embedded ? 'w-full' : 'relative w-full sm:w-44 2xl:w-56'}>
    <div className="relative">
      <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none" />
      <input ref={inputRef} aria-keyshortcuts={shortcutsEnabled ? "/" : undefined} role="combobox" aria-autocomplete="list" aria-expanded={expanded}
        aria-controls={expanded ? id : undefined} aria-activedescendant={expanded && index >= 0 ? id + index : undefined}
        value={value.searchQuery} aria-label={f.search} placeholder={f.searchPlaceholder}
        className={input + ' pl-10 pr-12 min-h-11 sm:min-h-9 sm:pr-9 text-base sm:text-sm text-gray-800 dark:text-gray-100'}
        onChange={e => change(e.target.value)} onFocus={() => setOpen(true)} onClick={() => setOpen(true)}
        onKeyDown={e => {
          if (e.key === 'Tab') {
            setOpen(false);
            setIndex(-1);
            return;
          }
          if (e.nativeEvent.isComposing || !query) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
            const size = 1 + fields.length;
            setIndex(e.key === 'ArrowDown' ? (index + 1) % size : index <= 0 ? size - 1 : index - 1);
          } else if (expanded && (e.key === 'Escape' || e.key === 'Enter')) {
            e.preventDefault();
            e.stopPropagation();
            choose(e.key === 'Escape' ? -1 : index);
          }
        }} />
      {value.searchQuery && <button type="button" aria-label={f.searchClear}
        className={iconButton + ' absolute right-0 top-1/2 -translate-y-1/2'}
        onClick={() => { inputRef.current?.focus(); change(''); }}><X size={16} /></button>}
    </div>
    {expanded && <div role="listbox" id={id} aria-label={f.search}
      className={'mt-1 flex flex-wrap gap-1 rounded-lg bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 ' +
        (embedded ? '' : 'sm:absolute sm:z-40 sm:w-56 sm:shadow-xl sm:border dark:border-slate-600 sm:p-1 sm:flex-col')}>
      {options.map(({ label, count }, i) => <div key={label} id={id + i} role="option" aria-selected={index === i}
        className={button + ' cursor-pointer sm:!justify-between ' + (index === i ? selected : '')}
        onMouseDown={e => e.preventDefault()} onClick={() => choose(i)}>
        {label} <span className="tabular-nums text-xs">{count}</span>
      </div>)}
    </div>}
  </div>;
}

function TextEditor({ language, jobs, value, onChange, field }: Omit<SearchProps, 'unavailable'> & { field: TextField }) {
  const f = TRANSLATIONS[language].board.filters;
  const name = fieldNames(language)[field];
  const [rule, setRule] = useState<TextRule>(() => value.textRules?.[field] ?? { operator: 'include', values: [] });
  const { operator } = rule;
  const [query, setQuery] = useState('');
  const existing = React.useMemo(() => field === 'notes' ? [] :
    [...new Set(jobs.map(job => job[field]?.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, language)),
    [field, jobs, language]);
  function update(patch: Partial<TextRule>) {
    // The board ignores a blank rule while the editor retains the comparison and empty-value choice.
    const next = { ...rule, ...patch };
    setRule(next);
    const presenceOnly = next.operator === 'empty' || next.operator === 'present';
    onChange(withTextRule(value, field, presenceOnly ? { operator: next.operator, values: [] } : next));
  }
  // A blank draft must keep its own input while adjacent values remain active.
  const [rows, setRows] = useState(() => (rule.values.length ? rule.values : [''])
    .map((text, id) => ({ id, text })));
  const nextId = useRef(rows.length);
  const focusRow = useRef<number | null>(null);
  function editRows(next: { id: number; text: string }[]) {
    setRows(next.length ? next : [{ id: nextId.current++, text: '' }]);
    const values = next.map(row => row.text).filter(text => text.trim());
    update({ values, includeEmpty: next.length ? rule.includeEmpty : false });
  }
  function toggleValue(text: string) {
    if (rows.some(row => row.text === text)) {
      editRows(rows.filter(row => row.text !== text));
    } else {
      editRows([...rows.filter(row => row.text.trim()), { id: nextId.current++, text }]);
    }
  }
  const presence = operator === 'empty' || operator === 'present';
  const negative = operator === 'exclude' || operator === 'notContains';
  return <>
    <select aria-label={f.comparison} className={input} value={operator} onChange={e => {
      const next = e.target.value as TextRule['operator'];
      update({ operator: next });
    }}>
      {(['include', 'exclude', 'contains', 'notContains'] as const).map(key =>
        <option key={key} value={key}>{f[key]}</option>)}
      {(field === 'location' || field === 'notes') && <>
        <option value="empty">{f.empty}</option>
        <option value="present">{f.present}</option>
      </>}
    </select>
    {!presence && rows.map(({ id, text }, i) => <div key={id} className="flex items-center">
      <input ref={element => {
        if (element && focusRow.current === i) {
          focusRow.current = null;
          element.focus();
        }
      }} className={input} aria-label={name + ' ' + (i + 1)} value={text} onChange={e => {
        editRows(rows.map(row => row.id === id ? { id, text: e.target.value } : row));
      }} />
      {text && <button type="button" className={iconButton} aria-label={f.removeFilter + ': ' + text}
        onClick={() => {
          focusRow.current = Math.max(0, Math.min(i, rows.length - 2));
          editRows(rows.filter(row => row.id !== id));
        }}><X size={15} /></button>}
    </div>)}
    {negative && (field === 'location' || field === 'notes') && rule.values.length > 0 &&
      <label className="flex items-center gap-2 min-h-11">
        <input type="checkbox" checked={Boolean(rule.includeEmpty)} onChange={e => update({ includeEmpty: e.target.checked })} />
        {f.includeEmpty}
      </label>}
    {!presence && existing.length > 0 && <fieldset>
      <legend className="font-semibold mb-1">{f.existing}</legend>
      <input type="search" className={input} aria-label={f.findValues} placeholder={f.findValues}
        value={query} onChange={e => setQuery(e.target.value)} />
      <div className="flex flex-wrap gap-1 mt-1 max-h-44 overflow-y-auto">
        {existing.filter(textFilter(query)).map(item => {
          const checked = rule.values.includes(item);
          return <button key={item} type="button" aria-pressed={checked}
            className={button + ' max-w-full break-all border dark:border-slate-600 ' + (checked ? selected : '')}
            onClick={() => toggleValue(item)}>
            {checked && <Check size={14} />}{item}
          </button>;
        })}
      </div>
    </fieldset>}
  </>;
}
