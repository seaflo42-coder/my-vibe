'use strict';
// 사진 파일의 머리글만 읽어 가로·세로 크기를 알아낸다 (사진 전체를 열지 않아 빠르다).
const fsp = require('fs/promises');

/** @returns {{w:number,h:number}|null} */
function parseSize(b) {
  if (b.length < 30) return null;
  // PNG
  if (b.readUInt32BE(0) === 0x89504e47) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  // GIF
  if (b.toString('latin1', 0, 3) === 'GIF') return { w: b.readUInt16LE(6), h: b.readUInt16LE(8) };
  // BMP
  if (b.toString('latin1', 0, 2) === 'BM') return { w: Math.abs(b.readInt32LE(18)), h: Math.abs(b.readInt32LE(22)) };
  // WebP
  if (b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') {
    const kind = b.toString('latin1', 12, 16);
    if (kind === 'VP8X') return { w: 1 + b.readUIntLE(24, 3), h: 1 + b.readUIntLE(27, 3) };
    if (kind === 'VP8 ') return { w: b.readUInt16LE(26) & 0x3fff, h: b.readUInt16LE(28) & 0x3fff };
    if (kind === 'VP8L') { const v = b.readUInt32LE(21); return { w: (v & 0x3fff) + 1, h: ((v >> 14) & 0x3fff) + 1 }; }
    return null;
  }
  // JPEG: 크기가 적힌 칸(SOF)이 나올 때까지 건너뛴다
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) };
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      i += 2 + b.readUInt16BE(i + 2);
    }
    return null;
  }
  // HEIC/HEIF/AVIF: 'ispe' 칸 가운데 가장 큰 것이 본 사진 크기 (나머지는 조각이나 작은 그림)
  if (b.toString('latin1', 4, 8) === 'ftyp') {
    let best = null;
    for (let i = b.indexOf('ispe'); i >= 0 && i + 16 <= b.length; i = b.indexOf('ispe', i + 4)) {
      const w = b.readUInt32BE(i + 8); const h = b.readUInt32BE(i + 12);
      if (w > 0 && h > 0 && w < 1e5 && h < 1e5 && (!best || w * h > best.w * best.h)) best = { w, h };
    }
    return best;
  }
  return null;
}

async function imageSize(file) {
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const buf = Buffer.alloc(512 * 1024);
    const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
    return parseSize(buf.subarray(0, bytesRead));
  } catch { return null; } finally { if (fh) await fh.close(); }
}

module.exports = { parseSize, imageSize };
