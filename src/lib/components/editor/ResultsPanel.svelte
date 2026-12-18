<script lang="ts">
  import { tick, untrack } from 'svelte';
  import type { QueryResult } from '$lib/types';
  import type { ColumnMeta } from '$lib/types';
  import Loader from '$lib/components/ui/Loader.svelte';
  import DataTable, {
    type PageInfo,
    type QuickViewData,
  } from '$lib/components/table/DataTable.svelte';
  import { listForeignKeys, listColumns, listIndexes } from '$lib/tauri/schema';
  import { useVirtualRelations } from '$lib/stores/virtualRelations.svelte';
  import { resultColumnSources } from '$lib/utils/resultColumnSources';
  import { relationTargets, type RelationTarget } from '$lib/utils/relationTargets';
  import { openRelationTarget, fetchRelationQuickView } from '$lib/utils/relationNav';
  import { pickRelationTarget } from '$lib/stores/relationPicker.svelte';
  import type { ForeignKeyInfo } from '$lib/types';
  import ChevronIcon from '$lib/components/icons/ChevronIcon.svelte';
  import ChevronDoubleIcon from '$lib/components/icons/ChevronDoubleIcon.svelte';
  import ColumnPicker from '$lib/components/table/ColumnPicker.svelte';
  import {
    exportResultToFile,
    exportResultToClipboard,
    type ExportFormat,
  } from '$lib/tauri/export';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { errorMessage, isNotConnectedError } from '$lib/utils/errors';
  import { useToast } from '$lib/stores/toast.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import type { RowChange, RowDelete } from '$lib/tauri/query';
  import { saveTableChanges } from '$lib/tauri/query';
  import { useLastOperation } from '$lib/stores/lastOperation.svelte';
  import type { RevertRowChange } from '$lib/stores/revert.svelte';
  import { beginUndoCapture, type UndoCapture } from '$lib/utils/undoCapture';
  import {
    isSingleTableResult,
    resultUndoColumns,
    partialColumnsReason,
  } from '$lib/utils/resultsUndo';
  import { isReadOnlySelect } from '$lib/utils/sql';
  import UndoLastOperationButton from '$lib/components/table/UndoLastOperationButton.svelte';
  import {
    qi as dialectQi,
    formatSqlValue as dialectFmtVal,
    defaultDialectInfo,
  } from '$lib/utils/dialect';
  import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
  import { portal } from '$lib/actions/portal';
  import SqlHighlight from '$lib/components/ui/SqlHighlight.svelte';
  import AiModal from '$lib/components/ai/AiModal.svelte';
  import { aiModalCache, aiModalCacheKey, queryTabId } from '$lib/stores/aiModalCache.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { effectiveAiContextLevel } from '$lib/ai/contextLevel';
  import { useCellSelection } from '$lib/stores/cellSelection.svelte';
  import { useLiveView } from '$lib/stores/liveView.svelte';
  import CopyIcon from '$lib/components/icons/CopyIcon.svelte';
  import PlusIcon from '$lib/components/icons/PlusIcon.svelte';
  import { useChartData } from '$lib/stores/chartData.svelte';

  const toast = useToast();
  const connections = useConnections();
  const settingsStore = useSettings();
  const cellSelectionStore = useCellSelection();
  const liveView = useLiveView();
  const chartStore = useChartData();

  interface Props {
    results: QueryResult[];
    statements?: string[];
    connectionId?: string;
    database?: string;
    instanceDb?: string | null;
    editorId?: string;
    executedSql?: string;
    queryName?: string;
    isRunning?: boolean;
    initialActiveTab?: number;
    onActiveTabChange?: (_tab: number) => void;
    variableValues?: Record<string, string | null>;
    /** Runs the query that produced these results again (e.g. after an undo changed its rows). */
    onRerun?: () => void;
  }

  let {
    results,
    statements = [],
    connectionId,
    database,
    instanceDb,
    editorId,
    executedSql,
    queryName,
    isRunning = false,
    initialActiveTab = 0,
    onActiveTabChange,
    variableValues = {},
    onRerun,
  }: Props = $props();

  const canLive = $derived(!!editorId && !!executedSql?.trim());
  const isLive = $derived(editorId ? liveView.isQueryLive(editorId) : false);

  function toggleLive(): void {
    if (!editorId || !executedSql?.trim()) return;
    liveView.toggleQueryLive(editorId, {
      connectionId: connectionId ?? '',
      database: database ?? null,
      instanceDb,
      sql: executedSql,
      queryName,
    });
  }

  type CellValue = string | number | boolean | null;

  let activeTab = $state(untrack(() => initialActiveTab));

  $effect(() => {
    // Reset to first tab whenever results change (new execution).
    results;
    untrack(() => {
      activeTab = 0;
    });
  });

  $effect(() => {
    const tab = activeTab;
    untrack(() => onActiveTabChange?.(tab));
  });

  let result = $derived(results[activeTab] ?? null);

  let successCount = $derived(results.filter((r) => r.error === null).length);
  let errorCount = $derived(results.filter((r) => r.error !== null).length);

  let rowLabel = $derived(
    result
      ? `${result.rows.length.toLocaleString()} row${result.rows.length !== 1 ? 's' : ''}`
      : '',
  );

  function formatDuration(us: number): string {
    if (us >= 1_000_000) return `${(us / 1_000_000).toFixed(2)}s`;
    if (us >= 1_000) return `${(us / 1_000).toFixed(1)}ms`;
    return `${us}µs`;
  }
  let durationLabel = $derived(result ? formatDuration(result.durationUs) : '');

  let affectedLabel = $derived(
    result?.affectedRows != null ? `${result.affectedRows} affected` : '',
  );

  // Whether we have a meaningful data payload (successful query with columns).
  let hasData = $derived(result !== null && result.error === null && result.columns.length > 0);

  // Strip leading -- and /* */ comments so the tab shows the executable SQL,
  // not the comment text (which would collapse into the SQL visually at nowrap).
  function displaySql(sql: string): string {
    let s = sql;
    for (;;) {
      s = s.trimStart();
      if (s.startsWith('--')) {
        const nl = s.indexOf('\n');
        if (nl === -1) return '';
        s = s.slice(nl + 1);
      } else if (s.startsWith('/*')) {
        const end = s.indexOf('*/');
        if (end === -1) return '';
        s = s.slice(end + 2);
      } else {
        break;
      }
    }
    return s.trim();
  }

  // Detect @varnames being SET in the active statement (MySQL/MariaDB style).
  let setVariableNames = $derived.by((): string[] => {
    const stmt = statements[activeTab];
    if (!stmt) return [];
    const cleaned = stmt
      .replace(/--[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim();
    if (!/^\s*SET\s+@/i.test(cleaned)) return [];
    const re = /@([a-zA-Z_]\w*)\s*:?=/g;
    const vars: string[] = [];
    let m;
    while ((m = re.exec(cleaned)) !== null) {
      vars.push(`@${m[1]}`);
    }
    return vars;
  });

  // ── Chart integration ─────────────────────────────────────────────────────

  let chartSelectedRows = $state<CellValue[][]>([]);
  const chartSourceId = $derived(`result-panel:${activeTab}`);

  // Live-update chart when result rows change (only if this source is active).
  // untrack prevents tracking chartSource inside update() and causing an infinite loop.
  $effect(() => {
    const r = result;
    const sid = chartSourceId;
    if (!r || !r.columns) return;
    untrack(() => chartStore.updateRows(sid, r.rows as CellValue[][], chartSelectedRows));
  });

  // ── Editing state ─────────────────────────────────────────────────────────

  let pendingChanges = $state<Map<string, Map<string, CellValue>>>(new Map());
  let originalRows = $state<Map<string, CellValue[]>>(new Map());
  let pendingDeletedRows = $state<Map<string, CellValue[]>>(new Map());
  let addRowTrigger = $state(0);
  let tableKey = $state(0);
  let isSaving = $state(false);
  let saveError = $state<string | null>(null);
  let pendingSafeModeConfirm = $state<{ resolve: (_result: boolean) => void; sql: string } | null>(
    null,
  );

  // Column management (session-only, no persistence for query results)
  let hiddenColumns = $state<Set<string>>(new Set());
  let colWidths = $state<Record<string, number>>({});
  let columnOrder = $state<string[]>([]);
  let columnOrderOverride = $state<string[] | undefined>(undefined);

  // AI summarise. A summary still open when the tab was switched away is
  // reopened with its cached (or still loading) answer.
  const summariseCacheKey = untrack(() =>
    editorId ? aiModalCacheKey(queryTabId(editorId), 'summarise') : undefined,
  );
  let showAiSummarise = $state(
    untrack(() => !!summariseCacheKey && aiModalCache.has(summariseCacheKey)),
  );

  // Search
  let showLocalSearch = $state(false);
  let localSearchTerm = $state('');
  let localSearchInputEl = $state<HTMLInputElement | null>(null);

  // Column picker
  let showColumnPicker = $state(false);
  let columnPickerAnchorEl = $state<HTMLButtonElement | null>(null);
  let pickerTop = $state(0);
  let pickerLeft = $state(0);

  // ── Derived editing values ────────────────────────────────────────────────

  let reconnecting = $state(false);

  async function handleReconnect() {
    if (!connectionId) return;
    reconnecting = true;
    try {
      await connections.connect(connectionId);
    } catch (err) {
      toast.addToast(errorMessage(err), 'error');
    } finally {
      reconnecting = false;
    }
  }

  let connectionReadOnly = $derived(
    connectionId ? (connections.getById(connectionId)?.readOnly ?? false) : true,
  );
  let canEdit = $derived(!!connectionId && !connectionReadOnly && hasData);

  // Extract table name from the active statement's SQL
  let detectedTable = $derived.by(() => {
    const stmt = statements[activeTab];
    if (!stmt) return null;
    const m = stmt.match(/\bFROM\s+(?:[`"']?\w+[`"']?\s*\.\s*)?[`"']?(\w+)[`"']?\b/i);
    return m ? m[1] : null;
  });

  // Also try to detect database from SQL (e.g., FROM mydb.users)
  let detectedDatabase = $derived.by(() => {
    const stmt = statements[activeTab];
    if (!stmt || !database) return database ?? null;
    const m = stmt.match(/\bFROM\s+[`"']?(\w+)[`"']?\s*\.\s*[`"']?\w+[`"']?\b/i);
    return m ? m[1] : (database ?? null);
  });

  let canSave = $derived(canEdit && detectedTable !== null && !!detectedDatabase);

  // ── Foreign-key / virtual-relation navigation ─────────────────────────────
  // Result columns that come straight from a table column (see
  // resultColumnSources) get the same cmd-click / cmd-shift-click as the table view.

  const vrStore = useVirtualRelations();

  const columnSources = $derived.by(() => {
    const stmt = statements[activeTab];
    if (!stmt || !result || !connectionId) return new Map();
    return resultColumnSources(
      stmt,
      result.columns.map((c) => c.name),
    );
  });

  // FKs per source table, keyed "db\u0000table".
  let sourceForeignKeys = $state<Map<string, ForeignKeyInfo[]>>(new Map());

  function sourceDb(src: { database: string | null }): string {
    return src.database ?? database ?? '';
  }

  $effect(() => {
    const sources = columnSources;
    const connId = connectionId;
    const instance = instanceDb;
    if (!connId || sources.size === 0) {
      sourceForeignKeys = new Map();
      return;
    }
    const keys = [...new Set([...sources.values()].map((s) => `${sourceDb(s)}\u0000${s.table}`))];
    let cancelled = false;
    Promise.all(
      keys.map(async (key) => {
        const [db, table] = key.split('\u0000');
        const fks = await listForeignKeys(connId, db, table, instance).catch(() => []);
        return [key, fks] as const;
      }),
    ).then((entries) => {
      if (!cancelled) sourceForeignKeys = new Map(entries);
    });
    return () => {
      cancelled = true;
    };
  });

  function columnTargets(colName: string, row: Record<string, CellValue>): RelationTarget[] {
    const src = columnSources.get(colName);
    if (!src || !connectionId) return [];
    const db = sourceDb(src);
    // Re-key the row by the source table's own column names (polymorphic
    // relations look up their type column by name).
    const sourceRow: Record<string, CellValue> = {};
    for (const [name, other] of columnSources) {
      if (other.table === src.table && sourceDb(other) === db) sourceRow[other.column] = row[name];
    }
    return relationTargets(
      { connectionId, database: db, table: src.table, column: src.column, row: sourceRow },
      sourceForeignKeys.get(`${db}\u0000${src.table}`) ?? [],
      vrStore.relations,
      vrStore.polymorphicRelations,
    );
  }

  // Mark columns that can link anywhere so DataTable shows them as links.
  const navColumns = $derived.by(() => {
    if (!result) return [];
    return result.columns.map((col) => {
      const src = columnSources.get(col.name);
      if (!src || !connectionId) return col;
      const db = sourceDb(src);
      const linkable =
        (sourceForeignKeys.get(`${db}\u0000${src.table}`) ?? []).some((fk) =>
          fk.columns.includes(src.column),
        ) ||
        vrStore.hasForwardFrom(connectionId, db, src.table, src.column) ||
        vrStore.hasPolymorphicValueColumn(connectionId, db, src.table, src.column);
      return linkable ? { ...col, isForeignKey: true } : col;
    });
  });

  async function handleResultFkClick(
    colName: string,
    value: CellValue,
    row: Record<string, CellValue>,
  ): Promise<void> {
    const target = await pickRelationTarget(columnTargets(colName, row));
    if (target) await openRelationTarget(target, value);
  }

  async function handleResultFkQuickView(
    colName: string,
    value: CellValue,
    row: Record<string, CellValue>,
  ): Promise<QuickViewData | null> {
    const target = await pickRelationTarget(columnTargets(colName, row));
    if (!target || !connectionId) return null;
    return fetchRelationQuickView(target, value, { connectionId, instanceDb });
  }

  function handleCellSelect(colIndex: number, row: CellValue[]): void {
    if (!result || !connectionId || !detectedTable || !detectedDatabase) return;
    const col = result.columns[colIndex];
    if (!col) return;
    cellSelectionStore.set({
      connectionId,
      database: detectedDatabase,
      table: detectedTable,
      columnName: col.name,
      cellValue: row[colIndex],
      row,
      columns: result.columns,
    });
  }

  function handleRowSelect(row: CellValue[], cols: ColumnMeta[]): void {
    if (!connectionId || !detectedTable || !detectedDatabase) return;
    cellSelectionStore.set({
      connectionId,
      database: detectedDatabase,
      table: detectedTable,
      row,
      columns: cols,
    });
  }

  let pendingCount = $derived(
    [...pendingChanges.values()].reduce((sum, colMap) => sum + colMap.size, 0) +
      pendingDeletedRows.size,
  );

  // Client-side filtered rows for local search
  let displayRows = $derived.by(() => {
    if (!result) return [];
    const term = localSearchTerm.trim().toLowerCase();
    if (!term) return result.rows;
    return result.rows.filter((row) =>
      row.some((cell) => cell !== null && String(cell).toLowerCase().includes(term)),
    );
  });

  let currentColumns = $derived<ColumnMeta[]>(result?.columns ?? []);

  // ── Pagination ────────────────────────────────────────────────────────────
  // DataTable shows rows a page at a time; these drive the page controls.

  let pageIndex = $state(0);
  let pageInfo = $state<PageInfo | null>(null);

  function goToPage(index: number): void {
    const last = (pageInfo?.pageCount ?? 1) - 1;
    pageIndex = Math.max(0, Math.min(index, last));
  }

  // ── Reset effects ─────────────────────────────────────────────────────────

  $effect(() => {
    results;
    untrack(() => {
      pendingChanges = new Map();
      originalRows = new Map();
      pendingDeletedRows = new Map();
      addRowTrigger = 0;
      saveError = null;
      hiddenColumns = new Set();
      colWidths = {};
      columnOrder = [];
      columnOrderOverride = undefined;
      showLocalSearch = false;
      localSearchTerm = '';
      staleAfterUndo = null;
      confirmRerun = false;
      tableKey++;
    });
  });

  $effect(() => {
    activeTab;
    untrack(() => {
      pendingChanges = new Map();
      originalRows = new Map();
      pendingDeletedRows = new Map();
      addRowTrigger = 0;
      saveError = null;
      tableKey++;
    });
  });

  // ── Editing callbacks ─────────────────────────────────────────────────────

  function handleChangePending(
    changes: Map<string, Map<string, CellValue>>,
    rows: Map<string, CellValue[]>,
  ): void {
    pendingChanges = new Map([...changes].map(([k, v]) => [k, new Map(v)]));
    originalRows = new Map([...rows].map(([k, v]) => [k, [...v]]));
  }

  function handleDeleteRowsPending(deletedRows: Map<string, CellValue[]>): void {
    pendingDeletedRows = new Map([...deletedRows].map(([k, v]) => [k, [...v]]));
  }

  function discardChanges(): void {
    pendingChanges = new Map();
    originalRows = new Map();
    pendingDeletedRows = new Map();
    addRowTrigger = 0;
    tableKey++;
  }

  function buildChangesSql(
    db: string,
    tbl: string,
    updates: RowChange[],
    inserts: Record<string, unknown>[],
    deletes: RowDelete[],
  ): string {
    const d = connections.getById(connectionId ?? '')?.dialectInfo;
    const q = (name: string) => (d ? dialectQi(name, d) : `\`${name}\``);
    const v = (val: unknown) => (d ? dialectFmtVal(val, d) : String(val ?? 'NULL'));
    const target = d?.usesSchema ? `${q(db)}.${q(tbl)}` : q(tbl);
    const lines: string[] = [];
    for (const { primaryKeys, changes } of updates) {
      const set = Object.entries(changes)
        .map(([c, val]) => `${q(c)} = ${v(val)}`)
        .join(', ');
      const where = Object.entries(primaryKeys)
        .map(([c, val]) => (val === null ? `${q(c)} IS NULL` : `${q(c)} = ${v(val)}`))
        .join(' AND ');
      lines.push(`UPDATE ${target} SET ${set} WHERE ${where};`);
    }
    for (const vals of inserts) {
      const cols = Object.keys(vals).map(q).join(', ');
      const values = Object.values(vals).map(v).join(', ');
      lines.push(`INSERT INTO ${target} (${cols}) VALUES (${values});`);
    }
    for (const { primaryKeys } of deletes) {
      const where = Object.entries(primaryKeys)
        .map(([c, val]) => (val === null ? `${q(c)} IS NULL` : `${q(c)} = ${v(val)}`))
        .join(' AND ');
      lines.push(`DELETE FROM ${target} WHERE ${where};`);
    }
    return lines.join('\n');
  }

  /** Every column's value in a result row, by column name. */
  function rowValues(row: CellValue[]): Record<string, unknown> {
    return Object.fromEntries(result!.columns.map((col, i) => [col.name, row[i] ?? null]));
  }

  // ── Undo last operation ───────────────────────────────────────────────────

  const lastOperation = useLastOperation();
  let undoButton = $state<ReturnType<typeof UndoLastOperationButton> | null>(null);

  /** The table saves here can be undone on: the results are plain rows of that one table. */
  let undoTable = $derived.by(() => {
    const stmt = statements[activeTab];
    if (!connectionId || !detectedTable || !detectedDatabase || !stmt || !hasData) return null;
    const names = result!.columns.map((c) => c.name);
    return isSingleTableResult(stmt, names, detectedDatabase, detectedTable) ? detectedTable : null;
  });

  /**
   * Starts capturing an undo for a save to `tbl`, or null when the save can't be
   * undone (the results aren't plain rows of one table, or its schema can't be read).
   */
  async function beginResultsUndo(
    rows: RevertRowChange[],
    db: string,
    tbl: string,
  ): Promise<UndoCapture | null> {
    if (!connectionId || !result || rows.length === 0 || undoTable !== tbl) return null;
    const names = result.columns.map((c) => c.name);
    try {
      const tableColumns = await listColumns(connectionId, db, tbl, instanceDb);
      const columns = resultUndoColumns(names, tableColumns);
      if (!columns) return null;
      const indexes = columns.some((c) => c.isPrimaryKey)
        ? []
        : await listIndexes(connectionId, db, tbl, instanceDb).catch(() => []);
      return await beginUndoCapture(
        {
          connectionId,
          database: db,
          table: tbl,
          instanceDb,
          dialect: connections.getById(connectionId)?.dialectInfo ?? defaultDialectInfo,
          columns,
          indexes,
          blockedReason: partialColumnsReason(rows, names, tableColumns, tbl),
        },
        rows,
      );
    } catch {
      return null;
    }
  }

  // Only a single read-only SELECT is re-run unprompted; anything else could change data again.
  let canRerunQuietly = $derived(
    statements.length === 1 && results.length === 1 && isReadOnlySelect(statements[0]),
  );

  /** Set when an undo changed this table's rows and the results couldn't be refreshed. */
  let staleAfterUndo = $state<string | null>(null);
  let confirmRerun = $state(false);

  let seenUndoSeq = untrack(() => lastOperation.lastUndone?.seq ?? 0);
  $effect(() => {
    const undone = lastOperation.lastUndone;
    if (!undone || undone.seq === seenUndoSeq) return;
    seenUndoSeq = undone.seq;
    untrack(() => {
      if (
        isRunning ||
        undone.connectionId !== connectionId ||
        undone.database !== detectedDatabase ||
        undone.table !== detectedTable
      ) {
        return;
      }
      // Re-running would drop edits that haven't been saved yet.
      if (onRerun && canRerunQuietly && pendingCount === 0) onRerun();
      else staleAfterUndo = undone.table;
    });
  });

  let panelEl = $state<HTMLDivElement | null>(null);

  // Only while focus is in this grid, so Cmd+Z etc. in the SQL editor are untouched.
  $effect(() => {
    function onShortcut(e: Event): void {
      const { action } = (e as CustomEvent<{ action: string }>).detail ?? {};
      if (action !== 'TABLE_UNDO_LAST_OPERATION') return;
      if (!panelEl?.contains(document.activeElement)) return;
      undoButton?.open();
    }
    window.addEventListener('shortcut-action', onShortcut);
    return () => window.removeEventListener('shortcut-action', onShortcut);
  });

  function rerun(): void {
    if (!onRerun) return;
    if (canRerunQuietly) onRerun();
    else confirmRerun = true;
  }

  async function saveChanges(): Promise<void> {
    if (!result || !detectedTable || !detectedDatabase || !connectionId) return;
    isSaving = true;
    saveError = null;
    try {
      const pkColumns = result.columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
      const hasPk = pkColumns.length > 0;
      const rowChanges: RowChange[] = [];
      const insertValues: Record<string, unknown>[] = [];
      // The saved rows as Undo needs them (keyed by every column; undoCapture re-keys them).
      const undoRows: RevertRowChange[] = [];
      const columnChanges = (colMap: Map<string, CellValue>, origRow: CellValue[]) =>
        [...colMap].map(([column, newValue]) => {
          const idx = result!.columns.findIndex((c) => c.name === column);
          return { column, previousValue: idx >= 0 ? (origRow[idx] ?? null) : null, newValue };
        });

      for (const [rowKey, colMap] of pendingChanges) {
        if (rowKey.startsWith('__new__')) {
          const vals: Record<string, unknown> = Object.fromEntries(colMap);
          for (const col of result.columns) {
            if (col.name in vals) continue;
            if (col.isAutoIncrement) continue;
            if (col.nullable && col.defaultValue == null) vals[col.name] = null;
          }
          if (Object.keys(vals).length > 0) {
            insertValues.push(vals);
            undoRows.push({
              operation: 'insert',
              pkValues: {},
              columnChanges: Object.entries(vals).map(([column, newValue]) => ({
                column,
                previousValue: undefined,
                newValue,
              })),
            });
          }
          continue;
        }
        if (pendingDeletedRows.has(rowKey)) continue;
        const origRow = originalRows.get(rowKey);
        if (!origRow) continue;
        const primaryKeys: Record<string, unknown> = {};
        if (hasPk) {
          pkColumns.forEach((pkCol) => {
            const idx = result!.columns.findIndex((c) => c.name === pkCol);
            primaryKeys[pkCol] = idx >= 0 ? (origRow[idx] ?? null) : null;
          });
        } else {
          result.columns.forEach((col, i) => {
            primaryKeys[col.name] = origRow[i] ?? null;
          });
        }
        const changes: Record<string, unknown> = {};
        for (const [col, val] of colMap) {
          changes[col] = val;
        }
        rowChanges.push({ primaryKeys, changes });
        undoRows.push({
          operation: 'update',
          pkValues: rowValues(origRow),
          columnChanges: columnChanges(colMap, origRow),
        });
      }

      const deleteChanges: RowDelete[] = [];
      for (const [rowKey, origRow] of pendingDeletedRows) {
        if (rowKey.startsWith('__new__')) continue;
        const primaryKeys: Record<string, unknown> = {};
        if (hasPk) {
          pkColumns.forEach((pkCol) => {
            const idx = result!.columns.findIndex((c) => c.name === pkCol);
            primaryKeys[pkCol] = idx >= 0 ? (origRow[idx] ?? null) : null;
          });
        } else {
          result.columns.forEach((col, i) => {
            primaryKeys[col.name] = origRow[i] ?? null;
          });
        }
        deleteChanges.push({ primaryKeys });
        undoRows.push({
          operation: 'delete',
          pkValues: rowValues(origRow),
          columnChanges: result.columns.map((col, i) => ({
            column: col.name,
            previousValue: origRow[i] ?? null,
            newValue: undefined,
          })),
        });
      }

      if (connections.getById(connectionId)?.safeMode) {
        const changesSql = buildChangesSql(
          detectedDatabase,
          detectedTable,
          rowChanges,
          insertValues,
          deleteChanges,
        );
        if (changesSql) {
          const confirmed = await new Promise<boolean>((resolve) => {
            pendingSafeModeConfirm = { resolve, sql: changesSql };
          });
          if (!confirmed) return;
        }
      }

      const undoCapture = await beginResultsUndo(undoRows, detectedDatabase, detectedTable);
      await saveTableChanges(
        connectionId,
        detectedDatabase,
        detectedTable,
        rowChanges,
        insertValues,
        deleteChanges,
        instanceDb,
      );
      const undoOp = await undoCapture?.finish(connections.getConnectedAt(connectionId)?.getTime());
      if (undoOp) lastOperation.record(undoOp);
      // A remembered operation on these rows would now undo over this save.
      else lastOperation.clearFor(connectionId, detectedDatabase, detectedTable);
      pendingChanges = new Map();
      pendingDeletedRows = new Map();
      addRowTrigger = 0;
      tableKey++;
      toast.addToast('Changes saved', 'success', 2000);
    } catch (err) {
      saveError = errorMessage(err);
    } finally {
      isSaving = false;
    }
  }

  function toggleColumn(name: string): void {
    const next = new Set(hiddenColumns);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    hiddenColumns = next;
  }

  function openColumnPicker(): void {
    if (columnPickerAnchorEl) {
      const rect = columnPickerAnchorEl.getBoundingClientRect();
      pickerTop = rect.bottom + 4;
      pickerLeft = rect.right - 320;
    }
    showColumnPicker = true;
  }

  function openLocalSearch(): void {
    showLocalSearch = true;
    tick().then(() => localSearchInputEl?.focus());
  }

  function closeLocalSearch(): void {
    showLocalSearch = false;
    localSearchTerm = '';
  }

  function handleLocalSearchKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') closeLocalSearch();
  }

  // ── Export state ──────────────────────────────────────────────────────────

  let showExportMenu = $state(false);
  let exportTableName = $state('');
  let showTableNameInput = $state(false);
  let pendingExportFormat = $state<ExportFormat | null>(null);
  let pendingExportToFile = $state(false);
  let exportError = $state<string | null>(null);
  let exportBtnEl = $state<HTMLButtonElement | null>(null);
  let exportMenuEl = $state<HTMLDivElement | null>(null);
  let menuTop = $state(0);
  let menuLeft = $state(0);

  function positionMenu() {
    if (!exportBtnEl || !exportMenuEl) return;
    const rect = exportBtnEl.getBoundingClientRect();
    menuTop = rect.top - exportMenuEl.offsetHeight - 4;
    menuLeft = rect.right - exportMenuEl.offsetWidth;
  }

  $effect(() => {
    if (!showExportMenu) return;
    requestAnimationFrame(positionMenu);
    function onMousedown(e: MouseEvent) {
      const t = e.target as Node;
      if (!exportBtnEl?.contains(t) && !exportMenuEl?.contains(t)) showExportMenu = false;
    }
    document.addEventListener('mousedown', onMousedown, true);
    return () => {
      document.removeEventListener('mousedown', onMousedown, true);
    };
  });

  const EXPORT_FORMATS: { label: string; format: ExportFormat; needsTableName: boolean }[] = [
    { label: 'CSV', format: 'csv', needsTableName: false },
    { label: 'JSON', format: 'json', needsTableName: false },
    { label: 'Tab-separated', format: 'tab_separated', needsTableName: false },
    { label: 'SQL INSERT', format: 'sql_insert', needsTableName: true },
    { label: 'SQL IN Clause', format: 'sql_in_clause', needsTableName: false },
  ];

  const FORMAT_EXTENSIONS: Record<ExportFormat, string> = {
    csv: 'csv',
    json: 'json',
    tab_separated: 'tsv',
    sql_insert: 'sql',
    sql_in_clause: 'sql',
  };

  function getColumns(): string[] {
    return result?.columns.map((c) => c.name) ?? [];
  }

  function getRows(): unknown[][] {
    return result?.rows ?? [];
  }

  function startExport(format: ExportFormat, toFile: boolean): void {
    showExportMenu = false;
    const def = EXPORT_FORMATS.find((f) => f.format === format);
    if (def?.needsTableName) {
      pendingExportFormat = format;
      pendingExportToFile = toFile;
      showTableNameInput = true;
      return;
    }
    doExport(format, toFile, undefined);
  }

  async function doExport(
    format: ExportFormat,
    toFile: boolean,
    tableName: string | undefined,
  ): Promise<void> {
    exportError = null;
    try {
      if (toFile) {
        const ext = FORMAT_EXTENSIONS[format];
        const filePath = await saveDialog({
          defaultPath: `export.${ext}`,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        });
        if (!filePath) return; // user cancelled
        await exportResultToFile(getRows(), getColumns(), format, filePath, tableName);
      } else {
        await exportResultToClipboard(getRows(), getColumns(), format, tableName);
      }
    } catch (err) {
      exportError = errorMessage(err);
    }
  }

  async function confirmTableNameExport(): Promise<void> {
    if (!pendingExportFormat) return;
    const format = pendingExportFormat;
    const toFile = pendingExportToFile;
    showTableNameInput = false;
    pendingExportFormat = null;
    await doExport(format, toFile, exportTableName || undefined);
    exportTableName = '';
  }

  function cancelTableNameExport(): void {
    showTableNameInput = false;
    pendingExportFormat = null;
    exportTableName = '';
  }

  function handleExportKeydown(e: KeyboardEvent): void {
    if (e.key === 'Enter') confirmTableNameExport();
    else if (e.key === 'Escape') cancelTableNameExport();
  }
</script>

<div class="results-panel" bind:this={panelEl}>
  {#if isRunning}
    <div class="placeholder">
      <Loader />
    </div>
  {:else if results.length === 0}
    <div class="placeholder">
      <span class="placeholder-text">Run a query to see results</span>
    </div>
  {:else}
    {#if results.length > 1}
      <div class="tab-bar" role="tablist">
        <div class="tab-counts">
          {#if successCount > 0}
            <span class="tab-count-ok">{successCount} ok</span>
          {/if}
          {#if errorCount > 0}
            <span class="tab-count-err">{errorCount} err</span>
          {/if}
        </div>
        <div class="tab-list">
          {#each results as r, i}
            <button
              class="tab-btn"
              class:tab-btn--active={activeTab === i}
              class:tab-btn--ok={r.error === null}
              class:tab-btn--error={r.error !== null}
              role="tab"
              aria-selected={activeTab === i}
              onclick={() => {
                activeTab = i;
              }}
            >
              {i + 1}
            </button>
          {/each}
        </div>
        {#if statements[activeTab]}
          <div class="tab-sql-wrap" title={statements[activeTab]}>
            <SqlHighlight sql={displaySql(statements[activeTab])} class="tab-sql" />
          </div>
        {/if}
      </div>
    {/if}

    {#if result !== null && result.error !== null}
      <div class="error-box" role="alert">
        <div class="error-header">
          <span class="error-label">Error</span>
          <button
            class="error-copy"
            onclick={() =>
              navigator.clipboard
                .writeText(result!.error!)
                .then(() => toast.addToast('Copied', 'success', 1500))}
            aria-label="Copy error message"
            title="Copy error"
          >
            <CopyIcon width={12} height={12} />
          </button>
        </div>
        <span class="error-message">{result.error}</span>
        {#if connectionId && isNotConnectedError(result.error)}
          <button class="error-reconnect" onclick={handleReconnect} disabled={reconnecting}>
            {reconnecting ? 'Connecting…' : 'Connect'}
          </button>
        {/if}
      </div>
      <div class="flex-fill"></div>
      <div class="status-bar">
        <span class="status-item">{durationLabel}</span>
        <div class="status-spacer"></div>
      </div>
    {:else if hasData}
      <div class="results-toolbar">
        {#if canEdit}
          <button
            class="toolbar-btn"
            onclick={() => {
              addRowTrigger++;
            }}
          >
            <PlusIcon width={10} height={10} strokeWidth={1.8} />
            Add Row
          </button>
        {/if}
        <button bind:this={columnPickerAnchorEl} class="toolbar-btn" onclick={openColumnPicker}>
          Columns
        </button>
        <button class="toolbar-btn" onclick={openLocalSearch}> Search </button>
        {#if settingsStore.settings.aiProvider !== 'none' && effectiveAiContextLevel(settingsStore.settings, connectionId) === 'structure_and_data'}
          <button
            class="toolbar-btn"
            onclick={() => {
              showAiSummarise = true;
            }}
          >
            AI Summarise
          </button>
        {/if}
        <div class="toolbar-spacer"></div>
        {#if pageInfo && pageInfo.pageCount !== null && pageInfo.pageCount > 1}
          <span class="row-range">
            {(pageInfo.pageOffset + 1).toLocaleString()}–{(
              pageInfo.pageOffset + pageInfo.pageRowsLength
            ).toLocaleString()}
            of {(pageInfo.processedRowsLength ?? 0).toLocaleString()}
          </span>
          <div class="page-nav-group">
            {#if pageInfo.pageCount > 2}
              <button
                class="page-nav-btn"
                onclick={() => goToPage(0)}
                disabled={pageIndex === 0}
                aria-label="First page"
              >
                <ChevronDoubleIcon direction="left" width={12} height={12} />
              </button>
            {/if}
            <button
              class="page-nav-btn"
              class:page-nav-btn--bordered={pageInfo.pageCount > 2}
              onclick={() => goToPage(pageIndex - 1)}
              disabled={pageIndex === 0}
              aria-label="Previous page"
            >
              <ChevronIcon direction="left" width={12} height={12} />
            </button>
            <button
              class="page-nav-btn page-nav-btn--bordered"
              onclick={() => goToPage(pageIndex + 1)}
              disabled={pageIndex >= pageInfo.pageCount - 1}
              aria-label="Next page"
            >
              <ChevronIcon direction="right" width={12} height={12} />
            </button>
            {#if pageInfo.pageCount > 2}
              <button
                class="page-nav-btn page-nav-btn--bordered"
                onclick={() => goToPage(pageInfo!.pageCount! - 1)}
                disabled={pageIndex >= pageInfo.pageCount - 1}
                aria-label="Last page"
              >
                <ChevronDoubleIcon direction="right" width={12} height={12} />
              </button>
            {/if}
          </div>
        {/if}
        {#if undoTable && connectionId && detectedDatabase}
          <UndoLastOperationButton
            bind:this={undoButton}
            {connectionId}
            database={detectedDatabase}
            table={undoTable}
            compact
          />
        {/if}
        {#if pendingCount > 0}
          <span class="pending-label">{pendingCount} pending</span>
          {#if canSave}
            <button class="toolbar-btn toolbar-btn--save" onclick={saveChanges} disabled={isSaving}>
              {isSaving ? 'Saving…' : 'Save'}
            </button>
          {/if}
          <button class="toolbar-btn toolbar-btn--discard" onclick={discardChanges}>
            Discard
          </button>
        {/if}
      </div>

      {#if staleAfterUndo}
        <div class="stale-bar" role="status">
          <span class="stale-text">
            An undo changed rows in {staleAfterUndo}, so these results may be out of date.
          </span>
          {#if onRerun}
            <button class="toolbar-btn" onclick={rerun}>Re-run query</button>
          {/if}
          <button
            class="local-search-close"
            onclick={() => (staleAfterUndo = null)}
            aria-label="Dismiss"
          >
            ✕
          </button>
        </div>
      {/if}

      {#if showLocalSearch}
        <div class="local-search-bar">
          <input
            bind:this={localSearchInputEl}
            class="local-search-input"
            type="text"
            placeholder="Search results…"
            bind:value={localSearchTerm}
            onkeydown={handleLocalSearchKeydown}
          />
          <button class="local-search-close" onclick={closeLocalSearch}>✕</button>
        </div>
      {/if}

      <div class="table-wrapper">
        {#key tableKey}
          <DataTable
            columns={navColumns}
            rows={displayRows}
            totalRows={displayRows.length}
            bind:pageIndex
            onPageInfo={(info) => {
              pageInfo = info;
            }}
            editable={canEdit}
            {hiddenColumns}
            {addRowTrigger}
            onAddRow={() => {
              addRowTrigger++;
            }}
            onChangePending={handleChangePending}
            onDeleteRowsPending={handleDeleteRowsPending}
            initialColWidths={Object.keys(colWidths).length > 0 ? colWidths : undefined}
            initialColumnOrder={columnOrder.length > 0 ? columnOrder : undefined}
            {columnOrderOverride}
            onColWidthsChange={(widths) => {
              colWidths = widths;
            }}
            onColumnOrderChange={(order) => {
              columnOrder = order;
            }}
            {connectionId}
            database={detectedDatabase ?? undefined}
            onCellSelect={detectedTable ? handleCellSelect : undefined}
            onRowSelect={detectedTable ? handleRowSelect : undefined}
            onForeignKeyClick={handleResultFkClick}
            onForeignKeyQuickView={handleResultFkQuickView}
            isForeignKeyNavigable={(col, _v, row) => columnTargets(col, row).length > 0}
            onSelectedRowsChange={(rows) => {
              chartSelectedRows = rows;
            }}
          />
        {/key}
      </div>

      {#if showColumnPicker && currentColumns.length > 0}
        <div use:portal class="picker-positioner" style="top: {pickerTop}px; left: {pickerLeft}px;">
          <ColumnPicker
            columns={currentColumns}
            {hiddenColumns}
            columnOrder={columnOrder.length > 0 ? columnOrder : currentColumns.map((c) => c.name)}
            onToggle={toggleColumn}
            onClose={() => {
              showColumnPicker = false;
            }}
            onReorder={(order) => {
              columnOrder = order;
              columnOrderOverride = [...order];
            }}
            onReset={() => {
              hiddenColumns = new Set();
              const dbOrder = currentColumns.map((c) => c.name);
              columnOrder = dbOrder;
              columnOrderOverride = [...dbOrder];
            }}
          />
        </div>
      {/if}

      {#if showTableNameInput}
        <div class="export-details-bar">
          <div class="table-name-input-row">
            <label class="table-name-label" for="rp-table-name">Table name:</label>
            <input
              id="rp-table-name"
              class="table-name-input"
              type="text"
              placeholder="table_name"
              bind:value={exportTableName}
              onkeydown={handleExportKeydown}
              aria-label="Table name for SQL INSERT export"
            />
            <button class="export-confirm-btn" onclick={confirmTableNameExport}>Export</button>
            <button class="export-cancel-btn" onclick={cancelTableNameExport}>Cancel</button>
          </div>
        </div>
      {/if}
      {#if exportError}
        <div class="export-details-bar">
          <div class="export-error-wrap">
            <span class="export-error">{exportError}</span>
            <button
              class="export-error-copy"
              onclick={() =>
                navigator.clipboard
                  .writeText(exportError!)
                  .then(() => toast.addToast('Copied', 'success', 1500))}
              aria-label="Copy error message"
              title="Copy"
            >
              <CopyIcon width={11} height={11} />
            </button>
          </div>
        </div>
      {/if}
      {#if saveError}
        <div class="save-error-bar">
          <span class="save-error">{saveError}</span>
        </div>
      {/if}
      <div class="status-bar">
        <span class="status-item">{rowLabel}</span>
        {#if durationLabel}
          <span class="status-separator">·</span>
          <span class="status-item">{durationLabel}</span>
        {/if}
        {#if affectedLabel}
          <span class="status-separator">·</span>
          <span class="status-item">{affectedLabel}</span>
        {/if}
        <div class="status-spacer"></div>
        <button
          class="export-btn live-toggle-btn"
          class:live-toggle-btn--active={isLive}
          disabled={!canLive}
          aria-pressed={isLive}
          title={canLive ? 'Poll this query for changes' : 'Run a query to enable Live mode'}
          onclick={toggleLive}
        >
          <span class="live-dot" class:live-dot--active={isLive} aria-hidden="true"></span>
          Live
        </button>
        <div class="export-dropdown">
          <button
            bind:this={exportBtnEl}
            class="export-btn"
            onclick={() => {
              showExportMenu = !showExportMenu;
              exportError = null;
            }}
            aria-expanded={showExportMenu}
            aria-label="Export results"
          >
            Export ▾
          </button>

          {#if showExportMenu}
            <div
              bind:this={exportMenuEl}
              class="export-menu"
              role="menu"
              style="top:{menuTop}px;left:{menuLeft}px"
              use:portal
            >
              {#each EXPORT_FORMATS as fmt}
                <div class="export-menu-section">
                  <span class="export-format-label">{fmt.label}</span>
                  <button
                    class="export-menu-item"
                    role="menuitem"
                    onclick={() => startExport(fmt.format, false)}
                  >
                    To Clipboard
                  </button>
                  <button
                    class="export-menu-item"
                    role="menuitem"
                    onclick={() => startExport(fmt.format, true)}
                  >
                    To File
                  </button>
                </div>
              {/each}
            </div>
          {/if}
        </div>
      </div>
    {:else if result !== null}
      <!-- Query ran successfully but returned no columns (e.g. DDL, SET, or empty result). -->
      <div class="empty-result">
        {#if setVariableNames.length > 0}
          <div class="set-variable-result">
            {#each setVariableNames as varName}
              <div class="set-variable-row">
                <code class="set-variable-name">{varName}</code>
                <span class="set-variable-eq">=</span>
                {#if varName in variableValues}
                  {#if variableValues[varName] === null}
                    <code class="set-variable-value set-variable-value--null">NULL</code>
                  {:else}
                    <code class="set-variable-value">{variableValues[varName]}</code>
                  {/if}
                {:else}
                  <span class="set-variable-value set-variable-value--unknown">set</span>
                {/if}
              </div>
            {/each}
          </div>
        {:else}
          <span class="empty-text">Query executed successfully</span>
        {/if}
      </div>
      <div class="status-bar">
        {#if durationLabel}
          <span class="status-item">{durationLabel}</span>
        {/if}
        {#if affectedLabel}
          <span class="status-separator">·</span>
          <span class="status-item">{affectedLabel}</span>
        {/if}
        <div class="status-spacer"></div>
      </div>
    {/if}
  {/if}
</div>

{#if showAiSummarise && result && statements[activeTab]}
  <AiModal
    mode="summarise"
    sql={statements[activeTab]}
    columns={result.columns.map((c) => c.name)}
    rows={result.rows}
    connectionId={connectionId ?? ''}
    database={database ?? ''}
    cacheKey={summariseCacheKey}
    onclose={() => {
      showAiSummarise = false;
    }}
  />
{/if}

{#if pendingSafeModeConfirm}
  <ConfirmDialog
    title="Confirm SQL Execution"
    message="Safe Mode is enabled for this connection. This will run the following SQL, which will modify the database:"
    confirmText="Execute"
    danger={true}
    code={pendingSafeModeConfirm.sql}
    onconfirm={() => {
      pendingSafeModeConfirm?.resolve(true);
      pendingSafeModeConfirm = null;
    }}
    oncancel={() => {
      pendingSafeModeConfirm?.resolve(false);
      pendingSafeModeConfirm = null;
    }}
  />
{/if}

{#if confirmRerun}
  <ConfirmDialog
    title="Re-run query"
    message="These results came from SQL that isn't a single read-only SELECT, so running it again may change data again. This will run:"
    confirmText="Re-run"
    danger={true}
    code={executedSql ?? statements.join(';\n')}
    onconfirm={() => {
      confirmRerun = false;
      onRerun?.();
    }}
    oncancel={() => (confirmRerun = false)}
  />
{/if}

<style>
  .results-panel {
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .placeholder {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .placeholder-text {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  /* ── Result tabs ────────────────────────────────────────────────────────── */

  .tab-bar {
    flex-shrink: 0;
    display: flex;
    align-items: stretch;
    border-bottom: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
    overflow: hidden;
  }

  .tab-counts {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: 0 var(--spacing-3);
    flex-shrink: 0;
    border-right: 1px solid var(--color-border);
  }

  .tab-count-ok {
    font-size: var(--font-size-xs);
    color: var(--color-success, #22c55e);
    font-variant-numeric: tabular-nums;
  }

  .tab-count-err {
    font-size: var(--font-size-xs);
    color: var(--color-danger);
    font-variant-numeric: tabular-nums;
  }

  .tab-list {
    display: flex;
    align-items: stretch;
    flex: 1 1 0;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .tab-list::-webkit-scrollbar {
    display: none;
  }

  .tab-sql-wrap {
    flex: 0 0 auto;
    max-width: 50%;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    border-left: 1px solid var(--color-border);
    display: flex;
    align-items: center;
  }

  .tab-sql-wrap::-webkit-scrollbar {
    display: none;
  }

  .tab-sql-wrap :global(.tab-sql) {
    padding: 0 var(--spacing-3);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    white-space: nowrap;
  }

  .tab-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: 0 var(--spacing-3);
    height: 30px;
    border: none;
    border-right: 1px solid var(--color-border);
    background: transparent;
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    cursor: pointer;
    white-space: nowrap;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .tab-btn:hover {
    filter: brightness(1.06);
    color: var(--color-text-primary);
  }

  .tab-btn--ok {
    background: color-mix(in srgb, var(--color-success, #22c55e) 10%, transparent);
  }

  .tab-btn--error {
    background: color-mix(in srgb, var(--color-danger) 12%, transparent);
  }

  .tab-btn--active {
    color: var(--color-text-primary);
    box-shadow: inset 0 -2px 0 var(--color-accent);
  }

  .tab-btn--active.tab-btn--ok {
    background: color-mix(in srgb, var(--color-success, #22c55e) 14%, var(--color-bg-primary));
  }

  .tab-btn--active.tab-btn--error {
    background: color-mix(in srgb, var(--color-danger) 16%, var(--color-bg-primary));
  }

  .error-box {
    margin: var(--spacing-4);
    padding: var(--spacing-3) var(--spacing-4);
    background: var(--color-danger-subtle);
    border: 1px solid var(--color-danger);
    border-radius: var(--radius-md);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
  }

  .error-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .error-label {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--color-danger);
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }

  .error-copy {
    display: flex;
    align-items: center;
    padding: 2px var(--spacing-1);
    background: transparent;
    border: none;
    color: var(--color-danger);
    cursor: pointer;
    border-radius: var(--radius-sm);
    opacity: 0.6;
    transition:
      opacity var(--transition-fast),
      background var(--transition-fast);
  }

  .error-copy:hover {
    opacity: 1;
    background: color-mix(in srgb, var(--color-danger) 15%, transparent);
  }

  .error-message {
    font-size: var(--font-size-sm);
    color: var(--color-danger);
    font-family: var(--font-family-mono);
    white-space: pre-wrap;
    word-break: break-word;
    -webkit-user-select: text;
    user-select: text;
  }

  .error-reconnect {
    align-self: flex-start;
    margin-top: var(--spacing-2);
    padding: 3px var(--spacing-3);
    background: var(--color-accent-subtle);
    border: 1px solid var(--color-accent);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    font-family: var(--font-family-ui);
    color: var(--color-accent);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .error-reconnect:hover {
    background: var(--color-accent);
    color: var(--color-text-on-accent);
  }

  .error-reconnect:disabled {
    opacity: 0.6;
    cursor: default;
  }

  .table-wrapper {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .empty-result {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .empty-text {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
  }

  .set-variable-result {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
    align-items: center;
  }

  .set-variable-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-sm);
  }

  .set-variable-name {
    font-family: var(--font-family-mono);
    color: var(--color-editor-keyword, var(--color-accent));
  }

  .set-variable-eq {
    color: var(--color-text-muted);
  }

  .set-variable-value {
    font-family: var(--font-family-mono);
    color: var(--color-editor-string, var(--color-text-primary));
    background: var(--color-bg-tertiary);
    padding: 1px var(--spacing-2);
    border-radius: var(--radius-sm);
    border: 1px solid var(--color-border);
  }

  .set-variable-value--null {
    color: var(--color-text-muted);
    font-style: italic;
  }

  .set-variable-value--unknown {
    font-family: var(--font-family-ui);
    color: var(--color-text-muted);
    background: transparent;
    border-color: transparent;
    font-size: var(--font-size-xs);
  }

  .status-bar {
    flex: 0 0 var(--statusbar-height);
    min-height: var(--statusbar-height);
    max-height: var(--statusbar-height);
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: 0 var(--spacing-3);
    background: var(--color-bg-secondary);
    border-top: 1px solid var(--color-border);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .status-separator {
    color: var(--color-border-strong);
  }

  .status-item {
    font-variant-numeric: tabular-nums;
  }

  /* ── Results toolbar ─────────────────────────────────────────────────────── */

  .results-toolbar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: 0 var(--spacing-2);
    height: 30px;
    background: var(--color-bg-secondary);
    border-bottom: 1px solid var(--color-border);
  }

  .toolbar-btn {
    display: inline-flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-bg-tertiary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    cursor: pointer;
    white-space: nowrap;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .toolbar-btn:hover:not(:disabled) {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .toolbar-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .toolbar-btn--save {
    background: var(--color-accent-subtle);
    border-color: var(--color-accent);
    color: var(--color-accent);
  }

  .toolbar-btn--save:hover:not(:disabled) {
    background: var(--color-accent);
    color: var(--color-text-on-accent);
  }

  .toolbar-btn--discard {
    border-color: var(--color-danger);
    color: var(--color-danger);
  }

  .toolbar-btn--discard:hover:not(:disabled) {
    background: var(--color-danger-subtle);
  }

  .toolbar-spacer {
    flex: 1;
  }

  .row-range {
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    font-family: var(--font-family-mono);
    white-space: nowrap;
  }

  .page-nav-group {
    display: flex;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    overflow: hidden;
    flex-shrink: 0;
  }

  .page-nav-btn {
    display: grid;
    place-items: center;
    width: 22px;
    height: 20px;
    padding: 0;
    border: none;
    background: var(--color-bg-tertiary);
    color: var(--color-text-muted);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .page-nav-btn--bordered {
    border-left: 1px solid var(--color-border);
  }

  .page-nav-btn:hover:not(:disabled) {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .page-nav-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .pending-label {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    font-variant-numeric: tabular-nums;
  }

  /* ── Local search ────────────────────────────────────────────────────────── */

  .local-search-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-bg-secondary);
    border-bottom: 1px solid var(--color-border);
  }

  .local-search-input {
    flex: 1;
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    color: var(--color-text-primary);
    outline: none;
    transition: border-color var(--transition-fast);
  }

  .local-search-input:focus {
    border-color: var(--color-accent);
  }

  .local-search-close {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    background: transparent;
    border: none;
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .local-search-close:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  /* ── Column picker positioner ────────────────────────────────────────────── */

  .picker-positioner {
    position: fixed;
    z-index: 300;
  }

  /* ── Save error ──────────────────────────────────────────────────────────── */

  .stale-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-1) var(--spacing-2) var(--spacing-1) var(--spacing-3);
    background: var(--color-warning-subtle);
    border-bottom: 1px solid var(--color-warning);
  }

  .stale-text {
    flex: 1;
    font-size: var(--font-size-xs);
    color: var(--color-text-primary);
  }

  .save-error-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding: var(--spacing-1) var(--spacing-3);
    background: var(--color-danger-subtle);
    border-top: 1px solid var(--color-danger);
  }

  .save-error {
    font-size: var(--font-size-xs);
    color: var(--color-danger);
    font-family: var(--font-family-mono);
    white-space: pre-wrap;
    word-break: break-word;
  }

  /* ── Export ─────────────────────────────────────────────────────────────── */

  .export-details-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-1) var(--spacing-3);
    background: var(--color-bg-secondary);
    border-top: 1px solid var(--color-border);
  }

  .flex-fill {
    flex: 1;
  }

  .status-spacer {
    flex: 1;
  }

  .export-dropdown {
    position: relative;
  }

  .export-btn {
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-bg-tertiary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
    white-space: nowrap;
  }

  .export-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .live-toggle-btn {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
  }

  .live-toggle-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .live-toggle-btn--active {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .live-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--color-text-muted);
    flex-shrink: 0;
  }

  .live-dot--active {
    background: var(--color-success, #2ecc71);
    box-shadow: 0 0 0 3px color-mix(in srgb, var(--color-success, #2ecc71) 25%, transparent);
  }

  .export-menu {
    position: fixed;
    background: var(--color-bg-overlay);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-overlay);
    z-index: 300;
    min-width: 200px;
    padding: var(--spacing-1) 0;
  }

  .export-menu-section {
    display: grid;
    grid-template-columns: 1fr auto auto;
    align-items: center;
    gap: 0;
    padding: var(--spacing-1) var(--spacing-2);
    border-bottom: 1px solid var(--color-border);
  }

  .export-menu-section:last-child {
    border-bottom: none;
  }

  .export-format-label {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-primary);
    padding-right: var(--spacing-2);
  }

  .export-menu-item {
    padding: var(--spacing-1) var(--spacing-2);
    background: transparent;
    border: none;
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    cursor: pointer;
    border-radius: var(--radius-sm);
    white-space: nowrap;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .export-menu-item:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .table-name-input-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .table-name-label {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    white-space: nowrap;
  }

  .table-name-input {
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    color: var(--color-text-primary);
    outline: none;
    width: 160px;
    transition: border-color var(--transition-fast);
  }

  .table-name-input:focus {
    border-color: var(--color-accent);
  }

  .export-confirm-btn {
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-accent-subtle);
    border: 1px solid var(--color-accent);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    color: var(--color-accent);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .export-confirm-btn:hover {
    background: var(--color-accent);
    color: var(--color-text-on-accent);
  }

  .export-cancel-btn {
    padding: var(--spacing-1) var(--spacing-2);
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    cursor: pointer;
    transition: background var(--transition-fast);
  }

  .export-cancel-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .export-error-wrap {
    display: flex;
    align-items: baseline;
    gap: var(--spacing-1);
    flex: 1;
    min-width: 0;
  }

  .export-error {
    font-size: var(--font-size-xs);
    color: var(--color-danger);
    font-family: var(--font-family-mono);
    white-space: pre-wrap;
    word-break: break-word;
    flex: 1;
  }

  .export-error-copy {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    padding: 2px var(--spacing-1);
    background: transparent;
    border: none;
    color: var(--color-danger);
    cursor: pointer;
    border-radius: var(--radius-sm);
    opacity: 0.7;
    transition:
      opacity var(--transition-fast),
      background var(--transition-fast);
  }

  .export-error-copy:hover {
    opacity: 1;
    background: color-mix(in srgb, var(--color-danger) 15%, transparent);
  }
</style>
