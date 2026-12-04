// Outline sidebar: headings listed, memo counts per section, click to jump, current section follows scrolling.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const SP = process.env.SP || 'tests/out'; fs.mkdirSync(SP, { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5197 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto('http://localhost:5197/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
const check = (name, ok, extra = '') => { if (!ok) process.exitCode = 1; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + extra)); };

const long = ['# 긴 문서', '', '머리말 문단입니다.', ''];
for (let i = 1; i <= 8; i++) {
  long.push(`## ${i}장 제목`, '');
  for (let j = 0; j < 6; j++) long.push(`${i}장의 ${j + 1}번째 문단입니다. ` + '내용을 채우는 문장입니다. '.repeat(8), '');
  if (i === 3) long.push('### 3.1 세부 항목', '', '세부 항목의 {==핵심 문장==}{>>@나: 확인 필요<<} 입니다. 그리고 {==두 번째==}{>>@나: 이것도<<}', '');
  if (i === 6) long.push('여섯째 장의 {==메모 문장==}{>>@나: 하나<<}', '');
}
await p.evaluate(c => { window.__fakeFS = { '/t/long.md': { content: c, mtime: 1 }, '/t/none.md': { content: '제목 없는 문서\n', mtime: 1 } }; }, long.join('\n'));
await p.evaluate(() => __glossa.openPath('/t/long.md'));
await p.waitForTimeout(400);

// 1. headings listed with indentation and memo counts
const items = await p.$$eval('#outlineList .ol-item', bs => bs.map(b => ({ t: b.querySelector('.ol-text').textContent, lv: b.style.getPropertyValue('--lv'), c: b.querySelector('.ol-count')?.textContent || '' })));
check('outline lists every heading', items.length === 10 && items[0].t === '긴 문서' && items[4].t === '3.1 세부 항목', JSON.stringify(items.map(i => i.t)));
check('outline indents by level', items[0].lv === '0' && items[1].lv === '1' && items[4].lv === '2');
check('memo count per section', items[4].c === '2' && items[7].c === '1' && items[3].c === '', JSON.stringify(items.map(i => i.c)));
check('outline visible by default', await p.$eval('#outline', e => getComputedStyle(e).display !== 'none'));
check('first section active at top', await p.$eval('#outlineList .ol-item.on .ol-text', e => e.textContent) === '긴 문서');

// 2. clicking an entry scrolls the page there and marks it active
await p.click('#outlineList .ol-item:nth-child(8)');
await p.waitForTimeout(900);
const jump = await p.evaluate(() => {
  const h = [...document.querySelectorAll('.ProseMirror h2')].find(x => x.textContent === '6장 제목');
  return { top: h.getBoundingClientRect().top - document.querySelector('#scroller').getBoundingClientRect().top, on: document.querySelector('#outlineList .ol-item.on .ol-text').textContent };
});
check('click jumps to the heading', jump.top > 0 && jump.top < 80 && jump.on === '6장 제목', JSON.stringify(jump));
await p.screenshot({ path: SP + '/outline.png' });

// 3. scrolling updates the active entry; the very end marks the last section
await p.evaluate(() => { const s = document.querySelector('#scroller'); s.style.scrollBehavior = 'auto'; s.scrollTop = s.scrollHeight; });
await p.waitForTimeout(200);
check('bottom of page marks last section', await p.$eval('#outlineList .ol-item.on .ol-text', e => e.textContent) === '8장 제목');

// 4. editing a heading updates the outline
await p.evaluate(() => {
  const ed = __glossa.editor; let at = -1;
  ed.state.doc.descendants((n, pos) => { if (at < 0 && n.type.name === 'heading' && n.textContent === '2장 제목') at = pos + 1 + 2; });
  ed.chain().setTextSelection(at).insertContent(' 수정됨').run();
});
await p.waitForTimeout(200);
check('outline follows edits', (await p.$$eval('#outlineList .ol-text', ts => ts.map(t => t.textContent))).includes('2장 수정됨 제목'));

// 5. toggle with the toolbar button and with Ctrl+\
await p.click('#btnOutline');
await p.waitForTimeout(150);
check('button hides outline', await p.$eval('#outline', e => getComputedStyle(e).display === 'none'));
await p.keyboard.press('Control+Backslash');
await p.waitForTimeout(150);
check('Ctrl+\\ shows it again', await p.$eval('#outline', e => getComputedStyle(e).display !== 'none'));

// 6. a document without headings explains itself; switching tabs swaps the outline
await p.evaluate(() => __glossa.openPath('/t/none.md'));
await p.waitForTimeout(250);
check('no-heading message', await p.$eval('#outlineList', e => e.textContent.includes('제목이 없는 문서')));
await p.evaluate(() => __glossa.switchTo(__glossa.tabs[0]));
await p.waitForTimeout(250);
check('outline follows tab switch', (await p.$$eval('#outlineList .ol-item', bs => bs.length)) === 10);

// 7. narrow window: outline floats over the page and closes after a jump
await p.setViewportSize({ width: 1100, height: 800 });
await p.waitForTimeout(250);
check('narrow: hidden until opened', await p.$eval('#outline', e => getComputedStyle(e).display === 'none'));
await p.click('#btnOutline');
await p.waitForTimeout(450);
const pos = await p.$eval('#outline', e => ({ d: getComputedStyle(e).position, top: e.getBoundingClientRect().top, band: document.querySelector('#top').getBoundingClientRect().bottom }));
check('narrow: floats below the top band', pos.d === 'fixed' && pos.top > pos.band, JSON.stringify(pos));
await p.screenshot({ path: SP + '/outline-narrow.png' });
await p.click('#outlineList .ol-item:nth-child(3)');
await p.waitForTimeout(200);
check('narrow: closes after jump', await p.$eval('#outline', e => getComputedStyle(e).display === 'none'));

console.log('errors', errs);
if (errs.length) process.exitCode = 1;
await b.close(); await server.close();
