<!--
  SaveTabGroupDialog — name the open tabs and save them as a tab group.
  Saving under an existing group's name replaces that group.
-->
<script lang="ts">
  import Modal from '$lib/components/Modal.svelte';
  import { useTabGroups } from '$lib/stores/tabGroups.svelte';
  import { useToast } from '$lib/stores/toast.svelte';

  const tabGroups = useTabGroups();
  const toast = useToast();

  let name = $state('');
  const replaces = $derived(
    tabGroups.groups.find((g) => g.name.toLowerCase() === name.trim().toLowerCase()),
  );

  function close(): void {
    tabGroups.closeSaveDialog();
  }

  function save(): void {
    const trimmed = name.trim();
    if (!trimmed) return;
    const count = tabGroups.save(trimmed);
    close();
    if (count === 0) {
      toast.addToast('There are no tabs to save', 'info');
    } else {
      toast.addToast(`Saved ${count} tab${count === 1 ? '' : 's'} as "${trimmed}"`, 'success');
    }
  }

  function focusOnMount(el: HTMLInputElement): void {
    el.focus();
  }
</script>

<Modal label="Save Tabs as Group" onbackdropclick={close}>
  <form
    class="dialog"
    onsubmit={(e) => {
      e.preventDefault();
      save();
    }}
  >
    <h2 class="title">Save Tabs as Group</h2>
    <p class="description">
      Saves the open tabs and split layout, including unsaved query text, so you can open them again
      later.
    </p>
    <input
      class="name-input"
      bind:value={name}
      placeholder="Group name"
      aria-label="Group name"
      list="tab-group-names"
      onkeydown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        }
      }}
      use:focusOnMount
    />
    <datalist id="tab-group-names">
      {#each tabGroups.groups as g (g.id)}
        <option value={g.name}></option>
      {/each}
    </datalist>
    {#if replaces}
      <p class="hint">This replaces the saved group "{replaces.name}".</p>
    {/if}
    <div class="actions">
      <button type="button" class="btn-secondary" onclick={close}>Cancel</button>
      <button type="submit" class="btn-primary" disabled={!name.trim()}>
        {replaces ? 'Replace' : 'Save'}
      </button>
    </div>
  </form>
</Modal>

<style>
  .dialog {
    display: flex;
    flex-direction: column;
    gap: 12px;
    width: min(420px, calc(100vw - 48px));
    padding: 20px;
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
  }

  .title {
    margin: 0;
    font-size: 14px;
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
  }

  .description,
  .hint {
    margin: 0;
    font-size: 12px;
    color: var(--color-text-muted);
  }

  .name-input {
    padding: 6px 10px;
    font-size: 13px;
    color: var(--color-text-primary);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    outline: none;
  }

  .name-input:focus {
    border-color: var(--color-accent);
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

  .btn-primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .btn-secondary {
    background: var(--color-surface-raised);
    border-color: var(--color-border);
    color: var(--color-text);
  }
</style>
