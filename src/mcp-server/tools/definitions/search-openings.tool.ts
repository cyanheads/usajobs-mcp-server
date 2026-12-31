/**
 * @fileoverview `usajobs_search_openings`: the open announcements that accept an applicant's
 * groups and match the job wanted.
 * @module mcp-server/tools/definitions/search-openings.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { ToolGates } from '../../../config/server-config.js';
import { TEXT_SECTIONS } from '../../../services/announcements/announcement-text.js';
import {
  APPOINTMENT_TYPES,
  CLEARANCES,
  SERVICE_TYPES,
  SHORTENED_CLEARANCES,
  TRAVEL_LEVELS,
  TRAVEL_MAXIMUMS,
  WORK_SCHEDULES,
} from '../../../services/announcements/filters.js';
import { SORT_ORDERS } from '../../../services/announcements/row-order.js';
import {
  findOpenings,
  type OpeningsUnderway,
  toLivePairs,
} from '../../../services/openings/openings-source.js';
import {
  explainGraduates,
  explainSource,
  KEYWORDS_WITHOUT_NAMES,
} from '../../../services/openings/search-notices.js';
import {
  ANY_PATH,
  type OpeningsQuery,
  type OpeningsResult,
  searchOpenings,
} from '../../../services/openings/search-openings.js';
import type { TextMatch } from '../../../services/openings/text-phrase.js';
import { getTextStore, MAX_TEXTS } from '../../../services/openings/text-store.js';
import { getCodeLists } from '../../../services/reference/code-lists.js';
import type { CodeNames } from '../../../services/reference/code-names.js';
import {
  CUSTOM_PATH,
  HIRING_PATH_ALIASES,
  HIRING_PATHS,
  INTERNAL_PATH,
  PUBLIC_PATH,
} from '../../../services/reference/hiring-paths.js';
import { Deadline } from '../../../services/usajobs/deadline.js';
import { todayEastern } from '../../../services/usajobs/eastern-date.js';
import { describeProgress } from '../../../services/windows/page-progress.js';
import { MAX_SCOPE_PAIRS } from '../../../services/windows/scope-pairs.js';
import {
  openingRowSchema,
  renderAnnouncementRow,
  renderFacts,
  toAnnouncementRow,
} from '../shared/announcement-row.js';
import {
  type Applied,
  appliedField,
  codeWithName,
  renderApplied,
  SOURCE,
  sourceField,
  toApplied,
} from '../shared/attribution.js';
import {
  cursorField,
  decodeCursor,
  encodeCursor,
  hashQuery,
  nextCursorField,
  type QueryParts,
  renderNextCursor,
} from '../shared/cursor.js';
import {
  byParameter,
  explainFiledApart,
  explainRetired,
  type FilterCodes,
  isFiledIn,
  resolveFilterCodes,
  typedGrades,
} from '../shared/filter-codes.js';
import { filterFields, MAX_NAME_LENGTH } from '../shared/filter-fields.js';
import {
  blankAsUnset,
  choiceOrDefault,
  choiceOrUnset,
  choicesOrUnset,
  wordsOrUnset,
} from '../shared/input-edges.js';
import { pageLimit } from '../shared/page-limit.js';

const NAME = 'usajobs_search_openings';
const MAX_ROWS = 1000;

/** Groups that rows name in `open_to` and no search is asked for by, with what to say to a caller who tries. */
const REFUSED_PATHS: ReadonlyMap<unknown, string> = new Map([
  [
    INTERNAL_PATH,
    `${INTERNAL_PATH} is not a value of hiring_paths. Pass the agency the applicant works for as current_agency.`,
  ],
  [
    CUSTOM_PATH,
    `${CUSTOM_PATH} is not a value of hiring_paths. Custom announcements are not public vacancies, and this search leaves them out.`,
  ],
]);

const SEARCHABLE_PATHS = HIRING_PATHS.filter(({ code }) => !REFUSED_PATHS.has(code));

const filtersSchema = z.object({
  hiring_paths: choicesOrUnset(
    [...SEARCHABLE_PATHS.map(({ code }) => code), ANY_PATH],
    [...HIRING_PATH_ALIASES, ...HIRING_PATHS.map(({ code }) => [code, code] as const)],
    REFUSED_PATHS,
  ).describe(
    `The groups the applicant belongs to. Jobs open to the public match too, unless targeted_only is set. With neither this nor current_agency, only jobs open to the public match. ${SEARCHABLE_PATHS.map(({ code, label }) => `${code} = ${label}`).join('; ')}; ${ANY_PATH} = every group, jobs internal to any agency included. For jobs internal to the applicant's own agency (${INTERNAL_PATH} in open_to), use current_agency instead.`,
  ),
  current_agency: blankAsUnset(z.string().max(MAX_NAME_LENGTH)).describe(
    'The agency the applicant works for now, by code, acronym, or name. Adds internal postings filed by that agency. A department includes its agencies. Check each posting for restrictions.',
  ),
  targeted_only: z
    .boolean()
    .default(false)
    .describe(
      'Leave out jobs that are also open to the public, to see only those limited to the groups. Needs hiring_paths or current_agency.',
    ),
  keywords: filterFields.keywords,
  text_phrase: wordsOrUnset(z.string().max(MAX_NAME_LENGTH)).describe(
    `A word or phrase in the announcement text. Matches adjacent whole words in order, including regular plurals. A mention can be negative. Needs a series or agency, at most ${MAX_SCOPE_PAIRS} combinations and ${MAX_TEXTS} open announcements before other filters.`,
  ),
  series: filterFields.series,
  agencies: filterFields.agencies,
  states: filterFields.states,
  city: filterFields.city,
  country: wordsOrUnset(z.string().max(MAX_NAME_LENGTH)).describe(
    'A country, by name or two-letter code. Leave it out for jobs in the US and abroad.',
  ),
  remote: z
    .boolean()
    .default(false)
    .describe(
      'Keep only remote jobs. They can be done from anywhere in the US, so states and city leave none of them out.',
    ),
  pay_plan: filterFields.pay_plan,
  grade_min: filterFields.grade_min,
  grade_max: filterFields.grade_max,
  promotion_min: filterFields.grade_min.describe(
    'Lowest grade reachable at hire or by promotion, such as 11 or GS-11. Uses the higher of grade_max and promotion_potential within one pay plan. A promotion is not guaranteed.',
  ),
  salary_min: z
    .number()
    .min(0)
    .optional()
    .describe(
      'US dollars a year that the top of the advertised range must reach. Hourly pay is converted to a year.',
    ),
  appointment_types: choicesOrUnset(APPOINTMENT_TYPES).describe(
    'How long or on what terms the job lasts. A job with any of them matches. For mentions of telework use text_phrase. The telework appointment type is rare.',
  ),
  work_schedules: choicesOrUnset(WORK_SCHEDULES).describe(
    'How the working hours are arranged. A job with any of them matches.',
  ),
  clearances: choicesOrUnset(CLEARANCES, SHORTENED_CLEARANCES).describe(
    `Security clearance the job requires; a job with any of them matches. ${SHORTENED_CLEARANCES.map(([label, value]) => `${value} = ${label}`).join('; ')}.`,
  ),
  supervisory: z
    .boolean()
    .optional()
    .describe(
      "true: only jobs that supervise others. false: only jobs that don't. Leave it out for both.",
    ),
  travel_max: choiceOrUnset(TRAVEL_MAXIMUMS, [
    ...TRAVEL_LEVELS,
    ['none', 'not-required'],
    ['no travel', 'not-required'],
    ['0', 'not-required'],
  ]).describe(
    'The most travel the job may ask for. From the least to the most: not-required, occasional, then 25, 50, and 75 percent of the time. A value covers those before it, so 25 includes occasional travel. Leave it out for any amount.',
  ),
  service_types: choicesOrUnset(SERVICE_TYPES, [
    ['competitive service', 'competitive'],
    ['excepted service', 'excepted'],
    ['senior executive service', 'senior-executive'],
    ['SES', 'senior-executive'],
  ]).describe(
    'The service the job itself is in, not the one the applicant works in now, which goes in hiring_paths. A job in any of them matches.',
  ),
  opened_since: blankAsUnset(z.iso.date()).describe(
    'Only jobs posted on this day or later, YYYY-MM-DD.',
  ),
  closes_by: blankAsUnset(z.iso.date()).describe(
    'Only jobs whose last day to apply is this day or earlier, YYYY-MM-DD.',
  ),
  sort: choiceOrDefault(SORT_ORDERS, 'newest').describe(
    'newest: latest posted first. closing_soon: earliest last day to apply first. salary: highest top pay a year first.',
  ),
});

type Filters = z.infer<typeof filtersSchema>;

const outputSchema = z.object({
  announcements: z
    .array(
      openingRowSchema
        .extend({
          text_matches: z
            .array(
              z
                .object({
                  section: z
                    .enum([...TEXT_SECTIONS, 'agency_clarification'])
                    .describe('Section containing the phrase.'),
                  excerpt: z
                    .string()
                    .describe(
                      'The first occurrence with surrounding text. An ellipsis marks omitted context.',
                    ),
                })
                .describe('One matching section.'),
            )
            .optional()
            .describe('With text_phrase, one excerpt per matching section.'),
        })
        .describe('One open announcement.'),
    )
    .describe('The matching announcements on this page, in the order asked for.'),
  next_cursor: nextCursorField,
  limited_to_others: z
    .object({
      count: z.int().describe('How many announcements this is.'),
      by_path: z
        .array(
          z
            .object({
              code: z.string().describe('Hiring path code, as in open_to.'),
              count: z.int().describe('How many of them accept this group.'),
            })
            .describe('One group.'),
        )
        .describe('The groups they accept, the most common first. One can accept several.'),
    })
    .describe(
      'Announcements that pass every other filter but accept none of the groups asked for, so they are not in the results. Add a group to hiring_paths to include those that accept it, or for fed-internal-search pass the agency the applicant works for as current_agency.',
    ),
  could_not_compare: z
    .object({
      agency: z.int().optional().describe('Names only the department, not the agency.'),
      location: z.int().optional().describe('Lists no location, or a US one without a state.'),
      grade: z
        .int()
        .optional()
        .describe('Has no grade to compare, or is in another pay plan when none was asked for.'),
      salary: z.int().optional().describe('Pays by something other than the year or the hour.'),
      supervisory: z.int().optional().describe('Does not say whether the job supervises others.'),
      travel: z
        .int()
        .optional()
        .describe('Gives no amount of travel that travel_max can be compared with.'),
      service_type: z.int().optional().describe('Does not say which service the job is in.'),
    })
    .optional()
    .describe(
      'Announcements left out because a filter could not judge them, counted by what was missing. They may fit. One can count under several.',
    ),
  related_series: z
    .array(
      z
        .object({
          code: z.string().describe('Four-digit occupational series.'),
          name: z.string().optional().describe('Name of the occupation.'),
          matches: z.int().describe('How many of the matches are in it.'),
          openings: z
            .int()
            .describe('How many announcements in it match when keywords is left out.'),
        })
        .describe('One series.'),
    )
    .optional()
    .describe(
      'The series most common among the matches of keywords. Titles vary, so searching by series instead of keywords finds the rest of an occupation.',
    ),
});

type Output = z.infer<typeof outputSchema>;

/** Builds the tool. Only the way it treats an oversized `limit` depends on the gates. */
export function buildSearchOpeningsTool({ clampLimits }: Pick<ToolGates, 'clampLimits'>) {
  const pageSize = pageLimit({ cap: MAX_ROWS, clamp: clampLimits, rows: 'announcements' });

  return tool(NAME, {
    description:
      "Search open federal jobs by who may apply, occupation, agency, place, grade, and pay. With no hiring_paths it returns jobs open to the public. Name the applicant's groups to add jobs limited to them. Use keywords for titles, series names and hiring organizations, or text_phrase for mentions in the announcement itself. Reports which groups each announcement accepts, not whether a person qualifies.",
    annotations: { readOnlyHint: true, openWorldHint: true },
    sourceUrl:
      'https://github.com/cyanheads/usajobs-mcp-server/blob/main/src/mcp-server/tools/definitions/search-openings.tool.ts',

    input: filtersSchema.extend({ limit: pageSize.field, cursor: cursorField }),
    output: outputSchema,

    enrichment: {
      totalCount: z.number().describe('How many announcements match, on all pages together.'),
      as_of: z
        .string()
        .describe('When the announcements were read from USAJOBS. Jobs posted since are missing.'),
      source: sourceField,
      applied: appliedField,
      notice: z.string().optional().describe('What to know about this result.'),
    },
    enrichmentTrailer: { applied: { render: renderApplied } },

    errors: [
      {
        reason: 'snapshot_loading',
        code: JsonRpcErrorCode.ServiceUnavailable,
        when: 'Reading the listing, the series and agencies asked for, or their announcement texts takes longer than this call has.',
        recovery:
          'Add single series or agencies to get an answer without the full listing, or repeat this call after the wait given; the listing takes a minute or more to load and keeps loading meanwhile.',
        retryable: true,
      },
      {
        reason: 'upstream_unavailable',
        code: JsonRpcErrorCode.ServiceUnavailable,
        when: 'USAJOBS did not send the open announcements, their texts, or a code list needed to understand an input.',
        recovery:
          'Wait about a minute, then repeat this call with the same arguments; USAJOBS is slow or not answering right now.',
        retryable: true,
        thrownBy: 'service',
      },
      {
        reason: 'text_scope_required',
        code: JsonRpcErrorCode.ValidationError,
        when: `text_phrase has no readable series or agency scope, more than ${MAX_SCOPE_PAIRS} combinations or more than ${MAX_TEXTS} open announcements.`,
        recovery:
          'Name a single series or agency, or combine one of each to narrow the search. A series group needs an agency. Leave out text_phrase for a broader search.',
        retryable: false,
      },
      {
        reason: 'group_required',
        code: JsonRpcErrorCode.ValidationError,
        when: 'targeted_only is set without a group other than public.',
        recovery:
          'Add hiring_paths or current_agency to say which group the jobs should be limited to, or drop targeted_only.',
        retryable: false,
      },
      {
        reason: 'unknown_agency',
        code: JsonRpcErrorCode.ValidationError,
        when: 'A value of agencies or current_agency names no agency, or several.',
        recovery:
          'Pass a code from the candidates listed, or call usajobs_list_reference with topic agencies and a word from the name as filter.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'unknown_series',
        code: JsonRpcErrorCode.ValidationError,
        when: 'A value of series names no occupational series, or several.',
        recovery:
          'Pass a code from the candidates listed, or call usajobs_list_reference with topic series and a word from the occupation as filter.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'unknown_pay_plan',
        code: JsonRpcErrorCode.ValidationError,
        when: 'pay_plan, or the letters in front of a grade, are not a pay plan.',
        recovery:
          'Pass a code from the candidates listed, or call usajobs_list_reference with topic pay_plans to find it; without a pay plan, grades are compared in GS.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'mixed_pay_plans',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The grades, promotion_min or pay_plan name different pay plans.',
        recovery:
          'Give the grades and pay_plan of one pay plan, and make a separate call for each other plan.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'unknown_state',
        code: JsonRpcErrorCode.ValidationError,
        when: 'A value of states is not a US state, territory, or DC.',
        recovery:
          'Pass a US state or territory as its name or two-letter postal code, such as Ohio or OH; for jobs abroad use country.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'too_many_values',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The values of series or agencies, split at their commas, name more than 60 entries.',
        recovery:
          'Name at most 60 series and 60 agencies in one call and make another for the rest, or name a department, which covers all of its agencies.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'invalid_cursor',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The cursor cannot be read, or came from other filters or another sort.',
        recovery:
          'Repeat the search without cursor, or pass next_cursor unchanged with the same filters and sort.',
        retryable: false,
      },
    ],

    async handler({ cursor, limit, ...filters }, ctx) {
      if (filters.targeted_only && !namesGroup(filters)) {
        throw ctx.fail(
          'group_required',
          'targeted_only leaves out jobs open to the public, and no other group was named.',
        );
      }

      using deadline = new Deadline(ctx.signal);
      const codes = await resolveFilterCodes(filters, { deadline, fail: ctx.fail });
      const { applied, identity, query } = toQuery(filters, codes);
      const hash = hashQuery(NAME, identity);
      const after = cursor === undefined ? undefined : decodeCursor(cursor, hash);
      if (after?.ok === false) throw ctx.fail('invalid_cursor', after.problem);

      const phrase = filters.text_phrase;
      const pairs = phrase === undefined ? undefined : toLivePairs(query);
      if (phrase !== undefined && !pairs) {
        throw ctx.fail(
          'text_scope_required',
          `text_phrase needs a series or agency and at most ${MAX_SCOPE_PAIRS} archive queries.`,
        );
      }

      const names = getCodeLists();
      const [source] = await Promise.all([
        findOpenings(query, { context: ctx, deadline }),
        query.keywords !== undefined && names.loadNames(deadline),
      ]);
      if (source.state === 'loading') {
        throw ctx.fail('snapshot_loading', ...describeLoading(source, query));
      }

      const page = pageSize.apply(limit);
      const lacksNames = query.keywords !== undefined && !names.hasNames;
      const today = todayEastern();
      const texts =
        phrase !== undefined && pairs
          ? await getTextStore().search(
              phrase,
              pairs,
              source.openings.rows,
              today,
              { context: ctx, deadline },
              query.series,
            )
          : undefined;
      if (texts?.state === 'too_broad') {
        throw ctx.fail(
          'text_scope_required',
          `More than ${MAX_TEXTS} open announcements belong to these series and agencies before other filters.`,
        );
      }
      if (texts?.state === 'loading')
        throw ctx.fail('snapshot_loading', ...describeLoading(texts, query));
      const search = {
        after: after?.position,
        isScoped: source.isScoped,
        limit: page.limit,
        names,
        query,
        rows: source.openings.rows,
        today,
      };
      const result = texts
        ? searchOpenings({
            ...search,
            isScoped: true,
            rows: texts.rows,
            withoutPhrase: () => searchOpenings(search).total,
          })
        : searchOpenings(search);
      ctx.enrich.total(result.total);
      ctx.enrich({ applied, as_of: source.openings.asOf, source: SOURCE });

      const notices = [
        ...(page.notice === undefined ? [] : [page.notice]),
        ...(texts && !after && result.notices.length
          ? ['Suggestions for other filters consider only announcements matching text_phrase.']
          : []),
        ...(texts?.missing
          ? [
              `Announcement text is missing for ${texts.missing} open jobs in this scope. Their phrase matches are unknown.`,
            ]
          : []),
        ...result.notices,
        ...(lacksNames ? [KEYWORDS_WITHOUT_NAMES] : []),
        ...explainSource(source, query),
        ...explainFiledApart(codes),
        ...(after ? [] : explainRetired(codes, isFiledIn(source.openings.rows))),
        ...explainGraduates(filters.hiring_paths ?? []),
      ];
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));
      return toOutput(result, hash, names, texts?.matches);
    },

    format: (output) => [{ type: 'text', text: render(output) }],
  });
}

/** The tool as it is by default. `lint:mcp` checks exported definitions, not what builds them. */
export const searchOpeningsTool = buildSearchOpeningsTool({ clampLimits: true });

/** Whether the call names a group that a job can be limited to. */
function namesGroup({ current_agency: employer, hiring_paths: paths = [] }: Filters): boolean {
  return employer !== undefined || paths.some((path) => path !== PUBLIC_PATH);
}

/** The filters in the three forms they are needed in. */
interface ResolvedQuery {
  /** For the caller to read, with names beside the codes. */
  applied: Applied;
  /** For the cursor. It leaves the names out, which a reloaded code list can change. */
  identity: QueryParts;
  /** For the search. */
  query: OpeningsQuery;
}

function toQuery(filters: Filters, codes: FilterCodes): ResolvedQuery {
  const { bare, named } = byParameter(codes);
  const plain = {
    ...filters,
    hiring_paths: acceptedGroups(filters),
    // False is the same as leaving them out.
    targeted_only: filters.targeted_only || undefined,
    remote: filters.remote || undefined,
  };
  const identity = { ...plain, ...bare };
  return {
    identity,
    query: {
      ...identity,
      current_agency: codes.currentAgency?.target,
      agencies: codes.agencies?.map(({ target }) => target),
      ...typedGrades(filters, codes),
    },
    applied: toApplied({ ...plain, ...named }),
  };
}

/** The public goes with any other group, unless the caller wants only what is limited to a group. */
function acceptedGroups({
  hiring_paths: requested = [],
  targeted_only: isTargeted,
}: Filters): string[] | undefined {
  if (requested.includes(ANY_PATH)) return [ANY_PATH];
  const groups = new Set([PUBLIC_PATH, ...requested]);
  if (isTargeted) groups.delete(PUBLIC_PATH);
  return groups.size > 0 ? [...groups] : undefined;
}

/** The message and data for a call that ran out of time. What to do next depends on what it was reading. */
function describeLoading(
  underway: OpeningsUnderway,
  { agencies, series }: OpeningsQuery,
): [message: string, data: Record<string, unknown>] {
  const { pagesRead, pagesTotal, reading, retryAfter } = underway;
  const progress = describeProgress(underway);
  const data = {
    pages_read: pagesRead,
    ...(pagesTotal !== undefined && { pages_total: pagesTotal }),
    ...(retryAfter !== undefined && { retryAfter }),
  };
  if (reading === 'scope') {
    const hint =
      'Repeat this call now; pages already read are kept for 15 minutes, so it continues where this one stopped.';
    return [
      `USAJOBS did not send these announcements in time: ${progress}.`,
      { ...data, recovery: { hint } },
    ];
  }
  const message = `The listing of open announcements is still loading: ${progress}.`;
  if (!agencies && !series) return [message, data];
  const hint =
    'Repeat this call after the wait given; this scope needs the full listing, which keeps loading meanwhile.';
  return [message, { ...data, recovery: { hint } }];
}

function toOutput(
  result: OpeningsResult,
  hash: string,
  names: CodeNames,
  excerpts?: ReadonlyMap<string, TextMatch[]>,
): Output {
  const { couldNotCompare, isWantedPlace, limitedToOthers, matches, next, relatedSeries } = result;
  return {
    announcements: matches.map(({ announcement, matchedPaths }) => ({
      ...toAnnouncementRow(announcement, names, isWantedPlace && { isWanted: isWantedPlace }),
      matched_paths: [...matchedPaths],
      ...(excerpts && { text_matches: excerpts.get(announcement.controlNumber) }),
    })),
    ...(next && { next_cursor: encodeCursor(hash, next) }),
    limited_to_others: {
      count: limitedToOthers.count,
      by_path: limitedToOthers.byPath.map((path) => ({ ...path })),
    },
    ...(couldNotCompare && { could_not_compare: couldNotCompare }),
    ...(relatedSeries && { related_series: relatedSeries.map((one) => ({ ...one })) }),
  };
}

function render({
  announcements,
  could_not_compare: unjudged,
  limited_to_others: others,
  next_cursor: cursor,
  related_series: related,
}: Output): string {
  const groups = others.by_path.map(({ code, count }) => `${code} ${count}`).join('; ');
  return [
    ...(announcements.length > 0
      ? announcements.map((row) =>
          [
            renderAnnouncementRow(row),
            ...(row.text_matches ?? []).map(({ section, excerpt }) =>
              renderFacts({ [section]: excerpt }),
            ),
          ].join('\n'),
        )
      : ['No announcements.']),
    renderFacts({
      'Limited to other groups': groups ? `${others.count} (${groups})` : String(others.count),
    }),
    unjudged &&
      renderFacts({
        'Could not compare': Object.entries(unjudged)
          .map(([subject, count]) => `${subject} ${count}`)
          .join('; '),
      }),
    related &&
      renderFacts({
        'Related series': related
          .map(
            ({ code, matches, name, openings }) =>
              `${codeWithName(code, name)} (matches ${matches}, openings without keywords ${openings})`,
          )
          .join('; '),
      }),
    cursor !== undefined && renderNextCursor(cursor),
  ]
    .filter(Boolean)
    .join('\n\n');
}
