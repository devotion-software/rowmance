<!--
  SqlDumpDialog — dump a database's tables (structure, data or both) to a
  .sql file that the SQL import can run again.
-->
<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { listen, type UnlistenFn } from '@tauri-apps/api/event';
  import Modal from '$lib/components/Modal.svelte';
  import Checkbox from '$lib/components/ui/Checkbox.svelte';
  import Spinner from '$lib/components/ui/Spinner.svelte';
  import * as schemaApi from '$lib/tauri/schema';
  import { exportSqlDump, type SqlDumpProgress, type SqlDumpSummary } from '$lib/tauri/export';
  import { errorMessage } from '$lib/utils/errors';
  import type { DialectInfo, TableInfo } from '$lib/types';

  interface Props {
    connectionId: string;
    database: string;
    instanceDb?: string;
    dbType: string;
    dialect: DialectInfo;
    onclose: () => void;
  }

  let { connectionId, database, instanceDb, dbType, dialect, onclose }: Props = $props();

  let tables = $state<TableInfo[]>([]);
  let selected = $state<Set<string>>(new Set());
  let loading = $state(true);
  let structure = $state(true);
  let data = $state(true);
  let dropExisting = $state(true);
  let running = $state(false);
  let progress = $state<SqlDumpProgress | null>(null);
  let summary = $state<SqlDumpSummary | null>(null);
  let savedTo = $state<string | null>(null);
  let error = $state<string | null>(null);
  let unlisten: UnlistenFn | null = null;

  onMount(async () => {
    try {
      tables = await schemaApi.listTables(connectionId, database, instanceDb ?? null);
      selected = new Set(tables.map((t) => t.name));
    } catch (err) {
      error = errorMessage(err);
    } finally {
      loading = false;
    }
    unlisten = await listen<SqlDumpProgress>('export-sql-dump-progress', (e) => {
      progress = e.payload;
    });
  });

  onDestroy(() => unlisten?.());

  const allSelected = $derived(tables.length > 0 && selected.size === tables.length);

  function toggle(name: string): void {
    const next = new Set(selected);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    selected = next;
  }

  async function run(): Promise<void> {
    if (running || selected.size === 0 || (!structure && !data)) return;
    const stamp = new Date().toISOString().slice(0, 10);
    const filePath = await saveDialog({
      defaultPath: `${database}-${stamp}.sql`,
      filters: [{ name: 'SQL', extensions: ['sql'] }],
    });
    if (!filePath) return;
    running = true;
    error = null;
    summary = null;
    progress = null;
    try {
      summary = await exportSqlDump(connectionId, database, instanceDb ?? null, filePath, {
        tables: allSelected ? [] : [...selected],
        structure,
        data,
        dropExisting: structure && dropExisting,
        backslashEscapes: dialect.backslashEscapes,
        dbType,
      });
      savedTo = filePath;
    } catch (err) {
      error = errorMessage(err);
    } finally {
      running = false;
    }
  }
</script>

<Modal label="Dump {database} to a SQL file" onbackdropclick={() => !running && onclose()}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="dialog"
    onkeydown={(e) => {
      if (e.key === 'Escape' && !running) onclose();
    }}
  >
    <header class="header">Dump to SQL File · {database}</header>

    <div class="body">
      {#if loading}
        <div class="muted"><Spinner size={12} label="Loading tables" /> Loading tables…</div>
      {:else}
        <div class="options">
          <label class="option"><Checkbox bind:checked={structure} /> Structure (CREATE)</label>
          <label class="option"><Checkbox bind:checked={data} /> Data (INSERT)</label>
          <label class="option" class:disabled={!structure}>
            <Checkbox bind:checked={dropExisting} disabled={!structure} /> DROP before each CREATE
          </label>
        </div>

        <div class="list-head">
          <label class="option">
            <Checkbox
              checked={allSelected}
              onchange={() =>
                (selected = allSelected ? new Set() : new Set(tables.map((t) => t.name)))}
            />
            {selected.size} of {tables.length} selected
          </label>
        </div>
        <div class="table-list">
          {#each tables as t (t.name)}
            <label class="option">
              <Checkbox checked={selected.has(t.name)} onchange={() => toggle(t.name)} />
              <span class="name">{t.name}</span>
              {#if t.tableType === 'view'}<span class="muted">view</span>{/if}
            </label>
          {/each}
        </div>
      {/if}

      {#if running}
        <div class="muted">
          <Spinner size={12} label="Dumping" />
          {#if progress}
            {progress.table} ({progress.current}/{progress.total}) · {progress.rows.toLocaleString()}
            rows so far
          {:else}
            Starting…
          {/if}
        </div>
      {/if}
      {#if summary && savedTo}
        <div class="done">
          Dumped {summary.tables} table{summary.tables === 1 ? '' : 's'} and
          {summary.rows.toLocaleString()} row{summary.rows === 1 ? '' : 's'} to {savedTo}
        </div>
      {/if}
      {#if error}<div class="error">{error}</div>{/if}
    </div>

    <footer class="footer">
      <button class="btn" onclick={onclose} disabled={running}
        >{summary ? 'Close' : 'Cancel'}</button
      >
      <button
        class="btn btn--primary"
        onclick={run}
        disabled={running || loading || selected.size === 0 || (!structure && !data)}
        >Save Dump…</button
      >
    </footer>
  </div>
</Modal>

<style>
  .dialog {
    display: flex;
    flex-direction: column;
    width: min(520px, calc(100vw - 48px));
    max-height: 85vh;
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    overflow: hidden;
  }

  .header {
    padding: var(--spacing-3) var(--spacing-4);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
    border-bottom: 1px solid var(--color-border);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4);
    overflow-y: auto;
    min-height: 0;
  }

  .options {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
  }

  .option {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
  }

  .option.disabled {
    opacity: 0.5;
  }

  .list-head {
    margin-top: var(--spacing-2);
    padding-bottom: var(--spacing-1);
    border-bottom: 1px solid var(--color-border);
  }

  .table-list {
    display: flex;
    flex-direction: column;
    gap: 2px;
    max-height: 260px;
    overflow-y: auto;
  }

  .name {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
  }

  .muted {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .done {
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    word-break: break-all;
  }

  .error {
    font-size: var(--font-size-xs);
    color: var(--color-danger);
  }

  .footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4);
    border-top: 1px solid var(--color-border);
  }

  .btn {
    padding: var(--spacing-1) var(--spacing-3);
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .btn:hover:not(:disabled) {
    background: var(--color-bg-hover);
  }

  .btn--primary {
    color: var(--color-accent-fg, #fff);
    background: var(--color-accent);
    border-color: var(--color-accent);
  }

  .btn:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
