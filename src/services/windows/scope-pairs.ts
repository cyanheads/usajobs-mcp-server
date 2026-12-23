/**
 * @fileoverview Turns the series and agencies of a call into archive queries. The archive takes
 * one series and one agency or department a request, so several of each means one query for
 * every combination.
 * @module services/windows/scope-pairs
 */

import type { CodeEntry, CodeList } from '../reference/code-lists.js';
import { isSeriesGroup } from '../reference/series-codes.js';
import type { AnnouncementQuery } from '../usajobs/usajobs-client.js';

/** The most combinations one call reads. */
export const MAX_SCOPE_PAIRS = 5;

/** Headings of the agency list whose members file under codes of their own. */
const UMBRELLA_CODES = new Set(['OT', 'LL', 'EOP']);

/** An agency as announcements and the archive know it: a whole department, or one agency. */
export type AgencyScope =
  | Required<Pick<AnnouncementQuery, 'departmentCode'>>
  | Required<Pick<AnnouncementQuery, 'agencyCode'>>;

/** The scope of one archive query. A side without a member is open, so with none it is every announcement. */
export type ScopePair = Pick<AnnouncementQuery, 'agencyCode' | 'departmentCode' | 'series'>;

/** Whether the code stands for a group of agencies, which the archive can't be asked for. */
export function isUmbrella(code: string): boolean {
  return UMBRELLA_CODES.has(code);
}

/**
 * What a resolved agency covers. Two characters are a department, four an agency. The one
 * exception is a department the list has no entry for but its `00`: `PO00` is all it has for the
 * Postal Service, whose announcements are mostly filed under `PO01`, so it stands for `PO`. With
 * both `HE` and `HE00` listed, `HE00` is only the headquarters.
 *
 * @param entry - Not an umbrella.
 */
export function toAgencyScope({ code }: CodeEntry, { byCode }: CodeList): AgencyScope {
  const department = code.slice(0, 2);
  const isDepartment =
    code === department || (code === `${department}00` && !byCode.has(department));
  return isDepartment ? { departmentCode: department } : { agencyCode: code };
}

/**
 * Every combination of the series and agencies, each once. Either list can be empty, which
 * leaves that side open; with both empty there are none. Compare the length with
 * {@link MAX_SCOPE_PAIRS} before reading them.
 *
 * With a group among the series, the agencies are read whole, and the caller has to pick its
 * series out of what comes. The archive takes no group: it answers one as if there were no jobs.
 *
 * @returns Undefined for a group without agencies, since no query leads to it. An empty list would
 * stand for every announcement there is.
 */
export function toScopePairs(
  series: readonly string[],
  agencies: readonly AgencyScope[],
): ScopePair[] | undefined {
  const hasGroup = series.some(isSeriesGroup);
  if (hasGroup && agencies.length === 0) return;
  const bySeries = hasGroup ? [] : [...new Set(series)].map((code) => ({ series: code }));
  const byAgency = [
    ...new Map(agencies.map((agency) => [Object.values(agency).join(), agency])).values(),
  ];
  if (bySeries.length === 0) return byAgency;
  if (byAgency.length === 0) return bySeries;
  return bySeries.flatMap((one) => byAgency.map((agency) => ({ ...agency, ...one })));
}
