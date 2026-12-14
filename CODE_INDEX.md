# 代码索引：自研客户端与解码器

源码仓库：https://github.com/xf8410/uma-offline （公开）

下面按「想验证什么」来找文件，每条都写清现状，避免把半成品当成已完成。

## 一、解密（全部可用，有实测数据）

| 内容 | 文件 | 状态 |
|---|---|---|
| AssetBundle 解密（88 字节 XOR） | [`engine/src/format/CriBundleDecrypt.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/CriBundleDecrypt.kt) | 可用；661 个加密环境包全部解开 |
| Sofdec2 cri_mask（视频/音频掩码） | [`engine/src/format/CriMask.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/CriMask.kt) | 可用；audioMask 32/32 自洽 |
| JS 版 AB 解密 | [`tools/abdecrypt.js`](https://github.com/xf8410/uma-offline/blob/main/tools/abdecrypt.js)、[`tools/texture2d.js`](https://github.com/xf8410/uma-offline/blob/main/tools/texture2d.js)（`decryptBundle`） | 可用 |
| 批量解密环境包 | [`tools/decrypt_env.js`](https://github.com/xf8410/uma-offline/blob/main/tools/decrypt_env.js) | 可用；明文 231 / 加密 661 / 失败 0 |
| USM 音频导出（ADX/HCA） | [`tools/usm_adx.js`](https://github.com/xf8410/uma-offline/blob/main/tools/usm_adx.js)、[`tools/export_audio.js`](https://github.com/xf8410/uma-offline/blob/main/tools/export_audio.js)、[`engine/src/format/Hca.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/Hca.kt) | 可用；315/315 导出，错误帧 0 |
| USM MPEG-1 组帧 | [`tools/usm_mpeg1.js`](https://github.com/xf8410/uma-offline/blob/main/tools/usm_mpeg1.js) | 部分可用；600/659 帧，I 帧 picture 头仍待修 |

## 二、容器与格式解析

| 内容 | 文件 |
|---|---|
| UnityFS 容器 | [`engine/src/format/UnityFS.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/UnityFS.kt) |
| SerializedFile / TypeTree | [`engine/src/format/SerializedFile.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/SerializedFile.kt)、[`TypedRead.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/TypedRead.kt) |
| 网格（含 StreamData 与多 stream 布局） | [`engine/src/format/Mesh.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/Mesh.kt) |
| 纹理（ASTC/ETC/未压缩） | [`engine/src/format/Texture2D.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/Texture2D.kt) |
| 动画（StreamedClip/DenseClip） | [`engine/src/format/AnimationClip.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/AnimationClip.kt)、[`StreamedClip.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/StreamedClip.kt) |
| 骨骼与 bindpose | [`engine/src/format/Skeleton.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/Skeleton.kt)、[`Smr.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/Smr.kt) |
| 场景图（GameObject/Transform/Renderer/Light/Camera） | [`engine/src/format/SceneGraph.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/SceneGraph.kt) |

## 三、ASTC 解码（进行中，如实标注）

| 阶段 | 文件 | 状态 |
|---|---|---|
| 块模式解析（权重网格/量化级别） | [`astc/BlockMode.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/astc/BlockMode.kt) | 完成，含真实块向量测试 |
| ISE 位流解码（trit/quint/bit 混合） | [`astc/IseDecode.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/astc/IseDecode.kt) | 完成，21 个量化级全覆盖 |
| 常量表（quant_mode/trit/quint） | [`astc/AstcTables.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/astc/AstcTables.kt) | 由 astcenc 生成 |
| 端点展开（10 种 LDR 模式） | [`astc/ColorEndpoints.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/astc/ColorEndpoints.kt) | 完成，含插值 |
| 块级组装（权重反量化 + 逐像素） | [`astc/AstcDecoder.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/format/astc/AstcDecoder.kt) | **未完成**：当前只解 void-extent 常量块（覆盖 56.6%），其余块填灰 |

为什么必须 CPU 解：本机驱动只接受 ASTC 4×4，6×6 一律 `GL_INVALID_VALUE`，
证据链见 [`03_RENDER.md`](03_RENDER.md)。

## 四、客户端本体

| 内容 | 文件 |
|---|---|
| Activity 与渲染循环 | [`engine/src/main/java/com/umameta/engine/MainActivity.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/main/java/com/umameta/engine/MainActivity.kt) |
| GPU 网格上传（64B/顶点交措，含骨骼权重） | [`engine/src/render/GlMesh.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/render/GlMesh.kt) |
| 渲染管线（批次/材质/状态） | [`engine/src/gfx/Pipeline.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/gfx/Pipeline.kt) |
| 精灵与 UI 绘制 | [`engine/src/gfx/SpriteRenderer.kt`](https://github.com/xf8410/uma-offline/blob/main/engine/src/gfx/SpriteRenderer.kt) |
| 玩法逻辑（任务/技能/训练/比赛分族） | [`engine/src/game/`](https://github.com/xf8410/uma-offline/tree/main/engine/src/game) |

## 五、可复现的验证入口

- CI：`.github/workflows/engine-apk.yml`（构建 APK）、`engine-test.yml`（52 条 JVM 单测）
- 单测：`engine/src/test/kotlin/`（ASTC 块模式/ISE/端点、任务、技能、训练、比赛分族）
- 数据量级：master.mdb 644 表 462,960 行；贴图 13,320；Mesh 3,405；动画 5,333
