/**
 * @fileoverview A small USAJOBS archive behind the fetch fake. It holds one set of records and
 * answers any query of them the way the real one does: filtered, in control-number order, 500
 * rows to a page, each page naming the next by a token. A test sets what it holds, how long it
 * takes, and what it answers instead.
 * @module tests/helpers/archive
 */

import { beforeEach, expect } from 'vitest';
import { type Answer, ARCHIVE, delayed, json, noMatches, text, type Upstream } from './upstream.js';
import { type AnnouncementRecord, pageBody } from './usajobs-records.js';

const PAGE_ROWS = 500;

/** One request for a page. */
export interface PageRequest {
  /** `Date.now()` when it was sent. */
  readonly at: number;
  /** Which page of its query, from 1. */
  readonly page: number;
  /** The parameters of its query, which a request for a later page doesn't repeat. */
  readonly query: Readonly<Record<string, string>>;
}

/**
 * Whether a request is for the listing of every open announcement, and not for one scope. Without
 * a day to close from it is a count of the past.
 */
export const isListing = ({ query }: PageRequest) =>
  'StartPositionCloseDate' in query &&
  !['HiringAgencyCodes', 'HiringDepartmentCodes', 'PositionSeries'].some((name) => name in query);

/** USAJOBS answers the code of a group of series as if there were no such jobs, so no request may have one. */
export function expectNoGroupAsked(requests: readonly PageRequest[]): void {
  const series = requests.map(({ query }) => query.PositionSeries ?? '');
  expect(series.filter((one) => one.endsWith('00'))).toEqual([]);
}

export interface Archive {
  /** The requests cancelled before they had an answer. */
  readonly cancelled: readonly PageRequest[];
  /** Makes every token handed out so far one that USAJOBS refuses with a 400. */
  forgetTokens(): void;
  /** The requests that have no answer yet. */
  readonly inFlight: readonly PageRequest[];
  /** An answer to give instead of the page. It takes as long as the page would. */
  instead: (request: PageRequest) => Answer | undefined;
  /** How many milliseconds an answer takes. One, unless a test says otherwise. Never none: the fake clock can count that as one. */
  latency: (request: PageRequest) => number;
  /** What it holds, in any order. A page shows this as it was when the page was asked for. Replace the array to change it. */
  records: readonly AnnouncementRecord[];
  /** Every request, in the order sent. */
  readonly requests: readonly PageRequest[];
  /** Sends only the first and last row of a page, for tests about pages and not rows. Counts and tokens stay those of whole pages. */
  thin: boolean;
}

type Test = (record: AnnouncementRecord, value: string) => boolean;

/** What each parameter of a query asks of a record. */
const FILTERS = new Map<string, Test>([
  ['AnnouncementNumbers', (record, value) => record.announcementNumber === value],
  ['EndPositionOpenDate', (record, value) => record.positionOpenDate <= value],
  ['HiringAgencyCodes', (record, value) => record.hiringAgencyCode === value],
  ['HiringDepartmentCodes', (record, value) => record.hiringDepartmentCode === value],
  [
    'PositionSeries',
    (record, value) => (record.jobcategories ?? []).some(({ series }) => series === value),
  ],
  ['StartPositionCloseDate', (record, value) => record.positionCloseDate >= value],
  ['StartPositionOpenDate', (record, value) => record.positionOpenDate >= value],
  ['USAJOBSControlNumbers', (record, value) => String(record.usajobsControlNumber) === value],
]);

const numberOf = ({ usajobsControlNumber }: AnnouncementRecord) => Number(usajobsControlNumber);

const TOKEN = 'continuationtoken';

const badToken = text('The continuation token is not valid.', { status: 400 });

interface Place {
  /** The control number of the last row sent. */
  after: number;
  page: number;
  query: Record<string, string>;
}

/** Answers for the archive around every test of the calling file or `describe` block. */
export function useArchive(upstream: Upstream): Archive {
  const places = new Map<string, Place>();
  const refused = new Set<string>();
  const cancelled: PageRequest[] = [];
  const inFlight = new Set<PageRequest>();
  const requests: PageRequest[] = [];
  let tokens = 0;

  const archive: Archive = {
    cancelled,
    forgetTokens: () => {
      for (const token of places.keys()) refused.add(token);
    },
    get inFlight() {
      return [...inFlight];
    },
    instead: () => undefined,
    latency: () => 1,
    records: [],
    requests,
    thin: false,
  };

  /** The rows of a page that are sent. */
  const sent = (rows: AnnouncementRecord[]) =>
    archive.thin ? rows.filter((_, index) => index === 0 || index === rows.length - 1) : rows;

  /** What matches each query, in control-number order, kept for as long as the records stay the same. */
  let matching = { records: archive.records, byQuery: new Map<string, AnnouncementRecord[]>() };

  const matchesOf = (query: Record<string, string>): AnnouncementRecord[] => {
    const { records } = archive;
    if (matching.records !== records) matching = { records, byQuery: new Map() };
    const key = JSON.stringify(query);
    const known = matching.byQuery.get(key);
    if (known) return known;
    const filters = Object.entries(query);
    const found = records
      .filter((record) => filters.every(([name, value]) => FILTERS.get(name)?.(record, value)))
      .sort((a, b) => numberOf(a) - numberOf(b));
    matching.byQuery.set(key, found);
    return found;
  };

  const pageAt = ({ after, page, query }: Place): Answer => {
    const rest = matchesOf(query).filter((record) => numberOf(record) > after);
    if (rest.length === 0) return noMatches;
    if (rest.length <= PAGE_ROWS) return json(pageBody(sent(rest)));

    const rows = rest.slice(0, PAGE_ROWS);
    const token = `invented-${++tokens}`;
    places.set(token, { after: Math.max(...rows.map(numberOf)), page: page + 1, query });
    const next = `${ARCHIVE}?${TOKEN}=${token}`;
    return json(pageBody(sent(rows), { next, totalCount: rest.length }));
  };

  const respond: Answer = (request) => {
    const parameters = new URL(request.url).searchParams;
    const token = parameters.get(TOKEN);
    const place = token
      ? places.get(token)
      : { after: 0, page: 1, query: Object.fromEntries(parameters) };
    if (!place) return badToken(request);

    const asked: PageRequest = { at: Date.now(), page: place.page, query: place.query };
    requests.push(asked);
    inFlight.add(asked);
    request.signal.addEventListener('abort', () => {
      if (inFlight.delete(asked)) cancelled.push(asked);
    });
    const usual = token && refused.has(token) ? badToken : pageAt(place);
    const answer = archive.instead(asked) ?? usual;
    return delayed(archive.latency(asked), (sent) => {
      inFlight.delete(asked);
      return answer(sent);
    })(request);
  };

  beforeEach(() => {
    places.clear();
    refused.clear();
    cancelled.length = 0;
    inFlight.clear();
    requests.length = 0;
    archive.instead = () => undefined;
    archive.latency = () => 1;
    archive.records = [];
    archive.thin = false;
    // Anything it doesn't know is left unanswered, which fails the test.
    upstream.serve(
      ARCHIVE,
      (parameters) =>
        parameters.has(TOKEN)
          ? parameters.size === 1
          : parameters.size > 0 && [...parameters.keys()].every((name) => FILTERS.has(name)),
      respond,
    );
  });

  return archive;
}
