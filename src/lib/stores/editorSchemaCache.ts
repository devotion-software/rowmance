import * as schemaApi from '$lib/tauri/schema';

export type EditorSchemaTable = { database: string; name: string };

export type EditorSchema = {
  databases: string[];
  tables: EditorSchemaTable[];
};

// Panel.svelte unmounts a QueryEditor whenever its tab is hidden, so anything
// the editor loads into component state is thrown away on every tab switch.
// Keeping the last-known table list per connection here lets a remounted
// editor resolve Cmd/Ctrl-click table links and completions immediately,
// while a background refresh picks up any schema changes.
const cache = new Map<string, EditorSchema>();
const inflight = new Map<string, Promise<EditorSchema>>();

async function fetchSchema(
  connectionId: string,
  onDatabases?: (databases: string[]) => void,
): Promise<EditorSchema> {
  const databases = await schemaApi.listDatabases(connectionId);
  onDatabases?.(databases);
  const tables: EditorSchemaTable[] = [];
  for (const database of databases) {
    const dbTables = await schemaApi.listTables(connectionId, database);
    for (const t of dbTables) tables.push({ database, name: t.name });
  }
  return { databases, tables };
}

export const editorSchemaCache = {
  get(connectionId: string): EditorSchema | undefined {
    return cache.get(connectionId);
  },

  /** Fetches the connection's databases and tables, updating the cache. Concurrent
   *  calls for the same connection share one fetch. On failure the cached entry is
   *  left untouched. `onDatabases` fires as soon as the database list is known. */
  load(connectionId: string, onDatabases?: (databases: string[]) => void): Promise<EditorSchema> {
    const pending = inflight.get(connectionId);
    if (pending) {
      if (onDatabases) pending.then((s) => onDatabases(s.databases)).catch(() => {});
      return pending;
    }
    const promise = fetchSchema(connectionId, onDatabases)
      .then((schema) => {
        cache.set(connectionId, schema);
        return schema;
      })
      .finally(() => inflight.delete(connectionId));
    inflight.set(connectionId, promise);
    return promise;
  },

  delete(connectionId: string) {
    cache.delete(connectionId);
  },

  clear() {
    cache.clear();
    inflight.clear();
  },
};
