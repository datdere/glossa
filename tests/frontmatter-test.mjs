// Front matter: shown in a box apart from the text, and kept exactly as written through every way a document is saved or moved.
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const SP = process.env.SP || 'tests/out'; fs.mkdirSync(SP, { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5194 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
await p.goto('http://localhost:5194/');
await p.waitForFunction(() => window.__glossa && window.__glossa.editor);
const check = (name, ok, extra = '') => { if (!ok) process.exitCode = 1; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + extra)); };

const front = '---\nname: client-meeting-prep\ndescription: 미팅 준비 → "/client-meeting-prep"을 요청할 때.  \n  둘째 줄 <작업> [a](b) *x*\nallowed-tools:\n  - Read\n\n  - Bash\n---\n';
const skill = front + '\n# 제목\n\n본문 문단입니다.\n\n## 0. 범위\n\n내용\n';
const files = {
  '/t/skill.md': skill,
  '/t/crlf.md': '\ufeff' + skill.replace(/\n/g, '\r\n'),
  '/t/only.md': '---\ntitle: x\n---',
  '/t/dots.md': '---\n# 주석\n"title": x\n...\n본문\n',
  '/t/rule.md': '---\n\n참고: 가로줄로 시작하는 문서\n\n---\n\n끝\n',
  '/t/open.md': '---\n\nname: 닫는 줄이 없음\n',
  '/t/old.md': skill.replace('미팅 준비', '예전 설명'),
  '/t/plain.md': skill.slice(front.length + 1),
};
await p.evaluate(f => { window.__fakeFS = {}; for (const [k, v] of Object.entries(f)) window.__fakeFS[k] = { content: v, mtime: 1 }; }, files);
const open = async path => { await p.evaluate(x => __glossa.openPath(x), path); await p.waitForTimeout(150); };
const text = () => p.evaluate(() => __glossa.editor.state.doc.textContent);
const md = () => p.evaluate(() => __glossa.currentMarkdown());
const disk = path => p.evaluate(x => window.__fakeFS[x].content, path);
const type = s => p.evaluate(t => __glossa.editor.commands.insertContentAt(1, t), s);

// 1. not shown in the page or the outline
await open('/t/skill.md');
await p.waitForTimeout(300);
check('front matter is not in the text', (await text()).startsWith('제목') && !await p.$('.ProseMirror hr'), await text());
const box = () => p.$$eval('.tab-editor:not([hidden]) .gl-front', bs => bs.map(b => b.textContent).join('|'));
check('front matter is in the box as written, without the rules', await box() === front.split('\n').slice(1, -2).join('\n'), await box());
const size = await p.evaluate(() => { const b = document.querySelector('.gl-front'), h = document.querySelector('.ProseMirror h1'); return { fs: parseFloat(getComputedStyle(b).fontSize), above: b.getBoundingClientRect().bottom <= h.getBoundingClientRect().top, gap: b.getBoundingClientRect().top - document.querySelector('#paper').getBoundingClientRect().top, left: b.getBoundingClientRect().left - h.getBoundingClientRect().left }; });
check('the box is small print above the text, in line with it', size.fs < 16 && size.above && size.gap > 30 && Math.abs(size.left) < 1, JSON.stringify(size));
const outline = await p.$$eval('#outlineList .ol-text', ts => ts.map(t => t.textContent));
check('front matter is not in the outline', outline.join('|') === '제목|0. 범위', outline.join('|'));
check('opening does not mark the file as changed', !await p.evaluate(() => __glossa.dirty));
await p.screenshot({ path: SP + '/frontmatter.png' });

// 2. saving keeps it to the letter
await type('새 ');
await p.evaluate(() => __glossa.save());
check('saving keeps front matter', await disk('/t/skill.md') === skill.replace('# 제목', '# 새 제목'), await disk('/t/skill.md'));
await open('/t/crlf.md');
await p.evaluate(() => __glossa.save());
check('CRLF and BOM kept', await disk('/t/crlf.md') === files['/t/crlf.md']);

// 3. the Markdown view shows it and can change it
await p.evaluate(() => __glossa.setSourceMode(true));
check('Markdown view shows front matter', (await p.inputValue('#source')).startsWith(front));
await p.fill('#source', (await p.inputValue('#source')).replace('name: client-meeting-prep', 'name: renamed'));
await p.evaluate(() => __glossa.setSourceMode(false));
check('front matter edited in the Markdown view', (await box()).startsWith('name: renamed\n') && (await md()).startsWith('---\nname: renamed\n') && (await text()).startsWith('제목'));

// 4. edge cases
await open('/t/only.md');
check('a file with front matter only', await text() === '' && await md() === files['/t/only.md'], await md());
await type('본문');
check('writing under front matter that ends the file', await md() === '---\ntitle: x\n---\n\n본문', await md());
await open('/t/dots.md');
check('closed with dots, comment and quoted key', await text() === '본문' && await md() === files['/t/dots.md'].trimEnd(), await md());
await open('/t/rule.md');
check('a document starting with a rule is not front matter', (await text()).startsWith('참고') && await md() === files['/t/rule.md'].trimEnd(), await md());
await open('/t/open.md');
check('no closing line: shown as text', !await box() && (await text()).includes('닫는 줄이 없음'));

// 5. sleeping tabs and tabs sent to another window
const slept = await p.evaluate(() => { const t = __glossa.tabs.find(t => t.filePath === '/t/skill.md'); return { asleep: !t.editor, md: __glossa.currentMarkdown(t) }; });
check('a sleeping tab keeps it', slept.asleep && slept.md.startsWith(front), JSON.stringify(slept));
await open('/t/skill.md');
check('and is still hidden on waking', (await text()).startsWith('새 제목') && (await md()).startsWith(front));
const moved = await p.evaluate(() => { const s = __glossa.exportTab(__glossa.cur); s.filePath = '/t/moved.md'; __glossa.importTab(s); return [__glossa.currentMarkdown(), __glossa.editor.state.doc.textContent]; });
check('a moved tab keeps it', moved[0].startsWith(front) && moved[1].startsWith('새 제목'));

// 6. comparing: only the text is compared, a difference in front matter is told
await open('/t/plain.md');
const cmp = async path => { await p.evaluate(x => __glossa.compareWith(x), path); return p.evaluate(() => [__glossa.currentChanges().length, document.querySelector('#toast').textContent]); };
let r = await cmp('/t/old.md');
check('compare ignores front matter but tells', r[0] === 0 && r[1].includes('front matter'), JSON.stringify(r));

// 7. a second window on the document shows the box too, and follows changes to it
await open('/t/old.md');
const [pop] = await Promise.all([p.waitForEvent('popup'), p.evaluate(() => { __glossa.openWindow(); })]);
pop.on('pageerror', e => errs.push('popup: ' + e.message));
await pop.waitForSelector('.ProseMirror');
await pop.waitForTimeout(300);
const popBox = () => pop.$$eval('.gl-front', bs => bs.map(b => b.textContent).join('|'));
check('side window shows the box', (await popBox()).includes('예전 설명'), await popBox());
await p.evaluate(() => __glossa.setSourceMode(true));
await p.fill('#source', (await p.inputValue('#source')).replace('예전 설명', '고친 설명'));
await p.evaluate(() => __glossa.setSourceMode(false));
check('side window follows the box', (await popBox()).includes('고친 설명') && !(await popBox()).includes('|'), await popBox());
await pop.close();

check('no page errors', errs.length === 0, errs.join(' | '));
await b.close(); await server.close();
