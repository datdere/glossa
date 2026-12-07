// Updates: Glossa asks GitHub for a newer release and, as chosen in the 정보 panel (the
// wordmark), installs it by itself, offers it, or stays quiet.
//   auto   - downloads it in the background; Windows installs it when Glossa is closed,
//            macOS installs it at once and it applies at the next start
//   notify - shows a card; installing is the user's call (the default)
//   off    - never asks on its own; "업데이트 확인" still does
// A portable copy cannot replace itself: it only points to the download page.
// Only the first window ("main") checks on its own, at start and twice a day.
import * as sys from './platform.js';

const RELEASES = 'https://github.com/datdere/glossa/releases/latest';
const KEY = 'glossa.updates';
const FIRST_CHECK = 8000, EVERY = 12 * 3600 * 1000;

const $ = s => document.querySelector(s);
let host, kind = 'other', version = '';
let found = null;      // the newer version, from the last check
let ready = false;     // downloaded (auto, Windows): installs when Glossa closes
let installed = false; // installed (auto, macOS): applies at the next start
let busy = false;
let dismissed = '';    // the version whose card was closed with 나중에

export const mode = () => ({ auto: 'auto', notify: 'notify', off: 'off' })[localStorage.getItem(KEY)] || 'notify';
const canInstall = () => kind === 'installed' || kind === 'app';

// host: { toast(msg), icon(name), flushSession(), isMain }
export async function initUpdates(h) {
  host = h;
  [version, kind] = await Promise.all([sys.appVersion(), sys.installKind()]);
  $('#abVersion').textContent = version;
  const auto = $('#about input[value="auto"]');
  auto.disabled = !canInstall();
  $('#abAutoText').textContent = kind === 'app' ? '새 버전을 받아 바로 설치해 두고, 다음에 열 때부터 새 버전으로 열립니다'
    : kind === 'portable' ? '포터블 버전은 스스로 바꿀 수 없어 쓸 수 없습니다' : '새 버전을 받아 두었다가 Glossa를 닫을 때 설치합니다';
  showMode();
  $('#about').addEventListener('change', e => {
    if (e.target.name !== 'upd') return;
    localStorage.setItem(KEY, e.target.value);
    showMode();
    if (e.target.value !== 'off' && host.isMain) check({ quiet: true });
  });
  $('#btnAbout').onclick = e => { e.stopPropagation(); toggleAbout(); };
  $('#abCheck').onclick = () => (found && !installed ? act() : check({ quiet: false }));
  document.addEventListener('mousedown', e => { if (!e.target.closest('#about, #btnAbout')) toggleAbout(false); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') toggleAbout(false); });
  $('#updGo').onclick = act;
  $('#updLater').onclick = () => { dismissed = found ? found.version : ''; $('#upd').hidden = true; };
  if (host.isMain) {
    setTimeout(() => { if (mode() !== 'off') check({ quiet: true }); }, FIRST_CHECK);
    setInterval(() => { if (mode() !== 'off' && !busy) check({ quiet: true }); }, EVERY);
  }
}

function showMode() {
  let m = mode();
  if (m === 'auto' && !canInstall()) m = 'notify';
  for (const r of document.querySelectorAll('#about input[name="upd"]')) r.checked = r.value === m;
}
function toggleAbout(force) {
  const a = $('#about'), show = force ?? a.hidden;
  if (show === !a.hidden) return;
  a.hidden = !show;
  $('#btnAbout').classList.toggle('on', show);
  if (show) {
    const r = $('#btnAbout').getBoundingClientRect();
    a.style.left = Math.max(8, r.left - 6) + 'px';
    a.style.top = r.bottom + 10 + 'px';
    status();
  }
}
// the line under the version in the 정보 panel, and its button
function status(text) {
  const s = $('#abStatus'), b = $('#abCheck');
  if (text != null) s.textContent = text;
  else if (installed) s.textContent = `${found.version}을(를) 설치했습니다. 다음에 열 때 적용됩니다`;
  else if (ready) s.textContent = `${found.version}을(를) 받아 두었습니다. Glossa를 닫을 때 설치됩니다`;
  else if (found) s.textContent = `새 버전 ${found.version}이(가) 있습니다`;
  else if (!s.textContent) s.textContent = '';
  b.textContent = installed ? '지금 다시 시작' : ready ? '지금 설치하고 다시 시작' : found ? (canInstall() ? '지금 업데이트' : '내려받기 페이지 열기') : '업데이트 확인';
  b.disabled = busy;
}

// Asks GitHub. quiet: on its own (no message when there is nothing, or when it cannot ask).
export async function check({ quiet }) {
  if (busy) return;
  busy = true;
  status('새 버전을 확인하는 중…');
  let u = null, err = null;
  try { u = await sys.checkUpdate(); } catch (e) { err = e; }
  busy = false;
  if (err) {
    status('확인하지 못했습니다. 인터넷 연결을 확인하세요');
    if (!quiet) host.toast('업데이트를 확인하지 못했습니다');
    return;
  }
  if (!u) {
    found = null;
    status('최신 버전입니다');
    if (!quiet) host.toast(`최신 버전입니다 · ${version}`);
    return;
  }
  const again = found && found.version === u.version;
  found = u;
  status();
  if (again && (ready || installed)) return;
  if (mode() === 'auto' && canInstall() && quiet) { prepare(); return; }
  card();
}

// auto: download (and on macOS install) without asking; Windows installs when Glossa closes
async function prepare() {
  busy = true;
  try {
    await found.download(() => {});
    if (kind === 'app') { await found.install(false); installed = true; } else ready = true;
  } catch (e) { console.error(e); busy = false; status('새 버전을 받지 못했습니다'); card(); return; }
  busy = false;
  status();
  card();
}

function card() {
  if (!found || (dismissed === found.version && !ready && !installed)) return;
  const c = $('#upd');
  $('#updTitle').textContent = installed ? `${found.version} 설치 완료` : ready ? `${found.version} 준비 완료` : `새 버전 ${found.version}`;
  $('#updSub').textContent = installed ? '다음에 열 때부터 새 버전입니다'
    : ready ? 'Glossa를 닫을 때 설치됩니다'
    : canInstall() ? '설치하면 Glossa가 다시 시작됩니다. 열린 탭은 그대로 돌아옵니다'
    : '포터블 버전은 새 파일을 내려받아 바꿔 쓰세요';
  $('#updGo').innerHTML = host.icon(canInstall() ? 'restart-linear' : 'square-arrow-right-up-linear')
    + `<span>${installed || ready ? '지금 다시 시작' : canInstall() ? '지금 업데이트' : '내려받기'}</span>`;
  $('#updGo').disabled = false;
  c.classList.remove('working');
  c.hidden = false;
}

// the card's button (or the panel's): install now, or open the download page
async function act() {
  if (busy || !found) return;
  if (!canInstall()) { sys.openUrl(RELEASES); return; }
  if (installed) { await restart(); return; }
  await host.flushSession();
  const n = await sys.unsavedCount();
  if (n) { sys.alertBox(`저장하지 않은 문서가 ${n}개 있습니다. 모두 저장한 뒤 다시 눌러 주세요.\n(업데이트하면 Glossa가 다시 시작됩니다)`); return; }
  busy = true;
  const c = $('#upd'), bar = c.querySelector('.upd-bar span');
  c.hidden = false;
  c.classList.add('working');
  $('#updTitle').textContent = `${found.version} 받는 중`;
  $('#updSub').textContent = '';
  $('#updGo').disabled = true;
  status();
  try {
    if (!ready) {
      await found.download((done, total) => {
        const p = total ? Math.min(100, Math.round(done / total * 100)) : null;
        bar.style.width = (p ?? 60) + '%';
        $('#updSub').textContent = p == null ? Math.round(done / 1048576 * 10) / 10 + ' MB' : p + '%';
      });
      ready = true;
    }
    bar.style.width = '100%';
    $('#updTitle').textContent = `${found.version} 설치하는 중`;
    $('#updSub').textContent = kind === 'app' ? '' : '설치가 끝나면 Glossa가 다시 열립니다';
    await found.install(true); // Windows: the installer takes over from here and ends this app
    if (kind === 'app') { installed = true; await restart(); }
  } catch (e) {
    console.error(e);
    busy = false;
    sys.alertBox('업데이트하지 못했습니다: ' + (e.message || e));
    card();
  }
}
async function restart() {
  await host.flushSession();
  const n = await sys.unsavedCount();
  if (n) { sys.alertBox(`저장하지 않은 문서가 ${n}개 있습니다. 모두 저장한 뒤 다시 눌러 주세요.`); return; }
  await sys.relaunch();
}

// Glossa is closing (the last window, nothing unsaved): a downloaded update installs now.
export async function installOnClose() {
  if (!ready || installed || kind !== 'installed') return;
  try { await found.install(false); } catch (e) { console.error(e); }
}
export const __updates = { check, act, get found() { return found; }, get ready() { return ready; }, get installed() { return installed; }, get kind() { return kind; } };
