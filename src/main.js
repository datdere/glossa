import { Editor, createDocument } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from 'tiptap-markdown';
import { Comment, CommentPin, KeepAnchors, threads, newCid, collectAnchors, anchorPos } from './comments.js';
import { docToMarkdown, frontMatterBox, joinFrontMatter, splitFrontMatter, stripComments } from './markdown.js';
import * as sys from './platform.js';
import { icons } from './icons.js';
import { computeChanges } from './diff.js';
import { Redline, showChanges, rejectInto, acceptInto } from './redline.js';
import { openSideWindow } from './sidewindow.js';
import { initUpdates, installOnClose, __updates } from './updates.js';
// Pretendard split into ~90 small pieces by Unicode range: only the pieces whose
// characters are on screen get loaded, instead of one 2 MB file.
import 'pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css';
// Instrument Serif is only used for the italic Latin wordmark
import '@fontsource/instrument-serif/latin-400-italic.css';

const $ = s => document.querySelector(s);
const margin = $('#margin'), source = $('#source'), scroller = $('#scroller');
const editorHost = $('#editor'), tabsEl = $('#tabs'), bubble = $('#bubble');

// ---------- app-wide state ----------
// Each open file is a tab: {id, editor, el, filePath, fileName, lastMtime, dirty, eol, bom,
// trailingNL, front, activeCid, externalPending, scrollTop}. `cur` is the tab on screen.
// `front` is the file's front matter: kept as written, shown in a box above the text.
const tabs = [];
let cur = null, tabSeq = 0;
let sourceMode = false, cardsKey = '', saving = false;
let author = localStorage.getItem('glossa.author') || '나';
let fontSize = +localStorage.getItem('glossa.fs') || 16;

const icon = name => icons[name] || '';
function paintIcons(root = document) {
  root.querySelectorAll('i[data-icon]:empty').forEach(n => { n.innerHTML = icon(n.dataset.icon); });
}
paintIcons();
document.documentElement.style.setProperty('--pin-icon',
  `url("data:image/svg+xml,${encodeURIComponent(icon('chat-round-dots-linear').replace(/currentColor/g, '#000'))}")`);
const initial = name => (name || '?').trim().slice(0, 1).toUpperCase();
function setAuthor(v) {
  author = v.trim() || '나';
  $('#author').value = author;
  $('#authorAvatar').textContent = initial(author);
  localStorage.setItem('glossa.author', author);
}
setAuthor(author);
document.documentElement.style.setProperty('--fs', fontSize + 'px');
$('#zoomVal').textContent = fontSize;
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

// ---------- editors ----------
function forgetThreads(tab) {
  if (tab.editor) for (const cid of collectAnchors(tab.editor.state.doc).keys()) threads.delete(cid);
}
function buildEditor(tab, markdown) {
  const [front, body] = splitFrontMatter(markdown);
  tab.front = front;
  if (tab.editor) { forgetThreads(tab); tab.editor.destroy(); }
  tab.el.innerHTML = '';
  if (front) tab.el.append(frontMatterBox(front));
  tab.activeCid = null;
  tab.editor = new Editor({
    element: tab.el,
    extensions: [
      StarterKit.configure({
        underline: false, trailingNode: false,
        link: { openOnClick: false, autolink: false },
      }),
      TableKit.configure({ table: { resizable: false } }),
      Placeholder.configure({ placeholder: '여기에 바로 쓰거나, Markdown 파일을 열어 시작하세요.' }),
      Markdown.configure({ html: true, tightLists: true, bulletListMarker: '-', linkify: false, breaks: false, transformPastedText: true }),
      Comment, CommentPin, KeepAnchors, Redline,
    ],
    content: body,
    onUpdate: () => { setDirty(tab, true); if (tab === cur) refresh(); if (tab.compare) scheduleCompare(tab); },
    onSelectionUpdate: () => { if (tab === cur) { syncActiveFromSelection(); updateFormatBar(); updateBubble(); } },
    onFocus: () => { if (tab === cur) { updateWelcome(); scheduleLayout(); updateBubble(); } },
    onBlur: () => setTimeout(() => { if (tab === cur) { updateWelcome(); scheduleLayout(); updateBubble(); } }, 150),
  });
  tab.editor.view.dom.addEventListener('click', e => {
    const pin = e.target.closest('.gl-pin');
    if (pin) activate(pin.dataset.pin);
  });
  if (tab === cur) { cardsKey = ''; refresh(); updateFormatBar(); }
  if (tab.views) tab.views.forEach(v => v.attach(tab.editor)); // windows on this tab follow the new editor
  if (tab.compare) { tab.compare.at = null; scheduleCompare(tab, 0); }
}

// the whole file as text: front matter and document
const tabMarkdown = tab => joinFrontMatter(tab.front, docToMarkdown(tab.editor));

// ---------- tabs ----------
function newTab({ asleep = false } = {}) {
  const tab = {
    id: ++tabSeq, editor: null, el: el('div', 'tab-editor'), filePath: null, fileName: '새 문서.md', lastMtime: 0,
    dirty: false, eol: '\n', bom: '', trailingNL: true, front: '', activeCid: null, externalPending: false, scrollTop: 0,
  };
  tab.el.hidden = true;
  editorHost.appendChild(tab.el);
  tabs.push(tab);
  if (asleep) tab.md = ''; else buildEditor(tab, '');
  return tab;
}
const isBlank = t => t && !t.filePath && !t.dirty && (t.editor ? t.editor.isEmpty : !t.md.trim());

// Only the most recently used tabs keep a live editor. Older ones are put to sleep:
// their document is kept as Markdown text (memos included) and rebuilt when opened again.
// A sleeping tab loses its undo history, nothing else.
const LIVE_TABS = 3;
let useSeq = 0;
const memoCount = t => t.editor ? collectAnchors(t.editor.state.doc).size : (t.memoCount || 0);
// memo count of a file that has not been opened in an editor yet (a run of {>>…<<} is one thread)
const countThreads = md => (md.match(/(?:\{>>[\s\S]*?<<\})+/g) || []).length;
function sleepTab(t) {
  if (!t.editor || t === cur) return;
  t.md = tabMarkdown(t);
  t.memoCount = collectAnchors(t.editor.state.doc).size;
  if (t.compare) Object.assign(t.compare, { doc: null, at: null, changes: null, schema: null }); // worked out again on waking
  forgetThreads(t);
  t.editor.destroy();
  t.editor = null;
  t.el.innerHTML = '';
}
function wakeTab(t) {
  if (t.editor) return;
  const md = t.md;
  t.md = null;
  buildEditor(t, md);
}
function trimLiveTabs() {
  tabs.filter(t => t.editor && t !== cur && !(t.views && t.views.length)).sort((a, b) => b.used - a.used).slice(LIVE_TABS - 1).forEach(sleepTab);
}

function switchTo(tab) {
  if (!tab || tab === cur) { renderTabs(); return; }
  if (cur) {
    if (sourceMode) setSourceMode(false);
    cur.scrollTop = scroller.scrollTop;
    cur.el.hidden = true;
  }
  cur = tab;
  cur.used = ++useSeq;
  wakeTab(cur);
  cur.el.hidden = false;
  cardsKey = '';
  hideBubble();
  renderTabs();
  setDirty(cur, cur.dirty);
  $('#banner').hidden = !cur.externalPending;
  refresh();
  updateFormatBar();
  scroller.scrollTo({ top: cur.scrollTop, behavior: 'instant' });
  rememberSession();
  trimLiveTabs();
  renderCmpBar();
  if (cur.compare) scheduleCompare(cur, 0);
}

// moved: the tab went to another window, so nothing is lost (and a window left without
// tabs closes, in the app)
async function closeTab(tab, { moved = false } = {}) {
  if (tab.dirty && !moved) {
    if (tab !== cur) switchTo(tab);
    const ok = await sys.ask(`'${tab.fileName}'의 변경 내용을 저장하지 않았습니다. 저장하지 않고 닫을까요?`, '닫기', '취소');
    if (!ok) return;
  }
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  if (tab === cur && sourceMode) setSourceMode(false, true);
  if (tab.views) [...tab.views].forEach(v => v.close());
  forgetThreads(tab);
  if (tab.editor) tab.editor.destroy();
  tab.el.remove();
  tabs.splice(i, 1);
  if (moved && !tabs.length && sys.isDesktop) {
    cur = null;
    closeAllWindows();
    sys.quit();
    return;
  }
  if (tab === cur) {
    cur = null;
    switchTo(tabs[Math.min(i, tabs.length - 1)] || newTab());
  } else renderTabs();
  rememberSession();
}

function renderTabs() {
  tabsEl.querySelectorAll('.tab').forEach(t => t.remove());
  const add = $('#tabAdd');
  for (const t of tabs) {
    const b = el('div', 'tab' + (t === cur ? ' on' : '') + (t.dirty ? ' dirty' : '') + (t.externalPending ? ' warn' : '') + (tdrag && tdrag.on && tdrag.tab === t ? ' lifted' : ''));
    b.dataset.id = t.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', t === cur);
    if (t.filePath) b.dataset.tip = t.filePath;
    const n = el('span', 'tab-name'); n.textContent = t.fileName.replace(/\.(md|markdown)$/i, '');
    const count = memoCount(t);
    b.append(el('i', 'tab-ic', icon('document-text-linear')), n);
    if (count) { const c = el('span', 'tab-count'); c.textContent = count; b.appendChild(c); }
    b.append(el('span', 'tab-dot'), el('button', 'tab-x', icon('close-linear')));
    b.lastChild.dataset.tip = '탭 닫기 · Ctrl+W';
    tabsEl.insertBefore(b, add);
    if (t.views) t.views.forEach(v => v.setTitle(t.fileName));
  }
  const on = tabsEl.querySelector('.tab.on');
  if (on) {
    const r = on.getBoundingClientRect(), br = tabsEl.getBoundingClientRect();
    if (r.left < br.left) tabsEl.scrollLeft -= br.left - r.left + 8;
    else if (r.right > br.right) tabsEl.scrollLeft += r.right - br.right + 8;
  }
}
tabsEl.addEventListener('mousedown', e => {
  const t = e.target.closest('.tab');
  if (t && e.button === 1) { e.preventDefault(); closeTab(tabs.find(x => x.id === +t.dataset.id)); }
});
tabsEl.addEventListener('click', e => {
  if (justDragged) return;
  if (e.target.closest('#tabAdd')) { openFile(); return; }
  const t = e.target.closest('.tab'); if (!t) return;
  const tab = tabs.find(x => x.id === +t.dataset.id);
  if (e.target.closest('.tab-x')) closeTab(tab); else switchTo(tab);
});
tabsEl.addEventListener('dblclick', e => { if (e.target === tabsEl) switchTo(newTab()); });

// The open files, the one on screen and where each was scrolled to, so the next start
// can bring them back. Nothing is written until the last session has been restored.
let sessionReady = false, sessionTimer;
function writeSession() {
  clearTimeout(sessionTimer);
  if (!sessionReady) return Promise.resolve();
  if (cur) cur.scrollTop = scroller.scrollTop;
  const open = tabs.filter(t => t.filePath);
  return sys.saveSession({
    files: open.map(t => t.filePath),
    active: cur && cur.filePath,
    scroll: Object.fromEntries(open.filter(t => t.scrollTop > 0).map(t => [t.filePath, Math.round(t.scrollTop)])),
    unsaved: tabs.filter(t => t.dirty).length, // so an update can tell whether every window is saved
  });
}
function rememberSession() {
  if (!sessionReady) return;
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(writeSession, 300);
}
scroller.addEventListener('scroll', rememberSession, { passive: true });

// ---------- file ----------
function currentMarkdown(tab = cur) {
  if (tab === cur && sourceMode) return source.value;
  return tab.editor ? tabMarkdown(tab) : tab.md;
}
function toDisk(tab, md) {
  md = md.replace(/\s+$/, '') + (tab.trailingNL ? '\n' : '');
  return tab.bom + md.replace(/\n/g, tab.eol);
}
function loadInto(tab, raw) {
  tab.bom = raw.charCodeAt(0) === 0xfeff ? '﻿' : '';
  if (tab.bom) raw = raw.slice(1);
  tab.eol = /\r\n/.test(raw) ? '\r\n' : '\n';
  raw = raw.replace(/\r\n?/g, '\n');
  tab.trailingNL = raw === '' || /\n$/.test(raw);
  if (tab === cur && sourceMode) setSourceMode(false, true);
  if (tab.editor || tab === cur) buildEditor(tab, raw);
  else { tab.md = raw; tab.memoCount = countThreads(raw); } // a sleeping tab only keeps the text
  setDirty(tab, false);
}
// Opens a file in its own tab (or focuses the tab that already has it).
// Gives up on a file that does not answer in time (dropped network drive, stopped WSL).
const within = (promise, ms) => Promise.race([promise, new Promise((_, no) => setTimeout(() => no(new Error('응답이 없습니다')), ms))]);
const readFile = (path, ms = 8000) => within(Promise.all([sys.readText(path), sys.fileMtime(path)]), ms);

// With background, the tab is added asleep (text only) and the current tab stays on screen.
// `loaded` is [text, mtime] when the file has already been read.
async function openPath(path, { quiet = false, background = false, loaded = null } = {}) {
  const open = tabs.find(t => t.filePath === path);
  if (open) { if (!background) switchTo(open); return open; }
  if (!background) {
    const owner = await sys.fileOwner(path);
    if (owner) { showInWindow(owner, path); return null; }
  }
  try {
    const [raw, m] = loaded || await readFile(path);
    const tab = background ? newTab({ asleep: true }) : isBlank(cur) ? cur : newTab();
    tab.filePath = path; tab.fileName = sys.baseName(path); tab.lastMtime = m; tab.scrollTop = 0;
    loadInto(tab, raw);
    tab.compare = null;
    loadCompare(tab);
    if (background) renderTabs();
    else if (tab === cur) { scroller.scrollTop = 0; renderTabs(); refresh(); } else switchTo(tab);
    rememberSession();
    return tab;
  } catch (err) {
    if (!quiet) sys.alertBox('파일을 열 수 없습니다: ' + (err.message || err));
    return null;
  }
}
async function reloadTab(tab) {
  try {
    const [raw, m] = await readFile(tab.filePath);
    tab.lastMtime = m;
    tab.externalPending = false;
    const keep = tab === cur ? scroller.scrollTop : tab.scrollTop;
    loadInto(tab, raw);
    if (tab === cur) { $('#banner').hidden = true; scroller.scrollTop = keep; } else tab.scrollTop = keep;
    trimLiveTabs();
    renderTabs();
  } catch (err) { sys.alertBox('파일을 다시 불러오지 못했습니다: ' + (err.message || err)); }
}
async function openFile() {
  const paths = await sys.chooseOpen();
  for (const p of paths) await openPath(p);
}
async function save(as = false, tab = cur, defaultPath = null) {
  let path = tab.filePath;
  if (as || !path) {
    path = await sys.chooseSave(defaultPath || tab.filePath || tab.fileName);
    if (!path) return false;
  }
  const other = tabs.find(t => t !== tab && t.filePath === path);
  if (other) { sys.alertBox('그 파일은 다른 탭에서 열려 있습니다. 그 탭을 닫은 뒤 다시 저장하세요.'); return false; }
  if (path !== tab.filePath && await sys.fileOwner(path)) { sys.alertBox('그 파일은 다른 창에서 열려 있습니다. 그 탭을 닫은 뒤 다시 저장하세요.'); return false; }
  saving = true;
  try {
    await sys.writeText(path, toDisk(tab, currentMarkdown(tab)));
    tab.lastMtime = await sys.fileMtime(path);
    const moved = path !== tab.filePath;
    tab.filePath = path; tab.fileName = sys.baseName(path);
    tab.externalPending = false;
    if (moved && tab.compare) persistCompare(tab); // the comparison goes with the new file
    if (tab === cur) $('#banner').hidden = true;
    setDirty(tab, false);
    rememberSession();
    toast('저장했습니다 · 메모 ' + memoCount(tab) + '개');
    return true;
  } catch (err) {
    sys.alertBox('저장하지 못했습니다: ' + (err.message || err));
    return false;
  } finally { saving = false; }
}
async function saveClean() {
  const def = (cur.filePath || cur.fileName).replace(/(\.[^.\\/]+)?$/, '.clean$1');
  const path = await sys.chooseSave(def);
  if (!path) return;
  if (path === cur.filePath) { sys.alertBox('원본 파일에는 덮어쓸 수 없습니다. 다른 이름을 지정하세요.'); return; }
  await sys.writeText(path, toDisk(cur, stripComments(currentMarkdown())));
  toast('메모를 뺀 사본을 저장했습니다');
}

// watch every open file for changes made outside (e.g. by Claude Code)
// Each tab is checked on its own, so a file that does not answer holds up only itself.
async function checkTab(tab) {
  if (!tab.filePath || tab.externalPending || tab.checking) return;
  tab.checking = true;
  let m;
  try { m = await sys.fileMtime(tab.filePath); } catch { return; } finally { tab.checking = false; }
  if (saving || m === tab.lastMtime || !tabs.includes(tab) || tab.externalPending) return;
  if (!tab.dirty) {
    await reloadTab(tab);
    toast(`'${tab.fileName}'이(가) 바뀌어 다시 불러왔습니다 · 메모 ${memoCount(tab)}개`);
  } else {
    tab.externalPending = true;
    if (tab === cur) $('#banner').hidden = false;
    renderTabs();
  }
}
setInterval(() => { if (!saving) tabs.forEach(checkTab); }, 1500);
$('#bnReload').onclick = () => cur.filePath && reloadTab(cur);
$('#bnIgnore').onclick = async () => {
  $('#banner').hidden = true;
  try { cur.lastMtime = await sys.fileMtime(cur.filePath); } catch {}
  cur.externalPending = false;
  renderTabs();
};

function setDirty(tab, v) {
  const changed = tab.dirty !== v;
  tab.dirty = v;
  if (tab === cur) {
    sys.setTitle((v ? '● ' : '') + tab.fileName + ' — Glossa');
    updateWelcome();
  }
  if (changed || tab === cur) renderTabsSoon();
  if (changed) rememberSession();
}
let tabsQueued = false;
function renderTabsSoon() {
  if (tabsQueued) return;
  tabsQueued = true;
  requestAnimationFrame(() => { tabsQueued = false; renderTabs(); });
}

function updateWelcome() {
  const show = tabs.length === 1 && isBlank(cur) && !sourceMode && !cur.editor.isFocused;
  $('#welcome').hidden = !show;
  document.body.classList.toggle('welcome', show);
}
$('#welcomeOpen').onclick = () => openFile();

// ---------- source mode ----------
function setSourceMode(on, silent = false) {
  if (on === sourceMode) return;
  if (on) {
    source.value = tabMarkdown(cur);
    source.dataset.orig = source.value;
  } else if (!silent && source.value !== source.dataset.orig) {
    buildEditor(cur, source.value);
    setDirty(cur, true);
  }
  sourceMode = on;
  source.hidden = !on;
  editorHost.hidden = on;
  document.body.classList.toggle('source', on);
  $('#btnSource').classList.toggle('on', on);
  hideBubble();
  scheduleOutline();
  if (cur.views) cur.views.forEach(v => v.refresh());
  if (on) { hideChPop(); showChanges(cur.editor, null); source.focus(); } else { scheduleLayout(); if (cur.compare) scheduleCompare(cur, 0); }
  renderCmpBar();
}
source.addEventListener('input', () => setDirty(cur, true));

// ---------- comments ----------
const editor = () => cur.editor;
function orderedAnchors() {
  return [...collectAnchors(editor().state.doc)]
    .filter(([cid]) => threads.has(cid))
    .sort((a, b) => anchorPos(a[1]) - anchorPos(b[1]));
}
function anchorEl(cid) {
  return editor().view.dom.querySelector(`[data-cid="${cid}"], [data-pin="${cid}"]`);
}
function quoteOf(cid, a) {
  if (!a.mark.length) return '이 위치에 남긴 메모';
  const q = a.mark.map(r => editor().state.doc.textBetween(r.from, r.to, ' ')).join(' ').replace(/\s+/g, ' ').trim();
  return q.length > 60 ? q.slice(0, 60) + '…' : q;
}
function autosize(t) {
  if (!t.offsetParent) { t.style.height = ''; return; } // hidden: size it when shown
  t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px';
}

const seenCids = new Set();
function buildCards(list) {
  margin.querySelectorAll('.card').forEach(c => c.remove());
  let fresh = 0;
  for (const [cid] of list) {
    const msgs = threads.get(cid);
    const card = el('div', 'card'); card.dataset.cid = cid;
    if (!seenCids.has(cid)) { seenCids.add(cid); card.classList.add('enter'); card.style.setProperty('--i', fresh++); }
    const core = el('div', 'core');
    const q = el('div', 'quote'); q.dataset.tip = '본문에서 이 부분 선택';
    q.appendChild(el('span'));
    core.appendChild(q);
    msgs.forEach((m, i) => {
      const md = el('div', 'msg'); md.dataset.i = i;
      const who = el('div', 'who');
      const isClaude = /^claude$/i.test(m.author);
      const av = el('span', 'av' + (isClaude ? ' claude' : ''), isClaude ? icon('stars-minimalistic-linear') : '');
      if (!isClaude) av.textContent = initial(m.author || '?');
      const nm = el('span', 'name'); nm.textContent = m.author || '작성자 없음';
      const del = el('button', 'del', icon('trash-bin-minimalistic-linear')); del.dataset.tip = '이 메시지 삭제';
      who.append(av, nm, del);
      const ta = el('textarea', 'body'); ta.rows = 1; ta.value = m.text; ta.placeholder = '메모를 입력하세요';
      md.append(who, ta); core.appendChild(md);
    });
    const foot = el('div', 'foot');
    foot.append(
      Object.assign(el('textarea', 'reply'), { rows: 1, placeholder: '답글 달기 (Enter)' }),
      el('button', 'resolve', icon('check-circle-linear') + '<span>해결</span>'),
    );
    foot.lastChild.dataset.tip = '메모를 지우고 마무리합니다';
    core.appendChild(foot);
    card.appendChild(core);
    margin.appendChild(card);
  }
  margin.querySelectorAll('.card textarea').forEach(autosize);
}

let layoutQueued = false;
function scheduleLayout() {
  if (layoutQueued) return;
  layoutQueued = true;
  requestAnimationFrame(() => { layoutQueued = false; layoutCards(); });
}
function refresh() {
  if (!cur) return;
  const list = orderedAnchors();
  const key = cur.id + '|' + list.map(([cid]) => cid + ':' + threads.get(cid).length).join(',');
  if (key !== cardsKey) { cardsKey = key; buildCards(list); renderTabsSoon(); }
  if (cur.activeCid && !list.some(([cid]) => cid === cur.activeCid)) cur.activeCid = null;
  $('#count').textContent = list.length;
  updateWelcome();
  scheduleLayout();
  scheduleOutline();
}
function layoutCards() {
  if (!cur || sourceMode) return;
  const base = margin.getBoundingClientRect().top;
  const anchors = collectAnchors(editor().state.doc);
  const items = [];
  for (const card of margin.querySelectorAll('.card')) {
    const cid = card.dataset.cid;
    const a = anchors.get(cid);
    const anchor = anchorEl(cid);
    if (!a || !anchor) { card.style.display = 'none'; continue; }
    card.style.display = '';
    card.classList.toggle('active', cid === cur.activeCid);
    card.querySelector('.quote span').textContent = quoteOf(cid, a);
    const y = anchor.getBoundingClientRect().top - base - (a.mark.length ? 14 : 26);
    items.push({ cid, card, y: Math.max(0, y), h: card.offsetHeight, pos: anchorPos(a) });
  }
  items.sort((p, q) => p.y - q.y || p.pos - q.pos);
  const G = 10, tops = [];
  const down = (from, b) => { for (let i = from; i < items.length; i++) { tops[i] = Math.max(items[i].y, b + G); b = tops[i] + items[i].h; } };
  const k = items.findIndex(it => it.cid === cur.activeCid);
  if (k < 0) down(0, -Infinity);
  else {
    tops[k] = items[k].y; down(k + 1, tops[k] + items[k].h);
    let t = tops[k];
    for (let i = k - 1; i >= 0; i--) { tops[i] = Math.min(items[i].y, t - G - items[i].h); t = tops[i]; }
    if (items.length && tops[0] < 0) down(0, -Infinity);
  }
  let bottom = 0;
  items.forEach((it, i) => {
    // move with transform only (GPU-friendly); the active card steps toward the text
    it.card.style.transform = `translate(${it.cid === cur.activeCid ? -12 : 0}px, ${tops[i]}px)`;
    bottom = Math.max(bottom, tops[i] + it.h);
  });
  margin.style.minHeight = bottom + 40 + 'px';
  updateActiveStyle();
  sizeActiveReply();
}
window.addEventListener('resize', () => { margin.querySelectorAll('.card textarea').forEach(autosize); scheduleLayout(); updateBubble(); });

const activeStyle = document.createElement('style');
activeStyle.dataset.local = ''; // not copied into a side window
document.head.appendChild(activeStyle);
function updateActiveStyle() {
  const a = cur && cur.activeCid;
  activeStyle.textContent = a
    ? `.ProseMirror [data-cid="${a}"]{background:var(--mark-on);box-shadow:0 2px 0 var(--accent)}
       .ProseMirror [data-pin="${a}"]::before{transform:scale(1.25)}`
    : '';
}

function cidAtSelection() {
  const sel = editor().state.selection;
  if (sel.node && sel.node.type.name === 'commentPin') return sel.node.attrs.cid;
  const $f = sel.$from;
  for (const n of [$f.nodeAfter, $f.nodeBefore]) {
    const m = n && n.marks.find(mk => mk.type.name === 'comment');
    if (m) return m.attrs.cid;
  }
  return null;
}
function syncActiveFromSelection() {
  cur.activeCid = cidAtSelection();
  scheduleLayout();
}
function activate(cid) { if (cur.activeCid !== cid) { cur.activeCid = cid; scheduleLayout(); } }
// the reply box is only visible on the active card, so size it once it shows
function sizeActiveReply() {
  const r = cur.activeCid && margin.querySelector(`.card[data-cid="${cur.activeCid}"] .reply`);
  if (r) autosize(r);
}

// ---------- memo margin on / off ----------
// Off: the margin goes and the page gets the same narrow edge on the right as on the left.
// Anything that needs a memo card (adding, replying, moving between memos) brings it back.
let memosOn = localStorage.getItem('glossa.memos') !== '0';
function applyMemos() {
  document.body.classList.toggle('memos-off', !memosOn);
  const b = $('#btnMemos');
  b.classList.toggle('on', memosOn);
  b.setAttribute('aria-pressed', memosOn);
  if (memosOn) { margin.querySelectorAll('.card textarea').forEach(autosize); scheduleLayout(); }
  hideBubble();
}
function toggleMemos(force) {
  const on = force ?? !memosOn;
  if (on === memosOn) return;
  memosOn = on;
  localStorage.setItem('glossa.memos', on ? '1' : '0');
  applyMemos();
}
function showMemos() {
  if (memosOn) return;
  toggleMemos(true);
  layoutCards(); // the card has to be in place before it takes the focus
}
$('#btnMemos').onclick = () => toggleMemos();

function focusCard(cid, sel) {
  showMemos();
  const t = margin.querySelector(`.card[data-cid="${cid}"] ${sel}`);
  if (t) { t.focus({ preventScroll: true }); t.setSelectionRange(t.value.length, t.value.length); }
}

// The comment that the current selection overlaps, if any.
function overlappingCid(state, from, to) {
  let hit = null;
  if (to > from) state.doc.nodesBetween(from, to, n => {
    const m = n.marks && n.marks.find(mk => mk.type.name === 'comment');
    if (m) hit = m.attrs.cid;
    if (n.type.name === 'commentPin') hit = n.attrs.cid;
  });
  return hit;
}

// prefill: text the memo starts with; pin: a pin at the cursor instead of the whole paragraph
function addComment(prefill = '', pin = false) {
  if (!cur) return;
  if (sourceMode) { toast('원문 보기에서는 메모를 달 수 없습니다. 원문 버튼을 다시 눌러 주세요'); return; }
  const ed = editor();
  const { state } = ed;
  const sel = state.selection;
  hideBubble();
  if (sel.node && sel.node.type.name === 'commentPin') { activate(sel.node.attrs.cid); focusCard(sel.node.attrs.cid, '.reply'); return; }
  let { from, to, $from, $to } = sel;
  if (!$from.parent.isTextblock) { toast('메모를 달 문장을 먼저 선택하세요'); return; }
  if ($from.parent.type.spec.code) { toast('코드 블록에는 메모를 달 수 없습니다'); return; }
  if (from === to && !pin) { from = $from.start(); to = $from.end(); }
  else if (!$from.sameParent($to)) { to = $from.end(); toast('메모는 한 문단 안에만 달 수 있어 첫 문단까지만 잡았습니다'); }
  // pins and line breaks at the edges are trimmed like spaces
  const txt = state.doc.textBetween(from, to, ' ', ' ');
  from += txt.length - txt.trimStart().length;
  to -= txt.length - txt.trimEnd().length;

  const hit = overlappingCid(state, from, to);
  if (hit) { activate(hit); focusCard(hit, '.reply'); toast('이미 메모가 있는 부분입니다. 답글로 이어 주세요'); return; }

  const cid = newCid();
  threads.set(cid, [{ author, text: prefill, prefill }]);
  const tr = to > from
    ? state.tr.addMark(from, to, state.schema.marks.comment.create({ cid }))
    : state.tr.insert(from, state.schema.nodes.commentPin.create({ cid }));
  ed.view.dispatch(tr);
  cur.activeCid = cid;
  refresh();
  focusCard(cid, '.body');
}

function removeThread(cid) {
  threads.delete(cid);
  const ed = editor();
  const a = collectAnchors(ed.state.doc).get(cid);
  if (a) {
    const tr = ed.state.tr;
    const type = ed.state.schema.marks.comment;
    for (const r of a.mark) tr.removeMark(r.from, r.to, type);
    [...a.pins].sort((x, y) => y - x).forEach(p => tr.delete(p, p + 1));
    ed.view.dispatch(tr);
  }
  if (cur.activeCid === cid) cur.activeCid = null;
  setDirty(cur, true);
  refresh();
}

function selectInEditor(cid) {
  const a = collectAnchors(editor().state.doc).get(cid);
  if (!a) return;
  if (a.mark.length) editor().chain().focus().setTextSelection({ from: a.mark[0].from, to: a.mark[a.mark.length - 1].to }).run();
  else editor().chain().focus().setNodeSelection(a.pins[0]).run();
  cur.activeCid = cid;
  const n = anchorEl(cid);
  if (n) n.scrollIntoView({ block: 'center', behavior: 'smooth' });
  hideBubble();
  scheduleLayout();
}
function nav(dir) {
  if (!cur || sourceMode) return;
  const list = orderedAnchors();
  if (!list.length) return;
  let i = list.findIndex(([cid]) => cid === cur.activeCid);
  i = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
  showMemos();
  selectInEditor(list[i][0]);
}

margin.addEventListener('click', e => {
  const card = e.target.closest('.card'); if (!card) return;
  const cid = card.dataset.cid;
  if (e.target.closest('.quote')) { selectInEditor(cid); return; }
  if (e.target.closest('.resolve')) { removeThread(cid); toast('메모를 해결했습니다'); return; }
  if (e.target.closest('.del')) {
    const msgs = threads.get(cid);
    msgs.splice(+e.target.closest('.msg').dataset.i, 1);
    if (!msgs.length) removeThread(cid);
    else { setDirty(cur, true); cardsKey = ''; refresh(); }
    return;
  }
  activate(cid);
});
margin.addEventListener('focusin', e => { const card = e.target.closest('.card'); if (card) activate(card.dataset.cid); });
margin.addEventListener('input', e => {
  const t = e.target, card = t.closest('.card'); if (!card) return;
  autosize(t);
  if (t.classList.contains('body')) {
    threads.get(card.dataset.cid)[+t.closest('.msg').dataset.i].text = t.value;
    setDirty(cur, true);
  }
  scheduleLayout();
});
margin.addEventListener('keydown', e => {
  const t = e.target;
  if (t.classList.contains('reply') && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    const v = t.value.trim(); if (!v) return;
    const cid = t.closest('.card').dataset.cid;
    threads.get(cid).push({ author, text: v });
    setDirty(cur, true); refresh(); focusCard(cid, '.reply');
  }
  if (e.key === 'Escape') { t.blur(); editor().commands.focus(); }
});
margin.addEventListener('focusout', e => {
  const card = e.target.closest('.card'); if (!card) return;
  const cid = card.dataset.cid;
  setTimeout(() => {
    const msgs = threads.get(cid);
    if (msgs && !card.contains(document.activeElement) && msgs.every(m => !m.text.trim() || m.text === m.prefill) && margin.contains(card)) removeThread(cid);
  }, 200);
});

// ---------- selection bubble: drag over text, then "메모 추가" ----------
let pointerDown = false;
editorHost.addEventListener('mousedown', () => { pointerDown = true; hideBubble(); });
document.addEventListener('mouseup', () => { if (pointerDown) { pointerDown = false; setTimeout(updateBubble, 0); } });
scroller.addEventListener('scroll', () => updateBubble(), { passive: true });
function hideBubble() { bubble.classList.remove('show'); }
function updateBubble() {
  if (!cur || sourceMode || pointerDown) { if (!pointerDown) hideBubble(); return; }
  const ed = editor();
  const sel = ed.state.selection;
  const ok = ed.isFocused && !sel.empty && !sel.node && sel.$from.parent.isTextblock && !sel.$from.parent.type.spec.code;
  if (!ok) { hideBubble(); return; }
  const hit = overlappingCid(ed.state, sel.from, sel.to);
  bubble.querySelector('.bubble-label').textContent = hit ? '메모에 답글' : '메모 추가';
  const a = ed.view.coordsAtPos(sel.from), b = ed.view.coordsAtPos(sel.to, -1);
  const oneLine = Math.abs(a.top - b.top) < 4;
  const x = oneLine ? (a.left + b.right) / 2 : a.left + 40;
  const w = bubble.offsetWidth || 150, h = bubble.offsetHeight || 40;
  const minTop = scroller.getBoundingClientRect().top + 8;
  let y = a.top - h - 10;
  let below = false;
  if (y < minTop) { y = b.bottom + 10; below = true; }
  if (y > innerHeight - h - 8 || b.bottom < minTop) { hideBubble(); return; } // selection scrolled away
  bubble.style.left = Math.min(innerWidth - w - 12, Math.max(12, x - w / 2)) + 'px';
  bubble.style.top = y + 'px';
  bubble.classList.toggle('below', below);
  bubble.classList.add('show');
}
bubble.addEventListener('mousedown', e => e.preventDefault()); // keep the text selection
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
bubble.querySelector('.bubble-key').textContent = isMac ? '⌘⌥M' : 'Ctrl+Alt+M';
bubble.addEventListener('click', () => addComment());

// ---------- outline (table of contents) ----------
const outlineList = $('#outlineList');
const narrowMQ = matchMedia('(max-width:1240px)');
let outlineOn = localStorage.getItem('glossa.outline') !== '0';
let outlineHs = [], outlineKey = '', outlineIdx = -1;
function setTopHeight() { document.documentElement.style.setProperty('--top-h', $('#top').offsetHeight + 'px'); }
function applyOutline() {
  document.body.classList.toggle('outline-on', outlineOn);
  const shown = narrowMQ.matches ? document.body.classList.contains('outline-peek') : outlineOn;
  $('#btnOutline').classList.toggle('on', shown);
  setTopHeight();
  scheduleLayout();
  scheduleOutline();
}
function toggleOutline(force) {
  if (narrowMQ.matches) document.body.classList.toggle('outline-peek', force);
  else { outlineOn = force ?? !outlineOn; localStorage.setItem('glossa.outline', outlineOn ? '1' : '0'); }
  applyOutline();
}
narrowMQ.addEventListener('change', () => { document.body.classList.remove('outline-peek'); applyOutline(); });
$('#btnOutline').onclick = () => toggleOutline();
$('#outlineClose').onclick = () => toggleOutline(false);

function headingsOf(doc) {
  const hs = [];
  doc.descendants((n, pos) => {
    if (n.type.name === 'heading') hs.push({ pos, level: n.attrs.level, text: n.textContent.replace(/\s+/g, ' ').trim() });
    return !n.isTextblock;
  });
  return hs;
}
let outlineQueued = false;
function scheduleOutline() {
  if (outlineQueued) return;
  outlineQueued = true;
  requestAnimationFrame(() => { outlineQueued = false; renderOutline(); });
}
function renderOutline() {
  if (!cur) return;
  const doc = cur.editor.state.doc;
  const hs = headingsOf(doc);
  // memos per section: a memo belongs to the last heading above it
  const counts = hs.map(() => 0);
  for (const [cid, a] of collectAnchors(doc)) {
    if (!threads.has(cid)) continue;
    const at = anchorPos(a);
    let i = -1;
    while (i + 1 < hs.length && hs[i + 1].pos <= at) i++;
    if (i >= 0) counts[i]++;
  }
  // sections with changes against the earlier version
  const chg = hs.map(() => 0);
  const cmp = cur.compare;
  if (cmp && cmp.on && cmp.changes && !sourceMode) for (const c of cmp.changes) {
    let i = -1;
    while (i + 1 < hs.length && hs[i + 1].pos <= c.from) i++;
    if (i >= 0) chg[i]++;
  }
  outlineHs = hs;
  const key = cur.id + '|' + sourceMode + '|' + hs.map((h, i) => h.level + h.text + ':' + counts[i] + ':' + !!chg[i]).join('\n');
  if (key !== outlineKey) {
    outlineKey = key;
    outlineIdx = -1;
    outlineList.innerHTML = '';
    if (sourceMode) outlineList.appendChild(el('p', 'outline-empty', '원문 보기에서는 목차를 쓸 수 없습니다.'));
    else if (!hs.length) outlineList.appendChild(el('p', 'outline-empty', '제목이 없는 문서입니다.<br>문단 형식을 <b>제목</b>으로 바꾸면 여기에 나타납니다.'));
    else {
      const min = Math.min(...hs.map(h => h.level));
      hs.forEach((h, i) => {
        const b = el('button', 'ol-item');
        b.dataset.i = i;
        b.style.setProperty('--lv', Math.min(h.level - min, 4));
        b.toggleAttribute('data-lv0', h.level === min);
        b.title = h.text;
        const t = el('span', 'ol-text'); t.textContent = h.text || '(빈 제목)';
        b.appendChild(t);
        if (chg[i]) { const c = el('span', 'ol-ch'); c.dataset.tip = '바뀐 곳이 있는 절'; b.appendChild(c); }
        if (counts[i]) { const c = el('span', 'ol-count'); c.textContent = counts[i]; b.appendChild(c); }
        outlineList.appendChild(b);
      });
    }
  }
  updateOutlineActive();
}
// highlight the section being read: the last heading above the top of the view
function updateOutlineActive() {
  if (!cur || sourceMode || !outlineHs.length) return;
  const view = cur.editor.view, sr = scroller.getBoundingClientRect();
  const line = sr.top + Math.min(120, sr.height / 3);
  const atEnd = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4;
  let idx = 0;
  outlineHs.forEach((h, i) => {
    const d = view.nodeDOM(h.pos);
    if (!d) return;
    const top = d.getBoundingClientRect().top;
    if (top <= line || (atEnd && top < sr.bottom - 40)) idx = i;
  });
  if (idx === outlineIdx) return;
  outlineIdx = idx;
  outlineList.querySelectorAll('.ol-item').forEach(b => b.classList.toggle('on', +b.dataset.i === idx));
  // keep the entry visible inside the outline panel only (scrollIntoView would also move the page)
  const on = outlineList.querySelector('.ol-item.on'), box = $('#outline');
  if (on) {
    const r = on.getBoundingClientRect(), br = box.getBoundingClientRect();
    if (r.top < br.top + 40) box.scrollTop -= br.top + 40 - r.top;
    else if (r.bottom > br.bottom - 8) box.scrollTop += r.bottom - br.bottom + 8;
  }
}
outlineList.addEventListener('click', e => {
  const b = e.target.closest('.ol-item');
  if (!b || !cur) return;
  const h = outlineHs[+b.dataset.i];
  const d = h && cur.editor.view.nodeDOM(h.pos);
  if (!d) return;
  scroller.scrollTo({ top: d.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 28, behavior: 'smooth' });
  if (narrowMQ.matches) toggleOutline(false);
});
let olScrollQueued = false;
scroller.addEventListener('scroll', () => {
  if (olScrollQueued) return;
  olScrollQueued = true;
  requestAnimationFrame(() => { olScrollQueued = false; updateOutlineActive(); });
}, { passive: true });
window.addEventListener('resize', () => { setTopHeight(); outlineIdx = -1; updateOutlineActive(); });

// ---------- formatting bar ----------
const fmtCmds = {
  bold: c => c.toggleBold(), italic: c => c.toggleItalic(), strike: c => c.toggleStrike(), code: c => c.toggleCode(),
  bulletList: c => c.toggleBulletList(), orderedList: c => c.toggleOrderedList(), blockquote: c => c.toggleBlockquote(),
  hr: c => c.setHorizontalRule(), undo: c => c.undo(), redo: c => c.redo(),
};
$('#fmt').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
$('#fmt').addEventListener('click', e => {
  const b = e.target.closest('button[data-cmd]');
  if (!b || !cur || sourceMode) return;
  fmtCmds[b.dataset.cmd](editor().chain().focus()).run();
});
$('#blockType').addEventListener('change', e => {
  if (!cur || sourceMode) return;
  const v = e.target.value, c = editor().chain().focus();
  (v === 'p' ? c.setParagraph() : c.setHeading({ level: +v })).run();
});
function updateFormatBar() {
  if (!cur) return;
  const ed = editor();
  for (const b of document.querySelectorAll('#fmt button[data-cmd]')) {
    const n = b.dataset.cmd;
    b.classList.toggle('on', ['bold', 'italic', 'strike', 'code', 'bulletList', 'orderedList', 'blockquote'].includes(n) && ed.isActive(n));
  }
  let v = 'p';
  for (const l of [1, 2, 3, 4]) if (ed.isActive('heading', { level: l })) v = String(l);
  $('#blockType').value = v;
}
function zoom(d) {
  fontSize = Math.min(24, Math.max(12, fontSize + d));
  localStorage.setItem('glossa.fs', fontSize);
  document.documentElement.style.setProperty('--fs', fontSize + 'px');
  $('#zoomVal').textContent = fontSize;
  scheduleLayout();
}
$('#zoomIn').onclick = () => zoom(1);
$('#zoomOut').onclick = () => zoom(-1);
// Ctrl (or Cmd) + mouse wheel zooms the text; trackpad deltas are small, so add them up
let wheelAcc = 0;
document.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  wheelAcc += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
  const step = Math.trunc(wheelAcc / 60);
  if (step) { wheelAcc -= step * 60; zoom(-Math.sign(step)); }
}, { passive: false });

// ---------- toolbar ----------
$('#btnOpen').onclick = openFile;
$('#btnSave').onclick = () => save(false);
$('#btnSaveAs').onclick = () => save(true);
$('#btnAdd').addEventListener('mousedown', e => e.preventDefault());
$('#btnAdd').onclick = () => addComment();
$('#btnCompare').onclick = async () => { const [p] = await sys.chooseOpen(); if (p) compareWith(p); };
$('#btnWindow').onclick = () => openWindow();
$('#btnPrev').onclick = () => nav(-1);
$('#btnNext').onclick = () => nav(1);
$('#btnSource').onclick = () => setSourceMode(!sourceMode);
$('#btnClean').onclick = saveClean;
$('#author').addEventListener('change', e => setAuthor(e.target.value));
$('#author').addEventListener('input', e => { $('#authorAvatar').textContent = initial(e.target.value || author); });
$('#btnPrompt').onclick = async () => {
  const target = cur.filePath || cur.fileName;
  const p = `${target} 파일에 CriticMarkup 형식으로 코멘트를 달았어. 형식: {==대상 텍스트==}{>>@작성자: 내용<<}, 이어지는 {>>…<<}는 같은 스레드의 답글, 단독 {>>…<<}는 그 위치에 대한 코멘트.\n` +
    `코멘트를 하나씩 처리하지 말고 먼저 파일과 코멘트 전체를 읽고, 문서 전체 관점에서 서로 연관된 코멘트까지 고려해서 재검토해줘.\n` +
    `- 수정 요청: 본문에 반영하고 해당 마커는 제거\n- 질문/논의: 본문은 두고 스레드 끝에 {>>@Claude: 답변<<} 추가 (수정이 필요해 보이면 제안만)\n` +
    `- 의도가 불명확: 본문은 두고 {>>@Claude: 확인 질문<<} 추가\n- 마지막 메시지가 @Claude인 스레드는 내 답을 기다리는 중이니 건드리지 마\n` +
    `- [삭제된 부분: "…"]으로 시작하는 코멘트는 이전 판과 비교하며 이번 판에서 지워진 글에 단 것(따옴표 안이 지운 글, 코멘트 위치가 원래 자리). [바뀌기 전: "…"]은 대상 텍스트의 이전 판 글\n` +
    `- 마커 문법({== ==}, {>> <<})은 깨뜨리지 말 것\n끝나면 코멘트별 처리 결과를 표(코멘트 요약 | 분류 | 조치)로 정리해줘.`;
  try { await navigator.clipboard.writeText(p); toast('지시문을 복사했습니다. Claude Code에 붙여넣으세요'); }
  catch { toast('클립보드에 복사하지 못했습니다'); }
};
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape' && bubble.classList.contains('show')) { hideBubble(); return; }
  if (e.key === 'Escape' && document.body.classList.contains('outline-peek')) { toggleOutline(false); return; }
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (!e.altKey && k === 's') { e.preventDefault(); save(e.shiftKey); }
  else if (!e.altKey && !e.shiftKey && k === 'o') { e.preventDefault(); openFile(); }
  else if (!e.altKey && !e.shiftKey && (k === 'n' || k === 't')) { e.preventDefault(); switchTo(newTab()); }
  else if (!e.altKey && !e.shiftKey && k === 'w') { e.preventDefault(); closeTab(cur); }
  else if (e.key === 'Tab') {
    e.preventDefault();
    const i = tabs.indexOf(cur);
    switchTo(tabs[(i + (e.shiftKey ? -1 : 1) + tabs.length) % tabs.length]);
  }
  else if (!e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
    e.preventDefault();
    switchTo(e.key === '9' ? tabs[tabs.length - 1] : tabs[+e.key - 1]);
  }
  else if ((e.altKey || e.shiftKey) && e.code === 'KeyM') { e.preventDefault(); addComment(); }
  else if (!e.altKey && !e.shiftKey && (e.code === 'Backslash' || e.key === '\\')) { e.preventDefault(); toggleOutline(); }
  else if (!e.altKey && e.shiftKey && (e.code === 'Backslash' || e.key === '|')) { e.preventDefault(); toggleMemos(); }
  else if (!e.altKey && (k === '=' || k === '+')) { e.preventDefault(); zoom(1); }
  else if (!e.altKey && k === '-') { e.preventDefault(); zoom(-1); }
});

// tooltips for [data-tip]
const tip = $('#tip');
let tipTimer, tipFor = null;
document.addEventListener('mouseover', e => {
  const t = e.target.closest('[data-tip]');
  if (t === tipFor) return;
  tipFor = t; clearTimeout(tipTimer); tip.classList.remove('show');
  if (!t) return;
  tipTimer = setTimeout(() => {
    tip.textContent = t.dataset.tip;
    const r = t.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const below = r.bottom + 8 + h < innerHeight;
    tip.style.left = Math.min(innerWidth - w - 8, Math.max(8, r.left + r.width / 2 - w / 2)) + 'px';
    tip.style.top = (below ? r.bottom + 8 : r.top - h - 8) + 'px';
    tip.classList.add('show');
  }, 450);
});
document.addEventListener('mousedown', () => { clearTimeout(tipTimer); tip.classList.remove('show'); });

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

// ---------- compare with an earlier version ("redline") ----------
// tab.compare = {basePath, baseName, md, on, changes, at, doc, schema}. `md` is the earlier
// version's text without memos, taken when the comparison starts and kept, with accepted
// changes taken into it, in the app's settings folder (keyed by the file), so it survives
// restarts and edits of the earlier file.
const cmpbar = $('#cmpbar'), chpop = $('#chpop');
const recordKey = path => {
  let h = 0x811c9dc5;
  for (const ch of path) { h ^= ch.codePointAt(0); h = Math.imul(h, 0x01000193) >>> 0; }
  return 'compare-' + h.toString(16).padStart(8, '0');
};
const cleanText = raw => stripComments((raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw).replace(/\r\n?/g, '\n'));
const shorten = (s, n = 120) => { s = s.replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

function persistCompare(tab) {
  if (!tab.filePath) return;
  const c = tab.compare;
  sys.appWrite(recordKey(tab.filePath), c ? JSON.stringify({ path: tab.filePath, basePath: c.basePath, baseName: c.baseName, md: c.md, on: c.on }) : '');
}
async function loadCompare(tab) {
  const path = tab.filePath;
  if (!path) return;
  let rec;
  try { rec = JSON.parse(await sys.appRead(recordKey(path)) || 'null'); } catch { rec = null; }
  if (!rec || rec.path !== path || tab.filePath !== path || tab.compare) return;
  tab.compare = { basePath: rec.basePath, baseName: rec.baseName, md: rec.md, on: rec.on !== false };
  if (tab === cur) { renderCmpBar(); scheduleCompare(tab, 0); }
}
function baseDoc(tab) {
  const c = tab.compare;
  if (!c.doc || c.schema !== tab.editor.schema) {
    c.doc = createDocument(tab.editor.storage.markdown.parser.parse(splitFrontMatter(c.md)[1]), tab.editor.schema);
    c.schema = tab.editor.schema;
  }
  return c.doc;
}
let cmpTimer;
function scheduleCompare(tab, ms = 250) {
  clearTimeout(cmpTimer);
  cmpTimer = setTimeout(() => { if (tab === cur) runCompare(); }, ms);
}
// Works out the changes now and shows them (unless hidden or in the Markdown view).
function runCompare() {
  clearTimeout(cmpTimer);
  const tab = cur;
  if (!tab || !tab.editor) return [];
  const c = tab.compare;
  if (!c) { renderCmpBar(); return []; }
  const doc = tab.editor.state.doc;
  if (c.at !== doc || c.schema !== tab.editor.schema) {
    c.changes = computeChanges(baseDoc(tab), doc);
    c.at = doc;
  }
  showChanges(tab.editor, c.on && !sourceMode ? c.changes : null);
  renderCmpBar();
  scheduleOutline();
  return c.changes;
}
// changes that match the document as it is right now
const currentChanges = () => (cur && cur.compare ? runCompare() : []);

async function compareWith(path, tab = cur) {
  if (!tab || !tab.editor || isBlank(tab)) { toast('비교할 문서를 먼저 여세요'); return false; }
  if (path === tab.filePath) { sys.alertBox('지금 문서와 같은 파일입니다. 비교할 이전 판 파일을 고르세요.'); return false; }
  if (tab === cur && sourceMode) setSourceMode(false);
  let raw;
  try { [raw] = await readFile(path); } catch (err) { sys.alertBox('비교할 파일을 열 수 없습니다: ' + (err.message || err)); return false; }
  tab.compare = { basePath: path, baseName: sys.baseName(path), md: cleanText(raw), on: true };
  persistCompare(tab);
  if (tab !== cur) switchTo(tab);
  const n = runCompare().length;
  // front matter is not compared, so a difference there is only told
  const front = splitFrontMatter(tab.compare.md)[0].trim() === tab.front.trim() ? '' : ' · 맨 앞 문서 정보(front matter)는 다릅니다';
  toast((n ? `'${tab.compare.baseName}'과(와) 비교합니다 · 바뀐 곳 ${n}곳` : `'${tab.compare.baseName}'과(와) ${front ? '본문이' : '내용이'} 같습니다`) + front);
  return true;
}
function endCompare(tab = cur) {
  if (!tab.compare) return;
  tab.compare = null;
  persistCompare(tab);
  if (tab.editor) showChanges(tab.editor, null);
  hideChPop();
  renderCmpBar();
  scheduleOutline();
}
// the earlier version moves on: accepted changes stop being differences
function setBaseline(tab, md) {
  const c = tab.compare;
  c.md = md; c.doc = null; c.at = null;
  persistCompare(tab);
  runCompare();
}
function acceptChanges(list) {
  if (!list.length) return;
  const ed = cur.editor;
  try {
    const next = acceptInto(baseDoc(cur), ed.state.doc, list);
    setBaseline(cur, stripComments(ed.storage.markdown.serializer.serialize(next)));
  } catch (err) { console.error(err); toast('이 변경은 수락하지 못했습니다'); }
}
function acceptAll() {
  if (!cur.compare) return;
  setBaseline(cur, stripComments(currentMarkdown()));
  toast('모든 변경을 수락했습니다');
}
function rejectChanges(list) {
  if (!list.length) return;
  const ed = cur.editor;
  try {
    const tr = rejectInto(ed.state.tr, baseDoc(cur), list);
    if (tr.docChanged) ed.view.dispatch(tr);
  } catch (err) { console.error(err); toast('이 변경은 되돌리지 못했습니다'); return; }
  ed.view.focus(); // so Ctrl+Z undoes it right away
  runCompare();
}
async function rejectAll() {
  const list = currentChanges();
  if (!list.length) return;
  if (!(await sys.ask(`바뀐 곳 ${list.length}곳을 모두 이전 판대로 되돌릴까요? (Ctrl+Z로 취소할 수 있습니다)`, '모두 거부', '취소'))) return;
  rejectChanges(list);
  toast('모든 변경을 거부했습니다');
}
// A memo about a change. On removed text (which is not in the document any more) the memo
// is a pin at that spot that quotes what was removed.
function memoOnChange(ch) {
  const ed = cur.editor, doc = ed.state.doc;
  hideChPop();
  if (ch.kind === 'del' || ch.kind === 'block-del') {
    let $p = doc.resolve(Math.min(ch.from, doc.content.size));
    if (!$p.parent.isTextblock) $p = TextSelection.near($p, -1).$head;
    if (!$p.parent.isTextblock || $p.parent.type.spec.code) { toast('이 자리에는 메모를 달 수 없습니다'); return; }
    ed.commands.setTextSelection($p.pos); // no focus(): it lands a frame later and would steal the memo box's focus
    addComment(`[삭제된 부분: "${shorten(ch.delText)}"] `, true);
    return;
  }
  let from = ch.from, to = ch.to;
  if (ch.kind === 'block-ins') { const n = doc.nodeAt(ch.block); from = ch.block + 1; to = from + n.content.size; }
  ed.commands.setTextSelection({ from, to });
  addComment(ch.kind === 'rep' ? `[바뀌기 전: "${shorten(ch.delText)}"] ` : '');
}

const KIND = { ins: '추가', del: '삭제', rep: '바뀜', 'block-ins': '문단 추가', 'block-del': '문단 삭제' };
function renderCmpBar() {
  const c = cur && cur.compare;
  cmpbar.hidden = !c;
  document.body.classList.toggle('comparing', !!c);
  setTopHeight();
  if (!c) return;
  const n = c.changes ? c.changes.length : 0;
  $('#cmpBase').textContent = c.baseName;
  cmpbar.querySelector('.cmp-what').dataset.tip = c.basePath;
  $('#cmpCount').textContent = sourceMode ? '원문 보기 중에는 표시하지 않습니다' : n ? `바뀐 곳 ${n}` : '차이 없음';
  $('#cmpShow').innerHTML = icon(c.on ? 'eye-closed-linear' : 'eye-linear') + `<span>${c.on ? '표시 끄기' : '표시 켜기'}</span>`;
  for (const id of ['#cmpPrev', '#cmpNext', '#cmpAcceptAll', '#cmpRejectAll']) $(id).disabled = !n || !c.on || sourceMode;
}
function gotoChange(dir) {
  const list = currentChanges();
  const c = cur.compare;
  if (!list.length || !c.on) return;
  const sorted = [...list].sort((a, b) => a.from - b.from || a.id - b.id);
  const top = scroller.getBoundingClientRect().top + 60;
  // the next change below (or above) the current one, or the reading line
  let i = sorted.findIndex(x => x.id === c.focus);
  if (i < 0) {
    i = sorted.findIndex(x => { const e = chEl(x.id); return e && e.getBoundingClientRect().top > top + 2; });
    if (dir < 0) i = (i < 0 ? sorted.length : i) - 1; else if (i < 0) i = 0;
  } else i += dir;
  i = (i + sorted.length) % sorted.length;
  const ch = sorted[i];
  c.focus = ch.id;
  const e = chEl(ch.id);
  if (!e) return;
  const r = e.getBoundingClientRect(), sr = scroller.getBoundingClientRect();
  scroller.scrollTo({ top: scroller.scrollTop + r.top - sr.top - sr.height / 3, behavior: 'instant' });
  flash(ch.id);
  showChPop(chEl(ch.id), ch);
}
const chEl = id => cur.editor.view.dom.querySelector(`[data-ch="${id}"]`);
function flash(id) {
  cur.editor.view.dom.querySelectorAll(`[data-ch="${id}"]`).forEach(e => { e.classList.remove('gl-flash'); void e.offsetWidth; e.classList.add('gl-flash'); });
}
$('#cmpPrev').onclick = () => gotoChange(-1);
$('#cmpNext').onclick = () => gotoChange(1);
$('#cmpAcceptAll').onclick = acceptAll;
$('#cmpRejectAll').onclick = rejectAll;
$('#cmpShow').onclick = () => { const c = cur.compare; c.on = !c.on; persistCompare(cur); hideChPop(); runCompare(); };
$('#cmpNextVer').onclick = () => saveNextVersion();
$('#cmpClose').onclick = () => endCompare();

// report_v2.md -> report_v2.1.md, report_v2.1.md -> report_v2.2.md, report.md -> report_v2.md
function nextVersionPath(path) {
  const name = sys.baseName(path), dir = path.slice(0, path.length - name.length);
  const ext = (name.match(/\.[^.]+$/) || [''])[0];
  const stem = name.slice(0, name.length - ext.length);
  const all = [...stem.matchAll(/v(\d+)(?:\.(\d+))?(?![\d.])/gi)];
  const m = all[all.length - 1];
  if (!m) return dir + stem + '_v2' + ext;
  const next = m[2] != null ? `${m[1]}.${+m[2] + 1}` : `${m[1]}.1`;
  return dir + stem.slice(0, m.index + 1) + next + stem.slice(m.index + m[0].length) + ext;
}
async function saveNextVersion(tab = cur) {
  const ok = await save(true, tab, nextVersionPath(tab.filePath || tab.fileName));
  if (ok && tab.compare) toast(`'${tab.fileName}'(으)로 저장했습니다 · '${tab.compare.baseName}'과(와)의 비교는 계속됩니다`);
  return ok;
}

// the small menu over a change: accept / reject / memo
let popFor = null, popTimer;
function showChPop(target, ch) {
  if (!target || !ch) return;
  clearTimeout(popTimer);
  popFor = ch;
  chpop.querySelector('.chp-kind').textContent = KIND[ch.kind];
  chpop.classList.add('show');
  const r = target.getBoundingClientRect(), w = chpop.offsetWidth, h = chpop.offsetHeight;
  const minTop = scroller.getBoundingClientRect().top + 6;
  let y = r.top - h - 8;
  if (y < minTop) y = r.bottom + 8;
  chpop.style.left = Math.min(innerWidth - w - 12, Math.max(12, r.left + Math.min(r.width, 240) / 2 - w / 2)) + 'px';
  chpop.style.top = y + 'px';
}
function hideChPop() { clearTimeout(popTimer); chpop.classList.remove('show'); popFor = null; }
const hideChPopSoon = () => { clearTimeout(popTimer); popTimer = setTimeout(hideChPop, 350); };
editorHost.addEventListener('mouseover', e => {
  const t = e.target.closest('[data-ch]');
  if (!t || !cur.compare || pointerDown) return;
  const list = currentChanges();
  const ch = list.find(x => String(x.id) === t.dataset.ch);
  if (ch) showChPop(t, ch);
});
editorHost.addEventListener('mouseout', e => { if (e.target.closest('[data-ch]')) hideChPopSoon(); });
chpop.addEventListener('mouseenter', () => clearTimeout(popTimer));
chpop.addEventListener('mouseleave', hideChPopSoon);
chpop.addEventListener('mousedown', e => e.preventDefault());
chpop.addEventListener('click', e => {
  const b = e.target.closest('button[data-act]');
  if (!b || !popFor) return;
  // the menu was opened on the document as it was: find the same change again if it moved
  const was = popFor, now = currentChanges();
  const ch = now.find(x => x.kind === was.kind && x.from === was.from && x.insText === was.insText && x.delText === was.delText)
    || now.find(x => x.kind === was.kind && x.insText === was.insText && x.delText === was.delText);
  hideChPop();
  if (!ch) return;
  if (b.dataset.act === 'accept') acceptChanges([ch]);
  else if (b.dataset.act === 'reject') rejectChanges([ch]);
  else memoOnChange(ch);
});
scroller.addEventListener('scroll', () => { if (chpop.classList.contains('show')) hideChPop(); }, { passive: true });

// ---------- drag and drop: open, or compare with the document on screen ----------
const dropHint = $('#dropHint');
function zoneAt(x, y) {
  if (x == null) return null;
  for (const z of dropHint.querySelectorAll('.dz')) {
    const r = z.getBoundingClientRect();
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return z.dataset.zone;
  }
  return null;
}
let dragZone = 'open';
function onDrag({ type, paths, x, y }) {
  if (type === 'leave') { document.body.classList.remove('dragging'); return; }
  const canCompare = !!(cur && cur.editor && !isBlank(cur));
  dropHint.classList.toggle('no-compare', !canCompare);
  document.body.classList.add('dragging');
  const z = zoneAt(x, y);
  if (z) dragZone = z === 'compare' && !canCompare ? 'open' : z;
  else if (type === 'enter') dragZone = 'open';
  dropHint.querySelectorAll('.dz').forEach(e => e.classList.toggle('hot', e.dataset.zone === dragZone));
  if (type !== 'drop') return;
  document.body.classList.remove('dragging');
  if (!paths || !paths.length) return;
  if (dragZone === 'compare') {
    if (paths.length > 1) toast('비교는 파일 하나로만 합니다. 첫 파일과 비교합니다');
    return compareWith(paths[0]);
  }
  return (async () => { for (const p of paths) await openPath(p); })();
}

// ---------- 새 창: the same document in a second window ----------
function openWindow(tab = cur) {
  if (!tab) return null;
  if (tab === cur && sourceMode) setSourceMode(false);
  const v = openSideWindow({
    editor: () => tab.editor, front: () => tab.front, title: () => tab.fileName, icon, threads, fontSize,
    locked: () => tab === cur && sourceMode,
    save: as => save(as, tab),
    undo: () => tab.editor.commands.undo(), redo: () => tab.editor.commands.redo(),
    scrollTop: () => (tab === cur ? scroller.scrollTop : tab.scrollTop),
    headingsOf,
    onClosed: w => { tab.views = (tab.views || []).filter(x => x !== w); },
    failed: () => toast('새 창을 열 수 없습니다'),
  });
  if (!v) { toast('새 창을 열지 못했습니다'); return null; }
  (tab.views ||= []).push(v);
  return v;
}
function closeAllWindows() { for (const t of tabs) if (t.views) [...t.views].forEach(v => v.close()); }

// ---------- several windows: dragging tabs between them ----------
// A tab dragged along the tab strip changes places. Pulled away from the strip it comes loose:
// dropped over another Glossa window it moves there, dropped anywhere else it opens in a new
// window. The tab travels as its text (memos included), file, unsaved state and comparison;
// its undo history stays behind, as when a tab sleeps.
let myLabel = 'main';
const TEAR = 36; // how far below the tab strip a dragged tab comes loose
const stripBottom = () => tabsEl.getBoundingClientRect().bottom;
const inWindow = (x, y) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;

function exportTab(tab) {
  if (tab === cur) tab.scrollTop = scroller.scrollTop;
  const c = tab.compare;
  return {
    md: currentMarkdown(tab), filePath: tab.filePath, fileName: tab.fileName, lastMtime: tab.lastMtime, dirty: tab.dirty,
    eol: tab.eol, bom: tab.bom, trailingNL: tab.trailingNL, scrollTop: Math.round(tab.scrollTop || 0),
    externalPending: tab.externalPending, compare: c && { basePath: c.basePath, baseName: c.baseName, md: c.md, on: c.on },
  };
}
// Adds a tab sent from another window at `index`, and shows it. A lone blank tab gives way.
function importTab(s, index = tabs.length) {
  const md = s.md || '';
  const same = s.filePath && tabs.find(t => t.filePath === s.filePath);
  if (same) { // already open here: the one brought over is the newer
    switchTo(same);
    if (s.dirty) { if (same === cur && sourceMode) setSourceMode(false, true); buildEditor(same, md); setDirty(same, true); }
    return same;
  }
  const blank = tabs.length === 1 && isBlank(cur) ? cur : null;
  const tab = newTab({ asleep: true });
  Object.assign(tab, {
    filePath: s.filePath || null, fileName: s.fileName || '새 문서.md', lastMtime: s.lastMtime || 0,
    eol: s.eol || '\n', bom: s.bom || '', trailingNL: s.trailingNL !== false, scrollTop: s.scrollTop || 0,
    externalPending: !!s.externalPending, md, memoCount: countThreads(md),
  });
  const c = s.compare;
  tab.compare = c ? { basePath: c.basePath, baseName: c.baseName, md: c.md, on: c.on !== false } : null;
  tabs.splice(tabs.indexOf(tab), 1);
  tabs.splice(Math.max(0, Math.min(index, tabs.length)), 0, tab);
  switchTo(tab);
  setDirty(tab, !!s.dirty);
  if (blank && blank !== tab) closeTab(blank);
  rememberSession();
  return tab;
}
function moveTabTo(tab, index) {
  const i = tabs.indexOf(tab);
  if (i < 0) return;
  tabs.splice(i, 1);
  tabs.splice(index > i ? index - 1 : index, 0, tab);
  renderTabs();
  rememberSession();
}

// Sends a tab to another window (dest = {label, x, y}) or to a new one (dest = null).
// The tab leaves only once the other window says it has it; until then it stays read-only here.
// Should no answer come, a copy left behind is better than a lost document.
const awaiting = new Map(); // parcel id -> resolve(ok)
async function sendTab(tab, dest) {
  if (tab.moving) return false;
  if (tab === cur && sourceMode) setSourceMode(false);
  tab.moving = true;
  if (tab.editor) tab.editor.setEditable(false, false);
  let ok;
  try {
    const id = await sys.parcelPut(JSON.stringify({ ...exportTab(tab), from: myLabel }));
    const answer = new Promise(res => awaiting.set(id, res));
    if (dest) sys.emitTo(dest.label, 'glossa:tab-incoming', { id, x: dest.x, y: dest.y });
    else if (!(await sys.openWindow({ take: id }, { atCursor: true }))) ok = false;
    if (ok === undefined) {
      ok = await within(answer, dest ? 5000 : 20000).catch(() => null);
      if (ok == null && await sys.parcelTake(id)) ok = false; // taken back: it never left
      else if (ok == null) ok = await within(answer, 10000).catch(() => null);
    }
    if (ok === false) await sys.parcelTake(id);
    awaiting.delete(id);
  } catch (err) { console.error(err); ok = false; }
  tab.moving = false;
  if (ok) {
    if (dest) sys.focusWindow(dest.label);
    await closeTab(tab, { moved: true });
    return true;
  }
  if (tab.editor) tab.editor.setEditable(true, false);
  toast(ok === null ? '다른 창이 답하지 않아 이 창에도 탭을 남겨 두었습니다'
    : sys.isDesktop || dest ? '탭을 옮기지 못했습니다' : '새 창은 데스크톱 앱에서만 열 수 있습니다');
  return false;
}
// a tab sent here
async function receiveTab(id, index) {
  const raw = await sys.parcelTake(id);
  if (!raw) return false;
  let s = null;
  try { s = JSON.parse(raw); importTab(s, index); }
  catch (err) { console.error(err); if (s) sys.emitTo(s.from, 'glossa:tab-taken', { id, ok: false }); return false; }
  sys.emitTo(s.from, 'glossa:tab-taken', { id, ok: true });
  return true;
}
function showInWindow(label, path) {
  sys.emitTo(label, 'glossa:focus-file', { path });
  sys.focusWindow(label);
}

// where a tab dropped at x would go: before the first tab whose middle is right of x
function dropIndexAt(x) {
  const els = [...tabsEl.querySelectorAll('.tab')];
  const i = els.findIndex(e => { const r = e.getBoundingClientRect(); return x < r.left + r.width / 2; });
  return i < 0 ? els.length : i;
}
const tabMark = el('div'), tabGhost = el('div');
tabMark.id = 'tabMark'; tabGhost.id = 'tabGhost';
document.body.append(tabMark, tabGhost);
function showMark(i) { // null hides it
  if (i == null) { tabMark.classList.remove('show'); return; }
  const els = tabsEl.querySelectorAll('.tab'), br = tabsEl.getBoundingClientRect();
  const x = !els.length ? br.left + 16 : i < els.length ? els[i].getBoundingClientRect().left : els[els.length - 1].getBoundingClientRect().right;
  Object.assign(tabMark.style, { left: Math.round(Math.min(br.right - 2, Math.max(br.left, x))) + 'px', top: br.top + 7 + 'px', height: br.height - 10 + 'px' });
  tabMark.classList.add('show');
}

let tdrag = null, justDragged = false;
tabsEl.addEventListener('pointerdown', e => {
  if (e.button !== 0 || e.pointerType === 'touch') return;
  const t = e.target.closest('.tab');
  if (!t || e.target.closest('.tab-x')) return;
  const tab = tabs.find(x => x.id === +t.dataset.id);
  if (tab) tdrag = { tab, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, pid: e.pointerId, on: false, mode: null };
});
window.addEventListener('pointermove', e => {
  const d = tdrag;
  if (!d) return;
  // released where we did not hear it (outside the window some webviews report no buttons)
  if (!(e.buttons & 1) && inWindow(e.clientX, e.clientY)) { dragEnd(false); return; }
  d.x = e.clientX; d.y = e.clientY;
  if (!d.on) {
    if (Math.hypot(d.x - d.x0, d.y - d.y0) < 6) return;
    d.on = true;
    try { tabsEl.setPointerCapture(d.pid); } catch {}
    document.body.classList.add('tab-dragging');
    clearTimeout(tipTimer); tip.classList.remove('show'); hideBubble();
    tabGhost.innerHTML = '';
    const n = el('span', 'tg-name'); n.textContent = d.tab.fileName.replace(/\.(md|markdown)$/i, '');
    tabGhost.append(el('i', 'tab-ic', icon('document-text-linear')), n, el('span', 'tg-hint'));
    tabGhost.classList.add('show');
    renderTabs();
  }
  dragUpdate();
});
window.addEventListener('pointerup', e => { if (tdrag) { tdrag.x = e.clientX; tdrag.y = e.clientY; dragEnd(true); } });
window.addEventListener('pointercancel', () => { if (tdrag) dragEnd(false); });
window.addEventListener('keydown', e => { if (e.key === 'Escape' && tdrag && tdrag.on) { e.preventDefault(); e.stopPropagation(); dragEnd(false); } }, true);

const loose = () => ({ kind: tabs.length > 1 ? 'new' : 'none' }); // a lone tab has nowhere new to go
function dragUpdate() {
  const d = tdrag;
  if (inWindow(d.x, d.y)) setMode(d.y <= stripBottom() + TEAR ? { kind: 'reorder', index: dropIndexAt(d.x) } : loose());
  else lookOutside(d);
  const w = tabGhost.offsetWidth, h = tabGhost.offsetHeight;
  tabGhost.style.transform = `translate(${Math.round(Math.min(innerWidth - w - 6, Math.max(6, d.x - 24)))}px,${Math.round(Math.min(innerHeight - h - 6, Math.max(6, d.y - h / 2)))}px)`;
}
// Outside this window: ask which window is under the mouse, again and again while the mouse
// stays out (so the window below keeps showing where the tab would land).
function lookOutside(d) {
  if (d.asking) return;
  d.asking = true;
  sys.windowAtCursor().then(hit => {
    d.asking = false;
    if (tdrag !== d || inWindow(d.x, d.y)) return;
    if (!hit) setMode(loose());
    else if (hit.label !== myLabel) setMode({ kind: 'other', label: hit.label, x: hit.x, y: hit.y });
    setTimeout(() => { if (tdrag === d && !inWindow(d.x, d.y)) lookOutside(d); }, 80);
  });
}
const HINTS = { reorder: '', new: '놓으면 새 창으로 엽니다', other: '놓으면 그 창으로 옮깁니다', none: '창에 탭이 하나뿐입니다' };
function setMode(m) {
  const d = tdrag, prev = d.mode;
  if (prev && prev.kind === 'other' && (m.kind !== 'other' || m.label !== prev.label)) sys.emitTo(prev.label, 'glossa:tab-hover', null);
  if (m.kind === 'other') sys.emitTo(m.label, 'glossa:tab-hover', { x: m.x, y: m.y });
  d.mode = m;
  showMark(m.kind === 'reorder' ? m.index : null);
  tabGhost.querySelector('.tg-hint').textContent = HINTS[m.kind];
  tabGhost.classList.toggle('loose', m.kind !== 'reorder');
}
async function dragEnd(drop) {
  const d = tdrag;
  tdrag = null;
  if (!d || !d.on) return; // a plain click
  justDragged = true;
  setTimeout(() => { justDragged = false; }, 0); // the click that follows the drop
  document.body.classList.remove('tab-dragging');
  tabGhost.classList.remove('show');
  showMark(null);
  const m = d.mode;
  if (m && m.kind === 'other') sys.emitTo(m.label, 'glossa:tab-hover', null);
  renderTabs();
  if (!drop || !m || !tabs.includes(d.tab)) return;
  if (inWindow(d.x, d.y)) {
    if (d.y <= stripBottom() + TEAR) moveTabTo(d.tab, dropIndexAt(d.x));
    else if (tabs.length > 1) sendTab(d.tab, null);
    return;
  }
  const hit = await sys.windowAtCursor(); // where the mouse is now
  if (hit && hit.label !== myLabel) sendTab(d.tab, hit);
  else if (!hit && tabs.length > 1) sendTab(d.tab, null);
}

// what other windows send here
let hoverTimer;
function hideDropHint() { clearTimeout(hoverTimer); showMark(null); document.body.classList.remove('tab-drop'); }
sys.listen('glossa:tab-hover', h => {
  if (!h) { hideDropHint(); return; }
  clearTimeout(hoverTimer);
  showMark(h.y <= stripBottom() + TEAR ? dropIndexAt(h.x) : tabs.length);
  document.body.classList.add('tab-drop');
  hoverTimer = setTimeout(hideDropHint, 1000); // the dragging window went quiet
});
sys.listen('glossa:tab-incoming', ({ id, x, y }) => {
  hideDropHint();
  receiveTab(id, y != null && y <= stripBottom() + TEAR ? dropIndexAt(x) : tabs.length);
});
sys.listen('glossa:tab-taken', ({ id, ok }) => { const r = awaiting.get(id); if (r) r(ok); });
sys.listen('glossa:focus-file', ({ path }) => { const t = tabs.find(x => x.filePath === path); if (t) switchTo(t); });
// Glossa was started again with files ("Open with" while it runs): they open here as tabs
let opening = Promise.resolve();
function openSentFiles() {
  opening = opening.then(async () => { for (const p of await sys.takeOpenFiles()) await openPath(p); }).catch(console.error);
  return opening;
}
sys.listen('glossa:open-files', () => { if (sessionReady) openSentFiles(); });

// ---------- startup ----------
sys.onFileDrop(onDrag);
window.addEventListener('pagehide', closeAllWindows);
sys.onCloseRequested({
  sync: () => { writeSession(); return tabs.some(t => t.dirty); },
  async: async () => {
    await writeSession();
    const n = tabs.filter(t => t.dirty).length;
    const block = n > 0 && !(await sys.ask(`저장하지 않은 문서가 ${n}개 있습니다. 저장하지 않고 닫을까요?`, '닫기', '취소'));
    if (!block) {
      closeAllWindows();
      // the last window going: an update downloaded in the background installs now
      if (myLabel === 'main' && await sys.windowCount() <= 1) await installOnClose();
    }
    return block;
  },
});
applyOutline();
applyMemos();
switchTo(newTab());
// Restores one window's tabs: every file is read, but only the tab on screen gets an editor.
async function restoreTabs(session, first) {
  const scroll = session.scroll || {};
  const start = cur;
  // read every file at once; one that does not answer within 5 s is left out
  const files = session.files || [];
  const read = await Promise.all(files.map(p => readFile(p, 5000).catch(() => null)));
  const missed = [];
  for (let i = 0; i < files.length; i++) {
    if (!read[i]) { missed.push(sys.baseName(files[i])); continue; }
    const t = await openPath(files[i], { quiet: true, background: true, loaded: read[i] });
    if (t && scroll[files[i]]) t.scrollTop = scroll[files[i]];
  }
  if (missed.length) toast(`열지 못한 파일 ${missed.length}개는 건너뛰었습니다: ${missed.slice(0, 3).join(', ')}${missed.length > 3 ? ' 외' : ''}`);
  if (first) await openPath(first);
  else {
    const t = tabs.find(x => x.filePath === session.active) || tabs[tabs.length - 1];
    if (t !== start) switchTo(t);
  }
  if (cur !== start && tabs.includes(start) && isBlank(start)) await closeTab(start);
}
(async () => {
  myLabel = await sys.windowLabel();
  const isMain = myLabel === 'main';
  // the first window brings back the last session and opens a window for each other one kept;
  // a window the app opens starts with what it was given
  const boot = isMain ? null : await sys.takeBoot();
  let others = [];
  try {
    if (boot && boot.take != null) {
      if (!(await receiveTab(boot.take))) { await sys.quit(); return; } // the tab stayed where it was
    } else if (boot && boot.restore) await restoreTabs(boot.restore);
    else if (isMain) {
      const first = await sys.initialFile();
      const session = await sys.loadSession();
      const all = session.windows || [session];
      others = all.slice(1).filter(w => w && w.files && w.files.length);
      await restoreTabs(all[0] || {}, first);
    }
  } finally {
    sessionReady = true;
    rememberSession();
  }
  openSentFiles(); // any that came while this window was starting
  initUpdates({ toast, icon, flushSession: writeSession, isMain }).catch(console.error);
  for (const w of others) await sys.openWindow({ restore: w }, { slot: w });
  if (!isMain) return;
  const check = await sys.selftestOutput();
  if (check) (await import('./selftest.js')).selftest(check, window.__glossa);
})();

// hooks for automated tests
window.__glossa = {
  get editor() { return cur.editor; }, threads, openPath, save, addComment, currentMarkdown, removeThread,
  get dirty() { return cur.dirty; }, setSourceMode, get tabs() { return tabs; }, switchTo, closeTab, newTab,
  get cur() { return cur; }, toggleOutline, toggleMemos,
  compareWith, endCompare, acceptChanges, rejectChanges, memoOnChange, currentChanges, saveNextVersion, nextVersionPath,
  drag: onDrag, openWindow, closeAllWindows, recordKey,
  exportTab, importTab, sendTab, moveTabTo, get label() { return myLabel; },
  updates: __updates,
};
