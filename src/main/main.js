'use strict';
const { app, BrowserWindow, clipboard, ipcMain, dialog, shell, nativeTheme, systemPreferences, Menu, nativeImage, net, powerSaveBlocker, powerMonitor, Tray, Notification } = require('electron');
const path = require('path');
const os = require('os');
const fs = require('fs');
const fsp = require('fs/promises');
const { execFile } = require('child_process');
const { Worker } = require('worker_threads');
const { validateDeletion, coverFinder } = require('../core/safety');
const { classifyFinderError, emptyTrashDir, finderTrashArgs, chunk } = require('../core/trash');
const opt = require('../core/optimize');
const filter = require('../renderer/filter');
const filetypes = require('../core/filetypes');
const apps = require('../core/apps');
const ways = require('../renderer/ways');
const sec = require('../core/security');
const { dirSize, dirInfo, isRealPackage } = require('../core/walk');
const folder = require('../core/folder');
const { facesOf } = require('../core/faces');
const { indexTree, searchIndex } = require('../core/find');
const store = require('../core/store');
const similar = require('../core/similar');
const { embeddedImage } = require('../core/embedded');
const video = require('./video');
const settings = require('./settings')(app.getPath('userData'));

let win = null;
let worker = null;
// 마지막 검사 결과에서 "지워도 되는 후보"로 나온 항목만 기억해 둔다 (삭제 허용 목록)
let lastScan = { roots: [], known: new Map(), dupGroups: [], typeFiles: new Map() };

const HOME = os.homedir();
const DATA_DIR = app.getPath('userData'); // 지난 검사 결과와 파일 지문을 두는 곳 (이 맥 안에만)
const IS_MAC = process.platform === 'darwin';

// 사용자가 시스템 설정에서 고른 강조색 (예: 파랑, 보라, 초록 …)
function accentHex() {
  try {
    const c = systemPreferences.getAccentColor();
    return c ? '#' + c.slice(0, 6) : null;
  } catch {
    return null;
  }
}

function createWindow() {
  win = new BrowserWindow({
    width: 1160,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    title: '말끔',
    // 맥에서는 제목 막대를 숨기고, 창 전체가 뒤의 바탕화면을 흐리게 비추는 유리 재질이 된다
    ...(IS_MAC
      ? { titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 20, y: 20 }, vibrancy: 'under-window', visualEffectState: 'active', backgroundColor: '#00000000' }
      : { backgroundColor: '#15161d' }),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // 앱 안에서 외부 페이지로 이동하거나 새 창을 여는 일은 막는다
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  // 다른 디스크로 옮기는 중에 닫으려 하면 먼저 묻는다
  win.on('close', (e) => {
    if (!mover.busy || !win) return;
    e.preventDefault();
    dialog.showMessageBox(win, { type: 'warning', message: '파일을 옮기는 중이에요', detail: '지금 닫으면 옮기기를 중단해요. 아직 옮기지 않은 원본은 그대로 남아요.', buttons: ['계속 옮기기', '중단하고 닫기'], defaultId: 0, cancelId: 0 })
      .then((r) => { if (r.response === 1) { mover.stop(); if (win) win.destroy(); } });
  });
  win.on('closed', () => { win = null; video.quit(); }); // 장면을 뽑는 숨은 창이 남아 앱이 꺼지지 않는 일이 없게
}

function send(channel, data) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, data);
}

function stopWorker() {
  if (worker) {
    worker.removeAllListeners();
    worker.terminate();
    worker = null;
  }
}

function rememberScan(result) {
  const known = new Map();
  for (const g of result.groups) for (const f of g.files) known.set(f.path, { size: f.size, mtimeMs: f.mtimeMs });
  for (const c of result.categories) {
    for (const i of c.items) known.set(i.path, { size: i.size, mtimeMs: i.mtimeMs, isDir: !!i.isDir, ...(i.newestMs != null ? { newestMs: i.newestMs } : null), ...(i.remake ? { remake: true } : null), ...(i.ai ? { ai: i.ai } : null) });
    for (const i of c.items) if (i.isDir && isRealPackage(i.path)) i.pack = true; // 앱처럼 폴더지만 하나의 파일로 다루는 것은 펼치지 않는다
  }
  peekSeen = new Set(); faceSeen.clear();
  indexes.clear();
  // 확장자별 파일 목록은 앱 본체가 갖고 있다가, 화면이 달라는 만큼만 건넨다
  const typeFiles = new Map(Object.entries(result.typeFiles || {}));
  const dupGroups = [...result.groups, ...(result.moreGroups || [])];
  delete result.typeFiles;
  delete result.moreGroups;
  lastScan = { roots: result.roots, known, dupGroups, typeFiles };
  typedCache = null;
  photos.run++; photos.items = null; // 사진 비교는 새 결과를 기준으로 다시 해야 한다
}

ipcMain.handle('disk:info', async () => {
  try {
    const s = await fsp.statfs(HOME);
    return { total: s.blocks * s.bsize, free: s.bavail * s.bsize, home: HOME, platform: process.platform };
  } catch {
    return { total: 0, free: 0, home: HOME, platform: process.platform };
  }
});

ipcMain.handle('dialog:pickFolders', async () => {
  const r = await dialog.showOpenDialog(win, {
    title: '검사할 폴더 선택',
    buttonLabel: '이 폴더 검사',
    defaultPath: HOME,
    properties: ['openDirectory', 'multiSelections'],
  });
  return r.canceled ? [] : r.filePaths;
});

ipcMain.handle('scan:start', (_e, opts = {}) => {
  stopWorker();
  const roots = Array.isArray(opts.roots) ? opts.roots.filter((r) => typeof r === 'string' && path.isAbsolute(r)) : [];
  const minDupSize = Number(opts.minDupSize) > 0 ? Number(opts.minDupSize) : 1000 * 1000;
  worker = new Worker(path.join(__dirname, 'scan-worker.js'), { workerData: { home: HOME, roots, customRoots: roots, minDupSize, dataDir: DATA_DIR } });
  worker.on('message', (m) => {
    if (m.type === 'progress') send('scan:progress', m.data);
    else if (m.type === 'done') {
      worker = null;
      if (m.data) rememberScan(m.data);
      send('scan:done', m.data);
    } else if (m.type === 'error') {
      worker = null;
      send('scan:error', m.data);
    }
  });
  worker.on('error', (e) => { worker = null; send('scan:error', String(e.message || e)); });
  return true;
});

ipcMain.handle('scan:cancel', () => { stopWorker(); return true; });

// 앱을 다시 열었을 때: 저장해 둔 지난 검사 결과를 불러온다. 없으면 null
ipcMain.handle('scan:restore', () => new Promise((resolve) => {
  if (worker) { resolve(null); return; }
  const w = new Worker(path.join(__dirname, 'scan-worker.js'), { workerData: { mode: 'restore', home: HOME, dataDir: DATA_DIR } });
  w.on('message', (m) => {
    const saved = m.type === 'restored' ? m.data : null;
    if (!saved || worker) { resolve(null); return; } // 불러오는 사이 새 검사를 시작했으면 그쪽이 우선
    rememberScan(saved.result);
    resolve(saved);
  });
  w.on('error', () => resolve(null));
  w.on('exit', () => resolve(null));
}));

// 앱이 직접 옮기지 못한 항목을 Finder에게 대신 옮겨 달라고 부탁한다.
// 맥이 말끔의 접근을 막은 폴더라도 Finder는 옮길 수 있다. 실제로 사라졌는지는 하나씩 확인한다.
async function trashViaFinder(paths) {
  const moved = [];
  let why = null;
  if (!IS_MAC || !paths.length) return { moved, why: 'unsupported' };
  // 화면에 알린다: 허용 창이 다른 창 뒤에 숨어 있을 수 있어 사용자가 무엇을 기다리는지 알아야 한다
  send('trash:notice', { kind: 'finder', count: paths.length });
  for (const part of chunk(paths, 40)) {
    const res = await new Promise((resolve) => {
      // 허용 창에 답하지 않으면 끝없이 기다리게 되므로 45초에서 끊는다
      execFile('/usr/bin/osascript', finderTrashArgs(part), { timeout: 45000 }, (err, _out, stderr) => {
        resolve(err ? classifyFinderError(err, String(stderr || '')) : null);
      });
    });
    if (res) why = res;
    for (const p of part) {
      try { await fsp.lstat(p); } catch { moved.push(p); } // 원래 자리에 없으면 옮겨진 것
    }
    if (res === 'automation' || res === 'timeout') break; // 권한이 없거나 응답이 없으면 나머지도 똑같이 실패한다
  }
  return { moved, why };
}

/**
 * 항목들을 휴지통으로 옮긴다. 먼저 앱이 직접 옮겨 보고, 맥이 막으면 Finder에 대신 부탁한다.
 * (무엇을 옮겨도 되는지는 부르는 쪽에서 미리 검증해야 한다)
 */
async function moveToTrash(paths, onProgress) {
  const trashed = [];
  const failed = [];
  let blocked = []; // 앱이 직접 옮기지 못한 항목과 맥이 알려준 이유
  // 한 번에 네 개씩 나란히 옮긴다 (수만 개를 하나씩 옮기면 몇 배로 오래 걸린다)
  let done = 0;
  let tick = 0;
  await mapLimit(paths, 4, async (p) => {
    try {
      await shell.trashItem(p);
      trashed.push(p);
    } catch (e) {
      blocked.push({ path: p, why: String((e && e.message) || '').replace(/\s+/g, ' ').slice(0, 140) });
    }
    done++;
    if (onProgress && (Date.now() - tick > 100 || done === paths.length)) { tick = Date.now(); onProgress(done, paths.length); }
  });
  // 이름이 같은 파일을 동시에 옮기다 부딪혔을 수 있으므로, 실패한 것은 하나씩 한 번 더 해 본다
  if (blocked.length && trashed.length) {
    const again = blocked;
    blocked = [];
    for (const b of again) {
      try { await shell.trashItem(b.path); trashed.push(b.path); } catch { blocked.push(b); }
    }
  }
  let needsPermission = false;
  if (blocked.length) {
    const viaFinder = await trashViaFinder(blocked.map((b) => b.path));
    if (win) win.focus();
    const moved = new Set(viaFinder.moved);
    for (const b of blocked) {
      if (moved.has(b.path)) { trashed.push(b.path); continue; }
      needsPermission = true;
      const hint = viaFinder.why === 'automation' ? '맥이 말끔의 접근을 막고 있어요. 전체 디스크 접근 권한에서 Malkkeum을 켜 주세요'
        : viaFinder.why === 'timeout' ? 'Finder가 응답하지 않았어요. 허용 창이 떠 있는지 확인하거나, 전체 디스크 접근 권한에서 Malkkeum을 켜 주세요'
          : b.why || '권한이 없거나 사용 중';
      failed.push({ path: b.path, reason: `휴지통으로 옮기지 못했어요 (${hint})` });
    }
  }
  diskMap.moved(trashed.map((p) => ({ path: p, size: (lastScan.known.get(p) || {}).size || 0 })));
  return { trashed, failed, needsPermission };
}

/** 지워도 되는 것만 거른다. 옮기기(원본을 치우는 일)도 같은 규칙을 쓴다 */
const checkPaths = (paths, opts) => validateDeletion(paths, { home: HOME, ...lastScan, wholeOk: opts && opts.folder ? folderAsked : undefined });
ipcMain.handle('files:trash', (_e, paths, opts) => trashChecked(paths, opts));
async function trashChecked(paths, opts) {
  if (!Array.isArray(paths)) return { trashed: [], failed: [], freed: 0 };
  const { ok, rejected } = await checkPaths(paths, opts);
  const moved = await moveToTrash(ok, (done, total) => send('trash:progress', { done, total }));
  const trashed = [...moved.trashed];
  // 옮기지 못했다고 나왔지만 실제로는 자리에 없는 파일은 옮겨진 것으로 본다 (Finder가 늦게 답한 경우)
  const stillFailed = [];
  for (const f of moved.failed) {
    try { await fsp.lstat(f.path); stillFailed.push(f); } catch { trashed.push(f.path); }
  }
  // 고르기 전에 이미 사라진 파일(다른 곳에서 지웠거나 앱이 스스로 치운 임시 파일)은 실패가 아니다. 목록에서 조용히 뺀다
  const gone = rejected.filter((r) => r.reason === '이미 없어졌어요').map((r) => r.path);
  const failed = [...rejected.filter((r) => r.reason !== '이미 없어졌어요').map((r) => ({ ...r, kept: true })), ...stillFailed]; // kept: 막힌 것이 아니라 안전을 위해 남긴 것
  const needsPermission = moved.needsPermission && stillFailed.length > 0;
  let freed = 0;
  for (const p of trashed) {
    const k = lastScan.known.get(p);
    if (k) freed += k.size;
    if (k && k.remake) await fsp.mkdir(p).catch(() => {}); // 프로그램이 자리를 찾지 못하는 일이 없게 빈 폴더를 남긴다
  }
  const removed = [...trashed, ...gone];
  const goneNow = coverFinder(new Set(removed)); // 없어진 항목이거나, 없어진 폴더 안에 있던 것
  // 폴더 안의 일부만 지웠으면 그 폴더의 크기를 지운 만큼 줄여 둔다 (그대로 두면 나중에 폴더를 지울 때 "내용이 바뀌었다"고 막힌다)
  const shrunk = new Map();
  for (const p of trashed) {
    const k = lastScan.known.get(p);
    if (!k) continue;
    for (let at = path.dirname(p); at.length > 1; at = path.dirname(at)) {
      const up = lastScan.known.get(at);
      if (up && up.isDir && !goneNow(at)) { up.size = Math.max(0, up.size - k.size); shrunk.set(at, up.size); }
    }
  }
  if (removed.length) for (const p of [...lastScan.known.keys()]) if (goneNow(p)) lastScan.known.delete(p);
  await store.noteRemoved(DATA_DIR, removed).catch(() => {});
  // 없어진 파일을 확장자 목록에서도 뺀다
  if (removed.length && lastScan.typeFiles.size) {
    for (const [e, arr] of lastScan.typeFiles) {
      const left = arr.filter((f) => !goneNow(f.path));
      if (left.length) lastScan.typeFiles.set(e, left); else lastScan.typeFiles.delete(e);
    }
    typedCache = null;
  }
  // 없어진 파일을 중복 묶음에서 빼고, 사본이 하나만 남은 묶음은 없앤다
  if (removed.length) {
    lastScan.dupGroups = lastScan.dupGroups
      .map((g) => ({ ...g, files: g.files.filter((f) => !goneNow(f.path)) }))
      .filter((g) => g.files.length > 1);
    dropPhotos(goneNow);
  }
  return { trashed, failed, freed, needsPermission, gone, shrunk: [...shrunk].map(([p, size]) => ({ path: p, size })) };
}

// ---------- 폴더 열어 보기 ----------
/** 지워도 된다고 확인된 폴더(정리 추천에 나온 것 등)이거나 그 안에 있는지 */
const allowed = (p) => {
  for (let at = p; at.length > 1; at = path.dirname(at)) { const k = lastScan.known.get(at); if (k && k.isDir) return true; }
  return false;
};
const folderCtx = () => ({ home: HOME, roots: lastScan.roots, dupGroups: lastScan.dupGroups, allow: allowed });
let folderRun = 0; // 다른 폴더로 옮겨 가면 앞서 재던 용량은 그만 잰다
let folderSeen = new Set(); // 지금 화면에 보여준 폴더와 항목 (미리보기 · Finder에서 보기를 허락하는 범위)
let peekSeen = new Set(); // 목록에서 화살표로 펼쳐 보여준 항목
const faceSeen = new Set(); // 폴더의 그림으로 쓴 안쪽 파일. 작은 그림만 만들 수 있다
let folderAsked = new Set(); // 지우기 직전에 살펴보고 안내까지 한 항목
ipcMain.handle('folder:list', async (_e, dir) => {
  const run = ++folderRun;
  if (typeof dir !== 'string') return { ok: false, why: '폴더를 열 수 없어요.' };
  const res = await folder.listFolder(path.resolve(dir), folderCtx());
  if (!res.ok) return res;
  folderSeen = new Set([res.path, ...res.items.map((i) => i.path)]);
  const { hiddenPaths, ...out } = res;
  const dirs = [...res.items.filter((i) => i.isDir).map((i) => i.path), ...hiddenPaths];
  mapLimit(dirs, 4, async (p) => {
    if (run !== folderRun) return;
    const info = await dirInfo(p, () => run !== folderRun);
    if (run === folderRun) send('folder:size', { run, path: p, size: info.size, count: info.count, repo: info.repo, hidden: hiddenPaths.includes(p) });
  }).then(() => { if (run === folderRun) send('folder:size', { run, done: true }); });
  return { ...out, run };
});
ipcMain.handle('folder:close', () => { folderRun++; finding.sheet.scope = ''; finding.sheet.run = 0; });
/** AI 작업용 복사본이라는 표시. 다시 적을 때 잃으면 지우기 직전의 확인을 건너뛰게 된다 */
const asAi = (known, p) => { const k = known.get(p); return k && k.ai ? { ai: k.ai } : null; };
// 목록의 폴더 줄을 화살표로 펼칠 때: 안에 든 것을 돌려주고, 그 자리에서 바로 고를 수 있게 등록한다
ipcMain.handle('folder:peek', async (_e, dir) => {
  if (typeof dir !== 'string') return { ok: false, why: '폴더를 열 수 없어요.' };
  const { known } = lastScan; // 그 사이 다시 검사하면 새 결과에는 적지 않는다
  const res = await folder.listFolder(path.resolve(dir), folderCtx());
  if (!res.ok) return res;
  for (const i of res.items) {
    peekSeen.add(i.path);
    if (!i.isDir && !i.reason && !known.has(i.path)) known.set(i.path, { size: i.size, mtimeMs: i.mtimeMs });
  }
  const { hiddenPaths, ...out } = res;
  const dirs = res.items.filter((i) => i.isDir);
  mapLimit(dirs, 3, async (i) => {
    const info = await dirInfo(i.path, () => known !== lastScan.known || !win);
    if (known !== lastScan.known) return;
    const why = i.reason || (info.library ? '안에 사진 · 음악 보관함이 들어 있어서 통째로는 지우지 않아요' : null);
    if (!why) known.set(i.path, { ...asAi(known, i.path), size: info.size, mtimeMs: i.mtimeMs, isDir: true, newestMs: info.newestMs });
    send('folder:kid', { dir: res.path, path: i.path, size: info.size, repo: info.repo, reason: why });
  }).then(() => send('folder:kid', { dir: res.path, done: true }));
  return out;
});
// ---------- 폴더 안까지 찾기 ----------
// 정리 추천(reco)과 폴더 화면(sheet)이 따로 찾는다. 검색어가 바뀌면 앞의 결과는 더 보내지 않고, 읽어 둔 이름은 다시 쓴다.
const indexes = new Map(); // 화면|폴더 경로 → { at, job }
const finding = { reco: { run: 0, scope: '' }, sheet: { run: 0, scope: '' } };
const INDEX_FRESH = 3 * 60000; // 그 사이 생긴 파일도 찾도록 가끔 다시 읽는다
function indexOf(where, scope, dir) {
  const id = `${where}|${dir}`;
  const old = indexes.get(id);
  if (old && Date.now() - old.at < INDEX_FRESH) return old.job;
  const top = folder.crumbs(dir, folderCtx())[0].path;
  // 홈 전체를 열어 둔 화면에서는 앱 자료가 든 라이브러리까지 뒤지지 않는다
  const job = folder.insideRepo(dir, top).then((repo) => indexTree(dir, { repo, skip: dir === HOME ? [path.join(HOME, 'Library')] : [], isCancelled: () => finding[where].scope !== scope || !win }));
  const entry = { at: Date.now(), job };
  indexes.set(id, entry);
  job.then((x) => { if (!x && indexes.get(id) === entry) indexes.delete(id); }, () => indexes.delete(id));
  return job;
}
ipcMain.handle('folder:find', async (_e, o) => {
  const me = o && finding[o.where];
  if (!me || typeof o.query !== 'string' || !Array.isArray(o.dirs)) return false;
  const { where, run } = o;
  me.run = run;
  const scan = lastScan;
  const sheet = where === 'sheet';
  const dirs = o.dirs.filter((p) => typeof p === 'string' && (sheet ? folderSeen.has(p) : scan.known.has(p) && scan.known.get(p).isDir));
  const scope = sheet ? dirs.join() : 'reco';
  clearTimeout(me.free);
  if (!dirs.length) { // 검색을 지웠거나 화면을 닫음: 읽던 것도 멈추고, 잠시 뒤에는 읽어 둔 이름도 비워 메모리를 돌려준다
    me.scope = '';
    me.free = setTimeout(() => { for (const k of [...indexes.keys()]) if (k.startsWith(`${where}|`)) indexes.delete(k); }, 60000);
    return true;
  }
  me.scope = scope;
  const ws = filter.words(o.query);
  const live = () => me.run === run && scan === lastScan && !!win;
  let cut = false;
  await mapLimit(dirs, 4, async (dir) => {
    if (!live()) return;
    const index = await indexOf(where, scope, dir).catch(() => null);
    if (!index || !live()) return;
    if (index.cut) cut = true;
    const { hits, more } = searchIndex(index, ws, { home: HOME, base: sheet ? dir : null });
    if (!hits.length) return;
    const ctx = folderCtx();
    const show = async (list) => {
      const items = (await mapLimit(list, 16, async (x) => {
        let st; try { st = await fsp.lstat(x.path); } catch { return null; } // 그 사이 없어진 것
        const isDir = st.isDirectory();
        const info = isDir ? await dirInfo(x.path, () => !live()) : null;
        const reason = folder.guard(x.path, ctx) || (info && info.library ? '안에 사진 · 음악 보관함이 들어 있어서 통째로는 지우지 않아요' : null);
        return { path: x.path, name: path.basename(x.path), isDir, size: info ? info.size : st.size, mtimeMs: st.mtimeMs,
          ...(isDir && isRealPackage(x.path) ? { pack: true } : null), ...(x.repo || (info && info.repo) ? { repo: true } : null), ...(reason ? { reason } : null), newestMs: info ? info.newestMs : undefined };
      })).filter(Boolean);
      if (!live() || !items.length) return;
      for (const i of items) {
        peekSeen.add(i.path);
        // 폴더 화면에서는 지우기 직전에 한 번 더 살펴본 뒤 등록한다 (folder:examine)
        if (!sheet && !i.reason && !scan.known.has(i.path)) scan.known.set(i.path, { size: i.size, mtimeMs: i.mtimeMs, ...(i.isDir ? { isDir: true, newestMs: i.newestMs } : null) });
      }
      send('folder:found', { where, run, root: dir, items, more });
    };
    // 파일은 바로 보여주고, 용량을 재야 하는 폴더는 이어서 보여준다
    await show(hits.filter((x) => !x.isDir));
    await show(hits.filter((x) => x.isDir));
  });
  if (live()) send('folder:found', { where, run, done: true, cut });
  return true;
});
ipcMain.handle('folder:examine', async (_e, paths) => {
  const res = await folder.examine(Array.isArray(paths) ? paths : [], folderCtx());
  folderAsked = new Set(res.ok.map((x) => x.path));
  for (const x of res.ok) lastScan.known.set(x.path, { ...asAi(lastScan.known, x.path), size: x.size, mtimeMs: x.mtimeMs, isDir: x.isDir, ...(x.isDir ? { newestMs: x.newestMs } : null) });
  return res;
});

ipcMain.handle('files:reveal', (_e, p) => {
  if (typeof p === 'string' && (folderSeen.has(p) || peekSeen.has(p) || lastScan.known.has(p) || lastApps.has(p) || lastLeftovers.has(p) || diskMap.has(p))) shell.showItemInFolder(p);
  return true;
});

/** 파일 속에서 꺼낸 그림을 화면에 맞는 크기로. 그릴 수 없는 그림이면 null */
function innerUrl({ mime, data }, px) {
  if (mime === 'image/png' || mime === 'image/jpeg') {
    const img = nativeImage.createFromBuffer(data);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const k = px / Math.max(width, height);
    if (k < 1) {
      const out = img.resize({ width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)), quality: 'best' });
      return mime === 'image/jpeg' ? `data:image/jpeg;base64,${out.toJPEG(86).toString('base64')}` : out.toDataURL();
    }
  }
  return data.length < 12e6 ? `data:${mime};base64,${data.toString('base64')}` : null;
}
// 파일의 실제 모습: 사진·문서는 미리보기 그림, 그 밖에는 맥이 쓰는 파일 아이콘
ipcMain.handle('files:thumb', async (_e, p, size) => {
  if (typeof p !== 'string' || !(lastScan.known.has(p) || lastApps.has(p) || folderSeen.has(p) || peekSeen.has(p) || faceSeen.has(p) || diskMap.has(p))) return null;
  const px = Math.min(1280, Math.max(32, Number(size) || 72)); // 갤러리와 크게 보기에서는 더 크게
  const inner = await embeddedImage(p); // 피그마 · 한글 문서처럼 맥이 그리지 못하는 종류는 파일 속 대표 이미지로
  if (inner) { const u = innerUrl(inner, px); if (u) return u; }
  const still = await video.still(p); // webm · mkv는 한 장면을 뽑아서
  if (still) { const u = innerUrl({ mime: 'image/jpeg', data: still }, px); if (u) return u; }
  // 큰 그림은 사진 · 동영상이면 JPEG로 건네 훨씬 가볍게 한다 (투명한 부분이 있을 수 있는 종류는 그대로 PNG)
  const url = (img) => (px > 400 && /\.(jpe?g|heic|heif|tiff?|mov|mp4|m4v|avi|mkv|webm|dng|cr2|cr3|nef|arw|raf|orf|rw2)$/i.test(p) ? `data:image/jpeg;base64,${img.toJPEG(84).toString('base64')}` : img.toDataURL());
  if (IS_MAC) {
    try {
      const img = await nativeImage.createThumbnailFromPath(p, { width: px, height: px });
      if (!img.isEmpty()) return url(img);
    } catch { /* 미리보기를 만들 수 없는 종류 → 아이콘으로 */ }
  } else {
    const img = nativeImage.createFromPath(p); // 개발용 환경(리눅스)에서도 사진은 사진으로 보이게
    if (!img.isEmpty()) return url(img.resize({ width: Math.min(px, img.getSize().width) }));
  }
  // 여기까지 오는 것은 그사이 없어졌거나 볼 권한이 없는 파일이다.
  // 맥에서 'large'를 부탁하면 오류가 나는 것이 아니라 앱이 통째로 꺼진다. 32점 아이콘을 크게 늘리면 흐리므로 큰 자리에는 말끔의 그림을 쓴다
  if (IS_MAC && px > 160) return null;
  try {
    const img = await app.getFileIcon(p, { size: IS_MAC || px <= 100 ? 'normal' : 'large' });
    return img.isEmpty() ? null : img.toDataURL();
  } catch {
    return null;
  }
});

// 맥의 훑어보기(Quick Look)로 내용을 확인
// 맥이 그리지 못하는 종류는 파일 속 대표 이미지를 잠깐 꺼내 두고 그것을 보여준다 (앱을 끄면 지운다)
let lookDir = null;
async function innerFile(p) {
  const inner = await embeddedImage(p);
  if (!inner) return null;
  if (!lookDir) lookDir = await fsp.mkdtemp(path.join(app.getPath('temp'), 'malkkeum-look-'));
  for (const old of await fsp.readdir(lookDir)) await fsp.rm(path.join(lookDir, old), { force: true });
  const ext = { 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' }[inner.mime] || inner.mime.slice(6);
  const file = path.join(lookDir, `${Date.now()}.${ext}`);
  await fsp.writeFile(file, inner.data);
  return file;
}
app.on('will-quit', () => { if (lookDir) try { fs.rmSync(lookDir, { recursive: true, force: true }); } catch { /* 임시 폴더라 맥이 나중에 치운다 */ } });
const maySee = (p) => typeof p === 'string' && (lastScan.known.has(p) || folderSeen.has(p) || peekSeen.has(p) || diskMap.has(p));
/** 폴더 안에 든 그림 몇 장. 화면에 나온 폴더만 살펴본다 */
ipcMain.handle('folder:faces', async (_e, dir) => {
  if (!maySee(dir)) return [];
  const list = await facesOf(dir).catch(() => []);
  for (const p of list) faceSeen.add(p);
  return list;
});
ipcMain.handle('files:preview', async (_e, p) => {
  if (!maySee(p) || !win) return false;
  if (video.isVideo(p)) { const v = await video.play(p); if (v) return v; } // 훑어보기가 열지 못하는 동영상은 말끔 안에서 재생한다
  if (!IS_MAC) return false;
  const inner = await innerFile(p).catch(() => null);
  if (inner) win.previewFile(inner, path.basename(p)); else win.previewFile(p);
  return true;
});
ipcMain.handle('files:previewEnd', () => { video.stop(); return true; });
ipcMain.on('film:open', (_e, id, p, want) => { if (maySee(p) && video.isVideo(p)) video.film(id, p, want, (m) => send('film:data', m)); else send('film:data', { id, t: 'cannot' }); });
ipcMain.on('film:ask', (_e, id, m) => video.ask(id, m));
ipcMain.on('film:end', (_e, id) => video.endFilm(id));

ipcMain.handle('trash:open', async () => {
  await shell.openPath(path.join(HOME, '.Trash'));
  return true;
});

// Finder에 휴지통 비우기를 부탁한다. Finder를 앞으로 불러와야 "정말 비울까요?" 확인 창이 보인다.
function askFinderToEmptyTrash() {
  const script = ['tell application "Finder"', 'activate', 'with timeout of 280 seconds', 'empty trash', 'end timeout', 'end tell'];
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', script.flatMap((l) => ['-e', l]), { timeout: 300000 }, (err, _out, stderr) => {
      if (!err) return resolve({ ok: true });
      resolve({ ok: false, why: classifyFinderError(err, String(stderr || '')) });
    });
  });
}

const EMPTY_REASONS = {
  automation: '말끔이 Finder에 요청하도록 허용되어 있지 않아요.',
  timeout: 'Finder가 응답하지 않았어요. Finder에 확인 창이 떠 있는지 봐 주세요.',
  'finder-down': 'Finder가 실행 중이 아니에요.',
  unknown: 'Finder가 휴지통을 비우지 못했어요. 사용 중인 파일이 있을 수 있어요.',
};

ipcMain.handle('trash:empty', async () => {
  if (!IS_MAC) return { ok: false, why: 'unsupported', reason: '맥에서만 쓸 수 있어요' };
  const finder = await askFinderToEmptyTrash();
  if (finder.ok) { if (win) win.focus(); diskMap.emptied(); return { ok: true, via: 'finder' }; }
  if (win) win.focus();
  if (finder.why === 'cancelled') return { ok: false, why: 'cancelled', reason: 'Finder에서 취소했어요.' };
  // Finder를 쓸 수 없으면 휴지통 폴더를 직접 비운다 (전체 디스크 접근 권한이 있을 때만 가능)
  const direct = await emptyTrashDir(HOME);
  if (direct.ok) diskMap.emptied();
  if (direct.ok) return { ok: true, via: 'direct', removed: direct.removed, failed: direct.failed };
  return { ok: false, why: finder.why, reason: EMPTY_REASONS[finder.why] || EMPTY_REASONS.unknown };
});

ipcMain.handle('app:openAutomationSettings', async () => {
  if (IS_MAC) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_Automation');
  return true;
});

// ---------- 파일 종류: 확장자로 찾기 ----------
const baseName = (p) => p.slice(p.lastIndexOf('/') + 1);
const koCollator = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
filter.nameKinds(filetypes.TYPE_GROUPS);
let typedCache = null; // 같은 조건으로 다시 물으면 정렬을 또 하지 않는다
// 파일이 수십만 개여도 글자를 칠 때마다 바로 답하도록, 검색할 글은 확장자 목록마다 한 번만 만들어 둔다
const typeHays = new WeakMap();
const haysOf = (list) => { let t = typeHays.get(list); if (!t) { t = list.map((f) => filter.hay(f.path, HOME)); typeHays.set(list, t); } return t; };
function typedFiles({ exts, query, sort, filter: where }) {
  const list = (Array.isArray(exts) ? exts : []).filter((e) => typeof e === 'string' && filetypes.EXT_SET.has(e)).sort();
  const ws = typeof query === 'string' ? filter.words(query) : [];
  const cond = where && typeof where === 'object' ? { size: where.size, date: where.date, place: where.place, repo: !!where.repo } : null;
  const key = JSON.stringify([list, ws, sort || null, cond]);
  const now = Date.now();
  if (typedCache && typedCache.key === key) return typedCache.files;
  let files = [];
  for (const e of list) {
    const all = lastScan.typeFiles.get(e) || [];
    const hays = ws.length ? haysOf(all) : null;
    all.forEach((f, i) => { if ((!hays || filter.has(hays[i], ws)) && filter.passes(f, cond, HOME, now)) files.push(f); });
  }
  if (sort) {
    const dir = sort.dir > 0 ? 1 : -1;
    const by = sort.key === 'name' ? (a, b) => koCollator.compare(baseName(a.path), baseName(b.path))
      : sort.key === 'kind' ? (a, b) => koCollator.compare(filter.kindOf(a.path), filter.kindOf(b.path)) || koCollator.compare(baseName(a.path), baseName(b.path))
        : sort.key === 'date' ? (a, b) => a.mtimeMs - b.mtimeMs : (a, b) => a.size - b.size;
    files = files.sort((a, b) => by(a, b) * dir);
  }
  typedCache = { key, files };
  return files;
}
// 화면에 건넨 파일만 '지워도 되는 후보'로 기억한다
const rememberTyped = (files) => { for (const f of files) if (!lastScan.known.has(f.path)) lastScan.known.set(f.path, { size: f.size, mtimeMs: f.mtimeMs }); };

ipcMain.handle('types:list', (_e, o = {}) => {
  const files = typedFiles(o);
  const limit = Math.min(5000, Math.max(1, Number(o.limit) || 100));
  const items = files.slice(0, limit);
  rememberTyped(items);
  return { items, total: files.length, totalSize: files.reduce((n, f) => n + f.size, 0), repos: files.some((f) => f.repo) };
});
ipcMain.handle('types:all', (_e, o = {}) => {
  const files = typedFiles({ exts: o.exts, query: o.query, sort: null, filter: o.filter });
  rememberTyped(files);
  return files.map((f) => [f.path, f.size, f.repo ? 1 : 0]);
});
// 위치 필터에 보여줄 위치별 개수와, 프로젝트 폴더 안의 파일이 있는지
ipcMain.handle('types:places', (_e, o = {}) => {
  const files = typedFiles({ exts: o.exts, query: o.query, sort: null, filter: { ...(o.filter || {}), place: 'all' } });
  return filter.countPlaces(files, HOME);
});
ipcMain.handle('types:summary', () => filetypes.summarize(lastScan.typeFiles));

// ---------- 비슷한 사진 ----------
// 사진마다 아주 작은 그림을 만들어 요약(768바이트)으로 바꾸고, 요약끼리 견준다.
// 한 번 만든 요약은 저장해 두어 다음에는 새 사진만 살핀다. 사진은 이 맥 밖으로 나가지 않는다.
const photos = { run: 0, items: null, pixels: null, marks: null };
const PHOTO_MIN = 100 * 1000; // 이보다 작은 그림(아이콘 등)은 비교하지 않는다
const markKey = (f) => `${f.path}\0${f.size}:${f.mtimeMs}`;

async function loadMarks() {
  if (photos.marks) return photos.marks;
  const marks = new Map();
  const saved = await store.readBlob(DATA_DIR, store.FILES.photos);
  if (saved && saved.pixels.length === saved.keys.length * similar.PIX) {
    saved.keys.forEach((k, i) => marks.set(k, { px: saved.pixels.subarray(i * similar.PIX, (i + 1) * similar.PIX), ratio: saved.ratios[i] }));
  }
  photos.marks = marks;
  return marks;
}
async function saveMarks(files) {
  const have = files.filter((f) => photos.marks.has(markKey(f)));
  const pixels = new Uint8Array(have.length * similar.PIX);
  have.forEach((f, i) => pixels.set(photos.marks.get(markKey(f)).px, i * similar.PIX));
  await store.writeBlob(DATA_DIR, store.FILES.photos, { keys: have.map(markKey), ratios: have.map((f) => photos.marks.get(markKey(f)).ratio), pixels }).catch(() => {});
}
/** 사진 한 장의 요약. 열 수 없는 사진이면 null */
async function markOf(p) {
  let timer;
  try {
    const make = IS_MAC ? nativeImage.createThumbnailFromPath(p, { width: 64, height: 64 }) : Promise.resolve(nativeImage.createFromPath(p));
    // 망가진 사진 하나 때문에 전체가 멈추지 않게, 오래 걸리면 건너뛴다
    const img = await Promise.race([make, new Promise((_r, no) => { timer = setTimeout(() => no(new Error('timeout')), 15000); })]);
    if (img.isEmpty()) return null;
    const { width, height } = img.getSize();
    const px = similar.shrink(img.resize({ width: 32, height: 32, quality: 'good' }).toBitmap());
    return px && { px, ratio: width / height };
  } catch { return null; } finally { clearTimeout(timer); }
}
// 맥은 열 수 없는 사진에 오류를 내지 않고 파일 아이콘을 대신 준다. 그대로 두면 서로 다른 깨진 사진이
// 똑같은 그림으로 보여 한 묶음이 되므로, 확장자마다 그 아이콘이 어떤 그림인지 먼저 알아 두고 걸러 낸다.
async function stockIcons(exts) {
  const out = new Map();
  if (!IS_MAC) return out;
  const dir = await fsp.mkdtemp(path.join(app.getPath('temp'), 'malkkeum-icon-')).catch(() => null);
  if (!dir) return out;
  try {
    await mapLimit([...exts], 6, async (e) => {
      const p = path.join(dir, `x.${e}`);
      await fsp.writeFile(p, 'x'.repeat(64));
      const m = await markOf(p);
      if (m) out.set(e, m.px);
    });
  } catch { /* 못 만들면 머리글 확인만으로 가려낸다 */ } finally { await fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
  return out;
}
/** 비교할 사진들. 완전히 똑같은 사본은 '중복 파일'에서 다루므로 하나만 넣는다 */
function photoFiles() {
  const copies = new Set(lastScan.dupGroups.flatMap((g) => g.files.filter((f) => f.path !== g.keep).map((f) => f.path)));
  const out = [];
  for (const [e, arr] of lastScan.typeFiles) {
    if (similar.PHOTO_EXTS.has(e)) for (const f of arr) if (f.size >= PHOTO_MIN && !copies.has(f.path)) out.push(f);
  }
  return out;
}
function groupPhotos(level) {
  return new Promise((resolve) => {
    const w = new Worker(path.join(__dirname, 'photo-worker.js'), { workerData: { items: photos.items, pixels: photos.pixels, level: level === 'near' ? 'near' : 'same' } });
    w.on('message', (m) => resolve(m.error ? null : m));
    w.on('error', () => resolve(null));
    w.on('exit', () => resolve(null));
  });
}
/** 치운 사진을 비교 목록에서도 뺀다. 그래야 비슷한 정도를 바꿔 다시 묶을 때 되살아나지 않는다 */
function dropPhotos(goneNow) {
  if (!photos.items) return;
  const left = photos.items.map((f, i) => i).filter((i) => !goneNow(photos.items[i].path));
  if (left.length === photos.items.length) return;
  const pixels = new Uint8Array(left.length * similar.PIX);
  left.forEach((from, to) => pixels.set(photos.pixels.subarray(from * similar.PIX, (from + 1) * similar.PIX), to * similar.PIX));
  photos.items = left.map((i) => photos.items[i]);
  photos.pixels = pixels;
}
async function photoResult(level, run) {
  const res = await groupPhotos(level);
  if (!res || run !== photos.run) return null;
  for (const g of res.groups) for (const f of g.files) if (!lastScan.known.has(f.path)) lastScan.known.set(f.path, { size: f.size, mtimeMs: f.mtimeMs });
  return { ...res, looked: photos.items.length };
}
ipcMain.handle('photos:count', () => photoFiles().length);
ipcMain.handle('photos:scan', async (_e, level) => {
  const run = ++photos.run;
  const files = photoFiles();
  const marks = await loadMarks();
  let done = 0;
  let tick = 0;
  const fresh = files.filter((f) => !marks.has(markKey(f)));
  await mapLimit(fresh, 6, async (f) => {
    if (run !== photos.run) return;
    const m = await markOf(f.path);
    if (m) marks.set(markKey(f), m);
    done++;
    if (run === photos.run && Date.now() - tick > 100) { tick = Date.now(); send('photos:progress', { done: files.length - fresh.length + done, total: files.length }); }
  });
  if (fresh.length) await saveMarks(files); // 중간에 멈춰도 여기까지 한 일은 다음에 이어 쓴다
  if (run !== photos.run) return null;
  // 전에 저장해 둔 요약에도 아이콘이 섞여 있을 수 있어 쓸 때마다 거른다
  const extOf = (p) => path.extname(p).slice(1).toLowerCase();
  const stock = await stockIcons(new Set(files.map((f) => extOf(f.path))));
  if (run !== photos.run) return null;
  const usable = files.filter((f) => { const m = marks.get(markKey(f)); return m && !similar.isStock(m.px, stock.get(extOf(f.path))); });
  photos.items = usable.map((f) => ({ path: f.path, size: f.size, mtimeMs: f.mtimeMs, ratio: marks.get(markKey(f)).ratio, ...(f.repo ? { repo: true } : null) }));
  photos.pixels = new Uint8Array(usable.length * similar.PIX);
  usable.forEach((f, i) => photos.pixels.set(marks.get(markKey(f)).px, i * similar.PIX));
  return photoResult(level, run);
});
ipcMain.handle('photos:group', (_e, level) => (photos.items ? photoResult(level, photos.run) : null));
ipcMain.handle('photos:cancel', () => { photos.run++; return true; });

// ---------- 최적화 ----------
// 명령을 실행해 결과 글자를 돌려준다. 실패하면 빈 글자 (없는 명령이거나 권한이 없는 경우).
function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (err, out) => resolve(err ? '' : String(out)));
  });
}
let lastProcs = new Map();   // 이름 → 마지막으로 보여준 프로그램 (종료 요청 검증용)
let lastStartup = new Map(); // id → 마지막으로 보여준 자동 실행 항목

ipcMain.handle('opt:health', async () => {
  let disk = null;
  try { const s = await fsp.statfs(HOME); disk = { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch { /* 없음 */ }
  let memFreePct = Math.round((os.freemem() / os.totalmem()) * 100);
  let swapUsed = null;
  let battery = null;
  if (IS_MAC) {
    // 맥은 남는 메모리를 일부러 캐시로 채우므로, 맥이 직접 계산한 '여유 비율'을 쓴다
    const [mp, sw, bat] = await Promise.all([
      run('/usr/bin/memory_pressure', []), run('/usr/sbin/sysctl', ['vm.swapusage']),
      run('/usr/sbin/system_profiler', ['SPPowerDataType', '-json'], 20000),
    ]);
    const pct = opt.parseMemoryFree(mp);
    if (pct != null) memFreePct = pct;
    swapUsed = opt.parseSwapUsed(sw);
    battery = opt.parseBattery(bat);
  }
  return opt.healthChecks({ disk, uptimeSec: os.uptime(), memFreePct, swapUsed, battery });
});

ipcMain.handle('opt:processes', async () => {
  const out = await run('/bin/ps', ['-Aeo', 'pid,user,pcpu,rss,comm']);
  const groups = opt.parsePs(out, os.userInfo().username).filter((g) => !g.pids.includes(process.pid));
  lastProcs = new Map(groups.map((g) => [g.name, g]));
  const cores = os.cpus().length || 1;
  return { cores, totalMem: os.totalmem(), items: groups };
});

// 앱에게 "종료해 주세요"라고 정중히 요청한다. 저장 안 한 문서가 있으면 앱이 직접 물어본다. (강제 종료는 하지 않는다)
ipcMain.handle('opt:quit', async (_e, name) => {
  const g = lastProcs.get(name);
  if (!g || !g.canQuit) return { ok: false, reason: '종료할 수 없는 프로그램이에요' };
  if (!IS_MAC) return { ok: false, reason: '맥에서만 쓸 수 있어요' };
  const script = ['on run argv', 'tell application (item 1 of argv) to quit', 'end run'];
  return new Promise((resolve) => {
    execFile('/usr/bin/osascript', [...script.flatMap((l) => ['-e', l]), '--', g.name], { timeout: 20000 }, (err, _o, stderr) => {
      if (!err) return resolve({ ok: true });
      const why = classifyFinderError(err, String(stderr || ''));
      resolve({ ok: false, why, reason: why === 'automation' ? '말끔이 다른 앱에 요청하도록 허용되어 있지 않아요' : '앱이 응답하지 않았어요' });
    });
  });
});

async function readPlist(file) {
  if (IS_MAC) {
    // 맥의 plist는 사람이 읽을 수 없는 형식일 수 있어 plutil로 바꿔 읽는다
    const json = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file]);
    if (json) { try { return JSON.parse(json); } catch { /* 아래 방법으로 */ } }
  }
  return opt.parsePlistXml(await fsp.readFile(file, 'utf8'));
}

async function collectStartup() {
  const items = [];
  if (IS_MAC) {
    // 로그인 항목: 맥을 켜면 함께 열리는 앱
    const script = ['tell application "System Events"', 'set out to ""', 'repeat with li in login items',
      'set out to out & (name of li) & "\t" & (path of li) & "\n"', 'end repeat', 'return out', 'end tell'];
    const out = await run('/usr/bin/osascript', script.flatMap((l) => ['-e', l]), 20000);
    for (const line of out.split('\n')) {
      const [name, p] = line.split('\t');
      if (name && name.trim()) items.push({ id: 'login:' + name.trim(), kind: 'login', scope: 'user', name: name.trim(), detail: (p || '').trim().replace(/^\/Users\/[^/]+/, '~') });
    }
  }
  items.push(...await opt.listLaunchItems(path.join(HOME, 'Library', 'LaunchAgents'), readPlist, 'user'));
  if (IS_MAC) {
    items.push(...await opt.listLaunchItems('/Library/LaunchAgents', readPlist, 'system'));
    items.push(...await opt.listLaunchItems('/Library/LaunchDaemons', readPlist, 'system'));
  }
  // 수상한 항목에는 이유를 붙여 둔다 (보안 점검과 같은 기준)
  const found = await mapLimit(sec.suspiciousLaunchItems(items), 4, async (s) => {
    // 처음 보는 숨김 폴더라도, 만든 곳이 애플에 등록된 정식 서명이 있는 프로그램이면 수상하다고 하지 않는다
    if (IS_MAC && s.level === 'check' && s.program
      && sec.parseSignature(await runAll('/usr/bin/codesign', ['-dv', '--verbose=2', s.program], 8000)) === 'signed') return null;
    return s;
  });
  const why = new Map(found.filter(Boolean).map((s) => [s.id, s]));
  for (const it of items) if (why.has(it.id)) { it.suspect = why.get(it.id).reason; it.suspectLevel = why.get(it.id).level; }
  lastStartup = new Map(items.map((i) => [i.id, i]));
  return items;
}
ipcMain.handle('opt:startup', collectStartup);

// 명령의 답을 성공·실패와 상관없이 그대로 읽는다 (꺼짐을 실패 코드로 알려주는 명령이 있어서)
function runAll(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024 }, (_err, out, errOut) => resolve(`${out || ''}\n${errOut || ''}`.trim()));
  });
}
// 보안 점검: 맥의 기본 보호 기능과 눈에 띄는 위험 신호만 살핀다. 아무것도 바꾸지 않는다.
ipcMain.handle('opt:security', async () => {
  const startup = await collectStartup();
  const input = { gatekeeper: null, sip: null, fileVault: null, firewall: null, profiles: null, unsigned: null,
    suspicious: startup.filter((i) => i.suspect).map((i) => ({ ...i, reason: i.suspect, level: i.suspectLevel })) };
  if (IS_MAC) {
    const [gk, sip, fv, fw, pf] = await Promise.all([
      runAll('/usr/sbin/spctl', ['--status']), runAll('/usr/bin/csrutil', ['status']), runAll('/usr/bin/fdesetup', ['status']),
      runAll('/usr/libexec/ApplicationFirewall/socketfilterfw', ['--getglobalstate']), runAll('/usr/bin/profiles', ['list']),
    ]);
    Object.assign(input, { gatekeeper: sec.parseGatekeeper(gk), sip: sec.parseSip(sip), fileVault: sec.parseFileVault(fv),
      firewall: sec.parseFirewall(fw), profiles: sec.parseProfiles(pf) });
    // 서명이 없는 앱 (말끔 자신은 뺀다)
    const bundles = (await apps.findAppBundles(APP_DIRS())).filter((p) => !process.execPath.startsWith(p + path.sep));
    const kinds = await mapLimit(bundles, 6, async (p) => ({ name: path.basename(p, '.app'), kind: sec.parseSignature(await runAll('/usr/bin/codesign', ['-dv', '--verbose=2', p], 20000)) }));
    input.unsigned = kinds.filter((k) => k.kind === 'none' || k.kind === 'adhoc').sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }
  return sec.securityChecks(input);
});
ipcMain.handle('opt:openSecuritySettings', async () => {
  if (IS_MAC) await shell.openExternal('x-apple.systempreferences:com.apple.preference.security');
});

// 자동 실행 끄기. 설정 파일을 휴지통으로 옮기므로, 다시 켜려면 휴지통에서 꺼내면 된다.
ipcMain.handle('opt:disable', async (_e, id) => {
  const it = lastStartup.get(id);
  if (!it || it.scope !== 'user') return { ok: false, reason: '여기서 끌 수 없는 항목이에요' };
  if (it.kind === 'login') {
    if (!IS_MAC) return { ok: false, reason: '맥에서만 쓸 수 있어요' };
    const script = ['on run argv', 'tell application "System Events" to delete login item (item 1 of argv)', 'end run'];
    return new Promise((resolve) => {
      execFile('/usr/bin/osascript', [...script.flatMap((l) => ['-e', l]), '--', it.name], { timeout: 20000 }, (err) => {
        if (!err) lastStartup.delete(id);
        resolve(err ? { ok: false, reason: '로그인 항목을 지우지 못했어요. 시스템 설정에서 꺼 주세요.' } : { ok: true });
      });
    });
  }
  const dir = path.join(HOME, 'Library', 'LaunchAgents');
  if (path.dirname(it.path) !== dir || !it.path.endsWith('.plist')) return { ok: false, reason: '여기서 끌 수 없는 항목이에요' };
  if (IS_MAC) await run('/bin/launchctl', ['bootout', `gui/${os.userInfo().uid}`, it.path]); // 지금 실행 중이면 멈춘다
  try {
    await shell.trashItem(it.path);
    lastStartup.delete(id);
    return { ok: true };
  } catch (e) {
    return { ok: false, reason: `설정 파일을 휴지통으로 옮기지 못했어요 (${String((e && e.message) || '').slice(0, 100)})` };
  }
});

ipcMain.handle('opt:openLoginSettings', async () => {
  if (IS_MAC) await shell.openExternal('x-apple.systempreferences:com.apple.LoginItems-Settings.extension');
  return true;
});

// ---------- 앱: 안 쓰는 앱 · 지운 앱의 찌꺼기 ----------
let lastApps = new Map();      // 경로 → 마지막으로 보여준 앱 (삭제 요청 검증용)
let lastLeftovers = new Map(); // 경로 → 마지막으로 보여준 찌꺼기
let installed = [];            // 설치된 모든 앱 { path, id } (형제 앱의 파일을 구분하는 데 쓴다)
const idsExcept = (appPath) => installed.filter((x) => x.path !== appPath && x.id).map((x) => x.id);

async function readAppInfo(appPath) {
  const file = path.join(appPath, 'Contents', 'Info.plist');
  let info = { id: null, name: null };
  try {
    const buf = await fsp.readFile(file);
    if (buf.subarray(0, 6).toString('latin1') === 'bplist') {
      // 사람이 읽을 수 없는 형식이면 맥의 도구로 필요한 값만 꺼낸다
      const get = (k) => run('/usr/bin/plutil', ['-extract', k, 'raw', '-o', '-', file]).then((v) => v.trim() || null);
      const [id, dn, n] = await Promise.all([get('CFBundleIdentifier'), get('CFBundleDisplayName'), get('CFBundleName')]);
      info = { id, name: dn || n };
    } else info = apps.parseInfoPlistXml(buf.toString('utf8'));
  } catch { /* Info.plist가 없는 앱 */ }
  return { id: info.id, name: info.name || path.basename(appPath, '.app') };
}
async function mapLimit(list, n, fn) {
  const out = new Array(list.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
    while (i < list.length) { const k = i++; out[k] = await fn(list[k], k); }
  }));
  return out;
}
// 폴더 크기: 맥·리눅스 공통의 du로 빠르게 재고, 안 되면 직접 센다
async function sizeOf(p) {
  const out = await run('/usr/bin/du', ['-sk', p], 120000);
  const kb = parseInt(out, 10);
  if (Number.isFinite(kb)) return kb * 1024;
  return (await dirSize(p)).size;
}
const APP_DIRS = () => ['/Applications', path.join(HOME, 'Applications')];

// 1단계: 앱 이름과 관련 파일만 빠르게 모아 목록을 먼저 보여준다
ipcMain.handle('apps:list', async () => {
  const bundles = await apps.findAppBundles(APP_DIRS());
  const infos = await mapLimit(bundles, 12, async (p) => ({ path: p, ...(await readAppInfo(p)) }));
  installed = infos.map(({ path: p, id }) => ({ path: p, id }));
  const list = await mapLimit(infos, 12, async ({ path: p, ...info }) => {
    // 애플 기본 앱과 말끔 자신은 목록에 넣지 않는다 (더 알아볼 필요도 없다)
    if (!apps.canRemoveApp(p, HOME, info)) return null;
    // 관련 파일은 우선 이름으로 찾고, 개발사 묶음은 세부 확인(2단계)에서 더한다
    const related = await apps.findRelated({ home: HOME, app: info, otherIds: idsExcept(p) });
    return { path: p, name: info.name, id: info.id, related };
  });
  const shown = list.filter(Boolean);
  lastApps = new Map(shown.map((a) => [a.path, a]));
  return shown;
});

// 2단계: 앱 하나의 마지막 사용일과 용량. 시간이 걸릴 수 있어 화면이 앱마다 따로 요청한다
ipcMain.handle('apps:detail', async (_e, appPath) => {
  const a = lastApps.get(appPath);
  if (!a) return null;
  let lastUsed = null;
  if (IS_MAC) lastUsed = apps.parseMdlsDate(await run('/usr/bin/mdls', ['-name', 'kMDItemLastUsedDate', '-raw', a.path], 5000));
  const size = await sizeOf(a.path);
  // 앱 서명에서 개발사 번호를 읽어 둔다 (같은 개발사 묶음 보관함을 찾는 데 쓴다)
  if (IS_MAC && a.team === undefined) {
    a.team = await new Promise((resolve) => {
      execFile('/usr/bin/codesign', ['-dv', '--verbose=2', a.path], { timeout: 8000 }, (_err, out, stderr) => resolve(apps.parseTeamId(`${out}\n${stderr}`)));
    });
  }
  let relatedSize = 0;
  for (const r of a.related) { r.size = await sizeOf(r.path); relatedSize += r.size; }
  Object.assign(a, { lastUsed, size, relatedSize, unused: apps.isUnused(lastUsed) });
  return { lastUsed, size, relatedSize, unused: a.unused, related: a.related };
});

ipcMain.handle('apps:leftovers', async () => {
  // 지금 설치된 모든 앱(시스템 앱 포함)을 기준으로, 주인이 없는 것만 찾는다
  const bundles = await apps.findAppBundles([...APP_DIRS(), '/System/Applications', '/System/Library/CoreServices/Applications']);
  const ids = (await mapLimit(bundles, 8, (p) => readAppInfo(p))).map((i) => i.id).filter(Boolean);
  const found = await apps.findLeftovers(HOME, ids);
  const items = (await mapLimit(found, 4, async (f) => ({ ...f, size: await sizeOf(f.path) }))).filter((f) => f.size >= 50 * 1000);
  items.sort((a, b) => b.size - a.size);
  lastLeftovers = new Map(items.map((i) => [i.path, i]));
  return items;
});

// 삭제 확인 창에 보여줄 관련 파일 (개발사 묶음 보관함 포함 여부까지 반영한 최종 목록)
ipcMain.handle('apps:related', async (_e, appPath) => {
  const a = lastApps.get(appPath);
  if (!a) return [];
  const others = [...lastApps.values()].filter((x) => x.path !== a.path);
  const teamsKnown = others.every((x) => x.team !== undefined);
  const found = await apps.findRelated({ home: HOME, app: teamsKnown ? a : { ...a, team: null }, otherIds: idsExcept(a.path), otherTeams: others.map((x) => x.team).filter(Boolean) });
  return mapLimit(found, 4, async (r) => ({ ...r, size: await sizeOf(r.path) }));
});

ipcMain.handle('apps:trash', async (_e, appPath, withRelated) => {
  const a = lastApps.get(appPath);
  if (!a || !apps.canRemoveApp(a.path, HOME, a)) return { ok: false, reason: '지울 수 없는 앱이에요' };
  // 실행 중인 앱은 지우지 않는다
  const running = opt.parsePs(await run('/bin/ps', ['-Aeo', 'pid,user,pcpu,rss,comm']), os.userInfo().username)
    .some((g) => g.isApp && g.name === path.basename(a.path, '.app'));
  if (running) return { ok: false, reason: '앱이 실행 중이에요. 먼저 종료한 뒤 다시 시도해 주세요.' };
  if (withRelated) {
    // 지우기 직전에 관련 파일을 한 번 더 찾는다. 다른 앱들의 개발사 번호가 모두 확인된 경우에만 묶음 보관함을 포함한다
    const others = [...lastApps.values()].filter((x) => x.path !== a.path);
    const teamsKnown = others.every((x) => x.team !== undefined);
    const fresh = await apps.findRelated({ home: HOME, app: teamsKnown ? a : { ...a, team: null }, otherIds: idsExcept(a.path), otherTeams: others.map((x) => x.team).filter(Boolean) });
    a.related = fresh.map((r) => ({ ...r, size: (a.related.find((o) => o.path === r.path) || {}).size }));
  }
  const targets = [a.path, ...(withRelated ? a.related.map((r) => r.path) : [])];
  const res = await moveToTrash(targets);
  const appGone = res.trashed.includes(a.path);
  if (appGone) { lastApps.delete(a.path); installed = installed.filter((x) => x.path !== a.path); }
  let freed = 0;
  if (appGone) freed += a.size || 0;
  if (withRelated) freed += res.trashed.filter((p) => p !== a.path).length === a.related.length ? (a.relatedSize || 0) : 0;
  return { ok: appGone, trashed: res.trashed.length, failed: res.failed, freed, needsPermission: res.needsPermission, reason: appGone ? null : (res.failed[0] && res.failed[0].reason) || '휴지통으로 옮기지 못했어요' };
});

ipcMain.handle('apps:trashLeftovers', async (_e, paths) => {
  if (!Array.isArray(paths)) return { trashed: [], failed: [], freed: 0 };
  const lib = path.join(HOME, 'Library') + path.sep;
  // 방금 보여준 찌꺼기 목록에 있고, 라이브러리 폴더 안에 있는 것만 옮긴다
  const okPaths = paths.filter((p) => typeof p === 'string' && lastLeftovers.has(p) && path.resolve(p) === p && p.startsWith(lib));
  const res = await moveToTrash(okPaths);
  let freed = 0;
  for (const p of res.trashed) { freed += lastLeftovers.get(p).size; lastLeftovers.delete(p); }
  return { trashed: res.trashed, failed: res.failed, freed, needsPermission: res.needsPermission };
});

// ---------- 맥 전체 지도 ----------
/** 앱 식별자 → 앱 이름. 폴더 이름(com.kakao.KakaoTalkMac)을 앱 이름으로 바꿔 보여주는 데 쓴다 */
async function appNames() {
  const infos = await mapLimit(await apps.findAppBundles(APP_DIRS()), 12, readAppInfo);
  return new Map(infos.filter((x) => x.id).map((x) => [x.id, x.name]));
}
const diskMap = require('./map')({ ipcMain, send, HOME, DATA_DIR, run, listApps: appNames });
const mover = require('./moveout')({
  ipcMain, send, HOME, run, shell, check: checkPaths, trash: trashChecked,
  awake: () => { const id = powerSaveBlocker.start('prevent-app-suspension'); return () => powerSaveBlocker.stop(id); },
});
app.on('will-quit', () => mover.stop());
/** 말끔 창을 앞으로 가져오고, view가 있으면 그 화면으로 간다 */
function showWindow(view) {
  if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); if (view) send('app:go', view); return; }
  createWindow();
  if (IS_MAC) { app.dock.show(); app.focus({ steal: true }); }
  if (view) win.webContents.once('did-finish-load', () => send('app:go', view));
}
const watch = require('./watch')({ app, Tray, Menu, Notification, nativeImage, powerMonitor, ipcMain, send, settings, diskMap, show: showWindow, hasWindow: () => !!win, openSettings: (u) => { if (IS_MAC) shell.openExternal(u); }, openUpdate: () => updates.open() });
const updates = require('./update')({ ipcMain, net, shell, version: app.getVersion(), send, settings, onFound: watch.found });

// 앱에서 직접 비워야 하는 것: 그 앱이나 설정을 열어 주기만 한다. 열 수 있는 것은 ways.js에 적힌 것뿐이다
ipcMain.handle('way:open', async (_e, id) => {
  const w = ways.WAYS.find((x) => x.id === id);
  if (!w || !IS_MAC) return false;
  if (w.open === 'icloud') return !(await shell.openPath(path.join(HOME, 'Library/Mobile Documents/com~apple~CloudDocs')));
  if (w.open === 'storage') { await shell.openExternal('x-apple.systempreferences:com.apple.settings.Storage'); return true; }
  return new Promise((ok) => { execFile('/usr/bin/open', ['-b', w.app], { timeout: 10000 }, (err) => ok(!err)); });
});
ipcMain.handle('app:copy', (_e, s) => { clipboard.writeText(String(s).slice(0, 300)); return true; });

ipcMain.handle('app:accent', () => (IS_MAC ? accentHex() : null));

// 맥은 '전체 디스크 접근 권한'이 있어야만 휴지통을 보여 준다. 그래서 휴지통을 읽어 보면 그 권한이 켜졌는지 바로 알 수 있다
ipcMain.handle('app:canSee', () => fsp.readdir(path.join(HOME, '.Trash')).then(() => true, (e) => e.code === 'ENOENT'));

ipcMain.handle('app:openPrivacySettings', async () => {
  if (process.platform === 'darwin') {
    await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles');
  }
  return true;
});

// 화면 맨 위 메뉴 막대 (한국어)
function buildMenu() {
  const template = [
    ...(IS_MAC ? [{
      label: '말끔',
      submenu: [
        { role: 'about', label: '말끔에 관하여' },
        { label: '새 버전 확인…', click: () => send('menu:update') },
        { type: 'separator' },
        { role: 'hide', label: '말끔 가리기' },
        { role: 'hideOthers', label: '기타 가리기' },
        { role: 'unhide', label: '모두 보기' },
        { type: 'separator' },
        { role: 'quit', label: '말끔 종료' },
      ],
    }] : []),
    {
      label: '파일',
      submenu: [
        { label: '검사 시작', accelerator: 'CmdOrCtrl+R', click: () => send('menu:scan') },
        { label: '선택한 항목을 휴지통으로 이동', accelerator: 'CmdOrCtrl+Backspace', click: () => send('menu:trash') },
        { type: 'separator' },
        { role: 'close', label: '윈도우 닫기' },
      ],
    },
    {
      label: '편집',
      submenu: [
        { label: '찾기', accelerator: 'CmdOrCtrl+F', click: () => send('menu:find') },
        { type: 'separator' },
        { role: 'cut', label: '오려두기' },
        { role: 'copy', label: '복사하기' },
        { role: 'paste', label: '붙여넣기' },
        { role: 'selectAll', label: '전체 선택' },
      ],
    },
    {
      label: '윈도우',
      submenu: [
        { role: 'minimize', label: '최소화' },
        { role: 'zoom', label: '확대/축소' },
        { role: 'togglefullscreen', label: '전체 화면' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.whenReady().then(() => {
  nativeTheme.themeSource = 'dark'; // 유리 위의 밝은 글자가 항상 잘 보이도록 어두운 재질로 고정
  buildMenu();
  video.start();
  watch.begin();
  updates.begin();
  // 맥을 켤 때 함께 시작했으면 창을 띄우지 않고 메뉴 막대에서만 지켜본다
  if (IS_MAC && watch.on && app.getLoginItemSettings().wasOpenedAtLogin) app.dock.hide(); else createWindow();
  if (IS_MAC) systemPreferences.on('accent-color-changed', () => send('app:accent-changed', accentHex()));
  app.on('activate', () => { if (!win) showWindow(null); });
});
app.on('window-all-closed', () => {
  stopWorker(); photos.run++;
  if (!watch.on) { app.quit(); return; }
  if (IS_MAC) app.dock.hide(); // 메뉴 막대에만 남는다
});
