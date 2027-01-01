'use strict';
// 지우지 않고 비우기: 고른 것을 다른 디스크로 복사하고, 내용이 똑같은지 끝까지 확인한다.
// 여기서는 원본을 절대 건드리지 않는다. 확인을 마친 것만 돌려주고, 원본을 휴지통으로 보내는 일은 부르는 쪽의 삭제 규칙을 다시 거친다.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const FOLDER = '말끔에서 옮긴 파일';
const TEMP = '.malkkeum-옮기는 중';
const FAT_MAX = 4294967295; // FAT32는 파일 하나가 4GB를 넘지 못한다
const SPARE = 50e6; // 디스크를 끝까지 채우지 않게 남겨 둘 여유
const CHUNK = 4 * 1024 * 1024;

class Stop extends Error {}

/** 항목 안의 모든 파일 · 폴더 · 바로가기. rel: 항목 안에서의 자리 */
async function listAll(top, signal) {
  const out = []; const stack = [''];
  while (stack.length) {
    if (signal && signal.aborted) throw new Stop();
    const rel = stack.pop(); const p = rel ? path.join(top, rel) : top;
    const st = await fsp.lstat(p);
    const kind = st.isDirectory() ? 'dir' : st.isSymbolicLink() ? 'link' : st.isFile() ? 'file' : 'other';
    out.push({ rel, kind, size: kind === 'file' ? st.size : 0, blocks: st.blocks, mtimeMs: st.mtimeMs });
    if (kind === 'dir') for (const n of await fsp.readdir(p)) stack.push(rel ? path.join(rel, n) : n);
  }
  return out;
}

// Finder가 폴더를 열기만 해도 바뀌는 파일. 내용이 바뀐 것으로 치지 않는다
const viewOnly = (f) => f.rel.endsWith('.DS_Store') && (f.rel === '.DS_Store' || f.rel.endsWith('/.DS_Store'));
/** 안에 든 것의 지문: 파일이 하나라도 생기거나 없어지거나 고쳐지면 달라진다 */
function mark(list) {
  const lines = list.filter((f) => !viewOnly(f)).map((f) => (f.kind === 'dir' ? `${f.rel}\0d` : `${f.rel}\0${f.kind}\0${f.size}\0${f.mtimeMs}`)).sort();
  return crypto.createHash('sha1').update(lines.join('\n')).digest('hex');
}
/** 지금의 지문. 훑는 사이에도 바뀌고 있으면 null */
async function markOf(p, signal) { try { return mark(await listAll(p, signal)); } catch (e) { if (e instanceof Stop) throw e; return null; } }

/** 옮길 수 없는 까닭. 옮겨도 되면 null */
function whyNot(list, vol) {
  if (list.some((f) => f.kind === 'other')) return '특수한 파일이 들어 있어서 옮기지 않아요';
  // 이 맥에 내려받지 않은 클라우드 파일: 복사하려고 열면 오히려 이 맥으로 내려받게 된다
  if (list.some((f) => f.kind === 'file' && f.size >= 1e6 && f.blocks === 0)) return '클라우드에만 있는 파일이라, 이 맥의 공간을 차지하지 않아요';
  if (vol.fat && list.some((f) => f.size > FAT_MAX)) return '이 디스크는 4GB가 넘는 파일을 담지 못해요 (FAT32 형식)';
  return null;
}

/** 두 파일의 내용이 한 글자도 다르지 않은지 */
async function sameBytes(a, b, tick, signal) {
  const [x, y] = await Promise.all([fsp.open(a, 'r'), fsp.open(b, 'r')]).catch(() => [null, null]);
  if (!x || !y) { if (x) await x.close(); if (y) await y.close(); return false; }
  try {
    const A = Buffer.allocUnsafe(CHUNK); const B = Buffer.allocUnsafe(CHUNK);
    const fill = async (h, buf) => { let n = 0; while (n < CHUNK) { const r = (await h.read(buf, n, CHUNK - n, null)).bytesRead; if (!r) break; n += r; } return n; };
    for (;;) {
      if (signal && signal.aborted) throw new Stop();
      const [n, m] = await Promise.all([fill(x, A), fill(y, B)]);
      if (n !== m || A.compare(B, 0, n, 0, n) !== 0) return false;
      if (!n) return true;
      tick(n);
    }
  } finally { await Promise.all([x.close(), y.close()]).catch(() => {}); }
}

/** 복사본에 원본의 모든 것이 똑같이 들어 있는지. 다르면 false */
async function check(list, from, to, tick, signal) {
  for (const f of list) {
    if (signal && signal.aborted) throw new Stop();
    if (viewOnly(f)) continue;
    const a = f.rel ? path.join(from, f.rel) : from; const b = f.rel ? path.join(to, f.rel) : to;
    const st = await fsp.lstat(b).catch(() => null); if (!st) return false;
    if (f.kind === 'dir') { if (!st.isDirectory()) return false; continue; }
    if (f.kind === 'link') { if (!st.isSymbolicLink() || await fsp.readlink(a) !== await fsp.readlink(b)) return false; continue; }
    if (!st.isFile() || st.size !== f.size) return false;
    if (!(await sameBytes(a, b, tick, signal))) return false;
    const now = await fsp.lstat(a).catch(() => null);
    if (!now || now.size !== f.size || now.mtimeMs !== f.mtimeMs) return false; // 복사하는 사이 원본이 바뀜
  }
  return true;
}

/**
 * 맥의 도구로 복사한다. 꼬리표 · 아이콘 · 만든 날짜까지 그대로 따라간다.
 * nocache: 적은 내용을 맥의 메모리에 남기지 않는다. 그래야 확인할 때 메모리가 아니라 디스크에서 다시 읽는다
 */
function copyTool(from, to, signal) {
  return new Promise((resolve, reject) => {
    const [cmd, args] = process.platform === 'darwin' ? ['/usr/bin/ditto', ['--nocache', from, to]] : ['cp', ['-a', '--', from, to]];
    const job = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let err = ''; job.stderr.on('data', (d) => { if (err.length < 2000) err += d; });
    const stop = () => job.kill('SIGKILL');
    if (signal) signal.addEventListener('abort', stop, { once: true });
    const end = (v) => { if (signal) signal.removeEventListener('abort', stop); if (signal && signal.aborted) reject(new Stop()); else resolve(v); };
    job.on('error', () => end('복사 도구를 열지 못했어요')); job.on('close', () => end(err.trim()));
  });
}
const freeOf = async (p) => { const s = await fsp.statfs(p); return s.bavail * s.bsize; };
/** 디스크에 실제로 다 적힐 때까지 기다린다 */
async function flush(list, to) {
  for (const f of list) if (f.kind === 'file') { const h = await fsp.open(f.rel ? path.join(to, f.rel) : to, 'r').catch(() => null); if (h) { await h.sync().catch(() => {}); await h.close().catch(() => {}); } }
}

/** 이미 있는 이름이면 뒤에 번호를 붙인다. 있는 파일을 덮어쓰지 않는다 */
async function freeName(dir, name) {
  const dot = name.lastIndexOf('.'); const [stem, ext] = dot > 0 && name.length - dot <= 12 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 1; ; n++) { const p = path.join(dir, n === 1 ? name : `${stem} ${n}${ext}`); if (!(await fsp.lstat(p).catch(() => null))) return p; }
}
/** 원래 어디 있었는지 알 수 있게 폴더 모양을 그대로 따라 만든다: 말끔에서 옮긴 파일/Downloads/… */
function targetDir(p, { home, vol }) {
  const rel = p.startsWith(home + '/') ? path.relative(home, path.dirname(p)) : path.dirname(p).replace(/^\/(Volumes\/)?/, '');
  return path.join(vol.path, FOLDER, rel);
}

/**
 * @param {string[]} paths 옮겨도 된다고 확인된 항목들
 * @param {{home: string, vol: {path: string, fat?: boolean}, signal?: AbortSignal, onProgress?: Function, copy?: Function}} o
 * @returns {Promise<{done: Array<{from,to,size,files,mark}>, (mark: 복사한 순간의 지문. 원본을 치우기 직전에 markOf로 다시 견준다) failed: Array<{path,reason}>, stopped: boolean}>}
 */
async function moveOut(paths, { home, vol, signal, onProgress = () => {}, copy = copyTool }) {
  const done = []; const failed = []; const jobs = []; let stopped = false;
  const temp = path.join(vol.path, FOLDER, TEMP);
  const clean = () => fsp.rm(temp, { recursive: true, force: true }).catch(() => {});
  try {
    onProgress({ step: 'count', part: 0 });
    for (const p of paths) {
      let list; try { list = await listAll(p, signal); } catch (e) { if (e instanceof Stop) throw e; failed.push({ path: p, reason: e.code === 'ENOENT' ? '이미 없어졌어요' : '읽을 권한이 없는 파일이 들어 있어요' }); continue; }
      const why = whyNot(list, vol);
      if (why) failed.push({ path: p, reason: why }); else jobs.push({ p, list, size: list.reduce((n, f) => n + f.size, 0) });
    }
    let total = jobs.reduce((n, j) => n + j.size, 0); let past = 0; let far = 0; // 복사와 확인을 각각 한 번씩으로 센다
    await clean(); // 지난번에 중단돼 남은 임시 폴더
    for (let i = 0; i < jobs.length; i++) {
      const { p } = jobs[i]; let { list, size } = jobs[i]; const name = path.basename(p);
      const say = (step, n) => onProgress({ step, name, i: i + 1, n: jobs.length, bytes: Math.min(size, n), size, moved: done.reduce((k, d) => k + d.size, 0), total, part: far = Math.max(far, total ? Math.min(1, (past + (step === 'check' ? size : 0) + Math.min(size, n)) / (total * 2)) : 1) });
      let reason = null; let to = null;
      try {
        // 앞의 것을 옮기는 사이에 달라졌을 수 있으니, 복사하기 직전에 무엇이 들었는지 다시 적는다
        list = await listAll(p, signal); const now = list.reduce((n, f) => n + f.size, 0); total += now - size; size = now;
        const why = whyNot(list, vol); if (why) throw Object.assign(new Error(), { why });
        const free = await freeOf(vol.path);
        if (free < size + SPARE) throw Object.assign(new Error(), { why: '디스크에 남은 공간이 모자라요' });
        await fsp.mkdir(temp, { recursive: true });
        const mid = path.join(temp, name);
        say('copy', 0);
        const poll = setInterval(() => { freeOf(vol.path).then((now) => say('copy', Math.max(0, free - now)), () => {}); }, 400);
        try { await copy(p, mid, signal); } finally { clearInterval(poll); }
        await flush(list, mid);
        let seen = 0; let last = 0; say('check', 0);
        const same = await check(list, p, mid, (n) => { seen += n; const now = Date.now(); if (now - last > 150) { last = now; say('check', seen); } }, signal);
        // 복사하는 사이 폴더에 새로 생긴 파일은 복사본에 없다. 하나라도 달라졌으면 원본을 그대로 둔다
        const print = mark(list); const moved = (await markOf(p, signal)) !== print;
        if (!same || moved) throw Object.assign(new Error(), { why: !(await fsp.lstat(vol.path).catch(() => null)) ? '디스크 연결이 끊겼어요' : moved ? '옮기는 사이에 내용이 바뀌어서 원본을 그대로 뒀어요' : '복사한 것이 원본과 달라서 원본을 그대로 뒀어요' });
        const dir = targetDir(p, { home, vol }); await fsp.mkdir(dir, { recursive: true });
        to = await freeName(dir, name); await fsp.rename(mid, to);
      } catch (e) {
        if (e instanceof Stop) throw e;
        reason = e.why || (e.code === 'ENOSPC' ? '디스크에 남은 공간이 모자라요' : e.code === 'EROFS' || e.code === 'EACCES' || e.code === 'EPERM' ? '이 디스크에 쓸 권한이 없어요' : (await fsp.lstat(vol.path).catch(() => null)) ? '복사하지 못했어요' : '디스크 연결이 끊겼어요');
      }
      await clean();
      if (reason) failed.push({ path: p, reason }); else done.push({ from: p, to, size, files: list.filter((f) => f.kind === 'file').length, mark: mark(list) });
      past += size * 2;
    }
  } catch (e) { if (!(e instanceof Stop)) throw e; stopped = true; }
  await clean();
  return { done, failed, stopped };
}

/** 옮기기 전에 보여줄 크기와, 이 디스크에 담을 수 있는지 */
async function weighAll(paths) {
  let size = 0; let files = 0; let biggest = 0;
  for (const p of paths) for (const f of await listAll(p).catch(() => [])) { size += f.size; if (f.kind === 'file') files++; if (f.size > biggest) biggest = f.size; }
  return { size, files, biggest };
}

module.exports = { moveOut, markOf, copyTool, weighAll, targetDir, freeName, FOLDER, TEMP, FAT_MAX, SPARE };
