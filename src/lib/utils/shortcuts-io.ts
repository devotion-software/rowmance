/**
 * Export / import of keyboard shortcut customisations: the chosen preset plus
 * any per-action overrides, as a small JSON file.
 */
import { SHORTCUT_DEFINITIONS, type ShortcutAction } from '$lib/stores/shortcuts.svelte';

export type ShortcutPreset = 'vscode' | 'jetbrains' | 'vim';

export interface ShortcutsFile {
  format: 'rowmance-shortcuts';
  version: 1;
  exportedAt: string;
  preset: ShortcutPreset;
  overrides: Partial<Record<ShortcutAction, string>>;
}

export const SHORTCUTS_FILE_EXTENSION = 'rowmance-shortcuts';

const PRESETS: ShortcutPreset[] = ['vscode', 'jetbrains', 'vim'];

export function buildShortcutsFile(
  preset: ShortcutPreset,
  overrides: Map<ShortcutAction, string>,
): ShortcutsFile {
  return {
    format: 'rowmance-shortcuts',
    version: 1,
    exportedAt: new Date().toISOString(),
    preset,
    overrides: Object.fromEntries(overrides) as Partial<Record<ShortcutAction, string>>,
  };
}

export interface ParsedShortcuts {
  preset: ShortcutPreset;
  overrides: Map<ShortcutAction, string>;
  /** Actions in the file that this version of Rowmance doesn't know. */
  skipped: string[];
}

/** Parse and validate a shortcuts file. Throws a user-readable error if it isn't one. */
export function parseShortcutsFile(raw: string): ParsedShortcuts {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('The file is not valid JSON.');
  }
  if (
    typeof data !== 'object' ||
    data === null ||
    (data as { format?: unknown }).format !== 'rowmance-shortcuts'
  ) {
    throw new Error('This is not a Rowmance keyboard shortcuts file.');
  }
  const file = data as Partial<ShortcutsFile>;
  if (file.version !== 1) {
    throw new Error('This shortcuts file was made by a newer version of Rowmance.');
  }
  if (!file.preset || !PRESETS.includes(file.preset)) {
    throw new Error('The shortcuts file has an unknown preset.');
  }

  const known = new Set<string>(SHORTCUT_DEFINITIONS.map((d) => d.action));
  const overrides = new Map<ShortcutAction, string>();
  const skipped: string[] = [];
  for (const [action, binding] of Object.entries(file.overrides ?? {})) {
    if (!known.has(action) || typeof binding !== 'string') {
      skipped.push(action);
      continue;
    }
    overrides.set(action as ShortcutAction, binding);
  }
  return { preset: file.preset, overrides, skipped };
}
