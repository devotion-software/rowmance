/**
 * Charts the user has saved. Each keeps the SQL that feeds it, so opening it
 * again re-runs the query and draws the latest data.
 */
import * as api from '$lib/tauri/savedCharts';
import type { SavedChart, SavedChartInput } from '$lib/tauri/savedCharts';
import type { ChartQuerySpec } from '$lib/stores/chartData.svelte';

export type { SavedChart };

let charts = $state<SavedChart[]>([]);
let loaded = $state(false);
let loading: Promise<void> | null = null;

function sortByName(list: SavedChart[]): SavedChart[] {
  return [...list].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/** The chart-data source id a saved chart's tab reads from. */
export function savedChartSourceId(id: string): string {
  return `saved-chart:${id}`;
}

/** A query spec fit to save: session ids don't outlive the editor they came from. */
export function persistableQuery(spec: ChartQuerySpec): ChartQuerySpec {
  const { sessionId: _session, ...rest } = spec;
  return rest;
}

export function useSavedCharts() {
  return {
    get charts(): SavedChart[] {
      return charts;
    },
    get loaded(): boolean {
      return loaded;
    },
    getById(id: string): SavedChart | null {
      return charts.find((c) => c.id === id) ?? null;
    },
    /** Load the list once; later calls reuse it. */
    async load(force = false): Promise<void> {
      if (loaded && !force) return;
      loading ??= api
        .listSavedCharts()
        .then((list) => {
          charts = sortByName(list);
          loaded = true;
        })
        .finally(() => {
          loading = null;
        });
      return loading;
    },
    async create(input: SavedChartInput): Promise<SavedChart> {
      const saved = await api.createSavedChart({ ...input, query: persistableQuery(input.query) });
      charts = sortByName([...charts, saved]);
      return saved;
    },
    async update(id: string, input: SavedChartInput): Promise<SavedChart> {
      const saved = await api.updateSavedChart(id, {
        ...input,
        query: persistableQuery(input.query),
      });
      charts = sortByName(charts.map((c) => (c.id === id ? saved : c)));
      return saved;
    },
    async remove(id: string): Promise<void> {
      await api.deleteSavedChart(id);
      charts = charts.filter((c) => c.id !== id);
    },
  };
}
