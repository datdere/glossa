// Comment model for Glossa.
//
// On disk, comments are CriticMarkup inside the Markdown file:
//   {==target text==}{>>@author: message<<}{>>@author: reply<<}   -> a thread on "target text"
//   {>>@author: message<<}                                         -> a thread at a point (no target)
//
// In the editor, a thread on text is a `comment` mark (attr cid), a point thread is a
// `commentPin` inline atom (attr cid). Messages live outside the document, in `threads`.

import { Mark, Node, Extension, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';

// ---------- thread store ----------
let counter = 0;
export const threads = new Map(); // cid -> [{author, text}]
export const newCid = () => 'c' + (++counter);
export const hasContent = cid => (threads.get(cid) || []).some(m => m.text.trim());

const cleanMsg = s => s.trim().replace(/\n[ \t]*(\n[ \t]*)+/g, '\n').replace(/<<\}/g, '<< }');
export function threadMarkdown(cid) {
  return (threads.get(cid) || [])
    .filter(m => m.text.trim())
    .map(m => '{>>' + (m.author ? '@' + m.author + ': ' : '') + cleanMsg(m.text) + '<<}')
    .join('');
}

function parseMessage(body) {
  const a = body.match(/^\s*@([^:\n]{1,40}):[ \t]?([\s\S]*)$/);
  return a ? { author: a[1].trim(), text: a[2].trim() } : { author: '', text: body.trim() };
}

// Reads one or more consecutive {>>…<<} blocks starting at i. Returns {msgs, end} or null.
function readThread(src, i, max) {
  const msgs = [];
  let j = i, end = -1;
  for (;;) {
    let k = j;
    while (k < max && (src[k] === ' ' || src[k] === '\t')) k++;
    if (!src.startsWith('{>>', k)) break;
    const close = src.indexOf('<<}', k + 3);
    if (close < 0 || close + 3 > max) break;
    msgs.push(parseMessage(src.slice(k + 3, close)));
    j = end = close + 3;
  }
  return msgs.length ? { msgs, end } : null;
}

// markdown-it inline rule turning CriticMarkup comments into spans the editor understands.
function criticPlugin(md) {
  md.inline.ruler.before('emphasis', 'critic_comment', (state, silent) => {
    const src = state.src, pos = state.pos;
    if (src.charCodeAt(pos) !== 0x7b /* { */) return false;
    if (src.startsWith('{==', pos)) {
      const close = src.indexOf('==}', pos + 3);
      if (close < 0 || close + 3 > state.posMax) return false;
      const th = readThread(src, close + 3, state.posMax);
      if (!th) return false;
      if (!silent) {
        const cid = newCid();
        threads.set(cid, th.msgs);
        const open = state.push('critic_open', 'span', 1);
        open.attrSet('data-cid', cid);
        const oldMax = state.posMax;
        state.pos = pos + 3;
        state.posMax = close;
        state.md.inline.tokenize(state);
        state.posMax = oldMax;
        state.push('critic_close', 'span', -1);
      }
      state.pos = th.end;
      return true;
    }
    if (src.startsWith('{>>', pos)) {
      const th = readThread(src, pos, state.posMax);
      if (!th) return false;
      if (!silent) {
        const cid = newCid();
        threads.set(cid, th.msgs);
        state.push('critic_pin', '', 0).meta = { cid };
      }
      state.pos = th.end;
      return true;
    }
    return false;
  });
  md.renderer.rules.critic_pin = (tokens, idx) => `<span data-pin="${tokens[idx].meta.cid}"></span>`;
}

// ---------- editor schema ----------
export const Comment = Mark.create({
  name: 'comment',
  priority: 2000, // outermost mark, so other marks nest inside {== ==}
  inclusive: false,
  addAttributes() {
    return {
      cid: {
        default: null,
        parseHTML: el => el.getAttribute('data-cid'),
        renderHTML: a => ({ 'data-cid': a.cid }),
      },
    };
  },
  parseHTML() { return [{ tag: 'span[data-cid]' }]; },
  renderHTML({ HTMLAttributes }) { return ['span', mergeAttributes(HTMLAttributes, { class: 'gl-comment' }), 0]; },
  addStorage() {
    return {
      markdown: {
        serialize: {
          open: (state, mark) => (hasContent(mark.attrs.cid) ? '{==' : ''),
          close: (state, mark) => (hasContent(mark.attrs.cid) ? '==}' + threadMarkdown(mark.attrs.cid) : ''),
        },
        parse: {
          setup(md) {
            if (md.__glossaCritic) return;
            md.__glossaCritic = true;
            md.use(criticPlugin);
          },
        },
      },
    };
  },
});

export const CommentPin = Node.create({
  name: 'commentPin',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      cid: {
        default: null,
        parseHTML: el => el.getAttribute('data-pin'),
        renderHTML: a => ({ 'data-pin': a.cid }),
      },
    };
  },
  parseHTML() { return [{ tag: 'span[data-pin]' }]; },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { class: 'gl-pin', contenteditable: 'false' })];
  },
  addStorage() {
    return {
      markdown: {
        serialize(state, node) {
          // right after another thread the two would read back as one thread: keep them apart
          const sofar = state.inlineContext ? state.inlineContext.text : state.out;
          if (sofar.endsWith('<<}')) state.text(' ', false);
          state.text(threadMarkdown(node.attrs.cid), false);
        },
        parse: {},
      },
    };
  },
});

// ---------- anchors ----------
// cid -> {mark: [{from,to}], pins: [pos]}
export function collectAnchors(doc) {
  const out = new Map();
  const get = cid => out.get(cid) || (out.set(cid, { mark: [], pins: [] }), out.get(cid));
  doc.descendants((node, pos) => {
    if (node.type.name === 'commentPin' && node.attrs.cid) get(node.attrs.cid).pins.push(pos);
    if (node.isText) {
      const m = node.marks.find(mk => mk.type.name === 'comment');
      if (m && m.attrs.cid) {
        const list = get(m.attrs.cid).mark;
        const last = list[list.length - 1];
        if (last && last.to === pos) last.to = pos + node.nodeSize;
        else list.push({ from: pos, to: pos + node.nodeSize });
      }
    }
  });
  return out;
}
export const anchorPos = a => (a.mark.length ? a.mark[0].from : a.pins[0]);

// Keeps every thread anchored:
//  - when the commented text is deleted, the thread becomes a pin at that spot (like Word)
//  - when undo brings the text back, the leftover pin is removed
//  - deleting a pin by keyboard deletes the thread
export const KeepAnchors = Extension.create({
  name: 'keepAnchors',
  addProseMirrorPlugins() {
    return [new Plugin({
      key: new PluginKey('keepAnchors'),
      appendTransaction(trs, oldState, newState) {
        if (!trs.some(t => t.docChanged) || trs.some(t => t.getMeta('glossaLoad'))) return null;
        const isHistory = trs.some(t => t.getMeta('history$'));
        const before = collectAnchors(oldState.doc);
        const after = collectAnchors(newState.doc);
        const pinType = newState.schema.nodes.commentPin;
        const tr = newState.tr;
        const inserts = [];
        for (const [cid, a] of before) {
          if (after.has(cid) || !threads.has(cid)) continue;
          if (!a.mark.length) { if (!isHistory) threads.delete(cid); continue; }
          if (isHistory) continue;
          let pos = a.mark[0].from;
          for (const t of trs) pos = t.mapping.map(pos, -1);
          inserts.push({ cid, pos });
        }
        const deletes = [];
        for (const [, a] of after) if (a.mark.length && a.pins.length) deletes.push(...a.pins);
        deletes.sort((x, y) => y - x).forEach(p => tr.delete(p, p + 1));
        for (const { cid, pos } of inserts) {
          const mapped = tr.mapping.map(pos);
          const $p = tr.doc.resolve(Math.min(mapped, tr.doc.content.size));
          const at = $p.parent.inlineContent ? $p.pos : TextSelection.near($p).from;
          try { tr.insert(at, pinType.create({ cid })); } catch { /* no valid spot: keep thread unanchored */ }
        }
        return tr.docChanged ? tr : null;
      },
      props: {
        // copied/pasted comment spans must not duplicate a thread
        transformPastedHTML: html => html.replace(/\sdata-(cid|pin)="[^"]*"/g, ''),
      },
    })];
  },
});
