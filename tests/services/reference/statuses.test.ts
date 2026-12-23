/**
 * @fileoverview Tests for the table of statuses: the names a caller can use for each, and that
 * they agree with the values of the `statuses` filter and with what announcements publish.
 * @module tests/services/reference/statuses.test
 */

import { describe, expect, it } from 'vitest';
import { STATUSES } from '@/services/announcements/filters.js';
import { toWords } from '@/services/announcements/word-match.js';
import { ANNOUNCEMENT_STATUSES, STATUS_ALIASES } from '@/services/reference/statuses.js';

describe('the names a caller can use', () => {
  it.each([
    // The codes and labels that the statuses topic prints.
    ['1', 'accepting-applications'],
    ['2', 'job-closed'],
    ['3', 'applications-under-review'],
    ['4', 'job-canceled'],
    ['5', 'candidate-selected'],
    ['none', 'not-published'],
    ['Accepting applications', 'accepting-applications'],
    ['Job closed', 'job-closed'],
    ['Applications under review', 'applications-under-review'],
    ['Job canceled', 'job-canceled'],
    ['Candidate selected', 'candidate-selected'],
    ['No status', 'not-published'],
    // The published code list has its own names for two of them.
    ['Reviewing applications', 'applications-under-review'],
    ['Hiring complete', 'candidate-selected'],
    // What counts by status print for an announcement without one.
    ['not published', 'not-published'],
    ['canceled', 'job-canceled'],
    ['cancelled', 'job-canceled'],
    ['job cancelled', 'job-canceled'],
    ['closed', 'job-closed'],
    ['under review', 'applications-under-review'],
    ['selected', 'candidate-selected'],
  ])('include %s for %s', (name, value) => {
    expect(STATUS_ALIASES).toContainEqual([name, value]);
  });

  it('stand for one status each', () => {
    const valueByName = new Map<string, string>(STATUSES.map((value) => [value, value]));
    for (const [name, value] of STATUS_ALIASES) {
      const key = toWords(name).join('-');
      expect(valueByName.get(key) ?? value, name).toBe(value);
      valueByName.set(key, value);
    }
  });

  it.each(['open', 'filled', 'hired', 'withdrawn'])('do not include %s', (name) => {
    expect(STATUS_ALIASES.map(([one]) => one.toLowerCase())).not.toContain(name);
  });
});

it('has each value of the statuses filter once, in the same order', () => {
  expect(ANNOUNCEMENT_STATUSES.map(({ value }) => value)).toEqual([...STATUSES]);
});
