// Table data fetching, shared between TableBrowser.svelte's own load() and the
// live-view poller (src/lib/stores/liveView.svelte.ts), which fetches on a timer
// without a mounted TableBrowser instance.
import { executeQuery, executeSelection } from '$lib/tauri/query';
import { listColumns, listIndexes, listForeignKeys } from '$lib/tauri/schema';
import {
  buildWhereClause,
  filterStateIsActive,
  type FilterEditorState,
} from '$lib/components/table/FilterEditor.svelte';
import { qi as dialectQi, castToText as dialectCastToText, defaultDialectInfo } from '$lib/utils/dialect';
import { useVirtualRelations } from '$lib/stores/virtualRelations.svelte';
import { tableSchemaCache, tableDataCache } from '$lib/stores/tableDataCache';
import type { DialectInfo, QueryResult, ColumnInfo, IndexInfo, ForeignKeyInfo } from '$lib/types';

export interface OrderBy {
  column: string;
  direction: 'asc' | 'desc';
}

export interface TableSnapshotParams {
  connectionId: string;
  database: string;
  table: string;
  instanceDb?: string | null;
  dialect: DialectInfo | undefined;
  filterEditorState: FilterEditorState;
  searchTerm: string;
  orderBy?: OrderBy | null;
  page: number;
  pageSize: number;
  previousTotalRows?: number | null;
  previousUnfilteredTotal?: number | null;
  /** Always run the total-row-count query, even without an active filter. Used by live polling for row-delta toasts. */
  forceCount?: boolean;
}

export interface TableSnapshot {
  result: QueryResult | null;
  error: string | null;
  unfilteredTotal: number | null;
  foreignKeys: ForeignKeyInfo[];
  /**
   * False when the column metadata couldn't be loaded, so primary-key, type and
   * foreign-key flags on `result.columns` are unknown rather than "none".
   */
  schemaLoaded: boolean;
}

function quoteIdentifierFor(name: string, dialect: DialectInfo | undefined): string {
  return dialect ? dialectQi(name, dialect) : `\`${name.replace(/`/g, '``')}\``;
}

function buildSearchWhereFor(
  term: string,
  columns: ColumnInfo[],
  dialect: DialectInfo | undefined,
): string {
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
        const cast = dialectCastToText(quoteIdentifierFor(c.name, dialect), dialect ?? defaultDialectInfo);
        return `${cast} ${op} ${pattern}`;
      })
      .join(' OR ') +
    ')'
  );
}

/** Mirrors TableBrowser.svelte's local buildSql(), taking its reactive inputs as plain params. */
export function buildTableSnapshotSql(params: {
  table: string;
  database: string;
  dialect: DialectInfo | undefined;
  filterEditorState: FilterEditorState;
  searchTerm: string;
  knownColumns: ColumnInfo[];
  orderBy?: OrderBy | null;
}): string {
  const { table, database, dialect, filterEditorState, searchTerm, knownColumns, orderBy } = params;
  const quoteIdentifier = (name: string) => quoteIdentifierFor(name, dialect);
  const quotedTable = quoteIdentifier(table);
  const tblTarget = dialect?.usesSchema ? `${quoteIdentifier(database)}.${quotedTable}` : quotedTable;
  let base = `SELECT * FROM ${tblTarget}`;
  const conditions: string[] = [];
  const filterWhere = buildWhereClause(filterEditorState, quoteIdentifier);
  if (filterWhere) conditions.push(filterWhere);
  const searchTrimmed = searchTerm.trim();
  if (searchTrimmed) {
    const searchWhere = buildSearchWhereFor(searchTrimmed, knownColumns, dialect);
    if (searchWhere) conditions.push(searchWhere);
  }
  if (conditions.length > 0) base += ` WHERE ${conditions.join(' AND ')}`;
  if (orderBy) {
    base += ` ORDER BY ${quoteIdentifier(orderBy.column)} ${orderBy.direction === 'desc' ? 'DESC' : 'ASC'}`;
  }
  return base;
}

/**
 * Fetches one page of table data plus schema/count, writing the result into
 * tableSchemaCache/tableDataCache. Callable with no mounted component.
 */
export async function fetchTableSnapshot(params: TableSnapshotParams): Promise<TableSnapshot> {
  const {
    connectionId,
    database,
    table,
    instanceDb,
    dialect,
    filterEditorState,
    searchTerm,
    orderBy = null,
    page,
    pageSize,
    previousTotalRows = null,
    previousUnfilteredTotal = null,
    forceCount = false,
  } = params;

  const quoteIdentifier = (name: string) => quoteIdentifierFor(name, dialect);
  const filterActive = filterStateIsActive(filterEditorState);
  const countTarget = dialect?.usesSchema
    ? `${quoteIdentifier(database)}.${quoteIdentifier(table)}`
    : quoteIdentifier(table);
  const countSql = `SELECT COUNT(*) FROM ${countTarget}`;

  const schemaKey = `${connectionId}:${database}:${table}`;
  const fetchFreshSchema = () =>
    Promise.all([
      listColumns(connectionId, database, table, instanceDb).catch((err): ColumnInfo[] => {
        console.warn('[tableSnapshot] listColumns failed', schemaKey, err);
        return [];
      }),
      listIndexes(connectionId, database, table, instanceDb).catch((): IndexInfo[] => []),
      listForeignKeys(connectionId, database, table, instanceDb).catch((): ForeignKeyInfo[] => []),
    ]).then(([columns, indexes, fks]) => {
      const schema = { columns, indexes, foreignKeys: fks };
      // Don't cache a failed (empty) column lookup: it would mark every column
      // as "not a primary key" for the rest of the session, while the Structure
      // tab (which looks the columns up itself) still shows the real key.
      if (columns.length > 0) tableSchemaCache.set(schemaKey, schema);
      return schema;
    });

  const cachedSchema = tableSchemaCache.get(schemaKey);
  const schemaPromise = cachedSchema ? Promise.resolve(cachedSchema) : fetchFreshSchema();

  const knownColumns = cachedSchema?.columns ?? [];
  const sql = buildTableSnapshotSql({
    table,
    database,
    dialect,
    filterEditorState,
    searchTerm,
    knownColumns,
    orderBy,
  });

  let [queryResult, schema, countResult] = await Promise.all([
    executeQuery(connectionId, sql, page, pageSize, database, instanceDb),
    schemaPromise,
    filterActive || forceCount
      ? executeSelection(connectionId, countSql, database, instanceDb)
      : Promise.resolve(null),
  ]);

  // A cached column list can go stale if the table's DDL changed outside this session
  // (e.g. a column was dropped). Refresh the schema once and retry rather than surfacing
  // a confusing "unknown column" error for a column the user never asked about.
  if (queryResult.error && /unknown column/i.test(queryResult.error) && cachedSchema) {
    tableSchemaCache.delete(schemaKey);
    schema = await fetchFreshSchema();
    const retrySql = buildTableSnapshotSql({
      table,
      database,
      dialect,
      filterEditorState,
      searchTerm,
      knownColumns: schema.columns,
      orderBy,
    });
    queryResult = await executeQuery(connectionId, retrySql, page, pageSize, database, instanceDb);
  }

  const { columns: schemaColumns, indexes, foreignKeys: fks } = schema;

  let unfilteredTotal = previousUnfilteredTotal;
  if (countResult && !countResult.error) {
    const raw = countResult.rows[0]?.[0];
    unfilteredTotal = raw !== null && raw !== undefined ? Number(raw) : null;
  } else if (!filterActive && !forceCount) {
    unfilteredTotal = null;
  }

  const schemaLoaded = schemaColumns.length > 0;

  if (queryResult.error) {
    return {
      result: null,
      error: queryResult.error,
      unfilteredTotal,
      foreignKeys: fks,
      schemaLoaded,
    };
  }

  if (schemaLoaded) {
    const vrStore = useVirtualRelations();
    const schemaMap = new Map(schemaColumns.map((c) => [c.name, c]));
    // Result column names can differ in case from information_schema's (e.g.
    // lower_case_table_names / case-folding drivers), so fall back to a
    // case-insensitive match rather than treating the column as unknown.
    const schemaMapLower = new Map(schemaColumns.map((c) => [c.name.toLowerCase(), c]));
    const uniqueColNames = new Set(
      indexes.filter((idx) => idx.unique).flatMap((idx) => idx.columns),
    );
    queryResult.columns = queryResult.columns.map((col) => {
      const s = schemaMap.get(col.name) ?? schemaMapLower.get(col.name.toLowerCase());
      return {
        ...col,
        dataType: s?.dataType ?? col.dataType,
        nullable: s ? s.nullable : col.nullable,
        isPrimaryKey: s?.isPrimaryKey ?? false,
        isForeignKey:
          (s?.isForeignKey ?? false) ||
          vrStore.hasForwardFrom(connectionId, database, table, col.name) ||
          vrStore.hasPolymorphicValueColumn(connectionId, database, table, col.name),
        defaultValue: s?.defaultValue ?? null,
        isAutoIncrement: s?.isAutoIncrement ?? false,
        isUnique: uniqueColNames.has(col.name),
      };
    });
  }

  const displayResult: QueryResult =
    queryResult.totalRows === null && previousTotalRows !== null
      ? { ...queryResult, totalRows: previousTotalRows }
      : queryResult;

  // Only cache data whose column flags are known, so revisiting the tab refetches.
  if (schemaLoaded) {
    tableDataCache.set(`${connectionId}:${database}:${table}`, {
      result: displayResult,
      unfilteredTotal,
      foreignKeys: fks,
    });
  }

  return { result: displayResult, error: null, unfilteredTotal, foreignKeys: fks, schemaLoaded };
}
