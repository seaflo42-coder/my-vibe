'use strict';
// 메뉴 막대에서 지켜보기: 창을 닫아도 남은 공간을 보여주고, 모자라면 알린다. 파일은 지우지 않는다.
const fsp = require('fs/promises');
const path = require('path');
const { STEPS, judge, title, menu, notice, updateNotice, clean, short } = require('../core/watch');

const IS_MAC = process.platform === 'darwin';
const FAKE = process.env.MALKKEUM_WATCH || null; // 시험용: 남은 공간을 적어 둔 파일 {free, total}
const EVERY = FAKE ? 250 : 5 * 60e3;
const DAY = 20 * 3600e3; // 하루 한 번 조용히 다시 잰다 (켜는 시각이 조금씩 달라도 거르지 않게 20시간)

/**
 * @param {{app, Tray, Menu, Notification, nativeImage, powerMonitor, ipcMain, send, settings, diskMap, show: Function, hasWindow: Function, openSettings: Function, openUpdate: Function}} o
 * show(view): 말끔 창을 열고 그 화면으로 간다
 */
module.exports = function watchBridge(o) {
  const { app, Tray, Menu, Notification, nativeImage, powerMonitor, ipcMain, send, settings, diskMap, show, hasWindow, openSettings, openUpdate } = o;
  const set = clean(settings.get('watch'));
  let fresh = null; // 새로 나온 버전
  let tray = null; let timer = null; let now = { free: 0, total: 0, low: false, grew: null };
  let note = null; // 보내 둔 알림. 놓아 버리면 눌러도 반응이 없다
  let blocked = false; // 맥이 알림을 막았는지
  let loginStuck = false; // 자동 시작을 맥이 받아 주지 않았는지
  const seen = []; // 보낸 알림의 글 (시험에서 확인)

  const save = () => settings.set('watch', { ...set });
  async function space() { if (!FAKE) return diskMap.disk(); try { return JSON.parse(await fsp.readFile(FAKE, 'utf8')); } catch { return { free: 0, total: 0 }; } }
  const items = () => menu({ ...now, at: set.at, update: fresh });
  const atLogin = () => (IS_MAC ? app.getLoginItemSettings().openAtLogin : false);
  const view = () => ({ on: set.on, at: set.at, steps: STEPS, login: atLogin(), loginStuck, blocked, canLogin: IS_MAC, shown: !!tray && !tray.isDestroyed(), title: title(now), low: now.low, ...(FAKE ? { notes: seen, menu: items().map((x) => x.label).filter(Boolean) } : null) });

  function tell({ title: t, body }, press) {
    seen.push(`${t} ${body}`); if (seen.length > 20) seen.shift();
    if (!Notification.isSupported()) { blocked = true; return; }
    note = new Notification({ title: t, body, silent: false });
    note.on('click', press);
    note.on('show', () => { if (blocked) { blocked = false; send('watch:changed', view()); } });
    note.on('failed', () => { blocked = true; send('watch:changed', view()); });
    note.show();
  }
  const act = (id) => {
    if (id === 'open') show(null); else if (id === 'update') openUpdate(); else if (id === 'map' || id === 'reco') show(id);
    else if (id === 'off') turn(false); else if (id === 'quit') app.quit();
    else if (id.startsWith('at:')) change({ at: Number(id.slice(3)) });
  };
  const live = (list) => list.map((x) => ({ ...x, id: undefined, ...(x.submenu ? { submenu: live(x.submenu) } : x.id ? { click: () => act(x.id) } : null) }));
  let painted = '';
  function paint() {
    if (!tray) return;
    const list = items(); const mark = JSON.stringify([title(now), list]);
    if (mark === painted) return; // 달라진 것이 없으면 열려 있는 메뉴를 건드리지 않는다
    painted = mark;
    if (IS_MAC) tray.setTitle(title(now), { fontType: 'monospacedDigit' });
    tray.setToolTip(now.total ? `말끔 · 남은 공간 ${short(now.free)}` : '말끔');
    tray.setContextMenu(Menu.buildFromTemplate(live(list)));
  }
  async function look() {
    if (!set.on) return;
    const d = await space(); if (!set.on || !d.total) return;
    const j = judge(set, d.free); const grew = await diskMap.grew().catch(() => null);
    if (!set.on) return;
    const was = now.low; now = { ...d, low: j.low, grew };
    if (j.told !== set.told) { set.told = j.told; save(); }
    if (j.tell) tell(notice(now), () => show(grew ? 'map' : 'reco'));
    paint(); if (was !== now.low) send('watch:changed', view());
    quiet();
  }
  /** 늘어난 곳을 알려면 가끔 다시 재야 한다. 이미 한 번 재 본 적이 있을 때만, 맥을 쓰지 않는 동안 천천히 */
  async function quiet() {
    if (FAKE || !IS_MAC) return;
    const last = await diskMap.latest().catch(() => null);
    if (!last || !last.full || Date.now() - last.at < DAY || diskMap.busy()) return;
    if (powerMonitor.onBatteryPower || powerMonitor.getSystemIdleTime() < 300) return;
    diskMap.start({ quiet: true }).catch(() => {});
  }
  function run() {
    if (tray) return;
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'tray', 'trayTemplate.png'))); painted = '';
    paint(); look(); timer = setInterval(look, EVERY);
  }
  function halt() { clearInterval(timer); timer = null; if (tray) tray.destroy(); tray = null; now = { free: 0, total: 0, low: false, grew: null }; }

  async function turn(on) {
    set.on = !!on; set.told = null;
    if (on) {
      run(); const d = await space();
      // 처음 켤 때 한 번 보낸다. 맥이 알림을 허용할지 이때 묻고, 막혀 있으면 화면에 알려 준다
      if (d.total && d.free >= set.at * 1e9) tell({ title: '지켜보기를 켰어요', body: `남은 공간은 ${short(d.free)}예요. ${set.at}GB보다 적어지면 알려드릴게요.` }, () => show(null));
    } else { halt(); if (atLogin()) login(false); if (!hasWindow()) app.quit(); }
    await save(); send('watch:changed', view()); return view();
  }
  function login(on) {
    if (!IS_MAC) return;
    try { app.setLoginItemSettings({ openAtLogin: on }); } catch { /* 아래에서 실제로 됐는지 본다 */ }
    loginStuck = on && !atLogin();
  }
  async function change(v) {
    if (v && STEPS.includes(v.at) && v.at !== set.at) { set.at = v.at; set.told = null; }
    if (v && typeof v.login === 'boolean') login(v.login);
    await save(); painted = ''; paint(); send('watch:changed', view()); look(); return view();
  }
  /** 새 버전이 나왔을 때. 창이 열려 있으면 화면에 나오므로, 창이 없을 때만 알림을 보낸다 */
  function found(version, first) { fresh = version; paint(); if (version && first && set.on && !hasWindow()) tell(updateNotice(version), openUpdate); }
  ipcMain.handle('watch:state', () => view());
  ipcMain.handle('watch:turn', (_e, on) => turn(on === true));
  ipcMain.handle('watch:change', (_e, v) => change(v));
  ipcMain.handle('watch:settings', (_e, which) => openSettings(which === 'login' ? 'x-apple.systempreferences:com.apple.LoginItems-Settings.extension' : 'x-apple.systempreferences:com.apple.Notifications-Settings.extension'));
  return { begin: () => { if (set.on) run(); }, halt, found, get on() { return set.on; } };
};
