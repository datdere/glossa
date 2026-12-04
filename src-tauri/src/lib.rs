use std::fs;
use std::time::UNIX_EPOCH;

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![read_text, write_text, file_mtime, initial_file])
        .run(tauri::generate_context!())
        .expect("error while running Glossa");
}
