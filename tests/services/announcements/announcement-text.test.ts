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

    it('cleans recognized HTML tags and entities while keeping Markdown syntax escaped', () => {
      expect(
        section('duties', {
          majorDutiesList:
            '<b>Row</b> | # Sail | [a](https://x.gov) | &lt; | &lt;b&gt;tag&lt;/b&gt; | Fish &amp; Wildlife | 38 U.S.C. &#167; 7412',
        }),
      ).toBe(
        '- Row\n- \\# Sail\n- \\[a\\](https://x.gov)\n- <\n- \\<b>tag\\</b>\n- Fish & Wildlife\n- 38 U.S.C. § 7412',
      );
    });

    it('turns valid links in list items into Markdown links and drops other schemes', () => {
      expect(
        section('requirements', {
          requirementsConditionsOfEmployment:
            'This is not a <a href="https://www.usajobs.gov/Help/faq/job-announcement/bargaining-units/">bargaining unit position</a>. | Complete an OGE 450, <i>Confidential Financial Disclosure Report</i>. | Outlined in the &#8220;Qualifications&#8221; section. | Visit <a href="https://www.usajobs.gov/Help/">https://www.usajobs.gov/Help/</a> or <a href="mailto:hr@example.gov">Email HR</a>. | Ignore <a href="javascript:alert(1)">bad link</a> and <a href="data:text/html,x">data link</a> and <a href=" java&#10;script:alert(1)">split link</a>.',
        }),
      ).toBe(
        [
          '- This is not a [bargaining unit position](https://www.usajobs.gov/Help/faq/job-announcement/bargaining-units/).',
          '- Complete an OGE 450, Confidential Financial Disclosure Report.',
          '- Outlined in the “Qualifications” section.',
          '- Visit <https://www.usajobs.gov/Help/> or [Email HR](mailto:hr@example.gov).',
          '- Ignore bad link and data link and split link.',
        ].join('\n'),
      );
    });

    it('preserves non-HTML angle brackets and bare ampersands in list items', () => {
      expect(
        section('duties', {
          majorDutiesList:
            'Contact <name@agency.gov> or <https://usajobs.gov> | Open to <GS-12> | Salary < 50000 and x<y | AT&T &copy without semi',
        }),
      ).toBe(
        [
          '- Contact \\<name@agency.gov> or \\<https://usajobs.gov>',
          '- Open to \\<GS-12>',
          '- Salary < 50000 and x\\<y',
          '- AT&T &copy without semi',
        ].join('\n'),
      );
    });

    it('drops list items that hold only encoded blanks or hidden tags', () => {
      expect(
        section('duties', {
          majorDutiesList: 'One | &#160; | <script>alert(1)</script> | Two',
        }),
      ).toBe('- One\n- Two');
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

  it('writes the short notes on one line, with recognized HTML cleaned and Markdown escaped', () => {
    expect(
      section('other', {
        positionScheduleOverride: '# Mon\r\n\r\n- Fri\u2029*all* <b>day</b> &#8211; open',
        appointmentTypeOverride: '1. Not to exceed\u00859/30/2028',
      }),
    ).toBe(
      '**Work schedule**\n\n\\# Mon - Fri \\*all\\* day – open\n\n**Appointment type**\n\n1\\. Not to exceed 9/30/2028',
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

  it('keeps plain Markdown characters unescaped while cleaning recognized HTML tags', () => {
    expect(
      clarification({
        hiringPathExplanation: '<b>Only</b> *staff* of [this] office & "that" one\n\n# 1. Always',
      }),
    ).toBe('Only *staff* of [this] office & "that" one\n\n# 1. Always');
  });

  it('decodes strict HTML entities and normalizes entity-encoded line breaks, bidi, and NBSP', () => {
    expect(
      clarification({
        hiringPathExplanation:
          '38 U.S.C. &#167; 7412 &amp; Veteran&#8217;s preference &#8212; &copy without semi',
      }),
    ).toBe('38 U.S.C. § 7412 & Veteran’s preference — &copy without semi');
    expect(
      clarification({
        hiringPathExplanation: 'Line 1&#10;Line 2&#13;Line 3&#8232;Line 4&#8238;rtl&#160;',
      }),
    ).toBe('Line 1\nLine 2\nLine 3\nLine 4 rtl');
    expect(clarification({ hiringPathExplanation: '&#160;' })).toBeUndefined();
    expect(
      clarification({
        hiringPathExplanation: 'Eligible under Interchange Agreement),&#160;or Land Management.',
      }),
    ).toBe('Eligible under Interchange Agreement), or Land Management.');
  });

  it('cleans recognized HTML tags in clarification while preserving line breaks, links, and non-HTML brackets', () => {
    // Live-captured shapes from USAJOBS (896122900, 889452300, 510291600)
    expect(
      clarification({
        hiringPathExplanation:
          'Your application will be considered if you are a:\n&#8226;\tGSA employee(s) only.\n&#8226;\tGSA surplus employees',
      }),
    ).toBe(
      'Your application will be considered if you are a:\n• GSA employee(s) only.\n• GSA surplus employees',
    );
    expect(
      clarification({
        hiringPathExplanation:
          'Internal agency employees; including contractors.\n<p>\nRecently Returned Peace Corps Volunteers.',
      }),
    ).toBe(
      'Internal agency employees; including contractors.\n\nRecently Returned Peace Corps Volunteers.',
    );
    expect(
      clarification({
        hiringPathExplanation:
          'See <a href="https://www.usajobs.gov/Help/?a=1&amp;b=2">USAJOBS Help</a>, <a href="https://www.usajobs.gov/Help/">https://www.usajobs.gov/Help/</a>, <a href="mailto:hr@agency.gov">Email HR</a>, or <a href="javascript:alert(1)">plain</a>. Contact <name@agency.gov> or <https://usajobs.gov> for <GS-12> (< 5 years, x<y).',
      }),
    ).toBe(
      'See USAJOBS Help (https://www.usajobs.gov/Help/?a=1&b=2), https://www.usajobs.gov/Help/, Email HR (mailto:hr@agency.gov), or plain. Contact <name@agency.gov> or <https://usajobs.gov> for <GS-12> (< 5 years, x<y).',
    );
    expect(
      clarification({
        hiringPathExplanation:
          '<script>hidden()</script><style>p{color:red}</style><!-- comment --><p>First</p><p>Second<br>Third</p>',
      }),
    ).toBe('First\n\nSecond\nThird');
    expect(
      clarification({
        hiringPathExplanation: '<a href="https://example.com"/>Apply at our site.',
      }),
    ).toBe('Apply at our site.');
    expect(
      clarification({
        hiringPathExplanation: '<a href="https://example.com">Link <a name="x"/>more</a> tail',
      }),
    ).toBe('Link more (https://example.com/) tail');
    expect(
      clarification({
        hiringPathExplanation:
          '<p>Intro</p><ul><li>First</li><li>Second</li></ul><table><tr><td>A</td><td>B</td></tr></table><p>One<br><br>Two</p>',
      }),
    ).toBe('Intro\n\nFirst\nSecond\n\nA\nB\n\nOne\n\nTwo');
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

describe('plain-text HTML and entity cleaning scaling', () => {
  const SIZES = [5_000, 10_000, 20_000, 40_000, 80_000, 160_000, 320_000] as const;
  const MAX_CPU_US = 500_000;
  const MIN_BASELINE_US = 200;

  function minThreadCpuUs(run: () => void, samples = 5): number {
    let best = Number.POSITIVE_INFINITY;
    for (let i = 0; i < samples; i++) {
      const start = process.threadCpuUsage();
      run();
      const delta = process.threadCpuUsage(start);
      const total = delta.user + delta.system;
      if (total < best) best = total;
    }
    return best;
  }

  const SHAPES: readonly [string, (n: number) => string][] = [
    ['repeated unclosed tag openers', (n) => '<a '.repeat(Math.ceil(n / 3)).slice(0, n)],
    ['nested tag openers', (n) => '<p><b><i>'.repeat(Math.ceil(n / 9)).slice(0, n)],
    ['overlapping attribute prefixes', (n) => '<a href="x" '.repeat(Math.ceil(n / 12)).slice(0, n)],
    ['unclosed opener with long word run', (n) => `<a ${'a1'.repeat(Math.ceil(n / 2))}`],
    ['unclosed quote across repeated openers', (n) => `<a href="${'<a '.repeat(Math.ceil(n / 3))}`],
    ['unclosed hidden element openers', (n) => '<script>'.repeat(Math.ceil(n / 8)).slice(0, n)],
    ['one long line ending in newline', (n) => `${'a'.repeat(n)}\ny`],
    ['line breaks throughout', (n) => '  \r\n'.repeat(Math.ceil(n / 4)).slice(0, n)],
  ];

  it.each(SHAPES)(
    'scales linearly across 5k to 320k for %s',
    (_name, build) => {
      const baseInput = build(SIZES[0]);
      // Warm up before timing.
      clarification({ hiringPathExplanation: baseInput });
      section('duties', { majorDutiesList: baseInput });

      let lastCpu = 0;
      let lastBase = 0;
      for (const size of SIZES.slice(1)) {
        const input = build(size);
        const baseCpu = minThreadCpuUs(() => {
          clarification({ hiringPathExplanation: baseInput });
          section('duties', { majorDutiesList: baseInput });
        });
        const cpu = minThreadCpuUs(() => {
          clarification({ hiringPathExplanation: input });
          section('duties', { majorDutiesList: input });
        });
        expect(cpu).toBeLessThan(MAX_CPU_US);
        lastCpu = cpu;
        lastBase = baseCpu;
      }
      expect(lastCpu / Math.max(lastBase, MIN_BASELINE_US)).toBeLessThan(256);
    },
    0,
  );
});
