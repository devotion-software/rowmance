import { describe, it, expect } from 'vitest';
import { relationTargets } from './relationTargets';
import type { ForeignKeyInfo, PolymorphicVirtualRelation, VirtualRelation } from '$lib/types';

const src = { connectionId: 'c1', database: 'app', table: 'orders', column: 'user_id', row: {} };

const fk: ForeignKeyInfo = {
  constraintName: 'fk_user',
  columns: ['user_id'],
  referencedTable: 'users',
  referencedColumns: ['id'],
  onDelete: '',
  onUpdate: '',
};

const vr = (to: Partial<VirtualRelation['to']>, label?: string): VirtualRelation => ({
  id: Math.random().toString(),
  label,
  from: { connectionId: 'c1', database: 'app', table: 'orders', column: 'user_id' },
  to: { connectionId: 'c1', database: 'app', table: 'users', column: 'id', ...to },
});

describe('relationTargets', () => {
  it('returns a real foreign key', () => {
    expect(relationTargets(src, [fk], [], [])).toEqual([
      {
        kind: 'fk',
        connectionId: 'c1',
        database: 'app',
        table: 'users',
        column: 'id',
        label: 'users.id',
      },
    ]);
  });

  it('combines FKs and virtual relations, dropping duplicates', () => {
    const targets = relationTargets(
      src,
      [fk],
      [vr({}), vr({ connectionId: 'c2', database: 'crm', table: 'contacts' })],
      [],
    );
    expect(targets.map((t) => t.label)).toEqual(['users.id', 'crm.contacts.id']);
  });

  it('uses a virtual relation label when set', () => {
    expect(relationTargets(src, [], [vr({ table: 'admins' }, 'Admin')], [])[0].label).toBe('Admin');
  });

  it('resolves polymorphic relations from the type column', () => {
    const pvr: PolymorphicVirtualRelation = {
      id: 'p',
      connectionId: 'c1',
      database: 'app',
      table: 'comments',
      typeColumn: 'type',
      valueColumn: 'target_id',
      mappings: [
        {
          id: 'm1',
          typeValue: 'post',
          to: { connectionId: 'c1', database: 'app', table: 'posts', column: 'id' },
        },
      ],
    };
    const base = { ...src, table: 'comments', column: 'target_id' };
    expect(relationTargets({ ...base, row: { type: 'post' } }, [], [], [pvr])).toHaveLength(1);
    expect(relationTargets({ ...base, row: { type: 'video' } }, [], [], [pvr])).toHaveLength(0);
    expect(relationTargets({ ...base, row: { type: null } }, [], [], [pvr])).toHaveLength(0);
  });
});
