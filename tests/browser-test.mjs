import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const server = await createServer({ root: process.cwd(), server: { port: 5199 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 950 }, deviceScaleFactor: 1 });
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto('http://localhost:5199/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
const files = { '/t/sample.md': fs.readFileSync('tests/sample.md', 'utf8'), '/t/claude.md': fs.readFileSync('tests/claude-style.md', 'utf8') };
await p.evaluate(f => { window.__fakeFS = {}; for (const [k, v] of Object.entries(f)) window.__fakeFS[k] = { content: v, mtime: 1 }; }, files);
const out = {}; fs.mkdirSync('tests/out', { recursive: true });
for (const path of Object.keys(files)) {
  await p.evaluate(async path => { await __glossa.openPath(path); }, path);
  await p.waitForTimeout(200);
  out[path] = await p.evaluate(() => __glossa.currentMarkdown());
  fs.writeFileSync('tests/out/rt-' + path.split('/').pop(), out[path]);
}
let failed = 0;
for (const [path, src] of Object.entries(files)) {
  const ok = out[path] === src.replace(/\n$/, '');
  if (!ok) failed++;
  console.log((ok ? 'PASS ' : 'FAIL ') + 'round-trip ' + path);
}
console.log('errors', errs);
if (failed || errs.length) process.exitCode = 1;
await b.close(); await server.close();
