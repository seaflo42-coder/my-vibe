'use strict';
// 동영상 해독기(decoder.wasm)를 불러 파일 하나를 연다. 만드는 방법과 원본은 tools/decoder에 있다.
// 해독기는 여기서 건네는 파일 내용만 읽을 수 있고, 다른 파일이나 인터넷에는 닿지 못한다.
const fs = require('fs');
const path = require('path');

let mod = null;
const load = () => mod || (mod = new WebAssembly.Module(fs.readFileSync(path.join(__dirname, 'decoder.wasm'))));

/** want: 1 그림, 2 소리, 3 둘 다. 열 수 없으면 null */
function openClip(file, want) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  let x;
  const bytes = () => new Uint8Array(x.memory.buffer);
  const view = () => new DataView(x.memory.buffer);
  const calm = { // 해독기가 찾는 운영체제 기능. 쓸 수 있는 것은 시계뿐이다
    clock_time_get: (_id, _p, at) => { view().setBigUint64(at, BigInt(Math.round(performance.now() * 1e6)), true); return 0; },
    environ_sizes_get: (n, len) => { view().setUint32(n, 0, true); view().setUint32(len, 0, true); return 0; },
    environ_get: () => 0,
    proc_exit: () => { throw new Error('해독기 멈춤'); },
  };
  const host = {
    read: (to, len, at) => { try { return fs.readSync(fd, bytes(), to, len, at); } catch { return -1; } },
  };
  const close = () => { if (fd != null) { try { fs.closeSync(fd); } catch { /* 이미 닫힘 */ } fd = null; } };
  try {
    const m = load();
    const need = {};
    for (const i of WebAssembly.Module.imports(m)) (need[i.module] = need[i.module] || {})[i.name] = i.module === 'host' ? host[i.name] : calm[i.name] || (() => 52); // 52: 없는 기능
    x = new WebAssembly.Instance(m, need).exports;
    if (x._initialize) x._initialize();
    const { size } = fs.fstatSync(fd);
    if (x.mk_open(size, want) !== 0) { close(); return null; }
  } catch { close(); return null; }

  const copy = (at, n) => x.memory.buffer.slice(at, at + n);
  const ratio = x.mk_ratio();
  return {
    close,
    duration: x.mk_duration(),
    width: Math.round(x.mk_width() * ratio),
    height: x.mk_height(),
    sound: !!x.mk_sound(),
    mute: !!x.mk_mute(),
    seek: (t, exact, back = 0) => x.mk_seek(t, exact ? 1 : 0, back) === 0,
    /** 1 그림, 2 소리, 0 끝, 음수면 더 읽을 수 없음 */
    next: () => x.mk_next(),
    time: (kind) => x.mk_time(kind),
    picture() {
      const w = x.mk_fw(); const h = x.mk_fh(); const at = x.mk_picture() >>> 0;
      return at ? { w, h, hd: !!x.mk_hd(), data: copy(at, w * h + 2 * ((w + 1) >> 1) * ((h + 1) >> 1)) } : null;
    },
    wave() {
      const at = x.mk_wave() >>> 0; const n = x.mk_samples();
      return at && n ? { n, rate: x.mk_rate(), data: copy(at, n * 8) } : null;
    },
    /** 그림이 얼마나 다채로운지. 까맣거나 한 가지 색이면 0에 가깝다 */
    rich() {
      const w = x.mk_fw(); const h = x.mk_fh(); const at = x.mk_picture() >>> 0;
      if (!at) return -1;
      const b = bytes(); let sum = 0; let sq = 0; let n = 0;
      for (let i = 0; i < 24; i++) for (let k = 0; k < 24; k++) { const y = b[at + Math.floor((i + 0.5) * h / 24) * w + Math.floor((k + 0.5) * w / 24)]; sum += y; sq += y * y; n++; }
      return Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
    },
    /** 긴 쪽이 max를 넘지 않는 그림(BGRA) */
    shot(max) {
      const fw = x.mk_fw() * ratio; const fh = x.mk_fh(); const k = Math.min(1, max / Math.max(fw, fh));
      const w = Math.max(1, Math.round(fw * k)); const h = Math.max(1, Math.round(fh * k));
      const at = x.mk_shot(w, h) >>> 0;
      return at ? { w, h, data: copy(at, w * h * 4) } : null;
    },
  };
}

/** 미리보기에 쓸 한 장면. 앞부분은 까만 화면이 많아 조금 지난 곳부터 보고, 밋밋하면 다른 곳을 찾는다 */
function stillOf(file, max) {
  const c = openClip(file, 1);
  if (!c) return null;
  try {
    let best = -1; let out = null; let tried = false;
    const d = c.duration;
    for (const t of d > 0 ? [0.1, 0.3, 0.5, 0] : [0, 1, 3]) {
      const at = d > 0 ? d * t : t;
      if (at && !c.seek(at, d > 0 && d < 20)) continue;
      if (!at && tried) c.seek(0, false);
      tried = true;
      if (c.next() !== 1) continue;
      const r = c.rich();
      if (r > best) { const s = c.shot(max); if (s) { best = r; out = s; } }
      if (r > 12) break;
    }
    // 온전한 장면이 앞에 하나뿐인 짧은 파일: 처음부터 이어서 풀며 찾는다
    if (best < 4) { c.seek(0, false); for (let i = 0; i < 150 && c.next() === 1; i++) if (i % 5 === 4) { const r = c.rich(); if (r > best) { const s = c.shot(max); if (s) { best = r; out = s; } } if (r > 12) break; } }
    return out;
  } catch { return null; } finally { c.close(); }
}

module.exports = { openClip, stillOf };
