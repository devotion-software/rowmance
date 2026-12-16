/** Typed wrappers around the Tauri `query::*` commands. */
import { invoke } from '@tauri-apps/api/core';
import type { QueryResult, ExplainResult } from '$lib/types';

/** Origin of a query execution, recorded on its history entry. */
export type QuerySource = 'user' | 'system';

export async function executeQuery(
  connectionId: string,
  sql: string,
  page: number,
  pageSize: number,
  database?: string | null,
  instanceDb?: string | null,
  source: QuerySource = 'system',
): Promise<QueryResult> {
  return invoke<QueryResult>('query_execute', {
    connectionId,
    sql,
    page,
    pageSize,
    database: database ?? null,
    instanceDb: instanceDb ?? null,
    source,
  });
}

export async function executeSelection(
  connectionId: string,
  sql: string,
  database?: string | null,
  instanceDb?: string | null,
  source: QuerySource = 'system',
): Promise<QueryResult> {
  return invoke<QueryResult>('query_execute_selection', {
    connectionId,
    sql,
    database: database ?? null,
    instanceDb: instanceDb ?? null,
    source,
  });
}

export async function executeMultiQuery(
  connectionId: string,
  sql: string,
  database?: string | null,
  instanceDb?: string | null,
  sessionId?: string | null,
  source: QuerySource = 'system',
  runId?: string | null,
): Promise<QueryResult[]> {
  return invoke<QueryResult[]>('query_execute_multi', {
    connectionId,
    sql,
    database: database ?? null,
    instanceDb: instanceDb ?? null,
    sessionId: sessionId ?? null,
    source,
    runId: runId ?? null,
  });
}

/**
 * Cancel a running `executeMultiQuery` call (by the `runId` it was given) on the
 * server. Resolves to how many statements were cancelled: 0 when nothing was
 * found or the database type can't cancel (MySQL/MariaDB and Postgres can).
 */
export async function cancelQueryRun(connectionId: string, runId: string): Promise<number> {
  return invoke<number>('query_cancel_run', { connectionId, runId });
}

export interface RowChange {
  primaryKeys: Record<string, unknown>;
  changes: Record<string, unknown>;
}

export interface UpdateResult {
  updatedCount: number;
}

export async function updateRows(
  connectionId: string,
  database: string,
  table: string,
  changes: RowChange[],
  instanceDb?: string | null,
): Promise<UpdateResult> {
  return invoke<UpdateResult>('query_update_rows', {
    connectionId,
    database,
    table,
    instanceDb: instanceDb ?? null,
    changes,
  });
}

export interface RowDelete {
  primaryKeys: Record<string, unknown>;
}

export async function deleteRows(
  connectionId: string,
  database: string,
  table: string,
  rows: RowDelete[],
  instanceDb?: string | null,
): Promise<UpdateResult> {
  return invoke<UpdateResult>('query_delete_rows', {
    connectionId,
    database,
    table,
    instanceDb: instanceDb ?? null,
    rows,
  });
}

export async function insertRow(
  connectionId: string,
  database: string,
  table: string,
  values: Record<string, unknown>,
  instanceDb?: string | null,
): Promise<void> {
  return invoke<void>('query_insert_row', {
    connectionId,
    database,
    table,
    instanceDb: instanceDb ?? null,
    values,
  });
}

export interface SaveChangesResult {
  updatedCount: number;
  insertedCount: number;
  deletedCount: number;
}

export async function saveTableChanges(
  connectionId: string,
  database: string,
  table: string,
  updates: RowChange[],
  inserts: Record<string, unknown>[],
  deletes: RowDelete[],
  instanceDb?: string | null,
): Promise<SaveChangesResult> {
  return invoke<SaveChangesResult>('query_save_table_changes', {
    connectionId,
    database,
    table,
    instanceDb: instanceDb ?? null,
    updates,
    inserts,
    deletes,
  });
}

export async function explainQuery(
  connectionId: string,
  sql: string,
  database?: string | null,
  instanceDb?: string | null,
): Promise<ExplainResult> {
  return invoke<ExplainResult>('query_explain', {
    connectionId,
    sql,
    database: database ?? null,
    instanceDb: instanceDb ?? null,
  });
}
