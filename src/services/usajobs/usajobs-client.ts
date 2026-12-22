/**
 * @fileoverview HTTP access to the keyless USAJOBS endpoints: one paced queue, retries, and
 * answers checked against the raw schemas. Every failure leaves here as `upstream_unavailable`,
 * as running out of time, or as the caller's own cancellation.
 * @module services/usajobs/usajobs-client
 */

import type { z } from '@cyanheads/mcp-ts-core';
import { McpError, rateLimited } from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  fetchWithTimeout,
  logger,
  type Pacer,
  type RequestContext,
  withExtra,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';
import type { Deadline } from './deadline.js';
import {
  codeListEnvelopeSchema,
  pageEnvelopeSchema,
  type RawAnnouncement,
  type RawAnnouncementText,
  type RawCode,
  rawAnnouncementSchema,
  rawAnnouncementTextSchema,
  rawCodeSchema,
} from './raw-schemas.js';
import {
  outOfTime,
  UPSTREAM_UNAVAILABLE,
  type UpstreamFailure,
  upstreamFailureData,
  upstreamUnavailable,
} from './upstream-errors.js';

const ORIGIN = 'https://data.usajobs.gov';
const ARCHIVE_PATH = '/api/HistoricJoa';
const TEXT_PATH = '/api/HistoricJoa/AnnouncementText';

/**
 * USAJOBS gives up on a request after about 30 seconds of its own and answers 503. Waiting
 * just past that sees the 503 rather than a bare timeout.
 */
const ATTEMPT_TIMEOUT_MS = 35_000;

const RETRY_BASE_DELAY_MS = 1000;
const CALL_RETRIES = 2;
const BACKGROUND_RETRIES = 5;

/** No rate is published and the terms bar an unreasonable burden, so these are the server's own. */
const PACING = {
  maxConcurrent: 4,
  minStartGapMs: 250,
  maxQueueDepth: 100,
  cooldown: { baseMs: 2000, maxMs: 30_000 },
} as const;

/** Statuses handled here, so the fetch helper logs them at debug instead of error. */
const HANDLED_STATUSES = [400, 401, 403, 404, 408, 429, 500, 502, 503, 504];

const REFUSED_HINT =
  'USAJOBS refused this request and would refuse it again. Look on https://www.usajobs.gov instead.';
const UNREADABLE_HINT =
  'USAJOBS has changed the form of its answers and this server cannot read them, so repeating the call will not help. Look on https://www.usajobs.gov instead.';

/** What to read from the archive. Codes and numbers take one value each; dates are inclusive. */
export interface AnnouncementQuery {
  /** Four characters. A department's two-letter code sent here matches nothing. */
  agencyCode?: string;
  announcementNumber?: string;
  closesFrom?: string;
  controlNumber?: string;
  departmentCode?: string;
  openedFrom?: string;
  openedTo?: string;
  /** Matches any series on an announcement, not only its first. */
  series?: string;
}

const QUERY_PARAMETERS = {
  agencyCode: 'HiringAgencyCodes',
  announcementNumber: 'AnnouncementNumbers',
  closesFrom: 'StartPositionCloseDate',
  controlNumber: 'USAJOBSControlNumbers',
  departmentCode: 'HiringDepartmentCodes',
  openedFrom: 'StartPositionOpenDate',
  openedTo: 'EndPositionOpenDate',
  series: 'PositionSeries',
} as const satisfies Record<keyof AnnouncementQuery, string>;

/** One announcement, by either of its numbers. An announcement number can cover several. */
export type AnnouncementSelector =
  | Required<Pick<AnnouncementQuery, 'controlNumber'>>
  | Required<Pick<AnnouncementQuery, 'announcementNumber'>>;

/** One page of announcements, in control-number order. */
export interface AnnouncementPage {
  /** The page after this one, already checked to be on USAJOBS. Absent on the last page. */
  next?: URL;
  rows: RawAnnouncement[];
  /** Records left out of `rows` because they could not be read. */
  skipped: number;
  /** Every match, on a first page only: USAJOBS counts down from there. */
  total?: number;
}

/** The code lists in use, by their names on USAJOBS. */
export type UpstreamCodeList = 'agencysubelements' | 'occupationalseries' | 'payplans';

/** How one request runs. */
export interface RequestOptions {
  /** The server's own work. It gets more retries, and doesn't count as serving a caller. */
  background?: boolean;
  /** Correlates log records with the call. */
  context: RequestContext;
  /** Bounds the request, its retries, and its time in the queue. */
  deadline: Deadline;
}

/** The one door to `data.usajobs.gov`. All requests in the process share its queue. */
export class UsajobsClient {
  /** Requests under way that are not background work, their waits and retries included. */
  #callerRequests = 0;
  readonly #headers: Record<string, string>;
  readonly #idleListeners = new Set<() => void>();
  readonly #pacer: Pacer = createPacer({ name: 'usajobs', ...PACING });

  /** @param version - The server's version, named in the User-Agent. */
  constructor(version: string) {
    this.#headers = {
      Accept: 'application/json',
      'Accept-Encoding': 'gzip',
      // The edge refuses some client names with a 403 HTML page. This form is accepted.
      'User-Agent': `usajobs-mcp-server/${version}`,
    };
  }

  /** Reads the first page of a query, or the page a previous one named as `next`. */
  fetchPage(request: AnnouncementQuery | URL, options: RequestOptions): Promise<AnnouncementPage> {
    const isFirst = !(request instanceof URL);
    const url = isFirst ? archiveUrl(ARCHIVE_PATH, request) : request;
    return this.#request(url, options, (body) => {
      if (body === undefined) return { rows: [], skipped: 0, ...(isFirst && { total: 0 }) };
      const { data, paging } = parseShape(pageEnvelopeSchema, body);
      const { rows, skipped } = parseRows(rawAnnouncementSchema, data, options.context);
      const next = paging?.next ? followable(paging.next) : undefined;
      return {
        rows,
        skipped,
        ...(isFirst && { total: paging?.metadata.totalCount ?? data.length }),
        ...(next && { next }),
      };
    });
  }

  /** Reads the text of the announcements a number covers. Empty when USAJOBS has none. */
  fetchText(
    selector: AnnouncementSelector,
    options: RequestOptions,
  ): Promise<RawAnnouncementText[]> {
    return this.#request(archiveUrl(TEXT_PATH, selector), options, (body) =>
      body === undefined
        ? []
        : parseRows(
            rawAnnouncementTextSchema,
            parseShape(pageEnvelopeSchema, body).data,
            options.context,
          ).rows,
    );
  }

  /** Reads one code list whole, in the order USAJOBS gives it. */
  fetchCodeList(name: UpstreamCodeList, options: RequestOptions): Promise<RawCode[]> {
    return this.#request(new URL(`/api/codelist/${name}`, ORIGIN), options, (body) => {
      const { CodeList } = parseShape(codeListEnvelopeSchema, body);
      const { rows } = parseRows(rawCodeSchema, CodeList[0].ValidValue, options.context);
      if (rows.length === 0) throw unreadable(`The ${name} code list came back empty`);
      return rows;
    });
  }

  /** Whether a request that is not background work is queued, running, or due for a retry. */
  get isServingCallers(): boolean {
    return this.#callerRequests > 0;
  }

  /** Calls `listener` each time {@link isServingCallers} turns false, until disposed. */
  onCallersServed(listener: () => void): Disposable {
    this.#idleListeners.add(listener);
    return { [Symbol.dispose]: () => this.#idleListeners.delete(listener) };
  }

  /** Rejects whatever is still queued. Requests already sent are left to finish. */
  dispose(): void {
    this.#pacer.dispose();
  }

  /**
   * One request with its retries. The retried part covers the fetch and the parse. `parse`
   * gets the JSON body, or `undefined` for a 204, which is how USAJOBS says "nothing".
   */
  async #request<T>(
    url: URL,
    { background = false, context, deadline }: RequestOptions,
    parse: (body: unknown) => T,
  ): Promise<T> {
    if (!background) this.#callerRequests += 1;
    try {
      return await withRetry(
        async ({ signal }) => {
          const body = await this.#pacer.run((sent) => this.#send(url, context, sent), {
            signal,
            maxWaitMs: deadline.remainingMs(),
          });
          return parse(body === undefined ? undefined : parseJson(body));
        },
        {
          baseDelayMs: RETRY_BASE_DELAY_MS,
          context,
          deadlineMs: deadline.remainingMs(),
          maxRetries: background ? BACKGROUND_RETRIES : CALL_RETRIES,
          operation: `USAJOBS ${url.pathname}`,
          signal: deadline.signal,
        },
      );
    } catch (error) {
      throw settle(error, deadline);
    } finally {
      if (!background) this.#endCallerRequest();
    }
  }

  #endCallerRequest(): void {
    this.#callerRequests -= 1;
    if (this.#callerRequests > 0) return;
    for (const listener of this.#idleListeners) listener();
  }

  /** One attempt. The body is read here, while the request still holds its place in the queue. */
  async #send(url: URL, context: RequestContext, signal: AbortSignal): Promise<string | undefined> {
    try {
      const response = await fetchWithTimeout(url, ATTEMPT_TIMEOUT_MS, context, {
        expectedStatuses: HANDLED_STATUSES,
        headers: this.#headers,
        // The answer is served as USAJOBS's own, so it has to come from the address asked.
        redirect: 'manual',
        signal,
      });
      return response.status === 204 ? undefined : await response.text();
    } catch (error) {
      throw classify(error);
    }
  }
}

function archiveUrl(path: string, query: AnnouncementQuery): URL {
  const url = new URL(path, ORIGIN);
  // Built by hand because URLSearchParams writes a space as `+`.
  url.search = Object.entries(query)
    .filter((entry): entry is [keyof AnnouncementQuery, string] => entry[1] !== undefined)
    .map(([key, value]) => `${QUERY_PARAMETERS[key]}=${encodeURIComponent(value)}`)
    .join('&');
  return url;
}

/** Resolves a `next` link, refusing one that leads anywhere but the archive. */
function followable(next: string): URL {
  const url = URL.parse(next, ORIGIN);
  if (url?.origin !== ORIGIN || url.pathname.toLowerCase() !== ARCHIVE_PATH.toLowerCase()) {
    throw unreadable('USAJOBS named a next page outside its announcement archive');
  }
  return url;
}

/**
 * Turns the fetch helper's error into one of this service's. A 503 becomes a rate limit,
 * the only error that closes the queue's cooldown, so every waiting request holds off and
 * not just the one that failed.
 */
function classify(error: unknown): unknown {
  if (!(error instanceof McpError)) return error;
  const { errorSource, retryAfter, status } = error.data ?? {};
  // The deadline or the caller ended it. The retry loop needs to see that as it is.
  if (errorSource === 'FetchSignalTimeout' || errorSource === 'FetchAborted') return error;

  if (typeof status !== 'number') {
    return errorSource === 'FetchTimeout'
      ? upstreamUnavailable(`USAJOBS did not answer in ${ATTEMPT_TIMEOUT_MS / 1000} s`, {}, error)
      : upstreamUnavailable('The connection to USAJOBS failed', {}, error);
  }
  const message = `USAJOBS answered with HTTP ${status}`;
  if (status === 503 || status === 429) {
    const seconds = retryAfterSeconds(retryAfter);
    const failure: UpstreamFailure = {
      status,
      ...(seconds !== undefined && { retryAfter: seconds }),
    };
    return rateLimited(message, upstreamFailureData(failure), { cause: error });
  }
  if (status >= 500 || status === 408) return upstreamUnavailable(message, { status }, error);
  return upstreamUnavailable(message, { status, retryable: false, hint: REFUSED_HINT }, error);
}

/** Gives an error that ended a request the form callers handle. */
function settle(error: unknown, deadline: Deadline): unknown {
  if (deadline.expired) return outOfTime(error);
  // The caller's own cancellation passes through untouched.
  if (deadline.signal.aborted || !(error instanceof McpError)) return error;

  const { reason, recovery, retryable, retryAfter, status } = error.data ?? {};
  // No turn in the queue, or no room for another try, before the deadline.
  if (reason === 'pacer_shed' || reason === 'retry_deadline_exceeded') return outOfTime(error);
  if (reason !== UPSTREAM_UNAVAILABLE) return error;
  // Rebuilt because a spent retry ladder can end on the queue's rate-limit error.
  return upstreamUnavailable(
    `${error.message}.`,
    {
      ...(retryable === false && { retryable }),
      ...(typeof retryAfter === 'number' && { retryAfter }),
      ...(typeof status === 'number' && { status }),
      ...(isHint(recovery) && { hint: recovery.hint }),
    },
    error,
  );
}

function isHint(recovery: unknown): recovery is { hint: string } {
  return typeof recovery === 'object' && recovery !== null && 'hint' in recovery;
}

/** Reads a `Retry-After` header, either form, as whole seconds from now. */
function retryAfterSeconds(header: unknown): number | undefined {
  if (typeof header !== 'string') return;
  if (/^\d+$/.test(header.trim())) return Number(header);
  const at = Date.parse(header);
  return Number.isNaN(at) ? undefined : Math.max(0, Math.ceil((at - Date.now()) / 1000));
}

function parseJson(body: string): unknown {
  // During an outage the edge can send its apology page with a 200.
  if (/^\s*</.test(body)) {
    throw upstreamUnavailable('USAJOBS answered with a web page instead of data');
  }
  try {
    return JSON.parse(body);
  } catch (error) {
    throw upstreamUnavailable('USAJOBS sent an answer that breaks off partway', {}, error);
  }
}

function parseShape<S extends z.ZodType>(schema: S, body: unknown): z.infer<S> {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw unreadable('USAJOBS answered in an unfamiliar form', parsed.error);
  }
  return parsed.data;
}

/**
 * Checks each record on its own. A few bad ones are skipped, so one can't block a page. When
 * all of them fail, or at least five and over 1%, the page fails: the format has changed, and
 * passing it on would look like an empty result.
 */
function parseRows<S extends z.ZodType>(
  schema: S,
  records: unknown[],
  context: RequestContext,
): { rows: z.infer<S>[]; skipped: number } {
  const rows: z.infer<S>[] = [];
  let firstError: z.ZodError | undefined;
  for (const record of records) {
    const parsed = schema.safeParse(record);
    if (parsed.success) rows.push(parsed.data);
    else firstError ??= parsed.error;
  }
  const skipped = records.length - rows.length;
  if (skipped === 0) return { rows, skipped };

  if (rows.length === 0 || (skipped >= 5 && skipped > records.length / 100)) {
    throw unreadable(
      `USAJOBS sent ${skipped} of ${records.length} records in an unfamiliar form`,
      firstError,
    );
  }
  logger.warning(
    'Skipped USAJOBS records that could not be read',
    withExtra(context, { skipped, received: records.length, firstIssue: firstError?.issues[0] }),
  );
  return { rows, skipped };
}

/** A complete answer the server can't use. Asking again would bring the same one. */
function unreadable(message: string, cause?: unknown): McpError {
  return upstreamUnavailable(message, { retryable: false, hint: UNREADABLE_HINT }, cause);
}

let client: UsajobsClient | undefined;

export function initUsajobsClient(version: string): UsajobsClient {
  client = new UsajobsClient(version);
  return client;
}

export function getUsajobsClient(): UsajobsClient {
  if (!client) throw new Error('UsajobsClient is not initialized. Call initUsajobsClient() first.');
  return client;
}

export function disposeUsajobsClient(): void {
  client?.dispose();
  client = undefined;
}
