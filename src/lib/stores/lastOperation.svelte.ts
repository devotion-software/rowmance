/**
 * "Undo last operation": the most recent data change saved from a table grid,
 * with everything needed to reverse it.
 *
 * Only one operation is remembered app-wide (not one per table): undo means
 * "take back the last thing I did", and a per-table slot could undo a change that
 * later edits elsewhere were made on top of.
 */
import type { RevertRowChange } from '$lib/stores/revert.svelte';
import { useConnections } from '$lib/stores/connections.svelte';

export interface LastOperation {
  id: string;
  connectionId: string;
  database: string;
  table: string;
  instanceDb?: string;
  /** Captured rows, keyed by the columns that target them (see prepareUndoRows). */
  rows: RevertRowChange[];
  /** e.g. "delete of 2 rows from orders". */
  description: string;
  /** SQL that reverses the operation; empty when it can't be undone. */
  undoSql: string;
  /** Rows `undoSql` should affect in total (one per row statement). */
  expectedAffectedRows: number;
  /** Auto-increment / identity columns, for re-inserting their original values. */
  identityColumns: string[];
  /**
   * When the connection the operation ran on was opened (ms). After a disconnect
   * or reconnect the rows may have changed (or a transaction holding the
   * operation was lost), so the operation is no longer offered.
   */
  connectedAt: number | undefined;
  /** Why the operation can't be undone, or null when it can. */
  blockedReason: string | null;
  executedAt: Date;
}

export interface UndoneOperation {
  connectionId: string;
  database: string;
  table: string;
  /** Bumped on every undo so listeners react even to repeat undos on the same table. */
  seq: number;
}

let current = $state<LastOperation | null>(null);
let lastUndone = $state<UndoneOperation | null>(null);
let undoSeq = 0;

const connections = useConnections();

/** The remembered operation, unless its connection has closed or reconnected since. */
function live(): LastOperation | null {
  if (!current) return null;
  const id = current.connectionId;
  if (!connections.isActive(id)) return null;
  if (connections.getConnectedAt(id)?.getTime() !== current.connectedAt) return null;
  return current;
}

// Rolling back a transaction may have discarded the operation (or rows it
// relies on), so forget it. AppShell announces rollbacks with this event.
if (typeof document !== 'undefined') {
  document.addEventListener('tx-rollback', (e) => {
    const detail = (e as CustomEvent<{ connectionId?: string }>).detail;
    if (current && detail?.connectionId === current.connectionId) current = null;
  });
}

export function useLastOperation() {
  return {
    get current() {
      return live();
    },

    /** The last undo that ran, so grids showing that table can refresh. */
    get lastUndone() {
      return lastUndone;
    },

    record(op: LastOperation) {
      current = op;
    },

    clear() {
      current = null;
    },

    /** Forget the operation if it touched this table (e.g. it was changed by Revert mode). */
    clearFor(connectionId: string, database?: string, table?: string) {
      if (!current || current.connectionId !== connectionId) return;
      if (database !== undefined && current.database !== database) return;
      if (table !== undefined && current.table !== table) return;
      current = null;
    },

    isFor(connectionId: string, database: string, table: string): boolean {
      const op = live();
      return (
        op !== null &&
        op.connectionId === connectionId &&
        op.database === database &&
        op.table === table
      );
    },

    markUndone(op: LastOperation) {
      if (current?.id === op.id) current = null;
      lastUndone = {
        connectionId: op.connectionId,
        database: op.database,
        table: op.table,
        seq: ++undoSeq,
      };
    },
  };
}
