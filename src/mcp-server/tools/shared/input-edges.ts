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

/** An optional field of words to look for. Text without any, such as `*`, counts as unset. */
export function wordsOrUnset<S extends z.ZodType>(schema: S) {
  return z.preprocess(
    (value) =>
      typeof value === 'string' && toWords(value).length === 0 ? undefined : trimmed(value),
    schema.optional(),
  );
}

/**
 * An optional list of text, {@link MAX_LIST_VALUES} at most. Blank and null members are dropped, an empty
 * list counts as unset, and a lone value becomes a list of one. That value is not split at commas, which
 * names can contain.
 */
export function listOrUnset<S extends z.ZodType>(item: S) {
  return z.preprocess(toList, z.array(item).max(MAX_LIST_VALUES).optional());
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

/**
 * An optional list of choices, each kept once. Unlike {@link listOrUnset} it splits text at
 * commas, unless the whole text is a name for one choice. The maximum holds before and after.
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
  const split = (member: unknown) =>
    typeof member === 'string' && find(member) === undefined ? member.split(',') : [member];
  return z.preprocess((value, issues) => {
    const list = toList(value, issues);
    const members = Array.isArray(list) ? toList(list.flatMap(split), issues) : list;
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

/**
 * Reads a list however it was sent. What is neither text nor a list goes on as it came. One that is
 * too long is refused here, before anything looks at its members; the `max()` of a field only
 * advertises it.
 */
function toList(value: unknown, issues: z.RefinementCtx): unknown {
  const isLone = typeof value === 'string' || typeof value === 'number';
  const list = isLone ? fromLoneValue(value) : value;
  if (!Array.isArray(list)) return list ?? undefined;
  const members = list
    .map((member) => trimmed(typeof member === 'number' ? String(member) : member))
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
