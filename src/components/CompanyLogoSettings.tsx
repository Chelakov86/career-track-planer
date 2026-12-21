import React, { useId, useRef, useState } from 'react';
import { Image, X } from 'lucide-react';
import { TRANSLATIONS } from '../constants';
import type { CompanyLogoPreferenceStatus, Language } from '../types';

export interface CompanyLogoSettingsProps {
    status: CompanyLogoPreferenceStatus;
    onChange: (enabled: boolean) => Promise<boolean>;
    onRetry: () => Promise<void>;
}

export function CompanyLogoSettings({ language, collapsed, status, onChange, onRetry }:
    CompanyLogoSettingsProps & { language: Language; collapsed: boolean }) {
    const t = TRANSLATIONS[language].companyLogoSettings;
    const dialog = useRef<HTMLDialogElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const titleId = useId();
    const descriptionId = useId();
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);
    const enabled = status === 'enabled';
    const ready = !saving && (enabled || status === 'disabled');

    return (
        <>
            <button type="button" ref={trigger} aria-haspopup="dialog" aria-label={t.title} title={t.title}
                onClick={() => { setFailed(false); dialog.current?.showModal(); }}
                className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-sm font-medium text-gray-600 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-primary dark:text-gray-300 dark:hover:bg-slate-800 ${collapsed ? 'md:justify-center md:px-0' : ''}`}>
                <Image aria-hidden="true" className="h-5 w-5 shrink-0" />
                <span className={collapsed ? 'md:sr-only' : undefined}>{t.title}</span>
            </button>
            <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
                onClose={() => trigger.current?.focus()}
                onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
                className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl border border-gray-200 bg-white p-4 text-gray-800 shadow-xl backdrop:bg-black/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
                <div className="flex items-center justify-between gap-3">
                    <h2 id={titleId} className="text-base font-semibold">{t.title}</h2>
                    <button type="button" aria-label={t.close} onClick={() => dialog.current?.close()}
                        className="flex h-11 w-11 items-center justify-center rounded-lg hover:bg-gray-100 focus-visible:ring-2 focus-visible:ring-primary dark:hover:bg-slate-800">
                        <X aria-hidden="true" className="h-5 w-5" />
                    </button>
                </div>
                <p id={descriptionId} className="text-sm leading-relaxed text-gray-600 dark:text-gray-300">{t.description}</p>
                <button type="button" role="switch" aria-checked={enabled} aria-disabled={!ready}
                    className="mt-4 flex min-h-11 w-full items-center justify-between gap-3 rounded-lg border border-gray-200 px-3 text-left text-sm font-medium focus-visible:ring-2 focus-visible:ring-primary aria-disabled:opacity-60 dark:border-slate-700"
                    onClick={async () => {
                        if (!ready) return;
                        setFailed(false);
                        setSaving(true);
                        try {
                            setFailed(!await onChange(!enabled));
                        } finally {
                            setSaving(false);
                        }
                    }}>
                    {t.lookup}
                    <span aria-hidden="true" className={`flex h-6 w-11 shrink-0 items-center rounded-full p-0.5 ${enabled ? 'justify-end bg-blue-600' : 'bg-gray-500'}`}>
                        <span className="h-5 w-5 rounded-full bg-white" />
                    </span>
                </button>
                {(saving || status === 'loading') && <p role="status" className="mt-2 text-sm">{saving ? t.saving : t.loading}</p>}
                {failed && <p role="alert" className="mt-2 text-sm text-red-700 dark:text-red-300">{t.saveError}</p>}
                {status === 'unreadable' && (
                    <div className="mt-2 text-sm">
                        <p role="status">{t.readError}</p>
                        <button type="button" className="min-h-11 rounded underline focus-visible:ring-2 focus-visible:ring-primary"
                            onClick={() => void onRetry()}>{t.retry}</button>
                    </div>
                )}
            </dialog>
        </>
    );
}
