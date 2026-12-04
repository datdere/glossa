// Picture of the compare view for the README (docs/compare.png): v1 = the sample with memos,
// v2 = what Claude might have made of it.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const server = await createServer({ root: process.cwd(), server: { port: 5203 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 });
const p = await ctx.newPage();
const errs = []; p.on('pageerror', e => errs.push(e.message));
await p.goto('http://localhost:5203/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
const v1 = fs.readFileSync('tests/sample.md', 'utf8');
const v2 = v1
  .replace('{==이 과정에서 고객의 성명, 연락처, 상담 내용이 수탁자에게 제공된다.==}{>>@나: 주민등록번호도 제공되는지 사업부에 확인한 내용 반영해줘. 제공 안 됨.<<}',
    '이 과정에서 고객의 성명, 연락처, 상담 내용이 수탁자에게 제공되며, 주민등록번호는 제공되지 않는다(사업부 확인).')
  .replace('{==위탁자는 수탁자를 교육하고 감독하여야 한다.==}{>>@나: 이 의무의 구체적 내용(점검 주기 등)이 법에 정해져 있는지?<<}',
    '{==위탁자는 수탁자를 교육하고 감독하여야 한다.==}{>>@나: 이 의무의 구체적 내용(점검 주기 등)이 법에 정해져 있는지?<<}{>>@Claude: 법은 점검 주기를 정하지 않습니다. 내부 정책으로 정할 사항입니다.<<}')
  .replace('위탁계약서에 법정 기재사항이 모두 포함되어 있으므로 큰 문제는 없다고 판단된다.{>>@나: 결론이 너무 단정적임. 리스크 요인을 2~3개 정도 짚고 결론을 내는 구조로 바꿔줘.<<}',
    '다음 사항을 보완하면 위탁을 진행해도 무리가 없다고 판단된다.\n\n- 재위탁 시 사전 동의 절차가 계약서에 없다.\n- 상담 녹취의 보관 기간이 정해져 있지 않다.');
await p.evaluate(({ a, c }) => { window.__fakeFS = { '/d/검토메모_v1.md': { content: a, mtime: 1 }, '/d/검토메모_v2.md': { content: c, mtime: 1 } }; }, { a: v1, c: v2 });
await p.evaluate(async () => { await __glossa.openPath('/d/검토메모_v2.md'); await __glossa.compareWith('/d/검토메모_v1.md'); });
await p.waitForTimeout(3200); // toast gone
await p.hover('.ProseMirror .gl-ins');
await p.waitForTimeout(400);
await p.screenshot({ path: 'docs/compare.png' });

// the same document in a second window, opened at another section
await p.mouse.move(5, 500);
const [pop] = await Promise.all([p.context().waitForEvent('page'), p.evaluate(() => { __glossa.openWindow(); })]);
await pop.setViewportSize({ width: 1280, height: 800 });
await pop.waitForSelector('.ProseMirror');
await pop.evaluate(() => document.fonts.ready);
await pop.waitForTimeout(500);
await pop.click('.ol-item >> nth=3');
await pop.waitForTimeout(900);
await pop.screenshot({ path: 'docs/sidewindow.png' });
console.log('errors', errs);
await b.close(); await server.close();
