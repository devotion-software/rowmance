import { describe, it, expect } from 'vitest';
import {
  callSql,
  createTemplate,
  definitionFromResult,
  dropSql,
  editScript,
  objectFamily,
  parseObjects,
  parseParams,
  viewEditScript,
  type DbObject,
} from './dbObjects';
import { splitStatements } from './sql';
import { defaultDialectInfo } from './dialect';
import type { DialectInfo } from '$lib/types';

const mysql: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '`',
  identifierClose: '`',
  identifierEscape: '``',
  backslashEscapes: true,
};
const pg: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '"',
  identifierClose: '"',
  identifierEscape: '""',
};
const mssql: DialectInfo = {
  ...defaultDialectInfo,
  identifierOpen: '[',
  identifierClose: ']',
  identifierEscape: ']]',
};

const obj = (o: Partial<DbObject>): DbObject => ({
  kind: 'procedure',
  name: 'p',
  table: null,
  detail: null,
  ident: null,
  ...o,
});

describe('dbObjects', () => {
  it('maps engine types to families', () => {
    expect(objectFamily('mariadb')).toBe('mysql');
    expect(objectFamily('sqlserver')).toBe('sqlserver');
    expect(objectFamily('duckdb')).toBeNull();
  });

  it('parses listed objects and skips unknown kinds', () => {
    const objs = parseObjects({
      rows: [
        ['trigger', 'trg', 'users', 'BEFORE INSERT', null],
        ['FUNCTION', 'f', null, 'int', '42'],
        ['view', 'v', null, null, null],
      ],
    });
    expect(objs).toEqual([
      { kind: 'trigger', name: 'trg', table: 'users', detail: 'BEFORE INSERT', ident: null },
      { kind: 'function', name: 'f', table: null, detail: 'int', ident: '42' },
    ]);
  });

  it('reads MySQL definitions by column name', () => {
    const def = definitionFromResult('mysql', {
      columns: [
        { name: 'Trigger' },
        { name: 'sql_mode' },
        { name: 'SQL Original Statement' },
      ] as never,
      rows: [['t', '', 'CREATE TRIGGER t ...']],
    });
    expect(def).toBe('CREATE TRIGGER t ...');
  });

  it('rebuilds MySQL triggers from information_schema', () => {
    const def = definitionFromResult('mysql', {
      columns: [
        { name: 'TRIGGER_NAME' },
        { name: 'ACTION_TIMING' },
        { name: 'EVENT_MANIPULATION' },
        { name: 'EVENT_OBJECT_TABLE' },
        { name: 'ACTION_STATEMENT' },
      ] as never,
      rows: [['t', 'BEFORE', 'INSERT', 'users', 'BEGIN SET NEW.x = 1; END']],
    });
    expect(def).toBe(
      'CREATE TRIGGER `t` BEFORE INSERT ON `users` FOR EACH ROW BEGIN SET NEW.x = 1; END',
    );
    expect(splitStatements(def + ';\nSELECT 1')).toHaveLength(2);
  });

  it('builds an edit script that runs as drop then create', () => {
    const def = 'CREATE TRIGGER `t` BEFORE INSERT ON `a` FOR EACH ROW BEGIN SET NEW.x = 1; END';
    const script = editScript('mysql', 'shop', obj({ kind: 'trigger', name: 't' }), def, mysql);
    expect(splitStatements(script)).toEqual(['DROP TRIGGER IF EXISTS `shop`.`t`', def]);
  });

  it('turns SQL Server definitions into CREATE OR ALTER', () => {
    const script = editScript(
      'sqlserver',
      'dbo',
      obj({}),
      '-- note\nCREATE PROCEDURE dbo.p AS SELECT 1',
      mssql,
    );
    expect(script).toContain('CREATE OR ALTER PROCEDURE dbo.p');
    expect(script.trim().endsWith('GO')).toBe(true);
  });

  it('drops Postgres routines with their argument list', () => {
    expect(
      dropSql('postgres', 'public', obj({ kind: 'function', name: 'f', detail: 'a integer' }), pg),
    ).toBe('DROP FUNCTION "public"."f"(a integer)');
    expect(
      dropSql('postgres', 'public', obj({ kind: 'trigger', name: 't', table: 'users' }), pg),
    ).toBe('DROP TRIGGER "t" ON "public"."users"');
  });

  it('calls a MySQL procedure with IN, OUT and INOUT parameters', () => {
    const params = parseParams({
      rows: [
        ['id', 'int', 'IN'],
        ['name', 'varchar(20)', 'IN'],
        ['total', 'int', 'OUT'],
        ['n', 'int', 'INOUT'],
      ],
    });
    const sql = callSql(
      'mysql',
      'shop',
      obj({}),
      params,
      [
        { value: '5', isNull: false },
        { value: "O'Brien", isNull: false },
        { value: '', isNull: true },
        { value: '2', isNull: false },
      ],
      mysql,
    );
    expect(sql).toBe(
      "SET @n = 2;\nCALL `shop`.`p`(5, 'O''Brien', @total, @n);\nSELECT @total, @n;",
    );
  });

  it('calls SQL Server procedures with named and output parameters', () => {
    const sql = callSql(
      'sqlserver',
      'dbo',
      obj({}),
      [
        { name: '@id', dataType: 'int', mode: 'IN' },
        { name: '@count', dataType: 'int', mode: 'INOUT' },
      ],
      [{ value: '3', isNull: false }],
      mssql,
    );
    expect(sql).toBe(
      'DECLARE @count_out int;\nEXEC [dbo].[p] @id = 3, @count = @count_out OUTPUT;\nSELECT @count_out AS [count];',
    );
  });

  it('calls functions with a SELECT', () => {
    expect(
      callSql(
        'postgres',
        'public',
        obj({ kind: 'function', name: 'f' }),
        [{ name: 'a', dataType: 'integer', mode: 'IN' }],
        [{ value: '1', isNull: false }],
        pg,
      ),
    ).toBe('SELECT * FROM "public"."f"(1);');
  });

  it('edits views with CREATE OR REPLACE / OR ALTER', () => {
    expect(
      viewEditScript(
        'mysql',
        'shop',
        'v',
        'CREATE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `v` AS select 1',
        mysql,
      ),
    ).toBe(
      'CREATE OR REPLACE ALGORITHM=UNDEFINED DEFINER=`root`@`%` SQL SECURITY DEFINER VIEW `v` AS select 1;\n',
    );
    expect(viewEditScript('sqlserver', 'dbo', 'v', 'CREATE VIEW dbo.v AS SELECT 1', mssql)).toBe(
      'CREATE OR ALTER VIEW dbo.v AS SELECT 1\nGO\n',
    );
    expect(viewEditScript('sqlite', 'main', 'v', 'CREATE VIEW v AS SELECT 1', pg)).toBe(
      'DROP VIEW IF EXISTS "v";\n\nCREATE VIEW v AS SELECT 1;\n',
    );
  });

  it('gives templates that split into whole statements', () => {
    const pgTrigger = createTemplate('postgres', 'trigger', 'public', pg, 'users');
    expect(splitStatements(pgTrigger)).toHaveLength(2);
    const myProc = createTemplate('mysql', 'procedure', 'shop', mysql, 'orders');
    expect(splitStatements(myProc)).toHaveLength(1);
    const msProc = createTemplate('sqlserver', 'procedure', 'dbo', mssql, 'orders');
    expect(splitStatements(msProc)).toHaveLength(1);
    const oraProc = createTemplate('oracle', 'procedure', 'HR', pg, 'EMP');
    expect(splitStatements(oraProc)).toHaveLength(1);
  });
});
