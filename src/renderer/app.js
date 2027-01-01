'use strict';
/* 말끔 — 화면 동작. 프레임워크 없이 작성했고, 파일 이름은 항상 textContent로만 넣는다.
   흐름: ① 검사 → ② 고르기 → ③ 비우기  (설계 기준은 저장소 맨 위 DESIGN.md) */
(() => {
  const api = window.api;
  const $ = (id) => document.getElementById(id);

  const S = {
    disk: { total: 0, free: 0, home: '' },
    view: 'home',
    roots: [],            // 비어 있으면 홈 폴더 전체
    minDupSize: 1000 * 1000,
    scanning: false,
    progress: null,
    result: null,
    error: null,
    selected: new Map(),  // 경로 → 크기
    done: null,           // 방금 끝낸 정리: { count, freed, freeBefore, emptied, freeAfter }
    dupShown: 40,
    openCats: new Set(),
    catShown: {},
    sort: { key: 'size', dir: -1 }, // 정렬 기준: name · size · kind · date, 방향: 1 오름차순 / -1 내림차순
    busy: false,
    animate: true,
    mode: 'list',         // 보기 방식: list(목록) · columns(계층) · gallery(갤러리)
    query: '',            // 검색어
    searchOpen: false,
    cur: { dups: {}, reco: {} }, // 계층 · 갤러리에서 지금 보고 있는 묶음과 항목
    restoring: false,     // 지난 검사 결과를 불러오는 중
    scannedAt: null,      // 지난 검사 결과를 보여줄 때, 그 검사를 한 시각 (방금 검사했으면 null)
    update: null,         // 새 버전 { version }
    moving: null,         // 휴지통으로 옮기는 중의 진행 { done, total }
  };
  const SAFE_HINT = '중복 사본, 설치 파일, 앱 임시 파일처럼 없어도 되는 것들이에요.';

  // ---------- 작은 도구들 ----------
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v; // CSP가 인라인 style 속성을 막으므로 CSSOM으로 지정
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'checked' || k === 'disabled' || k === 'hidden' || k === 'indeterminate') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid).normalize('NFC'))); // 자모로 나뉘어 적힌 한글 이름도 온전한 글자로 보인다
    }
    return el;
  }
  const NS = 'http://www.w3.org/2000/svg';
  function icon(name, cls) {
    const s = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.75', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
    if (cls) s.setAttribute('class', cls);
    for (const [tag, attrs] of window.ICONS[name] || []) {
      const el = document.createElementNS(NS, tag);
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
      s.append(el);
    }
    return s;
  }
  function fmt(bytes) {
    if (!bytes || bytes < 0) return '0KB';
    if (bytes < 1000) return '1KB'; // 내용이 있는 파일을 0으로 보여주지 않는다 (Finder처럼 올림)
    const u = ['KB', 'MB', 'GB', 'TB'];
    let v = bytes / 1000;
    let i = 0;
    while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
    const digits = v >= 100 || i === 0 ? 0 : v >= 10 ? 1 : i >= 2 ? 2 : 1;
    return v.toFixed(digits).replace(/\.0+$/, '') + u[i];
  }
  // 큰 숫자 표시용: 숫자와 단위를 따로 꾸밀 수 있게 나눈다
  function bigNum(cls, text) {
    const m = text.match(/^([\d.]+)(\D+)$/) || [null, text, ''];
    return h('span', { class: cls }, m[1], h('small', {}, m[2]));
  }
  const nf = new Intl.NumberFormat('ko-KR');
  function fmtDate(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`;
  }
  function tilde(dir) {
    const home = S.disk.home;
    return home && (dir === home || dir.startsWith(home + '/')) ? '~' + dir.slice(home.length) : dir;
  }
  function split(p) {
    const i = p.lastIndexOf('/');
    return { dir: tilde(p.slice(0, i) || '/'), name: p.slice(i + 1) };
  }
  const selTotal = (sel = S.selected) => { let n = 0; for (const v of sel.values()) n += v; return n; };
  /** "모음에 든 것이거나, 모음에 든 폴더 안에 있는지" 알려 주는 함수. 부모 폴더를 거슬러 올라가며 찾아 수만 개여도 빠르다. */
  function coveredFn(set) {
    return (p) => {
      if (set.has(p)) return true;
      for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) if (set.has(p.slice(0, i))) return true;
      return false;
    };
  }
  /** 하나만 남기고 지웠을 때 실제로 늘어나는 용량. 원본과 공간을 나눠 쓰는 사본(clone 번호가 같은 것)은 한 덩어리로 센다. */
  function realWaste(size, files) {
    const ids = new Set(); let n = 0;
    for (const f of files) { if (!f.clone) n++; else if (!ids.has(f.clone)) { ids.add(f.clone); n++; } }
    return size * Math.max(0, n - 1);
  }
  /** 고른 것을 모두 지웠을 때 실제로 늘어나는 용량과, 공간을 나눠 써서 늘지 않는 사본 수 */
  function selGain(sel = S.selected) {
    let real = selTotal(sel); let shared = 0;
    for (const g of S.result ? S.result.groups : []) {
      const fam = new Map();
      for (const f of g.files) if (f.clone) { const x = fam.get(f.clone) || { all: 0, sel: 0 }; x.all++; if (sel.has(f.path)) x.sel++; fam.set(f.clone, x); }
      for (const x of fam.values()) {
        if (x.all < 2 || !x.sel) continue;
        const wasted = x.sel === x.all ? x.sel - 1 : x.sel;
        real -= wasted * g.size; shared += wasted;
      }
    }
    return { real: Math.max(0, real), shared };
  }
  function agoWord(ms) {
    const min = Math.floor((Date.now() - ms) / 60000);
    if (min < 60) return '조금 전';
    if (min < 60 * 24) return `${Math.floor(min / 60)}시간 전`;
    return `${nf.format(Math.floor(min / 1440))}일 전`;
  }

  // ---------- 파일의 실제 모습 (미리보기 그림 · 맥 파일 아이콘) ----------
  const thumbCache = new Map(); // 크기:경로 → data URL (없으면 null)
  const thumbLast = new Map(); // 경로 → 마지막으로 받은 그림. 더 큰 그림을 기다리는 동안 이것을 보여준다
  let thumbBytes = 0;
  const thumbWatch = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbWatch.unobserve(e.target);
      if (e.target.dataset.faces) loadFaces(e.target); else loadThumb(e.target);
    }
  }, { rootMargin: '200px' });
  function paintThumb(el, url) {
    if (!url) return;
    // 미리보기가 없는 파일은 작은 아이콘만 온다. 크게 늘려 흐려지지 않게 제 크기로 보여준다
    el.replaceChildren(h('img', { src: url, alt: '', draggable: 'false', onload: (e) => { if (el.dataset.size > 72 && thumbCache.get(`${el.dataset.size}:${el.dataset.path}`) === url && e.target.naturalWidth <= 128) e.target.classList.add('tiny'); } }));
    el.classList.add('has-img');
  }
  async function loadThumb(el) {
    const url = await fetchThumb(el.dataset.path, el.dataset.size);
    if (el.isConnected) paintThumb(el, url);
  }
  async function fetchThumb(path, size) {
    const key = `${size}:${path}`;
    if (!thumbCache.has(key)) {
      let url = null;
      try { url = await api.thumb(path, Number(size)); } catch { /* 기본 아이콘 유지 */ }
      thumbCache.set(key, url);
      if (url) { thumbBytes += url.length; thumbLast.set(path, key); }
      // 오래된 그림부터 잊어 메모리가 끝없이 늘지 않게 한다 (크게 보면 한 장이 수백 KB라 용량으로도 센다)
      while (thumbCache.size > 1500 || (thumbBytes > 150e6 && thumbCache.size > 40)) {
        const [old, u] = thumbCache.entries().next().value;
        thumbCache.delete(old); if (u) thumbBytes -= u.length;
        const p = old.slice(old.indexOf(':') + 1); if (thumbLast.get(p) === old) thumbLast.delete(p);
      }
    }
    return thumbCache.get(key);
  }
  function thumb(path, isDir, cls, size = 72) {
    const el = h('span', { class: 'thumb ' + (cls || ''), 'data-path': path, 'data-size': String(size) }, icon(isDir ? 'folder' : 'file'));
    const key = `${size}:${path}`;
    if (thumbCache.has(key)) paintThumb(el, thumbCache.get(key));
    else {
      if (size > 72 && thumbLast.has(path)) paintThumb(el, thumbCache.get(thumbLast.get(path)));
      thumbWatch.observe(el);
    }
    return el;
  }

  // 폴더의 그림: 안에 든 사진 · 동영상 · 문서 몇 장을 모아 보여준다. 그릴 만한 것이 없으면 폴더 모양 그대로 둔다
  const FACES = new Map(); // 폴더 → 안쪽 파일 경로들
  const faceLine = []; let faceBusy = 0;
  function askFaces(dir) {
    return new Promise((ok) => {
      const run = async () => { faceBusy++; const r = await api.folderFaces(dir).catch(() => []); faceBusy--; ok(r); const n = faceLine.pop(); if (n) n(); }; // 방금 화면에 들어온 것부터
      if (faceBusy < 3) run(); else faceLine.push(run);
    });
  }
  async function loadFaces(el) {
    const dir = el.dataset.faces;
    if (!FACES.has(dir)) { const r = await realPics(await askFaces(dir), faceRes(el)); if (FACES.size > 800) FACES.delete(FACES.keys().next().value); FACES.set(dir, r); }
    if (el.isConnected) paintFaces(el, FACES.get(dir));
  }
  const faceRes = (el) => Math.max(144, Math.round(el.dataset.res / 2));
  /** 그림이 정말 나오는 것만 네 장까지. 아이콘뿐인 파일이 자리를 차지하지 않게 */
  async function realPics(list, size) {
    const good = [];
    for (const p of list) {
      const url = await fetchThumb(p, size);
      const im = new Image(); im.src = url || '';
      if (url && await im.decode().then(() => im.naturalWidth > 128 || im.naturalHeight > 128, () => false)) good.push(p);
      if (good.length === 4) break;
    }
    return good;
  }
  function paintFaces(el, list) {
    if (!list.length) return;
    const n = list.length;
    el.classList.add('faces', `n${n}`);
    el.replaceChildren(...list.map((p) => thumb(p, false, 'face', n === 1 ? Number(el.dataset.res) : faceRes(el))), h('span', { class: 'fmark' }, icon('folder')));
  }
  function folderThumb(dir, cls, size) {
    const el = h('span', { class: 'thumb ' + cls, 'data-faces': dir, 'data-res': String(size) }, icon('folder'));
    if (FACES.has(dir)) paintFaces(el, FACES.get(dir)); else thumbWatch.observe(el);
    return el;
  }

  // ---------- 알림 · 대화상자 ----------
  function toast(msg, action) {
    // 폴더 화면이 떠 있을 때는 아래쪽 버튼을 가리지 않게, 그 화면의 안내 자리에 적는다
    if (FO && FO.root.firstChild && !(action && action.must)) { folderNote(msg); return; }
    const t = h('div', { class: 'toast', role: 'status' }, h('span', {}, msg));
    if (action) t.append(h('button', { class: 'btn small', onclick: () => { t.remove(); action.run(); } }, action.label));
    $('toastRoot').replaceChildren(t);
    setTimeout(() => t.remove(), action ? 10000 : 4000);
  }
  /** steps: 번호를 붙여 보여줄 순서. {c}로 시작하면 앞 순서에 딸린 터미널 명령이고, 누르면 복사된다 */
  function stepList(steps) {
    const out = [];
    for (const s of steps) {
      if (!s.startsWith('{c}')) { out.push(h('li', {}, h('span', {}, s))); continue; }
      const cmd = s.slice(3);
      out[out.length - 1].append(h('button', { class: 'cmdcopy', type: 'button', title: '눌러서 복사하기', 'aria-label': `명령 복사: ${cmd.trim()}`, onclick: async () => { await api.copyText(cmd); toast('명령을 복사했어요. 터미널에 붙여 넣으세요.'); } }, h('code', {}, cmd.trim()), icon('copy')));
    }
    return h('ol', { class: 'steps' }, out);
  }
  function modal({ glyph = 'trash', tone = '', title, body, list, steps, after, stack, confirm, cancel = '취소', danger, extra }) {
    return new Promise((resolve) => {
      const close = (v) => { document.removeEventListener('keydown', onKey); ov.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') close(false); };
      const okBtn = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => close(true) }, confirm);
      const ov = h('div', { class: 'overlay', onclick: (e) => { if (e.target === ov) close(false); } },
        h('div', { class: 'modal' + (steps ? ' wide steps-on' : list ? ' wide' : ''), role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
          h('div', { class: 'orb ' + tone }, icon(glyph)),
          h('h2', {}, title),
          body && h('p', {}, body),
          steps && stepList(steps), after,
          list && h('ul', { class: stack ? 'stack' : '' }, list.map((r) => h('li', {}, h('span', { class: 'li-t' }, r.title, r.tag && h('span', { class: 'chipq' }, r.tag)), h('span', { class: 'li-s num' }, r.sub)))),
          h('div', { class: 'btns' }, cancel && h('button', { class: 'btn', onclick: () => close(false) }, cancel),
            extra && h('button', { class: 'btn', onclick: () => close('extra') }, extra), okBtn)));
      document.addEventListener('keydown', onKey);
      $('modalRoot').append(ov);
      okBtn.focus();
    });
  }

  // ---------- ① 검사 ----------
  /** 고른 것이 있으면 한 번 묻고 다시 검사한다. 지금 보던 탭에 그대로 머문다 */
  async function rescan() {
    if (S.scanning || S.busy || $('modalRoot').childElementCount) return;
    const n = S.selected.size;
    if (n && !(await modal({ glyph: 'again', title: '다시 검사할까요?', body: `고른 ${nf.format(n)}개의 선택이 풀려요. 파일은 지워지지 않아요.`, confirm: '다시 검사' }))) return;
    startScan();
  }
  async function startScan() {
    if (S.scanning || S.busy) return;
    S.had = !!S.result; // 중단하거나 실패하면 지난 결과로 되돌린다
    S.scanning = true; S.restoring = false; S.scannedAt = null; S.error = null; S.result = null; S.done = null; resetPhotos(); S.progress = { phase: 'walk', files: 0 };
    S.selected.clear(); S.dupShown = 40; S.catShown = {}; if (!['dups', 'reco', 'types', 'photos'].includes(S.view)) S.view = 'home'; S.animate = true;
    thumbCache.clear(); thumbLast.clear(); thumbBytes = 0; S.cur = { dups: {}, reco: {} };
    if (S.query) { S.query = ''; $('searchInput').value = ''; $('searchBox').classList.remove('has-text'); }
    render();
    await api.startScan({ roots: S.roots, minDupSize: S.minDupSize });
  }
  async function cancelScan() {
    await api.cancelScan();
    S.scanning = false; S.progress = null;
    if (S.had) await restoreScan(); else render();
  }
  api.onScanProgress((p) => { if (S.scanning) { S.progress = p; renderProgress(); } });
  api.onScanDone((r) => {
    S.scanning = false; S.progress = null; S.animate = true;
    if (r) takeResult(r);
    refreshDisk();
    render();
  });
  function takeResult(r) {
    S.result = r;
    SEC_CACHE.clear(); STEADY.clear(); KIDS.clear(); KID.clear(); OPEN.clear(); clearSeek();
    resetFilters();
    // 펼쳐 둔 묶음과 고른 확장자는, 새 결과에도 있으면 그대로 둔다
    for (const e of [...T.exts]) if (!(r.types || {})[e]) T.exts.delete(e);
    T.key = null; T.items = []; T.limit = 100;
    window.FILTER.nameKinds(r.typeGroups || []);
    S.openCats = new Set([...S.openCats].filter((id) => r.categories.some((c) => c.id === id)));
    resetPhotos(); lookAgain();
  }
  /** 휴지통을 볼 권한이 없어 못 본 채로 끝난 검사인지 */
  const blind = () => !!S.result && S.result.categories.some((c) => c.id === 'trash' && c.unknownSize);
  /** 권한을 켜고 돌아왔는지 살핀다 */
  async function lookAgain() {
    if (!blind()) return;
    const ok = await api.canSee().catch(() => false);
    if (ok !== S.canSee) { S.canSee = ok; if (['home', 'reco'].includes(S.view) && !S.scanning) renderMain(); }
  }
  window.addEventListener('focus', lookAgain);
  const unseen = () => (S.canSee ? '다시 검사 필요' : '권한 필요');
  /** 목록 위에 한 번에 하나만: 검사 실패 → 권한 → 새로 찾을 수 있는 것 */
  function topNote(kind) {
    const again = (label = '다시 검사') => h('button', { class: 'btn small', onclick: rescan }, label);
    const note = (ic, tone, bold, body, btn) => h('div', { class: 'banner' + tone, id: 'topNote' }, icon(ic), h('span', { class: 'grow' }, h('b', {}, bold), body), btn);
    if (S.error) return note('alert', '', '검사 중 문제가 생겼어요. ', S.error, again('다시 시도'));
    if (!S.result || (kind !== 'reco' && kind !== 'home')) return null;
    if (blind()) {
      return S.canSee ? note('check', ' note', '이제 권한이 켜졌어요. ', '다시 검사하면 휴지통과 그동안 못 본 폴더까지 찾아요.', again())
        : note('lock', '', '휴지통을 볼 권한이 없어요. ', '전체 디스크 접근 권한에서 Malkkeum을 켜 주세요. 이미 켜져 있으면 껐다 켜면 돼요. 말끔을 새 버전으로 바꾸면 꺼질 수 있어요.', h('button', { class: 'btn small', onclick: () => api.openPrivacySettings() }, '권한 설정 열기'));
    }
    if (kind === 'reco' && S.result.rules !== RULES) return note('spark', ' note', '새로 찾을 수 있는 항목이 생겼어요. ', '지금 목록은 예전 버전으로 검사한 결과예요. 다시 검사하면 함께 찾아요.', again());
    return null;
  }
  /** 검사하는 동안, 또는 지난 결과를 불러오는 동안 탭 안에 보여줄 것 */
  function waiting(what = '끝나면 여기에 결과가 나타나요.') {
    return [emptyState('search', S.scanning ? '검사하는 중이에요' : '지난 검사 결과를 불러오고 있어요', what), S.scanning && h('div', { class: 'box' }, h('div', { class: 'progress solo', id: 'progress' }))];
  }
  /** 어느 탭에서나 같은 자리에 두는 검사 버튼 */
  const scanBtn = () => (S.scanning ? h('button', { class: 'btn', id: 'stopBtn', onclick: cancelScan }, icon('stop'), '검사 중단')
    : S.result ? h('button', { class: 'btn', id: 'scanBtn', title: S.scannedAt ? `${agoWord(S.scannedAt)}에 검사한 결과예요` : null, onclick: rescan }, icon('again'), '다시 검사') : null);
  /** 앱을 열 때: 지난 검사 결과가 있으면 다시 검사하지 않고 이어서 보여준다. */
  async function restoreScan() {
    S.restoring = true; render();
    const saved = await api.restoreScan().catch(() => null);
    if (!S.restoring) return; // 기다리는 사이 새 검사를 시작했다
    S.restoring = false;
    if (saved) {
      takeResult(saved.result);
      S.scannedAt = saved.at;
      if (saved.minDupSize) S.minDupSize = saved.minDupSize;
      S.roots = saved.customRoots || [];
      recount();
    }
    S.animate = true;
    render();
  }
  api.onScanError((msg) => {
    S.scanning = false; S.progress = null; S.error = msg;
    if (S.had) restoreScan(); else render();
  });
  async function refreshDisk() {
    try { S.disk = await api.diskInfo(); } catch { /* 그대로 둠 */ }
    if (S.done && S.done.emptied && S.done.freeAfter == null) S.done.freeAfter = S.disk.free;
    if (S.view === 'home' && !S.scanning) renderMain();
  }

  // ---------- ② 고르기 ----------
  function toggle(path, size, on) {
    if (on) S.selected.set(path, size); else S.selected.delete(path);
  }
  /** 중복 묶음마다 남길 것만 두고 고른다. onlyShown이면 지금 검색 · 필터에 맞는 파일만 고른다. 고른 개수를 돌려준다 */
  function pickGroupCopies(g, rule, onlyShown) {
    const keep = rule === 'newest' ? [...g.files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0].path : g.keep;
    let n = 0;
    for (const f of g.files) {
      if (f.path === keep) { S.selected.delete(f.path); continue; }
      if (onlyShown && !hit('dups', f)) continue;
      // 프로젝트 폴더(git 저장소) 안의 파일은 자동으로 고르지 않는다
      if (f.repo) S.selected.delete(f.path); else { S.selected.set(f.path, f.size); n++; }
    }
    return n;
  }
  function selectDuplicates(rule, onlyShown) {
    let n = 0;
    for (const g of S.result.groups) if (g.wasted) n += pickGroupCopies(g, rule, onlyShown); // 모두 공간을 나눠 쓰는 묶음은 지워도 공간이 늘지 않아 뺀다
    return n;
  }
  // 지름길: 지워도 안전한 것만 한 번에 고른다 (중복 사본 + '지워도 안전' 묶음)
  function selectAllSafe() {
    selectDuplicates('keep');
    const keeps = new Set(S.result.groups.map((g) => g.keep)); // 묶음마다 남기기로 한 파일은 건드리지 않는다
    for (const c of S.result.categories) {
      if (c.safety === 'safe') for (const i of c.items) if (!keeps.has(i.path) && !i.repo) toggle(i.path, i.size, true);
    }
    render();
    toast(`안전한 항목 ${nf.format(S.selected.size)}개를 골랐어요. 바로 휴지통으로 옮길 수 있어요.`);
  }
  // 고른 항목이 어디서 왔는지 (확인 창에서 보여줄 내역)
  function selectionBreakdown(sel) {
    const src = new Map();
    for (const g of S.result.groups) for (const f of g.files) src.set(f.path, '중복 파일');
    for (const c of S.result.categories) for (const i of c.items) if (!src.has(i.path)) src.set(i.path, c.title);
    for (const g of P.groups) for (const f of g.files) if (!src.has(f.path)) src.set(f.path, '비슷한 사진');
    const above = (p) => { for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) { const t = src.get(p.slice(0, i)); if (t) return t; } return null; };
    const rows = new Map();
    for (const [p, size] of sel) {
      const k = src.get(p) || above(p) || kindOf(p, false);
      const r = rows.get(k) || { n: 0, size: 0 };
      r.n++; r.size += size;
      rows.set(k, r);
    }
    return [...rows].sort((a, b) => b[1].size - a[1].size)
      .map(([k, r]) => ({ title: k, sub: `${nf.format(r.n)}개 · ${fmt(r.size)}` }));
  }

  // ---------- ③ 비우기 ----------
  /** 고른 것을 휴지통으로 옮긴다. only(경로 목록)를 주면 고른 것 가운데 그것만 옮긴다 (묶음 하나의 휴지통 버튼) */
  async function trashSelected(only) {
    const sel = only ? new Map(only.filter((p) => S.selected.has(p)).map((p) => [p, S.selected.get(p)])) : new Map(S.selected);
    if (S.busy || !sel.size) return;
    const count = sel.size;
    const gain = selGain(sel);
    const inRepo = [...sel.keys()].filter((p) => REPO.has(p)).length;
    const wiped = P.groups.filter((g) => g.files.every((f) => sel.has(f.path))).length; // 한 장도 남지 않는 비슷한 사진 묶음
    const ok = await modal({
      glyph: 'trash',
      title: `${nf.format(count)}개 항목, ${fmt(selTotal(sel))}를 휴지통으로 옮길까요?`,
      body: [`바로 지워지지 않아요. 잘못 골랐다면 휴지통에서 다시 꺼낼 수 있어요.${gain.shared
        ? ` 이 가운데 ${nf.format(gain.shared)}개는 원본과 공간을 나눠 쓰는 사본이라, 실제로 늘어나는 공간은 약 ${fmt(gain.real)}예요.` : ''}`,
      inRepo > 0 && h('span', { class: 'warnline num' }, `작업 중인 프로젝트 폴더의 파일 ${nf.format(inRepo)}개가 들어 있어요. 지우면 그 프로젝트가 망가질 수 있으니 확인해 주세요.`),
      wiped > 0 && h('span', { class: 'warnline num' }, `비슷한 사진 ${nf.format(wiped)}묶음은 추천 사진까지 골라서 한 장도 남지 않아요.`)],
      list: selectionBreakdown(sel),
      confirm: '휴지통으로 이동',
    });
    if (ok) await sendToTrash([...sel.keys()]);
  }
  /** 고른 것을 지우지 않고 다른 디스크로 옮긴다 */
  async function moveSelected() {
    if (S.busy || !S.selected.size) return;
    const paths = [...S.selected.keys()];
    await MOVE.open(paths, { repo: paths.filter((p) => REPO.has(p)).length });
  }
  async function moveInFolder(whole) {
    const f = FO;
    if (!f || S.busy || $('modalRoot').lastElementChild !== f.root) return;
    const paths = whole ? [f.path] : [...f.picked];
    if (!paths.length || (whole && f.reason)) return;
    const x = await api.folderExamine(paths).catch(() => null); // 폴더 화면의 삭제 규칙을 똑같이 거친다
    if (FO !== f || !x) return;
    if (!x.ok.length) { await modal({ glyph: 'shield', title: '옮길 수 없는 항목이에요', body: `${x.blocked[0] ? x.blocked[0].reason : '다시 열어 확인해 주세요'}.`, confirm: '확인', cancel: null }); return; }
    const did = await MOVE.open(x.ok.map((o) => o.path), { folder: true, repo: x.repo });
    if (!did || FO !== f) return;
    if (whole && did.gone.includes(f.path)) { closeFolder(); return; }
    const { sort } = f;
    if (await openFolder(f.path)) { f.sort = sort; } else closeFolder();
  }
  /** 확인을 받은 항목들을 휴지통으로 옮기고, 목록을 고치고, 결과를 알린다. 보던 화면은 그대로 둔다 */
  async function sendToTrash(paths, opts, job = () => api.trash(paths, opts)) {
    const quiet = !!(opts && opts.quiet); // 다른 디스크로 옮길 때: 결과는 그쪽 창에서 알린다
    S.busy = true; S.moving = null; renderBar();
    const freeBefore = S.disk.free;
    let res;
    try {
      res = await job();
    } catch {
      res = { trashed: [], failed: [], freed: 0, crashed: true };
    }
    S.busy = false; S.moving = null; endNotice();
    const place = markPlace();
    let stay = false;
    const gone = res.gone || [];
    applyShrunk(res.shrunk || []);
    applyTrashed(res.trashed, res.freed);
    // 이미 사라진 파일은 목록에서 빼기만 한다 (휴지통 용량에는 더하지 않는다)
    if (gone.length) { applyTrashed(gone, 0); }
    for (const f of res.failed) if (f.kept) S.selected.delete(f.path); // 다음에 다른 것을 지울 때 또 걸리지 않게 선택을 푼다
    if (S.result && (res.trashed.length || gone.length)) { try { S.result.types = await api.typesSummary(); } catch { /* 그대로 둠 */ } T.key = null; }
    if (res.trashed.length) {
      const prev = S.done && !S.done.emptied ? S.done : { count: 0, freed: 0, freeBefore };
      S.done = { count: prev.count + res.trashed.length, freed: prev.freed + res.freed, freeBefore: prev.freeBefore, emptied: false, freeAfter: null };
      // 어느 탭에서든 하던 자리에서 계속 고를 수 있게 그대로 둔다. 저장공간 화면에서는 맨 위에 결과를 보여준다
      stay = S.view !== 'home';
      if (!stay) S.animate = true;
    }
    render();
    backToPlace(place);
    if (quiet) { if (!stay) $('main').scrollTop = 0; return res; }
    if (stay) toast(`${nf.format(res.trashed.length)}개 항목을 휴지통으로 옮겼어요 (${fmt(res.freed)}).${gone.length ? ` 이미 없어진 ${nf.format(gone.length)}개는 목록에서 뺐어요.` : ''} 휴지통을 비우면 공간이 확보돼요.`, { label: '휴지통 비우기', run: emptyTrash });
    else $('main').scrollTop = 0;
    if (gone.length && !(stay && res.trashed.length)) toast(res.trashed.length ? `이미 없어진 ${nf.format(gone.length)}개는 목록에서 뺐어요.` : `고른 ${nf.format(gone.length)}개는 이미 없어진 파일이라 목록에서 뺐어요.`);
    if (res.crashed) {
      await modal({ glyph: 'alert', tone: 'warn', title: '옮기는 중 문제가 생겼어요', body: '아무것도 지워지지 않았어요. 다시 검사한 뒤 시도해 주세요.', confirm: '확인', cancel: null });
    } else if (res.failed.length) {
      await modal({
        glyph: 'shield', title: `${nf.format(res.failed.length)}개 항목은 그대로 뒀어요`,
        body: res.trashed.length ? `나머지 ${nf.format(res.trashed.length)}개는 휴지통으로 옮겼어요.` : '안전을 위해 옮기지 않았어요.',
        list: failedByReason(res.failed), stack: true,
        // 맥이 접근을 막은 경우에는 어디서 풀 수 있는지 바로 안내한다
        confirm: res.needsPermission ? '권한 설정 열기' : '확인', cancel: res.needsPermission ? '닫기' : null,
      }).then((open) => { if (open && res.needsPermission) api.openPrivacySettings(); });
    }
    return res;
  }
  // ---------- 지운 뒤에도 보던 자리 지키기 ----------
  // 목록이 줄어들어도 화면이 튀지 않도록, 보고 있던 줄 가운데 남은 첫 줄을 같은 높이에 다시 맞춘다.
  const scroller = () => document.querySelector('#main .typelist') || $('main');
  const placeMarks = () => [...$('main').querySelectorAll('[data-sec], input[data-key]')].map((el) => [el.dataset.sec || el.dataset.key, (el.dataset.sec ? el : el.closest('.row, .pcard, .crow') || el).getBoundingClientRect().top]);
  function markPlace() {
    const m = { view: S.view, top: scroller().getBoundingClientRect().top, marks: placeMarks(), flat: null };
    if (S.mode !== 'list' && !oneView() && S.cur[S.view] && S.result) {
      m.cur = { ...S.cur[S.view] };
      m.flat = sections(S.view).flatMap((x) => x.items.map((i) => ({ sec: x.id, item: i.path })));
    }
    return m;
  }
  function backToPlace(m) {
    if (m.view !== S.view) return;
    if (m.flat) {
      // 계층 · 갤러리: 보던 항목이 치워졌으면 바로 다음 항목으로 (같은 묶음 먼저)
      const left = new Set(sections(S.view).flatMap((x) => x.items.map((i) => `${x.id}\0${i.path}`)));
      const ok = (x) => left.has(`${x.sec}\0${x.item}`);
      const at = m.flat.findIndex((x) => x.sec === m.cur.sec && x.item === m.cur.item);
      if (at >= 0 && !ok(m.flat[at])) {
        const after = m.flat.slice(at + 1).filter(ok); const before = m.flat.slice(0, at).reverse().filter(ok);
        const same = (x) => x.sec === m.cur.sec;
        const next = after.find(same) || before.find(same) || after[0] || before[0];
        if (next) { S.cur[S.view] = { ...next }; renderMain(); }
      }
      return;
    }
    const now = new Map(placeMarks());
    const mark = m.marks.filter(([, y]) => y >= m.top - 4).find(([k]) => now.has(k)) || [...m.marks].reverse().find(([k]) => now.has(k));
    if (mark) scroller().scrollTop += now.get(mark[0]) - mark[1];
  }
  function failedByReason(failed) {
    const by = new Map();
    for (const f of failed) {
      const names = by.get(f.reason) || [];
      names.push(split(f.path).name);
      by.set(f.reason, names);
    }
    return [...by].sort((a, b) => b[1].length - a[1].length).map(([reason, names]) => ({
      title: reason,
      sub: `${nf.format(names.length)}개 · ${names.slice(0, 3).join(', ')}${names.length > 3 ? ' 외' : ''}`,
    }));
  }
  function recount() {
    const r = S.result;
    SEC_CACHE.clear();
    r.summary.dupGroups = r.groups.length;
    r.summary.dupFiles = r.groups.reduce((n, g) => n + g.files.length - 1, 0);
    r.summary.dupWasted = r.groups.reduce((n, g) => n + g.wasted, 0);
    r.summary.recoTotal = r.categories.reduce((n, c) => n + c.total, 0);
  }
  /** 폴더 안의 일부만 지웠을 때, 남아 있는 폴더의 크기를 줄어든 값으로 고친다 */
  function applyShrunk(list) {
    if (!S.result || !list.length) return;
    const now = new Map(list.map((x) => [x.path, x.size]));
    for (const c of S.result.categories) for (const i of c.items) if (now.has(i.path)) { i.size = now.get(i.path); if (S.selected.has(i.path)) S.selected.set(i.path, i.size); }
    for (const [p, k] of KID) if (now.has(p)) k.size = now.get(p);
    for (const s of Object.values(SEEK)) for (const d of s.by.values()) for (const k of d.items) if (now.has(k.path)) k.size = now.get(k.path);
    for (const c of S.result.categories) if (c.id !== 'trash') c.total = c.items.reduce((n, i) => n + i.size, 0);
  }
  function applyTrashed(paths, freed) {
    if (!S.result || !paths.length) return;
    const inGone = coveredFn(new Set(paths));
    for (const p of [...S.selected.keys()]) if (inGone(p)) S.selected.delete(p);
    for (const [p, d] of KIDS) { if (inGone(p)) KIDS.delete(p); else if (d.items.some((k) => inGone(k.path))) { d.items = d.items.filter((k) => !inGone(k.path)); d.order = null; } }
    for (const p of [...KID.keys()]) if (inGone(p)) KID.delete(p);
    for (const s of Object.values(SEEK)) for (const d of s.by.values()) d.items = d.items.filter((k) => !inGone(k.path));
    const r = S.result;
    for (const x of r.held || []) for (const c of r.categories) for (const i of c.items) if (i.path.startsWith(x.path + '/') && inGone(i.path)) x.size = Math.max(0, x.size - i.size); // 남겨 둔 복사본의 부품만 지운 경우
    r.groups = r.groups
      .map((g) => { const files = g.files.filter((f) => !inGone(f.path)); return { ...g, files, wasted: realWaste(g.size, files) }; })
      .filter((g) => g.files.length > 1);
    P.groups = P.groups.map((g) => ({ ...g, files: g.files.filter((f) => !inGone(f.path)) })).filter((g) => g.files.length > 1);
    for (const g of P.groups) if (!g.files.some((f) => f.path === g.keep)) g.keep = g.files[0].path;
    for (const g of r.groups) if (!g.files.some((f) => f.path === g.keep)) g.keep = g.files[0].path;
    for (const c of r.categories) {
      c.items = c.items.filter((i) => !inGone(i.path));
      if (c.id !== 'trash') c.total = c.items.reduce((n, i) => n + i.size, 0);
    }
    r.categories = r.categories.filter((c) => c.id === 'trash' || c.items.length);
    let trash = r.categories.find((c) => c.id === 'trash');
    if (!trash && !freed) { recount(); return; }
    if (!trash) {
      trash = { id: 'trash', title: '휴지통', desc: '이미 버린 파일들이에요. 휴지통을 비워야 실제로 공간이 생겨요.', safety: 'safe', items: [], total: 0, action: 'emptyTrash' };
      r.categories.unshift(trash);
    }
    trash.total += freed; trash.unknownSize = false;
    recount();
  }
  async function emptyTrash() {
    const ok = await modal({
      glyph: 'alert', tone: 'warn',
      title: '휴지통을 비울까요?',
      body: '휴지통 안의 모든 항목이 완전히 지워지고, 되돌릴 수 없어요.',
      confirm: '휴지통 비우기', danger: true,
    });
    if (!ok) return;
    const res = await api.emptyTrash();
    if (!res.ok) {
      if (res.why === 'cancelled') return;
      if (res.why === 'automation') {
        // 맥이 "말끔이 Finder를 제어"하는 것을 막고 있는 경우: 어디서 켜는지 알려준다
        const open = await modal({
          glyph: 'lock', title: 'Finder에 요청할 권한이 없어요',
          body: '시스템 설정 → 개인정보 보호 및 보안 → 자동화에서 Malkkeum 아래의 Finder를 켜면 여기서 바로 비울 수 있어요. 지금은 Finder에서 휴지통을 열어 직접 비워도 돼요.',
          confirm: '자동화 설정 열기', cancel: '휴지통 열기',
        });
        if (open) api.openAutomationSettings(); else api.openTrash();
        return;
      }
      const open = await modal({
        glyph: 'alert', tone: 'warn', title: '휴지통을 비우지 못했어요',
        body: `${res.reason || ''} Finder에서 휴지통을 열어 직접 비울 수 있어요.`.trim(),
        confirm: '휴지통 열기', cancel: '닫기',
      });
      if (open) api.openTrash();
      return;
    }
    if (res.failed) toast(`항목 ${nf.format(res.failed)}개는 사용 중이라 비우지 못했어요.`);
    if (S.result) {
      S.result.categories = S.result.categories.filter((c) => c.id !== 'trash');
      recount();
    }
    const away = S.view !== 'home'; // 다른 탭에서 비웠으면 그 자리에 머물고 알림으로만 알린다
    if (S.done) { S.done.emptied = true; S.done.freeAfter = null; if (!away) S.animate = true; }
    if (away || !S.done) toast('휴지통을 비웠어요.');
    render();
    setTimeout(refreshDisk, 1200);
  }

  // ---------- 그리기: 탭 막대 · 제목 줄 ----------
  function go(view, openCat) {
    S.view = view; S.animate = true;
    closeMenu();
    if (openCat) { F[view] = { ...EMPTY }; S.openCats = new Set([openCat]); S.cur.reco = { sec: openCat, item: null }; }
    render();
    $('main').scrollTop = 0;
  }
  function renderSide() {
    const items = [['home', '저장공간', 'disk'], ['map', '전체 지도', 'map'], ['dups', '중복 파일', 'copy'], ['reco', '정리 추천', 'spark'], ['photos', '사진', 'image'], ['types', '파일 종류', 'types'], ['apps', '앱', 'apps'], ['opt', '최적화', 'gauge']];
    $('nav').replaceChildren(...items.map(([id, label, ic]) =>
      h('button', { class: 'nav-item', 'aria-current': S.view === id ? 'page' : null, onclick: () => go(id) },
        icon(ic), h('span', { class: 'label' }, label))));
  }
  // 지금 어느 단계인지: 1 검사 → 2 고르기 → 3 비우기 (4 = 모두 끝남)
  function currentStep() {
    if (S.done) return S.done.emptied ? 4 : 3;
    return S.result && !S.scanning ? 2 : 1;
  }
  function stepper() {
    const now = currentStep();
    return h('ol', { class: 'stepper', 'aria-label': '진행 단계' }, ['검사', '고르기', '비우기'].map((l, i) =>
      h('li', { class: i + 1 < now ? 'done' : i + 1 === now ? 'now' : '', 'aria-current': i + 1 === now ? 'step' : null },
        h('i', {}, i + 1 < now ? icon('check') : String(i + 1)), l)));
  }
  function renderToolbar() {
    const r = S.scanning ? null : S.result;
    const kids = [];
    if (S.view === 'home') {
      kids.push(h('h1', {}, '저장공간'), h('span', { class: 'grow' }), stepper(), scanBtn());
    } else if (S.view === 'map') {
      kids.push(...MAP.toolbar().filter(Boolean));
    } else if (S.view === 'types') {
      kids.push(h('h1', {}, '파일 종류'));
      if (r && S.result.types) {
        const n = Object.values(S.result.types).reduce((k, x) => k + x.count, 0);
        kids.push(h('span', { class: 'sub num' }, query() ? `검색 결과 ${nf.format(T.total)}개` : `${nf.format(n)}개 찾음`));
      }
      kids.push(h('span', { class: 'grow' }), scanBtn());
    } else if (S.view === 'photos') {
      kids.push(h('h1', {}, '비슷한 사진'));
      if (P.state === 'done' && P.groups.length) kids.push(h('span', { class: 'sub num' }, narrowed('photos') ? `묶음 ${nf.format(P.groups.length)}개 가운데 ${nf.format(photoList().length)}개` : `묶음 ${nf.format(P.groups.length)}개 · 사진 ${nf.format(P.looked)}장 비교`));
      kids.push(h('span', { class: 'grow' }));
      if (S.scanning) kids.push(scanBtn());
      else if (P.state === 'run') kids.push(h('button', { class: 'btn', onclick: cancelPhotos }, icon('stop'), '중단'));
      else if (P.state === 'done') kids.push(h('button', { class: 'btn', onclick: startPhotos }, icon('again'), '다시 비교'));
    } else if (S.view === 'apps') {
      kids.push(h('h1', {}, '앱'), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => loadApps(true) }, icon('again'), '다시 확인'));
    } else if (S.view === 'opt') {
      kids.push(h('h1', {}, '최적화'), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => { O.health = null; O.startup = null; O.security = null; renderMain(); loadOptimize(true); } }, icon('again'), '다시 확인'));
    } else {
      const dups = S.view === 'dups';
      kids.push(h('h1', {}, dups ? '중복 파일' : '정리 추천'));
      if (r && query()) {
        const secs = sections(S.view);
        const n = secs.reduce((k, x) => k + (x.action ? 0 : x.items.length), 0);
        kids.push(h('span', { class: 'sub num' }, `검색 결과 ${nf.format(n)}개${S.view === 'reco' && SEEK.reco.busy ? ' · 폴더 안을 찾는 중' : ''}`));
      } else if (r && isOn(F[S.view])) {
        const secs = sections(S.view);
        kids.push(h('span', { class: 'sub num' }, dups ? `묶음 ${nf.format(r.groups.length)}개 가운데 ${nf.format(secs.length)}개` : `조건에 맞는 항목 ${nf.format(secs.reduce((k, x) => k + x.items.length, 0))}개`));
      } else if (r && dups && r.groups.length) kids.push(h('span', { class: 'sub num' }, `묶음 ${nf.format(r.groups.length)}개 · 최대 ${fmt(r.summary.dupWasted)}`));
      else if (r && !dups && r.categories.length) kids.push(h('span', { class: 'sub num' }, `${r.categories.length}가지 · 최대 ${fmt(r.summary.recoTotal)}`));
      kids.push(h('span', { class: 'grow' }), scanBtn());
    }
    $('toolbar').replaceChildren(...kids.filter(Boolean));
    renderTools();
  }

  // ---------- 그리기: 저장공간 ----------
  const RULES = 3; // src/core/scan.js와 같은 숫자. 다르면 지난 결과에 새로 찾는 항목이 없다
  const CAT_LOOK = {
    dups: ['copy', 'var(--accent)'], trash: ['trash', 'var(--gray)'], installers: ['box', 'var(--teal)'],
    caches: ['bolt', 'var(--green)'], logs: ['doc', 'var(--gray)'], dev: ['wrench', 'var(--indigo)'],
    ai: ['bot', 'var(--purple)'], chats: ['chat', 'var(--teal)'], adobe: ['play', 'var(--purple)'], parts: ['folder', 'var(--orange)'], oldDownloads: ['clock', 'var(--orange)'], browsers: ['globe', 'var(--accent)'], mailDownloads: ['mail', 'var(--teal)'], iosUpdates: ['phone', 'var(--indigo)'], iosBackups: ['phone', 'var(--purple)'], large: ['large', 'var(--orange)'],
  };
  function tile(id) {
    const [ic, color] = CAT_LOOK[id] || ['doc', 'var(--gray)'];
    return h('span', { class: 'tile', style: `background:${color}` }, icon(ic));
  }
  function parts() {
    const d = S.disk;
    const r = S.scanning ? null : S.result;
    const p = { dup: 0, safe: 0, review: 0 };
    if (r) {
      p.dup = r.summary.dupWasted;
      for (const c of r.categories) p[c.safety] += c.total;
    }
    const usedAll = Math.max(0, d.total - d.free);
    p.gain = Math.min(p.dup + p.safe + p.review, usedAll);
    p.used = Math.max(0, usedAll - p.gain);
    p.free = d.free;
    return p;
  }
  /** 면적 지도 배치(squarified treemap): 값에 비례하는 넓이의 사각형으로 가로 W, 세로 H 영역을 채운다. */
  function squarify(items, W, H) {
    const total = items.reduce((n, i) => n + i.v, 0);
    if (!total) return [];
    const area = items.map((i) => (i.v / total) * W * H);
    const out = [];
    let x = 0; let y = 0; let w = W; let hh = H; let row = [];
    const sum = (r) => r.reduce((n, k) => n + area[k], 0);
    const worst = (r, side) => {
      const sm = sum(r); const mx = Math.max(...r.map((k) => area[k])); const mn = Math.min(...r.map((k) => area[k]));
      return Math.max((side * side * mx) / (sm * sm), (sm * sm) / (side * side * mn));
    };
    const flush = () => {
      const sm = sum(row);
      if (w >= hh) {
        const cw = sm / hh; let cy = y;
        for (const k of row) { const rh = area[k] / cw; out.push({ item: items[k], x, y: cy, w: cw, h: rh }); cy += rh; }
        x += cw; w -= cw;
      } else {
        const rh = sm / w; let cx = x;
        for (const k of row) { const cw = area[k] / rh; out.push({ item: items[k], x: cx, y, w: cw, h: rh }); cx += cw; }
        y += rh; hh -= rh;
      }
      row = [];
    };
    for (let k = 0; k < items.length; k++) {
      const side = Math.min(w, hh);
      if (row.length && worst([...row, k], side) > worst(row, side)) flush();
      row.push(k);
    }
    if (row.length) flush();
    return out;
  }
  function storageMap() {
    const r = S.scanning ? null : S.result;
    if (!r) return null;
    const items = [];
    if (r.groups.length) items.push({ id: 'dups', title: '중복 파일', size: r.summary.dupWasted, tone: 'dup', run: () => go('dups') });
    for (const c of r.categories) {
      if (c.total > 0) items.push({ id: c.id, title: c.title.replace(/ \(.*\)$/, ''), size: c.total, tone: c.id === 'trash' ? 'trash' : c.safety, run: () => go('reco', c.id) });
    }
    if (!items.length) return null;
    items.sort((a, b) => b.size - a.size);
    const total = items.reduce((n, i) => n + i.size, 0);
    // 아주 작은 항목도 눌러 볼 수 있게 최소 넓이를 보장한다 (글자로 적힌 용량은 실제 값 그대로)
    for (const i of items) i.v = Math.max(i.size, total * 0.03);
    const W = 100; const H = 22; // 가로로 긴 영역 (화면에서는 % 로 배치)
    const rects = squarify(items, W, H);
    return h('div', { class: 'tmwrap' },
      h('div', { class: 'tmcap' }, h('b', { class: 'num' }, `정리할 수 있는 ${fmt(parts().gain)}`), '를 확대한 지도예요. 블록이 클수록 용량이 커요.'),
      h('div', { class: 'treemap', role: 'list', 'aria-label': '정리할 수 있는 항목 지도' }, rects.map((q) => {
        const small = q.w < 11 || q.h < 9;
        return h('button', {
          class: `tm ${q.item.tone}${small ? ' sm' : ''}${q.h < 5.5 ? ' xs' : ''}`, role: 'listitem', title: `${q.item.title} · ${fmt(q.item.size)}`,
          style: `left:${q.x}%;top:${(q.y / H) * 100}%;width:${q.w}%;height:${(q.h / H) * 100}%`, onclick: q.item.run,
        }, h('span', { class: 'tm-in' }, h('span', { class: 'tm-t' }, q.item.title), h('span', { class: 'tm-v num' }, fmt(q.item.size))));
      })));
  }
  function storageBox(extra) {
    const d = S.disk;
    const p = parts();
    const freePct = d.total ? d.free / d.total : 1;
    const seg = (k) => p[k] > 0 && h('i', { class: 's-' + k, style: `flex:${p[k]} 1 0` });
    return h('section', { class: 'box', 'aria-label': '저장공간 현황' },
      h('div', { class: 'storage' },
        h('div', { class: 'storage-head' },
          bigNum('free num', fmt(d.free)),
          h('span', { class: 'freelabel' }, '사용 가능'),
          freePct < 0.1 && h('span', { class: 'tag low' }, '공간이 많이 부족해요'),
          freePct >= 0.1 && freePct < 0.2 && h('span', { class: 'tag review' }, '공간이 줄어들고 있어요'),
          h('span', { class: 'cap num' }, `이 Mac · 전체 ${fmt(d.total)}`)),
        // 디스크 전체는 실제 비율 그대로 가늘게 보여주고,
        h('div', { class: 'sbar slim', role: 'img', 'aria-label': `전체 ${fmt(d.total)} 중 ${fmt(d.free)} 사용 가능` },
          seg('used'), seg('dup'), seg('safe'), seg('review'), h('i', { class: 's-free', style: `flex:${Math.max(p.free, 1)} 1 0` })),
        h('div', { class: 'legend num' },
          h('span', { class: 'k-used' }, h('i'), `사용 중 ${fmt(p.used)}`),
          p.dup > 0 && h('span', { class: 'k-dup' }, h('i'), `중복 파일 ${fmt(p.dup)}`),
          p.safe > 0 && h('span', { class: 'k-safe' }, h('i'), `지워도 안전 ${fmt(p.safe)}`),
          p.review > 0 && h('span', { class: 'k-review' }, h('i'), `확인 후 삭제 ${fmt(p.review)}`),
          h('span', {}, h('i'), `사용 가능 ${fmt(p.free)}`)),
        // 정리할 수 있는 부분만 따로 크게 펼쳐 보여준다
        storageMap()),
      extra,
      // 정리할 수 있는 것 말고, 나머지는 무엇이 차지하는지 보러 가는 길
      h('button', { class: 'cell tiled maplink', id: 'toMap', onclick: () => go('map') },
        h('span', { class: 'tile ghost' }, icon('map')),
        h('div', { class: 'text' }, h('div', { class: 't' }, '전체 지도 보기'), h('div', { class: 'd num' }, `사용 중인 ${fmt(Math.max(0, d.total - d.free))}를 무엇이 차지하는지, 앱과 숨은 폴더까지 보여드려요`)),
        icon('chev', 'chev')));
  }
  function navCell(x) {
    return h('button', { class: 'cell tiled', onclick: x.run },
      tile(x.id),
      h('div', { class: 'text' }, h('div', { class: 't' }, x.title), h('div', { class: 'd' }, x.desc)),
      h('span', { class: 'v num' }, x.unknown ? unseen() : fmt(x.total)),
      icon('chev', 'chev'));
  }
  function doneCard() {
    const dn = S.done;
    if (dn.emptied) {
      const gained = dn.freeAfter != null ? dn.freeAfter - dn.freeBefore : 0;
      return h('section', { class: 'result box', 'aria-live': 'polite' },
        h('div', { class: 'orb ok' }, icon('check')),
        h('div', { class: 'text' },
          h('h2', {}, '정리를 마쳤어요'),
          h('p', { class: 'num' }, dn.freeAfter == null ? '남은 공간을 다시 확인하고 있어요.'
            : gained > 0 ? `사용 가능한 공간이 ${fmt(dn.freeBefore)}에서 ${fmt(dn.freeAfter)}로 늘었어요.${gained < dn.freed * 0.5
              ? ' 지운 용량보다 적게 늘었다면 맥의 자동 백업이 지운 파일을 잠시 붙들고 있는 거예요. 보통 하루 안에 풀려요.' : ''}`
              : `항목 ${nf.format(dn.count)}개를 지웠어요. 맥이 공간을 반영하는 데 잠시 걸릴 수 있어요.`)),
        h('button', { class: 'btn', onclick: () => { S.done = null; render(); } }, '확인'));
    }
    return h('section', { class: 'result box', 'aria-live': 'polite' },
      h('div', { class: 'orb' }, icon('trash')),
      h('div', { class: 'text' },
        h('h2', { class: 'num' }, `${nf.format(dn.count)}개 항목, ${fmt(dn.freed)}를 휴지통으로 옮겼어요`),
        h('p', {}, '마지막 단계예요. 휴지통을 비워야 공간이 실제로 늘어나요.')),
      h('button', { class: 'btn plain', onclick: () => api.openTrash() }, icon('undo'), '휴지통에서 되돌리기'),
      h('button', { class: 'btn primary', onclick: emptyTrash }, '휴지통 비우기…'));
  }
  /** 첫 화면의 두 단계 버튼: 고르기 → 옮기기 */
  function homeActs(safe) {
    const n = S.selected.size;
    return h('div', { class: 'homeacts', id: 'homeActs', 'data-safe': safe ? '1' : '' },
      safe && h('button', { class: 'btn big' + (n ? '' : ' primary'), id: 'safeBtn', disabled: S.busy, onclick: selectAllSafe }, icon('wand'), '안전한 항목 모두 고르기'),
      trashBtn('big'),
      h('div', { class: 'info num' + (n ? '' : ' none') }, h('b', {}, n ? `${nf.format(n)}개 선택` : '고른 항목 없음'), n > 0 && h('span', {}, fmt(selGain().real)),
        n > 0 && h('button', { class: 'btn small plain', disabled: S.busy, onclick: clearSelection }, '선택 해제')));
  }
  function viewHome() {
    const r = S.scanning ? null : S.result;
    const out = [];
    if (S.update) {
      out.push(h('div', { class: 'banner note', id: 'updateBanner' }, icon('download'),
        h('span', { class: 'grow' }, h('b', {}, `새 버전 ${S.update.version}이 나왔어요. `), '내려받기 페이지에서 새 설치 파일을 받아 덮어쓰면 돼요.'),
        h('button', { class: 'btn small', onclick: () => api.openUpdate() }, '내려받기 페이지 열기'),
        iconBtn('x', '이 버전은 그만 알리기', () => { api.skipUpdate(); S.update = null; renderMain(); })));
    }
    if (S.done && !S.scanning) out.push(doneCard());
    if (r && S.scannedAt) {
      out.push(h('div', { class: 'banner note', id: 'restored' }, icon('clock'),
        h('span', { class: 'grow num' }, h('b', {}, `${agoWord(S.scannedAt)}에 검사한 결과예요. `), r.rules === RULES ? '그 뒤에 생긴 파일은 들어 있지 않아요. 두 번째 검사부터는 바뀐 파일만 비교해서 더 빨라요.' : '말끔이 새로 찾게 된 항목은 아직 없어요. "다시 검사"를 누르면 함께 찾아요.')));
    }

    out.push(storageBox(S.scanning ? h('div', { class: 'progress', id: 'progress' }) : null));

    const top = !S.scanning && !S.restoring && topNote('home');
    if (top) out.push(top);

    if (S.scanning || S.restoring) {
      out.push(h('div', { class: 'caption' }, '정리할 수 있는 것', h('span', { class: 'side' }, S.restoring ? '지난 검사 결과를 불러오고 있어요' : '찾는 중이에요')),
        h('div', { class: 'box' }, [0, 1, 2, 3].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
    } else if (r) {
      const p = parts();
      const dupRow = { id: 'dups', title: '중복 파일', total: r.summary.dupWasted, desc: `똑같은 파일 ${nf.format(r.summary.dupFiles)}개 · 원본으로 보이는 것만 남겨요`, run: () => go('dups') };
      const catRow = (c) => ({ id: c.id, title: c.title, total: c.total, unknown: c.unknownSize, desc: c.desc, run: () => go('reco', c.id) });
      const safe = (r.groups.length ? [dupRow] : []).concat(r.categories.filter((c) => c.safety === 'safe' && c.id !== 'trash').map(catRow));
      const review = r.categories.filter((c) => c.safety === 'review').map(catRow);
      const trash = r.categories.find((c) => c.id === 'trash');

      if (safe.length) {
        out.push(h('section', { class: 'box summary' },
          h('div', { class: 'tier' },
            h('div', { class: 'text' },
              h('div', { class: 'eyebrow safe' }, icon('shield'), '바로 정리해도 안전해요'),
              bigNum('amount num', fmt(safe.reduce((n, x) => n + x.total, 0))),
              h('p', {}, SAFE_HINT)),
            homeActs(true)),
          safe.map(navCell)));
      } else {
        out.push(h('section', { class: 'box summary' }, h('div', { class: 'tier' }, h('div', { class: 'text' },
          h('div', { class: 'eyebrow safe' }, icon('shield'), '바로 정리할 것이 없어요'),
          h('p', {}, '중복 파일이나 불필요한 임시 파일을 찾지 못했어요.')), S.selected.size > 0 && homeActs(false))));
      }
      if (review.length) {
        out.push(h('div', { class: 'caption' }, '직접 확인하고 지우세요', h('span', { class: 'side num' }, `최대 ${fmt(p.review)}`)),
          h('div', { class: 'box' }, review.map(navCell)));
      }
      if (trash && !S.done) {
        out.push(h('div', { class: 'box' }, h('div', { class: 'cell tiled' },
          tile('trash'),
          h('div', { class: 'text' }, h('div', { class: 't' }, '휴지통'), h('div', { class: 'd' }, '이미 버린 파일들이에요. 비워야 실제로 공간이 생겨요.')),
          h('span', { class: 'v num' }, trash.unknownSize ? unseen() : fmt(trash.total)),
          h('button', { class: 'btn small', onclick: emptyTrash }, '비우기…'))));
      }
      if (p.gain > 0) {
        out.push(h('div', { class: 'totalrow' },
          h('span', { class: 'tl' }, '합계'),
          h('span', { class: 'tn' }, '서로 겹치는 항목이 있을 수 있어 최대치로 보여드려요'),
          h('span', { class: 'tv num' }, '최대 ', h('b', {}, fmt(p.gain)))));
      }
      if (r.summary.denied.length && !blind()) {
        out.push(h('div', { class: 'banner' }, icon('lock'),
          h('span', { class: 'grow' }, `폴더 ${nf.format(r.summary.denied.length)}곳은 권한이 없어 건너뛰었어요. 더 꼼꼼히 찾으려면 '전체 디스크 접근 권한'에서 말끔을 켜 주세요.`),
          h('button', { class: 'btn small', onclick: () => api.openPrivacySettings() }, '설정 열기…')));
      }
      out.push(h('p', { class: 'foot num' }, `파일 ${nf.format(r.summary.files)}개를 ${Math.max(1, Math.round(r.summary.elapsedMs / 1000))}초 동안 살펴봤어요. 시스템 파일, 앱, 사진 보관함, 숨김 폴더는 검사하지도 지우지도 않아요.`));
    } else {
      out.push(h('section', { class: 'box' },
        h('div', { class: 'tier' },
          h('div', { class: 'text' },
            h('h2', {}, '무엇을 정리할 수 있는지 찾아볼게요'),
            h('p', {}, '검사만으로는 아무것도 지워지지 않아요. 결과를 보고 직접 고르면 돼요.')),
          h('button', { class: 'btn primary big', id: 'scanBtn', onclick: startScan }, icon('search'), '검사 시작'))),
      h('div', { class: 'caption' }, '이렇게 진행돼요'),
      h('div', { class: 'box' },
        [['search', '검사', '중복 파일과 지워도 되는 파일을 찾아요. 이 단계에서는 아무것도 지워지지 않아요.'],
          ['wand', '고르기', '안전한 항목은 한 번에 고르고, 나머지는 미리보기로 확인하며 직접 골라요.'],
          ['trash', '비우기', '고른 항목은 먼저 휴지통으로 가요. 휴지통을 비우면 공간이 늘어나요.']].map(([ic, t, d], i) =>
          h('div', { class: 'cell tiled' }, h('span', { class: 'tile ghost' }, icon(ic)),
            h('div', { class: 'text' }, h('div', { class: 't' }, `${i + 1}. ${t}`), h('div', { class: 'd wrap' }, d))))),
      h('div', { class: 'caption' }, '검사 설정'),
      h('div', { class: 'box' },
        h('div', { class: 'cell' },
          h('div', { class: 'text' }, h('div', { class: 't' }, '검사할 곳'),
            h('div', { class: 'd' }, S.roots.length ? S.roots.map(tilde).join(', ') : '홈 폴더 안의 문서, 다운로드, 바탕화면 등을 모두 살펴봐요')),
          h('div', { class: 'seg' },
            h('button', { 'aria-pressed': String(!S.roots.length), onclick: () => { S.roots = []; renderMain(); } }, '홈 폴더 전체'),
            h('button', { 'aria-pressed': String(!!S.roots.length), onclick: pickFolders }, '폴더 선택…'))),
        h('div', { class: 'cell' },
          h('div', { class: 'text' }, h('div', { class: 't' }, '중복으로 볼 최소 크기'), h('div', { class: 'd' }, '이보다 작은 파일은 중복이어도 무시해요')),
          h('div', { class: 'seg num' }, [[100e3, '100KB'], [1e6, '1MB'], [10e6, '10MB']].map(([v, l]) =>
            h('button', { 'aria-pressed': String(S.minDupSize === v), onclick: () => { S.minDupSize = v; renderMain(); } }, l))))),
      h('p', { class: 'foot' }, '시스템 파일, 앱, 사진 보관함, 숨김 폴더는 검사하지도 지우지도 않아요.'));
    }
    if (!S.scanning) out.push(...watchBox());
    return out;
  }
  /** 메뉴 막대에서 지켜보기: 켜고 끄기, 알려줄 기준, 자동 시작 */
  function watchBox() {
    const w = S.watch; if (!w) return [];
    const flip = (on, run, id) => h('div', { class: 'seg', id }, [[false, '끄기'], [true, '켜기']].map(([v, l]) => h('button', { 'aria-pressed': String(on === v), onclick: () => { if (on !== v) run(v); } }, l)));
    const put = (p) => p.then((v) => { if (v) { S.watch = v; if (S.view === 'home') renderMain(); } }).catch(() => {});
    const cell = (t, d, side, id) => h('div', { class: 'cell', id }, h('div', { class: 'text' }, h('div', { class: 't' }, t), h('div', { class: 'd wrap' }, d)), side);
    return [h('div', { class: 'caption', id: 'watchHead' }, '지켜보기'),
      h('div', { class: 'box', id: 'watchBox' },
        cell('메뉴 막대에서 지켜보기', '창을 닫아도 화면 맨 위에 남은 공간을 보여주고, 모자라면 알려줘요.', flip(w.on, (v) => put(api.watchTurn(v)), 'watchOn')),
        w.on && cell('알려줄 기준', '남은 공간이 이보다 적어지면 알려줘요.', h('div', { class: 'seg num', id: 'watchAt' }, w.steps.map((n) => h('button', { 'aria-pressed': String(w.at === n), onclick: () => put(api.watchChange({ at: n })) }, `${n}GB`)))),
        w.on && w.canLogin && cell('맥을 켤 때 함께 시작', w.loginStuck ? '맥이 자동 시작을 받아 주지 않았어요. 로그인 항목 설정에서 + 를 눌러 Malkkeum을 넣어 주세요.' : '창은 띄우지 않고 메뉴 막대에서만 시작해요.',
          w.loginStuck ? h('button', { class: 'btn small', onclick: () => api.watchSettings('login') }, '로그인 항목 설정 열기') : flip(w.login, (v) => put(api.watchChange({ login: v })), 'watchLogin')),
        w.on && w.blocked && cell('맥이 알림을 막고 있어요', '알림 설정에서 Malkkeum을 허용해 주세요. 그동안은 메뉴 막대의 숫자 옆에 "부족"이라고 보여드려요.', h('button', { class: 'btn small', onclick: () => api.watchSettings('notice') }, '알림 설정 열기'), 'watchBlocked')),
      h('p', { class: 'foot' }, '지켜보는 동안 파일을 스스로 지우는 일은 없어요.')];
  }
  async function pickFolders() {
    const picked = await api.pickFolders();
    if (picked && picked.length) S.roots = picked;
    renderMain();
  }
  function renderProgress() {
    const el = $('progress');
    if (!el || !S.progress) return;
    const p = S.progress;
    const idx = ['walk', 'hash', 'recommend'].indexOf(p.phase);
    let title; let sub = ''; let pct = null;
    if (p.phase === 'walk') {
      title = `파일 ${nf.format(p.files || 0)}개를 살펴봤어요`;
      sub = tilde(p.current || '');
    } else if (p.phase === 'hash') {
      title = '똑같은 파일인지 비교하고 있어요';
      if (p.total) pct = p.step === 'quick' ? (p.done / p.total) * 0.15 : 0.15 + (p.done / p.total) * 0.85;
      sub = p.step === 'full' ? `${fmt(p.done)} / ${fmt(p.total)}` : '';
    } else {
      title = '정리할 만한 항목을 찾고 있어요';
      sub = p.label || '';
    }
    el.replaceChildren(
      h('div', { class: 't num' }, title, h('span', { class: 'phase' }, `${idx + 1} / 3`)),
      h('div', { class: 'sub num' }, '‎' + sub),
      h('div', { class: 'bar' + (pct == null ? ' indet' : ''), role: 'progressbar' }, h('i', { style: pct == null ? '' : `transform:scaleX(${Math.min(1, pct)})` })));
  }

  // ---------- 그리기: 빈 화면 · 파일 줄 ----------
  function emptyState(ic, title, body, withScan) {
    return h('div', { class: 'empty' }, h('div', { class: 'orb' }, icon(ic)), h('h2', {}, title), h('p', {}, body),
      withScan && h('button', { class: 'btn primary', onclick: startScan }, icon('search'), '검사 시작'));
  }
  function iconBtn(ic, label, run) {
    return h('button', { class: 'ibtn', title: label, 'aria-label': label, onclick: (e) => { e.preventDefault(); e.stopPropagation(); run(); } }, icon(ic));
  }
  /** 말끔 안에서 폴더 열기. 파일이면 그 파일이 든 폴더를, 폴더면 그 폴더를 연다 */
  const openBtn = (it) => iconBtn('open', it.isDir ? '말끔에서 이 폴더 열기' : '말끔에서 이 파일이 든 폴더 열기', () => openFolder(it.isDir ? it.path : it.path.slice(0, it.path.lastIndexOf('/')), it.path));
  async function preview(path) {
    const ok = await api.preview(path);
    if (!ok) api.reveal(path); else if (ok !== true) playVideo(path, ok);
  }
  const clock = (t) => { const n = Math.max(0, Math.floor(t + 0.05)); const m = Math.floor(n / 60); return `${m >= 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : m}:${String(n % 60).padStart(2, '0')}`; };
  let loud = 1; let hush = false; // 소리 크기와 끄기는 다음 동영상에도 이어진다
  /** 맥의 훑어보기가 열지 못하는 동영상을 재생하는 창. 훑어보기처럼 스페이스나 Esc로 닫는다 */
  function playVideo(path, { url, quiet }) {
    if (document.querySelector('.player')) return;
    closeMenu();
    const s = split(path);
    const back = document.activeElement;
    const sub = h('div', { class: 'sub num' }, s.dir);
    const why = h('div', { class: 'why', role: 'status' });
    const screen = h('div', { class: 'screen' });
    const fill = (el, x) => el.style.setProperty('--at', `${Math.max(0, Math.min(1, x)) * 100}%`);
    let film = null; let held = false; let shown = ''; let wait = null;
    const go = iconBtn('play', '재생', () => film && film.toggle());
    const seek = h('input', { type: 'range', min: '0', max: '1', step: '0.1', value: '0', disabled: true, 'aria-label': '재생 위치', oninput: () => {
      held = true; const t = Number(seek.value); fill(seek, t / seek.max); left.textContent = clock(t);
      clearTimeout(wait); wait = setTimeout(() => film && film.seek(Number(seek.value)), 90); // 끄는 동안 너무 자주 옮기지 않게
    }, onchange: () => { clearTimeout(wait); held = false; if (film) film.seek(Number(seek.value)); } });
    const left = h('span', { class: 'num' }, '0:00');
    const right = h('span', { class: 'num' }, '');
    const horn = iconBtn('sound', '소리 끄기', () => { hush = !hush; if (!hush && !loud) loud = 0.5; volume(); });
    const level = h('input', { type: 'range', class: 'level', min: '0', max: '1', step: '0.05', 'aria-label': '소리 크기', oninput: () => { loud = Number(level.value); hush = !loud; volume(); } });
    const label = (b, name, glyph) => { b.title = name; b.setAttribute('aria-label', name); b.replaceChildren(icon(glyph)); };
    function volume() {
      const x = hush ? 0 : loud;
      level.value = String(x); fill(level, x); label(horn, x ? '소리 끄기' : '소리 켜기', x ? 'sound' : 'mute');
      if (film) film.volume(x);
    }
    function change() {
      if (!film) return;
      const state = film.paused ? 'play' : 'pause';
      if (shown !== state) { shown = state; label(go, film.paused ? '재생' : '일시정지', state); }
      if (held) return;
      const t = film.now(); left.textContent = clock(t);
      if (film.duration) { seek.value = String(t); fill(seek, t / film.duration); seek.setAttribute('aria-valuetext', `${clock(film.duration)} 가운데 ${clock(t)}`); }
    }
    const mute = () => { why.textContent = '이 동영상의 소리는 말끔에서 들을 수 없는 방식이라 화면만 나와요.'; why.classList.add('warnt'); };
    const ready = () => {
      sub.textContent = [film.duration && clock(film.duration), `${nf.format(film.width)}×${nf.format(film.height)}`, s.dir].filter(Boolean).join(' · ');
      if (film.duration) { seek.max = String(film.duration); seek.disabled = false; right.textContent = clock(film.duration); }
      go.disabled = false; volume(); change();
    };
    const cannot = () => {
      if (film) film.close();
      film = null; go.disabled = seek.disabled = horn.disabled = level.disabled = true;
      why.textContent = ''; screen.classList.add('off');
      screen.replaceChildren(h('div', { class: 'cannot' }, h('div', { class: 't' }, '이 동영상은 말끔에서 재생할 수 없어요'), h('div', { class: 'd' }, '파일이 깨졌거나 드문 방식으로 만든 동영상이에요. Finder에서 찾아 평소 쓰는 동영상 앱으로 열어 주세요.')));
    };
    /** 크롬 엔진이 못 여는 파일은 해독기로 한 번 더 해 본다 */
    const start = (soft) => {
      if (film) film.close();
      film = soft ? window.Player.decoded(path, { ready, change, mute, cannot }) : window.Player.native(path, url, { quiet, ready, change, mute, cannot: () => start(true) });
      film.el.setAttribute('role', 'img'); film.el.setAttribute('aria-label', `${s.name} 화면`);
      film.el.addEventListener('click', () => film && film.toggle());
      screen.replaceChildren(film.el);
    };
    const close = () => {
      document.removeEventListener('keydown', onKey, true);
      clearTimeout(wait);
      if (film) film.close();
      film = null;
      ov.remove(); api.previewEnd();
      if (back && back.isConnected) back.focus({ preventScroll: true });
    };
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const side = e.key === 'ArrowLeft' ? -5 : e.key === 'ArrowRight' ? 5 : 0;
      const shut = e.key === 'Escape' || (e.key === ' ' && !e.target.closest('button'));
      if (!shut && !(side && !e.target.classList.contains('level'))) return;
      e.preventDefault(); e.stopPropagation(); // 뒤에 있는 폴더 화면까지 함께 닫히거나 움직이지 않게
      if (side) { if (film && film.duration) { film.seek(Math.max(0, Math.min(film.duration, film.now() + side))); change(); } } else if (!e.repeat) close();
    };
    const sheet = h('div', { class: 'sheet player fresh', role: 'dialog', 'aria-modal': 'true', 'aria-label': `${s.name} 미리보기`, tabindex: '-1' },
      h('div', { class: 'sheet-top' }, h('div', { class: 'text' }, h('h2', { title: path }, s.name), sub), iconBtn('x', '닫기', close)),
      screen,
      // 마우스로 누른 버튼에 초점이 남으면 스페이스가 닫기 대신 그 버튼을 또 누른다
      h('div', { class: 'pbar', onmousedown: (e) => { if (e.target.closest('button')) e.preventDefault(); } }, go, left, seek, right, horn, level),
      h('div', { class: 'sheet-foot' }, h('button', { class: 'btn', onclick: () => api.reveal(path) }, icon('leave'), 'Finder에서 보기'), why));
    const ov = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === ov) close(); } }, sheet);
    go.disabled = true; volume();
    document.addEventListener('keydown', onKey, true);
    $('modalRoot').append(ov);
    sheet.focus({ preventScroll: true });
    start(!url);
  }

  // ---------- 파일 종류 · 정렬 ----------
  const { kindOf } = window.FILTER;
  const SORT_COLS = [['name', '이름'], ['kind', '종류'], ['date', '날짜'], ['size', '크기']];
  const ko = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
  // 어느 탭이든 큰 순이 있으면 작은 순도, 최신순이 있으면 오래된 순도 있다. [기준, 방향, 이름]
  const SORTS = [
    ['size', -1, '크기 큰 순'], ['size', 1, '크기 작은 순'], ['date', -1, '최신순'], ['date', 1, '오래된 순'],
    ['name', 1, '이름순 (가나다)'], ['name', -1, '이름 역순'], ['kind', 1, '종류순'], ['kind', -1, '종류 역순'],
  ];
  const DUP_SORTS = [...SORTS, ['count', -1, '개수 많은 순'], ['count', 1, '개수 적은 순']];
  // '개수 많은 순'은 중복 파일에만 있으므로 다른 탭에서는 크기 순으로 본다
  const sortOf = (view) => (S.sort.key === 'count' && view !== 'dups' ? { key: 'size', dir: -1 } : S.sort);
  /** 정렬 기준에 맞는 비교 함수. get(x)는 { name, kind, date, size, count }를 돌려준다. */
  function sorter(get, view) {
    const { key, dir } = sortOf(view);
    return (x, y) => {
      const a = get(x); const b = get(y);
      const c = key === 'name' ? ko.compare(a.name, b.name)
        : key === 'kind' ? ko.compare(a.kind, b.kind) || ko.compare(a.name, b.name)
          : key === 'date' ? a.date - b.date : key === 'count' ? (a.count || 0) - (b.count || 0) || a.size - b.size : a.size - b.size;
      return c * dir;
    };
  }
  function putSort(key, dir) {
    S.sort = { key, dir }; S.dupShown = 40;
    try { localStorage.setItem('sort', JSON.stringify(S.sort)); } catch { /* 저장 못 해도 괜찮음 */ }
    renderMain();
    $('main').scrollTop = 0;
  }
  function setSort(key) {
    const cur = sortOf(S.view);
    if (cur.key === key) putSort(key, -cur.dir); else putSort(key, key === 'name' || key === 'kind' ? 1 : -1);
  }
  function sortBtn(key, label, cls) {
    const cur = sortOf(S.view); const on = cur.key === key;
    return h('button', { class: `sh ${cls}${on ? ' on' : ''}`, 'aria-pressed': String(on), title: on ? '다시 누르면 순서가 거꾸로 돼요' : `${label} 순으로 정렬`, onclick: () => setSort(key) },
      label, on && icon('chev', cur.dir > 0 ? 'arrow up' : 'arrow down'));
  }
  /** 목록 위의 기준 줄: 이름 · 종류 · 날짜 · 크기. 누르면 그 순서로 정렬되고, 다시 누르면 반대로. */
  function sortHead(withThumb, nameLabel = '이름', folds) {
    return h('div', { class: 'row head' },
      h('span', { class: 'sp check' }), folds && h('span', { class: 'twist' }), withThumb && h('span', { class: 'sp thumbsp' }),
      sortBtn('name', nameLabel, 'file'), h('span', { class: 'acts' }),
      sortBtn('kind', '종류', 'kind'), sortBtn('date', '날짜', 'date'), sortBtn('size', '크기', 'size'));
  }
  // ---------- 폴더 줄 펼치기 ----------
  // Finder 목록처럼, 폴더 앞의 화살표를 누르면 바로 아래에 안에 든 것이 이어진다. 펼친 것도 하나씩 고를 수 있다.
  // 정리 추천 목록과 폴더 화면이 이 코드를 함께 쓴다.
  const KIDS = new Map(); // 폴더 경로 → { items, more, hidden, measuring, why, shown, order }
  const KID = new Map(); // 펼쳐서 보여준 항목의 경로 → 항목
  const OPEN = new Set(); // 지금 펼쳐 둔 폴더 ("화면|경로")
  const canUnfold = (it) => it.isDir && !it.pack;
  const treeOf = {
    reco: { has: (p) => S.selected.has(p), add: (i) => pickFile(i, true), del: (p) => S.selected.delete(p), sort: () => S.sort, paint: () => render() },
    sheet: { has: (p) => FO.picked.has(p), add: (i) => { dropInside(FO.picked, i); FO.picked.add(i.path); }, del: (p) => FO.picked.delete(p), sort: () => FO.sort, paint: () => paintFolder() },
  };
  /** 폴더를 고르면 그 안에서 따로 골라 둔 것은 뺀다. 두 번 세지 않도록 */
  function dropInside(set, it) {
    if (!it.isDir) return;
    for (const p of [...set.keys()]) if (p.startsWith(it.path + '/')) set.delete(p);
  }
  async function unfold(where, it) {
    const key = `${where}|${it.path}`;
    if (OPEN.has(key)) { OPEN.delete(key); treeOf[where].paint(); return; }
    OPEN.add(key);
    const late = setTimeout(() => { if (OPEN.has(key)) treeOf[where].paint(); }, 160); // 금방 열리면 "여는 중"을 보여주지 않는다
    await loadKids(it);
    clearTimeout(late);
    if (OPEN.has(key) && (where !== 'sheet' || FO)) treeOf[where].paint();
  }
  /** 폴더 바로 안에 든 것을 불러온다 */
  async function loadKids(it) {
    const old = KIDS.get(it.path);
    if (!old) KIDS.set(it.path, { items: [], measuring: true, loading: true });
    const res = await api.folderPeek(it.path).catch(() => ({ ok: false, why: '폴더를 열 수 없어요.' }));
    if (!res.ok) KIDS.set(it.path, { items: [], why: res.why, denied: res.denied });
    else {
      for (const k of res.items) { const was = KID.get(k.path); if (was && was.isDir && k.isDir) k.size = was.size; KID.set(k.path, k); }
      const d = { items: res.items, more: res.more, hidden: res.hidden, measuring: res.items.some((k) => k.isDir), shown: old && old.shown ? old.shown : 50 };
      KIDS.set(it.path, d);
      for (const e of EARLY_KIDS.splice(0)) kidSized(e, true);
      for (let i = 0; i < 8 && d.measuring; i++) await new Promise((ok) => setTimeout(ok, 25));
    }
  }
  const EARLY_KIDS = [];
  let kidQueued = false;
  function kidSized(e, quiet) {
    const d = KIDS.get(e.dir);
    if (!d || d.loading) { EARLY_KIDS.push(e); return; }
    if (e.done) { d.measuring = false; d.order = null; } else {
      const k = KID.get(e.path);
      if (k) { k.size = e.size; if (e.repo) { k.repoDir = true; k.repo = true; } if (e.reason) k.reason = e.reason; }
    }
    if (quiet) return;
    // 재는 동안에는 숫자만 바꿔 적는다. 줄을 새로 그리면 누르던 것이 헛손질이 된다
    if (!e.done) { putSize(e.path, e.size, !e.reason); return; }
    if (kidQueued) return;
    kidQueued = true;
    calm(() => { kidQueued = false; if (FO && FO.root.firstChild) paintFolder(); else if (S.view === 'reco' && OPEN.size) renderMain(); });
  }
  /** 이미 그려 둔 줄의 용량만 고쳐 적는다 */
  function putSize(p, size, free) {
    const cell = (FO ? FO.root : $('main')).querySelector(`[data-p="${CSS.escape(p)}"]`);
    if (!cell) return;
    cell.textContent = fmt(size);
    const box = cell.closest('.row, .pcard').querySelector('input');
    if (free && box) box.disabled = false;
  }
  /** 마우스를 누르고 있는 동안에는 화면을 새로 그리지 않고, 손을 뗀 뒤에 그린다 */
  let mouseDown = false;
  document.addEventListener('mousedown', () => { mouseDown = true; }, true);
  document.addEventListener('mouseup', () => { mouseDown = false; }, true);
  function calm(fn) { if (mouseDown) document.addEventListener('mouseup', () => setTimeout(fn, 0), { once: true }); else setTimeout(fn, 0); }
  if (api.onFolderKid) api.onFolderKid((e) => kidSized(e));
  /** 이름 · 종류 · 날짜 · 크기 순. 폴더 화면과 펼친 줄이 같은 기준을 쓴다 */
  function orderItems(items, { key, dir }) {
    const kind = (i) => kindOf(i.path, i.isDir && !i.pack);
    const by = key === 'name' ? (a, b) => ko.compare(a.name, b.name) : key === 'kind' ? (a, b) => ko.compare(kind(a), kind(b)) || ko.compare(a.name, b.name)
      : key === 'date' ? (a, b) => a.mtimeMs - b.mtimeMs : (a, b) => (a.size || 0) - (b.size || 0);
    return [...items].sort((a, b) => by(a, b) * dir);
  }
  function kidList(d, sort) {
    // 용량을 재는 동안에는 줄이 자꾸 움직이지 않게, 다 잰 뒤에 다시 순서를 매긴다
    const k = sort.key + sort.dir;
    if (!d.order || d.by !== k) { d.order = orderItems(d.items, sort); d.by = k; }
    return d.order;
  }
  /** 이 항목을 품은 폴더 가운데 이미 고른 것 (가장 바깥쪽) */
  function pickedAbove(t, p) {
    let hit = null;
    for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) if (t.has(p.slice(0, i))) hit = p.slice(0, i);
    return hit;
  }
  /** 통째로 골라 둔 폴더 안의 것을, 펼치지 않은 채 (검색 결과에서) 해제할 때: 사이의 폴더를 불러온 뒤 그것만 뺀다 */
  async function dropOne(where, it) {
    const t = treeOf[where];
    const above = pickedAbove(t, it.path);
    if (!above) return;
    for (let at = above; at !== it.path;) {
      if (!KIDS.has(at) || KIDS.get(at).loading) await loadKids({ path: at });
      const d = KIDS.get(at);
      for (let i = 0; i < 200 && d.measuring; i++) await new Promise((ok) => setTimeout(ok, 50));
      const next = d.items.find((k) => k.path === it.path || it.path.startsWith(k.path + '/'));
      if (!next) break;
      at = next.path;
    }
    if (where === 'sheet' && !FO) return;
    pickKid(where, KID.get(it.path) || it, false);
    t.paint();
  }
  /** 펼친 줄 하나를 고르거나 해제한다. 폴더째 골라 둔 상태에서 하나를 끄면, 그것만 빼고 나머지를 고른 상태가 된다 */
  function pickKid(where, it, on, quiet) {
    const t = treeOf[where];
    if (it.reason || it.size == null) return false;
    const above = pickedAbove(t, it.path);
    if (!above) { if (on) t.add(it); else t.del(it.path); return true; }
    if (on) return true;
    const rest = [];
    for (let at = above; at !== it.path;) {
      const d = KIDS.get(at);
      const next = d && d.items.find((k) => k.path === it.path || it.path.startsWith(k.path + '/'));
      if (!next || d.items.some((k) => k !== next && k.size == null)) { if (!quiet) toast('폴더 안의 용량을 아직 재고 있어요. 잠시 뒤에 다시 눌러 주세요.'); return false; }
      for (const k of d.items) if (k !== next && !k.reason) rest.push(k);
      at = next.path;
    }
    t.del(above);
    for (const k of rest) t.add(k);
    return true;
  }
  /** 폴더 앞의 화살표. 폴더가 아닌 줄에는 같은 너비의 빈칸을 둬 이름이 나란히 서게 한다 */
  function twist(where, it, depth) {
    const open = OPEN.has(`${where}|${it.path}`);
    const pad = depth ? `margin-left:${depth * 22}px` : null;
    if (!canUnfold(it)) return h('span', { class: 'twist', style: pad });
    return h('button', { class: 'twist' + (open ? ' open' : ''), style: pad, 'data-fold': it.path, 'aria-expanded': String(open), 'aria-label': `${it.name} 폴더 ${open ? '접기' : '펼치기'}`, title: open ? '접기' : '안에 든 파일 보기', onclick: (e) => { e.preventDefault(); e.stopPropagation(); unfold(where, it); } }, icon('chev'));
  }
  /** 접어 둔 폴더 안에서 따로 고른 것이 있으면 잊지 않게 알려 준다 */
  function insideBadge(where, it) {
    const t = treeOf[where];
    if (!canUnfold(it) || t.has(it.path) || !(KIDS.has(it.path) || SOUGHT.has(it.path))) return null;
    const set = where === 'reco' ? S.selected : FO.picked;
    let n = 0; for (const p of set.keys()) if (p.startsWith(it.path + '/')) n++;
    return n ? h('span', { class: 'keep repo' }, `안에서 ${nf.format(n)}개 선택`) : null;
  }
  /** 펼친 폴더 아래에 이어질 줄들 */
  function kidRows(where, it, depth) {
    if (!canUnfold(it) || !OPEN.has(`${where}|${it.path}`)) return [];
    const t = treeOf[where];
    const d = KIDS.get(it.path);
    const note = (text, ...more) => h('div', { class: 'row note', style: `--d:${depth}` }, h('span', {}, text), more);
    if (!d) return [];
    if (d.why) return [note(d.why, d.denied && h('button', { class: 'btn small', onclick: () => api.openPrivacySettings() }, '권한 설정 열기'))];
    if (d.loading) return [note('폴더를 여는 중이에요…')];
    const list = kidList(d, t.sort());
    const out = list.slice(0, d.shown).flatMap((k) => {
      const above = pickedAbove(t, k.path);
      const on = !k.reason && (t.has(k.path) || !!above);
      const key = rangeKey(k.path, { path: k.path, repo: k.repo }, (v) => pickKid(where, k, v, true));
      const row = h('label', { class: 'row kid' + (on ? ' picked' : ''), ondblclick: (e) => { e.preventDefault(); if (canUnfold(k)) unfold(where, k); else preview(k.path); } },
        h('input', { type: 'checkbox', checked: on, disabled: !!k.reason || k.size == null, 'aria-label': `${k.name} 선택`, 'data-key': key, onclick: (e) => e.stopPropagation(), onkeydown: (e) => foldKey(e, where, k), onchange: (e) => { const v = e.target.checked; rangePick(key, v); pickKid(where, k, v); t.paint(); } }),
        twist(where, k, depth), thumb(k.path, canUnfold(k)),
        h('div', { class: 'file' }, h('div', { class: 'name', title: k.path }, k.name), k.reason && h('div', { class: 'dir', title: k.reason }, k.reason)),
        insideBadge(where, k),
        k.repoDir ? h('span', { class: 'keep repo', title: REPO_WHY }, '프로젝트 폴더') : null,
        k.copy ? h('span', { class: 'keep', title: '내용이 똑같은 파일이 다른 폴더에도 있어요.' }, '사본 있음') : null,
        h('span', { class: 'acts' }, !k.isDir && iconBtn('eye', '미리보기', () => preview(k.path)), canUnfold(k) && openBtn(k), iconBtn('leave', 'Finder에서 보기', () => api.reveal(k.path))),
        h('span', { class: 'kind' }, kindOf(k.path, canUnfold(k))), h('span', { class: 'date num' }, fmtDate(k.mtimeMs)),
        h('span', { class: 'size num', 'data-p': k.path }, k.size == null ? '재는 중' : fmt(k.size)));
      return [row, ...kidRows(where, k, depth + 1)];
    });
    if (!list.length) out.push(note(d.hidden ? '보이는 파일은 없고 숨김 항목만 있어요.' : '비어 있는 폴더예요.'));
    else if (list.length > d.shown) out.push(note(`${nf.format(list.length)}개 가운데 ${nf.format(d.shown)}개를 보여드렸어요.`, h('button', { class: 'btn small', onclick: () => { d.shown += 200; t.paint(); } }, `${nf.format(Math.min(200, list.length - d.shown))}개 더 보기`)));
    else if (d.more > 0) out.push(note(`항목이 많아 ${nf.format(list.length)}개만 보여드려요. 나머지는 Finder에서 확인해 주세요.`));
    return out;
  }
  /** 오른쪽 · 왼쪽 화살표 키로 펼치고 접기 (Finder와 같음) */
  function foldKey(e, where, it) {
    if ((e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') || !canUnfold(it)) return;
    e.preventDefault(); e.stopPropagation();
    if (OPEN.has(`${where}|${it.path}`) !== (e.key === 'ArrowRight')) unfold(where, it).then(() => { const b = document.querySelector(`${FO ? '.sheet' : '#main'} input[data-key="${CSS.escape(e.target.dataset.key)}"]`); if (b) b.focus({ preventScroll: true }); });
  }

  // ---------- 폴더 열어 보기 ----------
  // 파일 하나를 보다가 그 폴더에 무엇이 더 있는지 보고, 몇 개만 또는 폴더째 휴지통으로 옮길 수 있다.
  // 지우면 안 되는 곳인지는 앱 본체(core/folder.js)가 정하고, 여기서는 그 이유를 보여준다.
  let FO = null; // { path, items, picked, sort, root }
  async function openFolder(dir, focus) {
    const res = await api.folderList(dir).catch(() => ({ ok: false, why: '폴더를 열 수 없어요.' }));
    if (!res.ok) {
      toast(res.why, res.denied ? { label: '권한 설정 열기', must: true, run: api.openPrivacySettings } : null);
      return false;
    }
    closeMenu();
    if (!FO) {
      $('toastRoot').replaceChildren(); // 앞에서 지웠다는 알림이 폴더 화면의 버튼을 가리지 않게
      const root = h('div', { class: 'overlay', onmousedown: (e) => { if (e.target === root) closeFolder(); } });
      $('modalRoot').append(root);
      FO = { root, sort: { key: 'size', dir: -1 }, q: '' };
      document.addEventListener('keydown', folderKeys);
    }
    for (const k of [...OPEN]) if (k.startsWith('sheet|')) OPEN.delete(k);
    if (FO.path !== res.path) { FO.note = null; FO.q = ''; if (FO.input) { FO.input.value = ''; FO.box.classList.remove('has-text'); } } // 다른 폴더로 옮겨 가면 앞의 알림과 검색어는 지운다
    const f = Object.assign(FO, res, { focus, picked: new Set(), measuring: res.items.some((i) => i.isDir) || res.hidden > 0, rest: 0, shown: FO.path === res.path && FO.shown ? FO.shown : 150, files: res.items.filter((i) => !i.isDir).length, order: null });
    for (const e of EARLY.splice(0)) sized(e);
    // 용량은 대개 금방 재므로 잠깐 기다렸다가 한 번에 보여준다. 큰 폴더는 먼저 열고 이어서 채운다
    for (let i = 0; i < 12 && f.measuring && FO === f && f.run === res.run; i++) await new Promise((ok) => setTimeout(ok, 25));
    if (FO !== f || f.run !== res.run) return true;
    paintFolder();
    const at = f.root.querySelector('.row.here, .pcard.here'); if (at) at.scrollIntoView({ block: 'center' });
    f.root.querySelector('.sheet').focus({ preventScroll: true });
    return true;
  }
  function closeFolder() {
    if (!FO) return;
    closeMenu();
    FO.root.remove(); FO = null;
    seek('sheet', '', []);
    document.removeEventListener('keydown', folderKeys);
    api.folderClose();
  }
  const folderKeys = (e) => { if (e.key === 'Escape' && FO && $('modalRoot').lastElementChild === FO.root) closeFolder(); };
  const EARLY = []; // 목록보다 먼저 도착한 용량
  function sized(e) {
    if (!FO || FO.run !== e.run) { EARLY.push(e); if (EARLY.length > 200) EARLY.shift(); return; }
    if (e.done) { FO.measuring = false; FO.order = null; } else {
      const it = FO.items.find((i) => i.path === e.path);
      if (it) { it.size = e.size; if (e.repo) it.repoDir = true; } else FO.rest += e.size;
      FO.files += e.count;
    }
    if (!FO.root.firstChild) return;
    if (!e.done) { putSize(e.path, e.size); const sub = FO.root.querySelector('.sheet-top .sub'); if (sub && !window.FILTER.words(FO.q).length) sub.textContent = folderSub(); return; }
    calm(() => { if (FO && FO.root.firstChild) paintFolder(); });
  }
  if (api.onFolderSize) api.onFolderSize(sized);
  const folderSub = () => `항목 ${nf.format(FO.items.length + FO.more)}개${FO.files > FO.items.length ? ` · 안쪽까지 파일 ${nf.format(FO.files)}개` : ''} · ${FO.measuring ? `${fmt(folderSize())}까지 쟀어요` : fmt(folderSize())}${FO.hidden ? ` · 숨김 항목 ${nf.format(FO.hidden)}개 포함` : ''}`;
  const folderSize = () => FO.items.reduce((n, i) => n + (i.size || 0), FO.rest);
  function folderItems() {
    // 용량을 재는 동안에는 줄이 자꾸 움직이지 않게, 다 잰 뒤에 한 번만 순서를 매긴다
    if (!FO.order) {
      FO.order = orderItems(FO.items, FO.sort);
    }
    return FO.order;
  }
  function folderNote(msg) {
    const f = FO;
    f.note = msg.replace(/ 휴지통을 비우면 공간이 확보돼요\./, '');
    paintFolder();
    clearTimeout(f.noteTimer);
    f.noteTimer = setTimeout(() => { f.note = null; if (FO === f) calm(() => { if (FO === f && !f.note) paintFolder(); }); }, 5000);
  }
  /** 폴더 화면의 검색 칸. 글자를 치는 동안 다시 그려지지 않도록 한 번만 만든다 */
  function folderSearch() {
    const f = FO;
    if (f.box) return f.box;
    const set = (v) => { if (FO !== f || f.q === v) return; f.q = v; f.shown = 150; f.note = null; f.box.classList.toggle('has-text', !!v); paintFolder(); f.root.querySelector('.sheet-list').scrollTop = 0; };
    f.input = h('input', { type: 'text', id: 'folderSearch', placeholder: '이 폴더 안에서 검색', 'aria-label': '이 폴더 안에서 검색', spellcheck: 'false', autocomplete: 'off',
      onkeydown: (e) => { if (e.key === 'Escape' && f.input.value) { e.stopPropagation(); f.input.value = ''; set(''); } } });
    onTyped(f.input, set);
    f.box = h('div', { class: 'search open' }, h('span', { class: 'ibtn', 'aria-hidden': 'true' }, icon('search')), f.input,
      h('button', { class: 'ibtn clear', title: '검색 지우기', 'aria-label': '검색 지우기', onclick: () => { f.input.value = ''; set(''); f.input.focus(); } }, icon('x')));
    return f.box;
  }
  /** 지금 폴더 화면에 보여줄 항목: 평소에는 바로 아래 것들, 검색 중이면 안쪽까지 찾은 것들 */
  function folderList() {
    const f = FO;
    const ws = window.FILTER.words(f.q);
    seek('sheet', ws.join(' '), ws.length ? [f.path] : []);
    if (!ws.length) return { ws, list: folderItems() };
    const top = f.items.filter((i) => { const n = window.FILTER.norm(i.name); return ws.every((w) => n.includes(w)); });
    const has = new Set(top.map((i) => i.path));
    const d = SEEK.sheet.by.get(f.path);
    return { ws, more: d ? d.more : 0, list: orderItems([...top, ...(d ? d.items.filter((k) => !has.has(k.path)) : [])], f.sort) };
  }
  function paintFolder() {
    const f = FO;
    const old = f.root.querySelector('.sheet-list'); const top = old ? old.scrollTop : 0;
    const held = f.root.contains(document.activeElement) ? document.activeElement.dataset.cmd : null;
    const here = f.crumbs[f.crumbs.length - 1];
    const word = (c) => (c.home ? '홈' : placeLabel(`h:${c.name}`));
    const n = f.picked.size;
    const top0 = new Map(f.items.map((i) => [i.path, i]));
    let pickedSize = 0; for (const p of f.picked) { const i = top0.get(p) || KID.get(p); if (i) pickedSize += i.size || 0; }
    const sortNow = SORTS.find((x) => x[0] === f.sort.key && x[1] === f.sort.dir);
    const { ws, list: all, more: extra } = folderList();
    const finding = ws.length > 0;
    const free = all.filter((i) => !i.reason);
    const covered = (p) => f.picked.has(p) || (finding && !!pickedAbove(treeOf.sheet, p));
    const flip = (it, v) => {
      if (it.reason) return;
      if (!v && !f.picked.has(it.path) && covered(it.path)) { dropOne('sheet', it); return; }
      if (v) { if (!covered(it.path)) treeOf.sheet.add(it); } else f.picked.delete(it.path);
    };
    const folds = all.some(canUnfold);
    // 항목이 수천 개면 나눠서 보여준다. 방금 보던 항목이 뒤쪽에 있으면 맨 위로 올려 바로 보이게 한다
    const seen = finding ? -1 : all.findIndex((i) => i.path === f.focus);
    const shown = seen >= f.shown ? [all[seen], ...all.slice(0, f.shown)] : all.slice(0, f.shown);
    const cards = zoomPx('sheet') > 0;
    const rows = shown.flatMap((it) => {
      const on = covered(it.path);
      const deep = it.path.slice(f.path.length + 1, -it.name.length - 1); // 검색으로 찾은 것이 이 폴더의 어디에 있는지
      const enter = it.isDir && !it.pack;
      const key = rangeKey(it.path, { path: it.path }, (v) => flip(it, v));
      const box = h('input', { type: 'checkbox', checked: on, disabled: !!it.reason, 'aria-label': `${it.name} 선택`, 'data-key': key, onclick: (e) => e.stopPropagation(), onkeydown: (e) => foldKey(e, 'sheet', it), onchange: (e) => { const v = e.target.checked; rangePick(key, v); flip(it, v); paintFolder(); } });
      if (cards) {
        const badge = [it.path === f.focus && !on ? h('span', { class: 'keep repo' }, '방금 보던 항목') : null, insideBadge('sheet', it), it.repoDir && !f.repo ? h('span', { class: 'keep repo', title: REPO_WHY }, '프로젝트 폴더') : null, it.copy ? h('span', { class: 'keep', title: '내용이 똑같은 파일이 다른 폴더에도 있어요.' }, '사본 있음') : null];
        return [bigCard(it, { name: it.name }, on, box, badge, { view: 'sheet', cls: it.path === f.focus ? ' here' : '', open: enter && iconBtn('open', '이 폴더 열기', () => openFolder(it.path)), sub: it.reason || (finding && (deep ? deep.split('/').join(' › ') : '이 폴더 바로 안')) })];
      }
      return [h('label', { class: 'row' + (on ? ' picked' : '') + (it.path === f.focus ? ' here' : ''), ondblclick: (e) => { e.preventDefault(); if (enter) openFolder(it.path); else preview(it.path); } },
        box,
        folds && twist('sheet', it, 0), thumb(it.path, enter),
        h('div', { class: 'file' }, h('div', { class: 'name', title: it.path }, it.name), it.reason ? h('div', { class: 'dir', title: it.reason }, it.reason) : finding && h('div', { class: 'dir' }, deep ? deep.split('/').join(' › ') : '이 폴더 바로 안')),
        it.path === f.focus && !on ? h('span', { class: 'keep repo' }, '방금 보던 항목') : null,
        insideBadge('sheet', it),
        it.repoDir && !f.repo ? h('span', { class: 'keep repo', title: REPO_WHY }, '프로젝트 폴더') : null,
        it.copy ? h('span', { class: 'keep', title: '내용이 똑같은 파일이 다른 폴더에도 있어요.' }, '사본 있음') : null,
        h('span', { class: 'acts' }, !it.isDir && iconBtn('eye', '미리보기', () => preview(it.path)), enter && iconBtn('open', '이 폴더 열기', () => openFolder(it.path)), iconBtn('leave', 'Finder에서 보기', () => api.reveal(it.path))),
        h('span', { class: 'kind' }, kindOf(it.path, enter)), h('span', { class: 'date num' }, fmtDate(it.mtimeMs)),
        h('span', { class: 'size num', 'data-p': it.path }, it.size == null ? '재는 중' : fmt(it.size))), ...kidRows('sheet', it, 1)];
    });
    const sheet = h('div', { class: 'sheet' + (old ? '' : ' fresh'), role: 'dialog', 'aria-modal': 'true', 'aria-label': `${word(here)} 폴더`, tabindex: '-1' },
      h('div', { class: 'sheet-top' },
        h('span', { class: 'tile ghost' }, icon('open')),
        h('div', { class: 'text' }, h('h2', { title: f.path }, word(here)),
          h('div', { class: 'sub num' }, finding ? `검색 결과 ${nf.format(all.length)}개${SEEK.sheet.busy ? ' · 안쪽 폴더까지 찾는 중' : ''}` : folderSub())),
        old ? null : [folderZoom(), folderSearch()], iconBtn('x', '닫기', closeFolder)),
      h('div', { class: 'cmdrow' },
        h('nav', { class: 'crumbs', 'aria-label': '폴더 위치' }, f.crumbs.map((c, i) => [i > 0 && icon('chev'), h('button', { disabled: i === f.crumbs.length - 1, title: c.path, onclick: () => openFolder(c.path, f.path) }, word(c))])),
        h('span', { class: 'grow' }), h('span', { class: 'flbl' }, '정렬'),
        menuBtn('fsort', '보여주는 순서 바꾸기', sortNow[2], false, () => SORTS.map((x) => ({ label: x[2], on: x === sortNow, run: () => { f.sort = { key: x[0], dir: x[1] }; f.order = null; paintFolder(); } })))),
      h('div', { class: 'cmdrow pick' },
        pickBtn('fo-all', '모두 선택', { off: S.busy || !free.length || free.every((i) => covered(i.path)), run: () => { if (!finding) f.picked.clear(); for (const i of free) if (!covered(i.path)) treeOf.sheet.add(i); paintFolder(); } }),
        pickBtn('fo-clear', '선택 해제', { off: S.busy || !n, run: () => { f.picked.clear(); paintFolder(); } }),
        h('span', { class: 'grow' }),
        h('div', { class: 'info num' + (n ? '' : ' none'), 'aria-live': 'polite' }, h('b', {}, n ? `${nf.format(n)}개 선택` : '고른 항목 없음'), n > 0 && h('span', {}, fmt(pickedSize))),
        h('button', { class: 'btn small', id: 'folderMoveBtn', 'data-cmd': 'fo-move', disabled: !n || S.busy, title: '지우지 않고, 고른 항목을 외장 디스크로 옮겨요', onclick: () => moveInFolder() }, icon('moveout'), '다른 디스크로'),
        h('button', { class: 'btn small' + (n ? ' primary' : ''), id: 'folderPickBtn', 'data-cmd': 'fo-trash', disabled: !n || S.busy, onclick: () => trashInFolder() }, icon('trash'), S.busy ? '옮기는 중…' : '휴지통으로 이동')),
      h('div', { class: 'sheet-list' }, cards && rows.length ? h('div', { class: 'pgrid' }, rows) : rows, !rows.length && h('div', { class: 'cell' }, h('div', { class: 'text' }, h('div', { class: 't' }, !finding ? '이 폴더는 비어 있어요' : SEEK.sheet.busy ? '안쪽 폴더까지 찾고 있어요' : `"${f.q.trim()}"에 맞는 이름이 이 폴더 안에 없어요`))),
        extra > 0 && all.length <= f.shown && h('p', { class: 'foot inpane num' }, `맞는 항목이 ${nf.format(extra)}개 더 있어요. 검색어를 더 자세히 넣어 주세요.`),
        finding && SEEK.sheet.cut && h('p', { class: 'foot inpane' }, '파일이 아주 많아 일부만 살펴봤어요. 더 안쪽 폴더를 열어서 찾아 주세요.'),
        all.length > f.shown && h('div', { class: 'cat-more' }, h('span', { class: 'num' }, `${nf.format(all.length)}개 가운데 ${nf.format(f.shown)}개`), h('button', { class: 'btn small', id: 'folderMore', onclick: () => { f.shown += 300; paintFolder(); } }, `${nf.format(Math.min(300, all.length - f.shown))}개 더 보기`)),
        !finding && f.more > 0 && all.length <= f.shown && h('p', { class: 'foot inpane' }, `항목이 많아 ${nf.format(f.items.length)}개만 보여드려요. 나머지는 Finder에서 확인해 주세요.`)),
      h('div', { class: 'sheet-foot' },
        h('button', { class: 'btn', onclick: () => api.reveal(f.path) }, icon('leave'), 'Finder에서 보기'),
        h('div', { class: 'why' + (f.note ? ' said' : f.repo && !f.reason ? ' warnt' : ''), role: 'status' }, f.note || f.reason || (f.repo ? '작업 중인 프로젝트 폴더예요. 지우면 프로젝트가 망가질 수 있어요.' : '')),
        h('button', { class: 'btn', id: 'folderMoveAllBtn', 'data-cmd': 'fo-moveall', disabled: !!f.reason || S.busy, title: f.reason || '이 폴더를 통째로 외장 디스크로 옮겨요', onclick: () => moveInFolder(true) }, icon('moveout'), '폴더 전체를 다른 디스크로'),
        h('button', { class: 'btn', id: 'folderAllBtn', 'data-cmd': 'fo-whole', disabled: !!f.reason || S.busy, title: f.reason || '이 폴더와 안에 든 것을 모두 휴지통으로 옮겨요', onclick: () => trashInFolder(true) }, icon('trash'), '폴더 전체를 휴지통으로')));
    // 검색 칸이 든 맨 윗줄은 그대로 두고 (치던 글자와 커서가 지워지지 않게) 나머지만 바꾼다
    const was = f.root.querySelector('.sheet');
    if (!was) f.root.replaceChildren(sheet);
    else {
      was.setAttribute('aria-label', sheet.getAttribute('aria-label'));
      was.querySelector('.sheet-top .text').replaceWith(sheet.querySelector('.sheet-top .text'));
      const next = [...sheet.children];
      [...was.children].forEach((el, i) => { if (i) el.replaceWith(next[i]); });
      was.classList.remove('fresh');
    }
    f.root.querySelector('.sheet-list').scrollTop = top;
    if (held) { const b = f.root.querySelector(`[data-cmd="${held}"]`); if (b && !b.disabled) b.focus({ preventScroll: true }); }
  }
  /** 폴더 화면에서 고른 항목(whole이면 폴더째)을 휴지통으로. 옮기기 직전에 안쪽까지 다시 살펴보고 알린다 */
  async function trashInFolder(whole) {
    const f = FO;
    if (!f || S.busy || $('modalRoot').lastElementChild !== f.root) return;
    const paths = whole ? [f.path] : [...f.picked];
    if (!paths.length || (whole && f.reason)) return;
    const x = await api.folderExamine(paths).catch(() => null);
    if (FO !== f || !x) return;
    if (!x.ok.length) {
      await modal({ glyph: 'shield', title: '지울 수 없는 항목이에요', body: `${x.blocked[0] ? x.blocked[0].reason : '다시 열어 확인해 주세요'}.`, confirm: '확인', cancel: null });
      return;
    }
    const alone = x.files - x.copies; // 다른 곳에서 똑같은 사본을 찾지 못한 파일
    const name = f.crumbs[f.crumbs.length - 1].name;
    const inside = whole ? [...f.items] : x.ok.map((o) => ({ name: o.path.slice(o.path.lastIndexOf('/') + 1), size: o.size }));
    inside.sort((a, b) => (b.size || 0) - (a.size || 0));
    const ok = await modal({
      glyph: 'trash',
      title: whole ? `"${name}" 폴더를 통째로 휴지통으로 옮길까요?` : `${nf.format(x.ok.length)}개 항목, ${fmt(x.size)}를 휴지통으로 옮길까요?`,
      body: [whole || x.files > x.ok.length ? `안에 든 파일은 모두 ${nf.format(x.files)}개, ${fmt(x.size)}예요. 바로 지워지지 않아서, 잘못 골랐다면 휴지통에서 다시 꺼낼 수 있어요.` : '바로 지워지지 않아요. 잘못 골랐다면 휴지통에서 다시 꺼낼 수 있어요.',
        x.repo > 0 && h('span', { class: 'warnline' }, '작업 중인 프로젝트 폴더의 파일이에요. 지우면 그 프로젝트가 망가질 수 있으니 확인해 주세요.'),
        x.last > 0 && h('span', { class: 'warnline num' }, `똑같은 파일 ${nf.format(x.last)}묶음은 사본까지 모두 이 안에 있어서, 지우면 하나도 남지 않아요.`),
        alone > 0 && h('span', { class: 'warnline num' }, `다른 곳에서 똑같은 사본을 찾지 못한 파일이 ${nf.format(alone)}개 있어요. 꼭 필요한 파일이 없는지 봐 주세요.`),
        x.cloud > 0 && h('span', { class: 'warnline' }, 'iCloud Drive에 있는 항목이라 다른 기기에서도 사라져요.'),
        x.blocked.length > 0 && h('span', { class: 'warnline num' }, `${nf.format(x.blocked.length)}개는 그대로 둬요: ${x.blocked[0].reason}.`)],
      list: [...inside.slice(0, 5).map((i) => ({ title: i.name, sub: fmt(i.size || 0) })), ...(inside.length > 5 ? [{ title: `그 밖의 ${nf.format(inside.length - 5)}개`, sub: fmt(inside.slice(5).reduce((n, i) => n + (i.size || 0), 0)) }] : [])],
      confirm: '휴지통으로 이동',
    });
    if (!ok || FO !== f) return;
    const work = sendToTrash(x.ok.map((o) => o.path), { folder: true });
    paintFolder();
    const res = await work;
    if (FO !== f) return;
    if (whole && res.trashed.includes(f.path)) { closeFolder(); return; } // 원래 보던 탭의 그 자리로 돌아간다
    const { sort } = f;
    if (await openFolder(f.path)) { f.sort = sort; } else closeFolder();
  }

  // ---------- 살펴보기 공통: 묶음(중복 묶음 · 추천 종류)과 그 안의 항목 ----------
  // 세 가지 보기(목록 · 계층 · 갤러리)가 모두 같은 자료와 같은 선택 규칙을 쓴다.
  let WORDS = { from: '', list: [] };
  const words = () => { if (WORDS.from !== S.query) WORDS = { from: S.query, list: window.FILTER.words(S.query) }; return WORDS.list; };
  const query = () => words().join(' ');
  const matches = (p, name) => window.FILTER.finds(p, words(), S.disk.home, name);
  // ---------- 필터 ----------
  // 크기 · 날짜 · 위치 · 종류 · 안전도 · 프로젝트 폴더. 탭마다 따로 기억하고, 새로 검사하면 처음으로 돌아간다.
  // 규칙은 검색과 같다: 묶음(중복 · 비슷한 사진)은 조건에 맞는 파일이 하나라도 있으면 통째로 보여주고,
  // 한꺼번에 고르는 버튼은 조건에 맞는 파일만 고른다.
  const { SIZES, DATES, EMPTY, placeLabel, passes, isOn, countPlaces } = window.FILTER;
  const F = { dups: { ...EMPTY }, reco: { ...EMPTY }, photos: { ...EMPTY }, types: { ...EMPTY } };
  function resetFilters() { for (const v of Object.keys(F)) F[v] = { ...EMPTY, repo: v === 'photos' && F.photos.repo }; }
  const narrowed = (view) => !!query() || isOn(F[view]);
  let GROUP_OF = null; // 확장자 → 파일 종류 묶음 이름 (이미지, 동영상 …)
  function kindGroup(path, isDir) {
    if (isDir) return '폴더';
    if (!GROUP_OF || GROUP_OF.from !== S.result) { GROUP_OF = { from: S.result, map: new Map() }; for (const g of S.result.typeGroups || []) for (const e of g.exts) GROUP_OF.map.set(e, g.title); }
    const dot = path.lastIndexOf('.');
    return (dot > path.lastIndexOf('/') + 1 && GROUP_OF.map.get(path.slice(dot + 1).toLowerCase())) || '그 밖의 파일';
  }
  /** 이 파일이 지금 탭의 검색어와 필터에 맞는지 */
  function hit(view, f, without) {
    const v = without ? { ...F[view], [without]: EMPTY[without] } : F[view];
    return matches(f.path, f.name) && passes(f, v, S.disk.home) && (v.kind === 'all' || kindGroup(f.path, f.isDir) === v.kind);
  }
  /** 묶음을 보여줄지: 조건에 맞는 파일이 하나라도 있으면. 프로젝트 폴더를 숨길 때는 지울 만한 것이 그 밖에도 있어야 한다 */
  const onlyRepo = (g) => g.files.some((f) => f.repo) && g.files.every((f) => f.repo || f.path === g.keep);
  const showGroup = (view, g) => g.files.some((f) => hit(view, f)) && !(F[view].repo && onlyRepo(g));
  // 하나를 지우면 그 묶음의 용량이 줄어 순서가 바뀐다. 보던 카드가 다른 데로 옮겨 가지 않도록,
  // 정렬이나 필터를 바꾸기 전까지는 처음 매긴 순서를 지킨다. 새로 생긴 것(휴지통 등)은 뒤에 붙인다.
  const STEADY = new Map();
  function steady(view, key, list, idOf, tier = () => 0) {
    const m = STEADY.get(view);
    if (m && m.key === key) {
      const at = (x) => (m.at.has(idOf(x)) ? m.at.get(idOf(x)) : Infinity);
      const was = new Map(list.map((x, i) => [x, [tier(x), at(x), i]]));
      list = [...list].sort((a, b) => { const x = was.get(a); const y = was.get(b); return x[0] - y[0] || (x[1] === y[1] ? x[2] - y[2] : x[1] - y[1]); });
    }
    STEADY.set(view, { key, at: new Map(list.map((x, i) => [idOf(x), i])) });
    return list;
  }
  // ---------- 폴더 안까지 찾기 ----------
  // 정리 추천의 폴더와 폴더 화면에서는 안쪽에 든 파일도 이름으로 찾는다. 찾는 일은 앱 본체(core/find.js)가 하고, 찾는 대로 나눠서 받는다.
  const blankSeek = () => ({ key: '', run: 0, by: new Map(), busy: false, cut: false, ver: 0, timer: null });
  const SEEK = { reco: blankSeek(), sheet: blankSeek() };
  const SOUGHT = new Set(); // 안에서 무언가 찾은 적이 있는 폴더 (안에서 고른 개수를 적어 주려고)
  let seekNo = 0;
  function clearSeek() { for (const s of Object.values(SEEK)) { clearTimeout(s.timer); Object.assign(s, blankSeek(), { ver: s.ver + 1 }); } SOUGHT.clear(); }
  function seek(where, q, dirs) {
    const s = SEEK[where];
    const key = q ? `${q}\0${where === 'sheet' ? dirs.join() : ''}` : '';
    if (s.key === key) return;
    clearTimeout(s.timer);
    Object.assign(s, { key, run: ++seekNo, by: new Map(), busy: !!q && dirs.length > 0, cut: false, ver: s.ver + 1 });
    const run = s.run;
    const send = () => api.folderFind({ where, run, query: q, dirs: s.busy ? dirs : [] }).catch(() => {}).then(() => { if (s.run === run && s.busy) { s.busy = false; seekPaint(where); } });
    if (s.busy) s.timer = setTimeout(send, 180); else send(); // 글자를 치는 동안에는 기다렸다가 한 번만 찾는다
  }
  function found(e) {
    const s = SEEK[e.where];
    if (!s || s.run !== e.run) return;
    if (e.done) { s.busy = false; s.cut = e.cut; seekPaint(e.where); return; }
    const at = s.by.get(e.root) || { items: [], more: 0 };
    at.items.push(...e.items); at.more = Math.max(at.more, e.more);
    s.by.set(e.root, at); SOUGHT.add(e.root);
    for (const k of e.items) if (!KID.has(k.path)) KID.set(k.path, k);
    if (!s.paint) s.paint = setTimeout(() => { s.paint = null; if (s.busy) seekPaint(e.where); }, 250);
  }
  function seekPaint(where) {
    calm(() => {
      SEEK[where].ver++;
      if (where === 'sheet') { if (FO && FO.root.firstChild) paintFolder(); } else if (S.view === 'reco' && !S.scanning) renderMain();
    });
  }
  if (api.onFolderFound) api.onFolderFound(found);
  /** 정리 추천에서: 이름이 맞지 않는 폴더들의 안쪽을 찾는다. 사람이 넣어 둔 것이 많은 다운로드부터 본다 */
  function seekReco() {
    const q = query();
    if (!q) { seek('reco', '', []); return; }
    if (SEEK.reco.key === `${q}\0`) return;
    const order = (c) => (c.id === 'oldDownloads' ? 0 : c.safety === 'review' ? 1 : 2);
    const cats = [...S.result.categories].filter((c) => !['iosBackups', 'trash', 'dev', 'adobe', 'parts', 'ai', 'chats'].includes(c.id)).sort((a, b) => order(a) - order(b)); // 기기 백업이나 개발 도구가 쌓은 자료 안의 이름은 뜻 없는 기호뿐이고, 프로젝트 복사본 안의 파일은 원본에도 있다
    seek('reco', q, cats.flatMap((c) => c.items).filter((i) => canUnfold(i) && !matches(i.path, i.name)).map((i) => i.path));
  }
  /** 이 폴더 안에서 찾은 것들 */
  function innerOf(i) {
    if (!i.isDir || !words().length || matches(i.path, i.name)) return [];
    const d = SEEK.reco.by.get(i.path);
    return d ? d.items.filter((k) => !k.reason && hit('reco', k)).map((k) => ({ ...k, inside: i.path, ...(i.repo ? { repo: true } : null) })) : [];
  }
  const innerMore = (c) => (words().length ? c.items.reduce((n, i) => n + ((SEEK.reco.by.get(i.path) || {}).more || 0), 0) : 0);
  const SEC_CACHE = new Map(); // 같은 조건으로 다시 그릴 때 수만 개를 또 정렬하지 않는다
  function sections(kind) {
    const key = JSON.stringify([kind, sortOf(kind), query(), F[kind]]);
    let out = SEC_CACHE.get(key);
    if (!out || out.ver !== SEEK.reco.ver) { if (SEC_CACHE.size > 6) SEC_CACHE.clear(); out = steady(kind, key, makeSections(kind), (x) => x.id, (x) => (kind === 'reco' && x.safety !== 'safe' ? 1 : 0)); out.ver = SEEK.reco.ver; SEC_CACHE.set(key, out); }
    return out;
  }
  function makeSections(kind) {
    const r = S.result;
    const byItem = sorter((i) => ({ name: i.label, kind: i.kind, date: i.mtimeMs || 0, size: i.size }), kind);
    if (kind === 'dups') {
      return r.groups
        .filter((g) => showGroup(kind, g)) // 묶음은 통째로 봐야 고를 수 있으므로 하나라도 맞으면 전부 보여준다
        .map((g) => {
          const keepName = split(g.keep).name;
          const fileKind = kindOf(g.keep, false);
          return {
            id: g.hash, kind, group: g, title: keepName, thumbPath: g.keep, total: g.wasted, fileKind,
            date: Math.max(...g.files.map((f) => f.mtimeMs || 0)),
            sub: `똑같은 파일 ${g.files.length}개 · 각 ${fmt(g.size)}`,
            // 중복에서는 "어디에 있느냐"가 판단 기준이므로 위치를 제목으로 쓴다
            items: g.files.map((f) => { const s = split(f.path); const cut = s.dir.lastIndexOf('/') + 1; return { ...f, label: s.dir, pre: s.dir.slice(0, cut), leaf: s.dir.slice(cut), sub: s.name === keepName ? '같은 이름' : s.name, name: s.name, dir: s.dir, kind: fileKind, keep: f.path === g.keep }; })
              .sort(S.sort.key === 'date' ? byItem : (x, y) => ko.compare(x.label, y.label)),
          };
        })
        .sort(sorter((x) => ({ name: x.title, kind: x.fileKind, date: x.date, size: x.total, count: x.items.length }), kind));
    }
    const tight = narrowed(kind);
    const folds = r.categories.some((c) => c.items.some(canUnfold));
    const pickDate = sortOf(kind).dir > 0 ? Math.min : Math.max;
    const byCard = sorter((x) => ({ name: x.title, kind: x.title, date: x.items.reduce((d, i) => (d == null ? i.mtimeMs || 0 : pickDate(d, i.mtimeMs || 0)), null) || 0, size: x.total }), kind);
    return r.categories
      .filter((c) => F.reco.safety === 'all' || c.safety === F.reco.safety)
      .map((c) => {
        // 검색할 때는 폴더 안에서 찾은 것도 한 줄씩 나온다. 이름이 맞는 폴더는 폴더 하나로만 보여준다
        const items = c.items.flatMap((i) => (hit(kind, i) ? [i] : innerOf(i)))
          .map((i) => { const s = split(i.path); return { ...i, label: i.name || s.name, sub: s.dir, name: i.name || s.name, dir: s.dir, kind: kindOf(i.path, i.isDir) }; })
          .sort(byItem);
        return {
          id: c.id, kind, cat: c, title: c.title, tileId: c.id, safety: c.safety, desc: c.desc, unknown: c.unknownSize, action: c.action, more: innerMore(c), folds, // 폴더가 없는 종류에도 화살표 칸을 비워 둬 이름이 모두 같은 자리에서 시작한다
          total: tight ? items.reduce((n, i) => n + i.size, 0) : c.total, items,
        };
      })
      .filter((x) => !tight || x.items.length > 0)
      // 지워도 안전한 것이 늘 먼저. 그 안에서는 종류 카드도 고른 순서를 따른다 (펼치지 않아도 순서가 바뀐 것이 보이게)
      .sort((x, y) => (x.safety === 'safe' ? 0 : 1) - (y.safety === 'safe' ? 0 : 1) || byCard(x, y));
  }
  // 폴더를 고르면 그 안의 파일도 함께 사라지므로, "고른 것"에는 고른 폴더 안의 파일도 포함해서 따진다
  const goneFn = () => coveredFn(S.selected);
  /** 항목 하나를 고르거나 해제한다. 어느 보기에서든 이 함수 하나만 거친다. 거절되면 false. */
  function toggleItem(sec, it, on, quiet) {
    if (sec.group) {
      const gone = goneFn();
      if (!on && !S.selected.has(it.path) && gone(it.path)) {
        if (!quiet) toast('이 파일이 들어 있는 폴더가 선택돼 있어요. 정리 추천에서 폴더 선택을 먼저 해제하세요.');
        return false;
      }
      if (on && !sec.group.files.some((x) => x.path !== it.path && !gone(x.path))) {
        if (!quiet) toast('똑같은 파일 중 하나는 꼭 남겨야 해요.');
        return false;
      }
    }
    // 폴더째 골라 둔 것 가운데 하나만 끄기: 그것만 빼고 나머지를 고른 상태로 바꾼다
    if (!on && it.inside && !S.selected.has(it.path) && pickedAbove(treeOf.reco, it.path)) { dropOne('reco', it); return quiet !== true; }
    if (on && it.inside && pickedAbove(treeOf.reco, it.path)) return true; // 이미 폴더째 골라 둠
    pickFile(it, on);
    return true;
  }
  // 고른 것 가운데 프로젝트 폴더(저장소) 안의 파일이 몇 개인지 지우기 직전에 알려 주려고 적어 둔다
  const REPO = new Set();
  function pickFile(it, on) { if (on && it.repo) REPO.add(it.path); if (on) dropInside(S.selected, it); toggle(it.path, it.size, on); }
  // ---------- Shift로 범위 고르기 ----------
  // 하나를 누른 뒤 Shift를 누른 채 다른 줄을 누르면, 그 사이의 줄이 모두 같은 상태가 된다 (Finder와 같은 방식).
  // 사이에 낀 "원본 추정 · 추천" 파일과 프로젝트 폴더 파일은 실수로 고르지 않게 건너뛴다.
  // 다만 시작과 끝을 모두 프로젝트 폴더 파일로 직접 눌렀다면, 그 파일들을 고르려는 뜻이므로 프로젝트 폴더 파일도 함께 고른다.
  const RANGE = { anchor: null, shift: false, reg: new Map() };
  document.addEventListener('mousedown', (e) => {
    RANGE.shift = e.shiftKey;
    if (e.shiftKey && e.target.closest && e.target.closest('label.row, .pcard, .crow, .cellthumb')) e.preventDefault(); // 글자가 드래그 선택되지 않게
  }, true);
  document.addEventListener('keydown', () => { RANGE.shift = false; }, true);
  /** 줄 하나를 범위 고르기에 등록한다. it: 그 줄의 파일 { keep, repo }, apply(on): 그 줄 하나를 고르거나 해제 */
  function rangeKey(key, it, apply) { RANGE.reg.set(key, { it, apply }); return key; }
  /** 범위 안의 줄들을 한꺼번에 처리한다. 누른 줄(to) 자체는 부른 쪽에서 따로 처리한다 */
  function applyRange(rows, from, to, on) {
    const repoToo = !!(from.it.repo && to.it.repo);
    let skipped = 0;
    for (const r of rows) {
      if (r === to) continue;
      if (on && r.it.keep) continue;
      if (on && r.it.repo && !repoToo) { if (r !== from) skipped++; continue; }
      r.apply(on);
    }
    if (skipped) toast(`프로젝트 파일 ${nf.format(skipped)}개는 건너뛰었어요. 처음과 끝을 모두 프로젝트 파일로 누르면 함께 골라요.`);
  }
  /** 체크 상자를 눌렀을 때: Shift를 누르고 있었으면 앞서 누른 줄부터 여기까지 처리하고 true */
  function rangePick(key, on) {
    const anchor = RANGE.anchor;
    RANGE.anchor = key;
    if (!RANGE.shift || !anchor || anchor === key) return false;
    const keys = [...document.querySelectorAll(FO ? '.sheet input[data-key]' : '#main input[data-key]')].map((x) => x.dataset.key);
    const a = keys.indexOf(anchor), b = keys.indexOf(key);
    if (a < 0 || b < 0) return false;
    const rows = keys.slice(Math.min(a, b), Math.max(a, b) + 1).map((k) => RANGE.reg.get(k)).filter(Boolean);
    applyRange(rows, RANGE.reg.get(anchor), RANGE.reg.get(key), on);
    return true;
  }
  /** 계층 · 갤러리: 지금 보고 있는 항목(here)부터 Shift로 누른 항목(x)까지 고르거나 해제한다 */
  function rangeTo(kind, list, here, x) {
    const on = !S.selected.has(x.i.path);
    const rows = list.map(({ s, i }) => ({ it: i, apply: (v) => toggleItem(s, i, v, true) }));
    const a = Math.max(0, list.findIndex((y) => y.i === here)), b = list.indexOf(x);
    applyRange(rows.slice(Math.min(a, b), Math.max(a, b) + 1), rows[a], rows[b], on);
    toggleItem(x.s, x.i, on, a !== b);
    S.cur[kind] = { sec: x.s.id, item: x.i.path };
    render();
  }
  function checkbox(sec, it, on) {
    const key = rangeKey(`${sec.id || sec.kind || ''}|${it.path}`, it, (v) => toggleItem(sec, it, v, true));
    return h('input', {
      type: 'checkbox', checked: on, 'aria-label': `${it.name} 선택`, 'data-key': key,
      onclick: (e) => e.stopPropagation(),
      onkeydown: sec.folds && S.mode === 'list' ? (e) => foldKey(e, 'reco', it) : null,
      onchange: (e) => {
        if (rangePick(key, e.target.checked)) { toggleItem(sec, it, e.target.checked, true); render(); return; }
        if (!toggleItem(sec, it, e.target.checked)) e.target.checked = !e.target.checked; else render();
      },
    });
  }
  // 자동으로 고르지 않은 까닭을 파일 옆에 바로 적는다. 직접 고르면 사라진다
  const REPO_WHY = '클로드 코드나 Codex 같은 도구로 작업하는 프로젝트 폴더 안의 파일이에요. 지우면 그 프로젝트가 망가질 수 있어서 자동으로는 고르지 않아요. 필요 없는 파일이면 직접 눌러서 고를 수 있어요.';
  const repoBadge = (short) => h('span', { class: 'keep repo', title: REPO_WHY }, '프로젝트 파일', !short && h('span', { class: 'extra' }, ' · 자동 선택 안 함'));
  const keepBadge = (it, on) => (it.repo && !on ? repoBadge()
    : it.keep && !on && h('span', { class: 'keep', title: '이름과 위치, 날짜로 볼 때 원본으로 보이는 파일이에요. 이 파일을 남기고 나머지를 지우는 것을 추천해요.' }, '남길 파일로 추천'));
  function secHeadTools(sec, gone) {
    if (sec.group) return null;
    const picked = sec.items.filter((i) => gone(i.path));
    const all = sec.items.length > 0 && picked.length === sec.items.length;
    return h('div', { class: 'cat-tools' },
      h('label', {}, h('input', {
        type: 'checkbox', checked: all, indeterminate: picked.length > 0 && !all,
        onchange: (e) => { for (const i of sec.items) if (!(e.target.checked && i.repo)) pickFile(i, e.target.checked); render(); },
      }), `전체 선택 (${nf.format(sec.items.length)}개)`),
      h('span', { class: 'grow' }));
  }
  function trashActions() {
    return h('div', { class: 'cat-actions' },
      h('button', { class: 'btn', onclick: emptyTrash }, icon('trash'), '휴지통 비우기…'),
      h('button', { class: 'btn plain', onclick: () => api.openTrash() }, 'Finder에서 휴지통 열기'),
      blind() && !S.canSee && h('button', { class: 'btn plain', onclick: () => api.openPrivacySettings() }, '권한 설정 열기'));
  }
  // ---------- 조작 줄: 정렬 · 필터 + 고르기 · 휴지통 ----------
  // 규칙 (DESIGN.md 4-1): 어느 탭이든 같은 자리에 같은 순서로 둔다. 쓸 수 없는 버튼은 없애지 않고 흐리게 해서
  // 고르기 전후로 버튼의 자리가 움직이지 않게 한다.
  let MENU = null;
  function closeMenu() {
    if (!MENU) return;
    const m = MENU; MENU = null;
    m.el.remove();
    document.removeEventListener('mousedown', m.out, true);
    window.removeEventListener('resize', closeMenu);
    const b = document.querySelector(`[data-menu="${m.id}"]`);
    if (b) b.setAttribute('aria-expanded', 'false');
  }
  /** 버튼 아래에 고르는 목록을 편다. items: [{ label, note, on, run }] 또는 'sep' */
  async function openMenu(id, title, itemsFn) {
    if (MENU && MENU.id === id) { closeMenu(); return; }
    closeMenu();
    const items = await itemsFn();
    const btn = document.querySelector(`[data-menu="${id}"]`);
    if (!btn || MENU) return;
    const el = h('div', { class: 'menu', role: 'menu', 'aria-label': title }, items.map((x) => (x === 'sep' ? h('div', { class: 'msep', role: 'separator' })
      : h('button', { role: 'menuitemradio', 'aria-checked': String(!!x.on), onclick: () => { closeMenu(); x.run(); const b = document.querySelector(`[data-menu="${id}"]`); if (b) b.focus({ preventScroll: true }); } },
        h('i', { class: 'mcheck' }, x.on ? icon('check') : null), h('span', { class: 'mlabel' }, x.label), x.note != null && h('span', { class: 'mnote num' }, x.note)))));
    el.addEventListener('keydown', (e) => {
      const all = [...el.querySelectorAll('button')]; const at = all.indexOf(document.activeElement);
      const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[e.key];
      if (to != null) { e.preventDefault(); all[(to + all.length) % all.length].focus(); }
      if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); closeMenu(); btn.focus({ preventScroll: true }); }
      e.stopPropagation();
    });
    document.body.append(el);
    const r = btn.getBoundingClientRect();
    el.style.top = `${r.bottom + 6}px`;
    el.style.left = `${Math.max(12, Math.min(r.left, window.innerWidth - el.offsetWidth - 16))}px`;
    el.style.maxHeight = `${Math.max(160, window.innerHeight - r.bottom - 26)}px`;
    const out = (e) => { if (!el.contains(e.target) && !(e.target.closest && e.target.closest(`[data-menu="${id}"]`))) closeMenu(); };
    MENU = { id, el, out };
    document.addEventListener('mousedown', out, true);
    window.addEventListener('resize', closeMenu);
    btn.setAttribute('aria-expanded', 'true');
    (el.querySelector('[aria-checked="true"]') || el.querySelector('button')).focus({ preventScroll: true });
  }
  function menuBtn(id, title, label, on, itemsFn) {
    return h('button', { class: 'fbtn' + (on ? ' on' : ''), 'data-menu': id, 'data-cmd': id, title, 'aria-haspopup': 'menu', 'aria-expanded': String(!!MENU && MENU.id === id), onclick: () => openMenu(id, title, itemsFn) },
      h('span', {}, label), icon('chev', 'down'));
  }
  function setFilter(view, patch) {
    Object.assign(F[view], patch);
    S.dupShown = 40; S.catShown = {}; P.shown = 20; T.limit = 100;
    if (view === 'photos') { try { localStorage.setItem('photoHideRepo', F.photos.repo ? '1' : '0'); } catch { /* 저장 못 해도 괜찮음 */ } }
    renderMain();
    $('main').scrollTop = 0;
  }
  const FILTER_NAME = { date: '날짜', size: '크기', place: '위치', kind: '종류', safety: '안전도' };
  const SAFETY = { safe: '지워도 안전', review: '확인 후 삭제' };
  const filterLabel = (field, v) => (v === 'all' ? FILTER_NAME[field] : field === 'date' ? DATES.find((x) => x[0] === v)[1] : field === 'size' ? SIZES.find((x) => x[0] === v)[1]
    : field === 'place' ? placeLabel(v) : field === 'safety' ? SAFETY[v] : v);
  /** 이 탭에 있는 모든 파일 (위치 · 종류별 개수를 세는 데 쓴다) */
  function filesOf(view) {
    if (view === 'photos') return P.groups.flatMap((g) => g.files);
    return view === 'dups' ? S.result.groups.flatMap((g) => g.files) : S.result.categories.flatMap((c) => c.items);
  }
  function filterBtn(view, field) {
    const v = F[view][field];
    return menuBtn(`f-${field}`, `${FILTER_NAME[field]}로 좁혀 보기`, filterLabel(field, v), v !== 'all', async () => {
      let rows = [];
      if (field === 'date') rows = DATES.map((x) => [x[0]]);
      else if (field === 'size') rows = SIZES.map((x) => [x[0]]);
      else if (field === 'safety') rows = Object.keys(SAFETY).map((x) => [x]);
      else if (field === 'place') rows = view === 'types' ? await api.typesPlaces({ exts: typeExts(), query: query(), filter: F.types }).catch(() => []) : countPlaces(filesOf(view).filter((f) => hit(view, f, 'place')), S.disk.home);
      else {
        const n = new Map();
        for (const f of filesOf(view)) if (hit(view, f, 'kind')) { const k = kindGroup(f.path, f.isDir); n.set(k, (n.get(k) || 0) + 1); }
        rows = [...n].sort((a, b) => b[1] - a[1]);
      }
      if (v !== 'all' && !rows.some((x) => x[0] === v)) rows.unshift([v, 0]);
      return [{ label: '전체', on: v === 'all', run: () => setFilter(view, { [field]: 'all' }) }, 'sep',
        ...rows.map(([id, n]) => ({ label: filterLabel(field, id), note: n == null ? null : `${nf.format(n)}개`, on: v === id, run: () => setFilter(view, { [field]: id }) }))];
    });
  }
  function sortMenu(list, isOn, run) {
    const cur = list.find(isOn) || list[0];
    return [h('span', { class: 'flbl' }, '정렬'), menuBtn('sort', '보여주는 순서 바꾸기', cur[2], false, () => list.map((x) => ({ label: x[2], on: x === cur, run: () => run(x) })))];
  }
  // 숨길 것이 없으면 버튼을 없애지 않고 흐리게 둔다 (탭마다 버튼이 있다 없다 하지 않게)
  const hasRepo = (view) => F[view].repo || (view === 'types' ? !!T.repos : view === 'reco' ? S.result.categories.some((c) => c.items.some((i) => i.repo)) : (view === 'photos' ? P.groups : S.result.groups).some(onlyRepo));
  function filterRow(view, fields) {
    return [h('span', { class: 'fsep' }), h('span', { class: 'flbl' }, '필터'), fields.map((x) => filterBtn(view, x)),
      h('button', {
        class: 'fbtn' + (F[view].repo ? ' on' : ''), id: 'hideRepo', 'data-cmd': 'repo', disabled: !hasRepo(view), 'aria-pressed': String(F[view].repo),
        title: '프로젝트 폴더 안의 파일은 자동으로 고르지 않아요. 바로 지울 수 있는 것만 보고 싶을 때 감추세요.', onclick: () => setFilter(view, { repo: !F[view].repo }),
      }, F[view].repo && icon('check'), '프로젝트 파일 숨기기'),
      isOn(F[view]) && h('button', { class: 'fbtn clear', id: 'clearFilter', 'data-cmd': 'clearf', onclick: () => setFilter(view, { ...EMPTY }) }, icon('x'), '필터 지우기')];
  }
  // 고르기 버튼 하나. 쓸 수 없으면 흐리게만 한다
  const pickBtn = (cls, label, { run, off, on, title } = {}) => h('button', { class: `btn small ${cls}`, 'data-cmd': cls, disabled: !!off, 'aria-pressed': on == null ? null : String(!!on), title, onclick: run }, label);
  const moveLabel = () => (S.busy ? (S.moving && S.moving.total > 20 ? `옮기는 중 ${nf.format(S.moving.done)} / ${nf.format(S.moving.total)}` : '옮기는 중…') : '휴지통으로 이동');
  /** 고른 것 전부를 옮기는 버튼. 화면마다 하나뿐이다 */
  function trashBtn(cls) {
    const n = S.selected.size;
    return h('button', { class: `btn ${cls}` + (n ? ' primary' : ''), id: 'trashBtn', 'data-cmd': 'trash', disabled: !n || S.busy, title: '고른 항목을 모두 휴지통으로 옮겨요 (⌘ + Delete)', onclick: () => trashSelected() }, icon('trash'), moveLabel());
  }
  const clearSelection = () => { S.selected.clear(); render(); };
  /** 고른 것 가운데 지금 이 탭의 목록에 나오지 않는 것이 몇 개인지. 모르면 0 */
  function selectedElsewhere() {
    if (!S.selected.size || S.view === 'types') return 0;
    const files = S.view === 'photos' ? photoList().flatMap((g) => g.files) : sections(S.view).flatMap((x) => x.items);
    const here = new Set(); for (const f of files) if (S.selected.has(f.path)) here.add(f.path);
    // 폴더를 펼쳐 안에서 고른 것도 이 목록에 있는 것으로 센다
    if (S.view === 'reco' && KID.size) { const under = coveredFn(new Set(files.filter((f) => f.isDir).map((f) => f.path))); for (const p of S.selected.keys()) if (!here.has(p) && KID.has(p) && under(p)) here.add(p); }
    return S.selected.size - here.size;
  }
  function pickRow(btns) {
    const n = S.selected.size;
    const gain = n ? selGain() : null;
    const away = selectedElsewhere();
    return h('div', { class: 'cmdrow pick' }, btns,
      pickBtn('p-clear', '선택 해제', { off: !n || S.busy, run: clearSelection }),
      h('span', { class: 'grow' }),
      h('div', { class: 'info num' + (n ? '' : ' none'), 'aria-live': 'polite' }, h('b', {}, n ? `${nf.format(n)}개 선택` : '고른 항목 없음'),
        n > 0 && h('span', {}, gain.shared ? `실제 확보 약 ${fmt(gain.real)}` : fmt(gain.real)),
        away > 0 && h('span', { class: 'away', title: '다른 탭에서 고른 것이거나, 검색 · 필터 때문에 지금 목록에 나오지 않는 것이에요. 휴지통으로 이동을 누르면 함께 옮겨져요.' }, `이 목록에 없는 ${nf.format(away)}개 포함`)),
      h('button', { class: 'btn small', id: 'moveBtn', 'data-cmd': 'move', disabled: !n || S.busy, title: '지우지 않고, 고른 항목을 모두 외장 디스크로 옮겨요', 'aria-label': '다른 디스크로 옮기기', onclick: moveSelected }, icon('moveout'), h('span', { class: 'long' }, '다른 디스크로')),
      trashBtn('small'));
  }
  const nothing = (n) => { if (!n) toast('지금 조건에서는 자동으로 고를 것이 없어요. 필요하면 하나씩 눌러 고르세요.'); };
  const skippedRepo = (n) => { if (n) toast(`프로젝트 파일 ${nf.format(n)}개는 지우면 프로젝트가 망가질 수 있어서 고르지 않았어요. 필요 없으면 직접 눌러 고르세요.`); };
  /** 목록에 나온 파일을 모두 고른다. 프로젝트 폴더 안의 파일은 건너뛰고 알린다 */
  function pickAll(files) {
    let skipped = 0;
    for (const f of files) { if (f.repo) skipped++; else if (!(f.inside && pickedAbove(treeOf.reco, f.path))) { dropInside(S.selected, f); S.selected.set(f.path, f.size); } }
    render(); skippedRepo(skipped);
  }
  function renderCmd() {
    const bar = $('cmdbar');
    const v = S.view;
    const ready = !!S.result && !S.scanning && !S.restoring;
    let rows = null;
    if (ready && ((v === 'dups' && S.result.groups.length) || (v === 'reco' && S.result.categories.length))) {
      const list = v === 'dups' ? DUP_SORTS : SORTS;
      const cur = sortOf(v);
      rows = [h('div', { class: 'cmdrow' }, sortMenu(list, (x) => x[0] === cur.key && x[1] === cur.dir, (x) => putSort(x[0], x[1])),
        filterRow(v, v === 'dups' ? ['date', 'size', 'place', 'kind'] : ['date', 'size', 'place', 'kind', 'safety'])),
      v === 'dups' ? pickRow([
        pickBtn('p-rec', '추천만 남기기', { off: !sections(v).length, title: '묶음마다 원본으로 보이는 것 하나만 남기고 골라요', run: () => { const n = selectDuplicates('keep', narrowed(v)); render(); nothing(n); } }),
        pickBtn('p-new', '최근 것만 남기기', { off: !sections(v).length, title: '묶음마다 가장 최근에 수정한 것 하나만 남기고 골라요', run: () => { const n = selectDuplicates('newest', narrowed(v)); render(); nothing(n); } })])
        : pickRow([
          pickBtn('p-rec', '안전한 것만 선택', { off: !sections(v).some((c) => c.safety === 'safe' && c.items.length), title: '"지워도 안전" 표시가 붙은 항목만 골라요', run: () => {
            const keeps = new Set(S.result.groups.map((g) => g.keep)); let n = 0;
            for (const c of sections(v)) if (c.safety === 'safe') for (const i of c.items) if (!keeps.has(i.path) && !i.repo) { if (!(i.inside && pickedAbove(treeOf.reco, i.path))) { dropInside(S.selected, i); S.selected.set(i.path, i.size); } n++; }
            render(); nothing(n);
          } }),
          pickBtn('p-all', '모두 선택', { off: !sections(v).some((c) => c.items.length), title: '지금 목록에 나온 항목을 모두 골라요. "확인 후 삭제" 항목도 들어가요', run: () => pickAll(sections(v).flatMap((c) => c.items)) })])];
    } else if (ready && v === 'photos' && P.state === 'done' && P.groups.length) {
      const level = h('div', { class: 'seg', role: 'group', 'aria-label': '얼마나 비슷한 것까지' }, [['same', '거의 똑같은 것만'], ['near', '비슷한 것까지']].map(([x, l]) =>
        h('button', { 'aria-pressed': String(P.level === x), 'data-level': x, 'data-cmd': `lv-${x}`, onclick: () => setPhotoLevel(x) }, l)));
      rows = [h('div', { class: 'cmdrow' }, sortMenu(PHOTO_SORTS, (x) => x[0] === P.sort, (x) => setPhotoSort(x[0])), filterRow(v, ['date', 'size', 'place']), h('span', { class: 'grow' }), level),
        pickRow([
          pickBtn('p-rec', '추천만 남기기', { off: !photoList().length, title: '묶음마다 화소가 많고 용량이 큰 사진 하나만 남기고 골라요', run: () => {
            let n = 0;
            for (const g of photoList()) { S.selected.delete(g.keep); for (const f of g.files) if (f.path !== g.keep && !f.repo && hit(v, f)) { S.selected.set(f.path, f.size); n++; } }
            render(); nothing(n);
          } }),
          pickBtn('p-all', '모두 선택', { off: !photoList().length, title: '추천 사진까지 모두 골라요. 지우기 전에 한 번 더 알려 드려요', run: () => pickAll(photoList().flatMap((g) => g.files.filter((f) => hit(v, f)))) })])];
    } else if (ready && v === 'types' && T.panes) {
      const cur = sortOf(v);
      rows = [h('div', { class: 'cmdrow' }, sortMenu(SORTS, (x) => x[0] === cur.key && x[1] === cur.dir, (x) => putSort(x[0], x[1])), filterRow(v, ['date', 'size', 'place'])),
        pickRow([pickBtn('p-all', '모두 선택', { off: !typeExts().length || !T.total, title: '고른 확장자의 파일을 화면에 다 보이지 않아도 모두 골라요', run: () => selectAllTyped() })])];
    } else if (v === 'map') {
      rows = MAP.cmd();
    } else if (v === 'apps' && A.apps) {
      const unused = A.apps.filter((a) => a.unused).length;
      rows = [h('div', { class: 'cmdrow' }, sortMenu(APP_SORTS, (x) => x[0] === A.sort, (x) => { A.sort = x[0]; try { localStorage.setItem('appSort', A.sort); } catch { /* 저장 못 해도 괜찮음 */ } renderMain(); }),
        h('span', { class: 'grow' }),
        h('div', { class: 'seg', role: 'group', 'aria-label': '보여줄 앱' }, [['unused', `안 쓰는 앱 ${nf.format(unused)}`], ['all', `전체 ${nf.format(A.apps.length)}`]].map(([x, l]) =>
          h('button', { 'aria-pressed': String(A.filter === x), 'data-appfilter': x, 'data-cmd': `app-${x}`, onclick: () => { A.filter = x; renderMain(); } }, l))))];
    }
    // 키보드로 누르고 있던 버튼은 다시 그린 뒤에도 그대로 잡고 있게 한다
    const held = bar.contains(document.activeElement) ? document.activeElement.dataset.cmd : null;
    bar.hidden = !rows;
    bar.replaceChildren(...(rows || []));
    if (held) { const b = bar.querySelector(`[data-cmd="${held}"]`); if (b && !b.disabled) b.focus({ preventScroll: true }); }
  }
  /** 묶음 머리의 버튼. 묶음마다 · 고르기 전후로 늘 같은 순서와 자리이고, 이 묶음에만 듣는다 */
  function groupActs(files, unit, rec, all) {
    const n = files.filter((f) => S.selected.has(f.path)).length;
    return h('div', { class: 'gacts' },
      pickBtn('g-rec', '추천만 남기기', rec), all && pickBtn('g-all', '모두 선택', all),
      pickBtn('g-clear', '선택 해제', { off: !n, run: () => { for (const f of files) S.selected.delete(f.path); render(); } }),
      h('button', { class: 'btn small g-trash' + (n ? ' ready' : ''), 'data-n': n, disabled: !n || S.busy, title: '이 묶음에서 고른 것만 휴지통으로 옮겨요', onclick: () => trashSelected(files.map((f) => f.path)) },
        icon('trash'), n ? `${nf.format(n)}${unit} 휴지통으로` : '휴지통으로'));
  }
  const seekingState = () => h('div', { class: 'empty', id: 'seeking' }, h('div', { class: 'orb' }, icon('search')), h('h2', {}, '폴더 안까지 찾고 있어요'), h('p', {}, '목록에 나온 폴더를 하나씩 열어 안에 든 파일 이름을 살펴보고 있어요.'));
  /** 검색어를 그대로 두고 파일 종류 탭으로 가서, 확장자를 고르지 않은 채 모두 찾는다 */
  function searchAllTypes() { T.exts.clear(); T.limit = 100; go('types'); }
  /** 조건에 맞는 것이 없을 때: 왜 비었는지와 되돌리는 버튼 */
  function noMatch(view) {
    const byFilter = isOn(F[view]);
    return h('div', { class: 'empty' }, h('div', { class: 'orb' }, icon('search')), h('h2', {}, byFilter ? '조건에 맞는 항목이 없어요' : '찾는 항목이 없어요'),
      h('p', {}, query() ? `${{ dups: '중복 파일', reco: '정리 추천에 나온 항목과 그 폴더 안', photos: '비슷한 사진' }[view]}에는 "${S.query.trim()}"에 맞는 이름이 없어요.${byFilter ? ' 필터 때문일 수도 있어요.' : ''} 파일 종류 탭에서는 여기에 없는 파일도 찾아요.` : '필터를 바꾸거나 지우면 다시 나와요.'),
      h('div', { class: 'actions-row' }, query() && h('button', { class: 'btn', id: 'searchTypes', onclick: searchAllTypes }, icon('types'), '파일 종류에서 찾기'), query() && h('button', { class: 'btn', onclick: () => setQuery('') }, '검색 지우기'), byFilter && h('button', { class: 'btn', onclick: () => setFilter(view, { ...EMPTY }) }, '필터 지우기')));
  }

  const moreHits = (sec) => h('p', { class: 'foot inpane num' }, `맞는 항목이 ${nf.format(sec.more)}개 더 있어요. 검색어를 더 자세히 넣어 주세요.`);
  /** 그림으로 볼 것이 있는 묶음인지. 앱이 쌓아 둔 임시 폴더뿐인 묶음은 크게 해도 볼 것이 없어 목록으로 둔다 */
  const hasPics = (sec) => (sec.safety !== 'safe' && !['parts', 'ai', 'chats'].includes(sec.id)) || sec.items.some((i) => !canUnfold(i));
  /** 추천하지 않고 남겨 둔 복사본과 그 까닭 */
  const whyHeld = (held) => modal({ glyph: 'shield', tone: 'ok', title: `복사본 ${nf.format(held.length)}개를 남겨 둔 까닭`, body: '클로드 코드나 코덱스에서 작업을 저장해 올리거나 합친 뒤 다시 검사하면, 지워도 되는 것은 추천에 나와요.', stack: true, cancel: null, confirm: '닫기',
    list: held.map((x) => ({ title: x.name, sub: `${x.why} · ${fmt(x.size)}` })) });
  // ---------- 보기 1: 목록 ----------
  function viewList(secs, kind) {
    const gone = goneFn();
    const out = [];
    if (kind === 'dups') {
      out.push(h('p', { class: 'lead' }, '내용이 한 글자도 다르지 않은 파일끼리 묶었어요. 어디에 있는 파일을 지울지 고르세요. 묶음마다 하나는 꼭 남아요.'),
        h('div', { class: 'headbar' + (zoomPx() ? ' big' : '') }, sortHead(false)));
      for (const sec of secs.slice(0, S.dupShown)) {
        const picked = sec.items.filter((f) => gone(f.path)).length;
        const g = sec.group;
        const big = zoomPx() > 0;
        const rows = sec.items.map((it) => fileRow(sec, it, gone(it.path), false, big));
        out.push(h('section', { class: 'box group' + (big ? ' big' : ''), 'data-sec': sec.id },
          h('div', { class: 'group-head' },
            !big && thumb(sec.thumbPath, false, 'lg'),
            h('div', { class: 'text' }, h('div', { class: 'title', title: sec.title }, sec.title),
              h('div', { class: 'sub num', title: sec.total ? null : '맥은 파일을 복사할 때 내용을 새로 쓰지 않고 원본과 공간을 나눠 써요. 그런 사본은 지워도 공간이 늘지 않아요.' },
                picked ? h('b', {}, `${nf.format(picked)}개 · ${fmt(picked * g.size)} 선택됨`) : `${sec.sub} · ${sec.total ? `${fmt(sec.total)} 절약` : '지워도 공간은 그대로'}`)),
            groupActs(g.files, '개', { off: g.files.every((f) => f.repo || f.path === g.keep), title: '원본으로 보이는 것만 남기고 골라요', run: () => { pickGroupCopies(g, 'keep'); render(); } })),
          big ? h('div', { class: 'gbody' }, h('div', { class: 'pshot', title: '두 번 누르면 크게 볼 수 있어요', ondblclick: () => preview(sec.thumbPath) }, thumb(sec.thumbPath, false, 'ph', zoomRes()), h('span', { class: 'pacts' }, iconBtn('eye', '미리보기', () => preview(sec.thumbPath)))), h('div', { class: 'grows' }, rows)) : rows));
      }
      if (secs.length <= S.dupShown && S.result.summary.dupHidden > 0 && !narrowed(kind)) {
        out.push(h('p', { class: 'foot num' }, `용량을 많이 차지하는 묶음부터 보여드렸어요. 나머지 ${nf.format(S.result.summary.dupHidden)}개 묶음은 여기를 정리하고 다시 검사하면 나타나요.`));
      }
      if (secs.length > S.dupShown) {
        out.push(h('div', { class: 'more' }, h('button', { class: 'btn', onclick: () => { S.dupShown += 60; renderMain(); } }, `묶음 ${nf.format(secs.length - S.dupShown)}개 더 보기`)));
      }
      return out;
    }
    out.push(h('p', { class: 'lead' }, words().length ? '여기에 나온 폴더 안에 든 파일까지 이름으로 찾아요.' : '지워도 안전한 것을 먼저 보여드려요. 줄을 두 번 누르면 내용을 미리 볼 수 있고, 폴더는 앞의 화살표를 누르면 안에 든 파일이 나와요.'));
    for (const sec of secs) {
      const open = S.openCats.has(sec.id) || narrowed(kind);
      const picked = sec.items.filter((i) => gone(i.path));
      const card = h('section', { class: 'box cat' + (open ? ' open' : ''), 'data-sec': sec.id },
        h('button', { class: 'cell tiled cat-head', 'aria-expanded': String(open), onclick: () => { if (S.openCats.has(sec.id)) S.openCats.delete(sec.id); else { S.openCats.add(sec.id); S.justOpened = sec.id; } renderMain(); S.justOpened = null; } },
          tile(sec.tileId),
          h('div', { class: 'text' },
            h('div', { class: 't' }, sec.title, h('span', { class: 'tag ' + sec.safety }, sec.safety === 'safe' ? '지워도 안전' : '확인 후 삭제')),
            h('div', { class: 'd' }, sec.desc)),
          h('span', { class: 'v num' }, sec.unknown ? unseen() : picked.length ? `${fmt(picked.reduce((n, i) => n + i.size, 0))} / ${fmt(sec.total)}` : fmt(sec.total)),
          icon('chev', 'chev')));
      if (open) {
        const body = h('div', { class: 'cat-body' + (S.justOpened === sec.id ? ' opening' : '') }); // 펼칠 때만 움직인다. 줄을 고를 때마다 목록이 깜빡이면 안 된다
        if (sec.action === 'emptyTrash') body.append(trashActions());
        else {
          const cards = zoomPx() && hasPics(sec);
          body.append(secHeadTools(sec, gone), cards ? '' : sortHead(true, '이름', sec.folds));
          const shown = S.catShown[sec.id] || 30;
          const list = sec.items.slice(0, shown);
          if (cards) body.append(h('div', { class: 'pgrid' }, list.map((it) => { const on = gone(it.path); return bigCard(it, { name: it.label, dir: it.sub }, on, checkbox(sec, it, on), [!on && it.repo ? repoBadge(zoomPx() < 210) : null, insideBadge('reco', it)]); })));
          else for (const it of list) body.append(...[fileRow(sec, it, gone(it.path), true)].flat());
          if (sec.items.length > shown) {
            body.append(h('div', { class: 'cat-more' }, h('button', { class: 'btn small', onclick: () => { S.catShown[sec.id] = shown + 100; renderMain(); } }, `${nf.format(sec.items.length - shown)}개 더 보기`)));
          } else if (sec.more > 0) body.append(moreHits(sec));
        }
        card.append(body);
      }
      out.push(card);
    }
    const held = S.result.held || [];
    if (held.length && !words().length && !narrowed(kind)) out.push(h('div', { class: 'banner note', id: 'heldNote' }, icon('shield'), h('span', { class: 'grow num' }, `AI가 만든 프로젝트 복사본 가운데 ${nf.format(held.length)}개(${fmt(held.reduce((n, x) => n + x.size, 0))})는 잃을 수 있는 작업이 있거나 아직 쓰고 있어서 남겨 뒀어요.`), h('button', { class: 'btn small', onclick: () => whyHeld(held) }, '까닭 보기')));
    if (!words().length && !narrowed(kind)) out.push(h('div', { class: 'banner note', id: 'toWays' }, icon('map'), h('span', { class: 'grow' }, '카카오톡이나 Docker처럼 그 앱에서 직접 비워야 하는 것은 전체 지도에서 순서를 알려드려요.'), h('button', { class: 'btn small', onclick: () => go('map') }, '전체 지도 열기')));
    if (SEEK.reco.cut && words().length) out.push(h('p', { class: 'foot inpane' }, '파일이 아주 많은 폴더는 일부만 살펴봤어요. 그 폴더를 열어서 찾아 주세요.'));
    return out;
  }
  /** 이름 칸. 중복 묶음에서는 경로를 한 줄로 쓰고 서로 다른 부분(마지막 폴더)만 진하게 한다. */
  function nameCell(sec, it, badge) {
    if (!sec.group) return h('div', { class: 'file' }, h('div', { class: 'name', title: it.path }, it.label), h('div', { class: 'dir' }, it.sub));
    return h('div', { class: 'file one' },
      h('span', { class: 'name', title: it.path }, h('span', { class: 'pre' }, it.pre), it.leaf),
      badge ? h('span', { class: 'under' }, h('span', { class: 'chip' }, it.sub), badge) : h('span', { class: 'chip' }, it.sub));
  }
  function fileRow(sec, it, on, showThumb, tight) {
    const fold = !sec.group && canUnfold(it);
    const row = h('label', { class: 'row' + (on ? ' picked' : ''), ondblclick: (e) => { e.preventDefault(); if (fold) unfold('reco', it); else preview(it.path); } },
      checkbox(sec, it, on),
      sec.folds && twist('reco', it, 0),
      showThumb && thumb(it.path, it.isDir && !it.pack),
      nameCell(sec, it, tight && keepBadge(it, on)),
      insideBadge('reco', it),
      !tight && keepBadge(it, on),
      h('span', { class: 'acts' }, !it.isDir && iconBtn('eye', '미리보기', () => preview(it.path)), openBtn(it), iconBtn('leave', 'Finder에서 보기', () => api.reveal(it.path))),
      h('span', { class: 'kind' }, it.kind),
      h('span', { class: 'date num' }, fmtDate(it.mtimeMs)),
      h('span', { class: 'size num' }, fmt(it.size)));
    return fold ? [row, ...kidRows('reco', it, 1)] : row;
  }

  // ---------- 보기 2 · 3 공통: 지금 보고 있는 묶음과 항목 ----------
  let NAV = null; // 키보드 이동에 쓰는 현재 화면의 자료
  function current(secs, kind) {
    const cur = S.cur[kind];
    const sec = secs.find((s) => s.id === cur.sec) || secs[0];
    const it = sec && (sec.items.find((i) => i.path === cur.item) || sec.items[0]);
    cur.sec = sec ? sec.id : null; cur.item = it ? it.path : null;
    return { sec, it };
  }
  function pick(kind, secId, itemPath) {
    S.cur[kind] = { sec: secId, item: itemPath || null };
    renderMain();
  }
  /** 항목 하나의 자세한 정보: 큰 미리보기, 위치, 크기, 날짜, 고르기 버튼 */
  function detail(sec, it, on, big) {
    if (!it) return h('div', { class: 'detail empty-detail' }, sec && sec.action ? trashActions() : h('p', {}, '항목을 선택하면 자세히 볼 수 있어요.'));
    return h('div', { class: 'detail' + (big ? ' big' : '') },
      h('div', { class: 'stage', ondblclick: () => (canUnfold(it) ? openFolder(it.path) : preview(it.path)) }, canUnfold(it) ? folderThumb(it.path, 'xl', 760) : thumb(it.path, it.isDir, 'xl', 512)),
      h('div', { class: 'meta' },
        h('div', { class: 'dname', title: it.path }, it.name),
        h('dl', {},
          h('dt', {}, '위치'), h('dd', {}, it.dir),
          h('dt', {}, '크기'), h('dd', { class: 'num' }, fmt(it.size)),
          h('dt', {}, '수정한 날짜'), h('dd', { class: 'num' }, fmtDate(it.mtimeMs) || '알 수 없음'),
          h('dt', {}, '종류'), h('dd', {}, it.kind),
          h('dt', {}, '분류'), h('dd', {}, sec.group ? '중복 파일' : sec.title)),
        keepBadge(it, on),
        h('div', { class: 'dbtns' },
          h('button', { class: 'btn pickone', 'aria-pressed': String(on), onclick: () => { if (toggleItem(sec, it, !on)) render(); } }, icon(on ? 'x' : 'check'), on ? '선택 해제' : '지울 항목으로 고르기'),
          !it.isDir && iconBtn('eye', '미리보기', () => preview(it.path)),
          openBtn(it), iconBtn('leave', 'Finder에서 보기', () => api.reveal(it.path)))));
  }

  // ---------- 보기 2: 계층 (묶음 → 항목 → 자세히) ----------
  function viewColumns(secs, kind) {
    const gone = goneFn();
    const { sec, it } = current(secs, kind);
    NAV = { kind, secs, sec, it, items: sec ? sec.items : [] };
    const col1 = h('div', { class: 'col', 'data-scroll': 'c1', role: 'listbox', 'aria-label': kind === 'dups' ? '중복 묶음' : '종류' },
      secs.map((s) => {
        const n = s.items.filter((i) => gone(i.path)).length;
        return h('button', { class: 'crow', role: 'option', 'aria-selected': String(s === sec), onclick: () => pick(kind, s.id) },
          s.group ? thumb(s.thumbPath, false) : tile(s.tileId),
          h('div', { class: 'text' }, h('div', { class: 'name' }, s.title), h('div', { class: 'dir num' }, n ? `${nf.format(n)}개 선택됨` : s.unknown ? unseen() : fmt(s.total))),
          icon('chev', 'chev'));
      }));
    const col2 = h('div', { class: 'col', 'data-scroll': 'c2', role: 'listbox', 'aria-label': '항목' });
    if (sec) {
      if (sec.action === 'emptyTrash') col2.append(trashActions());
      else {
        const tools = secHeadTools(sec, gone);
        if (tools) col2.append(tools);
        const shown = S.catShown['col:' + sec.id] || 200;
        const colItems = sec.items.map((x) => ({ s: sec, i: x }));
        for (const i of sec.items.slice(0, shown)) {
          const on = gone(i.path);
          col2.append(h('div', { class: 'crow' + (on ? ' picked' : ''), role: 'option', 'aria-selected': String(i === it), onclick: (e) => (e.shiftKey ? rangeTo(kind, colItems, it, colItems.find((x) => x.i === i)) : pick(kind, sec.id, i.path)), ondblclick: () => preview(i.path) },
            checkbox(sec, i, on),
            !sec.group && thumb(i.path, i.isDir),
            sec.group ? h('div', { class: 'text' }, h('div', { class: 'name', title: i.path }, h('span', { class: 'pre' }, i.pre), i.leaf), h('div', { class: 'dir' }, i.sub))
              : h('div', { class: 'text' }, h('div', { class: 'name', title: i.path }, i.label), h('div', { class: 'dir' }, i.sub)),
            h('span', { class: 'size num' }, fmt(i.size))));
        }
        if (sec.items.length > shown) col2.append(h('div', { class: 'cat-more' }, h('button', { class: 'btn small', onclick: () => { S.catShown['col:' + sec.id] = shown + 300; renderMain(); } }, `${nf.format(sec.items.length - shown)}개 더 보기`)));
        else if (sec.more > 0) col2.append(moreHits(sec));
      }
    }
    return [h('div', { class: 'browser columns' }, col1, col2, h('div', { class: 'col wide', 'data-scroll': 'c3' }, detail(sec, it, it ? gone(it.path) : false, false)))];
  }

  // ---------- 보기 3: 갤러리 (큰 미리보기 + 아래 미리보기 줄) ----------
  function viewGallery(secs, kind) {
    const gone = goneFn();
    const flat = [];
    for (const s of secs) if (!s.action) for (const i of s.items) flat.push({ s, i });
    const cur = S.cur[kind];
    let at = flat.findIndex((x) => x.i.path === cur.item && x.s.id === cur.sec);
    if (at < 0) at = flat.findIndex((x) => x.i.path === cur.item);
    if (at < 0) at = 0;
    const here = flat[at];
    if (here) { cur.sec = here.s.id; cur.item = here.i.path; }
    NAV = { kind, flat, at };
    const lo = Math.max(0, at - 150);
    const strip = h('div', { class: 'strip', 'data-scroll': 'strip', role: 'listbox', 'aria-label': '미리보기 줄' });
    let lastSec = null;
    for (const x of flat.slice(lo, lo + 300)) {
      if (x.s !== lastSec) { strip.append(h('span', { class: 'strip-label' }, x.s.title)); lastSec = x.s; }
      const on = gone(x.i.path);
      strip.append(h('button', {
        class: 'cellthumb' + (on ? ' picked' : ''), role: 'option', 'aria-selected': String(x === here), title: x.i.name,
        onclick: (e) => (e.shiftKey ? rangeTo(kind, flat, here.i, x) : pick(kind, x.s.id, x.i.path)), ondblclick: () => (canUnfold(x.i) ? openFolder(x.i.path) : preview(x.i.path)),
      }, canUnfold(x.i) ? folderThumb(x.i.path, 'md', 144) : thumb(x.i.path, x.i.isDir, 'md', 144), on && h('span', { class: 'tick' }, icon('check'))));
    }
    return [h('div', { class: 'browser gallery' },
        here ? detail(here.s, here.i, gone(here.i.path), true) : detail(null, null, false, true),
        h('div', { class: 'strip-wrap' }, h('span', { class: 'count num' }, flat.length ? `${nf.format(at + 1)} / ${nf.format(flat.length)}` : ''), strip))];
  }

  // ---------- 중복 파일 · 정리 추천 화면 ----------
  function viewBrowse(kind) {
    if (S.scanning || S.restoring) return waiting();
    if (!S.result) {
      return [topNote(kind), kind === 'dups'
        ? emptyState('copy', '아직 검사하지 않았어요', '검사를 하면 내용이 완전히 같은 파일을 찾아드려요.', true)
        : emptyState('spark', '아직 검사하지 않았어요', '검사를 하면 지워도 되는 파일을 추천해 드려요.', true)];
    }
    const total = kind === 'dups' ? S.result.groups.length : S.result.categories.length;
    if (!total) return [topNote(kind), emptyState('done', kind === 'dups' ? '중복된 파일이 없어요' : '추천할 항목이 없어요', kind === 'dups' ? '똑같은 파일을 찾지 못했어요.' : '정리할 만한 파일을 찾지 못했어요.')];
    if (kind === 'reco') seekReco();
    const secs = sections(kind);
    if (!secs.length) return [kind === 'reco' && SEEK.reco.busy ? seekingState() : noMatch(kind)];
    return [topNote(kind), ...(S.mode === 'columns' ? viewColumns(secs, kind) : S.mode === 'gallery' ? viewGallery(secs, kind) : viewList(secs, kind))];
  }
  const browsing = () => (S.view === 'apps' && !!A.apps) || (S.view === 'map' && MAP.ready()) || ((S.view === 'dups' || S.view === 'reco' || S.view === 'types' || (S.view === 'photos' && P.state === 'done' && P.groups.length > 0)) && !!S.result && !S.scanning);
  const oneView = () => S.view === 'types' || S.view === 'photos' || S.view === 'apps' || S.view === 'map'; // 보기가 한 가지뿐인 탭 (검색은 쓸 수 있다)

  // ---------- 검색 · 보기 방식 ----------
  function setQuery(v) {
    if (S.query === v && $('searchInput').value === v) return;
    S.query = v;
    T.limit = 100; S.catShown = {}; S.dupShown = 40;
    if ($('searchInput').value !== v) $('searchInput').value = v;
    $('searchBox').classList.toggle('has-text', !!v);
    P.shown = 20;
    renderMain();
    $('main').scrollTop = 0;
  }
  function openSearch(open) {
    S.searchOpen = open;
    $('searchBox').classList.toggle('open', open);
    if (open) $('searchInput').focus();
    else { $('searchInput').blur(); if (S.query) setQuery(''); }
  }
  function setMode(m) {
    S.mode = m; S.animate = true;
    try { localStorage.setItem('mode', m); } catch { /* 저장 못 해도 괜찮음 */ }
    renderMain();
  }
  /** 검색 칸에 친 글을 전한다. 한글은 마지막 글자가 계속 조합 중으로 남으므로, 잠깐 멈추면 조합 중인 글자까지 그대로 찾는다 */
  function onTyped(input, fn) {
    let wait = null;
    input.addEventListener('input', (e) => { clearTimeout(wait); if (e.isComposing) wait = setTimeout(() => fn(input.value), 160); else fn(input.value); });
    input.addEventListener('compositionend', () => { clearTimeout(wait); fn(input.value); });
  }
  function setupTools() {
    initZoom();
    $('searchBtn').append(icon('search'));
    $('searchClear').append(icon('x'));
    $('searchBtn').addEventListener('click', () => openSearch(!S.searchOpen || !S.query ? !S.searchOpen : true));
    $('searchClear').addEventListener('click', () => { setQuery(''); $('searchInput').focus(); });
    const input = $('searchInput');
    onTyped(input, setQuery);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); openSearch(false); } });
    $('viewSeg').replaceChildren(...[['list', '목록', 'list'], ['columns', '계층', 'columns'], ['gallery', '갤러리', 'gallery']].map(([m, label, ic]) =>
      h('button', { 'data-mode': m, title: `${label}으로 보기`, 'aria-label': `${label}으로 보기`, onclick: () => setMode(m) }, icon(ic))));
  }
  // ---------- 미리보기 크기 조절 ----------
  // 막대를 끌거나 트랙패드를 두 손가락으로 벌리면 미리보기가 커진다. 탭과 폴더 화면마다 따로 기억한다.
  // 사진 탭이 아니면 맨 왼쪽이 목록이고, 키우면 카드로 바뀐다. 중복 파일은 묶음마다 그림이 하나라, 그 그림이 커진다.
  const ZOOM = { photos: 8, types: 0, dups: 0, reco: 0, sheet: 0 };
  try { const v = JSON.parse(localStorage.getItem('zoom')); for (const k of Object.keys(ZOOM)) if (v && v[k] >= 0 && v[k] <= 100) ZOOM[k] = v[k]; } catch { /* 기본값 사용 */ }
  const zoomable = () => browsing() && S.view in ZOOM && (oneView() || S.mode === 'list');
  /** 카드 한 장의 너비. 0이면 목록 */
  function zoomPx(view = S.view) {
    if (view === 'photos') return 136 + ZOOM.photos * 7;
    if (!(ZOOM[view] >= 4)) return 0;
    if (view === 'dups') return 130 + ZOOM.dups / 100 * (Math.min(980, $('main').clientWidth - 60) * .4 - 130); // 옆에 놓인 위치 줄에서 이름이 가려지지 않는 만큼만
    return 130 + ZOOM[view] * 4.5;
  }
  /** 받아 올 그림의 크기. 크게 볼 때만 큰 그림을 만든다 */
  const zoomRes = (view = S.view) => { const px = zoomPx(view); return px <= 240 ? 360 : px <= 380 ? 760 : 1280; };
  const applyZoom = () => document.documentElement.style.setProperty('--pz', `${Math.round(zoomPx() || 200)}px`);
  let zoomQueued = null;
  function setZoom(v, done) {
    if (!zoomable()) return;
    const view = S.view;
    v = Math.max(0, Math.min(100, v));
    cancelAnimationFrame(zoomQueued);
    zoomQueued = requestAnimationFrame(() => {
      if (S.view !== view) return;
      const place = markPlace(); // 커지거나 작아져도 보던 사진이 화면에 남게 한다
      const was = [!zoomPx(), zoomRes()];
      ZOOM[view] = v;
      applyZoom();
      if (was[0] !== !zoomPx() || was[1] !== zoomRes()) renderMain(); else syncZoom();
      backToPlace(place);
    });
    if (done) saveZoom(view, v);
  }
  function saveZoom(view, v) { try { localStorage.setItem('zoom', JSON.stringify({ ...ZOOM, [view]: v })); } catch { /* 저장 못 해도 괜찮음 */ } }
  function syncZoom() {
    if (zoomable()) showZoom($('zoom'), S.view);
  }
  function showZoom(el, view) {
    const v = ZOOM[view]; const px = zoomPx(view);
    if (Math.abs(Number(el.value) - v) >= 1) el.value = String(Math.round(v));
    el.style.setProperty('--at', `${v}%`);
    el.setAttribute('aria-valuetext', px ? `${Math.round(px)}픽셀` : '목록');
  }
  /** 폴더 화면의 크기 막대. 위쪽 막대와 똑같이 생기고 똑같이 움직인다. 검색 칸처럼 한 번만 만든다 */
  function folderZoom() {
    const f = FO;
    if (f.zoom) return f.zoom;
    let queued = null;
    const set = (v, done) => {
      v = Math.max(0, Math.min(100, v));
      cancelAnimationFrame(queued);
      queued = requestAnimationFrame(() => {
        if (FO !== f) return;
        const was = [!zoomPx('sheet'), zoomRes('sheet')];
        ZOOM.sheet = v; fit();
        if (was[0] !== !zoomPx('sheet') || was[1] !== zoomRes('sheet')) paintFolder();
      });
      if (done) saveZoom('sheet', v);
    };
    const el = h('input', { type: 'range', id: 'sheetZoom', min: '0', max: '100', step: '1', value: String(ZOOM.sheet), title: '끌어서 미리보기 크기 조절', 'aria-label': '미리보기 크기', oninput: () => set(Number(el.value)), onchange: () => set(Number(el.value), true) });
    const fit = () => { showZoom(el, 'sheet'); f.root.style.setProperty('--pz', `${Math.round(zoomPx('sheet') || 200)}px`); };
    f.root.addEventListener('wheel', (e) => { if (e.ctrlKey) { e.preventDefault(); set(ZOOM.sheet - e.deltaY * .6, true); } }, { passive: false });
    f.zoom = h('div', { class: 'zoom' }, iconBtn(ZOOM_ICON, '미리보기 작게', () => set(ZOOM.sheet - 20, true)), el, iconBtn(ZOOM_ICON, '미리보기 크게', () => set(ZOOM.sheet + 20, true)));
    fit();
    return f.zoom;
  }
  function initZoom() {
    const el = $('zoom');
    $('zoomOut').append(icon(ZOOM_ICON)); $('zoomIn').append(icon(ZOOM_ICON));
    el.addEventListener('input', () => setZoom(Number(el.value)));
    el.addEventListener('change', () => setZoom(Number(el.value), true));
    $('zoomOut').addEventListener('click', () => setZoom(ZOOM[S.view] - 20, true));
    $('zoomIn').addEventListener('click', () => setZoom(ZOOM[S.view] + 20, true));
    // 트랙패드 벌리기 · 오므리기는 ctrl이 눌린 휠로 들어온다
    $('main').addEventListener('wheel', (e) => { if (e.ctrlKey && zoomable()) { e.preventDefault(); setZoom(ZOOM[S.view] - e.deltaY * .6, true); } }, { passive: false });
  }
  const ZOOM_ICON = 'image';
  window.addEventListener('resize', () => { if (zoomable()) applyZoom(); });
  function renderTools() {
    $('tbTools').hidden = !browsing();
    $('zoomBox').hidden = !zoomable();
    syncZoom();
    $('viewSeg').hidden = oneView();
    for (const b of $('viewSeg').children) b.setAttribute('aria-pressed', String(b.dataset.mode === S.mode));
  }
  // 계층 · 갤러리에서의 키보드: 화살표로 이동, 스페이스로 미리보기, 리턴으로 고르기
  document.addEventListener('keydown', (e) => {
    if (!browsing() || S.mode === 'list' || !NAV || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest('input, textarea, .modal, .sheet, .menu, .cmdbar')) return;
    const { kind } = NAV;
    let handled = true;
    if (S.mode === 'gallery') {
      const move = (d) => { const x = NAV.flat[NAV.at + d]; if (x) pick(kind, x.s.id, x.i.path); };
      const x = NAV.flat[NAV.at];
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') move(1);
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') move(-1);
      else if (e.key === ' ' && x) preview(x.i.path);
      else if (e.key === 'Enter' && x) { if (toggleItem(x.s, x.i, !goneFn()(x.i.path))) render(); } else handled = false;
    } else {
      const { secs, sec, it, items } = NAV;
      const moveItem = (d) => { const n = items[items.indexOf(it) + d]; if (n) pick(kind, sec.id, n.path); };
      const moveSec = (d) => { const n = secs[secs.indexOf(sec) + d]; if (n) pick(kind, n.id); };
      if (e.key === 'ArrowDown') moveItem(1);
      else if (e.key === 'ArrowUp') moveItem(-1);
      else if (e.key === 'ArrowRight') moveSec(1);
      else if (e.key === 'ArrowLeft') moveSec(-1);
      else if (e.key === ' ' && it) preview(it.path);
      else if (e.key === 'Enter' && it) { if (toggleItem(sec, it, !goneFn()(it.path))) render(); } else handled = false;
    }
    if (handled) e.preventDefault();
  });

  // ---------- 최적화: 맥 상태 · 무거운 프로그램 · 자동 실행 ----------
  const O = { health: null, security: null, procs: null, startup: null, sort: 'cpu', loading: false, timer: null };
  async function loadOptimize(all) {
    if (O.loading) return;
    O.loading = true;
    try {
      const jobs = [api.optProcesses().then((v) => { O.procs = v; })];
      if (all || !O.health) jobs.push(api.optHealth().then((v) => { O.health = v; }));
      if (all || !O.startup) jobs.push(api.optStartup().then((v) => { O.startup = v; }));
      if (all || !O.security) jobs.push(api.optSecurity().then((v) => { O.security = v; }));
      await Promise.all(jobs.map((j) => j.catch(() => {})));
    } finally { O.loading = false; }
    if (S.view === 'opt') renderMain();
  }
  // 최적화 탭을 보고 있는 동안에만 무거운 프로그램 목록을 5초마다 새로 읽는다
  function watchOptimize() {
    const on = S.view === 'opt';
    if (on && !O.timer) { loadOptimize(false); O.timer = setInterval(() => { if (!document.querySelector('.overlay')) loadOptimize(false); }, 5000); }
    if (!on && O.timer) { clearInterval(O.timer); O.timer = null; }
  }
  const HEALTH_ICON = { disk: 'disk', memory: 'memory', uptime: 'timer', battery: 'battery' };
  const STATUS_WORD = { good: '좋음', warn: '살펴보기', bad: '조치 필요', info: '참고' };
  const SEC_ICON = { gatekeeper: 'shield', sip: 'lock', launch: 'power', profiles: 'settings', filevault: 'disk', firewall: 'wall', unsigned: 'apps' };
  async function quitApp(g) {
    const ok = await modal({
      glyph: 'power', title: `${g.name}을(를) 종료할까요?`,
      body: '앱에 종료를 요청해요. 저장하지 않은 작업이 있으면 앱이 먼저 물어봐요.',
      confirm: '종료 요청',
    });
    if (!ok) return;
    const res = await api.optQuit(g.name);
    if (res.ok) { toast(`${g.name}에 종료를 요청했어요.`); setTimeout(() => loadOptimize(false), 1500); } else toast(res.reason || '종료하지 못했어요.');
  }
  async function disableStartup(it) {
    const ok = await modal({
      glyph: 'power', title: `${it.name}의 자동 실행을 끌까요?`,
      body: it.kind === 'login' ? '맥을 켤 때 이 앱이 함께 열리지 않게 돼요. 앱 자체는 지워지지 않아요.'
        : '맥을 켤 때 이 프로그램이 뒤에서 실행되지 않게 돼요. 설정 파일을 휴지통으로 옮기므로, 문제가 생기면 휴지통에서 되돌릴 수 있어요.',
      confirm: '자동 실행 끄기',
    });
    if (!ok) return;
    const res = await api.optDisable(it.id);
    if (res.ok) { O.startup = O.startup.filter((x) => x.id !== it.id); toast(`${it.name}의 자동 실행을 껐어요.`); renderMain(); } else toast(res.reason || '끄지 못했어요.', { label: '설정 열기', run: () => api.openLoginSettings() });
  }
  function viewOptimize() {
    const out = [h('p', { class: 'lead' }, '맥이 느려지는 흔한 원인과 기본 보안 상태를 살펴봐요. 여기서는 파일을 지우지 않아요.')];

    // 1) 맥 상태
    out.push(h('div', { class: 'caption' }, '맥 상태'));
    if (!O.health) out.push(h('div', { class: 'box' }, [0, 1, 2].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
    else {
      out.push(h('div', { class: 'box health' }, O.health.map((c) => h('div', { class: 'cell tiled' },
        h('span', { class: 'tile ghost' }, icon(HEALTH_ICON[c.id] || 'gauge')),
        h('div', { class: 'text' },
          h('div', { class: 't' }, c.title, h('span', { class: 'state ' + c.status }, h('i'), STATUS_WORD[c.status])),
          h('div', { class: 'd wrap' }, c.advice)),
        h('span', { class: 'v num' }, c.value),
        c.action === 'goHome' && h('button', { class: 'btn small', onclick: () => go('home') }, '정리하러 가기')))));
    }

    // 1-1) 보안 점검
    out.push(h('div', { class: 'caption' }, '보안 점검',
      h('button', { class: 'btn small plain', onclick: () => api.openSecuritySettings() }, icon('settings'), '시스템 설정에서 보기')));
    if (!O.security) out.push(h('div', { class: 'box' }, [0, 1, 2].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
    else if (!O.security.length) {
      out.push(h('div', { class: 'box' }, h('div', { class: 'cell' }, h('div', { class: 'text' },
        h('div', { class: 't' }, '보안 상태를 읽지 못했어요'),
        h('div', { class: 'd wrap' }, '시스템 설정 → 개인정보 보호 및 보안에서 직접 확인해 주세요.')))));
    } else {
      out.push(h('div', { class: 'box security' }, O.security.map((c) => h('div', { class: 'cell tiled' },
        h('span', { class: 'tile ghost' }, icon(SEC_ICON[c.id] || 'shield')),
        h('div', { class: 'text' },
          h('div', { class: 't' }, c.title, h('span', { class: 'state ' + c.status }, h('i'), STATUS_WORD[c.status])),
          h('div', { class: 'd wrap' }, c.advice),
          c.items && c.items.length > 0 && h('ul', { class: 'sublist' }, c.items.slice(0, 8).map((x) =>
            h('li', {}, h('b', {}, x.name), h('span', {}, x.detail))),
            c.items.length > 8 && h('li', {}, h('span', {}, `외 ${nf.format(c.items.length - 8)}개`)))),
        h('span', { class: 'v num' }, c.value)))));
      out.push(h('p', { class: 'foot' }, '말끔은 백신이 아니에요. 악성코드를 찾아내거나 치료하지 않고, 맥의 기본 보호 기능이 켜져 있는지와 눈에 띄는 위험 신호만 살펴봐요. 모두 "좋음"이어도 안전을 보장하지는 않아요.'));
    }

    // 2) 지금 무거운 프로그램
    out.push(h('div', { class: 'caption' }, '지금 무거운 프로그램',
      h('span', { class: 'side' }, '5초마다 새로 확인해요')));
    if (!O.procs) out.push(h('div', { class: 'box' }, [0, 1, 2].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
    else {
      const by = O.sort === 'mem' ? (a, b) => b.mem - a.mem : (a, b) => b.cpu - a.cpu;
      // 아무것도 쓰지 않는 항목(시스템 내부 작업 등)은 목록에서 뺀다
      const top = O.procs.items.filter((g) => g.mem > 0 || g.cpu > 0.5).sort(by).slice(0, 6);
      const maxCpu = O.procs.cores * 100;
      out.push(h('div', { class: 'box procs' },
        h('div', { class: 'cat-tools' },
          h('span', {}, '많이 쓰는 순서'),
          h('div', { class: 'seg' }, [['cpu', '처리 장치(CPU)'], ['mem', '메모리']].map(([v, l]) =>
            h('button', { 'aria-pressed': String(O.sort === v), onclick: () => { O.sort = v; renderMain(); } }, l))),
          h('span', { class: 'grow' })),
        top.map((g) => {
          const share = O.sort === 'mem' ? g.mem / O.procs.totalMem : g.cpu / maxCpu;
          return h('div', { class: 'cell tiled' },
            h('span', { class: 'tile ghost' }, icon(g.isApp ? 'gauge' : 'cpu')),
            h('div', { class: 'text' },
              h('div', { class: 't' }, g.name, g.count > 1 && h('span', { class: 'chipq num' }, `${g.count}개`)),
              h('div', { class: 'meter' }, h('i', { class: share > 0.5 ? 'hot' : '', style: `transform:scaleX(${Math.min(1, Math.max(0.01, share))})` }))),
            h('span', { class: 'v num two' }, h('b', {}, `${g.cpu.toFixed(0)}%`), h('span', {}, fmt(g.mem))),
            g.canQuit ? h('button', { class: 'btn small', onclick: () => quitApp(g) }, '종료')
              : h('span', { class: 'hint' }, g.mine ? '' : '시스템'));
        })));
      out.push(h('p', { class: 'foot' }, '맥이 꼭 필요로 하는 시스템 프로그램에는 종료 버튼이 없어요. 종료는 앱에 정중히 요청하는 방식이라 저장하지 않은 작업은 앱이 먼저 물어봐요.'));
    }

    // 3) 자동 실행
    out.push(h('div', { class: 'caption' }, '맥을 켤 때 자동으로 실행',
      h('button', { class: 'btn small plain', onclick: () => api.openLoginSettings() }, icon('settings'), '시스템 설정에서 보기')));
    if (!O.startup) out.push(h('div', { class: 'box' }, [0, 1].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
    else if (!O.startup.length) {
      out.push(h('div', { class: 'box' }, h('div', { class: 'cell' }, h('div', { class: 'text' },
        h('div', { class: 't' }, '자동으로 실행되는 항목을 찾지 못했어요'),
        h('div', { class: 'd wrap' }, '앱이 직접 등록한 항목은 시스템 설정 → 일반 → 로그인 항목에서도 확인할 수 있어요.')))));
    } else {
      out.push(h('div', { class: 'box startup' }, O.startup.map((it) => h('div', { class: 'cell tiled' },
        h('span', { class: 'tile ghost' }, icon('power')),
        h('div', { class: 'text' },
          h('div', { class: 't' }, it.name, h('span', { class: 'chipq' }, it.kind === 'login' ? '로그인할 때 열림' : it.scope === 'system' ? '뒤에서 실행 · 시스템 전체' : '뒤에서 실행'),
            it.suspect && h('span', { class: 'state ' + (it.suspectLevel === 'check' ? 'warn' : 'bad') }, h('i'), it.suspectLevel === 'check' ? '확인 필요' : '수상함')),
          h('div', { class: 'd', title: it.detail }, it.suspect ? `${it.suspect} · ${it.detail}` : it.detail)),
        it.scope === 'user' ? h('button', { class: 'btn small', onclick: () => disableStartup(it) }, '끄기')
          : h('button', { class: 'btn small plain', onclick: () => api.openLoginSettings() }, '설정에서 끄기')))));
      out.push(h('p', { class: 'foot' }, '무엇인지 모르는 항목은 그대로 두는 편이 안전해요. 시스템 전체에 설치된 항목은 맥 보안 때문에 시스템 설정에서만 끌 수 있어요.'));
    }
    return out;
  }

  // ---------- 앱: 안 쓰는 앱 · 지운 앱이 남긴 파일 ----------
  // '오래 안 쓴 순'처럼 앱에만 있는 순서도 양쪽 방향을 모두 둔다
  const APP_SORTS = [
    ['old', (x, y) => (x.lastUsed || 0) - (y.lastUsed || 0), '오래 안 쓴 순'], ['recent', (x, y) => (y.lastUsed || 0) - (x.lastUsed || 0), '최근에 쓴 순'],
    ['size', (x, y) => (y.size || 0) - (x.size || 0), '크기 큰 순'], ['small', (x, y) => (x.size == null ? Infinity : x.size) - (y.size == null ? Infinity : y.size), '크기 작은 순'],
    ['name', (x, y) => ko.compare(x.name, y.name), '이름순 (가나다)'], ['nameR', (x, y) => ko.compare(y.name, x.name), '이름 역순'],
  ];
  const A = { apps: null, left: null, filter: 'unused', sort: 'old', picked: new Set(), loading: false, busy: false };
  let appsRun = 0; // '다시 확인'을 누르면 앞서 돌던 확인은 버린다
  async function loadApps(force) {
    if (A.loading || (A.apps && !force)) return;
    A.loading = true;
    const runId = ++appsRun;
    if (force) { A.apps = null; A.left = null; A.picked.clear(); renderMain(); }
    try {
      // 1) 목록을 먼저 보여준다
      A.apps = (await api.appsList()).map((a) => ({ ...a, pending: true }));
    } catch { A.apps = []; }
    A.loading = false;
    if (S.view === 'apps') renderMain();
    // 2) 지운 앱이 남긴 파일은 따로 찾는다
    api.appsLeftovers().catch(() => []).then((left) => { if (runId === appsRun) { A.left = left; if (S.view === 'apps') renderMain(); } });
    // 3) 앱마다 마지막 사용일과 용량을 차례로 채운다 (앱이 많으면 시간이 걸린다)
    const queue = [...A.apps];
    let timer = null;
    const refresh = () => { if (!timer) timer = setTimeout(() => { timer = null; if (S.view === 'apps' && !document.querySelector('.overlay')) renderMain(); }, 400); };
    await Promise.all([0, 1, 2].map(async () => {
      while (queue.length && runId === appsRun) {
        const a = queue.shift();
        const d = await api.appsDetail(a.path).catch(() => null);
        // 세부 정보를 읽지 못한 앱도 목록에서 사라지면 안 된다: '사용 기록 없음'으로 남겨 둔다
        Object.assign(a, d || { lastUsed: null, unused: true }, { pending: false });
        refresh();
      }
    }));
  }
  function agoText(ms) {
    if (ms == null) return '사용 기록 없음';
    const days = Math.floor((Date.now() - ms) / 86400000);
    if (days < 1) return '오늘 사용';
    if (days < 30) return `${days}일 전 사용`;
    if (days < 365) return `${Math.floor(days / 30)}개월 전 사용`;
    return `${Math.floor(days / 365)}년 넘게 안 씀`;
  }
  // 맥이 직접 이동을 막아 Finder에 부탁하는 동안에는 허용 창이 숨어 있을 수 있다. 무엇을 기다리는지 알려준다.
  function stickyNotice(msg) {
    const t = h('div', { class: 'toast', role: 'status' }, h('span', {}, msg));
    $('toastRoot').replaceChildren(t);
    return () => t.remove();
  }
  let clearNotice = null;
  if (api.onTrashNotice) {
    api.onTrashNotice(() => {
      if (clearNotice) clearNotice();
      clearNotice = stickyNotice('맥이 직접 옮기는 것을 막아 Finder에 부탁하고 있어요. "허용" 창이 뜨면 허용을 눌러 주세요. 최대 1분쯤 걸려요.');
    });
  }
  const endNotice = () => { if (clearNotice) { clearNotice(); clearNotice = null; } };
  // 옮기지 못했을 때: 이유와 함께, 권한을 여는 곳을 바로 안내한다
  async function explainBlocked(title, reason) {
    const open = await modal({
      glyph: 'lock', title,
      body: `${reason || '맥이 말끔의 접근을 막고 있어요.'} 시스템 설정 → 개인정보 보호 및 보안 → 전체 디스크 접근 권한에서 Malkkeum을 켜고(이미 켜져 있으면 껐다 켜고) 말끔을 다시 열어 주세요. 앱을 새 버전으로 바꾸면 이 허용을 다시 해 줘야 해요.`,
      confirm: '권한 설정 열기', cancel: '닫기',
    });
    if (open) api.openPrivacySettings();
  }
  function afterTrash(freed, what) {
    refreshDisk();
    toast(`${what} 휴지통으로 옮겼어요${freed ? ` (${fmt(freed)})` : ''}. 휴지통을 비우면 공간이 확보돼요.`, { label: '휴지통 비우기', run: emptyTrash });
  }
  async function removeApp(a) {
    if (A.busy || A.asking) return;
    // 지우기 전에 이 앱이 남긴 파일을 한 번 더 꼼꼼히 찾는다 (찾는 동안 다시 눌러도 창이 겹치지 않게)
    A.asking = true;
    let related = a.related || [];
    try { related = await api.appsRelated(a.path); } catch { /* 앞서 찾은 목록을 쓴다 */ } finally { A.asking = false; }
    a.related = related;
    const hasRelated = related.length > 0;
    const relSize = related.reduce((n, r) => n + (r.size || 0), 0);
    const WHY = { exact: '이 앱 전용', prefix: '이 앱의 도우미', team: '같은 개발사 보관함', system: '맥 전체에 설치됨' };
    const choice = await modal({
      glyph: 'trash', title: `${a.name}을(를) 휴지통으로 옮길까요?`,
      body: hasRelated ? `앱 ${fmt(a.size || 0)}와 함께, 이 앱이 남긴 파일 ${nf.format(related.length)}개(${fmt(relSize)})도 옮길 수 있어요. 휴지통에서 다시 꺼낼 수 있어요.` : '이 앱이 따로 남긴 파일은 찾지 못했어요. 휴지통에서 다시 꺼낼 수 있어요.',
      list: hasRelated ? related.map((r) => { const s = split(r.path); return { title: s.name, tag: WHY[r.why] || null, sub: `${fmt(r.size || 0)} · ${tilde(s.dir)}` }; }) : null, stack: hasRelated,
      confirm: hasRelated ? '앱과 남긴 파일 모두' : '휴지통으로 이동', extra: hasRelated ? '앱만' : null,
    });
    if (!choice) return;
    A.busy = a.path; renderMain();
    let res;
    try { res = await api.appsTrash(a.path, choice === true && hasRelated); } catch { res = { ok: false, reason: '옮기는 중 문제가 생겼어요.' }; }
    A.busy = false; endNotice();
    if (res.ok) {
      A.apps = A.apps.filter((x) => x.path !== a.path);
      renderMain();
      afterTrash(res.freed, `${a.name}을(를)`);
    } else {
      renderMain();
      if (res.needsPermission) await explainBlocked(`${a.name}을(를) 옮기지 못했어요`, res.reason);
      else await modal({ glyph: 'alert', tone: 'warn', title: `${a.name}을(를) 옮기지 못했어요`, body: res.reason || '알 수 없는 이유로 옮기지 못했어요.', confirm: '확인', cancel: null });
    }
  }
  async function removeLeftovers() {
    if (A.busy || !A.picked.size) return;
    const items = A.left.filter((l) => A.picked.has(l.path));
    const total = items.reduce((n, l) => n + l.size, 0);
    const ok = await modal({
      glyph: 'trash', title: `남은 파일 ${nf.format(items.length)}개, ${fmt(total)}를 휴지통으로 옮길까요?`,
      body: '지금 설치돼 있지 않은 앱이 남긴 것으로 보이는 파일이에요. 휴지통에서 다시 꺼낼 수 있어요.',
      confirm: '휴지통으로 이동',
    });
    if (!ok) return;
    A.busy = 'left'; renderMain();
    let res;
    try { res = await api.appsTrashLeftovers(items.map((l) => l.path)); } catch { res = { trashed: [], failed: [{ path: '', reason: '옮기는 중 문제가 생겼어요' }], freed: 0 }; }
    A.busy = false; endNotice();
    const gone = new Set(res.trashed);
    A.left = A.left.filter((l) => !gone.has(l.path));
    for (const p of gone) A.picked.delete(p);
    renderMain();
    if (res.failed.length) {
      const open = await modal({
        glyph: 'shield', title: `${nf.format(res.failed.length)}개 항목은 그대로 뒀어요`, list: failedByReason(res.failed), stack: true,
        confirm: res.needsPermission ? '권한 설정 열기' : '확인', cancel: res.needsPermission ? '닫기' : null,
      });
      if (open && res.needsPermission) api.openPrivacySettings();
    }
    if (res.trashed.length) afterTrash(res.freed, `남은 파일 ${nf.format(res.trashed.length)}개를`);
  }
  function viewApps() {
    loadApps(false);
    const out = [h('p', { class: 'lead' }, '오래 열지 않은 앱과, 이미 지운 앱이 남겨 둔 파일을 찾아요. 애플 기본 앱은 목록에 넣지 않아요.')];

    // 1) 설치된 앱
    if (!A.apps) {
      out.push(h('div', { class: 'caption' }, '설치된 앱', h('span', { class: 'side' }, '찾는 중이에요')),
        h('div', { class: 'box' }, [0, 1, 2, 3].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
      return out;
    }
    const checking = A.apps.filter((a) => a.pending).length;
    // 아직 확인 중인 앱은 '안 쓰는 앱' 목록에도 일단 보여준다 (확인되면 쓰는 앱은 빠진다)
    const list = (A.filter === 'unused' ? A.apps.filter((a) => a.unused || a.pending) : [...A.apps])
      .filter((a) => matches(a.path, a.name))
      .sort((APP_SORTS.find((x) => x[0] === A.sort) || APP_SORTS[0])[1]);
    out.push(h('div', { class: 'caption' }, '설치된 앱', checking ? h('span', { class: 'side num' }, `사용 기록과 용량 확인 중 · ${nf.format(checking)}개 남음`) : null));
    const box = h('div', { class: 'box applist' });
    if (!list.length) {
      box.append(h('div', { class: 'cell' }, h('div', { class: 'text' },
        h('div', { class: 't' }, query() ? `"${S.query.trim()}"에 맞는 앱이 없어요` : A.filter === 'unused' ? '오래 안 쓴 앱이 없어요' : '앱을 찾지 못했어요'),
        h('div', { class: 'd wrap' }, query() ? '"전체"를 누르면 최근에 쓴 앱에서도 찾아봐요.' : A.filter === 'unused' ? '설치된 앱을 모두 최근 6개월 안에 사용했어요.' : '응용 프로그램 폴더에서 지울 수 있는 앱을 찾지 못했어요.'))));
    }
    for (const a of list.slice(0, 200)) {
      box.append(h('div', { class: 'cell tiled', ondblclick: () => api.reveal(a.path) },
        thumb(a.path, true, 'appicon', 128),
        h('div', { class: 'text' },
          h('div', { class: 't' }, a.name, a.pending ? h('span', { class: 'chipq' }, '확인 중') : a.unused && h('span', { class: 'tag review' }, a.lastUsed == null ? '사용 기록 없음' : '6개월 넘게 안 씀')),
          h('div', { class: 'd' }, a.lastUsed == null ? tilde(a.path) : `${agoText(a.lastUsed)} · 마지막 ${fmtDate(a.lastUsed)}`,
            a.related.length ? ` · 관련 파일 ${a.related.length}개` : '')),
        h('span', { class: 'v num two' }, h('b', {}, a.size != null ? fmt(a.size) : '…'), a.relatedSize ? h('span', {}, `+ ${fmt(a.relatedSize)}`) : null),
        iconBtn('leave', 'Finder에서 보기', () => api.reveal(a.path)),
        h('button', { class: 'btn small', disabled: !!A.busy, onclick: () => removeApp(a) }, A.busy === a.path ? '옮기는 중…' : '삭제…')));
    }
    out.push(box, h('p', { class: 'foot' }, '맥이 사용 기록을 남기지 않은 앱은 "사용 기록 없음"으로 나와요. 실제로는 쓰는 앱일 수 있으니 이름을 보고 판단하세요. 실행 중인 앱은 지우지 않아요.'));

    // 2) 지운 앱이 남긴 파일
    // 지운 앱의 파일에는 사용 날짜가 없으므로, 날짜 순서를 골랐을 때는 큰 것부터 보여준다
    const leftSort = { small: (x, y) => x.size - y.size, name: (x, y) => ko.compare(x.id, y.id), nameR: (x, y) => ko.compare(y.id, x.id) }[A.sort] || ((x, y) => y.size - x.size);
    const left = (A.left || []).filter((l) => matches(l.path, l.id)).sort(leftSort);
    const pickedSize = A.left ? A.left.filter((l) => A.picked.has(l.path)).reduce((n, l) => n + l.size, 0) : 0;
    out.push(h('div', { class: 'caption' }, '지운 앱이 남긴 파일',
      A.left && A.left.length ? h('span', { class: 'side num' }, `${nf.format(A.left.length)}개 · ${fmt(A.left.reduce((n, l) => n + l.size, 0))}`) : null));
    if (!A.left) out.push(h('div', { class: 'box' }, [0, 1].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
    else if (!A.left.length) {
      out.push(h('div', { class: 'box' }, h('div', { class: 'cell' }, h('div', { class: 'text' },
        h('div', { class: 't' }, '남은 파일을 찾지 못했어요'),
        h('div', { class: 'd wrap' }, '확실히 주인이 없는 파일만 찾기 때문에, 애매한 것은 일부러 건너뛰어요.')))));
    } else {
      const n = A.picked.size;
      out.push(h('div', { class: 'box leftovers' },
        h('div', { class: 'cmdrow pick inbox' },
          pickBtn('l-all', '모두 선택', { off: !left.length, run: () => { for (const l of left) A.picked.add(l.path); renderMain(); } }),
          pickBtn('l-clear', '선택 해제', { off: !n, run: () => { A.picked.clear(); renderMain(); } }),
          h('span', { class: 'grow' }),
          h('div', { class: 'info num' + (n ? '' : ' none') }, h('b', {}, n ? `${nf.format(n)}개 선택` : '고른 항목 없음'), n > 0 && h('span', {}, fmt(pickedSize))),
          h('button', { class: 'btn small' + (n ? ' primary' : ''), id: 'leftBtn', disabled: !n || !!A.busy, onclick: removeLeftovers }, icon('trash'), A.busy === 'left' ? '옮기는 중…' : '휴지통으로 이동')),
        !left.length && h('div', { class: 'cell' }, h('div', { class: 'text' }, h('div', { class: 't' }, `"${S.query.trim()}"에 맞는 파일이 없어요`))),
        left.slice(0, 300).map((l) => {
          const on = A.picked.has(l.path);
          return h('label', { class: 'row' + (on ? ' picked' : '') },
            h('input', { type: 'checkbox', checked: on, 'aria-label': `${l.id} 선택`,
              'data-key': rangeKey(`left|${l.path}`, l, (v) => { if (v) A.picked.add(l.path); else A.picked.delete(l.path); }),
              onchange: (e) => { const v = e.target.checked; rangePick(`left|${l.path}`, v); if (v) A.picked.add(l.path); else A.picked.delete(l.path); renderMain(); } }),
            h('span', { class: 'thumb' }, icon('ghost')),
            h('div', { class: 'file' }, h('div', { class: 'name', title: l.path }, l.id), h('div', { class: 'dir' }, split(l.path).dir)),
            h('span', { class: 'acts' }, openBtn(l), iconBtn('leave', 'Finder에서 보기', () => api.reveal(l.path))),
            h('span', { class: 'kind' }, l.where),
            h('span', { class: 'size num' }, fmt(l.size)));
        })));
      out.push(h('p', { class: 'foot' }, '이름이 "com.만든곳.앱" 꼴이고, 같은 곳에서 만든 앱이 하나도 설치돼 있지 않은 것만 보여줘요. 다시 설치할 계획이 있는 앱의 설정이라면 남겨 두세요.'));
    }
    return out;
  }

  // ---------- 파일 종류: 확장자로 찾아서 고르기 ----------
  const T = { exts: new Set(), key: null, items: [], total: 0, totalSize: 0, limit: 100, loading: false, repos: false };
  /** 볼 확장자. 고르지 않았어도 검색어가 있으면 찾은 확장자 모두에서 찾는다 */
  const typeExts = () => (T.exts.size ? [...T.exts].sort() : query() && S.result ? Object.keys(S.result.types || {}) : []);
  function typeKey() { return JSON.stringify([T.exts.size ? [...T.exts].sort() : !!query(), sortOf('types'), query(), F.types, T.limit]); }
  async function loadTypes() {
    const key = typeKey();
    if (T.loading || T.key === key) return;
    T.loading = true;
    try {
      const exts = typeExts();
      const res = exts.length ? await api.typesList({ exts, sort: sortOf('types'), query: query(), filter: F.types, limit: T.limit }) : { items: [], total: 0, totalSize: 0 };
      Object.assign(T, res, { key });
    } catch { Object.assign(T, { items: [], total: 0, totalSize: 0, key }); }
    T.loading = false;
    if (S.view === 'types') { if (typeKey() !== key) loadTypes(); else renderMain(); }
  }
  function toggleExts(exts, on) {
    for (const e of exts) { if (on) T.exts.add(e); else T.exts.delete(e); }
    T.limit = 100;
    renderMain();
  }
  // 지금 조건에 맞는 파일을 (화면에 다 보이지 않아도) 전부 고른다
  async function selectAllTyped() {
    const all = await api.typesAll({ exts: typeExts(), query: query(), filter: F.types }).catch(() => []);
    pickAll(all.map(([path, size, repo]) => ({ path, size, repo })));
  }
  function viewTypes() {
    T.panes = false;
    if (S.scanning || S.restoring) return waiting();
    if (!S.result) return [topNote('types'), emptyState('types', '아직 검사하지 않았어요', '검사를 하면 확장자별로 파일을 찾아 드려요. 예: ai, psd, mov, zip', true)];
    const sum = S.result.types || {};
    const groups = (S.result.typeGroups || []).map((g) => ({ ...g, found: g.exts.filter((e) => sum[e]).sort((x, y) => sum[y].size - sum[x].size) })).filter((g) => g.found.length);
    if (!groups.length) return [emptyState('done', '찾은 파일이 없어요', '검사한 곳에서 디자인·동영상·압축 파일 같은 종류를 찾지 못했어요.')];
    T.panes = true;

    // 왼쪽: 확장자 고르기. 묶음마다 머리줄 + 같은 너비의 단추 격자
    const picker = h('div', { class: 'col typepick', 'data-scroll': 'tp', role: 'group', 'aria-label': '확장자 고르기' },
      h('div', { class: 'tp-top' },
        h('span', { class: 'tp-cap' }, '확장자'),
        h('span', { class: 'tp-hint num' }, T.exts.size ? `${nf.format(T.exts.size)}개 고름` : '눌러서 고르세요'),
        T.exts.size ? h('button', { class: 'btn small plain', onclick: () => toggleExts([...T.exts], false) }, '모두 해제') : null),
      groups.map((g) => {
        const allOn = g.found.every((e) => T.exts.has(e));
        const gSize = g.found.reduce((n, e) => n + sum[e].size, 0);
        return h('section', { class: 'tgroup' },
          h('div', { class: 'tg-head' },
            h('span', { class: 'tg-t' }, g.title),
            h('span', { class: 'tg-s num' }, fmt(gSize)),
            h('button', { class: 'tg-all' + (allOn ? ' on' : ''), 'aria-pressed': String(allOn), onclick: () => toggleExts(g.found, !allOn) }, allOn ? '해제' : '전체')),
          h('div', { class: 'tchips' }, g.found.map((e) => {
            const on = T.exts.has(e);
            return h('button', { class: 'tchip' + (on ? ' on' : ''), 'aria-pressed': String(on), 'data-ext': e, title: `.${e} 파일 ${nf.format(sum[e].count)}개 · ${fmt(sum[e].size)}`, onclick: () => toggleExts([e], !on) },
              h('span', { class: 'tc-text' }, h('b', {}, `.${e}`), h('span', { class: 'num' }, `${nf.format(sum[e].count)}개 · ${fmt(sum[e].size)}`)),
              h('i', { class: 'tc-check' }, on ? icon('check') : null));
          })));
      }));

    // 오른쪽: 고른 확장자의 파일 목록
    const list = h('div', { class: 'col wide typelist', 'data-scroll': 'tl' });
    if (!typeExts().length) {
      list.append(h('div', { class: 'empty small' }, h('div', { class: 'orb' }, icon('types')),
        h('h2', {}, '찾을 확장자를 골라 주세요'),
        h('p', {}, '왼쪽에서 확장자를 누르면 그 파일만 모아서 보여드려요. 여러 개를 함께 골라도 돼요. 이름을 알면 오른쪽 위 돋보기로 바로 찾을 수 있어요.')));
    } else {
      loadTypes();
      const fresh = T.key === typeKey();
      list.append(
        h('div', { class: 'tl-head' },
          T.exts.size ? h('div', { class: 'tl-title', title: [...T.exts].sort().map((e) => `.${e}`).join(' ') }, [...T.exts].sort().map((e) => `.${e}`).join('  ')) : h('div', { class: 'tl-title' }, '모든 확장자에서 찾기'),
          h('span', { class: 'tl-sum num' }, fresh ? `${nf.format(T.total)}개 · ${fmt(T.totalSize)}` : '찾는 중이에요')),
        zoomPx() ? '' : sortHead(true));
      const sec = { kind: 'types' };
      const grid = zoomPx() ? h('div', { class: 'pgrid' }) : null;
      if (grid && T.items.length) list.append(grid);
      for (const f of T.items) {
        const s = split(f.path);
        if (grid) { const on = S.selected.has(f.path); grid.append(bigCard(f, s, on, checkbox(sec, { ...f, name: s.name, label: s.name }, on), !on && f.repo ? repoBadge(zoomPx() < 210) : null)); continue; }
        list.append(fileRow(sec, { ...f, label: s.name, sub: s.dir, name: s.name, dir: s.dir, kind: kindOf(f.path, false) }, S.selected.has(f.path), true));
      }
      if (!T.items.length && fresh) list.append(h('div', { class: 'cell' }, h('div', { class: 'text' }, h('div', { class: 't' }, '조건에 맞는 파일이 없어요'), narrowed('types') && h('div', { class: 'd wrap' }, T.exts.size && query() ? '고른 확장자에서만 찾았어요. 다른 확장자에 있을 수도 있어요.' : '위의 필터나 검색을 지우면 다시 나와요.')), T.exts.size > 0 && query() && h('button', { class: 'btn small', id: 'allExts', onclick: () => toggleExts([...T.exts], false) }, '모든 확장자에서 찾기')));
      if (T.total > T.items.length) {
        list.append(h('div', { class: 'cat-more' }, h('button', { class: 'btn small', onclick: () => { T.limit += 200; renderMain(); } }, `${nf.format(T.total - T.items.length)}개 더 보기`)));
      }
      list.append(h('p', { class: 'foot inpane' }, '두 번 누르면 내용을 미리 볼 수 있고, 오른쪽 위의 막대를 끌면 미리보기가 커져요. 똑같은 파일이 여러 개면, 실수로 전부 지우지 않도록 하나는 남겨 둬요.'));
    }
    return [h('div', { class: 'browser types' }, picker, list)];
  }

  // ---------- 비슷한 사진 ----------
  // 똑같지는 않지만 거의 같은 사진(이어서 찍은 것, 크기만 줄인 것 등)을 나란히 보여준다.
  // 어느 것이 나은지는 사람만 알 수 있으므로, 추천은 어디까지나 제안이고 지우기 전에 한 번 더 알린다.
  const P = { state: 'idle', level: 'same', count: null, groups: [], frames: 0, looked: 0, prog: null, shown: 20 };
  // 묶음이 수만 개여도 볼 것부터 볼 수 있도록 한다. [이름표, 순서를 정하는 값(큰 것부터), 이름]
  const extraOf = (g) => g.files.reduce((n, f) => n + (f.path === g.keep ? 0 : f.size), 0);
  const newestOf = (g) => Math.max(...g.files.map((f) => f.mtimeMs || 0));
  const oldestOf = (g) => Math.min(...g.files.map((f) => f.mtimeMs || Infinity));
  const PHOTO_SORTS = [
    ['size', extraOf, '크기 큰 순'], ['small', (g) => -extraOf(g), '크기 작은 순'], ['new', newestOf, '최신순'], ['old', (g) => -oldestOf(g), '오래된 순'],
    ['name', null, '이름순 (가나다)'], ['nameR', null, '이름 역순'], ['count', (g) => g.files.length, '장수 많은 순'], ['few', (g) => -g.files.length, '장수 적은 순'],
  ];
  P.sort = 'size'; P.cache = null;
  try {
    const v = localStorage.getItem('photoSort'); if (PHOTO_SORTS.some((x) => x[0] === v)) P.sort = v;
    F.photos.repo = localStorage.getItem('photoHideRepo') === '1';
    const a = localStorage.getItem('appSort'); if (APP_SORTS.some((x) => x[0] === a)) A.sort = a;
  } catch { /* 기본값 사용 */ }
  function photoList() {
    const key = `${P.sort}|${JSON.stringify(F.photos)}|${query()}`;
    if (P.cache && P.cache.key === key && P.cache.from === P.groups) return P.cache.list;
    const val = PHOTO_SORTS.find((x) => x[0] === P.sort)[1];
    const rows = P.groups.filter((g) => showGroup('photos', g)).map((g) => ({ g, v: val ? val(g) : split(g.keep).name, size: extraOf(g) }));
    const dir = P.sort === 'nameR' ? -1 : 1;
    rows.sort(val ? (a, b) => b.v - a.v || b.size - a.size : (a, b) => ko.compare(a.v, b.v) * dir);
    const list = steady('photos', `${P.level}|${key}`, rows.map((x) => x.g), (g) => g.id);
    P.cache = { key, from: P.groups, list };
    return list;
  }
  function setPhotoSort(id) {
    P.sort = id; P.shown = 20;
    try { localStorage.setItem('photoSort', id); } catch { /* 저장 못 해도 괜찮음 */ }
    renderMain();
    $('main').scrollTop = 0;
  }
  function resetPhotos() { Object.assign(P, { state: 'idle', count: null, groups: [], frames: 0, looked: 0, prog: null, shown: 20 }); }
  function takePhotos(res) {
    if (!res) return false;
    Object.assign(P, { state: 'done', groups: res.groups, frames: res.frames, looked: res.looked, prog: null, shown: 20 });
    S.animate = true;
    return true;
  }
  async function startPhotos() {
    if (P.state === 'run') return;
    P.state = 'run'; P.prog = { done: 0, total: P.count || 0 }; P.groups = [];
    renderMain();
    const res = await api.photosScan(P.level).catch(() => null);
    if (P.state !== 'run') return; // 중단했거나 새 검사를 시작했다
    if (!takePhotos(res)) { P.state = 'idle'; toast('사진을 비교하지 못했어요. 다시 시도해 주세요.'); }
    if (S.view === 'photos') renderMain();
  }
  async function cancelPhotos() {
    P.state = 'idle'; P.prog = null;
    renderMain();
    await api.photosCancel();
    toast('비교를 멈췄어요. 여기까지 살펴본 사진은 기억해 두었다가 다음에 이어서 해요.');
  }
  async function setPhotoLevel(level) {
    if (P.level === level || P.state !== 'done') return;
    P.level = level;
    for (const g of P.groups) for (const f of g.files) S.selected.delete(f.path); // 묶음이 달라지므로 고른 것도 새로
    renderMain();
    if (takePhotos(await api.photosGroup(level).catch(() => null)) && S.view === 'photos') renderMain();
  }
  api.onPhotosProgress((p) => { if (P.state === 'run') { P.prog = p; if (S.view === 'photos') renderPhotoProgress(); } });
  function renderPhotoProgress() {
    const el = $('photoProgress');
    if (!el || !P.prog) return;
    const { done, total } = P.prog;
    el.replaceChildren(
      h('div', { class: 't num' }, done < total ? `사진 ${nf.format(done)} / ${nf.format(total)}장을 살펴봤어요` : '사진을 서로 견주고 있어요'),
      h('div', { class: 'sub' }, '처음 한 번만 오래 걸려요. 다음부터는 새 사진만 살펴봐요.'),
      h('div', { class: 'bar' + (done < total ? '' : ' indet'), role: 'progressbar' }, h('i', { style: done < total ? `transform:scaleX(${total ? done / total : 0})` : '' })));
  }
  function photoCard(g, f, on) {
    const s = split(f.path);
    const key = rangeKey(`photo|${f.path}`, { ...f, keep: f.path === g.keep }, (v) => pickFile(f, v));
    const flip = (e) => { const v = e.target.checked; rangePick(key, v); pickFile(f, v); render(); };
    return bigCard(f, s, on, h('input', { type: 'checkbox', checked: on, 'aria-label': `${s.name} 선택`, 'data-key': key, onchange: flip }),
      !on && f.repo ? repoBadge(zoomPx() < 210) : !on && f.path === g.keep ? h('span', { class: 'keep', title: '화소가 가장 많고 용량이 큰 사진이에요. 초점이나 표정은 판단하지 못하니 직접 확인해 주세요.' }, '남길 사진으로 추천') : null);
  }
  /** 미리보기를 크게 보여주는 카드. 크기는 위쪽의 크기 조절 막대를 따른다 */
  function bigCard(f, s, on, box, badge, { view = S.view, cls = '', open = openBtn(f), sub = s.dir } = {}) {
    const fold = canUnfold(f);
    return h('label', { class: 'pcard' + (on ? ' picked' : '') + cls, ondblclick: (e) => { e.preventDefault(); if (fold) openFolder(f.path); else preview(f.path); } },
      h('div', { class: 'pshot' }, fold ? folderThumb(f.path, 'ph', zoomRes(view)) : thumb(f.path, false, 'ph', zoomRes(view)), box,
        h('span', { class: 'pacts' }, !fold && !f.isDir && iconBtn('eye', '미리보기', () => preview(f.path)), open, iconBtn('leave', 'Finder에서 보기', () => api.reveal(f.path)))),
      h('div', { class: 'pmeta' },
        h('div', { class: 'name', title: f.path }, s.name),
        f.w ? [h('div', { class: 'd num' }, `${nf.format(f.w)}×${nf.format(f.h)} · ${fmt(f.size)}`), h('div', { class: 'd num' }, fmtDate(f.mtimeMs))]
          : h('div', { class: 'd num' }, fold && '폴더 · ', h('span', { 'data-p': f.path }, f.size == null ? '재는 중' : fmt(f.size)), fmtDate(f.mtimeMs) && ` · ${fmtDate(f.mtimeMs)}`),
        sub && h('div', { class: 'd', title: sub }, sub), badge));
  }
  function viewPhotos() {
    if (S.scanning || S.restoring) return waiting('끝나면 여기에서 사진을 비교할 수 있어요.');
    if (!S.result) return [emptyState('image', '아직 검사하지 않았어요', '먼저 검사를 하면, 찾은 사진끼리 비교할 수 있어요.', true)];
    const limits = '사진 앱 보관함 안의 사진과 100KB보다 작은 그림은 비교하지 않아요. 사진 앱에는 같은 일을 하는 "중복된 항목" 앨범이 따로 있어요.';
    if (P.state === 'idle') {
      if (P.count == null) { api.photosCount().then((n) => { P.count = n; if (S.view === 'photos' && P.state === 'idle') renderMain(); }).catch(() => {}); }
      if (P.count === 0) return [emptyState('image', '비교할 사진이 없어요', limits)];
      return [h('section', { class: 'box' }, h('div', { class: 'tier' },
        h('div', { class: 'text' },
          h('h2', {}, '거의 똑같은 사진을 찾아볼게요'),
          h('p', { class: 'num' }, `${P.count == null ? '사진을' : `사진 ${nf.format(P.count)}장을`} 서로 견줘서 이어서 찍은 사진, 크기만 줄인 사진을 나란히 보여드려요. 사진은 이 맥 밖으로 나가지 않아요.`)),
        h('button', { class: 'btn primary big', id: 'photoBtn', onclick: startPhotos }, icon('image'), '비교 시작'))),
      h('p', { class: 'foot' }, limits)];
    }
    if (P.state === 'run') { queueMicrotask(renderPhotoProgress); return [h('div', { class: 'box' }, h('div', { class: 'progress solo', id: 'photoProgress' })), h('p', { class: 'foot' }, limits)]; }

    const out = [h('p', { class: 'lead' }, '똑같은 파일은 아니지만 거의 같아 보이는 사진이에요. 오른쪽 위의 막대를 끌면 사진이 커지고, Shift를 누른 채 누르면 그 사이가 한꺼번에 선택돼요.')];
    const frames = P.frames > 0 && h('p', { class: 'foot num' }, `서른 장 넘게 이어지는 그림 ${nf.format(P.frames)}장은 영상 프레임 같은 연속 이미지로 보여서 뺐어요.`);
    if (!P.groups.length) {
      return [h('div', { class: 'empty' }, h('div', { class: 'orb' }, icon('done')), h('h2', {}, P.level === 'same' ? '거의 똑같은 사진이 없어요' : '비슷한 사진이 없어요'), h('p', { class: 'num' }, `사진 ${nf.format(P.looked)}장을 비교했어요.`),
        h('button', { class: 'btn', 'data-level': P.level === 'same' ? 'near' : 'same', onclick: () => setPhotoLevel(P.level === 'same' ? 'near' : 'same') }, P.level === 'same' ? '조금 더 다른 사진도 찾기' : '거의 똑같은 것만 보기')), frames];
    }
    const list = photoList();
    if (!list.length) return [...out, noMatch('photos')];
    for (const g of list.slice(0, P.shown)) {
      const picked = g.files.filter((f) => S.selected.has(f.path));
      const rest = g.files.filter((f) => f.path !== g.keep && !f.repo);
      const inRepo = g.files.filter((f) => f.path !== g.keep && f.repo).length; // 프로젝트 폴더 안이라 한꺼번에 고르지 않는 사진
      const saves = fmt(rest.reduce((n, f) => n + f.size, 0));
      out.push(h('section', { class: 'box pgroup', 'data-sec': g.id },
        h('div', { class: 'group-head' },
          h('div', { class: 'text' }, h('div', { class: 'title num' }, `비슷한 사진 ${nf.format(g.files.length)}장`),
            h('div', { class: 'sub num' }, picked.length === g.files.length ? h('span', { class: 'warnt' }, '이 묶음의 사진이 모두 지워져요')
              : picked.length ? `${nf.format(picked.length)}장 · ${fmt(picked.reduce((n, f) => n + f.size, 0))} 선택됨`
                : !rest.length ? h('span', { title: REPO_WHY }, '프로젝트 파일이라 추천하지 않아요')
                  : inRepo ? `프로젝트 파일이 아닌 ${nf.format(rest.length)}장을 지우면 ${saves} 절약` : `한 장만 남기면 ${saves} 절약`)),
          groupActs(g.files, '장', {
            off: !rest.length, title: rest.length ? '추천 사진만 남기고 골라요' : '프로젝트 파일은 자동으로 고르지 않아요',
            run: () => { for (const f of g.files) if (f.path !== g.keep && !f.repo) S.selected.set(f.path, f.size); else S.selected.delete(f.path); render(); },
          }, { off: picked.length === g.files.length, title: '추천 사진까지 이 묶음의 사진을 모두 골라요', run: () => { for (const f of g.files) pickFile(f, true); render(); } })),
        h('div', { class: 'pgrid' }, g.files.map((f) => photoCard(g, f, S.selected.has(f.path))))));
    }
    if (list.length > P.shown) out.push(h('div', { class: 'more' }, h('button', { class: 'btn', onclick: () => { P.shown += 40; renderMain(); } }, `묶음 ${nf.format(list.length - P.shown)}개 더 보기`)));
    out.push(frames, h('p', { class: 'foot' }, limits));
    return out;
  }

  // ---------- 새 버전 확인 ----------
  /** 저장공간 화면 맨 위에 알린다. 켜 둔 동안 새로 나온 것도 앱 본체가 알려 준다 */
  function showUpdate(r, manual) {
    if (r.state !== 'new' || (r.skip && !manual) || (S.update && S.update.version === r.version)) return;
    S.update = r;
    if (S.view === 'home' && !S.scanning) renderMain();
  }
  async function checkUpdate(manual) {
    const r = await api.checkUpdate(manual).catch(() => ({ state: 'unknown' }));
    showUpdate(r, manual);
    if (!manual) return; // 자동 확인은 새 버전이 있을 때만 조용히 알린다
    const open = r.state === 'latest'
      ? await modal({ glyph: 'check', tone: 'ok', title: '가장 최신 버전이에요', body: `지금 쓰고 있는 버전은 ${r.current}이에요.`, confirm: '확인', cancel: null }) && false
      : await modal({
        glyph: 'download', title: r.state === 'new' ? `새 버전 ${r.version}이 나왔어요` : '새 버전을 확인하지 못했어요',
        body: r.state === 'new' ? `지금 쓰고 있는 버전은 ${r.current}이에요. 내려받기 페이지에서 새 설치 파일을 받아 덮어쓰면 돼요.` : '인터넷 연결을 확인하거나, 내려받기 페이지를 직접 열어 확인해 주세요.',
        confirm: '내려받기 페이지 열기', cancel: '닫기',
      });
    if (open) api.openUpdate();
  }

  // ---------- 그리기: 전체 ----------
  function renderMain() {
    const main = $('main');
    RANGE.reg.clear();
    if (S.view in ZOOM) applyZoom();
    const top = main.scrollTop;
    const scrolls = {};
    for (const el of main.querySelectorAll('[data-scroll]')) scrolls[el.dataset.scroll] = [el.scrollTop, el.scrollLeft];
    NAV = null;
    const kids = S.view === 'home' ? viewHome() : S.view === 'map' ? MAP.view() : S.view === 'opt' ? viewOptimize() : S.view === 'apps' ? viewApps() : S.view === 'types' ? viewTypes() : S.view === 'photos' ? viewPhotos() : viewBrowse(S.view);
    watchOptimize();
    // 계층 · 갤러리 보기와 파일 종류 탭은 칸마다 따로 스크롤한다
    const fill = (browsing() && !oneView() && S.mode !== 'list' && !!NAV) || (S.view === 'types' && !!T.panes); // 계층 · 갤러리는 칸마다 따로 스크롤한다
    main.classList.toggle('fill', fill);
    // 사진은 넓은 창을 넉넉히 쓰고, 아래쪽 막대와 알림은 늘 내용의 가운데에 맞춘다
    document.documentElement.style.setProperty('--col', fill ? '100vw' : S.view === 'photos' ? '1560px' : '980px');
    main.replaceChildren(h('div', { class: 'wrap' + (S.animate ? ' fresh' : '') + (fill ? ' fill' : '') }, kids));
    const fresh = S.animate;
    S.animate = false;
    main.scrollTop = top;
    for (const el of main.querySelectorAll('[data-scroll]')) {
      const v = scrolls[el.dataset.scroll];
      if (v && !fresh) { el.scrollTop = v[0]; el.scrollLeft = v[1]; }
    }
    // 지금 보고 있는 항목이 화면 밖이면 보이게 한다
    for (const el of main.querySelectorAll('.col [aria-selected="true"], .strip [aria-selected="true"]')) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    renderCmd();
    renderToolbar();
    renderProgress();
  }
  if (api.onTrashProgress) api.onTrashProgress((p) => { if (S.busy) { S.moving = p; renderBar(); } });
  /** 옮기는 동안의 진행 상황처럼, 목록은 그대로 두고 버튼만 다시 그릴 때 */
  function renderBar() {
    const acts = $('homeActs');
    if (acts) acts.replaceWith(homeActs(!!acts.dataset.safe)); else renderCmd();
    for (const b of document.querySelectorAll('#main .g-trash')) b.disabled = S.busy || b.dataset.n === '0';
  }
  function render() { renderSide(); renderMain(); }

  // ---------- 다른 디스크로 옮기기 (moveout.js) ----------
  const MOVE = window.MOVEVIEW({ h, icon, fmt, nf, api, modal, sendToTrash, failedByReason, emptyTrash });

  // ---------- 전체 지도 (map.js) ----------
  const MAP = window.MAPVIEW({
    h, icon, fmt, nf, api, S, toast, thumb, iconBtn, sortMenu, menuBtn, pickBtn, squarify, ko, go, renderMain, openFolder, modal, preview, emptyTrash, tilde, words, refreshDisk,
    matches: (name, label) => window.FILTER.has(window.FILTER.norm(`${name} ${label}`), words()),
    clearQuery: (all) => { setQuery(''); if (all) openSearch(false); }, top: () => { $('main').scrollTop = 0; },
  });

  // ---------- 메뉴 막대에서 지켜보기 ----------
  if (api.watchState) api.watchState().then((v) => { S.watch = v; if (S.view === 'home') renderMain(); }).catch(() => {});
  if (api.onWatchChanged) api.onWatchChanged((v) => { S.watch = v; if (S.view === 'home' && !S.scanning) renderMain(); });
  // 메뉴 막대나 알림을 눌러 들어온 화면. 아직 검사한 적이 없으면 저장공간 화면에서 시작한다
  if (api.onGo) api.onGo((v) => { if (!$('modalRoot').childElementCount && !S.scanning) go(v === 'reco' && !S.result && !S.restoring ? 'home' : v); });

  // ---------- 시작 ----------
  // 맥에서 사용자가 고른 강조색을 그대로 따른다
  function applyAccent(hex) {
    if (hex) document.documentElement.style.setProperty('--accent', hex);
  }
  if (api.platform !== 'darwin') document.documentElement.classList.add('opaque');
  if (api.accent) api.accent().then(applyAccent).catch(() => {});
  if (api.onAccent) api.onAccent(applyAccent);
  if (api.onMenuScan) api.onMenuScan(rescan);
  if (api.onMenuTrash) api.onMenuTrash(() => (FO ? trashInFolder() : trashSelected()));
  if (api.onUpdateFound) api.onUpdateFound((r) => showUpdate(r, false));
  if (api.onMenuUpdate) api.onMenuUpdate(() => checkUpdate(true));
  if (api.onMenuFind) api.onMenuFind(() => { if (FO) { if ($('modalRoot').lastElementChild === FO.root) FO.input.select(); } else if (browsing()) openSearch(true); });
  try { const v = JSON.parse(localStorage.getItem('sort')); if (v && DUP_SORTS.some(([k]) => k === v.key)) S.sort = { key: v.key, dir: v.dir > 0 ? 1 : -1 }; } catch { /* 기본값 사용 */ }
  try { const m = localStorage.getItem('mode'); if (['list', 'columns', 'gallery'].includes(m)) S.mode = m; } catch { /* 기본값 사용 */ }
  setupTools();
  refreshDisk();
  restoreScan();
  checkUpdate(false);
})();
