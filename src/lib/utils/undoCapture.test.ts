import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { QueryResult } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';

vi.mock('$lib/tauri/query', () => ({ executeSelection: vi.fn() }));

import { executeSelection } from '$lib/tauri/query';
import { beginUndoCapture, type UndoCaptureTarget } from './undoCapture';
import { MISSING_KEY_REASON } from './undoOperation';
import { defaultDialectInfo } from './dialect';

const select = vi.mocked(executeSelection);

const rowsResult = (rows: QueryResult['rows'], error: string | null = null): QueryResult => ({
  queryId: 'q',
  columns: [],
  rows,
  totalRows: null,
  durationUs: 0,
  affectedRows: null,
  error,
});

const target: UndoCaptureTarget = {
  connectionId: 'c',
  database: 'shop',
  table: 'orders',
  dialect: defaultDialectInfo,
  columns: [
    { name: 'id', isPrimaryKey: true, isAutoIncrement: true, nullable: false },
    { name: 'status', isPrimaryKey: false, nullable: true },
  ],
};

const insert = (vals: Record<string, unknown>): RevertRowChange => ({
  operation: 'insert',
  pkValues: {},
  columnChanges: Object.entries(vals).map(([column, newValue]) => ({
    column,
    previousValue: undefined,
    newValue,
  })),
});

const update: RevertRowChange = {
  operation: 'update',
  pkValues: { id: 3, status: 'old' },
  columnChanges: [{ column: 'status', previousValue: 'old', newValue: 'new' }],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('beginUndoCapture', () => {
  it('builds the undo for an update without any lookups', async () => {
    const capture = await beginUndoCapture(target, [update]);
    const op = await capture.finish(123);
    expect(select).not.toHaveBeenCalled();
    expect(op).toMatchObject({
      connectionId: 'c',
      database: 'shop',
      table: 'orders',
      rows: [{ operation: 'update', pkValues: { id: 3 } }],
      description: 'update of 1 row in orders',
      expectedAffectedRows: 1,
      identityColumns: ['id'],
      connectedAt: 123,
      blockedReason: null,
    });
    expect(op!.undoSql).toContain('UPDATE');
  });

  it('looks up keys the database generated for inserted rows', async () => {
    select
      .mockResolvedValueOnce(rowsResult([['40']]))
      .mockResolvedValueOnce(rowsResult([['41'], ['42']]));
    const capture = await beginUndoCapture(target, [
      insert({ status: 'a' }),
      insert({ id: null, status: 'b' }),
    ]);
    expect(select).toHaveBeenCalledTimes(1);
    expect(select.mock.calls[0][1]).toBe('SELECT MAX("id") FROM "shop"."orders"');
    const op = await capture.finish(undefined);
    expect(select.mock.calls[1][1]).toBe(
      'SELECT "id" FROM "shop"."orders" WHERE "id" > 40 ORDER BY "id"',
    );
    expect(op!.blockedReason).toBeNull();
    expect(op!.rows.map((r) => r.pkValues)).toEqual([{ id: 41 }, { id: 42 }]);
    expect(op!.expectedAffectedRows).toBe(2);
  });

  it('stays blocked when the generated keys do not add up', async () => {
    select
      .mockResolvedValueOnce(rowsResult([[null]]))
      .mockResolvedValueOnce(rowsResult([[1], [2]]));
    const capture = await beginUndoCapture(target, [insert({ status: 'a' })]);
    const op = await capture.finish(undefined);
    expect(select.mock.calls[1][1]).toBe('SELECT "id" FROM "shop"."orders" ORDER BY "id"');
    expect(op!.blockedReason).toBe(MISSING_KEY_REASON);
    expect(op!.undoSql).toBe('');
  });

  it('stays blocked when the lookup fails', async () => {
    select.mockRejectedValueOnce(new Error('gone'));
    const capture = await beginUndoCapture(target, [insert({ status: 'a' })]);
    const op = await capture.finish(undefined);
    expect(select).toHaveBeenCalledTimes(1);
    expect(op!.blockedReason).toBe(MISSING_KEY_REASON);
  });

  it('keeps a reason given by the caller, without lookups', async () => {
    const capture = await beginUndoCapture({ ...target, blockedReason: 'Nope.' }, [
      insert({ status: 'a' }),
    ]);
    const op = await capture.finish(undefined);
    expect(select).not.toHaveBeenCalled();
    expect(op).toMatchObject({ blockedReason: 'Nope.', undoSql: '', expectedAffectedRows: 0 });
  });

  it('targets rows by a unique index when there is no primary key', async () => {
    const capture = await beginUndoCapture(
      {
        ...target,
        columns: [
          { name: 'code', nullable: false },
          { name: 'status', nullable: true },
        ],
        indexes: [{ columns: ['code'], unique: true }],
      },
      [
        {
          operation: 'update',
          pkValues: { code: 'A1', status: 'old' },
          columnChanges: [{ column: 'status', previousValue: 'old', newValue: 'new' }],
        },
      ],
    );
    const op = await capture.finish(undefined);
    expect(op!.rows[0].pkValues).toEqual({ code: 'A1' });
    expect(op!.identityColumns).toEqual([]);
  });

  it('returns null when nothing changed', async () => {
    const capture = await beginUndoCapture(target, []);
    expect(await capture.finish(undefined)).toBeNull();
  });
});
