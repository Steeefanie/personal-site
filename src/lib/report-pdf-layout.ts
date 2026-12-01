import { beginText, endText, popGraphicsState, pushGraphicsState, setCharacterSpacing, setFontAndSize, setFillingColor, setTextMatrix, showText, type PDFFont, type PDFPage, type RGB } from 'pdf-lib';
import { measurePdfTextWidth, wrapPdfText } from './report-pdf-text.ts';
import { emphasisRuns, paragraphEmphasis, type ReportEmphasis, type ResolvedEmphasis } from './report-emphasis.ts';

export type PdfTextRow = { runs: { text: string; bold: boolean }[]; spacing: number };
export type PdfTextBlock = { rows: PdfTextRow[]; leading: number; height: number };

const pageFontKeys = new WeakMap<PDFPage, WeakMap<PDFFont, ReturnType<PDFPage['node']['newFontDictionary']>>>();

const fontKeyForPage = (page: PDFPage, font: PDFFont) => {
  let fonts = pageFontKeys.get(page);
  if (!fonts) {
    fonts = new WeakMap();
    pageFontKeys.set(page, fonts);
  }
  let key = fonts.get(font);
  if (!key) {
    key = page.node.newFontDictionary(font.name, font.ref);
    fonts.set(font, key);
  }
  return key;
};

export function layoutPdfRichText(text: string, width: number, size: number, regular: PDFFont, semibold: PDFFont, emphasis: ReportEmphasis = [], indent = false): PdfTextBlock {
  const prefix = indent ? '　　' : '', source = prefix + text;
  const positions: ResolvedEmphasis = new Map([[source, paragraphEmphasis(text, emphasis).map(r => ({ start: r.start + prefix.length, end: r.end + prefix.length }))]]);
  const lines = wrapPdfText(source, width, size, regular);
  let offset = 0;
  const rows = lines.map((row, index) => {
    const start = source.indexOf(row, offset);
    const runs = emphasisRuns(source, positions, { start, end: start + row.length });
    offset = start + row.length;
    const justify = index < lines.length - 1 && row.length > 1;
    const rowWidth = justify
      ? runs.reduce((sum, run) => sum + measurePdfTextWidth(run.text, size, run.bold ? semibold : regular), 0)
      : 0;
    return { runs, spacing: justify ? Math.max(0, (width - rowWidth) / (row.length - 1)) : 0 };
  });
  return { rows, leading: size * 1.8, height: rows.length * size * 1.8 };
}

export function drawPdfText(page: PDFPage, text: string, x: number, y: number, size: number, color: RGB, font: PDFFont) {
  const key = fontKeyForPage(page, font);
  page.pushOperators(pushGraphicsState(), beginText(), setFontAndSize(key, size), setFillingColor(color), setTextMatrix(1, 0, 0, 1, x, y), showText(font.encodeText(text)), endText(), popGraphicsState());
}

export function drawPdfTextRows(page: PDFPage, rows: PdfTextRow[], x: number, top: number, size: number, color: RGB, regular: PDFFont, semibold: PDFFont, pageHeight: number) {
  rows.forEach((row, index) => {
    let left = x;
    const lastRunIndex = row.runs.length - 1;
    row.runs.forEach((run, runIndex) => {
      const font = run.bold ? semibold : regular;
      const key = fontKeyForPage(page, font);
      page.pushOperators(beginText(), setFontAndSize(key, size), setFillingColor(color), setTextMatrix(1, 0, 0, 1, left, pageHeight - top - index * size * 1.8 - size), setCharacterSpacing(row.spacing), showText(font.encodeText(run.text)), setCharacterSpacing(0), endText());
      if (runIndex < lastRunIndex) {
        left += measurePdfTextWidth(run.text, size, font) + run.text.length * row.spacing;
      }
    });
  });
  return rows.length * size * 1.8;
}

export function pdfNeedsPage(top: number, height: number, bottom: number) { return top + height > bottom; }

export function layoutPdfCard(
  card: { title: string; body: string[]; emphasis?: ReportEmphasis },
  width: number,
  size: number,
  regular: PDFFont,
  semibold: PDFFont,
  labelHeight = 22,
) {
  const titleRows = wrapPdfText(card.title, width - 30, 13, semibold);
  const headerHeight = 30 + labelHeight + titleRows.length * 19 + 12;
  const bodyBlocks = card.body.map(text => layoutPdfRichText(text, width - 30, size, regular, semibold, card.emphasis));
  const height = headerHeight + bodyBlocks.reduce((sum, block) => sum + block.height + 10, 0);
  return { titleRows, bodyBlocks, headerHeight, height };
}
