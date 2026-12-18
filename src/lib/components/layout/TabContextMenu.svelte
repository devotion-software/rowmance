<script lang="ts">
  import { usePanels } from '$lib/stores/panels.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import ContextMenu from '$lib/components/ui/ContextMenu.svelte';
  import CtxItem from '$lib/components/ui/CtxItem.svelte';
  import CtxSep from '$lib/components/ui/CtxSep.svelte';
  import CtxSubmenuItem from '$lib/components/ui/CtxSubmenuItem.svelte';
  import { useTabGroups } from '$lib/stores/tabGroups.svelte';
  import { useToast } from '$lib/stores/toast.svelte';
  import {
    generateSqlSelectAll,
    generateSqlSelectFirst,
    generateSqlInsert,
    generateSqlUpdate,
    generateSqlDelete,
  } from '$lib/utils/tab-sql-generation';
  import type { OpenItem } from '$lib/stores/panels.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { queryEditorCache } from '$lib/stores/queryEditorState';
  import type { PanelKind } from '$lib/types';

  interface Props {
    item: OpenItem;
    splitId: string;
    x: number;
    y: number;
    open: boolean;
    minWidth?: number;
    onclose: () => void;
    onrename: (_item: OpenItem) => void;
    onclosebefore: (_itemId: string) => void;
    oncloseafter: (_itemId: string) => void;
    oncloseothers: (_itemId: string) => void;
  }

  const {
    item,
    splitId,
    x,
    y,
    open,
    minWidth,
    onclose,
    onrename,
    onclosebefore,
    oncloseafter,
    oncloseothers,
  }: Props = $props();

  const panelStore = usePanels();
  const connectionStore = useConnections();
  const settingsStore = useSettings();
  const tabGroups = useTabGroups();
  const toast = useToast();

  async function openTabGroup(id: string, name: string): Promise<void> {
    onclose();
    const count = await tabGroups.open(id);
    if (count === 0) toast.addToast(`Nothing to open in "${name}"`, 'info');
  }

  const splitItems = $derived(panelStore.getSplitItems(splitId));
  const itemIndex = $derived(splitItems.findIndex((i) => i.id === item.id));
  const hasBefore = $derived(itemIndex > 0);
  const hasAfter = $derived(itemIndex >= 0 && itemIndex < splitItems.length - 1);
  const isTabBar = $derived(settingsStore.settings.openItemsLocation === 'top');
  const beforeLabel = $derived(isTabBar ? 'Close tabs to the left' : 'Close tabs above');
  const afterLabel = $derived(isTabBar ? 'Close tabs to the right' : 'Close tabs below');

  const COPYABLE_KINDS = new Set([
    'query_editor',
    'table_browser',
    'table_structure',
    'ddl_viewer',
  ]);
  const canOpenCopy = $derived(COPYABLE_KINDS.has(item.content.kind));

  /**
   * Content for a copy of this tab. A query editor copy takes the editor's
   * current text and is detached from any saved query, so the two tabs can't
   * overwrite the same file.
   */
  function copyContent(): PanelKind {
    const content = item.content;
    if (content.kind !== 'query_editor') return content;
    const cached = content.editorId ? queryEditorCache.get(content.editorId) : undefined;
    return {
      kind: 'query_editor',
      connectionId: content.connectionId,
      database: content.database,
      initialSql: cached?.sql ?? content.initialSql,
      initialDescription: cached?.description ?? content.initialDescription,
      initialAnnotations: cached?.annotations ?? content.initialAnnotations,
    };
  }
</script>

<ContextMenu {x} {y} {open} {onclose} {minWidth}>
  {#if canOpenCopy}
    <CtxItem
      onclick={() => {
        const id = item.id;
        const content = copyContent();
        onclose();
        panelStore.duplicateItem(id, content);
      }}>Open copy</CtxItem
    >
    <CtxSep />
  {/if}
  {#if item.content.kind === 'query_editor' && item.content.savedQueryId}
    <CtxItem
      onclick={() => {
        onclose();
        onrename(item);
      }}>Rename</CtxItem
    >
    <CtxSep />
  {/if}
  {#if item.content.kind === 'table_browser'}
    {@const tb = item.content}
    <CtxItem
      onclick={() => {
        onclose();
        generateSqlSelectAll(tb.connectionId, tb.database, tb.table, connectionStore, panelStore);
      }}>Select All Rows</CtxItem
    >
    <CtxItem
      onclick={() => {
        onclose();
        generateSqlSelectFirst(tb.connectionId, tb.database, tb.table, connectionStore, panelStore);
      }}>Select First N Rows</CtxItem
    >
    <CtxItem
      onclick={async () => {
        onclose();
        await generateSqlInsert(
          tb.connectionId,
          tb.database,
          tb.table,
          connectionStore,
          panelStore,
        );
      }}>Insert Row</CtxItem
    >
    <CtxItem
      onclick={async () => {
        onclose();
        await generateSqlUpdate(
          tb.connectionId,
          tb.database,
          tb.table,
          connectionStore,
          panelStore,
        );
      }}>Update Rows</CtxItem
    >
    <CtxItem
      onclick={async () => {
        onclose();
        await generateSqlDelete(
          tb.connectionId,
          tb.database,
          tb.table,
          connectionStore,
          panelStore,
        );
      }}>Delete Rows</CtxItem
    >
    <CtxSep />
  {/if}
  {#if hasBefore}
    <CtxItem
      onclick={() => {
        const id = item.id;
        onclose();
        onclosebefore(id);
      }}>{beforeLabel}</CtxItem
    >
  {/if}
  {#if hasAfter}
    <CtxItem
      onclick={() => {
        const id = item.id;
        onclose();
        oncloseafter(id);
      }}>{afterLabel}</CtxItem
    >
  {/if}
  {#if splitItems.length > 1}
    <CtxItem
      onclick={() => {
        const id = item.id;
        onclose();
        oncloseothers(id);
      }}>Close other tabs</CtxItem
    >
  {/if}
  {#if splitItems.length > 1}
    <CtxItem
      onclick={() => {
        onclose();
        panelStore.closeSavedItems(splitId);
      }}>Close saved tabs</CtxItem
    >
  {/if}
  {#if 'connectionId' in item.content}
    <CtxItem
      onclick={() => {
        const connId = (item.content as { connectionId: string }).connectionId;
        onclose();
        panelStore.closeItemsForConnection(connId);
      }}>Close all tabs for this connection</CtxItem
    >
  {/if}
  {#if panelStore.splitCount > 1}
    {#each panelStore.getAllLeafIds().filter((id) => id !== splitId) as otherSplitId}
      <CtxItem
        onclick={() => {
          const id = item.id;
          onclose();
          panelStore.moveItemToSplit(id, otherSplitId);
        }}>Move to {panelStore.getSplitLabel(otherSplitId)}</CtxItem
      >
    {/each}
    {#each panelStore.getAllLeafIds().filter((id) => id !== splitId) as otherSplitId}
      <CtxItem
        onclick={() => {
          const content = item.content;
          onclose();
          panelStore.copyItemToSplit(content, otherSplitId);
        }}>Open copy in {panelStore.getSplitLabel(otherSplitId)}</CtxItem
      >
    {/each}
    <CtxItem
      onclick={() => {
        onclose();
        panelStore.closeSplit(splitId);
      }}>Close split</CtxItem
    >
  {/if}
  <CtxSep />
  <CtxSubmenuItem label="Tab Groups">
    <CtxItem
      onclick={() => {
        onclose();
        tabGroups.openSaveDialog();
      }}>Save Tabs as Group…</CtxItem
    >
    {#if tabGroups.groups.length > 0}
      <CtxSep />
      {#each tabGroups.groups as group (group.id)}
        <CtxItem onclick={() => void openTabGroup(group.id, group.name)}
          >Open “{group.name}” ({group.tabCount})</CtxItem
        >
      {/each}
      <CtxSep />
      <CtxSubmenuItem label="Delete Group">
        {#each tabGroups.groups as group (group.id)}
          <CtxItem
            danger
            onclick={() => {
              tabGroups.remove(group.id);
              toast.addToast(`Deleted tab group "${group.name}"`, 'info');
            }}>{group.name}</CtxItem
          >
        {/each}
      </CtxSubmenuItem>
    {/if}
  </CtxSubmenuItem>
</ContextMenu>
