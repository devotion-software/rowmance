/**
 * Rewrites the grant statements shown for one database user so they apply to
 * another, for "Duplicate user". Handles the two formats the backend returns:
 *
 * - MySQL / MariaDB `SHOW GRANTS` rows, e.g.
 *   GRANT SELECT ON `app`.* TO `alice`@`%` WITH GRANT OPTION
 *   (identifiers may be quoted with backticks, single or double quotes)
 * - Postgres rows built from pg_roles / pg_auth_members, e.g.
 *   ALTER ROLE "alice" NOSUPERUSER CREATEDB ...;  GRANT "readers" TO "alice";
 */

export interface UserIdentity {
  username: string;
  host: string | null;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A name in any of the quote styles MySQL prints, or bare. */
function quotedName(name: string): string {
  const n = escapeRegex(name);
  return `(?:\`${n}\`|'${n}'|"${n}"|${n})`;
}

function mysqlIdentity(id: UserIdentity): string {
  const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
  return `${quote(id.username)}@${quote(id.host ?? '%')}`;
}

function pgIdentifier(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

/**
 * Returns the statement rewritten for `to`, or null when it should be
 * skipped: MySQL's `GRANT USAGE ON *.*` row (CREATE USER already implies it)
 * or a statement that doesn't name `from` where expected.
 */
export function rewriteGrantForUser(
  sql: string,
  from: UserIdentity,
  to: UserIdentity,
): string | null {
  const stmt = sql.trim().replace(/;$/, '');

  if (from.host !== null) {
    // MySQL / MariaDB: the grantee follows TO.
    if (/^GRANT\s+USAGE\s+ON\s+\*\.\*\s+TO\s/i.test(stmt)) return null;
    const grantee = new RegExp(
      `(\\bTO\\s+)${quotedName(from.username)}@${quotedName(from.host)}`,
      'i',
    );
    if (!grantee.test(stmt)) return null;
    // Old MySQL versions append the source user's password hash; drop it.
    return stmt
      .replace(grantee, `$1${mysqlIdentity(to)}`)
      .replace(/\s+IDENTIFIED BY PASSWORD\s+'[^']*'/i, '');
  }

  // Postgres: the role follows ALTER ROLE or TO.
  const role = `"${escapeRegex(from.username.replace(/"/g, '""'))}"`;
  const alter = new RegExp(`^(ALTER\\s+ROLE\\s+)${role}`, 'i');
  if (alter.test(stmt)) return `${stmt.replace(alter, `$1${pgIdentifier(to.username)}`)};`;
  const grantTo = new RegExp(`(\\bTO\\s+)${role}`, 'i');
  if (grantTo.test(stmt)) return `${stmt.replace(grantTo, `$1${pgIdentifier(to.username)}`)};`;
  return null;
}
