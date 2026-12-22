/**
 * @fileoverview The filter inputs that search and history share, so that a filter reads and works
 * the same in both.
 * @module mcp-server/tools/shared/filter-fields
 */

import { z } from '@cyanheads/mcp-ts-core';
import { blankAsUnset, listOrUnset, wordsOrUnset } from './input-edges.js';

/** Longer than any agency or series name with its code in front. */
export const MAX_NAME_LENGTH = 200;

const name = z.string().max(MAX_NAME_LENGTH);

/** By parameter name. A tool can give one a description of its own with `.describe()`. */
export const filterFields = {
  keywords: wordsOrUnset(name).describe(
    'Words that must all be in the job title, the series name, or the name or acronym of the agency, department, or office. The start of a word is enough from three letters on. The announcement text is not searched.',
  ),
  series: listOrUnset(name).describe(
    'Occupational series, as four-digit codes or exact names: 2210, or Nurse. A job in any of them matches.',
  ),
  agencies: listOrUnset(name).describe(
    'Hiring agencies or departments, as codes, acronyms, or names: VA, NASA, or Forest Service. A job in any of them matches, and a department covers all of its agencies.',
  ),
  states: listOrUnset(name).describe(
    'US states, territories, or DC, as names or postal codes. A job in any of them matches.',
  ),
  pay_plan: blankAsUnset(name).describe(
    'Two-letter pay plan, such as GS or WG. Without a plan here or in front of a grade, grades are taken to be GS.',
  ),
  grade_min: blankAsUnset(name).describe(
    'Lowest grade wanted, such as 12, or WG-10 to name its pay plan as well. A job matches if any grade it offers is in range.',
  ),
  grade_max: blankAsUnset(name).describe('Highest grade wanted, written the same way.'),
};
