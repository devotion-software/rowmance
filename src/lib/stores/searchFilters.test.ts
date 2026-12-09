import { describe, it, expect, beforeEach } from 'vitest';
import { useSearchFilters, matchesExcludePattern } from './searchFilters.svelte';

const filters = useSearchFilters();
const conn = {
  dbType: 'postgres' as const,
  readOnly: false,
  groupId: null,
  connectionId: 'c1',
  tagIds: ['prod'],
};

describe('search filters', () => {
  beforeEach(() => filters.clear());

  it('filters connections by tag', () => {
    expect(filters.matchesConnection(conn, new Set())).toBe(true);
    filters.state.tags = ['staging'];
    expect(filters.matchesConnection(conn, new Set())).toBe(false);
    filters.state.tags = ['staging', 'prod'];
    expect(filters.matchesConnection(conn, new Set())).toBe(true);
    expect(filters.isActive).toBe(true);
  });

  it('limits results to the picked databases', () => {
    filters.state.databases = ['app'];
    expect(filters.matchesDatabase('app')).toBe(true);
    expect(filters.matchesDatabase('analytics')).toBe(false);
    // SQL Server entries keep the database in instanceDb and the schema in database.
    expect(filters.matchesDatabase('dbo', 'app')).toBe(true);
    expect(filters.matchesDatabase('app', 'other')).toBe(false);
  });

  it('still applies the exclude patterns', () => {
    filters.state.excludedDbs = ['tmp_*'];
    filters.state.excludedTables = ['*_log'];
    expect(filters.matchesDatabase('tmp_1')).toBe(false);
    expect(filters.matchesTable('audit_log')).toBe(false);
    expect(filters.matchesTable('users')).toBe(true);
  });

  it('clear resets everything', () => {
    filters.state.tags = ['prod'];
    filters.state.databases = ['app'];
    filters.clear();
    expect(filters.isActive).toBe(false);
  });

  it('matches exclude patterns with wildcards at either end', () => {
    expect(matchesExcludePattern('SYS', ['sys'])).toBe(true);
    expect(matchesExcludePattern('my_tmp_x', ['*tmp*'])).toBe(true);
    expect(matchesExcludePattern('x_tmp', ['tmp*'])).toBe(false);
  });
});
