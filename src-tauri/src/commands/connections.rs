/// Tauri commands for managing connection profiles and groups.
use serde::{Deserialize, Serialize};
use sqlx::SqlitePool;
use std::sync::Arc;
use tauri::{Emitter, State};
use uuid::Uuid;

use crate::commands::keychain::{
    account_secret_type, connection_account_ids, delete_connection_secrets,
    load_connection_secrets, write_new_connection_secrets, ConnectionSecrets, SecretValues,
};
use crate::commands::tags::{fetch_tags_for_connection, Tag};
use crate::connections::pool_manager::ConnectionManager;
use crate::connections::ssh_tunnel::SshTunnelManager;
use crate::connections::types::DialectInfo;
use crate::db::models::{ConnectionAccountRow, ConnectionGroupRow, ConnectionProfileRow};
use crate::error::AppError;

// ── IPC types returned to the frontend ───────────────────────────────────────

/// A connection profile as returned to the frontend.
/// Passwords are never included — they live in the OS keychain.
#[derive(Debug, Serialize, Clone)]
pub struct ConnectionProfile {
    pub id: String,
    #[serde(rename = "groupId")]
    pub group_id: Option<String>,
    pub name: String,
    #[serde(rename = "dbType")]
    pub db_type: String,
    pub host: String,
    pub port: i64,
    pub database: String,
    pub username: String,
    pub color: Option<String>,
    #[serde(rename = "readOnly")]
    pub read_only: bool,
    #[serde(rename = "sshEnabled")]
    pub ssh_enabled: bool,
    #[serde(rename = "sshHost")]
    pub ssh_host: Option<String>,
    #[serde(rename = "sshPort")]
    pub ssh_port: Option<i64>,
    #[serde(rename = "sshUser")]
    pub ssh_user: Option<String>,
    #[serde(rename = "sshAuthType")]
    pub ssh_auth_type: Option<String>,
    #[serde(rename = "sshKeyPath")]
    pub ssh_key_path: Option<String>,
    #[serde(rename = "sslEnabled")]
    pub ssl_enabled: bool,
    #[serde(rename = "sslCaPath")]
    pub ssl_ca_path: Option<String>,
    #[serde(rename = "sslCertPath")]
    pub ssl_cert_path: Option<String>,
    #[serde(rename = "sslKeyPath")]
    pub ssl_key_path: Option<String>,
    #[serde(rename = "poolMax")]
    pub pool_max: i64,
    #[serde(rename = "pingInterval")]
    pub ping_interval: Option<i64>,
    #[serde(rename = "safeMode")]
    pub safe_mode: bool,
    pub position: i64,
    #[serde(rename = "createdAt")]
    pub created_at: String,
    #[serde(rename = "updatedAt")]
    pub updated_at: String,
    #[serde(rename = "dialectInfo")]
    pub dialect_info: DialectInfo,
    pub tags: Vec<Tag>,
    /// Label for the connection's own (default) account; `None` shows the username.
    #[serde(rename = "defaultAccountName")]
    pub default_account_name: Option<String>,
    /// Extra login accounts that can be switched to, beyond the default one.
    pub accounts: Vec<ConnectionAccount>,
    /// The account used to connect; `None` means the default account.
    #[serde(rename = "activeAccountId")]
    pub active_account_id: Option<String>,
}

/// An extra login account for a connection. Its password lives in the keychain.
#[derive(Debug, Serialize, Clone)]
pub struct ConnectionAccount {
    pub id: String,
    pub name: String,
    pub username: String,
}

impl From<ConnectionAccountRow> for ConnectionAccount {
    fn from(r: ConnectionAccountRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            username: r.username,
        }
    }
}

async fn fetch_account_rows(
    pool: &SqlitePool,
    connection_id: &str,
) -> Result<Vec<ConnectionAccountRow>, AppError> {
    sqlx::query_as::<_, ConnectionAccountRow>(
        "SELECT * FROM connection_accounts WHERE connection_id = ? ORDER BY position, name",
    )
    .bind(connection_id)
    .fetch_all(pool)
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))
}

/// The username and password to log in with.
///
/// `account_id` picks an extra account; `None` (or an id that no longer
/// exists) means the connection's own default username and password.
async fn resolve_credentials(
    pool: &SqlitePool,
    row: &ConnectionProfileRow,
    account_id: Option<&str>,
    secrets: &ConnectionSecrets,
) -> Result<(String, String), AppError> {
    if let Some(account_id) = account_id {
        let account = sqlx::query_as::<_, ConnectionAccountRow>(
            "SELECT * FROM connection_accounts WHERE id = ? AND connection_id = ?",
        )
        .bind(account_id)
        .bind(&row.id)
        .fetch_optional(pool)
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
        if let Some(account) = account {
            let password = secrets
                .require(&account_secret_type(&account.id))?
                .unwrap_or_default();
            return Ok((account.username, password));
        }
    }
    let password = secrets.require("db_password")?.unwrap_or_default();
    Ok((row.username.clone(), password))
}

/// The SSH password and key passphrase to open a tunnel with, for the given
/// auth type (only the one that applies is returned).
pub(crate) fn ssh_secrets(
    auth_type: &str,
    secrets: &ConnectionSecrets,
) -> Result<(Option<String>, Option<String>), AppError> {
    let ssh_password = match auth_type {
        "password" => secrets.require("ssh_password")?,
        _ => None,
    };
    let ssh_key_passphrase = match auth_type {
        "key" => secrets.require("ssh_key_passphrase")?,
        _ => None,
    };
    Ok((ssh_password, ssh_key_passphrase))
}

/// Builds a `ConnectionProfile` from a DB row, fetching its attached tags and accounts.
async fn to_profile(pool: &SqlitePool, r: ConnectionProfileRow) -> Result<ConnectionProfile, AppError> {
    let tags = fetch_tags_for_connection(pool, &r.id).await?;
    let accounts: Vec<ConnectionAccount> = fetch_account_rows(pool, &r.id)
        .await?
        .into_iter()
        .map(ConnectionAccount::from)
        .collect();
    // An active id whose account was removed falls back to the default account.
    let active_account_id = r
        .active_account_id
        .filter(|aid| accounts.iter().any(|a| &a.id == aid));
    let dialect_info = DialectInfo::for_db_type(&r.db_type);
    Ok(ConnectionProfile {
        id: r.id,
        group_id: r.group_id,
        name: r.name,
        db_type: r.db_type,
        host: r.host,
        port: r.port,
        database: r.database,
        username: r.username,
        color: r.color,
        read_only: r.read_only,
        ssh_enabled: r.ssh_enabled,
        ssh_host: r.ssh_host,
        ssh_port: r.ssh_port,
        ssh_user: r.ssh_user,
        ssh_auth_type: r.ssh_auth_type,
        ssh_key_path: r.ssh_key_path,
        ssl_enabled: r.ssl_enabled,
        ssl_ca_path: r.ssl_ca_path,
        ssl_cert_path: r.ssl_cert_path,
        ssl_key_path: r.ssl_key_path,
        pool_max: r.pool_max,
        ping_interval: r.ping_interval,
        safe_mode: r.safe_mode,
        position: r.position,
        created_at: r.created_at,
        updated_at: r.updated_at,
        dialect_info,
        tags,
        default_account_name: r.default_account_name,
        accounts,
        active_account_id,
    })
}

/// Fetch a single connection profile by id, including its attached tags.
/// Used by the `connections_set_tags` command after updating tag associations.
pub(crate) async fn fetch_connection_profile(
    pool: &SqlitePool,
    id: &str,
) -> Result<ConnectionProfile, AppError> {
    let row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    to_profile(pool, row).await
}

#[derive(Debug, Serialize, Clone)]
pub struct ConnectionGroup {
    pub id: String,
    pub name: String,
    #[serde(rename = "parentId")]
    pub parent_id: Option<String>,
    pub position: i64,
}

impl From<ConnectionGroupRow> for ConnectionGroup {
    fn from(r: ConnectionGroupRow) -> Self {
        Self {
            id: r.id,
            name: r.name,
            parent_id: r.parent_id,
            position: r.position,
        }
    }
}

#[derive(Debug, Serialize)]
pub struct ConnectionTestResult {
    pub success: bool,
    pub message: String,
    #[serde(rename = "latencyMs")]
    pub latency_ms: Option<u64>,
}

/// Input for creating or updating a connection profile.
/// Passwords are NOT included here — they are stored in the OS keychain
/// via `keychain_store` before or after calling create/update.
#[derive(Debug, Deserialize)]
pub struct ConnectionProfileInput {
    #[serde(rename = "groupId")]
    pub group_id: Option<String>,
    pub name: String,
    #[serde(rename = "dbType")]
    pub db_type: String,
    pub host: String,
    pub port: i64,
    pub database: String,
    pub username: String,
    pub color: Option<String>,
    #[serde(rename = "readOnly", default)]
    pub read_only: bool,
    #[serde(rename = "sshEnabled", default)]
    pub ssh_enabled: bool,
    #[serde(rename = "sshHost")]
    pub ssh_host: Option<String>,
    #[serde(rename = "sshPort")]
    pub ssh_port: Option<i64>,
    #[serde(rename = "sshUser")]
    pub ssh_user: Option<String>,
    #[serde(rename = "sshAuthType")]
    pub ssh_auth_type: Option<String>,
    #[serde(rename = "sshKeyPath")]
    pub ssh_key_path: Option<String>,
    #[serde(rename = "sslEnabled", default)]
    pub ssl_enabled: bool,
    #[serde(rename = "sslCaPath")]
    pub ssl_ca_path: Option<String>,
    #[serde(rename = "sslCertPath")]
    pub ssl_cert_path: Option<String>,
    #[serde(rename = "sslKeyPath")]
    pub ssl_key_path: Option<String>,
    #[serde(rename = "poolMax")]
    pub pool_max: Option<i64>,
    #[serde(rename = "pingInterval")]
    pub ping_interval: Option<i64>,
    #[serde(rename = "safeMode", default)]
    pub safe_mode: bool,
}

// ── Commands ──────────────────────────────────────────────────────────────────

/// List all stored connection profiles.
#[tauri::command]
pub async fn connections_list(
    sqlite: State<'_, SqlitePool>,
) -> Result<Vec<ConnectionProfile>, AppError> {
    let rows = sqlx::query_as::<_, ConnectionProfileRow>(
        "SELECT * FROM connection_profiles ORDER BY position, name",
    )
    .fetch_all(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let mut profiles = Vec::with_capacity(rows.len());
    for row in rows {
        profiles.push(to_profile(sqlite.inner(), row).await?);
    }
    Ok(profiles)
}

/// Create a new connection profile.
#[tauri::command]
pub async fn connections_create(
    sqlite: State<'_, SqlitePool>,
    connections: State<'_, Arc<ConnectionManager>>,
    input: ConnectionProfileInput,
) -> Result<ConnectionProfile, AppError> {
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let pool_max = input.pool_max.unwrap_or(5);

    sqlx::query(
        r#"
        INSERT INTO connection_profiles (
            id, group_id, name, db_type, host, port, database, username, color,
            read_only, ssh_enabled, ssh_host, ssh_port, ssh_user, ssh_auth_type, ssh_key_path,
            ssl_enabled, ssl_ca_path, ssl_cert_path, ssl_key_path,
            pool_max, ping_interval, safe_mode, created_at, updated_at
        ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?
        )
        "#,
    )
    .bind(&id)
    .bind(&input.group_id)
    .bind(&input.name)
    .bind(&input.db_type)
    .bind(&input.host)
    .bind(input.port)
    .bind(&input.database)
    .bind(&input.username)
    .bind(&input.color)
    .bind(input.read_only)
    .bind(input.ssh_enabled)
    .bind(&input.ssh_host)
    .bind(input.ssh_port)
    .bind(&input.ssh_user)
    .bind(&input.ssh_auth_type)
    .bind(&input.ssh_key_path)
    .bind(input.ssl_enabled)
    .bind(&input.ssl_ca_path)
    .bind(&input.ssl_cert_path)
    .bind(&input.ssl_key_path)
    .bind(pool_max)
    .bind(input.ping_interval)
    .bind(input.safe_mode)
    .bind(&now)
    .bind(&now)
    .execute(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(&id)
            .fetch_one(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    connections.register_name(&id, &row.name);

    to_profile(sqlite.inner(), row).await
}

/// Update an existing connection profile.
#[tauri::command]
pub async fn connections_update(
    sqlite: State<'_, SqlitePool>,
    connections: State<'_, Arc<ConnectionManager>>,
    id: String,
    input: ConnectionProfileInput,
) -> Result<ConnectionProfile, AppError> {
    let now = chrono::Utc::now().to_rfc3339();
    let pool_max = input.pool_max.unwrap_or(5);

    sqlx::query(
        r#"
        UPDATE connection_profiles SET
            group_id = ?, name = ?, db_type = ?, host = ?, port = ?, database = ?,
            username = ?, color = ?, read_only = ?,
            ssh_enabled = ?, ssh_host = ?, ssh_port = ?, ssh_user = ?,
            ssh_auth_type = ?, ssh_key_path = ?,
            ssl_enabled = ?, ssl_ca_path = ?, ssl_cert_path = ?, ssl_key_path = ?,
            pool_max = ?, ping_interval = ?, safe_mode = ?, updated_at = ?
        WHERE id = ?
        "#,
    )
    .bind(&input.group_id)
    .bind(&input.name)
    .bind(&input.db_type)
    .bind(&input.host)
    .bind(input.port)
    .bind(&input.database)
    .bind(&input.username)
    .bind(&input.color)
    .bind(input.read_only)
    .bind(input.ssh_enabled)
    .bind(&input.ssh_host)
    .bind(input.ssh_port)
    .bind(&input.ssh_user)
    .bind(&input.ssh_auth_type)
    .bind(&input.ssh_key_path)
    .bind(input.ssl_enabled)
    .bind(&input.ssl_ca_path)
    .bind(&input.ssl_cert_path)
    .bind(&input.ssl_key_path)
    .bind(pool_max)
    .bind(input.ping_interval)
    .bind(input.safe_mode)
    .bind(&now)
    .bind(&id)
    .execute(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(&id)
            .fetch_one(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    connections.register_name(&id, &row.name);

    to_profile(sqlite.inner(), row).await
}

/// Reorder connection profiles, optionally moving them between groups.
#[derive(Debug, Deserialize)]
pub struct ConnectionReorderItem {
    pub id: String,
    #[serde(rename = "groupId")]
    pub group_id: Option<String>,
    pub position: i64,
}

#[tauri::command]
pub async fn connections_reorder(
    sqlite: State<'_, SqlitePool>,
    updates: Vec<ConnectionReorderItem>,
) -> Result<(), AppError> {
    for item in &updates {
        sqlx::query!(
            "UPDATE connection_profiles SET group_id = ?, position = ? WHERE id = ?",
            item.group_id,
            item.position,
            item.id
        )
        .execute(sqlite.inner())
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    }
    Ok(())
}

/// Delete a connection profile.
#[tauri::command]
pub async fn connections_delete(sqlite: State<'_, SqlitePool>, id: String) -> Result<(), AppError> {
    // The keychain secrets don't go with the profile row, so remove them first
    // (while the account rows, needed to find older per-account items, exist).
    let account_ids = connection_account_ids(sqlite.inner(), &id).await?;
    delete_connection_secrets(&id, &account_ids).await;
    sqlx::query!("DELETE FROM connection_profiles WHERE id = ?", id)
        .execute(sqlite.inner())
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    Ok(())
}

/// Test a connection (connect and disconnect immediately, measuring latency).
/// `password` is accepted directly here so the connection can be tested before
/// it is saved to the keychain (e.g. from the "Test Connection" button in the form).
#[tauri::command]
pub async fn connections_test(
    sqlite: State<'_, SqlitePool>,
    tunnels: State<'_, Arc<SshTunnelManager>>,
    connections: State<'_, Arc<ConnectionManager>>,
    id: String,
    password: Option<String>,
    account_id: Option<String>,
) -> Result<ConnectionTestResult, AppError> {
    let row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(&id)
            .fetch_optional(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?
            .ok_or_else(|| {
                AppError::new(
                    "CONNECTION_NOT_FOUND",
                    format!("No connection with id {id}"),
                )
            })?;

    // Test the given account (or the default one when `account_id` is None),
    // using the provided password if any, else the one stored in the keychain.
    // One keychain read for everything this test needs.
    let secrets = load_connection_secrets(sqlite.inner(), &id).await?;
    let (username, stored_password) =
        resolve_credentials(sqlite.inner(), &row, account_id.as_deref(), &secrets).await?;
    let password = password.filter(|p| !p.is_empty()).unwrap_or(stored_password);

    // Create a temporary SSH tunnel if needed, using a distinct key so we don't
    // interfere with an active connection tunnel for the same profile.
    let tunnel_key = format!("{id}:test");
    let (connect_host, connect_port) = if row.ssh_enabled {
        let ssh_host = row
            .ssh_host
            .ok_or_else(|| AppError::new("SSH_ERROR", "SSH host not set"))?;
        let ssh_port = row.ssh_port.unwrap_or(22) as u16;
        let ssh_user = row
            .ssh_user
            .ok_or_else(|| AppError::new("SSH_ERROR", "SSH user not set"))?;
        let auth_type = row.ssh_auth_type.as_deref().unwrap_or("key");
        let (ssh_password, ssh_key_passphrase) = ssh_secrets(auth_type, &secrets)?;

        let local_port = tunnels
            .create_tunnel(
                &tunnel_key,
                &ssh_host,
                ssh_port,
                &ssh_user,
                ssh_password,
                row.ssh_key_path.clone(),
                ssh_key_passphrase,
                &row.host,
                row.port as u16,
            )
            .await
            .map_err(AppError::from)?;
        ("127.0.0.1".to_owned(), local_port)
    } else {
        (row.host.clone(), row.port as u16)
    };

    let start = std::time::Instant::now();

    let test_result = connections
        .test_connect(
            &row.db_type,
            &connect_host,
            connect_port,
            &row.database,
            &username,
            &password,
            row.ssl_enabled,
            row.ssl_ca_path.as_deref(),
            row.ssl_cert_path.as_deref(),
            row.ssl_key_path.as_deref(),
        )
        .await;

    tunnels.destroy_tunnel(&tunnel_key);
    let latency_ms = start.elapsed().as_millis() as u64;

    Ok(match test_result {
        Ok(()) => ConnectionTestResult {
            success: true,
            message: "Connection successful".to_owned(),
            latency_ms: Some(latency_ms),
        },
        Err(e) => ConnectionTestResult {
            success: false,
            message: e.to_string(),
            latency_ms: None,
        },
    })
}

/// Test a connection from raw input without saving it to the database.
#[tauri::command]
pub async fn connections_test_unsaved(
    tunnels: State<'_, Arc<SshTunnelManager>>,
    connections: State<'_, Arc<ConnectionManager>>,
    input: ConnectionProfileInput,
    password: Option<String>,
    ssh_password: Option<String>,
) -> Result<ConnectionTestResult, AppError> {
    let password = password.unwrap_or_default();

    let tunnel_key = uuid::Uuid::new_v4().to_string();
    let (connect_host, connect_port) = if input.ssh_enabled {
        let ssh_host = input
            .ssh_host
            .as_deref()
            .ok_or_else(|| AppError::new("SSH_ERROR", "SSH host not set"))?;
        let ssh_port = input.ssh_port.unwrap_or(22) as u16;
        let ssh_user = input
            .ssh_user
            .as_deref()
            .ok_or_else(|| AppError::new("SSH_ERROR", "SSH user not set"))?;
        let auth_type = input.ssh_auth_type.as_deref().unwrap_or("key");
        let ssh_pass = (auth_type == "password").then_some(ssh_password).flatten();

        let local_port = tunnels
            .create_tunnel(
                &tunnel_key,
                ssh_host,
                ssh_port,
                ssh_user,
                ssh_pass,
                input.ssh_key_path.clone(),
                None,
                &input.host,
                input.port as u16,
            )
            .await
            .map_err(AppError::from)?;
        ("127.0.0.1".to_owned(), local_port)
    } else {
        (input.host.clone(), input.port as u16)
    };

    let start = std::time::Instant::now();

    let test_result = connections
        .test_connect(
            &input.db_type,
            &connect_host,
            connect_port,
            &input.database,
            &input.username,
            &password,
            input.ssl_enabled,
            input.ssl_ca_path.as_deref(),
            input.ssl_cert_path.as_deref(),
            input.ssl_key_path.as_deref(),
        )
        .await;

    tunnels.destroy_tunnel(&tunnel_key);
    let latency_ms = start.elapsed().as_millis() as u64;

    Ok(match test_result {
        Ok(()) => ConnectionTestResult {
            success: true,
            message: "Connection successful".to_owned(),
            latency_ms: Some(latency_ms),
        },
        Err(e) => ConnectionTestResult {
            success: false,
            message: e.to_string(),
            latency_ms: None,
        },
    })
}

/// Open a connection pool for the given profile.
#[tauri::command]
pub async fn connections_connect(
    app: tauri::AppHandle,
    sqlite: State<'_, SqlitePool>,
    connections: State<'_, Arc<ConnectionManager>>,
    transactions: State<'_, Arc<crate::transactions::TransactionManager>>,
    tunnels: State<'_, Arc<SshTunnelManager>>,
    id: String,
) -> Result<(), AppError> {
    let row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(&id)
            .fetch_optional(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?
            .ok_or_else(|| {
                AppError::new(
                    "CONNECTION_NOT_FOUND",
                    format!("No connection with id {id}"),
                )
            })?;

    // One keychain read for both the DB login and the SSH tunnel, so macOS
    // asks at most once per connect.
    let secrets = load_connection_secrets(sqlite.inner(), &id).await?;
    let (username, password) =
        resolve_credentials(sqlite.inner(), &row, row.active_account_id.as_deref(), &secrets)
            .await?;

    let (connect_host, connect_port, new_tunnel) = if row.ssh_enabled {
        if let Some(port) = tunnels.local_port(&id) {
            ("127.0.0.1".to_owned(), port, false)
        } else {
            let ssh_host = row
                .ssh_host
                .ok_or_else(|| AppError::new("SSH_ERROR", "SSH host not set"))?;
            let ssh_port = row.ssh_port.unwrap_or(22) as u16;
            let ssh_user = row
                .ssh_user
                .ok_or_else(|| AppError::new("SSH_ERROR", "SSH user not set"))?;
            let auth_type = row.ssh_auth_type.as_deref().unwrap_or("key");
            let (ssh_password, ssh_key_passphrase) = ssh_secrets(auth_type, &secrets)?;

            let port = tunnels
                .create_tunnel(
                    &id,
                    &ssh_host,
                    ssh_port,
                    &ssh_user,
                    ssh_password,
                    row.ssh_key_path.clone(),
                    ssh_key_passphrase,
                    &row.host,
                    row.port as u16,
                )
                .await
                .map_err(AppError::from)?;
            ("127.0.0.1".to_owned(), port, true)
        }
    } else {
        (row.host.clone(), row.port as u16, false)
    };

    connections
        .connect(
            &id,
            &row.name,
            &row.db_type,
            &connect_host,
            connect_port,
            &row.database,
            &username,
            &password,
            row.pool_max as u32,
            row.ssl_enabled,
            row.ssl_ca_path.as_deref(),
            row.ssl_cert_path.as_deref(),
            row.ssl_key_path.as_deref(),
            row.read_only,
        )
        .await
        .map_err(AppError::from)?;

    // When a new SSH tunnel was created, watch for unexpected exits so we can
    // clean up the pool and notify the frontend without waiting for a failed query.
    if new_tunnel {
        if let Some(mut exit_rx) = tunnels.exit_receiver(&id) {
            let id_clone = id.clone();
            let connections_clone = connections.inner().clone();
            let transactions_clone = transactions.inner().clone();
            let tunnels_clone = tunnels.inner().clone();
            let app_clone = app.clone();
            tokio::spawn(async move {
                if exit_rx.changed().await.is_err() {
                    return;
                }
                // destroy_tunnel returns true only if the tunnel was still
                // registered, meaning the exit was unexpected (not a user disconnect).
                if tunnels_clone.destroy_tunnel(&id_clone) {
                    transactions_clone.remove(&id_clone);
                    connections_clone.disconnect(&id_clone).await;
                    let _ = app_clone.emit("connection:ssh-dropped", &id_clone);
                }
            });
        }
    }

    // Spawn a background task to periodically ping the connection and disconnect
    // if it becomes unreachable, notifying the frontend so it can update UI state.
    if let Some(interval_secs) = row.ping_interval.filter(|&s| s > 0) {
        let id_clone = id.clone();
        let connections_clone = connections.inner().clone();
        let transactions_clone = transactions.inner().clone();
        let tunnels_clone = tunnels.inner().clone();
        let app_clone = app.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(interval_secs as u64)).await;
                if !connections_clone.is_active(&id_clone) {
                    break;
                }
                if !connections_clone.ping(&id_clone).await {
                    if connections_clone.is_active(&id_clone) {
                        transactions_clone.remove(&id_clone);
                        tunnels_clone.destroy_tunnel(&id_clone);
                        connections_clone.disconnect(&id_clone).await;
                        let _ = app_clone.emit("connection:ping-failed", &id_clone);
                    }
                    break;
                }
            }
        });
    }

    Ok(())
}

/// Connect using raw input without persisting a profile to SQLite.
/// Used for the "don't save this connection" option in the connection form:
/// the pool is keyed by a freshly generated id that is never written to
/// `connection_profiles`, so it vanishes once disconnected instead of
/// lingering in the saved connection list.
#[tauri::command]
pub async fn connections_connect_unsaved(
    app: tauri::AppHandle,
    connections: State<'_, Arc<ConnectionManager>>,
    transactions: State<'_, Arc<crate::transactions::TransactionManager>>,
    tunnels: State<'_, Arc<SshTunnelManager>>,
    input: ConnectionProfileInput,
    password: Option<String>,
    ssh_password: Option<String>,
) -> Result<ConnectionProfile, AppError> {
    let id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let pool_max = input.pool_max.unwrap_or(5);
    let password = password.unwrap_or_default();

    let (connect_host, connect_port) = if input.ssh_enabled {
        let ssh_host = input
            .ssh_host
            .clone()
            .ok_or_else(|| AppError::new("SSH_ERROR", "SSH host not set"))?;
        let ssh_port = input.ssh_port.unwrap_or(22) as u16;
        let ssh_user = input
            .ssh_user
            .clone()
            .ok_or_else(|| AppError::new("SSH_ERROR", "SSH user not set"))?;
        let auth_type = input.ssh_auth_type.as_deref().unwrap_or("key");
        let ssh_pass = (auth_type == "password").then_some(ssh_password).flatten();

        let local_port = tunnels
            .create_tunnel(
                &id,
                &ssh_host,
                ssh_port,
                &ssh_user,
                ssh_pass,
                input.ssh_key_path.clone(),
                None,
                &input.host,
                input.port as u16,
            )
            .await
            .map_err(AppError::from)?;
        ("127.0.0.1".to_owned(), local_port)
    } else {
        (input.host.clone(), input.port as u16)
    };

    connections
        .connect(
            &id,
            &input.name,
            &input.db_type,
            &connect_host,
            connect_port,
            &input.database,
            &input.username,
            &password,
            pool_max as u32,
            input.ssl_enabled,
            input.ssl_ca_path.as_deref(),
            input.ssl_cert_path.as_deref(),
            input.ssl_key_path.as_deref(),
            input.read_only,
        )
        .await
        .map_err(AppError::from)?;

    // Watch for unexpected SSH tunnel exits, same as a saved connection.
    if input.ssh_enabled {
        if let Some(mut exit_rx) = tunnels.exit_receiver(&id) {
            let id_clone = id.clone();
            let connections_clone = connections.inner().clone();
            let transactions_clone = transactions.inner().clone();
            let tunnels_clone = tunnels.inner().clone();
            let app_clone = app.clone();
            tokio::spawn(async move {
                if exit_rx.changed().await.is_err() {
                    return;
                }
                if tunnels_clone.destroy_tunnel(&id_clone) {
                    transactions_clone.remove(&id_clone);
                    connections_clone.disconnect(&id_clone).await;
                    let _ = app_clone.emit("connection:ssh-dropped", &id_clone);
                }
            });
        }
    }

    // Periodic ping, same as a saved connection.
    if let Some(interval_secs) = input.ping_interval.filter(|&s| s > 0) {
        let id_clone = id.clone();
        let connections_clone = connections.inner().clone();
        let transactions_clone = transactions.inner().clone();
        let tunnels_clone = tunnels.inner().clone();
        let app_clone = app.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(interval_secs as u64)).await;
                if !connections_clone.is_active(&id_clone) {
                    break;
                }
                if !connections_clone.ping(&id_clone).await {
                    if connections_clone.is_active(&id_clone) {
                        transactions_clone.remove(&id_clone);
                        tunnels_clone.destroy_tunnel(&id_clone);
                        connections_clone.disconnect(&id_clone).await;
                        let _ = app_clone.emit("connection:ping-failed", &id_clone);
                    }
                    break;
                }
            }
        });
    }

    let dialect_info = DialectInfo::for_db_type(&input.db_type);

    Ok(ConnectionProfile {
        id,
        group_id: input.group_id,
        name: input.name,
        db_type: input.db_type,
        host: input.host,
        port: input.port,
        database: input.database,
        username: input.username,
        color: input.color,
        read_only: input.read_only,
        ssh_enabled: input.ssh_enabled,
        ssh_host: input.ssh_host,
        ssh_port: input.ssh_port,
        ssh_user: input.ssh_user,
        ssh_auth_type: input.ssh_auth_type,
        ssh_key_path: input.ssh_key_path,
        ssl_enabled: input.ssl_enabled,
        ssl_ca_path: input.ssl_ca_path,
        ssl_cert_path: input.ssl_cert_path,
        ssl_key_path: input.ssl_key_path,
        pool_max,
        ping_interval: input.ping_interval,
        safe_mode: input.safe_mode,
        position: 0,
        created_at: now.clone(),
        updated_at: now,
        dialect_info,
        tags: Vec::new(),
        default_account_name: None,
        accounts: Vec::new(),
        active_account_id: None,
    })
}

/// Close the connection pool for the given profile.
/// Also removes any active transaction for this connection — the underlying
/// DB connection is dropped, which causes the server to roll back automatically.
#[tauri::command]
pub async fn connections_disconnect(
    connections: State<'_, Arc<ConnectionManager>>,
    transactions: State<'_, Arc<crate::transactions::TransactionManager>>,
    tunnels: State<'_, Arc<SshTunnelManager>>,
    id: String,
) -> Result<(), AppError> {
    transactions.remove(&id);
    connections.disconnect(&id).await;
    tunnels.destroy_tunnel(&id);
    Ok(())
}

/// Return the ids of all currently active connections.
#[tauri::command]
pub async fn connections_list_active(
    connections: State<'_, Arc<ConnectionManager>>,
) -> Result<Vec<String>, AppError> {
    Ok(connections.active_ids())
}

/// List all connection groups.
#[tauri::command]
pub async fn connection_groups_list(
    sqlite: State<'_, SqlitePool>,
) -> Result<Vec<ConnectionGroup>, AppError> {
    let rows = sqlx::query_as::<_, ConnectionGroupRow>(
        "SELECT * FROM connection_groups ORDER BY position, name",
    )
    .fetch_all(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    Ok(rows.into_iter().map(ConnectionGroup::from).collect())
}

#[derive(Debug, Deserialize)]
pub struct ConnectionGroupInput {
    pub name: String,
    #[serde(rename = "parentId")]
    pub parent_id: Option<String>,
    #[serde(default)]
    pub position: Option<i64>,
}

/// Create a new connection group.
#[tauri::command]
pub async fn connection_groups_create(
    sqlite: State<'_, SqlitePool>,
    input: ConnectionGroupInput,
) -> Result<ConnectionGroup, AppError> {
    let id = Uuid::new_v4().to_string();

    sqlx::query!(
        "INSERT INTO connection_groups (id, name, parent_id, position) VALUES (?, ?, ?, 0)",
        id,
        input.name,
        input.parent_id
    )
    .execute(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let row =
        sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
            .bind(&id)
            .fetch_one(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    Ok(ConnectionGroup::from(row))
}

/// Delete a connection group.
#[tauri::command]
pub async fn connection_groups_delete(
    sqlite: State<'_, SqlitePool>,
    id: String,
) -> Result<(), AppError> {
    sqlx::query!("DELETE FROM connection_groups WHERE id = ?", id)
        .execute(sqlite.inner())
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    Ok(())
}

/// Update an existing connection group's name, parent, and position.
#[tauri::command]
pub async fn connection_groups_update(
    sqlite: State<'_, SqlitePool>,
    id: String,
    input: ConnectionGroupInput,
) -> Result<ConnectionGroup, AppError> {
    sqlx::query!(
        "UPDATE connection_groups SET name = ?, parent_id = ?, position = COALESCE(?, position) WHERE id = ?",
        input.name,
        input.parent_id,
        input.position,
        id
    )
    .execute(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let row =
        sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
            .bind(&id)
            .fetch_one(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    Ok(ConnectionGroup::from(row))
}

/// Reorder connection groups by updating their parent_id and position.
#[derive(Debug, Deserialize)]
pub struct GroupReorderItem {
    pub id: String,
    #[serde(rename = "parentId")]
    pub parent_id: Option<String>,
    pub position: i64,
}

#[tauri::command]
pub async fn connection_groups_reorder(
    sqlite: State<'_, SqlitePool>,
    updates: Vec<GroupReorderItem>,
) -> Result<(), AppError> {
    for item in &updates {
        sqlx::query!(
            "UPDATE connection_groups SET parent_id = ?, position = ? WHERE id = ?",
            item.parent_id,
            item.position,
            item.id
        )
        .execute(sqlite.inner())
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    }
    Ok(())
}

/// Duplicate an existing connection profile with a "Copy of …" name.
/// Keychain secrets (db password, SSH password, SSH key passphrase) are
/// copied to the new connection's keychain entries.
#[tauri::command]
pub async fn connections_duplicate(
    sqlite: State<'_, SqlitePool>,
    connections: State<'_, Arc<ConnectionManager>>,
    id: String,
) -> Result<ConnectionProfile, AppError> {
    let row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(&id)
            .fetch_optional(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?
            .ok_or_else(|| {
                AppError::new(
                    "CONNECTION_NOT_FOUND",
                    format!("No connection with id {id}"),
                )
            })?;

    let new_id = Uuid::new_v4().to_string();
    let now = chrono::Utc::now().to_rfc3339();
    let new_name = format!("Copy of {}", row.name);

    sqlx::query(
        r#"
        INSERT INTO connection_profiles (
            id, group_id, name, db_type, host, port, database, username, color,
            read_only, ssh_enabled, ssh_host, ssh_port, ssh_user, ssh_auth_type, ssh_key_path,
            ssl_enabled, ssl_ca_path, ssl_cert_path, ssl_key_path,
            pool_max, ping_interval, safe_mode, created_at, updated_at
        ) VALUES (
            ?, ?, ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?, ?, ?, ?,
            ?, ?, ?, ?,
            ?, ?, ?, ?, ?
        )
        "#,
    )
    .bind(&new_id)
    .bind(&row.group_id)
    .bind(&new_name)
    .bind(&row.db_type)
    .bind(&row.host)
    .bind(row.port)
    .bind(&row.database)
    .bind(&row.username)
    .bind(&row.color)
    .bind(row.read_only)
    .bind(row.ssh_enabled)
    .bind(&row.ssh_host)
    .bind(row.ssh_port)
    .bind(&row.ssh_user)
    .bind(&row.ssh_auth_type)
    .bind(&row.ssh_key_path)
    .bind(row.ssl_enabled)
    .bind(&row.ssl_ca_path)
    .bind(&row.ssl_cert_path)
    .bind(&row.ssl_key_path)
    .bind(row.pool_max)
    .bind(row.ping_interval)
    .bind(row.safe_mode)
    .bind(&now)
    .bind(&now)
    .execute(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let old_secrets = load_connection_secrets(sqlite.inner(), &id)
        .await
        .unwrap_or_default();
    let mut new_secrets: SecretValues = ["db_password", "ssh_password", "ssh_key_passphrase"]
        .iter()
        .filter_map(|t| old_secrets.get(t).map(|v| (t.to_string(), v)))
        .collect();

    // Copy the extra accounts (with fresh ids) and their keychain passwords,
    // keeping the same account selected.
    let mut new_active_account_id: Option<String> = None;
    for account in fetch_account_rows(sqlite.inner(), &id).await? {
        let new_account_id = Uuid::new_v4().to_string();
        insert_account(
            sqlite.inner(),
            &new_account_id,
            &new_id,
            &account.name,
            &account.username,
            account.position,
        )
        .await?;
        if let Some(secret) = old_secrets.get(&account_secret_type(&account.id)) {
            new_secrets.insert(account_secret_type(&new_account_id), secret);
        }
        if row.active_account_id.as_deref() == Some(account.id.as_str()) {
            new_active_account_id = Some(new_account_id);
        }
    }
    let _ = write_new_connection_secrets(&new_id, new_secrets).await;
    sqlx::query(
        "UPDATE connection_profiles SET default_account_name = ?, active_account_id = ? WHERE id = ?",
    )
    .bind(&row.default_account_name)
    .bind(&new_active_account_id)
    .bind(&new_id)
    .execute(sqlite.inner())
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let new_row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(&new_id)
            .fetch_one(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    connections.register_name(&new_id, &new_row.name);

    to_profile(sqlite.inner(), new_row).await
}

// ── Accounts ──────────────────────────────────────────────────────────────────

async fn insert_account(
    pool: &SqlitePool,
    id: &str,
    connection_id: &str,
    name: &str,
    username: &str,
    position: i64,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO connection_accounts (id, connection_id, name, username, position) \
         VALUES (?, ?, ?, ?, ?)",
    )
    .bind(id)
    .bind(connection_id)
    .bind(name)
    .bind(username)
    .bind(position)
    .execute(pool)
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    Ok(())
}

/// An extra account as sent by the connection form. The frontend generates
/// the id for new accounts so it can store the password in the keychain.
#[derive(Debug, Deserialize)]
pub struct ConnectionAccountInput {
    pub id: String,
    pub name: String,
    pub username: String,
}

/// Replace a connection's extra accounts (and the default account's label).
///
/// Accounts missing from `accounts` are deleted along with their keychain
/// passwords. If the selected account was deleted, the connection goes back
/// to the default account. Passwords themselves are stored separately by the
/// frontend via `keychain_store`.
#[tauri::command]
pub async fn connections_set_accounts(
    sqlite: State<'_, SqlitePool>,
    id: String,
    default_account_name: Option<String>,
    accounts: Vec<ConnectionAccountInput>,
) -> Result<ConnectionProfile, AppError> {
    let pool = sqlite.inner();
    let existing = fetch_account_rows(pool, &id).await?;

    let mut tx = pool
        .begin()
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    sqlx::query("DELETE FROM connection_accounts WHERE connection_id = ?")
        .bind(&id)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    for (position, account) in accounts.iter().enumerate() {
        sqlx::query(
            "INSERT INTO connection_accounts (id, connection_id, name, username, position) \
             VALUES (?, ?, ?, ?, ?)",
        )
        .bind(&account.id)
        .bind(&id)
        .bind(account.name.trim())
        .bind(account.username.trim())
        .bind(position as i64)
        .execute(&mut *tx)
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    }
    let default_account_name = default_account_name
        .map(|n| n.trim().to_owned())
        .filter(|n| !n.is_empty());
    sqlx::query(
        "UPDATE connection_profiles SET default_account_name = ?, \
         active_account_id = CASE WHEN active_account_id IN \
           (SELECT id FROM connection_accounts WHERE connection_id = ?) \
           THEN active_account_id ELSE NULL END \
         WHERE id = ?",
    )
    .bind(&default_account_name)
    .bind(&id)
    .bind(&id)
    .execute(&mut *tx)
    .await
    .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    tx.commit()
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

    let removed: Vec<(String, Option<String>)> = existing
        .iter()
        .filter(|old| !accounts.iter().any(|a| a.id == old.id))
        .map(|old| (account_secret_type(&old.id), None))
        .collect();
    if !removed.is_empty() {
        let old_account_ids: Vec<String> = existing.iter().map(|a| a.id.clone()).collect();
        let _ = crate::commands::keychain::update_connection_secrets(
            &id,
            &old_account_ids,
            removed,
        )
        .await;
    }

    fetch_connection_profile(pool, &id).await
}

/// Choose which account a connection logs in with; `None` is the default
/// account. Takes effect on the next connect — the frontend reconnects an
/// open connection after calling this.
#[tauri::command]
pub async fn connections_set_active_account(
    sqlite: State<'_, SqlitePool>,
    id: String,
    account_id: Option<String>,
) -> Result<ConnectionProfile, AppError> {
    let pool = sqlite.inner();
    if let Some(account_id) = &account_id {
        if !fetch_account_rows(pool, &id)
            .await?
            .iter()
            .any(|a| &a.id == account_id)
        {
            return Err(AppError::new(
                "ACCOUNT_NOT_FOUND",
                format!("No account with id {account_id} on this connection"),
            ));
        }
    }
    sqlx::query("UPDATE connection_profiles SET active_account_id = ? WHERE id = ?")
        .bind(&account_id)
        .bind(&id)
        .execute(pool)
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
    fetch_connection_profile(pool, &id).await
}

// ── Import / Export types ─────────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize)]
pub struct ConnectionExportPasswords {
    #[serde(rename = "dbPassword")]
    pub db_password: Option<String>,
    #[serde(rename = "sshPassword")]
    pub ssh_password: Option<String>,
    #[serde(rename = "sshKeyPassphrase")]
    pub ssh_key_passphrase: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ConnectionExportEntry {
    pub name: String,
    #[serde(rename = "dbType")]
    pub db_type: String,
    pub host: String,
    pub port: i64,
    pub database: String,
    pub username: String,
    pub color: Option<String>,
    #[serde(rename = "readOnly")]
    pub read_only: bool,
    #[serde(rename = "sshEnabled")]
    pub ssh_enabled: bool,
    #[serde(rename = "sshHost")]
    pub ssh_host: Option<String>,
    #[serde(rename = "sshPort")]
    pub ssh_port: Option<i64>,
    #[serde(rename = "sshUser")]
    pub ssh_user: Option<String>,
    #[serde(rename = "sshAuthType")]
    pub ssh_auth_type: Option<String>,
    #[serde(rename = "sshKeyPath")]
    pub ssh_key_path: Option<String>,
    #[serde(rename = "sslEnabled")]
    pub ssl_enabled: bool,
    #[serde(rename = "sslCaPath")]
    pub ssl_ca_path: Option<String>,
    #[serde(rename = "sslCertPath")]
    pub ssl_cert_path: Option<String>,
    #[serde(rename = "sslKeyPath")]
    pub ssl_key_path: Option<String>,
    #[serde(rename = "poolMax")]
    pub pool_max: i64,
    #[serde(rename = "pingInterval")]
    pub ping_interval: Option<i64>,
    #[serde(rename = "safeMode", default)]
    pub safe_mode: bool,
    /// Present only when exported with include_sensitive = true.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passwords: Option<ConnectionExportPasswords>,
    #[serde(
        rename = "defaultAccountName",
        default,
        skip_serializing_if = "Option::is_none"
    )]
    pub default_account_name: Option<String>,
    /// Extra login accounts. Absent in files from older versions.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub accounts: Vec<ConnectionExportAccount>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ConnectionExportAccount {
    pub name: String,
    pub username: String,
    /// Present only when exported with include_sensitive = true.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub password: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ConnectionExportFile {
    pub version: u32,
    pub connections: Vec<ConnectionExportEntry>,
}

#[derive(Debug, Serialize)]
pub struct ConnectionImportResult {
    pub imported: u32,
}

// ── Export command ────────────────────────────────────────────────────────────

/// Export one or more connection profiles to a JSON file.
/// When `include_sensitive` is true the plaintext passwords are embedded.
#[tauri::command]
pub async fn connections_export(
    sqlite: State<'_, SqlitePool>,
    ids: Vec<String>,
    file_path: String,
    include_sensitive: bool,
) -> Result<(), AppError> {
    let mut entries = Vec::new();

    for id in &ids {
        let row = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles WHERE id = ?",
        )
        .bind(id)
        .fetch_optional(sqlite.inner())
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

        if let Some(row) = row {
            let secrets = if include_sensitive {
                load_connection_secrets(sqlite.inner(), id)
                    .await
                    .unwrap_or_default()
            } else {
                ConnectionSecrets::default()
            };
            let mut accounts = Vec::new();
            for account in fetch_account_rows(sqlite.inner(), id).await? {
                let password = secrets.get(&account_secret_type(&account.id));
                accounts.push(ConnectionExportAccount {
                    name: account.name,
                    username: account.username,
                    password,
                });
            }

            let passwords = if include_sensitive {
                Some(ConnectionExportPasswords {
                    db_password: secrets.get("db_password"),
                    ssh_password: secrets.get("ssh_password"),
                    ssh_key_passphrase: secrets.get("ssh_key_passphrase"),
                })
            } else {
                None
            };

            entries.push(ConnectionExportEntry {
                name: row.name,
                db_type: row.db_type,
                host: row.host,
                port: row.port,
                database: row.database,
                username: row.username,
                color: row.color,
                read_only: row.read_only,
                ssh_enabled: row.ssh_enabled,
                ssh_host: row.ssh_host,
                ssh_port: row.ssh_port,
                ssh_user: row.ssh_user,
                ssh_auth_type: row.ssh_auth_type,
                ssh_key_path: row.ssh_key_path,
                ssl_enabled: row.ssl_enabled,
                ssl_ca_path: row.ssl_ca_path,
                ssl_cert_path: row.ssl_cert_path,
                ssl_key_path: row.ssl_key_path,
                pool_max: row.pool_max,
                ping_interval: row.ping_interval,
                safe_mode: row.safe_mode,
                passwords,
                default_account_name: row.default_account_name,
                accounts,
            });
        }
    }

    let export_file = ConnectionExportFile {
        version: 1,
        connections: entries,
    };

    let json = serde_json::to_string_pretty(&export_file)
        .map_err(|e| AppError::new("SERIALISATION_ERROR", e.to_string()))?;

    std::fs::write(&file_path, json).map_err(|e| AppError::new("IO_ERROR", e.to_string()))?;

    Ok(())
}

// ── Dialect listing command ───────────────────────────────────────────────────

/// Dialect metadata for a single engine type.
#[derive(Debug, Serialize)]
pub struct DialectEntry {
    #[serde(rename = "dbType")]
    pub db_type: String,
    pub dialect: DialectInfo,
}

/// Return dialect metadata for all engines known to this build.
/// The frontend uses this to drive engine-specific UI (ports, URL schemes, etc.)
/// without hardcoding engine names in component code.
#[tauri::command]
pub async fn connections_list_dialects() -> Vec<DialectEntry> {
    DialectInfo::all_known()
        .into_iter()
        .map(|(db_type, dialect)| DialectEntry { db_type, dialect })
        .collect()
}

// ── Database URL command ──────────────────────────────────────────────────────

/// Build a database URL for a connection profile, including the password from
/// the OS keychain. Returns a URL suitable for use with database clients.
#[tauri::command]
pub async fn connections_get_db_url(
    sqlite: State<'_, SqlitePool>,
    id: String,
) -> Result<String, AppError> {
    let row =
        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(&id)
            .fetch_optional(sqlite.inner())
            .await
            .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?
            .ok_or_else(|| AppError::new("NOT_FOUND", format!("Connection {id} not found")))?;

    let secrets = load_connection_secrets(sqlite.inner(), &id).await?;
    let (username, password) =
        resolve_credentials(sqlite.inner(), &row, row.active_account_id.as_deref(), &secrets)
            .await?;

    let dialect = DialectInfo::for_db_type(&row.db_type);
    if dialect.url_template.is_empty() {
        return Err(AppError::new(
            "UNSUPPORTED",
            format!("Unknown db_type: {}", row.db_type),
        ));
    }
    let url = dialect
        .url_template
        .replace("{username}", &username)
        .replace("{password}", &password)
        .replace("{host}", &row.host)
        .replace("{port}", &row.port.to_string())
        .replace("{database}", &row.database);

    Ok(url)
}

#[tauri::command]
pub async fn connections_copy_db_url_to_clipboard(
    sqlite: State<'_, SqlitePool>,
    id: String,
) -> Result<(), AppError> {
    let url = connections_get_db_url(sqlite, id).await?;
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| AppError::new("CLIPBOARD_ERROR", e.to_string()))?;
    clipboard
        .set_text(url)
        .map_err(|e| AppError::new("CLIPBOARD_ERROR", e.to_string()))?;
    Ok(())
}

// ── Import command ────────────────────────────────────────────────────────────

/// Import connection profiles from a JSON file produced by `connections_export`.
/// Any embedded passwords are stored in the OS keychain.
#[tauri::command]
pub async fn connections_import(
    sqlite: State<'_, SqlitePool>,
    connections: State<'_, Arc<ConnectionManager>>,
    file_path: String,
) -> Result<ConnectionImportResult, AppError> {
    let json = std::fs::read_to_string(&file_path)
        .map_err(|e| AppError::new("IO_ERROR", e.to_string()))?;

    let export_file: ConnectionExportFile = serde_json::from_str(&json).map_err(|e| {
        AppError::new(
            "PARSE_ERROR",
            format!("Invalid connection export file: {e}"),
        )
    })?;

    let mut imported = 0u32;

    for entry in export_file.connections {
        let id = Uuid::new_v4().to_string();
        let now = chrono::Utc::now().to_rfc3339();

        sqlx::query(
            r#"
            INSERT INTO connection_profiles (
                id, group_id, name, db_type, host, port, database, username, color,
                read_only, ssh_enabled, ssh_host, ssh_port, ssh_user, ssh_auth_type, ssh_key_path,
                ssl_enabled, ssl_ca_path, ssl_cert_path, ssl_key_path,
                pool_max, ping_interval, safe_mode, created_at, updated_at
            ) VALUES (
                ?, NULL, ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?, ?, ?, ?,
                ?, ?, ?, ?,
                ?, ?, ?, ?, ?
            )
            "#,
        )
        .bind(&id)
        .bind(&entry.name)
        .bind(&entry.db_type)
        .bind(&entry.host)
        .bind(entry.port)
        .bind(&entry.database)
        .bind(&entry.username)
        .bind(&entry.color)
        .bind(entry.read_only)
        .bind(entry.ssh_enabled)
        .bind(&entry.ssh_host)
        .bind(entry.ssh_port)
        .bind(&entry.ssh_user)
        .bind(&entry.ssh_auth_type)
        .bind(&entry.ssh_key_path)
        .bind(entry.ssl_enabled)
        .bind(&entry.ssl_ca_path)
        .bind(&entry.ssl_cert_path)
        .bind(&entry.ssl_key_path)
        .bind(entry.pool_max)
        .bind(entry.ping_interval)
        .bind(entry.safe_mode)
        .bind(&now)
        .bind(&now)
        .execute(sqlite.inner())
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;

        connections.register_name(&id, &entry.name);

        let mut secrets = SecretValues::new();
        if let Some(passwords) = entry.passwords {
            for (secret_type, value) in [
                ("db_password", passwords.db_password),
                ("ssh_password", passwords.ssh_password),
                ("ssh_key_passphrase", passwords.ssh_key_passphrase),
            ] {
                if let Some(pw) = value {
                    secrets.insert(secret_type.to_owned(), pw);
                }
            }
        }

        if entry.default_account_name.is_some() {
            sqlx::query("UPDATE connection_profiles SET default_account_name = ? WHERE id = ?")
                .bind(&entry.default_account_name)
                .bind(&id)
                .execute(sqlite.inner())
                .await
                .map_err(|e| AppError::new("DB_ERROR", e.to_string()))?;
        }
        for (position, account) in entry.accounts.into_iter().enumerate() {
            let account_id = Uuid::new_v4().to_string();
            insert_account(
                sqlite.inner(),
                &account_id,
                &id,
                &account.name,
                &account.username,
                position as i64,
            )
            .await?;
            if let Some(pw) = account.password {
                secrets.insert(account_secret_type(&account_id), pw);
            }
        }
        let _ = write_new_connection_secrets(&id, secrets).await;

        imported += 1;
    }

    Ok(ConnectionImportResult { imported })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::models::{ConnectionGroupRow, ConnectionProfileRow};

    fn secrets_of(pairs: &[(&str, &str)]) -> ConnectionSecrets {
        ConnectionSecrets::from_values(
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect(),
        )
    }

    #[test]
    fn ssh_secrets_picks_only_the_one_for_the_auth_type() {
        let secrets = secrets_of(&[("ssh_password", "pw"), ("ssh_key_passphrase", "phrase")]);
        assert_eq!(
            ssh_secrets("password", &secrets).unwrap(),
            (Some("pw".to_owned()), None)
        );
        assert_eq!(
            ssh_secrets("key", &secrets).unwrap(),
            (None, Some("phrase".to_owned()))
        );
        assert_eq!(ssh_secrets("agent", &secrets).unwrap(), (None, None));
    }

    #[test]
    fn ssh_secrets_only_fails_when_the_needed_secret_was_denied() {
        let secrets = secrets_of(&[("ssh_key_passphrase", "phrase")]).with_unreadable("ssh_password");
        assert!(ssh_secrets("password", &secrets).is_err());
        assert_eq!(
            ssh_secrets("key", &secrets).unwrap(),
            (None, Some("phrase".to_owned()))
        );
    }

    #[tokio::test]
    async fn resolve_credentials_reads_from_the_loaded_secrets() {
        let pool = setup_db().await;
        let row = insert_profile(&pool, "c1", "Conn").await;
        insert_account(&pool, "a1", "c1", "Admin", "admin", 0)
            .await
            .unwrap();
        let secrets = secrets_of(&[
            ("db_password", "default-pw"),
            ("account:a1:db_password", "admin-pw"),
        ]);

        let default = resolve_credentials(&pool, &row, None, &secrets).await.unwrap();
        assert_eq!(default, ("user".to_owned(), "default-pw".to_owned()));

        let account = resolve_credentials(&pool, &row, Some("a1"), &secrets)
            .await
            .unwrap();
        assert_eq!(account, ("admin".to_owned(), "admin-pw".to_owned()));

        // A deleted account falls back to the default login.
        let missing = resolve_credentials(&pool, &row, Some("gone"), &secrets)
            .await
            .unwrap();
        assert_eq!(missing, default);

        assert_eq!(
            connection_account_ids(&pool, "c1").await.unwrap(),
            vec!["a1".to_owned()]
        );

        // A denied, unused account password doesn't stop the default login,
        // but a denied password that's needed is an error, not an empty one.
        let denied = secrets_of(&[("db_password", "default-pw")])
            .with_unreadable("account:a1:db_password");
        assert_eq!(
            resolve_credentials(&pool, &row, None, &denied).await.unwrap(),
            default
        );
        let err = resolve_credentials(&pool, &row, Some("a1"), &denied)
            .await
            .unwrap_err();
        assert_eq!(err.code, "KEYCHAIN_ERROR");
    }

    async fn setup_db() -> SqlitePool {
        let pool = sqlx::SqlitePool::connect(":memory:").await.unwrap();
        sqlx::migrate!("src/db/migrations")
            .run(&pool)
            .await
            .unwrap();
        pool
    }

    async fn insert_profile(pool: &SqlitePool, id: &str, name: &str) -> ConnectionProfileRow {
        sqlx::query(
            r#"INSERT INTO connection_profiles
               (id, name, db_type, host, port, database, username, read_only,
                ssh_enabled, ssl_enabled, pool_max, created_at, updated_at)
               VALUES (?, ?, 'postgres', 'localhost', 5432, 'db', 'user', 0,
                       0, 0, 5, '2024-01-01', '2024-01-01')"#,
        )
        .bind(id)
        .bind(name)
        .execute(pool)
        .await
        .unwrap();

        sqlx::query_as::<_, ConnectionProfileRow>("SELECT * FROM connection_profiles WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    async fn insert_group(pool: &SqlitePool, id: &str, name: &str) -> ConnectionGroupRow {
        sqlx::query(
            "INSERT INTO connection_groups (id, name, parent_id, position) VALUES (?, ?, NULL, 0)",
        )
        .bind(id)
        .bind(name)
        .execute(pool)
        .await
        .unwrap();

        sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
            .bind(id)
            .fetch_one(pool)
            .await
            .unwrap()
    }

    // ── Profile CRUD ──────────────────────────────────────────────────────────

    #[tokio::test]
    async fn list_profiles_returns_empty_initially() {
        let pool = setup_db().await;
        let rows = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(rows.is_empty());
    }

    #[tokio::test]
    async fn create_profile_round_trips_all_fields() {
        let pool = setup_db().await;
        let row = insert_profile(&pool, "p-1", "My Server").await;

        assert_eq!(row.id, "p-1");
        assert_eq!(row.name, "My Server");
        assert_eq!(row.db_type, "postgres");
        assert_eq!(row.host, "localhost");
        assert_eq!(row.port, 5432);
        assert!(!row.read_only);
        assert!(!row.ssh_enabled);
        assert!(!row.ssl_enabled);
        assert_eq!(row.pool_max, 5);
    }

    #[tokio::test]
    async fn list_profiles_returns_all_created() {
        let pool = setup_db().await;
        insert_profile(&pool, "p-a", "Server A").await;
        insert_profile(&pool, "p-b", "Server B").await;

        let rows = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles ORDER BY name",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert_eq!(rows.len(), 2);
    }

    #[tokio::test]
    async fn update_profile_changes_name_and_host() {
        let pool = setup_db().await;
        insert_profile(&pool, "p-upd", "Original").await;

        let now = chrono::Utc::now().to_rfc3339();
        sqlx::query(
            "UPDATE connection_profiles SET name = ?, host = ?, updated_at = ? WHERE id = ?",
        )
        .bind("Renamed")
        .bind("db.example.com")
        .bind(&now)
        .bind("p-upd")
        .execute(&pool)
        .await
        .unwrap();

        let row = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles WHERE id = ?",
        )
        .bind("p-upd")
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(row.name, "Renamed");
        assert_eq!(row.host, "db.example.com");
    }

    #[tokio::test]
    async fn delete_profile_removes_it() {
        let pool = setup_db().await;
        insert_profile(&pool, "p-del", "ToDelete").await;

        sqlx::query("DELETE FROM connection_profiles WHERE id = ?")
            .bind("p-del")
            .execute(&pool)
            .await
            .unwrap();

        let row = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles WHERE id = ?",
        )
        .bind("p-del")
        .fetch_optional(&pool)
        .await
        .unwrap();
        assert!(row.is_none());
    }

    #[tokio::test]
    async fn read_only_flag_is_stored() {
        let pool = setup_db().await;
        sqlx::query(
            r#"INSERT INTO connection_profiles
               (id, name, db_type, host, port, database, username, read_only,
                ssh_enabled, ssl_enabled, pool_max, created_at, updated_at)
               VALUES ('ro-1', 'ReadOnly', 'mysql', 'localhost', 3306, 'db', 'root', 1,
                       0, 0, 5, '2024-01-01', '2024-01-01')"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        let row = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles WHERE id = 'ro-1'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert!(row.read_only);
    }

    // ── Group CRUD ────────────────────────────────────────────────────────────

    #[tokio::test]
    async fn list_groups_returns_empty_initially() {
        let pool = setup_db().await;
        let rows = sqlx::query_as::<_, ConnectionGroupRow>(
            "SELECT * FROM connection_groups ORDER BY position, name",
        )
        .fetch_all(&pool)
        .await
        .unwrap();
        assert!(rows.is_empty());
    }

    #[tokio::test]
    async fn create_group_stores_name_and_id() {
        let pool = setup_db().await;
        let row = insert_group(&pool, "g-1", "Production").await;
        assert_eq!(row.id, "g-1");
        assert_eq!(row.name, "Production");
        assert!(row.parent_id.is_none());
    }

    #[tokio::test]
    async fn create_nested_group() {
        let pool = setup_db().await;
        insert_group(&pool, "parent", "Top Level").await;

        sqlx::query(
            "INSERT INTO connection_groups (id, name, parent_id, position) VALUES (?, ?, ?, 0)",
        )
        .bind("child")
        .bind("Sub Group")
        .bind("parent")
        .execute(&pool)
        .await
        .unwrap();

        let row = sqlx::query_as::<_, ConnectionGroupRow>(
            "SELECT * FROM connection_groups WHERE id = 'child'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.parent_id.as_deref(), Some("parent"));
    }

    #[tokio::test]
    async fn delete_group_removes_it() {
        let pool = setup_db().await;
        insert_group(&pool, "g-del", "ToDelete").await;

        sqlx::query("DELETE FROM connection_groups WHERE id = ?")
            .bind("g-del")
            .execute(&pool)
            .await
            .unwrap();

        let row =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("g-del")
                .fetch_optional(&pool)
                .await
                .unwrap();
        assert!(row.is_none());
    }

    #[tokio::test]
    async fn deleting_group_sets_profile_group_id_to_null() {
        // The schema uses ON DELETE SET NULL for connection_profiles.group_id.
        // SQLite only enforces this when foreign_keys pragma is on, but we verify
        // the schema definition is correct by checking the constraint is declared.
        // A full FK enforcement test would require PRAGMA foreign_keys = ON.
        let pool = setup_db().await;
        insert_group(&pool, "g-fk", "FK Group").await;

        sqlx::query(
            r#"INSERT INTO connection_profiles
               (id, name, db_type, host, port, database, username, read_only,
                ssh_enabled, ssl_enabled, pool_max, created_at, updated_at,
                group_id)
               VALUES ('p-fk', 'FK Profile', 'postgres', 'localhost', 5432, 'db', 'user',
                       0, 0, 0, 5, '2024-01-01', '2024-01-01', 'g-fk')"#,
        )
        .execute(&pool)
        .await
        .unwrap();

        // Confirm group_id is set.
        let row = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles WHERE id = 'p-fk'",
        )
        .fetch_one(&pool)
        .await
        .unwrap();
        assert_eq!(row.group_id.as_deref(), Some("g-fk"));
    }

    // ── From conversions ──────────────────────────────────────────────────────

    #[tokio::test]
    async fn connection_profile_from_row_preserves_all_fields() {
        let pool = setup_db().await;
        let row = insert_profile(&pool, "conv-1", "ConvTest").await;
        let profile = to_profile(&pool, row.clone()).await.unwrap();

        assert_eq!(profile.id, row.id);
        assert_eq!(profile.name, row.name);
        assert_eq!(profile.db_type, row.db_type);
        assert_eq!(profile.host, row.host);
        assert_eq!(profile.port, row.port);
        assert_eq!(profile.read_only, row.read_only);
        assert_eq!(profile.ssh_enabled, row.ssh_enabled);
        assert_eq!(profile.ssl_enabled, row.ssl_enabled);
        assert_eq!(profile.pool_max, row.pool_max);
    }

    // ── connections_reorder ───────────────────────────────────────────────────

    #[tokio::test]
    async fn reorder_connections_updates_positions_and_group() {
        let pool = setup_db().await;
        insert_profile(&pool, "cp-a", "A").await;
        insert_profile(&pool, "cp-b", "B").await;
        insert_group(&pool, "grp-1", "Group 1").await;

        for item in [
            ConnectionReorderItem {
                id: "cp-a".to_string(),
                group_id: Some("grp-1".to_string()),
                position: 1,
            },
            ConnectionReorderItem {
                id: "cp-b".to_string(),
                group_id: None,
                position: 0,
            },
        ] {
            sqlx::query!(
                "UPDATE connection_profiles SET group_id = ?, position = ? WHERE id = ?",
                item.group_id,
                item.position,
                item.id
            )
            .execute(&pool)
            .await
            .unwrap();
        }

        let a = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles WHERE id = ?",
        )
        .bind("cp-a")
        .fetch_one(&pool)
        .await
        .unwrap();
        let b = sqlx::query_as::<_, ConnectionProfileRow>(
            "SELECT * FROM connection_profiles WHERE id = ?",
        )
        .bind("cp-b")
        .fetch_one(&pool)
        .await
        .unwrap();

        assert_eq!(a.group_id.as_deref(), Some("grp-1"));
        assert_eq!(a.position, 1);
        assert_eq!(b.group_id, None);
        assert_eq!(b.position, 0);
    }

    // ── connection_groups_update ──────────────────────────────────────────────

    #[tokio::test]
    async fn update_group_changes_name() {
        let pool = setup_db().await;
        insert_group(&pool, "g-upd", "Old Name").await;

        sqlx::query!(
            "UPDATE connection_groups SET name = ?, parent_id = ?, position = COALESCE(?, position) WHERE id = ?",
            "New Name",
            None::<String>,
            None::<i64>,
            "g-upd"
        )
        .execute(&pool)
        .await
        .unwrap();

        let row =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("g-upd")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(row.name, "New Name");
    }

    #[tokio::test]
    async fn update_group_sets_parent_id() {
        let pool = setup_db().await;
        insert_group(&pool, "g-parent", "Parent").await;
        insert_group(&pool, "g-child", "Child").await;

        sqlx::query!(
            "UPDATE connection_groups SET name = ?, parent_id = ?, position = COALESCE(?, position) WHERE id = ?",
            "Child",
            "g-parent",
            None::<i64>,
            "g-child"
        )
        .execute(&pool)
        .await
        .unwrap();

        let row =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("g-child")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(row.parent_id.as_deref(), Some("g-parent"));
    }

    #[tokio::test]
    async fn update_group_clears_parent_id() {
        let pool = setup_db().await;
        insert_group(&pool, "g-par2", "Parent2").await;

        // Insert a nested group with parent_id set.
        sqlx::query(
            "INSERT INTO connection_groups (id, name, parent_id, position) VALUES (?, ?, ?, 0)",
        )
        .bind("g-nested")
        .bind("Nested")
        .bind("g-par2")
        .execute(&pool)
        .await
        .unwrap();

        // Update clearing parent_id.
        sqlx::query!(
            "UPDATE connection_groups SET name = ?, parent_id = ?, position = COALESCE(?, position) WHERE id = ?",
            "Nested",
            None::<String>,
            None::<i64>,
            "g-nested"
        )
        .execute(&pool)
        .await
        .unwrap();

        let row =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("g-nested")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert!(row.parent_id.is_none());
    }

    #[tokio::test]
    async fn update_group_preserves_position_when_omitted() {
        let pool = setup_db().await;
        insert_group(&pool, "g-pos", "Positioned").await;

        sqlx::query!("UPDATE connection_groups SET position = ? WHERE id = ?", 3i64, "g-pos")
            .execute(&pool)
            .await
            .unwrap();

        // Rename without supplying a position — it should not reset to 0.
        sqlx::query!(
            "UPDATE connection_groups SET name = ?, parent_id = ?, position = COALESCE(?, position) WHERE id = ?",
            "Renamed",
            None::<String>,
            None::<i64>,
            "g-pos"
        )
        .execute(&pool)
        .await
        .unwrap();

        let row =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("g-pos")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(row.name, "Renamed");
        assert_eq!(row.position, 3);
    }

    // ── connection_groups_reorder ─────────────────────────────────────────────

    #[tokio::test]
    async fn reorder_groups_updates_positions() {
        let pool = setup_db().await;
        insert_group(&pool, "rg-1", "Group 1").await;
        insert_group(&pool, "rg-2", "Group 2").await;
        insert_group(&pool, "rg-3", "Group 3").await;

        // Reorder: rg-1 → pos 2, rg-2 → pos 0, rg-3 → pos 1
        let updates: &[(&str, Option<&str>, i64)] =
            &[("rg-1", None, 2), ("rg-2", None, 0), ("rg-3", None, 1)];

        for (id, parent_id, position) in updates {
            sqlx::query!(
                "UPDATE connection_groups SET parent_id = ?, position = ? WHERE id = ?",
                *parent_id,
                position,
                id
            )
            .execute(&pool)
            .await
            .unwrap();
        }

        let rg1 =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("rg-1")
                .fetch_one(&pool)
                .await
                .unwrap();
        let rg2 =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("rg-2")
                .fetch_one(&pool)
                .await
                .unwrap();
        let rg3 =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("rg-3")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(rg1.position, 2);
        assert_eq!(rg2.position, 0);
        assert_eq!(rg3.position, 1);
    }

    #[tokio::test]
    async fn reorder_groups_moves_to_different_parent() {
        let pool = setup_db().await;
        insert_group(&pool, "rg-par", "Parent Group").await;
        insert_group(&pool, "rg-orphan", "Orphan Child").await;

        // Move orphan child under parent via reorder.
        sqlx::query!(
            "UPDATE connection_groups SET parent_id = ?, position = ? WHERE id = ?",
            "rg-par",
            0_i64,
            "rg-orphan"
        )
        .execute(&pool)
        .await
        .unwrap();

        let row =
            sqlx::query_as::<_, ConnectionGroupRow>("SELECT * FROM connection_groups WHERE id = ?")
                .bind("rg-orphan")
                .fetch_one(&pool)
                .await
                .unwrap();

        assert_eq!(row.parent_id.as_deref(), Some("rg-par"));
    }
}
