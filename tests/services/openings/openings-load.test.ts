/**
 * @fileoverview Tests for `OpeningsLoad`: what it asks for and in what order, how many pages it
 * has out, how it judges the time left, what it keeps when it fails, and what it lists.
 * No file is involved, so the fake clock drives all of it.
 * @module tests/services/openings/openings-load.test
 */

import { createMockContext } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { Listing } from '@/services/openings/listing.js';
import { OpeningsLoad } from '@/services/openings/openings-load.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { errorOf, resultOf, type Tracked, track } from '../../helpers/clock.js';
import {
  HOUR,
  MINUTE,
  NOON,
  openingIn,
  type PageName,
  pageName,
  pagesOf,
  SECOND,
  useOpenings,
  WINDOW_NAMES,
} from '../../helpers/openings.js';
import { ANNOUNCEMENT_TEXT, delayed, json, noMatches, text } from '../../helpers/upstream.js';
import type { AnnouncementRecord } from '../../helpers/usajobs-records.js';

const openings = useOpenings();
const { archive, timeline } = openings;

/** An answer that can't be read. It ends a load at once, with no retry and no second look at the window. */
const unreadable = json({ unfamiliar: true });

/** Overrides for a record that fails its check, and is skipped. */
const NO_TITLE = { positionTitle: null } as unknown as Partial<AnnouncementRecord>;

interface Run extends Tracked<Listing> {
  owner: AbortController;
  promise: Promise<Listing>;
}

function run(load: OpeningsLoad, onPage: () => void = () => {}): Run {
  const owner = new AbortController();
  const promise = load.run(owner.signal, createMockContext(), onPage);
  const tracked = track(promise);
  return Object.assign(tracked, { owner, promise });
}

/** Moves the clock to this many milliseconds after noon. */
const clockTo = (ms: number) => vi.advanceTimersByTimeAsync(NOON + ms - Date.now());

/** Asks for one record, as a tool call does, and answers after `takesMs`. */
async function callerRequest(takesMs: number): Promise<void> {
  const parameters = { USAJOBSControlNumbers: '42' };
  openings.upstream.answer(ANNOUNCEMENT_TEXT, parameters, delayed(takesMs, noMatches));
  using deadline = new Deadline(new AbortController().signal);
  await openings.client.fetchText(
    { controlNumber: '42' },
    { context: createMockContext(), deadline },
  );
}

const titles = ({ rows }: Listing) => rows.map(({ title }) => title);
const names = () => archive.requests.map(pageName);

describe('the windows', () => {
  it('cut the open announcements by opening date, with no day left out or read twice', async () => {
    await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(archive.requests.map(({ query }) => query)).toEqual([
      {
        StartPositionCloseDate: '2026-12-22',
        StartPositionOpenDate: '2026-12-18',
        EndPositionOpenDate: '2026-12-22',
      },
      {
        StartPositionCloseDate: '2026-12-22',
        StartPositionOpenDate: '2026-12-16',
        EndPositionOpenDate: '2026-12-17',
      },
      {
        StartPositionCloseDate: '2026-12-22',
        StartPositionOpenDate: '2026-12-09',
        EndPositionOpenDate: '2026-12-15',
      },
      {
        StartPositionCloseDate: '2026-12-22',
        StartPositionOpenDate: '2026-11-21',
        EndPositionOpenDate: '2026-12-08',
      },
      {
        StartPositionCloseDate: '2026-12-22',
        StartPositionOpenDate: '2026-09-01',
        EndPositionOpenDate: '2026-11-20',
      },
      { StartPositionCloseDate: '2026-12-22', EndPositionOpenDate: '2026-08-31' },
    ]);
  });

  it("count from the date in Washington, over a month's end, a new year, and a clock change", async () => {
    // One minute to midnight in Washington, on the day its clocks went forward.
    vi.setSystemTime(Date.parse('2027-03-15T03:59:00Z'));

    await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(
      archive.requests.map(({ query }) => [
        query.StartPositionCloseDate,
        query.StartPositionOpenDate,
        query.EndPositionOpenDate,
      ]),
    ).toEqual([
      ['2027-03-14', '2027-03-10', '2027-03-14'],
      ['2027-03-14', '2027-03-08', '2027-03-09'],
      ['2027-03-14', '2027-03-01', '2027-03-07'],
      ['2027-03-14', '2027-02-11', '2027-02-28'],
      ['2027-03-14', '2026-11-22', '2027-02-10'],
      ['2027-03-14', undefined, '2026-11-21'],
    ]);
  });
});

describe('the pages in flight', () => {
  it('are two while nobody waits and no call is reading', async () => {
    archive.records = pagesOf({ A: 2, B: 2, C: 2, D: 2, E: 2, F: 2 });
    archive.latency = () => 2000;

    await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(timeline()).toEqual([
      ['A1', 0],
      ['B1', 250],
      ['C1', 2000],
      ['D1', 2250],
      ['E1', 4000],
      ['F1', 4250],
      ['A2', 6000],
      ['B2', 6250],
      ['C2', 8000],
      ['D2', 8250],
      ['E2', 10_000],
      ['F2', 10_250],
    ]);
  });

  it('are three while a caller waits: first the windows without a page, then the longest', async () => {
    archive.records = pagesOf({ A: 3, B: 1, C: 2, D: 2, E: 7, F: 4 });
    archive.latency = () => 2000;
    const load = new OpeningsLoad(openings.client);
    using _caller = load.attend();

    await resultOf(run(load).promise);

    expect(timeline()).toEqual([
      ['A1', 0],
      ['B1', 250],
      ['C1', 500],
      ['D1', 2000],
      ['E1', 2250],
      ['F1', 2500],
      ['A2', 4000],
      ['E2', 4250],
      ['F2', 4500],
      ['A3', 6000],
      ['E3', 6250],
      ['F3', 6500],
      ['C2', 8000],
      ['E4', 8250],
      ['D2', 8500],
      ['F4', 10_000],
      ['E5', 10_250],
      ['E6', 12_250],
      ['E7', 14_250],
    ]);
  });

  it('are one while a call reads for itself, and two again as soon as it is done', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const call = callerRequest(5000);

    await resultOf(run(new OpeningsLoad(openings.client)).promise);
    await call;

    expect(timeline()).toEqual([
      ['A1', 250],
      ['B1', 2250],
      ['C1', 4250],
      ['D1', 5000],
      ['E1', 6250],
      ['F1', 7000],
    ]);
  });

  it('fall to one when a call comes in the middle, without cancelling those already sent', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const loading = run(new OpeningsLoad(openings.client));
    await clockTo(1000);
    const call = callerRequest(4500);

    await resultOf(loading.promise);
    await call;

    expect(timeline()).toEqual([
      ['A1', 0],
      ['B1', 250],
      ['C1', 2250],
      ['D1', 4250],
      ['E1', 5500],
      ['F1', 6250],
    ]);
    expect(archive.cancelled).toEqual([]);
  });

  it('stay one between the requests of a call that sends one after another', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const call = (async () => {
      for (let sent = 0; sent < 4; sent += 1) await callerRequest(1500);
    })();

    await resultOf(run(new OpeningsLoad(openings.client)).promise);
    await call;

    // The call's requests end at 1500, 3000, 4500, and 6000. Only after the last is there room for a second page.
    expect(timeline()).toEqual([
      ['A1', 250],
      ['B1', 2250],
      ['C1', 4250],
      ['D1', 6000],
      ['E1', 6250],
      ['F1', 8000],
    ]);
  });

  it('are three for a waiting caller even while another call reads for itself', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const load = new OpeningsLoad(openings.client);
    using _caller = load.attend();
    const call = callerRequest(30_000);

    await resultOf(run(load).promise);
    await resultOf(call);

    expect(timeline()).toEqual([
      ['A1', 250],
      ['B1', 500],
      ['C1', 750],
      ['D1', 2250],
      ['E1', 2500],
      ['F1', 2750],
    ]);
  });

  it('rise to three the moment a caller comes', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    const load = new OpeningsLoad(openings.client);
    const loading = run(load);
    await clockTo(1000);
    using _caller = load.attend();

    await resultOf(loading.promise);

    expect(timeline().slice(0, 4)).toEqual([
      ['A1', 0],
      ['B1', 250],
      ['C1', 1000],
      ['D1', 2000],
    ]);
  });

  it('stay three until the last waiting caller has gone, and then fall to two', async () => {
    archive.records = pagesOf({ A: 2, B: 2, C: 2 });
    archive.latency = () => 2000;
    const load = new OpeningsLoad(openings.client);
    const one = load.attend();
    const other = load.attend();
    const loading = run(load);
    await clockTo(1000);
    one[Symbol.dispose]();
    await clockTo(3000);
    other[Symbol.dispose]();

    await resultOf(loading.promise);

    expect(timeline()).toEqual([
      ['A1', 0],
      ['B1', 250],
      ['C1', 500],
      ['D1', 2000],
      ['E1', 2250],
      ['F1', 2500],
      // At 4000 the first of three ends, and nothing takes its place.
      ['A2', 4250],
      ['B2', 4500],
      ['C2', 6250],
    ]);
    expect(archive.cancelled).toEqual([]);
  });
});

describe('the time left', () => {
  it('is unknown until every window has its first page and one more has come', async () => {
    archive.records = pagesOf({ A: 3, B: 1, C: 2, D: 2, E: 7, F: 4 });
    archive.latency = () => 2000;
    const load = new OpeningsLoad(openings.client);
    using _caller = load.attend();
    const loading = run(load);

    expect(load.progress).toEqual({ pagesRead: 0 });
    await clockTo(4499);
    expect(load.progress).toEqual({ pagesRead: 5 });
    await clockTo(4500);
    expect(load.progress).toEqual({ pagesRead: 6, pagesTotal: 19 });
    await clockTo(5999);
    expect(load.restMs).toBeUndefined();
    expect(load.canFinishIn(0)).toBe(true);

    /*
     * A2 took 2 seconds. Left are A 1, C 1, D 1, E 6, and F 3: 12 pages, 24 seconds. E2 has been
     * under way for 1.75 of them and F2 for 1.5, so 20.75 are left. Two at a time that is
     * 10.375. Three at a time it would be 6.9, but window E alone takes 10.25.
     */
    await clockTo(6000);
    expect(load.progress).toEqual({ pagesRead: 7, pagesTotal: 19 });
    expect(load.restMs).toBe(10_375);
    expect(load.canFinishIn(10_250)).toBe(true);
    expect(load.canFinishIn(10_249)).toBe(false);

    await resultOf(loading.promise);
    expect(Date.now() - NOON).toBe(6000 + 10_250);
    expect(load.progress).toEqual({ pagesRead: 19, pagesTotal: 19 });
  });

  it('is judged by the later pages, not by the slower first ones', async () => {
    archive.records = pagesOf({ A: 2, B: 2, C: 2, D: 2, E: 2, F: 2 });
    archive.latency = ({ page }) => (page === 1 ? 10_000 : 2000);
    const load = new OpeningsLoad(openings.client);
    using _caller = load.attend();
    const loading = run(load);

    // First pages arrive in threes, the last at 20.5 seconds. A2 goes out at 20 and is back at 22.
    await clockTo(21_999);
    expect(load.restMs).toBeUndefined();
    await clockTo(22_000);
    // B2 has 250 ms to go and C2 500. D2, E2, and F2 take 2 seconds each.
    expect(load.restMs).toBe(6750 / 2);

    await resultOf(loading.promise);
  });

  it('counts a page that is overdue as about to come, not as time gained for the others', async () => {
    archive.records = pagesOf({ A: 1, B: 5, C: 4, D: 4, E: 4, F: 4 });
    archive.latency = (request) => (pageName(request) === 'B2' ? 30_000 : 2000);
    const load = new OpeningsLoad(openings.client);
    const loading = run(load);

    // B2 goes out at 6 seconds, C2 at 6.25, and D2 at 8.25.
    await clockTo(10_000);

    /*
     * C2 took 2 seconds, and B2 has had 4. Of B's four pages that leaves three, 6 seconds. C has
     * 4 left, D 6 less 1.75, E 6, and F 6. That makes 26.25, two at a time.
     */
    expect(load.progress).toEqual({ pagesRead: 7, pagesTotal: 22 });
    expect(load.restMs).toBe(13_125);
    await resultOf(loading.promise);
  });

  it('is unknown again when a failed load goes on, until the new run has its own pace', async () => {
    archive.records = pagesOf({ A: 4 });
    archive.latency = () => 2000;
    archive.instead = (request) => (pageName(request) === 'A3' ? unreadable : undefined);
    const load = new OpeningsLoad(openings.client);
    await errorOf(run(load).promise);
    archive.instead = () => undefined;
    archive.latency = () => 9000;

    const resumedAt = Date.now();
    const loading = run(load);
    await vi.advanceTimersByTimeAsync(0);
    expect(load.progress).toEqual({ pagesRead: 7, pagesTotal: 9 });
    expect(load.restMs).toBeUndefined();
    await clockTo(resumedAt - NOON + 9000);
    expect(load.restMs).toBe(9000);

    await resultOf(loading.promise);
  });
});

describe('a load that fails', () => {
  it('fails with the first page that fails for good, and cancels those beside it', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    archive.instead = (request) => (pageName(request) === 'C1' ? unreadable : undefined);
    const load = new OpeningsLoad(openings.client);
    using _caller = load.attend();

    const error = await errorOf(run(load).promise);

    expect(error).toMatchObject({ data: { reason: 'upstream_unavailable', retryable: false } });
    expect(Date.now() - NOON).toBe(2500);
    expect(archive.cancelled.map(pageName)).toEqual(['D1', 'E1']);
    expect(archive.inFlight).toEqual([]);
  });

  it('asks for nothing but the missing page when it failed on the last one', async () => {
    archive.records = pagesOf({ A: 3, B: 1, C: 2, D: 2, E: 7, F: 4 });
    archive.latency = () => 2000;
    archive.instead = (request) => (pageName(request) === 'E7' ? unreadable : undefined);
    const load = new OpeningsLoad(openings.client);
    using _caller = load.attend();
    await errorOf(run(load).promise);
    expect(load.progress).toEqual({ pagesRead: 18, pagesTotal: 19 });
    archive.instead = () => undefined;
    const before = archive.requests.length;
    vi.setSystemTime(NOON + 14 * MINUTE);

    const listing = await resultOf(run(load).promise);

    expect(names().slice(before)).toEqual(['E7']);
    // A page has its first and last row here, and the last page of each window one row.
    expect(listing.rows).toHaveLength(5 + 1 + 3 + 3 + 13 + 7);
    expect(listing.asOf).toBe('2026-12-22T17:00:00.000Z');
  });

  it('asks again for the pages that were cancelled', async () => {
    archive.records = pagesOf();
    archive.latency = () => 2000;
    archive.instead = (request) => (pageName(request) === 'C1' ? unreadable : undefined);
    const load = new OpeningsLoad(openings.client);
    using _caller = load.attend();
    await errorOf(run(load).promise);
    archive.instead = () => undefined;
    const before = archive.requests.length;

    const listing = await resultOf(run(load).promise);

    expect(names().slice(before)).toEqual(['C1', 'D1', 'E1', 'F1']);
    expect(listing.rows).toHaveLength(6);
  });

  it('gives a page six tries', async () => {
    archive.records = pagesOf();
    archive.instead = (request) =>
      pageName(request) === 'F1' ? text('Internal error', { status: 500 }) : undefined;

    const error = await errorOf(run(new OpeningsLoad(openings.client)).promise);

    expect(error).toMatchObject({ data: { reason: 'upstream_unavailable', status: 500 } });
    expect(names().filter((name) => name === 'F1')).toHaveLength(6);
  });

  it('has nothing to go on from until it has a page, or once the first is too old', async () => {
    archive.records = pagesOf();
    archive.instead = () => unreadable;
    const load = new OpeningsLoad(openings.client);
    await errorOf(run(load).promise);
    expect(load.canResume(3 * HOUR)).toBe(false);

    archive.instead = (request) => (pageName(request) === 'F1' ? unreadable : undefined);
    const resumedAt = Date.now();
    await errorOf(run(load).promise);

    vi.setSystemTime(resumedAt + 3 * HOUR - 1);
    expect(load.canResume(3 * HOUR)).toBe(true);
    vi.setSystemTime(resumedAt + 3 * HOUR);
    expect(load.canResume(3 * HOUR)).toBe(false);
  });

  it("ends with its owner's reason when that cancels, and leaves no request or timer", async () => {
    archive.records = pagesOf({ A: 3 });
    archive.latency = () => 2000;
    const loading = run(new OpeningsLoad(openings.client));
    await clockTo(3000);
    const reason = new Error('The server is stopping');

    loading.owner.abort(reason);
    await vi.advanceTimersByTimeAsync(0);

    expect(loading.result).toEqual({ status: 'rejected', reason });
    expect(archive.inFlight).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('ten minutes', () => {
  /** Twenty pages of window A, one after another. The others are done long before. */
  const lastPageAt = (ms: number) => {
    archive.records = pagesOf({ A: 20 });
    archive.latency = (request) => {
      const name: PageName = pageName(request);
      if (!name.startsWith('A')) return SECOND;
      return name === 'A20' ? ms - 19 * 30 * SECOND : 30 * SECOND;
    };
  };

  it('are enough for a load whose last page comes just before', async () => {
    lastPageAt(10 * MINUTE - 1);

    const listing = await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(Date.now() - NOON).toBe(10 * MINUTE - 1);
    expect(listing.asOf).toBe('2026-12-22T17:00:00.000Z');
  });

  it('end a load that needs longer, which can go on with the page it was reading', async () => {
    lastPageAt(10 * MINUTE + 1);
    const load = new OpeningsLoad(openings.client);

    const error = await errorOf(run(load).promise);

    expect(Date.now() - NOON).toBe(10 * MINUTE);
    expect(error).toMatchObject({
      message: 'USAJOBS did not send the full listing in time.',
      data: { reason: 'upstream_unavailable' },
    });
    expect(archive.inFlight).toEqual([]);
    const before = archive.requests.length;
    await resultOf(run(load).promise);
    expect(names().slice(before)).toEqual(['A20']);
  });
});

describe('the listing', () => {
  it('has every row of every page once', async () => {
    archive.thin = false;
    archive.records = pagesOf({ B: 0, D: 2 });

    const listing = await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(names()).toEqual(['A1', 'B1', 'C1', 'D1', 'E1', 'F1', 'D2']);
    expect(listing.rows.map(({ controlNumber }) => Number(controlNumber)).sort()).toEqual(
      archive.records.map(({ usajobsControlNumber }) => usajobsControlNumber),
    );
    expect(listing.skipped).toBe(0);
  });

  it('is empty when nothing is open', async () => {
    const listing = await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(listing).toEqual({ asOf: '2026-12-22T17:00:00.000Z', rows: [], skipped: 0 });
  });

  it('leaves out what is not open to applications, and custom announcements', async () => {
    archive.thin = false;
    archive.records = [
      openingIn('A', 1, { positionTitle: 'No status yet', positionOpeningStatus: null }),
      openingIn('A', 2, {
        positionTitle: 'Accepting',
        positionOpeningStatus: 'Accepting applications',
      }),
      openingIn('B', 1, { positionTitle: 'Canceled', positionOpeningStatus: 'Job canceled' }),
      openingIn('C', 1, { positionTitle: 'Closed', positionOpeningStatus: 'Job closed' }),
      openingIn('E', 1, {
        positionTitle: 'Custom',
        hiringpaths: [{ hiringPath: 'Custom announcement' }],
      }),
      openingIn('F', 1, { positionTitle: 'Closes today', positionCloseDate: '2026-12-22' }),
    ];

    const listing = await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(titles(listing).sort()).toEqual(['Accepting', 'Closes today', 'No status yet']);
  });

  it('counts the records it could not read, in every window', async () => {
    archive.thin = false;
    archive.records = [
      openingIn('A', 1),
      openingIn('A', 2, NO_TITLE),
      openingIn('E', 1),
      openingIn('E', 2, NO_TITLE),
      openingIn('E', 3, NO_TITLE),
    ];

    const listing = await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(listing.rows.map(({ controlNumber }) => controlNumber)).toEqual(['1000001', '5000001']);
    expect(listing.skipped).toBe(3);
  });

  describe('of a record that moves to another window during the load', () => {
    const before = { usajobsControlNumber: 9_999_999, positionTitle: 'As first read' };
    const after = { usajobsControlNumber: 9_999_999, positionTitle: 'As last read' };

    it('has it once, as last read, when the newer window was read first', async () => {
      archive.latency = () => 2000;
      archive.records = [openingIn('A', 0, before)];
      const loading = run(new OpeningsLoad(openings.client));
      await clockTo(1000);
      archive.records = [openingIn('F', 0, after)];

      expect(titles(await resultOf(loading.promise))).toEqual(['As last read']);
    });

    it('has it once, as last read, when the older window was read first', async () => {
      archive.latency = () => 2000;
      const others = pagesOf({ A: 2 });
      archive.records = [...others, openingIn('F', 0, before)];
      const loading = run(new OpeningsLoad(openings.client));
      // F1 is asked for at 4.25 seconds and A2, where the record is by then, at 6.
      await clockTo(5000);
      archive.records = [...others, openingIn('A', 0, after)];

      const found = titles(await resultOf(loading.promise)).filter((title) => /^As/.test(title));
      expect(found).toEqual(['As last read']);
    });

    it('does not have it when it was canceled in between', async () => {
      archive.latency = () => 2000;
      archive.records = [openingIn('A', 0, before)];
      const loading = run(new OpeningsLoad(openings.client));
      await clockTo(1000);
      archive.records = [openingIn('F', 0, { ...after, positionOpeningStatus: 'Job canceled' })];

      expect(titles(await resultOf(loading.promise))).toEqual([]);
    });
  });

  describe('of a window that had to start over', () => {
    /**
     * Loads window A in three pages, and has USAJOBS refuse the token of the third. A call that
     * reads for itself keeps the other windows waiting until A has its first page.
     */
    async function loadWithRefusal(change: () => void = () => {}): Promise<Listing> {
      archive.latency = () => 2000;
      const call = callerRequest(5000);
      const loading = run(new OpeningsLoad(openings.client));
      // A1 goes out at 250, B1 at 2250, A2 at 8250, and A3 at 10,250.
      await clockTo(9000);
      archive.forgetTokens();
      change();
      await call;
      return resultOf(loading.promise);
    }

    it('has every row once, and is as old as the oldest page still in it', async () => {
      archive.records = pagesOf({ A: 3 });

      const listing = await loadWithRefusal();

      expect(names().slice(6)).toEqual(['A2', 'A3', 'A1', 'A2', 'A3']);
      expect(listing.rows).toHaveLength(5 + 5);
      expect(listing.asOf).toBe('2026-12-22T17:00:02.250Z');
    });

    it('counts its unreadable records once', async () => {
      archive.records = [openingIn('A', 0, NO_TITLE), ...pagesOf({ A: 3 })];

      expect((await loadWithRefusal()).skipped).toBe(1);
    });

    it('has nothing that was gone when the window was read again', async () => {
      const withdrawn = openingIn('A', 0, { positionTitle: 'Withdrawn' });
      const others = pagesOf({ A: 3 });
      archive.records = [withdrawn, ...others];

      const listing = await loadWithRefusal(() => {
        archive.records = others;
      });

      expect(titles(listing)).not.toContain('Withdrawn');
    });
  });
});

describe('midnight in Washington', () => {
  const lastSecond = Date.parse('2026-12-23T04:59:59Z');

  it('leaves a load that crosses it with the windows it started with, and drops what closed', async () => {
    vi.setSystemTime(lastSecond);
    archive.latency = () => 2000;
    archive.records = [
      openingIn('A', 1, { positionTitle: 'Closed at midnight', positionCloseDate: '2026-12-22' }),
      openingIn('F', 1, { positionTitle: 'Open a day more', positionCloseDate: '2026-12-23' }),
    ];

    const listing = await resultOf(run(new OpeningsLoad(openings.client)).promise);

    expect(archive.requests).toHaveLength(WINDOW_NAMES.length);
    expect(new Set(archive.requests.map(({ query }) => query.StartPositionCloseDate))).toEqual(
      new Set(['2026-12-22']),
    );
    expect(archive.requests.at(-1)?.at).toBeGreaterThan(lastSecond + 1000);
    expect(titles(listing)).toEqual(['Open a day more']);
    expect(listing.asOf).toBe('2026-12-23T04:59:59.000Z');
  });

  it('leaves a load resumed the next day with them too, so that no day falls between two', async () => {
    vi.setSystemTime(lastSecond);
    archive.instead = (request) => (pageName(request) === 'F1' ? unreadable : undefined);
    const load = new OpeningsLoad(openings.client);
    await errorOf(run(load).promise);
    archive.instead = () => undefined;
    vi.setSystemTime(lastSecond + 10 * MINUTE);

    const listing = await resultOf(run(load).promise);

    expect(archive.requests.at(-1)?.query).toEqual({
      StartPositionCloseDate: '2026-12-22',
      EndPositionOpenDate: '2026-08-31',
    });
    expect(listing.asOf).toBe('2026-12-23T04:59:59.000Z');
  });
});
