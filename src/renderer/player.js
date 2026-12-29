'use strict';
// 동영상 재생기. 크롬 엔진이 트는 파일(webm · mkv)과 해독기가 푸는 파일(avi · wmv · flv …)을 화면 쪽에서는 똑같이 다룬다.
// 만들어진 것: { el, duration, width, height, now(), paused, toggle(), seek(초), volume(0~1), close() }
(() => {
  const api = window.api;
  const AHEAD = 0.7; // 이만큼 앞서 풀어 둔다(초)
  const live = new Map(); // 번호 → 받는 함수
  let last = 0;
  api.onFilm((m) => { const got = live.get(m.id); if (got) got(m); });
  function open(path, want, got) {
    const id = ++last;
    live.set(id, got);
    api.filmOpen(id, path, want);
    return { ask: (m) => api.filmAsk(id, m), end: () => { live.delete(id); api.filmEnd(id); } };
  }

  /** 풀어낸 소리를 화면의 시각(now)에 맞춰 이어 붙인다 */
  function speaker(now) {
    const ctx = new AudioContext();
    const gain = ctx.createGain(); gain.connect(ctx.destination);
    const on = new Set(); let next = 0;
    ctx.suspend().catch(() => {});
    return {
      put(m) {
        const buf = ctx.createBuffer(2, m.n, m.rate);
        buf.copyToChannel(new Float32Array(m.data, 0, m.n), 0); buf.copyToChannel(new Float32Array(m.data, m.n * 4, m.n), 1);
        let when = ctx.currentTime + (m.at - now());
        if (Math.abs(when - next) < 0.08) when = next; // 토막 사이에 틈이 생기지 않게 바로 잇는다
        next = when + buf.duration;
        const late = Math.max(0, ctx.currentTime - when);
        if (late >= buf.duration) return;
        const s = ctx.createBufferSource(); s.buffer = buf; s.connect(gain);
        s.onended = () => on.delete(s); on.add(s);
        s.start(Math.max(when, ctx.currentTime), late);
      },
      clear() { for (const s of on) { s.onended = null; try { s.stop(); } catch { /* 이미 끝남 */ } } on.clear(); next = 0; },
      run(yes) { (yes ? ctx.resume() : ctx.suspend()).catch(() => {}); },
      volume(x) { gain.gain.value = x; },
      close() { ctx.close().catch(() => {}); },
    };
  }

  /** 크롬 엔진으로. 소리만 못 내는 파일(돌비 · DTS)은 소리를 해독기로 풀어 맞춘다 */
  function native(path, url, { quiet, ready, change, cannot, mute }) {
    const v = document.createElement('video');
    v.src = url; v.autoplay = true; v.disablePictureInPicture = true;
    let sound = null; let line = null; let run = 0; let timer = null; let gone = false;
    const now = () => v.currentTime;
    const jump = () => { if (!line) return; sound.clear(); line.ask({ run: ++run, seek: now(), need: now() + AHEAD }); };
    const sync = () => { if (sound) sound.run(!v.paused && !v.seeking && v.readyState > 2); change(); };
    if (quiet) {
      sound = speaker(now);
      line = open(path, 2, (m) => {
        if (m.t === 'cannot') mute(); else if (m.t === 'open') { jump(); timer = setInterval(() => line.ask({ run, need: now() + AHEAD }), 100); } else if (m.t === 'a' && m.run === run) sound.put(m);
      });
      v.addEventListener('seeked', () => { jump(); sync(); });
    }
    for (const e of ['play', 'playing', 'pause', 'waiting', 'seeking', 'ended', 'timeupdate']) v.addEventListener(e, sync);
    const no = () => { if (!gone) cannot(); };
    v.addEventListener('error', no);
    v.addEventListener('loadedmetadata', () => { if (v.videoWidth) ready(); else no(); }); // 화면은 못 읽고 소리만 읽는 파일도 있다
    return {
      el: v, now,
      get duration() { return Number.isFinite(v.duration) ? v.duration : 0; }, get width() { return v.videoWidth; }, get height() { return v.videoHeight; }, get paused() { return v.paused; },
      toggle() { if (v.paused) v.play().catch(() => {}); else v.pause(); },
      seek(t) { v.currentTime = t; },
      volume(x) { v.volume = x; if (sound) sound.volume(x); },
      close() { gone = true; clearInterval(timer); v.pause(); v.removeAttribute('src'); v.load(); if (line) { line.end(); sound.clear(); sound.close(); } },
    };
  }

  /** 해독기로. 풀린 그림을 시각에 맞춰 캔버스에 그린다 */
  function decoded(path, { ready, change, cannot, mute }) {
    const el = document.createElement('canvas');
    const g = el.getContext('2d', { alpha: false });
    let info = null; let sound = null; let run = 0; let gone = false;
    let at = 0; let since = 0; // 멈춘 시각과, 거기서부터 흐르기 시작한 때
    let paused = false; let full = false; let over = false; // full: 틀 만큼 모였는지, over: 더 풀 것이 없는지
    let tail = 0; let drawn = false; let done = false; // tail: 마지막 그림이 끝나는 때, done: 끝까지 보았는지
    const q = [];
    const now = () => (full && !paused ? at + (performance.now() - since) / 1000 : at);
    const hold = () => { at = now(); full = false; if (sound) sound.run(false); };
    const flow = () => { full = true; since = performance.now(); if (sound) sound.run(!paused); };
    function draw(m) {
      const c = m.hd ? 'bt709' : 'smpte170m';
      const f = new VideoFrame(m.data, { format: 'I420', codedWidth: m.w, codedHeight: m.h, timestamp: 0, colorSpace: { matrix: c, primaries: c, transfer: c, fullRange: false } });
      g.drawImage(f, 0, 0, el.width, el.height); f.close(); drawn = true;
    }
    function tick() {
      if (gone) return;
      requestAnimationFrame(tick);
      if (!info) return;
      if (!full) { // 모으는 중. 옮긴 곳의 첫 그림은 멈춰 있어도 보여준다
        if (q.length && !drawn) draw(q[0]);
        if (over || (q.length && q.at(-1).at >= at + 0.3)) { if (q.length && q[0].at > at + 1) at = q[0].at; flow(); change(); }
        return;
      }
      const t = now(); let m = null;
      while (q.length && q[0].at <= t) m = q.shift();
      if (m) draw(m);
      if (paused || q.length) return;
      if (over) { if (t >= tail) { at = Math.max(tail, info.duration); paused = done = true; since = performance.now(); if (sound) sound.run(false); change(); } } else if (t > tail + 0.2) { hold(); change(); }
    }
    const line = open(path, 3, (m) => {
      if (gone) return;
      if (m.t === 'cannot') { cannot(); return; }
      if (m.t === 'open') {
        info = m; el.width = m.width; el.height = m.height;
        if (m.sound) { sound = speaker(now); sound.volume(loud); }
        if (m.mute) mute();
        line.ask({ run: ++run, seek: 0, need: AHEAD });
        ready(); return;
      }
      if (m.run !== run) return;
      if (m.t === 'v') { q.push(m); tail = m.at + 0.04; } else if (m.t === 'a') { if (sound) sound.put(m); } else if (m.t === 'end') { over = true; if (!drawn && !q.length && !run2) cannot(); }
    });
    let run2 = 0; // 옮긴 적이 있으면, 끝에서 그림이 없는 것은 잘못이 아니다
    let loud = 1;
    const feed = setInterval(() => { if (info && !over) line.ask({ run, need: now() + AHEAD }); if (info && !paused) change(); }, 100);
    requestAnimationFrame(tick);
    const seek = (t) => {
      if (!info) return;
      run2++; q.length = 0; over = false; drawn = false; full = false; done = false;
      at = Math.max(0, info.duration ? Math.min(t, info.duration - 0.05) : t); tail = at;
      if (sound) { sound.run(false); sound.clear(); }
      line.ask({ run: ++run, seek: at, need: at + AHEAD }); change();
    };
    return {
      el, now,
      get duration() { return info ? info.duration : 0; }, get width() { return info ? info.width : 0; }, get height() { return info ? info.height : 0; }, get paused() { return paused; },
      toggle() {
        if (!info) return;
        if (paused) { paused = false; since = performance.now(); if (done) seek(0); else if (sound) sound.run(full); } else { at = now(); paused = true; if (sound) sound.run(false); }
        change();
      },
      seek, volume(x) { loud = x; if (sound) sound.volume(x); },
      close() { gone = true; clearInterval(feed); line.end(); q.length = 0; if (sound) { sound.clear(); sound.close(); } },
    };
  }
  window.Player = { native, decoded };
})();
