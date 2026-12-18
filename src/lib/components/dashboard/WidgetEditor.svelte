<!--
  WidgetEditor — modal for adding or editing a dashboard widget.
  Supports SQL mode and a basic visual builder mode.
-->
<script lang="ts">
  import { untrack } from 'svelte';
  import type {
    DashboardWidget,
    DashboardVariable,
    WidgetDisplayType,
    WidgetChartSettings,
    SingleValueFormat,
  } from '$lib/types';
  import * as queryApi from '$lib/tauri/query';
  import { CHART_TYPES } from '$lib/charts/chartConfig';
  import { isMutatingStatement } from '$lib/utils/sql';
  import { useConnections } from '$lib/stores/connections.svelte';
  import { useShortcuts } from '$lib/stores/shortcuts.svelte';
  import * as schemaApi from '$lib/tauri/schema';
  import { BUILTIN_VARIABLES } from '$lib/utils/widget-templates';
  import { errorMessage } from '$lib/utils/errors';
  import {
    MIN_POLL_INTERVAL_MS,
    MAX_POLL_INTERVAL_MS,
    POLL_INTERVAL_PRESETS,
    normalizePollIntervalMs,
  } from '$lib/utils/widget-poll';
  import Select from '$lib/components/ui/Select.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import ContextMenu from '$lib/components/ui/ContextMenu.svelte';
  import CtxItem from '$lib/components/ui/CtxItem.svelte';
  import CloseIcon from '$lib/components/icons/CloseIcon.svelte';
  import CodeBracketsIcon from '$lib/components/icons/CodeBracketsIcon.svelte';
  import QueryBuilderModal from '$lib/components/editor/QueryBuilderModal.svelte';
  import type { SchemaTable, SchemaColumn } from '$lib/components/editor/QueryBuilderModal.svelte';
  import SqlEditor from '$lib/components/editor/SqlEditor.svelte';

  interface Props {
    widget?: DashboardWidget | null;
    siblingWidgets?: DashboardWidget[];
    dashboardVariables: DashboardVariable[];
    accentColor?: string | null;
    onsave: (_w: Omit<DashboardWidget, 'id' | 'x' | 'y'>) => void;
    oncancel: () => void;
  }

  const {
    widget,
    siblingWidgets = [],
    dashboardVariables,
    accentColor,
    onsave,
    oncancel,
  }: Props = $props();

  // Most-used connection among this dashboard's other widgets, breaking ties
  // by whichever of the tied connections was most recently connected.
  function mostCommonSiblingConnection(): string | undefined {
    const counts = new Map<string, number>();
    for (const w of siblingWidgets) {
      if (!w.connectionId) continue;
      counts.set(w.connectionId, (counts.get(w.connectionId) ?? 0) + 1);
    }
    if (counts.size === 0) return undefined;
    const maxCount = Math.max(...counts.values());
    const tied = [...counts.keys()].filter((id) => counts.get(id) === maxCount);
    if (tied.length === 1) return tied[0];
    return mostRecentlyConnected(tied) ?? tied[0];
  }

  function mostRecentlyConnected(ids: string[]): string | undefined {
    let best: string | undefined;
    let bestTime = -Infinity;
    for (const id of ids) {
      const at = connectionsStore.getConnectedAt(id);
      if (at && at.getTime() > bestTime) {
        bestTime = at.getTime();
        best = id;
      }
    }
    return best;
  }

  let color = $state(untrack(() => widget?.color ?? ''));

  const previewAccent = $derived(color || accentColor);
  const accentStyle = $derived(previewAccent ? `--dash-accent: ${previewAccent};` : '');

  const connectionsStore = useConnections();
  const shortcutsStore = useShortcuts();

  // ── Form state ────────────────────────────────────────────────────────────

  let title = $state(untrack(() => widget?.title ?? ''));
  let connectionId = $state(
    untrack(
      () =>
        widget?.connectionId ??
        mostCommonSiblingConnection() ??
        mostRecentlyConnected(connectionsStore.profiles.map((p) => p.id)) ??
        connectionsStore.profiles.find((p) => connectionsStore.isActive(p.id))?.id ??
        connectionsStore.profiles[0]?.id ??
        '',
    ),
  );
  let database = $state(untrack(() => widget?.database ?? ''));
  let databaseOptions = $state<string[]>([]);
  let databaseOptionsError = $state('');
  let sql = $state(untrack(() => widget?.sql ?? ''));
  let displayType = $state<WidgetDisplayType>(untrack(() => widget?.displayType ?? 'table'));
  let singleValueFormat = $state<SingleValueFormat>(
    untrack(() => widget?.singleValueFormat ?? 'auto'),
  );
  let singleValueCurrency = $state(untrack(() => widget?.singleValueCurrency ?? 'GBP'));
  let buttonLabel = $state(untrack(() => widget?.buttonLabel ?? 'Run'));
  let buttonConfirm = $state(untrack(() => widget?.buttonConfirm ?? true));
  let buttonConfirmMessage = $state(untrack(() => widget?.buttonConfirmMessage ?? ''));
  let w = $state(untrack(() => widget?.w ?? 6));

  // ── Live refresh ──────────────────────────────────────────────────────────

  const initialPollMs = untrack(() => normalizePollIntervalMs(widget?.pollIntervalMs));
  let pollChoice = $state(
    initialPollMs === null
      ? 'off'
      : POLL_INTERVAL_PRESETS.some((p) => p.ms === initialPollMs)
        ? String(initialPollMs)
        : 'custom',
  );
  let customPollSeconds = $state(initialPollMs === null ? 15 : initialPollMs / 1000);

  const POLL_OPTIONS = [
    { value: 'off', label: 'Off' },
    ...POLL_INTERVAL_PRESETS.map((p) => ({ value: String(p.ms), label: `Every ${p.label}` })),
    { value: 'custom', label: 'Custom…' },
  ];

  const pollIntervalMs = $derived.by(() => {
    if (pollChoice === 'off') return null;
    if (pollChoice === 'custom') return normalizePollIntervalMs(customPollSeconds * 1000);
    return normalizePollIntervalMs(Number(pollChoice));
  });
  let h = $state(untrack(() => widget?.h ?? 3));

  // ── Insert built-in variable ──────────────────────────────────────────────

  let sqlEditorRef = $state<
    { insertAtCursor: (_text: string) => void; format: () => void } | undefined
  >(undefined);
  let showVariableMenu = $state(false);
  let variableMenuX = $state(0);
  let variableMenuY = $state(0);
  let variableMenuBtnEl = $state<HTMLButtonElement | undefined>(undefined);

  const BUILTIN_VARIABLE_GROUPS = Object.entries(
    BUILTIN_VARIABLES.reduce<Record<string, typeof BUILTIN_VARIABLES>>((acc, v) => {
      (acc[v.category] ??= []).push(v);
      return acc;
    }, {}),
  );

  const VARIABLE_GROUPS = $derived.by(() => {
    const dashboardVars = dashboardVariables.filter((v) => v.name.trim());
    const groups: [string, { name: string; description: string }[]][] = [];
    if (dashboardVars.length > 0) {
      groups.push([
        'Dashboard variables',
        dashboardVars.map((v) => ({
          name: v.name,
          description: v.value ? `Current value: ${v.value}` : 'No value set yet',
        })),
      ]);
    }
    groups.push(...BUILTIN_VARIABLE_GROUPS);
    return groups;
  });

  function openVariableMenu() {
    if (!variableMenuBtnEl) return;
    const r = variableMenuBtnEl.getBoundingClientRect();
    variableMenuX = r.left;
    variableMenuY = r.bottom + 4;
    showVariableMenu = true;
  }

  function insertVariable(name: string) {
    const token = `{{${name}}}`;
    if (sqlEditorRef) {
      sqlEditorRef.insertAtCursor(token);
    } else {
      sql += token;
    }
    showVariableMenu = false;
  }

  const sqlDialect = $derived(
    connectionsStore.getById(connectionId)?.dialectInfo?.editorDialect ?? 'sql',
  );

  $effect(() => {
    if (!connectionId || !connectionsStore.isActive(connectionId)) {
      databaseOptions = [];
      return;
    }
    let cancelled = false;
    schemaApi
      .listDatabases(connectionId)
      .then((dbs) => {
        if (!cancelled) {
          databaseOptions = dbs;
          databaseOptionsError = '';
        }
      })
      .catch((e) => {
        if (!cancelled) {
          databaseOptions = [];
          databaseOptionsError = errorMessage(e);
        }
      });
    return () => {
      cancelled = true;
    };
  });

  // ── Chart settings ───────────────────────────────────────────────────────

  const BLANK_CHART: WidgetChartSettings = {
    chartType: 'bar-vertical',
    xColumn: '',
    yColumn: '',
    y2Column: '',
    colorColumn: '',
    sizeColumn: '',
    bins: 20,
  };
  let chart = $state<WidgetChartSettings>(untrack(() => ({ ...BLANK_CHART, ...widget?.chart })));
  let chartColumns = $state<string[]>([]);
  let chartColumnsError = $state('');
  let chartColumnsLoading = $state(false);

  const chartNeedsX = $derived(chart.chartType !== 'histogram');
  const chartNeedsY2 = $derived(chart.chartType === 'dual-axis');
  const chartNeedsGroup = $derived(
    ['stacked-bar', 'grouped-bar', 'heatmap', 'box-plot'].includes(chart.chartType),
  );
  const chartNeedsSize = $derived(chart.chartType === 'bubble');
  const canLoadChartColumns = $derived(
    !!connectionId &&
      connectionsStore.isActive(connectionId) &&
      !!sql.trim() &&
      !sql.includes('{{') &&
      !isMutatingStatement(sql),
  );

  function columnOptions(current: string, empty: string) {
    const names =
      chartColumns.includes(current) || !current ? chartColumns : [current, ...chartColumns];
    return [{ value: '', label: empty }, ...names.map((n) => ({ value: n, label: n }))];
  }

  /** Run the widget's query for one row to list its columns. */
  async function loadChartColumns() {
    if (!canLoadChartColumns || chartColumnsLoading) return;
    chartColumnsLoading = true;
    chartColumnsError = '';
    try {
      const r = await queryApi.executeQuery(connectionId, sql, 0, 1, database || null);
      if (r.error) {
        chartColumnsError = r.error;
      } else {
        chartColumns = r.columns.map((c) => c.name);
      }
    } catch (e) {
      chartColumnsError = errorMessage(e);
    } finally {
      chartColumnsLoading = false;
    }
  }

  // ── Query Builder state ───────────────────────────────────────────────────

  let showQueryBuilder = $state(false);
  let qbTables = $state<SchemaTable[]>([]);
  let qbLoading = $state(false);
  let qbError = $state('');
  const columnCache = new Map<string, SchemaColumn[]>();

  async function openBuilder() {
    if (!connectionId || !connectionsStore.isActive(connectionId)) return;
    qbLoading = true;
    qbError = '';
    try {
      const databases = await schemaApi.listDatabases(connectionId);
      const rows: SchemaTable[] = [];
      for (const db of databases) {
        const tables = await schemaApi.listTables(connectionId, db);
        for (const t of tables) rows.push({ database: db, name: t.name });
      }
      qbTables = rows;
      showQueryBuilder = true;
    } catch (e) {
      qbError = errorMessage(e);
    } finally {
      qbLoading = false;
    }
  }

  async function loadColumns(db: string, table: string): Promise<SchemaColumn[]> {
    const key = `${db}.${table}`;
    const cached = columnCache.get(key);
    if (cached) return cached;
    const cols = await schemaApi.listColumns(connectionId, db, table);
    const result = cols.map((c) => ({ name: c.name, dataType: c.dataType }));
    columnCache.set(key, result);
    return result;
  }

  function handleSave() {
    onsave({
      title: title || 'Widget',
      connectionId,
      database: database || null,
      sql,
      displayType,
      chart: displayType === 'chart' ? { ...chart } : undefined,
      singleValueFormat: displayType === 'count' ? singleValueFormat : undefined,
      singleValueCurrency:
        displayType === 'count' && singleValueFormat === 'currency'
          ? singleValueCurrency
          : undefined,
      buttonLabel: displayType === 'button' ? buttonLabel || 'Run' : undefined,
      buttonConfirm: displayType === 'button' ? buttonConfirm : undefined,
      buttonConfirmMessage:
        displayType === 'button' && buttonConfirm ? buttonConfirmMessage : undefined,
      color: color || null,
      pollIntervalMs: displayType === 'button' ? null : pollIntervalMs,
      w,
      h,
    });
  }

  const canSave = $derived(
    connectionId &&
      sql.trim().length > 0 &&
      !(pollChoice === 'custom' && displayType !== 'button' && pollIntervalMs === null),
  );

  const SINGLE_VALUE_FORMATS: { value: SingleValueFormat; label: string }[] = [
    { value: 'auto', label: 'Auto' },
    { value: 'number', label: 'Number' },
    { value: 'number_compact', label: 'Number (compact)' },
    { value: 'currency', label: 'Currency' },
    { value: 'percent', label: 'Percentage' },
    { value: 'date', label: 'Date' },
    { value: 'datetime', label: 'Date & Time' },
    { value: 'boolean', label: 'Boolean' },
    { value: 'text', label: 'Text' },
  ];

  const CURRENCIES = [
    { value: 'USD', label: 'USD — US Dollar' },
    { value: 'EUR', label: 'EUR — Euro' },
    { value: 'GBP', label: 'GBP — British Pound' },
    { value: 'JPY', label: 'JPY — Japanese Yen' },
    { value: 'CAD', label: 'CAD — Canadian Dollar' },
    { value: 'AUD', label: 'AUD — Australian Dollar' },
    { value: 'CHF', label: 'CHF — Swiss Franc' },
    { value: 'CNY', label: 'CNY — Chinese Yuan' },
    { value: 'INR', label: 'INR — Indian Rupee' },
    { value: 'BRL', label: 'BRL — Brazilian Real' },
    { value: 'MXN', label: 'MXN — Mexican Peso' },
    { value: 'SGD', label: 'SGD — Singapore Dollar' },
    { value: 'HKD', label: 'HKD — Hong Kong Dollar' },
    { value: 'NOK', label: 'NOK — Norwegian Krone' },
    { value: 'SEK', label: 'SEK — Swedish Krona' },
    { value: 'DKK', label: 'DKK — Danish Krone' },
    { value: 'NZD', label: 'NZD — New Zealand Dollar' },
    { value: 'ZAR', label: 'ZAR — South African Rand' },
    { value: 'KRW', label: 'KRW — South Korean Won' },
  ];

  const DISPLAY_TYPES: { value: WidgetDisplayType; label: string }[] = [
    { value: 'count', label: 'Single Value' },
    { value: 'table', label: 'Table' },
    { value: 'bar_chart', label: 'Bar Chart' },
    { value: 'line_chart', label: 'Line Chart' },
    { value: 'chart', label: 'Chart' },
    { value: 'countdown', label: 'Countdown' },
    { value: 'button', label: 'Button' },
  ];
</script>

<Modal label="Widget Editor" onbackdropclick={oncancel}>
  <div class="dialog" style:--dash-accent={accentColor}>
    <div class="dialog-header">
      <h3 class="dialog-title">{widget ? 'Edit Widget' : 'Add Widget'}</h3>
      <button class="close-btn" onclick={oncancel} aria-label="Close" type="button">
        <CloseIcon width={14} height={14} strokeWidth={2} />
      </button>
    </div>

    <div class="dialog-body">
      <!-- Title -->
      <div class="field">
        <label class="field-label" for="widget-title">Title</label>
        <div class="title-row">
          <input
            id="widget-title"
            class="field-input"
            type="text"
            placeholder="Widget title…"
            bind:value={title}
          />
          <div class="color-row" title="Accent colour">
            <input
              class="color-input"
              type="color"
              value={color || accentColor || '#4f46e5'}
              oninput={(e) => (color = e.currentTarget.value)}
              aria-label="Widget accent colour"
            />
            {#if color}
              <button
                type="button"
                class="color-clear"
                onclick={() => (color = '')}
                aria-label="Clear widget accent colour">Clear</button
              >
            {/if}
          </div>
        </div>
      </div>

      <!-- Connection -->
      <div class="field">
        <label class="field-label" for="widget-conn">Connection</label>
        <Select
          id="widget-conn"
          bind:value={connectionId}
          options={connectionsStore.profiles.map((p) => ({ value: p.id, label: p.name }))}
          aria-label="Connection"
          size="sm"
          style={accentStyle}
        />
      </div>

      <!-- Database -->
      <div class="field">
        <label class="field-label" for="widget-db">Database</label>
        <Select
          id="widget-db"
          bind:value={database}
          options={databaseOptions.map((d) => ({ value: d, label: d }))}
          aria-label="Database"
          placeholder="(optional)"
          searchable
          size="sm"
          style={accentStyle}
        />
        {#if databaseOptionsError}
          <p class="builder-error">{databaseOptionsError}</p>
        {/if}
      </div>

      <!-- SQL -->
      <div class="field">
        <div class="sql-label-row">
          <label class="field-label" for="widget-sql">SQL</label>
          <div class="sql-label-actions">
            <button
              class="builder-open-btn"
              type="button"
              onclick={() => sqlEditorRef?.format()}
              title={`Format SQL (${shortcutsStore.getShortcut('QUERY_FORMAT')})`}
            >
              <CodeBracketsIcon size={11} /> Format
            </button>
            <button
              bind:this={variableMenuBtnEl}
              class="builder-open-btn"
              type="button"
              onclick={openVariableMenu}
              title="Insert a built-in variable"
            >
              <CodeBracketsIcon size={11} /> Variables
            </button>
            <button
              class="builder-open-btn"
              type="button"
              disabled={qbLoading || !connectionsStore.isActive(connectionId)}
              onclick={openBuilder}
              title={!connectionsStore.isActive(connectionId) ? 'Connect to a database first' : ''}
              >{qbLoading ? 'Loading…' : 'Query Builder'}</button
            >
          </div>
        </div>
        {#if qbError}<p class="builder-error">{qbError}</p>{/if}
        <SqlEditor
          bind:this={sqlEditorRef}
          bind:value={sql}
          dialect={sqlDialect}
          id="widget-sql"
          placeholder="SELECT COUNT(*) FROM ..."
          minHeight="110px"
        />
      </div>

      <ContextMenu
        x={variableMenuX}
        y={variableMenuY}
        open={showVariableMenu}
        onclose={() => (showVariableMenu = false)}
        minWidth={280}
      >
        <div style:--dash-accent={accentColor}>
          {#each VARIABLE_GROUPS as [category, vars]}
            <div class="variable-menu-group-label">{category}</div>
            {#each vars as bv}
              <CtxItem onclick={() => insertVariable(bv.name)}>
                <div class="variable-menu-item">
                  <code>{'{{'}{bv.name}{'}}'}</code>
                  <span class="variable-menu-desc">{bv.description}</span>
                </div>
              </CtxItem>
            {/each}
          {/each}
        </div>
      </ContextMenu>

      <!-- Display type -->
      <div class="field">
        <span class="field-label">Display as</span>
        <div class="display-types">
          {#each DISPLAY_TYPES as dt}
            <button
              class="display-btn"
              class:active={displayType === dt.value}
              type="button"
              onclick={() => (displayType = dt.value)}>{dt.label}</button
            >
          {/each}
        </div>
      </div>

      {#if displayType === 'count'}
        <div class="field">
          <label class="field-label" for="sv-format">Value format</label>
          <Select
            id="sv-format"
            bind:value={singleValueFormat}
            options={SINGLE_VALUE_FORMATS}
            size="sm"
            style={accentStyle}
          />
        </div>
        {#if singleValueFormat === 'currency'}
          <div class="field">
            <label class="field-label" for="sv-currency">Currency</label>
            <Select
              id="sv-currency"
              bind:value={singleValueCurrency}
              options={CURRENCIES}
              size="sm"
              searchable
              style={accentStyle}
            />
          </div>
        {/if}
      {/if}

      {#if displayType === 'chart'}
        <div class="field">
          <label class="field-label" for="chart-type">Chart type</label>
          <Select
            id="chart-type"
            bind:value={chart.chartType}
            options={CHART_TYPES.map((t) => ({ value: t.key, label: t.label }))}
            size="sm"
            style={accentStyle}
          />
        </div>
        <div class="field">
          <div class="sql-label-row">
            <span class="field-label">Columns</span>
            <button
              class="builder-open-btn"
              type="button"
              disabled={!canLoadChartColumns || chartColumnsLoading}
              title={canLoadChartColumns
                ? 'Run the query for one row to list its columns'
                : 'Needs an active connection and a SELECT without variables'}
              onclick={loadChartColumns}>{chartColumnsLoading ? 'Loading…' : 'Load columns'}</button
            >
          </div>
          <div class="chart-columns">
            {#if chartNeedsX}
              <span class="chart-col-label">X axis</span>
              <Select
                bind:value={chart.xColumn}
                options={columnOptions(chart.xColumn, '(first text column)')}
                aria-label="X axis column"
                size="sm"
                style={accentStyle}
              />
            {/if}
            <span class="chart-col-label"
              >{chart.chartType === 'pie'
                ? 'Value'
                : chart.chartType === 'histogram'
                  ? 'Column'
                  : 'Y axis'}</span
            >
            <Select
              bind:value={chart.yColumn}
              options={columnOptions(chart.yColumn, '(first number column)')}
              aria-label="Y axis column"
              size="sm"
              style={accentStyle}
            />
            {#if chartNeedsY2}
              <span class="chart-col-label">Y2 axis</span>
              <Select
                bind:value={chart.y2Column}
                options={columnOptions(chart.y2Column, '— none —')}
                aria-label="Y2 axis column"
                size="sm"
                style={accentStyle}
              />
            {/if}
            {#if chartNeedsGroup}
              <span class="chart-col-label"
                >{chart.chartType === 'heatmap' ? 'Value' : 'Group by'}</span
              >
              <Select
                bind:value={chart.colorColumn}
                options={columnOptions(chart.colorColumn, '— none —')}
                aria-label="Group by column"
                size="sm"
                style={accentStyle}
              />
            {/if}
            {#if chartNeedsSize}
              <span class="chart-col-label">Size</span>
              <Select
                bind:value={chart.sizeColumn}
                options={columnOptions(chart.sizeColumn, '— fixed —')}
                aria-label="Size column"
                size="sm"
                style={accentStyle}
              />
            {/if}
            {#if chart.chartType === 'histogram'}
              <label class="chart-col-label" for="chart-bins">Bins</label>
              <input
                id="chart-bins"
                class="field-input"
                type="number"
                min="2"
                max="200"
                bind:value={chart.bins}
              />
            {/if}
          </div>
          {#if chartColumnsError}
            <p class="builder-error">{chartColumnsError}</p>
          {/if}
        </div>
      {/if}

      {#if displayType === 'button'}
        <div class="field">
          <label class="field-label" for="btn-label">Button label</label>
          <input
            id="btn-label"
            class="field-input"
            type="text"
            placeholder="Run"
            bind:value={buttonLabel}
          />
        </div>
        <div class="field">
          <label class="checkbox-label" for="btn-confirm">
            <input id="btn-confirm" type="checkbox" bind:checked={buttonConfirm} />
            Ask for confirmation before running
          </label>
        </div>
        {#if buttonConfirm}
          <div class="field">
            <label class="field-label" for="btn-confirm-message">Confirmation message</label>
            <input
              id="btn-confirm-message"
              class="field-input"
              type="text"
              placeholder="Are you sure you want to run this?"
              bind:value={buttonConfirmMessage}
            />
          </div>
        {/if}
      {/if}

      {#if displayType !== 'button'}
        <div class="field">
          <label class="field-label" for="widget-poll">Live refresh</label>
          <div class="poll-row">
            <Select
              id="widget-poll"
              bind:value={pollChoice}
              options={POLL_OPTIONS}
              size="sm"
              style={accentStyle}
            />
            {#if pollChoice === 'custom'}
              <input
                id="widget-poll-custom"
                class="field-input field-input--sm"
                type="number"
                min={MIN_POLL_INTERVAL_MS / 1000}
                max={MAX_POLL_INTERVAL_MS / 1000}
                step="1"
                bind:value={customPollSeconds}
                aria-label="Custom refresh interval in seconds"
              />
              <span class="poll-unit">seconds</span>
            {/if}
          </div>
          <p class="field-hint">Re-runs the query on this interval while the dashboard is open.</p>
        </div>
      {/if}

      <!-- Grid size -->
      <div class="field-row">
        <div class="field">
          <label class="field-label" for="widget-w">Width (1–12 cols)</label>
          <input
            id="widget-w"
            class="field-input field-input--sm"
            type="number"
            min="1"
            max="12"
            bind:value={w}
          />
        </div>
        <div class="field">
          <label class="field-label" for="widget-h">Height (1–16 rows)</label>
          <input
            id="widget-h"
            class="field-input field-input--sm"
            type="number"
            min="1"
            max="16"
            bind:value={h}
          />
        </div>
      </div>
    </div>

    <div class="dialog-footer">
      <button class="btn btn-secondary" onclick={oncancel} type="button">Cancel</button>
      <button class="btn btn-primary" onclick={handleSave} disabled={!canSave} type="button">
        {widget ? 'Save' : 'Add Widget'}
      </button>
    </div>
  </div>
</Modal>

{#if showQueryBuilder}
  <QueryBuilderModal
    tables={qbTables}
    {loadColumns}
    defaultDatabase={database}
    oninsert={(generatedSql) => {
      sql = generatedSql;
      showQueryBuilder = false;
    }}
    onclose={() => {
      showQueryBuilder = false;
    }}
  />
{/if}

<style>
  .chart-columns {
    display: grid;
    grid-template-columns: auto 1fr;
    align-items: center;
    gap: var(--spacing-1) var(--spacing-2);
  }

  .chart-col-label {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .dialog {
    background: var(--color-bg-overlay);
    border: 1px solid var(--color-border-strong);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-lg);
    width: min(540px, calc(100vw - 32px));
    max-height: calc(100vh - 64px);
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }

  .dialog-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--spacing-4) var(--spacing-5);
    border-bottom: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .dialog-title {
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
    margin: 0;
  }

  .close-btn {
    display: grid;
    place-items: center;
    width: 24px;
    height: 24px;
    border-radius: var(--radius-md);
    color: var(--color-text-muted);
    cursor: pointer;
    background: none;
    border: none;
  }

  .close-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .dialog-body {
    flex: 1;
    overflow-y: auto;
    padding: var(--spacing-4) var(--spacing-5);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-3);
  }

  .dialog-footer {
    display: flex;
    justify-content: flex-end;
    gap: var(--spacing-2);
    padding: var(--spacing-3) var(--spacing-5);
    border-top: 1px solid var(--color-border);
    flex-shrink: 0;
  }

  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }

  .field-row {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: var(--spacing-3);
  }

  .field-label {
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-secondary);
  }

  .field-input {
    padding: 6px var(--spacing-2);
    font-size: var(--font-size-sm);
    background: var(--color-bg-input, var(--color-bg-secondary));
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    color: var(--color-text-primary);
    outline: none;
    font-family: var(--font-family-ui);
  }

  .field-input:focus {
    border-color: var(--dash-accent, var(--color-accent));
  }

  .field-input--sm {
    width: 100px;
  }

  .poll-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .poll-unit,
  .field-hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .field-hint {
    margin: 0;
  }

  .title-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .title-row .field-input {
    flex: 1;
  }

  .color-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
    flex-shrink: 0;
  }

  .color-input {
    width: 28px;
    height: 28px;
    padding: 2px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-primary);
    cursor: pointer;
  }

  .color-clear {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    text-decoration: underline;
    white-space: nowrap;
    background: none;
    border: none;
    cursor: pointer;
    padding: 0;
  }

  .color-clear:hover {
    color: var(--color-text-secondary);
  }

  .checkbox-label {
    display: flex;
    align-items: center;
    gap: 6px;
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-secondary);
    cursor: pointer;
  }

  .display-types {
    display: flex;
    gap: 4px;
    flex-wrap: wrap;
  }

  .display-btn {
    padding: 4px 12px;
    font-size: var(--font-size-xs);
    border-radius: var(--radius-md);
    border: 1px solid var(--color-border);
    background: var(--color-bg-secondary);
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast),
      border-color var(--transition-fast);
  }

  .display-btn.active {
    background: color-mix(in srgb, var(--dash-accent, var(--color-accent)) 15%, transparent);
    color: var(--dash-accent, var(--color-accent));
    border-color: var(--dash-accent, var(--color-accent));
    font-weight: var(--font-weight-medium);
  }

  .btn {
    padding: var(--spacing-2) var(--spacing-4);
    font-size: var(--font-size-sm);
    border-radius: var(--radius-sm);
    cursor: pointer;
    font-family: var(--font-family-ui);
    font-weight: var(--font-weight-medium);
    transition: background var(--transition-fast);
    border: none;
  }

  .btn-secondary {
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    color: var(--color-text-secondary);
  }

  .btn-secondary:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .btn-primary {
    background: var(--dash-accent, var(--color-accent));
    color: #fff;
  }

  .btn-primary:hover:not(:disabled) {
    opacity: 0.9;
  }

  .btn-primary:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .sql-label-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
  }

  .builder-open-btn {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: var(--font-size-xs);
    font-weight: var(--font-weight-medium);
    padding: 2px 8px;
    background: var(--color-bg-secondary);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    color: var(--color-text-secondary);
    cursor: pointer;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
  }

  .builder-open-btn:hover:not(:disabled) {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .builder-open-btn:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .builder-error {
    font-size: var(--font-size-xs);
    color: var(--color-danger);
    margin: 0;
  }

  .sql-label-actions {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .variable-menu-group-label {
    padding: var(--spacing-2) var(--spacing-3) 2px;
    font-size: 10px;
    font-weight: var(--font-weight-semibold);
    text-transform: uppercase;
    letter-spacing: 0.06em;
    color: var(--color-text-muted);
  }

  .variable-menu-item {
    display: flex;
    flex-direction: column;
    gap: 1px;
  }

  .variable-menu-item code {
    font-family: var(--font-family-mono);
    font-size: var(--font-size-xs);
    color: var(--dash-accent, var(--color-accent));
  }

  .variable-menu-desc {
    font-size: 10.5px;
    color: var(--color-text-muted);
    white-space: normal;
  }
</style>
