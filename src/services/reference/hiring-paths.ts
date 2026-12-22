/**
 * @fileoverview The groups an announcement can accept, which USAJOBS calls hiring paths. Records
 * name a group only by its label, and the published code list spells some labels another way,
 * so both are mapped to one short code here.
 * @module services/reference/hiring-paths
 */

import { toWords } from '../announcements/word-match.js';

/** One group of applicants. */
export interface HiringPath {
  /** Other names people use for the group, accepted as input. */
  readonly aliases?: readonly string[];
  /** USAJOBS's own code in lowercase, except `custom`, which it calls `NOPUBLIC`. */
  readonly code: string;
  /** The label in announcement records. */
  readonly label: string;
  /** A remark that is this server's, not OPM's. */
  readonly note?: string;
  /** Labels with the same meaning. "&" for "and" and letter case need no entry. */
  readonly otherLabels?: readonly string[];
  /** OPM's wording, from https://usajobshelp.opm.gov/hc/en-us/articles/53059807800979. */
  readonly whoCanApply?: string;
}

/** Open to everyone. */
export const PUBLIC_PATH = 'public';

/** Open to the hiring agency's own staff. */
export const INTERNAL_PATH = 'fed-internal-search';

/** An announcement that is not a public vacancy. */
export const CUSTOM_PATH = 'custom';

/** When the table was last checked against OPM's page, as `YYYY-MM-DD`. */
export const HIRING_PATHS_CHECKED_ON = '2026-12-22';

/** Every group, in the order `open_to` lists them. */
export const HIRING_PATHS: readonly HiringPath[] = [
  {
    code: PUBLIC_PATH,
    label: 'The public',
    whoCanApply: 'Any U.S. citizen or national can apply.',
    aliases: ['general public'],
  },
  {
    code: 'vet',
    label: 'Veterans',
    whoCanApply: "Veterans under veterans' preference or other hiring options can apply.",
    aliases: ['veteran'],
  },
  {
    code: 'fed-competitive',
    label: 'Federal employees - Competitive service',
    whoCanApply: 'Federal employees in the competitive service can apply.',
    aliases: ['competitive service'],
  },
  {
    code: 'fed-excepted',
    label: 'Federal employees - Excepted service',
    whoCanApply: 'Federal employees in the excepted service can apply.',
    aliases: ['excepted service'],
  },
  {
    code: INTERNAL_PATH,
    label: 'Internal to an agency',
    otherLabels: [
      'Internal to an agency - appears on USAJOBS',
      'Internal to an agency - does not appear on USAJOBS',
    ],
    whoCanApply: 'You must already be employed by the agency to apply.',
    note: 'To find these with usajobs_search_openings, pass the agency the applicant works for as current_agency; it is not a value of hiring_paths.',
  },
  {
    code: 'fed-transition',
    label: 'Career transition (CTAP, ICTAP, RPL)',
    whoCanApply: 'Displaced or surplus federal employees in some programs can apply.',
    aliases: ['career transition', 'CTAP', 'ICTAP', 'RPL'],
  },
  {
    code: 'land',
    label: 'Land and base management',
    whoCanApply:
      'Current or former employees from a land or base management facility who meet certain requirements can apply.',
    aliases: ['land management'],
  },
  {
    code: 'mspouse',
    label: 'Military spouses',
    whoCanApply:
      'Spouses of active duty service members, 100% disabled veterans or service members who died while on active duty can apply.',
    aliases: ['military spouse'],
  },
  {
    code: 'nguard',
    label: 'National Guard and reserves',
    whoCanApply: 'You must be in the National Guard or reserves, or willing to join, to apply.',
    aliases: ['national guard', 'reserves'],
  },
  {
    code: 'student',
    label: 'Students',
    whoCanApply: 'You must be a current student to apply.',
  },
  {
    code: 'graduates',
    label: 'Recent graduates',
    whoCanApply: 'You must be a recent graduate to apply.',
    note: 'Few announcements use this label; public jobs at GS-5 and GS-7 are the wider pool.',
    aliases: ['graduate', 'recent graduate'],
  },
  {
    code: 'ses',
    label: 'Senior executives',
    whoCanApply: 'You must be a senior executive to apply.',
    aliases: ['senior executive', 'senior executive service'],
  },
  {
    code: 'disability',
    label: 'Individuals with disabilities',
    whoCanApply: 'You must qualify for Schedule A hiring to apply.',
    aliases: ['disabilities', 'schedule A'],
  },
  {
    code: 'overseas',
    label: 'Family of overseas employees',
    whoCanApply: 'You must be a family member of an overseas federal employee to apply.',
  },
  {
    code: 'native',
    label: 'Native Americans',
    whoCanApply: 'Those who meet certain requirements can apply.',
    aliases: ['native american'],
  },
  {
    code: 'peace',
    label: 'Peace Corps & AmeriCorps Vista',
    whoCanApply:
      'If you worked for these organizations and meet certain requirements, you can apply.',
    aliases: ['peace corps', 'americorps', 'americorps vista'],
  },
  {
    code: 'special-authorities',
    label: 'Special authorities',
    whoCanApply: 'If you fall under certain hiring authorities, you can apply.',
  },
  {
    code: CUSTOM_PATH,
    label: 'Custom announcement',
    note: 'Not a public vacancy. usajobs_search_openings leaves it out; usajobs_search_history counts it.',
  },
];

const BY_CODE = new Map(HIRING_PATHS.map((path) => [path.code, path]));

/** Labels are compared as words, which settles case and "&" against "and". */
const labelKey = (label: string) => toWords(label).join(' ');

const CODE_BY_LABEL = new Map(
  HIRING_PATHS.flatMap(({ code, label, otherLabels = [] }) =>
    [label, ...otherLabels].map((spelling) => [labelKey(spelling), code] as const),
  ),
);

/** Every name a caller may use for a group beside its code, as `[name, code]`. */
export const HIRING_PATH_ALIASES: readonly (readonly [string, string])[] = HIRING_PATHS.flatMap(
  ({ code, label, otherLabels = [], aliases = [] }) =>
    [label, ...otherLabels, ...aliases].map((name) => [name, code] as const),
);

/** The group with this code, or `undefined` for a label that has no code. */
export function findHiringPath(code: string): HiringPath | undefined {
  return BY_CODE.get(code);
}

/**
 * The codes for an announcement's labels, each once and in table order, since USAJOBS changes
 * their order between requests. A label not in the table stays as text, after the codes.
 */
export function toHiringPathCodes(labels: readonly string[]): string[] {
  const codes = new Set(labels.map((label) => CODE_BY_LABEL.get(labelKey(label)) ?? label));
  const known = HIRING_PATHS.map(({ code }) => code).filter((code) => codes.delete(code));
  return [...known, ...[...codes].sort()];
}
