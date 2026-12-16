import type { QueryResult } from '$lib/types';

export type SavedQueryEditorState = {
  sql: string;
  executedSql?: string;
  results: QueryResult[];
  executedStatements: string[];
  selectedDatabase: string;
  activeResultTab?: number;
  variableValues?: Record<string, string | null>;
  description?: string;
  annotations?: string;
};

const cache = new Map<string, SavedQueryEditorState>();
const listeners = new Set<() => void>();

export const queryEditorCache = {
  get(editorId: string): SavedQueryEditorState | undefined {
    return cache.get(editorId);
  },
  save(editorId: string, state: SavedQueryEditorState) {
    cache.set(editorId, state);
    listeners.forEach((listener) => listener());
  },
  delete(editorId: string) {
    cache.delete(editorId);
  },
  /** Call listener after every save. Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};
