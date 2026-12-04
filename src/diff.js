// Compares two editor documents (an earlier version and the current one) and lists the
// changes, Word "track changes" style. Works in two steps:
//   1. line up the text blocks (paragraphs, headings, list items, cells) of both versions;
//   2. inside blocks that were edited, compare word by word.
// Memo markers are not content: pins are skipped and the comment mark is ignored.
import { diffArrays, diffChars } from 'diff';

// words (letters/digits, so Korean 어절 with their particles), runs of spaces, single symbols
const TOKEN = /\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu;
export const tokenize = s => s.match(TOKEN) || [];

// Plain text of a text block and, for each character, its position in the document.
function textOf(node, start) {
  let text = '';
  const map = [];
  node.forEach((child, off) => {
    const p = start + off;
    if (child.isText) {
      for (let i = 0; i < child.text.length; i++) map.push(p + i);
      text += child.text;
    } else if (child.type.name === 'hardBreak') {
      map.push(p);
      text += '\n';
    }
  });
  map.push(start + node.content.size);
  return { text, map };
}

// The blocks to line up. A bullet that holds a single paragraph is handled as the whole
// list item, so adding or removing a bullet adds or removes the bullet, not just its text.
function units(doc) {
  const out = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const $p = doc.resolve(pos);
    const parent = $p.parent;
    let uPos = pos, uNode = node;
    let sig = node.type.name + (node.attrs.level || '');
    if ((parent.type.name === 'listItem' || parent.type.name === 'taskItem') && parent.childCount === 1) {
      uPos = $p.before();
      uNode = parent;
      sig = $p.node($p.depth - 1).type.name + '>' + sig;
    }
    const { text, map } = textOf(node, pos + 1);
    out.push({ node, pos, uPos, uNode, sig, text, map, key: sig + '\u0001' + text });
    return false;
  });
  return out;
}

// How alike two blocks are (0..1), by characters: Korean words change their endings
// (입니다 -> 이었습니다), so whole-word matching would call them unrelated.
function similarity(a, b) {
  if (!a.length && !b.length) return 1;
  let same = 0;
  const parts = a.length * b.length > 4e6 ? diffArrays(tokenize(a), tokenize(b)) : diffChars(a, b);
  for (const part of parts) if (!part.added && !part.removed) same += (Array.isArray(part.value) ? part.value.join('') : part.value).length;
  return (2 * same) / (a.length + b.length);
}

// Within a run of blocks that differ, pair each new block with the old block it most
// resembles (same kind of block, in order). Unpaired ones were added or removed whole.
function pairRun(oldOnes, newOnes, out) {
  let start = 0;
  for (const b of newOnes) {
    let best = -1, bestScore = 0.4;
    for (let k = start; k < oldOnes.length && k < start + 30; k++) {
      if (oldOnes[k].sig !== b.sig) continue;
      const s = similarity(oldOnes[k].text, b.text);
      if (s > bestScore) { bestScore = s; best = k; }
    }
    if (best < 0) { out.push({ b }); continue; }
    for (let k = start; k < best; k++) out.push({ a: oldOnes[k] });
    out.push({ a: oldOnes[best], b });
    start = best + 1;
  }
  for (let k = start; k < oldOnes.length; k++) out.push({ a: oldOnes[k] });
}

// A lone space or two between two changes is folded into them, so "A B" -> "C D" reads
// as one replacement rather than two.
function foldSpaces(parts) {
  const out = [];
  parts.forEach((p, i) => {
    const eq = !p.added && !p.removed;
    if (eq && i > 0 && i < parts.length - 1 && p.value.length <= 2 && /^\s*$/.test(p.value.join(''))) {
      out.push({ removed: true, value: p.value }, { added: true, value: p.value });
    } else out.push(p);
  });
  return out;
}

/**
 * Changes from `base` to `cur` (both documents of the same schema). Each change:
 *   kind: 'ins' | 'del' | 'rep' (words inside a block) | 'block-ins' | 'block-del'
 *   from, to:   range in `cur` (inserted text / block; for a deletion, from = to = where it was)
 *   bFrom, bTo: range in `base` (deleted text / block; for an insertion, where it would go)
 *   insText, delText, block: the text block in `cur` that holds the change (for 'block-del', none)
 */
export function computeChanges(base, cur) {
  const A = units(base), B = units(cur);
  const aligned = [];
  let i = 0, j = 0, pendA = [], pendB = [];
  const flush = () => { if (pendA.length || pendB.length) pairRun(pendA, pendB, aligned); pendA = []; pendB = []; };
  for (const part of diffArrays(A.map(u => u.key), B.map(u => u.key))) {
    const n = part.count ?? part.value.length;
    if (part.removed) for (let k = 0; k < n; k++) pendA.push(A[i++]);
    else if (part.added) for (let k = 0; k < n; k++) pendB.push(B[j++]);
    else { flush(); for (let k = 0; k < n; k++) aligned.push({ a: A[i++], b: B[j++], same: true }); }
  }
  flush();

  const changes = [];
  const add = c => { c.id = changes.length + 1; changes.push(c); };
  const endOf = u => u.uPos + u.uNode.nodeSize;
  // where a removed block sat in `cur`, and where an added block would go in `base`
  const curSpot = x => {
    for (let k = x - 1; k >= 0; k--) if (aligned[k].b) return endOf(aligned[k].b);
    for (let k = x + 1; k < aligned.length; k++) if (aligned[k].b) return aligned[k].b.uPos;
    return 0;
  };
  const baseSpot = x => {
    for (let k = x - 1; k >= 0; k--) if (aligned[k].a) return endOf(aligned[k].a);
    for (let k = x + 1; k < aligned.length; k++) if (aligned[k].a) return aligned[k].a.uPos;
    return base.content.size;
  };

  aligned.forEach((e, x) => {
    if (e.same) return;
    if (e.a && e.b) { wordChanges(e.a, e.b, add); return; }
    if (e.b) {
      add({ kind: 'block-ins', from: e.b.uPos, to: endOf(e.b), bFrom: baseSpot(x), bTo: baseSpot(x), insText: e.b.text, delText: '', block: e.b.pos });
    } else {
      const at = curSpot(x);
      add({ kind: 'block-del', from: at, to: at, bFrom: e.a.uPos, bTo: endOf(e.a), insText: '', delText: e.a.text, listItem: e.a.uNode !== e.a.node });
    }
  });
  return changes;
}

function wordChanges(a, b, add) {
  const parts = foldSpaces(diffArrays(tokenize(a.text), tokenize(b.text)));
  let ia = 0, ib = 0, pend = null;
  const emit = () => {
    if (!pend) return;
    const delText = a.text.slice(pend.aFrom, pend.aTo), insText = b.text.slice(pend.bFrom, pend.bTo);
    if (delText !== insText && (delText.trim() || insText.trim())) { // spacing alone (e.g. around a memo pin) is not a change
      const from = b.map[pend.bFrom], bFrom = a.map[pend.aFrom];
      add({
        kind: delText && insText ? 'rep' : delText ? 'del' : 'ins',
        from, to: insText ? b.map[pend.bTo - 1] + 1 : from,
        bFrom, bTo: delText ? a.map[pend.aTo - 1] + 1 : bFrom,
        insText, delText, block: b.pos,
      });
    }
    pend = null;
  };
  for (const part of parts) {
    const len = part.value.join('').length;
    if (!part.added && !part.removed) { emit(); ia += len; ib += len; continue; }
    if (!pend) pend = { aFrom: ia, aTo: ia, bFrom: ib, bTo: ib };
    if (part.removed) { ia += len; pend.aTo = ia; } else { ib += len; pend.bTo = ib; }
  }
  emit();
}
