/**
 * @fileoverview Tests for the settings that decide whether SQL and the drop tool are offered, read
 * before the server starts, and that the framework makes a canvas exactly when SQL is offered.
 * @module tests/config/canvas-gates.test
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCanvasService } from '@cyanheads/mcp-ts-core/canvas';
import { config, parseConfig, resetConfig } from '@cyanheads/mcp-ts-core/config';
import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getServerConfig, readToolGates } from '@/config/server-config.js';
import { disposeCanvasBridge, initCanvasBridge } from '@/services/canvas-bridge/canvas-bridge.js';

/*
 * The first read loads `.env` from the working directory, once. From an empty one, no setting of
 * whoever runs the tests can change what they see.
 */
const startedIn = process.cwd();
let empty: string;

beforeAll(async () => {
  empty = await mkdtemp(join(tmpdir(), 'usajobs-gates-'));
  process.chdir(empty);
});

afterAll(async () => {
  process.chdir(startedIn);
  await rm(empty, { recursive: true, force: true });
});

// Stubbed first, so that what `readToolGates()` sets itself is taken back as well.
beforeEach(() => {
  vi.stubEnv('CANVAS_PROVIDER_TYPE', undefined);
  vi.stubEnv('USAJOBS_DATAFRAME_DROP_ENABLED', undefined);
  resetConfig();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetConfig();
});

describe('SQL', () => {
  it.each([
    ['unset', undefined, true],
    ['empty', '', true],
    ['blank', '  ', true],
    ['a placeholder nobody filled in', `\${user_config.canvas}`, true],
    ['duckdb', 'duckdb', true],
    ['none', 'none', false],
  ])('is offered when there is a canvas for it: %s', async (_, value, isOn) => {
    vi.stubEnv('CANVAS_PROVIDER_TYPE', value);

    expect(readToolGates().canvas).toBe(isOn);

    const canvas = createCanvasService(parseConfig());
    expect(canvas !== undefined).toBe(isOn);
    await canvas?.shutdown(createMockContext());
  });

  it('is turned on for a framework that has read its settings already', () => {
    // Read once and kept, unlike what `parseConfig()` returns.
    expect(config.canvas.providerType).toBe('none');

    readToolGates();

    expect(process.env.CANVAS_PROVIDER_TYPE).toBe('duckdb');
    expect(config.canvas.providerType).toBe('duckdb');
  });

  it('stays as somebody set it', () => {
    vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none');

    readToolGates();

    expect(process.env.CANVAS_PROVIDER_TYPE).toBe('none');
  });

  it('leaves a wrong value for the framework to refuse', () => {
    vi.stubEnv('CANVAS_PROVIDER_TYPE', 'duck');

    expect(() => readToolGates()).not.toThrow();

    expect(() => parseConfig()).toThrow(/CANVAS_PROVIDER_TYPE/);
  });
});

describe('the row limit of the canvas', () => {
  const start = async () => {
    readToolGates();
    const settings = parseConfig();
    const canvas = createCanvasService(settings);
    try {
      initCanvasBridge(canvas, settings.canvas.defaultRowLimit);
    } finally {
      disposeCanvasBridge();
      await canvas?.shutdown(createMockContext());
    }
  };

  it.each([undefined, '1000'])('can be as low as what a query can ask for: %s', async (value) => {
    vi.stubEnv('CANVAS_DEFAULT_ROW_LIMIT', value);
    await expect(start()).resolves.toBeUndefined();
  });

  it('stops the start by its name when it is lower', async () => {
    vi.stubEnv('CANVAS_DEFAULT_ROW_LIMIT', '999');
    await expect(start()).rejects.toThrow(
      'CANVAS_DEFAULT_ROW_LIMIT is 999, but a SQL query here can ask for 1000 rows.',
    );
  });

  it('makes no difference without SQL', async () => {
    vi.stubEnv('CANVAS_PROVIDER_TYPE', 'none');
    vi.stubEnv('CANVAS_DEFAULT_ROW_LIMIT', '1');
    await expect(start()).resolves.toBeUndefined();
  });
});

describe('dropping', () => {
  it.each([
    ['unset', undefined, false],
    ['blank', ' ', false],
    ['true', 'true', true],
    ['TRUE', 'TRUE', true],
    ['1', '1', true],
    ['on', 'on', true],
    ['false', 'false', false],
    ['0', '0', false],
  ])('is off unless it is turned on: %s', (_, value, isOn) => {
    vi.stubEnv('USAJOBS_DATAFRAME_DROP_ENABLED', value);

    expect(readToolGates().dataframeDrop).toBe(isOn);
    expect(getServerConfig().dataframeDrop).toBe(isOn);
  });

  it('stays off with a wrong value, which stops the start by its name', () => {
    vi.stubEnv('USAJOBS_DATAFRAME_DROP_ENABLED', 'perhaps');

    expect(readToolGates()).toMatchObject({ canvas: true, dataframeDrop: false });

    expect(() => getServerConfig()).toThrow(/USAJOBS_DATAFRAME_DROP_ENABLED/);
  });
});
