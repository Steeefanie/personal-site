export const normalizeSearchText = (value: string): string => value
  .normalize('NFKC')
  .toLowerCase();

const MAX_TERM_LENGTH = 48;
const MAX_LIMIT = 2;
const ROW_BUFFER_SIZE = MAX_TERM_LENGTH + MAX_LIMIT + 2;
let rowBeforePrevious = new Uint8Array(ROW_BUFFER_SIZE);
let rowPrevious = new Uint8Array(ROW_BUFFER_SIZE);
let rowCurrent = new Uint8Array(ROW_BUFFER_SIZE);

// Banded optimal string alignment distance (insertions, deletions, substitutions,
// and adjacent letter swaps cost one). Returns limit + 1 if distance exceeds limit.
const boundedSpellingDistance = (query: string, word: string, limit: number): number => {
  const m = query.length;
  const n = word.length;
  if (Math.abs(m - n) > limit) return limit + 1;
  if (query === word) return 0;
  if (limit === 0) return 1;

  const inf = limit + 1;
  let beforePrevious = rowBeforePrevious;
  let previous = rowPrevious;
  let current = rowCurrent;

  const initMax = Math.min(n, limit);
  for (let column = 0; column <= initMax; column += 1) previous[column] = column;
  if (initMax + 1 <= n) previous[initMax + 1] = inf;

  for (let row = 1; row <= m; row += 1) {
    const start = Math.max(1, row - limit);
    const end = Math.min(n, row + limit);
    current[0] = row <= limit ? row : inf;
    if (start > 1) current[start - 1] = inf;
    if (end < n) current[end + 1] = inf;

    const queryChar = query.charCodeAt(row - 1);
    const prevQueryChar = row > 1 ? query.charCodeAt(row - 2) : 0;
    let rowMin = current[0];

    for (let column = start; column <= end; column += 1) {
      const wordChar = word.charCodeAt(column - 1);
      let cost = previous[column - 1] + (queryChar === wordChar ? 0 : 1);
      const deletion = previous[column] + 1;
      if (deletion < cost) cost = deletion;
      const insertion = current[column - 1] + 1;
      if (insertion < cost) cost = insertion;
      if (
        row > 1
        && column > 1
        && queryChar === word.charCodeAt(column - 2)
        && prevQueryChar === wordChar
      ) {
        const transposition = beforePrevious[column - 2] + 1;
        if (transposition < cost) cost = transposition;
      }
      current[column] = cost;
      if (cost < rowMin) rowMin = cost;
    }

    if (rowMin > limit) return inf;
    const next = beforePrevious;
    beforePrevious = previous;
    previous = current;
    current = next;
  }

  return previous[n];
};

export const indexSearchWords = (fields: readonly string[]): Map<string, number> => {
  const words = new Map<string, number>();
  fields.forEach((field, index) => {
    const weight = index === 0 ? 3 : 1;
    for (const word of field.match(/[a-z]+/g) ?? []) {
      const existing = words.get(word) ?? 0;
      if (weight > existing) words.set(word, weight);
    }
  });
  return words;
};

export const parseFuzzyQuery = (query: string): string[] | null => {
  // Keep short words and non-English queries strict; avoid loose substring fuzzing.
  if (!/^[a-z]+(?:[\s-]+[a-z]+)*$/.test(query)) return null;
  const terms = query.split(/[\s-]+/);
  if (terms.length > 8 || terms.every((term) => term.length < 4)
    || terms.some((term) => term.length > MAX_TERM_LENGTH)) return null;
  return terms;
};

export const fuzzySearchWordScore = (
  terms: readonly string[],
  words: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  // Validate exact-only short terms (< 4 chars) first for O(1) fail-fast before edit-distance scans.
  for (const term of terms) {
    if (term.length >= 4) continue;
    const exactWeight = words.get(term);
    if (!exactWeight) return 0;
    score += exactWeight + 1;
  }
  for (const term of terms) {
    if (term.length < 4) continue;
    const limit = term.length < 8 ? 1 : 2;
    const exactWeight = words.get(term);
    let best = exactWeight ? exactWeight + 1 : 0;
    if (best < 4) {
      const minPenalty = 1 / (limit + 1);
      for (const [word, weight] of words) {
        if (weight + 1 - minPenalty <= best) continue;
        if (Math.abs(term.length - word.length) > limit) continue;
        const distance = boundedSpellingDistance(term, word, limit);
        if (distance <= limit) {
          const candidate = weight + 1 - distance / (limit + 1);
          if (candidate > best) best = candidate;
        }
      }
    }
    if (!best) return 0;
    score += best;
  }
  return score / terms.length;
};

export const fuzzySearchScore = (query: string, fields: string[]): number => {
  const terms = parseFuzzyQuery(query);
  if (!terms) return 0;
  return fuzzySearchWordScore(terms, indexSearchWords(fields));
};
