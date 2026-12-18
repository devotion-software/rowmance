/**
 * The tables a SQL statement names: after FROM (including comma lists), JOIN,
 * UPDATE, INTO, TABLE and DELETE FROM, at any depth (so subqueries count too).
 * Purely lexical: the caller checks each name against the real schema.
 */

export interface QueryTableRef {
  /** Database or schema the name was qualified with (`db.table`), if any. */
  qualifier: string | null;
  table: string;
}

const INTRODUCERS = new Set(['from', 'join', 'update', 'into', 'table']);

/** Words that can follow a table name in place of an alias. */
const NOT_ALIAS = new Set([
  'where',
  'join',
  'inner',
  'left',
  'right',
  'full',
  'cross',
  'outer',
  'natural',
  'straight_join',
  'on',
  'using',
  'group',
  'order',
  'having',
  'limit',
  'offset',
  'fetch',
  'union',
  'intersect',
  'except',
  'window',
  'for',
  'set',
  'values',
  'select',
  'returning',
  'as',
  'with',
]);

type Token = { kind: 'ident'; text: string; quoted: boolean } | { kind: 'punct'; text: string };

const TOKEN_RE =
  /--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|`((?:[^`]|``)*)`|"((?:[^"]|"")*)"|\[([^\]]*)\]|([A-Za-z_][\w$]*)|([.,()])|\S/g;

function tokenize(sql: string): Token[] {
  const tokens: Token[] = [];
  for (const m of sql.matchAll(TOKEN_RE)) {
    const quoted = m[1] ?? m[2] ?? m[3];
    if (quoted !== undefined) tokens.push({ kind: 'ident', text: quoted, quoted: true });
    else if (m[4] !== undefined) tokens.push({ kind: 'ident', text: m[4], quoted: false });
    else if (m[5] !== undefined) tokens.push({ kind: 'punct', text: m[5] });
    else if (!m[0].startsWith('--') && !m[0].startsWith('/*') && !m[0].startsWith("'")) {
      tokens.push({ kind: 'punct', text: m[0] });
    }
  }
  return tokens;
}

const isWord = (t: Token | undefined, word: string) =>
  t?.kind === 'ident' && !t.quoted && t.text.toLowerCase() === word;

export function queryTables(sql: string): QueryTableRef[] {
  const tokens = tokenize(sql);
  const out: QueryTableRef[] = [];
  const seen = new Set<string>();

  /** Reads `a`, `a.b` or `a.b.c` at i; returns the index after it, or -1. */
  const readName = (i: number): number => {
    const parts: string[] = [];
    let j = i;
    while (tokens[j]?.kind === 'ident') {
      parts.push(tokens[j].text);
      if (tokens[j + 1]?.text !== '.') {
        j++;
        break;
      }
      j += 2;
    }
    if (parts.length === 0) return -1;
    const table = parts[parts.length - 1];
    const qualifier = parts.length > 1 ? parts[parts.length - 2] : null;
    const key = `${qualifier?.toLowerCase() ?? ''}.${table.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ qualifier, table });
    }
    return j;
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.kind !== 'ident' || t.quoted) continue;
    const word = t.text.toLowerCase();
    if (!INTRODUCERS.has(word)) continue;
    let j = i + 1;
    // INSERT INTO / DELETE FROM etc. are covered; skip IF [NOT] EXISTS and ONLY.
    while (isWord(tokens[j], 'if') || isWord(tokens[j], 'not') || isWord(tokens[j], 'exists')) j++;
    if (isWord(tokens[j], 'only')) j++;
    const first = tokens[j];
    if (
      !first ||
      first.kind !== 'ident' ||
      (!first.quoted && NOT_ALIAS.has(first.text.toLowerCase()))
    )
      continue;
    j = readName(j);
    if (word !== 'from') continue;
    // FROM a [AS] x, b [AS] y, ...
    while (j > 0 && j < tokens.length) {
      if (isWord(tokens[j], 'as')) j++;
      const alias = tokens[j];
      if (alias?.kind === 'ident' && (alias.quoted || !NOT_ALIAS.has(alias.text.toLowerCase()))) {
        j++;
      }
      if (tokens[j]?.text !== ',') break;
      j++;
      if (tokens[j]?.kind !== 'ident') break;
      j = readName(j);
    }
  }
  return out;
}
