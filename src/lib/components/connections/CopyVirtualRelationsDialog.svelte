<!--
  CopyVirtualRelationsDialog — copy a connection's virtual relations (normal and
  polymorphic) onto another connection, e.g. from staging to production, with
  each database renamed if it's called something else on the target.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import Checkbox from '$lib/components/ui/Checkbox.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import ComboInput from '$lib/components/ui/ComboInput.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useVirtualRelations } from '$lib/stores/virtualRelations.svelte';
  import * as schemaApi from '$lib/tauri/schema';
  import type { ColumnRef, ConnectionProfile } from '$lib/types';
  import { errorMessage } from '$lib/utils/errors';
  import {
    copyPolymorphic,
    copyRelation,
    databasesUsed,
    polymorphicExists,
    relationExists,
    relationsForConnection,
    type DatabaseMap,
  } from '$lib/utils/copyVirtualRelations';

  interface Props {
    source: ConnectionProfile;
    onclose: () => void;
    onsuccess: (_copied: number, _skipped: number) => void;
  }

  let { source, onclose, onsuccess }: Props = $props();

  const connectionStore = useConnections();
  const vrStore = useVirtualRelations();

  const picked = $derived(
    relationsForConnection(source.id, vrStore.relations, vrStore.polymorphicRelations),
  );
  const sourceDbs = $derived(databasesUsed(source.id, picked.relations, picked.polymorphic));

  const targets = $derived(connectionStore.profiles.filter((p) => p.id !== source.id));
  let targetId = $state(untrack(() => targets[0]?.id ?? ''));
  let dbMap = $state<DatabaseMap>({});
  let targetDbs = $state<string[]>([]);
  let selected = $state(
    untrack(
      () => new Set([...picked.relations.map((r) => r.id), ...picked.polymorphic.map((p) => p.id)]),
    ),
  );
  let copying = $state(false);
  let error = $state<string | null>(null);

  // Suggest the target's database names (only if it's already connected).
  $effect(() => {
    const id = targetId;
    targetDbs = [];
    if (!id || !connectionStore.isActive(id)) return;
    schemaApi
      .listDatabases(id)
      .then((dbs) => {
        if (targetId === id) targetDbs = dbs;
      })
      .catch(() => {});
  });

  function toggle(id: string): void {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    selected = next;
  }

  const total = $derived(picked.relations.length + picked.polymorphic.length);

  function toggleAll(): void {
    selected =
      selected.size === total
        ? new Set()
        : new Set([...picked.relations.map((r) => r.id), ...picked.polymorphic.map((p) => p.id)]);
  }

  function describeRef(ref: ColumnRef): string {
    const conn =
      ref.connectionId === source.id
        ? ''
        : `${connectionStore.getById(ref.connectionId)?.name ?? 'other connection'}: `;
    return `${conn}${ref.table}.${ref.column}`;
  }

  async function handleCopy(): Promise<void> {
    if (!targetId || selected.size === 0) return;
    copying = true;
    error = null;
    let copied = 0;
    let skipped = 0;
    try {
      for (const r of picked.relations) {
        if (!selected.has(r.id)) continue;
        const copy = copyRelation(r, source.id, targetId, dbMap);
        if (relationExists(copy, vrStore.relations)) {
          skipped++;
          continue;
        }
        await vrStore.add(copy);
        copied++;
      }
      for (const p of picked.polymorphic) {
        if (!selected.has(p.id)) continue;
        const copy = copyPolymorphic(p, source.id, targetId, dbMap);
        if (polymorphicExists(copy, vrStore.polymorphicRelations)) {
          skipped++;
          continue;
        }
        await vrStore.addPolymorphic(copy);
        copied++;
      }
      onsuccess(copied, skipped);
    } catch (err) {
      error = `${copied > 0 ? `Copied ${copied}, then failed: ` : ''}${errorMessage(err)}`;
    } finally {
      copying = false;
    }
  }
</script>

<Modal label="Copy Virtual Relations" onbackdropclick={copying ? undefined : onclose}>
  <div class="copy-dialog">
    <p class="description">
      Copy virtual relations from <strong>{source.name}</strong> to another connection. Ones that already
      exist there are skipped.
    </p>

    {#if total === 0}
      <p class="empty">{source.name} has no virtual relations.</p>
    {:else if targets.length === 0}
      <p class="empty">There's no other connection to copy to.</p>
    {:else}
      <div class="field">
        <span class="field-label">Copy to</span>
        <Select
          bind:value={targetId}
          options={targets.map((t) => ({ value: t.id, label: t.name }))}
          aria-label="Target connection"
          searchable
        />
      </div>

      {#if sourceDbs.length > 0}
        <div class="field">
          <span class="field-label">Databases</span>
          <div class="db-map">
            {#each sourceDbs as db (db)}
              <span class="db-from" title={db}>{db}</span>
              <span class="db-arrow" aria-hidden="true">→</span>
              <ComboInput
                value={dbMap[db] ?? db}
                suggestions={targetDbs}
                placeholder={db}
                onchange={(v) => (dbMap = { ...dbMap, [db]: v.trim() })}
              />
            {/each}
          </div>
        </div>
      {/if}

      <div class="rel-list">
        <div class="list-header">
          <button class="toggle-all" onclick={toggleAll}>
            {selected.size === total ? 'Deselect all' : 'Select all'}
          </button>
          <span class="count">{selected.size} / {total} selected</span>
        </div>
        <div class="list-items">
          {#each picked.relations as r (r.id)}
            <label class="rel-row">
              <Checkbox checked={selected.has(r.id)} onchange={() => toggle(r.id)} />
              <span class="rel-text">
                {describeRef(r.from)} → {describeRef(r.to)}
                {#if r.label}<span class="rel-label">{r.label}</span>{/if}
              </span>
            </label>
          {/each}
          {#each picked.polymorphic as p (p.id)}
            <label class="rel-row">
              <Checkbox checked={selected.has(p.id)} onchange={() => toggle(p.id)} />
              <span class="rel-text">
                {p.table}.{p.typeColumn}/{p.valueColumn}
                <span class="rel-label">polymorphic · {p.mappings.length} types</span>
                {#if p.label}<span class="rel-label">{p.label}</span>{/if}
              </span>
            </label>
          {/each}
        </div>
      </div>
    {/if}

    {#if error}<p class="error">{error}</p>{/if}

    <div class="actions">
      <button class="btn-secondary" onclick={onclose} disabled={copying}>Cancel</button>
      <button
        class="btn-primary"
        onclick={handleCopy}
        disabled={!targetId || selected.size === 0 || copying || total === 0}
      >
        {copying ? 'Copying…' : `Copy ${selected.size > 0 ? selected.size : ''}`}
      </button>
    </div>
  </div>
</Modal>

<style>
  .copy-dialog {
    display: flex;
    flex-direction: column;
    gap: 16px;
    width: min(560px, calc(100vw - 48px));
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    padding: 20px;
  }

  .description,
  .empty {
    margin: 0;
    font-size: 13px;
    color: var(--color-text-muted);
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  .field-label {
    font-size: 12px;
    font-weight: var(--font-weight-medium);
    color: var(--color-text-secondary);
  }

  .db-map {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto minmax(0, 1.4fr);
    align-items: center;
    gap: 6px 8px;
  }

  .db-from {
    font-family: var(--font-family-mono);
    font-size: 12px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .db-arrow {
    color: var(--color-text-muted);
  }

  .rel-list {
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .list-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: 6px 10px;
    background: var(--color-surface-raised);
    border-bottom: 1px solid var(--color-border);
    font-size: 12px;
  }

  .toggle-all {
    background: none;
    border: none;
    padding: 0;
    cursor: pointer;
    color: var(--color-accent);
    font-size: 12px;
  }

  .count {
    color: var(--color-text-muted);
  }

  .list-items {
    max-height: 240px;
    overflow-y: auto;
  }

  .rel-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 7px 10px;
    font-size: 12px;
    font-family: var(--font-family-mono);
    border-bottom: 1px solid var(--color-border);
    cursor: pointer;
  }

  .rel-row:last-child {
    border-bottom: none;
  }

  .rel-row:hover {
    background: var(--color-surface-hover);
  }

  .rel-text {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .rel-label {
    margin-left: 6px;
    font-family: var(--font-family-ui);
    color: var(--color-text-muted);
  }

  .error {
    margin: 0;
    font-size: 12px;
    color: var(--color-danger);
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
