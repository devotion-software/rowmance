/// Tauri commands for storing and retrieving secrets via the OS keychain.
/// Each connection's secrets are kept together in one item (see "Per-connection
/// secret bundle" below). Secret types are db_password, ssh_password,
/// ssh_key_passphrase and account:{account_id}:db_password.
///
/// On macOS, secrets are written to the legacy (non-DPK) generic-password
/// keychain. The Data Protection Keychain (`kSecUseDataProtectionKeychain`)
/// was tried first, since it's documented to skip ACL confirmation dialogs
/// entirely, but proved unreliable in testing on this app's Team ID/entitlement
/// combination: writes could report success and read back successfully
/// immediately after, yet the item would be gone shortly after — even within
/// the same process. It's still checked on read as a harmless courtesy in case
/// an item ever does land there durably, but nothing is ever written to it.
///
/// With the app's Developer ID signature stable across builds, the legacy
/// keychain's own default ACL (which trusts the app that created an item,
/// identified by code signature) means reads from this same app are silent —
/// no custom access-control-list code needed.
#[cfg(not(target_os = "macos"))]
use keyring::Entry;
use sqlx::SqlitePool;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Mutex;
use tauri::State;

use crate::error::AppError;

// ── macOS implementation ──────────────────────────────────────────────────────

#[cfg(target_os = "macos")]
mod macos {
    use core_foundation::base::{CFType, TCFType};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::data::CFData;
    use core_foundation::dictionary::CFDictionary;
    use core_foundation::string::CFString;
    use core_foundation_sys::base::{CFGetTypeID, CFRelease, CFTypeRef};
    use core_foundation_sys::data::CFDataRef;
    use security_framework_sys::base::errSecItemNotFound;
    use security_framework_sys::item::{
        kSecAttrAccessGroup, kSecAttrAccount, kSecAttrService, kSecClass,
        kSecClassGenericPassword, kSecReturnData, kSecUseDataProtectionKeychain,
    };
    use security_framework_sys::keychain_item::{SecItemCopyMatching, SecItemDelete};

    /// The app's `keychain-access-groups` entitlement value, baked in at build time
    /// from the `KEYCHAIN_ACCESS_GROUP` env var (see Makefile / release.yml). `None`
    /// in unsigned dev builds, where there's no custom access group to pin to.
    ///
    /// Without pinning this explicitly, `SecItemAdd` and `SecItemCopyMatching` can
    /// each fall back to a different implicit default access group when the app has
    /// exactly one custom (non-default) group entitled, causing a write to report
    /// success while an immediately-following read of the same item misses.
    const ACCESS_GROUP: Option<&str> = option_env!("KEYCHAIN_ACCESS_GROUP");

    /// Build the base query attributes for a generic password in the Data
    /// Protection Keychain.  The DPK flag causes macOS to bypass ACL-based
    /// confirmation dialogs entirely.
    fn dpk_query(service: &str, account: &str) -> Vec<(CFString, CFType)> {
        unsafe {
            let mut query = vec![
                (
                    CFString::wrap_under_get_rule(kSecClass),
                    CFString::wrap_under_get_rule(kSecClassGenericPassword).into_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecAttrService),
                    CFString::from(service).into_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecAttrAccount),
                    CFString::from(account).into_CFType(),
                ),
                (
                    CFString::wrap_under_get_rule(kSecUseDataProtectionKeychain),
                    CFBoolean::from(true).into_CFType(),
                ),
            ];
            if let Some(group) = ACCESS_GROUP {
                query.push((
                    CFString::wrap_under_get_rule(kSecAttrAccessGroup),
                    CFString::from(group).into_CFType(),
                ));
            }
            query
        }
    }

    fn extract_bytes(ret: CFTypeRef) -> Option<Vec<u8>> {
        if ret.is_null() {
            return None;
        }
        let type_id = unsafe { CFGetTypeID(ret) };
        if type_id == CFData::type_id() {
            let data = unsafe { CFData::wrap_under_create_rule(ret as CFDataRef) };
            return Some(data.bytes().to_vec());
        }
        unsafe { CFRelease(ret) };
        None
    }

    /// Read from the Data Protection Keychain — never prompts.
    ///
    /// Returns `Ok(None)` when the item genuinely doesn't exist, and `Err(status)`
    /// for any other failure (e.g. `errSecMissingEntitlement` when the app's
    /// `keychain-access-groups` entitlement isn't valid) so callers can tell
    /// "no secret was ever stored" apart from "the keychain refused access".
    pub fn read_dpk(service: &str, account: &str) -> Result<Option<Vec<u8>>, i32> {
        let mut query = dpk_query(service, account);
        query.push((
            unsafe { CFString::wrap_under_get_rule(kSecReturnData) },
            CFBoolean::from(true).into_CFType(),
        ));
        let params = CFDictionary::from_CFType_pairs(&query);
        let mut ret: CFTypeRef = std::ptr::null();
        let status = unsafe { SecItemCopyMatching(params.as_concrete_TypeRef(), &mut ret) };
        if status == errSecItemNotFound {
            return Ok(None);
        }
        if status != 0 {
            return Err(status);
        }
        Ok(extract_bytes(ret))
    }

    /// Delete from the Data Protection Keychain.
    pub fn remove_dpk(service: &str, account: &str) {
        let query = dpk_query(service, account);
        let params = CFDictionary::from_CFType_pairs(&query);
        unsafe { SecItemDelete(params.as_concrete_TypeRef()) };
    }

    /// Read from the legacy keychain (may show ACL prompt for old items).
    /// Used only as a one-time fallback during migration.
    ///
    /// Same `Ok(None)` vs `Err(status)` distinction as [`read_dpk`].
    pub fn read_legacy(service: &str, account: &str) -> Result<Option<Vec<u8>>, i32> {
        match security_framework::passwords::get_generic_password(service, account) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.code() == errSecItemNotFound => Ok(None),
            Err(e) => Err(e.code()),
        }
    }

    /// Delete from the legacy keychain — typically silent for the owning app.
    pub fn remove_legacy(service: &str, account: &str) {
        let _ = security_framework::passwords::delete_generic_password(service, account);
    }
}

// ── Public helpers ────────────────────────────────────────────────────────────

/// Reads a secret from the keychain.
///
/// The Data Protection Keychain (`kSecUseDataProtectionKeychain`) has proven
/// unreliable on this app's Team ID/entitlement combination in testing: a
/// write can report success and be immediately read back successfully, yet
/// the item is gone moments later — even within the same process, with no
/// error at any step. It is checked here only as a courtesy in case an item
/// really did land there durably, but it is never written to (see
/// `keychain_write`), and a hit here is not treated as authoritative over a
/// miss — everything durable lives in the legacy keychain.
///
/// `Ok(None)` means no secret was ever stored under this account. `Err(_)`
/// means the keychain itself refused access outright.
#[cfg(target_os = "macos")]
pub fn read_keychain_secret(service: &str, account: &str) -> Result<Option<String>, String> {
    if let Ok(Some(bytes)) = macos::read_dpk(service, account) {
        return Ok(String::from_utf8(bytes).ok());
    }

    match macos::read_legacy(service, account) {
        Ok(Some(bytes)) => Ok(String::from_utf8(bytes).ok()),
        Ok(None) => Ok(None),
        Err(status) => Err(format!(
            "keychain access denied (status {status})"
        )),
    }
}

#[cfg(not(target_os = "macos"))]
pub fn read_keychain_secret(service: &str, account: &str) -> Result<Option<String>, String> {
    let entry = Entry::new(service, account).map_err(|e| e.to_string())?;
    match entry.get_password() {
        Ok(pw) => Ok(Some(pw)),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(e.to_string()),
    }
}

// ── Per-connection secret bundle ──────────────────────────────────────────────
//
// All of a connection's secrets (DB password, SSH password or key passphrase,
// extra accounts' passwords) live in ONE keychain item, account
// "{connection_id}:secrets", holding a JSON object of secret_type → value.
//
// Each keychain item has its own access list, so macOS asks separately for
// every item it hasn't been told to always allow. Keeping one item per
// connection means connecting asks at most once, where it used to ask once
// for the DB password and again for the SSH secret.
//
// Older versions stored one item per secret ("{connection_id}:{secret_type}").
// The first read of a connection that has no bundle yet gathers those
// items into a new bundle. If any of them can't be read (e.g. the user clicks
// Deny), no bundle is written: the old items stay the source of truth, changes
// keep going to them, and the next read tries again. Only a caller that needs
// one of the unreadable secrets gets an error.
//
// The old items aren't deleted once gathered, because deleting can itself
// prompt. They're ignored once the bundle exists, and they're removed when
// their secret is cleared or the connection is deleted.
//
// Keychain calls can block on a prompt for as long as the user leaves it up,
// so the async functions below run them on tokio's blocking pool rather than
// tying up an async worker.

const SERVICE: &str = "rowmance";

/// Secret types stored by older versions, besides the per-account ones.
const LEGACY_SECRET_TYPES: [&str; 3] = ["db_password", "ssh_password", "ssh_key_passphrase"];

/// Secret values by secret type (e.g. "db_password").
pub type SecretValues = BTreeMap<String, String>;

/// A connection's secrets as read from the keychain.
#[derive(Debug, Default, Clone)]
pub struct ConnectionSecrets {
    values: SecretValues,
    /// Secret types whose older per-secret item exists but couldn't be read.
    unreadable: BTreeSet<String>,
}

impl ConnectionSecrets {
    #[cfg(test)]
    pub fn from_values(values: SecretValues) -> Self {
        Self {
            values,
            unreadable: BTreeSet::new(),
        }
    }

    #[cfg(test)]
    pub fn with_unreadable(mut self, secret_type: &str) -> Self {
        self.unreadable.insert(secret_type.to_owned());
        self
    }

    /// The stored secret, if any, for when it's needed: errors when it exists
    /// but the keychain refused to give it, rather than carrying on without it
    /// (connecting with an empty password just gives a confusing "wrong
    /// password" error from the database).
    pub fn require(&self, secret_type: &str) -> Result<Option<String>, AppError> {
        if self.unreadable.contains(secret_type) {
            return Err(keychain_error(format!(
                "access to the {} was denied",
                describe_secret_type(secret_type)
            )));
        }
        Ok(self.values.get(secret_type).cloned())
    }

    /// The stored secret, if it could be read; for best-effort uses such as
    /// copying or exporting.
    pub fn get(&self, secret_type: &str) -> Option<String> {
        self.values.get(secret_type).cloned()
    }
}

fn describe_secret_type(secret_type: &str) -> &str {
    match secret_type {
        "db_password" => "database password",
        "ssh_password" => "SSH password",
        "ssh_key_passphrase" => "SSH key passphrase",
        _ => "account password",
    }
}

/// Serialises read-modify-write of bundles, so two quick updates to the same
/// connection can't lose one another's change.
static BUNDLE_LOCK: Mutex<()> = Mutex::new(());

fn bundle_account(connection_id: &str) -> String {
    format!("{connection_id}:secrets")
}

fn legacy_account(connection_id: &str, secret_type: &str) -> String {
    format!("{connection_id}:{secret_type}")
}

/// Keychain secret type for an extra account's password.
pub fn account_secret_type(account_id: &str) -> String {
    format!("account:{account_id}:db_password")
}

fn legacy_secret_types(account_ids: &[String]) -> impl Iterator<Item = String> + '_ {
    LEGACY_SECRET_TYPES
        .iter()
        .map(|t| t.to_string())
        .chain(account_ids.iter().map(|id| account_secret_type(id)))
}

fn keychain_error(e: impl std::fmt::Display) -> AppError {
    AppError::new(
        "KEYCHAIN_ERROR",
        format!("Could not read the stored passwords from the system keychain: {e}"),
    )
}

fn write_bundle(connection_id: &str, values: &SecretValues) -> Result<(), AppError> {
    let json = serde_json::to_string(values)
        .map_err(|e| AppError::new("KEYCHAIN_ERROR", e.to_string()))?;
    keychain_write(SERVICE, &bundle_account(connection_id), json.as_bytes())
}

/// Where a connection's secrets currently live.
enum Stored {
    Bundle(SecretValues),
    /// No bundle yet: still in older per-secret items.
    Legacy(ConnectionSecrets),
}

/// Reads a connection's secrets, building its bundle from older per-secret
/// items when there isn't one yet and they can all be read.
/// Callers must hold `BUNDLE_LOCK`.
fn read_locked(connection_id: &str, account_ids: &[String]) -> Result<Stored, AppError> {
    if let Some(json) =
        read_keychain_secret(SERVICE, &bundle_account(connection_id)).map_err(keychain_error)?
    {
        let values = serde_json::from_str(&json)
            .map_err(|e| keychain_error(format!("the stored data is not valid ({e})")))?;
        return Ok(Stored::Bundle(values));
    }

    let mut secrets = ConnectionSecrets::default();
    for secret_type in legacy_secret_types(account_ids) {
        match read_keychain_secret(SERVICE, &legacy_account(connection_id, &secret_type)) {
            Ok(Some(value)) if !value.is_empty() => {
                secrets.values.insert(secret_type, value);
            }
            Ok(_) => {}
            Err(_) => {
                secrets.unreadable.insert(secret_type);
            }
        }
    }
    if secrets.unreadable.is_empty() && !secrets.values.is_empty() {
        // Best effort: if this fails, the next read just gathers them again.
        if write_bundle(connection_id, &secrets.values).is_ok() {
            return Ok(Stored::Bundle(secrets.values));
        }
    }
    Ok(Stored::Legacy(secrets))
}

fn lock_bundles() -> std::sync::MutexGuard<'static, ()> {
    BUNDLE_LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn read_connection_secrets_blocking(
    connection_id: &str,
    account_ids: &[String],
) -> Result<ConnectionSecrets, AppError> {
    let _guard = lock_bundles();
    Ok(match read_locked(connection_id, account_ids)? {
        Stored::Bundle(values) => ConnectionSecrets {
            values,
            unreadable: BTreeSet::new(),
        },
        Stored::Legacy(secrets) => secrets,
    })
}

fn update_connection_secrets_blocking(
    connection_id: &str,
    account_ids: &[String],
    changes: &[(String, Option<String>)],
) -> Result<(), AppError> {
    let _guard = lock_bundles();
    let mut values = match read_locked(connection_id, account_ids)? {
        Stored::Bundle(values) => values,
        Stored::Legacy(secrets) if secrets.values.is_empty() && secrets.unreadable.is_empty() => {
            // Nothing stored anywhere yet: start a bundle.
            SecretValues::new()
        }
        Stored::Legacy(_) => {
            // Some old items couldn't be read, so they can't be moved into a
            // bundle yet. Keep making changes to the old items so nothing
            // goes missing; the next full read moves everything over.
            for (secret_type, value) in changes {
                let account = legacy_account(connection_id, secret_type);
                match value.as_ref().filter(|v| !v.is_empty()) {
                    Some(v) => keychain_write(SERVICE, &account, v.as_bytes())?,
                    None => keychain_remove(SERVICE, &account)?,
                }
            }
            return Ok(());
        }
    };
    for (secret_type, value) in changes {
        match value.as_ref().filter(|v| !v.is_empty()) {
            Some(v) => {
                values.insert(secret_type.clone(), v.clone());
            }
            None => {
                values.remove(secret_type);
                // Otherwise an older per-secret item could be gathered back in
                // if the bundle is later removed for being empty.
                keychain_remove(SERVICE, &legacy_account(connection_id, secret_type))?;
            }
        }
    }
    if values.is_empty() {
        keychain_remove(SERVICE, &bundle_account(connection_id))
    } else {
        write_bundle(connection_id, &values)
    }
}

fn delete_connection_secrets_blocking(connection_id: &str, account_ids: &[String]) {
    let _guard = lock_bundles();
    let _ = keychain_remove(SERVICE, &bundle_account(connection_id));
    for secret_type in legacy_secret_types(account_ids) {
        let _ = keychain_remove(SERVICE, &legacy_account(connection_id, &secret_type));
    }
}

/// Runs a keychain operation on tokio's blocking pool.
async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|e| AppError::new("KEYCHAIN_ERROR", e.to_string()))?
}

/// Ids of a connection's extra accounts.
pub async fn connection_account_ids(
    pool: &SqlitePool,
    connection_id: &str,
) -> Result<Vec<String>, AppError> {
    sqlx::query_scalar::<_, String>("SELECT id FROM connection_accounts WHERE connection_id = ?")
        .bind(connection_id)
        .fetch_all(pool)
        .await
        .map_err(|e| AppError::new("DB_ERROR", e.to_string()))
}

/// Reads all of a connection's secrets with a single keychain read (once the
/// bundle exists). `account_ids` are the connection's extra accounts, needed
/// only to find their passwords in items written by older versions.
pub async fn read_connection_secrets(
    connection_id: &str,
    account_ids: &[String],
) -> Result<ConnectionSecrets, AppError> {
    let (id, ids) = (connection_id.to_owned(), account_ids.to_vec());
    blocking(move || read_connection_secrets_blocking(&id, &ids)).await
}

/// Reads all of a connection's secrets, looking up its accounts first.
pub async fn load_connection_secrets(
    pool: &SqlitePool,
    connection_id: &str,
) -> Result<ConnectionSecrets, AppError> {
    let account_ids = connection_account_ids(pool, connection_id).await?;
    read_connection_secrets(connection_id, &account_ids).await
}

/// Sets (`Some`) or removes (`None`) secrets for a connection.
/// Empty values count as removal.
pub async fn update_connection_secrets(
    connection_id: &str,
    account_ids: &[String],
    changes: Vec<(String, Option<String>)>,
) -> Result<(), AppError> {
    let (id, ids) = (connection_id.to_owned(), account_ids.to_vec());
    blocking(move || update_connection_secrets_blocking(&id, &ids, &changes)).await
}

/// Writes a whole bundle for a connection that has no secrets yet (a new,
/// duplicated or imported connection).
pub async fn write_new_connection_secrets(
    connection_id: &str,
    values: SecretValues,
) -> Result<(), AppError> {
    let values: SecretValues = values.into_iter().filter(|(_, v)| !v.is_empty()).collect();
    if values.is_empty() {
        return Ok(());
    }
    let id = connection_id.to_owned();
    blocking(move || {
        let _guard = lock_bundles();
        write_bundle(&id, &values)
    })
    .await
}

/// Removes every secret stored for a connection, in both the bundle and the
/// per-secret items written by older versions.
pub async fn delete_connection_secrets(connection_id: &str, account_ids: &[String]) {
    let (id, ids) = (connection_id.to_owned(), account_ids.to_vec());
    let _ = blocking(move || {
        delete_connection_secrets_blocking(&id, &ids);
        Ok(())
    })
    .await;
}

// ── Tauri commands ────────────────────────────────────────────────────────────

/// Store a secret in the OS keychain.
#[tauri::command]
pub async fn keychain_store(
    sqlite: State<'_, SqlitePool>,
    connection_id: String,
    secret_type: String,
    value: String,
) -> Result<(), AppError> {
    let account_ids = connection_account_ids(sqlite.inner(), &connection_id).await?;
    update_connection_secrets(&connection_id, &account_ids, vec![(secret_type, Some(value))])
        .await
}

/// Retrieve a secret from the OS keychain; returns None if not present.
#[tauri::command]
pub async fn keychain_retrieve(
    sqlite: State<'_, SqlitePool>,
    connection_id: String,
    secret_type: String,
) -> Result<Option<String>, AppError> {
    load_connection_secrets(sqlite.inner(), &connection_id)
        .await?
        .require(&secret_type)
}

/// Delete a secret from the OS keychain. No-ops if not present.
#[tauri::command]
pub async fn keychain_delete(
    sqlite: State<'_, SqlitePool>,
    connection_id: String,
    secret_type: String,
) -> Result<(), AppError> {
    let account_ids = connection_account_ids(sqlite.inner(), &connection_id).await?;
    update_connection_secrets(&connection_id, &account_ids, vec![(secret_type, None)]).await
}

/// Writes a secret to the legacy (non-DPK) generic-password keychain — the
/// only storage observed to be reliable in testing (see `read_keychain_secret`).
/// Delete-then-add ensures a clean `SecItemAdd`-created item rather than an
/// update on top of a pre-existing item from the old `keyring` crate, which
/// avoids a second/duplicate ACL prompt.
#[cfg(target_os = "macos")]
fn keychain_write(service: &str, account: &str, value: &[u8]) -> Result<(), AppError> {
    macos::remove_legacy(service, account);
    security_framework::passwords::set_generic_password(service, account, value)
        .map_err(|e| AppError::new("KEYCHAIN_ERROR", e.to_string()))
}

#[cfg(not(target_os = "macos"))]
fn keychain_write(service: &str, account: &str, value: &[u8]) -> Result<(), AppError> {
    let s = String::from_utf8(value.to_vec())
        .map_err(|e| AppError::new("KEYCHAIN_ERROR", e.to_string()))?;
    Entry::new(service, account)
        .map_err(|e| AppError::new("KEYCHAIN_ERROR", e.to_string()))?
        .set_password(&s)
        .map_err(|e| AppError::new("KEYCHAIN_ERROR", e.to_string()))
}

#[cfg(target_os = "macos")]
fn keychain_remove(service: &str, account: &str) -> Result<(), AppError> {
    // Remove from both locations — we don't know which one the item is in.
    macos::remove_dpk(service, account);
    macos::remove_legacy(service, account);
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn keychain_remove(service: &str, account: &str) -> Result<(), AppError> {
    let e =
        Entry::new(service, account).map_err(|e| AppError::new("KEYCHAIN_ERROR", e.to_string()))?;
    match e.delete_credential() {
        Ok(_) => Ok(()),
        Err(keyring::Error::NoEntry) => Ok(()),
        Err(err) => Err(AppError::new("KEYCHAIN_ERROR", err.to_string())),
    }
}

/// Migrate any existing plaintext passwords from SQLite to the keychain.
/// Called once on startup; safe to call multiple times.
pub async fn migrate_passwords_to_keychain(sqlite: &SqlitePool) {
    #[derive(sqlx::FromRow)]
    struct PasswordRow {
        id: String,
        password: Option<String>,
    }

    let rows: Result<Vec<PasswordRow>, _> = sqlx::query_as::<_, PasswordRow>(
        "SELECT id, password FROM connection_profiles WHERE password IS NOT NULL AND password != ''",
    )
    .fetch_all(sqlite)
    .await;

    if let Ok(rows) = rows {
        for row in rows {
            if let Some(pw) = row.password {
                if pw.is_empty() {
                    continue;
                }
                // Only migrate if not already in the keychain. Treat a read
                // error the same as "not present" here — this is a one-time,
                // best-effort migration, not the security-sensitive read path.
                let account_ids = connection_account_ids(sqlite, &row.id)
                    .await
                    .unwrap_or_default();
                let stored = read_connection_secrets(&row.id, &account_ids)
                    .await
                    .ok()
                    .and_then(|s| s.get("db_password"));
                if stored.is_none() {
                    let _ = update_connection_secrets(
                        &row.id,
                        &account_ids,
                        vec![("db_password".to_owned(), Some(pw))],
                    )
                    .await;
                }
                // Null out the stored password.
                let _ = sqlx::query("UPDATE connection_profiles SET password = NULL WHERE id = ?")
                    .bind(&row.id)
                    .execute(sqlite)
                    .await;
            }
        }
    }
}

#[cfg(all(test, not(target_os = "macos")))]
mod tests {
    use super::*;

    #[test]
    fn entry_name_roundtrip() {
        // On non-macOS we still use keyring; just verify Entry::new doesn't panic.
        let _ = Entry::new("rowmance", "conn-123:db_password");
    }
}
