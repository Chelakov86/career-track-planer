import { domainToUnicode } from 'node:url';
import { parse as parseDomain } from 'tldts';
import { splitGermanLegalForm } from '../../../src/lib/companyLogoName.js';
import {
  foldToAscii,
  getRegistrableDomain,
  isGenericEmployerWord,
  MAX_SEARCH_CANDIDATES,
  normalizeServerCompanyName,
  sanitizeProviderSearchCandidates,
  type CompanyLogoCandidate,
} from './search.js';

const GENERIC_BRAND_WORDS = new Set([
  'consulting', 'dienstleistungen', 'gesellschaft', 'holding', 'holdings',
  'industrie', 'international', 'services', 'solutions', 'systeme', 'systems', 'technologies',
]);

function isDistinctiveBrand(name: string): boolean {
  const words = name.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.some((word) =>
    (word.match(/\p{L}/gu)?.length ?? 0) >= 4 &&
    !isGenericEmployerWord(word) &&
    !GENERIC_BRAND_WORDS.has(word)
  );
}

function getProviderNameParts(name: string) {
  const full = normalizeServerCompanyName(name);
  const { base, form } = splitGermanLegalForm(full);
  const withAlias = /^([^()]*)\(([^()]+)\)([^()]*)$/u.exec(base);
  const mainName = withAlias ? normalizeServerCompanyName(withAlias[1] + ' ' + withAlias[3]) : base;
  const main = splitGermanLegalForm(mainName);
  return { full, base, form: form ?? main.form, main: main.base, alias: main.base ? withAlias?.[2].trim() : undefined };
}

function isShortenedBrand(long: string, short: string): boolean {
  // A complete word or sequence of words at an edge can be a brand.
  // Similar strings inside words carry no matching weight.
  return Boolean(short) && (long.startsWith(short + ' ') || long.endsWith(' ' + short));
}

function isInitialism(long: string, short: string): boolean {
  const words = long.match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.length > 1 && words.map((word) => [...word][0]).join('') === short.replace(/[.\s]/g, '');
}

function isPartialAbbreviation(long: string, short: string): boolean {
  const fullWords = long.match(/[\p{L}\p{N}]+/gu) ?? [];
  const shortWords = short.match(/[\p{L}\p{N}]+/gu) ?? [];
  return fullWords.length > 1 && fullWords.length === shortWords.length &&
    fullWords.some((word, index) => word !== shortWords[index]) &&
    fullWords.every((word, index) => shortWords[index].length >= 2 && word.startsWith(shortWords[index]));
}

type NameMatch = 'exact' | 'legal_form' | 'alias' | 'shortened' | 'abbreviation' | 'none';
const NAME_MATCH_RANK: Record<NameMatch, number> = {
  exact: 5, legal_form: 4, alias: 3, shortened: 2, abbreviation: 1, none: 0,
};

function compareProviderNames(target: ReturnType<typeof getProviderNameParts>, candidateName: string) {
  const candidate = getProviderNameParts(candidateName);
  if (target.full && target.full === candidate.full) return { match: 'exact' as const };
  const conflictingForms = Boolean(target.form && candidate.form && target.form !== candidate.form);
  if (target.base && target.base === candidate.base) {
    return {
      match: 'legal_form' as const,
      brand: target.base,
      conflictingForms,
    };
  }
  if (target.alias === candidate.base || candidate.alias === target.base) {
    const brand = target.alias === candidate.base ? candidate.base : target.base;
    return { match: 'alias' as const, brand, conflictingForms };
  }
  if ((target.alias && target.main === candidate.base) || (candidate.alias && candidate.main === target.base)) {
    return { match: 'shortened' as const };
  }
  if (isShortenedBrand(target.main, candidate.base) || isShortenedBrand(candidate.main, target.base)) {
    return { match: 'shortened' as const };
  }
  if (isInitialism(target.main, candidate.base) || isInitialism(candidate.main, target.base) ||
      isPartialAbbreviation(target.main, candidate.base) || isPartialAbbreviation(candidate.main, target.base)) {
    return { match: 'abbreviation' as const };
  }
  return { match: 'none' as const };
}

function compareProviderCandidates(name: string, candidates: ReadonlyArray<CompanyLogoCandidate>) {
  const target = getProviderNameParts(name);
  return candidates.slice(0, MAX_SEARCH_CANDIDATES).map((candidate) => {
    const registrable = getRegistrableDomain(candidate.domain);
    return {
      candidate,
      registrable,
      ...compareProviderNames(target, candidate.name),
    };
  }).filter((entry) => entry.registrable !== null)
    .sort((a, b) => NAME_MATCH_RANK[b.match] - NAME_MATCH_RANK[a.match]);
}

/** Stable ordering for manual review. A suggestion's rank confers no authority. */
export function rankCompanyLogoCandidates(
  query: string,
  candidates: ReadonlyArray<CompanyLogoCandidate>
): CompanyLogoCandidate[] {
  return compareProviderCandidates(query, candidates).map(({ candidate }) => candidate);
}

function domainMatchesBrand(brand: string, domain: string): boolean {
  const label = parseDomain(domain, { allowPrivateDomains: false }).domainWithoutSuffix;
  if (!label) return false;
  const compactLabel = label.replace(/-/g, '');
  if (label.startsWith('xn--')) {
    const unicodeLabel = normalizeServerCompanyName(domainToUnicode(label)).replace(/-/g, '');
    return brand.replace(/[^\p{L}\p{N}]/gu, '') === unicodeLabel;
  }
  return [false, true].some((expandUmlauts) => {
    const folded = foldToAscii(brand, expandUmlauts);
    return folded.replace(/[^\p{L}\p{N}]/gu, '') === compactLabel;
  });
}

export type AutomaticSearchEvaluation =
  | {
      kind: 'exact' | 'matched';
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

/** Applies automatic matching separately from suggestion ordering. */
export function evaluateAutomaticSearchResult(
  companyDisplayName: string,
  candidates: ReadonlyArray<CompanyLogoCandidate>,
  hints: {
    unvalidatedAgentDomains?: ReadonlyArray<string>;
    unvalidatedListingDomains?: ReadonlyArray<string>;
    missingListingDomain?: string;
  } = {}
): AutomaticSearchEvaluation {
  const compared = compareProviderCandidates(companyDisplayName, candidates);
  if (compared.length === 0) return { kind: 'missing', candidates: [] };

  const ranked = compared.map(({ candidate }) => candidate);
  const agentHints = hints.unvalidatedAgentDomains ?? [];
  const listingHints = hints.unvalidatedListingDomains ?? [];
  const { main } = getProviderNameParts(companyDisplayName);
  // A missing logo leaves a validated employer domain intact as evidence.
  // A dedicated recruiting domain can still fall back to the employer website.
  const triedDomain = getRegistrableDomain(hints.missingListingDomain);
  const triedEmployerDomain = triedDomain && domainMatchesBrand(main, triedDomain) ? triedDomain : null;
  const listingEvidence = triedEmployerDomain ? [...listingHints, triedEmployerDomain] : listingHints;
  const evidenceDomains = new Set([...agentHints, ...listingEvidence]);
  const ambiguous = (): AutomaticSearchEvaluation => {
    const suggestedDomains = new Set(compared.map(({ registrable }) => registrable));
    const extraHints = sanitizeProviderSearchCandidates(
      [...evidenceDomains].filter((domain) => !suggestedDomains.has(domain))
        .map((domain) => ({ name: companyDisplayName, domain }))
    );
    // Keep at least one place for a competing employer hint when the list is full.
    const extra = extraHints.slice(0, MAX_SEARCH_CANDIDATES - 1);
    return { kind: 'ambiguous', candidates: [...ranked.slice(0, MAX_SEARCH_CANDIDATES - extra.length), ...extra] };
  };
  // The persisted provider_exact value identifies unconfirmed provider discovery, including legal-form equivalence.
  const provenanceFor = (domain: string) =>
    agentHints.includes(domain) ? 'agent_hint' : listingHints.includes(domain) ? 'job_link_hint' : 'provider_exact';

  const exact = compared.filter(({ match }) => match === 'exact');
  if (exact.length > 0) {
    const { candidate, registrable } = exact[0];
    const conflictingListing = listingEvidence.some((domain) =>
      domain !== registrable && (domain === triedEmployerDomain ||
        (isDistinctiveBrand(main) && domainMatchesBrand(main, domain)))
    );
    if (!registrable || exact.some((entry) => entry.registrable !== registrable) ||
        agentHints.some((domain) => domain !== registrable) || conflictingListing) return ambiguous();
    return { kind: 'exact', domain: candidate.domain, provenance: provenanceFor(registrable), candidates: ranked };
  }

  // Competing hints and collisions between explicit legal forms require review.
  const legalMatches = compared.filter(({ match }) => match === 'legal_form');
  const matchingNames = legalMatches.length > 0 ? legalMatches : compared.filter(({ match }) => match === 'alias');
  if (evidenceDomains.size > 1 || matchingNames.some(({ conflictingForms }) => conflictingForms)) return ambiguous();

  const [evidenceDomain] = evidenceDomains;
  const eligible = evidenceDomain
    ? matchingNames.filter(({ registrable }) => registrable === evidenceDomain)
    : matchingNames;
  const first = eligible[0];
  if (!first?.brand || !first.registrable || !isDistinctiveBrand(first.brand) ||
      !domainMatchesBrand(first.brand, first.registrable) ||
      eligible.some(({ registrable }) => registrable !== first.registrable) ||
      (first.match !== 'legal_form' && !evidenceDomain)) return ambiguous();

  return {
    kind: 'matched',
    domain: first.candidate.domain,
    provenance: provenanceFor(first.registrable),
    candidates: ranked,
  };
}
