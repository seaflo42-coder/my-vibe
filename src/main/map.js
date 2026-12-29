'use strict';
// 맥 전체 지도: 재기, 저장해 두었다 다시 보여주기. 크기만 읽고 아무것도 바꾸지 않는다.
const fsp = require('fs/promises');
const path = require('path');
const os = require('os');
const { measure } = require('../core/disk');
const { describe } = require('../core/describe');
const { parseVolumes } = require('../core/volumes');
const store = require('../core/store');
const tree = require('../renderer/maptree');
const growth = require('../core/growth');

const FILE = 'disk-map.bin'; const PAST = 'disk-history.bin';
// 시험에서는 진짜 맥 대신 가짜 폴더를 최상위로 삼는다. 맥이 아니면 홈만 잰다
const BASE = process.env.MALKKEUM_ROOT || (process.platform === 'darwin' ? '' : null);

module.exports = function setup({ ipcMain, send, HOME, DATA_DIR, run, listApps }) {
  let job = null; // 재는 중이면 취소 손잡이
  let last = null; // 화면에 보여준 지도
  let past = null; // 예전에 잰 기록들
  let saving = null;

  /** '전체 디스크 접근 권한'이 켜져 있는지. 이 파일은 권한이 있어야만 열린다 */
  async function fullAccess() {
    if (process.platform !== 'darwin' || BASE) return true;
    const f = await fsp.open(path.join(HOME, 'Library/Application Support/com.apple.TCC/TCC.db'), 'r').catch(() => null);
    if (!f) return false;
    await f.close().catch(() => {}); return true;
  }
  async function disk() {
    try { const s = await fsp.statfs(HOME); return { total: s.blocks * s.bsize, free: s.bavail * s.bsize }; } catch { return { total: 0, free: 0 }; }
  }
  /** 맥이 따로 떼어 쓰는 공간(macOS, 메모리 대신 쓰는 파일 등)의 크기 */
  async function volumes() {
    if (process.platform !== 'darwin' || BASE) return [];
    const [info, list] = await Promise.all([run('/usr/sbin/diskutil', ['info', '-plist', '/System/Volumes/Data'], 20000), run('/usr/sbin/diskutil', ['apfs', 'list', '-plist'], 20000)]);
    return parseVolumes(info, list);
  }
  /** 잰 것 말고 남는 공간. 맥이 막아 두어 볼 수 없는 곳까지 숨기지 않고 보여준다 */
  function system(sum, used, vols) {
    const k = vols.filter((v) => v.s > 0);
    const known = k.reduce((n, v) => n + v.s, 0);
    const rest = used - sum - known;
    if (rest > 50e6) k.push({ n: 'unseen', s: rest, i: 1, t: '맥이 막아 두어 볼 수 없는 공간', w: '자동 백업 사본, 검색 자료처럼 맥이 스스로 관리하는 것이에요. 지울 수는 없지만 공간이 부족하면 맥이 알아서 줄여요' });
    k.sort((a, b) => b.s - a.s);
    const s = k.reduce((n, v) => n + v.s, 0);
    return s > 0 ? { n: 'system', s, c: 0, d: 1, k } : null;
  }

  async function history() { if (!past) past = (await store.readBlob(DATA_DIR, PAST)) || []; return past; }
  /** 화면에 건넬 것: 지도와, 견줄 수 있는 날짜들 */
  function view() {
    if (!last) return null;
    const before = (past || []).filter((s) => s.at < last.at - 60e3); const first = growth.pick(before, last.at);
    return { ...last, past: before.map((s) => ({ at: s.at, used: s.used })), cmp: first ? growth.compare(last, first) : null };
  }

  /** quiet: 메뉴 막대에서 지켜보는 동안 뒤에서 천천히 잰다. 직접 재기를 누르면 그쪽이 우선 */
  async function start({ quiet = false } = {}) {
    if (job && !(job.quiet && !quiet)) return null;
    if (job) job.abort();
    const me = job = new AbortController(); me.quiet = quiet;
    try {
      const full = await fullAccess(); const before = await disk();
      const [r, vols, names] = await Promise.all([
        measure({ home: HOME, base: BASE, full, workers: quiet ? 1 : Math.max(2, Math.min(6, os.cpus().length - 2)), signal: me.signal, onProgress: (p) => { if (job === me && !quiet) send('map:progress', { ...p, used: before.total - before.free }); } }),
        volumes().catch(() => []), listApps().catch(() => new Map())]);
      if (!r || me.signal.aborted) return null;
      const used = before.total - before.free; const sum = r.kinds.reduce((n, x) => n + x.s, 0);
      const sys = BASE === null ? null : system(sum, used, vols);
      const kinds = describe(r.kinds, { home: HOME, base: BASE, names });
      if (sys) kinds.push(sys);
      kinds.sort((a, b) => b.s - a.s);
      last = { at: Date.now(), total: before.total, free: before.free, used, kinds, files: r.files, ms: r.ms, full, locked: r.locked.length, stuck: r.stuck, over: Math.max(0, sum - used) };
      const list = await history();
      past = growth.thin([growth.snapshot(last), ...list]);
      // 디스크가 꽉 차 저장하지 못해도 결과는 보여준다
      await Promise.all([store.writeBlob(DATA_DIR, FILE, last), store.writeBlob(DATA_DIR, PAST, past)]).catch(() => {});
      send('map:changed', view());
      return view();
    } finally { if (job === me) job = null; }
  }
  ipcMain.handle('map:start', () => start());
  ipcMain.handle('map:cancel', () => { if (job) job.abort(); job = null; return true; });
  const latest = async () => { last = last || await store.readBlob(DATA_DIR, FILE); await history(); return last; };
  ipcMain.handle('map:load', async () => { await latest(); return view(); });
  /** 지난번에 잰 것보다 얼마나 늘었는지 한 줄로 (메뉴 막대용). 견줄 것이 없으면 null */
  async function grew() {
    if (!(await latest())) return null;
    const { cmp } = view(); if (!cmp) return null;
    const days = Math.round((last.at - cmp.at) / 864e5); const d = new Date(cmp.at); const top = cmp.spots[0];
    const way = top ? tree.follow(last.kinds, top.trail) : []; const node = way.length > 1 ? way[way.length - 1].node : null;
    return { at: cmp.at, day: days === 7 ? '지난주' : days <= 1 ? '어제' : `${d.getMonth() + 1}월 ${d.getDate()}일`, diff: last.used - cmp.used, name: node && top.g >= (last.used - cmp.used) / 2 ? node.t || node.n : null };
  }
  ipcMain.handle('map:compare', async (_e, at) => { const s = last && (await history()).find((x) => x.at === at && x.at < last.at); return s ? growth.compare(last, s) : null; });

  /** 말끔이 휴지통으로 옮긴 것을 지도에서도 옮긴다. 휴지통에 있는 동안은 공간을 그대로 차지한다 */
  function moved(items) {
    if (!last || !items.length) return;
    const gone = tree.drop(last.kinds, items); if (!gone.s && !gone.c) return;
    let t = last.kinds.find((x) => x.n === 'trash');
    if (!t) last.kinds.push(t = { n: 'trash', s: 0, c: 0, d: 1 });
    t.s += gone.s; t.c += gone.c; t.r = t.r || [0, 0]; t.r[0] += items.length; t.r[1] += gone.s;
    changed();
  }
  async function emptied() {
    if (!last) return;
    last.kinds = last.kinds.filter((x) => x.n !== 'trash');
    const d = await disk(); if (d.total) { last.free = d.free; last.used = d.total - d.free; }
    changed();
  }
  function changed() {
    last.kinds.sort((a, b) => b.s - a.s);
    send('map:changed', view());
    clearTimeout(saving); saving = setTimeout(() => store.writeBlob(DATA_DIR, FILE, last).catch(() => {}), 1500);
  }
  /** 화면이 보여준 지도 안의 항목인지 (Finder에서 보기 · 작은 그림을 허락하는 범위) */
  const has = (p) => { const f = last && tree.find(last.kinds, p); return !!f && f.exact; };
  return { stop: () => { if (job) job.abort(); }, start, latest, grew, moved, emptied, has, busy: () => !!job, last: () => last, disk };
};
