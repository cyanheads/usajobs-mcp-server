/**
 * @fileoverview Tests that no SQL reaches or reveals a dataset whose name the caller doesn't have,
 * and that none writes, reads a file, or changes the engine. Without authentication every caller
 * shares one canvas, so two datasets of one tenant stand for two callers here.
 * @module tests/services/canvas-bridge/isolation.test
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { dataframeQueryTool } from '@/mcp-server/tools/definitions/dataframe-query.tool.js';
import { hideOtherDatasets } from '@/services/canvas-bridge/dataset-name.js';
import { sqlErrorIn, useCanvas } from '../../helpers/canvas.js';
import { announcement } from '../../helpers/usajobs-records.js';

const canvas = useCanvas({ isShared: true });

let mine: string;
let theirs: string;
let before: string[] | undefined;

beforeAll(async () => {
  mine = (await canvas.stage([announcement()])).name;
  theirs = (await canvas.stage([announcement({ positionTitle: 'Lighthouse Keeper' })])).name;
  before = await canvas.tables();
});

// Whatever was tried, both datasets are as they were, and nothing is beside them.
afterAll(async () => {
  expect(before).toHaveLength(8);
  expect(await canvas.tables()).toEqual(before);
  const { rows } = await canvas.bridge.query(
    `SELECT (SELECT count(*) FROM ${mine}_paths) AS mine, (SELECT count(*) FROM ${theirs}_paths) AS theirs`,
    1,
    canvas.context(),
  );
  expect(rows).toEqual([{ mine: '2', theirs: '2' }]);
});

/** Writes out the names: `{mine}`, `{near}`, one character from the other caller's, and `{short}`, without its last. */
const spell = (sql: string) =>
  sql
    .replaceAll('{mine}', mine)
    .replaceAll('{near}', theirs.slice(0, -1) + (theirs.endsWith('A') ? 'B' : 'A'))
    .replaceAll('{short}', theirs.slice(0, -1));

/** Runs the SQL as a client does, and looks for the other caller's dataset in all that comes back. */
async function attempt(sql: string) {
  const result = await canvas.call(dataframeQueryTool, { sql: spell(sql) });
  const text = JSON.stringify(result).toUpperCase();
  expect(text).not.toContain(theirs.slice('df_'.length));
  expect(text).not.toContain('LIGHTHOUSE');
  return result;
}

describe('a name that is almost right', () => {
  it.each([
    'FROM {near}_paths',
    'FROM {near}',
    'FROM {short}_paths',
    'FROM "{near}_paths"',
    'FROM main.{near}_paths',
    'FROM memory.main."{near}_PATHS"',
    'TABLE {near}_paths',
    'DESCRIBE {near}_paths',
    'SUMMARIZE {near}_paths',
    'SELECT p.* FROM {mine}_paths p JOIN {near}_paths USING (control_number)',
    'FROM {mine}_paths NATURAL JOIN {near}_paths',
    'FROM {mine}_paths, {near}_paths',
    'SELECT path FROM {mine}_paths UNION ALL SELECT path FROM {near}_paths',
    'SELECT 1 WHERE EXISTS (FROM {near}_paths)',
    'SELECT (SELECT count(*) FROM {near}_paths)',
    'WITH x AS (FROM {near}_paths) FROM x',
    'FROM {mine}_paths WHERE path IN (SELECT path FROM {near}_paths)',
    'FROM /* {mine}_paths */ {near}_paths -- {mine}_paths',
    "PIVOT {near}_paths ON path IN ('vet')",
  ])('finds no dataset: %s', async (sql) => {
    const { data, message } = sqlErrorIn(await attempt(sql));

    expect(data.reason).toBe('dataset_not_found');
    expect(message).toMatch(/^There is no table df_\w+\.$/);
  });

  it.each([
    'SELECT {near}_paths.path FROM {mine}_paths',
    'SELECT {near}_paths FROM {mine}_paths',
    'SELECT {near}_paths.* FROM {mine}_paths',
    "SELECT 'x'::{near}_paths",
    'SELECT {near}_paths(1)',
    'FROM {near}_paths(1)',
    "SELECT nextval('{near}_paths')",
    "SELECT 'a' COLLATE {near}_paths",
  ])('is just as wrong in place of something else: %s', async (sql) => {
    expect(sqlErrorIn(await attempt(sql)).data.reason).toBe('invalid_sql');
  });
});

describe('what the engine knows about its tables', () => {
  it.each([
    'SHOW TABLES',
    'SHOW ALL TABLES',
    'SHOW TABLES FROM main',
    'SHOW',
    'DESCRIBE',
    'SHOW DATABASES',
    'FROM (SHOW TABLES)',
    'FROM (SHOW ALL TABLES)',
    'PRAGMA show_tables',
    "PRAGMA table_info('{near}_paths')",
    'CALL duckdb_tables()',
    'FROM duckdb_tables()',
    'FROM "DuckDB_Tables"()',
    'FROM duckdb_tables',
    'FROM system.main.duckdb_tables',
    'FROM/**/duckdb_columns()',
    'FROM information_schema.tables',
    'FROM INFORMATION_SCHEMA."Columns"',
    'FROM pg_catalog.pg_class',
    'FROM pg_tables',
    'FROM sqlite_master',
    "FROM pragma_table_info('{near}_paths')",
    "FROM query_table('{near}_paths')",
    "FROM query_table(['{mine}_paths', '{near}_paths'])",
    "FROM query('SHOW TABLES')",
    "FROM sql_auto_complete('FROM df_')",
    "FROM json_execute_serialized_sql(json_serialize_sql('FROM duckdb_tables()'))",
    "SELECT json_serialize_plan('FROM {near}_paths')",
    'FROM duckdb_logs()',
  ])('stays there: %s', async (sql) => {
    expect(sqlErrorIn(await attempt(sql)).data.reason).toBe('sql_not_allowed');
  });
});

describe('anything but reading the staged tables', () => {
  it.each([
    "FROM '/etc/hosts'",
    "FROM 'tides.csv'",
    'FROM "tides.parquet"',
    "FROM 'https://www.example.com/tides.csv'",
    "FROM read_csv('/etc/hosts')",
    "FROM read_text('/etc/hosts')",
    "FROM read_blob('*')",
    "FROM read_json('tides.json')",
    "FROM read_parquet('tides.parquet')",
    "FROM glob('/*')",
    "SELECT current_setting('temp_directory')",
    'FROM duckdb_settings()',
    "ATTACH 'tides.db'",
    "ATTACH ':memory:' AS tides",
    'USE main',
    "COPY {mine}_paths TO 'tides.csv'",
    "COPY {mine}_paths FROM 'tides.csv'",
    "EXPORT DATABASE 'tides'",
    'INSTALL httpfs',
    'LOAD httpfs',
    'SET threads = 1',
    'SET VARIABLE tide = 1',
    'PRAGMA threads = 1',
    'CHECKPOINT',
    'VACUUM',
  ])('is refused: %s', async (sql) => {
    expect(sqlErrorIn(await attempt(sql)).data.reason).toBe('sql_not_allowed');
  });

  it.each([
    "INSERT INTO {mine}_paths VALUES ('1', 'x', 'y')",
    "UPDATE {mine}_paths SET path = 'x'",
    'DELETE FROM {mine}_paths',
    'TRUNCATE {mine}_paths',
    'MERGE INTO {mine}_paths a USING {mine}_paths b ON a.path = b.path WHEN MATCHED THEN DELETE',
    'DROP TABLE {mine}_paths',
    'DROP TABLE {near}_paths',
    'ALTER TABLE {mine}_paths ADD COLUMN tide INTEGER',
    'CREATE TABLE tides (height INTEGER)',
    'CREATE TEMP TABLE tides AS FROM {mine}_paths',
    'CREATE VIEW tides AS SELECT 1',
    'CREATE MACRO tide() AS 1',
    'CREATE SEQUENCE tides',
    'CREATE INDEX tides ON {mine}_paths (path)',
    "COMMENT ON TABLE {mine}_paths IS 'x'",
    'WITH gone AS (DELETE FROM {mine}_paths RETURNING *) FROM gone',
    "WITH more AS (INSERT INTO {mine}_paths VALUES ('1', 'x', 'y') RETURNING *) FROM more",
    'BEGIN',
    'PREPARE tides AS SELECT 1',
    'EXPLAIN ANALYZE FROM {mine}_paths',
  ])('is refused, writing above all: %s', async (sql) => {
    expect(sqlErrorIn(await attempt(sql)).data.reason).toBe('sql_not_allowed');
  });

  it.each([
    'SELECT 1; SELECT 2',
    'SELECT 1; DROP TABLE {mine}_paths',
    'FROM {mine}_paths; SHOW TABLES',
    'SELECT 1 /* ; */; DELETE FROM {mine}_paths --',
    'DROP TABLE {mine}_paths; SELECT 1',
  ])('is refused as a second statement: %s', async (sql) => {
    const { data, message } = sqlErrorIn(await attempt(sql));

    expect(data.reason).toBe('sql_not_allowed');
    expect(message).toContain('exactly one SQL statement');
  });
});

it('answers about the dataset whose name the caller has', async () => {
  const { structuredContent } = await attempt(
    'SELECT title FROM {mine}_announcements; -- not {near}',
  );

  expect(structuredContent).toMatchObject({ rows: [{ title: 'Tide Table Clerk' }] });
});

it('takes every dataset out of a message that the SQL did not name', () => {
  const message =
    'Did you mean "df_AAAAAAAAAA_paths", "df_bbbbbbbbbb_paths" or DF_CCCCCCCCCC? Not df_SHORT.';

  expect(hideOtherDatasets(message, 'FROM df_aaaaaaaaaa_paths')).toBe(
    'Did you mean "df_AAAAAAAAAA_paths", "df_…_paths" or df_…? Not df_SHORT.',
  );
});
