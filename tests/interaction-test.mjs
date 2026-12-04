import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const SP = process.env.SP || 'tests/out'; fs.mkdirSync(SP, { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5198 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 2 });
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto('http://localhost:5198/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
await p.evaluate(c => { window.__fakeFS = { '/t/a.md': { content: c, mtime: 1 } }; }, fs.readFileSync('tests/sample.md', 'utf8'));
await p.evaluate(() => __glossa.openPath('/t/a.md'));
await p.waitForTimeout(300);
const check = (name, ok) => { if (!ok) process.exitCode = 1; console.log((ok ? 'PASS ' : 'FAIL ') + name); };
const md = () => p.evaluate(() => __glossa.currentMarkdown());

// 1. select a phrase by text search and add a comment with the keyboard
async function selectText(t) {
  await p.evaluate(t => {
    const ed = __glossa.editor; let from = -1;
    ed.state.doc.descendants((n, pos) => { if (from < 0 && n.isText && n.text.includes(t)) from = pos + n.text.indexOf(t); });
    ed.chain().focus().setTextSelection({ from, to: from + t.length }).run();
  }, t);
  await p.waitForTimeout(80);
}
await selectText('문서에 의하도록');
await p.keyboard.press('Control+Alt+KeyM');
await p.waitForTimeout(100);
await p.keyboard.type('법 조문 번호 확인');
await p.waitForTimeout(100);
await p.screenshot({ path: SP + '/glossa-1.png' });
check('new comment serialized', (await md()).includes('{==문서에 의하도록==}{>>@나: 법 조문 번호 확인<<}'));

// 2. reply
await p.keyboard.press('Tab');
await p.keyboard.type('추가 답글');
await p.keyboard.press('Enter');
await p.waitForTimeout(200);
check('reply serialized', (await md()).includes('{>>@나: 법 조문 번호 확인<<}{>>@나: 추가 답글<<}'));

// 3. type inside commented text -> range grows
await p.evaluate(() => {
  const ed = __glossa.editor; let from = -1;
  ed.state.doc.descendants((n, pos) => { if (from < 0 && n.isText && n.text.includes('의하도록')) from = pos + n.text.indexOf('의하도록'); });
  ed.chain().focus().setTextSelection(from).run();
});
await p.waitForTimeout(100);
await p.keyboard.type('반드시 ');
check('typing inside keeps range', (await md()).includes('{==문서에 반드시 의하도록==}'));

// 4. delete commented text -> becomes a pin; undo -> back
await selectText('문서에 반드시 의하도록');
await p.keyboard.press('Backspace');
await p.waitForTimeout(50);
let m4 = await md();
check('deleted text becomes point comment', !m4.includes('{==문서에') && m4.includes('경우 {>>@나: 법 조문 번호 확인<<}{>>@나: 추가 답글<<}'));
await p.keyboard.press('Control+z');
await p.waitForTimeout(50);
m4 = await md();
check('undo restores range, no duplicate', /\{==문서에 (반드시 )?의하도록==\}\{>>@나: 법 조문 번호 확인<<\}/.test(m4) && (m4.match(/법 조문 번호 확인/g) || []).length === 1);

// 5. comment with no selection -> whole paragraph; overlapping -> no new comment
await selectText('당사는 고객');
await p.evaluate(() => { const ed = __glossa.editor; ed.commands.setTextSelection(ed.state.selection.from); });
const before = await p.evaluate(() => __glossa.threads.size);
await p.evaluate(() => __glossa.addComment());
check('overlap refused', (await p.evaluate(() => __glossa.threads.size)) === before);
await selectText('위탁계약서에 법정');
await p.evaluate(() => { const ed = __glossa.editor; ed.commands.setTextSelection(ed.state.selection.from); __glossa.addComment(); });
await p.keyboard.type('문단 전체 코멘트');
await p.waitForTimeout(50);
check('paragraph comment', (await md()).includes('{==위탁계약서에 법정 기재사항이 모두 포함되어 있으므로 큰 문제는 없다고 판단된다.==}{>>@나: 문단 전체 코멘트<<} {>>@나: 결론이 너무'));

// 6. resolve
await p.evaluate(() => { const cid = [...__glossa.threads].find(([, v]) => v[0].text === '문단 전체 코멘트')[0]; __glossa.removeThread(cid); });
check('resolve removes markers', !(await md()).includes('문단 전체 코멘트'));

// 7. empty new comment disappears on blur
await selectText('관련 법령');
await p.evaluate(() => __glossa.addComment());
await p.waitForTimeout(100);
await p.click('.ProseMirror h1');
await p.waitForTimeout(400);
check('empty comment discarded', !(await md()).includes('{==관련 법령'));

// 8. save writes file with trailing newline; external change reloads
await p.evaluate(() => __glossa.save());
const saved = await p.evaluate(() => window.__fakeFS['/t/a.md'].content);
check('saved to file', saved.endsWith('\n') && /\{==문서에 (반드시 )?의하도록==\}/.test(saved));
await p.evaluate(() => { const f = window.__fakeFS['/t/a.md']; f.content = f.content.replace('{==연 1회 수탁자 점검==}', '연 1회 수탁자 점검{>>@Claude: 외부 수정 테스트<<}'); f.mtime = Date.now(); });
await p.waitForTimeout(2200);
check('external change reloaded', (await md()).includes('외부 수정 테스트') && !(await p.evaluate(() => __glossa.dirty)));

// 9. source mode round trip
await p.evaluate(() => __glossa.setSourceMode(true));
const src = await p.evaluate(() => document.querySelector('#source').value);
await p.evaluate(() => __glossa.setSourceMode(false));
check('source mode', src.includes('{>>@Claude: 외부 수정 테스트<<}') && (await md()) === src);

await selectText('위탁자는 수탁자를');
await p.waitForTimeout(300);
await p.screenshot({ path: SP + '/glossa-2.png' });
console.log('errors', errs);
await b.close(); await server.close();
