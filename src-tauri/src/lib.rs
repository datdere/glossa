use std::fs;
use std::time::UNIX_EPOCH;
use tauri::Manager;

/// Reads a text file. Invalid UTF-8 is replaced rather than refused.
#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    fs::read(&path)
        .map(|b| String::from_utf8_lossy(&b).into_owned())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn write_text(path: String, content: String) -> Result<(), String> {
    fs::write(&path, content).map_err(|e| e.to_string())
}

/// Last-modified time in milliseconds, used to notice edits made by other programs.
#[tauri::command]
fn file_mtime(path: String) -> Result<u64, String> {
    let modified = fs::metadata(&path)
        .and_then(|m| m.modified())
        .map_err(|e| e.to_string())?;
    let d = modified.duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?;
    Ok(d.as_millis() as u64)
}

/// A file passed on the command line ("Open with", or `glossa A.md`).
#[tauri::command]
fn initial_file() -> Option<String> {
    std::env::args()
        .skip(1)
        .find(|a| !a.starts_with('-') && std::path::Path::new(a).is_file())
}

/// The open tabs from the last run, kept in the app's config folder
/// (Windows: %APPDATA%\app.glossa.editor, macOS: ~/Library/Application Support/app.glossa.editor).
fn session_file(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("session.json"))
}

#[tauri::command]
fn load_session(app: tauri::AppHandle) -> Result<String, String> {
    match fs::read_to_string(session_file(&app)?) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    }
}

/// Written to a temporary file first, so a crash mid-write never leaves half a record.
#[tauri::command]
fn save_session(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = session_file(&app)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &path).map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_text, write_text, file_mtime, initial_file, load_session, save_session
        ])
        .run(tauri::generate_context!())
        .expect("error while running Glossa");
}
