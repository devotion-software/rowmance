/// Tauri command that writes a database (or chosen tables) to a `.sql` dump
/// file: each table's DDL, then its rows as INSERT statements. The file can be
/// run back with the SQL import.
use serde::{Deserialize, Serialize};
use std::io::{BufWriter, Write};
use std::sync::Arc;
use tauri::State;

use crate::connections::pool_manager::ConnectionManager;
use crate::error::AppError;

/// Rows fetched per page while dumping a table's data.
const PAGE_SIZE: u32 = 1000;
/// Rows per multi-row INSERT statement.
const ROWS_PER_INSERT: usize = 100;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpOptions {
    /// Tables (and views) to dump; empty means all of them.
    pub tables: Vec<String>,
    pub structure: bool,
    pub data: bool,
    /// Write a DROP … IF EXISTS before each CREATE.
    pub drop_existing: bool,
    /// MySQL/MariaDB: escape backslashes in string literals.
    pub backslash_escapes: bool,
    /// The connection's engine type ("mysql", "postgres", …).
    pub db_type: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpSummary {
    pub tables: u32,
    pub rows: u64,
}

#[derive(Debug, Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct DumpProgress {
    table: String,
    current: u32,
    total: u32,
    rows: u64,
}

/// A SQL literal for a JSON value from a query result.
pub(crate) fn dump_value(v: &serde_json::Value, booleans: bool, backslashes: bool) -> String {
    let quote = |s: &str| {
        let s = s.replace('\'', "''");
        let s = if backslashes {
            s.replace('\\', "\\\\")
        } else {
            s
        };
        format!("'{s}'")
    };
    match v {
        serde_json::Value::Null => "NULL".to_owned(),
        serde_json::Value::Bool(b) => match (booleans, b) {
            (true, true) => "TRUE".to_owned(),
            (true, false) => "FALSE".to_owned(),
            (false, true) => "1".to_owned(),
            (false, false) => "0".to_owned(),
        },
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => quote(s),
        other => quote(&other.to_string()),
    }
}

/// INSERT statements for `rows`, several rows per statement where the engine
/// allows it (Oracle takes one row per INSERT).
pub(crate) fn insert_statements(
    table_ref: &str,
    columns: &[String],
    rows: &[Vec<String>],
    multi_row: bool,
) -> String {
    let mut out = String::new();
    let cols = columns.join(", ");
    let chunk = if multi_row { ROWS_PER_INSERT } else { 1 };
    for group in rows.chunks(chunk) {
        let values: Vec<String> = group
            .iter()
            .map(|r| format!("({})", r.join(", ")))
            .collect();
        if multi_row {
            out.push_str(&format!(
                "INSERT INTO {table_ref} ({cols}) VALUES\n{};\n",
                values.join(",\n")
            ));
        } else {
            out.push_str(&format!(
                "INSERT INTO {table_ref} ({cols}) VALUES {};\n",
                values[0]
            ));
        }
    }
    out
}

fn io_err(e: std::io::Error) -> AppError {
    AppError::new("IO_ERROR", e.to_string())
}

/// Dump tables of `database` to `file_path`.
#[tauri::command]
pub async fn export_sql_dump(
    app: tauri::AppHandle,
    connections: State<'_, Arc<ConnectionManager>>,
    connection_id: String,
    database: String,
    instance_db: Option<String>,
    file_path: String,
    options: DumpOptions,
) -> Result<DumpSummary, AppError> {
    use tauri::Emitter;

    let engine = connections
        .get_engine(&connection_id)
        .map_err(AppError::from)?;
    let inst = instance_db.as_deref();
    let db_type = options.db_type.as_str();
    let is_sqlite = db_type == "sqlite";
    let is_oracle = db_type == "oracle";
    let booleans = engine.boolean_literals();

    let mut tables = engine
        .list_tables(&database, inst)
        .await
        .map_err(AppError::from)?;
    if !options.tables.is_empty() {
        tables.retain(|t| options.tables.contains(&t.name));
    }
    // Tables before views, so views can refer to them.
    tables.sort_by_key(|t| t.table_type == "view");

    let file = std::fs::File::create(&file_path)
        .map_err(|e| AppError::new("IO_ERROR", format!("Cannot create {file_path}: {e}")))?;
    let mut out = BufWriter::new(file);

    let table_ref = |name: &str| -> String {
        if is_sqlite {
            engine.quote(name)
        } else if db_type == "sqlserver" {
            format!("{}.{}", engine.quote(&database), engine.quote(name))
        } else {
            // Unqualified: the import runs in the database it's imported into.
            engine.quote(name)
        }
    };

    writeln!(out, "-- Rowmance SQL dump").map_err(io_err)?;
    writeln!(out, "-- Database: {database}").map_err(io_err)?;
    writeln!(out, "-- Created: {}", chrono::Utc::now().to_rfc3339()).map_err(io_err)?;
    writeln!(out).map_err(io_err)?;
    match db_type {
        "mysql" | "mariadb" => {
            writeln!(out, "SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\n").map_err(io_err)?
        }
        "sqlite" => writeln!(out, "PRAGMA foreign_keys = OFF;\n").map_err(io_err)?,
        _ => {}
    }

    let total = tables.len() as u32;
    let mut total_rows = 0u64;

    for (i, table) in tables.iter().enumerate() {
        let is_view = table.table_type == "view";
        let reference = table_ref(&table.name);
        let _ = app.emit(
            "export-sql-dump-progress",
            DumpProgress {
                table: table.name.clone(),
                current: i as u32 + 1,
                total,
                rows: total_rows,
            },
        );

        writeln!(
            out,
            "-- {} {}\n",
            if is_view { "View" } else { "Table" },
            table.name
        )
        .map_err(io_err)?;

        if options.structure {
            if options.drop_existing {
                let kind = if is_view { "VIEW" } else { "TABLE" };
                if is_oracle {
                    writeln!(out, "DROP {kind} {reference};").map_err(io_err)?;
                } else {
                    writeln!(out, "DROP {kind} IF EXISTS {reference};").map_err(io_err)?;
                }
            }
            let ddl = engine
                .get_ddl(&database, &table.name, inst)
                .await
                .map_err(AppError::from)?;
            let ddl = ddl.trim_end();
            let terminator = if ddl.ends_with(';') { "" } else { ";" };
            writeln!(out, "{ddl}{terminator}\n").map_err(io_err)?;
        }

        if options.data && !is_view {
            let select = format!("SELECT * FROM {}", {
                if is_sqlite {
                    engine.quote(&table.name)
                } else {
                    format!("{}.{}", engine.quote(&database), engine.quote(&table.name))
                }
            });
            let mut offset = 0u32;
            loop {
                let page = engine
                    .execute(&select, Some(&database), inst, PAGE_SIZE, offset)
                    .await
                    .map_err(AppError::from)?;
                if page.rows.is_empty() {
                    break;
                }
                let columns: Vec<String> =
                    page.columns.iter().map(|c| engine.quote(&c.name)).collect();
                let rows: Vec<Vec<String>> = page
                    .rows
                    .iter()
                    .map(|r| {
                        r.iter()
                            .map(|v| dump_value(v, booleans, options.backslash_escapes))
                            .collect()
                    })
                    .collect();
                out.write_all(
                    insert_statements(&reference, &columns, &rows, !is_oracle).as_bytes(),
                )
                .map_err(io_err)?;
                total_rows += page.rows.len() as u64;
                if (page.rows.len() as u32) < PAGE_SIZE {
                    break;
                }
                offset += PAGE_SIZE;
            }
            writeln!(out).map_err(io_err)?;
        }
    }

    match db_type {
        "mysql" | "mariadb" => writeln!(out, "SET FOREIGN_KEY_CHECKS = 1;").map_err(io_err)?,
        "sqlite" => writeln!(out, "PRAGMA foreign_keys = ON;").map_err(io_err)?,
        _ => {}
    }
    out.flush().map_err(io_err)?;

    Ok(DumpSummary {
        tables: total,
        rows: total_rows,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn values_are_escaped_per_dialect() {
        assert_eq!(dump_value(&json!(null), false, false), "NULL");
        assert_eq!(dump_value(&json!(true), true, false), "TRUE");
        assert_eq!(dump_value(&json!(true), false, false), "1");
        assert_eq!(dump_value(&json!(1.5), false, false), "1.5");
        assert_eq!(dump_value(&json!("O'Brien"), false, false), "'O''Brien'");
        assert_eq!(
            dump_value(&json!("App\\Models"), false, true),
            "'App\\\\Models'"
        );
        assert_eq!(
            dump_value(&json!("App\\Models"), false, false),
            "'App\\Models'"
        );
    }

    #[test]
    fn inserts_are_batched() {
        let rows: Vec<Vec<String>> = (0..150).map(|i| vec![i.to_string()]).collect();
        let sql = insert_statements("`t`", &["`id`".to_owned()], &rows, true);
        assert_eq!(sql.matches("INSERT INTO").count(), 2);
        let sql = insert_statements("\"T\"", &["\"ID\"".to_owned()], &rows[..3], false);
        assert_eq!(sql.matches("INSERT INTO").count(), 3);
    }
}
