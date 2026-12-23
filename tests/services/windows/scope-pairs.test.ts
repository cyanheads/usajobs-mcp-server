/**
 * @fileoverview Tests for how the series and agencies of a call become archive queries: what an
 * agency covers, read from a loaded code list, and one query for each combination.
 * @module tests/services/windows/scope-pairs.test
 */

import { beforeEach, describe, expect, it } from 'vitest';
import { type CodeList, CodeLists } from '@/services/reference/code-lists.js';
import { resolveAgency } from '@/services/reference/resolve.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { UsajobsClient } from '@/services/usajobs/usajobs-client.js';
import {
  isUmbrella,
  MAX_SCOPE_PAIRS,
  toAgencyScope,
  toScopePairs,
} from '@/services/windows/scope-pairs.js';
import { AGENCIES } from '../../helpers/services.js';
import { codeListPath, json, useUpstream } from '../../helpers/upstream.js';
import { code, codeListBody } from '../../helpers/usajobs-records.js';

const upstream = useUpstream();
let agencies: CodeList;

beforeEach(async () => {
  const list = [
    ...AGENCIES,
    code({ Code: 'RV', Value: 'Retired Ventures Department', IsDisabled: 'Yes' }),
    code({ Code: 'RV00', Value: 'Retired Ventures Front Office' }),
  ];
  upstream.answer(codeListPath('agencysubelements'), {}, json(codeListBody(list)));
  const client = new UsajobsClient('0.0.0');
  using deadline = new Deadline(new AbortController().signal);
  agencies = await new CodeLists(client).read('agencies', deadline);
  client.dispose();
});

/** What an agency covers when a caller names it so. */
function scopeOf(input: string) {
  const found = resolveAgency(input, agencies);
  if (!found.resolved) throw new Error(`${input} is no agency in the list`);
  return toAgencyScope(found.entry, agencies);
}

describe('toAgencyScope', () => {
  it.each(['QX', 'qx', 'DIVA', 'Department of Invented Affairs', 'Invented Affairs'])(
    'takes a department named %s whole',
    (input) => {
      expect(scopeOf(input)).toEqual({ departmentCode: 'QX' });
    },
  );

  it.each([
    ['QXTB', 'QXTB'],
    ['Bureau of Imaginary Tides', 'QXTB'],
    ['HLA', 'QXHB'],
    ['ZPIG', 'ZPIG'],
  ])('takes %s as one agency', (input, agencyCode) => {
    expect(scopeOf(input)).toEqual({ agencyCode });
  });

  it.each(['QX00', 'Invented Affairs Headquarters'])(
    'takes %s, listed beside its department, as the headquarters alone',
    (input) => {
      expect(scopeOf(input)).toEqual({ agencyCode: 'QX00' });
    },
  );

  it.each(['ZP', 'zp', 'ZP00', 'PPB', 'Pretend Postal Board'])(
    'takes %s as the department that is listed only by its 00',
    (input) => {
      expect(scopeOf(input)).toEqual({ departmentCode: 'ZP' });
    },
  );

  it('does so for a member of a group, whose own code is a department as well', () => {
    expect(scopeOf('KSB')).toEqual({ departmentCode: 'KS' });
  });

  it('takes the 00 of a retired department as one agency, since the department is still listed', () => {
    expect(scopeOf('RV00')).toEqual({ agencyCode: 'RV00' });
  });
});

describe('isUmbrella', () => {
  it.each(['OT', 'LL', 'EOP'])('is true for %s', (group) => {
    expect(isUmbrella(group)).toBe(true);
  });

  it.each(['DD', 'QX', 'OT00', 'ot', ''])('is false for %j', (other) => {
    expect(isUmbrella(other)).toBe(false);
  });
});

describe('toScopePairs', () => {
  const tides = { agencyCode: 'QXTB' };
  const postal = { departmentCode: 'ZP' };

  it('makes every combination of series and agencies', () => {
    const pairs = toScopePairs(['0303', '1360'], [tides, postal]);

    expect(pairs).toHaveLength(4);
    expect(pairs).toEqual(
      expect.arrayContaining([
        { series: '0303', agencyCode: 'QXTB' },
        { series: '0303', departmentCode: 'ZP' },
        { series: '1360', agencyCode: 'QXTB' },
        { series: '1360', departmentCode: 'ZP' },
      ]),
    );
  });

  it('leaves the side open that is empty', () => {
    expect(toScopePairs(['0303', '1360'], [])).toEqual([{ series: '0303' }, { series: '1360' }]);
    expect(toScopePairs([], [tides, postal])).toEqual([tides, postal]);
  });

  it('makes none out of nothing, rather than one that asks for the whole archive', () => {
    expect(toScopePairs([], [])).toEqual([]);
  });

  it('makes one of what is given twice, so that five distinct ones still fit', () => {
    const twice = toScopePairs(
      ['1360', '0303', '1360'],
      [scopeOf('PPB'), scopeOf('ZP00'), { ...tides }, tides],
    );

    expect(twice).toHaveLength(4);
    expect(new Set(twice?.map((pair) => JSON.stringify(pair))).size).toBe(4);
    expect(toScopePairs(['1360', '1360'], [])).toEqual([{ series: '1360' }]);
    expect(MAX_SCOPE_PAIRS).toBe(5);
  });

  it.each([
    ['a group', ['1300']],
    ['a group beside a series, whichever comes first', ['0303', '1300', '1360']],
    ['two groups', ['1300', '0300']],
  ])('asks for the agencies alone when the series have %s', (_, series) => {
    expect(toScopePairs(series, [tides, postal, tides])).toEqual([tides, postal]);
  });

  it('makes no pairs, not even an empty list, of a group that has no agency', () => {
    // An empty list is the whole government to history.
    expect(toScopePairs(['1300'], [])).toBeUndefined();
    expect(toScopePairs(['1360', '1300'], [])).toBeUndefined();
  });

  it('keeps a department apart from its own headquarters', () => {
    expect(toScopePairs([], [scopeOf('QX'), scopeOf('QX00')])).toEqual([
      { departmentCode: 'QX' },
      { agencyCode: 'QX00' },
    ]);
  });
});
