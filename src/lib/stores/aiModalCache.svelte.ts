/**
 * Per-tab cache of AI modal responses (explain, describe, summarise).
 *
 * Only the focused tab of a split is mounted, so switching tabs destroys the
 * component hosting an AI modal. The request and its answer live here instead,
 * keyed by the tab that opened the modal, so switching back restores the modal
 * with its answer — or, if the request was still in flight, with its loading
 * state, and the answer lands in the cache when it arrives.
 *
 * An entry is dropped when the user closes the modal (an answer still in flight
 * is then discarded) and when its tab is closed (see `watchOpenTabs`).
 */
import { untrack } from 'svelte';
import { usePanels, type OpenItem } from '$lib/stores/panels.svelte';
import { errorMessage } from '$lib/utils/errors';
import { fnv1aHash } from '$lib/utils/hash';

export type AiModalSource =
  | { mode: 'generate'; connectionId: string; database: string }
  | { mode: 'explain'; sql: string; connectionId: string; database: string }
  | { mode: 'describe'; tableName: string; ddl: string; connectionId: string; database: string }
  | {
      mode: 'summarise';
      sql: string;
      columns: string[];
      rows: (string | number | boolean | null)[][];
      connectionId: string;
      database: string;
    };

export interface AiModalEntry {
  /** Tab that owns the entry (e.g. `query:<editorId>`); null for a key not tied to a tab. */
  tabId: string | null;
  /** What the answer is about, so a host can reopen the modal for it. */
  source: AiModalSource;
  /** Identifies `source`; a different key means the answer is stale. */
  sourceKey: string;
  status: 'loading' | 'done' | 'error';
  result: string;
  error: string | null;
  /** Saved conversation holding the exchange, once persisted or resumed. */
  conversationId: string | null;
  /** True when an earlier saved conversation about the same source was resumed. */
  resumedExisting: boolean;
  /** Follow-up question awaiting its answer. */
  pendingFollowUp: string | null;
  followUpError: string | null;
}

export type AiModalEntryPatch = Partial<
  Pick<AiModalEntry, 'status' | 'result' | 'error' | 'conversationId' | 'resumedExisting'>
>;

/** Applies a patch if the run is still the current one for its key; returns whether it applied. */
export type AiModalUpdate = (patch: AiModalEntryPatch) => boolean;

interface StoredEntry extends AiModalEntry {
  token: number;
}

let entries = $state<Record<string, StoredEntry>>({});
let nextToken = 0;

/**
 * Cache key for one AI modal slot (e.g. 'explain', 'summarise') of a tab. Keys
 * not built here (without `::`) belong to no tab and are never pruned.
 */
export function aiModalCacheKey(tabId: string, slot: string): string {
  return `${tabId}::${slot}`;
}

let nextPrivateKey = 0;

/** A cache key that belongs to no tab, for a modal whose answer needn't outlive it. */
export function privateAiModalKey(): string {
  return `ai-modal-${++nextPrivateKey}`;
}

/** Stable key for what a modal is answering about, so a changed query/table isn't shown a stale answer. */
export function aiModalSourceKey(source: AiModalSource): string {
  const base = `${source.mode}:${source.connectionId}:${source.database}`;
  switch (source.mode) {
    case 'generate':
      return base;
    case 'explain':
      return `${base}:${fnv1aHash(source.sql)}`;
    case 'describe':
      return `${base}:${source.tableName}:${fnv1aHash(source.ddl)}`;
    case 'summarise':
      return `${base}:${fnv1aHash(JSON.stringify([source.sql, source.columns, source.rows]))}`;
  }
}

function tabIdOf(key: string): string | null {
  const idx = key.lastIndexOf('::');
  return idx === -1 ? null : key.slice(0, idx);
}

function patchEntry(key: string, token: number, patch: Partial<AiModalEntry>): boolean {
  const current = entries[key];
  if (!current || current.token !== token) return false;
  entries = { ...entries, [key]: { ...current, ...patch } };
  return true;
}

function remove(key: string) {
  if (!(key in entries)) return;
  const { [key]: _removed, ...rest } = entries;
  entries = rest;
}

export const aiModalCache = {
  get(key: string): AiModalEntry | undefined {
    return entries[key];
  },

  has(key: string): boolean {
    return key in entries;
  },

  /** The entry for `key` if it answers `source`; undefined if missing or stale. */
  getFor(key: string, source: AiModalSource): AiModalEntry | undefined {
    const entry = entries[key];
    return entry && entry.sourceKey === aiModalSourceKey(source) ? entry : undefined;
  },

  /**
   * Start a request for `source`, replacing any previous entry for `key`. The
   * task reports progress through `update`, which is ignored once the entry
   * has been cleared or replaced, so a late answer never overwrites a newer
   * one or revives a closed modal. The entry is marked done when the task
   * resolves, or errored when it throws.
   */
  async run(
    key: string,
    source: AiModalSource,
    task: (update: AiModalUpdate) => Promise<void>,
  ): Promise<void> {
    const token = ++nextToken;
    entries = {
      ...entries,
      [key]: {
        token,
        tabId: tabIdOf(key),
        source,
        sourceKey: aiModalSourceKey(source),
        status: 'loading',
        result: '',
        error: null,
        conversationId: null,
        resumedExisting: false,
        pendingFollowUp: null,
        followUpError: null,
      },
    };
    try {
      await task((patch) => patchEntry(key, token, patch));
      if (entries[key]?.token === token && entries[key].status === 'loading') {
        patchEntry(key, token, { status: 'done' });
      }
    } catch (err) {
      patchEntry(key, token, { status: 'error', error: errorMessage(err) });
    }
  },

  /**
   * Send a follow-up for the entry at `key`. The pending question is kept on
   * the entry so it is still shown after a tab switch. Returns false if the
   * follow-up failed (the error is kept on the entry).
   */
  async followUp(key: string, question: string, send: () => Promise<void>): Promise<boolean> {
    const token = entries[key]?.token;
    if (token === undefined) return false;
    patchEntry(key, token, { pendingFollowUp: question, followUpError: null });
    try {
      await send();
      patchEntry(key, token, { pendingFollowUp: null });
      return true;
    } catch (err) {
      patchEntry(key, token, { pendingFollowUp: null, followUpError: errorMessage(err) });
      return false;
    }
  },

  /** Drop the entry for `key`; a request still in flight for it is discarded. */
  clear(key: string) {
    remove(key);
  },

  /** Drop every tab-owned entry whose tab is not in `openTabIds`. */
  prune(openTabIds: Set<string>) {
    const stale = Object.keys(entries).filter((key) => {
      const tabId = entries[key].tabId;
      return tabId !== null && !openTabIds.has(tabId);
    });
    if (stale.length === 0) return;
    const next = { ...entries };
    for (const key of stale) delete next[key];
    entries = next;
  },

  /** Remove everything (tests). */
  reset() {
    entries = {};
  },
};

/** Tab id for a query editor tab. */
export function queryTabId(editorId: string): string {
  return `query:${editorId}`;
}

/** Tab id for any other tab, by its open-item id. */
export function itemTabId(itemId: string): string {
  return `item:${itemId}`;
}

/** Tab ids (see `queryTabId`/`itemTabId`) of the given open items. */
export function openTabIds(items: OpenItem[]): Set<string> {
  const ids = new Set<string>();
  for (const item of items) {
    ids.add(itemTabId(item.id));
    if (item.content.kind === 'query_editor' && item.content.editorId) {
      ids.add(queryTabId(item.content.editorId));
    }
  }
  return ids;
}

let watching = false;

/** Drop cached AI answers for tabs as they are closed. Safe to call repeatedly. */
export function watchOpenTabs() {
  if (watching) return;
  watching = true;
  const panels = usePanels();
  $effect.root(() => {
    $effect(() => {
      const open = openTabIds(panels.openItems);
      untrack(() => aiModalCache.prune(open));
    });
  });
}
