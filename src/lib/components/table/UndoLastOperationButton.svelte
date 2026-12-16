<script lang="ts">
  import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
  import RotateCcwIcon from '$lib/components/icons/RotateCcwIcon.svelte';
  import { useLastOperation, type LastOperation } from '$lib/stores/lastOperation.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useRevert } from '$lib/stores/revert.svelte';
  import { useRecording } from '$lib/stores/recording.svelte';
  import { useToast } from '$lib/stores/toast.svelte';
  import { useShortcuts, isMac } from '$lib/stores/shortcuts.svelte';
  import { formatShortcut } from '$lib/components/palette/palette-commands';
  import { runRevertSql, RowsChangedError } from '$lib/utils/runRevertSql';
  import { buildRevertSql } from '$lib/utils/revertSql';
  import { invertRows } from '$lib/utils/undoOperation';
  import { defaultDialectInfo } from '$lib/utils/dialect';
  import { errorMessage } from '$lib/utils/errors';

  interface Props {
    connectionId: string;
    database: string;
    table: string;
    /** Sized for a results-grid toolbar instead of the table view's. */
    compact?: boolean;
  }

  let { connectionId, database, table, compact = false }: Props = $props();

  const lastOperation = useLastOperation();
  const connections = useConnections();
  const revertStore = useRevert();
  const recording = useRecording();
  const toast = useToast();
  const shortcuts = useShortcuts();

  const op = $derived(
    lastOperation.isFor(connectionId, database, table) ? lastOperation.current : null,
  );
  const readOnly = $derived(connections.getById(connectionId)?.readOnly ?? false);
  const disabledReason = $derived(
    op?.blockedReason ??
      (readOnly ? 'This connection is read-only, so the operation can’t be undone.' : null),
  );

  const shortcutHint = $derived(
    formatShortcut(shortcuts.getShortcut('TABLE_UNDO_LAST_OPERATION'), isMac),
  );

  const title = $derived.by(() => {
    if (!op) return '';
    const base = `Undo ${op.description}`;
    if (disabledReason) return `${base} — unavailable: ${disabledReason}`;
    return shortcutHint ? `${base} (${shortcutHint})` : base;
  });

  let confirming = $state<LastOperation | null>(null);
  let running = $state(false);

  /** Opens the confirmation for the remembered operation (button click or shortcut). */
  export function open(): void {
    if (running) return;
    if (!op) {
      const other = lastOperation.current;
      toast.addToast(
        other
          ? `The last operation was on ${other.database}.${other.table}; open that table to undo it.`
          : 'Nothing to undo.',
        'info',
      );
      return;
    }
    if (disabledReason) {
      toast.addToast(`Can’t undo ${op.description}: ${disabledReason}`, 'warning');
      return;
    }
    confirming = op;
  }

  async function run(target: LastOperation): Promise<void> {
    confirming = null;
    running = true;
    try {
      const inTx = connections.isTransactionActive(target.connectionId);
      const d = connections.getById(target.connectionId)?.dialectInfo ?? defaultDialectInfo;
      await runRevertSql(
        target.connectionId,
        target.database,
        target.undoSql,
        inTx,
        target.instanceDb,
        { expectedAffectedRows: target.expectedAffectedRows, dialect: d },
      );
      if (inTx) connections.addTxQuery(target.connectionId, target.undoSql);
      recording.add(target.undoSql, target.connectionId, target.database);
      if (revertStore.isRevertingConnection(target.connectionId)) {
        const rows = invertRows(target.rows);
        revertStore.add({
          id: crypto.randomUUID(),
          source: 'table',
          connectionId: target.connectionId,
          database: target.database,
          table: target.table,
          sql: target.undoSql,
          revertSql: buildRevertSql(target.database, target.table, rows, d, {
            identityColumns: target.identityColumns,
          }),
          rows,
          executedAt: new Date(),
          reverted: false,
        });
      }
      lastOperation.markUndone(target);
      toast.addToast(`Undid ${target.description}`, 'success', 3000);
    } catch (err) {
      // The rows no longer look the way the save left them; the undo never will apply.
      if (err instanceof RowsChangedError && lastOperation.current?.id === target.id) {
        lastOperation.clear();
      }
      toast.addToast(`Undo failed: ${errorMessage(err)}`, 'error', 8000);
    } finally {
      running = false;
    }
  }
</script>

{#if op}
  <button
    class="undo-btn"
    class:undo-btn--unavailable={!!disabledReason}
    class:undo-btn--compact={compact}
    onclick={open}
    disabled={running}
    aria-disabled={!!disabledReason}
    {title}
    aria-label={`Undo ${op.description}`}
  >
    <RotateCcwIcon width={13} height={13} />
    <span>Undo</span>
  </button>
{/if}

{#if confirming}
  {@const target = confirming}
  <ConfirmDialog
    title="Undo last operation"
    message={`This will undo the ${target.description} by running the following SQL in a single transaction:`}
    confirmText="Undo"
    danger={true}
    code={target.undoSql}
    onconfirm={() => run(target)}
    oncancel={() => (confirming = null)}
  />
{/if}

<style>
  .undo-btn {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    height: calc(var(--toolbar-height) - var(--spacing-2) * 2);
    padding: 0 var(--spacing-2);
    background: var(--color-bg-tertiary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-ui);
    color: var(--color-text-secondary);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .undo-btn--compact {
    height: auto;
    padding: var(--spacing-1) var(--spacing-2);
    border-radius: var(--radius-sm);
  }

  .undo-btn:hover:not(:disabled):not(.undo-btn--unavailable) {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .undo-btn:disabled,
  .undo-btn--unavailable {
    opacity: 0.5;
    cursor: not-allowed;
  }
</style>
