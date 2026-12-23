// "새 창": a second window on the same document, like Word's New Window.
// Both windows edit the same text. The second window is opened from here (same origin),
// so this code drives it directly: it gets its own ProseMirror view and selection, and
// every edit is passed across as ProseMirror steps, so the two never disagree.
// The tab's editor stays the one true document (undo history, memos, saving).
import { EditorState, TextSelection } from '@tiptap/pm/state';
import { EditorView } from '@tiptap/pm/view';
import { keymap } from '@tiptap/pm/keymap';
import { baseKeymap, toggleMark } from '@tiptap/pm/commands';
import { splitListItem, sinkListItem, liftListItem } from '@tiptap/pm/schema-list';
import { redlineKey } from './redline.js';
import { frontMatterBox } from './markdown.js';

const FROM = 'glossaSideWindow';
let seq = 0;

const SKELETON = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><title>Glossa</title></head>
<body class="sidewin">
<header id="top"><div id="bar">
  <div class="group file">
    <span class="wordmark">Glossa</span>
    <button class="ib" id="btnOutline" data-tip="목차"><i data-icon="list-linear"></i></button>
    <span class="rule"></span>
    <span class="sw-name"></span><span class="sw-badge">새 창</span>
  </div>
  <div class="group review"><span class="sw-note">여기서 고친 내용은 원래 창의 같은 문서에 바로 반영됩니다 · 저장 Ctrl+S</span></div>
</div></header>
<div id="banner" hidden><span>원래 창이 원문 보기 중이라 잠시 고칠 수 없습니다.</span></div>
<main id="scroller"><div id="page">
  <aside id="outline" aria-label="목차"><div class="ol-head"><span>목차</span></div><nav id="outlineList"></nav></aside>
  <div class="shell"><article id="paper"><div id="editor"></div></article></div>
</div></main>
<div id="zoom">
  <button class="ib sm" id="zoomOut" data-tip="글자 작게 · Ctrl+-"><i data-icon="minus-circle-linear"></i></button>
  <span id="zoomVal">16</span>
  <button class="ib sm" id="zoomIn" data-tip="글자 크게 · Ctrl+="><i data-icon="add-circle-linear"></i></button>
</div>
<div id="tip" role="tooltip"></div>
</body></html>`;

/**
 * Opens a second window on `host.editor()`'s document. Returns null if no window could be opened.
 * host: { editor(), front(), title(), icon(name), threads, fontSize, locked(), save(as), undo(), redo(),
 *         scrollTop(), headingsOf(doc), onClosed(api) }
 */
export function openSideWindow(host) {
  const id = ++seq;
  const w = Math.min(1000, screen.availWidth - 40), h = Math.max(600, screen.availHeight - 80);
  const win = window.open('about:blank', 'glossa-side-' + id + '-' + Date.now(),
    `popup=yes,width=${w},height=${h},left=${(window.screenX || 0) + 60},top=${(window.screenY || 0) + 40}`);
  if (!win) return null;

  let d = null, $ = null, scroller = null, view = null;
  let ed = null, st = null, inDispatch = false, sawOwn = false, closed = false;
  let fs = host.fontSize, outlineOn = true;
  let hs = [], olKey = '', olIdx = -1, olQueued = false, hlQueued = false;

  // ---- editing: own state and selection, edits go through the tab's editor ----
  const keys = schema => {
    const m = schema.marks, n = schema.nodes, k = {};
    const run = f => () => { f(); return true; };
    k['Mod-z'] = run(host.undo); k['Mod-y'] = run(host.redo); k['Shift-Mod-z'] = run(host.redo);
    k['Mod-s'] = run(() => host.save(false)); k['Shift-Mod-s'] = run(() => host.save(true));
    if (m.bold) k['Mod-b'] = toggleMark(m.bold);
    if (m.italic) k['Mod-i'] = toggleMark(m.italic);
    if (m.code) k['Mod-e'] = toggleMark(m.code);
    if (n.listItem) {
      k.Enter = splitListItem(n.listItem);
      k.Tab = sinkListItem(n.listItem);
      k['Shift-Tab'] = liftListItem(n.listItem);
    }
    if (n.hardBreak) {
      k['Shift-Enter'] = (state, dispatch) => {
        if (dispatch) dispatch(state.tr.replaceSelectionWith(n.hardBreak.create()).scrollIntoView());
        return true;
      };
    }
    return k;
  };
  const fresh = (doc, schema, head) => {
    const s = EditorState.create({ doc, plugins: [keymap(keys(schema)), keymap(baseKeymap)] });
    if (head == null) return s;
    return s.apply(s.tr.setSelection(TextSelection.near(s.doc.resolve(Math.min(head, s.doc.content.size)))));
  };
  const show = () => { if (view && !inDispatch) view.updateState(st); };
  const resync = () => { st = fresh(ed.state.doc, ed.schema, st ? st.selection.head : null); show(); };

  // tab editor -> this window
  const onTransaction = ({ transaction, appendedTransactions }) => {
    for (const t of [transaction, ...appendedTransactions]) {
      if (t.getMeta(FROM) === id) { sawOwn = true; continue; }
      if (!t.docChanged) continue;
      const tr = st.tr;
      try { t.steps.forEach(s => tr.step(s)); } catch { resync(); return; }
      st = st.apply(tr);
    }
    if (st.doc.content.size !== ed.state.doc.content.size) st = fresh(ed.state.doc, ed.schema, st.selection.head);
    show(); // also redraws the change marks
    if (transaction.docChanged) outlineSoon();
  };
  // this window -> tab editor
  function dispatchTransaction(tr) {
    if (!tr.docChanged) { st = st.apply(tr); view.updateState(st); return; }
    if (host.locked()) return;
    st = st.apply(tr);
    const mtr = ed.state.tr;
    try { tr.steps.forEach(s => mtr.step(s)); } catch { resync(); return; }
    mtr.setMeta(FROM, id);
    inDispatch = true; sawOwn = false;
    try { ed.view.dispatch(mtr); } finally { inDispatch = false; }
    if (!sawOwn) { resync(); return; } // the editor turned the edit down
    view.updateState(st);
  }
  function attach(editor) {
    if (ed) ed.off('transaction', onTransaction);
    ed = editor;
    ed.on('transaction', onTransaction);
    st = fresh(ed.state.doc, ed.schema, st ? st.selection.head : null);
    show();
    refresh();
  }

  // ---- the window's page. Built again if the window replaces its first blank page
  // (some webviews load about:blank once more after window.open returns). ----
  function build() {
    d = win.document;
    d.open(); d.write(SKELETON); d.close();
    d.body.dataset.glossa = String(id);
    // same look: copy the page's styles (Vite puts them in <style> in dev, <link> in a build)
    for (const n of document.querySelectorAll('link[rel="stylesheet"], style:not([data-local])')) d.head.appendChild(d.importNode(n, true));
    d.querySelectorAll('i[data-icon]').forEach(n => { n.innerHTML = host.icon(n.dataset.icon); });
    d.documentElement.style.setProperty('--pin-icon', document.documentElement.style.getPropertyValue('--pin-icon'));
    $ = s => d.querySelector(s);
    scroller = $('#scroller');
    if (view) view.destroy();
    view = new EditorView($('#editor'), {
      state: st,
      dispatchTransaction,
      editable: () => !host.locked(),
      decorations: () => { const r = ed && redlineKey.getState(ed.state); return r ? r.deco : null; },
      attributes: { class: 'tiptap', spellcheck: 'false' },
    });
    olKey = ''; olIdx = -1;

    $('#btnOutline').onclick = () => {
      if (narrow()) d.body.classList.toggle('outline-peek'); else outlineOn = !outlineOn;
      applyOutline();
    };
    $('#outlineList').addEventListener('click', e => {
      const b = e.target.closest('.ol-item'); if (!b) return;
      const n = view.nodeDOM(hs[+b.dataset.i].pos); if (!n) return;
      scroller.scrollTo({ top: n.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - 28, behavior: 'smooth' });
      if (narrow()) { d.body.classList.remove('outline-peek'); applyOutline(); }
    });
    scroller.addEventListener('scroll', () => {
      if (hlQueued) return; hlQueued = true;
      win.requestAnimationFrame(() => { hlQueued = false; if (view) activeHeading(); });
    }, { passive: true });
    win.addEventListener('resize', () => { d.body.classList.remove('outline-peek'); applyOutline(); });

    // zoom (this window only)
    zoom(0);
    $('#zoomIn').onclick = () => zoom(1);
    $('#zoomOut').onclick = () => zoom(-1);
    let acc = 0;
    d.addEventListener('wheel', e => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      acc += e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
      const step = Math.trunc(acc / 60);
      if (step) { acc -= step * 60; zoom(-Math.sign(step)); }
    }, { passive: false });
    d.addEventListener('keydown', e => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      if (e.key === '=' || e.key === '+') { e.preventDefault(); zoom(1); }
      else if (e.key === '-') { e.preventDefault(); zoom(-1); }
      else if (e.key.toLowerCase() === 's' && !view.hasFocus()) { e.preventDefault(); host.save(e.shiftKey); }
    });

    // memo text on hover, and tooltips
    const tip = $('#tip');
    let tipFor = null, tipTimer;
    d.addEventListener('mouseover', e => {
      const t = e.target.closest('[data-tip], [data-cid], [data-pin]');
      if (t === tipFor) return;
      tipFor = t; clearTimeout(tipTimer); tip.classList.remove('show');
      if (!t) return;
      tipTimer = setTimeout(() => {
        const cid = t.dataset.cid || t.dataset.pin;
        tip.textContent = cid ? (host.threads.get(cid) || []).map(m => (m.author ? m.author + ': ' : '') + m.text).join('\n') || '메모' : t.dataset.tip;
        tip.style.whiteSpace = cid ? 'pre-wrap' : '';
        tip.style.maxWidth = '360px';
        const r = t.getBoundingClientRect(), tw = tip.offsetWidth, th = tip.offsetHeight;
        const below = r.bottom + 8 + th < win.innerHeight;
        tip.style.left = Math.min(win.innerWidth - tw - 8, Math.max(8, r.left + r.width / 2 - tw / 2)) + 'px';
        tip.style.top = (below ? r.bottom + 8 : r.top - th - 8) + 'px';
        tip.classList.add('show');
      }, 350);
    });
    win.addEventListener('pagehide', () => setTimeout(() => { if (!closed && win.closed) finish(); }, 0));

    api.setTitle(host.title());
    applyOutline();
    refresh();
    win.requestAnimationFrame(() => { scroller.scrollTop = host.scrollTop(); activeHeading(); }); // open where the main window is
    view.focus();
  }
  const built = () => { try { return d && win.document === d && d.body && d.body.dataset.glossa === String(id); } catch { return false; } };

  // ---- outline ----
  const narrow = () => win.innerWidth <= 1240;
  function applyOutline() {
    d.body.classList.toggle('outline-on', outlineOn);
    $('#btnOutline').classList.toggle('on', narrow() ? d.body.classList.contains('outline-peek') : outlineOn);
    d.documentElement.style.setProperty('--top-h', $('#top').offsetHeight + 'px');
  }
  function outlineSoon() {
    if (olQueued || !view) return;
    olQueued = true;
    win.requestAnimationFrame(() => { olQueued = false; if (!closed && view) renderOutline(); });
  }
  function renderOutline() {
    hs = host.headingsOf(st.doc);
    const key = hs.map(x => x.level + x.text).join('\n');
    if (key !== olKey) {
      olKey = key; olIdx = -1;
      const list = $('#outlineList');
      list.innerHTML = hs.length ? '' : '<p class="outline-empty">제목이 없는 문서입니다.</p>';
      const min = Math.min(...hs.map(x => x.level));
      hs.forEach((x, i) => {
        const b = d.createElement('button');
        b.className = 'ol-item'; b.dataset.i = i; b.title = x.text;
        b.style.setProperty('--lv', Math.min(x.level - min, 4));
        b.toggleAttribute('data-lv0', x.level === min);
        const t = d.createElement('span'); t.className = 'ol-text'; t.textContent = x.text || '(빈 제목)';
        b.appendChild(t); list.appendChild(b);
      });
    }
    activeHeading();
  }
  function activeHeading() {
    if (!hs.length) return;
    const sr = scroller.getBoundingClientRect(), line = sr.top + Math.min(120, sr.height / 3);
    let idx = 0;
    hs.forEach((x, i) => { const n = view.nodeDOM(x.pos); if (n && n.getBoundingClientRect && n.getBoundingClientRect().top <= line) idx = i; });
    if (idx === olIdx) return;
    olIdx = idx;
    d.querySelectorAll('.ol-item').forEach(b => b.classList.toggle('on', +b.dataset.i === idx));
  }
  function zoom(dl) {
    fs = Math.min(24, Math.max(12, fs + dl));
    d.documentElement.style.setProperty('--fs', fs + 'px');
    $('#zoomVal').textContent = fs;
  }
  function refresh() {
    if (!view) return;
    view.setProps({ editable: () => !host.locked() });
    $('#banner').hidden = !host.locked();
    const old = $('.gl-front'), front = host.front();
    if (old) old.remove();
    if (front) view.dom.before(frontMatterBox(front, d));
    renderOutline();
  }

  // ---- lifetime ----
  function finish() {
    if (closed) return;
    closed = true;
    clearInterval(watch);
    if (ed) ed.off('transaction', onTransaction);
    if (view) { try { view.destroy(); } catch {} view = null; }
    host.onClosed(api);
  }
  const api = {
    id, win, attach, refresh,
    setTitle(name) { if (!d) return; d.title = name + ' — Glossa (새 창)'; const n = d.querySelector('.sw-name'); if (n) n.textContent = name; },
    close() { finish(); try { win.close(); } catch {} },
    get closed() { return closed; },
    get view() { return view; },
  };
  // the window can lose its page right after opening (see build); for the first few seconds,
  // and whenever it is found blank later, put the page back
  const watch = setInterval(() => {
    let gone = false;
    try { gone = win.closed; } catch { gone = true; }
    if (gone) { finish(); return; }
    try { if (!built() && win.document.readyState !== 'loading') build(); } catch { /* not scriptable yet */ }
  }, 100);

  attach(host.editor());
  try { build(); } catch (err) {
    // the window exists but cannot be scripted (yet): the watch above retries for a while
    setTimeout(() => { if (!built()) { console.error(err); api.close(); host.failed && host.failed(); } }, 3000);
  }
  return api;
}
