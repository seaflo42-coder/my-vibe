'use strict';
// 지난 검사 결과와 "파일 지문"을 이 맥 안에만 저장해 두는 곳. 밖으로 보내지 않는다.
//  - last-scan    : 앱을 다시 열었을 때 바로 보여줄 지난 검사 결과
//  - removed      : 그 뒤로 말끔이 치운 항목 (지난 결과를 불러올 때 뺀다)
//  - file-hashes  : 이미 비교해 본 파일의 지문. 바뀌지 않은 파일은 다시 읽지 않아 재검사가 빨라진다
const fsp = require('fs/promises');
const path = require('path');
const v8 = require('v8');
const zlib = require('zlib');
const { promisify } = require('util');
const { coverFinder } = require('./safety');
const { dirSize } = require('./walk');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);
const VERSION = 1;
const FILES = { scan: 'last-scan.bin', removed: 'last-scan-removed.txt', hashes: 'file-hashes.bin', photos: 'photo-marks.bin' };

/** 쓰다가 꺼져도 망가진 파일이 남지 않게, 옆에 다 쓴 뒤 이름을 바꾼다. 나만 읽을 수 있게 둔다. */
async function writeBlob(dir, name, value) {
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(tmp, await gzip(v8.serialize({ version: VERSION, value }), { level: 1 }), { mode: 0o600 });
  await fsp.rename(tmp, file);
}
/** 없거나 망가졌거나 예전 형식이면 null */
async function readBlob(dir, name) {
  try {
    const data = v8.deserialize(await gunzip(await fsp.readFile(path.join(dir, name))));
    return data && data.version === VERSION ? data.value : null;
  } catch { return null; }
}

async function saveScan(dir, { home, minDupSize, customRoots, result, at = Date.now() }) {
  await writeBlob(dir, FILES.scan, { home, minDupSize, customRoots, at, result });
  await fsp.rm(path.join(dir, FILES.removed), { force: true });
}

/** 말끔이 치운 항목을 적어 둔다 (한 줄에 하나) */
async function noteRemoved(dir, paths) {
  if (!paths.length) return;
  await fsp.mkdir(dir, { recursive: true });
  await fsp.appendFile(path.join(dir, FILES.removed), paths.map((p) => JSON.stringify(p) + '\n').join(''), { mode: 0o600 });
}
async function readRemoved(dir) {
  try {
    return (await fsp.readFile(path.join(dir, FILES.removed), 'utf8')).split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

/** 목록을 n개씩 나란히 확인해, 참인 것만 남긴다. */
async function keepIf(list, test, n = 64) {
  const out = [];
  for (let i = 0; i < list.length; i += n) {
    const part = list.slice(i, i + n);
    const oks = await Promise.all(part.map(test));
    part.forEach((x, j) => { if (oks[j]) out.push(x); });
  }
  return out;
}

/**
 * 지난 검사 결과를 불러온다. 그 사이 사라지거나 바뀐 항목은 빼고, 휴지통 용량은 지금 값으로 바꾼다.
 * 다른 사용자(홈 폴더)의 결과이거나 읽을 수 없으면 null.
 */
async function loadScan(dir, home) {
  const saved = await readBlob(dir, FILES.scan);
  if (!saved || saved.home !== home || !saved.result) return null;
  const { result } = saved;
  const gonePaths = await readRemoved(dir);
  const removed = coverFinder(new Set(gonePaths));
  const same = async (f) => {
    if (removed(f.path)) return false;
    try {
      const st = await fsp.lstat(f.path);
      return st.isDirectory() ? !!f.isDir : st.size === f.size && st.mtimeMs === f.mtimeMs;
    } catch { return false; }
  };
  // 화면에 보이지 않는 묶음은 그대로 둔다. 지우기 직전의 안전 검사가 지금 상태를 다시 확인한다
  const flat = await keepIf(result.groups.flatMap((g) => g.files), same);
  const alive = new Set(flat.map((f) => f.path));
  result.groups = result.groups
    .map((g) => ({ ...g, files: g.files.filter((f) => alive.has(f.path)) }))
    .filter((g) => g.files.length > 1);
  for (const c of result.categories) {
    if (c.id === 'trash') continue;
    c.items = await keepIf(c.items, same);
    // 폴더 안의 일부만 지웠던 폴더는 줄어든 크기로 다시 맞춘다
    for (const i of c.items) if (i.isDir && gonePaths.some((p) => p.startsWith(i.path + '/'))) i.size = (await dirSize(i.path)).size;
    c.total = c.items.reduce((n, i) => n + i.size, 0);
  }
  result.held = await keepIf(result.held || [], (f) => !removed(f.path) && fsp.lstat(f.path).then(() => true, () => false));
  const trash = await dirSize(path.join(home, '.Trash'));
  result.categories = result.categories.filter((c) => (c.id === 'trash' ? trash.size > 0 || trash.denied : c.items.length));
  for (const c of result.categories) if (c.id === 'trash') { c.total = trash.size; c.unknownSize = trash.denied && trash.size === 0; }
  for (const e of Object.keys(result.typeFiles || {})) {
    result.typeFiles[e] = result.typeFiles[e].filter((f) => !removed(f.path));
    if (!result.typeFiles[e].length) delete result.typeFiles[e];
  }
  return { result, at: saved.at, minDupSize: saved.minDupSize, customRoots: saved.customRoots };
}

/**
 * 파일 지문 기억장. 경로·번호(inode)·크기·고친 날짜·상태가 바뀐 날짜가 모두 그대로일 때만 예전 지문을 쓴다.
 * 이번 검사에서 쓰인 것만 다시 저장하므로 끝없이 커지지 않는다.
 */
class HashCache {
  constructor(map = new Map()) { this.old = map; this.used = new Map(); }

  static key(f) { return `${f.path}\0${f.ino}:${f.size}:${f.mtimeMs}:${f.ctimeMs}`; }

  get(f) {
    if (f.ctimeMs == null) return null;
    const k = HashCache.key(f);
    const v = this.used.get(k) || this.old.get(k);
    if (v) this.used.set(k, v);
    return v || null;
  }

  put(f, patch) {
    if (f.ctimeMs == null) return;
    const k = HashCache.key(f);
    this.used.set(k, { ...(this.used.get(k) || this.old.get(k)), ...patch });
  }
}
const loadHashes = async (dir) => new HashCache((await readBlob(dir, FILES.hashes)) || new Map());
const saveHashes = (dir, cache) => writeBlob(dir, FILES.hashes, cache.used);

module.exports = { FILES, writeBlob, readBlob, saveScan, loadScan, noteRemoved, HashCache, loadHashes, saveHashes };
