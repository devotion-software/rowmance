import { describe, it, expect, vi, beforeEach } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { editorSchemaCache } from './editorSchemaCache';

const mockInvoke = vi.mocked(invoke);

function mockSchema(tablesByDb: Record<string, string[]>) {
  mockInvoke.mockImplementation(async (cmd: string, args?: unknown) => {
    if (cmd === 'schema_list_databases') return Object.keys(tablesByDb);
    if (cmd === 'schema_list_tables') {
      const { database } = args as { database: string };
      return (tablesByDb[database] ?? []).map((name) => ({ name }));
    }
    throw new Error(`unexpected command ${cmd}`);
  });
}

beforeEach(() => {
  mockInvoke.mockReset();
  editorSchemaCache.clear();
});

describe('editorSchemaCache', () => {
  it('has nothing cached before the first load', () => {
    expect(editorSchemaCache.get('conn-1')).toBeUndefined();
  });

  it('loads databases and tables and keeps them for later mounts', async () => {
    mockSchema({ app: ['users', 'orders'], logs: ['events'] });
    const schema = await editorSchemaCache.load('conn-1');
    const expected = {
      databases: ['app', 'logs'],
      tables: [
        { database: 'app', name: 'users' },
        { database: 'app', name: 'orders' },
        { database: 'logs', name: 'events' },
      ],
    };
    expect(schema).toEqual(expected);
    // A remounted editor (tab switch) can read this synchronously.
    expect(editorSchemaCache.get('conn-1')).toEqual(expected);
    expect(editorSchemaCache.get('conn-2')).toBeUndefined();
  });

  it('reports the database list before tables finish loading', async () => {
    mockSchema({ app: ['users'] });
    const onDatabases = vi.fn();
    await editorSchemaCache.load('conn-1', onDatabases);
    expect(onDatabases).toHaveBeenCalledWith(['app']);
  });

  it('shares one fetch between concurrent loads', async () => {
    mockSchema({ app: ['users'] });
    const onDatabases = vi.fn();
    const [a, b] = await Promise.all([
      editorSchemaCache.load('conn-1'),
      editorSchemaCache.load('conn-1', onDatabases),
    ]);
    expect(a).toBe(b);
    expect(mockInvoke.mock.calls.filter(([cmd]) => cmd === 'schema_list_databases')).toHaveLength(
      1,
    );
    expect(onDatabases).toHaveBeenCalledWith(['app']);
  });

  it('refreshes the cached tables on a later load', async () => {
    mockSchema({ app: ['users'] });
    await editorSchemaCache.load('conn-1');
    mockSchema({ app: ['users', 'new_table'] });
    await editorSchemaCache.load('conn-1');
    expect(editorSchemaCache.get('conn-1')?.tables.map((t) => t.name)).toEqual([
      'users',
      'new_table',
    ]);
  });

  it('keeps the previous entry when a refresh fails', async () => {
    mockSchema({ app: ['users'] });
    await editorSchemaCache.load('conn-1');
    mockInvoke.mockRejectedValue(new Error('connection lost'));
    await expect(editorSchemaCache.load('conn-1')).rejects.toThrow('connection lost');
    expect(editorSchemaCache.get('conn-1')?.tables).toEqual([{ database: 'app', name: 'users' }]);
  });
});
