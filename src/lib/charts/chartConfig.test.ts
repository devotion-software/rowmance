import { describe, expect, it } from 'vitest';
import {
  DEFAULT_CHART_PALETTE,
  buildChartConfig,
  colorsInUse,
  defaultAxes,
  effectivePalette,
  withAlpha,
  type ChartSpec,
} from './chartConfig';
import type { ColumnMeta } from '$lib/types';

const columns = [
  { name: 'month', dataType: 'varchar' },
  { name: 'region', dataType: 'varchar' },
  { name: 'sales', dataType: 'int' },
] as ColumnMeta[];
const rows = [
  ['Jan', 'North', 10],
  ['Jan', 'South', 5],
  ['Feb', 'North', 7],
];
const spec: ChartSpec = {
  chartType: 'line',
  xColumn: 'month',
  yColumn: 'sales',
  y2Column: '',
  colorColumn: '',
  sizeColumn: '',
  bins: 20,
};

describe('effectivePalette', () => {
  it('uses the built-in palette when nothing is set', () => {
    expect(effectivePalette(null, [])).toEqual(DEFAULT_CHART_PALETTE);
  });

  it('prefers the chart colour, then the app palette, per position', () => {
    const p = effectivePalette(['', '#000000'], ['#111111', '#222222', '#333333']);
    expect(p).toEqual(['#111111', '#000000', '#333333']);
  });

  it('ignores invalid colours', () => {
    expect(effectivePalette(['red'], ['nope'])[0]).toBe(DEFAULT_CHART_PALETTE[0]);
  });
});

describe('withAlpha', () => {
  it('converts hex to rgba', () => {
    expect(withAlpha('#ff0000', 0.5)).toBe('rgba(255,0,0,0.5)');
    expect(withAlpha('#f00', 0.5)).toBe('rgba(255,0,0,0.5)');
    expect(withAlpha('#ff0000')).toBe('#ff0000');
  });
});

describe('buildChartConfig', () => {
  it('colours a line chart with the first palette colour', () => {
    const cfg = buildChartConfig(spec, columns, rows, ['#123456']);
    expect(cfg?.type).toBe('line');
    expect(cfg?.data.datasets[0].borderColor).toBe('#123456');
    expect(cfg?.data.labels).toEqual(['Jan', 'Jan', 'Feb']);
  });

  it('makes one series per group in a grouped bar chart', () => {
    const cfg = buildChartConfig(
      { ...spec, chartType: 'grouped-bar', colorColumn: 'region' },
      columns,
      rows,
      ['#111111', '#222222'],
    );
    expect(cfg?.data.datasets.map((d) => d.label)).toEqual(['North', 'South']);
    expect(cfg?.data.datasets[1].borderColor).toBe('#222222');
  });

  it('returns null with no rows', () => {
    expect(buildChartConfig(spec, columns, [])).toBeNull();
  });
});

describe('colorsInUse and defaultAxes', () => {
  it('counts series colours', () => {
    expect(colorsInUse(spec, columns, rows)).toBe(1);
    expect(
      colorsInUse({ ...spec, chartType: 'grouped-bar', colorColumn: 'region' }, columns, rows),
    ).toBe(2);
    expect(colorsInUse({ ...spec, chartType: 'pie' }, columns, rows)).toBe(3);
    expect(colorsInUse({ ...spec, chartType: 'heatmap' }, columns, rows)).toBe(0);
  });

  it('picks a text x axis and a numeric y axis', () => {
    expect(defaultAxes(columns)).toEqual({ x: 'month', y: 'sales' });
  });
});
