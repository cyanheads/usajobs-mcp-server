/**
 * @fileoverview Tests for `OpeningsSnapshot` and its copy on disk: a process that starts from the
 * copy, how old one may be, copies that other processes save, and a directory it can't write to.
 * @module tests/services/openings/openings-copy.test
 */

import { existsSync } from 'node:fs';
import { chmod, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { normalizeAnnouncement } from '@/services/announcements/announcement.js';
import { SnapshotFile } from '@/services/openings/snapshot-file.js';
import { rawAnnouncementSchema } from '@/services/usajobs/raw-schemas.js';
import { until } from '../../helpers/clock.js';
import {
  HOUR,
  NOON,
  openingIn,
  pageName,
  pagesOf,
  SECOND,
  useOpenings,
} from '../../helpers/openings.js';
import { type AnnouncementRecord, announcement } from '../../helpers/usajobs-records.js';

const openings = useOpenings();
const { answerAtOnce, archive, ask, finish, load, open, started } = openings;

const clockTo = (ms: number) => vi.advanceTimersByTimeAsync(NOON + ms - Date.now());
const filePath = () => join(openings.directory, 'openings.json.gz');

/** Saves a copy as another process would, as of this many milliseconds after noon. */
async function anotherSaves(asOfMs: number, ...records: AnnouncementRecord[]): Promise<void> {
  const listing = {
    asOf: new Date(NOON + asOfMs).toISOString(),
    rows: records.map((record) => normalizeAnnouncement(rawAnnouncementSchema.parse(record))),
    skipped: 0,
  };
  await new SnapshotFile(openings.directory).write(listing, createMockContext());
}
const fromAnother = openingIn('B', 77, { positionTitle: 'From another process' });
/** Waits until a snapshot has saved its first listing, or that could land on top of another's. */
const ownCopySaved = () => until(() => existsSync(filePath()));
const savedAsOf = async () =>
  (await new SnapshotFile(openings.directory).readNew(createMockContext()))?.asOf;

describe('a new process', () => {
  it('answers from the copy, whole and without a request', async () => {
    archive.thin = false;
    archive.records = [
      announcement(),
      openingIn('D', 3),
      openingIn('E', 1, { positionTitle: 'Night Harbor Pilot', positionOpeningStatus: null }),
    ];
    const first = open();
    const loaded = await load(first);
    await first.dispose();
    const before = archive.requests.length;

    const answer = await answerAtOnce(open());

    expect(answer).toEqual(loaded);
    expect(answer).toHaveProperty('openings.rows.length', 3);
    expect(archive.requests).toHaveLength(before);
  });

  it.each([
    ['without a load, just before it is three hours old', 3 * HOUR - 1, false],
    ['and starts a load, once it is three hours old', 3 * HOUR, true],
    ['and starts a load, just before it is 36 hours old', 36 * HOUR - 1, true],
  ])('answers from the copy %s', async (_, ageMs, refreshing) => {
    await anotherSaves(0, fromAnother);
    vi.setSystemTime(NOON + ageMs);
    const snapshot = open();

    expect(await answerAtOnce(snapshot)).toMatchObject({
      state: 'ready',
      refreshing,
      openings: { rows: [{ title: 'From another process' }] },
    });
    await finish(snapshot);
    expect(archive.requests).toHaveLength(refreshing ? 6 : 0);
  });

  it('waits for a load when the copy is 36 hours old', async () => {
    await anotherSaves(0, fromAnother);
    vi.setSystemTime(NOON + 36 * HOUR);
    const snapshot = open();

    expect(await snapshot.peek()).toBeUndefined();
    expect(await load(snapshot)).toMatchObject({ state: 'ready', openings: { rows: [] } });
    expect(archive.requests).toHaveLength(6);
  });

  it('leaves out what closed since the copy was saved the day before', async () => {
    await anotherSaves(
      0,
      openingIn('A', 1, { positionTitle: 'Closed', positionCloseDate: '2026-12-22' }),
      openingIn('A', 2, { positionTitle: 'Still open', positionCloseDate: '2026-12-23' }),
    );
    vi.setSystemTime(Date.parse('2026-12-23T05:00:00Z'));
    const snapshot = open();

    expect((await snapshot.peek())?.rows.map(({ title }) => title)).toEqual(['Still open']);
    expect(await snapshot.coverage()).toMatchObject({ announcements: 1 });
  });

  it('loads when the copy is damaged, and puts a good one in its place', async () => {
    archive.records = pagesOf();
    await writeFile(filePath(), 'damaged');
    const snapshot = open();

    expect(await load(snapshot)).toMatchObject({ state: 'ready' });
    await snapshot.dispose();

    expect(await savedAsOf()).toBe('2026-12-22T17:00:00.000Z');
  });

  it('over HTTP loads nothing at launch from a fresh copy, but does when that is three hours old', async () => {
    await anotherSaves(-HOUR, fromAnother);
    const snapshot = open();

    snapshot.start('http');
    await finish(snapshot);
    expect(await snapshot.coverage()).toEqual({
      state: 'fresh',
      asOf: '2026-12-22T16:00:00.000Z',
      announcements: 1,
      skipped: 0,
    });
    await clockTo(2 * HOUR - 1);
    expect(archive.requests).toEqual([]);

    await clockTo(2 * HOUR);
    await finish(snapshot);
    expect(archive.requests[0]?.at).toBe(NOON + 2 * HOUR);
    expect(await snapshot.coverage()).toMatchObject({ asOf: '2026-12-22T19:00:00.000Z' });
  });

  it('over HTTP serves an aging copy while it loads at launch', async () => {
    await anotherSaves(-4 * HOUR, fromAnother);
    archive.latency = () => 2000;
    const snapshot = open();

    snapshot.start('http');
    await started();

    expect(await answerAtOnce(snapshot)).toMatchObject({
      state: 'ready',
      refreshing: true,
      openings: { asOf: '2026-12-22T13:00:00.000Z' },
    });
    await finish(snapshot);
    expect(archive.requests).toHaveLength(6);
  });
});

describe('a copy saved by another process', () => {
  it('takes the place of a refresh', async () => {
    const snapshot = open();
    await load(snapshot);
    await ownCopySaved();
    await anotherSaves(2 * HOUR, fromAnother);

    // Until the listing in memory is old, nothing looks for another.
    vi.setSystemTime(NOON + 3 * HOUR - 1);
    expect(await answerAtOnce(snapshot)).toMatchObject({
      refreshing: false,
      openings: { asOf: '2026-12-22T17:00:00.000Z' },
    });
    vi.setSystemTime(NOON + 3 * HOUR);
    snapshot.refresh();
    await finish(snapshot);

    expect(archive.requests).toHaveLength(6);
    expect(await answerAtOnce(snapshot)).toMatchObject({
      refreshing: false,
      openings: { asOf: '2026-12-22T19:00:00.000Z', rows: [{ title: 'From another process' }] },
    });
  });

  it('puts off the next load over HTTP until it is three hours old itself', async () => {
    const snapshot = open();
    snapshot.start('http');
    await finish(snapshot);
    await ownCopySaved();
    await anotherSaves(2 * HOUR, fromAnother);

    await clockTo(3 * HOUR);
    await finish(snapshot);
    await clockTo(5 * HOUR - 1);
    expect(archive.requests).toHaveLength(6);

    await clockTo(5 * HOUR);
    await finish(snapshot);
    expect(archive.requests[6]?.at).toBe(NOON + 5 * HOUR);
  });

  it('is served during the refresh when it is newer than the listing in memory, but not fresh', async () => {
    const snapshot = open();
    await load(snapshot);
    await ownCopySaved();
    await anotherSaves(2 * HOUR, fromAnother);
    vi.setSystemTime(NOON + 7 * HOUR);
    archive.latency = () => 2000;

    snapshot.refresh();
    await started();

    expect(await answerAtOnce(snapshot)).toMatchObject({
      refreshing: true,
      openings: { asOf: '2026-12-22T19:00:00.000Z' },
    });
    await finish(snapshot);
    expect(await snapshot.coverage()).toMatchObject({ asOf: '2026-12-23T00:00:00.000Z' });
  });

  it('is left alone when it is older than the listing in memory', async () => {
    const snapshot = open();
    await load(snapshot);
    await ownCopySaved();
    await anotherSaves(-HOUR, fromAnother);
    vi.setSystemTime(NOON + 3 * HOUR);
    archive.latency = () => 2000;

    snapshot.refresh();
    await started();

    expect(await answerAtOnce(snapshot)).toMatchObject({
      refreshing: true,
      openings: { asOf: '2026-12-22T17:00:00.000Z', rows: [] },
    });
    await finish(snapshot);
    expect(archive.requests).toHaveLength(12);
  });

  it('answers everyone who waits for a load once a new call finds it, and outlives that load', async () => {
    archive.records = pagesOf();
    archive.latency = () => 5000;
    const snapshot = open();
    const waiting = await ask(snapshot);
    await started();
    await clockTo(4 * SECOND);
    await anotherSaves(3 * SECOND, fromAnother);

    const finding = await ask(snapshot);
    const answers = await Promise.all([waiting.promise, finding.promise]);

    for (const answer of answers) {
      expect(answer).toMatchObject({
        state: 'ready',
        refreshing: true,
        openings: { asOf: '2026-12-22T17:00:03.000Z' },
      });
    }
    // The load began three seconds before the copy, so its listing is the older one.
    await finish(snapshot);
    expect(archive.requests.map(pageName)).toEqual(['A1', 'B1', 'C1', 'D1', 'E1', 'F1']);
    expect(await snapshot.coverage()).toMatchObject({ asOf: '2026-12-22T17:00:03.000Z' });
    await snapshot.dispose();
    expect(await savedAsOf()).toBe('2026-12-22T17:00:03.000Z');
  });
});

describe('a directory it cannot write to', () => {
  afterEach(() => chmod(openings.directory, 0o700));

  it('is no reason not to serve, and keeps the old copy whole', async () => {
    archive.records = pagesOf();
    await anotherSaves(0, fromAnother);
    const before = await readFile(filePath());
    await chmod(openings.directory, 0o500);
    vi.setSystemTime(NOON + 4 * HOUR);
    const snapshot = open();

    snapshot.refresh();
    await finish(snapshot);
    await snapshot.dispose();

    expect(await snapshot.coverage()).toMatchObject({
      state: 'fresh',
      asOf: '2026-12-22T21:00:00.000Z',
      announcements: 6,
    });
    expect(await readdir(openings.directory)).toEqual(['openings.json.gz']);
    expect(await readFile(filePath())).toEqual(before);
  });

  it('is no reason not to serve when it cannot even be made', async () => {
    archive.records = pagesOf();
    const file = join(openings.directory, 'a file');
    await writeFile(file, '');
    const snapshot = open(join(file, 'cache'));

    expect(await load(snapshot)).toMatchObject({ state: 'ready' });
    expect(await answerAtOnce(snapshot)).toMatchObject({ state: 'ready' });
    expect(archive.requests).toHaveLength(6);
  });
});
