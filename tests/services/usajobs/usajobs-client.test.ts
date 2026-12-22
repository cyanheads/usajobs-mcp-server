/**
 * @fileoverview Tests for what `UsajobsClient` asks USAJOBS and what it makes of each answer.
 * Its queue, retries, and time limits are in `usajobs-client-pacing.test.ts`.
 * @module tests/services/usajobs/usajobs-client.test
 */

import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Deadline } from '@/services/usajobs/deadline.js';
import {
  type AnnouncementQuery,
  type RequestOptions,
  UsajobsClient,
} from '@/services/usajobs/usajobs-client.js';
import { errorOf, resultOf } from '../../helpers/clock.js';
import {
  ANNOUNCEMENT_TEXT,
  type Answer,
  ARCHIVE,
  apologyPage,
  codeListPath,
  connectionLost,
  json,
  noMatches,
  text,
  useUpstream,
} from '../../helpers/upstream.js';
import {
  announcement,
  announcementText,
  code,
  codeListBody,
  pageBody,
  sparseAnnouncement,
} from '../../helpers/usajobs-records.js';

const REFUSED_HINT =
  'USAJOBS refused this request and would refuse it again. Look on https://www.usajobs.gov instead.';

const SERIES = { series: '1360' };
const SERIES_SENT = { PositionSeries: '1360' };

const upstream = useUpstream();
let client: UsajobsClient;
let deadline: Deadline;
let options: RequestOptions;

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse('2026-12-21T15:00:00Z') });
  client = new UsajobsClient('9.8.7');
  deadline = new Deadline(new AbortController().signal);
  options = { context: createMockContext(), deadline };
});

afterEach(() => {
  client.dispose();
  deadline[Symbol.dispose]();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** A record the schema has to turn down: every record has a title. */
const untitled = (usajobsControlNumber: number) => ({
  ...sparseAnnouncement({ usajobsControlNumber }),
  positionTitle: null,
});

const goodRecords = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    sparseAnnouncement({ usajobsControlNumber: 900000001 + i }),
  );

const badRecords = (count: number) => Array.from({ length: count }, (_, i) => untitled(1 + i));

const controlNumbers = (rows: { usajobsControlNumber: string }[]) =>
  rows.map((row) => row.usajobsControlNumber);

/** An answer that arrived whole and can't be used, so nothing was retried. */
function expectUnreadable(error: unknown) {
  expect(error).toMatchObject({
    code: JsonRpcErrorCode.ServiceUnavailable,
    data: {
      reason: 'upstream_unavailable',
      retryable: false,
      recovery: { hint: expect.stringContaining('has changed the form of its answers') },
    },
  });
  expect(upstream.requests).toHaveLength(1);
}

describe('requests', () => {
  it('sends every query field under its USAJOBS name', async () => {
    upstream.answer(
      ARCHIVE,
      {
        AnnouncementNumbers: 'QX-27-0001-TT',
        EndPositionOpenDate: '2026-11-30',
        HiringAgencyCodes: 'QXTB',
        HiringDepartmentCodes: 'QX',
        PositionSeries: '1360',
        StartPositionCloseDate: '2026-12-21',
        StartPositionOpenDate: '2026-11-01',
        USAJOBSControlNumbers: '900000001',
      },
      noMatches,
    );
    const query: Required<AnnouncementQuery> = {
      agencyCode: 'QXTB',
      announcementNumber: 'QX-27-0001-TT',
      closesFrom: '2026-12-21',
      controlNumber: '900000001',
      departmentCode: 'QX',
      openedFrom: '2026-11-01',
      openedTo: '2026-11-30',
      series: '1360',
    };

    await resultOf(client.fetchPage(query, options));

    expect(upstream.requests).toHaveLength(1);
  });

  it('writes a space as %20 and escapes what would end the value', async () => {
    const announcementNumber = 'QX 27/01 & #2+B';
    upstream.answer(ARCHIVE, { AnnouncementNumbers: announcementNumber }, noMatches);

    await resultOf(client.fetchPage({ announcementNumber }, options));

    expect(upstream.requests[0]?.request.url).toBe(
      'https://data.usajobs.gov/api/HistoricJoa?AnnouncementNumbers=QX%2027%2F01%20%26%20%232%2BB',
    );
  });

  it('names the server and asks for compressed JSON', async () => {
    upstream.answer(ARCHIVE, SERIES_SENT, noMatches);

    await resultOf(client.fetchPage(SERIES, options));

    const headers = upstream.requests[0]?.request.headers;
    expect(headers?.get('user-agent')).toBe('usajobs-mcp-server/9.8.7');
    expect(headers?.get('accept')).toBe('application/json');
    expect(headers?.get('accept-encoding')).toBe('gzip');
  });
});

describe('fetchPage', () => {
  it('reads a first page with its total and the page after it', async () => {
    upstream.answer(
      ARCHIVE,
      SERIES_SENT,
      json(
        pageBody(
          [
            announcement({ usajobsControlNumber: 900000001, positionTitle: 'Tide Table Clerk' }),
            announcement({ usajobsControlNumber: 900000002, positionTitle: 'Buoy Painter' }),
          ],
          { next: '/api/historicjoa?continuationtoken=abc%2B123%3D%3D', totalCount: 740 },
        ),
      ),
    );

    const page = await resultOf(client.fetchPage(SERIES, options));

    expect(page.rows.map((row) => [row.usajobsControlNumber, row.positionTitle])).toEqual([
      ['900000001', 'Tide Table Clerk'],
      ['900000002', 'Buoy Painter'],
    ]);
    expect(page.total).toBe(740);
    expect(page.skipped).toBe(0);
    expect(page.next?.href).toBe(
      'https://data.usajobs.gov/api/historicjoa?continuationtoken=abc%2B123%3D%3D',
    );
  });

  it('takes a page without paging as the last, and its row count as the total', async () => {
    upstream.answer(ARCHIVE, SERIES_SENT, json(pageBody(goodRecords(3))));

    const page = await resultOf(client.fetchPage(SERIES, options));

    expect(controlNumbers(page.rows)).toEqual(['900000001', '900000002', '900000003']);
    expect(page.total).toBe(3);
    expect(page).not.toHaveProperty('next');
  });

  it.each([
    ['null', null],
    ['blank', ''],
    ['missing', undefined],
  ])('takes a %s next as the last page', async (_, next) => {
    const paging = { metadata: { totalCount: 1 }, next };
    upstream.answer(ARCHIVE, SERIES_SENT, json({ paging, data: goodRecords(1) }));

    const page = await resultOf(client.fetchPage(SERIES, options));

    expect(page).toEqual({ rows: [expect.anything()], skipped: 0, total: 1 });
  });

  it('follows next with its token unchanged, and leaves out the count that shrinks', async () => {
    const next = '/api/historicjoa?continuationtoken=abc%2B123%3D%3D';
    upstream.answer(ARCHIVE, SERIES_SENT, json(pageBody(goodRecords(2), { next, totalCount: 5 })));
    upstream.answer(
      '/api/historicjoa',
      { continuationtoken: 'abc+123==' },
      json(
        pageBody([sparseAnnouncement({ usajobsControlNumber: 900000003 })], {
          next: '/api/historicjoa?continuationtoken=third',
          totalCount: 3,
        }),
      ),
    );
    const first = await resultOf(client.fetchPage(SERIES, options));

    const second = await resultOf(client.fetchPage(first.next as URL, options));

    expect(upstream.requests[1]?.request.url).toBe(`https://data.usajobs.gov${next}`);
    expect(controlNumbers(second.rows)).toEqual(['900000003']);
    expect(second).not.toHaveProperty('total');
    expect(second.next?.search).toBe('?continuationtoken=third');
  });

  it('reads a 204 as no matches', async () => {
    upstream.answer(ARCHIVE, SERIES_SENT, noMatches);

    expect(await resultOf(client.fetchPage(SERIES, options))).toEqual({
      rows: [],
      skipped: 0,
      total: 0,
    });
  });

  it('gives no total for a 204 on a later page', async () => {
    upstream.answer('/api/historicjoa', { continuationtoken: 'last' }, noMatches);
    const next = new URL('https://data.usajobs.gov/api/historicjoa?continuationtoken=last');

    expect(await resultOf(client.fetchPage(next, options))).toEqual({ rows: [], skipped: 0 });
  });

  it('reads an empty data array as no matches', async () => {
    upstream.answer(ARCHIVE, SERIES_SENT, json(pageBody([])));

    expect(await resultOf(client.fetchPage(SERIES, options))).toEqual({
      rows: [],
      skipped: 0,
      total: 0,
    });
  });

  describe('records that cannot be read', () => {
    it('skips the one bad record in a page of six, and says so', async () => {
      const warning = vi.spyOn(logger, 'warning');
      const [first, second, third, fourth, fifth] = goodRecords(5);
      upstream.answer(
        ARCHIVE,
        SERIES_SENT,
        json(pageBody([first, second, untitled(7), third, fourth, fifth])),
      );

      const page = await resultOf(client.fetchPage(SERIES, options));

      expect(controlNumbers(page.rows)).toEqual([
        '900000001',
        '900000002',
        '900000003',
        '900000004',
        '900000005',
      ]);
      expect(page.skipped).toBe(1);
      expect(page.total).toBe(6);
      expect(warning).toHaveBeenCalledExactlyOnceWith(
        expect.any(String),
        expect.objectContaining({ extra: expect.objectContaining({ received: 6, skipped: 1 }) }),
      );
    });

    it.each([
      { bad: 4, good: 1, why: 'four are too few to judge by' },
      { bad: 5, good: 495, why: 'five of 500 is 1%, not over it' },
    ])('keeps a page with $bad bad and $good good: $why', async ({ bad, good }) => {
      upstream.answer(
        ARCHIVE,
        SERIES_SENT,
        json(pageBody([...badRecords(bad), ...goodRecords(good)])),
      );

      const page = await resultOf(client.fetchPage(SERIES, options));

      expect(page.rows).toHaveLength(good);
      expect(page.skipped).toBe(bad);
    });

    it.each([
      { bad: 1, good: 0, why: 'none is left' },
      { bad: 6, good: 0, why: 'none is left' },
      { bad: 5, good: 1, why: 'five, and most of the page' },
      { bad: 5, good: 494, why: 'five of 499 is over 1%' },
      { bad: 6, good: 494, why: 'six of 500 is over 1%' },
    ])('fails a page with $bad bad and $good good: $why', async ({ bad, good }) => {
      upstream.answer(
        ARCHIVE,
        SERIES_SENT,
        json(pageBody([...goodRecords(good), ...badRecords(bad)])),
      );

      const error = await errorOf(client.fetchPage(SERIES, options));

      expectUnreadable(error);
      expect((error as McpError).message).toContain(`${bad} of ${bad + good} records`);
    });
  });

  describe('next', () => {
    it.each([
      '/api/historicjoa?continuationtoken=t',
      '/api/HistoricJoa?continuationtoken=t',
      '/API/HISTORICJOA?continuationtoken=t',
      'https://data.usajobs.gov/api/historicjoa?continuationtoken=t',
      'https://data.usajobs.gov:443/api/historicjoa?continuationtoken=t',
    ])('accepts %s', async (next) => {
      upstream.answer(
        ARCHIVE,
        SERIES_SENT,
        json(pageBody(goodRecords(1), { next, totalCount: 2 })),
      );

      const page = await resultOf(client.fetchPage(SERIES, options));

      expect(page.next?.origin).toBe('https://data.usajobs.gov');
      expect(page.next?.search).toBe('?continuationtoken=t');
    });

    it.each([
      ['another host', 'https://jobs.example.com/api/historicjoa?continuationtoken=t'],
      ['another host without a scheme', '//jobs.example.com/api/historicjoa'],
      ['a host that starts the same', 'https://data.usajobs.gov.example.com/api/historicjoa'],
      ['a host behind a user name', 'https://data.usajobs.gov@example.com/api/historicjoa'],
      ['a backslash for a slash', '/\\example.com/api/historicjoa'],
      ['plain HTTP', 'http://data.usajobs.gov/api/historicjoa?continuationtoken=t'],
      ['another port', 'https://data.usajobs.gov:8443/api/historicjoa'],
      ['another endpoint', '/api/historicjoa/announcementtext?continuationtoken=t'],
      ['a path that climbs out', '/api/historicjoa/../Search?Keyword=tide'],
      ['a relative path', 'historicjoa?continuationtoken=t'],
      ['no URL at all', 'https://'],
    ])('refuses %s', async (_, next) => {
      upstream.answer(
        ARCHIVE,
        SERIES_SENT,
        json(pageBody(goodRecords(1), { next, totalCount: 2 })),
      );

      const error = await errorOf(client.fetchPage(SERIES, options));

      expectUnreadable(error);
      expect((error as McpError).message).toBe(
        'USAJOBS named a next page outside its announcement archive.',
      );
    });
  });
});

describe('fetchText', () => {
  const ONE = { controlNumber: '900000001' };
  const ONE_SENT = { USAJOBSControlNumbers: '900000001' };

  it('reads the text behind a control number as it was sent', async () => {
    upstream.answer(ANNOUNCEMENT_TEXT, ONE_SENT, json(pageBody([announcementText()])));

    expect(await resultOf(client.fetchText(ONE, options))).toEqual([
      {
        usajobsControlNumber: '900000001',
        summary: 'Keep the tide tables of an invented harbor.',
        duties: '<ul><li>Copy the tables</li><li>Check the moon&#39;s phase</li></ul>',
        requirementsQualifications: '<p>One year of reading tables at the <b>GS-07</b> level.</p>',
        howToApply: '<p>Apply through the invented form.</p>',
        benefitsURL: 'https://www.example.gov/benefits',
        hiringPathExplanation: 'Anyone who can read a tide table',
        otherInformation: null,
        requirementsEducation: null,
      },
    ]);
  });

  it('reads every announcement that shares an announcement number', async () => {
    upstream.answer(
      ANNOUNCEMENT_TEXT,
      { AnnouncementNumbers: 'QX-27-0001-TT' },
      json(
        pageBody([
          announcementText({ usajobsControlNumber: 900000001 }),
          announcementText({ usajobsControlNumber: '900000002' }),
        ]),
      ),
    );

    const texts = await resultOf(
      client.fetchText({ announcementNumber: 'QX-27-0001-TT' }, options),
    );

    expect(controlNumbers(texts)).toEqual(['900000001', '900000002']);
  });

  it('gives nothing for a 204', async () => {
    upstream.answer(ANNOUNCEMENT_TEXT, ONE_SENT, noMatches);

    expect(await resultOf(client.fetchText(ONE, options))).toEqual([]);
  });

  it('leaves out a text that cannot be read', async () => {
    const broken = { ...announcementText(), usajobsControlNumber: null };
    upstream.answer(
      ANNOUNCEMENT_TEXT,
      ONE_SENT,
      json(pageBody([broken, announcementText({ usajobsControlNumber: 900000002 })])),
    );

    expect(controlNumbers(await resultOf(client.fetchText(ONE, options)))).toEqual(['900000002']);
  });

  it('fails when no text can be read, so it does not pass for a missing one', async () => {
    const broken = { ...announcementText(), duties: ['Copy the tables'] };
    upstream.answer(ANNOUNCEMENT_TEXT, ONE_SENT, json(pageBody([broken])));

    expectUnreadable(await errorOf(client.fetchText(ONE, options)));
  });

  it('fails on another envelope', async () => {
    upstream.answer(ANNOUNCEMENT_TEXT, ONE_SENT, json([announcementText()]));

    expectUnreadable(await errorOf(client.fetchText(ONE, options)));
  });

  it('fails when USAJOBS refuses the request', async () => {
    upstream.answer(ANNOUNCEMENT_TEXT, ONE_SENT, text('Bad request', { status: 400 }));

    expect(await errorOf(client.fetchText(ONE, options))).toMatchObject({
      data: { reason: 'upstream_unavailable', retryable: false, status: 400 },
    });
  });
});

describe('fetchCodeList', () => {
  it.each(['agencysubelements', 'occupationalseries', 'payplans'] as const)(
    'reads %s from its own path',
    async (name) => {
      upstream.answer(codeListPath(name), {}, json(codeListBody([code({ Code: 'ZZ' })])));

      expect(await resultOf(client.fetchCodeList(name, options))).toEqual([
        { Code: 'ZZ', Value: 'Bureau of Imaginary Tides', IsDisabled: 'No' },
      ]);
    },
  );

  it('keeps the order, the disabled entries, and the blank parents', async () => {
    upstream.answer(
      codeListPath('agencysubelements'),
      {},
      json(
        codeListBody([
          code({ Code: 'QXTB', ParentCode: 'QX', Acronym: 'BIT' }),
          code({ Code: 'QX', Value: 'Department of Invented Affairs', ParentCode: '' }),
          code({ Code: 'QXOL', Value: 'Office of Lost Buoys', IsDisabled: 'Yes', Acronym: null }),
        ]),
      ),
    );

    const codes = await resultOf(client.fetchCodeList('agencysubelements', options));

    expect(codes).toEqual([
      {
        Code: 'QXTB',
        Value: 'Bureau of Imaginary Tides',
        IsDisabled: 'No',
        ParentCode: 'QX',
        Acronym: 'BIT',
      },
      {
        Code: 'QX',
        Value: 'Department of Invented Affairs',
        IsDisabled: 'No',
        ParentCode: '',
      },
      { Code: 'QXOL', Value: 'Office of Lost Buoys', IsDisabled: 'Yes', Acronym: null },
    ]);
  });

  it('skips one entry that cannot be read', async () => {
    const entries = [code({ Code: 'AA' }), { Code: 'BB' }, code({ Code: 'CC' })];
    upstream.answer(codeListPath('payplans'), {}, json(codeListBody(entries)));

    const codes = await resultOf(client.fetchCodeList('payplans', options));

    expect(codes.map((entry) => entry.Code)).toEqual(['AA', 'CC']);
  });

  it.each<[string, Answer]>([
    ['an empty list', json(codeListBody([]))],
    ['no list', json({ CodeList: [] })],
    ['two lists', json({ CodeList: [{ ValidValue: [code()] }, { ValidValue: [code()] }] })],
    ['only entries that cannot be read', json(codeListBody([{ Code: 'AA' }]))],
    ['a 204', noMatches],
  ])('fails on %s', async (_, answer) => {
    upstream.answer(codeListPath('payplans'), {}, answer);

    expectUnreadable(await errorOf(client.fetchCodeList('payplans', options)));
  });
});

describe('answers that end a request at once', () => {
  it.each([400, 401, 403, 404])('takes a %i as a refusal, with its own hint', async (status) => {
    upstream.answer(ARCHIVE, SERIES_SENT, text('Unknown parameter: PageSize', { status }));

    const error = await errorOf(client.fetchPage(SERIES, options));

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: `USAJOBS answered with HTTP ${status}.`,
    });
    expect((error as McpError).data).toEqual({
      reason: 'upstream_unavailable',
      retryable: false,
      status,
      recovery: { hint: REFUSED_HINT },
    });
    expect(upstream.requests).toHaveLength(1);
  });

  it.each([301, 302, 303, 307, 308])(
    'does not follow a %i, which could pass off another site as USAJOBS',
    async (status) => {
      const location = 'https://jobs.example.com/data.json';
      upstream.answer(ARCHIVE, SERIES_SENT, text('', { status, headers: { location } }));

      const error = await errorOf(client.fetchPage(SERIES, options));

      expect((error as McpError).data).toEqual({
        reason: 'upstream_unavailable',
        retryable: false,
        status,
        recovery: { hint: REFUSED_HINT },
      });
      expect(upstream.requests).toHaveLength(1);
    },
  );

  it.each<[string, unknown]>([
    ['null', null],
    ['a string', 'maintenance'],
    ['a bare array', [sparseAnnouncement()]],
    ['no data', { paging: null }],
    ['data that is not a list', { data: { items: [] } }],
    ['a renamed list', { Data: [sparseAnnouncement()] }],
    ['paging without its count', { data: [sparseAnnouncement()], paging: { next: '/x' } }],
    ['a count in words', { data: [], paging: { metadata: { totalCount: 'many' }, next: null } }],
    ['a next that is not text', { data: [], paging: { metadata: { totalCount: 1 }, next: 2 } }],
  ])('takes %s as a changed format', async (_, body) => {
    upstream.answer(ARCHIVE, SERIES_SENT, json(body));

    const error = await errorOf(client.fetchPage(SERIES, options));

    expectUnreadable(error);
    expect((error as McpError).message).toBe('USAJOBS answered in an unfamiliar form.');
  });
});

describe('answers worth another try', () => {
  const whole = JSON.stringify(pageBody(goodRecords(2)));

  const transient: [string, Answer, { message: string; status?: number }][] = [
    ['a 408', text('', { status: 408 }), { message: 'HTTP 408', status: 408 }],
    ['a 429', text('', { status: 429 }), { message: 'HTTP 429', status: 429 }],
    ['a 500', text('oops', { status: 500 }), { message: 'HTTP 500', status: 500 }],
    ['a 501', text('', { status: 501 }), { message: 'HTTP 501', status: 501 }],
    ['a 502', apologyPage(502), { message: 'HTTP 502', status: 502 }],
    ['a 503', apologyPage(503), { message: 'HTTP 503', status: 503 }],
    ['a 504', apologyPage(504), { message: 'HTTP 504', status: 504 }],
    ['a web page with a 200', apologyPage(200), { message: 'a web page instead of data' }],
    ['a body cut short', text(whole.slice(0, -20)), { message: 'breaks off partway' }],
    ['a 200 with no body', text(''), { message: 'breaks off partway' }],
    ['a lost connection', connectionLost, { message: 'connection to USAJOBS failed' }],
  ];

  it.each(transient)('asks again after %s', async (_, answer) => {
    upstream.answer(ARCHIVE, SERIES_SENT, answer, json(pageBody(goodRecords(2))));

    const page = await resultOf(client.fetchPage(SERIES, options));

    expect(controlNumbers(page.rows)).toEqual(['900000001', '900000002']);
    expect(upstream.requests).toHaveLength(2);
  });

  it.each(transient)('reports %s once three tries are spent', async (_, answer, expected) => {
    upstream.answer(ARCHIVE, SERIES_SENT, answer, answer, answer);

    const error = await errorOf(client.fetchPage(SERIES, options));

    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: expect.stringContaining(expected.message),
    });
    expect((error as McpError).data).toEqual({
      reason: 'upstream_unavailable',
      ...(expected.status !== undefined && { status: expected.status }),
    });
    expect(upstream.requests).toHaveLength(3);
  });

  it('keeps the refusal when a retry meets one', async () => {
    upstream.answer(ARCHIVE, SERIES_SENT, apologyPage(503), text('No', { status: 403 }));

    expect(await errorOf(client.fetchPage(SERIES, options))).toMatchObject({
      data: { retryable: false, status: 403 },
    });
    expect(upstream.requests).toHaveLength(2);
  });
});
