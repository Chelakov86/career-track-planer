import { parse as parseDomain } from 'tldts';
import { caseFold } from 'unicode-case-folding';
import { isAllowedPublicLookupDomain } from './logoDev.js';

export const MAX_SEARCH_CANDIDATES = 5;
export const MAX_SEARCH_NAME_LENGTH = 120;
export const MAX_SEARCH_WORDS = 8;
export const MAX_RAW_SEARCH_QUERY_LENGTH = 2048;

export interface CompanyLogoCandidate {
  name: string;
  domain: string;
}

export type SearchQuerySanitizationError =
  | 'empty'
  | 'too_long'
  | 'contact_info'
  | 'pasted_notes'
  | 'shared_hiring_host'
  | 'invalid_domain';

export type PreparedServerSearchQuery =
  | { ok: true; kind: 'domain' | 'name'; query: string }
  | { ok: false; error: SearchQuerySanitizationError };

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const CONTACT_SCHEME_RE = /\b(?:mailto|tel):/i;
const PHONE_CANDIDATE_RE = /(?:(?:\+|00)\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,}\d{2,4}/g;
const EMBEDDED_URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const SALARY_OR_NOTE_RE =
  /(?:[€$£]\s*\d|\d\s*[€$£]|\b(?:eur|usd|gbp|chf)\s*\d|\d\s*(?:eur|usd|gbp|chf)\b|\b\d{2,3}k\b)/i;
const BULLET_LIST_RE = /(?:^|\s)[-*•▪◦]\s+\S/;
const ALLOWED_ABBREV_PREFIX_RE = /\b(?:dr|mr|mrs|ms|prof|st|co|inc|ltd|corp|u\.s|u\.k)\.$/i;
const EXPLICIT_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+-]*:\/\//;
const NON_HTTP_COLON_SCHEME_RE =
  /^(?:mailto|javascript|data|blob|tel|about|ftp|file|ssh|ws|wss|chrome|edge|view-source):/i;
const URL_OR_DOMAIN_HINT_RE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|\/\/|\S+@\S+\/|\d{1,3}(?:\.\d{1,3}){3}(?:[:/?#]|$)|\[[0-9a-f:]+\])/i;

const LEGAL_SUFFIX_TOKENS = new Set([
  'gmbh',
  'ag',
  'se',
  'kg',
  'kgaa',
  'ug',
  'mbh',
  'ohg',
  'gbr',
  'inc',
  'llc',
  'ltd',
  'limited',
  'corp',
  'corporation',
  'plc',
  'sa',
  'sas',
  'sarl',
  'bv',
  'nv',
  'ab',
  'oy',
  'as',
  'aps',
  'spa',
  'srl',
  'pty',
  'co',
  'company',
]);

const RECRUITING_OR_CORPORATE_AFFIXES = new Set([
  'lifeat',
  'workat',
  'jobs',
  'job',
  'careers',
  'career',
  'karriere',
  'talent',
  'recruiting',
  'join',
  'joinus',
  'hiring',
  'people',
  'team',
  'tech',
  'engineering',
  'digital',
  'group',
  'gruppe',
  'global',
  'hq',
  'corp',
  'corporate',
  'app',
  'io',
  'cloud',
  'labs',
  'de',
  'eu',
  'us',
  'uk',
  'at',
  'ch',
  'fr',
  'nl',
  'int',
  'online',
]);

const SHARED_HIRING_DOMAINS = new Set<string>([
  'linkedin.com',
  'lnkd.in',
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
  'stepstone.de',
  'stepstone.com',
  'stepstone.at',
  'stepstone.be',
  'stepstone.nl',
  'stepstone.fr',
  'stepstone.co.uk',
  'stepstone.ie',
  'greenhouse.io',
  'lever.co',
  'workday.com',
  'myworkdayjobs.com',
  'myworkdaysite.com',
]);

/**
 * Normalizes a company name identically to `src/lib/companyMonogram.ts` and
 * SQL `public.normalize_company_name`: Unicode NFC, collapsed whitespace,
 * Unicode case folding.
 */
export function normalizeServerCompanyName(name: string): string {
  if (!name) return '';
  return caseFold(name.normalize('NFC').trim().replace(/\s+/g, ' ')).normalize('NFC');
}

function containsPhoneNumber(text: string): boolean {
  const matches = text.match(PHONE_CANDIDATE_RE);
  if (!matches) return false;
  return matches.some((chunk) => chunk.replace(/\D/g, '').length >= 7);
}

function looksLikeMultiSentenceOrNotes(text: string): boolean {
  if (BULLET_LIST_RE.test(text)) return true;
  if (SALARY_OR_NOTE_RE.test(text)) return true;
  if (/;\s+\S|:\s+\S/.test(text)) return true;

  const sentenceBreakRe = /([A-Za-z0-9\p{L}\p{N}.]+)([.!?])\s+\S/gu;
  let sentenceBreaks = 0;
  let match: RegExpExecArray | null;
  while ((match = sentenceBreakRe.exec(text)) !== null) {
    const tokenWithPunct = `${match[1]}${match[2]}`;
    if (match[2] === '.' && ALLOWED_ABBREV_PREFIX_RE.test(tokenWithPunct)) {
      continue;
    }
    if (match[2] === '.' && match[1].length <= 2) {
      continue;
    }
    sentenceBreaks += 1;
  }
  return sentenceBreaks > 0;
}

export function sanitizeServerCompanySearchName(
  raw: string | null | undefined
): { ok: true; query: string } | { ok: false; error: SearchQuerySanitizationError } {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'empty' };
  }

  // eslint-disable-next-line no-control-regex
  if (/[\r\n\u0000-\u001F\u007F]/.test(raw)) {
    return { ok: false, error: 'pasted_notes' };
  }

  const normalized = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!normalized) {
    return { ok: false, error: 'empty' };
  }
  if (normalized.length > MAX_SEARCH_NAME_LENGTH) {
    return { ok: false, error: 'too_long' };
  }
  if (EMAIL_RE.test(normalized) || CONTACT_SCHEME_RE.test(normalized) || containsPhoneNumber(normalized)) {
    return { ok: false, error: 'contact_info' };
  }
  if (looksLikeMultiSentenceOrNotes(normalized)) {
    return { ok: false, error: 'pasted_notes' };
  }

  const stripped = normalized.replace(EMBEDDED_URL_RE, ' ').trim().replace(/\s+/g, ' ');
  if (!stripped || !/[\p{L}\p{N}]/u.test(stripped)) {
    return { ok: false, error: 'empty' };
  }
  if (stripped.includes('@') || stripped.includes('://')) {
    return { ok: false, error: 'contact_info' };
  }

  const words = stripped.split(' ').filter(Boolean);
  if (words.length > MAX_SEARCH_WORDS) {
    return { ok: false, error: 'pasted_notes' };
  }

  return { ok: true, query: stripped };
}

function normalizeCandidatePublicDomain(
  raw: string
): { ok: true; domain: string } | { ok: false; error: 'shared_hiring_host' | 'invalid_domain' | 'too_long' } {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_RAW_SEARCH_QUERY_LENGTH) {
    return { ok: false, error: trimmed.length > MAX_RAW_SEARCH_QUERY_LENGTH ? 'too_long' : 'invalid_domain' };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\s\u0000-\u001F\u007F\\]/.test(trimmed) || trimmed.startsWith('//')) {
    return { ok: false, error: 'invalid_domain' };
  }

  let candidate: string;
  if (EXPLICIT_SCHEME_RE.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) return { ok: false, error: 'invalid_domain' };
    candidate = trimmed;
  } else if (NON_HTTP_COLON_SCHEME_RE.test(trimmed) || trimmed.includes('://')) {
    return { ok: false, error: 'invalid_domain' };
  } else {
    candidate = `https://${trimmed}`;
  }

  const afterScheme = candidate.replace(/^https?:\/\//i, '');
  const authorityEnd = afterScheme.search(/[/?#]/);
  const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
  if (authority.includes('@')) {
    return { ok: false, error: 'invalid_domain' };
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(candidate);
  } catch {
    return { ok: false, error: 'invalid_domain' };
  }

  if ((parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') || parsedUrl.username || parsedUrl.password || parsedUrl.port) {
    return { ok: false, error: 'invalid_domain' };
  }

  let hostname = parsedUrl.hostname.toLowerCase().replace(/\.$/, '');
  if (hostname.startsWith('www.')) {
    const withoutWww = hostname.slice(4);
    const parsedWithoutWww = parseDomain(withoutWww, { allowPrivateDomains: false });
    if (parsedWithoutWww.domain && parsedWithoutWww.isIcann) {
      hostname = withoutWww;
    }
  }

  const parsed = parseDomain(hostname, { allowPrivateDomains: false });
  if (
    parsed.domain &&
    (SHARED_HIRING_DOMAINS.has(hostname) || SHARED_HIRING_DOMAINS.has(parsed.domain.toLowerCase()))
  ) {
    return { ok: false, error: 'shared_hiring_host' };
  }

  if (!isAllowedPublicLookupDomain(hostname)) {
    return { ok: false, error: 'invalid_domain' };
  }

  return { ok: true, domain: hostname };
}

function looksLikeExplicitWebsiteInput(trimmed: string): boolean {
  if (URL_OR_DOMAIN_HINT_RE.test(trimmed)) return true;
  if (/\s/.test(trimmed)) return false;
  if (trimmed.includes('/') || trimmed.includes(':')) return true;
  return trimmed.includes('.') && !trimmed.includes('@');
}

export function prepareServerExplicitSearchQuery(raw: string | null | undefined): PreparedServerSearchQuery {
  if (typeof raw !== 'string') {
    return { ok: false, error: 'empty' };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\r\n\u0000-\u001F\u007F]/.test(raw)) {
    return { ok: false, error: 'pasted_notes' };
  }
  const trimmed = raw.normalize('NFC').trim();
  if (!trimmed) {
    return { ok: false, error: 'empty' };
  }
  if (trimmed.length > MAX_RAW_SEARCH_QUERY_LENGTH) {
    return { ok: false, error: 'too_long' };
  }
  if (EMAIL_RE.test(trimmed) || CONTACT_SCHEME_RE.test(trimmed)) {
    return { ok: false, error: 'contact_info' };
  }

  if (looksLikeExplicitWebsiteInput(trimmed)) {
    const parsed = normalizeCandidatePublicDomain(trimmed);
    if (parsed.ok === true) {
      return { ok: true, kind: 'domain', query: parsed.domain };
    }
    if (
      parsed.error === 'shared_hiring_host' ||
      parsed.error === 'too_long' ||
      trimmed.includes('://') ||
      trimmed.includes('/') ||
      trimmed.includes(':') ||
      trimmed.startsWith('www.') ||
      /^\d+(?:\.\d+)*$/.test(trimmed) ||
      trimmed.startsWith('[')
    ) {
      return { ok: false, error: parsed.error };
    }
  }

  const sanitizedName = sanitizeServerCompanySearchName(trimmed);
  if (sanitizedName.ok === false) {
    return sanitizedName;
  }
  return { ok: true, kind: 'name', query: sanitizedName.query };
}

/**
 * Extracts a clean public registrable domain from a job listing URL, ignoring
 * malformed links, private hosts, and shared hiring platforms + subdomains.
 * Never guesses a domain by appending a suffix.
 */
export function extractListingRegistrableDomain(rawUrl: string | null | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_RAW_SEARCH_QUERY_LENGTH) return null;

  const normalized = normalizeCandidatePublicDomain(trimmed);
  if (normalized.ok === false) return null;

  const parsed = parseDomain(normalized.domain, { allowPrivateDomains: false });
  if (!parsed.isIcann || !parsed.domain) return null;
  const registrable = parsed.domain.toLowerCase();
  if (!isAllowedPublicLookupDomain(registrable)) return null;
  return registrable;
}

export function getRegistrableDomain(domain: string | null | undefined): string | null {
  if (!domain || !isAllowedPublicLookupDomain(domain)) return null;
  const parsed = parseDomain(domain, { allowPrivateDomains: false });
  return parsed.isIcann && parsed.domain ? parsed.domain.toLowerCase() : null;
}

function foldToAsciiTokens(input: string, expandGermanUmlauts: boolean): string[] {
  let text = caseFold(input.normalize('NFC'));
  if (expandGermanUmlauts) {
    text = text
      .replace(/ä/g, 'ae')
      .replace(/ö/g, 'oe')
      .replace(/ü/g, 'ue')
      .replace(/ß/g, 'ss');
  }
  text = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const tokens = text
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  // Strip trailing legal entity suffixes while retaining at least one core token.
  const core = [...tokens];
  while (core.length > 1 && LEGAL_SUFFIX_TOKENS.has(core[core.length - 1])) {
    core.pop();
  }
  return core;
}

function matchesCoreTokensAgainstSld(coreTokens: string[], sld: string): boolean {
  if (coreTokens.length === 0) return false;
  const nameCompact = coreTokens.join('');
  if (nameCompact.length < 2) return false;

  const sldLower = sld.toLowerCase();
  const sldCompact = sldLower.replace(/[^a-z0-9]/g, '');
  if (!sldCompact) return false;

  // 1. Exact compact match (e.g. "Spotify" <-> "spotify.com", "Deutsche Bahn" <-> "deutschebahn.com")
  if (sldCompact === nameCompact) {
    return true;
  }

  // 2. Hyphenated SLD containing core tokens in order plus recognized recruiting/corporate affixes
  //    (e.g. "careers-spotify.com", "jobs-zalando.de", "deutsche-bahn.de")
  const sldParts = sldLower.split('-').filter(Boolean);
  if (sldParts.length > 1) {
    const remaining: string[] = [];
    let coreIdx = 0;
    for (const part of sldParts) {
      if (coreIdx < coreTokens.length && part === coreTokens[coreIdx]) {
        coreIdx += 1;
      } else if (coreIdx === 0 && part === nameCompact) {
        coreIdx = coreTokens.length;
      } else {
        remaining.push(part);
      }
    }
    if (coreIdx === coreTokens.length && remaining.every((part) => RECRUITING_OR_CORPORATE_AFFIXES.has(part))) {
      return true;
    }
  }

  // 3. Dedicated recruiting/corporate domain attaching a known affix directly around
  //    the full employer name (e.g. "lifeatspotify.com", "spotifyjobs.com", "zalandotech.de").
  //    Require >= 4 chars so short words never produce false positives.
  if (nameCompact.length >= 4) {
    for (const affix of RECRUITING_OR_CORPORATE_AFFIXES) {
      if (sldCompact === `${affix}${nameCompact}` || sldCompact === `${nameCompact}${affix}`) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Checks whether a public, non-shared domain plausibly belongs to `companyName`
 * (including dedicated recruiting domains such as `lifeatspotify.com` or
 * `careers.spotify.com` for "Spotify"). Never guesses or synthesizes domains.
 */
export function doesDomainPlausiblyMatchEmployerName(companyName: string, domain: string): boolean {
  if (!companyName || !isAllowedPublicLookupDomain(domain)) return false;

  const parsed = parseDomain(domain, { allowPrivateDomains: false });
  if (!parsed.isIcann || !parsed.domain || !parsed.domainWithoutSuffix) {
    return false;
  }

  const trimmedNormalizedName = normalizeServerCompanyName(companyName);
  if (trimmedNormalizedName === parsed.domain.toLowerCase()) {
    return true;
  }

  const sld = parsed.domainWithoutSuffix.toLowerCase();
  const baseTokens = foldToAsciiTokens(companyName, false);
  if (matchesCoreTokensAgainstSld(baseTokens, sld)) {
    return true;
  }

  const umlautTokens = foldToAsciiTokens(companyName, true);
  if (umlautTokens.join('') !== baseTokens.join('') && matchesCoreTokensAgainstSld(umlautTokens, sld)) {
    return true;
  }

  return false;
}

/**
 * Filters raw provider search items down to at most 5 distinct `{ name, domain }`
 * candidates with valid public non-shared domains, stripping third-party image
 * URLs and all extra provider metadata.
 */
export function sanitizeProviderSearchCandidates(rawItems: ReadonlyArray<unknown>): CompanyLogoCandidate[] {
  const seenDomains = new Set<string>();
  const clean: CompanyLogoCandidate[] = [];

  for (const rawItem of rawItems) {
    if (clean.length >= MAX_SEARCH_CANDIDATES) break;
    if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;

    const record = rawItem as Record<string, unknown>;
    const rawName = typeof record.name === 'string' ? record.name.normalize('NFC').trim().replace(/\s+/g, ' ') : '';
    const rawDomain = typeof record.domain === 'string' ? record.domain.trim() : '';
    if (!rawName || rawName.length > 160 || !rawDomain) continue;

    const normalizedDomain = normalizeCandidatePublicDomain(rawDomain);
    if (normalizedDomain.ok === false) continue;

    if (seenDomains.has(normalizedDomain.domain)) continue;
    seenDomains.add(normalizedDomain.domain);

    clean.push({
      name: rawName,
      domain: normalizedDomain.domain,
    });
  }

  return clean;
}

export interface EvaluatedHints {
  kind: 'validated' | 'conflicting' | 'unvalidated' | 'none';
  domain?: string;
  provenance?: 'agent_hint' | 'job_link_hint';
  conflictingCandidates?: CompanyLogoCandidate[];
  unvalidatedAgentDomains: string[];
  unvalidatedListingDomains: string[];
}

/**
 * Evaluates agent hints (`job_companies.domain_hint`) and job listing links
 * (`jobs.link`) against the employer name. Shared hiring hosts are ignored.
 * Conflicting validated hints return `conflicting` so nothing guesses a winner.
 */
export function evaluateDomainHints(
  companyDisplayName: string,
  rawAgentHints: ReadonlyArray<string>,
  rawListingLinks: ReadonlyArray<string>
): EvaluatedHints {
  const validAgentByRegistrable = new Map<string, string>();
  const unvalidatedAgentByRegistrable = new Map<string, string>();
  for (const rawHint of rawAgentHints) {
    const parsed = normalizeCandidatePublicDomain(rawHint);
    if (parsed.ok === false) continue;
    const reg = getRegistrableDomain(parsed.domain);
    if (!reg) continue;
    if (doesDomainPlausiblyMatchEmployerName(companyDisplayName, parsed.domain)) {
      if (!validAgentByRegistrable.has(reg)) validAgentByRegistrable.set(reg, reg);
    } else {
      if (!unvalidatedAgentByRegistrable.has(reg)) unvalidatedAgentByRegistrable.set(reg, reg);
    }
  }

  const validListingByRegistrable = new Map<string, string>();
  const unvalidatedListingByRegistrable = new Map<string, string>();
  for (const rawLink of rawListingLinks) {
    const reg = extractListingRegistrableDomain(rawLink);
    if (!reg) continue;
    if (doesDomainPlausiblyMatchEmployerName(companyDisplayName, reg)) {
      if (!validListingByRegistrable.has(reg)) validListingByRegistrable.set(reg, reg);
    } else {
      if (!unvalidatedListingByRegistrable.has(reg)) unvalidatedListingByRegistrable.set(reg, reg);
    }
  }

  const allValidated = new Map<string, 'agent_hint' | 'job_link_hint'>();
  for (const reg of validAgentByRegistrable.values()) {
    allValidated.set(reg, 'agent_hint');
  }
  for (const reg of validListingByRegistrable.values()) {
    if (!allValidated.has(reg)) {
      allValidated.set(reg, 'job_link_hint');
    }
  }

  const unvalidatedAgentDomains = [...unvalidatedAgentByRegistrable.values()];
  const unvalidatedListingDomains = [...unvalidatedListingByRegistrable.values()];

  // Multiple distinct validated domains (e.g. acme.com and acme.de) -> conflicting evidence.
  if (allValidated.size > 1) {
    const conflictingCandidates: CompanyLogoCandidate[] = [...allValidated.keys()]
      .slice(0, MAX_SEARCH_CANDIDATES)
      .map((domain) => ({ name: companyDisplayName.trim(), domain }));
    return {
      kind: 'conflicting',
      conflictingCandidates,
      unvalidatedAgentDomains,
      unvalidatedListingDomains,
    };
  }

  if (allValidated.size === 1) {
    const [[domain, provenance]] = allValidated.entries();
    // If an explicit agent hint conflicts with this validated domain, refuse to guess.
    if (unvalidatedAgentDomains.some((agentDomain) => agentDomain !== domain)) {
      const conflictingCandidates: CompanyLogoCandidate[] = [domain, ...unvalidatedAgentDomains]
        .filter((d, idx, arr) => arr.indexOf(d) === idx)
        .slice(0, MAX_SEARCH_CANDIDATES)
        .map((d) => ({ name: companyDisplayName.trim(), domain: d }));
      return {
        kind: 'conflicting',
        conflictingCandidates,
        unvalidatedAgentDomains,
        unvalidatedListingDomains,
      };
    }
    return {
      kind: 'validated',
      domain,
      provenance,
      unvalidatedAgentDomains,
      unvalidatedListingDomains,
    };
  }

  if (unvalidatedAgentDomains.length > 0 || unvalidatedListingDomains.length > 0) {
    return {
      kind: 'unvalidated',
      unvalidatedAgentDomains,
      unvalidatedListingDomains,
    };
  }

  return {
    kind: 'none',
    unvalidatedAgentDomains: [],
    unvalidatedListingDomains: [],
  };
}

export type AutomaticSearchEvaluation =
  | {
      kind: 'exact';
      domain: string;
      provenance: 'provider_exact' | 'agent_hint' | 'job_link_hint';
      candidates: CompanyLogoCandidate[];
    }
  | {
      kind: 'ambiguous';
      candidates: CompanyLogoCandidate[];
    }
  | {
      kind: 'missing';
      candidates: [];
    };

/**
 * Evaluates sanitized Logo.dev Search candidates for automatic resolution.
 * Accepts ONLY one exact normalized name match with a valid domain and no
 * conflicting evidence. Provider ranking alone is never treated as proof.
 */
export function evaluateAutomaticSearchResult(
  companyDisplayName: string,
  candidates: ReadonlyArray<CompanyLogoCandidate>,
  hints: {
    unvalidatedAgentDomains?: ReadonlyArray<string>;
    unvalidatedListingDomains?: ReadonlyArray<string>;
  } = {}
): AutomaticSearchEvaluation {
  const bounded = candidates.slice(0, MAX_SEARCH_CANDIDATES);
  if (bounded.length === 0) {
    return { kind: 'missing', candidates: [] };
  }

  const targetNormalized = normalizeServerCompanyName(companyDisplayName);
  const exactMatches = bounded.filter(
    (candidate) => normalizeServerCompanyName(candidate.name) === targetNormalized
  );

  // Deduplicate exact matches by registrable domain so www/subdomain variants
  // of the same brand don't look like two distinct employers, while two
  // different domains (e.g. mercury.com and mercury.co.uk) remain ambiguous.
  const exactByRegistrable = new Map<string, CompanyLogoCandidate>();
  for (const match of exactMatches) {
    const reg = getRegistrableDomain(match.domain) ?? match.domain;
    if (!exactByRegistrable.has(reg)) {
      exactByRegistrable.set(reg, match);
    }
  }

  if (exactByRegistrable.size !== 1) {
    return { kind: 'ambiguous', candidates: bounded };
  }

  const [[exactRegistrable, exactCandidate]] = exactByRegistrable.entries();
  const agentHints = hints.unvalidatedAgentDomains ?? [];
  const listingHints = hints.unvalidatedListingDomains ?? [];

  // Conflicting explicit agent hint disagrees with the exact search result -> ambiguous.
  if (agentHints.length > 0) {
    const conflictingAgentHints = agentHints.filter((h) => h !== exactRegistrable);
    if (conflictingAgentHints.length > 0) {
      return { kind: 'ambiguous', candidates: bounded };
    }
    return {
      kind: 'exact',
      domain: exactCandidate.domain,
      provenance: 'agent_hint',
      candidates: bounded,
    };
  }

  if (listingHints.includes(exactRegistrable)) {
    return {
      kind: 'exact',
      domain: exactCandidate.domain,
      provenance: 'job_link_hint',
      candidates: bounded,
    };
  }

  return {
    kind: 'exact',
    domain: exactCandidate.domain,
    provenance: 'provider_exact',
    candidates: bounded,
  };
}
