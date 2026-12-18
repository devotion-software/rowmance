<!--
  ChartCanvas — draws one chart from columns and rows, filling its container.
  Used by dashboard chart widgets; empty x/y columns use the defaults.
-->
<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import { Chart, registerables } from 'chart.js';
  import {
    buildChartConfig,
    defaultAxes,
    effectivePalette,
    renderHeatmap,
    themeFrom,
    type CellValue,
    type ChartSpec,
  } from '$lib/charts/chartConfig';
  import { useSettings } from '$lib/stores/settings.svelte';
  import type { ColumnMeta, WidgetChartSettings } from '$lib/types';

  Chart.register(...registerables);

  interface Props {
    settings: WidgetChartSettings;
    columns: ColumnMeta[];
    rows: CellValue[][];
    label?: string;
  }

  const { settings, columns, rows, label = 'Chart' }: Props = $props();

  const settingsStore = useSettings();
  const palette = $derived(effectivePalette(settings.colors, settingsStore.settings.chartPalette));
  const spec = $derived.by((): ChartSpec => {
    const defaults = defaultAxes(columns);
    const has = (name: string) => !!name && columns.some((c) => c.name === name);
    return {
      chartType: settings.chartType as ChartSpec['chartType'],
      xColumn: has(settings.xColumn) ? settings.xColumn : defaults.x,
      yColumn: has(settings.yColumn) ? settings.yColumn : defaults.y,
      y2Column: has(settings.y2Column) ? settings.y2Column : '',
      colorColumn: has(settings.colorColumn) ? settings.colorColumn : '',
      sizeColumn: has(settings.sizeColumn) ? settings.sizeColumn : '',
      bins: settings.bins || 20,
    };
  });

  let canvasEl = $state<HTMLCanvasElement | null>(null);
  let chart: Chart | null = null;

  function destroy() {
    chart?.destroy();
    chart = null;
  }

  onDestroy(destroy);

  $effect(() => {
    const s = spec;
    const p = palette;
    const cols = columns;
    const data = rows;
    const el = canvasEl;
    if (!el) return;
    void tick().then(() => {
      destroy();
      if (s.chartType === 'heatmap') {
        renderHeatmap(el, s, cols, data, themeFrom(el));
        return;
      }
      const config = buildChartConfig(s, cols, data, p, themeFrom(el));
      if (config) chart = new Chart(el, config);
    });
  });
</script>

<div class="chart-canvas-wrap">
  {#key spec.chartType === 'heatmap'}
    <canvas bind:this={canvasEl} aria-label={label}></canvas>
  {/key}
</div>

<style>
  .chart-canvas-wrap {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 0;
  }

  canvas {
    position: absolute;
    inset: 0;
    width: 100% !important;
    height: 100% !important;
  }
</style>
