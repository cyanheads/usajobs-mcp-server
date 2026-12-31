/**
 * @fileoverview Tests for `SnapshotFile` over a real directory: what it writes and where, what it
 * refuses to read and why, and what a failed write leaves behind.
 * @module tests/services/openings/snapshot-file.test
 */

import { mkdir, mkdtemp, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeAnnouncement } from '@/services/announcements/announcement.js';
import type { Listing } from '@/services/openings/listing.js';
import { SnapshotFile } from '@/services/openings/snapshot-file.js';
import { rawAnnouncementSchema } from '@/services/usajobs/raw-schemas.js';
import {
  type AnnouncementRecord,
  announcement,
  sparseAnnouncement,
} from '../../helpers/usajobs-records.js';

/** The real `writeFile`, except where a test has the disk fill up. */
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, writeFile: vi.fn(actual.writeFile) };
});

/** The real home directory, except where a test names one. Bun reads `HOME` once, at the start. */
vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>();
  return { ...actual, homedir: vi.fn(actual.homedir) };
});

const NAME = 'openings.json.gz';
const NOW = '2026-12-22T17:00:00.000Z';

const context = createMockContext();
let directory: string;
let path: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'usajobs-file-'));
  path = join(directory, NAME);
  vi.useFakeTimers({ now: Date.parse(NOW), toFake: ['Date'] });
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

const listingOf = (asOf: string, ...records: AnnouncementRecord[]): Listing => ({
  asOf,
  rows: records.map((record) => normalizeAnnouncement(rawAnnouncementSchema.parse(record))),
  skipped: 2,
});

/** The copy as another process would read it. */
const readAnew = () => new SnapshotFile(directory).readNew(context);

/** A copy on disk that is as it should be, for a test to spoil. */
const goodCopy = (): Record<string, unknown> => ({
  version: 4,
  as_of: NOW,
  count: 1,
  skipped: 0,
  rows: [
    {
      controlNumber: '900000001',
      title: 'Tide Table Clerk',
      departmentName: 'Department of Invented Affairs',
      departmentCode: 'QX',
      series: [],
      openTo: [],
      locations: [],
      opens: '2026-12-14',
      closes: '2027-01-08',
    },
  ],
});

describe('the copy', () => {
  it('comes back to another process as it was', async () => {
    const listing = listingOf(NOW, announcement(), sparseAnnouncement({ usajobsControlNumber: 2 }));

    await new SnapshotFile(directory).write(listing, context);

    expect(await readAnew()).toEqual(listing);
  });

  it('holds what is needed to make the listing again, and nothing else', async () => {
    await new SnapshotFile(directory).write(listingOf(NOW, sparseAnnouncement()), context);

    expect(JSON.parse(gunzipSync(await readFile(path)).toString())).toEqual({
      ...goodCopy(),
      skipped: 2,
    });
  });

  it('preserves explicit false flags across processes', async () => {
    const [row] = goodCopy().rows as [Record<string, unknown>];
    const terms = {
      serviceType: 'Excepted',
      travel: '25% or less',
      supervisory: false,
      applyOnUsajobs: false,
    };
    await writeFile(
      path,
      gzipSync(JSON.stringify({ ...goodCopy(), rows: [{ ...row, ...terms }] })),
    );

    expect((await readAnew())?.rows).toMatchObject([terms]);
  });

  it('is alone in its directory, and only its user can read either', async () => {
    const nested = join(directory, 'made', 'for it');

    await new SnapshotFile(nested).write(listingOf(NOW, sparseAnnouncement()), context);

    expect(await readdir(nested)).toEqual([NAME]);
    expect((await stat(nested)).mode & 0o777).toBe(0o700);
    expect((await stat(join(nested, NAME))).mode & 0o777).toBe(0o600);
  });

  it('is read once, and again only when it has been replaced', async () => {
    const [mine, other] = [new SnapshotFile(directory), new SnapshotFile(directory)];
    await mine.write(listingOf(NOW, sparseAnnouncement()), context);

    expect(await mine.readNew(context)).toBeUndefined();
    expect(await other.readNew(context)).toMatchObject({ asOf: NOW });
    expect(await other.readNew(context)).toBeUndefined();

    await other.write(listingOf('2026-12-22T16:00:00.000Z', sparseAnnouncement()), context);
    expect(await mine.readNew(context)).toMatchObject({ asOf: '2026-12-22T16:00:00.000Z' });
    expect(await other.readNew(context)).toBeUndefined();
  });

  it('counts as none, without a word in the log, when there is no file or directory', async () => {
    const notice = vi.spyOn(logger, 'notice');

    expect(await readAnew()).toBeUndefined();
    expect(await new SnapshotFile(join(directory, 'missing')).readNew(context)).toBeUndefined();

    expect(notice).not.toHaveBeenCalled();
  });
});

describe('a copy that is not one', () => {
  /** Puts these bytes in the place of the copy, and returns why they were ignored. */
  async function reasonToIgnore(bytes: Uint8Array): Promise<unknown> {
    const notice = vi.spyOn(logger, 'notice');
    await writeFile(path, bytes);
    expect(await readAnew()).toBeUndefined();
    expect(notice).toHaveBeenCalledOnce();
    return notice.mock.calls[0]?.[1];
  }
  const packed = (copy: unknown) => gzipSync(JSON.stringify(copy));
  const [row] = goodCopy().rows as [Record<string, unknown>];

  it('is judged against one that is accepted', async () => {
    await writeFile(path, packed(goodCopy()));

    expect(await readAnew()).toEqual({
      asOf: NOW,
      rows: [{ ...row, searchText: 'tide table clerk department of invented affairs' }],
      skipped: 0,
    });
  });

  it.each<[string, Record<string, unknown>, RegExp]>([
    ['an older version (1)', { version: 1 }, /^version: /],
    ['an older version (2)', { version: 2 }, /^version: /],
    ['the prior version without application flags', { version: 3 }, /^version: /],
    ['another version in another form', { version: 5, rows: 'elsewhere' }, /^version: /],
    ['no version', { version: undefined }, /^version: /],
    ['more rows than it counted', { count: 0 }, /^count: disagrees with the rows/],
    ['fewer rows than it counted', { count: 2 }, /^count: disagrees with the rows/],
    ['a time to come', { as_of: '2026-12-22T17:00:00.001Z' }, /^as_of: is in the future/],
    ['no real time', { as_of: 'noon' }, /^as_of: /],
    ['no time', { as_of: undefined }, /^as_of: /],
    ['no rows', { rows: undefined }, /^rows: /],
    ['less than nothing skipped', { skipped: -1 }, /^skipped: /],
    ['a row without a title', { rows: [{ ...row, title: undefined }] }, /^rows\.0\.title: /],
    ['a row with no real date', { rows: [{ ...row, closes: '2027-02-30' }] }, /^rows\.0\.closes: /],
  ])('is ignored with %s', async (_, change, reason) => {
    expect(await reasonToIgnore(packed({ ...goodCopy(), ...change }))).toMatchObject({
      extra: { cause: expect.stringMatching(reason) },
    });
  });

  it.each<[string, () => Uint8Array, RegExp]>([
    ['nothing in it', () => new Uint8Array(), /unexpected end of file/],
    ['plain text', () => Buffer.from(JSON.stringify(goodCopy())), /incorrect header check/],
    ['its end missing', () => packed(goodCopy()).subarray(0, -9), /unexpected end of file/],
    ['damage in the middle', () => packed(goodCopy()).fill(0xff, 40, 60), /./],
    ['half its JSON', () => gzipSync(JSON.stringify(goodCopy()).slice(0, 90)), /JSON/],
    ['a list', () => packed([]), /expected object/],
    ['null', () => packed(null), /expected object/],
  ])('is ignored with %s', async (_, bytes, reason) => {
    expect(await reasonToIgnore(bytes())).toMatchObject({
      extra: { cause: expect.stringMatching(reason) },
    });
  });

  it('is ignored unread when the file itself is larger than that', async () => {
    const notice = vi.spyOn(logger, 'notice');
    await writeFile(path, packed(goodCopy()));
    await truncate(path, 128 * 1024 * 1024 + 1);

    expect(await readAnew()).toBeUndefined();
    expect(notice.mock.calls[0]?.[1]).toMatchObject({
      extra: { cause: 'The file has 134217729 bytes' },
    });
  });

  it('is looked at once, and replaced by the next write', async () => {
    const notice = vi.spyOn(logger, 'notice');
    const file = new SnapshotFile(directory);
    await writeFile(path, 'damaged');
    await file.readNew(context);
    await file.readNew(context);
    expect(notice).toHaveBeenCalledOnce();

    await file.write(listingOf(NOW, sparseAnnouncement()), context);

    expect(await readAnew()).toMatchObject({ asOf: NOW });
  });
});

describe('a write that fails', () => {
  const later = () => listingOf('2026-12-22T16:59:00.000Z', announcement());

  it('partway leaves the old copy whole and nothing beside it', async () => {
    const file = new SnapshotFile(directory);
    await file.write(listingOf('2026-12-22T14:00:00.000Z', sparseAnnouncement()), context);
    const before = await readFile(path);
    const warning = vi.spyOn(logger, 'warning');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    let written = '';
    vi.mocked(writeFile).mockImplementationOnce(async (target, data, options) => {
      written = String(target);
      await actual.writeFile(written, (data as Buffer).subarray(0, 100), options);
      expect((await actual.stat(written)).size).toBe(100);
      throw new Error('ENOSPC: no space left on device, write');
    });

    await file.write(later(), context);

    expect(written).toMatch(/^.+openings\.json\.gz\..+\.tmp$/);
    expect(await readdir(directory)).toEqual([NAME]);
    expect(await readFile(path)).toEqual(before);
    expect(warning).toHaveBeenCalledOnce();
    expect(warning.mock.calls[0]?.[1]).toMatchObject({
      extra: { cause: 'ENOSPC: no space left on device, write' },
    });
  });

  it('to take the place of the old copy leaves nothing beside it', async () => {
    // A directory can't be replaced by a file.
    await mkdir(join(path, 'in the way'), { recursive: true });

    await new SnapshotFile(directory).write(later(), context);

    expect(await readdir(directory)).toEqual([NAME]);
    expect(await readdir(path)).toEqual(['in the way']);
  });

  it('can be made good by the next one', async () => {
    const file = new SnapshotFile(directory);
    vi.mocked(writeFile).mockRejectedValueOnce(new Error('EIO: i/o error, write'));
    await file.write(later(), context);
    expect(await readdir(directory)).toEqual([]);

    await file.write(later(), context);

    expect(await readAnew()).toEqual(later());
  });
});

describe('the directory, when none is set', () => {
  const { platform } = process;
  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: platform });
  });

  it.each<[string, NodeJS.Platform, Record<string, string>, string]>([
    ['on macOS', 'darwin', {}, 'Library/Caches/usajobs-mcp-server'],
    ['on Linux', 'linux', {}, '.cache/usajobs-mcp-server'],
    [
      'on Linux with a cache of its own',
      'linux',
      { XDG_CACHE_HOME: '~/xdg' },
      'xdg/usajobs-mcp-server',
    ],
    [
      'on Linux with a relative one',
      'linux',
      { XDG_CACHE_HOME: 'xdg' },
      '.cache/usajobs-mcp-server',
    ],
    ['on Windows', 'win32', { LOCALAPPDATA: '~/Local' }, 'Local/usajobs-mcp-server/Cache'],
    ['on a bare Windows', 'win32', {}, 'AppData/Local/usajobs-mcp-server/Cache'],
  ])('is the cache of the user %s', async (_, system, variables, expected) => {
    vi.mocked(homedir).mockReturnValue(directory);
    // Without this, a stub that doesn't work would have the test write to the real cache.
    if (homedir() !== directory) throw new Error('The home directory is not the test directory');
    for (const name of ['XDG_CACHE_HOME', 'LOCALAPPDATA']) {
      vi.stubEnv(name, variables[name]?.replace('~', directory));
    }
    Object.defineProperty(process, 'platform', { value: system });

    await new SnapshotFile(undefined).write(listingOf(NOW, sparseAnnouncement()), context);

    expect(await readdir(join(directory, expected))).toEqual([NAME]);
    expect(await new SnapshotFile(undefined).readNew(context)).toMatchObject({ asOf: NOW });
  });
});
