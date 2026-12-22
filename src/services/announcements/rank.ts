/**
 * @fileoverview Counts values and puts the most common first, for the breakdowns that search and
 * history return.
 * @module services/announcements/rank
 */

/** How often each value occurs, the most common first, then in alphabetical order. */
export function rank(values: readonly string[]): [value: string, count: number][] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort(([a, uses], [b, otherUses]) => otherUses - uses || (a < b ? -1 : 1));
}
