<!--
  ChartPanel — live chart builder shown in the right sidebar and as a full tab.
  Reads from the chartData store, which is updated by TableBrowser and QueryEditor.
-->
<script lang="ts">
  import { onDestroy, tick, untrack } from 'svelte';
  import { Chart, registerables } from 'chart.js';
  import { useChartData } from '$lib/stores/chartData.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import { save } from '@tauri-apps/plugin-dialog';
  import { writeFile } from '@tauri-apps/plugin-fs';
  import { useToast } from '$lib/stores/toast.svelte';
  import SqlHighlight from '$lib/components/ui/SqlHighlight.svelte';
  import { usePanels } from '$lib/stores/panels.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { openChartTab } from '$lib/charts/openChart';
  import {
    persistableQuery,
    savedChartSourceId,
    useSavedCharts,
  } from '$lib/stores/savedCharts.svelte';
  import { isMutatingStatement } from '$lib/utils/sql';
  import { errorMessage } from '$lib/utils/errors';
  import { POLL_INTERVAL_PRESETS, formatPollInterval } from '$lib/utils/widget-poll';
  import { useDashboards } from '$lib/stores/dashboards.svelte';
  import ContextMenu from '$lib/components/ui/ContextMenu.svelte';
  import CtxItem from '$lib/components/ui/CtxItem.svelte';
  import {
    CHART_TYPES,
    buildChartConfig,
    colorsInUse,
    defaultAxes,
    effectivePalette,
    isNumericType,
    renderHeatmap as drawHeatmap,
    themeFrom,
    type ChartSpec,
    type ChartTypeKey,
  } from '$lib/charts/chartConfig';

  Chart.register(...registerables);

  interface Props {
    compact?: boolean;
    onOpenAsTab?: (_config: SerializedChartConfig, _sourceId: string) => void;
    initialConfig?: SerializedChartConfig | null;
    /** Show this source instead of following the current one (used by chart tabs). */
    sourceId?: string | null;
    /**
     * Key the chart settings are remembered under. Chart tabs pass their own key;
     * the sidebar leaves it unset and remembers settings per source.
     */
    configKey?: string | null;
    /** The saved chart this tab shows; Save then updates it. */
    savedChartId?: string | null;
  }

  export interface SerializedChartConfig {
    title: string;
    chartType: ChartTypeKey;
    xColumn: string;
    yColumn: string;
    y2Column: string;
    colorColumn: string;
    sizeColumn: string;
    useSelectedOnly: boolean;
    bins: number;
    /** This chart's own colours; unset entries use the palette from Settings. */
    colors?: string[];
    /** Re-query this often while the chart is open. */
    liveIntervalMs?: number;
  }

  const {
    compact = false,
    onOpenAsTab,
    initialConfig = null,
    sourceId = null,
    configKey = null,
    savedChartId = null,
  }: Props = $props();

  const chartStore = useChartData();
  const panelStore = usePanels();

  // ── Source SQL ───────────────────────────────────────────────────────────────

  let showSql = $state(false);
  let sqlCopied = $state(false);

  function copySql() {
    const sql = sourceData?.query?.sql;
    if (!sql) return;
    navigator.clipboard.writeText(sql).then(() => {
      sqlCopied = true;
      setTimeout(() => (sqlCopied = false), 1500);
    });
  }

  /** Open another chart of the same data in a new tab, starting from these settings. */
  function openCopyAsTab() {
    if (sourceData) openChartTab(sourceData, getConfig());
  }

  // ── Saving ───────────────────────────────────────────────────────────────────

  const savedStore = useSavedCharts();
  const savedChart = $derived(savedChartId ? savedStore.getById(savedChartId) : null);
  const canSave = $derived.by(
    () => !!sourceData?.query && !isMutatingStatement(sourceData.query.sql),
  );
  let naming = $state(false);
  let saveName = $state('');
  let saving = $state(false);

  async function saveChart() {
    if (!sourceData?.query || saving) return;
    if (savedChart) {
      saving = true;
      try {
        await savedStore.update(savedChart.id, {
          name: savedChart.name,
          connectionId: savedChart.connectionId,
          query: savedChart.query,
          config: getConfig(),
        });
        toast.addToast(`Saved “${savedChart.name}”`, 'success', 2000);
      } catch (err) {
        toast.addToast(`Couldn't save the chart: ${errorMessage(err)}`, 'error', 4000);
      } finally {
        saving = false;
      }
      return;
    }
    saveName = getConfig().title || 'Chart';
    naming = true;
  }

  async function confirmSave() {
    const name = saveName.trim();
    const src = sourceData;
    if (!name || !src?.query || saving) return;
    saving = true;
    try {
      const config = getConfig();
      const saved = await savedStore.create({
        name,
        connectionId: src.query.connectionId,
        query: src.query,
        config,
      });
      naming = false;
      toast.addToast(`Saved chart “${name}”`, 'success', 2500);
      if (!compact) {
        // This tab becomes the saved chart, keeping the data it already has.
        const sourceId = savedChartSourceId(saved.id);
        chartStore.put({
          ...src,
          sourceId,
          source: name,
          title: name,
          query: persistableQuery(src.query),
        });
        panelStore.replaceInFocused({
          kind: 'chart',
          chartId: `saved:${saved.id}`,
          sourceId,
          savedChartId: saved.id,
          initialConfig: { ...config, title: name },
        });
      }
    } catch (err) {
      toast.addToast(`Couldn't save the chart: ${errorMessage(err)}`, 'error', 4000);
    } finally {
      saving = false;
    }
  }

  function openSqlInEditor() {
    const q = sourceData?.query;
    if (!q) return;
    panelStore.openInFocused({
      kind: 'query_editor',
      connectionId: q.connectionId,
      database: q.database ?? undefined,
      initialSql: q.sql,
    });
  }
  const toast = useToast();

  const _cfg = untrack(() => initialConfig);
  let chartType = $state<ChartTypeKey>(_cfg?.chartType ?? 'bar-vertical');
  let xColumn = $state<string>(_cfg?.xColumn ?? '');
  let yColumn = $state<string>(_cfg?.yColumn ?? '');
  let y2Column = $state<string>(_cfg?.y2Column ?? '');
  let colorColumn = $state<string>(_cfg?.colorColumn ?? '');
  let sizeColumn = $state<string>(_cfg?.sizeColumn ?? '');
  let useSelectedOnly = $state<boolean>(_cfg?.useSelectedOnly ?? false);
  let bins = $state<number>(_cfg?.bins ?? 20);
  let colors = $state<string[]>(_cfg?.colors ?? []);

  const settingsStore = useSettings();
  const palette = $derived(effectivePalette(colors, settingsStore.settings.chartPalette));

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let heatmapEl = $state<HTMLCanvasElement | null>(null);
  let chartInstance: Chart | null = null;
  let renderKey = $state(0);

  const sourceData = $derived(sourceId ? chartStore.get(sourceId) : chartStore.current);

  // ── Remembered settings ──────────────────────────────────────────────────────
  // Settings are saved per source (sidebar) or per tab, so switching away and
  // back restores the chart type and columns that were picked.

  const activeConfigKey = $derived(
    configKey ?? (sourceData ? `source:${sourceData.sourceId}` : null),
  );
  let loadedConfigKey: string | null = null;

  function applyConfig(cfg: SerializedChartConfig) {
    chartType = cfg.chartType;
    xColumn = cfg.xColumn;
    yColumn = cfg.yColumn;
    y2Column = cfg.y2Column;
    colorColumn = cfg.colorColumn;
    sizeColumn = cfg.sizeColumn;
    useSelectedOnly = cfg.useSelectedOnly;
    bins = cfg.bins;
    colors = cfg.colors ?? [];
  }

  // Load the saved settings when the key changes. Declared before the smart
  // defaults below so saved columns are applied before defaults are checked.
  $effect.pre(() => {
    const key = activeConfigKey;
    if (key === loadedConfigKey) return;
    untrack(() => {
      const saved = key ? chartStore.getConfig(key) : null;
      if (saved) applyConfig(saved as SerializedChartConfig);
    });
    loadedConfigKey = key;
  });

  // Save the settings whenever they change.
  $effect(() => {
    const key = activeConfigKey;
    const cfg = getConfig();
    if (!key || key !== loadedConfigKey) return;
    untrack(() => chartStore.setConfig(key, cfg));
  });

  const columns = $derived(sourceData?.columns ?? []);
  const allRows = $derived(sourceData?.allRows ?? []);
  const selectedRows = $derived(sourceData?.selectedRows ?? []);
  const activeRows = $derived(useSelectedOnly && selectedRows.length > 0 ? selectedRows : allRows);

  const numericColumns = $derived(columns.filter((c) => isNumericType(c.dataType)));
  const allColumns = $derived(columns);

  const chartTypeOptions = $derived(CHART_TYPES.map((ct) => ({ value: ct.key, label: ct.label })));
  const allColumnOptions = $derived(allColumns.map((c) => ({ value: c.name, label: c.name })));
  const numericColumnOptions = $derived(
    numericColumns.map((c) => ({ value: c.name, label: c.name })),
  );

  // ── Smart defaults ───────────────────────────────────────────────────────────

  $effect(() => {
    if (!sourceData) return;
    const cols = sourceData.columns;

    const defaults = defaultAxes(cols);
    if (!xColumn || !cols.find((c) => c.name === xColumn)) xColumn = defaults.x;
    if (!yColumn || !cols.find((c) => c.name === yColumn)) yColumn = defaults.y;
    if (y2Column && !cols.find((c) => c.name === y2Column)) y2Column = '';
    if (colorColumn && !cols.find((c) => c.name === colorColumn)) colorColumn = '';
    if (sizeColumn && !cols.find((c) => c.name === sizeColumn)) sizeColumn = '';
  });

  // ── Chart rebuild ────────────────────────────────────────────────────────────

  $effect(() => {
    // Reactive dependencies — touching them ensures we re-render when they change
    void chartType;
    void xColumn;
    void yColumn;
    void y2Column;
    void colorColumn;
    void sizeColumn;
    void useSelectedOnly;
    void bins;
    void palette;
    void activeRows;
    renderKey;

    if (chartType === 'heatmap') {
      destroyChart();
      tick().then(() => renderHeatmap());
      return;
    }

    if (!canvasEl) return;
    tick().then(() => buildChart());
  });

  function destroyChart() {
    if (chartInstance) {
      chartInstance.destroy();
      chartInstance = null;
    }
  }

  onDestroy(() => destroyChart());

  function buildChart() {
    if (!canvasEl) return;
    destroyChart();

    const config = buildChartConfig(spec(), columns, activeRows, palette, themeFrom(canvasEl));
    if (!config) return;

    chartInstance = new Chart(canvasEl, config);
  }

  function spec(): ChartSpec {
    return { chartType, xColumn, yColumn, y2Column, colorColumn, sizeColumn, bins };
  }

  function renderHeatmap() {
    if (heatmapEl) drawHeatmap(heatmapEl, spec(), columns, activeRows, themeFrom(heatmapEl));
  }

  // ── Live ─────────────────────────────────────────────────────────────────────

  const liveMs = $derived(sourceData ? chartStore.liveInterval(sourceData.sourceId) : null);
  const lastRefreshed = $derived(sourceData ? chartStore.lastRefreshed(sourceData.sourceId) : null);
  const liveOptions = $derived.by(() => {
    const opts = POLL_INTERVAL_PRESETS.map((p) => ({ value: String(p.ms), label: p.label }));
    if (liveMs && !POLL_INTERVAL_PRESETS.some((p) => p.ms === liveMs)) {
      opts.unshift({ value: String(liveMs), label: formatPollInterval(liveMs) });
    }
    return opts;
  });

  // Live sources are polled only while a chart of them is on screen.
  $effect(() => {
    const id = sourceData?.sourceId;
    if (!id) return;
    return untrack(() => chartStore.watch(id));
  });

  function toggleLive() {
    if (!sourceData) return;
    const fallback = settingsStore.settings.queryLivePollIntervalMs || 5000;
    chartStore.setLive(sourceData.sourceId, liveMs ? null : fallback);
  }

  // ── Add to dashboard ───────────────────────────────────────────────────────

  const dashboardsStore = useDashboards();
  let dashboardMenu = $state<{ x: number; y: number } | null>(null);

  function openDashboardMenu(e: MouseEvent) {
    void dashboardsStore.load();
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    dashboardMenu = { x: r.left, y: r.bottom + 4 };
  }

  /** Add this chart to a dashboard as a chart widget running the same SQL. */
  function addToDashboard(dashboardId: string) {
    dashboardMenu = null;
    const q = sourceData?.query;
    if (!q) return;
    const cfg = getConfig();
    const added = dashboardsStore.addWidget(dashboardId, {
      title: savedChart?.name ?? (cfg.title || 'Chart'),
      connectionId: q.connectionId,
      database: q.database ?? null,
      sql: q.sql,
      displayType: 'chart',
      chart: {
        chartType,
        xColumn,
        yColumn,
        y2Column,
        colorColumn,
        sizeColumn,
        bins,
        ...(colors.some((c) => c) && { colors: [...colors] }),
      },
      pollIntervalMs: liveMs ?? null,
      w: 6,
      h: 4,
    });
    const name = dashboardsStore.getById(dashboardId)?.name ?? 'the dashboard';
    if (added) toast.addToast(`Added the chart to “${name}”`, 'success', 2500);
  }

  // ── Colours ──────────────────────────────────────────────────────────────────

  const swatchCount = $derived(colorsInUse(spec(), columns, activeRows));

  function setColor(i: number, value: string) {
    const next = [...colors];
    while (next.length < i) next.push('');
    next[i] = value;
    colors = next;
  }

  // ── Export ───────────────────────────────────────────────────────────────────

  async function exportChart(format: 'png' | 'jpg' | 'pdf') {
    const canvas = chartType === 'heatmap' ? heatmapEl : canvasEl;
    if (!canvas) return;

    try {
      if (format === 'pdf') {
        const { jsPDF } = await import('jspdf');
        const imgData = canvas.toDataURL('image/png');
        const pdf = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
        const W = pdf.internal.pageSize.getWidth();
        const H = pdf.internal.pageSize.getHeight();
        const ar = canvas.width / canvas.height;
        const w = Math.min(W - 40, H * ar - 40);
        const h = w / ar;
        pdf.addImage(imgData, 'PNG', 20, 20, w, h);
        const bytes = pdf.output('arraybuffer');
        const filePath = await save({
          filters: [{ name: 'PDF', extensions: ['pdf'] }],
          defaultPath: 'chart.pdf',
        });
        if (filePath) {
          await writeFile(filePath, new Uint8Array(bytes));
          toast.addToast('Chart exported as PDF', 'success', 2000);
        }
        return;
      }

      const mimeType = format === 'jpg' ? 'image/jpeg' : 'image/png';
      const dataUrl = canvas.toDataURL(mimeType, 0.95);
      const base64 = dataUrl.split(',')[1];
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const filePath = await save({
        filters: [{ name: format.toUpperCase(), extensions: [format] }],
        defaultPath: `chart.${format}`,
      });
      if (filePath) {
        await writeFile(filePath, bytes);
        toast.addToast(`Chart exported as ${format.toUpperCase()}`, 'success', 2000);
      }
    } catch (err) {
      toast.addToast(`Export failed: ${String(err)}`, 'error', 3000);
    }
  }

  function getConfig(): SerializedChartConfig {
    const rawSource = sourceData?.source?.split(' — ')[0] ?? '';
    const title = sourceData?.title ?? rawSource.split('.').pop() ?? rawSource;
    return {
      title,
      chartType,
      xColumn,
      yColumn,
      y2Column,
      colorColumn,
      sizeColumn,
      useSelectedOnly,
      bins,
      ...(colors.some((c) => c) && { colors: [...colors] }),
      ...(liveMs && { liveIntervalMs: liveMs }),
    };
  }

  // ── Column selector helpers ───────────────────────────────────────────────

  const needsX = $derived(!['histogram'].includes(chartType));
  const needsY2 = $derived(chartType === 'dual-axis');
  const needsColor = $derived(
    ['stacked-bar', 'grouped-bar', 'heatmap', 'box-plot'].includes(chartType),
  );
  const needsSize = $derived(chartType === 'bubble');
  const yLabel = $derived(
    chartType === 'pie' ? 'Value' : chartType === 'histogram' ? 'Column' : 'Y Axis',
  );
  const xLabel = $derived(
    chartType === 'scatter' || chartType === 'bubble' ? 'X Axis (numeric)' : 'X Axis',
  );
  const colorLabel = $derived(chartType === 'heatmap' ? 'Value' : 'Group by');
  const yColumns = $derived(
    ['scatter', 'bubble', 'dot-plot', 'histogram', 'dual-axis', 'box-plot'].includes(chartType)
      ? numericColumns
      : allColumns,
  );
  const yColumnOptions = $derived(yColumns.map((c) => ({ value: c.name, label: c.name })));
</script>

<div class="chart-panel" class:compact>
  {#if !sourceData}
    <div class="empty-state">
      <div class="empty-icon" aria-hidden="true">
        <svg
          width="32"
          height="32"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.2"
          stroke-linecap="round"
          stroke-linejoin="round"
        >
          <line x1="18" y1="20" x2="18" y2="10" /><line x1="12" y1="20" x2="12" y2="4" /><line
            x1="6"
            y1="20"
            x2="6"
            y2="14"
          /><line x1="2" y1="20" x2="22" y2="20" />
        </svg>
      </div>
      <p>Click <strong>Chart</strong> in a table or query toolbar to visualize data here.</p>
    </div>
  {:else}
    <!-- Source info + open as tab -->
    <div class="chart-header">
      <span class="source-label" title={sourceData.source}>{sourceData.source}</span>
      <div class="header-actions">
        {#if selectedRows.length > 0}
          <label class="sel-toggle">
            <input type="checkbox" bind:checked={useSelectedOnly} />
            <span>Selected only ({selectedRows.length})</span>
          </label>
        {/if}
        {#if chartStore.canRefresh(sourceData.sourceId)}
          <button
            class="live-btn"
            class:on={!!liveMs}
            title={liveMs
              ? 'Stop updating the chart'
              : 'Keep the chart up to date by re-running its query'}
            aria-pressed={!!liveMs}
            onclick={toggleLive}
          >
            <span class="live-dot" aria-hidden="true"></span>Live
          </button>
          {@const isRefreshing = chartStore.isRefreshing(sourceData.sourceId)}
          <button
            class="icon-btn"
            class:spinning={isRefreshing}
            title="Refresh data"
            aria-label="Refresh chart data"
            disabled={isRefreshing}
            onclick={() => chartStore.refresh(sourceData.sourceId)}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <polyline points="23 4 23 10 17 10" /><polyline points="1 20 1 14 7 14" /><path
                d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"
              />
            </svg>
          </button>
        {/if}
        {#if sourceData.query?.sql}
          <button
            class="icon-btn"
            class:active={showSql}
            title={showSql ? 'Hide SQL' : 'View SQL'}
            aria-pressed={showSql}
            onclick={() => (showSql = !showSql)}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <polyline points="16 18 22 12 16 6" /><polyline points="8 6 2 12 8 18" />
            </svg>
          </button>
        {/if}
        {#if canSave}
          <button
            class="icon-btn"
            title={savedChart ? `Save changes to “${savedChart.name}”` : 'Save chart'}
            aria-label={savedChart ? `Save changes to ${savedChart.name}` : 'Save chart'}
            disabled={saving}
            onclick={saveChart}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" /><polyline
                points="17 21 17 13 7 13 7 21"
              /><polyline points="7 3 7 8 15 8" />
            </svg>
          </button>
        {/if}
        {#if canSave}
          <button
            class="icon-btn"
            title="Add to dashboard"
            aria-label="Add to dashboard"
            aria-haspopup="menu"
            onclick={openDashboardMenu}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <rect x="3" y="3" width="7" height="7" rx="1" /><rect
                x="14"
                y="3"
                width="7"
                height="7"
                rx="1"
              /><rect x="3" y="14" width="7" height="7" rx="1" /><path d="M17.5 14v7M14 17.5h7" />
            </svg>
          </button>
        {/if}
        {#if !compact}
          <button
            class="icon-btn"
            title="New chart of this data in another tab"
            aria-label="New chart of this data in another tab"
            onclick={openCopyAsTab}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
              aria-hidden="true"
            >
              <rect x="9" y="9" width="13" height="13" rx="2" /><path
                d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"
              />
            </svg>
          </button>
        {/if}
        {#if onOpenAsTab}
          <button
            class="icon-btn"
            title="Open as tab"
            onclick={() => onOpenAsTab?.(getConfig(), sourceData.sourceId)}
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              stroke-width="2"
              stroke-linecap="round"
              stroke-linejoin="round"
            >
              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" /><polyline
                points="15 3 21 3 21 9"
              /><line x1="10" y1="14" x2="21" y2="3" />
            </svg>
          </button>
        {/if}
      </div>
    </div>

    {#if dashboardMenu}
      <ContextMenu
        x={dashboardMenu.x}
        y={dashboardMenu.y}
        open
        minWidth={200}
        onclose={() => (dashboardMenu = null)}
      >
        {#if dashboardsStore.dashboards.length === 0}
          <CtxItem disabled>No dashboards yet</CtxItem>
        {:else}
          {#each dashboardsStore.dashboards as d (d.id)}
            <CtxItem onclick={() => addToDashboard(d.id)}>Add to {d.name}</CtxItem>
          {/each}
        {/if}
      </ContextMenu>
    {/if}

    {#if liveMs}
      <div class="live-row">
        <span class="live-label">Updates every</span>
        <Select
          value={String(liveMs)}
          options={liveOptions}
          size="sm"
          aria-label="Live update interval"
          class="live-select"
          onchange={(v) => chartStore.setLive(sourceData.sourceId, Number(v))}
        />
        {#if lastRefreshed}
          <span class="live-label">· {new Date(lastRefreshed).toLocaleTimeString()}</span>
        {/if}
      </div>
    {/if}

    {#if naming}
      <form
        class="save-form"
        onsubmit={(e) => {
          e.preventDefault();
          void confirmSave();
        }}
      >
        <!-- svelte-ignore a11y_autofocus -->
        <input
          class="save-input"
          bind:value={saveName}
          placeholder="Chart name"
          aria-label="Chart name"
          autofocus
          onkeydown={(e) => {
            if (e.key === 'Escape') naming = false;
          }}
        />
        <button class="export-btn" type="submit" disabled={!saveName.trim() || saving}>Save</button>
        <button class="export-btn" type="button" onclick={() => (naming = false)}>Cancel</button>
      </form>
    {/if}

    {#if chartStore.refreshError(sourceData.sourceId)}
      <div class="refresh-error" role="alert">
        Couldn't refresh: {chartStore.refreshError(sourceData.sourceId)}
      </div>
    {/if}

    {#if showSql && sourceData.query?.sql}
      <div class="sql-section">
        <pre class="sql-code"><SqlHighlight sql={sourceData.query.sql} /></pre>
        <div class="sql-actions">
          <button class="export-btn" onclick={copySql}>{sqlCopied ? 'Copied' : 'Copy'}</button>
          <button class="export-btn" onclick={openSqlInEditor}>Open in editor</button>
        </div>
      </div>
    {/if}

    <!-- Chart type selector -->
    <div class="type-section">
      <Select
        bind:value={chartType}
        options={chartTypeOptions}
        size="sm"
        aria-label="Chart type"
        class="type-select-field"
      />
    </div>

    <!-- Column selectors -->
    <div class="cols-section">
      {#if needsX}
        <div class="col-row">
          <span class="col-label">{xLabel}</span>
          <Select
            bind:value={xColumn}
            options={allColumnOptions}
            size="sm"
            aria-label={xLabel}
            class="col-select-field"
          />
        </div>
      {/if}
      <div class="col-row">
        <span class="col-label">{yLabel}</span>
        <Select
          bind:value={yColumn}
          options={yColumnOptions}
          size="sm"
          aria-label={yLabel}
          class="col-select-field"
        />
      </div>
      {#if needsY2}
        <div class="col-row">
          <span class="col-label">Y2 Axis</span>
          <Select
            bind:value={y2Column}
            options={[{ value: '', label: '— none —' }, ...numericColumnOptions]}
            size="sm"
            aria-label="Y2 axis column"
            class="col-select-field"
          />
        </div>
      {/if}
      {#if needsColor}
        <div class="col-row">
          <span class="col-label">{colorLabel}</span>
          <Select
            bind:value={colorColumn}
            options={[{ value: '', label: '— none —' }, ...allColumnOptions]}
            size="sm"
            aria-label={colorLabel}
            class="col-select-field"
          />
        </div>
      {/if}
      {#if needsSize}
        <div class="col-row">
          <span class="col-label">Size</span>
          <Select
            bind:value={sizeColumn}
            options={[{ value: '', label: '— fixed —' }, ...numericColumnOptions]}
            size="sm"
            aria-label="Size column"
            class="col-select-field"
          />
        </div>
      {/if}
      {#if chartType === 'histogram'}
        <div class="col-row">
          <label class="col-label" for="chart-bins">Bins</label>
          <input
            id="chart-bins"
            class="bins-input"
            type="number"
            min="2"
            max="200"
            bind:value={bins}
          />
        </div>
      {/if}
    </div>

    {#if swatchCount > 0}
      <div class="colors-row">
        <span class="col-label">Colours</span>
        <div class="swatches">
          {#each { length: swatchCount } as _, i (i)}
            <label
              class="swatch"
              style:background={palette[i % palette.length]}
              title="Colour {i + 1}"
            >
              <input
                type="color"
                class="swatch-input"
                aria-label="Colour {i + 1}"
                value={palette[i % palette.length]}
                oninput={(e) => setColor(i, (e.currentTarget as HTMLInputElement).value)}
              />
            </label>
          {/each}
        </div>
        {#if colors.some((c) => c)}
          <button
            class="link-btn"
            onclick={() => (colors = [])}
            title="Use the colours from Settings">Reset</button
          >
        {/if}
      </div>
    {/if}

    <!-- Chart canvas -->
    <div class="canvas-wrap">
      {#if chartType === 'heatmap'}
        <canvas bind:this={heatmapEl} class="chart-canvas"></canvas>
      {:else}
        <canvas bind:this={canvasEl} class="chart-canvas"></canvas>
      {/if}
    </div>

    <!-- Export row -->
    <div class="export-row">
      <span class="export-label">Export</span>
      <button class="export-btn" onclick={() => exportChart('png')}>PNG</button>
      <button class="export-btn" onclick={() => exportChart('jpg')}>JPG</button>
      <button class="export-btn" onclick={() => exportChart('pdf')}>PDF</button>
    </div>
  {/if}
</div>

<style>
  .live-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 1px 6px;
    font-size: 10px;
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-muted);
    background: none;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    cursor: pointer;
  }

  .live-btn:hover {
    color: var(--color-text-primary);
  }

  .live-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: currentColor;
    opacity: 0.6;
  }

  .live-btn.on {
    color: var(--color-success, #10b981);
    border-color: currentColor;
  }

  .live-btn.on .live-dot {
    opacity: 1;
    animation: live-pulse 1.6s ease-in-out infinite;
  }

  @keyframes live-pulse {
    50% {
      opacity: 0.3;
    }
  }

  .live-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: 0 var(--spacing-3) var(--spacing-2);
  }

  .live-label {
    font-size: 10px;
    color: var(--color-text-muted);
    white-space: nowrap;
  }

  .live-row :global(.live-select) {
    width: 110px;
  }

  .save-form {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: 0 var(--spacing-3) var(--spacing-2);
  }

  .save-input {
    flex: 1;
    min-width: 0;
    padding: 3px var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-primary);
    background: var(--color-bg-input, var(--color-bg-primary));
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
  }

  .colors-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: 0 var(--spacing-3) var(--spacing-2);
  }

  .swatches {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
    flex: 1;
    min-width: 0;
  }

  .swatch {
    position: relative;
    width: 16px;
    height: 16px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--color-border-strong);
    cursor: pointer;
  }

  .swatch:focus-within {
    outline: 2px solid var(--color-accent);
    outline-offset: 1px;
  }

  .swatch-input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }

  .link-btn {
    padding: 0;
    font-size: var(--font-size-xs);
    color: var(--color-accent);
    background: none;
    border: none;
    cursor: pointer;
  }

  .chart-panel {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
  }

  .empty-state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-3);
    padding: var(--spacing-4);
    text-align: center;
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
    line-height: var(--line-height-normal);
  }

  .empty-icon {
    opacity: 0.4;
  }

  .empty-state p {
    margin: 0;
  }

  .chart-header {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: 4px var(--spacing-2);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
    min-height: 28px;
  }

  .source-label {
    flex: 1;
    font-size: 10.5px;
    font-weight: 600;
    color: var(--color-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.05em;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .header-actions {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    flex-shrink: 0;
  }

  .sel-toggle {
    display: flex;
    align-items: center;
    gap: 4px;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    cursor: pointer;
    user-select: none;
  }

  .sel-toggle input {
    margin: 0;
    cursor: pointer;
  }

  .icon-btn {
    display: grid;
    place-items: center;
    width: 22px;
    height: 22px;
    border-radius: var(--radius-sm);
    color: var(--color-text-muted);
    cursor: pointer;
    background: transparent;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .icon-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .icon-btn:disabled {
    cursor: default;
    opacity: 0.6;
  }

  .icon-btn.spinning svg {
    animation: chart-refresh-spin 0.8s linear infinite;
  }

  @keyframes chart-refresh-spin {
    to {
      transform: rotate(360deg);
    }
  }

  .refresh-error {
    flex-shrink: 0;
    padding: var(--spacing-1) var(--spacing-2);
    border-bottom: 1px solid var(--color-border);
    font-size: var(--font-size-xs);
    color: var(--color-danger, #ef4444);
    word-break: break-word;
  }

  .icon-btn.active {
    background: var(--color-bg-hover);
    color: var(--color-accent);
  }

  .sql-section {
    flex-shrink: 0;
    border-bottom: 1px solid var(--color-border);
    padding: var(--spacing-2);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
  }

  .sql-code {
    margin: 0;
    max-height: 160px;
    overflow: auto;
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    line-height: 1.5;
    white-space: pre-wrap;
    word-break: break-word;
  }

  .sql-actions {
    display: flex;
    gap: var(--spacing-1);
  }

  .type-section {
    padding: 4px var(--spacing-2);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .type-section :global(.type-select-field) {
    width: 100%;
  }

  .cols-section {
    padding: var(--spacing-1) var(--spacing-2);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
    display: flex;
    flex-direction: column;
    gap: 3px;
  }

  .col-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
  }

  .col-row :global(.col-select-field) {
    flex: 1;
    min-width: 0;
  }

  .col-label {
    font-size: 10px;
    color: var(--color-text-muted);
    width: 70px;
    flex-shrink: 0;
    text-align: right;
  }

  .bins-input {
    width: 60px;
    padding: 2px 4px;
    font-size: var(--font-size-xs);
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    color: var(--color-text-primary);
    font-family: var(--font-family-mono);
  }

  .canvas-wrap {
    flex: 1;
    min-height: 0;
    position: relative;
    padding: var(--spacing-2);
  }

  .chart-canvas {
    width: 100%;
    height: 100%;
    display: block;
  }

  .export-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: 4px var(--spacing-2);
    border-top: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .export-label {
    font-size: 10px;
    color: var(--color-text-muted);
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    margin-right: 2px;
  }

  .export-btn {
    font-size: var(--font-size-xs);
    padding: 2px 8px;
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .export-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }
</style>
