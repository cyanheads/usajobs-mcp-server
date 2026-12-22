/**
 * @fileoverview Reads Markdown tables back the way a GitHub-flavored reader shows them.
 * @module tests/helpers/markdown-table
 */

import { expect } from 'vitest';

/** A piece of a row: an escaped character, a character reference, a line break, or one more character. */
const PIECES = /\\([!-/:-@[-`{-~])|&#(\d+);|(<br>)|(.)/gsu;

/** Stands for a blank that is part of the value, until those around it are gone. */
const BLANK = '\0';

/** The tables of a text, each a list of rows, the first of them its header. */
export function tablesIn(text: string): string[][][] {
  const tables: string[][][] = [];
  let table: string[][] | undefined;
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) {
      table = undefined;
    } else if (!table) {
      table = [cellsOf(line)];
      tables.push(table);
    } else if (!/^\|(?: --- \|)+$/.test(line)) {
      table.push(cellsOf(line));
    }
  }
  return tables;
}

/** What the cells of a row show. Fails on a character that would be read as markup. */
function cellsOf(line: string): string[] {
  const cells = [''];
  const add = (shown: string) => {
    cells[cells.length - 1] += shown;
  };
  for (const [, escaped, code, lineBreak, plain = ''] of line.matchAll(PIECES)) {
    if (escaped !== undefined) add(escaped);
    else if (code !== undefined) add(code === '32' ? BLANK : String.fromCodePoint(Number(code)));
    else if (lineBreak !== undefined) add('\n');
    else if (plain === '|') cells.push('');
    else {
      expect(plain, `a bare ${plain} in ${line}`).not.toMatch(/[*`[\]<]/);
      add(plain);
    }
  }
  // The row begins and ends with a pipe, and blanks beside one don't show.
  return cells.slice(1, -1).map((cell) => cell.replace(/^ +| +$/g, '').replaceAll(BLANK, ' '));
}
