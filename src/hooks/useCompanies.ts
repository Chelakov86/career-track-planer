import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchAllRows } from '../lib/fetchAllRows';
import { normalizeCompanyName } from '../lib/companyMonogram';
import { supabase } from '../lib/supabase';
import {
  AssociateJobCompanyParams,
  AssociateJobCompanyResult,
  Company,
  CompanyDomainProvenance,
  CompanyLogoMode,
  CompanyReviewState,
  JobApplication,
  JobCompanyAssociation,
  JobCompanyAssociationSource,
  ResolvedJobCompany,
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
  review_state: CompanyReviewState;
  revision: number;
  created_at: string;
  updated_at: string;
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

const COMPANY_SELECT_COLUMNS =
  'id, user_id, display_name, normalized_name, website_domain, domain_provenance, logo_mode, review_state, revision, created_at, updated_at';

const JOB_COMPANY_SELECT_COLUMNS =
  'job_id, user_id, company_id, normalized_company_name_snapshot, association_source, needs_review, domain_hint, revision, created_at, updated_at';

const mapDbCompany = (row: DbCompanyRow): Company => ({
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
}

export const useCompanies = (user: User | null) => {
  const userId = user?.id ?? null;
  const [companiesById, setCompaniesById] = useState<Record<string, Company>>({});
  const [associationsByJobId, setAssociationsByJobId] = useState<Record<string, JobCompanyAssociation>>({});
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);

  const lastUserIdRef = useRef<string | null>(null);
  const activeUserIdRef = useRef<string | null>(userId);
  activeUserIdRef.current = userId;
  const isMountedRef = useRef(true);
  const requestIdRef = useRef(0);
  const mutationVersion = useRef(0);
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
          const [companyRows, associationRows] = await Promise.all([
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
    async (targetUserId: string, options: { force?: boolean; silent?: boolean } = {}) => {
      const { force = false, silent = false } = options;
      const requestId = ++requestIdRef.current;

      if (!silent) {
        setLoading(true);
      }

      // A save or deletion can commit between the two reads. Refresh the whole
      // snapshot so we also retain unrelated links from an interrupted initial load.
      let version: number;
      let result: CompaniesFetchResult | null;
      do {
        version = mutationVersion.current;
        result = await loadCompaniesData(targetUserId, force);
        if (!isMountedRef.current || requestIdRef.current !== requestId || activeUserIdRef.current !== targetUserId) {
          return;
        }
      } while (version !== mutationVersion.current);

      if (!result) {
        setLoadFailed(true);
      } else {
        setLoadFailed(false);
        setCompaniesById(result.companiesById);
        setAssociationsByJobId(result.associationsByJobId);
      }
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
      setCompaniesById({});
      setAssociationsByJobId({});
      setLoadFailed(false);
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

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void fetchCompanies(userId, { force: true, silent: true });
      }
    };

    window.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      window.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [userId, fetchCompanies]);

  const refetchCompanies = useCallback(async () => {
    if (userId) {
      await fetchCompanies(userId, { force: true, silent: true });
    }
  }, [userId, fetchCompanies]);

  const associateJobCompany = useCallback(
    async (params: AssociateJobCompanyParams): Promise<AssociateJobCompanyResult> => {
      const ownerId = activeUserIdRef.current;
      if (!ownerId) {
        throw new Error('User is not authenticated');
      }

      const { data, error } = await supabase.rpc('associate_job_company', {
        p_job_id: params.jobId,
        p_expected_company_name: params.expectedCompanyName,
        p_mode: params.mode ?? 'automatic',
        p_selected_company_id: params.selectedCompanyId ?? null,
        p_domain_hint: params.domainHint ?? null,
        p_expected_association_revision: params.expectedAssociationRevision ?? null,
      });

      if (error) {
        console.error('Error associating job company:', error);
        throw new Error(error.message);
      }

      const row = (Array.isArray(data) ? data[0] : data) as DbAssociateRpcRow | null | undefined;
      if (!row || !row.company_id || !row.job_id) {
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

      // Ignore stale responses if the user signed out or switched accounts mid-request.
      if (isMountedRef.current && activeUserIdRef.current === ownerId) {
        mutationVersion.current += 1;
        setCompaniesById((prev) => {
          const existing = prev[company.id];
          if (existing && existing.revision >= company.revision) return prev;
          return {
            ...prev,
            [company.id]: { ...company, createdAt: existing?.createdAt ?? company.createdAt },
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
    },
    []
  );

  const removeAssociationForJob = useCallback((jobId: string) => {
    mutationVersion.current += 1;
    setAssociationsByJobId((prev) => {
      if (!(jobId in prev)) return prev;
      const next = { ...prev };
      delete next[jobId];
      return next;
    });
  }, []);

  const resolveCompanyForJob = useCallback(
    (job: JobApplication): ResolvedJobCompany => {
      const association = associationsByJobId[job.id] ?? null;
      if (!association) {
        return { company: null, association: null, isStale: false };
      }

      const normalizedJobCompany = normalizeCompanyName(job.company);
      const isStale = association.normalizedCompanyNameSnapshot !== normalizedJobCompany;
      if (isStale) {
        return { company: null, association, isStale: true };
      }

      const company = companiesById[association.companyId] ?? null;
      return { company, association, isStale: false };
    },
    [associationsByJobId, companiesById]
  );

  return {
    companiesById,
    associationsByJobId,
    loading,
    loadFailed,
    resolveCompanyForJob,
    associateJobCompany,
    removeAssociationForJob,
    refetchCompanies,
  };
};
