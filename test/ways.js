'use strict';
// 막혀 있던 큰 항목: 개발 도구 · 어도비 · 오래된 프로젝트 부품을 추천에서 지우고, 앱에서 직접 비워야 하는 것은 전체 지도에서 순서를 안내한다
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { soundOn } = require('./tabs');

const MB = 1e6;
function addApps(home) {
  const put = (p, mb) => { const f = path.join(home, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.alloc(mb * MB, 1)); };
  put('Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw', 34); put('.ollama/models/blobs/sha256-1', 26); put('Library/Application Support/Claude/vm_bundles/claudevm.bundle/rootfs.img', 20); put('Library/Messages/Attachments/a.mov', 9); put('Library/Developer/CoreSimulator/Devices/A/disk.bin', 15); put('.cache/huggingface/hub/m.bin', 7); put('.Trash/버린 것.bin', 12);
}

async function checkWays({ app, page, home, shot, settle }) {
  const sound = soundOn(page); page.setDefaultTimeout(15000);
  const sec = (id) => page.locator(`.cat[data-sec="${id}"]`); const names = (id) => sec(id).locator('.row .name').allInnerTexts();
  const open = async (id) => { if (!(await sec(id).locator('.row').count())) await sec(id).locator('.cat-head').click(); await sec(id).locator('.row').first().waitFor(); };

  // 1. 정리 추천: 새 묶음 셋. 개발 도구와 어도비는 안전, 오래된 프로젝트는 확인이 필요하다
  await page.click('.nav-item:has-text("정리 추천")'); await sec('dev').waitFor();
  await open('dev'); assert.deepStrictEqual(await names('dev'), ['Xcode · 빌드 결과', 'npm · 내려받은 자료', 'Python(uv) · 내려받은 자료', 'Gradle · 내려받은 자료']); await sound('개발 도구'); await shot('40-dev');
  await open('parts'); const parts = await names('parts'); assert.strictEqual(parts.length, 6); assert.ok(parts.includes('모노 › web · 내려받은 부품 (node_modules)'), parts.join(' / ')); await sec('parts').scrollIntoViewIfNeeded(); await sound('오래된 프로젝트'); await shot('41-parts');
  const note = page.locator('#toWays'); await note.scrollIntoViewIfNeeded(); assert.ok(await note.isVisible()); await sound('전체 지도로 가는 줄');

  // 2. 어도비 임시 파일을 지우면 휴지통으로 가고, 빈 폴더는 제자리에 남는다. 직접 만든 템플릿은 그대로다
  const common = path.join(home, 'Library/Application Support/Adobe/Common');
  await open('adobe'); assert.strictEqual((await names('adobe')).length, 2);
  for (const r of await sec('adobe').locator('.row').all()) await r.click();
  await page.locator('#cmdbar .btn:has-text("휴지통으로")').first().click(); await page.click('.modal .btn.primary, .modal .btn.danger'); await sec('adobe').waitFor({ state: 'detached', timeout: 30000 });
  assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '정리 추천', '지운 뒤에도 그 화면에 머묾');
  assert.deepStrictEqual(fs.readdirSync(path.join(common, 'Media Cache Files')), []); assert.deepStrictEqual(fs.readdirSync(path.join(common, 'Media Cache')), []); assert.ok(fs.existsSync(path.join(common, 'Motion Graphics Templates/내 템플릿.mogrt')));

  // 3. 전체 지도: 줄일 수 있는 곳이 큰 것부터 나온다. 시험용 파일은 작으므로 기준을 낮춘다
  await page.evaluate(() => { window.WAYS.LEAST = 5e6; });
  await page.click('.nav-item:has-text("전체 지도")'); await page.click('#mapStart'); await page.waitForSelector('#ways', { timeout: 30000 }); await settle(500);
  const ids = () => page.locator('.way').evaluateAll((els) => els.map((e) => e.dataset.way));
  assert.deepStrictEqual(await ids(), ['reco', 'trash', 'docker', 'ollama']); await sound('줄일 수 있는 곳'); await shot('42-ways');
  await page.click('#waysMore'); const all = await ids(); assert.deepStrictEqual(all, ['reco', 'trash', 'docker', 'ollama', 'claude', 'simulator', 'kakao', 'messages', 'huggingface']); await sound('모두 펼침');

  // 4. 누르면 비우는 순서가 나온다. 닫으면 보던 자리에 그대로 있다
  await page.click('.way[data-way="docker"]'); await page.waitForSelector('.modal .steps'); await settle(300); await sound('도커 안내'); await shot('43-way-docker');
  assert.ok((await page.locator('.modal').innerText()).includes('데이터베이스까지 모두 사라져요')); await page.keyboard.press('Escape'); await page.waitForSelector('.modal', { state: 'detached' }); assert.ok(await page.locator('#ways').isVisible());
  // 명령은 눌러서 복사한다
  await page.click('.way[data-way="ollama"]'); await page.waitForSelector('.cmdcopy'); await settle(300); await sound('명령이 든 안내'); await shot('44-way-ollama');
  await page.locator('.cmdcopy').nth(1).click(); await page.waitForSelector('.toast:has-text("복사")'); assert.strictEqual(await app.evaluate(({ clipboard }) => clipboard.readText()), 'ollama rm ');
  await page.click('.modal .btn:has-text("닫기")');

  // 5. 그 폴더 안으로 들어가도 같은 안내가 있다
  const into = async (n) => { await page.locator('.maplist .mrow').filter({ has: page.locator('.mname', { hasText: n }) }).first().locator('.mhit').click(); await page.waitForFunction((x) => new RegExp(x).test([...document.querySelectorAll('.crumbs button')].pop().textContent), n.source); };
  await into(/^개발 도구$/); await into(/^앱마다 따로 두는 자료$/); await into(/^Docker$/); assert.ok((await page.locator('#mapHint').innerText()).includes('Docker에서 직접 비워야 해요')); assert.strictEqual(await page.locator('#mapHint').count(), 1); await sound('도커 안쪽'); await shot('45-way-inside');
  await page.click('#mapHint .btn'); await page.waitForSelector('.modal .steps'); await page.keyboard.press('Escape');

  // 6. 첫 줄을 누르면 정리 추천으로, 추천의 안내 줄을 누르면 다시 전체 지도로
  await page.click('.crumbs button >> nth=0'); await page.click('.way[data-way="reco"]'); await sec('dev').waitFor(); await page.click('#toWays .btn'); await page.waitForSelector('#ways');
  for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: w < 1000 ? 640 : 900 }); await settle(300); await sound(`너비 ${w}`); await page.click('.way[data-way="docker"]'); await page.waitForSelector('.modal .steps'); await sound(`너비 ${w} 안내`); await shot(`46-ways-${w}`); await page.keyboard.press('Escape'); await page.waitForSelector('.modal', { state: 'detached' }); }
}
module.exports = { checkWays, addApps };
