'use strict';
// 실제 앱을 띄워서 "검사 → 선택 → 휴지통으로 이동" 전체 흐름을 확인한다.
// 가짜 홈 폴더를 쓰므로 실제 파일은 건드리지 않는다.
//   실행: xvfb-run -a node test/ui-check.js [스크린샷 저장 폴더]
// 서로 상관없는 부분을 동시에 돌려 시간을 줄인다. 일부만 보려면 UI_PART=clean 또는 UI_PART=sort,stay 처럼 적는다
//   clean : 검사 → 고르기 → 휴지통, 보기 방식, 검색, 파일 종류
//   more  : 비슷한 사진, 앱, 최적화, 앱을 껐다 켰을 때
//   map   : 전체 지도와 늘어난 곳 (test/map.js)
//   watch : 메뉴 막대에서 지켜보기 (test/watch.js)
//   move  : 다른 디스크로 옮기기 (test/moveout.js)
//   tabs  : 모든 탭의 정렬 · 필터 · 버튼 자리 · 지운 뒤 머무는지 (test/tabs.js)
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('node:assert');
const { _electron: electron } = require('playwright-core');
const { makeHome, photoSet } = require('./fixture');
const { lookFiles, clip } = require('./embed');
const { checkTabs, TAB_PARTS } = require('./tabs');
const { checkAgain } = require('./again');
const { checkMap, makeRoot } = require('./map');
const { checkMove, makeDisks } = require('./moveout');
const { checkWatch, space } = require('./watch');
const { checkWays, addApps } = require('./ways');
const { checkAi, addAi } = require('./ai');

/** 관리자로 시험을 돌리면 막힌 폴더도 읽혀 버린다. 그 특권만 내려놓고 앱을 띄운다 */
function plain(home, bin) {
  if (process.platform !== 'linux' || process.getuid() !== 0) return bin;
  const sh = path.join(home, '.plain.sh');
  fs.writeFileSync(sh, `#!/bin/sh\nexec setpriv --bounding-set=-dac_override,-dac_read_search --inh-caps=-all '${bin}' "$@"\n`, { mode: 0o755 });
  return sh;
}
async function run(part) {
  const shots = process.argv[2];
  // 움직임이 멎기를 기다리는 시간은 화면을 찍을 때만 필요하다
  const settle = (ms) => new Promise((ok) => setTimeout(ok, shots ? ms : 60));
  const home = makeHome({ photos: true, dev: part === 'ways' });
  // 폴더 줄을 펼쳐 볼 때 쓰는, 안에 폴더가 또 있는 폴더
  const nest = require('path').join(home, 'Library/Caches/com.example.app/previews');
  require('fs').mkdirSync(nest, { recursive: true });
  for (const [n, size] of [['one.bin', 700000], ['two.bin', 300000]]) require('fs').writeFileSync(require('path').join(nest, n), require('crypto').randomBytes(size));
  if (part === 'look') {
    // 맥이 그리지 못하는 종류: 파일 속 대표 이미지가 보여야 한다. 같은 피그마 파일은 다운로드와 문서 두 곳에 둔다
    const files = lookFiles(Object.values(photoSet()));
    fs.mkdirSync(path.join(home, 'Documents/시안'), { recursive: true });
    for (const [n, data] of Object.entries(files)) fs.writeFileSync(path.join(home, 'Documents/시안', n), data);
    const old = path.join(home, 'Downloads/쇼핑앱 화면.fig');
    fs.writeFileSync(old, files['쇼핑앱 화면.fig']); fs.utimesSync(old, new Date(Date.now() - 400 * 86400000), new Date(Date.now() - 400 * 86400000));
    // 오래된 다운로드의 폴더: 안쪽에 사진 석 장과 글 파일
    const trip = path.join(home, 'Downloads/여행 사진 모음'); fs.mkdirSync(path.join(trip, '첫째 날'), { recursive: true });
    Object.values(photoSet()).slice(0, 3).forEach((data, i) => fs.writeFileSync(path.join(trip, i ? '첫째 날' : '.', `사진 ${i + 1}.png`), data));
    fs.writeFileSync(path.join(trip, '메모.txt'), '숙소 예약'); fs.writeFileSync(path.join(trip, '첫째 날/빈 자리.bin'), Buffer.alloc(400000));
    const ago = new Date(Date.now() - 400 * 86400000);
    for (const p of ['사진 1.png', '메모.txt', '첫째 날/사진 2.png', '첫째 날/사진 3.png', '첫째 날/빈 자리.bin', '첫째 날', '.']) fs.utimesSync(path.join(trip, p), ago, ago);
  }
  if (part === 'video') {
    const tapes = { '제품 소개.webm': clip('vp9.webm', 1600000), '회의 녹화.mkv': clip('h264.mkv', 1300000), '공연 실황.mkv': clip('ac3.mkv'), '아이폰 촬영본.mkv': clip('hevc.mkv'), '옛날 비디오.mkv': clip('xvid.mkv'), '가족 여행.avi': clip('xvid.avi'), '강의 녹화.wmv': clip('wmv2.wmv'), '옛날 플래시.flv': clip('flv1.flv'), '방송 녹화.mpg': clip('mpeg2.mpg'), '깨진 파일.wmv': require('crypto').randomBytes(60000) };
    fs.mkdirSync(path.join(home, 'Movies/영상'), { recursive: true });
    for (const [n, data] of Object.entries(tapes)) fs.writeFileSync(path.join(home, 'Movies/영상', n), data);
    const past = new Date(Date.now() - 400 * 86400000);
    fs.writeFileSync(path.join(home, 'Downloads/제품 소개.webm'), tapes['제품 소개.webm']); fs.utimesSync(path.join(home, 'Downloads/제품 소개.webm'), past, past);
    // 다운로드 폴더의 avi는 뒤에 빈 자리를 붙여 다른 파일로 만든다
    fs.writeFileSync(path.join(home, 'Downloads/가족 여행.avi'), Buffer.concat([tapes['가족 여행.avi'], Buffer.alloc(1200000)])); fs.utimesSync(path.join(home, 'Downloads/가족 여행.avi'), past, past);
  }
  if (part === 'find') {
    // 오래된 다운로드의 폴더 깊숙이 든 파일. 한글 이름 하나는 맥처럼 자모로 나눠 적는다(NFD)
    const old = path.join(home, 'Downloads/2023 목업 자료');
    fs.mkdirSync(path.join(old, '제품/컵'), { recursive: true });
    const put = (n, size) => fs.writeFileSync(path.join(old, n), require('crypto').randomBytes(size));
    put('제품/컵/white_mug_front.png', 900000); put('제품/컵/plate.png', 400000); put('제품/set-MUG-04.zip', 700000); put('안내.txt', 2000);
    put(`제품/${'머그컵 시안.psd'.normalize('NFD')}`, 500000);
    // 열리지 않는 사진 네 장: 둘은 이름만 png, 둘은 머리글만 멀쩡함. 맥은 이런 파일에 똑같은 아이콘을 주므로 한 묶음이 되면 안 된다
    const bad = path.join(home, 'Pictures/깨진 사진');
    fs.mkdirSync(bad, { recursive: true });
    const head = Buffer.from('89504e470d0a1a0a0000000d49484452000003200000025808020000000000000000000000', 'hex');
    for (const n of ['a.png', 'b.png']) fs.writeFileSync(path.join(bad, `깨짐 ${n}`), Buffer.concat([head, require('crypto').randomBytes(300000)]));
    const t = new Date(Date.now() - 400 * 86400000);
    for (const p of ['제품/컵/white_mug_front.png', '제품/컵/plate.png', '제품/set-MUG-04.zip', '안내.txt', `제품/${'머그컵 시안.psd'.normalize('NFD')}`, '제품/컵', '제품', '']) fs.utimesSync(path.join(old, p), t, t);
  }
  const root = part === 'map' || part === 'ways' ? makeRoot(home) : null; if (part === 'ways') addApps(home); const ai = part === 'ai' ? addAi(home) : null;
  const vols = part === 'move' ? makeDisks() : null;
  const file = part === 'watch' ? path.join(home, '.space.json') : null; if (file) space(file, 58);
  // 새 버전 알림 확인용: 내려받기 페이지 대신 답해 주는 가짜 서버
  const feed = http.createServer((_q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ tag_name: feed.version })); });
  feed.version = 'v99.1.0';
  await new Promise((ok) => feed.listen(0, '127.0.0.1', ok));
  const launch = () => electron.launch({
    // MALKKEUM_BIN을 주면 설치 파일과 같은 방식으로 포장된 앱을 띄워 확인한다
    executablePath: part === 'again' ? plain(home, process.env.MALKKEUM_BIN || require('electron')) : process.env.MALKKEUM_BIN || require('electron'),
    args: [...(process.env.MALKKEUM_BIN ? [] : [path.join(__dirname, '..')]), '--no-sandbox', `--user-data-dir=${path.join(home, '.appdata')}`],
    env: { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, '.local/share'), MALKKEUM_UPDATE_FEED: `http://127.0.0.1:${feed.address().port}/`, ...(root ? { MALKKEUM_ROOT: root } : null), ...(vols ? { MALKKEUM_VOLUMES: vols } : null), ...(file ? { MALKKEUM_WATCH: file, MALKKEUM_UPDATE_EVERY: '400' } : null) },
  });
  let app = await launch();
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.setViewportSize({ width: 1160, height: 800 });
    const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };

    await page.waitForSelector('#scanBtn');
    // 새 버전이 있으면 저장공간 화면 맨 위에 알려 준다. 그만 알리기를 누르면 사라진다
    await page.waitForSelector('#updateBanner:has-text("99.1.0")', { timeout: 15000 });
    await settle(700);
    await shot('0-update');
    await page.click('#updateBanner .ibtn');
    assert.strictEqual(await page.locator('#updateBanner').count(), 0);
    await shot('1-home');
    const watch = (p) => { p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); }); };
    const snap = async (name, p = page) => { if (shots) await p.screenshot({ path: path.join(shots, name + '.png') }); };
    if (part === 'map') app = await checkMap({ launch, first: app, root, home, settle, watch, shot: snap });
    else if (part === 'watch') app = await checkWatch({ launch, first: app, home, file, feed, settle, watch, shot: snap });
    else {
      await page.click('#scanBtn');
      await page.waitForSelector('.summary', { timeout: 60000 });
    }
    if (part === 'again') app = await checkAgain({ launch, first: app, home, settle, watch, shot: snap });
    if (part === 'ai') await checkAi({ page, home, ai, shot: snap, settle });
    if (part === 'ways') await checkWays({ app, page, home, shot: snap, settle });
    if (part === 'move') await checkMove({ app, home, vols, shot, settle });
    if (part === 'clean') {
    await settle(900);
    await shot('2-result');
    assert.ok(await page.locator('.treemap .tm').count() >= 4, '저장공간 지도에 블록이 있어야 함');
    assert.match(await page.locator('.totalrow .tv').innerText(), /최대/);
    await page.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight; });
    await settle(300);
    await shot('2b-total');
    await page.evaluate(() => { document.getElementById('main').scrollTop = 0; });

    // 지름길: 안전한 항목 한 번에 고르기 → 중복 사본 3 + 설치 파일 1 + 캐시 1 + 로그 1
    const info = () => page.locator('.info b').first().innerText();
    assert.ok(await page.locator('#trashBtn').isDisabled(), '고르기 전에는 휴지통 버튼이 흐림');
    const at = async (q) => { const b = await page.locator(q).boundingBox(); return [Math.round(b.x), Math.round(b.y)]; };
    const spot = [await at('#safeBtn'), await at('#trashBtn')];
    await page.click('#safeBtn');
    assert.match(await info(), /^10개/);
    assert.deepStrictEqual([await at('#safeBtn'), await at('#trashBtn')], spot, '고른 뒤에도 버튼 자리가 그대로');
    await settle(4200);
    await shot('2c-safe');
    await page.click('#homeActs >> text=선택 해제');
    assert.ok(await page.locator('#trashBtn').isDisabled());

    // 중복 파일: 추천대로 고르면 원본으로 보이는 파일만 남는다
    await page.click('.nav-item:has-text("중복 파일")');
    assert.strictEqual(await page.locator('.group').count(), 3);
    await page.click('#cmdbar .p-rec');
    assert.strictEqual(await page.locator('.row.picked').count(), 4);
    assert.match(await page.locator('.group').first().locator('.row:not(.picked) .name').innerText(), /Documents$/);
    await settle(600);
    // 작업 폴더(git 저장소) 안의 파일은 자동으로 고르지 않고 표시를 붙인다
    const repoRow = page.locator('label.row:has-text("Projects/site/assets")');
    assert.ok(await repoRow.locator('.keep.repo').count(), '작업 폴더 표시');
    assert.ok(!(await repoRow.locator('input').isChecked()), '작업 폴더 안의 파일은 자동 선택하지 않음');
    await shot('3-dups');
    await settle(4000); // 안내 알림이 사라진 뒤
    await repoRow.scrollIntoViewIfNeeded();
    await settle(300);
    await shot('3d-repo');
    await page.evaluate(() => { document.getElementById('main').scrollTop = 0; });
    // 마지막 남은 사본은 체크할 수 없어야 한다
    await page.locator('.group').first().locator('.row:not(.picked) input').click();
    assert.strictEqual(await page.locator('.row.picked').count(), 4);

    // 기준 줄: 이름을 누르면 이름순, 다시 누르면 반대로
    const titles = () => page.locator('.group .title').allInnerTexts();
    // (묶음 이름은 남길 파일에 따라 컴퓨터마다 다를 수 있어, 정해진 이름 대신 순서만 확인한다)
    await page.click('.headbar .sh.file');
    const asc = await titles();
    assert.deepStrictEqual(asc, [...asc].sort((x, y) => x.localeCompare(y, 'ko')));
    await page.click('.headbar .sh.file');
    assert.deepStrictEqual(await titles(), [...asc].reverse());
    await page.click('.headbar .sh.size');

    // 검색: 이름이나 폴더로 좁혀 본다
    await page.click('#searchBtn');
    await page.fill('#searchInput', 'photo');
    assert.strictEqual(await page.locator('.group').count(), 1);
    assert.match(await page.locator('#toolbar .sub').innerText(), /검색 결과 2개/);
    await page.fill('#searchInput', '없는이름');
    assert.ok(await page.locator('text=찾는 항목이 없어요').isVisible());
    await page.click('#searchClear');
    assert.strictEqual(await page.locator('.group').count(), 3);

    // 계층 보기: 묶음 → 항목 → 자세히. 여기서도 마지막 사본은 고를 수 없다
    await page.click('#viewSeg [data-mode="columns"]');
    assert.strictEqual(await page.locator('.browser.columns .col').count(), 3);
    assert.strictEqual(await page.locator('.col').nth(1).locator('.crow.picked').count(), 2);
    await page.locator('.col').nth(1).locator('.crow:not(.picked) input').click();
    assert.strictEqual(await page.locator('.col').nth(1).locator('.crow.picked').count(), 2);
    await page.keyboard.press('ArrowDown');
    assert.match(await page.locator('.detail .dname').innerText(), /report/);
    await settle(4200);
    await shot('3b-columns');

    // 갤러리 보기: 큰 미리보기 + 아래 줄, 화살표로 이동
    await page.click('#viewSeg [data-mode="gallery"]');
    assert.strictEqual(await page.locator('.strip .cellthumb').count(), 7);
    assert.strictEqual(await page.locator('.strip .cellthumb.picked').count(), 4);
    const before = await page.locator('.strip-wrap .count').innerText();
    await page.keyboard.press('ArrowRight');
    assert.notStrictEqual(await page.locator('.strip-wrap .count').innerText(), before);
    await settle(500);
    await shot('3c-gallery');
    // Shift: 갤러리와 계층에서도 지금 보는 항목부터 누른 항목까지 고른다. 묶음마다 하나는 남는다
    await page.click('#cmdbar .p-clear');
    await page.locator('.strip .cellthumb').first().click();
    await page.locator('.strip .cellthumb').last().click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.strip .cellthumb.picked').count(), 4, '갤러리 Shift 범위 선택');
    await shot('3f-gallery');
    await page.click('#viewSeg [data-mode="columns"]');
    await page.click('#cmdbar .p-clear');
    const crows = page.locator('.col').nth(1).locator('.crow');
    await page.locator('.col').first().locator('.crow').first().click();
    await crows.first().locator('.text').click();
    await crows.last().locator('.text').click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.col').nth(1).locator('.crow.picked').count(), await crows.count() - 1, '계층 Shift 범위 선택');
    await shot('3g-columns');
    await page.click('#cmdbar .p-rec');
    await page.click('#viewSeg [data-mode="list"]');

    // 정리 추천
    await page.click('.nav-item:has-text("정리 추천")');
    await page.click('.cat-head:has-text("앱 임시 파일")');
    await page.locator('.cat:has-text("앱 임시 파일") .cat-tools input').check();
    assert.strictEqual(await page.locator('.cat.open .row.head .sh').count(), 4);
    assert.strictEqual(await page.locator('.cat.open .row:not(.head) .kind').first().innerText(), '폴더');
    await settle(4200); // 안내 알림이 사라진 뒤 촬영
    await shot('4-reco');

    // 휴지통으로 이동 → 확인 창에 내역이 보인다
    await page.click('#trashBtn');
    assert.strictEqual(await page.locator('.modal li').count(), 2);
    await settle(500);
    await shot('5-confirm');
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.toast:has-text("휴지통으로 옮겼어요")', { timeout: 30000 });
    assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '정리 추천', '지운 뒤에도 정리 추천에 머묾');
    await page.click('.nav-item:has-text("저장공간")');
    await page.waitForSelector('.result:has-text("휴지통으로 옮겼어요")');
    assert.match(await page.locator('.stepper .now').innerText(), /비우기/);
    await settle(700);
    await shot('6-done');
    assert.ok(fs.existsSync(path.join(home, 'Documents/report.bin')), '원본은 남아 있어야 함');
    assert.ok(!fs.existsSync(path.join(home, 'Desktop/report copy.bin')), '사본은 옮겨져야 함');
    assert.ok(!fs.existsSync(path.join(home, 'Documents/sub/report (2).bin')));
    assert.ok(!fs.existsSync(path.join(home, 'Library/Caches/com.example.app')), '캐시는 옮겨져야 함');
    assert.ok(fs.existsSync(path.join(home, 'Library/Caches/com.apple.Safari')), '시스템 캐시는 그대로');
    assert.ok(fs.existsSync(path.join(home, 'Library/Preferences/keep.plist')));
    await page.click('.nav-item:has-text("중복 파일")');
    assert.strictEqual(await page.locator('.group').count(), 0);
    // 파일 종류 탭: 확장자를 골라 찾고, 골라서 휴지통으로
    await page.click('.nav-item:has-text("파일 종류")');
    await page.waitForSelector('.typepick .tchip[data-ext="psd"]');
    assert.ok(await page.locator('.tchip[data-ext="eps"]').isVisible(), '작은 eps 파일도 찾아야 함');
    await page.click('.tchip[data-ext="psd"]');
    await page.click('.tchip[data-ext="eps"]');
    await page.click('.tchip[data-ext="ai"]');
    await page.waitForSelector('.typelist .row:not(.head)');
    assert.strictEqual(await page.locator('.typelist .row:not(.head)').count(), 3);
    assert.match(await page.locator('.typelist .row:not(.head) .name').first().innerText(), /poster\.psd/, '큰 순서로 정렬');
    await settle(500);
    await shot('9-types');
    // 검색으로 좁히기 (앞에서 검색 칸을 열어 둔 상태면 그대로 쓴다)
    if (!(await page.locator('#searchBox.open').count())) await page.click('#searchBtn');
    await page.fill('#searchInput', 'logo');
    await page.waitForFunction(() => document.querySelectorAll('.typelist .row:not(.head)').length === 1);
    await page.click('#searchClear');
    await page.waitForFunction(() => document.querySelectorAll('.typelist .row:not(.head)').length === 3);
    // Shift로 범위 고르기: 첫 줄을 누르고, Shift를 누른 채 셋째 줄을 누르면 세 줄이 모두 선택된다
    const trows = page.locator('.typelist label.row');
    await trows.nth(0).locator('input').click();
    await trows.nth(2).locator('input').click({ modifiers: ['Shift'] });
    assert.match(await page.locator('.info b').first().innerText(), /^3개/, 'Shift 범위 선택');
    // 같은 방식으로 범위 해제
    await trows.nth(0).locator('input').click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.typelist label.row.picked').count(), 0, 'Shift 범위 해제');
    // 체크 상자가 아니라 줄 자체를 눌러도 똑같이 동작한다
    await trows.nth(0).locator('.size').click();
    await trows.nth(2).locator('.size').click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.typelist label.row.picked').count(), 3, '줄을 눌러 Shift 범위 선택');
    await page.click('#cmdbar .p-clear');
    // 모두 고르기 → 휴지통
    await page.click('#cmdbar .p-all');
    assert.match(await page.locator('.info b').first().innerText(), /^3개/);
    await settle(400);
    await shot('9b-types-picked');
    // 고른 뒤에 파일 하나가 다른 곳에서 먼저 지워진 경우: 실패 창을 띄우지 않고 목록에서 조용히 뺀다
    fs.rmSync(path.join(home, 'Documents/design/icon.eps'));
    await page.click('#trashBtn');
    await page.click('.modal .btn.primary');
    // 옮긴 뒤에도 파일 종류 탭에 그대로 머문다 (저장공간 화면으로 튀지 않음)
    await page.waitForSelector('.toast:has-text("2개 항목을 휴지통으로 옮겼어요")', { timeout: 30000 });
    assert.ok((await page.locator('.toast').last().innerText()).includes('이미 없어진 1개'), '이미 없어진 파일 안내');
    assert.strictEqual(await page.locator('.modal').count(), 0, '이미 없어진 파일로 실패 창을 띄우지 않음');
    assert.strictEqual(await page.locator('.typelist label.row.picked').count(), 0, '선택이 남아 있지 않아야 함');
    assert.ok(await page.locator('.nav-item[aria-current="page"]:has-text("파일 종류"), .nav-item.on:has-text("파일 종류"), .nav-item.active:has-text("파일 종류")').count(), '파일 종류 탭에 머물러야 함');
    assert.ok(await page.locator('.browser.types').count(), '파일 종류 화면이 그대로 보여야 함');
    for (const f of ['logo.ai', 'poster.psd', 'icon.eps']) assert.ok(!fs.existsSync(path.join(home, 'Documents/design', f)), f + ' 는 옮겨져야 함');
    assert.ok(fs.existsSync(path.join(home, 'Movies/clip.mp4')), '고르지 않은 종류는 그대로');
    await page.click('.nav-item:has-text("파일 종류")');
    assert.strictEqual(await page.locator('.tchip[data-ext="psd"]').count(), 0, '옮긴 뒤에는 목록에서 사라짐');
    assert.ok(await page.locator('.tchip[data-ext="mp4"]').isVisible());

    }
    if (TAB_PARTS.includes(part)) await checkTabs({ page, home, shot, settle, only: part });
    if (part === 'more') {
    // 먼저 중복 사본을 치워 둔다 (맨 끝에서 껐다 켰을 때 다시 나오지 않는지 본다)
    await page.click('.nav-item:has-text("중복 파일")');
    await page.click('#cmdbar .p-rec');
    await page.click('#trashBtn');
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.toast:has-text("휴지통으로 옮겼어요")', { timeout: 30000 });
    assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '중복 파일', '지운 뒤에도 중복 파일에 머묾');

    // 비슷한 사진 탭: 비교 → 묶음 → 한 장만 남기기 → 휴지통
    await page.click('.nav-item:has-text("사진")');
    await page.waitForSelector('.tier:has-text("사진 11장")');
    await settle(500);
    await shot('10-photos-start');
    await page.click('#photoBtn');
    await page.waitForSelector('.pgroup', { timeout: 60000 });
    const names = async () => (await page.locator('.pgroup').evaluateAll((gs) => gs.map((g) => [...g.querySelectorAll('.pmeta .name')].map((n) => n.textContent).sort()))).sort((x, y) => (x[0] < y[0] ? -1 : 1));
    await page.click('.seg [data-level="near"]');
    await page.waitForFunction(() => document.querySelector('.seg [data-level="near"]').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('.pgroup').length === 4);
    assert.deepStrictEqual(await names(), [['IMG_2041 작게.png', 'IMG_2041.png', 'IMG_2042.png'], ['IMG_2107.png', 'IMG_2108.png'], ['dune-1.png', 'dune-2.png'], ['snow-1.png', 'snow-2.png', 'snow-3.png']], '비슷한 사진끼리만 묶고, 혼자인 사진은 넣지 않음');
    await settle(1500);
    await shot('10b-photos');
    // 묶음마다 버튼 넷이 같은 자리에 있다. 작업 폴더 사진뿐이면 추천만 흐리게 하고, 모두 선택은 쓸 수 있다
    const dune = page.locator('.pgroup', { hasText: 'dune-1.png' });
    const snow = page.locator('.pgroup', { hasText: 'snow-3.png' });
    const sea = page.locator('.pgroup', { hasText: 'IMG_2041.png' });
    assert.ok(await dune.locator('.g-rec').isDisabled() && await dune.locator('.g-all').isEnabled());
    assert.ok((await dune.locator('.group-head').innerText()).includes('추천하지 않아요'));
    await snow.locator('.g-rec').click();
    assert.deepStrictEqual(await snow.locator('.pcard.picked .name').allInnerTexts(), ['snow-3.png']);
    await snow.scrollIntoViewIfNeeded();
    await settle(600);
    await shot('10d-photos-repo');
    await snow.locator('.g-clear').click();
    // Shift: 여러 묶음에 걸쳐 고르되, 사이에 낀 추천 사진과 작업 폴더 사진은 건너뛰고 알려 준다
    const picked = async () => (await page.locator('.pcard.picked .name').allInnerTexts()).sort();
    const shift = { modifiers: ['Shift'] };
    await sea.locator('.pcard:not(:has(.keep)) input').first().click();
    await snow.locator('.pcard:not(:has(.keep)) input').click(shift);
    const swept = await picked();
    assert.strictEqual(swept.length, 4, swept.join());
    assert.ok(swept.includes('snow-3.png') && !swept.includes('snow-1.png') && !swept.includes('snow-2.png'));
    assert.strictEqual(await page.locator('.pcard:not(.picked) .keep:not(.repo)').count(), 2, '추천 사진은 묶음마다 남음');
    await page.waitForSelector('.toast:has-text("건너뛰었어요")');
    // 시작과 끝을 모두 작업 폴더 사진으로 누르면 그 사이의 작업 폴더 사진도 고른다. 지우기 전에 한 번 더 알린다
    await snow.locator('.pcard', { hasText: 'snow-2.png' }).locator('.pshot').click({ position: { x: 100, y: 80 } });
    await dune.locator('.pcard').nth(1).locator('.pshot').click({ position: { x: 100, y: 80 }, ...shift });
    assert.ok((await picked()).includes('snow-2.png'));
    assert.ok(await dune.locator('.pcard.picked').count() >= 1);
    await snow.evaluate((e) => e.scrollIntoView({ block: 'center' }));
    await page.click('#trashBtn');
    assert.match(await page.locator('.modal .warnline').innerText(), /폴더의 파일 [23]개/);
    await settle(4200);
    await shot('10e-photos-shift-confirm');
    await page.click('.modal .btn:has-text("취소")');
    // 같은 방식으로 한꺼번에 해제
    await page.click('#cmdbar .p-clear');
    assert.deepStrictEqual(await picked(), []);
    assert.ok(!(await sea.locator('.pcard:has(.keep)').innerText()).includes('작게'), '화소가 많은 사진을 남길 사진으로 추천');
    await sea.locator('.g-rec').click();
    assert.strictEqual(await sea.locator('.pcard.picked').count(), 2);
    // 추천 사진까지 고르면 막지는 않되, 모두 지워진다고 알린다
    await sea.locator('.pcard:not(.picked) input').click();
    assert.ok((await sea.locator('.group-head').innerText()).includes('모두 지워져요'));
    await sea.locator('.pcard:has-text("1,200×900") input').first().click();
    assert.strictEqual(await sea.locator('.pcard.picked').count(), 2);
    await settle(400);
    await shot('10c-photos-picked');
    await page.click('#trashBtn');
    assert.ok((await page.locator('.modal li').innerText()).includes('비슷한 사진'));
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.toast:has-text("2개 항목을 휴지통으로 옮겼어요")', { timeout: 30000 });
    assert.strictEqual(await page.locator('.pgroup').count(), 3, '한 장만 남은 묶음은 사라지고, 탭에 그대로 머묾');
    assert.strictEqual(fs.readdirSync(path.join(home, 'Pictures/여행')).filter((n) => n.startsWith('IMG_204')).length, 1);
    // 비슷한 정도를 바꿔 다시 묶어도, 치운 사진이 되살아나지 않는다
    await page.click('.seg [data-level="same"]');
    await page.waitForFunction(() => document.querySelector('.seg [data-level="same"]').getAttribute('aria-pressed') === 'true');
    await page.click('.seg [data-level="near"]');
    await page.waitForFunction(() => document.querySelector('.seg [data-level="near"]').getAttribute('aria-pressed') === 'true' && document.querySelectorAll('.pgroup').length > 0);
    assert.ok(!(await names()).flat().some((n) => n.startsWith('IMG_204')));
    assert.ok((await names()).some((g) => g.includes('IMG_2107.png')));

    // 앱 탭: 안 쓰는 앱과, 지운 앱이 남긴 파일
    await page.click('.nav-item:has-text("앱")');
    await page.waitForSelector('.applist .cell:has-text("Old Tool")', { timeout: 60000 });
    await page.waitForSelector('.leftovers .row', { timeout: 60000 });
    // 앱의 세부 정보(사용 기록·용량)가 채워질 때까지 기다린다.
    // (맥이 어떤 사용 기록을 돌려주든 통과하도록 '전체' 목록에서 확인한다)
    await page.click('#cmdbar [data-appfilter="all"]');
    const oldTool = page.locator('.applist .cell:has-text("Old Tool")');
    await oldTool.waitFor({ timeout: 60000 });
    await page.waitForFunction(() => {
      const row = [...document.querySelectorAll('.applist .cell')].find((c) => c.textContent.includes('Old Tool'));
      return row && !row.textContent.includes('확인 중');
    }, null, { timeout: 120000 });
    console.log('앱 줄:', (await oldTool.innerText()).replace(/\n/g, ' | '));
    assert.strictEqual(await page.locator('.leftovers .row').count(), 2, '찌꺼기는 50KB 넘는 확실한 것만');
    assert.ok(!(await page.locator('.leftovers').innerText()).includes('com.example'), '설치된 앱과 같은 곳의 파일은 건드리지 않음');
    await settle(600);
    await shot('8-apps');
    // 찌꺼기 정리
    await page.click('.leftovers .l-all');
    await page.click('#leftBtn');
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.toast:has-text("남은 파일 2개")', { timeout: 20000 });
    assert.ok(!fs.existsSync(path.join(home, 'Library/Caches/com.gone.ghostapp')));
    assert.ok(fs.existsSync(path.join(home, 'Library/Caches/com.example.oldtool')), '설치된 앱의 파일은 그대로');
    // 앱 삭제: 관련 파일 목록을 보여주고, 함께 옮긴다
    await page.click('.applist .cell:has-text("Old Tool") >> text=삭제…');
    await page.waitForSelector('.modal li', { timeout: 20000 });
    assert.strictEqual(await page.locator('.modal li').count(), 3);
    await settle(500);
    await shot('8b-app-remove');
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.toast:has-text("Old Tool")', { timeout: 20000 });
    assert.ok(!fs.existsSync(path.join(home, 'Applications/Old Tool.app')), '앱이 옮겨져야 함');
    assert.ok(!fs.existsSync(path.join(home, 'Library/Application Support/Old Tool')), '관련 파일도 옮겨져야 함');
    assert.ok(fs.existsSync(path.join(home, 'Applications/Foo.app')), '다른 앱은 그대로');

    // 최적화 탭: 맥 상태, 무거운 프로그램, 자동 실행 항목
    await page.click('.nav-item:has-text("최적화")');
    await page.waitForSelector('.health .cell', { timeout: 20000 });
    assert.ok(await page.locator('.health .cell').count() >= 2, '상태 점검 항목이 보여야 함');
    // 보안 점검: 알려진 가짜 정리 프로그램 이름의 자동 실행 항목을 잡아낸다
    await page.waitForSelector('.security .cell:has-text("수상한 자동 실행 항목")', { timeout: 20000 });
    assert.ok((await page.locator('.security').innerText()).includes('1개 발견'), '수상한 항목 1개');
    assert.ok((await page.locator('#main').innerText()).includes('백신이 아니에요'), '한계를 알려야 함');
    await page.waitForSelector('.procs .cell');
    assert.ok(await page.locator('.procs .cell').count() >= 1, '무거운 프로그램 목록이 보여야 함');
    await page.waitForSelector('.startup .cell:has-text("Example Updater")');
    await settle(700);
    await shot('7-optimize');
    await page.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight; });
    await settle(300);
    await shot('7b-optimize-startup');
    // 자동 실행 끄기 → 설정 파일이 휴지통으로 가고 목록에서 사라진다
    await page.click('.startup .cell:has-text("Example Updater") >> text=끄기');
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.toast:has-text("자동 실행을 껐어요")', { timeout: 20000 });
    assert.ok(!fs.existsSync(path.join(home, 'Library/LaunchAgents/com.example.updater.plist')), '설정 파일이 옮겨져야 함');
    assert.strictEqual(await page.locator('.startup .cell:has-text("Example Updater")').count(), 0);
    assert.deepStrictEqual(errors, []);

    // 앱을 껐다 켜기: 다시 검사하지 않아도 지난 결과가 이어지고, 치운 것은 들어 있지 않다
    await app.close();
    feed.version = 'v0.0.1';
    app = await launch();
    const p2 = await app.firstWindow();
    p2.on('pageerror', (e) => errors.push(String(e)));
    await p2.setViewportSize({ width: 1160, height: 800 });
    await p2.waitForSelector('#restored:has-text("검사한 결과예요")', { timeout: 30000 });
    await settle(800);
    if (shots) await p2.screenshot({ path: path.join(shots, '11-restored.png') });
    assert.strictEqual(await p2.locator('#updateBanner').count(), 0, '새 버전이 없으면 알리지 않음');
    await p2.click('.nav-item:has-text("중복 파일")');
    assert.ok(!(await p2.locator('.group .title').allInnerTexts()).some((t) => /report|photo/.test(t)), '치운 중복은 다시 나오지 않음');
    await p2.click('.nav-item:has-text("파일 종류")');
    await p2.waitForSelector('.tchip[data-ext="mp4"]');
    // 불러온 결과에서도 그대로 골라서 옮길 수 있다
    await p2.click('.tchip[data-ext="mp4"]');
    await p2.click('.typelist label.row .size');
    await p2.click('#trashBtn');
    await p2.click('.modal .btn.primary');
    await p2.waitForSelector('.toast:has-text("1개 항목을 휴지통으로 옮겼어요")', { timeout: 30000 });
    assert.ok(!fs.existsSync(path.join(home, 'Movies/clip.mp4')));
    }
    // video는 닫은 동영상을 다시 읽으려 해서 일부러 한 번 거절당한다. 그 한 건 말고는 오류가 없어야 한다
    assert.deepStrictEqual(errors, part === 'video' ? ['Failed to load resource: the server responded with a status of 404 (Not Found)'] : []);
    console.log(`UI 확인 통과 (${part})`);
  } catch (e) {
    try {
      const page = await app.firstWindow();
      console.error(`--- 실패 시점의 화면 글자 (${part}) ---\n` + (await page.locator('#main').innerText()).slice(0, 1200) + '\n…\n' + (await page.locator('#main').innerText()).slice(-1200));
    } catch { /* 화면을 읽지 못함 */ }
    throw e;
  } finally {
    await app.close();
    feed.close();
    fs.rmSync(home, { recursive: true, force: true });
    for (const d of [root, vols]) if (d) fs.rmSync(d, { recursive: true, force: true });
  }
}
// 한 번에 네 개까지만 띄운다 (컴퓨터가 버거우면 기다리는 시간이 넘쳐 엉뚱하게 실패한다)
const parts = (process.env.UI_PART || 'clean,more,map,ways,ai,again,move,watch,tabs').split(',').flatMap((p) => (p === 'tabs' ? TAB_PARTS : [p]));
// 한 묶음이 실패해도 나머지는 끝까지 돌려, 무엇이 되고 무엇이 안 되는지 한 번에 알 수 있게 한다
const failed = [];
const work = async () => { while (parts.length) { const part = parts.shift(); try { await run(part); } catch (e) { failed.push(part); console.error(`UI 확인 실패 (${part})`, e); } } };
Promise.all([1, 2, 3, 4].map(work)).then(() => { if (failed.length) { console.error(`실패한 묶음: ${failed.join(', ')}`); process.exit(1); } });
