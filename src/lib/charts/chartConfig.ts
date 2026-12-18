/**
 * Builds Chart.js configurations from a result's columns and rows. Shared by
 * the chart sidebar, chart tabs and dashboard chart widgets.
 */
import type { ChartConfiguration } from 'chart.js';
import type { ColumnMeta } from '$lib/types';

export type CellValue = string | number | boolean | null;

export type ChartTypeKey =
  | 'bar-vertical'
  | 'bar-horizontal'
  | 'line'
  | 'area'
  | 'pie'
  | 'scatter'
  | 'bubble'
  | 'stacked-bar'
  | 'grouped-bar'
  | 'histogram'
  | 'dot-plot'
  | 'dual-axis'
  | 'heatmap'
  | 'box-plot';

export const CHART_TYPES: { key: ChartTypeKey; label: string }[] = [
  { key: 'bar-vertical', label: 'Vertical Bar' },
  { key: 'bar-horizontal', label: 'Horizontal Bar' },
  { key: 'stacked-bar', label: 'Stacked Bar' },
  { key: 'grouped-bar', label: 'Grouped Bar' },
  { key: 'line', label: 'Line' },
  { key: 'area', label: 'Area' },
  { key: 'dual-axis', label: 'Dual Axis' },
  { key: 'pie', label: 'Pie' },
  { key: 'scatter', label: 'Scatter' },
  { key: 'bubble', label: 'Bubble' },
  { key: 'dot-plot', label: 'Dot Plot' },
  { key: 'histogram', label: 'Histogram' },
  { key: 'box-plot', label: 'Box Plot' },
  { key: 'heatmap', label: 'Heatmap' },
];

/** The colours charts use unless the user picks their own (in Settings or per chart). */
export const DEFAULT_CHART_PALETTE = [
  '#6366f1',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#3b82f6',
  '#8b5cf6',
  '#ec4899',
  '#14b8a6',
  '#f97316',
  '#84cc16',
  '#06b6d4',
  '#e11d48',
];

/** Which columns are plotted, and how. */
export interface ChartSpec {
  chartType: ChartTypeKey;
  xColumn: string;
  yColumn: string;
  y2Column: string;
  colorColumn: string;
  sizeColumn: string;
  bins: number;
}

/** Text and grid colours, read from the app theme (canvas can't use CSS variables). */
export interface ChartTheme {
  text: string;
  muted: string;
  grid: string;
}

export const FALLBACK_THEME: ChartTheme = {
  text: '#888888',
  muted: '#888888',
  grid: 'rgba(127,127,127,0.1)',
};

/** The chart theme from the CSS variables in effect on `el` (or the document). */
export function themeFrom(el?: Element | null): ChartTheme {
  if (typeof getComputedStyle !== 'function') return FALLBACK_THEME;
  const style = getComputedStyle(el ?? document.documentElement);
  const read = (name: string, fallback: string) => style.getPropertyValue(name).trim() || fallback;
  return {
    text: read('--color-text-secondary', FALLBACK_THEME.text),
    muted: read('--color-text-muted', FALLBACK_THEME.muted),
    grid: FALLBACK_THEME.grid,
  };
}

export function isNumericType(dt: string): boolean {
  const t = dt.toLowerCase();
  return (
    t.includes('int') ||
    t.includes('float') ||
    t.includes('double') ||
    t.includes('decimal') ||
    t.includes('numeric') ||
    t.includes('real') ||
    t.includes('number') ||
    t === 'bigint' ||
    t === 'smallint' ||
    t === 'tinyint'
  );
}

const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function isHexColor(s: string): boolean {
  return HEX.test(s);
}

/** `#rrggbb` (or `#rgb`) with an alpha, as `rgba(…)`. */
export function withAlpha(hex: string, alpha = 1): string {
  if (alpha === 1 || !isHexColor(hex)) return hex;
  const full = hex.length === 4 ? '#' + [...hex.slice(1)].map((c) => c + c).join('') : hex;
  const r = parseInt(full.slice(1, 3), 16);
  const g = parseInt(full.slice(3, 5), 16);
  const b = parseInt(full.slice(5, 7), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

/**
 * The palette a chart uses: its own colours where set, the app's palette for
 * the rest. Empty or invalid entries fall through to the next level.
 */
export function effectivePalette(
  chartColors: readonly string[] | null | undefined,
  appPalette: readonly string[] | null | undefined,
): string[] {
  const base = (appPalette ?? []).filter(isHexColor);
  const app = base.length > 0 ? base : DEFAULT_CHART_PALETTE;
  const own = chartColors ?? [];
  const n = Math.max(app.length, own.length);
  return Array.from({ length: n }, (_, i) =>
    own[i] && isHexColor(own[i]) ? own[i] : app[i % app.length],
  );
}

/** Default x (first non-numeric) and y (first numeric) columns. */
export function defaultAxes(columns: ColumnMeta[]): { x: string; y: string } {
  const firstNonNum = columns.find((c) => !isNumericType(c.dataType));
  const firstNum = columns.find((c) => isNumericType(c.dataType));
  return {
    x: firstNonNum?.name ?? columns[0]?.name ?? '',
    y: firstNum?.name ?? columns[1]?.name ?? columns[0]?.name ?? '',
  };
}

/** How many palette colours a chart shows, for the colour pickers. */
export function colorsInUse(spec: ChartSpec, columns: ColumnMeta[], rows: CellValue[][]): number {
  const distinct = (name: string) => {
    const i = columns.findIndex((c) => c.name === name);
    return i < 0 ? 0 : new Set(rows.map((r) => String(r[i]))).size;
  };
  switch (spec.chartType) {
    case 'bar-vertical':
    case 'bar-horizontal':
    case 'pie':
      return Math.min(rows.length, DEFAULT_CHART_PALETTE.length);
    case 'stacked-bar':
    case 'grouped-bar':
      return spec.colorColumn
        ? Math.min(distinct(spec.colorColumn), DEFAULT_CHART_PALETTE.length)
        : Math.min(rows.length, DEFAULT_CHART_PALETTE.length);
    case 'dual-axis':
      return 2;
    case 'box-plot':
      return 3;
    case 'heatmap':
      return 0;
    default:
      return 1;
  }
}

function makeHelpers(columns: ColumnMeta[], palette: readonly string[]) {
  const colIndex = (name: string): number => columns.findIndex((c) => c.name === name);
  const colValues = (rows: CellValue[][], name: string): CellValue[] => {
    const idx = colIndex(name);
    if (idx < 0) return [];
    return rows.map((r) => r[idx]);
  };
  const toNumber = (v: CellValue): number | null => {
    if (v === null || v === '') return null;
    const n = Number(v);
    return isNaN(n) ? null : n;
  };
  const colors = palette.length > 0 ? palette : DEFAULT_CHART_PALETTE;
  const paletteColor = (i: number, alpha = 1): string =>
    withAlpha(colors[i % colors.length], alpha);
  return { colIndex, colValues, toNumber, paletteColor };
}

/** The Chart.js configuration for a chart, or null when there's nothing to draw (or it's a heatmap). */
export function buildChartConfig(
  spec: ChartSpec,
  columns: ColumnMeta[],
  rows: CellValue[][],
  palette: readonly string[] = DEFAULT_CHART_PALETTE,
  theme: ChartTheme = FALLBACK_THEME,
): ChartConfiguration | null {
  const { chartType, xColumn, yColumn, y2Column, colorColumn, sizeColumn, bins } = spec;
  const { colIndex, colValues, toNumber, paletteColor } = makeHelpers(columns, palette);
  if (rows.length === 0) return null;

  function getLabels(rows: CellValue[][]): string[] {
    const vals = colValues(rows, xColumn);
    return vals.map((v) => (v === null ? 'NULL' : String(v)));
  }

  function getYValues(rows: CellValue[][]): (number | null)[] {
    return colValues(rows, yColumn).map(toNumber);
  }

  const commonOptions = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { labels: { color: theme.text, font: { size: 11 } } },
      tooltip: { mode: 'index' as const, intersect: false },
    },
    scales: {
      x: {
        ticks: { color: theme.muted, font: { size: 11 } },
        grid: { color: theme.grid },
      },
      y: {
        ticks: { color: theme.muted, font: { size: 11 } },
        grid: { color: theme.grid },
      },
    },
  } as const;

  function makeBarConfig(
    rows: CellValue[][],
    horizontal: boolean,
    _stacked: boolean,
  ): ChartConfiguration {
    const labels = getLabels(rows);
    const yVals = getYValues(rows);

    return {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: yColumn,
            data: yVals,
            backgroundColor: yVals.map((_, i) => paletteColor(i, 0.75)),
            borderColor: yVals.map((_, i) => paletteColor(i)),
            borderWidth: 1,
          },
        ],
      },
      options: {
        ...commonOptions,
        indexAxis: horizontal ? 'y' : 'x',
      },
    };
  }

  function makeStackedBarConfig(rows: CellValue[][]): ChartConfiguration {
    const xVals = colValues(rows, xColumn);
    const labels = [...new Set(xVals.map((v) => (v === null ? 'NULL' : String(v))))];

    // Group by colorColumn if set, else just single series
    if (colorColumn) {
      const seriesVals = colValues(rows, colorColumn);
      const seriesKeys = [...new Set(seriesVals.map((v) => (v === null ? 'NULL' : String(v))))];

      const datasets = seriesKeys.map((key, ki) => {
        const data = labels.map((lbl) => {
          let sum = 0;
          for (let i = 0; i < rows.length; i++) {
            const xVal = xVals[i] === null ? 'NULL' : String(xVals[i]);
            const sVal = seriesVals[i] === null ? 'NULL' : String(seriesVals[i]);
            if (xVal === lbl && sVal === key) {
              const n = toNumber(rows[i][colIndex(yColumn)]);
              if (n !== null) sum += n;
            }
          }
          return sum;
        });
        return {
          label: key,
          data,
          backgroundColor: paletteColor(ki, 0.75),
          borderColor: paletteColor(ki),
          borderWidth: 1,
          stack: 'stack',
        };
      });

      return {
        type: 'bar',
        data: { labels, datasets },
        options: {
          ...commonOptions,
          scales: {
            ...commonOptions.scales,
            x: { ...commonOptions.scales.x, stacked: true },
            y: { ...commonOptions.scales.y, stacked: true },
          },
        },
      };
    }

    return makeBarConfig(rows, false, true);
  }

  function makeGroupedBarConfig(rows: CellValue[][]): ChartConfiguration {
    if (!colorColumn) return makeBarConfig(rows, false, false);

    const xVals = colValues(rows, xColumn);
    const seriesVals = colValues(rows, colorColumn);
    const labels = [...new Set(xVals.map((v) => (v === null ? 'NULL' : String(v))))];
    const seriesKeys = [...new Set(seriesVals.map((v) => (v === null ? 'NULL' : String(v))))];

    const datasets = seriesKeys.map((key, ki) => {
      const data = labels.map((lbl) => {
        let sum = 0;
        let count = 0;
        for (let i = 0; i < rows.length; i++) {
          const xVal = xVals[i] === null ? 'NULL' : String(xVals[i]);
          const sVal = seriesVals[i] === null ? 'NULL' : String(seriesVals[i]);
          if (xVal === lbl && sVal === key) {
            const n = toNumber(rows[i][colIndex(yColumn)]);
            if (n !== null) {
              sum += n;
              count++;
            }
          }
        }
        return count > 0 ? sum : null;
      });
      return {
        label: key,
        data,
        backgroundColor: paletteColor(ki, 0.75),
        borderColor: paletteColor(ki),
        borderWidth: 1,
      };
    });

    return {
      type: 'bar',
      data: { labels, datasets },
      options: commonOptions,
    };
  }

  function makeLineConfig(rows: CellValue[][], fill: boolean): ChartConfiguration {
    const labels = getLabels(rows);
    const yVals = getYValues(rows);
    return {
      type: 'line',
      data: {
        labels,
        datasets: [
          {
            label: yColumn,
            data: yVals,
            borderColor: paletteColor(0),
            backgroundColor: fill ? paletteColor(0, 0.15) : 'transparent',
            fill,
            tension: 0.3,
            pointRadius: 3,
          },
        ],
      },
      options: commonOptions,
    };
  }

  function makePieConfig(rows: CellValue[][]): ChartConfiguration {
    const labels = getLabels(rows);
    const yVals = getYValues(rows);
    return {
      type: 'pie',
      data: {
        labels,
        datasets: [
          {
            data: yVals,
            backgroundColor: yVals.map((_, i) => paletteColor(i, 0.8)),
            borderColor: yVals.map((_, i) => paletteColor(i)),
            borderWidth: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: theme.text, font: { size: 11 } } },
        },
      },
    };
  }

  function makeScatterConfig(rows: CellValue[][]): ChartConfiguration {
    const xIdx = colIndex(xColumn);
    const yIdx = colIndex(yColumn);
    const data = rows
      .map((r) => ({ x: toNumber(r[xIdx]), y: toNumber(r[yIdx]) }))
      .filter((p): p is { x: number; y: number } => p.x !== null && p.y !== null);

    return {
      type: 'scatter',
      data: {
        datasets: [
          {
            label: `${xColumn} vs ${yColumn}`,
            data,
            backgroundColor: paletteColor(0, 0.6),
            pointRadius: 4,
          },
        ],
      },
      options: commonOptions,
    };
  }

  function makeBubbleConfig(rows: CellValue[][]): ChartConfiguration {
    const xIdx = colIndex(xColumn);
    const yIdx = colIndex(yColumn);
    const sIdx = sizeColumn ? colIndex(sizeColumn) : -1;

    const data = rows
      .map((r) => {
        const x = toNumber(r[xIdx]);
        const y = toNumber(r[yIdx]);
        const rawR = sIdx >= 0 ? toNumber(r[sIdx]) : 10;
        return x !== null && y !== null ? { x, y, r: Math.max(2, Math.min(30, rawR ?? 10)) } : null;
      })
      .filter((p): p is NonNullable<typeof p> => p !== null);

    return {
      type: 'bubble',
      data: {
        datasets: [
          {
            label: yColumn,
            data,
            backgroundColor: paletteColor(0, 0.5),
            borderColor: paletteColor(0),
          },
        ],
      },
      options: commonOptions,
    };
  }

  function makeDotPlotConfig(rows: CellValue[][]): ChartConfiguration {
    const labels = getLabels(rows);
    const yVals = getYValues(rows);
    return {
      type: 'scatter',
      data: {
        datasets: [
          {
            label: yColumn,
            data: labels
              .map((_, i) => ({ x: i, y: yVals[i] }))
              .filter((p): p is { x: number; y: number } => p.y !== null),
            backgroundColor: paletteColor(0, 0.7),
            pointRadius: 5,
          },
        ],
      },
      options: {
        ...commonOptions,
        scales: {
          x: {
            type: 'linear',
            ticks: {
              color: theme.muted,
              font: { size: 11 },
              callback: (val) => labels[val as number] ?? val,
            },
            grid: { color: theme.grid },
          },
          y: commonOptions.scales.y,
        },
      },
    };
  }

  function makeHistogramConfig(rows: CellValue[][]): ChartConfiguration {
    const vals = getYValues(rows).filter((v): v is number => v !== null);
    if (vals.length === 0) return makeBarConfig(rows, false, false);

    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const binCount = Math.min(bins, vals.length);
    const binWidth = (max - min) / binCount || 1;

    const counts = new Array(binCount).fill(0);
    for (const v of vals) {
      const b = Math.min(Math.floor((v - min) / binWidth), binCount - 1);
      counts[b]++;
    }
    const labels = counts.map((_, i) => {
      const lo = min + i * binWidth;
      const hi = lo + binWidth;
      return `${lo.toFixed(1)}–${hi.toFixed(1)}`;
    });

    return {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: `${yColumn} (count)`,
            data: counts,
            backgroundColor: paletteColor(0, 0.75),
            borderColor: paletteColor(0),
            borderWidth: 1,
            barPercentage: 1,
            categoryPercentage: 1,
          },
        ],
      },
      options: {
        ...commonOptions,
        scales: { ...commonOptions.scales, x: { ...commonOptions.scales.x, offset: false } },
      },
    };
  }

  function makeDualAxisConfig(rows: CellValue[][]): ChartConfiguration {
    const labels = getLabels(rows);
    const y1Vals = getYValues(rows);
    const y2Idx = y2Column ? colIndex(y2Column) : -1;
    const y2Vals = y2Idx >= 0 ? rows.map((r) => toNumber(r[y2Idx])) : [];

    const datasets: ChartConfiguration['data']['datasets'] = [
      {
        type: 'bar',
        label: yColumn,
        data: y1Vals,
        backgroundColor: paletteColor(0, 0.65),
        borderColor: paletteColor(0),
        borderWidth: 1,
        yAxisID: 'y',
      },
    ];

    if (y2Vals.length > 0) {
      datasets.push({
        type: 'line',
        label: y2Column,
        data: y2Vals,
        borderColor: paletteColor(1),
        backgroundColor: 'transparent',
        tension: 0.3,
        pointRadius: 3,
        yAxisID: 'y2',
      } as unknown as ChartConfiguration['data']['datasets'][number]);
    }

    return {
      type: 'bar',
      data: { labels, datasets },
      options: {
        ...commonOptions,
        scales: {
          x: commonOptions.scales.x,
          y: { ...commonOptions.scales.y, position: 'left' },
          y2: {
            position: 'right',
            ticks: { color: theme.muted, font: { size: 11 } },
            grid: { drawOnChartArea: false },
          },
        },
      },
    };
  }

  function makeBoxPlotConfig(rows: CellValue[][]): ChartConfiguration {
    // Compute 5-number summary per group (or a single group if no colorColumn)
    const groups: Map<string, number[]> = new Map();

    if (colorColumn) {
      const groupVals = colValues(rows, colorColumn);
      const yVals = getYValues(rows);
      for (let i = 0; i < rows.length; i++) {
        const g = groupVals[i] === null ? 'NULL' : String(groupVals[i]);
        const y = yVals[i];
        if (y === null) continue;
        const arr = groups.get(g) ?? [];
        arr.push(y);
        groups.set(g, arr);
      }
    } else {
      const yVals = getYValues(rows).filter((v): v is number => v !== null);
      groups.set(yColumn, yVals);
    }

    const labels = [...groups.keys()];

    // Compute quartiles for whisker-plot-style rendering via scatter + error bars hack
    // We'll use scatter points at Q1, median, Q3 and line for min/max
    const summaries = labels.map((lbl) => {
      const arr = (groups.get(lbl) ?? []).sort((a, b) => a - b);
      const q = (p: number) => {
        const idx = p * (arr.length - 1);
        const lo = Math.floor(idx);
        const hi = Math.ceil(idx);
        return arr[lo] + (arr[hi] - arr[lo]) * (idx - lo);
      };
      return {
        min: arr[0] ?? 0,
        q1: q(0.25),
        median: q(0.5),
        q3: q(0.75),
        max: arr[arr.length - 1] ?? 0,
      };
    });

    // Render as a simple bar chart showing Q1-Q3 range with a dot at median
    const data = summaries.map((s) => s.median);
    const minData = summaries.map((s) => s.min);
    const maxData = summaries.map((s) => s.max);

    return {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            label: 'Median',
            data,
            backgroundColor: paletteColor(0, 0.7),
            borderColor: paletteColor(0),
            borderWidth: 2,
          },
          {
            label: 'Min',
            data: minData,
            type: 'line' as const,
            borderColor: paletteColor(1),
            backgroundColor: 'transparent',
            pointRadius: 4,
            tension: 0,
            borderDash: [4, 2],
          },
          {
            label: 'Max',
            data: maxData,
            type: 'line' as const,
            borderColor: paletteColor(2),
            backgroundColor: 'transparent',
            pointRadius: 4,
            tension: 0,
            borderDash: [4, 2],
          },
        ] as unknown as ChartConfiguration['data']['datasets'],
      },
      options: commonOptions,
    };
  }

  switch (chartType) {
    case 'bar-vertical':
      return makeBarConfig(rows, false, false);
    case 'bar-horizontal':
      return makeBarConfig(rows, true, false);
    case 'stacked-bar':
      return makeStackedBarConfig(rows);
    case 'grouped-bar':
      return makeGroupedBarConfig(rows);
    case 'line':
      return makeLineConfig(rows, false);
    case 'area':
      return makeLineConfig(rows, true);
    case 'pie':
      return makePieConfig(rows);
    case 'scatter':
      return makeScatterConfig(rows);
    case 'bubble':
      return makeBubbleConfig(rows);
    case 'dot-plot':
      return makeDotPlotConfig(rows);
    case 'histogram':
      return makeHistogramConfig(rows);
    case 'dual-axis':
      return makeDualAxisConfig(rows);
    case 'box-plot':
      return makeBoxPlotConfig(rows);
    default:
      return null;
  }
}

/** Draw a heatmap (x × y, coloured by value) onto a plain canvas. */
export function renderHeatmap(
  canvas: HTMLCanvasElement,
  spec: ChartSpec,
  columns: ColumnMeta[],
  rows: CellValue[][],
  theme: ChartTheme = FALLBACK_THEME,
): void {
  const { xColumn, yColumn, colorColumn } = spec;
  const { colIndex, colValues, toNumber } = makeHelpers(columns, DEFAULT_CHART_PALETTE);
  if (rows.length === 0) return;

  function render() {
    if (rows.length === 0) return;

    const xVals = colValues(rows, xColumn).map((v) => (v === null ? 'NULL' : String(v)));
    const yVals = colValues(rows, yColumn).map((v) => (v === null ? 'NULL' : String(v)));
    const vIdx = colorColumn ? colIndex(colorColumn) : -1;
    const vVals =
      vIdx >= 0
        ? rows.map((r) => toNumber(r[vIdx]))
        : rows.map((r) => toNumber(r[colIndex(yColumn)]));

    const xLabels = [...new Set(xVals)];
    const yLabels = [...new Set(yVals)];

    // Aggregate by (x,y) → sum
    const cellMap = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) {
      const key = `${xVals[i]}|${yVals[i]}`;
      const v = vVals[i] ?? 0;
      cellMap.set(key, (cellMap.get(key) ?? 0) + v);
    }

    const allCellVals = [...cellMap.values()];
    const minVal = Math.min(...allCellVals);
    const maxVal = Math.max(...allCellVals);

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const MARGIN_LEFT = 80;
    const MARGIN_TOP = 20;
    const MARGIN_BOTTOM = 60;
    const MARGIN_RIGHT = 20;

    const W = canvas.offsetWidth || 400;
    const H = canvas.offsetHeight || 300;
    canvas.width = W;
    canvas.height = H;

    const cellW = (W - MARGIN_LEFT - MARGIN_RIGHT) / xLabels.length;
    const cellH = (H - MARGIN_TOP - MARGIN_BOTTOM) / yLabels.length;

    ctx.clearRect(0, 0, W, H);

    // Draw cells
    for (let xi = 0; xi < xLabels.length; xi++) {
      for (let yi = 0; yi < yLabels.length; yi++) {
        const v = cellMap.get(`${xLabels[xi]}|${yLabels[yi]}`) ?? 0;
        const t = maxVal === minVal ? 0.5 : (v - minVal) / (maxVal - minVal);
        ctx.fillStyle = heatColor(t);
        ctx.fillRect(MARGIN_LEFT + xi * cellW, MARGIN_TOP + yi * cellH, cellW - 1, cellH - 1);
      }
    }

    // X labels
    ctx.fillStyle = theme.muted;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'center';
    for (let xi = 0; xi < xLabels.length; xi++) {
      ctx.save();
      ctx.translate(MARGIN_LEFT + xi * cellW + cellW / 2, H - MARGIN_BOTTOM + 14);
      ctx.rotate(-Math.PI / 4);
      ctx.fillText(truncate(xLabels[xi], 12), 0, 0);
      ctx.restore();
    }

    // Y labels
    ctx.textAlign = 'right';
    for (let yi = 0; yi < yLabels.length; yi++) {
      ctx.fillText(
        truncate(yLabels[yi], 12),
        MARGIN_LEFT - 6,
        MARGIN_TOP + yi * cellH + cellH / 2 + 4,
      );
    }
  }

  function heatColor(t: number): string {
    // Blue → Purple → Red
    const r = Math.round(t * 220 + (1 - t) * 30);
    const g = Math.round((1 - t) * 80);
    const b = Math.round((1 - t) * 200);
    return `rgb(${r},${g},${b})`;
  }

  function truncate(s: string, max: number): string {
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  render();
}
