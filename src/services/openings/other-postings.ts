/**
 * @fileoverview Possible postings of one vacancy for different hiring paths.
 * @module services/openings/other-postings
 */

import type { Announcement, Place } from '../announcements/announcement.js';
import { toWords } from '../announcements/word-match.js';
import { isOpening, type Listing } from './listing.js';

/** Compare against the existing listing only. USAJOBS supplies no link between these records. */
export function otherPostings(job: Announcement, listing: Listing, today: string): Announcement[] {
  if (
    !isOpening(job, today) ||
    !job.agencyCode ||
    !job.payPlan ||
    !job.workSchedule ||
    !job.openTo.length
  )
    return [];
  const title = toWords(job.title).join(' ');
  if (!title) return [];
  const groups = new Set(job.openTo);
  const locations = new Set(job.locations.filter((place) => place.city).map(locationKey));
  return listing.rows.filter(
    (other) =>
      other.controlNumber !== job.controlNumber &&
      other.agencyCode === job.agencyCode &&
      other.departmentCode === job.departmentCode &&
      other.organization === job.organization &&
      other.payPlan === job.payPlan &&
      other.gradeMin === job.gradeMin &&
      other.gradeMax === job.gradeMax &&
      other.workSchedule === job.workSchedule &&
      !(job.appointmentType === 'Permanent' && other.appointmentType === 'Temporary') &&
      !(job.appointmentType === 'Temporary' && other.appointmentType === 'Permanent') &&
      other.openTo.length > 0 &&
      (groups.size !== other.openTo.length || other.openTo.some((path) => !groups.has(path))) &&
      isOpening(other, today) &&
      toWords(other.title).join(' ') === title &&
      other.locations.some((place) => locations.has(locationKey(place))),
  );
}

function locationKey({ city, state, country }: Place): string {
  return JSON.stringify([city, state, country]);
}
