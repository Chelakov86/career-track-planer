import React, { useEffect, useRef, useState } from 'react';
import { Pencil, Trash2, Calendar, Clock, ChevronDown, ChevronUp, ChevronRight } from 'lucide-react';
import { JobApplication, Language } from '../types';
import { TRANSLATIONS } from '../constants';
import { formatLocalizedDateOnly, formatRelativeTime, formatUpdatedAt } from '../lib/date';
import { getNextScheduledInterviewRound } from '../lib/jobBoardView';
import { APPLICATION_STATUS_THEME, INTERVIEW_ROUND_STATUS_THEME } from '../lib/statusTheme';
import { CompanyLogo } from './CompanyLogo';

interface JobCardProps {
    job: JobApplication;
    language: Language;
    companyIdentity?: { id: string; displayName: string } | null;
    companyStale?: boolean;
    companyDiscoveryEligible?: boolean;
    logoUrl?: string | null;
    isContainerVisible?: boolean;
    onCompanyVisibilityChange?: (instanceKey: string, companyId: string | null, isVisible: boolean) => void;
    currentTime?: Date;
    isGhost?: boolean;
    draggedItemId?: string | null;

    onView?: (job: JobApplication) => void;
    onEdit: (job: JobApplication) => void;
    onDelete: (job: JobApplication) => void;
    onNextStatus?: (job: JobApplication) => void;
    nextStatusLabel?: string;
    onMoveTo?: (job: JobApplication, trigger: HTMLButtonElement) => void;

    onDragStart: (e: React.DragEvent, id: string) => void;
    onDragEnd: () => void;

    onTouchStart: (e: React.TouchEvent, job: JobApplication) => void;
    onTouchMove?: (e: React.TouchEvent) => void;
    onTouchEnd?: () => void;
}

export const JobCard: React.FC<JobCardProps> = React.memo(({
    job,
    language,
    companyIdentity,
    companyStale = false,
    companyDiscoveryEligible = false,
    logoUrl,
    isContainerVisible = true,
    onCompanyVisibilityChange,
    currentTime = new Date(),
    isGhost = false,
    draggedItemId,
    onView,
    onEdit,
    onDelete,
    onNextStatus,
    nextStatusLabel,
    onMoveTo,
    onDragStart,
    onDragEnd,
    onTouchStart,
    onTouchMove,
    onTouchEnd
}) => {
    const t = TRANSLATIONS[language];
    const cardRef = useRef<HTMLDivElement | null>(null);
    const mouseDownPos = useRef<{ x: number; y: number } | null>(null);
    const hasDragged = useRef(false);
    const [showInterviews, setShowInterviews] = useState(false);

    useEffect(() => {
        if (!onCompanyVisibilityChange) return;
        const companyId = companyIdentity?.id ?? null;
        if (isGhost || !isContainerVisible || !companyId || companyStale) {
            onCompanyVisibilityChange(job.id, null, false);
            return;
        }

        const element = cardRef.current;
        if (!element || typeof IntersectionObserver === 'undefined') {
            onCompanyVisibilityChange(job.id, companyId, true);
            return () => {
                onCompanyVisibilityChange(job.id, null, false);
            };
        }

        const observer = new IntersectionObserver(
            (entries) => {
                const entry = entries[entries.length - 1];
                const isActuallyVisible = Boolean(
                    entry?.isIntersecting && element.getClientRects().length > 0
                );
                onCompanyVisibilityChange(job.id, isActuallyVisible ? companyId : null, isActuallyVisible);
            },
            { threshold: 0.01 }
        );

        observer.observe(element);
        return () => {
            observer.disconnect();
            onCompanyVisibilityChange(job.id, null, false);
        };
    }, [isGhost, isContainerVisible, companyStale, job.id, companyIdentity?.id, onCompanyVisibilityChange]);
    const relativeUpdatedAt = formatRelativeTime(job.updatedAt, job.lastUpdated, language, currentTime);
    const exactUpdatedAt = formatUpdatedAt(job.updatedAt, job.lastUpdated, language);
    const updatedAtLabel = `${t.board.labels.lastUpdatedDetails}: ${exactUpdatedAt}`;

    const remote = job.location?.toLowerCase().includes('remote');
    const nextRound = getNextScheduledInterviewRound(job, currentTime);

    const ensureAbsoluteUrl = (url: string) => {
        if (!url) return '';
        if (url.startsWith('http://') || url.startsWith('https://')) return url;
        return `https://${url}`;
    };

    const handleMouseDown = (e: React.MouseEvent) => {
        if (isGhost) return;
        mouseDownPos.current = { x: e.clientX, y: e.clientY };
        hasDragged.current = false;
    };

    const handleMouseMove = (e: React.MouseEvent) => {
        if (isGhost || !mouseDownPos.current) return;
        const deltaX = Math.abs(e.clientX - mouseDownPos.current.x);
        const deltaY = Math.abs(e.clientY - mouseDownPos.current.y);
        const threshold = 5;
        if (deltaX > threshold || deltaY > threshold) {
            hasDragged.current = true;
        }
    };

    const handleClick = (e: React.MouseEvent) => {
        if (isGhost || !onView) return;
        const target = e.target as HTMLElement;
        if (
            target.closest('button') ||
            target.closest('a') ||
            hasDragged.current
        ) {
            return;
        }
        onView(job);
    };

    const handleDragStart = (e: React.DragEvent) => {
        if (!isGhost) {
            hasDragged.current = true;
            onDragStart(e, job.id);
        }
    };

    const handleDragEnd = () => {
        if (!isGhost) {
            onDragEnd();
        }
        setTimeout(() => {
            hasDragged.current = false;
            mouseDownPos.current = null;
        }, 100);
    };

    const accentBar = APPLICATION_STATUS_THEME[job.status].cardAccent;

    return (
        <div
            ref={cardRef}
            data-company-id={companyIdentity?.id ?? undefined}
            data-company-stale={companyStale ? 'true' : undefined}
            data-company-discovery-eligible={companyDiscoveryEligible ? 'true' : 'false'}
            className={`job-card relative bg-white dark:bg-slate-800 p-3 rounded-xl border border-gray-200 dark:border-slate-700 shadow-sm transition-[transform,box-shadow,border-color,background-color,opacity] w-full max-w-full overflow-hidden ${isGhost ? 'shadow-2xl ring-2 ring-primary rotate-3 z-50 opacity-90' :
                    draggedItemId === job.id && !isGhost ? 'opacity-30 grayscale' :
                        'hover:shadow-md dark:hover:border-slate-700'
            } ${!isGhost ? 'cursor-grab active:cursor-grabbing touch-manipulation group' : ''}`}
            draggable={!isGhost}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onClick={handleClick}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onTouchStart={(e) => !isGhost && onTouchStart(e, job)}
            onTouchMove={!isGhost ? onTouchMove : undefined}
            onTouchEnd={!isGhost ? onTouchEnd : undefined}
        >
            {accentBar && (
                <div aria-hidden="true" className={`absolute left-0 top-0 bottom-0 w-1 rounded-l-xl ${accentBar}`} />
            )}
            {/* Company, role and actions */}
            <div className="flex gap-2.5 items-start mb-2">
                <CompanyLogo name={companyIdentity?.displayName ?? job.company} logoUrl={logoUrl} size="md" />
                <div className="min-w-0 flex-1">
                    {job.link ? (
                        <a
                            href={ensureAbsoluteUrl(job.link)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-bold text-slate-900 dark:text-white text-sm truncate hover:text-primary dark:hover:text-blue-400 transition-colors block"
                            draggable={false}
                            onClick={(e) => {
                                e.stopPropagation();
                                e.preventDefault();
                                window.open(ensureAbsoluteUrl(job.link!), '_blank', 'noopener,noreferrer');
                            }}
                            onMouseDown={(e) => e.stopPropagation()}
                            onDragStart={(e) => e.preventDefault()}
                            title={t.board.openLink}
                        >
                            {job.position}
                        </a>
                    ) : (
                        <h3 className="font-bold text-slate-900 dark:text-white text-sm truncate">{job.position}</h3>
                    )}
                    <p className="text-xs text-gray-500 dark:text-slate-400 truncate">
                        {job.company}{job.location ? ` · ${job.location}` : ''}
                    </p>
                </div>
                {!isGhost && (
                    <div className="flex items-center gap-1 shrink-0">
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onEdit(job);
                            }}
                            className="card-actions text-gray-500 dark:text-slate-400 hover:text-primary dark:hover:text-blue-400 p-2 -m-1 sm:p-1 sm:m-0 rounded-lg sm:rounded transition-colors min-w-[44px] min-h-[44px] sm:min-w-9 sm:min-h-9 flex items-center justify-center"
                            title={t.board.editJob}
                            aria-label={t.board.editJob}
                        >
                            <Pencil className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                        </button>
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onDelete(job);
                            }}
                            className="card-actions text-gray-500 dark:text-slate-400 hover:text-red-500 dark:hover:text-red-400 p-2 -m-1 sm:p-1 sm:m-0 rounded-lg sm:rounded transition-colors min-w-[44px] min-h-[44px] sm:min-w-9 sm:min-h-9 flex items-center justify-center"
                            title={t.board.deleteJob}
                            aria-label={t.board.deleteJob}
                        >
                            <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                        </button>
                    </div>
                )}
            </div>

            {(job.salary || remote || nextRound) && (
                <div className="flex flex-wrap gap-1 mb-2">
                    {job.salary && (
                        <span className="px-1.5 py-0.5 bg-emerald-50 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-400 text-[11px] font-bold uppercase tracking-wider rounded break-all">
                            {job.salary}
                        </span>
                    )}
                    {remote && (
                        <span className="px-1.5 py-0.5 bg-primary/10 text-primary dark:text-blue-400 text-[11px] font-bold uppercase tracking-wider rounded">
                            {t.board.remote}
                        </span>
                    )}
                    {nextRound && (
                        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 bg-slate-100 dark:bg-slate-700 text-gray-700 dark:text-slate-200 text-[11px] rounded">
                            <Calendar aria-hidden="true" className="w-3 h-3" />
                            <span className="sr-only">{t.board.nextInterview} </span>
                            {formatLocalizedDateOnly(nextRound.interviewDate, language)} {nextRound.startTime?.slice(0, 5)}
                        </span>
                    )}
                </div>
            )}

            {/* Notes preview - dossier content expands on wide screens */}
            {job.notes && (
                <div className="hidden 2xl:block mb-2 2xl:mb-3">
                    <p className="text-xs text-gray-500 dark:text-slate-400 line-clamp-2 italic">
                        {job.notes}
                    </p>
                </div>
            )}

            {/* Interview Rounds Section - dossier content expands on wide screens */}
            {job.interviewRounds && job.interviewRounds.length > 0 && !isGhost && (
                <div className="hidden 2xl:block mb-2 2xl:mb-3">
                    <button
                        onClick={(e) => {
                            e.stopPropagation();
                            setShowInterviews(!showInterviews);
                        }}
                        aria-expanded={showInterviews}
                        className="flex items-center gap-1 text-xs text-slate-600 dark:text-slate-400 hover:text-primary dark:hover:text-blue-400 transition-colors w-full"
                    >
                        <Calendar className="w-3 h-3" />
                        <span>
                            {job.interviewRounds.length} {job.interviewRounds.length === 1 ? t.board.interview : t.board.interviews}
                        </span>
                        {showInterviews ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                    </button>

                    {showInterviews && (
                        <div className="mt-2 space-y-1 pl-4 border-l-2 border-slate-200 dark:border-slate-700">
                            {job.interviewRounds.map(round => {
                                const statusColor = INTERVIEW_ROUND_STATUS_THEME[round.status].pill;

                                return (
                                    <div key={round.id} className="text-xs py-1">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-slate-700 dark:text-slate-300 font-medium truncate">{round.roundName}</span>
                                            <span className={`px-2 py-0.5 rounded border text-[11px] font-medium whitespace-nowrap ${statusColor}`}>
                                                {t.interviewRound.statuses[round.status]}
                                            </span>
                                        </div>
                                        <div className="text-gray-500 dark:text-slate-400 text-xs mt-0.5">
                                            {formatLocalizedDateOnly(round.interviewDate, language) || round.interviewDate}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}

            <div data-testid="job-card-updated-at" className="flex flex-wrap items-center gap-1.5 text-xs text-gray-500 dark:text-slate-400 min-w-0">
                <Clock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <time
                    dateTime={job.updatedAt || undefined}
                    title={updatedAtLabel}
                    aria-label={updatedAtLabel}
                    tabIndex={0}
                    className="min-w-0 whitespace-nowrap rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                    {relativeUpdatedAt}
                </time>
                {!isGhost && onView && (
                    <button
                        type="button"
                        onClick={() => onView(job)}
                        className="ml-auto min-h-11 sm:min-h-8 rounded text-xs font-medium text-primary dark:text-blue-400 hover:underline focus-visible:ring-2 focus-visible:ring-primary"
                    >
                        {t.board.viewDetails}
                    </button>
                )}
            </div>

            <div data-testid="job-card-footer" className="flex items-center pt-1 border-t border-gray-100 dark:border-slate-700 min-w-0">
                <div className="flex items-center justify-between min-w-0 w-full">
                    {!isGhost && onMoveTo && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onMoveTo(job, e.currentTarget);
                            }}
                            className="min-h-[44px] sm:min-h-8 px-2 -mx-2 sm:mx-0 sm:px-2.5 text-xs font-medium text-gray-500 dark:text-slate-400 hover:text-primary dark:hover:text-blue-400 transition-colors rounded-lg sm:py-1 whitespace-nowrap"
                            title={t.board.moveTo}
                            aria-label={t.board.moveTo}
                        >
                            <span className="hidden sm:inline">{t.board.moveTo}</span>
                            <span className="sm:hidden">{t.board.moveCompact}</span>
                        </button>
                    )}
                    {!isGhost && onNextStatus && (
                        <button
                            onClick={(e) => {
                                e.stopPropagation();
                                onNextStatus(job);
                            }}
                            className="min-h-11 sm:min-h-8 px-2 sm:p-1 text-xs font-semibold rounded-lg hover:bg-primary/10 dark:hover:bg-slate-700 text-gray-500 dark:text-slate-400 hover:text-primary dark:hover:text-blue-400 transition-colors min-w-[44px] min-h-[44px] sm:min-w-8 sm:min-h-8 flex items-center justify-center shrink-0"
                            title={nextStatusLabel ? `→ ${nextStatusLabel}` : undefined}
                            aria-label={nextStatusLabel ? `→ ${nextStatusLabel}` : undefined}
                        >
                            <span className="sm:hidden">→ {nextStatusLabel}</span>
                            <ChevronRight className="hidden sm:block w-4 h-4 shrink-0" aria-hidden="true" />
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
});
