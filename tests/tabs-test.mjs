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

// 11. only the 3 most recent tabs keep a live editor; older ones sleep and wake intact
await p.setViewportSize({ width: 1440, height: 900 });
await p.evaluate(() => { for (let i = 1; i <= 5; i++) __fakeFS[`/t/s${i}.md`] = { content: `# 문서 ${i}\n\n본문 ${i}입니다. {==표시 ${i}==}{>>@나: 메모 ${i}<<}\n`, mtime: 1 }; });
await p.evaluate(async () => { await __glossa.openPath('/t/s1.md'); });
// unsaved edit + new memo in s1, then move on to four other files
await p.evaluate(() => {
  const ed = __glossa.editor; let at = -1;
  ed.state.doc.descendants((n, pos) => { if (at < 0 && n.isText && n.text.includes('본문 1')) at = pos + n.text.indexOf('본문 1') + 4; });
  ed.chain().focus().setTextSelection(at).insertContent(' 고친').run();
});
await p.evaluate(async () => { for (let i = 2; i <= 5; i++) await __glossa.openPath(`/t/s${i}.md`); });
await p.waitForTimeout(150);
let sl = await p.evaluate(() => ({ live: __glossa.tabs.filter(t => t.editor).length, n: __glossa.tabs.length, s1: (t => ({ asleep: !t.editor, dirty: t.dirty }))(__glossa.tabs.find(t => t.fileName === 's1.md')) }));
check('only 3 live editors', sl.live === 3 && sl.n === 6, JSON.stringify(sl));
check('old tab sleeps but stays unsaved', sl.s1.asleep && sl.s1.dirty, JSON.stringify(sl.s1));
const tabCounts = await p.$$eval('.tab', ts => ts.map(t => t.querySelector('.tab-count')?.textContent || ''));
check('sleeping tabs still show memo counts', tabCounts.slice(2).every(c => c === '1'), tabCounts.join());
// external change to a sleeping, saved tab
await p.evaluate(() => { __fakeFS['/t/s2.md'] = { content: '# 문서 2\n\nClaude가 바꿈 {>>@Claude: 끝<<}\n', mtime: 9 }; });
await p.waitForTimeout(1900);
check('sleeping tab reloads and sleeps again', await p.evaluate(() => { const t = __glossa.tabs.find(t => t.fileName === 's2.md'); return !t.editor && t.md.includes('Claude가 바꿈'); }));
await p.evaluate(() => __glossa.switchTo(__glossa.tabs.find(t => t.fileName === 's1.md')));
await p.waitForTimeout(200);
const woke = await p.evaluate(() => ({ md: __glossa.currentMarkdown(), dirty: __glossa.dirty, cards: document.querySelectorAll('#margin .card').length, live: __glossa.tabs.filter(t => t.editor).length }));
check('woken tab has its edit and memo', woke.md.includes('본문 1 고친입니다.') && woke.md.includes('{==표시 1==}{>>@나: 메모 1<<}') && woke.cards === 1, woke.md);
check('woken tab is still unsaved, live count stays 3', woke.dirty && woke.live === 3, JSON.stringify(woke));
await p.keyboard.press('Control+s');
await p.waitForTimeout(200);
check('woken tab saves correctly', await p.evaluate(() => __fakeFS['/t/s1.md'].content.includes('본문 1 고친입니다.')));

// 12. restarting restores the session: tabs in order, scroll positions, only the active one gets an editor
const fsNow = await p.evaluate(() => {
  const long = '# 긴 문서\n\n' + Array.from({ length: 80 }, (_, i) => `${i + 1}번째 문단입니다. 내용을 채우는 문장입니다.`).join('\n\n') + '\n';
  __fakeFS['/t/s3.md'] = { content: long.replace('# 긴 문서', '# 문서 3\n\n{==표시 3==}{>>@나: 메모 3<<}'), mtime: 1 };
  return __fakeFS;
});
const session = { files: ['/t/s1.md', '//nas/offline/hang.md', '/t/s2.md', '/t/s3.md', '/t/s4.md', '/t/gone.md'], active: '/t/s3.md', scroll: { '/t/s3.md': 900 } };
await p.addInitScript(([f, sess]) => {
  window.__fakeFS = f;
  window.__fakeHang = ['//nas/offline/hang.md'];
  if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('glossa.session', JSON.stringify(sess)); }
}, [fsNow, session]);
const tReload = Date.now();
await p.reload();
await p.waitForFunction(() => window.__glossa && __glossa.tabs.length === 4 && __glossa.cur.fileName === 's3.md', null, { timeout: 9000 }).catch(() => {});
const restoreMs = Date.now() - tReload;
const skipToast = await p.$eval('#toast', e => e.classList.contains('show') ? e.textContent : '');
await p.waitForTimeout(500);
const rs = await p.evaluate(() => ({ names: __glossa.tabs.map(t => t.fileName), cur: __glossa.cur.fileName, live: __glossa.tabs.filter(t => t.editor).map(t => t.fileName), counts: [...document.querySelectorAll('.tab .tab-count')].map(c => c.textContent), top: document.querySelector('#scroller').scrollTop }));
check('session restored in order, missing file skipped, blank start tab dropped', rs.names.join() === 's1.md,s2.md,s3.md,s4.md' && rs.cur === 's3.md', JSON.stringify(rs));
check('restore builds only the active editor', rs.live.join() === 's3.md', JSON.stringify(rs.live));
check('restored tabs show memo counts', rs.counts.join() === '1,1,1,1', JSON.stringify(rs.counts));
check('scroll position restored', Math.abs(rs.top - 900) < 2, rs.top);
check('a file that never answers is skipped after ~5 s', restoreMs < 7500 && skipToast.includes('hang.md'), restoreMs + 'ms ' + skipToast);

// 13. the record follows changes: switch tab and scroll, then read it back
await p.click('.tab:nth-of-type(1)');
await p.waitForTimeout(500);
const rec = await p.evaluate(() => JSON.parse(localStorage.getItem('glossa.session')).windows[0]);
check('session record follows tab switches', rec.active === '/t/s1.md' && rec.files.length === 4 && rec.scroll['/t/s3.md'] === 900, JSON.stringify(rec));

console.log('errors', errs);
if (errs.length) process.exitCode = 1;
await b.close(); await server.close();
