#!/usr/bin/env node
/**
 * claims-guard: 结论仓机器校验（L3）。
 *
 * 校验对象（由 CLAIMS.json 的 guard 配置指定，缺省见 DEFAULT_CONFIG）：
 *   CLAIMS.json  结论登记表：唯一 id、证据文件存在、引用可达、算术自洽、
 *                supersedes/invalidated_by/counter_evidence/commit 留痕、
 *                verified 不得依赖 open、reported/open 必须写 verification_needed
 *   INDEX.json   文档索引与磁盘实测一致（行数 = text.split('\n').length，
 *                与既有 uma-offline/uma-research 生成器口径一致；bytes 同理）
 *   DEPRECATED.md 被淘汰条目不得被 verified 结论当证据、不得进 INDEX
 *   CODE_INDEX.md 本地代码行数（生成块）与实测一致；相对链接存在；
 *                --online 时跨仓 blob 链接在目标仓存在
 *   AGENTS.md / CODEOWNERS 入口文件存在且 CODEOWNERS 锁住 CLAIMS.json 与 AGENTS.md
 *   DIRECTION_CHANGE.md 根目录存在时必须填满（模板在 templates/，不校验）
 *
 * 方向变更 diff 校验（CI 传入 BASE_SHA 时，本地可用 CLAIMS_BASE_FILE 代替 git）：
 *   verified/decision 结论禁止原地改字（须新增 claim 并 supersede）；
 *   转 superseded/deprecated 须有 DIRECTION_CHANGE + counter_evidence + commit，
 *   且其 requires_before_direction_change 目标在新版已关闭（非 open/reported）。
 *
 * 用法: node scripts/claims-guard.mjs [--online]
 * 环境: BASE_SHA=<sha>（用 git show 读取基线 CLAIMS.json）
 *       CLAIMS_BASE_FILE=<path>（直接读基线文件，离线测试用）
 *       GUARD_ONLINE=1 等价 --online
 */
import fs from 'node:fs';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const STATUSES = ['verified', 'reported', 'inferred', 'open', 'decision', 'superseded', 'deprecated'];
export const DEFAULT_CONFIG = {
  claimsFile: 'CLAIMS.json',
  index: null,
  deprecatedFile: 'DEPRECATED.md',
  codeIndexFile: 'CODE_INDEX.md',
  codeIndexGeneratedBlock: false,
  agentsFile: 'AGENTS.md',
  codeownersFile: '.github/CODEOWNERS',
  directionChangeFile: 'DIRECTION_CHANGE.md',
  directionTemplateFile: 'templates/DIRECTION_CHANGE.md',
};
export const countLines = (text) => (text === '' ? 1 : text.split('\n').length);
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const COMMIT_RE = /^[0-9a-f]{7,40}$/i;
const isHttp = (s) => /^https?:\/\//i.test(s);

function readText(root, rel) {
  try { return fs.readFileSync(path.join(root, rel), 'utf8'); } catch { return null; }
}
function evidenceLocalPath(ev) {
  if (isHttp(ev)) return null;
  let p = ev.split('#')[0].split('@')[0].trim();
  if (p.startsWith('./')) p = p.slice(2);
  return p;
}
function globToRegExp(glob) {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp('^' + esc + '$');
}
export function parseDeprecated(text) {
  const tokens = new Map(); // token -> {reason, authority[]}
  for (const line of text.split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2) continue;
    if (/^:?-{2,}:?$/.test(cells[0]) || cells[0] === '文档' || cells[0] === '文档/claim') continue;
    const tok = cells[0].replace(/`/g, '').trim();
    if (!tok) continue;
    const authority = [...(cells[3] || '').matchAll(/`([^`]+)`/g)].map((m) => m[1].trim());
    tokens.set(tok, {reason: cells[2] || '', authority});
  }
  return tokens;
}
export function parseDirectionChange(text) {
  const fields = {};
  const lines = text.split('\n');
  let cur = null;
  for (const line of lines) {
    const m = line.match(/^\s*-\s*([a-z_]+):\s*(.*)$/);
    if (m) { cur = m[1]; fields[cur] = m[2].trim(); continue; }
    if (cur && /^\s+\S/.test(line)) fields[cur] = (fields[cur] + '\n' + line.trim()).trim();
  }
  return fields;
}
const PLACEHOLDER_RE = /TODO|TBD|placeholder|<[^>]*填写|示例值|待填写/i;
export function checkDirectionChange(text, claimsById) {
  const errs = [];
  const f = parseDirectionChange(text);
  const required = ['claim_id', 'direction_from', 'direction_to', 'reproduce_command', 'raw_output',
    'falsified_evidence', 'counter_evidence_commit', 'open_verifications', 'open_verifications_result',
    'downgrade', 'error_metric', 'supersedes'];
  for (const k of required) {
    if (!(k in f)) errs.push(`DIRECTION_CHANGE 缺字段: ${k}`);
    else if (!f[k] || PLACEHOLDER_RE.test(f[k])) errs.push(`DIRECTION_CHANGE 字段未填/为占位: ${k}`);
  }
  if (errs.length) return errs;
  const idsIn = (s) => [...s.matchAll(/[a-z0-9][a-z0-9-]*/g)].map((m) => m[0]).filter((x) => claimsById.has(x) || /^[a-z]+-[a-z-]+$/.test(x));
  const claimId = f.claim_id.trim();
  if (!claimsById.has(claimId)) errs.push(`DIRECTION_CHANGE claim_id 不存在于 CLAIMS: ${claimId}`);
  if (f.reproduce_command.length < 5) errs.push('DIRECTION_CHANGE reproduce_command 过短');
  if (!f.raw_output.split('\n').some((l) => l.trim())) errs.push('DIRECTION_CHANGE raw_output 为空');
  if (!COMMIT_RE.test(f.counter_evidence_commit.trim())) errs.push(`DIRECTION_CHANGE counter_evidence_commit 非法: ${f.counter_evidence_commit}`);
  for (const key of ['falsified_evidence', 'supersedes', 'open_verifications']) {
    for (const id of idsIn(f[key])) if (!claimsById.has(id)) errs.push(`DIRECTION_CHANGE ${key} 引用不存在的 claim: ${id}`);
  }
  if (!idsIn(f.falsified_evidence).includes(claimId) && !idsIn(f.supersedes).includes(claimId))
    errs.push('DIRECTION_CHANGE falsified_evidence/supersedes 必须包含 claim_id');
  for (const id of idsIn(f.open_verifications))
    if (!f.open_verifications_result.includes(id)) errs.push(`DIRECTION_CHANGE open_verifications_result 未交代: ${id}`);
  const dg = f.downgrade.trim().toLowerCase();
  if (!['yes', 'no'].includes(dg)) errs.push(`DIRECTION_CHANGE downgrade 须为 yes/no，当前: ${f.downgrade}`);
  else if (dg === 'yes' && !(/(PSNR|RMSE|SSIM|像素|音频)/i.test(f.error_metric) && /\d/.test(f.error_metric)))
    errs.push('DIRECTION_CHANGE 降级时 error_metric 须含 PSNR/RMSE/SSIM/像素/音频 及数字');
  else if (dg === 'no' && !/\b(n\/a|none|无|不适用)\b/i.test(f.error_metric))
    errs.push('DIRECTION_CHANGE 未降级时 error_metric 须写 n/a');
  return errs;
}
export function compareClaims(baseClaims, headClaims, directionText) {
  const errs = [];
  const base = new Map(baseClaims.map((c) => [c.id, c]));
  const head = new Map(headClaims.map((c) => [c.id, c]));
  const claimsById = head;
  let dir = null, dirErrs = [];
  if (directionText != null) { dir = parseDirectionChange(directionText); dirErrs = checkDirectionChange(directionText, claimsById); }
  for (const [id, b] of base) {
    const h = head.get(id);
    if (!h) { errs.push(`diff: claim 被删除（须 supersede 留痕）: ${id}`); continue; }
    if (b.claim !== h.claim && ['verified', 'decision'].includes(b.status) && h.status === b.status)
      errs.push(`diff: ${id} 原地改结论文字（须新增 claim 并 supersede）`);
    const deactivating = ['superseded', 'deprecated'].includes(h.status) && !['superseded', 'deprecated'].includes(b.status);
    if (deactivating) {
      if (!directionText) errs.push(`diff: ${id} 转 ${h.status} 但无 DIRECTION_CHANGE.md`);
      else {
        errs.push(...dirErrs.map((e) => 'diff: ' + e));
        const sup = dir ? [...(dir.supersedes || '').matchAll(/[a-z0-9-]+/g)].map((m) => m[0]) : [];
        const fal = dir ? [...(dir.falsified_evidence || '').matchAll(/[a-z0-9-]+/g)].map((m) => m[0]) : [];
        if (!sup.includes(id) && !fal.includes(id)) errs.push(`diff: DIRECTION_CHANGE 未点名被推翻的 ${id}`);
      }
      if (!h.counter_evidence || (Array.isArray(h.counter_evidence) ? !h.counter_evidence.length : !String(h.counter_evidence).trim()))
        errs.push(`diff: ${id} 缺 counter_evidence`);
      if (!COMMIT_RE.test(h.commit || '')) errs.push(`diff: ${id} 缺合法 commit`);
      for (const req of b.requires_before_direction_change || []) {
        const t = head.get(req);
        if (!t || !['verified', 'decision'].includes(t.status))
          errs.push(`diff: ${id} 的前置验证 ${req} 未关闭（当前 ${t ? t.status : '缺失'}），不得切换方向`);
      }
    }
    if (b.status === 'open' && h.status === 'verified' && h.progress && h.progress.done !== h.progress.total)
      errs.push(`diff: ${id} 由 open 转 verified 但 progress 未完成 (${h.progress.done}/${h.progress.total})`);
  }
  return errs;
}
function checkCycles(claims, byId, field, errs) {
  const state = new Map();
  const visit = (id, stack) => {
    if (state.get(id) === 2) return;
    if (state.get(id) === 1) { errs.push(`引用成环 (${field}): ${[...stack, id].join(' -> ')}`); return; }
    state.set(id, 1);
    for (const dep of byId.get(id)?.[field] || []) if (byId.has(dep)) visit(dep, [...stack, id]);
    state.set(id, 2);
  };
  for (const c of claims) visit(c.id, []);
}
export async function checkStandalone(root, cfg, opts = {}) {
  const errs = [];
  const claimsText = readText(root, cfg.claimsFile);
  if (claimsText == null) return [`缺少 ${cfg.claimsFile}`];
  let data;
  try { data = JSON.parse(claimsText); } catch (e) { return [`${cfg.claimsFile} 不是合法 JSON: ${e.message}`]; }
  const claims = Array.isArray(data) ? data : data.claims;
  if (!Array.isArray(claims) || !claims.length) return [`${cfg.claimsFile} 缺 claims 数组`];
  const byId = new Map();
  for (const c of claims) {
    if (!c.id || !ID_RE.test(c.id)) errs.push(`非法 claim id: ${c.id}`);
    if (byId.has(c.id)) errs.push(`claim id 重复: ${c.id}`);
    byId.set(c.id, c);
    if (!c.claim?.trim()) errs.push(`${c.id}: claim 为空`);
    if (!STATUSES.includes(c.status)) errs.push(`${c.id}: status 非法 ${c.status}`);
    if (!Array.isArray(c.evidence) || !c.evidence.length) errs.push(`${c.id}: evidence 为空`);
    for (const ev of c.evidence || []) {
      const lp = evidenceLocalPath(String(ev));
      if (lp && !fs.existsSync(path.join(root, lp))) errs.push(`${c.id}: 证据文件不存在 ${lp}`);
    }
    const refs = [
      ...(c.supersedes || []), ...(c.depends_on || []), ...(c.requires_before_direction_change || []),
      ...(c.invalidated_by ? [c.invalidated_by] : []),
    ];
    for (const r of refs) {
      if (r === c.id) errs.push(`${c.id}: 自引用 ${r}`);
      else if (!byId.has(r) && !claims.some((x) => x.id === r)) errs.push(`${c.id}: 引用不存在的 claim ${r}`);
    }
    if (['verified'].includes(c.status)) {
      if (!COMMIT_RE.test(c.commit || '')) errs.push(`${c.id}: verified 须有合法 commit`);
      if (c.invalidated_by) errs.push(`${c.id}: verified 不得有 invalidated_by`);
      for (const d of c.depends_on || []) {
        const t = claims.find((x) => x.id === d);
        if (t && ['open', 'reported', 'inferred'].includes(t.status)) errs.push(`${c.id}: verified 不得依赖 ${t.status} 的 ${d}`);
      }
    }
    if (['reported', 'open'].includes(c.status) && !c.verification_needed?.trim())
      errs.push(`${c.id}: ${c.status} 须写 verification_needed`);
    if (['superseded', 'deprecated'].includes(c.status)) {
      if (!c.invalidated_by) errs.push(`${c.id}: 已淘汰须有 invalidated_by`);
      if (!c.counter_evidence || (Array.isArray(c.counter_evidence) ? !c.counter_evidence.length : !String(c.counter_evidence).trim()))
        errs.push(`${c.id}: 已淘汰须有 counter_evidence`);
      if (!COMMIT_RE.test(c.commit || '')) errs.push(`${c.id}: 已淘汰须有合法 commit`);
    }
    if (c.progress) {
      const {done, total} = c.progress;
      if (!Number.isInteger(done) || !Number.isInteger(total) || done < 0 || total <= 0 || done > total)
        errs.push(`${c.id}: progress 非法 done=${done} total=${total}`);
      if (c.status === 'open' && done === total) errs.push(`${c.id}: progress 已完成却仍 open`);
    }
    if (c.numbers) {
      const n = c.numbers;
      if (Array.isArray(n.parts) && typeof n.total === 'number') {
        const sum = n.parts.reduce((a, b) => a + b, 0), tol = n.tolerance ?? 1e-6;
        if (Math.abs(sum - n.total) > tol) errs.push(`${c.id}: numbers 分项和 ${sum} != total ${n.total}`);
      }
      for (const r of n.ratios || [])
        if (!(r.denominator > 0 && r.numerator >= 0 && r.numerator <= r.denominator))
          errs.push(`${c.id}: numbers.ratios 非法 ${r.label} ${r.numerator}/${r.denominator}`);
      for (const [k, v] of Object.entries(n.counts || {}))
        if (!Number.isInteger(v) || v < 0) errs.push(`${c.id}: numbers.counts.${k} 非法 ${v}`);
    }
  }
  for (const c of claims) for (const old of c.supersedes || []) {
    const t = byId.get(old);
    if (t && !['superseded', 'deprecated'].includes(t.status)) errs.push(`${c.id}: supersedes 的 ${old} 状态须为 superseded/deprecated（当前 ${t.status}）`);
    if (t && t.invalidated_by !== c.id) errs.push(`${c.id}: supersedes 的 ${old}，其 invalidated_by 须回指 ${c.id}`);
  }
  checkCycles(claims, byId, 'supersedes', errs);
  checkCycles(claims, byId, 'depends_on', errs);
  // DEPRECATED
  let deprecated = new Map();
  if (cfg.deprecatedFile) {
    const dt = readText(root, cfg.deprecatedFile);
    if (dt == null) errs.push(`缺少 ${cfg.deprecatedFile}`);
    else {
      deprecated = parseDeprecated(dt);
      for (const [tok, info] of deprecated) {
        if (byId.has(tok) && !['superseded', 'deprecated'].includes(byId.get(tok).status))
          errs.push(`DEPRECATED 条目 ${tok} 对应 claim 状态非 superseded/deprecated`);
        if (!info.reason) errs.push(`DEPRECATED 条目 ${tok} 缺原因`);
        for (const a of info.authority) if (deprecated.has(a)) errs.push(`DEPRECATED ${tok} 的现行权威 ${a} 本身已淘汰`);
      }
    }
  }
  const isDeprecatedRef = (ref) => {
    for (const tok of deprecated.keys()) {
      if (tok.includes('*') || tok.includes('?')) { if (globToRegExp(tok).test(ref) || globToRegExp(path.posix.basename(tok)).test(path.posix.basename(ref))) return tok; }
      else if (ref === tok || ref.endsWith('/' + tok) || path.posix.basename(ref) === tok) return tok;
    }
    return null;
  };
  for (const c of claims) {
    if (['superseded', 'deprecated'].includes(c.status)) continue;
    for (const ev of c.evidence || []) {
      const lp = evidenceLocalPath(String(ev));
      if (lp && isDeprecatedRef(lp)) errs.push(`${c.id}: 引用了已淘汰条目 ${lp}（DEPRECATED）`);
    }
  }
  // INDEX
  let indexedFiles = [];
  if (cfg.index) {
    const it = readText(root, cfg.index.path);
    if (it == null) errs.push(`缺少 INDEX ${cfg.index.path}`);
    else {
      let idx;
      try { idx = JSON.parse(it); } catch (e) { errs.push(`INDEX 非法 JSON: ${e.message}`); idx = null; }
      if (idx) {
        const dirAbs = path.join(root, cfg.index.dir || '.');
        let actual = [];
        const all = fs.readdirSync(dirAbs, {recursive: !!cfg.index.recursive, withFileTypes: true});
        for (const e of all) {
          if (e.isDirectory() && !cfg.index.recursive) continue;
          if (!e.isFile()) continue;
          const rel = cfg.index.recursive ? path.relative(dirAbs, path.join(dirAbs, e.name)) : e.name;
          const match = cfg.index.includeRegex ? new RegExp(cfg.index.includeRegex).test(rel)
            : cfg.index.include ? globToRegExp(cfg.index.include).test(path.posix.basename(rel)) : true;
          if (match) actual.push(rel);
        }
        actual.sort();
        indexedFiles = (idx.docs || []).map((d) => d.file);
        for (const f of actual) if (!indexedFiles.includes(f)) errs.push(`INDEX 漏登: ${f}`);
        for (const d of idx.docs || []) {
          if (!actual.includes(d.file)) { errs.push(`INDEX 多登不存在文件: ${d.file}`); continue; }
          const p = path.join(dirAbs, d.file);
          const text = fs.readFileSync(p, 'utf8');
          if (typeof d.lines === 'number' && d.lines !== countLines(text)) errs.push(`INDEX 行数不一致 ${d.file}: 登记 ${d.lines} 实测 ${countLines(text)}`);
          if (typeof d.bytes === 'number' && d.bytes !== fs.statSync(p).size) errs.push(`INDEX 字节不一致 ${d.file}: 登记 ${d.bytes} 实测 ${fs.statSync(p).size}`);
          if (typeof d.title === 'string') {
            const firstH = text.split('\n').find((l) => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim();
            const stem = d.file.replace(/\.md$/, '');
            if (d.title !== firstH && d.title !== stem) errs.push(`INDEX 标题不一致 ${d.file}: 登记「${d.title}」`);
          }
          const dep = isDeprecatedRef(d.file) || isDeprecatedRef(path.posix.join(cfg.index.dir || '', d.file));
          if (dep) errs.push(`INDEX 登记了已淘汰文档: ${d.file}（DEPRECATED: ${dep}）`);
        }
      }
    }
  }
  // CODE_INDEX
  if (cfg.codeIndexFile) {
    const ct = readText(root, cfg.codeIndexFile);
    if (ct == null) errs.push(`缺少 ${cfg.codeIndexFile}`);
    else {
      for (const m of ct.matchAll(/\]\(([^)]+)\)/g)) {
        const link = m[1].split('#')[0];
        if (!link || isHttp(link)) continue;
        if (!fs.existsSync(path.join(root, link))) errs.push(`CODE_INDEX 相对链接不存在: ${link}`);
      }
      if (cfg.codeIndexGeneratedBlock) {
        const bm = ct.match(/<!-- BEGIN GENERATED:code-index -->([\s\S]*?)<!-- END GENERATED:code-index -->/);
        if (!bm) errs.push('CODE_INDEX 缺生成块标记');
        else {
          const rows = new Map();
          for (const line of bm[1].split('\n')) {
            const rm = line.match(/^\|\s*([^|]+?)\s*\|\s*(\d+)\s*\|/);
            if (rm && rm[1] !== 'path') rows.set(rm[1].trim(), Number(rm[2]));
          }
          const expected = new Set();
          for (const base of ['scripts', '.github/workflows']) {
            const abs = path.join(root, base);
            if (!fs.existsSync(abs)) continue;
            for (const f of fs.readdirSync(abs).sort()) {
              const rel = `${base}/${f}`;
              expected.add(rel);
              const lines = countLines(fs.readFileSync(path.join(abs, f), 'utf8'));
              if (!rows.has(rel)) errs.push(`CODE_INDEX 生成块漏登: ${rel}`);
              else if (rows.get(rel) !== lines) errs.push(`CODE_INDEX 行数不一致 ${rel}: 登记 ${rows.get(rel)} 实测 ${lines}`);
            }
          }
          for (const rel of rows.keys()) if (!expected.has(rel)) errs.push(`CODE_INDEX 生成块多登: ${rel}`);
        }
      }
      if (opts.online && cfg.onlineBlobCheck !== false) {
        const blobPaths = [...ct.matchAll(/github\.com\/xf8410\/uma-offline\/blob\/main\/([^\s)]+)/g)].map((m) => m[1]);
        if (blobPaths.length) {
          const tree = await fetchUmaOfflineTree();
          if (tree) for (const p of [...new Set(blobPaths)]) if (!tree.has(p)) errs.push(`CODE_INDEX 跨仓链接在 uma-offline 不存在: ${p}`);
        }
      }
    }
  }
  // AGENTS + CODEOWNERS
  if (cfg.agentsFile) {
    const at = readText(root, cfg.agentsFile);
    if (at == null) errs.push(`缺少 ${cfg.agentsFile}`);
    else {
      if (!at.includes(cfg.claimsFile)) errs.push(`${cfg.agentsFile} 未指向 ${cfg.claimsFile}`);
      if (!at.includes('DIRECTION_CHANGE')) errs.push(`${cfg.agentsFile} 未指向 DIRECTION_CHANGE`);
    }
  }
  if (cfg.codeownersFile) {
    const ot = readText(root, cfg.codeownersFile);
    if (ot == null) errs.push(`缺少 ${cfg.codeownersFile}`);
    else {
      if (!new RegExp('^' + cfg.claimsFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+@', 'm').test(ot)) errs.push(`CODEOWNERS 未锁 ${cfg.claimsFile}`);
      if (!new RegExp('^' + cfg.agentsFile.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s+@', 'm').test(ot)) errs.push(`CODEOWNERS 未锁 ${cfg.agentsFile}`);
    }
  }
  // DIRECTION_CHANGE (root)
  if (cfg.directionChangeFile) {
    const dt2 = readText(root, cfg.directionChangeFile);
    if (dt2 != null) errs.push(...checkDirectionChange(dt2, byId).map((e) => e));
  }
  return errs;
}
async function fetchUmaOfflineTree() {
  try {
    const res = await fetch('https://api.github.com/repos/xf8410/uma-offline/git/trees/main?recursive=1', {headers: {'User-Agent': 'claims-guard'}});
    if (!res.ok) return null;
    const j = await res.json();
    return new Set((j.tree || []).map((t) => t.path));
  } catch { return null; }
}
async function main() {
  const root = process.cwd();
  const online = process.argv.includes('--online') || process.env.GUARD_ONLINE === '1';
  let data = null;
  try { data = JSON.parse(fs.readFileSync(path.join(root, DEFAULT_CONFIG.claimsFile), 'utf8')); } catch { /* checkStandalone 报 */ }
  const cfg = {...DEFAULT_CONFIG, ...(data?.guard || {})};
  const errs = await checkStandalone(root, cfg, {online});
  let baseClaims = null;
  if (process.env.CLAIMS_BASE_FILE) {
    try { const b = JSON.parse(fs.readFileSync(process.env.CLAIMS_BASE_FILE, 'utf8')); baseClaims = Array.isArray(b) ? b : b.claims; } catch (e) { errs.push(`CLAIMS_BASE_FILE 读取失败: ${e.message}`); }
  } else if (process.env.BASE_SHA && !/^0+$/.test(process.env.BASE_SHA)) {
    try {
      const raw = execFileSync('git', ['show', `${process.env.BASE_SHA}:${cfg.claimsFile}`], {encoding: 'utf8'});
      const b = JSON.parse(raw); baseClaims = Array.isArray(b) ? b : b.claims;
    } catch { /* 基线无 CLAIMS（首次引入）时跳过 diff */ }
  }
  if (baseClaims && data?.claims) {
    let dirText = null;
    if (cfg.directionChangeFile) { const t = readText(root, cfg.directionChangeFile); if (t != null) dirText = t; }
    errs.push(...compareClaims(baseClaims, data.claims, dirText));
  }
  if (errs.length) {
    console.error(`claims-guard FAIL (${errs.length}):`);
    for (const e of errs) console.error(' - ' + e);
    process.exit(1);
  }
  console.log(`claims-guard OK: ${data?.claims?.length ?? '?'} claims, index/deprecated/code-index consistent`);
}
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
