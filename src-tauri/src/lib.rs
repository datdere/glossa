use std::collections::HashMap;
use std::fs;
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use serde_json::Value;
use tauri::{Emitter, Manager, WebviewWindow};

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
/// Each window keeps its own entry: `{"windows": [{files, active, scroll}, ...]}`.
fn session_file(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("session.json"))
}

/// What the app's windows share, kept here because each window has its own page.
#[derive(Default)]
struct Shared {
    /// each window's open tabs, by label, in the order the windows were opened
    session: Vec<(String, Value)>,
    /// what a window opened by the app starts with, until it asks for it
    boot: HashMap<String, String>,
    /// tabs on their way to another window, by number
    parcels: HashMap<u64, String>,
    /// app windows, the most recently focused first: the best guess at which is on top
    z: Vec<String>,
    /// files sent by a later launch ("Open with" while Glossa is running), until a window opens them
    to_open: Vec<String>,
    /// numbers for parcels, and for windows
    seq: u64,
    windows: u64,
    quitting: bool,
}
type Store<'a> = tauri::State<'a, Mutex<Shared>>;
static SESSION_IO: Mutex<()> = Mutex::new(());

/// The editor windows: the first one ("main") and those the app opens ("glossa-2", ...).
/// Not the 새 창 windows a page opens itself ("main-created-0", ...).
fn is_app_window(label: &str) -> bool {
    label == "main" || (label.starts_with("glossa-") && !label.contains("-created-"))
}

/// Writes every window's entry. Done on a worker thread, one write at a time, each with the
/// newest entries, through a temporary file so a crash mid-write never leaves half a record.
fn persist_session(app: &tauri::AppHandle) -> tauri::async_runtime::JoinHandle<()> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _io = SESSION_IO.lock().unwrap_or_else(|e| e.into_inner());
        let text = {
            let st = app.state::<Mutex<Shared>>();
            let st = st.lock().unwrap_or_else(|e| e.into_inner());
            let windows: Vec<&Value> = st.session.iter().map(|(_, v)| v).collect();
            serde_json::json!({ "windows": windows }).to_string()
        };
        let Ok(path) = session_file(&app) else { return };
        let tmp = path.with_extension("json.tmp");
        if fs::write(&tmp, text).is_ok() {
            let _ = fs::rename(&tmp, &path);
        }
    })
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

/// The calling window's own entry. Answers once it is on disk (an update may end the app next).
#[tauri::command]
async fn save_session(app: tauri::AppHandle, window: WebviewWindow, store: Store<'_>, data: String) -> Result<(), String> {
    let v: Value = serde_json::from_str(&data).map_err(|e| e.to_string())?;
    {
        let mut st = store.lock().map_err(|e| e.to_string())?;
        let label = window.label().to_string();
        match st.session.iter_mut().find(|(l, _)| *l == label) {
            Some(slot) => slot.1 = v,
            // the first window's entry leads: it is the one restored into the first window
            None if label == "main" => st.session.insert(0, (label, v)),
            None => st.session.push((label, v)),
        }
    }
    persist_session(&app).await.map_err(|e| e.to_string())
}

/// The window, other than the caller, that has this file open.
#[tauri::command]
fn file_owner(window: WebviewWindow, store: Store, path: String) -> Option<String> {
    let st = store.lock().ok()?;
    st.session.iter().find_map(|(label, v)| {
        let open = label != window.label()
            && window.app_handle().get_webview_window(label).is_some()
            && v["files"].as_array().is_some_and(|f| f.iter().any(|p| p.as_str() == Some(path.as_str())));
        open.then(|| label.clone())
    })
}

/// Opens another editor window, like the first one. `boot` is what its page starts with
/// (tabs to restore, or a tab handed over); `slot` is its session entry until it writes its own.
/// Placed under the mouse, or a step down from the calling window.
#[tauri::command]
async fn open_window(
    app: tauri::AppHandle,
    window: WebviewWindow,
    store: Store<'_>,
    boot: String,
    slot: Option<String>,
    at_cursor: bool,
) -> Result<String, String> {
    let label = {
        let mut st = store.lock().map_err(|e| e.to_string())?;
        let label = loop {
            st.windows += 1;
            let l = format!("glossa-{}", st.windows + 1);
            if app.get_webview_window(&l).is_none() {
                break l;
            }
        };
        st.boot.insert(label.clone(), boot);
        if let Some(slot) = slot.and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
            st.session.push((label.clone(), slot));
        }
        label
    };
    let mut conf = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .cloned()
        .unwrap_or_default();
    conf.label = label.clone();
    conf.center = false;
    let k = window.scale_factor().unwrap_or(1.0);
    let at = if at_cursor {
        app.cursor_position().ok().map(|c| (c.x / k - 140.0, c.y / k - 18.0))
    } else {
        // windows opened together (a session coming back) step down one after another
        let n = app.webview_windows().keys().filter(|l| is_app_window(l)).count() as f64;
        window.outer_position().ok().map(|p| (p.x as f64 / k + 36.0 * n, p.y as f64 / k + 36.0 * n))
    };
    if let Some((x, y)) = at {
        conf.x = Some(x.max(0.0));
        conf.y = Some(y.max(0.0));
    }
    if let Ok(size) = window.inner_size() {
        conf.width = size.width as f64 / k;
        conf.height = size.height as f64 / k;
    }
    let built = tauri::WebviewWindowBuilder::from_config(&app, &conf).and_then(|b| b.build());
    if let Err(e) = built {
        if let Ok(mut st) = store.lock() {
            st.boot.remove(&label);
            st.session.retain(|(l, _)| *l != label);
        }
        return Err(e.to_string());
    }
    Ok(label)
}

/// What this window was opened with (once).
#[tauri::command]
fn take_boot(window: WebviewWindow, store: Store) -> Option<String> {
    store.lock().ok()?.boot.remove(window.label())
}

/// A tab on its way to another window: kept here until that window takes it.
/// Taking it is once only, so the tab can never end up in two windows.
#[tauri::command]
fn parcel_put(store: Store, data: String) -> Result<u64, String> {
    let mut st = store.lock().map_err(|e| e.to_string())?;
    st.seq += 1;
    let id = st.seq;
    st.parcels.insert(id, data);
    Ok(id)
}

#[tauri::command]
fn parcel_take(store: Store, id: u64) -> Option<String> {
    store.lock().ok()?.parcels.remove(&id)
}

#[derive(serde::Serialize)]
struct Hit {
    label: String,
    /// the mouse inside that window's page, in CSS pixels
    x: f64,
    y: f64,
}

/// The editor window under the mouse pointer, if any: the most recently focused one where
/// windows overlap (the window being dragged from is focused, so it comes first).
#[tauri::command]
fn window_at_cursor(app: tauri::AppHandle, store: Store) -> Option<Hit> {
    let c = app.cursor_position().ok()?;
    let mut order = store.lock().ok()?.z.clone();
    for l in app.webview_windows().into_keys() {
        if !order.contains(&l) {
            order.push(l);
        }
    }
    order.into_iter().filter(|l| is_app_window(l)).find_map(|label| {
        let w = app.get_webview_window(&label)?;
        if w.is_minimized().unwrap_or(false) || !w.is_visible().unwrap_or(true) {
            return None;
        }
        let (p, s, k) = (w.inner_position().ok()?, w.inner_size().ok()?, w.scale_factor().ok()?);
        let (x, y) = (c.x - p.x as f64, c.y - p.y as f64);
        (x >= 0.0 && y >= 0.0 && x < s.width as f64 && y < s.height as f64).then(|| Hit { label, x: x / k, y: y / k })
    })
}

/// Files a later launch passed on (see `run`). Taken once, by whichever window asks first.
#[tauri::command]
fn take_open_files(store: Store) -> Vec<String> {
    store.lock().map(|mut st| std::mem::take(&mut st.to_open)).unwrap_or_default()
}

/// Glossa is already running and was started again, e.g. by "Open with" in Explorer:
/// the files go to the window used last, as new tabs, and that window comes to the front.
/// Selecting several files and pressing Enter starts one launch per file, all at once,
/// so the files wait in a list: the window takes them when told, or when it has finished
/// starting if it was not ready yet.
fn second_launch(app: &tauri::AppHandle, argv: Vec<String>, cwd: String) {
    let files: Vec<String> = argv
        .iter()
        .skip(1)
        .filter(|a| !a.starts_with('-'))
        .map(|a| std::path::Path::new(&cwd).join(a)) // a relative name is from where it was started
        .filter(|p| p.is_file())
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let store = app.state::<Mutex<Shared>>();
    let Ok(mut st) = store.lock() else { return };
    st.to_open.extend(files);
    let windows = app.webview_windows();
    let target = st
        .z
        .iter()
        .chain(std::iter::once(&"main".to_string()))
        .find(|l| windows.contains_key(*l))
        .cloned()
        .or_else(|| windows.keys().find(|l| is_app_window(l)).cloned());
    drop(st);
    if let Some(w) = target.and_then(|l| app.get_webview_window(&l)) {
        let _ = w.unminimize();
        let _ = w.set_focus();
        let _ = app.emit_to(tauri::EventTarget::webview_window(w.label()), "glossa:open-files", ());
    }
}

/// How this copy of Glossa was installed, which decides how it can update:
/// "installed" (Windows installer: the update installs itself), "portable" (a lone .exe:
/// the new one is downloaded by hand), "app" (macOS: the app replaces itself) or "other".
#[tauri::command]
fn install_kind() -> &'static str {
    if cfg!(target_os = "macos") {
        return "app";
    }
    if !cfg!(windows) {
        return "other";
    }
    // the installer puts its uninstaller next to the program; a portable copy stands alone
    let installed = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("uninstall.exe").is_file()))
        .unwrap_or(false);
    if installed { "installed" } else { "portable" }
}

/// Unsaved documents in all windows (each window reports its own with its session entry).
#[tauri::command]
fn unsaved_count(store: Store) -> u64 {
    store
        .lock()
        .map(|st| st.session.iter().map(|(_, v)| v["unsaved"].as_u64().unwrap_or(0)).sum())
        .unwrap_or(0)
}

/// How many editor windows are open.
#[tauri::command]
fn window_count(app: tauri::AppHandle) -> usize {
    app.webview_windows().keys().filter(|l| is_app_window(l)).count()
}

/// Brings an editor window to the front.
#[tauri::command]
fn focus_window(app: tauri::AppHandle, label: String) {
    if let Some(w) = app.get_webview_window(&label).filter(|_| is_app_window(&label)) {
        let _ = w.unminimize();
        let _ = w.set_focus();
    }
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
        // first, so a second launch hands over its files and ends before opening a window
        .plugin(tauri_plugin_single_instance::init(second_launch))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_opener::init())
        .manage(Mutex::new(Shared::default()))
        .invoke_handler(tauri::generate_handler![
            read_text, write_text, file_mtime, initial_file, load_session, save_session, app_read,
            app_write, selftest_output, file_owner, open_window, take_boot, parcel_put, parcel_take,
            window_at_cursor, focus_window, take_open_files, install_kind, unsaved_count, window_count
        ])
        .on_window_event(|window, event| {
            let label = window.label().to_string();
            if !is_app_window(&label) {
                return;
            }
            let app = window.app_handle();
            let store = app.state::<Mutex<Shared>>();
            match event {
                tauri::WindowEvent::Focused(true) => {
                    if let Ok(mut st) = store.lock() {
                        st.z.retain(|l| *l != label);
                        st.z.insert(0, label);
                    }
                }
                tauri::WindowEvent::Destroyed => {
                    let others = app.webview_windows().keys().any(|l| *l != label && is_app_window(l));
                    let forget = match store.lock() {
                        Ok(mut st) => {
                            st.z.retain(|l| *l != label);
                            st.boot.remove(&label);
                            // a window closed while others stay open takes its tabs with it;
                            // the last one (or all of them, when the app quits) is kept for next time
                            let forget = others && !st.quitting;
                            if forget {
                                st.session.retain(|(l, _)| *l != label);
                            }
                            forget
                        }
                        Err(_) => false,
                    };
                    if forget {
                        drop(persist_session(app));
                    }
                    // the 새 창 windows belong to an editor window: with the last one gone, the app ends
                    if !others {
                        app.exit(0);
                    }
                }
                _ => {}
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running Glossa")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { .. } = event {
                if let Ok(mut st) = app.state::<Mutex<Shared>>().lock() {
                    st.quitting = true;
                }
            }
        });
}
