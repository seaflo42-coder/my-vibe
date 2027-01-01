'use strict';
// 모든 탭이 같은 약속을 지키는지 하나씩 직접 눌러 확인한다.
//   1. 정렬: 큰 순이 있으면 작은 순도 있고, 고르면 정말 그 순서가 된다
//   2. 필터: 모든 선택지가 조건에 맞는 것만 보여주고, 지우면 처음으로 돌아온다
//   3. 버튼: 어느 탭 · 어느 묶음이든, 고르기 전이든 후든 같은 자리에 있다
//   4. 삭제: 지운 뒤에도 그 탭, 그 정렬 · 필터, 펼친 폴더, 보던 위치에 머문다
//   5. 미리보기 크기 조절 막대 (사진 · 파일 종류)
//   6. 말끔 안에서 폴더를 열어 보고, 몇 개만 또는 폴더째 옮기기
//   7. 목록의 폴더 줄을 화살표로 펼쳐, 안에 든 것을 하나씩 고르기
//   8. 검색: 이름 가운데 글자, 폴더 안에 든 파일, 한글 이름, 확장자를 고르지 않은 때까지 어느 탭에서나 찾는다
//   9. 미리보기: 디자인 · 문서 파일의 그림이 어느 탭 · 어느 보기에서나 나온다
//  10. 동영상: 한 장면이 보이고, 어떤 형식이든 같은 창 · 같은 버튼으로 재생된다
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const UNIT = { KB: 1e3, MB: 1e6, GB: 1e9 };
const bytes = (t) => { const m = /([\d.,]+)\s*(KB|MB|GB)/.exec(t || ''); return m ? parseFloat(m[1].replace(/,/g, '')) * UNIT[m[2]] : null; };
const day = (t) => { const m = /(\d{4})\.(\d{1,2})\.(\d{1,2})/.exec(t || ''); return m ? new Date(+m[1], m[2] - 1, +m[3]).getTime() : 0; };
const ko = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
// 짝이 되는 순서. 한쪽만 있으면 안 된다
const PAIRS = [['크기 큰 순', '크기 작은 순'], ['최신순', '오래된 순'], ['이름순 (가나다)', '이름 역순'], ['종류순', '종류 역순'], ['개수 많은 순', '개수 적은 순'], ['장수 많은 순', '장수 적은 순'], ['오래 안 쓴 순', '최근에 쓴 순']];
const ORDER = {
  '크기 큰 순': (a, b) => a.size >= b.size, '크기 작은 순': (a, b) => a.size <= b.size,
  최신순: (a, b) => a.newest >= b.newest, '오래된 순': (a, b) => a.oldest <= b.oldest,
  '이름순 (가나다)': (a, b) => ko.compare(a.name, b.name) <= 0, '이름 역순': (a, b) => ko.compare(a.name, b.name) >= 0,
  종류순: (a, b) => ko.compare(a.kind, b.kind) <= 0, '종류 역순': (a, b) => ko.compare(a.kind, b.kind) >= 0,
  '개수 많은 순': (a, b) => a.count >= b.count, '개수 적은 순': (a, b) => a.count <= b.count,
  '장수 많은 순': (a, b) => a.count >= b.count, '장수 적은 순': (a, b) => a.count <= b.count,
};
const DAY = 24 * 3600 * 1000;
const AGO = (n) => Date.now() - n * DAY;
const SIZE_OK = { '1GB 이상': (s) => s >= 1e9, '100MB 이상': (s) => s >= 1e8, '10MB 이상': (s) => s >= 1e7, '1MB 이상': (s) => s >= 1e6, '10MB보다 작음': (s) => s <= 1e7, '1MB보다 작음': (s) => s <= 1e6 };
const DATE_OK = { '최근 7일': (d) => d >= AGO(8), '최근 30일': (d) => d >= AGO(31), '최근 1년': (d) => d >= AGO(366), '6개월 넘음': (d) => d <= AGO(180), '1년 넘음': (d) => d <= AGO(365), '3년 넘음': (d) => d <= AGO(1095), '5년 넘음': (d) => d <= AGO(1825) };
const FOLDER = { 데스크탑: 'Desktop', 문서: 'Documents', 다운로드: 'Downloads', 그림: 'Pictures', 동영상: 'Movies', 라이브러리: 'Library', 휴지통: '.Trash' };

/** 서로 독립된 묶음. 앱을 따로 띄워 나란히 돌린다 */
const TAB_PARTS = ['sort', 'place', 'stay', 'folder', 'unfold', 'find', 'look', 'video'];

/** 화면에 깨진 글자가 없고, 버튼이 잘리거나 밖으로 나가지 않았는지 */
const soundOn = (page) => async (what) => {
  const bad = await page.evaluate(() => {
    const out = [];
    const m = /\[object[^\]]*\]|undefined|NaN|\b(null|false|true)\b/.exec(document.body.innerText);
    if (m) out.push(`깨진 글자 "${m[0]}"`);
    const win = document.querySelector('.window').getBoundingClientRect();
    const boxes = [...document.querySelectorAll('#cmdbar button, #cmdbar .info, .gacts button, .toolbar button, .toolbar .search, .sheet .search, .sheet .ibtn, .sheet .btn, .sheet .fbtn')].filter((b) => b.offsetParent).map((b) => [b, b.getBoundingClientRect()]);
    for (const [b, r] of boxes) {
      const own = b.closest('.sheet'); const box = own ? own.getBoundingClientRect() : win; // 폴더 화면은 그 화면을 기준으로 본다
      if (r.right > box.right - 8 || r.left < box.left) out.push(`창 밖으로 나간 버튼: ${b.innerText}`);
      if (r.height > 48) out.push(`두 줄로 접힌 버튼: ${b.innerText}`);
      if (b.tagName === 'BUTTON' && b.scrollWidth > b.clientWidth + 1) out.push(`글자가 잘린 버튼: ${b.innerText}`);
    }
    // 화면이 옆으로 밀려 왼쪽이 잘리지 않아야 한다 (스스로 넘길 수 있는 줄은 빼고)
    for (const e of document.querySelectorAll('.window, .window *')) if (e.scrollLeft > 0 && getComputedStyle(e).overflowX === 'hidden') out.push(`옆으로 밀려 잘린 화면: ${e.className} ${e.scrollLeft}px`);
    // 위에 붙어 있는 제목 위로 지나간 항목이 비치지 않아야 한다
    for (const e of document.querySelectorAll('.tp-top, .tl-head')) { const gap = e.getBoundingClientRect().top - e.parentElement.getBoundingClientRect().top; if (gap > 1) out.push(`제목 위에 틈: ${e.className} ${gap}px`); }
    // 이름은 어떤 창 크기에서도 알아볼 만큼 보여야 한다
    for (const n of document.querySelectorAll('label.row .name, .pcard .name')) { const r = n.getBoundingClientRect(); if (r.width > 0 && r.width < 80 && n.scrollWidth > n.clientWidth + 1) out.push(`이름이 거의 안 보임: ${n.textContent} (${Math.round(r.width)})`); }
    // 설명 글은 "…"로 잘리지 않고 끝까지 보여야 한다
    for (const d of document.querySelectorAll('.cell .d, .modal p, .banner .grow')) if (d.offsetParent && d.scrollWidth > d.clientWidth + 1 && getComputedStyle(d).textOverflow === 'ellipsis') out.push(`잘린 설명: ${d.textContent.slice(0, 40)}`);
    for (const v of document.querySelectorAll('.tm-v')) { const r = v.getBoundingClientRect(); if (r.width > 0 && (v.scrollWidth > v.clientWidth + 1 || r.right > v.parentElement.getBoundingClientRect().right + 1)) out.push(`지도에서 잘린 크기: ${v.textContent}`); }
    const note = document.querySelector('.toast'); const foot = document.querySelector('.sheet-foot');
    if (note && foot) out.push('알림이 폴더 화면의 버튼을 가림');
    for (const row of document.querySelectorAll('.cmdrow, .gacts')) {
      const k = [...row.children].filter((c) => c.offsetParent && c.getBoundingClientRect().width > 0).map((c) => c.getBoundingClientRect());
      for (let i = 1; i < k.length; i++) if (k[i].left < k[i - 1].right - 1 && k[i].top < k[i - 1].bottom - 1) out.push(`겹친 버튼: ${row.className} ${i}`);
    }
    return out;
  });
  assert.deepStrictEqual(bad, [], what);
};

async function checkTabs({ page, home, shot, settle, only }) {
  page.setDefaultTimeout(15000);
  const text = (sel) => page.locator(sel).innerText();
  const label = async (id) => (await text(`[data-menu="${id}"]`)).trim();
  const goTab = async (name) => { await page.click(`.nav-item:has-text("${name}")`); await page.waitForSelector('#cmdbar [data-menu="sort"]'); };
  const where = () => text('.nav-item[aria-current="page"]');
  const sound = soundOn(page);
  const openMenu = async (id) => { await page.click(`[data-menu="${id}"]`); await page.waitForSelector('.menu'); return (await page.locator('.menu .mlabel').allInnerTexts()).map((x) => x.trim()); };
  const choose = async (id, name) => {
    await openMenu(id);
    await page.locator('.menu button').filter({ has: page.getByText(name, { exact: true }) }).click();
    await page.waitForSelector('.menu', { state: 'detached' });
    await page.waitForFunction(() => !document.querySelector('.typelist.loading'));
    await new Promise((ok) => setTimeout(ok, 40));
  };

  // ---------- 탭마다 목록을 읽는 법 ----------
  const rowsIn = (sel) => page.locator(sel).evaluateAll((els) => els.map((r) => ({ name: (r.querySelector('.name') || r).textContent, kind: (r.querySelector('.kind') || {}).textContent, d: (r.querySelector('.date') || {}).textContent, s: (r.querySelector('.size') || {}).textContent, path: r.querySelector('input').dataset.key })));
  const plain = (r) => ({ name: r.name, kind: r.kind, size: bytes(r.s), newest: day(r.d), oldest: day(r.d), path: r.path, count: 1 });
  const TABS = {
    '중복 파일': {
      read: async () => {
        const g = await page.locator('.group').evaluateAll((els) => els.map((e) => ({ name: e.querySelector('.title').textContent, rows: [...e.querySelectorAll('label.row')].map((r) => ({ path: r.querySelector('input').dataset.key, kind: r.querySelector('.kind').textContent, d: r.querySelector('.date').textContent, s: r.querySelector('.size').textContent })) })));
        return [g.map((x) => { const f = x.rows.map((r) => plain(r)); const t = f.map((y) => y.newest); return { name: x.name, kind: f[0].kind, size: f[0].size * (f.length - 1), newest: Math.max(...t), oldest: Math.max(...t), count: f.length, files: f }; })];
      },
      filters: ['date', 'size', 'place', 'kind'], group: true,
    },
    '정리 추천': {
      read: async () => {
        for (const shut = page.locator('.cat:not(.open) .cat-head'); await shut.count();) await shut.first().click();
        const cats = await page.locator('.cat').evaluateAll((els) => els.map((e) => ({ name: e.querySelector('.t').firstChild.textContent, safety: e.querySelector('.tag').textContent, v: e.querySelector('.v').textContent, rows: [...e.querySelectorAll('label.row')].filter((r) => r.querySelector('.name')).map((r) => ({ name: r.querySelector('.name').textContent, path: r.querySelector('input').dataset.key, kind: r.querySelector('.kind').textContent, d: r.querySelector('.date').textContent, s: r.querySelector('.size').textContent })) })));
        const safe = cats.map((c) => c.safety === '지워도 안전');
        assert.ok(!safe.some((x, i) => x && i > 0 && !safe[i - 1]), '지워도 안전한 것이 먼저');
        const lists = cats.map((c) => c.rows.map(plain)).filter((x) => x.length);
        lists.cats = cats;
        return lists;
      },
      filters: ['date', 'size', 'place', 'kind', 'safety'],
    },
    사진: {
      read: async () => {
        const g = await page.locator('.pgroup').evaluateAll((els) => els.map((e) => [...e.querySelectorAll('.pcard')].map((c) => ({ name: c.querySelector('.name').textContent, t: c.querySelector('.pmeta').innerText, path: c.querySelector('input').dataset.key, keep: !!c.querySelector('.keep:not(.repo)') }))));
        return [g.map((x) => { const f = x.map((r) => ({ name: r.name, size: bytes(r.t), newest: day(r.t), path: r.path })); const s = f.map((y) => y.size); const t = f.map((y) => y.newest); return { name: (x.find((r) => r.keep) || x[0]).name, size: s.reduce((n, y) => n + y, 0) - Math.max(...s), newest: Math.max(...t), oldest: Math.min(...t), count: f.length, files: f }; })];
      },
      filters: ['date', 'size', 'place'], group: true,
    },
    '파일 종류': { read: async () => [(await rowsIn('.typelist label.row')).map(plain)], filters: ['date', 'size', 'place'] },
    앱: {
      read: async () => [(await page.locator('.applist .cell').evaluateAll((els) => els.map((e) => ({ name: e.querySelector('.t').firstChild.textContent, s: e.innerText })))).map((r) => ({ name: r.name, size: bytes(r.s) }))],
      filters: [],
    },
  };

  // 사진과 파일 종류는 목록이 나오게 준비해 둔다
  await page.click('.nav-item:has-text("사진")');
  await page.click('#photoBtn');
  await page.waitForSelector('.pgroup', { timeout: 60000 });
  await page.click('.seg [data-level="near"]');
  await page.waitForFunction(() => document.querySelectorAll('.pgroup').length === 4, null, { timeout: 15000 }).catch(async (e) => { console.error('사진 묶음:', await page.locator('.pgroup').evaluateAll((els) => els.map((x) => x.innerText.replace(/\s+/g, ' ').slice(0, 200)))); throw e; });
  assert.ok(!/깨짐|mug|plate/.test(await page.locator('#main').innerText()), '열리지 않는 사진은 비슷한 사진으로 묶지 않음');
  await page.click('.nav-item:has-text("파일 종류")');
  for (const x of ['psd', 'ai', 'eps', 'png', 'mov', 'mp4', 'zip', 'bin']) if (await page.locator(`.tchip[data-ext="${x}"]`).count()) await page.click(`.tchip[data-ext="${x}"]`);
  await page.waitForFunction(() => document.querySelectorAll('.typelist label.row').length > 15);
  await page.click('.nav-item:has-text("앱")');
  await page.waitForSelector('.applist .cell', { timeout: 30000 });
  await page.click('#cmdbar [data-appfilter="all"]');

  const top = () => page.evaluate(() => document.getElementById('main').scrollTop);
  const paths = () => page.locator('#main input[data-key]').evaluateAll((els) => els.map((e) => e.dataset.key));
  /** 고른 것을 옮기고, 화면 · 순서 · 필터 · 나머지 목록이 그대로인지 본다 */
  const removeAndStay = async (tab, target, clickTrash = () => page.click('#trashBtn')) => {
    const before = { sort: await label('sort'), list: await paths() };
    const box = page.locator(`#main input[data-key="${target}"]`);
    if (!(await box.isChecked())) await box.click();
    // 지우지 않을 이웃 줄이 화면의 어디에 있었는지
    const sec = (p) => p.split('|')[0]; const at = before.list.indexOf(target);
    const near = [before.list[at + 1], before.list[at - 1]].find((p) => p && sec(p) === sec(target)) || before.list[at + 1] || before.list[at - 1];
    const yOf = (p) => page.locator(`#main input[data-key="${p}"]`).first().evaluate((e) => Math.round(e.getBoundingClientRect().top));
    await clickTrash();
    await page.waitForSelector('.modal .btn.primary');
    before.top = await top(); // 시험 도구가 버튼을 누르려고 스스로 화면을 굴릴 때가 있어, 지우기 바로 앞의 위치와 견준다
    await page.click('.modal .btn.primary');
    await page.waitForSelector('.toast:has-text("휴지통으로 옮겼어요")', { timeout: 30000 });
    assert.strictEqual(await where(), tab, `${tab}: 지운 뒤에도 같은 탭`);
    assert.strictEqual(await label('sort'), before.sort, `${tab}: 순서가 그대로`);
    await page.waitForFunction((p) => !document.querySelector(`#main input[data-key="${p}"]`), target);
    const list = await paths();
    assert.ok(!list.includes(target), `${tab}: 지운 것은 목록에서 사라짐`);
    await sound(`${tab}: 지운 뒤`);
    return { list, before, y: list.includes(near) ? await yOf(near) : null };
  };
  const mainBox = () => page.locator('#main').evaluate((e) => { const r = e.getBoundingClientRect(); return [r.top, r.bottom]; });

  const pane = page.locator('.typelist');

  // ---------- 1. 정렬 ----------
  if (only === 'sort') {
  for (const [tab, t] of Object.entries(TABS)) {
    await goTab(tab);
    const names = await openMenu('sort');
    await sound(`${tab}: 정렬 목록`);
    if (tab === '사진') { await settle(400); await shot('t1-sort-menu'); }
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.locator('.menu').count(), 0, 'Esc로 닫힘');
    for (const n of names) assert.ok(PAIRS.some((p) => p.includes(n)), `${tab}: 모르는 순서 "${n}"`);
    for (const p of PAIRS) assert.strictEqual(names.includes(p[0]), names.includes(p[1]), `${tab}: "${p[0]}"과 "${p[1]}"은 함께 있어야 함`);
    for (const must of ['크기 큰 순', '이름순 (가나다)', tab === '앱' ? '오래 안 쓴 순' : '최신순']) assert.ok(names.includes(must), `${tab}: "${must}"이 없음`);
    for (const n of names) {
      await choose('sort', n);
      assert.strictEqual(await label('sort'), n, `${tab}: 고른 순서가 버튼에 보임`);
      const lists = await t.read();
      assert.ok(lists.some((l) => l.length > 1), `${tab}: 순서를 견줄 항목이 둘 이상`);
      if (ORDER[n]) for (const l of lists) for (let i = 1; i < l.length; i++) assert.ok(ORDER[n](l[i - 1], l[i]), `${tab} · ${n}: ${JSON.stringify(l.map((x) => [x.name, x.size, x.newest, x.kind]))}`);
    }
    await choose('sort', names.includes('크기 큰 순') ? '크기 큰 순' : names[0]);
  }

  // ---------- 2. 필터 ----------
  for (const [tab, t] of Object.entries(TABS)) {
    await goTab(tab);
    const flat = async () => (await t.read()).flat().map((x) => x.files || [x]);
    const all = await flat();
    for (const f of t.filters) {
      const title = await label(`f-${f}`);
      const names = (await openMenu(`f-${f}`)).filter((n) => n !== '전체');
      await sound(`${tab}: ${title} 목록`);
      await page.keyboard.press('Escape');
      assert.ok(names.length > 0, `${tab}: ${title} 선택지가 있음`);
      for (const n of names) {
        await choose(`f-${f}`, n);
        assert.strictEqual(await label(`f-${f}`), n, '고른 필터가 버튼에 보임');
        await sound(`${tab}: ${title} = ${n}`);
        const ok = { size: (x) => SIZE_OK[n](x.size), date: (x) => DATE_OK[n](x.newest), place: (x) => new RegExp(`/${(FOLDER[n] || n).replace('.', '\\.')}/`).test(x.path) }[f];
        const now = await flat();
        // 묶음은 조건에 맞는 파일이 하나라도 있으면 통째로 나온다
        if (ok) {
          for (const g of now) assert.ok(g.some(ok), `${tab} · ${title} ${n}: ${JSON.stringify(g)}`);
          assert.strictEqual(now.length, all.filter((g) => g.some(ok)).length, `${tab} · ${title} ${n}: 빠뜨린 것이 없음`);
        } else if (f === 'safety') assert.ok((await t.read()).cats.every((c) => c.safety === n), n);
        else assert.ok(now.length > 0 && now.length <= all.length, `${tab} · ${title} ${n}`);
        if (!now.length) assert.match(await text('#main'), /조건에 맞는/, '비었으면 까닭을 알려 줌');
        // 한꺼번에 고르기는 지금 조건에 맞는 파일만
        const btn = page.locator('#cmdbar .p-all');
        if (ok && await btn.count() && await btn.isEnabled() && now.length) {
          await btn.click();
          await new Promise((r) => setTimeout(r, 40));
          const got = await page.locator('#main input[data-key]:checked').evaluateAll((els) => els.map((e) => e.dataset.key));
          const known = new Map(now.flat().map((x) => [x.path, x]));
          for (const p of got) if (known.has(p)) assert.ok(ok(known.get(p)), `${tab} · ${title} ${n}: 조건 밖의 ${p}를 골랐음`);
          if (await page.locator('#cmdbar .p-clear').isEnabled()) await page.click('#cmdbar .p-clear');
        }
      }
      await page.click('#clearFilter');
      assert.strictEqual(await label(`f-${f}`), title);
      await new Promise((r) => setTimeout(r, 40));
      assert.strictEqual((await flat()).length, all.length, `${tab}: 필터를 지우면 처음으로`);
    }
    if (t.filters.length) assert.strictEqual(await page.locator('#hideRepo').count(), 1, `${tab}: 프로젝트 파일 숨기기 버튼은 늘 있음`);
    if (t.filters.length && await page.locator('#hideRepo').isEnabled()) {
      await page.click('#hideRepo');
      assert.strictEqual(await page.locator('#hideRepo').getAttribute('aria-pressed'), 'true');
      assert.ok((await flat()).length < all.length, `${tab}: 프로젝트 파일 숨기기`);
      await page.click('#hideRepo');
    }
  }

  }

  // ---------- 3. 버튼 자리 ----------
  if (only === 'place') {
  const spots = () => page.evaluate(() => {
    const at = (el) => { const r = el.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; };
    const t = document.querySelector('#trashBtn').getBoundingClientRect();
    return {
      sort: at(document.querySelector('[data-menu="sort"]')), first: at(document.querySelector('#cmdbar .pick .btn')), trash: [Math.round(t.right), Math.round(t.top)],
      buttons: [...document.querySelectorAll('#cmdbar .btn')].map((b) => b.dataset.cmd + at(b)),
      groups: [...document.querySelectorAll('.gacts')].map((g) => [...g.children].map((b) => Math.round(b.getBoundingClientRect().left)).join()),
      groupTop: [...document.querySelectorAll('.gacts')].map((g) => Math.round(g.getBoundingClientRect().top - g.closest('section').getBoundingClientRect().top)),
    };
  });
  const seen = {};
  for (const [tab, t] of Object.entries(TABS)) {
    await goTab(tab);
    if (tab === '앱') { assert.deepStrictEqual(await page.evaluate(() => { const r = document.querySelector('[data-menu="sort"]').getBoundingClientRect(); return [Math.round(r.left), Math.round(r.top)]; }), seen['사진'].sort); continue; }
    if (tab === '정리 추천') await t.read();
    const before = await spots();
    assert.ok(await page.locator('#trashBtn').isDisabled());
    const boxes = page.locator('#main label.row input[data-key], #main .pcard input[data-key]');
    await boxes.nth(1).click();
    const after = await spots();
    assert.deepStrictEqual(after, before, `${tab}: 고른 뒤에도 버튼 자리가 그대로`);
    assert.ok(await page.locator('#trashBtn').isEnabled());
    assert.match(await text('#cmdbar .info b'), /^1개 선택$/);
    if (t.group) {
      assert.strictEqual(new Set(before.groups).size, 1, `${tab}: 모든 묶음의 버튼이 같은 자리 ${before.groups}`);
      assert.strictEqual(new Set(before.groupTop).size, 1, `${tab}: 모든 묶음의 버튼이 같은 높이 ${before.groupTop}`);
    }
    await sound(tab);
    await page.click('#cmdbar .p-clear');
    assert.deepStrictEqual(await spots(), before, `${tab}: 해제한 뒤에도 그대로`);
    seen[tab] = before;
  }
  for (const k of ['sort', 'first', 'trash']) assert.strictEqual(new Set(Object.values(seen).map((x) => x[k].join())).size, 1, `탭을 옮겨도 ${k} 버튼이 같은 자리: ${JSON.stringify(Object.entries(seen).map(([n, x]) => [n, x[k]]))}`);
  assert.strictEqual(seen['중복 파일'].groups[0].split(',')[0], seen['사진'].groups[0].split(',')[0], '중복과 사진의 묶음 버튼도 같은 자리에서 시작');
  // 창이 좁거나 넓어도 깨지지 않는다
  for (const [w, hh] of [[900, 620], [1040, 700], [1700, 1000]]) {
    await page.setViewportSize({ width: w, height: hh });
    for (const tab of Object.keys(TABS)) {
      await goTab(tab);
      const box = page.locator('#main label.row input[data-key], #main .pcard input[data-key]').first();
      const pick = tab !== '앱' && await box.count();
      if (pick) await box.click();
      await sound(`${tab} ${w}×${hh}`);
      await settle(350);
      await shot(`t3-${w}-${Object.keys(TABS).indexOf(tab)}`);
      if (pick) await page.click('#cmdbar .p-clear');
    }
  }

  // ---------- 미리보기 크기 조절 ----------
  await page.setViewportSize({ width: 1160, height: 800 });
  const slider = page.locator('#zoom');
  const drag = async (to) => { // 막대를 실제로 끌어서 옮긴다 (0 ~ 1)
    const b = await slider.boundingBox(); const now = Number(await slider.inputValue()) / 100;
    const x = (v) => b.x + 9 + (b.width - 18) * v;
    await page.mouse.move(x(now), b.y + b.height / 2); await page.mouse.down();
    await page.mouse.move(x((now + to) / 2), b.y + b.height / 2, { steps: 4 }); await page.mouse.move(x(to), b.y + b.height / 2, { steps: 6 }); await page.mouse.up();
    await new Promise((ok) => setTimeout(ok, 120));
  };
  const cardW = () => page.locator('.pcard').first().evaluate((e) => Math.round(e.getBoundingClientRect().width));
  // 파일이 나오는 탭에는 모두 크기 막대가 있고, 같은 자리에 있다 (앱 탭은 파일이 아니라 앱이라 없다)
  const zoomX = {};
  for (const tab of ['중복 파일', '정리 추천', '사진', '파일 종류']) { await goTab(tab); assert.ok(await page.locator('#zoomBox').isVisible(), `${tab}: 크기 막대`); zoomX[tab] = (await page.locator('#zoomBox').boundingBox()).x; }
  assert.deepStrictEqual([zoomX['중복 파일'], zoomX['사진']], [zoomX['정리 추천'], zoomX['파일 종류']], '크기 막대가 같은 자리');
  await goTab('앱'); assert.ok(await page.locator('#zoomBox').isHidden(), '앱: 크기 막대 없음');
  await goTab('사진');
  const w0 = await cardW();
  await page.locator('.pgroup').nth(2).evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const topGroup = () => page.locator('.pgroup').evaluateAll((els) => { const t = document.getElementById('main').getBoundingClientRect().top; return els.findIndex((e) => e.getBoundingClientRect().bottom > t + 20); });
  const g0 = await topGroup();
  await drag(1);
  assert.ok(await cardW() > w0 * 2, `크게: ${w0} → ${await cardW()}`);
  assert.strictEqual(await topGroup(), g0, '키워도 보던 묶음이 화면에 남음');
  await page.waitForFunction(() => { return [...document.querySelectorAll('.pcard img')].some((i) => i.naturalWidth >= 800); }, null, { timeout: 15000 });
  await sound('사진 크게');
  await settle(600);
  await shot('t5-photos-big');
  await drag(0);
  assert.ok(await cardW() < w0, '작게');
  await sound('사진 작게');
  await settle(300);
  await shot('t5-photos-small');
  await page.click('#zoomIn');
  await page.waitForFunction(() => document.getElementById('zoom').value === '20'); // 느린 기계에서도 다음 화면 갱신까지 기다린다
  await goTab('파일 종류');
  assert.strictEqual(await page.locator('.typelist .pcard').count(), 0, '처음에는 목록');
  const lines = await page.locator('.typelist label.row').count();
  await drag(.45);
  assert.strictEqual(await page.locator('.typelist .pcard').count(), lines, '키우면 모든 파일이 카드로');
  await page.locator('.typelist .pcard .pshot').nth(1).click({ position: { x: 90, y: 60 } });
  await page.locator('.typelist .pcard .pshot').nth(3).click({ position: { x: 90, y: 60 }, modifiers: ['Shift'] });
  assert.ok(await page.locator('.typelist .pcard.picked').count() >= 2, '카드에서도 Shift로 한꺼번에');
  await sound('파일 종류 크게');
  await settle(600);
  await shot('t5-types-big');
  await page.click('#cmdbar .p-clear');
  await drag(0);
  assert.strictEqual(await page.locator('.typelist label.row').count(), lines, '맨 왼쪽이면 다시 목록');

  }

  // ---------- 4. 지운 뒤에도 그 자리 ----------
  if (only === 'stay') {
  await page.setViewportSize({ width: 1160, height: 620 });
  // 정리 추천: 펼친 폴더와 필터, 보던 위치까지
  await goTab('정리 추천');
  await choose('sort', '크기 작은 순');
  const open = page.locator('.cat', { hasText: '브라우저 임시 파일' });
  if (!(await open.locator('.cat-body').count())) await open.locator('.cat-head').click();
  const folders = await page.locator('.cat.open .t').evaluateAll((els) => els.map((e) => e.firstChild.textContent));
  await open.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const y0 = await top();
  assert.ok(y0 > 0, '목록을 내린 상태에서 확인');
  const olds = await open.locator('input[data-key]').evaluateAll((els) => els.map((e) => e.dataset.key));
  assert.strictEqual(olds.length, 2);
  const folder = olds.find((p) => p.endsWith('com.apple.Safari')); // 파일이 아니라 폴더를 지운다
  // 줄을 고를 때 펼쳐 둔 목록이 깜빡이거나 움직이지 않는다
  await new Promise((ok) => setTimeout(ok, 500));
  await open.locator('input[data-key]').first().click();
  assert.strictEqual(await page.evaluate(() => document.getAnimations().filter((a) => a.effect.target.closest('#main') && a.constructor.name === 'CSSAnimation').length), 0, '고를 때 목록이 다시 나타나는 움직임이 없음');
  await open.locator('input[data-key]').first().click();
  let r = await removeAndStay('정리 추천', folder);
  assert.ok(Math.abs(await top() - r.before.top) < 120, `보던 위치가 그대로 (${r.before.top} → ${await top()})`);
  let [t0, b0] = await mainBox();
  assert.ok(r.y >= t0 && r.y <= b0, '남은 옆 항목이 계속 보임');
  assert.deepStrictEqual(await page.locator('.cat.open .t').evaluateAll((els) => els.map((e) => e.firstChild.textContent)), folders, '펼친 폴더가 그대로');
  await settle(500);
  await shot('t4-reco-stay');
  // 폴더 안의 마지막 항목까지 지워 그 폴더가 없어져도, 정리 추천에 머문다
  r = await removeAndStay('정리 추천', olds.find((p) => p !== folder));
  assert.strictEqual(await page.locator('.cat', { hasText: '브라우저 임시 파일' }).count(), 0);
  // 필터를 켠 채로
  await choose('f-safety', '지워도 안전');
  r = await removeAndStay('정리 추천', (await paths()).find((p) => p.endsWith('app.log')));
  assert.strictEqual(await label('f-safety'), '지워도 안전', '필터가 그대로');
  // 알림에서 휴지통을 비워도 머문다
  await page.click('.toast >> text=휴지통 비우기');
  await page.click('.modal .btn:has-text("취소")');
  assert.strictEqual(await where(), '정리 추천');

  // 중복 파일: 묶음 버튼은 그 묶음에서 고른 것만 옮긴다
  await goTab('중복 파일');
  await page.click('#cmdbar .p-rec');
  const total = parseInt(await text('#cmdbar .info b'), 10);
  const g1 = page.locator('.group', { hasText: 'photo' }).first();
  const mine = await g1.locator('input:checked').evaluateAll((els) => els.map((e) => e.dataset.key));
  assert.strictEqual(await g1.locator('.g-trash').innerText(), `${mine.length}개 휴지통으로`);
  await removeAndStay('중복 파일', mine[0], () => g1.locator('.g-trash').click());
  assert.strictEqual(parseInt(await text('#cmdbar .info b'), 10), total - mine.length, '다른 묶음에서 고른 것은 그대로 남음');
  // 계층 · 갤러리 보기에서도 보기 방식까지 그대로
  await page.click('#cmdbar .p-clear');
  await page.click('#viewSeg button:nth-child(2)');
  await page.waitForSelector('.browser.columns');
  await page.locator('.browser .col').first().locator('.crow', { hasText: 'report' }).click();
  const second = (await paths()).find((p) => p.endsWith('report (2).bin'));
  await page.locator(`#main input[data-key="${second}"]`).click();
  await page.click('#trashBtn');
  await page.click('.modal .btn.primary');
  await page.waitForFunction((p) => !document.querySelector(`#main input[data-key="${p}"]`), second);
  assert.strictEqual(await where(), '중복 파일');
  assert.ok(await page.locator('.browser.columns').count(), '계층 보기에 머묾');
  assert.ok((await text('.browser.columns')).includes('report.bin'), '보던 묶음에 머묾');
  await settle(500);
  await shot('t4-columns-stay');
  await page.click('#viewSeg button:nth-child(1)');

  // 사진: 아래쪽 묶음에서 한 장만 지운다. 모두 고르면 추천 사진까지 들어가고, 지우기 전에 알려 준다
  await goTab('사진');
  await choose('sort', '이름순 (가나다)');
  const snow = page.locator('.pgroup', { hasText: 'snow-3.png' });
  await snow.evaluate((e) => e.scrollIntoView({ block: 'start' }));
  const y1 = await top();
  const shotPath = await snow.locator('.pcard', { hasText: 'snow-3.png' }).locator('input').getAttribute('data-key');
  await removeAndStay('사진', shotPath, () => snow.locator('.g-trash').click());
  assert.ok(Math.abs(await top() - y1) < 40, `보던 위치가 그대로 (${y1} → ${await top()})`);
  assert.strictEqual(await page.locator('.pgroup').count(), 4);
  const sea = page.locator('.pgroup', { hasText: 'IMG_2041.png' });
  await sea.locator('.g-all').click();
  assert.strictEqual(await sea.locator('.pcard.picked').count(), 3, '추천 사진까지 모두 선택');
  await sea.locator('.g-trash').click();
  assert.match(await page.locator('.modal').innerText(), /한 장도 남지 않아요/);
  await page.click('.modal .btn:has-text("취소")');
  await sea.locator('.g-clear').click();
  await page.click('#cmdbar .p-all');
  await page.waitForSelector('.toast:has-text("프로젝트 파일")');
  assert.strictEqual(await page.locator('.pcard.picked').count(), 5, '전체에서 모두 선택은 프로젝트 파일을 건너뜀');
  await page.click('#cmdbar .p-clear');

  // 파일 종류: 고른 확장자와 필터, 보던 위치까지
  await goTab('파일 종류');
  await choose('sort', '크기 작은 순');
  await choose('f-size', '10MB보다 작음');
  const chips = await page.locator('.tchip[aria-pressed="true"], .tchip.on').count();
  const list = await paths();
  // 같은 확장자가 여럿인 파일 가운데 아래쪽 것 (하나뿐인 확장자는 지우면 꼬리표도 함께 사라지는 것이 맞다)
  const ext = (p) => p.slice(p.lastIndexOf('.'));
  const low = list.slice(0, -3).reverse().find((p) => list.filter((q) => ext(q) === ext(p)).length > 2);
  await page.locator(`#main input[data-key="${low}"]`).scrollIntoViewIfNeeded();
  const y2 = await pane.evaluate((e) => e.scrollTop);
  r = await removeAndStay('파일 종류', low);
  assert.strictEqual(await label('f-size'), '10MB보다 작음');
  assert.strictEqual(await page.locator('.tchip[aria-pressed="true"], .tchip.on').count(), chips, '고른 확장자가 그대로');
  assert.ok(Math.abs(await pane.evaluate((e) => e.scrollTop) - y2) < 70, '보던 위치가 그대로');

  // 앱: 지운 앱이 남긴 파일
  await goTab('앱');
  await page.locator('.leftovers input').first().click();
  await page.click('#leftBtn');
  await page.click('.modal .btn.primary');
  await page.waitForSelector('.toast', { timeout: 30000 });
  assert.strictEqual(await where(), '앱');
  assert.ok(await page.locator('.applist .cell').count() >= 2);
  }

  // ---------- 6. 폴더 열어 보기 ----------
  if (only === 'folder') {
  await goTab('파일 종류');
  const ai = page.locator('.typelist label.row', { hasText: 'logo.ai' });
  await ai.scrollIntoViewIfNeeded();
  const inView = () => pane.evaluate((e) => { const b = e.getBoundingClientRect(); return [...e.querySelectorAll('label.row')].filter((r) => { const x = r.getBoundingClientRect(); return x.top >= b.top - 4 && x.bottom <= b.bottom + 4; }).map((r) => r.querySelector('input').dataset.key); });
  const seenBefore = (await inView()).filter((p) => !p.includes('/Documents/design/'));
  await ai.hover();
  assert.strictEqual(await ai.locator('[aria-label="Finder에서 보기"]').count(), 1, 'Finder로 여는 버튼은 그대로');
  await ai.locator('[aria-label^="말끔에서"]').click();
  await page.waitForSelector('.sheet');
  assert.strictEqual(await text('.sheet h2'), 'design');
  const inFolder = async () => (await page.locator('.sheet .name').allInnerTexts()).sort();
  const had = await inFolder();
  assert.deepStrictEqual(had, fs.readdirSync(path.join(home, 'Documents/design')).sort(), '폴더 안의 것이 모두 보임');
  assert.match(await page.locator('.sheet .row.here').innerText(), /logo\.ai[\s\S]*방금 보던 항목/);
  const folderSorts = await openMenu('fsort');
  for (const p of PAIRS) assert.strictEqual(folderSorts.includes(p[0]), folderSorts.includes(p[1]));
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('.sheet').count(), '목록만 닫히고 폴더 화면은 남음');
  await choose('fsort', '크기 작은 순');
  assert.match(await page.locator('.sheet .name').first().innerText(), /icon\.eps/);
  await sound('폴더 화면');
  await settle(500);
  await shot('t6-folder');
  // Shift로 한꺼번에 고르기, 그리고 하나만 지우기
  await page.locator('.sheet .row input').first().click();
  await page.locator('.sheet .row input').last().click({ modifiers: ['Shift'] });
  assert.strictEqual(await page.locator('.sheet .row.picked').count(), had.length);
  await page.click('.sheet .fo-clear');
  await page.locator('.sheet .row', { hasText: 'icon.eps' }).locator('input').click();
  await page.click('#folderPickBtn');
  await page.click('.modal .btn.primary');
  await page.waitForFunction(() => document.querySelector('.sheet') && ![...document.querySelectorAll('.sheet .name')].some((n) => n.textContent === 'icon.eps'));
  assert.ok(!fs.existsSync(path.join(home, 'Documents/design/icon.eps')));
  assert.strictEqual(await text('.sheet h2'), 'design', '지운 뒤에도 그 폴더에 머묾');
  // 위 폴더로: 맥의 기본 폴더는 통째로 지울 수 없고, 까닭이 적혀 있다
  await page.click('.sheet .crumbs button:has-text("문서")');
  await page.waitForFunction(() => document.querySelector('.sheet h2').textContent === '문서');
  await page.waitForFunction(() => !document.querySelector('.sheet .sub').textContent.includes('까지 쟀어요'));
  assert.ok(await page.locator('#folderAllBtn').isDisabled());
  assert.match(await text('.sheet .why'), /기본 폴더라 통째로는 지울 수 없어요/);
  assert.ok(!(await text('.sheet-list')).includes('재는 중'));
  // 폴더 화면 안에서도 폴더 줄을 펼친다
  const nameX = () => page.locator('.sheet-list .row:not(.kid) .name').evaluateAll((els) => [...new Set(els.map((e) => Math.round(e.getBoundingClientRect().left)))]);
  assert.strictEqual((await nameX()).length, 1, '폴더와 파일의 이름이 나란히 섬');
  await page.locator('.sheet .row', { hasText: 'design' }).locator('.twist').click();
  await page.waitForSelector('.sheet .row.kid:has-text("logo.ai")');
  await page.locator('.sheet .row.kid', { hasText: 'logo.ai' }).locator('input').click();
  assert.match(await text('.sheet .info b'), /^1개 선택$/);
  assert.ok(!/^0/.test(await text('.sheet .info span')), '펼친 파일의 용량도 더해짐');
  await settle(400);
  await shot('t6-folder-unfold');
  await page.locator('.sheet .row', { hasText: 'design' }).first().locator('.twist').click();
  await page.waitForSelector('.sheet .row:has-text("안에서 1개 선택")');
  await page.click('.sheet .fo-clear');
  await sound('문서 폴더');
  await settle(500);
  await shot('t6-folder-documents');
  await page.click('.sheet .crumbs button:has-text("홈")');
  await page.waitForFunction(() => document.querySelector('.sheet h2').textContent === '홈' && !document.querySelector('.sheet .sub').textContent.includes('까지 쟀어요'));
  assert.ok(await page.locator('.sheet .row', { hasText: 'Pictures' }).locator('input').isDisabled(), '기본 폴더는 고를 수도 없음');
  assert.ok(await page.locator('#folderAllBtn').isDisabled());
  // 다시 안으로 들어가 폴더째 지운다 (고를 수 없는 폴더도 두 번 누르면 열린다)
  const enter = async (name) => {
    // 용량을 다 재면 순서가 바뀌므로 그 뒤에, 찾기와 재기를 한 번에 한다 (사이에 다시 그려지면 자리를 알 수 없다)
    await page.waitForFunction(() => !document.querySelector('.sheet .sub').textContent.includes('까지 쟀어요') && !document.querySelector('.sheet-list').innerText.includes('재는 중'));
    await new Promise((ok) => setTimeout(ok, 350));
    const at = await page.evaluate((n) => { const e = [...document.querySelectorAll('.sheet .row .name')].find((x) => x.textContent === n); const b = e && e.getBoundingClientRect(); return b && [b.x + 10, b.y + 6]; }, name);
    assert.ok(at, `${name} 줄이 보임`);
    await page.mouse.dblclick(...at);
  };
  await enter('Documents');
  await page.waitForFunction(() => document.querySelector('.sheet h2').textContent === '문서');
  await enter('design');
  await page.waitForFunction(() => document.querySelector('.sheet h2').textContent === 'design');
  await page.click('#folderAllBtn');
  await page.waitForSelector('.modal');
  assert.match(await text('.modal'), /"design" 폴더를 통째로/);
  assert.match(await text('.modal'), /똑같은 사본을 찾지 못한 파일이 \d+개/);
  await settle(500);
  await shot('t6-folder-confirm');
  await page.keyboard.press('Escape');
  assert.ok(await page.locator('.sheet').count() && !(await page.locator('.modal').count()), 'Esc는 확인 창만 닫음');
  await page.click('#folderAllBtn');
  await page.click('.modal .btn.primary');
  await page.waitForSelector('.sheet', { state: 'detached', timeout: 30000 });
  assert.ok(!fs.existsSync(path.join(home, 'Documents/design')), '폴더가 통째로 옮겨짐');
  assert.ok(fs.existsSync(path.join(home, 'Documents/report.bin')), '옆의 파일은 그대로');
  assert.strictEqual(await where(), '파일 종류');
  await page.waitForFunction(() => ![...document.querySelectorAll('.typelist .name')].some((n) => n.textContent === 'logo.ai'));
  const seenAfter = await inView();
  assert.ok(seenBefore.some((p) => seenAfter.includes(p)), '보던 줄이 계속 보임');
  // 프로젝트 폴더는 알려 준다
  await goTab('중복 파일');
  const hero = page.locator('.group', { hasText: 'hero' }).locator('label.row', { hasText: 'assets' });
  if (await hero.count()) {
    await hero.hover();
    await hero.locator('[aria-label^="말끔에서"]').click();
    await page.waitForSelector('.sheet .why.warnt:has-text("프로젝트 폴더예요")');
    await page.click('#folderAllBtn');
    await page.waitForSelector('.modal .warnline:has-text("프로젝트")');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.locator('.sheet').count(), 0, 'Esc로 폴더 화면을 닫음');
  }
  }

  // ---------- 7. 폴더 줄 펼치기 (정리 추천) ----------
  if (only === 'unfold') {
  await goTab('정리 추천');
  if (await page.locator('#clearFilter').count()) await page.click('#clearFilter');
  const cache = path.join(home, 'Library/Caches/com.example.app');
  const inputOf = (p) => page.locator(`#main input[data-key$="${p}"]`);
  for (let i = 0; i < 20 && !(await inputOf(cache).count()); i++) { const shut = page.locator('.cat:not(.open) .cat-head').first(); if (!(await shut.count())) break; await shut.click(); }
  const rowOf = (p) => page.locator('#main label.row').filter({ has: page.locator(`input[data-key$="${p}"]`) });
  const sizeOf = async (p) => bytes(await rowOf(p).locator('.size').innerText());
  await rowOf(cache).scrollIntoViewIfNeeded();
  const whole = await sizeOf(cache);
  await rowOf(cache).locator('.twist').click();
  await inputOf(`${cache}/previews`).waitFor();
  assert.ok(await inputOf(`${cache}/data`).count(), '폴더 안의 파일이 바로 아래에 나옴');
  await page.waitForFunction(() => !document.querySelector('#main').innerText.includes('재는 중'));
  await rowOf(`${cache}/previews`).locator('.twist').click();
  await inputOf(`${cache}/previews/one.bin`).waitFor();
  await new Promise((ok) => setTimeout(ok, 350)); // 펼친 뒤 한 번 더 그려지는 것까지 기다린다
  const indent = async (p) => rowOf(p).locator('.name').evaluate((e) => Math.round(e.getBoundingClientRect().left));
  const steps = [await indent(cache), await indent(`${cache}/previews`), await indent(`${cache}/previews/one.bin`)];
  assert.ok(steps[0] < steps[1] && steps[1] < steps[2], `안으로 들어갈수록 들여쓰기 ${steps}`);
  await inputOf(`${cache}/previews/one.bin`).click();
  assert.match(await text('#cmdbar .info'), /^1개 선택\s*70\dKB$/);
  await settle(400);
  await shot('t7-unfold');
  // 접으면 안에서 고른 개수를 알려 준다
  await rowOf(cache).locator('.twist').click();
  assert.match(await rowOf(cache).innerText(), /안에서 1개 선택/);
  await inputOf(cache).focus();
  await page.keyboard.press('ArrowRight');
  await inputOf(`${cache}/previews/one.bin`).waitFor();
  // 폴더째 고르면 한 번만 세고, 그 안에서 하나를 끄면 나머지만 남는다
  await inputOf(cache).click();
  assert.match(await text('#cmdbar .info b'), /^1개 선택$/);
  assert.ok(await inputOf(`${cache}/previews/two.bin`).isChecked(), '폴더를 고르면 안의 것도 고른 것으로 보임');
  await inputOf(`${cache}/previews/two.bin`).click();
  assert.match(await text('#cmdbar .info b'), /^2개 선택$/);
  assert.deepStrictEqual([await inputOf(cache).isChecked(), await inputOf(`${cache}/data`).isChecked(), await inputOf(`${cache}/previews/one.bin`).isChecked(), await inputOf(`${cache}/previews/two.bin`).isChecked()], [false, true, true, false]);
  await page.click('#cmdbar .p-clear');
  // 안에서 하나만 지운다: 펼친 채 그 자리에 머물고, 폴더 용량이 줄어든다
  await inputOf(`${cache}/previews/one.bin`).click();
  const y4 = await top();
  await page.click('#trashBtn');
  await page.click('.modal .btn.primary');
  await page.waitForFunction((p) => !document.querySelector(`#main input[data-key$="${p}"]`), `${cache}/previews/one.bin`);
  assert.ok(!fs.existsSync(`${cache}/previews/one.bin`) && fs.existsSync(`${cache}/previews/two.bin`));
  assert.ok(await inputOf(`${cache}/previews/two.bin`).count(), '펼친 채 그대로');
  assert.ok(Math.abs(await top() - y4) < 60, '보던 위치가 그대로');
  assert.ok(Math.abs(whole - 700000 - await sizeOf(cache)) < 60000, `폴더 용량이 줄어듦 ${whole} → ${await sizeOf(cache)}`);
  // 일부를 지운 폴더도 이어서 통째로 지울 수 있다
  await inputOf(cache).click();
  await page.click('#trashBtn');
  await page.click('.modal .btn.primary');
  await page.waitForFunction((p) => !document.querySelector(`#main input[data-key$="${p}"]`), cache);
  assert.ok(!fs.existsSync(cache), '남은 폴더째 지워짐');
  assert.strictEqual(await page.locator('.modal').count(), 0);
  assert.strictEqual(await where(), '정리 추천');
  await sound('폴더 줄 펼치기');

  await goTab('앱');
  // 앱 이름으로 찾기
  if (!(await page.locator('#searchBox.open').count())) await page.click('#searchBtn');
  await page.fill('#searchInput', 'old');
  await page.waitForFunction(() => document.querySelectorAll('.applist .cell').length === 1);
  await page.click('#searchClear');
  }

  /** where 안에서 이름이 n인 줄(카드)의 그림이 진짜 그림인지. 아이콘이면 false */
  const drawn = (scope, row, n) => page.waitForFunction(([sc, r, name]) => {
    const all = [...document.querySelectorAll(`${sc} ${r}`)].filter((x) => x.innerText.normalize('NFC').includes(name)); // 이름이 같은 파일이 여러 곳에 있으면 모두
    if (!all.length) return false;
    const real = (e) => { const i = e.querySelector('.thumb img'); return !!i && i.complete && i.naturalWidth / i.naturalHeight > 1.25 && i.naturalWidth / i.naturalHeight < 1.4 && !i.classList.contains('tiny'); };
    const left = all.find((e) => !real(e));
    if (left) left.scrollIntoView({ block: 'center' });
    return !left;
  }, [scope, row, n]).catch(() => { throw new Error(`미리보기가 나오지 않음: ${scope} ${n}`); });
  // ---------- 9. 디자인 · 문서 파일의 미리보기 ----------
  if (only === 'look') {
  const dir = path.join(home, 'Documents/시안');
  const files = fs.readdirSync(dir).map((n) => n.normalize('NFC')).filter((n) => !n.startsWith('그림 없는'));
  await page.click('.nav-item:has-text("파일 종류")');
  for (const x of ['psd', 'ai', 'png', 'mov', 'mp4', 'zip', 'bin']) if (await page.locator(`.tchip[data-ext="${x}"][aria-pressed="true"]`).count()) await page.click(`.tchip[data-ext="${x}"]`);
  for (const x of ['fig', 'sketch', 'xd', 'procreate', 'indd', 'afdesign', 'hwp', 'hwpx', 'dwg']) await page.click(`.tchip[data-ext="${x}"]`);
  await page.waitForFunction(() => document.querySelectorAll('.typelist label.row').length >= 12);
  for (const n of files) await drawn('.typelist', 'label.row', n);
  await settle(300);
  await shot('t9-look-list');
  await sound('디자인 파일 목록');
  // 크게 보기에서도 그림이 나오고, 그림이 없는 파일은 아이콘으로 나온다
  await page.locator('#zoom').evaluate((e) => { e.value = '45'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForSelector('.typelist .pcard');
  for (const n of files) await drawn('.typelist', '.pcard', n);
  await page.locator('.typelist .pcard').first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await settle(700);
  await shot('t9-look-cards');
  await sound('디자인 파일 크게 보기');
  for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: 900 }); await settle(300); await sound(`디자인 파일 크게 보기 ${w}`); await shot(`t9-look-cards-${w}`); }
  await page.setViewportSize({ width: 1160, height: 800 });
  // 다른 탭과 다른 보기, 폴더 화면에서도 똑같이
  await goTab('중복 파일');
  await drawn('#main', '.group-head', '쇼핑앱 화면.fig'); // 똑같은 파일끼리라 그림은 묶음 머리에 하나만 나온다
  await goTab('정리 추천');
  await page.click('.cat:has-text("오래된 다운로드") .cat-head');
  await drawn('#main', 'label.row', '쇼핑앱 화면.fig');
  await page.click('#viewSeg [data-mode="gallery"]');
  await page.locator('.strip .cellthumb', { hasText: '쇼핑앱' }).or(page.locator('.strip .cellthumb[title*="쇼핑앱"], .strip .cellthumb[aria-label*="쇼핑앱"]')).first().click();
  await page.waitForFunction(() => { const i = document.querySelector('.thumb.xl img'); return i && i.naturalWidth >= 400; });
  await settle(300);
  await shot('t9-look-gallery');
  await sound('갤러리 보기의 디자인 파일');
  await page.click('#viewSeg [data-mode="list"]');
  await page.click('.nav-item:has-text("파일 종류")');
  await page.locator('.typelist .pcard', { hasText: '용역 계약서.hwp' }).locator('[aria-label^="말끔에서"]').click();
  await page.waitForSelector('.sheet .row');
  for (const n of files) await drawn('.sheet', '.row', n);
  await settle(300);
  await shot('t9-look-folder');
  await sound('폴더 화면의 디자인 파일');
  // 폴더 화면에도 같은 크기 막대가 있고, 폴더는 안에 든 그림을 모아 보여준다
  const drag = (id, v) => page.locator(id).evaluate((e, x) => { e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, String(v));
  /** 폴더 카드에 안쪽 그림이 정말 나왔는지 */
  const faces = (scope, n, count) => page.waitForFunction(([sc, name, c]) => {
    const e = [...document.querySelectorAll(`${sc} .pcard`)].find((x) => x.querySelector('.name').innerText.normalize('NFC').startsWith(name));
    if (!e) return false;
    e.scrollIntoView({ block: 'center' });
    const im = [...e.querySelectorAll('.thumb.faces .face img')];
    const shot = e.querySelector('.pshot').getBoundingClientRect(); // 받아 오기만 한 것이 아니라 정말 칸을 채우는지
    const area = im.reduce((n, i) => { const r = i.getBoundingClientRect(); return n + r.width * r.height; }, 0);
    return im.length === c && im.every((i) => i.complete && i.naturalWidth > 60) && area > shot.width * shot.height * .85 && !!e.querySelector('.fmark');
  }, [scope, n, count]).catch(() => { throw new Error(`폴더 그림이 나오지 않음: ${scope} ${n}`); });
  const rowsBefore = await page.locator('.sheet-list .row').count();
  await drag('#sheetZoom', 20);
  await page.waitForSelector('.sheet .pcard');
  assert.strictEqual(await page.locator('.sheet-list .pcard').count(), rowsBefore, '폴더 화면: 모든 항목이 카드로');
  for (const n of files) await drawn('.sheet', '.pcard', n);
  await page.locator('.sheet .pcard .pshot').nth(0).click({ position: { x: 90, y: 60 } });
  await page.locator('.sheet .pcard .pshot').nth(2).click({ position: { x: 90, y: 60 }, modifiers: ['Shift'] });
  assert.strictEqual(await page.locator('.sheet .pcard.picked').count(), 3, '폴더 화면의 카드에서도 Shift로 한꺼번에');
  assert.match(await text('.sheet .info'), /^3개 선택/);
  await page.click('.sheet .fo-clear');
  await settle(500);
  await shot('t9-look-folder-cards');
  await sound('폴더 화면 크게 보기');
  // 한 단계 위로 가면 "시안" 폴더가 카드 하나로 나오고, 두 번 누르면 들어간다
  await page.locator('.crumbs button').nth(-2).click();
  await page.waitForFunction(() => [...document.querySelectorAll('.sheet .pcard .name')].some((x) => x.innerText.normalize('NFC') === '시안'));
  await faces('.sheet', '시안', 4);
  await settle(400);
  await shot('t9-look-folder-faces');
  for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: 800 }); await settle(300); await sound(`폴더 화면 크게 보기 ${w}`); }
  await page.setViewportSize({ width: 1160, height: 800 });
  await page.locator('.sheet .pcard', { hasText: '시안' }).first().locator('.pmeta .name').dblclick();
  await page.waitForFunction((n) => document.querySelectorAll('.sheet-list .pcard').length === n, rowsBefore);
  await drag('#sheetZoom', 0);
  await page.waitForFunction((n) => document.querySelectorAll('.sheet-list .row').length === n, rowsBefore);
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });

  // 정리 추천: 막대를 끌면 카드로. 고르기, Shift, 폴더 열기, 되돌리기까지
  await goTab('정리 추천');
  const reco = page.locator('.cat', { hasText: '오래된 다운로드' });
  const items = await reco.locator('label.row').count();
  await drag('#zoom', 16);
  await page.waitForSelector('.cat .pcard');
  assert.strictEqual(await reco.locator('.pcard').count(), items, '정리 추천: 모든 항목이 카드로');
  await drawn('#main', '.pcard', '쇼핑앱 화면.fig');
  await faces('#main', '여행 사진 모음', 3);
  await reco.locator('.pcard .pshot').nth(0).click({ position: { x: 90, y: 60 } });
  await reco.locator('.pcard .pshot').nth(2).click({ position: { x: 90, y: 60 }, modifiers: ['Shift'] });
  assert.strictEqual(await reco.locator('.pcard.picked').count(), 3, '정리 추천의 카드에서도 Shift로 한꺼번에');
  await page.click('#cmdbar .p-clear');
  await settle(500);
  await shot('t9-look-reco-cards');
  await sound('정리 추천 크게 보기');
  await drag('#zoom', 60);
  await drawn('#main', '.pcard', '쇼핑앱 화면.fig');
  await settle(500);
  await shot('t9-look-reco-big');
  await sound('정리 추천 아주 크게 보기');
  for (const w of [900, 1040, 1700]) { await page.setViewportSize({ width: w, height: 800 }); await settle(300); await sound(`정리 추천 크게 보기 ${w}`); if (w === 900) await shot('t9-look-reco-900'); }
  await page.setViewportSize({ width: 1160, height: 800 });
  await reco.locator('.pcard', { hasText: '여행 사진 모음' }).locator('.pmeta .name').dblclick();
  await page.waitForSelector('.sheet .row');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });
  // 앱이 쌓은 임시 폴더뿐인 묶음은 볼 그림이 없으니 목록 그대로
  if (!(await page.locator('.cat:has-text("앱 임시 파일") .cat-body').count())) await page.click('.cat:has-text("앱 임시 파일") .cat-head');
  assert.ok(await page.locator('.cat:has-text("앱 임시 파일") label.row').count() > 0);
  await page.click('.cat:has-text("앱 임시 파일") .cat-head');
  // 다른 보기에서는 막대가 없고, 갤러리에서도 폴더 그림이 나온다
  await page.click('#viewSeg [data-mode="gallery"]');
  assert.ok(await page.locator('#zoomBox').isHidden());
  await page.locator('.strip .cellthumb[title^="여행 사진 모음"]').first().click();
  await page.waitForFunction(() => { const im = [...document.querySelectorAll('.stage .thumb.xl.faces .face img')]; return im.length === 3 && im.every((i) => { const r = i.getBoundingClientRect(); return r.width > 100 && r.height > 80; }); });
  await settle(300);
  await shot('t9-look-gallery-folder');
  await sound('갤러리 보기의 폴더');
  await page.click('#viewSeg [data-mode="list"]');
  await page.waitForSelector('.cat .pcard'); // 크기는 그대로 기억한다
  await drag('#zoom', 0);
  await page.waitForFunction((n) => document.querySelectorAll('.cat.open label.row').length >= n, items);
  assert.strictEqual(await reco.locator('label.row').count(), items, '맨 왼쪽이면 다시 목록');

  // 중복 파일: 묶음의 그림이 커지고, 버튼 자리는 그대로
  await goTab('중복 파일');
  const acts = () => page.locator('.group-head .gacts').evaluateAll((els) => els.slice(0, 4).map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.right), Math.round(r.height)]; }));
  const wasActs = await acts(); const dupRows = await page.locator('.group label.row').count();
  await drag('#zoom', 45);
  await page.waitForSelector('.group.big .pshot');
  assert.deepStrictEqual(await acts(), wasActs, '중복 파일: 묶음 버튼이 같은 자리');
  assert.strictEqual(await page.locator('.group label.row').count(), dupRows);
  await drawn('#main', '.group', '쇼핑앱 화면.fig');
  await settle(500);
  await shot('t9-look-dups-big');
  await sound('중복 파일 크게 보기');
  await drag('#zoom', 100);
  for (const w of [900, 1040, 1700]) { await page.setViewportSize({ width: w, height: 800 }); await settle(300); await sound(`중복 파일 아주 크게 보기 ${w}`); await shot(`t9-look-dups-${w}`); }
  await page.setViewportSize({ width: 1160, height: 800 });
  await page.setViewportSize({ width: 900, height: 800 }); await settle(300);
  assert.deepStrictEqual(await page.locator('.grows .chip').evaluateAll((els) => els.filter((e) => e.innerText === '같은 이름' && e.scrollWidth > e.clientWidth + 1).length), 0, '꼬리표가 잘리지 않음');
  await page.setViewportSize({ width: 1160, height: 800 });
  await drag('#zoom', 0);
  await page.waitForFunction(() => !document.querySelector('.group.big'));
  // 눈 버튼: 맥에서는 꺼낸 그림을 훑어보기 창으로 보여준다
  if (process.platform === 'darwin') for (const n of ['쇼핑앱 화면.fig', '그림 없는 파일.fig']) assert.strictEqual(await page.evaluate((p) => window.api.preview(p), path.join(dir, n)), true, n);
  }

  // ---------- 10. 동영상: 한 장면 미리보기와 말끔 안에서 재생 ----------
  if (only === 'video') {
  const slide = (v) => page.locator('#zoom').evaluate((e, x) => { e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, v);
  const reels = ['제품 소개.webm', '회의 녹화.mkv', '공연 실황.mkv', '옛날 비디오.mkv', '가족 여행.avi', '강의 녹화.wmv', '옛날 플래시.flv', '방송 녹화.mpg'];
  await page.click('.nav-item:has-text("파일 종류")');
  for (const x of ['psd', 'ai', 'png', 'mov', 'mp4', 'zip', 'bin']) if (await page.locator(`.tchip[data-ext="${x}"][aria-pressed="true"]`).count()) await page.click(`.tchip[data-ext="${x}"]`);
  for (const x of ['webm', 'mkv', 'avi', 'wmv', 'flv', 'mpg']) await page.click(`.tchip[data-ext="${x}"]`);
  await page.waitForFunction(() => document.querySelectorAll('.typelist label.row').length === 13);
  for (const n of reels) await drawn('.typelist', 'label.row', n);
  await slide('8');
  await page.waitForSelector('.typelist .pcard');
  for (const n of reels) await drawn('.typelist', '.pcard', n);
  // 까만 첫 장면이 아니다
  for (const n of reels) {
    const bright = await page.locator('.typelist .pcard', { hasText: n }).first().locator('.thumb img').evaluate((i) => { const c = new OffscreenCanvas(8, 8).getContext('2d'); c.drawImage(i, 0, 0, 8, 8); return Math.max(...c.getImageData(0, 0, 8, 8).data.filter((_v, k) => k % 4 !== 3)); });
    assert.ok(bright > 80, `${n}: 까만 장면이 아님 (${bright})`);
  }
  // 아이폰 방식은 맥의 해독 장치가 있어야 나온다. 화면 밖이면 그림을 부탁하지 않으므로, 보이는 곳으로 옮긴 뒤 상태를 적어 둔다
  const phone = page.locator('.typelist .pcard', { hasText: '아이폰 촬영본' });
  const early = await phone.evaluate((e) => { const b = e.getBoundingClientRect(); return `${b.top > 0 && b.bottom < innerHeight ? '화면 안' : '화면 밖'} · 그림 ${e.querySelectorAll('.thumb img').length}개`; });
  await phone.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const seen = await phone.locator('.thumb img').evaluate((i) => new Promise((ok) => { const t0 = Date.now(); const look = () => (i.naturalWidth > 200 ? ok(true) : Date.now() - t0 > 15000 ? ok(false) : setTimeout(look, 100)); look(); }), null, { timeout: 5000 }).catch(() => false);
  console.log(`아이폰 방식(HEVC) mkv의 장면: ${seen} (옮기기 전: ${early})`);
  await page.locator('.typelist .pcard').first().evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await settle(600);
  await shot('t9-video-cards');
  await sound('동영상 크게 보기');
  await slide('0');
  await page.waitForSelector('.typelist label.row');

  const eye = async (n) => { const r = page.locator('.typelist label.row', { hasText: n }).last(); await r.hover(); await r.locator('[aria-label="미리보기"]').click(); await page.waitForSelector('.player'); await page.waitForFunction(() => !document.querySelector('.player').getAnimations().length); };
  const spot = () => page.evaluate(() => [...document.querySelectorAll('.player .btn, .player .ibtn, .player input')].map((b) => { const r = b.getBoundingClientRect(); return [r.x, r.y, r.width]; }));
  const same = (a, b, why) => assert.ok(a.length === b.length && a.flat().every((v, i) => Math.abs(v - b.flat()[i]) < 1), `${why}: ${JSON.stringify(a)} / ${JSON.stringify(b)}`);
  const at = () => page.locator('.pbar input:not(.level)').evaluate((e) => Number(e.value));
  const past = (t) => page.waitForFunction((x) => Number(document.querySelector('.pbar input:not(.level)').value) > x, t);
  /** 재생 화면에 정말 그림이 그려졌는지 */
  const lit = () => page.waitForFunction(() => { const v = document.querySelector('.player video'); if (v) return v.videoWidth === 320 && v.readyState > 1 && !v.seeking; const e = document.querySelector('.player canvas'); if (!e) return false; const c = new OffscreenCanvas(8, 8).getContext('2d'); c.drawImage(e, 0, 0, 8, 8); return Math.max(...c.getImageData(0, 0, 8, 8).data.filter((_v, k) => k % 4 !== 3)) > 80; });
  const shut = async (key) => { await page.keyboard.press(key); await page.waitForSelector('.player', { state: 'detached' }); };
  // 새 형식이든 옛날 형식이든 같은 창, 같은 버튼, 같은 단축키
  let place = null;
  for (const n of reels) {
    await eye(n);
    const before = await spot();
    if (place) same(before, place, `${n}: 버튼이 다른 동영상과 같은 자리`);
    place = before;
    await past(0.7); await lit();
    same(await spot(), before, `${n}: 불러온 뒤에도 버튼이 제자리`);
    assert.match(await text('.player .sub'), /^0:02 · 320×240 · ~\/(Movies\/영상|Downloads)$/, n);
    assert.strictEqual(await text('.player .why'), '', `${n}: 소리까지 나옴`);
    // 일시정지하면 멈추고, 다시 누르면 이어진다
    await page.click('.player .screen');
    await page.waitForSelector('.pbar [aria-label="재생"]');
    const still = await at(); await settle(400);
    assert.ok(Math.abs(await at() - still) < 0.12, `${n}: 멈춤`);
    // 원하는 곳으로 넘기면 멈춘 채로 그 장면이 나온다
    await page.locator('.pbar input:not(.level)').evaluate((e) => { e.value = '1.6'; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); });
    await settle(300); await lit(); // 앞 그림이 아니라 옮긴 곳의 그림을 본다. 이 동영상들은 첫머리만 까맣다
    assert.ok(Math.abs(await at() - 1.6) < 0.2, `${n}: 1.6초로 (${await at()})`);
    if (n === '가족 여행.avi') {
      await shot('t9-video-play');
      await sound('동영상 재생 창');
      for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: 720 }); await settle(200); await sound(`동영상 재생 창 ${w}`); await shot(`t9-video-play-${w}`); }
      await page.setViewportSize({ width: 1160, height: 800 });
      // 화살표로 앞뒤, 소리 끄기와 크기
      await page.keyboard.press('ArrowLeft'); await settle(200);
      assert.ok(await at() < 0.2, '왼쪽 화살표로 뒤로');
      await page.click('.pbar [aria-label="소리 끄기"]');
      assert.strictEqual(await page.locator('.pbar .level').inputValue(), '0');
      await page.click('.pbar [aria-label="소리 켜기"]');
      assert.strictEqual(await page.locator('.pbar .level').inputValue(), '1');
    }
    // 끝까지 가면 멈추고, 다시 누르면 처음부터
    if (n === '강의 녹화.wmv' || n === '회의 녹화.mkv') {
      await page.click('.pbar [aria-label="재생"]');
      await page.waitForSelector('.pbar [aria-label="재생"]'); // 끝에 닿으면 단추가 되돌아온다
      await page.waitForFunction(() => Number(document.querySelector('.pbar input:not(.level)').value) > 2.2);
      await page.click('.pbar [aria-label="재생"]');
      await page.waitForFunction(() => { const t = Number(document.querySelector('.pbar input:not(.level)').value); return t > 0.1 && t < 1.5; });
    }
    if (n === '회의 녹화.mkv') {
      const src = await page.locator('.player video').getAttribute('src');
      await shut('Space');
      // 창을 닫은 뒤에는 그 주소로 파일을 읽을 수 없다. 주소를 조금 바꿔, 재생기가 기억해 둔 것이 아니라 앱이 새로 건네는지 본다
      const reach = (u) => page.evaluate((x) => new Promise((ok) => { const v = document.createElement('video'); v.onloadedmetadata = () => ok(true); v.onerror = () => ok(false); v.src = x; }), u);
      assert.strictEqual(await reach(`${src}?다시`), false, '닫은 뒤에는 읽을 수 없음');
    } else await shut(n.endsWith('avi') ? 'Escape' : 'Space');
  }
  assert.ok(await page.locator('.typelist label.row').count() === 13 && (await where()) === '파일 종류', '닫으면 보던 자리 그대로');
  // 목록에 없는 파일은 재생하지 않는다
  for (const x of ['mkv', 'avi']) assert.strictEqual(await page.evaluate((p) => window.api.preview(p), path.join(home, `Library/몰래.${x}`)), false);
  assert.strictEqual(await page.evaluate((p) => new Promise((ok) => { window.api.onFilm((m) => { if (m.id === 9999) ok(m.t); }); window.api.filmOpen(9999, p, 3); }), path.join(home, 'Library/몰래.avi')), 'cannot');
  // 깨진 파일은 까닭과 다음에 할 일을 알려 준다
  await eye('깨진 파일.wmv');
  await page.waitForSelector('.player .cannot');
  assert.strictEqual(await page.locator('.player video, .player canvas').count(), 0);
  same(await spot(), place, '재생할 수 없어도 버튼은 같은 자리');
  await settle(300);
  await shot('t9-video-cannot');
  await sound('재생할 수 없는 동영상');
  await page.click('.player [aria-label="닫기"]');
  await page.waitForSelector('.player', { state: 'detached' });
  // 다른 탭: 중복 파일, 정리 추천, 갤러리의 스페이스, 폴더 화면
  await goTab('중복 파일');
  await drawn('#main', '.group-head', '제품 소개.webm');
  await goTab('정리 추천');
  await page.click('.cat:has-text("오래된 다운로드") .cat-head');
  for (const n of ['제품 소개.webm', '가족 여행.avi']) await drawn('#main', 'label.row', n);
  await page.click('#viewSeg [data-mode="gallery"]');
  await page.locator('.strip .cellthumb[title*="가족 여행"]').first().click();
  await page.waitForFunction(() => { const i = document.querySelector('.thumb.xl img'); return i && i.naturalWidth === 320; });
  await page.keyboard.press('Space');
  await page.waitForSelector('.player canvas');
  await past(0.3);
  await shut('Space');
  await page.locator('.detail [aria-label^="말끔에서"]').click();
  await page.waitForSelector('.sheet .row');
  await drawn('.sheet', '.row', '가족 여행.avi');
  const inFolder = page.locator('.sheet .row', { hasText: '가족 여행.avi' });
  await inFolder.hover(); await inFolder.locator('[aria-label="미리보기"]').click();
  await page.waitForSelector('.player canvas');
  await shut('Escape');
  assert.ok(await page.locator('.sheet .row').count(), '재생 창만 닫히고 폴더 화면은 남는다');
  await page.keyboard.press('Escape');
  await page.click('#viewSeg [data-mode="list"]');
  }

  // ---------- 8. 검색 ----------
  if (only === 'find') {
  const old = path.join(home, 'Downloads/2023 목업 자료');
  const mug = path.join(old, '제품/컵/white_mug_front.png');
  const names = () => page.locator('#main label.row .name').allInnerTexts();
  const inputOf = (p) => page.locator(`#main input[data-key$="${p}"]`);
  const rowOf = (p) => page.locator('#main label.row').filter({ has: page.locator(`input[data-key$="${p}"]`) });
  const search = async (q) => { if (!(await page.locator('#searchBox.open').count())) await page.click('#searchBtn'); await page.fill('#searchInput', q); };
  const found = (n) => page.waitForFunction((k) => { const t = document.querySelector('#toolbar .sub'); return t && t.innerText.trim() === `검색 결과 ${k}개`; }, n);
  await goTab('정리 추천');
  // 이름 가운데 글자로, 폴더 안에 든 것까지. 대문자와 소문자는 가리지 않는다
  await search('mug');
  await found(2);
  assert.deepStrictEqual((await names()).sort(), ['set-MUG-04.zip', 'white_mug_front.png']);
  assert.strictEqual(await inputOf(old).count(), 0, '이름이 맞지 않는 바깥 폴더는 나오지 않음');
  assert.match(await page.locator('#main label.row', { hasText: 'white_mug' }).locator('.dir').innerText(), /Downloads\/2023 목업 자료\/제품\/컵$/, '어디에 있는지 보여줌');
  assert.strictEqual(await page.evaluate(() => document.activeElement.id), 'searchInput', '결과가 나와도 계속 글자를 칠 수 있음');
  await settle(400);
  await shot('t8-find');
  await sound('폴더 안까지 검색');
  for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: 720 }); await settle(200); await sound(`폴더 안까지 검색 ${w}`); await shot(`t8-find-${w}`); }
  await page.setViewportSize({ width: 1160, height: 800 });
  // 자모로 나뉘어 적힌 한글 이름, 여러 낱말, 우리말 폴더 이름
  await search('머그컵'); await found(1);
  await search('컵 mug'); await found(1);
  await search('다운로드 front'); await found(1);
  await search('목업'); await found(1);
  assert.strictEqual(await inputOf(old).count(), 1, '폴더 이름이 맞으면 폴더 하나로');
  // 다른 보기에서도 같은 결과
  await search('mug'); await found(2);
  await page.click('#viewSeg [data-mode="columns"]');
  await page.waitForFunction(() => document.querySelectorAll('.col')[1].querySelectorAll('.crow').length === 2);
  await page.click('#viewSeg [data-mode="gallery"]');
  await page.waitForFunction(() => document.querySelectorAll('.strip .cellthumb').length === 2);
  await page.click('#viewSeg [data-mode="list"]');
  // 찾은 것을 고른 채 검색을 지우면, 폴더 줄에 안에서 고른 개수가 남는다
  await inputOf(mug).click();
  assert.match(await text('#cmdbar .info b'), /^1개 선택$/);
  await search('');
  for (let i = 0; i < 20 && !(await inputOf(old).count()); i++) { const shut = page.locator('.cat:not(.open) .cat-head').first(); if (!(await shut.count())) break; await shut.click(); }
  assert.match(await rowOf(old).innerText(), /안에서 1개 선택/);
  assert.ok(!/다른 탭/.test(await text('#cmdbar .info')), '안에서 고른 것은 이 탭의 것');
  // 폴더째 고른 뒤, 검색으로 찾은 하나만 끄면 그것만 남긴다
  await inputOf(old).click();
  await search('white_mug'); await found(1);
  assert.ok(await inputOf(mug).isChecked(), '폴더째 고르면 안에서 찾은 것도 고른 것');
  await inputOf(mug).click();
  await page.waitForFunction((p) => !document.querySelector(`#main input[data-key$="${p}"]`).checked, mug);
  await search('mug'); await found(2);
  assert.ok(await inputOf(path.join(old, '제품/set-MUG-04.zip')).isChecked(), '나머지는 고른 그대로');
  await page.click('#cmdbar .p-clear');
  // 지워도 검색 결과 그 자리에
  await inputOf(mug).click();
  await page.click('#trashBtn');
  await page.click('.modal .btn.primary');
  await found(1);
  assert.ok(!fs.existsSync(mug) && fs.existsSync(path.join(old, '제품/컵/plate.png')));
  assert.strictEqual(await where(), '정리 추천');
  assert.strictEqual(await page.inputValue('#searchInput'), 'mug');
  // 남은 폴더도 이어서 지울 수 있다
  await search('목업'); await found(1);
  await inputOf(old).hover();
  // 폴더 화면 안에서도 안쪽까지 찾는다
  await rowOf(old).locator('[aria-label^="말끔에서"]').click();
  await page.waitForSelector('.sheet .row');
  await page.fill('#folderSearch', '머그');
  await page.waitForFunction(() => document.querySelectorAll('.sheet-list .row').length === 1 && /검색 결과 1개$/.test(document.querySelector('.sheet-top .sub').innerText));
  assert.match(await text('.sheet-list .row .dir'), /^제품$/);
  await page.locator('#folderSearch').pressSequentially('컵 시');
  assert.strictEqual(await page.inputValue('#folderSearch'), '머그컵 시', '다시 그려져도 치던 글자가 그대로');
  await page.waitForFunction(() => document.querySelectorAll('.sheet-list .row').length === 1);
  await page.locator('.sheet-list .row input').click();
  assert.match(await text('.sheet .info'), /^1개 선택/);
  await settle(400);
  await shot('t8-find-folder');
  await sound('폴더 화면 검색');
  for (const w of [900, 1700]) { await page.setViewportSize({ width: w, height: 720 }); await settle(200); await sound(`폴더 화면 검색 ${w}`); await shot(`t8-find-folder-${w}`); }
  await page.setViewportSize({ width: 1160, height: 800 });
  await page.fill('#folderSearch', 'zzz');
  await page.waitForSelector('.sheet-list .t:has-text("맞는 이름이 이 폴더 안에 없어요")');
  await page.press('#folderSearch', 'Escape');
  assert.strictEqual(await page.inputValue('#folderSearch'), '');
  assert.ok(await page.locator('.sheet').count(), 'Esc는 검색어부터 지움');
  assert.match(await text('.sheet .info'), /^1개 선택/, '검색을 지워도 고른 것은 그대로');
  await page.click('#folderPickBtn');
  await page.click('.modal .btn.primary');
  await page.waitForFunction(() => /고른 항목 없음/.test(document.querySelector('.sheet .info').innerText));
  assert.ok(!fs.existsSync(path.join(old, '제품', '머그컵 시안.psd'.normalize('NFD'))) && fs.existsSync(path.join(old, '제품/set-MUG-04.zip')));
  await page.keyboard.press('Escape');
  await page.waitForSelector('.sheet', { state: 'detached' });

  // 이 탭에 없는 파일이면 어디서 찾을 수 있는지 알려 주고, 한 번에 옮겨 간다
  await goTab('중복 파일');
  await search('set-mug');
  await page.waitForSelector('#main .empty h2');
  assert.deepStrictEqual(await page.locator('#cmdbar .p-rec, #cmdbar .p-new').evaluateAll((els) => els.map((b) => b.disabled)), [true, true], '고를 것이 없으면 버튼이 흐림');
  const mid = await page.locator('#main .empty').evaluate((e) => { const c = (x) => { const r = x.getBoundingClientRect(); return r.left + r.width / 2; }; const b = [...e.querySelectorAll('.actions-row .btn')].map((x) => x.getBoundingClientRect()); return Math.abs(c(e.querySelector('h2')) - (b[0].left + b[b.length - 1].right) / 2); });
  assert.ok(mid < 2, `빈 화면의 버튼이 가운데 (${mid})`);
  await settle(300);
  await shot('t8-find-none');
  await page.click('#searchTypes');
  assert.strictEqual(await where(), '파일 종류');
  await page.waitForSelector('.typelist label.row:has-text("set-MUG-04.zip")');
  assert.match(await text('#toolbar .sub'), /^검색 결과 1개$/);
  assert.match(await text('.tl-title'), /모든 확장자/);
  assert.strictEqual(await page.locator('.typelist label.row').count(), 1);
  await settle(300);
  await shot('t8-find-types');
  await sound('모든 확장자에서 검색');
  // 고른 확장자에 없으면 그렇다고 알려 준다
  await search('');
  await page.click('.tchip[data-ext="psd"]');
  await search('set-mug');
  await page.click('#allExts');
  await page.waitForSelector('.typelist label.row:has-text("set-MUG-04.zip")');
  await search('');
  await page.waitForFunction(() => !document.querySelector('.typelist label.row'));
  }
}

module.exports = { checkTabs, soundOn, TAB_PARTS };
