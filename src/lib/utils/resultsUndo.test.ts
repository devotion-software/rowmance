import { describe, it, expect } from 'vitest';
import type { ColumnInfo } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';
import { isSingleTableResult, resultUndoColumns, partialColumnsReason } from './resultsUndo';

const col = (name: string, extra: Partial<ColumnInfo> = {}): ColumnInfo => ({
  name,
  dataType: 'int',
  nullable: true,
  defaultValue: null,
  isPrimaryKey: false,
  isAutoIncrement: false,
  isForeignKey: false,
  comment: null,
  ...extra,
});

const tableColumns = [
  col('id', { isPrimaryKey: true, isAutoIncrement: true, nullable: false }),
  col('status', { dataType: 'varchar(20)' }),
  col('total', { dataType: 'decimal(10,2)' }),
];

describe('isSingleTableResult', () => {
  const cols = ['id', 'status'];

  it('accepts plain columns or * from one table', () => {
    expect(isSingleTableResult('SELECT id, status FROM orders', cols, 'shop', 'orders')).toBe(true);
    expect(isSingleTableResult('select * from orders where id > 1', cols, 'shop', 'orders')).toBe(
      true,
    );
    expect(
      isSingleTableResult(
        'SELECT o.id, o.status FROM orders o ORDER BY id',
        cols,
        'shop',
        'orders',
      ),
    ).toBe(true);
  });

  it('checks the database of a qualified table', () => {
    expect(isSingleTableResult('SELECT * FROM shop.orders', cols, 'shop', 'orders')).toBe(true);
    expect(isSingleTableResult('SELECT * FROM other.orders', cols, 'shop', 'orders')).toBe(false);
  });

  it('rejects joins and several tables, even when the columns come from one', () => {
    expect(
      isSingleTableResult(
        'SELECT o.* FROM orders o JOIN users u ON u.id = o.user_id',
        cols,
        'shop',
        'orders',
      ),
    ).toBe(false);
    expect(isSingleTableResult('SELECT o.* FROM orders o, users u', cols, 'shop', 'orders')).toBe(
      false,
    );
    expect(
      isSingleTableResult('SELECT * FROM (SELECT * FROM orders) x', cols, 'shop', 'orders'),
    ).toBe(false);
  });

  it('rejects aliased columns, expressions and another table', () => {
    expect(
      isSingleTableResult('SELECT id, note AS status FROM orders', cols, 'shop', 'orders'),
    ).toBe(false);
    expect(
      isSingleTableResult('SELECT id, upper(status) AS status FROM orders', cols, 'shop', 'orders'),
    ).toBe(false);
    expect(isSingleTableResult('SELECT id, status FROM users', cols, 'shop', 'orders')).toBe(false);
    expect(isSingleTableResult('SELECT * FROM orders', [], 'shop', 'orders')).toBe(false);
  });
});

describe('resultUndoColumns', () => {
  it("gives the result columns the table's metadata", () => {
    expect(resultUndoColumns(['ID', 'status'], tableColumns)).toEqual([
      { name: 'ID', dataType: 'int', nullable: false, isPrimaryKey: true, isAutoIncrement: true },
      {
        name: 'status',
        dataType: 'varchar(20)',
        nullable: true,
        isPrimaryKey: false,
        isAutoIncrement: false,
      },
    ]);
  });

  it("returns null when a column isn't the table's", () => {
    expect(resultUndoColumns(['id', 'nope'], tableColumns)).toBeNull();
  });
});

describe('partialColumnsReason', () => {
  const del: RevertRowChange = {
    operation: 'delete',
    pkValues: { id: 1, status: 'x' },
    columnChanges: [
      { column: 'id', previousValue: 1, newValue: undefined },
      { column: 'status', previousValue: 'x', newValue: undefined },
    ],
  };
  const upd: RevertRowChange = {
    operation: 'update',
    pkValues: { id: 1, status: 'x' },
    columnChanges: [{ column: 'status', previousValue: 'x', newValue: 'y' }],
  };

  it('blocks deletes when the results hold only some columns', () => {
    expect(partialColumnsReason([del], ['id', 'status'], tableColumns, 'orders')).toContain(
      '"total"',
    );
  });

  it('allows deletes with every column, and updates with some', () => {
    expect(
      partialColumnsReason([del], ['id', 'STATUS', 'total'], tableColumns, 'orders'),
    ).toBeNull();
    expect(partialColumnsReason([upd], ['id', 'status'], tableColumns, 'orders')).toBeNull();
  });
});
