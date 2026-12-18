/// Tauri commands for charts saved by the user. A saved chart keeps the SQL
/// that feeds it (`query`) and its chart settings (`config`); both are JSON
/// owned by the frontend, and the chart is re-drawn from fresh data each time
/// it is opened.
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use tauri::State;
use uuid::Uuid;

use crate::error::AppError;

#[derive(Serialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SavedChart {
    pub id: String,
    pub name: String,
    pub connection_id: String,
    pub query: serde_json::Value,
    pub config: serde_json::Value,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SavedChartInput {
    pub name: String,
    pub connection_id: String,
    pub query: serde_json::Value,
    pub config: serde_json::Value,
}

#[derive(sqlx::FromRow)]
struct SavedChartRow {
    id: String,
    name: String,
    connection_id: String,
    query_json: String,
    config_json: String,
    created_at: String,
    updated_at: String,
}

impl From<SavedChartRow> for SavedChart {
    fn from(r: SavedChartRow) -> Self {
        let parse = |s: &str| serde_json::from_str(s).unwrap_or(serde_json::Value::Null);
        Self {
            query: parse(&r.query_json),
            config: parse(&r.config_json),
            id: r.id,
            name: r.name,
            connection_id: r.connection_id,
            created_at: r.created_at,
            updated_at: r.updated_at,
        }
    }
}

fn db_err(e: sqlx::Error) -> AppError {
    AppError::new("DB_ERROR", e.to_string())
}

fn validate(input: &SavedChartInput) -> Result<(), AppError> {
    if input.name.trim().is_empty() {
        return Err(AppError::new("INVALID_INPUT", "A saved chart needs a name"));
    }
    if !input.query.is_object() || !input.config.is_object() {
        return Err(AppError::new(
            "INVALID_INPUT",
            "A saved chart needs its query and settings",
        ));
    }
    Ok(())
}

async fn fetch(sqlite: &SqlitePool, id: &str) -> Result<SavedChart, AppError> {
    sqlx::query_as::<_, SavedChartRow>("SELECT * FROM saved_charts WHERE id = ?")
        .bind(id)
        .fetch_one(sqlite)
        .await
        .map(SavedChart::from)
        .map_err(db_err)
}

#[tauri::command]
pub async fn saved_charts_list(sqlite: State<'_, SqlitePool>) -> Result<Vec<SavedChart>, AppError> {
    let rows = sqlx::query_as::<_, SavedChartRow>(
        "SELECT * FROM saved_charts ORDER BY name COLLATE NOCASE",
    )
    .fetch_all(sqlite.inner())
    .await
    .map_err(db_err)?;
    Ok(rows.into_iter().map(SavedChart::from).collect())
}

#[tauri::command]
pub async fn saved_charts_create(
    sqlite: State<'_, SqlitePool>,
    input: SavedChartInput,
) -> Result<SavedChart, AppError> {
    validate(&input)?;
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "INSERT INTO saved_charts (id, name, connection_id, query_json, config_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(&id)
    .bind(input.name.trim())
    .bind(&input.connection_id)
    .bind(input.query.to_string())
    .bind(input.config.to_string())
    .bind(&now)
    .bind(&now)
    .execute(sqlite.inner())
    .await
    .map_err(db_err)?;
    fetch(sqlite.inner(), &id).await
}

#[tauri::command]
pub async fn saved_charts_update(
    sqlite: State<'_, SqlitePool>,
    id: String,
    input: SavedChartInput,
) -> Result<SavedChart, AppError> {
    validate(&input)?;
    let now = chrono::Utc::now().to_rfc3339();
    sqlx::query(
        "UPDATE saved_charts
         SET name = ?, connection_id = ?, query_json = ?, config_json = ?, updated_at = ?
         WHERE id = ?",
    )
    .bind(input.name.trim())
    .bind(&input.connection_id)
    .bind(input.query.to_string())
    .bind(input.config.to_string())
    .bind(&now)
    .bind(&id)
    .execute(sqlite.inner())
    .await
    .map_err(db_err)?;
    fetch(sqlite.inner(), &id).await
}

#[tauri::command]
pub async fn saved_charts_delete(
    sqlite: State<'_, SqlitePool>,
    id: String,
) -> Result<(), AppError> {
    sqlx::query("DELETE FROM saved_charts WHERE id = ?")
        .bind(&id)
        .execute(sqlite.inner())
        .await
        .map_err(db_err)?;
    Ok(())
}
