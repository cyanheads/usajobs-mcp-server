/**
 * @fileoverview Reads the Markdown of an announcement row back the way a CommonMark reader shows
 * it: a linked title, then list items of labeled values.
 * @module tests/helpers/announcement-markdown
 */

import { expect } from 'vitest';

/** A piece of running text: an escaped sign, a character reference, or one more character. */
const PIECES = /\\([!-/:-@[-`{-~])|&#(\d+);|(.)/gsu;

/** What a reader takes for markup when nothing escapes it. */
const MARKUP = /[*`[\]~]|<[A-Za-z/!?]|&#?\w+;|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/u;

export interface ReadRow {
  /** One record of values by label for each list item. */
  readonly facts: readonly Readonly<Record<string, string>>[];
  readonly title: string;
  readonly url: string;
}

/** What a rendered row shows. Fails on anything that is not a title or a labeled value. */
export function readRow(markdown: string): ReadRow {
  const [heading = '', ...items] = markdown.split('\n');
  const [, title, url] = /^### \[(.*)\]\(<([^<>\\]*)>\)$/u.exec(heading) ?? [];
  if (title === undefined || url === undefined) return expect.fail(`no linked title: ${heading}`);
  return { title: readValues(title).join(' | '), url, facts: items.map(readItem) };
}

/** The labeled values of one list item. A label comes once, and holds nothing to escape. */
function readItem(line: string): Record<string, string> {
  expect(line).toMatch(/^- /);
  const facts: Record<string, string> = {};
  for (const fact of readValues(line.slice(2))) {
    const [, label, value] = /^([^:]+): (.*)$/su.exec(fact) ?? [];
    if (label === undefined || value === undefined) return expect.fail(`no label: ${fact}`);
    expect(facts, line).not.toHaveProperty([label]);
    facts[label] = value;
  }
  return facts;
}

/** The text between the bare pipes of a line, without its escapes. */
function readValues(line: string): string[] {
  // What an escape stands for is no markup, and neither is it a letter beside an underscore.
  const bare = line.replace(/\\[!-/:-@[-`{-~]|&#\d+;/g, ' ');
  expect(bare, 'markup that nothing escapes').not.toMatch(MARKUP);
  const values = [''];
  for (const [, escaped, code, plain = ''] of line.matchAll(PIECES)) {
    if (plain === '|') values.push('');
    else values[values.length - 1] += escaped ?? (code ? String.fromCodePoint(+code) : plain);
  }
  // The blanks that set the pipes off.
  return values.map((value, index) =>
    value.slice(index > 0 ? 1 : 0, index < values.length - 1 ? -1 : undefined),
  );
}
