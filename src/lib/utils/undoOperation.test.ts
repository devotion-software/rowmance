import { describe, it, expect } from 'vitest';
import {
  undoKeyColumns,
  generatedKeyColumn,
  prepareUndoRows,
  missingKeyCount,
  fillGeneratedKeys,
  markNullGeneratedKeys,
  normalizeKeyValue,
  describeOperation,
  buildUndoSql,
  invertRows,
  isBinaryType,
  MISSING_KEY_REASON,
} from './undoOperation';
import { buildRevertSql } from './revertSql';
import { defaultDialectInfo } from './dialect';
import type { DialectInfo } from '$lib/types';
import type { RevertRowChange } from '$lib/stores/revert.svelte';

const mysql: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '`',
  identifierClose: '`',
  identifierEscape: '``',
  explainFormat: 'mysql_json',
};
const postgres: DialectInfo = {
  ...defaultDialectInfo,
  booleanLiterals: true,
  explainFormat: 'postgres_json',
};
const sqlserver: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '[',
  identifierClose: ']',
  identifierEscape: ']]',
  explainFormat: 'sqlserver_xml',
};
const sqlite: DialectInfo = { ...defaultDialectInfo, usesSchema: false };

const columns = [
  { name: 'id', isPrimaryKey: true, isAutoIncrement: true },
  { name: 'status', isPrimaryKey: false },
  { name: 'total', isPrimaryKey: false },
];

const deleted = (id: number, status: string, total: number | null): RevertRowChange => ({
  operation: 'delete',
  pkValues: { id },
  columnChanges: [
    { column: 'id', previousValue: id, newValue: undefined },
    { column: 'status', previousValue: status, newValue: undefined },
    { column: 'total', previousValue: total, newValue: undefined },
  ],
});

const inserted = (vals: Record<string, unknown>, pkValues = {}): RevertRowChange => ({
  operation: 'insert',
  pkValues,
  columnChanges: Object.entries(vals).map(([column, newValue]) => ({
    column,
    previousValue: undefined,
    newValue,
  })),
});

const updated = (id: number, changes: [string, unknown, unknown][]): RevertRowChange => ({
  operation: 'update',
  pkValues: { id },
  columnChanges: changes.map(([column, previousValue, newValue]) => ({
    column,
    previousValue,
    newValue,
  })),
});

function undoSql(rows: RevertRowChange[], d: DialectInfo, identity: string[] = ['id']): string {
  const prepared = prepareUndoRows(rows, undoKeyColumns(columns));
  expect(prepared.blockedReason).toBeNull();
  return buildUndoSql('shop', 'orders', prepared.rows, d, identity).sql;
}

describe('undo of deleted rows', () => {
  it('re-inserts every column, keeping the primary key (MySQL)', () => {
    const sql = undoSql([deleted(1, 'paid', 9.5), deleted(2, "it's", null)], mysql);
    expect(sql.split('\n')).toEqual([
      "INSERT INTO `shop`.`orders` (`id`, `status`, `total`) VALUES (2, 'it''s', NULL);",
      "INSERT INTO `shop`.`orders` (`id`, `status`, `total`) VALUES (1, 'paid', 9.5);",
    ]);
  });

  it('overrides identity columns on PostgreSQL', () => {
    const sql = undoSql([deleted(7, 'new', 1)], postgres);
    expect(sql).toBe(
      `INSERT INTO "shop"."orders" ("id", "status", "total") OVERRIDING SYSTEM VALUE VALUES (7, 'new', 1);`,
    );
  });

  it('wraps re-inserts in IDENTITY_INSERT on SQL Server', () => {
    const sql = undoSql([deleted(7, 'new', 1)], sqlserver);
    expect(sql.split('\n')).toEqual([
      'SET IDENTITY_INSERT [shop].[orders] ON;',
      "INSERT INTO [shop].[orders] ([id], [status], [total]) VALUES (7, 'new', 1);",
      'SET IDENTITY_INSERT [shop].[orders] OFF;',
    ]);
  });

  it('leaves plain inserts alone when no identity column is written', () => {
    const sql = undoSql([deleted(7, 'new', 1)], sqlserver, []);
    expect(sql).toBe("INSERT INTO [shop].[orders] ([id], [status], [total]) VALUES (7, 'new', 1);");
  });
});

describe('undo of updated rows', () => {
  it('restores the old values by primary key, matching the saved values (SQLite)', () => {
    const sql = undoSql(
      [
        updated(3, [
          ['status', 'paid', 'void'],
          ['total', 10, null],
        ]),
      ],
      sqlite,
    );
    expect(sql).toBe(
      `UPDATE "orders" SET "status" = 'paid', "total" = 10 WHERE "id" = 3 AND "status" = 'void' AND "total" IS NULL;`,
    );
  });

  it('targets the row by its new key when the key itself was edited', () => {
    const sql = undoSql([updated(3, [['id', 3, 30]])], mysql);
    expect(sql).toBe('UPDATE `shop`.`orders` SET `id` = 3 WHERE `id` = 30;');
  });

  it('uses dialect boolean literals', () => {
    const sql = undoSql([updated(3, [['status', true, false]])], postgres);
    expect(sql).toBe(
      `UPDATE "shop"."orders" SET "status" = TRUE WHERE "id" = 3 AND "status" = FALSE;`,
    );
  });
});

describe('undo of inserted rows', () => {
  it('deletes by an explicitly inserted key', () => {
    const sql = undoSql([inserted({ id: 5, status: 'new' }, { id: 5 })], sqlserver);
    expect(sql).toBe('DELETE FROM [shop].[orders] WHERE [id] = 5;');
  });

  it('is blocked until generated keys are filled in, then deletes by them', () => {
    const rows = [inserted({ status: 'a' }), inserted({ id: 50, status: 'b' }, { id: 50 })];
    const prepared = prepareUndoRows(rows, ['id']);
    expect(prepared.blockedReason).toBe(MISSING_KEY_REASON);
    expect(missingKeyCount(prepared.rows)).toBe(1);

    expect(fillGeneratedKeys(prepared.rows, 'id', [41, 42])).toBeNull();
    const filled = fillGeneratedKeys(prepared.rows, 'id', [41])!;
    expect(missingKeyCount(filled)).toBe(0);
    expect(buildUndoSql('shop', 'orders', filled, postgres).sql.split('\n')).toEqual([
      'DELETE FROM "shop"."orders" WHERE "id" = 50;',
      'DELETE FROM "shop"."orders" WHERE "id" = 41;',
    ]);
  });

  it('orders a mixed batch: re-insert, restore, then remove', () => {
    const sql = undoSql(
      [
        inserted({ id: 9, status: 'x' }, { id: 9 }),
        updated(3, [['total', 1, 2]]),
        deleted(4, 'y', 0),
      ],
      mysql,
    );
    expect(sql.split('\n')).toEqual([
      "INSERT INTO `shop`.`orders` (`id`, `status`, `total`) VALUES (4, 'y', 0);",
      'UPDATE `shop`.`orders` SET `total` = 1 WHERE `id` = 3 AND `total` = 2;',
      'DELETE FROM `shop`.`orders` WHERE `id` = 9;',
    ]);
  });
});

describe('stale rows', () => {
  const typed = [
    { name: 'id', isPrimaryKey: true, dataType: 'int' },
    { name: 'status', dataType: 'varchar(20)' },
    { name: 'price', dataType: 'double precision' },
    { name: 'meta', dataType: 'json' },
    { name: 'notes', dataType: 'text' },
  ];

  it('matches saved values only for columns that compare exactly', () => {
    const rows = [
      updated(3, [
        ['status', 'a', 'b'],
        ['price', 1.1, 2.2],
        ['meta', '{}', '{"x":1}'],
      ]),
    ];
    expect(buildUndoSql('shop', 'orders', rows, postgres, [], typed).sql).toBe(
      `UPDATE "shop"."orders" SET "status" = 'a', "price" = 1.1, "meta" = '{}' WHERE "id" = 3 AND "status" = 'b';`,
    );
  });

  it("doesn't match SQL Server's legacy text type, but does elsewhere", () => {
    const rows = [updated(3, [['notes', 'a', 'b']])];
    expect(buildUndoSql('shop', 'orders', rows, sqlserver, [], typed).sql).toBe(
      "UPDATE [shop].[orders] SET [notes] = 'a' WHERE [id] = 3;",
    );
    expect(buildUndoSql('shop', 'orders', rows, postgres, [], typed).sql).toBe(
      `UPDATE "shop"."orders" SET "notes" = 'a' WHERE "id" = 3 AND "notes" = 'b';`,
    );
  });

  it('counts one row statement per restored, re-inserted or removed row', () => {
    const rows = [
      inserted({ id: 9, status: 'x' }, { id: 9 }),
      updated(3, [['total', 1, 2]]),
      deleted(4, 'y', 0),
    ];
    const built = buildUndoSql('shop', 'orders', rows, sqlserver, ['id']);
    // IDENTITY_INSERT ON/OFF aren't row statements.
    expect(built.sql.split('\n')).toHaveLength(5);
    expect(built.rowStatements).toBe(3);
  });

  it('skips setting a column to the value it already holds', () => {
    const built = buildUndoSql(
      'shop',
      'orders',
      [
        updated(3, [['status', 'a', 'a']]),
        updated(4, [
          ['status', '5', 5],
          ['total', 1, 2],
        ]),
      ],
      mysql,
    );
    expect(built.sql).toBe(
      'UPDATE `shop`.`orders` SET `total` = 1 WHERE `id` = 4 AND `status` = 5 AND `total` = 2;',
    );
    expect(built.rowStatements).toBe(1);
  });
});

describe('binary columns', () => {
  const cols = [
    { name: 'id', isPrimaryKey: true, dataType: 'integer' },
    { name: 'name', dataType: 'text' },
    { name: 'data', dataType: 'BLOB' },
  ];

  it('recognises binary types', () => {
    for (const t of [
      'bytea',
      'BLOB',
      'longblob',
      'varbinary(max)',
      'binary(16)',
      'image',
      'RAW(16)',
    ]) {
      expect(isBinaryType(t)).toBe(true);
    }
    for (const t of ['binary_float', 'text', 'varchar(10)', 'bigint', undefined]) {
      expect(isBinaryType(t)).toBe(false);
    }
  });

  it('refuses to re-insert a deleted row with a binary column', () => {
    const row: RevertRowChange = {
      operation: 'delete',
      pkValues: { id: 1 },
      columnChanges: [
        { column: 'id', previousValue: 1, newValue: undefined },
        { column: 'name', previousValue: 'a', newValue: undefined },
        { column: 'data', previousValue: null, newValue: undefined },
      ],
    };
    expect(prepareUndoRows([row], ['id'], cols).blockedReason).toMatch(/"data" holds binary data/);
  });

  it('refuses to restore an updated binary column, but not other columns', () => {
    const blob = updated(1, [['data', 'aa', 'bb']]);
    expect(prepareUndoRows([blob], ['id'], cols).blockedReason).toMatch(/"data" holds binary/);
    const text = updated(1, [['name', 'a', 'b']]);
    expect(prepareUndoRows([text], ['id'], cols).blockedReason).toBeNull();
    // Removing inserted rows writes nothing back.
    const ins = inserted({ id: 5, data: null }, { id: 5 });
    expect(prepareUndoRows([ins], ['id'], cols).blockedReason).toBeNull();
  });

  it('refuses a binary key', () => {
    const uuidCols = [{ name: 'id', isPrimaryKey: true, dataType: 'binary(16)' }];
    const ins = inserted({ id: 'abc' }, { id: 'abc' });
    expect(prepareUndoRows([ins], ['id'], uuidCols).blockedReason).toMatch(/"id" holds binary/);
  });
});

describe('row targeting', () => {
  it('prefers the primary key, then a unique index', () => {
    const emailIdx = { columns: ['email'], unique: true };
    expect(undoKeyColumns(columns, [emailIdx])).toEqual(['id']);
    expect(undoKeyColumns([{ name: 'a' }, { name: 'email' }], [emailIdx])).toEqual(['email']);
    expect(undoKeyColumns([{ name: 'a' }])).toEqual([]);
  });

  it('uses every column of a composite unique index, never just one', () => {
    const cols = [{ name: 'user_id' }, { name: 'org_id' }, { name: 'role' }];
    const idx = { columns: ['user_id', 'org_id'], unique: true };
    expect(undoKeyColumns(cols, [idx])).toEqual(['user_id', 'org_id']);

    const row: RevertRowChange = {
      operation: 'update',
      pkValues: { user_id: 7, org_id: 2, role: 'member' },
      columnChanges: [{ column: 'role', previousValue: 'member', newValue: 'admin' }],
    };
    const prepared = prepareUndoRows([row], undoKeyColumns(cols, [idx]));
    expect(prepared.blockedReason).toBeNull();
    expect(buildUndoSql('app', 'members', prepared.rows, sqlite).sql).toBe(
      `UPDATE "members" SET "role" = 'member' WHERE "user_id" = 7 AND "org_id" = 2 AND "role" = 'admin';`,
    );
  });

  it('refuses a composite key with a NULL column in an affected row', () => {
    const row = deleted(1, 'x', null);
    expect(prepareUndoRows([row], ['status', 'total']).blockedReason).toMatch(
      /no value in key column "total"/,
    );
  });

  it('prefers a NOT NULL index, then the narrowest, and ignores non-unique ones', () => {
    const cols = [
      { name: 'a', nullable: false },
      { name: 'b', nullable: false },
      { name: 'c', nullable: true },
      { name: 'd', nullable: false },
    ];
    expect(
      undoKeyColumns(cols, [
        { columns: ['d'], unique: false },
        { columns: ['c'], unique: true },
        { columns: ['a', 'b'], unique: true },
      ]),
    ).toEqual(['a', 'b']);
    expect(
      undoKeyColumns(cols, [
        { columns: ['a', 'b'], unique: true },
        { columns: ['d'], unique: true },
      ]),
    ).toEqual(['d']);
    // An index over a column the grid doesn't have (e.g. an expression) can't be used.
    expect(undoKeyColumns(cols, [{ columns: ['zz'], unique: true }])).toEqual([]);
  });

  it('only looks up generated keys for a single auto-increment key', () => {
    expect(generatedKeyColumn(columns, ['id'])).toBe('id');
    expect(generatedKeyColumn(columns, ['status'])).toBeNull();
    expect(generatedKeyColumn(columns, ['id', 'status'])).toBeNull();
  });

  it('refuses a table without a primary or unique key', () => {
    const rows = [updated(1, [['status', 'a', 'b']])];
    expect(prepareUndoRows(rows, []).blockedReason).toMatch(/no primary key or unique index/);
  });

  it('re-keys a no-PK table to its unique column', () => {
    // Without a primary key the grid identifies an updated row by every original column value.
    const row: RevertRowChange = {
      operation: 'update',
      pkValues: { email: 'a@x.io', name: 'Ann' },
      columnChanges: [{ column: 'name', previousValue: 'Ann', newValue: 'Anne' }],
    };
    const prepared = prepareUndoRows([row], ['email']);
    expect(prepared.blockedReason).toBeNull();
    expect(buildUndoSql('app', 'people', prepared.rows, sqlite).sql).toBe(
      `UPDATE "people" SET "name" = 'Ann' WHERE "email" = 'a@x.io' AND "name" = 'Anne';`,
    );
  });

  it('refuses rows whose unique key is NULL', () => {
    const row = inserted({ email: null, name: 'x' });
    expect(prepareUndoRows([row], ['email']).blockedReason).toMatch(/no value in key column/);
  });

  it('normalises numeric key strings', () => {
    expect(normalizeKeyValue('42')).toBe(42);
    expect(normalizeKeyValue('abc')).toBe('abc');
    expect(normalizeKeyValue('99999999999999999999')).toBe('99999999999999999999');
  });
});

describe('describeOperation', () => {
  it('names a single kind of change', () => {
    expect(describeOperation('orders', [deleted(1, 'a', 1), deleted(2, 'b', 2)])).toBe(
      'delete of 2 rows from orders',
    );
    expect(describeOperation('orders', [inserted({ id: 1 })])).toBe('insert of 1 row into orders');
    expect(describeOperation('orders', [updated(1, [['total', 1, 2]])])).toBe(
      'update of 1 row in orders',
    );
  });

  it('lists the counts of a mixed batch', () => {
    expect(describeOperation('orders', [updated(1, [['total', 1, 2]]), deleted(2, 'b', 2)])).toBe(
      '1 update, 1 delete in orders',
    );
  });
});

describe('invertRows', () => {
  it('produces SQL that re-applies the original operation', () => {
    const rows = [
      inserted({ status: 'n' }, { id: 41 }),
      updated(3, [['id', 3, 30]]),
      deleted(4, 'y', 0),
    ];
    const redo = buildRevertSql('shop', 'orders', invertRows(rows), mysql).split('\n');
    expect(redo).toEqual([
      "INSERT INTO `shop`.`orders` (`id`, `status`) VALUES (41, 'n');",
      'UPDATE `shop`.`orders` SET `id` = 30 WHERE `id` = 3;',
      'DELETE FROM `shop`.`orders` WHERE `id` = 4;',
    ]);
  });

  it('re-inserts identity keys when given the identity columns (SQL Server)', () => {
    const rows = [inserted({ status: 'n' }, { id: 41 })];
    const redo = buildRevertSql('shop', 'orders', invertRows(rows), sqlserver, {
      identityColumns: ['id'],
    });
    expect(redo.split('\n')).toEqual([
      'SET IDENTITY_INSERT [shop].[orders] ON;',
      "INSERT INTO [shop].[orders] ([id], [status]) VALUES (41, 'n');",
      'SET IDENTITY_INSERT [shop].[orders] OFF;',
    ]);
  });
});

describe('markNullGeneratedKeys', () => {
  it('leaves an explicit NULL generated key for the lookup to fill', () => {
    const rows = [inserted({ id: null, status: 'n' }), inserted({ id: 7, status: 'm' })];
    const marked = markNullGeneratedKeys(rows, 'id');
    expect(marked[0].pkValues).toEqual({ id: undefined });
    expect(marked[0].columnChanges.map((c) => c.column)).toEqual(['status']);
    expect(marked[1]).toBe(rows[1]);
    const prepared = prepareUndoRows(marked, ['id'], columns);
    expect(prepared.blockedReason).toBe(MISSING_KEY_REASON);
    expect(missingKeyCount(prepared.rows)).toBe(1);
  });

  it('leaves updates and deletes alone', () => {
    const rows = [updated(1, [['id', 1, null]]), deleted(2, 'x', null)];
    expect(markNullGeneratedKeys(rows, 'id')).toEqual(rows);
  });
});
