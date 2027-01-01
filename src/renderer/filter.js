'use strict';
// 정렬 · 필터의 공통 규칙. 화면(app.js)과 파일 종류 목록을 만드는 쪽(main.js)이 똑같은 규칙을 쓰도록 한곳에 둔다.
(function (root) {
  const DAY = 24 * 3600 * 1000;
  // [이름표, 화면에 보이는 말, 최소 크기, 이 크기보다 작아야 함]
  const SIZES = [
    ['1g', '1GB 이상', 1e9, Infinity], ['100m', '100MB 이상', 1e8, Infinity], ['10m', '10MB 이상', 1e7, Infinity],
    ['1m', '1MB 이상', 1e6, Infinity], ['s10m', '10MB보다 작음', 0, 1e7], ['s1m', '1MB보다 작음', 0, 1e6],
  ];
  // [이름표, 화면에 보이는 말, 며칠, 'in' 그 안에 수정함 | 'out' 그보다 오래됨]
  const DATES = [
    ['d7', '최근 7일', 7, 'in'], ['d30', '최근 30일', 30, 'in'], ['d365', '최근 1년', 365, 'in'],
    ['o180', '6개월 넘음', 180, 'out'], ['o365', '1년 넘음', 365, 'out'], ['o1095', '3년 넘음', 1095, 'out'], ['o1825', '5년 넘음', 1825, 'out'],
  ];
  // Finder에서 보이는 우리말 폴더 이름
  const FOLDER_KO = { Desktop: '데스크탑', Documents: '문서', Downloads: '다운로드', Pictures: '그림', Movies: '동영상', Music: '음악', Public: '공용', Library: '라이브러리', Applications: '응용 프로그램', '.Trash': '휴지통' };
  const EMPTY = { size: 'all', date: 'all', place: 'all', kind: 'all', safety: 'all', repo: false };

  // ---------- 검색 ----------
  /** 맥은 한글 이름을 자모로 나눠 적어 둘 때가 있어("한"이 ㅎ·ㅏ·ㄴ), 그대로 견주면 같은 글자도 다르게 나온다. 합친 꼴의 소문자로 맞춘다 */
  const norm = (s) => (/[^\x00-\x7f]/.test(s) ? s.normalize('NFC') : s).toLowerCase();
  /** 검색어를 띄어쓰기로 나눈 낱말. 모두 들어 있어야 찾은 것으로 친다. 끝에 홀로 남은 자모는 아직 치는 중인 글자라 뺀다 */
  const words = (q) => norm(q).replace(/[\u1100-\u11ff\u3131-\u318e]+$/, '').split(/\s+/).filter(Boolean);
  /** 검색할 글: 홈부터의 경로와, Finder에서 보이는 우리말 폴더 이름 ("다운로드"로도 ~/Downloads를 찾게) */
  function hay(p, home) {
    if (!home || !(p === home || p.startsWith(home + '/'))) return norm(p);
    const rest = p.slice(home.length);
    const cut = rest.indexOf('/', 1);
    const ko = rest.startsWith('/Library/Mobile Documents/') ? 'icloud drive' : FOLDER_KO[cut < 0 ? rest.slice(1) : rest.slice(1, cut)];
    return norm('~' + rest) + (ko ? '\n' + ko : '');
  }
  const has = (text, ws) => ws.every((w) => text.includes(w));
  /** 낱말이 모두 들어 있는지. name은 경로와 따로 보여주는 이름 (앱 이름 등) */
  const finds = (p, ws, home, name) => !ws.length || has(hay(p, home) + (name ? '\n' + norm(name) : ''), ws);

  /** 파일이 있는 큰 위치: 홈 폴더 바로 아래 폴더, iCloud Drive, 외장 디스크 */
  function placeOf(path, home) {
    if (home && path.startsWith(home + '/')) {
      const rest = path.slice(home.length + 1);
      if (rest.startsWith('Library/Mobile Documents/')) return 'icloud';
      const cut = rest.indexOf('/');
      return cut < 0 ? 'home' : 'h:' + rest.slice(0, cut);
    }
    const vol = /^\/Volumes\/([^/]+)/.exec(path);
    return vol ? 'v:' + vol[1] : 'etc';
  }
  function placeLabel(id) {
    if (id === 'icloud') return 'iCloud Drive';
    if (id === 'home') return '홈 폴더';
    if (id === 'etc') return '그 밖의 위치';
    const name = id.slice(2);
    return (id[0] === 'h' && FOLDER_KO[name]) || name;
  }
  /** 크기 · 날짜 · 위치 · 프로젝트 폴더 조건에 모두 맞는지 */
  function passes(f, v, home, now) {
    if (!v) return true;
    if (v.repo && f.repo) return false;
    if (v.size && v.size !== 'all') {
      const s = SIZES.find((x) => x[0] === v.size);
      if (s && !(f.size >= s[2] && f.size < s[3])) return false;
    }
    if (v.date && v.date !== 'all') {
      const d = DATES.find((x) => x[0] === v.date);
      if (d) {
        if (!f.mtimeMs) return false; // 날짜를 모르는 것은 날짜로 고르지 않는다
        const recent = (now || Date.now()) - f.mtimeMs <= d[2] * DAY;
        if (recent !== (d[3] === 'in')) return false;
      }
    }
    return !(v.place && v.place !== 'all' && placeOf(f.path, home) !== v.place);
  }
  const isOn = (v) => !!v && Object.keys(EMPTY).some((k) => v[k] !== undefined && v[k] !== EMPTY[k]);
  /** 위치별 개수. 많은 곳부터 [이름표, 개수] */
  function countPlaces(files, home) {
    const n = new Map();
    for (const f of files) { const p = placeOf(f.path, home); n.set(p, (n.get(p) || 0) + 1); }
    return [...n].sort((a, b) => b[1] - a[1]);
  }
  // ---------- 종류 이름 ----------
  const KIND_BY_EXT = new Map();
  for (const [kind, exts] of [
    ['이미지', 'jpg jpeg png heic heif gif webp tiff tif bmp raw svg psd ai'], ['동영상', 'mov mp4 m4v avi mkv wmv webm'],
    ['음악', 'mp3 m4a wav aiff flac aac'], ['PDF 문서', 'pdf'], ['프레젠테이션', 'ppt pptx key'],
    ['문서', 'doc docx hwp hwpx pages txt rtf md'], ['스프레드시트', 'xls xlsx numbers csv'],
    ['압축 파일', 'zip rar 7z tar gz tgz'], ['디스크 이미지', 'dmg iso'], ['설치 패키지', 'pkg mpkg xip'],
  ]) for (const e of exts.split(' ')) KIND_BY_EXT.set(e, kind);
  /** 파일 종류 탭의 묶음으로 이름을 채운다. 디자인 파일(ai, psd 등)은 '이미지'가 아니라 '디자인 파일'로 부른다 */
  function nameKinds(groups) {
    for (const g of groups) for (const e of g.exts) if (g.id === 'design' || !KIND_BY_EXT.has(e)) KIND_BY_EXT.set(e, g.kind);
  }
  function kindOf(path, isDir) {
    if (isDir) return '폴더';
    const name = path.slice(path.lastIndexOf('/') + 1);
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    return KIND_BY_EXT.get(ext) || (ext && ext.length <= 6 && !/^\d+$/.test(ext) ? `${ext.toUpperCase()} 파일` : '파일');
  }
  const api = { norm, words, hay, has, finds, nameKinds, kindOf, SIZES, DATES, EMPTY, placeOf, placeLabel, passes, isOn, countPlaces };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FILTER = api;
})(typeof window === 'undefined' ? globalThis : window);
