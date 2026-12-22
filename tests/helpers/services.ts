/**
 * @fileoverview Every service the tools use, started over the fetch fake: the client, the code
 * lists, the openings snapshot, and the window store. Holds invented code lists, and runs the
 * clock for a call that also reads the disk.
 * @module tests/helpers/services
 */

import { afterEach, beforeEach, vi } from 'vitest';
import {
  disposeOpeningsSnapshot,
  getOpeningsSnapshot,
  initOpeningsSnapshot,
} from '@/services/openings/openings-snapshot.js';
import { disposeCodeLists, initCodeLists } from '@/services/reference/code-lists.js';
import { disposeWindowStore, initWindowStore } from '@/services/windows/window-store.js';
import { track } from './clock.js';
import { type Openings, useOpenings } from './openings.js';
import { type Answer, codeListPath, delayed, json } from './upstream.js';
import { type AnnouncementRecord, type CodeRecord, code, codeListBody } from './usajobs-records.js';

/** The lists by their names on USAJOBS. */
const LISTS = ['agencysubelements', 'occupationalseries', 'payplans'] as const;
type ListName = (typeof LISTS)[number];

const agency = (Code: string, Value: string, Acronym = '', ParentCode = ''): CodeRecord =>
  code({ Code, Value, Acronym, ParentCode });

const OTHER_AGENCIES = 'Other Agencies and Independent Organizations';

/** A department with two agencies and a headquarters, one listed only by its `00`, a group, and Defense. */
export const AGENCIES: readonly CodeRecord[] = [
  agency('QX', 'Department of Invented Affairs', 'DIVA'),
  agency('QX00', 'Invented Affairs Headquarters', 'DIVA', 'QX'),
  agency('QXHB', 'Harbor Lights Administration', 'HLA', 'QX'),
  agency('QXIG', 'Office of Invented Inspections', 'OII', 'QX'),
  agency('QXTB', 'Bureau of Imaginary Tides', 'BIT', 'QX'),
  agency('ZP00', 'Pretend Postal Board', 'PPB'),
  agency('ZPIG', 'Office of Invented Inspections', 'OII', 'ZP00'),
  agency('OT', OTHER_AGENCIES),
  agency('KS00', 'Kite Safety Board', 'KSB', 'OT'),
  agency('DD', 'Department of Defense', 'DOD'),
  agency('AR', 'Department of the Army', '', 'DD'),
  agency('NV', 'Department of the Navy', '', 'DD'),
  agency('AF', 'Department of the Air Force', '', 'DD'),
];

export const SERIES: readonly CodeRecord[] = [
  code({ Code: '0303', Value: 'Miscellaneous Clerk And Assistant' }),
  code({ Code: '0610', Value: 'Nurse' }),
  code({ Code: '1360', Value: 'Oceanography' }),
  code({ Code: '1550', Value: 'Computer Science' }),
  code({ Code: '2210', Value: 'Information Technology Management' }),
];

export const PAY_PLANS: readonly CodeRecord[] = [
  code({ Code: 'GS', Value: 'General Schedule' }),
  code({ Code: 'WG', Value: 'Nonsupervisory Pay Schedules - Federal Wage System' }),
  code({ Code: 'WS', Value: 'Supervisory Pay Schedules - Federal Wage System' }),
];

const ENTRIES: Record<ListName, readonly CodeRecord[]> = {
  agencysubelements: AGENCIES,
  occupationalseries: SERIES,
  payplans: PAY_PLANS,
};

export interface CodeListServer {
  /** An answer to give instead of the list. */
  instead: (list: ListName) => Answer | undefined;
  /** How many milliseconds an answer takes. */
  latency: number;
  /** The lists asked for, in the order sent. */
  readonly requests: readonly ListName[];
}

export interface Services extends Openings {
  /** Runs the clock for `ms`, from timer to timer, and lets each look at the disk finish. */
  advance(ms: number): Promise<void>;
  readonly codeLists: CodeListServer;
  /** Runs the clock until no load of the full listing is under way. One that a call began may already be reading. */
  finishLoading(): Promise<void>;
  /** Gives USAJOBS these records and has the snapshot load them. */
  hold(records: readonly AnnouncementRecord[]): Promise<void>;
  /**
   * Steps the clock from timer to timer until the promise settles, and no further. Before each
   * step it lets a look at the disk finish, which the fake clock knows nothing of.
   */
  settle<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>>;
}

/** Sets up everything around every test, on a stopped clock. Pages are whole, unlike those of `useOpenings()`. */
export function useServices(): Services {
  const openings = useOpenings();
  const requests: ListName[] = [];
  const codeLists: CodeListServer = { instead: () => undefined, latency: 1, requests };

  beforeEach(() => {
    openings.archive.thin = false;
    requests.length = 0;
    codeLists.instead = () => undefined;
    codeLists.latency = 1;
    for (const list of LISTS) {
      openings.upstream.serve(
        codeListPath(list),
        (parameters) => parameters.size === 0,
        (request) => {
          requests.push(list);
          const answer = codeLists.instead(list) ?? json(codeListBody([...ENTRIES[list]]));
          return delayed(codeLists.latency, answer)(request);
        },
      );
    }
    initCodeLists(openings.client);
    initOpeningsSnapshot(openings.client, openings.directory);
    initWindowStore(openings.client);
  });

  // Runs before the hooks of `useOpenings()`, which put the client away.
  afterEach(async () => {
    disposeWindowStore();
    await disposeOpeningsSnapshot();
    await disposeCodeLists();
  });

  /**
   * Waits for a look at the disk under way, which `peek()` shares, then for what follows from it.
   * Twice, because that can be a load, which looks for itself.
   */
  const pastTheDisk = async () => {
    for (let look = 0; look < 2; look++) {
      await getOpeningsSnapshot().peek();
      await vi.advanceTimersByTimeAsync(0);
    }
  };

  return Object.defineProperties(
    {
      async advance(ms: number) {
        let isOver = false;
        setTimeout(() => {
          isOver = true;
        }, ms);
        await pastTheDisk();
        while (!isOver) {
          await vi.advanceTimersToNextTimerAsync();
          await pastTheDisk();
        }
      },
      codeLists,
      async finishLoading() {
        for (;;) {
          await pastTheDisk();
          if (!(await getOpeningsSnapshot().coverage()).loading) return;
          await vi.advanceTimersToNextTimerAsync();
        }
      },
      async hold(records: readonly AnnouncementRecord[]) {
        openings.archive.records = records;
        await openings.load(getOpeningsSnapshot());
      },
      async settle<T>(promise: Promise<T>) {
        const tracked = track(promise);
        for (;;) {
          await pastTheDisk();
          if (tracked.result) return tracked.result;
          if (vi.getTimerCount() === 0) throw new Error('Still pending, with no timer left');
          await vi.advanceTimersToNextTimerAsync();
        }
      },
    },
    // Keeps the getters, whose values change from test to test.
    Object.getOwnPropertyDescriptors(openings),
  ) as Services;
}
