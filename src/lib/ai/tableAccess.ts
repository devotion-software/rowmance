/**
 * Per-table limits on what the AI may see, on top of the context level:
 * - 'hidden': the table is left out of the schema context entirely (and its data);
 * - 'no_data': its structure is sent but never its rows.
 */
import type { AiTableAccess, AppSettings } from '$lib/types';
import { queryTables } from '$lib/utils/queryTables';

export function aiTableKey(connectionId: string, database: string, table: string): string {
  return `${connectionId}|${database}|${table}`;
}

export function parseAiTableKey(
  key: string,
): { connectionId: string; database: string; table: string } | null {
  const [connectionId, database, ...rest] = key.split('|');
  if (!connectionId || database === undefined || rest.length === 0) return null;
  return { connectionId, database, table: rest.join('|') };
}

type AccessSettings = Pick<AppSettings, 'aiTableAccess'>;

export function aiTableAccess(
  settings: AccessSettings,
  connectionId: string,
  database: string,
  table: string,
): AiTableAccess | null {
  return settings.aiTableAccess?.[aiTableKey(connectionId, database, table)] ?? null;
}

/** The settings value with `table`'s access set (null = no limit). */
export function withAiTableAccess(
  settings: AccessSettings,
  connectionId: string,
  database: string,
  table: string,
  access: AiTableAccess | null,
): Record<string, AiTableAccess> {
  const next = { ...(settings.aiTableAccess ?? {}) };
  const key = aiTableKey(connectionId, database, table);
  if (access) next[key] = access;
  else delete next[key];
  return next;
}

/**
 * Tables named in `sql` whose data the AI may not see ('hidden' or 'no_data').
 * Unqualified names are taken to be in `database`; a qualified name's
 * qualifier is used as its database.
 */
export function tablesWithBlockedData(
  settings: AccessSettings,
  connectionId: string,
  database: string | null,
  sql: string,
): string[] {
  const access = settings.aiTableAccess ?? {};
  if (Object.keys(access).length === 0) return [];
  const blocked: string[] = [];
  for (const ref of queryTables(sql)) {
    const db = ref.qualifier ?? database;
    const lc = ref.table.toLowerCase();
    const match = Object.entries(access).some(([key]) => {
      const parsed = parseAiTableKey(key);
      return (
        parsed !== null &&
        parsed.connectionId === connectionId &&
        parsed.table.toLowerCase() === lc &&
        (db === null || parsed.database.toLowerCase() === db.toLowerCase())
      );
    });
    if (match) blocked.push(ref.table);
  }
  return blocked;
}
