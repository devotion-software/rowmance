import { describe, it, expect } from 'vitest';
import type { PanelKind } from '$lib/types';
import {
  buildSnapshot,
  parseSnapshot,
  planRestore,
  restoresDormant,
  sanitizeContent,
  serializeSnapshot,
  MAX_SNAPSHOT_TABS,
  MAX_TAB_TEXT_LENGTH,
  MAX_TOTAL_TEXT_LENGTH,
  SESSION_SNAPSHOT_VERSION,
  type LiveQueryState,
  type LiveSession,
  type SessionLayout,
} from './sessionSnapshot';

const table = (t: string, connectionId = 'c1'): PanelKind => ({
  kind: 'table_browser',
  connectionId,
  database: 'db',
  table: t,
});

function oneSplit(contents: PanelKind[], focusedIndex = 0): LiveSession {
  return {
    layout: { type: 'leaf', splitId: 's1' },
    splits: {
      s1: {
        items: contents.map((content, i) => ({ id: `i${i}`, content })),
        focusedItemId: contents.length ? `i${focusedIndex}` : null,
      },
    },
    focusedSplitId: 's1',
  };
}

const noQueries = () => undefined;

describe('sanitizeContent', () => {
  it('restores chart tabs that can reload their data', () => {
    const restored = sanitizeContent({
      kind: 'chart',
      chartId: 'c1',
      sourceId: 'editor-1',
      query: { connectionId: 'conn', sql: 'SELECT 1', database: 'shop', sessionId: 's' },
      sourceLabel: 'Query',
      initialConfig: { chartType: 'line', xColumn: 'a', yColumn: 'b', colors: ['#000000', 3] },
    });
    expect(restored).toMatchObject({
      kind: 'chart',
      chartId: 'c1',
      sourceId: 'restored-chart:c1',
      query: { connectionId: 'conn', sql: 'SELECT 1', database: 'shop' },
      sourceLabel: 'Query',
      initialConfig: { chartType: 'line', xColumn: 'a', yColumn: 'b', colors: ['#000000'] },
    });
    expect(restored && 'query' in restored && restored.query).not.toHaveProperty('sessionId');
  });

  it('restores saved chart tabs and drops charts with no way to reload', () => {
    expect(sanitizeContent({ kind: 'chart', chartId: 'saved:x', savedChartId: 'x' })).toEqual({
      kind: 'chart',
      chartId: 'saved:x',
      sourceId: 'saved-chart:x',
      savedChartId: 'x',
    });
    expect(sanitizeContent({ kind: 'chart', chartId: 'c', sourceId: 's' })).toBeNull();
    expect(
      sanitizeContent({
        kind: 'chart',
        savedChartId: 'x',
        initialConfig: { chartType: 'not-a-chart' },
      }),
    ).not.toHaveProperty('initialConfig');
  });

  it('keeps only known fields for table tabs', () => {
    const content = { ...table('users'), initialFilter: 'id = 1', extra: 'x' };
    expect(sanitizeContent(content)).toEqual(table('users'));
  });

  it('drops kinds that are not restored', () => {
    expect(sanitizeContent({ kind: 'empty' })).toBeNull();
    expect(sanitizeContent({ kind: 'release_notes', version: '1', notes: 'x' })).toBeNull();
    expect(
      sanitizeContent({ kind: 'explain', connectionId: 'c1', sql: '{}', dialect: 'pg' }),
    ).toBeNull();
  });

  it('rejects invalid content', () => {
    expect(sanitizeContent(null)).toBeNull();
    expect(sanitizeContent('table_browser')).toBeNull();
    expect(sanitizeContent({ kind: 'table_browser', connectionId: 'c1' })).toBeNull();
    expect(sanitizeContent({ kind: 'query_editor', connectionId: 42 })).toBeNull();
    expect(sanitizeContent({ kind: 'nope' })).toBeNull();
  });

  it('drops the editor id and the initial text of unsaved query editors', () => {
    expect(
      sanitizeContent({
        kind: 'query_editor',
        connectionId: 'c1',
        editorId: 'panel-3',
        initialSql: 'select 1',
      }),
    ).toEqual({ kind: 'query_editor', connectionId: 'c1' });
  });

  it('keeps the saved-query link and baseline text', () => {
    expect(
      sanitizeContent({
        kind: 'query_editor',
        connectionId: 'c1',
        database: 'db',
        editorId: 'panel-3',
        savedQueryId: 'q1',
        savedQueryName: 'Report',
        initialSql: 'select 1',
      }),
    ).toEqual({
      kind: 'query_editor',
      connectionId: 'c1',
      database: 'db',
      savedQueryId: 'q1',
      savedQueryName: 'Report',
      initialSql: 'select 1',
    });
  });
});

describe('restoresDormant', () => {
  it('holds back tabs that load from a connection straight away', () => {
    expect(restoresDormant(table('t'))).toBe(true);
    expect(restoresDormant({ kind: 'dashboard', dashboardId: 'd1' })).toBe(true);
    expect(restoresDormant({ kind: 'query_editor', connectionId: 'c1' })).toBe(false);
    expect(restoresDormant({ kind: 'settings' })).toBe(false);
  });
});

describe('buildSnapshot', () => {
  it('returns null when there are no restorable tabs', () => {
    expect(buildSnapshot(oneSplit([]), noQueries)).toBeNull();
    expect(buildSnapshot(oneSplit([{ kind: 'empty' }]), noQueries)).toBeNull();
  });

  it('records tabs and the active tab', () => {
    const snap = buildSnapshot(oneSplit([table('a'), table('b')], 1), noQueries, 123);
    expect(snap).toEqual({
      version: SESSION_SNAPSHOT_VERSION,
      savedAt: 123,
      layout: { type: 'leaf', split: 0 },
      splits: [{ tabs: [{ content: table('a') }, { content: table('b') }], active: 1 }],
      focusedSplit: 0,
    });
  });

  it('stores the live query text, database and notes, not results', () => {
    const live: Record<string, LiveQueryState & { results: unknown[] }> = {
      e1: {
        sql: 'select * from users',
        selectedDatabase: 'other',
        description: 'desc',
        results: [{ rows: [[1]] }],
      },
    };
    const snap = buildSnapshot(
      oneSplit([{ kind: 'query_editor', connectionId: 'c1', editorId: 'e1' }]),
      (id) => live[id],
    );
    expect(snap?.splits[0].tabs[0]).toEqual({
      content: { kind: 'query_editor', connectionId: 'c1' },
      query: { sql: 'select * from users', database: 'other', description: 'desc' },
    });
    expect(JSON.stringify(snap)).not.toContain('rows');
  });

  it('omits query text that matches the saved query', () => {
    const content: PanelKind = {
      kind: 'query_editor',
      connectionId: 'c1',
      editorId: 'e1',
      savedQueryId: 'q1',
      initialSql: 'select 1',
    };
    const same = buildSnapshot(oneSplit([content]), () => ({ sql: 'select 1' }));
    expect(same?.splits[0].tabs[0].query).toBeUndefined();
    const edited = buildSnapshot(oneSplit([content]), () => ({ sql: 'select 2' }));
    expect(edited?.splits[0].tabs[0].query).toEqual({ sql: 'select 2' });
    expect(edited?.splits[0].tabs[0].content).toMatchObject({ initialSql: 'select 1' });
  });

  it('falls back to the initial SQL when the editor was never shown', () => {
    const snap = buildSnapshot(
      oneSplit([{ kind: 'query_editor', connectionId: 'c1', editorId: 'e1', initialSql: 'x' }]),
      noQueries,
    );
    expect(snap?.splits[0].tabs[0].query).toEqual({ sql: 'x' });
  });

  it('skips tabs whose text is too large', () => {
    const big = 'x'.repeat(MAX_TAB_TEXT_LENGTH + 1);
    const snap = buildSnapshot(
      oneSplit([table('a'), { kind: 'query_editor', connectionId: 'c1', editorId: 'e1' }]),
      () => ({ sql: big }),
    );
    expect(snap?.splits[0].tabs).toEqual([{ content: table('a') }]);
  });

  it('stops adding text once the total budget is used up', () => {
    const chunk = 'x'.repeat(MAX_TAB_TEXT_LENGTH);
    const count = Math.floor(MAX_TOTAL_TEXT_LENGTH / MAX_TAB_TEXT_LENGTH) + 2;
    const editors: PanelKind[] = Array.from({ length: count }, (_, i) => ({
      kind: 'query_editor',
      connectionId: 'c1',
      editorId: `e${i}`,
    }));
    const snap = buildSnapshot(oneSplit([...editors, table('t')]), () => ({ sql: chunk }));
    const tabs = snap?.splits[0].tabs ?? [];
    expect(tabs.filter((t) => t.content.kind === 'query_editor')).toHaveLength(
      MAX_TOTAL_TEXT_LENGTH / MAX_TAB_TEXT_LENGTH,
    );
    expect(tabs.at(-1)?.content).toEqual(table('t'));
    expect(serializeSnapshot(snap!).length).toBeLessThan(MAX_TOTAL_TEXT_LENGTH + 100_000);
  });

  it('caps the number of tabs', () => {
    const contents = Array.from({ length: MAX_SNAPSHOT_TABS + 5 }, (_, i) => table(`t${i}`));
    expect(buildSnapshot(oneSplit(contents), noQueries)?.splits[0].tabs).toHaveLength(
      MAX_SNAPSHOT_TABS,
    );
  });

  it('records the split layout and drops empty splits', () => {
    const session: LiveSession = {
      layout: {
        type: 'container',
        containerId: 'c',
        direction: 'horizontal',
        children: [
          { node: { type: 'leaf', splitId: 'a' }, size: 30 },
          {
            node: {
              type: 'container',
              containerId: 'c2',
              direction: 'vertical',
              children: [
                { node: { type: 'leaf', splitId: 'b' }, size: 50 },
                { node: { type: 'leaf', splitId: 'empty' }, size: 50 },
              ],
            },
            size: 70,
          },
        ],
      },
      splits: {
        a: { items: [{ id: 'x', content: table('a') }], focusedItemId: 'x' },
        b: { items: [{ id: 'y', content: table('b') }], focusedItemId: 'y' },
        empty: { items: [], focusedItemId: null },
      },
      focusedSplitId: 'b',
    };
    const snap = buildSnapshot(session, noQueries);
    expect(snap?.layout).toEqual({
      type: 'container',
      direction: 'horizontal',
      children: [
        { node: { type: 'leaf', split: 0 }, size: 30 },
        { node: { type: 'leaf', split: 1 }, size: 70 },
      ],
    });
    expect(snap?.focusedSplit).toBe(1);
    expect(snap?.splits.map((s) => s.tabs[0].content)).toEqual([table('a'), table('b')]);
  });
});

describe('parseSnapshot', () => {
  const valid = buildSnapshot(oneSplit([table('a'), table('b')], 1), noQueries)!;

  it('round-trips a serialized snapshot', () => {
    expect(parseSnapshot(serializeSnapshot(valid))).toEqual(valid);
  });

  it('ignores missing, corrupt and other-version data', () => {
    expect(parseSnapshot(null)).toBeNull();
    expect(parseSnapshot('')).toBeNull();
    expect(parseSnapshot('{not json')).toBeNull();
    expect(parseSnapshot('[]')).toBeNull();
    expect(parseSnapshot(JSON.stringify({ ...valid, version: 0 }))).toBeNull();
    expect(parseSnapshot(JSON.stringify({ ...valid, version: 2 }))).toBeNull();
    expect(parseSnapshot(JSON.stringify({ ...valid, splits: 'x' }))).toBeNull();
  });

  it('rejects layouts that do not match the splits', () => {
    const bad = (layout: unknown) => parseSnapshot(JSON.stringify({ ...valid, layout }));
    expect(bad({ type: 'leaf', split: 3 })).toBeNull();
    expect(bad({ type: 'leaf', split: '0' })).toBeNull();
    expect(bad({ type: 'weird' })).toBeNull();
    expect(
      bad({
        type: 'container',
        direction: 'horizontal',
        children: [
          { node: { type: 'leaf', split: 0 }, size: 50 },
          { node: { type: 'leaf', split: 0 }, size: 50 },
        ],
      }),
    ).toBeNull();
    // A split that the layout never references
    expect(
      parseSnapshot(
        JSON.stringify({ ...valid, splits: [...valid.splits, { tabs: [], active: null }] }),
      ),
    ).toBeNull();
  });

  it('drops invalid tabs but keeps the rest', () => {
    const raw = {
      ...valid,
      splits: [
        {
          tabs: [{ content: { kind: 'bogus' } }, 'junk', { content: table('b') }],
          active: 2,
        },
      ],
    };
    expect(parseSnapshot(JSON.stringify(raw))?.splits).toEqual([
      { tabs: [{ content: table('b') }], active: 0 },
    ]);
  });

  it('returns null when every tab is invalid', () => {
    const raw = { ...valid, splits: [{ tabs: [{ content: { kind: 'empty' } }], active: 0 }] };
    expect(parseSnapshot(JSON.stringify(raw))).toBeNull();
  });

  it('only keeps string query fields', () => {
    const raw = {
      ...valid,
      splits: [
        {
          tabs: [
            {
              content: { kind: 'query_editor', connectionId: 'c1' },
              query: { sql: 'select 1', database: 5, results: [[1]] },
            },
          ],
          active: 0,
        },
      ],
    };
    expect(parseSnapshot(JSON.stringify(raw))?.splits[0].tabs[0].query).toEqual({
      sql: 'select 1',
    });
  });
});

describe('planRestore', () => {
  const twoSplits: SessionLayout = {
    layout: {
      type: 'container',
      direction: 'horizontal',
      children: [
        { node: { type: 'leaf', split: 0 }, size: 40 },
        { node: { type: 'leaf', split: 1 }, size: 60 },
      ],
    },
    splits: [
      { tabs: [{ content: table('a', 'c1') }, { content: { kind: 'settings' } }], active: 0 },
      { tabs: [{ content: table('b', 'gone') }], active: 0 },
    ],
    focusedSplit: 1,
  };
  const all = () => true;

  it('keeps everything when all connections exist', () => {
    expect(planRestore(twoSplits, { connectionExists: all, maxSplits: 4 })).toEqual(twoSplits);
  });

  it('skips tabs whose connection was deleted and collapses empty splits', () => {
    const plan = planRestore(twoSplits, {
      connectionExists: (id) => id !== 'gone',
      maxSplits: 4,
    });
    expect(plan).toEqual({
      layout: { type: 'leaf', split: 0 },
      splits: [twoSplits.splits[0]],
      focusedSplit: 0,
    });
  });

  it('moves the active tab to its neighbour when it is dropped', () => {
    const plan = planRestore(
      {
        layout: { type: 'leaf', split: 0 },
        splits: [
          {
            tabs: [
              { content: table('a') },
              { content: table('b', 'gone') },
              { content: table('c') },
            ],
            active: 1,
          },
        ],
        focusedSplit: 0,
      },
      { connectionExists: (id) => id !== 'gone', maxSplits: 4 },
    );
    expect(plan?.splits[0].active).toBe(1);
    expect(plan?.splits[0].tabs[1].content).toEqual(table('c'));
  });

  it('keeps tabs that have no connection', () => {
    expect(planRestore(twoSplits, { connectionExists: () => false, maxSplits: 4 })).toEqual({
      layout: { type: 'leaf', split: 0 },
      splits: [{ tabs: [{ content: { kind: 'settings' } }], active: 0 }],
      focusedSplit: 0,
    });
  });

  it('returns null when nothing is left', () => {
    const onlyTables: SessionLayout = {
      layout: { type: 'leaf', split: 0 },
      splits: [{ tabs: [{ content: table('a') }], active: 0 }],
      focusedSplit: 0,
    };
    expect(planRestore(onlyTables, { connectionExists: () => false, maxSplits: 4 })).toBeNull();
  });

  it('merges into one split when the layout exceeds the split limit', () => {
    const plan = planRestore(twoSplits, { connectionExists: all, maxSplits: 1 });
    expect(plan).toEqual({
      layout: { type: 'leaf', split: 0 },
      splits: [
        {
          tabs: [
            { content: table('a', 'c1') },
            { content: { kind: 'settings' } },
            { content: table('b', 'gone') },
          ],
          active: 2,
        },
      ],
      focusedSplit: 0,
    });
  });
});
