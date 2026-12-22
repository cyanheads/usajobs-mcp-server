/**
 * @fileoverview The names of datasets. Without authentication every caller shares one canvas, so
 * a name is all that stands between one caller's tables and another's: it can't be guessed, and
 * nothing may reveal one the caller didn't bring.
 * @module services/canvas-bridge/dataset-name
 */

import { idGenerator } from '@cyanheads/mcp-ts-core/utils';
import { DATASET_TABLES } from './dataset-tables.js';

const CHARACTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
/** About 3.7 × 10¹⁵ names. */
const LENGTH = 10;

const SUFFIXES = DATASET_TABLES.map(({ suffix }) => suffix).join('|');
const DATASET_OR_TABLE = new RegExp(`^df_([A-Z0-9]{${LENGTH}})(?:_(?:${SUFFIXES}))?$`, 'i');
const ANY_DATASET = new RegExp(`df_[A-Z0-9]{${LENGTH}}`, 'gi');

/** A name no caller has seen, from a cryptographic random source. */
export function newDatasetName(): string {
  return `df_${idGenerator.generateRandomString(LENGTH, CHARACTERS)}`;
}

/** The dataset that a text names, by its own name or one of its tables', in any case. */
export function toDatasetName(text: string): string | undefined {
  const id = DATASET_OR_TABLE.exec(text.trim())?.[1];
  return id === undefined ? undefined : `df_${id.toUpperCase()}`;
}

/** Whether the SQL names the dataset. The engine ignores the case of a name. */
export function namesDataset(sql: string, name: string): boolean {
  return sql.toUpperCase().includes(name.toUpperCase());
}

/** The message without any dataset the SQL didn't name. The engine likes to suggest names that look alike. */
export function hideOtherDatasets(message: string, sql: string): string {
  return message.replace(ANY_DATASET, (name) => (namesDataset(sql, name) ? name : 'df_…'));
}
