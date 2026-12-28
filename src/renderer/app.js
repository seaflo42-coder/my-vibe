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
    for (const kid of kids.flat()) {
      if (kid == null || kid === false) continue;
      el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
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
  const selTotal = () => { let n = 0; for (const v of S.selected.values()) n += v; return n; };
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
  function selGain() {
    let real = selTotal(); let shared = 0;
    for (const g of S.result ? S.result.groups : []) {
      const fam = new Map();
      for (const f of g.files) if (f.clone) { const x = fam.get(f.clone) || { all: 0, sel: 0 }; x.all++; if (S.selected.has(f.path)) x.sel++; fam.set(f.clone, x); }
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
  const thumbCache = new Map(); // 경로 → data URL (없으면 null)
  const thumbWatch = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbWatch.unobserve(e.target);
      loadThumb(e.target);
    }
  }, { rootMargin: '200px' });
  function paintThumb(el, url) {
    if (!url) return;
    el.replaceChildren(h('img', { src: url, alt: '', draggable: 'false' }));
    el.classList.add('has-img');
  }
  async function loadThumb(el) {
    const { path, size } = el.dataset;
    const key = `${size}:${path}`;
    if (!thumbCache.has(key)) {
      let url = null;
      try { url = await api.thumb(path, Number(size)); } catch { /* 기본 아이콘 유지 */ }
      thumbCache.set(key, url);
      if (thumbCache.size > 1500) thumbCache.delete(thumbCache.keys().next().value); // 오래된 그림부터 잊어 메모리가 끝없이 늘지 않게
    }
    if (el.isConnected) paintThumb(el, thumbCache.get(key));
  }
  function thumb(path, isDir, cls, size = 72) {
    const el = h('span', { class: 'thumb ' + (cls || ''), 'data-path': path, 'data-size': String(size) }, icon(isDir ? 'folder' : 'file'));
    const key = `${size}:${path}`;
    if (thumbCache.has(key)) paintThumb(el, thumbCache.get(key));
    else thumbWatch.observe(el);
    return el;
  }

  // ---------- 알림 · 대화상자 ----------
  function toast(msg, action) {
    const t = h('div', { class: 'toast', role: 'status' }, h('span', {}, msg));
    if (action) t.append(h('button', { class: 'btn small', onclick: () => { t.remove(); action.run(); } }, action.label));
    $('toastRoot').replaceChildren(t);
    setTimeout(() => t.remove(), action ? 10000 : 4000);
  }
  function modal({ glyph = 'trash', tone = '', title, body, list, stack, confirm, cancel = '취소', danger, extra }) {
    return new Promise((resolve) => {
      const close = (v) => { document.removeEventListener('keydown', onKey); ov.remove(); resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') close(false); };
      const okBtn = h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => close(true) }, confirm);
      const ov = h('div', { class: 'overlay', onclick: (e) => { if (e.target === ov) close(false); } },
        h('div', { class: 'modal' + (list ? ' wide' : ''), role: 'alertdialog', 'aria-modal': 'true', 'aria-label': title },
          h('div', { class: 'orb ' + tone }, icon(glyph)),
          h('h2', {}, title),
          body && h('p', {}, body),
          list && h('ul', { class: stack ? 'stack' : '' }, list.map((r) => h('li', {}, h('span', { class: 'li-t' }, r.title, r.tag && h('span', { class: 'chipq' }, r.tag)), h('span', { class: 'li-s num' }, r.sub)))),
          h('div', { class: 'btns' }, cancel && h('button', { class: 'btn', onclick: () => close(false) }, cancel),
            extra && h('button', { class: 'btn', onclick: () => close('extra') }, extra), okBtn)));
      document.addEventListener('keydown', onKey);
      $('modalRoot').append(ov);
      okBtn.focus();
    });
  }

  // ---------- ① 검사 ----------
  async function startScan() {
    if (S.scanning || S.busy) return;
    S.scanning = true; S.restoring = false; S.scannedAt = null; S.error = null; S.result = null; S.done = null; resetPhotos(); S.progress = { phase: 'walk', files: 0 };
    S.selected.clear(); S.dupShown = 40; S.catShown = {}; S.view = 'home'; S.animate = true;
    thumbCache.clear(); S.cur = { dups: {}, reco: {} };
    if (S.query) { S.query = ''; $('searchInput').value = ''; $('searchBox').classList.remove('has-text'); }
    render();
    await api.startScan({ roots: S.roots, minDupSize: S.minDupSize });
  }
  async function cancelScan() {
    await api.cancelScan();
    S.scanning = false; S.progress = null;
    render();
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
    T.exts.clear(); T.key = null; T.items = []; T.limit = 100;
    // 종류 이름: 디자인 파일(ai, psd 등)은 '이미지'가 아니라 '디자인 파일'로 부른다
    for (const g of r.typeGroups || []) for (const e of g.exts) if (g.id === 'design' || !KIND_BY_EXT.has(e)) KIND_BY_EXT.set(e, g.kind);
    S.openCats = new Set();
    resetPhotos();
  }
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
    render();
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
  function selectDuplicates(rule) {
    for (const g of S.result.groups) {
      if (!g.wasted) continue; // 모두 공간을 나눠 쓰는 사본이라 지워도 공간이 늘지 않는 묶음
      const keep = rule === 'newest' ? [...g.files].sort((a, b) => b.mtimeMs - a.mtimeMs)[0].path : g.keep;
      // 작업 폴더(git 저장소) 안의 파일은 자동으로 고르지 않는다
      for (const f of g.files) toggle(f.path, f.size, f.path !== keep && !f.repo);
    }
  }
  function clearDupSelection() {
    for (const g of S.result.groups) for (const f of g.files) S.selected.delete(f.path);
    render();
  }
  // 지름길: 지워도 안전한 것만 한 번에 고른다 (중복 사본 + '지워도 안전' 묶음)
  function selectAllSafe() {
    selectDuplicates('keep');
    const keeps = new Set(S.result.groups.map((g) => g.keep)); // 묶음마다 남기기로 한 파일은 건드리지 않는다
    for (const c of S.result.categories) {
      if (c.safety === 'safe') for (const i of c.items) if (!keeps.has(i.path) && !i.repo) toggle(i.path, i.size, true);
    }
    QUICK = 'safe';
    render();
    toast(`안전한 항목 ${nf.format(S.selected.size)}개를 골랐어요. 바로 휴지통으로 옮길 수 있어요.`);
  }
  // 고른 항목이 어디서 왔는지 (확인 창에서 보여줄 내역)
  function selectionBreakdown() {
    const src = new Map();
    for (const g of S.result.groups) for (const f of g.files) src.set(f.path, '중복 파일');
    for (const c of S.result.categories) for (const i of c.items) if (!src.has(i.path)) src.set(i.path, c.title);
    for (const g of P.groups) for (const f of g.files) if (!src.has(f.path)) src.set(f.path, '비슷한 사진');
    const rows = new Map();
    for (const [p, size] of S.selected) {
      const k = src.get(p) || kindOf(p, false);
      const r = rows.get(k) || { n: 0, size: 0 };
      r.n++; r.size += size;
      rows.set(k, r);
    }
    return [...rows].sort((a, b) => b[1].size - a[1].size)
      .map(([k, r]) => ({ title: k, sub: `${nf.format(r.n)}개 · ${fmt(r.size)}` }));
  }

  // ---------- ③ 비우기 ----------
  async function trashSelected() {
    if (S.busy || !S.selected.size) return;
    const count = S.selected.size;
    const gain = selGain();
    const inRepo = [...S.selected.keys()].filter((p) => REPO.has(p)).length;
    const ok = await modal({
      glyph: 'trash',
      title: `${nf.format(count)}개 항목, ${fmt(selTotal())}를 휴지통으로 옮길까요?`,
      body: [`바로 지워지지 않아요. 잘못 골랐다면 휴지통에서 다시 꺼낼 수 있어요.${gain.shared
        ? ` 이 가운데 ${nf.format(gain.shared)}개는 원본과 공간을 나눠 쓰는 사본이라, 실제로 늘어나는 공간은 약 ${fmt(gain.real)}예요.` : ''}`,
      inRepo > 0 && h('span', { class: 'warnline num' }, `작업 폴더(저장소) 안의 파일 ${nf.format(inRepo)}개가 들어 있어요. 그 프로젝트에서 쓰는 파일인지 확인해 주세요.`)],
      list: selectionBreakdown(),
      confirm: '휴지통으로 이동',
    });
    if (!ok) return;
    S.busy = true; S.moving = null; renderBar();
    const freeBefore = S.disk.free;
    let res;
    try {
      res = await api.trash([...S.selected.keys()]);
    } catch {
      res = { trashed: [], failed: [], freed: 0, crashed: true };
    }
    S.busy = false; S.moving = null; endNotice();
    let stay = false;
    const gone = res.gone || [];
    applyTrashed(res.trashed, res.freed);
    // 이미 사라진 파일은 목록에서 빼기만 한다 (휴지통 용량에는 더하지 않는다)
    if (gone.length) { applyTrashed(gone, 0); }
    if (S.result && (res.trashed.length || gone.length)) { try { S.result.types = await api.typesSummary(); } catch { /* 그대로 둠 */ } T.key = null; }
    if (res.trashed.length) {
      const prev = S.done && !S.done.emptied ? S.done : { count: 0, freed: 0, freeBefore };
      S.done = { count: prev.count + res.trashed.length, freed: prev.freed + res.freed, freeBefore: prev.freeBefore, emptied: false, freeAfter: null };
      // 파일 종류 · 비슷한 사진 탭에서는 하던 자리에서 계속 고를 수 있게 그대로 둔다. 그 밖에는 저장공간 화면에서 결과를 보여준다
      if (S.view === 'types' || S.view === 'photos') stay = true;
      else { S.view = 'home'; S.animate = true; }
    }
    render();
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
    r.summary.dupGroups = r.groups.length;
    r.summary.dupFiles = r.groups.reduce((n, g) => n + g.files.length - 1, 0);
    r.summary.dupWasted = r.groups.reduce((n, g) => n + g.wasted, 0);
    r.summary.recoTotal = r.categories.reduce((n, c) => n + c.total, 0);
  }
  function applyTrashed(paths, freed) {
    if (!S.result || !paths.length) return;
    const inGone = coveredFn(new Set(paths));
    for (const p of [...S.selected.keys()]) if (inGone(p)) S.selected.delete(p);
    const r = S.result;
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
    if (S.done) { S.done.emptied = true; S.done.freeAfter = null; S.animate = true; } else toast('휴지통을 비웠어요.');
    render();
    setTimeout(refreshDisk, 1200);
  }

  // ---------- 그리기: 탭 막대 · 제목 줄 ----------
  function go(view, openCat) {
    S.view = view; S.animate = true;
    if (openCat) { S.openCats = new Set([openCat]); S.cur.reco = { sec: openCat, item: null }; }
    render();
    $('main').scrollTop = 0;
  }
  function renderSide() {
    const items = [['home', '저장공간', 'disk'], ['dups', '중복 파일', 'copy'], ['reco', '정리 추천', 'spark'], ['photos', '사진', 'image'], ['types', '파일 종류', 'types'], ['apps', '앱', 'apps'], ['opt', '최적화', 'gauge']];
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
      kids.push(h('h1', {}, '저장공간'), h('span', { class: 'grow' }), stepper());
      if (S.scanning) kids.push(h('button', { class: 'btn', onclick: cancelScan }, icon('stop'), '검사 중단'));
      else if (r) kids.push(h('button', { class: 'btn', id: 'scanBtn', onclick: startScan }, icon('again'), '다시 검사'));
    } else if (S.view === 'types') {
      kids.push(h('h1', {}, '파일 종류'));
      if (r && S.result.types) {
        const n = Object.values(S.result.types).reduce((k, x) => k + x.count, 0);
        kids.push(h('span', { class: 'sub num' }, query() ? `"${S.query.trim()}" 검색 중` : `${nf.format(n)}개 찾음`));
      }
    } else if (S.view === 'photos') {
      kids.push(h('h1', {}, '비슷한 사진'));
      if (P.state === 'done' && P.groups.length) kids.push(h('span', { class: 'sub num' }, photoList().length < P.groups.length ? `묶음 ${nf.format(P.groups.length)}개 가운데 ${nf.format(photoList().length)}개` : `묶음 ${nf.format(P.groups.length)}개 · 사진 ${nf.format(P.looked)}장 비교`));
      kids.push(h('span', { class: 'grow' }));
      if (P.state === 'run') kids.push(h('button', { class: 'btn', onclick: cancelPhotos }, icon('stop'), '중단'));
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
        kids.push(h('span', { class: 'sub num' }, `검색 결과 ${nf.format(n)}개`));
      } else if (r && dups && r.groups.length) kids.push(h('span', { class: 'sub num' }, `묶음 ${nf.format(r.groups.length)}개 · 최대 ${fmt(r.summary.dupWasted)}`));
      else if (r && !dups && r.categories.length) kids.push(h('span', { class: 'sub num' }, `${r.categories.length}가지 · 최대 ${fmt(r.summary.recoTotal)}`));
    }
    $('toolbar').replaceChildren(...kids);
    renderTools();
  }

  // ---------- 그리기: 저장공간 ----------
  const CAT_LOOK = {
    dups: ['copy', 'var(--accent)'], trash: ['trash', 'var(--gray)'], installers: ['box', 'var(--teal)'],
    caches: ['bolt', 'var(--green)'], logs: ['doc', 'var(--gray)'], dev: ['wrench', 'var(--indigo)'],
    oldDownloads: ['clock', 'var(--orange)'], browsers: ['globe', 'var(--accent)'], mailDownloads: ['mail', 'var(--teal)'], iosUpdates: ['phone', 'var(--indigo)'], iosBackups: ['phone', 'var(--purple)'], large: ['large', 'var(--orange)'],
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
      extra);
  }
  function navCell(x) {
    return h('button', { class: 'cell tiled', onclick: x.run },
      tile(x.id),
      h('div', { class: 'text' }, h('div', { class: 't' }, x.title), h('div', { class: 'd' }, x.desc)),
      h('span', { class: 'v num' }, x.unknown ? '확인 불가' : fmt(x.total)),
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
  function viewHome() {
    const r = S.scanning ? null : S.result;
    const out = [];
    if (S.update) {
      out.push(h('div', { class: 'banner note', id: 'updateBanner' }, icon('download'),
        h('span', { class: 'grow' }, h('b', {}, `새 버전 ${S.update.version}이 나왔어요. `), '내려받기 페이지에서 새 설치 파일을 받아 덮어쓰면 돼요.'),
        h('button', { class: 'btn small', onclick: () => api.openUpdate() }, '내려받기 페이지 열기'),
        iconBtn('x', '이 버전은 그만 알리기', () => { try { localStorage.setItem('skipVersion', S.update.version); } catch { /* 다음에 또 알림 */ } S.update = null; renderMain(); })));
    }
    if (S.done && !S.scanning) out.push(doneCard());
    if (r && S.scannedAt) {
      out.push(h('div', { class: 'banner note', id: 'restored' }, icon('clock'),
        h('span', { class: 'grow num' }, h('b', {}, `${agoWord(S.scannedAt)}에 검사한 결과예요. `), '그 뒤에 생긴 파일은 들어 있지 않아요. 두 번째 검사부터는 바뀐 파일만 비교해서 더 빨라요.')));
    }

    out.push(storageBox(S.scanning ? h('div', { class: 'progress', id: 'progress' }) : null));

    if (S.error) out.push(h('div', { class: 'banner' }, icon('alert'), h('span', { class: 'grow' }, `검사 중 문제가 생겼어요: ${S.error}`), h('button', { class: 'btn small', onclick: startScan }, '다시 시도')));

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
            h('button', { class: 'btn primary big', id: 'safeBtn', 'data-quick': 'safe', onclick: selectAllSafe }, icon('wand'), '안전한 항목 모두 고르기')),
          safe.map(navCell)));
      } else {
        out.push(h('section', { class: 'box summary' }, h('div', { class: 'tier' }, h('div', { class: 'text' },
          h('div', { class: 'eyebrow safe' }, icon('shield'), '바로 정리할 것이 없어요'),
          h('p', {}, '중복 파일이나 불필요한 임시 파일을 찾지 못했어요.')))));
      }
      if (review.length) {
        out.push(h('div', { class: 'caption' }, '직접 확인하고 지우세요', h('span', { class: 'side num' }, `최대 ${fmt(p.review)}`)),
          h('div', { class: 'box' }, review.map(navCell)));
      }
      if (trash && !S.done) {
        out.push(h('div', { class: 'box' }, h('div', { class: 'cell tiled' },
          tile('trash'),
          h('div', { class: 'text' }, h('div', { class: 't' }, '휴지통'), h('div', { class: 'd' }, '이미 버린 파일들이에요. 비워야 실제로 공간이 생겨요.')),
          h('span', { class: 'v num' }, trash.unknownSize ? '' : fmt(trash.total)),
          h('button', { class: 'btn small', onclick: emptyTrash }, '비우기…'))));
      }
      if (p.gain > 0) {
        out.push(h('div', { class: 'totalrow' },
          h('span', { class: 'tl' }, '합계'),
          h('span', { class: 'tn' }, '서로 겹치는 항목이 있을 수 있어 최대치로 보여드려요'),
          h('span', { class: 'tv num' }, '최대 ', h('b', {}, fmt(p.gain)))));
      }
      if (r.summary.denied.length) {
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
    return out;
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
  async function preview(path) {
    const ok = await api.preview(path);
    if (!ok) api.reveal(path);
  }

  // ---------- 파일 종류 · 정렬 ----------
  const KIND_BY_EXT = new Map();
  for (const [kind, exts] of [
    ['이미지', 'jpg jpeg png heic heif gif webp tiff tif bmp raw svg psd ai'], ['동영상', 'mov mp4 m4v avi mkv wmv webm'],
    ['음악', 'mp3 m4a wav aiff flac aac'], ['PDF 문서', 'pdf'], ['프레젠테이션', 'ppt pptx key'],
    ['문서', 'doc docx hwp hwpx pages txt rtf md'], ['스프레드시트', 'xls xlsx numbers csv'],
    ['압축 파일', 'zip rar 7z tar gz tgz'], ['디스크 이미지', 'dmg iso'], ['설치 패키지', 'pkg mpkg xip'],
  ]) for (const e of exts.split(' ')) KIND_BY_EXT.set(e, kind);
  function kindOf(path, isDir) {
    if (isDir) return '폴더';
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    return KIND_BY_EXT.get(ext) || (ext && ext.length <= 6 ? `${ext.toUpperCase()} 파일` : '파일');
  }
  const SORT_COLS = [['name', '이름'], ['kind', '종류'], ['date', '날짜'], ['size', '크기']];
  const ko = new Intl.Collator('ko', { numeric: true, sensitivity: 'base' });
  /** 정렬 기준에 맞는 비교 함수. get(x)는 { name, kind, date, size }를 돌려준다. */
  function sorter(get) {
    const { key, dir } = S.sort;
    return (x, y) => {
      const a = get(x); const b = get(y);
      const c = key === 'name' ? ko.compare(a.name, b.name)
        : key === 'kind' ? ko.compare(a.kind, b.kind) || ko.compare(a.name, b.name)
          : key === 'date' ? a.date - b.date : a.size - b.size;
      return c * dir;
    };
  }
  function setSort(key) {
    S.sort = S.sort.key === key ? { key, dir: -S.sort.dir } : { key, dir: key === 'name' || key === 'kind' ? 1 : -1 };
    try { localStorage.setItem('sort', JSON.stringify(S.sort)); } catch { /* 저장 못 해도 괜찮음 */ }
    renderMain();
  }
  function sortBtn(key, label, cls) {
    const on = S.sort.key === key;
    return h('button', { class: `sh ${cls}${on ? ' on' : ''}`, 'aria-pressed': String(on), title: `${label} 순으로 정렬`, onclick: () => setSort(key) },
      label, on && icon('chev', S.sort.dir > 0 ? 'arrow up' : 'arrow down'));
  }
  /** 목록 위의 기준 줄: 이름 · 종류 · 날짜 · 크기. 누르면 그 순서로 정렬되고, 다시 누르면 반대로. */
  function sortHead(withThumb, nameLabel = '이름') {
    return h('div', { class: 'row head' },
      h('span', { class: 'sp check' }), withThumb && h('span', { class: 'sp thumbsp' }),
      sortBtn('name', nameLabel, 'file'), h('span', { class: 'acts' }),
      sortBtn('kind', '종류', 'kind'), sortBtn('date', '날짜', 'date'), sortBtn('size', '크기', 'size'));
  }
  /** 계층 · 갤러리처럼 칸이 좁은 보기에서 쓰는 정렬 단추 */
  function sortChips() {
    return h('div', { class: 'sortchips' }, h('span', { class: 'lbl' }, '정렬'), SORT_COLS.map(([k, l]) => sortBtn(k, l, 'chip')));
  }

  // ---------- 살펴보기 공통: 묶음(중복 묶음 · 추천 종류)과 그 안의 항목 ----------
  // 세 가지 보기(목록 · 계층 · 갤러리)가 모두 같은 자료와 같은 선택 규칙을 쓴다.
  const query = () => S.query.trim().toLowerCase();
  const matches = (p) => { const s = query(); return !s || tilde(p).toLowerCase().includes(s); };
  function sections(kind) {
    const r = S.result;
    const byItem = sorter((i) => ({ name: i.label, kind: i.kind, date: i.mtimeMs || 0, size: i.size }));
    if (kind === 'dups') {
      return r.groups
        .filter((g) => g.files.some((f) => matches(f.path))) // 묶음은 통째로 봐야 고를 수 있으므로 하나라도 맞으면 전부 보여준다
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
        .sort(sorter((x) => ({ name: x.title, kind: x.fileKind, date: x.date, size: x.total })));
    }
    return r.categories
      .map((c) => ({
        id: c.id, kind, cat: c, title: c.title, tileId: c.id, safety: c.safety, desc: c.desc, total: c.total, unknown: c.unknownSize, action: c.action,
        items: c.items.filter((i) => matches(i.path))
          .map((i) => { const s = split(i.path); return { ...i, label: i.name || s.name, sub: s.dir, name: i.name || s.name, dir: s.dir, kind: kindOf(i.path, i.isDir) }; })
          .sort(byItem),
      }))
      .filter((s) => (query() ? s.items.length > 0 : true));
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
    pickFile(it, on);
    return true;
  }
  // 고른 것 가운데 작업 폴더(저장소) 안의 파일이 몇 개인지 지우기 직전에 알려 주려고 적어 둔다
  const REPO = new Set();
  function pickFile(it, on) { if (on && it.repo) REPO.add(it.path); toggle(it.path, it.size, on); }
  // ---------- 고른 자리에서 바로 휴지통으로 ----------
  // 아래쪽 막대까지 마우스를 옮기지 않아도 되도록, 마지막으로 누른 사진 · 줄 · 버튼 바로 곁에 같은 일을 하는 버튼을 둔다.
  // QUICK은 그 자리의 이름: 체크 상자의 data-key 또는 한꺼번에 고르는 버튼의 data-quick
  let QUICK = null;
  function placeQuick() {
    if (!QUICK || S.busy || !S.selected.size) return;
    const btn = h('button', {
      class: 'btn primary small quick num', title: '선택한 항목을 모두 휴지통으로 옮겨요 (⌘ + Delete)',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); trashSelected(); }, ondblclick: (e) => e.stopPropagation(),
    }, icon('trash'), `${nf.format(S.selected.size)}개 휴지통으로`);
    const box = [...document.querySelectorAll('#main input[data-key]')].find((x) => x.dataset.key === QUICK);
    if (box) {
      const row = box.closest('.pshot, .row, .crow');
      if (!box.checked || !row) return;
      if (row.matches('.pshot')) row.append(btn); else row.insertBefore(btn, row.querySelector('.acts, .size'));
      return;
    }
    const by = [...document.querySelectorAll('#main [data-quick]')].find((x) => x.dataset.quick === QUICK);
    if (!by) return;
    if (!by.matches('.small')) btn.classList.remove('small'); // 곁에 있는 버튼과 크기를 맞춘다
    if (by.matches('.big')) btn.classList.add('big');
    by.classList.remove('primary'); // 다음에 할 일이 하나만 도드라지게 한다
    if (by.parentElement.matches('.dbtns')) by.parentElement.append(btn); else by.after(btn);
  }
  // ---------- Shift로 범위 고르기 ----------
  // 하나를 누른 뒤 Shift를 누른 채 다른 줄을 누르면, 그 사이의 줄이 모두 같은 상태가 된다 (Finder와 같은 방식).
  // 사이에 낀 "원본 추정 · 추천" 파일과 작업 폴더 파일은 실수로 고르지 않게 건너뛴다.
  // 다만 시작과 끝을 모두 작업 폴더 파일로 직접 눌렀다면, 그 파일들을 고르려는 뜻이므로 작업 폴더 파일도 함께 고른다.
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
    if (skipped) toast(`작업 폴더 안의 파일 ${nf.format(skipped)}개는 건너뛰었어요. 처음과 끝을 모두 작업 폴더 파일로 누르면 함께 골라요.`);
  }
  /** 체크 상자를 눌렀을 때: Shift를 누르고 있었으면 앞서 누른 줄부터 여기까지 처리하고 true */
  function rangePick(key, on) {
    const anchor = RANGE.anchor;
    RANGE.anchor = key;
    if (!key.startsWith('left|')) QUICK = key; // 지운 앱이 남긴 파일은 따로 고르고 따로 지운다
    if (!RANGE.shift || !anchor || anchor === key) return false;
    const keys = [...document.querySelectorAll('#main input[data-key]')].map((x) => x.dataset.key);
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
    QUICK = !on ? null : S.mode === 'gallery' ? 'detail' : `${x.s.id || x.s.kind || ''}|${x.i.path}`;
    render();
  }
  function checkbox(sec, it, on) {
    const key = rangeKey(`${sec.id || sec.kind || ''}|${it.path}`, it, (v) => toggleItem(sec, it, v, true));
    return h('input', {
      type: 'checkbox', checked: on, 'aria-label': `${it.name} 선택`, 'data-key': key,
      onclick: (e) => e.stopPropagation(),
      onchange: (e) => {
        if (rangePick(key, e.target.checked)) { toggleItem(sec, it, e.target.checked, true); render(); return; }
        if (!toggleItem(sec, it, e.target.checked)) e.target.checked = !e.target.checked; else render();
      },
    });
  }
  const keepBadge = (it, on) => (it.repo && !on ? h('span', { class: 'keep repo', title: '저장소(git)가 기억하는 작업 폴더 안의 파일이에요. 지우면 다음에 저장할 때 저장소에서도 사라질 수 있어 자동으로 고르지 않아요.' }, '작업 폴더 안 · 남김')
    : it.keep && !on && h('span', { class: 'keep' }, '원본 추정 · 남김'));
  function secHeadTools(sec, gone) {
    if (sec.group) return null;
    const picked = sec.items.filter((i) => gone(i.path));
    const all = sec.items.length > 0 && picked.length === sec.items.length;
    return h('div', { class: 'cat-tools' },
      h('label', {}, h('input', {
        type: 'checkbox', checked: all, indeterminate: picked.length > 0 && !all,
        onchange: (e) => { for (const i of sec.items) if (!(e.target.checked && i.repo)) toggle(i.path, i.size, e.target.checked); render(); },
      }), `전체 선택 (${nf.format(sec.items.length)}개)`),
      h('span', { class: 'grow' }));
  }
  function trashActions() {
    return h('div', { class: 'cat-actions' },
      h('button', { class: 'btn', onclick: emptyTrash }, icon('trash'), '휴지통 비우기…'),
      h('button', { class: 'btn plain', onclick: () => api.openTrash() }, 'Finder에서 휴지통 열기'));
  }
  function dupActions() {
    return h('div', { class: 'actions-row' },
      h('button', { class: 'btn', 'data-quick': 'dup-keep', onclick: () => { selectDuplicates('keep'); QUICK = 'dup-keep'; render(); } }, icon('wand'), '추천대로 고르기'),
      h('button', { class: 'btn plain', 'data-quick': 'dup-newest', onclick: () => { selectDuplicates('newest'); QUICK = 'dup-newest'; render(); } }, '최근 것만 남기기'),
      h('button', { class: 'btn plain', onclick: clearDupSelection }, '선택 해제'));
  }

  // ---------- 보기 1: 목록 ----------
  function viewList(secs, kind) {
    const gone = goneFn();
    const out = [];
    if (kind === 'dups') {
      out.push(h('div', { class: 'leadrow' }, h('p', { class: 'lead' }, '내용이 한 글자도 다르지 않은 파일끼리 묶었어요. 어디에 있는 파일을 지울지 고르세요. 묶음마다 하나는 꼭 남아요.'), dupActions()),
        h('div', { class: 'headbar' }, sortHead(false)));
      for (const sec of secs.slice(0, S.dupShown)) {
        const picked = sec.items.filter((f) => gone(f.path)).length;
        out.push(h('section', { class: 'box group' },
          h('div', { class: 'group-head' },
            thumb(sec.thumbPath, false, 'lg'),
            h('div', { class: 'text' }, h('div', { class: 'title' }, sec.title), h('div', { class: 'sub num' }, sec.sub)),
            h('span', { class: 'save num' + (picked ? ' on' : ''), title: sec.total ? null : '맥은 파일을 복사할 때 내용을 새로 쓰지 않고 원본과 공간을 나눠 써요. 그런 사본은 지워도 공간이 늘지 않아요.' },
              picked ? `${fmt(picked * sec.group.size)} 선택됨` : sec.total ? `${fmt(sec.total)} 절약 가능` : '원본과 공간을 나눠 써요 · 지워도 공간은 그대로')),
          sec.items.map((it) => fileRow(sec, it, gone(it.path), false))));
      }
      if (secs.length <= S.dupShown && S.result.summary.dupHidden > 0 && !query()) {
        out.push(h('p', { class: 'foot num' }, `용량을 많이 차지하는 묶음부터 보여드렸어요. 나머지 ${nf.format(S.result.summary.dupHidden)}개 묶음은 여기를 정리하고 다시 검사하면 나타나요.`));
      }
      if (secs.length > S.dupShown) {
        out.push(h('div', { class: 'more' }, h('button', { class: 'btn', onclick: () => { S.dupShown += 60; renderMain(); } }, `묶음 ${nf.format(secs.length - S.dupShown)}개 더 보기`)));
      }
      return out;
    }
    out.push(h('p', { class: 'lead' }, '지워도 괜찮은 것부터 순서대로 보여드려요. 줄을 두 번 누르면 내용을 미리 볼 수 있어요.'));
    for (const sec of secs) {
      const open = S.openCats.has(sec.id) || !!query();
      const picked = sec.items.filter((i) => gone(i.path));
      const card = h('section', { class: 'box cat' + (open ? ' open' : '') },
        h('button', { class: 'cell tiled cat-head', 'aria-expanded': String(open), onclick: () => { S.openCats.has(sec.id) ? S.openCats.delete(sec.id) : S.openCats.add(sec.id); renderMain(); } },
          tile(sec.tileId),
          h('div', { class: 'text' },
            h('div', { class: 't' }, sec.title, h('span', { class: 'tag ' + sec.safety }, sec.safety === 'safe' ? '지워도 안전' : '확인 후 삭제')),
            h('div', { class: 'd' }, sec.desc)),
          h('span', { class: 'v num' }, sec.unknown ? '확인 불가' : picked.length ? `${fmt(picked.reduce((n, i) => n + i.size, 0))} / ${fmt(sec.total)}` : fmt(sec.total)),
          icon('chev', 'chev')));
      if (open) {
        const body = h('div', { class: 'cat-body' });
        if (sec.action === 'emptyTrash') body.append(trashActions());
        else {
          body.append(secHeadTools(sec, gone), sortHead(true));
          const shown = S.catShown[sec.id] || 30;
          for (const it of sec.items.slice(0, shown)) body.append(fileRow(sec, it, gone(it.path), true));
          if (sec.items.length > shown) {
            body.append(h('div', { class: 'cat-more' }, h('button', { class: 'btn small', onclick: () => { S.catShown[sec.id] = shown + 100; renderMain(); } }, `${nf.format(sec.items.length - shown)}개 더 보기`)));
          }
        }
        card.append(body);
      }
      out.push(card);
    }
    return out;
  }
  /** 이름 칸. 중복 묶음에서는 경로를 한 줄로 쓰고 서로 다른 부분(마지막 폴더)만 진하게 한다. */
  function nameCell(sec, it) {
    if (!sec.group) return h('div', { class: 'file' }, h('div', { class: 'name', title: it.path }, it.label), h('div', { class: 'dir' }, it.sub));
    return h('div', { class: 'file one' },
      h('span', { class: 'name', title: it.path }, h('span', { class: 'pre' }, it.pre), it.leaf),
      h('span', { class: 'chip' }, it.sub));
  }
  function fileRow(sec, it, on, showThumb) {
    return h('label', { class: 'row' + (on ? ' picked' : ''), ondblclick: (e) => { e.preventDefault(); preview(it.path); } },
      checkbox(sec, it, on),
      showThumb && thumb(it.path, it.isDir),
      nameCell(sec, it),
      keepBadge(it, on),
      h('span', { class: 'acts' }, !it.isDir && iconBtn('eye', '미리보기', () => preview(it.path)), iconBtn('finder', 'Finder에서 보기', () => api.reveal(it.path))),
      h('span', { class: 'kind' }, it.kind),
      h('span', { class: 'date num' }, fmtDate(it.mtimeMs)),
      h('span', { class: 'size num' }, fmt(it.size)));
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
      h('div', { class: 'stage', ondblclick: () => preview(it.path) }, thumb(it.path, it.isDir, 'xl', 512)),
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
          h('button', { class: 'btn' + (on ? '' : ' primary'), 'data-quick': 'detail', onclick: () => { if (toggleItem(sec, it, !on)) { QUICK = on ? null : 'detail'; render(); } } }, icon(on ? 'x' : 'check'), on ? '선택 해제' : '지울 항목으로 고르기'),
          !it.isDir && iconBtn('eye', '미리보기', () => preview(it.path)),
          iconBtn('finder', 'Finder에서 보기', () => api.reveal(it.path)))));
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
          h('div', { class: 'text' }, h('div', { class: 'name' }, s.title), h('div', { class: 'dir num' }, n ? `${nf.format(n)}개 선택됨` : s.unknown ? '확인 불가' : fmt(s.total))),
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
      }
    }
    return [h('div', { class: 'toolsrow' }, sortChips(), h('span', { class: 'grow' }), kind === 'dups' && dupActions()),
      h('div', { class: 'browser columns' }, col1, col2, h('div', { class: 'col wide', 'data-scroll': 'c3' }, detail(sec, it, it ? gone(it.path) : false, false)))];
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
        onclick: (e) => (e.shiftKey ? rangeTo(kind, flat, here.i, x) : pick(kind, x.s.id, x.i.path)), ondblclick: () => preview(x.i.path),
      }, thumb(x.i.path, x.i.isDir, 'md', 144), on && h('span', { class: 'tick' }, icon('check'))));
    }
    return [h('div', { class: 'toolsrow' }, sortChips(), h('span', { class: 'grow' }), kind === 'dups' && dupActions()),
      h('div', { class: 'browser gallery' },
        here ? detail(here.s, here.i, gone(here.i.path), true) : detail(null, null, false, true),
        h('div', { class: 'strip-wrap' }, h('span', { class: 'count num' }, flat.length ? `${nf.format(at + 1)} / ${nf.format(flat.length)}` : ''), strip))];
  }

  // ---------- 중복 파일 · 정리 추천 화면 ----------
  function viewBrowse(kind) {
    if (S.scanning || S.restoring) return [emptyState('search', S.scanning ? '검사하는 중이에요' : '지난 검사 결과를 불러오고 있어요', '끝나면 여기에 결과가 나타나요.')];
    if (!S.result) {
      return [kind === 'dups'
        ? emptyState('copy', '아직 검사하지 않았어요', '검사를 하면 내용이 완전히 같은 파일을 찾아드려요.', true)
        : emptyState('spark', '아직 검사하지 않았어요', '검사를 하면 지워도 되는 파일을 추천해 드려요.', true)];
    }
    const total = kind === 'dups' ? S.result.groups.length : S.result.categories.length;
    if (!total) return [emptyState('done', kind === 'dups' ? '중복된 파일이 없어요' : '추천할 항목이 없어요', kind === 'dups' ? '똑같은 파일을 찾지 못했어요.' : '정리할 만한 파일을 찾지 못했어요.')];
    const secs = sections(kind);
    if (!secs.length) {
      return [h('div', { class: 'empty' }, h('div', { class: 'orb' }, icon('search')), h('h2', {}, '찾는 항목이 없어요'),
        h('p', {}, `"${S.query.trim()}"에 맞는 이름이나 폴더가 없어요.`),
        h('button', { class: 'btn', onclick: () => setQuery('') }, '검색 지우기'))];
    }
    return S.mode === 'columns' ? viewColumns(secs, kind) : S.mode === 'gallery' ? viewGallery(secs, kind) : viewList(secs, kind);
  }
  const browsing = () => (S.view === 'dups' || S.view === 'reco' || S.view === 'types' || (S.view === 'photos' && P.state === 'done' && P.groups.length > 0)) && !!S.result && !S.scanning;

  // ---------- 검색 · 보기 방식 ----------
  function setQuery(v) {
    S.query = v;
    if ($('searchInput').value !== v) $('searchInput').value = v;
    $('searchBox').classList.toggle('has-text', !!v);
    P.shown = 20;
    renderMain();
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
  function setupTools() {
    $('searchBtn').append(icon('search'));
    $('searchClear').append(icon('x'));
    $('searchBtn').addEventListener('click', () => openSearch(!S.searchOpen || !S.query ? !S.searchOpen : true));
    $('searchClear').addEventListener('click', () => { setQuery(''); $('searchInput').focus(); });
    // 한글은 조합이 끝난 뒤에 반영해야 글자가 깨지지 않는다
    let composing = false;
    const input = $('searchInput');
    input.addEventListener('compositionstart', () => { composing = true; });
    input.addEventListener('compositionend', () => { composing = false; setQuery(input.value); });
    input.addEventListener('input', () => { if (!composing) setQuery(input.value); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); openSearch(false); } });
    $('viewSeg').replaceChildren(...[['list', '목록', 'list'], ['columns', '계층', 'columns'], ['gallery', '갤러리', 'gallery']].map(([m, label, ic]) =>
      h('button', { 'data-mode': m, title: `${label}으로 보기`, 'aria-label': `${label}으로 보기`, onclick: () => setMode(m) }, icon(ic))));
  }
  function renderTools() {
    $('tbTools').hidden = !browsing();
    $('viewSeg').hidden = S.view === 'types' || S.view === 'photos'; // 보기가 한 가지뿐인 탭 (검색은 쓸 수 있다)
    for (const b of $('viewSeg').children) b.setAttribute('aria-pressed', String(b.dataset.mode === S.mode));
  }
  // 계층 · 갤러리에서의 키보드: 화살표로 이동, 스페이스로 미리보기, 리턴으로 고르기
  document.addEventListener('keydown', (e) => {
    if (!browsing() || S.mode === 'list' || !NAV || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.closest('input, textarea, .modal')) return;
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
    const unusedCount = A.apps.filter((a) => a.unused).length;
    const checking = A.apps.filter((a) => a.pending).length;
    // 아직 확인 중인 앱은 '안 쓰는 앱' 목록에도 일단 보여준다 (확인되면 쓰는 앱은 빠진다)
    const list = (A.filter === 'unused' ? A.apps.filter((a) => a.unused || a.pending) : [...A.apps])
      .sort(A.sort === 'size' ? (x, y) => (y.size || 0) - (x.size || 0) : (x, y) => (x.lastUsed || 0) - (y.lastUsed || 0));
    out.push(h('div', { class: 'caption' }, '설치된 앱', checking ? h('span', { class: 'side num' }, `사용 기록과 용량 확인 중 · ${nf.format(checking)}개 남음`) : null));
    const box = h('div', { class: 'box applist' },
      h('div', { class: 'cat-tools' },
        h('div', { class: 'seg' }, [['unused', `안 쓰는 앱 ${nf.format(unusedCount)}`], ['all', `전체 ${nf.format(A.apps.length)}`]].map(([v, l]) =>
          h('button', { 'aria-pressed': String(A.filter === v), onclick: () => { A.filter = v; renderMain(); } }, l))),
        h('span', { class: 'grow' }),
        h('div', { class: 'seg' }, [['old', '오래 안 쓴 순서'], ['size', '큰 순서']].map(([v, l]) =>
          h('button', { 'aria-pressed': String(A.sort === v), onclick: () => { A.sort = v; renderMain(); } }, l)))));
    if (!list.length) {
      box.append(h('div', { class: 'cell' }, h('div', { class: 'text' },
        h('div', { class: 't' }, A.filter === 'unused' ? '오래 안 쓴 앱이 없어요' : '앱을 찾지 못했어요'),
        h('div', { class: 'd wrap' }, A.filter === 'unused' ? '설치된 앱을 모두 최근 6개월 안에 사용했어요.' : '응용 프로그램 폴더에서 지울 수 있는 앱을 찾지 못했어요.'))));
    }
    for (const a of list.slice(0, 200)) {
      box.append(h('div', { class: 'cell tiled', ondblclick: () => api.reveal(a.path) },
        thumb(a.path, true, 'appicon', 128),
        h('div', { class: 'text' },
          h('div', { class: 't' }, a.name, a.pending ? h('span', { class: 'chipq' }, '확인 중') : a.unused && h('span', { class: 'tag review' }, a.lastUsed == null ? '사용 기록 없음' : '6개월 넘게 안 씀')),
          h('div', { class: 'd' }, a.lastUsed == null ? tilde(a.path) : `${agoText(a.lastUsed)} · 마지막 ${fmtDate(a.lastUsed)}`,
            a.related.length ? ` · 관련 파일 ${a.related.length}개` : '')),
        h('span', { class: 'v num two' }, h('b', {}, a.size != null ? fmt(a.size) : '…'), a.relatedSize ? h('span', {}, `+ ${fmt(a.relatedSize)}`) : null),
        iconBtn('finder', 'Finder에서 보기', () => api.reveal(a.path)),
        h('button', { class: 'btn small', disabled: !!A.busy, onclick: () => removeApp(a) }, A.busy === a.path ? '옮기는 중…' : '삭제…')));
    }
    out.push(box, h('p', { class: 'foot' }, '맥이 사용 기록을 남기지 않은 앱은 "사용 기록 없음"으로 나와요. 실제로는 쓰는 앱일 수 있으니 이름을 보고 판단하세요. 실행 중인 앱은 지우지 않아요.'));

    // 2) 지운 앱이 남긴 파일
    const pickedSize = A.left ? A.left.filter((l) => A.picked.has(l.path)).reduce((n, l) => n + l.size, 0) : 0;
    out.push(h('div', { class: 'caption' }, '지운 앱이 남긴 파일',
      A.left && A.left.length ? h('span', { class: 'side num' }, `${nf.format(A.left.length)}개 · ${fmt(A.left.reduce((n, l) => n + l.size, 0))}`) : null));
    if (!A.left) out.push(h('div', { class: 'box' }, [0, 1].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i')))));
    else if (!A.left.length) {
      out.push(h('div', { class: 'box' }, h('div', { class: 'cell' }, h('div', { class: 'text' },
        h('div', { class: 't' }, '남은 파일을 찾지 못했어요'),
        h('div', { class: 'd wrap' }, '확실히 주인이 없는 파일만 찾기 때문에, 애매한 것은 일부러 건너뛰어요.')))));
    } else {
      const all = A.picked.size === A.left.length;
      out.push(h('div', { class: 'box leftovers' },
        h('div', { class: 'cat-tools' },
          h('label', {}, h('input', {
            type: 'checkbox', checked: all, indeterminate: A.picked.size > 0 && !all,
            onchange: (e) => { A.picked = new Set(e.target.checked ? A.left.map((l) => l.path) : []); renderMain(); },
          }), `전체 선택 (${nf.format(A.left.length)}개)`),
          h('span', { class: 'grow' }),
          h('button', { class: 'btn small' + (A.picked.size ? ' primary' : ''), id: 'leftBtn', disabled: !A.picked.size || !!A.busy, onclick: removeLeftovers },
            icon('trash'), A.busy === 'left' ? '옮기는 중…' : A.picked.size ? `${nf.format(A.picked.size)}개 · ${fmt(pickedSize)} 휴지통으로` : '휴지통으로')),
        A.left.slice(0, 300).map((l) => {
          const on = A.picked.has(l.path);
          return h('label', { class: 'row' + (on ? ' picked' : '') },
            h('input', { type: 'checkbox', checked: on, 'aria-label': `${l.id} 선택`,
              'data-key': rangeKey(`left|${l.path}`, l, (v) => { if (v) A.picked.add(l.path); else A.picked.delete(l.path); }),
              onchange: (e) => { const v = e.target.checked; rangePick(`left|${l.path}`, v); if (v) A.picked.add(l.path); else A.picked.delete(l.path); renderMain(); } }),
            h('span', { class: 'thumb' }, icon('ghost')),
            h('div', { class: 'file' }, h('div', { class: 'name', title: l.path }, l.id), h('div', { class: 'dir' }, split(l.path).dir)),
            h('span', { class: 'acts' }, iconBtn('finder', 'Finder에서 보기', () => api.reveal(l.path))),
            h('span', { class: 'kind' }, l.where),
            h('span', { class: 'size num' }, fmt(l.size)));
        })));
      out.push(h('p', { class: 'foot' }, '이름이 "com.만든곳.앱" 꼴이고, 같은 곳에서 만든 앱이 하나도 설치돼 있지 않은 것만 보여줘요. 다시 설치할 계획이 있는 앱의 설정이라면 남겨 두세요.'));
    }
    return out;
  }

  // ---------- 파일 종류: 확장자로 찾아서 고르기 ----------
  const T = { exts: new Set(), key: null, items: [], total: 0, totalSize: 0, limit: 100, loading: false };
  function typeKey() { return JSON.stringify([[...T.exts].sort(), S.sort, query(), T.limit]); }
  async function loadTypes() {
    const key = typeKey();
    if (T.loading || T.key === key) return;
    T.loading = true;
    try {
      const res = T.exts.size ? await api.typesList({ exts: [...T.exts], sort: S.sort, query: query(), limit: T.limit }) : { items: [], total: 0, totalSize: 0 };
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
  // 지금 조건에 맞는 파일을 (화면에 다 보이지 않아도) 전부 고르거나 해제한다
  async function selectAllTyped(on) {
    const all = await api.typesAll({ exts: [...T.exts], query: query() }).catch(() => []);
    let skipped = 0;
    for (const [p, size, repo] of all) { if (on && repo) skipped++; else toggle(p, size, on); }
    render();
    if (skipped) toast(`작업 폴더(저장소) 안의 파일 ${nf.format(skipped)}개는 고르지 않았어요. 필요하면 하나씩 눌러 고르세요.`);
  }
  function viewTypes() {
    T.panes = false;
    if (S.scanning || S.restoring) return [emptyState('search', S.scanning ? '검사하는 중이에요' : '지난 검사 결과를 불러오고 있어요', '끝나면 여기에 결과가 나타나요.')];
    if (!S.result) return [emptyState('types', '아직 검사하지 않았어요', '검사를 하면 확장자별로 파일을 찾아 드려요. 예: ai, psd, mov, zip', true)];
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
    if (!T.exts.size) {
      list.append(h('div', { class: 'empty small' }, h('div', { class: 'orb' }, icon('types')),
        h('h2', {}, '찾을 확장자를 골라 주세요'),
        h('p', {}, '왼쪽에서 확장자를 누르면 그 파일만 모아서 보여드려요. 여러 개를 함께 골라도 돼요.')));
    } else {
      loadTypes();
      const fresh = T.key === typeKey();
      const picked = T.items.filter((i) => S.selected.has(i.path)).length;
      list.append(
        h('div', { class: 'tl-head' },
          h('div', { class: 'tl-title', title: [...T.exts].sort().map((e) => `.${e}`).join(' ') }, [...T.exts].sort().map((e) => `.${e}`).join('  ')),
          h('span', { class: 'tl-sum num' }, fresh ? `${nf.format(T.total)}개 · ${fmt(T.totalSize)}` : '찾는 중이에요')),
        h('div', { class: 'cat-tools' },
          h('button', { class: 'btn small', id: 'typeAll', 'data-quick': 'types', disabled: !T.total, onclick: () => { QUICK = 'types'; selectAllTyped(true); } }, icon('check'), `${nf.format(T.total)}개 모두 고르기`),
          h('button', { class: 'btn small plain', onclick: () => selectAllTyped(false) }, '선택 해제'),
          h('span', { class: 'grow' }),
          picked ? h('span', { class: 'num' }, `이 화면에서 ${nf.format(picked)}개 선택됨`) : null),
        sortHead(true));
      const sec = { kind: 'types' };
      for (const f of T.items) {
        const s = split(f.path);
        list.append(fileRow(sec, { ...f, label: s.name, sub: s.dir, name: s.name, dir: s.dir, kind: kindOf(f.path, false) }, S.selected.has(f.path), true));
      }
      if (!T.items.length && fresh) list.append(h('div', { class: 'cell' }, h('div', { class: 'text' }, h('div', { class: 't' }, '조건에 맞는 파일이 없어요'))));
      if (T.total > T.items.length) {
        list.append(h('div', { class: 'cat-more' }, h('button', { class: 'btn small', onclick: () => { T.limit += 200; renderMain(); } }, `${nf.format(T.total - T.items.length)}개 더 보기`)));
      }
      list.append(h('p', { class: 'foot inpane' }, '줄을 두 번 누르면 내용을 미리 볼 수 있어요. 똑같은 파일이 여러 개면, 실수로 전부 지우지 않도록 하나는 남겨 둬요.'));
    }
    return [h('div', { class: 'browser types' }, picker, list)];
  }

  // ---------- 비슷한 사진 ----------
  // 똑같지는 않지만 거의 같은 사진(이어서 찍은 것, 크기만 줄인 것 등)을 나란히 보여준다.
  // 어느 것이 나은지는 사람만 알 수 있으므로, 전체를 한꺼번에 고르는 버튼은 일부러 두지 않는다.
  const P = { state: 'idle', level: 'same', count: null, groups: [], frames: 0, looked: 0, prog: null, shown: 20 };
  // 묶음이 수만 개여도 볼 것부터 볼 수 있도록: 순서, 검색, 직접 골라야 하는 작업 폴더 묶음 숨기기
  const PHOTO_SORTS = {
    size: ['크기 큰 순', '지우면 공간이 많이 늘어나는 묶음부터', (g) => g.files.reduce((n, f) => n + (f.path === g.keep ? 0 : f.size), 0)],
    new: ['최신순', '가장 최근 사진이 들어 있는 묶음부터', (g) => Math.max(...g.files.map((f) => f.mtimeMs || 0))],
    old: ['오래된 순', '가장 오래된 사진이 들어 있는 묶음부터', (g) => -Math.min(...g.files.map((f) => f.mtimeMs || Infinity))],
    count: ['장수 많은 순', '비슷한 사진이 많은 묶음부터', (g) => g.files.length],
  };
  P.sort = 'size'; P.hideRepo = false; P.cache = null;
  try {
    const v = localStorage.getItem('photoSort'); if (PHOTO_SORTS[v]) P.sort = v;
    P.hideRepo = localStorage.getItem('photoHideRepo') === '1';
  } catch { /* 기본값 사용 */ }
  const onlyRepo = (g) => g.files.every((f) => f.repo || f.path === g.keep); // 한꺼번에 고를 수 있는 사진이 없는 묶음
  function photoList() {
    const key = `${P.sort}|${P.hideRepo}|${query()}`;
    if (P.cache && P.cache.key === key && P.cache.from === P.groups) return P.cache.list;
    const [, , val] = PHOTO_SORTS[P.sort];
    const list = P.groups
      .filter((g) => !(P.hideRepo && onlyRepo(g)) && g.files.some((f) => matches(f.path)))
      .map((g) => ({ g, v: val(g), size: PHOTO_SORTS.size[2](g) }))
      .sort((a, b) => b.v - a.v || b.size - a.size)
      .map((x) => x.g);
    P.cache = { key, from: P.groups, list };
    return list;
  }
  function setPhotoView(set) {
    Object.assign(P, set, { shown: 20 });
    try { localStorage.setItem('photoSort', P.sort); localStorage.setItem('photoHideRepo', P.hideRepo ? '1' : '0'); } catch { /* 저장 못 해도 괜찮음 */ }
    renderMain();
    $('main').scrollTop = 0;
  }
  function photoTools() {
    return h('div', { class: 'toolsrow photo-tools' },
      h('div', { class: 'sortchips', role: 'group', 'aria-label': '정렬' }, h('span', { class: 'lbl' }, '정렬'),
        Object.entries(PHOTO_SORTS).map(([k, [label, hint]]) => h('button', {
          class: 'sh chip' + (P.sort === k ? ' on' : ''), 'data-sort': k, 'aria-pressed': String(P.sort === k), title: hint, onclick: () => setPhotoView({ sort: k }),
        }, label))),
      h('span', { class: 'grow' }),
      P.groups.some(onlyRepo) && h('button', {
        class: 'sh chip' + (P.hideRepo ? ' on' : ''), id: 'photoHideRepo', 'aria-pressed': String(P.hideRepo),
        title: '저장소 작업 폴더의 사진뿐이라 직접 골라야 하는 묶음을 목록에서 감춰요', onclick: () => setPhotoView({ hideRepo: !P.hideRepo }),
      }, P.hideRepo && icon('check'), '작업 폴더 묶음 숨기기'));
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
    renderMain(); renderBar();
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
    return h('label', { class: 'pcard' + (on ? ' picked' : ''), ondblclick: (e) => { e.preventDefault(); preview(f.path); } },
      h('div', { class: 'pshot' }, thumb(f.path, false, 'ph', 360),
        h('input', { type: 'checkbox', checked: on, 'aria-label': `${s.name} 선택`, 'data-key': key, onchange: flip }),
        h('span', { class: 'pacts' }, iconBtn('eye', '미리보기', () => preview(f.path)), iconBtn('finder', 'Finder에서 보기', () => api.reveal(f.path)))),
      h('div', { class: 'pmeta' },
        h('div', { class: 'name', title: f.path }, s.name),
        h('div', { class: 'd num' }, [f.w ? `${nf.format(f.w)}×${nf.format(f.h)}` : null, fmt(f.size), fmtDate(f.mtimeMs)].filter(Boolean).join(' · ')),
        h('div', { class: 'd', title: s.dir }, s.dir),
        !on && f.repo ? h('span', { class: 'keep repo' }, '작업 폴더 안 · 남김') : !on && f.path === g.keep ? h('span', { class: 'keep' }, '추천 · 남김') : null));
  }
  function viewPhotos() {
    if (S.scanning || S.restoring) return [emptyState('search', S.scanning ? '검사하는 중이에요' : '지난 검사 결과를 불러오고 있어요', '끝나면 여기에서 사진을 비교할 수 있어요.')];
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

    const seg = h('div', { class: 'seg', role: 'group', 'aria-label': '얼마나 비슷한 것까지' }, [['same', '거의 똑같은 것만'], ['near', '비슷한 것까지']].map(([v, l]) =>
      h('button', { 'aria-pressed': String(P.level === v), 'data-level': v, onclick: () => setPhotoLevel(v) }, l)));
    const out = [h('div', { class: 'leadrow' }, h('p', { class: 'lead' }, '똑같은 파일은 아니지만 거의 같아 보이는 사진이에요. 두 번 누르면 크게 보이고, Shift를 누른 채 누르면 그 사이가 한꺼번에 선택돼요.'), h('div', { class: 'actions-row' }, seg))];
    const frames = P.frames > 0 && h('p', { class: 'foot num' }, `서른 장 넘게 이어지는 그림 ${nf.format(P.frames)}장은 영상 프레임 같은 연속 이미지로 보여서 뺐어요.`);
    if (!P.groups.length) {
      return [...out, emptyState('done', '비슷한 사진이 없어요', P.level === 'same' ? '"비슷한 것까지"를 누르면 조금 더 다른 사진도 찾아봐요.' : `사진 ${nf.format(P.looked)}장을 비교했어요.`), frames];
    }
    const list = photoList();
    out.push(photoTools());
    if (!list.length) {
      out.push(h('div', { class: 'empty' }, h('div', { class: 'orb' }, icon('search')), h('h2', {}, '보여줄 묶음이 없어요'),
        h('p', {}, query() ? `"${S.query.trim()}"에 맞는 이름이나 폴더가 없어요.` : '남은 묶음은 모두 작업 폴더 사진이에요.'),
        h('button', { class: 'btn', onclick: () => { if (query()) setQuery(''); else setPhotoView({ hideRepo: false }); } }, query() ? '검색 지우기' : '작업 폴더 묶음 보기')));
      return out;
    }
    for (const g of list.slice(0, P.shown)) {
      const picked = g.files.filter((f) => S.selected.has(f.path));
      const rest = g.files.filter((f) => f.path !== g.keep && !f.repo);
      const inRepo = g.files.filter((f) => f.path !== g.keep && f.repo).length; // 작업 폴더 안이라 한꺼번에 고르지 않는 사진
      const saves = fmt((rest.length ? rest : g.files.filter((f) => f.path !== g.keep)).reduce((n, f) => n + f.size, 0));
      const done = rest.length > 0 && rest.every((f) => S.selected.has(f.path)) && !S.selected.has(g.keep);
      out.push(h('section', { class: 'box pgroup' },
        h('div', { class: 'group-head' },
          h('div', { class: 'text' }, h('div', { class: 'title num' }, `비슷한 사진 ${nf.format(g.files.length)}장`),
            h('div', { class: 'sub num' }, picked.length === g.files.length ? h('span', { class: 'warnt' }, '이 묶음의 사진이 모두 지워져요')
              : picked.length ? `${nf.format(picked.length)}장 · ${fmt(picked.reduce((n, f) => n + f.size, 0))} 선택됨`
                : rest.length && inRepo ? `작업 폴더 밖 ${nf.format(rest.length)}장을 지우면 ${saves} 절약` : `한 장만 남기면 ${saves} 절약`)),
          // 버튼이 없는 까닭을 버튼 자리에서 바로 알 수 있게 한다
          !rest.length ? h('span', { class: 'save', title: '저장소 작업 폴더의 파일은 실수로 지우지 않도록 자동으로 고르지 않아요. 지우려면 사진을 직접 눌러 주세요. Shift를 누른 채 누르면 그 사이가 함께 선택돼요.' }, '작업 폴더 사진 · 직접 골라 주세요')
            : h('button', { class: 'btn small', 'data-quick': `photos|${g.keep}`, onclick: () => {
            QUICK = done ? null : `photos|${g.keep}`;
            for (const f of g.files) toggle(f.path, f.size, !done && f.path !== g.keep && !f.repo);
            render();
          } }, done ? '선택 해제' : inRepo ? '작업 폴더 밖 사진만 고르기' : '추천 한 장만 남기기')),
        h('div', { class: 'pgrid' }, g.files.map((f) => photoCard(g, f, S.selected.has(f.path))))));
    }
    if (list.length > P.shown) out.push(h('div', { class: 'more' }, h('button', { class: 'btn', onclick: () => { P.shown += 40; renderMain(); } }, `묶음 ${nf.format(list.length - P.shown)}개 더 보기`)));
    out.push(frames, h('p', { class: 'foot' }, limits));
    return out;
  }

  // ---------- 새 버전 확인 ----------
  async function checkUpdate(manual) {
    const r = await api.checkUpdate().catch(() => ({ state: 'unknown' }));
    if (r.state === 'new') {
      let skip = null;
      try { skip = localStorage.getItem('skipVersion'); } catch { /* 없음 */ }
      if (!manual && skip === r.version) return;
      S.update = r;
      if (S.view === 'home') renderMain();
    }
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
    const top = main.scrollTop;
    const scrolls = {};
    for (const el of main.querySelectorAll('[data-scroll]')) scrolls[el.dataset.scroll] = [el.scrollTop, el.scrollLeft];
    NAV = null;
    const kids = S.view === 'home' ? viewHome() : S.view === 'opt' ? viewOptimize() : S.view === 'apps' ? viewApps() : S.view === 'types' ? viewTypes() : S.view === 'photos' ? viewPhotos() : viewBrowse(S.view);
    watchOptimize();
    // 계층 · 갤러리 보기와 파일 종류 탭은 칸마다 따로 스크롤한다
    const fill = (browsing() && S.view !== 'types' && S.view !== 'photos' && S.mode !== 'list' && !!NAV) || (S.view === 'types' && !!T.panes); // 계층 · 갤러리는 칸마다 따로 스크롤한다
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
    placeQuick();
    renderToolbar();
    renderProgress();
  }
  if (api.onTrashProgress) api.onTrashProgress((p) => { if (S.busy) { S.moving = p; renderBar(); } });
  function renderBar() {
    const bar = $('actionbar');
    const n = S.selected.size;
    bar.hidden = n === 0;
    if (!n) return;
    const gain = selGain();
    bar.replaceChildren(
      h('div', { class: 'info num' }, h('b', {}, `${nf.format(n)}개 선택`), h('span', {}, gain.shared ? `실제 확보 약 ${fmt(gain.real)}` : fmt(gain.real))),
      h('button', { class: 'btn plain', disabled: S.busy, onclick: () => { S.selected.clear(); render(); } }, '선택 해제'),
      h('button', { class: 'btn primary', id: 'trashBtn', disabled: S.busy, onclick: trashSelected }, icon('trash'), S.busy ? (S.moving && S.moving.total > 20 ? `옮기는 중 ${nf.format(S.moving.done)} / ${nf.format(S.moving.total)}` : '옮기는 중…') : '휴지통으로 이동'));
  }
  function render() { renderSide(); renderMain(); renderBar(); }

  // ---------- 시작 ----------
  // 맥에서 사용자가 고른 강조색을 그대로 따른다
  function applyAccent(hex) {
    if (hex) document.documentElement.style.setProperty('--accent', hex);
  }
  if (api.platform !== 'darwin') document.documentElement.classList.add('opaque');
  if (api.accent) api.accent().then(applyAccent).catch(() => {});
  if (api.onAccent) api.onAccent(applyAccent);
  if (api.onMenuScan) api.onMenuScan(startScan);
  if (api.onMenuTrash) api.onMenuTrash(trashSelected);
  if (api.onMenuUpdate) api.onMenuUpdate(() => checkUpdate(true));
  if (api.onMenuFind) api.onMenuFind(() => { if (browsing()) openSearch(true); });
  try { const v = JSON.parse(localStorage.getItem('sort')); if (v && SORT_COLS.some(([k]) => k === v.key)) S.sort = { key: v.key, dir: v.dir > 0 ? 1 : -1 }; } catch { /* 기본값 사용 */ }
  try { const m = localStorage.getItem('mode'); if (['list', 'columns', 'gallery'].includes(m)) S.mode = m; } catch { /* 기본값 사용 */ }
  setupTools();
  refreshDisk();
  restoreScan();
  checkUpdate(false);
})();
