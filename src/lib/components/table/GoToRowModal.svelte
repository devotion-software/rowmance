<!--
  GoToRowModal — jumps to an absolute row number in table view.
  Opened via the TABLE_GO_TO_ROW shortcut.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import CloseIcon from '$lib/components/icons/CloseIcon.svelte';

  interface Props {
    totalRows?: number | null;
    onclose: () => void;
    onapply: (_rowNumber: number) => void;
  }

  const { totalRows, onclose, onapply }: Props = $props();

  let value = $state('');
  let inputEl = $state<HTMLInputElement | null>(null);

  onMount(() => {
    inputEl?.focus();
  });

  function submit(): void {
    const rowNumber = parseInt(value, 10);
    if (!Number.isFinite(rowNumber) || rowNumber < 1) return;
    if (totalRows != null && rowNumber > totalRows) return;
    onapply(rowNumber);
  }

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') onclose();
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<Modal zindex={300} label="Go to Row" onbackdropclick={onclose}>
  <div class="modal">
    <header class="modal-header">
      <h2 class="modal-title">Go to Row</h2>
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
      <div class="field-row">
        <label class="label" for="go-to-row-input">Row number</label>
        <input
          id="go-to-row-input"
          class="input"
          type="number"
          min="1"
          max={totalRows ?? undefined}
          bind:value
          bind:this={inputEl}
        />
        {#if totalRows != null}
          <p class="hint">of {totalRows} rows</p>
        {/if}
      </div>
    </form>

    <div class="modal-footer">
      <button class="btn btn--ghost" onclick={onclose}>Cancel</button>
      <button class="btn btn--primary" onclick={submit}>Go</button>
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
    width: 300px;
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

  .hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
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
