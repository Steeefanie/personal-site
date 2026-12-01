import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';

const source = stripTypeScriptTypes(
  readFileSync(new URL('../src/lib/search-normalization.ts', import.meta.url), 'utf8'),
);
const {
  fuzzySearchScore,
  fuzzySearchWordScore,
  indexSearchWords,
  normalizeSearchText,
  parseFuzzyQuery,
} = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

const referenceDistance = (query, word) => {
  let previous = Array.from({ length: word.length + 1 }, (_, index) => index);
  let beforePrevious = previous;
  for (let row = 1; row <= query.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= word.length; column += 1) {
      current[column] = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + (query[row - 1] === word[column - 1] ? 0 : 1),
      );
      if (
        row > 1
        && column > 1
        && query[row - 1] === word[column - 2]
        && query[row - 2] === word[column - 1]
      ) {
        current[column] = Math.min(current[column], beforePrevious[column - 2] + 1);
      }
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[word.length];
};

const referenceFuzzySearchScore = (query, fields) => {
  if (!/^[a-z]+(?:[\s-]+[a-z]+)*$/.test(query)) return 0;
  const terms = query.split(/[\s-]+/);
  if (terms.length > 8 || terms.every((term) => term.length < 4)
    || terms.some((term) => term.length > 48)) return 0;
  const words = new Map();
  fields.forEach((field, index) => {
    for (const word of field.match(/[a-z]+/g) ?? []) {
      words.set(word, Math.max(words.get(word) ?? 0, index === 0 ? 3 : 1));
    }
  });
  let score = 0;
  for (const term of terms) {
    const limit = term.length < 4 ? 0 : term.length < 8 ? 1 : 2;
    let best = 0;
    for (const [word, weight] of words) {
      if (Math.abs(term.length - word.length) > limit) continue;
      const distance = referenceDistance(term, word);
      if (distance <= limit) best = Math.max(best, weight + 1 - distance / (limit + 1));
    }
    if (!best) return 0;
    score += best;
  }
  return score / terms.length;
};

test('fuzzySearchScore matches reference OSA scoring on typos, transpositions, and short terms', () => {
  const cases = [
    ['whiskey sour', ['whiskey sour', 'classic citrus cocktail', 'bourbon lemon']],
    ['whiksey suro', ['whiskey sour', 'classic citrus cocktail', 'bourbon lemon']],
    ['the whiskye', ['the whiskey sour', 'classic drink', '']],
    ['the whiskye', ['classic drink', 'the whiskey sour', '']],
    ['tea whiskey', ['whiskey sour', 'a tea drink with whiskey', '']],
    ['generatro', ['fuse bead pattern generator', 'turn pixel images into bead charts', 'craft']],
    ['palworl servr', ['palworld dedicated server', 'guide for running a server', 'linux']],
    ['palworldd serverrr', ['palworld dedicated server', 'guide for running a server', 'linux']],
    ['ab cd ef', ['ab cd ef', '', '']],
    ['鸡尾酒', ['whiskey sour', 'classic cocktail', '']],
    ['a'.repeat(49), ['a'.repeat(49), '', '']],
    ['one two three four five six seven eight nine', ['one two three four five six seven eight nine', '', '']],
  ];

  for (const [query, fields] of cases) {
    const expected = referenceFuzzySearchScore(query, fields);
    const actual = fuzzySearchScore(query, fields);
    assert.ok(
      Math.abs(actual - expected) < 1e-12,
      `Mismatch for "${query}": expected ${expected}, got ${actual}`,
    );
    const parsed = parseFuzzyQuery(query);
    const preindexed = parsed ? fuzzySearchWordScore(parsed, indexSearchWords(fields)) : 0;
    assert.ok(
      Math.abs(preindexed - expected) < 1e-12,
      `Preindexed mismatch for "${query}": expected ${expected}, got ${preindexed}`,
    );
  }
});

test('banded distance matches reference across deterministic randomized word pairs', () => {
  let seed = 0x12345678;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed;
  };
  const alphabet = 'abcdef';
  const makeWord = (length) => {
    let out = '';
    for (let i = 0; i < length; i += 1) out += alphabet[next() % alphabet.length];
    return out;
  };
  const mutate = (word, edits) => {
    const chars = [...word];
    for (let i = 0; i < edits; i += 1) {
      const kind = next() % 4;
      const pos = chars.length ? next() % chars.length : 0;
      if (kind === 0 && chars.length > 1) {
        const swap = pos < chars.length - 1 ? pos : pos - 1;
        [chars[swap], chars[swap + 1]] = [chars[swap + 1], chars[swap]];
      } else if (kind === 1 && chars.length > 0) {
        chars[pos] = alphabet[next() % alphabet.length];
      } else if (kind === 2 && chars.length > 1) {
        chars.splice(pos, 1);
      } else {
        chars.splice(pos, 0, alphabet[next() % alphabet.length]);
      }
    }
    return chars.join('');
  };

  for (let i = 0; i < 400; i += 1) {
    const len = 4 + (next() % 10);
    const titleWord = makeWord(len);
    const descWord = mutate(titleWord, next() % 3);
    const query = mutate(titleWord, next() % 4);
    if (query.length < 4) continue;
    const fields = [titleWord, descWord, mutate(titleWord, 2)];
    const expected = referenceFuzzySearchScore(query, fields);
    const actual = fuzzySearchScore(query, fields);
    assert.ok(
      Math.abs(actual - expected) < 1e-12,
      `Random mismatch #${i} (${query} vs ${fields.join('/')}): expected ${expected}, got ${actual}`,
    );
  }
});

test('normalizeSearchText folds NFKC width and case', () => {
  assert.equal(normalizeSearchText('Ｆｕｓｅ－Ｂｅａｄ'), 'fuse-bead');
});
