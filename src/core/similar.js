'use strict';
// 비슷한 사진 찾기: 사진을 16×16칸으로 줄여 밝기 무늬와 색을 견준다.
//  1) 밝기 무늬(칸마다 오른쪽보다 밝은지)로 후보를 빠르게 추리고
//  2) 칸마다 색 차이를 재서 확인한다
// 사진 자체를 지울지는 판단하지 않는다. 비슷한 것끼리 나란히 보여주기만 한다.

const SIDE = 16;
const PIX = SIDE * SIDE * 3; // 사진 한 장의 요약 크기 (768바이트)
const ROWS = SIDE;           // 무늬는 줄마다 15비트씩, 모두 240비트
const MAX_GROUP = 30;        // 이보다 많이 이어지면 영상 프레임 같은 연속 이미지로 본다
const PHOTO_EXTS = new Set(['jpg', 'jpeg', 'jpe', 'jfif', 'png', 'heic', 'heif', 'webp', 'avif', 'tif', 'tiff', 'bmp']);
// 견주는 기준: same = 거의 똑같은 사진, near = 이어서 찍은 비슷한 사진까지
const LEVELS = { same: { bits: 10, mean: 4, cell: 26 }, near: { bits: 26, mean: 11, cell: 70 } };

/** 32×32 그림(파랑·초록·빨강·투명도 순서)을 16×16 색 요약으로 줄인다. 투명한 곳은 회색으로 본다. */
function shrink(bgra) {
  if (bgra.length !== 32 * 32 * 4) return null;
  const out = new Uint8Array(PIX);
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      let r = 0; let g = 0; let b = 0;
      for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const i = ((y * 2 + dy) * 32 + x * 2 + dx) * 4;
        const back = (255 - bgra[i + 3]) / 2;
        b += bgra[i] + back; g += bgra[i + 1] + back; r += bgra[i + 2] + back;
      }
      const o = (y * SIDE + x) * 3;
      out[o] = Math.min(255, r / 4); out[o + 1] = Math.min(255, g / 4); out[o + 2] = Math.min(255, b / 4);
    }
  }
  return out;
}

/** 색 요약 → 줄마다의 밝기 무늬와, 무늬가 있는 사진인지(단색에 가까우면 false) */
function pattern(px, at = 0) {
  const lum = new Float32Array(SIDE * SIDE);
  let sum = 0;
  for (let i = 0; i < lum.length; i++) { const o = at + i * 3; lum[i] = px[o] * 0.3 + px[o + 1] * 0.59 + px[o + 2] * 0.11; sum += lum[i]; }
  const avg = sum / lum.length;
  let dev = 0;
  for (const v of lum) dev += (v - avg) * (v - avg);
  const rows = new Uint16Array(ROWS);
  let ones = 0;
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE - 1; x++) {
      if (lum[y * SIDE + x] > lum[y * SIDE + x + 1] + 2) { rows[y] |= 1 << x; ones++; }
    }
  }
  return { rows, detailed: Math.sqrt(dev / lum.length) > 7 && ones >= 12 };
}

/** 맥이 사진을 열지 못했을 때 대신 주는 파일 아이콘과 같은 그림인지. stock: 그 확장자 아이콘의 색 요약 */
function isStock(px, stock) {
  if (!px || !stock) return false;
  let sum = 0;
  for (let i = 0; i < PIX; i++) sum += Math.abs(px[i] - stock[i]);
  return sum / PIX < 2;
}

const POP = new Uint8Array(1 << 15);
for (let i = 1; i < POP.length; i++) POP[i] = POP[i >> 1] + (i & 1);

/**
 * @param {Array<{path:string,size:number,mtimeMs:number,ratio:number}>} items
 * @param {Uint8Array} pixels 모든 사진의 색 요약을 차례로 이어 붙인 것 (한 장에 PIX바이트)
 * @param {'same'|'near'} level
 * @returns {{groups:number[][], frames:number}} 묶음마다 사진 번호 목록, 그리고 연속 이미지로 보고 뺀 장수
 */
function groupSimilar(items, pixels, level = 'same') {
  const lim = LEVELS[level] || LEVELS.same;
  const n = items.length;
  const rows = new Uint16Array(n * ROWS);
  const ok = new Uint8Array(n);
  const bands = Array.from({ length: ROWS }, () => new Map());
  for (let i = 0; i < n; i++) {
    const p = pattern(pixels, i * PIX);
    if (!p.detailed) continue; // 단색 배경 같은 그림은 서로 우연히 같아 보여서 견주지 않는다
    ok[i] = 1;
    rows.set(p.rows, i * ROWS);
    for (let r = 0; r < ROWS; r++) {
      if (POP[p.rows[r]] < 2) continue; // 무늬가 거의 없는 줄은 후보를 추리는 데 도움이 안 된다
      const m = bands[r]; const list = m.get(p.rows[r]);
      if (list) list.push(i); else m.set(p.rows[r], [i]);
    }
  }
  const close = (a, b) => {
    const ra = items[a].ratio; const rb = items[b].ratio;
    if (ra && rb && Math.abs(ra - rb) > 0.05 * Math.max(ra, rb)) return false; // 가로세로 비율이 다르면 다른 사진
    let bits = 0;
    for (let r = 0; r < ROWS; r++) { bits += POP[rows[a * ROWS + r] ^ rows[b * ROWS + r]]; if (bits > lim.bits) return false; }
    let sum = 0;
    for (let k = 0, x = a * PIX, y = b * PIX; k < PIX; k++) {
      const d = Math.abs(pixels[x + k] - pixels[y + k]);
      if (d > lim.cell) return false;
      sum += d;
    }
    return sum / PIX <= lim.mean;
  };
  // 용량이 큰 사진부터 기준으로 삼는다. 기준 사진과 직접 비슷한 것만 묶어, 조금씩 다른 사진이 꼬리를 물고 이어지지 않게 한다
  const order = Array.from({ length: n }, (_, i) => i).filter((i) => ok[i]).sort((a, b) => items[b].size - items[a].size);
  const taken = new Uint8Array(n);
  const seen = new Int32Array(n).fill(-1);
  const groups = [];
  let frames = 0;
  for (const a of order) {
    if (taken[a]) continue;
    const g = [a];
    for (let r = 0; r < ROWS; r++) {
      const list = bands[r].get(rows[a * ROWS + r]);
      if (!list || list.length > 4000) continue;
      for (const b of list) {
        if (b === a || taken[b] || seen[b] === a) continue;
        seen[b] = a;
        if (close(a, b)) g.push(b);
      }
    }
    if (g.length < 2) continue;
    for (const i of g) taken[i] = 1;
    if (g.length > MAX_GROUP) frames += g.length; else groups.push(g);
  }
  return { groups, frames };
}

/** 묶음에서 남길 사진: 저장소 안의 것 → 화소가 많은 것 → 용량이 큰 것 → 먼저 찍은 것 */
function pickBest(files) {
  const area = (f) => (f.w || 0) * (f.h || 0);
  return [...files].sort((a, b) => (a.repo ? 0 : 1) - (b.repo ? 0 : 1) || area(b) - area(a) || b.size - a.size || a.mtimeMs - b.mtimeMs)[0];
}

module.exports = { PIX, PHOTO_EXTS, MAX_GROUP, shrink, pattern, isStock, groupSimilar, pickBest };
