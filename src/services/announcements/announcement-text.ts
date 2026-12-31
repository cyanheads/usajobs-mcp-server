/**
 * @fileoverview The long text of an announcement, sorted into the sections a caller can ask for.
 * USAJOBS keeps it in some twenty fields, part HTML and part plain text, and an agency fills
 * those it likes.
 * @module services/announcements/announcement-text
 */

import { escapeMarkdownInline } from '@cyanheads/mcp-ts-core/utils';
import { decodeHTMLStrict } from 'entities';
import type { RawAnnouncementText } from '../usajobs/raw-schemas.js';
import { blankUnseen, isBlank, joinBlanks, trimBlanks } from './blank-text.js';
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

type PlainToken =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'break'; readonly lines: 1 | 2; readonly stackable?: boolean }
  | { readonly kind: 'link'; readonly label: string; readonly target: string };

interface ParsedTag {
  readonly closing: boolean;
  readonly end: number;
  readonly href?: string | undefined;
  readonly name: string;
  readonly selfClosing: boolean;
}

/** What USAJOBS puts between the items of a list. */
const LIST_SEPARATOR = /(?:^|\s)\|(?=\s|$)/;

const LINE_BREAK = /\r\n?|[\v\f\u{85}\p{Zl}\p{Zp}]/gu;

/** Block HTML elements that separate paragraphs when agencies paste markup into plain-text fields. */
const PARAGRAPH_TAGS: ReadonlySet<string> = new Set(
  `address article aside blockquote body caption center dd details div dl dt fieldset figcaption
  figure footer form h1 h2 h3 h4 h5 h6 header hr legend main menu nav ol p pre section summary
  table tbody tfoot thead ul`.split(/\s+/),
);

/** Block HTML elements that separate lines without adding a blank line between every item. */
const LINE_BLOCK_TAGS: ReadonlySet<string> = new Set(['li', 'td', 'th', 'tr']);

/** Elements whose inner content a browser never displays. */
const HIDDEN_TAGS: ReadonlySet<string> = new Set([
  'head',
  'iframe',
  'script',
  'style',
  'template',
  'title',
]);

/** Inline and void HTML tags stripped to their text when they appear in plain-text fields. */
const INLINE_TAGS: ReadonlySet<string> = new Set(
  `a abbr b bdi bdo big br cite code data del dfn em font i img input ins kbd label mark q rp rt
  ruby s samp small span strike strong sub sup time tt u var wbr`.split(/\s+/),
);

const RECOGNIZED_TAGS: ReadonlySet<string> = new Set([
  ...PARAGRAPH_TAGS,
  ...LINE_BLOCK_TAGS,
  ...HIDDEN_TAGS,
  ...INLINE_TAGS,
]);

/** Longest name in {@link RECOGNIZED_TAGS} (`blockquote`, `figcaption`). */
const MAX_TAG_NAME_LENGTH = 10;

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

/**
 * Strips recognized HTML tags and decodes strict HTML entities in plain-text upstream fields,
 * preserving non-HTML angle brackets (`<name@agency.gov>`, `<https://...>`, `<GS-12>`, `< 5`)
 * and bare `&`. Valid `<a>` targets stay beside their label as `label (url)`.
 */
export function cleanPlainHtml(text: string): string {
  return renderPlainTokens(scanPlainHtml(text));
}

/** Text visible to a reader, without link targets, Markdown punctuation or added headings. */
export function visibleField(field: RawField): string {
  const text = published(field);
  if (!text) return '';
  return joinBlanks(
    scanPlainHtml(text)
      .map((token) =>
        token.kind === 'text' ? token.text : token.kind === 'link' ? token.label : ' ',
      )
      .join(''),
  ).trim();
}

/** The text of a field, or `undefined` when there is nothing to see in it. */
function published(field: RawField): string | undefined {
  // Repaired first, because half of a misread character can look like a blank.
  return (field && trimBlanks(repairMisread(field))) || undefined;
}

function fromHtml(field: RawField): string | undefined {
  const html = published(field);
  return (html && htmlToMarkdown(html)) || undefined;
}

function fromPlainText(field: RawField): string | undefined {
  const text = published(field);
  if (!text) return undefined;
  return trimBlanks(blankUnseen(cleanPlainHtml(text))) || undefined;
}

/** Plain text as one line of Markdown, converting valid `<a>` tags to Markdown links. */
function fromLine(field: RawField): string | undefined {
  const text = published(field);
  if (!text) return undefined;
  return renderMarkdownLine(scanPlainHtml(text));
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
  const decoded = address && decodeEntities(address);
  const target = decoded && toLinkTarget(decoded);
  return target ? `<${target}>` : fromLine(field);
}

function labeled(label: string, text: string | undefined): string | undefined {
  return text && `**${label}**\n\n${text}`;
}

function joined(...parts: readonly (string | undefined)[]): string | undefined {
  return parts.filter((part) => part !== undefined).join('\n\n') || undefined;
}

function decodeEntities(raw: string): string {
  return raw.includes('&') ? decodeHTMLStrict(raw) : raw;
}

/** Decodes strict entities and normalizes NBSP and line breaks before caller-specific unseen cleanup. */
function decodeSegment(raw: string): string {
  return decodeEntities(raw).replaceAll('\u00a0', ' ').replace(LINE_BREAK, '\n');
}

/**
 * Single-pass linear-time scanner over recognized HTML tags and comments in plain-text fields.
 * Never backtracks past an unclosed quote, tag, or hidden block.
 */
function scanPlainHtml(input: string): PlainToken[] {
  if (!input.includes('<')) return [{ kind: 'text', text: decodeSegment(input) }];

  const tokens: PlainToken[] = [];
  const lastGt = input.lastIndexOf('>');
  const watermarks = { noDoubleQuoteFrom: input.length, noSingleQuoteFrom: input.length };
  let activeLink: { target: string; parts: string[]; depth: number } | undefined;
  let textStart = 0;
  let index = 0;

  const flushText = (end: number): void => {
    if (end <= textStart) return;
    const decoded = decodeSegment(input.slice(textStart, end));
    if (activeLink) activeLink.parts.push(decoded);
    else tokens.push({ kind: 'text', text: decoded });
  };

  const flushLink = (): void => {
    if (!activeLink) return;
    const rawLabel = activeLink.parts.join('');
    const trimmed = trimBlanks(rawLabel);
    if (trimmed === '') {
      if (rawLabel !== '') tokens.push({ kind: 'text', text: rawLabel });
    } else {
      const start = rawLabel.indexOf(trimmed);
      const lead = rawLabel.slice(0, start);
      const tail = rawLabel.slice(start + trimmed.length);
      if (lead !== '') tokens.push({ kind: 'text', text: lead });
      tokens.push({ kind: 'link', label: trimmed, target: activeLink.target });
      if (tail !== '') tokens.push({ kind: 'text', text: tail });
    }
    activeLink = undefined;
  };

  while (index < input.length) {
    const lt = input.indexOf('<', index);
    if (lt === -1 || lt >= lastGt) break;

    if (input.startsWith('<!--', lt)) {
      flushText(lt);
      const close = input.indexOf('-->', lt + 4);
      index = close === -1 ? input.length : close + 3;
      textStart = index;
      continue;
    }

    const tag = parseTagAt(input, lt, lastGt, watermarks);
    if (!tag) {
      index = lt + 1;
      continue;
    }

    flushText(lt);
    index = tag.end;
    textStart = index;

    if (!tag.closing && HIDDEN_TAGS.has(tag.name)) {
      if (!tag.selfClosing) {
        const closeEnd = findClosingTag(input, index, tag.name);
        index = closeEnd === -1 ? input.length : closeEnd;
        textStart = index;
      }
      continue;
    }

    if (tag.name === 'a') {
      if (tag.selfClosing) continue;
      if (tag.closing) {
        if (activeLink) {
          activeLink.depth--;
          if (activeLink.depth === 0) flushLink();
        }
      } else if (activeLink) {
        activeLink.depth++;
      } else if (tag.href !== undefined) {
        const target = toLinkTarget(decodeEntities(tag.href).trim());
        if (target !== undefined) activeLink = { target, parts: [], depth: 1 };
      }
      continue;
    }

    if (tag.name === 'br') {
      if (activeLink) activeLink.parts.push('\n');
      else tokens.push({ kind: 'break', lines: 1, stackable: true });
      continue;
    }

    if (LINE_BLOCK_TAGS.has(tag.name)) {
      if (activeLink) activeLink.parts.push('\n');
      else tokens.push({ kind: 'break', lines: 1 });
      continue;
    }

    if (PARAGRAPH_TAGS.has(tag.name)) {
      if (activeLink) activeLink.parts.push('\n');
      else tokens.push({ kind: 'break', lines: 2 });
    }
  }

  flushText(input.length);
  flushLink();
  return tokens;
}

function parseTagAt(
  input: string,
  lt: number,
  lastGt: number,
  watermarks: { noDoubleQuoteFrom: number; noSingleQuoteFrom: number },
): ParsedTag | undefined {
  let pos = lt + 1;
  const closing = input.charCodeAt(pos) === 47; // '/'
  if (closing) pos++;

  const nameStart = pos;
  const nameLimit = Math.min(input.length, nameStart + MAX_TAG_NAME_LENGTH + 1);
  while (pos < nameLimit && isTagNameChar(input.charCodeAt(pos))) pos++;
  if (pos === nameStart || pos - nameStart > MAX_TAG_NAME_LENGTH) return undefined;

  const afterName = input.charCodeAt(pos);
  if (afterName !== 62 && afterName !== 47 && !isAsciiSpace(afterName)) return undefined;

  const name = input.slice(nameStart, pos).toLowerCase();
  if (!RECOGNIZED_TAGS.has(name)) return undefined;

  if (closing) {
    while (pos <= lastGt && isAsciiSpace(input.charCodeAt(pos))) pos++;
    if (input.charCodeAt(pos) !== 62) return undefined;
    return { closing: true, end: pos + 1, name, selfClosing: false };
  }

  let href: string | undefined;
  while (pos <= lastGt) {
    while (pos <= lastGt && isAsciiSpace(input.charCodeAt(pos))) pos++;
    const code = input.charCodeAt(pos);
    if (code === 62) return { closing: false, end: pos + 1, href, name, selfClosing: false };
    if (code === 47) {
      if (input.charCodeAt(pos + 1) === 62) {
        return { closing: false, end: pos + 2, href, name, selfClosing: true };
      }
      return undefined;
    }
    // Reject unquoted '<' so repeated unclosed openers fail in constant time.
    if (code === 60) return undefined;

    const attrStart = pos;
    while (pos <= lastGt && !isAttrNameEnd(input.charCodeAt(pos))) pos++;
    if (pos === attrStart) return undefined;
    const attrName = name === 'a' ? input.slice(attrStart, pos).toLowerCase() : '';

    while (pos <= lastGt && isAsciiSpace(input.charCodeAt(pos))) pos++;
    if (input.charCodeAt(pos) !== 61) continue; // '='
    pos++;
    while (pos <= lastGt && isAsciiSpace(input.charCodeAt(pos))) pos++;

    const quoteCode = input.charCodeAt(pos);
    let value: string;
    if (quoteCode === 34 || quoteCode === 39) {
      const quote = quoteCode === 34 ? '"' : "'";
      const watermark =
        quoteCode === 34 ? watermarks.noDoubleQuoteFrom : watermarks.noSingleQuoteFrom;
      if (pos >= watermark) return undefined;
      const close = input.indexOf(quote, pos + 1);
      if (close === -1) {
        if (quoteCode === 34) watermarks.noDoubleQuoteFrom = pos + 1;
        else watermarks.noSingleQuoteFrom = pos + 1;
        return undefined;
      }
      value = input.slice(pos + 1, close);
      pos = close + 1;
    } else {
      const valueStart = pos;
      while (pos <= lastGt && !isUnquotedValueEnd(input.charCodeAt(pos))) pos++;
      if (input.charCodeAt(pos) === 60) return undefined;
      value = input.slice(valueStart, pos);
    }

    if (attrName === 'href' && href === undefined) href = value;
  }

  return undefined;
}

function findClosingTag(input: string, from: number, tagName: string): number {
  let pos = from;
  const len = tagName.length;
  while (pos < input.length) {
    const idx = input.indexOf('</', pos);
    if (idx === -1) return -1;
    const nameStart = idx + 2;
    const nameEnd = nameStart + len;
    if (nameEnd < input.length && input.slice(nameStart, nameEnd).toLowerCase() === tagName) {
      let end = nameEnd;
      while (end < input.length && isAsciiSpace(input.charCodeAt(end))) end++;
      if (input.charCodeAt(end) === 62) return end + 1;
    }
    pos = idx + 2;
  }
  return -1;
}

function renderPlainTokens(tokens: readonly PlainToken[]): string {
  const chunks: string[] = [];
  let hasOutput = false;
  let trailingNewlines = 0;
  let pendingBreak: 0 | 1 | 2 = 0;

  for (const token of tokens) {
    if (token.kind === 'break') {
      if (!hasOutput) continue;
      pendingBreak =
        token.lines === 2 || (token.stackable && pendingBreak > 0) ? 2 : pendingBreak === 2 ? 2 : 1;
      continue;
    }

    const rendered =
      token.kind === 'text'
        ? token.text
        : isSameAddress(token.label, token.target)
          ? token.label
          : `${token.label} (${token.target})`;
    if (rendered === '') continue;

    if (pendingBreak > 0) {
      if (isBlank(rendered)) {
        if (rendered.includes('\n')) pendingBreak = 2;
        continue;
      }
      let leadNewlines = 0;
      while (leadNewlines < rendered.length && rendered.charCodeAt(leadNewlines) === 10) {
        leadNewlines++;
      }
      const desired = Math.min(2, Math.max(pendingBreak, trailingNewlines + leadNewlines));
      const needed = desired - trailingNewlines;
      if (needed > 0) chunks.push('\n'.repeat(needed));
      const rest = rendered.slice(leadNewlines);
      chunks.push(rest);
      hasOutput = true;
      trailingNewlines = countTrailingNewlines(rest, needed > 0 ? desired : trailingNewlines);
      pendingBreak = 0;
    } else {
      chunks.push(rendered);
      hasOutput = true;
      trailingNewlines = countTrailingNewlines(rendered, trailingNewlines);
    }
  }

  return chunks.join('');
}

function renderMarkdownLine(tokens: readonly PlainToken[]): string | undefined {
  type Piece =
    | { readonly kind: 'text'; text: string }
    | { readonly kind: 'link'; readonly label: string; readonly target: string };

  const pieces: Piece[] = [];
  const pushText = (chunk: string): void => {
    const collapsed = joinBlanks(chunk);
    if (collapsed === '') return;
    const last = pieces.at(-1);
    if (last?.kind === 'text') {
      last.text =
        last.text.endsWith(' ') && collapsed.startsWith(' ')
          ? last.text + collapsed.slice(1)
          : last.text + collapsed;
    } else {
      pieces.push({ kind: 'text', text: collapsed });
    }
  };

  for (const token of tokens) {
    if (token.kind === 'break') {
      pushText(' ');
    } else if (token.kind === 'text') {
      pushText(token.text);
    } else {
      const label = joinBlanks(token.label).trim();
      if (label !== '') pieces.push({ kind: 'link', label, target: token.target });
    }
  }

  const first = pieces[0];
  if (first?.kind === 'text') {
    first.text = first.text.trimStart();
    if (first.text === '') pieces.shift();
  }
  const last = pieces.at(-1);
  if (last?.kind === 'text') {
    last.text = last.text.trimEnd();
    if (last.text === '') pieces.pop();
  }
  if (pieces.length === 0) return undefined;

  const chunks: string[] = [];
  for (const [index, piece] of pieces.entries()) {
    if (piece.kind === 'link') {
      if (toLinkTarget(piece.label) === piece.target) {
        chunks.push(`<${piece.target}>`);
      } else {
        chunks.push(`[${escapeInlineSegment(piece.label, false)}](${piece.target})`);
      }
      continue;
    }

    const hasLead = piece.text.startsWith(' ');
    const hasTrail = piece.text.endsWith(' ');
    const core = piece.text.trim();
    if (core === '') {
      chunks.push(' ');
      continue;
    }
    const isAtLineStart = index === 0 && !hasLead;
    chunks.push(
      `${hasLead ? ' ' : ''}${escapeInlineSegment(core, isAtLineStart)}${hasTrail ? ' ' : ''}`,
    );
  }

  return chunks.join('') || undefined;
}

/**
 * Escapes inline Markdown syntax. Segments past the start of a line are prefixed with `.` before
 * escaping so mid-line `- ` or `# ` is not over-escaped as block syntax while `_` and inline syntax
 * still escape.
 */
function escapeInlineSegment(core: string, isAtLineStart: boolean): string {
  return isAtLineStart ? escapeMarkdownInline(core) : escapeMarkdownInline(`.${core}`).slice(1);
}

function isSameAddress(label: string, target: string): boolean {
  return toLinkTarget(label) === target || target.toLowerCase() === `mailto:${label.toLowerCase()}`;
}

function countTrailingNewlines(text: string, previous: number): number {
  let count = 0;
  for (let i = text.length - 1; i >= 0 && text.charCodeAt(i) === 10; i--) count++;
  return count === text.length ? previous + count : count;
}

function isAsciiSpace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isTagNameChar(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || (code >= 48 && code <= 57);
}

function isAttrNameEnd(code: number): boolean {
  return isAsciiSpace(code) || code === 61 || code === 62 || code === 47 || code === 60;
}

function isUnquotedValueEnd(code: number): boolean {
  return isAsciiSpace(code) || code === 62 || code === 60;
}
