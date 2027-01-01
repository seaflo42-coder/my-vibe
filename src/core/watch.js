'use strict';
// 메뉴 막대에서 지켜보기: 언제 알릴지, 메뉴에 무엇을 적을지 정한다. 지우는 일은 여기에도, 메뉴에도 없다.
const STEPS = [10, 20, 50, 100]; // 고를 수 있는 기준 (GB)
const REST = 2e9; // 기준을 막 넘나들 때 알림이 되풀이되지 않게 두는 여유

/** 짧은 용량 표시. 메뉴 막대는 좁아서 소수점은 10GB보다 작을 때만 쓴다 */
const short = (n) => (n >= 1e12 ? `${(n / 1e12).toFixed(1)}TB` : n >= 9.95e9 ? `${Math.round(n / 1e9)}GB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)}GB` : `${Math.max(0, Math.round(n / 1e6))}MB`);

/**
 * 남은 공간을 보고 알릴지 정한다. 모자라지면 한 번, 그 뒤 절반으로 줄 때마다 한 번 더 알린다.
 * @param {{at: number, told: number|null}} was at: 기준(GB) · told: 마지막으로 알렸을 때의 남은 공간
 */
function judge(was, free) {
  const line = was.at * 1e9; const told = was.told == null ? null : was.told;
  if (free < line) return told === null || free < told / 2 ? { low: true, tell: true, told: free } : { low: true, tell: false, told };
  if (free < line + REST) return { low: false, tell: false, told }; // 기준 바로 위: 아직 잊지 않는다
  return { low: false, tell: false, told: null };
}

/** 메뉴 막대에 적을 글자 */
const title = (s) => (s.total ? (s.low ? `${short(s.free)} 부족` : short(s.free)) : '');
/** 늘어난 곳 한 줄. 알릴 만큼 늘지 않았으면 null */
function grewLine(g) {
  if (!g || !(g.diff >= 1e9)) return null;
  return `${g.day}보다 ${short(g.diff)} 늘었어요${g.name ? ` · 대부분 ${g.name}` : ''}`;
}
/** 메뉴의 내용. id는 누르면 할 일 */
function menu(s) {
  const grew = grewLine(s.grew);
  return [
    { id: 'free', label: s.total ? `남은 공간 ${short(s.free)} · 전체 ${short(s.total)}` : '남은 공간을 읽지 못했어요', enabled: false },
    s.low && { id: 'reco', label: '공간이 부족해요 · 정리하러 가기' },
    grew && { id: 'map', label: grew },
    s.update && { id: 'update', label: `새 버전 ${s.update} 내려받기` },
    { type: 'separator' },
    { id: 'open', label: '말끔 열기' },
    !grew && { id: 'map', label: '전체 지도 보기' },
    { type: 'separator' },
    { id: 'line', label: '알려줄 기준', submenu: STEPS.map((n) => ({ id: `at:${n}`, label: `${n}GB보다 적을 때`, type: 'radio', checked: s.at === n })) },
    { id: 'off', label: '지켜보기 끄기' },
    { type: 'separator' },
    { id: 'quit', label: '말끔 끝내기' },
  ].filter(Boolean);
}
/** 알림에 적을 글 */
function notice(s) { const g = grewLine(s.grew); return { title: `남은 공간이 ${short(s.free)}예요`, body: g ? `${g}. 누르면 무엇이 차지하는지 보여드려요.` : '누르면 무엇을 정리할 수 있는지 보여드려요.' }; }

/** 새 버전이 나왔을 때의 알림 */
const updateNotice = (v) => ({ title: `말끔 새 버전 ${v}`, body: '누르면 내려받기 페이지를 열어요. 새 설치 파일을 받아 덮어쓰면 돼요.' });

/** 저장해 둔 설정. 이상한 값은 기본값으로 */
function clean(v) { const o = v && typeof v === 'object' ? v : {}; return { on: o.on === true, at: STEPS.includes(o.at) ? o.at : 20, told: Number.isFinite(o.told) ? o.told : null }; }

module.exports = { STEPS, short, judge, title, menu, notice, updateNotice, grewLine, clean };
