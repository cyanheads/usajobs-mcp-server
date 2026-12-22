/**
 * @fileoverview What shows nothing in text from USAJOBS, and what becomes of it: blanks, control
 * characters, and the characters that embed, override, or isolate the direction of text
 * (U+202A to U+202E, U+2066 to U+2069). None of them is passed on as it is, so that text reads in
 * the order it was written in.
 * @module services/announcements/blank-text
 */

const BLANK = /[\s\p{Cc}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;
const BLANKS = /[\s\p{Cc}\u{202A}-\u{202E}\u{2066}-\u{2069}]+/gu;
const VISIBLE = /[^\s\p{Cc}\u{202A}-\u{202E}\u{2066}-\u{2069}]/u;

/** All of them but `\n` and the ordinary blanks. */
const UNSEEN = /[^\P{Cc}\n]|[\u{202A}-\u{202E}\u{2066}-\u{2069}]/gu;

/** The same with everything that some reader takes for a line break. */
const UNSEEN_AND_BREAKS = /[\p{Cc}\p{Zl}\p{Zp}\u{202A}-\u{202E}\u{2066}-\u{2069}]+/gu;

export function isBlank(text: string): boolean {
  return !VISIBLE.test(text);
}

/** The text without blanks at its ends. Looks at each of those once, and at nothing between. */
export function trimBlanks(text: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && BLANK.test(text.charAt(start))) start++;
  while (start < end && BLANK.test(text.charAt(end - 1))) end--;
  return text.slice(start, end);
}

/** The text with one space for each run of blanks. */
export function joinBlanks(text: string): string {
  return text.replace(BLANKS, ' ');
}

/** The text on one line, with its ordinary blanks as they are. */
export function toOneLine(text: string): string {
  return text.replace(UNSEEN_AND_BREAKS, ' ').trim();
}

/** The text with a space for each control and direction character. Lines have to end in `\n` alone. */
export function blankUnseen(text: string): string {
  return text.replace(UNSEEN, ' ');
}
