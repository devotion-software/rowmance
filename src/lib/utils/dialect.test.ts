import { describe, it, expect } from 'vitest';
import { defaultDialectInfo, formatSqlValue } from './dialect';

describe('formatSqlValue', () => {
  it('doubles single quotes', () => {
    expect(formatSqlValue("O'Brien", defaultDialectInfo)).toBe("'O''Brien'");
  });

  it('leaves backslashes alone where they are not escapes', () => {
    expect(formatSqlValue('App\\Models\\User', defaultDialectInfo)).toBe("'App\\Models\\User'");
  });

  it('escapes backslashes where they are escapes (MySQL/MariaDB)', () => {
    const mysql = { ...defaultDialectInfo, backslashEscapes: true };
    expect(formatSqlValue('App\\Models\\FasCore\\Division', mysql)).toBe(
      "'App\\\\Models\\\\FasCore\\\\Division'",
    );
    expect(formatSqlValue("it\\'s", mysql)).toBe("'it\\\\''s'");
  });

  it('formats NULL, numbers and booleans', () => {
    expect(formatSqlValue(null, defaultDialectInfo)).toBe('NULL');
    expect(formatSqlValue(42, defaultDialectInfo)).toBe('42');
    expect(formatSqlValue(true, defaultDialectInfo)).toBe('1');
  });
});
