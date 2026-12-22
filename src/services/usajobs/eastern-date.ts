/**
 * @fileoverview Today's date where USAJOBS keeps its calendar. Open and close dates turn over
 * at midnight US Eastern time, whatever the server's own time zone.
 * @module services/usajobs/eastern-date
 */

const EASTERN_PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Today in US Eastern time, as `YYYY-MM-DD`. */
export function todayEastern(): string {
  return toEasternDate(Date.now());
}

/** The date in US Eastern time at a moment given in epoch milliseconds, as `YYYY-MM-DD`. */
export function toEasternDate(epochMs: number): string {
  const parts = new Map(
    EASTERN_PARTS.formatToParts(epochMs).map(({ type, value }) => [type, value]),
  );
  return `${parts.get('year')}-${parts.get('month')}-${parts.get('day')}`;
}
