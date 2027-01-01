'use strict';
// 시험용: 클로드 코드와 코덱스가 일하고 남긴 것을 진짜 git으로 똑같이 만든다.
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const MB = 1000 * 1000; const DAY = 864e5;
const git = (dir, ...a) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const put = (p, size = 10, ch = 'a') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof size === 'string' ? size : Buffer.alloc(size, ch)); return p; };
/** 폴더째 오래된 것으로 만든다 (안쪽부터: 바깥을 먼저 바꾸면 다시 새것이 된다) */
function age(p, days) {
  const st = fs.lstatSync(p); if (st.isSymbolicLink()) return;
  if (st.isDirectory()) for (const n of fs.readdirSync(p)) age(path.join(p, n), days);
  const t = new Date(Date.now() - days * DAY); fs.utimesSync(p, t, t);
}

/** @returns {{shop: string, at: (name: string) => string, codex: (id: string) => string}} */
function addAi(home) {
  const shop = path.join(home, 'Projects/shop'); const at = (n) => path.join(shop, '.claude/worktrees', n); const codex = (id) => path.join(home, '.codex/worktrees', id, 'shop');
  const origin = path.join(home, '.git-server/shop.git'); // 인터넷 저장소 대신
  fs.mkdirSync(shop, { recursive: true }); fs.mkdirSync(origin, { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]); execFileSync('git', ['init', '-q', '-b', 'main', shop]);
  put(path.join(shop, 'package.json'), '{}'); put(path.join(shop, 'src/app.js'), 'let a = 1;\n');
  put(path.join(shop, '.gitignore'), 'node_modules\n.env*\ndist\n.claude/\nlocal.json\nnotes/\n');
  git(shop, 'add', '.'); git(shop, 'commit', '-qm', '처음'); git(shop, 'remote', 'add', 'origin', origin); git(shop, 'push', '-q', 'origin', 'main');
  put(path.join(shop, 'local.json'), '{"a":1}');
  const claude = (n) => { git(shop, 'worktree', 'add', '-q', at(n), '-b', `worktree-${n}`); return at(n); };
  const openai = (id) => { git(shop, 'worktree', 'add', '-q', '--detach', codex(id)); return codex(id); };
  const commit = (d) => { put(path.join(d, 'src/new.js'), `let b = '${path.basename(path.dirname(d)) + path.basename(d)}';\n`); git(d, 'add', '.'); git(d, 'commit', '-qm', '새 작업'); };
  const parts = (d, mb) => put(path.join(d, 'node_modules/x/index.js'), mb * MB);

  // 지워도 되는 것
  parts(claude('clean'), 6);
  const pushed = claude('pushed'); parts(pushed, 5); commit(pushed); git(pushed, 'push', '-q', 'origin', 'worktree-pushed');
  const same = claude('same'); parts(same, 4); put(path.join(same, 'local.json'), '{"a":1}'); put(path.join(same, 'dist/main.js'), 2 * MB);
  const stale = claude('stale'); parts(stale, 3); git(shop, 'worktree', 'lock', '--reason', 'claude session (pid 999999999)', stale);
  parts(openai('a1'), 7);
  // 남겨야 하는 것
  const local = claude('local'); parts(local, 8); commit(local);
  const edited = claude('edited'); parts(edited, 2); put(path.join(edited, 'src/app.js'), 'let a = 2;\n');
  const added = claude('added'); parts(added, 2); put(path.join(added, '메모.txt'), 'x');
  const secret = claude('secret'); parts(secret, 2); put(path.join(secret, '.env.local'), 'KEY=1');
  const result = claude('result'); parts(result, 2); put(path.join(result, 'dist/영상.mp4'), MB);
  const notes = claude('notes'); parts(notes, 2); put(path.join(notes, 'notes/a.md'), 'x');
  const hidden = claude('hidden'); parts(hidden, 2); git(hidden, 'update-index', '--assume-unchanged', 'src/app.js'); put(path.join(hidden, 'src/app.js'), 'let a = 3;\n');
  const locked = claude('locked'); parts(locked, 2); git(shop, 'worktree', 'lock', locked);
  const nested = claude('nested'); parts(nested, 2); execFileSync('git', ['init', '-q', path.join(nested, 'node_modules/mine')]);
  parts(claude('fresh'), 2);
  const mine = openai('b2'); parts(mine, 2); commit(mine);
  const lost = openai('c3'); parts(lost, 2); put(path.join(lost, '.git'), 'gitdir: /없는/곳');
  put(path.join(home, '.codex/worktrees/d4/shop/node_modules/x/index.js'), 3 * MB); // 지우다 만 복사본
  put(path.join(home, '.codex/worktrees/e5/shop/node_modules/x/index.js'), 3 * MB); put(path.join(home, '.codex/worktrees/e5/shop/내 글.txt'), 'x');

  // 클로드 코드의 버전: 2.1.9를 쓰고 있다
  const bin = path.join(home, '.local/share/claude/versions'); for (const v of ['2.0.9', '2.0.14', '2.1.9', '2.1.10']) put(path.join(bin, v), 2 * MB);
  fs.mkdirSync(path.join(home, '.local/bin'), { recursive: true }); fs.symlinkSync(path.join(bin, '2.1.9'), path.join(home, '.local/bin/claude'));

  // 대화 기록
  const talk = (cwd, text, mb) => `${JSON.stringify({ type: 'mode' })}\n${JSON.stringify({ type: 'user', cwd, message: { role: 'user', content: `<x>숨은 글</x>${text}` } })}\n${'z'.repeat(mb * MB)}\n`;
  const proj = path.join(home, '.claude/projects/-Users-me-shop'); const id = (n) => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
  put(path.join(proj, `${id(1)}.jsonl`), talk(at('clean'), '장바구니 화면을 만들어 줘', 3)); put(path.join(proj, id(1), 'tool-results/a.txt'), 2 * MB);
  put(path.join(proj, `${id(2)}.jsonl`), talk(shop, '어제 하던 일을 이어서 하자', 3)); put(path.join(proj, id(2), 'tool-results/a.txt'), 2 * MB);
  put(path.join(proj, 'memory/MEMORY.md'), 2 * MB); put(path.join(home, '.claude/settings.json'), 2 * MB); put(path.join(home, '.claude/history.jsonl'), 2 * MB);
  put(path.join(home, '.codex/sessions/2025/03/04/rollout-a.jsonl'), 4 * MB); put(path.join(home, '.codex/auth.json'), 2 * MB);

  for (const d of ['Projects/shop', '.codex', '.claude', '.local']) age(path.join(home, d), 40);
  age(at('fresh'), 1); age(path.join(proj, `${id(2)}.jsonl`), 2);
  return { shop, at, codex };
}

/** 화면: 정리 추천에서 골라 지우고, 남겨 둔 까닭을 본다 */
async function checkAi({ page, home, ai, shot, settle }) {
  const { soundOn } = require('./tabs'); const sound = soundOn(page); page.setDefaultTimeout(15000);
  const sec = (id) => page.locator(`.cat[data-sec="${id}"]`); const names = (id) => sec(id).locator('.row .name').allInnerTexts();
  const row = (id, name) => sec(id).locator('.row').filter({ hasText: name }).first();
  const open = async (id) => { await sec(id).locator('.cat-head').click(); await sec(id).locator('.row').first().waitFor(); };
  const here = async () => assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '정리 추천', '보던 화면에 머묾');

  // 1. 묶음 둘. 잃는 것이 없다고 확인된 것만 나오고, 어느 프로젝트의 어느 복사본인지 보인다
  await page.click('.nav-item:has-text("정리 추천")'); await open('ai'); const all = await names('ai'); assert.ok(!(await sec('ai').innerText()).includes('14 파일'));
  for (const n of ['shop › clean · 클로드 코드 작업용 복사본', 'shop › a1 · 코덱스 작업용 복사본', 'shop › local · 복사본의 내려받은 부품 (node_modules)', 'shop · 코덱스가 지우다 만 복사본', '클로드 코드 지난 버전 2.0.9']) assert.ok(all.includes(n), `${n} ← ${all.join(' / ')}`);
  assert.ok(!all.some((n) => /secret · 클로드|edited · 클로드|2\.1\./.test(n)), all.join(' / ')); await sound('AI 작업이 남긴 것'); await shot('50-ai');

  // 2. 남겨 둔 복사본과 그 까닭
  const note = page.locator('#heldNote'); await note.scrollIntoViewIfNeeded(); assert.match(await note.innerText(), /복사본 가운데 12개\(.+\)는/); await sound('남겨 둔 줄');
  await note.locator('.btn').click(); await page.waitForSelector('.modal .stack'); const why = await page.locator('.modal').innerText();
  for (const t of ['복사본 12개를 남겨 둔 까닭', 'shop › secret', '비밀 설정 파일이 들어 있어요 (.env.local)', '아직 올리거나 합치지 않은 작업이 있어요']) assert.ok(why.includes(t), why);
  await settle(300); await sound('남겨 둔 까닭'); await shot('51-ai-held'); await page.click('.modal .btn:has-text("닫기")'); await page.waitForSelector('.modal', { state: 'detached' }); await here();

  // 3. 고른 뒤에 새 작업이 생긴 복사본은 남고, 나머지는 휴지통으로 간다. 원본과 올린 작업은 그대로다
  const refs = git(ai.shop, 'for-each-ref');
  for (const n of ['shop › clean ·', 'shop › pushed ·', '지난 버전 2.0.9']) await row('ai', n).click();
  put(path.join(ai.at('clean'), '방금 쓴 글.txt'), 'x');
  await page.locator('#cmdbar .btn:has-text("휴지통으로")').first().click(); await page.click('.modal .btn.primary, .modal .btn.danger');
  await page.waitForSelector('.modal:has-text("그대로 뒀어요")', { timeout: 30000 }); assert.match(await page.locator('.modal').innerText(), /바뀌었어요|저장하지 않은 작업/); await settle(200); await sound('남긴 것 알림'); await page.keyboard.press('Escape');
  await page.waitForSelector('.modal', { state: 'detached' }); await here(); const left = await names('ai');
  assert.ok(left.some((n) => n.startsWith('shop › clean ·')) && !left.some((n) => n.startsWith('shop › pushed ·') || n.endsWith('2.0.9')), left.join(' / '));
  assert.strictEqual(await page.locator('#cmdbar').innerText().then((t) => /고른 항목 없음/.test(t)), true, '안전을 위해 남긴 것은 선택이 풀린다');
  assert.ok(fs.existsSync(ai.at('clean')) && !fs.existsSync(ai.at('pushed')) && !fs.existsSync(path.join(home, '.local/share/claude/versions/2.0.9')));
  assert.strictEqual(git(ai.shop, 'for-each-ref'), refs); assert.strictEqual(git(ai.shop, 'status', '--porcelain'), '');

  // 4. 오래된 대화: 처음 건넨 말로 알아볼 수 있고, 지워도 기억해 둔 내용은 남는다
  await open('chats'); await sec('chats').scrollIntoViewIfNeeded(); assert.deepStrictEqual((await names('chats')).sort(), ['shop · “장바구니 화면을 만들어 줘”', 'shop · “장바구니 화면을 만들어 줘”에 딸린 기록', '코덱스와 나눈 대화 · 2025년 3월']);
  await sound('오래된 대화'); await shot('52-ai-chats');
  await row('chats', '딸린 기록').click(); await page.locator('#cmdbar .btn:has-text("휴지통으로")').first().click(); await page.click('.modal .btn.primary, .modal .btn.danger');
  await page.waitForFunction(() => document.querySelectorAll('.cat[data-sec="chats"] .row:not(.head)').length === 2, null, { timeout: 30000 }); await here();
  const proj = path.join(home, '.claude/projects/-Users-me-shop'); assert.ok(fs.existsSync(path.join(proj, 'memory/MEMORY.md'))); assert.strictEqual(fs.readdirSync(proj).length, 4);

  // 5. 좁은 창과 넓은 창
  for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: w < 1000 ? 640 : 900 }); await settle(300); await sound(`너비 ${w}`); await page.locator('#heldNote .btn').click(); await page.waitForSelector('.modal .stack'); await sound(`너비 ${w} 까닭`); await page.click('.modal .btn:has-text("닫기")'); await page.waitForSelector('.modal', { state: 'detached' }); }
}

module.exports = { addAi, checkAi, age, git, put };
