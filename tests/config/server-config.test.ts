/**
 * @fileoverview Tests for the settings that say where the copy of open announcements is kept and
 * what becomes of a `limit` over the cap.
 * @module tests/config/server-config.test
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getServerConfig, readToolGates } from '@/config/server-config.js';

/*
 * The first read loads `.env` from the working directory, once. From an empty one, no setting of
 * whoever runs the tests can change what they see.
 */
const startedIn = process.cwd();
let empty: string;

beforeAll(async () => {
  empty = await mkdtemp(join(tmpdir(), 'usajobs-config-'));
  process.chdir(empty);
});

afterAll(async () => {
  process.chdir(startedIn);
  await rm(empty, { recursive: true, force: true });
});

afterEach(() => vi.unstubAllEnvs());

describe('USAJOBS_CACHE_DIR', () => {
  it('is taken as it is written', () => {
    vi.stubEnv('USAJOBS_CACHE_DIR', '/var/cache/usa jobs');

    expect(getServerConfig().cacheDir).toBe('/var/cache/usa jobs');
  });

  it.each([
    ['missing', undefined],
    ['blank', ''],
  ])("means the user's cache directory when it is %s", (_, value) => {
    vi.stubEnv('USAJOBS_CACHE_DIR', value);

    expect(getServerConfig().cacheDir).toBeUndefined();
  });
});

describe('USAJOBS_CLAMP_LIMITS', () => {
  // Reading the gates sets this one where nobody has. Stubbed, it is put back.
  beforeEach(() => vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none'));

  it.each([
    ['missing', undefined, true],
    ['empty', '', true],
    ['blank', '  ', true],
    ['a placeholder nobody filled in', `\${user_config.clamp_limits}`, true],
    ['true', 'true', true],
    ['on', 'ON', true],
    ['false', 'false', false],
    ['FALSE', 'FALSE', false],
    ['0', '0', false],
    ['no', 'no', false],
  ])('serves a limit over the cap at the cap unless it is turned off: %s', (_, value, isOn) => {
    vi.stubEnv('USAJOBS_CLAMP_LIMITS', value);

    expect(readToolGates().clampLimits).toBe(isOn);
    expect(getServerConfig().clampLimits).toBe(isOn);
  });

  it('is on with a wrong value, which stops the start by its name', () => {
    vi.stubEnv('USAJOBS_CLAMP_LIMITS', 'maybe');

    expect(readToolGates()).toEqual({ canvas: false, clampLimits: true, dataframeDrop: false });

    expect(() => getServerConfig()).toThrow(/USAJOBS_CLAMP_LIMITS/);
  });

  it('is named beside every other wrong value', () => {
    vi.stubEnv('USAJOBS_CLAMP_LIMITS', 'maybe');
    vi.stubEnv('USAJOBS_DATAFRAME_DROP_ENABLED', 'perhaps');

    expect(() => getServerConfig()).toThrow(
      /USAJOBS_CLAMP_LIMITS[\s\S]*USAJOBS_DATAFRAME_DROP_ENABLED/,
    );
  });
});
