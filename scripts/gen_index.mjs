#!/usr/bin/env node
/**
 * 再生成 INDEX.json（与 claims-guard 的 INDEX 校验同一口径）：
 *   行数 = text.split('\n').length，bytes = 文件字节数，
 *   title = 首个一级标题文本，无标题时用文件名干。
 * 字段集沿用现存 INDEX.json 首条的键（file/lines/bytes/title 的子集），
 * 这样同一脚本可用于不同仓而不改变其既有格式。
 * 同时刷新 CODE_INDEX.md 的生成块（本地 scripts/ 与 .github/workflows/ 行数）。
 * 用法: node scripts/gen_index.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import {DEFAULT_CONFIG, countLines} from './claims-guard.mjs';

const root = process.cwd();
const claimsPath = path.join(root, DEFAULT_CONFIG.claimsFile);
const data = JSON.parse(fs.readFileSync(claimsPath, 'utf8'));
const cfg = {...DEFAULT_CONFIG, ...(data.guard || {})};
if (!cfg.index) { console.error('CLAIMS.guard.index 未配置，跳过 INDEX 生成'); process.exit(1); }

const idxAbs = path.join(root, cfg.index.path);
let fieldStyle = ['file', 'lines', 'bytes', 'title'];
if (fs.existsSync(idxAbs)) {
  try {
    const old = JSON.parse(fs.readFileSync(idxAbs, 'utf8'));
    const first = old.docs?.[0];
    if (first) fieldStyle = Object.keys(first);
  } catch { /* 用默认字段集 */ }
}
const globToRegExp = (glob) => new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$');
const dirAbs = path.join(root, cfg.index.dir || '.');
let files = [];
for (const e of fs.readdirSync(dirAbs, {withFileTypes: true})) {
  if (!e.isFile()) continue;
  const match = cfg.index.includeRegex ? new RegExp(cfg.index.includeRegex).test(e.name)
    : cfg.index.include ? globToRegExp(cfg.index.include).test(e.name) : true;
  if (match) files.push(e.name);
}
files.sort();
const docs = files.map((file) => {
  const p = path.join(dirAbs, file);
  const text = fs.readFileSync(p, 'utf8');
  const title = text.split('\n').find((l) => /^#\s+/.test(l))?.replace(/^#\s+/, '').trim() || file.replace(/\.md$/, '');
  const all = {file, lines: countLines(text), bytes: fs.statSync(p).size, title};
  const doc = {};
  for (const k of fieldStyle) if (k in all) doc[k] = all[k];
  return doc;
});
fs.writeFileSync(idxAbs, JSON.stringify({generated: new Date().toISOString(), docs}, null, 1) + '\n');
console.log(`INDEX.json: ${docs.length} docs -> ${cfg.index.path}`);

if (cfg.codeIndexFile && cfg.codeIndexGeneratedBlock) {
  const ciAbs = path.join(root, cfg.codeIndexFile);
  if (fs.existsSync(ciAbs)) {
    const rows = [];
    for (const base of ['scripts', '.github/workflows']) {
      const abs = path.join(root, base);
      if (!fs.existsSync(abs)) continue;
      for (const f of fs.readdirSync(abs).sort())
        rows.push(`| ${base}/${f} | ${countLines(fs.readFileSync(path.join(abs, f), 'utf8'))} |`);
    }
    const block = ['| path | lines |', '|---|---:|', ...rows].join('\n');
    let text = fs.readFileSync(ciAbs, 'utf8');
    const marked = text.replace(/<!-- BEGIN GENERATED:code-index -->[\s\S]*?<!-- END GENERATED:code-index -->/,
      `<!-- BEGIN GENERATED:code-index -->\n${block}\n<!-- END GENERATED:code-index -->`);
    if (marked === text && !text.includes('BEGIN GENERATED:code-index'))
      console.error('CODE_INDEX 缺生成块标记，未刷新（先补标记再跑本脚本）');
    else { fs.writeFileSync(ciAbs, marked); console.log(`CODE_INDEX 生成块: ${rows.length} rows`); }
  }
}
