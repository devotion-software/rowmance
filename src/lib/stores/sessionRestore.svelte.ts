/**
 * "Reopen tabs from last session": while the setting is on, the main window
 * keeps a snapshot of its open tabs in localStorage (debounced, and flushed
 * when the page is hidden or unloaded) and restores it once at startup.
 *
 * Restoring never connects to a database or runs a query. Tabs that would
 * load from a closed connection start "dormant": the panel shows a
 * placeholder until the connection is opened (by the user) or, for
 * dashboards, until the user asks to load it.
 */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { listConnections } from '$lib/tauri/connections';
import {
  buildSnapshot,
  parseSnapshot,
  planRestore,
  restoresDormant,
  serializeSnapshot,
} from '$lib/utils/sessionSnapshot';
import { usePanels } from './panels.svelte';
import { useSettings } from './settings.svelte';
import { queryEditorCache } from './queryEditorState';
import type { PanelKind } from '$lib/types';

export const SESSION_STORAGE_KEY = 'rowmance:session-tabs';
const SAVE_DEBOUNCE_MS = 750;

let dormantIds = $state<Set<string>>(new Set());
/** Saving waits until the startup restore has run, so it can't overwrite the snapshot first. */
let ready = false;
let saveTimer: ReturnType<typeof setTimeout> | null = null;
/**
 * Set when the restore threw (e.g. the connection list couldn't be read). The
 * stored snapshot is then kept until the user opens a tab of their own, so a
 * transient failure doesn't wipe the last session.
 */
let keepStoredSnapshot = false;

function isMainWindow(): boolean {
  try {
    return getCurrentWindow().label === 'main';
  } catch {
    return true;
  }
}

function enabled(): boolean {
  return useSettings().settings.reopenTabsOnStartup;
}

function readStored(): string | null {
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function useSessionRestore() {
  return {
    /** Whether a restored tab is still waiting for the user before loading. */
    isDormant(itemId: string): boolean {
      return dormantIds.has(itemId);
    },
    wake(itemId: string) {
      if (!dormantIds.has(itemId)) return;
      const next = new Set(dormantIds);
      next.delete(itemId);
      dormantIds = next;
    },
  };
}

/**
 * Mark restored tabs that need a closed connection as dormant, like a startup
 * restore does (used when opening a saved tab group).
 */
export function markRestoredDormant(items: { id: string; content: PanelKind }[]): void {
  const ids = items.filter((i) => restoresDormant(i.content)).map((i) => i.id);
  if (ids.length > 0) dormantIds = new Set([...dormantIds, ...ids]);
}

/** Write the snapshot now (cancelling any pending debounced save). */
export function saveSessionNow(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  if (!ready || !enabled() || !isMainWindow()) return;
  const snapshot = buildSnapshot(usePanels().exportSession(), (editorId) =>
    queryEditorCache.get(editorId),
  );
  try {
    if (snapshot) {
      localStorage.setItem(SESSION_STORAGE_KEY, serializeSnapshot(snapshot));
      keepStoredSnapshot = false;
    } else if (!keepStoredSnapshot) {
      localStorage.removeItem(SESSION_STORAGE_KEY);
    }
  } catch {
    // Storage full or unavailable — the previous snapshot (if any) is kept.
  }
}

export function scheduleSessionSave(): void {
  if (!ready || !enabled()) return;
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(saveSessionNow, SAVE_DEBOUNCE_MS);
}

export function clearSavedSession(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
}

/** Reopen the last session's tabs, if the setting is on. Runs once per launch. */
export async function restoreSession(): Promise<void> {
  if (ready) return;
  try {
    if (!enabled() || !isMainWindow()) return;
    const snapshot = parseSnapshot(readStored());
    if (!snapshot) return;
    const connectionIds = new Set((await listConnections()).map((p) => p.id));
    const { maxHorizontalSplits, maxVerticalSplits } = useSettings().settings;
    const plan = planRestore(snapshot, {
      connectionExists: (id) => connectionIds.has(id),
      maxSplits: maxHorizontalSplits * maxVerticalSplits,
    });
    if (!plan) return;
    const restored = usePanels().importSession(plan);
    dormantIds = new Set(restored.filter((i) => restoresDormant(i.content)).map((i) => i.id));
  } catch {
    // A failed restore just starts with the usual empty layout.
    keepStoredSnapshot = true;
  } finally {
    ready = true;
  }
  scheduleSessionSave();
}

/**
 * Restore the last session and keep the snapshot up to date from then on.
 * Panel layout changes are reported by the caller via scheduleSessionSave();
 * query editor text changes are picked up here. Returns a cleanup function.
 */
export function startSessionPersistence(): () => void {
  if (!isMainWindow()) return () => {};
  const unsubscribe = queryEditorCache.subscribe(scheduleSessionSave);
  const flush = () => saveSessionNow();
  const onVisibility = () => {
    if (document.visibilityState === 'hidden') flush();
  };
  window.addEventListener('pagehide', flush);
  window.addEventListener('beforeunload', flush);
  document.addEventListener('visibilitychange', onVisibility);
  void restoreSession();
  return () => {
    flush();
    unsubscribe();
    window.removeEventListener('pagehide', flush);
    window.removeEventListener('beforeunload', flush);
    document.removeEventListener('visibilitychange', onVisibility);
  };
}
