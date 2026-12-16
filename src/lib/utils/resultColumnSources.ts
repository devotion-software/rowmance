/**
 * Work out which table column each query-result column comes straight from, so
 * query results can offer foreign-key / virtual-relation navigation.
 *
 * Deliberately conservative: only plain SELECTs over tables (FROM + JOINs, with
 * optional aliases), and only result columns that are a bare column reference
 * (`col`, `t.col`, `t.col AS x`, or `*` over a single table). Expressions,
 * ambiguous names, subqueries, UNIONs and CTEs give no mapping.
 */

export interface ColumnSource {
  /** Database (or schema) named in the query, if the table was qualified. */
  database: string | null;
  table: string;
  column: string;
}

const IDENT = String.raw`(?:` + '`[^`]+`' + String.raw`|"[^"]+"|\[[^\]]+\]|[A-Za-z_][\w$]*)`;

function unquote(id: string): string {
  return id.replace(/^[`"[]|[`"\]]$/g, '');
}

const KEYWORDS = new Set([
  'where',
  'join',
  'inner',
  'left',
  'right',
  'full',
  'cross',
  'outer',
  'on',
  'using',
  'group',
  'order',
  'limit',
  'having',
  'union',
  'natural',
  'offset',
  'fetch',
  'window',
  'for',
  'lateral',
  'straight_join',
]);

/** Split on top-level commas (ignoring commas inside parentheses and quotes). */
function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

function stripComments(sql: string): string {
  return sql.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ');
}

export function resultColumnSources(
  sql: string,
  resultColumns: string[],
): Map<string, ColumnSource> {
  const sources = new Map<string, ColumnSource>();
  const text = stripComments(sql).trim().replace(/;\s*$/, '');

  const m = text.match(/^select\s+(?:distinct\s+)?([\s\S]+?)\s+from\s+([\s\S]+)$/i);
  if (!m) return sources;
  const [, selectList, fromRest] = m;
  if (/\bunion\b|\bintersect\b|\bexcept\b/i.test(text) || /\(\s*select\b/i.test(fromRest)) {
    return sources;
  }

  // Tables: the FROM list and every JOIN, each with an optional alias.
  const tables: { database: string | null; table: string; alias: string }[] = [];
  const tableRe = new RegExp(
    String.raw`(?:^|\bjoin\s+|,\s*)(${IDENT})(?:\s*\.\s*(${IDENT}))?(?:\s+(?:as\s+)?(${IDENT}))?`,
    'gi',
  );
  const fromClause = fromRest.split(/\b(?:where|group\s+by|order\s+by|having|limit)\b/i)[0];
  for (const t of fromClause.matchAll(tableRe)) {
    const first = unquote(t[1]);
    const second = t[2] ? unquote(t[2]) : null;
    const aliasRaw = t[3] ? unquote(t[3]) : null;
    if (KEYWORDS.has(first.toLowerCase())) continue;
    const table = second ?? first;
    const database = second ? first : null;
    const alias = aliasRaw && !KEYWORDS.has(aliasRaw.toLowerCase()) ? aliasRaw : table;
    tables.push({ database, table, alias });
  }
  if (tables.length === 0) return sources;

  const byAlias = new Map(tables.map((t) => [t.alias.toLowerCase(), t]));
  const nameCounts = new Map<string, number>();
  for (const c of resultColumns) nameCounts.set(c, (nameCounts.get(c) ?? 0) + 1);
  const unique = (name: string) => nameCounts.get(name) === 1;

  const items = splitTopLevel(selectList);
  const colRe = new RegExp(
    String.raw`^(?:(${IDENT})\s*\.\s*)?(${IDENT}|\*)(?:\s+(?:as\s+)?(${IDENT}))?$`,
    'i',
  );

  for (const item of items) {
    const c = item.match(colRe);
    if (!c) continue;
    const qualifier = c[1] ? unquote(c[1]) : null;
    const column = c[2] === '*' ? '*' : unquote(c[2]);
    const outName = c[3] ? unquote(c[3]) : column;

    const tbl = qualifier
      ? byAlias.get(qualifier.toLowerCase())
      : tables.length === 1
        ? tables[0]
        : undefined;
    if (!tbl) continue;

    if (column === '*') {
      // `*` over one table, or `t.*` as the only item: every result column is t's.
      if (tables.length === 1 || items.length === 1) {
        for (const name of resultColumns) {
          if (unique(name))
            sources.set(name, { database: tbl.database, table: tbl.table, column: name });
        }
      }
      continue;
    }
    if (unique(outName)) {
      sources.set(outName, { database: tbl.database, table: tbl.table, column });
    }
  }
  return sources;
}
