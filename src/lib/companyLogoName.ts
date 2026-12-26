// These forms are recognized only for logo search and provider comparison.
const GMBH = String.raw`g[.\s]*m[.\s]*b[.\s]*h`;
const CO = String.raw`c[.\s]*o`;
const KG = String.raw`k[.\s]*g`;
const LEGAL_FORM = new RegExp(
  String.raw`(?:^|[\s,(\-–—])(${GMBH}[.,\s]*&[.,\s]*${CO}[.,\s]*${KG}|${GMBH}|a[.\s]*g|${KG}a[.\s]*a|${KG}|s[.\s]*e|u[.\s]*g(?:\s*\(haftungsbeschränkt\))?|o[.\s]*h[.\s]*g|g[.\s]*b[.\s]*r)[.,\s)]*$`,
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
