'use strict';
// 메뉴 막대에서 지켜보기: 켜기 → 모자라면 알림 → 창을 닫아도 남아 있기 → 다시 열기 → 끄기
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { soundOn } = require('./tabs');

const space = (file, gb) => fs.writeFileSync(file, JSON.stringify({ free: gb * 1e9, total: 926e9 }));
async function checkWatch({ launch, first, home, file, feed, shot, settle, watch }) {
  let app = first; let page = await app.firstWindow(); let sound = soundOn(page); page.setDefaultTimeout(15000);
  const state = () => page.evaluate(() => window.api.watchState());
  const until = async (f, what) => { for (let i = 0; i < 60; i++) { const s = await state(); if (f(s)) return s; await new Promise((ok) => setTimeout(ok, 100)); } throw new Error(`${what}: ${JSON.stringify(await state())}`); };
  const press = (id, t) => page.click(`#${id} button:has-text("${t}")`);
  const windows = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.isVisible()).length);

  // 1. 처음에는 꺼져 있고, 켜면 기준을 고를 수 있다
  await page.waitForSelector('#watchBox'); assert.deepStrictEqual([(await state()).on, (await state()).shown], [false, false]); assert.strictEqual(await page.locator('#watchAt').count(), 0);
  await press('watchOn', '켜기'); await page.waitForSelector('#watchAt'); let s = await until((x) => x.shown && x.title === '58GB', '메뉴 막대에 남은 공간');
  assert.ok(s.notes[0].includes('지켜보기를 켰어요')); assert.strictEqual(await page.locator('#watchAt [aria-pressed="true"]').innerText(), '20GB');
  await page.locator('#watchBox').scrollIntoViewIfNeeded(); await page.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight; }); await settle(400); await sound('지켜보기'); await shot('40-watch', page);

  if (process.platform === 'darwin') { // 서명하지 않은 앱을 맥이 어떻게 다루는지 기록해 둔다
    await press('watchLogin', '켜기'); await new Promise((ok) => setTimeout(ok, 1500)); const m = await state(); console.log(`맥에서 지켜보기: 알림 막힘 ${m.blocked}, 자동 시작 ${m.login}, 자동 시작을 받아 주지 않음 ${m.loginStuck}`);
    await sound('맥의 설정'); await shot('42-watch-mac', page); await page.evaluate(() => window.api.watchChange({ login: false }));
  }
  // 2. 기준보다 적어지면 한 번 알린다. 그 자리에 머무는 동안은 되풀이하지 않는다
  space(file, 18); s = await until((x) => x.low, '부족'); assert.strictEqual(s.title, '18GB 부족'); await new Promise((ok) => setTimeout(ok, 900)); s = await state();
  assert.deepStrictEqual(s.notes.slice(1).map((x) => x.split('예요')[0]), ['남은 공간이 18GB'], '한 번만 알림');
  await press('watchAt', '10GB'); s = await until((x) => !x.low, '기준을 낮추면 부족이 아니다'); assert.strictEqual(s.title, '18GB');

  // 2-1. 켜 둔 동안 새 버전이 나오면 다시 켜지 않아도 화면과 메뉴에 나온다. 그만 알리기를 누른 버전은 나오지 않는다
  assert.ok(!s.menu.some((x) => x.includes('새 버전')), `그만 알린 버전: ${s.menu}`); feed.version = 'v99.2.0';
  await page.waitForSelector('#updateBanner:has-text("99.2.0")'); s = await until((x) => x.menu.includes('새 버전 99.2.0 내려받기'), '메뉴의 새 버전'); assert.ok(!s.notes.some((x) => x.includes('새 버전')), '창이 열려 있으면 화면으로만 알린다');
  await sound('새 버전 알림'); await page.click('#updateBanner .ibtn'); await until((x) => !x.menu.some((y) => y.includes('새 버전')), '그만 알리면 메뉴에서도 사라진다');

  // 3. 창을 닫아도 앱은 남아 있고, 다시 열면 지난 검사 결과까지 그대로다
  await page.click('#scanBtn'); await page.waitForSelector('.summary', { timeout: 60000 }); await new Promise((ok) => setTimeout(ok, 1200));
  await page.close(); await new Promise((ok) => setTimeout(ok, 500)); assert.strictEqual(await windows(), 0); feed.version = 'v99.3.0'; await new Promise((ok) => setTimeout(ok, 1300)); assert.strictEqual(await app.evaluate(({ app: a }) => a.isReady()), true, '창을 닫아도 꺼지지 않음');
  const next = app.waitForEvent('window'); await app.evaluate(({ app: a }) => { a.emit('activate'); }); page = await next; watch(page); page.setDefaultTimeout(15000); sound = soundOn(page);
  await page.waitForSelector('.summary', { timeout: 30000 }); s = await state(); assert.deepStrictEqual([s.on, s.at, s.shown], [true, 10, true]);
  assert.strictEqual(s.notes.filter((x) => x.includes('말끔 새 버전 99.3.0')).length, 1, `창이 없을 때는 알림으로 한 번: ${s.notes}`); assert.ok(s.menu.includes('새 버전 99.3.0 내려받기')); await page.waitForSelector('#updateBanner:has-text("99.3.0")');
  await page.click('.nav-item:has-text("정리 추천")'); await page.waitForSelector('#trashBtn'); await page.click('.nav-item:has-text("저장공간")');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('app:go', 'reco')); await page.waitForFunction(() => document.querySelector('.nav-item[aria-current="page"]').textContent.includes('정리 추천'));

  // 4. 껐다 켜도 설정이 남고, 끄면 메뉴 막대에서 사라진다
  await app.close(); const saved = JSON.parse(fs.readFileSync(path.join(home, '.appdata/settings.json'), 'utf8')); assert.deepStrictEqual([saved.watch.on, saved.watch.at], [true, 10]);
  app = await launch(); page = await app.firstWindow(); watch(page); page.setDefaultTimeout(15000); sound = soundOn(page); await page.setViewportSize({ width: 900, height: 640 });
  await page.waitForSelector('#watchAt'); await until((x) => x.shown, '다시 켜도 지켜봄'); await page.evaluate(() => { const m = document.getElementById('main'); m.scrollTop = m.scrollHeight; }); await settle(300); await sound('좁은 창'); await shot('41-watch-900', page);
  await press('watchOn', '끄기'); await page.waitForFunction(() => !document.querySelector('#watchAt')); await until((x) => !x.shown && !x.on, '끄면 사라짐');
  return app;
}
module.exports = { checkWatch, space };
