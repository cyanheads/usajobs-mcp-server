/**
 * @fileoverview What each range of General Schedule grades generally asks for, in OPM's terms.
 * The ranges overlap, so a grade can belong to two of them.
 * @module services/reference/gs-grades
 */

/** A range of General Schedule grades with one set of usual requirements. */
export interface GsGradeRange {
  readonly code: string;
  readonly description: string;
  readonly label: string;
  /** The highest grade in the range. */
  readonly max: number;
  /** The lowest grade in the range. */
  readonly min: number;
}

/** OPM's page on grades. It adds that each announcement sets its own requirements. */
export const GS_GRADES_URL = 'https://usajobshelp.opm.gov/hc/en-us/articles/52684199594899';

/** When the table was last checked against {@link GS_GRADES_URL}, as `YYYY-MM-DD`. */
export const GS_GRADES_CHECKED_ON = '2026-12-22';

/** Every range, lowest first. As text, the codes sort in another order. */
export const GS_GRADE_RANGES: readonly GsGradeRange[] = [
  {
    code: 'GS 1-4',
    label: 'GS-1 to GS-4',
    min: 1,
    max: 4,
    description:
      'A high school diploma or three months of general work experience. These are usually entry-level jobs.',
  },
  {
    code: 'GS 5-7',
    label: 'GS-5 to GS-7',
    min: 5,
    max: 7,
    description: 'A college degree or at least one year of specialized experience.',
  },
  {
    code: 'GS 7-11',
    label: 'GS-7 to GS-11',
    min: 7,
    max: 11,
    description:
      "At least one year of specialized work experience, or advanced education in the field, such as a master's or doctoral degree.",
  },
  {
    code: 'GS 11-15',
    label: 'GS-11 to GS-15',
    min: 11,
    max: 15,
    description:
      'Generally at least one year of expert or advanced specialized work experience. Some jobs require supervisory or managerial experience, and often you can or must have an advanced degree.',
  },
];
