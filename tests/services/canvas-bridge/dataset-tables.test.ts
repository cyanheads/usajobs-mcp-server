/**
 * @fileoverview Tests for the SQL tables a history result becomes: every column of a full and of a
 * sparse record, one row for each location, path, and series, and columns that are as described.
 * @module tests/services/canvas-bridge/dataset-tables.test
 */

import { describe, expect, it } from 'vitest';
import { columnsOf } from '@/services/canvas-bridge/dataset-tables.js';
import { inSeries, location, NO_NAMES, openTo } from '../../helpers/announcements.js';
import { useCanvas } from '../../helpers/canvas.js';
import { announcement } from '../../helpers/usajobs-records.js';

const canvas = useCanvas();

const rowsOf = async (sql: string) => (await canvas.bridge.query(sql, 1000, canvas.context())).rows;

/** The announcements of a new dataset, by number. */
const stagedRows = async (...args: Parameters<typeof canvas.stage>) => {
  const { name } = await canvas.stage(...args);
  return rowsOf(`SELECT * FROM ${name}_announcements ORDER BY control_number`);
};

describe('the announcements table', () => {
  it('holds everything a full record says', async () => {
    expect(await stagedRows([announcement({ positionExpireDate: '2027-01-05' })])).toEqual([
      {
        control_number: '900000001',
        announcement_number: 'QX-27-0001-TT',
        apply_on_usajobs: true,
        title: 'Tide Table Clerk',
        url: 'https://www.usajobs.gov/job/900000001',
        agency: 'Bureau of Imaginary Tides',
        agency_code: 'QXTB',
        department: 'Department of Invented Affairs',
        department_code: 'QX',
        organization: 'Harbor Desk',
        pay_plan: 'GS',
        grade_min: '9',
        grade_max: '11',
        promotion_potential: '12',
        grade_min_number: 9,
        grade_max_number: 11,
        salary_min: 61000,
        salary_max: 94500.5,
        salary_period: 'Per Year',
        salary_min_annual: 61000,
        salary_max_annual: 94500.5,
        appointment_type: 'Permanent',
        service_type: 'Competitive',
        work_schedule: 'Full-time',
        clearance: 'Not Required',
        travel: 'Occasional travel',
        total_openings: '3',
        closing_type: 'Closing Date',
        status: 'Accepting applications',
        supervisory: false,
        remote: false,
        open_to_public: true,
        canceled: false,
        opens: '2026-12-14',
        closes: '2027-01-08',
        expire_date: '2027-01-05',
        open_year: 2026,
        location_count: 2,
        retrieved_at: '2026-12-22 16:58:30',
      },
    ]);
  });

  it('leaves NULL what a sparse record leaves out', async () => {
    const [row = {}] = await stagedRows([{}]);

    const known = Object.entries(row).filter(([, value]) => value !== null);
    expect(Object.fromEntries(known)).toEqual({
      control_number: '1',
      title: 'Tide Table Clerk',
      url: 'https://www.usajobs.gov/job/1',
      agency: 'Department of Invented Affairs',
      department: 'Department of Invented Affairs',
      department_code: 'QX',
      remote: false,
      canceled: false,
      opens: '2026-12-14',
      closes: '2027-01-08',
      open_year: 2026,
      location_count: 0,
      retrieved_at: '2026-12-22 16:58:30',
    });
    expect(row.open_to_public).toBeNull();
    expect(row.apply_on_usajobs).toBeNull();
    expect(Object.keys(row)).toHaveLength(39);
  });

  it('keeps a disabled application distinct from an unknown flag', async () => {
    const rows = await stagedRows([{ disableAppyOnline: 'Y' }, { disableAppyOnline: '?' }]);
    expect(rows.map((row) => row.apply_on_usajobs)).toEqual([false, null]);
  });

  it.each([
    ['yearly', 'Per Year', 61000.4, 61000.4],
    ['hourly', 'Per Hour', 20.5, 42784],
    ['paid by the day', 'Per Day', 300, null],
    ['paid without a period', null, 300, null],
  ])('gives pay a yearly amount when it is %s', async (_, salaryType, amount, annual) => {
    const [row] = await stagedRows([{ salaryType, minimumSalary: amount, maximumSalary: amount }]);

    expect(row).toMatchObject({
      salary_min: amount,
      salary_max: amount,
      salary_min_annual: annual,
      salary_max_annual: annual,
    });
  });

  it('fills in only the end of the pay and of the grades that was published', async () => {
    const [row] = await stagedRows([
      { minimumGrade: '05', maximumSalary: 48_000, salaryType: 'Per Year' },
    ]);

    expect(row).toMatchObject({
      grade_min: '5',
      grade_min_number: 5,
      grade_max: null,
      grade_max_number: null,
      salary_min: null,
      salary_min_annual: null,
      salary_max: 48_000,
      salary_max_annual: 48_000,
    });
  });

  it.each([
    ['09', '9', 9],
    ['15', '15', 15],
    ['00', null, null],
    ['A', 'A', null],
    ['4B', '4B', null],
  ])('keeps grade %s as text, and as a number if it is one', async (grade, text, number) => {
    const [row] = await stagedRows([{ minimumGrade: grade, maximumGrade: grade }]);

    expect(row).toMatchObject({
      grade_min: text,
      grade_max: text,
      grade_min_number: number,
      grade_max_number: number,
    });
  });

  it('says what is remote, canceled, supervisory, or limited to certain groups', async () => {
    const remote = location('Anywhere in the U.S. (remote job)', null);
    const rows = await stagedRows([
      { positionlocations: [location('Astoria', 'Oregon'), remote], ...openTo('Veterans') },
      { positionOpeningStatus: 'Job canceled', ...openTo('Veterans', 'The public') },
      { positionOpeningStatus: 'Candidate selected', supervisoryStatus: 'Y' },
    ]);

    const flags = rows.map(({ canceled, open_to_public, remote: isRemote, supervisory }) => [
      isRemote,
      canceled,
      supervisory,
      open_to_public,
    ]);
    expect(flags).toEqual([
      [true, false, null, false],
      [false, true, null, true],
      [false, false, true, null],
    ]);
  });

  it('notes 2018 field transitions and NULL open_to_public in column descriptions', () => {
    const describe = (table: string, column: string) =>
      columnsOf(`df_test_${table}`).find(({ name }) => name === column)?.description;

    expect(describe('announcements', 'open_to_public')).toContain('NULL');
    expect(describe('announcements', 'open_to_public')).toContain('2018');
    expect(describe('announcements', 'service_type')).toContain('August 2018');
    expect(describe('announcements', 'service_type')).toContain('September 2018');
    expect(describe('announcements', 'closing_type')).toContain('August 2018');
    expect(describe('announcements', 'closing_type')).toContain('September 2018');
    expect(describe('announcements', 'promotion_potential')).toContain('June 2018');
    expect(describe('announcements', 'promotion_potential')).toContain('September 2018');
    expect(describe('paths', 'path')).toContain('May 2018');
    expect(describe('paths', 'path')).toContain('special-authorities');
  });

  it('names an agency from the code list only when the record has no name for it', async () => {
    const records = [
      { hiringAgencyCode: 'QXHB' },
      { hiringAgencyCode: 'QXHB', hiringAgencyName: 'Lamp Office' },
      { hiringAgencyCode: 'QXZZ' },
    ];

    expect((await stagedRows(records)).map(({ agency }) => agency)).toEqual([
      'Harbor Lights Administration',
      'Lamp Office',
      'Department of Invented Affairs',
    ]);
  });

  it('keeps text as it is, whatever it holds', async () => {
    const title = `Clerk's "Tide" | \\ $1 {x} ; DROP TABLE x -- 🌊 é`;

    expect(await stagedRows([{ positionTitle: title }])).toMatchObject([{ title }]);
  });
});

describe('the tables beside it', () => {
  it('hold a row for each location, path, and series', async () => {
    const { name, tables } = await canvas.stage([
      {
        positionlocations: [
          location('Astoria', 'Oregon'),
          location('Reykjavik', null, 'Iceland'),
          location('Location Negotiable After Selection', null),
        ],
        ...openTo('Moon walkers', 'Veterans', 'The public'),
        ...inSeries('2210', '0303', '9999'),
      },
      { ...inSeries('0303') },
      {},
    ]);

    expect(tables).toEqual([
      { name: `${name}_announcements`, rows: 3 },
      { name: `${name}_locations`, rows: 3 },
      { name: `${name}_paths`, rows: 3 },
      { name: `${name}_series`, rows: 4 },
    ]);
    const us = 'United States';
    expect(await rowsOf(`SELECT * FROM ${name}_locations ORDER BY city`)).toEqual([
      { control_number: '1', city: 'Astoria', state: 'Oregon', country: us },
      {
        control_number: '1',
        city: 'Location Negotiable After Selection',
        state: null,
        country: us,
      },
      { control_number: '1', city: 'Reykjavik', state: null, country: 'Iceland' },
    ]);
    expect(await rowsOf(`SELECT * FROM ${name}_paths ORDER BY label`)).toEqual([
      { control_number: '1', path: null, label: 'Moon walkers' },
      { control_number: '1', path: 'public', label: 'The public' },
      { control_number: '1', path: 'vet', label: 'Veterans' },
    ]);
    expect(await rowsOf(`SELECT * FROM ${name}_series ORDER BY ALL`)).toEqual([
      { control_number: '1', series: '0303', series_name: 'Miscellaneous Clerk And Assistant' },
      { control_number: '1', series: '2210', series_name: 'Information Technology Management' },
      { control_number: '1', series: '9999', series_name: null },
      { control_number: '2', series: '0303', series_name: 'Miscellaneous Clerk And Assistant' },
    ]);
  });

  it('are there without a row when no record has any', async () => {
    const { name, tables } = await canvas.stage([{}]);

    expect(tables.map(({ rows }) => rows)).toEqual([1, 0, 0, 0]);
    for (const table of ['locations', 'paths', 'series']) {
      expect(await rowsOf(`SELECT * FROM ${name}_${table}`)).toEqual([]);
    }
  });

  it('go without names while the code lists are not in', async () => {
    const records = [{ hiringAgencyCode: 'QXHB', ...inSeries('0303'), ...openTo('Veterans') }];
    const { name } = await canvas.stage(records, { names: NO_NAMES });

    expect(await rowsOf(`FROM ${name}_series`)).toEqual([
      { control_number: '1', series: '0303', series_name: null },
    ]);
    // Hiring paths come from a table of the server's own.
    expect(await rowsOf(`FROM ${name}_paths`)).toMatchObject([{ path: 'vet', label: 'Veterans' }]);
    expect(await rowsOf(`FROM ${name}_announcements`)).toMatchObject([
      { agency: 'Department of Invented Affairs', agency_code: 'QXHB' },
    ]);
  });
});

it.each(['announcements', 'locations', 'paths', 'series'])(
  'describes the columns of %s as the engine has them',
  async (table) => {
    const { name } = await canvas.stage([announcement()]);

    const columns = await rowsOf(`DESCRIBE ${name}_${table}`);

    expect(columns.map((column) => [column.column_name, column.column_type])).toEqual(
      columnsOf(`${name}_${table}`).map((column) => [column.name, column.type]),
    );
    const required = columns.filter((column) => column.null === 'NO');
    expect(required.map((column) => column.column_name)).toEqual(['control_number']);
  },
);
