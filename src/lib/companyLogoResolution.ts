import type {
  Company,
  CompanyLogoPreferenceStatus,
  JobCompanyAssociation,
} from '../types';

export const COMPANY_LOGO_CLAIM_TTL_SECONDS = 105;
export const COMPANY_LOGO_FRESHNESS_DAYS = 90;
export const COMPANY_LOGO_FRESHNESS_MS = COMPANY_LOGO_FRESHNESS_DAYS * 24 * 60 * 60 * 1000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Returns true only for durable server-persisted UUIDs, excluding optimistic
 * client-side temporary job IDs.
 */
export function isPersistedUuid(id: string | null | undefined): boolean {
  return typeof id === 'string' && UUID_RE.test(id);
}

/**
 * Returns true when a Company already holds a privately cached logo verified
 * within the 90-day freshness window.
 */
export function isCompanyLogoFresh(
  company: Pick<Company, 'logoObjectPath' | 'logoVerifiedAt'> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!company?.logoObjectPath || !company.logoVerifiedAt) {
    return false;
  }
  const verifiedMs = Date.parse(company.logoVerifiedAt);
  if (!Number.isFinite(verifiedMs)) {
    return false;
  }
  return nowMs - verifiedMs < COMPANY_LOGO_FRESHNESS_MS;
}

/**
 * Returns true when a Company has a privately stored logo that should be read
 * from authenticated Storage (even if automatic lookups are turned off).
 */
export function isCompanyLogoReadableFromStorage(
  company: Pick<Company, 'logoMode' | 'logoObjectPath'> | null | undefined
): boolean {
  if (!company) return false;
  if (company.logoMode === 'generated') return false;
  return Boolean(company.logoObjectPath && company.logoObjectPath.trim().length > 0);
}

export interface AutomaticLogoResolutionEligibilityInput {
  company: Company | null | undefined;
  association: JobCompanyAssociation | null | undefined;
  isStale: boolean;
  preferenceStatus: CompanyLogoPreferenceStatus;
  snapshotHealthy: boolean;
  nowMs?: number;
}

/**
 * Determines whether a persisted, visible Company is eligible for automatic
 * Logo.dev resolution (confirmed domain, validated listing/agent hint, or
 * exact sanitized name search). Ambiguous and conflict Companies wait for
 * explicit user action and never auto-resolve.
 */
export function canAutomaticallyResolveCompanyLogo({
  company,
  association,
  isStale,
  preferenceStatus,
  snapshotHealthy,
  nowMs = Date.now(),
}: AutomaticLogoResolutionEligibilityInput): boolean {
  if (!snapshotHealthy) return false;
  // Fail closed unless the account preference was successfully read as enabled
  // (absent preference row defaults to enabled).
  if (preferenceStatus !== 'enabled') return false;
  if (isStale || !association || association.needsReview) return false;
  if (!company) return false;
  if (company.logoMode !== 'automatic') return false;
  if (company.reviewState !== 'none') return false;
  if (isCompanyLogoFresh(company, nowMs)) {
    return false;
  }
  return true;
}
