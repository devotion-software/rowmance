import { describe, it, expect, beforeEach } from 'vitest';

import type { AiModalSource } from './aiModalCache.svelte';

type CacheModule = typeof import('./aiModalCache.svelte');
type PanelsModule = typeof import('./panels.svelte');

let cache: CacheModule;
let panels: PanelsModule;

const explain = (sql: string) =>
  ({ mode: 'explain', sql, connectionId: 'c1', database: 'db' }) as const;
const describeTable = (tableName: string, ddl: string) =>
  ({ mode: 'describe', tableName, ddl, connectionId: 'c1', database: 'db' }) as const;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('aiModalCache', () => {
  beforeEach(async () => {
    vi.resetModules();
    cache = await import('./aiModalCache.svelte');
    panels = await import('./panels.svelte');
  });

  describe('keys', () => {
    it('ties slot keys to their tab', () => {
      const key = cache.aiModalCacheKey(cache.queryTabId('e1'), 'explain');
      cache.aiModalCache.run(key, explain('SELECT 1'), async () => {});
      expect(cache.aiModalCache.get(key)?.tabId).toBe('query:e1');
    });

    it('gives private keys no tab', () => {
      const key = cache.privateAiModalKey();
      cache.aiModalCache.run(key, explain('SELECT 1'), async () => {});
      expect(cache.aiModalCache.get(key)?.tabId).toBeNull();
      expect(cache.privateAiModalKey()).not.toBe(key);
    });

    it('distinguishes sources by query, table, DDL, connection and database', () => {
      const k = cache.aiModalSourceKey;
      expect(k(explain('SELECT 1'))).toBe(k(explain('SELECT 1')));
      expect(k(explain('SELECT 1'))).not.toBe(k(explain('SELECT 2')));
      expect(k(explain('SELECT 1'))).not.toBe(k({ ...explain('SELECT 1'), database: 'other' }));
      expect(k(explain('SELECT 1'))).not.toBe(k({ ...explain('SELECT 1'), connectionId: 'c2' }));
      expect(k(describeTable('t', 'CREATE TABLE t (a int)'))).not.toBe(
        k(describeTable('u', 'CREATE TABLE t (a int)')),
      );
      expect(k(describeTable('t', 'CREATE TABLE t (a int)'))).not.toBe(
        k(describeTable('t', 'CREATE TABLE t (a int, b int)')),
      );
      const summarise: AiModalSource = {
        mode: 'summarise',
        sql: 'SELECT a FROM t',
        columns: ['a'],
        rows: [[1]],
        connectionId: 'c1',
        database: 'db',
      };
      expect(k(summarise)).not.toBe(k({ ...summarise, rows: [[2]] }));
    });
  });

  describe('run', () => {
    it('is loading until the task finishes, then keeps the answer', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      const answer = deferred<string>();
      const running = cache.aiModalCache.run(key, explain('SELECT 1'), async (update) => {
        update({ result: await answer.promise, conversationId: 'conv-1' });
      });

      expect(cache.aiModalCache.get(key)?.status).toBe('loading');
      expect(cache.aiModalCache.get(key)?.result).toBe('');

      answer.resolve('It selects 1.');
      await running;

      const entry = cache.aiModalCache.get(key);
      expect(entry?.status).toBe('done');
      expect(entry?.result).toBe('It selects 1.');
      expect(entry?.conversationId).toBe('conv-1');
    });

    it('keeps accumulating an answer that arrives after the modal was unmounted', async () => {
      // Unmounting the modal (tab switch) doesn't touch the cache, so the
      // remounted modal finds the answer that arrived while it was away.
      const key = cache.aiModalCacheKey('item:panel-1', 'describe');
      const answer = deferred<string>();
      const running = cache.aiModalCache.run(key, describeTable('t', 'ddl'), async (update) => {
        update({ result: await answer.promise });
      });
      answer.resolve('A table.');
      await running;
      expect(cache.aiModalCache.getFor(key, describeTable('t', 'ddl'))?.result).toBe('A table.');
    });

    it('records an error when the task throws', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      await cache.aiModalCache.run(key, explain('SELECT 1'), async () => {
        throw new Error('rate limited');
      });
      const entry = cache.aiModalCache.get(key);
      expect(entry?.status).toBe('error');
      expect(entry?.error).toBe('rate limited');
    });

    it('discards an answer that arrives after the entry was cleared (modal closed)', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      const answer = deferred<string>();
      let applied: boolean | undefined;
      const running = cache.aiModalCache.run(key, explain('SELECT 1'), async (update) => {
        applied = update({ result: await answer.promise });
      });

      cache.aiModalCache.clear(key);
      answer.resolve('too late');
      await running;

      expect(applied).toBe(false);
      expect(cache.aiModalCache.has(key)).toBe(false);
    });

    it('lets a newer request win over an older one still in flight', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      const first = deferred<string>();
      const firstRun = cache.aiModalCache.run(key, explain('SELECT 1'), async (update) => {
        update({ result: await first.promise });
      });
      await cache.aiModalCache.run(key, explain('SELECT 2'), async (update) => {
        update({ result: 'second' });
      });

      first.resolve('first');
      await firstRun;

      expect(cache.aiModalCache.get(key)?.result).toBe('second');
      expect(cache.aiModalCache.getFor(key, explain('SELECT 2'))).toBeDefined();
    });

    it('does not mark an errored first request as failed after a newer one replaced it', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      const first = deferred<string>();
      const firstRun = cache.aiModalCache.run(key, explain('SELECT 1'), async () => {
        await first.promise;
      });
      await cache.aiModalCache.run(key, explain('SELECT 2'), async (update) => {
        update({ result: 'ok' });
      });
      first.reject(new Error('boom'));
      await firstRun;
      expect(cache.aiModalCache.get(key)?.status).toBe('done');
      expect(cache.aiModalCache.get(key)?.error).toBeNull();
    });
  });

  describe('getFor', () => {
    it('returns the entry only when it answers the same source', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      await cache.aiModalCache.run(key, explain('SELECT 1'), async (update) => {
        update({ result: 'one' });
      });
      expect(cache.aiModalCache.getFor(key, explain('SELECT 1'))?.result).toBe('one');
      expect(cache.aiModalCache.getFor(key, explain('SELECT 1 -- changed'))).toBeUndefined();
      expect(cache.aiModalCache.get(key)?.source).toEqual(explain('SELECT 1'));
    });

    it('keeps tabs separate', async () => {
      const a = cache.aiModalCacheKey('query:e1', 'explain');
      const b = cache.aiModalCacheKey('query:e2', 'explain');
      await cache.aiModalCache.run(a, explain('SELECT 1'), async (update) => {
        update({ result: 'from e1' });
      });
      expect(cache.aiModalCache.getFor(b, explain('SELECT 1'))).toBeUndefined();
    });
  });

  describe('followUp', () => {
    it('keeps the pending question on the entry until the answer arrives', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      await cache.aiModalCache.run(key, explain('SELECT 1'), async (update) => {
        update({ result: 'one', conversationId: 'conv-1' });
      });

      const reply = deferred<void>();
      const sending = cache.aiModalCache.followUp(key, 'Why?', () => reply.promise);
      expect(cache.aiModalCache.get(key)?.pendingFollowUp).toBe('Why?');

      reply.resolve();
      expect(await sending).toBe(true);
      expect(cache.aiModalCache.get(key)?.pendingFollowUp).toBeNull();
    });

    it('records a follow-up error', async () => {
      const key = cache.aiModalCacheKey('query:e1', 'explain');
      await cache.aiModalCache.run(key, explain('SELECT 1'), async () => {});
      const ok = await cache.aiModalCache.followUp(key, 'Why?', async () => {
        throw new Error('offline');
      });
      expect(ok).toBe(false);
      expect(cache.aiModalCache.get(key)?.pendingFollowUp).toBeNull();
      expect(cache.aiModalCache.get(key)?.followUpError).toBe('offline');
    });

    it('does nothing without an entry', async () => {
      const send = vi.fn(async () => {});
      expect(await cache.aiModalCache.followUp('query:e1::explain', 'Why?', send)).toBe(false);
      expect(send).not.toHaveBeenCalled();
    });
  });

  describe('prune', () => {
    it('drops entries for closed tabs and keeps open and private ones', async () => {
      const open = cache.aiModalCacheKey('query:e1', 'explain');
      const closed = cache.aiModalCacheKey('item:panel-9', 'describe');
      const priv = cache.privateAiModalKey();
      for (const key of [open, closed, priv]) {
        await cache.aiModalCache.run(key, explain('SELECT 1'), async () => {});
      }

      cache.aiModalCache.prune(new Set(['query:e1']));

      expect(cache.aiModalCache.has(open)).toBe(true);
      expect(cache.aiModalCache.has(closed)).toBe(false);
      expect(cache.aiModalCache.has(priv)).toBe(true);
    });
  });

  describe('openTabIds', () => {
    it('lets prune drop a tab’s cached answers once the tab is closed', async () => {
      const store = panels.usePanels();
      store.openInFocused({ kind: 'query_editor', connectionId: 'c1', database: 'db' });
      store.openInFocused({
        kind: 'ddl_viewer',
        connectionId: 'c1',
        database: 'db',
        objectName: 't',
        objectType: 'table',
      });
      const [editorItem, ddlItem] = store.openItems;
      if (editorItem.content.kind !== 'query_editor') throw new Error('expected editor');
      const editorKey = cache.aiModalCacheKey(
        cache.queryTabId(editorItem.content.editorId!),
        'explain',
      );
      const ddlKey = cache.aiModalCacheKey(cache.itemTabId(ddlItem.id), 'describe');
      await cache.aiModalCache.run(editorKey, explain('SELECT 1'), async () => {});
      await cache.aiModalCache.run(ddlKey, describeTable('t', 'ddl'), async () => {});
      const prune = () => cache.aiModalCache.prune(cache.openTabIds(store.openItems));

      prune();
      expect(cache.aiModalCache.has(editorKey)).toBe(true);
      expect(cache.aiModalCache.has(ddlKey)).toBe(true);

      // Switching tabs keeps both.
      store.showItem(editorItem);
      prune();
      expect(cache.aiModalCache.has(editorKey)).toBe(true);
      expect(cache.aiModalCache.has(ddlKey)).toBe(true);

      store.closeOpenItem(editorItem.id);
      prune();
      expect(cache.aiModalCache.has(editorKey)).toBe(false);
      expect(cache.aiModalCache.has(ddlKey)).toBe(true);

      store.closeOpenItem(ddlItem.id);
      prune();
      expect(cache.aiModalCache.has(ddlKey)).toBe(false);
    });
  });
});
