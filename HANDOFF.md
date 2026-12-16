# 交接文档（2026-12-14 15:00）

> 接手者按本文顺序读，不要跳过「平台错配」一节——那决定后面所有路线。

## 一、当前结论（最重要的一条）

**手上 2GB 资源全部是 iOS 包，不是安卓包。**

证据：
- `packs/full` 任一 bundle 的 SerializedFile 头 `platform=9`（Unity 枚举里 9 = iOS）。
- `packs/2d`（来自 `uma-assets-02-2d-art`）取样 60 个包，纹理格式全是 **50 = ASTC 6×6**。
- 下载脚本 `tools/dl_all.mjs` 写死 `.../dl/resources/iOS/assetbundles`。

后果：本机 GPU **只接受 ASTC 4×4**（实测 ETC1 与 ASTC 4×4 返回 `0x0`，
5×5/6×6/8×8/12×12 一律 `0x501`），所以 iOS 的 6×6 贴图无法直接上传，
之前才被迫走 CPU 解码。**官方客户端在安卓上不卡，是因为它用平台匹配的包（ETC2 等），GPU 原生上传、零 CPU 解码。**

安卓侧现状：`packs/android/` 只有 `manifest_android_master.json`（1 条）与
`manifest_android_movie.json`（495 条 movie），**没有 assetbundle 清单**，因此安卓 2D/3D 一张没下。

## 二、已确认可用的能力

| 能力 | 位置 | 证据 |
|---|---|---|
| AssetBundle 解密（88 字节 XOR，前 256B 明文） | `engine/src/format/CriBundleDecrypt.kt` | 661 个加密环境包全部解开，失败 0 |
| Sofdec2 cri_mask | `engine/src/format/CriMask.kt` | audioMask 32/32 自洽 |
| USM 音频导出 | `tools/usm_adx.js`、`export_audio.js`、`Hca.kt` | 315/315 成功，错误帧 0 |
| USM MPEG-1 组帧 | `tools/usm_mpeg1.js` | 600/659 帧（I 帧 picture 头待修） |
| master.mdb 全量导出 | `tools/mdb_dump_all.js` | 644 表 / 462,960 行 |
| 剧本文本 | `tools/story_export.js` | 99,637 行 / 392 类 / 204 万字 |
| 2D 纹理索引 | `out/2d-tex-index.json` | 23,768 张，零失败 |
| 场景图解析 | `engine/src/format/SceneGraph.kt` | 多包合并后 456 Transform / 13 根 / 深度 2 |

## 三、ASTC CPU 解码进展（半成品，别当完成品）

已完成并有单测：块模式解析、ISE 位流解码（21 个量化级）、常量表、端点展开（10 种 LDR 模式）、权重反量化表。

**未完成**：块级组装里颜色分量反量化仍是线性近似、权重插值仍是最近网格点，
且多分区块未实现。覆盖率：void-extent 56.6% + 单分区 42.2%，多分区 1.2%。

结论：这条路即使做完，运行时也要几十毫秒/张 + 数百 MB 常驻，**不是 1:1 客户端该走的路线**，
只适合作为兜底或用于离线转码。

## 四、路线选择（按推荐顺序）

1. **拿安卓 assetbundle 清单 → 拉安卓包**（推荐）。运行时零解码、内存最低、满帧。
   缺口：清单在 `/dl/resources/Manifest`，现在裸请求 403（需游戏会话签名）。
   线索：本机 `out/root_manifest.bin`、`out/root_manifest_dec.txt` 里有 `iOS` / `Android` 两个平台分支，
   说明当初取到过根清单，复用当时的手法往下取 `assetbundle` 分类即可。
2. **离线把 iOS ASTC 转 ETC2**：资源不变但要写 ETC2 编码器（比解码器难），一次性成本高。
3. **运行时 CPU 解码 + LRU + 降 mip**：仅兜底。

## 五、工程现状与坑

- 渲染：`MainActivity` 已能出大厅骨架（天空带/顶栏/底部导航）+ 角色 T-pose；最新改动把场景加载延后到首帧之后，避免首帧几十秒不出图。
- 崩溃教训：`UmaGLSurfaceView.onTouchEvent` 里读 `MotionEvent.getX` 在本机会触发原生 `abort`（`getHistoricalRawPointerCoords: Invalid pointer index`），已改为不读坐标。
- 内存教训：开启「逐网格贴图」后 RSS 到 739MB、GL 线程数十秒不出帧，已关闭该开关（`perMeshTexture=false`）。
- **血的教训**：给 `engine/src/game/TrainingSystem.kt` 写新实现时覆盖了既有文件，`GameEngine` 直接编译失败。与既有文件同名时先查 `git log`，或换文件名。
- 上下文丢失：曾把「有安卓清单」误说成「下了安卓资源」，交接时务必以文件与日志为准。

## 六、仓库与路径

- 源码：`github.com/xf8410/uma-offline`（公开）
- 结论文档：`github.com/xf8410/uma-research`（公开，7 篇合并文档 + 淘汰清单 + CODE_INDEX）
- 素材 Release：`uma-assets-01`…`07`（保持公开；用户 2026-12-16 指示：公开即可，不要再转私有）
  - `07-3d-env`：17 卷 1,485MB（CI 打包，可用）
  - `02-2d-art`：139 片 2,581MB；`01-3d-chara`：178 片 3,341MB
- 本机：`packs/full`（iOS 原始包）、`packs/2d`（2.5GB）、`out/env-dec`（661 个已解密环境包）

## 七、下一步（按序）

1. 取回安卓 assetbundle 清单（复用取根清单的手法，或抓官方客户端启动请求）。
2. 抽样 3 个安卓包确认纹理格式（期望 ETC2），若成立则切换主资源源。
3. 引擎侧把 ASTC CPU 解码降级为兜底，主路径改回 `glCompressedTexImage2D`。
4. 恢复场景渲染（Camera/Light 接入）与大厅 UI（官方图集，不用 HTML）。
5. 收尾：素材仓改回私有。
