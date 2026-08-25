/// Tauri commands for reading the system clipboard.
///
/// Uses `arboard` directly rather than the webview's Async Clipboard API —
/// `navigator.clipboard.readText()` triggers WebKit's "Allow Paste" popover
/// on every call, which is a jarring UX for features that read the
/// clipboard proactively (e.g. pre-filling a filter value).
use crate::error::AppError;

#[tauri::command]
pub fn clipboard_read_text() -> Result<String, AppError> {
    let mut clipboard =
        arboard::Clipboard::new().map_err(|e| AppError::new("CLIPBOARD_ERROR", e.to_string()))?;
    match clipboard.get_text() {
        Ok(text) => Ok(text),
        Err(arboard::Error::ContentNotAvailable) => Ok(String::new()),
        Err(e) => Err(AppError::new("CLIPBOARD_ERROR", e.to_string())),
    }
}
