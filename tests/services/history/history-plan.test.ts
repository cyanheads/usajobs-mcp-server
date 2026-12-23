/**
 * @fileoverview Tests for what only a caller of `readHistory()` can see: that a cancelled read
 * rejects, where the framework would answer the client the same whatever came back. How a scope
 * is read is tested through the tool.
 * @module tests/services/history/history-plan.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { expect, it } from 'vitest';
import { readHistory, resolveDates } from '@/services/history/history-plan.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import type { ScopePair } from '@/services/windows/scope-pairs.js';
import { inSeries } from '../../helpers/announcements.js';
import { track } from '../../helpers/clock.js';
import { SECOND } from '../../helpers/openings.js';
import { useServices } from '../../helpers/services.js';
import { sparseAnnouncement } from '../../helpers/usajobs-records.js';
import { expectCancelled } from '../../helpers/windows.js';

const { advance, archive } = useServices();

it.each<[string, ScopePair[], number, number]>([
  ['its size is read', [{ series: '1360' }], 2, 1],
  ['it is counted by year', [{ series: '1360' }], 7, 4],
  ['the whole government is counted by year', [], 2, 4],
])('rejects when the caller cancels while %s', async (_, pairs, seconds, underWay) => {
  archive.thin = true;
  archive.records = Array.from({ length: 10_001 }, (_, index) =>
    sparseAnnouncement({ usajobsControlNumber: 1 + index, ...inSeries('1360') }),
  );
  archive.latency = () => 5 * SECOND;
  const owner = new AbortController();
  using deadline = new Deadline(owner.signal);
  const options = { context: createMockContext(), deadline };
  const reading = track(readHistory(pairs, resolveDates(undefined, undefined), options));
  await advance(seconds * SECOND);
  expect(archive.inFlight).toHaveLength(underWay);

  const reason = new Error('Changed my mind');
  owner.abort(reason);
  await advance(1);

  if (reading.result?.status !== 'rejected') throw new Error('It did not reject');
  expectCancelled(reading.result.reason, reason);
});
