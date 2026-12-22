/**
 * @fileoverview What a filter can say about an announcement. Beside yes and no there is
 * "unknown", for one that doesn't publish what the filter compares.
 * @module services/announcements/filter-outcome
 */

export type Outcome = 'pass' | 'fail' | 'unknown';

export function passIf(holds: boolean): Outcome {
  return holds ? 'pass' : 'fail';
}

/** The outcome when one of several is enough. Without any, `fail`. */
export function anyOf<T>(items: readonly T[], judge: (item: T) => Outcome): Outcome {
  let outcome: Outcome = 'fail';
  for (const item of items) {
    const one = judge(item);
    if (one === 'pass') return one;
    if (one === 'unknown') outcome = one;
  }
  return outcome;
}

/** The outcome when all are needed. */
export function allOf(...outcomes: readonly Outcome[]): Outcome {
  if (outcomes.includes('fail')) return 'fail';
  return outcomes.includes('unknown') ? 'unknown' : 'pass';
}
