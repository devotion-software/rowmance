<!--
  RestoredTabPlaceholder — shown in place of a tab reopened from the last session
  until the user opens its connection (or, for a dashboard, asks to load it), so
  starting Rowmance never connects to a database by itself.
-->
<script lang="ts">
  import type { PanelKind } from '$lib/types';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useDashboards } from '$lib/stores/dashboards.svelte';
  import { contentConnectionId } from '$lib/utils/sessionSnapshot';
  import { errorMessage } from '$lib/utils/errors';

  interface Props {
    content: PanelKind;
    onload: () => void;
  }

  const { content, onload }: Props = $props();

  const connections = useConnections();
  const dashboards = useDashboards();

  const connectionId = $derived(contentConnectionId(content));
  const profile = $derived(connectionId ? connections.getById(connectionId) : undefined);
  const connecting = $derived(connectionId ? connections.connectingIds.has(connectionId) : false);
  let error = $state<string | null>(null);

  const title = $derived.by(() => {
    switch (content.kind) {
      case 'table_browser':
      case 'table_structure':
        return content.table;
      case 'ddl_viewer':
        return content.objectName;
      case 'erd':
        return content.database ? `ER diagram: ${content.database}` : 'ER diagram';
      case 'user_manager':
        return 'Users';
      case 'server_admin':
        return 'Server admin';
      case 'dashboard':
        return dashboards.getById(content.dashboardId)?.name ?? 'Dashboard';
      case 'chart':
        return content.sourceLabel ?? content.initialConfig?.title ?? 'Chart';
      default:
        return 'Tab';
    }
  });

  async function connect() {
    if (!connectionId) return;
    error = null;
    try {
      await connections.connect(connectionId);
    } catch (err) {
      error = errorMessage(err);
    }
  }
</script>

<div class="restored-tab">
  <p class="restored-title">{title}</p>
  <p class="restored-hint">Reopened from your last session.</p>
  {#if content.kind === 'dashboard'}
    <button class="restored-action" onclick={onload}>Load dashboard</button>
  {:else if content.kind === 'chart' && !connectionId}
    <button class="restored-action" onclick={onload}>Load chart</button>
  {:else if connectionId}
    <button class="restored-action" onclick={connect} disabled={connecting}>
      {connecting ? 'Connecting…' : `Connect to ${profile?.name ?? 'database'}`}
    </button>
    {#if error}
      <p class="restored-error">{error}</p>
    {/if}
  {/if}
</div>

<style>
  .restored-tab {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-2);
    padding: var(--spacing-6);
    text-align: center;
  }

  .restored-title {
    margin: 0;
    font-size: var(--font-size-md);
    font-weight: 600;
    color: var(--color-text-primary);
    word-break: break-word;
  }

  .restored-hint {
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .restored-action {
    margin-top: var(--spacing-1);
    padding: var(--spacing-1) var(--spacing-3);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-secondary);
    color: var(--color-text-primary);
    font-size: var(--font-size-sm);
    cursor: pointer;
  }

  .restored-action:hover:not(:disabled) {
    background: var(--color-bg-hover);
  }

  .restored-action:disabled {
    cursor: default;
    opacity: 0.6;
  }

  .restored-error {
    margin: 0;
    max-width: 480px;
    font-size: var(--font-size-sm);
    color: var(--color-danger);
    word-break: break-word;
  }
</style>
