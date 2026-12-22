/**
 * @fileoverview Tests for grades as people and records write them: the pay plan in front of one,
 * which two can be compared, and the order of a range.
 * @module tests/services/announcements/grades.test
 */

import { describe, expect, it } from 'vitest';
import {
  isAtLeast,
  isGrade,
  orderGrades,
  planIn,
  splitGrade,
  toGrade,
} from '@/services/announcements/grades.js';

describe('one grade', () => {
  it.each([
    '12',
    '9',
    '09',
    'GS-12',
    'gs-12',
    'GS12',
    'WG 10',
    'HS3',
    'NH-04',
    'NF-IV',
    'SV-G',
    'g',
    'AA',
    'AD-AA',
    ' GS - 12 ',
  ])('is %j', (text) => {
    expect(isGrade(text)).toBe(true);
  });

  it.each([
    'GS-12/13',
    '12-13',
    '7/9',
    'GS 12 to 13',
    'GS-12+',
    '12.0',
    '1,2',
    '012',
    '-1',
    'entry',
    'SES',
    'None',
    'GS-',
    'GS-12-A',
    'ABC-1',
    '12\n13',
    '',
  ])('is not %j', (text) => {
    expect(isGrade(text)).toBe(false);
  });
});

describe('the plan in front of a grade', () => {
  it.each([
    ['WG-10', 'WG', '10'],
    ['GS 12', 'GS', '12'],
    ['GS12', 'GS', '12'],
    ['GS09', 'GS', '09'],
    ['gs-7', 'GS', '7'],
    [' GS - 12 ', 'GS', '12'],
    ['HS3', 'HS', '3'],
    ['NF-IV', 'NF', 'IV'],
    ['SV-G', 'SV', 'G'],
    ['AD-AA', 'AD', 'AA'],
  ])('%j is of plan %s, grade %s', (written, plan, grade) => {
    expect(splitGrade(written)).toEqual({ plan, grade });
    expect(planIn(written)).toBe(plan);
  });

  it.each([
    ['12', '12'],
    ['09', '09'],
    [' g ', 'G'],
    // Grades by themselves, though they begin like a plan.
    ['AA', 'AA'],
    ['None', 'NONE'],
    // A plan by itself.
    ['GS', 'GS'],
    ['GS-', 'GS-'],
    // Longer than a plan is.
    ['DISES01', 'DISES01'],
    ['ABC-1', 'ABC-1'],
    ['G5', 'G5'],
    ['', ''],
  ])('%j has none', (written, grade) => {
    expect(splitGrade(written)).toEqual({ grade });
    expect(planIn(written)).toBeUndefined();
  });

  it('is not in a grade that is missing', () => {
    expect(planIn(undefined)).toBeUndefined();
  });
});

describe('two grades of plan GS', () => {
  const compare = (grade: string | undefined, other: string | undefined, plan = 'GS') =>
    isAtLeast(toGrade(grade, plan), toGrade(other, plan));

  it.each([
    ['12', '9', 'pass'],
    ['9', '12', 'fail'],
    ['12', '12', 'pass'],
    ['12', '012', 'pass'],
    ['GS-12', '12', 'pass'],
    ['GS-9', '12', 'fail'],
    ['7', 'GS09', 'fail'],
    ['H', 'F', 'pass'],
    ['f', 'H', 'fail'],
    ['AA', 'AA', 'pass'],
    ['aa', 'AA', 'pass'],
  ])('compare: %s against %s is a %s', (grade, other, outcome) => {
    expect(compare(grade, other)).toBe(outcome);
  });

  it.each([
    ['a number and a letter', '12', 'G'],
    ['a letter and a pair of letters', 'A', 'AA'],
    ['two pairs of letters', 'AA', 'AG'],
    ['a number and a word', '12', 'None'],
    ['a number and one that is no whole number', '12', '12-A'],
    ['grades of two plans', '12', 'WG-10'],
    ['a letter and the same letter of another plan', 'G', 'SV-G'],
    ['a grade and none', '12', undefined],
  ])('can not be told apart by order when they are %s', (_, grade, other) => {
    expect(compare(grade, other)).toBe('unknown');
    expect(compare(other, grade)).toBe('unknown');
  });

  it('compare with those of another plan once that is the plan', () => {
    expect(compare('10', 'WG-10', 'WG')).toBe('pass');
    expect(compare('HS3', '5', 'HS')).toBe('fail');
    expect(compare(undefined, undefined)).toBe('unknown');
  });
});

describe('a range', () => {
  it.each<[string, string | undefined, string | undefined, (string | undefined)[]]>([
    ['in order stays so', '9', '11', ['9', '11']],
    ['the wrong way round is turned', '11', '9', ['9', '11']],
    ['is ordered as numbers, not as text', '9', '12', ['9', '12']],
    ['keeps the way its grades are written', 'GS-13', '09', ['09', 'GS-13']],
    ['of letters is turned as well', 'H', 'F', ['F', 'H']],
    ['of one grade stays', '9', '9', ['9', '9']],
    ['of grades that do not compare stays', 'G', '5', ['G', '5']],
    ['of two plans stays', '12', 'WG-10', ['12', 'WG-10']],
    ['with only a lowest stays', '9', undefined, ['9', undefined]],
    ['with only a highest stays', undefined, '9', [undefined, '9']],
    ['of nothing stays', undefined, undefined, [undefined, undefined]],
  ])('%s', (_, min, max, ordered) => {
    expect(orderGrades(min, max, 'GS')).toEqual(ordered);
  });
});
