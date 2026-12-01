import type { PDFFont } from 'pdf-lib';

const unitCharWidthCache = new WeakMap<PDFFont, Map<string, number>>();
const noLineStart = /[，。；：！？、）”》】]/u;
const noLineEnd = /[（“《【]$/u;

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
    if (noLineStart.test(char) || noLineEnd.test(current)) {
      carry = current.slice(-1);
      current = current.slice(0, -1);
      carryUnits = carry === lastChar ? lastCharUnits : charUnitWidth(unitWidths, font, carry);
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
