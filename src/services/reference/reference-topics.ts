/**
 * @fileoverview The topics a caller can look up. Each is one list of entries in its own order:
 * the code lists USAJOBS publishes, the tables kept beside this file, and what the server holds.
 * @module services/reference/reference-topics
 */

import { judgeAgency, toAgencyTarget } from '../announcements/filters.js';
import { matchesEveryWord, toWords } from '../announcements/word-match.js';
import { FIRST_COVERED_YEAR, MAX_HISTORY_ANNOUNCEMENTS } from '../history/history-plan.js';
import { countOpenings, type Listing } from '../openings/listing.js';
import type { OpeningsSnapshot, SnapshotCoverage } from '../openings/openings-snapshot.js';
import type { Deadline } from '../usajobs/deadline.js';
import { describeProgress } from '../windows/page-progress.js';
import {
  type CodeEntry,
  type CodeList,
  type CodeListName,
  type CodeLists,
  findAgency,
} from './code-lists.js';
import { GS_GRADE_RANGES, GS_GRADES_CHECKED_ON, type GsGradeRange } from './gs-grades.js';
import { CUSTOM_PATH, HIRING_PATHS, HIRING_PATHS_CHECKED_ON } from './hiring-paths.js';
import {
  findByWords,
  type Resolution,
  resolveAgency,
  resolvePayPlan,
  resolveSeries,
} from './resolve.js';
import { ANNOUNCEMENT_STATUSES, STATUSES_CHECKED_ON } from './statuses.js';

export const REFERENCE_TOPICS = [
  'hiring_paths',
  'agencies',
  'series',
  'pay_plans',
  'grades',
  'statuses',
  'coverage',
] as const;

export type ReferenceTopic = (typeof REFERENCE_TOPICS)[number];

/** One entry of a topic. Only a code list's entries can be retired or have a parent. */
export interface ReferenceEntry {
  readonly acronym?: string;
  readonly active?: boolean;
  readonly code: string;
  readonly description?: string;
  readonly label: string;
  /** How many announcements with the code are open. Absent without a listing to count in. */
  readonly openAnnouncements?: number;
  /** The department or group an agency belongs to. */
  readonly parent?: { readonly code: string; readonly label: string | undefined };
}

export interface ReferenceMatches {
  /** The time of the listing that `openAnnouncements` was counted in. ISO 8601, UTC. */
  readonly countsAsOf?: string;
  /** Every match, in the topic's own order. */
  readonly entries: readonly ReferenceEntry[];
  /** When a code list was loaded (ISO 8601, UTC), or the day a fixed table was last checked. */
  readonly retrievedAt: string;
}

/** Where the topics that are not fixed tables come from. */
export interface ReferenceSources {
  readonly codeLists: CodeLists;
  readonly snapshot: OpeningsSnapshot;
}

/**
 * The entries of a topic that match `filter`, or without one every entry in use. A code or an
 * acronym finds its entry even if it is retired. Open announcements are counted if a listing of
 * them is at hand; none is loaded for it.
 *
 * @throws {McpError} `upstream_unavailable` when a code list has never loaded and can't be now.
 */
export async function findReferences(
  topic: ReferenceTopic,
  filter: string | undefined,
  { codeLists, snapshot }: ReferenceSources,
  deadline: Deadline,
): Promise<ReferenceMatches> {
  switch (topic) {
    case 'agencies':
    case 'series':
    case 'pay_plans': {
      const list = await codeLists.read(topic, deadline);
      const openings = await snapshot.peek();
      const countOpen = openings && openCounter(topic, list, openings);
      return {
        entries: searchCodeList(topic, list, filter).map((entry) => ({
          ...toReferenceEntry(entry, list),
          ...(countOpen && { openAnnouncements: countOpen(entry) }),
        })),
        retrievedAt: list.loadedAt,
        ...(openings && { countsAsOf: openings.asOf }),
      };
    }
    case 'hiring_paths': {
      const openings = await snapshot.peek();
      const counts = openings && countOpenings(openings).hiringPaths;
      return {
        entries: searchTable(HIRING_PATH_ROWS, filter).map((entry) => ({
          ...entry,
          // The listing leaves these out, so it can't say how many there are.
          ...(counts &&
            entry.code !== CUSTOM_PATH && { openAnnouncements: counts.get(entry.code) ?? 0 }),
        })),
        retrievedAt: HIRING_PATHS_CHECKED_ON,
        ...(openings && { countsAsOf: openings.asOf }),
      };
    }
    case 'grades':
      return { entries: searchGrades(filter), retrievedAt: GS_GRADES_CHECKED_ON };
    case 'statuses':
      return { entries: searchTable(STATUS_ROWS, filter), retrievedAt: STATUSES_CHECKED_ON };
    case 'coverage':
      return {
        entries: searchTable(
          [
            { entry: describeSnapshot(await snapshot.coverage()) },
            { entry: HISTORY_COVERAGE },
            { entry: KEYWORD_COVERAGE },
          ],
          filter,
        ),
        retrievedAt: new Date(Date.now()).toISOString(),
      };
  }
}

function toReferenceEntry({ parent, ...entry }: CodeEntry, { byCode }: CodeList): ReferenceEntry {
  return parent === undefined
    ? entry
    : { ...entry, parent: { code: parent, label: byCode.get(parent)?.label } };
}

/** Counts the open announcements that a search for an entry of this list covers. */
function openCounter(
  name: CodeListName,
  list: CodeList,
  openings: Listing,
): (entry: CodeEntry) => number {
  const { agencies, payPlans, series } = countOpenings(openings);
  switch (name) {
    case 'series':
      return ({ code }) => series.get(code) ?? 0;
    case 'pay_plans':
      return ({ code }) => payPlans.get(code) ?? 0;
    case 'agencies':
      return (entry) => {
        const target = toAgencyTarget(entry, list);
        if ('departmentName' in target) {
          return openings.rows.filter((row) => judgeAgency(target, row) === 'pass').length;
        }
        const code = 'agencyCode' in target ? target.agencyCode : target.departmentCode;
        return agencies.get(code) ?? 0;
      };
  }
}

interface CodeLookup {
  /** The entry for a code in uppercase. */
  byCode(list: CodeList, code: string): CodeEntry | undefined;
  resolve(input: string, list: CodeList): Resolution<CodeEntry>;
}

const CODE_LOOKUPS: Readonly<Record<CodeListName, CodeLookup>> = {
  agencies: { byCode: findAgency, resolve: resolveAgency },
  series: {
    byCode: ({ byCode }, code) => byCode.get(code.padStart(4, '0')),
    resolve: (input, list) => resolveSeries(input, list),
  },
  pay_plans: { byCode: ({ byCode }, code) => byCode.get(code), resolve: resolvePayPlan },
};

/**
 * A code, with or without its name behind it, or an acronym stands for one entry. Anything else
 * is searched for as words, even a whole name: "Nurse" is a series, and a word in several more.
 */
function searchCodeList(
  name: CodeListName,
  list: CodeList,
  filter: string | undefined,
): readonly CodeEntry[] {
  if (filter === undefined) return list.entries.filter(({ active }) => active);

  const words = toWords(filter);
  const acronym = words.join(' ');
  const { byCode, resolve } = CODE_LOOKUPS[name];
  const startsWithCode = byCode(list, words[0]?.toUpperCase() ?? '') !== undefined;
  if (startsWithCode || list.entries.some((entry) => entry.acronym?.toLowerCase() === acronym)) {
    const found = resolve(filter, list);
    if (found.resolved) return [found.entry];
  }
  return findByWords(words, list.entries);
}

/** An entry of a fixed table, with the names it answers to beside its label. */
interface TableRow {
  readonly entry: ReferenceEntry;
  readonly otherNames?: readonly string[];
}

const HIRING_PATH_ROWS: readonly TableRow[] = HIRING_PATHS.map(
  ({ aliases = [], code, label, note, otherLabels = [], whoCanApply }) => ({
    entry: {
      code,
      label,
      description: [whoCanApply, note].filter((text) => text !== undefined).join(' '),
    },
    otherNames: [...otherLabels, ...aliases],
  }),
);

const STATUS_ROWS: readonly TableRow[] = ANNOUNCEMENT_STATUSES.map(
  ({ code, description, label, otherLabel }) =>
    otherLabel === undefined
      ? { entry: { code, label, description } }
      : {
          entry: { code, label, description: `${description} Also called "${otherLabel}".` },
          otherNames: [otherLabel],
        },
);

const GRADE_ROWS: readonly TableRow[] = GS_GRADE_RANGES.map((range) => ({
  entry: toGradeEntry(range),
}));

/** The entry with this code, or else each one with a name that contains every word. */
function searchTable(
  rows: readonly TableRow[],
  filter: string | undefined,
): readonly ReferenceEntry[] {
  if (filter === undefined) return rows.map(({ entry }) => entry);

  const words = toWords(filter);
  if (words.length === 0) return [];
  const coded = rows.find(({ entry }) => toWords(entry.code).join(' ') === words.join(' '));
  if (coded) return [coded.entry];
  return rows
    .filter(({ entry, otherNames = [] }) =>
      [entry.label, ...otherNames].some((name) => matchesEveryWord(words, toWords(name))),
    )
    .map(({ entry }) => entry);
}

/** One grade: `GS-9`, `GS 09`, or `9`. */
const ONE_GRADE = /^(?:GS)?\W*(\d{1,2})$/i;

/** One grade finds each range that holds it, since the ranges overlap. */
function searchGrades(filter: string | undefined): readonly ReferenceEntry[] {
  const digits = filter === undefined ? undefined : ONE_GRADE.exec(filter)?.[1];
  if (digits === undefined) return searchTable(GRADE_ROWS, filter);
  const grade = Number(digits);
  return GS_GRADE_RANGES.filter(({ max, min }) => min <= grade && grade <= max).map(toGradeEntry);
}

function toGradeEntry({ code, description, label }: GsGradeRange): ReferenceEntry {
  return { code, label, description };
}

const HISTORY_COVERAGE: ReferenceEntry = {
  code: 'history',
  label: 'Past announcements',
  description: `usajobs_search_history covers announcements opened since ${FIRST_COVERED_YEAR}, whatever became of them; the few from before are strays. One search reads at most ${MAX_HISTORY_ANNOUNCEMENTS.toLocaleString('en-US')}, and only counts a larger scope.`,
};

const KEYWORD_COVERAGE: ReferenceEntry = {
  code: 'keywords',
  label: 'What keywords search',
  description:
    'keywords in usajobs_search_openings and usajobs_search_history are compared with the job title, the series names, the names of the agency, department, and office, and the acronyms of the first two. The text of an announcement is not searched.',
};

/** Says how recent and how complete the listing of open announcements is. */
function describeSnapshot(coverage: SnapshotCoverage): ReferenceEntry {
  return {
    code: 'snapshot',
    label: 'Listing of open announcements',
    description: `The copy that usajobs_search_openings answers from, renewed about every three hours. ${describeState(coverage)}`,
  };
}

function describeState({ announcements, asOf, loading, skipped, state }: SnapshotCoverage): string {
  const progress = loading && describeProgress(loading);
  if (state === 'none') {
    return progress
      ? `None is ready yet; one is loading, and ${progress}.`
      : 'None is loaded now. A search starts loading it, which takes a minute or more.';
  }
  return [
    `The one in use is ${state === 'fresh' ? 'current' : 'due for renewal'}: read from USAJOBS at ${asOf}, with ${announcements} open announcements.`,
    `Records left out because they could not be read: ${skipped}.`,
    ...(progress ? [`A newer one is loading, and ${progress}.`] : []),
  ].join(' ');
}
