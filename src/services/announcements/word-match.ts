/**
 * @fileoverview Keyword matching. A query and a text are cut into words the same way, then
 * compared word by word. There is no fuzzy matching.
 * @module services/announcements/word-match
 */

/** Shorter query words must match a whole word, or `it` would find every "items". */
const MIN_PREFIX_LENGTH = 3;

/** Without the `s` of a shorter word, `news` would find every "New York". */
const MIN_PLURAL_LENGTH = 5;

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

/**
 * Whether every query word matches a word of the text: a prefix from three characters, else the
 * whole word. A plural finds its singular too, but only as a whole word: titles say "Nurse", and
 * people ask for nurses.
 */
export function matchesEveryWord(query: readonly string[], text: readonly string[]): boolean {
  return query.every((wanted) =>
    wanted.length < MIN_PREFIX_LENGTH
      ? text.includes(wanted)
      : text.some((word) => word.startsWith(wanted)) ||
        singularsOf(wanted).some((singular) => text.includes(singular)),
  );
}

/** Words joined by single spaces, in the form {@link wordTest} takes them. */
export function spaceWords(words: string): string {
  return ` ${words} `;
}

/**
 * The rule of {@link matchesEveryWord} for one query word and a text in one piece, from
 * {@link spaceWords}. Over thousands of texts that takes a fraction of the time, because none of
 * them has to be split.
 */
export function wordTest(wanted: string): (spaced: string) => boolean {
  const forms =
    wanted.length < MIN_PREFIX_LENGTH
      ? [` ${wanted} `]
      : [` ${wanted}`, ...singularsOf(wanted).map((singular) => ` ${singular} `)];
  return (spaced) => forms.some((form) => spaced.includes(form));
}

/** What an English plural can be the plural of. Some are no words, which match nothing. */
function singularsOf(word: string): string[] {
  if (word.length < MIN_PLURAL_LENGTH || !word.endsWith('s') || word.endsWith('ss')) return [];
  return [
    word.slice(0, -1),
    ...(word.endsWith('es') ? [word.slice(0, -2)] : []),
    ...(word.endsWith('ies') ? [`${word.slice(0, -3)}y`] : []),
  ];
}
