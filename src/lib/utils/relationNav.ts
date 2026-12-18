/** Following a relation target: open it in a tab, or fetch the row for quick view. */
import type { QuickViewData } from '$lib/components/table/DataTable.svelte';
import { useConnections } from '$lib/stores/connections.svelte';
import { usePanels } from '$lib/stores/panels.svelte';
import { executeQuery } from '$lib/tauri/query';
import type { DialectInfo } from '$lib/types';
import { defaultDialectInfo, formatSqlValue, qi, tableRef } from '$lib/utils/dialect';
import type { RelationTarget } from '$lib/utils/relationTargets';

type CellValue = string | number | boolean | null;

function literal(value: CellValue, dialect: DialectInfo): string {
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return formatSqlValue(value, dialect);
}

async function targetDialect(target: RelationTarget): Promise<DialectInfo> {
  const connections = useConnections();
  if (!connections.isActive(target.connectionId)) await connections.connect(target.connectionId);
  return connections.getById(target.connectionId)?.dialectInfo ?? defaultDialectInfo;
}

/** Open the target table filtered to the referenced row(s). */
export async function openRelationTarget(target: RelationTarget, value: CellValue): Promise<void> {
  const dialect = await targetDialect(target);
  usePanels().openInFocused({
    kind: 'table_browser',
    connectionId: target.connectionId,
    database: target.database,
    table: target.table,
    initialFilter: `${qi(target.column, dialect)} = ${literal(value, dialect)}`,
  });
}

/**
 * Fetch the referenced row for the quick-view popover. `instanceDb` is only used
 * when the target is on the source connection (it names the source's database).
 */
export async function fetchRelationQuickView(
  target: RelationTarget,
  value: CellValue,
  source: { connectionId: string; instanceDb?: string | null },
): Promise<QuickViewData | null> {
  try {
    const dialect = await targetDialect(target);
    const sql = `SELECT * FROM ${tableRef(target.database, target.table, dialect)} WHERE ${qi(
      target.column,
      dialect,
    )} = ${literal(value, dialect)}`;
    const sameConnection = target.connectionId === source.connectionId;
    const result = await executeQuery(
      target.connectionId,
      sql,
      1,
      1,
      target.database,
      sameConnection ? source.instanceDb : null,
    );
    if (result.error) return null;
    return {
      tableName: target.table,
      refColumn: target.column,
      refValue: value,
      columns: result.columns,
      row: result.rows[0] ?? null,
    };
  } catch {
    return null;
  }
}
