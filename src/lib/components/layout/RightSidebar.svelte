<!--
  RightSidebar — toggleable right panel with icon tabs.
  Only one panel is active at a time; clicking the active tab collapses the sidebar.
  Panels: Query History, Saved Queries, Column Inspector, Relations, JSON Viewer, Dashboards, AI Chats, Chart.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import ClockIcon from '$lib/components/icons/ClockIcon.svelte';
  import BookmarkIcon from '$lib/components/icons/BookmarkIcon.svelte';
  import SearchPlusIcon from '$lib/components/icons/SearchPlusIcon.svelte';
  import LinkIcon from '$lib/components/icons/LinkIcon.svelte';
  import JsonIcon from '$lib/components/icons/JsonIcon.svelte';
  import GridIcon from '$lib/components/icons/GridIcon.svelte';
  import ChatIcon from '$lib/components/icons/ChatIcon.svelte';
  import HistoryPanel from '$lib/components/history/HistoryPanel.svelte';
  import SavedQueriesPanel from '$lib/components/saved-queries/SavedQueriesPanel.svelte';
  import ColumnInspectorPanel from '$lib/components/schema/ColumnInspectorPanel.svelte';
  import RelationsPanel from '$lib/components/relations/RelationsPanel.svelte';
  import DashboardsPanel from '$lib/components/dashboard/DashboardsPanel.svelte';
  import JsonViewerPanel from '$lib/components/json/JsonViewerPanel.svelte';
  import AiChatPanel from '$lib/components/ai/AiChatPanel.svelte';
  import type { AppCommandDetail } from '$lib/components/palette/palette-commands';
  import type { Component } from 'svelte';
  import CtxMenuContainer from '$lib/components/ui/ContextMenu.svelte';
  import ChartIcon from '$lib/components/icons/ChartIcon.svelte';
  import ChartPanel from '$lib/components/chart/ChartPanel.svelte';
  import type { SerializedChartConfig } from '$lib/components/chart/ChartPanel.svelte';
  import CtxItem from '$lib/components/ui/CtxItem.svelte';
  import CtxSep from '$lib/components/ui/CtxSep.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { useChartData } from '$lib/stores/chartData.svelte';
  import { openChartTab } from '$lib/charts/openChart';
  import SavedChartsList from '$lib/components/chart/SavedChartsList.svelte';
  import { movePanel, orderPanels, toggleHidden } from '$lib/utils/panelOrder';

  type ActivePanel =
    | 'history'
    | 'saved'
    | 'column'
    | 'table-info'
    | 'relations'
    | 'json'
    | 'dashboards'
    | 'ai-chat'
    | 'chart'
    | null;

  interface Props {
    initialPanel?: ActivePanel;
    onPanelChange?: (_panel: ActivePanel) => void;
  }

  const { initialPanel = 'history', onPanelChange }: Props = $props();

  let activePanel = $state<ActivePanel>(untrack(() => initialPanel));

  // ── Panel order and visibility ─────────────────────────────────────────────

  type PanelId = Exclude<ActivePanel, null | 'table-info'>;

  interface PanelDef {
    id: PanelId;
    title: string;
    icon: Component<{ width?: number; height?: number }>;
    iconSize: number;
  }

  const PANELS: PanelDef[] = [
    { id: 'history', title: 'Query History', icon: ClockIcon, iconSize: 15 },
    { id: 'saved', title: 'Saved Queries', icon: BookmarkIcon, iconSize: 15 },
    { id: 'column', title: 'Column Inspector', icon: SearchPlusIcon, iconSize: 15 },
    { id: 'relations', title: 'Relations', icon: LinkIcon, iconSize: 15 },
    { id: 'json', title: 'JSON Viewer', icon: JsonIcon, iconSize: 15 },
    { id: 'dashboards', title: 'Dashboards', icon: GridIcon, iconSize: 13 },
    { id: 'ai-chat', title: 'AI Chats', icon: ChatIcon, iconSize: 15 },
    { id: 'chart', title: 'Chart', icon: ChartIcon, iconSize: 15 },
  ];
  const DEFAULT_ORDER = PANELS.map((p) => p.id);

  const settingsStore = useSettings();
  const chartStore = useChartData();

  const panelOrder = $derived(
    orderPanels(DEFAULT_ORDER, settingsStore.settings.rightSidebarPanelOrder ?? []),
  );
  const hiddenPanels = $derived(settingsStore.settings.rightSidebarHiddenPanels ?? []);
  const orderedPanels = $derived(
    panelOrder.map((id) => PANELS.find((p) => p.id === id)).filter((p) => p !== undefined),
  );
  const visiblePanels = $derived(orderedPanels.filter((p) => !hiddenPanels.includes(p.id)));

  // A hidden panel can't stay open: fall back to the first visible one.
  $effect(() => {
    const active = activePanel;
    if (active && active !== 'table-info' && hiddenPanels.includes(active)) {
      untrack(() => selectPanel(visiblePanels[0]?.id ?? null));
    }
  });

  let tabMenu = $state<{ x: number; y: number; id: PanelId } | null>(null);

  function openTabMenu(e: MouseEvent, id: PanelId): void {
    e.preventDefault();
    e.stopPropagation();
    tabMenu = { x: e.clientX, y: e.clientY, id };
  }

  function moveTab(id: PanelId, delta: -1 | 1): void {
    settingsStore.set('rightSidebarPanelOrder', movePanel(panelOrder, hiddenPanels, id, delta));
    tabMenu = null;
  }

  function toggleTab(id: PanelId): void {
    settingsStore.set('rightSidebarHiddenPanels', toggleHidden(panelOrder, hiddenPanels, id));
  }

  function resetTabs(): void {
    settingsStore.set('rightSidebarPanelOrder', []);
    settingsStore.set('rightSidebarHiddenPanels', []);
    tabMenu = null;
  }

  function selectPanel(panel: ActivePanel) {
    activePanel = panel;
    onPanelChange?.(panel);
  }

  function handleTabStripKeydown(e: KeyboardEvent) {
    const tabs = Array.from(
      (e.currentTarget as HTMLElement).querySelectorAll<HTMLButtonElement>('[role="tab"]'),
    );
    const idx = tabs.indexOf(document.activeElement as HTMLButtonElement);
    if (idx === -1) return;
    let next = -1;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') next = (idx + 1) % tabs.length;
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft')
      next = (idx - 1 + tabs.length) % tabs.length;
    if (next !== -1) {
      e.preventDefault();
      tabs[next].focus();
      tabs[next].click();
    }
  }

  $effect(() => {
    function onFocusRightSidebar() {
      const activeTab = document.querySelector<HTMLButtonElement>(
        '.right-sidebar [role="tab"][aria-selected="true"], .right-sidebar [role="tab"].active',
      );
      (
        activeTab ?? document.querySelector<HTMLButtonElement>('.right-sidebar [role="tab"]')
      )?.focus();
    }
    document.addEventListener('focus-right-sidebar', onFocusRightSidebar);
    return () => document.removeEventListener('focus-right-sidebar', onFocusRightSidebar);
  });

  $effect(() => {
    function onAppCommand(e: Event) {
      const { command, panel } = (e as CustomEvent<AppCommandDetail>).detail;
      if (command === 'show-right-panel' && panel) selectPanel(panel);
    }
    document.addEventListener('app-command', onAppCommand);
    function onOpenPanel(e: Event) {
      const panel = (e as CustomEvent<string>).detail as ActivePanel;
      if (panel) selectPanel(panel);
    }
    document.addEventListener('open-right-panel', onOpenPanel);
    return () => {
      document.removeEventListener('app-command', onAppCommand);
      document.removeEventListener('open-right-panel', onOpenPanel);
    };
  });
</script>

<div class="right-sidebar">
  <!-- Icon tab strip -->
  <!-- svelte-ignore a11y_interactive_supports_focus -->
  <div
    class="tab-strip"
    role="tablist"
    aria-label="Right sidebar panels"
    onkeydown={handleTabStripKeydown}
  >
    <div class="spacer"></div>
    {#each visiblePanels as panel (panel.id)}
      <button
        class="tab-btn"
        class:active={activePanel === panel.id}
        role="tab"
        aria-selected={activePanel === panel.id}
        aria-controls="panel-{panel.id}"
        title={panel.title}
        onclick={(e) => {
          e.stopPropagation();
          selectPanel(panel.id);
        }}
        oncontextmenu={(e) => openTabMenu(e, panel.id)}
      >
        <panel.icon width={panel.iconSize} height={panel.iconSize} />
      </button>
    {/each}
  </div>

  <CtxMenuContainer
    x={tabMenu?.x ?? 0}
    y={tabMenu?.y ?? 0}
    open={tabMenu !== null}
    onclose={() => (tabMenu = null)}
    minWidth={200}
  >
    {#if tabMenu}
      {@const visibleIdx = visiblePanels.findIndex((p) => p.id === tabMenu?.id)}
      <CtxItem onclick={() => tabMenu && moveTab(tabMenu.id, -1)} disabled={visibleIdx <= 0}
        >Move Left</CtxItem
      >
      <CtxItem
        onclick={() => tabMenu && moveTab(tabMenu.id, 1)}
        disabled={visibleIdx < 0 || visibleIdx >= visiblePanels.length - 1}>Move Right</CtxItem
      >
      <CtxSep />
      {#each orderedPanels as panel (panel.id)}
        {@const shown = !hiddenPanels.includes(panel.id)}
        <CtxItem onclick={() => toggleTab(panel.id)} disabled={shown && visiblePanels.length <= 1}>
          <span class="menu-check" aria-hidden="true">{shown ? '✓' : ''}</span>{panel.title}
        </CtxItem>
      {/each}
      <CtxSep />
      <CtxItem onclick={resetTabs}>Reset Tabs</CtxItem>
    {/if}
  </CtxMenuContainer>

  <!-- Panel content -->
  <div class="panel-content">
    {#if activePanel === 'history'}
      <HistoryPanel />
    {:else if activePanel === 'saved'}
      <SavedQueriesPanel />
    {:else if activePanel === 'column'}
      <ColumnInspectorPanel />
    {:else if activePanel === 'relations'}
      <div id="panel-relations" role="tabpanel" aria-label="Relations" class="relations-tabpanel">
        <div class="panel-toolbar">
          <span class="panel-title">Relations</span>
        </div>
        <RelationsPanel />
      </div>
    {:else if activePanel === 'json'}
      <div id="panel-json" role="tabpanel" aria-label="JSON Viewer" class="relations-tabpanel">
        <div class="panel-toolbar">
          <span class="panel-title">JSON Viewer</span>
        </div>
        <JsonViewerPanel />
      </div>
    {:else if activePanel === 'dashboards'}
      <div id="panel-dashboards" role="tabpanel" aria-label="Dashboards" class="relations-tabpanel">
        <DashboardsPanel />
      </div>
    {:else if activePanel === 'ai-chat'}
      <div id="panel-ai-chat" role="tabpanel" aria-label="AI Chats" class="relations-tabpanel">
        <AiChatPanel />
      </div>
    {:else if activePanel === 'chart'}
      <div id="panel-chart" role="tabpanel" aria-label="Chart" class="chart-tabpanel">
        <div class="chart-main">
          <ChartPanel
            compact
            onOpenAsTab={(config: SerializedChartConfig, sourceId: string) => {
              const source = chartStore.get(sourceId);
              if (source) openChartTab(source, config);
              // The tab shows the same chart full size, so get the sidebar out of the way.
              document.dispatchEvent(new CustomEvent('close-right-sidebar'));
            }}
          />
        </div>
        <SavedChartsList />
      </div>
    {/if}
  </div>
</div>

<style>
  .right-sidebar {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  }

  .tab-strip {
    display: flex;
    flex-direction: row;
    align-items: center;
    gap: 2px;
    padding: var(--spacing-1) var(--spacing-2);
    min-height: 34px;
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .tab-btn {
    width: 30px;
    height: 28px;
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
    border-radius: var(--radius-md);
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .tab-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .tab-btn.active {
    background: var(--color-accent-subtle);
    color: var(--color-accent);
  }

  .spacer {
    flex: 1;
  }

  .menu-check {
    display: inline-block;
    width: 16px;
    color: var(--color-accent);
  }

  .panel-content {
    flex: 1;
    overflow-y: auto;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .panel-content > :global(div) {
    flex: 1;
    display: flex;
    flex-direction: column;
  }

  .panel-title {
    font-size: 10.5px;
    font-weight: 700;
    color: var(--color-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .panel-toolbar {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: 6px var(--spacing-2);
    min-height: 34px;
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .relations-tabpanel {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }

  .chart-main {
    flex: 1;
    min-height: 0;
    display: flex;
    flex-direction: column;
  }

  .chart-tabpanel {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
    min-height: 0;
  }
</style>
