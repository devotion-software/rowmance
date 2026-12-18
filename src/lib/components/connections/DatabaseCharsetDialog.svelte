<!--
  DatabaseCharsetDialog — view and change a database's default character set
  and collation (MySQL/MariaDB) or collation (SQL Server).
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import Modal from '$lib/components/Modal.svelte';
  import SqlHighlight from '$lib/components/ui/SqlHighlight.svelte';
  import CharsetCollationFields from './CharsetCollationFields.svelte';
  import { executeQuery } from '$lib/tauri/query';
  import { errorMessage } from '$lib/utils/errors';
  import {
    alterDatabaseSql,
    currentSettingsSql,
    parseSettings,
    validSettings,
    type CharsetSettings,
  } from '$lib/utils/dbCharset';
  import type { ObjectFamily } from '$lib/utils/dbObjects';
  import type { DialectInfo } from '$lib/types';

  interface Props {
    connectionId: string;
    family: ObjectFamily;
    database: string;
    dialect: DialectInfo;
    readOnly: boolean;
    onclose: () => void;
  }

  let { connectionId, family, database, dialect, readOnly, onclose }: Props = $props();

  let current = $state<CharsetSettings | null>(null);
  let charset = $state('');
  let collation = $state('');
  let saving = $state(false);
  let error = $state<string | null>(null);
  let saved = $state(false);

  async function loadCurrent(): Promise<void> {
    const sql = currentSettingsSql(family, database);
    if (!sql) return;
    try {
      const res = await executeQuery(connectionId, sql, 1, 1, null);
      if (res.error) throw new Error(res.error);
      current = parseSettings(res);
    } catch (err) {
      error = errorMessage(err);
    }
  }

  onMount(loadCurrent);

  const chosen = $derived<CharsetSettings>({
    charset: charset || null,
    collation: collation || null,
  });
  const sql = $derived(
    validSettings(chosen) ? alterDatabaseSql(family, database, chosen, dialect) : null,
  );

  async function save(): Promise<void> {
    if (!sql || saving) return;
    saving = true;
    error = null;
    saved = false;
    try {
      const res = await executeQuery(connectionId, sql, 1, 1, null, null, 'user');
      if (res.error) throw new Error(res.error);
      charset = '';
      collation = '';
      saved = true;
      await loadCurrent();
    } catch (err) {
      error = errorMessage(err);
    } finally {
      saving = false;
    }
  }
</script>

<Modal label="Character set and collation for {database}" onbackdropclick={onclose}>
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="create-modal-card"
    onkeydown={(e) => {
      if (e.key === 'Escape') onclose();
    }}
  >
    <div class="create-modal-title">
      {family === 'mysql' ? 'Character Set & Collation' : 'Collation'} · {database}
    </div>
    <div class="create-modal-body">
      <dl class="current">
        {#if family === 'mysql'}
          <dt>Character set</dt>
          <dd>{current?.charset ?? '…'}</dd>
        {/if}
        <dt>Collation</dt>
        <dd>{current?.collation ?? '…'}</dd>
      </dl>

      {#if !readOnly}
        <CharsetCollationFields
          {connectionId}
          {family}
          bind:charset
          bind:collation
          defaultLabel="Keep current"
          idPrefix="alter-db"
        />
        <p class="hint">
          {#if family === 'mysql'}
            This sets the defaults for new tables and columns; existing tables keep theirs (use
            ALTER TABLE … CONVERT TO CHARACTER SET to change one).
          {:else}
            Changing a database's collation needs no other connections to it, and doesn't change
            existing columns.
          {/if}
        </p>
        {#if sql}
          <pre class="sql"><SqlHighlight {sql} /></pre>
        {/if}
      {/if}

      {#if error}<div class="error">{error}</div>{/if}
      {#if saved}<div class="saved">Saved.</div>{/if}
    </div>
    <div class="create-modal-footer">
      <button class="btn" onclick={onclose}>Close</button>
      {#if !readOnly}
        <button class="btn btn--primary" onclick={save} disabled={!sql || saving}>
          {saving ? 'Saving…' : 'Save'}
        </button>
      {/if}
    </div>
  </div>
</Modal>

<style>
  .create-modal-card {
    width: min(480px, calc(100vw - 48px));
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    overflow: hidden;
  }

  .create-modal-title {
    padding: var(--spacing-3) var(--spacing-4);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
    border-bottom: 1px solid var(--color-border);
  }

  .create-modal-body {
    padding: var(--spacing-3) var(--spacing-4);
  }

  .create-modal-footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4);
    border-top: 1px solid var(--color-border);
  }

  .current {
    display: grid;
    grid-template-columns: max-content 1fr;
    gap: var(--spacing-1) var(--spacing-3);
    margin: 0 0 var(--spacing-2);
    font-size: var(--font-size-xs);
  }

  dt {
    color: var(--color-text-muted);
  }

  dd {
    margin: 0;
    font-family: var(--font-family-mono);
    color: var(--color-text-primary);
  }

  .hint {
    margin: var(--spacing-2) 0 0;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .sql {
    margin: var(--spacing-2) 0 0;
    padding: var(--spacing-2);
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    white-space: pre-wrap;
  }

  .error {
    margin-top: var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-danger);
  }

  .saved {
    margin-top: var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-success, var(--color-text-secondary));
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
