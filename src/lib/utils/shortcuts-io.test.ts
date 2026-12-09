import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { buildShortcutsFile, parseShortcutsFile } from './shortcuts-io';
import type { ShortcutAction } from '$lib/stores/shortcuts.svelte';

describe('shortcuts file', () => {
  it('round-trips the preset and overrides', () => {
    const overrides = new Map<ShortcutAction, string>([
      ['QUERY_RUN_ALL', 'Mod+R'],
      ['TABLE_REFRESH', 'F5'],
    ]);
    const raw = JSON.stringify(buildShortcutsFile('jetbrains', overrides));
    const parsed = parseShortcutsFile(raw);
    expect(parsed.preset).toBe('jetbrains');
    expect([...parsed.overrides]).toEqual([...overrides]);
    expect(parsed.skipped).toEqual([]);
  });

  it('skips unknown actions and non-string bindings', () => {
    const raw = JSON.stringify({
      format: 'rowmance-shortcuts',
      version: 1,
      preset: 'vim',
      overrides: { QUERY_RUN_ALL: 'Mod+R', NOT_AN_ACTION: 'Mod+X', TABLE_REFRESH: 5 },
    });
    const parsed = parseShortcutsFile(raw);
    expect([...parsed.overrides]).toEqual([['QUERY_RUN_ALL', 'Mod+R']]);
    expect(parsed.skipped).toEqual(['NOT_AN_ACTION', 'TABLE_REFRESH']);
  });

  it('rejects files that are not shortcut files', () => {
    expect(() => parseShortcutsFile('not json')).toThrow('not valid JSON');
    expect(() => parseShortcutsFile('{"version":1}')).toThrow('not a Rowmance');
    expect(() =>
      parseShortcutsFile('{"format":"rowmance-shortcuts","version":2,"preset":"vim"}'),
    ).toThrow('newer version');
    expect(() =>
      parseShortcutsFile('{"format":"rowmance-shortcuts","version":1,"preset":"emacs"}'),
    ).toThrow('unknown preset');
  });
});
