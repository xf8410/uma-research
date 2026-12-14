# Direction Change

> 复制本模板到仓库根目录 DIRECTION_CHANGE.md 并逐项填实后提交 PR。
> 推翻 verified/decision 结论、切换技术路线时必填；缺任一项 CI 红灯。
> 本文件在 templates/ 下是空白模板，不被校验；根目录的同名文件会被严格校验。

- claim_id: <待推翻的 claim id>
- direction_from: <原方向一句话>
- direction_to: <新方向一句话>
- reproduce_command: `<可复现的命令，如 node scripts/xxx.mjs --sample>...`
- raw_output: <粘贴原始输出，至少一行非空，可多行续接（行首加空格）>
- falsified_evidence: <被证伪的旧 claim id 列表>
- counter_evidence_commit: <反证提交短 sha，7-40 位十六进制>
- open_verifications: <未闭环验证的 claim id 列表，无则写 none>
- open_verifications_result: <对每条未闭环验证的交代：已关闭并给出结果，或为何仍可推进>
- downgrade: <yes 或 no>
- error_metric: <降级时填 PSNR/RMSE 等指标与数值；未降级填 n/a>
- supersedes: <被取代的 claim id 列表>

## 说明

- `claim_id` 必须存在于 CLAIMS.json，且出现在 falsified_evidence 或 supersedes 中。
- 被推翻 claim 若登记了 requires_before_direction_change，其目标必须在本次 PR 中
  已关闭（status=verified/decision），否则不允许切换方向。
- 改变目标口径（1:1 → 近似）时 downgrade=yes 且 error_metric 必须有像素/音频级误差数字。
