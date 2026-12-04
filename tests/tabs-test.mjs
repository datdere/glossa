// Tabs, the selection bubble and Ctrl+wheel zoom, in the browser build.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const SP = process.env.SP || 'tests/out'; fs.mkdirSync(SP, { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5199 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
p.on('dialog', d => d.accept());
await p.goto('http://localhost:5199/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
const check = (name, ok, extra = '') => { if (!ok) process.exitCode = 1; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + extra)); };
const sample = fs.readFileSync('tests/sample.md', 'utf8');
await p.evaluate(c => {
  window.__fakeFS = {
    '/t/a.md': { content: c, mtime: 1 },
    '/t/b.md': { content: '# 두 번째 문서\n\n둘째 문서의 문장입니다. {==기존 메모==}{>>@나: 그대로<<}\n', mtime: 1 },
  };
  window.__fakeNextOpen = ['/t/a.md', '/t/b.md'];
}, sample);

// 1. opening two files at once gives two tabs; the blank start tab is reused
await p.click('#tabAdd');
await p.waitForTimeout(300);
let info = await p.evaluate(() => ({ n: __glossa.tabs.length, cur: __glossa.cur.fileName, names: [...document.querySelectorAll('.tab .tab-name')].map(e => e.textContent) }));
check('two files open in two tabs', info.n === 2 && info.cur === 'b.md' && info.names.join() === 'a,b', JSON.stringify(info));

// 2. opening an already-open file just switches to it
await p.evaluate(() => __glossa.openPath('/t/a.md'));
info = await p.evaluate(() => ({ n: __glossa.tabs.length, cur: __glossa.cur.fileName }));
check('reopening switches instead of duplicating', info.n === 2 && info.cur === 'a.md', JSON.stringify(info));

// 3. selection bubble: drag over text with the mouse, then click "메모 추가"
const box = await p.evaluate(() => {
  const ed = __glossa.editor; let from = -1; const t = '문서에 의하도록';
  ed.state.doc.descendants((n, pos) => { if (from < 0 && n.isText && n.text.includes(t)) from = pos + n.text.indexOf(t); });
  const a = ed.view.coordsAtPos(from), z = ed.view.coordsAtPos(from + t.length);
  return { x1: a.left + 1, y: (a.top + a.bottom) / 2, x2: z.left - 1 };
});
await p.mouse.move(box.x1, box.y); await p.mouse.down();
await p.mouse.move(box.x2, box.y, { steps: 8 });
check('bubble hidden while dragging', !(await p.$eval('#bubble', e => e.classList.contains('show'))));
await p.mouse.up();
await p.waitForTimeout(400);
const bub = await p.$eval('#bubble', e => { const r = e.getBoundingClientRect(); return { show: e.classList.contains('show'), label: e.querySelector('.bubble-label').textContent, top: r.top, bottom: r.bottom }; });
check('bubble appears above the selection', bub.show && bub.label === '메모 추가' && bub.bottom <= box.y, JSON.stringify(bub));
await p.screenshot({ path: SP + '/tabs-bubble.png' });
await p.click('#bubble');
await p.waitForTimeout(150);
await p.keyboard.type('버블로 단 메모');
await p.waitForTimeout(100);
const mdA = await p.evaluate(() => __glossa.currentMarkdown());
check('bubble adds a comment', /\{==[^=]*의하도록==\}\{>>@나: 버블로 단 메모<<\}/.test(mdA), mdA.slice(0, 300));
check('bubble hides after use', !(await p.$eval('#bubble', e => e.classList.contains('show'))));

// 4. a selection over an existing comment offers a reply instead
await p.evaluate(() => { __glossa.editor.chain().focus().setTextSelection(1).run(); });
await p.waitForTimeout(100);
await p.mouse.move(box.x1 + 4, box.y); await p.mouse.down(); await p.mouse.move(box.x2 - 4, box.y, { steps: 4 }); await p.mouse.up();
await p.waitForTimeout(300);
check('bubble offers reply on commented text', await p.$eval('#bubble', e => e.classList.contains('show') && e.querySelector('.bubble-label').textContent === '메모에 답글'));

// 5. switching tabs swaps the document, its comments and its dirty state
await p.click('.tab:nth-of-type(2)');
await p.waitForTimeout(250);
info = await p.evaluate(() => ({
  cur: __glossa.cur.fileName, dirty: __glossa.dirty, cards: [...document.querySelectorAll('#margin .card')].map(c => c.querySelector('textarea.body').value),
  bubble: document.querySelector('#bubble').classList.contains('show'),
}));
check('tab B shows only its own comment', info.cur === 'b.md' && !info.dirty && info.cards.join() === '그대로' && !info.bubble, JSON.stringify(info));
const dots = await p.$$eval('.tab', ts => ts.map(t => t.classList.contains('dirty')));
check('dirty dot only on edited tab', dots.join() === 'true,false', dots.join());
await p.click('.tab:nth-of-type(1)');
await p.waitForTimeout(250);
const backA = await p.evaluate(() => [...document.querySelectorAll('#margin .card')].map(c => c.querySelector('textarea.body').value));
check('tab A keeps its comment after switching', backA.includes('버블로 단 메모'), backA.join('|'));

// 6. saving tab A writes only A; B's file is untouched
await p.keyboard.press('Control+s');
await p.waitForTimeout(200);
const files = await p.evaluate(() => ({ a: __fakeFS['/t/a.md'].content, b: __fakeFS['/t/b.md'].content }));
check('save writes the active tab only', files.a.includes('버블로 단 메모') && !files.b.includes('버블로'), '');

// 7. external change to the inactive tab reloads it quietly
await p.evaluate(() => { __fakeFS['/t/b.md'] = { content: '# 두 번째 문서\n\nClaude가 고쳤습니다. {>>@Claude: 반영했습니다<<}\n', mtime: 5 }; });
await p.waitForTimeout(1900);
await p.click('.tab:nth-of-type(2)');
await p.waitForTimeout(250);
const mdB = await p.evaluate(() => __glossa.currentMarkdown());
check('inactive tab reloaded after external change', mdB.includes('Claude가 고쳤습니다') && mdB.includes('{>>@Claude: 반영했습니다<<}'), mdB);

// 8. keyboard: Ctrl+T new tab, Ctrl+Tab cycles, Ctrl+W closes
await p.keyboard.press('Control+t');
await p.waitForTimeout(150);
info = await p.evaluate(() => ({ n: __glossa.tabs.length, cur: __glossa.cur.fileName }));
check('Ctrl+T opens a blank tab', info.n === 3 && info.cur === '새 문서.md', JSON.stringify(info));
await p.keyboard.press('Control+w');
await p.waitForTimeout(150);
info = await p.evaluate(() => ({ n: __glossa.tabs.length, cur: __glossa.cur.fileName }));
check('Ctrl+W closes it', info.n === 2 && info.cur === 'b.md', JSON.stringify(info));
await p.click('.tab:nth-of-type(2) .tab-x');
await p.waitForTimeout(150);
info = await p.evaluate(() => ({ n: __glossa.tabs.length, cur: __glossa.cur.fileName, threads: [...__glossa.threads.values()].flat().map(m => m.text) }));
check('close button closes tab and forgets its threads', info.n === 1 && info.cur === 'a.md' && !info.threads.includes('반영했습니다'), JSON.stringify(info));

// 9. Ctrl + mouse wheel zooms the text
const fs0 = await p.$eval('#zoomVal', e => +e.textContent);
await p.mouse.move(600, 400);
await p.keyboard.down('Control');
await p.mouse.wheel(0, -100); await p.waitForTimeout(50);
await p.mouse.wheel(0, -100); await p.waitForTimeout(50);
await p.keyboard.up('Control');
const fs1 = await p.$eval('#zoomVal', e => +e.textContent);
check('Ctrl+wheel up zooms in', fs1 === fs0 + 2, fs0 + '->' + fs1);
await p.keyboard.down('Control'); await p.mouse.wheel(0, 100); await p.keyboard.up('Control');
await p.waitForTimeout(50);
check('Ctrl+wheel down zooms out', (await p.$eval('#zoomVal', e => +e.textContent)) === fs0 + 1);

// 10. the page never scrolls under the top band
const geo = await p.evaluate(() => ({ band: document.querySelector('#top').getBoundingClientRect().bottom, scroller: document.querySelector('#scroller').getBoundingClientRect().top }));
check('scroll area starts below the top band', geo.scroller >= geo.band - 0.5, JSON.stringify(geo));

console.log('errors', errs);
if (errs.length) process.exitCode = 1;
await b.close(); await server.close();
