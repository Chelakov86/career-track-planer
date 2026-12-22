import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { fetchAllRows } from '../lib/fetchAllRows';
import { isConfirmedDomainProvenance } from '../lib/companyDomain';
import { normalizeCompanyName } from '../lib/companyMonogram';
import { findJobsNeedingCompanyRepair, resolveJobCompanyIdentity } from '../lib/companyIdentity';
import { supabase } from '../lib/supabase';
import type { PersistedJobsSnapshot } from './useJobs';
import {
  AssociateJobCompanyParams,
  AssociateJobCompanyResult,
  Company,
  CompanyDomainProvenance,
  CompanyLogoCandidate,
  CompanyLogoMode,
  CompanyLogoPreferenceStatus,
  CompanyLogoProvider,
  CompanyLogoResolutionState,
  CompanyReviewState,
  ForgetCompanyResult,
  JobApplication,
  JobCompanyAssociation,
  JobCompanyAssociationSource,
  ResolvedCompanyLogoPatch,
  ResolvedJobCompany,
  SaveCompanyLogoModeParams,
  UpdateCompanyWebsiteParams,
  UnusedCompany,
  UploadCompanyLogoParams,
  User,
} from '../types';

interface DbCompanyRow {
  id: string;
  user_id: string;
  display_name: string;
  normalized_name: string;
  website_domain: string | null;
  domain_provenance: CompanyDomainProvenance | null;
  logo_mode: CompanyLogoMode;
  logo_provider: CompanyLogoProvider | null;
  logo_object_path: string | null;
  logo_verified_at: string | null;
  review_state: CompanyReviewState;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface DbCompanyLogoPreferenceRow {
  user_id: string;
  automatic_lookup_enabled: boolean;
  revision: number;
}

interface DbCompanyLogoStateRow {
  company_id: string;
  outcome: 'ambiguous' | 'missing';
  candidates: unknown;
}

function sanitizeClientLogoCandidates(raw: unknown): CompanyLogoCandidate[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: CompanyLogoCandidate[] = [];
  for (const item of raw) {
    if (result.length >= 5) break;
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    const domain = typeof rec.domain === 'string' ? rec.domain.trim().toLowerCase() : '';
    if (!name || !domain || seen.has(domain)) continue;
    seen.add(domain);
    result.push({ name, domain });
  }
  return result;
}

interface DbJobCompanyRow {
  job_id: string;
  user_id: string;
  company_id: string;
  normalized_company_name_snapshot: string;
  association_source: JobCompanyAssociationSource;
  needs_review: boolean;
  domain_hint: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface DbAssociateRpcRow {
  job_id: string;
  company_id: string;
  company_display_name: string;
  company_normalized_name: string;
  company_website_domain: string | null;
  company_domain_provenance: CompanyDomainProvenance | null;
  company_logo_mode: CompanyLogoMode;
  company_review_state: CompanyReviewState;
  company_revision: number;
  association_source: JobCompanyAssociationSource;
  normalized_company_name_snapshot: string;
  needs_review: boolean;
  domain_hint: string | null;
  association_revision: number;
  created_company: boolean;
}

interface DbUpdateCompanyWebsiteRpcRow {
  id: string;
  display_name: string;
  normalized_name: string;
  website_domain: string | null;
  domain_provenance: CompanyDomainProvenance | null;
  logo_mode: CompanyLogoMode;
  review_state: CompanyReviewState;
  revision: number;
  created_at: string;
  updated_at: string;
}

const COMPANY_SELECT_COLUMNS =
  'id, user_id, display_name, normalized_name, website_domain, domain_provenance, logo_mode, logo_provider, logo_object_path, logo_verified_at, review_state, revision, created_at, updated_at';

const JOB_COMPANY_SELECT_COLUMNS =
  'job_id, user_id, company_id, normalized_company_name_snapshot, association_source, needs_review, domain_hint, revision, created_at, updated_at';

const mapDbCompany = (row: DbCompanyRow): Company => ({
  id: row.id,
  displayName: row.display_name,
  normalizedName: row.normalized_name,
  websiteDomain: row.website_domain ?? null,
  domainProvenance: row.domain_provenance ?? null,
  logoMode: row.logo_mode,
  logoProvider: row.logo_provider ?? null,
  logoObjectPath: row.logo_object_path ?? null,
  logoVerifiedAt: row.logo_verified_at ?? null,
  reviewState: row.review_state,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapDbAssociation = (row: DbJobCompanyRow): JobCompanyAssociation => ({
  jobId: row.job_id,
  companyId: row.company_id,
  normalizedCompanyNameSnapshot: row.normalized_company_name_snapshot,
  associationSource: row.association_source,
  needsReview: row.needs_review,
  domainHint: row.domain_hint ?? null,
  revision: row.revision,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

interface CompaniesFetchResult {
  companiesById: Record<string, Company>;
  associationsByJobId: Record<string, JobCompanyAssociation>;
  companyLogoStatesByCompanyId: Record<string, CompanyLogoResolutionState>;
  preferenceStatus: Exclude<CompanyLogoPreferenceStatus, 'loading'>;
  preferenceRevision: number | null;
}

export interface UseCompaniesOptions {
  jobs?: JobApplication[];
  persistedJobsSnapshot?: PersistedJobsSnapshot | null;
  jobsSnapshotFailed?: boolean;
}

export const useCompanies = (user: User | null, options: UseCompaniesOptions = {}) => {
  const userId = user?.id ?? null;
  const { jobs, persistedJobsSnapshot = null, jobsSnapshotFailed = false } = options;

  const [companiesById, setCompaniesById] = useState<Record<string, Company>>({});
  const [associationsByJobId, setAssociationsByJobId] = useState<Record<string, JobCompanyAssociation>>({});
  const [companyLogoStatesByCompanyId, setCompanyLogoStatesByCompanyId] = useState<
    Record<string, CompanyLogoResolutionState>
  >({});
  const [logoPreferenceStatus, setLogoPreferenceStatus] = useState<CompanyLogoPreferenceStatus>('loading');
  const [logoPreferenceRevision, setLogoPreferenceRevision] = useState<number | null>(null);
  const [preferenceSavingOwner, setPreferenceSavingOwner] = useState<string | null>(null);
  const preferenceWrite = useRef<string | null>(null);
  const controlsChannel = useRef<BroadcastChannel | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [hasCompleteSnapshot, setHasCompleteSnapshot] = useState(false);
  const [stateOwnerId, setStateOwnerId] = useState<string | null>(null);
  const [completeSnapshotOwnerId, setCompleteSnapshotOwnerId] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [snapshotGeneration, setSnapshotGeneration] = useState(0);
  const [unusedCompaniesVersion, setUnusedCompaniesVersion] = useState(0);

  const lastUserIdRef = useRef<string | null>(null);
  const activeUserIdRef = useRef<string | null>(userId);
  activeUserIdRef.current = userId;
  const isMountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const mutationVersion = useRef(0);
  const forgottenCompanyIds = useRef(new Set<string>());
  const repairRunIdRef = useRef(0);
  const perJobRequestSeqRef = useRef<Map<string, number>>(new Map());
  const explicitInFlightJobsRef = useRef<Set<string>>(new Set());
  const repairCycleKeyRef = useRef<string>('');
  const repairAttemptedKeysRef = useRef<Set<string>>(new Set());
  const companiesByIdRef = useRef<Record<string, Company>>(companiesById);
  companiesByIdRef.current = companiesById;
  const associationsByJobIdRef = useRef<Record<string, JobCompanyAssociation>>(associationsByJobId);
  associationsByJobIdRef.current = associationsByJobId;

  const hasTrackedJobsRef = useRef(false);
  const latestJobsByIdRef = useRef<Map<string, JobApplication>>(new Map());
  if (jobs !== undefined) {
    hasTrackedJobsRef.current = true;
    const nextMap = new Map<string, JobApplication>();
    for (const job of jobs) {
      nextMap.set(job.id, job);
    }
    latestJobsByIdRef.current = nextMap;
  } else {
    hasTrackedJobsRef.current = false;
    latestJobsByIdRef.current = new Map();
  }

  const inFlightRef = useRef<{
    userId: string;
    promise: Promise<CompaniesFetchResult | null>;
  } | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadCompaniesData = useCallback(
    (targetUserId: string, force: boolean): Promise<CompaniesFetchResult | null> => {
      if (!force && inFlightRef.current?.userId === targetUserId) {
        return inFlightRef.current.promise;
      }

      const promise = (async (): Promise<CompaniesFetchResult | null> => {
        try {
          const readPreference = async (): Promise<{
            status: Exclude<CompanyLogoPreferenceStatus, 'loading'>;
            revision: number | null;
          }> => {
            try {
              const { data, error } = await supabase
                .from('company_logo_preferences')
                .select('user_id, automatic_lookup_enabled, revision')
                .eq('user_id', targetUserId)
                .maybeSingle();

              if (error) {
                return { status: 'unreadable', revision: null };
              }

              const row = data as DbCompanyLogoPreferenceRow | null;
              if (!row) {
                // Successfully read absent preference defaults ON.
                return { status: 'enabled', revision: 0 };
              }

              if (typeof row.automatic_lookup_enabled !== 'boolean' || !Number.isInteger(row.revision)) {
                return { status: 'unreadable', revision: null };
              }
              return { status: row.automatic_lookup_enabled ? 'enabled' : 'disabled', revision: row.revision };
            } catch {
              return { status: 'unreadable', revision: null };
            }
          };

          const readLogoStates = async (): Promise<Record<string, CompanyLogoResolutionState>> => {
            try {
              const { data, error } = await supabase.rpc('list_company_logo_states');
              if (error || !Array.isArray(data)) {
                return {};
              }
              const nextStates: Record<string, CompanyLogoResolutionState> = {};
              for (const row of data as DbCompanyLogoStateRow[]) {
                if (!row || typeof row.company_id !== 'string') continue;
                if (row.outcome !== 'ambiguous' && row.outcome !== 'missing') continue;
                nextStates[row.company_id] = {
                  outcome: row.outcome,
                  candidates: row.outcome === 'ambiguous' ? sanitizeClientLogoCandidates(row.candidates) : [],
                };
              }
              return nextStates;
            } catch {
              return {};
            }
          };

          const [companyRows, associationRows, preference, logoStates] = await Promise.all([
            fetchAllRows<DbCompanyRow>((from, to) =>
              supabase
                .from('companies')
                .select(COMPANY_SELECT_COLUMNS, { count: 'exact' })
                .eq('user_id', targetUserId)
                .order('id', { ascending: true })
                .range(from, to)
            ),
            fetchAllRows<DbJobCompanyRow>(
              (from, to) =>
                supabase
                  .from('job_companies')
                  .select(JOB_COMPANY_SELECT_COLUMNS, { count: 'exact' })
                  .eq('user_id', targetUserId)
                  .order('job_id', { ascending: true })
                  .range(from, to),
              (row) => row.job_id
            ),
            readPreference(),
            readLogoStates(),
          ]);

          const nextCompanies: Record<string, Company> = {};
          for (const row of companyRows) {
            const mapped = mapDbCompany(row);
            nextCompanies[mapped.id] = mapped;
          }

          const nextAssociations: Record<string, JobCompanyAssociation> = {};
          for (const row of associationRows) {
            const mapped = mapDbAssociation(row);
            nextAssociations[mapped.jobId] = mapped;
          }

          return {
            companiesById: nextCompanies,
            associationsByJobId: nextAssociations,
            companyLogoStatesByCompanyId: logoStates,
            preferenceStatus: preference.status,
            preferenceRevision: preference.revision,
          };
        } catch (error) {
          // Keep company metadata failures separate from jobs and Event Log errors.
          console.error('Error fetching companies:', error);
          return null;
        }
      })().finally(() => {
        if (inFlightRef.current?.promise === promise) {
          inFlightRef.current = null;
        }
      });

      inFlightRef.current = { userId: targetUserId, promise };
      return promise;
    },
    []
  );

  const fetchCompanies = useCallback(
    async (targetUserId: string, fetchOptions: { force?: boolean; silent?: boolean } = {}) => {
      if (!isMountedRef.current || activeUserIdRef.current !== targetUserId) {
        return;
      }
      const { force = false, silent = false } = fetchOptions;
      const requestId = ++requestIdRef.current;

      setUnusedCompaniesVersion(version => version + 1);
      setIsRefreshing(true);
      if (!silent) {
        setLoading(true);
      }

      // A save or deletion can commit between the two reads. Refresh the whole
      // snapshot so we also retain unrelated links from an interrupted initial load.
      let version: number;
      let result: CompaniesFetchResult | null;
      let attempt = 0;
      do {
        version = mutationVersion.current;
        result = await loadCompaniesData(targetUserId, force || attempt > 0);
        attempt += 1;
        if (!isMountedRef.current || requestIdRef.current !== requestId || activeUserIdRef.current !== targetUserId) {
          return;
        }
      } while (version !== mutationVersion.current);

      if (!result) {
        // Incomplete or failed pages cannot justify creating, merging, or forgetting records.
        setLoadFailed(true);
        setHasCompleteSnapshot(false);
        setCompleteSnapshotOwnerId(null);
        setStateOwnerId(targetUserId);
        setLogoPreferenceStatus('unreadable');
        setLogoPreferenceRevision(null);
      } else {
        setLoadFailed(false);
        setHasCompleteSnapshot(true);
        setStateOwnerId(targetUserId);
        setCompleteSnapshotOwnerId(targetUserId);
        setCompaniesById(result.companiesById);
        setAssociationsByJobId(result.associationsByJobId);
        setCompanyLogoStatesByCompanyId(result.companyLogoStatesByCompanyId);
        setLogoPreferenceStatus(result.preferenceStatus);
        setLogoPreferenceRevision(result.preferenceRevision);
        setSnapshotGeneration((prev) => prev + 1);
      }
      setIsRefreshing(false);
      setLoading(false);
    },
    [loadCompaniesData]
  );

  // Fetch account-scoped companies & associations, resetting completely on sign-out or account change.
  useEffect(() => {
    if (lastUserIdRef.current !== userId) {
      lastUserIdRef.current = userId;
      inFlightRef.current = null;
      requestIdRef.current += 1;
      repairRunIdRef.current += 1;
      perJobRequestSeqRef.current.clear();
      explicitInFlightJobsRef.current.clear();
      forgottenCompanyIds.current.clear();
      repairCycleKeyRef.current = '';
      repairAttemptedKeysRef.current.clear();
      companiesByIdRef.current = {};
      associationsByJobIdRef.current = {};
      setCompaniesById({});
      setAssociationsByJobId({});
      setCompanyLogoStatesByCompanyId({});
      setLogoPreferenceStatus('loading');
      setLogoPreferenceRevision(null);
      setLoadFailed(false);
      setHasCompleteSnapshot(false);
      setStateOwnerId(null);
      setCompleteSnapshotOwnerId(null);
      setIsRefreshing(false);
      setSnapshotGeneration(0);
      setLoading(false);
    }

    if (!userId) {
      return;
    }

    void fetchCompanies(userId);

    return () => {
      requestIdRef.current += 1;
    };
  }, [userId, fetchCompanies]);

  // Refresh company metadata silently on tab visibility return.
  useEffect(() => {
    if (!userId) return;

    let lastHandledEvent: Event | null = null;
    const handleVisibilityChange = (event: Event) => {
      if (event === lastHandledEvent) return;
      lastHandledEvent = event;
      if (document.visibilityState === 'visible') {
        void fetchCompanies(userId, { force: true, silent: true });
      }
    };

    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [userId, fetchCompanies]);

  const refetchCompanies = useCallback(async () => {
    if (userId) {
      await fetchCompanies(userId, { force: true, silent: true });
    }
  }, [userId, fetchCompanies]);

  const removeForgottenCompany = useCallback((companyId: string) => {
    forgottenCompanyIds.current.add(companyId);
    mutationVersion.current += 1;
    setUnusedCompaniesVersion(version => version + 1);
    // Drop the ref immediately so late resolution messages cannot restore metadata.
    const currentCompanies = { ...companiesByIdRef.current };
    delete currentCompanies[companyId];
    companiesByIdRef.current = currentCompanies;
    setCompaniesById(prev => {
      const next = { ...prev };
      delete next[companyId];
      return next;
    });
    setCompanyLogoStatesByCompanyId(prev => {
      const next = { ...prev };
      delete next[companyId];
      return next;
    });
    setAssociationsByJobId(prev => Object.fromEntries(
      Object.entries<JobCompanyAssociation>(prev).filter(([, association]) => association.companyId !== companyId)
    ));
  }, []);

  useEffect(() => {
    if (!userId || typeof BroadcastChannel === 'undefined') return;
    let channel: BroadcastChannel;
    try {
      channel = new BroadcastChannel('career_track_company_controls');
    } catch {
      return;
    }
    controlsChannel.current = channel;
    channel.onmessage = ({ data }) => {
      if (data?.userId !== userId || activeUserIdRef.current !== userId) return;
      if (data.type === 'preference') setLogoPreferenceStatus('loading');
      if (data.type === 'forget' && typeof data.companyId === 'string') {
        removeForgottenCompany(data.companyId);
      }
      void refetchCompanies();
    };
    return () => {
      controlsChannel.current = null;
      channel.close();
    };
  }, [refetchCompanies, removeForgottenCompany, userId]);

  const loadUnusedCompanies = useCallback(async (): Promise<UnusedCompany[]> => {
    if (!userId || activeUserIdRef.current !== userId) throw new Error('User is not authenticated');
    const rows = await fetchAllRows<Pick<DbCompanyRow, 'id' | 'display_name' | 'revision'>>((from, to) =>
      supabase.rpc('list_unused_companies', {}, { count: 'exact' }).order('id').range(from, to)
    );
    if (activeUserIdRef.current !== userId) throw new Error('Account changed');
    return rows.filter(row => !forgottenCompanyIds.current.has(row.id))
      .map(row => ({ id: row.id, displayName: row.display_name, revision: row.revision }))
      .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
  }, [userId]);

  const forgetCompany = useCallback(async (company: UnusedCompany): Promise<ForgetCompanyResult> => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!userId || session?.user.id !== userId || activeUserIdRef.current !== userId) return 'error';
      const response = await fetch('/api/company-logos/forget', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        body: JSON.stringify({ companyId: company.id, expectedRevision: company.revision }),
      });
      const missing = response.status === 404 &&
        (await response.json().catch(() => null))?.code === 'company_not_found';
      if (!isMountedRef.current || activeUserIdRef.current !== userId) return 'error';
      if (response.status === 204 || missing) {
        removeForgottenCompany(company.id);
        controlsChannel.current?.postMessage({ userId, type: 'forget', companyId: company.id });
      }
      if (response.status === 204) return 'forgotten';
      if (missing || response.status === 409) {
        void refetchCompanies();
        return 'changed';
      }
    } catch {
      return 'error';
    }
    return 'error';
  }, [refetchCompanies, removeForgottenCompany, userId]);

  const setCompanyLogoPreference = async (enabled: boolean) => {
    if (!userId || stateOwnerId !== userId || logoPreferenceRevision === null ||
        activeUserIdRef.current !== userId || preferenceWrite.current === userId) return false;
    preferenceWrite.current = userId;
    setPreferenceSavingOwner(userId);
    try {
      const { error } = await supabase.rpc('set_company_logo_preference', {
        p_expected_user_id: userId,
        p_enabled: enabled,
        p_expected_revision: logoPreferenceRevision,
      });
      if (activeUserIdRef.current !== userId) return false;
      if (!error) {
        mutationVersion.current += 1;
        controlsChannel.current?.postMessage({ userId, type: 'preference' });
      }
      return !error;
    } catch {
      return false;
    } finally {
      if (activeUserIdRef.current === userId) {
        await refetchCompanies();
      }
      if (preferenceWrite.current === userId) preferenceWrite.current = null;
      setPreferenceSavingOwner(owner => owner === userId ? null : owner);
    }
  };

  const saveCompanyLogoMode = useCallback(async (params: SaveCompanyLogoModeParams) => {
    const ownerId = activeUserIdRef.current;
    const { data: { session } } = await supabase.auth.getSession();
    if (!ownerId || params.expectedOwnerId !== ownerId || session?.user.id !== ownerId ||
        activeUserIdRef.current !== ownerId) {
      throw new Error('User is not authenticated');
    }
    const { companyId, mode, expectedRevision, jobId, expectedAssociationRevision } = params;
    const response = await fetch('/api/company-logos/save', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
      body: JSON.stringify({ companyId, mode, expectedRevision, jobId, expectedAssociationRevision }),
    });
    const payload = await response.json();
    if (!response.ok || payload.company?.id !== companyId || payload.company.user_id !== ownerId) {
      throw new Error(payload.code ?? 'company_logo_mode_save_failed');
    }
    if (isMountedRef.current && activeUserIdRef.current === ownerId &&
        !forgottenCompanyIds.current.has(companyId)) {
      const company = mapDbCompany(payload.company);
      mutationVersion.current += 1;
      setCompaniesById(prev => {
        if (prev[company.id]?.revision > company.revision) return prev;
        const next = { ...prev, [company.id]: company };
        companiesByIdRef.current = next;
        return next;
      });
      setCompanyLogoStatesByCompanyId(prev => {
        const next = { ...prev };
        delete next[company.id];
        return next;
      });
      controlsChannel.current?.postMessage({ userId: ownerId, type: 'mode' });
    }
  }, []);

  const uploadCompanyLogo = useCallback(async (params: UploadCompanyLogoParams): Promise<Company> => {
    const ownerId = activeUserIdRef.current;
    const { data: { session } } = await supabase.auth.getSession();
    if (!ownerId || params.expectedOwnerId !== ownerId || session?.user.id !== ownerId ||
        activeUserIdRef.current !== ownerId) {
      throw new Error('User is not authenticated');
    }
    const { companyId, file, expectedRevision, jobId, expectedAssociationRevision } = params;
    const formData = new FormData();
    formData.append('mode', 'uploaded');
    formData.append('companyId', companyId);
    formData.append('expectedRevision', String(expectedRevision));
    formData.append('jobId', jobId);
    formData.append('expectedAssociationRevision', String(expectedAssociationRevision));
    const filename = file instanceof File && file.name ? file.name : 'logo';
    formData.append('file', file, filename);

    const response = await fetch('/api/company-logos/save', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { Authorization: `Bearer ${session.access_token}` },
      body: formData,
    });
    const payload = await response.json().catch(() => ({} as Record<string, any>));
    if (!response.ok || payload.company?.id !== companyId || payload.company.user_id !== ownerId) {
      const code =
        typeof payload.code === 'string' && payload.code
          ? payload.code
          : response.status === 413
            ? 'image_too_large'
            : response.status === 415
              ? 'unsupported_format'
              : response.status === 429
                ? 'rate_limited'
                : response.status === 409
                  ? 'company_revision_conflict'
                  : 'upload_failed';
      const err = new Error(code) as Error & { code?: string; status?: number };
      err.code = code;
      err.status = response.status;
      throw err;
    }

    const company = mapDbCompany(payload.company as DbCompanyRow);
    if (isMountedRef.current && activeUserIdRef.current === ownerId &&
        !forgottenCompanyIds.current.has(company.id)) {
      mutationVersion.current += 1;
      setCompaniesById(prev => {
        if (prev[company.id]?.revision > company.revision) return prev;
        const next = { ...prev, [company.id]: company };
        companiesByIdRef.current = next;
        return next;
      });
      setCompanyLogoStatesByCompanyId(prev => {
        if (!(company.id in prev)) return prev;
        const next = { ...prev };
        delete next[company.id];
        return next;
      });
      controlsChannel.current?.postMessage({ userId: ownerId, type: 'upload' });
    }
    return company;
  }, []);

  const runAssociation = useCallback(
    async (
      params: AssociateJobCompanyParams,
      runOptions: { isRepair?: boolean } = {}
    ): Promise<AssociateJobCompanyResult | null> => {
      const { isRepair = false } = runOptions;
      const ownerId = activeUserIdRef.current;
      if (!ownerId || (params.expectedOwnerId && params.expectedOwnerId !== ownerId)) {
        if (isRepair) return null;
        throw new Error('User is not authenticated');
      }

      const expectedNorm = normalizeCompanyName(params.expectedCompanyName);
      const seq = (perJobRequestSeqRef.current.get(params.jobId) ?? 0) + 1;
      perJobRequestSeqRef.current.set(params.jobId, seq);

      if (!isRepair) {
        explicitInFlightJobsRef.current.add(params.jobId);
      }

      try {
        const { data, error } = await supabase.rpc('associate_job_company', {
          p_job_id: params.jobId,
          p_expected_company_name: params.expectedCompanyName,
          p_mode: params.mode ?? 'automatic',
          p_selected_company_id: params.selectedCompanyId ?? null,
          p_domain_hint: params.domainHint ?? null,
          p_expected_association_revision: params.expectedAssociationRevision ?? null,
          p_expected_company_revision: params.expectedCompanyRevision ?? null,
        });

        if (error) {
          console.error('Error associating job company:', error);
          if (isRepair) return null;
          throw new Error(error.message);
        }

        const row = (Array.isArray(data) ? data[0] : data) as DbAssociateRpcRow | null | undefined;
        if (!row || !row.company_id || !row.job_id) {
          if (isRepair) return null;
          throw new Error('Empty association response');
        }

        const nowIso = new Date().toISOString();
        const company: Company = {
          id: row.company_id,
          displayName: row.company_display_name,
          normalizedName: row.company_normalized_name,
          websiteDomain: row.company_website_domain ?? null,
          domainProvenance: row.company_domain_provenance ?? null,
          logoMode: row.company_logo_mode,
          reviewState: row.company_review_state,
          revision: row.company_revision,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        const association: JobCompanyAssociation = {
          jobId: row.job_id,
          companyId: row.company_id,
          normalizedCompanyNameSnapshot: row.normalized_company_name_snapshot,
          associationSource: row.association_source,
          needsReview: row.needs_review,
          domainHint: row.domain_hint ?? null,
          revision: row.association_revision,
          createdAt: nowIso,
          updatedAt: nowIso,
        };

        // Ignore stale results if unmounted, signed out, account switched,
        // superseded by a newer association call, or invalidated by a newer edit/delete.
        const isCurrentAccount = isMountedRef.current && activeUserIdRef.current === ownerId;
        const isLatestJobRequest = perJobRequestSeqRef.current.get(params.jobId) === seq;
        let matchesCurrentJob = true;
        if (hasTrackedJobsRef.current) {
          const currentJob = latestJobsByIdRef.current.get(params.jobId);
          if (!currentJob) {
            matchesCurrentJob = !isRepair;
          } else if (normalizeCompanyName(currentJob.company) !== expectedNorm) {
            matchesCurrentJob = false;
          }
        }

        if (isCurrentAccount && isLatestJobRequest && matchesCurrentJob &&
            !forgottenCompanyIds.current.has(company.id)) {
          mutationVersion.current += 1;
          if (associationsByJobIdRef.current[association.jobId]?.companyId !== association.companyId) {
            setUnusedCompaniesVersion(version => version + 1);
            controlsChannel.current?.postMessage({ userId: ownerId, type: 'association' });
          }
          setStateOwnerId(ownerId);
          setCompaniesById((prev) => {
            const existing = prev[company.id];
            if (existing && existing.revision >= company.revision) return prev;
            return {
              ...prev,
              [company.id]: {
                ...company,
                logoProvider: existing?.logoProvider ?? null,
                logoObjectPath: existing?.logoObjectPath ?? null,
                logoVerifiedAt: existing?.logoVerifiedAt ?? null,
                createdAt: existing?.createdAt ?? company.createdAt,
              },
            };
          });
          setAssociationsByJobId((prev) => {
            const existing = prev[association.jobId];
            if (existing && existing.revision >= association.revision) return prev;
            return {
              ...prev,
              [association.jobId]: { ...association, createdAt: existing?.createdAt ?? association.createdAt },
            };
          });
        }

        return {
          jobId: row.job_id,
          company,
          association,
          createdCompany: Boolean(row.created_company),
        };
      } finally {
        if (!isRepair) {
          explicitInFlightJobsRef.current.delete(params.jobId);
        }
      }
    },
    []
  );

  const associateJobCompany = useCallback(
    async (params: AssociateJobCompanyParams): Promise<AssociateJobCompanyResult> => {
      const result = await runAssociation(params, { isRepair: false });
      if (!result) {
        throw new Error('Empty association response');
      }
      return result;
    },
    [runAssociation]
  );

  const updateCompanyWebsite = useCallback(
    async (params: UpdateCompanyWebsiteParams): Promise<Company> => {
      const ownerId = activeUserIdRef.current;
      if (!ownerId || (params.expectedOwnerId && params.expectedOwnerId !== ownerId)) {
        throw new Error('User is not authenticated');
      }

      const { data, error } = await supabase.rpc('update_company_website', {
        p_company_id: params.companyId,
        p_website_domain: params.websiteDomain ?? null,
        p_expected_revision: params.expectedRevision,
        p_job_id: params.jobId ?? null,
        p_expected_association_revision: params.expectedAssociationRevision ?? null,
        p_domain_provenance: params.domainProvenance ?? 'user_confirmed',
      });

      if (error) {
        console.error('Error updating company website:', error);
        throw new Error(error.message);
      }

      const row = (Array.isArray(data) ? data[0] : data) as DbUpdateCompanyWebsiteRpcRow | null | undefined;
      if (!row || !row.id) {
        throw new Error('Empty company update response');
      }

      const updated: Company = {
        id: row.id,
        displayName: row.display_name,
        normalizedName: row.normalized_name,
        websiteDomain: row.website_domain ?? null,
        domainProvenance: row.domain_provenance ?? null,
        logoMode: row.logo_mode,
        reviewState: row.review_state,
        revision: row.revision,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      };

      if (isMountedRef.current && activeUserIdRef.current === ownerId &&
          !forgottenCompanyIds.current.has(updated.id)) {
        mutationVersion.current += 1;
        setStateOwnerId(ownerId);
        setCompaniesById((prev) => {
          const existing = prev[updated.id];
          if (existing && existing.revision > updated.revision) return prev;
          const domainChanged = existing ? existing.websiteDomain !== updated.websiteDomain : false;
          const clearProviderLogo = domainChanged && updated.logoMode === 'automatic';
          const next = {
            ...prev,
            [updated.id]: {
              ...updated,
              logoProvider: clearProviderLogo ? null : existing?.logoProvider ?? null,
              logoObjectPath: clearProviderLogo ? null : existing?.logoObjectPath ?? null,
              logoVerifiedAt: clearProviderLogo ? null : existing?.logoVerifiedAt ?? null,
              createdAt: existing?.createdAt ?? updated.createdAt,
            },
          };
          companiesByIdRef.current = next;
          return next;
        });
        setAssociationsByJobId((prev) => {
          let changed = false;
          const next: Record<string, JobCompanyAssociation> = {};
          for (const [jobId, assoc] of Object.entries<JobCompanyAssociation>(prev)) {
            if (assoc.companyId === updated.id && assoc.domainHint !== null) {
              changed = true;
              next[jobId] = { ...assoc, domainHint: null };
            } else {
              next[jobId] = assoc;
            }
          }
          return changed ? next : prev;
        });
        setCompanyLogoStatesByCompanyId((prev) => {
          if (!(updated.id in prev)) return prev;
          const next = { ...prev };
          delete next[updated.id];
          return next;
        });
      }

      return updated;
    },
    []
  );

  // On load and tab return, repair missing links or stale snapshots once both
  // persisted jobs and complete paginated company snapshots match the active owner.
  useEffect(() => {
    if (
      !userId ||
      !persistedJobsSnapshot ||
      persistedJobsSnapshot.userId !== userId ||
      completeSnapshotOwnerId !== userId ||
      jobsSnapshotFailed ||
      !hasCompleteSnapshot ||
      loadFailed ||
      loading ||
      isRefreshing
    ) {
      return;
    }

    const cycleKey = `${persistedJobsSnapshot.version}:${snapshotGeneration}`;
    if (repairCycleKeyRef.current !== cycleKey) {
      repairCycleKeyRef.current = cycleKey;
      repairAttemptedKeysRef.current.clear();
    }

    const candidates = findJobsNeedingCompanyRepair(
      persistedJobsSnapshot.jobs,
      associationsByJobIdRef.current
    );
    if (candidates.length === 0) {
      return;
    }

    const ownerId = userId;
    const runId = ++repairRunIdRef.current;
    let cancelled = false;

    void (async () => {
      for (const candidate of candidates) {
        if (
          cancelled ||
          !isMountedRef.current ||
          activeUserIdRef.current !== ownerId ||
          repairRunIdRef.current !== runId
        ) {
          return;
        }

        const attemptKey = `${candidate.jobId}:${candidate.expectedNormalizedName}`;
        if (repairAttemptedKeysRef.current.has(attemptKey)) {
          continue;
        }
        if (explicitInFlightJobsRef.current.has(candidate.jobId)) {
          continue;
        }

        // Skip if the job was deleted or edited to another employer before its turn.
        if (hasTrackedJobsRef.current) {
          const currentJob = latestJobsByIdRef.current.get(candidate.jobId);
          if (!currentJob || normalizeCompanyName(currentJob.company) !== candidate.expectedNormalizedName) {
            continue;
          }
        }

        // Skip if already repaired with a matching snapshot in the meantime.
        const currentAssoc = associationsByJobIdRef.current[candidate.jobId];
        if (currentAssoc && currentAssoc.normalizedCompanyNameSnapshot === candidate.expectedNormalizedName) {
          continue;
        }

        repairAttemptedKeysRef.current.add(attemptKey);

        await runAssociation(
          {
            jobId: candidate.jobId,
            expectedCompanyName: candidate.expectedCompanyName,
            mode: 'automatic',
            expectedAssociationRevision: currentAssoc ? currentAssoc.revision : null,
          },
          { isRepair: true }
        );
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    userId,
    persistedJobsSnapshot,
    completeSnapshotOwnerId,
    jobsSnapshotFailed,
    hasCompleteSnapshot,
    loadFailed,
    loading,
    isRefreshing,
    snapshotGeneration,
    runAssociation,
  ]);

  const applyResolvedCompanyLogo = useCallback(
    (companyId: string, patch: ResolvedCompanyLogoPatch, expectedOwnerId?: string) => {
      const ownerId = activeUserIdRef.current;
      if (!ownerId || (expectedOwnerId && expectedOwnerId !== ownerId)) {
        return;
      }
      const currentExisting = companiesByIdRef.current[companyId];
      if (!currentExisting || currentExisting.logoMode !== 'automatic' || patch.revision < currentExisting.revision) {
        return;
      }
      mutationVersion.current += 1;
      setCompaniesById((prev) => {
        const existing = prev[companyId];
        if (!existing || existing.logoMode !== 'automatic') return prev;
        if (patch.revision < existing.revision) return prev;
        if (
          patch.revision === existing.revision &&
          existing.logoObjectPath === patch.logoObjectPath &&
          existing.logoVerifiedAt === patch.logoVerifiedAt
        ) {
          return prev;
        }
        const next = {
          ...prev,
          [companyId]: {
            ...existing,
            revision: patch.revision,
            logoObjectPath: patch.logoObjectPath,
            logoProvider: patch.logoProvider,
            logoVerifiedAt: patch.logoVerifiedAt,
            ...(patch.websiteDomain !== undefined ? { websiteDomain: patch.websiteDomain } : {}),
            ...(patch.domainProvenance !== undefined ? { domainProvenance: patch.domainProvenance } : {}),
            ...(patch.reviewState !== undefined ? { reviewState: patch.reviewState } : {}),
          },
        };
        companiesByIdRef.current = next;
        return next;
      });
      setCompanyLogoStatesByCompanyId((prev) => {
        if (!(companyId in prev)) return prev;
        const next = { ...prev };
        delete next[companyId];
        return next;
      });
    },
    []
  );

  const applyCompanyLogoResolutionState = useCallback(
    (
      companyId: string,
      state: CompanyLogoResolutionState,
      revision?: number,
      expectedOwnerId?: string
    ) => {
      const ownerId = activeUserIdRef.current;
      if (!ownerId || (expectedOwnerId && expectedOwnerId !== ownerId)) {
        return;
      }
      const currentExisting = companiesByIdRef.current[companyId];
      if (!currentExisting || currentExisting.logoMode !== 'automatic') {
        return;
      }
      if (typeof revision === 'number' && revision < currentExisting.revision) {
        return;
      }
      if (
        state.outcome === 'ambiguous' &&
        currentExisting.websiteDomain &&
        isConfirmedDomainProvenance(currentExisting.domainProvenance)
      ) {
        return;
      }
      mutationVersion.current += 1;
      setCompanyLogoStatesByCompanyId((prev) => ({
        ...prev,
        [companyId]: {
          outcome: state.outcome,
          candidates: state.outcome === 'ambiguous' ? sanitizeClientLogoCandidates(state.candidates) : [],
        },
      }));
      if (state.outcome === 'ambiguous') {
        setCompaniesById((prev) => {
          const existing = prev[companyId];
          if (!existing || existing.logoMode !== 'automatic') return prev;
          if (typeof revision === 'number' && revision < existing.revision) return prev;
          if (existing.websiteDomain && isConfirmedDomainProvenance(existing.domainProvenance)) {
            return prev;
          }
          const next = {
            ...prev,
            [companyId]: {
              ...existing,
              reviewState: 'ambiguous' as const,
              revision: typeof revision === 'number' ? Math.max(existing.revision, revision) : existing.revision,
            },
          };
          companiesByIdRef.current = next;
          return next;
        });
      }
    },
    []
  );

  const removeAssociationForJob = useCallback((jobId: string) => {
    mutationVersion.current += 1;
    setUnusedCompaniesVersion(version => version + 1);
    controlsChannel.current?.postMessage({ userId: activeUserIdRef.current, type: 'association' });
    perJobRequestSeqRef.current.set(jobId, (perJobRequestSeqRef.current.get(jobId) ?? 0) + 1);
    setAssociationsByJobId((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  }, []);

  const resolveCompanyForJob = useCallback(
    (job: JobApplication): ResolvedJobCompany => {
      if (!userId || stateOwnerId !== userId) {
        return {
          company: null,
          association: null,
          isStale: false,
          discoveryEligible: false,
        };
      }
      return resolveJobCompanyIdentity(
        job,
        companiesById,
        associationsByJobId,
        hasCompleteSnapshot && !loadFailed && completeSnapshotOwnerId === userId
      );
    },
    [userId, stateOwnerId, completeSnapshotOwnerId, associationsByJobId, companiesById, hasCompleteSnapshot, loadFailed]
  );

  const companies = useMemo(() => {
    if (!userId || stateOwnerId !== userId) return [] as Company[];
    return (Object.values(companiesById) as Company[]).sort(
      (a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id)
    );
  }, [userId, stateOwnerId, companiesById]);

  const companyUsageCounts = useMemo(() => {
    if (!userId || stateOwnerId !== userId) return {} as Record<string, number>;
    const counts: Record<string, number> = {};
    for (const assoc of Object.values(associationsByJobId) as JobCompanyAssociation[]) {
      counts[assoc.companyId] = (counts[assoc.companyId] ?? 0) + 1;
    }
    return counts;
  }, [userId, stateOwnerId, associationsByJobId]);

  return {
    companies,
    companiesById,
    associationsByJobId,
    companyLogoStatesByCompanyId,
    companyUsageCounts,
    logoPreferenceStatus: stateOwnerId !== userId || (userId && preferenceSavingOwner === userId)
      ? 'loading' as const : logoPreferenceStatus,
    logoPreferenceRevision: stateOwnerId === userId ? logoPreferenceRevision : null,
    loadUnusedCompanies,
    unusedCompaniesVersion,
    forgetCompany,
    setCompanyLogoPreference,
    saveCompanyLogoMode,
    uploadCompanyLogo,
    loading,
    loadFailed,
    hasCompleteSnapshot,
    resolveCompanyForJob,
    associateJobCompany,
    updateCompanyWebsite,
    applyResolvedCompanyLogo,
    applyCompanyLogoResolutionState,
    removeAssociationForJob,
    refetchCompanies,
  };
};
