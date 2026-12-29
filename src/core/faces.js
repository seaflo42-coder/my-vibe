'use strict';
// 폴더의 미리보기: 안에 든 사진 · 동영상 · 문서 가운데 몇 장을 골라 폴더 그림으로 보여준다. 이름만 훑고 내용은 읽지 않는다.
const fsp = require('fs/promises');
const path = require('path');
const { TYPE_GROUPS, extOf } = require('./filetypes');
const { isPackageDir } = require('./walk');

const MAX = 8; // 건넬 파일 수. 화면은 이 가운데 그림이 정말 나오는 네 장을 쓴다
const LOOK = 1500; // 살펴볼 항목 수. 큰 폴더에서 오래 걸리지 않게
const DEEP = 3; // 안쪽 폴더로 들어가는 깊이
const of = (id) => TYPE_GROUPS.find((g) => g.id === id).exts;
const RANK = new Map();
// 알아보기 쉬운 것부터. 글자만 든 파일이나 아이콘뿐인 종류는 그림으로 쓰지 않는다
[of('image').filter((x) => x !== 'ico' && x !== 'icns'), of('video').filter((x) => x !== 'ts'), of('design').filter((x) => !['ait', 'xcf', 'ora', 'sai'].includes(x)), ['pdf', 'hwp', 'hwpx', 'key', 'pages', 'numbers', 'pptx', 'ppt', 'docx', 'doc', 'xlsx', 'epub']]
  .forEach((list, i) => { for (const x of list) if (!RANK.has(x)) RANK.set(x, i); });

/** @returns {Promise<string[]>} 폴더 그림으로 쓸 파일. 얕은 곳에 있고 알아보기 쉬운 것부터, 많아야 여덟 개 */
async function facesOf(dir) {
  const found = [];
  let level = [dir]; let left = LOOK;
  for (let depth = 0; depth < DEEP && level.length && left > 0; depth++) {
    const next = [];
    for (const at of level) {
      if (left <= 0) break;
      let list;
      try { list = await fsp.readdir(at, { withFileTypes: true }); } catch { continue; }
      list.sort((a, b) => a.name.localeCompare(b.name, 'ko', { numeric: true }));
      for (const e of list) {
        if (left-- <= 0) break;
        if (e.name.startsWith('.')) continue;
        const p = path.join(at, e.name);
        const rank = RANK.get(extOf(e.name));
        if (e.isFile() || (e.isDirectory() && isPackageDir(e.name))) { if (rank != null) found.push({ p, rank }); } else if (e.isDirectory()) next.push(p);
      }
    }
    if (found.length >= MAX) break;
    level = next;
  }
  return found.sort((a, b) => a.rank - b.rank).slice(0, MAX).map((x) => x.p);
}
module.exports = { facesOf };
