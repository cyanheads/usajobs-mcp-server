/**
 * @fileoverview The SQL canvas for tests: the real engine under a stopped clock, and callers who
 * share it as a server's callers do. What one call leaves in `ctx.state` is there for the next.
 * @module tests/helpers/canvas
 */

import type { AnyToolDefinition, Context, z } from '@cyanheads/mcp-ts-core';
import { createCanvasService, type DataCanvas } from '@cyanheads/mcp-ts-core/canvas';
import { type AppConfig, ConfigSchema } from '@cyanheads/mcp-ts-core/config';
import { createMockContext, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import {
  type CanvasBridge,
  disposeCanvasBridge,
  type HistoryResult,
  initCanvasBridge,
  requireCanvasBridge,
  type StagedDataset,
} from '@/services/canvas-bridge/canvas-bridge.js';
import { NAMES, toAnnouncement } from './announcements.js';
import { track } from './clock.js';
import { NOON } from './openings.js';
import { errorIn, type ToolError } from './tool-result.js';
import type { AnnouncementRecord } from './usajobs-records.js';

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;
type State = Context['state'];

/** Who is calling. Without authentication everyone is the tenant `default`. */
export interface Caller {
  signal?: AbortSignal;
  tenantId?: string;
}

export interface Canvas {
  readonly bridge: CanvasBridge;
  /** Runs a tool the way a server does, with the arguments as a client sends them. */
  call(
    tool: AnyToolDefinition,
    input: Record<string, unknown>,
    caller?: Caller,
  ): Promise<ToolResult>;
  /** The same for a tool that also asks USAJOBS, whose answers take time on the stopped clock. */
  callWithUpstream(tool: AnyToolDefinition, input: Record<string, unknown>): Promise<ToolResult>;
  /** A call's context. */
  context(caller?: Caller): Context;
  /** The framework's canvas, which the bridge stands on. */
  readonly service: DataCanvas;
  /** Stages these records, numbered from 1 where they have no number, and expects that to work. */
  stage(
    records: readonly Partial<AnnouncementRecord>[],
    result?: Partial<HistoryResult>,
    caller?: Caller,
  ): Promise<StagedDataset>;
  /** Every table the engine holds for a tenant, whoever staged it. Undefined without a canvas. */
  tables(caller?: Caller): Promise<string[] | undefined>;
}

/**
 * The error of a query. In the text, the lines of an engine message end with a backslash, and the
 * name of a table is in backticks.
 */
export function sqlErrorIn(result: ToolResult): ToolError {
  const read = (text: string) => text.replace(/\\\n/g, '\n').replace(/`([^`\n]+)`/g, '$1');
  const content = result.content.map((part) =>
    part.type === 'text' ? { ...part, text: read(part.text) } : part,
  );
  return errorIn({ ...result, content });
}

/** Whether SQL that the canvas was sent runs a caller's query, and not only reads or describes it. */
export function runs(sent: string, sql: string): boolean {
  return sent.includes(`query('${sql.replaceAll("'", "''")}')`);
}

/** What a history search hands over, with these records as its matches. */
export function historyResult(
  records: readonly Partial<AnnouncementRecord>[],
  overrides: Partial<HistoryResult> = {},
): HistoryResult {
  return {
    names: NAMES,
    retrievedAt: '2026-12-22T16:58:30.000Z',
    rows: records.map((record, index) =>
      toAnnouncement({ usajobsControlNumber: index + 1, ...record }),
    ),
    scope: { series: ['1360 Oceanography'] },
    ...overrides,
  };
}

export interface CanvasOptions {
  /** One canvas for all the tests of the file, for those that only read it. */
  isShared?: boolean;
  /** What to change of the framework's defaults. */
  settings?: Partial<AppConfig['canvas']>;
}

/** A new canvas around every test, set up as the framework does by default, on a stopped clock. */
export function useCanvas({ isShared = false, settings }: CanvasOptions = {}): Canvas {
  const [before, after] = isShared ? [beforeAll, afterAll] : [beforeEach, afterEach];
  const states = new Map<string, State>();
  let service: DataCanvas;
  let ownsClock = false;

  before(() => {
    ownsClock = !vi.isFakeTimers();
    if (ownsClock) vi.useFakeTimers({ now: NOON });
    const canvas = ConfigSchema.shape.canvas.parse({ providerType: 'duckdb', ...settings });
    const created = createCanvasService({ canvas } as AppConfig);
    if (!created) throw new Error('The framework made no canvas');
    service = created;
    initCanvasBridge(service, canvas.defaultRowLimit);
  });

  after(async () => {
    disposeCanvasBridge();
    await service.shutdown(createMockContext());
    states.clear();
    if (ownsClock) vi.useRealTimers();
  });

  /** The tenant's storage, as a call reaches it: not at all once the call is cancelled. */
  const stateFor = ({ signal, tenantId = 'default' }: Pick<Context, 'signal' | 'tenantId'>) => {
    const shared = states.get(tenantId) ?? createMockContext({ tenantId }).state;
    states.set(tenantId, shared);
    return new Proxy(shared, {
      get: (state, method: keyof State) => (key: never, value: never, options: never) => {
        signal.throwIfAborted();
        return state[method](key, value, options);
      },
    });
  };
  const share = <T extends Context>(ctx: T): T => Object.assign(ctx, { state: stateFor(ctx) });

  const canvas: Canvas = {
    get bridge() {
      return requireCanvasBridge();
    },
    call(tool, input, caller) {
      const shared: AnyToolDefinition = {
        ...tool,
        handler: (args: never, ctx: never) => tool.handler(args, share(ctx)),
      };
      return runToolContract(shared, input as z.input<typeof tool.input>, {
        context: { ...caller },
      });
    },
    async callWithUpstream(tool, input) {
      const answer = canvas.call(tool, input);
      const tracked = track(answer);
      // In small steps, because the engine works in real time, and six hours end a dataset.
      while (!tracked.result) await vi.advanceTimersByTimeAsync(1);
      return answer;
    },
    context: (caller) => share(createMockContext({ ...caller })),
    get service() {
      return service;
    },
    async stage(records, result, caller) {
      const staged = await canvas.bridge.stage(
        historyResult(records, result),
        canvas.context(caller),
      );
      if (!staged) throw new Error('Nothing was staged');
      return staged;
    },
    async tables(caller) {
      const instance = await service.acquireShared(canvas.context(caller), { create: false });
      return (await instance?.describe())?.map(({ name }) => name).sort();
    },
  };
  return canvas;
}
