import { describe, it, expect } from 'vitest';
import { queryTables } from './queryTables';

const names = (sql: string) =>
  queryTables(sql).map((t) => (t.qualifier ? `${t.qualifier}.${t.table}` : t.table));

describe('queryTables', () => {
  it('finds a single FROM table', () => {
    expect(names('SELECT * FROM users WHERE id = 1')).toEqual(['users']);
  });

  it('finds joins and qualified names', () => {
    expect(
      names('SELECT * FROM shop.orders o JOIN `customers` AS c ON c.id = o.customer_id'),
    ).toEqual(['shop.orders', 'customers']);
  });

  it('finds comma-separated FROM lists with aliases', () => {
    expect(names('select * from a x, b as y, "c" where 1')).toEqual(['a', 'b', 'c']);
  });

  it('finds tables in subqueries', () => {
    expect(names('SELECT * FROM (SELECT id FROM inner_t) s JOIN outer_t ON 1')).toEqual([
      'inner_t',
      'outer_t',
    ]);
  });

  it('finds UPDATE, INSERT INTO and DELETE FROM targets', () => {
    expect(names('UPDATE users SET name = 1')).toEqual(['users']);
    expect(names('INSERT INTO logs (a) VALUES (1)')).toEqual(['logs']);
    expect(names('DELETE FROM sessions WHERE 1')).toEqual(['sessions']);
  });

  it('takes the last two parts of a three-part name', () => {
    expect(queryTables('SELECT * FROM db.dbo.users')).toEqual([
      { qualifier: 'dbo', table: 'users' },
    ]);
  });

  it('ignores names in strings and comments', () => {
    expect(names("SELECT 'from fake' FROM real_t -- from other\n/* join x */")).toEqual(['real_t']);
  });

  it('de-duplicates', () => {
    expect(names('SELECT * FROM a JOIN a ON 1')).toEqual(['a']);
  });

  it('handles incomplete statements while typing', () => {
    expect(names('SELECT * FROM ')).toEqual([]);
    expect(names('SELECT * FROM users u JOIN')).toEqual(['users']);
  });
});
