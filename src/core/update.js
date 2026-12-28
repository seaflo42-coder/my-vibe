'use strict';
// 새 버전이 나왔는지 확인한다. 내려받기 페이지의 "가장 최근 버전" 정보만 읽고, 사용자 정보는 아무것도 보내지 않는다.
const REPO = 'seaflo42-coder/my-vibe';
const FEED = `https://api.github.com/repos/${REPO}/releases/latest`;
const PAGE = `https://github.com/${REPO}/releases`;

/** "0.8.0"과 "v0.10.1" 같은 버전을 견준다. a가 새로우면 양수, 같으면 0, 읽을 수 없으면 null. */
function compareVersions(a, b) {
  const read = (v) => { const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(String(v || '').trim()); return m && m.slice(1).map(Number); };
  const x = read(a); const y = read(b);
  if (!x || !y) return null;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/**
 * 내려받기 페이지의 답을 읽는다.
 * @returns {{state:'new',version:string,url:string}|{state:'latest'}|{state:'unknown'}}
 */
function readRelease(json, current) {
  if (!json || json.draft || json.prerelease) return { state: 'unknown' };
  const c = compareVersions(json.tag_name, current);
  if (c == null) return { state: 'unknown' };
  if (c <= 0) return { state: 'latest' };
  // 여는 주소는 답에 적힌 것을 쓰지 않고 우리가 아는 페이지로만 만든다
  return { state: 'new', version: String(json.tag_name).replace(/^v/, ''), url: `${PAGE}/tag/v${String(json.tag_name).replace(/^v/, '')}` };
}

module.exports = { FEED, PAGE, compareVersions, readRelease };
