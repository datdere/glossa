import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { TableKit } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import { Markdown } from 'tiptap-markdown';
import { Comment, CommentPin, KeepAnchors, threads, newCid, collectAnchors, anchorPos } from './comments.js';
import { docToMarkdown, stripComments } from './markdown.js';
import * as sys from './platform.js';
import { icons } from './icons.js';
import 'pretendard/dist/web/variable/pretendardvariable.css';
import '@fontsource/instrument-serif/400.css';
import '@fontsource/instrument-serif/400-italic.css';

const $ = s => document.querySelector(s);
const margin = $('#margin'), selAdd = $('#selAdd'), source = $('#source'), scroller = $('#scroller');

// ---------- state ----------
let editor = null;
let filePath = null, fileName = '새 문서.md', lastMtime = 0;
let dirty = false, saving = false, externalPending = false;
let eol = '\n', bom = '', trailingNL = true;
let activeCid = null, sourceMode = false, cardsKey = '';
let author = localStorage.getItem('glossa.author') || '나';
let fontSize = +localStorage.getItem('glossa.fs') || 16;
const icon = name => icons[name] || '';
function paintIcons(root = document) {
  root.querySelectorAll('i[data-icon]:empty').forEach(el => { el.innerHTML = icon(el.dataset.icon); });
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

// ---------- editor ----------
function createEditor(markdown) {
  if (editor) editor.destroy();
  threads.clear();
  activeCid = null; cardsKey = '';
  editor = new Editor({
    element: $('#editor'),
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
    onUpdate: () => { setDirty(true); refresh(); },
    onSelectionUpdate: () => { syncActiveFromSelection(); updateFormatBar(); },
    onFocus: () => { updateWelcome(); scheduleLayout(); },
    onBlur: () => setTimeout(() => { updateWelcome(); scheduleLayout(); }, 150),
  });
  editor.view.dom.addEventListener('click', e => {
    const pin = e.target.closest('.gl-pin');
    if (pin) activate(pin.dataset.pin);
  });
  refresh();
  updateFormatBar();
}

function updateWelcome() {
  const show = !filePath && !dirty && !sourceMode && editor && editor.isEmpty && !editor.isFocused;
  $('#welcome').hidden = !show;
  document.body.classList.toggle('welcome', show);
}
$('#welcomeOpen').onclick = () => openFile();

function currentMarkdown() {
  return sourceMode ? source.value : docToMarkdown(editor);
}
function toDisk(md) {
  md = md.replace(/\s+$/, '') + (trailingNL ? '\n' : '');
  return bom + md.replace(/\n/g, eol);
}

// ---------- file ----------
function loadMarkdown(raw) {
  bom = raw.charCodeAt(0) === 0xfeff ? '﻿' : '';
  if (bom) raw = raw.slice(1);
  eol = /\r\n/.test(raw) ? '\r\n' : '\n';
  raw = raw.replace(/\r\n?/g, '\n');
  trailingNL = raw === '' || /\n$/.test(raw);
  setSourceMode(false, true);
  createEditor(raw);
  setDirty(false);
}
async function openPath(path, { quiet = false } = {}) {
  try {
    const raw = await sys.readText(path);
    const m = await sys.fileMtime(path);
    filePath = path; fileName = sys.baseName(path); lastMtime = m;
    externalPending = false; $('#banner').hidden = true;
    const keep = scroller.scrollTop;
    loadMarkdown(raw);
    if (quiet) scroller.scrollTop = keep; else scroller.scrollTop = 0;
    localStorage.setItem('glossa.lastDir', path.replace(/[\\/][^\\/]*$/, ''));
  } catch (err) { sys.alertBox('파일을 열 수 없습니다: ' + (err.message || err)); }
}
async function confirmDiscard() {
  return !dirty || await sys.ask('저장하지 않은 변경 내용이 있습니다. 버리고 계속할까요?', '버리기', '취소');
}
async function openFile() {
  if (!await confirmDiscard()) return;
  const p = await sys.chooseOpen();
  if (p) await openPath(p);
}
async function save(as = false) {
  let path = filePath;
  if (as || !path) {
    path = await sys.chooseSave(filePath || fileName);
    if (!path) return false;
  }
  saving = true;
  try {
    await sys.writeText(path, toDisk(currentMarkdown()));
    lastMtime = await sys.fileMtime(path);
    filePath = path; fileName = sys.baseName(path);
    externalPending = false; $('#banner').hidden = true;
    setDirty(false);
    toast('저장했습니다 · 메모 ' + threadCount() + '개');
    return true;
  } catch (err) {
    sys.alertBox('저장하지 못했습니다: ' + (err.message || err));
    return false;
  } finally { saving = false; }
}
async function saveClean() {
  const def = (filePath || fileName).replace(/(\.[^.\\/]+)?$/, '.clean$1');
  const path = await sys.chooseSave(def);
  if (!path) return;
  if (path === filePath) { sys.alertBox('원본 파일에는 덮어쓸 수 없습니다. 다른 이름을 지정하세요.'); return; }
  await sys.writeText(path, toDisk(stripComments(currentMarkdown())));
  toast('메모를 뺀 사본을 저장했습니다');
}

// watch the file for changes made outside (e.g. by Claude Code)
setInterval(async () => {
  if (!filePath || saving || externalPending) return;
  let m;
  try { m = await sys.fileMtime(filePath); } catch { return; }
  if (m === lastMtime) return;
  if (!dirty) {
    await openPath(filePath, { quiet: true });
    toast('바뀐 파일을 다시 불러왔습니다 · 메모 ' + threadCount() + '개');
  } else { externalPending = true; $('#banner').hidden = false; }
}, 1500);
$('#bnReload').onclick = () => filePath && openPath(filePath, { quiet: true });
$('#bnIgnore').onclick = async () => {
  $('#banner').hidden = true;
  try { lastMtime = await sys.fileMtime(filePath); } catch {}
  externalPending = false;
};

function setDirty(v) {
  dirty = v;
  $('#dirtyDot').hidden = !v;
  $('#fname').textContent = fileName;
  $('#fname').title = filePath || '';
  sys.setTitle((v ? '● ' : '') + fileName + ' — Glossa');
  updateWelcome();
}

// ---------- source mode ----------
function setSourceMode(on, silent = false) {
  if (on === sourceMode) return;
  if (on) {
    source.value = docToMarkdown(editor);
    source.dataset.orig = source.value;
  } else if (!silent && source.value !== source.dataset.orig) {
    const wasDirty = true;
    createEditor(source.value);
    setDirty(wasDirty);
  }
  sourceMode = on;
  source.hidden = !on;
  $('#editor').hidden = on;
  document.body.classList.toggle('source', on);
  $('#btnSource').classList.toggle('on', on);
  if (on) source.focus(); else scheduleLayout();
}
source.addEventListener('input', () => setDirty(true));

// ---------- comments ----------
const threadCount = () => (editor ? collectAnchors(editor.state.doc).size : 0);
function orderedAnchors() {
  return [...collectAnchors(editor.state.doc)]
    .filter(([cid]) => threads.has(cid))
    .sort((a, b) => anchorPos(a[1]) - anchorPos(b[1]));
}
function anchorEl(cid) {
  return editor.view.dom.querySelector(`[data-cid="${cid}"], [data-pin="${cid}"]`);
}
function quoteOf(cid, a) {
  if (!a.mark.length) return '이 위치에 남긴 메모';
  const q = a.mark.map(r => editor.state.doc.textBetween(r.from, r.to, ' ')).join(' ').replace(/\s+/g, ' ').trim();
  return q.length > 60 ? q.slice(0, 60) + '…' : q;
}
function autosize(t) {
  if (!t.offsetParent) { t.style.height = ''; return; } // hidden: size it when shown
  t.style.height = 'auto'; t.style.height = t.scrollHeight + 'px';
}

const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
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
  if (!editor) return;
  const list = orderedAnchors();
  const key = list.map(([cid]) => cid + ':' + threads.get(cid).length).join(',');
  if (key !== cardsKey) { cardsKey = key; buildCards(list); }
  if (activeCid && !list.some(([cid]) => cid === activeCid)) activeCid = null;
  $('#count').textContent = list.length;
  updateWelcome();
  scheduleLayout();
}
function layoutCards() {
  if (!editor || sourceMode) return;
  const base = margin.getBoundingClientRect().top;
  const anchors = collectAnchors(editor.state.doc);
  const items = [];
  for (const card of margin.querySelectorAll('.card')) {
    const cid = card.dataset.cid;
    const a = anchors.get(cid);
    const anchor = anchorEl(cid);
    if (!a || !anchor) { card.style.display = 'none'; continue; }
    card.style.display = '';
    card.classList.toggle('active', cid === activeCid);
    card.querySelector('.quote span').textContent = quoteOf(cid, a);
    const y = anchor.getBoundingClientRect().top - base - (a.mark.length ? 14 : 26);
    items.push({ cid, card, y: Math.max(0, y), h: card.offsetHeight, pos: anchorPos(a) });
  }
  items.sort((p, q) => p.y - q.y || p.pos - q.pos);
  const G = 10, tops = [];
  const down = (from, b) => { for (let i = from; i < items.length; i++) { tops[i] = Math.max(items[i].y, b + G); b = tops[i] + items[i].h; } };
  const k = items.findIndex(it => it.cid === activeCid);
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
    it.card.style.transform = `translate(${it.cid === activeCid ? -12 : 0}px, ${tops[i]}px)`;
    bottom = Math.max(bottom, tops[i] + it.h);
  });
  margin.style.minHeight = bottom + 40 + 'px';

  // floating button next to a text selection
  const sel = editor.state.selection;
  if (editor.isFocused && !sel.empty && !sel.node) {
    const c = editor.view.coordsAtPos(sel.from);
    selAdd.hidden = false;
    selAdd.style.transform = `translateY(${Math.max(0, c.top - base - 8)}px)`;
  } else selAdd.hidden = true;
  updateActiveStyle();
  sizeActiveReply();
}
window.addEventListener('resize', () => { margin.querySelectorAll('.card textarea').forEach(autosize); scheduleLayout(); });

const activeStyle = document.createElement('style');
document.head.appendChild(activeStyle);
function updateActiveStyle() {
  activeStyle.textContent = activeCid
    ? `.ProseMirror [data-cid="${activeCid}"]{background:var(--mark-on);box-shadow:0 2px 0 var(--accent)}
       .ProseMirror [data-pin="${activeCid}"]::before{transform:scale(1.25)}`
    : '';
}

function cidAtSelection() {
  const sel = editor.state.selection;
  if (sel.node && sel.node.type.name === 'commentPin') return sel.node.attrs.cid;
  const $f = sel.$from;
  for (const n of [$f.nodeAfter, $f.nodeBefore]) {
    const m = n && n.marks.find(mk => mk.type.name === 'comment');
    if (m) return m.attrs.cid;
  }
  return null;
}
function syncActiveFromSelection() {
  activeCid = cidAtSelection();
  scheduleLayout();
}
function activate(cid) { if (activeCid !== cid) { activeCid = cid; scheduleLayout(); } }
// the reply box is only visible on the active card, so size it once it shows
function sizeActiveReply() {
  const r = activeCid && margin.querySelector(`.card[data-cid="${activeCid}"] .reply`);
  if (r) autosize(r);
}

function focusCard(cid, sel) {
  const t = margin.querySelector(`.card[data-cid="${cid}"] ${sel}`);
  if (t) { t.focus({ preventScroll: true }); t.setSelectionRange(t.value.length, t.value.length); }
}

function addComment() {
  if (!editor) return;
  if (sourceMode) { toast('원문 보기에서는 메모를 달 수 없습니다. 원문 버튼을 다시 눌러 주세요'); return; }
  const { state } = editor;
  const sel = state.selection;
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

  let hit = null;
  if (to > from) state.doc.nodesBetween(from, to, n => {
    const m = n.marks && n.marks.find(mk => mk.type.name === 'comment');
    if (m) hit = m.attrs.cid;
    if (n.type.name === 'commentPin') hit = n.attrs.cid;
  });
  if (hit) { activate(hit); focusCard(hit, '.reply'); toast('이미 메모가 있는 부분입니다. 답글로 이어 주세요'); return; }

  const cid = newCid();
  threads.set(cid, [{ author, text: '' }]);
  const tr = to > from
    ? state.tr.addMark(from, to, state.schema.marks.comment.create({ cid }))
    : state.tr.insert(from, state.schema.nodes.commentPin.create({ cid }));
  editor.view.dispatch(tr);
  activeCid = cid;
  refresh();
  focusCard(cid, '.body');
}

function removeThread(cid) {
  threads.delete(cid);
  const a = collectAnchors(editor.state.doc).get(cid);
  if (a) {
    const tr = editor.state.tr;
    const type = editor.state.schema.marks.comment;
    for (const r of a.mark) tr.removeMark(r.from, r.to, type);
    [...a.pins].sort((x, y) => y - x).forEach(p => tr.delete(p, p + 1));
    editor.view.dispatch(tr);
  }
  if (activeCid === cid) activeCid = null;
  setDirty(true);
  refresh();
}

function selectInEditor(cid) {
  const a = collectAnchors(editor.state.doc).get(cid);
  if (!a) return;
  if (a.mark.length) editor.chain().focus().setTextSelection({ from: a.mark[0].from, to: a.mark[a.mark.length - 1].to }).run();
  else editor.chain().focus().setNodeSelection(a.pins[0]).run();
  activeCid = cid;
  const el = anchorEl(cid);
  if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  scheduleLayout();
}
function nav(dir) {
  if (!editor || sourceMode) return;
  const list = orderedAnchors();
  if (!list.length) return;
  let i = list.findIndex(([cid]) => cid === activeCid);
  i = i < 0 ? (dir > 0 ? 0 : list.length - 1) : (i + dir + list.length) % list.length;
  selectInEditor(list[i][0]);
}

margin.addEventListener('mousedown', e => { if (e.target === selAdd) e.preventDefault(); });
margin.addEventListener('click', e => {
  if (e.target === selAdd) { addComment(); return; }
  const card = e.target.closest('.card'); if (!card) return;
  const cid = card.dataset.cid;
  if (e.target.closest('.quote')) { selectInEditor(cid); return; }
  if (e.target.closest('.resolve')) { removeThread(cid); toast('메모를 해결했습니다'); return; }
  if (e.target.closest('.del')) {
    const msgs = threads.get(cid);
    msgs.splice(+e.target.closest('.msg').dataset.i, 1);
    if (!msgs.length) removeThread(cid);
    else { setDirty(true); cardsKey = ''; refresh(); }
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
    setDirty(true);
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
    setDirty(true); refresh(); focusCard(cid, '.reply');
  }
  if (e.key === 'Escape') { t.blur(); editor && editor.commands.focus(); }
});
margin.addEventListener('focusout', e => {
  const card = e.target.closest('.card'); if (!card) return;
  const cid = card.dataset.cid;
  setTimeout(() => {
    const msgs = threads.get(cid);
    if (msgs && !card.contains(document.activeElement) && msgs.every(m => !m.text.trim())) removeThread(cid);
  }, 200);
});

// ---------- formatting bar ----------
const fmtCmds = {
  bold: c => c.toggleBold(), italic: c => c.toggleItalic(), strike: c => c.toggleStrike(), code: c => c.toggleCode(),
  bulletList: c => c.toggleBulletList(), orderedList: c => c.toggleOrderedList(), blockquote: c => c.toggleBlockquote(),
  hr: c => c.setHorizontalRule(), undo: c => c.undo(), redo: c => c.redo(),
};
$('#fmt').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
$('#fmt').addEventListener('click', e => {
  const b = e.target.closest('button[data-cmd]');
  if (!b || !editor || sourceMode) return;
  fmtCmds[b.dataset.cmd](editor.chain().focus()).run();
});
$('#blockType').addEventListener('change', e => {
  if (!editor || sourceMode) return;
  const v = e.target.value, c = editor.chain().focus();
  (v === 'p' ? c.setParagraph() : c.setHeading({ level: +v })).run();
});
function updateFormatBar() {
  if (!editor) return;
  for (const b of document.querySelectorAll('#fmt button[data-cmd]')) {
    const n = b.dataset.cmd;
    b.classList.toggle('on', ['bold', 'italic', 'strike', 'code', 'bulletList', 'orderedList', 'blockquote'].includes(n) && editor.isActive(n));
  }
  let v = 'p';
  for (const l of [1, 2, 3, 4]) if (editor.isActive('heading', { level: l })) v = String(l);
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
  const target = filePath || fileName;
  const p = `${target} 파일에 CriticMarkup 형식으로 코멘트를 달았어. 형식: {==대상 텍스트==}{>>@작성자: 내용<<}, 이어지는 {>>…<<}는 같은 스레드의 답글, 단독 {>>…<<}는 그 위치에 대한 코멘트.\n` +
    `코멘트를 하나씩 처리하지 말고 먼저 파일과 코멘트 전체를 읽고, 문서 전체 관점에서 서로 연관된 코멘트까지 고려해서 재검토해줘.\n` +
    `- 수정 요청: 본문에 반영하고 해당 마커는 제거\n- 질문/논의: 본문은 두고 스레드 끝에 {>>@Claude: 답변<<} 추가 (수정이 필요해 보이면 제안만)\n` +
    `- 의도가 불명확: 본문은 두고 {>>@Claude: 확인 질문<<} 추가\n- 마지막 메시지가 @Claude인 스레드는 내 답을 기다리는 중이니 건드리지 마\n` +
    `- 마커 문법({== ==}, {>> <<})은 깨뜨리지 말 것\n끝나면 코멘트별 처리 결과를 표(코멘트 요약 | 분류 | 조치)로 정리해줘.`;
  try { await navigator.clipboard.writeText(p); toast('지시문을 복사했습니다. Claude Code에 붙여넣으세요'); }
  catch { source.hidden = false; toast('클립보드에 복사하지 못했습니다'); }
};
document.addEventListener('keydown', e => {
  const mod = e.ctrlKey || e.metaKey;
  if (!mod) return;
  const k = e.key.toLowerCase();
  if (!e.altKey && k === 's') { e.preventDefault(); save(e.shiftKey); }
  else if (!e.altKey && !e.shiftKey && k === 'o') { e.preventDefault(); openFile(); }
  else if ((e.altKey || e.shiftKey) && e.code === 'KeyM') { e.preventDefault(); addComment(); }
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
sys.onFileDrop(async path => { if (await confirmDiscard()) openPath(path); });
sys.onCloseRequested({
  sync: () => dirty,
  async: async () => dirty && !(await sys.ask('저장하지 않은 변경 내용이 있습니다. 저장하지 않고 닫을까요?', '닫기', '취소')),
});
createEditor('');
setDirty(false);
sys.initialFile().then(p => p && openPath(p));

// hooks for automated tests
window.__glossa = {
  get editor() { return editor; }, threads, openPath, save, addComment, currentMarkdown, removeThread,
  get dirty() { return dirty; }, setSourceMode,
};
