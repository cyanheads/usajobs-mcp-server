/**
 * @fileoverview Keyword matching. A query and a text are cut into words the same way, then
 * compared word by word. There is no fuzzy matching.
 * @module services/announcements/word-match
 */

/** Shorter query words must match a whole word, or `it` would find every "items". */
const MIN_PREFIX_LENGTH = 3;

const DIACRITICS = /\p{M}+/gu;
/** Dropped, so that "Veteran's" and "Veterans" are one word. Includes the Hawaiian okina. */
const APOSTROPHES = /['\u{2018}\u{2019}\u{02bb}]/gu;
/** Single letters joined by dots: "U.S.", "D.C.", and the "U.S" of "U.S-based". */
const INITIALISM = /(?<![\p{L}\p{N}])\p{L}(?:\.\p{L})+(?![\p{L}\p{N}])/gu;
const WORD = /[\p{L}\p{N}]+/gu;

/** Splits text into comparable words: lowercase, no diacritics, "U.S." as "us", "&" as "and". */
export function toWords(text: string): string[] {
  const plain = text
    .normalize('NFKD')
    .replace(DIACRITICS, '')
    .replace(APOSTROPHES, '')
    .replace(INITIALISM, (letters) => letters.replaceAll('.', ''))
    .replaceAll('&', ' and ')
    .toLowerCase();
  return plain.match(WORD) ?? [];
}

/** Whether every query word matches a word of the text: a prefix from three characters, else the whole word. */
export function matchesEveryWord(query: readonly string[], text: readonly string[]): boolean {
  return query.every((wanted) =>
    wanted.length < MIN_PREFIX_LENGTH
      ? text.includes(wanted)
      : text.some((word) => word.startsWith(wanted)),
  );
}
