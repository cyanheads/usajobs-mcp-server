/**
 * @fileoverview Tests for the table of hiring paths: the code for every label USAJOBS uses, in
 * either of its spellings, the order codes come in, and the names a caller can use.
 * @module tests/services/reference/hiring-paths.test
 */

import { describe, expect, it } from 'vitest';
import { toWords } from '@/services/announcements/word-match.js';
import {
  findHiringPath,
  HIRING_PATH_ALIASES,
  HIRING_PATHS,
  toHiringPathCodes,
} from '@/services/reference/hiring-paths.js';

/** The labels of announcement records, in the order codes are listed. */
const LABELS: [label: string, code: string][] = [
  ['The public', 'public'],
  ['Veterans', 'vet'],
  ['Federal employees - Competitive service', 'fed-competitive'],
  ['Federal employees - Excepted service', 'fed-excepted'],
  ['Internal to an agency', 'fed-internal-search'],
  ['Career transition (CTAP, ICTAP, RPL)', 'fed-transition'],
  ['Land and base management', 'land'],
  ['Military spouses', 'mspouse'],
  ['National Guard and reserves', 'nguard'],
  ['Students', 'student'],
  ['Recent graduates', 'graduates'],
  ['Senior executives', 'ses'],
  ['Individuals with disabilities', 'disability'],
  ['Family of overseas employees', 'overseas'],
  ['Native Americans', 'native'],
  ['Peace Corps & AmeriCorps Vista', 'peace'],
  ['Special authorities', 'special-authorities'],
  ['Custom announcement', 'custom'],
];

describe('the codes for the labels of an announcement', () => {
  it.each([
    ...LABELS,
    // How the published code list spells them.
    ['Land & base management', 'land'],
    ['National Guard & Reserves', 'nguard'],
    ['Internal to an agency - appears on USAJOBS', 'fed-internal-search'],
    ['Internal to an agency - does not appear on USAJOBS', 'fed-internal-search'],
    ['Peace Corps and AmeriCorps Vista', 'peace'],
  ])('are known for "%s"', (label, code) => {
    expect(toHiringPathCodes([label])).toEqual([code]);
  });

  it('come once each and in one order, whatever order the labels are in', () => {
    const codes = LABELS.map(([, code]) => code);
    const labels = LABELS.map(([label]) => label);
    expect(toHiringPathCodes(labels)).toEqual(codes);
    expect(toHiringPathCodes([...labels].reverse())).toEqual(codes);
    expect(toHiringPathCodes(['Veterans', 'The public', 'VETERANS'])).toEqual(['public', 'vet']);
    expect(toHiringPathCodes(['National Guard & Reserves', 'National Guard and reserves'])).toEqual(
      ['nguard'],
    );
  });

  it('are the label itself for an unfamiliar one, after the others', () => {
    const labels = ['Zebra keepers', 'Veterans', 'Moon walkers', 'The public', 'Moon walkers'];
    const expected = ['public', 'vet', 'Moon walkers', 'Zebra keepers'];
    expect(toHiringPathCodes(labels)).toEqual(expected);
    expect(toHiringPathCodes([...labels].reverse())).toEqual(expected);
  });

  it('are not guessed from what a caller might call the group', () => {
    expect(toHiringPathCodes(['CTAP', 'Military spouse'])).toEqual(['CTAP', 'Military spouse']);
  });

  it('are none for no labels', () => {
    expect(toHiringPathCodes([])).toEqual([]);
  });
});

describe('the names a caller can use', () => {
  it('stand for one group each, and none is the code of another', () => {
    const codeByName = new Map<string, string>(HIRING_PATHS.map(({ code }) => [code, code]));
    for (const [name, code] of HIRING_PATH_ALIASES) {
      const key = toWords(name).join('-');
      expect(codeByName.get(key) ?? code, name).toBe(code);
      codeByName.set(key, code);
    }
  });

  it('include every label', () => {
    expect(HIRING_PATH_ALIASES).toEqual(expect.arrayContaining(LABELS));
  });
});

it('finds a group by its code alone', () => {
  expect(findHiringPath('vet')?.label).toBe('Veterans');
  expect(findHiringPath('Veterans')).toBeUndefined();
  expect(findHiringPath('Moon walkers')).toBeUndefined();
});
