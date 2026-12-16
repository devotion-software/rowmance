<!--
  SearchFilters — the filter rows shared by Global Search and the blank tab's
  table search. Values live in the searchFilters store, so both searches use
  (and remember) the same filters.
-->
<script lang="ts">
  import MultiSelect from '$lib/components/ui/MultiSelect.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useTags } from '$lib/stores/tags.svelte';
  import { useGlobalSearchCache } from '$lib/stores/globalSearchCache.svelte';
  import {
    useSearchFilters,
    type AccessFilter,
    type ConnectedFilter,
    type MatchMode,
    type SearchKind,
  } from '$lib/stores/searchFilters.svelte';

  interface Props {
    /** Show the result-type filter (Global Search only). */
    showKinds?: boolean;
    /** Called after a chip is clicked, to put focus back in the search box. */
    onrefocus?: () => void;
  }

  const { showKinds = true, onrefocus }: Props = $props();

  const connections = useConnections();
  const tagsStore = useTags();
  const searchCache = useGlobalSearchCache();
  const fs = useSearchFilters().state;

  let excludeDbInput = $state('');
  let excludeTableInput = $state('');

  function addExcludeDb() {
    const val = excludeDbInput.trim();
    if (val && !fs.excludedDbs.includes(val)) {
      fs.excludedDbs = [...fs.excludedDbs, val];
    }
    excludeDbInput = '';
  }

  function addExcludeTable() {
    const val = excludeTableInput.trim();
    if (val && !fs.excludedTables.includes(val)) {
      fs.excludedTables = [...fs.excludedTables, val];
    }
    excludeTableInput = '';
  }

  function removeExcludeDb(pattern: string) {
    fs.excludedDbs = fs.excludedDbs.filter((p) => p !== pattern);
    onrefocus?.();
  }

  function removeExcludeTable(pattern: string) {
    fs.excludedTables = fs.excludedTables.filter((p) => p !== pattern);
    onrefocus?.();
  }

  const hasSchemaCapableConnections = $derived(
    connections.profiles.some((p) => p.dialectInfo.hasInstanceDatabases),
  );

  const kindOptions = $derived.by<Array<{ label: string; value: SearchKind }>>(() => [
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

  // Only tags that are on at least one connection.
  const tagOptions = $derived.by(() => {
    const used = new Set(connections.profiles.flatMap((p) => p.tags.map((t) => t.id)));
    return tagsStore.tags
      .filter((t) => used.has(t.id))
      .map((t) => ({ value: t.id, label: t.name, color: t.color }));
  });

  // Database names seen in the search cache (loaded for connected connections),
  // plus any already picked so they can still be un-picked.
  const databaseOptions = $derived.by(() => {
    const names = new Set(searchCache.databaseEntries.map((e) => e.database));
    for (const d of fs.databases) names.add(d);
    return [...names].sort((a, b) => a.localeCompare(b)).map((d) => ({ value: d, label: d }));
  });

  const accessOptions: Array<{ label: string; value: AccessFilter }> = [
    { label: 'All', value: null },
    { label: 'Writable', value: 'writable' },
    { label: 'Read-only', value: 'readonly' },
  ];

  const connectedOptions: Array<{ label: string; value: ConnectedFilter }> = [
    { label: 'All', value: 'all' },
    { label: 'Connected', value: 'connected' },
  ];
</script>

<div class="filter-row filter-row--selects">
  {#if showKinds}
    <div class="filter-group">
      <span class="filter-label">Type</span>
      <MultiSelect
        bind:values={fs.kinds}
        options={kindOptions}
        aria-label="Filter by type"
        size="xs"
        placeholder="All"
      />
    </div>
  {/if}
  <div class="filter-group">
    <span class="filter-label">DB</span>
    <MultiSelect
      bind:values={fs.dbTypes}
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
        bind:values={fs.groups}
        options={groupOptions}
        aria-label="Filter by folder"
        size="xs"
        placeholder="All"
        searchable={groupOptions.length > 8}
      />
    </div>
  {/if}
  {#if tagOptions.length > 0}
    <div class="filter-group">
      <span class="filter-label">Tags</span>
      <MultiSelect
        bind:values={fs.tags}
        options={tagOptions}
        aria-label="Filter by connection tag"
        size="xs"
        placeholder="All"
        searchable={tagOptions.length > 8}
      />
    </div>
  {/if}
  {#if databaseOptions.length > 0}
    <div class="filter-group">
      <span class="filter-label">Database</span>
      <MultiSelect
        bind:values={fs.databases}
        options={databaseOptions}
        aria-label="Only search these databases"
        size="xs"
        mono
        placeholder="All"
        searchable={databaseOptions.length > 8}
      />
    </div>
  {/if}
</div>

<div class="filter-row">
  <div role="group" aria-label="Filter by access" class="filter-group">
    {#each accessOptions as opt}
      <button
        class="filter-chip"
        class:active={fs.access === opt.value}
        onclick={() => {
          fs.access = opt.value;
          onrefocus?.();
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
        class:active={fs.connected === opt.value}
        onclick={() => {
          fs.connected = opt.value;
          onrefocus?.();
        }}
        type="button">{opt.label}</button
      >
    {/each}
  </div>
  <div role="group" aria-label="Match strictness" class="filter-group filter-group--right">
    {#each matchOptions as opt}
      <button
        class="filter-chip filter-chip--match"
        class:active={fs.matchMode === opt.value}
        onclick={() => {
          fs.matchMode = opt.value;
          onrefocus?.();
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
      {#each fs.excludedDbs as pattern}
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
      {#each fs.excludedTables as pattern}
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

<style>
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
