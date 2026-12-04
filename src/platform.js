// Thin bridge to the desktop shell (Tauri). In a plain browser (dev/tests) it falls back
// to an in-memory file store so the UI can be exercised without the app.

export const isDesktop = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

let core, dialog, win, webview;
async function tauri() {
  if (!core) {
    core = await import('@tauri-apps/api/core');
    dialog = await import('@tauri-apps/plugin-dialog');
    win = (await import('@tauri-apps/api/window')).getCurrentWindow();
    webview = (await import('@tauri-apps/api/webview')).getCurrentWebview();
  }
  return { core, dialog, win, webview };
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
export async function loadSession() {
  let text = '';
  if (isDesktop) { try { text = await (await tauri()).core.invoke('load_session'); } catch {} }
  if (!text) text = localStorage.getItem('glossa.session') || '';
  try { return JSON.parse(text) || {}; } catch { return {}; }
}
export async function saveSession(data) {
  const text = JSON.stringify(data);
  if (!isDesktop) { localStorage.setItem('glossa.session', text); return; }
  try { await (await tauri()).core.invoke('save_session', { data: text }); } catch {}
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
