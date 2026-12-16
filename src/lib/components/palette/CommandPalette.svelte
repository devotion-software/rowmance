<!--
  CommandPalette — opens on Cmd+K / Ctrl+K.
  Fuzzy-searches over actions, connections, dashboards, and saved queries.
  Keyboard-navigable: Arrow Up/Down to move, Enter to execute, Escape to close.
-->
<script lang="ts">
  import Fuse from 'fuse.js';
  import { onMount, tick } from 'svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { usePanels } from '$lib/stores/panels.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { useDashboards } from '$lib/stores/dashboards.svelte';
  import { useAiChat } from '$lib/stores/aiChat.svelte';
  import {
    SHORTCUT_DEFINITIONS,
    isMac,
    useShortcuts,
    type ShortcutAction,
    type ShortcutLocation,
  } from '$lib/stores/shortcuts.svelte';
  import * as savedQueriesApi from '$lib/tauri/saved_queries';
  import { focusTrap } from '$lib/utils/focus-trap';
  import type { FileQuery } from '$lib/types';
  import {
    dispatchAppCommand,
    erdContent,
    formatShortcut,
    getPaletteCommands,
    isShortcutActionAvailable,
    tableViewContent,
    type PaletteCommandId,
    type PaletteContext,
  } from './palette-commands';

  interface Props {
    onclose: () => void;
  }

  const { onclose }: Props = $props();

  const connections = useConnections();
  const panels = usePanels();
  const settingsStore = useSettings();
  const dashboardsStore = useDashboards();
  const aiChat = useAiChat();
  const shortcuts = useShortcuts();

  let query = $state('');
  let selectedIndex = $state(0);
  let inputEl = $state<HTMLInputElement | undefined>(undefined);
  let listEl = $state<HTMLUListElement | undefined>(undefined);
  let savedQueries = $state<FileQuery[]>([]);

  onMount(() => {
    savedQueriesApi
      .fileListSavedQueries()
      .then((result) => {
        savedQueries = [...result.queries].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
      })
      .catch(() => {});
  });

  // ── Result items ──────────────────────────────────────────────────────────────

  type ResultItem =
    | {
        kind: 'action';
        action: ShortcutAction;
        label: string;
        shortcut: string;
        keywords: string[];
      }
    | {
        kind: 'command';
        command: PaletteCommandId;
        label: string;
        shortcut: string;
        keywords: string[];
      }
    | { kind: 'dashboard'; id: string; name: string }
    | { kind: 'saved_query'; query: FileQuery; name: string; sql: string }
    | { kind: 'new_editor'; connectionId: string; connectionName: string };

  // Query editor and table view commands are handled by those tabs, so they do
  // nothing elsewhere; global commands work from anywhere.
  const availableLocations = $derived.by<Set<ShortcutLocation>>(() => {
    const kind = panels.focusedPanel.content.kind;
    const locations = new Set<ShortcutLocation>(['global']);
    if (kind === 'query_editor') locations.add('query-editor');
    if (kind === 'table_browser') locations.add('table-view');
    return locations;
  });

  const paletteContext = $derived.by<PaletteContext>(() => {
    const focused = panels.focusedPanel.content;
    let connectionId: string | null = 'connectionId' in focused ? focused.connectionId : null;
    if (focused.kind === 'ai_chat') {
      connectionId = aiChat.getById(focused.conversationId)?.connectionId ?? null;
    }
    const profile = connectionId ? connections.getById(connectionId) : undefined;
    return {
      focused,
      connection: profile
        ? {
            id: profile.id,
            name: profile.name,
            connected: connections.isActive(profile.id),
            safeMode: profile.safeMode,
            supportsUserManagement: profile.dialectInfo.supportsUserManagement,
            transactionActive: connections.isTransactionActive(profile.id),
          }
        : null,
      theme: settingsStore.settings.theme,
      aiEnabled: settingsStore.settings.aiProvider !== 'none',
      isDev: import.meta.env.DEV,
    };
  });

  const allItems = $derived.by<ResultItem[]>(() => {
    const items: ResultItem[] = [];

    // Actions — only those that can run where the focused tab is.
    for (const def of SHORTCUT_DEFINITIONS) {
      if (!availableLocations.has(def.location)) continue;
      if (!isShortcutActionAvailable(def.action, paletteContext)) continue;
      items.push({
        kind: 'action',
        action: def.action,
        label: def.label,
        shortcut: shortcuts.getShortcut(def.action),
        keywords: [def.group],
      });
    }

    for (const cmd of getPaletteCommands(paletteContext)) {
      items.push({
        kind: 'command',
        command: cmd.command,
        label: cmd.label,
        shortcut: cmd.shortcut ?? '',
        keywords: cmd.keywords,
      });
    }

    // Connections (open new editor for each)
    for (const profile of connections.profiles) {
      items.push({
        kind: 'new_editor',
        connectionId: profile.id,
        connectionName: profile.name,
      });
    }

    for (const d of dashboardsStore.dashboards) {
      items.push({ kind: 'dashboard', id: d.id, name: d.name });
    }

    // Saved queries
    for (const sq of savedQueries) {
      items.push({ kind: 'saved_query', query: sq, name: sq.name, sql: sq.sql });
    }

    return items;
  });

  // ── Fuse.js instances ─────────────────────────────────────────────────────

  type ActionItem = Extract<ResultItem, { kind: 'action' | 'command' }>;
  type ConnectionItem = Extract<ResultItem, { kind: 'new_editor' }>;
  type DashboardItem = Extract<ResultItem, { kind: 'dashboard' }>;
  type SavedQueryItem = Extract<ResultItem, { kind: 'saved_query' }>;

  const fuseActions = $derived.by(() => {
    const items = allItems.filter(
      (i): i is ActionItem => i.kind === 'action' || i.kind === 'command',
    );
    return new Fuse(items, {
      keys: [
        { name: 'label', weight: 3 },
        { name: 'keywords', weight: 1 },
        { name: 'shortcut', weight: 1 },
      ],
      threshold: 0.4,
      includeScore: true,
    });
  });

  const fuseConnections = $derived.by(() => {
    const items = allItems.filter((i): i is ConnectionItem => i.kind === 'new_editor');
    return new Fuse(items, {
      keys: ['connectionName'],
      threshold: 0.4,
      includeScore: true,
    });
  });

  const fuseDashboards = $derived.by(() => {
    const items = allItems.filter((i): i is DashboardItem => i.kind === 'dashboard');
    return new Fuse(items, {
      keys: ['name'],
      threshold: 0.4,
      includeScore: true,
    });
  });

  const fuseSavedQueries = $derived.by(() => {
    const items = allItems.filter((i): i is SavedQueryItem => i.kind === 'saved_query');
    // Truncate sql to 100 chars for indexing (add a derived field)
    const withSnippet = items.map((sq) => ({ ...sq, sqlSnippet: sq.sql.slice(0, 100) }));
    const fuse = new Fuse(withSnippet, {
      keys: ['name', 'sqlSnippet'],
      threshold: 0.4,
      includeScore: true,
    });
    return { fuse, items };
  });

  const MAX_RESULTS = 50;

  const filtered = $derived.by<ResultItem[]>(() => {
    const q = query.trim();
    if (!q) return allItems.slice(0, MAX_RESULTS);

    const results: ResultItem[] = [];

    // Actions
    for (const r of fuseActions.search(q)) {
      results.push(r.item);
    }

    // Connections
    for (const r of fuseConnections.search(q)) {
      results.push(r.item);
    }

    for (const r of fuseDashboards.search(q)) {
      results.push(r.item);
    }

    // Saved queries — results include the enriched item with sqlSnippet;
    // reconstruct as SavedQueryItem by omitting the extra field.
    const { fuse: sqFuse } = fuseSavedQueries;
    for (const r of sqFuse.search(q)) {
      const { sqlSnippet: _unused, ...original } = r.item;
      results.push(original as SavedQueryItem);
    }

    return results.slice(0, MAX_RESULTS);
  });

  function itemLabel(item: ResultItem): string {
    switch (item.kind) {
      case 'action':
      case 'command':
        return item.label;
      case 'dashboard':
        return item.name;
      case 'saved_query':
        return item.name;
      case 'new_editor':
        return `Open editor — ${item.connectionName}`;
    }
  }

  function itemSubtitle(item: ResultItem): string {
    switch (item.kind) {
      case 'action':
      case 'command':
        return formatShortcut(item.shortcut, isMac);
      case 'dashboard':
        return 'Dashboard';
      case 'saved_query':
        return item.sql.slice(0, 60);
      case 'new_editor':
        return 'Query editor';
    }
  }

  function itemCategory(item: ResultItem): string {
    switch (item.kind) {
      case 'action':
      case 'command':
        return 'Actions';
      case 'dashboard':
        return 'Dashboards';
      case 'saved_query':
        return 'Saved Queries';
      case 'new_editor':
        return 'Connections';
    }
  }

  function openSavedQuery(q: FileQuery) {
    const existing = panels.openItems.find(
      (item) => item.content.kind === 'query_editor' && item.content.savedQueryId === q.id,
    );
    if (existing) {
      panels.showItem(existing);
      return;
    }
    const connectionId =
      q.connectionId ??
      connections.profiles.find((p) => connections.isActive(p.id))?.id ??
      connections.profiles[0]?.id ??
      '';
    panels.openInFocused({
      kind: 'query_editor',
      connectionId,
      database: q.database ?? undefined,
      initialSql: q.sql,
      initialDescription: q.description ?? undefined,
      initialAnnotations: q.annotations ?? undefined,
      savedQueryId: q.id,
      savedQueryName: q.name,
    });
  }

  async function runCommand(cmd: PaletteCommandId) {
    const { focused, connection } = paletteContext;
    switch (cmd.type) {
      case 'app':
        dispatchAppCommand(cmd.detail);
        break;
      case 'manage-connections':
        panels.openInFocused({ kind: 'connections' });
        break;
      case 'new-ai-chat':
        panels.openCopyInFocused({
          kind: 'ai_chat',
          conversationId: `draft-${crypto.randomUUID()}`,
        });
        break;
      case 'toggle-status-bar':
        settingsStore.set('statusBarVisible', !settingsStore.settings.statusBarVisible);
        break;
      case 'set-theme':
        settingsStore.set('theme', cmd.theme);
        break;
      case 'view-releases':
        panels.openInFocused({ kind: 'releases' });
        break;
      case 'speed-analysis':
        panels.openInFocused({ kind: 'speed_analysis' });
        break;
      case 'server-admin':
        if (connection) panels.openInFocused({ kind: 'server_admin', connectionId: connection.id });
        break;
      case 'manage-users':
        if (!connection) break;
        if (!connection.connected) await connections.connect(connection.id).catch(() => {});
        panels.openInFocused({ kind: 'user_manager', connectionId: connection.id });
        break;
      case 'toggle-safe-mode':
        if (connection) connections.toggleSafeMode(connection.id).catch(() => {});
        break;
      case 'open-erd': {
        const content = erdContent(focused);
        if (content) panels.openInFocused(content);
        break;
      }
      case 'table-view': {
        const content = tableViewContent(focused, cmd.mode);
        if (content) panels.replaceInFocused(content);
        break;
      }
      case 'import':
        document.dispatchEvent(new CustomEvent(`menu-import-${cmd.format}`));
        break;
    }
  }

  async function executeItem(item: ResultItem) {
    // Close first: tab handlers (e.g. the table browser) ignore shortcut actions
    // unless focus is back inside them, which happens when the palette unmounts.
    onclose();
    await tick();
    switch (item.kind) {
      case 'action':
        document.dispatchEvent(
          new CustomEvent('shortcut-action', {
            detail: { action: item.action },
            bubbles: true,
          }),
        );
        break;
      case 'command':
        await runCommand(item.command);
        break;
      case 'new_editor':
        panels.openInFocused({ kind: 'query_editor', connectionId: item.connectionId });
        break;
      case 'dashboard':
        panels.openInFocused({ kind: 'dashboard', dashboardId: item.id });
        break;
      case 'saved_query':
        openSavedQuery(item.query);
        break;
    }
  }

  function handleKeydown(e: KeyboardEvent) {
    const items = filtered;
    if (e.key === 'Escape') {
      onclose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIndex = (selectedIndex + 1) % Math.max(items.length, 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIndex = (selectedIndex - 1 + Math.max(items.length, 1)) % Math.max(items.length, 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = items[selectedIndex];
      if (item) executeItem(item);
    }
  }

  // Reset selection when query changes.
  $effect(() => {
    query; // track
    selectedIndex = 0;
  });

  // Keep the keyboard selection visible as it moves through a long list.
  $effect(() => {
    const rows = listEl?.querySelectorAll<HTMLElement>('.result-item');
    rows?.[selectedIndex]?.scrollIntoView?.({ block: 'nearest' });
  });

  // Focus input on mount.
  $effect(() => {
    inputEl?.focus();
  });

  // Group consecutive items by category.
  interface GroupedItem {
    item: ResultItem;
    showCategory: boolean;
  }

  const groupedItems = $derived.by<GroupedItem[]>(() => {
    let lastCat = '';
    return filtered.map((item) => {
      const cat = itemCategory(item);
      const showCategory = cat !== lastCat;
      lastCat = cat;
      return { item, showCategory };
    });
  });
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="backdrop"
  role="dialog"
  aria-modal="true"
  aria-label="Command Palette"
  tabindex="-1"
  onclick={(e) => {
    if (e.target === e.currentTarget) onclose();
  }}
>
  <div class="palette" use:focusTrap>
    <div class="search-row">
      <span class="search-icon" aria-hidden="true">⌘</span>
      <input
        class="search-input"
        type="text"
        placeholder="Search actions, connections, queries…"
        bind:value={query}
        bind:this={inputEl}
        autocomplete="off"
        spellcheck="false"
        aria-label="Command search"
        aria-autocomplete="list"
        aria-controls="palette-list"
      />
    </div>

    <ul id="palette-list" class="results-list" role="listbox" bind:this={listEl}>
      {#each groupedItems as { item, showCategory }, i (i)}
        {#if showCategory}
          <li class="category-label" role="presentation">
            {itemCategory(item)}
          </li>
        {/if}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          class="result-item"
          class:selected={i === selectedIndex}
          role="option"
          aria-selected={i === selectedIndex}
          onclick={() => executeItem(item)}
          onmouseenter={() => (selectedIndex = i)}
        >
          <span class="item-label">{itemLabel(item)}</span>
          {#if itemSubtitle(item)}
            <span class="item-subtitle">{itemSubtitle(item)}</span>
          {/if}
        </li>
      {:else}
        <li class="empty-item" role="presentation">No results</li>
      {/each}
    </ul>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.35);
    -webkit-backdrop-filter: blur(4px);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 15vh var(--spacing-4) 5vh;
    z-index: 500;
  }

  .palette {
    background: var(--color-bg-overlay);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-xl);
    box-shadow: var(--shadow-overlay);
    width: 560px;
    max-width: calc(100vw - var(--spacing-8));
    max-height: min(480px, 80vh);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .search-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-4) var(--spacing-3) 26px;
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .search-icon {
    color: var(--color-text-muted);
    font-size: var(--font-size-md);
    flex-shrink: 0;
  }

  .search-input {
    flex: 1;
    border: none;
    background: transparent;
    font-size: var(--font-size-md);
    color: var(--color-text-primary);
    outline: none;
    font-family: var(--font-family-ui);
  }

  .search-input::placeholder {
    color: var(--color-text-muted);
  }

  .results-list {
    flex: 1;
    overflow-y: auto;
    padding: var(--spacing-1) 0;
  }

  .category-label {
    padding: var(--spacing-1) var(--spacing-4);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .result-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-2);
    padding: var(--spacing-2) var(--spacing-4);
    cursor: pointer;
    transition: background var(--transition-fast);
  }

  .result-item.selected,
  .result-item:hover {
    background: var(--color-bg-hover);
  }

  .item-label {
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
  }

  .item-subtitle {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    font-family: var(--font-family-mono);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 200px;
  }

  .empty-item {
    padding: var(--spacing-4);
    text-align: center;
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
    font-style: italic;
  }
</style>
