/**
 * Command palette entries that are not keyboard shortcut actions: menu items,
 * sidebar panels, themes and commands that act on the focused tab or its
 * connection. Kept free of Svelte state so filtering can be unit-tested; the
 * palette component supplies a `PaletteContext` and runs the chosen command.
 */
import type { PanelKind } from '$lib/types';
import type { ShortcutAction } from '$lib/stores/shortcuts.svelte';

/**
 * Commands AppShell runs for the palette (dispatched as an `app-command` DOM
 * event) because the logic lives there, shared with the native menu or the
 * connection popup.
 */
export type AppCommand =
  | 'open-file'
  | 'check-updates'
  | 'whats-new'
  | 'connect'
  | 'disconnect'
  | 'begin-transaction'
  | 'commit-transaction'
  | 'rollback-transaction'
  | 'show-right-panel';

export type RightSidebarPanel =
  | 'history'
  | 'saved'
  | 'column'
  | 'relations'
  | 'json'
  | 'dashboards'
  | 'ai-chat';

export interface AppCommandDetail {
  command: AppCommand;
  panel?: RightSidebarPanel;
}

export function dispatchAppCommand(detail: AppCommandDetail): void {
  document.dispatchEvent(new CustomEvent<AppCommandDetail>('app-command', { detail }));
}

export type TableViewMode = 'data' | 'structure' | 'sql';

export type PaletteCommandId =
  | { type: 'app'; detail: AppCommandDetail }
  | { type: 'manage-connections' }
  | { type: 'new-ai-chat' }
  | { type: 'toggle-status-bar' }
  | { type: 'set-theme'; theme: string }
  | { type: 'view-releases' }
  | { type: 'speed-analysis' }
  | { type: 'server-admin' }
  | { type: 'manage-users' }
  | { type: 'toggle-safe-mode' }
  | { type: 'open-erd' }
  | { type: 'table-view'; mode: TableViewMode }
  | { type: 'import'; format: 'csv' | 'sql' };

export interface PaletteCommand {
  command: PaletteCommandId;
  label: string;
  /** Extra search terms (synonyms) matched alongside the label. */
  keywords: string[];
  /** Raw binding, e.g. "Mod+O", for commands with a native menu accelerator. */
  shortcut?: string;
}

export interface PaletteConnection {
  id: string;
  name: string;
  connected: boolean;
  safeMode: boolean;
  supportsUserManagement: boolean;
  transactionActive: boolean;
}

export interface PaletteContext {
  focused: PanelKind;
  /** The focused tab's connection, if it has one. */
  connection: PaletteConnection | null;
  theme: string;
  aiEnabled: boolean;
  isDev: boolean;
}

export const BUILTIN_THEME_LABELS: { value: string; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'high-contrast', label: 'High Contrast' },
  { value: 'ssms', label: 'SSMS Retro' },
  { value: 'modern-light', label: 'Modern Light' },
  { value: 'modern-dark', label: 'Modern Dark' },
];

const RIGHT_PANELS: { panel: RightSidebarPanel; label: string; keywords: string[] }[] = [
  { panel: 'history', label: 'Query History', keywords: ['recent', 'past queries', 'log'] },
  { panel: 'saved', label: 'Saved Queries', keywords: ['bookmarks', 'snippets'] },
  { panel: 'column', label: 'Column Inspector', keywords: ['cell', 'value', 'details'] },
  { panel: 'relations', label: 'Relations', keywords: ['foreign keys', 'references', 'fk'] },
  { panel: 'json', label: 'JSON Viewer', keywords: ['json', 'tree', 'cell'] },
  { panel: 'dashboards', label: 'Dashboards', keywords: ['widgets', 'charts'] },
  { panel: 'ai-chat', label: 'AI Chats', keywords: ['assistant', 'conversations', 'llm'] },
];

/** Database/table the focused tab shows, if it is a table data, structure or DDL tab. */
export function focusedTable(
  focused: PanelKind,
): { mode: TableViewMode; database: string; table: string; instanceDb?: string } | null {
  switch (focused.kind) {
    case 'table_browser':
      return { mode: 'data', ...pick(focused.database, focused.table, focused.instanceDb) };
    case 'table_structure':
      return { mode: 'structure', ...pick(focused.database, focused.table, focused.instanceDb) };
    case 'ddl_viewer':
      if (focused.objectType !== 'table') return null;
      return { mode: 'sql', ...pick(focused.database, focused.objectName, focused.instanceDb) };
    default:
      return null;
  }
}

function pick(database: string, table: string, instanceDb: string | undefined) {
  return instanceDb ? { database, table, instanceDb } : { database, table };
}

/** The tab to show the focused table in another view (same as the titlebar toggle). */
export function tableViewContent(focused: PanelKind, mode: TableViewMode): PanelKind | null {
  const t = focusedTable(focused);
  if (!t || !('connectionId' in focused)) return null;
  const { connectionId } = focused;
  const { database, table, instanceDb } = t;
  const extra = instanceDb ? { instanceDb } : {};
  if (mode === 'data') return { kind: 'table_browser', connectionId, database, table, ...extra };
  if (mode === 'structure') {
    return { kind: 'table_structure', connectionId, database, table, ...extra };
  }
  return {
    kind: 'ddl_viewer',
    connectionId,
    database,
    objectName: table,
    objectType: 'table',
    ...extra,
  };
}

/** ER diagram tab for the database the focused tab is in, if it is in one. */
export function erdContent(focused: PanelKind): PanelKind | null {
  if (focused.kind === 'erd' || !('connectionId' in focused)) return null;
  const database = 'database' in focused ? focused.database : undefined;
  if (!database) return null;
  const instanceDb = 'instanceDb' in focused ? focused.instanceDb : undefined;
  return {
    kind: 'erd',
    connectionId: focused.connectionId,
    database,
    ...(instanceDb ? { instanceDb } : {}),
  };
}

/** Whether a keyboard shortcut action can do anything from the palette right now. */
export function isShortcutActionAvailable(action: ShortcutAction, ctx: PaletteContext): boolean {
  switch (action) {
    // Opening the palette from the palette does nothing useful.
    case 'COMMAND_PALETTE':
      return false;
    // AppShell opens the editor on the focused tab's connection.
    case 'NEW_QUERY_EDITOR':
      return 'connectionId' in ctx.focused;
    case 'TOGGLE_READ_ONLY':
      return ctx.connection !== null;
    default:
      return true;
  }
}

export function getPaletteCommands(ctx: PaletteContext): PaletteCommand[] {
  const cmds: PaletteCommand[] = [];
  const add = (command: PaletteCommandId, label: string, keywords: string[], shortcut?: string) =>
    cmds.push(shortcut ? { command, label, keywords, shortcut } : { command, label, keywords });

  // ── Table tab ─────────────────────────────────────────────────────────────
  const table = focusedTable(ctx.focused);
  if (table) {
    if (table.mode !== 'data') {
      add({ type: 'table-view', mode: 'data' }, 'Show Table Data', ['rows', 'browse', 'view']);
    }
    if (table.mode !== 'structure') {
      add({ type: 'table-view', mode: 'structure' }, 'Show Table Structure', [
        'columns',
        'indexes',
        'schema',
      ]);
    }
    if (table.mode !== 'sql') {
      add({ type: 'table-view', mode: 'sql' }, 'Show Table DDL', ['sql', 'create table']);
    }
  }
  if (ctx.focused.kind === 'table_browser' && ctx.connection?.connected) {
    add({ type: 'import', format: 'csv' }, 'Import CSV…', ['load', 'upload', 'file']);
    add({ type: 'import', format: 'sql' }, 'Import SQL…', ['load', 'insert', 'file', 'script']);
  }
  if (erdContent(ctx.focused)) {
    add({ type: 'open-erd' }, 'Open ER Diagram', ['erd', 'entity relationship', 'schema diagram']);
  }

  // ── Focused tab's connection ──────────────────────────────────────────────
  const conn = ctx.connection;
  if (conn) {
    if (conn.connected) {
      add({ type: 'app', detail: { command: 'disconnect' } }, `Disconnect from ${conn.name}`, [
        'close connection',
      ]);
      if (conn.transactionActive) {
        add({ type: 'app', detail: { command: 'commit-transaction' } }, 'Commit Transaction', [
          'tx',
        ]);
        add({ type: 'app', detail: { command: 'rollback-transaction' } }, 'Rollback Transaction', [
          'tx',
          'abort',
          'undo',
        ]);
      } else {
        add({ type: 'app', detail: { command: 'begin-transaction' } }, 'Begin Transaction', [
          'tx',
          'start',
        ]);
      }
    } else {
      add({ type: 'app', detail: { command: 'connect' } }, `Connect to ${conn.name}`, [
        'reconnect',
        'open connection',
      ]);
    }
    add({ type: 'toggle-safe-mode' }, 'Toggle Safe Mode', ['confirm', 'mutating', 'protect']);
    add({ type: 'server-admin' }, 'Open Server Admin', ['processes', 'sessions', 'variables']);
    if (conn.supportsUserManagement) {
      add({ type: 'manage-users' }, 'Manage Users', ['roles', 'permissions', 'grants']);
    }
  }

  // ── App ───────────────────────────────────────────────────────────────────
  add(
    { type: 'app', detail: { command: 'open-file' } },
    'Open File…',
    ['sqlite', 'sql file'],
    'Mod+O',
  );
  add({ type: 'manage-connections' }, 'Manage Connections', ['connections page', 'edit']);
  if (ctx.aiEnabled) {
    add({ type: 'new-ai-chat' }, 'New AI Chat', ['assistant', 'ask', 'llm']);
  }
  for (const p of RIGHT_PANELS) {
    if (p.panel === 'ai-chat' && !ctx.aiEnabled) continue;
    add(
      { type: 'app', detail: { command: 'show-right-panel', panel: p.panel } },
      `Show ${p.label}`,
      ['right sidebar', ...p.keywords],
    );
  }
  add({ type: 'toggle-status-bar' }, 'Toggle Status Bar', ['hide', 'show', 'footer']);
  for (const t of BUILTIN_THEME_LABELS) {
    if (t.value === ctx.theme) continue;
    add({ type: 'set-theme', theme: t.value }, `Theme: ${t.label}`, [
      'appearance',
      'colour scheme',
      'color scheme',
    ]);
  }
  add({ type: 'app', detail: { command: 'check-updates' } }, 'Check for Updates…', ['upgrade']);
  add({ type: 'app', detail: { command: 'whats-new' } }, 'What’s New…', [
    'release notes',
    'changelog',
  ]);
  add({ type: 'view-releases' }, 'View Releases', ['release notes', 'changelog', 'versions']);
  if (ctx.isDev) add({ type: 'speed-analysis' }, 'Speed Analysis', ['developer', 'performance']);

  return cmds;
}

const KEY_SYMBOLS: Record<string, string> = {
  Shift: '⇧',
  Alt: '⌥',
  Ctrl: '⌃',
  Enter: '↵',
  Backspace: '⌫',
  Delete: '⌦',
  Tab: '⇥',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Right: '→',
  Left: '←',
  Up: '↑',
  Down: '↓',
};

/** Display form of a binding: "⌘⇧F" on macOS, "Ctrl+Shift+F" elsewhere. */
export function formatShortcut(binding: string, mac: boolean): string {
  if (!binding || !binding.includes('+') || binding.endsWith('++')) return binding;
  const parts = binding.split('+');
  if (mac) return parts.map((p) => (p === 'Mod' ? '⌘' : (KEY_SYMBOLS[p] ?? p))).join('');
  return parts.map((p) => (p === 'Mod' ? 'Ctrl' : p)).join('+');
}
