'use strict';
/* 전체 지도: 이 맥의 디스크를 무엇이 차지하는지 끝까지 보여준다. 눌러서 안으로 들어간다.
   크기만 보여주는 화면이다. 지우기는 폴더 화면 · 앱 탭 · 정리 추천에서 하고, 무엇을 지울 수 있는지도 그쪽 규칙이 정한다. */
window.MAPVIEW = (X) => {
  const { h, icon, fmt, nf, api, S, toast, thumb, iconBtn, sortMenu, menuBtn, pickBtn, squarify, ko, modal } = X;
  const TREE = window.MAPTREE; const WAYS = window.WAYS;
  const M = { data: null, loaded: false, run: false, prog: null, trail: [], sort: 'size', shown: 60, cmp: null, error: null, spotsAll: false, waysAll: false };
  try { const v = localStorage.getItem('mapSort'); if (v) M.sort = v; } catch { /* 기본값 사용 */ }

  // 종류: [이름, 아이콘, 색, 무엇인지, 어떻게 줄이는지, 바로 가기]
  const KIND = {
    files: ['내 파일', 'folder', 'var(--accent)', '문서 · 다운로드 · 동영상처럼 직접 만들거나 받은 파일', '안 쓰는 큰 폴더부터 들어가 보세요. 폴더 열어 보기를 누르면 그 자리에서 지우거나 외장 디스크로 옮길 수 있어요.'],
    photos: ['사진 · 영상 보관함', 'image', 'var(--purple)', '사진 앱, 음악 앱, iMovie가 쓰는 보관함', '보관함은 말끔이 건드리지 않아요. 사진 앱에서 지우거나, 사진 앱 설정의 iCloud에서 "Mac 저장 공간 최적화"를 켜면 줄어들어요.'],
    apps: ['앱', 'apps', 'var(--teal)', '응용 프로그램 폴더에 설치한 앱', '앱은 앱 탭에서 지우세요. 앱이 남기는 파일까지 함께 치워요.', ['앱 탭 열기', () => X.go('apps')]],
    appdata: ['앱이 저장한 자료', 'box', 'var(--indigo)', '앱마다 쌓아 둔 대화, 내려받은 자료, 임시 파일', '직접 지우면 앱이 고장 날 수 있어요. 그 앱의 설정에서 지우는 것이 가장 안전하고, 임시 파일은 정리 추천에서 지울 수 있어요.', ['정리 추천 열기', () => X.go('reco')]],
    cloud: ['클라우드 파일', 'cloud', 'var(--teal)', 'iCloud Drive 등에서 이 맥에 내려받아 둔 파일', 'Finder에서 오른쪽 클릭해 "다운로드 항목 제거"를 누르면, 클라우드에는 그대로 두고 맥에서만 비워져요.'],
    dev: ['개발 도구', 'wrench', 'var(--orange)', '개발 도구가 내려받거나 만들어 둔 자료', '대부분 다시 만들 수 있는 자료예요. 안전하게 지울 수 있는 것은 정리 추천에 나와요.', ['정리 추천 열기', () => X.go('reco')]],
    hidden: ['숨김 폴더', 'hidden', 'var(--gray)', '이름이 점(.)으로 시작해 Finder에 보이지 않는 폴더', '프로그램이 설정과 자료를 두는 곳이에요. 무엇인지 확실하지 않으면 그대로 두세요.'],
    trash: ['휴지통', 'trash', 'var(--gray)', '이미 버렸지만 아직 공간을 차지하는 파일', '비워야 실제로 공간이 생겨요.', ['휴지통 비우기…', () => X.emptyTrash()]],
    others: ['다른 사용자 · 공용', 'users', 'var(--gray)', '이 맥의 다른 사용자와, 모두가 함께 쓰는 폴더', '다른 사용자의 파일은 그 사용자로 로그인해야 볼 수 있어요.'],
    system: ['시스템', 'lock', 'var(--gray)', 'macOS와, 맥이 막아 두어 볼 수 없는 공간', '맥이 스스로 쓰는 공간이라 지울 수 없어요. 크기만 보여드려요.'],
  };
  const nameOf = (x, top) => (top && KIND[x.n] ? KIND[x.n][0] : x.t || x.n);
  const pct = (v, all) => { const p = all > 0 ? (v / all) * 100 : 0; return p >= 9.95 ? `${Math.round(p)}%` : p >= 0.1 ? `${p.toFixed(1).replace(/\.0$/, '')}%` : '0.1% 미만'; };
  const day = (ms) => { const d = new Date(ms); return `${d.getMonth() + 1}월 ${d.getDate()}일`; };
  const when = (ms) => { const now = new Date(); const d = new Date(ms); return now.toDateString() === d.toDateString() ? `오늘 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : day(ms); };
  const signed = (g) => (g >= 0 ? '+' : '−') + fmt(Math.abs(g));
  const markOf = (x, p, trail) => (M.cmp ? M.cmp.marks[p || `#${trail.join('/')}`] || 0 : 0);

  // ---------- 재기 ----------
  function take(d) {
    const same = M.data && d && M.data.at === d.at && M.cmp;
    M.data = d; M.cmp = d ? d.cmp : null;
    if (same && d.cmp && same.at !== d.cmp.at) api.mapCompare(same.at).then((c) => { if (c && M.data === d) { M.cmp = c; paint(); } }).catch(() => {});
  }
  const paint = () => { if (S.view === 'map') X.renderMain(); };
  async function load() {
    if (M.loaded) return;
    M.loaded = true;
    const d = await api.mapLoad().catch(() => null);
    if (!M.data) take(d);
    M.ready = true; paint();
  }
  async function start() {
    if (M.run) return;
    M.run = true; M.prog = null; M.error = null; paint();
    const d = await api.mapStart().catch((e) => { M.error = String((e && e.message) || '알 수 없는 문제'); return null; });
    M.run = false; M.ready = true;
    if (d) { take(d); M.shown = 60; X.refreshDisk(); }
    paint();
  }
  async function cancel() { await api.mapCancel(); }
  api.onMapProgress((p) => { M.prog = p; M.run = true; if (S.view === 'map') paintProgress(); });
  api.onMapChanged((d) => { M.run = false; M.ready = true; take(d); paint(); });

  // ---------- 자리 옮기기 ----------
  function enter(trail) { M.trail = trail; M.shown = 60; S.query = ''; X.clearQuery(); S.animate = true; X.renderMain(); X.top(); }
  const here = () => {
    const way = M.data ? TREE.follow(M.data.kinds, M.trail) : [];
    if (way.length !== M.trail.length) M.trail = M.trail.slice(0, way.length);
    return way;
  };
  const up = () => { if (M.trail.length) enter(M.trail.slice(0, -1)); };
  const canEnter = (x) => !!(x.d && !x.p && (x.k || x.r));

  const SORTS = [
    ['size', (a, b) => b.x.s - a.x.s, '크기 큰 순'], ['small', (a, b) => a.x.s - b.x.s, '크기 작은 순'],
    ['grew', (a, b) => b.g - a.g || b.x.s - a.x.s, '많이 늘어난 순'],
    ['name', (a, b) => ko.compare(a.name, b.name), '이름 가나다순'], ['nameR', (a, b) => ko.compare(b.name, a.name), '이름 역순'],
    ['files', (a, b) => b.x.c - a.x.c, '파일 많은 순'], ['filesR', (a, b) => a.x.c - b.x.c, '파일 적은 순'],
  ];
  const sorts = () => SORTS.filter((s) => s[0] !== 'grew' || M.cmp);
  const sortFn = () => (sorts().find((s) => s[0] === M.sort) || SORTS[0])[1];

  /** 지금 자리 아래의 항목들. 검색어가 있으면 안쪽까지 모두 찾는다 */
  function rows(way) {
    const last = way[way.length - 1];
    const trail = M.trail; const list = last ? last.node.k || [] : M.data.kinds;
    const row = (x, p, t, top) => ({ x, path: p, trail: t, top, name: nameOf(x, top), g: markOf(x, p, t) });
    if (!X.words().length) return list.map((x) => row(x, x.at || (last && last.path ? `${last.path}/${x.n}` : null), [...trail, TREE.keyOf(x)], !last));
    const out = [];
    const visit = (x, p, t, top) => {
      const r = row(x, p, t, top);
      if (!top && X.matches(x.n, r.name)) out.push(r);
      for (const c of x.k || []) visit(c, c.at || (p ? `${p}/${c.n}` : null), [...t, TREE.keyOf(c)], false);
    };
    for (const x of M.data.kinds) visit(x, null, [x.n], true); // 찾을 때는 어디에 있든 맥 전체에서 찾는다
    return out;
  }
  const wordsOf = (trail) => TREE.follow(M.data.kinds, trail).map((w, i) => nameOf(w.node, !i));

  // ---------- 그리기 ----------
  function look(r) {
    const { x, top, path } = r;
    if (top) { const k = KIND[x.n]; return h('span', { class: 'tile', style: `background:${k[2]}` }, icon(k[1])); }
    if (path && (x.p || !x.d)) return thumb(path, !!x.p, x.p ? 'appicon' : '', x.p ? 128 : 72);
    return h('span', { class: 'tile ghost' }, icon(x.i ? 'lock' : 'folder'));
  }
  const inHome = (p) => !!p && (p === S.disk.home || p.startsWith(S.disk.home + '/'));
  /** 폴더 화면으로 열 수 있는 곳. 파일이면 그 파일이 든 폴더를 연다 */
  function openIn(r) {
    if (!inHome(r.path)) return null;
    const folder = r.x.d && !r.x.p; const cut = r.path.lastIndexOf('/');
    return () => X.openFolder(folder ? r.path : r.path.slice(0, cut), folder ? null : r.path);
  }
  function rowEl(r, all, found) {
    const { x, top, path, trail } = r;
    const into = canEnter(x);
    const about = top ? KIND[x.n][3] : found ? wordsOf(trail.slice(0, -1)).join(' › ') : x.stuck && !x.s ? '답이 없어 재지 못했어요' : [x.t && x.t !== x.n && !x.i ? x.n : null, x.w].filter(Boolean).join(' · ') || (x.d && !x.p ? `파일 ${nf.format(x.c)}개` : '');
    const tip = path || r.name;
    const text = h('div', { class: 'text' },
      h('div', { class: 't' }, h('span', { class: 'mname' }, r.name), M.cmp && Math.abs(r.g) >= 50e6 && h('span', { class: `gchip num ${r.g > 0 ? 'up' : 'down'}`, title: `${day(M.cmp.at)}보다 ${fmt(Math.abs(r.g))} ${r.g > 0 ? '늘었어요' : '줄었어요'}` }, signed(r.g))),
      about && h('div', { class: 'd' + (x.i && !top ? ' wrap' : ''), title: about }, about));
    const open = !top && openIn(r);
    return h('div', { class: 'cell tiled mrow' + (into ? ' into' : ''), 'data-key': TREE.keyOf(x), title: tip },
      into ? h('button', { class: 'mhit', 'aria-label': `${r.name} 안으로 들어가기`, onclick: () => enter(trail) }) : null,
      look(r), text,
      h('span', { class: 'macts' },
        !x.d && path ? iconBtn('eye', '미리보기', () => X.preview(path)) : null,
        open ? iconBtn('open', x.d && !x.p ? '폴더 열어 보기 · 지우기' : '이 파일이 든 폴더 열어 보기', open) : null,
        path && !top ? iconBtn('leave', 'Finder에서 보기', () => api.reveal(path)) : null),
      h('span', { class: 'mbar', 'aria-hidden': 'true' }, h('i', { style: `transform:scaleX(${Math.max(0.006, Math.min(1, x.s / all))})` })),
      h('span', { class: 'v num two' }, h('b', {}, x.stuck && !x.s ? '확인 불가' : fmt(x.s)), h('span', {}, pct(x.s, all))),
      into ? icon('chev', 'chev') : h('span', { class: 'chev' }));
  }
  /** 면적 지도. 넓이는 실제 크기 그대로이고, 너무 작은 것은 "그 밖"으로 묶는다 */
  function mapEl(list, total, small) {
    const W = 100; const H = 26;
    const big = [...list].sort((a, b) => b.x.s - a.x.s); const show = big.filter((r, i) => i < 16 && r.x.s >= total * 0.012);
    const rest = total - show.reduce((n, r) => n + r.x.s, 0); const others = big.length - show.length + small;
    const items = show.map((r) => ({ v: r.x.s, r }));
    if (rest > total * 0.004 && others > 0) items.push({ v: rest });
    if (!items.length) return null;
    const most = items[0].v;
    return h('div', { class: 'treemap big', role: 'list', 'aria-label': '크기 지도' }, squarify(items, W, H).map((q) => {
      const { r } = q.item; const w = q.w; const hh = (q.h / H) * 100;
      const cls = `tm${w < 13 || hh < 34 ? ' sm' : ''}${hh < 16 || w < 7 ? ' xs' : ''}${w < 4.5 || hh < 11 ? ' none' : ''}`;
      const at = `left:${q.x}%;top:${(q.y / H) * 100}%;width:${w}%;height:${hh}%`;
      const label = r ? r.name : '그 밖';
      // 진할수록 크다. 맥이 쓰는 곳처럼 손댈 수 없는 것은 회색
      const gray = !r || r.x.i || r.x.n === 'system';
      const fill = gray ? 'background:rgba(255,255,255,.16)' : `background:color-mix(in srgb, var(--accent) ${Math.round(34 + 42 * Math.sqrt(q.item.v / most))}%, #171b26)`;
      const inner = h('span', { class: 'tm-in', style: fill }, h('span', { class: 'tm-t' }, label), h('span', { class: 'tm-v num' }, fmt(q.item.v)));
      const o = { class: cls, role: 'listitem', style: at, title: `${r ? label : `그 밖의 ${nf.format(others)}개`} · ${fmt(q.item.v)} · ${pct(q.item.v, total)}` };
      return r && canEnter(r.x) ? h('button', { ...o, onclick: () => enter(r.trail) }, inner) : h('div', o, inner);
    }));
  }
  function spotsEl() {
    const c = M.cmp; if (!c) return null;
    const diff = M.data.used - c.used; const list = M.spotsAll ? c.spots : c.spots.slice(0, 3);
    const sum = Math.abs(diff) < 50e6 ? '사용량이 거의 그대로예요' : diff > 0 ? `${fmt(diff)} 늘었어요` : `${fmt(-diff)} 줄었어요`;
    const body = c.spots.length ? [...list.map((s) => {
      const names = wordsOf(s.trail); const way = TREE.follow(M.data.kinds, s.trail); const x = way.length && way[way.length - 1].node;
      if (!x || way.length !== s.trail.length) return null;
      const into = canEnter(x); const to = into ? s.trail : s.trail.slice(0, -1);
      return h('button', { class: 'cell tiled spot', title: s.path || names.join(' › '), onclick: () => enter(to) },
        h('span', { class: 'tile ghost' }, icon('grow')),
        h('div', { class: 'text' }, h('div', { class: 't' }, names[names.length - 1], s.fresh && h('span', { class: 'chipq' }, '새로 생김')), h('div', { class: 'd' }, names.length > 1 ? names.slice(0, -1).join(' › ') : KIND[x.n][3])),
        h('span', { class: 'v num two' }, h('b', { class: 'gup' }, signed(s.g)), h('span', {}, `지금 ${fmt(x.s)}`)), icon('chev', 'chev'));
    }), c.spots.length > 3 && h('div', { class: 'more in' }, h('button', { class: 'btn small', onclick: () => { M.spotsAll = !M.spotsAll; X.renderMain(); } }, M.spotsAll ? '접기' : `${nf.format(c.spots.length - 3)}곳 더 보기`))]
      : h('div', { class: 'cell' }, h('div', { class: 'text' }, h('div', { class: 't' }, '눈에 띄게 늘어난 곳이 없어요'), h('div', { class: 'd wrap' }, '100MB 넘게 늘어난 폴더가 있으면 여기에 나와요.')));
    return [h('div', { class: 'caption', id: 'spots' }, h('span', { class: 'num' }, `${day(c.at)}보다 ${sum}`), h('span', { class: 'side' },
      menuBtn('cmpAt', '언제와 비교할지 고르기', `${day(c.at)}과 비교`, false, () => M.data.past.slice().sort((a, b) => b.at - a.at).map((p) => ({ label: when(p.at), note: fmt(p.used), on: p.at === c.at, run: async () => { const n = await api.mapCompare(p.at).catch(() => null); if (n) { M.cmp = n; paint(); } } }))))),
    h('div', { class: 'box spots' }, body),
    c.partial && h('p', { class: 'foot' }, '그때와 지금의 권한 설정이 달라서, 늘어난 것처럼 보이는 곳이 있을 수 있어요.')];
  }

  // ---------- 줄일 수 있는 곳 ----------
  /** 그 앱에서 비우는 순서를 보여준다. 말끔은 앱을 열어 주기만 하고 지우지 않는다 */
  async function howTo(way, size) {
    const ok = await modal({
      glyph: way.icon, title: `${way.name} 비우는 방법`, body: [size ? h('span', {}, '지금 ', h('b', { class: 'num' }, fmt(size)), '를 쓰고 있어요. ') : null, '말끔은 여기를 직접 지우지 않아요.'],
      steps: way.steps, after: h('p', { class: way.warn ? 'warnline' : 'noteline' }, icon(way.warn ? 'alert' : 'check'), h('span', {}, way.warn || way.note)), confirm: way.go, cancel: '닫기',
    });
    if (ok && !(await api.wayOpen(way.id).catch(() => false))) toast('열지 못했어요. 직접 열어서 위 순서대로 해 주세요.');
  }
  function waysEl() {
    const r = S.scanning ? null : S.result; const out = [];
    const safe = r ? r.categories.filter((c) => c.safety === 'safe' && c.id !== 'trash').reduce((n, c) => n + c.total, 0) : 0;
    const row = (ic, color, name, what, size, act, run, id) => h('button', { class: 'cell tiled spot way', 'data-way': id, onclick: run },
      h('span', { class: 'tile', style: `background:${color}` }, icon(ic)), h('div', { class: 'text' }, h('div', { class: 't' }, name), h('div', { class: 'd' }, what)),
      h('span', { class: 'v num two' }, h('b', {}, fmt(size)), h('span', {}, act)), icon('chev', 'chev'));
    if (safe >= WAYS.LEAST) out.push(row('spark', 'var(--green)', '말끔에서 바로 지울 수 있는 것', '임시 파일, 설치 파일처럼 지워도 안전한 것', safe, '정리 추천', () => X.go('reco'), 'reco'));
    const bin = M.data.kinds.find((x) => x.n === 'trash');
    if (bin && bin.s >= WAYS.LEAST) out.push(row('trash', 'var(--gray)', '휴지통', KIND.trash[3], bin.s, '비우기', () => X.emptyTrash(), 'trash'));
    for (const { way, size } of WAYS.list(M.data.kinds, S.disk.home, TREE)) out.push(row(way.icon, way.color, way.name, way.what, size, '비우는 방법', () => howTo(way, size), way.id));
    if (!out.length) return null;
    const few = 4; const more = out.length - few;
    return [h('div', { class: 'caption', id: 'ways' }, '줄일 수 있는 곳', h('span', { class: 'side num' }, '누르면 비우는 곳이나 순서를 보여드려요')),
      h('div', { class: 'box spots' }, M.waysAll ? out : out.slice(0, few), more > 0 && h('div', { class: 'more in' }, h('button', { class: 'btn small', id: 'waysMore', onclick: () => { M.waysAll = !M.waysAll; X.renderMain(); } }, M.waysAll ? '접기' : `${nf.format(more)}곳 더 보기`)))];
  }

  const progEl = () => h('div', { class: 'progress', id: 'mapProg' });
  function paintProgress() {
    const el = document.getElementById('mapProg'); if (!el) return;
    const p = M.prog || { files: 0, bytes: 0, path: '', used: 0 };
    const part = p.used ? Math.min(0.99, p.bytes / p.used) : 0;
    el.replaceChildren(
      h('div', { class: 't num' }, `${fmt(p.bytes)}까지 쟀어요`, h('span', { class: 'phase' }, `파일 ${nf.format(p.files)}개`)),
      h('div', { class: 'sub num' }, '‎' + X.tilde(p.path || '')),
      h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': String(Math.round(part * 100)) }, h('i', { style: `transform:scaleX(${part})` })));
  }
  const measuring = () => [h('section', { class: 'box' }, h('div', { class: 'tier' }, h('div', { class: 'text' }, h('h2', {}, '맥 전체를 재고 있어요'), h('p', {}, '크기만 읽고 아무것도 바꾸지 않아요. 파일이 많으면 몇 분 걸릴 수 있고, 그동안 다른 탭을 써도 돼요.'))), progEl())];

  function view() {
    load();
    if (M.run) { requestAnimationFrame(paintProgress); return measuring(); }
    if (!M.data) {
      if (!M.ready) return [h('div', { class: 'box' }, [0, 1, 2, 3].map(() => h('div', { class: 'skel' }, h('i'), h('i'), h('i'))))];
      return [M.error && h('div', { class: 'banner' }, icon('alert'), h('span', { class: 'grow' }, `재는 중 문제가 생겼어요: ${M.error}`)),
        h('div', { class: 'empty' }, h('div', { class: 'orb' }, icon('map')), h('h2', {}, '이 맥을 무엇이 채우고 있는지 볼까요?'),
          h('p', {}, '앱, 사진 보관함, 숨김 폴더, 시스템까지 큰 것부터 보여드려요. 크기만 읽고 아무것도 지우지 않아요.'),
          h('button', { class: 'btn primary', id: 'mapStart', onclick: start }, icon('map'), '맥 전체 재기'))];
    }
    const d = M.data; const way = here(); const last = way[way.length - 1]; const at = last && last.node;
    const searching = X.words().length > 0;
    const total = at ? at.s : d.used; const list = rows(way).sort(sortFn());
    const small = at && at.r ? at.r : null;
    const out = [];
    if (!at && !searching && !d.full) out.push(h('div', { class: 'banner', id: 'mapLock' }, icon('lock'), h('span', { class: 'grow' }, h('b', {}, '일부를 볼 권한이 없어요. '), `앱 자료 폴더 ${nf.format(d.locked)}곳은 "시스템" 안의 볼 수 없는 공간으로 셌어요. 전체 디스크 접근 권한에서 Malkkeum을 켠 뒤 다시 재면 나눠서 보여드려요.`), h('button', { class: 'btn small', onclick: () => api.openPrivacySettings() }, '설정 열기…')));
    if (!searching && way.length === 1 && KIND[at.n]) { const k = KIND[at.n]; out.push(h('div', { class: 'banner note', id: 'mapHint' }, icon(k[1]), h('span', { class: 'grow' }, k[4]), k[5] && h('button', { class: 'btn small', onclick: k[5][1] }, k[5][0]))); }
    const how = !searching && way.length > 1 && last.path ? WAYS.of(last.path, S.disk.home) : null;
    if (how) out.push(h('div', { class: 'banner note', id: 'mapHint' }, icon('alert'), h('span', { class: 'grow' }, h('b', {}, `${how.name}에서 직접 비워야 해요. `), '말끔이 여기를 지우면 앱이 고장 나거나 자료를 잃을 수 있어요.'), h('button', { class: 'btn small', onclick: () => howTo(how, at.s) }, '비우는 방법')));
    if (!searching) {
      const m = mapEl(list, Math.max(1, at ? at.s : d.kinds.reduce((n, x) => n + x.s, 0)), small ? small[0] : 0);
      if (m) out.push(m);
    }
    if (!at && !searching) out.push(spotsEl(), waysEl());
    if (searching) out.push(h('div', { class: 'caption' }, '검색 결과', h('span', { class: 'side num' }, `맥 전체에서 ${nf.format(list.length)}개 · 4MB가 넘는 것만 찾아요`)));
    else if (!at) out.push(h('div', { class: 'caption' }, '종류별', h('span', { class: 'side num' }, `사용 중인 ${fmt(d.used)} 가운데 차지하는 비율`)));
    else if (list.length) out.push(h('div', { class: 'caption' }, '안에 든 것', h('span', { class: 'side num' }, `이 안에서 차지하는 비율`)));
    if (list.length || (small && !searching)) {
      out.push(h('div', { class: 'box maplist' }, list.slice(0, M.shown).map((r) => rowEl(r, Math.max(1, searching ? d.used : total), searching)),
        list.length > M.shown && h('div', { class: 'more in' }, h('button', { class: 'btn small', onclick: () => { M.shown += 100; X.renderMain(); } }, `${nf.format(Math.min(100, list.length - M.shown))}개 더 보기`)),
        !searching && small && h('div', { class: 'cell tiled mrow rest' }, h('span', { class: 'tile ghost' }, icon('file')),
          h('div', { class: 'text' }, h('div', { class: 't' }, `작은 항목 ${nf.format(small[0])}개`), h('div', { class: 'd' }, list.length ? '하나하나는 작아서 묶어 보여드려요' : '모두 작은 파일이에요. 폴더 열어 보기를 누르면 하나씩 볼 수 있어요')),
          h('span', { class: 'macts' }), h('span', { class: 'mbar', 'aria-hidden': 'true' }, h('i', { style: `transform:scaleX(${Math.max(0.006, Math.min(1, small[1] / total))})` })),
          h('span', { class: 'v num two' }, h('b', {}, fmt(small[1])), h('span', {}, pct(small[1], total))), h('span', { class: 'chev' }))));
    } else if (searching) out.push(h('div', { class: 'empty' }, h('div', { class: 'orb' }, icon('search')), h('h2', {}, '찾는 항목이 없어요'), h('p', {}, '4MB보다 작은 파일은 이 지도에 따로 나오지 않아요. 파일 종류 탭에서 찾아보세요.'), h('button', { class: 'btn', onclick: () => X.clearQuery(true) }, '검색 지우기')));
    if (!at && !searching) {
      const notes = [];
      if (d.over > 1e9) notes.push(`같은 공간을 나눠 쓰는 사본이 있어서, 나눠 잰 크기를 더하면 실제 사용량보다 ${fmt(d.over)} 커요.`);
      if (d.stuck && d.stuck.length) notes.push(`폴더 ${nf.format(d.stuck.length)}곳은 답이 없어 건너뛰었어요: ${d.stuck.map((p) => X.tilde(p)).join(', ')}`);
      if (!M.cmp) notes.push('다음에 다시 재면 그 사이 어디가 늘었는지 알려 드려요.');
      notes.push(`${when(d.at)}에 파일 ${nf.format(d.files)}개를 ${Math.max(1, Math.round(d.ms / 1000))}초 동안 쟀어요.`);
      out.push(h('p', { class: 'foot num' }, notes.join(' ')));
    }
    return out;
  }
  /** 조작 줄: 첫 줄은 정렬, 둘째 줄은 지금 있는 자리와 그 폴더로 할 수 있는 일 */
  function cmd() {
    if (M.run || !M.data) return null;
    const way = X.words().length ? [] : here(); const last = way[way.length - 1]; const cur = sorts().find((s) => s[0] === M.sort) || SORTS[0];
    const open = last && last.path && last.node.d && !last.node.p ? openIn({ x: last.node, path: last.path }) : null;
    const crumbs = [{ label: '이 맥 전체', to: [] }, ...way.map((w, i) => ({ label: nameOf(w.node, !i), to: M.trail.slice(0, i + 1), tip: w.path }))];
    return [h('div', { class: 'cmdrow' }, sortMenu(SORTS.filter((s) => sorts().includes(s)), (x) => x === cur, (x) => { M.sort = x[0]; try { localStorage.setItem('mapSort', x[0]); } catch { /* 저장 못 해도 괜찮음 */ } X.renderMain(); })),
      h('div', { class: 'cmdrow pick' },
        h('button', { class: 'ibtn', id: 'mapUp', 'data-cmd': 'up', title: '한 칸 위로 (⌘ + ↑)', 'aria-label': '한 칸 위로', disabled: !way.length, onclick: up }, icon('up')),
        h('nav', { class: 'crumbs grow', 'aria-label': '지금 있는 자리' }, crumbs.map((c, i) => [i > 0 && icon('chev'), h('button', { disabled: i === crumbs.length - 1, title: c.tip || c.label, 'data-cmd': `cr${i}`, onclick: () => enter(c.to) }, c.label)])),
        h('div', { class: 'info num' }, h('b', {}, fmt(last ? last.node.s : M.data.used)), last && h('span', {}, `전체의 ${pct(last.node.s, M.data.used)}`)),
        pickBtn('p-open', '폴더 열어 보기', { off: !open, run: open, title: open ? '이 폴더에 든 것을 보고 그 자리에서 지울 수 있어요' : '내 폴더 안으로 들어가면 쓸 수 있어요' }),
        pickBtn('p-find', 'Finder에서 보기', { off: !last || !last.path, run: () => api.reveal(last.path), title: 'Finder에서 이 폴더를 열어요' }))];
  }
  const toolbar = () => {
    const d = M.data;
    return [h('h1', {}, '전체 지도'), !M.run && d && h('span', { class: 'sub num' }, X.words().length ? '' : `${when(d.at)}에 잰 결과`), h('span', { class: 'grow' }),
      M.run ? h('button', { class: 'btn', id: 'mapStop', onclick: cancel }, icon('stop'), '중단') : d && h('button', { class: 'btn', id: 'mapStart', onclick: start }, icon('again'), '다시 재기')];
  };
  document.addEventListener('keydown', (e) => {
    if (S.view !== 'map' || e.target.closest('input, textarea, .modal, .sheet, .menu') || document.querySelector('.overlay')) return;
    if ((e.metaKey && e.key === 'ArrowUp') || e.key === 'Backspace') { if (!e.metaKey || e.key === 'ArrowUp') { e.preventDefault(); up(); } }
  });
  return { M, view, cmd, toolbar, ready: () => !!M.data && !M.run, start };
};
