/**
 * SQL that undoes one saved batch of table edits (Revert mode).
 *
 * The statements are ordered so foreign keys between the rows don't break:
 *  1. re-insert deleted rows (in reverse order: parents deleted last come back first),
 *  2. restore updated values (which may point back at those re-inserted rows),
 *  3. delete inserted rows (once nothing updated still points at them), newest first.
 */
import type { DialectInfo } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';
import { formatSqlValue, qi, tableRef } from '$lib/utils/dialect';

export function buildRevertSql(
  database: string,
  table: string,
  rows: RevertRowChange[],
  d: DialectInfo,
): string {
  const q = (name: string) => qi(name, d);
  const v = (val: unknown) => formatSqlValue(val, d);
  const target = tableRef(database, table, d);
  const eq = ([c, val]: [string, unknown]) =>
    val === null ? `${q(c)} IS NULL` : `${q(c)} = ${v(val)}`;

  const reinserts: string[] = [];
  const restores: string[] = [];
  const removals: string[] = [];

  for (const row of [...rows].reverse()) {
    if (row.operation === 'delete') {
      const cols = row.columnChanges.map((c) => q(c.column)).join(', ');
      const values = row.columnChanges.map((c) => v(c.previousValue)).join(', ');
      if (cols) reinserts.push(`INSERT INTO ${target} (${cols}) VALUES (${values});`);
    } else if (row.operation === 'update') {
      const set = row.columnChanges.map((c) => `${q(c.column)} = ${v(c.previousValue)}`).join(', ');
      const where = Object.entries(row.pkValues).map(eq).join(' AND ');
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

  return [...reinserts, ...restores, ...removals].join('\n');
}
