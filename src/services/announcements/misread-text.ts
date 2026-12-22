/**
 * @fileoverview Repairs text that USAJOBS publishes with its encoding misread. About a third of
 * announcement texts have some, and now and then a title.
 * @module services/announcements/misread-text
 */

/** What a letter, a quotation mark, or a dash looks like once its UTF-8 bytes were read as Latin-1. */
const MISREAD_UTF8 = /[\u{C2}\u{C3}][\u{80}-\u{BF}]|\u{E2}[\u{80}-\u{9F}][\u{80}-\u{BF}]/gu;

const UTF8 = new TextDecoder();

/** Puts back the characters that were published as the two or three bytes of their UTF-8 form. */
export function repairMisread(text: string): string {
  return text.replace(MISREAD_UTF8, (bytes) =>
    UTF8.decode(Uint8Array.from(bytes, (byte) => byte.charCodeAt(0))),
  );
}
