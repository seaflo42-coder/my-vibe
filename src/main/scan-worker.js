'use strict';
// 검사는 시간이 걸리므로 화면이 멈추지 않게 별도 작업자(worker)에서 돌린다.
//  - mode 'scan'    : 새로 검사하고, 결과와 파일 지문을 이 맥에 저장해 둔다
//  - mode 'restore' : 저장해 둔 지난 검사 결과를 불러온다
const { parentPort, workerData } = require('worker_threads');
const { runScan } = require('../core/scan');
const store = require('../core/store');
const { summarize } = require('../core/filetypes');

const { mode = 'scan', dataDir, customRoots = [], ...opts } = workerData;

async function scan() {
  const cache = dataDir ? await store.loadHashes(dataDir) : null;
  const result = await runScan({ ...opts, cache, onProgress: (p) => parentPort.postMessage({ type: 'progress', data: p }) });
  // 저장하지 못해도(디스크가 꽉 찬 경우 등) 검사 결과는 그대로 보여준다
  if (result && dataDir) await store.saveScan(dataDir, { home: opts.home, minDupSize: opts.minDupSize, customRoots, result }).catch(() => {});
  parentPort.postMessage({ type: 'done', data: result });
  if (result && dataDir) await store.saveHashes(dataDir, cache).catch(() => {});
}
async function restore() {
  const saved = await store.loadScan(dataDir, opts.home).catch(() => null);
  if (saved) saved.result.types = summarize(new Map(Object.entries(saved.result.typeFiles || {})));
  parentPort.postMessage({ type: 'restored', data: saved });
}

(mode === 'restore' ? restore() : scan())
  .catch((e) => parentPort.postMessage({ type: 'error', data: String((e && e.message) || e) }));
