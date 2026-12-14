# AGENTS.md — 入口行为规则（L0）

agent 启动必读。本文件只写行为规则，不写结论；结论以 CLAIMS.json 为唯一机读口径。

启动顺序：AGENTS.md → CLAIMS.json → 与任务相关的 ci/ 证据文档 → DEPRECATED.md / CODE_INDEX.md。

## 铁律

1. 不得用现象级观察（"官方能跑"、"画面正常"）推翻已有实测结论。
   推翻前必须给出：可复现命令、原始输出、以及旧证据中哪一条被证伪（对应 claim id）。
   未给反证时，实测结论保持 verified。
2. 已登记的关键验证未产出结果前，不得切换技术方向。
   方向变更必须引用该验证的 claim id 与结果；"我马上验证"不构成已验证。
   结论登记见 CLAIMS.json，变更须按 DIRECTION_CHANGE.md 模板留痕（反证三件套：
   复现命令、原始输出、被证伪证据编号 + commit）。
3. 改变目标口径（1:1 → 近似 / 运行时 → 离线转码）必须显式标注降级，
   并给出像素/音频级误差指标。性能论证不得替代保真论证；
   "能跑满帧"不能回答"是不是 1:1"。
4. 覆盖率、块数、导出成功数只证明走通，不证明正确。
   正确性必须有独立 golden 比对（astcenc 输出 / 参考帧 / PSNR）。

## 改结论的门槛（不是禁止改，是留痕可复验）

- 改 verified/decision 结论：禁止原地改字。新增 claim，旧 claim 标 superseded，
  填 invalidated_by（回指新 claim）、counter_evidence、commit，并附 DIRECTION_CHANGE.md。
- claim 含 requires_before_direction_change 的，其目标未关闭（status 非 verified/decision）
  时不得推翻该 claim，CI 会红灯。
- reported/inferred/open 不是实测，不得当作推翻依据；升级须补 verification_needed 所述原始输出。
- 删除 claim 一律不允许，只能 supersede。

## 操作纪律

- 与既有文件同名写入前先查 git log（TrainingSystem 覆盖事件，见 CLAIMS.json）。
- 本机触摸处理不得读 MotionEvent 坐标；逐网格贴图开关保持关闭，复现内存问题须单独分支。
- 交接文档只是线索：引用前按 ci/REVERIFY_20261214.md 的方法复验原始产物/日志/源码。
- 本地跑通后执行 `node scripts/claims-guard.mjs`；INDEX 或 CODE_INDEX 过期先跑
  `node scripts/gen_index.mjs` 再跑校验，不要手改生成块。
