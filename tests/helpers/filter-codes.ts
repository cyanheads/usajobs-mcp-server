/**
 * @fileoverview Filter values that name nothing and come close to nothing, with what a caller of
 * either search is told to do about each, and values that hold more than a list takes.
 * @module tests/helpers/filter-codes
 */

import { code } from './usajobs-records.js';

/** Calls whose error has no candidates, and the recovery that says so. */
export const MISSES_WITHOUT_CANDIDATES: [input: Record<string, unknown>, hint: string][] = [
  [
    { agencies: ['zebra'] },
    'Call usajobs_list_reference with topic agencies and a word from the name as filter.',
  ],
  [
    { series: ['zebra'] },
    'Call usajobs_list_reference with topic series and a word from the occupation as filter.',
  ],
  [
    { series: ['GS-12'] },
    'A grade goes in grade_min and grade_max, not in series. To find a series, call usajobs_list_reference with topic series and a word from the occupation as filter.',
  ],
  [
    { agencies: ['BIT'], pay_plan: 'zebra' },
    'Call usajobs_list_reference with topic pay_plans to find the code; without a pay plan, grades are compared in GS.',
  ],
  [
    { agencies: ['BIT'], grade_min: 'XX-10' },
    'Call usajobs_list_reference with topic pay_plans to find the code; without a pay plan, grades are compared in GS.',
  ],
];

/** One series more than a list takes. */
export const TOO_MANY_SERIES = Array.from({ length: 61 }, (_, index) =>
  code({ Code: `${9000 + index}`, Value: `Kite Making ${index}` }),
);

/** All of them in two values, and what a caller of either search is told. */
export const TOO_MANY_IN_TWO = {
  input: { series: [TOO_MANY_SERIES.slice(0, 40), TOO_MANY_SERIES.slice(40)].map(joined) },
  message:
    'series names more than 60 entries once its values are split at their commas. A list takes at most 60.',
};

function joined(entries: typeof TOO_MANY_SERIES): string {
  return entries.map(({ Code }) => Code).join(',');
}
