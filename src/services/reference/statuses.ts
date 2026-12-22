/**
 * @fileoverview What an announcement's status says about it. Records and the published code list
 * name two of the statuses differently.
 * @module services/reference/statuses
 */

/** One status of an announcement. */
export interface AnnouncementStatus {
  /** USAJOBS's number for the status, or `none` where it has set no status. */
  readonly code: string;
  readonly description: string;
  /** The status as announcement records give it. */
  readonly label: string;
  /** The code list's name for it, where that differs. */
  readonly otherLabel?: string;
}

/** When the table was last checked against USAJOBS's code list, as `YYYY-MM-DD`. */
export const STATUSES_CHECKED_ON = '2026-12-22';

/** Every status, in code order. */
export const ANNOUNCEMENT_STATUSES: readonly AnnouncementStatus[] = [
  {
    code: '1',
    label: 'Accepting applications',
    description: "Open, if today is within the announcement's dates.",
  },
  {
    code: '2',
    label: 'Job closed',
    description: 'Closed, with no outcome reported.',
  },
  {
    code: '3',
    label: 'Applications under review',
    otherLabel: 'Reviewing applications',
    description: 'Closed to applicants. Often the last status ever set.',
  },
  {
    code: '4',
    label: 'Job canceled',
    description: 'The agency canceled it. It may be announced again under a new number.',
  },
  {
    code: '5',
    label: 'Candidate selected',
    otherLabel: 'Hiring complete',
    description: 'A selection was reported.',
  },
  {
    code: 'none',
    label: 'No status',
    description:
      'The announcement has no status field. It was posted today, and USAJOBS has not set a status yet.',
  },
];
