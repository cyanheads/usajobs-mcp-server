/**
 * @fileoverview The two ways a USAJOBS request ends badly: the upstream failed, or the time
 * for it ran out. They are kept apart because the caller's next step differs. Repeating a
 * call that ran out of time continues it; repeating one that failed starts it again.
 * @module services/usajobs/upstream-errors
 */

import { McpError, serviceUnavailable, timeout } from '@cyanheads/mcp-ts-core/errors';

/** The reason tools declare in their `errors[]` for an upstream failure. */
export const UPSTREAM_UNAVAILABLE = 'upstream_unavailable';

/** Never declared by a tool: whoever set the deadline decides what running out means. */
const OUT_OF_TIME = 'out_of_time';

/** What an upstream failure carries beyond its message. */
export interface UpstreamFailure {
  /** Overrides the recovery the calling tool declares. */
  hint?: string;
  /** Seconds USAJOBS asked to be left alone. */
  retryAfter?: number;
  /** False when the same request would fail the same way again. */
  retryable?: false;
  /** The HTTP status, when there was an answer. */
  status?: number;
}

/** `data` for an error that a tool reports as `upstream_unavailable`. */
export function upstreamFailureData({ hint, ...failure }: UpstreamFailure) {
  return {
    reason: UPSTREAM_UNAVAILABLE,
    ...failure,
    ...(hint !== undefined && { recovery: { hint } }),
  };
}

/** USAJOBS failed, or answered with something unusable. */
export function upstreamUnavailable(
  message: string,
  failure: UpstreamFailure = {},
  cause?: unknown,
): McpError {
  return serviceUnavailable(message, upstreamFailureData(failure), { cause });
}

/** The time budget ended before USAJOBS answered, or before its turn in the queue could come. */
export function outOfTime(cause?: unknown): McpError {
  return timeout(
    'USAJOBS did not answer in the time this call has.',
    { reason: OUT_OF_TIME },
    { cause },
  );
}

/** Whether the error is {@link upstreamUnavailable}, as opposed to a lack of time or a cancellation. */
export function isUpstreamUnavailable(error: unknown): boolean {
  return error instanceof McpError && error.data?.reason === UPSTREAM_UNAVAILABLE;
}

/** Whether the error is {@link outOfTime}, as opposed to an upstream failure or a cancellation. */
export function isOutOfTime(error: unknown): boolean {
  return error instanceof McpError && error.data?.reason === OUT_OF_TIME;
}
