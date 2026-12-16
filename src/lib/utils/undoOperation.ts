/**
 * Pure helpers for "Undo last operation": pick the key that targets the changed
 * rows, check every row can be targeted by it, describe the operation, and build
 * the reversing SQL (via buildRevertSql, shared with Revert mode).
 */
import type { DialectInfo } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';
import { buildRevertStatements, type RevertSqlStatements } from '$lib/utils/revertSql';

export interface UndoColumnInfo {
  name: string;
  dataType?: string;
  nullable?: boolean;
  isPrimaryKey?: boolean;
  isAutoIncrement?: boolean;
}

export interface UniqueIndexLike {
  columns: string[];
  unique: boolean;
}

/**
 * The primary key columns; else the columns of a unique index (preferring one
 * whose columns are all NOT NULL, then the fewest columns); else none.
 *
 * Every column of the index is used: one column of a composite unique index
 * isn't unique on its own. The index metadata can't tell partial (WHERE) or
 * expression indexes apart, so runRevertSql's affected-row check is what stops
 * such a key from changing more rows than it should.
 */
export function undoKeyColumns(
  columns: UndoColumnInfo[],
  indexes: UniqueIndexLike[] = [],
): string[] {
  const pk = columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
  if (pk.length > 0) return pk;
  const byName = new Map(columns.map((c) => [c.name, c]));
  const hasNullable = (idx: UniqueIndexLike) =>
    idx.columns.some((col) => byName.get(col)?.nullable !== false);
  const candidates = indexes
    .filter((idx) => idx.unique && idx.columns.length > 0)
    .filter((idx) => idx.columns.every((col) => byName.has(col)))
    .sort(
      (a, b) =>
        Number(hasNullable(a)) - Number(hasNullable(b)) || a.columns.length - b.columns.length,
    );
  return candidates.length > 0 ? [...candidates[0].columns] : [];
}

const BINARY_TYPE =
  /\b(bytea|blob|tinyblob|mediumblob|longblob|binary|varbinary|image|raw|bfile)\b/i;

/**
 * Binary column types. The grid can't hold their values faithfully (SQLite BLOBs
 * arrive as NULL, MySQL binary as hex text), so writing them back would corrupt them.
 */
export function isBinaryType(dataType: string | null | undefined): boolean {
  return !!dataType && BINARY_TYPE.test(dataType);
}

const UNMATCHABLE_TYPE =
  /\b(float\d*|real|double|binary_float|binary_double|json|jsonb|xml|clob|nclob|long|geometry|geography|point|line|lseg|box|path|polygon|circle|linestring|multipoint|multilinestring|multipolygon|geometrycollection|hierarchyid|sql_variant)\b|\[\]|^array\b/i;

/**
 * Whether `column = <value as the grid saved it>` reliably matches the stored
 * value: not for approximate numbers, JSON, XML, LOBs, spatial types or arrays,
 * which compare inexactly or not at all.
 */
export function canMatchSavedValue(dataType: string | null | undefined, d: DialectInfo): boolean {
  if (!dataType) return true;
  if (UNMATCHABLE_TYPE.test(dataType) || isBinaryType(dataType)) return false;
  // SQL Server can't compare its legacy text types with =.
  if (d.explainFormat === 'sqlserver_xml' && /\b(n?text)\b/i.test(dataType)) return false;
  return true;
}

/** The single auto-increment key column whose generated values can be looked up after an insert. */
export function generatedKeyColumn(columns: UndoColumnInfo[], keyColumns: string[]): string | null {
  if (keyColumns.length !== 1) return null;
  const col = columns.find((c) => c.name === keyColumns[0]);
  return col?.isAutoIncrement ? col.name : null;
}

/**
 * Inserted rows that gave the generated key column an explicit NULL: the
 * database generated their key, so it's left for {@link fillGeneratedKeys}.
 */
export function markNullGeneratedKeys(
  rows: RevertRowChange[],
  keyColumn: string,
): RevertRowChange[] {
  return rows.map((r) => {
    if (r.operation !== 'insert') return r;
    const change = r.columnChanges.find((c) => c.column === keyColumn);
    if (!change || change.newValue !== null) return r;
    return {
      ...r,
      pkValues: { ...r.pkValues, [keyColumn]: undefined },
      columnChanges: r.columnChanges.filter((c) => c !== change),
    };
  });
}

const NO_KEY_REASON =
  "This table has no primary key or unique index, so the changed rows can't be targeted safely.";

/** The binary column the undo would have to write back (or match on), if any. */
function binaryColumnWritten(
  rows: RevertRowChange[],
  keyColumns: string[],
  columns: UndoColumnInfo[],
): string | null {
  const binary = new Set(columns.filter((c) => isBinaryType(c.dataType)).map((c) => c.name));
  if (binary.size === 0) return null;
  const key = keyColumns.find((k) => binary.has(k));
  if (key) return key;
  for (const row of rows) {
    // Re-inserting a deleted row writes every column; restoring an update, the changed ones.
    if (row.operation === 'insert') continue;
    const hit = row.columnChanges.find((c) => binary.has(c.column));
    if (hit) return hit.column;
  }
  return null;
}

function keyValue(row: RevertRowChange, key: string): unknown {
  if (row.operation === 'delete') {
    return row.columnChanges.find((c) => c.column === key)?.previousValue;
  }
  if (row.operation === 'insert') {
    return key in row.pkValues
      ? row.pkValues[key]
      : row.columnChanges.find((c) => c.column === key)?.newValue;
  }
  return row.pkValues[key];
}

/**
 * Re-keys the captured rows to `keyColumns` (so a table without a primary key is
 * targeted by its unique column rather than by every column value).
 * Inserted rows whose key was generated by the database are left with an
 * undefined key value for {@link fillGeneratedKeys} to complete.
 */
export function prepareUndoRows(
  rows: RevertRowChange[],
  keyColumns: string[],
  columns: UndoColumnInfo[] = [],
): { rows: RevertRowChange[]; blockedReason: string | null } {
  if (keyColumns.length === 0) return { rows, blockedReason: NO_KEY_REASON };
  const binary = binaryColumnWritten(rows, keyColumns, columns);
  if (binary !== null) {
    return {
      rows,
      blockedReason: `Column "${binary}" holds binary data, which the grid can't read back exactly, so writing it back could corrupt it.`,
    };
  }
  const out: RevertRowChange[] = [];
  for (const row of rows) {
    const pkValues: Record<string, unknown> = {};
    for (const key of keyColumns) {
      const val = keyValue(row, key);
      if (val === null) {
        return {
          rows,
          blockedReason: `A changed row has no value in key column "${key}", so it can't be targeted safely.`,
        };
      }
      if (val === undefined && row.operation !== 'insert') {
        return { rows, blockedReason: NO_KEY_REASON };
      }
      pkValues[key] = val;
    }
    out.push({ ...row, pkValues });
  }
  return { rows: out, blockedReason: missingKeyCount(out) > 0 ? MISSING_KEY_REASON : null };
}

export const MISSING_KEY_REASON =
  "The keys the database generated for the inserted rows couldn't be determined, so they can't be removed safely.";

/** Inserted rows whose key value the database generated (and we haven't looked up yet). */
export function missingKeyCount(rows: RevertRowChange[]): number {
  return rows.filter(
    (r) => r.operation === 'insert' && Object.values(r.pkValues).some((v) => v === undefined),
  ).length;
}

/**
 * Assigns generated key values, in insertion order, to the inserted rows missing
 * one. Returns null unless there's exactly one value per such row.
 */
export function fillGeneratedKeys(
  rows: RevertRowChange[],
  keyColumn: string,
  generated: unknown[],
): RevertRowChange[] | null {
  if (generated.length !== missingKeyCount(rows)) return null;
  let i = 0;
  return rows.map((r) => {
    if (r.operation !== 'insert' || r.pkValues[keyColumn] !== undefined) return r;
    return { ...r, pkValues: { ...r.pkValues, [keyColumn]: generated[i++] } };
  });
}

/** Number-like key values come back from some drivers as strings; compare them as numbers. */
export function normalizeKeyValue(val: unknown): unknown {
  if (typeof val === 'string' && /^-?\d+$/.test(val)) {
    const n = Number(val);
    if (Number.isSafeInteger(n)) return n;
  }
  return val;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** e.g. "delete of 2 rows from orders" or "1 update, 2 inserts in orders". */
export function describeOperation(table: string, rows: RevertRowChange[]): string {
  const counts = { update: 0, insert: 0, delete: 0 };
  for (const r of rows) counts[r.operation]++;
  const kinds = (['update', 'insert', 'delete'] as const).filter((k) => counts[k] > 0);
  if (kinds.length === 1) {
    const kind = kinds[0];
    const prep = kind === 'delete' ? 'from' : kind === 'insert' ? 'into' : 'in';
    return `${kind} of ${plural(counts[kind], 'row')} ${prep} ${table}`;
  }
  return `${kinds.map((k) => plural(counts[k], k)).join(', ')} in ${table}`;
}

/**
 * The SQL that reverses `rows` (already passed through prepareUndoRows), and how
 * many row statements it holds (each should affect exactly one row).
 *
 * Restored updates also match the values the save wrote, so a row changed since
 * then isn't overwritten; it goes unmatched and the affected-row check fails.
 */
export function buildUndoSql(
  database: string,
  table: string,
  rows: RevertRowChange[],
  d: DialectInfo,
  identityColumns: string[] = [],
  columns: UndoColumnInfo[] = [],
): RevertSqlStatements {
  const types = new Map(columns.map((c) => [c.name, c.dataType]));
  const updated = rows.flatMap((r) =>
    r.operation === 'update' ? r.columnChanges.map((c) => c.column) : [],
  );
  const matchNewValues = [...new Set(updated)].filter((col) =>
    canMatchSavedValue(types.get(col), d),
  );
  return buildRevertStatements(database, table, rows, d, { identityColumns, matchNewValues });
}

/**
 * The same change seen from the other side: undoing an insert is a delete, etc.
 * Used to record an undo in Revert mode, whose revert SQL re-applies the original.
 */
export function invertRows(rows: RevertRowChange[]): RevertRowChange[] {
  return rows.map((r) => {
    const swapped = r.columnChanges.map((c) => ({
      column: c.column,
      previousValue: c.newValue,
      newValue: c.previousValue,
    }));
    if (r.operation === 'update') {
      // The inverse update targets the row by its key after the undo, i.e. the original values.
      const changed = new Map(r.columnChanges.map((c) => [c.column, c.newValue]));
      const pkValues = Object.fromEntries(
        Object.entries(r.pkValues).map(([k, v]) => [k, changed.has(k) ? changed.get(k) : v]),
      );
      return { operation: 'update', pkValues, columnChanges: swapped };
    }
    if (r.operation === 'insert') {
      // Re-inserting needs the generated key too, which the insert didn't write itself.
      const keyChanges = Object.entries(r.pkValues)
        .filter(([k]) => !swapped.some((c) => c.column === k))
        .map(([k, v]) => ({ column: k, previousValue: v, newValue: undefined }));
      return {
        operation: 'delete',
        pkValues: r.pkValues,
        columnChanges: [...keyChanges, ...swapped],
      };
    }
    return { operation: 'insert', pkValues: r.pkValues, columnChanges: swapped };
  });
}
