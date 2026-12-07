// Dragging tabs: reorder in the strip, tear off into a new window, move to another window.
// Each Playwright page stands in for one app window; Node plays the app's part between them
// (shared parcels, events, which window is under the mouse).
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const SP = process.env.SP || 'tests/out'; fs.mkdirSync(SP, { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5199 }, logLevel: 'error' });
await server.listen();
const URL = 'http://localhost:5199/';
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
const errs = [];
const check = (name, ok, extra = '') => { if (!ok) process.exitCode = 1; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + extra)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const FS = {
  '/t/a.md': { content: '# 가\n\n가 문서입니다.\n', mtime: 1 },
  '/t/b.md': { content: '# 나\n\n나 문서입니다. {==메모 단 곳==}{>>@나: 옮겨도 남아야 함<<}\n', mtime: 1 },
  '/t/c.md': { content: '# 다\n\n다 문서입니다.\n', mtime: 1 },
  '/t/d.md': { content: '# 라\n\n라 문서입니다.\n', mtime: 1 },
};
const pages = {}, parcels = new Map();
let parcelSeq = 0, winSeq = 1, hit = null, deaf = false;
async function openWin(label, boot = null) {
  const p = await ctx.newPage();
  p.on('pageerror', e => errs.push(label + ': ' + e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(label + ': ' + m.text()); });
  p.on('dialog', d => d.accept());
  pages[label] = p;
  await p.exposeFunction('__relay', async (op, a, b2, c) => {
    if (op === 'open') { const l = 'glossa-' + ++winSeq; openWin(l, a); return l; }
    if (op === 'at') return hit;
    if (op === 'emit') { if (!deaf && pages[a]) pages[a].evaluate(([e, pl]) => window.__fakeDeliver(e, pl), [b2, c]).catch(() => {}); return null; }
    if (op === 'owner') {
      for (const [l, pg] of Object.entries(pages)) if (l !== label && await pg.evaluate(path => window.__glossa && __glossa.tabs.some(t => t.filePath === path), a).catch(() => false)) return l;
      return null;
    }
    if (op === 'put') { parcels.set(++parcelSeq, a); return parcelSeq; }
    if (op === 'take') { const d = parcels.get(a); parcels.delete(a); return d ?? null; }
  });
  await p.addInitScript(([label, boot, fsData]) => {
    window.__fakeFS = JSON.parse(JSON.stringify(fsData));
    const r = (...a) => window.__relay(...a);
    window.__fakeWindows = { label, boot, open: bt => r('open', bt), at: () => r('at'), emit: (l, e, pl) => r('emit', l, e, pl), owner: path => r('owner', path), put: d => r('put', d), take: id => r('take', id) };
  }, [label, boot, FS]);
  await p.goto(URL);
  await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
  return p;
}
const names = p => p.evaluate(() => __glossa.tabs.map(t => t.fileName));
const tabBox = (p, i) => p.locator('.tab').nth(i).boundingBox();
async function drag(p, from, path, { up = true } = {}) {
  await p.mouse.move(from.x, from.y); await p.mouse.down();
  for (const pt of path) await p.mouse.move(pt.x, pt.y, { steps: 6 });
  if (up) await p.mouse.up();
}
const mid = r => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 });

const A = await openWin('main');
for (const f of ['/t/a.md', '/t/b.md', '/t/c.md']) await A.evaluate(f => __glossa.openPath(f), f);
check('three tabs to start', (await names(A)).join() === 'a.md,b.md,c.md', (await names(A)).join());

// 1. reorder: c dragged before a; the click that ends a drag does not count as a click
const ra = await tabBox(A, 0), rc = await tabBox(A, 2);
await A.evaluate(() => __glossa.switchTo(__glossa.tabs[1]));
await drag(A, mid(rc), [{ x: rc.x - 40, y: rc.y + 20 }, { x: ra.x + 10, y: ra.y + 16 }], { up: false });
const during = await A.evaluate(() => ({ mark: document.querySelector('#tabMark').classList.contains('show'), ghost: document.querySelector('#tabGhost').classList.contains('show'), lifted: document.querySelector('.tab.lifted .tab-name')?.textContent }));
check('while dragging: marker, chip, lifted tab', during.mark && during.ghost && during.lifted === 'c', JSON.stringify(during));
await A.screenshot({ path: SP + '/tabdrag-reorder.png' });
await A.mouse.up();
await sleep(400);
let st = await A.evaluate(() => ({ names: __glossa.tabs.map(t => t.fileName), cur: __glossa.cur.fileName, files: JSON.parse(localStorage.getItem('glossa.session')).windows[0].files }));
check('reordered by dragging', st.names.join() === 'c.md,a.md,b.md', st.names.join());
check('drag did not switch tabs', st.cur === 'b.md', st.cur);
check('session keeps the new order', st.files.join() === '/t/c.md,/t/a.md,/t/b.md', st.files.join());
const clean = await A.evaluate(() => ({ mark: document.querySelector('#tabMark').classList.contains('show'), ghost: document.querySelector('#tabGhost').classList.contains('show'), dragging: document.body.classList.contains('tab-dragging') }));
check('marker and chip gone after drop', !clean.mark && !clean.ghost && !clean.dragging, JSON.stringify(clean));

// 2. a small wiggle is still a click
const r0 = await tabBox(A, 0);
await drag(A, mid(r0), [{ x: mid(r0).x + 3, y: mid(r0).y + 1 }]);
await sleep(200);
check('tiny move still selects the tab', (await A.evaluate(() => __glossa.cur.fileName)) === 'c.md');

// 3. Escape cancels a drag
const r1 = await tabBox(A, 1);
await drag(A, mid(r1), [{ x: 700, y: 500 }], { up: false });
await A.keyboard.press('Escape');
await A.mouse.up();
await sleep(300);
check('Escape cancels', (await names(A)).join() === 'c.md,a.md,b.md' && Object.keys(pages).length === 1);

// 4. tear off: b (edited, unsaved, with a memo) pulled down into the page opens in a new window
await A.evaluate(() => { __glossa.switchTo(__glossa.tabs[2]); __glossa.editor.commands.insertContentAt(3, '고친 '); });
const rb = await tabBox(A, 2);
await drag(A, mid(rb), [{ x: rb.x + 60, y: 300 }, { x: 640, y: 520 }], { up: false });
const hint = await A.$eval('#tabGhost .tg-hint', e => e.textContent);
check('chip says it opens a new window', hint.includes('새 창'), hint);
await A.screenshot({ path: SP + '/tabdrag-tearoff.png' });
await A.mouse.up();
for (let i = 0; i < 60 && !pages['glossa-2']; i++) await sleep(100);
const B = pages['glossa-2'];
check('a new window opened', !!B);
for (let i = 0; i < 60 && (await names(A)).includes('b.md'); i++) await sleep(100);
st = await B.evaluate(() => ({ names: __glossa.tabs.map(t => t.fileName), dirty: __glossa.dirty, md: __glossa.currentMarkdown(), cards: document.querySelectorAll('#margin .card').length, editable: __glossa.editor.isEditable }));
check('the tab arrived, alone, in the new window', st.names.join() === 'b.md', st.names.join());
check('unsaved edits and memo came along', st.dirty && st.md.includes('고친') && st.md.includes('{>>@나: 옮겨도 남아야 함<<}') && st.cards === 1, JSON.stringify(st));
check('it left the first window', (await names(A)).join() === 'c.md,a.md', (await names(A)).join());
check('parcel used up', parcels.size === 0);

// 5. into another window: a from A dropped on B's tab strip, before b
const ba = await tabBox(A, 1);
const bb = await tabBox(B, 0);
await drag(A, mid(ba), [{ x: 640, y: 400 }, { x: 1250, y: 400 }], { up: false });
hit = { label: 'glossa-2', x: bb.x + 8, y: bb.y + 10 };
await A.mouse.move(1340, 120, { steps: 4 }); // outside the window
for (let i = 0; i < 30 && !(await B.evaluate(() => document.body.classList.contains('tab-drop'))); i++) await sleep(50);
const shown = await B.evaluate(() => ({ drop: document.body.classList.contains('tab-drop'), mark: document.querySelector('#tabMark').classList.contains('show') }));
check('the window below shows where the tab would land', shown.drop && shown.mark, JSON.stringify(shown));
check('chip says it moves to that window', (await A.$eval('#tabGhost .tg-hint', e => e.textContent)).includes('그 창'));
await B.screenshot({ path: SP + '/tabdrag-target.png' });
await A.mouse.up();
for (let i = 0; i < 60 && (await names(A)).includes('a.md'); i++) await sleep(100);
check('moved into the other window, at the drop point', (await names(B)).join() === 'a.md,b.md', (await names(B)).join());
check('and out of the first', (await names(A)).join() === 'c.md', (await names(A)).join());
await sleep(200);
check('drop highlight cleared', !(await B.evaluate(() => document.body.classList.contains('tab-drop'))));
check('moved tab is the one on screen there', (await B.evaluate(() => __glossa.cur.fileName)) === 'a.md');
hit = null;

// 6. a window with one tab: pulling it off does nothing
const rc2 = await tabBox(A, 0);
await drag(A, mid(rc2), [{ x: 640, y: 500 }], { up: false });
check('lone tab: chip explains', (await A.$eval('#tabGhost .tg-hint', e => e.textContent)).includes('하나뿐'));
await A.mouse.up(); await sleep(300);
check('lone tab stays', (await names(A)).join() === 'c.md' && Object.keys(pages).length === 2);

// 7. a file open in the other window is shown there, not opened twice
await A.evaluate(() => __glossa.openPath('/t/a.md'));
await sleep(300);
check('opening a file another window has does not duplicate it', (await names(A)).join() === 'c.md');
check('that window shows it', (await B.evaluate(() => __glossa.cur.fileName)) === 'a.md');
await B.evaluate(() => __glossa.switchTo(__glossa.tabs[1]));
await A.evaluate(() => __glossa.openPath('/t/a.md'));
await sleep(300);
check('...switching to its tab', (await B.evaluate(() => __glossa.cur.fileName)) === 'a.md');

// 8. no answer from the other window: the tab stays, editable (a copy kept beats a lost document)
await A.evaluate(() => __glossa.openPath('/t/d.md'));
deaf = true;
const t0 = Date.now();
const ok = await A.evaluate(() => __glossa.sendTab(__glossa.cur, { label: 'glossa-2', x: 10, y: 10 }));
deaf = false;
st = await A.evaluate(() => ({ names: __glossa.tabs.map(t => t.fileName), editable: __glossa.editor.isEditable, toast: document.querySelector('#toast').textContent }));
check('unanswered move keeps the tab', !ok && st.names.join() === 'c.md,d.md' && st.editable, JSON.stringify(st));
check('unanswered parcel taken back', parcels.size === 0 && Date.now() - t0 < 9000);
check('B did not get it', !(await names(B)).includes('d.md'));

// 9. export/import keep file details (line endings, BOM, comparison)
const round = await A.evaluate(() => {
  const g = __glossa, t = g.cur;
  Object.assign(t, { eol: '\r\n', bom: '﻿', trailingNL: false });
  t.compare = { basePath: '/t/c.md', baseName: 'c.md', md: '# 다\n', on: false };
  const s = g.exportTab(t);
  g.closeTab(t, { moved: true });
  const n = g.importTab({ ...s, filePath: '/t/d.md' }, 0);
  return { eol: n.eol, bom: n.bom, trailingNL: n.trailingNL, cmp: n.compare && n.compare.baseName + ':' + n.compare.on, first: g.tabs[0] === n };
});
check('line endings, BOM and comparison travel with the tab', round.eol === '\r\n' && round.bom === '﻿' && round.trailingNL === false && round.cmp === 'c.md:false' && round.first, JSON.stringify(round));

check('no page errors', errs.length === 0, errs.join(' | '));
await b.close(); await server.close();
