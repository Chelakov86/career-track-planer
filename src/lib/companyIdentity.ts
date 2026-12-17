import { normalizeCompanyName } from './companyMonogram';
import {
  Company,
  JobApplication,
  JobCompanyAssociation,
  ResolvedJobCompany,
} from '../types';

export interface CompanyRepairCandidate {
  jobId: string;
  expectedCompanyName: string;
  expectedNormalizedName: string;
  expectedAssociationRevision: number | null;
  reason: 'missing' | 'stale';
}

export function resolveJobCompanyIdentity(
  job: Pick<JobApplication, 'id' | 'company'>,
  companiesById: Record<string, Company>,
  associationsByJobId: Record<string, JobCompanyAssociation>,
  snapshotHealthy: boolean
): ResolvedJobCompany {
  const association = associationsByJobId[job.id] ?? null;
  if (!association) {
    return {
      company: null,
      association: null,
      isStale: false,
      discoveryEligible: false,
    };
  }

  const normalizedJobCompany = normalizeCompanyName(job.company);
  const isStale = association.normalizedCompanyNameSnapshot !== normalizedJobCompany;
  if (isStale) {
    return {
      company: null,
      association,
      isStale: true,
      discoveryEligible: false,
    };
  }

  const company = companiesById[association.companyId] ?? null;
  const discoveryEligible = Boolean(
    snapshotHealthy &&
    company &&
    !association.needsReview &&
    company.reviewState === 'none' &&
    company.logoMode === 'automatic'
  );

  return {
    company,
    association,
    isStale: false,
    discoveryEligible,
  };
}

export function findJobsNeedingCompanyRepair(
  jobs: ReadonlyArray<Pick<JobApplication, 'id' | 'company' | 'dateAdded'>>,
  associationsByJobId: Record<string, JobCompanyAssociation>
): CompanyRepairCandidate[] {
  const candidates: Array<CompanyRepairCandidate & { dateAdded: string }> = [];

  for (const job of jobs) {
    const normalizedName = normalizeCompanyName(job.company);
    if (!normalizedName) {
      continue;
    }

    const association = associationsByJobId[job.id];
    if (!association) {
      candidates.push({
        jobId: job.id,
        expectedCompanyName: job.company,
        expectedNormalizedName: normalizedName,
        expectedAssociationRevision: null,
        reason: 'missing',
        dateAdded: job.dateAdded || '',
      });
      continue;
    }

    if (association.normalizedCompanyNameSnapshot !== normalizedName) {
      // Explicit/separated associations already flagged for review stay preserved
      // until the user explicitly resolves them in the editor.
      if (association.associationSource !== 'automatic' && association.needsReview) {
        continue;
      }
      candidates.push({
        jobId: job.id,
        expectedCompanyName: job.company,
        expectedNormalizedName: normalizedName,
        expectedAssociationRevision: association.revision,
        reason: 'stale',
        dateAdded: job.dateAdded || '',
      });
    }
  }

  candidates.sort((a, b) => {
    const dateCompare = a.dateAdded.localeCompare(b.dateAdded);
    return dateCompare !== 0 ? dateCompare : a.jobId.localeCompare(b.jobId);
  });

  return candidates.map(({ dateAdded: _dateAdded, ...candidate }) => candidate);
}
