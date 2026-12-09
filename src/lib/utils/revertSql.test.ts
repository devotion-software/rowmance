import { describe, it, expect } from 'vitest';
import { buildRevertSql } from './revertSql';
import { defaultDialectInfo } from './dialect';
import type { RevertRowChange } from '$lib/stores/revert.svelte';

const d = { ...defaultDialectInfo, usesSchema: false };

const del = (id: number, parent: number | null): RevertRowChange => ({
  operation: 'delete',
  pkValues: { id },
  columnChanges: [
    { column: 'id', previousValue: id, newValue: undefined },
    { column: 'parent_id', previousValue: parent, newValue: undefined },
  ],
});

describe('buildRevertSql', () => {
  it('re-inserts deleted rows in reverse order so parents come back first', () => {
    // The child (2) was deleted before its parent (1).
    const sql = buildRevertSql('app', 'nodes', [del(2, 1), del(1, null)], d).split('\n');
    expect(sql[0]).toContain('VALUES (1, NULL)');
    expect(sql[1]).toContain('VALUES (2, 1)');
  });

  it('orders re-inserts, then restored updates, then removal of inserted rows', () => {
    const rows: RevertRowChange[] = [
      {
        operation: 'insert',
        pkValues: { id: 9 },
        columnChanges: [{ column: 'id', previousValue: undefined, newValue: 9 }],
      },
      {
        operation: 'update',
        pkValues: { id: 3 },
        columnChanges: [{ column: 'parent_id', previousValue: 1, newValue: 9 }],
      },
      del(1, null),
    ];
    const sql = buildRevertSql('app', 'nodes', rows, d).split('\n');
    expect(sql).toEqual([
      'INSERT INTO "nodes" ("id", "parent_id") VALUES (1, NULL);',
      'UPDATE "nodes" SET "parent_id" = 1 WHERE "id" = 3;',
      'DELETE FROM "nodes" WHERE "id" = 9;',
    ]);
  });

  it('matches inserted rows by value when the table has no primary key', () => {
    const sql = buildRevertSql(
      'app',
      'log',
      [
        {
          operation: 'insert',
          pkValues: {},
          columnChanges: [
            { column: 'msg', previousValue: undefined, newValue: 'hi' },
            { column: 'note', previousValue: undefined, newValue: null },
          ],
        },
      ],
      d,
    );
    expect(sql).toBe(`DELETE FROM "log" WHERE "msg" = 'hi';`);
  });
});
