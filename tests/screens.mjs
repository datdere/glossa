// Captures screenshots of the main states (for design review). Output: tests/out/*.png
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
fs.mkdirSync('tests/out', { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5196 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 920 }, deviceScaleFactor: 2 });
const errs = []; p.on('pageerror', e => errs.push(e.message));
await p.goto('http://localhost:5196/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
await p.evaluate(() => document.fonts.ready);
await p.waitForTimeout(900);
await p.screenshot({ path: 'tests/out/design-welcome.png' });
await p.evaluate(([c, d]) => { window.__fakeFS = {
  '/docs/개인정보 위탁 검토 메모.md': { content: c, mtime: 1 },
  '/docs/README 초안.md': { content: d, mtime: 1 },
  '/docs/회의록_1203.md': { content: '# 회의록\n\n- 결정 사항 정리\n', mtime: 1 },
}; }, [fs.readFileSync('tests/sample.md', 'utf8'), fs.readFileSync('tests/claude-style.md', 'utf8')]);
await p.evaluate(async () => { for (const f of ['/docs/개인정보 위탁 검토 메모.md', '/docs/README 초안.md', '/docs/회의록_1203.md']) await __glossa.openPath(f); });
await p.evaluate(() => { const t = __glossa.tabs[2]; t.editor.commands.insertContent('x'); });
await p.evaluate(() => __glossa.switchTo(__glossa.tabs[0]));
await p.waitForTimeout(1200);
await p.evaluate(() => {
  const ed = __glossa.editor; let from = -1; const t = '위탁자는 수탁자를 교육하고';
  ed.state.doc.descendants((n, pos) => { if (from < 0 && n.isText && n.text.includes(t)) from = pos + n.text.indexOf(t) + 3; });
  ed.chain().focus().setTextSelection(from).run();
});
await p.waitForTimeout(900);
await p.screenshot({ path: 'tests/out/design-document.png' });
await p.evaluate(() => {
  const ed = __glossa.editor; let from = -1; const t = '문서에 의하도록';
  ed.state.doc.descendants((n, pos) => { if (from < 0 && n.isText && n.text.includes(t)) from = pos + n.text.indexOf(t); });
  const a = ed.view.coordsAtPos(from), z = ed.view.coordsAtPos(from + t.length);
  window.__box = { x1: a.left + 1, x2: z.left - 1, y: (a.top + a.bottom) / 2 };
});
const box = await p.evaluate(() => __box);
await p.mouse.move(box.x1, box.y); await p.mouse.down(); await p.mouse.move(box.x2, box.y, { steps: 6 }); await p.mouse.up();
await p.waitForTimeout(700);
await p.screenshot({ path: 'tests/out/design-selection.png' });
await p.evaluate(() => { document.querySelector('#scroller').style.scrollBehavior = 'auto'; document.querySelector('#scroller').scrollTop = 420; });
await p.waitForTimeout(500);
await p.screenshot({ path: 'tests/out/design-scrolled.png' });
console.log('errors', errs);
await b.close(); await server.close();
