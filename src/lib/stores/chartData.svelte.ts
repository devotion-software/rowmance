import type { ColumnMeta } from '$lib/types';
import { executeQuery, executeMultiQuery } from '$lib/tauri/query';
import { isMutatingStatement } from '$lib/utils/sql';
import { errorMessage } from '$lib/utils/errors';

type CellValue = string | number | boolean | null;

/** The SQL that produced a source's rows and where it ran. */
export interface ChartQuerySpec {
  connectionId: string;
  sql: string;
  database?: string | null;
  instanceDb?: string | null;
  /** Table pages are re-fetched with the same page and size. */
  page?: number;
  pageSize?: number;
  /** Query results re-run in the editor's session so session state still applies. */
  sessionId?: string | null;
}

export interface ChartSourceData {
  columns: ColumnMeta[];
  allRows: CellValue[][];
  selectedRows: CellValue[][];
  /** Label shown above the chart, e.g. "users — shop" or "Monthly sales". */
  source: string;
  sourceId: string;
  /** Short name used for chart tab titles, e.g. "users" or "Monthly sales". */
  title?: string;
  query?: ChartQuerySpec;
}

/** User-chosen chart settings, remembered per sidebar source and per chart tab. */
export interface ChartConfig {
  title: string;
  chartType: string;
  xColumn: string;
  yColumn: string;
  y2Column: string;
  colorColumn: string;
  sizeColumn: string;
  useSelectedOnly: boolean;
  bins: number;
  /** The chart's own colours; unset entries use the palette from Settings. */
  colors?: string[];
}

/** Oldest sources are dropped beyond this, so row data doesn't pile up. */
const MAX_SOURCES = 20;

let sources = $state<Record<string, ChartSourceData>>({});
let currentId = $state<string | null>(null);
let configs = $state<Record<string, ChartConfig>>({});
let refreshing = $state<Record<string, boolean>>({});
let refreshErrors = $state<Record<string, string>>({});

function setSource(data: ChartSourceData) {
  const next = { ...sources };
  delete next[data.sourceId];
  next[data.sourceId] = data;
  const ids = Object.keys(next);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SOURCES))) {
    if (id !== currentId) delete next[id];
  }
  sources = next;
}

export function useChartData() {
  return {
    /** The source the sidebar chart follows (the most recently focused one). */
    get current(): ChartSourceData | null {
      return currentId ? (sources[currentId] ?? null) : null;
    },
    /** A specific source, e.g. the one a chart tab was opened from. */
    get(sourceId: string): ChartSourceData | null {
      return sources[sourceId] ?? null;
    },
    /** Register or replace a source's data and make it the current one. */
    update(data: ChartSourceData) {
      setSource(data);
      currentId = data.sourceId;
    },
    /** Replace a known source's rows, wherever it is shown. Unknown sources are ignored. */
    updateRows(sourceId: string, allRows: CellValue[][], selectedRows: CellValue[][]) {
      const existing = sources[sourceId];
      if (existing) sources = { ...sources, [sourceId]: { ...existing, allRows, selectedRows } };
    },
    clear(sourceId: string) {
      if (currentId === sourceId) currentId = null;
    },
    /** Push data and open the chart panel in the right sidebar. */
    openChart(data: ChartSourceData) {
      setSource(data);
      currentId = data.sourceId;
      document.dispatchEvent(new CustomEvent('open-right-panel', { detail: 'chart' }));
    },

    getConfig(key: string): ChartConfig | null {
      return configs[key] ?? null;
    },
    setConfig(key: string, config: ChartConfig) {
      configs = { ...configs, [key]: config };
    },

    isRefreshing(sourceId: string): boolean {
      return refreshing[sourceId] ?? false;
    },
    refreshError(sourceId: string): string | null {
      return refreshErrors[sourceId] ?? null;
    },
    canRefresh(sourceId: string): boolean {
      const spec = sources[sourceId]?.query;
      return !!spec && !isMutatingStatement(spec.sql);
    },
    /** Re-run a source's SQL and replace its rows with the fresh ones. */
    async refresh(sourceId: string): Promise<void> {
      const src = sources[sourceId];
      const spec = src?.query;
      if (!spec || refreshing[sourceId] || isMutatingStatement(spec.sql)) return;
      refreshing = { ...refreshing, [sourceId]: true };
      const { [sourceId]: _old, ...otherErrors } = refreshErrors;
      refreshErrors = otherErrors;
      try {
        let rows: CellValue[][] | null = null;
        let error: string | null = null;
        if (spec.page !== undefined && spec.pageSize !== undefined) {
          const r = await executeQuery(
            spec.connectionId,
            spec.sql,
            spec.page,
            spec.pageSize,
            spec.database,
            spec.instanceDb,
          );
          if (r.error) error = r.error;
          else rows = r.rows as CellValue[][];
        } else {
          const results = await executeMultiQuery(
            spec.connectionId,
            spec.sql,
            spec.database,
            spec.instanceDb,
            spec.sessionId,
          );
          const r = results.find((x) => x.error || x.columns.length > 0) ?? results[0];
          if (!r) error = 'The query returned no results';
          else if (r.error) error = r.error;
          else rows = r.rows as CellValue[][];
        }
        const latest = sources[sourceId];
        if (rows && latest) {
          // Selected rows refer to the old data, so drop them.
          sources = { ...sources, [sourceId]: { ...latest, allRows: rows, selectedRows: [] } };
        }
        if (error) refreshErrors = { ...refreshErrors, [sourceId]: error };
      } catch (err) {
        refreshErrors = { ...refreshErrors, [sourceId]: errorMessage(err) };
      } finally {
        refreshing = { ...refreshing, [sourceId]: false };
      }
    },
  };
}
