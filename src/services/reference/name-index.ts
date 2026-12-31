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
  /** Alternate department names accepted on input only. */
  readonly departmentAliases: Holders;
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
  return departmentName(name).replace(/^(?:department|dept) of (?:the )?/, '');
}

/** Keep "Department" in alternate spellings so that "War" alone never resolves to Defense. */
export function departmentName(name: string): string {
  return name.replace(/^(?:the )?(?:(?:us|united states) )?/, '');
}

function namesOf(entries: readonly CodeEntry[]): Names {
  const acronyms = new Map<string, CodeEntry[]>();
  const departmentAliases = new Map<string, CodeEntry[]>();
  const names = new Map<string, CodeEntry[]>();
  const shortNames = new Map<string, CodeEntry[]>();
  for (const entry of entries) {
    const name = toWords(entry.label).join(' ');
    add(names, name, entry);
    add(shortNames, withoutPrefix(name), entry);
    // The four-character Department of War Education Activity shares the prefix.
    if (entry.code.length === 2 && name.startsWith('department of ')) {
      const short = withoutPrefix(name);
      add(departmentAliases, `${short} department`, entry);
      add(departmentAliases, `${short} dept`, entry);
      if (entry.code === 'DD') {
        for (const alias of [
          'department of war',
          'dept of war',
          'war department',
          'war dept',
          'dow',
        ]) {
          add(departmentAliases, alias, entry);
        }
      }
    }
    if (entry.acronym !== undefined) add(acronyms, entry.acronym.toLowerCase(), entry);
  }
  return { acronyms, departmentAliases, names, shortNames };
}

function add(holders: Map<string, CodeEntry[]>, name: string, entry: CodeEntry): void {
  const others = holders.get(name);
  if (others) others.push(entry);
  else holders.set(name, [entry]);
}
