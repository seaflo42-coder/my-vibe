'use strict';
// 다른 디스크로 옮기기: 디스크 고르기 → 복사 → 확인 → 원본은 휴지통. 모든 자리에서 같은 창을 쓴다.
// 가짜 디스크(MALKKEUM_VOLUMES 안의 폴더)로 옮기므로 진짜 외장 디스크는 건드리지 않는다.
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { soundOn } = require('./tabs');

const REPORTS = ['Desktop/report copy.bin', 'Documents/report.bin', 'Documents/sub/report (2).bin'];
const FOLDER = '말끔에서 옮긴 파일';
function makeDisks() {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'malkkeum-vol-')));
  for (const d of ['T7', '사진 백업']) fs.mkdirSync(path.join(top, d));
  return top;
}
async function checkMove({ app, home, vols, shot, settle }) {
  const page = await app.firstWindow(); const sound = soundOn(page); page.setDefaultTimeout(15000);
  const goTab = (n) => page.click(`.nav-item:has-text("${n}")`);
  const dialog = '#moveOut .modal';
  const picked = () => page.locator('.mvdisk[aria-checked="true"] .t').allInnerTexts();
  const on = (...p) => path.join(vols, ...p);

  // 1. 버튼은 고를 때만 켜지고, 고르기 줄이 있는 모든 탭에서 휴지통 버튼 바로 왼쪽에 있다
  const spots = [];
  for (const t of ['중복 파일', '정리 추천', '파일 종류']) {
    await goTab(t); await page.waitForSelector('#moveBtn'); assert.ok(await page.locator('#moveBtn').isDisabled(), t);
    spots.push(await page.evaluate(() => { const a = document.querySelector('#moveBtn').getBoundingClientRect(); const b = document.querySelector('#trashBtn').getBoundingClientRect(); return [Math.round(a.left), Math.round(a.top), Math.round(b.left - a.right)]; }));
  }
  assert.ok(spots.every((s) => s[0] === spots[0][0] && s[1] === spots[0][1] && s[2] > 0 && s[2] < 12), `버튼 자리: ${JSON.stringify(spots)}`);

  // 2. 파일 종류에서 동영상을 골라 옮긴다. 그만두면 아무 일도 없고, 고른 것도 그대로다
  await page.click('.tchip[data-ext="mp4"]'); await page.waitForSelector('.typelist label.row:has-text("clip.mp4")');
  const src = path.join(home, 'Movies/clip.mp4'); const bytes = fs.readFileSync(src);
  await page.click('.typelist label.row:has-text("clip.mp4") .size'); await sound('고른 뒤'); await shot('30-move-row');
  await page.click('#moveBtn'); await page.waitForSelector('.mvdisk');
  assert.strictEqual(await page.locator('.mvdisk').count(), 2); assert.deepStrictEqual(await picked(), []); assert.ok(await page.locator('#move-go').isDisabled(), '디스크를 고르기 전');
  await sound('디스크 고르기');
  await page.keyboard.press('Escape'); await page.waitForSelector(dialog, { state: 'detached' }); assert.ok(fs.existsSync(src)); assert.ok(!(await page.locator('#moveBtn').isDisabled()), '취소해도 고른 것은 그대로');
  await page.click('#moveBtn'); await page.click('.mvdisk:has-text("T7")'); assert.deepStrictEqual(await picked(), ['T7']); await settle(300); await shot('31-move-pick');
  await page.click('#move-go'); await page.waitForSelector('.modal:has-text("T7에 옮겼어요")', { timeout: 30000 }); await settle(300); await sound('옮긴 뒤'); await shot('32-move-done');
  assert.ok(fs.readFileSync(on('T7', FOLDER, 'Movies/clip.mp4')).equals(bytes), '복사본이 같다'); assert.ok(!fs.existsSync(src), '원본은 휴지통으로');
  assert.deepStrictEqual(fs.readdirSync(on('T7', FOLDER)), ['Movies'], '임시 폴더가 남지 않음');
  await page.click('.modal .btn:has-text("닫기")');
  assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '파일 종류', '보던 탭에 머묾'); assert.ok(await page.locator('#moveBtn').isDisabled());
  assert.strictEqual(await page.locator('.typelist label.row:has-text("clip.mp4")').count(), 0, '목록에서 빠짐');

  // 3. 중복 파일: 두 사본을 모두 골라도 하나는 남긴다 (삭제와 같은 규칙)
  await goTab('중복 파일'); const group = page.locator('.group').first(); const boxes = group.locator('.row input'); const both = await boxes.evaluateAll((e) => e.map((x) => x.dataset.key));
  for (let i = 0; i < both.length; i++) await boxes.nth(i).click();
  await page.click('#moveBtn'); await page.waitForSelector('.mvdisk'); assert.ok(both.length > 2);
  await page.click('.mvdisk:has-text("사진 백업")'); await page.click('#move-go'); await page.waitForSelector('.modal:has-text("옮겼어요")', { timeout: 30000 }); await page.click('.modal .btn:has-text("닫기")');
  const left = REPORTS.filter((p) => fs.existsSync(path.join(home, p))); assert.strictEqual(left.length, 1, `사본 하나는 남는다: ${left} / ${both}`);
  assert.strictEqual(REPORTS.filter((p) => fs.existsSync(on('사진 백업', FOLDER, p))).length, 2, '나머지 둘은 옮겨졌다');

  // 3-1. 옮기는 동안에도 앱이 계속 쓰는 폴더: 새로 생긴 파일이 복사되지 않은 채 사라지지 않게, 원본을 그대로 둔다
  const busy = path.join(home, 'Library/Caches/com.example.app'); await goTab('정리 추천');
  if (!(await page.locator('.cat[data-sec="caches"].open').count())) await page.click('.cat[data-sec="caches"] .cat-head');
  await page.locator(`.row input[data-key$="${busy}"]`).click(); await page.click('#moveBtn'); await page.click('.mvdisk:has-text("T7")');
  let n = 0; const writer = setInterval(() => fs.writeFileSync(path.join(busy, `새 자료 ${n++}`), 'x'), 3);
  await page.click('#move-go'); await page.waitForSelector('.modal:has-text("내용이 바뀌")', { timeout: 30000 }); clearInterval(writer); await settle(300); await shot('32-move-busy');
  assert.ok(fs.readdirSync(busy).length > n, '원본은 하나도 사라지지 않았다'); await page.keyboard.press('Escape'); await page.waitForSelector(dialog, { state: 'detached' });
  await page.locator(`.row input[data-key$="${busy}"]`).setChecked(false);

  // 4. 폴더 화면: 폴더를 통째로 옮기면 모양 그대로 옮겨지고, 창은 닫혀 보던 탭으로 돌아온다
  await goTab('파일 종류'); await page.click('.tchip[data-ext="mp4"]').catch(() => {});
  if (!(await page.locator('.typelist label.row:has-text("logo.ai")').count())) await page.click('.tchip[data-ext="ai"]');
  const ai = page.locator('.typelist label.row', { hasText: 'logo.ai' }); await ai.scrollIntoViewIfNeeded(); await ai.hover(); await ai.locator('[aria-label^="말끔에서"]').click(); await page.waitForSelector('.sheet');
  assert.ok(await page.locator('#folderMoveBtn').isDisabled()); await sound('폴더 화면'); await shot('33-move-folder');
  const inside = fs.readdirSync(path.join(home, 'Documents/design')).sort();
  await page.waitForFunction(() => !document.querySelector('#folderMoveAllBtn').disabled); await page.click('#folderMoveAllBtn'); await page.click('.mvdisk:has-text("T7")'); await page.click('#move-go');
  await page.waitForSelector('.modal:has-text("T7에 옮겼어요")', { timeout: 30000 }); assert.deepStrictEqual(fs.readdirSync(on('T7', FOLDER, 'Documents/design')).sort(), inside); assert.ok(!fs.existsSync(path.join(home, 'Documents/design')));
  await page.click('.modal .btn:has-text("닫기")'); await page.waitForSelector('.sheet', { state: 'detached' });
  assert.strictEqual(await page.locator('.nav-item[aria-current="page"]').innerText(), '파일 종류');

  // 5. 디스크를 뺐을 때와, 옮기는 중의 화면 · 중단
  await goTab('중복 파일'); await page.locator('.group .row input').first().click();
  await app.evaluate(({ ipcMain, BrowserWindow }) => {
    const send = (p) => BrowserWindow.getAllWindows()[0].webContents.send('move:progress', p); let stop;
    ipcMain.removeHandler('move:start'); ipcMain.removeHandler('move:cancel');
    ipcMain.handle('move:start', () => new Promise((ok) => { stop = () => ok({ trash: { trashed: [], failed: [], freed: 0 }, stopped: true, done: [], failed: [], size: 0, disk: 'T7' }); send({ step: 'copy', name: '아주 긴 이름의 결혼식 촬영 원본 영상 파일 2024년 가을 최종 진짜 최종본 (수정 3).mov', i: 2, n: 5, total: 100, part: 0.42 }); }));
    ipcMain.handle('move:cancel', () => stop());
  });
  await page.click('#moveBtn'); await page.click('.mvdisk:has-text("T7")'); await page.click('#move-go'); await page.waitForSelector('.mvnum:has-text("42%")'); await settle(400); await sound('옮기는 중'); await shot('34-move-run');
  await page.keyboard.press('Escape'); assert.ok(await page.locator('#move-stop').count(), '옮기는 중에는 Esc로 닫히지 않음');
  await page.click('#move-stop'); await page.waitForSelector('.modal:has-text("옮기기를 중단했어요")'); await page.click('.modal .btn.primary');
  fs.rmSync(vols, { recursive: true, force: true });
  await page.click('#moveBtn'); await page.waitForSelector('.modal:has-text("연결된 외장 디스크가 없어요")'); await sound('디스크 없음'); await shot('35-move-none');
  fs.mkdirSync(on('새 디스크'), { recursive: true }); await page.click('#move-again'); await page.waitForSelector('.mvdisk:has-text("새 디스크")'); assert.deepStrictEqual(await picked(), ['새 디스크'], '하나뿐이면 미리 골라 둠'); await page.click('#move-close');
  await page.setViewportSize({ width: 900, height: 640 }); await settle(300);
  // 고른 개수 표시가 가장 길 때도 버튼이 줄 밖으로 밀리지 않는다
  await goTab('중복 파일'); const over = await page.evaluate(() => { const i = document.querySelector('#cmdbar .cmdrow.pick .info'); i.innerHTML = '<b>12,345개 선택</b><span>실제 확보 약 123.4GB</span><span class="away">이 목록 밖 1,234개</span>'; const row = i.closest('.cmdrow').getBoundingClientRect(); return Math.round(document.querySelector('#trashBtn').getBoundingClientRect().right - row.right); });
  assert.ok(over <= 0, `버튼이 ${over}px 밀려남`); await shot('38-move-900-long'); await goTab('앱');
  for (const t of ['중복 파일', '정리 추천', '파일 종류', '사진']) { await goTab(t); await settle(150); await sound(`좁은 창 ${t}`); await shot(`36-move-900-${t}`); }
  await goTab('파일 종류'); if (!(await page.locator('.typelist label.row:has-text("big.mov")').count())) await page.click('.tchip[data-ext="mov"]');
  const mov = page.locator('.typelist label.row', { hasText: 'big.mov' }); await mov.hover(); await mov.locator('[aria-label^="말끔에서"]').click(); await page.waitForSelector('.sheet .row'); await settle(500); await sound('좁은 창 폴더 화면'); await shot('37-move-900-folder');
}
module.exports = { checkMove, makeDisks };
