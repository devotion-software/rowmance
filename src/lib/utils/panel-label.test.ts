import { describe, it, expect } from 'vitest';
import { ambiguousTableKeys, isTableAmbiguous } from './panel-label';
import type { PanelKind } from '$lib/types';

function table(connectionId: string, database: string, name: string): { content: PanelKind } {
  return { content: { kind: 'table_browser', connectionId, database, table: name } };
}

describe('ambiguousTableKeys', () => {
  it('does not qualify copies of the same table', () => {
    const items = [table('c1', 'app', 'users'), table('c1', 'app', 'users')];
    const keys = ambiguousTableKeys(items);
    expect(isTableAmbiguous(items[0].content, keys)).toBe(false);
  });

  it('qualifies the same table name from different databases', () => {
    const items = [table('c1', 'app', 'users'), table('c1', 'auth', 'users')];
    const keys = ambiguousTableKeys(items);
    expect(isTableAmbiguous(items[0].content, keys)).toBe(true);
    expect(isTableAmbiguous(items[1].content, keys)).toBe(true);
  });

  it('qualifies the same table name from different connections', () => {
    const items = [table('staging', 'app', 'users'), table('prod', 'main', 'users')];
    const keys = ambiguousTableKeys(items);
    expect(isTableAmbiguous(items[0].content, keys)).toBe(true);
    expect(isTableAmbiguous(items[1].content, keys)).toBe(true);
  });

  it('does not qualify unrelated table names', () => {
    const items = [table('c1', 'app', 'users'), table('c1', 'auth', 'roles')];
    const keys = ambiguousTableKeys(items);
    expect(isTableAmbiguous(items[0].content, keys)).toBe(false);
  });
});
