'use strict';
// 대표 이미지가 든 디자인 · 문서 파일을 흉내 내 만든다 (미리보기 확인용)
const zlib = require('zlib');

/** 여러 파일을 묶은 형식. pack이면 압축해서 넣는다 */
function zip(files, pack = false) {
  const body = []; const dir = []; let at = 0;
  for (const [name, data] of Object.entries(files)) {
    const n = Buffer.from(name); const d = pack ? zlib.deflateRawSync(data) : data;
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(pack ? 8 : 0, 8); h.writeUInt32LE(d.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(pack ? 8 : 0, 10); c.writeUInt32LE(d.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(n.length, 28); c.writeUInt32LE(at, 42);
    body.push(h, n, d); dir.push(c, n); at += 30 + n.length + d.length;
  }
  const list = Buffer.concat(dir);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(list.length, 12); end.writeUInt32LE(at, 16);
  return Buffer.concat([...body, list, end]);
}

/** 한글 문서(hwp)의 겉틀. 4KB보다 작은 그림은 잘게 나눈 칸에 들어간다 */
function hwp(img) {
  const S = 512; const END = 0xfffffffe; const small = img.length < 4096;
  const pad = (b, n) => Buffer.concat([b, Buffer.alloc((n - (b.length % n)) % n)]);
  const data = pad(small ? pad(img, 64) : img, S);
  const n = data.length / S;
  const F = Math.max(8, Math.ceil((n + 100) / 128)); // 칸: 0~F-1 목록, F 목차, F+1 잘게 나눈 칸의 목록, F+2~ 그림
  const fat = Buffer.alloc(S * F, 0xff);
  for (let i = 0; i < F; i++) fat.writeUInt32LE(0xfffffffd, i * 4);
  fat.writeUInt32LE(END, F * 4); fat.writeUInt32LE(END, F * 4 + 4);
  for (let i = 0; i < n; i++) fat.writeUInt32LE(i === n - 1 ? END : F + 3 + i, (F + 2 + i) * 4);
  const mini = Buffer.alloc(S, 0xff);
  if (small) for (let i = 0, m = Math.ceil(img.length / 64); i < m; i++) mini.writeUInt32LE(i === m - 1 ? END : i + 1, i * 4);
  const entry = (name, type, start, size) => { const e = Buffer.alloc(128); e.write(name, 0, 'utf16le'); e.writeUInt16LE(name.length * 2 + 2, 64); e[66] = type; e.writeUInt32LE(start, 116); e.writeUInt32LE(size, 120); return e; };
  const dir = pad(Buffer.concat([entry('Root Entry', 5, small ? F + 2 : END, small ? data.length : 0), entry('FileHeader', 2, 0, 0), entry('PrvImage', 2, small ? 0 : F + 2, img.length)]), S);
  const h = Buffer.alloc(S); h.writeUInt32BE(0xd0cf11e0, 0); h.writeUInt32BE(0xa1b11ae1, 4); h.writeUInt16LE(9, 30); h.writeUInt16LE(6, 32);
  h.writeUInt32LE(F, 44); h.writeUInt32LE(F, 48); h.writeUInt32LE(4096, 56); h.writeUInt32LE(F + 1, 60); h.writeUInt32LE(1, 64); h.writeUInt32LE(END, 68);
  for (let i = 0; i < 109; i++) h.writeUInt32LE(i < F ? i : 0xffffffff, 76 + i * 4);
  return Buffer.concat([h, fat, dir, mini, data]);
}

/** 어도비 파일 정보에 글자로 적힌 그림. torn이면 앞에 조각난 예전 그림도 넣는다 */
function xmp(head, img, torn = false) {
  const t = (x) => Buffer.concat([Buffer.from('<xmpGImg:image>'), x, Buffer.from('</xmpGImg:image>')]);
  const text = Buffer.from(img.toString('base64').replace(/(.{76})/g, '$1&#xA;'));
  const old = Buffer.from(text); old.fill(0, 40, 90);
  return Buffer.concat([head, ...(torn ? [t(old)] : []), t(text), Buffer.alloc(3000, 7)]);
}

function psb(img) {
  const res = Buffer.alloc(12 + 28); res.write('8BIM', 0, 'latin1'); res.writeUInt16BE(1036, 4); res.writeUInt32BE(28 + img.length, 8);
  const other = Buffer.from('3842494d03ed00000000000401020304', 'hex');
  const all = Buffer.concat([other, res, img]);
  const h = Buffer.alloc(30); h.write('8BPS', 0, 'latin1'); h.writeUInt16BE(2, 4);
  const len = Buffer.alloc(4); len.writeUInt32BE(all.length);
  return Buffer.concat([h, len, all, Buffer.alloc(500)]);
}

/** 블렌더: 위아래가 뒤집힌 색값 */
function blend(w, h, at) {
  const px = Buffer.alloc(8 + w * h * 4); px.writeUInt32LE(w, 0); px.writeUInt32LE(h, 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) Buffer.from([...at(x, h - 1 - y), 255]).copy(px, 8 + (y * w + x) * 4);
  const block = (code, data) => { const b = Buffer.alloc(24); b.write(code, 0, 'latin1'); b.writeUInt32LE(data.length, 4); return Buffer.concat([b, data]); };
  return Buffer.concat([Buffer.from('BLENDER-v405'), block('REND', Buffer.alloc(72)), block('TEST', px), block('ENDB', Buffer.alloc(0))]);
}

function dwg(img) {
  const h = Buffer.alloc(64); h.write('AC1032', 0, 'latin1'); h.writeUInt32LE(64, 13);
  const i = Buffer.alloc(21 + 18); Buffer.from('1f256d07d43628289d57ca3f9d44102b', 'hex').copy(i); i[20] = 2;
  i[21] = 1; i.writeUInt32LE(64 + 39, 22); i.writeUInt32LE(0, 26); i[30] = 6; i.writeUInt32LE(64 + 39, 31); i.writeUInt32LE(img.length, 35);
  return Buffer.concat([h, i, img, Buffer.alloc(100)]);
}

/** 미리보기 화면 확인용: 그림이 든 여러 종류의 파일. art는 그림(PNG) 목록 */
function lookFiles(art) {
  const a = (i) => art[i % art.length];
  return {
    '쇼핑앱 화면.fig': zip({ 'canvas.fig': require('crypto').randomBytes(600000), 'thumbnail.png': a(0) }), '회원가입 흐름.sketch': zip({ 'document.json': Buffer.from('{}'), 'previews/preview.png': a(1) }, true),
    '여름 배너.xd': zip({ 'thumbnail.png': a(2), 'preview.png': a(2) }), '캐릭터 스케치.procreate': zip({ 'QuickLook/Thumbnail.png': a(3) }),
    '행사 제안서.hwpx': zip({ 'Preview/PrvImage.png': a(4) }), '용역 계약서.hwp': hwp(a(5)),
    '가을호 표지.indd': xmp(Buffer.from('0606edf5d81d46e5', 'hex'), a(6), true), '전단지 인쇄용.eps': xmp(Buffer.from('%!PS-Adobe-3.1 EPSF-3.0'), a(7)),
    '포스터 A2.afdesign': Buffer.concat([Buffer.from('00ff4b41'), Buffer.alloc(900, 3), a(8), Buffer.alloc(400)]), '사무실 평면도.dwg': dwg(a(9)),
    '그림 없는 파일.fig': zip({ 'canvas.fig': Buffer.alloc(3000, 2) }),
  };
}

/** 짧은 시험 동영상(test/clips). 앞 0.5초는 까만 화면이다. size까지 빈 칸을 덧붙여 큰 파일로 만든다 */
function clip(name, size = 0) {
  const b = require('fs').readFileSync(require('path').join(__dirname, 'clips', name));
  if (size < b.length + 16) return b;
  const pad = Buffer.alloc(size - b.length); pad[0] = 0xec; pad[1] = 0x01; pad.writeUIntBE(pad.length - 9, 3, 6);
  return Buffer.concat([b, pad]);
}

module.exports = { clip, lookFiles, zip, hwp, xmp, psb, blend, dwg };
