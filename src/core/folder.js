'use strict';
// "폴더 열어 보기": 파일 하나를 보다가 그 폴더 전체를 살펴보고 통째로 지울 수 있게 한다.
// 폴더는 파일보다 훨씬 많은 것을 한꺼번에 잃을 수 있으므로, 지우면 안 되는 곳인지 여기서 먼저 가린다.
const fsp = require('fs/promises');
const path = require('path');
const { dirInfo, isRealPackage } = require('./walk');
const { HOME_PROTECTED, isInside, coverFinder } = require('./safety');

const CLOUD = 'Library/Mobile Documents/com~apple~CloudDocs';
const LIBRARY = /\.(photoslibrary|photolibrary|aplibrary|musiclibrary|tvlibrary)$/i;
const MAX_ITEMS = 5000;

const BACKUPS = 'Library/Application Support/MobileSync/Backup/';

/**
 * 이 항목을 통째로 지우면 안 되는 이유. 지워도 되면 null
 * allow(p): 정리 추천에 지워도 된다고 나온 폴더이거나 그 안에 있는지. 추천에서는 지울 수 있는데 여기서는 막는 일이 없게 한다
 */
function guard(p, { home, roots = [], allow }) {
  const scopes = [home, ...roots].map((r) => path.resolve(r));
  if (p === home) return '홈 폴더 전체는 지울 수 없어요. 안에서 골라 주세요';
  if (scopes.includes(p)) return '검사한 위치 전체는 지울 수 없어요. 안에서 골라 주세요';
  if (!scopes.some((s) => isInside(p, s))) return '검사한 위치 밖에 있어서 지우지 않아요';
  if (LIBRARY.test(p)) return '사진 · 음악 보관함은 지우지 않아요';
  if (!isInside(p, home)) return null;
  const rel = path.relative(home, p);
  if (HOME_PROTECTED.includes(rel) || rel === CLOUD || rel === `${CLOUD}/Desktop` || rel === `${CLOUD}/Documents`) return '맥의 기본 폴더라 통째로는 지울 수 없어요. 안에서 골라 주세요';
  if (rel.startsWith(BACKUPS) && rel.slice(BACKUPS.length).includes('/')) return '기기 백업은 일부만 지우면 못 쓰게 돼요. 백업 전체를 골라 주세요';
  if (allow && allow(p)) return null;
  if (rel.startsWith(CLOUD + '/')) return null;
  if (rel.startsWith('Library/')) return '앱이 쓰는 자료가 있는 곳이라 여기서는 지우지 않아요';
  if (rel.startsWith('Applications/')) return '앱은 왼쪽의 앱 탭에서 지워 주세요';
  if (rel.startsWith('.')) return '맥이나 앱이 숨겨 둔 곳이라 지우지 않아요';
  return null;
}
const canOpen = (dir, { home, roots = [] }) => [home, ...roots].map((r) => path.resolve(r)).some((s) => dir === s || isInside(dir, s));

/** 홈(또는 검사한 위치)부터 이 폴더까지의 길 */
function crumbs(dir, { home, roots = [] }) {
  const top = [home, ...roots].map((r) => path.resolve(r)).filter((s) => dir === s || isInside(dir, s)).sort((a, b) => a.length - b.length)[0];
  const out = [{ path: top, name: path.basename(top) || top, home: top === home }];
  let at = top;
  for (const part of path.relative(top, dir).split('/').filter(Boolean)) { at = path.join(at, part); out.push({ path: at, name: part }); }
  return out;
}

async function insideRepo(dir, top) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (await fsp.lstat(path.join(d, '.git')).then(() => true, () => false)) return true;
    if (d === top || d === path.dirname(d)) return false;
  }
}

/** 폴더 바로 아래 항목들. 안쪽 폴더의 용량은 오래 걸릴 수 있어 나중에 따로 잰다 (size: null) */
async function listFolder(dir, { home, roots = [], dupGroups = [], allow }) {
  const ctx = { home, roots, allow };
  if (!canOpen(dir, ctx)) return { ok: false, why: '검사한 위치 밖에 있는 폴더예요.' };
  let names;
  try { names = await fsp.readdir(dir); } catch (e) {
    return { ok: false, why: e.code === 'ENOENT' ? '이미 없어진 폴더예요.' : '맥이 이 폴더를 읽지 못하게 막고 있어요.', denied: e.code === 'EPERM' || e.code === 'EACCES' };
  }
  const path0 = crumbs(dir, ctx);
  const repo = await insideRepo(dir, path0[0].path);
  // 다른 곳에 똑같은 사본이 있는 파일을 알려 주면 지울지 정하기 쉽다
  const copies = new Set();
  for (const g of dupGroups) for (const f of g.files) if (path.dirname(f.path) === dir) copies.add(f.path);
  const items = []; const hidden = [];
  for (let i = 0; i < names.length; i += 64) {
    await Promise.all(names.slice(i, i + 64).map(async (name) => {
      const p = path.join(dir, name);
      if (name === '.DS_Store' || name === '.localized') return;
      let st;
      try { st = await fsp.lstat(p); } catch { return; }
      if (name.startsWith('.')) { hidden.push(p); return; }
      const link = st.isSymbolicLink();
      const isDir = st.isDirectory();
      const it = { path: p, name, isDir, size: isDir ? null : link ? 0 : st.size, mtimeMs: st.mtimeMs };
      if (isDir && isRealPackage(p)) it.pack = true; // 앱처럼 폴더지만 하나의 파일로 다루는 것
      const why = link ? '바로가기(링크)는 지우지 않아요' : guard(p, ctx);
      if (why) it.reason = why;
      if (repo) it.repo = true;
      if (copies.has(p)) it.copy = true;
      items.push(it);
    }));
  }
  return { ok: true, path: dir, crumbs: path0, reason: guard(dir, ctx), repo, items: items.slice(0, MAX_ITEMS), more: Math.max(0, items.length - MAX_ITEMS), hidden: hidden.length, hiddenPaths: hidden };
}

/**
 * 지우기 직전에 다시 한 번 살펴본다: 지금 크기와 개수, 프로젝트인지, 여기에만 있는 파일이 있는지.
 * @returns {Promise<{ok:Array, blocked:Array<{path:string,reason:string}>, files:number, size:number, copies:number, last:number, repo:number, cloud:number}>}
 */
async function examine(paths, { home, roots = [], dupGroups = [], allow }) {
  const ctx = { home, roots, allow };
  const ok = []; const blocked = [];
  const asked = [...new Set(paths)].filter((p) => typeof p === 'string' && path.resolve(p) === p);
  const inAsked = coverFinder(new Set(asked));
  for (const p of asked) {
    if (inAsked(p, { self: false })) continue; // 함께 고른 폴더 안에 든 것은 두 번 세지 않는다
    let reason = guard(p, ctx);
    let st = null;
    if (!reason) { try { st = await fsp.lstat(p); } catch { reason = '이미 없어졌어요'; } }
    if (st && st.isSymbolicLink()) reason = '바로가기(링크)는 지우지 않아요';
    if (reason) { blocked.push({ path: p, reason }); continue; }
    if (!st.isDirectory()) { ok.push({ path: p, size: st.size, mtimeMs: st.mtimeMs, isDir: false, files: 1 }); continue; }
    const info = await dirInfo(p);
    if (info.library) { blocked.push({ path: p, reason: '안에 사진 · 음악 보관함이 들어 있어서 통째로는 지우지 않아요' }); continue; }
    ok.push({ path: p, size: info.size, mtimeMs: st.mtimeMs, newestMs: info.newestMs, isDir: true, files: info.count, denied: info.denied, ...(info.repo ? { repo: true } : null) });
  }
  const covered = coverFinder(new Set(ok.map((x) => x.path)));
  let copies = 0; let last = 0;
  for (const g of dupGroups) {
    const inside = g.files.filter((f) => covered(f.path)).length;
    if (!inside) continue;
    if (inside < g.files.length) copies += inside; else last++;
  }
  let repo = 0;
  for (const x of ok) if (x.repo || await insideRepo(path.dirname(x.path), home)) repo++;
  return { ok, blocked, files: ok.reduce((n, x) => n + x.files, 0), size: ok.reduce((n, x) => n + x.size, 0), copies, last, repo, cloud: ok.filter((x) => x.path.startsWith(path.join(home, CLOUD) + '/')).length };
}

module.exports = { insideRepo, guard, listFolder, examine, crumbs, LIBRARY };
