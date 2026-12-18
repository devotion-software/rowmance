/// SQL text utilities shared across command handlers.
/// Mirrors the logic in the frontend's `src/lib/utils/sql.ts` (`statementSegments`);
/// keep the two in step.
///
/// Split a SQL document into statements. Statements end at the delimiter (`;`
/// by default) outside strings, quoted identifiers, comments and dollar-quoted
/// bodies (`$$ … $$`, `$tag$ … $tag$`). Also understands `DELIMITER //` lines,
/// `BEGIN … END` bodies of CREATE TRIGGER / PROCEDURE / FUNCTION / EVENT, and
/// SQL Server's `GO` batch separator on a line of its own, and Oracle's `/` on a
/// line of its own (while one follows, a CREATE TRIGGER / PROCEDURE / FUNCTION
/// runs up to it, so semicolons in its declarations don't end it).
pub fn split_sql_statements(sql: &str) -> Vec<String> {
    const COMPOUND_OBJECTS: [&str; 5] = ["TRIGGER", "PROCEDURE", "PROC", "FUNCTION", "EVENT"];
    const END_IGNORED: [&str; 4] = ["IF", "LOOP", "WHILE", "REPEAT"];
    const BEGIN_NOT_BLOCK: [&str; 3] = ["TRAN", "TRANSACTION", "DISTRIBUTED"];

    let chars: Vec<char> = sql.chars().collect();
    let len = chars.len();
    let is_ident_start = |c: Option<&char>| c.is_some_and(|c| c.is_ascii_alphabetic() || *c == '_');
    let is_ident_char =
        |c: Option<&char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '$');
    let line_end = |pos: usize| -> usize {
        let mut k = pos;
        while k < len && chars[k] != '\n' {
            k += 1;
        }
        k
    };
    let at_line_start = |pos: usize| -> bool {
        let mut k = pos;
        while k > 0 && (chars[k - 1] == ' ' || chars[k - 1] == '\t') {
            k -= 1;
        }
        k == 0 || chars[k - 1] == '\n'
    };
    // The next word after `pos` (skipping whitespace), upper-cased.
    let next_word = |pos: usize| -> String {
        let mut k = pos;
        while k < len && chars[k].is_whitespace() {
            k += 1;
        }
        let start = k;
        while k < len && (chars[k].is_ascii_alphabetic() || chars[k] == '_') {
            k += 1;
        }
        chars[start..k].iter().collect::<String>().to_uppercase()
    };

    let is_compound = |head: &[String]| {
        head.first().is_some_and(|w| w == "CREATE")
            && head
                .iter()
                .skip(1)
                .any(|w| COMPOUND_OBJECTS.contains(&w.as_str()))
    };
    // Whether a line holding only `/` comes after `pos`.
    let slash_line_after = |pos: usize| -> bool {
        let rest: String = chars[pos..].iter().collect();
        rest.lines().any(|l| l.trim() == "/")
    };

    let mut statements: Vec<String> = Vec::new();
    let mut delimiter: Vec<char> = vec![';'];
    let mut seg_start = 0usize;
    let mut depth = 0i32;
    let mut head: Vec<String> = Vec::new();
    let mut i = 0usize;

    let push = |statements: &mut Vec<String>, from: usize, to: usize| {
        let text: String = chars[from..to].iter().collect();
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            statements.push(trimmed.to_owned());
        }
    };

    while i < len {
        let ch = chars[i];
        let next = chars.get(i + 1).copied();

        if at_line_start(i) {
            let end = line_end(i);
            let line: String = chars[i..end].iter().collect();
            let upper = line.to_uppercase();
            let before: String = chars[seg_start..i].iter().collect();
            if upper.starts_with("DELIMITER") && before.trim().is_empty() {
                let rest = &line["DELIMITER".len()..];
                if rest.starts_with([' ', '\t']) {
                    if let Some(d) = rest.split_whitespace().next() {
                        delimiter = d.chars().collect();
                        i = end;
                        seg_start = i;
                        depth = 0;
                        head.clear();
                        continue;
                    }
                }
            }
            let bare = upper.trim_end();
            if bare == "GO" || bare.trim_start() == "/" {
                push(&mut statements, seg_start, i);
                i = end;
                seg_start = i;
                depth = 0;
                head.clear();
                continue;
            }
        }

        // Block comment: /* ... */
        if ch == '/' && next == Some('*') {
            i += 2;
            while i < len && !(chars[i] == '*' && chars.get(i + 1) == Some(&'/')) {
                i += 1;
            }
            i = (i + 2).min(len);
            continue;
        }
        // Single-line comment: -- ...
        if ch == '-' && next == Some('-') {
            i = line_end(i);
            continue;
        }
        // Quoted strings and identifiers, with doubled-quote escapes.
        if ch == '\'' || ch == '"' || ch == '`' {
            i += 1;
            while i < len {
                if chars[i] == ch && chars.get(i + 1) == Some(&ch) {
                    i += 2;
                } else if chars[i] == ch {
                    i += 1;
                    break;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        // Dollar-quoted body: $$ ... $$ or $tag$ ... $tag$
        if ch == '$' && (i == 0 || !is_ident_char(chars.get(i - 1))) && delimiter != ['$', '$'] {
            let mut k = i + 1;
            if is_ident_start(chars.get(k)) {
                while k < len && (chars[k].is_ascii_alphanumeric() || chars[k] == '_') {
                    k += 1;
                }
            }
            if chars.get(k) == Some(&'$') {
                let tag = &chars[i..=k];
                let mut j = k + 1;
                let mut found = len;
                while j + tag.len() <= len {
                    if &chars[j..j + tag.len()] == tag {
                        found = j + tag.len();
                        break;
                    }
                    j += 1;
                }
                i = found;
                continue;
            }
        }
        // Keywords: track the statement head and BEGIN/CASE … END nesting.
        if is_ident_start(Some(&ch)) && (i == 0 || !is_ident_char(chars.get(i - 1))) {
            let mut j = i + 1;
            while j < len && is_ident_char(chars.get(j)) {
                j += 1;
            }
            let word: String = chars[i..j].iter().collect::<String>().to_uppercase();
            if head.len() < 8 {
                head.push(word.clone());
            }
            let compound = is_compound(&head);
            if word == "BEGIN" && compound {
                if !BEGIN_NOT_BLOCK.contains(&next_word(j).as_str()) {
                    depth += 1;
                }
            } else if word == "CASE" && depth > 0 {
                depth += 1;
            } else if word == "END" && depth > 0 && !END_IGNORED.contains(&next_word(j).as_str()) {
                depth -= 1;
            }
            i = j;
            continue;
        }
        // Statement delimiter (not inside a routine that a later `/` line ends)
        if depth == 0
            && i + delimiter.len() <= len
            && chars[i..i + delimiter.len()] == delimiter[..]
            && !(is_compound(&head) && slash_line_after(i))
        {
            push(&mut statements, seg_start, i);
            i += delimiter.len();
            seg_start = i;
            depth = 0;
            head.clear();
            continue;
        }
        i += 1;
    }
    push(&mut statements, seg_start, len);
    statements
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routine_bodies_stay_together() {
        let sql = "CREATE TRIGGER t BEFORE INSERT ON a FOR EACH ROW\nBEGIN\n  IF NEW.x > 1 THEN SET NEW.y = CASE WHEN NEW.x > 5 THEN 1 ELSE 2 END; END IF;\n  SET NEW.z = 1;\nEND;\nSELECT 1;";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].ends_with("END"));
        assert_eq!(stmts[1], "SELECT 1");
    }

    #[test]
    fn delimiter_lines() {
        let sql = "DELIMITER //\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END//\nDELIMITER ;\nCALL p();";
        assert_eq!(
            split_sql_statements(sql),
            vec![
                "CREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END",
                "CALL p()"
            ]
        );
    }

    #[test]
    fn oracle_slash_blocks() {
        let sql = "CREATE OR REPLACE PROCEDURE p IS\n  v NUMBER;\nBEGIN\n  v := 1;\nEND;\n/\nSELECT 1 FROM dual;";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].starts_with("CREATE OR REPLACE PROCEDURE"));
        assert!(stmts[0].ends_with("END;"));
        assert_eq!(stmts[1], "SELECT 1 FROM dual");
    }

    #[test]
    fn dollar_quotes_and_go() {
        let sql = "CREATE FUNCTION f() RETURNS int AS $body$ BEGIN RETURN 1; END; $body$ LANGUAGE plpgsql; SELECT $1;";
        assert_eq!(split_sql_statements(sql).len(), 2);
        let sql =
            "CREATE PROCEDURE p AS\nBEGIN\n  BEGIN TRANSACTION;\n  COMMIT;\nEND\nGO\nSELECT 1";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 2);
        assert_eq!(stmts[1], "SELECT 1");
        assert_eq!(
            split_sql_statements("BEGIN; UPDATE a SET x = 1; COMMIT;"),
            vec!["BEGIN", "UPDATE a SET x = 1", "COMMIT"]
        );
    }

    #[test]
    fn splits_simple_statements() {
        let sql = "SELECT 1; SELECT 2;";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts, vec!["SELECT 1", "SELECT 2"]);
    }

    #[test]
    fn ignores_semicolons_in_strings() {
        let sql = "SELECT 'a;b'; SELECT 2;";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts, vec!["SELECT 'a;b'", "SELECT 2"]);
    }

    #[test]
    fn ignores_semicolons_in_block_comments() {
        let sql = "/* comment; here */ SELECT 1;";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts.len(), 1);
        assert!(stmts[0].contains("SELECT 1"));
    }

    #[test]
    fn trailing_statement_without_semicolon() {
        let sql = "SELECT 1";
        let stmts = split_sql_statements(sql);
        assert_eq!(stmts, vec!["SELECT 1"]);
    }

    #[test]
    fn empty_input() {
        assert!(split_sql_statements("").is_empty());
        assert!(split_sql_statements("  ").is_empty());
    }

    // ── Additional tests requested in audit ──────────────────────────────────

    #[test]
    fn single_statement_no_semicolon_returns_one() {
        let stmts = split_sql_statements("SELECT id FROM users");
        assert_eq!(stmts.len(), 1);
        assert_eq!(stmts[0], "SELECT id FROM users");
    }

    #[test]
    fn two_semicolon_separated_statements_returns_two() {
        let stmts = split_sql_statements("SELECT 1; SELECT 2");
        assert_eq!(stmts.len(), 2);
        assert_eq!(stmts[0], "SELECT 1");
        assert_eq!(stmts[1], "SELECT 2");
    }

    #[test]
    fn semicolon_inside_string_literal_not_a_split_point() {
        let stmts = split_sql_statements("SELECT 'hello;world'");
        assert_eq!(stmts.len(), 1);
        assert_eq!(stmts[0], "SELECT 'hello;world'");
    }

    #[test]
    fn semicolon_inside_block_comment_not_a_split_point() {
        let stmts = split_sql_statements("/* a;b;c */ SELECT 42");
        assert_eq!(stmts.len(), 1);
        assert!(stmts[0].contains("SELECT 42"));
    }

    #[test]
    fn empty_input_returns_empty_vec() {
        assert!(split_sql_statements("").is_empty());
    }

    #[test]
    fn whitespace_only_statements_are_filtered_out() {
        // Two real statements separated by whitespace-only content.
        let stmts = split_sql_statements("SELECT 1;   ;SELECT 2;");
        // The whitespace-only "statement" in the middle should be dropped.
        assert_eq!(stmts.len(), 2);
        assert_eq!(stmts[0], "SELECT 1");
        assert_eq!(stmts[1], "SELECT 2");
    }

    #[test]
    fn semicolon_inside_line_comment_not_a_split_point() {
        let stmts = split_sql_statements("SELECT 1 -- ignore; this\n; SELECT 2");
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("SELECT 1"));
        assert_eq!(stmts[1], "SELECT 2");
    }

    #[test]
    fn semicolons_inside_backtick_identifiers_not_split_points() {
        let stmts = split_sql_statements("SELECT `col;name` FROM t; SELECT 1");
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("`col;name`"));
    }

    #[test]
    fn double_quoted_identifier_with_escaped_quote_not_split_early() {
        // "col""name" is a valid double-quoted identifier containing an escaped ".
        // A naive parser stops at the first " and treats the semicolon inside as a
        // statement boundary, producing three fragments instead of two.
        let stmts = split_sql_statements(r#"SELECT "col""name" FROM t; SELECT 1"#);
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains(r#""col""name""#));
        assert_eq!(stmts[1], "SELECT 1");
    }

    #[test]
    fn backtick_identifier_with_escaped_backtick_not_split_early() {
        let stmts = split_sql_statements("SELECT `col``name` FROM t; SELECT 1");
        assert_eq!(stmts.len(), 2);
        assert!(stmts[0].contains("`col``name`"));
        assert_eq!(stmts[1], "SELECT 1");
    }
}
