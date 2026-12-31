/**
 * @fileoverview Tests for what is asked of all openings at once: which announcements belong among
 * them on a day, how many each code has, and the series behind a job title.
 * @module tests/services/openings/listing.test
 */

import { describe, expect, it, vi } from 'vitest';
import { type Announcement, normalizeAnnouncement } from '@/services/announcements/announcement.js';
import {
  countOpenings,
  isOpening,
  type Listing,
  rankSeriesByTitle,
  seriesFromTitles,
} from '@/services/openings/listing.js';
import { rawAnnouncementSchema } from '@/services/usajobs/raw-schemas.js';
import {
  type AnnouncementRecord,
  announcement,
  sparseAnnouncement,
} from '../../helpers/usajobs-records.js';

const held = (record: AnnouncementRecord): Announcement =>
  normalizeAnnouncement(rawAnnouncementSchema.parse(record));

const listingOf = (...records: AnnouncementRecord[]): Listing => ({
  asOf: '2026-12-22T17:00:00.000Z',
  rows: records.map(held),
  skipped: 0,
});

const paths = (...labels: string[]) => ({
  hiringpaths: labels.map((hiringPath) => ({ hiringPath })),
});
const series = (...codes: string[]) => ({
  jobcategories: codes.map((code) => ({ series: code })),
});

describe('isOpening', () => {
  const dates = { positionOpenDate: '2026-12-14', positionCloseDate: '2027-01-08' };

  it.each([
    ['the day before it opens', '2026-12-13', false],
    ['the day it opens', '2026-12-14', true],
    ['the day it closes', '2027-01-08', true],
    ['the day after it closes', '2027-01-09', false],
  ])('on %s', (_, day, expected) => {
    expect(isOpening(held(sparseAnnouncement(dates)), day)).toBe(expected);
  });

  it.each<[string, Partial<AnnouncementRecord>, boolean]>([
    ['that accepts applications', { positionOpeningStatus: 'Accepting applications' }, true],
    ['without a status', { positionOpeningStatus: null }, true],
    ['that was canceled', { positionOpeningStatus: 'Job canceled' }, false],
    ['under review', { positionOpeningStatus: 'Applications under review' }, false],
    ['open to several groups', paths('The public', 'Veterans'), true],
    ['open to a group nobody has heard of', paths('Retired lighthouse keepers'), true],
    ['of the custom kind', paths('Custom announcement'), false],
    ['of the custom kind among others', paths('Veterans', 'Custom announcement'), false],
  ])('an announcement %s', (_, overrides, expected) => {
    expect(isOpening(held(announcement(overrides)), '2026-12-22')).toBe(expected);
  });
});

describe('countOpenings', () => {
  it('counts an announcement under each of its codes', () => {
    const counts = countOpenings(
      listingOf(
        announcement({ ...series('1360', '0303'), ...paths('The public', 'Veterans') }),
        announcement({ ...series('0303'), ...paths('Veterans'), payScale: 'AD' }),
        announcement({ hiringAgencyCode: 'QXLH', ...series('0303'), ...paths('Students') }),
      ),
    );

    expect(Object.fromEntries(counts.agencies)).toEqual({ QX: 3, QXTB: 2, QXLH: 1 });
    expect(Object.fromEntries(counts.hiringPaths)).toEqual({ public: 1, vet: 2, student: 1 });
    expect(Object.fromEntries(counts.payPlans)).toEqual({ GS: 2, AD: 1 });
    expect(Object.fromEntries(counts.series)).toEqual({ '0303': 3, '1360': 1 });
  });

  it('counts an announcement once when its agency has the code of its department', () => {
    const { agencies } = countOpenings(listingOf(announcement({ hiringAgencyCode: 'QX' })));

    expect(Object.fromEntries(agencies)).toEqual({ QX: 1 });
  });

  it('counts a code once that an announcement has twice', () => {
    const { series: counted } = countOpenings(listingOf(announcement(series('0303', '0303'))));

    expect(Object.fromEntries(counted)).toEqual({ '0303': 1 });
  });

  it('has nothing for the codes that an announcement lacks', () => {
    const counts = countOpenings(listingOf(sparseAnnouncement()));

    expect([...counts.agencies]).toEqual([['QX', 1]]);
    expect(counts.hiringPaths.size + counts.payPlans.size + counts.series.size).toBe(0);
  });

  it('has nothing at all for an empty listing', () => {
    const counts = countOpenings(listingOf());

    expect(Object.values(counts).map(({ size }) => size)).toEqual([0, 0, 0, 0]);
  });
});

describe('seriesFromTitles', () => {
  const find = seriesFromTitles(
    listingOf(
      announcement({ positionTitle: 'Harbor Pilot (Night)', ...series('5784') }),
      announcement({ positionTitle: 'Harbor Pilot', ...series('5784', '0303') }),
      announcement({ positionTitle: 'Harbor Clerk', ...series('0303') }),
      announcement({ positionTitle: 'Harbor Porter', ...series('0302') }),
      announcement({ positionTitle: 'IT Items Keeper', ...series('2210') }),
      announcement({ positionTitle: 'Harbor Volunteer', jobcategories: null }),
    ),
  );

  it('gives the series of the titles with every word, most used first, then by number', () => {
    expect(find(['harbor'])).toEqual(['0303', '5784', '0302']);
    expect(find(['pilot', 'harbor'])).toEqual(['5784', '0303']);
    expect(find(['harbor', 'keeper'])).toEqual([]);
  });

  it('matches the start of a word from three letters on, and whole words below that', () => {
    expect(find(['nig'])).toEqual(['5784']);
    expect(find(['it'])).toEqual(['2210']);
    expect(find(['ni'])).toEqual([]);
  });

  it('looks at titles only, not at the agency or department', () => {
    // Every one of them is at the Bureau of Imaginary Tides, Department of Invented Affairs.
    expect(find(['imaginary'])).toEqual([]);
    expect(find(['harbor', 'tides'])).toEqual([]);
  });

  it('compares each word once, however often it comes', () => {
    const startsWith = vi.spyOn(String.prototype, 'startsWith');
    const compared = (words: string[]) => {
      startsWith.mockClear();
      expect(find(words)).toEqual(['0303', '5784', '0302']);
      return startsWith.mock.calls.length;
    };
    const once = compared(['harbor']);
    expect(once).toBeGreaterThan(0);
    expect(compared(Array(20).fill('harbor'))).toBe(once);
    startsWith.mockRestore();
  });

  it('gives nothing for no words, rather than every series', () => {
    expect(find([])).toEqual([]);
  });
});

describe('rankSeriesByTitle', () => {
  it('keeps compound and plural matches through the title prefilter', () => {
    const jobs = listingOf(
      announcement({ positionTitle: 'Firefighter', ...series('0081') }),
      announcement({ positionTitle: 'Fire Fighter', ...series('0081') }),
      announcement({ positionTitle: 'Fly', ...series('1234') }),
    );
    expect(rankSeriesByTitle(jobs, ['firefighter'])).toEqual([['0081', 2]]);
    expect(rankSeriesByTitle(jobs, ['fire', 'fighters'])).toEqual([['0081', 2]]);
    expect(rankSeriesByTitle(jobs, ['flies'])).toEqual([['1234', 1]]);
  });

  it('does not join words across the separator between title and subtitle', () => {
    const jobs = listingOf(
      announcement({
        positionTitle: 'Job Fair - Child & Youth Program Assistant',
        ...series('1702'),
      }),
      announcement({ positionTitle: 'Fork-Lift Operator', ...series('5704') }),
    );
    expect(rankSeriesByTitle(jobs, ['fairchild'])).toEqual([]);
    expect(rankSeriesByTitle(jobs, ['forklift'])).toEqual([['5704', 1]]);
  });

  const listing = listingOf(
    announcement({ positionTitle: 'Harbor Pilot (Night)', ...series('5784') }),
    announcement({ positionTitle: 'Harbor Pilot', ...series('5784', '0303') }),
    announcement({ positionTitle: 'Harbor Clerk', ...series('0303') }),
    announcement({ positionTitle: 'Harbor Porter', ...series('0302') }),
    announcement({ positionTitle: 'IT Items Keeper', ...series('2210') }),
    announcement({ positionTitle: 'Harbor Volunteer', jobcategories: null }),
  );

  it('pairs each matching series with its title-match count, most used first then by code', () => {
    expect(rankSeriesByTitle(listing, ['harbor'])).toEqual([
      ['0303', 2],
      ['5784', 2],
      ['0302', 1],
    ]);
    expect(rankSeriesByTitle(listing, ['pilot', 'harbor'])).toEqual([
      ['5784', 2],
      ['0303', 1],
    ]);
    expect(rankSeriesByTitle(listing, ['it'])).toEqual([['2210', 1]]);
    expect(rankSeriesByTitle(listing, ['imaginary'])).toEqual([]);
    expect(rankSeriesByTitle(listing, [])).toEqual([]);
  });
});
