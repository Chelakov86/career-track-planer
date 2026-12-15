import { test, expect } from '@playwright/test';
import {
  COMPANY_MONOGRAM_PALETTES,
  NEUTRAL_FALLBACK_PALETTE,
  getCompanyMonogram,
  getCompanyMonogramVisual,
  normalizeCompanyName,
} from '../src/lib/companyMonogram';

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

test.describe('companyMonogram Unit Tests', () => {
  test('extracts expected monograms for multi-word, single-word, Unicode, single-char, and empty names', () => {
    expect(getCompanyMonogram('Deutsche Bahn')).toBe('DB');
    expect(getCompanyMonogram('Amazon')).toBe('AM');
    expect(getCompanyMonogram('Apple')).toBe('AP');
    expect(getCompanyMonogram('Adobe')).toBe('AD');
    expect(getCompanyMonogram('Ernst & Young')).toBe('EY');
    expect(getCompanyMonogram('3M')).toBe('3M');

    // Single usable character
    expect(getCompanyMonogram('X')).toBe('X');
    expect(getCompanyMonogram('  ä  ')).toBe('Ä');
    expect(getCompanyMonogram('A.')).toBe('A');

    // Unicode graphemes and NFC/NFD normalization
    expect(getCompanyMonogram('Cafe\u0301 Nord')).toBe('CN');
    expect(getCompanyMonogram('e\u0301clair')).toBe('ÉC');
    expect(getCompanyMonogram('Über GmbH')).toBe('ÜG');
    expect(getCompanyMonogram('東京電力')).toBe('東京');

    // Empty or unreadable legacy values fall back to null (neutral building icon)
    expect(getCompanyMonogram('')).toBeNull();
    expect(getCompanyMonogram('   \t\n  ')).toBeNull();
    expect(getCompanyMonogram('---')).toBeNull();
    expect(getCompanyMonogram('... & !!!')).toBeNull();
  });

  test('normalizes names with NFC, whitespace folding, and case folding while preserving punctuation and suffixes', () => {
    expect(normalizeCompanyName('  Microsoft  ')).toBe('microsoft');
    expect(normalizeCompanyName('MICROSOFT')).toBe('microsoft');
    expect(normalizeCompanyName('Deutsche   Bahn\tAG')).toBe('deutsche bahn ag');
    expect(normalizeCompanyName('Cafe\u0301 GmbH')).toBe(normalizeCompanyName('Café GmbH'));
  });

  test('produces distinct monograms and visual identities for Amazon, Apple, and Adobe', () => {
    const amazon = getCompanyMonogramVisual('Amazon');
    const apple = getCompanyMonogramVisual('Apple');
    const adobe = getCompanyMonogramVisual('Adobe');

    expect([amazon.monogram, apple.monogram, adobe.monogram]).toEqual(['AM', 'AP', 'AD']);
    const visualKeys = new Set([
      `${amazon.palette.id}:${amazon.motif}`,
      `${apple.palette.id}:${apple.motif}`,
      `${adobe.palette.id}:${adobe.motif}`,
    ]);
    expect(visualKeys.size).toBe(3);
  });

  test('derives identical visual output across case, whitespace, NFC/NFD, and call order', () => {
    const variants = [
      'Café   GmbH',
      '  cafe\u0301 gmbh  ',
      'CAFÉ GMBH',
    ];
    const visuals = variants.map((v) => getCompanyMonogramVisual(v));
    for (const visual of visuals) {
      expect(visual.monogram).toBe('CG');
      expect(visual.palette.id).toBe(visuals[0].palette.id);
      expect(visual.motif).toBe(visuals[0].motif);
    }

    // Reverse order remains identical
    const reversed = [...variants].reverse().map((v) => getCompanyMonogramVisual(v));
    expect(reversed[0]).toEqual(visuals[0]);
  });

  test('preserves grapheme clusters with combining marks and Indic conjuncts', () => {
    expect(getCompanyMonogram('किरण')).toBe('किर');
    expect(getCompanyMonogram('ক্ষত্রিয়')).toBe('ক্ষত্রি');
  });

  test('keeps the visual identity for Unicode case variants', () => {
    expect(getCompanyMonogramVisual('ΟΣ')).toEqual(getCompanyMonogramVisual('οσ'));
    expect(getCompanyMonogramVisual('ΟΣ')).toEqual(getCompanyMonogramVisual('ος'));
    expect(getCompanyMonogramVisual('Straße')).toEqual(getCompanyMonogramVisual('STRASSE'));
    expect(getCompanyMonogramVisual('ẞ')).toEqual(getCompanyMonogramVisual('ß'));
    expect(getCompanyMonogram('ß')).toBe('S');
  });

  test('returns neutral fallback palette for empty or unreadable company names', () => {
    for (const empty of ['', '   ', '---']) {
      const visual = getCompanyMonogramVisual(empty);
      expect(visual.monogram).toBeNull();
      expect(visual.palette).toEqual(NEUTRAL_FALLBACK_PALETTE);
    }
  });

  test('meets WCAG AA >= 4.5:1 contrast for every palette (over both background and motif) and excludes Signal Blue', () => {
    const allPalettes = [...COMPANY_MONOGRAM_PALETTES, NEUTRAL_FALLBACK_PALETTE];
    for (const palette of allPalettes) {
      const bgContrast = contrastRatio(palette.text, palette.background);
      const motifContrast = contrastRatio(palette.text, palette.motif);

      expect(bgContrast, `${palette.id} text vs background`).toBeGreaterThanOrEqual(4.5);
      expect(motifContrast, `${palette.id} text vs motif`).toBeGreaterThanOrEqual(4.5);

      const hexValues = [palette.background, palette.motif, palette.border, palette.text]
        .map((c) => c.toLowerCase());
      expect(hexValues).not.toContain('#135bec');
    }
  });
});
