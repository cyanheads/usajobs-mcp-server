/**
 * @fileoverview Tests for the one pass that runs all filters: what passes, what can't be judged,
 * what a single filter keeps out, and the advice made from that.
 * @module tests/services/announcements/filter-rows.test
 */

import { describe, expect, it } from 'vitest';
import type { Announcement } from '@/services/announcements/announcement.js';
import { allOf, anyOf, type Outcome, passIf } from '@/services/announcements/filter-outcome.js';
import {
  countWithoutEach,
  describeRelaxations,
  filterRows,
  type Relaxation,
} from '@/services/announcements/filter-rows.js';
import type { FilterQuery } from '@/services/announcements/filters.js';
import { gs, inSeries, lettered, location, NAMES } from '../../helpers/announcements.js';
import type { AnnouncementRecord } from '../../helpers/usajobs-records.js';

describe('outcomes', () => {
  const [pass, fail, unknown] = ['pass', 'fail', 'unknown'] as const;

  it.each<[outcomes: Outcome[], any: Outcome, all: Outcome]>([
    [[], fail, pass],
    [[pass, pass], pass, pass],
    [[fail, pass], pass, fail],
    [[unknown, pass], pass, unknown],
    [[pass, unknown], pass, unknown],
    [[fail, unknown], unknown, fail],
    [[unknown, fail], unknown, fail],
    [[fail, unknown, pass], pass, fail],
    [[fail, fail], fail, fail],
  ])('of %j: any is %s, all is %s', (outcomes, any, all) => {
    expect(anyOf(outcomes, (one) => one)).toBe(any);
    expect(allOf(...outcomes)).toBe(all);
  });

  it('reads a condition as pass or fail', () => {
    expect([passIf(true), passIf(false)]).toEqual([pass, fail]);
  });
});

const oregon = { positionlocations: [location('Astoria', 'Oregon')] };
const georgia = { positionlocations: [location('Savannah', 'Georgia')] };
const negotiable = { positionlocations: [location('Location Negotiable After Selection', null)] };
const wg = (grade: string) => ({ payScale: 'WG', minimumGrade: grade, maximumGrade: grade });

describe('one pass over the rows', () => {
  const query: FilterQuery = { series: ['1360'], grade_min: '11', states: ['Oregon'] };
  const tides = inSeries('1360');
  const { rows, spell } = lettered({
    a: { ...tides, ...gs('11'), ...oregon },
    b: { ...tides, ...gs('09'), ...oregon },
    c: { ...tides, ...wg('10'), ...oregon },
    d: { ...tides, ...wg('10'), ...negotiable },
    e: { ...tides, ...gs('12'), ...negotiable },
    f: { ...tides, ...gs('09'), ...negotiable },
    g: { ...inSeries('0303'), ...gs('12'), ...negotiable },
    h: { ...inSeries('0303'), ...gs('12'), ...oregon },
    i: { ...tides, ...gs('13'), ...georgia },
    j: { ...inSeries('0303'), ...gs('09'), ...georgia },
    k: { ...tides, ...gs('14'), ...oregon },
  });
  const result = filterRows(rows, query, NAMES);

  it('keeps the rows every filter passes, in their order', () => {
    expect(spell(result.passed)).toBe('ak');
  });

  it('counts a row under each thing it leaves out, if nothing rules it out', () => {
    const unjudged = [...result.unjudged].map(([subject, some]) => [subject, spell(some)]);
    expect(unjudged).toHaveLength(2);
    expect(Object.fromEntries(unjudged)).toEqual({ grade: 'cd', location: 'de' });
  });

  it('keeps for each filter the rows that it alone holds back', () => {
    const held = [...result.nearMisses].map(([{ params }, some]) => [params[0], spell(some)]);
    expect(Object.fromEntries(held)).toEqual({ series: 'h', pay_plan: 'bc', states: 'ei' });
  });

  it('passes everything when no filter is set', () => {
    const { nearMisses, passed, unjudged } = filterRows(rows, {}, NAMES);
    expect(spell(passed)).toBe('abcdefghijk');
    expect([nearMisses.size, unjudged.size]).toEqual([0, 0]);
  });
});

describe('dropping each parameter in turn', () => {
  const without = (
    records: Record<string, Partial<AnnouncementRecord>>,
    query: FilterQuery,
    isWanted?: (row: Announcement) => boolean,
  ) => {
    const { rows } = lettered(records);
    const filtered = filterRows(rows, query, NAMES);
    expect(filtered.passed).toEqual([]);
    const counts = countWithoutEach(filtered, query, NAMES, isWanted);
    return Object.fromEntries(counts.map(({ count, param }) => [param, count]));
  };

  it('takes each end of a grade range by itself, and keeps the plan', () => {
    const records = { a: wg('05'), b: wg('08'), c: wg('12'), d: gs('09'), e: gs('14') };
    const query = { pay_plan: 'WG', grade_min: '9', grade_max: '10' };
    // Without the plan the grades are GS, where `d` is in range.
    expect(without(records, query)).toEqual({ pay_plan: 1, grade_min: 2, grade_max: 1 });
  });

  it('frees every plan when the plan is all there is', () => {
    expect(without({ a: wg('05'), b: gs('09'), c: {} }, { pay_plan: 'ES' })).toEqual({
      pay_plan: 3,
    });
  });

  it('does not count a row that would still be unknown', () => {
    const records = { a: { ...wg('10') }, b: { ...gs('09') } };
    expect(without(records, { grade_min: '11', grade_max: '12' })).toEqual({
      grade_min: 1,
      grade_max: 0,
    });
  });

  it('takes state, city, and country apart', () => {
    const records = {
      a: { positionlocations: [location('Portland', 'Oregon')] },
      b: { positionlocations: [location('Savannah', 'Georgia')] },
      c: { positionlocations: [location('Savannah', 'Tennessee')] },
      d: { positionlocations: [location('Portland', 'Tennessee')] },
    };
    expect(without(records, { states: ['Georgia'], city: 'Portland', country: 'US' })).toEqual({
      states: 2,
      city: 1,
      country: 0,
    });
  });

  it('leaves out parameters that are off', () => {
    expect(without({ a: oregon }, { remote: true, states: ['Georgia'] })).toEqual({
      remote: 0,
      states: 0,
    });
    expect(without({ a: oregon }, { remote: false, states: ['Georgia'] })).toEqual({ states: 1 });
    expect(without({ a: {} }, { salary_min: 0 })).toEqual({ salary_min: 1 });
  });

  it('takes false for a choice of its own where it is one', () => {
    const leads = { supervisoryStatus: 'Y' };
    const records = { a: leads, b: { ...leads, ...oregon }, c: {} };
    expect(without(records, { supervisory: false })).toEqual({ supervisory: 3 });
    expect(without(records, { supervisory: false, states: ['Oregon'] })).toEqual({
      supervisory: 1,
      states: 0,
    });
  });

  it('counts only rows that are wanted', () => {
    const records = { a: gs('09'), b: { ...gs('09'), positionTitle: 'Moon Watcher' } };
    const isWanted = ({ title }: Announcement) => title === 'Moon Watcher';
    expect(without(records, { grade_min: '12' }, isWanted)).toEqual({ grade_min: 1 });
  });

  it('needs a row to pass all the other filters', () => {
    const records = { a: { ...gs('09'), ...georgia }, b: { ...gs('12'), ...georgia } };
    expect(without(records, { grade_min: '12', states: ['Oregon'] })).toEqual({
      grade_min: 0,
      states: 1,
    });
  });
});

describe('the advice', () => {
  const say = (counts: Record<string, number>) =>
    describeRelaxations(
      Object.entries(counts).map(([param, count]): Relaxation => ({ param, count })),
    );

  it.each([
    [{ city: 14, grade_min: 3 }, 'Without city, 14 match; without grade_min, 3.'],
    [{ grade_min: 3, city: 14 }, 'Without city, 14 match; without grade_min, 3.'],
    [{ city: 1 }, 'Without city, 1 matches.'],
    [{ city: 1, states: 1 }, 'Without city, 1 matches; without states, 1.'],
    [{ city: 0, states: 2 }, 'Without states, 2 match.'],
    [
      { series: 2, city: 9, keywords: 40, states: 7 },
      'Without keywords, 40 match; without city, 9; without states, 7.',
    ],
  ])('of %o', (counts, sentence) => {
    expect(say(counts)).toBe(sentence);
  });

  it('is none when nothing is freed', () => {
    expect(say({})).toBeUndefined();
    expect(say({ city: 0, states: 0 })).toBeUndefined();
  });
});
