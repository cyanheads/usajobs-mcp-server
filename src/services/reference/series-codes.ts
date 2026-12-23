/**
 * @fileoverview Reads the code of an occupational series, or of a whole group of them, in what
 * people type: `2210`, `343`, `GS-2210`, `the 0800s`, `08xx`, or a code with its name behind it.
 * Every tool reads one here.
 * @module services/reference/series-codes
 */

import { toWords } from '../announcements/word-match.js';
import type { CodeEntry, CodeList } from './code-lists.js';

/**
 * A code as one word: `2210`, `343`, `0800s`, `08xx`, or `gs2210` with its pay plan. Fewer than
 * three digits behind a pay plan are a grade.
 */
const TYPED_CODE = /^(?:[a-z]{2})?(\d{3,4}|\d{1,2}xx)s?$/;

/**
 * What stands behind a group's code where a name would. Any number will do, because a list
 * loaded since can have more series, or fewer.
 */
const GROUP_LABEL = /^group of \d+ series$/;

/** The two letters every pay plan has. They aren't looked up, since that would take a second list. */
const PAY_PLAN = /^[a-z]{2}$/;

/** What grades are written with: `GS-12`, `gs12`, `GS-11 to GS-13`, `grade 12`. */
const GRADE_WORD = /^(?:[a-z]{2}|(?:[a-z]{2})?\d{1,2}|and|grades?)$/;

/** Words around a code that say no more than that it is one. */
const AROUND_A_CODE = new Set([
  'all',
  'code',
  'codes',
  'family',
  'group',
  'job',
  'jobs',
  'occupation',
  'occupational',
  'occupations',
  'series',
  'the',
]);

/**
 * Whether a code stands for a group, which is every series that begins with the same two digits.
 * No series has a code that ends in `00`, so the two can't be confused.
 */
export function isSeriesGroup(code: string): boolean {
  return code.endsWith('00');
}

/** The group a series belongs to by its code, which for 8999 is not the one USAJOBS lists it under. */
export function groupOf(code: string): string {
  return `${code.slice(0, 2)}00`;
}

/** The series of a group that are in use, by code, or the retired ones if it has no others. */
export function seriesIn(group: string, { entries }: CodeList): readonly CodeEntry[] {
  const members = entries.filter(({ code }) => groupOf(code) === group);
  const current = members.filter(({ active }) => active);
  return current.length > 0 ? current : members;
}

/**
 * The series or group whose code the text is, retired or not. A pay plan in front and the words
 * around a code add nothing. Whatever else is there has to be the series' own name, so
 * `GS-2210-12` is none: to take the series would drop the rest without a word.
 */
export function seriesByCode(input: string, series: CodeList): CodeEntry | undefined {
  const number = input.trim();
  // Never a group, or `0` and `00` would be the one of 0006 and 0007.
  if (/^\d{1,2}$/.test(number)) return series.byCode.get(number.padStart(4, '0'));

  const words = toWords(input);
  const at = words.findIndex((word) => TYPED_CODE.test(word));
  const code = readCode(words[at]);
  const entry = code === undefined ? undefined : findCode(code, series);
  if (!entry) return;
  const [plan, ...others] = words.slice(0, at).filter(isTelling);
  if (others.length > 0 || (plan !== undefined && !PAY_PLAN.test(plan))) return;
  const rest = words.slice(at + 1);
  return !rest.some(isTelling) || isNameOf(entry, rest.join(' ')) ? entry : undefined;
}

/**
 * The series in use whose codes are among the words, and the groups, to offer for a text that
 * says more than one code. Two codes of one group offer that as well: `0801-0899` is a range.
 */
export function seriesCodedIn(words: readonly string[], series: CodeList): CodeEntry[] {
  const codes = [...new Set(words.flatMap((word) => readCode(word) ?? []))];
  const shared = [...Map.groupBy(codes, groupOf)]
    .filter(([, { length }]) => length > 1)
    .map(([group]) => group);
  return [...new Set([...codes, ...shared])].flatMap((code) => {
    const entry = findCode(code, series);
    return entry?.active ? [entry] : [];
  });
}

/** The entry with this code. The list has none for a group, so that one is made up here. */
function findCode(code: string, series: CodeList): CodeEntry | undefined {
  const entry = series.byCode.get(code);
  if (entry || !isSeriesGroup(code)) return entry;
  const { length } = seriesIn(code, series);
  return length > 0 ? { code, label: `Group of ${length} series`, active: true } : undefined;
}

/** Whether words behind a code are what stands there in `applied` and among candidates. */
function isNameOf({ code, label }: CodeEntry, words: string): boolean {
  return toWords(label).join(' ') === words || (isSeriesGroup(code) && GROUP_LABEL.test(words));
}

/** Whether the words are a grade or a range of them, which no series is written as. */
export function isGradeText(words: readonly string[]): boolean {
  return words.every((word) => GRADE_WORD.test(word)) && words.some((word) => /\d/.test(word));
}

function readCode(word: string | undefined): string | undefined {
  const digits = word === undefined ? undefined : TYPED_CODE.exec(word)?.[1];
  return digits?.replace('xx', '00').padStart(4, '0');
}

function isTelling(word: string): boolean {
  return !AROUND_A_CODE.has(word);
}
