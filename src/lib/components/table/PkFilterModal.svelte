<!--
  PkFilterModal — quick "filter by primary key" dialog.
  Opened via the TABLE_FILTER_BY_PK shortcut. Leaving the first field blank
  and submitting falls back to the current clipboard value, shown as a hint
  beneath the input.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import { invoke } from '@tauri-apps/api/core';
  import Modal from '$lib/components/Modal.svelte';
  import CloseIcon from '$lib/components/icons/CloseIcon.svelte';

  interface Props {
    pkColumnNames: string[];
    onclose: () => void;
    onapply: (_values: Record<string, string>) => void;
  }

  const { pkColumnNames, onclose, onapply }: Props = $props();

  let values = $state<Record<string, string>>(
    Object.fromEntries(pkColumnNames.map((c) => [c, ''])),
  );
  let clipboardValue = $state('');
  let firstInputEl = $state<HTMLInputElement | null>(null);

  onMount(async () => {
    try {
      const text = await invoke<string>('clipboard_read_text');
      clipboardValue = text.trim();
    } catch {
      // clipboard read failed — no fallback hint shown
    }
    firstInputEl?.focus();
  });

  function submit(): void {
    const merged = { ...values };
    const firstCol = pkColumnNames[0];
    if (firstCol && merged[firstCol].trim() === '' && clipboardValue) {
      merged[firstCol] = clipboardValue;
    }
    const filled = Object.fromEntries(Object.entries(merged).filter(([, v]) => v.trim() !== ''));
    if (Object.keys(filled).length === 0) return;
    onapply(filled);
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') onclose();
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<Modal zindex={300} label="Filter by Primary Key" onbackdropclick={onclose}>
  <div class="modal">
    <header class="modal-header">
      <h2 class="modal-title">Filter by Primary Key</h2>
      <button class="close-btn" onclick={onclose} aria-label="Close"
        ><CloseIcon width={12} height={12} strokeWidth={2.5} /></button
      >
    </header>

    <form
      class="modal-body"
      onsubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {#each pkColumnNames as colName, i (colName)}
        <div class="field-row">
          <label class="label" for="pk-filter-{colName}">{colName}</label>
          {#if i === 0}
            <input
              id="pk-filter-{colName}"
              class="input"
              type="text"
              bind:value={values[colName]}
              bind:this={firstInputEl}
            />
            {#if clipboardValue}
              <p class="clipboard-hint">
                Leave blank to use clipboard: <span class="clipboard-hint-value"
                  >{clipboardValue}</span
                >
              </p>
            {/if}
          {:else}
            <input
              id="pk-filter-{colName}"
              class="input"
              type="text"
              bind:value={values[colName]}
            />
          {/if}
        </div>
      {/each}
    </form>

    <div class="modal-footer">
      <button class="btn btn--ghost" onclick={onclose}>Cancel</button>
      <button class="btn btn--primary" onclick={submit}>Filter</button>
    </div>
  </div>
</Modal>

<style>
  .modal {
    background: var(--color-bg-overlay);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    width: 360px;
    max-width: calc(100vw - var(--spacing-8));
    max-height: calc(100vh - var(--spacing-8));
    overflow: clip;
    display: flex;
    flex-direction: column;
  }

  .modal-header {
    display: flex;
    align-items: center;
    padding: var(--spacing-4) var(--spacing-5);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .modal-title {
    flex: 1;
    font-size: var(--font-size-lg);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
  }

  .close-btn {
    color: var(--color-text-muted);
    font-size: var(--font-size-md);
    padding: var(--spacing-1);
    border-radius: var(--radius-sm);
    transition:
      color var(--transition-fast),
      background var(--transition-fast);
  }

  .close-btn:hover {
    color: var(--color-text-primary);
    background: var(--color-bg-hover);
  }

  .modal-body {
    flex: 1;
    overflow-y: auto;
    padding: var(--spacing-5);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-3);
  }

  .field-row {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
  }

  .label {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-secondary);
  }

  .input {
    height: 28px;
    padding: 0 var(--spacing-2);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-primary);
    color: var(--color-text-primary);
    font-size: var(--font-size-sm);
    font-family: var(--font-family-ui);
    outline: none;
  }

  .input:focus {
    border-color: var(--color-accent);
  }

  .clipboard-hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  .clipboard-hint-value {
    font-family: var(--font-family-mono, monospace);
    color: var(--color-text-secondary);
  }

  .modal-footer {
    padding: var(--spacing-4) var(--spacing-5);
    border-top: 1px solid var(--color-border);
    display: flex;
    justify-content: flex-end;
    gap: var(--spacing-2);
    flex-shrink: 0;
  }

  .btn {
    height: 32px;
    padding: 0 var(--spacing-3);
    border-radius: var(--radius-md);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    font-family: var(--font-family-ui);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast),
      border-color var(--transition-fast);
    white-space: nowrap;
  }

  .btn--primary {
    background: var(--color-accent);
    color: var(--color-text-on-accent);
    border: 1px solid transparent;
  }

  .btn--primary:not(:disabled):hover {
    background: var(--color-accent-hover);
  }

  .btn--ghost {
    background: transparent;
    color: var(--color-text-secondary);
    border: 1px solid var(--color-border);
  }

  .btn--ghost:not(:disabled):hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }
</style>
