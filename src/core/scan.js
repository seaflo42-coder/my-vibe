'use strict';
// 검사 한 번의 전체 흐름: 폴더 훑기 → 중복 찾기 → 정리 추천.
const path = require('path');
const { walk } = require('./walk');
const { findDuplicates, pickOriginal } = require('./duplicates');
const { buildRecommendations, category } = require('./recommend');
const { partsFinder } = require('./parts');
const { findAgents } = require('./agents');
const { cloneIds, realWaste } = require('./clones');
const { TYPE_GROUPS, EXT_SET, indexByType, summarize } = require('./filetypes');

const KEEP_MIN = 100 * 1000; // 이보다 작은 파일은 정리 효과가 거의 없어 기억하지 않음

/** 찾는 항목을 늘릴 때마다 올린다. 예전 결과에는 새 항목이 없다는 것을 화면에서 알려 준다 */
const RULES = 3;

async function runScan({ home, roots, minDupSize = 1000 * 1000, useBirthtime = process.platform === 'darwin', onProgress = () => {}, isCancelled = () => false, cache = null, readClones = cloneIds, maxGroups = 20000 }) {
  const started = Date.now();
  const files = []; const parts = partsFinder();
  const scanRoots = roots && roots.length ? roots : [home];
  const walkStats = await walk({
    roots: scanRoots,
    skipPaths: [path.join(home, 'Library')],
    minSize: KEEP_MIN,
    keepExts: EXT_SET, // 확장자로 찾을 수 있는 파일은 작아도 기억해 둔다
    onFile: (f) => files.push(f),
    onDir: parts.onDir,
    onProgress: (p) => onProgress({ phase: 'walk', ...p }),
    isCancelled,
  });
  if (isCancelled()) return null;

  const allGroups = await findDuplicates(files, {
    minSize: minDupSize,
    onProgress: (p) => onProgress({ phase: 'hash', ...p }),
    isCancelled,
    cache,
  });
  if (isCancelled()) return null;

  // 원본과 공간을 나눠 쓰는 사본(맥의 복제본)을 가려내, 절약 용량을 실제로 늘어나는 만큼으로 고친다
  const members = allGroups.flatMap((g) => g.files);
  const ids = await readClones(members.map((f) => f.path));
  members.forEach((f, i) => { if (ids[i]) f.clone = ids[i]; });
  for (const g of allGroups) g.wasted = realWaste(g.size, g.files);
  allGroups.sort((a, b) => b.wasted - a.wasted || b.size - a.size);
  if (isCancelled()) return null;

  const categories = await buildRecommendations({
    home, files, parts, useBirthtime,
    onProgress: (p) => onProgress({ phase: 'recommend', ...p }),
    isCancelled,
  });
  if (isCancelled()) return null;

  // AI 작업이 남긴 것: 잃는 것이 없다고 확인된 것만 추천하고, 나머지는 남긴 까닭과 함께 알려 준다
  onProgress({ phase: 'recommend', label: 'AI 작업이 남긴 것' });
  const ai = await findAgents({ home, repos: parts.repos(), useBirthtime, isCancelled });
  if (isCancelled()) return null;
  ai.items = ai.items.filter((i) => !categories.some((c) => c.items.some((d) => d.isDir && i.path.startsWith(d.path + path.sep)))); // 폴더째 이미 나온 것은 두 번 세지 않는다
  if (ai.items.length) categories.push(category('ai', 'AI 작업이 남긴 것', '클로드 코드와 코덱스가 따로 작업하려고 만든 프로젝트 복사본, 그 안의 부품, 지난 버전이에요. 거기에만 있는 작업이 없다고 확인된 것만 골랐어요. 원본 프로젝트는 그대로예요.', 'review', ai.items));
  if (ai.chats.length) categories.push(category('chats', 'AI와 나눈 오래된 대화', '클로드 코드와 코덱스에서 한 달 넘게 열지 않은 대화 기록이에요. 지우면 그 대화를 다시 열거나 이어서 할 수 없어요. 프로젝트 파일과 기억해 둔 내용은 그대로예요.', 'review', ai.chats));

  const slim = (f) => ({ path: f.path, size: f.size, mtimeMs: f.mtimeMs, ...(f.repo ? { repo: true } : null), ...(f.clone ? { clone: f.clone } : null) });
  // 확장자별 묶음: 화면에는 요약만 보내고, 파일 목록은 앱 본체가 갖고 있다가 필요한 만큼만 건넨다
  const byExt = indexByType(files);
  const typeFiles = {};
  for (const [e, arr] of byExt) typeFiles[e] = arr.map(slim);
  const groups = allGroups.slice(0, maxGroups).map((g) => ({ ...g, keep: pickOriginal(g.files).path, files: g.files.map(slim) }));
  return {
    rules: RULES,
    roots: scanRoots,
    typeGroups: TYPE_GROUPS,
    types: summarize(byExt),
    typeFiles,
    groups,
    // 화면에는 다 못 보여줘도, "사본 하나는 꼭 남긴다"는 보호는 모든 묶음에 걸려야 한다
    moreGroups: allGroups.slice(maxGroups).map((g) => ({ keep: pickOriginal(g.files).path, files: g.files.map(slim) })),
    categories,
    held: ai.held,
    summary: {
      files: walkStats.files,
      bytes: walkStats.bytes,
      denied: walkStats.denied,
      dupGroups: allGroups.length,
      dupFiles: allGroups.reduce((n, g) => n + g.files.length - 1, 0),
      dupHidden: allGroups.length - groups.length, // 너무 많아 화면에 다 보여주지 못한 묶음 수
      dupWasted: allGroups.reduce((n, g) => n + g.wasted, 0),
      recoTotal: categories.reduce((n, c) => n + c.total, 0),
      elapsedMs: Date.now() - started,
    },
  };
}

module.exports = { runScan, RULES };
