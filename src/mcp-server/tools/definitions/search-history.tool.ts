/**
 * @fileoverview `usajobs_search_history`: the announcements of an occupation, an agency, or the
 * whole government that opened in a past window, counted by year, outcome, and advertised pay,
 * and listed.
 * @module mcp-server/tools/definitions/search-history.tool
 */

import { type Context, tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import type { ToolGates } from '../../../config/server-config.js';
import { isOpenOn } from '../../../services/announcements/announcement.js';
import {
  type FilterQuery,
  STATUSES,
  toArchiveScope,
} from '../../../services/announcements/filters.js';
import {
  getCanvasBridge,
  type HistoryResult,
} from '../../../services/canvas-bridge/canvas-bridge.js';
import { explainCoverage, explainTooBroad } from '../../../services/history/history-notices.js';
import {
  type HistoryUnderway,
  MAX_HISTORY_ANNOUNCEMENTS,
  readHistory,
  resolveDates,
  type WindowCount,
} from '../../../services/history/history-plan.js';
import { DEFAULT_CODES, DEFAULT_PAY_GROUPS } from '../../../services/history/history-summary.js';
import { type HistoryMatches, searchHistory } from '../../../services/history/search-history.js';
import { KEYWORDS_WITHOUT_NAMES } from '../../../services/openings/search-notices.js';
import { getCodeLists } from '../../../services/reference/code-lists.js';
import type { CodeNames } from '../../../services/reference/code-names.js';
import { isSeriesGroup } from '../../../services/reference/series-codes.js';
import { STATUS_ALIASES } from '../../../services/reference/statuses.js';
import { Deadline } from '../../../services/usajobs/deadline.js';
import { todayEastern } from '../../../services/usajobs/eastern-date.js';
import { describeProgress } from '../../../services/windows/page-progress.js';
import {
  MAX_SCOPE_PAIRS,
  type ScopePair,
  toScopePairs,
} from '../../../services/windows/scope-pairs.js';
import {
  dollars,
  range,
  recordRowSchema,
  renderAnnouncementRow,
  renderFacts,
  toAnnouncementRow,
} from '../shared/announcement-row.js';
import {
  appliedField,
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
import { filterFields } from '../shared/filter-fields.js';
import { blankAsUnset, choicesOrUnset } from '../shared/input-edges.js';
import { renderTable } from '../shared/markdown-table.js';
import { pageLimit, rowCount } from '../shared/page-limit.js';

const NAME = 'usajobs_search_history';
const MAX_ROWS = 1000;
const ALL_OF = new Intl.ListFormat('en-US', { type: 'conjunction' });

const DESCRIPTION = `Count and list federal job announcements opened in a past window, for the occupational series, agencies, or both that you name, or for the whole government if you name neither: announcements a year, how they ended, advertised pay by grade, and the announcements themselves. Where there are more than ${MAX_HISTORY_ANNOUNCEMENTS.toLocaleString('en-US')}, it only counts them. Coverage is reliable from March 2017 on. An announcement is not a position, and many statuses are never finalized, so canceled counts are a floor and hires cannot be counted.`;
const STAGING_DESCRIPTION =
  'The matching rows are also staged as SQL tables; the response names the dataset.';

const filtersSchema = z.object({
  series: filterFields.series.describe(
    `Occupational series, as four-digit codes or exact names: 2210, or Nurse. GS-2210 is read as 2210, in any pay plan. A group such as 0800 covers every series that begins with 08, and needs agencies beside it. Left out, every series counts. Each series with each agency is one combination, as is each value when only one of the two is given; beside a group, each agency is one, whatever series are named. A call takes ${MAX_SCOPE_PAIRS}.`,
  ),
  agencies: filterFields.agencies.describe(
    'Hiring agencies or departments, as codes, acronyms, or names: VA, NASA, or Forest Service. A department covers all of its agencies. The few announcements published without an agency code are found only through their department. Left out, every agency counts, so a call with neither series nor agencies covers the whole government.',
  ),
  opened_from: blankAsUnset(z.iso.date()).describe(
    'First day of the window, YYYY-MM-DD: an announcement counts if it opened in it. The default is January 1, three years before the year of opened_to.',
  ),
  opened_to: blankAsUnset(z.iso.date()).describe(
    'Last day of the window, YYYY-MM-DD. The default is today.',
  ),
  keywords: filterFields.keywords,
  states: filterFields.states,
  city: filterFields.city,
  pay_plan: filterFields.pay_plan,
  grade_min: filterFields.grade_min,
  grade_max: filterFields.grade_max,
  statuses: choicesOrUnset(STATUSES, STATUS_ALIASES).describe(
    'How the announcements stand now, to list only the canceled ones, for example; one with any of them matches. The counts then cover only these, so leave it out to see what share was canceled. not-published = USAJOBS gives none.',
  ),
});

type Filters = z.infer<typeof filtersSchema>;

const announcementCount = z.int().describe('How many announcements this is.');
const canceledCount = z.int().describe('How many of them have the status Job canceled.');

const outputSchema = z.object({
  status: z
    .enum(['complete', 'too_broad'])
    .describe(
      'complete: every announcement in the scope was read. The first page has all the counts; a page requested with cursor has only announcements. too_broad: there are too many to read, and only window_counts is given.',
    ),
  window_counts: z
    .array(
      z
        .object({
          agency_code: z
            .string()
            .optional()
            .describe('Code of the agency or department. Left out when it counts every agency.'),
          series_code: z
            .string()
            .optional()
            .describe('Four-digit occupational series. Left out when it counts every series.'),
          opened_from: z.iso.date().describe('First day counted.'),
          opened_to: z.iso.date().describe('Last day counted.'),
          announcements: announcementCount,
        })
        .describe('One count.'),
    )
    .optional()
    .describe(
      'How many announcements opened, before any other filter: one count for each combination of series and agency, or for each agency when series has a group. With only one of these, or without series and agencies, it is one for each calendar year where the window has 2 to 12 of them.',
    ),
  announcements_read: z
    .int()
    .optional()
    .describe(
      'How many announcements the series, agencies, and window hold, before the other filters.',
    ),
  could_not_compare: z
    .object({
      location: z.int().optional().describe('Lists no location, or a US one without a state.'),
      grade: z
        .int()
        .optional()
        .describe('Has no grade to compare, or is in another pay plan when none was asked for.'),
    })
    .optional()
    .describe(
      'Announcements left out because a filter could not judge them, counted by what was missing. They may fit. One can count under two.',
    ),
  by_year: z
    .array(
      z
        .object({
          year: z.int().describe('The year they opened.'),
          partial: z
            .literal(true)
            .optional()
            .describe(
              'Present when only part of the year is counted, because the window cuts it or it is not over.',
            ),
          announcements: announcementCount,
          open_to_public: z.int().describe('How many of them accepted the public.'),
          groups_not_published: z
            .int()
            .describe('How many of them published no hiring paths, so who could apply is unknown.'),
          canceled: canceledCount,
          canceled_share: z
            .number()
            .optional()
            .describe(
              'Derived, from 0 to 1: canceled divided by announcements. A floor, because many statuses are never finalized. Left out for a year without announcements.',
            ),
          by_status: z
            .array(
              z
                .object({
                  status: z
                    .string()
                    .describe(
                      'Status on USAJOBS, or "not published" where it gives none, which the statuses topic of usajobs_list_reference lists as none.',
                    ),
                  announcements: announcementCount,
                })
                .describe('One status.'),
            )
            .describe('How they stand now, the most common status first.'),
          pay_plans: z
            .array(
              z
                .object({
                  pay_plan: z.string().describe('Pay plan code, such as GS.'),
                  announcements: announcementCount,
                })
                .describe('One pay plan.'),
            )
            .describe('The pay plans they are in, the most common first.'),
        })
        .describe('One year.'),
    )
    .optional()
    .describe('All matches by the year they opened, the earliest first.'),
  pay: z
    .array(
      z
        .object({
          year: z.int().describe('The year they opened.'),
          pay_plan: z.string().optional().describe('Pay plan code, such as GS.'),
          grade_min: z.string().optional().describe('Lowest grade offered in this pay plan.'),
          grade_max: z.string().optional().describe('Highest grade offered in this pay plan.'),
          salary_period: z
            .string()
            .optional()
            .describe('The time the pay is for, such as Per Year or Per Hour.'),
          announcements: announcementCount,
          median_salary_min: z
            .number()
            .optional()
            .describe('Median of the lowest pay they advertised, in US dollars.'),
          median_salary_max: z
            .number()
            .optional()
            .describe('Median of the highest pay they advertised, in US dollars.'),
        })
        .describe('The announcements with the same year, pay plan, grades, and pay period.'),
    )
    .optional()
    .describe(
      `Pay as advertised, not as paid, in groups: those with the most announcements, ${DEFAULT_PAY_GROUPS} unless summary_limit says otherwise. Announcements without pay are in none.`,
    ),
  pay_group_count: z.int().optional().describe('How many pay groups there are in all.'),
  agencies: z
    .array(
      z
        .object({
          code: z
            .string()
            .describe('Code of the agency, or of the department when no agency is named.'),
          name: z.string().optional().describe('Its name.'),
          announcements: announcementCount,
          canceled: canceledCount,
        })
        .describe('One agency.'),
    )
    .optional()
    .describe(
      `The agencies the matches are from: those with the most, ${DEFAULT_CODES} unless summary_limit says otherwise.`,
    ),
  agency_count: z.int().optional().describe('How many agencies there are in all.'),
  series: z
    .array(
      z
        .object({
          code: z.string().describe('Four-digit occupational series.'),
          name: z.string().optional().describe('Name of the occupation.'),
          announcements: announcementCount,
          canceled: canceledCount,
        })
        .describe('One series.'),
    )
    .optional()
    .describe(
      `The series the matches are in: those with the most, ${DEFAULT_CODES} unless summary_limit says otherwise. An announcement in several counts under each, so some may not have been asked for.`,
    ),
  series_count: z.int().optional().describe('How many series there are in all.'),
  dataset: z
    .object({
      name: z.string().describe('Name of the dataset. The names of its tables start with it.'),
      tables: z
        .array(
          z
            .object({
              name: z.string().describe('Name of the table in SQL.'),
              rows: z.int().describe('How many rows it has.'),
            })
            .describe('One table.'),
        )
        .describe('The tables in it.'),
      expires_at: z.string().describe('The latest it can last. It can be dropped sooner.'),
    })
    .optional()
    .describe('Every match as SQL tables, on servers that stage them.'),
  announcements: z
    .array(recordRowSchema)
    .describe('The matching announcements on this page, the latest to open first.'),
  next_cursor: nextCursorField,
});

type Output = z.infer<typeof outputSchema>;

/** Builds the tool. The gates decide how it treats an oversized limit and whether it promises SQL tables. */
export function buildSearchHistoryTool({
  canvas,
  clampLimits,
}: Pick<ToolGates, 'canvas' | 'clampLimits'>) {
  const pageSize = pageLimit({ cap: MAX_ROWS, clamp: clampLimits, rows: 'announcements' });
  const summarySize = rowCount('summary_limit', { cap: MAX_ROWS, clamp: clampLimits });

  return tool(NAME, {
    description: canvas ? `${DESCRIPTION} ${STAGING_DESCRIPTION}` : DESCRIPTION,
    annotations: { readOnlyHint: true, openWorldHint: true },
    sourceUrl:
      'https://github.com/cyanheads/usajobs-mcp-server/blob/main/src/mcp-server/tools/definitions/search-history.tool.ts',

    input: filtersSchema.extend({
      summary_limit: summarySize.field
        .optional()
        .describe(
          `How many pay groups, agencies, and series the first page counts, ${MAX_ROWS} of each at most. Left out, it is the ${DEFAULT_PAY_GROUPS} largest pay groups and the ${DEFAULT_CODES} largest agencies and series.`,
        ),
      limit: pageSize.field,
      cursor: cursorField,
    }),
    output: outputSchema,

    enrichment: {
      totalCount: z
        .number()
        .describe(
          'How many announcements match, on all pages together. For too_broad, the sum of window_counts.',
        ),
      retrieved_at: z
        .string()
        .describe(
          'When the announcements were read from USAJOBS. If they were read at different times, the earliest.',
        ),
      source: sourceField,
      applied: appliedField,
      notice: z.string().optional().describe('What to know about this result.'),
    },
    enrichmentTrailer: { applied: { render: renderApplied } },

    errors: [
      {
        reason: 'too_many_scopes',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The series and agencies make more than five combinations.',
        recovery: 'Split the request into calls of at most five series-agency combinations each.',
        retryable: false,
      },
      {
        reason: 'scope_required',
        code: JsonRpcErrorCode.ValidationError,
        when: 'series has a group, such as 0800, and agencies is left out.',
        recovery:
          'Add an agency to agencies, or name up to five single series in place of the group; usajobs_list_reference with topic series and the group as filter lists them.',
        retryable: false,
      },
      {
        reason: 'invalid_date_range',
        code: JsonRpcErrorCode.ValidationError,
        when: 'opened_from is after opened_to.',
        recovery: 'Set opened_from on or before opened_to, which is today when left out.',
        retryable: false,
      },
      {
        reason: 'unknown_agency',
        code: JsonRpcErrorCode.ValidationError,
        when: 'A value of agencies names no agency, or several, as OT and LL do.',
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
        when: 'pay_plan, grade_min, and grade_max name different pay plans.',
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
          'Pass a US state or territory as its name or two-letter postal code, such as Ohio or OH.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'too_many_values',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The values of series or agencies, split at their commas, name more than 60 entries.',
        recovery: 'Split the request into calls of at most five series-agency combinations each.',
        retryable: false,
        thrownBy: 'service',
      },
      {
        reason: 'invalid_cursor',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The cursor cannot be read, or came from other filters.',
        recovery:
          'Repeat the search without cursor, or pass next_cursor unchanged with the same filters.',
        retryable: false,
      },
      {
        reason: 'history_incomplete',
        code: JsonRpcErrorCode.Timeout,
        when: 'Counting or reading the announcements takes longer than this call has. What arrived is kept.',
        recovery:
          'Repeat the same call now; what has arrived is kept for 15 minutes, so it continues where this one stopped.',
        retryable: true,
      },
      {
        reason: 'upstream_unavailable',
        code: JsonRpcErrorCode.ServiceUnavailable,
        when: 'USAJOBS did not send the announcements, or a code list needed to understand an input.',
        recovery:
          'Wait about a minute, then repeat the same call; USAJOBS is slow or not answering, and what has arrived is kept for 15 minutes.',
        retryable: true,
        thrownBy: 'service',
      },
    ],

    async handler({ cursor, limit, summary_limit: summaryLimit, ...filters }, ctx) {
      using deadline = new Deadline(ctx.signal);
      const codes = await resolveFilterCodes(filters, {
        deadline,
        fail: ctx.fail,
        refuseGroups: true,
      });
      const { bare, named } = byParameter(codes);
      const hash = hashQuery(NAME, { ...filters, ...bare });
      const after = cursor === undefined ? undefined : decodeCursor(cursor, hash);
      if (after?.ok === false) throw ctx.fail('invalid_cursor', after.problem);

      // The cursor's dates first, or a window left to its default would move at midnight.
      const dates = resolveDates(
        after?.position.from ?? filters.opened_from,
        after?.position.to ?? filters.opened_to,
      );
      const { openedFrom, openedTo } = dates;
      if (openedFrom > openedTo) {
        throw ctx.fail(
          'invalid_date_range',
          `opened_from (${openedFrom}) is after opened_to (${openedTo}).`,
        );
      }
      const pairs = toPairs(codes);
      const groups = bare.series?.filter(isSeriesGroup) ?? [];
      if (!pairs) {
        throw ctx.fail(
          'scope_required',
          `USAJOBS can't be asked for a group of series by itself, so ${ALL_OF.format(groups)} ${groups.length > 1 ? 'need an agency beside them' : 'needs an agency beside it'}.`,
        );
      }
      if (pairs.length > MAX_SCOPE_PAIRS) {
        throw ctx.fail(
          'too_many_scopes',
          `The series and agencies make ${pairs.length} combinations, and one call reads at most ${MAX_SCOPE_PAIRS}.`,
        );
      }

      const names = getCodeLists();
      const [history] = await Promise.all([
        readHistory(pairs, dates, { context: ctx, deadline }),
        names.loadNames(deadline),
      ]);
      if (history.state === 'incomplete') {
        throw ctx.fail('history_incomplete', ...describeUnderway(history));
      }
      const retrievedAt = new Date(history.readAt).toISOString();
      const { city, keywords, statuses } = filters;
      const window = { opened_from: openedFrom, opened_to: openedTo };
      // With a group the agencies are read whole, so the series are left to what follows the read.
      const unreadSeries = groups.length > 0 ? bare.series : undefined;
      const applied = toApplied(
        history.state === 'too_broad'
          ? // Counts are made without the other filters, whatever the caller sent.
            {
              series: unreadSeries ? undefined : named.series,
              agencies: named.agencies,
              ...window,
            }
          : { ...named, ...window, keywords, city, statuses },
      );
      ctx.enrich({ applied, retrieved_at: retrievedAt, source: SOURCE });
      // Whatever the other filters make of them. A count of none is no announcement.
      const inScope =
        history.state === 'complete'
          ? history.rows
          : history.counts.filter(({ announcements }) => announcements > 0);
      const scopeNotices = [
        ...explainCoverage(dates),
        ...explainFiledApart(codes),
        ...explainRetired(codes, isFiledIn(inScope)),
      ];

      if (history.state === 'too_broad') {
        const total = history.counts.reduce((sum, { announcements }) => sum + announcements, 0);
        ctx.enrich.total(total);
        const ignored = [...(unreadSeries ? ['series'] : []), ...namesOfUnread(filters)];
        const notice = explainTooBroad(total, pairs, ignored);
        ctx.enrich.notice([notice, ...scopeNotices].join(' '));
        const counts = history.counts.map(toWindowCount);
        return { status: 'too_broad' as const, window_counts: counts, announcements: [] };
      }

      const page = pageSize.apply(limit);
      // Later pages have no counts to lengthen.
      const summary =
        after || summaryLimit === undefined ? undefined : summarySize.apply(summaryLimit);
      const lacksNames = filters.keywords !== undefined && !names.hasNames;
      const result = searchHistory({
        after: after?.position,
        dates,
        limit: page.limit,
        names,
        pairs,
        query: toFilterQuery(filters, codes),
        read: history,
        series: unreadSeries,
        summaryLimit: summary?.limit,
      });
      const { matches } = result;
      ctx.enrich.total(matches.length);

      const staged = after
        ? undefined
        : await stageMatches({ names, retrievedAt, rows: matches, scope: applied }, ctx);
      const notices = [
        page.notice,
        summary?.notice,
        lacksNames ? KEYWORDS_WITHOUT_NAMES : undefined,
        ...result.notices,
        ...(after ? [] : scopeNotices),
        staged?.notice,
      ].filter((notice) => notice !== undefined);
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      return {
        status: 'complete' as const,
        ...result.counts,
        ...(staged?.dataset && { dataset: staged.dataset }),
        announcements: toRows(result, names),
        ...(result.next && {
          next_cursor: encodeCursor(hash, { ...result.next, from: openedFrom, to: openedTo }),
        }),
      };
    },

    format: (output) => [{ type: 'text', text: render(output) }],
  });
}

/** The tool as it is by default. `lint:mcp` checks exported definitions, not what builds them. */
export const searchHistoryTool = buildSearchHistoryTool({ canvas: true, clampLimits: true });

/**
 * The archive queries for the call, none when it covers the whole government, and undefined when
 * its series have a group and no agency to read it from. No group of agencies gets here, since
 * they were refused.
 */
function toPairs({ agencies = [], series = [] }: FilterCodes): ScopePair[] | undefined {
  return toScopePairs(
    series.map(({ code }) => code),
    agencies.flatMap(({ target }) => toArchiveScope(target) ?? []),
  );
}

/** The filters that are applied after reading, without the series, which are kept apart if they are. */
function toFilterQuery(filters: Filters, codes: FilterCodes): FilterQuery {
  return {
    keywords: filters.keywords,
    states: codes.states?.map(({ label }) => label),
    city: filters.city,
    statuses: filters.statuses,
    ...typedGrades(filters, codes),
  };
}

/** The parameters the caller sent that say nothing until the announcements are read, series aside. */
function namesOfUnread({ agencies, opened_from, opened_to, series, ...others }: Filters): string[] {
  return Object.entries(others).flatMap(([name, value]) => (value === undefined ? [] : [name]));
}

/** The page's announcements as rows. A place filter's locations come first in each. */
function toRows({ isWantedPlace, rows }: HistoryMatches, names: CodeNames) {
  const today = todayEastern();
  return rows.map((row) => ({
    ...toAnnouncementRow(row, names, isWantedPlace && { isWanted: isWantedPlace }),
    open_now: isOpenOn(row, today),
  }));
}

/** The message and data for a call that ran out of time. */
function describeUnderway(
  underway: HistoryUnderway,
): [message: string, data: Record<string, unknown>] {
  const { pagesRead, pagesTotal, years } = underway;
  if (years) {
    const { counted, total } = years;
    return [
      `USAJOBS did not send all of these counts in time: ${counted} of ${total} years are in.`,
      { years_counted: counted, years_total: total },
    ];
  }
  return [
    `USAJOBS did not send all of these announcements in time: ${describeProgress(underway)}.`,
    { pages_read: pagesRead, ...(pagesTotal !== undefined && { pages_total: pagesTotal }) },
  ];
}

/** Stages every match as SQL tables, where that is on and there is something to stage. */
async function stageMatches(
  result: HistoryResult,
  ctx: Context,
): Promise<{ dataset?: Output['dataset']; notice?: string }> {
  const bridge = getCanvasBridge();
  if (!bridge || result.rows.length === 0) return {};
  const staged = await bridge.stage(result, ctx);
  if (!staged) {
    return {
      notice: 'SQL tables could not be staged for this result; the summary and rows are complete.',
    };
  }
  const { expiresAt, name, tables } = staged;
  const count = result.rows.length;
  return {
    dataset: { name, tables, expires_at: expiresAt },
    notice: `${count === 1 ? 'The one match is' : `All ${count} matches are`} staged as ${name}. Call usajobs_dataframe_describe with it for the columns, then usajobs_dataframe_query.`,
  };
}

function toWindowCount({
  agencyCode,
  announcements,
  departmentCode,
  openedFrom,
  openedTo,
  series,
}: WindowCount) {
  return {
    agency_code: agencyCode ?? departmentCode,
    series_code: series,
    opened_from: openedFrom,
    opened_to: openedTo,
    announcements,
  };
}

function render(output: Output): string {
  const { announcements, dataset, next_cursor: cursor, status, window_counts: counts } = output;
  return [
    renderFacts({ Status: status }),
    counts &&
      renderTable('Announcements opened', counts, {
        Agency: ({ agency_code }) => agency_code ?? 'all',
        Series: ({ series_code }) => series_code ?? 'all',
        From: ({ opened_from }) => opened_from,
        To: ({ opened_to }) => opened_to,
        Announcements: ({ announcements }) => announcements,
      }),
    ...renderSummary(output),
    dataset &&
      renderFacts({
        'SQL dataset': dataset.name,
        Tables: dataset.tables.map(({ name, rows }) => `${name} (${rows} rows)`).join('; '),
        'Expires at': dataset.expires_at,
      }),
    ...announcements.map(renderAnnouncementRow),
    status === 'complete' && announcements.length === 0 && 'No announcements.',
    cursor !== undefined && renderNextCursor(cursor),
  ]
    .filter(Boolean)
    .join('\n\n');
}

function renderSummary({
  agencies,
  agency_count: agencyCount,
  announcements_read: read,
  by_year: years,
  could_not_compare: unjudged,
  pay,
  pay_group_count: payGroupCount,
  series,
  series_count: seriesCount,
}: Output): (string | undefined)[] {
  const codeColumns = {
    Code: ({ code }: { code: string }) => code,
    Name: ({ name }: { name?: string | undefined }) => name,
    Announcements: ({ announcements }: { announcements: number }) => announcements,
    Canceled: ({ canceled }: { canceled: number }) => canceled,
  };
  return [
    renderFacts({
      'Announcements read': read?.toString(),
      'Could not compare':
        unjudged &&
        Object.entries(unjudged)
          .map(([subject, count]) => `${subject} ${count}`)
          .join('; '),
    }),
    years &&
      renderTable('By year', years, {
        Year: ({ partial, year }) => (partial ? `${year} (partial)` : year),
        Announcements: ({ announcements }) => announcements,
        'Open to the public': ({ open_to_public }) => open_to_public,
        'Groups not published': ({ groups_not_published }) => groups_not_published,
        Canceled: ({ canceled }) => canceled,
        'Canceled share': ({ canceled_share }) => canceled_share,
        Statuses: ({ by_status }) =>
          by_status.map(({ announcements, status }) => `${status} ${announcements}`).join('; '),
        'Pay plans': ({ pay_plans }) =>
          pay_plans.map(({ announcements, pay_plan }) => `${pay_plan} ${announcements}`).join('; '),
      }),
    pay &&
      renderTable(`Advertised pay (${pay.length} of ${payGroupCount} groups)`, pay, {
        Year: ({ year }) => year,
        'Pay plan': ({ pay_plan }) => pay_plan,
        Grade: ({ grade_max, grade_min }) => range(grade_min, grade_max),
        Period: ({ salary_period }) => salary_period,
        Announcements: ({ announcements }) => announcements,
        'Median lowest': ({ median_salary_min }) => dollars(median_salary_min),
        'Median highest': ({ median_salary_max }) => dollars(median_salary_max),
      }),
    agencies &&
      renderTable(`Agencies (${agencies.length} of ${agencyCount})`, agencies, codeColumns),
    series && renderTable(`Series (${series.length} of ${seriesCount})`, series, codeColumns),
  ];
}
