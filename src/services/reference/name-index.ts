/**
 * @fileoverview The entries of a code list by their acronyms and names, each in the form that
 * input is compared in. Made once for each list, so that finding an entry reads none of the others.
 * @module services/reference/name-index
 */

import { toWords } from '../announcements/word-match.js';
import type { CodeEntry } from './code-lists.js';

/** Entries by what they go by. Those that share it are in list order. */
type Holders = ReadonlyMap<string, readonly CodeEntry[]>;

/** What a list's active entries go by, or its retired ones. */
export interface Names {
  /** In lowercase. */
  readonly acronyms: Holders;
  /** The words of each name, with a space between them. */
  readonly names: Holders;
  /** The same after {@link withoutPrefix}. */
  readonly shortNames: Holders;
}

export interface NameIndex {
  readonly active: Names;
  readonly retired: Names;
}

export function indexNames(entries: readonly CodeEntry[]): NameIndex {
  return {
    active: namesOf(entries.filter(({ active }) => active)),
    retired: namesOf(entries.filter(({ active }) => !active)),
  };
}

/** Drops what people add to an agency's name or leave off it: "the", "US", "Department of". */
export function withoutPrefix(name: string): string {
  return name.replace(
    /^(?:the )?(?:(?:us|united states) )?(?:(?:department|dept) of (?:the )?)?/,
    '',
  );
}

function namesOf(entries: readonly CodeEntry[]): Names {
  const acronyms = new Map<string, CodeEntry[]>();
  const names = new Map<string, CodeEntry[]>();
  const shortNames = new Map<string, CodeEntry[]>();
  for (const entry of entries) {
    const name = toWords(entry.label).join(' ');
    add(names, name, entry);
    add(shortNames, withoutPrefix(name), entry);
    if (entry.acronym !== undefined) add(acronyms, entry.acronym.toLowerCase(), entry);
  }
  return { acronyms, names, shortNames };
}

function add(holders: Map<string, CodeEntry[]>, name: string, entry: CodeEntry): void {
  const others = holders.get(name);
  if (others) others.push(entry);
  else holders.set(name, [entry]);
}
