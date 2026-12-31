/**
 * @fileoverview Tests for keyword matching: how text is cut into words, and when the words of a
 * query are all found.
 * @module tests/services/announcements/word-match.test
 */

import { describe, expect, it } from 'vitest';
import {
  matchesEveryWord,
  spaceWords,
  toWords,
  wordTest,
} from '@/services/announcements/word-match.js';

describe('toWords', () => {
  it.each([
    ['lowercases', 'Tide CLERK', ['tide', 'clerk']],
    ['drops an apostrophe', "Attorney's", ['attorneys']],
    ['drops a curly one', 'Attorney’s ‘aide’', ['attorneys', 'aide']],
    ['drops an okina', 'Hawaiʻi', ['hawaii']],
    ['drops accents', 'Résumé Mayagüez Cañon', ['resume', 'mayaguez', 'canon']],
    ['drops accents written as signs of their own', 'Re\u0301sume\u0301', ['resume']],
    ['lowercases a capital that has an accent', 'İzmir', ['izmir']],
    ['reads wide letters and small digits as plain ones', 'ＩＴ m²', ['it', 'm2']],
    ['joins initials', 'U.S. Army, D.C.', ['us', 'army', 'dc']],
    ['joins initials without the last dot', 'the U.S-based A.I', ['the', 'us', 'based', 'ai']],
    ['joins three', '(U.S.A.)', ['usa']],
    ['joins no initial to a longer word', 'Ph.D. No.B', ['ph', 'd', 'no', 'b']],
    ['joins no numbers', 'v1.2 B.1', ['v1', '2', 'b', '1']],
    ['reads & as and', 'R&D, Land & Base', ['r', 'and', 'd', 'land', 'and', 'base']],
    ['splits at every other sign', 'GS-12/13_x (a|b)', ['gs', '12', '13', 'x', 'a', 'b']],
    ['keeps repeats and order', 'tide or tide', ['tide', 'or', 'tide']],
    ['reads other alphabets', 'Příbram Αθήνα', ['pribram', 'αθηνα']],
    ['finds nothing in signs', '*** - ’', []],
    ['finds nothing in nothing', '', []],
  ])('%s', (_, text, words) => {
    expect(toWords(text)).toEqual(words);
  });
});

/** One rule in two forms: for a text in words, and for one in a single piece. They have to agree. */
function matches(query: readonly string[], text: readonly string[]): boolean {
  const inWords = matchesEveryWord(query, text);
  const spaced = spaceWords(text.join(' '));
  expect(
    query.every((word) => wordTest(word)(spaced)),
    'in one piece',
  ).toBe(inWords);
  return inWords;
}

describe('whole compounds and alternate spellings', () => {
  it.each([
    ['fire fighters', 'Firefighter', true],
    ['firefighter', 'Fire Fighter', true],
    ['lifeguard', 'Life Guard', true],
    ['fork lift', 'Forklift', true],
    ['attorney advisers', 'Attorney Advisor', true],
    ['attorney advisor', 'Attorney Adviser', true],
    ['air base guard', 'Airbase Baseguard', true],
    ['air base guard', 'Airbase', false],
    ['air base guard', 'Air Baseguard', true],
    ['air base guard', 'Air Base Airbase Guard', true],
    ['man age', 'Management', false],
    ['air base', 'Airbases', false],
    ['healthcare', 'Health & Psychology Careers', false],
    ['it specialist', 'ITSpecialist', false],
  ])('%s in %s', (query, text, expected) => {
    expect(matchesEveryWord(toWords(query), toWords(text))).toBe(expected);
  });
});

describe('matching words', () => {
  const text = ['cybersecurity', 'it', 'specialist', 'us'];

  it.each([
    ['a whole word', ['specialist'], true],
    ['the start of a word, from three letters on', ['cyb'], true],
    ['the start of a word, in two letters', ['cy'], false],
    ['a whole word of two letters', ['it'], true],
    ['one letter', ['i'], false],
    ['the end of a word', ['security'], false],
    ['the plural of a word', ['specialists'], true],
    ['more than a word', ['specialistic'], false],
    ['all of several, in any order', ['spec', 'us', 'cyber'], true],
    ['all but one of several', ['cyber', 'nurse'], false],
    ['the same word twice', ['it', 'it'], true],
    ['no words', [], true],
  ])('%s: %o is %j', (_, query, isMatch) => {
    expect(matches(query, text)).toBe(isMatch);
  });

  it.each([
    ['nurses', 'Nurse (ICU)', true],
    ['park rangers', 'Supervisory Park Ranger', true],
    ['secretaries', 'Secretary (OA)', true],
    ['coaches', 'Athletic Coach', true],
    // A plural in the text is found as it always was.
    ['ranger', 'Rangers wanted', true],
    // Only the whole singular: "sale" is the start of these words.
    ['sales', 'Salem Vocational Center', false],
    // Words that end in s without being a plural.
    ['news', 'New York Harbor', false],
    ['businesses', 'Small Business Adviser', true],
    ['business', 'Busines Adviser', false],
  ])('looks for %s in "%s": %j', (query, text, isMatch) => {
    expect(matches(toWords(query), toWords(text))).toBe(isMatch);
  });

  it('tells it from items', () => {
    expect(matches(toWords('IT'), toWords('Handler of small items'))).toBe(false);
    expect(matches(toWords('IT'), toWords('Specialist (IT)'))).toBe(true);
  });

  it('finds no word in an empty text, however it was split', () => {
    for (const empty of [[], ''.split(' ')]) {
      expect(matches(['it'], empty)).toBe(false);
      expect(matches(['clerk'], empty)).toBe(false);
      expect(matches([], empty)).toBe(true);
    }
  });
});
