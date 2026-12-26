import { splitGermanLegalForm } from './companyLogoName';
import { isReservedExampleDomain, normalizeCompanyWebsite, type CompanyWebsiteValidationError } from './companyDomain';

export const MAX_COMPANY_SEARCH_NAME_LENGTH = 120;
export const MAX_COMPANY_SEARCH_WORDS = 8;
export const MAX_COMPANY_RAW_SEARCH_QUERY_LENGTH = 2048;

export type CompanySearchQueryError =
  | 'empty'
  | 'too_long'
  | 'contact_info'
  | 'pasted_notes'
  | 'shared_hiring_host'
  | 'invalid_domain';

export type PreparedCompanySearchQuery =
  | { ok: true; kind: 'domain' | 'name'; query: string }
  | { ok: false; error: CompanySearchQueryError };

const EMAIL_RE = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const CONTACT_SCHEME_RE = /\b(?:mailto|tel):/i;
const PHONE_CANDIDATE_RE = /(?:(?:\+|00)\d{1,3}[\s.-]?)?(?:\(?\d{2,4}\)?[\s.-]?){2,}\d{2,4}/g;
const EMBEDDED_URL_RE = /\b(?:https?:\/\/|www\.)\S+/gi;
const SALARY_OR_NOTE_RE =
  /(?:[€$£]\s*\d|\d\s*[€$£]|\b(?:eur|usd|gbp|chf)\s*\d|\d\s*(?:eur|usd|gbp|chf)\b|\b\d{2,3}k\b)/i;
const BULLET_LIST_RE = /(?:^|\s)[-*•▪◦]\s+\S/;
const ALLOWED_ABBREV_PREFIX_RE = /\b(?:dr|mr|mrs|ms|prof|st|co|inc|ltd|corp|u\.s|u\.k)\.$/i;
const URL_OR_DOMAIN_HINT_RE =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|www\.|\/\/|\S+@\S+\/|\d{1,3}(?:\.\d{1,3}){3}(?:[:/?#]|$)|\[[0-9a-f:]+\])/i;

function containsPhoneNumber(text: string): boolean {
  const matches = text.match(PHONE_CANDIDATE_RE);
  if (!matches) return false;
  return matches.some((chunk) => {
    const digits = chunk.replace(/\D/g, '');
    return digits.length >= 7;
  });
}

function looksLikeMultiSentenceOrNotes(text: string): boolean {
  if (BULLET_LIST_RE.test(text)) return true;
  if (SALARY_OR_NOTE_RE.test(text)) return true;
  if (/;\s+\S|:\s+\S/.test(text)) return true;

  // Detect sentence boundaries (". ", "! ", "? ") while permitting short
  // corporate abbreviations like "Dr. Oetker", "St. Jude", or "Co. KG".
  const sentenceBreakRe = /([A-Za-z0-9\p{L}\p{N}.]+)([.!?])\s+\S/gu;
  const { base: withoutLegalForm } = splitGermanLegalForm(text);
  let sentenceBreaks = 0;
  let match: RegExpExecArray | null;
  while ((match = sentenceBreakRe.exec(withoutLegalForm)) !== null) {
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

/**
 * Sanitizes a company name before sending it to Logo.dev Brand Search.
 * Strips embedded URLs and rejects contact information (emails/phones) or
 * pasted notes/sentences so sensitive job-application text never leaves the app.
 */
export function sanitizeCompanySearchName(
  raw: string | null | undefined
): { ok: true; query: string } | { ok: false; error: CompanySearchQueryError } {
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
  if (normalized.length > MAX_COMPANY_RAW_SEARCH_QUERY_LENGTH) {
    return { ok: false, error: 'too_long' };
  }
  if (EMAIL_RE.test(normalized) || CONTACT_SCHEME_RE.test(normalized)) {
    return { ok: false, error: 'contact_info' };
  }

  // Strip embedded URLs before length, phone-number, and note checks so realistic
  // job links containing long numeric IDs (e.g. LinkedIn job IDs) are removed
  // cleanly instead of tripping phone/length heuristics.
  const stripped = normalized.replace(EMBEDDED_URL_RE, ' ').trim().replace(/\s+/g, ' ');
  if (!stripped || !/[\p{L}\p{N}]/u.test(stripped)) {
    return { ok: false, error: 'empty' };
  }
  if (stripped.length > MAX_COMPANY_SEARCH_NAME_LENGTH) {
    return { ok: false, error: 'too_long' };
  }
  if (isReservedExampleDomain(stripped)) return { ok: false, error: 'invalid_domain' };
  if (stripped.includes('@') || stripped.includes('://') || containsPhoneNumber(stripped)) {
    return { ok: false, error: 'contact_info' };
  }
  if (looksLikeMultiSentenceOrNotes(stripped)) {
    return { ok: false, error: 'pasted_notes' };
  }

  const words = stripped.split(' ').filter(Boolean);
  if (words.length > MAX_COMPANY_SEARCH_WORDS) {
    return { ok: false, error: 'pasted_notes' };
  }

  return { ok: true, query: stripped };
}

function mapWebsiteValidationError(error: CompanyWebsiteValidationError): CompanySearchQueryError {
  if (error === 'shared_hiring_host') return 'shared_hiring_host';
  if (error === 'too_long') return 'too_long';
  return 'invalid_domain';
}

function looksLikeExplicitWebsiteInput(trimmed: string): boolean {
  if (URL_OR_DOMAIN_HINT_RE.test(trimmed)) return true;
  if (/\s/.test(trimmed)) return false;
  if (trimmed.includes('/') || trimmed.includes(':')) return true;
  if (trimmed.includes('.')) {
    // Bare domain like "stripe.com" or "localhost.local" (excluding email addresses handled separately).
    return !trimmed.includes('@');
  }
  return false;
}

/**
 * Prepares an explicit user search query (either a public employer website/domain
 * or a sanitized company name) for `POST /api/company-logos/search`.
 */
export function prepareExplicitSearchInput(raw: string | null | undefined): PreparedCompanySearchQuery {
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

  // Reject emails and contact schemes before attempting website normalization.
  if (EMAIL_RE.test(trimmed) || CONTACT_SCHEME_RE.test(trimmed)) {
    return { ok: false, error: 'contact_info' };
  }

  if (looksLikeExplicitWebsiteInput(trimmed)) {
    const website = normalizeCompanyWebsite(trimmed);
    if (website.ok === true && website.domain) {
      return { ok: true, kind: 'domain', query: website.domain };
    }
    if (website.ok === false) {
      // Allow brand names containing a dot that are not URLs only when they fail
      // purely as non-ICANN brand stylings (e.g. "Yahoo." or "C.H.Robinson") —
      // never bypass shared_hiring_host, protocol, credentials, IP, port, or private host checks!
      if (
        website.error === 'shared_hiring_host' ||
        website.error === 'credentials_not_allowed' ||
        website.error === 'ip_not_allowed' ||
        website.error === 'private_host_not_allowed' ||
        website.error === 'port_not_allowed' ||
        website.error === 'invalid_protocol' ||
        website.error === 'too_long' ||
        trimmed.includes('://') ||
        trimmed.includes('/')
      ) {
        return { ok: false, error: mapWebsiteValidationError(website.error) };
      }
    }
  }

  const sanitizedName = sanitizeCompanySearchName(trimmed);
  if (sanitizedName.ok === false) {
    return sanitizedName;
  }

  return { ok: true, kind: 'name', query: sanitizedName.query };
}

/**
 * Computes the exact outgoing search query that will be sent to Logo.dev from
 * the editor's current company name and optional employer website fields.
 * Never reads or sends the job listing link, position, notes, or user ID.
 */
export function buildEditorOutgoingSearchPreview(
  companyName: string | null | undefined,
  employerWebsite: string | null | undefined
): PreparedCompanySearchQuery {
  const trimmedWebsite = (employerWebsite ?? '').trim();
  if (trimmedWebsite) {
    const website = normalizeCompanyWebsite(trimmedWebsite);
    if (website.ok === true && website.domain) {
      return { ok: true, kind: 'domain', query: website.domain };
    }
    if (website.ok === false) {
      return { ok: false, error: mapWebsiteValidationError(website.error) };
    }
  }

  return prepareExplicitSearchInput(companyName);
}
