'use strict';
// 새 버전 확인: 켤 때 한 번, 그 뒤로는 켜 둔 동안 하루에 한 번. 창이 없어도 메뉴 막대에서 알 수 있다.
// 내려받기 페이지에 적힌 최신 버전 번호만 읽는다. 사용자나 파일에 관한 것은 아무것도 보내지 않는다.
const update = require('../core/update');

const EVERY = Number(process.env.MALKKEUM_UPDATE_EVERY) || 20 * 3600e3; // 켜는 시각이 조금씩 달라도 하루를 거르지 않게 20시간
const TICK = Math.min(EVERY, 3600e3); // 잠들었다 깨어나도 한 시간 안에는 다시 본다

/** @param {{ipcMain, net, shell, version: string, send: Function, settings, onFound: Function}} o onFound(version|null, 처음 알게 된 것인지) */
module.exports = function updateBridge({ ipcMain, net, shell, version, send, settings, onFound }) {
  let last = null; let at = 0; let job = null; let timer = null;
  const memo = () => settings.get('update') || {};
  /** 화면과 메뉴에 보여줄 결과. 그만 알리기를 누른 버전은 skip */
  const view = (r) => ({ ...r, current: version, skip: r.state === 'new' && memo().skip === r.version });

  async function ask() {
    let r = { state: 'unknown' };
    try {
      const res = await net.fetch(process.env.MALKKEUM_UPDATE_FEED || update.FEED, { headers: { accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(8000) });
      if (res.ok) r = update.readRelease(await res.json(), version); // 답이 없으면 인터넷이 없거나, 내려받기 페이지가 비공개인 경우
    } catch { /* 다음에 다시 */ }
    if (r.state === 'unknown') return view(r); // 알던 것은 그대로 두고 한 시간 뒤에 다시 본다
    at = Date.now(); last = r;
    const v = view(r); const fresh = r.state === 'new' && !v.skip && memo().told !== r.version;
    if (fresh) settings.set('update', { ...memo(), told: r.version });
    onFound(r.state === 'new' && !v.skip ? r.version : null, fresh);
    send('update:found', v);
    return v;
  }
  const check = () => { job = job || ask().finally(() => { job = null; }); return job; };
  const tick = () => { if (Date.now() - at >= EVERY) check(); };
  const open = () => shell.openExternal(last && last.state === 'new' ? last.url : update.PAGE);

  ipcMain.handle('update:check', (_e, manual) => (!manual && last ? view(last) : check()));
  ipcMain.handle('update:skip', async () => { if (last && last.state === 'new') { onFound(null, false); await settings.set('update', { ...memo(), skip: last.version }); } return true; });
  ipcMain.handle('update:open', async () => { await open(); return true; });
  return { begin: () => { check(); timer = setInterval(tick, TICK); }, stop: () => clearInterval(timer), open };
};
