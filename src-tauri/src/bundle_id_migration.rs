//! Carries webview storage over from the app's old bundle identifier.
//!
//! WebKit keeps a webview's local storage under `~/Library/WebKit/<bundle id>`,
//! so when the identifier changed from `com.jherbert.rowmance` to
//! `software.devotion.rowmance` the theme, search filters, What's New state
//! and any not-yet-migrated dashboards would otherwise be left behind. This
//! runs before any window is created and copies the old folder across once.
//! The old folder is never touched, so going back to an older build still works.

use std::fs;
use std::io;
use std::path::Path;

pub const OLD_BUNDLE_ID: &str = "com.jherbert.rowmance";
pub const NEW_BUNDLE_ID: &str = "software.devotion.rowmance";

/// Copy `~/Library/WebKit/<old id>` to `~/Library/WebKit/<new id>` if the new
/// one doesn't exist yet. Failures are logged and otherwise ignored: losing
/// webview storage is better than not starting.
pub fn migrate_webkit_storage() {
    #[cfg(target_os = "macos")]
    {
        let Some(home) = std::env::var_os("HOME") else {
            return;
        };
        let webkit = Path::new(&home).join("Library").join("WebKit");
        if let Err(e) = migrate(&webkit, OLD_BUNDLE_ID, NEW_BUNDLE_ID) {
            eprintln!("Could not carry over webview storage from {OLD_BUNDLE_ID}: {e}");
        }
    }
}

/// Copy `root/old` to `root/new` unless `new` already exists or `old` doesn't.
/// The copy goes to a temporary folder first and is renamed into place, so an
/// interrupted copy never looks finished and is simply tried again next time.
/// Returns whether anything was copied.
pub fn migrate(root: &Path, old: &str, new: &str) -> io::Result<bool> {
    let from = root.join(old);
    let to = root.join(new);
    if to.exists() || !from.is_dir() {
        return Ok(false);
    }
    let partial = root.join(format!("{new}.migrating"));
    if partial.exists() {
        fs::remove_dir_all(&partial)?;
    }
    copy_dir(&from, &partial)?;
    fs::rename(&partial, &to)?;
    Ok(true)
}

fn copy_dir(from: &Path, to: &Path) -> io::Result<()> {
    fs::create_dir_all(to)?;
    for entry in fs::read_dir(from)? {
        let entry = entry?;
        let kind = entry.file_type()?;
        let target = to.join(entry.file_name());
        if kind.is_dir() {
            copy_dir(&entry.path(), &target)?;
        } else if kind.is_file() {
            fs::copy(entry.path(), &target)?;
        }
        // Symlinks and sockets are skipped: WebKit's storage holds neither.
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn copies_the_old_folder_with_everything_in_it() {
        let root = tempfile::tempdir().unwrap();
        let old = root.path().join(OLD_BUNDLE_ID);
        write(&old.join("WebsiteData/LocalStorage/a.sqlite3"), "storage");
        write(&old.join("WebsiteData/other.txt"), "other");

        assert!(migrate(root.path(), OLD_BUNDLE_ID, NEW_BUNDLE_ID).unwrap());

        let new = root.path().join(NEW_BUNDLE_ID);
        let read = |p: &str| fs::read_to_string(new.join(p)).unwrap();
        assert_eq!(read("WebsiteData/LocalStorage/a.sqlite3"), "storage");
        assert_eq!(read("WebsiteData/other.txt"), "other");
        // The old folder is left alone, and no partial folder remains.
        assert!(old.join("WebsiteData/other.txt").exists());
        assert!(!root
            .path()
            .join(format!("{NEW_BUNDLE_ID}.migrating"))
            .exists());
    }

    #[test]
    fn never_overwrites_storage_under_the_new_id() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join(OLD_BUNDLE_ID).join("f"), "old");
        write(&root.path().join(NEW_BUNDLE_ID).join("f"), "new");

        assert!(!migrate(root.path(), OLD_BUNDLE_ID, NEW_BUNDLE_ID).unwrap());
        let kept = fs::read_to_string(root.path().join(NEW_BUNDLE_ID).join("f")).unwrap();
        assert_eq!(kept, "new");
    }

    #[test]
    fn does_nothing_without_an_old_folder() {
        let root = tempfile::tempdir().unwrap();
        assert!(!migrate(root.path(), OLD_BUNDLE_ID, NEW_BUNDLE_ID).unwrap());
        assert!(!root.path().join(NEW_BUNDLE_ID).exists());
    }

    #[test]
    fn an_interrupted_copy_is_redone() {
        let root = tempfile::tempdir().unwrap();
        write(&root.path().join(OLD_BUNDLE_ID).join("f"), "old");
        write(
            &root
                .path()
                .join(format!("{NEW_BUNDLE_ID}.migrating"))
                .join("half"),
            "partial",
        );

        assert!(migrate(root.path(), OLD_BUNDLE_ID, NEW_BUNDLE_ID).unwrap());
        let new = root.path().join(NEW_BUNDLE_ID);
        assert_eq!(fs::read_to_string(new.join("f")).unwrap(), "old");
        assert!(!new.join("half").exists());
    }
}
