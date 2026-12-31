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

/** The original words and exact compounds made from neighbors in the same field. */
export interface WordText {
  readonly joined: string;
  readonly words: string;
}

/** A spaced dash separates title and subtitle. A hyphen inside a word still permits a join. */
export function fieldText(...fields: (string | undefined)[]): WordText {
  return wordText(fields.flatMap((field) => field?.split(/\s[-–—]\s/u).map(toWords) ?? []));
}

/** Separating fields before joining keeps, for example, an office and an agency apart. */
function wordText(fields: readonly (readonly string[])[]): WordText {
  const joined: string[] = [];
  for (const field of fields) {
    let previous: string | undefined;
    for (const word of field) {
      if (isPart(word)) {
        if (previous) joined.push(previous + word);
        previous = word;
      } else {
        previous = undefined;
      }
    }
  }
  return {
    words: spaceWords(fields.map((field) => field.join(' ')).join(' ')),
    joined: spaceWords(joined.join(' ')),
  };
}

const isPart = (word: string) => /^\p{L}{3,}$/u.test(word);

/** Whether the query can be covered by individual words and non-overlapping adjacent pairs. */
export function matchesEveryWord(query: readonly string[], text: readonly string[]): boolean {
  if (query[0] && !hasWordStart(query[0], text)) return false;
  return compileWords(query)(wordText([text]));
}

/** A cheap negative check even on deduplicated words. A plural like "flies" keeps only "fl". */
export function hasWordStart(first: string, text: readonly string[]): boolean {
  const start = first.slice(0, 2);
  return text.some((word) => word.startsWith(start));
}

/** Prepares a query once for a whole listing, keeping the order and repeated words. */
export function compileWords(query: readonly string[]): (text: WordText) => boolean {
  const tests = query.map((word, i) => {
    const previous = query[i - 1];
    const pair = previous && isPart(previous) && isPart(word) ? wholeForms(previous + word) : [];
    const single = wordTest(word);
    const split = word.length >= 6 && isPart(word) ? wholeForms(word) : [];
    return { single, split, pair };
  });
  return ({ words, joined }) => {
    // A greedy match can strand the last word. Keep both possible starts for the next step.
    let before = false;
    let through = true;
    for (const { single, split, pair } of tests) {
      const matched: boolean =
        (through && (single(words) || split.some((form) => joined.includes(form)))) ||
        (before && pair.some((form) => words.includes(form)));
      if (!through && !matched) return false;
      before = through;
      through = matched;
    }
    return through;
  };
}

/** Words joined by single spaces, in the form {@link wordTest} takes them. */
export function spaceWords(words: string): string {
  return ` ${words} `;
}

function wholeForms(word: string): string[] {
  return [word, ...singularsOf(word)].map(spaceWords);
}

/** A prefix from three characters, else a whole word. A plural finds its whole singular too. */
export function wordTest(wanted: string): (spaced: string) => boolean {
  const spellings = [wanted];
  if (/^advis[eo]rs?$/.test(wanted)) {
    spellings.push(wanted.replace(/^advis[eo]/, wanted.startsWith('advise') ? 'adviso' : 'advise'));
  }
  const forms = spellings.flatMap((word) =>
    word.length < MIN_PREFIX_LENGTH
      ? [spaceWords(word)]
      : [` ${word}`, ...singularsOf(word).map(spaceWords)],
  );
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
