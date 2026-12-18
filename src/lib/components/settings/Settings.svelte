<!--
  Settings — application settings page with sections for General, Editor,
  Keyboard, and Connections (placeholder).
-->
<script module>
  let lastActiveSection = 'general';
  let lastScrollTop = 0;
  let lastThemeEditorScrollTop = 0;
</script>

<script lang="ts">
  import { parseAiTableKey } from '$lib/ai/tableAccess';
  import { onMount, tick } from 'svelte';
  import { useSettings } from '$lib/stores/settings.svelte';
  import { useTags } from '$lib/stores/tags.svelte';
  import { useDashboards } from '$lib/stores/dashboards.svelte';
  import { useShortcuts } from '$lib/stores/shortcuts.svelte';
  import { useConnections } from '$lib/stores/connections.svelte';
  import KeyboardShortcuts from '$lib/components/settings/KeyboardShortcuts.svelte';
  import ThemeEditor from '$lib/components/settings/ThemeEditor.svelte';
  import * as themesApi from '$lib/tauri/themes';
  import * as savedQueriesApi from '$lib/tauri/saved_queries';
  import {
    DEFAULT_SETTINGS,
    type AiContextLevel,
    type AppSettings,
    type ThemeMeta,
    type SoftDeleteConditionType,
  } from '$lib/types';
  import { errorMessage } from '$lib/utils/errors';
  import { useToast } from '$lib/stores/toast.svelte';
  import Modal from '$lib/components/Modal.svelte';
  import ConfirmDialog from '$lib/components/ui/ConfirmDialog.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import Checkbox from '$lib/components/ui/Checkbox.svelte';
  import { save as saveDialog, open as openDialog } from '@tauri-apps/plugin-dialog';
  import { getVersion } from '@tauri-apps/api/app';
  import { ALL_THEME_VARS } from './theme-variables';
  import type { ThemeData } from '$lib/types';
  import CloseIcon from '$lib/components/icons/CloseIcon.svelte';
  import ChevronIcon from '$lib/components/icons/ChevronIcon.svelte';
  import { BUILTIN_DATABASES, BUILTIN_TABLE_PATTERNS } from '$lib/utils/system-items';
  import { effectivePalette } from '$lib/charts/chartConfig';

  type Section =
    | 'general'
    | 'table-view'
    | 'editor'
    | 'keyboard'
    | 'connections'
    | 'tags'
    | 'appearance'
    | 'tabs'
    | 'ai';

  const tagsStore = useTags();
  const shortcutsStore = useShortcuts();
  const connectionsStore = useConnections();

  const AI_CONTEXT_OPTIONS = [
    { value: 'none', label: 'None' },
    { value: 'structure', label: 'Structure only' },
    { value: 'structure_and_data', label: 'Structure + sample data' },
  ];

  // Saved connections that don't have a context-level override yet.
  const overrideConnectionOptions = $derived(
    connectionsStore.profiles
      .filter((p) => !p.unsaved && !(p.id in (settings.aiContextLevelOverrides ?? {})))
      .map((p) => ({ value: p.id, label: p.name })),
  );

  /** Tables with an AI limit, for the list in Settings › AI. */
  const aiLimitedTables = $derived.by(() =>
    Object.entries(settings.aiTableAccess ?? {})
      .map(([key, access]) => ({ key, access, ref: parseAiTableKey(key) }))
      .filter((t) => t.ref !== null),
  );

  function removeAiTableLimit(key: string) {
    const next = { ...(settings.aiTableAccess ?? {}) };
    delete next[key];
    update('aiTableAccess', next);
  }

  /** Set (or with null, remove) a connection's AI context level override. */
  function setContextOverride(connectionId: string, level: AiContextLevel | null) {
    const next = { ...(settings.aiContextLevelOverrides ?? {}) };
    if (level) next[connectionId] = level;
    else delete next[connectionId];
    update('aiContextLevelOverrides', next);
  }
  const chartPalette = $derived.by(() => effectivePalette(null, settings.chartPalette));

  function setChartColor(i: number, value: string) {
    const next = [...chartPalette];
    next[i] = value;
    update('chartPalette', next);
  }

  let newTagName = $state('');
  let newTagColor = $state('#4f46e5');

  // Which AppSettings keys are editable on each section's page. Used to power
  // per-page "reset to defaults". Sections not listed here (e.g. 'tags') have
  // no defaultable settings of their own and get no reset button.
  const SECTION_SETTINGS_KEYS: Partial<Record<Section, (keyof AppSettings)[]>> = {
    general: ['historyMaxEntries', 'savedQueriesDirectory', 'autoUpdateCheck'],
    'table-view': [
      'pageSize',
      'cellMaxLines',
      'newlineReplacement',
      'tableLivePollIntervalMs',
      'booleanDisplay',
      'clickOutsideEdit',
      'nowTimeSource',
      'newRowPosition',
      'confirmBeforeDelete',
      'confirmDestructiveActionsWithTypedName',
      'localSearchHighlight',
      'highlightTodayDate',
      'softDeleteHighlight',
      'softDeleteStrikethrough',
      'softDeleteConditions',
    ],
    editor: [
      'editorTabSize',
      'editorLineWrap',
      'editorRelativeLineNumbers',
      'fontFamily',
      'fontSize',
      'queryLivePollIntervalMs',
      'saveOnRun',
      'formatKeywordCase',
      'formatStyle',
      'formatIndentStyle',
      'formatLinesBetweenQueries',
    ],
    connections: ['showSystemItems', 'systemDatabases', 'systemTablePatterns'],
    appearance: [
      'theme',
      'sidebarFloating',
      'statusBarVisible',
      'sidebarToggleButtonsVisible',
      'maxHorizontalSplits',
      'maxVerticalSplits',
      'rightSidebarPanelOrder',
      'rightSidebarHiddenPanels',
      'chartPalette',
    ],
    tabs: [
      'openItemsLocation',
      'tabCloseFocusBehavior',
      'newTabPosition',
      'reopenTabsOnStartup',
      'emptyPanelMode',
      'emptyPanelDashboardId',
      'confirmCloseUnsavedQuery',
      'confirmCloseUnsavedTable',
    ],
    ai: [
      'aiProvider',
      'aiApiKey',
      'aiBaseUrl',
      'aiModel',
      'aiContextLevel',
      'aiDataSampleRows',
      'aiContextLevelOverrides',
      'aiTableAccess',
      'aiWarnNoContext',
      'aiWarnCheckQueries',
    ],
  };

  // Every setting shown on a settings page. "Reset all" is limited to these so it
  // leaves alone app state that lives in DEFAULT_SETTINGS but is not edited here
  // (sidebar visibility, status bar segments and similar).
  const ALL_PAGE_SETTINGS_KEYS = [...new Set(Object.values(SECTION_SETTINGS_KEYS).flat())];

  function cloneDefault<K extends keyof AppSettings>(key: K): AppSettings[K] {
    const value = DEFAULT_SETTINGS[key];
    return Array.isArray(value) ? ([...value] as AppSettings[K]) : value;
  }

  function settingsEqual<K extends keyof AppSettings>(key: K): boolean {
    return JSON.stringify(settings[key]) === JSON.stringify(DEFAULT_SETTINGS[key]);
  }

  function moveTag(index: number, direction: -1 | 1): void {
    const target = index + direction;
    if (target < 0 || target >= tagsStore.tags.length) return;
    const ids = tagsStore.tags.map((t) => t.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    tagsStore.reorder(ids);
  }

  let activeSection = $state<Section>(lastActiveSection as Section);
  let settingsContentEl = $state<HTMLElement | null>(null);
  let themeEditorWrapEl = $state<HTMLElement | null>(null);

  $effect(() => {
    lastActiveSection = activeSection;
  });

  $effect(() => {
    const el = settingsContentEl;
    if (!el) return;
    tick().then(() => {
      el.scrollTop = lastScrollTop;
    });
  });

  const settingsStore = useSettings();
  const settings = $derived(settingsStore.settings);
  const dashboardsStore = useDashboards();
  const toast = useToast();

  const BUILTIN_THEMES = [
    'system',
    'light',
    'dark',
    'high-contrast',
    'ssms',
    'modern-light',
    'modern-dark',
  ];

  let userThemes = $state<ThemeMeta[]>([]);
  let themeError = $state<string | null>(null);
  let creatingTheme = $state(false);
  let newThemeName = $state('');
  let newThemeBase = $state('light');
  let confirmingDelete = $state(false);
  let confirmingResetSystemDatabases = $state(false);
  let confirmingResetSystemTablePatterns = $state(false);
  let confirmingResetPage = $state(false);
  let confirmingResetAll = $state(false);
  let appVersion = $state<string | null>(null);

  const isCustomTheme = $derived(!BUILTIN_THEMES.includes(settings.theme));

  const activeSectionLabel = $derived(
    activeSection === 'table-view'
      ? 'Table View'
      : activeSection === 'ai'
        ? 'AI'
        : activeSection.charAt(0).toUpperCase() + activeSection.slice(1),
  );

  const sectionIsDefault = $derived.by(() => {
    if (activeSection === 'tags') return true;
    if (activeSection === 'keyboard') {
      return shortcutsStore.preset === 'vscode' && shortcutsStore.overrides.size === 0;
    }
    const keys = SECTION_SETTINGS_KEYS[activeSection] ?? [];
    return keys.every((key) => settingsEqual(key));
  });

  const allSettingsIsDefault = $derived.by(() => {
    const allDefault = ALL_PAGE_SETTINGS_KEYS.every((key) => settingsEqual(key));
    return allDefault && shortcutsStore.preset === 'vscode' && shortcutsStore.overrides.size === 0;
  });

  const themeOptions = $derived([
    {
      group: 'Built-in',
      options: [
        { value: 'system', label: 'System' },
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'high-contrast', label: 'High Contrast' },
        { value: 'ssms', label: 'SSMS Retro' },
        { value: 'modern-light', label: 'Modern Light' },
        { value: 'modern-dark', label: 'Modern Dark' },
      ],
    },
    ...(userThemes.length > 0
      ? [{ group: 'Custom', options: userThemes.map((t) => ({ value: t.name, label: t.name })) }]
      : []),
  ]);

  const themeBaseOptions = $derived([
    {
      group: 'Built-in',
      options: [
        { value: 'light', label: 'Light' },
        { value: 'dark', label: 'Dark' },
        { value: 'high-contrast', label: 'High Contrast' },
        { value: 'ssms', label: 'SSMS Retro' },
        { value: 'modern-light', label: 'Modern Light' },
        { value: 'modern-dark', label: 'Modern Dark' },
      ],
    },
    ...(userThemes.length > 0
      ? [{ group: 'Custom', options: userThemes.map((t) => ({ value: t.name, label: t.name })) }]
      : []),
  ]);

  let resolvedQueriesDir = $state('');

  onMount(async () => {
    try {
      userThemes = await themesApi.themesList();
    } catch (err) {
      toast.addToast(errorMessage(err), 'error', 0);
    }
    try {
      resolvedQueriesDir = await savedQueriesApi.fileGetDir();
    } catch {
      resolvedQueriesDir = '';
    }
    try {
      appVersion = await getVersion();
    } catch {
      appVersion = null;
    }
  });

  async function browseQueriesDirectory() {
    const chosen = await openDialog({ directory: true, multiple: false });
    if (!chosen || typeof chosen !== 'string') return;
    await update('savedQueriesDirectory', chosen);
    resolvedQueriesDir = chosen;
  }

  async function resetQueriesDirectory() {
    await update('savedQueriesDirectory', '');
    try {
      resolvedQueriesDir = await savedQueriesApi.fileGetDir();
    } catch {
      resolvedQueriesDir = '';
    }
  }

  function startCreatingTheme() {
    newThemeName = '';
    const currentBase = BUILTIN_THEMES.includes(settings.theme)
      ? settings.theme
      : (userThemes.find((t) => t.name === settings.theme)?.extends ?? 'light');
    newThemeBase = currentBase === 'system' ? 'light' : currentBase;
    themeError = null;
    creatingTheme = true;
  }

  async function confirmCreateTheme() {
    const name = newThemeName.trim();
    if (!name) return;
    try {
      const variables = await resolveBaseVariables(newThemeBase);
      const data: ThemeData = { name, extends: newThemeBase, variables };
      await themesApi.themesWrite(name, data);
      const meta = { name, extends: newThemeBase };
      userThemes = [...userThemes, meta];
      await update('theme', name);
      creatingTheme = false;
      newThemeName = '';
    } catch (err) {
      themeError = errorMessage(err);
    }
  }

  async function resolveBaseVariables(base: string): Promise<Record<string, string>> {
    // Custom theme: variables are stored in the JSON file on disk.
    if (!BUILTIN_THEMES.includes(base)) {
      const data = await themesApi.themesRead(base);
      return { ...data.variables };
    }

    // Built-in theme: read the raw declared values from the CSS theme rules.
    // We deliberately avoid getComputedStyle here — it resolves nested var()
    // references (e.g. --app-background's var(--color-connection)) into static
    // literals, which would freeze what's meant to stay a live composite.
    const rules = collectStyleRules();
    const themeSelector = new RegExp(`\\[data-theme=(['"])${base}\\1\\]`);
    const isRoot = (selectorText: string) =>
      selectorText.split(',').some((s) => s.trim() === ':root');
    const isTheme = (selectorText: string) =>
      selectorText.split(',').some((s) => themeSelector.test(s.trim()));

    const variables: Record<string, string> = {};
    for (const v of ALL_THEME_VARS) {
      let rootValue: string | undefined;
      let themeValue: string | undefined;
      for (const rule of rules) {
        const value = rule.style.getPropertyValue(v).trim();
        if (!value) continue;
        if (isTheme(rule.selectorText)) themeValue = value;
        else if (isRoot(rule.selectorText)) rootValue = value;
      }
      variables[v] = themeValue ?? rootValue ?? '';
    }

    return variables;
  }

  function collectStyleRules(): CSSStyleRule[] {
    const rules: CSSStyleRule[] = [];
    const walk = (list: CSSRuleList) => {
      for (const rule of Array.from(list)) {
        if (rule instanceof CSSStyleRule) rules.push(rule);
        else if (rule instanceof CSSMediaRule) walk(rule.cssRules);
      }
    };
    for (const sheet of Array.from(document.styleSheets)) {
      try {
        walk(sheet.cssRules);
      } catch {
        // Cross-origin stylesheet; nothing we can read from it.
      }
    }
    return rules;
  }

  function cancelCreateTheme() {
    creatingTheme = false;
    newThemeName = '';
  }

  async function renameTheme(newName: string) {
    const oldName = settings.theme;
    if (!oldName || newName === oldName) return;
    try {
      const meta = await themesApi.themesRename(oldName, newName);
      userThemes = userThemes.map((t) => (t.name === oldName ? meta : t));
      await update('theme', meta.name);
    } catch (err) {
      toast.addToast(errorMessage(err), 'error', 0);
    }
  }

  async function deleteTheme() {
    const name = settings.theme;
    if (!name || BUILTIN_THEMES.includes(name)) return;
    try {
      await themesApi.themesDelete(name);
      userThemes = userThemes.filter((t) => t.name !== name);
      await update('theme', 'system');
      confirmingDelete = false;
    } catch (err) {
      toast.addToast(errorMessage(err), 'error', 0);
    }
  }

  async function exportTheme() {
    const filePath = await saveDialog({
      defaultPath: `${settings.theme}.json`,
      filters: [{ name: 'Theme', extensions: ['json'] }],
    });
    if (!filePath) return;
    try {
      await themesApi.themesExport(settings.theme, filePath);
    } catch (err) {
      toast.addToast(errorMessage(err), 'error', 0);
    }
  }

  async function importTheme() {
    const filePath = await openDialog({
      multiple: false,
      filters: [{ name: 'Theme', extensions: ['json'] }],
    });
    if (!filePath || typeof filePath !== 'string') return;
    try {
      const meta = await themesApi.themesImport(filePath);
      if (!userThemes.some((t) => t.name === meta.name)) {
        userThemes = [...userThemes, meta];
      } else {
        userThemes = userThemes.map((t) => (t.name === meta.name ? meta : t));
      }
      await update('theme', meta.name);
    } catch (err) {
      toast.addToast(errorMessage(err), 'error', 0);
    }
  }

  function sameItems(a: string[], b: string[]): boolean {
    if (a.length !== b.length) return false;
    const sortedA = [...a].sort();
    const sortedB = [...b].sort();
    return sortedA.every((v, i) => v === sortedB[i]);
  }

  const systemDatabasesIsDefault = $derived(
    sameItems(settings.systemDatabases, BUILTIN_DATABASES),
  );
  const systemTablePatternsIsDefault = $derived(
    sameItems(settings.systemTablePatterns, BUILTIN_TABLE_PATTERNS),
  );

  async function update<K extends keyof AppSettings>(key: K, value: AppSettings[K]) {
    await settingsStore.set(key, value);
  }

  async function resetSection(section: Section) {
    if (section === 'keyboard') {
      shortcutsStore.setPreset('vscode');
      await update('shortcutPreset', 'vscode');
      await shortcutsStore.resetAllOverrides();
      return;
    }
    const keys = SECTION_SETTINGS_KEYS[section] ?? [];
    for (const key of keys) {
      await update(key, cloneDefault(key));
    }
  }

  async function resetAllSettings() {
    for (const key of ALL_PAGE_SETTINGS_KEYS) {
      await update(key, cloneDefault(key));
    }
    await resetSection('keyboard');
  }
</script>

<svelte:window
  onkeydown={(e) => {
    if (e.key === 'Escape' && creatingTheme) cancelCreateTheme();
    if (e.key === 'Escape' && confirmingDelete) confirmingDelete = false;
  }}
/>

<div class="settings-page">
  <!-- Sidebar nav -->
  <nav class="settings-nav" aria-label="Settings sections">
    {#each ['general', 'table-view', 'editor', 'keyboard', 'connections', 'tags', 'appearance', 'tabs', 'ai'] as const as section}
      <button
        class="nav-item"
        class:active={activeSection === section}
        onclick={() => (activeSection = section)}
        aria-current={activeSection === section ? 'page' : undefined}
      >
        {section === 'table-view'
          ? 'Table View'
          : section === 'ai'
            ? 'AI'
            : section.charAt(0).toUpperCase() + section.slice(1)}
      </button>
    {/each}
    {#if !allSettingsIsDefault}
      <button class="nav-reset-all" onclick={() => (confirmingResetAll = true)}
        >Reset all settings</button
      >
    {/if}
  </nav>

  <!-- Content -->
  <div
    class="settings-content"
    bind:this={settingsContentEl}
    onscroll={(e) => {
      lastScrollTop = (e.currentTarget as HTMLElement).scrollTop;
    }}
  >
    {#if activeSection === 'general'}
      <div class="section-header">
        <h2 class="section-title">General</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">History Max Entries</span>
            <span class="label-hint">Maximum number of query history entries</span>
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="50"
            max="5000"
            value={settings.historyMaxEntries}
            onchange={(e) =>
              update(
                'historyMaxEntries',
                parseInt((e.currentTarget as HTMLInputElement).value, 10),
              )}
          />
        </div>
      </div>

      <h3 class="subsection-title">Saved Queries</h3>

      <div class="setting-group">
        <div class="setting-row setting-row--block">
          <div class="setting-label">
            <span class="label-text">Queries Directory</span>
            <span class="label-hint">
              Where .sql query files are stored. Point this to a folder inside a git repo to share
              queries with your team.
            </span>
          </div>
          <div class="dir-setting">
            <div class="dir-input-row">
              <input
                class="setting-input dir-input"
                type="text"
                placeholder={resolvedQueriesDir || 'Default location'}
                value={settings.savedQueriesDirectory}
                onchange={async (e) => {
                  const val = (e.currentTarget as HTMLInputElement).value.trim();
                  await update('savedQueriesDirectory', val);
                  resolvedQueriesDir = val || (await savedQueriesApi.fileGetDir());
                }}
                spellcheck={false}
                aria-label="Queries directory path"
              />
              <button class="action-btn" onclick={browseQueriesDirectory}>Browse…</button>
            </div>
            {#if settings.savedQueriesDirectory}
              <button class="action-btn" onclick={resetQueriesDirectory}>Reset to default</button>
            {/if}
          </div>
        </div>
      </div>

      <h3 class="subsection-title">Updates</h3>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Check for Updates Automatically</span>
            <span class="label-hint"
              >Check for new versions at startup and periodically when open</span
            >
          </div>
          <Checkbox
            checked={settings.autoUpdateCheck}
            onchange={(c) => update('autoUpdateCheck', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Version</span>
            <span class="label-hint">{appVersion ?? '—'}</span>
          </div>
        </div>
      </div>
    {:else if activeSection === 'table-view'}
      <div class="section-header">
        <h2 class="section-title">Table View</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Page Size</span>
            <span class="label-hint">Rows per page in query results</span>
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="10"
            max="1000"
            value={settings.pageSize}
            onchange={(e) =>
              update('pageSize', parseInt((e.currentTarget as HTMLInputElement).value, 10))}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Cell Max Lines</span>
            <span class="label-hint">Maximum number of lines shown per cell (1 = single line)</span>
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="1"
            max="20"
            value={settings.cellMaxLines}
            onchange={(e) =>
              update('cellMaxLines', parseInt((e.currentTarget as HTMLInputElement).value, 10))}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Newline Replacement</span>
            <span class="label-hint"
              >Character shown in place of newlines in table cells (leave empty to hide)</span
            >
          </div>
          <input
            class="setting-input setting-input--sm"
            type="text"
            value={settings.newlineReplacement}
            onchange={(e) =>
              update('newlineReplacement', (e.currentTarget as HTMLInputElement).value)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Live View Poll Interval</span>
            <span class="label-hint"
              >How often (ms) the table browser re-checks for new data when Live mode is on</span
            >
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="1000"
            max="300000"
            step="500"
            value={settings.tableLivePollIntervalMs}
            onchange={(e) =>
              update(
                'tableLivePollIntervalMs',
                parseInt((e.currentTarget as HTMLInputElement).value, 10),
              )}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Boolean Display</span>
            <span class="label-hint">How boolean and tinyint(1) values are shown in the table</span>
          </div>
          <Select
            value={settings.booleanDisplay}
            options={[
              { value: 'tick-cross', label: '✓ / ✗' },
              { value: 'true-false', label: 'True / False' },
              { value: '1-0', label: '1 / 0' },
              { value: 'as-saved', label: 'As saved in DB' },
            ]}
            onchange={(v) =>
              update('booleanDisplay', v as 'tick-cross' | 'true-false' | '1-0' | 'as-saved')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Click Outside Cell Edit</span>
            <span class="label-hint">What happens when you click outside an active cell editor</span
            >
          </div>
          <Select
            value={settings.clickOutsideEdit}
            options={[
              { value: 'discard', label: 'Discard changes' },
              { value: 'confirm', label: 'Keep changes' },
            ]}
            onchange={(v) => update('clickOutsideEdit', v as 'discard' | 'confirm')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">NOW Button Time Source</span>
            <span class="label-hint"
              >Time used when clicking NOW in the date/time cell editor<br />If you choose 'Database
              server', it will fall back to 'My machine' on error</span
            >
          </div>
          <Select
            value={settings.nowTimeSource}
            options={[
              { value: 'user', label: 'My machine' },
              { value: 'database', label: 'Database server' },
              { value: 'utc', label: 'UTC from my machine' },
            ]}
            onchange={(v) => update('nowTimeSource', v as 'user' | 'database' | 'utc')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">New Row Position</span>
            <span class="label-hint">Where new rows appear when inserted into a table</span>
          </div>
          <Select
            value={settings.newRowPosition}
            options={[
              { value: 'bottom', label: 'Bottom' },
              { value: 'top', label: 'Top' },
            ]}
            onchange={(v) => update('newRowPosition', v as 'top' | 'bottom')}
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Confirm Before Deleting Rows</span>
            <span class="label-hint"
              >Show a confirmation dialog when saving changes that include row deletions</span
            >
          </div>
          <Checkbox
            checked={settings.confirmBeforeDelete}
            onchange={(c) => update('confirmBeforeDelete', c)}
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Type to Confirm Major Destructive Actions</span>
            <span class="label-hint"
              >Require typing the connection name before dropping tables, schemas, or databases, or
              running a DELETE without a WHERE clause</span
            >
          </div>
          <Checkbox
            checked={settings.confirmDestructiveActionsWithTypedName}
            onchange={(c) => update('confirmDestructiveActionsWithTypedName', c)}
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Highlight Local Search Matches</span>
            <span class="label-hint">Highlight matching text in cells when using table search</span>
          </div>
          <Checkbox
            checked={settings.localSearchHighlight}
            onchange={(c) => update('localSearchHighlight', c)}
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Highlight Today's Date</span>
            <span class="label-hint"
              >Highlight cells containing today's date using the accent colour</span
            >
          </div>
          <Checkbox
            checked={settings.highlightTodayDate}
            onchange={(c) => update('highlightTodayDate', c)}
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Highlight Soft-Deleted Rows</span>
            <span class="label-hint"
              >Apply a coloured left border and background to rows that appear to be soft-deleted.
              You can set these colours in your Theme Editor.</span
            >
          </div>
          <Checkbox
            checked={settings.softDeleteHighlight}
            onchange={(c) => update('softDeleteHighlight', c)}
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Strike Through Soft-Deleted Rows</span>
            <span class="label-hint"
              >Apply strikethrough text to rows that appear to be soft-deleted</span
            >
          </div>
          <Checkbox
            checked={settings.softDeleteStrikethrough}
            onchange={(c) => update('softDeleteStrikethrough', c)}
          />
        </div>
      </div>

      {#if settings.softDeleteHighlight || settings.softDeleteStrikethrough}
        <h3 class="subsection-title">Soft-Delete Conditions</h3>
        <p class="section-description">
          A row is treated as soft-deleted if any condition matches. Colours can be customised in
          the theme editor (Table → Soft Deleted).
        </p>
        <div class="setting-group">
          {#each settings.softDeleteConditions as condition, i}
            <div class="setting-row soft-delete-row">
              <input
                class="setting-input soft-delete-col"
                type="text"
                placeholder="column"
                value={condition.column}
                onchange={(e) => {
                  const updated = [...settings.softDeleteConditions];
                  updated[i] = {
                    ...updated[i],
                    column: (e.currentTarget as HTMLInputElement).value.trim(),
                  };
                  update('softDeleteConditions', updated);
                }}
              />
              <Select
                value={condition.type}
                options={[
                  { value: 'not-null', label: 'is not null' },
                  { value: 'is-null', label: 'is null' },
                  { value: 'true', label: '= true' },
                  { value: 'false', label: '= false' },
                  { value: 'equals', label: 'equals' },
                ]}
                onchange={(v) => {
                  const updated = [...settings.softDeleteConditions];
                  updated[i] = { ...updated[i], type: v as SoftDeleteConditionType };
                  if (v !== 'equals') delete updated[i].value;
                  update('softDeleteConditions', updated);
                }}
              />
              {#if condition.type === 'equals'}
                <input
                  class="setting-input soft-delete-val"
                  type="text"
                  placeholder="value"
                  value={condition.value ?? ''}
                  onchange={(e) => {
                    const updated = [...settings.softDeleteConditions];
                    updated[i] = {
                      ...updated[i],
                      value: (e.currentTarget as HTMLInputElement).value,
                    };
                    update('softDeleteConditions', updated);
                  }}
                />
              {/if}
              <button
                class="action-btn action-btn--danger soft-delete-remove"
                aria-label="Remove condition"
                onclick={() => {
                  const updated = settings.softDeleteConditions.filter((_, idx) => idx !== i);
                  update('softDeleteConditions', updated);
                }}>×</button
              >
            </div>
          {/each}
        </div>
        <button
          class="action-btn"
          style="margin-top: var(--spacing-2);"
          onclick={() => {
            update('softDeleteConditions', [
              ...settings.softDeleteConditions,
              { column: '', type: 'not-null' },
            ]);
          }}>+ Add condition</button
        >
      {/if}
    {:else if activeSection === 'editor'}
      <div class="section-header">
        <h2 class="section-title">Editor</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Tab Size</span>
            <span class="label-hint">Number of spaces per tab</span>
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="1"
            max="8"
            value={settings.editorTabSize}
            onchange={(e) =>
              update('editorTabSize', parseInt((e.currentTarget as HTMLInputElement).value, 10))}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Line Wrap</span>
            <span class="label-hint">Wrap long lines in the editor</span>
          </div>
          <Checkbox
            checked={settings.editorLineWrap}
            onchange={(c) => update('editorLineWrap', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Relative Line Numbers</span>
            <span class="label-hint"
              >Number lines by their distance from the cursor, with the cursor line showing its
              actual number</span
            >
          </div>
          <Checkbox
            checked={settings.editorRelativeLineNumbers}
            onchange={(c) => update('editorRelativeLineNumbers', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Font Family</span>
            <span class="label-hint">Font used in the editor and results</span>
          </div>
          <input
            class="setting-input"
            type="text"
            value={settings.fontFamily}
            onchange={(e) => update('fontFamily', (e.currentTarget as HTMLInputElement).value)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Font Size</span>
            <span class="label-hint">Base font size in pixels</span>
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="8"
            max="32"
            value={settings.fontSize}
            onchange={(e) =>
              update('fontSize', parseInt((e.currentTarget as HTMLInputElement).value, 10))}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Live View Poll Interval</span>
            <span class="label-hint"
              >How often (ms) query results re-check for new data when Live mode is on</span
            >
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="1000"
            max="300000"
            step="500"
            value={settings.queryLivePollIntervalMs}
            onchange={(e) =>
              update(
                'queryLivePollIntervalMs',
                parseInt((e.currentTarget as HTMLInputElement).value, 10),
              )}
          />
        </div>
      </div>

      <h3 class="subsection-title">Saved Queries</h3>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Save on Run</span>
            <span class="label-hint"
              >Automatically save a saved query when it is run and has unsaved changes</span
            >
          </div>
          <Checkbox checked={settings.saveOnRun} onchange={(c) => update('saveOnRun', c)} />
        </div>
      </div>

      <h3 class="subsection-title">Format</h3>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Keyword Case</span>
            <span class="label-hint">Case applied to SQL keywords when formatting</span>
          </div>
          <Select
            value={settings.formatKeywordCase}
            options={[
              { value: 'upper', label: 'UPPER' },
              { value: 'lower', label: 'lower' },
              { value: 'preserve', label: 'Preserve' },
            ]}
            onchange={(v) => update('formatKeywordCase', v as 'upper' | 'lower' | 'preserve')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Format Style</span>
            <span class="label-hint">How much SQL is expanded when formatting</span>
          </div>
          <Select
            value={settings.formatStyle ?? 'expanded'}
            options={[
              { value: 'expanded', label: 'Expanded' },
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]}
            onchange={(v) => update('formatStyle', v as 'expanded' | 'comfortable' | 'compact')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Indent Style</span>
            <span class="label-hint">How clauses are indented (expanded mode only)</span>
          </div>
          <Select
            value={settings.formatIndentStyle}
            options={[
              { value: 'standard', label: 'Standard' },
              { value: 'tabularLeft', label: 'Tabular left' },
              { value: 'tabularRight', label: 'Tabular right' },
            ]}
            onchange={(v) =>
              update('formatIndentStyle', v as 'standard' | 'tabularLeft' | 'tabularRight')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Lines Between Queries</span>
            <span class="label-hint">Blank lines inserted between multiple statements</span>
          </div>
          <input
            class="setting-input setting-input--sm"
            type="number"
            min="0"
            max="10"
            value={settings.formatLinesBetweenQueries}
            onchange={(e) => {
              const v = Math.min(
                10,
                Math.max(0, parseInt((e.currentTarget as HTMLInputElement).value, 10) || 0),
              );
              (e.currentTarget as HTMLInputElement).value = String(v);
              update('formatLinesBetweenQueries', v);
            }}
          />
        </div>
      </div>
    {:else if activeSection === 'keyboard'}
      <div class="section-header">
        <h2 class="section-title">Keyboard Shortcuts</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>
      <p class="section-description">
        Click <strong>Record</strong> next to any action, then press the key combination you want. Press
        Escape to cancel recording.
      </p>
      <KeyboardShortcuts />
    {:else if activeSection === 'connections'}
      <div class="section-header">
        <h2 class="section-title">Connections</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Show System Items</span>
            <span class="label-hint">Show system databases and tables in the schema tree</span>
          </div>
          <Checkbox
            checked={settings.showSystemItems}
            onchange={(c) => update('showSystemItems', c)}
          />
        </div>

        <div class="setting-row setting-row--block">
          <div class="setting-label">
            <span class="label-text">System Databases</span>
            <span class="label-hint"
              >Databases shown with a wrench icon. Press Enter to add an entry.</span
            >
            {#if !systemDatabasesIsDefault}
              <button
                class="reset-link"
                onclick={() => (confirmingResetSystemDatabases = true)}>Reset to default</button
              >
            {/if}
          </div>
          <div class="tag-list">
            {#each settings.systemDatabases as db}
              <span class="tag">
                {db}
                <button
                  class="tag-remove"
                  aria-label="Remove {db}"
                  onclick={() =>
                    update(
                      'systemDatabases',
                      settings.systemDatabases.filter((d) => d !== db),
                    )}>×</button
                >
              </span>
            {/each}
            <input
              class="tag-input"
              type="text"
              placeholder="Add database…"
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  const val = (e.currentTarget as HTMLInputElement).value.trim();
                  if (val && !settings.systemDatabases.includes(val)) {
                    update('systemDatabases', [...settings.systemDatabases, val]);
                  }
                  (e.currentTarget as HTMLInputElement).value = '';
                  e.preventDefault();
                }
              }}
            />
          </div>
        </div>

        <div class="setting-row setting-row--block">
          <div class="setting-label">
            <span class="label-text">System Table Patterns</span>
            <span class="label-hint"
              >Tables matching these names are shown with a wrench icon. Matched case-insensitively.
              Press Enter to add an entry.</span
            >
            {#if !systemTablePatternsIsDefault}
              <button
                class="reset-link"
                onclick={() => (confirmingResetSystemTablePatterns = true)}
                >Reset to default</button
              >
            {/if}
          </div>
          <div class="tag-list">
            {#each settings.systemTablePatterns as pattern}
              <span class="tag">
                {pattern}
                <button
                  class="tag-remove"
                  aria-label="Remove {pattern}"
                  onclick={() =>
                    update(
                      'systemTablePatterns',
                      settings.systemTablePatterns.filter((p) => p !== pattern),
                    )}>×</button
                >
              </span>
            {/each}
            <input
              class="tag-input"
              type="text"
              placeholder="Add table name…"
              onkeydown={(e) => {
                if (e.key === 'Enter' || e.key === ',') {
                  const val = (e.currentTarget as HTMLInputElement).value.trim();
                  if (val && !settings.systemTablePatterns.includes(val)) {
                    update('systemTablePatterns', [...settings.systemTablePatterns, val]);
                  }
                  (e.currentTarget as HTMLInputElement).value = '';
                  e.preventDefault();
                }
              }}
            />
          </div>
        </div>
      </div>
    {:else if activeSection === 'tags'}
      <h2 class="section-title">Tags</h2>

      <div class="setting-group">
        <div class="setting-row setting-row--block">
          <div class="setting-label">
            <span class="label-text">Manage Tags</span>
            <span class="label-hint"
              >Tags can be assigned to connections from the connection edit form.</span
            >
          </div>

          {#if tagsStore.tags.length > 0}
            <div class="tag-manage-list">
              {#each tagsStore.tags as tag, index (tag.id)}
                <div class="tag-manage-row">
                  <div class="tag-reorder-btns">
                    <button
                      class="tag-reorder-btn"
                      aria-label="Move {tag.name} up"
                      disabled={index === 0}
                      onclick={() => moveTag(index, -1)}
                    >
                      <ChevronIcon direction="up" width={11} height={11} strokeWidth={2.2} />
                    </button>
                    <button
                      class="tag-reorder-btn"
                      aria-label="Move {tag.name} down"
                      disabled={index === tagsStore.tags.length - 1}
                      onclick={() => moveTag(index, 1)}
                    >
                      <ChevronIcon direction="down" width={11} height={11} strokeWidth={2.2} />
                    </button>
                  </div>
                  <input
                    class="tag-color-input"
                    type="color"
                    value={tag.color ?? '#888888'}
                    aria-label="Colour for {tag.name}"
                    onchange={(e) =>
                      tagsStore.update(tag.id, {
                        name: tag.name,
                        color: (e.currentTarget as HTMLInputElement).value,
                      })}
                  />
                  <input
                    class="tag-name-input"
                    type="text"
                    value={tag.name}
                    aria-label="Name for tag"
                    onchange={(e) =>
                      tagsStore.update(tag.id, {
                        name: (e.currentTarget as HTMLInputElement).value.trim() || tag.name,
                        color: tag.color,
                      })}
                  />
                  <button
                    class="tag-remove"
                    aria-label="Delete {tag.name}"
                    onclick={() => tagsStore.remove(tag.id)}>×</button
                  >
                </div>
              {/each}
            </div>
          {/if}

          <div class="tag-create-row">
            <input
              class="tag-color-input"
              type="color"
              bind:value={newTagColor}
              aria-label="Colour for new tag"
            />
            <input
              class="tag-input"
              type="text"
              placeholder="New tag name…"
              bind:value={newTagName}
              onkeydown={(e) => {
                if (e.key === 'Enter' && newTagName.trim()) {
                  tagsStore.create({ name: newTagName.trim(), color: newTagColor });
                  newTagName = '';
                }
              }}
            />
          </div>
        </div>
      </div>
    {:else if activeSection === 'appearance'}
      <div class="section-header">
        <h2 class="section-title">Appearance</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Theme</span>
            <span class="label-hint">Colour scheme</span>
          </div>
          <div class="theme-selector-row">
            <Select
              value={settings.theme}
              options={themeOptions}
              aria-label="Select theme"
              onchange={(v) => {
                confirmingDelete = false;
                update('theme', v);
              }}
              searchable
            />
            <button class="action-btn" onclick={startCreatingTheme}>+ New</button>
            <button class="action-btn" onclick={importTheme}>Import</button>
          </div>
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Floating Sidebars</span>
            <span class="label-hint">Sidebars overlay the main content instead of pushing it</span>
          </div>
          <Checkbox
            checked={settings.sidebarFloating}
            onchange={(c) => update('sidebarFloating', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Show Status Bar</span>
            <span class="label-hint"
              >Show the bottom status bar. Hiding it also hides the sidebar toggle buttons</span
            >
          </div>
          <Checkbox
            checked={settings.statusBarVisible}
            onchange={(c) => update('statusBarVisible', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Show Sidebar Toggle Buttons</span>
            <span class="label-hint">Show the show/hide buttons next to the status bar</span>
          </div>
          <Checkbox
            checked={settings.statusBarVisible && settings.sidebarToggleButtonsVisible}
            disabled={!settings.statusBarVisible}
            onchange={(c) => update('sidebarToggleButtonsVisible', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Maximum Horizontal Splits</span>
            <span class="label-hint">Maximum number of side-by-side splits</span>
          </div>
          <input
            type="number"
            class="setting-input setting-input--sm"
            min="1"
            value={settings.maxHorizontalSplits}
            onchange={(e) =>
              update(
                'maxHorizontalSplits',
                Math.max(1, parseInt((e.currentTarget as HTMLInputElement).value, 10)),
              )}
          />
        </div>
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Maximum Vertical Splits</span>
            <span class="label-hint">Maximum number of stacked splits</span>
          </div>
          <input
            type="number"
            class="setting-input setting-input--sm"
            min="1"
            value={settings.maxVerticalSplits}
            onchange={(e) =>
              update(
                'maxVerticalSplits',
                Math.max(1, parseInt((e.currentTarget as HTMLInputElement).value, 10)),
              )}
          />
        </div>
      </div>

      <h3 class="subsection-title">Chart Colours</h3>
      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Series Colours</span>
            <span class="label-hint"
              >Colours charts use, in order. A chart can still pick its own.</span
            >
          </div>
          <div class="chart-swatches">
            {#each chartPalette as color, i (i)}
              <label class="chart-swatch" style:background={color} title="Colour {i + 1}">
                <input
                  type="color"
                  aria-label="Chart colour {i + 1}"
                  value={color}
                  onchange={(e) => setChartColor(i, (e.currentTarget as HTMLInputElement).value)}
                />
              </label>
            {/each}
            {#if (settings.chartPalette ?? []).length > 0}
              <button class="action-btn" onclick={() => update('chartPalette', [])}>Reset</button>
            {/if}
          </div>
        </div>
      </div>

      {#if isCustomTheme}
        {#key settings.theme}
          <div
            class="theme-editor-wrap"
            style="margin-top: var(--spacing-3);"
            bind:this={themeEditorWrapEl}
            onscroll={(e) => {
              lastThemeEditorScrollTop = (e.currentTarget as HTMLElement).scrollTop;
            }}
          >
            <ThemeEditor
              themeName={settings.theme}
              onrename={renameTheme}
              ondelete={() => {
                confirmingDelete = true;
              }}
              onexport={exportTheme}
              onloaded={() => {
                if (themeEditorWrapEl) themeEditorWrapEl.scrollTop = lastThemeEditorScrollTop;
              }}
            />
          </div>
        {/key}
      {/if}
    {:else if activeSection === 'tabs'}
      <div class="section-header">
        <h2 class="section-title">Tabs</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Open Tabs Location</span>
            <span class="label-hint">Where open tabs are displayed</span>
          </div>
          <Select
            value={settings.openItemsLocation}
            options={[
              { value: 'sidebar', label: 'Open panel (sidebar)' },
              { value: 'top', label: 'Tab bar (top of main area)' },
            ]}
            onchange={(v) => update('openItemsLocation', v as 'sidebar' | 'top')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">On Tab Close, Focus</span>
            <span class="label-hint">Which tab becomes active after closing the current one</span>
          </div>
          <Select
            value={settings.tabCloseFocusBehavior}
            options={[
              { value: 'next', label: 'Next tab' },
              { value: 'previous', label: 'Previous tab' },
              { value: 'lastViewed', label: 'Last viewed tab' },
              { value: 'none', label: 'Nothing' },
            ]}
            onchange={(v) =>
              update('tabCloseFocusBehavior', v as 'none' | 'previous' | 'next' | 'lastViewed')}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">New Tab Position</span>
            <span class="label-hint">Where a newly opened tab is inserted</span>
          </div>
          <Select
            value={settings.newTabPosition}
            options={[
              { value: 'end', label: 'At the end' },
              { value: 'start', label: 'At the start' },
              { value: 'after-current', label: 'After current tab' },
              { value: 'before-current', label: 'Before current tab' },
            ]}
            onchange={(v) =>
              update(
                'newTabPosition',
                v as 'start' | 'end' | 'before-current' | 'after-current',
              )}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Reopen Tabs From Last Session</span>
            <span class="label-hint"
              >Restore open tabs, unsaved query text and splits when Rowmance starts. Restored tabs
              connect only when you choose to.</span
            >
          </div>
          <Checkbox
            checked={settings.reopenTabsOnStartup}
            onchange={(c) => update('reopenTabsOnStartup', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Empty Tab Behaviour</span>
            <span class="label-hint">What to show in a panel when there are no open tabs</span>
          </div>
          <Select
            value={settings.emptyPanelMode}
            options={[
              { value: 'full', label: 'Launch screen' },
              { value: 'minimal', label: 'No open tabs message' },
              { value: 'dashboard', label: 'Open a dashboard' },
            ]}
            onchange={(v) => update('emptyPanelMode', v as 'full' | 'minimal' | 'dashboard')}
          />
        </div>

        {#if settings.emptyPanelMode === 'dashboard'}
          <div class="setting-row">
            <div class="setting-label">
              <span class="label-text">Empty Tab Dashboard</span>
              <span class="label-hint">Dashboard to open automatically when there are no tabs</span>
            </div>
            <Select
              value={settings.emptyPanelDashboardId}
              options={dashboardsStore.dashboards.map((d) => ({ value: d.id, label: d.name }))}
              placeholder="Select a dashboard…"
              onchange={(v) => update('emptyPanelDashboardId', v as string)}
            />
          </div>
        {/if}

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Confirm Closing Unsaved Queries</span>
            <span class="label-hint"
              >Ask before closing a query tab with unsaved changes. Turned off by "Don't ask
              again".</span
            >
          </div>
          <Checkbox
            checked={settings.confirmCloseUnsavedQuery}
            onchange={(c) => update('confirmCloseUnsavedQuery', c)}
          />
        </div>

        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Confirm Closing Unsaved Tables</span>
            <span class="label-hint"
              >Ask before closing a table tab with unsaved edits. Turned off by "Don't ask
              again".</span
            >
          </div>
          <Checkbox
            checked={settings.confirmCloseUnsavedTable}
            onchange={(c) => update('confirmCloseUnsavedTable', c)}
          />
        </div>
      </div>
    {:else if activeSection === 'ai'}
      <div class="section-header">
        <h2 class="section-title">AI</h2>
        {#if !sectionIsDefault}
          <button class="reset-link" onclick={() => (confirmingResetPage = true)}
            >Reset page to defaults</button
          >
        {/if}
      </div>
      <p class="section-description">
        Connect to an AI provider to generate queries from natural language, explain queries, and
        describe tables.
      </p>

      <div class="setting-group">
        <div class="setting-row">
          <div class="setting-label">
            <span class="label-text">Provider</span>
            <span class="label-hint">Choose your AI provider</span>
          </div>
          <Select
            value={settings.aiProvider}
            options={[
              { value: 'none', label: 'None (disabled)' },
              { value: 'claude', label: 'Claude (Anthropic)' },
              { value: 'openai', label: 'OpenAI' },
              { value: 'gemini', label: 'Google Gemini' },
              { value: 'ollama', label: 'Ollama (local)' },
              { value: 'custom', label: 'Custom (OpenAI-compatible)' },
            ]}
            onchange={(v) => update('aiProvider', v as AppSettings['aiProvider'])}
          />
        </div>

        {#if settings.aiProvider !== 'none'}
          {#if settings.aiProvider !== 'ollama'}
            <div class="setting-row">
              <div class="setting-label">
                <span class="label-text">API Key</span>
                <span class="label-hint">Your API key for the selected provider</span>
              </div>
              <input
                class="setting-input"
                type="password"
                value={settings.aiApiKey}
                placeholder="sk-…"
                onchange={(e) => update('aiApiKey', (e.currentTarget as HTMLInputElement).value)}
                spellcheck={false}
              />
            </div>
          {/if}

          {#if settings.aiProvider === 'ollama' || settings.aiProvider === 'custom'}
            <div class="setting-row">
              <div class="setting-label">
                <span class="label-text">Base URL</span>
                <span class="label-hint"
                  >{settings.aiProvider === 'ollama'
                    ? 'Ollama server URL (default: http://localhost:11434)'
                    : 'Base URL for the OpenAI-compatible API'}</span
                >
              </div>
              <input
                class="setting-input"
                type="text"
                value={settings.aiBaseUrl}
                placeholder={settings.aiProvider === 'ollama'
                  ? 'http://localhost:11434'
                  : 'https://…'}
                onchange={(e) =>
                  update('aiBaseUrl', (e.currentTarget as HTMLInputElement).value.trim())}
                spellcheck={false}
              />
            </div>
          {/if}

          <div class="setting-row">
            <div class="setting-label">
              <span class="label-text">Model</span>
              <span class="label-hint">
                {#if settings.aiProvider === 'claude'}claude-opus-4-5, claude-sonnet-4-5, etc.{:else if settings.aiProvider === 'openai'}gpt-4o,
                  gpt-4o-mini, etc.{:else if settings.aiProvider === 'gemini'}gemini-1.5-pro,
                  gemini-1.5-flash, etc.{:else if settings.aiProvider === 'ollama'}llama3.2,
                  mistral, codellama, etc.{:else}Model name for the API{/if}
              </span>
            </div>
            <input
              class="setting-input"
              type="text"
              value={settings.aiModel}
              placeholder={settings.aiProvider === 'claude'
                ? 'claude-opus-4-5'
                : settings.aiProvider === 'openai'
                  ? 'gpt-4o'
                  : settings.aiProvider === 'gemini'
                    ? 'gemini-1.5-pro'
                    : 'llama3.2'}
              onchange={(e) =>
                update('aiModel', (e.currentTarget as HTMLInputElement).value.trim())}
              spellcheck={false}
            />
          </div>
        {/if}
      </div>

      {#if settings.aiProvider !== 'none'}
        <h3 class="subsection-title">Data Access</h3>
        <p class="section-description">
          Control what information the AI can see. This setting is strictly enforced — the AI will
          never receive database structure or data beyond what you allow here.
        </p>

        <div class="setting-group">
          <div class="setting-row">
            <div class="setting-label">
              <span class="label-text">Context Level</span>
              <span class="label-hint">What the AI is allowed to see about your database</span>
            </div>
            <Select
              value={settings.aiContextLevel}
              options={[
                { value: 'none', label: 'None — AI cannot see any schema or data' },
                { value: 'structure', label: 'Structure only — table names, columns, types, keys' },
                { value: 'structure_and_data', label: 'Structure + sample data' },
              ]}
              onchange={(v) => update('aiContextLevel', v as AppSettings['aiContextLevel'])}
            />
          </div>

          {#if settings.aiContextLevel === 'none'}
            <div class="setting-row">
              <div class="setting-label">
                <span class="label-text">Warn When AI Can't See Schema</span>
                <span class="label-hint"
                  >Show a reminder in the AI panel that queries may be inaccurate without schema
                  access</span
                >
              </div>
              <Checkbox
                checked={settings.aiWarnNoContext}
                onchange={(c) => update('aiWarnNoContext', c)}
              />
            </div>
          {/if}

          <div class="setting-row">
            <div class="setting-label">
              <span class="label-text">Warn to Check AI Queries</span>
              <span class="label-hint"
                >Show a reminder to review AI-generated SQL before running it</span
              >
            </div>
            <Checkbox
              checked={settings.aiWarnCheckQueries}
              onchange={(c) => update('aiWarnCheckQueries', c)}
            />
          </div>

          <div class="setting-row setting-row--stacked">
            <div class="setting-label">
              <span class="label-text">Per-connection Context Level</span>
              <span class="label-hint"
                >Use a different context level for specific connections, e.g. "None" for
                production</span
              >
            </div>
            {#each Object.entries(settings.aiContextLevelOverrides ?? {}) as [connId, level] (connId)}
              <div class="override-row">
                <span class="override-name"
                  >{connectionsStore.getById(connId)?.name ?? 'Deleted connection'}</span
                >
                <Select
                  value={level}
                  options={AI_CONTEXT_OPTIONS}
                  onchange={(v) => setContextOverride(connId, v as AiContextLevel)}
                  size="sm"
                />
                <button
                  class="override-remove"
                  onclick={() => setContextOverride(connId, null)}
                  aria-label="Remove override"
                  title="Remove override">×</button
                >
              </div>
            {/each}
            {#if overrideConnectionOptions.length > 0}
              <div class="override-row">
                <Select
                  value=""
                  options={[
                    { value: '', label: 'Add a connection…' },
                    ...overrideConnectionOptions,
                  ]}
                  onchange={(v) => {
                    if (v) setContextOverride(v as string, settings.aiContextLevel);
                  }}
                  size="sm"
                  searchable
                />
              </div>
            {/if}
          </div>

          <div class="setting-row setting-row--stacked">
            <div class="setting-label">
              <span class="label-text">Tables Hidden From AI</span>
              <span class="label-hint"
                >Right-click a table in the sidebar › AI Access to hide it, or just its data, from
                the AI</span
              >
            </div>
            {#each aiLimitedTables as t (t.key)}
              <div class="override-row">
                <span class="override-name"
                  >{connectionsStore.getById(t.ref!.connectionId)?.name ?? 'Deleted connection'} ·
                  {t.ref!.database}.{t.ref!.table}</span
                >
                <span class="override-name"
                  >{t.access === 'hidden' ? 'Hidden' : 'Structure only, no data'}</span
                >
                <button
                  class="override-remove"
                  onclick={() => removeAiTableLimit(t.key)}
                  aria-label="Remove limit"
                  title="Let the AI see this table">×</button
                >
              </div>
            {:else}
              <span class="label-hint">No tables are hidden.</span>
            {/each}
          </div>

          {#if settings.aiContextLevel === 'structure_and_data' || Object.values(settings.aiContextLevelOverrides ?? {}).includes('structure_and_data')}
            <div class="setting-row">
              <div class="setting-label">
                <span class="label-text">Sample Rows</span>
                <span class="label-hint"
                  >Number of rows per table sent to the AI as sample data</span
                >
              </div>
              <input
                class="setting-input setting-input--sm"
                type="number"
                min="1"
                max="20"
                value={settings.aiDataSampleRows}
                onchange={(e) =>
                  update(
                    'aiDataSampleRows',
                    parseInt((e.currentTarget as HTMLInputElement).value, 10) || 3,
                  )}
              />
            </div>
          {/if}
        </div>
      {/if}
    {/if}
  </div>
</div>

{#if creatingTheme}
  <Modal zindex={300} label="New theme" onbackdropclick={cancelCreateTheme}>
    <div class="modal">
      <header class="modal-header">
        <h2 class="modal-title">New Theme</h2>
        <button class="close-btn" onclick={cancelCreateTheme} aria-label="Close"
          ><CloseIcon width={12} height={12} strokeWidth={2.5} /></button
        >
      </header>

      <div class="modal-body">
        <div class="modal-field">
          <label class="modal-label" for="new-theme-base">Base theme</label>
          <span class="modal-hint">Your new theme starts as a copy of this</span>
          <Select
            id="new-theme-base"
            bind:value={newThemeBase}
            options={themeBaseOptions}
            searchable
          />
        </div>

        <div class="modal-field">
          <label class="modal-label" for="new-theme-name">Theme name</label>
          <!-- svelte-ignore a11y_autofocus -->
          <input
            id="new-theme-name"
            class="setting-input modal-input"
            type="text"
            placeholder="My Theme"
            bind:value={newThemeName}
            onkeydown={(e) => {
              if (e.key === 'Enter') confirmCreateTheme();
            }}
            autofocus
          />
        </div>

        {#if themeError}
          <p class="modal-error">{themeError}</p>
        {/if}
      </div>

      <footer class="modal-footer">
        <button class="action-btn" onclick={cancelCreateTheme}>Cancel</button>
        <button
          class="action-btn action-btn--primary"
          onclick={confirmCreateTheme}
          disabled={!newThemeName.trim()}>Create</button
        >
      </footer>
    </div>
  </Modal>
{/if}

{#if confirmingDelete}
  <Modal zindex={300} label="Delete theme" onbackdropclick={() => (confirmingDelete = false)}>
    <div class="modal">
      <header class="modal-header">
        <h2 class="modal-title">Delete Theme</h2>
        <button class="close-btn" onclick={() => (confirmingDelete = false)} aria-label="Close"
          ><CloseIcon width={12} height={12} strokeWidth={2.5} /></button
        >
      </header>
      <div class="modal-body">
        <p class="modal-confirm-text">
          Delete <strong>{settings.theme}</strong>? This cannot be undone.
        </p>
      </div>
      <footer class="modal-footer">
        <button class="action-btn" onclick={() => (confirmingDelete = false)}>Cancel</button>
        <button class="action-btn action-btn--danger" onclick={deleteTheme}>Delete</button>
      </footer>
    </div>
  </Modal>
{/if}

{#if confirmingResetSystemDatabases}
  <ConfirmDialog
    zindex={300}
    title="Reset System Databases"
    message="Reset the system databases list to the default set? Any custom entries you've added or removed will be lost."
    confirmText="Reset"
    danger
    onconfirm={() => {
      update('systemDatabases', [...BUILTIN_DATABASES]);
      confirmingResetSystemDatabases = false;
    }}
    oncancel={() => (confirmingResetSystemDatabases = false)}
  />
{/if}

{#if confirmingResetSystemTablePatterns}
  <ConfirmDialog
    zindex={300}
    title="Reset System Table Patterns"
    message="Reset the system table patterns list to the default set? Any custom entries you've added or removed will be lost."
    confirmText="Reset"
    danger
    onconfirm={() => {
      update('systemTablePatterns', [...BUILTIN_TABLE_PATTERNS]);
      confirmingResetSystemTablePatterns = false;
    }}
    oncancel={() => (confirmingResetSystemTablePatterns = false)}
  />
{/if}

{#if confirmingResetPage}
  <ConfirmDialog
    zindex={300}
    title="Reset Page to Defaults"
    message="Reset all settings on the {activeSectionLabel} page to their defaults? This cannot be undone."
    confirmText="Reset"
    danger
    onconfirm={async () => {
      await resetSection(activeSection);
      confirmingResetPage = false;
    }}
    oncancel={() => (confirmingResetPage = false)}
  />
{/if}

{#if confirmingResetAll}
  <ConfirmDialog
    zindex={300}
    title="Reset All Settings"
    message="Reset every setting to its default value, across all pages? This cannot be undone."
    confirmText="Reset All"
    danger
    onconfirm={async () => {
      await resetAllSettings();
      confirmingResetAll = false;
    }}
    oncancel={() => (confirmingResetAll = false)}
  />
{/if}

<style>
  .chart-swatches {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
    max-width: 260px;
    justify-content: flex-end;
  }

  .chart-swatch {
    position: relative;
    width: 18px;
    height: 18px;
    border-radius: var(--radius-sm);
    border: 1px solid var(--color-border-strong);
    cursor: pointer;
  }

  .chart-swatch:focus-within {
    outline: 2px solid var(--color-accent);
    outline-offset: 1px;
  }

  .chart-swatch input {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    opacity: 0;
    cursor: pointer;
  }

  .settings-page {
    display: flex;
    height: 100%;
    overflow: hidden;
  }

  .settings-nav {
    width: 160px;
    flex-shrink: 0;
    border-right: 1px solid var(--color-border);
    padding: var(--spacing-3) 0;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }

  .nav-item {
    padding: var(--spacing-2) var(--spacing-3);
    text-align: left;
    font-size: var(--font-size-sm);
    color: var(--color-text-secondary);
    border-radius: 0;
    transition:
      background var(--transition-fast),
      color var(--transition-fast);
    font-family: var(--font-family-ui);
  }

  .nav-item:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .nav-item.active {
    background: var(--color-accent-subtle);
    color: var(--color-accent);
    font-weight: var(--font-weight-medium);
  }

  .settings-content {
    flex: 1;
    overflow-y: auto;
    padding: var(--spacing-6);
  }

  .section-title {
    font-size: var(--font-size-lg);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
    margin-bottom: var(--spacing-4);
  }

  .section-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--spacing-3);
  }

  .section-header .section-title {
    margin-bottom: var(--spacing-4);
  }

  .nav-reset-all {
    margin-top: auto;
    padding: var(--spacing-2) var(--spacing-3);
    text-align: left;
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    background: none;
    border: none;
    cursor: pointer;
  }

  .nav-reset-all:hover {
    color: var(--color-danger, #ef4444);
  }

  .subsection-title {
    font-size: var(--font-size-md);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
    margin-top: var(--spacing-6);
    margin-bottom: var(--spacing-4);
  }

  .section-description {
    font-size: var(--font-size-sm);
    color: var(--color-text-muted);
    margin-bottom: var(--spacing-4);
    line-height: 1.5;
  }

  .setting-group {
    display: flex;
    flex-direction: column;
    gap: 1px;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    overflow: hidden;
  }

  .setting-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--spacing-4);
    padding: var(--spacing-3) var(--spacing-4);
    border-bottom: 1px solid var(--color-border);
  }

  .setting-row--stacked {
    flex-direction: column;
    align-items: stretch;
    gap: var(--spacing-2);
  }

  .override-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .override-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
  }

  .override-remove {
    padding: 0 var(--spacing-1);
    border: none;
    background: none;
    color: var(--color-text-muted);
    font-size: var(--font-size-md);
    cursor: pointer;
  }

  .override-remove:hover {
    color: var(--color-danger);
  }

  .setting-row:last-child {
    border-bottom: none;
  }

  .setting-label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    flex: 1;
  }

  .label-text {
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    font-weight: var(--font-weight-medium);
  }

  .label-hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
  }

  .reset-link {
    align-self: flex-start;
    margin-top: var(--spacing-1);
    padding: 0;
    border: none;
    background: none;
    font-size: var(--font-size-xs);
    color: var(--color-accent);
    cursor: pointer;
  }

  .reset-link:hover {
    text-decoration: underline;
  }

  .setting-input {
    height: 28px;
    padding: 0 var(--spacing-2);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-secondary);
    color: var(--color-text-primary);
    font-size: var(--font-size-sm);
    font-family: var(--font-family-ui);
    outline: none;
    transition: border-color var(--transition-fast);
    min-width: 200px;
  }

  .setting-input--sm {
    min-width: 80px;
    width: 80px;
  }

  .setting-input:focus {
    border-color: var(--color-accent);
  }

  .theme-selector-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .action-btn {
    height: 28px;
    padding: 0 var(--spacing-3);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-secondary);
    color: var(--color-text-secondary);
    font-size: var(--font-size-sm);
    font-family: var(--font-family-ui);
    cursor: pointer;
    transition: background var(--transition-fast);
  }

  .action-btn:hover {
    background: var(--color-bg-hover);
    color: var(--color-text-primary);
  }

  .action-btn--danger {
    color: var(--color-danger);
    border-color: var(--color-danger);
  }

  .action-btn--danger:hover {
    background: var(--color-danger-subtle);
  }

  .action-btn--primary {
    background: var(--color-accent);
    color: var(--color-text-on-accent);
    border-color: var(--color-accent);
  }

  .action-btn--primary:hover:not(:disabled) {
    background: var(--color-accent-hover);
    border-color: var(--color-accent-hover);
  }

  .action-btn:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }

  .theme-editor-wrap {
    border: 1px solid var(--color-border);
    border-radius: var(--radius-md);
    overflow: hidden;
    max-height: 500px;
    overflow-y: auto;
  }

  .modal-confirm-text {
    font-size: var(--font-size-sm);
    color: var(--color-text-primary);
    line-height: 1.5;
  }

  /* ── New Theme Modal ─────────────────────────────────────────────────────── */

  .modal {
    background: var(--color-bg-overlay);
    border-radius: var(--radius-lg);
    box-shadow: var(--shadow-overlay);
    width: 400px;
    max-width: calc(100vw - var(--spacing-8));
    display: flex;
    flex-direction: column;
  }

  .modal-header {
    display: flex;
    align-items: center;
    padding: var(--spacing-4) var(--spacing-5);
    border-bottom: 1px solid var(--color-border);
  }

  .modal-title {
    flex: 1;
    font-size: var(--font-size-lg);
    font-weight: var(--font-weight-semibold);
    color: var(--color-text-primary);
  }

  .close-btn {
    color: var(--color-text-muted);
    font-size: var(--font-size-md);
    padding: var(--spacing-1);
    border-radius: var(--radius-sm);
    transition:
      color var(--transition-fast),
      background var(--transition-fast);
  }

  .close-btn:hover {
    color: var(--color-text-primary);
    background: var(--color-bg-hover);
  }

  .modal-body {
    padding: var(--spacing-5);
    display: flex;
    flex-direction: column;
    gap: var(--spacing-4);
  }

  .modal-footer {
    padding: var(--spacing-4) var(--spacing-5);
    border-top: 1px solid var(--color-border);
    display: flex;
    justify-content: flex-end;
    gap: var(--spacing-2);
  }

  .modal-field {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
  }

  .modal-label {
    font-size: var(--font-size-sm);
    font-weight: var(--font-weight-medium);
    color: var(--color-text-primary);
  }

  .modal-hint {
    font-size: var(--font-size-xs);
    color: var(--color-text-muted);
    margin-bottom: var(--spacing-1);
  }

  .modal-input {
    width: 100%;
    box-sizing: border-box;
  }

  .modal-error {
    padding: var(--spacing-2) var(--spacing-3);
    background: var(--color-danger-subtle);
    border: 1px solid rgba(239, 68, 68, 0.3);
    border-radius: var(--radius-md);
    font-size: var(--font-size-sm);
    color: var(--color-danger);
  }

  .setting-row--block {
    flex-direction: column;
    align-items: flex-start;
    gap: var(--spacing-2);
  }

  .dir-setting {
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: var(--spacing-2);
  }

  .dir-input-row {
    display: flex;
    gap: var(--spacing-2);
    align-items: center;
  }

  .dir-input {
    flex: 1;
    min-width: 0;
    font-family: var(--font-family-mono, monospace);
    font-size: var(--font-size-xs);
  }

  .tag-list {
    display: flex;
    flex-wrap: wrap;
    gap: var(--spacing-1);
    align-items: center;
    min-height: 28px;
  }

  .tag {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    padding: 2px var(--spacing-2);
    background: var(--color-accent-subtle);
    color: var(--color-accent);
    border: 1px solid var(--color-accent);
    border-radius: var(--radius-sm);
    font-size: var(--font-size-xs);
    font-family: var(--font-family-mono, monospace);
  }

  .tag-remove {
    color: var(--color-accent);
    font-size: var(--font-size-sm);
    line-height: 1;
    padding: 0 2px;
    border-radius: var(--radius-xs);
    opacity: 0.7;
    transition: opacity var(--transition-fast);
  }

  .tag-remove:hover {
    opacity: 1;
  }

  .tag-input {
    height: 24px;
    padding: 0 var(--spacing-2);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-secondary);
    color: var(--color-text-primary);
    font-size: var(--font-size-sm);
    font-family: var(--font-family-mono, monospace);
    outline: none;
    min-width: 160px;
    transition: border-color var(--transition-fast);
  }

  .tag-input:focus {
    border-color: var(--color-accent);
  }

  .tag-input::placeholder {
    font-family: var(--font-family-ui);
    color: var(--color-text-muted);
  }

  .tag-manage-list {
    display: flex;
    flex-direction: column;
    gap: var(--spacing-1);
    width: 100%;
  }

  .tag-manage-row,
  .tag-create-row {
    display: flex;
    align-items: center;
    gap: var(--spacing-2);
  }

  .tag-create-row {
    margin-top: var(--spacing-2);
  }

  .tag-reorder-btns {
    display: flex;
    flex-direction: column;
    flex-shrink: 0;
  }

  .tag-reorder-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: 16px;
    height: 12px;
    border: none;
    background: transparent;
    color: var(--color-text-muted);
    cursor: pointer;
    border-radius: var(--radius-xs);
  }

  .tag-reorder-btn:hover:not(:disabled) {
    color: var(--color-text-primary);
    background: var(--color-bg-hover);
  }

  .tag-reorder-btn:disabled {
    opacity: 0.3;
    cursor: default;
  }

  .tag-color-input {
    width: 24px;
    height: 24px;
    padding: 0;
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: none;
    cursor: pointer;
    flex-shrink: 0;
  }

  .tag-name-input {
    flex: 1;
    height: 24px;
    padding: 0 var(--spacing-2);
    border: 1px solid var(--color-border);
    border-radius: var(--radius-sm);
    background: var(--color-bg-secondary);
    color: var(--color-text-primary);
    font-size: var(--font-size-sm);
    outline: none;
    transition: border-color var(--transition-fast);
  }

  .tag-name-input:focus {
    border-color: var(--color-accent);
  }

  .soft-delete-row {
    justify-content: flex-start;
    gap: var(--spacing-2);
  }

  .soft-delete-col {
    width: 180px;
    flex-shrink: 0;
    font-family: var(--font-family-mono, monospace);
    font-size: var(--font-size-xs);
  }

  .soft-delete-val {
    width: 120px;
    flex-shrink: 0;
    font-family: var(--font-family-mono, monospace);
    font-size: var(--font-size-xs);
  }

  .soft-delete-remove {
    margin-left: auto;
    padding: 0 var(--spacing-2);
    font-size: var(--font-size-md);
    line-height: 1;
    flex-shrink: 0;
  }
</style>
