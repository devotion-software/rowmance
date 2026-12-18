/** Opening charts in tabs: fresh ones from a source, and saved ones. */
import { usePanels } from '$lib/stores/panels.svelte';
import {
  persistableQuery,
  savedChartSourceId,
  type SavedChart,
} from '$lib/stores/savedCharts.svelte';
import type { ChartConfig, ChartSourceData } from '$lib/stores/chartData.svelte';

/** Open a new chart tab of a source, starting from `config`. */
export function openChartTab(source: ChartSourceData, config: ChartConfig): void {
  usePanels().openInFocused({
    kind: 'chart',
    chartId: crypto.randomUUID(),
    sourceId: source.sourceId,
    initialConfig: config,
    ...(source.query && { query: persistableQuery(source.query) }),
    sourceLabel: source.source,
  });
}

/** Open a saved chart (or focus its tab if it's already open). */
export function openSavedChart(chart: SavedChart): void {
  usePanels().openInFocused({
    kind: 'chart',
    chartId: `saved:${chart.id}`,
    sourceId: savedChartSourceId(chart.id),
    savedChartId: chart.id,
    initialConfig: chart.config,
  });
}
