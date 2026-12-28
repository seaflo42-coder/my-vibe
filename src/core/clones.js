'use strict';
// "지우면 실제로 공간이 얼마나 늘어나는지"를 알아낸다.
// 맥(APFS)은 Finder에서 파일을 복사할 때 내용을 새로 쓰지 않고 원본과 공간을 나눠 쓴다(복제본).
// 그런 사본은 지워도 공간이 거의 늘지 않으므로, 절약 용량에 넣으면 거짓말이 된다.
const { spawn } = require('child_process');

// 맥에 기본으로 들어 있는 perl로 시스템 호출 getattrlist(220번)를 불러 복제 번호(CLONEID)를 읽는다. 읽기만 한다.
//  - 요청 묶음: attrlist { 항목 수 5, 공용·볼륨·폴더·파일·확장 } 중 확장 자리에 CLONEID(0x100)
//  - 선택값 0x21: 링크를 따라가지 않음(0x1) + 확장 속성 사용(0x20)
//  - 답: [전체 길이 4바이트][복제 번호 8바이트]
const PERL = `
use strict; binmode STDIN; binmode STDOUT; $| = 1;
my $want = pack('S S L L L L L', 5, 0, 0, 0, 0, 0, 0x100);
{ local $/ = "\\0";
  while (my $p = <STDIN>) {
    chomp $p; my $buf = "\\0" x 64; my $path = $p . "\\0";
    my $r = syscall(220, $path, $want, $buf, 64, 0x21);
    my ($len, $id) = unpack('L Q', $buf);
    print(($r == 0 && $len >= 12 && $id) ? "$id\\n" : "-\\n");
  }
}`;

/**
 * 파일마다 복제 번호를 읽는다. 번호가 같은 파일끼리는 같은 공간을 나눠 쓴다.
 * 알 수 없으면 그 자리에 null (맥이 아니거나, 다른 형식의 디스크이거나, 읽지 못한 경우).
 * @param {string[]} paths
 */
function cloneIds(paths, { platform = process.platform, timeout = 60000 } = {}) {
  const none = paths.map(() => null);
  if (platform !== 'darwin' || !paths.length) return Promise.resolve(none);
  return new Promise((resolve) => {
    let out = '';
    const child = spawn('/usr/bin/perl', ['-e', PERL], { stdio: ['pipe', 'pipe', 'ignore'] });
    const timer = setTimeout(() => child.kill(), timeout);
    child.on('error', () => { clearTimeout(timer); resolve(none); });
    child.stdin.on('error', () => { /* 먼저 끝난 경우: close에서 처리 */ });
    child.stdout.on('data', (c) => { out += c; });
    child.on('close', () => {
      clearTimeout(timer);
      const lines = out.split('\n');
      resolve(paths.map((_, i) => (/^\d+$/.test(lines[i] || '') ? lines[i] : null)));
    });
    child.stdin.end(paths.map((p) => p + '\0').join(''));
  });
}

/** 묶음의 파일들이 실제로 차지하는 "몸통" 수. 복제 번호를 모르는 파일은 저마다 하나로 센다. */
function bodies(files) {
  const ids = new Set();
  let n = 0;
  for (const f of files) {
    if (!f.clone) n++;
    else if (!ids.has(f.clone)) { ids.add(f.clone); n++; }
  }
  return n;
}
/** 하나만 남기고 모두 지웠을 때 실제로 늘어나는 용량 */
const realWaste = (size, files) => size * Math.max(0, bodies(files) - 1);

module.exports = { cloneIds, bodies, realWaste };
