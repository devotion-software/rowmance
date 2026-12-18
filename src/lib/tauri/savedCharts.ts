/** Typed wrappers around the Tauri `saved_charts_*` commands. */
import { invoke } from '@tauri-apps/api/core';
import type { ChartConfig, ChartQuerySpec } from '$lib/stores/chartData.svelte';

export interface SavedChart {
  id: string;
  name: string;
  connectionId: string;
  /** The SQL that feeds the chart, re-run each time it's opened. */
  query: ChartQuerySpec;
  config: ChartConfig;
  createdAt: string;
  updatedAt: string;
}

export interface SavedChartInput {
  name: string;
  connectionId: string;
  query: ChartQuerySpec;
  config: ChartConfig;
}

export async function listSavedCharts(): Promise<SavedChart[]> {
  return invoke<SavedChart[]>('saved_charts_list');
}

export async function createSavedChart(input: SavedChartInput): Promise<SavedChart> {
  return invoke<SavedChart>('saved_charts_create', { input });
}

export async function updateSavedChart(id: string, input: SavedChartInput): Promise<SavedChart> {
  return invoke<SavedChart>('saved_charts_update', { id, input });
}

export async function deleteSavedChart(id: string): Promise<void> {
  return invoke<void>('saved_charts_delete', { id });
}
