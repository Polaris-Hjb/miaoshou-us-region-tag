/**
 * rules.js 规则内核单元测试（Node 直接运行，无第三方依赖）
 * 用法：node dev-mock/test-rules.js
 */
'use strict';

const path = require('path');
const RULES = require(path.join(__dirname, '..', 'content', 'rules.js'));

let passed = 0;
let failed = 0;

function check(name, cond, detail) {
  if (cond) {
    passed++;
    console.log('  PASS  ' + name);
  } else {
    failed++;
    console.log('  FAIL  ' + name + (detail ? '  → ' + detail : ''));
  }
}

// 通过 parseStateZip + classify 走完整链路（与页面实际文本一致）
function runWithValue(valueText) {
  const parsed = RULES.parseStateZip(valueText);
  return RULES.classify(parsed.stateRaw, parsed.zipRaw);
}

console.log('\n[1] 验收样本（页面文本格式：州全名 / 5 位邮编）');
[
  ['Pennsylvania / 16105', 'east', 'state', 'PA', '16105'],
  ['Nevada / 89701', 'west', 'state', 'NV', '89701'],
  ['Georgia / 30011', 'east', 'state', 'GA', '30011'],
  ['California / 90069', 'west', 'state', 'CA', '90069'],
  ['Ohio / 43526', 'central', 'state', 'OH', '43526'],
  ['California / 93215', 'west', 'state', 'CA', '93215']
].forEach(([text, region, basis, abbr, zip]) => {
  const r = runWithValue(text);
  check(
    text + ' → ' + region,
    r.region === region && r.basis === basis && r.stateAbbr === abbr && r.zip === zip,
    JSON.stringify({ region: r.region, basis: r.basis, abbr: r.stateAbbr, zip: r.zip, reason: r.reason })
  );
});

console.log('\n[2] 真实页面出现的州样本');
[
  ['Illinois / 60614', 'central'],
  ['Alabama / 35640', 'east'],
  ['Massachusetts / 02568', 'east'],
  ['Iowa / 52722', 'central'],
  ['Nevada / 89135', 'west'],
  ['Ohio / 43906', 'central'],
  ['Maryland / 21797', 'east'],
  ['South Dakota / 57064', 'central'],
  ['Michigan / 48381', 'central'],
  ['New Mexico / 88130', 'west'],
  ['Louisiana / 70112', 'central'] // 本次补入美中的州
].forEach(([text, region]) => {
  const r = runWithValue(text);
  check(text + ' → ' + region, r.region === region, r.region + ' / ' + r.reason);
});

console.log('\n[3] 书写变体');
check('全角斜杠 Pennsylvania／16105 → east', runWithValue('Pennsylvania／16105').region === 'east');
check('多余空格 "  pennsylvania  /  16105 " → east', runWithValue('  pennsylvania  /  16105 ').region === 'east');
check('两字母缩写 "PA / 16105" → east（按州）', (() => { const r = runWithValue('PA / 16105'); return r.region === 'east' && r.basis === 'state' && r.stateAbbr === 'PA'; })());
check('小写缩写 "pa / 16105" → east', runWithValue('pa / 16105').region === 'east');
check('ZIP+4 "Texas / 75001-1234" → central，邮编取 75001', (() => { const r = runWithValue('Texas / 75001-1234'); return r.region === 'central' && r.zip === '75001'; })());
check('无斜杠 "Pennsylvania 16105" → east', runWithValue('Pennsylvania 16105').region === 'east');
check('无斜杠带逗号 "Pennsylvania, 16105" → east', runWithValue('Pennsylvania, 16105').region === 'east');
check('Washington / 98101 → WA → west', (() => { const r = runWithValue('Washington / 98101'); return r.region === 'west' && r.stateAbbr === 'WA'; })());
check('Washington, D.C. / 20001 → DC → east', (() => { const r = runWithValue('Washington, D.C. / 20001'); return r.region === 'east' && r.stateAbbr === 'DC'; })());
check('District of Columbia / 20001 → east', (() => { const r = runWithValue('District of Columbia / 20001'); return r.region === 'east' && r.stateAbbr === 'DC'; })());
check('只有州无邮编 "Pennsylvania" → east（按州），zip 为 null', (() => { const r = runWithValue('Pennsylvania'); return r.region === 'east' && r.basis === 'state' && r.zip === null; })());

console.log('\n[4] 州优先、邮编兜底、冲突以州为准');
check('州与邮编冲突 California / 16105 → west，conflict=true，title 注明以州为准', (() => {
  const r = runWithValue('California / 16105');
  return r.region === 'west' && r.basis === 'state' && r.conflict === true && /以州为准/.test(r.title) && /按州/.test(r.title);
})());
check('州与邮编冲突 Ohio / 90069-1234 → central，conflict=true', (() => {
  const r = runWithValue('Ohio / 90069-1234');
  return r.region === 'central' && r.conflict === true && r.zip === '90069';
})());
check('州未识别 + 邮编 16105 → east（按邮编）', (() => {
  const r = runWithValue('Atlantis / 16105');
  return r.region === 'east' && r.basis === 'zip' && r.stateAbbr === null && /按邮编/.test(r.title) && /未识别/.test(r.reason);
})());
check('州缺失（空）+ 邮编 43526 → central（按邮编）', (() => {
  const r = RULES.classify('', '43526');
  return r.region === 'central' && r.basis === 'zip' && /州字段缺失/.test(r.reason);
})());

console.log('\n[5] 邮编首位分段边界');
[
  ['09999', 'east'], ['39999', 'east'],
  ['40000', 'central'], ['79999', 'central'],
  ['80000', 'west'], ['99999', 'west']
].forEach(([zip, region]) => {
  const r = RULES.classify('', zip);
  check('邮编 ' + zip + ' → ' + region, r.region === region && r.basis === 'zip', r.region);
});

console.log('\n[6] 待确认（不得默认归仓）');
check('非美国州 Ontario / M5V 2T6 → 待确认，原因写明', (() => {
  const r = runWithValue('Ontario / M5V 2T6');
  return r.region === 'unconfirmed' && r.label === '待确认' && r.basis === 'none' && /州未识别/.test(r.reason);
})());
check('空字段 "" → 待确认，原因=缺少州和邮编', (() => {
  const r = RULES.classify('', '');
  return r.region === 'unconfirmed' && r.reason === '缺少州和邮编' && /待确认/.test(r.title);
})());
check('州未识别 + 邮编格式非法 "Narnia / 1234" → 待确认', (() => {
  const r = runWithValue('Narnia / 1234');
  return r.region === 'unconfirmed' && r.zip === null && /邮编无效/.test(r.reason);
})());
check('州未识别 + 无邮编 "Narnia" → 待确认', (() => {
  const r = RULES.classify('Narnia', '');
  return r.region === 'unconfirmed' && /缺少邮编/.test(r.reason);
})());

console.log('\n[7] title 提示与结构');
(() => {
  const r = runWithValue('Pennsylvania / 16105');
  check('按州 title 含依据/州/邮编/结果', /判定依据：按州/.test(r.title) && /Pennsylvania \(PA\)/.test(r.title) && /16105/.test(r.title) && /美东/.test(r.title), r.title);
  const z = runWithValue('Atlantis / 16105');
  check('按邮编 title 含依据/邮编首位/结果', /判定依据：按邮编/.test(z.title) && /首位 1 → 美东/.test(z.title), z.title);
})();
check('包裹号提取 MS20261220181817100', RULES.extractPackageNo('xxx MS20261220181817100 yyy') === 'MS20261220181817100');
check('包裹号提取不到返回 null', RULES.extractPackageNo('no package here') === null);

console.log('\n[8] 默认州表完整性');
(() => {
  const all = Object.keys(RULES.STATE_ABBR_TO_REGION);
  const unique = new Set(all);
  check('三仓州表共 51 个条目（50 州 + DC）', all.length === 51, '实际 ' + all.length);
  check('三仓州表无重复州', unique.size === 51, '去重后 ' + unique.size);
  check('州表覆盖全部 50 州 + DC', Object.keys(RULES.US_STATE_ABBRS).every((a) => unique.has(a)));
  check('LA 归美中', RULES.getStateRegion('LA') === 'central');
})();

console.log('\n========================================');
console.log('通过 ' + passed + ' 项，失败 ' + failed + ' 项');
if (failed > 0) process.exitCode = 1;
