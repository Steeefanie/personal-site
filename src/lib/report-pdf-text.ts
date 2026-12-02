import type { PDFFont } from 'pdf-lib';

const unitCharWidthCache = new WeakMap<PDFFont, Map<string, number>>();
const noLineStart = /[，。；：！？、）”》】]/u;
const noLineEnd = /[（“《【]/u;

const getUnitWidthMap = (font: PDFFont) => {
  let map = unitCharWidthCache.get(font);
  if (!map) {
    map = new Map();
    unitCharWidthCache.set(font, map);
  }
  return map;
};

const charUnitWidth = (unitWidths: Map<string, number>, font: PDFFont, char: string) => {
  let unitWidth = unitWidths.get(char);
  if (unitWidth === undefined) {
    unitWidth = font.widthOfTextAtSize(char, 1);
    unitWidths.set(char, unitWidth);
  }
  return unitWidth;
};

export function measurePdfTextWidth(text: string, size: number, font: PDFFont): number {
  if (!text) return 0;
  const unitWidths = getUnitWidthMap(font);
  let unitSum = 0;
  for (const char of text) {
    unitSum += charUnitWidth(unitWidths, font, char);
  }
  return unitSum * size;
}

export function wrapPdfText(text: string, width: number, size: number, font: PDFFont) {
  const unitWidths = getUnitWidthMap(font);
  const lines: string[] = [];
  let current = '';
  let currentUnits = 0;
  let lastChar = '';
  let lastCharUnits = 0;

  for (const char of text) {
    if (char === '\n') {
      lines.push(current);
      current = '';
      currentUnits = 0;
      lastChar = '';
      lastCharUnits = 0;
      continue;
    }
    const nextUnits = charUnitWidth(unitWidths, font, char);
    if (!current || (currentUnits + nextUnits) * size <= width) {
      current += char;
      currentUnits += nextUnits;
      lastChar = char;
      lastCharUnits = nextUnits;
      continue;
    }
    let carry = '';
    let carryUnits = 0;
    if (lastChar && (noLineStart.test(char) || noLineEnd.test(lastChar))) {
      carry = lastChar;
      current = current.slice(0, current.length - lastChar.length);
      carryUnits = lastCharUnits;
    }
    if (current) lines.push(current);
    current = carry + char;
    currentUnits = carryUnits + nextUnits;
    lastChar = char;
    lastCharUnits = nextUnits;
  }
  if (current) lines.push(current);
  return lines;
}

export function hasUnsupportedPdfGlyphs(value: unknown, fonts: readonly PDFFont[]): boolean {
  const supportedSets = fonts.map((font) => new Set(font.getCharacterSet()));
  const seen = new Set<object>();
  const checkString = (text: string): boolean => {
    for (let i = 0; i < text.length; i += 1) {
      const cp = text.codePointAt(i)!;
      if (cp > 0xffff) i += 1;
      if (cp === 10) continue;
      for (const supported of supportedSets) {
        if (!supported.has(cp)) return true;
      }
    }
    return false;
  };
  const visit = (node: unknown): boolean => {
    if (typeof node === 'string') return checkString(node);
    if (node && typeof node === 'object' && !seen.has(node)) {
      seen.add(node);
      for (const child of Object.values(node)) {
        if (visit(child)) return true;
      }
    }
    return false;
  };
  return visit(value);
}
