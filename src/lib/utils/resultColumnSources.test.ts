import { describe, it, expect } from 'vitest';
import { resultColumnSources } from './resultColumnSources';

const obj = (m: Map<string, unknown>) => Object.fromEntries(m);

describe('resultColumnSources', () => {
  it('maps SELECT * over a single table', () => {
    expect(obj(resultColumnSources('SELECT * FROM orders', ['id', 'user_id']))).toEqual({
      id: { database: null, table: 'orders', column: 'id' },
      user_id: { database: null, table: 'orders', column: 'user_id' },
    });
  });

  it('keeps the database of a qualified table', () => {
    const s = resultColumnSources('select user_id from `shop`.`orders` o where o.id > 1', [
      'user_id',
    ]);
    expect(s.get('user_id')).toEqual({ database: 'shop', table: 'orders', column: 'user_id' });
  });

  it('maps aliased columns across joins', () => {
    const s = resultColumnSources(
      'SELECT o.id, o.user_id AS buyer, u.name FROM orders o JOIN users AS u ON u.id = o.user_id',
      ['id', 'buyer', 'name'],
    );
    expect(obj(s)).toEqual({
      id: { database: null, table: 'orders', column: 'id' },
      buyer: { database: null, table: 'orders', column: 'user_id' },
      name: { database: null, table: 'users', column: 'name' },
    });
  });

  it('skips unqualified columns and * when several tables are joined', () => {
    const s = resultColumnSources('SELECT *, name FROM orders o LEFT JOIN users u ON 1=1', [
      'id',
      'name',
    ]);
    expect(s.size).toBe(0);
  });

  it('skips expressions, duplicates, unions and subqueries', () => {
    expect(resultColumnSources('SELECT COUNT(*) AS n FROM orders', ['n']).size).toBe(0);
    expect(
      resultColumnSources('SELECT o.id, u.id FROM orders o JOIN users u', ['id', 'id']).size,
    ).toBe(0);
    expect(resultColumnSources('SELECT id FROM a UNION SELECT id FROM b', ['id']).size).toBe(0);
    expect(resultColumnSources('SELECT id FROM (SELECT id FROM a) x', ['id']).size).toBe(0);
    expect(resultColumnSources('UPDATE a SET b = 1', []).size).toBe(0);
  });
});
