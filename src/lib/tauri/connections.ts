/** Typed wrappers around the Tauri `connections::*` commands. */
import { invoke } from '@tauri-apps/api/core';
import type {
  ConnectionAccount,
  ConnectionProfile,
  ConnectionProfileInput,
  ConnectionGroup,
  ConnectionGroupInput,
  ConnectionTestResult,
  DialectInfo,
} from '$lib/types';

export interface DialectEntry {
  dbType: string;
  dialect: DialectInfo;
}

export async function listConnections(): Promise<ConnectionProfile[]> {
  return invoke<ConnectionProfile[]>('connections_list');
}

export async function createConnection(input: ConnectionProfileInput): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_create', { input });
}

export async function updateConnection(
  id: string,
  input: ConnectionProfileInput,
): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_update', { id, input });
}

export async function deleteConnection(id: string): Promise<void> {
  return invoke<void>('connections_delete', { id });
}

export interface ConnectionReorderItem {
  id: string;
  groupId: string | null;
  position: number;
}

export async function reorderConnections(updates: ConnectionReorderItem[]): Promise<void> {
  return invoke<void>('connections_reorder', { updates });
}

/** Test a saved connection. `accountId` picks an extra account to test;
 * omit it for the default account. */
export async function testConnection(
  id: string,
  password?: string,
  accountId?: string,
): Promise<ConnectionTestResult> {
  return invoke<ConnectionTestResult>('connections_test', { id, password, accountId });
}

/** Test a connection from form input. `connectionId` is the saved connection
 * being edited, if any — its before/after commands are skipped while it's open. */
export async function testConnectionUnsaved(
  input: ConnectionProfileInput,
  password?: string,
  sshPassword?: string,
  connectionId?: string,
): Promise<ConnectionTestResult> {
  return invoke<ConnectionTestResult>('connections_test_unsaved', {
    input,
    password,
    sshPassword,
    connectionId,
  });
}

export async function connectToDatabase(id: string): Promise<void> {
  return invoke<void>('connections_connect', { id });
}

/** Connect using raw input without persisting a profile — used by the
 * "Don't save this connection" option in the connection form. */
export async function connectUnsaved(
  input: ConnectionProfileInput,
  password?: string,
  sshPassword?: string,
): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_connect_unsaved', {
    input,
    password,
    sshPassword,
  });
}

/** Save a connection opened with `connectUnsaved` as a normal profile. It keeps
 * the same id, so it stays connected and its tabs carry on. */
export async function saveUnsavedConnection(
  id: string,
  input: ConnectionProfileInput,
): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_save_unsaved', { id, input });
}

/** Close a connection. `keepHooks` skips its after-disconnecting command
 * (and the next connect's before-command) because it's about to reconnect. */
export async function disconnectFromDatabase(id: string, keepHooks?: boolean): Promise<void> {
  return invoke<void>('connections_disconnect', { id, keepHooks });
}

export async function listActiveConnections(): Promise<string[]> {
  return invoke<string[]>('connections_list_active');
}

export async function listConnectionGroups(): Promise<ConnectionGroup[]> {
  return invoke<ConnectionGroup[]>('connection_groups_list');
}

export async function createConnectionGroup(
  name: string,
  parentId?: string,
): Promise<ConnectionGroup> {
  return invoke<ConnectionGroup>('connection_groups_create', { input: { name, parentId } });
}

export async function updateConnectionGroup(
  id: string,
  input: ConnectionGroupInput,
): Promise<ConnectionGroup> {
  return invoke<ConnectionGroup>('connection_groups_update', { id, input });
}

export async function deleteConnectionGroup(id: string): Promise<void> {
  return invoke<void>('connection_groups_delete', { id });
}

export interface GroupReorderItem {
  id: string;
  parentId: string | null;
  position: number;
}

export async function reorderConnectionGroups(updates: GroupReorderItem[]): Promise<void> {
  return invoke<void>('connection_groups_reorder', { updates });
}

export interface ConnectionImportResult {
  imported: number;
}

export async function exportConnections(
  ids: string[],
  filePath: string,
  includeSensitive: boolean,
): Promise<void> {
  return invoke<void>('connections_export', { ids, filePath, includeSensitive });
}

/** The shell commands of a connection in an import file. */
export interface ImportedConnectionCommands {
  name: string;
  beforeConnectCommand: string | null;
  afterDisconnectCommand: string | null;
}

/** Lists the connections in an import file that have before/after shell commands. */
export async function previewConnectionImport(
  filePath: string,
): Promise<ImportedConnectionCommands[]> {
  return invoke<ImportedConnectionCommands[]>('connections_import_preview', { filePath });
}

/**
 * Imports the connections in a file. Their before/after shell commands are
 * dropped unless `importCommands` is true.
 */
export async function importConnections(
  filePath: string,
  importCommands = false,
): Promise<ConnectionImportResult> {
  return invoke<ConnectionImportResult>('connections_import', { filePath, importCommands });
}

export async function getConnectionDbUrl(id: string): Promise<string> {
  return invoke<string>('connections_get_db_url', { id });
}

export async function copyConnectionDbUrlToClipboard(id: string): Promise<void> {
  return invoke<void>('connections_copy_db_url_to_clipboard', { id });
}

export async function duplicateConnection(id: string): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_duplicate', { id });
}

export async function listDialects(): Promise<DialectEntry[]> {
  return invoke<DialectEntry[]>('connections_list_dialects');
}

/** Replace a connection's extra accounts and the default account's label. */
export async function setConnectionAccounts(
  id: string,
  defaultAccountName: string | null,
  accounts: ConnectionAccount[],
): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_set_accounts', {
    id,
    defaultAccountName,
    accounts,
  });
}

/** Choose which account a connection logs in with (null = default account). */
export async function setActiveAccount(
  id: string,
  accountId: string | null,
): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_set_active_account', { id, accountId });
}

export async function setConnectionTags(id: string, tagIds: string[]): Promise<ConnectionProfile> {
  return invoke<ConnectionProfile>('connections_set_tags', { id, tagIds });
}
