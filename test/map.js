'use strict';
// 전체 지도: 재기 → 종류별 크기 → 안으로 들어가기 → 폴더 화면에서 지우기 → 껐다 켜기 → 늘어난 곳
// 가짜 맥(MALKKEUM_ROOT)을 최상위로 삼으므로 진짜 디스크는 재지 않는다.
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { soundOn } = require('./tabs');

const MB = 1e6;
/** 맥의 최상위 폴더들을 흉내 낸다 */
function makeRoot(home) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'malkkeum-root-')));
  const put = (p, mb) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, Buffer.alloc(mb * MB, 1)); };
  put(path.join(root, 'Applications/영상 편집기.app/Contents/MacOS/x'), 9);
  put(path.join(root, 'Library/Audio/loops.caf'), 5);
  put(path.join(root, 'Users/other/files.bin'), 6);
  put(path.join(home, 'Downloads/촬영 원본/a 장면.mov'), 14); put(path.join(home, 'Downloads/촬영 원본/b 장면.mov'), 8); put(path.join(home, 'Downloads/촬영 원본/메모.txt'), 1);
  put(path.join(home, 'Library/Containers/com.kakao.KakaoTalkMac/Data/chat.db'), 12);
  put(path.join(home, 'Library/Developer/Xcode/DerivedData/build.bin'), 7);
  put(path.join(home, '.secret/x.bin'), 5);
  return root;
}
const bytes = (t) => { const m = /([\d.,]+)\s*(KB|MB|GB)/.exec(t || ''); return m ? parseFloat(m[1].replace(/,/g, '')) * { KB: 1e3, MB: 1e6, GB: 1e9 }[m[2]] : null; };

async function checkMap(o) {
  let app = o.first; let page = await app.firstWindow(); let sound = soundOn(page);
  page.setDefaultTimeout(15000);
  const { launch, home, shot, settle, watch } = o;
  const rows = () => page.locator('.maplist .mrow').evaluateAll((els) => els.map((e) => ({ name: (e.querySelector('.mname') || e.querySelector('.t')).textContent, size: e.querySelector('.v b').textContent, pct: e.querySelector('.v span').textContent, into: !!e.querySelector('.mhit') })));
  const size = async (name) => bytes(((await rows()).find((r) => r.name === name) || {}).size);
  const enter = async (name) => { await page.locator('.maplist .mrow').filter({ has: page.locator('.mname', { hasText: new RegExp(`^${name}$`) }) }).locator('.mhit').click(); await page.waitForFunction((n) => [...document.querySelectorAll('.crumbs button')].pop().textContent === n, name); };
  const crumb = () => page.locator('.crumbs button').allInnerTexts();
  const measured = () => page.waitForSelector('.treemap.big', { timeout: 30000 });

  // 저장공간 화면에서 들어가는 길이 있고, 처음에는 재기 버튼 하나만 있다
  await page.click('#toMap');
  await page.waitForSelector('#mapStart');
  assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '전체 지도');
  assert.strictEqual(await page.locator('#main .btn.primary').count(), 1); await sound('재기 전');
  await page.click('#mapStart'); await measured(); await settle(400);

  // 1. 종류마다 나눠 보여주고, 볼 수 없는 공간까지 더하면 사용 중인 용량과 같다
  const top = await rows();
  for (const n of ['내 파일', '앱이 저장한 자료', '개발 도구', '앱', '다른 사용자 · 공용', '숨김 폴더', '시스템']) assert.ok(top.some((r) => r.name === n), `${n} 이 있어야 함: ${top.map((r) => r.name)}`);
  assert.ok(await size('앱') >= 9 * MB && await size('앱') < 20 * MB, '앱 크기'); assert.ok(await size('다른 사용자 · 공용') >= 6 * MB);
  const kinds = await page.evaluate(() => window.api.mapLoad()); const sum = kinds.kinds.reduce((n, k) => n + k.s, 0);
  assert.ok(Math.abs(sum - kinds.used) < 60 * MB, `나눈 것의 합 ${sum} 과 사용량 ${kinds.used}`);
  assert.strictEqual(await page.locator('#spots').count(), 0, '처음에는 견줄 기록이 없다'); assert.ok((await page.locator('.foot').last().innerText()).includes('다음에 다시 재면'));
  await sound('종류별'); await shot('20-map');

  // 1-1. 지도를 잰 뒤에 지워진 앱: 그림을 만들 수 없어도 앱이 꺼지지 않는다 (맥에서 통째로 꺼진 적이 있다)
  const gone = path.join(o.root, 'Applications/영상 편집기.app'); fs.renameSync(gone, `${gone}.치움`);
  await enter('앱'); await settle(600); await shot('20b-map-apps');
  for (const px of [32, 72, 128, 160, 320, 1280]) { const u = await page.evaluate(([p, n]) => window.api.thumb(p, n), [gone, px]); assert.ok(u === null || u.startsWith('data:image/'), `${px}`); }
  assert.ok(await page.locator('.maplist .mrow').count() > 0, '앱이 살아 있음');
  fs.renameSync(`${gone}.치움`, gone); await page.click('.crumbs button >> nth=0'); await page.waitForFunction(() => document.querySelectorAll('.crumbs button').length === 1);

  // 2. 정렬은 짝이 있고, 고르면 정말 그 순서가 된다
  await page.click('[data-menu="sort"]'); await page.waitForSelector('.menu');
  const menu = (await page.locator('.menu .mlabel').allInnerTexts()).map((x) => x.trim());
  for (const [a, b] of [['크기 큰 순', '크기 작은 순'], ['이름 가나다순', '이름 역순'], ['파일 많은 순', '파일 적은 순']]) assert.ok(menu.includes(a) && menu.includes(b), `${a} · ${b}`);
  await page.locator('.menu button', { hasText: '크기 작은 순' }).click(); await settle(100);
  const up = (await rows()).map((r) => bytes(r.size)); assert.ok(up.every((x, i) => !i || x >= up[i - 1]), `작은 순: ${up}`);
  await page.click('[data-menu="sort"]'); await page.locator('.menu button', { hasText: '크기 큰 순' }).click(); await settle(100);
  const down = (await rows()).map((r) => bytes(r.size)); assert.ok(down.every((x, i) => !i || x <= down[i - 1]), `큰 순: ${down}`);

  // 3. 안으로 들어가고, 길을 눌러 나온다. 버튼은 어느 자리에서나 같은 위치
  const place = () => page.evaluate(() => ['#mapUp', '.p-open', '.p-find', '[data-menu="sort"]'].map((q) => Math.round(document.querySelector(`#cmdbar ${q}`).getBoundingClientRect().left)));
  const spot = await place();
  assert.ok(await page.locator('#cmdbar .p-open').isDisabled(), '맥 전체에서는 폴더 열어 보기를 쓸 수 없음');
  await enter('앱이 저장한 자료'); assert.ok(await page.locator('#mapHint').isVisible()); assert.deepStrictEqual(await place(), spot, '버튼 자리');
  await enter('앱마다 따로 두는 자료'); assert.deepStrictEqual(await crumb(), ['이 맥 전체', '앱이 저장한 자료', '앱마다 따로 두는 자료']); assert.deepStrictEqual(await place(), spot, '버튼 자리');
  assert.ok((await page.locator('.maplist').innerText()).includes('com.kakao.KakaoTalkMac'));
  await page.keyboard.press('Backspace'); await page.waitForFunction(() => document.querySelectorAll('.crumbs button').length === 2);
  await page.click('.crumbs button >> nth=0'); await page.waitForFunction(() => document.querySelectorAll('.crumbs button').length === 1);
  await enter('내 파일'); await enter('다운로드'); await enter('촬영 원본'); await sound('폴더 안'); await shot('21-map-inside');
  assert.deepStrictEqual((await rows()).map((r) => r.name).slice(0, 2), ['a 장면.mov', 'b 장면.mov']);

  // 4. 그 자리에서 폴더를 열어 파일을 지우면, 지도에 그대로 머물고 크기가 준다. 휴지통은 그만큼 늘어난다
  const before = await size('a 장면.mov'); assert.ok(before >= 14 * MB);
  await page.click('#cmdbar .p-open'); await page.waitForSelector('.sheet .row:has-text("a 장면.mov")');
  await page.click('.sheet .row:has-text("a 장면.mov")'); await page.click('#folderPickBtn');
  await page.click('.modal .btn.primary');
  await page.waitForFunction(() => ![...document.querySelectorAll('.sheet .row')].some((r) => r.textContent.includes('a 장면.mov')), null, { timeout: 30000 });
  assert.ok(!fs.existsSync(path.join(home, 'Downloads/촬영 원본/a 장면.mov')));
  await page.keyboard.press('Escape'); await page.waitForSelector('.sheet', { state: 'detached' });
  assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '전체 지도', '지운 뒤에도 전체 지도에 머묾');
  assert.deepStrictEqual(await crumb(), ['이 맥 전체', '내 파일', '다운로드', '촬영 원본'], '보던 자리에 머묾');
  assert.strictEqual(await size('a 장면.mov'), null); await page.click('.crumbs button >> nth=0');
  await page.waitForFunction(() => document.querySelectorAll('.crumbs button').length === 1);
  assert.ok(await size('휴지통') >= 14 * MB, '휴지통에 있는 동안은 공간을 차지한다');

  // 5. 검색은 어디에 있든 맥 전체에서
  await enter('시스템'); await page.click('#searchBtn'); await page.fill('#searchInput', '장면'); await page.waitForSelector('.maplist .mrow:has-text("b 장면.mov")');
  assert.ok((await page.locator('.maplist .mrow').first().innerText()).includes('내 파일 › 다운로드 › 촬영 원본')); await sound('검색');
  await page.fill('#searchInput', '없는이름'); await page.waitForSelector('.empty:has-text("찾는 항목이 없어요")'); await page.click('.empty .btn');
  await page.click('.crumbs button >> nth=0');
  for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: w < 1000 ? 640 : 900 }); await settle(300); await sound(`너비 ${w}`); await enter('내 파일'); await sound(`너비 ${w} 안쪽`); await shot(`22-map-${w}`); await page.click('.crumbs button >> nth=0'); }

  // 6. 껐다 켜면 지난번에 잰 지도가 바로 나온다. 다시 재면 그 사이 늘어난 곳을 짚어 준다
  await new Promise((ok) => setTimeout(ok, 1800)); // 저장이 끝나기를 기다린다
  // 기록을 일주일 전 것으로 바꾼다. 저장 형식이 앱의 엔진에 맞춰져 있어 앱 안에서 고친다
  const kept = await app.evaluate(async ({ app: a }) => {
    const { createRequire } = process.getBuiltinModule('module'); const st = createRequire(a.getAppPath() + '/src/main/main.js')('../core/store'); const dir = a.getPath('userData');
    const past = await st.readBlob(dir, 'disk-history.bin'); for (const x of past) x.at -= 7 * 864e5;
    await st.writeBlob(dir, 'disk-history.bin', past); return past.length;
  });
  assert.strictEqual(kept, 1); await app.close();
  fs.mkdirSync(path.join(home, 'Movies/새 작업'), { recursive: true }); fs.writeFileSync(path.join(home, 'Movies/새 작업/렌더.mov'), Buffer.alloc(130 * MB, 1));
  app = await launch(); page = await app.firstWindow(); watch(page); sound = soundOn(page); page.setDefaultTimeout(15000);
  await page.click('.nav-item:has-text("전체 지도")'); await measured();
  assert.strictEqual(await size('a 장면.mov'), null);
  await page.click('#mapStart'); await page.waitForSelector('.spot', { timeout: 30000 });
  const spots = await page.locator('.spot').allInnerTexts();
  assert.ok(spots[0].includes('새 작업') || spots[0].includes('렌더.mov'), `늘어난 곳: ${spots}`); assert.ok(/\+13\d(\.\d)?MB/.test(spots[0]), spots[0]);
  assert.ok((await page.locator('#cmdbar').count()) && (await page.locator('[data-menu="cmpAt"]').innerText()).includes('과 비교')); await sound('늘어난 곳'); await shot('23-map-grew', page);
  await page.click('.spot >> nth=0'); await page.waitForFunction(() => [...document.querySelectorAll('.crumbs button')].some((b) => b.textContent === '새 작업'));
  return app;
}
module.exports = { checkMap, makeRoot };
