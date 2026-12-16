import type { DialectInfo, QueryResult } from '$lib/types';
import { executeMultiQuery } from '$lib/tauri/query';
import { beginTransaction, commitTransaction, rollbackTransaction } from '$lib/tauri/transactions';
import { identityInsertOffStatements } from '$lib/utils/revertSql';

export interface RunRevertOptions {
  /**
   * How many rows the statements should affect in total, one each. When the
   * database reports a different count (a row changed or vanished since the
   * save, or a key matched more than one row) the changes are rolled back and a
   * {@link RowsChangedError} thrown.
   */
  expectedAffectedRows?: number;
  /** Inside the user's transaction, used to roll back to a savepoint on failure. */
  dialect?: DialectInfo;
}

export class RowsChangedError extends Error {
  constructor(expected: number, actual: number) {
    super(
      `The rows changed since the save (${actual} affected instead of ${expected}), so nothing was changed.`,
    );
    this.name = 'RowsChangedError';
  }
}

const SAVEPOINT = 'rowmance_undo';

function savepointSql(d: DialectInfo): { set: string; rollback: string } {
  return d.explainFormat === 'sqlserver_xml'
    ? { set: `SAVE TRANSACTION ${SAVEPOINT};`, rollback: `ROLLBACK TRANSACTION ${SAVEPOINT};` }
    : { set: `SAVEPOINT ${SAVEPOINT};`, rollback: `ROLLBACK TO SAVEPOINT ${SAVEPOINT};` };
}

/**
 * The total affected-row count when it isn't one row per statement as expected,
 * or null when it is (or the database didn't report counts to check).
 */
function unexpectedAffectedRows(results: QueryResult[], expected: number): number | null {
  const counts = results.map((r) => r.affectedRows).filter((n): n is number => n !== null);
  if (counts.length < expected) return null;
  const total = counts.reduce((a, b) => a + b, 0);
  return total === expected && counts.every((n) => n <= 1) ? null : total;
}

/**
 * Run revert/undo SQL atomically: in its own transaction, rolled back if any
 * statement fails. Inside a transaction the user already has open, the
 * statements just join it (the user commits or rolls back as usual); with a
 * dialect they're wrapped in a savepoint so a failure undoes only them.
 */
export async function runRevertSql(
  connectionId: string,
  database: string,
  sql: string,
  inUserTransaction: boolean,
  instanceDb?: string | null,
  options: RunRevertOptions = {},
): Promise<void> {
  const ownTx = !inUserTransaction;
  const savepoint = inUserTransaction && options.dialect ? savepointSql(options.dialect) : null;
  const run = async (stmts: string) => {
    const results = await executeMultiQuery(connectionId, stmts, database || null, instanceDb);
    // executeMultiQuery reports a failed statement in its result rather than throwing.
    const failed = results.find((r) => r.error);
    if (failed) throw new Error(failed.error ?? 'Revert failed');
    return results;
  };

  if (ownTx) await beginTransaction(connectionId, database || undefined);
  else if (savepoint) await run(savepoint.set);
  try {
    const results = await run(sql);
    const expected = options.expectedAffectedRows;
    if (expected !== undefined) {
      const actual = unexpectedAffectedRows(results, expected);
      if (actual !== null) throw new RowsChangedError(expected, actual);
    }
    if (ownTx) await commitTransaction(connectionId);
  } catch (err) {
    // SET IDENTITY_INSERT is session state a rollback leaves alone: make sure
    // it's off before the connection goes back to the pool.
    const off = identityInsertOffStatements(sql);
    if (off.length > 0) await run(off.join('\n')).catch(() => {});
    if (ownTx) await rollbackTransaction(connectionId).catch(() => {});
    else if (savepoint) await run(savepoint.rollback).catch(() => {});
    throw err;
  }
}
