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
import { getCodeLists } from '../../../services/reference/code-lists.js';
import { GS_GRADES_URL } from '../../../services/reference/gs-grades.js';
import {
  findReferences,
  REFERENCE_TOPICS,
  type ReferenceEntry,
} from '../../../services/reference/reference-topics.js';
import { Deadline } from '../../../services/usajobs/deadline.js';
import { codeWithName, SOURCE, sourceField } from '../shared/attribution.js';
import {
  cursorField,
  decodeCursor,
  encodeCursor,
  hashQuery,
  nextCursorField,
  renderNextCursor,
} from '../shared/cursor.js';
import { blankAsUnset, type ChoiceAliases, choice } from '../shared/input-edges.js';
import { pageLimit } from '../shared/page-limit.js';

const NAME = 'usajobs_list_reference';
const MAX_ENTRIES = 1000;
/** Longer than any agency or series name with its code in front. */
const MAX_FILTER_LENGTH = 200;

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
      .describe('False for a retired code, which old announcements can have. Otherwise left out.'),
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

/** Builds the tool. Only the way it treats an oversized `limit` depends on the gates. */
export function buildListReferenceTool({ clampLimits }: Pick<ToolGates, 'clampLimits'>) {
  const pageSize = pageLimit({ cap: MAX_ENTRIES, clamp: clampLimits, rows: 'entries' });

  return tool(NAME, {
    description:
      'Look up the codes and terms USAJOBS uses: hiring paths and who can apply under each, agencies, occupational series, pay plans, General Schedule grades, and announcement statuses. Use it to find the code for a name, to learn what a code means, or, with topic coverage, to see how current and complete the data here is.',
    annotations: { readOnlyHint: true, openWorldHint: true },
    sourceUrl:
      'https://github.com/cyanheads/usajobs-mcp-server/blob/main/src/mcp-server/tools/definitions/list-reference.tool.ts',

    input: z.object({
      topic: choice(REFERENCE_TOPICS, TOPIC_ALIASES).describe(
        'hiring_paths: the groups an announcement can accept. agencies: departments and the agencies in them. series: four-digit occupation codes. pay_plans: two-letter pay systems, such as GS. grades: the education or experience GS grades usually ask for. statuses: how far along an announcement is. coverage: how recent the listing of open announcements is, how far back history goes, and what a keyword search looks at.',
      ),
      filter: blankAsUnset(z.string().max(MAX_FILTER_LENGTH)).describe(
        'A code, an acronym, or words from the name; the start of a word is enough. For grades, one grade such as GS-9. Leave it out to list every entry in use.',
      ),
      limit: pageSize.field,
      cursor: cursorField,
    }),

    output: z.object({
      entries: z
        .array(entrySchema)
        .describe('The matching entries, in an order that stays the same from page to page.'),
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
        .describe('When the announcements counted in open_announcements were read from USAJOBS.'),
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
        when: 'The cursor cannot be read, or came from another topic or filter.',
        recovery:
          'Repeat the call without cursor, or pass next_cursor unchanged with the same topic and filter.',
        retryable: false,
      },
    ],

    async handler({ cursor, filter, limit, topic }, ctx) {
      const query = hashQuery(NAME, { topic, filter: filter && toWords(filter).join(' ') });
      const after = cursor === undefined ? undefined : decodeCursor(cursor, query);
      if (after?.ok === false) throw ctx.fail('invalid_cursor', after.problem);

      using deadline = new Deadline(ctx.signal);
      const sources = { codeLists: getCodeLists(), snapshot: getOpeningsSnapshot() };
      const matches = await findReferences(topic, filter, sources, deadline);
      const total = matches.entries.length;
      ctx.enrich.total(total);
      ctx.enrich({
        source: SOURCE,
        retrieved_at: matches.retrievedAt,
        ...(matches.countsAsOf !== undefined && { counts_as_of: matches.countsAsOf }),
      });

      const page = pageSize.apply(limit);
      const start = after ? indexAfter(matches.entries, after.position.c) : 0;
      const entries = matches.entries.slice(start, start + page.limit).map(toEntry);

      const notices = page.notice === undefined ? [] : [page.notice];
      if (total === 0) {
        notices.push(
          `No ${topic} entry matches. Try the start of one word of the name, or omit filter to list them all.`,
        );
      } else if (entries.length === 0) {
        notices.push('This cursor is past the last entry.');
      } else if (topic === 'grades') {
        notices.push(
          `This is OPM's general guidance (${GS_GRADES_URL}). Each announcement sets its own requirements.`,
        );
      }
      if (notices.length > 0) ctx.enrich.notice(notices.join(' '));

      const last = entries.at(-1);
      return {
        entries,
        ...(last &&
          start + entries.length < total && {
            next_cursor: encodeCursor(query, { k: null, c: last.code }),
          }),
      };
    },

    format({ entries, next_cursor }) {
      const lines = entries.length > 0 ? entries.map(renderEntry) : ['No entries.'];
      if (next_cursor !== undefined) lines.push('', renderNextCursor(next_cursor));
      return [{ type: 'text', text: lines.join('\n') }];
    },
  });
}

/** The tool as it is by default. `lint:mcp` checks exported definitions, not what builds them. */
export const listReferenceTool = buildListReferenceTool({ clampLimits: true });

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
