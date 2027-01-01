'use strict';
// 지우지 않고 비우기: 고른 것을 다른 디스크로 옮기는 창과 이어지는 부분.
// 순서: 삭제 규칙으로 거르기 → 복사 → 똑같은지 확인 → 그 뒤로 바뀐 것은 빼기 → 원본을 휴지통으로(삭제 규칙을 처음부터 다시 거친다)
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { moveOut, markOf, weighAll, FOLDER, FAT_MAX, SPARE } = require('../core/moveout');
const { readPlist, judgeDisk } = require('../core/volumes');

const IS_MAC = process.platform === 'darwin';
const DISKUTIL = '/usr/sbin/diskutil';

/**
 * @param {{ipcMain, send, HOME, run, shell, awake, check: Function, trash: Function}} o
 * check: 옮겨도 되는 것만 거른다 · trash: 확인을 마친 원본을 휴지통으로 보낸다
 */
module.exports = function moveOutBridge({ ipcMain, send, HOME, run, shell, awake, check, trash }) {
  const fake = process.env.MALKKEUM_VOLUMES || null; // 시험용: 이 폴더 안의 폴더들을 외장 디스크로 여긴다
  const base = fake || '/Volumes';
  let seen = new Map(); // 창에 보여준 디스크만 옮길 곳으로 받는다
  let ctl = null;

  async function space(p) { const s = await fsp.statfs(p); return { free: s.bavail * s.bsize, total: s.blocks * s.bsize }; }
  /** 연결된 디스크. 쓸 수 없는 것은 까닭(why)을 붙인다 */
  async function disks() {
    if (!IS_MAC && !fake) return [];
    const names = (await fsp.readdir(base, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name);
    const [bootXml, listXml] = fake ? ['', ''] : await Promise.all([run(DISKUTIL, ['info', '-plist', '/System/Volumes/Data'], 20000), run(DISKUTIL, ['apfs', 'list', '-plist'], 20000)]);
    const boot = readPlist(bootXml) || {};
    const backups = new Set(((readPlist(listXml) || {}).Containers || []).flatMap((c) => c.Volumes || []).filter((v) => (v.Roles || []).includes('Backup')).map((v) => v.DeviceIdentifier));
    const out = await Promise.all(names.map(async (name) => {
      const at = path.join(base, name);
      let verdict = { fat: false, why: null };
      if (!fake) {
        const info = readPlist(await run(DISKUTIL, ['info', '-plist', at], 20000));
        verdict = judgeDisk(info, { boot, backup: !!info && (backups.has(info.DeviceIdentifier) || fs.existsSync(path.join(at, 'Backups.backupdb'))) });
        if (!verdict) return null;
      }
      const s = await space(at).catch(() => null); if (!s) return null;
      return { path: at, name, ...s, ...verdict, used: fs.existsSync(path.join(at, FOLDER)) };
    }));
    const list = out.filter(Boolean).sort((a, b) => !!a.why - !!b.why || b.free - a.free);
    seen = new Map(list.map((d) => [d.path, d]));
    return list;
  }

  // 옮길 것의 크기와 디스크 목록. 담을 수 없는 디스크에는 까닭을 붙인다
  ipcMain.handle('move:look', async (_e, paths, opts) => {
    const { ok, rejected } = await check(Array.isArray(paths) ? paths : [], opts);
    const [weight, list] = await Promise.all([weighAll(ok), disks()]);
    return { ok, rejected, ...weight, disks: list.map((d) => ({ ...d, why: d.why || (d.fat && weight.biggest > FAT_MAX ? '4GB가 넘는 파일을 담지 못하는 형식이에요 (FAT32)' : d.free < weight.size + SPARE ? '남은 공간이 모자라요' : null) })) };
  });

  ipcMain.handle('move:start', async (_e, paths, to, opts) => {
    const vol = seen.get(to);
    if (ctl || !vol || vol.why || !Array.isArray(paths)) return null;
    ctl = new AbortController();
    const rest = awake(); // 옮기는 동안 맥이 잠들지 않게
    try {
      const { ok, rejected } = await check(paths, opts);
      const res = await moveOut(ok, { home: HOME, vol, signal: ctl.signal, onProgress: (p) => send('move:progress', p) });
      // 복사하고 확인까지 마친 것만 원본을 휴지통으로 보낸다
      if (res.done.length) send('move:progress', { step: 'trash', part: 1 });
      // 여러 개를 옮기는 동안 앞에서 확인한 폴더에 새 파일이 생겼을 수 있다. 그런 것은 원본을 그대로 둔다
      const still = []; const left = new Map();
      for (const d of res.done) { if ((await markOf(d.from)) === d.mark) still.push(d.from); else left.set(d.from, '그 뒤에 내용이 바뀌었어요'); }
      const gone = still.length ? await trash(still, opts) : { trashed: [], failed: [], freed: 0 };
      for (const f of gone.failed) left.set(f.path, f.reason);
      const done = res.done.filter((d) => !left.has(d.from));
      return {
        trash: gone, stopped: res.stopped, disk: vol.name, done, size: done.reduce((n, d) => n + d.size, 0),
        // 복사는 됐지만 원본이 그대로 남은 것은 따로 알린다
        failed: [...rejected, ...res.failed, ...res.done.filter((d) => left.has(d.from)).map((d) => ({ path: d.from, reason: `복사는 끝났지만 원본은 그대로예요: ${left.get(d.from)}` }))],
      };
    } catch { return { crashed: true }; } finally { ctl = null; rest(); }
  });
  ipcMain.handle('move:cancel', () => { if (ctl) ctl.abort(); });
  ipcMain.handle('move:show', (_e, to) => { if (seen.has(to)) { const p = path.join(to, FOLDER); if (fs.existsSync(p)) shell.showItemInFolder(p); } });
  return { stop: () => { if (ctl) ctl.abort(); }, get busy() { return !!ctl; } };
};
