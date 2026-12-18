/**
 * SQL text utilities used by the query editor.
 * These are pure functions with no side effects, making them straightforward to test.
 */

/** A statement's raw segment and its trimmed text range in the document. */
export interface StatementSegment {
  /** Start and end of the raw segment (between delimiters). */
  segStart: number;
  segEnd: number;
  /** Trimmed statement text range, excluding its delimiter. */
  from: number;
  to: number;
}

const COMPOUND_OBJECTS = new Set(['TRIGGER', 'PROCEDURE', 'PROC', 'FUNCTION', 'EVENT']);
const END_IGNORED = new Set(['IF', 'LOOP', 'WHILE', 'REPEAT']);
const BEGIN_NOT_BLOCK = new Set(['TRAN', 'TRANSACTION', 'DISTRIBUTED']);

function isIdentStart(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z_]/.test(c);
}
function isIdentChar(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9_$]/.test(c);
}

/**
 * Find each statement in a SQL document. Statements end at the delimiter (`;`
 * by default) outside strings, quoted identifiers, comments and dollar-quoted
 * bodies (`$$ … $$`, `$tag$ … $tag$`). Also understands:
 * - `DELIMITER //` lines (as in the MySQL client and dumps), which change the
 *   delimiter and are not statements themselves;
 * - `BEGIN … END` bodies of CREATE TRIGGER / PROCEDURE / FUNCTION / EVENT,
 *   whose inner semicolons don't end the statement;
 * - SQL Server's `GO` batch separator on a line of its own;
 * - Oracle's `/` on a line of its own, which ends a PL/SQL block: while one
 *   follows, a CREATE TRIGGER / PROCEDURE / FUNCTION runs up to it, so
 *   semicolons in its declarations don't end it.
 *
 * Mirrored in `src-tauri/src/lib_sql.rs`; keep the two in step.
 */
export function statementSegments(sql: string): StatementSegment[] {
  const segments: StatementSegment[] = [];
  let delimiter = ';';
  let segStart = 0;
  let depth = 0;
  // Leading keywords of the current statement, upper-cased (first few only).
  let head: string[] = [];
  let i = 0;

  const push = (segEnd: number) => {
    let from = segStart;
    let to = segEnd;
    while (from < to && /\s/.test(sql[from])) from++;
    while (to > from && /\s/.test(sql[to - 1])) to--;
    if (to > from) segments.push({ segStart, segEnd, from, to });
  };
  const reset = (next: number) => {
    segStart = next;
    depth = 0;
    head = [];
  };
  const isCompound = () =>
    head[0] === 'CREATE' && head.slice(1, 8).some((w) => COMPOUND_OBJECTS.has(w));
  const atLineStart = (pos: number) => {
    let k = pos - 1;
    while (k >= 0 && (sql[k] === ' ' || sql[k] === '\t')) k--;
    return k < 0 || sql[k] === '\n';
  };
  const slashLineAfter = (pos: number) => /^[ \t]*\/[ \t]*\r?$/m.test(sql.slice(pos));
  const lineEnd = (pos: number) => {
    const nl = sql.indexOf('\n', pos);
    return nl === -1 ? sql.length : nl;
  };

  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    if (atLineStart(i)) {
      const end = lineEnd(i);
      const line = sql.slice(i, end);
      // DELIMITER only counts between statements.
      const delim = /^DELIMITER[ \t]+(\S+)/i.exec(line);
      if (delim && sql.slice(segStart, i).trim() === '') {
        delimiter = delim[1];
        i = end;
        reset(i);
        continue;
      }
      if (/^(GO|\/)[ \t]*\r?$/i.test(line)) {
        push(i);
        i = end;
        reset(i);
        continue;
      }
    }

    // Block comment: /* ... */
    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    // Single-line comment: -- ... \n
    if (char === '-' && next === '-') {
      i = lineEnd(i);
      continue;
    }
    // Quoted strings and identifiers, with doubled-quote escapes.
    if (char === "'" || char === '"' || char === '`') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === char && sql[j + 1] === char) j += 2;
        else if (sql[j] === char) {
          j++;
          break;
        } else j++;
      }
      i = j;
      continue;
    }
    // Dollar-quoted body: $$ ... $$ or $tag$ ... $tag$
    if (char === '$' && !isIdentChar(sql[i - 1]) && delimiter !== '$$') {
      const tag = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (tag) {
        const close = sql.indexOf(tag[0], i + tag[0].length);
        i = close === -1 ? sql.length : close + tag[0].length;
        continue;
      }
    }
    // Keywords: track the statement head and BEGIN/CASE … END nesting.
    if (isIdentStart(char) && !isIdentChar(sql[i - 1])) {
      let j = i + 1;
      while (isIdentChar(sql[j])) j++;
      const word = sql.slice(i, j).toUpperCase();
      if (head.length < 8) head.push(word);
      if (word === 'BEGIN' && isCompound()) {
        const after = /^\s*([A-Za-z_]+)/.exec(sql.slice(j, j + 40));
        if (!after || !BEGIN_NOT_BLOCK.has(after[1].toUpperCase())) depth++;
      } else if (word === 'CASE' && depth > 0) {
        depth++;
      } else if (word === 'END' && depth > 0) {
        const after = /^\s*([A-Za-z_]+)/.exec(sql.slice(j, j + 40));
        if (!after || !END_IGNORED.has(after[1].toUpperCase())) depth--;
      }
      i = j;
      continue;
    }
    // Statement delimiter (not inside a routine that a later `/` line ends)
    if (depth === 0 && sql.startsWith(delimiter, i) && !(isCompound() && slashLineAfter(i))) {
      push(i);
      i += delimiter.length;
      reset(i);
      continue;
    }
    i++;
  }
  push(sql.length);
  return segments;
}

/**
 * Split a SQL document into its statements (see `statementSegments`).
 * Returns trimmed, non-empty statement strings without their delimiters.
 */
export function splitStatements(sql: string): string[] {
  return statementSegments(sql).map((s) => sql.slice(s.from, s.to));
}

/**
 * Find the SQL statement that contains the given cursor position (character offset).
 * Returns the statement string, or the full document if it cannot be determined.
 *
 * Used by the "run under cursor" editor action.
 */
export function statementAtCursor(sql: string, cursorPos: number): string {
  const { from, to } = statementRangeAtCursor(sql, cursorPos);
  return sql.slice(from, to);
}

/**
 * The [from, to) offsets of the statement containing the cursor, trimmed of
 * surrounding whitespace and excluding its semicolon; the whole (trimmed)
 * document if it can't be determined.
 */
export function statementRangeAtCursor(
  sql: string,
  cursorPos: number,
): { from: number; to: number } {
  const segments = statementSegments(sql);
  // The segment containing the cursor; between two, the later one (matching
  // the cursor sitting just after a delimiter).
  const hit =
    segments.find((s) => cursorPos >= s.segStart && cursorPos <= s.segEnd) ??
    [...segments].reverse().find((s) => cursorPos >= s.segStart) ??
    segments[0];
  if (!hit) {
    let from = 0;
    let to = sql.length;
    while (from < to && /\s/.test(sql[from])) from++;
    while (to > from && /\s/.test(sql[to - 1])) to--;
    return { from, to };
  }
  return { from: hit.from, to: hit.to };
}

/**
 * Strip -- line comments from SQL before sending to the database.
 * MySQL requires "-- " (with a trailing space) for a valid line comment, but
 * the editor accepts "--word" as a comment too. Stripping them avoids the
 * MySQL syntax error without altering the user's editor content.
 * Block comments (/* ... *‌/) are preserved because they may carry optimizer hints.
 */
export function stripLineComments(sql: string): string {
  let result = '';
  let i = 0;
  const len = sql.length;

  while (i < len) {
    const ch = sql[i];
    const next = sql[i + 1];

    // Line comment: skip to end of line, keep the newline itself
    if (ch === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      if (end === -1) break;
      i = end;
      continue;
    }

    // Block comment: pass through unchanged (may be an optimizer hint)
    if (ch === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      const block = end === -1 ? sql.slice(i) : sql.slice(i, end + 2);
      result += block;
      i = end === -1 ? len : end + 2;
      continue;
    }

    if (ch === "'") {
      let j = i + 1;
      while (j < len) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") {
          j++;
          break;
        } else j++;
      }
      result += sql.slice(i, j);
      i = j;
      continue;
    }

    if (ch === '"') {
      let j = i + 1;
      while (j < len) {
        if (sql[j] === '"' && sql[j + 1] === '"') j += 2;
        else if (sql[j] === '"') {
          j++;
          break;
        } else j++;
      }
      result += sql.slice(i, j);
      i = j;
      continue;
    }

    if (ch === '`') {
      let j = i + 1;
      while (j < len) {
        if (sql[j] === '`' && sql[j + 1] === '`') j += 2;
        else if (sql[j] === '`') {
          j++;
          break;
        } else j++;
      }
      result += sql.slice(i, j);
      i = j;
      continue;
    }

    result += ch;
    i++;
  }

  return result;
}

/**
 * Return whether the first keyword of a SQL statement is a write operation.
 * Used to show an early error in the UI before sending to the backend.
 * The backend enforces read-only at the database connection level, which
 * covers cases this heuristic misses (CTEs, CALL, EXEC, etc.).
 */
/**
 * Strip quoted strings/identifiers and comments from SQL, replacing them with
 * nothing, so the remaining text can be safely scanned for bare keywords.
 */
function stripQuotedAndComments(sql: string): string {
  let out = '';
  let i = 0;

  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      i = end === -1 ? sql.length : end + 2;
      continue;
    }
    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      i = end === -1 ? sql.length : end + 1;
      continue;
    }
    if (char === "'" || char === '"' || char === '`') {
      const close = char;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === close && sql[j + 1] === close) j += 2;
        else if (sql[j] === close) {
          j++;
          break;
        } else j++;
      }
      i = j;
      continue;
    }

    out += char;
    i++;
  }

  return out;
}

/**
 * Return whether a single SQL statement is a DELETE with no WHERE clause,
 * i.e. one that would delete every row in the table.
 */
export function isDeleteWithoutWhere(sql: string): boolean {
  const trimmed = sql.trim();
  const keyword = trimmed.split(/\s+/)[0]?.toUpperCase();
  if (keyword !== 'DELETE') return false;
  return !/\bwhere\b/i.test(stripQuotedAndComments(trimmed));
}

const SQL_LEADING_KEYWORDS =
  /^(SELECT|INSERT|UPDATE|DELETE|WITH|CREATE|ALTER|DROP|TRUNCATE|EXPLAIN|SHOW|USE|BEGIN|COMMIT|ROLLBACK|MERGE|CALL|GRANT|REVOKE|DESCRIBE|REPLACE|PRAGMA|SET)\b/i;

/**
 * If the whole text is a single fenced code block (e.g. a model wrapping its
 * SQL reply in ```sql ... ```), return the unfenced body. Otherwise return the
 * text trimmed as-is.
 */
export function stripSqlCodeFence(text: string): string {
  const trimmed = text.trim();
  const fenced = trimmed.match(/^```(?:sql)?\s*\n([\s\S]*?)\n?```$/i);
  return (fenced ? fenced[1] : trimmed).trim();
}

/**
 * Heuristic for whether an AI "generate query" reply is actually raw SQL, as
 * opposed to a prose answer (e.g. the user followed up asking it to explain
 * the query). Used to pick SQL-highlighted vs markdown rendering for a reply,
 * since a model can ignore the "SQL only" system prompt on follow-up turns.
 */
export function looksLikeSql(text: string): boolean {
  const body = stripSqlCodeFence(text);
  if (!body || !SQL_LEADING_KEYWORDS.test(body)) return false;

  // Prose sentence boundary — lowercase letter, then a period, then whitespace,
  // then an uppercase letter — is essentially never found in raw SQL.
  if (/[a-z]\.\s+[A-Z]/.test(body)) return false;

  // Markdown structure (headings, bullet/numbered lists) means this is prose.
  if (/^#{1,6}\s|^[-*]\s|^\d+\.\s/m.test(body)) return false;

  return true;
}

export function isMutatingStatement(sql: string): boolean {
  const keyword = sql.trim().split(/\s+/)[0]?.toUpperCase();
  return [
    'INSERT',
    'UPDATE',
    'DELETE',
    'DROP',
    'CREATE',
    'ALTER',
    'TRUNCATE',
    'REPLACE',
    'MERGE',
    'RENAME',
  ].includes(keyword ?? '');
}

// Clauses and functions that make a SELECT write, lock or wait.
const SELECT_SIDE_EFFECTS =
  /\b(into|for\s+(update|share|no\s+key\s+update|key\s+share)|lock\s+in\s+share\s+mode|nextval|setval|get_lock|release_lock|pg_advisory_\w+|pg_sleep\w*|sleep|benchmark)\b/i;

/**
 * Whether `sql` is one plain SELECT that's safe to run again unprompted: no
 * SELECT INTO, row locks or known side-effecting functions. CTEs are refused
 * since Postgres allows data-modifying ones. Functions in general can't be
 * checked, so this is a heuristic for refreshing results, not a security check.
 */
export function isReadOnlySelect(sql: string): boolean {
  const body = stripQuotedAndComments(sql).trim().replace(/;\s*$/, '');
  if (!/^select\b/i.test(body) || body.includes(';')) return false;
  return !SELECT_SIDE_EFFECTS.test(body);
}
