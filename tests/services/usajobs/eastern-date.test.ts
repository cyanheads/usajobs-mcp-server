/**
 * @fileoverview Tests for the date USAJOBS is on.
 * @module tests/services/usajobs/eastern-date.test
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { todayEastern } from '@/services/usajobs/eastern-date.js';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe('todayEastern', () => {
  it.each([
    ['the last moment of a winter day', '2026-12-22T04:59:59.999Z', '2026-12-21'],
    ['winter midnight', '2026-12-22T05:00:00.000Z', '2026-12-22'],
    ['the last moment of a summer day', '2026-07-01T03:59:59.999Z', '2026-06-30'],
    ['summer midnight', '2026-07-01T04:00:00.000Z', '2026-07-01'],
    ['the last moment of a year', '2027-01-01T04:59:59.999Z', '2026-12-31'],
    ['a new year', '2027-01-01T05:00:00.000Z', '2027-01-01'],
    ['midnight before the clocks go forward', '2026-03-08T05:00:00.000Z', '2026-03-08'],
    ['midnight after the clocks go forward', '2026-03-09T04:00:00.000Z', '2026-03-09'],
    ['midnight after the clocks go back', '2026-11-02T05:00:00.000Z', '2026-11-02'],
    ['a leap day', '2028-02-29T12:00:00.000Z', '2028-02-29'],
  ])('at %s', (_, now, expected) => {
    vi.useFakeTimers({ now: Date.parse(now) });

    expect(todayEastern()).toBe(expected);
  });

  it.each(['Pacific/Auckland', 'Pacific/Honolulu', 'UTC'])(
    'does not depend on a server clock in %s',
    (timeZone) => {
      vi.stubEnv('TZ', timeZone);
      vi.useFakeTimers({ now: Date.parse('2026-12-22T04:30:00Z') });

      expect(todayEastern()).toBe('2026-12-21');
    },
  );
});
