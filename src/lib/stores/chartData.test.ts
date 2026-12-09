import { describe, expect, it, vi, beforeEach } from 'vitest';

const executeQuery = vi.fn();
const executeMultiQuery = vi.fn();
vi.mock('$lib/tauri/query', () => ({
  executeQuery: (...args: unknown[]) => executeQuery(...args),
  executeMultiQuery: (...args: unknown[]) => executeMultiQuery(...args),
}));

import { useChartData, type ChartSourceData } from './chartData.svelte';

const cols = [{ name: 'n', dataType: 'int' }] as unknown as ChartSourceData['columns'];

function source(id: string, query?: ChartSourceData['query']): ChartSourceData {
  return { columns: cols, allRows: [[1]], selectedRows: [[1]], source: id, sourceId: id, query };
}

describe('chart store', () => {
  beforeEach(() => {
    executeQuery.mockReset();
    executeMultiQuery.mockReset();
  });

  it('keeps sources separately and follows the latest as current', () => {
    const store = useChartData();
    store.update(source('a'));
    store.update(source('b'));
    expect(store.current?.sourceId).toBe('b');
    expect(store.get('a')?.sourceId).toBe('a');
  });

  it('remembers settings per key', () => {
    const store = useChartData();
    const cfg = {
      title: 't',
      chartType: 'line',
      xColumn: 'x',
      yColumn: 'y',
      y2Column: '',
      colorColumn: '',
      sizeColumn: '',
      useSelectedOnly: false,
      bins: 20,
    };
    store.setConfig('source:a', cfg);
    expect(store.getConfig('source:a')).toEqual(cfg);
    expect(store.getConfig('source:b')).toBeNull();
  });

  it('refreshes a table page with the same page and size', async () => {
    const store = useChartData();
    store.update(
      source('t1', {
        connectionId: 'c',
        sql: 'SELECT n FROM t',
        database: 'db',
        page: 2,
        pageSize: 50,
      }),
    );
    executeQuery.mockResolvedValue({ columns: cols, rows: [[5], [6]], error: null });
    await store.refresh('t1');
    expect(executeQuery).toHaveBeenCalledWith('c', 'SELECT n FROM t', 2, 50, 'db', undefined);
    expect(store.get('t1')?.allRows).toEqual([[5], [6]]);
    expect(store.get('t1')?.selectedRows).toEqual([]);
  });

  it('refreshes a query result through the multi-query runner', async () => {
    const store = useChartData();
    store.update(source('q1', { connectionId: 'c', sql: 'SELECT 1', sessionId: 's' }));
    executeMultiQuery.mockResolvedValue([{ columns: cols, rows: [[9]], error: null }]);
    await store.refresh('q1');
    expect(executeMultiQuery).toHaveBeenCalledWith('c', 'SELECT 1', undefined, undefined, 's');
    expect(store.get('q1')?.allRows).toEqual([[9]]);
  });

  it('records an error and keeps the old rows when the query fails', async () => {
    const store = useChartData();
    store.update(source('q2', { connectionId: 'c', sql: 'SELECT nope' }));
    executeMultiQuery.mockResolvedValue([{ columns: [], rows: [], error: 'bad column' }]);
    await store.refresh('q2');
    expect(store.refreshError('q2')).toBe('bad column');
    expect(store.get('q2')?.allRows).toEqual([[1]]);
  });

  it('never re-runs a statement that changes data', async () => {
    const store = useChartData();
    store.update(source('q3', { connectionId: 'c', sql: 'DELETE FROM t' }));
    expect(store.canRefresh('q3')).toBe(false);
    await store.refresh('q3');
    expect(executeMultiQuery).not.toHaveBeenCalled();
  });
});
