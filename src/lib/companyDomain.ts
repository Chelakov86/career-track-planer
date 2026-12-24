import { parse as parseDomain } from 'tldts';
import { normalizeCompanyName } from './companyMonogram.js';
import type { Company } from '../types';

export const MAX_COMPANY_WEBSITE_LENGTH = 2048;

export type CompanyWebsiteValidationError =
  | 'too_long'
  | 'invalid_protocol'
  | 'credentials_not_allowed'
  | 'port_not_allowed'
  | 'ip_not_allowed'
  | 'private_host_not_allowed'
  | 'shared_hiring_host'
  | 'invalid_domain';

export type NormalizeCompanyWebsiteResult =
  | { ok: true; domain: string | null }
  | { ok: false; error: CompanyWebsiteValidationError };

const ASCII_HOSTNAME_RE =
  /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;

const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+-]*:\/\//;
const NON_HTTP_COLON_SCHEME_RE =
  /^(?:mailto|javascript|data|blob|tel|about|ftp|file|ssh|ws|wss|chrome|edge|view-source):/i;

const PRIVATE_OR_LOCAL_TLDS = new Set([
  'localhost',
  'local',
  'internal',
  'lan',
  'localdomain',
  'intranet',
  'corp',
  'private',
  'home',
  'arpa',
]);

const RESERVED_NON_PUBLIC_TLDS = new Set([
  'example',
  'invalid',
  'test',
]);

/**
 * Known shared job boards and ATS platforms whose hosts (and subdomains)
 * represent a listing platform rather than an individual employer's website.
 */
export const SHARED_HIRING_DOMAINS: ReadonlySet<string> = new Set([
  // LinkedIn
  'linkedin.com',
  'lnkd.in',
  // Indeed
  'indeed.com',
  'indeed.de',
  'indeed.co.uk',
  'indeed.fr',
  'indeed.at',
  'indeed.ch',
  'indeed.nl',
  'indeed.ca',
  'indeed.es',
  'indeed.it',
  'indeed.com.au',
  'indeed.co.jp',
  'indeed.co.in',
  'indeed.com.br',
  'indeed.com.mx',
  'indeed.be',
  'indeed.ie',
  'indeed.pl',
  'indeed.se',
  'indeed.dk',
  'indeed.no',
  'indeed.fi',
  'indeed.pt',
  'indeed.sg',
  'indeed.nz',
  'indeed.hk',
  // StepStone
  'stepstone.de',
  'stepstone.com',
  'stepstone.at',
  'stepstone.be',
  'stepstone.nl',
  'stepstone.fr',
  'stepstone.co.uk',
  'stepstone.ie',
  // Greenhouse
  'greenhouse.io',
  // Lever
  'lever.co',
  // Workday
  'workday.com',
  'myworkdayjobs.com',
  'myworkdaysite.com',
]);

function extractAuthority(candidateWithScheme: string): string {
  const afterScheme = candidateWithScheme.replace(/^https?:\/\//i, '');
  const endIdx = afterScheme.search(/[/?#]/);
  return endIdx === -1 ? afterScheme : afterScheme.slice(0, endIdx);
}

function isLocalOrPrivateHostname(hostname: string): boolean {
  if (hostname === 'localhost') return true;
  if (!hostname.includes('.')) return true;
  const labels = hostname.split('.');
  const lastLabel = labels[labels.length - 1];
  if (PRIVATE_OR_LOCAL_TLDS.has(lastLabel)) return true;
  if (hostname === 'home.arpa' || hostname.endsWith('.home.arpa')) return true;
  return false;
}

// RFC 2606 example zones can resolve and even return unrelated provider artwork.
export function isReservedExampleDomain(hostname: string): boolean {
  return /(?:^|\.)example\.(?:com|net|org)\.?$/i.test(hostname);
}

function isReservedNonPublicHostname(hostname: string): boolean {
  const labels = hostname.split('.');
  const lastLabel = labels[labels.length - 1];
  return RESERVED_NON_PUBLIC_TLDS.has(lastLabel) || isReservedExampleDomain(hostname);
}

export function isSharedHiringDomain(hostname: string, registrableDomain?: string | null): boolean {
  const normalizedHost = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (!normalizedHost) return false;
  if (SHARED_HIRING_DOMAINS.has(normalizedHost)) return true;
  if (registrableDomain && SHARED_HIRING_DOMAINS.has(registrableDomain.toLowerCase())) {
    return true;
  }
  const parsed = parseDomain(normalizedHost, { allowPrivateDomains: false });
  if (parsed.domain && SHARED_HIRING_DOMAINS.has(parsed.domain.toLowerCase())) {
    return true;
  }
  return false;
}

/**
 * Normalizes a user- or agent-supplied employer website (bare public domain or
 * HTTP(S) URL) to a lowercase ASCII hostname using public-suffix-aware parsing.
 *
 * - Drops leading `www.` (when a registrable domain remains), trailing dot,
 *   path, query, and fragment.
 * - Rejects credentials, IP addresses, local/private hosts, nonstandard ports,
 *   non-HTTP(S) schemes, bare public suffixes, malformed hosts, and shared
 *   hiring platforms (LinkedIn, Indeed, StepStone, Greenhouse, Lever, Workday
 *   and their subdomains).
 */
export function normalizeCompanyWebsite(raw: string | null | undefined): NormalizeCompanyWebsiteResult {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return { ok: true, domain: null };
  }

  if (trimmed.length > MAX_COMPANY_WEBSITE_LENGTH) {
    return { ok: false, error: 'too_long' };
  }

  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001F\u007F]/.test(trimmed)) {
    return { ok: false, error: 'invalid_domain' };
  }

  if (trimmed.includes('\\')) {
    return { ok: false, error: 'invalid_domain' };
  }

  if (trimmed.startsWith('//')) {
    return { ok: false, error: 'invalid_protocol' };
  }

  let candidate: string;
  if (EXPLICIT_SCHEME_RE.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) {
      return { ok: false, error: 'invalid_protocol' };
    }
    candidate = trimmed;
  } else if (NON_HTTP_COLON_SCHEME_RE.test(trimmed) || trimmed.includes('://')) {
    return { ok: false, error: 'invalid_protocol' };
  } else {
    candidate = `https://${trimmed}`;
  }

  // Reject empty or explicit userinfo markers (e.g., https://@example.com)
  // before URL parsing clears empty username/password.
  const authority = extractAuthority(candidate);
  if (authority.includes('@')) {
    return { ok: false, error: 'credentials_not_allowed' };
  }

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return { ok: false, error: 'invalid_domain' };
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'invalid_protocol' };
  }

  if (url.username !== '' || url.password !== '') {
    return { ok: false, error: 'credentials_not_allowed' };
  }

  if (url.port !== '') {
    return { ok: false, error: 'port_not_allowed' };
  }

  let hostname = url.hostname.toLowerCase();
  if (!hostname) {
    return { ok: false, error: 'invalid_domain' };
  }

  if (hostname.startsWith('[') || hostname.includes(':')) {
    return { ok: false, error: 'ip_not_allowed' };
  }

  if (hostname.startsWith('.') || hostname.endsWith('..') || hostname.includes('..')) {
    return { ok: false, error: 'invalid_domain' };
  }

  if (hostname.endsWith('.')) {
    hostname = hostname.slice(0, -1);
  }

  if (!hostname || hostname.length > 253) {
    return { ok: false, error: 'invalid_domain' };
  }

  if (/^\d+(?:\.\d+)*$/.test(hostname) || /\.\d+$/.test(hostname)) {
    return { ok: false, error: 'ip_not_allowed' };
  }

  const initialParsed = parseDomain(hostname, { allowPrivateDomains: false });
  if (initialParsed.isIp) {
    return { ok: false, error: 'ip_not_allowed' };
  }

  if (isLocalOrPrivateHostname(hostname)) {
    return { ok: false, error: 'private_host_not_allowed' };
  }

  if (hostname.startsWith('www.')) {
    const withoutWww = hostname.slice(4);
    const parsedWithoutWww = parseDomain(withoutWww, { allowPrivateDomains: false });
    if (parsedWithoutWww.domain && parsedWithoutWww.isIcann) {
      hostname = withoutWww;
    }
  }

  if (hostname.length > 253 || !ASCII_HOSTNAME_RE.test(hostname)) {
    return { ok: false, error: 'invalid_domain' };
  }

  if (isLocalOrPrivateHostname(hostname)) {
    return { ok: false, error: 'private_host_not_allowed' };
  }

  if (isReservedNonPublicHostname(hostname)) {
    return { ok: false, error: 'private_host_not_allowed' };
  }

  const parsed = parseDomain(hostname, { allowPrivateDomains: false });
  if (parsed.isIp) {
    return { ok: false, error: 'ip_not_allowed' };
  }

  if (!parsed.isIcann || !parsed.domain || !parsed.publicSuffix) {
    return { ok: false, error: 'invalid_domain' };
  }

  if (isSharedHiringDomain(hostname, parsed.domain)) {
    return { ok: false, error: 'shared_hiring_host' };
  }

  return { ok: true, domain: hostname };
}

/**
 * Checks whether a job listing URL points to a known shared hiring platform.
 * Listing links on these hosts remain valid as JobApplication.link values.
 */
export function isSharedHiringListingUrl(rawUrl: string | null | undefined): boolean {
  const trimmed = (rawUrl ?? '').trim();
  if (!trimmed) return false;
  const candidate = EXPLICIT_SCHEME_RE.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return isSharedHiringDomain(url.hostname);
  } catch {
    return false;
  }
}

export function isConfirmedDomainProvenance(
  provenance: Company['domainProvenance']
): boolean {
  return provenance === 'user_confirmed' || provenance === 'candidate_confirmed';
}

export interface CompanySuggestionItem {
  company: Company;
  usageCount: number;
  isRetained: boolean;
}

/**
 * Locally filters and ranks account-owned saved Companies (including retained
 * employers with 0 active applications). Never performs any network request.
 */
export function filterCompanySuggestions(
  companies: ReadonlyArray<Company>,
  usageCounts: Record<string, number>,
  query: string,
  limit = 12
): CompanySuggestionItem[] {
  const normalizedQuery = normalizeCompanyName(query);
  const rawLowerQuery = query.trim().toLowerCase();

  const scored: Array<{ item: CompanySuggestionItem; rank: number }> = [];

  for (const company of companies) {
    const usageCount = usageCounts[company.id] ?? 0;
    const isRetained = usageCount === 0;
    const domain = company.websiteDomain?.toLowerCase() ?? '';

    let rank = 99;
    if (!normalizedQuery) {
      rank = 0;
    } else if (company.normalizedName === normalizedQuery) {
      rank = 1;
    } else if (company.normalizedName.startsWith(normalizedQuery)) {
      rank = 2;
    } else if (company.normalizedName.includes(normalizedQuery)) {
      rank = 3;
    } else if (rawLowerQuery && domain && domain.includes(rawLowerQuery)) {
      rank = 4;
    } else {
      continue;
    }

    scored.push({
      item: { company, usageCount, isRetained },
      rank,
    });
  }

  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    if (a.item.usageCount !== b.item.usageCount) return b.item.usageCount - a.item.usageCount;
    const nameCmp = a.item.company.displayName.localeCompare(b.item.company.displayName);
    if (nameCmp !== 0) return nameCmp;
    return a.item.company.id.localeCompare(b.item.company.id);
  });

  return scored.slice(0, limit).map((entry) => entry.item);
}

/**
 * Finds account-owned Companies with a matching confirmed website domain.
 */
export function findConfirmedCompaniesByDomain(
  companies: ReadonlyArray<Company>,
  normalizedDomain: string | null | undefined,
  excludeCompanyId?: string | null
): Company[] {
  if (!normalizedDomain) return [];
  const target = normalizedDomain.toLowerCase();
  return companies
    .filter(
      (company) =>
        company.id !== excludeCompanyId &&
        company.websiteDomain?.toLowerCase() === target &&
        isConfirmedDomainProvenance(company.domainProvenance)
    )
    .sort((a, b) => a.displayName.localeCompare(b.displayName) || a.id.localeCompare(b.id));
}

export interface PredictedCompanyMatch {
  kind: 'existing' | 'new' | 'conflict' | 'separate_distinct';
  matchedCompany: Company | null;
  relatedDomainCompanies: Company[];
}

/**
 * Predicts how saving an application with free-text `companyName` and optional
 * normalized `websiteDomain` will match existing account-owned Companies when
 * no explicit saved selection or manual separation was staged.
 */
export function predictAutomaticCompanyMatch(
  companies: ReadonlyArray<Company>,
  companyName: string,
  normalizedWebsiteDomain: string | null
): PredictedCompanyMatch {
  const normalizedName = normalizeCompanyName(companyName);
  if (!normalizedName) {
    return { kind: 'new', matchedCompany: null, relatedDomainCompanies: [] };
  }

  const nameMatches = companies.filter((c) => c.normalizedName === normalizedName);
  const confirmedDomainMatches = normalizedWebsiteDomain
    ? findConfirmedCompaniesByDomain(companies, normalizedWebsiteDomain)
    : [];

  if (normalizedWebsiteDomain) {
    // Reuse a unique confirmed domain only when the company name is compatible
    // (same normalized name and not in conflict). Different names sharing a
    // corporate domain (e.g., Google GmbH vs Google Cloud) remain separate
    // unless the user explicitly selects the existing Company.
    if (confirmedDomainMatches.length === 1) {
      const candidate = confirmedDomainMatches[0];
      if (candidate.normalizedName === normalizedName && candidate.reviewState !== 'conflict') {
        return {
          kind: 'existing',
          matchedCompany: candidate,
          relatedDomainCompanies: [],
        };
      }
      return {
        kind: 'separate_distinct',
        matchedCompany: null,
        relatedDomainCompanies: confirmedDomainMatches,
      };
    }

    if (confirmedDomainMatches.length > 1) {
      const exactSameName = confirmedDomainMatches.filter(
        (c) => c.normalizedName === normalizedName && c.reviewState !== 'conflict'
      );
      if (exactSameName.length === 1) {
        return {
          kind: 'existing',
          matchedCompany: exactSameName[0],
          relatedDomainCompanies: confirmedDomainMatches.filter((c) => c.id !== exactSameName[0].id),
        };
      }
      return {
        kind: 'separate_distinct',
        matchedCompany: null,
        relatedDomainCompanies: confirmedDomainMatches,
      };
    }

    // No confirmed company owns this website yet. Check same-name matches:
    if (nameMatches.length === 1) {
      const candidate = nameMatches[0];
      const hasConflictingConfirmedDomain =
        Boolean(candidate.websiteDomain) &&
        isConfirmedDomainProvenance(candidate.domainProvenance) &&
        candidate.websiteDomain !== normalizedWebsiteDomain;

      if (hasConflictingConfirmedDomain) {
        // E.g. Mercury (mercury.com) exists and user enters Mercury + mercury.co.uk
        return {
          kind: 'separate_distinct',
          matchedCompany: null,
          relatedDomainCompanies: [],
        };
      }
      if (candidate.reviewState === 'conflict') {
        return {
          kind: 'separate_distinct',
          matchedCompany: null,
          relatedDomainCompanies: [],
        };
      }
      return {
        kind: 'existing',
        matchedCompany: candidate,
        relatedDomainCompanies: [],
      };
    }

    if (nameMatches.length > 1) {
      // Multiple same-name employers exist (e.g. Mercury A & Mercury B), and the user
      // supplied a brand new website that belongs to neither -> distinct new Company.
      return {
        kind: 'separate_distinct',
        matchedCompany: null,
        relatedDomainCompanies: [],
      };
    }

    return {
      kind: 'new',
      matchedCompany: null,
      relatedDomainCompanies: [],
    };
  }

  // No website supplied: match solely by normalized name.
  if (nameMatches.length === 1 && nameMatches[0].reviewState !== 'conflict') {
    return {
      kind: 'existing',
      matchedCompany: nameMatches[0],
      relatedDomainCompanies: [],
    };
  }
  if (nameMatches.length > 1 || (nameMatches.length === 1 && nameMatches[0].reviewState === 'conflict')) {
    return {
      kind: 'conflict',
      matchedCompany: null,
      relatedDomainCompanies: [],
    };
  }

  return {
    kind: 'new',
    matchedCompany: null,
    relatedDomainCompanies: [],
  };
}
