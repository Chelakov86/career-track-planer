import React, { useEffect, useRef, useState } from 'react';
import { TRANSLATIONS } from '../constants';
import type { BoardClock } from '../hooks/useBoardDates';
import type { Language } from '../types';

interface Props {
  language: Language;
  matches?: number | '–';
  total: number | '–';
  history: Pick<BoardClock, 'pending' | 'error' | 'retry'>;
  error?: string;
  loading: boolean;
  onRetry: () => void;
  onExport: (all: boolean) => void;
  onClose: () => void;
}

export function BoardExportDialog({ language, matches, total, error, loading, history, onRetry, onExport, onClose }: Props) {
  const board = TRANSLATIONS[language].board;
  const [all, setAll] = useState(matches == null);
  const dialog = useRef<HTMLDialogElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const submit = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const message = error || (!all && history.error ? board.filters.historyError : undefined);
  const pending = loading || (!all && history.pending && !history.error);
  const blocked = pending || !!message;
  useEffect(() => {
    if (!pending && document.activeElement === document.body) {
      (retry.current ?? submit.current)?.focus();
    }
  }, [pending, message]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog ref={dialog} onCancel={close} aria-labelledby="export-title"
    className="m-auto w-11/12 max-w-md rounded-xl bg-white dark:bg-slate-800 text-slate-800 dark:text-slate-100 p-5 shadow-xl backdrop:bg-black/50">
    <h2 id="export-title" className="text-lg font-semibold">{board.exportCSV}</h2>
    <p className="mt-2 text-sm text-slate-600 dark:text-slate-300">{board.csvRows}</p>
    <div className="my-4 space-y-2">
      {[false, true].map(entire => !entire && matches == null ? null :
        <label key={String(entire)} className="flex items-center gap-3 p-3 border rounded-lg dark:border-slate-600 cursor-pointer focus-within:ring-2 focus-within:ring-primary">
          <input type="radio" name="scope" checked={all === entire} onChange={() => setAll(entire)} />
          {entire ? board.csvAll : board.csvMatches}
          <span className="ml-auto font-semibold tabular-nums">{entire ? total : matches}</span>
        </label>)}
    </div>
    {pending ? <p role="status">{board.loading}</p> : message && <div role="alert" className="text-sm text-amber-800 dark:text-amber-300">
      {message} <button ref={retry} type="button" className="underline min-h-11 px-2" onClick={error ? onRetry : history.retry}>{board.retry}</button>
    </div>}
    <div className="mt-4 flex justify-end gap-2 text-sm font-medium">
      <button type="button" className="min-h-11 px-3 rounded-lg" onClick={close}>{board.cancel}</button>
      <button type="button" ref={submit} disabled={blocked}
        className="min-h-11 px-4 rounded-lg bg-primary text-white hover:bg-blue-700 disabled:opacity-50"
        onClick={() => { onExport(all); close(); }}>{board.exportCSV}</button>
    </div>
  </dialog>;
}
