// Self-check of the desktop app, run only when GLOSSA_SELFTEST names a result file
// (used on build machines to try comparing and the second window in the real webview).
import * as sys from './platform.js';

export async function selftest(out, g) {
  const res = { agent: navigator.userAgent, steps: [] };
  const step = (name, ok, extra) => res.steps.push({ name, ok: !!ok, extra });
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  try {
    const sep = out.includes('\\') ? '\\' : '/';
    const dir = out.slice(0, out.lastIndexOf(sep));
    const v1 = dir + sep + 'st_v1.md', v2 = dir + sep + 'st_v2.md';
    await sys.writeText(v1, '# 제목\n\n## 1장\n\n첫 문단입니다.\n\n지울 문단입니다.\n');
    await sys.writeText(v2, '# 제목\n\n## 1장\n\n첫 문단이었습니다.\n\n새 문단입니다.\n');
    await g.openPath(v2);
    await g.compareWith(v1);
    const n = g.currentChanges().length;
    step('compare finds changes', n >= 2, n);
    step('compare marks drawn', document.querySelectorAll('.ProseMirror .gl-ins').length > 0);
    await sleep(300);
    step('compare record kept', !!(await sys.appRead(g.recordKey(v2))));
    let v = g.openWindow(); // without a click: some webviews only open windows on a real click
    step('window.open without a click', !!v);
    if (!v) {
      // ask the build machine to click the 새 창 button (screen pixels = CSS pixels x dpr)
      const b = document.querySelector('#btnWindow').getBoundingClientRect();
      const fx = Math.max(0, (outerWidth - innerWidth) / 2);
      const at = { x: screenX + fx + b.left + b.width / 2, y: screenY + Math.max(0, outerHeight - innerHeight - fx) + b.top + b.height / 2, dpr: devicePixelRatio };
      await sys.writeText(out + '.click', JSON.stringify(at));
      for (let i = 0; i < 300 && !(g.cur.views && g.cur.views.length); i++) await sleep(100);
      v = g.cur.views && g.cur.views[0];
      step('window.open after a real click', !!v);
    }
    if (v) {
      for (let i = 0; i < 40 && !(v.view && v.view.dom.isConnected); i++) await sleep(100);
      step('side window page built', v.view && v.view.dom.isConnected && !v.closed);
      await sleep(1500); // let the window settle (it may replace its first blank page)
      step('side window still built after settling', v.view && v.view.dom.isConnected && !v.closed);
      v.view.dispatch(v.view.state.tr.insertText('SIDE', 3));
      step('typing in the side window reaches the document', g.currentMarkdown().includes('SIDE'));
      g.editor.commands.insertContentAt(3, 'MAIN');
      await sleep(100);
      const txt = v.view.dom.textContent;
      step('typing in the main window reaches the side window', txt.includes('MAIN') && txt.includes('SIDE'), txt.slice(0, 80));
      step('side window shows change marks', v.view.dom.querySelectorAll('.gl-ins').length > 0);
      step('side window styled', v.win.getComputedStyle(v.view.dom).fontFamily.includes('Pretendard'), v.win.getComputedStyle(v.view.dom).fontFamily);
      step('side window title', /^st_v2\.md/.test(v.win.document.title), v.win.document.title);
    }
  } catch (e) { res.error = String((e && e.stack) || e); }
  await sys.writeText(out, JSON.stringify(res, null, 2));
  await sleep(6000); // time for a screenshot
  g.closeAllWindows();
  await sys.quit();
}
