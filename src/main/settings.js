'use strict';
// 이 맥에만 두는 작은 설정 파일. 여러 기능이 한 파일을 나눠 쓰므로, 적는 일은 한 줄로 세워 서로 지우지 않게 한다.
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');

module.exports = function settings(dir) {
  const file = path.join(dir, 'settings.json');
  let all = {}; try { all = JSON.parse(fs.readFileSync(file, 'utf8')) || {}; } catch { /* 처음이거나 읽을 수 없으면 기본값 */ }
  let line = Promise.resolve();
  const write = async () => { await fsp.mkdir(dir, { recursive: true }); await fsp.writeFile(`${file}.new`, JSON.stringify(all)); await fsp.rename(`${file}.new`, file); };
  return { get: (key) => all[key], set: (key, v) => { all = { ...all, [key]: v }; line = line.then(write).catch(() => {}); return line; } };
};
