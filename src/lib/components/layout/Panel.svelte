<!--
  Panel — a single cell in the split-panel grid.
  Routes its PanelState.content to the appropriate component.
  Clicking anywhere in an unfocused panel focuses it.
-->
<script lang="ts">
  import type { PanelState } from '$lib/types';
  import { usePanels } from '$lib/stores/panels.svelte';
  import { useStatusBar } from '$lib/stores/statusBar.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { useDashboards } from '$lib/stores/dashboards.svelte';
  import QueryEditor from '$lib/components/editor/QueryEditor.svelte';
  import TableBrowser from '$lib/components/table/TableBrowser.svelte';
  import DdlViewer from '$lib/components/schema/DdlViewer.svelte';
  import TableStructure from '$lib/components/schema/TableStructure.svelte';
  import ErdCanvas from '$lib/components/erd/ErdCanvas.svelte';
  import ExplainCanvas from '$lib/components/explain/ExplainCanvas.svelte';
  import Settings from '$lib/components/settings/Settings.svelte';
  import UserManager from '$lib/components/users/UserManager.svelte';
  import ServerAdmin from '$lib/components/server-admin/ServerAdmin.svelte';
  import SpeedAnalysis from '$lib/components/speed/SpeedAnalysis.svelte';
  import ReleaseNotes from '$lib/components/release/ReleaseNotes.svelte';
  import Releases from '$lib/components/release/Releases.svelte';
  import OracleClientHelp from '$lib/components/connections/OracleClientHelp.svelte';
  import ConnectionsPage from '$lib/components/connections/ConnectionsPage.svelte';
  import DashboardPanel from '$lib/components/dashboard/DashboardPanel.svelte';
  import AiChatTabPanel from '$lib/components/ai/AiChatTabPanel.svelte';
  import EmptyPanelPlaceholder from '$lib/components/layout/EmptyPanelPlaceholder.svelte';
  import NoTabsMessage from '$lib/components/layout/NoTabsMessage.svelte';
  import RestoredTabPlaceholder from '$lib/components/layout/RestoredTabPlaceholder.svelte';
  import { useSessionRestore } from '$lib/stores/sessionRestore.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { contentConnectionId } from '$lib/utils/sessionSnapshot';
  import ChartView from '$lib/components/chart/ChartView.svelte';
  import type { SerializedChartConfig } from '$lib/components/chart/ChartPanel.svelte';

  interface Props {
    panel: PanelState;
    isFocused: boolean;
    splitId: string;
    itemId: string;
  }

  const { panel, isFocused, splitId, itemId }: Props = $props();
  const panelStore = usePanels();
  const statusBar = useStatusBar();
  const settingsStore = useSettings();
  const dashboardsStore = useDashboards();

  const emptyPanelMode = $derived(settingsStore.settings.emptyPanelMode ?? 'full');

  const sessionRestore = useSessionRestore();
  const connections = useConnections();

  // A tab reopened from the last session waits for its connection to be opened
  // (or, for a dashboard, for the user) before loading anything.
  const dormant = $derived.by(() => {
    if (!sessionRestore.isDormant(itemId)) return false;
    const connectionId = contentConnectionId(panel.content);
    return !connectionId || !connections.isActive(connectionId);
  });

  $effect(() => {
    if (!dormant && sessionRestore.isDormant(itemId)) sessionRestore.wake(itemId);
  });

  // When a non-table panel gains focus, clear any stale status bar state.
  $effect(() => {
    if (isFocused && panel.content.kind !== 'table_browser') {
      statusBar.clear();
    }
  });

  // Auto-open the configured dashboard when this split has no tabs.
  $effect(() => {
    if (panel.content.kind !== 'empty' || emptyPanelMode !== 'dashboard') return;
    const dashboardId = settingsStore.settings.emptyPanelDashboardId;
    if (!dashboardId || !dashboardsStore.getById(dashboardId)) return;
    panelStore.openInSplit({ kind: 'dashboard', dashboardId }, splitId);
  });
</script>

<div
  class="panel"
  class:focused={isFocused}
  role="region"
  aria-label={panelStore.getSplitLabel(splitId)}
>
  {#if dormant}
    <RestoredTabPlaceholder content={panel.content} onload={() => sessionRestore.wake(itemId)} />
  {:else if panel.content.kind === 'query_editor'}
    {#key panel.content.editorId}
      <QueryEditor
        connectionId={panel.content.connectionId}
        database={panel.content.database}
        initialSql={panel.content.initialSql}
        initialDescription={panel.content.initialDescription}
        initialAnnotations={panel.content.initialAnnotations}
        editorId={panel.content.editorId}
        savedQueryId={panel.content.savedQueryId}
        savedQueryName={panel.content.savedQueryName}
      />
    {/key}
  {:else if panel.content.kind === 'table_browser'}
    {#key `${panel.content.connectionId}:${panel.content.instanceDb ?? ''}:${panel.content.database}:${panel.content.table}`}
      <TableBrowser
        connectionId={panel.content.connectionId}
        database={panel.content.database}
        table={panel.content.table}
        instanceDb={panel.content.instanceDb}
        initialFilter={panel.content.initialFilter}
        {isFocused}
        {itemId}
        {splitId}
      />
    {/key}
  {:else if panel.content.kind === 'table_structure'}
    <TableStructure
      connectionId={panel.content.connectionId}
      database={panel.content.database}
      table={panel.content.table}
      instanceDb={panel.content.instanceDb}
      {itemId}
      {splitId}
    />
  {:else if panel.content.kind === 'ddl_viewer'}
    <!-- Keyed by tab so switching between DDL tabs remounts the viewer: it loads its
         DDL on mount and keeps per-tab state such as a cached AI describe answer. -->
    {#key itemId}
      <DdlViewer
        connectionId={panel.content.connectionId}
        database={panel.content.database}
        objectName={panel.content.objectName}
        objectType={panel.content.objectType}
        instanceDb={panel.content.instanceDb}
        {itemId}
        {splitId}
      />
    {/key}
  {:else if panel.content.kind === 'erd'}
    <ErdCanvas
      connectionId={panel.content.connectionId}
      database={panel.content.database}
      instanceDb={panel.content.instanceDb}
    />
  {:else if panel.content.kind === 'explain'}
    <ExplainCanvas rawJson={panel.content.sql} dialect={panel.content.dialect} />
  {:else if panel.content.kind === 'settings'}
    <Settings />
  {:else if panel.content.kind === 'user_manager'}
    <UserManager connectionId={panel.content.connectionId} />
  {:else if panel.content.kind === 'server_admin'}
    <ServerAdmin connectionId={panel.content.connectionId} />
  {:else if panel.content.kind === 'speed_analysis'}
    <SpeedAnalysis />
  {:else if panel.content.kind === 'release_notes'}
    <ReleaseNotes version={panel.content.version} notes={panel.content.notes} />
  {:else if panel.content.kind === 'releases'}
    <Releases />
  {:else if panel.content.kind === 'oracle_client_help'}
    <OracleClientHelp />
  {:else if panel.content.kind === 'connections'}
    <ConnectionsPage />
  {:else if panel.content.kind === 'dashboard'}
    {#key panel.content.dashboardId}
      <DashboardPanel dashboardId={panel.content.dashboardId} />
    {/key}
  {:else if panel.content.kind === 'ai_chat'}
    {#key panel.content.conversationId}
      <AiChatTabPanel conversationId={panel.content.conversationId} />
    {/key}
  {:else if panel.content.kind === 'chart'}
    <ChartView
      initialConfig={(panel.content.initialConfig as SerializedChartConfig | undefined) ?? null}
      sourceId={panel.content.sourceId}
      savedChartId={panel.content.savedChartId}
      query={panel.content.query}
      sourceLabel={panel.content.sourceLabel}
      {itemId}
      {splitId}
    />
  {:else if emptyPanelMode === 'full'}
    <EmptyPanelPlaceholder />
  {:else}
    <NoTabsMessage />
  {/if}
</div>

<style>
  .panel {
    display: flex;
    flex-direction: column;
    overflow: hidden;
    height: 100%;
    min-width: 0;
    position: relative;
  }

  .panel.focused {
    outline: none;
  }

  .panel:not(.focused)::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: rgba(0, 0, 0, 0.02);
  }
</style>
