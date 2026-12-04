use std::fs;
use std::time::UNIX_EPOCH;
use tauri::Manager;

/// File access can hang (a dropped network drive, a stopped WSL), so it runs on a
/// worker thread: a slow file never freezes the window.
async fn off_thread<T: Send + 'static>(
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| e.to_string())?
}

/// Reads a text file. Invalid UTF-8 is replaced rather than refused.
#[tauri::command]
async fn read_text(path: String) -> Result<String, String> {
    off_thread(move || {
        fs::read(&path)
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
async fn write_text(path: String, content: String) -> Result<(), String> {
    off_thread(move || fs::write(&path, content).map_err(|e| e.to_string())).await
}

/// Last-modified time in milliseconds, used to notice edits made by other programs.
#[tauri::command]
async fn file_mtime(path: String) -> Result<u64, String> {
    off_thread(move || {
        let modified = fs::metadata(&path)
            .and_then(|m| m.modified())
            .map_err(|e| e.to_string())?;
        let d = modified.duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?;
        Ok(d.as_millis() as u64)
    })
    .await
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
async fn load_session(app: tauri::AppHandle) -> Result<String, String> {
    let path = session_file(&app)?;
    off_thread(move || match fs::read_to_string(path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    })
    .await
}

/// Written to a temporary file first, so a crash mid-write never leaves half a record.
#[tauri::command]
async fn save_session(app: tauri::AppHandle, data: String) -> Result<(), String> {
    let path = session_file(&app)?;
    off_thread(move || {
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, data).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &path).map_err(|e| e.to_string())
    })
    .await
}

/// Small records the app keeps for itself, one file per key in the config folder's
/// `records` folder. Keys are made by the app (letters, digits, '-').
fn record_file(app: &tauri::AppHandle, key: &str) -> Result<std::path::PathBuf, String> {
    if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("bad key".into());
    }
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?.join("records");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join(format!("{key}.json")))
}

#[tauri::command]
async fn app_read(app: tauri::AppHandle, key: String) -> Result<String, String> {
    let path = record_file(&app, &key)?;
    off_thread(move || match fs::read_to_string(path) {
        Ok(s) => Ok(s),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e.to_string()),
    })
    .await
}

/// Empty data removes the record.
#[tauri::command]
async fn app_write(app: tauri::AppHandle, key: String, data: String) -> Result<(), String> {
    let path = record_file(&app, &key)?;
    off_thread(move || {
        if data.is_empty() {
            return match fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
                _ => Ok(()),
            };
        }
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, data).map_err(|e| e.to_string())?;
        fs::rename(&tmp, &path).map_err(|e| e.to_string())
    })
    .await
}

/// Where to write the result of a self-check, when the app is started for one.
#[tauri::command]
fn selftest_output() -> Option<String> {
    std::env::var("GLOSSA_SELFTEST").ok().filter(|s| !s.is_empty())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            read_text, write_text, file_mtime, initial_file, load_session, save_session, app_read,
            app_write, selftest_output
        ])
        // "새 창" windows belong to the main one: closing it ends the app
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let tauri::WindowEvent::Destroyed = event {
                    window.app_handle().exit(0);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running Glossa");
}
