/**
 * Serialisable snapshot of the open tabs and split layout, used by the
 * "Reopen tabs from last session" setting. Pure functions only — the panels
 * store builds/applies sessions and stores/sessionRestore.svelte.ts handles
 * persistence and startup.
 *
 * Only tab identity is kept (kind, connection, database, table/object ids,
 * saved-query links and query editor text). Results, row data and anything
 * secret are never written.
 */
import type { PanelKind, SplitNode } from '$lib/types';
import { CHART_TYPES } from '$lib/charts/chartConfig';
import { normalizePollIntervalMs } from '$lib/utils/widget-poll';

export const SESSION_SNAPSHOT_VERSION = 1;
/** Longest single text field (SQL, description, annotations) kept for one tab. */
export const MAX_TAB_TEXT_LENGTH = 256 * 1024;
/** Total text budget across all tabs; tabs past it are left out. */
export const MAX_TOTAL_TEXT_LENGTH = 2 * 1024 * 1024;
export const MAX_SNAPSHOT_TABS = 200;
const MAX_ID_LENGTH = 1024;
const MAX_LAYOUT_DEPTH = 8;

export interface QueryEditorSnapshot {
  /** Current editor text, when it differs from the content's initialSql. */
  sql?: string;
  database?: string;
  description?: string;
  annotations?: string;
}

export interface SnapshotTab {
  content: PanelKind;
  query?: QueryEditorSnapshot;
}

export interface SnapshotSplit {
  tabs: SnapshotTab[];
  /** Index into tabs of the split's active tab. */
  active: number | null;
}

export type SnapshotNode =
  | { type: 'leaf'; split: number }
  | {
      type: 'container';
      direction: 'horizontal' | 'vertical';
      children: { node: SnapshotNode; size: number }[];
    };

/** A layout plus its tabs — what is restored. */
export interface SessionLayout {
  layout: SnapshotNode;
  splits: SnapshotSplit[];
  /** Index into splits of the focused split. */
  focusedSplit: number;
}

export interface SessionSnapshot extends SessionLayout {
  version: typeof SESSION_SNAPSHOT_VERSION;
  savedAt: number;
}

/** The live state read from the panels store. */
export interface LiveSession {
  layout: SplitNode;
  splits: Record<
    string,
    { items: { id: string; content: PanelKind }[]; focusedItemId: string | null }
  >;
  focusedSplitId: string;
}

/** The subset of a query editor's cached state the snapshot needs. */
export interface LiveQueryState {
  sql: string;
  selectedDatabase?: string;
  description?: string;
  annotations?: string;
}

// ── Validation helpers ────────────────────────────────────────────────────────

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function id(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= MAX_ID_LENGTH ? v : null;
}

function optId(v: unknown): string | undefined {
  return id(v) ?? undefined;
}

function optText(v: unknown): string | undefined {
  return typeof v === 'string' && v.length <= MAX_TAB_TEXT_LENGTH ? v : undefined;
}

/**
 * Whitelist the fields of a tab's content that are worth restoring. Returns
 * null for kinds that aren't restored (results views, release notes, empty)
 * or content that doesn't validate. Query editors lose their editorId (a new
 * one is assigned on restore) and keep their initial* baseline only when
 * linked to a saved query.
 */
export function sanitizeContent(raw: unknown): PanelKind | null {
  if (!isRecord(raw)) return null;
  switch (raw.kind) {
    case 'query_editor': {
      const connectionId = id(raw.connectionId);
      if (!connectionId) return null;
      const savedQueryId = optId(raw.savedQueryId);
      const content: PanelKind = { kind: 'query_editor', connectionId };
      const database = optId(raw.database);
      if (database) content.database = database;
      if (savedQueryId) {
        content.savedQueryId = savedQueryId;
        const name = optId(raw.savedQueryName);
        if (name) content.savedQueryName = name;
        const sql = optText(raw.initialSql);
        if (sql !== undefined) content.initialSql = sql;
        const description = optText(raw.initialDescription);
        if (description !== undefined) content.initialDescription = description;
        const annotations = optText(raw.initialAnnotations);
        if (annotations !== undefined) content.initialAnnotations = annotations;
      }
      return content;
    }
    case 'table_browser':
    case 'table_structure': {
      const connectionId = id(raw.connectionId);
      const database = typeof raw.database === 'string' ? raw.database : null;
      const table = id(raw.table);
      if (!connectionId || database === null || !table) return null;
      const instanceDb = optId(raw.instanceDb);
      return { kind: raw.kind, connectionId, database, table, ...(instanceDb && { instanceDb }) };
    }
    case 'ddl_viewer': {
      const connectionId = id(raw.connectionId);
      const database = typeof raw.database === 'string' ? raw.database : null;
      const objectName = id(raw.objectName);
      const objectType = raw.objectType === 'view' ? 'view' : 'table';
      if (!connectionId || database === null || !objectName) return null;
      const content: PanelKind = {
        kind: 'ddl_viewer',
        connectionId,
        database,
        objectName,
        objectType,
      };
      const instanceDb = optId(raw.instanceDb);
      if (instanceDb) content.instanceDb = instanceDb;
      return content;
    }
    case 'erd': {
      const connectionId = id(raw.connectionId);
      const database = typeof raw.database === 'string' ? raw.database : null;
      if (!connectionId || database === null) return null;
      const content: PanelKind = { kind: 'erd', connectionId, database };
      const instanceDb = optId(raw.instanceDb);
      if (instanceDb) content.instanceDb = instanceDb;
      return content;
    }
    case 'user_manager':
    case 'server_admin': {
      const connectionId = id(raw.connectionId);
      return connectionId ? { kind: raw.kind, connectionId } : null;
    }
    case 'dashboard': {
      const dashboardId = id(raw.dashboardId);
      return dashboardId ? { kind: 'dashboard', dashboardId } : null;
    }
    case 'ai_chat': {
      const conversationId = id(raw.conversationId);
      return conversationId ? { kind: 'ai_chat', conversationId } : null;
    }
    case 'chart':
      return sanitizeChart(raw);
    case 'settings':
    case 'speed_analysis':
    case 'releases':
    case 'oracle_client_help':
    case 'connections':
      return { kind: raw.kind };
    default:
      return null;
  }
}

const CHART_TYPE_KEYS = new Set(CHART_TYPES.map((t) => t.key));

/**
 * A chart tab is restored when it can reload its data: a saved chart, or a
 * chart that kept the SQL behind it. Its settings come back as they were
 * when the tab was opened.
 */
function sanitizeChart(raw: Record<string, unknown>): PanelKind | null {
  const savedChartId = optId(raw.savedChartId);
  const q = isRecord(raw.query) ? raw.query : null;
  const connectionId = q ? id(q.connectionId) : null;
  const sql = q ? optText(q.sql) : undefined;
  const query =
    q && connectionId && sql
      ? {
          connectionId,
          sql,
          ...(typeof q.database === 'string' && { database: q.database }),
          ...(typeof q.instanceDb === 'string' && { instanceDb: q.instanceDb }),
          ...(Number.isInteger(q.page) && { page: q.page as number }),
          ...(Number.isInteger(q.pageSize) && { pageSize: q.pageSize as number }),
        }
      : undefined;
  if (!savedChartId && !query) return null;
  const chartId = optId(raw.chartId) ?? crypto.randomUUID();
  const content: PanelKind = {
    kind: 'chart',
    chartId,
    sourceId: savedChartId ? `saved-chart:${savedChartId}` : `restored-chart:${chartId}`,
  };
  if (savedChartId) content.savedChartId = savedChartId;
  if (query) content.query = query;
  const label = optId(raw.sourceLabel);
  if (label) content.sourceLabel = label;
  const cfg = isRecord(raw.initialConfig) ? raw.initialConfig : null;
  if (cfg && typeof cfg.chartType === 'string' && CHART_TYPE_KEYS.has(cfg.chartType as never)) {
    const str = (v: unknown) => (typeof v === 'string' ? v : '');
    content.initialConfig = {
      title: str(cfg.title),
      chartType: cfg.chartType,
      xColumn: str(cfg.xColumn),
      yColumn: str(cfg.yColumn),
      y2Column: str(cfg.y2Column),
      colorColumn: str(cfg.colorColumn),
      sizeColumn: str(cfg.sizeColumn),
      useSelectedOnly: cfg.useSelectedOnly === true,
      bins: Number.isInteger(cfg.bins) ? (cfg.bins as number) : 20,
      ...(normalizePollIntervalMs(cfg.liveIntervalMs) && {
        liveIntervalMs: normalizePollIntervalMs(cfg.liveIntervalMs) as number,
      }),
      ...(Array.isArray(cfg.colors) && {
        colors: cfg.colors.filter((c): c is string => typeof c === 'string').slice(0, 64),
      }),
    };
  }
  return content;
}

/** The connection a tab belongs to, if any. */
export function contentConnectionId(content: PanelKind): string | null {
  if (content.kind === 'chart') return content.query?.connectionId ?? null;
  return 'connectionId' in content ? content.connectionId : null;
}

/**
 * Whether a restored tab should wait for the user before loading. These tabs
 * fetch from their connection (or, for dashboards, several connections, which
 * they connect to themselves) as soon as they are shown. Query editors and
 * the remaining kinds cope with a closed connection on their own.
 */
export function restoresDormant(content: PanelKind): boolean {
  switch (content.kind) {
    case 'table_browser':
    case 'table_structure':
    case 'ddl_viewer':
    case 'erd':
    case 'user_manager':
    case 'server_admin':
    case 'dashboard':
    case 'chart':
      return true;
    default:
      return false;
  }
}

function sanitizeQuery(raw: unknown): QueryEditorSnapshot | undefined {
  if (!isRecord(raw)) return undefined;
  const query: QueryEditorSnapshot = {};
  const sql = optText(raw.sql);
  if (sql !== undefined) query.sql = sql;
  const database = optId(raw.database);
  if (database) query.database = database;
  const description = optText(raw.description);
  if (description !== undefined) query.description = description;
  const annotations = optText(raw.annotations);
  if (annotations !== undefined) query.annotations = annotations;
  return query;
}

function tabTextLength(tab: SnapshotTab): number {
  let n = 0;
  if (tab.content.kind === 'query_editor') {
    n += tab.content.initialSql?.length ?? 0;
    n += tab.content.initialDescription?.length ?? 0;
    n += tab.content.initialAnnotations?.length ?? 0;
  }
  n += tab.query?.sql?.length ?? 0;
  n += tab.query?.description?.length ?? 0;
  n += tab.query?.annotations?.length ?? 0;
  return n;
}

function tooLong(text: string | undefined): boolean {
  return text !== undefined && text.length > MAX_TAB_TEXT_LENGTH;
}

// ── Building ──────────────────────────────────────────────────────────────────

function snapshotTab(
  content: PanelKind,
  getQueryState: (editorId: string) => LiveQueryState | undefined,
): SnapshotTab | null {
  if (content.kind === 'query_editor') {
    const live = content.editorId ? getQueryState(content.editorId) : undefined;
    const sql = live?.sql ?? content.initialSql ?? '';
    const description = live?.description ?? content.initialDescription;
    const annotations = live?.annotations ?? content.initialAnnotations;
    if (
      tooLong(sql) ||
      tooLong(description) ||
      tooLong(annotations) ||
      tooLong(content.initialSql) ||
      tooLong(content.initialDescription) ||
      tooLong(content.initialAnnotations)
    ) {
      return null;
    }
    const sanitized = sanitizeContent(content);
    if (!sanitized || sanitized.kind !== 'query_editor') return null;
    const query: QueryEditorSnapshot = {};
    if (sql !== (sanitized.initialSql ?? '')) query.sql = sql;
    const database = live?.selectedDatabase || content.database;
    if (database) query.database = database;
    if (description !== undefined && description !== sanitized.initialDescription)
      query.description = description;
    if (annotations !== undefined && annotations !== sanitized.initialAnnotations)
      query.annotations = annotations;
    return Object.keys(query).length > 0 ? { content: sanitized, query } : { content: sanitized };
  }
  const sanitized = sanitizeContent(content);
  return sanitized ? { content: sanitized } : null;
}

/** Drop leaves not in keep, collapse single-child containers and re-spread sizes. */
function pruneLayout(node: SnapshotNode, keep: (split: number) => boolean): SnapshotNode | null {
  if (node.type === 'leaf') return keep(node.split) ? node : null;
  const children: { node: SnapshotNode; size: number }[] = [];
  for (const child of node.children) {
    const pruned = pruneLayout(child.node, keep);
    if (pruned) children.push({ node: pruned, size: child.size });
  }
  if (children.length === 0) return null;
  if (children.length === 1) return children[0].node;
  const total = children.reduce((sum, c) => sum + c.size, 0);
  const scaled =
    total > 0
      ? children.map((c) => ({ ...c, size: (c.size / total) * 100 }))
      : children.map((c) => ({ ...c, size: 100 / children.length }));
  return { ...node, children: scaled };
}

/** Renumber leaves after pruning so splits is dense and in layout order. */
function compact(layout: SessionLayout): SessionLayout | null {
  const kept = layout.splits.map((s) => s.tabs.length > 0);
  const pruned = pruneLayout(layout.layout, (i) => kept[i] === true);
  if (!pruned) return null;

  const order: number[] = [];
  const collect = (n: SnapshotNode) => {
    if (n.type === 'leaf') order.push(n.split);
    else n.children.forEach((c) => collect(c.node));
  };
  collect(pruned);
  const remap = new Map(order.map((oldIndex, newIndex) => [oldIndex, newIndex]));
  const renumber = (n: SnapshotNode): SnapshotNode =>
    n.type === 'leaf'
      ? { type: 'leaf', split: remap.get(n.split) ?? 0 }
      : { ...n, children: n.children.map((c) => ({ ...c, node: renumber(c.node) })) };

  const focusedSplit = remap.get(layout.focusedSplit) ?? 0;
  return {
    layout: renumber(pruned),
    splits: order.map((i) => layout.splits[i]),
    focusedSplit,
  };
}

/**
 * Build a snapshot from the live panel state. Returns null when there is
 * nothing worth restoring. Tabs whose text is too large, or that would push
 * the snapshot past its total budget, are left out.
 */
export function buildSnapshot(
  session: LiveSession,
  getQueryState: (editorId: string) => LiveQueryState | undefined,
  now = Date.now(),
): SessionSnapshot | null {
  const splitIndex = new Map<string, number>();
  const splits: SnapshotSplit[] = [];
  let tabCount = 0;
  let textBudget = MAX_TOTAL_TEXT_LENGTH;

  const convert = (node: SplitNode, depth: number): SnapshotNode | null => {
    if (node.type === 'leaf') {
      if (splitIndex.has(node.splitId)) return null;
      const state = session.splits[node.splitId];
      const tabs: SnapshotTab[] = [];
      let active: number | null = null;
      for (const item of state?.items ?? []) {
        if (tabCount >= MAX_SNAPSHOT_TABS) break;
        const tab = snapshotTab(item.content, getQueryState);
        if (!tab) continue;
        const len = tabTextLength(tab);
        if (len > textBudget) continue;
        textBudget -= len;
        if (item.id === state.focusedItemId) active = tabs.length;
        tabs.push(tab);
        tabCount++;
      }
      splitIndex.set(node.splitId, splits.length);
      splits.push({ tabs, active });
      return { type: 'leaf', split: splits.length - 1 };
    }
    if (depth >= MAX_LAYOUT_DEPTH) return null;
    const children: { node: SnapshotNode; size: number }[] = [];
    for (const child of node.children) {
      const converted = convert(child.node, depth + 1);
      if (converted) children.push({ node: converted, size: child.size });
    }
    if (children.length === 0) return null;
    return { type: 'container', direction: node.direction, children };
  };

  const layout = convert(session.layout, 0);
  if (!layout) return null;
  const compacted = compact({
    layout,
    splits,
    focusedSplit: splitIndex.get(session.focusedSplitId) ?? 0,
  });
  if (!compacted) return null;
  return { version: SESSION_SNAPSHOT_VERSION, savedAt: now, ...compacted };
}

// ── Parsing ───────────────────────────────────────────────────────────────────

function parseNode(raw: unknown, splitCount: number, seen: Set<number>, depth: number) {
  if (!isRecord(raw) || depth > MAX_LAYOUT_DEPTH) return null;
  if (raw.type === 'leaf') {
    const split = raw.split;
    if (typeof split !== 'number' || !Number.isInteger(split)) return null;
    if (split < 0 || split >= splitCount || seen.has(split)) return null;
    seen.add(split);
    return { type: 'leaf', split } as SnapshotNode;
  }
  if (raw.type !== 'container') return null;
  if (raw.direction !== 'horizontal' && raw.direction !== 'vertical') return null;
  if (!Array.isArray(raw.children) || raw.children.length < 2) return null;
  const children: { node: SnapshotNode; size: number }[] = [];
  for (const child of raw.children) {
    if (!isRecord(child)) return null;
    const size = child.size;
    if (typeof size !== 'number' || !Number.isFinite(size) || size < 0) return null;
    const node: SnapshotNode | null = parseNode(child.node, splitCount, seen, depth + 1);
    if (!node) return null;
    children.push({ node, size });
  }
  return { type: 'container', direction: raw.direction, children } as SnapshotNode;
}

/**
 * Parse a stored snapshot. Anything malformed, from another format version,
 * or with a broken layout yields null; individual invalid tabs are dropped.
 */
export function parseSnapshot(raw: string | null | undefined): SessionSnapshot | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(data) || data.version !== SESSION_SNAPSHOT_VERSION) return null;
  if (!Array.isArray(data.splits) || data.splits.length === 0) return null;

  const splits: SnapshotSplit[] = [];
  let tabCount = 0;
  for (const rawSplit of data.splits) {
    if (!isRecord(rawSplit) || !Array.isArray(rawSplit.tabs)) return null;
    const tabs: SnapshotTab[] = [];
    let active: number | null = null;
    for (const [i, rawTab] of (rawSplit.tabs as unknown[]).entries()) {
      if (tabCount >= MAX_SNAPSHOT_TABS || !isRecord(rawTab)) continue;
      const content = sanitizeContent(rawTab.content);
      if (!content) continue;
      if (i === rawSplit.active) active = tabs.length;
      const query = content.kind === 'query_editor' ? sanitizeQuery(rawTab.query) : undefined;
      tabs.push(query ? { content, query } : { content });
      tabCount++;
    }
    splits.push({ tabs, active });
  }

  const seen = new Set<number>();
  const layout = parseNode(data.layout, splits.length, seen, 0);
  if (!layout || seen.size !== splits.length) return null;

  const focused = data.focusedSplit;
  const focusedSplit =
    typeof focused === 'number' && Number.isInteger(focused) && focused >= 0
      ? Math.min(focused, splits.length - 1)
      : 0;
  const savedAt = typeof data.savedAt === 'number' ? data.savedAt : 0;
  const compacted = compact({ layout, splits, focusedSplit });
  if (!compacted) return null;
  return { version: SESSION_SNAPSHOT_VERSION, savedAt, ...compacted };
}

export function serializeSnapshot(snapshot: SessionSnapshot): string {
  return JSON.stringify(snapshot);
}

// ── Restore planning ──────────────────────────────────────────────────────────

export interface RestoreOptions {
  /** Whether a saved connection with this id still exists. */
  connectionExists: (connectionId: string) => boolean;
  /** Maximum number of splits allowed by the current settings. */
  maxSplits: number;
}

/**
 * Decide what to reopen: drops tabs whose connection no longer exists and
 * splits left empty, and collapses everything into one split if the layout
 * no longer fits the split limits. Returns null when nothing is left.
 */
export function planRestore(
  snapshot: SessionLayout,
  options: RestoreOptions,
): SessionLayout | null {
  const splits = snapshot.splits.map((split) => {
    const tabs: SnapshotTab[] = [];
    let active: number | null = null;
    // When the active tab is dropped, fall back to the kept tab that took its place.
    let fallback = 0;
    for (const [i, tab] of split.tabs.entries()) {
      const connectionId = contentConnectionId(tab.content);
      if (connectionId && !options.connectionExists(connectionId)) continue;
      if (i === split.active) active = tabs.length;
      if (split.active !== null && i < split.active) fallback = tabs.length + 1;
      tabs.push(tab);
    }
    if (active === null && tabs.length > 0) active = Math.min(fallback, tabs.length - 1);
    return { tabs, active };
  });

  const compacted = compact({ ...snapshot, splits });
  if (!compacted) return null;

  if (compacted.splits.length > Math.max(1, options.maxSplits)) {
    const focused = compacted.splits[compacted.focusedSplit];
    const tabs = compacted.splits.flatMap((s) => s.tabs);
    const activeTab = focused?.active != null ? focused.tabs[focused.active] : undefined;
    return {
      layout: { type: 'leaf', split: 0 },
      splits: [{ tabs, active: activeTab ? tabs.indexOf(activeTab) : 0 }],
      focusedSplit: 0,
    };
  }
  return compacted;
}
