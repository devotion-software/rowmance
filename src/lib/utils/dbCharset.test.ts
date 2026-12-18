import { describe, it, expect } from 'vitest';
import {
  alterDatabaseSql,
  charsetSupport,
  collationsFor,
  createDatabaseSql,
  currentSettingsSql,
  parseSettings,
  validSettings,
} from './dbCharset';
import { defaultDialectInfo } from './dialect';
import type { DialectInfo } from '$lib/types';

const mysql: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '`',
  identifierClose: '`',
  identifierEscape: '``',
};
const mssql: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '[',
  identifierClose: ']',
  identifierEscape: ']]',
};

describe('dbCharset', () => {
  it('knows which engines have charsets and collations', () => {
    expect(charsetSupport('mysql')).toEqual({ charset: true, collation: true });
    expect(charsetSupport('sqlserver')).toEqual({ charset: false, collation: true });
    expect(charsetSupport('postgres')).toBeNull();
  });

  it('builds CREATE DATABASE with and without choices', () => {
    expect(createDatabaseSql('mysql', 'shop', { charset: null, collation: null }, mysql)).toBe(
      'CREATE DATABASE `shop`',
    );
    expect(
      createDatabaseSql(
        'mysql',
        'shop',
        { charset: 'utf8mb4', collation: 'utf8mb4_unicode_ci' },
        mysql,
      ),
    ).toBe('CREATE DATABASE `shop` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    expect(
      createDatabaseSql(
        'sqlserver',
        'shop',
        { charset: 'x', collation: 'Latin1_General_CI_AS' },
        mssql,
      ),
    ).toBe('CREATE DATABASE [shop] COLLATE Latin1_General_CI_AS');
  });

  it('builds ALTER DATABASE only when something changes', () => {
    expect(alterDatabaseSql('mysql', 'shop', { charset: null, collation: null }, mysql)).toBeNull();
    expect(alterDatabaseSql('mysql', 'shop', { charset: 'latin1', collation: null }, mysql)).toBe(
      'ALTER DATABASE `shop` CHARACTER SET latin1',
    );
  });

  it('reads settings and escapes the database name', () => {
    expect(currentSettingsSql('mysql', "o'k")).toContain("SCHEMA_NAME = 'o''k'");
    expect(parseSettings({ rows: [['utf8mb4', 'utf8mb4_bin']] })).toEqual({
      charset: 'utf8mb4',
      collation: 'utf8mb4_bin',
    });
    expect(parseSettings({ rows: [] })).toEqual({ charset: null, collation: null });
  });

  it('rejects names that are not plain identifiers', () => {
    expect(validSettings({ charset: 'utf8mb4', collation: 'utf8mb4_bin' })).toBe(true);
    expect(validSettings({ charset: 'utf8; DROP', collation: null })).toBe(false);
  });

  it('filters collations by charset', () => {
    const all = [
      { name: 'a_bin', charset: 'a', description: '' },
      { name: 'b_bin', charset: 'b', description: '' },
    ];
    expect(collationsFor(all, 'b').map((c) => c.name)).toEqual(['b_bin']);
    expect(collationsFor(all, null)).toHaveLength(2);
  });
});
