import { describe, it, expect, vi } from 'vitest';
import type { PanelKind } from '$lib/types';
import {
  dispatchAppCommand,
  erdContent,
  formatShortcut,
  getPaletteCommands,
  isShortcutActionAvailable,
  tableViewContent,
  type PaletteConnection,
  type PaletteContext,
} from './palette-commands';

const CONN: PaletteConnection = {
  id: 'c1',
  name: 'Prod',
  connected: true,
  safeMode: false,
  supportsUserManagement: true,
  transactionActive: false,
};

function ctx(overrides: Partial<PaletteContext> = {}): PaletteContext {
  return {
    focused: { kind: 'empty' },
    connection: null,
    theme: 'system',
    aiEnabled: false,
    isDev: false,
    ...overrides,
  };
}

function labels(c: PaletteContext): string[] {
  return getPaletteCommands(c).map((cmd) => cmd.label);
}

const tableBrowser: PanelKind = {
  kind: 'table_browser',
  connectionId: 'c1',
  database: 'shop',
  table: 'orders',
};

describe('getPaletteCommands', () => {
  it('always offers the app-wide commands', () => {
    const l = labels(ctx());
    expect(l).toEqual(
      expect.arrayContaining([
        'Open File…',
        'Manage Connections',
        'Show Query History',
        'Show Saved Queries',
        'Show Column Inspector',
        'Show Relations',
        'Show JSON Viewer',
        'Show Dashboards',
        'Toggle Status Bar',
        'Check for Updates…',
        'What’s New…',
        'View Releases',
      ]),
    );
  });

  it('gives Open File… its menu accelerator as the shortcut hint', () => {
    const cmd = getPaletteCommands(ctx()).find((c) => c.label === 'Open File…');
    expect(cmd?.shortcut).toBe('Mod+O');
  });

  it('has no connection, table or AI commands with nothing focused', () => {
    const l = labels(ctx());
    for (const label of [
      'Begin Transaction',
      'Open Server Admin',
      'Manage Users',
      'Toggle Safe Mode',
      'Open ER Diagram',
      'Show Table Structure',
      'Import CSV…',
      'New AI Chat',
      'Show AI Chats',
      'Speed Analysis',
    ]) {
      expect(l).not.toContain(label);
    }
    expect(l.some((x) => x.startsWith('Disconnect') || x.startsWith('Connect to'))).toBe(false);
  });

  it('shows AI commands only when an AI provider is set', () => {
    expect(labels(ctx({ aiEnabled: true }))).toEqual(
      expect.arrayContaining(['New AI Chat', 'Show AI Chats']),
    );
  });

  it('shows Speed Analysis only in dev builds', () => {
    expect(labels(ctx({ isDev: true }))).toContain('Speed Analysis');
  });

  it('lists every built-in theme except the current one', () => {
    const l = labels(ctx({ theme: 'dark' })).filter((x) => x.startsWith('Theme: '));
    expect(l).toContain('Theme: Light');
    expect(l).toContain('Theme: System');
    expect(l).not.toContain('Theme: Dark');
    expect(l).toHaveLength(6);
  });

  it('offers disconnect and begin transaction for a connected connection', () => {
    const l = labels(ctx({ focused: tableBrowser, connection: CONN }));
    expect(l).toContain('Disconnect from Prod');
    expect(l).toContain('Begin Transaction');
    expect(l).not.toContain('Commit Transaction');
    expect(l).toEqual(
      expect.arrayContaining(['Toggle Safe Mode', 'Open Server Admin', 'Manage Users']),
    );
  });

  it('offers commit and rollback while a transaction is active', () => {
    const l = labels(
      ctx({ focused: tableBrowser, connection: { ...CONN, transactionActive: true } }),
    );
    expect(l).toEqual(expect.arrayContaining(['Commit Transaction', 'Rollback Transaction']));
    expect(l).not.toContain('Begin Transaction');
  });

  it('offers connect, not transactions or imports, when disconnected', () => {
    const l = labels(ctx({ focused: tableBrowser, connection: { ...CONN, connected: false } }));
    expect(l).toContain('Connect to Prod');
    expect(l).not.toContain('Disconnect from Prod');
    expect(l).not.toContain('Begin Transaction');
    expect(l).not.toContain('Import CSV…');
  });

  it('hides Manage Users when the engine has no user management', () => {
    const l = labels(
      ctx({ focused: tableBrowser, connection: { ...CONN, supportsUserManagement: false } }),
    );
    expect(l).not.toContain('Manage Users');
  });

  it('offers the other table views, imports and the ERD from a table data tab', () => {
    const l = labels(ctx({ focused: tableBrowser, connection: CONN }));
    expect(l).toEqual(
      expect.arrayContaining([
        'Show Table Structure',
        'Show Table DDL',
        'Import CSV…',
        'Import SQL…',
        'Open ER Diagram',
      ]),
    );
    expect(l).not.toContain('Show Table Data');
  });

  it('offers data and DDL views but no imports from a structure tab', () => {
    const l = labels(
      ctx({
        focused: { kind: 'table_structure', connectionId: 'c1', database: 'shop', table: 'orders' },
        connection: CONN,
      }),
    );
    expect(l).toEqual(expect.arrayContaining(['Show Table Data', 'Show Table DDL']));
    expect(l).not.toContain('Show Table Structure');
    expect(l).not.toContain('Import CSV…');
  });

  it('has no table views for a query editor', () => {
    const l = labels(
      ctx({ focused: { kind: 'query_editor', connectionId: 'c1' }, connection: CONN }),
    );
    expect(l.some((x) => x.startsWith('Show Table'))).toBe(false);
    expect(l).not.toContain('Open ER Diagram');
  });

  it('gives every command at least one search keyword', () => {
    const all = getPaletteCommands(
      ctx({ focused: tableBrowser, connection: CONN, aiEnabled: true, isDev: true }),
    );
    for (const cmd of all) expect(cmd.keywords.length).toBeGreaterThan(0);
  });
});

describe('isShortcutActionAvailable', () => {
  it('hides the palette command itself', () => {
    expect(isShortcutActionAvailable('COMMAND_PALETTE', ctx())).toBe(false);
  });

  it('hides New Query Editor and Toggle Read Only without a connection', () => {
    expect(isShortcutActionAvailable('NEW_QUERY_EDITOR', ctx())).toBe(false);
    expect(isShortcutActionAvailable('TOGGLE_READ_ONLY', ctx())).toBe(false);
  });

  it('shows them when the focused tab has a connection', () => {
    const c = ctx({ focused: tableBrowser, connection: CONN });
    expect(isShortcutActionAvailable('NEW_QUERY_EDITOR', c)).toBe(true);
    expect(isShortcutActionAvailable('TOGGLE_READ_ONLY', c)).toBe(true);
  });

  it('leaves other actions available', () => {
    expect(isShortcutActionAvailable('OPEN_SETTINGS', ctx())).toBe(true);
    expect(isShortcutActionAvailable('SPLIT_RIGHT', ctx())).toBe(true);
  });
});

describe('tableViewContent', () => {
  it('switches a data tab to structure and DDL', () => {
    expect(tableViewContent(tableBrowser, 'structure')).toEqual({
      kind: 'table_structure',
      connectionId: 'c1',
      database: 'shop',
      table: 'orders',
    });
    expect(tableViewContent(tableBrowser, 'sql')).toEqual({
      kind: 'ddl_viewer',
      connectionId: 'c1',
      database: 'shop',
      objectName: 'orders',
      objectType: 'table',
    });
  });

  it('switches a DDL tab back to data, keeping the instance database', () => {
    const ddl: PanelKind = {
      kind: 'ddl_viewer',
      connectionId: 'c1',
      database: 'dbo',
      objectName: 'orders',
      objectType: 'table',
      instanceDb: 'shop',
    };
    expect(tableViewContent(ddl, 'data')).toEqual({
      kind: 'table_browser',
      connectionId: 'c1',
      database: 'dbo',
      table: 'orders',
      instanceDb: 'shop',
    });
  });

  it('returns null for views and non-table tabs', () => {
    const viewDdl: PanelKind = {
      kind: 'ddl_viewer',
      connectionId: 'c1',
      database: 'shop',
      objectName: 'v_orders',
      objectType: 'view',
    };
    expect(tableViewContent(viewDdl, 'data')).toBeNull();
    expect(tableViewContent({ kind: 'settings' }, 'data')).toBeNull();
  });
});

describe('erdContent', () => {
  it('uses the focused tab database', () => {
    expect(erdContent(tableBrowser)).toEqual({
      kind: 'erd',
      connectionId: 'c1',
      database: 'shop',
    });
  });

  it('uses a query editor database when it has one', () => {
    expect(erdContent({ kind: 'query_editor', connectionId: 'c1', database: 'shop' })).toEqual({
      kind: 'erd',
      connectionId: 'c1',
      database: 'shop',
    });
    expect(erdContent({ kind: 'query_editor', connectionId: 'c1' })).toBeNull();
  });

  it('returns null from an ERD or a tab without a database', () => {
    expect(erdContent({ kind: 'erd', connectionId: 'c1', database: 'shop' })).toBeNull();
    expect(erdContent({ kind: 'server_admin', connectionId: 'c1' })).toBeNull();
  });
});

describe('formatShortcut', () => {
  it('uses symbols on macOS', () => {
    expect(formatShortcut('Mod+Shift+F', true)).toBe('⌘⇧F');
    expect(formatShortcut('Alt+Right', true)).toBe('⌥→');
  });

  it('uses Ctrl elsewhere', () => {
    expect(formatShortcut('Mod+Shift+F', false)).toBe('Ctrl+Shift+F');
  });

  it('leaves single keys, sequences and empty bindings alone', () => {
    expect(formatShortcut('', true)).toBe('');
    expect(formatShortcut('g e', true)).toBe('g e');
    expect(formatShortcut(':w', false)).toBe(':w');
  });
});

describe('dispatchAppCommand', () => {
  it('dispatches an app-command event with the detail', () => {
    const handler = vi.fn();
    document.addEventListener('app-command', handler);
    dispatchAppCommand({ command: 'show-right-panel', panel: 'history' });
    document.removeEventListener('app-command', handler);
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls[0][0] as CustomEvent).detail).toEqual({
      command: 'show-right-panel',
      panel: 'history',
    });
  });
});
