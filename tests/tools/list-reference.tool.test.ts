/**
 * @fileoverview Tests for `usajobs_list_reference`: both surfaces of every topic, what a filter
 * finds, the counts of open announcements, what the server says it holds, pages, and every way a
 * call can fail.
 * @module tests/tools/list-reference.tool.test
 */

import { z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildListReferenceTool,
  listReferenceTool,
} from '@/mcp-server/tools/definitions/list-reference.tool.js';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { STATUSES } from '@/services/announcements/filters.js';
import {
  disposeOpeningsSnapshot,
  getOpeningsSnapshot,
  initOpeningsSnapshot,
} from '@/services/openings/openings-snapshot.js';
import { ANNOUNCEMENT_STATUSES, STATUS_ALIASES } from '@/services/reference/statuses.js';
import { inSeries, openTo } from '../helpers/announcements.js';
import { track } from '../helpers/clock.js';
import { HOUR, NOON, SECOND } from '../helpers/openings.js';
import { AGENCIES, PAY_PLANS, SERIES, useServices } from '../helpers/services.js';
import { dataOf, errorIn, leavesOf, plainText } from '../helpers/tool-result.js';
import { apologyPage, json, silence, text } from '../helpers/upstream.js';
import {
  type AnnouncementRecord,
  type CodeRecord,
  code,
  codeListBody,
  sparseAnnouncement,
} from '../helpers/usajobs-records.js';

const services = useServices();
const { advance, archive, codeLists, hold, settle } = services;

const strictTool = buildListReferenceTool({ clampLimits: false });

type Data = z.infer<typeof listReferenceTool.output> & {
  counts_as_of?: string;
  notice?: string;
  retrieved_at: string;
  source: string;
  totalCount: number;
};

/** The arguments as a client sends them, whatever their form. */
type Arguments = Record<string, unknown>;

async function call(input: Arguments, tool = listReferenceTool) {
  const result = await settle(runToolContract(tool, input as z.input<typeof tool.input>));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
const list = async (input: Arguments, tool = listReferenceTool) =>
  dataOf<Data>(await call(input, tool));
const failed = async (input: Arguments, tool = listReferenceTool) =>
  errorIn(await call(input, tool));
const codesOf = ({ entries }: Data) => entries.map(({ code: one }) => one);

const SOURCE =
  'USAJOBS (https://www.usajobs.gov), US Office of Personnel Management. Unofficial service, not endorsed by OPM.';
const GRADES_NOTICE =
  "This is OPM's general guidance (https://usajobshelp.opm.gov/hc/en-us/articles/52684199594899). Each announcement sets its own requirements.";

const TOPICS = [
  'hiring_paths',
  'agencies',
  'series',
  'pay_plans',
  'grades',
  'statuses',
  'coverage',
] as const;
const CODE_LIST_TOPICS = ['agencies', 'series', 'pay_plans'] as const;

/** Codes that newer ones have replaced, beside those of `useServices()`. */
const retired = (entry: Partial<CodeRecord>) => code({ ...entry, IsDisabled: 'Yes' });
const ENTRIES = {
  agencysubelements: [
    ...AGENCIES,
    retired({ Code: 'KSOL', Value: 'Kite Safety Commission', Acronym: 'KSB', ParentCode: 'OT' }),
    retired({ Code: 'QXOL', Value: 'Bureau of Whale Oil', Acronym: 'BWO', ParentCode: 'QX' }),
  ],
  occupationalseries: [
    ...SERIES,
    code({ Code: '0343', Value: 'Management And Program Analysis' }),
    code({ Code: '0605', Value: 'Nurse Anesthetist' }),
    code({ Code: '0620', Value: 'Practical Nurse' }),
    code({ Code: '2805', Value: 'Electrician' }),
    code({ Code: '9940', Value: 'Electrician' }),
    retired({ Code: '0099', Value: 'Nurse Of Lighthouses' }),
  ],
  payplans: [...PAY_PLANS, retired({ Code: 'ZZ', Value: 'Old Wage Rules' })],
};

beforeEach(() => {
  codeLists.instead = (name) => json(codeListBody(ENTRIES[name]));
});

/** Open announcements numbered from 1. */
const open = (...records: Partial<AnnouncementRecord>[]) =>
  records.map((record, index) =>
    sparseAnnouncement({ usajobsControlNumber: 1 + index, ...record }),
  );

describe('both surfaces', () => {
  it('carry the same data for every topic, with every field in use', async () => {
    await hold(
      open({
        hiringAgencyCode: 'QXTB',
        payScale: 'GS',
        positionTitle: 'Ocean Firefighter',
        ...inSeries('1360'),
      }),
    );
    const paths = new Set<string>();

    for (const input of [
      ...TOPICS.map((topic) => ({ topic, limit: 1000 })),
      { topic: 'agencies', filter: 'KSOL' },
      { topic: 'agencies', limit: 2 },
      { topic: 'series', filter: 'firefighter' },
    ]) {
      const result = await call(input);
      const data = dataOf<Data>(result);
      const written = plainText(result);
      if (input.filter !== 'firefighter') expect(data.entries.length).toBeGreaterThan(0);
      for (const [path, value] of leavesOf(data)) {
        paths.add(path);
        expect(written, `${input.topic} ${path}`).toContain(String(value));
      }
    }

    const { entries, related_series, ...others } = listReferenceTool.output.shape;
    expect([...paths].sort()).toEqual(
      [
        ...Object.keys(entries.element.shape).map((field) => `entries[].${field}`),
        ...Object.keys(related_series.unwrap().element.shape).map(
          (field) => `related_series[].${field}`,
        ),
        ...Object.keys(others),
        ...Object.keys(listReferenceTool.enrichment ?? {}),
      ].sort(),
    );
  });

  it('put each entry on a line of its own, with all that belongs to it', async () => {
    await hold(open({ hiringAgencyCode: 'QXHB' }, { hiringAgencyCode: 'QXHB' }));

    const harbor = await call({ topic: 'agencies', filter: 'HLA' });
    const [line] = plainText(harbor).split('\n');
    expect(line).toBe(
      '- **QXHB** Harbor Lights Administration (HLA) · part of QX Department of Invented Affairs · open announcements: 2',
    );
    expect(dataOf<Data>(harbor).entries).toEqual([
      {
        code: 'QXHB',
        label: 'Harbor Lights Administration',
        acronym: 'HLA',
        parent: 'QX Department of Invented Affairs',
        open_announcements: 2,
      },
    ]);

    const old = await call({ topic: 'agencies', filter: 'BWO' });
    expect(plainText(old).split('\n')[0]).toBe(
      '- **QXOL** Bureau of Whale Oil (BWO) · active: false · part of QX Department of Invented Affairs · open announcements: 0',
    );
  });

  it('leave out what an entry does not have', async () => {
    const result = await call({ topic: 'series', filter: '0610' });
    expect(dataOf<Data>(result).entries).toEqual([{ code: '0610', label: 'Nurse' }]);
    expect(plainText(result).split('\n')[0]).toBe('- **0610** Nurse');
  });

  it("write Markdown in a name so that it shows and doesn't act", async () => {
    const label = 'Tide *Clerks* [old](x) | <b>A&B</b> `x` _y_';
    codeLists.instead = () => json(codeListBody([code({ Value: label, Acronym: '*A*' })]));

    const result = await call({ topic: 'agencies' });

    expect(dataOf<Data>(result).entries[0]).toMatchObject({ label, acronym: '*A*' });
    expect(plainText(result)).toContain(`- **QXTB** ${label} (*A*)`);
    const written = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    for (const markup of ['*Clerks*', '[old](', '<b>', '`x`', '_y_', '(*A*)']) {
      expect(written).not.toContain(` ${markup}`);
    }
  });

  it('say what an empty result is about', async () => {
    const result = await call({ topic: 'agencies', filter: 'zebra' });
    expect(dataOf<Data>(result)).toEqual({
      entries: [],
      totalCount: 0,
      source: SOURCE,
      retrieved_at: '2026-12-22T17:00:00.001Z',
      notice:
        'No agencies entry matches. Try the start of one word of the name, or omit filter to list them all.',
    });
    expect(plainText(result)).toContain('No entries.');
    expect(plainText(result)).toContain('No agencies entry matches.');
  });

  it('say the same of a page under the cap', async () => {
    expect(await list({ topic: 'pay_plans' })).toEqual({
      entries: [
        { code: 'GS', label: 'General Schedule' },
        { code: 'WG', label: 'Nonsupervisory Pay Schedules - Federal Wage System' },
        { code: 'WS', label: 'Supervisory Pay Schedules - Federal Wage System' },
      ],
      totalCount: 3,
      source: SOURCE,
      retrieved_at: '2026-12-22T17:00:00.001Z',
    });
  });
});

describe('the topics', () => {
  it('list who can apply under each hiring path', async () => {
    const data = await list({ topic: 'hiring_paths' });

    expect(codesOf(data)).toEqual([
      'public',
      'vet',
      'fed-competitive',
      'fed-excepted',
      'fed-internal-search',
      'fed-transition',
      'land',
      'mspouse',
      'nguard',
      'student',
      'graduates',
      'ses',
      'disability',
      'overseas',
      'native',
      'peace',
      'special-authorities',
      'custom',
    ]);
    expect(data.retrieved_at).toBe('2026-12-22');
    const descriptionOf = (wanted: string) =>
      data.entries.find((entry) => entry.code === wanted)?.description;
    expect(descriptionOf('public')).toBe('Any U.S. citizen or national can apply.');
    expect(descriptionOf('fed-internal-search')).toBe(
      'You must already be employed by the agency to apply. To find these with usajobs_search_openings, pass the agency the applicant works for as current_agency; it is not a value of hiring_paths.',
    );
    expect(descriptionOf('graduates')).toBe(
      'You must be a recent graduate to apply. Few announcements use this label; public jobs at GS-5 and GS-7 are the wider pool.',
    );
    expect(descriptionOf('custom')).toBe(
      'Not a public vacancy. usajobs_search_openings leaves it out; usajobs_search_history counts it.',
    );
    for (const { code: one, description } of data.entries) {
      expect(description?.length, one).toBeGreaterThan(20);
    }
  });

  it('list the statuses under both of their names', async () => {
    const data = await list({ topic: 'statuses' });
    expect(data.entries.map((entry) => [entry.code, entry.label])).toEqual([
      ['1', 'Accepting applications'],
      ['2', 'Job closed'],
      ['3', 'Applications under review'],
      ['4', 'Job canceled'],
      ['5', 'Candidate selected'],
      ['none', 'No status'],
    ]);
    expect(data.entries[2]?.description).toContain('Also called "Reviewing applications".');
    expect(data.entries[4]?.description).toContain('Also called "Hiring complete".');
    expect(data.retrieved_at).toBe('2026-12-22');
    expect(data).not.toHaveProperty('notice');
  });

  it('list the ranges of grades from the lowest, with a link to the guidance', async () => {
    const data = await list({ topic: 'grades' });
    expect(codesOf(data)).toEqual(['GS 1-4', 'GS 5-7', 'GS 7-11', 'GS 11-15']);
    expect(data.retrieved_at).toBe('2026-12-22');
    expect(data.notice).toBe(GRADES_NOTICE);
  });

  it('list the codes in use, in their order', async () => {
    expect(codesOf(await list({ topic: 'series' }))).toEqual([
      '0303',
      '0343',
      '0605',
      '0610',
      '0620',
      '1360',
      '1550',
      '2210',
      '2805',
      '9940',
    ]);
    expect(codesOf(await list({ topic: 'agencies' }))).toEqual([
      'AF',
      'AR',
      'DD',
      'KS00',
      'NV',
      'OT',
      'QX',
      'QX00',
      'QXHB',
      'QXIG',
      'QXTB',
      'ZP00',
      'ZPIG',
    ]);
  });

  it.each<[Arguments, (typeof codeLists.requests)[number][]]>([
    [{ topic: 'agencies' }, ['agencysubelements']],
    [{ topic: 'series' }, ['occupationalseries']],
    [{ topic: 'pay_plans' }, ['payplans']],
    [{ topic: 'hiring_paths' }, []],
    [{ topic: 'grades', filter: '9' }, []],
    [{ topic: 'statuses' }, []],
    [{ topic: 'coverage' }, []],
  ])('load only the list they are: %o', async (input, requests) => {
    await list(input);
    expect(codeLists.requests).toEqual(requests);
    expect(archive.requests).toEqual([]);
  });

  it('say when a list was loaded, not when it was asked for', async () => {
    await list({ topic: 'series' });
    await advance(2 * SECOND);
    expect((await list({ topic: 'series' })).retrieved_at).toBe('2026-12-22T17:00:00.001Z');
  });

  it.each([
    ['Hiring Paths', 'hiring_paths'],
    ['hiring-path', 'hiring_paths'],
    ['AGENCY', 'agencies'],
    ['departments', 'agencies'],
    ['department', 'agencies'],
    ['occupations', 'series'],
    ['Occupational series', 'series'],
    ['pay plan', 'pay_plans'],
    ['grade', 'grades'],
    ['Status', 'statuses'],
    [' coverage ', 'coverage'],
  ])('answer to other names: %s', async (name, topic) => {
    expect((await list({ topic: name })).entries).toEqual((await list({ topic })).entries);
  });

  it('are listed to a caller who asks for another, or for none', async () => {
    for (const input of [{ topic: 'salaries' }, { topic: '' }, {}]) {
      const { code: number, message } = await failed(input);
      expect(number).toBe(JsonRpcErrorCode.InvalidParams);
      for (const topic of TOPICS) expect(message).toContain(`"${topic}"`);
    }
  });
});

describe('a filter', () => {
  it.each<[topic: string, filter: string, codes: string[]]>([
    // A code or an acronym is one entry, retired or not.
    ['agencies', 'QX', ['QX']],
    ['agencies', 'qxhb', ['QXHB']],
    ['agencies', 'ZP', ['ZP00']],
    ['agencies', 'zp', ['ZP00']],
    ['agencies', 'DIVA', ['QX']],
    ['agencies', 'd.i.v.a.', ['QX']],
    ['agencies', 'dod', ['DD']],
    ['agencies', 'QX00', ['QX00']],
    ['agencies', 'QX Department of Invented Affairs', ['QX']],
    ['agencies', 'QXOL', ['QXOL']],
    ['agencies', 'bwo', ['QXOL']],
    // The active one goes before the retired one.
    ['agencies', 'KSB', ['KS00']],
    // An acronym of several is all of them.
    ['agencies', 'OII', ['QXIG', 'ZPIG']],
    // Words are every active entry with all of them.
    ['agencies', 'department of the', ['AF', 'AR', 'NV']],
    ['agencies', 'invent insp', ['QXIG', 'ZPIG']],
    ['agencies', 'whale', []],
    ['agencies', 'QX tides', []],
    ['series', '0343', ['0343']],
    ['series', '343', ['0343']],
    ['series', '0343 Management and Program Analysis', ['0343']],
    ['series', 'GS-343', ['0343']],
    ['series', 'the 2210 series', ['2210']],
    ['series', 'GS-343 Management and Program Analysis', ['0343']],
    ['series', '0099 series', ['0099']],
    ['series', 'GS-2210-12', []],
    ['series', '99', ['0099']],
    ['series', 'Nurse', ['0605', '0610', '0620']],
    ['series', 'nurses', ['0605', '0610', '0620']],
    ['series', 'Electrician', ['2805', '9940']],
    ['series', '34', []],
    ['pay_plans', 'gs', ['GS']],
    ['pay_plans', 'zz', ['ZZ']],
    ['pay_plans', 'wage', ['WG', 'WS']],
    ['pay_plans', 'GS-12', []],
    ['hiring_paths', 'public', ['public']],
    ['hiring_paths', 'Fed Competitive', ['fed-competitive']],
    ['hiring_paths', 'federal', ['fed-competitive', 'fed-excepted']],
    ['hiring_paths', 'military spouse', ['mspouse']],
    ['hiring_paths', 'CTAP', ['fed-transition']],
    ['hiring_paths', 'schedule A', ['disability']],
    ['hiring_paths', 'does not appear', ['fed-internal-search']],
    ['hiring_paths', 'veteran', ['vet']],
    ['hiring_paths', 'zebra', []],
    ['statuses', '4', ['4']],
    ['statuses', 'none', ['none']],
    ['statuses', 'review', ['3']],
    ['statuses', 'under review', ['3']],
    ['statuses', 'reviewing applications', ['3']],
    ['statuses', 'closed', ['2']],
    ['statuses', 'selected', ['5']],
    ['statuses', 'hiring complete', ['5']],
    ['statuses', 'cancel', ['4']],
    ['statuses', 'canceled', ['4']],
    ['statuses', 'cancelled', ['4']],
    ['statuses', 'Cancelled', ['4']],
    ['statuses', 'job cancelled', ['4']],
    ['statuses', 'not published', ['none']],
    ['statuses', 'not-published', ['none']],
    // None of these is one status: a selection is no hire, and dates decide what is open.
    ['statuses', 'filled', []],
    ['statuses', 'hired', []],
    ['statuses', 'open', []],
    ['statuses', 'withdrawn', []],
    ['coverage', 'snapshot', ['snapshot']],
    ['coverage', 'announcements', ['snapshot', 'history']],
    // One grade is each range that holds it.
    ['grades', 'GS09', ['GS 7-11']],
    ['grades', 'gs-9', ['GS 7-11']],
    ['grades', 'GS 9', ['GS 7-11']],
    ['grades', '7', ['GS 5-7', 'GS 7-11']],
    ['grades', 'GS-11', ['GS 7-11', 'GS 11-15']],
    ['grades', '1', ['GS 1-4']],
    ['grades', '15', ['GS 11-15']],
    ['grades', 'GS-16', []],
    ['grades', '0', []],
    ['grades', 'WG-9', []],
    ['grades', 'GS 5-7', ['GS 5-7']],
    ['grades', '7-11', ['GS 7-11']],
    ['grades', 'GS', ['GS 1-4', 'GS 5-7', 'GS 7-11', 'GS 11-15']],
  ])('of %s by "%s" finds %o', async (topic, filter, codes) => {
    const data = await list({ topic, filter });
    expect(codesOf(data)).toEqual(codes);
    expect(data.totalCount).toBe(codes.length);
    const wordSeriesNoListing =
      topic === 'series' && ['GS-2210-12', 'Nurse', 'nurses', 'Electrician'].includes(filter);
    expect(data.notice).toBe(
      wordSeriesNoListing
        ? codes.length === 0
          ? 'No series entry matches. No recent listing is loaded to check open job titles; use keywords in usajobs_search_openings instead.'
          : 'No recent listing is loaded to check open job titles; use keywords in usajobs_search_openings to find series used for this title.'
        : codes.length === 0
          ? `No ${topic} entry matches. Try the start of one word of the name, or omit filter to list them all.`
          : topic === 'grades'
            ? GRADES_NOTICE
            : undefined,
    );
  });

  it('of statuses finds one entry for every name that an input takes', async () => {
    const names = [...STATUS_ALIASES, ...STATUSES.map((value) => [value, value] as const)];
    for (const [name, value] of names) {
      const { entries } = await list({ topic: 'statuses', filter: name });
      const { code: one } = ANNOUNCEMENT_STATUSES.find((status) => status.value === value) ?? {};
      expect(
        entries.map((entry) => entry.code),
        name,
      ).toEqual([one]);
    }
  });

  it('that has another name for a status finds the entry as it always reads', async () => {
    const [canceled] = (await list({ topic: 'statuses', filter: 'cancelled' })).entries;
    expect(canceled).toEqual({
      code: '4',
      label: 'Job canceled',
      description: 'The agency canceled it. It may be announced again under a new number.',
    });
    const result = await call({ topic: 'statuses', filter: 'not published' });
    expect(plainText(result).split('\n')[0]).toBe(
      '- **none** No status · The announcement has no status field. It was posted today, and USAJOBS has not set a status yet.',
    );
  });

  it.each(TOPICS)('of %s finds nothing for one without a word', async (topic) => {
    expect(await list({ topic, filter: '***' })).toMatchObject({ entries: [], totalCount: 0 });
  });

  it.each(['', '   ', undefined])('that is blank is no filter: %o', async (filter) => {
    expect((await list({ topic: 'statuses', filter })).totalCount).toBe(6);
  });

  it('marks a retired code, and only a retired one', async () => {
    expect((await list({ topic: 'series', filter: '0099' })).entries).toEqual([
      { code: '0099', label: 'Nurse Of Lighthouses', active: false },
    ]);
    const all = await list({ topic: 'series' });
    expect(all.entries.filter((entry) => 'active' in entry)).toEqual([]);
  });

  it('names a parent by its code alone when the list has no entry for it', async () => {
    codeLists.instead = () => json(codeListBody([code({ ParentCode: 'YY' })]));
    expect((await list({ topic: 'agencies' })).entries[0]?.parent).toBe('YY');
  });

  it('can be a code that was sent as a number', async () => {
    expect(codesOf(await list({ topic: 'series', filter: 343 }))).toEqual(['0343']);
  });

  it('can be 200 characters long and no longer', async () => {
    expect((await list({ topic: 'statuses', filter: 'x'.repeat(200) })).totalCount).toBe(0);
    expect(await failed({ topic: 'statuses', filter: 'x'.repeat(201) })).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: ['filter'] }] },
    });
  });
});

describe('a group of series as the filter', () => {
  const topic = 'series';
  const noticeOf = (group: string, digits: string) =>
    `series takes ${group} itself, for every series whose code begins with ${digits}; usajobs_search_history needs an agency with it.`;

  it('lists its series in code order, without itself, on both surfaces', async () => {
    const result = await call({ topic, filter: '0600' });
    expect(dataOf<Data>(result)).toMatchObject({
      entries: [
        { code: '0605', label: 'Nurse Anesthetist' },
        { code: '0610', label: 'Nurse' },
        { code: '0620', label: 'Practical Nurse' },
      ],
      totalCount: 3,
      notice: noticeOf('0600', '06'),
    });
    expect(plainText(result).split('\n').slice(0, 3)).toEqual([
      '- **0605** Nurse Anesthetist',
      '- **0610** Nurse',
      '- **0620** Practical Nurse',
    ]);
    expect(plainText(result)).toContain(noticeOf('0600', '06'));
  });

  it.each([600, '06xx', 'the 0600s', 'GS-0600', '0600 series', '0600 Group of 3 series'])(
    'answers to %s',
    async (filter) => {
      const data = await list({ topic, filter });
      expect(codesOf(data)).toEqual(['0605', '0610', '0620']);
      expect(data.notice).toBe(noticeOf('0600', '06'));
    },
  );

  it('lists the retired ones, marked, only when there are no others', async () => {
    const series = [
      code({ Code: '1360', Value: 'Oceanography' }),
      retired({ Code: '1361', Value: 'Whale Counting' }),
      retired({ Code: '2305', Value: 'Lamp Oil Delivery' }),
      retired({ Code: '2301', Value: 'Lamp Oil Sales' }),
    ];
    codeLists.instead = () => json(codeListBody(series));
    expect((await list({ topic, filter: '1300' })).entries).toEqual([
      { code: '1360', label: 'Oceanography' },
    ]);
    const result = await call({ topic, filter: '2300' });
    expect(dataOf<Data>(result)).toMatchObject({
      entries: [
        { code: '2301', label: 'Lamp Oil Sales', active: false },
        { code: '2305', label: 'Lamp Oil Delivery', active: false },
      ],
      totalCount: 2,
      notice: noticeOf('2300', '23'),
    });
    expect(plainText(result)).toContain('- **2301** Lamp Oil Sales · active: false');
  });

  it('goes with pages and the order by open announcements', async () => {
    await hold(open(inSeries('0620'), inSeries('0620'), inSeries('0610'), inSeries('1360')));
    const input = { topic, filter: '0600', sort: 'open_announcements', limit: 2 };
    const first = await list(input);
    expect(first).toMatchObject({
      entries: [
        { code: '0620', open_announcements: 2 },
        { code: '0610', open_announcements: 1 },
      ],
      totalCount: 3,
      notice: noticeOf('0600', '06'),
    });
    const second = await list({ ...input, cursor: first.next_cursor });
    expect(second.entries).toEqual([
      { code: '0605', label: 'Nurse Anesthetist', open_announcements: 0 },
    ]);
    expect(second).not.toHaveProperty('next_cursor');
  });

  it.each(['9800', '0600 Medicine', '00'])('is not %s', async (filter) => {
    const { entries, notice } = await list({ topic, filter });
    expect(entries).toEqual([]);
    expect(notice).toMatch(/^No series entry matches\. /);
  });

  it('is one for no other topic', async () => {
    // The code of an agency can end the same way.
    const { entries, notice } = await list({ topic: 'agencies', filter: 'KS00' });
    expect(entries).toHaveLength(1);
    expect(notice).toBeUndefined();
    expect((await list({ topic: 'agencies', filter: '0600' })).entries).toEqual([]);
  });
});

describe('a parent', () => {
  const AFFAIRS = 'QX Department of Invented Affairs';
  const topic = 'agencies';

  it.each<[parent: string, codes: string[]]>([
    ['QX', ['QX00', 'QXHB', 'QXIG', 'QXTB']],
    ['qx', ['QX00', 'QXHB', 'QXIG', 'QXTB']],
    ['DIVA', ['QX00', 'QXHB', 'QXIG', 'QXTB']],
    ['Invented Affairs', ['QX00', 'QXHB', 'QXIG', 'QXTB']],
    // As the entries themselves print it.
    [AFFAIRS, ['QX00', 'QXHB', 'QXIG', 'QXTB']],
    // Departments in a department, without the agencies of those.
    ['DOD', ['AF', 'AR', 'NV']],
    // A group, and a department that is listed only by its 00.
    ['OT', ['KS00']],
    ['zp', ['ZPIG']],
  ])('%s has the active agencies %o', async (parent, codes) => {
    const data = await list({ topic, parent });
    expect(codesOf(data)).toEqual(codes);
    expect(data.totalCount).toBe(codes.length);
    expect(data).not.toHaveProperty('notice');
  });

  it('lists its agencies on both surfaces', async () => {
    const result = await call({ topic, parent: 'QX', limit: 2 });
    expect(dataOf<Data>(result)).toMatchObject({
      entries: [
        { code: 'QX00', parent: AFFAIRS },
        { code: 'QXHB', parent: AFFAIRS },
      ],
      totalCount: 4,
      next_cursor: expect.any(String),
    });
    expect(plainText(result).split('\n').slice(0, 2)).toEqual([
      `- **QX00** Invented Affairs Headquarters (DIVA) · part of ${AFFAIRS}`,
      `- **QXHB** Harbor Lights Administration (HLA) · part of ${AFFAIRS}`,
    ]);
  });

  it.each<[filter: string, codes: string[]]>([
    ['QXHB', ['QXHB']],
    ['office', ['QXIG']],
    // Two agencies have the acronym, and one of them is here.
    ['OII', ['QXIG']],
    // The department's acronym, which only its headquarters has here.
    ['DIVA', ['QX00']],
    // A retired one is found by its code or acronym, as without a parent.
    ['QXOL', ['QXOL']],
    ['BWO', ['QXOL']],
  ])('narrows the filter %s to %o', async (filter, codes) => {
    const data = await list({ topic, parent: 'QX', filter });
    expect(codesOf(data)).toEqual(codes);
    expect(data.totalCount).toBe(codes.length);
  });

  it.each(['ZPIG', 'kite', 'whale', 'PPB', 'QX', '***'])(
    'has nothing for a filter that finds others or itself: %s',
    async (filter) => {
      const result = await call({ topic, parent: 'DIVA', filter });
      expect(dataOf<Data>(result)).toMatchObject({
        entries: [],
        totalCount: 0,
        notice: `No agencies entry under ${AFFAIRS} matches. Omit filter to see what is listed there, or omit parent to search every agency.`,
      });
      expect(plainText(result)).toContain(`No agencies entry under ${AFFAIRS} matches.`);
    },
  );

  it.each([
    ['BIT', 'QXTB Bureau of Imaginary Tides'],
    ['QXOL', 'QXOL Bureau of Whale Oil'],
  ])('without agencies says so: %s', async (parent, name) => {
    expect(await list({ topic, parent })).toMatchObject({
      entries: [],
      totalCount: 0,
      notice: `No agency in use is listed under ${name}. Omit parent to list every agency.`,
    });
  });

  it('goes with the order by open announcements, page by page', async () => {
    await hold(
      open(
        { hiringAgencyCode: 'QXTB' },
        { hiringAgencyCode: 'QXTB' },
        { hiringAgencyCode: 'QXIG' },
        { hiringDepartmentCode: 'KS', hiringAgencyCode: 'KS00' },
      ),
    );
    const input = { topic, parent: 'QX', sort: 'open_announcements', limit: 1 };
    const pages: Data[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ ...input, cursor });
      pages.push(page);
      cursor = page.next_cursor;
    } while (cursor !== undefined && pages.length < 10);

    expect(
      pages.map(({ entries: [entry] }) => [entry?.code, entry?.open_announcements] as const),
    ).toEqual([
      ['QXTB', 2],
      ['QXIG', 1],
      ['QX00', 0],
      ['QXHB', 0],
    ]);
  });

  it('is part of what a cursor continues', async () => {
    const { next_cursor: cursor } = await list({ topic, parent: 'Invented Affairs', limit: 1 });
    const second = await list({ topic, parent: ' invented AFFAIRS ', limit: 1, cursor });
    expect(codesOf(second)).toEqual(['QXHB']);

    const other = {
      message: 'This cursor was made by a different query.',
      data: { reason: 'invalid_cursor' },
    };
    expect(await failed({ topic, cursor })).toMatchObject(other);
    expect(await failed({ topic, parent: 'DOD', cursor })).toMatchObject(other);
    expect(
      await failed({ topic, parent: 'Invented Affairs', filter: 'office', cursor }),
    ).toMatchObject(other);
    // The same words in the other input are another query.
    expect(await failed({ topic, filter: 'Invented Affairs', cursor })).toMatchObject(other);
  });

  it.each(TOPICS.filter((one) => one !== topic))('is ignored for %s, and says so', async (one) => {
    const { notice: usual, ...plain } = await list({ topic: one, limit: 1 });
    // One that names nothing makes no difference, since nobody looks it up.
    const { notice, ...data } = await list({ topic: one, limit: 1, parent: 'zebra' });
    // The cursor is the same too. Coverage is as of now, which has moved on.
    expect({ ...data, retrieved_at: '' }).toEqual({ ...plain, retrieved_at: '' });
    expect(notice).toBe(
      ['parent works only with topic agencies, so it was left out.', usual]
        .filter((sentence) => sentence !== undefined)
        .join(' '),
    );
    expect(codeLists.requests).not.toContain('agencysubelements');
  });

  it.each(['', '  ', null])('that is blank is none: %o', async (parent) => {
    const data = await list({ topic, parent });
    expect(data.totalCount).toBe(13);
    expect(data).not.toHaveProperty('notice');
  });

  it('that names nothing, or several, fails with what it could be', async () => {
    const recovery = (listReferenceTool.errors ?? []).find(
      ({ reason }) => reason === 'unknown_agency',
    )?.recovery;

    expect(await failed({ topic, parent: 'OII' })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message:
        '"OII" names 2 agencies: QXIG Office of Invented Inspections (Department of Invented Affairs); ZPIG Office of Invented Inspections (Pretend Postal Board).',
      data: {
        reason: 'unknown_agency',
        input: 'OII',
        candidate_count: 2,
        candidates: [{ code: 'QXIG' }, { code: 'ZPIG' }],
        retryable: false,
        recovery: { hint: recovery },
      },
    });
    expect(await failed({ topic, parent: 'zebra' })).toMatchObject({
      message: 'No agency matches "zebra".',
      data: {
        reason: 'unknown_agency',
        candidates: [],
        recovery: {
          hint: 'Call usajobs_list_reference with topic agencies and a word from the name as filter.',
        },
      },
    });
  });

  it('can be 200 characters long and no longer', async () => {
    expect((await failed({ topic, parent: 'x'.repeat(200) })).data.reason).toBe('unknown_agency');
    expect(await failed({ topic, parent: 'x'.repeat(201) })).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: ['parent'] }] },
    });
  });

  it('meets the same failures of USAJOBS', async () => {
    codeLists.instead = () => silence;
    expect(await failed({ topic, parent: 'QX' })).toMatchObject({
      message: 'USAJOBS did not send its list of agencies in time.',
      data: { reason: 'upstream_unavailable' },
    });
  });
});

describe('the counts of open announcements', () => {
  const OTHERS = 'Other Agencies and Independent Organizations';
  const inKites = {
    hiringDepartmentCode: 'KS',
    hiringDepartmentName: OTHERS,
    hiringAgencyCode: 'KS00',
  };
  const inPost = { hiringDepartmentCode: 'ZP', hiringDepartmentName: OTHERS };
  const PUBLIC = openTo('The public');
  const records = open(
    { hiringAgencyCode: 'QXTB', payScale: 'GS', ...PUBLIC, ...inSeries('1360', '0303') },
    { hiringAgencyCode: 'QXTB', payScale: 'WG', ...PUBLIC, ...inSeries('1360') },
    { hiringAgencyCode: 'QX00', payScale: 'GS', ...PUBLIC },
    // The department's own code, a phrase, and nothing where the agency's code belongs.
    { hiringAgencyCode: 'QX', ...PUBLIC },
    { hiringAgencyCode: 'The harbor desk', ...PUBLIC },
    { ...PUBLIC },
    { ...inKites, payScale: 'GS', ...PUBLIC },
    // Two offices of a department that the list has only as ZP00.
    { ...inPost, hiringAgencyCode: 'ZP00', ...PUBLIC, ...inSeries('0303') },
    { ...inPost, hiringAgencyCode: 'ZP01', ...PUBLIC },
  );
  const countsOf = ({ entries }: Data) =>
    Object.fromEntries(entries.map((entry) => [entry.code, entry.open_announcements]));

  it('are given for each code, with 0 for one that has none', async () => {
    await hold(records);

    const agencies = await list({ topic: 'agencies' });
    expect(countsOf(agencies)).toEqual({
      AF: 0,
      AR: 0,
      DD: 0,
      KS00: 1,
      NV: 0,
      // A group has the announcements of its members, and nobody else's.
      OT: 3,
      QX: 6,
      QX00: 1,
      QXHB: 0,
      QXIG: 0,
      QXTB: 2,
      ZP00: 2,
      ZPIG: 0,
    });
    expect(agencies.counts_as_of).toBe('2026-12-22T17:00:00.000Z');

    expect(countsOf(await list({ topic: 'series', filter: '1360' }))).toEqual({ 1360: 2 });
    expect(countsOf(await list({ topic: 'series', filter: '0303' }))).toEqual({ '0303': 2 });
    expect(countsOf(await list({ topic: 'series', filter: '2210' }))).toEqual({ 2210: 0 });
    expect(countsOf(await list({ topic: 'pay_plans' }))).toEqual({ GS: 3, WG: 1, WS: 0 });
  });

  it('are as many as a search for the code finds', async () => {
    await hold(records);
    const found = async (filter: Arguments) => {
      const searched = await settle(runToolContract(searchOpeningsTool, filter));
      if (searched.status === 'rejected') throw searched.reason;
      return dataOf<{ totalCount: number }>(searched.value).totalCount;
    };

    for (const entry of (await list({ topic: 'agencies' })).entries) {
      expect(await found({ agencies: [entry.code] }), entry.code).toBe(entry.open_announcements);
    }
    for (const entry of (await list({ topic: 'series' })).entries) {
      expect(await found({ series: [entry.code] }), entry.code).toBe(entry.open_announcements);
    }
    for (const entry of (await list({ topic: 'pay_plans' })).entries) {
      expect(await found({ pay_plan: entry.code }), entry.code).toBe(entry.open_announcements);
    }
  });

  it('count an announcement under every path it is open to, and custom ones not at all', async () => {
    await hold(
      open(
        openTo('The public', 'Veterans'),
        openTo('National Guard & Reserves', 'Veterans'),
        openTo('Internal to an agency'),
        openTo('Moon walkers'),
        openTo('Custom announcement', 'Students'),
      ),
    );
    const data = await list({ topic: 'hiring_paths' });
    const counts = countsOf(data);
    expect(counts).toMatchObject({
      public: 1,
      vet: 2,
      nguard: 1,
      'fed-internal-search': 1,
      // The one for students is a custom one, which no search shows.
      student: 0,
      ses: 0,
    });
    expect(data.entries.at(-1)).not.toHaveProperty('open_announcements');
    expect(data.counts_as_of).toBe('2026-12-22T17:00:00.000Z');
  });

  it('belong to no other topic', async () => {
    await hold(records);
    for (const topic of ['grades', 'statuses', 'coverage']) {
      const data = await list({ topic });
      expect(data, topic).not.toHaveProperty('counts_as_of');
      expect(data.entries.filter((entry) => 'open_announcements' in entry)).toEqual([]);
    }
  });

  it('are left out without a listing, and nothing starts to load one', async () => {
    archive.records = records;
    for (const topic of TOPICS) {
      const data = await list({ topic });
      expect(data, topic).not.toHaveProperty('counts_as_of');
      expect(data.entries.filter((entry) => 'open_announcements' in entry)).toEqual([]);
    }
    await advance(10 * SECOND);
    expect(archive.requests).toEqual([]);
  });

  it('come from the copy that another process left on disk', async () => {
    await hold(records);
    await disposeOpeningsSnapshot();
    initOpeningsSnapshot(services.client, services.directory);
    const before = archive.requests.length;

    expect(await list({ topic: 'agencies', filter: 'BIT' })).toMatchObject({
      entries: [{ code: 'QXTB', open_announcements: 2 }],
      counts_as_of: '2026-12-22T17:00:00.000Z',
    });
    expect(archive.requests).toHaveLength(before);
  });

  it('come from an old listing up to 36 hours, and do not have it renewed', async () => {
    await hold(records);
    // Has the list at hand, so that no call takes any time.
    await list({ topic: 'series' });
    const before = archive.requests.length;

    vi.setSystemTime(NOON + 36 * HOUR - 1);
    expect(await list({ topic: 'series', filter: '1360' })).toMatchObject({
      entries: [{ open_announcements: 2 }],
      counts_as_of: '2026-12-22T17:00:00.000Z',
    });

    vi.setSystemTime(NOON + 36 * HOUR);
    const later = await list({ topic: 'series', filter: '1360' });
    expect(later.entries).toEqual([{ code: '1360', label: 'Oceanography' }]);
    expect(later).not.toHaveProperty('counts_as_of');
    await advance(10 * SECOND);
    expect(archive.requests).toHaveLength(before);
  });
});

describe('the order by open announcements', () => {
  const sort = 'open_announcements';
  const NO_LISTING =
    'There was no recent listing to count open announcements in, so the entries are in their usual order. A call of usajobs_search_openings loads one.';
  /** So many open announcements in each series. */
  const inEach = (counts: Record<string, number>) =>
    open(
      ...Object.entries(counts).flatMap(([series, count]) =>
        Array.from({ length: count }, () => inSeries(series)),
      ),
    );

  it('has the most first and equals in code order, on both surfaces', async () => {
    await hold(inEach({ '2210': 3, '0610': 1, '1360': 3, '0303': 1 }));

    const result = await call({ topic: 'series', sort, limit: 5 });

    const data = dataOf<Data>(result);
    expect(data.entries.map((entry) => [entry.code, entry.open_announcements])).toEqual([
      ['1360', 3],
      ['2210', 3],
      ['0303', 1],
      ['0610', 1],
      ['0343', 0],
    ]);
    expect(data).not.toHaveProperty('notice');
    expect(plainText(result).match(/^- \*\*\d+/gm)).toEqual(
      ['1360', '2210', '0303', '0610', '0343'].map((one) => `- **${one}`),
    );
  });

  it.each(['Open Announcements', 'open-announcements'])('answers to %s', async (name) => {
    await hold(inEach({ '2210': 1 }));
    expect(codesOf(await list({ topic: 'series', sort: name, limit: 1 }))).toEqual(['2210']);
  });

  it('puts the hiring path that is not counted last', async () => {
    await hold(open(openTo('Peace Corps & AmeriCorps Vista')));
    const codes = codesOf(await list({ topic: 'hiring_paths', sort, limit: 1000 }));
    expect(codes.slice(0, 2)).toEqual(['peace', 'public']);
    expect(codes.at(-1)).toBe('custom');
  });

  it.each([1, 2, 3, 9])('is that of a single page when read %i at a time', async (limit) => {
    await hold(inEach({ '2210': 3, '0610': 1, '1360': 3, '9940': 2 }));
    const whole = codesOf(await list({ topic: 'series', sort, limit: 1000 }));
    const codes: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ topic: 'series', sort, limit, cursor });
      codes.push(...codesOf(page));
      cursor = page.next_cursor;
    } while (cursor !== undefined && codes.length < 50);
    expect(codes).toEqual(whole);
  });

  it('goes on from the count a cursor has after a listing with other counts', async () => {
    await hold(inEach({ '2210': 5, '1360': 4, '0610': 3, '0303': 2 }));
    const first = await list({ topic: 'series', sort, limit: 2 });
    expect(codesOf(first)).toEqual(['2210', '1360']);

    // The last one shown now has fewer than those that follow it.
    vi.setSystemTime(NOON + 4 * HOUR);
    await hold(inEach({ '2210': 5, '1360': 1, '0610': 3, '0303': 2 }));
    const second = await list({ topic: 'series', sort, limit: 2, cursor: first.next_cursor });
    expect(codesOf(second)).toEqual(['0610', '0303']);
  });

  it('is the usual one without a listing, and stays so when one comes in between pages', async () => {
    const first = await list({ topic: 'series', sort, limit: 2 });
    expect(codesOf(first)).toEqual(['0303', '0343']);
    expect(first.notice).toBe(NO_LISTING);

    await hold(inEach({ '2210': 5 }));
    const second = await list({ topic: 'series', sort, limit: 2, cursor: first.next_cursor });
    expect(codesOf(second)).toEqual(['0605', '0610']);
    expect(codesOf(await list({ topic: 'series', sort, limit: 1 }))).toEqual(['2210']);
  });

  it('ends with an error when the listing is gone, since the place is lost with it', async () => {
    await hold(inEach({ '2210': 5 }));
    const { next_cursor: cursor } = await list({ topic: 'series', sort, limit: 1 });
    vi.setSystemTime(NOON + 36 * HOUR);
    expect(await failed({ topic: 'series', sort, cursor })).toMatchObject({
      message:
        'This cursor continues an order by open announcements, and there is no recent listing left to count them in.',
      data: { reason: 'invalid_cursor' },
    });
  });

  it.each(['grades', 'statuses', 'coverage'])(
    'is the usual one for %s, and says why',
    async (topic) => {
      await hold(inEach({ '2210': 1 }));
      const data = await list({ topic, sort });
      expect(codesOf(data)).toEqual(codesOf(await list({ topic })));
      expect(data.notice).toContain(
        `Open announcements are not counted for ${topic}, so the entries are in their usual order.`,
      );
    },
  );

  it('is told from the usual one in a cursor, which is the same with it named or not', async () => {
    await hold(inEach({ '2210': 1 }));
    const usual = await list({ topic: 'series', limit: 1 });
    const named = await list({ topic: 'series', sort: 'code', limit: 1 });
    expect(named).toEqual(usual);
    expect(await failed({ topic: 'series', sort, cursor: usual.next_cursor })).toMatchObject({
      message: 'This cursor was made by a different query.',
    });
  });

  it('leaves the cursors good that were made before there was a sort', async () => {
    const cursor = Buffer.from(
      JSON.stringify({ v: 1, q: '7571805e8e114f3f', k: null, c: '0605' }),
    ).toString('base64url');
    expect(codesOf(await list({ topic: 'series', limit: 1, cursor }))).toEqual(['0610']);
  });
});

describe('coverage', () => {
  const describedBy = ({ entries }: Data, wanted: string) =>
    entries.find((entry) => entry.code === wanted)?.description;

  it('says what the server holds, as of now, when it holds nothing', async () => {
    const data = await list({ topic: 'coverage' });

    expect(data.entries.map((entry) => [entry.code, entry.label])).toEqual([
      ['snapshot', 'Listing of open announcements'],
      ['history', 'Past announcements'],
      ['keywords', 'What keywords search'],
    ]);
    expect(data.retrieved_at).toBe('2026-12-22T17:00:00.000Z');
    expect(describedBy(data, 'snapshot')).toBe(
      'The copy that usajobs_search_openings answers from, renewed about every three hours. None is loaded now. A search starts loading it, which takes a minute or more.',
    );
    expect(describedBy(data, 'history')).toBe(
      'usajobs_search_history covers announcements opened since 2017, whatever became of them. Announcements before 2017 are stray records. Most announcements that closed before March 2017 are missing, so counts for earlier months and for 2017 as a whole are too low; from March 2017 on they are reliable. Several fields changed in 2018: fed-competitive, fed-internal-search, and land hiring paths start in May 2018 (earlier internal jobs were mostly special-authorities or custom, and some February to April 2018 records publish no paths), promotion_potential is often absent before June 2018 (with None from September 2018), and service_type and closing_type are almost always absent before August 2018 and populated from September 2018 on. One search reads at most 10,000, and only counts a larger scope.',
    );
    expect(describedBy(data, 'keywords')).toContain('The text of an announcement is not searched.');
  });

  it('says how old the listing is, how large, and what is missing from it', async () => {
    const unreadable = { ...sparseAnnouncement({ usajobsControlNumber: 9 }), positionTitle: null };
    await hold([...open({}, {}, {}, {}, {}, {}), unreadable as unknown as AnnouncementRecord]);

    expect(describedBy(await list({ topic: 'coverage' }), 'snapshot')).toContain(
      'The one in use is current: read from USAJOBS at 2026-12-22T17:00:00.000Z, with 6 open announcements. Records left out because they could not be read: 1.',
    );

    vi.setSystemTime(NOON + 3 * HOUR);
    const later = describedBy(await list({ topic: 'coverage' }), 'snapshot');
    expect(later).toContain(
      'The one in use is due for renewal: read from USAJOBS at 2026-12-22T17',
    );
    expect(later).not.toContain('loading');
  });

  it('says how far a load has come that a search has started', async () => {
    archive.records = open({});
    archive.latency = () => 20 * SECOND;
    const search = track(runToolContract(searchOpeningsTool, {}));
    await advance(5 * SECOND);

    const early = track(runToolContract(listReferenceTool, { topic: 'coverage' }));
    await advance(1);
    if (early.result?.status !== 'fulfilled') throw new Error('Still running');
    expect(describedBy(dataOf<Data>(early.result.value), 'snapshot')).toContain(
      'None is ready yet; one is loading, and 0 pages are in.',
    );

    await advance(40 * SECOND);
    await services.finishLoading();
    expect(search.result?.status).toBe('fulfilled');
    expect(await getOpeningsSnapshot().coverage()).not.toHaveProperty('loading');
  });

  it('says that a newer listing is on its way while the old one is in use', async () => {
    await hold(open({}));
    vi.setSystemTime(NOON + 4 * HOUR);
    archive.latency = () => 20 * SECOND;
    getOpeningsSnapshot().refresh();
    await advance(5 * SECOND);

    const running = track(runToolContract(listReferenceTool, { topic: 'coverage' }));
    await advance(1);
    if (running.result?.status !== 'fulfilled') throw new Error('Still running');

    const description = describedBy(dataOf<Data>(running.result.value), 'snapshot');
    expect(description).toContain('The one in use is due for renewal');
    expect(description).toContain('A newer one is loading, and 0 pages are in.');
  });
});

describe('the size of a page', () => {
  /** More series than one page holds. */
  const many = Array.from({ length: 1001 }, (_, index) =>
    code({ Code: String(index).padStart(4, '0'), Value: `Trade ${index}` }),
  );

  it('is 25 unless asked, and what was asked up to 1,000', async () => {
    codeLists.instead = () => json(codeListBody(many));

    expect((await list({ topic: 'series' })).entries).toHaveLength(25);

    const most = await list({ topic: 'series', limit: 1000 });
    expect(most.entries).toHaveLength(1000);
    expect(most.totalCount).toBe(1001);
    expect(most).toHaveProperty('next_cursor');
    expect(most).not.toHaveProperty('notice');

    const more = await list({ topic: 'series', limit: 1001 });
    expect(more.entries).toHaveLength(1000);
    expect(more.notice).toBe('limit 1001 was reduced to 1000, the most one call returns.');

    expect((await list({ topic: 'series', limit: 1000 }, strictTool)).entries).toHaveLength(1000);
  });

  it('is refused over the cap when the server is told to', async () => {
    expect(await failed({ topic: 'series', limit: 1001 }, strictTool)).toMatchObject({
      code: JsonRpcErrorCode.InvalidParams,
      data: { issues: [{ path: ['limit'], maximum: 1000 }] },
    });
    expect(codeLists.requests).toEqual([]);
  });

  it.each([0, -1, 2.5])('is never %d', async (limit) => {
    expect((await failed({ topic: 'series', limit })).code).toBe(JsonRpcErrorCode.InvalidParams);
  });

  it('shares its notice with what there is to say of the result', async () => {
    expect((await list({ topic: 'grades', limit: 5000 })).notice).toBe(
      `limit 5000 was reduced to 1000, the most one call returns. ${GRADES_NOTICE}`,
    );
    expect((await list({ topic: 'grades', filter: 'GS-16', limit: 5000 })).notice).toBe(
      'limit 5000 was reduced to 1000, the most one call returns. No grades entry matches. Try the start of one word of the name, or omit filter to list them all.',
    );
  });
});

describe('cursors', () => {
  /** Every page from the first to the last, `limit` at a time. */
  async function walk(input: Arguments) {
    const pages: string[][] = [];
    let cursor: string | undefined;
    do {
      const data = await list({ ...input, cursor });
      pages.push(codesOf(data));
      cursor = data.next_cursor;
      if (pages.length > 50) throw new Error('No last page');
    } while (cursor !== undefined);
    return pages;
  }

  it.each(TOPICS)('lead through all of %s once, in the order of a single page', async (topic) => {
    const whole = codesOf(await list({ topic, limit: 1000 }));
    for (const limit of [1, 2, whole.length - 1, whole.length]) {
      const pages = await walk({ topic, limit });
      expect(pages.flat(), `${limit} at a time`).toEqual(whole);
      expect(pages).toHaveLength(Math.ceil(whole.length / limit));
    }
  });

  it('hold for the same filter in another form, and for a page of another size', async () => {
    const first = await list({ topic: 'series', filter: 'Nurse', limit: 1 });
    expect(codesOf(first)).toEqual(['0605']);
    const second = await list({
      topic: 'Occupations',
      filter: ' NURSE ',
      limit: 5,
      cursor: first.next_cursor,
    });
    expect(codesOf(second)).toEqual(['0610', '0620']);
    expect(second.totalCount).toBe(3);
    expect(second).not.toHaveProperty('next_cursor');
  });

  /** Has the lists loaded again, a day later, with other entries. */
  async function reloadWith(entries: readonly CodeRecord[]) {
    vi.setSystemTime(Date.now() + 25 * HOUR);
    codeLists.instead = () => json(codeListBody([...entries]));
    await list({ topic: 'series' });
    await advance(SECOND);
  }

  it.each([
    ['retired', SERIES.map((one) => (one.Code === '0610' ? { ...one, IsDisabled: 'Yes' } : one))],
    ['removed', SERIES.filter((one) => one.Code !== '0610')],
  ] as [string, CodeRecord[]][])(
    'go on in the right place after the last code of a page was %s',
    async (_, entries) => {
      codeLists.instead = () => json(codeListBody([...SERIES]));
      const first = await list({ topic: 'series', limit: 2 });
      expect(codesOf(first)).toEqual(['0303', '0610']);
      await reloadWith([...entries, code({ Code: '0100', Value: 'Came In Before' })]);

      const second = await list({ topic: 'series', limit: 2, cursor: first.next_cursor });

      expect(codesOf(second)).toEqual(['1360', '1550']);
      expect(second.totalCount).toBe(5);
      const third = await list({ topic: 'series', limit: 2, cursor: second.next_cursor });
      expect(codesOf(third)).toEqual(['2210']);
    },
  );

  it('go on with the agencies of a department that was retired', async () => {
    codeLists.instead = () => json(codeListBody([...AGENCIES]));
    const first = await list({ topic: 'agencies', limit: 7 });
    expect(codesOf(first).at(-1)).toBe('QX');
    vi.setSystemTime(Date.now() + 25 * HOUR);
    codeLists.instead = () =>
      json(codeListBody(AGENCIES.map((one) => (one.Code === 'QX' ? retired(one) : one))));
    await list({ topic: 'agencies' });
    await advance(SECOND);

    const second = await list({ topic: 'agencies', limit: 2, cursor: first.next_cursor });

    expect(codesOf(second)).toEqual(['QX00', 'QXHB']);
    expect(second.totalCount).toBe(12);
  });

  it('past the last entry bring an empty page that says so', async () => {
    codeLists.instead = () => json(codeListBody([...SERIES]));
    const first = await list({ topic: 'series', limit: 4 });
    expect(codesOf(first).at(-1)).toBe('1550');
    await reloadWith(SERIES.filter((one) => one.Code !== '2210' && one.Code !== '1550'));

    const result = await call({ topic: 'series', limit: 4, cursor: first.next_cursor });

    expect(dataOf<Data>(result)).toMatchObject({
      entries: [],
      totalCount: 3,
      source: SOURCE,
      notice: 'This cursor is past the last entry.',
    });
    expect(dataOf<Data>(result)).not.toHaveProperty('next_cursor');
    expect(plainText(result)).toContain('No entries.');
  });

  it('are refused by another topic, another filter, and another tool', async () => {
    const { next_cursor: cursor } = await list({ topic: 'series', limit: 1 });
    const other = {
      message: 'This cursor was made by a different query.',
      data: { reason: 'invalid_cursor' },
    };
    expect(await failed({ topic: 'agencies', cursor })).toMatchObject(other);
    expect(await failed({ topic: 'series', filter: 'nurse', cursor })).toMatchObject(other);
    // A filter without a word finds nothing, which is not the same as no filter.
    expect(await failed({ topic: 'series', filter: '*', cursor })).toMatchObject(other);

    await hold(open({ ...openTo('The public') }, { ...openTo('The public') }));
    const search = await settle(runToolContract(searchOpeningsTool, { limit: 1 }));
    if (search.status === 'rejected') throw search.reason;
    const { next_cursor: foreign } = dataOf<{ next_cursor: string }>(search.value);
    expect(foreign).toBeDefined();
    expect(await failed({ topic: 'series', cursor: foreign })).toMatchObject(other);
  });

  it('that are blank count as none', async () => {
    expect(codesOf(await list({ topic: 'grades', limit: 1, cursor: ' ' }))).toEqual(['GS 1-4']);
  });
});

describe('errors', () => {
  const declared = listReferenceTool.errors ?? [];
  const recoveryOf = (reason: string) => declared.find((one) => one.reason === reason)?.recovery;

  it('invalid_cursor: comes before any list is read', async () => {
    expect(await failed({ topic: 'agencies', cursor: 'abc' })).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message: 'This cursor cannot be read.',
      data: {
        reason: 'invalid_cursor',
        retryable: false,
        recovery: { hint: recoveryOf('invalid_cursor') },
      },
    });
    expect(codeLists.requests).toEqual([]);
  });

  it.each([
    ['agencies', 'agencies'],
    ['series', 'series'],
    ['pay_plans', 'pay plans'],
  ])('upstream_unavailable: %s never came', async (topic, words) => {
    codeLists.instead = () => silence;
    expect(await failed({ topic })).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: `USAJOBS did not send its list of ${words} in time.`,
      data: {
        reason: 'upstream_unavailable',
        retryable: true,
        recovery: { hint: recoveryOf('upstream_unavailable') },
      },
    });
    expect(Date.now() - NOON).toBe(50 * SECOND);
  });

  it('upstream_unavailable: USAJOBS is down', async () => {
    codeLists.instead = () => apologyPage(503);
    expect(await failed({ topic: 'series', filter: 'nurse' })).toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
      message: 'USAJOBS answered with HTTP 503 (failed after 3 attempts).',
      data: {
        reason: 'upstream_unavailable',
        retryable: true,
        recovery: { hint: recoveryOf('upstream_unavailable') },
      },
    });
  });

  it('upstream_unavailable: USAJOBS refuses, and would again', async () => {
    codeLists.instead = () => text('No', { status: 404 });
    expect(await failed({ topic: 'series' })).toMatchObject({
      message: 'USAJOBS answered with HTTP 404.',
      data: { reason: 'upstream_unavailable', retryable: false },
    });
    expect(codeLists.requests).toHaveLength(1);
  });

  it('are all raised', () => {
    expect(declared.map(({ reason }) => reason).sort()).toEqual([
      'invalid_cursor',
      'unknown_agency',
      'upstream_unavailable',
    ]);
  });

  it('leave the topics that the recovery names, and the next call that works', async () => {
    codeLists.instead = () => text('No', { status: 404 });
    for (const topic of CODE_LIST_TOPICS) await failed({ topic });

    const named = TOPICS.filter((topic) => recoveryOf('upstream_unavailable')?.includes(topic));
    expect(named).toEqual(['hiring_paths', 'grades', 'statuses']);
    for (const topic of named) expect((await list({ topic })).totalCount).toBeGreaterThan(0);

    codeLists.instead = (name) => json(codeListBody(ENTRIES[name]));
    for (const topic of CODE_LIST_TOPICS) {
      expect((await list({ topic })).totalCount).toBeGreaterThan(0);
    }
  });

  it('do not meet a caller while there is an old list', async () => {
    await list({ topic: 'series' });
    vi.setSystemTime(NOON + 30 * HOUR);
    codeLists.instead = () => silence;
    expect(await list({ topic: 'series', filter: '1360' })).toMatchObject({
      entries: [{ code: '1360' }],
      retrieved_at: '2026-12-22T17:00:00.001Z',
    });
  });

  it('are none of a caller that cancels, who is told that it did', async () => {
    codeLists.latency = 8 * SECOND;
    const owner = new AbortController();
    const running = track(
      runToolContract(
        listReferenceTool,
        { topic: 'agencies' },
        { context: { signal: owner.signal } },
      ),
    );
    await advance(3 * SECOND);
    expect(running.result).toBeUndefined();
    owner.abort(new Error('Changed my mind'));
    await advance(1);

    if (running.result?.status !== 'fulfilled') throw new Error('Still running');
    expect(errorIn(running.result.value)).toMatchObject({
      code: JsonRpcErrorCode.RequestCancelled,
      message: expect.stringContaining('Changed my mind'),
    });

    // The list it no longer waits for is there for the next caller.
    await advance(5 * SECOND);
    expect((await list({ topic: 'agencies' })).totalCount).toBe(13);
    expect(codeLists.requests).toHaveLength(1);
  });
});

describe('related_series from open job titles', () => {
  const withTitle = (positionTitle: string, ...seriesCodes: string[]) => ({
    positionTitle,
    ...inSeries(...seriesCodes),
  });

  it('finds series from open job titles when no series name matches, on both surfaces', async () => {
    await hold(
      open(
        withTitle('Wildland Firefighter', '0303'),
        withTitle('Structural Firefighter', '0303'),
        withTitle('Firefighter Pilot', '1360'),
        withTitle('Clerk', '0303'),
        withTitle('Ocean Scientist', '1360'),
        withTitle('Ocean Scientist', '1360'),
      ),
    );
    const beforeArchive = archive.requests.length;

    const result = await call({ topic: 'series', filter: 'firefighter' });
    const data = dataOf<Data>(result);

    expect(data.entries).toEqual([]);
    expect(data.totalCount).toBe(0);
    expect(data.counts_as_of).toBe('2026-12-22T17:00:00.000Z');
    expect(data.related_series).toEqual([
      {
        code: '0303',
        name: 'Miscellaneous Clerk And Assistant',
        matches: 2,
        openings: 3,
      },
      {
        code: '1360',
        name: 'Oceanography',
        matches: 1,
        openings: 3,
      },
    ]);
    expect(data.notice).toBe(
      'No series name matches, so entries is empty; related_series lists the series of open jobs whose titles match.',
    );
    const written = plainText(result);
    expect(written).toContain('No entries.');
    expect(written).toContain('**Related series (from open job titles)**');
    expect(written).toContain(
      '- **0303** Miscellaneous Clerk And Assistant · title matches: 2 · open announcements: 3',
    );
    expect(written).toContain('- **1360** Oceanography · title matches: 1 · open announcements: 3');
    expect(archive.requests).toHaveLength(beforeArchive);
  });

  it('retains codes already in entries and emits the title notice when both match', async () => {
    await hold(
      open(
        withTitle('Registered Nurse', '0610'),
        withTitle('Registered Nurse', '0610'),
        withTitle('Clinical Nurse Coordinator', '0303'),
        withTitle('Nurse Practitioner', '0610'),
      ),
    );

    const result = await call({ topic: 'series', filter: 'nurse' });
    const data = dataOf<Data>(result);

    expect(codesOf(data)).toEqual(['0605', '0610', '0620']);
    expect(data.related_series).toEqual([
      { code: '0610', name: 'Nurse', matches: 3, openings: 3 },
      { code: '0303', name: 'Miscellaneous Clerk And Assistant', matches: 1, openings: 1 },
    ]);
    expect(data.notice).toBe('related_series lists the series of open jobs whose titles match.');
    const written = plainText(result);
    expect(written).toContain('- **0610** Nurse · open announcements: 3');
    expect(written).toContain('- **0610** Nurse · title matches: 3 · open announcements: 3');
  });

  it('orders ties by code ascending, caps at 10, and omits name when absent from the list', async () => {
    const extraSeries = Array.from({ length: 11 }, (_, i) =>
      code({ Code: String(4001 + i), Value: `Trade ${i}` }),
    );
    codeLists.instead = () => json(codeListBody([...ENTRIES.occupationalseries, ...extraSeries]));
    await hold(
      open(
        withTitle('Cyber Lead', '4010'),
        withTitle('Cyber Lead', '4010'),
        ...Array.from({ length: 9 }, (_, i) => withTitle('Cyber Analyst', String(4001 + i))),
        withTitle('Cyber Analyst', '4011'),
        // Series code absent from the loaded code list, tied at 2 matches so it lands in top 10.
        withTitle('Cyber Specialist', '8888'),
        withTitle('Cyber Engineer', '8888'),
      ),
    );

    const data = await list({ topic: 'series', filter: 'cyber' });
    expect(data.related_series).toHaveLength(10);
    expect(data.related_series?.map(({ code: one, matches }) => [one, matches])).toEqual([
      ['4010', 2],
      ['8888', 2],
      ['4001', 1],
      ['4002', 1],
      ['4003', 1],
      ['4004', 1],
      ['4005', 1],
      ['4006', 1],
      ['4007', 1],
      ['4008', 1],
    ]);
    expect(data.related_series?.[1]).toEqual({ code: '8888', matches: 2, openings: 2 });
    expect(data.related_series?.[1]).not.toHaveProperty('name');
  });

  it('escapes Markdown in related_series names on content[] while keeping raw structuredContent', async () => {
    const label = 'Fire *Ops* [a](b) `x` _y_';
    codeLists.instead = () => json(codeListBody([code({ Code: '0081', Value: label })]));
    await hold(open(withTitle('Firefighter', '0081')));

    const result = await call({ topic: 'series', filter: 'firefighter' });
    expect(dataOf<Data>(result).related_series).toEqual([
      { code: '0081', name: label, matches: 1, openings: 1 },
    ]);
    expect(plainText(result)).toContain(
      `- **0081** ${label} · title matches: 1 · open announcements: 1`,
    );
    const raw = result.content.map((part) => (part.type === 'text' ? part.text : '')).join('');
    for (const markup of ['*Ops*', '[a](', '`x`', '_y_']) {
      expect(raw).not.toContain(` ${markup}`);
    }
  });

  it.each([
    ['unfiltered', undefined],
    ['blank', '   '],
    ['punctuation-only', '***'],
    ['series code', '2210'],
    ['pay-plan-prefixed code', 'GS-2210'],
    ['code with name', '0343 Management And Program Analysis'],
    ['series group', '0600'],
    ['grade text GS-12', 'GS-12'],
    ['grade number 12', '12'],
    ['grade range', 'GS-11 to GS-13'],
  ])('omits related_series for %s filter (%o)', async (_, filter) => {
    await hold(
      open(
        withTitle('IT Specialist 2210 GS-2210 GS-12 grade 12', '2210'),
        withTitle('Program Analyst 0343 GS-11 to GS-13', '0343'),
        withTitle('Nurse 0600', '0610'),
      ),
    );

    const data = await list({ topic: 'series', filter });
    expect(data).not.toHaveProperty('related_series');
    expect(data.notice ?? '').not.toContain('related_series');
    expect(data.notice ?? '').not.toContain('open job titles');
  });

  it.each(TOPICS.filter((topic) => topic !== 'series'))(
    'omits related_series for topic %s',
    async (topic) => {
      await hold(open(withTitle('Firefighter', '0303')));
      const data = await list({ topic, filter: 'firefighter' });
      expect(data).not.toHaveProperty('related_series');
    },
  );

  it('omits related_series and its notice on page 2+', async () => {
    await hold(open(withTitle('Registered Nurse', '0610'), withTitle('Nurse Aide', '0620')));

    const first = await list({ topic: 'series', filter: 'nurse', limit: 1 });
    expect(first.related_series).toHaveLength(2);
    expect(first.notice).toBe('related_series lists the series of open jobs whose titles match.');

    const second = await list({
      topic: 'series',
      filter: 'nurse',
      limit: 1,
      cursor: first.next_cursor,
    });
    expect(second).not.toHaveProperty('related_series');
    expect(second).not.toHaveProperty('notice');
  });

  it('never starts a snapshot load when unloaded, and notices for empty and non-empty entries', async () => {
    archive.records = open(withTitle('Wildland Firefighter', '0303'));

    const empty = await list({ topic: 'series', filter: 'firefighter' });
    expect(empty.entries).toEqual([]);
    expect(empty).not.toHaveProperty('related_series');
    expect(empty.notice).toBe(
      'No series entry matches. No recent listing is loaded to check open job titles; use keywords in usajobs_search_openings instead.',
    );

    const matched = await list({ topic: 'series', filter: 'nurse' });
    expect(codesOf(matched)).toEqual(['0605', '0610', '0620']);
    expect(matched).not.toHaveProperty('related_series');
    expect(matched.notice).toBe(
      'No recent listing is loaded to check open job titles; use keywords in usajobs_search_openings to find series used for this title.',
    );

    await advance(10 * SECOND);
    expect(archive.requests).toEqual([]);
  });

  it('handles zero title matches with a loaded listing for empty vs non-empty entries', async () => {
    await hold(open(withTitle('Clerk', '0303')));

    const empty = await list({ topic: 'series', filter: 'zebraxyz' });
    expect(empty.entries).toEqual([]);
    expect(empty).not.toHaveProperty('related_series');
    expect(empty.notice).toBe(
      'No series entry or open job title matches. Try the start of one word, keywords in usajobs_search_openings, or omit filter to list them all.',
    );

    const matched = await list({ topic: 'series', filter: 'oceanography' });
    expect(codesOf(matched)).toEqual(['1360']);
    expect(matched).not.toHaveProperty('related_series');
    expect(matched).not.toHaveProperty('notice');
  });
});

it('names no tool that a deployment can turn off, on any page', async () => {
  await hold(open({}));
  const written: string[] = [];
  for (const topic of TOPICS) {
    written.push(plainText(await call({ topic, limit: 1000 })));
    written.push(plainText(await call({ topic, filter: 'zebra' })));
  }
  expect([...new Set(written.join('\n').match(/usajobs_\w+/g))].sort()).toEqual([
    'usajobs_search_history',
    'usajobs_search_openings',
  ]);
});

it('advertises one flat object that needs only the topic', () => {
  const schema = z.toJSONSchema(listReferenceTool.input, { io: 'input' });
  expect(schema.type).toBe('object');
  expect(schema.required).toEqual(['topic']);
  expect(schema.properties?.topic).toMatchObject({ type: 'string', enum: [...TOPICS] });
  expect(schema.properties?.parent).toMatchObject({ type: 'string', maxLength: 200 });
  expect(schema.properties?.limit).toMatchObject({ type: 'integer', minimum: 1, default: 25 });
  expect(schema.properties?.limit).not.toHaveProperty('maximum');
});
