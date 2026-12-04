// Rough footprint numbers for the built app (dist/), in Chromium, which is also what WebView2 runs.
// Run: npx vite build && node tests/perf.mjs
// Measures startup time, bytes loaded, and memory with 8 large files open in tabs.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { execSync } from 'child_process';
import { preview } from 'vite';
const server = await preview({ root: process.cwd(), preview: { port: 5194 }, logLevel: 'error' });
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 } });
const p = await ctx.newPage();
let bytes = { js: 0, css: 0, font: 0 };
p.on('response', async r => {
  const u = r.url(), len = (await r.body().catch(() => Buffer.alloc(0))).length;
  if (/\.js(\?|$)/.test(u)) bytes.js += len; else if (/\.css(\?|$)/.test(u)) bytes.css += len; else if (/\.woff2?(\?|$)/.test(u)) bytes.font += len;
});
const cdp = await ctx.newCDPSession(p);
await cdp.send('Performance.enable');

const t0 = Date.now();
await p.goto('http://localhost:5194/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
await p.evaluate(() => document.fonts.ready);
const ready = Date.now() - t0;

// one large Claude-style document (about 60 KB) opened in 8 tabs
const base = fs.readFileSync('tests/claude-style.md', 'utf8') + '\n\n' + fs.readFileSync('tests/sample.md', 'utf8');
let big = '';
for (let i = 0; i < 12; i++) big += base.replace(/^# /m, `# ${i + 1}부 `) + '\n\n';
await p.evaluate(big => {
  window.__fakeFS = {};
  for (let i = 1; i <= 8; i++) window.__fakeFS[`/perf/doc${i}.md`] = { content: big, mtime: 1 };
}, big);
const t1 = Date.now();
await p.evaluate(async () => { for (let i = 1; i <= 8; i++) await __glossa.openPath(`/perf/doc${i}.md`); });
const openAll = Date.now() - t1;
await p.waitForTimeout(500);
// switch through every tab once, as a user would
const t2 = Date.now();
await p.evaluate(async () => { for (const t of [...__glossa.tabs]) { __glossa.switchTo(t); await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))); } });
const switchAll = Date.now() - t2;
await p.waitForTimeout(500);
await cdp.send('HeapProfiler.collectGarbage');
await p.waitForTimeout(300);
const m = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map(x => [x.name, x.value]));
const live = await p.evaluate(() => __glossa.tabs.filter(t => t.editor).length);
// memory: PSS (shared pages split between processes) from /proc, total and for the page's renderer
let pss = 0, renderer = 0;
try {
  const rows = execSync('ps -eo pid=,ppid=').toString().trim().split('\n').map(l => l.trim().split(/\s+/).map(Number));
  const keep = new Set([process.pid]);
  for (let grew = true; grew;) { grew = false; for (const [pid, pp] of rows) if (keep.has(pp) && !keep.has(pid)) { keep.add(pid); grew = true; } }
  keep.delete(process.pid);
  for (const pid of keep) {
    let cmd = '', kbPss = 0;
    try { cmd = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8'); kbPss = +(/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')) || [0, 0])[1]; } catch {}
    pss += kbPss;
    if (cmd.includes('--type=renderer') && kbPss > renderer) renderer = kbPss;
  }
} catch (e) { console.log('memory read failed', e.message); }
const kb = n => Math.round(n / 1024) + ' KB', mb = n => (n / 1048576).toFixed(1) + ' MB';
const out = {
  'startup to ready': ready + ' ms',
  'loaded JS / CSS / fonts': `${kb(bytes.js)} / ${kb(bytes.css)} / ${kb(bytes.font)}`,
  'document size': kb(Buffer.byteLength(big)),
  'open 8 tabs': openAll + ' ms',
  'switch through 8 tabs': switchAll + ' ms',
  'live editors': live + ' of 8',
  'JS heap used': mb(m.JSHeapUsedSize),
  'DOM nodes': m.Nodes,
  'page process memory (PSS)': mb(renderer * 1024),
  'all browser processes (PSS)': mb(pss * 1024),
};
console.table(out);
if (process.env.PERF_OUT) fs.writeFileSync(process.env.PERF_OUT, JSON.stringify(out, null, 1));
await b.close(); server.httpServer.close();
