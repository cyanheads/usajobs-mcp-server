/**
 * @fileoverview Tests for the codes in the filters of a call: which lists they need, values that
 * hold several, how often a list is looked through, grades that name their pay plan, groups of
 * agencies, what a miss carries, and how the result reads.
 * @module tests/tools/shared/filter-codes.test
 */

import { createFail } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, type McpError } from '@cyanheads/mcp-ts-core/errors';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchHistoryTool } from '@/mcp-server/tools/definitions/search-history.tool.js';
import {
  byParameter,
  type CodeInputs,
  explainFiledApart,
  type FilterCodeOptions,
  resolveFilterCodes,
  typedGrades,
} from '@/mcp-server/tools/shared/filter-codes.js';
import { getOpeningsSnapshot } from '@/services/openings/openings-snapshot.js';
import * as resolvers from '@/services/reference/resolve.js';
import { US_STATES } from '@/services/reference/us-states.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { inSeries } from '../../helpers/announcements.js';
import { SECOND } from '../../helpers/openings.js';
import { AGENCIES, SERIES, useServices } from '../../helpers/services.js';
import { json, silence, text } from '../../helpers/upstream.js';
import {
  type CodeRecord,
  code,
  codeListBody,
  sparseAnnouncement,
} from '../../helpers/usajobs-records.js';

// The real ones, which also keep a record of what they were asked.
vi.mock('@/services/reference/resolve.js', { spy: true });

const { advance, archive, codeLists, hold, settle } = useServices();

const deadlines: Deadline[] = [];
afterEach(() => {
  for (const deadline of deadlines.splice(0)) deadline[Symbol.dispose]();
});

/** The options a tool gives, with the errors that history declares. */
function options(owner = new AbortController()): FilterCodeOptions {
  const deadline = new Deadline(owner.signal);
  deadlines.push(deadline);
  return { deadline, fail: createFail(searchHistoryTool.errors ?? []) };
}

async function resolve(inputs: CodeInputs, more: Partial<FilterCodeOptions> = {}) {
  const result = await settle(resolveFilterCodes(inputs, { ...options(), ...more }));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}
async function missed(inputs: CodeInputs, more: Partial<FilterCodeOptions> = {}) {
  const result = await settle(resolveFilterCodes(inputs, { ...options(), ...more }));
  if (result.status === 'fulfilled') throw new Error('Expected an error');
  return result.reason as McpError;
}

const codesIn = (entries: readonly { readonly code: string }[] = []) =>
  entries.map((entry) => entry.code);

/** Adds entries to the lists of `useServices()`. */
function add(list: 'agencysubelements' | 'occupationalseries', ...entries: CodeRecord[]) {
  const usual = { agencysubelements: AGENCIES, occupationalseries: SERIES }[list];
  codeLists.instead = (name) =>
    name === list ? json(codeListBody([...usual, ...entries])) : undefined;
}

describe('the lists', () => {
  it.each<[CodeInputs, (typeof codeLists.requests)[number][]]>([
    [{}, []],
    [{ states: ['OR'] }, []],
    [{ series: ['1360'] }, ['occupationalseries']],
    [{ agencies: ['BIT'] }, ['agencysubelements']],
    [{ current_agency: 'BIT' }, ['agencysubelements']],
    [{ agencies: ['BIT'], current_agency: 'HLA' }, ['agencysubelements']],
    [{ pay_plan: 'WG' }, ['payplans']],
    [{ grade_max: 'WG-10' }, ['payplans']],
    // GS is known without its list, and so is a grade that names no plan.
    [{ pay_plan: 'gs', grade_min: 'GS-9', grade_max: '12' }, []],
    [{ grade_min: '9' }, []],
  ])('are read only if they are needed: %o', async (inputs, requests) => {
    await resolve(inputs);
    expect(codeLists.requests).toEqual(requests);
  });

  it('are read at once when several are needed', async () => {
    codeLists.latency = 5 * SECOND;
    const started = Date.now();
    await resolve({ agencies: ['BIT'], series: ['1360'], pay_plan: 'WG' });
    expect(codeLists.requests).toHaveLength(3);
    // One after another they would take fifteen.
    expect(Date.now() - started).toBeLessThan(6 * SECOND);
  });

  it('are not read for a state that does not exist', async () => {
    const error = await missed({ states: ['Ontario'], series: ['zebra'], agencies: ['zebra'] });
    expect(error.data?.reason).toBe('unknown_state');
    expect(codeLists.requests).toEqual([]);
  });

  it('never load the listing of open announcements', async () => {
    await missed({ series: ['zebra'] });
    await advance(10 * SECOND);
    expect(archive.requests).toEqual([]);
  });
});

describe('a value', () => {
  it.each([
    [['2210, 1550'], ['2210', '1550']],
    [['2210,1550,'], ['2210', '1550']],
    [[' , 2210 ,, nurse '], ['2210', '0610']],
    [
      ['1360', '2210, 1360', 'oceanography'],
      ['1360', '2210'],
    ],
    [['303'], ['0303']],
  ])('%o holds the series %o', async (series, codes) => {
    expect(codesIn((await resolve({ series })).series)).toEqual(codes);
  });

  it('is a name with commas before it is several', async () => {
    add(
      'agencysubelements',
      code({ Code: 'QXCM', Value: 'BIT, HLA', ParentCode: 'QX' }),
      code({ Code: 'QXFW', Value: 'Fish, Lamps, and Tides Office', ParentCode: 'QX' }),
    );
    expect(codesIn((await resolve({ agencies: ['BIT, HLA'] })).agencies)).toEqual(['QXCM']);
    expect(codesIn((await resolve({ agencies: ['HLA, BIT'] })).agencies)).toEqual(['QXHB', 'QXTB']);
    expect(
      codesIn((await resolve({ agencies: ['fish, lamps, and tides office'] })).agencies),
    ).toEqual(['QXFW']);
  });

  it.each([
    [['Washington, DC'], ['DC']],
    [['Washington, D.C.'], ['DC']],
    [['Washington, Oregon'], ['WA', 'OR']],
    [
      ['OR', 'oregon', 'WA, OR'],
      ['OR', 'WA'],
    ],
  ])('%o holds the states %o', async (states, codes) => {
    expect(codesIn((await resolve({ states })).states)).toEqual(codes);
  });

  it('is reported whole when one of its parts is unknown', async () => {
    const { data, message } = await missed({ series: ['1360', '2210, 9999'] });
    expect(message).toMatch(/^No series matches "2210, 9999"\. Closest: 2210 Information/);
    expect(data).toMatchObject({ reason: 'unknown_series', input: '2210, 9999' });
  });

  it('is the one reported that comes first', async () => {
    const error = await missed({ series: ['1360', 'zebra', 'giraffe'] });
    expect(error.data?.input).toBe('zebra');
  });
});

describe('a list', () => {
  /** Everything that was looked up by what a caller typed, in order. */
  const lookedUp = () =>
    Object.values(resolvers)
      .filter((resolver) => vi.isMockFunction(resolver))
      .flatMap(({ mock }) => mock.calls.map(([typed]) => typed))
      .filter((typed) => typeof typed === 'string')
      .map((typed) => typed.trim());

  /** Holds one opening, and counts how often its title is read to suggest a series. */
  async function countSuggesting(): Promise<() => number> {
    await hold([sparseAnnouncement(inSeries('1360'))]);
    const snapshot = getOpeningsSnapshot();
    const listing = await snapshot.peek();
    if (!listing) throw new Error('Expected a listing');
    let count = 0;
    const rows = listing.rows.map((row) => ({
      ...row,
      get searchText() {
        count++;
        return row.searchText;
      },
    }));
    vi.spyOn(snapshot, 'peek').mockResolvedValue({ ...listing, rows });
    return () => count;
  }

  it('has each of its values looked up once, however often it comes', async () => {
    vi.clearAllMocks();
    const { agencies, series, states } = await resolve({
      agencies: ['BIT', 'BIT', 'BIT, HLA', 'HLA,BIT', 'BIT, HLA'],
      series: ['2210, 0610', 'nurse', '2210,0610', '2210', '2210, 0610'],
      states: ['OR', 'OR', 'Ohio, OR'],
    });

    expect([agencies, series, states].map(codesIn)).toEqual([
      ['QXTB', 'QXHB'],
      ['2210', '0610'],
      ['OR', 'OH'],
    ]);
    const values = lookedUp();
    expect(values).toEqual([...new Set(values)]);
    expect(values).toEqual(expect.arrayContaining(['BIT', 'HLA', '2210', '0610', 'OR', 'Ohio']));
  });

  it('has nothing suggested for values that are known by their parts', async () => {
    const suggested = await countSuggesting();
    const { series } = await resolve({ series: ['1360, 2210', '0610,nurse', ' , 2210 ,'] });
    expect(codesIn(series)).toEqual(['1360', '2210', '0610']);
    expect(suggested()).toBe(0);
  });

  it('has suggestions made once, for the value that ends the call', async () => {
    const suggested = await countSuggesting();
    const { data, message } = await missed({
      series: ['1360, 2210', '2210, tide clerk', 'zebra', '2210, 9999'],
    });
    expect(message).toMatch(/^No series matches "2210, tide clerk"\. Closest: 2210 Inf/);
    expect(data?.input).toBe('2210, tide clerk');
    expect(suggested()).toBe(1);
  });

  it('has nothing suggested when another input ends the call', async () => {
    const suggested = await countSuggesting();
    // Read here already, so that both lists are at hand when the call comes.
    await resolve({ agencies: ['BIT'], series: ['1360'] });
    const { data } = await missed({ agencies: ['zebra'], series: ['tide clerk'] });
    expect(data?.reason).toBe('unknown_agency');
    expect(suggested()).toBe(0);
  });

  it('takes every state and territory, one by one or in one value', async () => {
    const all = US_STATES.map(({ code }) => code);
    expect(codesIn((await resolve({ states: all })).states)).toEqual(all);
    expect(codesIn((await resolve({ states: [all.join(', ')] })).states)).toEqual(all);
  });

  describe('of values that hold several', () => {
    /** Series that are only here to be many: `9000` and on. */
    const many = (count: number) => Array.from({ length: count }, (_, index) => `${9000 + index}`);
    const joined = (codes: string[]) =>
      Array.from({ length: Math.ceil(codes.length / 20) }, (_, at) =>
        codes.slice(20 * at, 20 * (at + 1)).join(','),
      );
    beforeEach(() => {
      const entries = many(90).map((Code) => code({ Code, Value: `Kite Making ${Code}` }));
      add('occupationalseries', ...entries);
    });

    it('comes to 60 entries at most, each counted once', async () => {
      const codes = many(60);
      const { series } = await resolve({ series: [...joined(codes), '9000, 9001', '9059'] });
      expect(codesIn(series)).toEqual(codes);
    });

    it('is refused with more', async () => {
      expect(await missed({ series: joined(many(61)) })).toMatchObject({
        code: JsonRpcErrorCode.ValidationError,
        message:
          'series names more than 60 entries once its values are split at their commas. A list takes at most 60.',
        data: { reason: 'too_many_values' },
      });
    });
  });
});

describe('a miss', () => {
  it('has the candidates as data and in the message', async () => {
    const error = await missed({ agencies: ['OII'] });
    expect(error).toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
      message:
        '"OII" names 2 agencies: QXIG Office of Invented Inspections (Department of Invented Affairs); ZPIG Office of Invented Inspections (Pretend Postal Board).',
      data: {
        reason: 'unknown_agency',
        input: 'OII',
        candidate_count: 2,
        candidates: [
          {
            code: 'QXIG',
            label: 'Office of Invented Inspections',
            parent: 'Department of Invented Affairs',
          },
          { code: 'ZPIG', label: 'Office of Invented Inspections', parent: 'Pretend Postal Board' },
        ],
      },
    });
  });

  it('says how many candidates there are beyond the ten it has', async () => {
    const kites = Array.from({ length: 12 }, (_, index) =>
      code({ Code: `90${10 + index}`, Value: 'Kite Making' }),
    );
    add('occupationalseries', ...kites);
    const { data, message } = await missed({ series: ['kite making'] });
    expect(data).toMatchObject({ candidate_count: 12 });
    expect(data?.candidates).toHaveLength(10);
    expect(message).toMatch(/^"kite making" names 12 series: 9010 .*; 9019 .*; and 2 more\.$/);
  });

  it('suggests the series of open jobs by their titles, if they are at hand', async () => {
    const inputs = { series: ['tide clerk'] };
    expect((await missed(inputs)).data?.candidates).toMatchObject([{ code: '0303' }]);

    await hold(
      [1, 2].map((usajobsControlNumber) =>
        sparseAnnouncement({ usajobsControlNumber, ...inSeries('1360') }),
      ),
    );
    expect((await missed(inputs)).data?.candidates).toMatchObject([
      { code: '1360' },
      { code: '0303' },
    ]);
  });

  it.each<[CodeInputs, string]>([
    [{ agencies: ['zebra'] }, 'unknown_agency'],
    [{ current_agency: 'zebra' }, 'unknown_agency'],
    [{ series: ['zebra'] }, 'unknown_series'],
    [{ states: ['zebra'] }, 'unknown_state'],
    [{ pay_plan: 'zebra' }, 'unknown_pay_plan'],
    [{ pay_plan: 'General Schedule' }, 'unknown_pay_plan'],
    [{ pay_plan: 'WG-10' }, 'unknown_pay_plan'],
    [{ grade_min: 'QQ-3' }, 'unknown_pay_plan'],
  ])('of %o is %s', async (inputs, reason) => {
    expect((await missed(inputs)).data?.reason).toBe(reason);
  });
});

describe('grades', () => {
  const WG = { code: 'WG', label: 'Nonsupervisory Pay Schedules - Federal Wage System' };

  it.each<[CodeInputs, object]>([
    [{ grade_min: '12' }, { gradeMin: '12', payPlan: undefined }],
    [{ grade_min: 'gs-9' }, { gradeMin: '9', payPlan: { code: 'GS' } }],
    [{ grade_max: 'GS12' }, { gradeMax: '12', gradeMin: undefined, payPlan: { code: 'GS' } }],
    [{ grade_min: 'WG-10' }, { gradeMin: '10', payPlan: WG }],
    [
      { grade_min: '5', grade_max: 'WG 10' },
      { gradeMin: '5', gradeMax: '10', payPlan: WG },
    ],
    [
      { pay_plan: 'wg', grade_min: 'WG-10' },
      { gradeMin: '10', payPlan: WG },
    ],
    [
      { pay_plan: `WG ${WG.label}`, grade_max: '3' },
      { gradeMax: '3', payPlan: WG },
    ],
    [{ pay_plan: 'WG' }, { gradeMin: undefined, gradeMax: undefined, payPlan: WG }],
    // The higher one first, by number and not by text.
    [
      { grade_min: '13', grade_max: '9' },
      { gradeMin: '9', gradeMax: '13' },
    ],
    [
      { grade_min: 'WG-10', grade_max: 'WG-9' },
      { gradeMin: '9', gradeMax: '10', payPlan: WG },
    ],
    [
      { grade_min: '9', grade_max: '09' },
      { gradeMin: '9', gradeMax: '09' },
    ],
    // These can't be put in order, so they stay as they are.
    [
      { grade_min: 'B', grade_max: '3' },
      { gradeMin: 'B', gradeMax: '3' },
    ],
    [
      { grade_min: 'C', grade_max: 'A' },
      { gradeMin: 'A', gradeMax: 'C' },
    ],
  ])('of %o are read as %o', async (inputs, grades) => {
    expect(await resolve(inputs)).toMatchObject(grades);
  });

  it.each<[CodeInputs, string]>([
    [{ pay_plan: 'GS', grade_min: 'WG-10' }, 'GS, WG'],
    [{ pay_plan: 'WG', grade_max: 'GS-5' }, 'WG, GS'],
    [{ grade_min: 'WG-10', grade_max: 'WS-12' }, 'WG, WS'],
    [{ pay_plan: 'WG', grade_min: 'WG-1', grade_max: 'WS-2' }, 'WG, WS'],
    [{ pay_plan: 'GS', grade_min: 'WG-1', grade_max: 'WS-2' }, 'GS, WG, WS'],
  ])('in more than one pay plan are refused: %o', async (inputs, plans) => {
    expect(await missed(inputs)).toMatchObject({
      message: `This call names more than one pay plan: ${plans}. Grades compare only within one.`,
      data: { reason: 'mixed_pay_plans' },
    });
  });
});

describe('a group of agencies', () => {
  it('stands for the announcements that name it as their department', async () => {
    const { agencies } = await resolve({ agencies: ['OT', 'KSB', 'QX', 'QX00'] });
    expect(agencies?.map(({ target }) => target)).toEqual([
      { departmentName: 'Other Agencies and Independent Organizations' },
      // A member has a department code of its own.
      { departmentCode: 'KS' },
      { departmentCode: 'QX' },
      { agencyCode: 'QX00', parent: 'QX' },
    ]);
  });

  /** A second member, and one that is no more. */
  const members = [
    code({ Code: 'LH00', Value: 'Lighthouse Commission', ParentCode: 'OT' }),
    code({ Code: 'WO00', Value: 'Whale Oil Board', ParentCode: 'OT', IsDisabled: 'Yes' }),
  ];

  it.each(['OT', 'ot', 'Other Agencies and Independent Organizations'])(
    'is refused where only one can be asked for, and its members are offered: %s',
    async (typed) => {
      add('agencysubelements', ...members);
      expect(await missed({ agencies: ['BIT', typed] }, { refuseGroups: true })).toMatchObject({
        message: `"${typed}" names 2 agencies: KS00 Kite Safety Board; LH00 Lighthouse Commission.`,
        data: {
          reason: 'unknown_agency',
          input: typed,
          candidate_count: 2,
          candidates: [
            { code: 'KS00', label: 'Kite Safety Board' },
            { code: 'LH00', label: 'Lighthouse Commission' },
          ],
        },
      });
    },
  );

  // The recovery says to pass a code from the candidates, so each of them has to work.
  it.each(['Independent Organizations', 'OT, BIT'])(
    'is not among the candidates where it is refused: %s',
    async (typed) => {
      add('agencysubelements', ...members);
      const { data } = await missed({ agencies: [typed] }, { refuseGroups: true });
      const candidates = data?.candidates as { code: string }[];
      expect(candidates.length).toBeGreaterThan(0);
      expect(codesIn(candidates)).not.toContain('OT');
    },
  );

  it('is not a department, which can be asked for', async () => {
    const { agencies } = await resolve({ agencies: ['QX', 'DOD'] }, { refuseGroups: true });
    expect(codesIn(agencies)).toEqual(['QX', 'DD']);
  });
});

describe('what the inputs came to, by parameter', () => {
  it('has codes to tell queries apart, and names to read', async () => {
    const { bare, named } = byParameter(
      await resolve({
        agencies: ['BIT'],
        current_agency: 'HLA',
        series: ['nurse', '2210'],
        states: ['or'],
        grade_min: 'WG-10',
        grade_max: '5',
      }),
    );
    expect(bare).toEqual({
      agencies: ['QXTB'],
      current_agency: 'QXHB',
      series: ['0610', '2210'],
      states: ['Oregon'],
      pay_plan: 'WG',
      grade_min: '5',
      grade_max: '10',
    });
    expect(named).toEqual({
      agencies: ['QXTB Bureau of Imaginary Tides'],
      current_agency: 'QXHB Harbor Lights Administration',
      series: ['0610 Nurse', '2210 Information Technology Management'],
      states: ['OR Oregon'],
      pay_plan: 'WG Nonsupervisory Pay Schedules - Federal Wage System',
      grade_min: '5',
      grade_max: '10',
    });
  });

  it.each<[CodeInputs, string | undefined]>([
    [{}, undefined],
    [{ grade_max: '9' }, 'GS'],
    [{ grade_min: 'GS-9' }, 'GS'],
    [{ pay_plan: 'GS' }, 'GS'],
  ])('has the pay plan that %o is in: %s', async (inputs, plan) => {
    const { bare, named } = byParameter(await resolve(inputs));
    expect(bare.pay_plan).toBe(plan);
    expect(named.pay_plan).toBe(plan);
  });
});

describe('the grades for the filters', () => {
  it('are what was typed, with the plan only if it was typed as one', async () => {
    const typed = { grade_min: 'WG-10', grade_max: '5' };
    expect(typedGrades(typed, await resolve(typed))).toEqual({ ...typed, pay_plan: undefined });

    const withPlan = { grade_min: '09', pay_plan: 'wg' };
    expect(typedGrades(withPlan, await resolve(withPlan))).toEqual({
      grade_min: '09',
      grade_max: undefined,
      pay_plan: 'WG',
    });
  });
});

describe('a call that names Defense', () => {
  const ALL = 'Army (AR), Navy (NV), and Air Force (AF) are filed as separate departments';

  it.each<[string, CodeInputs, string[]]>([
    ['alone', { agencies: ['DOD'] }, [`${ALL}; add them to include their jobs.`]],
    [
      'with one of the three',
      { agencies: ['DD', 'NV'] },
      [
        'Army (AR) and Air Force (AF) are filed as separate departments; add them to include their jobs.',
      ],
    ],
    [
      'with two of them',
      { agencies: ['AR', 'DD', 'NV'] },
      ['Air Force (AF) is filed as a separate department; add it to include its jobs.'],
    ],
    ['with all three', { agencies: ['DD, AR, NV, AF'] }, []],
    [
      'as the employer',
      { current_agency: 'DD' },
      [`${ALL}; for an employee of one of them, pass that one as current_agency.`],
    ],
    ['not at all', { agencies: ['AR', 'QX'], current_agency: 'NV' }, []],
  ])('%s is told what is missing', async (_, inputs, sentences) => {
    expect(explainFiledApart(await resolve(inputs))).toEqual(sentences);
  });

  it('twice is told both', async () => {
    const inputs = { agencies: ['DD'], current_agency: 'DD' };
    expect(explainFiledApart(await resolve(inputs))).toHaveLength(2);
  });
});

describe('a call that names an agency with jobs under another code', () => {
  beforeEach(() => {
    const agency = (Code: string, Value: string, ParentCode: string) =>
      code({ Code, Value, ParentCode });
    add(
      'agencysubelements',
      agency('DD60', 'Defense Health Agency', 'DD'),
      agency('DD83', 'Military Treatment Facilities under DHA', 'DD'),
      agency('AF34', 'Air National Guard', 'AF'),
      agency('AFNG', 'Air National Guard Units', 'AF'),
      agency('ARBA', 'Army Installation Management Command', 'AR'),
      agency('ARXA', 'United States Army Installation Management Command', 'AR'),
    );
  });

  it.each<[string, CodeInputs, string[]]>([
    [
      'by its name',
      { agencies: ['Defense Health Agency'] },
      [
        'Military Treatment Facilities under DHA (DD83) is filed as a separate agency; add it to include its jobs.',
      ],
    ],
    [
      'for each it names',
      { agencies: ['Air National Guard', 'Army Installation Management Command'] },
      [
        'Air National Guard Units (AFNG) is filed as a separate agency; add it to include its jobs.',
        'United States Army Installation Management Command (ARXA) is filed as a separate agency; add it to include its jobs.',
      ],
    ],
    [
      'as the employer',
      { current_agency: 'DD60' },
      [
        'Military Treatment Facilities under DHA (DD83) is filed as a separate agency; for an employee of it, pass that as current_agency.',
      ],
    ],
    ['with the other', { agencies: ['DD60', 'DD83'] }, []],
    ['with a department that covers the other', { agencies: ['AF', 'AF34'] }, []],
    ['as the other alone', { agencies: ['AFNG'], current_agency: 'DD83' }, []],
  ])('%s is told so', async (_, inputs, sentences) => {
    expect(explainFiledApart(await resolve(inputs))).toEqual(sentences);
  });
});

describe('a list that can not be had', () => {
  it('ends the call as an upstream failure', async () => {
    codeLists.instead = () => text('No', { status: 404 });
    expect((await missed({ series: ['1360'] })).data?.reason).toBe('upstream_unavailable');
    codeLists.instead = () => silence;
    expect(await missed({ pay_plan: 'WG' })).toMatchObject({
      message: 'USAJOBS did not send its list of pay plans in time.',
      data: { reason: 'upstream_unavailable' },
    });
  });

  it("ends it with the caller's own reason when it cancels", async () => {
    codeLists.instead = () => silence;
    const owner = new AbortController();
    const reason = new Error('Changed my mind');
    setTimeout(() => owner.abort(reason), 2 * SECOND);
    expect(await missed({ series: ['1360'], agencies: ['BIT'] }, options(owner))).toBe(reason);
  });
});
