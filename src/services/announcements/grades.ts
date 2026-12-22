/**
 * @fileoverview Grades as callers and records write them. A grade means something only within its
 * pay plan, and there only beside a grade of the same kind.
 * @module services/announcements/grades
 */

import { type Outcome, passIf } from './filter-outcome.js';

/** Two grades can be put in order when they share a scale. */
export interface Grade {
  readonly rank: number;
  readonly scale: string;
}

/** A pay plan's two letters, then its grade: `WG-10`, `GS 12`, `HS3`. */
const PLAN_AND_GRADE = /^([A-Z]{2})(?:[\s-]+(?=[^\s-])|(?=\d))(.+)$/;

/** Takes apart a grade that may have its pay plan in front. `AA` has none: it is a grade by itself. */
export function splitGrade(text: string): { readonly grade: string; readonly plan?: string } {
  const written = text.trim().toUpperCase();
  const [, plan, grade] = PLAN_AND_GRADE.exec(written) ?? [];
  return plan !== undefined && grade !== undefined ? { plan, grade } : { grade: written };
}

/** The pay plan in front of a grade, if there is one. */
export function planIn(grade: string | undefined): string | undefined {
  return grade === undefined ? undefined : splitGrade(grade).plan;
}

/**
 * Reads a grade of this plan, with or without the plan in front: USAJOBS has `HS3` in plan HS.
 * Numbers and single letters are scales. Anything else, such as `AA`, equals only itself.
 */
export function toGrade(text: string | undefined, plan: string): Grade | undefined {
  if (text === undefined) return;
  const { grade, plan: named = plan } = splitGrade(text);
  if (named !== plan) return { scale: `${named} ${grade}`, rank: 0 };
  if (/^\d+$/.test(grade)) return { scale: 'number', rank: Number(grade) };
  if (/^[A-Z]$/.test(grade)) return { scale: 'letter', rank: grade.charCodeAt(0) };
  return { scale: grade, rank: 0 };
}

/** Unknown when either grade is missing or they are of different kinds. */
export function isAtLeast(grade: Grade | undefined, other: Grade | undefined): Outcome {
  if (!grade || !other || grade.scale !== other.scale) return 'unknown';
  return passIf(grade.rank >= other.rank);
}

/** The ends of a range of grades in one plan, the lower one first, whichever way they came. */
export function orderGrades(
  min: string | undefined,
  max: string | undefined,
  plan: string,
): [min: string | undefined, max: string | undefined] {
  return isAtLeast(toGrade(max, plan), toGrade(min, plan)) === 'fail' ? [max, min] : [min, max];
}
