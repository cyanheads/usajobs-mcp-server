/**
 * @fileoverview Filter values that name nothing and come close to nothing, with what a caller of
 * either search is told to do about each.
 * @module tests/helpers/filter-codes
 */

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
    { agencies: ['BIT'], pay_plan: 'zebra' },
    'Call usajobs_list_reference with topic pay_plans to find the code; without a pay plan, grades are compared in GS.',
  ],
  [
    { agencies: ['BIT'], grade_min: 'XX-10' },
    'Call usajobs_list_reference with topic pay_plans to find the code; without a pay plan, grades are compared in GS.',
  ],
];
