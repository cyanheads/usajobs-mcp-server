/**
 * @fileoverview Tests for the words that say how far a read has come.
 * @module tests/services/windows/page-progress.test
 */

import { expect, it } from 'vitest';
import { describeProgress } from '@/services/windows/page-progress.js';

it.each([
  [{ pagesRead: 5, pagesTotal: 9 }, '5 of 9 pages are in'],
  [{ pagesRead: 0, pagesTotal: 9 }, '0 of 9 pages are in'],
  [{ pagesRead: 1, pagesTotal: 9 }, '1 of 9 pages are in'],
  [{ pagesRead: 1 }, '1 page is in'],
  [{ pagesRead: 0 }, '0 pages are in'],
  [{ pagesRead: 2, pagesTotal: undefined }, '2 pages are in'],
])('%o: %s', (progress, words) => {
  expect(describeProgress(progress)).toBe(words);
});
