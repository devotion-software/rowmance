/**
 * SQL that undoes one saved batch of table edits (Revert mode and "Undo last operation").
 *
 * The statements are ordered so foreign keys between the rows don't break:
 *  1. re-insert deleted rows (in reverse order: parents deleted last come back first),
 *  2. restore updated values (which may point back at those re-inserted rows),
 *  3. delete inserted rows (once nothing updated still points at them), newest first.
 */
import type { DialectInfo } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';
import { formatSqlValue, qi, tableRef } from '$lib/utils/dialect';

const IDENTITY_INSERT_OFF_PREFIX = 'SET IDENTITY_INSERT ';

export interface RevertSqlOptions {
  /**
   * Auto-increment / identity columns of the table. Re-inserting a deleted row
   * writes its original key back, which SQL Server only allows with
   * IDENTITY_INSERT on and PostgreSQL (GENERATED ALWAYS) with OVERRIDING SYSTEM VALUE.
   */
  identityColumns?: string[];
  /**
   * Changed columns an UPDATE reversal also matches on their saved (new) value,
   * so a row that has changed since the save isn't overwritten: it just isn't
   * matched (see runRevertSql's affected-row check).
   */
  matchNewValues?: string[];
}

export interface RevertSqlStatements {
  sql: string;
  /** INSERT/UPDATE/DELETE statements in `sql`; each should affect exactly one row. */
  rowStatements: number;
}

export function buildRevertSql(
  database: string,
  table: string,
  rows: RevertRowChange[],
  d: DialectInfo,
  options: RevertSqlOptions = {},
): string {
  return buildRevertStatements(database, table, rows, d, options).sql;
}

/** Same as {@link buildRevertSql}, also counting the row statements it emits. */
export function buildRevertStatements(
  database: string,
  table: string,
  rows: RevertRowChange[],
  d: DialectInfo,
  options: RevertSqlOptions = {},
): RevertSqlStatements {
  const q = (name: string) => qi(name, d);
  const v = (val: unknown) => formatSqlValue(val, d);
  const target = tableRef(database, table, d);
  const eq = ([c, val]: [string, unknown]) =>
    val === null ? `${q(c)} IS NULL` : `${q(c)} = ${v(val)}`;
  const identity = new Set(options.identityColumns ?? []);
  const matchNew = new Set(options.matchNewValues ?? []);
  // Setting a column to the value it already holds is a no-op, which MySQL
  // doesn't count as an affected row.
  const isNoOp = (prev: unknown, next: unknown) =>
    v(prev) === v(next) || (prev != null && next != null && String(prev) === String(next));
  const isSqlServer = d.explainFormat === 'sqlserver_xml';
  const isPostgres = d.explainFormat === 'postgres_json';

  const reinserts: string[] = [];
  const restores: string[] = [];
  const removals: string[] = [];
  let reinsertsIdentity = false;

  for (const row of [...rows].reverse()) {
    if (row.operation === 'delete') {
      if (row.columnChanges.length === 0) continue;
      const writesIdentity = row.columnChanges.some((c) => identity.has(c.column));
      reinsertsIdentity ||= writesIdentity;
      const cols = row.columnChanges.map((c) => q(c.column)).join(', ');
      const values = row.columnChanges.map((c) => v(c.previousValue)).join(', ');
      const overriding = writesIdentity && isPostgres ? ' OVERRIDING SYSTEM VALUE' : '';
      reinserts.push(`INSERT INTO ${target} (${cols})${overriding} VALUES (${values});`);
    } else if (row.operation === 'update') {
      const set = row.columnChanges
        .filter((c) => !isNoOp(c.previousValue, c.newValue))
        .map((c) => `${q(c.column)} = ${v(c.previousValue)}`)
        .join(', ');
      // A key column the update itself changed now holds the new value.
      const changed = new Map(row.columnChanges.map((c) => [c.column, c.newValue]));
      const keyMatch = Object.entries(row.pkValues).map(([c, val]): [string, unknown] => [
        c,
        changed.has(c) ? changed.get(c) : val,
      ]);
      const valueMatch = row.columnChanges
        .filter((c) => matchNew.has(c.column) && !(c.column in row.pkValues))
        .map((c): [string, unknown] => [c.column, c.newValue]);
      const where = [...keyMatch, ...valueMatch].map(eq).join(' AND ');
      if (set && where) restores.push(`UPDATE ${target} SET ${set} WHERE ${where};`);
    } else {
      const pkEntries = Object.entries(row.pkValues);
      const where =
        pkEntries.length > 0
          ? pkEntries.map(eq).join(' AND ')
          : row.columnChanges
              .filter((c) => c.newValue !== undefined && c.newValue !== null)
              .map((c) => `${q(c.column)} = ${v(c.newValue)}`)
              .join(' AND ');
      if (where) removals.push(`DELETE FROM ${target} WHERE ${where};`);
    }
  }

  const rowStatements = reinserts.length + restores.length + removals.length;
  if (reinsertsIdentity && isSqlServer && reinserts.length > 0) {
    // runRevertSql also turns it off again if the batch fails part-way.
    reinserts.unshift(`SET IDENTITY_INSERT ${target} ON;`);
    reinserts.push(`${IDENTITY_INSERT_OFF_PREFIX}${target} OFF;`);
  }

  return { sql: [...reinserts, ...restores, ...removals].join('\n'), rowStatements };
}

/**
 * The `SET IDENTITY_INSERT … OFF` statements in revert SQL. IDENTITY_INSERT is
 * session state that a rollback doesn't reset, so it's re-issued after a failure
 * to keep the pooled session from being left with it on.
 */
export function identityInsertOffStatements(sql: string): string[] {
  return sql
    .split('\n')
    .filter((line) => line.startsWith(IDENTITY_INSERT_OFF_PREFIX) && line.endsWith(' OFF;'));
}
