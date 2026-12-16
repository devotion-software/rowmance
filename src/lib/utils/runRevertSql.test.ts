import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QueryResult } from '$lib/types';

vi.mock('$lib/tauri/query', () => ({ executeMultiQuery: vi.fn() }));
vi.mock('$lib/tauri/transactions', () => ({
  beginTransaction: vi.fn(async () => {}),
  commitTransaction: vi.fn(async () => {}),
  rollbackTransaction: vi.fn(async () => {}),
}));

import { executeMultiQuery } from '$lib/tauri/query';
import { beginTransaction, commitTransaction, rollbackTransaction } from '$lib/tauri/transactions';
import { runRevertSql, RowsChangedError } from './runRevertSql';
import { defaultDialectInfo } from './dialect';

const exec = vi.mocked(executeMultiQuery);
const sqlserver = { ...defaultDialectInfo, explainFormat: 'sqlserver_xml' };

const result = (affectedRows: number | null, error: string | null = null): QueryResult => ({
  queryId: 'q',
  columns: [],
  rows: [],
  totalRows: null,
  durationUs: 0,
  affectedRows,
  error,
});

/** Answers each executeMultiQuery call with one result per statement line. */
function respond(answer: (stmt: string) => QueryResult) {
  exec.mockImplementation(async (_c, sql) => sql.split('\n').map(answer));
}

const sqlRun = () => exec.mock.calls.map((c) => c[1]);

beforeEach(() => {
  vi.clearAllMocks();
});

describe('runRevertSql', () => {
  it('commits when every row statement affected one row', async () => {
    respond(() => result(1));
    await runRevertSql('c', 'db', 'UPDATE a;\nDELETE b;', false, null, {
      expectedAffectedRows: 2,
    });
    expect(beginTransaction).toHaveBeenCalled();
    expect(commitTransaction).toHaveBeenCalled();
    expect(rollbackTransaction).not.toHaveBeenCalled();
  });

  it('rolls back when a row changed since the save (matched nothing)', async () => {
    respond((s) => result(s.startsWith('UPDATE') ? 0 : 1));
    const run = runRevertSql('c', 'db', 'UPDATE a;\nDELETE b;', false, null, {
      expectedAffectedRows: 2,
    });
    await expect(run).rejects.toBeInstanceOf(RowsChangedError);
    await expect(run).rejects.toThrow(/rows changed since the save/);
    expect(commitTransaction).not.toHaveBeenCalled();
    expect(rollbackTransaction).toHaveBeenCalled();
  });

  it('rolls back when a key matched more than one row', async () => {
    respond((s) => result(s.startsWith('UPDATE') ? 2 : 0));
    await expect(
      runRevertSql('c', 'db', 'UPDATE a;\nDELETE b;', false, null, { expectedAffectedRows: 2 }),
    ).rejects.toBeInstanceOf(RowsChangedError);
    expect(rollbackTransaction).toHaveBeenCalled();
  });

  it("doesn't check counts the database didn't report", async () => {
    respond(() => result(null));
    await runRevertSql('c', 'db', 'UPDATE a;', false, null, { expectedAffectedRows: 1 });
    expect(commitTransaction).toHaveBeenCalled();
  });

  it('ignores the zero counts of IDENTITY_INSERT statements', async () => {
    respond((s) => result(s.startsWith('SET') ? 0 : 1));
    const sql = 'SET IDENTITY_INSERT [t] ON;\nINSERT x;\nSET IDENTITY_INSERT [t] OFF;';
    await runRevertSql('c', 'db', sql, false, null, { expectedAffectedRows: 1 });
    expect(commitTransaction).toHaveBeenCalled();
  });

  it('turns IDENTITY_INSERT off again before rolling back a failed batch', async () => {
    const sql = 'SET IDENTITY_INSERT [t] ON;\nINSERT x;\nSET IDENTITY_INSERT [t] OFF;';
    const order: string[] = [];
    exec.mockImplementation(async (_c, s) => {
      order.push(s);
      return [result(0)];
    });
    exec.mockRejectedValueOnce(new Error('connection lost'));
    vi.mocked(rollbackTransaction).mockImplementationOnce(async () => {
      order.push('ROLLBACK');
    });
    await expect(runRevertSql('c', 'db', sql, false)).rejects.toThrow('connection lost');
    expect(order).toEqual(['SET IDENTITY_INSERT [t] OFF;', 'ROLLBACK']);
  });

  it('uses a savepoint inside the user transaction and rolls back only to it', async () => {
    respond((s) => result(s.startsWith('UPDATE') ? 0 : null));
    await expect(
      runRevertSql('c', 'db', 'UPDATE a;', true, null, {
        expectedAffectedRows: 1,
        dialect: defaultDialectInfo,
      }),
    ).rejects.toBeInstanceOf(RowsChangedError);
    expect(beginTransaction).not.toHaveBeenCalled();
    expect(rollbackTransaction).not.toHaveBeenCalled();
    expect(sqlRun()).toEqual([
      'SAVEPOINT rowmance_undo;',
      'UPDATE a;',
      'ROLLBACK TO SAVEPOINT rowmance_undo;',
    ]);
  });

  it('uses SQL Server savepoint syntax', async () => {
    respond((s) => (s.startsWith('INSERT') ? result(null, 'boom') : result(0)));
    await expect(
      runRevertSql('c', 'db', 'INSERT x;', true, null, { dialect: sqlserver }),
    ).rejects.toThrow('boom');
    expect(sqlRun()).toEqual([
      'SAVE TRANSACTION rowmance_undo;',
      'INSERT x;',
      'ROLLBACK TRANSACTION rowmance_undo;',
    ]);
  });
});
