'use strict';
// 맥 전체 지도: 디스크를 무엇이 차지하는지 끝까지 잰다. 읽기만 하고 아무것도 바꾸지 않는다.
//  - 크기는 파일에 적힌 길이가 아니라 디스크에서 실제로 차지하는 만큼이다 (iCloud에만 있는 파일은 0)
//  - 여러 작업자가 폴더를 나눠 잰다. 답이 없는 폴더(연결이 끊긴 클라우드 등)는 그 폴더만 포기한다
//  - '전체 디스크 접근 권한'이 없으면 다른 앱의 자료는 열지 않는다. 열려고만 해도 맥이 허용 창을 띄우기 때문이다
const fs = require('fs');
const path = require('path');
const { Worker } = require('worker_threads');
const { isPackageDir } = require('./walk');

const LIBRARY = /\.(photoslibrary|photolibrary|aplibrary|musiclibrary|tvlibrary|imovielibrary|fcpbundle)$/i;
const KEEP = 4e6; // 이보다 작은 것은 "작은 항목"으로 묶는다
const MOST = 300; // 한 폴더에서 따로 보여줄 항목 수
const PATIENCE = 25000; // 한 폴더가 이만큼 답이 없으면 포기한다

/** 폴더가 하나의 파일처럼 다뤄지는 꾸러미인지. "com.example.app"처럼 이름만 그런 보통 폴더는 아니다 */
const packed = (p, name) => isPackageDir(name) && (!/\.app$/i.test(name) || fs.existsSync(p + '/Contents'));
const bySize = (a, b) => b.s - a.s || (a.n < b.n ? -1 : 1);

/** 이름이 여러 개인 같은 파일을 한 번만 세기 위한 명부. 모든 작업자가 같은 메모리를 본다 */
const SLOTS = 1 << 20;
const ledger = () => new SharedArrayBuffer(SLOTS * 8);
function firstTime(book, own) {
  const t = book && new BigInt64Array(book);
  return (ino) => {
    if (t) {
      const id = BigInt(ino);
      for (let i = Number((id * 2654435761n) % BigInt(SLOTS)), n = 0; n < 64; i = (i + 1) % SLOTS, n++) {
        const was = Atomics.compareExchange(t, i, 0n, id);
        if (was === 0n) return true;
        if (was === id) return false;
      }
    }
    if (own.has(ino)) return false; // 명부가 꽉 찼으면 이 조각 안에서만 가린다
    own.add(ino); return true;
  };
}

/**
 * 폴더 하나를 끝까지 잰다. 작업자 안에서 돌므로 기다리지 않는(동기) 방식으로 빠르게 읽는다.
 * 마디: { n 이름, s 크기, c 파일 수, d 폴더, p 꾸러미, k 큰 것부터 자식들, r [개수, 크기] 작은 항목, x 읽지 못한 폴더 수 }
 * @returns {{node: object, libs: Array<{path: string, node: object}>}}
 */
function weigh(target, { keep = KEEP, skip = [], book = null, tick = () => {} } = {}) {
  const out = new Set(skip); const fresh = firstTime(book, new Set()); const libs = [];
  const top = fs.lstatSync(target); const dev = top.dev;
  let files = 0; let bytes = 0; let last = Date.now();
  const frame = (p, name, pack) => {
    const f = { p, name, pack, s: 0, c: 0, k: [], rc: 0, rs: 0, x: 0, i: 0, ents: [] };
    try { f.ents = fs.readdirSync(p, { withFileTypes: true }); } catch (e) { if (e.code !== 'ENOENT') f.x = 1; }
    return f;
  };
  const add = (f, node) => {
    f.s += node.s; f.c += node.c; f.x += node.x || 0;
    if (!f.pack && node.s >= keep) f.k.push(node); else if (node.s || node.c) { f.rc += 1; f.rs += node.s; }
  };
  const close = (f) => {
    const node = { n: f.name, s: f.s, c: f.c, d: 1 };
    if (f.pack) node.p = 1;
    if (f.x) node.x = f.x;
    if (!f.pack) {
      f.k.sort(bySize);
      for (const extra of f.k.splice(MOST)) { f.rc += 1; f.rs += extra.s; }
      if (f.k.length) node.k = f.k;
      if (f.rc) node.r = [f.rc, f.rs];
    }
    return node;
  };
  const name0 = path.basename(target);
  if (!top.isDirectory()) return { node: { n: name0, s: top.blocks * 512, c: 1 }, libs };
  const stack = [frame(target, name0, packed(target, name0))];
  for (;;) {
    const f = stack[stack.length - 1];
    if (f.i >= f.ents.length) {
      stack.pop();
      const node = close(f); const up = stack[stack.length - 1];
      if (!up) return { node, libs };
      if (!f.lib) add(up, node); else libs.push({ path: f.p, node });
      continue;
    }
    const e = f.ents[f.i++];
    if (e.isSymbolicLink()) continue;
    const p = f.p === '/' ? '/' + e.name : f.p + '/' + e.name;
    let st;
    if (e.isDirectory()) {
      if (out.has(p)) continue;
      try { st = fs.lstatSync(p); } catch { continue; }
      if (st.dev !== dev) continue; // 외장 디스크나 네트워크 폴더가 연결된 자리
      const lib = !f.pack && LIBRARY.test(e.name);
      const next = frame(p, e.name, f.pack || packed(p, e.name)); next.lib = lib;
      stack.push(next);
    } else if (e.isFile()) {
      try { st = fs.lstatSync(p); } catch { continue; }
      if (st.nlink > 1 && !fresh(st.ino)) continue; // 이름만 여러 개인 같은 파일은 한 번만
      const s = st.blocks * 512;
      files++; bytes += s;
      f.s += s; f.c += 1;
      if (!f.pack && s >= keep) f.k.push({ n: e.name, s, c: 1 }); else { f.rc += 1; f.rs += s; }
    }
    if ((files & 255) === 0 || e.isDirectory()) { const now = Date.now(); if (now - last > 200) { last = now; tick({ files, bytes, path: f.p }); } }
  }
}

// ---------- 무엇을 어디에 넣을지 ----------
/** 개발 도구가 홈 폴더에 숨겨 두는 자료 */
const DEV_DOTS = new Set('.npm .nvm .yarn .pnpm-store .bun .deno .cargo .rustup .gradle .m2 .android .cocoapods .docker .colima .lima .orbstack .pyenv .rbenv .gem .conda .virtualenvs .vscode .cursor .cache .local .expo .pub-cache .dotnet .nuget .ivy2 .sbt .swiftpm .composer .terraform.d .minikube .kube .ollama .rvm .asdf .mise .electron .electron-gyp .node-gyp'.split(' '));
const CLOUD = new Set(['Mobile Documents', 'CloudStorage']);
/** 다른 앱의 자료가 있어, 권한 없이 열면 맥이 허용 창을 띄우는 곳 */
const PRIVATE = new Set(['Containers', 'Group Containers', 'Mail', 'Messages', 'Safari', 'Metadata', 'HomeKit', 'Suggestions', 'Cookies', 'Calendars', 'Biome', 'IntelligencePlatform', 'PersonalizationPortrait', 'Sharing', 'Daemon Containers']);
const KINDS = ['files', 'photos', 'apps', 'appdata', 'cloud', 'dev', 'hidden', 'trash', 'others'];

/** 폴더 바로 아래 항목. 바로가기와, 다른 디스크가 연결된 자리는 뺀다 */
function under(dir) {
  try {
    const { dev } = fs.statSync(dir);
    return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => { try { return !e.isSymbolicLink() && fs.lstatSync(path.join(dir, e.name)).dev === dev; } catch { return false; } });
  } catch { return []; }
}

/**
 * 잴 폴더들을 조각으로 나눈다. 조각: { path, kind, skip }
 * @param {{home: string, base?: string, full?: boolean}} o base: 맥의 최상위(시험에서는 가짜 폴더). null이면 홈만 잰다
 */
function plan({ home, base = '', full = true }) {
  const jobs = []; const locked = [];
  const put = (p, kind, o) => jobs.push({ path: p, kind, ...o });
  const each = (dir, fn) => { for (const e of under(dir)) fn(path.join(dir, e.name), e.name, e); };
  each(home, (p, name) => {
    if (name === '.Trash') put(p, 'trash');
    else if (name === 'Applications') each(p, (q) => put(q, 'apps'));
    else if (name === 'Library') {
      each(p, (q, sub) => {
        if (!full && PRIVATE.has(sub)) { locked.push(q); return; }
        if (sub === 'Developer') each(q, (r) => put(r, 'dev'));
        else if (CLOUD.has(sub)) each(q, (r) => put(r, 'cloud'));
        else if (sub === 'Containers' || sub === 'Application Support') each(q, (r, app) => put(r, app === 'com.docker.docker' ? 'dev' : 'appdata'));
        else put(q, 'appdata');
      });
    } else if (name.startsWith('.')) put(p, DEV_DOTS.has(name) ? 'dev' : 'hidden');
    else put(p, 'files');
  });
  if (base !== null) {
    each(base + '/Applications', (p) => put(p, 'apps'));
    each(base + '/Library', (p, name) => { if (name === 'Developer') each(p, (q) => put(q, 'dev')); else if (full || !PRIVATE.has(name)) put(p, 'appdata'); });
    for (const p of ['/opt', '/usr/local']) each(base + p, (q) => put(q, 'dev'));
    each(base + '/Users', (p) => { if (p !== home) put(p, 'others'); });
  }
  return { jobs, locked };
}

/** 조각들을 원래 폴더 모양으로 다시 붙인다. 종류마다 나무 하나 */
function assemble(done, { home, base = '', keep = KEEP }) {
  const roots = {};
  for (const k of KINDS) roots[k] = { n: k, s: 0, c: 0, d: 1, k: [] };
  const where = (p) => (p.startsWith(home + '/') ? p.slice(home.length + 1) : p.slice((base || '').length));
  for (const { path: p, kind, node, stuck } of done) {
    // 종류의 첫 층에는 바로 아래 폴더를 두고, 그보다 깊은 조각(라이브러리 안)은 어버이 폴더를 만들어 끼운다
    let at = roots[kind]; const inHome = p.startsWith(home + '/');
    const parts = where(p).split('/').filter(Boolean);
    const lift = kind === 'files' || kind === 'hidden' || kind === 'trash' || kind === 'others' || kind === 'photos' ? 0 : parts.length - 1;
    const chain = [at];
    if (lift && kind !== 'apps') {
      const mid = path.dirname(p);
      const name = path.basename(mid);
      let up = at.k.find((x) => x.at === mid);
      if (!up) { up = { n: name, s: 0, c: 0, d: 1, k: [], at: mid, ...(inHome ? null : { shared: 1 }) }; at.k.push(up); }
      chain.push(up); at = up;
    }
    const leaf = node || { n: path.basename(p), s: 0, c: 0, d: 1 };
    for (const c of chain) { c.s += leaf.s; c.c += leaf.c; if (leaf.x) c.x = (c.x || 0) + leaf.x; if (stuck) c.stuck = (c.stuck || 0) + 1; }
    if (leaf.s >= keep || stuck) at.k.push({ ...leaf, at: p, ...(stuck ? { stuck: 1 } : null) });
    else if (leaf.s || leaf.c) { at.r = at.r || [0, 0]; at.r[0] += 1; at.r[1] += leaf.s; }
  }
  const tidy = (x) => { if (x.k) { x.k.sort(bySize); for (const c of x.k) if (!c.at || c.k) tidy(c); if (!x.k.length) delete x.k; } return x; };
  return KINDS.map((k) => tidy(roots[k])).filter((x) => x.s > 0 || x.stuck);
}

/**
 * 디스크 전체를 잰다.
 * @returns {Promise<null|{kinds: Array, files: number, bytes: number, locked: string[], stuck: string[], ms: number}>} 취소하면 null
 */
function measure({ home, base = '', full = true, workers = 4, keep = KEEP, patience = PATIENCE, onProgress = () => {}, signal }) {
  if (signal && signal.aborted) return Promise.resolve(null);
  const t0 = Date.now(); const { jobs, locked } = plan({ home, base, full });
  const wait = jobs.slice().reverse(); const done = []; const stuck = []; const pool = new Set();
  const book = ledger();
  let files = 0; let bytes = 0;
  return new Promise((resolve) => {
    let over = false; let tock = 0;
    const finish = (r) => { if (over) return; over = true; clearInterval(watch); for (const w of pool) w.worker.terminate(); resolve(r); };
    const say = (p) => { const now = Date.now(); if (now - tock < 120) return; tock = now; let f = files; let b = bytes; for (const w of pool) { f += w.files; b += w.bytes; } onProgress({ files: f, bytes: b, path: p, done: done.length, all: jobs.length }); };
    const give = (w) => {
      const job = wait.pop();
      w.job = job || null; w.files = w.bytes = 0; w.at = Date.now();
      if (job) w.worker.postMessage({ path: job.path, keep, skip: job.skip, book });
      else { pool.delete(w); w.worker.terminate(); if (!pool.size) end(); }
    };
    const settle = (w, r) => {
      const job = w.job; if (!job) return;
      if (r.node) { files += r.node.c; bytes += r.node.s; done.push({ ...job, node: r.node }); for (const l of r.libs) { files += l.node.c; bytes += l.node.s; done.push({ path: l.path, kind: 'photos', node: l.node }); } } else { if (r.stuck) stuck.push(job.path); done.push({ ...job, stuck: r.stuck }); }
      say(job.path);
    };
    const hire = () => {
      const w = { worker: new Worker(path.join(__dirname, 'disk-worker.js')), job: null, files: 0, bytes: 0, at: Date.now() };
      pool.add(w);
      w.worker.on('message', (m) => {
        if (over || !pool.has(w)) return;
        w.at = Date.now();
        if (m.tick) { w.files = m.tick.files; w.bytes = m.tick.bytes; say(m.tick.path); return; }
        settle(w, m); give(w);
      });
      w.worker.on('error', () => { if (over || !pool.has(w)) return; pool.delete(w); settle(w, {}); if (wait.length) hire(); else if (!pool.size) end(); });
      give(w);
    };
    const end = () => finish(signal && signal.aborted ? null : { kinds: assemble(done, { home, base, keep }), files, bytes, locked, stuck, ms: Date.now() - t0 });
    const watch = setInterval(() => {
      if (signal && signal.aborted) { finish(null); return; }
      for (const w of [...pool]) if (w.job && Date.now() - w.at > patience) { pool.delete(w); w.worker.terminate(); settle(w, { stuck: 1 }); if (wait.length) hire(); else if (!pool.size) end(); }
    }, 200);
    if (!jobs.length) { end(); return; }
    for (let i = 0; i < Math.min(workers, jobs.length); i++) hire();
  });
}

module.exports = { weigh, plan, assemble, measure, KINDS, LIBRARY, KEEP };
