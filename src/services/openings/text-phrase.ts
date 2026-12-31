/**
 * @fileoverview Visible agency text by section and ordered whole-word phrase matches.
 * @module services/openings/text-phrase
 */

import { type TextSection, visibleField } from '../announcements/announcement-text.js';
import { toWords } from '../announcements/word-match.js';
import type { RawAnnouncementText } from '../usajobs/raw-schemas.js';

type Section = TextSection | 'agency_clarification';

/** Separate fields within a section never form a phrase across their boundary. */
const FIELDS = {
  summary: ['summary'],
  duties: ['duties', 'majorDutiesList'],
  requirements: ['requirementsConditionsOfEmployment', 'requirements'],
  qualifications: ['requirementsQualifications'],
  education: ['requirementsEducation'],
  documents: ['requiredStandardDocuments', 'requiredDocuments'],
  how_to_apply: ['howToApply', 'howToApplyNextSteps'],
  evaluation: ['evaluations'],
  other: ['otherInformation', 'benefits', 'positionScheduleOverride', 'appointmentTypeOverride'],
  agency_clarification: ['hiringPathExplanation', 'exclusiveClarificationText'],
} as const satisfies Record<Section, readonly (keyof RawAnnouncementText)[]>;

export type VisibleText = ReadonlyMap<Section, readonly string[]>;

/** Keep only the visible text of populated fields. Addresses alone aren't narrative. */
export function visibleText(raw: RawAnnouncementText): VisibleText {
  const text = new Map<Section, string[]>();
  for (const section of Object.keys(FIELDS) as Section[]) {
    const values = FIELDS[section].map((key) => visibleField(raw[key])).filter(Boolean);
    if (values.length) text.set(section, values);
  }
  return text;
}

export interface TextMatch {
  excerpt: string;
  section: Section;
}

const CONTEXT_CHARS = 100;
const WORD =
  /(?<![\p{L}\p{N}])\p{L}(?:\.\p{L})+(?![\p{L}\p{N}])|[\p{L}\p{N}][\p{L}\p{M}\p{N}'’‘ʻ]*|&/gu;

/** Regular plurals in both directions, with no prefix matching or verb stemming. */
function forms(word: string): Set<string> {
  const set = new Set([word]);
  if (word.length < 3 || !/^[a-z]+$/.test(word)) return set;
  if (/[^aeiou]y$/.test(word)) set.add(`${word.slice(0, -1)}ies`);
  else if (/(?:s|x|z|ch|sh)$/.test(word)) set.add(`${word}es`);
  else set.add(`${word}s`);
  if (word.endsWith('s') && !word.endsWith('ss')) set.add(word.slice(0, -1));
  if (/(?:s|x|z|ch|sh)es$/.test(word)) set.add(word.slice(0, -2));
  if (word.endsWith('ies')) set.add(`${word.slice(0, -3)}y`);
  return set;
}

/** Keep the occurrence whole, even when widely spaced. Bound just the surrounding context. */
function excerpt(text: string, start: number, end: number): string {
  const left = Math.max(0, start - CONTEXT_CHARS);
  const right = Math.min(text.length, end + CONTEXT_CHARS);
  const before = left > 0 ? text.indexOf(' ', left) + 1 : 0;
  const after = right < text.length ? text.lastIndexOf(' ', right) : text.length;
  const from = before > 0 && before <= start ? before : left;
  const to = after >= end ? after : right;
  return (
    (from > 0 ? '…' : '') + text.slice(from, to).toWellFormed() + (to < text.length ? '…' : '')
  );
}

/** Compile once per query. Keep the original positions through spelling changes. */
export function phraseMatcher(phrase: string): (text: VisibleText) => TextMatch[] {
  const query = toWords(phrase).map(forms);
  function find(text: string): string | undefined {
    const window: { word: string; start: number }[] = [];
    for (const match of text.matchAll(WORD)) {
      const token = match[0];
      const words = /^[a-zA-Z0-9]+$/.test(token) ? [token.toLowerCase()] : toWords(token);
      for (const word of words) {
        window.push({ word, start: match.index });
        if (window.length < query.length) continue;
        const first = window.shift();
        if (
          first &&
          query[0]?.has(first.word) &&
          window.every(({ word: next }, i) => query[i + 1]?.has(next))
        ) {
          return excerpt(text, first.start, match.index + token.length);
        }
      }
    }
    return undefined;
  }
  return (sections) => {
    const matches: TextMatch[] = [];
    for (const [section, fields] of sections) {
      for (const field of fields) {
        const found = find(field);
        if (found !== undefined) {
          matches.push({ section, excerpt: found });
          break;
        }
      }
    }
    return matches;
  };
}
