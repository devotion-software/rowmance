import { describe, it, expect } from 'vitest';
import { matchColumns } from './columnSearch';

const cols = ['id', 'user_id', 'created_at', 'updated_at', 'name'].map((name) => ({ name }));
const names = (q: string) => matchColumns(cols, q).map((c) => c.name);

describe('matchColumns', () => {
  it('returns every column for an empty query', () => {
    expect(names('  ')).toEqual(['id', 'user_id', 'created_at', 'updated_at', 'name']);
  });

  it('ranks exact, then prefix, then substring matches', () => {
    expect(names('id')).toEqual(['id', 'user_id']);
    expect(names('u')).toEqual(['user_id', 'updated_at']);
    expect(names('d_a')).toEqual(['created_at', 'updated_at']);
  });

  it('matches subsequences and ignores case', () => {
    expect(names('CRAT')).toEqual(['created_at']);
    expect(names('xyz')).toEqual([]);
  });
});
