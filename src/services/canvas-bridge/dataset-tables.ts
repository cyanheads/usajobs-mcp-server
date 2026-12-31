/**
 * @fileoverview The SQL tables a history result becomes. Each column is defined once: its type,
 * what a caller is told about it, and where its value comes from.
 * @module services/canvas-bridge/dataset-tables
 */

import type { ColumnType } from '@cyanheads/mcp-ts-core/canvas';
import {
  type Announcement,
  announcementUrl,
  hiringAgency,
  isCanceled,
  isRemote,
  type Place,
  toAnnualPay,
} from '../announcements/announcement.js';
import { yearOf } from '../history/history-plan.js';
import type { CodeNames } from '../reference/code-names.js';
import { findHiringPath, PUBLIC_PATH } from '../reference/hiring-paths.js';
import type { HistoryResult } from './canvas-bridge.js';

type Cell = string | number | boolean | undefined;

interface Column<Row> {
  readonly description: string;
  readonly name: string;
  readonly type: ColumnType;
  readonly value: (row: Row) => Cell;
}

/** One table of a dataset. */
export interface DatasetTable {
  readonly columns: readonly Omit<Column<never>, 'value'>[];
  /** Its name is the dataset's, an underscore, and this. */
  readonly suffix: string;
  /** Its rows for one result, each made as it is read. */
  toRows(result: HistoryResult): Iterable<Record<string, Cell>>;
}

function defineTable<Row>(
  suffix: string,
  read: (result: HistoryResult) => Iterable<Row>,
  columns: readonly Column<Row>[],
): DatasetTable {
  return {
    suffix,
    columns,
    *toRows(result) {
      for (const row of read(result)) {
        yield Object.fromEntries(columns.map(({ name, value }) => [name, value(row)]));
      }
    },
  };
}

/** An announcement with what its row needs from the result around it. */
interface AnnouncementEntry {
  readonly names: CodeNames;
  readonly retrievedAt: string;
  readonly row: Announcement;
}

/** One of an announcement's locations, hiring paths, or series. */
interface Part<T> {
  readonly controlNumber: string;
  readonly part: T;
}

const CONTROL_NUMBER = 'The announcement. Joins the four tables.';

const announcements = defineTable<AnnouncementEntry>(
  'announcements',
  ({ names, retrievedAt, rows }) => rows.map((row) => ({ names, retrievedAt, row })),
  [
    {
      name: 'control_number',
      type: 'VARCHAR',
      description: CONTROL_NUMBER,
      value: ({ row }) => row.controlNumber,
    },
    {
      name: 'announcement_number',
      type: 'VARCHAR',
      description: "The agency's own number. Several announcements can share one.",
      value: ({ row }) => row.announcementNumber,
    },
    {
      name: 'title',
      type: 'VARCHAR',
      description: 'Job title.',
      value: ({ row }) => row.title,
    },
    {
      name: 'url',
      type: 'VARCHAR',
      description: 'The announcement on USAJOBS.',
      value: ({ row }) => announcementUrl(row),
    },
    {
      name: 'apply_on_usajobs',
      type: 'BOOLEAN',
      description:
        'Whether USAJOBS marks online applications as enabled. The agency’s instructions can differ.',
      value: ({ row }) => row.applyOnUsajobs,
    },
    {
      name: 'agency',
      type: 'VARCHAR',
      description: 'The hiring agency, or its department when no agency is named.',
      value: ({ names, row }) => hiringAgency(row, names),
    },
    {
      name: 'agency_code',
      type: 'VARCHAR',
      description: 'Code of the agency.',
      value: ({ row }) => row.agencyCode,
    },
    {
      name: 'department',
      type: 'VARCHAR',
      description: 'The department or independent agency it belongs to.',
      value: ({ row }) => row.departmentName,
    },
    {
      name: 'department_code',
      type: 'VARCHAR',
      description: 'Code of the department.',
      value: ({ row }) => row.departmentCode,
    },
    {
      name: 'organization',
      type: 'VARCHAR',
      description: 'The office or unit within the agency.',
      value: ({ row }) => row.organization,
    },
    {
      name: 'pay_plan',
      type: 'VARCHAR',
      description: 'Pay plan code, such as GS. Grades compare only within one pay plan.',
      value: ({ row }) => row.payPlan,
    },
    {
      name: 'grade_min',
      type: 'VARCHAR',
      description: 'Lowest grade offered, as published.',
      value: ({ row }) => row.gradeMin,
    },
    {
      name: 'grade_max',
      type: 'VARCHAR',
      description: 'Highest grade offered, as published.',
      value: ({ row }) => row.gradeMax,
    },
    {
      name: 'promotion_potential',
      type: 'VARCHAR',
      description:
        'Highest grade reachable without competing again, or None. Often NULL before June 2018; None starts in September 2018.',
      value: ({ row }) => row.promotionPotential,
    },
    {
      name: 'grade_min_number',
      type: 'INTEGER',
      description: 'grade_min as a number, to sort and compare. NULL for a letter grade.',
      value: ({ row }) => toNumber(row.gradeMin),
    },
    {
      name: 'grade_max_number',
      type: 'INTEGER',
      description: 'grade_max as a number, to sort and compare. NULL for a letter grade.',
      value: ({ row }) => toNumber(row.gradeMax),
    },
    {
      name: 'salary_min',
      type: 'DOUBLE',
      description: 'Lowest advertised pay in US dollars, for the time salary_period names.',
      value: ({ row }) => row.salaryMin,
    },
    {
      name: 'salary_max',
      type: 'DOUBLE',
      description: 'Highest advertised pay in US dollars, for the time salary_period names.',
      value: ({ row }) => row.salaryMax,
    },
    {
      name: 'salary_period',
      type: 'VARCHAR',
      description: 'What the pay is for, such as Per Year or Per Hour.',
      value: ({ row }) => row.salaryPeriod,
    },
    {
      name: 'salary_min_annual',
      type: 'DOUBLE',
      description:
        'Derived: salary_min for a year. Yearly pay as published, hourly pay times 2,087, otherwise NULL.',
      value: ({ row }) => toYearly(row.salaryMin, row.salaryPeriod),
    },
    {
      name: 'salary_max_annual',
      type: 'DOUBLE',
      description:
        'Derived: salary_max for a year. Yearly pay as published, hourly pay times 2,087, otherwise NULL.',
      value: ({ row }) => toYearly(row.salaryMax, row.salaryPeriod),
    },
    {
      name: 'appointment_type',
      type: 'VARCHAR',
      description: 'Such as Permanent, Term, or Temporary.',
      value: ({ row }) => row.appointmentType,
    },
    {
      name: 'service_type',
      type: 'VARCHAR',
      description:
        'Competitive, Excepted, or Senior Executive. Almost always NULL before August 2018; populated from September 2018 on.',
      value: ({ row }) => row.serviceType,
    },
    {
      name: 'work_schedule',
      type: 'VARCHAR',
      description: 'Such as Full-time or Intermittent.',
      value: ({ row }) => row.workSchedule,
    },
    {
      name: 'clearance',
      type: 'VARCHAR',
      description: 'Security clearance the job requires.',
      value: ({ row }) => row.clearance,
    },
    {
      name: 'travel',
      type: 'VARCHAR',
      description: 'How much travel the job asks for, in the words of USAJOBS.',
      value: ({ row }) => row.travel,
    },
    {
      name: 'total_openings',
      type: 'VARCHAR',
      description:
        'How many people may be hired: a number as text, many, or few. TRY_CAST it to add up.',
      value: ({ row }) => row.totalOpenings,
    },
    {
      name: 'closing_type',
      type: 'VARCHAR',
      description:
        'Such as Closing Date, or Applicant Cut-Off, which can close before that day. Almost always NULL before August 2018; populated from September 2018 on.',
      value: ({ row }) => row.closingType,
    },
    {
      name: 'status',
      type: 'VARCHAR',
      description:
        'How far along it is: Accepting applications, Job closed, Applications under review, Job canceled, or Candidate selected. Many are never brought up to date. NULL on the day of posting.',
      value: ({ row }) => row.status,
    },
    {
      name: 'supervisory',
      type: 'BOOLEAN',
      description: 'Whether the job supervises others.',
      value: ({ row }) => row.supervisory,
    },
    {
      name: 'remote',
      type: 'BOOLEAN',
      description: 'Whether the job can be done from anywhere in the US.',
      value: ({ row }) => isRemote(row),
    },
    {
      name: 'open_to_public',
      type: 'BOOLEAN',
      description:
        'Whether anyone could apply, and not only certain groups. NULL when no hiring paths were published (mostly February to April 2018).',
      value: ({ row }) => (row.openTo.length === 0 ? undefined : row.openTo.includes(PUBLIC_PATH)),
    },
    {
      name: 'canceled',
      type: 'BOOLEAN',
      description: 'Whether status is Job canceled. A count of these is a floor.',
      value: ({ row }) => isCanceled(row),
    },
    {
      name: 'opens',
      type: 'DATE',
      description: 'First day to apply.',
      value: ({ row }) => row.opens,
    },
    {
      name: 'closes',
      type: 'DATE',
      description: 'Last day to apply, in US Eastern time.',
      value: ({ row }) => row.closes,
    },
    {
      name: 'expire_date',
      type: 'DATE',
      description:
        'A date USAJOBS keeps beside the others. It can fall before opens or after closes, so use closes for when applications ended.',
      value: ({ row }) => row.expireDate,
    },
    {
      name: 'open_year',
      type: 'INTEGER',
      description: 'The year of opens.',
      value: ({ row }) => yearOf(row.opens),
    },
    {
      name: 'location_count',
      type: 'INTEGER',
      description: 'How many locations it lists.',
      value: ({ row }) => row.locations.length,
    },
    {
      name: 'retrieved_at',
      type: 'TIMESTAMP',
      description: 'When the search that staged it read USAJOBS, in UTC.',
      value: ({ retrievedAt }) => retrievedAt,
    },
  ],
);

const locations = defineTable<Part<Place>>(
  'locations',
  ({ rows }) => parts(rows, (row) => row.locations),
  [
    {
      name: 'control_number',
      type: 'VARCHAR',
      description: `${CONTROL_NUMBER} One row for each of its locations.`,
      value: ({ controlNumber }) => controlNumber,
    },
    {
      name: 'city',
      type: 'VARCHAR',
      description:
        'City, or a phrase such as Anywhere in the U.S. (remote job) or Location Negotiable After Selection.',
      value: ({ part }) => part.city,
    },
    {
      name: 'state',
      type: 'VARCHAR',
      description:
        'Name of the US state or territory. NULL outside the US, and for a US entry without a state, such as a remote job.',
      value: ({ part }) => part.state,
    },
    {
      name: 'country',
      type: 'VARCHAR',
      description: 'Name of the country.',
      value: ({ part }) => part.country,
    },
  ],
);

const paths = defineTable<Part<string>>('paths', ({ rows }) => parts(rows, (row) => row.openTo), [
  {
    name: 'control_number',
    type: 'VARCHAR',
    description: `${CONTROL_NUMBER} One row for each group it accepted.`,
    value: ({ controlNumber }) => controlNumber,
  },
  {
    name: 'path',
    type: 'VARCHAR',
    description:
      'Hiring path code of the group, such as public, vet, or fed-competitive. NULL for a group without a code. fed-competitive, fed-internal-search, and land start in May 2018; earlier internal jobs were mostly special-authorities or custom.',
    value: ({ part }) => findHiringPath(part)?.code,
  },
  {
    name: 'label',
    type: 'VARCHAR',
    description: 'The group in the words of USAJOBS.',
    value: ({ part }) => findHiringPath(part)?.label ?? part,
  },
]);

const series = defineTable<Part<{ code: string; name: string | undefined }>>(
  'series',
  ({ names, rows }) =>
    parts(rows, (row) => row.series.map((code) => ({ code, name: names.series(code) }))),
  [
    {
      name: 'control_number',
      type: 'VARCHAR',
      description: `${CONTROL_NUMBER} One row for each of its series.`,
      value: ({ controlNumber }) => controlNumber,
    },
    {
      name: 'series',
      type: 'VARCHAR',
      description: "Four-digit occupational series, as text: '0110', not 110.",
      value: ({ part }) => part.code,
    },
    {
      name: 'series_name',
      type: 'VARCHAR',
      description: 'Name of the occupation.',
      value: ({ part }) => part.name,
    },
  ],
);

/** The tables of every dataset, in the order they are listed. */
export const DATASET_TABLES: readonly DatasetTable[] = [announcements, locations, paths, series];

/** The columns of a dataset's table, by the table's name. */
export function columnsOf(tableName: string): DatasetTable['columns'] {
  return DATASET_TABLES.filter(({ suffix }) => tableName.endsWith(`_${suffix}`)).flatMap(
    ({ columns }) => columns,
  );
}

function* parts<T>(
  rows: readonly Announcement[],
  list: (row: Announcement) => readonly T[],
): Generator<Part<T>> {
  for (const row of rows) {
    for (const part of list(row)) yield { controlNumber: row.controlNumber, part };
  }
}

function toNumber(grade: string | undefined): number | undefined {
  return grade !== undefined && /^\d+$/.test(grade) ? Number(grade) : undefined;
}

function toYearly(amount: number | undefined, period: string | undefined): number | undefined {
  return amount === undefined ? undefined : toAnnualPay(amount, period);
}
