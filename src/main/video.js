'use strict';
// 맥이 그리지 못하는 동영상의 한 장면을 뽑고, 앱 안에서 재생할 수 있게 한다. 파일은 읽기만 한다.
// - webm · mkv · f4v: 앱에 들어 있는 크롬 재생 엔진으로. 안 되면 아래 해독기로
// - avi · wmv · flv 같은 옛날 형식: 말끔에 넣은 해독기(decoder)로
const { BrowserWindow, protocol, nativeImage } = require('electron');
const { Worker } = require('worker_threads');
const crypto = require('crypto');
const fsp = require('fs/promises');
const path = require('path');

const SCHEME = 'malkkeum-video';
const MIME = { webm: 'video/webm', mkv: 'video/x-matroska', f4v: 'video/mp4' };
const OLD = new Set('avi divx wmv asf flv ogv mpg mpeg m2v vob rm rmvb mts m2ts m2t ts mod tod'.split(' '));
const MAYBE = new Set(['ts', 'm2t', 'mod', 'tod', 'rm']); // 다른 뜻으로도 쓰는 확장자(.ts는 프로그램 코드). 열어 보고 동영상일 때만 다룬다
const BIG = 1280; // 한 번만 뽑아 두고 작은 그림은 줄여서 쓴다
const LIMIT = 12000; // 한 파일에 쓰는 시간
const REST = 20000; // 할 일이 없으면 숨은 창을 닫아 메모리를 돌려준다
const KEEP = 48e6; // 기억해 두는 장면의 용량

const extOf = (p) => path.extname(p).slice(1).toLowerCase();
const isVideo = (p) => { const x = extOf(p); return x in MIME || OLD.has(x); };

// ---------- 파일 건네기 ----------
// 화면에는 경로가 아니라 한 번 쓰는 이름표만 준다. 이름표가 없는 파일은 읽을 수 없다
const passes = new Map(); // 이름표 → 경로
function pass(p) {
  const id = crypto.randomBytes(16).toString('hex');
  passes.set(id, p);
  return { id, url: `${SCHEME}://app/v/${id}` };
}

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, stream: true } }]);

/** 요청한 부분만 조금씩 읽어 건넨다. 앞으로 넘기며 볼 때 큰 파일을 통째로 읽지 않는다 */
async function serve(req) {
  const url = new URL(req.url);
  if (url.pathname === '/') return new Response('<!doctype html><meta charset="utf-8">', { headers: { 'content-type': 'text/html', 'content-security-policy': "default-src 'none'; media-src 'self'" } });
  const p = passes.get(url.pathname.slice(3));
  if (!p) return new Response(null, { status: 404 });
  let f;
  try {
    f = await fsp.open(p, 'r');
    const { size } = await f.stat();
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
    let from = 0; let to = size - 1;
    if (m && m[1]) { from = Number(m[1]); if (m[2]) to = Math.min(to, Number(m[2])); } else if (m && m[2]) from = Math.max(0, size - Number(m[2]));
    if (from > to) { await f.close(); return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } }); }
    let at = from; let open = true;
    const shut = () => { if (open) { open = false; f.close().catch(() => {}); } };
    const body = new ReadableStream({
      async pull(c) {
        try {
          const b = Buffer.allocUnsafe(Math.min(256 * 1024, to - at + 1));
          const { bytesRead } = await f.read(b, 0, b.length, at);
          if (!open) return;
          at += bytesRead;
          if (bytesRead) c.enqueue(new Uint8Array(b.buffer, b.byteOffset, bytesRead));
          if (!bytesRead || at > to) { shut(); c.close(); }
        } catch (e) { shut(); try { c.error(e); } catch { /* 이미 닫힘 */ } }
      },
      cancel: shut,
    }, { highWaterMark: 1 });
    return new Response(body, {
      status: m ? 206 : 200,
      headers: { 'content-type': MIME[extOf(p)] || 'application/octet-stream', 'accept-ranges': 'bytes', 'cache-control': 'no-store', 'content-length': String(to - from + 1), ...(m ? { 'content-range': `bytes ${from}-${to}/${size}` } : null) },
    });
  } catch {
    if (f) f.close().catch(() => {});
    return new Response(null, { status: 404 });
  }
}
const start = () => protocol.handle(SCHEME, serve);

// ---------- 한 장면 뽑기 ----------
/* 숨은 창 안에서 도는 코드. 앞부분은 까만 화면이나 제목일 때가 많아 조금 지난 곳을 보고,
   한 가지 색뿐이면 다른 곳을 더 찾아본다 */
function grabInPage(src, max) {
  const v = document.createElement('video');
  const wait = (ev, ms) => new Promise((ok) => {
    const end = (r) => { clearTimeout(t); v.removeEventListener(ev, yes); v.removeEventListener('error', no); ok(r); };
    const yes = () => end(true); const no = () => end(false);
    const t = setTimeout(no, ms);
    v.addEventListener(ev, yes); v.addEventListener('error', no);
  });
  const small = new OffscreenCanvas(24, 24).getContext('2d', { willReadFrequently: true });
  /** 그림이 얼마나 다채로운지. 까맣거나 한 가지 색이면 0에 가깝다 */
  const rich = () => {
    small.drawImage(v, 0, 0, 24, 24);
    const d = small.getImageData(0, 0, 24, 24).data;
    let sum = 0; let sq = 0;
    for (let i = 0; i < d.length; i += 4) { const y = d[i] * 0.3 + d[i + 1] * 0.59 + d[i + 2] * 0.11; sum += y; sq += y * y; }
    const n = d.length / 4;
    return Math.sqrt(Math.max(0, sq / n - (sum / n) ** 2));
  };
  return (async () => {
    v.muted = true; v.preload = 'auto';
    const ready = wait('loadeddata', 8000);
    v.src = src;
    if (!(await ready) || !v.videoWidth) return null;
    const k = Math.min(1, max / Math.max(v.videoWidth, v.videoHeight));
    const c = new OffscreenCanvas(Math.max(1, Math.round(v.videoWidth * k)), Math.max(1, Math.round(v.videoHeight * k)));
    const g = c.getContext('2d');
    const long = Number.isFinite(v.duration) ? v.duration : 0;
    let best = -1;
    for (const t of long ? [long * 0.1, long * 0.3, long * 0.5, 0] : [0, 1, 3]) {
      if (t || best >= 0) { const there = wait('seeked', 2500); v.currentTime = t; if (!(await there)) { if (v.error) break; continue; } }
      const r = rich();
      if (r > best) { best = r; g.drawImage(v, 0, 0, c.width, c.height); }
      if (r > 12) break;
    }
    if (best < 0) return null;
    const b = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.86 })).arrayBuffer());
    let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));
    return btoa(s);
  })().finally(() => { v.removeAttribute('src'); v.load(); });
}

let page = null; // 숨은 창
let rest = null;
async function openPage() {
  if (page && !page.isDestroyed()) return page;
  const w = new BrowserWindow({ show: false, width: 320, height: 240, skipTaskbar: true, focusable: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false } });
  page = w;
  w.webContents.setAudioMuted(true);
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  w.on('closed', () => { if (page === w) page = null; });
  await w.loadURL(`${SCHEME}://app/`);
  return w;
}
/** 앱 창이 닫힐 때: 기다리던 것도 모두 그만둔다. 숨은 창이 다시 열려 앱이 안 꺼지는 일이 없게 */
function quit() {
  stop();
  for (const j of line.splice(0)) j.done(null);
  cut = busy;
  drop(); close();
}
function close() {
  clearTimeout(rest);
  if (page && !page.isDestroyed()) page.destroy();
  page = null;
}

async function grab(p) {
  const { id, url } = pass(p);
  let timer;
  try {
    const w = await openPage();
    const gone = new Promise((_ok, no) => { // 먼저 끝나는 쪽을 따른다
      timer = setTimeout(() => no(new Error('시간 초과')), LIMIT);
      w.webContents.once('render-process-gone', () => no(new Error('재생 엔진 멈춤')));
      w.webContents.once('destroyed', () => no(new Error('창이 닫힘')));
    });
    const b64 = await Promise.race([w.webContents.executeJavaScript(`(${grabInPage})(${JSON.stringify(url)}, ${BIG})`), gone]);
    return b64 ? Buffer.from(b64, 'base64') : null;
  } catch {
    close(); // 멈춘 창은 버리고 다음 파일은 새 창에서
    return null;
  } finally {
    clearTimeout(timer); passes.delete(id);
  }
}

const shots = new Map(); // 파일 → 장면(JPEG). 뽑을 수 없던 파일은 null로 적어 다시 애쓰지 않는다
let bytes = 0;
const line = []; // 기다리는 파일
let busy = false;
let cut = false; // 뽑는 도중에 앱 창이 닫혔는지
async function work() {
  if (busy) return;
  busy = true; clearTimeout(rest);
  while (line.length) {
    const job = line.pop(); // 방금 화면에 나온 것부터
    let data = extOf(job.p) in MIME ? await grab(job.p) : null;
    if (!data && !cut) data = await decode(job.p).catch(() => null);
    if (cut) { cut = false; job.done(null); continue; } // 도중에 닫힌 것은 '뽑을 수 없음'으로 적어 두지 않는다
    shots.set(job.key, data); bytes += data ? data.length : 0;
    while (bytes > KEEP || shots.size > 3000) { const [k, d] = shots.entries().next().value; shots.delete(k); bytes -= d ? d.length : 0; }
    job.done(data);
  }
  busy = false;
  rest = setTimeout(() => { close(); drop(); }, REST); rest.unref();
}
const waiting = new Map(); // 같은 파일을 크기만 달리 부탁하면 한 번만 뽑는다
// ---------- 해독기 ----------
let desk = null; // 한 장면을 뽑는 작업자
let handed = null; // 맡긴 일이 끝나면 부를 것
function drop() { const w = desk; desk = null; if (w) w.terminate(); if (handed) handed(null); }
/** 해독기로 한 장면. 오래 걸리면 작업자를 끄고 포기한다 */
async function decode(p) {
  if (!desk) {
    const w = desk = new Worker(path.join(__dirname, 'decoder/worker.js'), { workerData: { mode: 'still' } });
    w.unref();
    w.on('message', (v) => { if (desk === w && handed) handed(v); });
    for (const e of ['error', 'exit']) w.on(e, () => { if (desk === w) drop(); });
  }
  const s = await new Promise((done) => {
    const timer = setTimeout(drop, LIMIT);
    handed = (v) => { clearTimeout(timer); handed = null; done(v); };
    desk.postMessage({ path: p, max: BIG });
  });
  return s ? nativeImage.createFromBitmap(Buffer.from(s.data), { width: s.w, height: s.h }).toJPEG(86) : null;
}
/** 방송용 동영상은 188(또는 192)바이트마다 같은 표시가 있다. 프로그램 코드(.ts)를 헛되이 열지 않는다 */
async function beats(p) {
  const f = await fsp.open(p, 'r').catch(() => null);
  if (!f) return false;
  try { const b = Buffer.alloc(400); await f.read(b, 0, 400, 0); return (b[0] === 0x47 && b[188] === 0x47) || (b[4] === 0x47 && b[196] === 0x47); } catch { return false; } finally { await f.close().catch(() => {}); }
}

/** 동영상의 한 장면(JPEG). 읽을 수 없는 동영상이면 null */
async function still(p) {
  if (!isVideo(p)) return null;
  const st = await fsp.stat(p).catch(() => null);
  if (!st || !st.isFile() || !st.size || st.blocks === 0) return null; // iCloud에만 있는 파일은 내려받지 않는다
  const key = `${st.size}:${st.mtimeMs}:${p}`;
  if (shots.has(key)) return shots.get(key);
  if (extOf(p) === 'ts' && !(await beats(p))) return null;
  if (!waiting.has(key)) waiting.set(key, new Promise((done) => { line.push({ p, key, done }); work(); }).finally(() => waiting.delete(key)));
  return waiting.get(key);
}

// ---------- 앱 안에서 재생 ----------
let playing = null;
/** 재생할 방법. url이 있으면 크롬 엔진, 없으면 해독기로 튼다. quiet는 크롬 엔진이 소리를 못 내는 파일. 한 번에 한 파일만 재생한다 */
async function play(p) {
  stop();
  const st = await fsp.stat(p).catch(() => null);
  if (!st || !st.isFile() || !st.size || st.blocks === 0) return null;
  if (!(extOf(p) in MIME)) return MAYBE.has(extOf(p)) && !(await still(p)) ? null : { url: null, quiet: false };
  playing = pass(p);
  return { url: playing.url, quiet: await quiet(p) };
}
const films = new Map(); // 번호 → 풀고 있는 작업자
/** 해독기로 풀기 시작한다. 푼 그림과 소리는 to로 보낸다. want: 2 소리만, 3 그림과 소리 */
function film(id, p, want, to) {
  const w = new Worker(path.join(__dirname, 'decoder/worker.js'), { workerData: { mode: 'play', path: p, want: want === 2 ? 2 : 3 } });
  w.unref(); films.set(id, w);
  w.on('message', (m) => { if (films.get(id) === w) to({ id, ...m }); });
  w.on('error', () => { if (films.get(id) === w) { films.delete(id); to({ id, t: 'cannot' }); } });
}
function ask(id, m) { const w = films.get(id); if (w) w.postMessage(m); }
function endFilm(id) { const w = films.get(id); films.delete(id); if (w) w.terminate(); }
function stop() {
  if (playing) passes.delete(playing.id);
  playing = null;
  for (const id of [...films.keys()]) endFilm(id);
}
/** 돌비 · DTS 소리만 든 파일은 크롬 엔진이 소리를 못 낸다. 앞부분에 적힌 소리 형식을 본다 */
async function quiet(p) {
  const f = await fsp.open(p, 'r').catch(() => null);
  if (!f) return false;
  try {
    const b = Buffer.alloc(1 << 20);
    const { bytesRead } = await f.read(b, 0, b.length, 0);
    const t = b.toString('latin1', 0, bytesRead);
    return /A_(E?AC3|DTS|TRUEHD|MLP)/.test(t) && !/A_(AAC|OPUS|VORBIS|MPEG\/L3|FLAC|PCM)/.test(t);
  } catch { return false; } finally { await f.close().catch(() => {}); }
}

module.exports = { isVideo, start, still, play, film, ask, endFilm, stop, quit };
