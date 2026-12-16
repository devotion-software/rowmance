import { describe, it, expect } from 'vitest';
import { buildStarterQuery } from './starterQuery';
import { defaultDialectInfo } from './dialect';
import type { DialectInfo } from '$lib/types';

const postgres: DialectInfo = { ...defaultDialectInfo, displayName: 'PostgreSQL' };
const mysql: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '`',
  identifierClose: '`',
  identifierEscape: '``',
  displayName: 'MySQL',
};
const sqlite: DialectInfo = { ...defaultDialectInfo, usesSchema: false, displayName: 'SQLite' };
const sqlServer: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '[',
  identifierClose: ']',
  identifierEscape: ']]',
  selectTop: true,
  displayName: 'SQL Server',
};
const oracle: DialectInfo = { ...defaultDialectInfo, displayName: 'Oracle' };

describe('buildStarterQuery', () => {
  it('selects the first 100 rows with LIMIT', () => {
    expect(buildStarterQuery({ database: 'public', table: 'users', dialect: postgres })).toBe(
      'SELECT *\nFROM "public"."users"\nLIMIT 100;',
    );
  });

  it("uses the dialect's identifier quoting and escapes it", () => {
    expect(buildStarterQuery({ database: 'shop', table: 'odd`name', dialect: mysql })).toBe(
      'SELECT *\nFROM `shop`.`odd``name`\nLIMIT 100;',
    );
  });

  it('omits the schema for dialects without one', () => {
    expect(buildStarterQuery({ database: 'main', table: 'users', dialect: sqlite })).toBe(
      'SELECT *\nFROM "users"\nLIMIT 100;',
    );
  });

  it('uses SELECT TOP for SQL Server', () => {
    expect(buildStarterQuery({ database: 'dbo', table: 'users', dialect: sqlServer })).toBe(
      'SELECT TOP 100 *\nFROM [dbo].[users];',
    );
  });

  it('uses FETCH FIRST for Oracle', () => {
    expect(buildStarterQuery({ database: 'APP', table: 'USERS', dialect: oracle })).toBe(
      'SELECT *\nFROM "APP"."USERS"\nFETCH FIRST 100 ROWS ONLY;',
    );
  });

  it('honours a custom limit', () => {
    expect(
      buildStarterQuery({ database: 'public', table: 'users', dialect: postgres, limit: 5 }),
    ).toBe('SELECT *\nFROM "public"."users"\nLIMIT 5;');
  });

  it('adds a single condition as-is and skips blank ones', () => {
    expect(
      buildStarterQuery({
        database: 'public',
        table: 'users',
        dialect: postgres,
        conditions: ['  ', '"age" > 18 OR "admin" = TRUE'],
      }),
    ).toBe('SELECT *\nFROM "public"."users"\nWHERE "age" > 18 OR "admin" = TRUE\nLIMIT 100;');
  });

  it('parenthesises multiple conditions unless already wrapped', () => {
    expect(
      buildStarterQuery({
        database: 'public',
        table: 'users',
        dialect: postgres,
        conditions: ['"a" = 1 OR "b" = 2', '(CAST("name" AS TEXT) LIKE \'%x%\')', '(a) OR (b)'],
      }),
    ).toBe(
      'SELECT *\nFROM "public"."users"\n' +
        'WHERE ("a" = 1 OR "b" = 2)\n' +
        '  AND (CAST("name" AS TEXT) LIKE \'%x%\')\n' +
        '  AND ((a) OR (b))\n' +
        'LIMIT 100;',
    );
  });

  it('does not treat parentheses inside string literals as nesting', () => {
    expect(
      buildStarterQuery({
        database: 'public',
        table: 't',
        dialect: postgres,
        conditions: ['("a" = \')(\')', '"b" = 1'],
      }),
    ).toBe('SELECT *\nFROM "public"."t"\nWHERE ("a" = \')(\')\n  AND ("b" = 1)\nLIMIT 100;');
  });

  it('carries over the sort column and direction', () => {
    expect(
      buildStarterQuery({
        database: 'public',
        table: 'users',
        dialect: postgres,
        orderBy: { column: 'created at', direction: 'desc' },
      }),
    ).toBe('SELECT *\nFROM "public"."users"\nORDER BY "created at" DESC\nLIMIT 100;');
    expect(
      buildStarterQuery({
        database: 'dbo',
        table: 'users',
        dialect: sqlServer,
        conditions: ['[id] > 5'],
        orderBy: { column: 'id', direction: 'asc' },
      }),
    ).toBe('SELECT TOP 100 *\nFROM [dbo].[users]\nWHERE [id] > 5\nORDER BY [id] ASC;');
  });
});
