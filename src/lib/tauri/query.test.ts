import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { executeQuery, executeSelection, cancelQueryRun, updateRows, explainQuery } from './query';

const mockInvoke = vi.mocked(invoke);

const stubResult = {
  queryId: 'q-1',
  columns: [],
  rows: [],
  totalRows: null,
  durationUs: 10,
  affectedRows: null,
  error: null,
};

beforeEach(() => {
  mockInvoke.mockReset();
});

describe('executeQuery', () => {
  it('invokes query_execute with all four arguments', async () => {
    mockInvoke.mockResolvedValue(stubResult);
    await executeQuery('conn-1', 'SELECT 1', 1, 50);
    expect(mockInvoke).toHaveBeenCalledWith('query_execute', {
      connectionId: 'conn-1',
      sql: 'SELECT 1',
      page: 1,
      pageSize: 50,
      database: null,
      instanceDb: null,
      source: 'system',
    });
  });

  it('returns the QueryResult from invoke', async () => {
    mockInvoke.mockResolvedValue(stubResult);
    const result = await executeQuery('c', 'SELECT 1', 1, 50);
    expect(result).toBe(stubResult);
  });
});

describe('executeSelection', () => {
  it('invokes query_execute_selection with connectionId and sql', async () => {
    mockInvoke.mockResolvedValue(stubResult);
    await executeSelection('conn-2', 'SELECT 2');
    expect(mockInvoke).toHaveBeenCalledWith('query_execute_selection', {
      connectionId: 'conn-2',
      sql: 'SELECT 2',
      database: null,
      instanceDb: null,
      source: 'system',
    });
  });
});

describe('cancelQueryRun', () => {
  it('invokes query_cancel_run with the connection and run id', async () => {
    mockInvoke.mockResolvedValue(1);
    expect(await cancelQueryRun('conn-1', 'run-1')).toBe(1);
    expect(mockInvoke).toHaveBeenCalledWith('query_cancel_run', {
      connectionId: 'conn-1',
      runId: 'run-1',
    });
  });
});

describe('updateRows', () => {
  it('invokes query_update_rows with the correct parameters', async () => {
    const stubUpdateResult = { updatedCount: 2 };
    mockInvoke.mockResolvedValue(stubUpdateResult);

    const changes = [
      { primaryKeys: { id: 1 }, changes: { name: 'Alice' } },
      { primaryKeys: { id: 2 }, changes: { name: 'Bob' } },
    ];

    const result = await updateRows('conn-1', 'mydb', 'users', changes);

    expect(mockInvoke).toHaveBeenCalledWith('query_update_rows', {
      connectionId: 'conn-1',
      database: 'mydb',
      instanceDb: null,
      table: 'users',
      changes,
    });
    expect(result).toBe(stubUpdateResult);
  });

  it('returns the UpdateResult from invoke', async () => {
    const stubUpdateResult = { updatedCount: 5 };
    mockInvoke.mockResolvedValue(stubUpdateResult);

    const result = await updateRows('conn-2', 'db', 'tbl', []);
    expect(result.updatedCount).toBe(5);
  });
});

describe('explainQuery', () => {
  it('invokes query_explain with connectionId and sql', async () => {
    const stub = { rawJson: '{}', dialect: 'postgres' };
    mockInvoke.mockResolvedValue(stub);
    await explainQuery('conn-1', 'SELECT 1');
    expect(mockInvoke).toHaveBeenCalledWith('query_explain', {
      connectionId: 'conn-1',
      sql: 'SELECT 1',
      database: null,
      instanceDb: null,
    });
  });

  it('returns ExplainResult from invoke', async () => {
    const stub = { rawJson: '[{"Plan":{"Node Type":"Seq Scan"}}]', dialect: 'postgres' };
    mockInvoke.mockResolvedValue(stub);
    const result = await explainQuery('conn-1', 'SELECT * FROM users');
    expect(result.dialect).toBe('postgres');
    expect(result.rawJson).toBe(stub.rawJson);
  });

  it('returns mysql dialect result', async () => {
    const stub = { rawJson: '{"query_block":{}}', dialect: 'mysql' };
    mockInvoke.mockResolvedValue(stub);
    const result = await explainQuery('conn-2', 'SELECT * FROM orders');
    expect(result.dialect).toBe('mysql');
  });
});
