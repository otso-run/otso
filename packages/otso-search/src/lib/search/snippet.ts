// Result snippets, built here instead of by FTS5's snippet().
//
// SQLite works out every selected column for each row it considers for the
// top of the ranking, not only the rows that end up on the page. For a broad
// query (a two-letter prefix, a very common word) that meant thousands of
// snippet() calls, each re-reading a document, to show a hundred: around two
// seconds on a large archive. Reading the page's text once and cutting the
// snippets from it takes a few milliseconds.
//
// The trade: FTS5 knows exactly which tokens matched (it stems, so "running"
// finds "runs"). This looks for the words as typed, then for shortened forms
// of them, and falls back to the start of the text when neither is there.

/** How much of each document is read to look for a passage to show. */
export const SNIPPET_SOURCE_CHARS = 50_000;

const WORDS_SHOWN = 32;
const WORDS_BEFORE_MATCH = 8;
const FALLBACK_CHARS = 200;
const ELLIPSIS = '...';

const WORD_CHAR = '[\\p{L}\\p{N}]';

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The words of a query, split the way the index's tokenizer splits text. */
export function queryTerms(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Matches any of the terms at the start of a word, through to the end of that
 * word. A one-character term has to be the whole word, as it is in the search.
 */
function termPattern(terms: string[]): RegExp | null {
  if (terms.length === 0) return null;
  const alternatives = terms.map((term) =>
    [...term].length > 1 ? `${escapeRegExp(term)}${WORD_CHAR}*` : `${escapeRegExp(term)}(?!${WORD_CHAR})`
  );
  return new RegExp(`(?<!${WORD_CHAR})(?:${alternatives.join('|')})`, 'giu');
}

/** Shorter forms of the longer terms, to catch what stemming matched ("running" → "runn", "run"). */
function shortened(terms: string[], drop: number): string[] {
  return terms.map((term) => {
    const chars = [...term];
    return chars.length - drop >= 3 ? chars.slice(0, chars.length - drop).join('') : term;
  });
}

/**
 * A short passage of `text` around the first place the query's words appear,
 * with each occurrence wrapped in <mark>. `text` may be the first
 * SNIPPET_SOURCE_CHARS of a longer document; pass `truncated` when it is.
 */
export function makeSnippet(text: string | null | undefined, terms: string[], truncated = false): string {
  if (!text) return '';

  let pattern: RegExp | null = null;
  let first = -1;
  for (let drop = 0; drop <= 4 && first === -1; drop++) {
    const candidate = drop === 0 ? terms : shortened(terms, drop);
    if (drop > 0 && candidate.every((term, i) => term === terms[i])) break;
    pattern = termPattern(candidate);
    if (!pattern) break;
    first = text.search(pattern);
  }

  if (first === -1 || !pattern) {
    const cut = text.length > FALLBACK_CHARS;
    return cut ? text.slice(0, FALLBACK_CHARS) + ELLIPSIS : text + (truncated ? ELLIPSIS : '');
  }

  // Walk back a few words from the match, then forward to the word budget
  let start = first;
  const before = [...text.slice(Math.max(0, first - 400), first).matchAll(/[\p{L}\p{N}]+/gu)];
  if (before.length > 0) {
    const from = before[Math.max(0, before.length - WORDS_BEFORE_MATCH)];
    start = Math.max(0, first - 400) + (from.index ?? 0);
    // Nothing but a few words before it: start from the very beginning
    if (before.length <= WORDS_BEFORE_MATCH && first <= 400) start = 0;
  } else if (first <= 400) {
    start = 0;
  }

  let end = text.length;
  let words = 0;
  const forward = /[\p{L}\p{N}]+/gu;
  forward.lastIndex = start;
  for (let m = forward.exec(text); m; m = forward.exec(text)) {
    words++;
    if (words === WORDS_SHOWN) {
      end = m.index + m[0].length;
      break;
    }
  }

  const passage = text.slice(start, end).replace(pattern, '<mark>$&</mark>');
  return (start > 0 ? ELLIPSIS : '') + passage + (end < text.length || truncated ? ELLIPSIS : '');
}
