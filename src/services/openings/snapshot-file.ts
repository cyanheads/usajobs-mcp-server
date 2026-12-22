/**
 * @fileoverview The copy of the open announcements on disk, so that a new process can answer
 * without loading them again. It is one gzip file, replaced whole and checked whole, and several
 * processes may share it. The server works without it, so no failure here reaches a caller.
 * @module services/openings/snapshot-file
 */

import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { mkdir, open, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip, gzip } from 'node:zlib';
import { z } from '@cyanheads/mcp-ts-core';
import { logger, type RequestContext, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { storedAnnouncementSchema, withSearchText } from '../announcements/announcement.js';
import type { Listing } from './listing.js';

const FILE_NAME = 'openings.json.gz';
const DIRECTORY_NAME = 'usajobs-mcp-server';

/** Raise it with any change to `Announcement` or to how USAJOBS records are normalized. */
const FORMAT_VERSION = 1;

/** Ten times a real copy. Anything larger isn't one, and unpacking it could take all memory. */
const MAX_BYTES = 128 * 1024 * 1024;

/** Checked before the rest, which another version may have written in another form. */
const versionSchema = z.object({ version: z.literal(FORMAT_VERSION) });

const copySchema = z
  .object({
    as_of: z.iso.datetime().refine((asOf) => Date.parse(asOf) <= Date.now(), 'is in the future'),
    count: z.number(),
    skipped: z.int().nonnegative(),
    rows: z.array(storedAnnouncementSchema),
  })
  .refine(({ count, rows }) => count === rows.length, {
    path: ['count'],
    message: 'disagrees with the rows',
  });

const pack = promisify(gzip);
const unpack = promisify<Buffer, { maxOutputLength: number }, Buffer>(gunzip);

/** The one file, as one process sees it. */
export class SnapshotFile {
  readonly #directory: string | undefined;
  /** The file last read or written here, so that the same one is never unpacked twice. */
  #seen: string | undefined;

  /** @param directory - Where the file is kept. By default, the user's cache directory. */
  constructor(directory: string | undefined) {
    this.#directory = directory;
  }

  /**
   * The copy on disk, unless it is the one last read or written here. A copy that is damaged, or
   * was written by another version, counts as none. Never rejects.
   */
  async readNew(context: RequestContext): Promise<Listing | undefined> {
    try {
      await using file = await open(join(this.#resolveDirectory(), FILE_NAME));
      const stats = await file.stat();
      const identity = identify(stats);
      if (identity === this.#seen) return;
      this.#seen = identity;
      if (stats.size > MAX_BYTES) throw new Error(`The file has ${stats.size} bytes`);
      const json = await unpack(await file.readFile(), { maxOutputLength: MAX_BYTES });
      return toListing(JSON.parse(json.toString()));
    } catch (error) {
      if (!isMissing(error)) {
        logger.notice(
          'Ignored the saved copy of open announcements',
          withExtra(context, { cause: messageOf(error) }),
        );
      }
      return;
    }
  }

  /**
   * Puts this listing in place of the copy on disk. Another process sees the old copy or the new
   * one, never a part. Never rejects: if it fails, the old copy stays.
   */
  async write(listing: Listing, context: RequestContext): Promise<void> {
    let temporary: string | undefined;
    try {
      const directory = this.#resolveDirectory();
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const packed = await pack(toJson(listing));
      temporary = join(directory, `${FILE_NAME}.${randomUUID()}.tmp`);
      await writeFile(temporary, packed, { flag: 'wx', mode: 0o600 });
      const identity = identify(await stat(temporary));
      await rename(temporary, join(directory, FILE_NAME));
      this.#seen = identity;
    } catch (error) {
      // It may not exist, and the warning below already says that the directory has a problem.
      if (temporary) await Promise.allSettled([rm(temporary, { force: true })]);
      logger.warning(
        'Could not save a copy of the open announcements, so the next start loads them again',
        withExtra(context, { cause: messageOf(error) }),
      );
    }
  }

  /** Found only when needed, because a user without a home directory has no default. */
  #resolveDirectory(): string {
    return this.#directory ?? userCacheDirectory();
  }
}

/** Where this system keeps files that a program can make again. */
function userCacheDirectory(): string {
  const { LOCALAPPDATA, XDG_CACHE_HOME } = process.env;
  switch (process.platform) {
    case 'darwin':
      return join(homedir(), 'Library', 'Caches', DIRECTORY_NAME);
    case 'win32':
      return join(LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), DIRECTORY_NAME, 'Cache');
    default: {
      // The XDG specification says to ignore a relative path.
      const base =
        XDG_CACHE_HOME && isAbsolute(XDG_CACHE_HOME) ? XDG_CACHE_HOME : join(homedir(), '.cache');
      return join(base, DIRECTORY_NAME);
    }
  }
}

function toJson({ asOf, rows, skipped }: Listing): string {
  return JSON.stringify({
    version: FORMAT_VERSION,
    as_of: asOf,
    count: rows.length,
    skipped,
    rows: rows.map(({ searchText: _, ...stored }) => stored),
  });
}

function toListing(json: unknown): Listing {
  check(versionSchema, json);
  const { as_of, rows, skipped } = check(copySchema, json);
  return { asOf: as_of, rows: rows.map(withSearchText), skipped };
}

/** Parses, and on failure names the first problem only: every row could have one. */
function check<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  throw new Error(`${issue?.path.join('.')}: ${issue?.message}`);
}

/** Changes whenever the file is replaced, and stays the same when it is renamed. */
function identify({ ino, mtimeMs, size }: Stats): string {
  return `${ino}:${mtimeMs}:${size}`;
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
