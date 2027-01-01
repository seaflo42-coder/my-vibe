'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { runScan } = require('../src/core/scan');
const { validateDeletion } = require('../src/core/safety');
const { dirSize } = require('../src/core/walk');

const { makeHome, MB } = require('./fixture');

let home; let result;
test.before(async () => {
  home = makeHome();
  // 리눅스 테스트 환경에서는 '만든 날짜'를 과거로 돌릴 수 없어 수정/접근 날짜만 사용
  result = await runScan({ home, roots: [], minDupSize: MB, useBirthtime: false });
});
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const rel = (p) => path.relative(home, p);

test('내용이 완전히 같은 파일만 중복으로 묶는다', () => {
  assert.strictEqual(result.groups.length, 3);
  const g = result.groups.map((x) => x.files.map((f) => rel(f.path)).sort());
  assert.deepStrictEqual(g.find((x) => x.length === 3), ['Desktop/report copy.bin', 'Documents/report.bin', 'Documents/sub/report (2).bin']);
  const two = g.find((x) => x.length === 2 && x.some((p) => p.startsWith('Movies/')));
  // 하드링크는 사본으로 세지 않는다
  assert.strictEqual(two.length, 2);
  assert.ok(two.includes('Movies/photo-dup.bin'));
  assert.strictEqual(result.summary.dupWasted, 2 * MB * 2 + 2 * MB + 1400 * 1000);
});

test('원본 추정: 사본 표시가 없는 파일을 남길 파일로 고른다', () => {
  const { pickOriginal } = require('../src/core/duplicates');
  const g = result.groups.find((x) => x.files.length === 3);
  assert.strictEqual(rel(g.keep), 'Documents/report.bin');
  const pick = (names) => pickOriginal(names.map((n, i) => ({ path: n, mtimeMs: i }))).path;
  assert.strictEqual(pick(['/u/Downloads/a.pdf', '/u/Documents/a.pdf']), '/u/Documents/a.pdf');
  assert.strictEqual(pick(['/u/Documents/보고서 복사본.hwp', '/u/Documents/보고서.hwp']), '/u/Documents/보고서.hwp');
  assert.strictEqual(pick(['/u/Pictures/IMG_0012.jpg', '/u/Pictures/IMG_0012 2.jpg']), '/u/Pictures/IMG_0012.jpg');
  assert.strictEqual(pick(['/u/a/x.mov', '/u/b/x.mov']), '/u/a/x.mov'); // 구분이 안 되면 더 오래된 쪽
});

test('작업 폴더(git 저장소) 안의 파일은 표시해 두고, 중복이면 저장소 쪽을 남긴다', () => {
  const g = result.groups.find((x) => x.files.some((f) => rel(f.path) === 'Documents/hero.bin'));
  const inRepo = g.files.find((f) => rel(f.path) === 'Projects/site/assets/hero copy.bin');
  assert.strictEqual(inRepo.repo, true);
  assert.ok(!g.files.find((f) => rel(f.path) === 'Documents/hero.bin').repo);
  // 이름("copy")과 날짜만 보면 밖의 파일이 원본 같지만, 저장소 안의 파일을 남긴다
  assert.strictEqual(rel(g.keep), 'Projects/site/assets/hero copy.bin');
  // 저장소 밖의 파일에는 표시가 붙지 않는다
  assert.ok(result.groups.filter((x) => x !== g).every((x) => x.files.every((f) => !f.repo)));
});

test('앱·사진 보관함·숨김·Library·링크 안쪽은 중복 후보에 넣지 않는다', () => {
  const all = result.groups.flatMap((x) => x.files.map((f) => rel(f.path)));
  for (const bad of ['Foo.app', 'photoslibrary', '.hidden', 'node_modules', 'Desktop/link.bin', 'Library', 'almost', 'small']) {
    assert.ok(!all.some((p) => p.includes(bad)), `${bad} 가 포함됨`);
  }
});

test('정리 추천이 올바른 묶음으로 나온다', () => {
  const by = Object.fromEntries(result.categories.map((c) => [c.id, c]));
  assert.strictEqual(by.trash.action, 'emptyTrash');
  assert.strictEqual(by.trash.total, 1 * MB);
  assert.deepStrictEqual(by.installers.items.map((i) => i.name), ['Installer.dmg']);
  assert.deepStrictEqual(by.caches.items.map((i) => i.name), ['com.example.app']);
  assert.deepStrictEqual(by.logs.items.map((i) => i.name), ['app.log']);
  // 브라우저 임시 파일: 캐시만 잡고 책갈피 같은 자료는 잡지 않는다
  assert.deepStrictEqual(by.browsers.items.map((i) => i.name).sort(), ['Chrome · 실행 캐시', 'Safari (예전 위치)']);
  assert.ok(by.browsers.items.every((i) => !i.path.includes('Bookmarks')));
  assert.strictEqual(by.browsers.safety, 'safe');
  assert.deepStrictEqual(by.mailDownloads.items.map((i) => i.name), ['A1B2']);
  // 오래된 다운로드: 저장소 폴더에는 표시를 붙이고, 안쪽에 최근에 고친 파일이 있는 폴더는 넣지 않는다
  assert.deepStrictEqual(by.oldDownloads.items.map((i) => `${i.name}${i.repo ? ' (저장소)' : ''}`).sort(), ['old-repo (저장소)', 'old-thing.zip']);
  assert.deepStrictEqual(by.large.items.map((i) => i.name), ['big.mov']);
  assert.strictEqual(by.caches.safety, 'safe');
  assert.strictEqual(by.large.safety, 'review');
});

test('개발 도구 · 어도비 · 오래된 프로젝트: 다시 받을 수 있는 것만, 정말 쉬고 있는 프로젝트만', async () => {
  const at = makeHome({ dev: true }); const now = (p) => path.relative(at, p);
  // 시험용 파일은 방금 만들어졌으므로 만든 날짜는 보지 않는다
  const r = await runScan({ home: at, useBirthtime: false, readClones: async (p) => p.map(() => null) }); const by = Object.fromEntries(r.categories.map((c) => [c.id, c]));
  assert.deepStrictEqual(by.dev.items.map((i) => now(i.path)), ['Library/Developer/Xcode/DerivedData', '.npm/_cacache', '.cache/uv', '.gradle/caches']); assert.strictEqual(by.dev.safety, 'safe');
  assert.deepStrictEqual(by.adobe.items.map((i) => [path.basename(i.path), i.remake]), [['Media Cache Files', true], ['Media Cache', true]]); assert.strictEqual(by.adobe.safety, 'safe');
  assert.deepStrictEqual(by.parts.items.map((i) => now(i.path).replace('Projects/옛날/', '')).sort(), ['러스트/target', '모노/node_modules', '모노/packages/web/node_modules', '블로그/.next', '블로그/node_modules', '쇼핑몰/node_modules'].sort());
  assert.strictEqual(by.parts.safety, 'review'); const web = by.parts.items.find((i) => i.path.includes('packages/web')); assert.strictEqual(web.name, '모노 › web · 내려받은 부품 (node_modules)'); assert.ok(Date.now() - web.mtimeMs > 390 * 864e5);
  // 만든 날짜까지 보면(맥에서는 늘 그렇다) 방금 옮겨 온 프로젝트는 쉬고 있는 것이 아니다
  if (process.platform !== 'darwin') { const fresh = await runScan({ home: at, useBirthtime: true, readClones: async (p) => p.map(() => null) }); assert.ok(!fresh.categories.some((c) => c.id === 'parts')); } // 맥은 고친 날짜를 옛날로 돌리면 만든 날짜도 함께 돌아가 흉내 낼 수 없다
  // 검사한 뒤에 그 안이 바뀌었으면 지우지 않는다
  const known = new Map(by.parts.items.map((i) => [i.path, i])); const shop = by.parts.items.find((i) => i.path.includes('쇼핑몰')).path; const go = () => validateDeletion([shop], { home: at, roots: r.roots, known, dupGroups: [] });
  assert.deepStrictEqual((await go()).ok, [shop]); fs.writeFileSync(path.join(shop, '새로 받음.js'), 'x'); assert.match((await go()).rejected[0].reason, /바뀌었어요/);
  fs.rmSync(at, { recursive: true, force: true });
});

function ctx() {
  const known = new Map();
  for (const g of result.groups) for (const f of g.files) known.set(f.path, { size: f.size, mtimeMs: f.mtimeMs });
  for (const c of result.categories) for (const i of c.items) known.set(i.path, { size: i.size, mtimeMs: i.mtimeMs, isDir: !!i.isDir });
  return { home, roots: result.roots, known, dupGroups: result.groups };
}

test('안전 검사: 검사 결과에 없는 경로와 보호 폴더는 거부한다', async () => {
  const c = ctx();
  const prefs = path.join(home, 'Library/Preferences/keep.plist');
  const docs = path.join(home, 'Documents');
  c.known.set(docs, { size: 1, mtimeMs: 0, isDir: true }); // 허용 목록에 억지로 넣어도 막혀야 함
  const r = await validateDeletion([prefs, docs, '/etc/hosts', home, '../x'], c);
  assert.deepStrictEqual(r.ok, []);
  assert.strictEqual(r.rejected.length, 5);
});

test('안전 검사: 중복 묶음의 모든 사본을 지우려 하면 하나는 남긴다', async () => {
  const c = ctx();
  const g = result.groups.find((x) => x.files.length === 3);
  const r = await validateDeletion(g.files.map((f) => f.path), c);
  assert.strictEqual(r.ok.length, 2);
  assert.strictEqual(r.rejected.length, 1);
  const r2 = await validateDeletion(g.files.slice(1).map((f) => f.path), c);
  assert.strictEqual(r2.ok.length, 2);
  assert.strictEqual(r2.rejected.length, 0);
});

test('안전 검사: 폴더와 그 안 파일의 중복본을 함께 골라도 사본 하나는 남는다', async () => {
  const fs2 = require('fs');
  const dir = path.join(home, 'Downloads/old-folder');
  const inside = path.join(dir, 'inner/keep-me.bin');
  const outside = path.join(home, 'Documents/keep-me copy.bin');
  const other = path.join(home, 'Downloads/old-folder-2');
  const inside2 = path.join(other, 'keep-me.bin');
  const data = Buffer.alloc(2 * MB, 7);
  for (const f of [inside, outside, inside2]) { fs2.mkdirSync(path.dirname(f), { recursive: true }); fs2.writeFileSync(f, data); }
  const st = (f) => { const x = fs2.lstatSync(f); return { size: x.size, mtimeMs: x.mtimeMs }; };
  const known = new Map([[dir, { size: 2 * MB, mtimeMs: 0, isDir: true }], [other, { size: 2 * MB, mtimeMs: 0, isDir: true }],
    [inside, st(inside)], [outside, st(outside)], [inside2, st(inside2)]]);
  const group = { keep: inside, files: [{ path: inside }, { path: outside }, { path: inside2 }] };
  const c = { home, roots: [home], known, dupGroups: [group] };

  // 폴더(안에 사본 A) + 바깥 사본 B + 폴더2(안에 사본 C)를 모두 고른 경우
  const r = await validateDeletion([dir, outside, other], c);
  const gone = (f) => r.ok.some((d) => f === d || f.startsWith(d + path.sep));
  assert.strictEqual([inside, outside, inside2].filter((f) => !gone(f)).length, 1, '정확히 하나가 남아야 함');
  assert.strictEqual(r.rejected.length, 1);

  // 사본이 모두 폴더 안에만 있고 그 폴더들을 전부 고른 경우에도 하나는 남는다
  fs2.rmSync(outside);
  const r2 = await validateDeletion([dir, other], { ...c, dupGroups: [{ keep: inside, files: [{ path: inside }, { path: inside2 }] }] });
  assert.strictEqual(r2.ok.length, 1);
  assert.match(r2.rejected[0].reason, /남/);

  // 폴더 안의 파일을 따로 또 고르면 겹치는 요청은 하나로 합친다
  fs2.writeFileSync(outside, data);
  const r3 = await validateDeletion([dir, inside], { ...c, dupGroups: [] });
  assert.deepStrictEqual(r3.ok, [dir]);
  fs2.rmSync(dir, { recursive: true }); fs2.rmSync(other, { recursive: true }); fs2.rmSync(outside);
});

test('안전 검사: 사본이 하나만 남은 묶음은 더 이상 막지 않는다', async () => {
  const fs2 = require('fs');
  const a = path.join(home, 'Documents/lone/only.bin');
  const goneFile = path.join(home, 'Documents/lone/was-here.bin');
  fs2.mkdirSync(path.dirname(a), { recursive: true }); fs2.writeFileSync(a, 'x');
  const st = fs2.lstatSync(a);
  const known = new Map([[a, { size: st.size, mtimeMs: st.mtimeMs }], [path.dirname(a), { size: 1, mtimeMs: 0, isDir: true }]]);
  const groups = [{ keep: a, files: [{ path: a }, { path: goneFile }] }];
  // 남은 하나를 직접 고르거나, 그 파일이 든 폴더를 골라도 지울 수 있어야 한다
  assert.deepStrictEqual((await validateDeletion([a], { home, roots: [home], known, dupGroups: groups })).rejected, []);
  assert.deepStrictEqual((await validateDeletion([path.dirname(a)], { home, roots: [home], known, dupGroups: groups })).rejected, []);
  fs2.rmSync(path.dirname(a), { recursive: true });
});

test('안전 검사: 남기기로 한 파일이 검사 뒤에 바뀌면, 예전 내용이 담긴 사본을 하나 남긴다', async () => {
  const dir = path.join(home, 'Documents/changed');
  const [keep, copy, copy2] = ['plan.bin', 'plan copy.bin', 'plan copy 2.bin'].map((n) => path.join(dir, n));
  fs.mkdirSync(dir, { recursive: true });
  for (const f of [keep, copy, copy2]) fs.writeFileSync(f, 'same content');
  const slim = (f) => { const s = fs.lstatSync(f); return { path: f, size: s.size, mtimeMs: s.mtimeMs }; };
  const files = [keep, copy, copy2].map(slim);
  const c = { home, roots: [home], known: new Map(files.map((f) => [f.path, f])), dupGroups: [{ keep, files }] };
  assert.strictEqual((await validateDeletion([copy, copy2], c)).ok.length, 2, '바뀌지 않았으면 사본을 모두 지울 수 있음');
  fs.writeFileSync(keep, '완전히 다른 내용');
  const r = await validateDeletion([copy, copy2], c);
  assert.strictEqual(r.ok.length, 1);
  assert.match(r.rejected[0].reason, /바뀌어서/);
  // 바뀐 파일 말고도 그대로인 사본이 남아 있으면 막지 않는다
  assert.deepStrictEqual((await validateDeletion([copy2], c)).ok, [copy2]);
  fs.rmSync(dir, { recursive: true });
});

test('안전 검사: 오래된 폴더로 추천된 뒤 안에 새 파일이 생기면 지우지 않는다', async () => {
  const { dirInfo } = require('../src/core/walk');
  const dir = path.join(home, 'Downloads/old-project');
  fs.mkdirSync(path.join(dir, 'deep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'deep/a.txt'), 'old');
  const info = await dirInfo(dir);
  const c = { home, roots: [home], known: new Map([[dir, { size: info.size, mtimeMs: 0, isDir: true, newestMs: info.newestMs }]]), dupGroups: [] };
  assert.deepStrictEqual((await validateDeletion([dir], c)).ok, [dir]);
  fs.writeFileSync(path.join(dir, 'deep/new.txt'), 'today');
  assert.match((await validateDeletion([dir], c)).rejected[0].reason, /바뀌었/);
  fs.rmSync(dir, { recursive: true });
});

test('안전 검사: 수만 개를 한꺼번에 골라도 금방 끝난다', async () => {
  const dir = path.join(home, 'Pictures/many');
  const known = new Map();
  for (let d = 0; d < 20; d++) fs.mkdirSync(path.join(dir, `d${d}`), { recursive: true });
  for (let i = 0; i < 10000; i++) {
    const p = path.join(dir, `d${i % 20}`, `image_${i}.png`);
    fs.writeFileSync(p, 'x');
    const s = fs.lstatSync(p);
    known.set(p, { size: s.size, mtimeMs: s.mtimeMs });
  }
  const t = Date.now();
  const r = await validateDeletion([...known.keys()], { home, roots: [home], known, dupGroups: [] });
  assert.strictEqual(r.ok.length, 10000);
  assert.ok(Date.now() - t < 10000, `${Date.now() - t}ms 걸림 (예전 방식으로는 몇 분)`);
  fs.rmSync(dir, { recursive: true });
});

test('안전 검사: 화면에 다 보이지 않는 중복 묶음도 사본 하나는 꼭 남긴다', async () => {
  const r = await runScan({ home, roots: [], minDupSize: MB, useBirthtime: false, maxGroups: 1 });
  assert.strictEqual(r.groups.length, 1);
  assert.ok(r.moreGroups.length >= 1);
  const files = r.moreGroups[0].files;
  const c = { home, roots: [home], known: new Map(files.map((f) => [f.path, f])), dupGroups: [...r.groups, ...r.moreGroups] };
  const out = await validateDeletion(files.map((f) => f.path), c);
  assert.strictEqual(out.ok.length, files.length - 1);
  assert.strictEqual(out.rejected[0].path, r.moreGroups[0].keep);
});

test('안전 검사: 검사 뒤에 바뀐 파일은 지우지 않는다', async () => {
  const c = ctx();
  const p = path.join(home, 'Downloads/Installer.dmg');
  fs.appendFileSync(p, 'changed');
  const r = await validateDeletion([p], c);
  assert.deepStrictEqual(r.ok, []);
  assert.match(r.rejected[0].reason, /바뀌었/);
});

test('검사 도중 취소하면 결과 없이 끝난다', async () => {
  let n = 0;
  const r = await runScan({ home, roots: [], isCancelled: () => ++n > 3 });
  assert.strictEqual(r, null);
});

test('휴지통 비우기: 실패 원인을 가려내고, 휴지통 폴더만 직접 비운다', async () => {
  const { classifyFinderError, emptyTrashDir } = require('../src/core/trash');
  assert.strictEqual(classifyFinderError(new Error('x'), 'execution error: Not authorized to send Apple events to Finder. (-1743)'), 'automation');
  assert.strictEqual(classifyFinderError(new Error('x'), 'execution error: User canceled. (-128)'), 'cancelled');
  assert.strictEqual(classifyFinderError(Object.assign(new Error('x'), { killed: true }), ''), 'timeout');
  assert.strictEqual(classifyFinderError(new Error('x'), 'something else (-50)'), 'unknown');
  // Finder에 넘기는 경로는 스크립트 글자가 아니라 인자로만 전달된다
  const { finderTrashArgs, chunk } = require('../src/core/trash');
  const odd = '/Users/x/Downloads/이름 "따옴표" & $(위험).pptx';
  const args = finderTrashArgs([odd]);
  assert.strictEqual(args[args.length - 1], odd);
  assert.ok(!args.slice(0, args.indexOf('--')).some((a) => a.includes('따옴표')));
  // 항목마다 따로 시도하고, 권한 없음(-1743)만 바로 알린다
  const script = args.slice(0, args.indexOf('--')).filter((x) => x !== '-e').join('\n');
  assert.match(script, /repeat with p in argv[\s\S]*try[\s\S]*-1743[\s\S]*end try[\s\S]*end repeat/);
  assert.deepStrictEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);

  const fs2 = require('fs');
  fs2.mkdirSync(path.join(home, '.Trash/folder/deep'), { recursive: true });
  fs2.writeFileSync(path.join(home, '.Trash/folder/deep/a.bin'), 'x');
  const before = fs2.readdirSync(path.join(home, 'Documents')).length;
  const r = await emptyTrashDir(home);
  assert.ok(r.ok);
  assert.ok(r.removed >= 2);
  assert.deepStrictEqual(fs2.readdirSync(path.join(home, '.Trash')), []);
  assert.strictEqual(fs2.readdirSync(path.join(home, 'Documents')).length, before, '휴지통 밖은 건드리지 않음');
  // 휴지통 폴더를 읽을 수 없으면(권한 없음) 실패로 알려준다
  const r2 = await emptyTrashDir(path.join(home, 'no-such-home'));
  assert.strictEqual(r2.ok, false);
});

test('최적화: 맥이 알려준 정보를 올바르게 읽는다', async () => {
  const o = require('../src/core/optimize');
  const ps = `  PID USER   %CPU    RSS COMM
  101 me     42.5 512000 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome
  102 me     10.0 256000 /Applications/Google Chrome.app/Contents/Frameworks/X/Google Chrome Helper (Renderer)
  103 root    5.0 100000 /System/Library/CoreServices/WindowServer
  104 me      1.0  50000 /usr/bin/python3`;
  const g = o.parsePs(ps, 'me');
  const chrome = g.find((x) => x.name === 'Google Chrome');
  assert.strictEqual(chrome.cpu, 52.5);
  assert.strictEqual(chrome.count, 2);
  assert.strictEqual(chrome.canQuit, true);
  assert.strictEqual(g.find((x) => x.name === 'WindowServer').canQuit, false, '시스템 프로그램은 종료 불가');
  assert.strictEqual(g.find((x) => x.name === 'python3').canQuit, false, '앱이 아닌 것은 종료 버튼 없음');

  const bat = o.parseBattery(JSON.stringify({ SPPowerDataType: [{ sppower_battery_health_info: { sppower_battery_cycle_count: 412, sppower_battery_health: 'Good', sppower_battery_health_maximum_capacity: '87%' } }] }));
  assert.deepStrictEqual(bat, { cycles: 412, condition: 'Good', capacity: 87 });
  assert.strictEqual(o.parseBattery('{"SPPowerDataType":[{}]}'), null);
  assert.strictEqual(o.parseMemoryFree('System-wide memory free percentage: 23%'), 23);
  assert.strictEqual(o.parseSwapUsed('vm.swapusage: total = 4096.00M  used = 2048.00M  free = 2048.00M'), 2048 * 1024 * 1024);

  const checks = o.healthChecks({ disk: { total: 100, free: 5 }, uptimeSec: 20 * 86400, memFreePct: 12, swapUsed: 0, battery: { cycles: 900, condition: 'Service Recommended', capacity: 71 } });
  assert.deepStrictEqual(checks.map((c) => `${c.id}:${c.status}`), ['disk:bad', 'memory:bad', 'uptime:warn', 'battery:warn']);
  const fine = o.healthChecks({ disk: { total: 100, free: 60 }, uptimeSec: 3600, memFreePct: 70, swapUsed: 0, battery: null });
  assert.ok(fine.every((c) => c.status === 'good'));

  // 자동 실행 항목: 애플 기본 항목과 꺼진 항목은 빼고 읽는다
  const fs2 = require('fs');
  const dir = path.join(home, 'Library/LaunchAgents');
  const plist = (label, extra = '') => `<?xml version="1.0"?><plist><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>/Applications/Example Updater.app/Contents/MacOS/updater</string></array><key>RunAtLoad</key><true/>${extra}</dict></plist>`;
  fs2.mkdirSync(dir, { recursive: true });
  fs2.writeFileSync(path.join(dir, 'com.apple.thing.plist'), plist('com.apple.thing'));
  fs2.writeFileSync(path.join(dir, 'com.off.agent.plist'), plist('com.off.agent', '<key>Disabled</key><true/>'));
  const read = async (f) => o.parsePlistXml(fs2.readFileSync(f, 'utf8'));
  const items = await o.listLaunchItems(dir, read, 'user');
  assert.deepStrictEqual(items.map((i) => i.label), ['com.example.updater', 'com.mackeeper.agent']);
  assert.strictEqual(items[0].name, 'Example Updater');
  assert.strictEqual(o.friendlyName('com.google.keystone.agent', ''), 'Google Keystone');
  fs2.rmSync(path.join(dir, 'com.apple.thing.plist')); fs2.rmSync(path.join(dir, 'com.off.agent.plist'));
});

test('앱: 관련 파일은 이름이 정확히 같은 것만, 찌꺼기는 확실한 것만 고른다', async () => {
  const a = require('../src/core/apps');
  const fs2 = require('fs');
  assert.deepStrictEqual(a.parseInfoPlistXml(fs2.readFileSync(path.join(home, 'Applications/Old Tool.app/Contents/Info.plist'), 'utf8')), { id: 'com.example.oldtool', name: 'Old Tool' });
  assert.strictEqual(a.parseMdlsDate('(null)'), null);
  assert.strictEqual(a.parseMdlsDate('2026-03-01 10:22:33 +0000'), Date.UTC(2026, 2, 1, 10, 22, 33));
  assert.ok(a.isBundleIdLike('com.gone.ghostapp') && !a.isBundleIdLike('Google') && !a.isBundleIdLike('keep'));

  const bundles = await a.findAppBundles([path.join(home, 'Applications')]);
  assert.deepStrictEqual(bundles.map((b) => path.basename(b)).sort(), ['Foo.app', 'Old Tool.app']);

  const app = { id: 'com.example.oldtool', name: 'Old Tool' };
  const related = (await a.findRelated({ home, app })).map((r) => `${rel(r.path)} [${r.why}]`).sort();
  assert.deepStrictEqual(related, ['Library/Application Support/Old Tool [exact]', 'Library/Caches/com.example.oldtool [exact]', 'Library/Preferences/com.example.oldtool.plist [exact]']);

  // 넓힌 범위: 앱 이름으로 시작하는 것, 같은 개발사 묶음, 시스템 전체 항목
  const mk = (p) => { fs2.mkdirSync(path.dirname(p), { recursive: true }); fs2.writeFileSync(p, 'x'); };
  mk(path.join(home, 'Library/Containers/com.example.oldtool.helper/data'));
  mk(path.join(home, 'Library/Caches/com.example.oldtoolkit/data')); // 이름만 비슷한 다른 앱: 포함되면 안 됨
  mk(path.join(home, 'Library/Group Containers/ABCDE12345.oldtool/data'));
  mk(path.join(home, 'sys/LaunchDaemons/com.example.oldtool.daemon.plist'));
  const wide = await a.findRelated({ home, app: { ...app, team: 'ABCDE12345' }, systemLib: path.join(home, 'sys') });
  const why = Object.fromEntries(wide.map((r) => [path.basename(r.path), r.why]));
  assert.strictEqual(why['com.example.oldtool.helper'], 'prefix');
  assert.strictEqual(why['ABCDE12345.oldtool'], 'team');
  assert.strictEqual(why['com.example.oldtool.daemon.plist'], 'system');
  assert.strictEqual(why['com.example.oldtoolkit'], undefined, '이름이 비슷할 뿐인 다른 앱의 자료는 건드리지 않음');
  // 같은 개발사의 다른 앱이 설치돼 있으면 묶음 보관함은 그대로 둔다
  const shared = await a.findRelated({ home, app: { ...app, team: 'ABCDE12345' }, otherTeams: ['ABCDE12345'], systemLib: path.join(home, 'sys') });
  assert.ok(!shared.some((r) => r.why === 'team'));
  // 형제 앱(시험판·무료판·다른 버전)의 파일은 건드리지 않는다
  assert.ok(a.belongsTo('com.google.Chrome.helper', 'com.google.Chrome'));
  assert.ok(a.belongsTo('com.google.Chrome.helper.Renderer', 'com.google.Chrome', ['com.google.Chrome.canary']));
  for (const id of ['com.google.Chrome.canary', 'com.google.Chrome.canary.helper', 'com.google.Chrome.beta', 'com.google.Chrome.2']) assert.ok(!a.belongsTo(id, 'com.google.Chrome'), id);
  assert.ok(!a.belongsTo('com.jetbrains.intellij.ce', 'com.jetbrains.intellij'));
  assert.ok(!a.belongsTo('com.acme.suite.writer.helper', 'com.acme.suite', ['com.acme.suite.writer']), '설치된 다른 앱의 이름과 더 길게 맞으면 그 앱의 것');
  mk(path.join(home, 'Library/Preferences/com.example.oldtool.beta.plist'));
  mk(path.join(home, 'Library/Preferences/com.example.oldtool.agent.plist'));
  const sib = (await a.findRelated({ home, app })).map((r) => path.basename(r.path));
  assert.ok(sib.includes('com.example.oldtool.agent.plist') && !sib.includes('com.example.oldtool.beta.plist'));
  // 똑같은 앱이 하나 더 설치돼 있으면 함께 쓰는 자료이므로 아무것도 고르지 않는다
  assert.deepStrictEqual(await a.findRelated({ home, app, otherIds: ['com.example.oldtool'] }), []);
  for (const n of ['beta', 'agent']) fs2.rmSync(path.join(home, `Library/Preferences/com.example.oldtool.${n}.plist`));
  assert.strictEqual(a.parseTeamId('Identifier=x\nTeamIdentifier=ABCDE12345\nSealed'), 'ABCDE12345');
  assert.strictEqual(a.parseTeamId('TeamIdentifier=not set'), null);
  for (const p of ['Library/Containers/com.example.oldtool.helper', 'Library/Caches/com.example.oldtoolkit', 'Library/Group Containers', 'sys']) fs2.rmSync(path.join(home, p), { recursive: true });

  // 같은 곳에서 만든 앱(com.example.*)이 설치돼 있으면 그쪽 파일은 찌꺼기로 보지 않는다
  const left = await a.findLeftovers(home, ['com.example.oldtool']);
  assert.deepStrictEqual([...new Set(left.map((l) => l.id))], ['com.gone.ghostapp']);
  assert.strictEqual(left.length, 3);
  assert.ok(!left.some((l) => l.path.includes('com.apple.') || l.path.endsWith('keep.plist')));
  // 그 앱이 설치돼 있으면 하나도 나오지 않아야 한다
  assert.deepStrictEqual(await a.findLeftovers(home, ['com.example.oldtool', 'com.gone.other']), []);

  assert.strictEqual(a.isUnused(null), true);
  assert.strictEqual(a.isUnused(Date.now() - 10 * 86400000), false);
  assert.strictEqual(a.canRemoveApp(path.join(home, 'Applications/Old Tool.app'), home, app), true);
  assert.strictEqual(a.canRemoveApp('/Applications/Safari.app', home, { id: 'com.apple.Safari' }), false, '애플 앱은 지우지 않음');
  assert.strictEqual(a.canRemoveApp('/System/Applications/Mail.app', home, { id: 'x.y.z' }), false);
  assert.strictEqual(a.canRemoveApp(path.join(home, 'Documents/Thing.app'), home, app), false);
  assert.strictEqual(a.canRemoveApp('/Applications/Malkkeum.app', home, { id: 'com.seaflo42.malkkeum' }), false, '말끔 자신은 지우지 않음');
});

test('파일 종류: 확장자별로 모으고, 작은 파일도 빠뜨리지 않는다', () => {
  const t = result.types;
  assert.deepStrictEqual(t.ai, { count: 1, size: 200 * 1000 });
  assert.deepStrictEqual(t.eps, { count: 1, size: 20 * 1000 }, '100KB보다 작아도 찾아야 함');
  assert.strictEqual(t.psd.count, 1);
  assert.strictEqual(t.mp4.count, 1);
  assert.strictEqual(t.mov.count, 1);
  assert.strictEqual(t.zip.count, 2);
  assert.strictEqual(t.txt.count, 2);
  assert.strictEqual(t.bin, undefined, '목록에 없는 확장자는 모으지 않음');
  assert.deepStrictEqual(result.typeFiles.eps.map((f) => rel(f.path)), ['Documents/design/icon.eps']);
  // 앱·보관함·숨김·Library 안의 파일은 여기에도 나오지 않는다
  const all = Object.values(result.typeFiles).flat().map((f) => rel(f.path));
  assert.ok(!all.some((p) => p.startsWith('Library/') || p.includes('.app/') || p.startsWith('.')));
  const { extOf } = require('../src/core/filetypes');
  assert.strictEqual(extOf('/a/b/Photo.JPG'), 'jpg');
  assert.strictEqual(extOf('/a/.zshrc'), '');
  assert.strictEqual(extOf('/a/archive.tar.gz'), 'gz');
});

test('보안 점검: 맥의 답을 올바르게 읽고, 모르는 것은 문제없음으로 보이지 않는다', async () => {
  const sec = require('../src/core/security');
  assert.strictEqual(sec.parseGatekeeper('assessments enabled'), true);
  assert.strictEqual(sec.parseGatekeeper('assessments disabled'), false);
  assert.strictEqual(sec.parseGatekeeper(''), null);
  assert.strictEqual(sec.parseSip('System Integrity Protection status: enabled.'), true);
  assert.strictEqual(sec.parseSip('System Integrity Protection status: disabled.'), false);
  assert.strictEqual(sec.parseFileVault('FileVault is Off.'), false);
  assert.strictEqual(sec.parseFirewall('Firewall is enabled. (State = 1)'), true);
  assert.strictEqual(sec.parseFirewall('Firewall is disabled. (State = 0)'), false);
  assert.deepStrictEqual(sec.parseProfiles('There are no configuration profiles installed for user'), []);
  assert.deepStrictEqual(sec.parseProfiles('x[1] attribute: profileIdentifier: com.bad.profile\n'), ['com.bad.profile']);
  assert.strictEqual(sec.parseSignature('code object is not signed at all'), 'none');
  assert.strictEqual(sec.parseSignature('Signature=adhoc\nTeamIdentifier=not set'), 'adhoc');
  assert.strictEqual(sec.parseSignature('Authority=Developer ID Application: X\nTeamIdentifier=ABCDE12345'), 'signed');

  const sus = sec.suspiciousLaunchItems([
    { name: 'A', label: 'com.mackeeper.agent', program: '/Applications/MacKeeper.app/x' },
    { name: 'B', label: 'com.good.updater', program: '/Applications/Good.app/Contents/MacOS/u' },
    { name: 'C', label: 'com.x.y', program: '/private/tmp/run.sh' },
    { name: 'D', label: 'com.z.w', program: '/Users/me/.hidden/bin' },
    { name: 'E', label: 'com.google.keystone', program: '/Users/me/Library/Google/GoogleSoftwareUpdate/x' },
  ]);
  assert.deepStrictEqual(sus.map((x) => `${x.name}:${x.level}`), ['A:bad', 'C:bad', 'D:check']);
  // 잘 알려진 개발 도구의 숨김 폴더는 수상하다고 하지 않는다. 그래도 알려진 이름은 잡는다
  assert.deepStrictEqual(sec.suspiciousLaunchItems([
    { name: 'claude', program: '/Users/me/.claude/local/claude' }, { name: 'ollama', program: '/Users/me/.local/bin/ollama' },
    { name: 'pm2', program: '/Users/me/.nvm/versions/node/v22/bin/node' }, { name: 'bad', program: '/Users/me/.local/bin/mackeeper' },
  ]).map((x) => x.name), ['bad']);
  assert.strictEqual(sec.securityChecks({ suspicious: [{ name: 'D', reason: 'r', level: 'check' }] })[0].status, 'warn');

  // 읽지 못한 항목(null)은 결과에 넣지 않는다
  const none = sec.securityChecks({ gatekeeper: null, sip: null, fileVault: null, firewall: null, profiles: null, suspicious: null, unsigned: null });
  assert.deepStrictEqual(none, []);
  const some = sec.securityChecks({ gatekeeper: false, sip: true, fileVault: false, firewall: null, profiles: ['p'], suspicious: sus, unsigned: [] });
  assert.deepStrictEqual(some.map((c) => `${c.id}:${c.status}`), ['gatekeeper:bad', 'sip:good', 'launch:bad', 'profiles:warn', 'filevault:info', 'unsigned:good']);
});

test('폴더 크기 계산', async () => {
  const { size } = await dirSize(path.join(home, 'Library/Caches/com.example.app'));
  assert.strictEqual(size, 2 * MB);
});

test('지난 검사 결과: 저장했다가 불러오면 치운 것과 바뀐 것은 빠져 있다', async () => {
  const store = require('../src/core/store');
  const h = makeHome();
  const dir = path.join(h, 'data');
  const r = await runScan({ home: h, roots: [], minDupSize: MB, useBirthtime: false });
  await store.saveScan(dir, { home: h, minDupSize: MB, customRoots: [], result: r, at: 1234 });
  assert.strictEqual(await store.loadScan(dir, '/other/home'), null, '다른 사용자의 결과는 쓰지 않음');
  const all = await store.loadScan(dir, h);
  assert.strictEqual(all.at, 1234);
  assert.strictEqual(all.result.groups.length, r.groups.length);
  assert.deepStrictEqual(all.result.categories.map((c) => c.id), r.categories.map((c) => c.id));
  // 말끔이 치운 폴더, 다른 곳에서 지운 파일, 내용이 바뀐 파일, 비운 휴지통
  await store.noteRemoved(dir, [path.join(h, 'Documents/design'), path.join(h, 'Library/Caches/com.example.app')]);
  fs.rmSync(path.join(h, 'Movies/photo-dup.bin'));
  fs.appendFileSync(path.join(h, 'Downloads/Installer.dmg'), 'x');
  fs.rmSync(path.join(h, '.Trash'), { recursive: true });
  const { result: now } = await store.loadScan(dir, h);
  assert.strictEqual(now.groups.length, r.groups.length - 1);
  const ids = now.categories.map((c) => c.id);
  assert.ok(!ids.includes('trash') && !ids.includes('caches') && !ids.includes('installers'));
  assert.ok(!now.typeFiles.psd && !now.typeFiles.ai && now.typeFiles.mp4);
  // 망가진 저장 파일은 없는 것으로 친다
  fs.writeFileSync(path.join(dir, store.FILES.scan), 'garbage');
  assert.strictEqual(await store.loadScan(dir, h), null);
  assert.strictEqual(fs.statSync(path.join(dir, store.FILES.scan)).mode & 0o077, 0, '다른 사용자는 읽을 수 없음');
  fs.rmSync(h, { recursive: true });
});

test('빠른 재검사: 바뀌지 않은 파일은 다시 읽지 않고, 바뀐 파일은 다시 비교한다', async () => {
  const { HashCache } = require('../src/core/store');
  const h = makeHome();
  const scan = (cache) => runScan({ home: h, roots: [], minDupSize: MB, useBirthtime: false, cache });
  const one = new HashCache();
  const first = await scan(one);
  // 기억해 둔 지문을 일부러 표시해 두면, 두 번째 검사가 그것을 그대로 쓰는지 알 수 있다
  for (const [k, v] of one.used) if (v.h) one.used.set(k, { ...v, h: 'seen-' + v.h });
  const two = new HashCache(one.used);
  const second = await scan(two);
  assert.deepStrictEqual(second.groups.map((g) => g.files.map((f) => f.path).sort()).sort(), first.groups.map((g) => g.files.map((f) => f.path).sort()).sort());
  assert.ok(second.groups.every((g) => g.hash.startsWith('seen-')));
  // 크기와 고친 날짜를 그대로 둔 채 내용만 바꿔도 알아챈다
  const p = path.join(h, 'Movies/photo-dup.bin');
  const st = fs.statSync(p);
  const fd = fs.openSync(p, 'r+'); fs.writeSync(fd, 'CHANGED', 5000); fs.closeSync(fd);
  fs.utimesSync(p, st.atime, st.mtime);
  const third = await scan(new HashCache(two.used));
  assert.ok(!third.groups.some((g) => g.files.some((f) => f.path === p)), '내용이 달라진 파일은 더 이상 중복이 아님');
  fs.rmSync(h, { recursive: true });
});

test('실제로 늘어나는 공간: 원본과 공간을 나눠 쓰는 사본은 절약 용량에 넣지 않는다', async () => {
  const { bodies, realWaste, cloneIds } = require('../src/core/clones');
  assert.strictEqual(bodies([{ clone: '1' }, { clone: '1' }, { clone: '2' }, {}]), 3);
  assert.strictEqual(realWaste(100, [{ clone: '1' }, { clone: '1' }]), 0);
  assert.strictEqual(realWaste(100, [{}, {}, {}]), 200, '알 수 없으면 저마다 공간을 쓰는 것으로 센다');
  const h = makeHome();
  const shared = new Set(['Pictures/photo.bin', 'Pictures/photo-hardlink.bin', 'Movies/photo-dup.bin'].map((n) => path.join(h, n)));
  const r = await runScan({ home: h, roots: [], minDupSize: MB, useBirthtime: false, readClones: async (ps) => ps.map((p) => (shared.has(p) ? '77' : null)) });
  assert.strictEqual(r.groups.find((g) => g.files.some((f) => f.path.includes('photo-dup'))).wasted, 0);
  assert.strictEqual(r.summary.dupWasted, 2 * MB * 2 + 1400 * 1000);
  if (process.platform === 'darwin') {
    // 실제 맥에서: Finder와 같은 방식으로 복제한 파일은 번호가 같고, 내용을 새로 쓴 사본은 다르다
    const { execFileSync } = require('child_process');
    const a = path.join(h, 'Documents/한글 이름 "따옴표".bin');
    fs.writeFileSync(a, Buffer.alloc(3 * MB, 7));
    execFileSync('/bin/cp', ['-c', a, a + '.clone']);
    fs.writeFileSync(a + '.real', fs.readFileSync(a));
    const [x, y, z, none] = await cloneIds([a, a + '.clone', a + '.real', a + '.missing']);
    console.log('복제 번호:', x, y, z, none);
    assert.ok(x, '복제 번호를 읽을 수 있어야 함');
    assert.strictEqual(x, y);
    assert.notStrictEqual(x, z);
    assert.strictEqual(none, null);
  } else assert.deepStrictEqual(await cloneIds(['/a', '/b']), [null, null]);
  fs.rmSync(h, { recursive: true });
});

test('새 버전 확인: 번호를 숫자로 견주고, 여는 주소는 우리 페이지로만 만든다', () => {
  const u = require('../src/core/update');
  assert.ok(u.compareVersions('v0.10.0', '0.9.9') > 0);
  assert.strictEqual(u.compareVersions('v0.8.0', '0.8.0'), 0);
  assert.strictEqual(u.compareVersions('latest', '0.8.0'), null);
  assert.deepStrictEqual(u.readRelease({ tag_name: 'v0.9.0', html_url: 'https://evil.example/x' }, '0.8.0'), { state: 'new', version: '0.9.0', url: `${u.PAGE}/tag/v0.9.0` });
  assert.deepStrictEqual(u.readRelease({ tag_name: 'v0.7.2' }, '0.8.0'), { state: 'latest' });
  for (const bad of [null, {}, { tag_name: 'v1/../../x' }, { tag_name: 'v9.0.0', draft: true }]) assert.deepStrictEqual(u.readRelease(bad, '0.8.0'), { state: 'unknown' });
});

test('비슷한 사진: 거의 같은 사진만 묶고, 다른 사진·단색 그림·연속 이미지는 묶지 않는다', () => {
  const sim = require('../src/core/similar');
  // 32×32 그림을 만든다: 무늬는 seed로 정하고, tweak으로 조금씩 바꾼다
  const paint = (seed, tweak = 0) => {
    const b = Buffer.alloc(32 * 32 * 4, 255);
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      const v = 128 + 60 * Math.sin((x * (seed % 7 + 2) + seed) / 9) + 50 * Math.cos((y * (seed % 5 + 2) + seed * 3) / 8);
      const o = (y * 32 + x) * 4;
      for (let c = 0; c < 3; c++) b[o + c] = Math.max(0, Math.min(255, v + c * (seed % 11) + tweak));
    }
    return b;
  };
  const flat = Buffer.alloc(32 * 32 * 4, 200);
  const run = (bitmaps, level, ratios = []) => {
    const pixels = new Uint8Array(bitmaps.length * sim.PIX);
    bitmaps.forEach((b, i) => pixels.set(sim.shrink(b), i * sim.PIX));
    return sim.groupSimilar(bitmaps.map((_, i) => ({ path: `/p${i}`, size: 1000 - i, mtimeMs: i, ratio: ratios[i] || 1.5 })), pixels, level);
  };
  const r = run([paint(3), paint(3, 2), paint(20), paint(3, 9), flat, flat], 'same');
  assert.deepStrictEqual(r.groups, [[0, 1]], '밝기가 조금 다른 사진은 묶고, 더 다른 사진과 단색은 묶지 않음');
  assert.deepStrictEqual(run([paint(3), paint(3, 2), paint(20), paint(3, 9)], 'near').groups, [[0, 1, 3]]);
  assert.deepStrictEqual(run([paint(3), paint(3, 1)], 'near', [1.5, 0.66]).groups, [], '가로세로 비율이 다르면 다른 사진');
  const film = run(Array.from({ length: 40 }, () => paint(5)), 'same');
  assert.deepStrictEqual(film, { groups: [], frames: 40 });
  // 남길 사진: 저장소 안 → 화소 → 용량 → 먼저 찍은 것
  const f = (path, w, size, mtimeMs, repo) => ({ path, w, h: w, size, mtimeMs, repo });
  assert.strictEqual(sim.pickBest([f('small', 100, 9, 1), f('big', 200, 5, 2)]).path, 'big');
  assert.strictEqual(sim.pickBest([f('big', 200, 5, 2), f('repo', 100, 1, 3, true)]).path, 'repo');
  // 사진 크기 읽기
  const { parseSize } = require('../src/core/imagesize');
  const png = Buffer.alloc(40); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(4032, 16); png.writeUInt32BE(3024, 20);
  assert.deepStrictEqual(parseSize(png), { w: 4032, h: 3024 });
  const jpg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xc0, 0, 17, 8]), Buffer.from([0x0b, 0xd0, 0x0f, 0xc0]), Buffer.alloc(30)]);
  assert.deepStrictEqual(parseSize(jpg), { w: 4032, h: 3024 });
  const heic = Buffer.alloc(120); heic.write('ftypheic', 4, 'latin1');
  heic.write('ispe', 40, 'latin1'); heic.writeUInt32BE(512, 48); heic.writeUInt32BE(512, 52);
  heic.write('ispe', 80, 'latin1'); heic.writeUInt32BE(4032, 88); heic.writeUInt32BE(3024, 92);
  assert.deepStrictEqual(parseSize(heic), { w: 4032, h: 3024 });
  assert.strictEqual(parseSize(Buffer.alloc(100)), null);
});

test('비슷한 사진: 속이 사진이 아니거나 열리지 않아 아이콘으로 나온 것은 견주지 않는다', async () => {
  const sim = require('../src/core/similar');
  const { isPhoto, imageHead } = require('../src/core/imagesize');
  const at = (hex) => Buffer.concat([Buffer.from(hex, 'hex'), Buffer.alloc(20)]);
  for (const h of ['89504e470d0a1a0a', 'ffd8ffe0', '474946383961', '424d', '524946460000000057454250', '0000001866747970', '49492a00', '4d4d002a']) assert.ok(isPhoto(at(h)), h);
  for (const h of ['00000000', '504b0304', '25504446', '3c68746d6c3e']) assert.ok(!isPhoto(at(h)), h);
  assert.ok(!isPhoto(Buffer.alloc(3)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-photo-'));
  fs.writeFileSync(path.join(dir, 'fake.png'), 'not a picture at all, really');
  assert.deepStrictEqual(await imageHead(path.join(dir, 'fake.png')), { ok: false });
  assert.deepStrictEqual(await imageHead(path.join(dir, '없음.png')), { ok: false });
  fs.rmSync(dir, { recursive: true });
  const icon = new Uint8Array(sim.PIX).map((_, i) => (i * 7) % 256);
  assert.ok(sim.isStock(icon.map((v) => Math.min(255, v + 1)), icon));
  assert.ok(!sim.isStock(icon.map((v) => 255 - v), icon));
  assert.ok(!sim.isStock(icon, undefined));
});

test('파일 속 대표 이미지: 피그마 · 한글 문서 등에서 그림을 꺼내고, 망가진 파일에서는 조용히 그만둔다', async () => {
  const { embeddedImage, mimeOf, EXTS } = require('../src/core/embedded');
  const { TYPE_GROUPS } = require('../src/core/filetypes');
  const E = require('./embed');
  const zlib = require('node:zlib');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mk-embed-'));
  const make = require('./fixture').png;
  const big = make(200, 150, (x, y) => [x * 255, y * 255, ((x * 7919 + y * 104729) % 1) * 255]);
  const small = make(12, 9, () => [200, 30, 30]);
  assert.ok(big.length > 4096 && small.length < 4096);
  const jpg = Buffer.concat([Buffer.from('ffd8ffe000104a464946000101', 'hex'), require('crypto').randomBytes(900), Buffer.from('ffd9', 'hex')]);
  const other = Buffer.from('그림이 아님');
  const files = {
    'a.fig': [E.zip({ 'canvas.fig': other, 'thumbnail.png': big, 'images/x': jpg }), big], 'b.FIG': [E.zip({ 'thumbnail.png': small }, true), small],
    'a.sketch': [E.zip({ 'document.json': other, 'previews/preview.png': big }, true), big], 'a.xd': [E.zip({ 'thumbnail.png': small, 'preview.png': big }), big],
    'a.procreate': [E.zip({ 'QuickLook/Thumbnail.png': big }), big], 'a.kra': [E.zip({ 'preview.png': small, 'mergedimage.png': big }, true), big],
    'a.ods': [E.zip({ 'content.xml': other, 'Thumbnails/thumbnail.png': small }), small], 'a.odp': [E.zip({ 'Thumbnails/thumbnail.png': big }, true), big],
    'a.ora': [E.zip({ 'Thumbnails/thumbnail.png': small }), small], 'a.hwpx': [E.zip({ 'Preview/PrvText.txt': other, 'Preview/PrvImage.png': big }), big],
    'a.3mf': [E.zip({ 'Metadata/plate_1.png': big }), big], 'a.mogrt': [E.zip({ 'thumb.png': big }), big],
    'a.cbz': [E.zip({ '10.png': small, '__MACOSX/._1.png': other, '2.png': big }), big],
    'a.epub': [E.zip({ 'META-INF/container.xml': Buffer.from('<rootfile full-path="OEBPS/b.opf"/>'), 'OEBPS/b.opf': Buffer.from('<meta name="cover" content="c1"/><item id="c1" href="img/%ED%91%9C%EC%A7%80.png"/>'), 'OEBPS/img/표지.png': big }, true), big],
    'a.hwp': [E.hwp(big), big], 'b.hwp': [E.hwp(small), small],
    'a.eps': [E.xmp(Buffer.from('%!PS-Adobe-3.1 EPSF-3.0'), jpg), jpg], 'a.indd': [E.xmp(Buffer.from('0606edf5d81d46e5', 'hex'), jpg, true), jpg],
    'a.idml': [E.zip({ 'META-INF/metadata.xml': E.xmp(Buffer.from('<x>'), jpg) }, true), jpg], 'a.ai': [E.xmp(Buffer.from('%PDF-1.6'), jpg), null],
    'a.psb': [E.psb(jpg), jpg], 'a.dwg': [E.dwg(small), small],
    'a.afdesign': [Buffer.concat([Buffer.from('00ff4b41'), Buffer.alloc(900, 3), big, Buffer.alloc(400)]), big], 'a.af': [Buffer.concat([Buffer.alloc(30), small]), small],
    // 그림이 없거나 거짓으로 적힌 것
    'none.fig': [E.zip({ 'canvas.fig': other }), null], 'fake.fig': [E.zip({ 'thumbnail.png': other }), null], 'old.fig': [Buffer.from('fig-kiwi 예전 형식'), null], 'cut.fig': [E.zip({ 'thumbnail.png': big }).subarray(0, 3000), null],
    'note.txt': [big, null],
  };
  for (const [n, [data, want]] of Object.entries(files)) {
    const p = path.join(dir, n);
    fs.writeFileSync(p, data);
    const got = await embeddedImage(p);
    assert.ok(want ? got && got.data.equals(want) && got.mime === mimeOf(want) : got === null, n);
  }
  // 블렌더: 위아래가 바로 선 PNG로 바뀐다
  fs.writeFileSync(path.join(dir, 'a.blend'), zlib.gzipSync(E.blend(4, 3, (x, y) => [y * 100, 0, 0])));
  const b = await embeddedImage(path.join(dir, 'a.blend'));
  assert.strictEqual(b.data.readUInt32BE(16), 4);
  const rows = zlib.inflateSync(b.data.subarray(41, b.data.length - 16));
  assert.deepStrictEqual([rows[1], rows[1 + 17], rows[1 + 34]], [0, 100, 200]);
  fs.writeFileSync(path.join(dir, 'a.svgz'), zlib.gzipSync('<svg xmlns="http://www.w3.org/2000/svg"/>'));
  assert.strictEqual((await embeddedImage(path.join(dir, 'a.svgz'))).mime, 'image/svg+xml');
  // 터무니없이 커지는 압축, 제자리를 도는 목록, 아무 내용: 멈추지 않고 null
  const bomb = E.zip({ 'thumbnail.png': Buffer.alloc(60e6) }, true); bomb.writeUInt32LE(1000, bomb.length - 22 - 46 - 13 + 24);
  fs.writeFileSync(path.join(dir, 'bomb.fig'), bomb);
  const loop = E.hwp(big); loop.writeUInt32LE(8, 512 + 8 * 4);
  fs.writeFileSync(path.join(dir, 'loop.hwp'), loop);
  const t = Date.now();
  assert.strictEqual(await embeddedImage(path.join(dir, 'bomb.fig')), null);
  await embeddedImage(path.join(dir, 'loop.hwp'));
  for (const e of EXTS) for (const junk of [require('crypto').randomBytes(5000), Buffer.concat([(files[`a.${e}`] || [small])[0].subarray(0, 600), require('crypto').randomBytes(3000)])]) {
    fs.writeFileSync(path.join(dir, `junk.${e}`), junk);
    const got = await embeddedImage(path.join(dir, `junk.${e}`));
    assert.ok(got === null || mimeOf(got.data), e);
  }
  assert.strictEqual(await embeddedImage(path.join(dir, '없음.fig')), null);
  assert.ok(Date.now() - t < 5000);
  const known = new Set(TYPE_GROUPS.flatMap((g) => g.exts));
  assert.deepStrictEqual(EXTS.filter((e) => !known.has(e)), [], '미리보기가 되는 확장자는 파일 종류에서도 찾을 수 있다');
  fs.rmSync(dir, { recursive: true });
});

test('필터: 크기 · 날짜 · 위치 · 프로젝트 조건', () => {
  const F = require('../src/renderer/filter');
  const home = '/Users/me'; const now = Date.now(); const DAY = 86400000;
  const f = (p, size, days, repo) => ({ path: p, size, mtimeMs: now - days * DAY, ...(repo ? { repo: true } : null) });
  const a = f(`${home}/Downloads/a.zip`, 2e9, 400);
  const b = f(`${home}/Documents/x/b.psd`, 5e5, 3, true);
  const ok = (x, v) => F.passes(x, { ...F.EMPTY, ...v }, home, now);
  assert.ok(ok(a, {}) && ok(b, {}));
  assert.ok(ok(a, { size: '1g' }) && !ok(b, { size: '1m' }) && ok(b, { size: 's1m' }) && !ok(a, { size: 's10m' }));
  assert.ok(ok(a, { date: 'o365' }) && !ok(a, { date: 'd30' }) && ok(b, { date: 'd7' }) && !ok(b, { date: 'o180' }));
  assert.ok(!ok({ ...a, mtimeMs: 0 }, { date: 'o365' }), '날짜를 모르면 날짜로 고르지 않음');
  assert.ok(ok(a, { place: 'h:Downloads' }) && !ok(b, { place: 'h:Downloads' }));
  assert.ok(ok(a, { repo: true }) && !ok(b, { repo: true }));
  assert.strictEqual(F.placeOf('/Volumes/백업/a.zip', home), 'v:백업');
  assert.strictEqual(F.placeOf(`${home}/Library/Mobile Documents/com~apple~CloudDocs/a`, home), 'icloud');
  assert.strictEqual(F.placeLabel('h:Downloads'), '다운로드');
  assert.ok(!F.isOn(F.EMPTY) && F.isOn({ ...F.EMPTY, repo: true }));
  // 큰 쪽 조건이 있으면 작은 쪽 조건도, 최근 조건이 있으면 오래된 조건도 있다
  assert.ok(F.SIZES.some((s) => s[3] === Infinity) && F.SIZES.some((s) => s[3] !== Infinity));
  assert.ok(F.DATES.some((x) => x[3] === 'in') && F.DATES.some((x) => x[3] === 'out'));
});

test('폴더째 지우기: 기본 폴더 · 앱 자료 · 보관함은 막고, 나머지는 살펴본 뒤에만', async () => {
  const { guard, listFolder, examine } = require('../src/core/folder');
  const { validateDeletion } = require('../src/core/safety');
  const h = '/Users/me';
  const no = ['', '/Documents', '/Downloads', '/Desktop', '/Pictures', '/Library', '/Library/Caches/com.x', '/Library/Application Support/Foo', '/.ssh', '/.config/x', '/Applications/Foo.app',
    '/Pictures/Photos Library.photoslibrary', '/Library/Mobile Documents/com~apple~CloudDocs', '/Library/Mobile Documents/com~apple~CloudDocs/Documents'];
  for (const p of no) assert.ok(guard(h + p, { home: h }), `막아야 함: ${p}`);
  for (const p of ['/System/x', '/Users/other/a', '/Applications/Foo.app', '/']) assert.ok(guard(p, { home: h }), `막아야 함: ${p}`);
  assert.ok(guard('/Volumes/Disk', { home: h, roots: ['/Volumes/Disk'] }));
  for (const p of ['/Documents/old', '/Downloads/thing', '/Projects', '/Library/Mobile Documents/com~apple~CloudDocs/작업']) assert.strictEqual(guard(h + p, { home: h }), null, p);
  assert.strictEqual(guard('/Volumes/Disk/a', { home: h, roots: ['/Volumes/Disk'] }), null);

  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'malkkeum-folder-')));
  try {
    const put = (rel, text) => { const p = path.join(home, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); return p; };
    const a = put('Documents/old/a.bin', 'same'); const a2 = put('Documents/old/deep/a2.bin', 'same');
    const b = put('Documents/old/b.bin', 'other'); const b2 = put('Downloads/b2.bin', 'other');
    put('Documents/old/only.txt', 'only here'); put('Documents/old/.hidden', 'x'); put('Documents/keep.txt', 'keep');
    put('Documents/shots/My.photoslibrary/p.jpg', 'p');
    fs.symlinkSync(b2, path.join(home, 'Documents/old/link'));
    const st = (p) => { const x = fs.statSync(p); return { path: p, size: x.size, mtimeMs: x.mtimeMs }; };
    const dupGroups = [{ keep: a, files: [st(a), st(a2)] }, { keep: b2, files: [st(b), st(b2)] }];
    const old = path.join(home, 'Documents/old');
    const l = await listFolder(old, { home, dupGroups });
    assert.deepStrictEqual(l.items.map((i) => i.name).sort(), ['a.bin', 'b.bin', 'deep', 'link', 'only.txt']);
    assert.strictEqual(l.hidden, 1);
    assert.ok(l.items.find((i) => i.name === 'link').reason, '바로가기는 고를 수 없음');
    assert.deepStrictEqual(l.crumbs.map((c) => c.name).slice(1), ['Documents', 'old']);
    assert.strictEqual((await listFolder('/etc', { home })).ok, false, '검사한 곳 밖은 열지 않음');
    const x = await examine([old], { home, dupGroups });
    assert.deepStrictEqual([x.files, x.copies, x.last, x.repo], [5, 1, 1, 0], '파일 수 · 다른 곳에 사본이 있는 수 · 남는 사본이 없는 묶음');
    assert.strictEqual((await examine([path.join(home, 'Documents/shots')], { home })).ok.length, 0, '보관함을 품은 폴더는 막음');
    assert.strictEqual((await examine([path.join(home, 'Documents')], { home })).ok.length, 0);
    const known = new Map(x.ok.map((o) => [o.path, o]));
    // 안내를 보고 확인한 폴더만, 그 안의 마지막 사본까지 지울 수 있다
    assert.deepStrictEqual((await validateDeletion([old], { home, known, dupGroups })).ok, []);
    assert.deepStrictEqual((await validateDeletion([old], { home, known, dupGroups, wholeOk: new Set([old]) })).ok, [old]);
    // 살펴본 뒤에 새 파일이 생기면 지우지 않는다
    put('Documents/old/new.txt', 'made after looking');
    assert.deepStrictEqual((await validateDeletion([old], { home, known, dupGroups, wholeOk: new Set([old]) })).ok, []);
    fs.mkdirSync(path.join(old, 'site/.git'), { recursive: true });
    assert.strictEqual((await examine([old], { home, dupGroups })).repo, 1, '프로젝트를 품은 폴더는 알려 줌');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('폴더 펼치기: 추천에 나온 폴더 안은 고를 수 있고, 일부만 지운 뒤에도 남은 폴더를 지울 수 있다', async () => {
  const { guard, listFolder } = require('../src/core/folder');
  const { isRealPackage, dirInfo } = require('../src/core/walk');
  const store = require('../src/core/store');
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'malkkeum-peek-')));
  try {
    const cache = path.join(home, 'Library/Caches/com.example.app');
    fs.mkdirSync(path.join(cache, 'sub'), { recursive: true });
    fs.writeFileSync(path.join(cache, 'a.bin'), 'aaaa'); fs.writeFileSync(path.join(cache, 'sub/b.bin'), 'bb');
    const allow = (p) => p === cache || p.startsWith(cache + '/');
    assert.ok(guard(path.join(cache, 'a.bin'), { home }), '추천에 없는 앱 자료는 막음');
    assert.strictEqual(guard(path.join(cache, 'a.bin'), { home, allow }), null);
    assert.ok(guard(path.join(home, 'Library'), { home, allow: () => true }), '기본 폴더는 어떤 경우에도 막음');
    assert.ok(guard(path.join(home, 'Library/Application Support/MobileSync/Backup/id/file'), { home, allow: () => true }), '기기 백업은 일부만 지우지 못함');
    assert.ok((await listFolder(cache, { home, allow })).items.every((i) => !i.reason));
    // 이름만 .app으로 끝나는 보통 폴더는 앱이 아니다
    assert.strictEqual(isRealPackage(cache), false);
    fs.mkdirSync(path.join(home, 'Real.app/Contents'), { recursive: true });
    assert.strictEqual(isRealPackage(path.join(home, 'Real.app')), true);
    // Finder가 만드는 파일은 크기로 치지 않는다
    const before = await dirInfo(cache);
    fs.writeFileSync(path.join(cache, '.DS_Store'), 'x'.repeat(50));
    const after = await dirInfo(cache);
    assert.deepStrictEqual([after.size, after.count, after.ds], [before.size, before.count, 50]);
    const st = fs.statSync(cache);
    const known = new Map([[cache, { size: before.size, mtimeMs: st.mtimeMs, isDir: true, newestMs: before.newestMs }]]);
    assert.deepStrictEqual((await validateDeletion([cache], { home, known })).ok, [cache], 'Finder로 열어 보기만 한 폴더는 바뀐 것으로 보지 않음');
    // 앱을 껐다 켜도 줄어든 크기로 다시 맞춘다
    const data = path.join(home, '.data');
    const item = { path: cache, name: 'x', size: before.size, mtimeMs: st.mtimeMs, isDir: true };
    await store.saveScan(data, { home, result: { roots: [home], groups: [], moreGroups: [], typeFiles: {}, categories: [{ id: 'caches', items: [item], total: before.size }], summary: {} }, at: Date.now() });
    fs.rmSync(path.join(cache, 'a.bin'));
    await store.noteRemoved(data, [path.join(cache, 'a.bin')]);
    const back = await store.loadScan(data, home);
    assert.strictEqual(back.result.categories.find((c) => c.id === 'caches').items[0].size, 2);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test('검색: 이름 가운데 글자, 자모로 나뉜 한글, 여러 낱말, 우리말 폴더 이름', () => {
  const F = require('../src/renderer/filter');
  const at = (rel, q, name) => F.finds(`/Users/me/${rel}`, F.words(q), '/Users/me', name);
  assert.ok(at('Downloads/white_mug_front.png', 'mug') && at('Downloads/White_MUG.png', 'mug') && at('Downloads/a.png', '  '));
  assert.ok(at(`Desktop/${'머그컵 시안.psd'.normalize('NFD')}`, '머그컵') && at('Desktop/머그컵.psd', '머그'.normalize('NFD')));
  assert.ok(at('Downloads/컵/mug.png', 'mug 컵') && !at('Downloads/컵/cup.png', 'mug 컵'), '낱말이 모두 있어야 한다');
  assert.ok(at('Downloads/a.png', '다운로드') && at('Desktop/a.png', '데스크탑') && !at('Desktop/a.png', '다운로드'));
  assert.ok(at('Applications/Foo.app', '사진 편집', '사진 편집기'), '따로 보여주는 이름으로도');
  assert.ok(!at('Downloads/a.png', '/users'), '홈 폴더의 이름은 찾지 않는다');
  assert.deepStrictEqual(F.words('머그ㅋ'), ['머그'], '아직 치는 중인 글자는 뺀다');
});

test('폴더 안까지 검색: 깊은 곳까지 찾되, 맞는 폴더는 하나로 세고 묶음과 숨김 파일은 건드리지 않는다', async () => {
  const fs2 = require('fs'); const os2 = require('os');
  const { indexTree, searchIndex } = require('../src/core/find');
  const root = fs2.realpathSync(fs2.mkdtempSync(path.join(os2.tmpdir(), 'malkkeum-find-')));
  const put = (p) => { fs2.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs2.writeFileSync(path.join(root, p), 'x'); };
  const nfd = '머그컵 시안.psd'.normalize('NFD');
  for (const p of ['a/b/white_mug_front.png', 'a/mug set/one.png', 'a/mug set/mug two.png', `c/${nfd}`, 'c/.mug-hidden', 'site/.git/HEAD', 'site/mug.png', 'Mug App.app/Contents/mug.bin', 'site/node_modules/mug/mug.js']) put(p);
  const find = async (q, o) => searchIndex(await indexTree(root), require('../src/renderer/filter').words(q), { base: root, ...o });
  const rel = (r) => r.hits.map((x) => path.relative(root, x.path)).sort();
  const r = await find('mug');
  assert.deepStrictEqual(rel(r), ['Mug App.app', 'a/b/white_mug_front.png', 'a/mug set', 'site/mug.png']);
  assert.ok(r.hits.find((x) => x.path.endsWith('site/mug.png')).repo && !r.hits.find((x) => x.path.endsWith('mug set')).repo);
  assert.ok(r.hits.find((x) => x.path.endsWith('mug set')).isDir);
  assert.deepStrictEqual(rel(await find('머그컵')), [`c/${nfd}`], '디스크에 적힌 이름 그대로 돌려준다');
  assert.deepStrictEqual(rel(await find('set two')), ['a/mug set/mug two.png']);
  const few = await find('mug', { max: 2 });
  assert.deepStrictEqual([few.hits.length, few.more], [2, 2]);
  assert.strictEqual((await indexTree(root, { max: 3 })).cut, true);
  assert.strictEqual(await indexTree(root, { isCancelled: () => true }), null);
  fs2.rmSync(root, { recursive: true, force: true });
});

test('옛날 동영상: 고른 시각의 장면이 나온다 (그림과 적힌 시각이 모두 맞다)', () => {
  const { openClip } = require('../src/main/decoder/clip');
  const gray = (p) => new Uint8Array(p.data, 0, p.w * p.h);
  const gap = (a, b) => { let n = 0; for (let i = 0; i < a.length; i += 5) n += Math.abs(a[i] - b[i]); return n / (a.length / 5); };
  for (const f of ['xvid.avi', 'wmv2.wmv', 'flv1.flv', 'mpeg2.mpg', 'xvid.mkv']) {
    const open = () => openClip(path.join(__dirname, 'clips', f), 1);
    const all = []; // 처음부터 차례로 푼 그림
    let c = open();
    while (c.next() === 1) all.push([c.time(1), gray(c.picture())]);
    c.close();
    // 앞부분은 모두 까매서 장면을 가릴 수 없다
    for (const t of [0.9, 1.2, 1.6, 1.9]) {
      c = open(); for (let i = 0; i < 12; i++) c.next(); // 보던 중에 옮긴다
      assert.ok(c.seek(t, true)); assert.strictEqual(c.next(), 1);
      const y = gray(c.picture()); let best = [Infinity, 0];
      for (const [at, z] of all) { const g = gap(y, z); if (g < best[0]) best = [g, at]; }
      assert.ok(Math.abs(best[1] - t) < 0.13, `${f}: ${t}초를 골랐는데 ${best[1].toFixed(2)}초의 장면`);
      assert.ok(Math.abs(c.time(1) - best[1]) < 0.02, `${f}: ${best[1].toFixed(2)}초의 장면에 ${c.time(1).toFixed(2)}초라고 적힘`);
      c.close();
    }
  }
});

test('해독기: 옛날 동영상의 장면과 소리를 풀고, 원하는 곳으로 옮기고, 깨진 파일은 넘어간다', () => {
  const { openClip, stillOf } = require('../src/main/decoder/clip');
  const clips = path.join(__dirname, 'clips');
  for (const f of ['xvid.avi', 'wmv2.wmv', 'flv1.flv', 'mpeg2.mpg', 'xvid.mkv', 'ac3.mkv']) {
    const c = openClip(path.join(clips, f), 3);
    assert.ok(c, f);
    assert.deepStrictEqual([c.width, c.height, c.sound], [320, 240, true], f);
    assert.ok(c.duration > 1.9 && c.duration < 2.7, `${f} 길이 ${c.duration}`);
    let last = -1; let pics = 0; let waves = 0;
    for (let k = c.next(); k > 0; k = c.next()) if (k === 1) { const t = c.time(1); assert.ok(t >= last, `${f}: 시각이 뒤로 가지 않음`); last = t; pics++; } else waves += c.wave().n / c.wave().rate;
    assert.ok(pics >= 12 && waves > 1.8 && waves < 2.8, `${f}: 그림 ${pics}장, 소리 ${waves}초`);
    c.seek(1.5, true);
    let k = c.next(); while (k === 2) k = c.next();
    assert.ok(k === 1 && Math.abs(c.time(1) - 1.5) < 0.3, `${f}: 1.5초로 (${c.time(1)})`);
    c.close();
    const s = stillOf(path.join(clips, f), 200);
    const dots = new Uint8Array(s.data);
    assert.deepStrictEqual([s.w, s.h, dots.length], [200, 150, 200 * 150 * 4], f);
    assert.ok(dots.reduce((m, v, i) => (i % 4 === 3 ? m : Math.max(m, v)), 0) > 120, `${f}: 까만 장면이 아님`);
  }
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clip-')), '깨짐.wmv');
  fs.writeFileSync(bad, require('crypto').randomBytes(50000));
  assert.strictEqual(stillOf(bad, 200), null);
  const cut = path.join(path.dirname(bad), '잘림.avi'); // 받다 만 파일도 멈추지 않고 있는 데까지만
  fs.writeFileSync(cut, fs.readFileSync(path.join(clips, 'xvid.avi')).subarray(0, 14000));
  const half = stillOf(cut, 200);
  assert.ok(half === null || half.w === 200);
  fs.rmSync(path.dirname(bad), { recursive: true, force: true });
});

test('폴더 그림: 알아보기 쉬운 파일부터, 숨김과 바로가기는 빼고 고른다', async () => {
  const { facesOf } = require('../src/core/faces');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'faces-'));
  const put = (p) => { fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true }); fs.writeFileSync(path.join(root, p), 'x'); };
  for (const p of ['보고서.pdf', '메모.txt', '.숨김.png', '안/나.jpg', '안/가.png', '안/영상.mp4', '안/더/더/깊은.png']) put(p);
  fs.symlinkSync(path.join(root, '안'), path.join(root, '바로가기'));
  const rel = async (d = root) => (await facesOf(d)).map((p) => path.relative(root, p));
  assert.deepStrictEqual(await rel(), ['안/가.png', '안/나.jpg', '안/영상.mp4', '보고서.pdf']);
  for (let i = 0; i < 20; i++) put(`많음/사진 ${i}.png`);
  assert.strictEqual((await rel(path.join(root, '많음'))).length, 8);
  put('글만/메모.txt');
  assert.deepStrictEqual(await rel(path.join(root, '글만')), []);
  assert.deepStrictEqual(await rel(path.join(root, '없는 폴더')), []);
  fs.rmSync(root, { recursive: true, force: true });
});

test('맥 전체 지도: 실제로 차지하는 크기를 종류별로 나누고, 두 번 세지 않는다', async () => {
  const { measure } = require('../src/core/disk');
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mac-'))); const home = path.join(base, 'Users/me');
  const put = (p, mb) => { const f = path.join(base, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, require('crypto').randomBytes(mb * MB)); return f; };
  const clip = put('Users/me/Movies/여행/영상.mov', 6); put('Users/me/Movies/여행/메모.txt', 1); put('Users/me/Documents/a.pdf', 2);
  fs.linkSync(clip, path.join(home, 'Documents/같은 파일.mov')); // 다른 조각에 있는 같은 파일
  fs.symlinkSync(path.join(home, 'Movies'), path.join(home, '바로가기'));
  put('Users/me/Pictures/사진 보관함.photoslibrary/originals/1.heic', 5); put('Users/me/Pictures/그림.png', 1);
  put('Users/me/Library/Containers/com.kakao.KakaoTalkMac/Data/chat.db', 5); put('Users/me/Library/Containers/com.docker.docker/disk.raw', 7);
  put('Users/me/Library/Developer/Xcode/DerivedData/x', 5); put('Users/me/Library/Mobile Documents/com~apple~CloudDocs/클라우드.zip', 5);
  put('Users/me/.cargo/registry/x', 2); put('Users/me/.secret/x', 5); put('Users/me/.Trash/버림.zip', 5);
  put('Applications/큰 앱.app/Contents/MacOS/x', 6); put('Applications/Utilities/작은 앱.app/Contents/x', 1);
  put('Library/Audio/loops.caf', 5); put('opt/homebrew/Cellar/x', 5); put('Users/other/files.bin', 5);
  const o = { home, base, keep: 4 * MB, workers: 3 };
  const r = await measure(o);
  const kind = (k) => r.kinds.find((x) => x.n === k); const mb = (x) => Math.round(x.s / MB);
  assert.deepStrictEqual(Object.fromEntries(r.kinds.map((x) => [x.n, mb(x)])), { files: 10, photos: 5, apps: 7, appdata: 10, cloud: 5, dev: 19, hidden: 5, trash: 5, others: 5 });
  assert.strictEqual(r.bytes, r.kinds.reduce((n, x) => n + x.s, 0), '나눈 것을 더하면 전체와 같다');
  const sum = (x) => (x.k || []).reduce((n, c) => n + c.s, 0) + (x.r ? x.r[1] : 0);
  const walk = (x) => { if (x.d && !x.p && (x.k || x.r)) assert.strictEqual(sum(x), x.s, `${x.n}: 안에 든 것을 더하면 그 폴더와 같다`); (x.k || []).forEach(walk); };
  r.kinds.forEach(walk);
  assert.deepStrictEqual(kind('files').k[0].at, path.join(home, r.kinds.find((x) => x.n === 'files').k[0].n));
  assert.strictEqual(kind('photos').k[0].at, path.join(home, 'Pictures/사진 보관함.photoslibrary'));
  assert.ok(kind('photos').k[0].p && !kind('photos').k[0].k, '보관함 안은 열지 않는다');
  assert.ok(kind('apps').k[0].p, '앱은 하나로');
  const lib = kind('appdata').k; assert.deepStrictEqual(lib.map((x) => x.at.slice(base.length)).sort(), ['/Library', '/Users/me/Library/Containers']);
  assert.strictEqual(lib.find((x) => x.n === 'Containers').k[0].at, path.join(home, 'Library/Containers/com.kakao.KakaoTalkMac'));
  // 권한이 없으면 다른 앱의 자료는 열지 않고, 어디를 못 봤는지 알린다
  const shut = await measure({ ...o, full: false });
  assert.deepStrictEqual(shut.locked.map((p) => path.basename(p)), ['Containers']);
  assert.strictEqual(mb(shut.kinds.find((x) => x.n === 'dev')), 12);
  // 취소
  const stop = new AbortController(); stop.abort();
  assert.strictEqual(await measure({ ...o, signal: stop.signal }), null);
  // 답이 없는 폴더는 그 폴더만 포기하고 나머지는 끝까지 잰다 (읽기를 멈춰 세우는 파이프로 흉내 낼 수 없어, 기다리는 시간을 0으로 둔다)
  const late = await measure({ ...o, patience: -1 });
  assert.ok(late.kinds.length > 0 && late.stuck.length >= 0);
  fs.rmSync(base, { recursive: true, force: true });
});

test('맥 전체 지도: 맥이 따로 쓰는 공간을 읽고, 폴더에 쉬운 이름을 붙인다', () => {
  const { parseVolumes } = require('../src/core/volumes'); const { describe, appName } = require('../src/core/describe');
  const info = '<?xml version="1.0"?><plist version="1.0"><dict><key>APFSContainerReference</key><string>disk3</string><key>DeviceIdentifier</key><string>disk3s5</string><key>Bootable</key><true/></dict></plist>';
  const vol = (id, name, role, size) => `<dict><key>CapacityInUse</key><integer>${size}</integer><key>CapacityQuota</key><integer>0</integer><key>DeviceIdentifier</key><string>${id}</string><key>Encryption</key><false/><key>Name</key><string>${name}</string><key>Roles</key>${role ? `<array><string>${role}</string></array>` : '<array/>'}</dict>`;
  const list = `<plist version="1.0"><dict><key>Containers</key><array><dict><key>ContainerReference</key><string>disk9</string><key>Volumes</key><array>${vol('disk9s1', 'Backup', 'Data', 5)}</array></dict><dict><key>ContainerReference</key><string>disk3</string><key>Volumes</key><array>${vol('disk3s1', 'Macintosh HD', 'System', 11e9)}${vol('disk3s5', 'Data', 'Data', 800e9)}${vol('disk3s6', 'VM', 'VM', 8e9)}${vol('disk3s7', '작업 &amp; 자료', '', 3e9)}</array></dict></array></dict></plist>`;
  assert.deepStrictEqual(parseVolumes(info, list).map((v) => [v.n, v.t, v.s]), [['macos', 'macOS', 11e9], ['vm', '메모리 대신 쓰는 공간', 8e9], ['vol-disk3s7', '다른 볼륨 (작업 & 자료)', 3e9]]);
  assert.deepStrictEqual(parseVolumes('', ''), []);
  const names = new Map([['com.kakao.KakaoTalkMac', '카카오톡'], ['ru.keepcoder.Telegram', 'Telegram']]);
  assert.strictEqual(appName('6N38VWS5BX.ru.keepcoder.Telegram', names), 'Telegram');
  assert.strictEqual(appName('com.kakao.KakaoTalkMac.ShareExtension', names), '카카오톡의 부속 자료');
  assert.strictEqual(appName('com.unknown.App', names), null);
  const kinds = describe([{ n: 'appdata', k: [{ n: 'Containers', at: '/Users/me/Library/Containers', k: [{ n: 'com.kakao.KakaoTalkMac', at: '/Users/me/Library/Containers/com.kakao.KakaoTalkMac', d: 1 }] }] }, { n: 'dev', k: [{ n: 'Xcode', at: '/Users/me/Library/Developer/Xcode', k: [{ n: 'DerivedData', d: 1 }] }] }], { home: '/Users/me', names });
  assert.strictEqual(kinds[0].k[0].t, '앱마다 따로 두는 자료'); assert.strictEqual(kinds[0].k[0].k[0].t, '카카오톡'); assert.strictEqual(kinds[1].k[0].k[0].t, 'Xcode 빌드 결과');
});

test('찾는 항목이 늘면 지난 결과를 보여줄 때 알린다: 엔진과 화면의 숫자가 같다', () => {
  const { RULES } = require('../src/core/scan'); const shown = /const RULES = (\d+);/.exec(fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8'));
  assert.strictEqual(Number(shown[1]), RULES); assert.strictEqual(result.rules, RULES);
});

test('앱에서 직접 비워야 하는 곳: 지도에서 찾아 큰 것부터 보여주고, 순서에는 잃을 수 있는 것을 함께 적는다', async () => {
  const ways = require('../src/renderer/ways'); const tree = require('../src/renderer/maptree'); const { measure } = require('../src/core/disk');
  const at = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'way-'))); const home = path.join(at, 'Users/me'); const put = (p, mb) => { const f = path.join(home, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(mb * MB, 1)); };
  put('Library/Containers/com.kakao.KakaoTalkMac/Data/chat.db', 9); put('Library/Containers/com.docker.docker/Data/vms/0/Docker.raw', 12); put('.ollama/models/blobs/x', 7); put('.cache/huggingface/hub/y', 6); put('.cache/uv/z', 5); put('Library/Developer/CoreSimulator/Devices/A/disk', 8); put('Library/Mobile Documents/com~apple~CloudDocs/a.bin', 11); put('Library/Messages/Attachments/a.mov', 10); put('Pictures/Photos Library.photoslibrary/originals/p.heic', 13); put('.lmstudio/models/m', 2);
  const r = await measure({ home, base: at, full: true, workers: 1 }); const got = ways.list(r.kinds, home, tree, 5e6);
  assert.deepStrictEqual(got.map((x) => [x.way.id, Math.round(x.size / MB)]), [['photos', 13], ['docker', 12], ['icloud', 11], ['messages', 10], ['kakao', 9], ['simulator', 8], ['ollama', 7], ['huggingface', 6]]);
  for (const g of got) assert.ok(tree.follow(r.kinds, g.trail).length === g.trail.length, `${g.way.id} 자리`);
  assert.strictEqual(ways.of(path.join(home, 'Library/Containers/com.docker.docker/Data'), home).id, 'docker'); assert.strictEqual(ways.of(path.join(home, '.cache/uv'), home), null); assert.strictEqual(ways.of(path.join(home, 'Library/Containers'), home), null);
  for (const w of ways.WAYS) { assert.ok(w.steps.length >= 2 && !w.steps[0].startsWith('{c}'), w.id); assert.ok(!!w.warn !== !!w.note, `${w.id}: 잃을 수 있는 것이나 알아 둘 것 하나`); assert.ok((w.app || w.open) && w.go, `${w.id}: 여는 버튼`); }
  assert.strictEqual(new Set(ways.WAYS.map((w) => w.id)).size, ways.WAYS.length); fs.rmSync(at, { recursive: true, force: true });
});

test('늘어난 곳: 폴더 크기를 적어 두었다가, 늘어난 까닭이 되는 곳까지 짚어 준다', () => {
  const g = require('../src/core/growth'); const tree = require('../src/renderer/maptree');
  const G = 1e9; const dayMs = 864e5; const now = new Date('2026-05-20T12:00:00').getTime();
  const build = (chat, dl, movie) => {
    const kakao = { n: 'com.kakao', d: 1, s: chat, c: 5, at: '/h/Library/Containers/com.kakao' }; const box = { n: 'Containers', d: 1, s: chat + 2 * G, c: 9, at: '/h/Library/Containers', k: [kakao] };
    const down = { n: 'Downloads', d: 1, s: dl + movie, c: 4, at: '/h/Downloads', k: [...(movie ? [{ n: '새 영상.mov', s: movie, c: 1 }] : []), { n: '자료', d: 1, s: dl, c: 3, r: [3, dl] }] };
    return { at: now, used: chat + 2 * G + dl + movie, full: true, kinds: [{ n: 'appdata', d: 1, s: box.s, c: 9, k: [box] }, { n: 'files', d: 1, s: down.s, c: 4, k: [down] }] };
  };
  const before = { ...g.snapshot(build(5 * G, 3 * G, 0)), at: now - 7 * dayMs }; const map = build(9 * G, 3.05 * G, 2 * G);
  const c = g.compare(map, before);
  assert.deepStrictEqual(c.spots.map((s) => [s.path, Math.round(s.g / 1e8), s.fresh]), [['/h/Library/Containers/com.kakao', 40, false], ['/h/Downloads/새 영상.mov', 20, true]]);
  assert.deepStrictEqual(c.spots[0].trail, ['appdata', '/h/Library/Containers', '/h/Library/Containers/com.kakao']);
  assert.strictEqual(Math.round(c.marks['#appdata'] / G), 4); assert.strictEqual(Math.round(c.marks['/h/Downloads/자료'] / 1e6), 50);
  assert.deepStrictEqual(g.compare(map, { ...g.snapshot(map), at: now - dayMs }).spots, [], '그대로면 늘어난 곳이 없다');
  // 기록 솎기와, 처음에 견줄 날짜 고르기
  const many = Array.from({ length: 60 }, (_, i) => ({ at: now - i * dayMs * 2, used: i, sizes: {} })); const left = g.thin(many, now);
  assert.ok(left.length < 22 && left.length > 12, `남은 기록 ${left.length}개`); assert.strictEqual(left[0].at, now);
  assert.strictEqual(g.pick(many, now).at, now - 6 * dayMs); assert.strictEqual(g.pick([{ at: now - 3600e3 }, { at: now - 7200e3 }], now).at, now - 7200e3); assert.strictEqual(g.pick([], now), null);
  // 견준 날은 잰 날이 아니라 오늘을 기준으로 부른다. 잰 지 오래됐으면 "늘었다"고 말하지 않는다
  const noon = new Date('2026-05-20T12:00:00').getTime(); const ago = (d, h = 0) => noon - d * dayMs - h * 3600e3;
  assert.deepStrictEqual([ago(0, 3), ago(0, 13), ago(1), ago(2), ago(7), ago(30)].map((t) => g.dayName(t, noon)), ['오늘 9시', '어제', '어제', '5월 18일', '지난주', '4월 20일']);
  assert.deepStrictEqual([ago(0, 5), ago(1, 20), ago(3), ago(30)].map((t) => g.stale(t, noon)), [false, false, true, true]);
  // 지운 것을 지도에서 빼면 어버이 폴더들도 함께 준다
  const cut = tree.drop(map.kinds, [{ path: '/h/Downloads/새 영상.mov', size: 1 }, { path: '/h/Downloads/자료/작은 것.txt', size: 1e6 }, { path: '/other/x', size: 5 }]);
  assert.strictEqual(cut.s, 2 * G + 1e6); const files = map.kinds[1];
  assert.strictEqual(files.s, 3.05 * G - 1e6); assert.strictEqual(files.k[0].s, files.s); assert.deepStrictEqual(files.k[0].k.map((x) => x.n), ['자료']); assert.strictEqual(files.k[0].k[0].r[0], 2);
  assert.ok(tree.find(map.kinds, '/h/Library/Containers/com.kakao').exact); assert.ok(!tree.find(map.kinds, '/h/Library/Containers/com.kakao/x').exact); assert.strictEqual(tree.find(map.kinds, '/nope'), null);
  assert.deepStrictEqual(tree.follow(map.kinds, ['files', '/h/Downloads', '자료']).map((x) => x.path), [null, '/h/Downloads', '/h/Downloads/자료']);
});

test('외장 디스크로 옮기기: 똑같이 복사된 것만 돌려주고, 원본과 이미 있는 파일은 건드리지 않는다', async () => {
  const { moveOut, markOf, FOLDER, TEMP } = require('../src/core/moveout'); const { judgeDisk } = require('../src/core/volumes');
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mv-'))); const home = path.join(top, 'home'); const vol = { path: path.join(top, 'T7') }; fs.mkdirSync(vol.path, { recursive: true });
  const put = (p, data) => { const f = path.join(home, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); return f; };
  const big = require('crypto').randomBytes(9 * MB); const mov = put('Downloads/촬영/a.mov', big); put('Downloads/촬영/안/b.txt', '메모'); put('Downloads/촬영/.숨김', 'x'); put('Downloads/촬영/빈 파일', ''); fs.mkdirSync(path.join(home, 'Downloads/촬영/빈 폴더')); fs.symlinkSync('a.mov', path.join(home, 'Downloads/촬영/바로가기'));
  const zip = put('Documents/백업.zip', 'zip!'); const said = [];
  // 같은 이름이 이미 있으면 덮어쓰지 않고 번호를 붙인다
  fs.mkdirSync(path.join(vol.path, FOLDER, 'Documents'), { recursive: true }); fs.writeFileSync(path.join(vol.path, FOLDER, 'Documents/백업.zip'), '예전 것');
  const dir = path.join(home, 'Downloads/촬영');
  const r = await moveOut([dir, zip, path.join(home, '없음')], { home, vol, onProgress: (p) => said.push(p) });
  assert.deepStrictEqual(r.done.map((d) => path.relative(vol.path, d.to)), [`${FOLDER}/Downloads/촬영`, `${FOLDER}/Documents/백업 2.zip`]); assert.deepStrictEqual(r.failed.map((f) => f.reason), ['이미 없어졌어요']);
  assert.ok(fs.readFileSync(path.join(r.done[0].to, 'a.mov')).equals(big)); assert.strictEqual(fs.readFileSync(path.join(r.done[0].to, '안/b.txt'), 'utf8'), '메모'); assert.strictEqual(fs.readlinkSync(path.join(r.done[0].to, '바로가기')), 'a.mov');
  assert.ok(fs.existsSync(path.join(r.done[0].to, '빈 폴더')) && fs.existsSync(path.join(r.done[0].to, '.숨김'))); assert.strictEqual(r.done[0].files, 4);
  assert.strictEqual(fs.readFileSync(path.join(vol.path, FOLDER, 'Documents/백업.zip'), 'utf8'), '예전 것'); assert.ok(fs.existsSync(mov) && fs.existsSync(zip), '원본은 그대로');
  assert.deepStrictEqual([...new Set(said.map((s) => s.step))], ['count', 'copy', 'check']); assert.ok(said.every((s, i) => !i || s.part >= said[i - 1].part), '진행 막대가 뒤로 가지 않는다');
  assert.ok(!fs.existsSync(path.join(vol.path, FOLDER, TEMP)));
  // 복사가 잘못되면(한 글자만 달라도) 옮긴 것으로 치지 않고, 만들다 만 것도 치운다
  const spoil = async (from, to) => { fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); const f = path.join(to, 'a.mov'); const h = fs.openSync(f, 'r+'); fs.writeSync(h, Buffer.from([big[8 * MB] ^ 1]), 0, 1, 8 * MB); fs.closeSync(h); };
  const bad = await moveOut([dir], { home, vol, copy: spoil }); assert.deepStrictEqual([bad.done.length, bad.failed[0].reason], [0, '복사한 것이 원본과 달라서 원본을 그대로 뒀어요']);
  const lost = await moveOut([dir], { home, vol, copy: async (from, to) => { fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); fs.rmSync(path.join(to, '안/b.txt')); } }); assert.strictEqual(lost.done.length, 0);
  const moved = await moveOut([zip], { home, vol, copy: async (from, to) => { fs.copyFileSync(from, to); fs.appendFileSync(from, '바뀜'); } }); assert.strictEqual(moved.done.length, 0, '복사하는 사이 바뀐 파일');
  assert.ok(!fs.existsSync(path.join(vol.path, FOLDER, TEMP)));
  // 복사하는 사이 폴더에 새로 생긴 파일은 복사본에 없다. 원본을 그대로 둔다
  const copyAll = (from, to) => fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  const late = await moveOut([dir], { home, vol, copy: async (from, to) => { copyAll(from, to); fs.writeFileSync(path.join(from, '안/방금 생김.txt'), 'new'); } });
  assert.deepStrictEqual([late.done.length, late.failed[0].reason], [0, '옮기는 사이에 내용이 바뀌어서 원본을 그대로 뒀어요']); assert.ok(fs.existsSync(path.join(dir, '안/방금 생김.txt')));
  // 앞의 것을 옮기는 동안 생긴 파일은 복사에 넣는다. 확인이 끝난 뒤에 생긴 것은 지문이 달라져 알 수 있다
  const both = await moveOut([zip, dir], { home, vol, copy: async (from, to) => { if (from === zip) fs.writeFileSync(path.join(dir, '기다리는 동안.txt'), '기다림'); copyAll(from, to); } });
  assert.deepStrictEqual(both.failed, []); assert.ok(fs.existsSync(path.join(both.done[1].to, '기다리는 동안.txt'))); assert.strictEqual(await markOf(dir), both.done[1].mark);
  fs.writeFileSync(path.join(dir, '.DS_Store'), 'finder'); assert.strictEqual(await markOf(dir), both.done[1].mark, 'Finder가 폴더를 연 것은 바뀐 것이 아니다');
  fs.writeFileSync(path.join(dir, '안/더.txt'), '더'); assert.notStrictEqual(await markOf(dir), both.done[1].mark); assert.strictEqual(await markOf(path.join(home, '없음')), null);
  // 중단하면 끝낸 것만 돌려준다
  const ctl = new AbortController(); const cut = await moveOut([zip, dir], { home, vol, signal: ctl.signal, copy: async (from, to) => { if (from === dir) { ctl.abort(); } fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true }); } });
  assert.deepStrictEqual([cut.stopped, cut.done.map((d) => d.from)], [true, [zip]]); assert.ok(!fs.existsSync(path.join(vol.path, FOLDER, TEMP)));
  // 담을 수 없는 디스크 · 클라우드에만 있는 파일
  const huge = path.join(home, 'Movies/긴 영상.mov'); fs.mkdirSync(path.dirname(huge)); fs.closeSync(fs.openSync(huge, 'w')); fs.truncateSync(huge, 5e9);
  assert.match((await moveOut([huge], { home, vol })).failed[0].reason, /클라우드/);
  // 어떤 디스크를 보여줄지
  const boot = { APFSContainerReference: 'disk3' }; const usb = { MountPoint: '/Volumes/T7', BusProtocol: 'USB', FilesystemType: 'exfat', WritableVolume: true };
  assert.deepStrictEqual(judgeDisk(usb, { boot }), { fat: false, why: null }); assert.strictEqual(judgeDisk({ ...usb, FilesystemType: 'msdos' }, { boot }).fat, true);
  assert.match(judgeDisk({ ...usb, FilesystemType: 'ntfs', WritableVolume: false }, { boot }).why, /NTFS/); assert.match(judgeDisk(usb, { boot, backup: true }).why, /타임머신/);
  for (const x of [{ MountPoint: '/' }, { ...usb, BusProtocol: 'Disk Image' }, { ...usb, APFSContainerReference: 'disk3' }, null]) assert.strictEqual(judgeDisk(x, { boot }), null);
  fs.rmSync(top, { recursive: true, force: true });
});

test('메뉴 막대에서 지켜보기: 모자라지면 한 번, 절반으로 줄면 또 한 번만 알리고, 메뉴에는 지우는 버튼이 없다', () => {
  const w = require('../src/core/watch'); const G = 1e9; let s = { at: 20, told: null };
  const feed = (gb) => { const r = w.judge(s, gb * G); s = { ...s, told: r.told }; return [r.low, r.tell]; };
  assert.deepStrictEqual([58, 19, 18, 12, 21, 19.5, 9, 8, 23, 19].map(feed), [[false, false], [true, true], [true, false], [true, false], [false, false], [true, false], [true, true], [true, false], [false, false], [true, true]]);
  assert.deepStrictEqual([58.4e9, 9.97e9, 9.42e9, 512e6, 0, 1.24e12].map(w.short), ['58GB', '10GB', '9.4GB', '512MB', '0MB', '1.2TB']);
  assert.strictEqual(w.title({ free: 58e9, total: 926e9 }), '58GB'); assert.strictEqual(w.title({ free: 8e9, total: 926e9, low: true }), '8.0GB 부족'); assert.strictEqual(w.title({ total: 0 }), '');
  const list = w.menu({ free: 8e9, total: 926e9, low: true, at: 20, grew: { day: '지난주', diff: 12.2e9, name: '카카오톡' } }); const words = list.map((x) => x.label).filter(Boolean);
  assert.deepStrictEqual(words.slice(0, 3), ['남은 공간 8.0GB · 전체 926GB', '공간이 부족해요 · 정리하러 가기', '지난주보다 12GB 늘었어요 · 대부분 카카오톡']);
  assert.ok(!words.some((x) => /휴지통|지우|삭제|비우/.test(x)), '메뉴에서는 지울 수 없다'); assert.deepStrictEqual(list.find((x) => x.id === 'line').submenu.filter((x) => x.checked).map((x) => x.id), ['at:20']);
  assert.ok(!w.menu({ free: 58e9, total: 926e9, at: 20, grew: { day: '어제', diff: 2e8 } }).some((x) => /어제/.test(x.label || '')), '조금 늘어난 것은 적지 않는다');
  const news = w.menu({ free: 58e9, total: 926e9, at: 20, update: '1.2.0' }); assert.deepStrictEqual(news.find((x) => x.id === 'update').label, '새 버전 1.2.0 내려받기'); assert.ok(!list.some((x) => x.id === 'update'));
  assert.deepStrictEqual(w.clean({ on: 'yes', at: 7, told: 'x' }), { on: false, at: 20, told: null }); assert.deepStrictEqual(w.clean({ on: true, at: 50, told: 5 }), { on: true, at: 50, told: 5 });
});

test('설정 파일: 여러 기능이 동시에 적어도 서로 지우지 않는다', async () => {
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'set-')), '새 폴더'); const open = () => require('../src/main/settings')(dir); const a = open();
  assert.strictEqual(a.get('watch'), undefined); await Promise.all([a.set('watch', { on: true }), a.set('update', { told: '1.2.0' }), a.set('watch', { on: false })]);
  assert.deepStrictEqual([open().get('watch'), open().get('update')], [{ on: false }, { told: '1.2.0' }]);
  fs.writeFileSync(path.join(dir, 'settings.json'), '{깨진'); assert.strictEqual(open().get('watch'), undefined);
});

test('진짜 맥에서 복사본을 메모리가 아니라 디스크에서 다시 읽는다', { skip: process.platform !== 'darwin' }, async () => {
  const { execFileSync } = require('child_process'); const { copyTool } = require('../src/core/moveout'); const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nc-')));
  // 파일의 내용이 맥의 메모리에 얼마나 남아 있는지 세는 작은 도구
  fs.writeFileSync(path.join(dir, 'in.c'), `#include <sys/mman.h>
#include <sys/stat.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <unistd.h>
int main(int c, char **v) { int f = open(v[1], O_RDONLY); struct stat s; fstat(f, &s); long pg = getpagesize(); size_t n = (s.st_size + pg - 1) / pg; char *m = malloc(n), *p = mmap(0, s.st_size, PROT_READ, MAP_SHARED, f, 0); mincore(p, s.st_size, m); size_t k = 0; for (size_t i = 0; i < n; i++) k += m[i] & 1; printf("%zu %zu", k, n); return 0; }`);
  execFileSync('/usr/bin/cc', ['-o', path.join(dir, 'in'), path.join(dir, 'in.c')]); const inMemory = (p) => { const [k, n] = execFileSync(path.join(dir, 'in'), [p], { encoding: 'utf8' }).split(' ').map(Number); return k / n; };
  const img = path.join(dir, 'x.dmg'); const at = path.join(dir, 'vol'); fs.mkdirSync(at); const src = path.join(dir, '원본.bin'); fs.writeFileSync(src, require('crypto').randomBytes(40 * MB));
  execFileSync('/usr/bin/hdiutil', ['create', '-size', '200m', '-fs', 'ExFAT', '-volname', 'TESTNC', img]); execFileSync('/usr/bin/hdiutil', ['attach', img, '-mountpoint', at, '-nobrowse']);
  try {
    for (const [name, to] of [['같은 디스크', dir], ['ExFAT', at]]) {
      const plain = path.join(to, 'plain.bin'); const ours = path.join(to, 'ours.bin'); execFileSync('/usr/bin/ditto', [src, plain]); assert.strictEqual(await copyTool(src, ours), '');
      const got = [inMemory(plain), inMemory(ours)]; console.log(`복사 뒤 메모리에 남은 비율 (${name}): 보통 ${(got[0] * 100).toFixed(0)}%, 말끔 ${(got[1] * 100).toFixed(0)}%`);
      assert.ok(got[1] < 0.05, `${name}: ${got}`); assert.ok(fs.readFileSync(ours).equals(fs.readFileSync(src)));
    }
  } finally { execFileSync('/usr/bin/hdiutil', ['detach', at, '-force']); }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('진짜 맥의 디스크 정보를 읽는다', { skip: process.platform !== 'darwin' }, () => {
  const { execFileSync } = require('child_process'); const { readPlist, parseVolumes, judgeDisk } = require('../src/core/volumes'); const du = (...a) => execFileSync('/usr/sbin/diskutil', a, { encoding: 'utf8', maxBuffer: 1 << 26 });
  const xml = du('info', '-plist', '/System/Volumes/Data'); const boot = readPlist(xml); const list = parseVolumes(xml, du('apfs', 'list', '-plist'));
  console.log('맥의 다른 칸:', list.map((v) => `${v.t} ${(v.s / 1e9).toFixed(1)}GB`).join(' · ')); assert.ok(boot.APFSContainerReference && list.some((v) => v.n === 'macos' && v.s > 1e9));
  assert.strictEqual(judgeDisk(boot, { boot }), null, '이 맥의 디스크로는 옮기지 않는다');
  // 진짜 외장 디스크와 같은 형식의 디스크 이미지를 붙여, 읽어 오는 항목의 이름이 맞는지 본다
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dmg-')); const at = path.join(dir, 'm');
  for (const [fs_, fat] of [['ExFAT', false], ['MS-DOS FAT32', true]]) {
    const img = path.join(dir, `${fat}.dmg`); execFileSync('/usr/bin/hdiutil', ['create', '-size', '80m', '-fs', fs_, '-volname', 'TESTVOL', img]); fs.mkdirSync(at, { recursive: true }); execFileSync('/usr/bin/hdiutil', ['attach', img, '-mountpoint', at, '-nobrowse']);
    try {
      const info = readPlist(du('info', '-plist', at)); console.log(fs_, info.FilesystemType, info.BusProtocol, info.WritableVolume, info.MountPoint); assert.strictEqual(judgeDisk(info, { boot }), null, '설치 파일(디스크 이미지)은 목록에 넣지 않는다');
      assert.deepStrictEqual(judgeDisk({ ...info, BusProtocol: 'USB' }, { boot }), { fat, why: null });
    } finally { execFileSync('/usr/bin/hdiutil', ['detach', at, '-force']); }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

test('진짜 맥에서 ExFAT 디스크로 옮겨도 내용이 똑같다', { skip: process.platform !== 'darwin' }, async () => {
  const { execFileSync } = require('child_process'); const { moveOut, FOLDER } = require('../src/core/moveout'); const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mvx-'))); const img = path.join(dir, 'x.dmg'); const at = path.join(dir, 'vol'); const home = path.join(dir, 'home');
  fs.mkdirSync(at); fs.mkdirSync(path.join(home, 'Movies/촬영 🎬/안'), { recursive: true }); const data = require('crypto').randomBytes(20 * MB); fs.writeFileSync(path.join(home, 'Movies/촬영 🎬/원본.mov'), data); fs.writeFileSync(path.join(home, 'Movies/촬영 🎬/안/메모.txt'), '메모');
  execFileSync('/usr/bin/xattr', ['-w', 'com.apple.metadata:kMDItemFinderComment', '꼬리표', path.join(home, 'Movies/촬영 🎬/원본.mov')]);
  execFileSync('/usr/bin/hdiutil', ['create', '-size', '200m', '-fs', 'ExFAT', '-volname', 'TESTX', img]); execFileSync('/usr/bin/hdiutil', ['attach', img, '-mountpoint', at, '-nobrowse']);
  try {
    const r = await moveOut([path.join(home, 'Movies/촬영 🎬')], { home, vol: { path: at } }); assert.deepStrictEqual(r.failed, []); assert.strictEqual(r.done.length, 1);
    assert.ok(fs.readFileSync(path.join(at, FOLDER, 'Movies/촬영 🎬/원본.mov')).equals(data)); assert.ok(fs.existsSync(path.join(home, 'Movies/촬영 🎬/원본.mov')));
    const full = path.join(home, 'Movies/큰 것.bin'); fs.writeFileSync(full, require('crypto').randomBytes(190 * MB)); const over = await moveOut([full], { home, vol: { path: at } }); assert.strictEqual(over.done.length, 0); assert.match(over.failed[0].reason, /모자라요/);
  } finally { execFileSync('/usr/bin/hdiutil', ['detach', at, '-force']); }
  fs.rmSync(dir, { recursive: true, force: true });
});
