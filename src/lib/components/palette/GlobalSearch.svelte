<!--
  GlobalSearch — opens from the titlebar search button.
  Searches connections, databases, schemas, tables, and columns.
  Schema data loads progressively on mount.
-->
<script lang="ts">
  import Fuse from 'fuse.js';
  import { onMount } from 'svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { usePanels } from '$lib/stores/panels.svelte';
  import { focusTrap } from '$lib/utils/focus-trap';
  import { useGlobalSearchCache } from '$lib/stores/globalSearchCache.svelte';
  import type { DbType } from '$lib/types';
  import SearchIcon from '$lib/components/icons/SearchIcon.svelte';
  import SpinnerIcon from '$lib/components/icons/SpinnerIcon.svelte';
  import FilterIcon from '$lib/components/icons/FilterIcon.svelte';
  import MultiSelect from '$lib/components/ui/MultiSelect.svelte';
  import LinkIcon from '$lib/components/icons/LinkIcon.svelte';
  import DbIcon from '$lib/components/icons/DbIcon.svelte';
  import TableIcon from '$lib/components/icons/TableIcon.svelte';
  import ListIcon from '$lib/components/icons/ListIcon.svelte';
  import SchemaIcon from '$lib/components/icons/SchemaIcon.svelte';

  interface Props {
    onclose: () => void;
  }

  const { onclose }: Props = $props();

  const connections = useConnections();
  const panels = usePanels();
  const searchCache = useGlobalSearchCache();

  let query = $state('');
  let selectedIndex = $state(0);
  let inputEl = $state<HTMLInputElement | undefined>(undefined);
  type Kind = 'connection' | 'database' | 'schema' | 'table' | 'column';
  type MatchMode = 'strict' | 'normal' | 'fuzzy';
  type AccessFilter = 'readonly' | 'writable' | null;
  type ConnectedFilter = 'all' | 'connected';

  const STORAGE_KEY = 'globalSearch.filters';

  function loadSaved(): Record<string, unknown> {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    } catch {
      return {};
    }
  }

  const saved = loadSaved();

  let filterKinds = $state<Kind[]>((saved.filterKinds as Kind[]) ?? []);
  let matchMode = $state<MatchMode>((saved.matchMode as MatchMode) ?? 'normal');
  let filterDbTypes = $state<DbType[]>((saved.filterDbTypes as DbType[]) ?? []);
  let filterAccess = $state<AccessFilter>((saved.filterAccess as AccessFilter) ?? null);
  let filterConnected = $state<ConnectedFilter>(
    (saved.filterConnected as ConnectedFilter) ?? 'all',
  );
  let filterGroups = $state<string[]>((saved.filterGroups as string[]) ?? []);
  let filtersExpanded = $state<boolean>((saved.filtersExpanded as boolean) ?? true);
  let excludedDbs = $state<string[]>((saved.excludedDbs as string[]) ?? []);
  let excludedTables = $state<string[]>((saved.excludedTables as string[]) ?? []);
  let excludeDbInput = $state('');
  let excludeTableInput = $state('');

  $effect(() => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        filterKinds,
        matchMode,
        filterDbTypes,
        filterAccess,
        filterConnected,
        filterGroups,
        filtersExpanded,
        excludedDbs,
        excludedTables,
      }),
    );
  });

  const isFiltersActive = $derived(
    filterKinds.length > 0 ||
      matchMode !== 'normal' ||
      filterDbTypes.length > 0 ||
      filterAccess !== null ||
      filterConnected !== 'all' ||
      filterGroups.length > 0 ||
      excludedDbs.length > 0 ||
      excludedTables.length > 0,
  );

  function clearFilters() {
    filterKinds = [];
    matchMode = 'normal';
    filterDbTypes = [];
    filterAccess = null;
    filterConnected = 'all';
    filterGroups = [];
    excludedDbs = [];
    excludedTables = [];
    inputEl?.focus();
  }

  function matchesExcludePattern(value: string, patterns: string[]): boolean {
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

  function addExcludeDb() {
    const val = excludeDbInput.trim();
    if (val && !excludedDbs.includes(val)) {
      excludedDbs = [...excludedDbs, val];
    }
    excludeDbInput = '';
  }

  function addExcludeTable() {
    const val = excludeTableInput.trim();
    if (val && !excludedTables.includes(val)) {
      excludedTables = [...excludedTables, val];
    }
    excludeTableInput = '';
  }

  function removeExcludeDb(pattern: string) {
    excludedDbs = excludedDbs.filter((p) => p !== pattern);
    inputEl?.focus();
  }

  function removeExcludeTable(pattern: string) {
    excludedTables = excludedTables.filter((p) => p !== pattern);
    inputEl?.focus();
  }

  const hasSchemaCapableConnections = $derived(
    connections.profiles.some((p) => p.dialectInfo.hasInstanceDatabases),
  );

  const kindOptions = $derived.by<Array<{ label: string; value: Kind }>>(() => [
    { label: 'Connections', value: 'connection' },
    { label: 'Databases', value: 'database' },
    ...(hasSchemaCapableConnections ? [{ label: 'Schemas', value: 'schema' as const }] : []),
    { label: 'Tables', value: 'table' },
    { label: 'Columns', value: 'column' },
  ]);

  const matchOptions: Array<{ label: string; value: MatchMode; title: string }> = [
    { label: 'Strict', value: 'strict', title: 'Near-exact matches only' },
    { label: 'Normal', value: 'normal', title: 'Balanced fuzzy matching' },
    { label: 'Fuzzy', value: 'fuzzy', title: 'Loose matching — more results' },
  ];

  const availableDbTypes = $derived([...new Set(connections.profiles.map((p) => p.dbType))].sort());

  const dbTypeOptions = $derived(
    availableDbTypes.map((dt) => ({
      value: dt,
      label: connections.profiles.find((p) => p.dbType === dt)?.dialectInfo?.displayName ?? dt,
    })),
  );

  const hasAnyGroup = $derived(connections.profiles.some((p) => p.groupId !== null));

  const usedGroupIds = $derived(
    new Set(connections.profiles.map((p) => p.groupId).filter(Boolean)),
  );

  const availableGroups = $derived(
    connections.groups
      .filter((g) => usedGroupIds.has(g.id))
      .sort((a, b) => a.position - b.position),
  );

  const hasUngrouped = $derived(connections.profiles.some((p) => p.groupId === null));

  const groupOptions = $derived([
    ...availableGroups.map((g) => ({ value: g.id, label: g.name })),
    ...(hasUngrouped ? [{ value: 'ungrouped', label: 'Ungrouped' }] : []),
  ]);

  const accessOptions: Array<{ label: string; value: AccessFilter }> = [
    { label: 'All', value: null },
    { label: 'Writable', value: 'writable' },
    { label: 'Read-only', value: 'readonly' },
  ];

  const connectedOptions: Array<{ label: string; value: ConnectedFilter }> = [
    { label: 'All', value: 'all' },
    { label: 'Connected', value: 'connected' },
  ];

  const fuseOptions = $derived.by(() => {
    switch (matchMode) {
      case 'strict':
        return { threshold: 0, distance: 0, minMatchCharLength: 1, ignoreLocation: true };
      case 'fuzzy':
        return { threshold: 0.6, distance: 200, minMatchCharLength: 1, ignoreLocation: true };
      default:
        return { threshold: 0.4, distance: 100, minMatchCharLength: 1, ignoreLocation: false };
    }
  });

  // ── Schema data ────────────────────────────────────────────────────────────

  type DbEntry = import('$lib/stores/globalSearchCache.svelte').DbEntry;
  type SchemaEntry = import('$lib/stores/globalSearchCache.svelte').SchemaEntry;
  type TableEntry = import('$lib/stores/globalSearchCache.svelte').TableEntry;
  type ColumnEntry = import('$lib/stores/globalSearchCache.svelte').ColumnEntry;

  const databaseEntries = $derived(searchCache.databaseEntries);
  const schemaEntries = $derived(searchCache.schemaEntries);
  const tableEntries = $derived(searchCache.tableEntries);
  const columnEntries = $derived(searchCache.columnEntries);

  onMount(() => {
    const activeProfiles = connections.profiles.filter((p) => connections.activeIds.has(p.id));
    if (activeProfiles.length > 0) {
      searchCache.populate(activeProfiles);
    }
  });

  // ── Result types ───────────────────────────────────────────────────────────

  type ResultItem =
    | { kind: 'connection'; id: string; name: string; dbType: string; color: string | null }
    | (DbEntry & { kind: 'database' })
    | (SchemaEntry & { kind: 'schema' })
    | (TableEntry & { kind: 'table' })
    | (ColumnEntry & { kind: 'column' });

  // ── Connection-level filtering helpers ────────────────────────────────────

  function matchesConnectionFilters(
    dbType: DbType,
    readOnly: boolean,
    groupId: string | null,
    connectionId: string,
  ): boolean {
    if (filterDbTypes.length > 0 && !filterDbTypes.includes(dbType)) return false;
    if (filterAccess === 'readonly' && !readOnly) return false;
    if (filterAccess === 'writable' && readOnly) return false;
    if (filterConnected === 'connected' && !connections.activeIds.has(connectionId)) return false;
    if (filterGroups.length > 0 && !filterGroups.includes(groupId ?? 'ungrouped')) return false;
    return true;
  }

  // ── Fuse instances ─────────────────────────────────────────────────────────

  const connectionDocs = $derived(
    connections.profiles
      .filter((p) => matchesConnectionFilters(p.dbType, p.readOnly, p.groupId, p.id))
      .map((p) => ({
        kind: 'connection' as const,
        id: p.id,
        name: p.name,
        dbType: p.dbType,
        color: p.color,
      })),
  );
  const fuseConnections = $derived(
    new Fuse(connectionDocs, { keys: ['name', 'dbType'], includeScore: true, ...fuseOptions }),
  );

  const databaseDocs = $derived(
    databaseEntries.filter(
      (e) =>
        matchesConnectionFilters(
          e.connectionDbType,
          e.connectionReadOnly,
          e.connectionGroupId,
          e.connectionId,
        ) && !matchesExcludePattern(e.database, excludedDbs),
    ),
  );
  const fuseDatabases = $derived(
    new Fuse(databaseDocs, {
      keys: ['database', 'connectionName'],
      includeScore: true,
      ...fuseOptions,
    }),
  );

  const schemaDocs = $derived(
    schemaEntries.filter(
      (e) =>
        matchesConnectionFilters(
          e.connectionDbType,
          e.connectionReadOnly,
          e.connectionGroupId,
          e.connectionId,
        ) && !matchesExcludePattern(e.instanceDb, excludedDbs),
    ),
  );
  const fuseSchemas = $derived(
    new Fuse(schemaDocs, {
      keys: ['schema', 'instanceDb', 'connectionName'],
      includeScore: true,
      ...fuseOptions,
    }),
  );

  const tableDocs = $derived(
    tableEntries.filter(
      (e) =>
        matchesConnectionFilters(
          e.connectionDbType,
          e.connectionReadOnly,
          e.connectionGroupId,
          e.connectionId,
        ) &&
        !matchesExcludePattern(e.database, excludedDbs) &&
        !(e.instanceDb && matchesExcludePattern(e.instanceDb, excludedDbs)) &&
        !matchesExcludePattern(e.name, excludedTables),
    ),
  );
  const fuseTables = $derived(
    new Fuse(tableDocs, {
      keys: ['name', 'database', 'connectionName'],
      includeScore: true,
      ...fuseOptions,
    }),
  );

  const columnDocs = $derived(
    columnEntries.filter(
      (e) =>
        matchesConnectionFilters(
          e.connectionDbType,
          e.connectionReadOnly,
          e.connectionGroupId,
          e.connectionId,
        ) &&
        !matchesExcludePattern(e.database, excludedDbs) &&
        !(e.instanceDb && matchesExcludePattern(e.instanceDb, excludedDbs)) &&
        !matchesExcludePattern(e.table, excludedTables),
    ),
  );
  const fuseColumns = $derived(
    new Fuse(columnDocs, {
      keys: ['name', 'dataType', 'table'],
      includeScore: true,
      ...fuseOptions,
    }),
  );

  const MAX_RESULTS = 500;

  // The connection of the focused tab, if it has one; its results are listed first.
  const currentConnectionId = $derived.by<string | null>(() => {
    const content = panels.focusedPanel.content;
    return 'connectionId' in content ? content.connectionId : null;
  });

  /**
   * Fuse penalises long names and matches far from the start, so an exact
   * substring such as "official" in "fixture_match_official" could rank below
   * fuzzy near-misses and fall outside the result limit. Names that contain the
   * query come first (prefix matches before the rest, shorter names first),
   * then Fuse's own ranking. Within each of those, results from the connection
   * the focused tab is on come first.
   */
  function searchRanked<T>(
    fuse: Fuse<T>,
    docs: T[],
    q: string,
    nameOf: (_doc: T) => string,
    connectionOf: (_doc: T) => string,
    limit = MAX_RESULTS,
  ): T[] {
    const ql = q.toLowerCase();
    const current = currentConnectionId;
    const rankConn = (d: T) => (current !== null && connectionOf(d) === current ? 0 : 1);
    const substring = docs
      .filter((d) => nameOf(d).toLowerCase().includes(ql))
      .sort((a, b) => {
        const an = nameOf(a).toLowerCase();
        const bn = nameOf(b).toLowerCase();
        const ap = an.startsWith(ql) ? 0 : 1;
        const bp = bn.startsWith(ql) ? 0 : 1;
        return rankConn(a) - rankConn(b) || ap - bp || an.length - bn.length;
      });
    const seen = new Set(substring);
    const fuzzy: T[] = [];
    for (const r of fuse.search(q)) {
      if (substring.length + fuzzy.length >= limit) break;
      if (!seen.has(r.item)) fuzzy.push(r.item);
    }
    // Array.sort is stable, so Fuse's order is kept within each connection group.
    fuzzy.sort((a, b) => rankConn(a) - rankConn(b));
    return [...substring, ...fuzzy].slice(0, limit);
  }

  // ── Filtered results ───────────────────────────────────────────────────────

  const filtered = $derived.by<ResultItem[]>(() => {
    const q = query.trim();
    const fk = filterKinds;
    const wantsKind = (k: Kind) => fk.length === 0 || fk.includes(k);

    if (!q) {
      const all: ResultItem[] = connections.profiles
        .filter((p) => matchesConnectionFilters(p.dbType, p.readOnly, p.groupId, p.id))
        .slice(0, 5)
        .map((p) => ({
          kind: 'connection' as const,
          id: p.id,
          name: p.name,
          dbType: p.dbType,
          color: p.color,
        }));
      return fk.length > 0 ? all.filter((r) => fk.includes(r.kind)) : all;
    }

    const results: ResultItem[] = [];
    if (wantsKind('connection'))
      for (const item of searchRanked(
        fuseConnections,
        connectionDocs,
        q,
        (d) => d.name,
        (d) => d.id,
      ))
        results.push(item);
    if (wantsKind('database'))
      for (const item of searchRanked(
        fuseDatabases,
        databaseDocs,
        q,
        (d) => d.database,
        (d) => d.connectionId,
      ))
        results.push({ kind: 'database', ...item });
    if (wantsKind('schema'))
      for (const item of searchRanked(
        fuseSchemas,
        schemaDocs,
        q,
        (d) => d.schema,
        (d) => d.connectionId,
      ))
        results.push({ kind: 'schema', ...item });
    if (wantsKind('table'))
      for (const item of searchRanked(
        fuseTables,
        tableDocs,
        q,
        (d) => d.name,
        (d) => d.connectionId,
      ))
        results.push({ kind: 'table', ...item });
    if (wantsKind('column'))
      for (const item of searchRanked(
        fuseColumns,
        columnDocs,
        q,
        (d) => d.name,
        (d) => d.connectionId,
      ))
        results.push({ kind: 'column', ...item });
    // Everything that matches, capped only so a very broad query stays responsive.
    return results.slice(0, MAX_RESULTS);
  });

  // ── Keyboard ───────────────────────────────────────────────────────────────

  async function executeItem(item: ResultItem) {
    const connectionId =
      item.kind === 'connection' ? item.id : 'connectionId' in item ? item.connectionId : undefined;

    if (connectionId && !connections.activeIds.has(connectionId)) {
      await connections.connect(connectionId);
    }

    switch (item.kind) {
      case 'connection':
        panels.openInFocused({ kind: 'query_editor', connectionId: item.id });
        break;
      case 'database':
        panels.openInFocused({
          kind: 'erd',
          connectionId: item.connectionId,
          database: item.database,
        });
        break;
      case 'schema':
        panels.openInFocused({
          kind: 'erd',
          connectionId: item.connectionId,
          database: item.schema,
          instanceDb: item.instanceDb,
        });
        break;
      case 'table':
        panels.openInFocused({
          kind: 'table_browser',
          connectionId: item.connectionId,
          database: item.database,
          table: item.name,
          instanceDb: item.instanceDb,
        });
        break;
      case 'column':
        panels.openInFocused({
          kind: 'table_structure',
          connectionId: item.connectionId,
          database: item.database,
          table: item.table,
          instanceDb: item.instanceDb,
        });
        break;
    }
    onclose();
  }

  function handleKeydown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      onclose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      selectedIndex = (selectedIndex + 1) % Math.max(filtered.length, 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      selectedIndex =
        (selectedIndex - 1 + Math.max(filtered.length, 1)) % Math.max(filtered.length, 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const item = filtered[selectedIndex];
      if (item) executeItem(item);
    }
  }

  // Keep the keyboard-selected result visible as it moves through a long list.
  let listEl = $state<HTMLUListElement | undefined>(undefined);
  $effect(() => {
    selectedIndex;
    listEl?.querySelector('.result-item.selected')?.scrollIntoView({ block: 'nearest' });
  });

  $effect(() => {
    query;
    filterKinds;
    filterDbTypes;
    filterAccess;
    filterConnected;
    filterGroups;
    selectedIndex = 0;
  });

  $effect(() => {
    inputEl?.focus();
  });

  // ── Display helpers ────────────────────────────────────────────────────────

  function itemCategory(item: ResultItem): string {
    switch (item.kind) {
      case 'connection':
        return 'Connections';
      case 'database':
        return 'Databases';
      case 'schema':
        return 'Schemas';
      case 'table':
        return 'Tables';
      case 'column':
        return 'Columns';
    }
  }

  function itemLabel(item: ResultItem): string {
    switch (item.kind) {
      case 'connection':
        return item.name;
      case 'database':
        return item.database;
      case 'schema':
        return item.schema;
      case 'table':
        return item.name;
      case 'column':
        return item.name;
    }
  }

  function itemSubtitle(item: ResultItem): string {
    switch (item.kind) {
      case 'connection':
        return item.dbType;
      case 'database':
        return item.connectionName;
      case 'schema':
        return `${item.connectionName} › ${item.instanceDb}`;
      case 'table':
        return item.instanceDb
          ? `${item.connectionName} › ${item.instanceDb} › ${item.database}`
          : `${item.connectionName} › ${item.database}`;
      case 'column':
        return `${item.dataType}${item.isPrimaryKey ? ' · PK' : ''} · ${item.table}`;
    }
  }

  function itemColor(item: ResultItem): string | null {
    switch (item.kind) {
      case 'connection':
        return item.color;
      default:
        return (item as DbEntry).connectionColor;
    }
  }

  interface GroupedItem {
    item: ResultItem;
    showCategory: boolean;
    index: number;
  }

  const groupedItems = $derived.by<GroupedItem[]>(() => {
    let lastCat = '';
    return filtered.map((item, index) => {
      const cat = itemCategory(item);
      const showCategory = cat !== lastCat;
      lastCat = cat;
      return { item, showCategory, index };
    });
  });

  const isLoading = $derived(searchCache.isLoading);
</script>

<svelte:window onkeydown={handleKeydown} />

<!-- svelte-ignore a11y_click_events_have_key_events -->
<div
  class="backdrop"
  role="dialog"
  aria-modal="true"
  aria-label="Global Search"
  tabindex="-1"
  onclick={(e) => {
    if (e.target === e.currentTarget) onclose();
  }}
>
  <div class="palette" use:focusTrap>
    <div class="search-row">
      <span class="search-icon" aria-hidden="true">
        <SearchIcon width={15} height={15} strokeWidth={1.8} />
      </span>
      <input
        class="search-input"
        type="text"
        placeholder="Search connections, databases, tables, columns…"
        bind:value={query}
        bind:this={inputEl}
        autocomplete="off"
        spellcheck="false"
        aria-label="Global search"
        aria-autocomplete="list"
        aria-controls="global-search-list"
      />
      {#if isLoading}
        <span class="loading-indicator" aria-label="Loading schema…">
          <SpinnerIcon width={13} height={13} strokeWidth={2} class="spin" />
        </span>
      {/if}
      {#if isFiltersActive}
        <button
          class="search-action-btn"
          onclick={clearFilters}
          type="button"
          title="Clear all filters"
        >
          Clear
        </button>
      {/if}
      <button
        class="search-action-btn search-action-btn--icon"
        class:active={filtersExpanded}
        class:has-filters={isFiltersActive && !filtersExpanded}
        onclick={() => {
          filtersExpanded = !filtersExpanded;
          inputEl?.focus();
        }}
        type="button"
        title={filtersExpanded ? 'Hide filters' : 'Show filters'}
        aria-expanded={filtersExpanded}
      >
        <FilterIcon width={13} height={13} strokeWidth={2} />
      </button>
    </div>

    {#if filtersExpanded}
      <div class="filter-row filter-row--selects">
        <div class="filter-group">
          <span class="filter-label">Type</span>
          <MultiSelect
            bind:values={filterKinds}
            options={kindOptions}
            aria-label="Filter by type"
            size="xs"
            placeholder="All"
          />
        </div>
        <div class="filter-group">
          <span class="filter-label">DB</span>
          <MultiSelect
            bind:values={filterDbTypes}
            options={dbTypeOptions}
            aria-label="Filter by database type"
            size="xs"
            placeholder="All"
            searchable={dbTypeOptions.length > 8}
          />
        </div>
        {#if hasAnyGroup}
          <div class="filter-group">
            <span class="filter-label">Folder</span>
            <MultiSelect
              bind:values={filterGroups}
              options={groupOptions}
              aria-label="Filter by folder"
              size="xs"
              placeholder="All"
              searchable={groupOptions.length > 8}
            />
          </div>
        {/if}
      </div>

      <div class="filter-row">
        <div role="group" aria-label="Filter by access" class="filter-group">
          {#each accessOptions as opt}
            <button
              class="filter-chip"
              class:active={filterAccess === opt.value}
              onclick={() => {
                filterAccess = opt.value;
                inputEl?.focus();
              }}
              type="button">{opt.label}</button
            >
          {/each}
        </div>
        <div
          role="group"
          aria-label="Filter by connection status"
          class="filter-group filter-group--right"
        >
          {#each connectedOptions as opt}
            <button
              class="filter-chip"
              class:active={filterConnected === opt.value}
              onclick={() => {
                filterConnected = opt.value;
                inputEl?.focus();
              }}
              type="button">{opt.label}</button
            >
          {/each}
        </div>
        <div role="group" aria-label="Match strictness" class="filter-group filter-group--right">
          {#each matchOptions as opt}
            <button
              class="filter-chip filter-chip--match"
              class:active={matchMode === opt.value}
              onclick={() => {
                matchMode = opt.value;
                inputEl?.focus();
              }}
              tabindex="0"
              type="button"
              title={opt.title}>{opt.label}</button
            >
          {/each}
        </div>
      </div>

      <div class="filter-row filter-row--exclude">
        <div class="exclude-group">
          <span class="filter-label">Exclude DBs</span>
          <div class="exclude-chips">
            {#each excludedDbs as pattern}
              <span class="exclude-chip">
                {pattern}<button
                  class="exclude-chip-remove"
                  onclick={() => removeExcludeDb(pattern)}
                  type="button"
                  aria-label="Remove {pattern}">×</button
                >
              </span>
            {/each}
            <input
              class="exclude-input"
              type="text"
              placeholder="e.g. sys, tmp_*"
              bind:value={excludeDbInput}
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addExcludeDb();
                }
              }}
              onblur={addExcludeDb}
              aria-label="Add database exclusion pattern"
            />
          </div>
        </div>
        <div class="exclude-group exclude-group--right">
          <span class="filter-label">Exclude Tables</span>
          <div class="exclude-chips">
            {#each excludedTables as pattern}
              <span class="exclude-chip">
                {pattern}<button
                  class="exclude-chip-remove"
                  onclick={() => removeExcludeTable(pattern)}
                  type="button"
                  aria-label="Remove {pattern}">×</button
                >
              </span>
            {/each}
            <input
              class="exclude-input"
              type="text"
              placeholder="e.g. _*, tmp_*"
              bind:value={excludeTableInput}
              onkeydown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  addExcludeTable();
                }
              }}
              onblur={addExcludeTable}
              aria-label="Add table exclusion pattern"
            />
          </div>
        </div>
      </div>
    {/if}

    <ul id="global-search-list" class="results-list" role="listbox" bind:this={listEl}>
      {#each groupedItems as { item, showCategory, index } (index)}
        {#if showCategory}
          <li class="category-label" role="presentation">
            <span class="category-icon" aria-hidden="true">
              {#if item.kind === 'connection'}
                <LinkIcon width={10} height={10} strokeWidth={2} />
              {:else if item.kind === 'database'}
                <DbIcon size={10} />
              {:else if item.kind === 'schema'}
                <SchemaIcon size={10} />
              {:else if item.kind === 'table'}
                <TableIcon size={10} />
              {:else}
                <ListIcon width={10} height={10} strokeWidth={2} />
              {/if}
            </span>
            {itemCategory(item)}
          </li>
        {/if}
        <!-- svelte-ignore a11y_click_events_have_key_events -->
        <li
          class="result-item"
          class:selected={index === selectedIndex}
          role="option"
          aria-selected={index === selectedIndex}
          onclick={() => executeItem(item)}
          onmouseenter={() => (selectedIndex = index)}
        >
          <span
            class="result-dot"
            style={itemColor(item) ? `background: ${itemColor(item)}` : undefined}
            aria-hidden="true"
          ></span>
          <span class="item-main">
            <span class="item-label">{itemLabel(item)}</span>
            {#if item.kind === 'table' && item.tableType === 'view'}
              <span class="item-badge">view</span>
            {/if}
            {#if item.kind === 'column' && item.isPrimaryKey}
              <span class="item-badge item-badge--pk">PK</span>
            {/if}
          </span>
          <span class="item-subtitle">{itemSubtitle(item)}</span>
        </li>
      {:else}
        {#if !isLoading && query.trim()}
          <li class="empty-item" role="presentation">No results</li>
        {:else if !query.trim()}
          <li class="empty-item" role="presentation">Type to search</li>
        {/if}
      {/each}
    </ul>
  </div>
</div>

<style>
  .backdrop {
    position: fixed;
    inset: 0;
    background: rgba(0, 0, 0, 0.35);
    -webkit-backdrop-filter: blur(4px);
    backdrop-filter: blur(4px);
    display: flex;
    align-items: flex-start;
    justify-content: center;
    padding: 15vh var(--spacing-4) 5vh;
    z-index: 500;
  }

  .palette {
    background: var(--color-bg-overlay);
    -webkit-backdrop-filter: var(--glass-blur);
    backdrop-filter: var(--glass-blur);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-xl);
    box-shadow: var(--shadow-overlay);
    width: 560px;
    max-width: calc(100vw - var(--spacing-8));
    max-height: min(480px, 80vh);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .search-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
    padding: var(--spacing-3) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .search-icon {
    position: static;
    color: var(--color-text-muted);
    flex-shrink: 0;
    display: flex;
    align-items: center;
  }

  .search-input {
    flex: 1;
    border: none;
    background: transparent;
    font-size: var(--font-size-md);
    color: var(--color-text-primary);
    outline: none;
    font-family: var(--font-family-ui);
    padding: 0 4px;
  }

  .search-input::placeholder {
    color: var(--color-text-muted);
  }

  .search-action-btn {
    flex-shrink: 0;
    background: transparent;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-ui);
    padding: 2px var(--spacing-2);
    cursor: pointer;
    line-height: 1.6;
    transition:
      background var(--transition-fast),
      color var(--transition-fast),
      border-color var(--transition-fast);
  }

  .search-action-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
    border-color: var(--color-border-strong);
  }

  .search-action-btn--icon {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 3px 5px;
  }

  .search-action-btn--icon.active {
    background: color-mix(in srgb, var(--color-accent) 12%, transparent);
    color: var(--color-accent);
    border-color: color-mix(in srgb, var(--color-accent) 35%, transparent);
  }

  .search-action-btn--icon.has-filters {
    position: relative;
  }

  .search-action-btn--icon.has-filters::after {
    content: '';
    position: absolute;
    top: 2px;
    right: 2px;
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: var(--color-accent);
  }

  .loading-indicator {
    color: var(--color-text-disabled);
    flex-shrink: 0;
    display: flex;
    align-items: center;
  }

  @keyframes spin {
    to {
      transform: rotate(360deg);
    }
  }

  :global(.spin) {
    animation: spin 0.8s linear infinite;
  }

  .filter-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-2);
    padding: var(--spacing-2) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .filter-group {
    display: flex;
    align-items: center;
    gap: var(--spacing-1);
  }

  .filter-group--right {
    border-left: 1px solid var(--color-border);
    padding-left: var(--spacing-2);
  }

  .filter-row--selects {
    justify-content: flex-start;
    flex-wrap: wrap;
    gap: var(--spacing-3);
  }

  .filter-label {
    font-size: var(--font-size-xs);
    color: var(--color-text-disabled);
    font-weight: var(--font-weight-semibold);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    margin-right: 2px;
  }

  .filter-chip {
    padding: 2px var(--spacing-2);
    border-radius: var(--radius-md);
    border: 1px solid var(--color-border);
    background: transparent;
    color: var(--color-text-muted);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-ui);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast),
      border-color var(--transition-fast);
    line-height: 1.6;
  }

  .filter-chip:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
    border-color: var(--color-border-strong);
  }

  .filter-chip.active {
    background: color-mix(in srgb, var(--color-accent) 15%, transparent);
    color: var(--color-accent);
    border-color: color-mix(in srgb, var(--color-accent) 40%, transparent);
  }

  .results-list {
    flex: 1;
    overflow-y: auto;
    padding: var(--spacing-1) 0;
  }

  .category-label {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: var(--spacing-1) var(--spacing-4);
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.06em;
  }

  .category-icon {
    display: flex;
    align-items: center;
    opacity: 0.7;
  }

  .result-item {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    padding: var(--spacing-2) var(--spacing-4);
    cursor: pointer;
    transition: background var(--transition-fast);
  }

  .result-item.selected,
  .result-item:hover {
    background: var(--color-bg-hover);
  }

  .result-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    flex-shrink: 0;
    background: var(--color-accent);
  }

  .item-main {
    display: flex;
    align-items: center;
    gap: 5px;
    flex: 1;
    min-width: 0;
    overflow: hidden;
  }

  .item-label {
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .item-badge {
    font-size: 9px;
    padding: 1px 5px;
    border-radius: var(--radius-sm);
    background: var(--color-bg-tertiary, var(--color-bg-hover));
    color: var(--color-text-muted);
    text-transform: uppercase;
    letter-spacing: 0.04em;
    font-weight: var(--font-weight-semibold);
    flex-shrink: 0;
  }

  .item-badge--pk {
    background: color-mix(in srgb, var(--color-accent) 15%, transparent);
    color: var(--color-accent);
  }

  .item-subtitle {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    font-family: var(--font-family-mono);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    max-width: 200px;
    flex-shrink: 0;
  }

  .empty-item {
    padding: var(--spacing-4);
    text-align: center;
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
    font-style: italic;
  }

  .filter-row--exclude {
    align-items: flex-start;
    gap: var(--spacing-3);
  }

  .exclude-group {
    display: flex;
    align-items: flex-start;
    gap: var(--spacing-1);
    flex: 1;
    min-width: 0;
  }

  .exclude-group--right {
    border-left: 1px solid var(--color-border);
    padding-left: var(--spacing-3);
  }

  .exclude-chips {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 3px;
    flex: 1;
    min-width: 0;
  }

  .exclude-chip {
    display: inline-flex;
    align-items: center;
    gap: 2px;
    padding: 1px 4px 1px 6px;
    border-radius: var(--radius-md);
    background: color-mix(in srgb, var(--color-accent) 12%, transparent);
    border: 1px solid color-mix(in srgb, var(--color-accent) 30%, transparent);
    color: var(--color-accent);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    white-space: nowrap;
  }

  .exclude-chip-remove {
    background: transparent;
    border: none;
    color: inherit;
    cursor: pointer;
    font-size: 11px;
    line-height: 1;
    padding: 0 1px;
    opacity: 0.7;
    display: flex;
    align-items: center;
  }

  .exclude-chip-remove:hover {
    opacity: 1;
  }

  .exclude-input {
    background: transparent;
    border: none;
    border-bottom: 1px solid var(--color-border);
    color: var(--color-text-primary);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono);
    outline: none;
    padding: 1px 2px;
    min-width: 80px;
    max-width: 120px;
  }

  .exclude-input::placeholder {
    color: var(--color-text-disabled);
  }

  .exclude-input:focus {
    border-bottom-color: var(--color-accent);
  }
</style>
