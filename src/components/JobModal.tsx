import React, { useState, useCallback, useEffect, useRef } from 'react';
import { X, ExternalLink, ChevronDown, ChevronRight, Calendar } from 'lucide-react';
import { JobApplication, ApplicationStatus, Language, InterviewRound } from '../types';
import { TRANSLATIONS } from '../constants';
import { APPLICATION_STATUS_THEME, INTERVIEW_ROUND_STATUS_THEME } from '../lib/statusTheme';
import { useInterviewRounds } from '../hooks/useInterviewRounds';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { InterviewRoundItem } from './InterviewRoundItem';
import { useAuth } from '../contexts/AuthContext';
import { GoogleCalendarImportPicker } from './GoogleCalendarImportPicker';
import { formatLocalDate, formatLocalizedDateOnly, formatUpdatedAt } from '../lib/date';

interface JobModalProps {
    initialData: Partial<JobApplication>;
    language: Language;
    mode?: 'view' | 'edit';
    onSave: (data: Partial<JobApplication>) => void | Promise<void>;
    onCancel: () => void;
    onEdit?: () => void;
    onDataChanged?: () => void;
    initialShowInterviews?: boolean;
    initialOpenCalendarImport?: boolean;
}

export const JobModal: React.FC<JobModalProps> = ({
    initialData,
    language,
    mode = 'edit',
    onSave,
    onCancel,
    onEdit,
    onDataChanged,
    initialShowInterviews = false,
    initialOpenCalendarImport = false
}) => {
    const { user } = useAuth();
    const [showInterviews, setShowInterviews] = useState(initialShowInterviews || initialData.status === ApplicationStatus.INTERVIEW);
    const [showCalendarImport, setShowCalendarImport] = useState(initialOpenCalendarImport);

    const ensureAbsoluteUrl = (url: string) => {
        if (!url) return '';
        if (url.startsWith('http://') || url.startsWith('https://')) return url;
        return `https://${url}`;
    };

    const [saving, setSaving] = useState(false);
    const [formData, setFormData] = useState(initialData);
    const dialogRef = useRef<HTMLDivElement>(null);
    const discardRef = useRef<HTMLDialogElement>(null);
    const companyRef = useRef<HTMLInputElement>(null);
    useFocusTrap(dialogRef, true, mode === 'edit' ? companyRef : undefined);
    const t = TRANSLATIONS[language];
    const columns = Object.values(ApplicationStatus);
    const currentStatus = formData.status || ApplicationStatus.RESEARCH;
    const formattedUpdatedAt = formatUpdatedAt(formData.updatedAt, formData.lastUpdated || '', language);

    // Interview rounds hook (only active for existing jobs)
    const { rounds, addRound, updateRound, deleteRound } = useInterviewRounds(
        formData.id || null,
        user?.id || null
    );

    const hasRounds = rounds.length > 0;
    useEffect(() => {
        if (hasRounds || currentStatus === ApplicationStatus.INTERVIEW) setShowInterviews(true);
    }, [hasRounds, currentStatus]);

    // Interview Rounds persist independently of the application form.
    const dirty = mode === 'edit' && (
        currentStatus !== (initialData.status || ApplicationStatus.RESEARCH) ||
        (['company', 'position', 'location', 'salary', 'link', 'notes'] as const)
            .some(key => (formData[key] ?? '') !== (initialData[key] ?? ''))
    );
    const requestClose = useCallback(() => {
        if (saving) return;
        if (dirty) discardRef.current?.showModal();
        else onCancel();
    }, [dirty, onCancel, saving]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !discardRef.current?.open) {
                event.preventDefault();
                requestClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [requestClose]);

    const company = formData.company?.trim();
    const position = formData.position?.trim();
    const handleSave = async (event: React.FormEvent) => {
        event.preventDefault();
        if (saving || !company || !position) return;
        setSaving(true);
        try {
            await onSave({ ...formData, company, position });
        } finally {
            setSaving(false);
        }
    };

    const handleAddRound = async (round: Omit<InterviewRound, 'id' | 'createdAt' | 'updatedAt'>) => {
        await addRound(round);
        onDataChanged?.();
    };

    const handleUpdateRound = async (roundId: string, updates: Partial<InterviewRound>) => {
        await updateRound(roundId, updates);
        onDataChanged?.();
    };

    const handleDeleteRound = async (roundId: string) => {
        await deleteRound(roundId);
        onDataChanged?.();
    };

    const renderField = (label: string, value?: string) => (
        <div className="col-span-2">
            <div className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{label}</div>
            {value?.trim() ? (
                <div className="p-2 rounded-lg bg-gray-50 dark:bg-slate-700/50 text-sm text-gray-800 dark:text-gray-200 whitespace-pre-wrap break-words">
                    {value}
                </div>
            ) : <div className="text-sm text-gray-800 dark:text-gray-200">—</div>}
        </div>
    );

    const renderInput = (key: 'company' | 'position' | 'location' | 'salary') => {
        const required = key === 'company' || key === 'position';
        const label = required ? t.board.placeholders[key] : t.board.labels[key];
        const example = required ? t.board.placeholders[`${key}Example`] : t.board.placeholders[key];
        return (
            <div className={key === 'location' ? '' : 'col-span-2'}>
                <label htmlFor={`job-${key}`} className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">
                    {label}{required && <span aria-hidden="true">*</span>}
                </label>
                <input
                    id={`job-${key}`}
                    ref={key === 'company' ? companyRef : undefined}
                    readOnly={saving}
                    required={required}
                    placeholder={example}
                    className="w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none transition-all"
                    value={formData[key] || ''}
                    onChange={e => setFormData({ ...formData, [key]: e.target.value })}
                />
            </div>
        );
    };

    const renderSelect = (label: string, value: string, onChange: (value: string) => void, options: { value: string; label: string }[]) => {
        if (mode !== 'edit') {
            return null;
        }
        return (
            <div>
                <label htmlFor="job-status" className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{label}</label>
                <select id="job-status" disabled={saving}
                    className="w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none"
                    value={value}
                    onChange={e => onChange(e.target.value)}
                >
                    {options.map(opt => (
                        <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                </select>
            </div>
        );
    };

    const renderTextarea = (label: string, value: string, onChange: (value: string) => void, placeholder: string) => {
        return (
            <div className="col-span-2">
                <label htmlFor="job-notes" className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{label}</label>
                <textarea id="job-notes" readOnly={saving}
                    placeholder={placeholder}
                    className="w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none transition-all min-h-[80px]"
                    value={value}
                    onChange={e => onChange(e.target.value)}
                />
            </div>
        );
    };

    return (
        <div
            onMouseDown={event => {
                // Keep the active field as the return target for the discard dialog.
                if (event.target === event.currentTarget) event.preventDefault();
            }}
            onClick={event => {
                if (event.target === event.currentTarget) requestClose();
            }}
            className="fixed inset-0 bg-black/20 dark:bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 [&_button:focus]:ring-2 [&_button:focus]:ring-primary/50 [&_a:focus]:ring-2 [&_a:focus]:ring-primary/50"
        >
            <dialog
                ref={discardRef}
                aria-labelledby="discard-title"
                className="m-auto w-[calc(100%-2rem)] max-w-sm rounded-xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-5 text-gray-900 dark:text-white backdrop:bg-black/50"
            >
                <h3 id="discard-title" className="font-semibold">{t.modal.discardTitle}</h3>
                <div className="mt-5 flex flex-wrap justify-end gap-3 text-sm">
                    <button className="rounded-lg border px-3 py-2" onClick={() => discardRef.current?.close()}>
                        {t.modal.keepEditing}
                    </button>
                    <button className="rounded-lg bg-red-600 px-3 py-2 text-white hover:bg-red-700" onClick={onCancel}>
                        {t.modal.discard}
                    </button>
                </div>
            </dialog>
            <div ref={dialogRef} role="dialog" aria-busy={saving} aria-modal="true" aria-labelledby="job-modal-title" className="bg-white dark:bg-slate-900 rounded-xl shadow-xl border border-gray-200 dark:border-slate-700 w-full max-w-lg overflow-hidden flex flex-col max-h-[90vh]">
                <div className="p-4 border-b border-gray-200 dark:border-slate-800 flex justify-between items-center">
                    <h3 id="job-modal-title" className="font-bold text-gray-800 dark:text-white">
                        {mode === 'view' ? t.board.viewJob : (formData.id ? t.board.editJob : t.board.newOpp)}
                    </h3>
                    <button disabled={saving} onClick={requestClose} aria-label={t.board.closeDialog} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200">
                        <X className="w-5 h-5" />
                    </button>
                </div>

                <div className="p-6 overflow-y-auto custom-scrollbar">
                    <div className="grid grid-cols-2 gap-4">
                        {mode === 'view' ? (
                            <>
                                {renderField(t.board.placeholders.company, formData.company)}
                                {renderField(t.board.placeholders.position, formData.position)}
                                <div className="col-span-2">
                                    <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{t.board.labels.status}</label>
                                    <div className="w-full p-2 bg-gray-50 dark:bg-slate-700/50 rounded-lg min-h-[36px] flex items-center">
                                        <span
                                            data-testid="job-modal-status-pill"
                                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${APPLICATION_STATUS_THEME[currentStatus].pill}`}
                                        >
                                            {t.board.status[currentStatus]}
                                        </span>
                                    </div>
                                </div>
                                {renderField(t.board.labels.location, formData.location)}
                                {renderField(t.board.labels.salary, formData.salary)}
                                <div className="col-span-2">
                                    <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{t.board.labels.link}</label>
                                    {formData.link?.trim() ? (
                                        <a href={ensureAbsoluteUrl(formData.link)} target="_blank" rel="noopener noreferrer" className="flex items-center gap-2 p-2 rounded-lg bg-gray-50 dark:bg-slate-700/50 text-sm text-primary dark:text-blue-400 break-all">
                                            {formData.link}
                                            <ExternalLink className="w-4 h-4 shrink-0" />
                                        </a>
                                    ) : <div className="text-sm text-gray-800 dark:text-gray-200">—</div>}
                                </div>
                                {renderField(t.board.labels.notes, formData.notes)}
                                {formData.dateAdded && (
                                    <div className="col-span-2">
                                        <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{t.board.labels.dateAdded}</label>
                                        <div className="w-full p-2 bg-gray-50 dark:bg-slate-700/50 rounded-lg text-sm text-gray-800 dark:text-gray-200 min-h-[36px] flex items-center">
                                            {formatLocalizedDateOnly(formData.dateAdded, language) || formData.dateAdded}
                                        </div>
                                    </div>
                                )}
                                {(formData.updatedAt || formData.lastUpdated) && (
                                    <div className="col-span-2">
                                        <label className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{t.board.labels.lastUpdatedDetails}</label>
                                        <div className="w-full p-2 bg-gray-50 dark:bg-slate-700/50 rounded-lg text-sm text-gray-800 dark:text-gray-200 min-h-[36px] flex items-center">
                                            {formattedUpdatedAt}
                                        </div>
                                    </div>
                                )}

                                {/* Interview Rounds Section - View mode */}
                                {formData.id && (hasRounds || currentStatus === ApplicationStatus.INTERVIEW) && (
                                    <div className="col-span-2 mt-4 border-t border-gray-200 dark:border-slate-700 pt-4">
                                        <button
                                            type="button"
                                            aria-expanded={showInterviews}
                                            onClick={() => setShowInterviews(!showInterviews)}
                                            className="flex items-center gap-2 text-sm font-semibold text-gray-700 dark:text-gray-300 hover:text-primary dark:hover:text-blue-400 mb-3"
                                        >
                                            {showInterviews ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                                            {t.modal.interviews} ({rounds.length})
                                        </button>

                                        {showInterviews && (
                                            <div className="space-y-3">
                                                {!hasRounds && <span>—</span>}
                                                {rounds.map(round => (
                                                    <div key={round.id} className="border border-gray-200 dark:border-slate-700 rounded-lg p-3 bg-gray-50 dark:bg-slate-800">
                                                        <div className="flex items-center justify-between mb-2">
                                                            <span className="text-sm font-medium text-gray-800 dark:text-gray-200">
                                                                {round.roundName || '—'}
                                                            </span>
                                                            <span className={`text-xs px-2 py-0.5 rounded-full border font-medium ${INTERVIEW_ROUND_STATUS_THEME[round.status].pill}`}>
                                                                {t.interviewRound.statuses[round.status]}
                                                            </span>
                                                        </div>
                                                        <div className="grid grid-cols-2 gap-2 text-xs text-gray-600 dark:text-gray-400">
                                                            <div>
                                                                <span className="font-medium">{t.interviewRound.interviewDate}:</span> {formatLocalizedDateOnly(round.interviewDate, language) || round.interviewDate}
                                                            </div>
                                                            {(round.startTime || round.endTime) && (
                                                                <div>
                                                                    <span className="font-medium">{t.interviewRound.startTime}:</span> {round.startTime || '—'}{round.endTime ? ` – ${round.endTime}` : ''}
                                                                </div>
                                                            )}
                                                        </div>
                                                        {round.meetingLink && (
                                                            <div className="mt-2">
                                                                <a href={round.meetingLink} target="_blank" rel="noopener noreferrer" className="text-xs text-primary dark:text-blue-400 hover:underline flex items-center gap-1">
                                                                    <ExternalLink className="w-3 h-3" />
                                                                    {t.interviewRound.meetingLink}
                                                                </a>
                                                            </div>
                                                        )}
                                                        {round.notes && (
                                                            <div className="mt-2 text-xs text-gray-600 dark:text-gray-400 bg-white dark:bg-slate-700/50 rounded p-2 whitespace-pre-wrap">
                                                                {round.notes}
                                                            </div>
                                                        )}
                                                    </div>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}
                            </>
                        ) : (
                            <>
                                <form id="job-form" className="col-span-2 grid grid-cols-2 gap-4" onSubmit={handleSave}>
                                    {renderInput('company')}
                                    {renderInput('position')}
                                    {renderSelect(t.board.labels.status, currentStatus, (val) => setFormData({ ...formData, status: val as ApplicationStatus }), columns.map(status => ({ value: status, label: t.board.status[status] })))}
                                    {renderInput('location')}
                                    {renderInput('salary')}
                                    <div className="col-span-2">
                                        <label htmlFor="job-link" className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{t.board.labels.link}</label>
                                        <div className="flex gap-2">
                                            <input
                                                id="job-link"
                                                readOnly={saving}
                                                placeholder={t.board.placeholders.link}
                                                className="w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none transition-all"
                                                value={formData.link || ''}
                                                onChange={e => setFormData({ ...formData, link: e.target.value })}
                                            />
                                            {formData.link && (
                                                <a aria-label={t.board.labels.link} href={ensureAbsoluteUrl(formData.link)} target="_blank" rel="noopener noreferrer" className="p-2 bg-gray-100 dark:bg-slate-700 rounded-lg text-gray-600 dark:text-gray-300 hover:text-primary dark:hover:text-blue-400 hover:bg-primary/10 dark:hover:bg-primary/20 border border-gray-200 dark:border-slate-600">
                                                    <ExternalLink className="w-5 h-5" />
                                                </a>
                                            )}
                                        </div>
                                    </div>
                                    {renderTextarea(t.board.labels.notes, formData.notes || '', (val) => setFormData({ ...formData, notes: val }), t.board.placeholders.notes)}
                                </form>

                                {/* Interview Rounds Section - Only in edit mode for existing jobs */}
                                {formData.id && mode === 'edit' && (
                                    <div className="col-span-2 mt-4 border-t border-gray-200 dark:border-slate-700 pt-4">
                                        <button
                                            type="button"
                                            aria-expanded={showInterviews}
                                            onClick={() => setShowInterviews(!showInterviews)}
                                            className="flex items-center gap-2 text-sm font-semibold text-gray-700 dark:text-gray-300 hover:text-primary dark:hover:text-blue-400 mb-3"
                                        >
                                            {showInterviews ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                                            {t.modal.interviews} ({rounds.length})
                                        </button>

                                        {showInterviews && (
                                            <div className="space-y-3">
                                                <button
                                                    type="button"
                                                    onClick={() => setShowCalendarImport(!showCalendarImport)}
                                                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 border border-blue-200 dark:border-blue-900 bg-blue-50 dark:bg-blue-900/20 rounded-lg text-sm text-primary dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/30 transition-colors"
                                                >
                                                    <Calendar className="w-4 h-4" />
                                                    {t.calendarImport.importFromGoogleCalendar}
                                                </button>

                                                {showCalendarImport && (
                                                    <GoogleCalendarImportPicker
                                                        job={formData}
                                                        rounds={rounds}
                                                        language={language}
                                                        onImport={handleAddRound}
                                                    />
                                                )}

                                                {rounds.map(round => (
                                                    <InterviewRoundItem
                                                        key={round.id}
                                                        round={round}
                                                        language={language}
                                                        onUpdate={handleUpdateRound}
                                                        onDelete={handleDeleteRound}
                                                    />
                                                ))}
                                                <button
                                                    type="button"
                                                    onClick={() => handleAddRound({
                                                        jobId: formData.id!,
                                                        roundName: '',
                                                        interviewDate: formatLocalDate(),
                                                        status: 'scheduled'
                                                    })}
                                                    className="w-full px-4 py-2 border-2 border-dashed border-gray-300 dark:border-slate-600 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:border-primary dark:hover:border-blue-400 hover:text-primary dark:hover:text-blue-400 transition-colors"
                                                >
                                                    + {t.modal.addInterview}
                                                </button>
                                            </div>
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>

                <div className="p-4 border-t border-gray-200 dark:border-slate-800 flex justify-end gap-3">
                    {mode === 'view' ? (
                        <>
                            <button
                                disabled={saving}
                                onClick={requestClose}
                                className="px-4 py-2 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-gray-300 rounded-lg text-sm font-medium hover:bg-white dark:hover:bg-gray-700 hover:border-gray-300 transition-colors"
                            >
                                {t.board.close}
                            </button>
                            {onEdit && (
                                <button
                                    key="edit"
                                    type="button"
                                    onClick={onEdit}
                                    className="px-6 py-2 bg-primary dark:bg-primary text-white rounded-lg text-sm font-medium hover:bg-blue-700 dark:hover:bg-blue-700 transition-colors shadow-sm"
                                >
                                    {t.board.edit}
                                </button>
                            )}
                        </>
                    ) : (
                        <>
                            <button
                                disabled={saving}
                                onClick={requestClose}
                                className="px-4 py-2 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-gray-300 rounded-lg text-sm font-medium hover:bg-white dark:hover:bg-gray-700 hover:border-gray-300 transition-colors"
                            >
                                {t.board.cancel}
                            </button>
                            <button
                                key="save"
                                type="submit"
                                form="job-form"
                                disabled={!company || !position}
                                aria-disabled={saving}
                                aria-busy={saving}
                                className="px-6 py-2 bg-primary dark:bg-primary text-white rounded-lg text-sm font-medium hover:bg-blue-700 dark:hover:bg-blue-700 transition-colors shadow-sm aria-busy:opacity-50 aria-busy:cursor-wait disabled:opacity-50 disabled:cursor-not-allowed"
                            >
                                {t.board.save}
                            </button>
                        </>
                    )}
                </div>
            </div>
        </div>
    );
};
