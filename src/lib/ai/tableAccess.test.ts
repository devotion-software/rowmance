import { describe, it, expect } from 'vitest';
import {
  aiTableAccess,
  aiTableKey,
  parseAiTableKey,
  tablesWithBlockedData,
  withAiTableAccess,
} from './tableAccess';

describe('AI table access', () => {
  it('round-trips keys, including table names with a pipe', () => {
    expect(parseAiTableKey(aiTableKey('c1', 'shop', 'a|b'))).toEqual({
      connectionId: 'c1',
      database: 'shop',
      table: 'a|b',
    });
    expect(parseAiTableKey('bad')).toBeNull();
  });

  it('sets and clears access', () => {
    let settings = { aiTableAccess: {} };
    settings = { aiTableAccess: withAiTableAccess(settings, 'c1', 'shop', 'users', 'hidden') };
    expect(aiTableAccess(settings, 'c1', 'shop', 'users')).toBe('hidden');
    expect(aiTableAccess(settings, 'c1', 'shop', 'orders')).toBeNull();
    settings = { aiTableAccess: withAiTableAccess(settings, 'c1', 'shop', 'users', null) };
    expect(settings.aiTableAccess).toEqual({});
  });

  it('finds blocked tables a query reads', () => {
    const settings = {
      aiTableAccess: {
        [aiTableKey('c1', 'shop', 'users')]: 'no_data' as const,
        [aiTableKey('c1', 'auth', 'tokens')]: 'hidden' as const,
        [aiTableKey('c2', 'shop', 'orders')]: 'hidden' as const,
      },
    };
    expect(
      tablesWithBlockedData(settings, 'c1', 'shop', 'SELECT * FROM Users u JOIN orders o ON 1'),
    ).toEqual(['Users']);
    expect(tablesWithBlockedData(settings, 'c1', 'shop', 'SELECT * FROM auth.tokens')).toEqual([
      'tokens',
    ]);
    expect(tablesWithBlockedData(settings, 'c1', 'shop', 'SELECT * FROM tokens')).toEqual([]);
    expect(tablesWithBlockedData(settings, 'c1', null, 'SELECT * FROM tokens')).toEqual(['tokens']);
  });
});
