import { describe, it, expect } from 'vitest';
import type { PolymorphicVirtualRelation, VirtualRelation } from '$lib/types';
import {
  copyPolymorphic,
  copyRelation,
  databasesUsed,
  polymorphicExists,
  relationExists,
  relationsForConnection,
} from './copyVirtualRelations';

const ref = (connectionId: string, database: string, table: string, column: string) => ({
  connectionId,
  database,
  table,
  column,
});

const vr = (
  id: string,
  from: ReturnType<typeof ref>,
  to: ReturnType<typeof ref>,
): VirtualRelation => ({
  id,
  from,
  to,
});

const poly: PolymorphicVirtualRelation = {
  id: 'p1',
  label: 'owner',
  connectionId: 'staging',
  database: 'app_staging',
  table: 'comments',
  typeColumn: 'commentable_type',
  valueColumn: 'commentable_id',
  mappings: [
    { id: 'm1', typeValue: 'App\\Post', to: ref('staging', 'app_staging', 'posts', 'id') },
    { id: 'm2', typeValue: 'App\\User', to: ref('auth', 'auth_db', 'users', 'id') },
  ],
};

describe('copyVirtualRelations', () => {
  const relations = [
    vr(
      '1',
      ref('staging', 'app_staging', 'orders', 'user_id'),
      ref('staging', 'app_staging', 'users', 'id'),
    ),
    vr('2', ref('other', 'x', 'a', 'b'), ref('other', 'x', 'c', 'd')),
    vr(
      '3',
      ref('staging', 'app_staging', 'orders', 'auth_id'),
      ref('auth', 'auth_db', 'users', 'id'),
    ),
  ];

  it('picks relations that touch the source connection', () => {
    const picked = relationsForConnection('staging', relations, [poly]);
    expect(picked.relations.map((r) => r.id)).toEqual(['1', '3']);
    expect(picked.polymorphic).toHaveLength(1);
  });

  it('lists the source databases used', () => {
    expect(databasesUsed('staging', relations, [poly])).toEqual(['app_staging']);
  });

  it('moves source references to the target and renames databases', () => {
    const copy = copyRelation(relations[0], 'staging', 'prod', { app_staging: 'app' });
    expect(copy.from).toEqual(ref('prod', 'app', 'orders', 'user_id'));
    expect(copy.to).toEqual(ref('prod', 'app', 'users', 'id'));
  });

  it('keeps references to other connections', () => {
    const copy = copyRelation(relations[2], 'staging', 'prod', {});
    expect(copy.from).toEqual(ref('prod', 'app_staging', 'orders', 'auth_id'));
    expect(copy.to).toEqual(ref('auth', 'auth_db', 'users', 'id'));
  });

  it('copies polymorphic relations and their mappings', () => {
    const copy = copyPolymorphic(poly, 'staging', 'prod', { app_staging: 'app' });
    expect(copy.connectionId).toBe('prod');
    expect(copy.database).toBe('app');
    expect(copy.mappings[0]).toEqual({
      typeValue: 'App\\Post',
      to: ref('prod', 'app', 'posts', 'id'),
    });
    expect(copy.mappings[1].to).toEqual(ref('auth', 'auth_db', 'users', 'id'));
  });

  it('detects existing copies', () => {
    const copy = copyRelation(relations[0], 'staging', 'prod', {});
    const existing = [vr('9', copy.from, copy.to)];
    expect(relationExists(copy, existing)).toBe(true);
    expect(relationExists(copyRelation(relations[2], 'staging', 'prod', {}), existing)).toBe(false);

    const pcopy = copyPolymorphic(poly, 'staging', 'prod', {});
    expect(polymorphicExists(pcopy, [{ ...poly, connectionId: 'prod' }])).toBe(true);
    expect(polymorphicExists(pcopy, [poly])).toBe(false);
  });
});
