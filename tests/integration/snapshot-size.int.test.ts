/**
 * @fileoverview Tests for the most that a saved copy of the open announcements may unpack to.
 * They unpack 128 MB for real, in 16 KB steps, which takes longer than a unit test should.
 * @module tests/integration/snapshot-size.int.test
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SnapshotFile } from '@/services/openings/snapshot-file.js';

const LIMIT_BYTES = 128 * 1024 * 1024;
const BLOCK_BYTES = 1024 * 1024;

let directory: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'usajobs-size-'));
});

afterEach(() => rm(directory, { recursive: true, force: true }));

/** An empty but good copy, with blanks after it up to this many bytes. In JSON they mean nothing. */
function copyOf(bytes: number): Uint8Array {
  const json = JSON.stringify({
    version: 1,
    as_of: '2026-12-22T09:00:00.000Z',
    count: 0,
    skipped: 0,
    rows: [],
  });
  const blanks = bytes - json.length;
  // Gzip files can follow one another, so one packed block does for all.
  const block = gzipSync(Buffer.alloc(BLOCK_BYTES, ' '));
  return Buffer.concat([
    gzipSync(json),
    ...Array.from({ length: Math.floor(blanks / BLOCK_BYTES) }, () => block),
    gzipSync(Buffer.alloc(blanks % BLOCK_BYTES, ' ')),
  ]);
}

describe('a saved copy', () => {
  it.each([
    ['is read when it unpacks to 128 MB', LIMIT_BYTES, { rows: [], skipped: 0 }],
    ['is ignored when it unpacks to one byte more', LIMIT_BYTES + 1, undefined],
  ])('%s', async (_, bytes, listing) => {
    await writeFile(join(directory, 'openings.json.gz'), copyOf(bytes));

    const read = await new SnapshotFile(directory).readNew(createMockContext());

    expect(read).toEqual(listing && { asOf: '2026-12-22T09:00:00.000Z', ...listing });
  });
});
