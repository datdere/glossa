// Updates: the 정보 panel (wordmark), the choice of mode, the update card, and what each button does.
// The updater itself is stood in for by window.__fakeUpdates (see platform.js).
import { createRequire } from 'module'; const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'fs';
import { createServer } from 'vite';
const SP = process.env.SP || 'tests/out'; fs.mkdirSync(SP, { recursive: true });
const server = await createServer({ root: process.cwd(), server: { port: 5199 }, logLevel: 'error' });
await server.listen();
const b = await chromium.launch();
const errs = [];
const check = (name, ok, extra = '') => { if (!ok) process.exitCode = 1; console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok ? '' : ' ' + extra)); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function open(fake, mode) {
  const p = await b.newPage({ viewport: { width: 1300, height: 850 } });
  p.on('pageerror', e => errs.push(e.message));
  p.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  p.on('dialog', d => { p.lastDialog = d.message(); d.accept(); });
  await p.addInitScript(([f, m]) => {
    window.__fakeUpdates = { log: [], ...f };
    if (m) localStorage.setItem('glossa.updates', m); else localStorage.removeItem('glossa.updates');
  }, [fake, mode]);
  await p.goto('http://localhost:5199/');
  await p.waitForFunction(() => window.__glossa && window.__glossa.editor && document.querySelector('#abVersion').textContent);
  return p;
}
const card = p => p.evaluate(() => ({ shown: !document.querySelector('#upd').hidden, title: document.querySelector('#updTitle').textContent, go: document.querySelector('#updGo').textContent, sub: document.querySelector('#updSub').textContent }));
const log = p => p.evaluate(() => window.__fakeUpdates.log);

// 1. the panel: version, modes, default "알려 주기", choice kept
let p = await open({ version: '0.9.1', kind: 'installed', update: null });
await p.click('#btnAbout');
let st = await p.evaluate(() => ({ shown: !document.querySelector('#about').hidden, v: document.querySelector('#abVersion').textContent, mode: document.querySelector('#about input[name=upd]:checked').value, autoOff: document.querySelector('#about input[value=auto]').disabled }));
check('wordmark opens the 정보 panel with the version', st.shown && st.v === '0.9.1', JSON.stringify(st));
check('default mode is 알려 주기, 자동 available when installed', st.mode === 'notify' && !st.autoOff, JSON.stringify(st));
await sleep(1500); await p.screenshot({ path: SP + '/update-panel.png' });
await p.click('#about input[value=auto]');
check('choice is kept', (await p.evaluate(() => localStorage.getItem('glossa.updates'))) === 'auto');
// 2. checking by hand with nothing new
await p.click('#abCheck');
await sleep(200);
st = await p.evaluate(() => ({ status: document.querySelector('#abStatus').textContent, toast: document.querySelector('#toast').textContent }));
check('up to date is said', st.status === '최신 버전입니다' && st.toast.includes('최신 버전'), JSON.stringify(st));
await p.mouse.click(700, 500);
check('clicking elsewhere closes the panel', await p.evaluate(() => document.querySelector('#about').hidden));
await p.close();

// 3. notify: a newer version shows a card; 지금 업데이트 downloads and installs (restarting)
p = await open({ version: '0.9.1', kind: 'installed', update: { version: '0.9.2' } }, 'notify');
await p.evaluate(() => __glossa.updates.check({ quiet: true }));
st = await card(p);
check('notify: card offers the new version', st.shown && st.title === '새 버전 0.9.2' && st.go.includes('지금 업데이트'), JSON.stringify(st));
check('notify: nothing downloaded on its own', (await log(p)).length === 0);
await sleep(1500); await p.screenshot({ path: SP + '/update-card.png' });
// unsaved work blocks it
await p.evaluate(() => { __glossa.editor.commands.insertContent('고침'); });
await sleep(400);
await p.click('#updGo');
await sleep(300);
check('unsaved document stops the update', /저장하지 않은 문서가 1개/.test(p.lastDialog || '') && (await log(p)).length === 0, p.lastDialog);
await p.evaluate(() => { for (const t of __glossa.tabs) t.dirty = false; }); // as if saved (the update re-reads the session first)
p.lastDialog = null;
await p.click('#updGo');
await sleep(300);
check('지금 업데이트: download then install with restart', (await log(p)).join() === 'download,install:true', (await log(p)).join() + ' ' + p.lastDialog);
await p.close();

// 4. 나중에 hides the card until the next start
p = await open({ version: '0.9.1', kind: 'installed', update: { version: '0.9.2' } }, 'notify');
await p.evaluate(() => __glossa.updates.check({ quiet: true }));
await p.click('#updLater');
await p.evaluate(() => __glossa.updates.check({ quiet: true }));
check('나중에 keeps the card away for that version', !(await card(p)).shown);
await p.close();

// 5. auto (Windows installer): downloads by itself, installs when Glossa closes
p = await open({ version: '0.9.1', kind: 'installed', update: { version: '0.9.2' } }, 'auto');
await p.evaluate(() => __glossa.updates.check({ quiet: true }));
await sleep(100);
st = await card(p);
check('auto: downloaded in the background', (await log(p)).join() === 'download' && (await p.evaluate(() => __glossa.updates.ready)), (await log(p)).join());
check('auto: card says it installs on close', st.shown && st.title === '0.9.2 준비 완료' && st.sub.includes('닫을 때'), JSON.stringify(st));
await p.click('#updGo');
await sleep(200);
check('auto: 지금 다시 시작 installs without downloading again', (await log(p)).join() === 'download,install:true', (await log(p)).join());
await p.close();

// 6. auto on macOS: installs at once, applies at the next start
p = await open({ version: '0.9.1', kind: 'app', update: { version: '0.9.2' } }, 'auto');
await p.evaluate(() => __glossa.updates.check({ quiet: true }));
await sleep(100);
st = await card(p);
check('auto (mac): installed in the background', (await log(p)).join() === 'download,install:false' && st.title === '0.9.2 설치 완료', (await log(p)).join() + JSON.stringify(st));
await p.click('#updGo');
await sleep(200);
check('auto (mac): 지금 다시 시작 relaunches', (await log(p)).at(-1) === 'relaunch', (await log(p)).join());
await p.close();

// 7. portable: no 자동, the card points to the download page
p = await open({ version: '0.9.1', kind: 'portable', update: { version: '0.9.2' } }, 'auto');
await p.click('#btnAbout');
st = await p.evaluate(() => ({ autoOff: document.querySelector('#about input[value=auto]').disabled, mode: document.querySelector('#about input[name=upd]:checked').value }));
check('portable: 자동 cannot be chosen, shown as 알려 주기', st.autoOff && st.mode === 'notify', JSON.stringify(st));
await p.click('#btnAbout');
await p.evaluate(() => __glossa.updates.check({ quiet: true }));
st = await card(p);
check('portable: nothing downloaded, card offers the page', (await log(p)).length === 0 && st.go.includes('내려받기'), JSON.stringify(st));
await p.click('#updGo');
check('portable: opens the releases page', (await log(p)).join() === 'open:https://github.com/datdere/glossa/releases/latest', (await log(p)).join());
await p.close();

// 8. off: no checks on its own; a failed check by hand says so
p = await open({ version: '0.9.1', kind: 'installed', update: { version: '0.9.2' }, fail: 'offline' }, 'off');
await sleep(9000); // past the first automatic check
check('off: no card on its own', !(await card(p)).shown);
await p.click('#btnAbout');
await p.click('#abCheck');
await sleep(200);
st = await p.evaluate(() => ({ status: document.querySelector('#abStatus').textContent, toast: document.querySelector('#toast').textContent }));
check('failed check is reported', st.status.includes('확인하지 못했습니다') && st.toast.includes('확인하지 못했습니다'), JSON.stringify(st));
await p.close();

// 9. a narrow window: the wordmark becomes an icon, and still opens the panel
p = await open({ version: '0.9.1', kind: 'installed', update: null });
await p.setViewportSize({ width: 900, height: 700 });
await sleep(300);
st = await p.evaluate(() => { const r = document.querySelector('#btnAbout').getBoundingClientRect(), ic = document.querySelector('#btnAbout .wm-ic svg'); return { w: r.width, h: r.height, icon: !!ic && ic.getBoundingClientRect().width > 0 }; });
check('narrow window: 정보 button shown as an icon', st.w > 20 && st.h > 20 && st.icon, JSON.stringify(st));
await p.click('#btnAbout');
check('narrow window: it opens the 정보 panel', await p.evaluate(() => !document.querySelector('#about').hidden));
await sleep(800); await p.screenshot({ path: SP + '/update-panel-narrow.png' });
// the toolbar fits at every width down to the window's minimum (820): nothing overlaps or runs off
const clashes = [];
for (const w of [820, 950, 1080, 1081, 1120, 1180, 1181, 1320]) {
  await p.setViewportSize({ width: w, height: 700 });
  await sleep(100);
  const c = await p.evaluate(() => {
    const R = [...document.querySelectorAll('#bar > .group > *')].filter(e => e.offsetParent).map(e => [e.id || e.className, e.getBoundingClientRect()]).filter(([, r]) => r.width);
    const bad = R.filter(([, r]) => r.left < 0 || r.right > innerWidth).map(([n]) => n + ' off screen');
    for (let i = 0; i < R.length; i++) for (let j = i + 1; j < R.length; j++) { const a = R[i][1], b = R[j][1];
      if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1) bad.push(R[i][0] + ' / ' + R[j][0]); }
    return bad;
  });
  if (c.length) clashes.push(w + ': ' + c.join(', '));
}
check('toolbar: nothing overlaps from 820 to 1320 wide', clashes.length === 0, clashes.join(' | '));
await p.close();

check('no page errors', errs.length === 0, errs.join(' | '));
await b.close(); await server.close();
