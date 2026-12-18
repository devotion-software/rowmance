import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { PanelKind } from '$lib/types';

vi.mock('$lib/tauri/connections', () => ({
  listConnections: vi.fn(),
}));

type Panels = typeof import('./panels.svelte');
type Groups = typeof import('./tabGroups.svelte');

let panels: ReturnType<Panels['usePanels']>;
let groups: ReturnType<Groups['useTabGroups']>;
let isDormant: (id: string) => boolean;

const table = (t: string, connectionId = 'c1'): PanelKind => ({
  kind: 'table_browser',
  connectionId,
  database: 'db',
  table: t,
});

describe('tab groups', () => {
  beforeEach(async () => {
    vi.resetModules();
    vi.useFakeTimers();
    localStorage.clear();
    const { listConnections } = (await import('$lib/tauri/connections')) as unknown as {
      listConnections: ReturnType<typeof vi.fn>;
    };
    listConnections.mockResolvedValue([{ id: 'c1' }]);
    panels = (await import('./panels.svelte')).usePanels();
    groups = (await import('./tabGroups.svelte')).useTabGroups();
    const session = (await import('./sessionRestore.svelte')).useSessionRestore();
    isDormant = (id) => session.isDormant(id);
  });

  it('saves the open tabs and opens them again', async () => {
    panels.openInFocused(table('orders'));
    panels.openInFocused(table('users'));
    expect(groups.save('Orders work')).toBe(2);
    expect(groups.groups).toHaveLength(1);
    expect(groups.groups[0]).toMatchObject({ name: 'Orders work', tabCount: 2 });

    for (const item of [...panels.openItems]) panels.closeOpenItem(item.id);
    expect(panels.openItems).toHaveLength(0);

    expect(await groups.open(groups.groups[0].id)).toBe(2);
    expect(panels.openItems.map((i) => (i.content as { table: string }).table)).toEqual([
      'orders',
      'users',
    ]);
    // Opening never connects: table tabs wait for their connection.
    expect(panels.openItems.every((i) => isDormant(i.id))).toBe(true);
  });

  it('replaces a group with the same name and persists across reloads', async () => {
    panels.openInFocused(table('orders'));
    groups.save('Work');
    panels.openInFocused(table('users'));
    groups.save('work');
    expect(groups.groups).toHaveLength(1);
    expect(groups.groups[0].tabCount).toBe(2);

    vi.resetModules();
    groups = (await import('./tabGroups.svelte')).useTabGroups();
    expect(groups.groups.map((g) => g.name)).toEqual(['work']);
  });

  it('skips tabs whose connection no longer exists', async () => {
    panels.openInFocused(table('orders'));
    panels.openInFocused(table('gone', 'deleted'));
    groups.save('Mixed');
    for (const item of [...panels.openItems]) panels.closeOpenItem(item.id);
    expect(await groups.open(groups.groups[0].id)).toBe(1);
  });

  it('saves nothing without tabs or a name, and removes groups', () => {
    expect(groups.save('Empty')).toBe(0);
    panels.openInFocused(table('orders'));
    expect(groups.save('   ')).toBe(0);
    groups.save('One');
    groups.remove(groups.groups[0].id);
    expect(groups.groups).toHaveLength(0);
  });
});
