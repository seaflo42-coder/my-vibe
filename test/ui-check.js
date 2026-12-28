'use strict';
// 실제 앱을 띄워서 "검사 → 선택 → 휴지통으로 이동" 전체 흐름을 확인한다.
// 가짜 홈 폴더를 쓰므로 실제 파일은 건드리지 않는다.
//   실행: xvfb-run -a node test/ui-check.js [스크린샷 저장 폴더]
// 서로 상관없는 두 부분을 동시에 돌려 시간을 줄인다. 한 부분만 보려면 UI_PART=clean 또는 UI_PART=more
//   clean : 검사 → 고르기 → 휴지통, 보기 방식, 검색, 파일 종류
//   more  : 비슷한 사진, 앱, 최적화, 앱을 껐다 켰을 때
const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('node:assert');
const { _electron: electron } = require('playwright-core');
const { makeHome } = require('./fixture');

async function run(part) {
  const shots = process.argv[2];
  // 움직임이 멎기를 기다리는 시간은 화면을 찍을 때만 필요하다
  const settle = (ms) => new Promise((ok) => setTimeout(ok, shots ? ms : 60));
  const home = makeHome({ photos: true });
  // 새 버전 알림 확인용: 내려받기 페이지 대신 답해 주는 가짜 서버
  const feed = http.createServer((_q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({ tag_name: feed.version })); });
  feed.version = 'v99.1.0';
  await new Promise((ok) => feed.listen(0, '127.0.0.1', ok));
  const launch = () => electron.launch({
    // MALKKEUM_BIN을 주면 설치 파일과 같은 방식으로 포장된 앱을 띄워 확인한다
    executablePath: process.env.MALKKEUM_BIN || require('electron'),
    args: [...(process.env.MALKKEUM_BIN ? [] : [path.join(__dirname, '..')]), '--no-sandbox', `--user-data-dir=${path.join(home, '.appdata')}`],
    env: { ...process.env, HOME: home, XDG_DATA_HOME: path.join(home, '.local/share'), MALKKEUM_UPDATE_FEED: `http://127.0.0.1:${feed.address().port}/` },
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
    await page.click('#scanBtn');
    await page.waitForSelector('.summary', { timeout: 60000 });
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
    await page.click('#safeBtn');
    assert.match(await page.locator('#actionbar .info b').innerText(), /^10개/);
    await page.click('#actionbar >> text=선택 해제');
    assert.ok(await page.locator('#actionbar').isHidden());

    // 중복 파일: 추천대로 고르면 원본으로 보이는 파일만 남는다
    await page.click('.nav-item:has-text("중복 파일")');
    assert.strictEqual(await page.locator('.group').count(), 3);
    await page.click('button:has-text("추천대로 고르기")');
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
    await page.click('.toolsrow button:has-text("선택 해제")');
    await page.locator('.strip .cellthumb').first().click();
    await page.locator('.strip .cellthumb').last().click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.strip .cellthumb.picked').count(), 4, '갤러리 Shift 범위 선택');
    assert.match(await page.locator('.dbtns .quick').innerText(), /개 휴지통으로/);
    await shot('3f-gallery-quick');
    await page.click('#viewSeg [data-mode="columns"]');
    await page.click('.toolsrow button:has-text("선택 해제")');
    const crows = page.locator('.col').nth(1).locator('.crow');
    await page.locator('.col').first().locator('.crow').first().click();
    await crows.first().locator('.text').click();
    await crows.last().locator('.text').click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.col').nth(1).locator('.crow.picked').count(), await crows.count() - 1, '계층 Shift 범위 선택');
    assert.ok(await page.locator('.quick').count() <= 1);
    await shot('3g-columns-quick');
    await page.click('.toolsrow button:has-text("추천대로 고르기")');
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
    await page.waitForSelector('.result:has-text("휴지통으로 옮겼어요")', { timeout: 30000 });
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
    assert.match(await page.locator('#actionbar .info b').innerText(), /^3개/, 'Shift 범위 선택');
    // 같은 방식으로 범위 해제
    await trows.nth(0).locator('input').click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.typelist label.row.picked').count(), 0, 'Shift 범위 해제');
    // 체크 상자가 아니라 줄 자체를 눌러도 똑같이 동작한다
    await trows.nth(0).locator('.size').click();
    await trows.nth(2).locator('.size').click({ modifiers: ['Shift'] });
    assert.strictEqual(await page.locator('.typelist label.row.picked').count(), 3, '줄을 눌러 Shift 범위 선택');
    await page.click('.typelist .cat-tools >> text=선택 해제');
    // 모두 고르기 → 휴지통
    await page.click('#typeAll');
    assert.match(await page.locator('#actionbar .info b').innerText(), /^3개/);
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
    assert.strictEqual(await page.locator('#actionbar .info b').count() ? await page.locator('.typelist label.row.picked').count() : 0, 0, '선택이 남아 있지 않아야 함');
    assert.ok(await page.locator('.nav-item[aria-current="page"]:has-text("파일 종류"), .nav-item.on:has-text("파일 종류"), .nav-item.active:has-text("파일 종류")').count(), '파일 종류 탭에 머물러야 함');
    assert.ok(await page.locator('.browser.types').count(), '파일 종류 화면이 그대로 보여야 함');
    for (const f of ['logo.ai', 'poster.psd', 'icon.eps']) assert.ok(!fs.existsSync(path.join(home, 'Documents/design', f)), f + ' 는 옮겨져야 함');
    assert.ok(fs.existsSync(path.join(home, 'Movies/clip.mp4')), '고르지 않은 종류는 그대로');
    await page.click('.nav-item:has-text("파일 종류")');
    assert.strictEqual(await page.locator('.tchip[data-ext="psd"]').count(), 0, '옮긴 뒤에는 목록에서 사라짐');
    assert.ok(await page.locator('.tchip[data-ext="mp4"]').isVisible());

    }
    if (part === 'more') {
    // 먼저 중복 사본을 치워 둔다 (맨 끝에서 껐다 켰을 때 다시 나오지 않는지 본다)
    await page.click('.nav-item:has-text("중복 파일")');
    await page.click('button:has-text("추천대로 고르기")');
    await page.click('#trashBtn');
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.result:has-text("휴지통으로 옮겼어요")', { timeout: 30000 });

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
    // 순서 바꾸기 · 검색 · 작업 폴더 묶음 숨기기
    const heads = () => page.locator('.pgroup').evaluateAll((gs) => gs.map((g) => g.querySelector('.pmeta .name').textContent.split(/[_-]/)[0]));
    const bySize = await heads();
    await page.click('[data-sort="old"]');
    assert.strictEqual((await heads())[0], 'dune', '오래된 순');
    assert.strictEqual(await page.locator('[data-sort][aria-pressed="true"]').getAttribute('data-sort'), 'old');
    await settle(500);
    await shot('10h-photos-sort');
    await page.click('[data-sort="new"]');
    assert.strictEqual((await heads()).pop(), 'dune', '최신순');
    await page.click('[data-sort="count"]');
    const many = await page.locator('.pgroup').evaluateAll((gs) => gs.map((g) => g.querySelectorAll('.pcard').length));
    assert.deepStrictEqual(many, [...many].sort((x, y) => y - x), '장수 많은 순');
    await page.click('[data-sort="size"]');
    assert.deepStrictEqual(await heads(), bySize);
    await page.click('#photoHideRepo');
    assert.ok(!(await heads()).includes('dune') && (await heads()).length === 3, '작업 폴더 사진뿐인 묶음 숨기기');
    await page.click('#photoHideRepo');
    await page.click('#searchBtn');
    await page.fill('#searchInput', 'snow-3');
    assert.deepStrictEqual(await heads(), ['snow'], '사진 이름으로 검색');
    await page.fill('#searchInput', '없는이름');
    await page.click('.empty button:has-text("검색 지우기")');
    assert.strictEqual((await heads()).length, 4);
    // 작업 폴더 사진: 전부 그 안이면 버튼 대신 까닭을, 일부만 그 안이면 밖의 것만 고르는 버튼을 보여준다
    const dune = page.locator('.pgroup', { hasText: 'dune-1.png' });
    assert.strictEqual(await dune.locator('.group-head button').count(), 0);
    assert.ok((await dune.locator('.group-head').innerText()).includes('직접 골라 주세요'));
    const snow = page.locator('.pgroup', { hasText: 'snow-3.png' });
    await snow.locator('button:has-text("작업 폴더 밖 사진만 고르기")').click();
    assert.deepStrictEqual(await snow.locator('.pcard.picked .name').allInnerTexts(), ['snow-3.png']);
    await snow.scrollIntoViewIfNeeded();
    await settle(600);
    await shot('10d-photos-repo');
    // 한꺼번에 고르는 버튼을 누르면 바로 곁에 휴지통 버튼이 뜬다
    assert.match(await snow.locator('.group-head .quick').innerText(), /1개 휴지통으로/);
    await snow.locator('button:has-text("선택 해제")').click();
    assert.strictEqual(await page.locator('.quick').count(), 0);
    const sea = page.locator('.pgroup', { hasText: 'IMG_2041.png' });
    // 사진을 하나 고르면 그 사진 안에 휴지통 버튼이 뜨고, 다음 사진을 고르면 그리로 옮겨 간다
    await sea.locator('.pcard input').nth(1).click();
    assert.match(await sea.locator('.pcard').nth(1).locator('.quick').innerText(), /1개 휴지통으로/);
    await sea.locator('.pcard input').nth(2).click();
    assert.strictEqual(await page.locator('.quick').count(), 1);
    await settle(500);
    await shot('10g-photos-quick');
    await sea.locator('.pcard').nth(2).locator('.quick').click();
    assert.match(await page.locator('.modal').innerText(), /2개 항목/);
    await page.click('.modal .btn:has-text("취소")');
    assert.strictEqual(await sea.locator('.pcard.picked').count(), 2, '버튼을 눌러도 고른 것은 그대로');
    await sea.locator('.pcard input').nth(2).click();
    assert.strictEqual(await page.locator('.quick').count(), 0, '해제한 자리에는 뜨지 않음');
    await sea.locator('.pcard input').nth(1).click();
    // 아래쪽 막대는 내용의 가운데에 있다
    await sea.locator('.pcard input').nth(1).click();
    const mid = await page.evaluate(() => ['.wrap', '#actionbar'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return r.left + r.width / 2; }));
    assert.ok(Math.abs(mid[0] - mid[1]) < 12, `막대 위치 ${mid}`);
    await sea.locator('.pcard input').nth(1).click();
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
    assert.match(await page.locator('.modal .warnline').innerText(), /안의 파일 [23]개/);
    await settle(4200);
    await shot('10e-photos-shift-confirm');
    await page.click('.modal .btn:has-text("취소")');
    // 같은 방식으로 한꺼번에 해제
    await page.click('#actionbar button:has-text("선택 해제")');
    assert.deepStrictEqual(await picked(), []);
    assert.ok(!(await sea.locator('.pcard:has(.keep)').innerText()).includes('작게'), '화소가 많은 사진을 남길 사진으로 추천');
    await sea.locator('button:has-text("한 장만 남기기")').click();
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
    await page.click('.applist .seg button:has-text("전체")');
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
    await page.locator('.leftovers .cat-tools input').check();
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
    assert.deepStrictEqual(errors, []);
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
  }
}
Promise.all((process.env.UI_PART ? [process.env.UI_PART] : ['clean', 'more']).map(run)).catch((e) => { console.error(e); process.exit(1); });
