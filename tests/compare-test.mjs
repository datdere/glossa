// Comparing with an earlier version (redline), drop zones and the second window, in the browser build.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const SP = process.env.SP || 'tests/out'; fs.mkdirSync(SP, { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5201 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
p.on('dialog', d => d.accept());
await p.goto('http://localhost:5201/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
const check = (name, ok, extra = '') => { if (!ok) process.exitCode = 1; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + extra)); };

const v1 = `# 보고서

## 1장

첫 문단은 그대로입니다.

둘째 문단에서 단어 하나를 바꿉니다.

셋째 문단은 통째로 사라집니다.

넷째 문단의 쓸데없는 말을 지웁니다.

- 항목 하나
- 항목 둘

## 2장

마지막 문단입니다. {==메모 대상==}{>>@나: 고쳐줘<<}
`;
const v2 = `# 보고서

## 1장

첫 문단은 그대로입니다.

둘째 문단에서 낱말 하나를 바꿉니다. 그리고 문장을 더했습니다.

넷째 문단의 말을 지웁니다.

- 항목 하나
- 항목 둘
- 항목 셋

## 2장

새로 들어온 문단입니다.

마지막 문단입니다. {==메모 대상==}{>>@나: 고쳐줘<<}{>>@Claude: 고쳤습니다<<}
`;
const setup = ({ a, c }) => {
  window.__fakeFS = { '/t/report_v1.md': { content: a, mtime: 1 }, '/t/report_v2.md': { content: c, mtime: 1 } };
};
await p.evaluate(setup, { a: v1, c: v2 });
await p.evaluate(() => __glossa.openPath('/t/report_v2.md'));
await p.evaluate(() => __glossa.compareWith('/t/report_v1.md'));
await p.waitForTimeout(150);

const kinds = () => p.evaluate(() => __glossa.currentChanges().map(c => c.kind + ':' + (c.delText || '') + '>' + (c.insText || '')));
let ks = await kinds();
check('changes are found word by word and block by block', ks.length === 6 &&
  ks.includes('rep:단어>낱말') && ks.includes('ins:> 그리고 문장을 더했습니다.') && ks.includes('del:쓸데없는 >') &&
  ks.includes('block-del:셋째 문단은 통째로 사라집니다.>') && ks.includes('block-ins:>항목 셋') && ks.includes('block-ins:>새로 들어온 문단입니다.'), JSON.stringify(ks));
let dom = await p.evaluate(() => ({
  ins: document.querySelectorAll('.ProseMirror .gl-ins').length,
  del: [...document.querySelectorAll('.ProseMirror .gl-del')].map(e => e.textContent),
  delBlock: [...document.querySelectorAll('.ProseMirror .gl-del-block')].map(e => e.textContent),
  blockIns: document.querySelectorAll('.ProseMirror .gl-block-ins').length,
  bar: !document.querySelector('#cmpbar').hidden, base: document.querySelector('#cmpBase').textContent, count: document.querySelector('#cmpCount').textContent,
  dots: document.querySelectorAll('#outlineList .ol-ch').length,
  memos: document.querySelectorAll('.card').length,
}));
check('insertions underlined, deletions struck through and read-only', dom.ins >= 2 && dom.del.includes('단어') && dom.del.includes('쓸데없는 ') && dom.delBlock.join().includes('셋째 문단') && dom.blockIns === 2, JSON.stringify(dom));
check('compare bar shows the earlier file and the count', dom.bar && dom.base === 'report_v1.md' && dom.count === '바뀐 곳 6', JSON.stringify(dom));
check('outline marks sections with changes', dom.dots === 2, dom.dots);
check('memos are not counted as changes', dom.memos === 1, dom.memos);
const delEditable = await p.evaluate(() => document.querySelector('.ProseMirror .gl-del').isContentEditable);
check('deleted text cannot be edited', delEditable === false);
await p.screenshot({ path: SP + '/compare-1.png' });

// the menu over a change
await p.hover('.ProseMirror .gl-ins');
await p.waitForTimeout(150);
check('hovering a change shows accept / reject / memo', await p.evaluate(() => document.querySelector('#chpop').classList.contains('show') && document.querySelector('#chpop .chp-kind').textContent === '바뀜'));
await p.screenshot({ path: SP + '/compare-pop.png' });

// accept: the document stays, the change is no longer a difference
const before = await p.evaluate(() => __glossa.currentMarkdown());
await p.click('#chpop button[data-act="accept"]');
await p.waitForTimeout(100);
ks = await kinds();
check('accept takes the change into the earlier version', ks.length === 5 && !ks.includes('rep:단어>낱말') && await p.evaluate(m => __glossa.currentMarkdown() === m && !__glossa.dirty, before), JSON.stringify(ks));

// reject a removed paragraph and an added bullet: the document goes back
await p.evaluate(() => { const l = __glossa.currentChanges(); __glossa.rejectChanges(l.filter(c => c.kind === 'block-del' || c.insText === '항목 셋')); });
await p.waitForTimeout(100);
let md = await p.evaluate(() => __glossa.currentMarkdown());
ks = await kinds();
check('reject puts the earlier text back', md.includes('셋째 문단은 통째로 사라집니다.') && !md.includes('항목 셋') && md.includes('- 항목 둘\n\n## 2장') && ks.length === 3, md + JSON.stringify(ks));
check('reject is an edit (unsaved, undoable)', await p.evaluate(() => __glossa.dirty));
await p.keyboard.press('Control+z');
await p.waitForTimeout(350);
md = await p.evaluate(() => __glossa.currentMarkdown());
check('undo brings the rejected change back', md.includes('항목 셋') && !md.includes('셋째 문단은'), md);
await p.keyboard.press('Control+y');
await p.waitForTimeout(350);

// memo on deleted text: a pin that quotes what was removed
await p.evaluate(() => __glossa.memoOnChange(__glossa.currentChanges().find(c => c.kind === 'del')));
await p.waitForTimeout(150);
const body = await p.evaluate(() => document.activeElement.classList.contains('body') && document.activeElement.value);
check('memo on a deletion starts with the removed words', body === '[삭제된 부분: "쓸데없는"] ', body);
await p.keyboard.type('이건 왜 지웠나요?');
await p.click('.ProseMirror h1');
await p.waitForTimeout(350);
md = await p.evaluate(() => __glossa.currentMarkdown());
check('the memo is saved as a pin where the words were', md.includes('넷째 문단의 {>>@나: [삭제된 부분: "쓸데없는"] 이건 왜 지웠나요?<<}말을 지웁니다.'), md);
ks = await kinds();
check('a memo pin is not a change', ks.length === 3, JSON.stringify(ks));

// memo on inserted text marks that text
await p.evaluate(() => __glossa.memoOnChange(__glossa.currentChanges().find(c => c.insText === '새로 들어온 문단입니다.')));
await p.keyboard.type('좋네요');
await p.click('.ProseMirror h1');
await p.waitForTimeout(350);
md = await p.evaluate(() => __glossa.currentMarkdown());
check('memo on an insertion highlights it', md.includes('{==새로 들어온 문단입니다.==}{>>@나: 좋네요<<}'), md);

// next version name + save keeps comparing
const names = await p.evaluate(() => ['/t/report_v2.md', '/t/report_v2.1.md', 'C:\\docs\\plan.md', '/t/v3-draft.md'].map(__glossa.nextVersionPath));
check('next version names', names.join('|') === '/t/report_v2.1.md|/t/report_v2.2.md|C:\\docs\\plan_v2.md|/t/v3.1-draft.md', names.join('|'));
await p.evaluate(() => __glossa.saveNextVersion());
await p.waitForTimeout(150);
const saved = await p.evaluate(() => ({ path: __glossa.cur.filePath, onDisk: !!window.__fakeFS['/t/report_v2.1.md'], v2same: window.__fakeFS['/t/report_v2.md'].content, cmp: !document.querySelector('#cmpbar').hidden }));
check('다음 판으로 저장 writes v2.1 and leaves v2 alone', saved.path === '/t/report_v2.1.md' && saved.onDisk && saved.v2same === v2 && saved.cmp, JSON.stringify(saved).slice(0, 300));

// the comparison is remembered for the file across restarts
const fsNow = await p.evaluate(() => window.__fakeFS);
await p.evaluate(() => sessionStorage.setItem('restore', '1'));
await p.addInitScript(f => { if (sessionStorage.getItem('restore')) window.__fakeFS = f; }, fsNow);
await p.reload();
await p.waitForFunction(() => window.__glossa && window.__glossa.cur && window.__glossa.cur.filePath === '/t/report_v2.1.md');
await p.waitForTimeout(400);
const back = await p.evaluate(() => ({ bar: !document.querySelector('#cmpbar').hidden, base: document.querySelector('#cmpBase').textContent, n: __glossa.currentChanges().length, ins: document.querySelectorAll('.ProseMirror .gl-ins').length }));
check('comparison comes back after restart', back.bar && back.base === 'report_v1.md' && back.n === 3 && back.ins > 0, JSON.stringify(back));

// hide / show, accept all, end
await p.click('#cmpShow');
check('표시 끄기 hides the marks', await p.evaluate(() => !document.querySelector('.ProseMirror .gl-ins') && !document.querySelector('.ProseMirror .gl-del')));
await p.click('#cmpShow');
await p.click('#cmpAcceptAll');
await p.waitForTimeout(100);
check('모두 수락 leaves no differences', await p.evaluate(() => __glossa.currentChanges().length === 0 && document.querySelector('#cmpCount').textContent === '차이 없음'), await p.evaluate(() => JSON.stringify(__glossa.currentChanges()) + __glossa.cur.compare.md));
await p.click('#cmpClose');
check('비교 끝내기 removes the bar and the record', await p.evaluate(() => document.querySelector('#cmpbar').hidden &&
  Object.keys(localStorage).filter(k => k.startsWith('glossa.app.compare')).map(k => JSON.parse(localStorage[k]).path).join() === '/t/report_v2.md'));

// drop zones: the left half opens, the right half compares
await p.evaluate(setup, { a: v1, c: v2 });
const zone = await p.evaluate(() => {
  __glossa.drag({ type: 'enter', paths: ['/t/report_v1.md'], x: 10, y: 10 });
  const r = document.querySelector('.dz[data-zone="compare"]').getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
});
await p.evaluate(z => __glossa.drag({ type: 'over', x: z.x, y: z.y }), zone);
const hot = await p.evaluate(() => ({ dragging: document.body.classList.contains('dragging'), hot: document.querySelector('.dz.hot').dataset.zone }));
await p.screenshot({ path: SP + '/compare-drop.png' });
check('dragging over the right half lights up 비교', hot.dragging && hot.hot === 'compare', JSON.stringify(hot));
await p.evaluate(z => __glossa.drag({ type: 'drop', paths: ['/t/report_v1.md'], x: z.x, y: z.y }), zone);
await p.waitForTimeout(200);
const dropped = await p.evaluate(() => ({ dragging: document.body.classList.contains('dragging'), tabs: __glossa.tabs.length, base: document.querySelector('#cmpBase').textContent, bar: !document.querySelector('#cmpbar').hidden }));
check('dropping on 비교 compares instead of opening', !dropped.dragging && dropped.tabs === 1 && dropped.bar && dropped.base === 'report_v1.md', JSON.stringify(dropped));
await p.evaluate(() => { __glossa.drag({ type: 'enter', paths: ['/t/report_v2.md'], x: 30, y: 300 }); __glossa.drag({ type: 'drop', paths: ['/t/report_v2.md'], x: 30, y: 300 }); });
await p.waitForTimeout(200);
check('dropping on the left half opens a tab', await p.evaluate(() => __glossa.tabs.length === 2 && __glossa.cur.fileName === 'report_v2.md'));

// Korean endings: a reworded sentence is one change, not a removed and an added paragraph
await p.evaluate(() => {
  window.__fakeFS['/t/k1.md'] = { content: '# 제목\n\n첫 문단입니다.\n\n지울 문단입니다.\n', mtime: 1 };
  window.__fakeFS['/t/k2.md'] = { content: '# 제목\n\n첫 문단이었습니다.\n\n지울 문단입니다.\n', mtime: 1 };
});
await p.evaluate(async () => { await __glossa.openPath('/t/k2.md'); await __glossa.compareWith('/t/k1.md'); });
ks = await kinds();
check('Korean sentence with a new ending pairs with its old self', ks.length === 1 && ks[0] === 'rep:문단입니다>문단이었습니다', JSON.stringify(ks));
await p.evaluate(() => __glossa.closeTab(__glossa.cur));

// second window: the same document, editable from both sides
await p.evaluate(() => __glossa.switchTo(__glossa.tabs[0]));
const [pop] = await Promise.all([ctx.waitForEvent('page'), p.evaluate(() => { __glossa.openWindow(); })]);
pop.on('pageerror', e => errs.push('popup: ' + e.message));
await pop.waitForSelector('.ProseMirror');
await pop.waitForTimeout(200);
const pv = await pop.evaluate(() => ({ title: document.title, outline: document.querySelectorAll('.ol-item').length, ins: document.querySelectorAll('.gl-ins').length, editable: document.querySelector('.ProseMirror').isContentEditable }));
check('new window shows the document, outline and change marks', pv.title.startsWith('report_v2.1.md') && pv.outline === 3 && pv.ins > 0 && pv.editable, JSON.stringify(pv));
await pop.click('.ProseMirror h2 >> nth=1');
await pop.keyboard.press('End');
await pop.keyboard.type(' 보충');
await pop.waitForTimeout(100);
md = await p.evaluate(() => __glossa.currentMarkdown());
check('typing in the new window edits the document', md.includes('## 2장 보충') && await p.evaluate(() => __glossa.dirty), md.slice(0, 300));
await p.evaluate(() => { const ed = __glossa.editor; ed.chain().setTextSelection(3).insertContent('큰 ').run(); });
await pop.waitForTimeout(100);
const popText = await pop.evaluate(() => document.querySelector('.ProseMirror h1').textContent);
check('typing in the main window shows in the new window', popText === '보큰 고서' || popText.includes('큰'), popText);
const sel = await p.evaluate(() => __glossa.editor.state.selection.from);
await pop.keyboard.type('!');
check('each window keeps its own cursor', await p.evaluate(s => __glossa.editor.state.selection.from === s || __glossa.editor.state.selection.from === s + 1, sel) && (await p.evaluate(() => __glossa.currentMarkdown())).includes('## 2장 보충!'));
await pop.keyboard.press('Control+z');
await pop.waitForTimeout(100);
check('undo in the new window undoes there', !(await p.evaluate(() => __glossa.currentMarkdown())).includes('보충!'));
await pop.screenshot({ path: SP + '/sidewindow.png' });
await p.evaluate(() => __glossa.setSourceMode(true));
check('the new window waits while the main one shows Markdown', await pop.evaluate(() => !document.querySelector('.ProseMirror').isContentEditable && !document.querySelector('#banner').hidden));
await p.evaluate(() => __glossa.setSourceMode(false));
await pop.waitForTimeout(100);
await pop.click('.ProseMirror p >> nth=0');
await pop.keyboard.type('X');
check('after the main editor is rebuilt the window still edits it', (await p.evaluate(() => __glossa.currentMarkdown())).includes('X'));
// some webviews load a blank page again just after opening: the window is rebuilt
await pop.evaluate(() => { document.open(); document.write('<html><body></body></html>'); document.close(); });
await pop.waitForSelector('.ProseMirror', { timeout: 2000 }).catch(() => {});
await pop.click('.ProseMirror p >> nth=0');
await pop.keyboard.type('Y');
check('a window that lost its page is put back and still edits', (await p.evaluate(() => __glossa.currentMarkdown())).includes('Y') && await p.evaluate(() => __glossa.cur.views.length === 1));
await pop.keyboard.press('Control+s');
await p.waitForTimeout(150);
check('Ctrl+S in the new window saves the file', await p.evaluate(() => !__glossa.dirty && window.__fakeFS['/t/report_v2.1.md'].content.includes('Y')));
await pop.close();
await p.waitForTimeout(1200);
check('closing the window lets go of it', await p.evaluate(() => (__glossa.cur.views || []).length === 0));

console.log('errors', errs);
if (errs.length) process.exitCode = 1;
await b.close(); await server.close();
