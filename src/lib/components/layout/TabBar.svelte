<!--
  TabBar — horizontal open-items tab strip rendered at the top of each split.
  Shown when openItemsLocation === 'top'. Displays items for a single split.
-->
<script lang="ts">
  import { suppressTextSelection } from '$lib/utils/suppressTextSelection';
  import { usePanels, dirtyKeyForContent } from '$lib/stores/panels.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import {
    closeConfirmEnabled,
    closeConfirmSettingKeys,
    dontAskAgainLabel,
  } from '$lib/utils/closeConfirm';
  import type { OpenItem } from '$lib/stores/panels.svelte';
  import { useTabDrag } from '$lib/stores/tabDragState.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useAiChat } from '$lib/stores/aiChat.svelte';
  import type { PanelKind } from '$lib/types';
  import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
  import { clearTablePendingState } from '$lib/components/table/TableBrowser.svelte';
  import * as savedQueriesApi from '$lib/tauri/saved_queries';
  import { queryEditorCache } from '$lib/stores/queryEditorState';
  import { useDashboards } from '$lib/stores/dashboards.svelte';
  import { panelLabel, ambiguousTableKeys, isTableAmbiguous } from '$lib/utils/panel-label';
  import PanelIcon from '$lib/components/layout/PanelIcon.svelte';
  import TabContextMenu from '$lib/components/layout/TabContextMenu.svelte';
  import CloseIcon from '$lib/components/icons/CloseIcon.svelte';
  import PlusIcon from '$lib/components/icons/PlusIcon.svelte';

  interface Props {
    splitId: string;
  }

  const { splitId }: Props = $props();

  const panelStore = usePanels();
  const tabDrag = useTabDrag();
  const connectionStore = useConnections();
  const dashboardsStore = useDashboards();
  const aiChat = useAiChat();

  function panelConnInfo(content: PanelKind): { color: string | null } | null {
    const connectionId =
      content.kind === 'ai_chat'
        ? aiChat.getById(content.conversationId)?.connectionId ?? null
        : 'connectionId' in content
          ? content.connectionId
          : null;
    if (!connectionId) return null;
    const conn = connectionStore.getById(connectionId);
    if (!conn) return null;
    return { color: conn.color };
  }
  const dashboardsById = $derived(new Map(dashboardsStore.dashboards.map((d) => [d.id, d])));
  const ambiguousTables = $derived(ambiguousTableKeys(panelStore.openItems));

  // Items for this split only
  const items = $derived(panelStore.getSplitItems(splitId));
  const focusedItemId = $derived(panelStore.getSplitFocusedItemId(splitId));
  const isThisSplitFocused = $derived(panelStore.focusedSplitId === splitId);

  const splitActiveContent = $derived.by(() => {
    const id = panelStore.getSplitFocusedItemId(splitId);
    const splitItems = panelStore.getSplitItems(splitId);
    return splitItems.find((i) => i.id === id)?.content;
  });
  const hasFocusedConnection = $derived(
    splitActiveContent !== undefined && 'connectionId' in splitActiveContent,
  );

  // ── Same-split drag state ─────────────────────────────────────────────────

  let dragId = $state<string | null>(null);
  let isDragging = $state(false);
  let dropTarget = $state<{ id: string; position: 'before' | 'after' } | null>(null);
  let crossSplitTarget = $state<string | null>(null); // target splitId for cross-split drop
  let pointerStartX = 0;

  $effect(() => {
    if (!dragId) return;

    function onMove(e: PointerEvent) {
      if (!isDragging && Math.abs(e.clientX - pointerStartX) > 4) {
        isDragging = true;
        tabDrag.start(dragId!, splitId);
      }
      if (!isDragging) return;

      const el = document.elementFromPoint(e.clientX, e.clientY);

      // Check for cross-split drop: tab in another split's TabBar
      const tabEl = el?.closest<HTMLElement>('[data-drag-id]');
      const targetTabId = tabEl?.dataset.dragId;
      const targetSplitAttr = tabEl?.dataset.splitId;
      if (targetSplitAttr && targetSplitAttr !== splitId) {
        crossSplitTarget = targetSplitAttr;
        dropTarget = null;
        return;
      }

      // Check for cross-split drop: anywhere over another split's content area
      const leafEl = el?.closest<HTMLElement>('[data-split-leaf-id]');
      const targetLeafSplitId = leafEl?.dataset.splitLeafId;
      if (targetLeafSplitId && targetLeafSplitId !== splitId) {
        crossSplitTarget = targetLeafSplitId;
        dropTarget = null;
        return;
      }

      crossSplitTarget = null;

      if (!targetTabId || targetTabId === dragId) {
        dropTarget = null;
        return;
      }

      const rect = tabEl!.getBoundingClientRect();
      const position = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      dropTarget = { id: targetTabId, position };
    }

    function onUp() {
      if (isDragging) {
        // tabDrag.isDragging will be false if a drop zone already handled this drop
        if (tabDrag.isDragging) {
          if (crossSplitTarget) {
            // Move to the other split
            panelStore.moveItemToSplit(dragId!, crossSplitTarget);
          } else if (dropTarget) {
            panelStore.reorderOpenItems(dragId!, dropTarget.id, dropTarget.position, splitId);
          }
          tabDrag.end();
        }
      }
      dragId = null;
      isDragging = false;
      dropTarget = null;
      crossSplitTarget = null;
    }

    window.addEventListener('pointermove', onMove);
    suppressTextSelection();
    window.addEventListener('pointerup', onUp);

    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  });

  function onPointerDown(e: PointerEvent, id: string) {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('.close-btn')) return;
    pointerStartX = e.clientX;
    dragId = id;
    // Release implicit pointer capture so pointerup fires on the element actually
    // under the pointer, letting split-leaf's onpointerup handle cross-split drops.
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  }

  let confirmCloseItemId = $state<string | null>(null);

  // ── Context menu ──────────────────────────────────────────────────────────

  let contextMenuItemId = $state<string | null>(null);
  let contextMenuTop = $state(0);
  let contextMenuLeft = $state(0);

  function onContextMenu(e: MouseEvent, item: OpenItem) {
    const hasConnection = 'connectionId' in item.content;
    const hasSavedQuery = item.content.kind === 'query_editor' && !!item.content.savedQueryId;
    const hasOtherTabs = panelStore.getSplitItems(splitId).length > 1;
    const hasOtherSplits = panelStore.splitCount > 1;
    if (!hasConnection && !hasSavedQuery && !hasOtherTabs && !hasOtherSplits) return;
    e.preventDefault();
    contextMenuItemId = item.id;
    contextMenuTop = e.clientY;
    contextMenuLeft = e.clientX;
  }

  // ── Rename ────────────────────────────────────────────────────────────────

  let renamingItemId = $state<string | null>(null);
  let renameValue = $state('');
  let renameInputEl = $state<HTMLInputElement | undefined>(undefined);

  $effect(() => {
    if (!renamingItemId) return;
    requestAnimationFrame(() => {
      renameInputEl?.focus();
      renameInputEl?.select();
    });
  });

  async function commitRename(item: OpenItem) {
    if (!renameValue.trim() || item.content.kind !== 'query_editor' || !item.content.savedQueryId) {
      renamingItemId = null;
      return;
    }
    const name = renameValue.trim();
    const currentSql = item.content.editorId
      ? (queryEditorCache.get(item.content.editorId)?.sql ?? item.content.initialSql ?? '')
      : (item.content.initialSql ?? '');
    const currentDescription = item.content.editorId
      ? (queryEditorCache.get(item.content.editorId)?.description ??
        item.content.initialDescription ??
        null)
      : (item.content.initialDescription ?? null);
    const currentAnnotations = item.content.editorId
      ? (queryEditorCache.get(item.content.editorId)?.annotations ??
        item.content.initialAnnotations ??
        null)
      : (item.content.initialAnnotations ?? null);
    try {
      const updated = await savedQueriesApi.fileUpdateSavedQuery(item.content.savedQueryId, {
        name,
        sql: currentSql,
        description: currentDescription,
        annotations: currentAnnotations,
        connectionId: item.content.connectionId,
      });
      if (updated.id !== item.content.savedQueryId && item.content.editorId) {
        panelStore.updateQueryEditorMeta(item.content.editorId, { savedQueryId: updated.id });
      }
    } catch {
      /* ignore */
    }
    if (item.content.editorId) {
      panelStore.updateQueryEditorMeta(item.content.editorId, { savedQueryName: name });
    }
    renamingItemId = null;
  }

  function itemIsDirty(item: OpenItem): boolean {
    const key = dirtyKeyForContent(item.content, item.id);
    return key ? panelStore.isItemDirty(key) : false;
  }

  const closeSettingsStore = useSettings();

  /** Whether closing this item should show the unsaved-changes dialog. */
  function needsCloseConfirm(item: OpenItem): boolean {
    return itemIsDirty(item) && closeConfirmEnabled(item.content, closeSettingsStore.settings);
  }

  function discardAndClose(item: OpenItem): void {
    const key = dirtyKeyForContent(item.content, item.id);
    if (key) {
      clearTablePendingState(key);
      panelStore.setItemDirty(key, false);
    }
    panelStore.closeOpenItem(item.id);
  }

  /** Close a tab, asking first if it has unsaved changes and the setting says to. */
  function requestClose(item: OpenItem): void {
    if (needsCloseConfirm(item)) confirmCloseItemId = item.id;
    else discardAndClose(item);
  }

  function turnOffCloseConfirm(items: OpenItem[]): void {
    for (const key of closeConfirmSettingKeys(items.map((i) => i.content))) {
      closeSettingsStore.set(key, false);
    }
  }

  // ── Bulk close (from context menu) ──────────────────────────────────────────

  type BulkCloseAction = 'before' | 'after' | 'others';
  let pendingBulkClose = $state<{ action: BulkCloseAction; itemId: string } | null>(null);

  function itemsForBulkClose(action: BulkCloseAction, itemId: string): OpenItem[] {
    const idx = items.findIndex((i) => i.id === itemId);
    if (idx < 0) return [];
    if (action === 'before') return items.slice(0, idx);
    if (action === 'after') return items.slice(idx + 1);
    return items.filter((i) => i.id !== itemId);
  }

  function performBulkClose(action: BulkCloseAction, itemId: string) {
    for (const item of itemsForBulkClose(action, itemId)) {
      const key = dirtyKeyForContent(item.content, item.id);
      if (key) {
        clearTablePendingState(key);
        panelStore.setItemDirty(key, false);
      }
    }
    if (action === 'before') panelStore.closeItemsBefore(itemId);
    else if (action === 'after') panelStore.closeItemsAfter(itemId);
    else panelStore.closeOtherItems(itemId);
  }

  function requestBulkClose(action: BulkCloseAction, itemId: string) {
    const hasDirty = itemsForBulkClose(action, itemId).some(needsCloseConfirm);
    if (hasDirty) {
      pendingBulkClose = { action, itemId };
    } else {
      performBulkClose(action, itemId);
    }
  }

  function openNewQueryEditor() {
    if (!splitActiveContent) return;
    const connectionId =
      'connectionId' in splitActiveContent ? splitActiveContent.connectionId : null;
    if (connectionId) panelStore.openInSplit({ kind: 'query_editor', connectionId }, splitId);
  }
</script>

<div class="tab-bar" class:is-dragging={isDragging} class:split-focused={isThisSplitFocused}>
  <div class="tabs-scroll">
    {#each items as item (item.id)}
      {@const isFocused = item.id === focusedItemId}
      {@const connInfo = panelConnInfo(item.content)}
      {#if dropTarget?.id === item.id && dropTarget.position === 'before'}
        <div class="drop-indicator" aria-hidden="true"></div>
      {/if}
      <div
        class="tab"
        class:focused={isFocused}
        class:dragging={isDragging && dragId === item.id}
        role="tab"
        aria-selected={isFocused}
        data-drag-id={item.id}
        data-split-id={splitId}
        onclick={() => {
          panelStore.focusSplit(splitId);
          panelStore.showItem(item);
        }}
        onkeydown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            panelStore.focusSplit(splitId);
            panelStore.showItem(item);
            return;
          }
          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            const container = (e.currentTarget as HTMLElement).closest('.tabs-scroll');
            const tabs = Array.from(container?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []);
            const idx = tabs.indexOf(e.currentTarget as HTMLElement);
            const next = e.key === 'ArrowRight' ? idx + 1 : idx - 1;
            tabs[next]?.focus();
            return;
          }
          if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            requestClose(item);
          }
        }}
        onpointerdown={(e) => onPointerDown(e, item.id)}
        oncontextmenu={(e) => onContextMenu(e, item)}
        ondblclick={() => {
          if (item.content.kind === 'query_editor' && item.content.savedQueryId) {
            renamingItemId = item.id;
            renameValue = item.content.savedQueryName ?? 'Query';
          }
        }}
        tabindex="0"
      >
        <span
          class="conn-dot"
          style={connInfo
            ? `background:${connInfo.color ?? 'var(--color-accent)'}`
            : 'background:transparent'}
          aria-hidden="true"
        ></span>
        <span class="tab-icon" aria-hidden="true">
          <PanelIcon content={item.content} size={13} />
        </span>
        {#if renamingItemId === item.id}
          <input
            bind:this={renameInputEl}
            bind:value={renameValue}
            class="rename-input"
            type="text"
            maxlength="120"
            autocomplete="off"
            spellcheck={false}
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitRename(item);
              }
              if (e.key === 'Escape') {
                renamingItemId = null;
              }
            }}
            onblur={() => commitRename(item)}
          />
        {:else}
          {@const qualify = isTableAmbiguous(item.content, ambiguousTables)}
          <span class="tab-label" title={panelLabel(item.content, dashboardsById, qualify)}
            >{panelLabel(item.content, dashboardsById, qualify)}</span
          >
        {/if}
        {#if itemIsDirty(item)}
          <span class="dirty-dot" title="Unsaved changes" aria-label="Has unsaved changes"></span>
        {/if}
        <button
          class="close-btn"
          aria-label="Close tab"
          onclick={(e) => {
            e.stopPropagation();
            requestClose(item);
          }}
        >
          <CloseIcon width={11} height={11} strokeWidth={2} />
        </button>
      </div>
      {#if dropTarget?.id === item.id && dropTarget.position === 'after'}
        <div class="drop-indicator" aria-hidden="true"></div>
      {/if}
    {/each}
  </div>

  {#if hasFocusedConnection}
    <button
      class="new-tab-btn"
      onclick={openNewQueryEditor}
      title="New Query Editor (⌘N)"
      aria-label="New query editor"
    >
      <PlusIcon width={11} height={11} strokeWidth={1} />
    </button>
  {/if}
</div>

{#if contextMenuItemId !== null}
  {@const contextItem = items.find((i) => i.id === contextMenuItemId)}
  {#if contextItem}
    <TabContextMenu
      item={contextItem}
      {splitId}
      x={contextMenuLeft}
      y={contextMenuTop}
      open={true}
      minWidth={200}
      onclose={() => (contextMenuItemId = null)}
      onrename={(item) => {
        renamingItemId = item.id;
        renameValue =
          item.content.kind === 'query_editor' ? (item.content.savedQueryName ?? 'Query') : '';
      }}
      onclosebefore={(id) => requestBulkClose('before', id)}
      oncloseafter={(id) => requestBulkClose('after', id)}
      oncloseothers={(id) => requestBulkClose('others', id)}
    />
  {/if}
{/if}

{#if confirmCloseItemId !== null}
  {@const itemToClose = items.find((i) => i.id === confirmCloseItemId)}
  {#if itemToClose}
    <ConfirmDialog
      title="Close tab"
      message="This tab has unsaved changes. Close anyway?"
      confirmText="Close"
      cancelText="Cancel"
      danger={true}
      dontAskAgainLabel={dontAskAgainLabel([itemToClose.content])}
      onconfirm={(dontAsk) => {
        if (dontAsk) turnOffCloseConfirm([itemToClose]);
        discardAndClose(itemToClose);
        confirmCloseItemId = null;
      }}
      oncancel={() => {
        confirmCloseItemId = null;
      }}
    />
  {/if}
{/if}

{#if pendingBulkClose !== null}
  {@const dirtyItems = itemsForBulkClose(
    pendingBulkClose.action,
    pendingBulkClose.itemId,
  ).filter(needsCloseConfirm)}
  {@const dirtyCount = dirtyItems.length}
  <ConfirmDialog
    title="Close tabs"
    message={`${dirtyCount} tab${dirtyCount === 1 ? '' : 's'} ${dirtyCount === 1 ? 'has' : 'have'} unsaved changes. Close anyway?`}
    confirmText="Close"
    cancelText="Cancel"
    danger={true}
    dontAskAgainLabel={dontAskAgainLabel(dirtyItems.map((i) => i.content))}
    onconfirm={(dontAsk) => {
      if (dontAsk) turnOffCloseConfirm(dirtyItems);
      performBulkClose(pendingBulkClose!.action, pendingBulkClose!.itemId);
      pendingBulkClose = null;
    }}
    oncancel={() => {
      pendingBulkClose = null;
    }}
  />
{/if}

<style>
  .tab-bar {
    display: flex;
    align-items: center;
    height: 36px;
    flex-shrink: 0;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
    overflow: hidden;
    position: relative;
  }

  .tab-bar.is-dragging {
    cursor: grabbing;
  }

  .tabs-scroll {
    display: flex;
    align-items: center;
    flex: 1;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    min-width: 0;
  }

  .tabs-scroll::-webkit-scrollbar {
    display: none;
  }

  .tab {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 0 10px;
    height: 36px;
    flex-shrink: 0;
    max-width: 200px;
    font-size: 12.5px;
    font-family: var(--font-family-ui);
    color: var(--color-text-secondary);
    background: transparent;
    border: none;
    border-right: 1px solid var(--color-border);
    cursor: pointer;
    -webkit-user-select: none;
    user-select: none;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
    position: relative;
  }

  .tab:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .tab.focused {
    background: var(--color-bg-primary);
    color: var(--color-accent);
    font-weight: 600;
    box-shadow: inset 0 -2px 0 var(--color-accent);
  }

  .tab.dragging {
    opacity: 0.4;
  }

  .drop-indicator {
    width: 2px;
    height: 24px;
    background: var(--color-accent);
    border-radius: var(--radius-xs);
    flex-shrink: 0;
    pointer-events: none;
  }

  .conn-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    flex-shrink: 0;
  }

  .tab-icon {
    flex-shrink: 0;
    display: flex;
    align-items: center;
  }

  .tab-label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    flex: 1;
    min-width: 0;
  }

  .dirty-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--color-warning, #f59e0b);
    flex-shrink: 0;
  }

  .close-btn {
    flex-shrink: 0;
    width: 16px;
    height: 16px;
    display: flex;
    align-items: center;
    justify-content: center;
    color: var(--color-text-muted);
    border-radius: var(--radius-sm);
    opacity: 0;
    transition:
      opacity var(--transition-fast),
      background var(--transition-fast);
  }

  .tab:hover .close-btn,
  .tab.focused .close-btn {
    opacity: 1;
  }

  .close-btn:hover {
    background: var(--color-bg-active);
    color: var(--color-text-primary);
  }

  .rename-input {
    flex: 1;
    min-width: 60px;
    height: 20px;
    padding: 0 var(--spacing-1);
    background: var(--color-bg-input, var(--color-bg-secondary));
    border: 1px solid var(--color-accent);
    border-radius: var(--radius-sm);
    color: var(--color-text-primary);
    font-size: 12.5px;
    font-family: var(--font-family-ui);
    outline: none;
  }

  .new-tab-btn {
    flex-shrink: 0;
    display: grid;
    place-items: center;
    width: 36px;
    height: 36px;
    border-left: 1px solid var(--color-border);
    background: transparent;
    color: var(--color-text-muted);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .new-tab-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }
</style>
