'use strict';
// AI 작업이 남긴 것: 클로드 코드와 코덱스가 따로 일하려고 만든 프로젝트 복사본, 지난 버전, 오래된 대화 기록.
// 복사본에는 거기에만 있는 작업이 들어 있을 수 있다. 잃는 것이 없다고 하나씩 확인된 것만 추천하고,
// 조금이라도 확인되지 않으면 남긴다. 남긴 까닭은 화면에 보여준다. 여기서는 읽기만 하고 아무것도 고치지 않는다.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { execFile } = require('child_process');
const { dirInfo } = require('./walk');
const { KINDS } = require('./parts');

const DAY = 864e5;
const IDLE_DAYS = 7;   // 이만큼 쓰지 않은 복사본만
const CHAT_DAYS = 30;  // 이만큼 열지 않은 대화만
const MIN_ITEM = 1e6;
const ROOTS = [['.codex/worktrees', '코덱스'], ['.claude-worktrees', '클로드 코드']]; // 프로젝트 밖에 모아 두는 곳
const INSIDE = '.claude/worktrees'; // 프로젝트마다 그 안에 두는 곳
const VERSIONS = '.local/share/claude/versions';

const stat = (p) => fsp.lstat(p).catch(() => null);
const read = (p) => fsp.readFile(p, 'utf8').catch(() => null);
const list = (p) => fsp.readdir(p, { withFileTypes: true }).catch(() => []);
const real = (p) => fsp.realpath(p).catch(() => null);
const run = (cmd, args, opts = {}) => new Promise((ok, no) => {
  execFile(cmd, args, { timeout: 60000, maxBuffer: 256e6, ...opts }, (err, out) => (err ? no(Object.assign(err, { out })) : ok(out)));
});
/** 잠깐 기억해 두기. 여러 개를 한꺼번에 지울 때 같은 것을 몇 번씩 묻지 않는다 */
const brief = (fn, ms = 5000) => { let at = 0; let kept; return () => { if (Date.now() - at > ms) { at = Date.now(); kept = fn(); } return kept; }; };

// ---------- 확인에 쓰는 도구 ----------
/** git이 있는 곳. 맥의 /usr/bin/git은 개발 도구가 없으면 설치 창을 띄우므로 직접 부르지 않는다 */
const findGit = brief(async () => {
  const spots = ['/opt/homebrew/bin/git', '/usr/local/bin/git'];
  if (process.platform === 'darwin') {
    const dev = await run('/usr/bin/xcode-select', ['-p'], { timeout: 5000 }).then((s) => s.trim(), () => null);
    spots.unshift(...(dev ? [`${dev}/usr/bin/git`] : []), '/Library/Developer/CommandLineTools/usr/bin/git', '/Applications/Xcode.app/Contents/Developer/usr/bin/git');
  } else spots.unshift('/usr/bin/git');
  for (const p of spots) if (await fsp.access(p, fs.constants.X_OK).then(() => true, () => false)) return p;
  return null;
});
/** 읽기만 하는 git 명령. 프로젝트에 걸어 둔 자동 실행은 끄고, 기록도 고치지 않게 한다 */
const ask = (git, dir, args) => run(git, ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], {
  env: { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', HOME: process.env.HOME, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
});

/** 지금 실행 중인 프로그램들이 쓰는 위치(작업 중인 폴더와 실행 파일). 알 수 없으면 null */
const inUse = brief(async () => {
  const set = new Set();
  try {
    if (process.platform === 'darwin') {
      const out = await run('/usr/sbin/lsof', ['-nP', '-w', '-a', '-u', String(process.getuid()), '-d', 'cwd,txt', '-Fn'], { timeout: 30000 })
        .catch((e) => { if (e.out && !e.killed) return e.out; throw e; }); // 몇 개를 못 읽으면 실패로 끝나지만, 읽은 것은 준다
      for (const l of out.split('\n')) if (l[0] === 'n') set.add(l.slice(1));
    } else {
      for (const pid of (await fsp.readdir('/proc')).filter((n) => /^\d+$/.test(n))) for (const l of ['cwd', 'exe']) { const p = await fsp.readlink(`/proc/${pid}/${l}`).catch(() => null); if (p) set.add(p); }
    }
  } catch { return null; }
  return set.size ? set : null;
});
async function usedIn(used, dir) {
  const spots = [dir, (await real(dir)) || dir];
  for (const p of used) if (spots.some((d) => p === d || p.startsWith(d + '/'))) return true;
  return false;
}
const lastOf = (st, useBirthtime) => (st ? Math.max(st.mtimeMs, useBirthtime ? st.birthtimeMs || 0 : 0) : 0);

// ---------- 작업용 복사본 ----------
// 저장소가 무시하는 것 가운데 언제든 다시 만들 수 있는 것의 이름. 여기에 없는 것이 하나라도 있으면 복사본을 남긴다
const REMADE = new Set(('node_modules .next .nuxt .svelte-kit .turbo .parcel-cache .vite .cache .expo .angular __pycache__ .pytest_cache .mypy_cache .ruff_cache '
  + '.gradle .build .swiftpm Pods DerivedData coverage .nyc_output .venv venv .DS_Store .eslintcache next-env.d.ts').split(' '));
const REMADE_FILE = /\.(log|tsbuildinfo|pyc)$/i;
const OUTPUT = new Set(['dist', 'build', 'out', 'target']); // 빌드 결과. 직접 만든 결과물이 들어가는 일도 있어 안을 살핀다
const WORKS = /\.(mp4|mov|m4v|webm|mkv|avi|gif|pdf|zip|dmg|pkg|psd|ai|fig|sketch|wav|mp3|m4a|aiff?|pptx?|docx?|xlsx?|key|csv|db|sqlite3?)$/i;
const SECRET = /(^|\/)\.env|\.(pem|key|p12|keystore)$|secret|credential/i;
const BUSY_MARKS = ['rebase-merge', 'rebase-apply', 'MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG', 'index.lock'];
const RECENT = `최근 ${IDLE_DAYS}일 안에 썼어요`;
const UNSURE = '상태를 확인하지 못했어요';

/** 빌드 결과 폴더에 직접 만든 결과물(영상 · 문서 등)이 들어 있는지 */
async function hasWorks(dir) {
  for (const e of await fsp.readdir(dir, { withFileTypes: true })) {
    if (e.isDirectory() ? e.name !== 'node_modules' && await hasWorks(path.join(dir, e.name)) : WORKS.test(e.name)) return true;
  }
  return false;
}
async function sameFile(a, b) {
  const [x, y] = await Promise.all([stat(a), stat(b)]);
  if (!x || !y || !x.isFile() || !y.isFile() || x.size !== y.size || x.size > 50e6) return false;
  return (await fsp.readFile(a)).equals(await fsp.readFile(b));
}
/** 복사본의 무게. 안에 또 다른 저장소가 들어 있는지도 함께 본다 */
async function weigh(dir, isCancelled) {
  const t = { size: 0, newestMs: 0, denied: false, nested: false };
  for (const name of await fsp.readdir(dir)) {
    const r = await dirInfo(path.join(dir, name), isCancelled);
    t.size += r.size; t.newestMs = Math.max(t.newestMs, r.newestMs); t.denied = t.denied || r.denied; t.nested = t.nested || r.repo;
  }
  return t;
}

/** 복사본이 어느 프로젝트의 것인지. 원본과 서로 가리키고 있을 때만 믿는다 */
async function originOf(dir) {
  const link = /^gitdir: (.+)$/m.exec((await read(path.join(dir, '.git'))) || '');
  if (!link) return null;
  const admin = path.resolve(dir, link[1].trim());
  const [back, common, here] = await Promise.all([read(path.join(admin, 'gitdir')), read(path.join(admin, 'commondir')), real(path.join(dir, '.git'))]);
  if (!back || !common || !here || (await real(path.resolve(admin, back.trim()))) !== here) return null;
  const main = path.resolve(admin, common.trim());
  return { admin, root: path.basename(main) === '.git' ? path.dirname(main) : main };
}
/** 일하던 프로그램이 이미 끝났는데 남은 잠금인지 */
function staleLock(text) {
  const pid = /\bpid[\s:=]*(\d+)/i.exec(text); if (!pid) return false;
  try { process.kill(Number(pid[1]), 0); return false; } catch (e) { return e.code === 'ESRCH'; }
}

/**
 * 이 복사본을 통째로 지워도 잃는 것이 없는지 확인한다.
 * @returns {Promise<{why: string|null, idle: boolean, origin: object|null, parts: string[]}>}
 *   why: 남겨야 하는 까닭(지워도 되면 null) · idle: 쉬고 있는 복사본인지 · parts: 저장소가 무시하는 폴더들
 */
async function judge(dir, { git, used, now, useBirthtime }) {
  const origin = await originOf(dir); let parts = [];
  const busy = (why) => ({ why, idle: false, origin, parts });
  const keep = (why) => ({ why, idle: true, origin, parts });
  if (!origin) return busy('원본 프로젝트를 찾지 못했어요');
  const at = (n) => path.join(origin.admin, n);
  const marks = await Promise.all([dir, at('HEAD'), at('logs/HEAD'), at('index')].map(stat));
  if (now - Math.max(lastOf(marks[0], useBirthtime), ...marks.slice(1).map((st) => lastOf(st, false))) < IDLE_DAYS * DAY) return busy(RECENT);
  if (!used) return busy('지금 쓰고 있는지 확인하지 못했어요');
  if (await usedIn(used, dir)) return busy('지금 쓰고 있어요');
  const lock = await read(at('locked')); if (lock !== null && !staleLock(lock)) return busy('지우지 않도록 잠겨 있어요');
  if (!git) return busy('확인에 필요한 도구(git)가 이 맥에 없어요');
  try {
    // 프로젝트 설정에 적힌 낯선 프로그램은 실행하지 않는다. 그런 설정이 있으면 확인을 그만두고 남긴다
    const filters = await ask(git, dir, ['config', '--includes', '--show-scope', '--get-regexp', '^filter\\..*\\.(clean|process)$']).catch((e) => { if (e.code === 1) return ''; throw e; });
    if (filters.split('\n').some((l) => /^(local|worktree)\s/.test(l) && !/ git-lfs (clean -- %f|filter-process)$/.test(l))) return busy(UNSURE);

    // 1) 저장하지 않은 작업
    const rows = (await ask(git, dir, ['status', '--porcelain=v1', '--no-renames', '-z', '--untracked-files=all', '--ignored=matching', '--ignore-submodules=none'])).split('\0').filter(Boolean);
    const ignored = rows.filter((l) => l.startsWith('!! ')).map((l) => l.slice(3));
    parts = ignored.filter((p) => p.endsWith('/')).map((p) => p.slice(0, -1));
    if (rows.length > ignored.length) return keep('저장하지 않은 작업이 있어요');
    for (const m of BUSY_MARKS) if (await stat(at(m))) return keep('합치던 작업이 남아 있어요');
    if (await stat(path.join(dir, '.gitmodules'))) return keep('안에 다른 프로젝트가 들어 있어요');
    // 바뀐 것을 숨기도록 표시해 둔 파일은 위의 확인에 나오지 않는다 (S: 일부만 내려받은 복사본에 없는 파일이면 괜찮다)
    for (const l of (await ask(git, dir, ['ls-files', '-v', '-z'])).split('\0').filter(Boolean)) {
      if (l[0] !== 'H' && !(l[0] === 'S' && !(await stat(path.join(dir, l.slice(2)))))) return keep('따로 숨겨 둔 변경이 있어요');
    }

    // 2) 올리거나 합치지 않은 작업: 마지막 작업이 인터넷에 올라가 있거나, 원본의 다른 갈래에 들어 있어야 한다
    const own = (await ask(git, dir, ['symbolic-ref', '-q', 'HEAD']).catch((e) => { if (e.code === 1) return ''; throw e; })).trim();
    const refs = (await ask(git, dir, ['for-each-ref', '--contains', 'HEAD', '--format=%(refname)', 'refs/heads', 'refs/remotes', 'refs/tags'])).split('\n').filter(Boolean);
    if (!refs.some((r) => r !== own)) return keep('아직 올리거나 합치지 않은 작업이 있어요');

    // 3) 저장소가 무시하는 파일: git은 이것을 세지 않으므로 직접 본다
    for (const raw of ignored) {
      const rel = raw.replace(/\/$/, ''); const name = path.basename(rel); const p = path.join(dir, rel); const isDir = rel !== raw;
      if (REMADE.has(name) || REMADE_FILE.test(name)) continue;
      if (SECRET.test(rel)) return keep(`비밀 설정 파일이 들어 있어요 (${name})`);
      if (isDir && OUTPUT.has(name)) { if (await hasWorks(p)) return keep(`만들어 둔 결과물이 들어 있어요 (${name})`); continue; }
      if (!isDir && await sameFile(p, path.join(origin.root, rel))) continue; // 원본에도 똑같이 있는 설정 파일
      return keep(`원본에 없는 파일이 있어요 (${name})`);
    }
    return keep(null);
  } catch { return busy(UNSURE); }
}

/** 지우다 만 복사본: 프로젝트 파일은 이미 없고, 다시 만들 수 있는 부품만 남아 있는 폴더 */
async function isHusk(dir, { used, now, useBirthtime }) {
  const st = await stat(dir);
  if (!st || now - lastOf(st, useBirthtime) < IDLE_DAYS * DAY || !used || await usedIn(used, dir)) return false;
  let parts = 0;
  const only = async (d) => {
    for (const e of await fsp.readdir(d, { withFileTypes: true })) {
      if (REMADE.has(e.name)) { if (e.isDirectory()) parts++; } else if (!e.isDirectory() || !(await only(path.join(d, e.name)))) return false;
    }
    return true;
  };
  return (await only(dir).catch(() => false)) && parts > 0;
}

/** 복사본이 있을 만한 자리를 훑는다 */
async function findCopies(home, repos) {
  const out = new Map();
  /** 안에서 복사본을 하나라도 찾았으면 true */
  const visit = async (dir, tool, depth, top) => {
    let any = false;
    for (const e of await list(dir)) {
      if (!e.isDirectory()) continue;
      const p = path.join(dir, e.name);
      let hit = !!(await stat(path.join(p, '.git')));
      if (hit) out.set(p, { path: p, tool }); else if (depth > 0) hit = await visit(p, tool, depth - 1, false);
      if (!hit && top) out.set(p, { path: p, tool, bare: true }); // 저장소의 흔적이 없는 폴더
      any = any || hit;
    }
    return any;
  };
  for (const [rel, tool] of ROOTS) await visit(path.join(home, rel), tool, 2, true);
  for (const r of repos) await visit(path.join(r, INSIDE), '클로드 코드', 2, true);
  return [...out.values()];
}

// ---------- 지난 버전 ----------
/** 클로드 코드의 지난 버전. 지금 쓰는 것, 가장 새것, 실행 중인 것은 뺀다. 무엇을 쓰는지 모르면 아무것도 고르지 않는다 */
async function oldVersions(home, used, now) {
  const dir = path.join(home, VERSIONS);
  const [live, base] = await Promise.all([real(path.join(home, '.local/bin/claude')), real(dir)]);
  if (!used || !live || path.dirname(live) !== base) return [];
  const names = (await list(dir)).filter((e) => e.isFile() && /^\d+\.\d+\.\d+/.test(e.name)).map((e) => e.name).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
  const out = [];
  for (const n of names.slice(1)) {
    const p = path.join(dir, n); const at = path.join(base, n); const st = await stat(p);
    if (!st || at === live || used.has(p) || used.has(at) || now - st.mtimeMs < DAY || st.size < MIN_ITEM) continue;
    out.push({ path: p, name: `클로드 코드 지난 버전 ${n}`, size: st.size, mtimeMs: st.mtimeMs, ai: 'version' });
  }
  return out;
}

// ---------- 오래된 대화 기록 ----------
/** 어떤 대화인지: 기록 앞부분에 적힌 프로젝트 이름과 처음 건넨 말 */
async function aboutChat(file) {
  const out = { project: null, first: null };
  const h = await fsp.open(file).catch(() => null); if (!h) return out;
  try {
    const { buffer, bytesRead } = await h.read(Buffer.alloc(300000), 0, 300000, 0);
    for (const line of buffer.toString('utf8', 0, bytesRead).split('\n')) {
      let o; try { o = JSON.parse(line); } catch { continue; }
      const cwd = o.cwd || (o.payload && o.payload.cwd);
      if (!out.project && typeof cwd === 'string') out.project = path.basename(cwd.split('/.claude/worktrees/')[0]) || null;
      if (!out.first && o.type === 'user' && !o.isMeta && o.message) {
        const c = o.message.content; const part = Array.isArray(c) ? c.find((x) => x && x.type === 'text') : { text: c };
        const said = String((part && part.text) || '').replace(/<([\w-]+)[^>]*>[\s\S]*?<\/\1>/g, ' ').replace(/\s+/g, ' ').trim();
        if (said) out.first = said.length > 50 ? `${said.slice(0, 50)}…` : said;
      }
      if (out.project && out.first) break;
    }
  } catch { /* 이름을 못 붙일 뿐이다 */ } finally { await h.close(); }
  return out;
}
const chatName = (a, what) => [a.project, a.first ? `“${a.first}”` : what].filter(Boolean).join(' · ');

async function oldChats(home, { now, isCancelled }) {
  const old = (t) => now - t >= CHAT_DAYS * DAY; const out = [];
  const folder = async (p, name) => {
    const i = await dirInfo(p, isCancelled);
    if (i.size >= MIN_ITEM && !i.denied && old(i.newestMs)) out.push({ path: p, name: await name(), size: i.size, mtimeMs: i.newestMs, newestMs: i.newestMs, isDir: true, ai: 'chat' });
  };
  const file = async (p, st, what) => { if (st.size >= MIN_ITEM && old(st.mtimeMs)) out.push({ path: p, name: chatName(await aboutChat(p), what), size: st.size, mtimeMs: st.mtimeMs, ai: 'chat' }); };

  // 클로드 코드: 대화 하나는 <번호>.jsonl 파일과, 있으면 같은 번호의 폴더다. 기억해 둔 내용(memory)이나 다른 것은 건드리지 않는다
  const base = path.join(home, '.claude/projects');
  for (const d of (await list(base)).filter((e) => e.isDirectory())) for (const e of await list(path.join(base, d.name))) {
    if (isCancelled()) return out;
    const id = /^([0-9a-f]{8}-[0-9a-f-]{27})(\.jsonl)?$/i.exec(e.name); if (!id) continue;
    const p = path.join(base, d.name, e.name); const talk = path.join(base, d.name, `${id[1]}.jsonl`); const st = await stat(talk);
    if (id[2] && e.isFile() && st) await file(p, st, '클로드와 나눈 대화');
    else if (!id[2] && e.isDirectory() && (!st || old(st.mtimeMs))) await folder(p, async () => `${chatName(await aboutChat(talk), '클로드와 나눈 대화')}에 딸린 기록`);
  }
  // 코덱스: 대화를 해/달/날 폴더에 둔다. 달마다 하나로 묶는다
  const codex = path.join(home, '.codex/sessions');
  for (const y of (await list(codex)).filter((e) => e.isDirectory() && /^\d{4}$/.test(e.name))) for (const m of (await list(path.join(codex, y.name))).filter((e) => e.isDirectory() && /^\d\d$/.test(e.name))) {
    if (isCancelled()) return out;
    await folder(path.join(codex, y.name, m.name), async () => `코덱스와 나눈 대화 · ${y.name}년 ${Number(m.name)}월`);
  }
  const kept = path.join(home, '.codex/archived_sessions');
  for (const e of (await list(kept)).filter((x) => x.isFile() && /\.jsonl$/.test(x.name))) { const p = path.join(kept, e.name); const st = await stat(p); if (st) await file(p, st, '코덱스에 보관한 대화'); }
  return out;
}

// ---------- 모두 모으기 ----------
/**
 * @param {{home: string, repos: Iterable<string>, now?: number, useBirthtime?: boolean, isCancelled?: () => boolean}} o repos: 훑는 동안 찾은 프로젝트 폴더들
 * @returns {Promise<{items: object[], chats: object[], held: Array<{name: string, path: string, why: string, size: number}>}>}
 */
async function findAgents({ home, repos, now = Date.now(), useBirthtime = true, isCancelled = () => false }) {
  const copies = await findCopies(home, repos); const items = []; const held = [];
  const hasOld = (await list(path.join(home, VERSIONS))).length > 1;
  const used = copies.length || hasOld ? await inUse() : null; const git = copies.length ? await findGit() : null;
  const ctx = { git, used, now, useBirthtime };
  const folder = (p, name, i, ai) => items.push({ path: p, name, size: i.size, mtimeMs: i.newestMs, newestMs: i.newestMs, isDir: true, ai });

  const look = async (c) => {
    if (c.bare) {
      const i = await isHusk(c.path, ctx) ? await dirInfo(c.path, isCancelled) : null; if (!i || i.denied || i.repo || i.size < MIN_ITEM) return;
      const inner = (await list(c.path)).find((e) => e.isDirectory() && !REMADE.has(e.name));
      folder(c.path, `${inner ? inner.name : path.basename(c.path)} · ${c.tool}가 지우다 만 복사본`, i, 'husk'); return;
    }
    const v = await judge(c.path, ctx); const w = await weigh(c.path, isCancelled); if (isCancelled()) return;
    // 코덱스는 <번호>/<프로젝트> 모양으로 두므로 번호로, 클로드 코드는 복사본마다 붙인 이름으로 구분한다
    const own = path.basename(c.path); const nick = v.origin && own === path.basename(v.origin.root) ? path.basename(path.dirname(c.path)) : own;
    const where = v.origin ? `${path.basename(v.origin.root)} › ${nick}` : own; const title = `${where} · ${c.tool} 작업용 복사본`;
    let { why, idle } = v;
    if (now - w.newestMs < IDLE_DAYS * DAY) { why = RECENT; idle = false; } else if (!why && w.denied) why = UNSURE; else if (!why && w.nested) why = '안에 다른 프로젝트가 들어 있어요';
    if (!why) { if (w.size >= MIN_ITEM) folder(c.path, title, w, 'copy'); return; }
    held.push({ name: title, path: c.path, why, size: w.size });
    // 통째로는 남기더라도, 쉬고 있는 복사본의 부품은 설치 명령으로 다시 받을 수 있다
    if (idle) for (const rel of v.parts) {
      const kind = KINDS.find((k) => k.name === path.basename(rel)); const p = path.join(c.path, rel); if (!kind) continue;
      const needs = [...kind.by.map((n) => path.join(path.dirname(p), n)), ...(kind.has ? [path.join(p, kind.has)] : [])];
      if ((await Promise.all(needs.map(stat))).some((st) => !st) || await stat(path.join(p, '.pnpm'))) continue;
      const i = await dirInfo(p, isCancelled); if (!i.denied && !i.repo && i.size >= MIN_ITEM) folder(p, `${where} · 복사본의 ${kind.what} (${kind.name})`, i, 'part');
    }
  };
  const line = [...copies]; await Promise.all(Array.from({ length: 3 }, async () => { while (line.length && !isCancelled()) await look(line.shift()).catch(() => {}); }));
  if (!isCancelled()) items.push(...await oldVersions(home, used, now));
  const chats = isCancelled() ? [] : await oldChats(home, { now, isCancelled });
  const big = (a, b) => b.size - a.size;
  return { items: items.sort(big), chats: chats.sort(big), held: held.sort(big) };
}

let turn = Promise.resolve();
/** 지우기 직전에 한 번 더. 검사한 뒤로 사정이 달라졌으면 까닭을 돌려준다. 프로그램을 한꺼번에 많이 띄우지 않게 하나씩 본다 */
function recheck(p, kind, { home, now = Date.now(), useBirthtime = process.platform === 'darwin' }) {
  const look = async () => {
    if (kind === 'chat') return null; // 크기와 날짜가 그대로인지는 이미 확인했다
    const used = await inUse();
    if (kind === 'version') return (await oldVersions(home, used, now)).some((v) => v.path === p) ? null : '지금 쓰는 버전일 수 있어서 남겨뒀어요';
    if (kind === 'husk') return await isHusk(p, { used, now, useBirthtime }) ? null : '그 사이에 다시 쓰기 시작해서 남겨뒀어요';
    let root = p; if (kind === 'part') while (root !== path.dirname(root) && !(await stat(path.join(root, '.git')))) root = path.dirname(root);
    const v = await judge(root, { git: await findGit(), used, now, useBirthtime });
    return kind === 'part' && v.idle ? null : v.why;
  };
  const mine = turn.then(look); turn = mine.catch(() => {}); return mine;
}

module.exports = { findAgents, recheck, IDLE_DAYS, CHAT_DAYS };
