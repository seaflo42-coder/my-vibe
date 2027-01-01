'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { runScan } = require('../src/core/scan');
const { validateDeletion } = require('../src/core/safety');
const { addAi, age, git, put } = require('./ai');

const MB = 1e6; const useBirthtime = process.platform === 'darwin';
let home; let ai; let busy; let r;
const rel = (p) => path.relative(home, p);
const cat = (id) => (r.categories.find((c) => c.id === id) || { items: [] }).items;
const known = () => new Map(r.categories.flatMap((c) => c.items).map((i) => [i.path, i]));
const check = (...paths) => validateDeletion(paths, { home, known: known() });

test.before(async () => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'malkkeum-ai-')));
  ai = addAi(home);
  // 지금 누군가 일하고 있는 복사본
  git(ai.shop, 'worktree', 'add', '-q', ai.at('busy'), '-b', 'worktree-busy'); put(path.join(ai.at('busy'), 'node_modules/x/index.js'), 2 * MB);
  age(ai.at('busy'), 40); age(path.join(ai.shop, '.git'), 40);
  busy = spawn('sleep', ['300'], { cwd: ai.at('busy') }); await new Promise((ok) => setTimeout(ok, 300));
  r = await runScan({ home, roots: [], minDupSize: MB, useBirthtime });
});
test.after(() => { busy.kill(); fs.rmSync(home, { recursive: true, force: true }); });

test('AI 작업용 복사본: 잃는 것이 없다고 확인된 것만 추천한다', () => {
  const copies = cat('ai').filter((i) => i.ai === 'copy').map((i) => rel(i.path)).sort();
  assert.deepStrictEqual(copies, ['.codex/worktrees/a1/shop', ...['clean', 'pushed', 'same', 'stale'].map((n) => `Projects/shop/.claude/worktrees/${n}`)]);
  assert.match(cat('ai').find((i) => i.path === ai.at('clean')).name, /^shop › clean · 클로드 코드 작업용 복사본$/);
  assert.match(cat('ai').find((i) => i.path === ai.codex('a1')).name, /^shop › a1 · 코덱스 작업용 복사본$/);
});

test('AI 작업용 복사본: 남긴 것마다 까닭이 있다', () => {
  const why = Object.fromEntries(r.held.map((h) => [path.basename(h.path) === 'shop' ? path.basename(path.dirname(h.path)) : path.basename(h.path), h.why]));
  assert.deepStrictEqual(why, {
    local: '아직 올리거나 합치지 않은 작업이 있어요', b2: '아직 올리거나 합치지 않은 작업이 있어요',
    edited: '저장하지 않은 작업이 있어요', added: '저장하지 않은 작업이 있어요',
    secret: '비밀 설정 파일이 들어 있어요 (.env.local)', result: '만들어 둔 결과물이 들어 있어요 (dist)', notes: '원본에 없는 파일이 있어요 (notes)',
    hidden: '따로 숨겨 둔 변경이 있어요', locked: '지우지 않도록 잠겨 있어요', nested: '안에 다른 프로젝트가 들어 있어요',
    fresh: '최근 7일 안에 썼어요', busy: '지금 쓰고 있어요', c3: '원본 프로젝트를 찾지 못했어요',
  });
});

test('남긴 복사본에서도 쉬고 있으면 다시 받을 수 있는 부품은 추천한다', () => {
  const parts = cat('ai').filter((i) => i.ai === 'part').map((i) => rel(i.path)).sort();
  assert.deepStrictEqual(parts, ['.codex/worktrees/b2/shop', ...['added', 'edited', 'hidden', 'local', 'notes', 'result', 'secret'].map((n) => `Projects/shop/.claude/worktrees/${n}`)].map((d) => `${d}/node_modules`));
});

test('지우다 만 복사본은 다시 받을 수 있는 부품만 남았을 때 추천한다', () => {
  assert.deepStrictEqual(cat('ai').filter((i) => i.ai === 'husk').map((i) => rel(i.path)), ['.codex/worktrees/d4']);
});

test('클로드 코드의 지난 버전: 쓰는 것과 가장 새것은 남긴다', () => {
  assert.deepStrictEqual(cat('ai').filter((i) => i.ai === 'version').map((i) => path.basename(i.path)).sort(), ['2.0.14', '2.0.9']);
});

test('오래된 대화: 기억 · 설정 · 로그인 정보와 최근 대화는 나오지 않는다', () => {
  const names = Object.fromEntries(cat('chats').map((i) => [rel(i.path).replace(/-1111.*?111(?=\.|$)/, ''), i.name]));
  assert.deepStrictEqual(names, {
    '.claude/projects/-Users-me-shop/11111111.jsonl': 'shop · “장바구니 화면을 만들어 줘”',
    '.claude/projects/-Users-me-shop/11111111': 'shop · “장바구니 화면을 만들어 줘”에 딸린 기록',
    '.codex/sessions/2025/03': '코덱스와 나눈 대화 · 2025년 3월',
  });
  const all = [...known().keys()].map(rel); for (const bad of ['memory', 'settings.json', 'history.jsonl', 'auth.json']) assert.ok(!all.some((p) => p.includes(bad)), bad);
});

test('낯선 프로그램을 실행하게 만드는 프로젝트 설정이 있으면 실행하지 않고 남긴다', async () => {
  const { findAgents } = require('../src/core/agents');
  const mark = path.join(home, '실행됨');
  put(path.join(ai.shop, '.git/info/attributes'), '* filter=evil\n'); git(ai.shop, 'config', 'filter.evil.clean', `touch "${mark}"; cat`);
  try {
    const now = await findAgents({ home, repos: [ai.shop], useBirthtime });
    assert.ok(now.held.some((h) => h.path === ai.at('clean') && h.why === '상태를 확인하지 못했어요'));
    assert.ok(!now.items.some((i) => i.ai === 'copy')); assert.ok(!fs.existsSync(mark));
  } finally { git(ai.shop, 'config', '--remove-section', 'filter.evil'); fs.rmSync(path.join(ai.shop, '.git/info/attributes')); }
});

test('지우기 직전에 다시 확인한다: 검사한 뒤로 새 작업이 생긴 복사본은 남긴다', async () => {
  const all = [ai.at('clean'), ai.at('pushed'), ai.codex('a1'), path.join(home, '.local/share/claude/versions/2.0.9'), path.join(home, '.codex/worktrees/d4'), path.join(ai.at('local'), 'node_modules')];
  assert.deepStrictEqual((await check(...all)).rejected, []);
  // 파일 크기와 날짜는 그대로인데 저장소에만 새 작업이 생긴 경우
  git(ai.at('clean'), 'commit', '-q', '--allow-empty', '-m', '새 작업'); for (const n of ['HEAD', 'logs/HEAD', 'index']) { const t = new Date(Date.now() - 40 * 864e5); fs.utimesSync(path.join(ai.shop, '.git/worktrees/clean', n), t, t); }
  fs.rmSync(path.join(home, '.local/bin/claude')); fs.symlinkSync(path.join(home, '.local/share/claude/versions/2.0.9'), path.join(home, '.local/bin/claude'));
  const again = await check(...all);
  assert.deepStrictEqual(again.rejected.map((x) => [rel(x.path), x.reason]), [
    ['Projects/shop/.claude/worktrees/clean', '아직 올리거나 합치지 않은 작업이 있어요'],
    ['.local/share/claude/versions/2.0.9', '지금 쓰는 버전일 수 있어서 남겨뒀어요'],
  ]);
});

test('복사본을 치워도 원본 프로젝트와 올린 작업은 그대로이고, 되돌려 놓으면 다시 쓸 수 있다', () => {
  const before = git(ai.shop, 'for-each-ref'); const dir = ai.at('pushed'); const away = path.join(home, '치운 것');
  fs.renameSync(dir, away);
  assert.strictEqual(git(ai.shop, 'for-each-ref'), before); assert.strictEqual(git(ai.shop, 'status', '--porcelain'), ''); git(ai.shop, 'fsck');
  fs.renameSync(away, dir); assert.strictEqual(git(dir, 'status', '--porcelain'), '');
});
