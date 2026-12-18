<!--
  CallRoutineDialog — fill in a function's or procedure's parameters and call
  it: shows the generated SQL, runs it and shows what comes back, or opens it
  in a query editor.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import SqlHighlight from '$lib/components/ui/SqlHighlight.svelte';
  import Spinner from '$lib/components/ui/Spinner.svelte';
  import { executeQuery, executeMultiQuery } from '$lib/tauri/query';
  import { errorMessage } from '$lib/utils/errors';
  import {
    callSql,
    parseParams,
    routineParamsSql,
    type CallArg,
    type DbObject,
    type ObjectFamily,
    type RoutineParam,
  } from '$lib/utils/dbObjects';
  import type { DialectInfo, QueryResult } from '$lib/types';

  interface Props {
    connectionId: string;
    family: ObjectFamily;
    schema: string;
    instanceDb?: string;
    /** Database the query runs in. */
    database: string;
    dialect: DialectInfo;
    obj: DbObject;
    onopeneditor: (_sql: string) => void;
    onclose: () => void;
  }

  let {
    connectionId,
    family,
    schema,
    instanceDb,
    database,
    dialect,
    obj,
    onopeneditor,
    onclose,
  }: Props = $props();

  let params = $state<RoutineParam[]>([]);
  let args = $state<CallArg[]>([]);
  let loadingParams = $state(true);
  let paramsError = $state<string | null>(null);
  let running = $state(false);
  let runError = $state<string | null>(null);
  let result = $state<QueryResult | null>(null);

  onMount(async () => {
    const sql = routineParamsSql(family, schema, obj);
    try {
      if (sql) {
        const res = await executeQuery(connectionId, sql, 1, 500, database, instanceDb ?? null);
        if (res.error) throw new Error(res.error);
        params = parseParams(res);
      }
      args = params.map(() => ({ value: '', isNull: false }));
    } catch (err) {
      paramsError = errorMessage(err);
    } finally {
      loadingParams = false;
    }
  });

  const isOutOnly = (p: RoutineParam) => p.mode === 'OUT';
  const sql = $derived(callSql(family, schema, obj, params, args, dialect));

  async function run(): Promise<void> {
    if (running) return;
    running = true;
    runError = null;
    result = null;
    try {
      const results = await executeMultiQuery(
        connectionId,
        sql,
        database,
        instanceDb ?? null,
        null,
        'user',
      );
      const failed = results.find((r) => r.error);
      if (failed) throw new Error(failed.error ?? 'Query failed');
      // Show the last result that has rows, else the last one.
      result = [...results].reverse().find((r) => r.columns.length > 0) ?? results.at(-1) ?? null;
    } catch (err) {
      runError = errorMessage(err);
    } finally {
      running = false;
    }
  }

  function focusFirst(el: HTMLElement): void {
    requestAnimationFrame(() => el.querySelector<HTMLElement>('input')?.focus());
  }
</script>

<Modal label="Call {obj.name}" onbackdropclick={onclose}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="dialog"
    use:focusFirst
    onkeydown={(e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onclose();
      } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void run();
      }
    }}
  >
    <header class="header">
      <span class="title">Call {obj.kind === 'function' ? 'Function' : 'Procedure'}</span>
      <span class="name">{obj.name}</span>
    </header>

    <div class="body">
      {#if loadingParams}
        <div class="muted">
          <Spinner size={12} label="Loading parameters" /> Loading parameters…
        </div>
      {:else}
        {#if paramsError}
          <div class="error">Couldn't read the parameters: {paramsError}</div>
        {/if}
        {#if params.length === 0}
          <div class="muted">No parameters.</div>
        {:else}
          <div class="params">
            {#each params as p, i (i)}
              <label class="param-name" for="call-arg-{i}">
                {p.name}
                <span class="param-type">{p.dataType}{p.mode !== 'IN' ? ` · ${p.mode}` : ''}</span>
              </label>
              {#if isOutOnly(p)}
                <span class="muted">returned</span>
              {:else}
                <div class="param-input">
                  <input
                    id="call-arg-{i}"
                    class="input"
                    bind:value={args[i].value}
                    disabled={args[i].isNull}
                    placeholder={args[i].isNull ? 'NULL' : ''}
                    spellcheck={false}
                  />
                  <label class="null-toggle">
                    <input type="checkbox" bind:checked={args[i].isNull} /> NULL
                  </label>
                  <label class="null-toggle" title="Send the value as SQL, e.g. NOW() or @var">
                    <input type="checkbox" bind:checked={args[i].raw} /> SQL
                  </label>
                </div>
              {/if}
            {/each}
          </div>
        {/if}

        <div class="section-label">SQL</div>
        <pre class="sql"><SqlHighlight {sql} /></pre>

        {#if runError}<div class="error">{runError}</div>{/if}
        {#if running}
          <div class="muted"><Spinner size={12} label="Running" /> Running…</div>
        {:else if result}
          <div class="section-label">Result</div>
          {#if result.columns.length === 0}
            <div class="muted">
              Done{result.affectedRows !== null ? ` · ${result.affectedRows} row(s) affected` : ''}.
            </div>
          {:else}
            <div class="result">
              <table>
                <thead>
                  <tr
                    >{#each result.columns as c, ci (ci)}<th>{c.name}</th>{/each}</tr
                  >
                </thead>
                <tbody>
                  {#each result.rows.slice(0, 200) as row, ri (ri)}
                    <tr>
                      {#each row as v, ci (ci)}
                        <td class:null={v === null}>{v === null ? 'NULL' : String(v)}</td>
                      {/each}
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
            {#if result.rows.length > 200}
              <div class="muted">Showing the first 200 of {result.rows.length} rows.</div>
            {/if}
          {/if}
        {/if}
      {/if}
    </div>

    <footer class="footer">
      <span class="muted">⌘↵ to run</span>
      <div class="actions">
        <button class="btn" onclick={onclose}>Close</button>
        <button class="btn" onclick={() => onopeneditor(sql)} disabled={loadingParams}
          >Open in Query Editor</button
        >
        <button class="btn btn--primary" onclick={run} disabled={loadingParams || running}
          >Run</button
        >
      </div>
    </footer>
  </div>
</Modal>

<style>
  .dialog {
    display: flex;
    flex-direction: column;
    width: min(640px, calc(100vw - 48px));
    max-height: 85vh;
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    overflow: hidden;
  }

  .header {
    display: flex;
    align-items: baseline;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
  }

  .title {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
  }

  .name {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
  }

  .body {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4);
    overflow-y: auto;
    min-height: 0;
  }

  .params {
    display: grid;
    grid-template-columns: minmax(120px, max-content) 1fr;
    gap: var(--spacing-2) var(--spacing-3);
    align-items: center;
  }

  .param-name {
    display: flex;
    flex-direction: column;
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    color: var(--color-text-primary);
  }

  .param-type {
    color: var(--color-text-muted);
  }

  .param-input {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .input {
    flex: 1;
    min-width: 0;
    padding: var(--spacing-1) var(--spacing-2);
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    color: var(--color-text-primary);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
  }

  .input:focus {
    border-color: var(--color-accent);
  }

  .null-toggle {
    display: flex;
    align-items: center;
    gap: 3px;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    white-space: nowrap;
  }

  .section-label {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-muted);
  }

  .sql {
    margin: 0;
    padding: var(--spacing-2) var(--spacing-3);
    max-height: 160px;
    overflow: auto;
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    white-space: pre-wrap;
  }

  .result {
    max-height: 240px;
    overflow: auto;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
  }

  table {
    border-collapse: collapse;
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
  }

  th,
  td {
    padding: 3px 8px;
    border-bottom: 1px solid var(--color-border);
    text-align: left;
    white-space: nowrap;
  }

  th {
    position: sticky;
    top: 0;
    background: var(--color-bg-secondary);
    color: var(--color-text-secondary);
  }

  td.null {
    color: var(--color-text-muted);
    font-style: italic;
  }

  .muted {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .error {
    font-size: var(--font-size-xs);
    color: var(--color-danger);
  }

  .footer {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-3);
    padding: var(--spacing-3) var(--spacing-4);
    border-top: 1px solid var(--color-border);
  }

  .actions {
    display: flex;
    gap: var(--spacing-2);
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
