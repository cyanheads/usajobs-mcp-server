/**
 * @fileoverview Operator spelling matters only in job searches, before normalization removes case.
 * @module services/announcements/keyword-terms
 */

import { toWords } from './word-match.js';

const CLOSERS = new Map([
  ['"', '"'],
  ["'", "'"],
  ['“', '”'],
  ['‘', '’'],
  ['(', ')'],
]);

/** Read a minus-prefixed word or a delimited phrase in one pass, even with a missing closer. */
export function minusTerms(keywords: string): string[] {
  const terms = new Set<string>();
  const tokens = keywords.split(/[\s,;]+/u);
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token || !/^[-−–]["'“‘(]?[\p{L}\p{N}]/u.test(token)) continue;
    const closer = CLOSERS.get(token.charAt(1));
    const start = i;
    if (closer) {
      while (i + 1 < tokens.length && !tokens[i]?.endsWith(closer)) i++;
    }
    const phrase = tokens.slice(start, i + 1).join(' ');
    const normalized = toWords(phrase).join(' ');
    if (normalized) terms.add(normalized);
  }
  return [...terms];
}

/** Keep token boundaries for advice, including a grade or a code typed as one term. */
export function keywordTerms(keywords: string) {
  const tokens = keywords
    .split(/[\s,;]+/u)
    .map((token) => ({ token, words: toWords(token) }))
    .filter(({ words }) => words.length > 0);
  const mixed = /\p{Ll}/u.test(keywords);
  let or = false;
  let not = false;
  let lowercaseOr = false;
  let lowercaseNot = false;
  const terms = tokens.filter(({ token }, index) => {
    if (index === tokens.length - 1) return true;
    if (mixed && token === 'NOT') not = true;
    if (index === 0) return true;
    if (mixed && token === 'AND') return false;
    if (mixed && token === 'OR') or = true;
    if (token === 'or') lowercaseOr = true;
    if (token === 'not') lowercaseNot = true;
    return true;
  });
  return { terms, or, not, lowercaseOr, lowercaseNot };
}
