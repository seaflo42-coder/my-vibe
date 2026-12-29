'use strict';
// 맥은 디스크 하나를 여러 칸(볼륨)으로 나눠 쓴다. 내 파일이 있는 칸 말고 나머지 칸의 크기를 읽는다.

/** 맥의 설정 형식(plist XML)을 그대로 읽는다. 모르는 것은 null */
function readPlist(xml) {
  const text = (t) => t.replace(/&(lt|gt|quot|apos|amp|#(\d+));/g, (_m, n, d) => (d ? String.fromCodePoint(Number(d)) : { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' }[n]));
  const re = /<(\/?)(dict|array|key|string|integer|real|date|data|true|false)\b[^>]*?(\/?)>([^<]*)/g;
  let root = null; const stack = []; let m;
  const put = (v) => {
    const top = stack[stack.length - 1];
    if (!top) { if (root === null) root = v; } else if (Array.isArray(top.v)) top.v.push(v); else if (top.key !== null) { top.v[top.key] = v; top.key = null; }
  };
  while ((m = re.exec(String(xml || '')))) {
    const [, end, tag, self, body] = m;
    if (tag === 'dict' || tag === 'array') {
      if (end) { stack.pop(); continue; }
      const v = tag === 'dict' ? Object.create(null) : [];
      put(v); if (!self) stack.push({ v, key: null });
    } else if (end) continue;
    else if (tag === 'key') { if (stack.length) stack[stack.length - 1].key = text(body); }
    else put(tag === 'true' ? true : tag === 'false' ? false : tag === 'integer' || tag === 'real' ? Number(body) : text(self ? '' : body));
  }
  return root;
}

const ROLES = {
  System: ['macos', 'macOS', '맥을 움직이는 프로그램이에요. 지울 수 없어요'],
  VM: ['vm', '메모리 대신 쓰는 공간', '메모리가 모자랄 때 디스크를 빌려 쓴 만큼이에요. 재시동하면 줄어들어요'],
  Preboot: ['preboot', '맥을 켤 때 필요한 자료', '맥을 켜고 업데이트하는 데 써요. 지울 수 없어요'],
  Recovery: ['recovery', '복구용 macOS', '맥에 문제가 생겼을 때 다시 설치하는 데 써요. 지울 수 없어요'],
  Update: ['update', 'macOS 업데이트 자료', '업데이트가 끝나면 맥이 스스로 치워요'],
};

/** diskutil이 알려준 내용에서 내 파일이 있는 디스크의 다른 칸들을 뽑는다 */
function parseVolumes(infoXml, listXml) {
  const info = readPlist(infoXml) || {}; const list = readPlist(listXml) || {};
  const box = (list.Containers || []).find((c) => c.ContainerReference === info.APFSContainerReference || (c.Volumes || []).some((v) => v.DeviceIdentifier === info.DeviceIdentifier));
  if (!box) return [];
  return (box.Volumes || []).filter((v) => v.DeviceIdentifier !== info.DeviceIdentifier).map((v) => {
    const [n, t, w] = ROLES[(v.Roles || [])[0]] || [`vol-${v.DeviceIdentifier}`, `다른 볼륨 (${v.Name})`, '같은 디스크를 나눠 쓰는 다른 볼륨이에요'];
    return { n, t, w, i: 1, s: Number(v.CapacityInUse) || 0 };
  });
}
/**
 * 연결된 디스크 하나를 옮길 곳으로 쓸 수 있는지. diskutil info의 내용으로 가린다.
 * @returns {null|{fat: boolean, why: string|null}} null이면 목록에도 넣지 않는다
 */
function judgeDisk(info, { boot = {}, backup = false }) {
  if (!info || !info.MountPoint || info.MountPoint === '/' || info.BusProtocol === 'Disk Image') return null;
  // 같은 디스크를 나눠 쓰는 볼륨으로 옮기면 이 맥의 공간이 늘지 않는다
  if (info.APFSContainerReference && info.APFSContainerReference === boot.APFSContainerReference) return null;
  const type = String(info.FilesystemType || '');
  const why = backup ? '타임머신 백업 디스크라서 쓰지 않아요' : info.WritableVolume === false || info.Writable === false ? (type === 'ntfs' ? '맥에서 읽기만 되는 디스크예요 (NTFS 형식)' : '읽기만 되는 디스크예요') : null;
  return { fat: type === 'msdos', why };
}
module.exports = { parseVolumes, readPlist, judgeDisk };
