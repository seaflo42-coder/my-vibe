'use strict';
// 맥 전체 지도의 일꾼: 폴더 하나를 받아 끝까지 재고 돌려준다.
const { parentPort } = require('worker_threads');
const { weigh } = require('./disk');

parentPort.on('message', ({ path, keep, skip, book }) => {
  let r;
  try { r = weigh(path, { keep, skip, book, tick: (t) => parentPort.postMessage({ tick: t }) }); } catch { r = { node: null, libs: [] }; }
  parentPort.postMessage(r);
});
