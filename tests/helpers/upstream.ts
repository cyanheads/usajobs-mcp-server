/**
 * @fileoverview A stand-in for `data.usajobs.gov` at the fetch boundary, and the ways it answers.
 * A request no test set up fails that test, even when the code under test turns the rejection
 * into an ordinary upstream failure.
 * @module tests/helpers/upstream
 */

import { createFetchMock } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect } from 'vitest';

const ORIGIN = 'https://data.usajobs.gov';

export const ARCHIVE = '/api/HistoricJoa';
export const ANNOUNCEMENT_TEXT = '/api/HistoricJoa/AnnouncementText';
export const codeListPath = (name: string) => `/api/codelist/${name}`;

/** What one request gets. A factory, because a `Response` body can be read only once. */
export type Answer = (request: Request) => Promise<Response> | Response;

export interface SentRequest {
  /** `Date.now()` when it was sent. */
  at: number;
  request: Request;
}

export interface Upstream {
  /** Gives every request for this path and exactly these parameters the same answer. */
  always(path: string, parameters: Record<string, string>, answer: Answer): void;
  /** Answers one request per answer, in order. A request beyond them is unexpected. */
  answer(path: string, parameters: Record<string, string>, ...answers: Answer[]): void;
  /** Every request that had an answer, in the order sent. */
  readonly requests: readonly SentRequest[];
  /** Gives every request for this path that `accepts` lets through to `answer`. For a stand-in that reads the parameters itself. */
  serve(path: string, accepts: (parameters: URLSearchParams) => boolean, answer: Answer): void;
}

/** Replaces `globalThis.fetch` around every test of the calling file or `describe` block. */
export function useUpstream(): Upstream {
  const requests: SentRequest[] = [];
  const unexpected: string[] = [];
  const http = createFetchMock([], {
    onUnhandled: (request) => {
      unexpected.push(`${request.method} ${request.url}`);
      throw new Error(`No test set up ${request.method} ${request.url}`);
    },
  });

  const route = (match: (request: Request) => boolean, answer: Answer, once: boolean) => {
    http.route({
      match,
      method: 'GET',
      once,
      respond: (request) => {
        requests.push({ at: Date.now(), request });
        return untilAborted(request.signal, answer(request));
      },
    });
  };

  beforeEach(() => http.install());
  afterEach(() => {
    http.restore();
    http.reset();
    requests.length = 0;
    expect(unexpected.splice(0), 'requests that no test set up').toEqual([]);
  });

  return {
    requests,
    always: (path, parameters, answer) =>
      route((request) => matches(request, path, parameters), answer, false),
    answer: (path, parameters, ...answers) => {
      for (const answer of answers) {
        route((request) => matches(request, path, parameters), answer, true);
      }
    },
    serve: (path, accepts, answer) =>
      route(
        ({ url }) => {
          const { origin, pathname, searchParams } = new URL(url);
          return origin === ORIGIN && pathname === path && accepts(searchParams);
        },
        answer,
        false,
      ),
  };
}

function matches(request: Request, path: string, parameters: Record<string, string>): boolean {
  const url = new URL(request.url);
  const sent = [...url.searchParams].map(([name, value]) => `${name}=${value}`).sort();
  const wanted = Object.entries(parameters).map(([name, value]) => `${name}=${value}`);
  return (
    url.origin === ORIGIN && url.pathname === path && sent.join('\n') === wanted.sort().join('\n')
  );
}

/** Rejects when the signal fires, as a real `fetch` does, so a silent answer can't hang a test. */
function untilAborted(signal: AbortSignal, answer: Promise<Response> | Response) {
  return new Promise<Response>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    signal.addEventListener('abort', abort, { once: true });
    Promise.resolve(answer).then(resolve, reject);
  });
}

export const json =
  (body: unknown): Answer =>
  () =>
    Response.json(body);

/** A 204, which is how USAJOBS says that nothing matched. */
export const noMatches: Answer = () => new Response(null, { status: 204 });

/** Any other text: an error status, or a body that isn't what it should be. */
export const text =
  (body: string, init: ResponseInit = {}): Answer =>
  () =>
    new Response(body, init);

/** The edge's apology page. It comes with a 503, and now and then with a 200. */
export const apologyPage = (status: number, headers: Record<string, string> = {}): Answer =>
  text('\n<!DOCTYPE html><html><body><h1>We will be right back</h1></body></html>', {
    status,
    headers: { 'content-type': 'text/html', ...headers },
  });

/** The connection breaks before any answer. */
export const connectionLost: Answer = () => Promise.reject(new TypeError('fetch failed'));

/** No answer, ever. */
export const silence: Answer = () => new Promise(() => {});

/** Headers and the start of a body, then nothing more. */
export const stalledBody =
  (start: string): Answer =>
  ({ signal }) =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(start));
          signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
        },
      }),
    );

/** Holds an answer back for `delayMs`. */
export const delayed =
  (delayMs: number, answer: Answer): Answer =>
  (request) =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(answer(request)), delayMs);
      request.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
    });
