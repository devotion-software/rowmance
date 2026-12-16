/**
 * Checks for "Undo last operation" on edits saved from a query's results grid,
 * which (unlike the table view) may show a join, aliases or only some columns.
 */
import type { ColumnInfo } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';
import { resultColumnSources } from '$lib/utils/resultColumnSources';
import type { UndoColumnInfo } from '$lib/utils/undoOperation';

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Whether the query reads only `table` and every result column is one of its
 * columns under its own name, so the grid's rows and column names are the
 * table's (no join, alias, expression or duplicate name).
 */
export function isSingleTableResult(
  sql: string,
  resultColumns: string[],
  database: string | null,
  table: string,
): boolean {
  if (resultColumns.length === 0) return false;
  const text = sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
  const from = text.match(
    /\bfrom\b([\s\S]*?)(?:\bwhere\b|\bgroup\s+by\b|\border\s+by\b|\bhaving\b|\blimit\b|\boffset\b|\bfetch\b|$)/i,
  );
  if (!from || /,|\(|\bjoin\b/i.test(from[1])) return false;
  const sources = resultColumnSources(sql, resultColumns);
  return resultColumns.every((name) => {
    const src = sources.get(name);
    if (!src || src.column !== name || !same(src.table, table)) return false;
    return src.database === null || (database !== null && same(src.database, database));
  });
}

/**
 * The result columns with the table's metadata (keys, types, nullability),
 * which query results don't carry; null when a column isn't the table's.
 */
export function resultUndoColumns(
  resultColumns: string[],
  tableColumns: ColumnInfo[],
): UndoColumnInfo[] | null {
  const out: UndoColumnInfo[] = [];
  for (const name of resultColumns) {
    const col =
      tableColumns.find((c) => c.name === name) ?? tableColumns.find((c) => same(c.name, name));
    if (!col) return null;
    out.push({
      name,
      dataType: col.dataType,
      nullable: col.nullable,
      isPrimaryKey: col.isPrimaryKey,
      isAutoIncrement: col.isAutoIncrement,
    });
  }
  return out;
}

/**
 * Why deleted rows can't be restored when the results hold only some of the
 * table's columns: re-inserting them would lose the others.
 */
export function partialColumnsReason(
  rows: RevertRowChange[],
  resultColumns: string[],
  tableColumns: ColumnInfo[],
  table: string,
): string | null {
  if (!rows.some((r) => r.operation === 'delete')) return null;
  const missing = tableColumns.find((c) => !resultColumns.some((name) => same(name, c.name)));
  if (!missing) return null;
  return `The results don't include every column of ${table} (e.g. "${missing.name}"), so the deleted rows can't be restored in full.`;
}
