import type { ColumnMeta } from '$lib/types';
import { executeQuery, executeMultiQuery } from '$lib/tauri/query';
import { isMutatingStatement } from '$lib/utils/sql';
import { errorMessage } from '$lib/utils/errors';
import { useConnections } from '$lib/stores/connections.svelte';
import { normalizePollIntervalMs, startWidgetPoller } from '$lib/utils/widget-poll';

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
  /** Re-query this often while the chart is open (saved with the chart). */
  liveIntervalMs?: number;
}

/** Oldest sources are dropped beyond this, so row data doesn't pile up. */
const MAX_SOURCES = 20;

let sources = $state<Record<string, ChartSourceData>>({});
let currentId = $state<string | null>(null);
let configs = $state<Record<string, ChartConfig>>({});
let refreshing = $state<Record<string, boolean>>({});
let refreshErrors = $state<Record<string, string>>({});

let loadingSources = $state<Record<string, boolean>>({});

/** Run a source's SQL: the first result with columns, or its error. */
async function runSpec(
  spec: ChartQuerySpec,
): Promise<{ columns: ColumnMeta[]; rows: CellValue[][] } | { error: string }> {
  if (spec.page !== undefined && spec.pageSize !== undefined) {
    const r = await executeQuery(
      spec.connectionId,
      spec.sql,
      spec.page,
      spec.pageSize,
      spec.database,
      spec.instanceDb,
    );
    if (r.error) return { error: r.error };
    return { columns: r.columns as ColumnMeta[], rows: r.rows as CellValue[][] };
  }
  const results = await executeMultiQuery(
    spec.connectionId,
    spec.sql,
    spec.database,
    spec.instanceDb,
    spec.sessionId,
  );
  const r = results.find((x) => x.error || x.columns.length > 0) ?? results[0];
  if (!r) return { error: 'The query returned no results' };
  if (r.error) return { error: r.error };
  return { columns: r.columns as ColumnMeta[], rows: r.rows as CellValue[][] };
}

/** Re-run a source's SQL and replace its rows with the fresh ones. */
async function refreshSource(sourceId: string): Promise<void> {
  const src = sources[sourceId];
  const spec = src?.query;
  if (!spec || refreshing[sourceId] || isMutatingStatement(spec.sql)) return;
  refreshing = { ...refreshing, [sourceId]: true };
  const { [sourceId]: _old, ...otherErrors } = refreshErrors;
  refreshErrors = otherErrors;
  try {
    const result = await runSpec(spec);
    const rows = 'rows' in result ? result.rows : null;
    const error = 'error' in result ? result.error : null;
    const latest = sources[sourceId];
    if (rows && latest) {
      // Selected rows refer to the old data, so drop them.
      sources = { ...sources, [sourceId]: { ...latest, allRows: rows, selectedRows: [] } };
      lastRefreshedAt = { ...lastRefreshedAt, [sourceId]: Date.now() };
    }
    if (error) refreshErrors = { ...refreshErrors, [sourceId]: error };
  } catch (err) {
    refreshErrors = { ...refreshErrors, [sourceId]: errorMessage(err) };
  } finally {
    refreshing = { ...refreshing, [sourceId]: false };
  }
}

// ── Live ───────────────────────────────────────────────────────────────────────

let liveIntervals = $state<Record<string, number>>({});
let lastRefreshedAt = $state<Record<string, number>>({});
const watchers = new Map<string, number>();
const pollers = new Map<string, { ms: number; stop: () => void }>();

/** Start or stop a source's poller to match its Live setting and whether it's shown. */
function syncPoller(sourceId: string) {
  const ms = liveIntervals[sourceId];
  const wanted = !!ms && (watchers.get(sourceId) ?? 0) > 0 && !!sources[sourceId];
  const running = pollers.get(sourceId);
  if (running && (!wanted || running.ms !== ms)) {
    running.stop();
    pollers.delete(sourceId);
  }
  if (wanted && !pollers.has(sourceId)) {
    pollers.set(sourceId, {
      ms,
      stop: startWidgetPoller({
        intervalMs: ms,
        run: () => refreshSource(sourceId),
        isBusy: () => refreshing[sourceId] ?? false,
      }),
    });
  }
}

function setSource(data: ChartSourceData) {
  const next = { ...sources };
  delete next[data.sourceId];
  next[data.sourceId] = data;
  const ids = Object.keys(next);
  const evicted: string[] = [];
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SOURCES))) {
    if (id !== currentId) {
      delete next[id];
      evicted.push(id);
    }
  }
  sources = next;
  for (const id of [data.sourceId, ...evicted]) syncPoller(id);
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
    /** Register or replace a source's data without changing which one the sidebar follows. */
    put(data: ChartSourceData) {
      setSource(data);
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

    isLoading(sourceId: string): boolean {
      return loadingSources[sourceId] ?? false;
    },
    /**
     * Make sure a source exists, running its SQL when it doesn't (a saved
     * chart, or a chart tab whose table was closed). Connects first if
     * needed. Doesn't change which source the sidebar follows.
     */
    async load(
      sourceId: string,
      spec: ChartQuerySpec,
      label: { source: string; title?: string },
    ): Promise<void> {
      if (sources[sourceId] || loadingSources[sourceId]) return;
      loadingSources = { ...loadingSources, [sourceId]: true };
      const { [sourceId]: _old, ...otherErrors } = refreshErrors;
      refreshErrors = otherErrors;
      try {
        const connections = useConnections();
        if (!connections.isActive(spec.connectionId)) await connections.connect(spec.connectionId);
        const result = await runSpec(spec);
        if ('error' in result) {
          refreshErrors = { ...refreshErrors, [sourceId]: result.error };
          return;
        }
        setSource({
          columns: result.columns,
          allRows: result.rows,
          selectedRows: [],
          source: label.source,
          title: label.title,
          sourceId,
          query: spec,
        });
      } catch (err) {
        refreshErrors = { ...refreshErrors, [sourceId]: errorMessage(err) };
      } finally {
        loadingSources = { ...loadingSources, [sourceId]: false };
      }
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
    refresh(sourceId: string): Promise<void> {
      return refreshSource(sourceId);
    },

    /** How often a source is re-queried while Live, or null when it isn't. */
    liveInterval(sourceId: string): number | null {
      return liveIntervals[sourceId] ?? null;
    },
    /** When a source's rows were last fetched by a refresh or Live poll. */
    lastRefreshed(sourceId: string): number | null {
      return lastRefreshedAt[sourceId] ?? null;
    },
    /** Turn Live on (re-query every `intervalMs`) or off (null) for a source. */
    setLive(sourceId: string, intervalMs: number | null) {
      const ms = normalizePollIntervalMs(intervalMs);
      if (ms && !isMutatingStatement(sources[sourceId]?.query?.sql ?? 'x')) {
        liveIntervals = { ...liveIntervals, [sourceId]: ms };
      } else {
        const { [sourceId]: _off, ...rest } = liveIntervals;
        liveIntervals = rest;
      }
      syncPoller(sourceId);
    },
    /**
     * Note that a view is showing a source. A Live source is only polled
     * while something shows it; call the returned function on unmount.
     */
    watch(sourceId: string): () => void {
      watchers.set(sourceId, (watchers.get(sourceId) ?? 0) + 1);
      syncPoller(sourceId);
      return () => {
        watchers.set(sourceId, Math.max(0, (watchers.get(sourceId) ?? 1) - 1));
        syncPoller(sourceId);
      };
    },
  };
}
