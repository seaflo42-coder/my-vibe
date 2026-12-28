'use strict';
// 사진 수만 장을 서로 견주는 계산은 무거우므로 별도 작업자에서 한다.
const { parentPort, workerData } = require('worker_threads');
const { groupSimilar, pickBest } = require('../core/similar');
const { imageHead } = require('../core/imagesize');

(async () => {
  const { items, pixels, level } = workerData;
  const { groups, frames } = groupSimilar(items, pixels, level);
  const out = [];
  for (const g of groups) {
    const files = (await Promise.all(g.map(async (i) => {
      const { ratio, ...f } = items[i];
      const { ok, ...size } = await imageHead(f.path);
      return ok ? { ...f, ...size } : null; // 속이 사진이 아니면 무엇인지 알 수 없으니 견주지 않는다
    }))).filter(Boolean);
    if (files.length < 2) continue;
    const keep = pickBest(files).path;
    out.push({ id: `p:${keep}`, keep, files, extra: files.reduce((n, f) => n + (f.path === keep ? 0 : f.size), 0) });
  }
  out.sort((a, b) => b.extra - a.extra);
  parentPort.postMessage({ groups: out, frames });
})().catch((e) => parentPort.postMessage({ error: String((e && e.message) || e) }));
