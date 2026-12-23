/**
 * @fileoverview The agency, series, and pay plan lists USAJOBS publishes, each loaded when it is
 * first needed and shared by every caller. A list is kept for a day. After that the old copy
 * still answers while one reload runs behind it.
 * @module services/reference/code-lists
 */

import { logger, requestContextService, withExtra } from '@cyanheads/mcp-ts-core/utils';
import { messageOf } from '../message-of.js';
import { Deadline } from '../usajobs/deadline.js';
import type { RawCode } from '../usajobs/raw-schemas.js';
import { isOutOfTime, upstreamUnavailable } from '../usajobs/upstream-errors.js';
import type { UpstreamCodeList, UsajobsClient } from '../usajobs/usajobs-client.js';
import { AGENCY_ACRONYMS } from './agency-acronyms.js';
import type { CodeNames } from './code-names.js';
import { indexNames, type NameIndex } from './name-index.js';

/** The agency list changes a few times a month, the others a few times a year. */
const FRESH_MS = 24 * 60 * 60_000;

/** How long a load that no caller waits for holds off after one that failed. */
const RETRY_HOLD_MS = 5 * 60_000;

/** How long a call waits for names it can do without. A list takes half a second on a normal day. */
const NAMES_WAIT_MS = 10_000;

/** The lists by the names callers know them by. */
export type CodeListName = 'agencies' | 'series' | 'pay_plans';

const UPSTREAM_NAMES = {
  agencies: 'agencysubelements',
  series: 'occupationalseries',
  pay_plans: 'payplans',
} as const satisfies Record<CodeListName, UpstreamCodeList>;

/** One code. Only agencies have an acronym or a parent, and not all of them. */
export interface CodeEntry {
  /** As USAJOBS lists it, or without one there, from {@link AGENCY_ACRONYMS}. */
  readonly acronym?: string;
  /**
   * False for a retired code. Most of those have no announcements, because USAJOBS files the old
   * ones under the code that came after. A few have some of their own, and four departments (`CI`,
   * `RH`, `SM`, `TB`) have only a retired code and are in use.
   */
  readonly active: boolean;
  readonly code: string;
  readonly label: string;
  /** The code of the department or group the agency belongs to. */
  readonly parent?: string;
}

/** One list as it was loaded. */
export interface CodeList {
  readonly byCode: ReadonlyMap<string, CodeEntry>;
  /** Every entry, active or not, sorted by code as text. */
  readonly entries: readonly CodeEntry[];
  /** ISO 8601, UTC. */
  readonly loadedAt: string;
  /** Every entry again, by what it goes by. */
  readonly names: NameIndex;
}

/** Makes a list of these entries, in whatever order they come. */
export function buildCodeList(unsorted: readonly CodeEntry[], loadedAt: string): CodeList {
  const entries = unsorted.toSorted((a, b) => (a.code < b.code ? -1 : 1));
  return {
    byCode: new Map(entries.map((entry) => [entry.code, entry])),
    entries,
    loadedAt,
    names: indexNames(entries),
  };
}

/**
 * The entry for an agency or department code in uppercase. The list has no entry for the
 * two-letter department code of an independent agency: `EP` is there only as `EP00`.
 */
export function findAgency(agencies: CodeList, code: string): CodeEntry | undefined {
  return (
    agencies.byCode.get(code) ?? (code.length === 2 ? agencies.byCode.get(`${code}00`) : undefined)
  );
}

/** The three lists, for callers that need one whole and for rows that only want a name. */
export class CodeLists implements CodeNames {
  readonly #closing = new AbortController();
  readonly #lists: Readonly<Record<CodeListName, CachedList>>;

  constructor(client: UsajobsClient) {
    const { signal } = this.#closing;
    this.#lists = {
      agencies: new CachedList('agencies', client, signal),
      series: new CachedList('series', client, signal),
      pay_plans: new CachedList('pay_plans', client, signal),
    };
  }

  /**
   * The list, waiting for it only when no copy has ever loaded.
   *
   * @throws {McpError} `upstream_unavailable` when that load fails or outlasts `deadline`.
   */
  async read(name: CodeListName, deadline: Deadline): Promise<CodeList> {
    const list = this.#lists[name];
    const copy = list.renew();
    if (copy) return copy;
    try {
      return await list.load(deadline);
    } catch (error) {
      if (deadline.expired || isOutOfTime(error)) {
        const label = name.replace('_', ' ');
        throw upstreamUnavailable(`USAJOBS did not send its list of ${label} in time.`, {}, error);
      }
      throw error;
    }
  }

  /**
   * Whether agencies and series have names here. Without them, keywords have only what
   * announcements publish to match.
   */
  get hasNames(): boolean {
    return this.#lists.agencies.copy !== undefined && this.#lists.series.copy !== undefined;
  }

  /**
   * Waits, but not for long, for {@link hasNames}. The lists can still arrive after it gave up.
   *
   * @throws The caller's own cancellation, and nothing else.
   */
  async loadNames(deadline: Deadline): Promise<void> {
    using patience = new Deadline(deadline.signal, NAMES_WAIT_MS);
    try {
      await Promise.all([this.read('agencies', patience), this.read('series', patience)]);
    } catch (error) {
      if (deadline.signal.aborted && !deadline.expired) throw error;
    }
  }

  /** The name for an agency or department code. If the list is due, starts loading it for later. */
  agency(code: string): string | undefined {
    return this.#agency(code)?.label;
  }

  agencyAcronym(code: string): string | undefined {
    return this.#agency(code)?.acronym;
  }

  /** The name for a series code. If the list is due, starts loading it for later. */
  series(code: string): string | undefined {
    return this.#lists.series.renew()?.byCode.get(code)?.label;
  }

  /** Cancels the loads under way and waits for them to end. */
  async dispose(): Promise<void> {
    this.#closing.abort();
    await Promise.all(Object.values(this.#lists).map((list) => list.settled()));
  }

  #agency(code: string): CodeEntry | undefined {
    const agencies = this.#lists.agencies.renew();
    return agencies && findAgency(agencies, code);
  }
}

/** How a load ended. A value, not a rejection, because nobody may be waiting for it. */
type Outcome = { list: CodeList } | { error: unknown };

/** The last good copy of one list, and the one load that may be replacing it. */
class CachedList {
  copy: CodeList | undefined;
  readonly #client: UsajobsClient;
  readonly #closing: AbortSignal;
  #heldUntil = 0;
  #loading: Promise<Outcome> | undefined;
  readonly #name: CodeListName;
  #staleAt = 0;

  constructor(name: CodeListName, client: UsajobsClient, closing: AbortSignal) {
    this.#name = name;
    this.#client = client;
    this.#closing = closing;
  }

  /** The copy at hand, however old. If there is none or it is a day old, starts a load behind it. */
  renew(): CodeList | undefined {
    const now = Date.now();
    if (now >= this.#staleAt && now >= this.#heldUntil) this.#start();
    return this.copy;
  }

  /** Waits for the load under way, or for a new one. A recent failure doesn't hold this back. */
  async load(deadline: Deadline): Promise<CodeList> {
    const outcome = await deadline.waitFor(this.#start());
    if ('error' in outcome) throw outcome.error;
    return outcome.list;
  }

  /** Resolves once no load is under way. */
  async settled(): Promise<void> {
    await this.#loading;
  }

  #start(): Promise<Outcome> {
    this.#loading ??= this.#fetch().finally(() => {
      this.#loading = undefined;
    });
    return this.#loading;
  }

  /** One load, on its own time: a caller that gives up doesn't end it for the others. */
  async #fetch(): Promise<Outcome> {
    using deadline = new Deadline(this.#closing);
    const context = requestContextService.createRequestContext({
      operation: 'loadCodeList',
      additionalContext: { list: this.#name },
    });
    try {
      const rows = await this.#client.fetchCodeList(UPSTREAM_NAMES[this.#name], {
        deadline,
        context,
      });
      const list = toCodeList(rows, this.#name === 'agencies' ? AGENCY_ACRONYMS : undefined);
      this.copy = list;
      this.#staleAt = Date.now() + FRESH_MS;
      return { list };
    } catch (error) {
      this.#heldUntil = Date.now() + RETRY_HOLD_MS;
      if (!this.#closing.aborted) {
        logger.warning(
          'Could not load a USAJOBS code list',
          withExtra(context, {
            cause: messageOf(error),
            servingOldCopy: this.copy !== undefined,
          }),
        );
      }
      return { error };
    }
  }
}

/** @param acronyms - By code, for entries that are listed without one. */
function toCodeList(rows: readonly RawCode[], acronyms?: ReadonlyMap<string, string>): CodeList {
  return buildCodeList(
    rows.map((row) => toEntry(row, acronyms)),
    new Date(Date.now()).toISOString(),
  );
}

function toEntry(
  { Acronym, Code, IsDisabled, ParentCode, Value }: RawCode,
  acronyms?: ReadonlyMap<string, string>,
): CodeEntry {
  const code = Code.trim();
  const acronym = Acronym?.trim() || acronyms?.get(code);
  const parent = ParentCode?.trim();
  return {
    code,
    label: Value.trim(),
    active: IsDisabled === 'No',
    ...(acronym && { acronym }),
    ...(parent && { parent }),
  };
}

let codeLists: CodeLists | undefined;

export function initCodeLists(client: UsajobsClient): CodeLists {
  codeLists = new CodeLists(client);
  return codeLists;
}

export function getCodeLists(): CodeLists {
  if (!codeLists) throw new Error('CodeLists is not initialized. Call initCodeLists() first.');
  return codeLists;
}

/** Call before disposing the client, whose queue the loads wait in. */
export async function disposeCodeLists(): Promise<void> {
  const closing = codeLists;
  codeLists = undefined;
  await closing?.dispose();
}
