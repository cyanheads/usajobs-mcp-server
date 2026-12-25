/**
 * @fileoverview `usajobs_list_reference`: the codes and terms the other inputs and results use.
 * @module mcp-server/tools/definitions/list-reference.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { ToolGates } from '../../../config/server-config.js';
import { toWords } from '../../../services/announcements/word-match.js';
import { getOpeningsSnapshot } from '../../../services/openings/openings-snapshot.js';
import { type CodeEntry, getCodeLists } from '../../../services/reference/code-lists.js';
import { GS_GRADES_URL } from '../../../services/reference/gs-grades.js';
import {
  COUNTED_TOPICS,
  findReferences,
  REFERENCE_TOPICS,
  type ReferenceEntry,
} from '../../../services/reference/reference-topics.js';
import { Deadline } from '../../../services/usajobs/deadline.js';
import { codeWithName, SOURCE, sourceField } from '../shared/attribution.js';
import {
  type CursorPosition,
  cursorField,
  decodeCursor,
  encodeCursor,
  hashQuery,
  nextCursorField,
  renderNextCursor,
} from '../shared/cursor.js';
import { resolveOneAgency } from '../shared/filter-codes.js';
import {
  blankAsUnset,
  type ChoiceAliases,
  choice,
  choiceOrDefault,
} from '../shared/input-edges.js';
import { pageLimit } from '../shared/page-limit.js';

const NAME = 'usajobs_list_reference';
const MAX_ENTRIES = 1000;
/** Longer than any agency or series name with its code in front. */
const MAX_FILTER_LENGTH = 200;

const SORT_ORDERS = ['code', 'open_announcements'] as const;

const TOPIC_ALIASES: ChoiceAliases = [
  ['hiring path', 'hiring_paths'],
  ['agency', 'agencies'],
  ['department', 'agencies'],
  ['departments', 'agencies'],
  ['occupational series', 'series'],
  ['occupation', 'series'],
  ['occupations', 'series'],
  ['pay plan', 'pay_plans'],
  ['grade', 'grades'],
  ['status', 'statuses'],
];

const entrySchema = z
  .object({
    code: z.string().describe('The code.'),
    label: z.string().describe('What the code is called.'),
    acronym: z
      .string()
      .optional()
      .describe(
        'The acronym of an agency. Some that USAJOBS lists without one have the one they use themselves.',
      ),
    parent: z
      .string()
      .optional()
      .describe('The department or group an agency belongs to: its code, then its name.'),
    active: z
      .literal(false)
      .optional()
      .describe(
        'False for a retired code. Most retired codes have no announcements, not even old ones. Otherwise left out.',
      ),
    description: z
      .string()
      .optional()
      .describe(
        'Who can apply under a hiring path, what a grade asks for, what a status means, or what the server holds.',
      ),
    open_announcements: z
      .int()
      .optional()
      .describe(
        'How many announcements with this code are open, whoever they accept. Only for hiring paths, agencies, series, and pay plans, and only when the server has a recent listing.',
      ),
  })
  .describe('One code.');

type Entry = z.infer<typeof entrySchema>;

const relatedSeriesSchema = z
  .object({
    code: z.string().describe('Four-digit occupational series.'),
    name: z.string().optional().describe('Name of the occupation.'),
    matches: z
      .int()
      .describe('How many open announcements in this series have a title matching filter.'),
    openings: z.int().describe('All open announcements in this series.'),
  })
  .describe('One series found in open job titles.');

type RelatedSeriesEntry = z.infer<typeof relatedSeriesSchema>;

/** Builds the tool. Only the way it treats an oversized `limit` depends on the gates. */
export function buildListReferenceTool({ clampLimits }: Pick<ToolGates, 'clampLimits'>) {
  const pageSize = pageLimit({ cap: MAX_ENTRIES, clamp: clampLimits, rows: 'entries' });

  return tool(NAME, {
    description:
      'Look up the codes and terms USAJOBS uses: hiring paths and who can apply under each, agencies, occupational series, pay plans, General Schedule grades, and announcement statuses. Use it to find the code for a name (or, for series, by words from open job titles), to learn what a code means, or, with topic coverage, to see how current and complete the data here is.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    sourceUrl:
      'https://github.com/cyanheads/usajobs-mcp-server/blob/main/src/mcp-server/tools/definitions/list-reference.tool.ts',

    input: z.object({
      topic: choice(REFERENCE_TOPICS, TOPIC_ALIASES).describe(
        'hiring_paths: the groups an announcement can accept. agencies: departments and the agencies in them. series: four-digit occupation codes. pay_plans: two-letter pay systems, such as GS. grades: the education or experience GS grades usually ask for. statuses: how far along an announcement is. coverage: how recent the listing of open announcements is, how far back history goes, and what a keyword search looks at.',
      ),
      filter: blankAsUnset(z.string().max(MAX_FILTER_LENGTH)).describe(
        'A code, an acronym, or words from the name; the start of a word is enough. For series, a group such as 0800 lists every series that begins with 08, and a word query also checks open job titles on page 1 when a recent listing is loaded. For grades, one grade such as GS-9. Leave it out to list every entry in use.',
      ),
      parent: blankAsUnset(z.string().max(MAX_FILTER_LENGTH)).describe(
        'For topic agencies, the department or group whose agencies to list, as a code, acronym, or name: HS, DHS, or Homeland Security. filter then looks among those alone.',
      ),
      sort: choiceOrDefault(SORT_ORDERS, 'code').describe(
        'code: the usual order, which for agencies, series, and pay plans is by code. open_announcements: the entries with the most open announcements first.',
      ),
      limit: pageSize.field,
      cursor: cursorField,
    }),

    output: z.object({
      entries: z
        .array(entrySchema)
        .describe('The matching entries, in an order that stays the same from page to page.'),
      related_series: z
        .array(relatedSeriesSchema)
        .optional()
        .describe(
          'On page 1 of a word-filtered series lookup, up to 10 series of open jobs whose titles match filter, most title matches first. Present only when a recent listing is loaded and at least one title matches.',
        ),
      next_cursor: nextCursorField,
    }),

    enrichment: {
      totalCount: z.number().describe('How many entries match, on all pages together.'),
      source: sourceField,
      retrieved_at: z
        .string()
        .describe(
          'When the codes were loaded from USAJOBS. For hiring_paths, grades, and statuses, the day they were last checked against it.',
        ),
      counts_as_of: z
        .string()
        .optional()
        .describe(
          'When the announcements counted in open_announcements and related_series were read from USAJOBS.',
        ),
      notice: z.string().optional().describe('What to know about this result.'),
    },

    errors: [
      {
        reason: 'upstream_unavailable',
        code: JsonRpcErrorCode.ServiceUnavailable,
        when: 'The agencies, series, or pay_plans list has not loaded yet, and USAJOBS did not send it.',
        recovery:
          'Wait about a minute, then repeat this call; the hiring_paths, grades, and statuses topics work meanwhile.',
        retryable: true,
        thrownBy: 'service',
      },
      {
        reason: 'invalid_cursor',
        code: JsonRpcErrorCode.ValidationError,
        when: 'The cursor cannot be read, came from another topic, filter, parent, or sort, or continues an order by open announcements that can no longer be counted.',
        recovery:
          'Repeat the call without cursor, or pass next_cursor unchanged with the same topic, filter, parent, and sort.',
        retryable: false,
      },
      {
        reason: 'unknown_agency',
        code: JsonRpcErrorCode.ValidationError,
        when: 'parent names no agency, or several.',
        recovery:
          'Pass one of the codes from the candidates listed as parent, or repeat the call with a word from the name as filter in its place.',
        retryable: false,
        thrownBy: 'service',
      },
    ],

    async handler({ cursor, filter, limit, parent: typedParent, sort, topic }, ctx) {
      const parentName = topic === 'agencies' ? typedParent : undefined;
      const query = hashQuery(NAME, {
        topic,
        filter: filter && toWords(filter).join(' '),
        parent: parentName && toWords(parentName).join(' '),
        sort: sort === 'code' ? undefined : sort,
      });
      const after = cursor === undefined ? undefined : decodeCursor(cursor, query);
      if (after?.ok === false) throw ctx.fail('invalid_cursor', after.problem);

      using deadline = new Deadline(ctx.signal);
      const parent =
        parentName === undefined
          ? undefined
          : await resolveOneAgency(parentName, { deadline, fail: ctx.fail });
      const sources = { codeLists: getCodeLists(), snapshot: getOpeningsSnapshot() };
      const matches = await findReferences(
        { filter, includeRelated: after === undefined, parent, topic },
        sources,
        deadline,
      );
      const total = matches.entries.length;
      ctx.enrich.total(total);
      ctx.enrich({
        source: SOURCE,
        retrieved_at: matches.retrievedAt,
        ...(matches.countsAsOf !== undefined && { counts_as_of: matches.countsAsOf }),
      });

      // A later page keeps the order of the first, even if a listing has come in or gone since.
      const hasCounts = matches.countsAsOf !== undefined;
      const isByCount =
        sort === 'open_announcements' && (after ? after.position.k !== null : hasCounts);
      if (isByCount && !hasCounts) {
        throw ctx.fail(
          'invalid_cursor',
          'This cursor continues an order by open announcements, and there is no recent listing left to count them in.',
        );
      }
      const ordered = isByCount
        ? matches.entries.toSorted((a, b) => openCount(b) - openCount(a))
        : matches.entries;

      const page = pageSize.apply(limit);
      let start = 0;
      if (after) {
        start = isByCount
          ? indexAfterCount(ordered, matches.entries, after.position)
          : indexAfter(ordered, after.position.c);
      }
      const shown = ordered.slice(start, start + page.limit);
      const entries = shown.map(toEntry);

      const related = after ? undefined : matches.relatedSeries;
      const isWordSeriesPage1 = !after && matches.wordSeriesFilter === true;

      const notices = page.notice === undefined ? [] : [page.notice];
      if (typedParent !== undefined && topic !== 'agencies') {
        notices.push('parent works only with topic agencies, so it was left out.');
      }
      if (sort === 'open_announcements' && !isByCount && total > 0) {
        notices.push(
          COUNTED_TOPICS.has(topic)
            ? 'There was no recent listing to count open announcements in, so the entries are in their usual order. A call of usajobs_search_openings loads one.'
            : `Open announcements are not counted for ${topic}, so the entries are in their usual order.`,
        );
      }
      if (total === 0) {
        if (isWordSeriesPage1) {
          notices.push(
            related
              ? 'No series name matches, so entries is empty; related_series lists the series of open jobs whose titles match.'
              : hasCounts
                ? 'No series entry or open job title matches. Try the start of one word, keywords in usajobs_search_openings, or omit filter to list them all.'
                : 'No series entry matches. No recent listing is loaded to check open job titles; use keywords in usajobs_search_openings instead.',
          );
        } else {
          notices.push(
            parent
              ? explainNoneWithin(parent, filter)
              : `No ${topic} entry matches. Try the start of one word of the name, or omit filter to list them all.`,
          );
        }
      } else if (entries.length === 0) {
        notices.push('This cursor is past the last entry.');
      } else if (matches.group !== undefined) {
        notices.push(
          `series takes ${matches.group} itself, for every series whose code begins with ${matches.group.slice(0, 2)}; usajobs_search_history needs an agency with it.`,
        );
      } else if (topic === 'grades') {
        notices.push(
          `This is OPM's general guidance (${GS_GRADES_URL}). Each announcement sets its own requirements.`,
        );
      } else if (isWordSeriesPage1) {
        if (related) {
          notices.push('related_series lists the series of open jobs whose titles match.');
        } else if (!hasCounts) {
          notices.push(
            'No recent listing is loaded to check open job titles; use keywords in usajobs_search_openings to find series used for this title.',
          );
        }
      }
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      const last = shown.at(-1);
      return {
        entries,
        ...(related && { related_series: related.map((one) => ({ ...one })) }),
        ...(last &&
          start + shown.length < total && {
            next_cursor: encodeCursor(query, {
              k: isByCount ? openCount(last) : null,
              c: last.code,
            }),
          }),
      };
    },

    format({ entries, next_cursor, related_series }) {
      const lines = entries.length > 0 ? entries.map(renderEntry) : ['No entries.'];
      if (related_series && related_series.length > 0) {
        lines.push(
          '',
          '**Related series (from open job titles)**',
          ...related_series.map(renderRelatedSeries),
        );
      }
      if (next_cursor !== undefined) lines.push('', renderNextCursor(next_cursor));
      return [{ type: 'text', text: lines.join('\n') }];
    },
  });
}

/** The tool as it is by default. `lint:mcp` checks exported definitions, not what builds them. */
export const listReferenceTool = buildListReferenceTool({ clampLimits: true });

/** For a parent under which there is no entry, or none that the filter finds. */
function explainNoneWithin({ code, label }: CodeEntry, filter: string | undefined): string {
  const name = codeWithName(code, label);
  return filter === undefined
    ? `No agency in use is listed under ${name}. Omit parent to list every agency.`
    : `No agencies entry under ${name} matches. Omit filter to see what is listed there, or omit parent to search every agency.`;
}

/**
 * Where the page after `code` starts. The place is looked up, since grade ranges don't sort as
 * text. A code that a reload has removed or retired meanwhile still has its place in the order,
 * because the lists that reload do sort that way.
 */
function indexAfter(entries: readonly ReferenceEntry[], code: string): number {
  const index = entries.findIndex((entry) => entry.code === code);
  if (index !== -1) return index + 1;
  const next = entries.findIndex((entry) => entry.code > code);
  return next === -1 ? entries.length : next;
}

/** What an entry is sorted by. Custom announcements are not counted, so theirs goes last. */
function openCount({ openAnnouncements = -1 }: ReferenceEntry): number {
  return openAnnouncements;
}

/**
 * Where the page after `position` starts among the entries sorted by count. Equal counts stay in
 * the usual order, which is that of `usual`. The counts can have changed since the page before, so
 * what follows is judged by the count the cursor has and not by the entry's own.
 */
function indexAfterCount(
  sorted: readonly ReferenceEntry[],
  usual: readonly ReferenceEntry[],
  { c: code, k: count }: CursorPosition,
): number {
  const later = new Set(usual.slice(indexAfter(usual, code)));
  const next = sorted.findIndex((entry) => {
    const own = openCount(entry);
    return own < Number(count) || (own === count && later.has(entry));
  });
  return next === -1 ? sorted.length : next;
}

function toEntry({ active, openAnnouncements, parent, ...entry }: ReferenceEntry): Entry {
  return {
    ...entry,
    ...(parent && { parent: codeWithName(parent.code, parent.label) }),
    ...(active === false && { active }),
    ...(openAnnouncements !== undefined && { open_announcements: openAnnouncements }),
  };
}

function renderEntry(entry: Entry): string {
  const { acronym, active, code, description, label, open_announcements: open, parent } = entry;
  const name = `- **${escapeMarkdownInline(code)}** ${escapeMarkdownInline(label)}`;
  return [
    acronym === undefined ? name : `${name} (${escapeMarkdownInline(acronym)})`,
    ...(active === false ? ['active: false'] : []),
    ...(parent === undefined ? [] : [`part of ${escapeMarkdownInline(parent)}`]),
    ...(open === undefined ? [] : [`open announcements: ${open}`]),
    ...(description === undefined ? [] : [escapeMarkdownInline(description)]),
  ].join(' · ');
}

function renderRelatedSeries({ code, matches, name, openings }: RelatedSeriesEntry): string {
  const head =
    name === undefined
      ? `- **${escapeMarkdownInline(code)}**`
      : `- **${escapeMarkdownInline(code)}** ${escapeMarkdownInline(name)}`;
  return `${head} · title matches: ${matches} · open announcements: ${openings}`;
}
