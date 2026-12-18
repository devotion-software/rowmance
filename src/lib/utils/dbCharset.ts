/**
 * Database character sets and collations: which engines have them, and the
 * SQL to list the choices, read a database's current values, and create or
 * alter a database with them.
 *
 * MySQL/MariaDB databases have a default character set and collation; SQL
 * Server databases have a collation. (PostgreSQL databases have an encoding
 * fixed at creation, but the tree lists schemas there, which have neither.)
 */
import type { DialectInfo, QueryResult } from '$lib/types';
import { qi } from '$lib/utils/dialect';
import type { ObjectFamily } from '$lib/utils/dbObjects';

export interface CharsetSupport {
  charset: boolean;
  collation: boolean;
}

export function charsetSupport(family: ObjectFamily | null): CharsetSupport | null {
  if (family === 'mysql') return { charset: true, collation: true };
  if (family === 'sqlserver') return { charset: false, collation: true };
  return null;
}

export interface Charset {
  name: string;
  defaultCollation: string;
  description: string;
}

export interface Collation {
  name: string;
  /** The character set it belongs to (MySQL); null on SQL Server. */
  charset: string | null;
  description: string;
}

/** A database's (or the server's) current settings. */
export interface CharsetSettings {
  charset: string | null;
  collation: string | null;
}

function lit(value: string, family: ObjectFamily): string {
  const escaped = value.replace(/'/g, "''");
  return `'${family === 'mysql' ? escaped.replace(/\\/g, '\\\\') : escaped}'`;
}

const str = (v: unknown): string => (v === null || v === undefined ? '' : String(v));

export function charsetsSql(family: ObjectFamily): string | null {
  if (family !== 'mysql') return null;
  return `SELECT CHARACTER_SET_NAME, DEFAULT_COLLATE_NAME, DESCRIPTION
FROM information_schema.CHARACTER_SETS ORDER BY CHARACTER_SET_NAME`;
}

export function parseCharsets(result: Pick<QueryResult, 'rows'>): Charset[] {
  return result.rows.map((r) => ({
    name: str(r[0]),
    defaultCollation: str(r[1]),
    description: str(r[2]),
  }));
}

export function collationsSql(family: ObjectFamily): string | null {
  if (family === 'mysql') {
    return `SELECT COLLATION_NAME, CHARACTER_SET_NAME, '' FROM information_schema.COLLATIONS
WHERE CHARACTER_SET_NAME IS NOT NULL ORDER BY COLLATION_NAME`;
  }
  if (family === 'sqlserver') {
    return `SELECT name, NULL, CAST(description AS nvarchar(400)) FROM sys.fn_helpcollations() ORDER BY name`;
  }
  return null;
}

export function parseCollations(result: Pick<QueryResult, 'rows'>): Collation[] {
  return result.rows.map((r) => ({
    name: str(r[0]),
    charset: r[1] === null || r[1] === undefined ? null : String(r[1]),
    description: str(r[2]),
  }));
}

/** SQL returning (charset, collation) for `database`, or for the server when null. */
export function currentSettingsSql(family: ObjectFamily, database: string | null): string | null {
  if (family === 'mysql') {
    return database === null
      ? 'SELECT @@character_set_server, @@collation_server'
      : `SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ${lit(database, family)}`;
  }
  if (family === 'sqlserver') {
    return database === null
      ? `SELECT NULL, CAST(SERVERPROPERTY('Collation') AS nvarchar(128))`
      : `SELECT NULL, collation_name FROM sys.databases WHERE name = ${lit(database, family)}`;
  }
  return null;
}

export function parseSettings(result: Pick<QueryResult, 'rows'>): CharsetSettings {
  const row = result.rows[0] ?? [];
  const v = (i: number) => (row[i] === null || row[i] === undefined ? null : String(row[i]));
  return { charset: v(0), collation: v(1) };
}

/** The `CHARACTER SET … COLLATE …` clause; empty when neither is chosen. */
function charsetClause(family: ObjectFamily, s: CharsetSettings): string {
  const parts: string[] = [];
  if (family === 'mysql' && s.charset) parts.push(`CHARACTER SET ${s.charset}`);
  if (s.collation) parts.push(`COLLATE ${s.collation}`);
  return parts.length ? ' ' + parts.join(' ') : '';
}

const NAME_RE = /^[A-Za-z0-9_]+$/;

/** Charset and collation names are inserted bare, so only allow plain names. */
export function validSettings(s: CharsetSettings): boolean {
  return (!s.charset || NAME_RE.test(s.charset)) && (!s.collation || NAME_RE.test(s.collation));
}

export function createDatabaseSql(
  family: ObjectFamily,
  name: string,
  settings: CharsetSettings,
  d: DialectInfo,
): string {
  return `CREATE DATABASE ${qi(name, d)}${charsetClause(family, settings)}`;
}

/** SQL changing a database's defaults; null when nothing is chosen. */
export function alterDatabaseSql(
  family: ObjectFamily,
  name: string,
  settings: CharsetSettings,
  d: DialectInfo,
): string | null {
  const clause = charsetClause(family, settings);
  return clause ? `ALTER DATABASE ${qi(name, d)}${clause}` : null;
}

/** Collations to offer for a charset (all of them when no charset is chosen). */
export function collationsFor(collations: Collation[], charset: string | null): Collation[] {
  return charset ? collations.filter((c) => c.charset === charset) : collations;
}
