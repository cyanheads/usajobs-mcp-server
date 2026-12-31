/**
 * @fileoverview The topics a caller can look up. Each is one list of entries in its own order:
 * the code lists USAJOBS publishes, the tables kept beside this file, and what the server holds.
 * @module services/reference/reference-topics
 */

import { judgeAgency, toAgencyTarget } from '../announcements/filters.js';
import { matchesEveryWord, toWords } from '../announcements/word-match.js';
import { STRAYS, THIN_START } from '../history/history-notices.js';
import { FIRST_COVERED_YEAR, MAX_HISTORY_ANNOUNCEMENTS } from '../history/history-plan.js';
import {
  countOpenings,
  type Listing,
  type OpenCounts,
  rankSeriesByTitle,
} from '../openings/listing.js';
import type { OpeningsSnapshot, SnapshotCoverage } from '../openings/openings-snapshot.js';
import type { Deadline } from '../usajobs/deadline.js';
import { describeProgress } from '../windows/page-progress.js';
import {
  buildCodeList,
  type CodeEntry,
  type CodeList,
  type CodeListName,
  type CodeLists,
  findAgency,
} from './code-lists.js';
import { GS_GRADE_RANGES, GS_GRADES_CHECKED_ON, type GsGradeRange } from './gs-grades.js';
import { CUSTOM_PATH, HIRING_PATHS, HIRING_PATHS_CHECKED_ON } from './hiring-paths.js';
import { departmentName } from './name-index.js';
import { agencyNamed, findByWords, payPlanNamed } from './resolve.js';
import { isGradeText, isSeriesGroup, seriesByCode, seriesIn } from './series-codes.js';
import { ANNOUNCEMENT_STATUSES, STATUSES_CHECKED_ON } from './statuses.js';

const MAX_RELATED_SERIES = 10;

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

/** The topics whose entries have `openAnnouncements` while there is a listing to count in. */
export const COUNTED_TOPICS: ReadonlySet<ReferenceTopic> = new Set([
  'hiring_paths',
  'agencies',
  'series',
  'pay_plans',
]);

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

/** An occupational series found in the titles of open job announcements. */
export interface RelatedSeries {
  readonly code: string;
  readonly matches: number;
  readonly name?: string;
  readonly openings: number;
}

export interface ReferenceMatches {
  /** The time of the listing that `openAnnouncements` and `relatedSeries` were read from. ISO 8601, UTC. */
  readonly countsAsOf?: string;
  /** Every match, in the topic's own order. */
  readonly entries: readonly ReferenceEntry[];
  /** The code of the group whose series the entries are. Absent unless the filter was one. */
  readonly group?: string;
  /** Up to 10 series of open jobs whose titles match a word filter on topic `series`. */
  readonly relatedSeries?: readonly RelatedSeries[];
  /** When a code list was loaded (ISO 8601, UTC), or the day a fixed table was last checked. */
  readonly retrievedAt: string;
  /** True on topic `series` when `filter` is a word query eligible for open-title lookup. */
  readonly wordSeriesFilter?: boolean;
}

/** Where the topics that are not fixed tables come from. */
export interface ReferenceSources {
  readonly codeLists: CodeLists;
  readonly snapshot: OpeningsSnapshot;
}

/** What to look up. */
export interface ReferenceQuery {
  readonly filter?: string | undefined;
  /** Whether to compute `relatedSeries` on topic `series` when a listing is loaded. Default true. */
  readonly includeRelated?: boolean | undefined;
  /** The department or group to stay within. Only agencies have one. */
  readonly parent?: CodeEntry | undefined;
  readonly topic: ReferenceTopic;
}

/**
 * The entries of a topic that match `filter`, or without one every entry in use. A code or an
 * acronym finds its entry even if it is retired, and the code of a group of series finds those in
 * it. Open announcements are counted if a listing of them is at hand; none is loaded for it.
 *
 * @throws {McpError} `upstream_unavailable` when a code list has never loaded and can't be now.
 */
export async function findReferences(
  { filter, includeRelated, parent, topic }: ReferenceQuery,
  { codeLists, snapshot }: ReferenceSources,
  deadline: Deadline,
): Promise<ReferenceMatches> {
  switch (topic) {
    case 'agencies':
    case 'series':
    case 'pay_plans': {
      const list = await codeLists.read(topic, deadline);
      const openings = await snapshot.peek();
      const counts = openings && countOpenings(openings);
      const countOpen = openings && counts && openCounter(topic, list, openings, counts);
      const group = topic === 'series' ? seriesGroupNamed(filter, list) : undefined;
      const found = group ? seriesIn(group, list) : searchCodeList(topic, list, filter, parent);
      const titleWords = topic === 'series' ? seriesTitleWords(filter, list) : undefined;
      const relatedSeries =
        titleWords && includeRelated !== false && openings && counts
          ? findRelatedSeries(titleWords, list, openings, counts.series)
          : undefined;
      return {
        entries: found.map((entry) => ({
          ...toReferenceEntry(entry, list),
          ...(countOpen && { openAnnouncements: countOpen(entry) }),
        })),
        ...(group && { group }),
        ...(relatedSeries && relatedSeries.length > 0 && { relatedSeries }),
        ...(titleWords && { wordSeriesFilter: true }),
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

/** The code of the group that a filter names. The list has no entry for it, only for its series. */
function seriesGroupNamed(filter: string | undefined, series: CodeList): string | undefined {
  const code = filter === undefined ? undefined : seriesByCode(filter, series)?.code;
  return code !== undefined && isSeriesGroup(code) ? code : undefined;
}

function toReferenceEntry({ parent, ...entry }: CodeEntry, { byCode }: CodeList): ReferenceEntry {
  return parent === undefined
    ? entry
    : { ...entry, parent: { code: parent, label: byCode.get(parent)?.label } };
}

/** The query words to match against open job titles, or undefined for non-word series filters. */
function seriesTitleWords(
  filter: string | undefined,
  series: CodeList,
): readonly string[] | undefined {
  if (filter === undefined) return undefined;
  const words = toWords(filter);
  if (words.length === 0) return undefined;
  if (seriesByCode(filter, series) !== undefined || isGradeText(words)) return undefined;
  return words;
}

/** Top occupational series whose open job titles contain every query word. */
function findRelatedSeries(
  words: readonly string[],
  { byCode }: CodeList,
  openings: Listing,
  seriesCounts: ReadonlyMap<string, number>,
): RelatedSeries[] {
  return rankSeriesByTitle(openings, words)
    .slice(0, MAX_RELATED_SERIES)
    .map(([code, matches]) => {
      const name = byCode.get(code)?.label;
      return {
        code,
        ...(name !== undefined && { name }),
        matches,
        openings: seriesCounts.get(code) ?? 0,
      };
    });
}

/** Counts the open announcements that a search for an entry of this list covers. */
function openCounter(
  name: CodeListName,
  list: CodeList,
  openings: Listing,
  { agencies, payPlans, series }: OpenCounts,
): (entry: CodeEntry) => number {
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
  /** Whether the filter has a code of the list where a code belongs, and so isn't words alone. */
  isCoded(filter: string, list: CodeList): boolean;
  named(input: string, list: CodeList): CodeEntry | undefined;
}

const firstWord = (filter: string) => toWords(filter)[0]?.toUpperCase() ?? '';

const CODE_LOOKUPS: Readonly<Record<CodeListName, CodeLookup>> = {
  agencies: {
    isCoded: (filter, list) => findAgency(list, firstWord(filter)) !== undefined,
    named: agencyNamed,
  },
  series: {
    isCoded: (filter, list) => seriesByCode(filter, list) !== undefined,
    named: seriesByCode,
  },
  pay_plans: {
    isCoded: (filter, { byCode }) => byCode.has(firstWord(filter)),
    named: payPlanNamed,
  },
};

/**
 * A code, with or without its name behind it, or an acronym stands for one entry. Anything else
 * is searched for as words, even a whole name: "Nurse" is a series, and a word in several more.
 *
 * @param parent - Leaves only the entries under this one. A code still means what it means in the
 * whole list, but an acronym or a word is looked for among these alone: `OIG` is one office here.
 */
function searchCodeList(
  name: CodeListName,
  list: CodeList,
  filter: string | undefined,
  parent: CodeEntry | undefined,
): readonly CodeEntry[] {
  const isWithin = (entry: CodeEntry) => parent === undefined || entry.parent === parent.code;
  const within = parent ? buildCodeList(list.entries.filter(isWithin), list.loadedAt) : list;
  if (filter === undefined) return within.entries.filter(({ active }) => active);

  const words = toWords(filter);
  const acronym = words.join(' ');
  const { isCoded, named } = CODE_LOOKUPS[name];
  const hasCode = isCoded(filter, list);
  if (hasCode || within.entries.some((entry) => entry.acronym?.toLowerCase() === acronym)) {
    const entry = named(filter, hasCode ? list : within);
    if (entry) return isWithin(entry) ? [entry] : [];
  }
  const departments =
    name === 'agencies'
      ? within.names.active.departmentAliases.get(departmentName(acronym))
      : undefined;
  return findByWords(words, within.entries, departments);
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
  ({ aliases = [], code, description, label, otherLabel }) =>
    otherLabel === undefined
      ? { entry: { code, label, description }, otherNames: aliases }
      : {
          entry: { code, label, description: `${description} Also called "${otherLabel}".` },
          otherNames: [otherLabel, ...aliases],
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
  description: `usajobs_search_history covers announcements opened since ${FIRST_COVERED_YEAR}, whatever became of them. ${STRAYS} ${THIN_START} Several fields changed in 2018: fed-competitive, fed-internal-search, and land hiring paths start in May 2018 (earlier internal jobs were mostly special-authorities or custom, and some February to April 2018 records publish no paths), promotion_potential is often absent before June 2018 (with None from September 2018), and service_type and closing_type are almost always absent before August 2018 and populated from September 2018 on. One search reads at most ${MAX_HISTORY_ANNOUNCEMENTS.toLocaleString('en-US')}, and only counts a larger scope.`,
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
