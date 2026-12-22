/**
 * @fileoverview What a row needs from the code lists: a name for a code, if one is at hand.
 * @module services/reference/code-names
 */

/** Names for codes, when the lists are loaded. Never waits. `CodeLists` implements it. */
export interface CodeNames {
  agency(code: string): string | undefined;
  /** The acronym of an agency or department, by its code. */
  agencyAcronym(code: string): string | undefined;
  series(code: string): string | undefined;
}
