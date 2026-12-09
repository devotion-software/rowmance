<script module>
  // Shared across all TableBrowser instances — persists across remounts.
  import { tableBrowserFilterCache } from '$lib/stores/tableBrowserFilterCache';
  import { tableSchemaCache, tableDataCache } from '$lib/stores/tableDataCache';

  type CellValue = string | number | boolean | null;
  const tableScrollPositions = new Map<string, number>();
  const tablePendingState = new Map<
    string,
    {
      changes: Map<string, Map<string, CellValue>>;
      originalRows: Map<string, CellValue[]>;
      deletedRows: Map<string, CellValue[]>;
    }
  >();

  export function clearTablePendingState(key: string): void {
    tablePendingState.delete(key);
    tableScrollPositions.delete(key);
  }

  export function invalidateTableSchema(
    connectionId: string,
    database: string,
    table: string,
  ): void {
    tableSchemaCache.delete(`${connectionId}:${database}:${table}`);
  }
</script>

<script lang="ts">
  import { suppressTextSelection } from '$lib/utils/suppressTextSelection';
  import { untrack, tick } from 'svelte';
  import { executeQuery, executeSelection, saveTableChanges } from '$lib/tauri/query';
  import Loader from '$lib/components/ui/Loader.svelte';
  import Checkbox from '$lib/components/ui/Checkbox.svelte';
  import type { RowChange, RowDelete } from '$lib/tauri/query';
  import { listen } from '@tauri-apps/api/event';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useRecording } from '$lib/stores/recording.svelte';
  import {
    useRevert,
    type RevertRowChange,
    type RevertColumnChange,
  } from '$lib/stores/revert.svelte';
  import { useCellSelection } from '$lib/stores/cellSelection.svelte';
  import { usePanels, dirtyKeyForContent } from '$lib/stores/panels.svelte';
  import { useVirtualRelations } from '$lib/stores/virtualRelations.svelte';
  import VirtualRelationModal from '$lib/components/relations/VirtualRelationModal.svelte';
  import PolymorphicVirtualRelationModal from '$lib/components/relations/PolymorphicVirtualRelationModal.svelte';
  import type {
    QueryResult,
    ColumnMeta,
    ColumnInfo,
    IndexInfo,
    ForeignKeyInfo,
    PolymorphicVirtualRelation,
  } from '$lib/types';
  import { errorMessage } from '$lib/utils/errors';
  import { fetchTableSnapshot } from '$lib/utils/tableSnapshot';
  import { useLiveView } from '$lib/stores/liveView.svelte';
  import DataTable, {
    type PageInfo,
    type QuickViewData,
  } from '$lib/components/table/DataTable.svelte';
  import ColumnPicker from '$lib/components/table/ColumnPicker.svelte';
  import FilterEditor, {
    type FilterEditorState,
    type FilterRule,
    type FilterGroup,
    type FilterOperator,
    emptyFilterState,
    filterStateIsActive,
    activeRuleCount,
    buildWhereClause,
    parseSqlConditions,
  } from '$lib/components/table/FilterEditor.svelte';
  import CsvImportModal from '$lib/components/table/CsvImportModal.svelte';
  import SqlImportModal from '$lib/components/table/SqlImportModal.svelte';
  import PkFilterModal from '$lib/components/table/PkFilterModal.svelte';
  import GoToRowModal from '$lib/components/table/GoToRowModal.svelte';
  import GoToColumnModal from '$lib/components/table/GoToColumnModal.svelte';
  import SqlPreviewModal from '$lib/components/table/SqlPreviewModal.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
  import {
    qi as dialectQi,
    formatSqlValue as dialectFmtVal,
    castToText as dialectCastToText,
    defaultDialectInfo,
  } from '$lib/utils/dialect';
  import { parseFkViolationError, type FkNavigationInfo } from '$lib/utils/fk-error';
  import {
    exportResultToFile,
    exportResultToClipboard,
    type ExportFormat,
  } from '$lib/tauri/export';
  import { save as saveDialog } from '@tauri-apps/plugin-dialog';
  import { useStatusBar } from '$lib/stores/statusBar.svelte';
  import RefreshIcon from '$lib/components/icons/RefreshIcon.svelte';
  import FilterIcon from '$lib/components/icons/FilterIcon.svelte';
  import ChevronDoubleIcon from '$lib/components/icons/ChevronDoubleIcon.svelte';
  import ChevronIcon from '$lib/components/icons/ChevronIcon.svelte';
  import HashIcon from '$lib/components/icons/HashIcon.svelte';
  import TableColumnsIcon from '$lib/components/icons/TableColumnsIcon.svelte';
  import EyeOffIcon from '$lib/components/icons/EyeOffIcon.svelte';
  import PlusIcon from '$lib/components/icons/PlusIcon.svelte';
  import SpinnerIcon from '$lib/components/icons/SpinnerIcon.svelte';
  import DotsIcon from '$lib/components/icons/DotsIcon.svelte';
  import SearchIcon from '$lib/components/icons/SearchIcon.svelte';
  import PencilIcon from '$lib/components/icons/PencilIcon.svelte';
  import CloseIcon from '$lib/components/icons/CloseIcon.svelte';
  import CopyIcon from '$lib/components/icons/CopyIcon.svelte';
  import ExternalLinkIcon from '$lib/components/icons/ExternalLinkIcon.svelte';
  import WarningIcon from '$lib/components/icons/WarningIcon.svelte';
  import { useToast } from '$lib/stores/toast.svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { loadColPrefs, saveColPrefs } from '$lib/utils/table-prefs';
  import { useTabDrag } from '$lib/stores/tabDragState.svelte';
  import { isMac } from '$lib/stores/shortcuts.svelte';
  import { portal } from '$lib/actions/portal';

  interface Props {
    connectionId: string;
    database: string;
    table: string;
    instanceDb?: string;
    initialFilter?: string;
    isFocused?: boolean;
    itemId?: string;
    splitId?: string;
  }

  let {
    connectionId,
    database,
    table,
    instanceDb,
    initialFilter,
    isFocused = false,
    itemId = '',
    splitId = '',
  }: Props = $props();

  const connections = useConnections();
  const cellSelectionStore = useCellSelection();
  const panelStore = usePanels();
  const vrStore = useVirtualRelations();
  const recording = useRecording();
  const revertStore = useRevert();
  const tabDrag = useTabDrag();

  // ── Table-name drag-to-split ──────────────────────────────────────────────
  let tableNameDragActive = $state(false);
  let tableNameDragStartX = 0;
  let tableNameDragStartY = 0;
  let tableNameDragDidDrag = false;

  $effect(() => {
    if (!tableNameDragActive) return;

    function onMove(e: PointerEvent) {
      if (
        !tabDrag.isDragging &&
        (Math.abs(e.clientX - tableNameDragStartX) > 4 ||
          Math.abs(e.clientY - tableNameDragStartY) > 4)
      ) {
        if (itemId && splitId) {
          tabDrag.start(itemId, splitId);
        } else {
          tabDrag.startContent({ kind: 'table_browser', connectionId, database, table });
        }
        tableNameDragDidDrag = true;
      }
    }

    function onUp() {
      tableNameDragActive = false;
      if (tabDrag.isDragging) tabDrag.end();
    }

    window.addEventListener('pointermove', onMove);
    suppressTextSelection();
    window.addEventListener('pointerup', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
  });

  function onTableNamePointerDown(e: PointerEvent) {
    if (e.button !== 0) return;
    tableNameDragStartX = e.clientX;
    tableNameDragStartY = e.clientY;
    tableNameDragDidDrag = false;
    tableNameDragActive = true;
    (e.target as HTMLElement).releasePointerCapture(e.pointerId);
  }
  let connectColumnName = $state<string | null>(null);
  let connectPolymorphicColumnName = $state<string | null>(null);
  let editPolymorphicRelation = $state<PolymorphicVirtualRelation | null>(null);
  const statusBar = useStatusBar();
  const toast = useToast();
  const settings = useSettings();
  const liveView = useLiveView();

  const PAGE_SIZE = $derived(settings.settings.pageSize);
  const liveKey = $derived(`${connectionId}:${database}:${table}`);
  // Filter/search/page state is per-tab, not shared across tabs viewing the same table.
  const filterCacheKey = $derived(
    itemId ? `item:${itemId}` : `${connectionId}:${database}:${table}`,
  );

  function toggleLive(): void {
    liveView.toggleTableLive(liveKey, {
      connectionId,
      database,
      table,
      instanceDb,
      getDialect: () => dialect,
      getFilterState: () => filterEditorState,
      getSearchTerm: () => localSearchTerm,
      getOrderBy: () => (sortColumn ? { column: sortColumn, direction: sortDirection } : null),
      getPage: () => page,
      getPageSize: () => PAGE_SIZE,
    });
  }

  let page = $state(1);
  let filterEditorState = $state<FilterEditorState>(
    untrack(() => {
      const saved = tableBrowserFilterCache.get(filterCacheKey);
      if (saved) return saved.filterEditorState;
      return initialFilter?.trim()
        ? { mode: 'sql', groupJunction: 'AND', groups: [], sql: initialFilter }
        : emptyFilterState();
    }),
  );
  let showFilterEditor = $state(false);
  let filterEditorInitialMode = $state<'builder' | 'sql' | undefined>(undefined);
  let filterButtonEl = $state<HTMLButtonElement | null>(null);
  let filterEditorTop = $state(0);
  let filterEditorLeft = $state(0);
  const _initialCached = untrack(() => tableDataCache.get(`${connectionId}:${database}:${table}`));
  let result = $state<QueryResult | null>(_initialCached?.result ?? null);
  let unfilteredTotal = $state<number | null>(_initialCached?.unfilteredTotal ?? null);
  let foreignKeys = $state<ForeignKeyInfo[]>(_initialCached?.foreignKeys ?? []);
  let isLoading = $state(false);
  let isRefreshing = $state(false);
  let error = $state<string | null>(null);

  // Live mode polls in a module-level store that outlives this component's
  // mount/unmount cycle. Subscribe so a poll landing while this tab is the
  // one on screen shows up immediately instead of waiting for a remount.
  $effect(() => {
    return liveView.subscribeTable(liveKey, (snapshot) => {
      result = snapshot.result;
      unfilteredTotal = snapshot.unfilteredTotal;
      foreignKeys = snapshot.foreignKeys;
    });
  });

  $effect(() => {
    let unlisten: (() => void) | null = null;
    listen<{ queryId: string; totalRows: number }>('query-count-updated', (event) => {
      const { queryId, totalRows } = event.payload;
      if (result?.queryId === queryId) {
        result = { ...result, totalRows };
        const cacheKey = `${connectionId}:${database}:${table}`;
        const cached = tableDataCache.get(cacheKey);
        if (cached && cached.result.queryId === queryId) {
          tableDataCache.set(cacheKey, { ...cached, result: { ...cached.result, totalRows } });
        }
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => unlisten?.();
  });

  // ── Pending changes ───────────────────────────────────────────────────────

  // Per tab, so two copies of the same table don't share unsaved edits or new rows.
  const _pendingKey = untrack(
    () =>
      dirtyKeyForContent({ kind: 'table_browser', connectionId, database, table }, itemId) ??
      `${connectionId}:${database}:${table}`,
  );
  const _restoredPending = untrack(() => tablePendingState.get(_pendingKey) ?? null);

  let pendingChanges = $state<Map<string, Map<string, CellValue>>>(
    _restoredPending ? new Map(_restoredPending.changes) : new Map(),
  );
  let originalRows = $state<Map<string, CellValue[]>>(
    _restoredPending ? new Map(_restoredPending.originalRows) : new Map(),
  );
  // rowKey → original row snapshot, used to build DELETE WHERE clauses on save
  let pendingDeletedRows = $state<Map<string, CellValue[]>>(
    _restoredPending ? new Map(_restoredPending.deletedRows) : new Map(),
  );
  let isSaving = $state(false);
  let saveError = $state<string | null>(null);
  let fkNavigationInfo = $state<FkNavigationInfo | null>(null);
  let showSqlPreview = $state(false);
  let showDeleteConfirm = $state(false);
  let pendingSafeModeConfirm = $state<{ resolve: (_result: boolean) => void; sql: string } | null>(
    null,
  );

  function buildPreviewStatements(): string[] {
    if (!result) return [];
    const connection = connections.getById(connectionId);
    const d = connection?.dialectInfo;
    const q = (name: string) => (d ? dialectQi(name, d) : `\`${name}\``);
    const v = (val: unknown) => (d ? dialectFmtVal(val, d) : String(val ?? 'NULL'));

    const tblRef = d?.usesSchema ? `${q(database)}.${q(table)}` : q(table);
    const pkColumns = result.columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
    const hasPk = pkColumns.length > 0;

    const stmts: string[] = [];

    for (const [rowKey, colMap] of pendingChanges) {
      if (rowKey.startsWith('__new__')) {
        const vals: Record<string, unknown> = Object.fromEntries(colMap);
        for (const col of result.columns) {
          if (col.name in vals) continue;
          if (col.isAutoIncrement) continue;
          if (col.nullable && col.defaultValue == null) vals[col.name] = null;
        }
        if (Object.keys(vals).length === 0) continue;
        const cols = Object.keys(vals).map(q).join(', ');
        const values = Object.values(vals).map(v).join(', ');
        stmts.push(`INSERT INTO ${tblRef} (${cols}) VALUES (${values});`);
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

      const setClauses = [...colMap.entries()]
        .map(([col, val]) => `${q(col)} = ${v(val)}`)
        .join(', ');
      const whereClauses = Object.entries(primaryKeys)
        .map(([col, val]) => (val === null ? `${q(col)} IS NULL` : `${q(col)} = ${v(val)}`))
        .join(' AND ');
      stmts.push(`UPDATE ${tblRef} SET ${setClauses} WHERE ${whereClauses};`);
    }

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
      const whereClauses = Object.entries(primaryKeys)
        .map(([col, val]) => (val === null ? `${q(col)} IS NULL` : `${q(col)} = ${v(val)}`))
        .join(' AND ');
      stmts.push(`DELETE FROM ${tblRef} WHERE ${whereClauses};`);
    }

    return stmts;
  }

  // ── No-PK warning banner ──────────────────────────────────────────────────

  const NO_PK_WARN_KEY = 'rowmance_no_pk_warn_dismissed';
  let noPkWarnDismissed = $state(localStorage.getItem(NO_PK_WARN_KEY) === 'true');
  let connectionReadOnly = $derived(connections.getById(connectionId)?.readOnly ?? false);

  // False when the last load couldn't read the column metadata: the PK flags are
  // then unknown, so don't claim the table has no primary key.
  let schemaLoaded = $state(true);

  const tableHasNoPk = $derived(
    schemaLoaded &&
      result !== null &&
      result.columns.length > 0 &&
      result.columns.every((c) => !c.isPrimaryKey),
  );

  const showNoPkWarning = $derived(tableHasNoPk && !connectionReadOnly && !noPkWarnDismissed);

  function dismissNoPkWarning(): void {
    noPkWarnDismissed = true;
  }

  function dismissNoPkWarningForever(): void {
    localStorage.setItem(NO_PK_WARN_KEY, 'true');
    noPkWarnDismissed = true;
  }

  // Key to force DataTable to fully reset (clears pending changes displayed)
  let tableKey = $state(0);

  const pendingRowCount = $derived(pendingChanges.size + pendingDeletedRows.size);
  const pendingNewRowCount = $derived(
    [...pendingChanges.keys()].filter((k) => k.startsWith('__new__')).length,
  );
  const pendingCellCount = $derived(
    [...pendingChanges.values()].reduce((sum, colMap) => sum + colMap.size, 0) +
      pendingDeletedRows.size,
  );
  const onlyNewRowsPending = $derived(
    pendingNewRowCount > 0 &&
      pendingNewRowCount === pendingChanges.size &&
      pendingDeletedRows.size === 0,
  );

  function handleChangePending(
    changes: Map<string, Map<string, CellValue>>,
    rows: Map<string, CellValue[]>,
  ): void {
    // Deep-copy to plain Maps so TableBrowser owns its data independently of DataTable's reactive proxies.
    pendingChanges = new Map([...changes].map(([k, v]) => [k, new Map(v)]));
    originalRows = new Map([...rows].map(([k, v]) => [k, [...v]]));
  }

  function handleDeleteRowsPending(deletedRows: Map<string, CellValue[]>): void {
    pendingDeletedRows = new Map([...deletedRows].map(([k, v]) => [k, [...v]]));
  }

  function discardChanges(): void {
    tablePendingState.delete(_pendingKey);
    pendingChanges = new Map();
    originalRows = new Map();
    pendingDeletedRows = new Map();
    addRowTrigger = 0;
    tableKey++;
  }

  function buildRevertSql(db: string, tbl: string, rows: RevertRowChange[]): string {
    const d = connections.getById(connectionId)?.dialectInfo;
    const q = (name: string) => (d ? dialectQi(name, d) : `\`${name}\``);
    const v = (val: unknown) => (d ? dialectFmtVal(val, d) : String(val ?? 'NULL'));
    const target = d?.usesSchema ? `${q(db)}.${q(tbl)}` : q(tbl);
    const lines: string[] = [];
    for (const row of rows) {
      if (row.operation === 'update') {
        const set = row.columnChanges
          .map((c) => `${q(c.column)} = ${v(c.previousValue)}`)
          .join(', ');
        const where = Object.entries(row.pkValues)
          .map(([c, val]) => (val === null ? `${q(c)} IS NULL` : `${q(c)} = ${v(val)}`))
          .join(' AND ');
        if (set && where) lines.push(`UPDATE ${target} SET ${set} WHERE ${where};`);
      } else if (row.operation === 'insert') {
        const pkEntries = Object.entries(row.pkValues);
        let where: string;
        if (pkEntries.length > 0) {
          where = pkEntries
            .map(([c, val]) => (val === null ? `${q(c)} IS NULL` : `${q(c)} = ${v(val)}`))
            .join(' AND ');
        } else {
          where = row.columnChanges
            .filter((c) => c.newValue !== undefined && c.newValue !== null)
            .map((c) => `${q(c.column)} = ${v(c.newValue)}`)
            .join(' AND ');
        }
        if (where) lines.push(`DELETE FROM ${target} WHERE ${where};`);
      } else if (row.operation === 'delete') {
        const cols = row.columnChanges.map((c) => q(c.column)).join(', ');
        const values = row.columnChanges.map((c) => v(c.previousValue)).join(', ');
        lines.push(`INSERT INTO ${target} (${cols}) VALUES (${values});`);
      }
    }
    return lines.join('\n');
  }

  function buildChangesSql(
    db: string,
    tbl: string,
    updates: RowChange[],
    inserts: Record<string, unknown>[],
    deletes: RowDelete[],
  ): string {
    const d = connections.getById(connectionId)?.dialectInfo;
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

  async function saveChanges(): Promise<void> {
    if (!result) return;
    if (pendingDeletedRows.size > 0 && settings.settings.confirmBeforeDelete) {
      showDeleteConfirm = true;
      return;
    }
    isSaving = true;
    saveError = null;

    try {
      const pkColumns = result.columns.filter((c) => c.isPrimaryKey).map((c) => c.name);
      const hasPk = pkColumns.length > 0;

      const rowChanges: RowChange[] = [];
      const insertValues: Record<string, unknown>[] = [];
      const revertRows: RevertRowChange[] = [];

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
            // Capture revert data for insert: use PK values if present in the inserted data
            const pkVals: Record<string, unknown> = {};
            pkColumns.forEach((pkCol) => {
              if (pkCol in vals) pkVals[pkCol] = vals[pkCol];
            });
            const colChanges: RevertColumnChange[] = Object.entries(vals).map(([col, newVal]) => ({
              column: col,
              previousValue: undefined,
              newValue: newVal,
            }));
            revertRows.push({ operation: 'insert', pkValues: pkVals, columnChanges: colChanges });
          }
          continue;
        }

        // Skip updates for rows that are also pending deletion (delete wins)
        if (pendingDeletedRows.has(rowKey)) continue;

        const primaryKeys: Record<string, unknown> = {};

        if (hasPk) {
          const origRow = originalRows.get(rowKey);
          if (!origRow) continue;
          pkColumns.forEach((pkCol) => {
            const idx = result!.columns.findIndex((c) => c.name === pkCol);
            primaryKeys[pkCol] = idx >= 0 ? (origRow[idx] ?? null) : null;
          });
          // Capture revert data for update
          const colChanges: RevertColumnChange[] = [];
          for (const [col, newVal] of colMap) {
            const idx = result!.columns.findIndex((c) => c.name === col);
            colChanges.push({
              column: col,
              previousValue: idx >= 0 ? (origRow[idx] ?? null) : null,
              newValue: newVal,
            });
          }
          revertRows.push({
            operation: 'update',
            pkValues: { ...primaryKeys },
            columnChanges: colChanges,
          });
        } else {
          // No PK: identify the row by all its original column values.
          // The backend will use IS NULL for null values and = ? for non-null,
          // with LIMIT 1 (MySQL) as a safety guard against duplicate rows.
          const origRow = originalRows.get(rowKey);
          if (!origRow) continue;
          result.columns.forEach((col, i) => {
            primaryKeys[col.name] = origRow[i] ?? null;
          });
          const colChanges: RevertColumnChange[] = [];
          for (const [col, newVal] of colMap) {
            const idx = result!.columns.findIndex((c) => c.name === col);
            colChanges.push({
              column: col,
              previousValue: idx >= 0 ? (origRow[idx] ?? null) : null,
              newValue: newVal,
            });
          }
          revertRows.push({
            operation: 'update',
            pkValues: { ...primaryKeys },
            columnChanges: colChanges,
          });
        }

        const changes: Record<string, unknown> = {};
        for (const [col, val] of colMap) {
          changes[col] = val;
        }

        rowChanges.push({ primaryKeys, changes });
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
        // Capture revert data for delete
        const colChanges: RevertColumnChange[] = result!.columns.map((col, i) => ({
          column: col.name,
          previousValue: origRow[i] ?? null,
          newValue: undefined,
        }));
        revertRows.push({
          operation: 'delete',
          pkValues: { ...primaryKeys },
          columnChanges: colChanges,
        });
      }

      const changesSql = buildChangesSql(database, table, rowChanges, insertValues, deleteChanges);

      if (changesSql && connections.getById(connectionId)?.safeMode) {
        const confirmed = await new Promise<boolean>((resolve) => {
          pendingSafeModeConfirm = { resolve, sql: changesSql };
        });
        if (!confirmed) return;
      }

      await saveTableChanges(
        connectionId,
        database,
        table,
        rowChanges,
        insertValues,
        deleteChanges,
        instanceDb,
      );
      if (connections.isTransactionActive(connectionId) && changesSql) {
        connections.addTxQuery(connectionId, changesSql);
      }
      if (changesSql) recording.add(changesSql, connectionId, database);
      if (revertRows.length > 0 && revertStore.isRevertingConnection(connectionId)) {
        const revertSql = buildRevertSql(database, table, revertRows);
        revertStore.add({
          id: crypto.randomUUID(),
          source: 'table',
          connectionId,
          database,
          table,
          sql: changesSql,
          revertSql,
          rows: revertRows,
          executedAt: new Date(),
          reverted: false,
        });
      }
      tablePendingState.delete(_pendingKey);
      pendingChanges = new Map();
      pendingDeletedRows = new Map();
      addRowTrigger = 0;
      tableKey++;
      await load();
      fkNavigationInfo = null;
      toast.addToast('Changes saved', 'success', 2000);
    } catch (err) {
      saveError = errorMessage(err);
      fkNavigationInfo = parseFkError(err, pendingDeletedRows, result?.columns ?? []);
    } finally {
      isSaving = false;
    }
  }

  // ── Column visibility ─────────────────────────────────────────────────────

  let hiddenColumns = $state<Set<string>>(new Set());
  let initialColWidths = $state<Record<string, number> | undefined>(undefined);
  let initialColumnOrder = $state<string[] | undefined>(undefined);
  let currentColumnOrder = $state<string[]>([]);
  let columnOrderOverride = $state<string[] | undefined>(undefined);
  let columnRenames = $state<Record<string, string>>({});

  // Load column prefs from DB whenever connection/db/table change.
  $effect(() => {
    const conn = connectionId,
      db = database,
      tbl = table;
    hiddenColumns = new Set();
    initialColWidths = undefined;
    initialColumnOrder = undefined;
    currentColumnOrder = [];
    columnOrderOverride = undefined;
    columnRenames = {};
    loadColPrefs(conn, db, tbl).then((prefs) => {
      hiddenColumns = new Set(prefs?.hiddenColumns ?? []);
      initialColWidths = prefs?.colWidths;
      initialColumnOrder = prefs?.columnOrder?.length ? prefs.columnOrder : undefined;
      currentColumnOrder = initialColumnOrder ?? [];
      columnRenames = prefs?.columnRenames ?? {};
    });
  });

  function handleRenameColumn(colName: string, label: string): void {
    const next = { ...columnRenames };
    if (label === colName) {
      delete next[colName];
    } else {
      next[colName] = label;
    }
    columnRenames = next;
    saveColPrefs(connectionId, database, table, { columnRenames: next });
  }

  let showColumnPicker = $state(false);
  let columnPickerAnchorEl = $state<HTMLButtonElement | null>(null);

  function toggleColumn(name: string): void {
    const next = new Set(hiddenColumns);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    hiddenColumns = next;
    saveColPrefs(connectionId, database, table, { hiddenColumns: [...next] });
  }

  // ── DB type + SQL helpers ─────────────────────────────────────────────────

  let dialect = $derived(connections.getById(connectionId)?.dialectInfo);
  let connectionColor = $derived(connections.getById(connectionId)?.color ?? null);

  function quoteIdentifier(name: string): string {
    return dialect ? dialectQi(name, dialect) : `\`${name.replace(/`/g, '``')}\``;
  }

  function parseFkError(
    err: unknown,
    deletedRows: Map<string, CellValue[]>,
    cols: ColumnMeta[],
  ): FkNavigationInfo | null {
    return parseFkViolationError(err, deletedRows, cols, dialect);
  }

  function buildSql(): string {
    const quotedTable = quoteIdentifier(table);
    const tblTarget = dialect?.usesSchema
      ? `${quoteIdentifier(database)}.${quotedTable}`
      : quotedTable;
    let base = `SELECT * FROM ${tblTarget}`;
    const conditions: string[] = [];
    const filterWhere = buildWhereClause(filterEditorState, quoteIdentifier);
    if (filterWhere) conditions.push(filterWhere);
    const searchTrimmed = localSearchTerm.trim();
    if (searchTrimmed) {
      const searchWhere = buildSearchWhere(searchTrimmed);
      if (searchWhere) conditions.push(searchWhere);
    }
    if (conditions.length > 0) base += ` WHERE ${conditions.join(' AND ')}`;
    return base;
  }

  function isRuleActive(rule: FilterRule): boolean {
    if (rule.rawSql !== undefined) return rule.rawSql.trim() !== '';
    return (
      rule.column !== '' &&
      (rule.operator === 'IS NULL' || rule.operator === 'IS NOT NULL' || rule.value.trim() !== '')
    );
  }

  function formatRuleText(rule: FilterRule): string {
    if (rule.rawSql !== undefined) return rule.rawSql;
    if (rule.operator === 'IS NULL' || rule.operator === 'IS NOT NULL')
      return `${rule.column} ${rule.operator}`;
    if (rule.operator === 'IN') return `${rule.column} IN (${rule.value})`;
    return `${rule.column} ${rule.operator} ${rule.value}`;
  }

  function tryStripOuterParens(s: string): string | null {
    const t = s.trim();
    if (!t.startsWith('(') || !t.endsWith(')')) return null;
    let depth = 0;
    for (let i = 0; i < t.length - 1; i++) {
      if (t[i] === '(') depth++;
      else if (t[i] === ')') depth--;
      if (depth === 0) return null;
    }
    return t.slice(1, -1).trim();
  }

  type SummaryGroup = {
    keyword: string;
    bordered: boolean;
    rules: { conjunction: string; text: string; first: boolean }[];
  };

  const filterSummaryBlocks = $derived.by((): SummaryGroup[] => {
    if (filterEditorState.mode === 'sql') {
      return parseSqlConditions(filterEditorState.sql).map((part) => {
        const inner = tryStripOuterParens(part.condition);
        if (inner) {
          const innerParts = parseSqlConditions(inner);
          if (innerParts.length > 1) {
            return {
              keyword: part.keyword,
              bordered: true,
              rules: innerParts.map((ip, ri) => ({
                conjunction: ip.keyword,
                text: ip.condition,
                first: ri === 0,
              })),
            };
          }
        }
        return {
          keyword: part.keyword,
          bordered: false,
          rules: [{ conjunction: '', text: part.condition, first: true }],
        };
      });
    }
    const activeGroups = filterEditorState.groups
      .map((g) => ({ ...g, active: g.rules.filter(isRuleActive) }))
      .filter((g) => g.active.length > 0);
    const multi = activeGroups.length > 1;
    return activeGroups.map((g, gi) => ({
      keyword: gi === 0 ? 'WHERE' : filterEditorState.groupJunction,
      bordered: multi && g.active.length > 1,
      rules: g.active.map((r, ri) => ({
        conjunction: g.conjunction,
        text: formatRuleText(r),
        first: ri === 0,
      })),
    }));
  });

  function openFilterEditor(mode?: 'builder' | 'sql'): void {
    filterEditorInitialMode = mode;
    if (filterButtonEl) {
      const rect = filterButtonEl.getBoundingClientRect();
      filterEditorTop = rect.bottom + 4;
      filterEditorLeft = Math.max(4, rect.right - 360);
    }
    showFilterEditor = true;
  }

  function clearFilters(): void {
    filterEditorState = emptyFilterState();
    page = 1;
    load();
  }

  function handleQuickFilter(colName: string, operator: FilterOperator): void {
    const valueless = operator === 'IS NULL' || operator === 'IS NOT NULL';
    const existingGroups = filterEditorState.mode === 'builder' ? filterEditorState.groups : [];
    const newGroup: FilterGroup = {
      id: crypto.randomUUID(),
      conjunction: 'AND',
      rules: [{ id: crypto.randomUUID(), column: colName, operator, value: '' }],
    };
    filterEditorState = {
      mode: 'builder',
      groupJunction: existingGroups.length > 0 ? filterEditorState.groupJunction : 'AND',
      groups: [...existingGroups, newGroup],
      sql: '',
    };
    if (valueless) {
      page = 1;
      load();
    } else {
      openFilterEditor();
    }
  }

  function applyPkFilter(values: Record<string, string>): void {
    const newGroup: FilterGroup = {
      id: crypto.randomUUID(),
      conjunction: 'AND',
      rules: Object.entries(values).map(([column, value]) => ({
        id: crypto.randomUUID(),
        column,
        operator: '=',
        value,
      })),
    };
    filterEditorState = {
      mode: 'builder',
      groupJunction: 'AND',
      groups: [newGroup],
      sql: '',
    };
    showPkFilterModal = false;
    page = 1;
    load();
  }

  let lastQueryMs = $state<number | null>(null);

  // ── Dirty state tracking ──────────────────────────────────────────────────

  const _dirtyKey = _pendingKey;

  $effect(() => {
    panelStore.setItemDirty(_dirtyKey, pendingRowCount > 0);
    return () => {
      // Only clear dirty if there are no saved pending changes (e.g. after save/discard).
      // When switching tabs, tablePendingState still holds the data so the indicator should stay.
      if (!tablePendingState.has(_pendingKey)) {
        panelStore.setItemDirty(_dirtyKey, false);
      }
    };
  });

  // Eagerly mirror pending state into the module-level map so it's available
  // immediately when a new instance mounts (cleanup timing is not reliable).
  $effect(() => {
    if (pendingChanges.size > 0 || pendingDeletedRows.size > 0) {
      tablePendingState.set(_pendingKey, {
        changes: new Map([...pendingChanges].map(([k, v]) => [k, new Map(v)])),
        originalRows: new Map([...originalRows].map(([k, v]) => [k, [...v]])),
        deletedRows: new Map([...pendingDeletedRows].map(([k, v]) => [k, [...v]])),
      });
    } else {
      tablePendingState.delete(_pendingKey);
    }
  });

  // ── Scroll position persistence ───────────────────────────────────────────

  // Restore scroll position after first data load
  let _scrollRestored = false;
  $effect(() => {
    if (result !== null && !_scrollRestored) {
      _scrollRestored = true;
      const saved = tableScrollPositions.get(_dirtyKey);
      if (saved) {
        tick().then(() => {
          const scrollEl = tableBrowserEl?.querySelector('.table-scroll') as HTMLElement | null;
          if (scrollEl) scrollEl.scrollTop = saved;
        });
      }
    }
  });

  // Save scroll position continuously via a scroll listener (more reliable than save-on-unmount)
  $effect(() => {
    const el = tableBrowserEl;
    if (!el || result === null) return;

    const scrollEl = el.querySelector('.table-scroll') as HTMLElement | null;
    if (!scrollEl) return;

    function handleScroll() {
      if (scrollEl!.scrollTop > 0) {
        tableScrollPositions.set(_dirtyKey, scrollEl!.scrollTop);
      } else {
        tableScrollPositions.delete(_dirtyKey);
      }
    }

    scrollEl.addEventListener('scroll', handleScroll, { passive: true });
    return () => scrollEl.removeEventListener('scroll', handleScroll);
  });

  async function load(background = false): Promise<void> {
    if (background) {
      isRefreshing = true;
    } else {
      isLoading = true;
    }
    error = null;
    const t0 = performance.now();
    try {
      const snapshot = await fetchTableSnapshot({
        connectionId,
        database,
        table,
        instanceDb,
        dialect,
        filterEditorState,
        searchTerm: localSearchTerm,
        orderBy: sortColumn ? { column: sortColumn, direction: sortDirection } : null,
        page: untrack(() => page),
        pageSize: PAGE_SIZE,
        previousTotalRows: result?.totalRows ?? null,
        previousUnfilteredTotal: unfilteredTotal,
      });
      foreignKeys = snapshot.foreignKeys;
      unfilteredTotal = snapshot.unfilteredTotal;
      schemaLoaded = snapshot.schemaLoaded;
      if (snapshot.error) {
        error = snapshot.error;
        result = null;
      } else {
        result = snapshot.result;
        lastQueryMs = Math.round(performance.now() - t0);
      }
    } catch (err) {
      if (!background) {
        error = errorMessage(err);
        result = null;
      }
    } finally {
      isLoading = false;
      isRefreshing = false;
    }
  }

  function handleRefresh(): void {
    tableSchemaCache.delete(`${connectionId}:${database}:${table}`);
    tableDataCache.delete(`${connectionId}:${database}:${table}`);
    load();
  }

  // Re-fetch whenever the identity props change.
  $effect(() => {
    const _conn = connectionId;
    const _db = database;
    const _tbl = table;
    const _filter = initialFilter;

    const cacheKey = `${_conn}:${_db}:${_tbl}`;
    const saved = tableBrowserFilterCache.get(filterCacheKey);

    if (saved) {
      filterEditorState = saved.filterEditorState;
      localSearchTerm = saved.searchTerm;
      showLocalSearch = !!saved.searchTerm;
      page = saved.page ?? 1;
      sortColumn = saved.sortColumn ?? null;
      sortDirection = saved.sortDirection ?? 'asc';
      dtScrollLeft = saved.scrollLeft ?? 0;
    } else {
      page = 1;
      filterEditorState = _filter?.trim()
        ? { mode: 'sql', groupJunction: 'AND', groups: [], sql: _filter }
        : emptyFilterState();
      localSearchTerm = '';
      showLocalSearch = false;
      sortColumn = null;
      sortDirection = 'asc';
      dtScrollLeft = 0;
    }
    showFilterEditor = false;
    showColumnPicker = false;
    noPkWarnDismissed = localStorage.getItem(NO_PK_WARN_KEY) === 'true';
    untrack(() => {
      const cached = tableDataCache.get(cacheKey);
      if (cached) {
        result = cached.result;
        unfilteredTotal = cached.unfilteredTotal;
        foreignKeys = cached.foreignKeys;
        load(true);
      } else {
        load();
      }
    });
  });

  // Column picker position
  let pickerTop = $state(0);
  let pickerLeft = $state(0);

  function openColumnPicker(): void {
    if (columnPickerAnchorEl) {
      const rect = columnPickerAnchorEl.getBoundingClientRect();
      pickerTop = rect.bottom + 4;
      pickerLeft = rect.right - 320;
    }
    showColumnPicker = true;
  }

  const currentColumns = $derived<ColumnMeta[]>(result?.columns ?? []);

  // Relation flags are set when the data loads; re-check virtual relations here
  // so one added from this tab makes its column navigable straight away.
  const tableColumns = $derived<ColumnMeta[]>(
    currentColumns.map((col) =>
      col.isForeignKey ||
      (!vrStore.hasForwardFrom(connectionId, database, table, col.name) &&
        !vrStore.hasPolymorphicValueColumn(connectionId, database, table, col.name))
        ? col
        : { ...col, isForeignKey: true },
    ),
  );

  // ── Export state ───────────────────────────────────────────────────────────

  let exportTableName = $state('');
  let showTableNameInput = $state(false);
  let pendingExportFormat = $state<ExportFormat | null>(null);
  let pendingExportToFile = $state(false);
  let exportError = $state<string | null>(null);

  // ── Actions menu state ────────────────────────────────────────────────────

  let showActionsMenu = $state(false);
  let actionsMenuTop = $state(0);
  let actionsMenuLeft = $state(0);

  let isFetchingCount = $state(false);

  async function fetchTotalRowCount(): Promise<void> {
    if (!result || isFetchingCount) return;
    isFetchingCount = true;
    try {
      const fetchCountTarget = dialect?.usesSchema
        ? `${quoteIdentifier(database)}.${quoteIdentifier(table)}`
        : quoteIdentifier(table);
      const filterWhere = buildWhereClause(filterEditorState, quoteIdentifier);
      const searchTrimmed = localSearchTerm.trim();
      const conditions: string[] = [];
      if (filterWhere) conditions.push(filterWhere);
      if (searchTrimmed) {
        const searchWhere = buildSearchWhere(searchTrimmed);
        if (searchWhere) conditions.push(searchWhere);
      }
      let countSql = `SELECT COUNT(*) FROM ${fetchCountTarget}`;
      if (conditions.length > 0) countSql += ` WHERE ${conditions.join(' AND ')}`;
      const countResult = await executeSelection(connectionId, countSql, database, instanceDb);
      if (countResult && !countResult.error) {
        const raw = countResult.rows[0]?.[0];
        const totalRows = raw !== null && raw !== undefined ? Number(raw) : null;
        if (totalRows !== null) {
          result = { ...result, totalRows };
          const cacheKey = `${connectionId}:${database}:${table}`;
          const cached = tableDataCache.get(cacheKey);
          if (cached) {
            tableDataCache.set(cacheKey, { ...cached, result: { ...cached.result, totalRows } });
          }
        }
      }
    } catch {
      // silently ignore — user can retry via the menu
    } finally {
      isFetchingCount = false;
    }
  }

  // ── Import modal state ─────────────────────────────────────────────────────

  let showCsvImport = $state(false);
  let showSqlImport = $state(false);
  let showPkFilterModal = $state(false);
  let showGoToRowModal = $state(false);
  let showGoToColumnModal = $state(false);
  let dataTableRef = $state<DataTable | null>(null);
  let importSource = $state<'file' | 'clipboard'>('file');
  let addRowTrigger = $state(0);

  // ── Local search ──────────────────────────────────────────────────────────

  let showLocalSearch = $state(
    untrack(() => !!tableBrowserFilterCache.get(filterCacheKey)?.searchTerm),
  );
  let localSearchTerm = $state(
    untrack(() => tableBrowserFilterCache.get(filterCacheKey)?.searchTerm ?? ''),
  );
  let localSearchInputEl = $state<HTMLInputElement | null>(null);

  // Persist filter, search, and page state so it survives tab switches (remounts).
  $effect(() => {
    const key = filterCacheKey;
    const snapshot = $state.snapshot({
      filterEditorState,
      searchTerm: localSearchTerm,
      page,
      sortColumn,
      sortDirection,
      scrollLeft: dtScrollLeft,
    });
    untrack(() => {
      tableBrowserFilterCache.set(key, {
        filterEditorState: snapshot.filterEditorState,
        searchTerm: snapshot.searchTerm,
        page: snapshot.page,
        sortColumn: snapshot.sortColumn,
        sortDirection: snapshot.sortDirection,
        scrollLeft: snapshot.scrollLeft,
      });
    });
  });

  function buildSearchWhere(term: string): string {
    const columns =
      result?.columns ??
      tableSchemaCache.get(`${connectionId}:${database}:${table}`)?.columns ??
      [];
    if (columns.length === 0) return '';
    const escaped = term
      .replace(/\\/g, '\\\\')
      .replace(/%/g, '\\%')
      .replace(/_/g, '\\_')
      .replace(/'/g, "''");
    const pattern = `'%${escaped}%'`;
    const op = dialect?.usesIlike ? 'ILIKE' : 'LIKE';
    return (
      '(' +
      columns
        .map((c) => {
          const cast = dialectCastToText(quoteIdentifier(c.name), dialect ?? defaultDialectInfo);
          return `${cast} ${op} ${pattern}`;
        })
        .join(' OR ') +
      ')'
    );
  }

  // Re-load with debounce when search term changes while the bar is open.
  // showLocalSearch is untracked so opening the bar doesn't trigger a spurious load.
  $effect(() => {
    const _term = localSearchTerm;
    if (!untrack(() => showLocalSearch)) return;
    const timer = setTimeout(() => {
      page = 1;
      untrack(() => load());
    }, 250);
    return () => clearTimeout(timer);
  });

  function openLocalSearch(): void {
    showLocalSearch = true;
    tick().then(() => localSearchInputEl?.focus());
  }

  function closeLocalSearch(): void {
    showLocalSearch = false;
    localSearchTerm = '';
    page = 1;
    load();
  }

  function handleLocalSearchKeydown(e: KeyboardEvent): void {
    if (e.key === 'Escape') closeLocalSearch();
  }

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

  function getExportColumns(): string[] {
    return result?.columns.map((c) => c.name) ?? [];
  }

  function getExportRows(): unknown[][] {
    return result?.rows ?? [];
  }

  function startExport(format: ExportFormat, toFile: boolean): void {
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
    tblName: string | undefined,
  ): Promise<void> {
    exportError = null;
    try {
      if (toFile) {
        const ext = FORMAT_EXTENSIONS[format];
        const filePath = await saveDialog({
          defaultPath: `${table}.${ext}`,
          filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
        });
        if (!filePath) return;
        await exportResultToFile(
          getExportRows(),
          getExportColumns(),
          format,
          filePath,
          tblName,
          connectionId,
        );
        toast.addToast('Exported to file', 'success', 2000);
      } else {
        await exportResultToClipboard(
          getExportRows(),
          getExportColumns(),
          format,
          tblName,
          connectionId,
        );
        toast.addToast('Copied to clipboard', 'success', 2000);
      }
    } catch (err) {
      exportError = errorMessage(err);
      toast.addToast('Export failed', 'error', 3000);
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

  // ── Cell selection (feeds the Relations panel) ────────────────────────────

  function handleCellSelect(colIndex: number, row: CellValue[]): void {
    if (!result) return;
    const col = result.columns[colIndex];
    if (!col) return;
    cellSelectionStore.set({
      connectionId,
      database,
      table,
      columnName: col.name,
      cellValue: row[colIndex],
      row,
      columns: result.columns,
    });
  }

  function handleRowSelect(row: CellValue[], cols: import('$lib/types').ColumnMeta[]): void {
    cellSelectionStore.set({
      connectionId,
      database,
      table,
      row,
      columns: cols,
    });
  }

  function isForeignKeyNavigable(
    colName: string,
    value: CellValue,
    rowContext: Record<string, CellValue>,
  ): boolean {
    if (foreignKeys.some((f) => f.columns.includes(colName))) return true;
    if (vrStore.forwardFrom({ connectionId, database, table, column: colName }).length > 0)
      return true;
    const pvr = vrStore.findPolymorphicForValueColumn(connectionId, database, table, colName);
    if (pvr) {
      const typeValue = String(rowContext[pvr.typeColumn] ?? '');
      return pvr.mappings.some((m) => m.typeValue === typeValue);
    }
    return false;
  }

  async function handleForeignKeyClick(
    colName: string,
    value: CellValue,
    rowContext: Record<string, CellValue>,
  ): Promise<void> {
    const fk = foreignKeys.find((f) => f.columns.includes(colName));
    if (fk) {
      const colIdx = fk.columns.indexOf(colName);
      const refCol = fk.referencedColumns[colIdx];
      if (!refCol) return;
      const quotedCol = quoteIdentifier(refCol);
      let filter: string;
      if (typeof value === 'number' || typeof value === 'boolean') {
        filter = `${quotedCol} = ${value}`;
      } else {
        const escaped = String(value).replace(/'/g, "''");
        filter = `${quotedCol} = '${escaped}'`;
      }
      panelStore.openInFocused({
        kind: 'table_browser',
        connectionId,
        database,
        table: fk.referencedTable,
        initialFilter: filter,
      });
      return;
    }

    // Check virtual relations
    const vr = vrStore.forwardFrom({ connectionId, database, table, column: colName })[0];
    if (vr) {
      const targetConnId = vr.to.connectionId;
      const targetDb = vr.to.database;
      if (!connections.isActive(targetConnId)) {
        await connections.connect(targetConnId);
      }
      const targetDialect = connections.getById(targetConnId)?.dialectInfo;
      const quotedCol = targetDialect
        ? dialectQi(vr.to.column, targetDialect)
        : `\`${vr.to.column}\``;
      let filter: string;
      if (typeof value === 'number' || typeof value === 'boolean') {
        filter = `${quotedCol} = ${value}`;
      } else {
        const escaped = String(value).replace(/'/g, "''");
        filter = `${quotedCol} = '${escaped}'`;
      }
      panelStore.openInFocused({
        kind: 'table_browser',
        connectionId: targetConnId,
        database: targetDb,
        table: vr.to.table,
        initialFilter: filter,
      });
      return;
    }

    // Check polymorphic virtual relations
    const pvr = vrStore.findPolymorphicForValueColumn(connectionId, database, table, colName);
    if (pvr) {
      const typeValue = String(rowContext[pvr.typeColumn] ?? '');
      const mapping = pvr.mappings.find((m) => m.typeValue === typeValue);
      if (!mapping) return;
      const targetConnId = mapping.to.connectionId;
      if (!connections.isActive(targetConnId)) {
        await connections.connect(targetConnId);
      }
      const targetDialect2 = connections.getById(targetConnId)?.dialectInfo;
      const quotedCol = targetDialect2
        ? dialectQi(mapping.to.column, targetDialect2)
        : `\`${mapping.to.column}\``;
      let filter: string;
      if (typeof value === 'number' || typeof value === 'boolean') {
        filter = `${quotedCol} = ${value}`;
      } else {
        const escaped = String(value).replace(/'/g, "''");
        filter = `${quotedCol} = '${escaped}'`;
      }
      panelStore.openInFocused({
        kind: 'table_browser',
        connectionId: targetConnId,
        database: mapping.to.database,
        table: mapping.to.table,
        initialFilter: filter,
      });
    }
  }

  async function handleForeignKeyQuickView(
    colName: string,
    value: CellValue,
    rowContext: Record<string, CellValue>,
  ): Promise<QuickViewData | null> {
    const fk = foreignKeys.find((f) => f.columns.includes(colName));
    if (fk) {
      const colIdx = fk.columns.indexOf(colName);
      const refCol = fk.referencedColumns[colIdx];
      if (!refCol) return null;
      const fkTarget = dialect?.usesSchema
        ? `${quoteIdentifier(database)}.${quoteIdentifier(fk.referencedTable)}`
        : quoteIdentifier(fk.referencedTable);
      const quotedCol = quoteIdentifier(refCol);
      let whereVal: string;
      if (typeof value === 'number' || typeof value === 'boolean') {
        whereVal = String(value);
      } else {
        const escaped = String(value).replace(/'/g, "''");
        whereVal = `'${escaped}'`;
      }
      const sql = `SELECT * FROM ${fkTarget} WHERE ${quotedCol} = ${whereVal}`;
      try {
        const queryResult = await executeQuery(connectionId, sql, 1, 1, database, instanceDb);
        if (queryResult.error) return null;
        return {
          tableName: fk.referencedTable,
          refColumn: refCol,
          refValue: value,
          columns: queryResult.columns,
          row: queryResult.rows[0] ?? null,
        };
      } catch {
        return null;
      }
    }

    // Check virtual relations
    const vr = vrStore.forwardFrom({ connectionId, database, table, column: colName })[0];
    if (vr) {
      const targetConnId = vr.to.connectionId;
      if (!connections.isActive(targetConnId)) {
        await connections.connect(targetConnId);
      }
      const targetDialectQv = connections.getById(targetConnId)?.dialectInfo;
      const qQv = (name: string) =>
        targetDialectQv ? dialectQi(name, targetDialectQv) : `\`${name}\``;
      const quotedDb = qQv(vr.to.database);
      const quotedTable = qQv(vr.to.table);
      const quotedCol = qQv(vr.to.column);
      let whereVal: string;
      if (typeof value === 'number' || typeof value === 'boolean') {
        whereVal = String(value);
      } else {
        const escaped = String(value).replace(/'/g, "''");
        whereVal = `'${escaped}'`;
      }
      const sql = `SELECT * FROM ${quotedDb}.${quotedTable} WHERE ${quotedCol} = ${whereVal}`;
      try {
        const queryResult = await executeQuery(targetConnId, sql, 1, 1);
        if (queryResult.error) return null;
        return {
          tableName: vr.to.table,
          refColumn: vr.to.column,
          refValue: value,
          columns: queryResult.columns,
          row: queryResult.rows[0] ?? null,
        };
      } catch {
        return null;
      }
    }

    // Check polymorphic virtual relations
    const pvr = vrStore.findPolymorphicForValueColumn(connectionId, database, table, colName);
    if (pvr) {
      const typeValue = String(rowContext[pvr.typeColumn] ?? '');
      const mapping = pvr.mappings.find((m) => m.typeValue === typeValue);
      if (!mapping) return null;
      const targetConnId = mapping.to.connectionId;
      if (!connections.isActive(targetConnId)) {
        await connections.connect(targetConnId);
      }
      const targetDialectPv = connections.getById(targetConnId)?.dialectInfo;
      const q = (name: string) =>
        targetDialectPv ? dialectQi(name, targetDialectPv) : `\`${name}\``;
      const quotedDb = q(mapping.to.database);
      const quotedTable = q(mapping.to.table);
      const quotedCol = q(mapping.to.column);
      let whereVal: string;
      if (typeof value === 'number' || typeof value === 'boolean') {
        whereVal = String(value);
      } else {
        const escaped = String(value).replace(/'/g, "''");
        whereVal = `'${escaped}'`;
      }
      const sql = `SELECT * FROM ${quotedDb}.${quotedTable} WHERE ${quotedCol} = ${whereVal}`;
      try {
        const queryResult = await executeQuery(targetConnId, sql, 1, 1);
        if (queryResult.error) return null;
        return {
          tableName: mapping.to.table,
          refColumn: mapping.to.column,
          refValue: value,
          columns: queryResult.columns,
          row: queryResult.rows[0] ?? null,
        };
      } catch {
        return null;
      }
    }

    return null;
  }

  // ── DataTable pagination state ─────────────────────────────────────────────

  let dtPageIndex = $state(0);
  let dtPageInfo = $state<PageInfo | null>(null);
  let dtScrollLeft = $state(0);

  function handleDtPageInfo(info: PageInfo): void {
    dtPageInfo = info;
    dtPageIndex = info.pageIndex;
  }

  // ── Sort state ────────────────────────────────────────────────────────────
  // Sorting re-queries the whole table with ORDER BY rather than sorting only
  // the currently loaded page client-side.

  let sortColumn = $state<string | null>(null);
  let sortDirection = $state<'asc' | 'desc'>('asc');

  function handleSort(colName: string, dir: 'asc' | 'desc' | 'none'): void {
    sortColumn = dir === 'none' ? null : colName;
    sortDirection = dir === 'desc' ? 'desc' : 'asc';
    page = 1;
    // background=true keeps DataTable mounted during the refetch — a plain
    // load() flips isLoading, which unmounts/remounts DataTable via the
    // {#if isLoading}/{:else if result} template and wipes its local sort
    // arrow state, making every click look like the first click.
    load(true);
  }

  // ── Table browser ref (for focus detection) ────────────────────────────────

  let tableBrowserEl = $state<HTMLElement | null>(null);

  // ── Shortcut event handling ────────────────────────────────────────────────

  function handleShortcutAction(e: Event): void {
    const customEvent = e as CustomEvent<{ action: string }>;
    const action = customEvent.detail?.action;

    // Only handle when this panel is focused/visible
    if (!tableBrowserEl || !document.contains(tableBrowserEl)) return;
    // Check if any part of this component is active (contains focus)
    const hasFocus =
      tableBrowserEl.contains(document.activeElement) || document.activeElement === document.body;
    if (!hasFocus) return;

    switch (action) {
      case 'TABLE_REFRESH':
        handleRefresh();
        break;
      case 'TABLE_SAVE_CHANGES':
        if (pendingRowCount > 0) saveChanges();
        break;
      case 'TABLE_DISCARD_CHANGES':
        if (pendingRowCount > 0) discardChanges();
        break;
      case 'TABLE_SEARCH':
        openLocalSearch();
        break;
      case 'TABLE_FILTER_BY_PK':
        if (currentColumns.some((c) => c.isPrimaryKey)) showPkFilterModal = true;
        break;
      case 'TABLE_GO_TO_ROW':
        showGoToRowModal = true;
        break;
      case 'TABLE_GO_TO_COLUMN':
        if (currentColumns.length > 0) showGoToColumnModal = true;
        break;
      case 'TABLE_OPEN_FILTERS':
        openFilterEditor();
        break;
      case 'TABLE_OPEN_SQL_FILTER':
        openFilterEditor('sql');
        break;
      case 'TABLE_CLEAR_FILTERS':
        if (filterStateIsActive(filterEditorState)) clearFilters();
        break;
      case 'PAGE_NEXT':
        nextTablePage();
        break;
      case 'PAGE_PREV':
        prevTablePage();
        break;
      case 'FOCUS_EDITOR':
        tableBrowserEl?.querySelector<HTMLElement>('input, button')?.focus();
        break;
      case 'FOCUS_RESULTS':
        tableBrowserEl
          ?.querySelector<HTMLElement>('[role="grid"], [role="table"], .table-scroll')
          ?.focus();
        break;
    }
  }

  function nextTablePage(): void {
    if (dtPageInfo && (dtPageInfo.pageCount === null || page < dtPageInfo.pageCount)) {
      page++;
      load();
    }
  }

  function prevTablePage(): void {
    if (page > 1) {
      page--;
      load();
    }
  }

  function firstTablePage(): void {
    if (page !== 1) {
      page = 1;
      load();
    }
  }

  function lastTablePage(): void {
    if (dtPageInfo?.pageCount && page !== dtPageInfo.pageCount) {
      page = dtPageInfo.pageCount;
      load();
    }
  }

  async function goToColumn(name: string): Promise<void> {
    showGoToColumnModal = false;
    if (hiddenColumns.has(name)) toggleColumn(name);
    await tick();
    if (!dataTableRef?.goToColumn(name)) {
      toast.addToast(`Column ${name} not found`, 'error', 3000);
    }
  }

  async function goToAbsoluteRow(rowNumber: number): Promise<void> {
    const targetPage = Math.floor((rowNumber - 1) / PAGE_SIZE) + 1;
    const rowIndexInPage = (rowNumber - 1) % PAGE_SIZE;
    showGoToRowModal = false;
    if (targetPage !== page) {
      page = targetPage;
      await load();
    }
    await tick();
    const found = dataTableRef?.goToRow(rowIndexInPage) ?? false;
    if (!found) {
      toast.addToast(`Row ${rowNumber} not found`, 'error', 3000);
    }
  }

  $effect(() => {
    window.addEventListener('shortcut-action', handleShortcutAction);
    return () => window.removeEventListener('shortcut-action', handleShortcutAction);
  });

  $effect(() => {
    if (!isFocused) return;
    function onMenuImportCsv() {
      importSource = 'file';
      showCsvImport = true;
    }
    function onMenuImportSql() {
      importSource = 'file';
      showSqlImport = true;
    }
    document.addEventListener('menu-import-csv', onMenuImportCsv);
    document.addEventListener('menu-import-sql', onMenuImportSql);
    return () => {
      document.removeEventListener('menu-import-csv', onMenuImportCsv);
      document.removeEventListener('menu-import-sql', onMenuImportSql);
    };
  });

  $effect(() => {
    function onTxRollback(e: Event) {
      const { connectionId: evtConnId } = (e as CustomEvent<{ connectionId: string }>).detail;
      if (evtConnId !== connectionId) return;
      load().then(() => {
        // Force DataTable to remount so it picks up the fresh rows AND restores
        // any unsaved pending changes from the TableBrowser state, exactly as
        // navigate-away-and-back would.
        tableKey++;
      });
    }
    document.addEventListener('tx-rollback', onTxRollback);
    return () => document.removeEventListener('tx-rollback', onTxRollback);
  });

  // Register this panel's state with the status bar when focused.
  $effect(() => {
    if (!isFocused) return;
    const rowCount = dtPageInfo ? dtPageInfo.processedRowsLength : null;
    statusBar.update({
      pendingCellCount,
      pendingRowCount,
      rowCount,
      totalRowCount: filterStateIsActive(filterEditorState) ? unfilteredTotal : null,
      lastQueryMs,
      isSaving,
      onSave: pendingRowCount > 0 ? saveChanges : null,
      onDiscard: pendingRowCount > 0 ? discardChanges : null,
    });
  });

  $effect(() => {
    return () => {
      if (isFocused) statusBar.clear();
    };
  });
</script>

<div class="table-browser" bind:this={tableBrowserEl}>
  <div class="toolbar" style="border-bottom: 2px solid {connectionColor ?? 'var(--color-accent)'}">
    <span
      class="table-name"
      title={`Click to copy ${database}.${table} · Drag to open in another split`}
      role="button"
      tabindex="0"
      onpointerdown={onTableNamePointerDown}
      onclick={() => {
        if (tableNameDragDidDrag) {
          tableNameDragDidDrag = false;
          return;
        }
        navigator.clipboard
          .writeText(`${database}.${table}`)
          .then(() => toast.addToast(`Copied ${database}.${table} to clipboard`, 'success'));
      }}
      onkeydown={(e) =>
        e.key === 'Enter' &&
        navigator.clipboard
          .writeText(`${database}.${table}`)
          .then(() => toast.addToast(`Copied ${database}.${table} to clipboard`, 'success'))}
    >
      <span class="db-name">{database}</span>
      <span class="separator">.</span>
      <span class="tbl-name">{table}</span>
    </span>

    <button
      bind:this={filterButtonEl}
      class="refresh-button"
      class:refresh-button--labeled={filterStateIsActive(filterEditorState)}
      class:filter-active={filterStateIsActive(filterEditorState)}
      onclick={() => openFilterEditor()}
      title="Filters"
      aria-label="Filters"
      aria-expanded={showFilterEditor}
    >
      <FilterIcon width={14} height={14} />
      {#if filterStateIsActive(filterEditorState)}
        <span class="badge">
          {activeRuleCount(filterEditorState)}
        </span>
      {/if}
    </button>

    {#if hiddenColumns.size > 0}
      {@const hiddenLabel = `${hiddenColumns.size} hidden column${hiddenColumns.size === 1 ? '' : 's'}`}
      <button
        class="refresh-button refresh-button--labeled"
        onclick={openColumnPicker}
        title={`${hiddenLabel} — click to choose columns`}
        aria-label={hiddenLabel}
      >
        <EyeOffIcon width={14} height={14} />
        <span class="badge">{hiddenColumns.size}</span>
      </button>
    {/if}

    <div class="toolbar-right">
      {#if dtPageInfo !== null}
        <span class="row-range">
          {#if dtPageInfo.pageRowsLength === 0}
            0
          {:else}
            {@const pageOffset = (page - 1) * PAGE_SIZE}
            {(pageOffset + 1).toLocaleString()}–{(dtPageInfo.processedRowsLength !== null
              ? Math.min(pageOffset + dtPageInfo.pageRowsLength, dtPageInfo.processedRowsLength)
              : pageOffset + dtPageInfo.pageRowsLength
            ).toLocaleString()}
          {/if}
          {#if dtPageInfo.processedRowsLength !== null}
            of {dtPageInfo.processedRowsLength.toLocaleString()}
          {/if}
        </span>

        {#if dtPageInfo.pageCount === null || dtPageInfo.pageCount > 1}
          <div class="page-nav-group">
            {#if dtPageInfo.pageCount === null || dtPageInfo.pageCount > 2}
              <button
                class="page-nav-btn"
                onclick={firstTablePage}
                disabled={page === 1}
                aria-label="First page"
              >
                <ChevronDoubleIcon direction="left" width={13} height={13} />
              </button>
            {/if}
            <button
              class="page-nav-btn page-nav-btn--bordered"
              onclick={prevTablePage}
              disabled={page === 1}
              aria-label="Previous page"
            >
              <ChevronIcon direction="left" width={13} height={13} />
            </button>
            <button
              class="page-nav-btn page-nav-btn--bordered"
              onclick={nextTablePage}
              disabled={dtPageInfo.pageCount !== null && page >= dtPageInfo.pageCount}
              aria-label="Next page"
            >
              <ChevronIcon direction="right" width={13} height={13} />
            </button>
            {#if dtPageInfo.pageCount === null || dtPageInfo.pageCount > 2}
              <button
                class="page-nav-btn page-nav-btn--bordered"
                onclick={lastTablePage}
                disabled={dtPageInfo.pageCount === null || page >= dtPageInfo.pageCount}
                aria-label="Last page"
              >
                <ChevronDoubleIcon direction="right" width={13} height={13} />
              </button>
            {/if}
          </div>
        {/if}
      {/if}

      {#if pendingRowCount > 0}
        <div class="save-split-btn">
          <button
            class="toolbar-btn save-btn save-split-main"
            onclick={saveChanges}
            disabled={isSaving}
            title="Save pending changes to the database"
            aria-label={onlyNewRowsPending
              ? `Save ${pendingNewRowCount} new ${pendingNewRowCount !== 1 ? 'lines' : 'line'}`
              : `Save ${pendingCellCount} pending changes`}
          >
            {#if isSaving}
              Saving…
            {:else if onlyNewRowsPending}
              Save {pendingNewRowCount} new {pendingNewRowCount !== 1 ? 'lines' : 'line'}
            {:else}
              Save {pendingCellCount} change{pendingCellCount !== 1 ? 's' : ''}
            {/if}
          </button>
          <button
            class="toolbar-btn save-btn save-split-arrow"
            onclick={() => {
              showSqlPreview = true;
            }}
            disabled={isSaving}
            title="Preview SQL"
            aria-label="Preview SQL"
          >
            <ChevronIcon direction="down" width={10} height={10} strokeWidth={2.5} />
          </button>
        </div>

        <button
          class="toolbar-btn discard-btn"
          onclick={discardChanges}
          disabled={isSaving}
          title="Discard all pending changes"
          aria-label="Discard changes"
        >
          Discard
        </button>
      {/if}

      <!-- Insert row button -->
      {#if result !== null && !connectionReadOnly}
        <button
          class="refresh-button"
          onclick={() => addRowTrigger++}
          title="Insert new row"
          aria-label="Insert new row"
        >
          <PlusIcon width={14} height={14} />
        </button>
      {/if}

      {#if isRefreshing}
        <span class="refreshing-indicator" title="Refreshing data in background…">
          <SpinnerIcon class="spin" width={13} height={13} />
        </span>
      {/if}

      <!-- Actions button (Columns / Export / Import / Refresh) -->
      <div class="export-dropdown">
        <button
          bind:this={columnPickerAnchorEl}
          class="refresh-button"
          onclick={(e) => {
            if (!showActionsMenu) {
              const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
              actionsMenuTop = r.bottom + 4;
              actionsMenuLeft = r.right - 240;
            }
            showActionsMenu = !showActionsMenu;
            exportError = null;
          }}
          aria-expanded={showActionsMenu}
          aria-label="Table actions"
          title="Actions"
        >
          <DotsIcon width={14} height={14} />
        </button>

        {#if showActionsMenu}
          <div
            use:portal
            class="export-positioner"
            style="top: {actionsMenuTop}px; left: {actionsMenuLeft}px;"
          >
            <div class="export-menu actions-menu" role="menu">
              <!-- Refresh -->
              <button
                class="export-menu-row"
                role="menuitem"
                onclick={() => {
                  showActionsMenu = false;
                  handleRefresh();
                }}
                disabled={isLoading || isRefreshing}
              >
                <RefreshIcon />
                <span>Refresh</span>
                <kbd>{isMac ? '⌘R' : 'Ctrl+R'}</kbd>
              </button>

              <!-- Live -->
              <button
                class="export-menu-row"
                role="menuitemcheckbox"
                aria-checked={liveView.isTableLive(liveKey)}
                onclick={() => {
                  showActionsMenu = false;
                  toggleLive();
                }}
              >
                <span class="live-dot-slot" aria-hidden="true">
                  <span class="live-dot" class:live-dot--active={liveView.isTableLive(liveKey)}
                  ></span>
                </span>
                <span>Live</span>
                <span class="badge actions-menu-badge"
                  >{liveView.isTableLive(liveKey) ? 'On' : 'Off'}</span
                >
              </button>

              <!-- Fetch row count -->
              {#if result !== null && result.totalRows === null && !isLoading && !isRefreshing}
                <button
                  class="export-menu-row"
                  role="menuitem"
                  onclick={() => {
                    showActionsMenu = false;
                    fetchTotalRowCount();
                  }}
                  disabled={isFetchingCount}
                >
                  <HashIcon width={13} height={13} />
                  <span>Fetch total row count</span>
                </button>
              {/if}

              <!-- Columns -->
              {#if currentColumns.length > 0}
                <button
                  class="export-menu-row"
                  role="menuitem"
                  onclick={() => {
                    showActionsMenu = false;
                    openColumnPicker();
                  }}
                >
                  <TableColumnsIcon size={13} />
                  <span>Columns</span>
                  {#if hiddenColumns.size > 0}
                    <span class="badge actions-menu-badge">{hiddenColumns.size} hidden</span>
                  {/if}
                </button>
                <div class="actions-menu-divider"></div>
              {/if}

              <!-- Import -->
              <div class="export-menu-title">Import</div>
              <div class="export-menu-section">
                <span class="export-format-label">CSV</span>
                <button
                  class="export-menu-item"
                  role="menuitem"
                  onclick={() => {
                    showActionsMenu = false;
                    importSource = 'clipboard';
                    showCsvImport = true;
                  }}>Clipboard</button
                >
                <button
                  class="export-menu-item"
                  role="menuitem"
                  onclick={() => {
                    showActionsMenu = false;
                    importSource = 'file';
                    showCsvImport = true;
                  }}>File</button
                >
              </div>
              <div class="export-menu-section">
                <span class="export-format-label">SQL</span>
                <button
                  class="export-menu-item"
                  role="menuitem"
                  onclick={() => {
                    showActionsMenu = false;
                    importSource = 'clipboard';
                    showSqlImport = true;
                  }}>Clipboard</button
                >
                <button
                  class="export-menu-item"
                  role="menuitem"
                  onclick={() => {
                    showActionsMenu = false;
                    importSource = 'file';
                    showSqlImport = true;
                  }}>File</button
                >
              </div>

              <!-- Export -->
              {#if result !== null}
                <div class="export-menu-title">Export</div>
                {#each EXPORT_FORMATS as fmt}
                  <div class="export-menu-section">
                    <span class="export-format-label">{fmt.label}</span>
                    <button
                      class="export-menu-item"
                      role="menuitem"
                      onclick={() => {
                        showActionsMenu = false;
                        startExport(fmt.format, false);
                      }}>Clipboard</button
                    >
                    <button
                      class="export-menu-item"
                      role="menuitem"
                      onclick={() => {
                        showActionsMenu = false;
                        startExport(fmt.format, true);
                      }}>File</button
                    >
                  </div>
                {/each}
              {/if}
            </div>
            <div
              class="export-backdrop"
              role="presentation"
              onclick={() => (showActionsMenu = false)}
              onkeydown={(e) => {
                if (e.key === 'Escape') showActionsMenu = false;
              }}
            ></div>
          </div>
        {/if}
      </div>
    </div>
  </div>

  {#if filterStateIsActive(filterEditorState)}
    <div class="filter-summary-bar">
      <button
        class="fsb-content"
        onclick={() => openFilterEditor()}
        title="Click to edit filters"
        aria-label="Edit active filters"
      >
        {#each filterSummaryBlocks as grp}
          {#if grp.bordered}
            <span class="fsb-group-wrapper">
              <span class="fsb-kw">{grp.keyword}</span>
              <span class="fsb-group fsb-group--bordered">
                {#each grp.rules as rule}
                  <span class="fsb-line">
                    <span class="fsb-kw">{rule.first ? '' : rule.conjunction}</span>
                    <span class="fsb-text">{rule.text}</span>
                  </span>
                {/each}
              </span>
            </span>
          {:else}
            <span class="fsb-group">
              {#each grp.rules as rule}
                <span class="fsb-line">
                  <span class="fsb-kw">{rule.first ? grp.keyword : rule.conjunction}</span>
                  <span class="fsb-text">{rule.text}</span>
                </span>
              {/each}
            </span>
          {/if}
        {/each}
      </button>
      <button
        class="fsb-clear"
        onclick={clearFilters}
        title="Clear filters"
        aria-label="Clear filters">×</button
      >
    </div>
  {/if}

  {#if showLocalSearch}
    <div class="local-search-bar">
      <SearchIcon width={13} height={13} />
      <input
        bind:this={localSearchInputEl}
        bind:value={localSearchTerm}
        class="local-search-input"
        type="text"
        placeholder="Search in table…"
        onkeydown={handleLocalSearchKeydown}
        aria-label="Search table rows"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        spellcheck={false}
      />
      {#if localSearchTerm && dtPageInfo !== null && dtPageInfo.processedRowsLength !== null}
        <span class="local-search-count">
          {dtPageInfo.processedRowsLength.toLocaleString()} match{dtPageInfo.processedRowsLength !==
          1
            ? 'es'
            : ''}
        </span>
      {/if}
      <button
        class="local-search-highlight-toggle"
        class:active={settings.settings.localSearchHighlight}
        onclick={() =>
          settings.set('localSearchHighlight', !settings.settings.localSearchHighlight)}
        aria-label="Toggle search highlighting"
        aria-pressed={settings.settings.localSearchHighlight}
        title={settings.settings.localSearchHighlight ? 'Highlighting on' : 'Highlighting off'}
      >
        <PencilIcon width={13} height={13} />
      </button>
      <button
        class="local-search-close"
        onclick={closeLocalSearch}
        aria-label="Close search"
        title="Close (Esc)"
      >
        <CloseIcon width={12} height={12} strokeWidth={2.5} />
      </button>
    </div>
  {/if}

  {#if showTableNameInput}
    <div class="table-name-export-bar">
      <label class="table-name-label" for="tb-export-table-name">Table name for SQL INSERT:</label>
      <input
        id="tb-export-table-name"
        class="table-name-input"
        type="text"
        placeholder="table_name"
        bind:value={exportTableName}
        onkeydown={handleExportKeydown}
        aria-label="Table name for SQL INSERT export"
      />
      <button class="toolbar-btn save-btn" onclick={confirmTableNameExport}>Export</button>
      <button class="toolbar-btn" onclick={cancelTableNameExport}>Cancel</button>
    </div>
  {/if}

  {#if exportError !== null}
    <div class="save-error-bar" role="alert">
      <span class="save-error-label">Export failed:</span>
      <span class="save-error-message">{exportError}</span>
      <button
        class="save-error-copy"
        onclick={() =>
          navigator.clipboard
            .writeText(exportError!)
            .then(() => toast.addToast('Copied', 'success', 1500))}
        aria-label="Copy error message"
        title="Copy"
      >
        <CopyIcon width={11} height={11} />
      </button>
      <button class="save-error-close" onclick={() => (exportError = null)} aria-label="Dismiss"
        ><CloseIcon width={11} height={11} strokeWidth={2.5} /></button
      >
    </div>
  {/if}

  {#if saveError !== null}
    <div class="save-error-bar" role="alert">
      <span class="save-error-label">Save failed:</span>
      <span class="save-error-message">{saveError}</span>
      {#if fkNavigationInfo !== null}
        <button
          class="save-error-fk-nav"
          onclick={() => {
            const info = fkNavigationInfo!;
            panelStore.openInFocused({
              kind: 'table_browser',
              connectionId,
              database,
              table: info.referencingTable,
              initialFilter: info.filterSql || undefined,
            });
          }}
          title="Open referencing table"
        >
          View {fkNavigationInfo.referencingTable}
          <ExternalLinkIcon width={10} height={10} />
        </button>
      {/if}
      <button
        class="save-error-copy"
        onclick={() =>
          navigator.clipboard
            .writeText(saveError!)
            .then(() => toast.addToast('Copied', 'success', 1500))}
        aria-label="Copy error message"
        title="Copy"
      >
        <CopyIcon width={11} height={11} />
      </button>
      <button
        class="save-error-close"
        onclick={() => {
          saveError = null;
          fkNavigationInfo = null;
        }}
        aria-label="Dismiss"><CloseIcon width={11} height={11} strokeWidth={2.5} /></button
      >
    </div>
  {/if}

  {#if showNoPkWarning}
    <div class="no-pk-warning-bar" role="alert">
      <WarningIcon width={13} height={13} />
      <span class="no-pk-warning-text">
        This table has no primary key. Edits are matched by all column values — avoid editing tables
        with duplicate rows.
      </span>
      <button class="no-pk-warning-btn" onclick={dismissNoPkWarning}>OK</button>
      <button class="no-pk-warning-btn" onclick={dismissNoPkWarningForever}>Don't show again</button
      >
    </div>
  {/if}

  <div class="content">
    {#if isLoading}
      <div class="loading">
        <Loader />
      </div>
    {:else if error !== null}
      <div class="error-box" role="alert">
        <div class="error-header">
          <span class="error-label">Error</span>
          <button
            class="error-copy"
            onclick={() =>
              navigator.clipboard
                .writeText(error!)
                .then(() => toast.addToast('Copied', 'success', 1500))}
            aria-label="Copy error message"
            title="Copy error"
          >
            <CopyIcon width={12} height={12} />
          </button>
        </div>
        <span class="error-message">{error}</span>
      </div>
    {:else if result !== null}
      {#key tableKey}
        <DataTable
          bind:this={dataTableRef}
          columns={tableColumns}
          rows={result.rows}
          totalRows={result.totalRows}
          searchTerm={localSearchTerm || undefined}
          highlightEnabled={settings.settings.localSearchHighlight}
          rowOffset={(page - 1) * PAGE_SIZE}
          pageSize={PAGE_SIZE}
          bind:pageIndex={dtPageIndex}
          onSort={handleSort}
          initialSortColumn={sortColumn}
          initialSortDir={sortColumn ? sortDirection : 'none'}
          initialScrollLeft={dtScrollLeft}
          onScrollChange={(scrollLeft) => {
            dtScrollLeft = scrollLeft;
          }}
          editable={!connectionReadOnly}
          {hiddenColumns}
          {addRowTrigger}
          onAddRow={() => addRowTrigger++}
          onChangePending={handleChangePending}
          onDeleteRowsPending={handleDeleteRowsPending}
          onCellSelect={handleCellSelect}
          onRowSelect={handleRowSelect}
          onDeselect={() => cellSelectionStore.set(null)}
          onPageInfo={handleDtPageInfo}
          onForeignKeyClick={foreignKeys.length > 0 ||
          vrStore.hasAnyForTable(connectionId, database, table) ||
          vrStore.polymorphicRelations.some(
            (r) => r.connectionId === connectionId && r.database === database && r.table === table,
          )
            ? handleForeignKeyClick
            : undefined}
          onForeignKeyQuickView={foreignKeys.length > 0 ||
          vrStore.hasAnyForTable(connectionId, database, table) ||
          vrStore.polymorphicRelations.some(
            (r) => r.connectionId === connectionId && r.database === database && r.table === table,
          )
            ? handleForeignKeyQuickView
            : undefined}
          {isForeignKeyNavigable}
          onConnectColumn={(colName) => {
            connectColumnName = colName;
          }}
          onConnectPolymorphic={(colName) => {
            connectPolymorphicColumnName = colName;
          }}
          onEditPolymorphic={(colName) => {
            editPolymorphicRelation = vrStore.findPolymorphicForColumn(
              connectionId,
              database,
              table,
              colName,
            );
          }}
          hasPolymorphicRelation={(colName) =>
            vrStore.findPolymorphicForColumn(connectionId, database, table, colName) !== null}
          {initialColWidths}
          {initialColumnOrder}
          onColWidthsChange={(widths) =>
            saveColPrefs(connectionId, database, table, { colWidths: widths })}
          onColumnOrderChange={(order) => {
            currentColumnOrder = order;
            saveColPrefs(connectionId, database, table, { columnOrder: order });
          }}
          {columnOrderOverride}
          initialPendingChanges={pendingChanges.size > 0 ? pendingChanges : undefined}
          initialOriginalRows={originalRows.size > 0 ? originalRows : undefined}
          initialDeletedRows={pendingDeletedRows.size > 0 ? pendingDeletedRows : undefined}
          {connectionId}
          {database}
          tableName={table}
          {columnRenames}
          onRenameColumn={handleRenameColumn}
          onQuickFilter={handleQuickFilter}
          onHideColumn={toggleColumn}
        />
      {/key}
    {:else}
      <div class="loading">
        <span class="loading-text">No data.</span>
      </div>
    {/if}
  </div>

  {#if showColumnPicker && currentColumns.length > 0}
    <div use:portal class="picker-positioner" style="top: {pickerTop}px; left: {pickerLeft}px;">
      <ColumnPicker
        columns={currentColumns}
        {hiddenColumns}
        columnOrder={currentColumnOrder.length > 0
          ? currentColumnOrder
          : currentColumns.map((c) => c.name)}
        onToggle={toggleColumn}
        onClose={() => (showColumnPicker = false)}
        onReorder={(order) => {
          currentColumnOrder = order;
          columnOrderOverride = [...order];
          saveColPrefs(connectionId, database, table, { columnOrder: order });
        }}
        onReset={() => {
          hiddenColumns = new Set();
          columnRenames = {};
          const dbOrder = currentColumns.map((c) => c.name);
          currentColumnOrder = dbOrder;
          columnOrderOverride = [...dbOrder];
          saveColPrefs(connectionId, database, table, {
            hiddenColumns: [],
            columnOrder: [],
            columnRenames: {},
          });
        }}
        {columnRenames}
        onRename={handleRenameColumn}
      />
    </div>
  {/if}

  {#if showFilterEditor}
    <div
      use:portal
      class="filter-positioner"
      style="top: {filterEditorTop}px; left: {filterEditorLeft}px;"
    >
      <FilterEditor
        columns={currentColumns}
        value={filterEditorState}
        dialectInfo={dialect ?? defaultDialectInfo}
        tableName={table}
        schemaName={database}
        initialMode={filterEditorInitialMode}
        onApply={(newState) => {
          filterEditorState = newState;
          page = 1;
          load();
        }}
        onClose={() => (showFilterEditor = false)}
      />
    </div>
  {/if}
</div>

{#if showCsvImport}
  <CsvImportModal
    {connectionId}
    source={importSource}
    onclose={() => (showCsvImport = false)}
    onimported={(count) => {
      showCsvImport = false;
      load();
      toast.addToast(`Imported ${count} row${count !== 1 ? 's' : ''}`, 'success', 3000);
    }}
  />
{/if}

{#if showSqlImport}
  <SqlImportModal
    {connectionId}
    source={importSource}
    onclose={() => (showSqlImport = false)}
    onimported={(count) => {
      toast.addToast(`Executed ${count} statement${count !== 1 ? 's' : ''}`, 'success', 3000);
    }}
  />
{/if}

{#if showPkFilterModal}
  <PkFilterModal
    pkColumnNames={currentColumns.filter((c) => c.isPrimaryKey).map((c) => c.name)}
    onclose={() => (showPkFilterModal = false)}
    onapply={applyPkFilter}
  />
{/if}

{#if showGoToColumnModal}
  <GoToColumnModal
    columns={currentColumns.map((c) => ({
      name: c.name,
      dataType: c.dataType,
      hidden: hiddenColumns.has(c.name),
    }))}
    onclose={() => (showGoToColumnModal = false)}
    onapply={goToColumn}
  />
{/if}

{#if showGoToRowModal}
  <GoToRowModal
    totalRows={result?.totalRows}
    onclose={() => (showGoToRowModal = false)}
    onapply={goToAbsoluteRow}
  />
{/if}

{#if connectColumnName !== null}
  <VirtualRelationModal
    from={{ connectionId, database, table, column: connectColumnName }}
    onClose={() => (connectColumnName = null)}
  />
{/if}

{#if connectPolymorphicColumnName !== null}
  <PolymorphicVirtualRelationModal
    {connectionId}
    {database}
    {table}
    initialColumn={connectPolymorphicColumnName}
    onClose={() => (connectPolymorphicColumnName = null)}
  />
{/if}

{#if editPolymorphicRelation !== null}
  <PolymorphicVirtualRelationModal
    connectionId={editPolymorphicRelation.connectionId}
    database={editPolymorphicRelation.database}
    table={editPolymorphicRelation.table}
    editRelation={editPolymorphicRelation}
    onClose={() => (editPolymorphicRelation = null)}
  />
{/if}

{#if showDeleteConfirm}
  <Modal label="Confirm deletion" onbackdropclick={() => (showDeleteConfirm = false)}>
    <div class="delete-confirm-card">
      <div class="delete-confirm-title">Confirm deletion</div>
      <div class="delete-confirm-body">
        <p class="delete-confirm-message">
          This save will permanently delete {pendingDeletedRows.size} row{pendingDeletedRows.size !==
          1
            ? 's'
            : ''}. This cannot be undone.
        </p>
        <div class="delete-confirm-dont-show">
          <Checkbox
            size="sm"
            onchange={async (c) => {
              if (c) await settings.set('confirmBeforeDelete', false);
            }}
          />
          <span>Don't show this again</span>
        </div>
      </div>
      <div class="delete-confirm-footer">
        <button class="dc-btn" onclick={() => (showDeleteConfirm = false)}>Cancel</button>
        <button
          class="dc-btn dc-btn--danger"
          onclick={() => {
            showDeleteConfirm = false;
            saveChanges();
          }}
        >
          Delete {pendingDeletedRows.size} row{pendingDeletedRows.size !== 1 ? 's' : ''}
        </button>
      </div>
    </div>
  </Modal>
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

{#if showSqlPreview}
  <SqlPreviewModal
    statements={buildPreviewStatements()}
    onrun={() => {
      showSqlPreview = false;
      saveChanges();
    }}
    oncancel={() => {
      showSqlPreview = false;
    }}
    ondiscard={() => {
      showSqlPreview = false;
      discardChanges();
    }}
    onopeneditor={() => {
      const sql = buildPreviewStatements().join('\n\n');
      showSqlPreview = false;
      panelStore.openInFocused({ kind: 'query_editor', connectionId, database, initialSql: sql });
    }}
  />
{/if}

<style>
  .delete-confirm-card {
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    width: 380px;
    max-width: 92vw;
    overflow: hidden;
    animation: modal-in 140ms ease both;
  }

  @keyframes modal-in {
    from {
      opacity: 0;
      transform: scale(0.96) translateY(-6px);
    }
    to {
      opacity: 1;
      transform: scale(1) translateY(0);
    }
  }

  .delete-confirm-title {
    padding: var(--spacing-4) var(--spacing-4) var(--spacing-3);
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
    border-bottom: 1px solid var(--color-border);
  }

  .delete-confirm-body {
    padding: var(--spacing-4);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-3);
  }

  .delete-confirm-message {
    margin: 0;
    font-size: var(--font-size-sm);
    color: var(--color-text-secondary);
    line-height: var(--line-height-normal);
  }

  .delete-confirm-dont-show {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    user-select: none;
  }

  .delete-confirm-footer {
    padding: var(--spacing-3) var(--spacing-4);
    border-top: 1px solid var(--color-border);
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    justify-content: flex-end;
  }

  .dc-btn {
    height: 28px;
    padding: 0 14px;
    border-radius: var(--radius-md);
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    cursor: pointer;
    border: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
    color: var(--color-text-secondary);
    transition: all var(--transition-fast);
    white-space: nowrap;
    font-family: var(--font-family-ui);
  }

  .dc-btn:hover {
    border-color: var(--color-border-strong);
    color: var(--color-text-primary);
    background: var(--color-bg-hover);
  }

  .dc-btn--danger {
    background: var(--color-danger, #ef4444);
    border-color: var(--color-danger, #ef4444);
    color: white;
  }

  .dc-btn--danger:hover {
    opacity: 0.88;
    border-color: var(--color-danger, #ef4444);
    background: var(--color-danger, #ef4444);
    color: white;
  }

  .table-browser {
    position: relative;
    display: flex;
    flex-direction: column;
    width: 100%;
    height: 100%;
    overflow: hidden;
  }

  .toolbar {
    flex-shrink: 0;
    min-height: var(--toolbar-height);
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-1) var(--spacing-3);
    border-bottom: 1px solid var(--color-border);
    overflow: visible;
    position: relative;
    z-index: 10;
  }

  .table-name {
    display: flex;
    align-items: center;
    gap: 0;
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    flex-shrink: 0;
    max-width: calc(100% - calc(28px + var(--spacing-2)));
    overflow: hidden;
    cursor: pointer;
    -webkit-user-select: none;
    user-select: none;
  }

  .db-name {
    color: var(--color-text-muted);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-family-mono);
  }

  .separator {
    color: var(--color-text-muted);
    margin: 0 1px;
    flex-shrink: 0;
    font-family: var(--font-family-mono);
  }

  .tbl-name {
    color: var(--color-text-primary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-family: var(--font-family-mono);
  }

  .toolbar-right {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: var(--spacing-2);
    margin-left: auto;
  }

  .row-range {
    font-size: 11.5px;
    color: var(--color-text-secondary);
    font-family: var(--font-family-mono);
    flex-shrink: 0;
    white-space: nowrap;
  }

  .page-nav-group {
    display: flex;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    overflow: hidden;
    flex-shrink: 0;
  }

  .page-nav-btn {
    display: grid;
    place-items: center;
    width: 28px;
    height: 28px;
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

  .toolbar-btn {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    height: calc(var(--toolbar-height) - var(--spacing-2) * 2);
    padding: 0 var(--spacing-2);
    background: var(--color-bg-tertiary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-ui);
    color: var(--color-text-secondary);
    cursor: pointer;
    white-space: nowrap;
    flex-shrink: 0;
    transition:
      background var(--transition-fast),
      color var(--transition-fast),
      border-color var(--transition-fast);
  }

  .toolbar-btn:hover:not(:disabled) {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .toolbar-btn:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .save-split-btn {
    display: flex;
    align-items: stretch;
    flex-shrink: 0;
  }

  .save-split-main {
    border-top-right-radius: 0;
    border-bottom-right-radius: 0;
    border-right: none;
  }

  .save-split-arrow {
    border-top-left-radius: 0;
    border-bottom-left-radius: 0;
    padding: 0 6px;
    border-left-color: var(--color-accent);
  }

  .save-btn {
    background: var(--color-accent-subtle);
    border-color: var(--color-accent);
    color: var(--color-accent);
    font-weight: var(--font-weight-medium);
  }

  .save-btn:hover:not(:disabled) {
    background: var(--color-accent);
    color: var(--color-text-on-accent);
  }

  .discard-btn {
    color: var(--color-danger);
    border-color: var(--color-danger);
    background: var(--color-danger-subtle);
  }

  .discard-btn:hover:not(:disabled) {
    background: var(--color-danger);
    color: var(--color-text-on-accent);
  }

  .badge {
    font-size: 10px;
    padding: 1px var(--spacing-1);
    background: var(--color-accent);
    color: var(--color-text-on-accent);
    border-radius: var(--radius-sm);
    font-variant-numeric: tabular-nums;
  }

  .refresh-button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: var(--spacing-1);
    min-width: 28px;
    width: 28px;
    height: 28px;
    padding: 0;
    background: var(--color-bg-tertiary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-lg);
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
    flex-shrink: 0;
  }

  .refresh-button--labeled {
    width: auto;
    padding: 0 var(--spacing-2);
  }

  .refresh-button:hover:not(:disabled) {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .refresh-button:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .refresh-button.filter-active {
    border-color: var(--color-accent);
    color: var(--color-accent);
    background: var(--color-accent-subtle);
  }

  /* ── Filter summary bar ─────────────────────────────────────────────────── */

  .filter-summary-bar {
    flex-shrink: 0;
    display: flex;
    flex-direction: row;
    align-items: stretch;
    background: var(--color-bg-secondary);
    border-bottom: 1px solid var(--color-border);
    width: 100%;
  }

  .fsb-content {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: flex-start;
    gap: 4px;
    padding: var(--spacing-1) var(--spacing-3);
    cursor: pointer;
    text-align: left;
    border: none;
    background: transparent;
    font-family: inherit;
    transition: background var(--transition-fast);
    min-width: 0;
  }

  .fsb-content:hover {
    background: var(--color-bg-hover);
  }

  .fsb-clear {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 0 var(--spacing-3);
    border: none;
    border-left: 1px solid var(--color-border);
    background: transparent;
    color: var(--color-text-secondary);
    cursor: pointer;
    font-size: var(--font-size-base);
    line-height: 1;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .fsb-clear:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .fsb-group {
    display: contents;
  }

  .fsb-group-wrapper {
    display: flex;
    align-items: flex-start;
    gap: var(--spacing-1);
    width: 100%;
  }

  .fsb-group-wrapper > .fsb-kw {
    line-height: 1.5;
  }

  .fsb-group--bordered {
    display: grid;
    grid-template-columns: min-content 1fr;
    align-items: baseline;
    column-gap: var(--spacing-1);
    flex: 1;
    min-width: 0;
    border-left: 2px solid var(--color-accent);
    padding-left: var(--spacing-2);
  }

  .fsb-group--bordered .fsb-line {
    display: contents;
  }

  .fsb-group--bordered .fsb-line .fsb-kw {
    min-width: unset;
  }

  .fsb-line {
    display: flex;
    align-items: baseline;
    gap: var(--spacing-2);
    line-height: 1.5;
  }

  .fsb-kw {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    font-family: var(--font-family-mono);
    color: var(--color-accent);
    min-width: 3.5em;
    flex-shrink: 0;
    text-align: right;
  }

  .fsb-text {
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    color: var(--color-text-primary);
    white-space: pre-wrap;
    word-break: break-all;
  }

  /* ── Save error bar ──────────────────────────────────────────────────────── */

  .save-error-bar {
    flex-shrink: 0;
    display: flex;
    align-items: baseline;
    gap: var(--spacing-2);
    padding: var(--spacing-2) var(--spacing-3);
    background: var(--color-danger-subtle);
    border-bottom: 1px solid var(--color-danger);
    font-size: var(--font-size-xs);
  }

  .save-error-label {
    font-weight: var(--font-weight-semibold);
    color: var(--color-danger);
    flex-shrink: 0;
  }

  .save-error-message {
    color: var(--color-danger);
    font-family: var(--font-family-mono);
    flex: 1;
    white-space: pre-wrap;
    word-break: break-word;
    -webkit-user-select: text;
    user-select: text;
  }

  .save-error-copy {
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

  .save-error-copy:hover {
    opacity: 1;
    background: color-mix(in srgb, var(--color-danger) 15%, transparent);
  }

  .save-error-fk-nav {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px var(--spacing-2);
    background: color-mix(in srgb, var(--color-danger) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--color-danger) 40%, transparent);
    color: var(--color-danger);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    cursor: pointer;
    border-radius: var(--radius-sm);
    transition:
      background var(--transition-fast),
      border-color var(--transition-fast);
  }

  .save-error-fk-nav:hover {
    background: color-mix(in srgb, var(--color-danger) 22%, transparent);
    border-color: var(--color-danger);
  }

  .save-error-close {
    flex-shrink: 0;
    padding: 0 var(--spacing-1);
    background: transparent;
    border: none;
    font-size: var(--font-size-xs);
    color: var(--color-danger);
    cursor: pointer;
    border-radius: var(--radius-sm);
    transition: background var(--transition-fast);
  }

  .save-error-close:hover {
    background: color-mix(in srgb, var(--color-danger) 15%, transparent);
  }

  /* ── No-PK warning bar ──────────────────────────────────────────────────── */

  .no-pk-warning-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-1) var(--spacing-3);
    background: color-mix(in srgb, var(--color-warning, #f59e0b) 12%, transparent);
    border-bottom: 1px solid color-mix(in srgb, var(--color-warning, #f59e0b) 40%, transparent);
    font-size: var(--font-size-xs);
    color: color-mix(in srgb, var(--color-warning, #f59e0b) 80%, var(--color-text-primary));
  }

  .no-pk-warning-bar :global(svg) {
    flex-shrink: 0;
    color: var(--color-warning, #f59e0b);
  }

  .no-pk-warning-text {
    flex: 1;
    font-family: var(--font-family-ui);
  }

  .no-pk-warning-btn {
    flex-shrink: 0;
    padding: 2px var(--spacing-2);
    background: transparent;
    border: 1px solid color-mix(in srgb, var(--color-warning, #f59e0b) 50%, transparent);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-ui);
    color: inherit;
    cursor: pointer;
    white-space: nowrap;
    transition: background var(--transition-fast);
  }

  .no-pk-warning-btn:hover {
    background: color-mix(in srgb, var(--color-warning, #f59e0b) 20%, transparent);
  }

  /* ── Content area ────────────────────────────────────────────────────────── */

  .content {
    flex: 1;
    overflow: hidden;
    display: flex;
    flex-direction: column;
  }

  .loading {
    flex: 1;
    display: flex;
    align-items: center;
    justify-content: center;
  }

  .refreshing-indicator {
    display: flex;
    align-items: center;
    color: var(--color-text-muted);
    opacity: 0.7;
  }

  :global(.spin) {
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  .loading-text {
    color: var(--color-text-muted);
    font-size: var(--font-size-sm);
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

  /* ── Column picker positioner ────────────────────────────────────────────── */

  :global(.picker-positioner),
  :global(.filter-positioner),
  :global(.export-positioner) {
    position: fixed;
    z-index: 1000;
  }

  /* ── Export ─────────────────────────────────────────────────────────────── */

  .export-dropdown {
    position: relative;
    flex-shrink: 0;
  }

  .export-menu {
    background: var(--color-bg-overlay);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-overlay);
    min-width: 210px;
    padding: var(--spacing-1) 0;
  }

  .export-menu-title {
    padding: var(--spacing-1) var(--spacing-2);
    font-size: 0.7rem;
    font-weight: 600;
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--color-text-muted);
    border-bottom: 1px solid var(--color-border);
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
    font-family: var(--font-family-ui);
  }

  .export-menu-item:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .actions-menu {
    min-width: 240px;
    position: relative;
    z-index: 300;
  }

  .export-menu-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    width: 100%;
    padding: var(--spacing-2) var(--spacing-3);
    background: transparent;
    border: none;
    font-size: var(--font-size-xs);
    color: var(--color-text-secondary);
    cursor: pointer;
    border-radius: 0;
    text-align: left;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
    font-family: var(--font-family-ui);
  }

  .export-menu-row kbd {
    margin-left: auto;
    font-size: 10px;
    color: var(--color-text-muted);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    padding: 1px 5px;
    font-family: var(--font-family-ui);
  }

  .export-menu-row:hover:not(:disabled) {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .export-menu-row:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  .actions-menu-badge {
    margin-left: auto;
    font-size: 10px;
    padding: 1px 6px;
    border-radius: var(--radius-sm);
    background: var(--color-bg-tertiary, var(--color-bg-hover));
    color: var(--color-text-muted);
    font-weight: var(--font-weight-medium);
  }

  .live-dot-slot {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 14px;
    height: 14px;
    flex-shrink: 0;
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

  .actions-menu-divider {
    height: 1px;
    background: var(--color-border);
    margin: var(--spacing-1) 0;
  }

  .export-backdrop {
    position: fixed;
    inset: 0;
    z-index: 299;
  }

  .table-name-export-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-1) var(--spacing-3);
    background: var(--color-bg-secondary);
    border-bottom: 1px solid var(--color-border);
    font-size: var(--font-size-xs);
  }

  .table-name-label {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    white-space: nowrap;
    flex-shrink: 0;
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
    width: 180px;
    transition: border-color var(--transition-fast);
  }

  .table-name-input:focus {
    border-color: var(--color-accent);
  }

  /* ── Local search bar ────────────────────────────────────────────────────── */

  .local-search-bar {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-1) var(--spacing-3);
    background: var(--color-bg-secondary);
    border-bottom: 1px solid var(--color-border);
    color: var(--color-text-muted);
  }

  .local-search-input {
    flex: 1;
    padding: var(--spacing-1) var(--spacing-2);
    background: var(--color-bg-primary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-ui);
    color: var(--color-text-primary);
    outline: none;
    min-width: 0;
    transition: border-color var(--transition-fast);
  }

  .local-search-input:focus {
    border-color: var(--color-accent);
  }

  .local-search-count {
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    color: var(--color-text-muted);
    white-space: nowrap;
    flex-shrink: 0;
  }

  .local-search-highlight-toggle,
  .local-search-close {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 22px;
    padding: 0;
    background: transparent;
    border: none;
    color: var(--color-text-muted);
    cursor: pointer;
    border-radius: var(--radius-sm);
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .local-search-highlight-toggle:hover,
  .local-search-close:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .local-search-highlight-toggle.active {
    color: var(--color-accent);
  }
</style>
