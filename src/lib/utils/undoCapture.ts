/**
 * Captures "Undo last operation" around a grid save (the table view or a query's
 * results grid): picks the key that targets the rows, looks up the keys the
 * database generated for inserted rows, and builds the operation to remember.
 */
import { executeSelection } from '$lib/tauri/query';
import type { DialectInfo } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';
import type { LastOperation } from '$lib/stores/lastOperation.svelte';
import { qi, formatSqlValue, tableRef } from '$lib/utils/dialect';
import {
  undoKeyColumns,
  generatedKeyColumn,
  markNullGeneratedKeys,
  prepareUndoRows,
  fillGeneratedKeys,
  normalizeKeyValue,
  describeOperation,
  buildUndoSql,
  MISSING_KEY_REASON,
  type UndoColumnInfo,
  type UniqueIndexLike,
} from '$lib/utils/undoOperation';

export interface UndoCaptureTarget {
  connectionId: string;
  database: string;
  table: string;
  instanceDb?: string | null;
  dialect: DialectInfo;
  /** The saved columns with their table metadata (keys, types, nullability). */
  columns: UndoColumnInfo[];
  /** Unique indexes, to target rows by when there's no primary key. */
  indexes?: UniqueIndexLike[];
  /** Remember the operation but refuse to undo it, for this reason. */
  blockedReason?: string | null;
}

export interface UndoCapture {
  /** Auto-increment / identity columns, for re-inserting their original values. */
  identityColumns: string[];
  /** Call once the save has succeeded: the operation to remember, or null if no rows changed. */
  finish(connectedAt: number | undefined): Promise<LastOperation | null>;
}

/** Runs a lookup query, or returns null when it fails. */
async function select(target: UndoCaptureTarget, sql: string): Promise<unknown[][] | null> {
  try {
    const res = await executeSelection(
      target.connectionId,
      sql,
      target.database,
      target.instanceDb,
    );
    return res.error ? null : res.rows;
  } catch {
    return null;
  }
}

/** Call before saving `rows`; it reads MAX(key) first when inserts will generate keys. */
export async function beginUndoCapture(
  target: UndoCaptureTarget,
  rows: RevertRowChange[],
): Promise<UndoCapture> {
  const { columns, dialect: d } = target;
  const keys = undoKeyColumns(columns, target.indexes ?? []);
  const genKey = generatedKeyColumn(columns, keys);
  let undo = prepareUndoRows(genKey ? markNullGeneratedKeys(rows, genKey) : rows, keys, columns);
  if (target.blockedReason) undo = { rows: undo.rows, blockedReason: target.blockedReason };
  const identityColumns = columns.filter((c) => c.isAutoIncrement).map((c) => c.name);

  const q = (name: string) => qi(name, d);
  const ref = tableRef(target.database, target.table, d);
  let maxKeyBefore: { value: unknown } | null = null;
  if (genKey && undo.blockedReason === MISSING_KEY_REASON) {
    const res = await select(target, `SELECT MAX(${q(genKey)}) FROM ${ref}`);
    if (res) maxKeyBefore = { value: normalizeKeyValue(res[0]?.[0] ?? null) };
  }

  return {
    identityColumns,
    async finish(connectedAt) {
      if (genKey && maxKeyBefore) {
        const after = maxKeyBefore.value;
        const where = after === null ? '' : ` WHERE ${q(genKey)} > ${formatSqlValue(after, d)}`;
        const res = await select(
          target,
          `SELECT ${q(genKey)} FROM ${ref}${where} ORDER BY ${q(genKey)}`,
        );
        const generated = res?.map((r) => normalizeKeyValue(r[0]));
        const filled = generated && fillGeneratedKeys(undo.rows, genKey, generated);
        if (filled) undo = { rows: filled, blockedReason: null };
      }
      if (undo.rows.length === 0) return null;
      const statements = undo.blockedReason
        ? { sql: '', rowStatements: 0 }
        : buildUndoSql(target.database, target.table, undo.rows, d, identityColumns, columns);
      return {
        id: crypto.randomUUID(),
        connectionId: target.connectionId,
        database: target.database,
        table: target.table,
        instanceDb: target.instanceDb ?? undefined,
        rows: undo.rows,
        description: describeOperation(target.table, undo.rows),
        undoSql: statements.sql,
        expectedAffectedRows: statements.rowStatements,
        identityColumns,
        connectedAt,
        blockedReason: undo.blockedReason,
        executedAt: new Date(),
      };
    },
  };
}
