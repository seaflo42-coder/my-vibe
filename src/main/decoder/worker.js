'use strict';
// 동영상을 푸는 계산은 무거우므로 별도 작업자에서 한다. 멈추면 작업자만 끄면 된다.
const { parentPort, workerData } = require('worker_threads');
const { openClip, stillOf } = require('./clip');

if (workerData.mode === 'still') {
  parentPort.on('message', ({ path, max }) => {
    const s = stillOf(path, max);
    parentPort.postMessage(s, s ? [s.data] : []);
  });
} else {
  const c = openClip(workerData.path, workerData.want);
  if (!c) parentPort.postMessage({ t: 'cannot' });
  else {
    parentPort.postMessage({ t: 'open', duration: c.duration, width: c.width, height: c.height, sound: c.sound, mute: c.mute });
    const film = !!(workerData.want & 1);
    let run = 0; let need = 0; let v = -1; let a = -1; let over = false; let busy = false;
    let from = 0; let seen = true; // 옮긴 곳과, 거기서 그림이 하나라도 나왔는지
    // 화면이 부탁한 시각(need)까지만 풀어 둔다. 앞서 풀면 메모리만 쓴다
    const enough = () => over || ((film ? v >= need : true) && (!c.sound || a >= need || (film && v >= need + 1.5)));
    const step = () => {
      busy = false;
      if (enough()) return;
      const k = c.next();
      if (k === 1) { seen = true; v = c.time(1); const p = c.picture(); if (p) parentPort.postMessage({ t: 'v', run, at: v, ...p }, [p.data]); }
      else if (k === 2) { a = c.time(2); const w = c.wave(); if (w) parentPort.postMessage({ t: 'a', run, at: a, ...w }, [w.data]); }
      else if (film && !seen && from > 0) { seen = true; c.seek(from, true, from); } // 온전한 장면을 못 만났으면 처음부터 풀어서 찾아간다
      else { over = true; parentPort.postMessage({ t: 'end', run }); }
      go();
    };
    const go = () => { if (!busy) { busy = true; setImmediate(step); } }; // 한 토막마다 쉬어, 옮기라는 부탁을 바로 듣는다
    parentPort.on('message', (m) => {
      if (m.seek != null) { run = m.run; from = m.seek; seen = false; over = !c.seek(m.seek, true); v = a = m.seek - 1; need = m.need; if (over) parentPort.postMessage({ t: 'end', run }); }
      else if (m.run === run) need = m.need;
      go();
    });
  }
}
