import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PanelKind } from '$lib/types';

vi.mock('$lib/tauri/connections', () => ({
  listConnections: vi.fn(),
}));

type Panels = typeof import('./panels.svelte');
type Session = typeof import('./sessionRestore.svelte');
type Cache = typeof import('./queryEditorState');

let panels: ReturnType<Panels['usePanels']>;
let session: Session;
let cache: Cache['queryEditorCache'];
let listConnections: ReturnType<typeof vi.fn>;

const table = (t: string, connectionId = 'c1'): PanelKind => ({
  kind: 'table_browser',
  connectionId,
  database: 'db',
  table: t,
});

async function setEnabled(on: boolean) {
  const { useSettings } = await import('./settings.svelte');
  await useSettings().set('reopenTabsOnStartup', on);
}

describe('session restore', () => {
  beforeEach(async () => {
    vi.resetModules();
    // Fake timers so a debounced save from one test can't fire during another.
    vi.clearAllTimers();
    vi.useFakeTimers();
    localStorage.clear();
    ({ listConnections } = (await import('$lib/tauri/connections')) as unknown as {
      listConnections: ReturnType<typeof vi.fn>;
    });
    listConnections.mockResolvedValue([{ id: 'c1' }, { id: 'c2' }]);
    panels = (await import('./panels.svelte')).usePanels();
    session = await import('./sessionRestore.svelte');
    cache = (await import('./queryEditorState')).queryEditorCache;
  });

  /** Simulate the previous run: open tabs, then save. */
  async function saveSessionWith(setup: () => void) {
    await setEnabled(true);
    await session.restoreSession();
    setup();
    session.saveSessionNow();
  }

  /** Simulate a fresh launch with the stored snapshot. */
  async function relaunch() {
    vi.resetModules();
    panels = (await import('./panels.svelte')).usePanels();
    session = await import('./sessionRestore.svelte');
    cache = (await import('./queryEditorState')).queryEditorCache;
    await setEnabled(true);
    await session.restoreSession();
  }

  it('saves and restores tabs, query text and the active tab', async () => {
    await saveSessionWith(() => {
      panels.openInFocused({ kind: 'query_editor', connectionId: 'c1', database: 'db' });
      const editorId = (panels.openItems[0].content as { editorId: string }).editorId;
      cache.save(editorId, {
        sql: 'select * from users -- unsaved',
        results: [],
        executedStatements: [],
        selectedDatabase: 'db2',
      });
      panels.openInFocused(table('orders'));
      panels.openInFocused({ kind: 'settings' });
      panels.showItem(panels.openItems[1]);
    });

    await relaunch();

    expect(panels.openItems.map((i) => i.content.kind)).toEqual([
      'query_editor',
      'table_browser',
      'settings',
    ]);
    expect(panels.focusedPanel.content).toEqual(table('orders'));
    const editor = panels.openItems[0].content;
    expect(editor.kind === 'query_editor' && editor.editorId).toBeTruthy();
    const state = cache.get((editor as { editorId: string }).editorId);
    expect(state?.sql).toBe('select * from users -- unsaved');
    expect(state?.selectedDatabase).toBe('db2');
    expect(state?.results).toEqual([]);
    expect(panels.isItemDirty(`query:${(editor as { editorId: string }).editorId}`)).toBe(true);
  });

  it('marks tabs that would load from a connection as dormant', async () => {
    await saveSessionWith(() => {
      panels.openInFocused({ kind: 'query_editor', connectionId: 'c1' });
      panels.openInFocused(table('orders'));
      panels.openInFocused({ kind: 'dashboard', dashboardId: 'd1' });
    });

    await relaunch();

    const restore = session.useSessionRestore();
    const [editor, tableTab, dashboard] = panels.openItems;
    expect(restore.isDormant(editor.id)).toBe(false);
    expect(restore.isDormant(tableTab.id)).toBe(true);
    expect(restore.isDormant(dashboard.id)).toBe(true);
    restore.wake(tableTab.id);
    expect(restore.isDormant(tableTab.id)).toBe(false);
  });

  it('skips tabs whose connection was deleted', async () => {
    await saveSessionWith(() => {
      panels.openInFocused(table('a', 'c1'));
      panels.openInFocused(table('b', 'c2'));
    });
    listConnections.mockResolvedValue([{ id: 'c1' }]);

    await relaunch();

    expect(panels.openItems.map((i) => i.content)).toEqual([table('a', 'c1')]);
  });

  it('restores the split layout', async () => {
    await saveSessionWith(() => {
      panels.openInFocused(table('left'));
      panels.splitFocused('right', 2, 2);
      panels.openInFocused(table('right'));
    });

    await relaunch();

    expect(panels.splitCount).toBe(2);
    const [left, right] = panels.getAllLeafIds();
    expect(panels.getSplitItems(left).map((i) => i.content)).toEqual([table('left')]);
    expect(panels.getSplitItems(right).map((i) => i.content)).toEqual([table('right')]);
    expect(panels.focusedSplitId).toBe(right);
  });

  it('keeps tabs opened before the restore finished', async () => {
    await saveSessionWith(() => panels.openInFocused(table('a')));

    vi.resetModules();
    panels = (await import('./panels.svelte')).usePanels();
    session = await import('./sessionRestore.svelte');
    await setEnabled(true);
    panels.openInFocused({ kind: 'releases' });
    await session.restoreSession();

    expect(panels.openItems.map((i) => i.content.kind)).toEqual(['table_browser', 'releases']);
    expect(panels.focusedPanel.content.kind).toBe('releases');
  });

  it('does nothing when the setting is off', async () => {
    await saveSessionWith(() => panels.openInFocused(table('a')));
    listConnections.mockClear();

    vi.resetModules();
    panels = (await import('./panels.svelte')).usePanels();
    session = await import('./sessionRestore.svelte');
    await setEnabled(false);
    await session.restoreSession();
    session.saveSessionNow();

    expect(panels.openItems).toEqual([]);
    expect(listConnections).not.toHaveBeenCalled();
  });

  it('ignores a corrupt snapshot and overwrites it on the next save', async () => {
    localStorage.setItem(session.SESSION_STORAGE_KEY, '{"version":1,"splits":');
    await setEnabled(true);
    await session.restoreSession();
    expect(panels.openItems).toEqual([]);

    panels.openInFocused(table('a'));
    session.saveSessionNow();
    const stored = JSON.parse(localStorage.getItem(session.SESSION_STORAGE_KEY) ?? 'null');
    expect(stored.version).toBe(1);
  });

  it('does not save before the restore has run', async () => {
    localStorage.setItem(session.SESSION_STORAGE_KEY, 'keep me');
    await setEnabled(true);
    session.saveSessionNow();
    expect(localStorage.getItem(session.SESSION_STORAGE_KEY)).toBe('keep me');
  });

  it('keeps the snapshot when the restore fails, until the user opens a tab', async () => {
    await saveSessionWith(() => panels.openInFocused(table('a')));
    const saved = localStorage.getItem(session.SESSION_STORAGE_KEY);
    expect(saved).not.toBeNull();

    vi.resetModules();
    listConnections.mockRejectedValueOnce(new Error('db locked'));
    panels = (await import('./panels.svelte')).usePanels();
    session = await import('./sessionRestore.svelte');
    await setEnabled(true);
    await session.restoreSession();
    expect(panels.openItems).toEqual([]);
    session.saveSessionNow();
    expect(localStorage.getItem(session.SESSION_STORAGE_KEY)).toBe(saved);

    panels.openInFocused(table('b'));
    session.saveSessionNow();
    const stored = JSON.parse(localStorage.getItem(session.SESSION_STORAGE_KEY) ?? 'null');
    expect(JSON.stringify(stored)).toContain('"b"');
  });

  it('removes the snapshot when no tabs are open', async () => {
    await saveSessionWith(() => panels.openInFocused(table('a')));
    expect(localStorage.getItem(session.SESSION_STORAGE_KEY)).not.toBeNull();
    panels.closeOpenItem(panels.openItems[0].id);
    session.saveSessionNow();
    expect(localStorage.getItem(session.SESSION_STORAGE_KEY)).toBeNull();
  });

  it('debounces saves triggered by query editor edits', async () => {
    await setEnabled(true);
    await session.restoreSession();
    const stop = session.startSessionPersistence();
    panels.openInFocused({ kind: 'query_editor', connectionId: 'c1' });
    const editorId = (panels.openItems[0].content as { editorId: string }).editorId;
    cache.save(editorId, { sql: 'sel', results: [], executedStatements: [], selectedDatabase: '' });
    cache.save(editorId, {
      sql: 'select 1',
      results: [],
      executedStatements: [],
      selectedDatabase: '',
    });
    expect(localStorage.getItem(session.SESSION_STORAGE_KEY)).toBeNull();
    vi.advanceTimersByTime(1000);
    const stored = JSON.parse(localStorage.getItem(session.SESSION_STORAGE_KEY) ?? 'null');
    expect(stored.splits[0].tabs[0].query.sql).toBe('select 1');
    stop();
  });
});
