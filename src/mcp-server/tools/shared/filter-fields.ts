/**
 * @fileoverview The filter inputs that search and history share, so that a filter reads and works
 * the same in both.
 * @module mcp-server/tools/shared/filter-fields
 */

import { z } from '@cyanheads/mcp-ts-core';
import { isGrade } from '../../../services/announcements/grades.js';
import { blankAsUnset, listOrUnset, wordsOrListOrUnset, wordsOrUnset } from './input-edges.js';

/** Longer than any agency or series name with its code in front. */
export const MAX_NAME_LENGTH = 200;

const name = z.string().max(MAX_NAME_LENGTH);

/**
 * Refuses what is not one grade, which would compare with no announcement and so match none. A
 * refinement and not a pattern, to keep the advertised schema plain.
 */
const grade = name.refine(
  isGrade,
  'Give one grade: one or two digits or letters, alone or behind a pay plan, such as 12, GS-12, or AA. For a range, put the lowest in grade_min and the highest in grade_max.',
);

/** By parameter name. A tool can give one a description of its own with `.describe()`. */
export const filterFields = {
  keywords: wordsOrUnset(name).describe(
    'All words must match the title, series name, agency, department, office or agency acronym. Prefixes from three letters, plurals and whole compounds like health care match. Between terms, uppercase AND is ignored if the input has lowercase letters. OR and NOT are literal. Announcement text is excluded. Use states or city for places.',
  ),
  series: listOrUnset(name).describe(
    'Occupational series, as four-digit codes or exact names: 2210, or Nurse. A job in any of them matches. GS-2210 is read as 2210, in any pay plan. A group such as 0800 covers every series that begins with 08.',
  ),
  agencies: listOrUnset(name).describe(
    'Hiring agencies or departments, as codes, acronyms, or names: VA, NASA, or Forest Service. A job in any of them matches, and a department covers all of its agencies.',
  ),
  states: listOrUnset(name).describe(
    'US states, territories, or DC, as names or postal codes. A job in any of them matches.',
  ),
  city: wordsOrListOrUnset(name).describe(
    'A city or a list of cities, each alone or with its state, country, or both. Commas are optional, as in "Portland OR USA" or "Tokyo, Japan". A job in any of them matches.',
  ),
  pay_plan: blankAsUnset(name).describe(
    'Two-letter pay plan, such as GS or WG. Without a plan here or in front of a grade, grades are taken to be GS.',
  ),
  grade_min: blankAsUnset(grade).describe(
    'Lowest grade wanted, such as 12, or WG-10 to name its pay plan as well. A job matches if any grade it offers is in range.',
  ),
  grade_max: blankAsUnset(grade).describe('Highest grade wanted, written the same way.'),
};
