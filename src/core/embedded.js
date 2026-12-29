'use strict';
// 디자인 · 문서 파일 속에 함께 저장된 대표 이미지를 꺼낸다 (피그마, 스케치, 한글 문서 등).
// 맥이 스스로 미리보기를 그리지 못하는 종류만 다룬다. 파일은 읽기만 하고, 필요한 부분만 읽는다.
// 남이 만든 파일을 읽는 것이므로 적힌 크기를 믿지 않는다: 읽는 양과 푸는 양에 모두 한도를 둔다.
const fsp = require('fs/promises');
const zlib = require('zlib');
const { promisify } = require('util');

const inflateRaw = promisify(zlib.inflateRaw);
const gunzip = promisify(zlib.gunzip);
const deflate = promisify(zlib.deflate);

const MB = 1024 * 1024;
const MAX_IMAGE = 40 * MB; // 꺼낸 그림 하나의 한도
const SCAN = 16 * MB;      // 표시를 찾아 훑는 앞뒤 길이

/** 그림의 종류를 첫 글자들로 알아낸다. 그림이 아니면 null */
function mimeOf(b) {
  if (!b || b.length < 12) return null;
  if (b.readUInt32BE(0) === 0x89504e47) return 'image/png';
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  const s = b.toString('latin1', 0, 12);
  if (s.startsWith('GIF8')) return 'image/gif';
  if (s.startsWith('BM')) return 'image/bmp';
  if (s.startsWith('RIFF') && s.endsWith('WEBP')) return 'image/webp';
  return null;
}
const image = (data) => { const mime = mimeOf(data); return mime ? { mime, data } : null; };

async function readAt(f, pos, len) {
  if (!(pos >= 0) || !(len > 0) || pos >= f.size) return Buffer.alloc(0);
  const buf = Buffer.allocUnsafe(Math.min(len, f.size - pos));
  const { bytesRead } = await f.fh.read(buf, 0, buf.length, pos);
  return buf.subarray(0, bytesRead);
}

// ---------- 여러 파일을 묶은 형식 (zip) ----------
async function zipList(f) {
  const tail = await readAt(f, Math.max(0, f.size - 65557), 65557);
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > tail.length) return [];
  const len = tail.readUInt32LE(end + 12);
  const at = tail.readUInt32LE(end + 16);
  if (len > 32 * MB || at === 0xffffffff) return [];
  const dir = await readAt(f, at, len);
  const out = [];
  for (let i = 0; i + 46 <= dir.length && dir.readUInt32LE(i) === 0x02014b50;) {
    const n = dir.readUInt16LE(i + 28);
    out.push({ name: dir.toString('utf8', i + 46, i + 46 + n), method: dir.readUInt16LE(i + 10), packed: dir.readUInt32LE(i + 20), size: dir.readUInt32LE(i + 24), at: dir.readUInt32LE(i + 42) });
    i += 46 + n + dir.readUInt16LE(i + 30) + dir.readUInt16LE(i + 32);
  }
  return out;
}
async function zipRead(f, e) {
  if (!e || !e.size || e.size > MAX_IMAGE || e.packed > MAX_IMAGE) return null;
  const head = await readAt(f, e.at, 30);
  if (head.length < 30 || head.readUInt32LE(0) !== 0x04034b50) return null;
  const data = await readAt(f, e.at + 30 + head.readUInt16LE(26) + head.readUInt16LE(28), e.packed);
  if (e.method === 0) return data;
  return e.method === 8 ? inflateRaw(data, { maxOutputLength: MAX_IMAGE }) : null;
}
/** 이름이 맞는 첫 그림. want는 좋은 것부터 */
const fromZip = (...want) => async (f) => {
  const list = await zipList(f);
  for (const re of want) {
    for (const e of list.filter((x) => re.test(x.name)).slice(0, 3)) {
      const got = image(await zipRead(f, e));
      if (got) return got;
    }
  }
  return null;
};

/** 전자책 표지: 목차 파일에 표지라고 적힌 그림, 없으면 이름에 cover가 든 그림 */
async function epub(f) {
  const list = await zipList(f);
  const text = async (e) => { const b = e && e.size < 4 * MB ? await zipRead(f, e) : null; return b ? b.toString('utf8') : ''; };
  const find = (n) => list.find((e) => e.name === n);
  const opf = (await text(find('META-INF/container.xml'))).match(/full-path="([^"]+\.opf)"/i);
  const names = [];
  if (opf) {
    const xml = await text(find(opf[1]));
    const items = xml.match(/<item\b[^>]*>/gi) || [];
    const id = (xml.match(/<meta\b[^>]*name="cover"[^>]*>/i) || [''])[0].match(/content="([^"]+)"/i);
    const cover = items.find((t) => /properties="[^"]*cover-image/i.test(t)) || (id && items.find((t) => t.includes(`id="${id[1]}"`)));
    const href = cover && cover.match(/href="([^"]+)"/i);
    if (href) { let h = href[1]; try { h = decodeURIComponent(h); } catch { /* 적힌 그대로 */ } names.push(opf[1].slice(0, opf[1].lastIndexOf('/') + 1) + h); }
  }
  for (const e of [...names.map(find), ...list.filter((x) => /cover[^/]*\.(jpe?g|png|gif|webp)$/i.test(x.name)).slice(0, 2)]) {
    const got = e && image(await zipRead(f, e));
    if (got) return got;
  }
  return null;
}
/** 만화책: 이름순으로 첫 장 */
async function cbz(f) {
  const pages = (await zipList(f)).filter((e) => /\.(jpe?g|png|gif|webp|bmp)$/i.test(e.name) && !/(^|\/)(\._|__MACOSX)/.test(e.name));
  pages.sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  return image(await zipRead(f, pages[0]));
}

// ---------- 한글 문서 (hwp): 작은 디스크처럼 생긴 형식에서 'PrvImage'를 찾는다 ----------
async function hwp(f) {
  const head = await readAt(f, 0, 512);
  if (head.length < 512 || head.readUInt32BE(0) !== 0xd0cf11e0) return null;
  const sec = 1 << head.readUInt16LE(30);
  if (sec !== 512 && sec !== 4096) return null;
  const sector = (n) => readAt(f, (n + 1) * sec, sec);
  const END = 0xfffffffa; // 이보다 크면 끝이거나 빈 칸
  const fatAt = [];
  for (let i = 0; i < 109; i++) { const n = head.readUInt32LE(76 + i * 4); if (n < END) fatAt.push(n); }
  for (let n = head.readUInt32LE(68), k = 0; n < END && k < 200; k++) {
    const b = await sector(n);
    if (b.length < sec) break;
    for (let i = 0; i < sec / 4 - 1; i++) { const x = b.readUInt32LE(i * 4); if (x < END) fatAt.push(x); }
    n = b.readUInt32LE(sec - 4);
  }
  const fat = Buffer.concat(await Promise.all(fatAt.slice(0, 4096).map(sector)));
  const chain = async (start, size) => {
    const parts = []; let got = 0;
    for (let n = start; n < END && got < size && got < MAX_IMAGE; n = n * 4 + 4 <= fat.length ? fat.readUInt32LE(n * 4) : END) {
      const b = await sector(n);
      if (!b.length) break;
      parts.push(b); got += b.length;
    }
    return Buffer.concat(parts).subarray(0, size);
  };
  const dir = await chain(head.readUInt32LE(48), 4 * MB);
  let root = null; let hit = null;
  for (let i = 0; i + 128 <= dir.length; i += 128) {
    const n = dir.readUInt16LE(i + 64);
    const e = { name: n >= 2 && n <= 64 ? dir.toString('utf16le', i, i + n - 2) : '', type: dir[i + 66], start: dir.readUInt32LE(i + 116), size: dir.readUInt32LE(i + 120) };
    if (e.type === 5) root = e; else if (e.name === 'PrvImage') hit = e;
  }
  if (!hit || !hit.size || hit.size > MAX_IMAGE) return null;
  if (hit.size >= 4096 || !root) return image(await chain(hit.start, hit.size));
  // 4KB보다 작은 것은 64바이트 칸으로 잘게 나뉘어 있다
  const mini = await chain(root.start, root.size);
  const mfat = await chain(head.readUInt32LE(60), head.readUInt32LE(64) * sec);
  const parts = [];
  for (let n = hit.start, got = 0; n < END && got < hit.size; got += 64) { parts.push(mini.subarray(n * 64, n * 64 + 64)); n = n * 4 + 4 <= mfat.length ? mfat.readUInt32LE(n * 4) : END; }
  return image(Buffer.concat(parts).subarray(0, hit.size));
}

// ---------- 어도비 파일: 파일 정보 안에 글자로 적힌 작은 그림 ----------
function xmpImages(buf) {
  const out = [];
  for (const tag of ['xmpGImg:image', 'xapGImg:image']) {
    for (let i = buf.indexOf(`<${tag}>`); i >= 0 && out.length < 40; i = buf.indexOf(`<${tag}>`, i + 1)) {
      const from = i + tag.length + 2;
      const to = buf.indexOf(`</${tag}>`, from);
      if (to < 0 || to - from > 8 * MB) break;
      const text = buf.toString('latin1', from, to).replace(/&#x?[0-9a-f]+;|\s+/gi, '');
      i = to;
      if (/[^A-Za-z0-9+/=]/.test(text)) continue; // 인디자인에는 저장하다 조각난 예전 그림도 남아 있다
      const got = image(Buffer.from(text, 'base64'));
      if (got) out.push(got);
    }
  }
  return out;
}
const biggest = (list) => list.reduce((a, b) => (!a || b.data.length > a.data.length ? b : a), null);
async function adobe(f) {
  const head = await readAt(f, 0, SCAN);
  if (head.toString('latin1', 0, 4) === '%PDF') return null; // 일러스트가 PDF로도 저장한 파일은 맥이 훨씬 선명하게 그린다
  // 인디자인은 쪽마다 하나씩 들어 있어 첫 쪽 것을 쓴다
  const first = xmpImages(head)[0];
  if (first || f.size <= SCAN) return first || null;
  const last = xmpImages(await readAt(f, Math.max(SCAN, f.size - SCAN), SCAN))[0];
  if (last || head.readUInt32BE(0) !== 0x0606edf5) return last || null;
  // 큰 인디자인 파일은 가운데에 있을 수 있어 조금씩 겹쳐 가며 마저 찾는다
  for (let at = SCAN - MB; at < Math.min(f.size - SCAN, 256 * MB); at += SCAN - MB) {
    const got = xmpImages(await readAt(f, at, SCAN))[0];
    if (got) return got;
  }
  return null;
}
async function idml(f) {
  const meta = (await zipList(f)).find((e) => e.name === 'META-INF/metadata.xml');
  const b = await zipRead(f, meta);
  return (b && xmpImages(b)[0]) || null;
}
/** 포토샵 큰 문서(psb): 그림 자원 1036번 */
async function photoshop(f) {
  const head = await readAt(f, 0, 30);
  if (head.toString('latin1', 0, 4) !== '8BPS') return null;
  const at = 30 + head.readUInt32BE(26);
  const len = (await readAt(f, at, 4));
  if (len.length < 4) return null;
  const res = await readAt(f, at + 4, Math.min(len.readUInt32BE(0), SCAN));
  for (let i = 0; i + 12 <= res.length && res.toString('latin1', i, i + 4) === '8BIM';) {
    const id = res.readUInt16BE(i + 4);
    const name = (res[i + 6] + 2) & ~1;
    if (i + 10 + name > res.length) break;
    const size = res.readUInt32BE(i + 6 + name);
    const body = i + 10 + name;
    if (id === 1036) return image(res.subarray(body + 28, body + size));
    i = body + size + (size & 1);
  }
  return null;
}

// ---------- PNG를 그대로 품은 파일 (어피니티, 스케치업) ----------
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
/** at에서 시작하는 PNG 한 장을 끝까지 잘라 낸다 */
function cutPng(b, at) {
  let i = at + 8;
  while (i + 12 <= b.length) {
    const len = b.readUInt32BE(i);
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (b.toString('latin1', i + 4, i + 8) === 'IEND') return image(b.subarray(at, end));
    i = end;
  }
  return null;
}
function firstPng(b) {
  for (let i = b.indexOf(PNG), k = 0; i >= 0 && k < 50; i = b.indexOf(PNG, i + 8), k++) { const p = cutPng(b, i); if (p) return p; }
  return null;
}
async function insidePng(f) {
  // 뒤쪽에는 문서에 넣은 다른 그림도 있을 수 있어 처음 나오는 것을 쓴다
  return firstPng(await readAt(f, 0, SCAN)) || (f.size > SCAN ? firstPng(await readAt(f, Math.max(SCAN, f.size - SCAN), SCAN)) : null);
}
const skp = async (f) => (await fromZip(/thumbnail\.png$/i)(f)) || insidePng(f);

// ---------- 그 밖의 형식 ----------
function crc32(b) {
  let c = ~0;
  for (const x of b) { c ^= x; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); }
  return ~c >>> 0;
}
/** 색값만 있는 그림을 PNG로 */
async function toPng(w, h, rgba) {
  const rows = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) rgba.copy(rows, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  const chunk = (type, data) => {
    const b = Buffer.alloc(data.length + 12);
    b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, data.length + 8)), data.length + 8);
    return b;
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 6;
  return { mime: 'image/png', data: Buffer.concat([PNG, chunk('IHDR', head), chunk('IDAT', await deflate(rows)), chunk('IEND', Buffer.alloc(0))]) };
}
/** 압축된 파일의 앞부분만 푼다 */
function unpackHead(make, data, want) {
  return new Promise((resolve) => {
    const parts = []; let n = 0; const z = make();
    const done = () => { z.destroy(); resolve(Buffer.concat(parts)); };
    z.on('data', (b) => { parts.push(b); n += b.length; if (n >= want) done(); });
    z.on('end', done); z.on('error', done);
    z.end(data);
  });
}
/** 블렌더: 앞부분의 TEST 칸에 색값으로 들어 있고, 위아래가 뒤집혀 있다 */
async function blend(f) {
  let b = await readAt(f, 0, 2 * MB);
  if (b[0] === 0x1f && b[1] === 0x8b) b = await unpackHead(zlib.createGunzip, b, MB);
  else if (b.length > 4 && b.readUInt32LE(0) === 0xfd2fb528 && zlib.createZstdDecompress) b = await unpackHead(zlib.createZstdDecompress, b, MB);
  if (b.toString('latin1', 0, 7) !== 'BLENDER') return null;
  const wide = /^\d\d-/.test(b.toString('latin1', 7, 10)); // 5.0부터는 머리글이 길다
  const ptr = b[7] === 0x5f ? 4 : 8;
  let i = wide ? Number(b.toString('latin1', 7, 9)) : 12;
  for (let k = 0; k < 50 && i + 40 < b.length; k++) {
    const code = b.toString('latin1', i, i + 4);
    const len = wide ? Number(b.readBigUInt64LE(i + 16)) : b.readUInt32LE(i + 4);
    const body = i + (wide ? 32 : 16 + ptr);
    if (code === 'TEST') {
      const w = b.readUInt32LE(body); const h = b.readUInt32LE(body + 4);
      if (!w || !h || w > 2048 || h > 2048 || body + 8 + w * h * 4 > b.length) return null;
      const px = Buffer.alloc(w * h * 4);
      for (let y = 0; y < h; y++) b.copy(px, y * w * 4, body + 8 + (h - 1 - y) * w * 4, body + 8 + (h - y) * w * 4);
      return toPng(w, h, px);
    }
    if (code === 'ENDB' || !(len >= 0)) return null;
    i = body + len;
  }
  return null;
}
/** 캐드 도면: 머리글에 적힌 자리에 PNG나 BMP가 있다 */
async function dwg(f) {
  const head = await readAt(f, 0, 32);
  if (head.toString('latin1', 0, 4) !== 'AC10' || head.length < 32) return null;
  const at = head.readUInt32LE(13);
  const info = await readAt(f, at, 21 + 9 * 8);
  if (info.length < 30 || info.readUInt32BE(0) !== 0x1f256d07) return null;
  const all = [];
  for (let k = 0; k < Math.min(info[20], 8) && 21 + k * 9 + 9 <= info.length; k++) {
    const o = 21 + k * 9;
    all.push({ code: info[o], at: info.readUInt32LE(o + 1), size: info.readUInt32LE(o + 5) });
  }
  const png = all.find((x) => x.code === 6 && x.size < MAX_IMAGE);
  if (png) return image(await readAt(f, png.at, png.size));
  const bmp = all.find((x) => x.code === 2 && x.size > 40 && x.size < MAX_IMAGE);
  if (!bmp) return null;
  const dib = await readAt(f, bmp.at, bmp.size);
  if (dib.length < 40 || dib.readUInt32LE(0) !== 40) return null;
  const bits = dib.readUInt16LE(14);
  const colors = dib.readUInt32LE(32) || (bits <= 8 ? 1 << bits : 0);
  const h = Buffer.alloc(14); h.write('BM', 0, 'latin1'); h.writeUInt32LE(14 + dib.length, 2); h.writeUInt32LE(14 + 40 + colors * 4, 10);
  return image(Buffer.concat([h, dib]));
}
/** 클립스튜디오: 안에 든 작은 데이터베이스에서 PNG가 든 칸을 찾는다 */
async function clip(f) {
  const head = await readAt(f, 0, 24);
  if (head.toString('latin1', 0, 8) !== 'CSFCHUNK') return null;
  let db = null;
  for (let at = 24, k = 0; k < 20000; k++) {
    const h = await readAt(f, at, 16);
    if (h.length < 16) return null;
    const len = Number(h.readBigUInt64BE(8));
    if (h.toString('latin1', 0, 8) === 'CHNKSQLi') { if (len > 200 * MB) return null; db = await readAt(f, at + 16, len); break; }
    at += 16 + len;
  }
  if (!db || db.toString('latin1', 0, 15) !== 'SQLite format 3') return null;
  const page = db.readUInt16BE(16) === 1 ? 65536 : db.readUInt16BE(16);
  const usable = page - db[20];
  const varint = (i) => { let v = 0; for (let k = 0; k < 9 && i < db.length; k++) { const x = db[i++]; v = v * 128 + (x & 127); if (x < 128) break; } return [v, i]; };
  const found = [];
  for (let p = 0; (p + 1) * page <= db.length && found.length < 8; p++) {
    const top = p * page + (p ? 0 : 100);
    if (db[top] !== 0x0d) continue; // 표의 내용이 든 쪽만
    for (let c = 0, n = db.readUInt16BE(top + 3); c < n && top + 10 + c * 2 <= db.length; c++) {
      let [size, i] = varint(p * page + db.readUInt16BE(top + 8 + c * 2));
      [, i] = varint(i);
      const max = usable - 35;
      if (size <= max || size > MAX_IMAGE) continue;
      const min = Math.floor(((usable - 12) * 32) / 255) - 23;
      const k = min + ((size - min) % (usable - 4));
      const local = k <= max ? k : min;
      if (i + local + 4 > db.length) continue;
      const parts = [db.subarray(i, i + local)]; let got = local;
      for (let next = db.readUInt32BE(i + local); next && got < size && next * page <= db.length;) {
        const o = (next - 1) * page;
        parts.push(db.subarray(o + 4, o + usable)); got += usable - 4;
        next = db.readUInt32BE(o);
      }
      const cell = Buffer.concat(parts).subarray(0, size);
      const at = cell.subarray(0, 4096).indexOf(PNG);
      const png = at >= 0 && cutPng(cell, at);
      if (png) found.push(png);
    }
  }
  return biggest(found);
}
async function svgz(f) {
  if (f.size > 20 * MB) return null;
  const b = await gunzip(await readAt(f, 0, f.size), { maxOutputLength: 20 * MB });
  return /<svg[\s>]/i.test(b.toString('utf8', 0, 4096)) ? { mime: 'image/svg+xml', data: b } : null;
}

const HOW = {
  fig: fromZip(/^thumbnail\.(png|jpe?g)$/i),
  sketch: fromZip(/^previews\/preview\.(png|jpe?g)$/i),
  xd: fromZip(/^preview\.(png|jpe?g)$/i, /^thumbnail\.(png|jpe?g)$/i),
  procreate: fromZip(/^QuickLook\/(Thumbnail|Preview)\.(png|jpe?g)$/i),
  kra: fromZip(/^mergedimage\.png$/, /^preview\.png$/),
  ora: fromZip(/^mergedimage\.png$/, /^Thumbnails\/thumbnail\.png$/),
  ods: fromZip(/^Thumbnails\/thumbnail\.png$/), odp: fromZip(/^Thumbnails\/thumbnail\.png$/), // odt는 맥이 더 선명하게 그린다
  hwpx: fromZip(/^Preview\/PrvImage\.(png|gif|bmp|jpe?g)$/i),
  '3mf': fromZip(/(^|\/)(thumbnail|plate_1|top_1)\.(png|jpe?g)$/i),
  mogrt: fromZip(/^thumb\.(png|jpe?g)$/i),
  cdr: fromZip(/(^|\/)(preview|thumbnail|page1)\.(png|jpe?g|bmp)$/i),
  graffle: fromZip(/^preview\.(png|jpe?g)$/i),
  epub, cbz, idml, hwp, hwt: hwp, blend, dwg, clip, svgz, skp, psb: photoshop,
  ai: adobe, ait: adobe, eps: adobe, indd: adobe, indt: adobe,
  afdesign: insidePng, afphoto: insidePng, afpub: insidePng, af: insidePng,
};
const extOf = (p) => { const n = p.slice(p.lastIndexOf('/') + 1); const d = n.lastIndexOf('.'); return d > 0 ? n.slice(d + 1).toLowerCase() : ''; };

/** @returns {Promise<{mime:string, data:Buffer}|null>} 파일 속 대표 이미지. 없거나 읽을 수 없으면 null */
async function embeddedImage(file) {
  const how = Object.hasOwn(HOW, extOf(file)) && HOW[extOf(file)];
  if (!how) return null;
  let fh;
  try {
    const st = await fsp.stat(file);
    if (!st.isFile() || !st.size || !st.blocks) return null; // 아직 내려받지 않은 iCloud 파일은 건드리지 않는다
    fh = await fsp.open(file, 'r');
    return (await how({ fh, size: st.size })) || null;
  } catch { return null; } finally { if (fh) await fh.close().catch(() => {}); }
}

module.exports = { embeddedImage, mimeOf, EXTS: Object.keys(HOW) };
