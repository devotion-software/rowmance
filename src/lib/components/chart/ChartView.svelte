<!--
  ChartView — full-panel chart view opened as a tab. Reads live from the
  chartData store. When the tab's data isn't loaded (a saved chart, or after a
  restart) it re-runs the chart's SQL to get the latest rows.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import ChartPanel from './ChartPanel.svelte';
  import type { SerializedChartConfig } from './ChartPanel.svelte';
  import Spinner from '$lib/components/ui/Spinner.svelte';
  import { useChartData, type ChartQuerySpec } from '$lib/stores/chartData.svelte';
  import { useSavedCharts } from '$lib/stores/savedCharts.svelte';

  interface Props {
    initialConfig?: SerializedChartConfig | null;
    sourceId?: string;
    savedChartId?: string;
    query?: ChartQuerySpec;
    sourceLabel?: string;
    itemId?: string;
    splitId?: string;
  }

  const {
    initialConfig = null,
    sourceId,
    savedChartId,
    query,
    sourceLabel,
    itemId,
  }: Props = $props();

  const chartStore = useChartData();
  const savedStore = useSavedCharts();

  onMount(() => {
    if (savedChartId) void savedStore.load();
  });

  const saved = $derived(savedChartId ? savedStore.getById(savedChartId) : null);
  const savedMissing = $derived(!!savedChartId && savedStore.loaded && !saved);
  const spec = $derived(saved?.query ?? query ?? null);
  const hasData = $derived(!!sourceId && !!chartStore.get(sourceId));
  const loading = $derived(!!sourceId && chartStore.isLoading(sourceId));
  const loadError = $derived(sourceId && !hasData ? chartStore.refreshError(sourceId) : null);
  const config = $derived(
    initialConfig ?? (saved?.config as SerializedChartConfig | undefined) ?? null,
  );

  function load() {
    if (!sourceId || !spec) return;
    const label = saved
      ? { source: saved.name, title: saved.name }
      : { source: sourceLabel ?? 'Chart', title: initialConfig?.title };
    void chartStore.load(sourceId, spec, label);
  }

  // A chart saved (or opened) as Live comes back Live.
  let liveApplied = false;
  $effect(() => {
    const ms = config?.liveIntervalMs;
    if (liveApplied || !ms || !sourceId || !hasData) return;
    liveApplied = true;
    if (!chartStore.liveInterval(sourceId)) chartStore.setLive(sourceId, ms);
  });

  // Fetch the data once when it's missing; after an error, wait for Retry.
  $effect(() => {
    if (!sourceId || !spec || hasData || loading || loadError) return;
    load();
  });
</script>

<div class="chart-view">
  {#if savedMissing}
    <div class="state">This saved chart has been deleted.</div>
  {:else if savedChartId && !saved}
    <div class="state"><Spinner size={14} label="Loading chart" /></div>
  {:else if !hasData && spec && (loading || loadError)}
    <div class="state">
      {#if loadError}
        <p class="error">Couldn't load the chart's data: {loadError}</p>
        <button class="btn" onclick={load}>Retry</button>
      {:else}
        <Spinner size={14} label="Loading chart data" /> Running the chart's query…
      {/if}
    </div>
  {:else}
    <ChartPanel
      compact={false}
      initialConfig={config}
      sourceId={sourceId ?? null}
      savedChartId={savedChartId ?? null}
      configKey={itemId ? `tab:${itemId}` : null}
    />
  {/if}
</div>

<style>
  .chart-view {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background: var(--color-bg-primary);
  }

  .state {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-2);
    padding: var(--spacing-4);
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
    text-align: center;
  }

  .error {
    margin: 0;
    color: var(--color-danger);
    max-width: 480px;
    word-break: break-word;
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

  .btn:hover {
    background: var(--color-bg-hover);
  }
</style>
