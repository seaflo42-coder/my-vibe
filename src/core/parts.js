'use strict';
// 오래된 프로젝트의 부품 폴더 찾기. node_modules처럼 설치 명령으로 다시 받을 수 있는 폴더만,
// 프로젝트 전체에 6개월 넘게 손댄 흔적이 없을 때만 추천한다. 직접 만든 파일은 하나도 넣지 않는다.
const fsp = require('fs/promises');
const path = require('path');
const { dirInfo } = require('./walk');

const DAY = 864e5;
// name: 폴더 이름 · by: 같은 자리에 꼭 있어야 하는 파일(다시 받을 목록) · has: 폴더 안에 꼭 있어야 하는 것 · what: 화면에 보여줄 말
const KINDS = [
  { name: 'node_modules', by: ['package.json'], what: '내려받은 부품' },
  { name: '.next', by: ['package.json'], what: '빌드 결과' },
  { name: 'target', by: ['Cargo.toml'], has: 'CACHEDIR.TAG', what: '빌드 결과' },
  { name: 'Pods', by: ['Podfile', 'Podfile.lock'], has: 'Manifest.lock', what: '내려받은 부품' },
];
const BY_NAME = new Map(KINDS.map((k) => [k.name, k]));
const LISTS = new Set(KINDS.flatMap((k) => k.by));

/** 이 저장소가 기억하는 폴더인지. 확실히 아니라고 말할 수 없으면 그렇다고 본다 */
async function remembered(root, dir, cache) {
  if (!cache.has(root)) cache.set(root, readIndex(root));
  const index = await cache.get(root);
  if (index === null) return true;
  const rel = path.relative(root, dir);
  return [rel, rel.normalize('NFC'), rel.normalize('NFD')].some((r) => index.includes(Buffer.from(`${r}/`)) || index.includes(Buffer.from(`${r}\0`)));
}
/** 저장소가 기억하는 파일 이름들. 읽을 수 없는 형식이면 null */
async function readIndex(root) {
  try {
    const buf = await fsp.readFile(path.join(await gitDir(root), 'index'));
    return buf.toString('latin1', 0, 4) === 'DIRC' && buf.readUInt32BE(4) <= 3 ? buf : null; // 4번 형식은 이름을 줄여 적어 찾을 수 없다
  } catch (e) { return e.code === 'ENOENT' ? Buffer.alloc(0) : null; } // 아직 아무것도 기억하지 않는 저장소
}
async function gitDir(root) {
  const at = path.join(root, '.git');
  if ((await fsp.lstat(at)).isDirectory()) return at;
  const m = /^gitdir: (.+)$/m.exec(await fsp.readFile(at, 'utf8')); // 다른 곳에 본체가 있는 저장소
  return m ? path.resolve(root, m[1].trim()) : at;
}
const stat = (p) => fsp.lstat(p).catch(() => null);

/** 폴더를 훑는 동안(walk) 후보를 모아 두었다가, find()에서 정말 오래됐는지 가린다 */
function partsFinder() {
  const touched = new Map(); // 폴더 → 그 안의 파일 가운데 가장 최근에 고친 때
  const repos = new Set(); const projects = new Set(); const spots = [];
  return {
    /** 훑는 동안 찾은 프로젝트 폴더들 */
    repos: () => repos,
    onDir(dir, entries, newest) {
      if (newest) touched.set(dir, newest);
      let hits = null; let files = null;
      for (const e of entries) {
        if (e.name === '.git') repos.add(dir);
        else if (LISTS.has(e.name)) { projects.add(dir); (files = files || new Set()).add(e.name); }
        else if (BY_NAME.has(e.name) && e.isDirectory()) (hits = hits || []).push(BY_NAME.get(e.name));
      }
      for (const k of hits || []) if (files && k.by.every((n) => files.has(n))) spots.push({ dir, kind: k, path: path.join(dir, k.name) });
    },

    /**
     * @param {{now: number, oldDays: number, minSize: number, useBirthtime?: boolean, skip?: (p: string) => boolean, isCancelled?: Function}} o
     * @returns {Promise<Array<{path,name,size,mtimeMs,newestMs,isDir:true}>>}
     */
    async find({ now, oldDays, minSize, useBirthtime = true, skip = () => false, isCancelled = () => false }) {
      const old = (t) => now - t >= oldDays * DAY;
      // 프로젝트 전체: 저장소이면 저장소의 맨 위, 아니면 부품 목록이 있는 가장 바깥 폴더
      const rootOf = (dir) => {
        let out = dir;
        for (let d = dir; ; d = path.dirname(d)) { if (repos.has(d)) return d; if (projects.has(d)) out = d; if (d === path.dirname(d)) return out; }
      };
      const last = new Map();
      for (const s of spots) { s.root = rootOf(s.dir); last.set(s.root, 0); }
      for (const [dir, t] of touched) for (let d = dir; ; d = path.dirname(d)) { if (last.has(d) && last.get(d) < t) last.set(d, t); if (d === path.dirname(d)) break; }

      const indexes = new Map(); const out = [];
      const look = async (s) => {
        if (skip(s.path)) return;
        // 1) 싸게 알 수 있는 흔적부터: 고친 파일, 저장소를 쓴 때, 폴더를 만든 때
        const git = repos.has(s.root) ? await gitDir(s.root).catch(() => null) : null;
        const marks = await Promise.all([s.path, s.root, ...(git ? ['HEAD', 'index', 'logs/HEAD'].map((n) => path.join(git, n)) : [])].map(stat));
        if (!marks[0] || !marks[0].isDirectory()) return;
        const when = Math.max(last.get(s.root), ...marks.map((st) => (st ? Math.max(st.mtimeMs, useBirthtime ? st.birthtimeMs || 0 : 0) : 0)));
        if (!old(when)) return;
        if (s.kind.has && !(await stat(path.join(s.path, s.kind.has)))) return;
        if (repos.has(s.root) && await remembered(s.root, s.path, indexes)) return;
        // 고치지는 않아도 계속 실행하는 프로그램일 수 있다. 실행할 때마다 읽히는 목록 파일의 읽은 때를 본다
        const read = await Promise.all(s.kind.by.map((n) => stat(path.join(s.dir, n)))); if (read.some((st) => st && !old(st.atimeMs))) return;
        // pnpm은 부품을 한곳에 모아 두고 나눠 쓰므로, 여기서 지워도 공간이 거의 늘지 않는다
        if (await stat(path.join(s.path, '.pnpm'))) return;
        // 2) 안쪽까지: 최근에 쓴 흔적이 있거나, 안에 다른 저장소가 들어 있으면 그대로 둔다
        const info = await dirInfo(s.path, isCancelled);
        if (isCancelled() || info.denied || info.repo || info.size < minSize || !old(info.newestMs)) return;
        const where = s.dir === s.root ? path.basename(s.root) : `${path.basename(s.root)} › ${path.basename(s.dir)}`;
        out.push({ path: s.path, name: `${where} · ${s.kind.what} (${s.kind.name})`, size: info.size, mtimeMs: Math.max(when, info.newestMs), newestMs: info.newestMs, isDir: true });
      };
      const line = [...spots]; await Promise.all(Array.from({ length: 4 }, async () => { while (line.length && !isCancelled()) await look(line.shift()); }));
      return out.sort((a, b) => b.size - a.size);
    },
  };
}

module.exports = { partsFinder, KINDS };
