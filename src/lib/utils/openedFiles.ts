/**
 * Helpers for files opened from Finder, the shell or File > Open File:
 * deciding what kind of file it is and which connection to use for it.
 */
import type { ConnectionProfile, ConnectionProfileInput } from '$lib/types';

export type OpenedFileKind = { kind: 'sql' } | { kind: 'database'; dbType: string };

/** The file's name, without its folder. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** The file's name without its extension, used as a connection name. */
export function fileStem(path: string): string {
  const name = fileName(path);
  const stem = name.replace(/\.[^.]+$/, '');
  return stem || name;
}

function extension(path: string): string {
  const name = fileName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/**
 * What to do with an opened file: a `.sql` script, a database file one of the
 * engines can open (from its dialect's file extensions), or null if neither.
 */
export function classifyOpenedFile(
  path: string,
  fileExtensions: ReadonlyArray<{ ext: string; dbType: string }>,
): OpenedFileKind | null {
  const ext = extension(path);
  if (!ext) return null;
  if (ext === 'sql') return { kind: 'sql' };
  const match = fileExtensions.find((e) => e.ext.toLowerCase() === ext);
  return match ? { kind: 'database', dbType: match.dbType } : null;
}

/**
 * An existing connection to this database file, so opening the same file
 * again reuses it. A saved connection wins over an unsaved one; an unsaved one
 * only counts while it's open, since it disappears once disconnected.
 */
export function findFileConnection(
  profiles: ReadonlyArray<ConnectionProfile>,
  dbType: string,
  path: string,
  isActive: (id: string) => boolean,
): ConnectionProfile | undefined {
  const matches = profiles.filter((p) => p.dbType === dbType && p.host === path);
  return matches.find((p) => !p.unsaved) ?? matches.find((p) => isActive(p.id));
}

/** Input for an unsaved connection to a database file, named after the file. */
export function fileConnectionInput(path: string, dbType: string): ConnectionProfileInput {
  return { name: fileStem(path), dbType, host: path, port: 0, database: '', username: '' };
}

/**
 * The connection a `.sql` file opens against: the focused tab's, else the
 * first open one, else the first saved one (the editor can connect it later).
 */
export function pickSqlFileConnection(
  focusedConnectionId: string | null,
  profiles: ReadonlyArray<ConnectionProfile>,
  isActive: (id: string) => boolean,
): string | null {
  if (focusedConnectionId && profiles.some((p) => p.id === focusedConnectionId)) {
    return focusedConnectionId;
  }
  return profiles.find((p) => isActive(p.id))?.id ?? profiles.find((p) => !p.unsaved)?.id ?? null;
}

/** The fields of a profile that make up its input, e.g. to save an unsaved one. */
export function profileToInput(p: ConnectionProfile): ConnectionProfileInput {
  return {
    groupId: p.groupId,
    name: p.name,
    dbType: p.dbType,
    host: p.host,
    port: p.port,
    database: p.database,
    username: p.username,
    color: p.color,
    readOnly: p.readOnly,
    sshEnabled: p.sshEnabled,
    sshHost: p.sshHost,
    sshPort: p.sshPort,
    sshUser: p.sshUser,
    sshAuthType: p.sshAuthType,
    sshKeyPath: p.sshKeyPath,
    sslEnabled: p.sslEnabled,
    sslCaPath: p.sslCaPath,
    sslCertPath: p.sslCertPath,
    sslKeyPath: p.sslKeyPath,
    poolMax: p.poolMax,
    pingInterval: p.pingInterval,
    safeMode: p.safeMode,
    beforeConnectCommand: p.beforeConnectCommand,
    afterDisconnectCommand: p.afterDisconnectCommand,
  };
}
