/** Typed wrappers around the Tauri `export::*` commands. */
import { invoke } from '@tauri-apps/api/core';

export type ExportFormat = 'csv' | 'json' | 'sql_insert' | 'sql_in_clause' | 'tab_separated';

export async function exportResultToClipboard(
  rows: unknown[][],
  columns: string[],
  format: ExportFormat,
  tableName?: string,
  connectionId?: string,
): Promise<void> {
  return invoke<void>('export_result_to_clipboard', {
    rows,
    columns,
    format,
    tableName,
    connectionId,
  });
}

export async function exportResultToFile(
  rows: unknown[][],
  columns: string[],
  format: ExportFormat,
  filePath: string,
  tableName?: string,
  connectionId?: string,
): Promise<void> {
  return invoke<void>('export_result_to_file', {
    rows,
    columns,
    format,
    filePath,
    tableName,
    connectionId,
  });
}

export interface SqlDumpOptions {
  /** Tables (and views) to dump; empty means all. */
  tables: string[];
  structure: boolean;
  data: boolean;
  dropExisting: boolean;
  backslashEscapes: boolean;
  dbType: string;
}

export interface SqlDumpSummary {
  tables: number;
  rows: number;
}

export interface SqlDumpProgress {
  table: string;
  current: number;
  total: number;
  rows: number;
}

/** Write tables of `database` to a .sql file (DDL, then INSERTs). */
export async function exportSqlDump(
  connectionId: string,
  database: string,
  instanceDb: string | null,
  filePath: string,
  options: SqlDumpOptions,
): Promise<SqlDumpSummary> {
  return invoke<SqlDumpSummary>('export_sql_dump', {
    connectionId,
    database,
    instanceDb,
    filePath,
    options,
  });
}
