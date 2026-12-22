import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Image, X } from 'lucide-react';
import { TRANSLATIONS } from '../constants';
import type { CompanyLogoPreferenceStatus, ForgetCompanyResult, Language, UnusedCompany } from '../types';

export interface CompanyLogoSettingsProps {
    status: CompanyLogoPreferenceStatus;
    onChange: (enabled: boolean) => Promise<boolean>;
    onRetry: () => Promise<void>;
    loadUnusedCompanies: () => Promise<UnusedCompany[]>;
    unusedCompaniesVersion: number;
    onForgetCompany: (company: UnusedCompany) => Promise<ForgetCompanyResult>;
}

export function CompanyLogoSettings({
    language, collapsed, status, onChange, onRetry, loadUnusedCompanies, unusedCompaniesVersion, onForgetCompany,
}:
    CompanyLogoSettingsProps & { language: Language; collapsed: boolean }) {
    const t = TRANSLATIONS[language].companyLogoSettings;
    const dialog = useRef<HTMLDialogElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const confirmation = useRef<HTMLDialogElement>(null);
    const confirmationCancel = useRef<HTMLButtonElement>(null);
    const forgetTrigger = useRef<HTMLButtonElement | null>(null);
    const unusedHeading = useRef<HTMLHeadingElement>(null);
    const titleId = useId();
    const descriptionId = useId();
    const unusedHeadingId = useId();
    const confirmTitleId = useId();
    const confirmDescriptionId = useId();
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState(false);
    const [isOpen, setIsOpen] = useState(false);
    const [unused, setUnused] = useState<UnusedCompany[]>([]);
    const [listStatus, setListStatus] = useState<'loading' | 'ready' | 'error'>('loading');
    const [selected, setSelected] = useState<UnusedCompany | null>(null);
    const [forgetResult, setForgetResult] = useState<ForgetCompanyResult | null>(null);
    const forgetting = useRef(false);
    const [isForgetting, setIsForgetting] = useState(false);
    const [listRetry, setListRetry] = useState(0);
    const enabled = status === 'enabled';
    const ready = !saving && (enabled || status === 'disabled');

    useLayoutEffect(() => {
        if (!selected) return;
        confirmation.current?.showModal();
        confirmationCancel.current?.focus();
    }, [selected]);

    useEffect(() => {
        if (!isOpen) return;
        let current = true;
        setListStatus('loading');
        void loadUnusedCompanies().then(companies => {
            if (!current) return;
            setUnused(companies);
            setListStatus('ready');
        }, () => {
            if (current) setListStatus('error');
        });
        return () => { current = false; };
    }, [isOpen, listRetry, loadUnusedCompanies, unusedCompaniesVersion]);

    async function confirmForget() {
        if (!selected || forgetting.current) return;
        forgetting.current = true;
        setIsForgetting(true);
        const result = await onForgetCompany(selected);
        forgetting.current = false;
        setIsForgetting(false);
        setForgetResult(result);
        if (result !== 'error') forgetTrigger.current = null;
        confirmation.current?.close();
    }

    return (
        <>
            <button type="button" ref={trigger} aria-haspopup="dialog" aria-label={t.title} title={t.title}
                onClick={() => {
                    setFailed(false);
                    setForgetResult(null);
                    setListStatus('loading');
                    setIsOpen(true);
                    dialog.current?.showModal();
                }}
                className={`flex min-h-11 w-full items-center gap-3 rounded-lg px-2 text-sm font-medium text-gray-600 hover:bg-gray-50 focus-visible:ring-2 focus-visible:ring-primary dark:text-gray-300 dark:hover:bg-slate-800 ${collapsed ? 'md:justify-center md:px-0' : ''}`}>
                <Image aria-hidden="true" className="h-5 w-5 shrink-0" />
                <span className={collapsed ? 'md:sr-only' : undefined}>{t.title}</span>
            </button>
            <dialog ref={dialog} aria-labelledby={titleId} aria-describedby={descriptionId}
                onClose={() => {
                    setIsOpen(false);
                    trigger.current?.focus();
                }}
                onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
                className="m-auto max-h-[85dvh] w-[calc(100%-2rem)] max-w-md overflow-y-auto rounded-xl border border-gray-200 bg-white p-4 text-gray-800 shadow-xl backdrop:bg-black/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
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
                <section aria-labelledby={unusedHeadingId} className="mt-4 border-t border-gray-200 pt-4 dark:border-slate-700">
                    <h3 ref={unusedHeading} id={unusedHeadingId} tabIndex={-1} className="text-sm font-semibold">{t.unusedTitle}</h3>
                    {forgetResult && <p role={forgetResult === 'forgotten' ? 'status' : 'alert'} className="mt-2 text-sm">
                        {t.forgetResult[forgetResult]}
                    </p>}
                    {listStatus === 'loading' && <p role="status" className="mt-2 text-sm">{t.unusedLoading}</p>}
                    {listStatus === 'error' && (
                        <div className="mt-2 text-sm">
                            <p role="alert">{t.unusedError}</p>
                            <button type="button" className="min-h-11 rounded underline focus-visible:ring-2 focus-visible:ring-primary"
                                onClick={() => setListRetry(retry => retry + 1)}>{t.unusedRetry}</button>
                        </div>
                    )}
                    {listStatus === 'ready' && (unused.length === 0
                        ? <p className="mt-2 text-sm text-gray-600 dark:text-gray-300">{t.unusedEmpty}</p>
                        : <ul className="mt-2 divide-y divide-gray-200 dark:divide-slate-700">
                            {unused.map(company => (
                                <li key={company.id} className="flex items-center justify-between gap-3 text-sm">
                                    <span className="min-w-0 break-words py-2">{company.displayName}</span>
                                    <button type="button" aria-label={t.forgetCompany(company.displayName)}
                                        className="min-h-11 shrink-0 rounded px-2 font-medium text-red-700 focus-visible:ring-2 focus-visible:ring-primary dark:text-red-300"
                                        onClick={event => {
                                            forgetTrigger.current = event.currentTarget;
                                            setForgetResult(null);
                                            setSelected(company);
                                        }}>{t.forget}</button>
                                </li>
                            ))}
                        </ul>)}
                </section>
            </dialog>
            <dialog ref={confirmation} aria-labelledby={confirmTitleId} aria-describedby={confirmDescriptionId}
                onClose={() => {
                    setSelected(null);
                    const button = forgetTrigger.current;
                    (button?.isConnected ? button : unusedHeading.current)?.focus();
                }}
                onCancel={event => { if (forgetting.current) event.preventDefault(); }}
                onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation(); }}
                className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-xl border border-gray-200 bg-white p-4 text-gray-800 shadow-xl backdrop:bg-black/50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100">
                <h2 id={confirmTitleId} className="break-words text-base font-semibold">{selected && t.forgetTitle(selected.displayName)}</h2>
                <p id={confirmDescriptionId} className="mt-2 text-sm text-gray-600 dark:text-gray-300">{t.forgetDescription}</p>
                {isForgetting && <p role="status" className="mt-2 text-sm">{t.forgetting}</p>}
                <div className="mt-4 flex flex-wrap justify-end gap-2 text-sm font-medium">
                    <button type="button" ref={confirmationCancel} disabled={isForgetting}
                        className="min-h-11 rounded-lg border border-gray-300 px-3 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60 dark:border-slate-600"
                        onClick={() => confirmation.current?.close()}>{t.forgetCancel}</button>
                    <button type="button" disabled={!selected || isForgetting}
                        className="min-h-11 rounded-lg bg-red-700 px-3 text-white hover:bg-red-800 focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-60"
                        onClick={() => void confirmForget()}>{t.forget}</button>
                </div>
            </dialog>
        </>
    );
}
