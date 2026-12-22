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
  choicesOrUnset,
  listOrUnset,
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
    list: listOrUnset(name).describe('A list.'),
    needed: choice(['pay_plans', 'grades'], [['plans', 'pay_plans']]).describe('A choice.'),
    sort: choiceOrDefault(['newest', 'closing_soon'], 'newest', [
      ['soonest', 'closing_soon'],
    ]).describe('A choice.'),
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
  it.each(['', '  ', '*', '***', ' - / - ', '"', '\u2019', '[]', null])(
    'takes %j for unset',
    async (wordless) => {
      expect(await read('words', wordless)).toBeUndefined();
    },
  );

  it.each([
    [' tide ', 'tide'],
    ['tide*', 'tide*'],
    ['&', '&'],
    ['7', '7'],
    [2210, '2210'],
    ['é', 'é'],
  ])('reads %j as %j', async (sent, words) => {
    expect(await read('words', sent)).toBe(words);
  });

  it('refuses what is too long or no text', async () => {
    expect(await refused('words', 'tide'.repeat(4))).toMatchObject({ code: 'too_big' });
    expect(await refused('words', ['tide'])).toMatchObject({ at: 'words', code: 'invalid_type' });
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
  });

  it.each<[string, unknown]>([
    ['different ones', values(61)],
    ['one over and over', Array(61).fill('tide')],
    ['a list in JSON', JSON.stringify(values(61))],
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
    paths: {
      type: 'array',
      items: { type: 'string', enum: ['vet', 'fed-transition', 'land'] },
      maxItems: 60,
      description: 'Choices.',
    },
  });
  expect(required).toEqual(['needed']);
});
