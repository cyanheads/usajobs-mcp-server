/**
 * @fileoverview Turns what a caller typed (a code, an acronym, or a name) into the one entry it
 * names. Input that names none, or several, comes back with codes to choose from. Nothing is
 * guessed: a near match is offered, never taken.
 *
 * For each kind of code, `…Named()` only looks the input up, and `resolve…()` goes on to look for
 * something to offer, which reads the whole list.
 * @module services/reference/resolve
 */

import { rank } from '../announcements/rank.js';
import { compileWords, fieldText, toWords } from '../announcements/word-match.js';
import { isUmbrella } from '../windows/scope-pairs.js';
import { type CodeEntry, type CodeList, findAgency } from './code-lists.js';
import { departmentName, type Names, withoutPrefix } from './name-index.js';
import { isGradeText, seriesByCode, seriesCodedIn } from './series-codes.js';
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
  /** Present when the input is a grade in place of a series. Then there are no candidates. */
  isGrade?: true;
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

/** Whether a code is a group of agencies that the caller can't use. */
type IsRefused = (code: string) => boolean;

/**
 * The agency or department with this code, acronym, or name, unless it is refused. Where a
 * department shares its acronym with its own offices, the department is meant.
 */
export function agencyNamed(
  input: string,
  agencies: CodeList,
  isRefused: IsRefused = () => false,
): CodeEntry | undefined {
  const entry = findHead(agenciesNamed(input, agencies));
  return entry && !isRefused(entry.code) ? entry : undefined;
}

/** Every agency that the input is a code, acronym, or name of. */
function agenciesNamed(input: string, agencies: CodeList): readonly CodeEntry[] {
  const words = toWords(input);
  const coded =
    findAgency(agencies, input.trim().toUpperCase()) ?? findByCodeAndName(words, agencies);
  if (coded) return [coded];
  const name = words.join(' ');
  return findHolders(
    agencies,
    ({ acronyms, names, shortNames, departmentAliases }) =>
      acronyms.get(name) ??
      names.get(name) ??
      shortNames.get(withoutPrefix(name)) ??
      departmentAliases.get(departmentName(name)),
  );
}

/**
 * Finds an agency or department as {@link agencyNamed} does.
 *
 * @param isRefused - The members of a group it refuses are offered in the group's place, whether
 * the input names it or only comes close, and after everything else, since there can be many.
 */
export function resolveAgency(
  input: string,
  agencies: CodeList,
  isRefused: IsRefused = () => false,
): Resolution<CodeEntry> {
  const holders = agenciesNamed(input, agencies);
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
  const found = usable(ambiguous ? holders : findClosest(toWords(input), agencies.entries));
  return toMiss('agency', input, found, { ambiguous, parents: agencies });
}

function membersOf({ code }: CodeEntry, { entries }: CodeList): CodeEntry[] {
  return entries.filter(({ active, parent }) => active && parent === code);
}

/** Where the announcements of a retired agency may be filed today. */
export type AgencyLead =
  /** An active agency with the same name. */
  | { readonly successor: CodeEntry }
  /** The department it belonged to, which has active agencies. */
  | { readonly department: CodeEntry };

/**
 * What the list has to say of a retired agency. It links no code to the one that came after, so
 * without an active agency of the same name there is only the department. A group such as `OT` is
 * no lead: its members have nothing in common.
 */
export function leadFrom(retired: CodeEntry, agencies: CodeList): AgencyLead | undefined {
  const successor = agencyNamed(retired.label, agencies);
  if (successor?.active) return { successor };
  const { parent } = retired;
  const department = parent === undefined ? undefined : agencies.byCode.get(parent);
  return department && !isUmbrella(department.code) && membersOf(department, agencies).length > 0
    ? { department }
    : undefined;
}

/**
 * The occupational series with this code, in any form {@link seriesByCode} reads, or exact name.
 * The code of a group gives an entry too, which stands for every series in it.
 */
export function seriesNamed(input: string, series: CodeList): CodeEntry | undefined {
  return findHead(allSeriesNamed(input, series));
}

function allSeriesNamed(input: string, series: CodeList): readonly CodeEntry[] {
  const coded = seriesByCode(input, series);
  const name = toWords(input).join(' ');
  return coded ? [coded] : findHolders(series, ({ names }) => names.get(name));
}

/**
 * Finds an occupational series as {@link seriesNamed} does. For a grade nothing is offered: the
 * series that titles with "GS" and "12" lead to have nothing to do with what was meant.
 */
export function resolveSeries(
  input: string,
  series: CodeList,
  fromTitles?: SeriesFromTitles,
): Resolution<CodeEntry> {
  const words = toWords(input);
  const holders = allSeriesNamed(input, series);
  if (holders.length === 0 && isGradeText(words)) {
    return { ...toMiss('series', input, [], { ambiguous: false }), isGrade: true };
  }
  return settle('series', input, holders, () => {
    const titled = (fromTitles?.(words) ?? []).flatMap((code) => {
      const used = series.byCode.get(code);
      return used?.active ? [used] : [];
    });
    // Titles go before names because names mislead: every series named for cybersecurity belongs
    // to one department, and nearly all cybersecurity jobs are in 2210.
    const related = [...titled, ...findClosest(words, series.entries)];
    return [...new Set([...seriesCodedIn(words, series), ...related])];
  });
}

/** The pay plan with this two-character code. A name isn't enough: several plans share one. */
export function payPlanNamed(input: string, payPlans: CodeList): CodeEntry | undefined {
  return (
    payPlans.byCode.get(input.trim().toUpperCase()) ?? findByCodeAndName(toWords(input), payPlans)
  );
}

/** Finds a pay plan as {@link payPlanNamed} does. */
export function resolvePayPlan(input: string, payPlans: CodeList): Resolution<CodeEntry> {
  const entry = payPlanNamed(input, payPlans);
  if (entry) return { resolved: true, entry };
  return settle('pay plan', input, [], () => findClosest(toWords(input), payPlans.entries));
}

const STATE_BY_SPELLING = new Map(
  US_STATES.flatMap((state) =>
    [state.code, state.label, `${state.code} ${state.label}`, ...(state.aliases ?? [])].map(
      (spelling) => [toWords(spelling).join(' '), state] as const,
    ),
  ),
);

/** The state, DC, or territory with this postal code or name. */
export function stateNamed(input: string): UsState | undefined {
  return STATE_BY_SPELLING.get(toWords(input).join(' '));
}

/** Finds a state as {@link stateNamed} does. */
export function resolveState(input: string): Resolution<UsState> {
  const state = stateNamed(input);
  if (state) return { resolved: true, entry: state };
  return settle('state', input, [], () => {
    const words = toWords(input);
    const related = findClosest(words, US_STATES);
    const initial = words[0]?.charAt(0);
    return related.length > 0 || initial === undefined
      ? related
      : US_STATES.filter(({ label }) => label.toLowerCase().startsWith(initial));
  });
}

/** Active entries matching the words or an exact alternate name, in list order. */
export function findByWords<T extends Searchable>(
  query: readonly string[],
  entries: readonly T[],
  aliases?: readonly T[],
): T[] {
  if (query.length === 0) return [];
  const matches = compileWords(query);
  return entries.filter(
    (entry) =>
      entry.active !== false &&
      (aliases?.includes(entry) || matches(fieldText(entry.label, entry.acronym))),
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

/** Reads a code with its name behind it, `0343 Management and Program Analysis`, as printed here. */
function findByCodeAndName(
  [code, ...name]: readonly string[],
  { byCode }: CodeList,
): CodeEntry | undefined {
  const entry = code === undefined ? undefined : byCode.get(code.toUpperCase());
  return entry && toWords(entry.label).join(' ') === name.join(' ') ? entry : undefined;
}

/**
 * The entries that go by a name, looked up among the active ones first, in every form it can
 * take. Only then is a retired one considered, since a retired code often has the name of the code
 * that replaced it.
 */
function findHolders(
  { names: { active, retired } }: CodeList,
  lookUp: (names: Names) => readonly CodeEntry[] | undefined,
): readonly CodeEntry[] {
  return lookUp(active) ?? lookUp(retired) ?? [];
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
  // Each with its count, because a word that the input repeats weighs more.
  const telling = rank(words.filter((word) => !FILLER_WORDS.has(word))).map(([word, uses]) => ({
    matches: compileWords([word]),
    uses,
  }));
  let most = 1;
  let closest: T[] = [];
  for (const entry of entries) {
    if (entry.active === false) continue;
    const text = fieldText(entry.label, entry.acronym);
    const shared = telling.reduce(
      (sum, { matches, uses }) => (matches(text) ? sum + uses : sum),
      0,
    );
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
