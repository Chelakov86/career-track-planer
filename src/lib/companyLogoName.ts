// These forms are recognized only for logo search and provider comparison.
const GMBH = String.raw`g[.\s]*m[.\s]*b[.\s]*h`;
const CO = String.raw`c[.\s]*o`;
const KG = String.raw`k[.\s]*g`;
const LEGAL_FORM_PATTERNS = {
  'gmbh&cokg': String.raw`${GMBH}[.,\s]*&[.,\s]*${CO}[.,\s]*${KG}`,
  gmbh: GMBH,
  ag: String.raw`a[.\s]*g`,
  kgaa: String.raw`${KG}a[.\s]*a`,
  kg: KG,
  se: String.raw`s[.\s]*e`,
  ug: String.raw`u[.\s]*g(?:\s*\(haftungsbeschränkt\))?`,
  ohg: String.raw`o[.\s]*h[.\s]*g`,
  gbr: String.raw`g[.\s]*b[.\s]*r`,
};
export const GERMAN_LEGAL_SUFFIX_TOKENS = Object.keys(LEGAL_FORM_PATTERNS).filter((form) => !form.includes('&'));

const LEGAL_FORM = new RegExp(
  String.raw`(?:^|[\s,(\-–—])(${Object.values(LEGAL_FORM_PATTERNS).join('|')})[.,\s)]*$`,
  'iu'
);

export function splitGermanLegalForm(name: string): { base: string; form: string | null } {
  const match = LEGAL_FORM.exec(name);
  if (!match) return { base: name, form: null };
  return {
    base: name.slice(0, match.index).replace(/[\s,\-–—]+$/u, ''),
    form: match[1].toLowerCase().replace(/[.,\s]/gu, '').replace('(haftungsbeschränkt)', ''),
  };
}

const SALARY_OR_NOTE_RE =
  /(?:[€$£]\s*\d|\d\s*[€$£]|\b(?:eur|usd|gbp|chf)\s*\d|\d\s*(?:eur|usd|gbp|chf)\b|\b\d{2,3}k\b)/i;
const BULLET_LIST_RE = /(?:^|\s)[-*•▪◦]\s+\S/;
const ALLOWED_ABBREV_PREFIX_RE = /\b(?:dr|mr|mrs|ms|prof|st|co|inc|ltd|corp|u\.s|u\.k)\.$/i;

export function looksLikeMultiSentenceOrNotes(text: string): boolean {
  if (BULLET_LIST_RE.test(text) || SALARY_OR_NOTE_RE.test(text) || /;\s+\S|:\s+\S/.test(text)) return true;

  // Mask punctuation inside the recognized suffix. Keep the boundary before it.
  const legalForm = LEGAL_FORM.exec(text);
  const sentenceText = legalForm ? text.slice(0, legalForm.index) + ' GmbH' : text;
  const sentenceBreaks = sentenceText.matchAll(/([\p{L}\p{N}.]+)([.!?])(?=\s+\S)/gu);
  for (const [, word, punctuation] of sentenceBreaks) {
    if (punctuation !== '.' || (word.length > 2 && !ALLOWED_ABBREV_PREFIX_RE.test(word + '.'))) return true;
  }
  return false;
}
