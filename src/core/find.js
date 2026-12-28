'use strict';
// 폴더 안에 든 파일까지 이름으로 찾는다.
// 정리 추천에는 폴더가 한 줄로 나오므로, 목록의 이름만 보면 그 안에 든 파일은 찾을 수 없다.
// 폴더마다 안쪽 이름을 한 번만 읽어 두고(indexTree), 검색어가 바뀔 때는 읽어 둔 것에서 찾는다(searchIndex).
const fsp = require('fs/promises');
const path = require('path');
const { isPackageDir, isRealPackage } = require('./walk');
const { norm, hay } = require('../renderer/filter');

const MAX_ENTRIES = 600000; // 이보다 많으면 여기까지만 보고, 다 보지 못했다고 알린다
const DEEP_SKIP = new Set(['node_modules', '__pycache__']); // 이름은 찾되 안쪽까지는 보지 않는다
const SEP = '\0';

/**
 * 폴더 안의 이름을 모두 읽는다. 숨김 파일과 바로가기는 빼고, 앱이나 보관함 같은 묶음은 하나로 친다.
 * @returns {Promise<{dirs: Array<{path:string, repo:boolean, names:string, low:string}>, count:number, cut:boolean}>}
 */
async function indexTree(root, { repo = false, skip = [], isCancelled, max = MAX_ENTRIES } = {}) {
  const dirs = []; let count = 0; let cut = false;
  const queue = [[root, repo]];
  while (queue.length) {
    if (isCancelled && isCancelled()) return null;
    if (count >= max) { cut = true; break; }
    await Promise.all(queue.splice(-48).map(async ([dir, inRepo]) => {
      let ents;
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      const mine = inRepo || ents.some((e) => e.name === '.git');
      const names = [];
      for (const e of ents) {
        if (e.name.startsWith('.') || !(e.isDirectory() || e.isFile())) continue;
        const p = path.join(dir, e.name);
        if (skip.includes(p)) continue;
        names.push(e.isDirectory() ? `${e.name}/` : e.name);
        if (e.isDirectory() && !DEEP_SKIP.has(e.name) && !(isPackageDir(e.name) && isRealPackage(p))) queue.push([p, mine]);
      }
      if (!names.length) return;
      count += names.length;
      const joined = names.join(SEP); const low = norm(joined);
      dirs.push({ path: dir, repo: mine, names: joined, low: low === joined ? null : low });
    }));
  }
  return { dirs, count, cut };
}

/**
 * 읽어 둔 이름에서 낱말이 모두 들어 있는 것을 찾는다. 이름이 맞는 폴더는 폴더 하나로 돌려주고 그 안은 다시 세지 않는다.
 * base를 주면 그 폴더부터의 경로만 본다 (폴더 화면). 없으면 홈부터의 경로를 본다 (목록의 검색과 같은 규칙).
 * @returns {{hits: Array<{path:string, isDir:boolean, repo:boolean}>, more:number}}
 */
function searchIndex(index, words, { home, base, max = 300 } = {}) {
  const hits = []; let total = 0;
  if (!words.length) return { hits, more: 0 };
  for (const d of index.dirs) {
    const at = base ? norm(d.path.slice(base.length)) : hay(d.path, home);
    const left = words.filter((w) => !at.includes(w));
    if (!left.length) continue; // 이 폴더(또는 그 바깥 폴더)가 이미 결과에 들어 있다
    const low = d.low === null ? d.names : d.low;
    if (left.some((w) => !w.includes('/') && !low.includes(w))) continue;
    const names = d.names.split(SEP); const lows = low === d.names ? names : low.split(SEP);
    const line = at.split('\n')[0];
    for (let i = 0; i < names.length; i++) {
      const n = lows[i].endsWith('/') ? lows[i].slice(0, -1) : lows[i];
      if (!left.every((w) => n.includes(w) || (w.includes('/') && `${line}/${n}`.includes(w)))) continue;
      if (++total > max) continue;
      const isDir = names[i].endsWith('/');
      hits.push({ path: path.join(d.path, isDir ? names[i].slice(0, -1) : names[i]), isDir, repo: d.repo });
    }
  }
  return { hits, more: Math.max(0, total - max) };
}

module.exports = { indexTree, searchIndex, MAX_ENTRIES };
