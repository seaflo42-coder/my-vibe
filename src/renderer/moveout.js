'use strict';
// 다른 디스크로 옮기기: 디스크 고르기 → 복사 · 확인 진행 → 결과. 세 단계가 한 창에서 이어진다.
window.MOVEVIEW = ({ h, icon, fmt, nf, api, modal, sendToTrash, failedByReason, emptyTrash }) => {
  let now = null; // { root, step, look, pick, prog }

  function paint() {
    const m = now; if (!m) return;
    const held = document.activeElement && m.root.contains(document.activeElement) ? document.activeElement.dataset.mv : null;
    const L = m.look; const n = L ? L.ok.length : 0;
    let orb = 'moveout'; let title; let body; let mid = null; let btns;
    const btn = (id, text, run, cls = '', off = false) => h('button', { class: `btn ${cls}`, 'data-mv': id, id: `move-${id}`, disabled: off, onclick: run }, text);
    if (m.step === 'pick' && !L) {
      title = '연결된 디스크를 찾고 있어요'; body = '고른 항목의 크기도 함께 재요.';
      mid = h('div', { class: 'mvlist' }, [0, 1].map(() => h('div', { class: 'skel' }, h('i'), h('i')))); btns = [btn('close', '취소', close)];
    } else if (m.step === 'pick' && !n) {
      orb = 'shield'; title = '옮길 수 있는 항목이 없어요'; body = `${L.rejected[0] ? L.rejected[0].reason : '다시 검사한 뒤 시도해 주세요'}.`; btns = [btn('close', '확인', close, 'primary')];
    } else if (m.step === 'pick' && !L.disks.length) {
      title = '연결된 외장 디스크가 없어요'; body = '외장 디스크나 USB 메모리를 연결한 뒤 다시 찾아 주세요. 인터넷이나 공유기로 연결한 저장 장치로는 옮기지 않아요.';
      btns = [btn('close', '취소', close), btn('again', '다시 찾기', look, 'primary')];
    } else if (m.step === 'pick') {
      title = `${nf.format(n)}개 항목, ${fmt(L.size)}를 어디로 옮길까요?`;
      body = ['복사한 뒤 원본과 똑같은지 확인하고, 그다음에만 원본을 휴지통으로 보내요.',
        L.rejected.length > 0 && h('span', { class: 'warnline num' }, `${nf.format(L.rejected.length)}개는 그대로 둬요: ${L.rejected[0].reason}.`),
        m.opts.repo > 0 && h('span', { class: 'warnline' }, '작업 중인 프로젝트 폴더의 파일이 들어 있어요. 옮기면 그 프로젝트가 망가질 수 있으니 확인해 주세요.'),
        L.ok.some((p) => /\/Library\/(?!Mobile Documents|CloudStorage)/.test(p)) && h('span', { class: 'warnline' }, '앱이 쓰는 자료가 들어 있어요. 옮기면 그 앱이 자료를 찾지 못할 수 있어요.'),
        L.ok.some((p) => /\/Library\/(Mobile Documents|CloudStorage)\//.test(p)) && h('span', { class: 'warnline' }, '클라우드에 있는 항목이라 다른 기기에서도 사라져요.')];
      mid = h('div', { class: 'mvlist', role: 'radiogroup', 'aria-label': '옮길 디스크' }, L.disks.map((d, i) => h('button', { class: 'mvdisk', 'data-mv': `d${i}`, role: 'radio', 'aria-checked': String(m.pick === d.path), disabled: !!d.why, onclick: () => { m.pick = d.path; paint(); } },
        h('span', { class: 'tile ghost' }, icon('disk')),
        h('span', { class: 'text' }, h('span', { class: 't' }, d.name), h('span', { class: 'd num' + (d.why ? ' off' : '') }, d.why ? (d.free < L.size + 50e6 ? `남은 공간이 ${fmt(d.free)}뿐이라 담을 수 없어요` : d.why) : `남은 공간 ${fmt(d.free)} · 전체 ${fmt(d.total)}`)),
        h('span', { class: 'tick' }, m.pick === d.path && icon('check')))));
      btns = [btn('close', '취소', close), btn('go', '옮기기 시작', start, m.pick ? 'primary' : '', !m.pick)];
    } else {
      const p = m.prog || {}; const part = Math.min(1, p.part || 0);
      title = m.stopping ? '멈추고 있어요' : p.step === 'check' ? '원본과 똑같은지 확인하고 있어요' : p.step === 'trash' ? '원본을 휴지통으로 보내고 있어요' : p.step === 'copy' ? '복사하고 있어요' : '옮길 준비를 하고 있어요';
      body = p.name ? h('span', { class: 'mvname', title: p.name }, p.name) : '잠시만 기다려 주세요.';
      mid = h('div', { class: 'mvprog' }, h('div', { class: 'bar', role: 'progressbar', 'aria-valuenow': String(Math.round(part * 100)), 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('i', { style: `transform:scaleX(${part})` })),
        h('div', { class: 'mvnum num' }, h('span', {}, p.n ? `${nf.format(p.i)} / ${nf.format(p.n)}개` : ''), h('span', {}, p.total ? `${Math.floor(part * 100)}%` : '')),
        h('p', { class: 'foot' }, '끝날 때까지 디스크를 뽑지 마세요.'));
      btns = [btn('stop', '중단', () => { m.stopping = true; api.moveCancel(); paint(); }, '', !!m.stopping || p.step === 'trash')];
    }
    m.root.replaceChildren(h('div', { class: 'modal wide mv', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('div', { class: 'orb' }, icon(orb)), h('h2', { class: 'num' }, title), body && h('p', {}, body), mid, h('div', { class: 'btns' }, btns)));
    const el = (held && m.root.querySelector(`[data-mv="${held}"]:not(:disabled)`)) || m.root.querySelector('.btns .primary:not(:disabled)') || m.root.querySelector('.btns .btn:not(:disabled)');
    if (el) el.focus({ preventScroll: true });
  }
  function onKey(e) { if (e.key === 'Escape' && now && now.step === 'pick') { e.stopPropagation(); close(); } }
  function close(v) { if (!now) return; document.removeEventListener('keydown', onKey, true); now.root.remove(); const { end } = now; now = null; end(v && v.done ? v : null); }

  async function look() {
    const m = now; m.look = null; paint();
    const res = await api.moveLook(m.paths, m.opts).catch(() => null);
    if (now !== m) return;
    m.look = res || { ok: [], rejected: [], disks: [], size: 0 };
    const can = m.look.disks.filter((d) => !d.why);
    m.pick = can.length === 1 ? can[0].path : null; paint(); // 디스크가 하나뿐이면 미리 골라 둔다
  }
  async function start() {
    const m = now; if (!m || m.step !== 'pick' || !m.pick) return;
    m.step = 'run'; m.prog = null; paint();
    let out = null;
    // 원본을 치운 뒤 목록을 고치는 일은 휴지통으로 이동할 때와 똑같이 한다
    await sendToTrash([], { quiet: true }, async () => { out = await api.moveStart(m.look.ok, m.pick, m.opts).catch(() => null); return (out && out.trash) || { trashed: [], failed: [], freed: 0 }; });
    const to = m.pick; close({ done: true, gone: (out && out.trash && out.trash.trashed) || [] });
    await report(out, to);
  }
  async function report(r, to) {
    if (!r || r.crashed) { await modal({ glyph: 'alert', tone: 'warn', title: '옮기는 중 문제가 생겼어요', body: '복사가 끝나지 않은 원본은 그대로 있어요. 디스크 연결을 확인하고 다시 해 주세요.', confirm: '확인', cancel: null }); return; }
    const n = r.done.length; const list = failedByReason(r.failed);
    if (!n) {
      await modal({ glyph: r.stopped ? 'moveout' : 'shield', title: r.stopped ? '옮기기를 중단했어요' : '옮기지 못했어요', body: '원본은 모두 그대로 있어요.', list: list.length ? list : null, stack: true, confirm: '확인', cancel: null });
      return;
    }
    const what = await modal({
      glyph: 'check', title: `${nf.format(n)}개, ${fmt(r.size)}를 ${r.disk}에 옮겼어요`,
      body: [`${r.stopped ? '중단하기 전까지 옮긴 것이에요. ' : ''}원본은 휴지통에 있어요. 휴지통을 비우면 이 맥의 공간이 늘어나요.`, r.failed.length > 0 && h('span', { class: 'warnline num' }, `${nf.format(r.failed.length)}개는 옮기지 못해 그대로 뒀어요.`)],
      list: list.length ? list : null, stack: true, confirm: '휴지통 비우기', extra: '옮긴 곳 보기', cancel: '닫기',
    });
    if (what === 'extra') api.moveShow(to); else if (what) emptyTrash();
  }
  api.onMoveProgress((p) => { if (now && now.step === 'run' && !now.stopping) { now.prog = p; paint(); } });

  /** @returns {Promise<object|null>} 옮기기까지 갔으면 {done:true}, 그만뒀으면 null */
  function open(paths, opts = {}) {
    if (now || !paths.length) return Promise.resolve(null);
    return new Promise((end) => {
      const root = h('div', { class: 'overlay', id: 'moveOut' });
      root.addEventListener('mousedown', (e) => { if (e.target === root && now && now.step === 'pick') close(); });
      now = { root, step: 'pick', paths, opts, end }; document.getElementById('modalRoot').append(root); document.addEventListener('keydown', onKey, true);
      look();
    });
  }
  return { open };
};
