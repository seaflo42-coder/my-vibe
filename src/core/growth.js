'use strict';
// 전체 지도를 잴 때마다 폴더 크기를 짧게 적어 두었다가, 그 사이 어디가 늘었는지 찾는다. 이 맥 안에만 둔다.
const { keyOf } = require('../renderer/maptree');

const DAY = 864e5;
const NOTE = 30e6; // 이보다 작은 폴더는 적어 두지 않는다
const TELL = 100e6; // 이만큼은 늘어야 "늘어난 곳"으로 알린다

/** 마디마다 겹치지 않는 이름: 실제 위치가 있으면 위치, 없으면 #종류 */
function each(kinds, fn) {
  const visit = (x, p, trail) => {
    fn(x, p || `#${trail.join('/')}`, trail);
    for (const c of x.k || []) visit(c, c.at || (p ? `${p}/${c.n}` : null), [...trail, keyOf(c)]);
  };
  for (const k of kinds) visit(k, null, [k.n]);
}

/** 지금 지도를 짧게 적는다 */
function snapshot(map) {
  const sizes = {};
  each(map.kinds, (x, key) => { if (x.s >= NOTE || key[0] === '#') sizes[key] = x.s; });
  return { at: map.at, used: map.used, full: !!map.full, sizes };
}

/** 오래된 기록을 솎는다: 최근 3개, 2주까지는 하루 하나, 그 뒤로는 일주일에 하나씩 12주 */
function thin(list, now = Date.now()) {
  const sorted = [...list].sort((a, b) => b.at - a.at); const seen = new Set();
  return sorted.filter((s, i) => {
    const age = now - s.at; if (age > 98 * DAY) return false;
    const slot = age < 14 * DAY ? `d${Math.floor(s.at / DAY)}` : `w${Math.floor(s.at / (7 * DAY))}`;
    const first = !seen.has(slot); seen.add(slot);
    return i < 3 || first;
  });
}

/** 견준 날을 오늘 기준으로 부르는 말. "어제"는 달력의 어제일 때만 쓴다 */
function dayName(at, now = Date.now()) {
  const d = new Date(at); const start = (ms) => new Date(ms).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(at)) / DAY);
  if (days <= 0) return `오늘 ${d.getHours()}시`;
  return days === 1 ? '어제' : days === 7 ? '지난주' : `${d.getMonth() + 1}월 ${d.getDate()}일`;
}
/** 잰 지 오래된 지도로는 "지금 늘었다"고 말하지 않는다 */
const stale = (at, now = Date.now()) => now - at > 2 * DAY;

/** 처음에 견줄 기록: 일주일 전에 가장 가까운 것. 없으면 가장 오래된 것 */
function pick(list, now) {
  const past = list.filter((s) => s.at < now - 60e3).sort((a, b) => b.at - a.at);
  return past.find((s) => now - s.at >= 6 * DAY) || past[past.length - 1] || null;
}

/**
 * 예전 기록과 견준다.
 * @returns {{at, used, marks: Object<string, number>, spots: Array<{trail, path, g, fresh}>}} marks: 폴더별로 늘거나 준 만큼, spots: 많이 늘어난 곳
 */
function compare(map, old) {
  const marks = {}; const grew = new Map();
  const now = new Set();
  each(map.kinds, (x, key) => {
    now.add(key);
    const was = old.sizes[key];
    if (was === undefined && x.s < NOTE) return;
    const g = x.s - (was || 0); grew.set(x, g);
    if (Math.abs(g) >= 1e6) marks[key] = g;
  });
  const spots = [];
  const dig = (x, p, trail) => {
    let node = x; let at = p; let way = trail;
    for (;;) {
      const g = grew.get(node); let next = null;
      for (const c of node.k || []) if ((grew.get(c) || 0) >= g * 0.6) { next = c; break; }
      if (!next) break;
      at = next.at || (at ? `${at}/${next.n}` : null); way = [...way, keyOf(next)]; node = next;
    }
    // 여러 곳이 나눠 늘었으면 큰 것부터 따로 알린다
    const parts = (node.k || []).filter((c) => (grew.get(c) || 0) >= Math.max(TELL, grew.get(node) * 0.2));
    if (parts.length > 1) { for (const c of parts) dig(c, c.at || (at ? `${at}/${c.n}` : null), [...way, keyOf(c)]); return; }
    spots.push({ trail: way, path: at, g: grew.get(node), fresh: old.sizes[at || `#${way.join('/')}`] === undefined });
  };
  for (const k of map.kinds) if ((grew.get(k) || 0) >= TELL) dig(k, null, [k.n]);
  spots.sort((a, b) => b.g - a.g);
  return { at: old.at, used: old.used, marks, spots: spots.slice(0, 8), partial: !!map.full !== !!old.full };
}

module.exports = { snapshot, thin, pick, compare, dayName, stale, NOTE, TELL };
