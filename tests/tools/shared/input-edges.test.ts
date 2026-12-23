/**
 * @fileoverview Tests for the input fields that take what callers really send. Each stands in a
 * small tool, so that a value passes through the framework's own repairs as well.
 * @module tests/tools/shared/input-edges.test
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { describe, expect, it } from 'vitest';
import {
  blankAsUnset,
  choice,
  choiceOrDefault,
  choiceOrUnset,
  choicesOrUnset,
  listOrUnset,
  wordsOrListOrUnset,
  wordsOrUnset,
} from '@/mcp-server/tools/shared/input-edges.js';
import { dataOf, errorIn } from '../../helpers/tool-result.js';

const PATHS = ['vet', 'fed-transition', 'land'] as const;
const PATH_NAMES = [
  ['Veterans', 'vet'],
  ['Career transition (CTAP, ICTAP, RPL)', 'fed-transition'],
  ['CTAP', 'fed-transition'],
  ['Land & base management', 'land'],
  // A name that is also a choice. The choice wins.
  ['land', 'vet'],
] as const;

const name = z.string().max(12);
const probe = tool('usajobs_probe', {
  description: 'Returns its input.',
  annotations: { readOnlyHint: true },
  input: z.object({
    text: blankAsUnset(name).describe('Text.'),
    day: blankAsUnset(z.iso.date()).describe('A day.'),
    words: wordsOrUnset(name).describe('Words.'),
    places: wordsOrListOrUnset(name).describe('Words, or a list of them.'),
    list: listOrUnset(name).describe('A list.'),
    needed: choice(['pay_plans', 'grades'], [['plans', 'pay_plans']]).describe('A choice.'),
    sort: choiceOrDefault(['newest', 'closing_soon'], 'newest', [
      ['soonest', 'closing_soon'],
    ]).describe('A choice.'),
    most: choiceOrUnset(
      ['nothing', '25', '50'],
      [
        ['25% or less', '25'],
        ['0', 'nothing'],
      ],
    ).describe('A choice.'),
    paths: choicesOrUnset(PATHS, PATH_NAMES).describe('Choices.'),
  }),
  output: z.object({ read: z.string().describe('The input as JSON.') }),
  handler: (input) => ({ read: JSON.stringify(input) }),
  format: ({ read }) => [{ type: 'text', text: read }],
});

type Field = keyof typeof probe.input.shape;

/** So many values, no two the same. */
const values = (count: number) => Array.from({ length: count }, (_, index) => `value ${index}`);
const TOO_MANY = 'A list takes at most 60 values. Make a separate call for the rest.';

const WORDLESS =
  'There is no letter or digit here to look for. Give a word, or leave this out to search without it.';

/** Text that has something in it, and nothing to compare. */
const WITHOUT_WORDS = [
  '***',
  '--',
  '?!',
  ' - / - ',
  '"',
  '\u2019',
  '\u02bb',
  '\u2026',
  '\u0301',
  '\u{1f600}',
  '\u{1f1fa}\u{1f1f8}',
] as const;

/** What stands for no value at all. */
const PLACEHOLDERS = ['*', ' * ', '-', '""', "''", '[]', '\u200b'] as const;

const call = (field: Field, value: unknown) =>
  runToolContract(probe, { needed: 'grades', [field]: value } as never);

/** What the handler gets for a field. */
async function read(field: Field, value: unknown): Promise<unknown> {
  const { read: json } = dataOf<{ read: string }>(await call(field, value));
  return JSON.parse(json)[field];
}

/** The path of the first thing wrong with a value that has to be refused. */
async function refused(field: Field, value: unknown) {
  const error = errorIn(await call(field, value));
  expect(error.code).toBe(JsonRpcErrorCode.InvalidParams);
  const [issue] = error.data.issues as { code: string; path: (string | number)[] }[];
  return { at: issue?.path.join('.'), code: issue?.code, message: error.message };
}

describe('blankAsUnset', () => {
  it.each(['', ' ', '\t\r\n', '\u00a0', null, undefined])('takes %j for unset', async (blank) => {
    expect(await read('text', blank)).toBeUndefined();
    expect(await read('day', blank)).toBeUndefined();
  });

  it.each([
    [' tide ', 'tide'],
    ['tide clerk', 'tide clerk'],
    ['*', '*'],
    ['a, b', 'a, b'],
    // Text in another form is still text.
    ['["a"]', '["a"]'],
    [12, '12'],
    [0, '0'],
  ])('reads %j as %j', async (sent, text) => {
    expect(await read('text', sent)).toBe(text);
  });

  it('measures the text without the blanks around it', async () => {
    expect(await read('text', `  ${'x'.repeat(12)}  `)).toBe('x'.repeat(12));
    expect(await refused('text', 'x'.repeat(13))).toMatchObject({ at: 'text', code: 'too_big' });
  });

  it.each([[['tide']], [{ text: 'tide' }], [true]])('refuses %j', async (sent) => {
    expect(await refused('text', sent)).toMatchObject({ at: 'text', code: 'invalid_type' });
  });

  it('leaves the rest to the field inside', async () => {
    expect(await read('day', ' 2026-12-22 ')).toBe('2026-12-22');
    expect(await refused('day', '2026-02-30')).toMatchObject({ at: 'day', code: 'invalid_format' });
  });
});

describe('wordsOrUnset', () => {
  it.each(['', '  ', null, ...PLACEHOLDERS])('takes %j for unset', async (nothing) => {
    expect(await read('words', nothing)).toBeUndefined();
  });

  it.each(WITHOUT_WORDS)('refuses %j, which would compare with nothing', async (wordless) => {
    const { data, message } = errorIn(await call('words', wordless));
    expect(data).toMatchObject({
      reason: 'invalid_arguments',
      issues: [{ path: ['words'], message: WORDLESS }],
    });
    expect(message).toContain(`words: ${WORDLESS}`);
  });

  it.each([
    [' tide ', 'tide'],
    ['tide*', 'tide*'],
    ['nurse *', 'nurse *'],
    ['C++', 'C++'],
    ['*a', '*a'],
    ['- 7 -', '- 7 -'],
    ['&', '&'],
    ['7', '7'],
    [2210, '2210'],
    ['é', 'é'],
    ['e\u0301', 'e\u0301'],
    ['東京', '東京'],
    ['Đà Nẵng', 'Đà Nẵng'],
    ['½', '½'],
  ])('reads %j as %j', async (sent, words) => {
    expect(await read('words', sent)).toBe(words);
  });

  it('refuses what is too long or no text', async () => {
    expect(await refused('words', 'tide'.repeat(4))).toMatchObject({ code: 'too_big' });
    expect(await refused('words', ['tide'])).toMatchObject({ at: 'words', code: 'invalid_type' });
  });
});

describe('wordsOrListOrUnset', () => {
  it.each<[unknown]>([
    [''],
    ['  '],
    [null],
    [[]],
    [['', ' ', null]],
    ...PLACEHOLDERS.map((text): [string] => [text]),
    [['*']],
    [['*', '-', '']],
    ['["*"]'],
    ['[""]'],
    ['* ; *'],
  ])('takes %j for unset', async (nothing) => {
    expect(await read('places', nothing)).toBeUndefined();
  });

  // One text is text in whatever way it was sent, so that it makes one query and not two.
  it.each<[unknown, string]>([
    [' tide ', 'tide'],
    [['tide'], 'tide'],
    [['tide', '', null], 'tide'],
    [['tide', ' tide '], 'tide'],
    ['["tide"]', 'tide'],
    ['tide;', 'tide'],
    ['tide; tide', 'tide'],
    // One text, so what has no word in it is punctuation, however it is taken apart.
    ['tide; -', 'tide'],
    ['*; tide; ***', 'tide'],
    ['["tide", "-"]', 'tide'],
    ['a, b', 'a, b'],
    ['a/b & c', 'a/b & c'],
    [7, '7'],
    [[7], '7'],
    ['[tide', '[tide'],
  ])('reads %j as the text %j', async (sent, text) => {
    expect(await read('places', sent)).toBe(text);
  });

  it.each<[unknown, string[]]>([
    [
      ['tide', 'clerk'],
      ['tide', 'clerk'],
    ],
    [
      ['clerk', '', ' tide ', null, 'clerk'],
      ['clerk', 'tide'],
    ],
    ['tide; clerk', ['tide', 'clerk']],
    ['a, b; c, d', ['a, b', 'c, d']],
    ['tide; -; clerk', ['tide', 'clerk']],
    ['["tide", "clerk"]', ['tide', 'clerk']],
    ['["a; b", 7]', ['a', 'b', '7']],
    [
      ['a; b', 'c', 'b'],
      ['a', 'b', 'c'],
    ],
    // Names that differ in case are two texts, and compare alike.
    [
      ['tide', 'Tide'],
      ['tide', 'Tide'],
    ],
  ])('reads %j as the list %j', async (sent, list) => {
    expect(await read('places', sent)).toEqual(list);
  });

  it.each(WITHOUT_WORDS)('refuses %j by itself and in a list', async (wordless) => {
    for (const [sent, path] of [
      [wordless, ['places']],
      [[wordless], ['places']],
      [
        ['tide', wordless],
        ['places', 1],
      ],
    ] as const) {
      const { data } = errorIn(await call('places', sent));
      expect(data.issues).toEqual([expect.objectContaining({ path, message: WORDLESS })]);
    }
  });

  it.each([';', ' ; ;', [';'], '- ; ***'])('refuses %j, which has no word at all', async (sent) => {
    const { data } = errorIn(await call('places', sent));
    expect(data.issues).toContainEqual(expect.objectContaining({ message: WORDLESS }));
  });

  it.each<[unknown, number]>([
    [['*', 'tide'], 0],
    [['tide', '-'], 1],
    [['tide', ';'], 1],
    [['tide', '', '""'], 1],
  ])('refuses %j, where something else is asked for beside nothing', async (sent, at) => {
    const { data } = errorIn(await call('places', sent));
    expect(data.issues).toEqual([
      expect.objectContaining({ path: ['places', at], message: WORDLESS }),
    ]);
  });

  it('measures each text, not what they came in', async () => {
    const long = 'x'.repeat(12);
    expect(await read('places', `${long}; ${long}y`.slice(0, -1))).toBe(long);
    expect(await read('places', `${long}; tide`)).toEqual([long, 'tide']);
    expect(await refused('places', `${long}x`)).toMatchObject({ at: 'places', code: 'too_big' });
    expect(await refused('places', ['tide', `${long}x`])).toMatchObject({
      at: 'places.1',
      code: 'too_big',
    });
  });

  it.each<[unknown]>([
    [true],
    [{ 0: 'tide' }],
    [['tide', true]],
    ['["tide", true]'],
    [[['tide']]],
    [[{ a: 1 }]],
  ])('refuses %j', async (sent) => {
    const { data, message } = errorIn(await call('places', sent));
    expect(data).toMatchObject({ reason: 'invalid_arguments', issues: [{ path: ['places'] }] });
    expect(message).toMatch(/places.*expected string/);
  });

  it('takes 60 texts, counted once they are split', async () => {
    expect(await read('places', values(60))).toEqual(values(60));
    expect(await read('places', `${values(60).join('; ')}; ;`)).toEqual(values(60));
    for (const sent of [values(61), values(61).join(';'), Array(31).fill('tide; clerk')]) {
      const { data } = errorIn(await call('places', sent));
      expect(data.issues).toMatchObject([{ path: ['places'], code: 'too_big', message: TOO_MANY }]);
    }
  });
});

describe('listOrUnset', () => {
  it.each([
    [''],
    ['  '],
    [[]],
    [['', ' ', '\n']],
    [[null]],
    ['[]'],
    [' [ "", " ", null ] '],
    [null],
    [undefined],
  ])('takes %j for unset', async (blank) => {
    expect(await read('list', blank)).toBeUndefined();
  });

  it.each<[unknown, string[]]>([
    [
      ['tide', 'clerk'],
      ['tide', 'clerk'],
    ],
    [
      [' tide ', '', 'clerk', ' ', null],
      ['tide', 'clerk'],
    ],
    ['tide', ['tide']],
    [' tide ', ['tide']],
    // Not split: a name can have a comma. The resolver decides.
    ['2210, 1550', ['2210, 1550']],
    [
      ['a, b', 'c'],
      ['a, b', 'c'],
    ],
    // Split: this is how a list is printed, and no name has a semicolon.
    ['2210 IT; 1550 Math', ['2210 IT', '1550 Math']],
    ['2210, 1550; 0343', ['2210, 1550', '0343']],
    [
      ['tide; clerk', 7],
      ['tide', 'clerk', '7'],
    ],
    ['["tide; clerk", 7]', ['tide', 'clerk', '7']],
    [' ;tide;; clerk ; ', ['tide', 'clerk']],
    // Nothing to take apart, and something was sent: the field says what it makes of it.
    [' ; ;', ['; ;']],
    [
      ['tide', ';'],
      ['tide', ';'],
    ],
    [2210, ['2210']],
    [0, ['0']],
    // The framework makes text of a whole number, and of no other.
    [2.5, ['2.5']],
    [[2.5], ['2.5']],
    [
      [2210, '0343'],
      ['2210', '0343'],
    ],
    ['["tide", "", 2210]', ['tide', '2210']],
    ['\n["tide"]', ['tide']],
    ['[2210]', ['2210']],
    // These only look like JSON.
    ['[tide', ['[tide']],
    ['[tide]', ['[tide]']],
    ['{"a": 1}', ['{"a": 1}']],
    // Text inside a list is not read again.
    [['["tide"]'], ['["tide"]']],
  ])('reads %j as %j', async (sent, list) => {
    expect(await read('list', sent)).toEqual(list);
  });

  it('measures each member, not the text they came in', async () => {
    const members = Array.from({ length: 40 }, (_, index) => `member ${index}`);
    expect(await read('list', JSON.stringify(members))).toEqual(members);
    expect(await refused('list', ['tide', 'x'.repeat(13)])).toMatchObject({
      at: 'list.1',
      code: 'too_big',
    });
  });

  it.each<[unknown, string]>([
    [true, 'list'],
    [{ 0: 'tide' }, 'list'],
    [[['tide']], 'list.0'],
    ['[["tide"]]', 'list.0'],
    [['tide', { a: 1 }], 'list.1'],
    [['tide', true], 'list.1'],
  ])('refuses %j, at %s', async (sent, at) => {
    expect(await refused('list', sent)).toMatchObject({ at, code: 'invalid_type' });
  });

  it('takes 60 values, not counting blanks', async () => {
    expect(await read('list', values(60))).toEqual(values(60));
    expect(await read('list', [...values(60), '', ' ', null])).toEqual(values(60));
    expect(await read('list', JSON.stringify(values(60)))).toEqual(values(60));
    expect(await read('list', `${values(60).join('; ')}; ;`)).toEqual(values(60));
  });

  it.each<[string, unknown]>([
    ['different ones', values(61)],
    ['one over and over', Array(61).fill('tide')],
    ['a list in JSON', JSON.stringify(values(61))],
    ['between semicolons', values(61).join('; ')],
    ['between the semicolons of several', Array(31).fill('tide; clerk')],
    // Only the length counts, so there is one thing to put right.
    ['some of them wrong', [...values(500), {}, true, 'x'.repeat(13)]],
  ])('refuses more than 60, with the maximum: %s', async (_, sent) => {
    const { data } = errorIn(await call('list', sent));
    expect(data.issues).toMatchObject([{ path: ['list'], code: 'too_big', message: TOO_MANY }]);
    expect((await refused('list', sent)).message).toContain(TOO_MANY);
  });
});

describe('choice', () => {
  it.each(['pay_plans', 'pay-plans', 'Pay Plans', ' PAY_PLANS ', 'plans', 'Plans'])(
    'knows %j',
    async (sent) => {
      expect(await read('needed', sent)).toBe('pay_plans');
    },
  );

  it.each([
    '',
    '  ',
    '*',
    'plan',
    'payplans',
    'constructor',
    '__proto__',
    7,
    null,
    ['grades'],
    true,
  ])('refuses %j, and lists the choices', async (sent) => {
    const { at, message } = await refused('needed', sent);
    expect(at).toBe('needed');
    expect(message).toContain('"pay_plans"|"grades"');
  });

  it('is required', async () => {
    const result = await runToolContract(probe, {} as never);
    expect(errorIn(result).data.issues).toMatchObject([{ path: ['needed'] }]);
  });
});

describe('choiceOrDefault', () => {
  it.each([undefined, null, '', ' \n'])('falls back for %j', async (blank) => {
    expect(await read('sort', blank)).toBe('newest');
  });

  it.each(['closing_soon', 'Closing soon', 'closing-soon', 'SOONEST'])('knows %j', async (sent) => {
    expect(await read('sort', sent)).toBe('closing_soon');
  });

  it.each(['oldest', '*', 'new', 1, false, ['newest'], {}])(
    'refuses %j instead of falling back',
    async (sent) => {
      const { at, message } = await refused('sort', sent);
      expect(at).toBe('sort');
      expect(message).toContain('"newest"|"closing_soon"');
    },
  );
});

describe('choiceOrUnset', () => {
  it.each([undefined, null, '', ' \n'])('takes %j for unset', async (blank) => {
    expect(await read('most', blank)).toBeUndefined();
  });

  it.each<[unknown, string]>([
    ['25', '25'],
    ['25%', '25'],
    ['25% or less', '25'],
    ['25% OR LESS', '25'],
    [25, '25'],
    [50, '50'],
    ['Nothing', 'nothing'],
    ['0', 'nothing'],
    [0, 'nothing'],
  ])('knows %j as %s', async (sent, value) => {
    expect(await read('most', sent)).toBe(value);
  });

  it.each(['*', '30', 30, 2.5, '50% or greater', '25, 50', true, false, ['25'], {}])(
    'refuses %j, and lists the choices',
    async (sent) => {
      const { at, message } = await refused('most', sent);
      expect(at).toBe('most');
      expect(message).toContain('"nothing"|"25"|"50"');
    },
  );
});

describe('choicesOrUnset', () => {
  it.each([[''], [' '], [','], [' , ,'], [[]], [['', ' ']], [[',']], ['[]'], [null]])(
    'takes %j for unset',
    async (blank) => {
      expect(await read('paths', blank)).toBeUndefined();
    },
  );

  it.each<[unknown, string[]]>([
    ['vet', ['vet']],
    ['VETERANS', ['vet']],
    ['vet, land', ['vet', 'land']],
    ['vet,,land,', ['vet', 'land']],
    [['vet, land'], ['vet', 'land']],
    ['vet; land', ['vet', 'land']],
    ['vet; CTAP, land;', ['vet', 'fed-transition', 'land']],
    [['vet; land'], ['vet', 'land']],
    ['["vet; land"]', ['vet', 'land']],
    ['Veterans; Career transition (CTAP, ICTAP, RPL)', ['vet', 'fed-transition']],
    [
      ['land', 'vet'],
      ['land', 'vet'],
    ],
    // One name with commas of its own, alone and among others.
    ['Career transition (CTAP, ICTAP, RPL)', ['fed-transition']],
    [
      ['vet', 'career transition (ctap, ictap, rpl)'],
      ['vet', 'fed-transition'],
    ],
    ['["Career transition (CTAP, ICTAP, RPL)", "vet"]', ['fed-transition', 'vet']],
    // Each once, under whatever name.
    [['vet', 'Veterans', ' vet ', 'VET'], ['vet']],
    ['CTAP, fed_transition', ['fed-transition']],
    ['Land and base management', ['land']],
    ['land', ['land']],
  ])('reads %j as %j', async (sent, paths) => {
    expect(await read('paths', sent)).toEqual(paths);
  });

  it.each<[unknown, string]>([
    ['astronauts', 'paths.0'],
    ['vet, astronauts', 'paths.1'],
    ['vet; astronauts', 'paths.1'],
    [';', 'paths.0'],
    [['vet', ' ; '], 'paths.1'],
    [['vet', '', 'astronauts'], 'paths.1'],
    [5, 'paths.0'],
    [[['vet']], 'paths.0'],
    [['vet', true], 'paths.1'],
  ])('refuses %j at %s, and lists the choices', async (sent, at) => {
    const refusal = await refused('paths', sent);
    expect(refusal.at).toBe(at);
    expect(refusal.message).toContain('"vet"|"fed-transition"|"land"');
  });

  it.each([true, { vet: true }])('refuses %j whole', async (sent) => {
    expect(await refused('paths', sent)).toMatchObject({ at: 'paths', code: 'invalid_type' });
  });

  it('takes 60 values, as a list or between commas, not counting blanks', async () => {
    const sixty = Array(60).fill('Veterans');
    expect(await read('paths', sixty)).toEqual(['vet']);
    expect(await read('paths', `${sixty.join(', ')}, ,`)).toEqual(['vet']);
    expect(await read('paths', [...sixty, '', null])).toEqual(['vet']);
  });

  it.each<[string, unknown]>([
    ['in a list', Array(61).fill('Veterans')],
    ['between commas', Array(61).fill('vet').join(',')],
    ['between the commas of several', Array(31).fill('vet, land')],
    ['between semicolons and commas', Array(31).fill('vet, land').join('; ')],
    ['with a stranger among them', [...Array(80).fill('vet'), 'astronauts']],
  ])('refuses more than 60, with the maximum: %s', async (_, sent) => {
    const { data } = errorIn(await call('paths', sent));
    expect(data.issues).toMatchObject([{ path: ['paths'], code: 'too_big', message: TOO_MANY }]);
  });
});

it('are advertised as the plain fields they come down to', () => {
  const { properties, required } = z.toJSONSchema(probe.input, { io: 'input' });
  expect(properties).toEqual({
    text: { type: 'string', maxLength: 12, description: 'Text.' },
    day: { type: 'string', format: 'date', pattern: expect.any(String), description: 'A day.' },
    words: { type: 'string', maxLength: 12, description: 'Words.' },
    places: {
      anyOf: [
        { type: 'string', maxLength: 12 },
        { type: 'array', items: { type: 'string', maxLength: 12 }, maxItems: 60 },
      ],
      description: 'Words, or a list of them.',
    },
    list: {
      type: 'array',
      items: { type: 'string', maxLength: 12 },
      maxItems: 60,
      description: 'A list.',
    },
    needed: { type: 'string', enum: ['pay_plans', 'grades'], description: 'A choice.' },
    sort: {
      type: 'string',
      enum: ['newest', 'closing_soon'],
      default: 'newest',
      description: 'A choice.',
    },
    // In the order given, figures too.
    most: { type: 'string', enum: ['nothing', '25', '50'], description: 'A choice.' },
    paths: {
      type: 'array',
      items: { type: 'string', enum: ['vet', 'fed-transition', 'land'] },
      maxItems: 60,
      description: 'Choices.',
    },
  });
  expect(required).toEqual(['needed']);
});
