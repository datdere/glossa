// Shows changes against an earlier version on top of the editor ("redline"), and turns
// accept / reject into edits. The earlier version is never shown as editable text:
// insertions are marked on the real text, deletions are drawn in as read-only pieces.
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { Transform } from '@tiptap/pm/transform';

export const redlineKey = new PluginKey('redline');
const EMPTY = { deco: DecorationSet.empty, changes: [], stale: false };

export const Redline = Extension.create({
  name: 'redline',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: redlineKey,
      state: {
        init: () => EMPTY,
        apply(tr, v) {
          const meta = tr.getMeta(redlineKey);
          if (meta) return meta;
          if (!tr.docChanged || v === EMPTY) return v;
          // keep showing the old marks, moved along, until the next comparison
          return { ...v, deco: v.deco.map(tr.mapping, tr.doc), stale: true };
        },
      },
      props: { decorations: state => redlineKey.getState(state).deco },
    })];
  },
});

const short = (s, n = 400) => (s.length > n ? s.slice(0, n) + '…' : s);

function delWidget(c) {
  return () => {
    const el = document.createElement('span');
    el.className = 'gl-del';
    el.dataset.ch = c.id;
    el.textContent = short(c.delText);
    el.contentEditable = 'false';
    return el;
  };
}
function delBlockWidget(c) {
  return () => {
    const el = document.createElement('div');
    el.className = 'gl-del-block' + (c.listItem ? ' li' : '');
    el.dataset.ch = c.id;
    el.textContent = short(c.delText || ' ', 2000);
    el.contentEditable = 'false';
    return el;
  };
}

/** Decorations for `changes` (from computeChanges) on `doc`. */
export function decorate(doc, changes) {
  const decos = [];
  const touched = new Set();
  let run = 0, lastSpot = -1;
  for (const c of changes) {
    if (c.block != null) touched.add(c.block);
    if (c.kind === 'ins' || c.kind === 'rep') decos.push(Decoration.inline(c.from, c.to, { class: 'gl-ins', 'data-ch': c.id }));
    if (c.kind === 'del' || c.kind === 'rep') {
      decos.push(Decoration.widget(c.from, delWidget(c), { side: -1, key: `d${c.id}:${c.delText}`, ignoreSelection: true, marks: [] }));
    }
    if (c.kind === 'block-ins') decos.push(Decoration.node(c.from, c.to, { class: 'gl-block-ins', 'data-ch': c.id }));
    if (c.kind === 'block-del') {
      run = c.from === lastSpot ? run + 1 : 0; // several removed blocks in a row keep their order
      lastSpot = c.from;
      decos.push(Decoration.widget(c.from, delBlockWidget(c), { side: -100 + run, key: `b${c.id}:${c.delText}`, ignoreSelection: true }));
    }
  }
  for (const pos of touched) {
    const n = doc.nodeAt(pos);
    if (n) decos.push(Decoration.node(pos, pos + n.nodeSize, { class: 'gl-changed' }));
  }
  return DecorationSet.create(doc, decos);
}

/** Puts the changes on the editor; null takes the marking away. */
export function showChanges(editor, changes) {
  const tr = editor.state.tr.setMeta(redlineKey, changes
    ? { deco: decorate(editor.state.doc, changes), changes, stale: false }
    : EMPTY);
  tr.setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}
export const redlineState = editor => redlineKey.getState(editor.state) || EMPTY;

// ---- accept / reject ----
// Reject edits the document back to the earlier version; accept edits the earlier version
// (kept on the side) so that the change is no longer a difference.

const baseNode = (base, c) => base.nodeAt(c.bFrom);

/** Applies rejections to a transaction on the current document. Positions are mapped, so
 *  several changes can go into one transaction. */
export function rejectInto(tr, base, list) {
  for (const c of [...list].sort((x, y) => y.from - x.from || y.to - x.to)) {
    const from = tr.mapping.map(c.from, -1), to = tr.mapping.map(c.to, 1);
    switch (c.kind) {
      case 'ins': tr.delete(from, to); break;
      case 'del': tr.replace(from, from, base.slice(c.bFrom, c.bTo)); break;
      case 'rep': tr.replace(from, to, base.slice(c.bFrom, c.bTo)); break;
      case 'block-ins': tr.deleteRange(from, to); break;
      case 'block-del': { const n = baseNode(base, c); if (n) tr.insert(from, n); break; }
    }
  }
  return tr;
}

/** The earlier version with these changes taken in. */
export function acceptInto(base, cur, list) {
  const t = new Transform(base);
  for (const c of [...list].sort((x, y) => y.bFrom - x.bFrom || y.bTo - x.bTo)) {
    const from = t.mapping.map(c.bFrom, -1), to = t.mapping.map(c.bTo, 1);
    switch (c.kind) {
      case 'ins': t.replace(from, from, cur.slice(c.from, c.to)); break;
      case 'del': t.delete(from, to); break;
      case 'rep': t.replace(from, to, cur.slice(c.from, c.to)); break;
      case 'block-ins': { const n = cur.nodeAt(c.from); if (n) t.insert(from, n); break; }
      case 'block-del': t.deleteRange(from, to); break;
    }
  }
  return t.doc;
}
