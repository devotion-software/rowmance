/**
 * SQL text utilities used by the query editor.
 * These are pure functions with no side effects, making them straightforward to test.
 */

/**
 * Split a SQL document into individual statements by splitting on semicolons,
 * while respecting single-quoted strings, double-quoted identifiers,
 * backtick-quoted identifiers, and both single-line (--) and block comments (/ * ... * /).
 *
 * Returns an array of trimmed, non-empty statement strings.
 */
export function splitStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = '';
  let i = 0;

  while (i < sql.length) {
    const char = sql[i];
    const next = sql[i + 1];

    // Block comment: /* ... */
    if (char === '/' && next === '*') {
      const end = sql.indexOf('*/', i + 2);
      if (end === -1) {
        current += sql.slice(i);
        break;
      }
      current += sql.slice(i, end + 2);
      i = end + 2;
      continue;
    }

    // Single-line comment: -- ... \n
    if (char === '-' && next === '-') {
      const end = sql.indexOf('\n', i);
      if (end === -1) {
        current += sql.slice(i);
        break;
      }
      current += sql.slice(i, end + 1);
      i = end + 1;
      continue;
    }

    // Quoted strings: ' ... ' (with '' escape)
    if (char === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") {
          j += 2; // escaped quote
        } else if (sql[j] === "'") {
          j++;
          break;
        } else {
          j++;
        }
      }
      current += sql.slice(i, j);
      i = j;
      continue;
    }

    // Double-quoted identifiers: " ... " (with "" escape)
    if (char === '"') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === '"' && sql[j + 1] === '"') {
          j += 2;
        } else if (sql[j] === '"') {
          j++;
          break;
        } else {
          j++;
        }
      }
      current += sql.slice(i, j);
      i = j;
      continue;
    }

    // Backtick-quoted identifiers: ` ... ` (with `` escape)
    if (char === '`') {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === '`' && sql[j + 1] === '`') {
          j += 2;
        } else if (sql[j] === '`') {
          j++;
          break;
        } else {
          j++;
        }
      }
      current += sql.slice(i, j);
      i = j;
      continue;
    }

    // Statement delimiter
    if (char === ';') {
      const trimmed = current.trim();
      if (trimmed.length > 0) {
        statements.push(trimmed);
      }
      current = '';
      i++;
      continue;
    }

    current += char;
    i++;
  }

  // Capture any trailing statement without a trailing semicolon
  const trailing = current.trim();
  if (trailing.length > 0) {
    statements.push(trailing);
  }

  return statements;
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
  // Find statement boundaries by locating semicolons outside quoted regions.
  const boundaries: number[] = [-1]; // start sentinel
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
    if (char === "'") {
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'" && sql[j + 1] === "'") j += 2;
        else if (sql[j] === "'") {
          j++;
          break;
        } else j++;
      }
      i = j;
      continue;
    }
    if (char === '"' || char === '`') {
      const close = char;
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === close && sql[j + 1] === close) {
          j += 2;
        } else if (sql[j] === close) {
          j++;
          break;
        } else {
          j++;
        }
      }
      i = j;
      continue;
    }
    if (char === ';') {
      boundaries.push(i);
    }
    i++;
  }
  boundaries.push(sql.length); // end sentinel

  const trimmed = (start: number, end: number) => {
    while (start < end && /\s/.test(sql[start])) start++;
    while (end > start && /\s/.test(sql[end - 1])) end--;
    return { from: start, to: end };
  };

  // Find the segment whose range contains cursorPos.
  for (let b = 0; b < boundaries.length - 1; b++) {
    const start = boundaries[b] + 1;
    const end = boundaries[b + 1];
    if (cursorPos >= start && cursorPos <= end) {
      return trimmed(start, end);
    }
  }

  return trimmed(0, sql.length);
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
