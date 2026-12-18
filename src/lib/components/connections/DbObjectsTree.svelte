<!--
  DbObjectsTree — folders of functions, procedures, triggers and events under a
  database (or schema) in the connection tree. Clicking an object opens its
  definition, ready to edit and run, in a query editor; its menu can also call,
  drop or copy it, and each folder's menu starts a new one from a template.
-->
<script lang="ts">
  import { onMount } from 'svelte';
  import ChevronIcon from '$lib/components/icons/ChevronIcon.svelte';
  import Spinner from '$lib/components/ui/Spinner.svelte';
  import ContextMenu from '$lib/components/ui/ContextMenu.svelte';
  import CtxItem from '$lib/components/ui/CtxItem.svelte';
  import CtxSep from '$lib/components/ui/CtxSep.svelte';
  import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
  import CallRoutineDialog from './CallRoutineDialog.svelte';
  import { executeQuery } from '$lib/tauri/query';
  import { usePanels } from '$lib/stores/panels.svelte';
  import { useToast } from '$lib/stores/toast.svelte';
  import { errorMessage } from '$lib/utils/errors';
  import {
    KIND_LABELS,
    OBJECT_KINDS,
    createTemplate,
    definitionFromResult,
    definitionSql,
    dropSql,
    editScript,
    listObjectsSql,
    parseObjects,
    type DbObject,
    type DbObjectKind,
    type ObjectFamily,
  } from '$lib/utils/dbObjects';
  import type { DialectInfo } from '$lib/types';

  interface Props {
    connectionId: string;
    family: ObjectFamily;
    /** The namespace the tables are listed under (database or schema). */
    schema: string;
    /** SQL Server: the instance database the schema lives in. */
    instanceDb?: string;
    dialect: DialectInfo;
    readOnly: boolean;
    /** Lower-cased tree filter text, if any. */
    filter?: string;
  }

  let {
    connectionId,
    family,
    schema,
    instanceDb,
    dialect,
    readOnly,
    filter = '',
  }: Props = $props();

  const panelStore = usePanels();
  const toast = useToast();

  let objects = $state<DbObject[]>([]);
  let loading = $state(false);
  let loadError = $state<string | null>(null);
  let open = $state<Set<DbObjectKind>>(new Set());
  let ctx = $state<{ x: number; y: number; obj?: DbObject; kind: DbObjectKind } | null>(null);
  let confirmDrop = $state<DbObject | null>(null);
  let calling = $state<DbObject | null>(null);

  /** The database queries and query editors run in. */
  const queryDatabase = $derived(family === 'sqlserver' && instanceDb ? instanceDb : schema);

  async function load(): Promise<void> {
    loading = true;
    loadError = null;
    try {
      const res = await executeQuery(
        connectionId,
        listObjectsSql(family, schema),
        1,
        5000,
        queryDatabase,
        instanceDb ?? null,
      );
      if (res.error) throw new Error(res.error);
      objects = parseObjects(res);
    } catch (err) {
      loadError = errorMessage(err);
      objects = [];
    } finally {
      loading = false;
    }
  }

  onMount(load);

  const kinds = $derived(OBJECT_KINDS[family]);
  const byKind = $derived.by(() => {
    const map = new Map<DbObjectKind, DbObject[]>();
    for (const k of kinds) map.set(k, []);
    for (const o of objects) {
      if (filter && !o.name.toLowerCase().includes(filter)) continue;
      map.get(o.kind)?.push(o);
    }
    return map;
  });

  function toggle(kind: DbObjectKind): void {
    const next = new Set(open);
    if (next.has(kind)) next.delete(kind);
    else next.add(kind);
    open = next;
  }

  function openEditor(initialSql: string): void {
    panelStore.openInFocused({
      kind: 'query_editor',
      connectionId,
      database: queryDatabase,
      initialSql,
    });
  }

  async function editDefinition(obj: DbObject): Promise<void> {
    try {
      const res = await executeQuery(
        connectionId,
        definitionSql(family, schema, obj, dialect),
        1,
        10000,
        queryDatabase,
        instanceDb ?? null,
      );
      if (res.error) throw new Error(res.error);
      const def = definitionFromResult(family, res);
      if (!def.trim()) throw new Error("The definition is empty or you can't read it");
      openEditor(editScript(family, schema, obj, def, dialect));
    } catch (err) {
      toast.addToast(`Couldn't read ${obj.name}: ${errorMessage(err)}`, 'error');
    }
  }

  async function drop(obj: DbObject): Promise<void> {
    confirmDrop = null;
    try {
      const res = await executeQuery(
        connectionId,
        dropSql(family, schema, obj, dialect),
        1,
        1,
        queryDatabase,
        instanceDb ?? null,
        'user',
      );
      if (res.error) throw new Error(res.error);
      toast.addToast(`Dropped ${KIND_LABELS[obj.kind].one.toLowerCase()} ${obj.name}`, 'success');
      await load();
    } catch (err) {
      toast.addToast(`Couldn't drop ${obj.name}: ${errorMessage(err)}`, 'error');
    }
  }

  function showCtx(e: MouseEvent, kind: DbObjectKind, obj?: DbObject): void {
    e.preventDefault();
    e.stopPropagation();
    ctx = { x: e.clientX, y: e.clientY, kind, obj };
  }

  function closeCtx(): void {
    ctx = null;
  }
</script>

{#each kinds as kind (kind)}
  {@const items = byKind.get(kind) ?? []}
  {@const isOpen = open.has(kind)}
  {#if !filter || items.length > 0}
    <div class="db-item">
      <button
        class="db-row obj-folder"
        aria-expanded={isOpen}
        onclick={() => toggle(kind)}
        oncontextmenu={(e) => showCtx(e, kind)}
      >
        <span class="chevron" class:open={isOpen} aria-hidden="true">
          <ChevronIcon direction="right" width={10} height={10} strokeWidth={2.2} />
        </span>
        <span class="db-name">{KIND_LABELS[kind].many}</span>
        {#if loading}
          <Spinner label="Loading" />
        {:else}
          <span class="row-count">{items.length}</span>
        {/if}
      </button>
      {#if isOpen}
        <div class="table-list">
          {#if loadError}
            <div class="obj-error" title={loadError}>Couldn't load: {loadError}</div>
          {:else if items.length === 0 && !loading}
            <div class="obj-empty">None</div>
          {/if}
          {#each items as obj (`${obj.name}|${obj.ident ?? ''}|${obj.table ?? ''}`)}
            <button
              class="table-row"
              title={[obj.name, obj.table ? `on ${obj.table}` : null, obj.detail]
                .filter(Boolean)
                .join(' · ')}
              onclick={() => editDefinition(obj)}
              oncontextmenu={(e) => showCtx(e, kind, obj)}
            >
              <span class="obj-icon" aria-hidden="true"
                >{kind === 'trigger' ? 'ϟ' : kind === 'event' ? '◷' : 'ƒ'}</span
              >
              <span class="table-name">{obj.name}</span>
              {#if obj.table}
                <span class="row-count">{obj.table}</span>
              {:else if obj.detail && kind !== 'function' && kind !== 'procedure'}
                <span class="row-count">{obj.detail}</span>
              {/if}
            </button>
          {/each}
        </div>
      {/if}
    </div>
  {/if}
{/each}

{#if ctx}
  {@const c = ctx}
  <ContextMenu x={c.x} y={c.y} open={true} onclose={closeCtx}>
    {#if c.obj}
      {@const obj = c.obj}
      <CtxItem
        onclick={() => {
          closeCtx();
          void editDefinition(obj);
        }}>Edit Definition</CtxItem
      >
      {#if obj.kind === 'function' || obj.kind === 'procedure'}
        <CtxItem
          onclick={() => {
            closeCtx();
            calling = obj;
          }}>Call…</CtxItem
        >
      {/if}
      <CtxItem
        onclick={() => {
          closeCtx();
          void navigator.clipboard.writeText(obj.name);
        }}>Copy Name</CtxItem
      >
      {#if !readOnly}
        <CtxSep />
        <CtxItem
          danger
          onclick={() => {
            closeCtx();
            confirmDrop = obj;
          }}>Drop {KIND_LABELS[obj.kind].one}</CtxItem
        >
      {/if}
    {:else}
      {#if !readOnly}
        <CtxItem
          onclick={() => {
            closeCtx();
            openEditor(createTemplate(family, c.kind, schema, dialect));
          }}>New {KIND_LABELS[c.kind].one}</CtxItem
        >
        <CtxSep />
      {/if}
      <CtxItem
        onclick={() => {
          closeCtx();
          void load();
        }}>Refresh</CtxItem
      >
    {/if}
  </ContextMenu>
{/if}

{#if confirmDrop}
  {@const obj = confirmDrop}
  <ConfirmDialog
    title="Drop {KIND_LABELS[obj.kind].one}"
    message="Drop {KIND_LABELS[obj.kind].one.toLowerCase()} {obj.name}? This can't be undone."
    code={dropSql(family, schema, obj, dialect)}
    confirmText="Drop"
    danger
    onconfirm={() => drop(obj)}
    oncancel={() => (confirmDrop = null)}
  />
{/if}

{#if calling}
  <CallRoutineDialog
    {connectionId}
    {family}
    {schema}
    {instanceDb}
    database={queryDatabase}
    {dialect}
    obj={calling}
    onopeneditor={(sql) => {
      calling = null;
      openEditor(sql);
    }}
    onclose={() => (calling = null)}
  />
{/if}

<style>
  .db-item {
    margin-bottom: 1px;
  }

  .db-row {
    display: flex;
    align-items: center;
    gap: 7px;
    width: 100%;
    padding: 5px 8px;
    font-size: 12px;
    color: var(--color-text-secondary);
    text-align: left;
    border-radius: var(--radius-md);
    cursor: pointer;
    user-select: none;
    background: transparent;
    transition: background var(--transition-fast);
  }

  .db-row:hover,
  .table-row:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .db-name,
  .table-name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .chevron {
    flex-shrink: 0;
    display: flex;
    align-items: center;
    color: var(--color-text-muted);
  }

  .chevron :global(svg) {
    transition: transform var(--transition-fast);
  }

  .chevron.open :global(svg) {
    transform: rotate(90deg);
  }

  .table-list {
    padding-left: 8px;
  }

  .table-row {
    display: flex;
    align-items: center;
    gap: 9px;
    width: 100%;
    padding: 6px 10px 6px 18px;
    font-size: 12.5px;
    color: var(--color-text-secondary);
    text-align: left;
    border-radius: var(--radius-lg);
    cursor: pointer;
    user-select: none;
    background: transparent;
    transition: background var(--transition-fast);
  }

  .obj-icon {
    width: 14px;
    flex-shrink: 0;
    text-align: center;
    color: var(--color-text-muted);
    font-size: 12px;
  }

  .row-count {
    max-width: 45%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: 10px;
    color: var(--color-text-disabled);
    font-family: var(--font-family-mono);
    flex-shrink: 0;
  }

  .obj-empty,
  .obj-error {
    padding: 4px 18px;
    font-size: 11px;
    color: var(--color-text-disabled);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .obj-error {
    color: var(--color-danger);
  }
</style>
