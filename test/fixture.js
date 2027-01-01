'use strict';
// 테스트용 가짜 홈 폴더를 만든다 (중복 파일, 캐시, 설치 파일 등 포함).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const MB = 1000 * 1000;
const DAY = 86400000;

function write(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
}
function age(p, days) {
  const t = new Date(Date.now() - days * DAY);
  fs.utimesSync(p, t, t);
}

// 비슷한 사진 확인용 풍경 그림(PNG)을 만든다. scene은 다른 장소, shift는 이어서 찍은 듯한 작은 변화
function png(w, h, at) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) at(x / w, y / h).forEach((c, i) => { raw[y * (w * 3 + 1) + 1 + x * 3 + i] = Math.max(0, Math.min(255, c)); });
  const crcOf = (b) => { let c = ~0; for (const v of b) { c ^= v; for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1)); } return ~c >>> 0; };
  const part = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crcOf(body));
    return Buffer.concat([len, body, crc]);
  };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), part('IHDR', head), part('IDAT', zlib.deflateSync(raw, { level: 1 })), part('IEND', Buffer.alloc(0))]);
}
const SCENES = {
  sea: { sky: [250, 170, 120], low: [255, 214, 150], hill: [58, 74, 120], land: [30, 60, 104], sun: [0.68, 0.36], f: 5 },
  hill: { sky: [96, 156, 226], low: [206, 228, 246], hill: [74, 128, 84], land: [46, 92, 52], sun: [0.24, 0.2], f: 9 },
  snow: { sky: [176, 196, 216], low: [236, 240, 246], hill: [150, 170, 196], land: [244, 247, 250], sun: [0.5, 0.12], f: 17 },
  dune: { sky: [120, 200, 200], low: [240, 226, 180], hill: [206, 142, 84], land: [150, 88, 52], sun: [0.12, 0.42], f: 3 },
  night: { sky: [22, 24, 62], low: [92, 62, 122], hill: [26, 26, 48], land: [12, 14, 28], sun: [0.8, 0.18], f: 13 },
};
function photo(name, w, h, shift = 0) {
  const s = SCENES[name];
  let seed = 7 + shift * 1000;
  const noise = () => { seed = (seed * 16807) % 2147483647; return (seed % 13) - 6; };
  return png(w, h, (x, y) => {
    const ridge = 0.58 + 0.09 * Math.sin((x + shift) * s.f) + 0.05 * Math.sin((x + shift) * s.f * 2.7 + 1);
    const near = 0.8 + 0.05 * Math.sin((x + shift) * s.f * 0.6 + 2);
    const sun = Math.hypot((x + shift - s.sun[0]) * (w / h), y - s.sun[1]) < 0.075;
    const c = y > near ? s.land : y > ridge ? s.hill : sun ? [255, 246, 220] : s.sky.map((v, i) => v + (s.low[i] - v) * (y / 0.6));
    const n = noise();
    return c.map((v) => v + n);
  });
}
let pictures = null; // 만드는 데 시간이 걸려 한 번만 만든다
function photoSet() {
  pictures = pictures || {
    'IMG_2041.png': photo('sea', 1200, 900), 'IMG_2042.png': photo('sea', 1200, 900, 0.004), 'IMG_2041 작게.png': photo('sea', 640, 480),
    'IMG_2107.png': photo('hill', 1200, 900), 'IMG_2108.png': photo('hill', 1200, 900, 0.004),
    'IMG_2300.png': photo('night', 1200, 900),
    // 작업 폴더(저장소)와 얽힌 묶음: 전부 저장소 안 / 일부만 저장소 안
    '../../Projects/site/assets/dune-1.png': photo('dune', 800, 600), '../../Projects/site/assets/dune-2.png': photo('dune', 800, 600, 0.004),
    '../../Projects/site/assets/snow-1.png': photo('snow', 800, 600), '../../Projects/site/assets/snow-2.png': photo('snow', 800, 600, 0.004),
    'snow-3.png': photo('snow', 800, 600, 0.002),
  };
  return pictures;
}

/** 개발 도구 · 오래된 프로젝트 · 어도비 · 앱에서 직접 비워야 하는 자료 */
function addDev(home) {
  const put = (p, size) => write(path.join(home, p), crypto.randomBytes(size)); const text = (p, s) => write(path.join(home, p), s);
  put('.npm/_cacache/content-v2/sha512/ab', 4 * MB); text('.npm/_logs/a.log', 'log'); put('.cache/uv/archive-v0/x', 3 * MB); put('.gradle/caches/modules-2/a.jar', 2 * MB); put('Library/Developer/Xcode/DerivedData/App-abc/Build/x.o', 5 * MB);
  put('.m2/repository/내 꾸러미.jar', 2 * MB); put('Library/Developer/Xcode/Archives/2024-01-01/App.xcarchive/app', 2 * MB); put('.claude/projects/대화.jsonl', 2 * MB);
  put('Library/Application Support/Adobe/Common/Media Cache Files/a.cfa', 6 * MB); put('Library/Application Support/Adobe/Common/Media Cache/b.mcdb', 1200 * 1000); put('Library/Application Support/Adobe/Common/Motion Graphics Templates/내 템플릿.mogrt', 2 * MB);
  // git이 기억하는 파일 목록(index). 이름만 맞으면 되므로 나머지는 비워 둔다
  const index = (root, names, version = 2) => { const head = Buffer.alloc(12); head.write('DIRC'); head.writeUInt32BE(version, 4); head.writeUInt32BE(names.length, 8); write(path.join(home, root, '.git/index'), Buffer.concat([head, ...names.map((n) => Buffer.concat([Buffer.alloc(62), Buffer.from(n), Buffer.alloc(2)]))])); };
  const project = (at, { lock = 'package.json', dir = 'node_modules', git, v } = {}) => { text(`${at}/${lock}`, '{}'); text(`${at}/src/main.js`, 'code'); put(`${at}/${dir}/lib/big.bin`, 1500 * 1000); if (git) { text(`${at}/.git/HEAD`, 'ref: refs/heads/main'); index(at, git, v); } };
  const P = 'Projects/옛날';
  project(`${P}/쇼핑몰`, { git: ['package.json', 'src/main.js'] }); project(`${P}/블로그`); put(`${P}/블로그/.next/cache/x`, 1300 * 1000); // 추천해야 하는 것
  project(`${P}/러스트`, { lock: 'Cargo.toml', dir: 'target' }); text(`${P}/러스트/target/CACHEDIR.TAG`, 'x');
  project(`${P}/모노`, { git: ['package.json'] }); project(`${P}/모노/packages/web`);
  project(`${P}/함께 저장`, { git: ['package.json', 'node_modules/lib/big.bin'] }); project(`${P}/새 형식`, { git: ['package.json'], v: 4 }); // 추천하면 안 되는 것
  project(`${P}/고치는 꾸러미`); text(`${P}/고치는 꾸러미/node_modules/mine/.git/HEAD`, 'x'); put(`${P}/목록 없음/node_modules/lib/big.bin`, 1500 * 1000); project(`${P}/그냥 target`, { lock: 'notes.txt', dir: 'target' });
  const all = (d) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => { const p = path.join(d, e.name); if (e.isDirectory()) all(p); age(p, 400); }); all(path.join(home, P));
  project(`${P}/고치지 않고 실행만`); project(`${P}/나눠 쓰는 부품`); text(`${P}/나눠 쓰는 부품/node_modules/.pnpm/lock.yaml`, 'x'); all(path.join(home, P, '고치지 않고 실행만')); all(path.join(home, P, '나눠 쓰는 부품')); fs.utimesSync(path.join(home, P, '고치지 않고 실행만/package.json'), new Date(), new Date(Date.now() - 400 * DAY));
  project('Projects/요즘 것', { git: ['package.json'] }); project(`${P}/안쪽만 최근`); all(path.join(home, P, '안쪽만 최근')); write(path.join(home, P, '안쪽만 최근/src/deep/어제.js'), 'x'); project(`${P}/어제 저장`, { git: ['package.json'] }); all(path.join(home, P, '어제 저장')); write(path.join(home, P, '어제 저장/.git/logs/HEAD'), 'commit');
}

function makeHome({ photos = false, dev = false } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'malkkeum-')));
  const a = crypto.randomBytes(2 * MB);
  const b = crypto.randomBytes(2 * MB);
  // 같은 크기지만 끝부분만 다른 파일 (지문 비교가 정확한지 확인용)
  const a2 = Buffer.from(a); a2[a2.length - 1] ^= 0xff;
  // 가운데만 다른 파일: 일부분 지문은 같을 수 있어도 전체 지문에서 걸러져야 함
  const a3 = Buffer.from(a); a3[700 * 1000] ^= 0xff;
  write(path.join(home, 'Documents/report.bin'), a);
  write(path.join(home, 'Desktop/report copy.bin'), a);
  write(path.join(home, 'Documents/sub/report (2).bin'), a);
  write(path.join(home, 'Documents/almost.bin'), a2);
  write(path.join(home, 'Documents/almost-mid.bin'), a3);
  write(path.join(home, 'Pictures/photo.bin'), b);
  write(path.join(home, 'Movies/photo-dup.bin'), b);
  write(path.join(home, 'Documents/small1.txt'), 'same');
  write(path.join(home, 'Documents/small2.txt'), 'same');
  // 건드리면 안 되는 곳들
  write(path.join(home, 'Applications/Foo.app/Contents/x.bin'), a);
  write(path.join(home, 'Pictures/Photos Library.photoslibrary/originals/p.bin'), b);
  write(path.join(home, '.hidden/secret.bin'), a);
  write(path.join(home, 'Documents/proj/node_modules/x.bin'), a);
  fs.symlinkSync(path.join(home, 'Documents/report.bin'), path.join(home, 'Desktop/link.bin'));
  fs.linkSync(path.join(home, 'Pictures/photo.bin'), path.join(home, 'Pictures/photo-hardlink.bin'));
  // 추천 대상
  write(path.join(home, 'Downloads/Installer.dmg'), crypto.randomBytes(3 * MB));
  write(path.join(home, 'Downloads/old-thing.zip'), crypto.randomBytes(2 * MB));
  age(path.join(home, 'Downloads/old-thing.zip'), 400);
  // 오래된 다운로드의 폴더: 저장소를 품은 것(표시), 깊은 곳을 최근에 고친 것(제외)
  write(path.join(home, 'Downloads/old-repo/.git/HEAD'), 'ref: refs/heads/main');
  write(path.join(home, 'Downloads/old-repo/asset.bin'), crypto.randomBytes(1300 * 1000));
  for (const p of ['old-repo/.git/HEAD', 'old-repo/asset.bin', 'old-repo/.git', 'old-repo']) age(path.join(home, 'Downloads', p), 400);
  write(path.join(home, 'Downloads/still-used/deep/notes.bin'), crypto.randomBytes(1600 * 1000));
  for (const p of ['still-used/deep', 'still-used']) age(path.join(home, 'Downloads', p), 400);
  write(path.join(home, 'Downloads/new-thing.zip'), crypto.randomBytes(2 * MB));
  write(path.join(home, 'Library/Caches/com.example.app/data'), crypto.randomBytes(2 * MB));
  write(path.join(home, 'Library/Caches/com.apple.Safari/data'), crypto.randomBytes(2 * MB));
  write(path.join(home, 'Library/Logs/app.log'), crypto.randomBytes(2 * MB));
  write(path.join(home, 'Library/Preferences/keep.plist'), a);
  write(path.join(home, '.Trash/junk.bin'), crypto.randomBytes(1 * MB));
  // 지워도 안전한 항목 확인용: 브라우저 임시 파일, 메일 첨부 사본
  write(path.join(home, 'Library/Application Support/Google/Chrome/Default/Code Cache/js/blob'), crypto.randomBytes(1500 * 1000));
  write(path.join(home, 'Library/Application Support/Google/Chrome/Default/Bookmarks'), 'keep');
  write(path.join(home, 'Library/Containers/com.apple.mail/Data/Library/Mail Downloads/A1B2/계약서.pdf'), crypto.randomBytes(300 * 1000));
  // 보안 점검 확인용: 알려진 가짜 정리 프로그램 이름의 자동 실행 항목
  write(path.join(home, 'Library/LaunchAgents/com.mackeeper.agent.plist'),
    '<?xml version="1.0"?><plist><dict><key>Label</key><string>com.mackeeper.agent</string><key>ProgramArguments</key><array><string>/Users/Shared/.helper/agent</string></array><key>RunAtLoad</key><true/></dict></plist>');
  // 작업 폴더(git 저장소) 확인용: 저장소 안의 파일과 똑같은 사본이 밖에 있다.
  // 이름·날짜만 보면 밖의 것이 원본처럼 보이지만, 저장소 안의 것을 남겨야 한다
  const hero = crypto.randomBytes(1400 * 1000);
  write(path.join(home, 'Projects/site/.git/HEAD'), 'ref: refs/heads/main');
  write(path.join(home, 'Projects/site/assets/hero copy.bin'), hero);
  write(path.join(home, 'Documents/hero.bin'), hero);
  fs.utimesSync(path.join(home, 'Documents/hero.bin'), new Date('2020-01-01'), new Date('2020-01-01'));
  // 파일 종류 탭 확인용: 디자인·동영상 파일 (작은 것도 찾아야 한다)
  write(path.join(home, 'Documents/design/logo.ai'), crypto.randomBytes(200 * 1000));
  write(path.join(home, 'Documents/design/poster.psd'), crypto.randomBytes(1500 * 1000));
  write(path.join(home, 'Documents/design/icon.eps'), crypto.randomBytes(20 * 1000));
  if (photos) {
    for (const [n, data] of Object.entries(photoSet())) write(path.join(home, 'Pictures/여행', n), data);
    for (const n of ['dune-1.png', 'dune-2.png']) age(path.join(home, 'Projects/site/assets', n), 900); // 날짜 순서 확인용: 가장 오래된 묶음
  }
  write(path.join(home, 'Movies/clip.mp4'), crypto.randomBytes(1200 * 1000));
  // 앱 탭 확인용: 오래 안 쓴 앱 하나와 그 관련 파일, 그리고 이미 지운 앱이 남긴 파일
  write(path.join(home, 'Applications/Old Tool.app/Contents/Info.plist'),
    '<?xml version="1.0"?><plist><dict><key>CFBundleIdentifier</key><string>com.example.oldtool</string><key>CFBundleName</key><string>Old Tool</string></dict></plist>');
  write(path.join(home, 'Applications/Old Tool.app/Contents/MacOS/oldtool'), crypto.randomBytes(3 * MB));
  write(path.join(home, 'Library/Application Support/Old Tool/data.db'), crypto.randomBytes(600 * 1000));
  write(path.join(home, 'Library/Caches/com.example.oldtool/blob'), crypto.randomBytes(300 * 1000));
  write(path.join(home, 'Library/Preferences/com.example.oldtool.plist'), 'prefs');
  write(path.join(home, 'Library/Caches/com.gone.ghostapp/blob'), crypto.randomBytes(400 * 1000));
  write(path.join(home, 'Library/Application Support/com.gone.ghostapp/store'), crypto.randomBytes(500 * 1000));
  write(path.join(home, 'Library/Preferences/com.gone.ghostapp.plist'), 'prefs');
  // 맥을 켤 때 자동으로 실행되는 항목 (최적화 탭 확인용)
  write(path.join(home, 'Library/LaunchAgents/com.example.updater.plist'),
    '<?xml version="1.0"?><plist><dict><key>Label</key><string>com.example.updater</string><key>ProgramArguments</key><array><string>/Applications/Example Updater.app/Contents/MacOS/updater</string></array><key>RunAtLoad</key><true/></dict></plist>');
  write(path.join(home, 'Movies/big.mov'), crypto.randomBytes(101 * MB));
  if (dev) addDev(home);
  return home;
}


module.exports = { makeHome, MB, png, photoSet };
