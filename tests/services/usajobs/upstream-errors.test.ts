/**
 * @fileoverview Tests for telling the two endings of a USAJOBS request apart.
 * @module tests/services/usajobs/upstream-errors.test
 */

import { JsonRpcErrorCode, requestCancelled, timeout } from '@cyanheads/mcp-ts-core/errors';
import { describe, expect, it } from 'vitest';
import { isOutOfTime, outOfTime, upstreamUnavailable } from '@/services/usajobs/upstream-errors.js';

describe('isOutOfTime', () => {
  it('knows its own error', () => {
    expect(outOfTime()).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    expect(isOutOfTime(outOfTime())).toBe(true);
  });

  it.each<[string, unknown]>([
    ['another timeout', timeout('The query took too long.')],
    ['an upstream failure', upstreamUnavailable('USAJOBS answered with HTTP 503')],
    ['an upstream failure caused by it', upstreamUnavailable('Failed', {}, outOfTime())],
    ['a cancellation', requestCancelled('The caller left')],
    ['a signal reason', new DOMException('The time budget ran out.', 'TimeoutError')],
    ['nothing', undefined],
  ])('is not taken in by %s', (_, error) => {
    expect(isOutOfTime(error)).toBe(false);
  });
});

describe('upstreamUnavailable', () => {
  it('carries only what is known, with the hint where a tool looks for it', () => {
    expect(upstreamUnavailable('Down').data).toEqual({ reason: 'upstream_unavailable' });
    expect(
      upstreamUnavailable('Refused', { hint: 'Look elsewhere.', retryable: false, status: 400 })
        .data,
    ).toEqual({
      reason: 'upstream_unavailable',
      recovery: { hint: 'Look elsewhere.' },
      retryable: false,
      status: 400,
    });
  });

  it('keeps the error behind it as its cause', () => {
    const cause = new Error('ECONNRESET');

    expect(upstreamUnavailable('Down', {}, cause).cause).toBe(cause);
  });
});
