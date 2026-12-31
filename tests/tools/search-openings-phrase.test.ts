/**
 * @fileoverview Phrase searches through both archive endpoints and both tool surfaces.
 * @module tests/tools/search-openings-phrase.test
 */

import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { searchOpeningsTool } from '@/mcp-server/tools/definitions/search-openings.tool.js';
import { disposeTextStore, initTextStore } from '@/services/openings/text-store.js';
import { inSeries, openTo } from '../helpers/announcements.js';
import { useServices } from '../helpers/services.js';
import { dataOf, errorIn, plainText } from '../helpers/tool-result.js';
import { ANNOUNCEMENT_TEXT, delayed, json, noMatches, text } from '../helpers/upstream.js';
import { pageBody, sparseAnnouncement } from '../helpers/usajobs-records.js';

const services = useServices();
beforeEach(() => {
  initTextStore(services.client);
});
afterEach(disposeTextStore);
const { hold, settle, upstream } = services;
const scope = { series: ['1360'] };
const phrase = { ...scope, text_phrase: 'rescue boat' };
const record = (usajobsControlNumber: number, group = 'The public') =>
  sparseAnnouncement({ usajobsControlNumber, ...inSeries('1360'), ...openTo(group) });

async function call(input: Record<string, unknown>) {
  const result = await settle(runToolContract(searchOpeningsTool, input));
  if (result.status === 'rejected') throw result.reason;
  return result.value;
}

describe('search by announcement text', () => {
  it('keeps keyword searches on the listing', async () => {
    await hold([record(1)]);
    const result = await call({ ...scope, keywords: 'tide' });
    expect(dataOf(result)).toMatchObject({
      totalCount: 1,
      announcements: [{ control_number: '1' }],
    });
    expect(plainText(result)).toContain('Tide Table Clerk');
  });

  it('matches whole adjacent words and preserves negation and visible link text', async () => {
    await hold([record(1), record(2), record(3, 'Veterans'), record(4)]);
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.get('PositionSeries') === '1360',
      json(
        pageBody([
          {
            usajobsControlNumber: 1,
            summary: 'No <b>rescue</b> <a href="https://example.org">boats</a> here. [x](y)',
            hiringPathExplanation: 'Rescue-boat crew only',
          },
          { usajobsControlNumber: 2, summary: 'Rescue boating. Rescue another boat.' },
          { usajobsControlNumber: 3, summary: 'Rescue boat' },
          {
            usajobsControlNumber: 4,
            summary: '<a href="https://example.org/rescue-boat">Boat rescue</a>',
          },
        ]),
      ),
    );
    const result = await call(phrase);
    expect(dataOf(result)).toMatchObject({
      totalCount: 1,
      applied: { text_phrase: 'rescue boat' },
      limited_to_others: { count: 1 },
      announcements: [
        {
          control_number: '1',
          text_matches: [
            { section: 'summary', excerpt: 'No rescue boats here. [x](y)' },
            { section: 'agency_clarification', excerpt: 'Rescue-boat crew only' },
          ],
        },
      ],
    });
    expect(plainText(result)).toContain('No rescue boats here. [x](y)');
    expect(plainText(result)).toContain('agency_clarification');
    expect(JSON.stringify(result.content)).not.toContain('[x](y)');
  });

  it('rejects an unsupported scope before loading the listing', async () => {
    expect(errorIn(await call({ text_phrase: 'housing' })).data).toMatchObject({
      reason: 'text_scope_required',
      recovery: { hint: expect.stringContaining('single series') },
    });
  });

  it('distinguishes missing texts from no mention', async () => {
    await hold([record(1)]);
    upstream.serve(ANNOUNCEMENT_TEXT, () => true, noMatches);
    expect(plainText(await call(phrase))).toContain('missing');
  });

  it('resumes the third page after the shared budget runs out and binds cursors to the phrase', async () => {
    await hold([record(1), record(2), record(3)]);
    const requested: string[] = [];
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      () => true,
      (request) => {
        const params = new URL(request.url).searchParams;
        const n = Number(params.get('page') ?? 1);
        requested.push(String(n));
        const page = pageBody(
          [{ usajobsControlNumber: n, duties: 'Rescue boats' }],
          n < 3 ? { next: `${ANNOUNCEMENT_TEXT}?page=${n + 1}`, totalCount: 3 } : undefined,
        );
        return delayed(20_000, json(page))(request);
      },
    );
    expect(errorIn(await call(phrase)).data).toMatchObject({
      reason: 'snapshot_loading',
      pages_read: 2,
      retryable: true,
      recovery: { hint: expect.stringContaining('15 minutes') },
    });
    const page = dataOf<{ next_cursor: string }>(await call({ ...phrase, limit: 1 }));
    expect(page).toMatchObject({ totalCount: 3, announcements: [{ control_number: '3' }] });
    expect(
      errorIn(await call({ ...phrase, text_phrase: 'boat', cursor: page.next_cursor })).data.reason,
    ).toBe('invalid_cursor');
    const rest = await call({ ...phrase, cursor: page.next_cursor });
    expect(dataOf(rest)).toMatchObject({
      totalCount: 3,
      announcements: [{ control_number: '2' }, { control_number: '1' }],
    });
    expect(plainText(rest)).toContain('duties: Rescue boats');
    expect(requested).toEqual(['1', '2', '3', '3']);
  });

  it('does not treat an outage as zero results or follow a link outside the text endpoint', async () => {
    await hold([record(1)]);
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      () => true,
      json(
        pageBody([], {
          next: '/api/HistoricJoa?next=wrong',
          totalCount: 4,
        }),
      ),
    );
    expect(errorIn(await call(phrase)).data).toMatchObject({
      reason: 'upstream_unavailable',
      retryable: false,
    });
  });

  it('restarts a refused continuation only once and can still recover on another call', async () => {
    await hold([record(1), record(2)]);
    let refused = 0;
    const next = `${ANNOUNCEMENT_TEXT}?page=2`;
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.has('PositionSeries'),
      json(
        pageBody([{ usajobsControlNumber: 1, summary: 'Rescue boats' }], { next, totalCount: 2 }),
      ),
    );
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.has('page'),
      (request) =>
        (refused++ < 2
          ? text('expired', { status: 400 })
          : json(pageBody([{ usajobsControlNumber: 2, summary: 'Rescue boats' }])))(request),
    );
    expect(errorIn(await call(phrase)).data).toMatchObject({
      reason: 'upstream_unavailable',
      status: 400,
    });
    expect(refused).toBe(2);
    expect(dataOf(await call(phrase))).toMatchObject({ totalCount: 2 });
  });

  it('combines series groups with agencies and reports exactly how many removing the phrase frees', async () => {
    await hold([record(1), record(2, 'Veterans')]);
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.get('HiringDepartmentCodes') === 'QX' && p.get('PositionSeries') === '1360',
      json(
        pageBody([
          { usajobsControlNumber: 1, summary: 'Boating' },
          { usajobsControlNumber: 2, summary: 'Rescue boats' },
        ]),
      ),
    );
    const response = await call({
      ...phrase,
      agencies: ['QX'],
      series: ['1300'],
      keywords: 'tide',
    });
    expect(dataOf(response)).toMatchObject({ totalCount: 0, limited_to_others: { count: 1 } });
    expect(plainText(response)).toMatch(/without text_phrase, 1/i);
  });

  it('narrows each group to one covering series without multiplying archive requests', async () => {
    const rows = [
      { ...record(1), hiringAgencyCode: 'QXHB', ...inSeries('1360', '0610') },
      { ...record(2), hiringAgencyCode: 'QXHB', ...inSeries('0610') },
      { ...record(3), hiringAgencyCode: 'QXTB', ...inSeries('1360') },
      { ...record(4), hiringAgencyCode: 'QXTB', ...inSeries('2210') },
      { ...record(5), hiringDepartmentCode: 'AR', ...inSeries('2210') },
      { ...record(6), hiringDepartmentCode: 'NV', ...inSeries('1360') },
      { ...record(7), hiringDepartmentCode: 'AF', ...inSeries('0303') },
      { ...record(8), hiringDepartmentCode: 'AF', ...inSeries('0610') },
    ];
    await hold(rows);
    const requests: string[] = [];
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      () => true,
      (request) => {
        const p = new URL(request.url).searchParams;
        const agency = p.get('HiringAgencyCodes');
        const department = p.get('HiringDepartmentCodes');
        const code = p.get('PositionSeries');
        requests.push(`${agency ?? department}:${code ?? '*'}`);
        const data = rows
          .filter((r) =>
            agency ? r.hiringAgencyCode === agency : r.hiringDepartmentCode === department,
          )
          .filter((r) => !code || r.jobcategories.some((c) => c.series === code))
          .map(({ usajobsControlNumber }) => ({ usajobsControlNumber, summary: 'Rescue boats' }));
        return json(pageBody(data))(request);
      },
    );
    const result = await call({
      ...phrase,
      agencies: ['QXHB', 'QXTB', 'AR', 'NV', 'AF', 'QXHB'],
      series: ['1300', '0600', '2210', '1360'],
    });
    expect(dataOf(result)).toMatchObject({ totalCount: 7 });
    expect(plainText(result)).toContain('summary: Rescue boats');
    expect(requests.sort()).toEqual(['AF:0610', 'AR:2210', 'NV:1360', 'QXHB:0610', 'QXTB:*']);
  });

  it('finishes once every requested control number has text, before an unrelated page', async () => {
    await hold([record(1), { ...record(2), ...inSeries('0610') }]);
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.get('PositionSeries') === '1360',
      json(
        pageBody([{ usajobsControlNumber: 1, summary: 'Rescue boats' }], {
          next: `${ANNOUNCEMENT_TEXT}?page=2`,
          totalCount: 2,
        }),
      ),
    );
    upstream.serve(ANNOUNCEMENT_TEXT, (p) => p.has('page'), text('expired', { status: 404 }));
    const result = await call(phrase);
    expect(dataOf(result)).toMatchObject({ totalCount: 1 });
    expect(plainText(result)).toContain('summary: Rescue boats');
    const pages = upstream.requests.map(({ request }) => new URL(request.url).searchParams);
    expect(pages.some((p) => p.has('page'))).toBe(false);
  });

  it.each([true, false])('checks queued pairs for cached texts (%s)', async (found) => {
    const series = ['1360', '0610', '0303', '2210', '1550'];
    await hold([{ ...record(1), ...inSeries(...series) }]);
    let reads = 0;
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      () => true,
      (req) => {
        reads++;
        if (!found && reads < 5) return noMatches(req);
        return json(pageBody([{ usajobsControlNumber: 1, summary: 'Rescue boats' }]))(req);
      },
    );
    const result = await call({ ...phrase, series });
    expect(dataOf(result)).toMatchObject({ totalCount: 1 });
    expect(plainText(result)).toContain('summary: Rescue boats');
    expect(reads).toBe(found ? 4 : 5);
  });

  it('rejects a sixth pair even if there are no open records', async () => {
    expect(
      errorIn(await call({ ...phrase, series: ['1360', '0610', '2210'], agencies: ['QX', 'DD'] }))
        .data.reason,
    ).toBe('text_scope_required');
  });

  it('can combine five scopes and count an opening in all five just once', async () => {
    const series = ['1360', '0610', '0303', '2210', '1550'];
    await hold([
      { ...record(1), ...inSeries(...series) },
      ...series.map((code, i) => ({ ...record(i + 2), ...inSeries(code) })),
    ]);
    const requests: string[] = [];
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      (p) => p.has('PositionSeries'),
      (req) => {
        const code = String(new URL(req.url).searchParams.get('PositionSeries'));
        requests.push(code);
        return json(
          pageBody([
            { usajobsControlNumber: 1, summary: 'Rescue boats' },
            { usajobsControlNumber: series.indexOf(code) + 2, summary: 'Unrelated' },
          ]),
        )(req);
      },
    );
    expect(dataOf(await call({ ...phrase, series }))).toMatchObject({ totalCount: 1 });
    expect(requests.sort()).toEqual([...series].sort());
  });

  it('uses the same scoped query before a snapshot arrives', async () => {
    services.archive.records = [record(1), record(2, 'Veterans')];
    upstream.always(
      ANNOUNCEMENT_TEXT,
      {
        PositionSeries: '1360',
        StartPositionCloseDate: '2026-12-22',
        EndPositionOpenDate: '2026-12-22',
      },
      json(
        pageBody([
          { usajobsControlNumber: 1, duties: 'Rescue boats' },
          { usajobsControlNumber: 2, duties: 'Rescue boats' },
        ]),
      ),
    );
    const result = await call({ ...phrase, hiring_paths: ['vet'], targeted_only: true });
    expect(dataOf(result)).toMatchObject({
      totalCount: 1,
      announcements: [{ control_number: '2', matched_paths: ['vet'] }],
    });
    expect(plainText(result)).toContain('duties: Rescue boats');
    await services.finishLoading();
  });

  it('reports a cursor past the last match after the text changes', async () => {
    await hold([record(1), record(2)]);
    let second = 'Rescue boats';
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      () => true,
      (req) =>
        json(
          pageBody([
            { usajobsControlNumber: 1, duties: second },
            { usajobsControlNumber: 2, duties: 'Rescue boats' },
          ]),
        )(req),
    );
    const { next_cursor: cursor } = dataOf<{ next_cursor: string }>(
      await call({ ...phrase, limit: 1 }),
    );
    second = 'No mention';
    await vi.advanceTimersByTimeAsync(15 * 60_000);
    const result = await call({ ...phrase, cursor });
    expect(dataOf(result)).toMatchObject({
      totalCount: 1,
      announcements: [],
      notice: 'This cursor is past the last match.',
    });
    expect(plainText(result)).toContain('past the last match');
  });

  it('counts distinct open records in the group before applying remaining filters', async () => {
    const outside = Array.from({ length: 1500 }, (_, i) => ({
      ...record(i + 2),
      ...inSeries('0610'),
    }));
    await hold([record(1), ...outside]);
    upstream.serve(
      ANNOUNCEMENT_TEXT,
      () => true,
      json(pageBody([{ usajobsControlNumber: 1, summary: 'Rescue boats' }])),
    );
    expect(dataOf(await call({ ...phrase, agencies: ['QX'], series: ['1300'] }))).toMatchObject({
      totalCount: 1,
    });
    expect(
      errorIn(
        await call({ ...phrase, agencies: ['QX'], series: ['1300', '0610'], keywords: 'zebra' }),
      ).data.reason,
    ).toBe('text_scope_required');
  });

  it.each(['!!!', 'a'.repeat(201)])('refuses an invalid phrase', async (text_phrase) => {
    expect(errorIn(await call({ ...scope, text_phrase })).data.reason).toBe('invalid_arguments');
  });

  it('leaves blank form fields unset', async () => {
    await hold([record(1)]);
    expect(dataOf(await call({ text_phrase: '  ' }))).toMatchObject({ totalCount: 1 });
  });
});
