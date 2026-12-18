/**
 * Triggers, events, functions and procedures: listing them, reading their
 * definitions, and the SQL to edit, drop, call or create them. Everything is
 * plain catalog SQL run through the normal query command, per engine family.
 *
 * `schema` is the namespace the connection tree shows tables under: the
 * database for MySQL/MariaDB and SQLite, the schema for PostgreSQL, SQL Server
 * and Oracle (SQL Server's instance database is passed to the query as usual).
 */
import type { DialectInfo, QueryResult } from '$lib/types';
import { formatSqlValue, qi } from '$lib/utils/dialect';

export type DbObjectKind = 'trigger' | 'event' | 'function' | 'procedure';

export interface DbObject {
  kind: DbObjectKind;
  name: string;
  /** The table a trigger belongs to. */
  table: string | null;
  /** Short description: trigger timing, event schedule, function arguments… */
  detail: string | null;
  /** Engine-specific id (Postgres oid, SQL Server object_id), when needed. */
  ident: string | null;
}

export interface RoutineParam {
  name: string;
  dataType: string;
  /** IN, OUT or INOUT. */
  mode: string;
}

export type ObjectFamily = 'mysql' | 'postgres' | 'sqlite' | 'sqlserver' | 'oracle';

export function objectFamily(dbType: string | undefined): ObjectFamily | null {
  switch (dbType) {
    case 'mysql':
    case 'mariadb':
      return 'mysql';
    case 'postgres':
      return 'postgres';
    case 'sqlite':
      return 'sqlite';
    case 'sqlserver':
      return 'sqlserver';
    case 'oracle':
      return 'oracle';
    default:
      return null;
  }
}

/** The object kinds each engine family has, in the order the tree shows them. */
export const OBJECT_KINDS: Record<ObjectFamily, DbObjectKind[]> = {
  mysql: ['function', 'procedure', 'trigger', 'event'],
  postgres: ['function', 'procedure', 'trigger'],
  sqlite: ['trigger'],
  sqlserver: ['function', 'procedure', 'trigger'],
  oracle: ['function', 'procedure', 'trigger'],
};

export const KIND_LABELS: Record<DbObjectKind, { one: string; many: string }> = {
  trigger: { one: 'Trigger', many: 'Triggers' },
  event: { one: 'Event', many: 'Events' },
  function: { one: 'Function', many: 'Functions' },
  procedure: { one: 'Procedure', many: 'Procedures' },
};

/** A string literal; MySQL also escapes backslashes. */
function lit(value: string, family: ObjectFamily): string {
  const escaped = value.replace(/'/g, "''");
  return `'${family === 'mysql' ? escaped.replace(/\\/g, '\\\\') : escaped}'`;
}

// ── Listing ──────────────────────────────────────────────────────────────────

/** SQL listing every object, as columns kind, name, tbl, detail, ident. */
export function listObjectsSql(family: ObjectFamily, schema: string): string {
  const s = lit(schema, family);
  switch (family) {
    case 'mysql':
      return `SELECT CAST('trigger' AS CHAR) AS kind, CAST(TRIGGER_NAME AS CHAR) AS name,
  CAST(EVENT_OBJECT_TABLE AS CHAR) AS tbl,
  CAST(CONCAT(ACTION_TIMING, ' ', EVENT_MANIPULATION) AS CHAR) AS detail, CAST(NULL AS CHAR) AS ident
FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ${s}
UNION ALL
SELECT CAST('event' AS CHAR), CAST(EVENT_NAME AS CHAR), CAST(NULL AS CHAR),
  CAST(CASE WHEN EVENT_TYPE = 'RECURRING' THEN CONCAT('Every ', INTERVAL_VALUE, ' ', LOWER(INTERVAL_FIELD))
    ELSE CONCAT('At ', EXECUTE_AT) END AS CHAR), CAST(NULL AS CHAR)
FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ${s}
UNION ALL
SELECT CAST(LOWER(ROUTINE_TYPE) AS CHAR), CAST(ROUTINE_NAME AS CHAR), CAST(NULL AS CHAR),
  CAST(DTD_IDENTIFIER AS CHAR), CAST(NULL AS CHAR)
FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ${s}
ORDER BY 1, 2`;
    case 'postgres':
      return `SELECT 'trigger' AS kind, t.tgname::text AS name, c.relname::text AS tbl,
  NULL::text AS detail, t.oid::text AS ident
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE NOT t.tgisinternal AND n.nspname = ${s}
UNION ALL
SELECT CASE p.prokind WHEN 'p' THEN 'procedure' ELSE 'function' END, p.proname::text, NULL,
  pg_get_function_identity_arguments(p.oid), p.oid::text
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = ${s} AND p.prokind IN ('f', 'p')
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
ORDER BY 1, 2`;
    case 'sqlite': {
      const master =
        schema && schema !== 'main'
          ? `"${schema.replace(/"/g, '""')}".sqlite_master`
          : 'sqlite_master';
      return `SELECT 'trigger' AS kind, name, tbl_name AS tbl, NULL AS detail, NULL AS ident
FROM ${master} WHERE type = 'trigger' ORDER BY name`;
    }
    case 'sqlserver':
      return `SELECT 'trigger' AS kind, tr.name AS name, o.name AS tbl,
  CASE WHEN tr.is_instead_of_trigger = 1 THEN 'INSTEAD OF' ELSE 'AFTER' END AS detail,
  CAST(tr.object_id AS varchar(20)) AS ident
FROM sys.triggers tr
JOIN sys.objects o ON o.object_id = tr.parent_id
WHERE tr.parent_class = 1 AND SCHEMA_NAME(o.schema_id) = ${s}
UNION ALL
SELECT CASE WHEN o.type IN ('P', 'PC') THEN 'procedure' ELSE 'function' END, o.name, NULL,
  CASE WHEN o.type IN ('FN', 'FS') THEN 'scalar' WHEN o.type IN ('IF', 'TF', 'FT') THEN 'table' END,
  CAST(o.object_id AS varchar(20))
FROM sys.objects o
WHERE o.type IN ('P', 'PC', 'FN', 'FS', 'IF', 'TF', 'FT') AND o.is_ms_shipped = 0
  AND SCHEMA_NAME(o.schema_id) = ${s}
ORDER BY 1, 2`;
    case 'oracle':
      return `SELECT 'trigger' AS kind, trigger_name AS name, table_name AS tbl,
  trigger_type AS detail, NULL AS ident
FROM all_triggers WHERE owner = ${s}
UNION ALL
SELECT LOWER(object_type), object_name, NULL, NULL, NULL
FROM all_objects WHERE owner = ${s} AND object_type IN ('FUNCTION', 'PROCEDURE')
ORDER BY 1, 2`;
  }
}

const KINDS = new Set<string>(['trigger', 'event', 'function', 'procedure']);

function cell(row: (string | number | boolean | null)[], i: number): string | null {
  const v = row[i];
  return v === null || v === undefined || v === '' ? null : String(v);
}

/** Turn the rows of `listObjectsSql` into objects. */
export function parseObjects(result: Pick<QueryResult, 'rows'>): DbObject[] {
  const out: DbObject[] = [];
  for (const row of result.rows) {
    const kind = String(row[0] ?? '').toLowerCase();
    const name = cell(row, 1);
    if (!KINDS.has(kind) || !name) continue;
    out.push({
      kind: kind as DbObjectKind,
      name,
      table: cell(row, 2),
      detail: cell(row, 3),
      ident: cell(row, 4),
    });
  }
  return out;
}

// ── Definitions ──────────────────────────────────────────────────────────────

function mysqlKeyword(kind: DbObjectKind): string {
  return kind.toUpperCase();
}

/** A qualified reference to an object. */
export function objectRef(
  family: ObjectFamily,
  schema: string,
  name: string,
  d: DialectInfo,
): string {
  if (family === 'sqlite' || !schema) return qi(name, d);
  return `${qi(schema, d)}.${qi(name, d)}`;
}

/** SQL whose result holds the object's definition (see `definitionFromResult`). */
export function definitionSql(
  family: ObjectFamily,
  schema: string,
  obj: DbObject,
  d: DialectInfo,
): string {
  switch (family) {
    case 'mysql':
      // SHOW CREATE TRIGGER can't run as a prepared statement, so rebuild it.
      if (obj.kind === 'trigger') {
        return `SELECT TRIGGER_NAME, ACTION_TIMING, EVENT_MANIPULATION, EVENT_OBJECT_TABLE, ACTION_STATEMENT
FROM information_schema.TRIGGERS
WHERE TRIGGER_SCHEMA = ${lit(schema, family)} AND TRIGGER_NAME = ${lit(obj.name, family)}`;
      }
      return `SHOW CREATE ${mysqlKeyword(obj.kind)} ${objectRef(family, schema, obj.name, d)}`;
    case 'postgres':
      return obj.kind === 'trigger'
        ? `SELECT pg_get_triggerdef(${Number(obj.ident)}, true)`
        : `SELECT pg_get_functiondef(${Number(obj.ident)})`;
    case 'sqlite': {
      const master =
        schema && schema !== 'main' ? `${qi(schema, d)}.sqlite_master` : 'sqlite_master';
      return `SELECT sql FROM ${master} WHERE type = 'trigger' AND name = ${lit(obj.name, family)}`;
    }
    case 'sqlserver':
      return `SELECT OBJECT_DEFINITION(${Number(obj.ident)})`;
    case 'oracle':
      return `SELECT text FROM all_source WHERE owner = ${lit(schema, family)} AND name = ${lit(obj.name, family)} AND type = ${lit(obj.kind.toUpperCase(), family)} ORDER BY line`;
  }
}

/** The definition text out of the result of `definitionSql`. */
export function definitionFromResult(
  family: ObjectFamily,
  result: Pick<QueryResult, 'rows' | 'columns'>,
): string {
  if (result.rows.length === 0) return '';
  if (family === 'mysql') {
    if (result.columns.some((c) => /^ACTION_STATEMENT$/i.test(c.name))) {
      const [name, timing, event, table, body] = result.rows[0].map((v) => String(v ?? ''));
      const q = (id: string) => `\`${id.replace(/`/g, '``')}\``;
      return `CREATE TRIGGER ${q(name)} ${timing} ${event} ON ${q(table)} FOR EACH ROW ${body}`;
    }
    const idx = result.columns.findIndex((c) =>
      /^(SQL Original Statement|Create (Event|Procedure|Function))$/i.test(c.name),
    );
    return String(result.rows[0][idx >= 0 ? idx : 2] ?? '');
  }
  if (family === 'oracle') {
    // all_source holds the body without CREATE, one row per line.
    const body = result.rows.map((r) => String(r[0] ?? '')).join('');
    return `CREATE OR REPLACE ${body.trimEnd()}`;
  }
  return String(result.rows[0][0] ?? '');
}

/**
 * A script that replaces the object with the edited definition: the
 * definition as CREATE OR REPLACE / CREATE OR ALTER where the engine allows,
 * otherwise a DROP followed by the CREATE.
 */
export function editScript(
  family: ObjectFamily,
  schema: string,
  obj: DbObject,
  definition: string,
  d: DialectInfo,
): string {
  const def = definition.trim().replace(/;\s*$/, '');
  switch (family) {
    case 'mysql':
      return `DROP ${mysqlKeyword(obj.kind)} IF EXISTS ${objectRef(family, schema, obj.name, d)};\n\n${def};\n`;
    case 'postgres':
      if (obj.kind === 'trigger') {
        return `DROP TRIGGER IF EXISTS ${qi(obj.name, d)} ON ${objectRef(family, schema, obj.table ?? '', d)};\n\n${def};\n`;
      }
      // pg_get_functiondef already says CREATE OR REPLACE.
      return `${def};\n`;
    case 'sqlite':
      return `DROP TRIGGER IF EXISTS ${qi(obj.name, d)};\n\n${def};\n`;
    case 'sqlserver':
      return `${def.replace(/\bCREATE\s+(PROC(?:EDURE)?|FUNCTION|TRIGGER)\b/i, 'CREATE OR ALTER $1')}\nGO\n`;
    case 'oracle':
      return `${definition.trim()}\n/\n`;
  }
}

/** SQL that drops the object. */
export function dropSql(
  family: ObjectFamily,
  schema: string,
  obj: DbObject,
  d: DialectInfo,
): string {
  const ref = objectRef(family, schema, obj.name, d);
  if (family === 'postgres') {
    if (obj.kind === 'trigger') {
      return `DROP TRIGGER ${qi(obj.name, d)} ON ${objectRef(family, schema, obj.table ?? '', d)}`;
    }
    return `DROP ${obj.kind.toUpperCase()} ${ref}(${obj.detail ?? ''})`;
  }
  if (family === 'sqlite') return `DROP TRIGGER ${qi(obj.name, d)}`;
  return `DROP ${obj.kind.toUpperCase()} ${ref}`;
}

// ── Calling ──────────────────────────────────────────────────────────────────

/** SQL listing a routine's parameters as name, data type, mode; null if unknown. */
export function routineParamsSql(
  family: ObjectFamily,
  schema: string,
  obj: DbObject,
): string | null {
  switch (family) {
    case 'mysql':
      return `SELECT CAST(PARAMETER_NAME AS CHAR), CAST(DTD_IDENTIFIER AS CHAR), CAST(PARAMETER_MODE AS CHAR)
FROM information_schema.PARAMETERS
WHERE SPECIFIC_SCHEMA = ${lit(schema, family)} AND SPECIFIC_NAME = ${lit(obj.name, family)}
  AND ROUTINE_TYPE = ${lit(obj.kind.toUpperCase(), family)} AND ORDINAL_POSITION > 0
ORDER BY ORDINAL_POSITION`;
    case 'postgres':
      return `SELECT parameter_name, data_type, parameter_mode
FROM information_schema.parameters
WHERE specific_schema = ${lit(schema, family)} AND specific_name = ${lit(`${obj.name}_${obj.ident}`, family)}
ORDER BY ordinal_position`;
    case 'sqlserver':
      return `SELECT p.name, TYPE_NAME(p.user_type_id), CASE WHEN p.is_output = 1 THEN 'INOUT' ELSE 'IN' END
FROM sys.parameters p WHERE p.object_id = ${Number(obj.ident)} AND p.parameter_id > 0
ORDER BY p.parameter_id`;
    case 'oracle':
      return `SELECT argument_name, data_type, in_out FROM all_arguments
WHERE owner = ${lit(schema, family)} AND object_name = ${lit(obj.name, family)}
  AND package_name IS NULL AND argument_name IS NOT NULL
ORDER BY position`;
    case 'sqlite':
      return null;
  }
}

export function parseParams(result: Pick<QueryResult, 'rows'>): RoutineParam[] {
  return result.rows.map((r, i) => ({
    name: cell(r, 0) ?? `arg${i + 1}`,
    dataType: cell(r, 1) ?? '',
    mode: (cell(r, 2) ?? 'IN').toUpperCase().replace(/\s+/g, ''),
  }));
}

/** A value typed into the call form: SQL text, or NULL. */
export interface CallArg {
  value: string;
  isNull: boolean;
  /** Send `value` as written (an expression or a session variable). */
  raw?: boolean;
}

function argSql(arg: CallArg | undefined, d: DialectInfo): string {
  if (!arg || arg.isNull) return 'NULL';
  if (arg.raw) return arg.value;
  const v = arg.value.trim();
  return /^-?\d+(\.\d+)?$/.test(v) ? v : formatSqlValue(arg.value, d);
}

/**
 * SQL that calls a routine with the given arguments, one per parameter. OUT
 * parameters get a session variable (MySQL), an output variable (SQL Server)
 * or NULL (Postgres procedures).
 */
export function callSql(
  family: ObjectFamily,
  schema: string,
  obj: DbObject,
  params: RoutineParam[],
  args: CallArg[],
  d: DialectInfo,
): string {
  const ref = objectRef(family, schema, obj.name, d);
  const isOut = (p: RoutineParam) => p.mode === 'OUT' || p.mode === 'INOUT' || p.mode === 'IN/OUT';

  if (family === 'sqlserver') {
    if (obj.kind === 'function') {
      const list = params.map((_, i) => argSql(args[i], d)).join(', ');
      return obj.detail === 'table' ? `SELECT * FROM ${ref}(${list})` : `SELECT ${ref}(${list})`;
    }
    const outs = params.filter(isOut);
    const declares = outs
      .map((p) => `DECLARE ${p.name}_out ${p.dataType || 'sql_variant'};`)
      .join('\n');
    const list = params
      .map((p, i) =>
        isOut(p) ? `${p.name} = ${p.name}_out OUTPUT` : `${p.name} = ${argSql(args[i], d)}`,
      )
      .join(', ');
    const select = outs.length
      ? `\nSELECT ${outs.map((p) => `${p.name}_out AS ${qi(p.name.replace(/^@/, ''), d)}`).join(', ')};`
      : '';
    return `${declares ? declares + '\n' : ''}EXEC ${ref}${list ? ' ' + list : ''};${select}`;
  }

  if (family === 'mysql' && obj.kind === 'procedure') {
    const outs: string[] = [];
    const sets: string[] = [];
    const list = params.map((p, i) => {
      if (!isOut(p)) return argSql(args[i], d);
      const v = `@${p.name}`;
      outs.push(v);
      if (p.mode === 'INOUT') sets.push(`SET ${v} = ${argSql(args[i], d)};`);
      return v;
    });
    const call = `CALL ${ref}(${list.join(', ')});`;
    return [...sets, call, ...(outs.length ? [`SELECT ${outs.join(', ')};`] : [])].join('\n');
  }

  const inParams = obj.kind === 'function' ? params.filter((p) => p.mode !== 'OUT') : params;
  const list = inParams
    .map((p) => {
      const i = params.indexOf(p);
      return family === 'postgres' && p.mode === 'OUT' ? 'NULL' : argSql(args[i], d);
    })
    .join(', ');
  if (obj.kind === 'procedure') {
    return family === 'oracle' ? `BEGIN\n  ${ref}(${list});\nEND;\n/` : `CALL ${ref}(${list});`;
  }
  if (family === 'oracle') return `SELECT ${ref}(${list}) FROM dual;`;
  if (family === 'postgres') return `SELECT * FROM ${ref}(${list});`;
  return `SELECT ${ref}(${list});`;
}

// ── New-object templates ─────────────────────────────────────────────────────

/** A starting script for a new object, for the query editor. */
export function createTemplate(
  family: ObjectFamily,
  kind: DbObjectKind | 'view',
  schema: string,
  d: DialectInfo,
  table?: string,
): string {
  const ref = (name: string) => objectRef(family, schema, name, d);
  const tbl = ref(table ?? 'my_table');
  if (kind === 'view') {
    const create =
      family === 'sqlite'
        ? 'CREATE VIEW'
        : family === 'sqlserver'
          ? 'CREATE OR ALTER VIEW'
          : 'CREATE OR REPLACE VIEW';
    return `${create} ${ref('my_view')} AS\nSELECT *\nFROM ${tbl};\n`;
  }
  switch (family) {
    case 'mysql':
      if (kind === 'trigger') {
        return `CREATE TRIGGER ${ref('my_trigger')}\nBEFORE INSERT ON ${tbl}\nFOR EACH ROW\nBEGIN\n  -- e.g. SET NEW.created_at = NOW();\nEND;\n`;
      }
      if (kind === 'event') {
        return `CREATE EVENT ${ref('my_event')}\nON SCHEDULE EVERY 1 DAY\nSTARTS CURRENT_TIMESTAMP\nDO\nBEGIN\n  -- e.g. DELETE FROM ${tbl} WHERE created_at < NOW() - INTERVAL 30 DAY;\nEND;\n`;
      }
      if (kind === 'function') {
        return `CREATE FUNCTION ${ref('my_function')}(a INT, b INT)\nRETURNS INT\nDETERMINISTIC\nBEGIN\n  RETURN a + b;\nEND;\n`;
      }
      return `CREATE PROCEDURE ${ref('my_procedure')}(IN p_id INT, OUT p_count INT)\nBEGIN\n  SELECT COUNT(*) INTO p_count FROM ${tbl} WHERE id = p_id;\nEND;\n`;
    case 'postgres':
      if (kind === 'trigger') {
        return `CREATE OR REPLACE FUNCTION ${ref('my_trigger_fn')}() RETURNS trigger AS $$\nBEGIN\n  -- e.g. NEW.updated_at := now();\n  RETURN NEW;\nEND;\n$$ LANGUAGE plpgsql;\n\nCREATE TRIGGER ${qi('my_trigger', d)}\nBEFORE INSERT OR UPDATE ON ${tbl}\nFOR EACH ROW EXECUTE FUNCTION ${ref('my_trigger_fn')}();\n`;
      }
      if (kind === 'function') {
        return `CREATE OR REPLACE FUNCTION ${ref('my_function')}(a integer, b integer)\nRETURNS integer AS $$\nBEGIN\n  RETURN a + b;\nEND;\n$$ LANGUAGE plpgsql;\n`;
      }
      return `CREATE OR REPLACE PROCEDURE ${ref('my_procedure')}(p_id integer)\nAS $$\nBEGIN\n  UPDATE ${tbl} SET updated_at = now() WHERE id = p_id;\nEND;\n$$ LANGUAGE plpgsql;\n`;
    case 'sqlite':
      return `CREATE TRIGGER ${qi('my_trigger', d)}\nAFTER INSERT ON ${tbl}\nFOR EACH ROW\nBEGIN\n  -- e.g. UPDATE ${tbl} SET updated_at = CURRENT_TIMESTAMP WHERE rowid = NEW.rowid;\nEND;\n`;
    case 'sqlserver':
      if (kind === 'trigger') {
        return `CREATE OR ALTER TRIGGER ${ref('my_trigger')}\nON ${tbl}\nAFTER INSERT, UPDATE\nAS\nBEGIN\n  SET NOCOUNT ON;\n  -- inserted and deleted hold the changed rows\nEND\nGO\n`;
      }
      if (kind === 'function') {
        return `CREATE OR ALTER FUNCTION ${ref('my_function')}(@a INT, @b INT)\nRETURNS INT\nAS\nBEGIN\n  RETURN @a + @b;\nEND\nGO\n`;
      }
      return `CREATE OR ALTER PROCEDURE ${ref('my_procedure')}\n  @id INT,\n  @count INT OUTPUT\nAS\nBEGIN\n  SET NOCOUNT ON;\n  SELECT @count = COUNT(*) FROM ${tbl} WHERE id = @id;\nEND\nGO\n`;
    case 'oracle':
      if (kind === 'trigger') {
        return `CREATE OR REPLACE TRIGGER ${ref('my_trigger')}\nBEFORE INSERT ON ${tbl}\nFOR EACH ROW\nBEGIN\n  -- e.g. :NEW.created_at := SYSDATE;\n  NULL;\nEND;\n/\n`;
      }
      if (kind === 'function') {
        return `CREATE OR REPLACE FUNCTION ${ref('my_function')}(a NUMBER, b NUMBER)\nRETURN NUMBER IS\nBEGIN\n  RETURN a + b;\nEND;\n/\n`;
      }
      return `CREATE OR REPLACE PROCEDURE ${ref('my_procedure')}(p_id IN NUMBER) IS\nBEGIN\n  UPDATE ${tbl} SET updated_at = SYSDATE WHERE id = p_id;\nEND;\n/\n`;
  }
}

/**
 * A script that replaces a view with its edited definition, from the view's
 * DDL: CREATE OR REPLACE (OR ALTER on SQL Server), or DROP + CREATE on SQLite.
 */
export function viewEditScript(
  family: ObjectFamily,
  schema: string,
  name: string,
  ddl: string,
  d: DialectInfo,
): string {
  const def = ddl.trim().replace(/;\s*$/, '');
  if (family === 'sqlite') {
    return `DROP VIEW IF EXISTS ${qi(name, d)};\n\n${def};\n`;
  }
  const replacement = family === 'sqlserver' ? 'CREATE OR ALTER' : 'CREATE OR REPLACE';
  // MySQL's DDL reads `CREATE ALGORITHM=… DEFINER=… SQL SECURITY … VIEW`.
  const replaced = def.replace(/\bCREATE\s+(?:OR\s+(?:REPLACE|ALTER)\s+)?/i, `${replacement} `);
  return family === 'sqlserver' ? `${replaced}\nGO\n` : `${replaced};\n`;
}

/** Which kinds can be created for a family ('view' plus its object kinds). */
export function creatableKinds(family: ObjectFamily): (DbObjectKind | 'view')[] {
  return ['view', ...OBJECT_KINDS[family]];
}
