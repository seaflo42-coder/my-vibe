'use strict';
// 다시 검사: 어느 탭에서나 같은 자리에 있고, 눌러도 보던 탭에 머물고, 중단하면 지난 결과로 돌아온다.
// 못 본 것이 있으면(권한, 예전 버전으로 한 검사) 그 자리에서 까닭과 할 일을 알려 준다.
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { soundOn } = require('./tabs');

async function checkAgain({ launch, first, home, settle, watch, shot }) {
  let app = first; let page = await app.firstWindow(); let sound = soundOn(page);
  page.setDefaultTimeout(15000);
  const tab = async (n) => { await page.click(`.nav-item:has-text("${n}")`); await page.waitForFunction((x) => document.querySelector('.nav-item[aria-current="page"]').innerText.trim() === x, n); };
  const here = () => page.evaluate(() => document.querySelector('.nav-item[aria-current="page"]').innerText.trim());
  const done = () => page.waitForSelector('#scanBtn', { timeout: 60000 });
  const right = () => page.locator('#scanBtn').evaluate((b) => { const r = b.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.height)]; });

  // 1. 검사 결과를 쓰는 탭마다 있고, 어떤 창 크기에서도 같은 높이에서 잘리지 않는다
  for (const w of [900, 1040, 1160, 1700]) {
    await page.setViewportSize({ width: w, height: 800 });
    const spots = {};
    for (const n of ['저장공간', '중복 파일', '정리 추천', '파일 종류']) { await tab(n); assert.strictEqual(await page.locator('#scanBtn').innerText(), '다시 검사', n); spots[n] = await right(); await sound(`${n} ${w}`); if (w === 900) await shot(`30-again-${n}-900`, page); }
    assert.strictEqual(new Set(Object.values(spots).map(String)).size, 1, `${w}: 같은 높이 ${JSON.stringify(spots)}`);
  }
  await page.setViewportSize({ width: 1160, height: 800 });
  assert.strictEqual(await page.locator('#topNote').count(), 0, '알릴 것이 없으면 아무것도 띄우지 않는다');

  // 2. 고른 것이 있으면 먼저 묻고, 취소하면 그대로다
  await tab('정리 추천');
  await page.locator('.cat-head:has-text("설치 파일")').click(); await page.locator('.cat.open label.row:not(.head) .size').first().click();
  assert.match(await page.locator('.info b').first().innerText(), /^1개/);
  await page.click('#scanBtn'); await page.waitForSelector('.modal'); assert.ok((await page.locator('.modal').innerText()).includes('고른 1개의 선택이 풀려요')); await settle(300); await shot('31-again-ask', page);
  await page.keyboard.press('Escape'); await page.waitForSelector('.modal', { state: 'detached' });
  assert.match(await page.locator('.info b').first().innerText(), /^1개/, '취소하면 고른 것이 그대로');

  // 3. 검사하는 동안에도 그 탭에 있고, 중단하면 지난 결과와 펼친 묶음이 그대로 돌아온다
  const titles = () => page.locator('.cat-head .t').allInnerTexts(); const was = await titles();
  await page.click('#scanBtn'); await page.waitForSelector('.modal');
  await page.evaluate(() => { document.querySelector('.modal .btn.primary').click(); }); await page.waitForSelector('#stopBtn, #scanBtn');
  await done(); assert.strictEqual(await here(), '정리 추천'); assert.deepStrictEqual(await titles(), was); assert.ok(await page.locator('.cat.open:has-text("설치 파일")').count(), '펼쳐 둔 묶음은 그대로');
  const mid = await page.evaluate(() => { // 눌린 바로 그 순간의 화면을 보고 곧바로 중단한다 (시험용 폴더는 작아 금방 끝난다)
    document.querySelector('#scanBtn').click();
    const r = { tab: document.querySelector('.nav-item[aria-current="page"]').innerText.trim(), text: document.querySelector('#main').innerText, bar: !!document.querySelector('#progress .bar') };
    document.querySelector('#stopBtn').click(); return r;
  });
  assert.strictEqual(mid.tab, '정리 추천'); assert.ok(mid.text.includes('검사하는 중이에요') && mid.bar, '진행 상황이 그 탭에 보인다');
  await done(); assert.strictEqual(await here(), '정리 추천'); assert.deepStrictEqual(await titles(), was, '중단하면 지난 결과로 돌아온다');

  // 4. 파일 종류: 고른 확장자도 그대로
  await tab('파일 종류'); await page.click('.tchip[data-ext="psd"]'); await page.waitForSelector('.typelist label.row');
  await page.click('#scanBtn'); await page.waitForSelector('#scanBtn'); await page.waitForSelector('.tchip[data-ext="psd"][aria-pressed="true"]'); await page.waitForSelector('.typelist label.row');
  assert.strictEqual(await here(), '파일 종류');

  // 5. 예전 버전으로 한 검사, 휴지통을 못 본 검사: 저장된 결과를 고쳐 다시 연다
  const bin = path.join(home, '.Trash');
  const again = async (how) => {
    // 저장된 형식은 앱 안의 것과 시험을 돌리는 Node의 것이 다를 수 있어 앱 안에서 고친다
    await app.evaluate(async ({ app: a }, mode) => {
      const store = process.mainModule.require(`${a.getAppPath()}/src/core/store`); const ud = a.getPath('userData'); const s = await store.readBlob(ud, store.FILES.scan); const r = s.result;
      if (mode === 'old') r.rules = 1;
      else {
        r.categories = r.categories.filter((c) => c.id !== 'trash');
        r.categories.unshift({ id: 'trash', title: '휴지통', desc: '이미 버린 파일들이에요. 휴지통을 비워야 실제로 공간이 생겨요.', safety: 'safe', items: [], action: 'emptyTrash', total: 0, unknownSize: true });
      }
      await store.writeBlob(ud, store.FILES.scan, s);
    }, how);
    await app.close();
    app = await launch(); page = await app.firstWindow(); watch(page); page.setDefaultTimeout(15000); sound = soundOn(page); await page.setViewportSize({ width: 1160, height: 800 }); await done(); await tab('정리 추천');
  };
  await again('old');
  assert.ok((await page.locator('#topNote').innerText()).includes('새로 찾을 수 있는 항목이 생겼어요')); await settle(500); await sound('예전 버전'); await shot('32-again-old', page);
  await page.click('#topNote .btn'); await page.waitForSelector('#topNote', { state: 'detached' }); await done(); assert.strictEqual(await here(), '정리 추천');

  fs.chmodSync(bin, 0o000); // 맥이 막아 둔 것과 같은 상태
  await again('blind');
  assert.ok((await page.locator('#topNote').innerText()).includes('휴지통을 볼 권한이 없어요')); assert.strictEqual(await page.locator('#topNote .btn').innerText(), '권한 설정 열기');
  assert.ok((await page.locator('.cat[data-sec="trash"] .cat-head').innerText()).includes('권한 필요')); assert.ok(!(await page.locator('#main').innerText()).includes('확인 불가'));
  await settle(500); await sound('권한 없음'); await shot('33-again-blind', page);
  for (const m of ['columns', 'gallery']) { await page.click(`#viewSeg [data-mode="${m}"]`); await settle(300); assert.ok(await page.locator('#topNote').isVisible(), m); await sound(`권한 없음 ${m}`); await shot(`34-again-${m}`, page); }
  await page.click('#viewSeg [data-mode="list"]');
  await tab('저장공간'); assert.ok(await page.locator('#topNote').isVisible()); await settle(400); await sound('권한 없음 저장공간'); await shot('35-again-home', page); await tab('정리 추천');
  // 권한을 켜고 돌아오면 말이 바뀌고, 다시 검사하면 사라진다
  fs.chmodSync(bin, 0o700);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForSelector('#topNote:has-text("이제 권한이 켜졌어요")'); assert.ok((await page.locator('.cat[data-sec="trash"] .cat-head').innerText()).includes('다시 검사 필요')); await shot('36-again-open', page);
  await page.click('#topNote .btn'); await page.waitForSelector('#topNote', { state: 'detached' }); await done(); assert.strictEqual(await here(), '정리 추천');
  return app;
}
module.exports = { checkAgain };
