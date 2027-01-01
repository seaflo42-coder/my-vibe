'use strict';
// 폴더 이름만 봐서는 무엇인지 알 수 없는 곳에 쉬운 이름(t)과 설명(w)을 붙인다.
const path = require('path');

const HOME = {
  Desktop: ['데스크탑'], Documents: ['문서'], Downloads: ['다운로드'], Movies: ['동영상'], Music: ['음악'], Pictures: ['그림'], Public: ['공용'],
  '.Trash': ['휴지통에 든 파일'],
  '.npm': ['npm 임시 파일', '개발 도구가 다시 내려받을 수 있는 자료예요'], '.cache': ['개발 도구 임시 파일', '대개 다시 만들 수 있는 자료예요'],
  '.ollama': ['Ollama AI 모델', '내려받은 AI 모델이에요. Ollama에서 지울 수 있어요'], '.docker': ['Docker 설정'], '.gradle': ['Gradle 임시 파일', '안드로이드 · 자바 개발 도구의 자료예요'],
  '.cargo': ['Rust 개발 도구'], '.rustup': ['Rust 개발 도구'], '.nvm': ['Node 여러 버전'], '.pyenv': ['Python 여러 버전'], '.android': ['안드로이드 가상 기기'], '.m2': ['Maven 임시 파일'], '.vscode': ['VS Code 확장 기능'], '.cursor': ['Cursor 확장 기능'], '.orbstack': ['OrbStack 자료'],
};
const LIB = {
  'Application Support': ['앱 설정과 자료', '앱마다 설정, 내려받은 자료, 작업 기록을 두는 곳이에요'],
  Caches: ['앱 임시 파일(캐시)', '지워도 앱이 다시 만들어요. 정리 추천에서 안전하게 지울 수 있어요'],
  Containers: ['앱마다 따로 두는 자료', '앱스토어 앱들이 대화, 문서, 임시 파일을 두는 곳이에요'],
  'Group Containers': ['여러 앱이 함께 쓰는 자료', '같은 회사의 앱끼리 나눠 쓰는 자료예요'],
  Messages: ['메시지 대화와 첨부', '주고받은 사진과 영상이 들어 있어요. 메시지 앱에서 지울 수 있어요'],
  Mail: ['메일과 첨부', '받은 메일이 맥에 저장된 사본이에요'],
  Logs: ['기록 파일(로그)', '문제가 생겼을 때 살펴보는 기록이에요'],
  'Mobile Documents': ['iCloud Drive', '이 맥에 내려받아 둔 만큼만 공간을 차지해요'], CloudStorage: ['다른 클라우드', 'Dropbox, Google Drive처럼 맥에 연결한 클라우드예요'],
  Developer: ['애플 개발 도구(Xcode)'], Metadata: ['검색(Spotlight) 자료', '맥이 검색을 빠르게 하려고 만들어 둔 자료예요'],
  Photos: ['사진 앱 자료'], Audio: ['음악 앱의 악기 소리', 'GarageBand, Logic Pro의 소리 자료예요'], Fonts: ['글꼴'], Preferences: ['앱 설정'], Safari: ['Safari 자료'], Biome: ['맥이 쓰는 사용 기록'], Updates: ['업데이트 파일'],
  'Containers/com.docker.docker': ['Docker', '내려받은 이미지와 만들어 둔 컨테이너예요. Docker에서 비워야 해요'],
  'Developer/Xcode': ['Xcode 자료'], 'Developer/CoreSimulator': ['아이폰 시뮬레이터', 'Xcode의 설정에서 안 쓰는 기기를 지울 수 있어요'],
  'Application Support/MobileSync': ['아이폰 · 아이패드 백업', '정리 추천의 기기 백업에서 오래된 것을 지울 수 있어요'],
  'Application Support/Google': ['Google 앱 자료', '크롬의 방문 기록, 확장 기능, 임시 파일이 들어 있어요'],
  'Application Support/Adobe': ['Adobe 앱 자료'], 'Application Support/Steam': ['Steam 게임'], 'Application Support/Claude': ['Claude 자료'], 'Application Support/Code': ['VS Code 자료'], 'Application Support/Slack': ['Slack 자료'],
};
const DEEP = { DerivedData: ['Xcode 빌드 결과', '지워도 Xcode가 다시 만들어요'], Archives: ['Xcode 앱 보관본', '배포했던 앱의 원본이에요. 확인하고 지우세요'], 'iOS DeviceSupport': ['연결했던 아이폰의 자료', '기기를 다시 연결하면 만들어져요'], node_modules: ['개발용 부품(node_modules)', '프로젝트가 다시 내려받을 수 있는 자료예요'] };
const ROOT = { '/opt/homebrew': ['Homebrew로 설치한 도구'], '/usr/local/Cellar': ['Homebrew로 설치한 도구'], '/Users/Shared': ['모두가 함께 쓰는 폴더'], '/Applications/Utilities': ['유틸리티'], '/Library/Application Support': ['앱 설정과 자료(모든 사용자)'], '/Library/Audio': LIB.Audio, '/Library/Updates': LIB.Updates, '/Library/Developer': LIB.Developer, '/Library/Caches': ['앱 임시 파일(모든 사용자)'], '/Library': ['모든 사용자가 함께 쓰는 자료'] };

/** com.kakao.KakaoTalkMac, group.com.apple.notes, 6N38VWS5BX.ru.keepcoder.Telegram → 앱 이름 */
function appName(name, names) {
  if (names.has(name)) return names.get(name);
  const id = name.replace(/^(group\.|[A-Z0-9]{10}\.)+/, '');
  if (names.has(id)) return names.get(id);
  // 앱 안의 부속 프로그램: com.kakao.KakaoTalkMac.ShareExtension
  for (let at = id; at.split('.').length > 3;) { at = at.slice(0, at.lastIndexOf('.')); if (names.has(at)) return `${names.get(at)}의 부속 자료`; }
  return null;
}

/**
 * 나무 전체에 쉬운 이름과 설명을 붙인다.
 * @param {Array} kinds disk.measure의 종류별 나무
 * @param {{home: string, base?: string, names?: Map<string,string>}} o names: 앱 식별자 → 앱 이름
 */
function describe(kinds, { home, base = '', names = new Map() }) {
  const put = (x, v) => { if (!v) return; x.t = v[0]; if (v[1]) x.w = v[1]; };
  const visit = (x, p, depth) => {
    if (p) {
      const rel = p.startsWith(home + '/') ? p.slice(home.length + 1) : null;
      if (rel && HOME[rel]) put(x, HOME[rel]);
      else if (rel && rel.startsWith('Library/')) put(x, LIB[rel.slice(8)]);
      else if (rel === null && base !== null) put(x, ROOT[p.slice(base.length)]);
      if (!x.t && DEEP[x.n]) put(x, DEEP[x.n]);
      if (!x.t && /^[\w-]+(\.[\w-]+){2,}$/.test(x.n) && /Library\/(Containers|Group Containers|Application Support|Caches)\//.test(p)) { const n = appName(x.n, names); if (n) x.t = n; }
      if (!x.t && x.p && /\.app$/i.test(x.n)) x.t = x.n.slice(0, -4);
    }
    if (depth < 9) for (const c of x.k || []) visit(c, c.at || (p ? path.join(p, c.n) : null), depth + 1);
  };
  for (const k of kinds) visit(k, null, 0);
  return kinds;
}

module.exports = { describe, appName };
