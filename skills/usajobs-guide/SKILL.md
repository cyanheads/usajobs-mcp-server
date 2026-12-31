---
name: usajobs-guide
description: Gates for the usajobs_* tools over US federal job announcements. Covers which groups to pass for a veteran, student, or federal employee, where the real eligibility text is, jobs posted twice, telework, what a job pays in one city, and SQL over past announcements. Use when finding or vetting a federal job for a person, or before reporting federal pay, a hiring trend, or a cancellation rate.
license: Apache-2.0
metadata:
  author: cyanheads
  version: "1.2"
---

## Scope

What agencies advertised on USAJOBS, open or past. No key is needed. There are no hires, headcounts, applicants, or pay tables, and no tool applies for a job.

## Identifiers

- **Control number**: nine digits, in every row and in all four SQL tables. It opens that one announcement, long after it closed too.
- **Announcement number**: the agency's own, on every row that has one. Announcement text also gives it to point to another posting of the same job, and `usajobs_get_announcement` takes it as printed there.
- **Agency code**: `usajobs_list_reference` with topic `agencies` finds it by a word of the name, and shows the department above it. Which of the two to pass matters in Gate 2.
- **Dataset name** (`df_…`): in `dataset`, on the first page of a history result only. Nothing lists datasets, so keep the name.

## Gates

### Before telling a person about a job

1. **Read the eligibility text to its end.** `open_to` can be wider than what the agency accepts. The agency clarification may narrow it to one career field or to people within commuting distance. It can also say nothing about who may apply, or only point to a "Who May Apply" list in `qualifications`, as Army announcements do. Read both before saying someone can apply, and say so when neither settles it. Check `apply_on_usajobs` and read `how_to_apply` before directing someone to apply. The flag can disagree with the instructions, and the agency may use a separate site.
2. **Check for internal postings across the department.** `current_agency` matches the office that filed the posting. A VA hospital can accept employees from all of VA, including Veterans Benefits Administration staff. Use the broader department code to find those postings, then read the clarification to rule out vacancies restricted to one office. The first page of an agency search can tell you how many postings the switch adds.
3. **Check `other_postings` first.** One job can have separate announcements for the public and for people with a hiring preference. These are possible matches from the open listing. Open each control number and check its groups, dates and instructions. If the field is absent or the titles differ, look for a second announcement number in the text and search by title and agency with `hiring_paths: ["any"]`. For closed postings use history. Tell someone who fits both about both applications.
4. **Check what the agency says about telework.** Search a series or agency with `text_phrase: "telework"` to find mentions. For each shortlisted job, omit `sections` in `usajobs_get_announcement` and read the entire text and `eligibility.agency_clarification`. A mention may rule out telework or describe benefits in general. `remote: false` leaves telework possible, and the rarely used `telework` appointment type tells you little. If the text is missing, try the announcement page. If it says nothing, report telework as unknown.
5. **A city is the named duty station, not the area around it.** There is no search by distance. Military bases and neighboring towns are cities of their own: `San Antonio` leaves out Fort Sam Houston, Lackland AFB, and Randolph AFB. Pass a list of the places within reach, or search the state and read the locations.
6. **Tell a pool from a vacancy.** An announcement that stays open for months for `many` or `few` openings, or has "Public Notice" or "Anticipated" in its title, may collect applicants for jobs that don't exist yet. The agency clarification, `summary`, `requirements`, or `evaluation` says so, sometimes for other announcements too. Don't present it as a job to be filled now.

### Before reporting pay

7. **Read pay for one place from announcements for that place alone.** A range runs from the lowest grade in the cheapest location to the highest grade in the dearest. For what a grade pays in a city, use announcements in the same series with `grade_min` equal to `grade_max` and that city as the only location. Those nearly always agree, so a few are enough. Physicians (`0602`) and nurses (`0610`) are the main exceptions, with several scales or specialty bands in one pay plan and grade — compare within one specialty. "Location Negotiable" and remote each count as one location but span many.
8. **Don't translate GS grades into other pay plans.** Some agencies use bands or letters, so a search by GS grade finds nothing there. To find jobs at a similar level, drop the grade and set `salary_min` to what the GS grade pays (Gate 7). That tests only the top of a range, so check the bottom of each match.

### Before reporting counts

9. **Pairs count twice.** Both postings in Gate 3 are counted, and both can end as `Candidate selected`. How common pairs are differs by agency and year, so estimate them (SQL below) before comparing either.
10. **Canceled doesn't mean the job went away.** Many canceled jobs are announced again within months under the same title and office, and one half of a pair can be canceled while someone is selected from the other. Look for both before saying a job was cut.
11. **Compare canceled shares only where outcomes are recorded alike.** Some agencies close out nearly every announcement and others leave most `Applications under review` or `Job closed`, so a low share can be poor record-keeping. Recent announcements have had less time to be canceled or filled. Set the shares of `Job canceled` and `Candidate selected` side by side, from `by_status` for years and from SQL for agencies. Where the rest is large or uneven, report both shares and don't rank.
12. **Compare the current year with the same days of earlier years.** End each window on the same month and day, one call for each. `by_year` marks a year as `partial`; `window_counts` shows it only in its dates.

## Core chain

1. Ask which groups the person belongs to, then search with all of them:

   | Person | Pass | Watch for |
   |:-------|:-----|:----------|
   | Federal employee | `fed-competitive`, `fed-excepted`, or both if they don't know, and their department as `current_agency` | A 1 under Position Occupied, block 34 of their SF-50, is the competitive service |
   | Former federal employee | `fed-competitive` | The text has to name former employees or reinstatement. Some take only current employees |
   | Student | Run two searches: `student` with `internships` in `appointment_types`, and `student` with `targeted_only: true` (no `appointment_types`) | Many student internships use `Permanent`, `Temporary`, or other appointment types, while `targeted_only` alone drops internships also open to the public |

2. Shortlist by place, pay, and closing date (Gates 5 to 8).
3. Open each one with `usajobs_get_announcement` and check who may apply, how to apply, telework, and possible second postings (Gates 1, 3, 4, 6).

## Workflows

**Will this job come up again?** Search history by agency and series, find the title, and compare its opening days over the years. Then open the latest one by control number to see what it asked for.

**SQL over history.** Where the SQL tools are listed, the first page of a history result stages all its matches as four tables, named in `dataset`: `<dataset>_announcements`, `_locations`, `_paths`, and `_series`. Call `usajobs_dataframe_describe` with the dataset name for the columns, then `usajobs_dataframe_query`. Every history call stages a dataset of its own, and one query can name several. They last six hours at most, less when newer ones need the room.

- History has no filter for the groups an announcement accepted. Join `_paths` for that. Before May 2018, `fed-competitive`, `fed-internal-search`, and `land` were rare or unused (internal jobs were mostly `special-authorities` or `custom`); `service_type` and `closing_type` became common in August–September 2018, and `promotion_potential` is often NULL before June 2018. `open_to_public` is NULL when no hiring paths were published (mostly February–April 2018), so `WHERE NOT open_to_public` excludes unknown rows.
- `_paths`, `_series`, and `_locations` have several rows for one announcement. After a join, count `DISTINCT control_number`.
- Datasets can overlap, and `UNION` over all columns keeps both copies because `retrieved_at` differs. Select named columns without it.
- For Gate 7, `location_count = 1` still lets in remote and negotiable jobs. Join `_locations` and require `state IS NOT NULL`.

Outcomes by agency (Gate 11):

```sql
SELECT agency, count(*) AS announcements,
  avg(canceled::INT) AS canceled,
  avg((status IS NOT DISTINCT FROM 'Candidate selected')::INT) AS selected,
  avg((NOT canceled AND status IS DISTINCT FROM 'Candidate selected')::INT) AS no_outcome
FROM df_XXXXXXXXXX_announcements
GROUP BY agency ORDER BY announcements DESC
```

Jobs posted twice, an estimate by title, office, grade, and opening day (Gate 9). It misses pairs that opened on different days, and some series and years have many of those:

```sql
SELECT open_year, sum(n) AS announcements, sum(least(to_public, to_others)) AS posted_twice
FROM (
  SELECT open_year, count(*) AS n,
    count(*) FILTER (WHERE open_to_public) AS to_public,
    count(*) FILTER (WHERE NOT open_to_public) AS to_others
  FROM df_XXXXXXXXXX_announcements
  GROUP BY open_year, title, agency, organization, grade_max, opens
)
GROUP BY open_year ORDER BY open_year
```
