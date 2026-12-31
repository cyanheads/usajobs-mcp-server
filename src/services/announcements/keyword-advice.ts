/**
 * @fileoverview What a search says about its keywords, which all have to match: which one of them
 * leaves nothing, what each finds alone, and which is a place that has a filter of its own. Every
 * count is that of a call the caller can make.
 * @module services/announcements/keyword-advice
 */

import type { CodeNames } from '../reference/code-names.js';
import { stateNamed } from '../reference/resolve.js';
import type { Announcement } from './announcement.js';
import {
  countWithoutEach,
  type FilteredRows,
  MAX_NAMED,
  matching,
  type Relaxation,
} from './filter-rows.js';
import { type FilterQuery, keywordFilter, keywordText } from './filters.js';
import { keywordTerms, minusTerms } from './keyword-terms.js';
import { buildPlaceTest, type NamedPlace, placeNamer } from './place-filter.js';
import { compileWords, spaceWords, toWords } from './word-match.js';

const ANY_OF = new Intl.ListFormat('en-US', { type: 'disjunction' });
const ALL_OF = new Intl.ListFormat('en-US', { type: 'conjunction' });

/** The longest name of a place that is looked for, in words. Those of cities reach six. */
const MAX_NAME_WORDS = 8;

/** Words that mean something only together, beside the names of places. */
const PHRASE = /^(?:entry level|full time|part time|gs(?: \d{1,2})+)$/;

/** Words that lead up to a place, and are no use without it. */
const LEADS: ReadonlySet<string> = new Set(['at', 'in', 'near']);

/** Codes of states that stand for something else when no city is in front: words, and Veterans Affairs. */
const UNLIKELY_STATES: ReadonlySet<string> = new Set(['as', 'in', 'me', 'or', 'va']);

/** A search that has run, for what there is to say about it. */
export interface FinishedSearch {
  readonly filtered: FilteredRows;
  /** Whether an announcement counts, for conditions that are not filters. Without it, all do. */
  readonly isWanted?: (row: Announcement) => boolean;
  readonly names: CodeNames;
  readonly query: FilterQuery;
  /** Every announcement that was searched, before any filter. */
  readonly rows: readonly Announcement[];
}

/** What a search that found nothing can drop or change. */
export interface WaysOut {
  /** A sentence that goes right behind the counts of `relaxations`: a place, or what each keyword finds alone. */
  readonly alternative?: string | undefined;
  /** What dropping each filter would find, with each of several keywords in place of all of them. */
  readonly relaxations: readonly Relaxation[];
  /** Names the keywords that nothing searched has. */
  readonly unused?: string | undefined;
}

/**
 * Finds what keeps a search empty. If leaving out one of several keywords is enough, each of those
 * that is takes the place of `keywords` among the counts, and one that is a place comes with the
 * filter for it. Otherwise it gives what each keyword finds alone.
 */
export function findWaysOut(search: FinishedSearch): WaysOut {
  const { filtered, isWanted, names, query, rows } = search;
  const relaxations = countWithoutEach(filtered, query, names, isWanted);
  const parts = splitKeywords(search);
  if (parts.length === 0) return { relaxations };

  const tallies = tallyKeywords(search, parts);
  const place = suggestPlace(search, tallies);
  const isBlamed = tallies.length > 1 && tallies.some(({ freed }) => freed.length > 0);
  // Without any that finds something, the count without all of them says more.
  const isApart = isBlamed || (tallies.length > 1 && tallies.some(({ alone }) => alone > 0));
  return {
    relaxations: isApart
      ? [
          ...relaxations.filter(({ param }) => param !== 'keywords'),
          ...tallies.map(({ freed, part }) => ({ param: quote(part.label), count: freed.length })),
        ]
      : relaxations,
    // What has every keyword and is not wanted has the answer elsewhere, in `limited_to_others`.
    alternative:
      place ?? (isBlamed || filtered.passed.length > 0 ? undefined : describeAlone(tallies)),
    // The count without a lone keyword already says that it is to blame.
    unused:
      isBlamed || place || rows.length === 0 || countWords(parts) === 1
        ? undefined
        : describeUnused(rows, parts, names),
  };
}

/** First-page advice for literal operators and for a code that would find more as a series. */
export function explainKeywordInput(
  { filtered, isWanted = () => true, names, query }: FinishedSearch,
  found: number,
  canSuggestSeries: boolean,
): string[] {
  if (!query.keywords) return [];
  const { terms, or, not, lowercaseOr, lowercaseNot } = keywordTerms(query.keywords);
  const notices: string[] = [];
  if (or || (lowercaseOr && !found)) {
    notices.push('OR was required as a word. Run separate searches for the alternatives.');
  }
  if (not || (lowercaseNot && !found)) {
    notices.push('NOT was required as a word. It does not exclude the term that follows.');
  }
  if (!canSuggestSeries) return notices;
  const codes = terms.map(({ token }) => /^(?:[a-z]{2}[-−–]?)?(\d{4})$/i.exec(token)?.[1]);
  for (const code of new Set(codes)) {
    if (!code || !names.series(code)) continue;
    const remaining = terms.flatMap(({ words }, i) => (codes[i] === code ? [] : words));
    const matches = compileWords(remaining);
    const textOf = keywordText(names);
    let count = 0;
    for (const rows of [filtered.passed, filtered.nearMisses.get(keywordFilter) ?? []]) {
      for (const row of rows) {
        if (
          row.series.includes(code) &&
          isWanted(row) &&
          (!remaining.length || matches(textOf(row)))
        )
          count++;
      }
    }
    if (count > found) notices.push(`With ${quote(code)} as series instead, ${matching(count)}.`);
  }
  return notices;
}

/** Options for {@link explainMinusKeywords}. */
export interface MinusKeywordOptions {
  /** Whether the calling tool has a `supervisory` parameter (`usajobs_search_openings`, not history). */
  readonly hasSupervisoryFilter?: boolean | undefined;
}

/**
 * Warns when `keywords` has a token prefixed with `-`, `−` (U+2212), or `–` (U+2013) before a
 * word. Matching stays unchanged so pasted hyphenated titles keep working, while callers trying to
 * exclude a word learn it was required instead.
 */
export function explainMinusKeywords(
  { keywords, supervisory }: Pick<FilterQuery, 'keywords' | 'supervisory'>,
  { hasSupervisoryFilter = false }: MinusKeywordOptions = {},
): string[] {
  if (keywords === undefined) return [];
  const terms = minusTerms(keywords);
  if (terms.length === 0) return [];
  const listed = ALL_OF.format(terms.map(quote));
  const verb = terms.length > 1 ? 'were' : 'was';
  const supervisoryHint =
    hasSupervisoryFilter && supervisory === undefined && terms.includes('supervisory')
      ? ' To exclude supervisory jobs, set supervisory to false.'
      : '';
  return [
    `Every keyword has to match; a minus sign doesn't leave a word out, so ${listed} ${verb} required.${supervisoryHint}`,
  ];
}

/**
 * For a search that found something: says how to find more when one of its keywords is a place.
 * Some offices have a place in their names, so such a search ends with a few of the jobs there.
 * Says nothing to a caller who gave the name of such an office, and so wants those few.
 */
export function suggestPlaceFilter(search: FinishedSearch): string[] {
  const parts = splitKeywords(search);
  if (!parts.some(({ place }) => place)) return [];
  const tallies = tallyKeywords(search, parts);
  const place = suggestPlace(
    search,
    tallies.filter(({ part }) => part.place && !isInOfficeName(part, parts, search)),
  );
  return place === undefined ? [] : [place];
}

/**
 * Whether a match's office or agency is named with this part and two of the words typed around
 * it. One is not enough: a nurse who asks for "va new york" wants any job there, and an office
 * is called "VA New York Harbor".
 */
function isInOfficeName(
  part: KeywordPart,
  parts: readonly KeywordPart[],
  { filtered: { passed }, isWanted = () => true }: FinishedSearch,
): boolean {
  const typed = parts.flatMap(({ words }) => words);
  const start = parts.slice(0, parts.indexOf(part)).flatMap(({ words }) => words).length;
  const end = start + part.words.length;
  const phrases = [0, 1, 2]
    .filter((before) => start >= before && end + 2 - before <= typed.length)
    .map((before) => spaceWords(typed.slice(start - before, end + 2 - before).join(' ')));
  if (phrases.length === 0) return false;
  return passed.some(
    (row) =>
      isWanted(row) &&
      [row.organization, row.agencyName].some((name = '') => {
        const spaced = spaceWords(toWords(name).join(' '));
        return phrases.some((phrase) => spaced.includes(phrase));
      }),
  );
}

/** Keywords that are left out together: a place, a phrase, or what was typed without a space. */
interface KeywordPart {
  /** As it is compared. Notices are not escaped, and this holds nothing but letters, digits, and spaces. */
  readonly label: string;
  readonly place?: NamedPlace | undefined;
  readonly words: readonly string[];
}

const countWords = (parts: readonly KeywordPart[]) =>
  new Set(parts.flatMap(({ words }) => words)).size;

/** Keep repetitions here: a repeat can be part of another compound. */
function splitKeywords({ query: { keywords = '' }, rows }: FinishedSearch): KeywordPart[] {
  const typed = keywordTerms(keywords).terms.map(({ words }) => words);
  if (typed.length === 0) return [];
  const nameOf = placeNamer(rows.flatMap(({ locations }) => locations));
  const parts: KeywordPart[] = [];
  for (let start = 0; start < typed.length; ) {
    const { end, place } = takePart(typed, start, nameOf);
    const words = typed.slice(start, end).flat();
    const label = words.join(' ');
    parts.push({ label, place, words });
    start = end;
  }
  return parts;
}

/** The longest part that starts here. */
function takePart(
  typed: readonly (readonly string[])[],
  start: number,
  nameOf: ReturnType<typeof placeNamer>,
): { end: number; place?: NamedPlace | undefined } {
  const lead = LEADS.has(typed[start]?.join(' ') ?? '') ? 1 : 0;
  for (let end = Math.min(start + lead + MAX_NAME_WORDS, typed.length); end > start; end--) {
    const words = typed.slice(start, end).flat();
    const name = words.slice(lead);
    if (name.length === 0 || name.length > MAX_NAME_WORDS) continue;
    const place = UNLIKELY_STATES.has(name.join(' ')) ? undefined : nameOf(name);
    if (place) return { end, place };
    if (end > start + 1 && PHRASE.test(words.join(' '))) return { end };
  }
  return { end: start + 1 };
}

/** What one part does among the announcements that pass everything but the keywords. */
interface KeywordTally {
  /** How many have it. */
  alone: number;
  /** Those matching the query with this part removed. */
  readonly freed: Announcement[];
  readonly part: KeywordPart;
}

/** Counts each distinct part in one walk, preserving original order within each alternative. */
function tallyKeywords(
  { filtered, isWanted = () => true, names }: FinishedSearch,
  parts: readonly KeywordPart[],
): KeywordTally[] {
  const textOf = keywordText(names);
  const distinct = new Map(parts.map((part) => [part.label, part]));
  // Removing a word can bring the two either side together or split a compound.
  const tallies = [...distinct.values()].map((part) => ({
    alone: 0,
    freed: [] as Announcement[],
    part,
    only: compileWords(part.words),
    without: compileWords(parts.flatMap((p) => (p.label === part.label ? [] : p.words))),
  }));
  for (const rows of [filtered.passed, filtered.nearMisses.get(keywordFilter) ?? []]) {
    for (const row of rows) {
      if (!isWanted(row)) continue;
      const text = textOf(row);
      for (const tally of tallies) {
        if (tally.only(text)) tally.alone++;
        if (tally.without(text)) tally.freed.push(row);
      }
    }
  }
  return tallies;
}

/** `With "new york" as states instead, 52 match; as city, 19.` Only when that finds more than the search did. */
function suggestPlace(
  { filtered, isWanted = () => true, query }: FinishedSearch,
  tallies: readonly KeywordTally[],
): string | undefined {
  // A remote job is in every state and city, so a place would change nothing.
  if (query.remote) return;
  const found = filtered.passed.filter(isWanted);
  const [best] = tallies
    .map(({ freed, part: { place = {} } }) =>
      (['states', 'city'] as const)
        .flatMap((param) => {
          const value = place[param];
          if (value === undefined || query[param] !== undefined) return [];
          return [{ count: countIn(freed, query, param, value), param, value }];
        })
        .filter(({ count }) => count > found.length)
        .sort((a, b) => b.count - a.count),
    )
    .sort(([a], [b]) => (b?.count ?? 0) - (a?.count ?? 0));
  const [first, second] = best ?? [];
  if (!first) return;
  const also = second ? `; as ${second.param}, ${second.count}` : '';
  return `With ${quote(first.value)} as ${first.param} instead, ${matching(first.count)}${also}.`;
}

/** How many of these announcements pass the places of a query with one more. */
function countIn(
  rows: readonly Announcement[],
  query: FilterQuery,
  param: keyof NamedPlace,
  value: string,
): number {
  const label = stateNamed(value)?.label ?? value;
  const judge = buildPlaceTest({ ...query, [param]: param === 'states' ? [label] : value });
  return rows.filter(({ locations }) => locations.some((place) => judge?.(place) === 'pass'))
    .length;
}

/** `Of the keywords, "nurse" alone matches 659, "entry level" 21.` */
function describeAlone(tallies: readonly KeywordTally[]): string | undefined {
  const [first, ...others] = tallies
    .filter(({ alone }) => alone > 0)
    .sort((a, b) => b.alone - a.alone)
    .slice(0, MAX_NAMED);
  if (!first || tallies.length === 1) return;
  const rest = others.map(({ alone, part }) => `, ${quote(part.label)} ${alone}`).join('');
  return `Of the keywords, ${quote(first.part.label)} alone matches ${first.alone}${rest}.`;
}

/**
 * `No announcement here has the keyword "zebra".` It is about all that was searched, whatever the
 * other filters leave of it.
 */
function describeUnused(
  rows: readonly Announcement[],
  parts: readonly KeywordPart[],
  names: CodeNames,
): string | undefined {
  const unused = new Set(parts.flatMap(({ words }) => words));
  const textOf = keywordText(names);
  const singles = new Map([...unused].map((word) => [word, compileWords([word])]));
  for (const row of rows) {
    if (unused.size === 0) break;
    const text = textOf(row);
    for (const word of unused) if (singles.get(word)?.(text)) unused.delete(word);
  }
  if (unused.size === 0) return;
  const listed = ANY_OF.format([...unused].map(quote));
  return `No announcement here has the ${unused.size > 1 ? 'keywords' : 'keyword'} ${listed}.`;
}

const quote = (text: string) => `"${text}"`;
