/** Optional editorial emphasis, shared by report validation, HTML and PDF. */
export const emphasisLimits = { minLength: 4, maxLength: 36, maxRatio: .5 };
const MAX_EMPHASIS_ENTRIES = 64;
export type EmphasisRange = { start: number; end: number };
/** Positions refer to the original paragraph, before indentation or PDF wrapping. */
export type ResolvedEmphasis = ReadonlyMap<string, readonly EmphasisRange[]>;
export type ReportEmphasis = readonly string[] | ResolvedEmphasis;
const countCodePoints = (text: string, stopAfter = Infinity): number => {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i += 1;
    }
    count += 1;
    if (count > stopAfter) return count;
  }
  return count;
};
const countOccurrences = (text: string, needle: string, stopAt: number): number => {
  let count = 0;
  let index = 0;
  while ((index = text.indexOf(needle, index)) !== -1) {
    count += 1;
    if (count >= stopAt) return count;
    index += needle.length;
  }
  return count;
};

export function literalEmphasis(value: unknown, body: string | string[]): string[] {
  if (!Array.isArray(value)) return [];
  const paragraphs = Array.isArray(body) ? body : [body];
  const seen = new Set<string>();
  const candidates: Array<{ text: string; length: number }> = [];
  const maxUtf16 = emphasisLimits.maxLength * 2;
  const entryCap = Math.min(value.length, MAX_EMPHASIS_ENTRIES);
  for (let i = 0; i < entryCap; i += 1) {
    const entry = value[i];
    if (typeof entry !== 'string' || entry.length < emphasisLimits.minLength || entry.length > maxUtf16 || seen.has(entry)) continue;
    seen.add(entry);
    const length = countCodePoints(entry, emphasisLimits.maxLength);
    if (length >= emphasisLimits.minLength && length <= emphasisLimits.maxLength) {
      candidates.push({ text: entry, length });
    }
  }
  if (candidates.length === 0) return [];

  const uniqueCache = new Map<string, boolean>();
  const isUniqueAcrossBody = (candidate: string) => {
    const cached = uniqueCache.get(candidate);
    if (cached !== undefined) return cached;
    let total = 0;
    for (const text of paragraphs) {
      total += countOccurrences(text, candidate, 2 - total);
      if (total > 1) break;
    }
    const unique = total === 1;
    uniqueCache.set(candidate, unique);
    return unique;
  };

  const selected: string[] = [];
  for (const paragraph of paragraphs) {
    const maxAllowed = countCodePoints(paragraph.trim()) * emphasisLimits.maxRatio;
    const phrase = candidates.find(candidate => (
      candidate.length <= maxAllowed
      && paragraph.includes(candidate.text)
      // Repeated labels do not carry a unique emphasis position. Keep ordinary
      // text rather than highlighting every occurrence or guessing its meaning.
      && isUniqueAcrossBody(candidate.text)
    ));
    if (phrase) selected.push(phrase.text);
  }
  return selected;
}

export function resolveEmphasis(value: unknown, body: string | string[], structuralText: string[] = []): ResolvedEmphasis {
  const paragraphs = Array.isArray(body) ? body : [body];
  const candidates: string[] = [];
  if (Array.isArray(value)) {
    const entryCap = Math.min(value.length, MAX_EMPHASIS_ENTRIES);
    const maxUtf16 = emphasisLimits.maxLength * 2;
    for (let i = 0; i < entryCap; i += 1) {
      const entry = value[i];
      if (typeof entry !== 'string' || entry.length < emphasisLimits.minLength || entry.length > maxUtf16) continue;
      if (!structuralText.some(text => text.includes(entry))) candidates.push(entry);
    }
  }
  const phrases = literalEmphasis(candidates, paragraphs);
  return new Map(paragraphs.map(text => {
    for (const phrase of phrases) {
      const start = text.indexOf(phrase);
      if (start >= 0) return [text, [{ start, end: start + phrase.length }]];
    }
    return [text, []];
  }));
}

export function paragraphEmphasis(text: string, emphasis: ReportEmphasis = []): readonly EmphasisRange[] {
  return (Array.isArray(emphasis) ? resolveEmphasis(emphasis, text) : emphasis as ResolvedEmphasis).get(text) ?? [];
}

export function emphasisRuns(text: string, emphasis: ReportEmphasis = [], range = { start: 0, end: text.length }) {
  const start = Math.max(0, range.start);
  const end = Math.min(text.length, range.end);
  if (start >= end) return [];

  const selected = paragraphEmphasis(text, emphasis);
  if (selected.length === 0) return [{ text: text.slice(start, end), bold: false }];

  const clipped: EmphasisRange[] = [];
  for (const span of selected) {
    const s = Math.max(start, span.start);
    const e = Math.min(end, span.end);
    if (s < e) clipped.push({ start: s, end: e });
  }
  if (clipped.length === 0) return [{ text: text.slice(start, end), bold: false }];
  if (clipped.length > 1) clipped.sort((a, b) => a.start - b.start || a.end - b.end);

  const runs: { text: string; bold: boolean }[] = [];
  let cursor = start;
  for (const span of clipped) {
    const s = Math.max(cursor, span.start);
    const e = Math.max(cursor, span.end);
    if (s > cursor) runs.push({ text: text.slice(cursor, s), bold: false });
    if (e > s) {
      const prev = runs.at(-1);
      if (prev && prev.bold) prev.text += text.slice(s, e);
      else runs.push({ text: text.slice(s, e), bold: true });
      cursor = e;
    }
  }
  if (cursor < end) runs.push({ text: text.slice(cursor, end), bold: false });
  return runs;
}
