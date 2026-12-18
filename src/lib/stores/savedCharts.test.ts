import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  listSavedCharts: vi.fn(),
  createSavedChart: vi.fn(),
  updateSavedChart: vi.fn(),
  deleteSavedChart: vi.fn(),
}));
vi.mock('$lib/tauri/savedCharts', () => api);

const config = {
  title: 'Sales',
  chartType: 'line',
  xColumn: 'month',
  yColumn: 'total',
  y2Column: '',
  colorColumn: '',
  sizeColumn: '',
  useSelectedOnly: false,
  bins: 20,
};

function chart(id: string, name: string) {
  return {
    id,
    name,
    connectionId: 'conn',
    query: { connectionId: 'conn', sql: 'SELECT 1' },
    config,
    createdAt: '',
    updatedAt: '',
  };
}

describe('useSavedCharts', () => {
  beforeEach(() => {
    vi.resetModules();
    for (const fn of Object.values(api)) fn.mockReset();
  });

  it('loads once and keeps charts sorted by name', async () => {
    api.listSavedCharts.mockResolvedValue([chart('2', 'b'), chart('1', 'A')]);
    const { useSavedCharts } = await import('./savedCharts.svelte');
    const store = useSavedCharts();
    await Promise.all([store.load(), store.load()]);
    expect(api.listSavedCharts).toHaveBeenCalledTimes(1);
    expect(store.charts.map((c) => c.name)).toEqual(['A', 'b']);
    expect(store.getById('2')?.name).toBe('b');
  });

  it("doesn't save the editor session with the query", async () => {
    api.createSavedChart.mockImplementation(async (input) => ({
      ...chart('9', input.name),
      ...input,
    }));
    const { useSavedCharts } = await import('./savedCharts.svelte');
    const store = useSavedCharts();
    await store.create({
      name: 'Sales',
      connectionId: 'conn',
      query: { connectionId: 'conn', sql: 'SELECT 1', sessionId: 'editor-1' },
      config,
    });
    expect(api.createSavedChart.mock.calls[0][0].query).toEqual({
      connectionId: 'conn',
      sql: 'SELECT 1',
    });
    expect(store.charts).toHaveLength(1);
  });

  it('updates and removes charts in the list', async () => {
    api.listSavedCharts.mockResolvedValue([chart('1', 'A')]);
    api.updateSavedChart.mockResolvedValue(chart('1', 'Z'));
    api.deleteSavedChart.mockResolvedValue(undefined);
    const { useSavedCharts } = await import('./savedCharts.svelte');
    const store = useSavedCharts();
    await store.load();
    await store.update('1', {
      name: 'Z',
      connectionId: 'conn',
      query: chart('1', 'Z').query,
      config,
    });
    expect(store.getById('1')?.name).toBe('Z');
    await store.remove('1');
    expect(store.charts).toEqual([]);
  });
});
