/**
 * @fileoverview Tests for putting back characters whose UTF-8 bytes were read as Latin-1.
 * @module tests/services/announcements/misread-text.test
 */

import { describe, expect, it } from 'vitest';
import { repairMisread } from '@/services/announcements/misread-text.js';

describe('repairMisread', () => {
  it.each([
    ['a section sign', '\u00c2\u00a7 1', '§ 1'],
    ['an accented letter', 'r\u00c3\u00a9sum\u00c3\u00a9', 'résumé'],
    ['an accented capital', '\u00c3\u0089cole', 'École'],
    ['a letter whose second byte is a blank', 'voil\u00c3\u00a0', 'voilà'],
    ['an apostrophe', 'driver\u00e2\u0080\u0099s', 'driver’s'],
    ['quotation marks', '\u00e2\u0080\u009ctide\u00e2\u0080\u009d', '“tide”'],
    ['a dash', '9\u00e2\u0080\u009311', '9–11'],
    ['a bullet', '\u00e2\u0080\u00a2 one', '• one'],
    ['the last of the three-byte range', '\u00e2\u009f\u00bf', '\u27ff'],
    ['a blank', 'a\u00c2\u00a0b', 'a\u00a0b'],
    ['two in a row', '\u00c2\u00a7\u00c2\u00a7', '§§'],
    ['a line break of another kind', 'a\u00e2\u0080\u00a8b', 'a\u2028b'],
  ])('puts back %s', (_what, misread, text) => {
    expect(repairMisread(misread)).toBe(text);
  });

  it.each([
    ['what was read right', 'résumé, § 1, “tide” – 9’s'],
    ['a letter that begins such a pair, before another letter', 'Âge, São, âme'],
    ['one at the end', 'Ã'],
    ['two of the three bytes', '\u00e2\u0080 x'],
    ['three bytes of a character past the range', '\u00e2\u00a0\u0080'],
    ['a pair out of order', '\u00a7\u00c2'],
    ['a lone surrogate', 'a\ud800b'],
    ['nothing', ''],
  ])('leaves %s alone', (_what, text) => {
    expect(repairMisread(text)).toBe(text);
  });

  it('repairs once, so that text about a misread sign is not repaired twice', () => {
    expect(repairMisread('\u00c3\u0082\u00c2\u00a7')).toBe('\u00c2\u00a7');
  });
});
