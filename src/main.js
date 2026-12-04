import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from 'tiptap-markdown';
import { Comment, CommentPin, KeepAnchors, threads, newCid, collectAnchors, anchorPos } from './comments.js';
import { docToMarkdown, stripComments } from './markdown.js';
import * as sys from './platform.js';
import { icons } from './icons.js';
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
// trailingNL, activeCid, externalPending, scrollTop}. `cur` is the tab on screen.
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
  if (tab.editor) { forgetThreads(tab); tab.editor.destroy(); }
  tab.el.innerHTML = '';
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
      Comment, CommentPin, KeepAnchors,
    ],
    content: markdown,
    onUpdate: () => { setDirty(tab, true); if (tab === cur) refresh(); },
    onSelectionUpdate: () => { if (tab === cur) { syncActiveFromSelection(); updateFormatBar(); updateBubble(); } },
    onFocus: () => { if (tab === cur) { updateWelcome(); scheduleLayout(); updateBubble(); } },
    onBlur: () => setTimeout(() => { if (tab === cur) { updateWelcome(); scheduleLayout(); updateBubble(); } }, 150),
  });
  tab.editor.view.dom.addEventListener('click', e => {
    const pin = e.target.closest('.gl-pin');
    if (pin) activate(pin.dataset.pin);
  });
  if (tab === cur) { cardsKey = ''; refresh(); updateFormatBar(); }
}

// ---------- tabs ----------
function newTab({ asleep = false } = {}) {
  const tab = {
    id: ++tabSeq, editor: null, el: el('div', 'tab-editor'), filePath: null, fileName: '새 문서.md', lastMtime: 0,
    dirty: false, eol: '\n', bom: '', trailingNL: true, activeCid: null, externalPending: false, scrollTop: 0,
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
  t.md = docToMarkdown(t.editor);
  t.memoCount = collectAnchors(t.editor.state.doc).size;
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
  tabs.filter(t => t.editor && t !== cur).sort((a, b) => b.used - a.used).slice(LIVE_TABS - 1).forEach(sleepTab);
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
}

async function closeTab(tab) {
  if (tab.dirty) {
    if (tab !== cur) switchTo(tab);
    const ok = await sys.ask(`'${tab.fileName}'의 변경 내용을 저장하지 않았습니다. 저장하지 않고 닫을까요?`, '닫기', '취소');
    if (!ok) return;
  }
  const i = tabs.indexOf(tab);
  if (tab === cur && sourceMode) setSourceMode(false, true);
  forgetThreads(tab);
  if (tab.editor) tab.editor.destroy();
  tab.el.remove();
  tabs.splice(i, 1);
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
    const b = el('div', 'tab' + (t === cur ? ' on' : '') + (t.dirty ? ' dirty' : '') + (t.externalPending ? ' warn' : ''));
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
  return tab.editor ? docToMarkdown(tab.editor) : tab.md;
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
  try {
    const [raw, m] = loaded || await readFile(path);
    const tab = background ? newTab({ asleep: true }) : isBlank(cur) ? cur : newTab();
    tab.filePath = path; tab.fileName = sys.baseName(path); tab.lastMtime = m; tab.scrollTop = 0;
    loadInto(tab, raw);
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
async function save(as = false, tab = cur) {
  let path = tab.filePath;
  if (as || !path) {
    path = await sys.chooseSave(tab.filePath || tab.fileName);
    if (!path) return false;
  }
  const other = tabs.find(t => t !== tab && t.filePath === path);
  if (other) { sys.alertBox('그 파일은 다른 탭에서 열려 있습니다. 그 탭을 닫은 뒤 다시 저장하세요.'); return false; }
  saving = true;
  try {
    await sys.writeText(path, toDisk(tab, currentMarkdown(tab)));
    tab.lastMtime = await sys.fileMtime(path);
    tab.filePath = path; tab.fileName = sys.baseName(path);
    tab.externalPending = false;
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
    source.value = docToMarkdown(cur.editor);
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
  if (on) source.focus(); else scheduleLayout();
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

function focusCard(cid, sel) {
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

function addComment() {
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
  if (from === to) { from = $from.start(); to = $from.end(); }
  else if (!$from.sameParent($to)) { to = $from.end(); toast('메모는 한 문단 안에만 달 수 있어 첫 문단까지만 잡았습니다'); }
  // pins and line breaks at the edges are trimmed like spaces
  const txt = state.doc.textBetween(from, to, ' ', ' ');
  from += txt.length - txt.trimStart().length;
  to -= txt.length - txt.trimEnd().length;

  const hit = overlappingCid(state, from, to);
  if (hit) { activate(hit); focusCard(hit, '.reply'); toast('이미 메모가 있는 부분입니다. 답글로 이어 주세요'); return; }

  const cid = newCid();
  threads.set(cid, [{ author, text: '' }]);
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
    if (msgs && !card.contains(document.activeElement) && msgs.every(m => !m.text.trim()) && margin.contains(card)) removeThread(cid);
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
  outlineHs = hs;
  const key = cur.id + '|' + sourceMode + '|' + hs.map((h, i) => h.level + h.text + ':' + counts[i]).join('\n');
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
$('#btnAdd').onclick = addComment;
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

// ---------- startup ----------
sys.onFileDrop(async paths => { for (const p of paths) await openPath(p); });
sys.onCloseRequested({
  sync: () => { writeSession(); return tabs.some(t => t.dirty); },
  async: async () => {
    await writeSession();
    const n = tabs.filter(t => t.dirty).length;
    return n > 0 && !(await sys.ask(`저장하지 않은 문서가 ${n}개 있습니다. 저장하지 않고 닫을까요?`, '닫기', '취소'));
  },
});
applyOutline();
switchTo(newTab());
(async () => {
  const first = await sys.initialFile();
  const session = await sys.loadSession();
  const scroll = session.scroll || {};
  // restore last session: every file is read, but only the tab on screen gets an editor
  const start = cur;
  try {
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
  } finally {
    sessionReady = true;
    rememberSession();
  }
})();

// hooks for automated tests
window.__glossa = {
  get editor() { return cur.editor; }, threads, openPath, save, addComment, currentMarkdown, removeThread,
  get dirty() { return cur.dirty; }, setSourceMode, get tabs() { return tabs; }, switchTo, closeTab, newTab,
  get cur() { return cur; }, toggleOutline,
};
