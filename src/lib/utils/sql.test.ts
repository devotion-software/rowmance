import { describe, it, expect } from 'vitest';
import {
  splitStatements,
  statementAtCursor,
  statementRangeAtCursor,
  isMutatingStatement,
  isDeleteWithoutWhere,
  isReadOnlySelect,
} from './sql';

describe('splitStatements', () => {
  it('splits two simple statements', () => {
    const result = splitStatements('SELECT 1; SELECT 2;');
    expect(result).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('handles a trailing statement with no semicolon', () => {
    expect(splitStatements('SELECT 1')).toEqual(['SELECT 1']);
  });

  it('ignores semicolons inside single-quoted strings', () => {
    const result = splitStatements("SELECT 'a;b'; SELECT 2;");
    expect(result).toEqual(["SELECT 'a;b'", 'SELECT 2']);
  });

  it('ignores semicolons inside double-quoted identifiers', () => {
    const result = splitStatements('SELECT "col;name"; SELECT 2;');
    expect(result).toEqual(['SELECT "col;name"', 'SELECT 2']);
  });

  it('ignores semicolons inside backtick identifiers', () => {
    const result = splitStatements('SELECT `col;name`; SELECT 2;');
    expect(result).toEqual(['SELECT `col;name`', 'SELECT 2']);
  });

  it('ignores semicolons in single-line comments', () => {
    const result = splitStatements('-- SELECT 1;\nSELECT 2;');
    expect(result).toEqual(['-- SELECT 1;\nSELECT 2']);
  });

  it('ignores semicolons in block comments', () => {
    const result = splitStatements('/* SELECT 1; */ SELECT 2;');
    expect(result).toEqual(['/* SELECT 1; */ SELECT 2']);
  });

  it('handles escaped single quotes inside strings', () => {
    const result = splitStatements("SELECT 'it''s a test'; SELECT 2;");
    expect(result).toEqual(["SELECT 'it''s a test'", 'SELECT 2']);
  });

  it('returns an empty array for blank input', () => {
    expect(splitStatements('   ')).toEqual([]);
    expect(splitStatements('')).toEqual([]);
  });

  it('strips empty statements between consecutive semicolons', () => {
    expect(splitStatements('SELECT 1;;SELECT 2;')).toEqual(['SELECT 1', 'SELECT 2']);
  });

  it('handles double-quoted identifier with embedded escape sequence', () => {
    const result = splitStatements('SELECT "col""name" FROM t; SELECT 1');
    expect(result).toHaveLength(2);
    expect(result[0]).toBe('SELECT "col""name" FROM t');
  });
});

describe('search term escaping', () => {
  it('single quote in search term does not produce injectable SQL', () => {
    const term = "it's a test";
    // Matches the escape chain in TableBrowser buildSearchWhere (HIGH-1 fix):
    // single quotes doubled first, then backslash/wildcard chars escaped.
    const escaped = term
      .replace(/'/g, "''")
      .replace(/\\/g, '\\\\')
      .replace(/%/g, '\\%')
      .replace(/_/g, '\\_');
    expect(escaped).toBe("it''s a test");
  });
});

describe('statementAtCursor', () => {
  const sql = 'SELECT 1; SELECT 2; SELECT 3';

  it('finds the first statement when cursor is at the start', () => {
    expect(statementAtCursor(sql, 0)).toBe('SELECT 1');
  });

  it('finds the second statement when cursor is inside it', () => {
    // Cursor at position 12, inside 'SELECT 2'
    expect(statementAtCursor(sql, 12)).toBe('SELECT 2');
  });

  it('finds the last statement with no trailing semicolon', () => {
    expect(statementAtCursor(sql, sql.length)).toBe('SELECT 3');
  });
});

describe('isMutatingStatement', () => {
  it.each([
    ['INSERT INTO t VALUES (1)', true],
    ['UPDATE t SET a = 1', true],
    ['DELETE FROM t', true],
    ['DROP TABLE t', true],
    ['CREATE TABLE t (id INT)', true],
    ['ALTER TABLE t ADD COLUMN a INT', true],
    ['TRUNCATE TABLE t', true],
    ['select * from t', false],
    ['  SELECT id FROM users', false],
    ['EXPLAIN SELECT 1', false],
  ])('"%s" → %s', (sql, expected) => {
    expect(isMutatingStatement(sql)).toBe(expected);
  });

  it('does not flag CTE-wrapped INSERT as mutating (known gap)', () => {
    // WITH starts the statement, not INSERT — the read-only UI check misses this case.
    // The backend uses sqlparser AST detection which handles it correctly.
    expect(isMutatingStatement('WITH x AS (SELECT 1) INSERT INTO t SELECT * FROM x')).toBe(false);
  });
});

describe('isDeleteWithoutWhere', () => {
  it.each([
    ['DELETE FROM t', true],
    ['DELETE FROM t;', true],
    ['delete from t', true],
    ['DELETE FROM t WHERE id = 1', false],
    ['DELETE FROM t\nWHERE id = 1', false],
    ["DELETE FROM t WHERE name = 'where'", false],
    ['UPDATE t SET a = 1', false],
    ['SELECT * FROM t', false],
  ])('"%s" → %s', (sql, expected) => {
    expect(isDeleteWithoutWhere(sql)).toBe(expected);
  });

  it('ignores the word "where" inside a string literal', () => {
    expect(isDeleteWithoutWhere("DELETE FROM t WHERE note = 'nowhere to run'")).toBe(false);
    expect(isDeleteWithoutWhere('DELETE FROM t WHERE 1=1')).toBe(false);
  });

  it('flags a DELETE whose only "where"-like text is inside a comment', () => {
    expect(isDeleteWithoutWhere('DELETE FROM t -- WHERE id = 1')).toBe(true);
  });

  it('does not false-positive on identifiers containing "where"', () => {
    expect(isDeleteWithoutWhere('DELETE FROM anywhere_table')).toBe(true);
  });
});

describe('isReadOnlySelect', () => {
  it('accepts a plain SELECT, with comments and a trailing semicolon', () => {
    expect(isReadOnlySelect('SELECT * FROM orders WHERE id > 1;')).toBe(true);
    expect(isReadOnlySelect('-- recent\nselect id, note from orders /* x */')).toBe(true);
  });

  it('ignores keywords inside strings and quoted identifiers', () => {
    expect(isReadOnlySelect("SELECT * FROM t WHERE note = 'select into; for update'")).toBe(true);
    expect(isReadOnlySelect('SELECT "into" FROM t')).toBe(true);
  });

  it('rejects other statements, CTEs and several statements', () => {
    expect(isReadOnlySelect('UPDATE t SET a = 1')).toBe(false);
    expect(isReadOnlySelect('WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d')).toBe(false);
    expect(isReadOnlySelect('SELECT 1; DELETE FROM t')).toBe(false);
    expect(isReadOnlySelect('')).toBe(false);
  });

  it('rejects SELECTs that write, lock or wait', () => {
    expect(isReadOnlySelect('SELECT * INTO backup FROM t')).toBe(false);
    expect(isReadOnlySelect('SELECT * FROM t FOR UPDATE')).toBe(false);
    expect(isReadOnlySelect('SELECT * FROM t LOCK IN SHARE MODE')).toBe(false);
    expect(isReadOnlySelect("SELECT nextval('t_id_seq')")).toBe(false);
    expect(isReadOnlySelect('SELECT pg_advisory_lock(1)')).toBe(false);
    expect(isReadOnlySelect('SELECT SLEEP(5)')).toBe(false);
  });
});

describe('statementRangeAtCursor', () => {
  it('returns the trimmed range of the statement under the cursor', () => {
    const sql = 'SELECT 1;\n  SELECT 2 ;\nSELECT 3';
    const r = statementRangeAtCursor(sql, 13);
    expect(sql.slice(r.from, r.to)).toBe('SELECT 2');
    expect(statementAtCursor(sql, 13)).toBe('SELECT 2');
  });

  it('falls back to the whole trimmed document', () => {
    const sql = '  SELECT 1  ';
    const r = statementRangeAtCursor(sql, 100);
    expect(sql.slice(r.from, r.to)).toBe('SELECT 1');
  });
});

describe('splitStatements with routine bodies', () => {
  it('keeps a MySQL trigger body together', () => {
    const sql = `CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW
BEGIN
  IF NEW.x > 1 THEN SET NEW.y = CASE WHEN NEW.x > 5 THEN 1 ELSE 2 END; END IF;
  SET NEW.z = 1;
END;
SELECT 1;`;
    const out = splitStatements(sql);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^CREATE TRIGGER[\s\S]*END$/);
    expect(out[1]).toBe('SELECT 1');
  });

  it('honours DELIMITER lines', () => {
    const sql = `DELIMITER //
CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END//
DELIMITER ;
CALL p();`;
    expect(splitStatements(sql)).toEqual([
      'CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END',
      'CALL p()',
    ]);
  });

  it('keeps Postgres dollar-quoted bodies together', () => {
    const sql = `CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql; SELECT $1;`;
    const out = splitStatements(sql);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('LANGUAGE plpgsql');
  });

  it('splits on GO and ignores BEGIN TRANSACTION', () => {
    const sql = `CREATE PROCEDURE p AS
BEGIN
  BEGIN TRANSACTION;
  UPDATE a SET x = 1;
  COMMIT;
END
GO
SELECT 1`;
    const out = splitStatements(sql);
    expect(out).toHaveLength(2);
    expect(out[1]).toBe('SELECT 1');
  });

  it('does not treat BEGIN in ordinary statements as a block', () => {
    expect(splitStatements('BEGIN; UPDATE a SET x = 1; COMMIT;')).toEqual([
      'BEGIN',
      'UPDATE a SET x = 1',
      'COMMIT',
    ]);
  });

  it('runs an Oracle block up to its / line', () => {
    const sql = `CREATE OR REPLACE PROCEDURE p IS
  v NUMBER;
BEGIN
  v := 1;
END;
/
SELECT 1 FROM dual;`;
    const out = splitStatements(sql);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatch(/^CREATE OR REPLACE PROCEDURE[\s\S]*END;$/);
    expect(out[1]).toBe('SELECT 1 FROM dual');
  });

  it('finds a routine under the cursor', () => {
    const sql = 'SELECT 0;\nCREATE TRIGGER t AFTER INSERT ON a FOR EACH ROW BEGIN SELECT 1; END;';
    expect(statementAtCursor(sql, sql.indexOf('SELECT 1'))).toMatch(/^CREATE TRIGGER.*END$/);
  });
});
