/**
 * @fileoverview Finds one announcement by whatever a caller has for it: a control number, an
 * announcement number, or a link. The record and the text come from two endpoints, either of
 * which can take half a minute, so both are asked at once, and the record counts for more: it is
 * returned without its text, never the other way round.
 * @module services/announcements/announcement-lookup
 */

import { McpError } from '@cyanheads/mcp-ts-core/errors';
import { logger, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { messageOf } from '../message-of.js';
import { Deadline } from '../usajobs/deadline.js';
import type { RawAnnouncementText } from '../usajobs/raw-schemas.js';
import { isOutOfTime, upstreamUnavailable } from '../usajobs/upstream-errors.js';
import {
  type AnnouncementSelector,
  getUsajobsClient,
  type RequestOptions,
} from '../usajobs/usajobs-client.js';
import { type Announcement, normalizeAnnouncement } from './announcement.js';

/** The numbers an ID can stand for, most likely first, or what is wrong with it. */
export type ParsedId =
  { ok: true; selectors: readonly AnnouncementSelector[] } | { ok: false; problem: string };

/** How reading the text went. `canRetry` is false when asking again would bring the same answer. */
export type TextOutcome =
  | { status: 'complete'; raw: RawAnnouncementText }
  | { status: 'none_published' }
  | { status: 'unavailable'; canRetry: boolean };

/** What a number led to. */
export type Lookup =
  | { found: 'nothing' }
  | { found: 'one'; announcement: Announcement; selector: AnnouncementSelector; text: TextOutcome }
  | {
      found: 'several';
      /** Every announcement under the number, those that could not be read included. */
      count: number;
      /** Newest first. */
      postings: readonly Announcement[];
      selector: AnnouncementSelector;
    };

const SCHEME = /^[a-z][a-z\d+.-]*:\/\//i;
/** Announcement numbers can hold dots and slashes too, so a link without a scheme has to name its site. */
const LINK = /^(?:[a-z][a-z\d+.-]*:\/\/|www\.|usajobs\.gov(?=[/:?#]|$))/i;
const SITE_HOSTS: ReadonlySet<string> = new Set(['usajobs.gov', 'www.usajobs.gov']);
const JOB_PATH = /\/(?:job|getjob\/viewdetails)\/(\d{9})(?!\d)/i;
const CONTROL_NUMBER = /^\d{9}$/;
/** Typographic dashes pasted from web pages, PDFs, or emails, normalized to ASCII hyphen-minus. */
const UNICODE_DASH = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
/** Unicode space separators normalized one-for-one to ASCII space, preserving runs of spaces. */
const UNICODE_SPACE = /\p{Zs}/gu;
/** Sentence punctuation pasted at the end of an ID; USAJOBS refuses `;`/`:` with 400 and ignores `,`. */
const TRAILING_SENTENCE_PUNCTUATION = /[,;:]+$/;
/** USAJOBS answers 400 to a number with any other character in it. */
const ANNOUNCEMENT_NUMBER = /^[\p{L}\p{N} _+()/.#&-]+$/u;

/** Reads what a caller gave as an ID. Nine digits can be either kind of number. */
export function parseAnnouncementId(input: string): ParsedId {
  const trimmed = input.trim();
  if (trimmed === '') return { ok: false, problem: 'The id is blank.' };

  if (LINK.test(trimmed)) {
    const url = URL.parse(SCHEME.test(trimmed) ? trimmed : `https://${trimmed}`);
    if (!url || !SITE_HOSTS.has(url.hostname)) {
      return { ok: false, problem: 'This link does not lead to www.usajobs.gov.' };
    }
    const controlNumber = JOB_PATH.exec(url.pathname)?.[1];
    return controlNumber === undefined
      ? { ok: false, problem: 'This link has no nine-digit job number in it.' }
      : { ok: true, selectors: [{ controlNumber }] };
  }

  const id = trimmed
    .replace(UNICODE_DASH, '-')
    .replace(UNICODE_SPACE, ' ')
    .replace(TRAILING_SENTENCE_PUNCTUATION, '')
    .trim();

  if (!ANNOUNCEMENT_NUMBER.test(id)) {
    return {
      ok: false,
      problem:
        'USAJOBS cannot look this up. It takes one announcement number of letters, digits, spaces, and _ + - ( ) / . # &.',
    };
  }
  const announcementNumber = { announcementNumber: id };
  if (CONTROL_NUMBER.test(id)) {
    return { ok: true, selectors: [{ controlNumber: id }, announcementNumber] };
  }

  const fallbackControl = extractControlNumber(id);
  if (fallbackControl !== undefined) {
    return { ok: true, selectors: [announcementNumber, { controlNumber: fallbackControl }] };
  }

  if (id.endsWith('.')) {
    const withoutDot = id.replace(/\.+$/, '').trim();
    if (withoutDot !== '') {
      return { ok: true, selectors: [announcementNumber, { announcementNumber: withoutDot }] };
    }
  }

  return { ok: true, selectors: [announcementNumber] };
}

/**
 * Extracts a nine-digit control number pasted with spaces, a leading `#`, or surrounding/closing
 * parentheses and periods. Never strips hyphens so hyphenated numeric announcement numbers cannot
 * collide with unrelated control numbers.
 */
function extractControlNumber(id: string): string | undefined {
  let rest = id.replace(/\.+$/, '').trim();
  if (rest.startsWith('(') && rest.endsWith(')')) {
    rest = rest.slice(1, -1).trim();
  } else if (rest.endsWith(')')) {
    rest = rest.slice(0, -1).trim();
  }
  rest = rest.replace(/\.+$/, '').trim();
  if (rest.startsWith('#')) rest = rest.slice(1).trim();
  if (!/^[\d ]+$/.test(rest)) return undefined;
  const digits = rest.replaceAll(' ', '');
  return CONTROL_NUMBER.test(digits) ? digits : undefined;
}

/**
 * Tries the numbers in turn until one leads somewhere.
 *
 * @throws {McpError} `upstream_unavailable` when a record could not be read, or not in time.
 */
export async function findAnnouncement(
  selectors: readonly AnnouncementSelector[],
  options: RequestOptions,
): Promise<Lookup> {
  for (const selector of selectors) {
    const lookup = await lookUp(selector, options);
    if (lookup.found !== 'nothing') return lookup;
  }
  return { found: 'nothing' };
}

/** Asks for the record and the text together, and drops the text once nothing needs it. */
async function lookUp(selector: AnnouncementSelector, options: RequestOptions): Promise<Lookup> {
  const { context, deadline } = options;
  const client = getUsajobsClient();
  const unneeded = new AbortController();
  using textDeadline = new Deadline(
    AbortSignal.any([deadline.signal, unneeded.signal]),
    deadline.remainingMs(),
  );
  // The record goes first in the queue.
  const record = client.fetchPage(selector, options);
  // A value either way, because the record may fail while nobody is waiting for the text.
  const reading = client.fetchText(selector, { context, deadline: textDeadline }).then(
    (rows) => ({ rows }),
    (error: unknown) => ({ error }),
  );

  try {
    const { rows, total = rows.length } = await record;
    const newestFirst = rows
      .map(normalizeAnnouncement)
      .sort((a, b) => compare(b.opens, a.opens) || compare(b.controlNumber, a.controlNumber));
    const postings = newestFirst.filter(
      ({ controlNumber }, index) =>
        newestFirst.findIndex((other) => other.controlNumber === controlNumber) === index,
    );
    const count = total - (rows.length - postings.length);
    const [announcement] = postings;
    if (!announcement) return { found: 'nothing' };
    // A control number names one announcement, however many copies of it come.
    if (count > 1 && 'announcementNumber' in selector) {
      return { found: 'several', count, postings, selector };
    }

    const result = await reading;
    if ('rows' in result) {
      // The text endpoint answers for everything under an announcement number.
      const raw = result.rows.find(
        (row) => row.usajobsControlNumber === announcement.controlNumber,
      );
      const text: TextOutcome = raw ? { status: 'complete', raw } : { status: 'none_published' };
      return { found: 'one', announcement, selector, text };
    }
    const { error } = result;
    // The caller cancelled. That ends the call, record or not.
    if (deadline.signal.aborted && !deadline.expired) throw error;
    logger.warning(
      'Returning a USAJOBS announcement without its text',
      withExtra(context, { cause: messageOf(error) }),
    );
    const canRetry = !(error instanceof McpError && error.data?.retryable === false);
    return { found: 'one', announcement, selector, text: { status: 'unavailable', canRetry } };
  } catch (error) {
    if (!isOutOfTime(error)) throw error;
    throw upstreamUnavailable('USAJOBS did not send this announcement in time.', {}, error);
  } finally {
    unneeded.abort();
  }
}

function compare(a: string, b: string): number {
  return a < b ? -1 : Number(a > b);
}
