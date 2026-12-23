/**
 * @fileoverview What an announcement's status says about it, and every name it goes by. Records
 * and the published code list name two of the statuses differently, and callers have names of
 * their own.
 * @module services/reference/statuses
 */

import { NO_STATUS, type STATUSES } from '../announcements/filters.js';

/** One status of an announcement. */
export interface AnnouncementStatus {
  /** Other names people use for the status, accepted as input. */
  readonly aliases?: readonly string[];
  /** USAJOBS's number for the status, or `none` where it has set no status. */
  readonly code: string;
  readonly description: string;
  /** The status as announcement records give it. */
  readonly label: string;
  /** The code list's name for it, where that differs. */
  readonly otherLabel?: string;
  /** What a `statuses` input calls it. */
  readonly value: (typeof STATUSES)[number];
}

/** When the table was last checked against USAJOBS's code list, as `YYYY-MM-DD`. */
export const STATUSES_CHECKED_ON = '2026-12-22';

/**
 * Every status, in code order. `open` is no name for one, because the dates decide that too, nor
 * are `filled` and `hired`: a selection is not a hire, and USAJOBS doesn't report hires.
 */
export const ANNOUNCEMENT_STATUSES: readonly AnnouncementStatus[] = [
  {
    code: '1',
    value: 'accepting-applications',
    label: 'Accepting applications',
    description: "Open, if today is within the announcement's dates.",
  },
  {
    code: '2',
    value: 'job-closed',
    label: 'Job closed',
    description: 'Closed, with no outcome reported.',
    aliases: ['closed'],
  },
  {
    code: '3',
    value: 'applications-under-review',
    label: 'Applications under review',
    otherLabel: 'Reviewing applications',
    description: 'Closed to applicants. Often the last status ever set.',
    aliases: ['under review'],
  },
  {
    code: '4',
    value: 'job-canceled',
    label: 'Job canceled',
    description: 'The agency canceled it. It may be announced again under a new number.',
    aliases: ['canceled', 'cancelled', 'job cancelled'],
  },
  {
    code: '5',
    value: 'candidate-selected',
    label: 'Candidate selected',
    otherLabel: 'Hiring complete',
    description: 'A selection was reported.',
    aliases: ['selected'],
  },
  {
    code: 'none',
    value: 'not-published',
    label: 'No status',
    description:
      'The announcement has no status field. It was posted today, and USAJOBS has not set a status yet.',
    aliases: [NO_STATUS],
  },
];

/**
 * Every name a caller may use for a status, its code and labels among them, as `[name, value]`
 * for an input that takes values of `STATUSES`.
 */
export const STATUS_ALIASES: readonly (readonly [string, AnnouncementStatus['value']])[] =
  ANNOUNCEMENT_STATUSES.flatMap(({ aliases = [], code, label, otherLabel, value }) =>
    [code, label, ...(otherLabel === undefined ? [] : [otherLabel]), ...aliases].map(
      (name) => [name, value] as const,
    ),
  );
