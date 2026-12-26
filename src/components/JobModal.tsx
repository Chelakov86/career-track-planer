import { isCompanyLogoFresh } from '../lib/companyLogoResolution';
import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import {
    X,
    ExternalLink,
    ChevronDown,
    ChevronRight,
    Calendar,
    AlertTriangle,
    Globe,
    Split,
    CheckCircle2,
    Search,
    Info,
    Upload,
    Clipboard,
    Trash2,
    RefreshCw,
} from 'lucide-react';
import {
    JobApplication,
    ApplicationStatus,
    Language,
    InterviewRound,
    Company,
    CompanyLogoCandidate,
    CompanyLogoPreferenceStatus,
    CompanyLogoResolutionState,
    CompanyLogoSearchResult,
    JobCompanyAssociation,
    ResolvedJobCompany,
    JobCompanyIdentitySubmission,
    AssociateJobCompanyMode,
} from '../types';
import { TRANSLATIONS } from '../constants';
import { APPLICATION_STATUS_THEME, INTERVIEW_ROUND_STATUS_THEME } from '../lib/statusTheme';
import { useInterviewRounds } from '../hooks/useInterviewRounds';
import { useFocusTrap } from '../hooks/useFocusTrap';
import { InterviewRoundItem } from './InterviewRoundItem';
import { useAuth } from '../contexts/AuthContext';
import { GoogleCalendarImportPicker } from './GoogleCalendarImportPicker';
import { CompanyLogo } from './CompanyLogo';
import { JobCompanyLogo } from './JobCompanyLogo';
import { useCompanyArtwork, useCompanyLogoVisibility } from '../contexts/CompanyArtworkContext';
import { formatLocalDate, formatLocalizedDateOnly, formatUpdatedAt } from '../lib/date';
import { normalizeCompanyName } from '../lib/companyMonogram';
import {
    CompanyWebsiteValidationError,
    filterCompanySuggestions,
    findConfirmedCompaniesByDomain,
    isConfirmedDomainProvenance,
    normalizeCompanyWebsite,
    predictAutomaticCompanyMatch,
} from '../lib/companyDomain';
import { buildEditorOutgoingSearchPreview } from '../lib/companySearchQuery';

export interface JobModalSaveResult {
    keepOpen?: boolean;
    errorMessage?: string;
    savedJob?: JobApplication;
    resetStagedRevision?: boolean;
    updatedWebsiteCompany?: Company;
    logoUploadFailed?: boolean;
    completedAssociation?: {
        company: Company;
        association: JobCompanyAssociation;
    };
}

interface StagedWebsiteTarget {
    companyId: string | null;
    revision: number | null;
    wasConflict: boolean;
    associationRevision: number | null;
}

interface StagedLogoUpload {
    file: Blob;
    previewUrl: string;
    companyId: string | null;
    revision: number | null;
    associationRevision: number | null;
}

const MAX_CLIENT_LOGO_BYTES = 2 * 1024 * 1024; // 2 MiB
const ALLOWED_CLIENT_LOGO_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

interface JobModalProps {
    initialData: Partial<JobApplication>;
    language: Language;
    mode?: 'view' | 'edit';
    onSave: (
        data: Partial<JobApplication>,
        companyIdentity?: JobCompanyIdentitySubmission
    ) => void | JobModalSaveResult | Promise<void | JobModalSaveResult>;
    onCancel: () => void;
    onEdit?: () => void;
    onDataChanged?: () => void;
    initialShowInterviews?: boolean;
    initialOpenCalendarImport?: boolean;
    companies?: Company[];
    companyUsageCounts?: Record<string, number>;
    companyLogoStatesByCompanyId?: Record<string, CompanyLogoResolutionState>;
    logoPreferenceStatus?: CompanyLogoPreferenceStatus;
    onRefreshCompanyLogo?: (jobId: string, companyId: string) => Promise<boolean>;
    onSearchCompanyLogos?: (query: string) => Promise<CompanyLogoSearchResult>;
    allowLogoModeChanges?: boolean;
    allowLogoUpload?: boolean;
    resolvedCompany?: ResolvedJobCompany | null;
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
    initialOpenCalendarImport = false,
    companies = [],
    companyUsageCounts = {},
    companyLogoStatesByCompanyId = {},
    logoPreferenceStatus = 'enabled',
    onRefreshCompanyLogo,
    onSearchCompanyLogos,
    allowLogoModeChanges = false,
    allowLogoUpload = false,
    resolvedCompany = null,
}) => {
    const { user } = useAuth();
    const [showInterviews, setShowInterviews] = useState(
        initialShowInterviews || initialData.status === ApplicationStatus.INTERVIEW
    );
    const [showCalendarImport, setShowCalendarImport] = useState(initialOpenCalendarImport);

    const ensureAbsoluteUrl = (url: string) => {
        if (!url) return '';
        if (url.startsWith('http://') || url.startsWith('https://')) return url;
        return `https://${url}`;
    };

    const [saving, setSaving] = useState(false);
    const [baselineJob, setBaselineJob] = useState<Partial<JobApplication>>(initialData);
    const [formData, setFormData] = useState<Partial<JobApplication>>(initialData);

    const artwork = useCompanyArtwork();
    const logoUrlsByCompanyId = artwork?.logoUrlsByCompanyId;
    const currentJobCompany = mode === 'view' && baselineJob.id ? artwork?.getJobCompany(baselineJob.id) : null;
    const displayedCompanyName = currentJobCompany?.job.company ?? formData.company;
    const initialCompany = mode === 'view'
        ? currentJobCompany?.identity.company ?? null
        : resolvedCompany?.company ?? null;
    const initialAssociation = resolvedCompany?.association ?? null;
    const initialCompanyId = initialCompany?.id ?? null;
    const linkedCompanyId = initialCompanyId ?? initialAssociation?.companyId ?? null;
    const initialWebsiteDomain =
        initialCompany && isConfirmedDomainProvenance(initialCompany.domainProvenance)
            ? (initialCompany.websiteDomain ?? '')
            : '';
    const hasNeedsReview = Boolean(
        baselineJob.id &&
        (initialAssociation?.needsReview || initialCompany?.reviewState === 'conflict')
    );

    // Company identity staged state (edit mode)
    const [showCompanyIdentity, setShowCompanyIdentity] = useState(false);
    const [suggestionsOpen, setSuggestionsOpen] = useState(false);
    const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);
    const [selectedCompanyId, setSelectedCompanyId] = useState<string | null>(null);
    const [separateCompany, setSeparateCompany] = useState(false);
    const [confirmCurrentReview, setConfirmCurrentReview] = useState(false);
    const [websiteInput, setWebsiteInput] = useState<string>(initialWebsiteDomain);
    const [websiteProvenance, setWebsiteProvenance] = useState<'user_confirmed' | 'candidate_confirmed'>('user_confirmed');
    const [websiteError, setWebsiteError] = useState<CompanyWebsiteValidationError | null>(null);
    const [identitySaveError, setIdentitySaveError] = useState<string | null>(null);
    const [websiteTouchedByUser, setWebsiteTouchedByUser] = useState(false);
    const [stagedWebsiteTarget, setStagedWebsiteTarget] = useState<StagedWebsiteTarget | null>(null);
    const [logoModeChange, setLogoModeChange] = useState<JobCompanyIdentitySubmission['logoModeChange']>();
    const [stagedUpload, setStagedUpload] = useState<StagedLogoUpload | null>(null);
    const [uploadFeedbackError, setUploadFeedbackError] = useState<string | null>(null);
    const [logoUploadFailed, setLogoUploadFailed] = useState(false);
    const [retryingUpload, setRetryingUpload] = useState(false);
    const [refreshStatus, setRefreshStatus] = useState<'idle' | 'pending' | 'unchanged'>('idle');
    const [searchingLogos, setSearchingLogos] = useState(false);
    const [searchResult, setSearchResult] = useState<CompanyLogoSearchResult | null>(null);
    const searchSeqRef = useRef(0);
    const fileInputRef = useRef<HTMLInputElement>(null);

    // Always revoke local preview object URLs when replaced, discarded, or unmounted.
    useEffect(() => {
        const previewUrl = stagedUpload?.previewUrl;
        if (!previewUrl) return;
        return () => {
            try {
                URL.revokeObjectURL(previewUrl);
            } catch {
                // Ignore revoke errors in restricted environments.
            }
        };
    }, [stagedUpload?.previewUrl]);

    useEffect(() => {
        if (logoPreferenceStatus === 'enabled') return;
        searchSeqRef.current += 1;
        setSearchingLogos(false);
        setSearchResult(null);
    }, [logoPreferenceStatus]);

    const dialogRef = useRef<HTMLDivElement>(null);
    const discardRef = useRef<HTMLDialogElement>(null);
    const companyRef = useRef<HTMLInputElement>(null);
    const websiteRef = useRef<HTMLInputElement>(null);
    const companyFieldWrapperRef = useRef<HTMLDivElement>(null);
    const suggestionsOpenRef = useRef(false);
    suggestionsOpenRef.current = suggestionsOpen;

    useFocusTrap(dialogRef, true, mode === 'edit' ? companyRef : undefined);
    const t = TRANSLATIONS[language];
    const ci = t.modal.companyIdentity;
    const columns = Object.values(ApplicationStatus);
    const currentStatus = formData.status || ApplicationStatus.RESEARCH;
    const formattedUpdatedAt = formatUpdatedAt(formData.updatedAt, formData.lastUpdated || '', language);

    // Keep website input synced with refreshed server metadata when the user hasn't edited it.
    useEffect(() => {
        if (!websiteTouchedByUser && !selectedCompanyId && !separateCompany) {
            const isRenamed =
                Boolean(baselineJob.id) &&
                normalizeCompanyName((formData.company ?? '').trim()) !==
                    normalizeCompanyName(baselineJob.company ?? '');
            setWebsiteInput(isRenamed ? '' : initialWebsiteDomain);
        }
    }, [
        initialWebsiteDomain,
        websiteTouchedByUser,
        selectedCompanyId,
        separateCompany,
        baselineJob.id,
        baselineJob.company,
        formData.company,
    ]);

    // Close suggestions on outside pointer interaction.
    useEffect(() => {
        if (!suggestionsOpen) return;
        const handleOutside = (event: MouseEvent | TouchEvent) => {
            if (
                companyFieldWrapperRef.current &&
                !companyFieldWrapperRef.current.contains(event.target as Node)
            ) {
                setSuggestionsOpen(false);
                setActiveSuggestionIndex(-1);
            }
        };
        document.addEventListener('mousedown', handleOutside);
        document.addEventListener('touchstart', handleOutside, { passive: true });
        return () => {
            document.removeEventListener('mousedown', handleOutside);
            document.removeEventListener('touchstart', handleOutside);
        };
    }, [suggestionsOpen]);

    // Interview rounds hook (only active for existing jobs)
    const { rounds, addRound, updateRound, deleteRound } = useInterviewRounds(
        formData.id || null,
        user?.id || null
    );

    const hasRounds = rounds.length > 0;
    useEffect(() => {
        if (hasRounds || currentStatus === ApplicationStatus.INTERVIEW) setShowInterviews(true);
    }, [hasRounds, currentStatus]);

    const companiesById = useMemo(() => {
        const map: Record<string, Company> = {};
        for (const item of companies) {
            map[item.id] = item;
        }
        return map;
    }, [companies]);

    const suggestions = useMemo(
        () => filterCompanySuggestions(companies, companyUsageCounts, formData.company || ''),
        [companies, companyUsageCounts, formData.company]
    );

    useEffect(() => {
        if (activeSuggestionIndex >= suggestions.length) {
            setActiveSuggestionIndex(suggestions.length > 0 ? suggestions.length - 1 : -1);
        }
    }, [suggestions.length, activeSuggestionIndex]);

    const selectedCompany = selectedCompanyId ? companiesById[selectedCompanyId] ?? null : null;

    const parsedWebsite = useMemo(
        () => normalizeCompanyWebsite(websiteInput),
        [websiteInput]
    );

    const trimmedCompany = (formData.company ?? '').trim();
    const normalizedFormCompany = useMemo(
        () => normalizeCompanyName(trimmedCompany),
        [trimmedCompany]
    );
    const normalizedBaselineCompany = useMemo(
        () => normalizeCompanyName(baselineJob.company ?? ''),
        [baselineJob.company]
    );
    const companyTextChanged = Boolean(baselineJob.id) && normalizedFormCompany !== normalizedBaselineCompany;

    // Determine which Company record this save will effectively target.
    const predictedAutoMatch = useMemo(
        () =>
            predictAutomaticCompanyMatch(
                companies,
                trimmedCompany,
                parsedWebsite.ok ? parsedWebsite.domain : null
            ),
        [companies, trimmedCompany, parsedWebsite]
    );

    const isExistingUnchangedLink = Boolean(
        baselineJob.id &&
        initialCompany &&
        !companyTextChanged &&
        !selectedCompanyId &&
        !separateCompany
    );

    const effectiveTargetCompany: Company | null = separateCompany
        ? null
        : selectedCompany
            ? selectedCompany
            : isExistingUnchangedLink
                ? initialCompany
                : predictedAutoMatch.matchedCompany;

    const websiteBaselineForComparison = separateCompany
        ? ''
        : selectedCompany
            ? (isConfirmedDomainProvenance(selectedCompany.domainProvenance) ? (selectedCompany.websiteDomain ?? '') : '')
            : isExistingUnchangedLink
                ? initialWebsiteDomain
                : (effectiveTargetCompany && isConfirmedDomainProvenance(effectiveTargetCompany.domainProvenance)
                    ? (effectiveTargetCompany.websiteDomain ?? '')
                    : '');

    // Clearing an existing Company's website requires explicitly editing that
    // Company (either an unchanged link on this job or an explicit saved
    // selection). An untouched or blank field on a free-text new/renamed job
    // never erases a predicted Company's saved website.
    const canClearTargetWebsite = Boolean(isExistingUnchangedLink || selectedCompany);

    const websiteChanged = useMemo(() => {
        if (!websiteTouchedByUser) return false;
        const trimmed = websiteInput.trim();
        if (!trimmed && !canClearTargetWebsite) return false;
        if (!parsedWebsite.ok) {
            return trimmed !== websiteBaselineForComparison;
        }
        return (parsedWebsite.domain ?? '') !== websiteBaselineForComparison;
    }, [
        websiteTouchedByUser,
        websiteInput,
        canClearTargetWebsite,
        parsedWebsite,
        websiteBaselineForComparison,
    ]);

    const suppliedMatchingDomainHint = useMemo(() => {
        if (!websiteTouchedByUser || !parsedWebsite.ok || !parsedWebsite.domain) return null;
        return parsedWebsite.domain;
    }, [websiteTouchedByUser, parsedWebsite]);

    const companySelectionChanged = Boolean(
        separateCompany ||
        confirmCurrentReview ||
        (selectedCompanyId !== null && (selectedCompanyId !== linkedCompanyId || hasNeedsReview))
    );

    // Interview Rounds persist independently of the application form.
    const jobFieldsDirty =
        mode === 'edit' &&
        (currentStatus !== (baselineJob.status || ApplicationStatus.RESEARCH) ||
            (['company', 'position', 'location', 'salary', 'link', 'notes'] as const).some(
                (key) => (formData[key] ?? '') !== (baselineJob[key] ?? '')
            ));

    const companyIdentityDirty =
        mode === 'edit' &&
        (companySelectionChanged ||
            Boolean(logoModeChange) ||
            Boolean(stagedUpload) ||
            websiteChanged ||
            Boolean(suppliedMatchingDomainHint && !isExistingUnchangedLink));
    const dirty = jobFieldsDirty || companyIdentityDirty;

    const requestClose = useCallback(() => {
        if (saving) return;
        if (dirty) discardRef.current?.showModal();
        else onCancel();
    }, [dirty, onCancel, saving]);

    useEffect(() => {
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape' && !discardRef.current?.open) {
                if (suggestionsOpenRef.current) {
                    event.preventDefault();
                    setSuggestionsOpen(false);
                    setActiveSuggestionIndex(-1);
                    return;
                }
                event.preventDefault();
                requestClose();
            }
        };
        window.addEventListener('keydown', handleKeyDown);
        return () => window.removeEventListener('keydown', handleKeyDown);
    }, [requestClose]);

    const handleSelectSavedCompany = useCallback((company: Company) => {
        setLogoModeChange(undefined);
        setStagedUpload(null);
        setUploadFeedbackError(null);
        setLogoUploadFailed(false);
        setFormData((prev) => ({ ...prev, company: company.displayName }));
        setSelectedCompanyId(company.id);
        setSeparateCompany(false);
        setConfirmCurrentReview(false);
        setWebsiteInput(
            isConfirmedDomainProvenance(company.domainProvenance) ? (company.websiteDomain ?? '') : ''
        );
        setWebsiteProvenance('user_confirmed');
        setWebsiteTouchedByUser(false);
        searchSeqRef.current += 1;
        setSearchingLogos(false);
        setSearchResult(null);
        setStagedWebsiteTarget({
            companyId: company.id,
            revision: company.revision,
            wasConflict: company.reviewState === 'conflict',
            associationRevision: initialAssociation?.revision ?? null,
        });
        setWebsiteError(null);
        setIdentitySaveError(null);
        setSuggestionsOpen(false);
        setActiveSuggestionIndex(-1);
    }, [initialAssociation?.revision]);

    const handleCompanyInputChange = useCallback(
        (nextValue: string) => {
            setFormData((prev) => ({ ...prev, company: nextValue }));
            setIdentitySaveError(null);
            searchSeqRef.current += 1;
            setSearchingLogos(false);
            setSearchResult(null);

            const nextNormalized = normalizeCompanyName(nextValue);
            if (nextNormalized !== normalizedFormCompany) {
                setLogoModeChange(undefined);
                setStagedUpload(null);
                setUploadFeedbackError(null);
                setLogoUploadFailed(false);
            }

            if (selectedCompanyId) {
                const chosen = companiesById[selectedCompanyId];
                if (!chosen || nextNormalized !== chosen.normalizedName) {
                    setSelectedCompanyId(null);
                    setConfirmCurrentReview(false);
                    setStagedWebsiteTarget(null);
                    if (!websiteTouchedByUser) {
                        const isBackToInitial =
                            Boolean(baselineJob.id) &&
                            nextNormalized === normalizedBaselineCompany;
                        setWebsiteInput(isBackToInitial ? initialWebsiteDomain : '');
                    }
                }
            } else if (
                stagedWebsiteTarget?.companyId &&
                companiesById[stagedWebsiteTarget.companyId] &&
                companiesById[stagedWebsiteTarget.companyId].normalizedName !== nextNormalized
            ) {
                // Switching the employer name invalidates any staged target on the old Company.
                setStagedWebsiteTarget(null);
            }

            if (companies.length > 0) {
                setSuggestionsOpen(true);
            }
            setActiveSuggestionIndex(-1);
        },
        [
            selectedCompanyId,
            companiesById,
            stagedWebsiteTarget,
            websiteTouchedByUser,
            baselineJob.id,
            normalizedBaselineCompany,
            normalizedFormCompany,
            initialWebsiteDomain,
            companies.length,
        ]
    );

    const handleCompanyKeyDown = useCallback(
        (event: React.KeyboardEvent<HTMLInputElement>) => {
            if (saving) return;

            if (event.key === 'ArrowDown') {
                if (suggestions.length === 0) return;
                event.preventDefault();
                if (!suggestionsOpen) {
                    setSuggestionsOpen(true);
                    setActiveSuggestionIndex(0);
                } else {
                    setActiveSuggestionIndex((prev) => (prev + 1) % suggestions.length);
                }
                return;
            }

            if (event.key === 'ArrowUp') {
                if (!suggestionsOpen || suggestions.length === 0) return;
                event.preventDefault();
                setActiveSuggestionIndex((prev) =>
                    prev <= 0 ? suggestions.length - 1 : prev - 1
                );
                return;
            }

            if (event.key === 'Enter') {
                if (
                    suggestionsOpen &&
                    activeSuggestionIndex >= 0 &&
                    suggestions[activeSuggestionIndex]
                ) {
                    event.preventDefault();
                    handleSelectSavedCompany(suggestions[activeSuggestionIndex].company);
                }
                return;
            }

            if (event.key === 'Escape') {
                if (suggestionsOpen) {
                    event.preventDefault();
                    event.stopPropagation();
                    setSuggestionsOpen(false);
                    setActiveSuggestionIndex(-1);
                }
                return;
            }

            if (event.key === 'Tab') {
                if (suggestionsOpen) {
                    setSuggestionsOpen(false);
                    setActiveSuggestionIndex(-1);
                }
            }
        },
        [saving, suggestions, suggestionsOpen, activeSuggestionIndex, handleSelectSavedCompany]
    );

    const handleToggleSeparate = useCallback(() => {
        setLogoModeChange(undefined);
        setStagedUpload(null);
        setUploadFeedbackError(null);
        setLogoUploadFailed(false);
        setIdentitySaveError(null);
        setWebsiteError(null);
        searchSeqRef.current += 1;
        setSearchingLogos(false);
        setSearchResult(null);
        if (!separateCompany) {
            setSeparateCompany(true);
            if (selectedCompanyId && selectedCompanyId !== linkedCompanyId) {
                setStagedWebsiteTarget(null);
            }
            setSelectedCompanyId(null);
            setConfirmCurrentReview(false);
            if (!websiteTouchedByUser || websiteInput.trim() === initialWebsiteDomain) {
                setWebsiteInput('');
                setWebsiteTouchedByUser(false);
                setStagedWebsiteTarget(null);
            }
        } else {
            setSeparateCompany(false);
            if (!websiteTouchedByUser) {
                setWebsiteInput(initialWebsiteDomain);
            }
        }
    }, [separateCompany, selectedCompanyId, linkedCompanyId, websiteTouchedByUser, websiteInput, initialWebsiteDomain]);

    const reviewCurrentCompany =
        initialCompany ?? (initialAssociation ? companiesById[initialAssociation.companyId] ?? null : null);

    const handleConfirmCurrentCompany = useCallback(() => {
        if (!reviewCurrentCompany) return;
        setSelectedCompanyId(reviewCurrentCompany.id);
        setSeparateCompany(false);
        setConfirmCurrentReview(true);
        setStagedWebsiteTarget({
            companyId: reviewCurrentCompany.id,
            revision: reviewCurrentCompany.revision,
            wasConflict: reviewCurrentCompany.reviewState === 'conflict',
            associationRevision: initialAssociation?.revision ?? null,
        });
        setIdentitySaveError(null);
    }, [reviewCurrentCompany, initialAssociation?.revision]);

    // Related saved companies sharing the entered confirmed domain (e.g., Google GmbH when typing Google Cloud + google.com)
    const relatedDomainCompanies = useMemo(() => {
        if (!parsedWebsite.ok || !parsedWebsite.domain) return [];
        const excludeId = separateCompany
            ? null
            : selectedCompanyId ?? (isExistingUnchangedLink ? initialCompanyId : effectiveTargetCompany?.id ?? null);
        return findConfirmedCompaniesByDomain(companies, parsedWebsite.domain, excludeId);
    }, [
        parsedWebsite,
        companies,
        separateCompany,
        selectedCompanyId,
        isExistingUnchangedLink,
        initialCompanyId,
        effectiveTargetCompany,
    ]);

    // Candidate saved companies for resolving a flagged/needs-review association.
    const reviewCandidates = useMemo(() => {
        if (!hasNeedsReview) return [];
        return companies
            .filter(
                (candidate) =>
                    candidate.id !== linkedCompanyId &&
                    candidate.normalizedName === normalizedFormCompany &&
                    candidate.reviewState !== 'conflict'
            )
            .sort((a, b) => (companyUsageCounts[b.id] ?? 0) - (companyUsageCounts[a.id] ?? 0));
    }, [hasNeedsReview, companies, linkedCompanyId, normalizedFormCompany, companyUsageCounts]);

    const effectiveAffectedCount = useMemo(() => {
        if (separateCompany) return 1;
        if (selectedCompany) {
            const existingCount = companyUsageCounts[selectedCompany.id] ?? 0;
            const alreadyLinkedHere = Boolean(baselineJob.id && linkedCompanyId === selectedCompany.id);
            return alreadyLinkedHere ? Math.max(1, existingCount) : existingCount + 1;
        }
        if (effectiveTargetCompany) {
            const existingCount = companyUsageCounts[effectiveTargetCompany.id] ?? 0;
            const alreadyLinkedHere = Boolean(baselineJob.id && linkedCompanyId === effectiveTargetCompany.id);
            return alreadyLinkedHere ? Math.max(1, existingCount) : existingCount + 1;
        }
        return 1;
    }, [separateCompany, selectedCompany, companyUsageCounts, baselineJob.id, linkedCompanyId, effectiveTargetCompany]);

    const canOfferSeparate = Boolean(
        !saving &&
        normalizedFormCompany &&
        (
            (baselineJob.id && (initialCompany !== null || initialAssociation !== null || separateCompany)) ||
            (!baselineJob.id && (effectiveTargetCompany !== null || separateCompany))
        )
    );

    const company = formData.company?.trim();
    const position = formData.position?.trim();

    const handleSave = async (event: React.FormEvent) => {
        event.preventDefault();
        if (saving || !company || !position) return;

        const websiteValidation = normalizeCompanyWebsite(websiteInput);
        if (websiteValidation.ok === false) {
            setWebsiteError(websiteValidation.error);
            setShowCompanyIdentity(true);
            setTimeout(() => websiteRef.current?.focus(), 0);
            return;
        }

        setWebsiteError(null);
        setIdentitySaveError(null);

        // Determine association mode for this save.
        const hasExplicitInitialLink = Boolean(
            baselineJob.id &&
            initialAssociation &&
            initialAssociation.associationSource !== 'automatic'
        );
        let effectiveMode: AssociateJobCompanyMode = 'automatic';
        let effectiveSelectedCompanyId: string | null = null;
        if (separateCompany) {
            effectiveMode = 'separate';
        } else if (selectedCompanyId) {
            effectiveMode = 'select';
            effectiveSelectedCompanyId = selectedCompanyId;
        } else if (
            !isExistingUnchangedLink &&
            !hasExplicitInitialLink &&
            websiteChanged &&
            websiteValidation.domain &&
            predictedAutoMatch.kind === 'separate_distinct'
        ) {
            // Distinct employer identity (e.g. Google Cloud on google.com or Mercury on mercury.co.uk
            // while another employer owns a conflicting name/domain) stays separate unless selected.
            effectiveMode = 'separate';
        }

        const liveTargetCompany =
            effectiveMode === 'separate'
                ? null
                : effectiveMode === 'select'
                    ? selectedCompany
                    : isExistingUnchangedLink
                        ? initialCompany
                        : effectiveTargetCompany;

        // Always preserve the captured (companyId, revision, associationRevision) from
        // when the user staged the edit so a background refresh or concurrent relink to
        // another Company cannot redirect or silently overwrite a different Company.
        const useCapturedTarget = Boolean(
            effectiveMode !== 'separate' &&
            stagedWebsiteTarget &&
            stagedWebsiteTarget.companyId
        );

        const expectedWebsiteTargetCompanyId =
            effectiveMode === 'separate'
                ? null
                : useCapturedTarget
                    ? stagedWebsiteTarget!.companyId
                    : (liveTargetCompany?.id ?? null);

        const expectedCompanyRevision =
            effectiveMode === 'separate'
                ? null
                : websiteChanged && useCapturedTarget
                    ? stagedWebsiteTarget!.revision
                    : (stagedUpload?.revision ?? logoModeChange?.revision ?? (useCapturedTarget ? stagedWebsiteTarget!.revision : liveTargetCompany?.revision) ?? null);

        const expectedCompanyWasConflict =
            effectiveMode === 'separate'
                ? false
                : useCapturedTarget
                    ? stagedWebsiteTarget!.wasConflict
                    : liveTargetCompany?.reviewState === 'conflict';

        const expectedAssociationRevision =
            stagedUpload?.associationRevision ??
            logoModeChange?.associationRevision ??
            (useCapturedTarget ? stagedWebsiteTarget!.associationRevision : null) ??
            initialAssociation?.revision ?? null;

        const identitySubmission: JobCompanyIdentitySubmission = {
            jobFieldsDirty,
            companyIdentityDirty,
            mode: effectiveMode,
            selectedCompanyId: effectiveSelectedCompanyId,
            websiteDomain: websiteValidation.domain,
            websiteProvenance,
            websiteChanged,
            logoModeChange,
            logoUpload: stagedUpload
                ? {
                      file: stagedUpload.file,
                      companyId:
                          effectiveMode === 'separate'
                              ? null
                              : (stagedUpload.companyId ?? liveTargetCompany?.id ?? null),
                      revision:
                          effectiveMode === 'separate'
                              ? null
                              : (stagedUpload.revision ?? liveTargetCompany?.revision ?? null),
                      associationRevision:
                          effectiveMode === 'separate'
                              ? null
                              : (stagedUpload.associationRevision ?? initialAssociation?.revision ?? null),
                  }
                : undefined,
            matchingDomainHint: suppliedMatchingDomainHint,
            expectedWebsiteTargetCompanyId,
            expectedCompanyRevision,
            expectedCompanyWasConflict,
            expectedAssociationRevision,
        };

        setSaving(true);
        try {
            const result = await onSave(
                { ...formData, company, position },
                identitySubmission
            );
            if (result && typeof result === 'object') {
                if (result.savedJob) {
                    setBaselineJob(result.savedJob);
                    setFormData(result.savedJob);
                }
                if (result.completedAssociation) {
                    // The link/separation already committed; clear those flags so a
                    // retry resumes only the failed website or logo update against
                    // the newly linked Company rather than separating a second time.
                    setSeparateCompany(false);
                    setSelectedCompanyId(null);
                    setConfirmCurrentReview(false);
                    setStagedWebsiteTarget(
                        result.resetStagedRevision
                            ? null
                            : {
                                  companyId: result.completedAssociation.company.id,
                                  revision: result.completedAssociation.company.revision,
                                  wasConflict: result.completedAssociation.company.reviewState === 'conflict',
                                  associationRevision: result.completedAssociation.association.revision,
                              }
                    );
                } else if (result.resetStagedRevision) {
                    setStagedWebsiteTarget(null);
                }
                if (result.updatedWebsiteCompany) {
                    setWebsiteTouchedByUser(false);
                }
                if (result.resetStagedRevision) {
                    setLogoModeChange(undefined);
                    setStagedUpload((current) =>
                        current
                            ? {
                                  ...current,
                                  companyId: null,
                                  revision: null,
                                  associationRevision: null,
                              }
                            : null
                    );
                } else if (result.completedAssociation || result.updatedWebsiteCompany) {
                    const completed = result.completedAssociation;
                    const updated = result.updatedWebsiteCompany ?? completed?.company;
                    setLogoModeChange(change => change && updated?.id === change.companyId
                        ? { ...change, revision: updated.revision, associationRevision: completed?.association.revision ?? change.associationRevision }
                        : change);
                    setStagedUpload((current) => {
                        if (!current || !updated) return current;
                        return {
                            ...current,
                            companyId: updated.id,
                            revision: updated.revision,
                            associationRevision: completed?.association.revision ?? current.associationRevision,
                        };
                    });
                }
                setLogoUploadFailed(Boolean(result.logoUploadFailed && stagedUpload));
                if (result.keepOpen) {
                    if (result.errorMessage) {
                        setIdentitySaveError(result.errorMessage);
                        setShowCompanyIdentity(true);
                    }
                }
            }
        } finally {
            setSaving(false);
        }
    };

    const handleRetryLogoUpload = async () => {
        if (saving || !stagedUpload || !baselineJob.id || jobFieldsDirty || websiteChanged) return;
        const effectiveMode: AssociateJobCompanyMode = separateCompany
            ? 'separate'
            : selectedCompanyId
                ? 'select'
                : 'automatic';
        const liveTarget =
            effectiveMode === 'separate'
                ? null
                : effectiveMode === 'select'
                    ? selectedCompany
                    : isExistingUnchangedLink
                        ? initialCompany
                        : effectiveTargetCompany;

        const targetCompanyId =
            effectiveMode === 'separate'
                ? null
                : (stagedUpload.companyId ?? stagedWebsiteTarget?.companyId ?? liveTarget?.id ?? null);
        const targetRevision =
            effectiveMode === 'separate'
                ? null
                : (stagedUpload.revision ?? stagedWebsiteTarget?.revision ?? liveTarget?.revision ?? null);
        const targetAssociationRevision =
            effectiveMode === 'separate'
                ? null
                : (stagedUpload.associationRevision ?? stagedWebsiteTarget?.associationRevision ?? initialAssociation?.revision ?? null);

        setIdentitySaveError(null);
        setSaving(true);
        setRetryingUpload(true);
        try {
            const result = await onSave(
                { ...baselineJob },
                {
                    jobFieldsDirty: false,
                    companyIdentityDirty: true,
                    mode: effectiveMode,
                    selectedCompanyId: effectiveMode === 'select' ? selectedCompanyId : null,
                    websiteChanged: false,
                    logoUpload: {
                        file: stagedUpload.file,
                        companyId: targetCompanyId,
                        revision: targetRevision,
                        associationRevision: targetAssociationRevision,
                    },
                    expectedWebsiteTargetCompanyId: targetCompanyId,
                    expectedCompanyRevision: targetRevision,
                    expectedCompanyWasConflict: liveTarget?.reviewState === 'conflict',
                    expectedAssociationRevision: targetAssociationRevision,
                }
            );
            if (result && typeof result === 'object') {
                if (result.completedAssociation) {
                    setSeparateCompany(false);
                    setSelectedCompanyId(null);
                    setConfirmCurrentReview(false);
                    setStagedWebsiteTarget(
                        result.resetStagedRevision
                            ? null
                            : {
                                  companyId: result.completedAssociation.company.id,
                                  revision: result.completedAssociation.company.revision,
                                  wasConflict: result.completedAssociation.company.reviewState === 'conflict',
                                  associationRevision: result.completedAssociation.association.revision,
                              }
                    );
                } else if (result.resetStagedRevision) {
                    setStagedWebsiteTarget(null);
                }
                if (result.resetStagedRevision) {
                    setStagedUpload((current) =>
                        current
                            ? { ...current, companyId: null, revision: null, associationRevision: null }
                            : null
                    );
                } else if (result.completedAssociation) {
                    const completed = result.completedAssociation;
                    setStagedUpload((current) =>
                        current
                            ? {
                                  ...current,
                                  companyId: completed.company.id,
                                  revision: completed.company.revision,
                                  associationRevision: completed.association.revision,
                              }
                            : null
                    );
                }
                setLogoUploadFailed(Boolean(result.logoUploadFailed && stagedUpload));
                if (result.keepOpen && result.errorMessage) {
                    setIdentitySaveError(result.errorMessage);
                    setShowCompanyIdentity(true);
                }
            }
        } finally {
            setRetryingUpload(false);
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

    const previewName = separateCompany
        ? trimmedCompany
        : selectedCompany?.displayName ||
          (isExistingUnchangedLink ? initialCompany?.displayName : undefined) ||
          effectiveTargetCompany?.displayName ||
          trimmedCompany;

    const previewLogoCompanyId = separateCompany
        ? null
        : selectedCompany?.id ??
          (isExistingUnchangedLink ? initialCompany?.id ?? null : effectiveTargetCompany?.id ?? null);
    const previewLogoUrl = stagedUpload
        ? stagedUpload.previewUrl
        : previewLogoCompanyId &&
            !logoModeChange &&
            effectiveTargetCompany?.logoMode !== 'generated' &&
            (!websiteChanged || effectiveTargetCompany?.logoMode === 'uploaded')
            ? (logoUrlsByCompanyId?.[previewLogoCompanyId] ?? null)
            : null;
    const editorLogoRef = useRef<HTMLSpanElement>(null);
    useCompanyLogoVisibility(
        editorLogoRef,
        baselineJob.id,
        mode === 'edit' && isExistingUnchangedLink && !websiteChanged && !logoModeChange && !stagedUpload
            ? initialCompany?.id
            : undefined,
    );
    const effectiveLogoMode = stagedUpload
        ? 'uploaded'
        : (logoModeChange?.mode ?? effectiveTargetCompany?.logoMode);
    const canChooseLogoMode = allowLogoModeChanges && effectiveTargetCompany &&
        (selectedCompany || (isExistingUnchangedLink && !hasNeedsReview));

    const stageLogoBlob = useCallback(
        (blob: Blob) => {
            setUploadFeedbackError(null);
            setIdentitySaveError(null);
            setLogoUploadFailed(false);

            if (blob.size === 0) {
                setUploadFeedbackError(ci.uploadInvalidImage);
                return;
            }
            if (blob.size > MAX_CLIENT_LOGO_BYTES) {
                setUploadFeedbackError(ci.uploadTooLarge);
                return;
            }
            const mime = (blob.type || '').trim().toLowerCase();
            if (mime && !ALLOWED_CLIENT_LOGO_MIME_TYPES.has(mime)) {
                setUploadFeedbackError(ci.uploadUnsupportedFormat);
                return;
            }

            const previewUrl = URL.createObjectURL(blob);
            const capturedCompany = separateCompany
                ? null
                : (selectedCompany ?? (isExistingUnchangedLink ? initialCompany : effectiveTargetCompany));
            setLogoModeChange(undefined);
            setStagedUpload({
                file: blob,
                previewUrl,
                companyId: capturedCompany?.id ?? null,
                revision: capturedCompany?.revision ?? null,
                associationRevision: separateCompany ? null : (initialAssociation?.revision ?? null),
            });
        },
        [
            ci.uploadInvalidImage,
            ci.uploadTooLarge,
            ci.uploadUnsupportedFormat,
            separateCompany,
            selectedCompany,
            isExistingUnchangedLink,
            initialCompany,
            effectiveTargetCompany,
            initialAssociation?.revision,
        ]
    );

    const handleFileInputChange = useCallback(
        (event: React.ChangeEvent<HTMLInputElement>) => {
            const file = event.target.files?.[0];
            // Reset value so re-selecting the same filename after discard/fix still fires onChange.
            event.target.value = '';
            if (!file) return;
            stageLogoBlob(file);
        },
        [stageLogoBlob]
    );

    const handleExplicitPasteLogo = useCallback(async () => {
        if (saving) return;
        setUploadFeedbackError(null);
        setIdentitySaveError(null);
        if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
            setUploadFeedbackError(ci.pasteUnavailable);
            return;
        }
        try {
            const items = await navigator.clipboard.read();
            let unsupportedImageSeen = false;
            for (const item of items) {
                const matchedType = item.types.find((type) =>
                    ALLOWED_CLIENT_LOGO_MIME_TYPES.has(type.toLowerCase())
                );
                if (matchedType) {
                    const blob = await item.getType(matchedType);
                    stageLogoBlob(blob);
                    return;
                }
                if (item.types.some((type) => type.toLowerCase().startsWith('image/'))) {
                    unsupportedImageSeen = true;
                }
            }
            setUploadFeedbackError(unsupportedImageSeen ? ci.uploadUnsupportedFormat : ci.pasteNoImage);
        } catch (error: any) {
            const name = String(error?.name ?? '');
            const msg = String(error?.message ?? '');
            if (name === 'NotAllowedError' || name === 'SecurityError' || /denied|permission/i.test(msg)) {
                setUploadFeedbackError(ci.pastePermissionDenied);
            } else {
                setUploadFeedbackError(ci.pasteUnavailable);
            }
        }
    }, [
        saving,
        ci.pasteUnavailable,
        ci.uploadUnsupportedFormat,
        ci.pasteNoImage,
        ci.pastePermissionDenied,
        stageLogoBlob,
    ]);

    const handleLogoControlPaste = useCallback(
        (event: React.ClipboardEvent<HTMLDivElement>) => {
            if (saving) return;
            event.preventDefault();
            event.stopPropagation();
            setUploadFeedbackError(null);

            const clipboardItems = event.clipboardData?.items;
            if (clipboardItems && clipboardItems.length > 0) {
                let fallbackImageFile: File | null = null;
                let nonImageFileSeen = false;
                for (let i = 0; i < clipboardItems.length; i += 1) {
                    const item = clipboardItems[i];
                    if (item.kind !== 'file') continue;
                    const file = item.getAsFile();
                    if (!file) continue;
                    const type = (file.type || item.type || '').toLowerCase();
                    if (ALLOWED_CLIENT_LOGO_MIME_TYPES.has(type)) {
                        stageLogoBlob(file);
                        return;
                    }
                    if (type.startsWith('image/') || !type) {
                        fallbackImageFile = fallbackImageFile ?? file;
                    } else {
                        nonImageFileSeen = true;
                    }
                }
                if (fallbackImageFile) {
                    stageLogoBlob(fallbackImageFile);
                    return;
                }
                if (nonImageFileSeen) {
                    setUploadFeedbackError(ci.uploadUnsupportedFormat);
                    return;
                }
            }

            const files = event.clipboardData?.files;
            if (files && files.length > 0) {
                stageLogoBlob(files[0]);
                return;
            }

            setUploadFeedbackError(ci.pasteNoImage);
        },
        [saving, stageLogoBlob, ci.uploadUnsupportedFormat, ci.pasteNoImage]
    );

    const persistedLogoState =
        effectiveTargetCompany && !separateCompany
            ? companyLogoStatesByCompanyId[effectiveTargetCompany.id] ?? null
            : null;

    const isCompanyAmbiguous = Boolean(
        effectiveLogoMode !== 'generated' && effectiveLogoMode !== 'uploaded' && !separateCompany &&
        (effectiveTargetCompany?.reviewState === 'ambiguous' ||
            persistedLogoState?.outcome === 'ambiguous')
    );

    const isCompanyMissing = Boolean(
        effectiveLogoMode !== 'generated' && effectiveLogoMode !== 'uploaded' && !separateCompany &&
        !isCompanyAmbiguous &&
        persistedLogoState?.outcome === 'missing' &&
        !effectiveTargetCompany?.logoObjectPath
    );

    const outgoingSearchPreview = useMemo(
        () => buildEditorOutgoingSearchPreview(formData.company, websiteInput),
        [formData.company, websiteInput]
    );

    const displayedCandidates: CompanyLogoCandidate[] = useMemo(() => {
        if (searchResult?.outcome === 'candidates') {
            return searchResult.candidates.slice(0, 5);
        }
        if (searchResult?.outcome === 'missing' || searchResult?.outcome === 'disabled') {
            return [];
        }
        if (
            !separateCompany &&
            persistedLogoState?.outcome === 'ambiguous' &&
            persistedLogoState.candidates.length > 0
        ) {
            return persistedLogoState.candidates.slice(0, 5);
        }
        return [];
    }, [searchResult, separateCompany, persistedLogoState]);

    const handleSelectCandidate = useCallback(
        (candidate: CompanyLogoCandidate) => {
            if (!websiteTouchedByUser && !separateCompany && !stagedWebsiteTarget) {
                setStagedWebsiteTarget({
                    companyId: effectiveTargetCompany?.id ?? null,
                    revision: effectiveTargetCompany?.revision ?? null,
                    wasConflict: effectiveTargetCompany?.reviewState === 'conflict',
                    associationRevision: initialAssociation?.revision ?? null,
                });
            }
            setWebsiteInput(candidate.domain);
            setWebsiteTouchedByUser(true);
            setWebsiteProvenance('candidate_confirmed');
            setWebsiteError(null);
            setIdentitySaveError(null);
        },
        [websiteTouchedByUser, separateCompany, stagedWebsiteTarget, effectiveTargetCompany, initialAssociation?.revision]
    );

    const handleSearchCompanyLogos = useCallback(async () => {
        if (saving || searchingLogos || !onSearchCompanyLogos) return;
        if (logoPreferenceStatus !== 'enabled') {
            setSearchResult({ outcome: 'disabled', candidates: [] });
            return;
        }
        if (outgoingSearchPreview.ok === false) {
            return;
        }

        const seq = ++searchSeqRef.current;
        setSearchingLogos(true);
        try {
            const result = await onSearchCompanyLogos(outgoingSearchPreview.query);
            if (searchSeqRef.current === seq) {
                setSearchResult(result);
            }
        } finally {
            if (searchSeqRef.current === seq) {
                setSearchingLogos(false);
            }
        }
    }, [saving, searchingLogos, onSearchCompanyLogos, logoPreferenceStatus, outgoingSearchPreview]);

    const targetHasConfirmedDomain = Boolean(
        effectiveTargetCompany?.websiteDomain &&
        isConfirmedDomainProvenance(effectiveTargetCompany.domainProvenance)
    );

    const effectiveDisplayWebsite = websiteTouchedByUser
        ? (parsedWebsite.ok ? parsedWebsite.domain : (targetHasConfirmedDomain ? effectiveTargetCompany?.websiteDomain ?? null : null))
        : (targetHasConfirmedDomain ? effectiveTargetCompany?.websiteDomain ?? null : null);

    const effectiveAutoMatchedDomain =
        !websiteTouchedByUser &&
        !separateCompany &&
        effectiveTargetCompany?.websiteDomain &&
        !targetHasConfirmedDomain
            ? effectiveTargetCompany.websiteDomain
            : null;

    const currentSourceLabel = useMemo(() => {
        if (hasNeedsReview && !confirmCurrentReview && !selectedCompanyId && !separateCompany) {
            return ci.sourceNeedsReview;
        }
        if (stagedUpload) return ci.sourceUploadedStaged;
        if (effectiveLogoMode === 'generated') return ci.sourceGenerated;
        if (logoModeChange?.mode === 'automatic') return ci.restoreAutomatic;
        if (effectiveLogoMode === 'uploaded') {
            return ci.sourceUploaded;
        }
        if (previewLogoUrl && effectiveTargetCompany?.logoProvider) {
            return effectiveTargetCompany.logoProvider === 'logo_dev' ? 'Logo.dev' : 'Hunter';
        }
        if (effectiveDisplayWebsite) {
            return `${ci.sourceWebsiteConfirmed} · ${effectiveDisplayWebsite}`;
        }
        if (isCompanyAmbiguous) {
            return ci.sourceAmbiguous;
        }
        if (effectiveAutoMatchedDomain) {
            return `${ci.sourceAutoMatched} · ${effectiveAutoMatchedDomain}`;
        }
        if (isCompanyMissing) {
            return ci.sourceMissing;
        }
        return ci.sourceMonogram;
    }, [
        hasNeedsReview,
        confirmCurrentReview,
        selectedCompanyId,
        separateCompany,
        stagedUpload,
        effectiveLogoMode,
        effectiveTargetCompany?.logoProvider,
        previewLogoUrl,
        logoModeChange,
        effectiveDisplayWebsite,
        isCompanyAmbiguous,
        effectiveAutoMatchedDomain,
        isCompanyMissing,
        ci,
    ]);

    const affectedSummaryLabel = useMemo(() => {
        if (separateCompany || (!effectiveTargetCompany && !baselineJob.id)) {
            return ci.affectedNew;
        }
        if (effectiveAffectedCount > 1) {
            return ci.affectedShared.replace('{count}', String(effectiveAffectedCount));
        }
        return ci.affectedSingle;
    }, [separateCompany, effectiveTargetCompany, baselineJob.id, effectiveAffectedCount, ci]);

    const scopeNoticeText = useMemo(() => {
        if (separateCompany) {
            return ci.scopeSeparateCompany;
        }
        if (
            (confirmCurrentReview || (hasNeedsReview && selectedCompany?.id === linkedCompanyId)) &&
            reviewCurrentCompany
        ) {
            const base = ci.reviewResolvedNotice.replace('{company}', reviewCurrentCompany.displayName);
            if (websiteChanged && effectiveAffectedCount > 1) {
                return `${base} ${ci.scopeSharedWebsite
                    .replace('{count}', String(effectiveAffectedCount))
                    .replace('{company}', reviewCurrentCompany.displayName)}`;
            }
            return base;
        }
        if (selectedCompany && selectedCompany.id !== linkedCompanyId) {
            const base = ci.scopeSelectCompany.replace('{company}', selectedCompany.displayName);
            if (websiteChanged && effectiveAffectedCount > 1) {
                return `${base} ${ci.scopeSharedWebsite
                    .replace('{count}', String(effectiveAffectedCount))
                    .replace('{company}', selectedCompany.displayName)}`;
            }
            return base;
        }
        if (
            !isExistingUnchangedLink &&
            websiteChanged &&
            parsedWebsite.ok &&
            parsedWebsite.domain &&
            predictedAutoMatch.kind === 'separate_distinct'
        ) {
            return ci.scopeSeparateCompany;
        }
        if (websiteChanged && effectiveTargetCompany && effectiveAffectedCount > 1) {
            return ci.scopeSharedWebsite
                .replace('{count}', String(effectiveAffectedCount))
                .replace('{company}', effectiveTargetCompany.displayName);
        }
        if (stagedUpload && effectiveTargetCompany && effectiveAffectedCount > 1) {
            return ci.scopeSharedLogo
                .replace('{count}', String(effectiveAffectedCount))
                .replace('{company}', effectiveTargetCompany.displayName);
        }
        if (
            baselineJob.id &&
            initialCompany &&
            companyTextChanged &&
            (companyUsageCounts[initialCompany.id] ?? 0) > 1
        ) {
            return ci.scopeNoRenameNote;
        }
        return null;
    }, [
        separateCompany,
        confirmCurrentReview,
        hasNeedsReview,
        reviewCurrentCompany,
        initialCompany,
        selectedCompany,
        linkedCompanyId,
        websiteChanged,
        stagedUpload,
        effectiveAffectedCount,
        isExistingUnchangedLink,
        parsedWebsite,
        predictedAutoMatch.kind,
        effectiveTargetCompany,
        baselineJob.id,
        companyTextChanged,
        companyUsageCounts,
        ci,
    ]);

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

    const renderCompanyFieldEdit = () => {
        const label = t.board.placeholders.company;
        const example = t.board.placeholders.companyExample;
        const listboxId = 'job-company-suggestions';
        const activeOptionId =
            suggestionsOpen && activeSuggestionIndex >= 0 && suggestions[activeSuggestionIndex]
                ? `job-company-option-${suggestions[activeSuggestionIndex].company.id}`
                : undefined;

        return (
            <div className="col-span-2 relative" ref={companyFieldWrapperRef}>
                <label htmlFor="job-company" className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">
                    {label}<span aria-hidden="true">*</span>
                </label>
                <div className="flex items-center gap-2">
                    <span ref={editorLogoRef} className="inline-flex shrink-0">
                        <CompanyLogo key={previewLogoCompanyId} name={previewName} logoUrl={previewLogoUrl} size="md" />
                    </span>
                    <input
                        id="job-company"
                        ref={companyRef}
                        readOnly={saving}
                        required
                        autoComplete="off"
                        aria-autocomplete="list"
                        aria-controls={suggestionsOpen && suggestions.length > 0 ? listboxId : undefined}
                        aria-activedescendant={activeOptionId}
                        placeholder={example}
                        className="min-w-0 w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none transition-all"
                        value={formData.company || ''}
                        onChange={(e) => handleCompanyInputChange(e.target.value)}
                        onKeyDown={handleCompanyKeyDown}
                        onBlur={(e) => {
                            if (companyFieldWrapperRef.current?.contains(e.relatedTarget as Node | null)) {
                                return;
                            }
                            setSuggestionsOpen(false);
                            setActiveSuggestionIndex(-1);
                        }}
                        onClick={() => {
                            if (!saving && companies.length > 0) {
                                setSuggestionsOpen(true);
                            }
                        }}
                    />
                </div>

                {suggestionsOpen && suggestions.length > 0 && !saving && (
                    <div
                        id={listboxId}
                        role="listbox"
                        aria-label={ci.suggestionsLabel}
                        data-testid="company-suggestions-listbox"
                        style={{ position: 'absolute', left: 0, right: 0 }}
                        className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-y-auto rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-800 shadow-lg py-1"
                    >
                        {suggestions.map((item, idx) => {
                            const isActive = idx === activeSuggestionIndex;
                            const isSelected = selectedCompanyId === item.company.id;
                            const countText = item.isRetained
                                ? ci.retainedBadge
                                : item.usageCount === 1
                                    ? ci.sharedCountSingle
                                    : ci.sharedCountMultiple.replace('{count}', String(item.usageCount));

                            return (
                                <div
                                    key={item.company.id}
                                    id={`job-company-option-${item.company.id}`}
                                    role="option"
                                    tabIndex={-1}
                                    aria-selected={isSelected || isActive}
                                    data-testid={`company-suggestion-${item.company.id}`}
                                    onMouseDown={(e) => e.preventDefault()}
                                    onClick={() => handleSelectSavedCompany(item.company)}
                                    className={`flex items-center gap-2.5 px-3 py-2 min-h-[44px] cursor-pointer text-left transition-colors ${
                                        isActive
                                            ? 'bg-primary/10 dark:bg-primary/20 text-gray-900 dark:text-white'
                                            : 'hover:bg-gray-50 dark:hover:bg-slate-700/70 text-gray-800 dark:text-gray-100'
                                    }`}
                                >
                                    <CompanyLogo name={item.company.displayName} logoUrl={logoUrlsByCompanyId?.[item.company.id]} size="sm" />
                                    <div className="min-w-0 flex-1">
                                        <div className="text-sm font-medium truncate">
                                            {item.company.displayName}
                                        </div>
                                        {item.company.websiteDomain && (
                                            <div className="text-xs text-gray-500 dark:text-gray-400 truncate">
                                                {item.company.websiteDomain}
                                            </div>
                                        )}
                                    </div>
                                    <span
                                        className={`shrink-0 text-[11px] px-2 py-0.5 rounded-full border ${
                                            item.isRetained
                                                ? 'border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-700 text-gray-600 dark:text-gray-300'
                                                : 'border-blue-100 dark:border-blue-900/50 bg-blue-50 dark:bg-blue-900/20 text-blue-700 dark:text-blue-300'
                                        }`}
                                    >
                                        {countText}
                                    </span>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        );
    };

    const renderCompanyIdentitySection = () => {
        const showUnresolvedReview =
            hasNeedsReview && !confirmCurrentReview && !selectedCompanyId && !separateCompany;

        return (
            <div className="col-span-2 rounded-lg border border-gray-200 dark:border-slate-700 bg-gray-50/70 dark:bg-slate-800/60">
                <button
                    type="button"
                    aria-expanded={showCompanyIdentity}
                    aria-controls="company-identity-panel"
                    data-testid="company-identity-toggle"
                    onClick={() => setShowCompanyIdentity((prev) => !prev)}
                    className="w-full flex items-center gap-3 p-2.5 text-left hover:bg-gray-100/70 dark:hover:bg-slate-700/50 rounded-lg transition-colors min-h-[48px]"
                >
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-gray-700 dark:text-gray-200">
                            <span className="truncate">{ci.sectionTitle}</span>
                            {showUnresolvedReview && (
                                <span
                                    data-testid="company-needs-review-badge"
                                    className="inline-flex items-center gap-1 shrink-0 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 px-2 py-0.5 text-[10px] font-semibold"
                                >
                                    <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                                    {ci.sourceNeedsReview}
                                </span>
                            )}
                            {!showUnresolvedReview && isCompanyAmbiguous && !websiteChanged && (
                                <span
                                    data-testid="company-ambiguous-badge"
                                    className="inline-flex items-center gap-1 shrink-0 rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-800 dark:text-amber-200 px-2 py-0.5 text-[10px] font-semibold"
                                >
                                    <AlertTriangle className="w-3 h-3" aria-hidden="true" />
                                    {ci.sourceAmbiguous}
                                </span>
                            )}
                            {!showUnresolvedReview && isCompanyMissing && !websiteChanged && (
                                <span
                                    data-testid="company-missing-badge"
                                    className="inline-flex items-center gap-1 shrink-0 rounded-full bg-gray-200/80 dark:bg-slate-700 text-gray-700 dark:text-gray-300 px-2 py-0.5 text-[10px] font-semibold"
                                >
                                    {ci.sourceMissing}
                                </span>
                            )}
                        </div>
                        <div
                            data-testid="company-identity-summary"
                            className="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5"
                        >
                            {currentSourceLabel} · {affectedSummaryLabel}
                        </div>
                    </div>
                    <span className="text-gray-400 dark:text-gray-500 shrink-0">
                        {showCompanyIdentity ? (
                            <ChevronDown className="w-4 h-4" />
                        ) : (
                            <ChevronRight className="w-4 h-4" />
                        )}
                    </span>
                </button>

                {showCompanyIdentity && (
                    <div
                        id="company-identity-panel"
                        data-testid="company-identity-panel"
                        className="px-3 pb-3 pt-2 border-t border-gray-200 dark:border-slate-700 space-y-3"
                    >
                        {showUnresolvedReview && (
                            <div
                                data-testid="company-review-banner"
                                className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-2.5"
                            >
                                <div className="flex items-start gap-2">
                                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                                    <div className="min-w-0">
                                        <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                                            {ci.reviewBannerTitle}
                                        </div>
                                        <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
                                            {ci.reviewBannerDesc}
                                        </p>
                                    </div>
                                </div>

                                {reviewCandidates.length > 0 && (
                                    <div className="flex flex-wrap gap-1.5">
                                        {reviewCandidates.map((candidate) => (
                                            <button
                                                key={candidate.id}
                                                type="button"
                                                data-testid={`review-candidate-${candidate.id}`}
                                                onClick={() => handleSelectSavedCompany(candidate)}
                                                className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-gray-800 dark:text-gray-100 hover:border-primary dark:hover:border-blue-400 transition-colors min-h-[36px] max-w-full"
                                            >
                                                <CompanyLogo name={candidate.displayName} logoUrl={logoUrlsByCompanyId?.[candidate.id]} size="sm" />
                                                <span className="truncate">{candidate.displayName}</span>
                                                {candidate.websiteDomain && (
                                                    <span className="text-gray-500 dark:text-gray-400 truncate">
                                                        ({candidate.websiteDomain})
                                                    </span>
                                                )}
                                            </button>
                                        ))}
                                    </div>
                                )}

                                {reviewCurrentCompany && (
                                    <button
                                        type="button"
                                        data-testid="review-confirm-current-button"
                                        onClick={handleConfirmCurrentCompany}
                                        className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-amber-900 dark:text-amber-200 hover:bg-amber-100/70 dark:hover:bg-amber-900/40 transition-colors min-h-[36px]"
                                    >
                                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                        <span className="truncate">
                                            {ci.reviewConfirmCurrent.replace('{company}', reviewCurrentCompany.displayName)}
                                        </span>
                                    </button>
                                )}
                            </div>
                        )}

                        {/* Ambiguous logo discovery state */}
                        {!showUnresolvedReview && isCompanyAmbiguous && (
                            <div
                                data-testid="company-ambiguous-banner"
                                className="rounded-lg border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 p-3 space-y-1.5"
                            >
                                <div className="flex items-start gap-2">
                                    <AlertTriangle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" aria-hidden="true" />
                                    <div className="min-w-0">
                                        <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                                            {ci.ambiguousBannerTitle}
                                        </div>
                                        <p className="text-xs text-amber-800 dark:text-amber-300/90 mt-0.5">
                                            {ci.ambiguousBannerDesc}
                                        </p>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Missing logo state (distinct from ambiguous) */}
                        {!showUnresolvedReview && isCompanyMissing && (
                            <div
                                data-testid="company-missing-banner"
                                className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 p-3"
                            >
                                <div className="flex items-start gap-2">
                                    <Info className="w-4 h-4 text-gray-500 dark:text-gray-400 shrink-0 mt-0.5" aria-hidden="true" />
                                    <div className="min-w-0">
                                        <div className="text-xs font-semibold text-gray-800 dark:text-gray-200">
                                            {ci.missingBannerTitle}
                                        </div>
                                        <p className="text-xs text-gray-600 dark:text-gray-400 mt-0.5">
                                            {ci.missingBannerDesc}
                                        </p>
                                    </div>
                                </div>
                            </div>
                        )}

                        {/* Employer website field (separate from job listing link) */}
                        <div>
                            <label
                                htmlFor="job-company-website"
                                className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 dark:text-gray-300 mb-1"
                            >
                                <Globe className="w-3.5 h-3.5 text-gray-400" aria-hidden="true" />
                                <span>{ci.websiteLabel}</span>
                            </label>
                            <input
                                id="job-company-website"
                                ref={websiteRef}
                                type="text"
                                inputMode="url"
                                autoCapitalize="none"
                                autoCorrect="off"
                                spellCheck={false}
                                readOnly={saving}
                                data-testid="company-website-input"
                                placeholder={ci.websitePlaceholder}
                                aria-invalid={Boolean(websiteError)}
                                aria-describedby={
                                    websiteError
                                        ? 'job-company-website-error'
                                        : 'job-company-website-help'
                                }
                                className={`w-full p-2 border bg-white dark:bg-slate-900 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none transition-all ${
                                    websiteError
                                        ? 'border-red-400 dark:border-red-500'
                                        : 'border-gray-200 dark:border-slate-600'
                                }`}
                                value={websiteInput}
                                onChange={(e) => {
                                    if (!websiteTouchedByUser && !separateCompany && !stagedWebsiteTarget) {
                                        setStagedWebsiteTarget({
                                            companyId: effectiveTargetCompany?.id ?? null,
                                            revision: effectiveTargetCompany?.revision ?? null,
                                            wasConflict: effectiveTargetCompany?.reviewState === 'conflict',
                                            associationRevision: initialAssociation?.revision ?? null,
                                        });
                                    }
                                    setWebsiteInput(e.target.value);
                                    setWebsiteTouchedByUser(true);
                                    setWebsiteProvenance('user_confirmed');
                                    setWebsiteError(null);
                                    setIdentitySaveError(null);
                                    searchSeqRef.current += 1;
                                    setSearchingLogos(false);
                                    setSearchResult(null);
                                }}
                                onBlur={() => {
                                    const check = normalizeCompanyWebsite(websiteInput);
                                    if (check.ok === false) {
                                        setWebsiteError(check.error);
                                    } else {
                                        setWebsiteError(null);
                                    }
                                }}
                            />
                            {websiteError ? (
                                <p
                                    id="job-company-website-error"
                                    role="alert"
                                    data-testid="company-website-error"
                                    className="mt-1 text-xs text-red-600 dark:text-red-400"
                                >
                                    {ci.websiteErrors[websiteError]}
                                </p>
                            ) : (
                                <p
                                    id="job-company-website-help"
                                    className="mt-1 text-xs text-gray-500 dark:text-gray-400"
                                >
                                    {ci.websiteHelp}
                                </p>
                            )}
                        </div>

                        {allowLogoUpload && (
                            <div
                                role="group"
                                tabIndex={0}
                                aria-label={ci.uploadSectionLabel}
                                data-testid="company-logo-upload-control"
                                onPaste={handleLogoControlPaste}
                                className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 p-2.5 space-y-2.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                            >
                                <div className="flex items-center gap-3">
                                    <div data-testid="company-logo-upload-preview">
                                        <CompanyLogo name={previewName} logoUrl={previewLogoUrl} size="lg" />
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                                            {ci.uploadSectionLabel}
                                        </div>
                                        <div
                                            data-testid="company-logo-upload-meta"
                                            className="text-xs text-gray-500 dark:text-gray-400 truncate mt-0.5"
                                        >
                                            {currentSourceLabel} · {affectedSummaryLabel}
                                        </div>
                                    </div>
                                </div>

                                <input
                                    ref={fileInputRef}
                                    type="file"
                                    accept="image/png,image/jpeg,image/webp"
                                    disabled={saving}
                                    data-testid="company-logo-file-input"
                                    aria-label={ci.uploadAction}
                                    className="sr-only"
                                    onChange={handleFileInputChange}
                                />

                                <div className="flex flex-wrap gap-2">
                                    <button
                                        type="button"
                                        disabled={saving}
                                        data-testid="company-logo-upload-button"
                                        onClick={() => {
                                            setUploadFeedbackError(null);
                                            fileInputRef.current?.click();
                                        }}
                                        className="inline-flex items-center gap-1.5 min-h-11 rounded-lg border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-800 px-3 text-xs font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                    >
                                        <Upload className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                        <span>{ci.uploadAction}</span>
                                    </button>
                                    <button
                                        type="button"
                                        disabled={saving}
                                        data-testid="company-logo-paste-button"
                                        onClick={() => {
                                            void handleExplicitPasteLogo();
                                        }}
                                        className="inline-flex items-center gap-1.5 min-h-11 rounded-lg border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-800 px-3 text-xs font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                                    >
                                        <Clipboard className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                        <span>{ci.pasteAction}</span>
                                    </button>
                                    {stagedUpload && (
                                        <button
                                            type="button"
                                            disabled={saving}
                                            data-testid="company-logo-discard-upload-button"
                                            onClick={() => {
                                                setStagedUpload(null);
                                                setUploadFeedbackError(null);
                                                setIdentitySaveError(null);
                                                setLogoUploadFailed(false);
                                            }}
                                            className="inline-flex items-center gap-1.5 min-h-11 rounded-lg border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-900 px-3 text-xs font-medium text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-50 transition-colors"
                                        >
                                            <Trash2 className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                            <span>{ci.discardStagedUpload}</span>
                                        </button>
                                    )}
                                </div>

                                <p className="text-[11px] text-gray-500 dark:text-gray-400">
                                    {ci.pasteHint}
                                </p>

                                {uploadFeedbackError && (
                                    <p
                                        role="alert"
                                        data-testid="company-logo-upload-feedback"
                                        className="rounded-md border border-amber-200 dark:border-amber-800/70 bg-amber-50 dark:bg-amber-950/30 px-2.5 py-2 text-xs text-amber-900 dark:text-amber-200"
                                    >
                                        {uploadFeedbackError}
                                    </p>
                                )}
                            </div>
                        )}

                        {canChooseLogoMode && effectiveTargetCompany && (
                            <div role="group" aria-label={ci.logoModeLabel} className="flex flex-wrap gap-2">
                                {(['generated', 'automatic'] as const).filter(mode => mode !== effectiveTargetCompany.logoMode || logoModeChange?.mode === mode).map(mode => (
                                    <button key={mode} type="button" disabled={saving} aria-pressed={logoModeChange?.mode === mode}
                                        onClick={() => {
                                            setIdentitySaveError(null);
                                            setUploadFeedbackError(null);
                                            setLogoUploadFailed(false);
                                            setStagedUpload(null);
                                            setLogoModeChange(logoModeChange?.mode === mode ? undefined : {
                                                mode,
                                                companyId: effectiveTargetCompany.id,
                                                revision: effectiveTargetCompany.revision,
                                                associationRevision: initialAssociation?.revision ?? null,
                                            });
                                        }}
                                        className="min-h-11 rounded-lg border border-gray-200 px-3 text-left text-xs font-medium text-gray-700 hover:bg-gray-100 focus-visible:ring-2 focus-visible:ring-primary aria-pressed:border-blue-500 aria-pressed:bg-blue-50 dark:border-slate-600 dark:text-gray-200 dark:hover:bg-slate-700 dark:aria-pressed:border-blue-400 dark:aria-pressed:bg-slate-700">
                                        {mode === 'generated' ? ci.useGenerated : ci.restoreAutomatic}
                                    </button>
                                ))}
                            </div>
                        )}
                        {/* Explicit brand search (never fires while typing; explains outgoing query first) */}
                        {onSearchCompanyLogos && (
                            <div
                                data-testid="company-logo-search-section"
                                className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 p-2.5 space-y-2"
                            >
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-gray-600 dark:text-gray-300">
                                    <span>{ci.logoCredits}{' '}
                                        <a className="underline" href="https://www.logo.dev/" target="_blank" rel="noreferrer">Logo.dev</a>
                                        {' · '}<a className="underline" href="https://hunter.io/api/logo" target="_blank" rel="noreferrer">Hunter</a>
                                    </span>
                                    {onRefreshCompanyLogo && isExistingUnchangedLink && !websiteChanged && !logoModeChange && !stagedUpload && !hasNeedsReview &&
                                        initialCompany?.logoMode === 'automatic' && initialCompany.reviewState === 'none' &&
                                        logoPreferenceStatus === 'enabled' && !isCompanyLogoFresh(initialCompany) && (
                                        <button type="button" disabled={saving || refreshStatus === 'pending'}
                                            className="rounded px-2 py-2 font-medium text-blue-700 hover:bg-blue-50 dark:text-blue-300 dark:hover:bg-slate-800 disabled:opacity-60"
                                            onClick={async () => {
                                                setRefreshStatus('pending');
                                                const ready = await onRefreshCompanyLogo(baselineJob.id!, initialCompany.id);
                                                setRefreshStatus(ready ? 'idle' : 'unchanged');
                                            }}>
                                            {refreshStatus === 'pending' ? ci.refreshingLogo : ci.refreshLogo}
                                        </button>
                                    )}
                                </div>
                                {refreshStatus === 'unchanged' && (
                                    <p role="status" className="text-xs text-gray-600 dark:text-gray-300">{ci.refreshUnavailable}</p>
                                )}
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <div className="min-w-0 flex-1 text-xs text-gray-600 dark:text-gray-300">
                                        {logoPreferenceStatus !== 'enabled' ? (
                                            <span data-testid="company-search-disabled-notice">
                                                {ci.searchDisabledNotice}
                                            </span>
                                        ) : outgoingSearchPreview.ok ? (
                                            <span data-testid="company-search-disclosure">
                                                {ci.searchDisclosure.replace('{query}', outgoingSearchPreview.query)}
                                            </span>
                                        ) : outgoingSearchPreview.error === 'empty' ? (
                                            <span>{ci.searchEmptyQuery}</span>
                                        ) : outgoingSearchPreview.error === 'shared_hiring_host' ? (
                                            <span data-testid="company-search-unsafe-notice">
                                                {ci.searchSharedHiringHost}
                                            </span>
                                        ) : outgoingSearchPreview.error === 'invalid_domain' ? (
                                            <span data-testid="company-search-unsafe-notice">
                                                {ci.searchInvalidWebsite}
                                            </span>
                                        ) : (
                                            <span data-testid="company-search-unsafe-notice">
                                                {ci.searchUnsafeQuery}
                                            </span>
                                        )}
                                    </div>
                                    <button
                                        type="button"
                                        data-testid="company-logo-search-button"
                                        disabled={
                                            saving ||
                                            searchingLogos ||
                                            logoPreferenceStatus !== 'enabled' ||
                                            !outgoingSearchPreview.ok
                                        }
                                        onClick={() => {
                                            void handleSearchCompanyLogos();
                                        }}
                                        className="inline-flex items-center gap-1.5 shrink-0 rounded-lg border border-gray-200 dark:border-slate-600 bg-gray-50 dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-gray-800 dark:text-gray-100 hover:bg-gray-100 dark:hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors min-h-[36px]"
                                    >
                                        <Search className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                        <span>{searchingLogos ? ci.searchingAction : ci.searchAction}</span>
                                    </button>
                                </div>

                                {searchResult && searchResult.outcome !== 'candidates' && (
                                    <p
                                        data-testid="company-search-status"
                                        role="status"
                                        className="text-xs text-gray-600 dark:text-gray-300 border-t border-gray-100 dark:border-slate-800 pt-2"
                                    >
                                        {searchResult.outcome === 'missing'
                                            ? ci.searchNoMatches.replace(
                                                  '{query}',
                                                  searchResult.query ??
                                                      (outgoingSearchPreview.ok ? outgoingSearchPreview.query : '')
                                              )
                                            : searchResult.outcome === 'disabled'
                                                ? ci.searchDisabledNotice
                                                : searchResult.outcome === 'deferred'
                                                    ? ci.searchDeferredNotice
                                                    : searchResult.outcome === 'rate_limited'
                                                        ? ci.searchRateLimitedNotice
                                                        : searchResult.outcome === 'invalid_query'
                                                            ? ci.searchUnsafeQuery
                                                            : ci.searchErrorNotice}
                                    </p>
                                )}
                            </div>
                        )}

                        {/* Bounded candidate suggestions (name & domain only, zero third-party images) */}
                        {displayedCandidates.length > 0 && (
                            <div
                                data-testid="company-logo-candidates"
                                className="rounded-lg border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 p-2.5 space-y-2"
                            >
                                <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">
                                    {ci.candidatesHeading}
                                </div>
                                <div className="space-y-1.5">
                                    {displayedCandidates.map((candidate) => {
                                        const isSelected =
                                            websiteTouchedByUser &&
                                            parsedWebsite.ok &&
                                            parsedWebsite.domain === candidate.domain;
                                        return (
                                            <button
                                                key={candidate.domain}
                                                type="button"
                                                aria-pressed={isSelected}
                                                data-testid={`company-logo-candidate-${candidate.domain}`}
                                                onClick={() => handleSelectCandidate(candidate)}
                                                className={`w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors min-h-[40px] ${
                                                    isSelected
                                                        ? 'border-primary bg-primary/10 dark:bg-primary/20 text-gray-900 dark:text-white'
                                                        : 'border-gray-200 dark:border-slate-700 bg-gray-50/70 dark:bg-slate-800/70 text-gray-800 dark:text-gray-100 hover:border-primary/60 dark:hover:border-blue-400'
                                                }`}
                                            >
                                                <div className="min-w-0 flex-1">
                                                    <div className="font-medium truncate">{candidate.name}</div>
                                                    <div className="text-gray-500 dark:text-gray-400 truncate">
                                                        {candidate.domain}
                                                    </div>
                                                </div>
                                                {isSelected && (
                                                    <CheckCircle2 className="w-4 h-4 text-primary dark:text-blue-400 shrink-0" aria-hidden="true" />
                                                )}
                                            </button>
                                        );
                                    })}
                                </div>
                                {websiteTouchedByUser &&
                                    websiteProvenance === 'candidate_confirmed' &&
                                    parsedWebsite.ok &&
                                    parsedWebsite.domain && (
                                        <p
                                            data-testid="company-candidate-selected-hint"
                                            className="text-xs text-primary dark:text-blue-300 font-medium"
                                        >
                                            {ci.candidateSelectedHint.replace('{domain}', parsedWebsite.domain)}
                                        </p>
                                    )}
                            </div>
                        )}

                        {/* Related saved employers sharing the entered domain */}
                        {relatedDomainCompanies.length > 0 && parsedWebsite.ok && parsedWebsite.domain && (
                            <div
                                data-testid="related-domain-notice"
                                className="rounded-lg border border-blue-200 dark:border-blue-800/60 bg-blue-50/80 dark:bg-blue-950/30 p-2.5 space-y-2"
                            >
                                {relatedDomainCompanies.map((related) => (
                                    <div key={related.id} className="flex flex-wrap items-center justify-between gap-2">
                                        <p className="text-xs text-blue-900 dark:text-blue-200 min-w-0 flex-1">
                                            {ci.relatedDomainNotice
                                                .replace('{company}', related.displayName)
                                                .replace('{domain}', parsedWebsite.domain!)}
                                        </p>
                                        <button
                                            type="button"
                                            data-testid={`use-related-company-${related.id}`}
                                            onClick={() => handleSelectSavedCompany(related)}
                                            className="inline-flex items-center gap-1.5 shrink-0 rounded-md border border-blue-300 dark:border-blue-700 bg-white dark:bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-blue-700 dark:text-blue-300 hover:bg-blue-100/60 dark:hover:bg-blue-900/40 transition-colors min-h-[36px]"
                                        >
                                            <CompanyLogo name={related.displayName} logoUrl={logoUrlsByCompanyId?.[related.id]} size="sm" />
                                            <span>{ci.useRelatedCompany.replace('{company}', related.displayName)}</span>
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}

                        {/* Scope notice before saving */}
                        {scopeNoticeText && (
                            <div
                                data-testid="company-scope-notice"
                                className="rounded-md bg-white dark:bg-slate-900/70 border border-gray-200 dark:border-slate-700 px-2.5 py-2 text-xs text-gray-700 dark:text-gray-300"
                            >
                                {scopeNoticeText}
                            </div>
                        )}

                        {/* Separate employer control */}
                        {canOfferSeparate && (
                            <div className="flex items-center justify-between gap-2 pt-0.5">
                                <button
                                    type="button"
                                    data-testid="separate-company-button"
                                    onClick={handleToggleSeparate}
                                    className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors min-h-[36px] ${
                                        separateCompany
                                            ? 'border-primary/40 bg-primary/10 text-primary dark:text-blue-300 dark:border-blue-500/40'
                                            : 'border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-900 text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-slate-700'
                                    }`}
                                >
                                    <Split className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                                    <span>
                                        {separateCompany ? ci.cancelSeparateAction : ci.separateAction}
                                    </span>
                                </button>
                            </div>
                        )}

                        {/* Inline save/conflict error with logo-only retry */}
                        {identitySaveError && (
                            <div
                                role="alert"
                                data-testid="company-identity-save-error"
                                className="rounded-lg border border-red-200 dark:border-red-800/70 bg-red-50 dark:bg-red-950/30 px-3 py-2 text-xs text-red-700 dark:text-red-300 space-y-2"
                            >
                                <div>{identitySaveError}</div>
                                {logoUploadFailed && stagedUpload && baselineJob.id && !jobFieldsDirty && !websiteChanged && (
                                    <button
                                        type="button"
                                        disabled={saving}
                                        data-testid="company-logo-retry-upload-button"
                                        onClick={() => {
                                            void handleRetryLogoUpload();
                                        }}
                                        className="inline-flex items-center gap-1.5 min-h-9 rounded-md border border-red-300 dark:border-red-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-red-800 dark:text-red-200 hover:bg-red-100/70 dark:hover:bg-red-900/40 disabled:opacity-50 transition-colors"
                                    >
                                        <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${retryingUpload ? 'animate-spin' : ''}`} aria-hidden="true" />
                                        <span>{retryingUpload ? ci.retryingUploadAction : ci.retryUploadAction}</span>
                                    </button>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    };

    const renderInput = (key: 'position' | 'location' | 'salary') => {
        const required = key === 'position';
        const label = required ? t.board.placeholders[key] : t.board.labels[key];
        const example = required ? t.board.placeholders[`${key}Example`] : t.board.placeholders[key];
        return (
            <div className={key === 'location' ? '' : 'col-span-2'}>
                <label htmlFor={`job-${key}`} className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">
                    {label}{required && <span aria-hidden="true">*</span>}
                </label>
                <input
                    id={`job-${key}`}
                    readOnly={saving}
                    required={required}
                    placeholder={example}
                    className="w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none transition-all"
                    value={formData[key] || ''}
                    onChange={(e) => setFormData({ ...formData, [key]: e.target.value })}
                />
            </div>
        );
    };

    const renderSelect = (
        label: string,
        value: string,
        onChange: (value: string) => void,
        options: { value: string; label: string }[]
    ) => {
        if (mode !== 'edit') {
            return null;
        }
        return (
            <div>
                <label htmlFor="job-status" className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">{label}</label>
                <select
                    id="job-status"
                    disabled={saving}
                    className="w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                >
                    {options.map((opt) => (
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
                <textarea
                    id="job-notes"
                    readOnly={saving}
                    placeholder={placeholder}
                    className="w-full p-2 border border-gray-200 dark:border-slate-600 bg-white dark:bg-slate-800 dark:text-white rounded-lg text-sm focus:ring-2 focus:ring-primary/50 focus:border-transparent outline-none transition-all min-h-[80px]"
                    value={value}
                    onChange={(e) => onChange(e.target.value)}
                />
            </div>
        );
    };

    return (
        <div
            onMouseDown={(event) => {
                // Keep the active field as the return target for the discard dialog.
                if (event.target === event.currentTarget) event.preventDefault();
            }}
            onClick={(event) => {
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
                                <div className="col-span-2">
                                    <div className="block text-xs font-semibold text-gray-500 dark:text-gray-400 mb-1">
                                        {t.board.placeholders.company}
                                    </div>
                                    {displayedCompanyName?.trim() ? (
                                        <div className="p-2 rounded-lg bg-gray-50 dark:bg-slate-700/50 flex items-center gap-3 min-w-0">
                                            <JobCompanyLogo
                                                job={{ id: baselineJob.id ?? '', company: displayedCompanyName }}
                                                size="md"
                                            />
                                            <div className="min-w-0 flex-1">
                                                <div className="text-sm text-gray-800 dark:text-gray-200 break-words font-medium">
                                                    {displayedCompanyName}
                                                </div>
                                                {initialCompany?.websiteDomain &&
                                                    isConfirmedDomainProvenance(initialCompany.domainProvenance) && (
                                                        <div
                                                            data-testid="job-modal-view-company-domain"
                                                            className="text-xs text-gray-500 dark:text-gray-400 truncate"
                                                        >
                                                            {initialCompany.websiteDomain}
                                                        </div>
                                                    )}
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="text-sm text-gray-800 dark:text-gray-200">—</div>
                                    )}
                                </div>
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
                                                {rounds.map((round) => (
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
                                    {renderCompanyFieldEdit()}
                                    {renderCompanyIdentitySection()}
                                    {renderInput('position')}
                                    {renderSelect(
                                        t.board.labels.status,
                                        currentStatus,
                                        (val) => setFormData({ ...formData, status: val as ApplicationStatus }),
                                        columns.map((status) => ({ value: status, label: t.board.status[status] }))
                                    )}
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
                                                onChange={(e) => setFormData({ ...formData, link: e.target.value })}
                                            />
                                            {formData.link && (
                                                <a aria-label={t.board.labels.link} href={ensureAbsoluteUrl(formData.link)} target="_blank" rel="noopener noreferrer" className="p-2 bg-gray-100 dark:bg-slate-700 rounded-lg text-gray-600 dark:text-gray-300 hover:text-primary dark:hover:text-blue-400 hover:bg-primary/10 dark:hover:bg-primary/20 border border-gray-200 dark:border-slate-600">
                                                    <ExternalLink className="w-5 h-5" />
                                                </a>
                                            )}
                                        </div>
                                    </div>
                                    {renderTextarea(
                                        t.board.labels.notes,
                                        formData.notes || '',
                                        (val) => setFormData({ ...formData, notes: val }),
                                        t.board.placeholders.notes
                                    )}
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

                                                {rounds.map((round) => (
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
