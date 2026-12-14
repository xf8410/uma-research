# 淘汰与作废文档清单

> 只列**结论已被推翻或已被取代**的文档，避免后来者按旧结论走弯路。
> 每条给出现行权威文档。

| 文档 | 状态 | 原因 | 现行权威 |
|---|---|---|---|
| `USM_ENCRYPTION.md` | 作废 | 早期认为 USM 视频被加密；495 个全量普查后判定**视频是明文**，仅音频有 cri_mask | `01_DECRYPT.md`（USM 段） |
| `USM_CODEC_TRUTH.md` | 取代 | 编码统计被后续全量普查修正（H.264 225 / VP9 62 / MPEG-1 208） | `01_DECRYPT.md`（USM 段） |
| `USM_VIDEO.md` | 部分作废 | 早期把 MPEG-1 误判为「加密封装」，实为缺 picture 起始码 | `01_DECRYPT.md`（MPEG-1 段） |
| `USM_视频解密_交接文档.md` | 取代 | 交接稿，结论已并入 | `01_DECRYPT.md` |
| `HANDOFF_SUMMARY.md` | 淡化 | 其中的「267 H.264 + 228 VP9」是抽样数据，已被全量普查覆盖 | `05_PROCESS.md` + `01_DECRYPT.md` |
| `ci/archive/HANDBOOK.md` | 归档 | 早期交接，被 ROADMAP/SESSION_RETRO 取代 | `05_PROCESS.md` |
| `ci/archive/PROGRESS.md` | 归档 | 早期 shader 研究进度 | `03_RENDER.md` |
| `HCA_*`（4 篇，已删） | 作废 | HCA 判定演进 7 次后确认 `ciphType=56` 用恒等表即可，无需密钥 | `01_DECRYPT.md` |

| `frontend/*.html`（5 个） | **错误方向** | 用 HTML/WebView 自建大厅：无法显示官方 ASTC 图集、与 3D 场景无法同帧合成、状态机重复 | `07_UI_WRONG_DIRECTION.md` |
| `webview/index.html`、`explore.html`、`launcher.html` | **错误方向** | 同上，浏览器外壳方案 | `07_UI_WRONG_DIRECTION.md` |

## 判定为「现行有效」的关键结论

- 视频：495/495 全量普查，UNKNOWN=0；MPEG-1 208 个靠补 picture 起始码可解帧（600/659，剩余 59 帧待修）。
- 音频：315/315 导出成功（ADX 165 掩码 + HCA 150 明文），错误帧 0。
- AssetBundle：`paramKey = manifestKey 每字节 ^ 0xA8`，88 字节循环 XOR，前 256 字节明文；261 个环境包实测 661 加密全部解开。
- ASTC：本机驱动只接受 4×4，6×6 必须 CPU 解码（覆盖率 void 56.6% + 单分区 42.2%）。
