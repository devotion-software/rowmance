/**
 * Connections store.
 * Manages the list of saved connection profiles and tracks which connections
 * are currently active (i.e. have an open pool in the Rust backend).
 */
import { untrack } from 'svelte';
import type {
  ConnectionAccount,
  ConnectionProfile,
  ConnectionGroup,
  ConnectionProfileInput,
} from '$lib/types';
import * as api from '$lib/tauri/connections';
import { errorMessage } from '$lib/utils/errors';
import { profileToInput } from '$lib/utils/openedFiles';

// ── State ─────────────────────────────────────────────────────────────────────

let profiles = $state<ConnectionProfile[]>([]);
let groups = $state<ConnectionGroup[]>([]);
let activeIds = $state<Set<string>>(new Set());
let connectingIds = $state<Set<string>>(new Set());
let errorIds = $state<Map<string, string>>(new Map());
let connectedAt = $state<Map<string, Date>>(new Map());
let transactionIds = $state<Set<string>>(new Set());
let txQueries = $state<Map<string, string[]>>(new Map());
let txDatabases = $state<Map<string, string | undefined>>(new Map());
let loading: Promise<void> | null = null;

async function loadProfiles(): Promise<void> {
  let loaded: ConnectionProfile[];
  [loaded, groups] = await Promise.all([api.listConnections(), api.listConnectionGroups()]);
  const ids = await api.listActiveConnections();
  // Read after the awaits, so an unsaved connection opened meanwhile (e.g. a
  // file opened at launch) is kept. Untracked, so the effect that called
  // load() doesn't come to depend on the state it writes and loop.
  const [previousProfiles, previousActive] = untrack(() => [profiles, activeIds] as const);
  // Unsaved connections live only in the backend's in-memory pool registry,
  // never in SQLite, so `listConnections()` won't return them — preserve any
  // still active, and drop any that have since been disconnected.
  const unsavedProfiles = previousProfiles.filter(
    (p) => p.unsaved && (ids.includes(p.id) || previousActive.has(p.id)),
  );
  activeIds = new Set([...ids, ...unsavedProfiles.map((p) => p.id)]);
  const now = new Date();
  connectedAt = new Map([...activeIds].map((id) => [id, now]));
  profiles = [...loaded, ...unsavedProfiles];
}

// ── Public interface ──────────────────────────────────────────────────────────

export function useConnections() {
  return {
    get profiles() {
      return profiles;
    },
    get groups() {
      return groups;
    },
    get activeIds() {
      return activeIds;
    },
    get connectingIds() {
      return connectingIds;
    },
    get errorIds() {
      return errorIds;
    },

    /** Load all profiles and groups from the backend. Call once at startup. */
    load(): Promise<void> {
      loading = loadProfiles();
      return loading;
    },

    /** Resolves once the latest load() has finished (or failed). */
    async whenLoaded(): Promise<void> {
      await loading?.catch(() => {});
    },

    /** Create a new connection profile. */
    async create(input: ConnectionProfileInput): Promise<ConnectionProfile> {
      const created = await api.createConnection(input);
      profiles = [...profiles, created];
      return created;
    },

    /** Update an existing connection profile. */
    async update(id: string, input: ConnectionProfileInput): Promise<ConnectionProfile> {
      const updated = await api.updateConnection(id, input);
      profiles = profiles.map((p) => (p.id === id ? updated : p));
      return updated;
    },

    /**
     * Toggle read-only mode for a connection. Reconnects the pool if active.
     * Read-only and Safe Mode are mutually exclusive — enabling one disables the other.
     */
    async toggleReadOnly(id: string): Promise<void> {
      const profile = profiles.find((p) => p.id === id);
      if (!profile) return;
      const wasActive = activeIds.has(id);
      const newReadOnly = !profile.readOnly;
      const updated = await api.updateConnection(id, {
        name: profile.name,
        dbType: profile.dbType,
        host: profile.host,
        port: profile.port,
        database: profile.database,
        username: profile.username,
        color: profile.color,
        readOnly: newReadOnly,
        groupId: profile.groupId,
        sshEnabled: profile.sshEnabled,
        sshHost: profile.sshHost,
        sshPort: profile.sshPort,
        sshUser: profile.sshUser,
        sshAuthType: profile.sshAuthType,
        sshKeyPath: profile.sshKeyPath,
        sslEnabled: profile.sslEnabled,
        sslCaPath: profile.sslCaPath,
        sslCertPath: profile.sslCertPath,
        sslKeyPath: profile.sslKeyPath,
        poolMax: profile.poolMax,
        safeMode: newReadOnly ? false : profile.safeMode,
        beforeConnectCommand: profile.beforeConnectCommand,
        afterDisconnectCommand: profile.afterDisconnectCommand,
      });
      profiles = profiles.map((p) => (p.id === id ? updated : p));
      if (wasActive) {
        await this.disconnect(id, true);
        await this.connect(id);
      }
    },

    /**
     * Toggle Safe Mode for a connection (warn before running mutating SQL).
     * Read-only and Safe Mode are mutually exclusive — enabling one disables the other.
     * Reconnects the pool if active and read-only actually changed as a result.
     */
    async toggleSafeMode(id: string): Promise<void> {
      const profile = profiles.find((p) => p.id === id);
      if (!profile) return;
      const wasActive = activeIds.has(id);
      const newSafeMode = !profile.safeMode;
      const newReadOnly = newSafeMode ? false : profile.readOnly;
      const updated = await api.updateConnection(id, {
        name: profile.name,
        dbType: profile.dbType,
        host: profile.host,
        port: profile.port,
        database: profile.database,
        username: profile.username,
        color: profile.color,
        readOnly: newReadOnly,
        groupId: profile.groupId,
        sshEnabled: profile.sshEnabled,
        sshHost: profile.sshHost,
        sshPort: profile.sshPort,
        sshUser: profile.sshUser,
        sshAuthType: profile.sshAuthType,
        sshKeyPath: profile.sshKeyPath,
        sslEnabled: profile.sslEnabled,
        sslCaPath: profile.sslCaPath,
        sslCertPath: profile.sslCertPath,
        sslKeyPath: profile.sslKeyPath,
        poolMax: profile.poolMax,
        safeMode: newSafeMode,
        beforeConnectCommand: profile.beforeConnectCommand,
        afterDisconnectCommand: profile.afterDisconnectCommand,
      });
      profiles = profiles.map((p) => (p.id === id ? updated : p));
      if (wasActive && newReadOnly !== profile.readOnly) {
        await this.disconnect(id, true);
        await this.connect(id);
      }
    },

    /** Replace a connection's extra accounts and the default account's label. */
    async setAccounts(
      id: string,
      defaultAccountName: string | null,
      accounts: ConnectionAccount[],
    ): Promise<ConnectionProfile> {
      const updated = await api.setConnectionAccounts(id, defaultAccountName, accounts);
      profiles = profiles.map((p) => (p.id === id ? updated : p));
      return updated;
    },

    /**
     * Switch the account a connection logs in with (null = default account).
     * An open connection is reconnected so the new account takes effect.
     */
    async switchAccount(id: string, accountId: string | null): Promise<void> {
      const wasActive = activeIds.has(id);
      const updated = await api.setActiveAccount(id, accountId);
      profiles = profiles.map((p) => (p.id === id ? updated : p));
      if (wasActive) {
        await this.disconnect(id, true);
        await this.connect(id);
      }
    },

    /** Replace the full set of tags attached to a connection. */
    async setTags(id: string, tagIds: string[]): Promise<ConnectionProfile> {
      const updated = await api.setConnectionTags(id, tagIds);
      profiles = profiles.map((p) => (p.id === id ? updated : p));
      return updated;
    },

    /**
     * Reorder connection profiles, optionally moving them between groups.
     * `updates` need only include the profiles whose group or position changed.
     */
    async reorder(
      updates: { id: string; groupId: string | null; position: number }[],
    ): Promise<void> {
      const byId = new Map(updates.map((u) => [u.id, u]));
      profiles = profiles.map((p) => {
        const u = byId.get(p.id);
        return u ? { ...p, groupId: u.groupId, position: u.position } : p;
      });
      await api.reorderConnections(updates);
    },

    /**
     * Reorder connection groups, optionally moving them to a new parent group.
     * `updates` need only include the groups whose parent or position changed.
     */
    async reorderGroups(
      updates: { id: string; parentId: string | null; position: number }[],
    ): Promise<void> {
      const byId = new Map(updates.map((u) => [u.id, u]));
      groups = groups.map((g) => {
        const u = byId.get(g.id);
        return u ? { ...g, parentId: u.parentId, position: u.position } : g;
      });
      await api.reorderConnectionGroups(updates);
    },

    /** Delete a connection profile and disconnect if active. */
    async delete(id: string): Promise<void> {
      if (activeIds.has(id)) {
        await this.disconnect(id);
      }
      await api.deleteConnection(id);
      profiles = profiles.filter((p) => p.id !== id);
    },

    /** Open a connection pool for a profile. */
    async connect(id: string): Promise<void> {
      connectingIds = new Set([...connectingIds, id]);
      errorIds = new Map([...errorIds].filter(([k]) => k !== id));

      try {
        await api.connectToDatabase(id);
        activeIds = new Set([...activeIds, id]);
        connectedAt = new Map([...connectedAt, [id, new Date()]]);
      } catch (err) {
        const message = errorMessage(err);
        errorIds = new Map([...errorIds, [id, message]]);
        throw err;
      } finally {
        connectingIds = new Set([...connectingIds].filter((i) => i !== id));
      }
    },

    /**
     * Connect using raw input without persisting a profile to SQLite.
     * The returned profile is added to the local list only, tagged `unsaved`,
     * and is removed again as soon as it disconnects.
     */
    async connectUnsaved(
      input: ConnectionProfileInput,
      password?: string,
      sshPassword?: string,
    ): Promise<ConnectionProfile> {
      const created = await api.connectUnsaved(input, password, sshPassword);
      const profile: ConnectionProfile = { ...created, unsaved: true };
      profiles = [...profiles, profile];
      activeIds = new Set([...activeIds, profile.id]);
      connectedAt = new Map([...connectedAt, [profile.id, new Date()]]);
      return profile;
    },

    /**
     * Save an unsaved connection as a normal profile. It keeps its id, so it
     * stays connected and its tree and tabs carry on.
     */
    async saveUnsaved(id: string): Promise<ConnectionProfile> {
      const profile = profiles.find((p) => p.id === id);
      if (!profile?.unsaved) throw new Error('This connection is already saved.');
      const saved = await api.saveUnsavedConnection(id, profileToInput(profile));
      profiles = profiles.map((p) => (p.id === id ? saved : p));
      return saved;
    },

    /**
     * Close the connection pool for a profile. Pass `reconnecting` when it will
     * be reopened straight away, so its before/after commands don't run again.
     */
    async disconnect(id: string, reconnecting = false): Promise<void> {
      await api.disconnectFromDatabase(id, reconnecting);
      activeIds = new Set([...activeIds].filter((i) => i !== id));
      connectedAt = new Map([...connectedAt].filter(([k]) => k !== id));
      transactionIds = new Set([...transactionIds].filter((i) => i !== id));
      if (profiles.find((p) => p.id === id)?.unsaved) {
        profiles = profiles.filter((p) => p.id !== id);
      }
    },

    /** Update local state when the backend has already disconnected (e.g. SSH dropped). */
    markDisconnected(id: string): void {
      activeIds = new Set([...activeIds].filter((i) => i !== id));
      connectedAt = new Map([...connectedAt].filter(([k]) => k !== id));
      transactionIds = new Set([...transactionIds].filter((i) => i !== id));
      if (profiles.find((p) => p.id === id)?.unsaved) {
        profiles = profiles.filter((p) => p.id !== id);
      }
    },

    /** Check whether a given profile ID is currently connected. */
    isActive(id: string): boolean {
      return activeIds.has(id);
    },

    /** Check whether a transaction is active for the given connection. */
    isTransactionActive(id: string): boolean {
      return transactionIds.has(id);
    },

    /** Mark a transaction as started or ended for the given connection. */
    setTransactionActive(id: string, active: boolean, database?: string): void {
      if (active) {
        transactionIds = new Set([...transactionIds, id]);
        txQueries = new Map([...txQueries, [id, []]]);
        txDatabases = new Map([...txDatabases, [id, database]]);
      } else {
        transactionIds = new Set([...transactionIds].filter((i) => i !== id));
        txQueries = new Map([...txQueries].filter(([k]) => k !== id));
        txDatabases = new Map([...txDatabases].filter(([k]) => k !== id));
      }
    },

    /** Return the database the active transaction was started on, or undefined. */
    getTxDatabase(id: string): string | undefined {
      return txDatabases.get(id);
    },

    /** Append a SQL string to the transaction query log for the given connection. */
    addTxQuery(id: string, sql: string): void {
      const existing = txQueries.get(id) ?? [];
      txQueries = new Map([...txQueries, [id, [...existing, sql]]]);
    },

    /** Return the list of queries run during the active transaction, or an empty array. */
    getTxQueries(id: string): string[] {
      return txQueries.get(id) ?? [];
    },

    /** Return the profile with the given ID, or undefined. */
    getById(id: string): ConnectionProfile | undefined {
      return profiles.find((p) => p.id === id);
    },

    /** Return the timestamp when this connection was established, or undefined. */
    getConnectedAt(id: string): Date | undefined {
      return connectedAt.get(id);
    },
  };
}
