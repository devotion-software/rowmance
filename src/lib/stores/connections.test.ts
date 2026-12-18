import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ConnectionProfile, ConnectionGroup, ConnectionProfileInput } from '$lib/types';

// Mocks are established fresh before each test via vi.doMock + vi.resetModules
// so that module-level $state is re-initialised and mock references stay current.

let useConnections: typeof import('./connections.svelte').useConnections;
let mockApi: {
  listConnections: ReturnType<typeof vi.fn>;
  listConnectionGroups: ReturnType<typeof vi.fn>;
  listActiveConnections: ReturnType<typeof vi.fn>;
  createConnection: ReturnType<typeof vi.fn>;
  updateConnection: ReturnType<typeof vi.fn>;
  deleteConnection: ReturnType<typeof vi.fn>;
  connectToDatabase: ReturnType<typeof vi.fn>;
  disconnectFromDatabase: ReturnType<typeof vi.fn>;
  reorderConnections: ReturnType<typeof vi.fn>;
  connectUnsaved: ReturnType<typeof vi.fn>;
  saveUnsavedConnection: ReturnType<typeof vi.fn>;
};

function makeProfile(overrides: Partial<ConnectionProfile> = {}): ConnectionProfile {
  return {
    id: 'p-1',
    groupId: null,
    name: 'Local Postgres',
    dbType: 'postgres',
    host: 'localhost',
    port: 5432,
    database: 'mydb',
    username: 'user',
    color: null,
    readOnly: false,
    sshEnabled: false,
    sshHost: null,
    sshPort: null,
    sshUser: null,
    sshAuthType: null,
    sshKeyPath: null,
    sslEnabled: false,
    sslCaPath: null,
    sslCertPath: null,
    sslKeyPath: null,
    poolMax: 5,
    pingInterval: null,
    safeMode: false,
    position: 0,
    createdAt: '2024-01-01T00:00:00Z',
    updatedAt: '2024-01-01T00:00:00Z',
    dialectInfo: {
      identifierOpen: '"',
      identifierClose: '"',
      identifierEscape: '""',
      usesSchema: true,
      dbLabel: 'Schema',
      hasInstanceDatabases: false,
      requiresDatabase: false,
      selectTop: false,
      booleanLiterals: true,
      usesIlike: true,
      backslashEscapes: false,
      castToText: 'CAST({col} AS TEXT)',
      supportsUserManagement: true,
      hostBasedUsers: false,
      supportsRoles: true,
      detectsSqlVariables: false,
      warnsTxDatabaseMismatch: false,
      displayName: 'PostgreSQL',
      defaultColumnType: 'SERIAL',
      commonColumnTypes: ['INTEGER', 'TEXT', 'VARCHAR(255)', 'BOOLEAN'],
      supportsAutoIncrement: false,
      supportsColumnComment: false,
      supportsChangeColumn: false,
      supportsRenameColumn: true,
      usesForeignKeyKeyword: false,
      dropIndexSyntax: 'schema_qualified',
      defaultNewColumnType: 'TEXT',
      usesDatabaseKeyword: false,
      dropSchemaCascade: true,
      isFileBased: false,
      defaultPort: 5432,
      urlSchemes: ['postgres', 'postgresql'],
      urlTemplate: 'postgres://{username}:{password}@{host}:{port}/{database}',
      fkViolation: null,
      editorDialect: 'postgresql',
      explainFormat: 'postgres_json',
      systemDatabases: ['postgres', 'template0', 'template1'],
      fileExtensions: [],
    },
    tags: [],
    defaultAccountName: null,
    accounts: [],
    activeAccountId: null,
    beforeConnectCommand: null,
    afterDisconnectCommand: null,
    ...overrides,
  };
}

function makeGroup(overrides: Partial<ConnectionGroup> = {}): ConnectionGroup {
  return { id: 'g-1', name: 'Production', parentId: null, position: 0, ...overrides };
}

const minimalInput: ConnectionProfileInput = {
  name: 'Test',
  dbType: 'postgres',
  host: 'localhost',
  port: 5432,
  database: 'db',
  username: 'user',
};

beforeEach(async () => {
  vi.resetModules();

  mockApi = {
    listConnections: vi.fn().mockResolvedValue([]),
    listConnectionGroups: vi.fn().mockResolvedValue([]),
    listActiveConnections: vi.fn().mockResolvedValue([]),
    createConnection: vi.fn(),
    updateConnection: vi.fn(),
    deleteConnection: vi.fn().mockResolvedValue(undefined),
    connectToDatabase: vi.fn().mockResolvedValue(undefined),
    disconnectFromDatabase: vi.fn().mockResolvedValue(undefined),
    reorderConnections: vi.fn().mockResolvedValue(undefined),
    connectUnsaved: vi.fn(),
    saveUnsavedConnection: vi.fn(),
  };

  vi.doMock('$lib/tauri/connections', () => mockApi);
  ({ useConnections } = await import('./connections.svelte'));
});

describe('initial state', () => {
  it('starts with empty profiles, groups, and active ids', () => {
    const store = useConnections();
    expect(store.profiles).toHaveLength(0);
    expect(store.groups).toHaveLength(0);
    expect(store.activeIds.size).toBe(0);
  });
});

describe('load()', () => {
  it('populates profiles, groups, and activeIds from the backend', async () => {
    const profile = makeProfile();
    const group = makeGroup();
    mockApi.listConnections.mockResolvedValue([profile]);
    mockApi.listConnectionGroups.mockResolvedValue([group]);
    mockApi.listActiveConnections.mockResolvedValue(['p-1']);

    const store = useConnections();
    await store.load();

    expect(store.profiles).toEqual([profile]);
    expect(store.groups).toEqual([group]);
    expect(store.activeIds).toEqual(new Set(['p-1']));
  });

  it('leaves activeIds empty when no connections are active', async () => {
    const store = useConnections();
    await store.load();
    expect(store.activeIds.size).toBe(0);
  });
});

describe('create()', () => {
  it('appends the new profile to local state', async () => {
    const created = makeProfile({ id: 'new-1', name: 'New' });
    mockApi.createConnection.mockResolvedValue(created);

    const store = useConnections();
    const result = await store.create(minimalInput);

    expect(result).toBe(created);
    expect(store.profiles).toEqual([created]);
    expect(mockApi.createConnection).toHaveBeenCalledWith(minimalInput);
  });
});

describe('update()', () => {
  it('replaces the matching profile in local state', async () => {
    const original = makeProfile({ id: 'u-1', name: 'Original' });
    const updated = makeProfile({ id: 'u-1', name: 'Updated' });
    mockApi.listConnections.mockResolvedValue([original]);
    mockApi.listActiveConnections.mockResolvedValue([]);
    mockApi.updateConnection.mockResolvedValue(updated);

    const store = useConnections();
    await store.load();
    await store.update('u-1', minimalInput);

    expect(store.profiles).toEqual([updated]);
    expect(store.profiles[0].name).toBe('Updated');
  });
});

describe('reorder()', () => {
  it('updates groupId and position in local state and calls the API', async () => {
    const a = makeProfile({ id: 'a', groupId: null, position: 0 });
    const b = makeProfile({ id: 'b', groupId: null, position: 1 });
    mockApi.listConnections.mockResolvedValue([a, b]);
    mockApi.listActiveConnections.mockResolvedValue([]);

    const store = useConnections();
    await store.load();
    const updates = [
      { id: 'b', groupId: null, position: 0 },
      { id: 'a', groupId: 'g-1', position: 0 },
    ];
    await store.reorder(updates);

    expect(store.getById('a')?.groupId).toBe('g-1');
    expect(store.getById('a')?.position).toBe(0);
    expect(store.getById('b')?.position).toBe(0);
    expect(mockApi.reorderConnections).toHaveBeenCalledWith(updates);
  });
});

describe('delete()', () => {
  it('removes the profile from local state', async () => {
    const profile = makeProfile({ id: 'd-1' });
    mockApi.listConnections.mockResolvedValue([profile]);
    mockApi.listActiveConnections.mockResolvedValue([]);

    const store = useConnections();
    await store.load();
    await store.delete('d-1');

    expect(store.profiles).toHaveLength(0);
    expect(mockApi.deleteConnection).toHaveBeenCalledWith('d-1');
  });

  it('disconnects before deleting if the connection is active', async () => {
    const profile = makeProfile({ id: 'active-1' });
    mockApi.listConnections.mockResolvedValue([profile]);
    mockApi.listActiveConnections.mockResolvedValue(['active-1']);

    const store = useConnections();
    await store.load();
    await store.delete('active-1');

    expect(mockApi.disconnectFromDatabase).toHaveBeenCalledWith('active-1', false);
    expect(mockApi.deleteConnection).toHaveBeenCalledWith('active-1');
    expect(store.activeIds.has('active-1')).toBe(false);
  });
});

describe('connect()', () => {
  it('adds the id to activeIds on success', async () => {
    const store = useConnections();
    await store.connect('c-1');

    expect(store.activeIds.has('c-1')).toBe(true);
    expect(mockApi.connectToDatabase).toHaveBeenCalledWith('c-1');
  });

  it('removes the id from connectingIds after a successful connect', async () => {
    const store = useConnections();
    await store.connect('c-1');
    expect(store.connectingIds.has('c-1')).toBe(false);
  });

  it('records the error and does not add to activeIds when the backend throws', async () => {
    mockApi.connectToDatabase.mockRejectedValue(new Error('refused'));

    const store = useConnections();
    await expect(store.connect('fail-1')).rejects.toThrow('refused');

    expect(store.activeIds.has('fail-1')).toBe(false);
    expect(store.errorIds.get('fail-1')).toBe('refused');
    expect(store.connectingIds.has('fail-1')).toBe(false);
  });

  it('clears a previous error for the id before attempting', async () => {
    mockApi.connectToDatabase.mockRejectedValueOnce(new Error('refused'));
    const store = useConnections();
    await expect(store.connect('err-id')).rejects.toThrow();
    expect(store.errorIds.has('err-id')).toBe(true);

    mockApi.connectToDatabase.mockResolvedValue(undefined);
    await store.connect('err-id');
    expect(store.errorIds.has('err-id')).toBe(false);
  });
});

describe('disconnect()', () => {
  it('removes the id from activeIds', async () => {
    const store = useConnections();
    await store.connect('dc-1');
    expect(store.activeIds.has('dc-1')).toBe(true);

    await store.disconnect('dc-1');
    expect(store.activeIds.has('dc-1')).toBe(false);
    expect(mockApi.disconnectFromDatabase).toHaveBeenCalledWith('dc-1', false);
  });
});

describe('toggleReadOnly()', () => {
  it('keeps the connection commands and reconnects without re-running them', async () => {
    const profile = makeProfile({
      id: 'ro-1',
      beforeConnectCommand: 'amo ssh',
      afterDisconnectCommand: 'amo ssh stop',
    });
    mockApi.listConnections.mockResolvedValue([profile]);
    mockApi.listActiveConnections.mockResolvedValue(['ro-1']);
    mockApi.updateConnection.mockResolvedValue({ ...profile, readOnly: true });

    const store = useConnections();
    await store.load();
    await store.toggleReadOnly('ro-1');

    expect(mockApi.updateConnection).toHaveBeenCalledWith(
      'ro-1',
      expect.objectContaining({
        readOnly: true,
        beforeConnectCommand: 'amo ssh',
        afterDisconnectCommand: 'amo ssh stop',
      }),
    );
    expect(mockApi.disconnectFromDatabase).toHaveBeenCalledWith('ro-1', true);
    expect(mockApi.connectToDatabase).toHaveBeenCalledWith('ro-1');
  });
});

describe('isActive()', () => {
  it('returns true for an active id and false otherwise', async () => {
    const store = useConnections();
    await store.connect('chk-1');
    expect(store.isActive('chk-1')).toBe(true);
    expect(store.isActive('other')).toBe(false);
  });
});

describe('getById()', () => {
  it('returns the matching profile', async () => {
    const profile = makeProfile({ id: 'find-1' });
    mockApi.listConnections.mockResolvedValue([profile]);
    mockApi.listActiveConnections.mockResolvedValue([]);

    const store = useConnections();
    await store.load();

    expect(store.getById('find-1')).toStrictEqual(profile);
  });

  it('returns undefined for an unknown id', async () => {
    const store = useConnections();
    await store.load();
    expect(store.getById('nope')).toBeUndefined();
  });
});

describe('unsaved connections', () => {
  const fileInput: ConnectionProfileInput = {
    name: 'shop',
    dbType: 'sqlite',
    host: '/data/shop.sqlite',
    port: 0,
    database: '',
    username: '',
  };
  const fileProfile = () =>
    makeProfile({ id: 'tmp-1', name: 'shop', dbType: 'sqlite', host: '/data/shop.sqlite' });

  it('saveUnsaved() saves it under the same id and keeps it connected', async () => {
    mockApi.connectUnsaved.mockResolvedValue(fileProfile());
    mockApi.saveUnsavedConnection.mockImplementation(async (id: string) => ({
      ...fileProfile(),
      id,
    }));

    const store = useConnections();
    await store.connectUnsaved(fileInput);
    expect(store.getById('tmp-1')?.unsaved).toBe(true);

    const saved = await store.saveUnsaved('tmp-1');

    expect(mockApi.saveUnsavedConnection).toHaveBeenCalledWith(
      'tmp-1',
      expect.objectContaining({ name: 'shop', dbType: 'sqlite', host: '/data/shop.sqlite' }),
    );
    expect(saved.unsaved).toBeUndefined();
    expect(store.profiles).toHaveLength(1);
    expect(store.getById('tmp-1')?.unsaved).toBeUndefined();
    expect(store.isActive('tmp-1')).toBe(true);
    expect(mockApi.connectToDatabase).not.toHaveBeenCalled();
    expect(mockApi.disconnectFromDatabase).not.toHaveBeenCalled();
  });

  it('saveUnsaved() rejects a connection that is already saved', async () => {
    mockApi.listConnections.mockResolvedValue([makeProfile({ id: 's-1' })]);
    const store = useConnections();
    await store.load();
    await expect(store.saveUnsaved('s-1')).rejects.toThrow();
    expect(mockApi.saveUnsavedConnection).not.toHaveBeenCalled();
  });

  it('load() keeps an unsaved connection opened while it was loading', async () => {
    let finishList: (profiles: ConnectionProfile[]) => void = () => {};
    mockApi.listConnections.mockReturnValue(new Promise((r) => (finishList = r)));
    mockApi.connectUnsaved.mockResolvedValue(fileProfile());

    const store = useConnections();
    const loading = store.load();
    await store.connectUnsaved(fileInput);
    finishList([makeProfile({ id: 's-1' })]);
    await loading;

    expect(store.profiles.map((p) => p.id)).toEqual(['s-1', 'tmp-1']);
    expect(store.isActive('tmp-1')).toBe(true);
  });

  it('whenLoaded() waits for the load in progress', async () => {
    let finishList: (profiles: ConnectionProfile[]) => void = () => {};
    mockApi.listConnections.mockReturnValue(new Promise((r) => (finishList = r)));

    const store = useConnections();
    void store.load();
    let done = false;
    const waiting = store.whenLoaded().then(() => (done = true));
    await Promise.resolve();
    expect(done).toBe(false);
    finishList([makeProfile({ id: 's-1' })]);
    await waiting;
    expect(store.getById('s-1')).toBeDefined();
  });
});
