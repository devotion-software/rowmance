<!--
  ImportCommandsDialog — shown before importing connection files whose
  connections have before/after shell commands. The commands would run on the
  user's machine on Connect, so they're only imported when the user opts in.
-->
<script lang="ts">
  import Modal from '$lib/components/Modal.svelte';
  import Checkbox from '$lib/components/ui/Checkbox.svelte';
  import WarningIcon from '$lib/components/icons/WarningIcon.svelte';
  import type { ImportedConnectionCommands } from '$lib/tauri/connections';

  interface Props {
    commands: ImportedConnectionCommands[];
    zindex?: number;
    onconfirm: (_importCommands: boolean) => void;
    oncancel: () => void;
  }

  const { commands, zindex, onconfirm, oncancel }: Props = $props();

  let importCommands = $state(false);

  function handleKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') {
      e.preventDefault();
      oncancel();
    }
  }
</script>

<svelte:window onkeydown={handleKeydown} />

<Modal {zindex} label="Import shell commands?" onbackdropclick={oncancel}>
  <div class="import-commands-dialog">
    <div class="title">Import shell commands?</div>
    <div class="warning">
      <WarningIcon width={14} height={14} />
      <span>
        {commands.length === 1 ? 'A connection' : 'Some connections'} in this file run shell commands
        on your computer when connecting or disconnecting. Only import them if you trust where the file
        came from.
      </span>
    </div>

    <div class="command-list">
      {#each commands as entry, i (i)}
        <div class="command-entry">
          <div class="conn-name">{entry.name}</div>
          {#if entry.beforeConnectCommand}
            <div class="command-label">Run before connecting</div>
            <pre class="command">{entry.beforeConnectCommand}</pre>
          {/if}
          {#if entry.afterDisconnectCommand}
            <div class="command-label">Run after disconnecting</div>
            <pre class="command">{entry.afterDisconnectCommand}</pre>
          {/if}
        </div>
      {/each}
    </div>

    <label class="opt-in-row">
      <Checkbox bind:checked={importCommands} />
      <span>Also import these shell commands</span>
    </label>
    {#if !importCommands}
      <p class="hint">The connections will be imported without them.</p>
    {/if}

    <div class="actions">
      <button class="btn-secondary" onclick={oncancel}>Cancel</button>
      <button class="btn-primary" onclick={() => onconfirm(importCommands)}>Import</button>
    </div>
  </div>
</Modal>

<style>
  .import-commands-dialog {
    display: flex;
    flex-direction: column;
    gap: 14px;
    width: 520px;
    max-width: 92vw;
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    padding: 20px;
    overflow: hidden;
  }

  .title {
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
  }

  .warning {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    padding: 8px 10px;
    background: color-mix(in srgb, var(--color-warning, #f59e0b) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--color-warning, #f59e0b) 40%, transparent);
    border-radius: var(--radius-md);
    font-size: 12px;
    color: var(--color-text);
    line-height: 1.5;
  }

  .warning :global(svg) {
    flex-shrink: 0;
    margin-top: 1px;
    color: var(--color-warning, #f59e0b);
  }

  .command-list {
    display: flex;
    flex-direction: column;
    max-height: 260px;
    overflow-y: auto;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
  }

  .command-entry {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 8px 10px;
    border-bottom: 1px solid var(--color-border);
  }

  .command-entry:last-child {
    border-bottom: none;
  }

  .conn-name {
    font-size: 13px;
    font-weight: var(--font-weight-medium);
    color: var(--color-text-primary);
  }

  .command-label {
    font-size: 11px;
    color: var(--color-text-muted);
  }

  .command {
    margin: 0;
    padding: 6px 8px;
    border-radius: var(--radius-md);
    background: var(--color-bg-secondary);
    color: var(--color-text-primary);
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    white-space: pre-wrap;
    word-break: break-word;
  }

  .opt-in-row {
    display: flex;
    align-items: center;
    gap: 8px;
    cursor: pointer;
    font-size: 13px;
  }

  .hint {
    margin: -6px 0 0;
    font-size: 12px;
    color: var(--color-text-muted);
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }

  .btn-primary,
  .btn-secondary {
    padding: 6px 14px;
    border-radius: var(--radius-md);
    font-size: 13px;
    cursor: pointer;
    border: 1px solid transparent;
  }

  .btn-primary {
    background: var(--color-accent);
    color: var(--color-accent-fg, #fff);
  }

  .btn-primary:hover {
    opacity: 0.9;
  }

  .btn-secondary {
    background: var(--color-surface-raised);
    border-color: var(--color-border);
    color: var(--color-text);
  }

  .btn-secondary:hover {
    background: var(--color-surface-hover);
  }
</style>
