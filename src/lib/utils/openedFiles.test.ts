import { describe, it, expect } from 'vitest';
import type { ConnectionProfile } from '$lib/types';
import {
  classifyOpenedFile,
  fileConnectionInput,
  fileName,
  fileStem,
  findFileConnection,
  pickSqlFileConnection,
  profileToInput,
} from './openedFiles';

const exts = [
  { ext: 'sqlite', dbType: 'sqlite' },
  { ext: 'db', dbType: 'sqlite' },
  { ext: 'sqlite3', dbType: 'sqlite' },
];

function profile(overrides: Partial<ConnectionProfile>): ConnectionProfile {
  return {
    id: 'p',
    groupId: null,
    name: 'p',
    dbType: 'sqlite',
    host: '/data/a.sqlite',
    port: 0,
    database: '',
    username: '',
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
    createdAt: '',
    updatedAt: '',
    dialectInfo: {} as ConnectionProfile['dialectInfo'],
    tags: [],
    defaultAccountName: null,
    accounts: [],
    activeAccountId: null,
    beforeConnectCommand: null,
    afterDisconnectCommand: null,
    ...overrides,
  };
}

describe('fileName / fileStem', () => {
  it('strips the folder and extension', () => {
    expect(fileName('/Users/me/My Data.sqlite')).toBe('My Data.sqlite');
    expect(fileStem('/Users/me/My Data.sqlite')).toBe('My Data');
    expect(fileStem('C:\\data\\shop.db')).toBe('shop');
    expect(fileStem('/x/archive.tar.db')).toBe('archive.tar');
  });

  it('keeps a dotfile name whole', () => {
    expect(fileStem('/x/.db')).toBe('.db');
  });
});

describe('classifyOpenedFile', () => {
  it('recognises SQL scripts, case-insensitively', () => {
    expect(classifyOpenedFile('/x/query.sql', exts)).toEqual({ kind: 'sql' });
    expect(classifyOpenedFile('/x/QUERY.SQL', exts)).toEqual({ kind: 'sql' });
  });

  it('recognises database files from the dialect extensions', () => {
    expect(classifyOpenedFile('/x/a.sqlite', exts)).toEqual({ kind: 'database', dbType: 'sqlite' });
    expect(classifyOpenedFile('/x/a.DB', exts)).toEqual({ kind: 'database', dbType: 'sqlite' });
  });

  it('returns null for anything else', () => {
    expect(classifyOpenedFile('/x/a.txt', exts)).toBeNull();
    expect(classifyOpenedFile('/x/sql', exts)).toBeNull();
    expect(classifyOpenedFile('/x/.sql', exts)).toBeNull();
    expect(classifyOpenedFile('/x/a.sqlite', [])).toBeNull();
  });
});

describe('findFileConnection', () => {
  const path = '/data/a.sqlite';
  const active = (ids: string[]) => (id: string) => ids.includes(id);

  it('reuses an open unsaved connection to the same file', () => {
    const tmp = profile({ id: 'tmp', host: path, unsaved: true });
    expect(findFileConnection([tmp], 'sqlite', path, active(['tmp']))).toBe(tmp);
  });

  it('prefers a saved connection to the same file', () => {
    const tmp = profile({ id: 'tmp', host: path, unsaved: true });
    const saved = profile({ id: 'saved', host: path });
    expect(findFileConnection([tmp, saved], 'sqlite', path, active(['tmp']))).toBe(saved);
  });

  it('ignores other files, other engines and closed unsaved connections', () => {
    const profiles = [
      profile({ id: 'other', host: '/data/b.sqlite' }),
      profile({ id: 'pg', host: path, dbType: 'postgres' }),
      profile({ id: 'tmp', host: path, unsaved: true }),
    ];
    expect(findFileConnection(profiles, 'sqlite', path, active([]))).toBeUndefined();
  });
});

describe('fileConnectionInput', () => {
  it('names the connection after the file', () => {
    expect(fileConnectionInput('/data/shop.sqlite', 'sqlite')).toEqual({
      name: 'shop',
      dbType: 'sqlite',
      host: '/data/shop.sqlite',
      port: 0,
      database: '',
      username: '',
    });
  });
});

describe('pickSqlFileConnection', () => {
  const a = profile({ id: 'a' });
  const b = profile({ id: 'b' });
  const tmp = profile({ id: 'tmp', unsaved: true });

  it("uses the focused tab's connection", () => {
    expect(pickSqlFileConnection('b', [a, b], () => false)).toBe('b');
  });

  it('falls back to the first open connection', () => {
    expect(pickSqlFileConnection(null, [a, b], (id) => id === 'b')).toBe('b');
    expect(pickSqlFileConnection('gone', [a, b], (id) => id === 'b')).toBe('b');
  });

  it('falls back to the first saved connection when none is open', () => {
    expect(pickSqlFileConnection(null, [tmp, a], () => false)).toBe('a');
  });

  it('returns null with no connections', () => {
    expect(pickSqlFileConnection(null, [], () => false)).toBeNull();
  });
});

describe('profileToInput', () => {
  it('copies the profile settings', () => {
    const p = profile({ name: 'shop', readOnly: true, color: '#f00' });
    expect(profileToInput(p)).toMatchObject({
      name: 'shop',
      dbType: 'sqlite',
      host: '/data/a.sqlite',
      readOnly: true,
      color: '#f00',
    });
  });
});
