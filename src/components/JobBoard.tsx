import React, { useState, useRef, useLayoutEffect, useEffect, useMemo, useCallback } from 'react';
import {
  JobApplication,
  ApplicationStatus,
  Language,
  AssociateJobCompanyParams,
  AssociateJobCompanyResult,
  Company,
  CompanyLogoPreferenceStatus,
  CompanyLogoResolutionState,
  CompanyLogoSearchResult,
  JobCompanyIdentitySubmission,
  ResolvedJobCompany,
  SaveCompanyLogoModeParams,
  UpdateCompanyWebsiteParams,
  UploadCompanyLogoParams,
} from '../types';
import { TRANSLATIONS } from '../constants';
import { APPLICATION_STATUS_THEME } from '../lib/statusTheme';
import { Plus, Download, Filter, ChevronDown, ChevronUp, ArrowUpDown, X, SearchX, Inbox, Check, Columns3, Table2, List, AlertCircle, RefreshCw } from 'lucide-react';
import { BoardExportDialog } from './BoardExportDialog';
import { JobCard } from './JobCard';
import { JobModal, JobModalSaveResult } from './JobModal';
import { JobTableView, TableSortableField } from './JobTableView';
import { DeleteConfirmModal } from './DeleteConfirmModal';
import { MobileStageDock } from './MobileStageDock';
import { canFocus, useFocusTrap } from '../hooks/useFocusTrap';
import { generateJobsCSV, downloadFile } from '../lib/csvExport';
import { clearPendingCalendarImport, readPendingCalendarImport } from '../lib/googleCalendarAuth';
import { formatLocalDate, getLastUpdatedTimestamp } from '../lib/date';
import { historyScope } from '../lib/boardDates';
import { useBoardDates } from '../hooks/useBoardDates';
import { HistoryNotice, BoardSearch, BoardFilters, activeFields, FilterEditor } from './BoardFilters';
import { BoardSelection, emptySelection, evaluateBoard, needsRounds, restoreSelection } from '../lib/jobBoardSelection';
import { boardScrollBehavior, BoardViewMode, readBoardViewMode, TABLE_PAGE_SIZE, writeBoardViewMode } from '../lib/jobBoardView';
import { normalizeCompanyName } from '../lib/companyMonogram';
import { isConfirmedDomainProvenance } from '../lib/companyDomain';

// Keep only an inert visual copy while React removes the card and possibly its column.
function fadeMovedCard(card: HTMLElement) {
  if (!card.isConnected || !card.animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const { top, left, width, height } = card.getBoundingClientRect();
  if (!width || !height || top >= window.innerHeight || top + height <= 0) return;
  const copy = card.cloneNode(true) as HTMLElement;
  copy.inert = true;
  Object.assign(copy.style, { position: 'fixed', top: top + 'px', left: left + 'px', width: width + 'px', height: height + 'px', pointerEvents: 'none' });
  document.body.append(copy);
  const animation = copy.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-6px)' }], 150);
  animation.onfinish = animation.oncancel = () => copy.remove();
}

function useIsMobile(): boolean {
  const [isMobile, setIsMobile] = useState(() => window.matchMedia('(max-width: 639px)').matches);

  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  return isMobile;
}

const BOARD_STATE_KEY = 'careertrack.boardState';
const MOBILE_PAGE_SIZE = 8;
const DESKTOP_PAGE_SIZE = 25;

interface BoardPersistState {
  selection: BoardSelection;
  sortField: 'dateAdded' | 'lastUpdated' | 'company' | 'position';
  sortDirection: 'asc' | 'desc';
  mobileOpenStatuses: ApplicationStatus[];
}

const readBoardState = (userId?: string): Partial<BoardPersistState> => {
  try {
    const raw = userId && sessionStorage.getItem(BOARD_STATE_KEY + '.' + userId);
    return raw ? JSON.parse(raw) as Partial<BoardPersistState> : {};
  } catch {
    return {};
  }
};

interface PendingAssociationRetry {
  jobId: string;
  expectedCompanyName: string;
  retrying: boolean;
}

interface JobBoardProps {
  jobs: JobApplication[];
  userId: string;
  jobsRevision: number;
  onAddJob: (job: JobApplication) => Promise<JobApplication>;
  onEditJob: (job: JobApplication) => Promise<JobApplication>;
  onUpdateStatus: (id: string, status: ApplicationStatus) => Promise<void>;
  onDeleteJob: (id: string) => Promise<void>;
  onRefetchJobs?: (reason?: 'retry') => void | Promise<void>;
  resolveCompanyForJob?: (job: JobApplication) => ResolvedJobCompany;
  companies?: Company[];
  companyUsageCounts?: Record<string, number>;
  logoUrlsByCompanyId?: Record<string, string>;
  companyLogoStatesByCompanyId?: Record<string, CompanyLogoResolutionState>;
  logoPreferenceStatus?: CompanyLogoPreferenceStatus;
  onRefreshCompanyLogo?: (jobId: string, companyId: string) => Promise<boolean>;
  onSearchCompanyLogos?: (query: string) => Promise<CompanyLogoSearchResult>;
  onAssociateJobCompany?: (params: AssociateJobCompanyParams) => Promise<AssociateJobCompanyResult>;
  onUpdateCompanyWebsite?: (params: UpdateCompanyWebsiteParams) => Promise<Company>;
  onSaveCompanyLogoMode?: (params: SaveCompanyLogoModeParams) => Promise<void>;
  onUploadCompanyLogo?: (params: UploadCompanyLogoParams) => Promise<Company>;
  onRefetchCompanies?: () => void | Promise<void>;
  onJobDeleted?: (jobId: string) => void;
  language: Language;
  loading?: boolean;
  loadFailed?: boolean;
  roundsFailed?: boolean;
}

export const JobBoard: React.FC<JobBoardProps> = ({
  jobs,
  userId,
  jobsRevision,
  onAddJob,
  onEditJob,
  onUpdateStatus,
  onDeleteJob,
  onRefetchJobs,
  resolveCompanyForJob,
  companies = [],
  companyUsageCounts = {},
  logoUrlsByCompanyId = {},
  companyLogoStatesByCompanyId = {},
  logoPreferenceStatus = 'enabled',
  onRefreshCompanyLogo,
  onSearchCompanyLogos,
  onAssociateJobCompany,
  onUpdateCompanyWebsite,
  onSaveCompanyLogoMode,
  onUploadCompanyLogo,
  onRefetchCompanies,
  onJobDeleted,
  language,
  loading,
  loadFailed = false,
  roundsFailed = false,
}) => {
  const [restoredBoardState] = useState(() => readBoardState(userId));
  const hasRestoredMobileOpen = useRef((restoredBoardState.mobileOpenStatuses?.length ?? 0) > 0);

  const shortcutKey = 'careertrack.boardShortcuts.' + userId;
  const [shortcutsEnabled, setShortcutsEnabled] = useState(() => {
    try { return localStorage.getItem(shortcutKey) !== 'off'; }
    catch { return true; }
  });
  function changeShortcuts(enabled: boolean) {
    setShortcutsEnabled(enabled);
    try { localStorage.setItem(shortcutKey, enabled ? 'on' : 'off'); }
    catch { /* Keep the preference in memory. */ }
  }

  const boardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { sessionStorage.removeItem(BOARD_STATE_KEY); }
    catch { /* Storage may be disabled. Never import unowned filters. */ }
  }, []);

  // Filters & sorting
  const [selection, setSelection] = useState<BoardSelection>(() => restoreSelection(restoredBoardState.selection ?? emptySelection));

  const activeFilterCount = activeFields(selection).length;
  const hasActiveFilters = activeFilterCount > 0;
  const [sortField, setSortField] = useState<'dateAdded' | 'lastUpdated' | 'company' | 'position'>(restoredBoardState.sortField ?? 'dateAdded');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>(restoredBoardState.sortDirection ?? 'desc');
  const [jobToDelete, setJobToDelete] = useState<JobApplication | null>(null);
  const [moveToJob, setMoveToJob] = useState<JobApplication | null>(null);
  const [showModal, setShowModal] = useState(false);
  const [modalKey, setModalKey] = useState('new');
  const modalKeyCounterRef = useRef(0);
  const [formData, setFormData] = useState<Partial<JobApplication>>({});
  const [viewJobId, setViewJobId] = useState<string | null>(null);
  const [modalMode, setModalMode] = useState<'view' | 'edit'>('edit');
  const [resumeCalendarImport, setResumeCalendarImport] = useState(false);
  const [editor, setEditor] = useState<FilterEditor | null>(null);
  const showFilters = editor !== null;
  const [showSort, setShowSort] = useState(false);
  const [showMobileActions, setShowMobileActions] = useState(false);
  const [showMobileSort, setShowMobileSort] = useState(false);
  const [showExport, setShowExport] = useState(false);
  const [showEmptyColumns, setShowEmptyColumns] = useState(!hasActiveFilters);
  function changeSelection(next: BoardSelection) {
    setSelection(next);
    setShowEmptyColumns(!activeFields(next).length);
  }
  const resultsRef = useRef<HTMLSpanElement>(null);
  const moving = useRef(new Set<string>());
  const [mobileOpenStatuses, setMobileOpenStatuses] = useState<ApplicationStatus[]>(
    hasRestoredMobileOpen.current ? restoredBoardState.mobileOpenStatuses! : []
  );
  const [visibleCounts, setVisibleCounts] = useState<Partial<Record<ApplicationStatus, number>>>({});
  const [viewMode, setViewMode] = useState<BoardViewMode>(() => readBoardViewMode(userId));
  const [tablePage, setTablePage] = useState(1);
  const [showBackToTop, setShowBackToTop] = useState(false);
  const isMobile = useIsMobile();
  useEffect(() => {
    setEditor(null);
    setShowSort(false);
  }, [isMobile]);
  const moveSheetRef = useRef<HTMLDivElement>(null);
  const mobileActionsRef = useRef<HTMLDivElement>(null);
  const mobileSortSheetRef = useRef<HTMLDivElement>(null);
  const moveTrigger = useRef<HTMLButtonElement | null>(null);
  useFocusTrap(moveSheetRef, Boolean(moveToJob) && isMobile);

  useLayoutEffect(() => {
    const trigger = moveTrigger.current;
    const panel = moveSheetRef.current;
    if (!moveToJob || isMobile || !trigger || !panel) return;

    const position = () => {
      const rect = trigger.getBoundingClientRect();
      const left = rect.right + panel.offsetWidth + 16 <= window.innerWidth
        ? rect.right + 8 : rect.left - panel.offsetWidth - 8;
      panel.style.left = `${Math.max(8, left)}px`;
      panel.style.top = `${Math.max(8, Math.min(rect.top, window.innerHeight - panel.offsetHeight - 8))}px`;
    };
    let dismissedOutside = false;
    const dismiss = (event: Event) => {
      const target = event.target as Node;
      if (!panel.contains(target) && !trigger.contains(target)) {
        dismissedOutside = true;
        setMoveToJob(null);
      }
    };
    // CDN styles and translated text can change the panel after the first layout.
    const observer = new ResizeObserver(position);
    observer.observe(panel);
    observer.observe(trigger);
    // The trigger can be clipped by either the column or the horizontal board.
    const visibility = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) {
        dismissedOutside = true;
        setMoveToJob(null);
      }
    });
    visibility.observe(trigger);
    position();
    panel.querySelector('button')?.focus({ preventScroll: true });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, true);
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('focusin', dismiss);
    return () => {
      observer.disconnect();
      visibility.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position, true);
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('focusin', dismiss);
      if (!dismissedOutside) trigger.focus({ preventScroll: true });
    };
  }, [moveToJob, isMobile]);

  useFocusTrap(mobileActionsRef, showMobileActions);
  useFocusTrap(mobileSortSheetRef, showMobileSort);

  // Drag and Drop State (Mouse & Touch)
  const [dragOverColumn, setDragOverColumn] = useState<ApplicationStatus | null>(null);
  const [draggedItemId, setDraggedItemId] = useState<string | null>(null);

  // Toast + undo for status moves
  const [toastFocused, setToastFocused] = useState(false);
  const [toast, setToast] = useState<{
    kind: 'info' | 'error';
    text: string;
    undo?: { jobId: string; from: ApplicationStatus };
  } | null>(null);
  const [pendingAssociationRetries, setPendingAssociationRetries] = useState<Record<string, PendingAssociationRetry>>({});
  const associationAttempts = useRef(new Map<string, { expectedCompanyName: string }>());
  const [savingJobId, setSavingJobId] = useState<string | null>(null);
  const activeUserIdRef = useRef<string | undefined>(userId);
  activeUserIdRef.current = userId;
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!toast || toastFocused) return;
    const timer = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(timer);
  }, [toast, toastFocused]);

  useEffect(() => {
    setViewMode(readBoardViewMode(userId));
    associationAttempts.current.clear();
    setSavingJobId(null);
    setPendingAssociationRetries({});
  }, [userId]);

  const handleSelectViewMode = useCallback((nextMode: BoardViewMode) => {
    setMoveToJob(null);
    setViewMode(nextMode);
    writeBoardViewMode(userId, nextMode);
  }, [userId]);

  const handleToggleTableSort = useCallback((field: TableSortableField) => {
    if (sortField === field) {
      setSortDirection((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDirection(field === 'lastUpdated' ? 'desc' : 'asc');
    }
  }, [sortField]);

  // Persist board view state across navigation (filters, sort, accordion)
  useEffect(() => {
    const state: BoardPersistState = {
      selection,
      sortField,
      sortDirection,
      mobileOpenStatuses,
    };
    try {
      if (userId) sessionStorage.setItem(BOARD_STATE_KEY + '.' + userId, JSON.stringify(state));
    } catch {
      // Keep the board usable when sessionStorage is unavailable.
    }
  }, [userId, selection, sortField, sortDirection, mobileOpenStatuses]);

  // Auto-scroll Refs
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<{ x: number, y: number } | null>(null);

  // Touch specific state
  const [isTouchDragging, setIsTouchDragging] = useState(false);
  const [touchPos, setTouchPos] = useState<{ x: number, y: number } | null>(null);
  const dragItemTimer = useRef<number | null>(null);
  const sortRef = useRef<HTMLDivElement>(null);
  const didInitMobileOpen = useRef(false);

  // Horizontal scroll affordance (edge fades)
  const [showLeftFade, setShowLeftFade] = useState(false);
  const [showRightFade, setShowRightFade] = useState(false);

  const updateScrollFades = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    setShowLeftFade(el.scrollLeft > 4);
    setShowRightFade(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  const getScrollOwner = useCallback(() => (
    scrollContainerRef.current?.closest('main') ?? document.querySelector('main')
  ), []);

  const getPageScrollTop = useCallback(() => {
    const main = getScrollOwner();
    const mainScrollTop = main instanceof HTMLElement ? main.scrollTop : 0;
    return Math.max(mainScrollTop, window.scrollY);
  }, [getScrollOwner]);

  const updateBackToTop = useCallback(() => {
    setShowBackToTop(getPageScrollTop() > window.innerHeight * 0.75);
  }, [getPageScrollTop]);

  const t = TRANSLATIONS[language];
  const columns = useMemo(() => Object.values(ApplicationStatus), []);

  // Auto-scroll logic for drag & drop
  useEffect(() => {
    if (!draggedItemId) {
      pointerRef.current = null;
      return;
    }

    let animationFrameId: number;
    const container = scrollContainerRef.current;

    const scrollLoop = () => {
      if (!container || !pointerRef.current) {
        animationFrameId = requestAnimationFrame(scrollLoop);
        return;
      }

      const { x, y } = pointerRef.current;
      const speed = 15;
      if (isMobile) {
        const main = getScrollOwner();
        if (main) {
          const { top, bottom } = main.getBoundingClientRect();
          const delta = y < top + 100 ? -speed : y > bottom - 80 ? speed : 0;
          if (delta) {
            main.scrollTop += delta;
            const target = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-column-id]');
            setDragOverColumn((target?.dataset.columnId as ApplicationStatus) ?? null);
          }
        }
      } else {
        const { left, right } = container.getBoundingClientRect();
        if (x < left + 100) container.scrollLeft -= speed;
        else if (x > right - 100) container.scrollLeft += speed;
      }

      animationFrameId = requestAnimationFrame(scrollLoop);
    };

    animationFrameId = requestAnimationFrame(scrollLoop);
    return () => cancelAnimationFrame(animationFrameId);
  }, [draggedItemId, isMobile, getScrollOwner]);

  // Handle outside clicks for sort dropdown
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (sortRef.current && !sortRef.current.contains(event.target as Node)) {
        setShowSort(false);
      }
    };
    if (showSort) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [showSort]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !['Escape', '/', 'f', 'F'].includes(event.key) ||
          document.querySelector('header [aria-controls="app-sidebar"][aria-expanded="true"]')) return;
      if (event.key === 'Escape') {
        if (moveToJob) setMoveToJob(null);
        else if (showMobileSort) setShowMobileSort(false);
        else if (showMobileActions) setShowMobileActions(false);
        else if (showFilters) setEditor(null);
        else if (showSort) {
          setShowSort(false);
          sortRef.current?.querySelector('button')?.focus();
        }
        return;
      }
      if (!shortcutsEnabled || event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
      const key = event.key.toLowerCase();
      const target = event.target;
      if (target instanceof HTMLElement && (target.isContentEditable ||
          target.closest('input, textarea, select, [role="textbox"], [role="searchbox"], [role="combobox"]'))) return;
      if (showSort || document.querySelector('[role="dialog"], [role="alertdialog"], dialog[open]')) return;

      const control = boardRef.current?.querySelector<HTMLElement>(key === '/' ? '[aria-keyshortcuts="/"]' : '[aria-keyshortcuts="F"]');
      if (!canFocus(control)) return;
      event.preventDefault();
      control.focus();
      if (key === 'f') setEditor('menu');
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [shortcutsEnabled, showSort, showFilters, showMobileActions, showMobileSort, moveToJob]);

  const openAddModal = () => {
    setResumeCalendarImport(false);
    modalKeyCounterRef.current += 1;
    setModalKey(`new-${modalKeyCounterRef.current}`);
    setFormData({
      company: '',
      position: '',
      location: '',
      salary: '',
      link: '',
      notes: '',
      status: ApplicationStatus.RESEARCH,
    });
    setModalMode('edit');
    setShowModal(true);
  };

  const openViewModal = useCallback((job: JobApplication) => {
    setResumeCalendarImport(false);
    setModalKey(job.id);
    setFormData({ ...job });
    setViewJobId(job.id);
    setModalMode('view');
    setShowModal(true);
  }, []);

  const openEditModal = useCallback((job: JobApplication) => {
    setResumeCalendarImport(false);
    setModalKey(job.id);
    setFormData({ ...job });
    setModalMode('edit');
    setShowModal(true);
  }, []);

  const switchToEditMode = () => {
    setResumeCalendarImport(false);
    setModalMode('edit');
  };

  useEffect(() => {
    const pendingImport = readPendingCalendarImport();
    if (!pendingImport || jobs.length === 0) return;

    const job = jobs.find((candidate) => candidate.id === pendingImport.jobId);
    if (!job) return;

    setModalKey(job.id);
    setFormData({ ...job });
    setViewJobId(null);
    setModalMode('edit');
    setResumeCalendarImport(true);
    setShowModal(true);
    clearPendingCalendarImport();
  }, [jobs]);

  const toggleMobileStatus = (status: ApplicationStatus) => {
    setMobileOpenStatuses((prev) =>
      prev.includes(status) ? prev.filter((s) => s !== status) : [...prev, status]
    );
  };

  const associateSavedJob = useCallback(async (
    jobId: string,
    expectedCompanyName: string,
    expectedOwnerId?: string
  ) => {
    const ownerId = expectedOwnerId ?? activeUserIdRef.current;
    if (
      !isMountedRef.current ||
      !onAssociateJobCompany ||
      !normalizeCompanyName(expectedCompanyName) ||
      !ownerId ||
      activeUserIdRef.current !== ownerId
    ) {
      return;
    }

    const attempt = { expectedCompanyName };
    associationAttempts.current.set(jobId, attempt);
    const isCurrent = () =>
      isMountedRef.current &&
      activeUserIdRef.current === ownerId &&
      associationAttempts.current.get(jobId) === attempt;
    setPendingAssociationRetries((prev) => {
      if (!(jobId in prev)) return prev;
      return {
        ...prev,
        [jobId]: { jobId, expectedCompanyName, retrying: true },
      };
    });

    try {
      await onAssociateJobCompany({ jobId, expectedCompanyName, expectedOwnerId: ownerId });
      if (!isCurrent()) return;
      setPendingAssociationRetries((prev) => {
        if (!(jobId in prev)) return prev;
        const next = { ...prev };
        delete next[jobId];
        return next;
      });
    } catch {
      if (!isCurrent()) return;
      setPendingAssociationRetries((prev) => ({
        ...prev,
        [jobId]: { jobId, expectedCompanyName, retrying: false },
      }));
    } finally {
      if (isCurrent()) associationAttempts.current.delete(jobId);
    }
  }, [onAssociateJobCompany]);

  const handleRetryPendingAssociations = useCallback(() => {
    const entries = (Object.values(pendingAssociationRetries) as PendingAssociationRetry[])
      .filter((entry) => !entry.retrying);
    entries.forEach((entry) => {
      void associateSavedJob(entry.jobId, entry.expectedCompanyName);
    });
  }, [pendingAssociationRetries, associateSavedJob]);

  // Invalidate in-flight attempts as well as visible retries before a late
  // failure can reinstate a warning for an employer changed on another client.
  useLayoutEffect(() => {
    const isObsolete = (jobId: string, expectedCompanyName: string) => {
      // Optimistic edits and deletes can still roll back to the original employer.
      if (jobId === savingJobId || jobId === jobToDelete?.id) return false;
      const job = jobs.find(candidate => candidate.id === jobId);
      if (!job || normalizeCompanyName(job.company) !== normalizeCompanyName(expectedCompanyName)) {
        return true;
      }
      const resolved = resolveCompanyForJob?.(job);
      return Boolean(resolved?.association && !resolved.isStale);
    };

    for (const [jobId, attempt] of associationAttempts.current) {
      if (isObsolete(jobId, attempt.expectedCompanyName)) associationAttempts.current.delete(jobId);
    }
    setPendingAssociationRetries(prev => {
      const entries = Object.entries<PendingAssociationRetry>(prev);
      const remaining = entries.filter(([jobId, entry]) => !isObsolete(jobId, entry.expectedCompanyName));
      return remaining.length === entries.length ? prev : Object.fromEntries(remaining);
    });
  }, [jobs, resolveCompanyForJob, savingJobId, jobToDelete]);

  const isCompanyRevisionConflict = (error: unknown): boolean => {
    const message = error instanceof Error ? error.message : String(error ?? '');
    return (
      message.includes('company_revision_conflict') ||
      message.includes('association_revision_conflict') ||
      message.includes('company_not_found')
    );
  };

  const clearPendingAssociationRetry = useCallback((jobId: string) => {
    associationAttempts.current.delete(jobId);
    setPendingAssociationRetries((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  }, []);

  const applyCompanyIdentityChanges = useCallback(
    async (
      job: JobApplication,
      identity: JobCompanyIdentitySubmission,
      ownerId: string | undefined,
      isIdentityOnly: boolean
    ): Promise<JobModalSaveResult | void> => {
      if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;

      const currentResolved = resolveCompanyForJob?.(job) ?? null;
      const previousCompanyId =
        currentResolved?.association?.companyId ?? currentResolved?.company?.id ?? null;
      const needsAssociationCall = Boolean(
        onAssociateJobCompany &&
        (
          identity.mode === 'select' ||
          identity.mode === 'separate' ||
          !currentResolved?.association ||
          currentResolved.isStale ||
          (identity.jobFieldsDirty &&
            currentResolved.association.normalizedCompanyNameSnapshot !==
              normalizeCompanyName(job.company))
        )
      );

      let targetCompanyId: string | null = currentResolved?.company?.id ?? null;
      let targetCompanyRevision: number | null =
        identity.expectedCompanyRevision ?? currentResolved?.company?.revision ?? null;
      let currentCompanyDomain: string | null = currentResolved?.company?.websiteDomain ?? null;
      let currentCompanyProvenance = currentResolved?.company?.domainProvenance ?? null;
      let assocResult: AssociateJobCompanyResult | null = null;
      const logoChange = identity.logoModeChange;
      const logoUpload = identity.logoUpload;
      let updatedWebsiteCompany: Company | undefined;
      let uploadStepReached = false;

      try {
        if (logoChange && identity.expectedCompanyRevision !== logoChange.revision) {
          throw new Error('company_revision_conflict');
        }
        if (needsAssociationCall && onAssociateJobCompany) {
          const shouldGuardSelectCompanyRevision =
            identity.mode === 'select' &&
            (identity.websiteChanged ||
              Boolean(logoChange) ||
              Boolean(logoUpload) ||
              Boolean(identity.expectedCompanyWasConflict));
          assocResult = await onAssociateJobCompany({
            jobId: job.id,
            expectedCompanyName: job.company,
            expectedOwnerId: ownerId,
            mode: identity.mode,
            selectedCompanyId: identity.mode === 'select' ? (identity.selectedCompanyId ?? null) : null,
            domainHint:
              identity.mode === 'automatic' || identity.mode === 'separate'
                ? (identity.matchingDomainHint ?? (identity.websiteChanged ? (identity.websiteDomain ?? null) : null))
                : null,
            expectedAssociationRevision:
              identity.expectedAssociationRevision ?? currentResolved?.association?.revision ?? null,
            expectedCompanyRevision: shouldGuardSelectCompanyRevision
              ? (identity.expectedCompanyRevision ?? null)
              : null,
          });
          if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
          targetCompanyId = assocResult.company.id;
          currentCompanyDomain = assocResult.company.websiteDomain ?? null;
          currentCompanyProvenance = assocResult.company.domainProvenance ?? null;

          // When select validated expectedCompanyRevision in SQL (or a brand-new
          // Company was created), assocResult.company.revision is authoritative;
          // otherwise preserve the captured revision so concurrent edits are never
          // overwritten.
          if (
            identity.mode === 'separate' ||
            assocResult.createdCompany ||
            shouldGuardSelectCompanyRevision
          ) {
            targetCompanyRevision = assocResult.company.revision;
          } else {
            targetCompanyRevision = identity.expectedCompanyRevision ?? assocResult.company.revision;
          }
          clearPendingAssociationRetry(job.id);
        }

        if (identity.websiteChanged && onUpdateCompanyWebsite) {
          const completedAssociation = assocResult
            ? { company: assocResult.company, association: assocResult.association }
            : undefined;

          // Verify separation actually moved this application to a fresh Company
          // before mutating its website.
          if (
            identity.mode === 'separate' &&
            assocResult &&
            (!assocResult.createdCompany ||
              (previousCompanyId !== null && assocResult.company.id === previousCompanyId))
          ) {
            await onRefetchCompanies?.();
            return {
              keepOpen: true,
              savedJob: job,
              resetStagedRevision: true,
              completedAssociation,
              errorMessage: t.modal.companyIdentity.conflictError,
            };
          }

          // Reject if another tab relinked this application to a different Company
          // or bumped its association revision while a website edit was staged
          // (checked whether or not an association RPC ran in this save).
          const liveCompanyId = assocResult
            ? assocResult.company.id
            : (currentResolved?.company?.id ?? null);
          const liveAssociation = assocResult
            ? assocResult.association
            : (currentResolved?.association ?? null);
          const concurrentRelinkDetected = Boolean(
            identity.mode !== 'separate' &&
            (
              (identity.expectedWebsiteTargetCompanyId &&
                liveCompanyId !== null &&
                liveCompanyId !== identity.expectedWebsiteTargetCompanyId) ||
              (!assocResult &&
                identity.expectedAssociationRevision != null &&
                liveAssociation !== null &&
                liveAssociation.revision !== identity.expectedAssociationRevision)
            )
          );

          if (concurrentRelinkDetected) {
            await onRefetchCompanies?.();
            return {
              keepOpen: true,
              savedJob: job,
              resetStagedRevision: true,
              completedAssociation,
              errorMessage: t.modal.companyIdentity.conflictError,
            };
          }

          // Never apply a staged website edit to a preserved/flagged link or a
          // Company other than the one the form showed.
          const returnedNeedsReview = Boolean(
            assocResult
              ? assocResult.association.needsReview || assocResult.company.reviewState === 'conflict'
              : identity.mode !== 'select' &&
                (currentResolved?.association?.needsReview || currentResolved?.company?.reviewState === 'conflict')
          );
          const mismatchedExpectedCompany = Boolean(
            assocResult &&
            identity.mode !== 'separate' &&
            !identity.expectedWebsiteTargetCompanyId &&
            !assocResult.createdCompany &&
            assocResult.company.normalizedName !== normalizeCompanyName(job.company)
          );

          if (returnedNeedsReview || mismatchedExpectedCompany) {
            await onRefetchCompanies?.();
            return {
              keepOpen: true,
              savedJob: job,
              resetStagedRevision: true,
              completedAssociation,
              errorMessage: t.modal.companyIdentity.reviewRequiredBeforeWebsite,
            };
          }

          if (targetCompanyId && targetCompanyRevision !== null) {
            const desiredDomain = identity.websiteDomain ?? null;
            const currentReviewState = assocResult
              ? assocResult.company.reviewState
              : (currentResolved?.company?.reviewState ?? 'none');
            const alreadyMatchesConfirmed =
              currentCompanyDomain === desiredDomain &&
              currentReviewState === 'none' &&
              (desiredDomain === null || isConfirmedDomainProvenance(currentCompanyProvenance));

            if (!alreadyMatchesConfirmed) {
              const websiteAssociationRevision = assocResult
                ? assocResult.association.revision
                : (identity.expectedAssociationRevision ?? currentResolved?.association?.revision ?? null);
              updatedWebsiteCompany = await onUpdateCompanyWebsite({
                companyId: targetCompanyId,
                websiteDomain: desiredDomain,
                expectedRevision: targetCompanyRevision,
                domainProvenance: identity.websiteProvenance ?? 'user_confirmed',
                jobId: job.id,
                expectedAssociationRevision: websiteAssociationRevision,
                expectedOwnerId: ownerId,
              });
              if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
              targetCompanyRevision = updatedWebsiteCompany.revision;
            }
          }
        }

        if (logoUpload && onUploadCompanyLogo) {
          uploadStepReached = true;
          const completedAssociation = assocResult
            ? { company: updatedWebsiteCompany ?? assocResult.company, association: assocResult.association }
            : undefined;
          const association = assocResult?.association ?? currentResolved?.association ?? null;
          const liveCompanyId = assocResult
            ? assocResult.company.id
            : (currentResolved?.company?.id ?? null);

          if (
            identity.mode === 'separate' &&
            assocResult &&
            (!assocResult.createdCompany ||
              (previousCompanyId !== null && assocResult.company.id === previousCompanyId))
          ) {
            await onRefetchCompanies?.();
            return {
              keepOpen: true,
              savedJob: job,
              resetStagedRevision: true,
              updatedWebsiteCompany,
              completedAssociation,
              logoUploadFailed: false,
              errorMessage: t.modal.companyIdentity.conflictError,
            };
          }

          const returnedNeedsReview = Boolean(
            assocResult
              ? assocResult.association.needsReview || assocResult.company.reviewState === 'conflict'
              : identity.mode !== 'select' &&
                (currentResolved?.association?.needsReview || currentResolved?.company?.reviewState === 'conflict')
          );

          if (returnedNeedsReview) {
            await onRefetchCompanies?.();
            return {
              keepOpen: true,
              savedJob: job,
              resetStagedRevision: true,
              updatedWebsiteCompany,
              completedAssociation,
              logoUploadFailed: false,
              errorMessage: t.modal.companyIdentity.reviewRequiredBeforeLogo,
            };
          }

          const expectedUploadCompanyId = logoUpload.companyId;
          const expectedUploadAssocRev = logoUpload.associationRevision;
          const concurrentUploadConflict = Boolean(
            !association ||
            !targetCompanyId ||
            targetCompanyRevision === null ||
            association.companyId !== targetCompanyId ||
            (identity.mode !== 'separate' &&
              !assocResult &&
              ((expectedUploadCompanyId && liveCompanyId !== expectedUploadCompanyId) ||
                (expectedUploadAssocRev != null && association.revision !== expectedUploadAssocRev)))
          );

          if (concurrentUploadConflict) {
            throw new Error('association_revision_conflict');
          }

          const uploadExpectedRevision =
            !assocResult && !updatedWebsiteCompany && logoUpload.revision != null
              ? logoUpload.revision
              : targetCompanyRevision!;

          await onUploadCompanyLogo({
            companyId: targetCompanyId!,
            file: logoUpload.file,
            expectedRevision: uploadExpectedRevision,
            jobId: job.id,
            expectedAssociationRevision: association!.revision,
            expectedOwnerId: ownerId,
          });
          if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
        } else if (logoChange && onSaveCompanyLogoMode) {
          const association = assocResult?.association ?? currentResolved?.association;
          if (!association || association.companyId !== logoChange.companyId ||
              targetCompanyId !== logoChange.companyId ||
              (!assocResult && association.revision !== logoChange.associationRevision) ||
              targetCompanyRevision === null) {
            throw new Error('association_revision_conflict');
          }
          await onSaveCompanyLogoMode({
            companyId: logoChange.companyId,
            mode: logoChange.mode,
            expectedRevision: targetCompanyRevision,
            jobId: job.id,
            expectedAssociationRevision: association.revision,
            expectedOwnerId: ownerId,
          });
          if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
        }

        clearPendingAssociationRetry(job.id);
        setShowModal(false);
        return;
      } catch (error) {
        if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
        const ci = t.modal.companyIdentity;
        const errorCode =
          typeof (error as { code?: unknown })?.code === 'string'
            ? ((error as { code: string }).code)
            : error instanceof Error
              ? error.message
              : '';
        const isConflict = isCompanyRevisionConflict(error);
        const isReviewRequired = errorCode === 'company_review_required';
        if (isConflict || isReviewRequired) {
          await onRefetchCompanies?.();
        }
        const isNonRetryableUploadError =
          isReviewRequired ||
          errorCode === 'image_too_large' ||
          errorCode === 'dimensions_exceeded' ||
          errorCode === 'unsupported_format' ||
          errorCode === 'animated_image_not_allowed' ||
          errorCode === 'empty_image' ||
          errorCode === 'invalid_image';
        let errorMessage: string;
        if (isReviewRequired) {
          errorMessage = ci.reviewRequiredBeforeLogo;
        } else if (isConflict) {
          errorMessage = ci.conflictError;
        } else if (uploadStepReached) {
          switch (errorCode) {
            case 'image_too_large':
              errorMessage = ci.uploadTooLarge;
              break;
            case 'dimensions_exceeded':
              errorMessage = ci.uploadDimensionsExceeded;
              break;
            case 'unsupported_format':
              errorMessage = ci.uploadUnsupportedFormat;
              break;
            case 'animated_image_not_allowed':
              errorMessage = ci.uploadAnimatedNotAllowed;
              break;
            case 'empty_image':
            case 'invalid_image':
              errorMessage = ci.uploadInvalidImage;
              break;
            case 'rate_limited':
              errorMessage = ci.uploadRateLimited;
              break;
            default:
              errorMessage = isIdentityOnly ? ci.uploadFailed : ci.uploadFailedJobSaved;
              break;
          }
        } else {
          errorMessage = isIdentityOnly ? ci.saveIdentityOnlyError : ci.saveIdentityError;
        }
        return {
          keepOpen: true,
          savedJob: job,
          resetStagedRevision: isConflict || isReviewRequired,
          updatedWebsiteCompany,
          logoUploadFailed: Boolean(uploadStepReached && !isNonRetryableUploadError),
          completedAssociation: assocResult
            ? { company: updatedWebsiteCompany ?? assocResult.company, association: assocResult.association }
            : undefined,
          errorMessage,
        };
      }
    },
    [
      resolveCompanyForJob,
      onAssociateJobCompany,
      onUpdateCompanyWebsite,
      onSaveCompanyLogoMode,
      onUploadCompanyLogo,
      onRefetchCompanies,
      clearPendingAssociationRetry,
      t,
    ]
  );

  const handleSaveJob = async (
    data: Partial<JobApplication>,
    identity?: JobCompanyIdentitySubmission
  ): Promise<JobModalSaveResult | void> => {
    const ownerId = activeUserIdRef.current;
    const today = formatLocalDate();

    // Identity-only changes on an existing application bypass job edits completely
    // so jobs.updated_at and Application Events remain untouched.
    if (data.id && identity && !identity.jobFieldsDirty) {
      if (!identity.companyIdentityDirty) {
        setShowModal(false);
        return;
      }
      const existingJob = jobs.find((candidate) => candidate.id === data.id) ?? (data as JobApplication);
      return applyCompanyIdentityChanges(existingJob, identity, ownerId, true);
    }

    try {
      if (data.id) {
        const currentJob = jobs.find(candidate => candidate.id === data.id);
        const previousCompany = currentJob?.company;
        // Edit existing job fields first
        setSavingJobId(data.id);
        const savedJob = await onEditJob({
          ...data,
          // A move may have completed since this form opened. Keep it unless the user edited status.
          status: currentJob && data.status === formData.status ? currentJob.status : data.status,
          lastUpdated: today,
          // Preserve link field - convert empty string to undefined for optional field
          link: data.link && data.link.trim() ? data.link.trim() : undefined
        } as JobApplication);
        if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
        await onRefetchJobs?.();
        if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;

        const hasExplicitIdentityStep = Boolean(
          identity &&
            (identity.companyIdentityDirty ||
              identity.mode !== 'automatic' ||
              identity.websiteChanged ||
              Boolean(identity.matchingDomainHint))
        );
        if (hasExplicitIdentityStep && identity) {
          setFormData(savedJob);
          return applyCompanyIdentityChanges(savedJob, identity, ownerId, false);
        }

        setShowModal(false);

        const employerChanged =
          previousCompany === undefined ||
          normalizeCompanyName(previousCompany) !== normalizeCompanyName(savedJob.company);
        if (employerChanged || pendingAssociationRetries[savedJob.id]) {
          void associateSavedJob(savedJob.id, savedJob.company, ownerId);
        }
      } else {
        // Create new job first
        const job: JobApplication = {
          id: Math.random().toString(36).substr(2, 9),
          company: data.company!,
          position: data.position!,
          location: data.location?.trim() || '',
          status: data.status || ApplicationStatus.RESEARCH,
          dateAdded: today,
          lastUpdated: today,
          notes: data.notes || '',
          salary: data.salary,
          // Preserve link field - convert empty string to undefined for optional field
          link: data.link && data.link.trim() ? data.link.trim() : undefined
        };
        const savedJob = await onAddJob(job);
        if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
        await onRefetchJobs?.();
        if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;

        const hasExplicitIdentityStep = Boolean(
          identity &&
            (identity.companyIdentityDirty ||
              identity.mode !== 'automatic' ||
              identity.websiteChanged ||
              Boolean(identity.logoUpload) ||
              Boolean(identity.matchingDomainHint))
        );
        if (hasExplicitIdentityStep && identity) {
          setFormData(savedJob);
          return applyCompanyIdentityChanges(savedJob, identity, ownerId, false);
        }

        setShowModal(false);
        void associateSavedJob(savedJob.id, savedJob.company, ownerId);
      }
    } catch {
      if (!isMountedRef.current || activeUserIdRef.current !== ownerId) return;
      setToast({ kind: 'error', text: t.board.errorSave });
    } finally {
      if (data.id && isMountedRef.current && activeUserIdRef.current === ownerId) {
        setSavingJobId(null);
      }
    }
  };

  const confirmDelete = async () => {
    if (!jobToDelete) return;
    const deletedJobId = jobToDelete.id;
    const where = jobToDelete.company
      ? `${jobToDelete.company}: ${t.board.deleted}`
      : t.board.deleted;
    try {
      await onDeleteJob(deletedJobId);
      associationAttempts.current.delete(deletedJobId);
      setPendingAssociationRetries((prev) => {
        if (!(deletedJobId in prev)) return prev;
        const next = { ...prev };
        delete next[deletedJobId];
        return next;
      });
      onJobDeleted?.(deletedJobId);
      setJobToDelete(null);
      setToast({ kind: 'info', text: where });
    } catch {
      setToast({ kind: 'error', text: t.board.errorDelete });
    }
  };

  useLayoutEffect(() => {
    // The row or card that opened the move menu may no longer be mounted.
    if (toast?.undo && document.activeElement === document.body) {
      resultsRef.current?.focus();
    }
  }, [toast]);

  // Store the move in the toast, so Undo runs against the latest status and refreshes history.
  const recordMove = useCallback(async (jobId: string, to: ApplicationStatus, undo = false) => {
    if (undo) {
      resultsRef.current?.focus();
      setToast(null);
    }
    const job = jobs.find(j => j.id === jobId);
    if (!job || job.status === to || moving.current.has(jobId)) return;
    const card = hasActiveFilters && scrollContainerRef.current?.querySelector<HTMLElement>(`[data-job-id="${CSS.escape(jobId)}"]`);
    moving.current.add(jobId);
    try {
      await onUpdateStatus(jobId, to);
      if (!undo) setToast({
        kind: 'info',
        text: `${job.company} → ${t.board.status[to]}`,
        undo: { jobId, from: job.status },
      });
    } catch {
      setToast({ kind: 'error', text: t.board.errorStatusUpdate });
      return;
    } finally {
      moving.current.delete(jobId);
    }
    if (card) fadeMovedCard(card);
  }, [jobs, onUpdateStatus, t, hasActiveFilters]);

  // --- Mouse Drag Handlers ---
  const dragStartFrame = useRef<number>();
  useEffect(() => () => cancelAnimationFrame(dragStartFrame.current), []);
  const handleDragStart = useCallback((e: React.DragEvent, jobId: string) => {
    // Inserting columns during dragstart can make Chromium cancel the native drag.
    dragStartFrame.current = requestAnimationFrame(() => setDraggedItemId(jobId));
    e.dataTransfer.setData('jobId', jobId);
    e.dataTransfer.effectAllowed = 'move';
    // Set transparent image to avoid default ghost blocking view
    const img = new Image();
    img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
    e.dataTransfer.setDragImage(img, 0, 0);
  }, []);

  const handleDragEnd = useCallback(() => {
    cancelAnimationFrame(dragStartFrame.current);
    setDraggedItemId(null);
    setDragOverColumn(null);
    pointerRef.current = null;
  }, []);

  const handleDragOver = (e: React.DragEvent, status: ApplicationStatus) => {
    e.preventDefault();
    // Update pointer position for auto-scroll
    pointerRef.current = { x: e.clientX, y: e.clientY };

    if (dragOverColumn !== status) {
      setDragOverColumn(status);
    }
  };

  const handleContainerDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    pointerRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleDragLeave = (e: React.DragEvent) => {
    const currentTarget = e.currentTarget;
    const relatedTarget = e.relatedTarget as Node;
    if (currentTarget.contains(relatedTarget)) return;
    setDragOverColumn(null);
  };

  const handleDrop = (e: React.DragEvent, status: ApplicationStatus) => {
    e.preventDefault();
    handleDragEnd();
    const jobId = e.dataTransfer.getData('jobId');
    if (jobId) {
      const job = jobs.find(j => j.id === jobId);
      if (job && job.status !== status) {
        recordMove(jobId, status);
      }
    }
  };

  // React touch listeners are passive. Suppress native scrolling only after long press.
  useEffect(() => {
    if (!isTouchDragging) return;
    const preventScroll = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    document.addEventListener('touchmove', preventScroll, { passive: false });
    return () => document.removeEventListener('touchmove', preventScroll);
  }, [isTouchDragging]);

  useEffect(() => () => clearTimeout(dragItemTimer.current), []);

  // --- Touch Drag Handlers ---
  const handleTouchStart = useCallback((e: React.TouchEvent, job: JobApplication) => {
    const touch = e.touches[0];
    const x = touch.clientX;
    const y = touch.clientY;

    // Start a timer for long press
    dragItemTimer.current = window.setTimeout(() => {
      setDraggedItemId(job.id);
      setIsTouchDragging(true);
      setTouchPos({ x, y });
      pointerRef.current = null; // Wait for finger movement before scrolling or selecting a target.
      // Try to vibrate for feedback
      if (navigator.vibrate) navigator.vibrate(50);
    }, 300); // 300ms long press to activate drag
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (!isTouchDragging) {
      // If we move before the timer fires, it's a scroll, not a drag. Cancel timer.
      if (dragItemTimer.current) {
        clearTimeout(dragItemTimer.current);
        dragItemTimer.current = null;
      }
      return;
    }

    const touch = e.touches[0];
    setTouchPos({ x: touch.clientX, y: touch.clientY });
    pointerRef.current = { x: touch.clientX, y: touch.clientY }; // Update pointer ref

    // Identify which column is under the finger
    const element = document.elementFromPoint(touch.clientX, touch.clientY);
    const column = element?.closest('[data-column-id]');

    if (column) {
      const status = column.getAttribute('data-column-id') as ApplicationStatus;
      if (dragOverColumn !== status) setDragOverColumn(status);
    } else {
      setDragOverColumn(null);
    }
  }, [isTouchDragging, dragOverColumn]);

  const cancelTouchDrag = useCallback(() => {
    clearTimeout(dragItemTimer.current);
    dragItemTimer.current = null;
    if (!isTouchDragging) return;
    setIsTouchDragging(false);
    setTouchPos(null);
    handleDragEnd();
  }, [isTouchDragging, handleDragEnd]);

  const handleTouchEnd = useCallback(() => {
    if (isTouchDragging && draggedItemId && dragOverColumn) recordMove(draggedItemId, dragOverColumn);
    cancelTouchDrag();
  }, [isTouchDragging, draggedItemId, dragOverColumn, recordMove, cancelTouchDrag]);

  const getNextStatus = useCallback((current: ApplicationStatus): ApplicationStatus | null => {
    const idx = columns.indexOf(current);
    if (idx < columns.length - 1) return columns[idx + 1];
    return null;
  }, [columns]);

  const handleDeleteRequest = useCallback((job: JobApplication) => {
    setJobToDelete(job);
  }, []);

  const handleNextStatus = useCallback((job: JobApplication) => {
    const next = getNextStatus(job.status);
    if (next) {
      recordMove(job.id, next);
    }
  }, [getNextStatus, recordMove]);
  const clock = useBoardDates(userId, jobsRevision, historyScope(selection, jobs));
  const currentTime = clock.now;
  const roundsUnavailable = roundsFailed || loadFailed;
  const blocked = clock.pending || (roundsUnavailable && needsRounds(selection));
  const compareJobs = useCallback((a: JobApplication, b: JobApplication) => {
    const dir = sortDirection === 'asc' ? 1 : -1;
    let cmp = 0;

    switch (sortField) {
      case 'company':
        cmp = a.company.localeCompare(b.company);
        break;
      case 'position':
        cmp = a.position.localeCompare(b.position);
        break;
      case 'lastUpdated':
        cmp = getLastUpdatedTimestamp(a.updatedAt, a.lastUpdated)
          - getLastUpdatedTimestamp(b.updatedAt, b.lastUpdated);
        break;
      case 'dateAdded':
      default:
        if (a.dateAdded === b.dateAdded) cmp = 0;
        else cmp = a.dateAdded < b.dateAdded ? -1 : 1;
        break;
    }

    // Resolve ties consistently even when a refetch changes the input order.
    return cmp * dir || a.id.localeCompare(b.id);
  }, [sortField, sortDirection]);
  const { visibleJobs, evidence } = useMemo(() => {
    const { items, evidence } = evaluateBoard(jobs, selection, clock.context);
    return { visibleJobs: items.sort(compareJobs), evidence };
  }, [jobs, selection, compareJobs, clock.context]);

  const { statusCounts, jobsByStatus } = useMemo(() => {
    const counts = {} as Record<ApplicationStatus, number>;
    const byStatus = {} as Record<ApplicationStatus, JobApplication[]>;

    columns.forEach((status) => {
      counts[status] = 0;
      byStatus[status] = [];
    });

    visibleJobs.forEach((job) => {
      if (byStatus[job.status]) {
        counts[job.status]++;
        byStatus[job.status].push(job);
      }
    });

    return { statusCounts: counts, jobsByStatus: byStatus };
  }, [columns, visibleJobs]);

  const pageSize = isMobile ? MOBILE_PAGE_SIZE : DESKTOP_PAGE_SIZE;
  useEffect(() => {
    setVisibleCounts({});
  }, [pageSize, selection, sortField, sortDirection]);

  useEffect(() => {
    setTablePage(1);
  }, [selection, sortField, sortDirection]);

  const unavailable = Boolean(loading || loadFailed || blocked);
  const totalTablePages = Math.max(1, Math.ceil(visibleJobs.length / TABLE_PAGE_SIZE));
  useEffect(() => {
    // A history refresh has no count yet. Only clamp against a complete result.
    if (!unavailable) setTablePage(prev => Math.min(prev, totalTablePages));
  }, [totalTablePages, unavailable]);

  const showNextJobs = useCallback((status: ApplicationStatus, total: number) => {
    setVisibleCounts((prev) => ({
      ...prev,
      [status]: Math.min((prev[status] ?? pageSize) + pageSize, total),
    }));
  }, [pageSize]);

  const showLessJobs = useCallback((status: ApplicationStatus) => {
    setVisibleCounts((prev) => {
      const next = { ...prev };
      delete next[status];
      return next;
    });
    const section = document.querySelector(`[data-column-id="${status}"]`);
    if (!isMobile) {
      document.getElementById(`column-${status}`)?.scrollTo({ top: 0 });
      return;
    }
    section?.scrollIntoView({ behavior: boardScrollBehavior(), block: 'start' });
  }, [isMobile]);

  const hasEmptyColumns = columns.some(status => statusCounts[status] === 0);
  const visibleColumns = useMemo(() => {
    if (showEmptyColumns || draggedItemId || !jobs.length) return columns;
    return columns.filter(status => statusCounts[status] > 0);
  }, [columns, showEmptyColumns, draggedItemId, statusCounts, jobs.length]);

  // Re-measure scroll affordance whenever the board layout changes
  useEffect(() => {
    if (viewMode !== 'board') return;
    updateScrollFades();
    const observer = new ResizeObserver(updateScrollFades);
    if (scrollContainerRef.current) observer.observe(scrollContainerRef.current);
    return () => observer.disconnect();
  }, [updateScrollFades, visibleJobs, visibleColumns, viewMode]);

  useEffect(() => {
    const main = getScrollOwner();
    window.addEventListener('scroll', updateBackToTop, { passive: true });
    main?.addEventListener('scroll', updateBackToTop, { passive: true });
    window.addEventListener('resize', updateBackToTop);
    updateBackToTop();

    return () => {
      window.removeEventListener('scroll', updateBackToTop);
      main?.removeEventListener('scroll', updateBackToTop);
      window.removeEventListener('resize', updateBackToTop);
    };
  }, [getScrollOwner, updateBackToTop, visibleJobs.length]);

  useEffect(() => {
    if (didInitMobileOpen.current) return;
    if (hasRestoredMobileOpen.current) return;
    if (visibleJobs.length === 0) return;
    const firstWithJobs = columns.find((status) => statusCounts[status] > 0) || columns[0];
    if (!firstWithJobs) return;
    didInitMobileOpen.current = true;
    setMobileOpenStatuses([firstWithJobs]);
  }, [columns, statusCounts, visibleJobs.length]);

  const noMatches = !blocked && jobs.length > 0 && visibleJobs.length === 0;
  function exportCSV(all: boolean) {
    const rows = all ? [...jobs].sort(compareJobs) : visibleJobs;
    const filename = `career_track_jobs_${new Date().toISOString().split('T')[0]}.csv`;
    downloadFile(generateJobsCSV(rows, language), filename, 'text/csv;charset=utf-8;');
  }

  function handleExportCSV() {
    if (hasActiveFilters || roundsUnavailable || loading) setShowExport(true);
    else exportCSV(true);
  }

  const resetFilters = () => {
    resultsRef.current?.focus();
    changeSelection(emptySelection);
    setEditor(null);
  };

  const openEditor = useCallback((field: FilterEditor | null) => {
    setEditor(field);
    setShowSort(false);
    setShowMobileActions(false);
    setShowMobileSort(false);
  }, []);
  const toggleFilters = () => openEditor(showFilters ? null : 'menu');

  const toggleMobileActions = () => {
    const nextOpen = !showMobileActions;
    setShowMobileActions(nextOpen);
    if (nextOpen) {
      setEditor(null);
      setShowMobileSort(false);
    }
  };

  const openMobileSort = () => {
    setShowMobileActions(false);
    setShowMobileSort(true);
  };

  const scrollToTop = useCallback(() => {
    const main = getScrollOwner();
    if (main instanceof HTMLElement && main.scrollTop > 0) {
      main.scrollTo({ top: 0, behavior: boardScrollBehavior() });
      return;
    }
    window.scrollTo({ top: 0, behavior: boardScrollBehavior() });
  }, [getScrollOwner]);

  const sortGroups = [
    {
      label: t.board.labels.dateAdded,
      options: [
        { value: 'dateAdded_desc', label: t.board.filters.sortOptions.dateAddedDesc },
        { value: 'dateAdded_asc', label: t.board.filters.sortOptions.dateAddedAsc }
      ]
    },
    {
      label: t.board.labels.lastUpdated,
      options: [
        { value: 'lastUpdated_desc', label: t.board.filters.sortOptions.lastUpdatedDesc },
        { value: 'lastUpdated_asc', label: t.board.filters.sortOptions.lastUpdatedAsc }
      ]
    },
    {
      label: t.board.filters.sortGroupCompany,
      options: [
        { value: 'company_asc', label: t.board.filters.sortOptions.companyAsc },
        { value: 'company_desc', label: t.board.filters.sortOptions.companyDesc }
      ]
    },
    {
      label: t.board.filters.sortGroupPosition,
      options: [
        { value: 'position_asc', label: t.board.filters.sortOptions.positionAsc },
        { value: 'position_desc', label: t.board.filters.sortOptions.positionDesc }
      ]
    }
  ];

  const searchField = <BoardSearch shortcutsEnabled={shortcutsEnabled} context={clock.context} language={language} jobs={jobs} unavailable={unavailable}
    value={selection} onChange={changeSelection} />;

  return (
    <div ref={boardRef} className="gap-3 min-h-full sm:min-h-0 sm:h-full flex flex-col relative">

      {/* Ghost Element for both Mouse (via state if needed, but using browser default for now) and Touch Drag */}
      {isTouchDragging && touchPos && draggedItemId && (
        <div
          data-testid="job-card-drag-preview"
          style={{
            position: 'fixed',
            left: touchPos.x,
            top: touchPos.y,
            width: '280px',
            pointerEvents: 'none',
            zIndex: 9999,
            transform: 'translate(-50%, -50%)'
          }}
        >
          {(() => {
            const job = jobs.find(j => j.id === draggedItemId);
            const resolved = job ? resolveCompanyForJob?.(job) : undefined;
            return job ? (
              <JobCard
                job={job}
                language={language}
                companyIdentity={resolved?.company ?? null}
                companyStale={resolved?.isStale ?? false}
                companyDiscoveryEligible={resolved?.discoveryEligible ?? false}
                logoUrl={resolved?.company ? logoUrlsByCompanyId[resolved.company.id] ?? null : null}
                currentTime={currentTime}
                isGhost={true}
                onEdit={openEditModal}
                onDelete={handleDeleteRequest}
                onDragStart={handleDragStart}
                onDragEnd={handleDragEnd}
                onTouchStart={handleTouchStart}
              />
            ) : null;
          })()}
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {jobToDelete && (
        <DeleteConfirmModal
          language={language}
          jobName={{ company: jobToDelete.company, position: jobToDelete.position }}
          hasRounds={(jobToDelete.interviewRounds?.length ?? 0) > 0}
          roundsCount={jobToDelete.interviewRounds?.length ?? 0}
          onConfirm={confirmDelete}
          onCancel={() => setJobToDelete(null)}
        />
      )}

      {showExport && <BoardExportDialog language={language}
        total={loading || loadFailed ? '–' : jobs.length}
        matches={hasActiveFilters ? unavailable ? '–' : visibleJobs.length : undefined}
        loading={!!loading} history={clock}
        error={loadFailed ? t.board.errorLoad : roundsFailed ? t.board.csvRoundsError : undefined}
        onRetry={() => onRefetchJobs?.('retry')}
        onExport={exportCSV} onClose={() => setShowExport(false)} />}

      {/* Move to... status sheet */}
      {moveToJob && (
        <div
          className={isMobile ? 'fixed inset-0 z-50 bg-black/30 dark:bg-black/50 backdrop-blur-sm flex items-end' : 'contents'}
          onClick={() => setMoveToJob(null)}
        >
          <div
            ref={moveSheetRef}
            role="dialog"
            aria-modal={isMobile}
            aria-labelledby="move-to-title"
            className="w-full sm:fixed sm:z-50 sm:w-64 max-h-[calc(100dvh-1rem)] overflow-y-auto bg-white dark:bg-slate-800 rounded-t-xl sm:rounded-xl shadow-xl p-4 sm:p-2 sm:border border-gray-200 dark:border-slate-700"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 id="move-to-title" className="break-words min-w-0 text-sm font-semibold text-gray-700 dark:text-gray-200">
                {t.board.moveTo} <span className="font-normal text-gray-400">{moveToJob.company}</span>
              </h3>
              <button
                type="button"
                onClick={() => setMoveToJob(null)}
                aria-label={t.board.close}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 gap-2">
              {columns.map(status => {
                const isCurrent = moveToJob.status === status;
                return (
                  <button
                    key={status}
                    type="button"
                    disabled={isCurrent}
                    onClick={() => {
                      const job = moveToJob;
                      setMoveToJob(null);
                      recordMove(job.id, status);
                    }}
                    className={`w-full min-h-[44px] sm:min-h-8 flex items-center justify-between px-3 py-2 sm:py-1 rounded-lg border text-sm font-medium transition-colors ${isCurrent
                      ? 'bg-gray-50 dark:bg-slate-700/50 text-gray-500 dark:text-slate-400 border-gray-200 dark:border-slate-600 cursor-default'
                      : `${APPLICATION_STATUS_THEME[status].pill} hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary`
                      }`}
                  >
                    <span>{t.board.status[status]}</span>
                    {isCurrent && <Check className="w-4 h-4" />}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {showMobileActions && (
        <div
          className="fixed inset-0 z-50 bg-black/30 dark:bg-black/50 backdrop-blur-sm sm:hidden"
          onClick={() => setShowMobileActions(false)}
        >
          <div
            ref={mobileActionsRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-actions-title"
            className="absolute inset-x-0 bottom-0 bg-white dark:bg-slate-800 rounded-t-xl border-t border-gray-200 dark:border-slate-700 p-4 shadow-xl"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 id="mobile-actions-title" className="text-sm font-semibold text-gray-700 dark:text-gray-200">
                {t.board.filters.moreActionsTitle}
              </h3>
              <button
                type="button"
                onClick={() => setShowMobileActions(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                aria-label={t.board.close}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid gap-2">
              <button
                type="button"
                onClick={openMobileSort}
                className="w-full min-h-[52px] flex items-center gap-3 px-3 rounded-lg border border-gray-200 dark:border-slate-700 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <ArrowUpDown className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                <span>{t.board.filters.sortBy}</span>
              </button>
              {showBackToTop && (
                <button
                  type="button"
                  onClick={() => {
                    setShowMobileActions(false);
                    openAddModal();
                  }}
                  className="w-full min-h-[52px] flex items-center gap-3 px-3 rounded-lg bg-primary text-white text-sm font-medium hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                >
                  <Plus className="w-4 h-4" />
                  <span>{t.board.addJob}</span>
                </button>
              )}
              {/* Add stays in the overflow only while the FAB is out of the way. */}
              <button
                type="button"
                onClick={() => {
                  setShowMobileActions(false);
                  handleExportCSV();
                }}
                className="w-full min-h-[52px] flex items-center gap-3 px-3 rounded-lg border border-gray-200 dark:border-slate-700 text-sm font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <Download className="w-4 h-4 text-gray-500 dark:text-gray-400" />
                <span>{t.board.exportCSV}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {showMobileSort && (
        <div
          className="fixed inset-0 z-50 bg-black/30 dark:bg-black/50 backdrop-blur-sm sm:hidden"
          onClick={() => setShowMobileSort(false)}
        >
          <div
            ref={mobileSortSheetRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="mobile-sort-title"
            className="absolute inset-x-0 bottom-0 bg-white dark:bg-slate-800 rounded-t-xl border-t border-gray-200 dark:border-slate-700 p-4 max-h-[85vh] overflow-y-auto shadow-xl"
            style={{ paddingBottom: 'max(1rem, env(safe-area-inset-bottom))' }}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-3">
              <h3 id="mobile-sort-title" className="text-sm font-semibold text-gray-700 dark:text-gray-200">
                {t.board.filters.sortBy}
              </h3>
              <button
                type="button"
                onClick={() => setShowMobileSort(false)}
                className="min-w-[44px] min-h-[44px] flex items-center justify-center text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                aria-label={t.board.close}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid gap-3">
              {sortGroups.map((group) => (
                <div key={group.label}>
                  <div className="px-1 pb-1 text-xs font-semibold text-gray-500 dark:text-slate-400">
                    {group.label}
                  </div>
                  <div className="grid gap-1">
                    {group.options.map((opt) => {
                      const isSelected = `${sortField}_${sortDirection}` === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() => {
                            const [field, dir] = opt.value.split('_') as [typeof sortField, typeof sortDirection];
                            setSortField(field);
                            setSortDirection(dir);
                            setShowMobileSort(false);
                          }}
                          className={`w-full min-h-[44px] text-left px-3 text-sm transition-colors flex items-center justify-between rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${isSelected
                            ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400 font-medium'
                            : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700/50'
                            }`}
                        >
                          {opt.label}
                          {isSelected && <Check className="w-4 h-4" />}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Toast (status moves, undo, errors) */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          onFocus={() => setToastFocused(true)}
          onBlur={() => setToastFocused(false)}
          className="fixed left-1/2 -translate-x-1/2 bottom-24 sm:bottom-6 z-[60] flex items-center gap-3 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-xl shadow-xl px-4 py-3 max-w-[calc(100vw-2rem)] sm:max-w-md"
        >
          <span className="text-sm text-gray-700 dark:text-gray-200 truncate">{toast.text}</span>
          {toast.kind === 'info' && toast.undo && (
            <button
              onClick={() => recordMove(toast.undo.jobId, toast.undo.from, true)}
              className="text-sm font-medium text-primary dark:text-blue-400 hover:underline shrink-0"
            >
              {t.board.undo}
            </button>
          )}
          <button
            onClick={() => {
              resultsRef.current?.focus();
              setToast(null);
            }}
            aria-label={t.board.close}
            className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-200 shrink-0 p-1"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Add/Edit/View Job Modal */}
      {showModal && (
        <JobModal
          key={modalKey} // Stable across partial saves; changes when opening a different job
          initialData={formData}
          language={language}
          mode={modalMode}
          onSave={handleSaveJob}
          onCancel={() => {
            setShowModal(false);
            setViewJobId(null);
            setResumeCalendarImport(false);
            onRefetchJobs?.();
          }}
          onEdit={modalMode === 'view' ? switchToEditMode : undefined}
          onDataChanged={onRefetchJobs}
          initialShowInterviews={resumeCalendarImport}
          initialOpenCalendarImport={resumeCalendarImport}
          companies={companies}
          companyUsageCounts={companyUsageCounts}
          companyLogoStatesByCompanyId={companyLogoStatesByCompanyId}
          logoPreferenceStatus={logoPreferenceStatus}
          onRefreshCompanyLogo={onRefreshCompanyLogo}
          onSearchCompanyLogos={onSearchCompanyLogos}
          allowLogoModeChanges={Boolean(onSaveCompanyLogoMode)}
          allowLogoUpload={Boolean(onUploadCompanyLogo)}
          resolvedCompany={
            formData.id
              ? resolveCompanyForJob?.(
                  jobs.find((candidate) => candidate.id === formData.id) ?? (formData as JobApplication)
                ) ?? null
              : null
          }
        />
      )}

      <div className="flex flex-col sm:flex-row sm:flex-wrap justify-between items-start sm:items-center gap-4 sm:gap-3 shrink-0">
        <div className="min-w-0 max-w-full shrink-0">
          <h1 className="text-2xl font-bold text-gray-800 dark:text-white">{t.board.title}</h1>
          <p className="text-gray-600 dark:text-gray-400 text-sm">{t.board.subtitle}</p>
        </div>

        <div className="hidden sm:flex sm:flex-wrap sm:justify-end gap-2 w-full sm:w-auto sm:flex-1 sm:basis-[36rem] min-w-0">
          {!isMobile && searchField}
          <button
            type="button"
            aria-keyshortcuts={!isMobile && shortcutsEnabled ? 'F' : undefined}
            onClick={toggleFilters}
            className={`min-h-[44px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg transition-colors text-sm font-medium shadow-sm border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 sm:min-h-0 sm:w-auto sm:justify-start sm:py-2 ${showFilters || hasActiveFilters
              ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400 border-primary/30 dark:border-primary/30'
              : 'bg-white dark:bg-slate-700 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-gray-600'
              }`}
            title={t.board.filters.status}
            aria-expanded={showFilters}
            aria-controls={showFilters ? 'desktop-filters-panel' : undefined}
          >
            <Filter className="w-4 h-4" />
            <span>{t.board.filters.status}</span>
            {activeFilterCount > 0 && (
              <span className="bg-primary dark:bg-primary text-white text-xs rounded-full min-w-[18px] h-[18px] flex items-center justify-center px-1">
                {activeFilterCount}
              </span>
            )}
            {showFilters ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          <div className="relative" ref={sortRef} onBlur={event => {
            if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setShowSort(false);
          }}>
            <button
              aria-expanded={showSort}
              type="button"
              onClick={() => {
                setShowSort(!showSort);
                if (!showSort) setEditor(null);
              }}
              className={`min-h-[44px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg transition-colors text-sm font-medium shadow-sm border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 sm:min-h-0 sm:w-auto sm:justify-start sm:py-2 ${showSort
                ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400 border-primary/30 dark:border-primary/30'
                : 'bg-white dark:bg-slate-700 text-gray-700 dark:text-gray-200 border-gray-200 dark:border-slate-600 hover:bg-gray-50 dark:hover:bg-gray-600'
                }`}
              title={t.board.filters.sortBy}
            >
              <ArrowUpDown className="w-4 h-4" />
              <span>{t.board.filters.sortBy}</span>
              {showSort ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>

            {showSort && (
              <div className="absolute right-0 mt-2 w-[calc(100vw-2rem)] max-w-64 bg-white dark:bg-slate-800 rounded-xl shadow-xl border border-gray-100 dark:border-slate-700 z-50 py-2">
                {sortGroups.map((group) => (
                  <div key={group.label}>
                    <div className="px-4 pt-2 pb-1 text-xs font-semibold text-gray-500 dark:text-slate-400">
                      {group.label}
                    </div>
                    {group.options.map((opt) => (
                      <button
                        key={opt.value}
                        aria-pressed={`${sortField}_${sortDirection}` === opt.value}
                        type="button"
                        onClick={() => {
                          const [field, dir] = opt.value.split('_') as [typeof sortField, typeof sortDirection];
                          setSortField(field);
                          setSortDirection(dir);
                          setShowSort(false);
                          sortRef.current?.querySelector('button')?.focus();
                        }}
                        className={`w-full text-left px-4 py-1.5 text-sm transition-colors flex items-center justify-between ${`${sortField}_${sortDirection}` === opt.value
                          ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400 font-medium'
                          : 'text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700/50'
                          }`}
                      >
                        {opt.label}
                        {`${sortField}_${sortDirection}` === opt.value && (
                          <div className="w-1.5 h-1.5 rounded-full bg-primary dark:bg-blue-400" />
                        )}
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={handleExportCSV}
            className="col-span-2 sm:col-span-1 min-h-[44px] w-full sm:w-auto flex items-center justify-center gap-2 bg-white dark:bg-slate-700 border border-gray-200 dark:border-slate-600 text-gray-700 dark:text-gray-200 px-3 py-2.5 sm:py-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-600 transition-colors text-sm font-medium shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            title={t.board.exportCSV}
            aria-label={t.board.exportCSV}
          >
            <Download className="w-4 h-4" />
            <span className="sm:hidden">{t.board.exportCSV}</span>
            <span className="hidden 2xl:inline">{t.board.exportCSV}</span>
          </button>
          <button
            type="button"
            onClick={openAddModal}
            className="hidden sm:flex items-center gap-2 bg-primary text-white px-4 py-2 rounded-lg hover:bg-blue-700 transition-colors text-sm font-medium shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-slate-900"
          >
            <Plus className="w-4 h-4" />
            {t.board.addJob}
          </button>
        </div>
      </div>

      <MobileStageDock
        shortcutsEnabled={isMobile && shortcutsEnabled}
        searchField={isMobile && searchField}
        showFilters={showFilters}
        hasActiveFilters={hasActiveFilters}
        activeFilterCount={activeFilterCount}
        showMobileActions={showMobileActions}
        showBackToTop={showBackToTop}
        t={t}
        toggleFilters={toggleFilters}
        toggleMobileActions={toggleMobileActions}
        scrollToTop={scrollToTop}
        clearFilters={resetFilters}
      />

      <BoardFilters shortcutsEnabled={shortcutsEnabled} onShortcutsChange={changeShortcuts}
        clock={clock} roundsUnavailable={roundsUnavailable} retryRounds={() => onRefetchJobs?.('retry')}
        evidence={evidence} language={language} jobs={jobs} unavailable={Boolean(loading || loadFailed)}
        mobile={isMobile} value={selection} onChange={changeSelection} editor={editor} open={openEditor} />

      {!loading && !editor && <HistoryNotice clock={clock} evidence={evidence} language={language} />}
      {!loading && (roundsFailed || (loadFailed && jobs.length > 0)) && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-amber-800 dark:text-amber-300">
          {roundsFailed ? t.board.roundsUnavailable : t.board.errorLoad}
          {onRefetchJobs && (
            <button type="button" className="rounded-lg px-3 py-2 underline focus:ring-2 focus:ring-primary/50"
              onClick={() => { void onRefetchJobs('retry'); }}>
              {t.board.retry}
            </button>
          )}
        </div>
      )}

      {/* Results count & view switch */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-gray-600 dark:text-gray-400 shrink-0">
        <span ref={resultsRef} tabIndex={-1} role="status" aria-live="polite" aria-atomic="true">
          {t.board.filters.showing} <span className="font-semibold text-gray-700 dark:text-gray-200">{unavailable ? '–' : visibleJobs.length}</span> {t.board.filters.of} <span className="font-semibold text-gray-700 dark:text-gray-200">{unavailable ? '–' : jobs.length}</span> {t.board.filters.applications}
        </span>
        <div className="flex flex-wrap items-center gap-3">
          {viewMode === 'board' && hasEmptyColumns && visibleJobs.length > 0 && !blocked && (
            <button
              type="button"
              onClick={() => setShowEmptyColumns(!showEmptyColumns)}
              className="min-h-11 sm:min-h-0 text-xs text-gray-500 dark:text-gray-400 hover:text-primary dark:hover:text-blue-400 hover:underline rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              {showEmptyColumns ? t.board.filters.hideEmptyColumns : t.board.filters.showEmptyColumns}
            </button>
          )}
          {hasActiveFilters && (
            <button
              type="button"
              onClick={resetFilters}
              className="min-h-11 sm:min-h-0 text-primary dark:text-blue-400 hover:underline text-xs rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              {t.board.filters.clearAll}
            </button>
          )}
          <div
            role="group"
            aria-label={t.board.viewSwitch.label}
            data-testid="board-view-toggle"
            className="inline-flex items-center rounded-lg bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 p-0.5 shadow-sm"
          >
            <button
              type="button"
              data-testid="view-toggle-board"
              aria-pressed={viewMode === 'board'}
              onClick={() => handleSelectViewMode('board')}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-7 px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                viewMode === 'board'
                  ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400'
                  : 'text-gray-600 dark:text-slate-400 hover:text-gray-800 dark:hover:text-slate-200'
              }`}
            >
              <Columns3 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t.board.viewSwitch.board}</span>
            </button>
            <button
              type="button"
              data-testid="view-toggle-table"
              aria-pressed={viewMode === 'table'}
              onClick={() => handleSelectViewMode('table')}
              className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] sm:min-h-7 px-3 sm:px-2.5 py-1.5 sm:py-1 rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 ${
                viewMode === 'table'
                  ? 'bg-primary/10 dark:bg-primary/20 text-primary dark:text-blue-400'
                  : 'text-gray-600 dark:text-slate-400 hover:text-gray-800 dark:hover:text-slate-200'
              }`}
            >
              {isMobile ? (
                <>
                  <List className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.board.viewSwitch.list}</span>
                </>
              ) : (
                <>
                  <Table2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.board.viewSwitch.table}</span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Recoverable failed company association banner */}
      {(() => {
        const pendingEntries = Object.values(pendingAssociationRetries) as PendingAssociationRetry[];
        if (pendingEntries.length === 0) return null;
        const anyRetrying = pendingEntries.some((entry) => entry.retrying);
        const message =
          pendingEntries.length === 1
            ? t.board.companyAssociationFailed.replace('{company}', pendingEntries[0].expectedCompanyName)
            : t.board.companyAssociationFailedMultiple.replace('{count}', String(pendingEntries.length));
        return (
          <div
            role="alert"
            data-testid="company-association-retry-banner"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/40 px-4 py-3 text-sm text-amber-950 dark:text-amber-100 shrink-0"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{message}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                data-testid="company-association-retry-button"
                disabled={anyRetrying}
                onClick={handleRetryPendingAssociations}
                className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-8 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-slate-950 text-xs font-semibold transition-colors disabled:opacity-60 disabled:cursor-wait focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${anyRetrying ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{anyRetrying ? t.board.retryingCompanyAssociation : t.board.retryCompanyAssociation}</span>
              </button>
              <button
                type="button"
                disabled={anyRetrying}
                onClick={() => setPendingAssociationRetries({})}
                aria-label={t.board.dismissNotice}
                className="min-w-[44px] min-h-[44px] sm:min-w-8 sm:min-h-8 inline-flex items-center justify-center rounded-lg text-amber-700 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50 transition-colors disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500/60"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>
        );
      })()}

      {/* Mobile stage navigation is provided by the accordion headers below. */}

      {/* Empty state when filters return no results */}
      {!loading && noMatches && (
        <div className="flex-1 flex flex-col items-center justify-center py-16 px-4">
          <div className="bg-gray-50 dark:bg-slate-800/50 rounded-2xl p-8 text-center max-w-md">
            <SearchX className="w-16 h-16 text-gray-300 dark:text-gray-600 mx-auto mb-4" />
            <h2 className="text-lg font-semibold text-gray-700 dark:text-gray-300 mb-2">
              {t.board.filters.noResults}
            </h2>
            <p className="text-sm text-gray-500 dark:text-gray-400 mb-4">
              {t.board.filters.noResultsMessage}
            </p>
            <button
              type="button"
              onClick={resetFilters}
              className="inline-flex items-center gap-2 px-4 py-2 bg-primary dark:bg-primary text-white rounded-lg hover:bg-blue-700 dark:hover:bg-primary transition-colors text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
            >
              <X className="w-4 h-4" />
              {t.board.filters.reset}
            </button>
          </div>
        </div>
      )}

      {/* Unified board (horizontal columns on desktop, stacked accordion on mobile) or Table/List view */}
      {loading && jobs.length === 0 ? (
        <div className="flex-1 flex flex-col items-center justify-center gap-4" data-testid="job-board-loading">
          <div className="w-10 h-10 border-4 border-primary/30 dark:border-primary/20 border-t-primary rounded-full animate-spin"></div>
          <p className="text-sm text-gray-500 dark:text-gray-400">{t.board.loading}</p>
        </div>
      ) : loadFailed && jobs.length === 0 ? (
        <div
          role="alert"
          data-testid="job-board-error"
          className="flex-1 flex flex-col items-center justify-center py-12 px-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-900 p-6 text-center shadow-sm">
            <AlertCircle className="w-10 h-10 text-red-500 dark:text-red-400 mx-auto mb-3" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-800 dark:text-slate-100 mb-4">
              {t.board.errorLoad}
            </p>
            {onRefetchJobs && (
              <button
                type="button"
                onClick={() => { void onRefetchJobs('retry'); }}
                className="inline-flex items-center justify-center min-h-[44px] sm:min-h-0 px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium shadow-sm hover:bg-blue-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                {t.board.retry}
              </button>
            )}
          </div>
        </div>
      ) : blocked ? null : viewMode === 'table' ? (
        !noMatches && (
          <JobTableView
            jobs={visibleJobs}
            totalJobsCount={jobs.length}
            language={language}
            currentTime={currentTime}
            isMobile={isMobile}
            page={tablePage}
            onPageChange={setTablePage}
            sortField={sortField}
            sortDirection={sortDirection}
            onToggleSort={handleToggleTableSort}
            onView={openViewModal}
            onMoveTo={(target, trigger) => {
              moveTrigger.current = trigger;
              setMoveToJob(moveToJob?.id === target.id ? null : target);
            }}
            onAddJob={openAddModal}
            activeMoveJobId={moveToJob?.id ?? null}
          />
        )
      ) : (
      <>
      {!jobs.length && <p data-testid="job-board-empty" className="text-center text-gray-600 dark:text-gray-300">{t.board.table.emptyTitle}</p>}
      <div
        className={`relative flex-1 min-h-0 sm:min-h-64 flex flex-col ${noMatches ? 'hidden' : ''}`}
      >
        <div
          data-testid="job-board"
          className="flex-1 min-h-0 sm:overflow-x-auto sm:overflow-y-hidden pb-32 sm:px-2 sm:pb-4"
          ref={scrollContainerRef}
          onScroll={updateScrollFades}
          onDragOver={handleContainerDragOver} // Track drag over globally in container
        >
          <div className="flex flex-col sm:flex-row gap-4 min-w-full pb-32 sm:h-full sm:pb-2">
          {visibleColumns.map(status => {
            const isOpen = mobileOpenStatuses.includes(status);
            const visibleCount = Math.min(visibleCounts[status] ?? pageSize, jobsByStatus[status].length);
            const jobsToRender = jobsByStatus[status].slice(0, visibleCount);
            const remainingCount = jobsByStatus[status].length - visibleCount;
            return (
              <section
                key={status}
                data-column-id={status}
                onDragOver={(e) => handleDragOver(e, status)}
                onDrop={(e) => handleDrop(e, status)}
                onDragLeave={handleDragLeave}
                className={`flex-1 flex flex-col min-w-0 sm:min-w-[220px] md:min-w-[240px] 2xl:min-w-[250px] transition-all duration-200 ${dragOverColumn === status
                  ? 'bg-primary/5 dark:bg-primary/10 rounded-xl border-2 border-dashed border-primary/40 sm:scale-[1.01]'
                  : ''}`}
              >
                {/* Mobile accordion header */}
                <button
                  type="button"
                  onClick={() => toggleMobileStatus(status)}
                  className="column-accordion-button sm:hidden w-full min-h-[52px] flex items-center justify-between px-3.5 py-3 text-sm font-semibold rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:border-primary/40 dark:hover:border-primary/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  aria-expanded={isOpen}
                  aria-controls={`column-${status}`}
                >
                  <span className="text-slate-700 dark:text-slate-200">{t.board.status[status]}</span>
                  <span className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-full text-xs font-semibold ${APPLICATION_STATUS_THEME[status].countBadge}`}>
                      {statusCounts[status]}
                    </span>
                    {isOpen ? <ChevronUp className="w-4 h-4 text-gray-400" /> : <ChevronDown className="w-4 h-4 text-gray-400" />}
                  </span>
                </button>

                {/* Desktop column header */}
                <div className="hidden sm:flex items-center justify-between mb-4 sticky top-0 bg-background-light/80 dark:bg-background-dark/90 backdrop-blur-sm py-2 px-2 z-10">
                  <h2 className="font-bold text-lg flex items-center gap-2 text-slate-900 dark:text-slate-100">
                    {t.board.status[status]}
                    <span className={`text-xs font-semibold px-2.5 py-0.5 rounded-full ${APPLICATION_STATUS_THEME[status].countBadge}`}>
                      {statusCounts[status]}
                    </span>
                  </h2>
                </div>

                <div id={`column-${status}`} className={`p-1 pt-2 space-y-3 sm:p-2 sm:space-y-4 sm:flex-1 sm:overflow-y-auto sm:pr-2 ${isOpen ? 'block' : 'hidden'} sm:block min-w-0 w-full`}>
                  {jobsByStatus[status].length === 0 && !dragOverColumn ? (
                    <div className="flex-1 flex flex-col items-center justify-center border-2 border-dashed border-slate-300 dark:border-slate-800 rounded-2xl p-6 sm:p-8">
                      <div className="w-16 h-16 bg-slate-200 dark:bg-slate-900 rounded-full flex items-center justify-center mb-4 dark:border dark:border-slate-800">
                        <Inbox className="w-8 h-8 text-slate-400 dark:text-slate-600" />
                      </div>
                      <p className="text-sm font-medium text-slate-600 dark:text-slate-400 text-center">{t.board.emptyColumns[status]}</p>
                    </div>
                  ) : (
                    <>
                      {jobsToRender.map(job => {
                        const resolved = resolveCompanyForJob?.(job);
                        return (
                        <JobCard
                          key={job.id}
                          job={job}
                          language={language}
                          companyIdentity={resolved?.company ?? null}
                          companyStale={resolved?.isStale ?? false}
                          companyDiscoveryEligible={resolved?.discoveryEligible ?? false}
                          logoUrl={resolved?.company ? logoUrlsByCompanyId[resolved.company.id] ?? null : null}
                          isContainerVisible={!isMobile || isOpen}
                          currentTime={currentTime}
                          draggedItemId={draggedItemId}
                          onView={openViewModal}
                          onEdit={openEditModal}
                          onDelete={handleDeleteRequest}
                          onNextStatus={getNextStatus(job.status) ? handleNextStatus : undefined}
                          nextStatusLabel={(() => {
                            const next = getNextStatus(job.status);
                            return next ? t.board.status[next] : undefined;
                          })()}
                          onMoveTo={(target, trigger) => {
                            moveTrigger.current = trigger;
                            setMoveToJob(moveToJob === target ? null : target);
                          }}
                          onDragStart={handleDragStart}
                          onDragEnd={handleDragEnd}
                          onTouchStart={handleTouchStart}
                          onTouchMove={handleTouchMove}
                          onTouchEnd={handleTouchEnd}
                          onTouchCancel={cancelTouchDrag}
                        />
                        );
                      })}
                      {jobsByStatus[status].length > pageSize && (
                        <div className="space-y-2 pt-1">
                          <p className="text-xs text-gray-500 dark:text-gray-400">
                            {t.board.filters.showingCount
                              .replace('{shown}', String(visibleCount))
                              .replace('{total}', String(jobsByStatus[status].length))}
                          </p>
                          <div className="flex gap-2">
                            {remainingCount > 0 && (
                              <button
                                type="button"
                                onClick={() => showNextJobs(status, jobsByStatus[status].length)}
                                className="flex-1 min-h-[44px] px-3 text-xs font-semibold text-primary dark:text-blue-400 border border-primary/30 dark:border-primary/30 rounded-lg bg-primary/5 dark:bg-primary/10 hover:bg-primary/10 dark:hover:bg-primary/20 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                              >
                                {t.board.filters.showNext.replace('{count}', String(Math.min(pageSize, remainingCount)))}
                              </button>
                            )}
                            {visibleCount > pageSize && (
                              <button
                                type="button"
                                onClick={() => showLessJobs(status)}
                                className="flex-1 min-h-[44px] px-3 text-xs font-semibold text-gray-600 dark:text-gray-300 border border-gray-200 dark:border-slate-700 rounded-lg bg-white dark:bg-slate-800 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                              >
                                {t.board.filters.showLess}
                              </button>
                            )}
                          </div>
                        </div>
                      )}
                      {/* Visual Placeholder for drop zone */}
          {dragOverColumn === status && (
            <div className="h-20 sm:h-24 rounded-lg border-2 border-dashed border-primary/30 dark:border-primary/30 bg-primary/5 dark:bg-primary/20 flex items-center justify-center text-primary dark:text-blue-400 text-xs font-medium animate-pulse">
              {t.board.dropHere}
            </div>
          )}
                    </>
                  )}
                </div>
              </section>
            );
          })}
          </div>
        </div>

        {/* Edge fades signal horizontal scrollability — pinned outside the scroll
            container so they stay at the board's viewport edges while scrolling */}
        <div
          data-testid="job-board-fade-left"
          className={`hidden sm:block absolute left-0 top-0 bottom-0 w-14 z-10 pointer-events-none bg-gradient-to-r from-slate-300 dark:from-slate-950 to-transparent transition-opacity duration-200 ${showLeftFade ? 'opacity-100' : 'opacity-0'}`}
          aria-hidden="true"
        />
        <div
          data-testid="job-board-fade-right"
          className={`hidden sm:block absolute right-0 top-0 bottom-0 w-14 z-10 pointer-events-none bg-gradient-to-r from-transparent to-slate-300 dark:to-slate-950 transition-opacity duration-200 ${showRightFade ? 'opacity-100' : 'opacity-0'}`}
          aria-hidden="true"
        />
      </div>
      </>
      )}
      {/* Floating Action Button */}
      <button
        type="button"
        onClick={openAddModal}
        className="glass-fab fixed right-4 w-14 h-14 text-white flex items-center justify-center rounded-full shadow-2xl hover:scale-105 active:scale-95 transition-transform z-20 group sm:hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background-light dark:focus-visible:ring-offset-background-dark"
        style={{ bottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}
        aria-label={t.board.addJob}
        title={t.board.addJob}
      >
        <div className="w-8 h-8 bg-white/20 p-1 rounded-full group-hover:bg-white/30 transition-colors flex items-center justify-center">
          <Plus className="w-6 h-6" />
        </div>
      </button>
    </div>
  );
};
