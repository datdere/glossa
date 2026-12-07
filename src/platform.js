// Thin bridge to the desktop shell (Tauri). In a plain browser (dev/tests) it falls back
// to an in-memory file store so the UI can be exercised without the app.

export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let core, dialog, win, webview, events, wv;
async function tauri() {
  if (!core) {
    core = await import('@tauri-apps/api/core');
    dialog = await import('@tauri-apps/plugin-dialog');
    win = (await import('@tauri-apps/api/window')).getCurrentWindow();
    webview = (await import('@tauri-apps/api/webview')).getCurrentWebview();
    events = await import('@tauri-apps/api/event');
    wv = (await import('@tauri-apps/api/webviewWindow')).getCurrentWebviewWindow();
  }
  return { core, dialog, win, webview, events, wv };
}

const MD_FILTER = [{ name: 'Markdown', extensions: ['md', 'markdown', 'txt'] }];

// browser fallback: window.__fakeFS = { path: {content, mtime} }
const fake = () => (window.__fakeFS ||= {});
const hangs = path => (window.__fakeHang || []).includes(path);

export const baseName = p => p.split(/[\\/]/).pop();

// Returns an array of chosen paths (possibly empty).
export async function chooseOpen() {
  if (!isDesktop) { const f = window.__fakeNextOpen; return f ? [].concat(f) : []; }
  const { dialog } = await tauri();
  const r = await dialog.open({ multiple: true, directory: false, filters: MD_FILTER });
  return r ? [].concat(r) : [];
}
export async function chooseSave(defaultPath) {
  if (!isDesktop) return window.__fakeNextSave || defaultPath;
  const { dialog } = await tauri();
  return await dialog.save({ defaultPath, filters: MD_FILTER });
}
export async function readText(path) {
  if (!isDesktop) { if (hangs(path)) return new Promise(() => {}); const f = fake()[path]; if (!f) throw new Error('not found'); return f.content; }
  return (await tauri()).core.invoke('read_text', { path });
}
export async function writeText(path, content) {
  if (!isDesktop) { fake()[path] = { content, mtime: Date.now() }; return; }
  return (await tauri()).core.invoke('write_text', { path, content });
}
export async function fileMtime(path) {
  if (!isDesktop) { if (hangs(path)) return new Promise(() => {}); const f = fake()[path]; if (!f) throw new Error('not found'); return f.mtime; }
  return (await tauri()).core.invoke('file_mtime', { path });
}
export async function initialFile() {
  if (!isDesktop) return null;
  return (await tauri()).core.invoke('initial_file');
}
// Open tabs from the last run. Desktop: a JSON file in the app's config folder
// (older versions kept it in localStorage, which is still read once as a fallback).
// Each window keeps its own entry: {windows: [{files, active, scroll}, ...]}; older
// versions wrote one {files, active, scroll}.
export async function loadSession() {
  let text = '';
  if (isDesktop) { try { text = await (await tauri()).core.invoke('load_session'); } catch {} }
  if (!text) text = localStorage.getItem('glossa.session') || '';
  try { return JSON.parse(text) || {}; } catch { return {}; }
}
// this window's entry
export async function saveSession(data) {
  const text = JSON.stringify(data);
  if (!isDesktop) { localStorage.setItem('glossa.session', JSON.stringify({ windows: [data] })); return; }
  try { await (await tauri()).core.invoke('save_session', { data: text }); } catch {}
}
// ---------- several editor windows ----------
// Each window has its own tabs. A tab moves to another window as a parcel kept by the app
// until that window takes it (once only), then the window says so and the tab leaves here.
// In a plain browser there is one window; tests can stand in for the others with
// window.__fakeWindows = { label, boot, open(boot), at(), emit(label, event, payload), owner(path),
// put(data), take(id) } and deliver events with window.__fakeDeliver(event, payload).
const fakeParcels = new Map(), fakeListeners = new Map();
let fakeSeq = 0;
if (!isDesktop && typeof window !== 'undefined') {
  window.__fakeDeliver = (event, payload) => (fakeListeners.get(event) || []).forEach(cb => cb(payload));
  window.__fakeParcels = fakeParcels;
}
const fw = () => (typeof window !== 'undefined' && window.__fakeWindows) || null;

export async function windowLabel() {
  if (!isDesktop) return (fw() && fw().label) || 'main';
  return (await tauri()).wv.label;
}
// What this window was opened with: {restore: {files, active, scroll}} or {take: parcel id}.
export async function takeBoot() {
  if (!isDesktop) return (fw() && fw().boot) || null;
  try { return JSON.parse(await (await tauri()).core.invoke('take_boot') || 'null'); } catch { return null; }
}
// Opens another editor window. Returns its label, or null.
export async function openWindow(boot, { atCursor = false, slot = null } = {}) {
  if (!isDesktop) return fw() ? fw().open(boot) : null;
  try {
    return await (await tauri()).core.invoke('open_window', { boot: JSON.stringify(boot), slot: slot && JSON.stringify(slot), atCursor });
  } catch (e) { console.error(e); return null; }
}
// The editor window under the mouse: {label, x, y} (x, y in that window's CSS pixels), or null.
export async function windowAtCursor() {
  if (!isDesktop) return fw() ? fw().at() : null;
  try { return await (await tauri()).core.invoke('window_at_cursor'); } catch { return null; }
}
export async function parcelPut(data) {
  if (!isDesktop) { if (fw() && fw().put) return fw().put(data); fakeParcels.set(++fakeSeq, data); return fakeSeq; }
  return (await tauri()).core.invoke('parcel_put', { data });
}
export async function parcelTake(id) {
  if (!isDesktop) { if (fw() && fw().take) return fw().take(id); const d = fakeParcels.get(id); fakeParcels.delete(id); return d ?? null; }
  try { return await (await tauri()).core.invoke('parcel_take', { id }); } catch { return null; }
}
export async function emitTo(label, event, payload) {
  if (!isDesktop) { if (fw()) fw().emit(label, event, payload); return; }
  try { await (await tauri()).events.emitTo({ kind: 'WebviewWindow', label }, event, payload); } catch (e) { console.error(e); }
}
// cb(payload) for events sent to this window
export async function listen(event, cb) {
  if (!isDesktop) { fakeListeners.set(event, [...(fakeListeners.get(event) || []), cb]); return; }
  await (await tauri()).wv.listen(event, e => cb(e.payload));
}
export async function focusWindow(label) {
  if (isDesktop) try { await (await tauri()).core.invoke('focus_window', { label }); } catch {}
}
// Files Glossa was asked to open while already running ("Open with" again). Taken once.
export async function takeOpenFiles() {
  if (!isDesktop) return [];
  try { return await (await tauri()).core.invoke('take_open_files'); } catch { return []; }
}
// The other window that has this file open, if any.
export async function fileOwner(path) {
  if (!isDesktop) return (fw() && fw().owner && fw().owner(path)) || null;
  try { return await (await tauri()).core.invoke('file_owner', { path }); } catch { return null; }
}

// ---------- updates ----------
// In a plain browser, tests stand in with window.__fakeUpdates = { version, kind, update, unsaved,
// windows, log: [] }, where update is {version, notes} or null.
const fu = () => (typeof window !== 'undefined' && window.__fakeUpdates) || null;
export async function appVersion() {
  if (!isDesktop) return (fu() && fu().version) || '0.0.0';
  return (await import('@tauri-apps/api/app')).getVersion();
}
// "installed" | "portable" | "app" | "other" (see install_kind in the app)
export async function installKind() {
  if (!isDesktop) return (fu() && fu().kind) || 'other';
  try { return await (await tauri()).core.invoke('install_kind'); } catch { return 'other'; }
}
// A newer version, or null: {version, notes, date, download(onProgress), install(restart)}.
// onProgress(done, total) in bytes (total may be 0 when unknown). Throws when it cannot ask.
export async function checkUpdate() {
  if (!isDesktop) {
    const f = fu(), u = f && f.update;
    if (!f) throw new Error('no updates in a browser');
    if (f.fail) throw new Error(f.fail);
    return u && {
      version: u.version, notes: u.notes || '', date: null,
      download: async on => { f.log.push('download'); on(50, 100); on(100, 100); },
      install: async restart => { f.log.push('install:' + restart); },
    };
  }
  const { check } = await import('@tauri-apps/plugin-updater');
  const u = await check({ timeout: 30000 });
  if (!u) return null;
  return {
    version: u.version, notes: u.body || '', date: u.date || null,
    download: async on => {
      let done = 0, total = 0;
      await u.download(e => {
        if (e.event === 'Started') total = e.data.contentLength || 0;
        else if (e.event === 'Progress') { done += e.data.chunkLength; on(done, total); }
      });
    },
    // Windows: starts the installer and ends the app (and opens it again if restart)
    install: restart => u.install({ restartAfterInstall: restart }),
  };
}
export async function relaunch() {
  if (!isDesktop) { if (fu()) fu().log.push('relaunch'); return; }
  await (await import('@tauri-apps/plugin-process')).relaunch();
}
export async function openUrl(url) {
  if (!isDesktop) { if (fu()) fu().log.push('open:' + url); else window.open(url); return; }
  await (await import('@tauri-apps/plugin-opener')).openUrl(url);
}
// unsaved documents in all windows, as each window last reported them
export async function unsavedCount() {
  if (!isDesktop) {
    let own = 0;
    try { own = JSON.parse(localStorage.getItem('glossa.session')).windows[0].unsaved || 0; } catch {}
    return own + ((fu() && fu().unsaved) || 0);
  }
  try { return await (await tauri()).core.invoke('unsaved_count'); } catch { return 0; }
}
export async function windowCount() {
  if (!isDesktop) return (fu() && fu().windows) || 1;
  try { return await (await tauri()).core.invoke('window_count'); } catch { return 1; }
}

// Small records the app keeps for itself (e.g. a comparison's earlier version), by key.
// Empty text removes the record.
export async function appRead(key) {
  if (!isDesktop) return localStorage.getItem('glossa.app.' + key) || '';
  try { return await (await tauri()).core.invoke('app_read', { key }); } catch { return ''; }
}
export async function appWrite(key, data) {
  if (!isDesktop) { if (data) localStorage.setItem('glossa.app.' + key, data); else localStorage.removeItem('glossa.app.' + key); return; }
  try { await (await tauri()).core.invoke('app_write', { key, data }); } catch {}
}
export async function selftestOutput() {
  if (!isDesktop) return null;
  try { return await (await tauri()).core.invoke('selftest_output'); } catch { return null; }
}
export async function quit() {
  if (isDesktop) await (await tauri()).win.destroy();
}
export async function setTitle(title) {
  document.title = title;
  if (isDesktop) (await tauri()).win.setTitle(title).catch(() => {});
}
export async function ask(message, okLabel = '확인', cancelLabel = '취소') {
  if (!isDesktop) return confirm(message);
  return (await tauri()).dialog.ask(message, { title: 'Glossa', kind: 'warning', okLabel, cancelLabel });
}
export async function alertBox(message) {
  if (!isDesktop) { alert(message); return; }
  await (await tauri()).dialog.message(message, { title: 'Glossa', kind: 'error' });
}
// cb({type: 'enter'|'over'|'drop'|'leave', paths, x, y}); x, y in CSS pixels of the window
export async function onFileDrop(cb) {
  if (!isDesktop) return;
  const { webview } = await tauri();
  await webview.onDragDropEvent(e => {
    const p = e.payload, pos = p.position, k = window.devicePixelRatio || 1;
    cb({ type: p.type, paths: p.paths, x: pos ? pos.x / k : null, y: pos ? pos.y / k : null });
  });
}
export async function onCloseRequested(shouldBlock) {
  if (!isDesktop) {
    window.addEventListener('beforeunload', e => { if (shouldBlock.sync()) { e.preventDefault(); e.returnValue = ''; } });
    return;
  }
  const { win } = await tauri();
  await win.onCloseRequested(async e => { if (await shouldBlock.async()) e.preventDefault(); });
}
