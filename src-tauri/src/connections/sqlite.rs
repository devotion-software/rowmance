/// SQLite-specific schema introspection queries.
use sqlx::SqlitePool;

use crate::connections::types::{
    CheckConstraintInfo, ColumnInfo, ForeignKeyInfo, IndexInfo, TableInfo,
};
use crate::error::RowmanceError;

/// SQLite has a single implicit schema; we return ["main"] so the connection
/// tree has a database node to expand into tables.
pub async fn list_databases(_pool: &SqlitePool) -> Result<Vec<String>, RowmanceError> {
    Ok(vec!["main".to_owned()])
}

/// List all user tables and views in the SQLite database.
pub async fn list_tables(
    pool: &SqlitePool,
    _database: &str,
) -> Result<Vec<TableInfo>, RowmanceError> {
    #[derive(sqlx::FromRow)]
    struct Row {
        name: String,
        table_type: String,
    }

    let rows = sqlx::query_as::<_, Row>(
        "SELECT name, type AS table_type FROM sqlite_master \
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' \
         ORDER BY name",
    )
    .fetch_all(pool)
    .await?;

    let tables: Vec<TableInfo> = rows
        .into_iter()
        .map(|r| TableInfo {
            name: r.name,
            table_type: if r.table_type == "view" {
                "view".to_owned()
            } else {
                "table".to_owned()
            },
            row_count: None,
        })
        .collect();

    Ok(tables)
}

/// Count all rows in a table. Used by the background count task.
pub async fn count_table(pool: &SqlitePool, table: &str) -> Result<i64, RowmanceError> {
    let tbl_esc = table.replace('"', "\"\"");
    let count: i64 = sqlx::query_scalar(&format!("SELECT COUNT(*) FROM \"{}\"", tbl_esc))
        .fetch_one(pool)
        .await?;
    Ok(count)
}

/// List all columns for a given table using PRAGMA table_info.
pub async fn list_columns(
    pool: &SqlitePool,
    _database: &str,
    table: &str,
) -> Result<Vec<ColumnInfo>, RowmanceError> {
    #[derive(sqlx::FromRow)]
    struct Row {
        name: String,
        #[sqlx(rename = "type")]
        data_type: String,
        notnull: i64,
        dflt_value: Option<String>,
        pk: i64,
    }

    let fk_cols = foreign_key_columns(pool, table).await;

    let sql = format!("PRAGMA table_info(\"{}\")", table.replace('"', "\"\""));
    let rows = sqlx::query_as::<_, Row>(&sql).fetch_all(pool).await?;

    Ok(rows
        .into_iter()
        .map(|r| {
            let is_fk = fk_cols.contains(&r.name);
            ColumnInfo {
                name: r.name,
                data_type: r.data_type,
                nullable: r.notnull == 0,
                default_value: r.dflt_value,
                is_primary_key: r.pk != 0,
                is_auto_increment: false,
                is_foreign_key: is_fk,
                comment: None,
            }
        })
        .collect())
}

/// List all columns for every user table and view in one Rust call.
/// SQLite has no cross-table column query, so we fetch table names first
/// and then issue PRAGMA calls — but this still uses only one IPC round-trip.
pub async fn list_all_columns(
    pool: &SqlitePool,
    _database: &str,
) -> Result<Vec<(String, ColumnInfo)>, RowmanceError> {
    #[derive(sqlx::FromRow)]
    struct TableRow {
        name: String,
    }

    let tables = sqlx::query_as::<_, TableRow>(
        "SELECT name FROM sqlite_master \
         WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' \
         ORDER BY name",
    )
    .fetch_all(pool)
    .await?;

    let mut result: Vec<(String, ColumnInfo)> = Vec::new();

    for t in tables {
        let fk_cols = foreign_key_columns(pool, &t.name).await;

        #[derive(sqlx::FromRow)]
        struct ColRow {
            name: String,
            #[sqlx(rename = "type")]
            data_type: String,
            notnull: i64,
            dflt_value: Option<String>,
            pk: i64,
        }

        let sql = format!("PRAGMA table_info(\"{}\")", t.name.replace('"', "\"\""));
        let cols = sqlx::query_as::<_, ColRow>(&sql)
            .fetch_all(pool)
            .await
            .unwrap_or_default();

        for col in cols {
            let is_fk = fk_cols.contains(&col.name);
            result.push((
                t.name.clone(),
                ColumnInfo {
                    name: col.name,
                    data_type: col.data_type,
                    nullable: col.notnull == 0,
                    default_value: col.dflt_value,
                    is_primary_key: col.pk != 0,
                    is_auto_increment: false,
                    is_foreign_key: is_fk,
                    comment: None,
                },
            ));
        }
    }

    Ok(result)
}

async fn foreign_key_columns(pool: &SqlitePool, table: &str) -> std::collections::HashSet<String> {
    #[derive(sqlx::FromRow)]
    struct Row {
        #[sqlx(rename = "from")]
        from_col: String,
    }

    let sql = format!(
        "PRAGMA foreign_key_list(\"{}\")",
        table.replace('"', "\"\"")
    );
    sqlx::query_as::<_, Row>(&sql)
        .fetch_all(pool)
        .await
        .unwrap_or_default()
        .into_iter()
        .map(|r| r.from_col)
        .collect()
}

/// List all indexes for a given table.
pub async fn list_indexes(
    pool: &SqlitePool,
    _database: &str,
    table: &str,
) -> Result<Vec<IndexInfo>, RowmanceError> {
    #[derive(sqlx::FromRow)]
    struct IndexListRow {
        name: String,
        unique: i64,
    }

    #[derive(sqlx::FromRow)]
    struct IndexInfoRow {
        name: Option<String>,
    }

    let list_sql = format!("PRAGMA index_list(\"{}\")", table.replace('"', "\"\""));
    let indexes = sqlx::query_as::<_, IndexListRow>(&list_sql)
        .fetch_all(pool)
        .await?;

    let mut result = Vec::new();
    for idx in indexes {
        let info_sql = format!("PRAGMA index_info(\"{}\")", idx.name.replace('"', "\"\""));
        let cols = sqlx::query_as::<_, IndexInfoRow>(&info_sql)
            .fetch_all(pool)
            .await
            .unwrap_or_default();

        let columns: Vec<String> = cols.into_iter().filter_map(|r| r.name).collect();

        result.push(IndexInfo {
            name: idx.name,
            columns,
            unique: idx.unique != 0,
            index_type: "BTREE".to_owned(),
        });
    }

    Ok(result)
}

/// List all foreign keys for a given table.
pub async fn list_foreign_keys(
    pool: &SqlitePool,
    _database: &str,
    table: &str,
) -> Result<Vec<ForeignKeyInfo>, RowmanceError> {
    #[derive(sqlx::FromRow)]
    struct Row {
        id: i64,
        #[sqlx(rename = "table")]
        ref_table: String,
        #[sqlx(rename = "from")]
        from_col: String,
        #[sqlx(rename = "to")]
        to_col: Option<String>,
        on_delete: String,
        on_update: String,
    }

    let sql = format!(
        "PRAGMA foreign_key_list(\"{}\")",
        table.replace('"', "\"\"")
    );
    let rows = sqlx::query_as::<_, Row>(&sql).fetch_all(pool).await?;

    let mut map: std::collections::BTreeMap<i64, ForeignKeyInfo> =
        std::collections::BTreeMap::new();
    for r in rows {
        let entry = map.entry(r.id).or_insert_with(|| ForeignKeyInfo {
            constraint_name: format!("fk_{table}_{}", r.id),
            columns: vec![],
            referenced_table: r.ref_table.clone(),
            referenced_columns: vec![],
            on_delete: r.on_delete.clone(),
            on_update: r.on_update.clone(),
        });
        entry.columns.push(r.from_col);
        if let Some(to) = r.to_col {
            entry.referenced_columns.push(to);
        }
    }

    Ok(map.into_values().collect())
}

/// List CHECK constraints for a table. SQLite has no catalog for them, so they are
/// parsed out of the original `CREATE TABLE` text stored in sqlite_master.
pub async fn list_check_constraints(
    pool: &SqlitePool,
    table: &str,
) -> Result<Vec<CheckConstraintInfo>, RowmanceError> {
    let ddl: Option<Option<String>> = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ? COLLATE NOCASE",
    )
    .bind(table)
    .fetch_optional(pool)
    .await?;

    Ok(ddl
        .flatten()
        .map(|sql| parse_check_constraints(&sql))
        .unwrap_or_default())
}

#[derive(Debug, Clone, Copy, PartialEq)]
enum TokKind {
    Word,
    /// `"x"`, `` `x` `` or `[x]`.
    QuotedIdent,
    /// `'x'` — SQLite also accepts these as identifiers in names.
    StringLit,
    LParen,
    RParen,
    Comma,
    Other,
}

#[derive(Debug, Clone, Copy)]
struct Tok {
    kind: TokKind,
    start: usize,
    end: usize,
}

/// Split SQL into tokens, dropping whitespace and comments. Unterminated quotes or
/// comments run to the end of the input rather than failing.
fn tokenize(sql: &str) -> Vec<Tok> {
    let b = sql.as_bytes();
    let len = b.len();
    let mut toks = Vec::new();
    let mut i = 0;

    let skip_quoted = |mut i: usize, close: u8, doubled_escape: bool| -> usize {
        while i < len {
            if b[i] == close {
                if doubled_escape && i + 1 < len && b[i + 1] == close {
                    i += 2;
                    continue;
                }
                return i + 1;
            }
            i += 1;
        }
        len
    };

    while i < len {
        let start = i;
        let kind = match b[i] {
            c if c.is_ascii_whitespace() => {
                i += 1;
                continue;
            }
            b'-' if b.get(i + 1) == Some(&b'-') => {
                while i < len && b[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i = sql[i + 2..].find("*/").map_or(len, |p| i + 2 + p + 2);
                continue;
            }
            b'\'' => {
                i = skip_quoted(i + 1, b'\'', true);
                TokKind::StringLit
            }
            b'"' => {
                i = skip_quoted(i + 1, b'"', true);
                TokKind::QuotedIdent
            }
            b'`' => {
                i = skip_quoted(i + 1, b'`', true);
                TokKind::QuotedIdent
            }
            b'[' => {
                i = skip_quoted(i + 1, b']', false);
                TokKind::QuotedIdent
            }
            b'(' => {
                i += 1;
                TokKind::LParen
            }
            b')' => {
                i += 1;
                TokKind::RParen
            }
            b',' => {
                i += 1;
                TokKind::Comma
            }
            c if c.is_ascii_alphanumeric() || c == b'_' || c == b'$' || c >= 0x80 => {
                while i < len
                    && (b[i].is_ascii_alphanumeric()
                        || b[i] == b'_'
                        || b[i] == b'$'
                        || b[i] >= 0x80)
                {
                    i += 1;
                }
                TokKind::Word
            }
            _ => {
                // Advance a whole UTF-8 char so slices stay on char boundaries.
                i += sql[i..].chars().next().map_or(1, char::len_utf8);
                TokKind::Other
            }
        };
        toks.push(Tok {
            kind,
            start,
            end: i,
        });
    }
    toks
}

fn is_word(sql: &str, tok: &Tok, word: &str) -> bool {
    tok.kind == TokKind::Word && sql[tok.start..tok.end].eq_ignore_ascii_case(word)
}

/// Return the unquoted name for an identifier-like token, or `None` if it isn't one.
fn ident_name(sql: &str, tok: &Tok) -> Option<String> {
    let text = &sql[tok.start..tok.end];
    match tok.kind {
        TokKind::Word => Some(text.to_owned()),
        TokKind::QuotedIdent | TokKind::StringLit => {
            let open = text.as_bytes()[0];
            let close = if open == b'[' { b']' } else { open };
            let inner = text.strip_prefix(open as char).unwrap_or(text);
            let inner = inner.strip_suffix(close as char).unwrap_or(inner);
            Some(if open == b'[' {
                inner.to_owned()
            } else {
                let c = open as char;
                inner.replace(&format!("{c}{c}"), &c.to_string())
            })
        }
        _ => None,
    }
}

/// Index of the token closing the paren opened at `open`, or `None` if unbalanced.
fn matching_paren(toks: &[Tok], open: usize) -> Option<usize> {
    let mut depth = 0usize;
    for (j, t) in toks.iter().enumerate().skip(open) {
        match t.kind {
            TokKind::LParen => depth += 1,
            TokKind::RParen => {
                depth -= 1;
                if depth == 0 {
                    return Some(j);
                }
            }
            _ => {}
        }
    }
    None
}

/// Extract every column-level and table-level CHECK constraint from a SQLite
/// `CREATE TABLE` statement.
pub fn parse_check_constraints(sql: &str) -> Vec<CheckConstraintInfo> {
    let toks = tokenize(sql);

    let Some(body_open) = toks.iter().position(|t| t.kind == TokKind::LParen) else {
        return vec![];
    };
    // Virtual tables (`USING fts5(...)`) take module arguments, not column definitions.
    if toks[..body_open].iter().any(|t| is_word(sql, t, "VIRTUAL")) {
        return vec![];
    }
    let body_close = matching_paren(&toks, body_open).unwrap_or(toks.len());

    let mut defs: Vec<&[Tok]> = Vec::new();
    let mut depth = 0usize;
    let mut def_start = body_open + 1;
    for (j, tok) in toks.iter().enumerate().take(body_close).skip(body_open + 1) {
        match tok.kind {
            TokKind::LParen => depth += 1,
            TokKind::RParen => depth = depth.saturating_sub(1),
            TokKind::Comma if depth == 0 => {
                defs.push(&toks[def_start..j]);
                def_start = j + 1;
            }
            _ => {}
        }
    }
    defs.push(&toks[def_start..body_close]);

    const TABLE_CONSTRAINT_STARTS: [&str; 5] =
        ["CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN"];

    let mut result = Vec::new();
    for def in defs {
        let Some(first) = def.first() else { continue };
        let is_table_constraint = TABLE_CONSTRAINT_STARTS
            .iter()
            .any(|kw| is_word(sql, first, kw));
        let (column_name, scan_from) = if is_table_constraint {
            (None, 0)
        } else {
            (ident_name(sql, first), 1)
        };

        let mut pending_name: Option<String> = None;
        let mut j = scan_from;
        while j < def.len() {
            let t = &def[j];
            if t.kind == TokKind::LParen {
                // Skip type arguments, DEFAULT (...), REFERENCES t(...), AS (...), etc.
                j = matching_paren(def, j).map_or(def.len(), |k| k + 1);
                pending_name = None;
                continue;
            }
            if is_word(sql, t, "CONSTRAINT") {
                pending_name = def.get(j + 1).and_then(|n| ident_name(sql, n));
                j += 2;
                continue;
            }
            if is_word(sql, t, "CHECK") && def.get(j + 1).map(|n| n.kind) == Some(TokKind::LParen) {
                let open = j + 1;
                let Some(close) = matching_paren(def, open) else {
                    break;
                };
                result.push(CheckConstraintInfo {
                    name: pending_name.take(),
                    column_name: column_name.clone(),
                    expression: sql[def[open].end..def[close].start].trim().to_owned(),
                });
                j = close + 1;
                continue;
            }
            pending_name = None;
            j += 1;
        }
    }
    result
}

/// Return the CREATE TABLE / CREATE VIEW DDL from sqlite_master.
pub async fn get_ddl(pool: &SqlitePool, table: &str) -> Result<String, RowmanceError> {
    let ddl: Option<String> = sqlx::query_scalar(
        "SELECT sql FROM sqlite_master WHERE name = ? AND type IN ('table', 'view')",
    )
    .bind(table)
    .fetch_optional(pool)
    .await?;

    Ok(ddl.unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn check(name: Option<&str>, column: Option<&str>, expr: &str) -> CheckConstraintInfo {
        CheckConstraintInfo {
            name: name.map(str::to_owned),
            column_name: column.map(str::to_owned),
            expression: expr.to_owned(),
        }
    }

    #[test]
    fn no_checks() {
        assert!(parse_check_constraints("CREATE TABLE t (a INTEGER, b TEXT)").is_empty());
    }

    #[test]
    fn empty_or_malformed_input() {
        assert!(parse_check_constraints("").is_empty());
        assert!(parse_check_constraints("CREATE TABLE t").is_empty());
        assert!(parse_check_constraints("CREATE TABLE t (a CHECK").is_empty());
        assert!(parse_check_constraints("CREATE TABLE t (a CHECK (a > 0").is_empty());
    }

    #[test]
    fn column_level_check() {
        assert_eq!(
            parse_check_constraints("CREATE TABLE t (a INTEGER CHECK (a > 0), b TEXT)"),
            vec![check(None, Some("a"), "a > 0")]
        );
    }

    #[test]
    fn column_level_named_check() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (a INTEGER NOT NULL CONSTRAINT a_positive CHECK (a > 0))"
            ),
            vec![check(Some("a_positive"), Some("a"), "a > 0")]
        );
    }

    #[test]
    fn table_level_checks_named_and_unnamed() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (a INT, b INT, CHECK (a < b), CONSTRAINT b_small CHECK (b < 10))"
            ),
            vec![
                check(None, None, "a < b"),
                check(Some("b_small"), None, "b < 10"),
            ]
        );
    }

    #[test]
    fn keywords_are_case_insensitive_and_spacing_is_optional() {
        assert_eq!(
            parse_check_constraints("create table t(a int check(a>0),constraint c check(a<9))"),
            vec![check(None, Some("a"), "a>0"), check(Some("c"), None, "a<9")]
        );
    }

    #[test]
    fn nested_parentheses() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (a INT CHECK ((a > 0 AND (a < 10 OR a IN (20, 30))) AND abs(a) = a))"
            ),
            vec![check(
                None,
                Some("a"),
                "(a > 0 AND (a < 10 OR a IN (20, 30))) AND abs(a) = a"
            )]
        );
    }

    #[test]
    fn string_literals_with_parens_commas_and_keyword() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (s TEXT CHECK (s IN ('a)', '(b', 'it''s, CHECK (x)')), n INT)"
            ),
            vec![check(
                None,
                Some("s"),
                "s IN ('a)', '(b', 'it''s, CHECK (x)')"
            )]
        );
    }

    #[test]
    fn default_string_containing_check_is_ignored() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (s TEXT DEFAULT 'CHECK (1)', d TEXT DEFAULT ('x CHECK(2)'))"
            ),
            vec![]
        );
    }

    #[test]
    fn quoted_identifiers() {
        assert_eq!(
            parse_check_constraints(
                r#"CREATE TABLE "we(ird" ("my ""col""" INT CONSTRAINT "c (1)" CHECK ("my ""col""" > 0), [br)acket] INT CHECK ([br)acket] <> 0), `back``tick` INT CHECK (`back``tick` < 5), "check" INT CHECK ("check" IS NOT NULL))"#
            ),
            vec![
                check(Some("c (1)"), Some(r#"my "col""#), r#""my ""col""" > 0"#),
                check(None, Some("br)acket"), "[br)acket] <> 0"),
                check(None, Some("back`tick"), "`back``tick` < 5"),
                check(None, Some("check"), r#""check" IS NOT NULL"#),
            ]
        );
    }

    #[test]
    fn string_literal_names() {
        assert_eq!(
            parse_check_constraints("CREATE TABLE t ('a' INT CONSTRAINT 'c''1' CHECK (a > 0))"),
            vec![check(Some("c'1"), Some("a"), "a > 0")]
        );
    }

    #[test]
    fn comments_are_skipped() {
        let sql = "CREATE TABLE t ( -- CHECK (fake1)\n\
                   a INT /* CHECK (fake2) */ CHECK /* c */ (a > 0), -- trailing, CHECK (x)\n\
                   b INT CONSTRAINT /* n */ named -- n2\n CHECK (b > 0)\n)";
        assert_eq!(
            parse_check_constraints(sql),
            vec![
                check(None, Some("a"), "a > 0"),
                check(Some("named"), Some("b"), "b > 0"),
            ]
        );
    }

    #[test]
    fn comment_inside_expression_is_kept_verbatim() {
        assert_eq!(
            parse_check_constraints("CREATE TABLE t (a INT CHECK (a > 0 /* positive */))"),
            vec![check(None, Some("a"), "a > 0 /* positive */")]
        );
    }

    #[test]
    fn multiline_expression_is_trimmed() {
        assert_eq!(
            parse_check_constraints("CREATE TABLE t (\n  a INT,\n  CHECK (\n    a > 0\n  )\n)"),
            vec![check(None, None, "a > 0")]
        );
    }

    #[test]
    fn multiple_checks_on_one_column() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (a INT CHECK (a > 0) CONSTRAINT lt CHECK (a < 100) NOT NULL)"
            ),
            vec![
                check(None, Some("a"), "a > 0"),
                check(Some("lt"), Some("a"), "a < 100")
            ]
        );
    }

    #[test]
    fn constraint_name_does_not_leak_to_a_later_check() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (a INT CONSTRAINT pk PRIMARY KEY CHECK (a > 0), \
                 CONSTRAINT u UNIQUE (a) CHECK (a < 5))"
            ),
            vec![check(None, Some("a"), "a > 0"), check(None, None, "a < 5")]
        );
    }

    #[test]
    fn table_constraints_without_separating_commas() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (a INT, b INT, CHECK (a > 0) CONSTRAINT c2 CHECK (b > 0) UNIQUE (a))"
            ),
            vec![check(None, None, "a > 0"), check(Some("c2"), None, "b > 0")]
        );
    }

    #[test]
    fn other_parenthesised_clauses_are_skipped() {
        let sql = "CREATE TABLE t (\
                   a DECIMAL(10, 2) CHECK (a >= 0), \
                   b INT GENERATED ALWAYS AS (a * 2) STORED CHECK (b < 1000), \
                   c INT REFERENCES other(id) ON DELETE CASCADE, \
                   d TEXT DEFAULT (lower('CHECK')), \
                   PRIMARY KEY (a, b), \
                   FOREIGN KEY (c) REFERENCES other (id), \
                   CONSTRAINT both_set CHECK ((a IS NULL) = (b IS NULL))\
                   ) WITHOUT ROWID, STRICT";
        assert_eq!(
            parse_check_constraints(sql),
            vec![
                check(None, Some("a"), "a >= 0"),
                check(None, Some("b"), "b < 1000"),
                check(Some("both_set"), None, "(a IS NULL) = (b IS NULL)"),
            ]
        );
    }

    #[test]
    fn identifiers_merely_containing_check_are_not_constraints() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE checks (check_id INT, checked CHECKSUM, rechecK INT DEFAULT (check_id))"
            ),
            vec![]
        );
    }

    #[test]
    fn case_expression_inside_check() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (k TEXT, v INT, CHECK (CASE WHEN k = 'x' THEN v > 0 ELSE 1 END))"
            ),
            vec![check(None, None, "CASE WHEN k = 'x' THEN v > 0 ELSE 1 END")]
        );
    }

    #[test]
    fn non_ascii_identifiers_and_literals() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TABLE t (prix INT CHECK (prix > 0 AND 'é' <> '€'), ñ INT CHECK (ñ < 3))"
            ),
            vec![
                check(None, Some("prix"), "prix > 0 AND 'é' <> '€'"),
                check(None, Some("ñ"), "ñ < 3"),
            ]
        );
    }

    #[test]
    fn schema_qualified_and_if_not_exists() {
        assert_eq!(
            parse_check_constraints(
                "CREATE TEMP TABLE IF NOT EXISTS main.\"t\" (a INT CHECK (a <> 0))"
            ),
            vec![check(None, Some("a"), "a <> 0")]
        );
    }

    #[test]
    fn virtual_tables_have_no_checks() {
        assert!(parse_check_constraints(
            "CREATE VIRTUAL TABLE docs USING fts5(body, CHECK, tokenize = 'porter')"
        )
        .is_empty());
    }

    #[tokio::test]
    async fn lists_checks_from_a_real_database() {
        let pool = SqlitePool::connect("sqlite::memory:").await.unwrap();
        sqlx::query(
            "CREATE TABLE orders (\n\
               id INTEGER PRIMARY KEY,\n\
               -- status must be one of a fixed set\n\
               status TEXT NOT NULL CONSTRAINT status_valid \
                 CHECK (status IN ('pending', 'shipped (partial)', 'done')),\n\
               qty INT CHECK (qty > 0),\n\
               CHECK (id > 0 OR qty IS NULL)\n\
             )",
        )
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query("CREATE TABLE plain (a INT)")
            .execute(&pool)
            .await
            .unwrap();

        // The parsed expressions are the ones SQLite actually enforces.
        let bad = sqlx::query("INSERT INTO orders (id, status, qty) VALUES (1, 'lost', 1)")
            .execute(&pool)
            .await
            .unwrap_err();
        assert!(bad.to_string().contains("status_valid"), "{bad}");

        assert_eq!(
            list_check_constraints(&pool, "ORDERS").await.unwrap(),
            vec![
                check(
                    Some("status_valid"),
                    Some("status"),
                    "status IN ('pending', 'shipped (partial)', 'done')"
                ),
                check(None, Some("qty"), "qty > 0"),
                check(None, None, "id > 0 OR qty IS NULL"),
            ]
        );
        assert!(list_check_constraints(&pool, "plain")
            .await
            .unwrap()
            .is_empty());
        assert!(list_check_constraints(&pool, "missing")
            .await
            .unwrap()
            .is_empty());
    }
}
