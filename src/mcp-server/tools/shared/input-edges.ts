/**
 * @fileoverview Input fields that accept the forms callers really send: a blank for "not set",
 * one value where a list belongs, a list written as text, and a choice under another name. Each
 * tidies the value and hands it to an ordinary validator, so the advertised schema stays plain.
 *
 * Don't wrap a number or a boolean in these. The framework repairs `"50"` and `"true"` itself,
 * and can't do it for a preprocessed field.
 * @module mcp-server/tools/shared/input-edges
 */

import { z } from '@cyanheads/mcp-ts-core';
import { toWords } from '../../../services/announcements/word-match.js';

/** The most values of one list. Every state and territory fits, and one call stays short. */
export const MAX_LIST_VALUES = 60;

/** Other names for choices, as `[name, choice]`. Case, spaces, hyphens, and underscores don't matter. */
export type ChoiceAliases = readonly (readonly [string, string])[];

/** An optional text field. Text is trimmed, and blank text and null count as unset. */
export function blankAsUnset<S extends z.ZodType>(schema: S) {
  return z.preprocess(trimmed, schema.optional());
}

/**
 * What stands for no value in a field of words: `*` or `-` alone, an empty value in quotes or
 * brackets, and characters that show nothing.
 */
const NO_VALUE = /^(?:[*-]|""|''|\[\]|[\s\p{Cc}\p{Cf}]*)$/u;

const isNoValue = (value: unknown) => typeof value === 'string' && NO_VALUE.test(value.trim());

const isWordless = (value: unknown) => typeof value === 'string' && toWords(value).length === 0;

/**
 * Refuses text that has something in it but no word, such as `***`. It would compare with
 * nothing, and to leave it out would answer another question. A refinement and not a pattern, to
 * keep the advertised schema plain.
 */
const withWords = (schema: z.ZodString) =>
  schema.refine(
    (text) => !isWordless(text),
    'There is no letter or digit here to look for. Give a word, or leave this out to search without it.',
  );

/** An optional field of words to look for. */
export function wordsOrUnset(schema: z.ZodString) {
  return z.preprocess(
    (value) => (isNoValue(value) ? undefined : trimmed(value)),
    withWords(schema).optional(),
  );
}

/**
 * An optional field that takes one text of words to look for or a list of them, read as
 * {@link listOrUnset} reads a list. Repeats are dropped. One text comes out as text and several as
 * a list, however they were sent, so that the same search is always the same query.
 *
 * In one text, a part without words is punctuation beside the words (`Seattle; -`) and is dropped.
 * In a list it was sent as a value of its own, and is refused.
 */
export function wordsOrListOrUnset(schema: z.ZodString) {
  const text = withWords(schema);
  return z.preprocess((value, issues) => {
    const list = toList(value, issues);
    if (!Array.isArray(list)) return list;
    if (list.every(isNoValue)) return;
    const worded = typeof value === 'string' ? list.filter((part) => !isWordless(part)) : list;
    const texts = [...new Set(worded.length > 0 ? worded : list)];
    const [first] = texts;
    return texts.length === 1 && typeof first === 'string' ? first : texts;
  }, z.union([text, z.array(text).max(MAX_LIST_VALUES)]).optional());
}

/**
 * An optional list of text, {@link MAX_LIST_VALUES} at most. Blank and null members are dropped, an empty
 * list counts as unset, and a lone value becomes a list of one. Text is split at semicolons, which
 * lists are printed with, and not at commas, which names can contain. Text of semicolons alone stays
 * as it is, for the field to refuse: something was sent, and leaving it out would answer without it.
 */
export function listOrUnset<S extends z.ZodType>(item: S) {
  return z.preprocess(
    (value, issues) => toList(value, issues),
    z.array(item).max(MAX_LIST_VALUES).optional(),
  );
}

/** A required choice from a fixed set, by any of its names. */
export function choice<const T extends string>(choices: readonly T[], aliases: ChoiceAliases = []) {
  const find = choiceFinder(choices, aliases);
  // Anything unfamiliar goes on as it came, and the validator's message lists the choices.
  return z.preprocess((value) => find(value) ?? value, z.enum(choices));
}

/** A choice that is `fallback` when it is missing or blank. */
export function choiceOrDefault<const T extends string>(
  choices: readonly T[],
  fallback: NoInfer<T>,
  aliases: ChoiceAliases = [],
) {
  const find = choiceFinder(choices, aliases);
  // The default sits inside, where it catches a blank and still shows in the advertised schema.
  return z.preprocess(
    (value) => find(value) ?? trimmed(value),
    z.enum(choices).default(() => fallback),
  );
}

/** An optional choice. A number counts as its digits, for choices that are figures. */
export function choiceOrUnset<const T extends string>(
  choices: readonly T[],
  aliases: ChoiceAliases = [],
) {
  const find = choiceFinder(choices, aliases);
  return z.preprocess((value) => {
    const name = typeof value === 'number' ? String(value) : value;
    return find(name) ?? trimmed(name);
    // An enum is an object inside, which puts figures in front of the choices listed before them.
  }, z.literal(choices).optional());
}

/**
 * An optional list of choices, each kept once. It splits text at commas too, which
 * {@link listOrUnset} doesn't, except in a name for one choice.
 *
 * @param refusals - What to say of values that callers meet elsewhere but can't choose here. The
 * others are refused with the list of choices.
 */
export function choicesOrUnset<const T extends string>(
  choices: readonly T[],
  aliases: ChoiceAliases = [],
  refusals: ReadonlyMap<unknown, string> = new Map(),
) {
  const find = choiceFinder(choices, aliases);
  const member = z.enum(choices, { error: ({ input }) => refusals.get(input) });
  const split = (text: string) =>
    splitPrinted(text).flatMap((part) => (find(part) === undefined ? part.split(',') : [part]));
  return z.preprocess((value, issues) => {
    const members = toList(value, issues, split);
    return Array.isArray(members)
      ? [...new Set(members.map((member) => find(member) ?? member))]
      : members;
  }, z.array(member).max(MAX_LIST_VALUES).optional());
}

function trimmed(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() || undefined : (value ?? undefined);
}

/** Finds the choice a name stands for, comparing names as words. */
function choiceFinder(choices: readonly string[], aliases: ChoiceAliases) {
  const key = (name: string) => toWords(name).join('-');
  const byName = new Map(aliases.map(([name, value]) => [key(name), value]));
  for (const name of choices) byName.set(key(name), name);
  return (value: unknown) => (typeof value === 'string' ? byName.get(key(value)) : undefined);
}

/** Takes a list apart as responses print it: `2210 Information Technology Management; 0610 Nurse`. */
function splitPrinted(text: string): string[] {
  const parts = text.split(';');
  return parts.some((part) => part.trim()) ? parts : [text];
}

/**
 * Reads a list however it was sent, with `split` for each text in it. What is neither text nor a
 * list goes on as it came. One that is too long once it is split is refused here, before anything
 * looks at what its members say; the `max()` of a field only advertises it.
 */
function toList(value: unknown, issues: z.RefinementCtx, split = splitPrinted): unknown {
  const isLone = typeof value === 'string' || typeof value === 'number';
  const list = isLone ? fromLoneValue(value) : value;
  if (!Array.isArray(list)) return list ?? undefined;
  const members = list
    .flatMap((member) => {
      const one: unknown = typeof member === 'number' ? String(member) : member;
      return typeof one === 'string' ? split(one) : [one];
    })
    .map(trimmed)
    .filter((member) => member !== undefined);
  if (members.length > MAX_LIST_VALUES) {
    issues.addIssue({
      code: 'too_big',
      origin: 'array',
      maximum: MAX_LIST_VALUES,
      input: members,
      message: `A list takes at most ${MAX_LIST_VALUES} values. Make a separate call for the rest.`,
    });
    return z.NEVER;
  }
  return members.length > 0 ? members : undefined;
}

/** A list of one, or the list that the text spells in JSON. */
function fromLoneValue(value: string | number): unknown {
  if (typeof value === 'string' && value.trimStart().startsWith('[')) {
    try {
      return JSON.parse(value);
    } catch {
      // Not JSON after all, so it stands for itself.
    }
  }
  return [value];
}
