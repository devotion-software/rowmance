/**
 * Saved groups of tabs: a named snapshot of the open tabs and split layout
 * (including unsaved query text), in the same format as "reopen tabs from
 * last session". Opening a group restores it the same way: nothing connects
 * or runs, and tabs that need a closed connection wait behind a placeholder.
 */
import { listConnections } from '$lib/tauri/connections';
import {
  buildSnapshot,
  parseSnapshot,
  planRestore,
  serializeSnapshot,
} from '$lib/utils/sessionSnapshot';
import { usePanels } from './panels.svelte';
import { queryEditorCache } from './queryEditorState';
import { markRestoredDormant, scheduleSessionSave } from './sessionRestore.svelte';
import { useSettings } from './settings.svelte';

export const TAB_GROUPS_STORAGE_KEY = 'rowmance:tab-groups';

export interface TabGroup {
  id: string;
  name: string;
  savedAt: number;
  tabCount: number;
  /** A serialized SessionSnapshot. */
  snapshot: string;
}

function load(): TabGroup[] {
  try {
    const raw = localStorage.getItem(TAB_GROUPS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (g): g is TabGroup =>
        !!g &&
        typeof g.id === 'string' &&
        typeof g.name === 'string' &&
        typeof g.snapshot === 'string',
    );
  } catch {
    return [];
  }
}

let groups = $state<TabGroup[]>(load());
let saveDialogOpen = $state(false);

function persist(next: TabGroup[]): void {
  groups = next;
  try {
    localStorage.setItem(TAB_GROUPS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Storage full or unavailable: the groups last only until restart.
  }
}

export function useTabGroups() {
  return {
    /** Saved groups, most recently saved first. */
    get groups(): TabGroup[] {
      return [...groups].sort((a, b) => b.savedAt - a.savedAt);
    },
    get saveDialogOpen(): boolean {
      return saveDialogOpen;
    },
    openSaveDialog(): void {
      saveDialogOpen = true;
    },
    closeSaveDialog(): void {
      saveDialogOpen = false;
    },

    /**
     * Save the open tabs under `name`, replacing a group with the same name.
     * Returns the number of tabs saved (0 when there's nothing to save).
     */
    save(name: string): number {
      const trimmed = name.trim();
      if (!trimmed) return 0;
      const snapshot = buildSnapshot(usePanels().exportSession(), (editorId) =>
        queryEditorCache.get(editorId),
      );
      if (!snapshot) return 0;
      const tabCount = snapshot.splits.reduce((n, s) => n + s.tabs.length, 0);
      const existing = groups.find((g) => g.name.toLowerCase() === trimmed.toLowerCase());
      const group: TabGroup = {
        id: existing?.id ?? crypto.randomUUID(),
        name: trimmed,
        savedAt: snapshot.savedAt,
        tabCount,
        snapshot: serializeSnapshot(snapshot),
      };
      persist([...groups.filter((g) => g.id !== group.id), group]);
      return tabCount;
    },

    /**
     * Open a group's tabs (tabs already open are kept). Returns how many tabs
     * were opened; tabs whose connection has since been deleted are skipped.
     */
    async open(id: string): Promise<number> {
      const group = groups.find((g) => g.id === id);
      const snapshot = parseSnapshot(group?.snapshot);
      if (!snapshot) return 0;
      const connectionIds = new Set((await listConnections()).map((p) => p.id));
      const { maxHorizontalSplits, maxVerticalSplits } = useSettings().settings;
      const plan = planRestore(snapshot, {
        connectionExists: (connId) => connectionIds.has(connId),
        maxSplits: maxHorizontalSplits * maxVerticalSplits,
      });
      if (!plan) return 0;
      const restored = usePanels().importSession(plan);
      markRestoredDormant(restored);
      scheduleSessionSave();
      return restored.length;
    },

    remove(id: string): void {
      persist(groups.filter((g) => g.id !== id));
    },
  };
}
