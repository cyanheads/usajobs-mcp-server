/**
 * @fileoverview The long text of an announcement, sorted into the sections a caller can ask for.
 * USAJOBS keeps it in some twenty fields, part HTML and part plain text, and an agency fills
 * those it likes.
 * @module services/announcements/announcement-text
 */

import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import type { RawAnnouncementText } from '../usajobs/raw-schemas.js';
import { htmlToMarkdown, toLinkTarget } from './html-to-markdown.js';
import { repairMisread } from './misread-text.js';

/** The sections, in the order an announcement shows them. */
export const TEXT_SECTIONS = [
  'summary',
  'duties',
  'requirements',
  'qualifications',
  'education',
  'documents',
  'how_to_apply',
  'evaluation',
  'other',
] as const;

export type TextSection = (typeof TEXT_SECTIONS)[number];

type RawField = string | null | undefined;

/** What USAJOBS puts between the items of a list. */
const LIST_SEPARATOR = /(?:^|\s)\|(?=\s|$)/;

/** Blanks and control characters at either end of a field. */
const PADDING = /^[\s\p{Cc}]+|[\s\p{Cc}]+$/gu;

const LINE_BREAK = /\r\n?|[\v\f\u{85}\p{Zl}\p{Zp}]/gu;

const SECTIONS: Record<TextSection, (raw: RawAnnouncementText) => string | undefined> = {
  summary: (raw) => fromHtml(raw.summary),
  duties: (raw) => fromHtml(raw.duties) ?? fromList(raw.majorDutiesList),
  requirements: (raw) =>
    joined(fromList(raw.requirementsConditionsOfEmployment), fromHtml(raw.requirements)),
  qualifications: (raw) => fromHtml(raw.requirementsQualifications),
  education: (raw) => fromHtml(raw.requirementsEducation),
  documents: (raw) =>
    joined(fromList(raw.requiredStandardDocuments), fromHtml(raw.requiredDocuments)),
  how_to_apply: (raw) => joined(fromHtml(raw.howToApply), fromHtml(raw.howToApplyNextSteps)),
  evaluation: (raw) => fromHtml(raw.evaluations),
  other: (raw) =>
    joined(
      labeled('Additional information', fromHtml(raw.otherInformation)),
      labeled('Benefits', fromHtml(raw.benefits)),
      labeled('Benefits page', fromAddress(raw.benefitsURL)),
      labeled('Work schedule', fromLine(raw.positionScheduleOverride)),
      labeled('Appointment type', fromLine(raw.appointmentTypeOverride)),
    ),
};

/** One section as Markdown whose lines end in `\n` and nothing else, or `undefined` if the agency left it blank. */
export function readSection(raw: RawAnnouncementText, section: TextSection): string | undefined {
  return SECTIONS[section](raw);
}

/**
 * What the agency adds about who may apply, as plain text whose lines end in `\n` and nothing
 * else. It can narrow the groups an announcement names.
 */
export function readClarification(raw: RawAnnouncementText): string | undefined {
  return joined(
    fromPlainText(raw.hiringPathExplanation),
    fromPlainText(raw.exclusiveClarificationText),
  );
}

/** The text of a field, or `undefined` when there is nothing to see in it. */
function published(field: RawField): string | undefined {
  // Repaired first, because half of a misread character can look like a blank.
  return (field && repairMisread(field).replace(PADDING, '')) || undefined;
}

function fromHtml(field: RawField): string | undefined {
  const html = published(field);
  return (html && htmlToMarkdown(html)) || undefined;
}

function fromPlainText(field: RawField): string | undefined {
  return published(field)
    ?.replace(LINE_BREAK, '\n')
    .replace(/[^\P{Cc}\n]/gu, ' ')
    .trim();
}

/** Plain text as one line of Markdown. */
function fromLine(field: RawField): string | undefined {
  const text = fromPlainText(field)?.replace(/\s+/g, ' ');
  return text && escapeMarkdownInline(text);
}

function fromList(field: RawField): string | undefined {
  const items = published(field)
    ?.split(LIST_SEPARATOR)
    .map(fromLine)
    .filter((item) => item !== undefined);
  return items?.map((item) => `- ${item}`).join('\n') || undefined;
}

function fromAddress(field: RawField): string | undefined {
  const address = published(field);
  const target = address && toLinkTarget(address);
  return target ? `<${target}>` : fromLine(field);
}

function labeled(label: string, text: string | undefined): string | undefined {
  return text && `**${label}**\n\n${text}`;
}

function joined(...parts: readonly (string | undefined)[]): string | undefined {
  return parts.filter((part) => part !== undefined).join('\n\n') || undefined;
}
