/**
 * @fileoverview Tests for the resolvers: what each code, acronym, and name stands for, when
 * several entries answer to one name, what is offered for a miss and in which order, and how a
 * miss reads.
 * @module tests/services/reference/resolve.test
 */

import { describe, expect, it, vi } from 'vitest';
import { buildCodeList, type CodeEntry, type CodeList } from '@/services/reference/code-lists.js';
import {
  type CodeMiss,
  describeMiss,
  findByWords,
  type Resolution,
  resolveAgency,
  resolvePayPlan,
  resolveSeries,
  resolveState,
} from '@/services/reference/resolve.js';
import { seriesIn } from '@/services/reference/series-codes.js';
import { US_STATES } from '@/services/reference/us-states.js';

type Row = [code: string, label: string, more?: Partial<CodeEntry>];

/** A list as `CodeLists` would hold it. */
function listOf(...rows: Row[]): CodeList {
  return listFrom(rows.map(([code, label, more]) => ({ code, label, active: true, ...more })));
}

const listFrom = (entries: readonly CodeEntry[]) =>
  buildCodeList(entries, '2026-12-22T17:00:00.000Z');

const RETIRED = { active: false };

const AGENCIES = listOf(
  ['QX', 'Department of Invented Affairs', { acronym: 'DIVA' }],
  ['QX00', 'Invented Affairs Headquarters', { acronym: 'DIVA', parent: 'QX' }],
  ['QXHB', 'Harbor Lights Administration', { acronym: 'HLA', parent: 'QX' }],
  ['QXIG', 'Office of the Inspector General', { acronym: 'OIG', parent: 'QX' }],
  ['QXSL', 'Office of the Solicitor', { parent: 'QX' }],
  ['QXTB', 'Tides & Currents Bureau', { acronym: 'TCB', parent: 'QX' }],
  ['MM', 'Department of the Moon'],
  ['MMSL', 'Office of the Solicitor', { parent: 'MM' }],
  ['MMVL', "Veterans' Lighthouse Service", { parent: 'MM' }],
  ['OT', 'Other Agencies and Independent Organizations'],
  ['KS00', 'Kite Safety Board', { acronym: 'KSB', parent: 'OT' }],
  ['ZP00', 'U.S. Pretend Postal Board', { acronym: 'PPB', parent: 'OT' }],
  ['ZPIG', 'Office of Inspector General', { acronym: 'OIG', parent: 'ZP00' }],
  // Codes that newer ones have replaced, under the same acronym or name.
  ['KSOL', 'Kite Safety Commission', { ...RETIRED, acronym: 'KSB', parent: 'OT' }],
  ['QXOL', 'Moon', { ...RETIRED, acronym: 'HARBOR', parent: 'QX' }],
  ['QXOM', 'Harbor', { ...RETIRED, parent: 'QX' }],
  // Nothing newer goes by these.
  ['OLDA', 'Bureau of Whale Oil', { ...RETIRED, acronym: 'BWO', parent: 'QX' }],
  ['OLDB', 'Lamplighter Corps', { ...RETIRED, acronym: 'LC', parent: 'QX' }],
  ['OLDC', 'Lamplighter Corps', { ...RETIRED, acronym: 'LC', parent: 'MM' }],
);

const SERIES = listOf(
  ['0007', 'Lighthouse Keeping'],
  ['0343', 'Management And Program Analysis'],
  ['0560', 'Budget Analysis'],
  ['0561', 'Budget Clerical And Assistance'],
  ['0610', 'Nurse'],
  ['0620', 'Practical Nurse'],
  ['1360', 'Oceanography'],
  ['2210', 'Information Technology Management'],
  ['2221', 'Cybersecurity Invention', RETIRED],
  ['2230', 'Invented Cybersecurity Work'],
  ['2805', 'Electrician'],
  ['9940', 'Electrician'],
);

const PAY_PLANS = listOf(
  ['FG', 'Similar To The General Schedule'],
  ['GS', 'General Schedule'],
  ['WG', 'Nonsupervisory Pay Schedules--Federal Wage System'],
  ['WS', 'Supervisory Pay Schedules--Federal Wage System'],
  ['ZZ', 'Pay Under The Old Wage Rules', RETIRED],
);

/** The code an input resolves to. Fails with the miss, if it is one. */
function codeOf(resolution: Resolution<{ readonly code: string }>): string {
  if (!resolution.resolved) throw new Error(describeMiss(resolution));
  return resolution.entry.code;
}

function missOf(resolution: Resolution<unknown>): CodeMiss {
  if (resolution.resolved) throw new Error('Expected a miss');
  return resolution;
}
const offered = (resolution: Resolution<unknown>) =>
  missOf(resolution).candidates.map(({ code }) => code);

describe('an agency', () => {
  it.each([
    ['its code', 'QX', 'QX'],
    ['its code in lowercase', ' qxhb ', 'QXHB'],
    ['the two letters that the list has only with 00', 'ZP', 'ZP00'],
    ['those in lowercase', 'zp', 'ZP00'],
    ['its acronym', 'HLA', 'QXHB'],
    ['its acronym in another form', 'h.l.a.', 'QXHB'],
    ['an acronym that a department shares with its own office', 'DIVA', 'QX'],
    ['its name', 'Harbor Lights Administration', 'QXHB'],
    ['its name in capitals', 'HARBOR LIGHTS ADMINISTRATION', 'QXHB'],
    ['its name with "and" for "&"', 'Tides and Currents Bureau', 'QXTB'],
    ['its name with another apostrophe', 'Veterans\u{2019} Lighthouse Service', 'MMVL'],
    ['its name with none', 'veterans lighthouse service', 'MMVL'],
    ['a name no longer than what follows "Department of"', 'Invented Affairs', 'QX'],
    ['the same after "the"', 'Department of the Moon', 'MM'],
    ['a department without "the"', 'Department of Moon', 'MM'],
    ['a department after "the"', 'the Department of Invented Affairs', 'QX'],
    ['a department after "US"', 'US Department of Invented Affairs', 'QX'],
    ['a department after all of it', 'The United States Dept. of the Moon', 'MM'],
    ['a name without its "U.S."', 'Pretend Postal Board', 'ZP00'],
    ['a name with "United States"', 'United States Pretend Postal Board', 'ZP00'],
    ['its code and name', 'QX Department of Invented Affairs', 'QX'],
    ['those as a response prints them', 'QXTB Tides & Currents Bureau', 'QXTB'],
  ])('is found by %s', (_, input, code) => {
    expect(codeOf(resolveAgency(input, AGENCIES))).toBe(code);
  });

  it.each([
    ['its code', 'KSOL', 'KSOL'],
    ['its code and name', 'olda bureau of whale oil', 'OLDA'],
    ['an acronym no active one has', 'BWO', 'OLDA'],
    ['a name no active one has', 'Bureau of Whale Oil', 'OLDA'],
  ])('is found by %s when it is retired', (_, input, code) => {
    expect(codeOf(resolveAgency(input, AGENCIES))).toBe(code);
  });

  it('is the active one of two with the same acronym', () => {
    expect(codeOf(resolveAgency('KSB', AGENCIES))).toBe('KS00');
  });

  it('is the active one even when only the retired one has the name in full', () => {
    // "Moon" is short for the department, and all there is to the retired office's name.
    expect(codeOf(resolveAgency('Moon', AGENCIES))).toBe('MM');
  });

  it('is found by an acronym before a name', () => {
    expect(codeOf(resolveAgency('Harbor', AGENCIES))).toBe('QXOL');
  });

  it('is no single one when several share the acronym, and each is offered with its parent', () => {
    expect(resolveAgency('OIG', AGENCIES)).toEqual({
      resolved: false,
      kind: 'agency',
      input: 'OIG',
      ambiguous: true,
      total: 2,
      candidates: [
        {
          code: 'QXIG',
          label: 'Office of the Inspector General',
          parent: 'Department of Invented Affairs',
        },
        {
          code: 'ZPIG',
          label: 'Office of Inspector General',
          parent: 'U.S. Pretend Postal Board',
        },
      ],
    });
  });

  it('is no single one when several share the name', () => {
    expect(missOf(resolveAgency('office of the solicitor', AGENCIES))).toMatchObject({
      ambiguous: true,
      candidates: [{ code: 'MMSL' }, { code: 'QXSL' }],
    });
  });

  it('is offered retired only when every holder of the name is', () => {
    expect(missOf(resolveAgency('LC', AGENCIES))).toMatchObject({
      ambiguous: true,
      candidates: [{ code: 'OLDB' }, { code: 'OLDC' }],
    });
    // Every word is in the names of two retired ones, and a miss offers neither.
    expect(missOf(resolveAgency('Lamplighter', AGENCIES))).toMatchObject({
      ambiguous: false,
      candidates: [],
      total: 0,
    });
  });

  it('has a stranger no better than a miss', () => {
    expect(resolveAgency('zebra', AGENCIES)).toEqual({
      resolved: false,
      kind: 'agency',
      input: 'zebra',
      ambiguous: false,
      candidates: [],
      total: 0,
    });
  });
});

describe('a name', () => {
  /** The same list, and how often the names in it have been read since it was made. */
  function counted(...rows: Row[]) {
    let reads = 0;
    const entries = rows.map(([code, label, more]) => ({
      code,
      active: true,
      ...more,
      get label() {
        reads++;
        return label;
      },
    }));
    const list = listFrom(entries);
    reads = 0;
    return { list, reads: () => reads };
  }
  const crowd = Array.from({ length: 50 }, (_, index): Row => [`K${10 + index}`, `Shop ${index}`]);

  it.each<[string, string, (input: string, list: CodeList) => Resolution<CodeEntry>]>([
    ['an acronym', 'KITEX', resolveAgency],
    ['a name', 'Kite Museum', resolveAgency],
    ['a shortened name', 'the Dept. of Lanterns', resolveAgency],
    ['a name', 'Kite Museum', resolveSeries],
  ])('is found without going through the others, by %s: %s', (_, input, resolver) => {
    const { list, reads } = counted(
      ...crowd,
      ['ZZ01', 'Kite Museum', { acronym: 'KITEX' }],
      ['ZZ02', 'Department of Lanterns'],
    );
    expect(codeOf(resolver(input, list))).toMatch(/^ZZ/);
    expect(reads()).toBe(0);
  });
});

describe('what is offered for a miss', () => {
  it('has every word, the shortest name first', () => {
    const list = listOf(
      ['AA01', 'Office of Kites and Other Toys'],
      ['AA02', 'Kite Office'],
      ['AA03', 'Kites Office Annex'],
      ['AA04', 'Kite Museum'],
      ['AA05', 'Office of Kites'],
    );
    // Two names of three words stay in the order of their codes.
    expect(offered(resolveAgency('kit off', list))).toEqual(['AA02', 'AA03', 'AA05', 'AA01']);
  });

  it('has the most words when none has them all, and small words count for nothing', () => {
    const list = listOf(
      ['AA01', 'Office of the Board of Kites'],
      ['AA02', 'Board of Lanterns'],
      ['AA03', 'Red Kite Lantern Works'],
      ['AA04', 'Museum of the Sea'],
    );
    expect(offered(resolveAgency('the lantern and kite of doom', list))).toEqual(['AA03']);
    expect(offered(resolveAgency('the museum in doom', list))).toEqual(['AA04']);
    expect(offered(resolveAgency('of the doom', list))).toEqual([]);
  });

  it('has each word compared once, and counts it as often as it comes', () => {
    const list = listOf(['AA01', 'Kite Museum'], ['AA02', 'Lantern and Bell Museum']);
    // One word three times outweighs two different ones.
    expect(offered(resolveAgency('kite kite kite lantern bell', list))).toEqual(['AA01']);
    expect(offered(resolveAgency('kite lantern bell', list))).toEqual(['AA02']);

    const includes = vi.spyOn(String.prototype, 'includes');
    const compared = (input: string) => {
      includes.mockClear();
      resolveAgency(input, list);
      // Single-word prefixes are searched with a leading space. Adjacent pairs are separate tests.
      return includes.mock.calls.filter(([word]) => word === ' kite' || word === ' zebra').length;
    };
    const once = compared('kite zebra');
    expect(once).toBeGreaterThan(0);
    expect(compared('kite zebra '.repeat(20))).toBe(once);
    includes.mockRestore();
  });

  it('has an acronym among the words', () => {
    const list = listOf(['AA01', 'Office of Kites', { acronym: 'KITEX' }], ['AA02', 'Museum']);
    expect(offered(resolveAgency('kitex office', list))).toEqual(['AA01']);
  });

  it('keeps repeated parts of compounds and separates a name from its acronym', () => {
    const { entries } = listOf(['AA01', 'Kite Lighthouse', { acronym: 'KLA' }]);
    expect(findByWords(['kite', 'light', 'house', 'light'], entries)).toEqual(entries);
    expect(findByWords(['light', 'house', 'house'], entries)).toEqual([]);
    expect(findByWords(['lighthousekla'], entries)).toEqual([]);
    expect(findByWords(['harborlights'], listOf(['AA02', 'Harbor - Lights']).entries)).toEqual([]);
  });

  it('has the entry first whose code it begins with, whatever follows', () => {
    expect(offered(resolveSeries('0343 Budget', SERIES))).toEqual(['0343', '0560', '0561']);
    expect(offered(resolvePayPlan('GS-12', PAY_PLANS))).toEqual(['GS']);
    expect(offered(resolveAgency('qxhb moon', AGENCIES))).toEqual(['QXHB', 'MM']);
  });

  it('is at most ten, with the number there are', () => {
    const list = listOf(
      ...Array.from({ length: 12 }, (_, index): Row => [`K${10 + index}`, `Kite Shop ${index}`]),
    );
    const miss = missOf(resolveAgency('kite', list));
    expect(miss.candidates).toHaveLength(10);
    expect(miss.candidates[0]).toEqual({ code: 'K10', label: 'Kite Shop 0' });
    expect(miss.total).toBe(12);
  });

  it.each(['***', '-'])('is nothing for %s', (input) => {
    for (const miss of [
      resolveAgency(input, AGENCIES),
      resolveSeries(input, SERIES),
      resolvePayPlan(input, PAY_PLANS),
      resolveState(input),
    ]) {
      expect(missOf(miss)).toMatchObject({ ambiguous: false, candidates: [], total: 0 });
    }
  });
});

describe('a series', () => {
  it.each([
    ['0343', '0343'],
    ['343', '0343'],
    ['7', '0007'],
    ['007', '0007'],
    [' 2210 ', '2210'],
    ['Nurse', '0610'],
    ['management and program analysis', '0343'],
    ['Management & Program Analysis', '0343'],
    ['0343 Management and Program Analysis', '0343'],
    ['2221', '2221'],
    ['Cybersecurity Invention', '2221'],
  ])('is found by %s', (input, code) => {
    expect(codeOf(resolveSeries(input, SERIES))).toBe(code);
  });

  it('is no single one when two have the name', () => {
    expect(resolveSeries('Electrician', SERIES)).toEqual({
      resolved: false,
      kind: 'series',
      input: 'Electrician',
      ambiguous: true,
      total: 2,
      candidates: [
        { code: '2805', label: 'Electrician' },
        { code: '9940', label: 'Electrician' },
      ],
    });
  });

  it.each(['9999', '03430', '34', '0'])('is not guessed from %s', (input) => {
    expect(missOf(resolveSeries(input, SERIES))).toMatchObject({ ambiguous: false, total: 0 });
  });

  it('is offered for its plural, not taken', () => {
    const miss = missOf(resolveSeries('nurses', SERIES));
    expect(miss.ambiguous).toBe(false);
    expect(miss.candidates[0]).toEqual({ code: '0610', label: 'Nurse' });
  });

  it('is suggested by the titles of open jobs first, then by name, each once', () => {
    const asked: (readonly string[])[] = [];
    const fromTitles = (words: readonly string[]) => {
      asked.push(words);
      // Ranked by use. One code is retired, one is in no list, and one has the word in its name.
      return ['2210', '2221', '0000', '2230', '0343'];
    };

    expect(offered(resolveSeries('Cyber!', SERIES, fromTitles))).toEqual(['2210', '2230', '0343']);
    expect(asked).toEqual([['cyber']]);
    expect(offered(resolveSeries('Cyber!', SERIES))).toEqual(['2230']);
  });

  it.each([
    [
      'a pay plan in front',
      ['GS-2210', 'GS 2210', 'gs2210', 'WG\u{2013}2210', '(GS) 2210'],
      '2210',
    ],
    ['one, without the leading zero', ['GS-343', 'gs343', 'GS-0343'], '0343'],
    ['words that only say what it is', ['2210 series', 'Series: 2210', 'the 2210s'], '2210'],
    ['other such words', ['occupational series 2210', 'job code #2210', '2210 occupation'], '2210'],
    ['both', ['the GS-2210 series', 'series GS 2210', 'GS series 2210'], '2210'],
    [
      'any of these and its name',
      ['GS-343 Management & Program Analysis', 'series 0343 Management and Program Analysis'],
      '0343',
    ],
    ['those for a retired one', ['GS-2221', '2221 series'], '2221'],
  ])('is found by its code with %s: %o', (_, inputs, code) => {
    for (const input of inputs) {
      expect(codeOf(resolveSeries(input, SERIES)), input).toBe(code);
    }
  });

  it.each([
    ['GS-2210-12', ['2210']],
    ['2210 GS-12', ['2210']],
    ['WG/WL-2210', ['2210']],
    ['2210/0343', ['2210', '0343']],
    // A retired one is known by its code, and isn't offered.
    ['2221/2210', ['2210']],
    ['343 Budgeting', ['0343']],
    ['03430-2210', ['2210']],
  ])('is offered first, not taken, where the text says more: %s', (input, codes) => {
    const miss = missOf(resolveSeries(input, SERIES));
    expect(miss.ambiguous).toBe(false);
    expect(offered(resolveSeries(input, SERIES)).slice(0, codes.length)).toEqual(codes);
    // Ahead of what titles suggest, too.
    expect(offered(resolveSeries(input, SERIES, () => ['0610']))[0]).toBe(codes[0]);
  });

  it.each([
    'GS-12',
    'gs12',
    'GS 9',
    'GS-09/11',
    'GS-12 to GS-13',
    'WG-10 and 11',
    'grade 12',
    '12',
  ])('is none for %s, which is a grade, and nothing is suggested for it', (input) => {
    const fromTitles = () => {
      throw new Error('Asked for titles');
    };
    expect(resolveSeries(input, SERIES, fromTitles)).toEqual({
      resolved: false,
      kind: 'series',
      input,
      ambiguous: false,
      candidates: [],
      total: 0,
      isGrade: true,
    });
  });

  it.each(['GS', 'nurse 12', 'zebra', '9999', 'GS-2210-12', '***'])(
    'is missed for %s without a word about grades',
    (input) => {
      expect(missOf(resolveSeries(input, SERIES))).not.toHaveProperty('isGrade');
    },
  );

  it('needs no titles when it is known, or known to be ambiguous', () => {
    const fromTitles = () => {
      throw new Error('Asked for titles');
    };
    expect(codeOf(resolveSeries('2210', SERIES, fromTitles))).toBe('2210');
    expect(offered(resolveSeries('Electrician', SERIES, fromTitles))).toEqual(['2805', '9940']);
  });
});

describe('a group of series', () => {
  const LIST = listOf(
    ['0007', 'Lighthouse Keeping'],
    ['0610', 'Nurse'],
    ['0801', 'General Tinkering'],
    ['0810', 'Bridge Dreaming'],
    ['0830', 'Steam Dreaming', RETIRED],
    ['0899', 'Tinkering Student Trainee'],
    ['2210', 'Information Technology Management'],
    ['2301', 'Whale Oil Sales', RETIRED],
    ['2305', 'Whale Oil Delivery', RETIRED],
    ['8999', 'Kite Overhaul', RETIRED],
  );
  const entryOf = (input: string, list = LIST) => {
    const resolution = resolveSeries(input, list);
    if (!resolution.resolved) throw new Error(describeMiss(resolution));
    return resolution.entry;
  };

  it.each([
    ['its code', ['0800', '800', ' 0800 ', '#0800']],
    ['its code as a plural', ['0800s', '800s', 'the 0800s', "0800's", '0800\u{2019}s']],
    ['a pattern', ['08xx', '08XX', '8xx', 'the 08xx', '08xxs']],
    ['a pay plan in front', ['GS-0800', 'GS 0800', 'gs0800', 'GS-800', 'GS-08xx', 'gs08xx']],
    [
      'words that only say what it is',
      ['0800 series', 'series 0800', 'the 0800 group', 'Group 0800', '0800 job family'],
    ],
    ['other such words', ['all 0800 series', '0800 jobs', '0800 occupations', '0800 codes']],
    ['all of these at once', ['all the GS-0800s jobs', 'the GS-08xx series']],
    ['the text that applied prints', ['0800 Group of 3 series', '0800 group of 3 series']],
    [
      'that text with the count of another day',
      ['0800 Group of 1 series', '0800 Group of 45 series'],
    ],
  ])('is found by %s: %o', (_, inputs) => {
    for (const input of inputs) {
      expect(entryOf(input), input).toEqual({
        code: '0800',
        label: 'Group of 3 series',
        active: true,
      });
    }
  });

  it('has the series whose first two digits are its own, whatever they are listed under', () => {
    expect(entryOf('8900')).toEqual({ code: '8900', label: 'Group of 1 series', active: true });
    expect(missOf(resolveSeries('8800', LIST))).toMatchObject({ total: 0 });
  });

  it('is in use even when every series in it is retired', () => {
    expect(entryOf('2300')).toEqual({ code: '2300', label: 'Group of 2 series', active: true });
  });

  it('is found by 0000 and 000, but not by 0 or 00, which are no code', () => {
    expect(entryOf('0000')).toEqual({ code: '0000', label: 'Group of 1 series', active: true });
    expect(codeOf(resolveSeries('000', LIST))).toBe('0000');
    for (const input of ['0', '00', '08', '8']) {
      expect(missOf(resolveSeries(input, LIST)), input).toMatchObject({ isGrade: true, total: 0 });
    }
  });

  it.each(['9800', '98xx', 'GS-9800', '9800 Group of 3 series', '08000', '0800x', '0x', '8x'])(
    'is not made of %s, and nothing is offered for it',
    (input) => {
      const miss = missOf(resolveSeries(input, LIST));
      expect(miss).toMatchObject({ ambiguous: false, candidates: [], total: 0 });
      expect(miss).not.toHaveProperty('isGrade');
    },
  );

  it.each([
    ['0800 Engineering', ['0800']],
    ['GS-0800-12', ['0800']],
    ['0800 Group of three series', ['0800']],
    ['2210 Group of 3 series', ['2210']],
    ['0800 and 2200', ['0800', '2200']],
    // A range over a group means the group, whether or not its ends are series.
    ['0801-0899', ['0801', '0899', '0800']],
    ['0800-0899', ['0800', '0899']],
    ['0802 to 0898', ['0800']],
    ['0801/0830', ['0801', '0800']],
    // Two of one group and one of another.
    ['0801 2210 0810', ['0801', '2210', '0810', '0800']],
  ])('is offered first, not taken, where the text says more: %s', (input, codes) => {
    const miss = missOf(resolveSeries(input, LIST));
    expect(miss.ambiguous).toBe(false);
    expect(offered(resolveSeries(input, LIST)).slice(0, codes.length)).toEqual(codes);
    expect(offered(resolveSeries(input, LIST, () => ['0610']))[0]).toBe(codes[0]);
  });

  it.each(['0801 0801', '0801-12', '0801/2210'])(
    'is not offered for %s, which has one code of it',
    (input) => {
      expect(offered(resolveSeries(input, LIST))).not.toContain('0800');
    },
  );

  it('reads as one in the message of a miss', () => {
    expect(describeMiss(missOf(resolveSeries('0800 Bookbinding', LIST)))).toBe(
      'No series matches "0800 Bookbinding". Closest: 0800 Group of 3 series.',
    );
  });

  it('lists the series in use in code order, and the retired ones only when there are no others', () => {
    const codesIn = (group: string) => seriesIn(group, LIST).map(({ code }) => code);
    expect(codesIn('0800')).toEqual(['0801', '0810', '0899']);
    expect(codesIn('2300')).toEqual(['2301', '2305']);
    expect(codesIn('9800')).toEqual([]);
  });
});

describe('a pay plan', () => {
  it.each([
    ['GS', 'GS'],
    [' wg ', 'WG'],
    ['WG Nonsupervisory Pay Schedules--Federal Wage System', 'WG'],
    ['zz', 'ZZ'],
  ])('is found by %s', (input, code) => {
    expect(codeOf(resolvePayPlan(input, PAY_PLANS))).toBe(code);
  });

  it('is never taken from its name, only offered', () => {
    expect(missOf(resolvePayPlan('General Schedule', PAY_PLANS))).toMatchObject({
      ambiguous: false,
      candidates: [{ code: 'GS' }, { code: 'FG' }],
    });
    expect(offered(resolvePayPlan('wage', PAY_PLANS))).toEqual(['WG', 'WS']);
  });
});

describe('a state', () => {
  it('is found by its code, its name, and both, for every one there is', () => {
    expect(US_STATES).toHaveLength(56);
    for (const { code, label } of US_STATES) {
      for (const input of [
        code,
        code.toLowerCase(),
        label,
        label.toUpperCase(),
        `${code} ${label}`,
      ]) {
        expect(codeOf(resolveState(input)), input).toBe(code);
      }
    }
  });

  it.each([
    ['Washington', 'WA'],
    ['Washington DC', 'DC'],
    ['Washington, D.C.', 'DC'],
    ['D.C.', 'DC'],
    ['U.S. Virgin Islands', 'VI'],
    ['Virginia', 'VA'],
    ['west  virginia', 'WV'],
    ['Puerto Rico', 'PR'],
  ])('is found by %s', (input, code) => {
    expect(codeOf(resolveState(input))).toBe(code);
  });

  it.each([
    ['Carolina', ['NC', 'SC']],
    ['N. Carolina', ['NC', 'SC']],
    ['Washington State', ['WA']],
    ['State of Oregon', ['OR']],
    // No word in common, so what begins with the same letter.
    ['Ontario', ['OH', 'OK', 'OR']],
    ['Virgina', ['VT', 'VI', 'VA']],
    ['Quebec', []],
  ])('is not guessed from %s', (input, codes) => {
    const miss = resolveState(input);
    expect(missOf(miss)).toMatchObject({ kind: 'state', ambiguous: false, total: codes.length });
    expect(offered(miss)).toEqual(codes);
  });
});

describe('the members of a group', () => {
  const isGroup = (code: string) => code === 'OT';

  it('are offered in place of the group, without the retired', () => {
    expect(resolveAgency('ot', AGENCIES, isGroup)).toEqual({
      resolved: false,
      kind: 'agency',
      input: 'ot',
      ambiguous: true,
      total: 2,
      candidates: [
        { code: 'KS00', label: 'Kite Safety Board' },
        { code: 'ZP00', label: 'U.S. Pretend Postal Board' },
      ],
    });
  });

  it('are offered where the group only comes close, each once and with its parent', () => {
    const KITES = { code: 'KS00', label: 'Kite Safety Board' };
    const POST = { code: 'ZP00', label: 'U.S. Pretend Postal Board' };
    const parent = 'Other Agencies and Independent Organizations';

    // Close to the group and to nothing else, then to the group and to one of its members.
    for (const input of ['independent agencies', 'independent kite']) {
      expect(missOf(resolveAgency(input, AGENCIES, isGroup)), input).toMatchObject({
        ambiguous: false,
        total: 2,
        candidates: [
          { ...KITES, parent },
          { ...POST, parent },
        ],
      });
    }
    // A caller that can use the group is offered it.
    expect(offered(resolveAgency('independent agencies', AGENCIES))).toEqual(['OT']);
  });

  it('come after an agency that is as close', () => {
    expect(offered(resolveAgency('OT, Moon', AGENCIES, isGroup))).toEqual(['MM', 'KS00', 'ZP00']);
  });

  it('are ten at most, with the number there are', () => {
    const list = listOf(
      ['OT', 'Others'],
      ...Array.from({ length: 11 }, (_, index): Row => [`K${10 + index}`, 'K', { parent: 'OT' }]),
    );
    const miss = missOf(resolveAgency('OT', list, isGroup));
    expect(miss.candidates).toHaveLength(10);
    expect(miss.total).toBe(11);
  });
});

describe('a search by words', () => {
  it('finds active entries by the start of each word, and nothing by no word', () => {
    const codesFor = (...words: string[]) =>
      findByWords(words, AGENCIES.entries).map(({ code }) => code);
    expect(codesFor('off', 'gen')).toEqual(['QXIG', 'ZPIG']);
    expect(codesFor('oig')).toEqual(['QXIG', 'ZPIG']);
    expect(codesFor('lamplighter')).toEqual([]);
    // Two letters have to be a whole word.
    expect(codesFor('us')).toEqual(['ZP00']);
    expect(codesFor('ki')).toEqual([]);
    expect(codesFor()).toEqual([]);
  });
});

describe('the words for a miss', () => {
  const miss: CodeMiss = {
    resolved: false,
    kind: 'agency',
    input: 'OIG',
    ambiguous: true,
    candidates: [
      { code: 'QXIG', label: 'Office of the Inspector General', parent: 'Invented Affairs' },
      { code: 'ZPIG', label: 'Office of Inspector General' },
    ],
    total: 2,
  };

  it('list who shares the name, with parents', () => {
    expect(describeMiss(miss)).toBe(
      '"OIG" names 2 agencies: QXIG Office of the Inspector General (Invented Affairs); ZPIG Office of Inspector General.',
    );
  });

  it('say how many more there are', () => {
    expect(describeMiss({ ...miss, total: 17 })).toBe(
      '"OIG" names 17 agencies: QXIG Office of the Inspector General (Invented Affairs); ZPIG Office of Inspector General; and 15 more.',
    );
  });

  it('list what comes closest, or nothing', () => {
    const none = { ...miss, kind: 'pay plan', ambiguous: false } as const;
    const candidates = [{ code: 'GS', label: 'General Schedule' }];
    expect(describeMiss({ ...none, input: ' GS-12 ', candidates, total: 1 })).toBe(
      'No pay plan matches "GS-12". Closest: GS General Schedule.',
    );
    expect(describeMiss({ ...none, input: 'say "GS"\n', candidates: [], total: 0 })).toBe(
      'No pay plan matches "say \\"GS\\"".',
    );
  });

  it.each([
    ['series', '"x" names 2 series: '],
    ['pay plan', '"x" names 2 pay plans: '],
    ['state', '"x" names 2 states: '],
  ] as const)('use the plural of %s', (kind, start) => {
    expect(describeMiss({ ...miss, input: 'x', kind }).startsWith(start)).toBe(true);
  });
});
