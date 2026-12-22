/**
 * @fileoverview Reads what a tool call came to, on both of its surfaces.
 * @module tests/helpers/tool-result
 */

import type { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { expect } from 'vitest';

type ToolResult = Awaited<ReturnType<typeof runToolContract>>;

/** The error of a call, as `structuredContent` has it. */
export interface ToolError {
  code: number;
  data: Record<string, unknown> & { reason?: string; recovery?: { hint: string } };
  message: string;
}

/** The text of `content[]` as a CommonMark reader shows it: without the escapes. */
export function plainText({ content }: ToolResult): string {
  return content
    .map((part) => (part.type === 'text' ? part.text : ''))
    .join('\n')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1')
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

/** The data of a call that has to succeed. */
export function dataOf<T>(result: ToolResult): T {
  expect(result.isError, plainText(result)).toBeFalsy();
  // As a client gets it, where a field without a value is no field.
  return JSON.parse(JSON.stringify(result.structuredContent));
}

/** The error of a call that has to fail. Its message and recovery have to be in the text as well. */
export function errorIn(result: ToolResult): ToolError {
  expect(result.isError, plainText(result)).toBe(true);
  const { error } = result.structuredContent as {
    error: Omit<ToolError, 'data'> & Partial<ToolError>;
  };
  expect(plainText(result)).toContain(error.message);
  // A cancellation has no data.
  const { data = {} } = error;
  if (data.recovery) expect(plainText(result)).toContain(data.recovery.hint);
  return { ...error, data };
}

/** Every value in the data that is not a list or an object, with its path: `announcements[].title`. */
export function leavesOf(data: unknown, path = ''): [path: string, value: unknown][] {
  if (Array.isArray(data)) return data.flatMap((item) => leavesOf(item, `${path}[]`));
  if (typeof data === 'object' && data !== null) {
    return Object.entries(data).flatMap(([key, value]) =>
      leavesOf(value, path === '' ? key : `${path}.${key}`),
    );
  }
  return [[path, data]];
}
