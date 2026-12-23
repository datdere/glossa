// Markdown <-> editor helpers.
import { MarkdownSerializerState } from 'prosemirror-markdown';
import { collectAnchors } from './comments.js';

// prosemirror-markdown escapes every [ ] ~ \ in plain text, which fills legal/Korean
// documents with backslashes ("\[별첨 1\]"). Escape only what would really turn into markup.
MarkdownSerializerState.prototype.esc = function (str, startOfLine = false) {
  str = str.replace(/\\(?=[!-/:-@[-`{-~])/g, '\\\\');                 // backslash before punctuation
  str = str.replace(/[`]/g, '\\$&');
  str = str.replace(/\*/g, (m, i) => (/\s/.test(str[i - 1] || ' ') && /\s/.test(str[i + 1] || ' ') ? m : '\\*'));
  str = str.replace(/_/g, (m, i) => (i > 0 && i + 1 < str.length && /\w/.test(str[i - 1]) && /\w/.test(str[i + 1]) ? m : '\\_'));
  str = str.replace(/~~/g, '\\~\\~');
  str = str.replace(/\[(?=[^\]]*\](?:[(\[:]))/g, '\\[');                // only [..]( [..][ [..]: look like links
  str = str.replace(/(\{)(==|>>)/g, '\\$1$2');                          // literal CriticMarkup openers
  str = str.replace(/<(?=[A-Za-z/!?])/g, '\\<');                        // would be read as HTML
  if (startOfLine) {
    str = str.replace(/^(\+[ ]|[-*>])/, '\\$&')
      .replace(/^(\s*)(#{1,6})(\s|$)/, '$1\\$2$3')
      .replace(/^(\s*\d+)([.)])\s/, '$1\\$2 ');
  }
  return str;
};

// Serialize the editor document. A thread's highlight must be one contiguous run for
// CriticMarkup ({==…==} then the thread once). If a comment got split (across paragraphs,
// or around inline code, which cannot carry the mark), only its last run keeps the mark;
// runs separated by nothing but line breaks still count as one.
export function docToMarkdown(editor) {
  const { state } = editor;
  const { doc } = state;
  const type = state.schema.marks.comment;
  const tr = state.tr;
  const onlyBreaks = (from, to) => {
    let ok = true;
    doc.nodesBetween(from, to, n => { if (n.isInline && n.type.name !== 'hardBreak') ok = false; });
    return ok;
  };
  for (const [cid, a] of collectAnchors(doc)) {
    if (a.mark.length < 2) continue;
    let keepFrom = a.mark[a.mark.length - 1].from;
    for (let i = a.mark.length - 2; i >= 0; i--) {
      const r = a.mark[i];
      const sameBlock = doc.resolve(r.from).start() === doc.resolve(keepFrom).start();
      if (sameBlock && onlyBreaks(r.to, keepFrom)) { keepFrom = r.from; continue; }
      tr.removeMark(r.from, r.to, type.create({ cid }));
    }
  }
  return editor.storage.markdown.serializer.serialize(tr.doc);
}

// Text with all comment markers removed (for "clean" export).
export function stripComments(md) {
  return md
    .replace(/\{==((?:(?!==\})[\s\S])*)==\}((?:[ \t]*\{>>(?:(?!<<\})[\s\S])*<<\})+)/g, '$1')
    // a lone pin: keep one of the spaces around it, so "words {>>…<<}words" stays two words
    .replace(/([ \t]*)(?:\{>>(?:(?!<<\})[\s\S])*<<\})+([ \t]*)/g, (m, a, b, at, str) => {
      const next = str[at + m.length];
      const between = at > 0 && str[at - 1] !== '\n' && next !== undefined && /[\p{L}\p{N}(\[“"'`*_]/u.test(next);
      return between ? (a || b) : '';
    });
}

// Splits off the YAML front matter at the top of a file ("---", "key: value" lines, "---"):
// [front matter with the blank lines after it, the rest]. It is not part of the text, and read
// as Markdown it turns into a rule and one big heading, so the editor never gets to see it:
// it is shown in a box above the text instead (frontMatterBox).
// A document that merely starts with a horizontal rule has a blank line after the "---".
export function splitFrontMatter(md) {
  const m = /^---[ \t]*\n((?:#.*\n)*["']?[^\s"'#:-][^:\n]*:(?:[ \t].*)?\n(?:.*\n)*?)(?:---|\.\.\.)[ \t]*(?:\n(?:[ \t]*\n)*|$)/.exec(md);
  return m ? [m[0], md.slice(m[0].length)] : ['', md];
}
// the box, read-only: the lines between the two "---"
export function frontMatterBox(front, d = document) {
  const box = d.createElement('div');
  box.className = 'gl-front';
  box.textContent = front.trimEnd().split('\n').slice(1, -1).join('\n');
  return box;
}
export const joinFrontMatter = (front, body) => front + (front && body && !front.endsWith('\n') ? '\n\n' : '') + body;
