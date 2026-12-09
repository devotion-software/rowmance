/**
 * Search filters shared by Global Search and the blank tab's table search.
 * Persisted to localStorage so the same filters apply in both places and
 * survive restarts.
 */
import type { DbType } from '$lib/types';

export type SearchKind = 'connection' | 'database' | 'schema' | 'table' | 'column';
export type MatchMode = 'strict' | 'normal' | 'fuzzy';
export type AccessFilter = 'readonly' | 'writable' | null;
export type ConnectedFilter = 'all' | 'connected';

/** The connection fields every search entry carries. */
export interface ConnectionFacts {
  dbType: DbType;
  readOnly: boolean;
  groupId: string | null;
  connectionId: string;
  tagIds: string[];
}

const STORAGE_KEY = 'globalSearch.filters';

function loadSaved(): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
  } catch {
    return {};
  }
}

const saved = typeof localStorage === 'undefined' ? {} : loadSaved();

const state = $state({
  kinds: (saved.filterKinds as SearchKind[]) ?? [],
  matchMode: (saved.matchMode as MatchMode) ?? 'normal',
  dbTypes: (saved.filterDbTypes as DbType[]) ?? [],
  access: (saved.filterAccess as AccessFilter) ?? null,
  connected: (saved.filterConnected as ConnectedFilter) ?? 'all',
  groups: (saved.filterGroups as string[]) ?? [],
  tags: (saved.filterTags as string[]) ?? [],
  databases: (saved.filterDatabases as string[]) ?? [],
  expanded: (saved.filtersExpanded as boolean) ?? true,
  excludedDbs: (saved.excludedDbs as string[]) ?? [],
  excludedTables: (saved.excludedTables as string[]) ?? [],
});

function persist(): void {
  if (typeof localStorage === 'undefined') return;
  localStorage.setItem(
    STORAGE_KEY,
    JSON.stringify({
      filterKinds: state.kinds,
      matchMode: state.matchMode,
      filterDbTypes: state.dbTypes,
      filterAccess: state.access,
      filterConnected: state.connected,
      filterGroups: state.groups,
      filterTags: state.tags,
      filterDatabases: state.databases,
      filtersExpanded: state.expanded,
      excludedDbs: state.excludedDbs,
      excludedTables: state.excludedTables,
    }),
  );
}

// Save whenever any filter changes. persist() reads every field, so the
// effect tracks them all.
if (typeof localStorage !== 'undefined') {
  $effect.root(() => {
    $effect(persist);
  });
}

/** `*` wildcard at either end; otherwise an exact, case-insensitive match. */
export function matchesExcludePattern(value: string, patterns: string[]): boolean {
  const v = value.toLowerCase();
  return patterns.some((p) => {
    const pat = p.toLowerCase();
    if (pat.startsWith('*') && pat.endsWith('*') && pat.length > 2) {
      return v.includes(pat.slice(1, -1));
    } else if (pat.startsWith('*')) {
      return v.endsWith(pat.slice(1));
    } else if (pat.endsWith('*')) {
      return v.startsWith(pat.slice(0, -1));
    }
    return v === pat;
  });
}

export function useSearchFilters() {
  return {
    /** Live, mutable filter values; changes are saved automatically. */
    state,

    get isActive(): boolean {
      return (
        state.kinds.length > 0 ||
        state.matchMode !== 'normal' ||
        state.dbTypes.length > 0 ||
        state.access !== null ||
        state.connected !== 'all' ||
        state.groups.length > 0 ||
        state.tags.length > 0 ||
        state.databases.length > 0 ||
        state.excludedDbs.length > 0 ||
        state.excludedTables.length > 0
      );
    },

    clear(): void {
      state.kinds = [];
      state.matchMode = 'normal';
      state.dbTypes = [];
      state.access = null;
      state.connected = 'all';
      state.groups = [];
      state.tags = [];
      state.databases = [];
      state.excludedDbs = [];
      state.excludedTables = [];
    },

    /** Connection-level filters: type, access, connected, folder and tags. */
    matchesConnection(c: ConnectionFacts, activeIds: Set<string>): boolean {
      if (state.dbTypes.length > 0 && !state.dbTypes.includes(c.dbType)) return false;
      if (state.access === 'readonly' && !c.readOnly) return false;
      if (state.access === 'writable' && c.readOnly) return false;
      if (state.connected === 'connected' && !activeIds.has(c.connectionId)) return false;
      if (state.groups.length > 0 && !state.groups.includes(c.groupId ?? 'ungrouped')) return false;
      if (state.tags.length > 0 && !c.tagIds.some((t) => state.tags.includes(t))) return false;
      return true;
    },

    /**
     * Database-level filters for an entry in `database` (and, for SQL Server,
     * `instanceDb`): the "only these databases" pick and the exclude patterns.
     */
    matchesDatabase(database: string, instanceDb?: string): boolean {
      const dbName = instanceDb ?? database;
      if (state.databases.length > 0 && !state.databases.includes(dbName)) return false;
      if (matchesExcludePattern(database, state.excludedDbs)) return false;
      if (instanceDb && matchesExcludePattern(instanceDb, state.excludedDbs)) return false;
      return true;
    },

    matchesTable(name: string): boolean {
      return !matchesExcludePattern(name, state.excludedTables);
    },

    get fuseOptions() {
      switch (state.matchMode) {
        case 'strict':
          return { threshold: 0, distance: 0, minMatchCharLength: 1, ignoreLocation: true };
        case 'fuzzy':
          return { threshold: 0.6, distance: 200, minMatchCharLength: 1, ignoreLocation: true };
        default:
          return { threshold: 0.4, distance: 100, minMatchCharLength: 1, ignoreLocation: false };
      }
    },
  };
}
