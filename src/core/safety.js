'use strict';
// 삭제 요청을 실행하기 전에 거치는 마지막 안전 검사.
// 화면(렌더러)이 무엇을 보내든, 여기서 통과한 것만 휴지통으로 간다.
const { recheck } = require('./agents');
const fsp = require('fs/promises');
const path = require('path');
const { dirInfo } = require('./walk');

const SYSTEM_PREFIXES = ['/System', '/Library', '/usr', '/bin', '/sbin', '/private', '/etc', '/var', '/opt', '/Applications', '/cores', '/dev'];
const HOME_PROTECTED = ['Desktop', 'Documents', 'Downloads', 'Library', 'Movies', 'Music', 'Pictures', 'Public', 'Applications',
  'Library/Caches', 'Library/Logs', 'Library/Application Support', 'Library/Preferences', 'Library/Mobile Documents',
  'Library/Application Support/MobileSync', 'Library/Application Support/MobileSync/Backup', 'Library/Developer', 'Library/Developer/Xcode'];

function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/**
 * 어떤 경로가 "모음(set)에 든 것 자체이거나, 모음에 든 폴더 안에 있는지" 알려 주는 함수를 만든다.
 * 모음을 처음부터 끝까지 훑지 않고 부모 폴더를 하나씩 거슬러 올라가므로, 수만 개를 골라도 느려지지 않는다.
 * 찾으면 그 항목(자신 또는 가장 가까운 부모 폴더)을, 없으면 null을 돌려준다.
 */
function coverFinder(set) {
  return (p, { self = true } = {}) => {
    if (self && set.has(p)) return p;
    for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) {
      const dir = p.slice(0, i);
      if (set.has(dir)) return dir;
    }
    return null;
  };
}

/**
 * @param {string[]} paths 지우려는 경로
 * @param {object} ctx
 * @param {string} ctx.home
 * @param {string[]} ctx.roots 검사했던 폴더
 * @param {Map<string,{size:number,mtimeMs:number,isDir?:boolean,newestMs?:number}>} ctx.known 검사 결과에 있던 항목
 * @param {Array<{keep?:string,files:Array<{path:string}>}>} ctx.dupGroups
 * @param {Set<string>} [ctx.wholeOk] 폴더 화면에서 "남는 사본이 없다"는 안내를 보고 지우기로 한 항목
 * @returns {Promise<{ok:string[], rejected:Array<{path:string,reason:string}>}>}
 */
async function validateDeletion(paths, { home, roots = [], known, dupGroups = [], wholeOk }) {
  const ok = [];
  const rejected = [];
  const want = new Set();
  const protectedSet = new Set(HOME_PROTECTED.map((p) => path.join(home, p)));
  const scopes = [home, ...roots].map((r) => path.resolve(r));

  /** 항목 하나를 살펴 거절할 이유를 돌려준다. 지워도 되면 null. */
  const whyNot = async (raw, p) => {
    if (p !== raw) return '경로가 올바르지 않아요';
    if (!known.has(p)) return '검사 결과에 없는 항목이에요';
    if (!scopes.some((s) => isInside(p, s))) return '검사한 폴더 밖에 있어요';
    if (protectedSet.has(p) || scopes.includes(p)) return '보호된 폴더예요';
    if (!isInside(p, home) && SYSTEM_PREFIXES.some((s) => p === s || p.startsWith(s + '/'))) return '시스템 영역이에요';
    let st;
    try { st = await fsp.lstat(p); } catch { return '이미 없어졌어요'; }
    if (st.isSymbolicLink()) return '바로가기(링크)는 지우지 않아요';
    const k = known.get(p);
    if (st.isFile() && !k.isDir && (st.size !== k.size || st.mtimeMs !== k.mtimeMs)) return '검사 이후 내용이 바뀌었어요';
    // "오래 손대지 않은 폴더"라서 고른 것은, 그 사이 안에 새 파일이 생기거나 고친 파일이 있으면 지우지 않는다
    if (st.isDirectory() && k.newestMs != null) {
      const now = await dirInfo(p);
      if (now.newestMs > k.newestMs || (now.size !== k.size && now.size + now.ds !== k.size)) return '검사 이후 폴더 안의 내용이 바뀌었어요';
    }
    if (k.ai) return recheck(p, k.ai, { home }); // AI 작업용 복사본은 그 사이 새 작업이 생겼는지까지 다시 본다
    return null;
  };
  const asked = [...new Set(paths)].map((raw) => [raw, path.resolve(String(raw))]);
  for (let i = 0; i < asked.length; i += 64) {
    const part = asked.slice(i, i + 64);
    const whys = await Promise.all(part.map(([raw, p]) => whyNot(raw, p)));
    part.forEach(([, p], j) => { if (whys[j]) rejected.push({ path: p, reason: whys[j] }); else want.add(p); });
  }

  // 어떤 경로가 이번 요청으로 사라지는지: 직접 골랐거나, 고른 폴더 안에 들어 있거나.
  // (폴더를 고르면 그 안의 파일도 함께 휴지통으로 가므로 반드시 같이 따져야 한다)
  const coveredBy = coverFinder(want);
  // 사본의 지금 상태: 없어짐(gone) · 검사 때 그대로(same) · 그 뒤로 바뀜(changed)
  const stateOf = async (f) => {
    let st;
    try { st = await fsp.lstat(f.path); } catch { return 'gone'; }
    const k = f.mtimeMs != null ? f : known.get(f.path);
    if (!k || k.mtimeMs == null) return 'same';
    return st.size === k.size && st.mtimeMs === k.mtimeMs ? 'same' : 'changed';
  };

  // 중복 묶음의 모든 사본을 한꺼번에 지우는 일은 막는다: 살아남는 사본이 꼭 하나는 있어야 한다.
  for (const g of dupGroups) {
    if (!g.files.some((f) => coveredBy(f.path))) continue;
    const states = await Promise.all(g.files.map(stateOf));
    const alive = g.files.filter((_, i) => states[i] !== 'gone').map((f) => f.path);
    // 검사 뒤에 고친 파일은 더 이상 "똑같은 사본"이 아니다. 같은 내용이 남는지는 그대로인 사본만으로 따진다
    const same = g.files.filter((_, i) => states[i] === 'same').map((f) => f.path);
    // 이미 사본이 하나만 남은 묶음(앞서 정리했거나 다른 곳에서 지움)은 더 이상 중복이 아니다.
    // 그 파일은 평범한 파일이므로, 사용자가 고르면 지울 수 있어야 한다.
    if (alive.length < 2) continue;
    if (!same.length || same.some((m) => !coveredBy(m))) continue; // 요청과 무관하게 남는 사본이 있음
    // 폴더째 지우겠다고 안내를 보고 확인한 경우에는, 그 안에만 있는 사본까지 지운다
    if (wholeOk && same.every((m) => wholeOk.has(coveredBy(m)))) continue;
    // 남길 사본을 고른다: 파일 하나만 빼면 되는 쪽을 먼저, 그다음 원본으로 추정된 파일
    const direct = same.filter((m) => want.has(m));
    const pick = direct.find((m) => m === g.keep) || direct[0] || (same.includes(g.keep) ? g.keep : same[0]);
    const cover = coveredBy(pick);
    const keptChanged = alive.some((m) => !coveredBy(m)); // 남기려던 파일이 있긴 하지만 내용이 바뀐 경우
    want.delete(cover);
    rejected.push({
      path: cover,
      reason: keptChanged ? '남기기로 한 파일이 검사 뒤에 바뀌어서, 예전 내용이 담긴 사본을 남겨뒀어요. 다시 검사해 주세요'
        : cover === pick ? '같은 파일이 하나는 남아 있어야 해서 남겨뒀어요' : '마지막으로 남은 사본이 이 폴더 안에 있어서 폴더를 남겨뒀어요',
    });
  }
  // 고른 폴더 안에 있는 항목을 따로 또 고른 경우, 폴더 하나로 합친다
  for (const p of want) if (!coveredBy(p, { self: false })) ok.push(p);
  return { ok, rejected };
}

module.exports = { validateDeletion, isInside, coverFinder, HOME_PROTECTED };
