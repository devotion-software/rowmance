import { describe, it, expect, vi, beforeEach } from 'vitest';

const conn = vi.hoisted(() => ({
  active: new Set<string>(),
  connectedAt: new Map<string, Date>(),
}));

vi.mock('$lib/stores/connections.svelte', () => ({
  useConnections: () => ({
    isActive: (id: string) => conn.active.has(id),
    getConnectedAt: (id: string) => conn.connectedAt.get(id),
  }),
}));

import { useLastOperation, type LastOperation } from './lastOperation.svelte';

const store = useLastOperation();
const OPENED = new Date(1_000);

function op(connectionId = 'c1'): LastOperation {
  return {
    id: crypto.randomUUID(),
    connectionId,
    database: 'db',
    table: 't',
    rows: [],
    description: 'update of 1 row in t',
    undoSql: 'UPDATE t SET a = 1 WHERE id = 1;',
    expectedAffectedRows: 1,
    identityColumns: ['id'],
    connectedAt: OPENED.getTime(),
    blockedReason: null,
    executedAt: new Date(),
  };
}

const rollback = (connectionId: string) =>
  document.dispatchEvent(new CustomEvent('tx-rollback', { detail: { connectionId } }));

beforeEach(() => {
  conn.active = new Set(['c1', 'c2']);
  conn.connectedAt = new Map([
    ['c1', OPENED],
    ['c2', OPENED],
  ]);
  store.clear();
});

describe('lastOperation', () => {
  it('offers the recorded operation for its table', () => {
    const o = op();
    store.record(o);
    expect(store.current?.id).toBe(o.id);
    expect(store.isFor('c1', 'db', 't')).toBe(true);
    expect(store.isFor('c1', 'db', 'other')).toBe(false);
  });

  it('drops the operation once its connection disconnects', () => {
    store.record(op());
    conn.active.delete('c1');
    expect(store.current).toBeNull();
    expect(store.isFor('c1', 'db', 't')).toBe(false);
  });

  it('stays dropped after the connection reconnects', () => {
    store.record(op());
    conn.connectedAt.set('c1', new Date(2_000));
    expect(store.current).toBeNull();
  });

  it('is cleared by a transaction rollback on its connection only', () => {
    store.record(op());
    rollback('c2');
    expect(store.current).not.toBeNull();
    rollback('c1');
    expect(store.current).toBeNull();
  });
});
