'use strict';
// 폴더를 안전하게 훑어보는 모듈. 심볼릭 링크는 따라가지 않고,
// 앱/사진 보관함 같은 "꾸러미" 폴더와 숨김 폴더 안쪽은 건드리지 않는다.
const fsp = require('fs/promises');
const fs = require('fs');
const path = require('path');

// 폴더처럼 보이지만 실제로는 하나의 파일처럼 다뤄야 하는 꾸러미들
const PACKAGE_EXTS = new Set([
  '.app', '.photoslibrary', '.photolibrary', '.aplibrary', '.musiclibrary', '.tvlibrary',
  '.imovielibrary', '.fcpbundle', '.logicx', '.band', '.bundle', '.framework', '.plugin',
  '.kext', '.xcodeproj', '.xcworkspace', '.xcarchive', '.sparsebundle', '.rtfd', '.pages',
  '.numbers', '.key', '.pkg', '.mpkg', '.download', '.theater', '.scriv', '.lproj',
  '.dsym', '.playground', '.vmwarevm', '.pvm', '.utm', '.backupdb',
]);
const SKIP_DIR_NAMES = new Set(['node_modules', '__pycache__', '$RECYCLE.BIN']);

function isPackageDir(name) {
  return PACKAGE_EXTS.has(path.extname(name).toLowerCase());
}

/**
 * @param {object} o
 * @param {string[]} o.roots     살펴볼 폴더들
 * @param {string[]} [o.skipPaths] 통째로 건너뛸 절대 경로
 * @param {number} [o.minSize]   이 크기 미만 파일은 보고하지 않음
 * @param {Set<string>} [o.keepExts] 이 확장자의 파일은 크기가 작아도 보고함
 * @param {(f:object)=>void} o.onFile
 * @param {(dir:string, entries:object[], newest:number)=>void} [o.onDir] 폴더 하나를 다 읽을 때마다 (newest: 그 폴더의 파일 가운데 가장 최근에 고친 때)
 * @param {(p:object)=>void} [o.onProgress]
 * @param {()=>boolean} [o.isCancelled]
 */
async function walk({ roots, skipPaths = [], minSize = 0, keepExts, onFile, onDir, onProgress, isCancelled }) {
  const skip = new Set(skipPaths.map((p) => path.resolve(p)));
  const seenDirs = new Set();
  const stack = [];
  // 프로젝트 폴더(안에 .git이 있는 폴더, 곧 git 저장소) 안의 파일에는 표시를 해 둔다.
  // 저장소가 기억하는 파일이 프로젝트 폴더에서 사라지면, 다음에 저장할 때 저장소에서도 지워지기 때문이다.
  const hasGit = async (d) => { try { await fsp.lstat(path.join(d, '.git')); return true; } catch { return false; } };
  for (const r of roots) {
    const root = path.resolve(r);
    let repo = false;
    for (let d = path.dirname(root); ; d = path.dirname(d)) {
      if (await hasGit(d)) { repo = true; break; }
      if (d === path.dirname(d)) break;
    }
    stack.push({ dir: root, repo });
  }
  const stats = { files: 0, dirs: 0, bytes: 0, denied: [], errors: 0 };
  let lastTick = 0;

  while (stack.length) {
    if (isCancelled && isCancelled()) break;
    const { dir, repo: parentRepo } = stack.pop();
    if (seenDirs.has(dir) || skip.has(dir)) continue;
    seenDirs.add(dir);
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch (e) {
      if (e.code === 'EACCES' || e.code === 'EPERM') stats.denied.push(dir);
      else stats.errors++;
      continue;
    }
    stats.dirs++;
    const repo = parentRepo || entries.some((e) => e.name === '.git');
    const fileNames = []; let newest = 0;
    for (const ent of entries) {
      const name = ent.name;
      if (name.startsWith('.')) continue; // 숨김 항목은 건드리지 않음
      if (ent.isSymbolicLink()) continue;
      if (ent.isDirectory()) {
        if (SKIP_DIR_NAMES.has(name) || isPackageDir(name)) continue;
        stack.push({ dir: path.join(dir, name), repo });
      } else if (ent.isFile()) {
        fileNames.push(name);
      }
    }
    for (let i = 0; i < fileNames.length; i += 64) {
      const chunk = fileNames.slice(i, i + 64);
      const sts = await Promise.all(
        chunk.map((n) => fsp.lstat(path.join(dir, n)).catch(() => null)),
      );
      for (let j = 0; j < chunk.length; j++) {
        const st = sts[j];
        if (!st || !st.isFile()) continue;
        stats.files++;
        if (st.mtimeMs > newest) newest = st.mtimeMs;
        stats.bytes += st.size;
        if (st.size < minSize) {
          const n = chunk[j]; const dot = n.lastIndexOf('.');
          if (!keepExts || dot <= 0 || !keepExts.has(n.slice(dot + 1).toLowerCase())) continue;
        }
        onFile({
          path: path.join(dir, chunk[j]),
          size: st.size,
          mtimeMs: st.mtimeMs,
          atimeMs: st.atimeMs,
          ctimeMs: st.ctimeMs,
          dev: st.dev,
          ino: st.ino,
          // iCloud에만 있고 맥에는 내려받지 않은 파일(공간을 차지하지 않음)
          cloudOnly: st.size > 0 && st.blocks === 0,
          ...(repo ? { repo: true } : null),
        });
      }
    }
    if (onDir) onDir(dir, entries, newest);
    const now = Date.now();
    if (onProgress && now - lastTick > 120) {
      lastTick = now;
      onProgress({ files: stats.files, dirs: stats.dirs, bytes: stats.bytes, current: dir });
    }
  }
  return stats;
}

/**
 * 폴더(또는 파일) 하나를 끝까지 살핀다. 접근 불가 항목은 건너뛴다.
 *  - size     : 차지하는 크기 (Finder가 만드는 .DS_Store는 빼고, 그 크기는 ds에 따로)
 *  - newestMs : 안쪽 파일 가운데 가장 최근에 고친 날짜 (폴더 자신의 날짜는 안쪽 깊은 곳의 변화를 알려주지 않는다)
 *  - repo     : 폴더 자신이나 안쪽 어딘가가 git 저장소인지
 *  - library  : 안쪽 어딘가에 사진 · 음악 보관함이 있는지
 */
async function dirInfo(target, isCancelled) {
  let size = 0;
  let ds = 0;
  let count = 0;
  let denied = false;
  let newestMs = 0;
  let repo = false;
  let library = false;
  const stack = [target];
  const look = async (p) => {
    let st;
    try {
      st = await fsp.lstat(p);
    } catch (e) {
      if (e.code === 'EACCES' || e.code === 'EPERM') denied = true;
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      try {
        const names = await fsp.readdir(p);
        for (const n of names) {
          if (n === '.git') repo = true;
          if (/\.(photoslibrary|photolibrary|aplibrary|musiclibrary|tvlibrary)$/i.test(n)) library = true;
          stack.push(path.join(p, n));
        }
      } catch (e) {
        if (e.code === 'EACCES' || e.code === 'EPERM') denied = true;
      }
    } else if (st.isFile()) {
      if (p.endsWith('/.DS_Store')) { ds += st.size; return; } // Finder가 폴더를 열기만 해도 바뀌는 파일은 빼고
      size += st.size;
      count++;
      if (st.mtimeMs > newestMs) newestMs = st.mtimeMs;
    }
  };
  // 파일이 수십만 개인 폴더도 금방 끝나게 한 번에 여러 개씩 살핀다
  while (stack.length) {
    if (isCancelled && isCancelled()) break;
    await Promise.all(stack.splice(-64).map(look));
  }
  return { size, ds, count, denied, newestMs, repo, library };
}
const dirSize = dirInfo;

/** 정말 하나의 파일처럼 다루는 꾸러미인지. "com.example.app"처럼 이름만 .app으로 끝나는 보통 폴더는 아니다 */
const isRealPackage = (p) => isPackageDir(path.basename(p)) && (path.extname(p).toLowerCase() !== '.app' || fs.existsSync(path.join(p, 'Contents')));

module.exports = { isRealPackage, walk, dirInfo, dirSize, isPackageDir, PACKAGE_EXTS };
