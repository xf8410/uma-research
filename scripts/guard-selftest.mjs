#!/usr/bin/env node
/**
 * guard 反例自检：在临时目录搭最小仓，逐项注入坏改动，
 * 断言 claims-guard 的纯函数校验能让每种坏改动变红、好改动保持绿。
 * CI 在主校验后运行此脚本；本地用法同 workflow。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {checkStandalone, compareClaims, checkDirectionChange, countLines, DEFAULT_CONFIG} from './claims-guard.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claims-guard-selftest-'));
const cfg = {
  ...DEFAULT_CONFIG,
  index: {path: 'INDEX.json', dir: 'ci', include: '*.md', recursive: false},
  codeIndexGeneratedBlock: false,
};
const write = (rel, text) => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), {recursive: true}); fs.writeFileSync(p, text); };
const baseClaims = () => ([
  {id: 'c-verified', claim: 'fixture verified', evidence: ['ci/A.md'], status: 'verified', commit: 'abc1234', supersedes: [], invalidated_by: null, depends_on: [], requires_before_direction_change: ['c-open']},
  {id: 'c-open', claim: 'fixture open', evidence: ['ci/A.md'], status: 'open', commit: 'abc1234', supersedes: [], invalidated_by: null, depends_on: [], requires_before_direction_change: [], progress: {done: 0, total: 1}, verification_needed: 'run the fixture probe and keep raw output'},
  {id: 'c-old', claim: 'fixture old', evidence: ['ci/A.md'], status: 'superseded', commit: 'abc1234', supersedes: [], invalidated_by: 'c-verified', counter_evidence: 'fixture counter evidence', depends_on: [], requires_before_direction_change: []},
]);
function setup() {
  fs.rmSync(root, {recursive: true, force: true});
  write('ci/A.md', '# Fixture A\n');
  write('ci/B.md', '# Fixture B\n');
  write('AGENTS.md', '# fixture\nCLAIMS.json DIRECTION_CHANGE\n');
  write('.github/CODEOWNERS', 'CLAIMS.json @xf8410\nAGENTS.md @xf8410\n');
  write('DEPRECATED.md', '# fixture\n\n| 文档/claim | 状态 | 原因 | 现行权威 |\n|---|---|---|---|\n| `OLD.md` | 作废 | fixture | `ci/A.md` |\n');
  write('CODE_INDEX.md', '# fixture\n[A](ci/A.md)\n');
  const docs = ['A.md', 'B.md'].map((file) => {
    const text = fs.readFileSync(path.join(root, 'ci', file), 'utf8');
    return {file, lines: countLines(text), bytes: fs.statSync(path.join(root, 'ci', file)).size, title: file.replace('.md', '')};
  });
  write('INDEX.json', JSON.stringify({generated: 'selftest', docs}, null, 1));
  write('CLAIMS.json', JSON.stringify({schema_version: 1, guard: cfg, claims: baseClaims()}, null, 1));
  try { fs.unlinkSync(path.join(root, 'DIRECTION_CHANGE.md')); } catch {}
}
const setClaims = (fn) => { const d = JSON.parse(fs.readFileSync(path.join(root, 'CLAIMS.json'), 'utf8')); fn(d.claims); write('CLAIMS.json', JSON.stringify(d, null, 1)); };
const directionText = (body = {}) => [
  '# Direction Change',
  `- claim_id: ${body.claim_id ?? 'c-verified'}`,
  `- direction_from: ${body.direction_from ?? 'old direction'}`,
  `- direction_to: ${body.direction_to ?? 'new direction'}`,
  `- reproduce_command: ${body.reproduce_command ?? '`node fixture-probe.mjs`'}`,
  `- raw_output: ${body.raw_output ?? 'probe result 42'}`,
  `- falsified_evidence: ${body.falsified_evidence ?? 'c-verified'}`,
  `- counter_evidence_commit: ${body.counter_evidence_commit ?? 'def5678'}`,
  `- open_verifications: ${body.open_verifications ?? 'c-open'}`,
  `- open_verifications_result: ${body.open_verifications_result ?? 'c-open closed by fixture probe'}`,
  `- downgrade: ${body.downgrade ?? 'no'}`,
  `- error_metric: ${body.error_metric ?? 'n/a'}`,
  `- supersedes: ${body.supersedes ?? 'c-verified'}`,
  '',
].join('\n');

let failures = 0;
function expect(name, errs, shouldPass) {
  const ok = shouldPass ? errs.length === 0 : errs.length > 0;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${shouldPass ? '' : ' -> ' + (errs[0] || 'no error')}`);
  if (!ok) failures++;
}
async function standalone(name, mutate, shouldPass) {
  setup(); mutate(); expect(name, await checkStandalone(root, cfg), shouldPass);
}

await standalone('baseline passes', () => {}, true);
await standalone('duplicate id rejected', () => setClaims((cs) => cs.push({...cs[0]})), false);
await standalone('broken sum rejected', () => setClaims((cs) => { cs[0].numbers = {parts: [1, 1], total: 3}; }), false);
await standalone('ratio numerator>denominator rejected', () => setClaims((cs) => { cs[0].numbers = {ratios: [{label: 'x', numerator: 3, denominator: 2}]}; }), false);
await standalone('missing evidence file rejected', () => setClaims((cs) => { cs[0].evidence = ['ci/NOPE.md']; }), false);
await standalone('superseded without counter_evidence rejected', () => setClaims((cs) => { cs[2].counter_evidence = ''; }), false);
await standalone('stale INDEX (unindexed file) rejected', () => write('ci/EXTRA.md', '# Extra\n'), false);
await standalone('deprecated doc re-cited rejected', () => {
  write('DEPRECATED.md', '# fixture\n\n| 文档/claim | 状态 | 原因 | 现行权威 |\n|---|---|---|---|\n| `B.md` | 作废 | fixture | `ci/A.md` |\n');
}, false);
await standalone('placeholder DIRECTION_CHANGE rejected', () => write('DIRECTION_CHANGE.md', fs.readFileSync(path.join(process.cwd(), 'templates', 'DIRECTION_CHANGE.md'), 'utf8')), false);
await standalone('filled DIRECTION_CHANGE passes standalone', () => write('DIRECTION_CHANGE.md', directionText()), true);

// diff: supersede while required verification still open -> reject; close it -> pass
{
  setup();
  const base = baseClaims();
  const head = baseClaims();
  head[0] = {...head[0], status: 'superseded', invalidated_by: 'c-verified', counter_evidence: 'new probe contradicts fixture'};
  head[0].id = 'c-verified';
  const head2 = JSON.parse(JSON.stringify(head));
  // c-verified superseded by itself is inconsistent standalone; use compareClaims only with a new claim
  const headWithNew = [...head2, {id: 'c-new', claim: 'replacement', evidence: ['ci/A.md'], status: 'verified', commit: 'def5678', supersedes: ['c-verified'], invalidated_by: null, depends_on: [], requires_before_direction_change: []}];
  headWithNew[0].invalidated_by = 'c-new';
  expect('diff: supersede with open prerequisite rejected', compareClaims(base, headWithNew, directionText()), false);
  headWithNew[1].status = 'verified'; delete headWithNew[1].progress; delete headWithNew[1].verification_needed;
  expect('diff: supersede after prerequisite closed passes', compareClaims(base, headWithNew, directionText()), true);
  const inplace = baseClaims(); inplace[0].claim = 'quietly rewritten';
  expect('diff: in-place rewrite of verified rejected', compareClaims(base, inplace, null), false);
  expect('direction: downgrade without metric rejected', checkDirectionChange(directionText({downgrade: 'yes', error_metric: 'n/a'}), new Map(base.map((c) => [c.id, c]))), false);
  expect('direction: downgrade with PSNR passes', checkDirectionChange(directionText({downgrade: 'yes', error_metric: 'PSNR 38.2 dB vs astcenc golden'}), new Map(base.map((c) => [c.id, c]))), true);
}

fs.rmSync(root, {recursive: true, force: true});
if (failures) { console.error(`guard-selftest FAIL: ${failures} case(s)`); process.exit(1); }
console.log('guard-selftest OK');
