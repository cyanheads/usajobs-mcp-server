/**
 * @fileoverview Tests for reading an ID: which number it stands for, and which links and
 * characters are refused. What a number leads to is tested through the tool, except for a
 * cancelled lookup, which the framework reports as cancelled whatever the lookup makes of it.
 * @module tests/services/announcements/announcement-lookup.test
 */

import { requestContextService } from '@cyanheads/mcp-ts-core/utils';
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import {
  findAnnouncement,
  parseAnnouncementId,
} from '@/services/announcements/announcement-lookup.js';
import { Deadline } from '@/services/usajobs/deadline.js';
import { useAnnouncementTexts } from '../../helpers/announcement-texts.js';
import { track } from '../../helpers/clock.js';
import { SECOND } from '../../helpers/openings.js';
import { useServices } from '../../helpers/services.js';
import { announcement } from '../../helpers/usajobs-records.js';

const NUMBER = '900000001';

const OTHER_SITE = 'This link does not lead to www.usajobs.gov.';
const NO_NUMBER = 'This link has no nine-digit job number in it.';
const BAD_CHARACTER =
  'USAJOBS cannot look this up. It takes one announcement number of letters, digits, spaces, and _ + - ( ) / . # &.';

describe('parseAnnouncementId', () => {
  it.each([NUMBER, ` ${NUMBER}\r\n`, `\u00a0${NUMBER}\t`])(
    'takes nine digits for a control number, then for an announcement number: %j',
    (id) => {
      expect(parseAnnouncementId(id)).toEqual({
        ok: true,
        selectors: [{ controlNumber: NUMBER }, { announcementNumber: NUMBER }],
      });
    },
  );

  it.each([
    `https://www.usajobs.gov/job/${NUMBER}`,
    `http://usajobs.gov/job/${NUMBER}/`,
    ` www.usajobs.gov/job/${NUMBER} `,
    `usajobs.gov/job/${NUMBER}#duties`,
    `USAJOBS.GOV/Job/${NUMBER}`,
    `HTTPS://WWW.USAJOBS.GOV/GETJOB/VIEWDETAILS/${NUMBER}`,
    `https://www.usajobs.gov/GetJob/ViewDetails/${NUMBER}?PostingChannelID=1,2&x=%zz`,
    `https://www.usajobs.gov:443/job/${NUMBER}.`,
    `usajobs.gov:443/job/${NUMBER}`,
    `https://www.usajobs.gov/job/${NUMBER}?q=\ud800`,
  ])('takes a link for a control number and nothing else: %s', (id) => {
    expect(parseAnnouncementId(id)).toEqual({
      ok: true,
      selectors: [{ controlNumber: NUMBER }],
    });
  });

  it.each([
    'QX-27-0001-TT',
    'QX #27-01',
    'QX.TB/2027.0/.1',
    'QX_27+(TIDE)&MOON',
    'usajobs-27',
    '90000001',
    '9000000011',
    '900000001-A',
    '26-1234567',
    '897-774-900',
    'NEA-CC-17-10006219 (DE)',
    '9X-211905-10183875  MPH',
    '９００００００１',
    'Marée 27',
    '潮-27',
  ])('takes anything else for an announcement number, as it is: %s', (id) => {
    expect(parseAnnouncementId(` ${id} `)).toEqual({
      ok: true,
      selectors: [{ announcementNumber: id }],
    });
  });

  it.each([
    ['hyphen (U+2010)', '26\u20105NFSY458049', '26-5NFSY458049'],
    ['non-breaking hyphen (U+2011)', '26\u20115NFSY458049', '26-5NFSY458049'],
    ['figure dash (U+2012)', '26\u20125NFSY458049', '26-5NFSY458049'],
    ['en dash (U+2013)', '26\u20135NFSY458049', '26-5NFSY458049'],
    ['em dash (U+2014)', '26\u20145NFSY458049', '26-5NFSY458049'],
    ['horizontal bar (U+2015)', '26\u20155NFSY458049', '26-5NFSY458049'],
    ['minus sign (U+2212)', '26\u22125NFSY458049', '26-5NFSY458049'],
    ['small em dash (U+FE58)', '26\ufe585NFSY458049', '26-5NFSY458049'],
    ['small hyphen-minus (U+FE63)', '26\ufe635NFSY458049', '26-5NFSY458049'],
    ['fullwidth hyphen-minus (U+FF0D)', '26\uff0d5NFSY458049', '26-5NFSY458049'],
    ['non-breaking space', 'QX\u00a027', 'QX 27'],
    ['thin space', '26\u20095NFSY458049', '26 5NFSY458049'],
    [
      'preserved double non-breaking spaces',
      '9X-211905-10183875\u00a0\u00a0MPH',
      '9X-211905-10183875  MPH',
    ],
    ['trailing comma', '26-5NFSY458049,', '26-5NFSY458049'],
    ['trailing semicolon', '26-5NFSY458049;', '26-5NFSY458049'],
    ['trailing colon', '26-5NFSY458049:', '26-5NFSY458049'],
    ['dash plus trailing semicolon', '26\u20115NFSY458049;', '26-5NFSY458049'],
  ])('normalizes %s in an announcement number before sending: %j', (_what, input, expected) => {
    expect(parseAnnouncementId(input)).toEqual({
      ok: true,
      selectors: [{ announcementNumber: expected }],
    });
  });

  it.each(['897774900,', '897774900;', '897774900:', '897774900,:'])(
    'strips trailing sentence punctuation before control-number detection: %j',
    (input) => {
      expect(parseAnnouncementId(input)).toEqual({
        ok: true,
        selectors: [{ controlNumber: '897774900' }, { announcementNumber: '897774900' }],
      });
    },
  );

  it.each<[string, string, string]>([
    ['897774900.', '897774900.', '897774900'],
    ['897774900.,', '897774900.', '897774900'],
    ['#897774900', '#897774900', '897774900'],
    ['# 897 774 900', '# 897 774 900', '897774900'],
    ['897 774 900', '897 774 900', '897774900'],
    ['897\u00a0774\u2009900', '897 774 900', '897774900'],
    ['(897774900)', '(897774900)', '897774900'],
    ['(897 774 900).', '(897 774 900).', '897774900'],
    ['897774900)', '897774900)', '897774900'],
    ['(#897774900.)', '(#897774900.)', '897774900'],
  ])('tries %j verbatim then falls back to control number %s', (input, verbatim, controlNumber) => {
    expect(parseAnnouncementId(input)).toEqual({
      ok: true,
      selectors: [{ announcementNumber: verbatim }, { controlNumber }],
    });
  });

  it.each<[string, string, string]>([
    ['26-5NFSY458049.', '26-5NFSY458049.', '26-5NFSY458049'],
    ['26\u20115NFSY458049.,', '26-5NFSY458049.', '26-5NFSY458049'],
    ['NEA-CC-17-10006219 (DE).', 'NEA-CC-17-10006219 (DE).', 'NEA-CC-17-10006219 (DE)'],
    ['26-5NFSY458049..', '26-5NFSY458049..', '26-5NFSY458049'],
  ])('tries %j verbatim then falls back without trailing dot', (input, verbatim, stripped) => {
    expect(parseAnnouncementId(input)).toEqual({
      ok: true,
      selectors: [{ announcementNumber: verbatim }, { announcementNumber: stripped }],
    });
  });

  it('never emits an empty fallback selector for dot-only input', () => {
    expect(parseAnnouncementId('.')).toEqual({
      ok: true,
      selectors: [{ announcementNumber: '.' }],
    });
  });

  it.each([
    [`https://usajobs.gov@evil.example/job/${NUMBER}`, OTHER_SITE],
    [`https://www.usajobs.gov:x@evil.example/job/${NUMBER}`, OTHER_SITE],
    [`https://usajobs.gov.evil.example/job/${NUMBER}`, OTHER_SITE],
    [`www.usajobs.gov.evil.example/job/${NUMBER}`, OTHER_SITE],
    [`https://evil.example/www.usajobs.gov/job/${NUMBER}`, OTHER_SITE],
    [`https://evil.example/?u=https://www.usajobs.gov/job/${NUMBER}`, OTHER_SITE],
    [`https://notusajobs.gov/job/${NUMBER}`, OTHER_SITE],
    [`https://data.usajobs.gov/job/${NUMBER}`, OTHER_SITE],
    [`https://www.usаjobs.gov/job/${NUMBER}`, OTHER_SITE], // A Cyrillic а.
    ['https://', OTHER_SITE],
    ['https://\ud800/', OTHER_SITE],
    ['www.', OTHER_SITE],
    ['usajobs.gov', NO_NUMBER],
    ['https://www.usajobs.gov/', NO_NUMBER],
    ['https://www.usajobs.gov/job/', NO_NUMBER],
    ['https://www.usajobs.gov/job/90000001', NO_NUMBER],
    ['https://www.usajobs.gov/job/9000000011', NO_NUMBER],
    ['https://www.usajobs.gov/job/90000000A', NO_NUMBER],
    [`https://www.usajobs.gov/notajob/${NUMBER}`, NO_NUMBER],
    [`https://www.usajobs.gov/search?next=/job/${NUMBER}`, NO_NUMBER],
    [`https://www.usajobs.gov/#/job/${NUMBER}`, NO_NUMBER],
  ])('refuses a link that leads elsewhere or names no job: %s', (id, problem) => {
    expect(parseAnnouncementId(id)).toEqual({ ok: false, problem });
  });

  it.each(['', '   ', '\r\n\t', '\u00a0\u2028'])('refuses a blank: %j', (id) => {
    expect(parseAnnouncementId(id)).toEqual({ ok: false, problem: 'The id is blank.' });
  });

  it.each([
    `usajobs.gov@evil.example/job/${NUMBER}`,
    `${NUMBER}, 900000002`,
    `${NUMBER};900000002`,
    'QX:27',
    ',',
    ';:',
    ', ; :',
    'QX"27"',
    "QX'27",
    'QX=27',
    'QX*',
    '<QX>',
    'QX%2027',
    'QX?27',
    'QX\\27',
    'QX[27]',
    'QX|27',
    'QX\n27',
    'QX\t27',
    'QX\u202827',
    'QX\u000027',
    '\ud800',
    'QX-27\udc00',
    '🌊-27',
  ])('refuses a character USAJOBS would refuse: %j', (id) => {
    expect(parseAnnouncementId(id)).toEqual({ ok: false, problem: BAD_CHARACTER });
  });

  it('never takes a number out of a link to another site', () => {
    // Without a scheme this could be an announcement number, so it is looked up as one, whole.
    const id = `usajobs.gov.evil.example/job/${NUMBER}`;
    expect(parseAnnouncementId(id)).toEqual({
      ok: true,
      selectors: [{ announcementNumber: id }],
    });
  });

  it('gives numbers that can be sent, whatever it is given', async () => {
    const signs = [...'09aZ_+-()/.#&@:%?\\,;\n \u2011\u2013\u00a0\u2009'];
    const parts = [NUMBER, 'https://', 'www.', 'usajobs.gov', '/job/', 'evil.example', '\ud800'];
    await fc.assert(
      fc.property(
        fc.array(fc.oneof(fc.constantFrom(...signs, ...parts), fc.string({ unit: 'binary' })), {
          maxLength: 12,
        }),
        (pieces) => {
          const parsed = parseAnnouncementId(pieces.join(''));
          if (!parsed.ok) return;
          expect(parsed.selectors.length).toBeGreaterThan(0);
          expect(parsed.selectors.length).toBeLessThanOrEqual(2);
          for (const selector of parsed.selectors) {
            if ('controlNumber' in selector) {
              expect(selector.controlNumber).toMatch(/^\d{9}$/);
            } else {
              const { announcementNumber } = selector;
              expect(announcementNumber.length).toBeGreaterThan(0);
              // A lone surrogate would make this throw.
              expect(encodeURIComponent(announcementNumber)).not.toMatch(
                /%(?:0[\dA-F]|2C|3A|3B|40)/,
              );
              expect(announcementNumber).toBe(announcementNumber.trim());
            }
          }
        },
      ),
    );
  });
});

describe('findAnnouncement', () => {
  const services = useServices();
  const texts = useAnnouncementTexts(services);

  it('rejects when the caller cancels, though it has the record already', async () => {
    services.archive.records = [announcement()];
    texts.latency = 10 * SECOND;
    const owner = new AbortController();
    using deadline = new Deadline(owner.signal);
    const context = requestContextService.createRequestContext({ operation: 'test' });
    const lookup = track(findAnnouncement([{ controlNumber: NUMBER }], { context, deadline }));
    await vi.advanceTimersByTimeAsync(3 * SECOND);
    expect(services.archive.requests).toHaveLength(1);
    expect(services.archive.inFlight).toEqual([]);
    expect(lookup.result).toBeUndefined();

    owner.abort(new Error('Changed my mind'));
    await vi.advanceTimersByTimeAsync(1);
    expect(lookup.result?.status).toBe('rejected');
    expect(texts.cancelled).toHaveLength(1);
  });
});
