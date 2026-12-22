/**
 * @fileoverview Turns what a caller typed (a code, an acronym, or a name) into the one entry it
 * names. Input that names none, or several, comes back with codes to choose from. Nothing is
 * guessed: a near match is offered, never taken.
 * @module services/reference/resolve
 */

import { matchesEveryWord, toWords } from '../announcements/word-match.js';
import { type CodeEntry, type CodeList, findAgency } from './code-lists.js';
import { US_STATES, type UsState } from './us-states.js';

const MAX_CANDIDATES = 10;

/** Too common in names to say that two of them are related. */
const FILLER_WORDS = new Set(['a', 'and', 'for', 'in', 'of', 'on', 'the', 'to']);

/** What can be resolved, each with its plural for messages. */
const PLURALS = {
  agency: 'agencies',
  series: 'series',
  'pay plan': 'pay plans',
  state: 'states',
} as const;

export type CodeKind = keyof typeof PLURALS;

/** A code to use in place of input that was not understood. */
export interface Candidate {
  code: string;
  label: string;
  /** The name of the department or group an agency belongs to. Many offices share a name. */
  parent?: string;
}

/** Input that names no entry, or more than one. */
export interface CodeMiss {
  /** Whether the input names several entries. Then the candidates are those entries. */
  ambiguous: boolean;
  /** The first ten. */
  candidates: Candidate[];
  input: string;
  kind: CodeKind;
  resolved: false;
  /** How many candidates there are in all. */
  total: number;
}

export type Resolution<T> = { resolved: true; entry: T } | CodeMiss;

/**
 * Series codes on open announcements whose titles contain every word, most used first. Job
 * titles use words that no series name has.
 */
export type SeriesFromTitles = (words: readonly string[]) => readonly string[];

/**
 * Finds an agency or department by code, acronym, or name. Where a department shares its
 * acronym with its own offices, the department is meant.
 *
 * @param isRefused - Whether a code is a group of agencies that the caller can't use. Its members
 * are offered in its place, whether the input names it or only comes close, and after everything
 * else, since there can be many.
 */
export function resolveAgency(
  input: string,
  agencies: CodeList,
  isRefused: (code: string) => boolean = () => false,
): Resolution<CodeEntry> {
  const words = toWords(input);
  const name = words.join(' ');
  const shortName = withoutPrefix(name);
  const coded =
    findAgency(agencies, input.trim().toUpperCase()) ?? findByCodeAndName(words, agencies);
  const holders = coded
    ? [coded]
    : findHolders(agencies.entries, [
        ({ acronym }) => acronym?.toLowerCase() === name,
        ({ label }) => toWords(label).join(' ') === name,
        ({ label }) => withoutPrefix(toWords(label).join(' ')) === shortName,
      ]);
  const entry = findHead(holders);
  if (entry && !isRefused(entry.code)) return { resolved: true, entry };

  const usable = (found: readonly CodeEntry[]) => {
    const groups = found.filter(({ code }) => isRefused(code));
    const members = groups.flatMap((group) => membersOf(group, agencies));
    return [...new Set([...found, ...members])].filter(({ code }) => !isRefused(code));
  };
  // The members of one group need no word on what they belong to.
  if (entry) return toMiss('agency', input, usable([entry]), { ambiguous: true });
  const ambiguous = holders.length > 0;
  const found = usable(ambiguous ? holders : findClosest(words, agencies.entries));
  return toMiss('agency', input, found, { ambiguous, parents: agencies });
}

function membersOf({ code }: CodeEntry, { entries }: CodeList): CodeEntry[] {
  return entries.filter(({ active, parent }) => active && parent === code);
}

/** Finds an occupational series by number, with or without its leading zeros, or by exact name. */
export function resolveSeries(
  input: string,
  series: CodeList,
  fromTitles?: SeriesFromTitles,
): Resolution<CodeEntry> {
  const words = toWords(input);
  const number = input.trim();
  const entry = /^\d{1,4}$/.test(number)
    ? series.byCode.get(number.padStart(4, '0'))
    : findByCodeAndName(words, series);
  if (entry) return { resolved: true, entry };

  const name = words.join(' ');
  const holders = findHolders(series.entries, [({ label }) => toWords(label).join(' ') === name]);
  return settle('series', input, holders, () => {
    const titled = (fromTitles?.(words) ?? []).flatMap((code) => {
      const used = series.byCode.get(code);
      return used?.active ? [used] : [];
    });
    // Titles go first because names mislead: every series named for cybersecurity belongs to
    // one department, and nearly all cybersecurity jobs are in 2210.
    return [...new Set([...titled, ...findClosest(words, series.entries)])];
  });
}

/** Finds a pay plan by its two-character code. Names are only searched: several plans share one. */
export function resolvePayPlan(input: string, payPlans: CodeList): Resolution<CodeEntry> {
  const words = toWords(input);
  const entry =
    payPlans.byCode.get(input.trim().toUpperCase()) ?? findByCodeAndName(words, payPlans);
  if (entry) return { resolved: true, entry };
  return settle('pay plan', input, [], () => findClosest(words, payPlans.entries));
}

const STATE_BY_SPELLING = new Map(
  US_STATES.flatMap((state) =>
    [state.code, state.label, `${state.code} ${state.label}`, ...(state.aliases ?? [])].map(
      (spelling) => [toWords(spelling).join(' '), state] as const,
    ),
  ),
);

/** Finds a state, DC, or a territory by postal code or name. */
export function resolveState(input: string): Resolution<UsState> {
  const words = toWords(input);
  const state = STATE_BY_SPELLING.get(words.join(' '));
  if (state) return { resolved: true, entry: state };
  return settle('state', input, [], () => {
    const related = findClosest(words, US_STATES);
    const initial = words[0]?.charAt(0);
    return related.length > 0 || initial === undefined
      ? related
      : US_STATES.filter(({ label }) => label.toLowerCase().startsWith(initial));
  });
}

/** Active entries whose name or acronym contains every query word, in list order. */
export function findByWords<T extends Searchable>(
  query: readonly string[],
  entries: readonly T[],
): T[] {
  if (query.length === 0) return [];
  return entries.filter(
    (entry) => entry.active !== false && matchesEveryWord(query, searchableWords(entry)),
  );
}

/** Says what went wrong with the input and lists the candidates, for an error message. */
export function describeMiss({ ambiguous, candidates, input, kind, total }: CodeMiss): string {
  const quoted = JSON.stringify(input.trim());
  const listed = candidates
    .map(({ code, label, parent }) => `${code} ${label}${parent ? ` (${parent})` : ''}`)
    .join('; ');
  const rest = total > candidates.length ? `; and ${total - candidates.length} more` : '';
  if (ambiguous) return `${quoted} names ${total} ${PLURALS[kind]}: ${listed}${rest}.`;
  const missed = `No ${kind} matches ${quoted}.`;
  return candidates.length > 0 ? `${missed} Closest: ${listed}${rest}.` : missed;
}

interface Searchable {
  readonly acronym?: string;
  readonly active?: boolean;
  readonly code: string;
  readonly label: string;
}

function searchableWords({ acronym, label }: Searchable): string[] {
  return toWords(acronym ? `${label} ${acronym}` : label);
}

/** Drops what people add to an agency's name or leave off it: "the", "US", "Department of". */
function withoutPrefix(name: string): string {
  return name.replace(
    /^(?:the )?(?:(?:us|united states) )?(?:(?:department|dept) of (?:the )?)?/,
    '',
  );
}

/** Reads a code with its name behind it, `0343 Management and Program Analysis`, as printed here. */
function findByCodeAndName(
  [code, ...name]: readonly string[],
  { byCode }: CodeList,
): CodeEntry | undefined {
  const entry = code === undefined ? undefined : byCode.get(code.toUpperCase());
  return entry && toWords(entry.label).join(' ') === name.join(' ') ? entry : undefined;
}

/**
 * The entries that pass the first test any entry passes. Active ones go through every test
 * before a retired one is considered, since a retired code often has the name of the code that
 * replaced it.
 */
function findHolders(
  entries: readonly CodeEntry[],
  tests: readonly ((entry: CodeEntry) => boolean)[],
): CodeEntry[] {
  for (const active of [true, false]) {
    const pool = entries.filter((entry) => entry.active === active);
    for (const test of tests) {
      const holders = pool.filter(test);
      if (holders.length > 0) return holders;
    }
  }
  return [];
}

/**
 * Active entries that contain every word, else those that share the most. The latter come after
 * the entry whose code is the first word, which is what `GS-12` or a code with a wrong name means.
 */
function findClosest<T extends Searchable>(words: readonly string[], entries: readonly T[]): T[] {
  const complete = findByWords(words, entries);
  if (complete.length > 0) return byLength(complete);

  const code = words[0]?.toUpperCase();
  const coded = entries.filter((entry) => entry.code === code && entry.active !== false);
  const telling = words.filter((word) => !FILLER_WORDS.has(word));
  let most = 1;
  let closest: T[] = [];
  for (const entry of entries) {
    if (entry.active === false) continue;
    const text = searchableWords(entry);
    const shared = telling.filter((word) => matchesEveryWord([word], text)).length;
    if (shared > most) {
      most = shared;
      closest = [];
    }
    if (shared === most) closest.push(entry);
  }
  return [...new Set([...coded, ...byLength(closest)])];
}

/** Shortest name first: the fewer words beside the ones asked for, the closer the match. */
function byLength<T extends Searchable>(entries: readonly T[]): T[] {
  return entries.toSorted((a, b) => toWords(a.label).length - toWords(b.label).length);
}

type Entry = Searchable & { readonly parent?: string };

/** The one holder of a name, or without one what to choose from: the holders, or what `suggest` finds. */
function settle<T extends Entry>(
  kind: CodeKind,
  input: string,
  holders: readonly T[],
  suggest: () => readonly T[],
): Resolution<T> {
  const entry = findHead(holders);
  if (entry) return { resolved: true, entry };
  const ambiguous = holders.length > 0;
  return toMiss(kind, input, ambiguous ? holders : suggest(), { ambiguous });
}

/** The only holder of a name, or the one that is parent to all the others. */
function findHead<T extends Entry>(holders: readonly T[]): T | undefined {
  return holders.find(({ code }) =>
    holders.every((other) => other.code === code || other.parent === code),
  );
}

/** @param options.parents - The list to name each candidate's parent from. */
function toMiss(
  kind: CodeKind,
  input: string,
  found: readonly Entry[],
  { ambiguous, parents }: { readonly ambiguous: boolean; readonly parents?: CodeList },
): CodeMiss {
  return {
    resolved: false,
    kind,
    input,
    ambiguous,
    candidates: found.slice(0, MAX_CANDIDATES).map(({ code, label, parent }) => {
      const parentName = parent && parents?.byCode.get(parent)?.label;
      return { code, label, ...(parentName && { parent: parentName }) };
    }),
    total: found.length,
  };
}
