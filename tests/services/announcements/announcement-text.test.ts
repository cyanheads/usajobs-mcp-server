/**
 * @fileoverview Tests for sorting an announcement's text into sections: which fields a section
 * takes, in what order, and what becomes of plain text, lists, addresses, and blanks.
 * @module tests/services/announcements/announcement-text.test
 */

import { describe, expect, it } from 'vitest';
import {
  readClarification,
  readSection,
  TEXT_SECTIONS,
  type TextSection,
} from '@/services/announcements/announcement-text.js';
import {
  type RawAnnouncementText,
  rawAnnouncementTextSchema,
} from '@/services/usajobs/raw-schemas.js';
import type { TextRecord } from '../../helpers/usajobs-records.js';

type Fields = Partial<TextRecord>;

const read = (fields: Fields): RawAnnouncementText =>
  rawAnnouncementTextSchema.parse({ usajobsControlNumber: 1, ...fields });
const section = (name: TextSection, fields: Fields) => readSection(read(fields), name);
const clarification = (fields: Fields) => readClarification(read(fields));

/** Every kind of line end but `\n`, and `\n` itself. */
const LINE_ENDS = [
  '\n',
  '\r\n',
  '\r',
  '\v',
  '\f',
  '\u0085',
  '\u2028',
  '\u2029',
  // The last two, with their bytes misread.
  '\u00e2\u0080\u00a8',
  '\u00e2\u0080\u00a9',
];
/** Characters that change the direction of what comes after them, or end such a stretch. */
const DIRECTIONS = [...'\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069'];
/** Those, any control character but `\n`, and the separators that some readers take for a line break. */
const ODD_CHARACTER = /[^\P{Cc}\n]|[\p{Zl}\p{Zp}\u{202a}-\u{202e}\u{2066}-\u{2069}]/u;

describe('readSection', () => {
  it.each<[TextSection, Fields, string]>([
    ['summary', { summary: '<p>Keep <b>time</b>.</p>' }, 'Keep **time**.'],
    ['duties', { duties: '<ul><li>Row</li></ul>', majorDutiesList: 'Sail' }, '- Row'],
    ['duties', { duties: null, majorDutiesList: 'Row | Sail' }, '- Row\n- Sail'],
    ['duties', { duties: '<p>&nbsp;</p>', majorDutiesList: 'Sail' }, '- Sail'],
    [
      'requirements',
      { requirements: '<p>Swim.</p>', requirementsConditionsOfEmployment: 'Own a boat | Float' },
      '- Own a boat\n- Float\n\nSwim.',
    ],
    ['requirements', { requirements: '<p>Swim.</p>' }, 'Swim.'],
    ['requirements', { requirementsConditionsOfEmployment: 'Float' }, '- Float'],
    ['qualifications', { requirementsQualifications: '<p>A year.</p>' }, 'A year.'],
    ['education', { requirementsEducation: '<i>None</i>' }, '*None*'],
    [
      'documents',
      { requiredDocuments: '<p>A letter.</p>', requiredStandardDocuments: 'Resume | Map' },
      '- Resume\n- Map\n\nA letter.',
    ],
    [
      'how_to_apply',
      { howToApply: '<p>Write.</p>', howToApplyNextSteps: '<p>Wait.</p>' },
      'Write.\n\nWait.',
    ],
    ['how_to_apply', { howToApplyNextSteps: '<p>Wait.</p>' }, 'Wait.'],
    ['evaluation', { evaluations: '<p>By hand.</p>' }, 'By hand.'],
    [
      'other',
      {
        appointmentTypeOverride: 'Until the tide turns',
        benefits: '<p>Fish.</p>',
        benefitsURL: 'https://www.example.gov/fish',
        otherInformation: '<p>Bring a hat.</p>',
        positionScheduleOverride: 'At low tide',
      },
      [
        '**Additional information**',
        'Bring a hat.',
        '**Benefits**',
        'Fish.',
        '**Benefits page**',
        '<https://www.example.gov/fish>',
        '**Work schedule**',
        'At low tide',
        '**Appointment type**',
        'Until the tide turns',
      ].join('\n\n'),
    ],
    ['other', { benefits: '<p>Fish.</p>' }, '**Benefits**\n\nFish.'],
  ])('fills %s from its fields', (name, fields, markdown) => {
    expect(section(name, fields)).toBe(markdown);
    // And no other section takes them.
    for (const other of TEXT_SECTIONS) {
      if (other !== name) expect(section(other, fields), other).toBeUndefined();
    }
  });

  it.each(TEXT_SECTIONS)('leaves %s out when its fields are null, empty, or blank', (name) => {
    expect(section(name, {})).toBeUndefined();
    const fields = Object.keys(rawAnnouncementTextSchema.shape).filter(
      (field) => field !== 'usajobsControlNumber',
    );
    for (const blank of [null, '', ' \r\n\t ', '\u00a0']) {
      const blanks = Object.fromEntries(fields.map((field) => [field, blank]));
      expect(section(name, blanks), JSON.stringify(blank)).toBeUndefined();
    }
  });

  it('leaves out HTML that shows nothing, with its label', () => {
    const empty = '<p>&nbsp;</p><script>x()</script>';
    expect(section('summary', { summary: empty })).toBeUndefined();
    expect(section('other', { otherInformation: empty, benefits: empty })).toBeUndefined();
  });

  describe('a list', () => {
    it.each([
      ['has blanks around its separators', 'One | Two', '- One\n- Two'],
      ['starts and ends with one', '| One | Two |', '- One\n- Two'],
      ['has nothing between two', 'One | | Two | \u00a0 | Three', '- One\n- Two\n- Three'],
      ['breaks its lines at them', 'One\r\n|\r\nTwo\n| Three', '- One\n- Two\n- Three'],
      ['has a break inside an item', 'One\r\nmore | Two\u2028more', '- One more\n- Two more'],
      ['has a bar inside a word', 'GS-7|GS-9 | Two', '- GS-7\\|GS-9\n- Two'],
    ])('that %s', (_what, majorDutiesList, markdown) => {
      expect(section('duties', { majorDutiesList })).toBe(markdown);
    });

    it('that is only separators is no list', () => {
      expect(section('duties', { majorDutiesList: ' | | ' })).toBeUndefined();
    });

    it('is plain text, so markup in it is escaped', () => {
      expect(
        section('duties', { majorDutiesList: '<b>Row</b> | # Sail | [a](https://x.gov) | &lt;' }),
      ).toBe('- \\<b>Row\\</b>\n- \\# Sail\n- \\[a\\](https://x.gov)\n- \\&lt;');
    });
  });

  describe('an address', () => {
    it.each([
      ['https://www.example.gov/a_(b)', '<https://www.example.gov/a_%28b%29>'],
      ['  mailto:tides@example.gov ', '<mailto:tides@example.gov>'],
      ['https://www.example.gov/> # Found', '<https://www.example.gov/%3E%20#%20Found>'],
    ])('on the web or for mail is a link: %s', (benefitsURL, link) => {
      expect(section('other', { benefitsURL })).toBe(`**Benefits page**\n\n${link}`);
    });

    it.each([
      ['www.example.gov/fish', 'www.example.gov/fish'],
      ['javascript:alert(1)', 'javascript:alert(1)'],
      ['See *the* page\r\n# Found', 'See \\*the\\* page # Found'],
    ])('of any other kind is text: %s', (benefitsURL, markdown) => {
      expect(section('other', { benefitsURL })).toBe(`**Benefits page**\n\n${markdown}`);
    });
  });

  it('writes the short notes on one line, escaped', () => {
    expect(
      section('other', {
        positionScheduleOverride: '# Mon\r\n\r\n- Fri\u2029*all* <b>day</b>',
        appointmentTypeOverride: '1. Not to exceed\u00859/30/2028',
      }),
    ).toBe(
      '**Work schedule**\n\n\\# Mon - Fri \\*all\\* \\<b>day\\</b>\n\n**Appointment type**\n\n1\\. Not to exceed 9/30/2028',
    );
  });

  it.each<[TextSection, Fields, string]>([
    [
      'summary',
      { summary: '<p>\u00c2\u00a7 1, the harbor\u00e2\u0080\u0099s</p>' },
      '§ 1, the harbor’s',
    ],
    ['duties', { majorDutiesList: 'R\u00c3\u00a9sum\u00c3\u00a9s | Tide' }, '- Résumés\n- Tide'],
    [
      'other',
      { positionScheduleOverride: 'Mon \u00e2\u0080\u0093 Fri' },
      '**Work schedule**\n\nMon – Fri',
    ],
  ])('puts misread characters right in %s', (name, fields, markdown) => {
    expect(section(name, fields)).toBe(markdown);
  });

  // The second byte of these is a no-break space, which is part of the character.
  it.each<[string, TextSection, Fields, string | undefined]>([
    ['a letter', 'summary', { summary: 'Et voil\u00c3\u00a0' }, 'Et voilà'],
    ['a blank after HTML', 'summary', { summary: 'Read this.\u00c2\u00a0' }, 'Read this.'],
    ['a blank that is all there is', 'summary', { summary: '\u00c2\u00a0' }, undefined],
    [
      'a blank where the duties would be',
      'duties',
      { duties: '\u00c2\u00a0', majorDutiesList: 'Row' },
      '- Row',
    ],
  ])('puts a misread character at the end right: %s', (_what, name, fields, markdown) => {
    expect(section(name, fields)).toBe(markdown);
  });

  it.each<[string, TextSection, Fields, string | undefined]>([
    ['a list', 'duties', { majorDutiesList: '\u0085' }, undefined],
    ['an item', 'duties', { majorDutiesList: 'Row | \u0085 | Sail' }, '- Row\n- Sail'],
    [
      'a note',
      'other',
      { benefits: 'Fish', positionScheduleOverride: '\u0000' },
      '**Benefits**\n\nFish',
    ],
  ])('counts control characters alone as blank: %s', (_what, name, fields, markdown) => {
    expect(section(name, fields)).toBe(markdown);
  });

  it.each<[string, TextSection, (text: string) => Fields, string]>([
    ['HTML', 'summary', (summary) => ({ summary }), 'a b'],
    ['a list', 'duties', (majorDutiesList) => ({ majorDutiesList }), '- a b'],
    ['an address', 'other', (benefitsURL) => ({ benefitsURL }), '**Benefits page**\n\na b'],
    [
      'a note',
      'other',
      (positionScheduleOverride) => ({ positionScheduleOverride }),
      '**Work schedule**\n\na b',
    ],
  ])(
    'takes any number of blanks in %s, at its ends and inside',
    (_what, name, fields, markdown) => {
      const gap = ' \u00a0\t\u0000'.repeat(250_000);
      expect(section(name, fields(`a${gap}b`))).toBe(markdown);
      expect(section(name, fields(`${gap}a b${gap}`))).toBe(markdown);
    },
  );

  it.each<[string, TextSection, (text: string) => Fields, string]>([
    ['HTML', 'summary', (summary) => ({ summary }), 'Open to all'],
    ['a list', 'duties', (majorDutiesList) => ({ majorDutiesList }), '- Open to all'],
    [
      'a note',
      'other',
      (appointmentTypeOverride) => ({ appointmentTypeOverride }),
      '**Appointment type**\n\nOpen to all',
    ],
  ])('makes blanks of characters that turn text around in %s', (_what, name, fields, markdown) => {
    for (const turn of DIRECTIONS) {
      expect(section(name, fields(`${turn}Open${turn}to all${turn}`))).toBe(markdown);
      expect(section(name, fields(turn))).toBeUndefined();
    }
    // With its bytes misread, and as a reference, which only HTML has.
    expect(section(name, fields('Open\u00e2\u0080\u00aeto all'))).toBe(markdown);
    expect(section('summary', { summary: 'Open&#8238;to&#x2067; all' })).toBe('Open to all');
  });

  it('ends every line in \\n alone, whatever the source uses', () => {
    const hostile = LINE_ENDS.map((end, index) => `a${index}${end}b${index}\u0000`).join(' | ');
    const fields = Object.fromEntries(
      Object.keys(rawAnnouncementTextSchema.shape).map((field) => [
        field,
        field === 'usajobsControlNumber' ? 1 : `${hostile}&#13;c&#133;d&#8232;e&#8233;f`,
      ]),
    ) as TextRecord;
    for (const name of TEXT_SECTIONS) {
      const markdown = section(name, fields);
      expect(markdown, name).toContain('a9');
      expect(markdown, name).not.toMatch(ODD_CHARACTER);
    }
  });
});

describe('readClarification', () => {
  it.each<[string, Fields, string | undefined]>([
    [
      'both',
      { hiringPathExplanation: 'Staff.', exclusiveClarificationText: 'In Ohio.' },
      'Staff.\n\nIn Ohio.',
    ],
    ['the first alone', { hiringPathExplanation: ' Staff. ' }, 'Staff.'],
    ['the second alone', { exclusiveClarificationText: 'In Ohio.' }, 'In Ohio.'],
    ['one that is blank', { hiringPathExplanation: ' \r\n', exclusiveClarificationText: 'x' }, 'x'],
    ['neither', { hiringPathExplanation: null, exclusiveClarificationText: '' }, undefined],
  ])('takes %s', (_what, fields, text) => {
    expect(clarification(fields)).toBe(text);
  });

  it('is plain text as written, with no escapes', () => {
    const text = '<b>Only</b> *staff* of [this] office & "that" one\n\n# 1. Always';
    expect(clarification({ hiringPathExplanation: text })).toBe(text);
  });

  it.each(LINE_ENDS)('makes %j a line break of the usual kind', (end) => {
    expect(clarification({ hiringPathExplanation: `Only staff.${end}Really.` })).toBe(
      'Only staff.\nReally.',
    );
  });

  it('takes any number of blanks, at its ends and inside', () => {
    const gap = ' '.repeat(1_000_000);
    expect(clarification({ hiringPathExplanation: `${gap}a${gap}b${gap}` })).toBe(`a${gap}b`);
  });

  it.each(DIRECTIONS)('makes a blank of %j', (turn) => {
    expect(clarification({ hiringPathExplanation: `Only${turn}staff.\n${turn}Really.` })).toBe(
      'Only staff.\n Really.',
    );
    expect(clarification({ hiringPathExplanation: turn })).toBeUndefined();
  });

  it('puts misread characters right, and other control characters away', () => {
    expect(
      clarification({ hiringPathExplanation: 'The harbor\u00e2\u0080\u0099s\tstaff\u0007 only' }),
    ).toBe('The harbor’s staff  only');
  });

  it.each<[string, Fields, string]>([
    ['a misread blank at the end', { hiringPathExplanation: 'Staff.\u00c2\u00a0' }, 'Staff.'],
    [
      'control characters alone before the rest',
      { hiringPathExplanation: '\u0085', exclusiveClarificationText: 'In Ohio.' },
      'In Ohio.',
    ],
    [
      'control characters alone after it',
      { hiringPathExplanation: 'Staff.', exclusiveClarificationText: '\u0000' },
      'Staff.',
    ],
  ])('drops %s', (_what, fields, text) => {
    expect(clarification(fields)).toBe(text);
  });
});
