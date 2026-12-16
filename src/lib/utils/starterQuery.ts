/** Starter SQL for a new query editor opened from a table. */
import type { DialectInfo } from '$lib/types';
import { qi, tableRef } from '$lib/utils/dialect';

export const STARTER_QUERY_ROW_LIMIT = 100;

export interface StarterQueryParams {
  database: string;
  table: string;
  dialect: DialectInfo;
  /** WHERE conditions already rendered as SQL (e.g. the table view's filters); blanks are skipped. */
  conditions?: string[];
  orderBy?: { column: string; direction: 'asc' | 'desc' } | null;
  limit?: number;
}

/** True when `sql` is one parenthesised expression, e.g. `(a OR b)` but not `(a) OR (b)`. */
function isWrappedInParens(sql: string): boolean {
  if (!sql.startsWith('(') || !sql.endsWith(')')) return false;
  let depth = 0;
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0 && i < sql.length - 1) return false;
    }
  }
  return depth === 0;
}

/**
 * Builds `SELECT * FROM <table> [WHERE …] [ORDER BY …] <row limit>;` using the
 * dialect's identifier quoting and row-limit syntax (TOP for SQL Server,
 * FETCH FIRST for Oracle, LIMIT otherwise).
 */
export function buildStarterQuery({
  database,
  table,
  dialect,
  conditions = [],
  orderBy = null,
  limit = STARTER_QUERY_ROW_LIMIT,
}: StarterQueryParams): string {
  const active = conditions.map((c) => c.trim()).filter((c) => c !== '');
  const top = dialect.selectTop ? `TOP ${limit} ` : '';
  const lines = [`SELECT ${top}*`, `FROM ${tableRef(database, table, dialect)}`];
  if (active.length === 1) {
    lines.push(`WHERE ${active[0]}`);
  } else if (active.length > 1) {
    const parts = active.map((c) => (isWrappedInParens(c) ? c : `(${c})`));
    lines.push(`WHERE ${parts[0]}`, ...parts.slice(1).map((c) => `  AND ${c}`));
  }
  if (orderBy) {
    lines.push(
      `ORDER BY ${qi(orderBy.column, dialect)} ${orderBy.direction === 'desc' ? 'DESC' : 'ASC'}`,
    );
  }
  if (!dialect.selectTop) {
    lines.push(
      dialect.displayName === 'Oracle' ? `FETCH FIRST ${limit} ROWS ONLY` : `LIMIT ${limit}`,
    );
  }
  return `${lines.join('\n')};`;
}
