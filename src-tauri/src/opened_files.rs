//! Files the OS asks Rowmance to open (Finder "Open With", double-click,
//! dropping on the Dock icon, or a path passed on the command line).
//!
//! On a cold launch the request arrives before the webview has registered its
//! `file:opened` listener, so paths are queued here until the frontend calls
//! `app_take_opened_files`. From then on they're emitted straight away.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_fs::FsExt;

use crate::connections::types::DialectInfo;

pub const OPENED_EVENT: &str = "file:opened";

#[derive(Default)]
pub struct OpenedFiles {
    inner: Mutex<Queue>,
}

#[derive(Default)]
struct Queue {
    frontend_ready: bool,
    pending: Vec<String>,
}

impl OpenedFiles {
    /// Queue `paths` until the frontend is ready. Returns them back if it
    /// already is, meaning the caller should emit them now.
    pub fn push(&self, paths: Vec<String>) -> Option<Vec<String>> {
        let mut queue = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if queue.frontend_ready {
            Some(paths)
        } else {
            queue.pending.extend(paths);
            None
        }
    }

    /// Mark the frontend as ready and return everything queued so far.
    pub fn take(&self) -> Vec<String> {
        let mut queue = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        queue.frontend_ready = true;
        std::mem::take(&mut queue.pending)
    }
}

/// Whether Rowmance can open this file: a `.sql` script or a database file
/// with an extension some engine claims (e.g. `.sqlite`).
pub fn is_openable(path: &str) -> bool {
    let Some(ext) = Path::new(path).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let ext = ext.to_ascii_lowercase();
    ext == "sql"
        || DialectInfo::all_known()
            .iter()
            .any(|(_, d)| d.file_extensions.contains(&ext))
}

/// Local file paths from the URLs of a macOS open-files request.
pub fn paths_from_urls(urls: &[url::Url]) -> Vec<String> {
    urls.iter()
        .filter_map(|u| u.to_file_path().ok())
        .filter_map(|p| p.to_str().map(String::from))
        .filter(|p| is_openable(p))
        .collect()
}

/// Openable file paths among the process arguments (skipping the executable).
/// Windows and Linux pass the file this way when it's opened from the shell.
/// Relative paths are resolved against `cwd`, the directory the process was
/// launched from (which for a second launch isn't this process's own).
pub fn paths_from_args<I: IntoIterator<Item = String>>(args: I, cwd: Option<&Path>) -> Vec<String> {
    args.into_iter()
        .skip(1)
        .filter(|a| !a.starts_with('-') && is_openable(a))
        .filter_map(|a| {
            let path = match cwd {
                Some(cwd) if Path::new(&a).is_relative() => cwd.join(&a),
                _ => PathBuf::from(a),
            };
            if !path.is_file() {
                return None;
            }
            path.into_os_string().into_string().ok()
        })
        .collect()
}

/// Called when Rowmance is launched again while already running, with the
/// second launch's arguments and working directory: open its files here (the
/// single-instance plugin then exits it), or just bring Rowmance to the front.
#[cfg(any(target_os = "windows", target_os = "linux"))]
pub fn open_from_second_instance(app: &AppHandle, argv: Vec<String>, cwd: String) {
    let cwd = (!cwd.is_empty()).then(|| PathBuf::from(cwd));
    let paths = paths_from_args(argv, cwd.as_deref());
    if !paths.is_empty() {
        open_paths(app, paths);
        return;
    }
    let windows = app.webview_windows();
    if let Some(window) = windows.get("main").or_else(|| windows.values().next()) {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

/// Hand `paths` to the frontend now, or queue them until it's ready.
pub fn open_paths(app: &AppHandle, paths: Vec<String>) {
    if paths.is_empty() {
        return;
    }
    let Some(state) = app.try_state::<OpenedFiles>() else {
        return;
    };
    // Let the frontend read the file, as the file dialog does for files it picks.
    if let Some(scope) = app.try_fs_scope() {
        for path in &paths {
            let _ = scope.allow_file(path);
        }
    }
    let Some(paths) = state.push(paths) else {
        return;
    };
    // Send to one window only, so a file isn't opened once per window.
    let windows = app.webview_windows();
    let target = windows
        .values()
        .find(|w| w.is_focused().unwrap_or(false))
        .or_else(|| windows.get("main"))
        .or_else(|| windows.values().next());
    match target {
        Some(window) => {
            let _ = window.unminimize();
            let _ = window.set_focus();
            let _ = window.emit_to(window.label(), OPENED_EVENT, paths);
        }
        None => {
            let _ = app.emit(OPENED_EVENT, paths);
        }
    }
}

/// Called by the frontend once its `file:opened` listener is registered.
/// Returns files opened before then (e.g. the file that launched the app).
#[tauri::command]
pub fn app_take_opened_files(state: State<'_, OpenedFiles>) -> Vec<String> {
    state.take()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn queues_until_frontend_is_ready() {
        let files = OpenedFiles::default();
        assert_eq!(files.push(vec!["/a.sql".into()]), None);
        assert_eq!(files.push(vec!["/b.db".into()]), None);
        assert_eq!(files.take(), vec!["/a.sql".to_owned(), "/b.db".to_owned()]);
    }

    #[test]
    fn passes_through_once_ready() {
        let files = OpenedFiles::default();
        assert!(files.take().is_empty());
        assert_eq!(
            files.push(vec!["/a.sql".into()]),
            Some(vec!["/a.sql".to_owned()])
        );
        assert!(files.take().is_empty());
    }

    #[test]
    fn take_drains_the_queue() {
        let files = OpenedFiles::default();
        files.push(vec!["/a.sql".into()]);
        assert_eq!(files.take().len(), 1);
        assert!(files.take().is_empty());
    }

    #[test]
    fn recognises_openable_files() {
        for path in [
            "/x/q.sql",
            "/x/Q.SQL",
            "/x/a.sqlite",
            "/x/a.sqlite3",
            "/x/a.db",
            "/x/a.db3",
            "/x/a.s3db",
        ] {
            assert!(is_openable(path), "{path}");
        }
        for path in ["/x/a.txt", "/x/sql", "/x/a.sql.bak", "/x/", ""] {
            assert!(!is_openable(path), "{path}");
        }
    }

    #[test]
    fn paths_from_urls_keeps_openable_local_files() {
        let urls = [
            url::Url::parse("file:///Users/me/My%20Data.sqlite").unwrap(),
            url::Url::parse("file:///Users/me/notes.txt").unwrap(),
            url::Url::parse("https://example.com/a.sql").unwrap(),
        ];
        assert_eq!(
            paths_from_urls(&urls),
            vec!["/Users/me/My Data.sqlite".to_owned()]
        );
    }

    #[test]
    fn paths_from_args_skips_exe_flags_and_missing_files() {
        let dir = std::env::temp_dir().join(format!("rowmance-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("a.sqlite");
        std::fs::write(&db, b"").unwrap();
        let db = db.to_str().unwrap().to_owned();

        let args = vec![
            db.clone(),
            "--flag.sql".into(),
            db.clone(),
            dir.join("missing.sql").to_str().unwrap().to_owned(),
            dir.join("a.txt").to_str().unwrap().to_owned(),
        ];
        assert_eq!(paths_from_args(args, None), vec![db]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn paths_from_args_resolves_relative_paths_against_cwd() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("sub")).unwrap();
        let rel_db = dir.path().join("sub").join("b.db");
        let abs_sql = dir.path().join("a.sql");
        std::fs::write(&rel_db, b"").unwrap();
        std::fs::write(&abs_sql, b"").unwrap();
        let abs_sql = abs_sql.to_str().unwrap().to_owned();

        let args = vec![
            "rowmance".into(),
            Path::new("sub").join("b.db").to_str().unwrap().to_owned(),
            abs_sql.clone(),
            "missing.sql".into(),
            "--x.sql".into(),
        ];
        assert_eq!(
            paths_from_args(args, Some(dir.path())),
            vec![rel_db.to_str().unwrap().to_owned(), abs_sql]
        );
    }

    #[test]
    fn paths_from_args_without_cwd_ignores_relative_paths_elsewhere() {
        // A relative name that only exists under another directory isn't found
        // without that directory as `cwd`.
        let dir = tempfile::tempdir().unwrap();
        let name = format!("rowmance-rel-{}.sql", std::process::id());
        std::fs::write(dir.path().join(&name), b"").unwrap();
        let args = vec!["rowmance".to_owned(), name.clone()];
        assert!(paths_from_args(args.clone(), None).is_empty());
        assert_eq!(
            paths_from_args(args, Some(dir.path())),
            vec![dir.path().join(&name).to_str().unwrap().to_owned()]
        );
    }
}
