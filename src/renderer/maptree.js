'use strict';
/* 전체 지도의 나무를 다루는 규칙. 앱 본체와 화면이 함께 쓴다.
   마디: { n 이름, s 크기, c 파일 수, d 폴더, p 꾸러미, k 자식들, r [개수, 크기] 작은 항목, at 실제 위치, t 쉬운 이름, w 설명, i 정보뿐 } */
((root) => {
  const keyOf = (x) => x.at || x.n;
  /** 자리(열쇠의 줄)를 따라 내려간 마디들. 없어진 자리는 그 앞까지만 */
  function follow(kinds, trail) {
    const out = []; let list = kinds; let base = null;
    for (const key of trail) {
      const x = (list || []).find((y) => keyOf(y) === key);
      if (!x) break;
      base = x.at || (base ? `${base}/${x.n}` : null);
      out.push({ node: x, path: base }); list = x.k;
    }
    return out;
  }
  /** 실제 위치로 마디를 찾는다. 지도에 따로 나오지 않는 작은 파일이면 담고 있는 폴더까지만 (exact: false) */
  function find(kinds, p) {
    let best = null;
    const roots = (x, chain) => {
      for (const c of x.k || []) {
        if (!c.at) continue;
        if (p === c.at || p.startsWith(c.at + '/')) { if (!best || c.at.length > best.at.length) best = { at: c.at, chain: [...chain, c] }; roots(c, [...chain, c]); }
      }
    };
    for (const k of kinds) roots(k, [k]);
    if (!best) return null;
    const { chain } = best; let node = chain[chain.length - 1];
    const parts = p.slice(best.at.length).split('/').filter(Boolean);
    for (let i = 0; i < parts.length; i++) {
      const next = (node.k || []).find((x) => !x.at && x.n === parts[i]);
      if (!next) return { chain, exact: false, below: parts.slice(i) };
      chain.push(next); node = next;
    }
    return { chain, exact: true, below: [] };
  }
  /** 치운 것을 지도에서 빼고, 뺀 만큼을 돌려준다. items: [{path, size}] */
  function drop(kinds, items) {
    let sum = 0; let files = 0;
    for (const { path: p, size = 0 } of items) {
      const f = find(kinds, p); if (!f || f.chain[0].n === 'trash') continue;
      const { chain } = f; const last = chain[chain.length - 1]; let s; let c;
      if (f.exact) {
        s = last.s; c = last.c; const up = chain[chain.length - 2];
        up.k = up.k.filter((x) => x !== last); if (!up.k.length) delete up.k;
        chain.pop();
      } else {
        // 꾸러미 안이거나 작은 항목이면 담고 있던 폴더의 크기만 줄인다
        const room = last.p || !last.r ? last.s : last.r[1];
        s = Math.min(size, room); c = Math.min(1, last.c);
        if (last.r) { last.r[0] = Math.max(0, last.r[0] - 1); last.r[1] -= s; if (!last.r[0]) delete last.r; }
      }
      for (const x of chain) { x.s = Math.max(0, x.s - s); x.c = Math.max(0, x.c - c); }
      sum += s; files += c;
    }
    return { s: sum, c: files };
  }
  const api = { keyOf, follow, find, drop };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.MAPTREE = api;
})(typeof window === 'undefined' ? globalThis : window);
