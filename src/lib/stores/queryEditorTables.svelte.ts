/**
 * The tables each open query editor's current statement uses, resolved against
 * the connection's schema. The editor writes them; the connection tree and the
 * title bar read them for the focused query tab.
 */

export interface QueryEditorTable {
  database: string;
  table: string;
}

let byEditor = $state<Record<string, QueryEditorTable[]>>({});

const same = (a: QueryEditorTable[], b: QueryEditorTable[]) =>
  a.length === b.length &&
  a.every((t, i) => t.database === b[i].database && t.table === b[i].table);

export function useQueryEditorTables() {
  return {
    get(editorId: string | undefined): QueryEditorTable[] {
      return (editorId && byEditor[editorId]) || [];
    },
    set(editorId: string, tables: QueryEditorTable[]): void {
      if (same(byEditor[editorId] ?? [], tables)) return;
      byEditor = { ...byEditor, [editorId]: tables };
    },
    clear(editorId: string): void {
      if (!(editorId in byEditor)) return;
      const next = { ...byEditor };
      delete next[editorId];
      byEditor = next;
    },
  };
}
