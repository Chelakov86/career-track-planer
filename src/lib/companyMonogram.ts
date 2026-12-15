export type CompanyMonogramMotif =
  | 'corner-arc'
  | 'diagonal-band'
  | 'nested-frame'
  | 'split-wedge'
  | 'dot-grid'
  | 'diamond-cut';

export interface CompanyMonogramPalette {
  id: string;
  background: string;
  motif: string;
  border: string;
  text: string;
}

export interface CompanyMonogramVisual {
  normalizedName: string;
  monogram: string | null;
  palette: CompanyMonogramPalette;
  motif: CompanyMonogramMotif;
}

/**
 * Muted architectural tints that stay independent of theme and status colors,
 * never use Signal Blue (#135bec), and maintain >= 4.5:1 WCAG AA contrast
 * between `text` and both `background` and `motif`.
 */
export const COMPANY_MONOGRAM_PALETTES: readonly CompanyMonogramPalette[] = [
  { id: 'slate-indigo', background: '#e9edf5', motif: '#d7dfee', border: '#cbd5e8', text: '#243454' },
  { id: 'sage', background: '#e7f1ec', motif: '#d4e6dd', border: '#c3dacd', text: '#1d4434' },
  { id: 'plum', background: '#f0eaf4', motif: '#e2d7ea', border: '#d4c4e0', text: '#432859' },
  { id: 'sand', background: '#f5efe6', motif: '#e9decb', border: '#ddd0ba', text: '#543c1a' },
  { id: 'rosewood', background: '#f5eaee', motif: '#ead6de', border: '#dec3cd', text: '#5c2437' },
  { id: 'teal-mist', background: '#e6f2f2', motif: '#d1e7e7', border: '#bedada', text: '#194547' },
  { id: 'terracotta', background: '#f6ece6', motif: '#ebdacd', border: '#dfc9b9', text: '#5f2f19' },
  { id: 'olive', background: '#eef1e6', motif: '#dfe5cf', border: '#cfd8bb', text: '#37441c' },
  { id: 'steel', background: '#e8f0f4', motif: '#d5e4ec', border: '#c2d6e1', text: '#1e3f52' },
  { id: 'mauve', background: '#f2ebf1', motif: '#e5d8e3', border: '#d7c5d4', text: '#4d2948' },
  { id: 'ochre', background: '#f4f0e4', motif: '#e8e0ca', border: '#dbd1b6', text: '#4f4016' },
  { id: 'cedar', background: '#efeae7', motif: '#e1d7d2', border: '#d2c5be', text: '#49332a' },
];

export const NEUTRAL_FALLBACK_PALETTE: CompanyMonogramPalette = {
  id: 'neutral',
  background: '#f1f5f9',
  motif: '#e2e8f0',
  border: '#cbd5e1',
  text: '#475569',
};

export const COMPANY_MONOGRAM_MOTIFS: readonly CompanyMonogramMotif[] = [
  'corner-arc',
  'diagonal-band',
  'nested-frame',
  'split-wedge',
  'dot-grid',
  'diamond-cut',
];

const USABLE_CHAR_REGEX = /[\p{L}\p{N}]/u;

const graphemeSegmenter =
  typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

export function segmentGraphemes(text: string): string[] {
  if (!text) return [];
  if (graphemeSegmenter) {
    return Array.from(graphemeSegmenter.segment(text), (part) => part.segment);
  }
  return Array.from(text);
}

/**
 * Normalize a company name for deterministic identity/visual hashing:
 * Unicode NFC, trimmed and collapsed whitespace, locale-independent lowercase.
 * Retains punctuation and legal suffixes.
 */
export function normalizeCompanyName(name: string): string {
  if (!name) return '';
  return name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function uppercaseSingleGrapheme(grapheme: string): string {
  const upper = grapheme.toUpperCase();
  const segments = segmentGraphemes(upper);
  return segments[0] ?? upper;
}

/**
 * Extract a 1–2 grapheme monogram from a company name:
 * - First usable grapheme of the first two words (e.g. Deutsche Bahn -> DB)
 * - First two usable graphemes of a single word (e.g. Amazon -> AM, Apple -> AP, Adobe -> AD)
 * - One usable grapheme for a one-character name
 * - null for empty or unreadable legacy values (renders neutral building icon)
 */
export function getCompanyMonogram(name: string): string | null {
  if (!name) return null;
  const cleaned = name.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;

  const usableWords = cleaned
    .split(' ')
    .map((word) => segmentGraphemes(word).filter((g) => USABLE_CHAR_REGEX.test(g)))
    .filter((graphemes) => graphemes.length > 0);

  if (usableWords.length === 0) {
    return null;
  }

  if (usableWords.length >= 2) {
    return `${uppercaseSingleGrapheme(usableWords[0][0])}${uppercaseSingleGrapheme(usableWords[1][0])}`;
  }

  const [word] = usableWords;
  if (word.length === 1) {
    return uppercaseSingleGrapheme(word[0]);
  }

  return `${uppercaseSingleGrapheme(word[0])}${uppercaseSingleGrapheme(word[1])}`;
}

/**
 * Deterministic 32-bit FNV-1a hash with Murmur3 finalizer avalanche
 * so short similar names (e.g. amazon, apple, adobe) spread cleanly.
 */
function hashString(input: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

export function getCompanyMonogramVisual(name: string): CompanyMonogramVisual {
  const normalizedName = normalizeCompanyName(name);
  const monogram = getCompanyMonogram(name);

  if (!monogram) {
    return {
      normalizedName,
      monogram: null,
      palette: NEUTRAL_FALLBACK_PALETTE,
      motif: 'nested-frame',
    };
  }

  const paletteIndex = hashString(`palette:${normalizedName}`) % COMPANY_MONOGRAM_PALETTES.length;
  const motifIndex = hashString(`motif:${normalizedName}`) % COMPANY_MONOGRAM_MOTIFS.length;

  return {
    normalizedName,
    monogram,
    palette: COMPANY_MONOGRAM_PALETTES[paletteIndex],
    motif: COMPANY_MONOGRAM_MOTIFS[motifIndex],
  };
}
