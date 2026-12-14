# 03_RENDER

渲染与设备：ASTC 驱动限制、CPU 解码计划、材质贴图、GL 审计、shader 结构。


---

# 来源：ASTC_DEVICE_LIMIT.md

# ASTC 6×6 在本机被驱动拒绝（实测结论）

## 现象

同一份上传代码，只改内部格式与块尺寸，结果分裂：

| 格式 | 尺寸 | imageSize | 结果 |
|---|---|---|---|
| ETC1 0x8D64 | 12×12 | 72 | err=0x0 成功 |
| ASTC 4×4 0x93B0 | 12×12 | 144 | err=0x0 成功 |
| ASTC 5×5 0x93B1 | 20×20 | 256 | err=0x501 |
| ASTC 6×6 0x93B2 | 12×12 | 64 | err=0x501 |
| ASTC 6×6 0x93B2 | 24×24 | 256 | err=0x501 |
| ASTC 6×6 0x93B2 | 516×516 | 118336 | err=0x501 |
| ASTC 8×8 0x93B3 | 32×32 | 256 | err=0x501 |
| ASTC 12×12 0x93B5 | 48×48 | 256 | err=0x501 |

## 已排除的原因

- 扩展缺失：`glGetString(GL_EXTENSIONS)` 明确包含
  `GL_KHR_texture_compression_astc_ldr`、`_hdr`、`_sliced_3d`、`GL_OES_texture_compression_astc`。
- 数据错误：载荷 118336 字节 = ceil(512/6)² × 16，精确等于该格式单级大小；
  零字节占比仅 2%–11%，块模式 0x143 合法，非零填充也非垃圾。
- 尺寸未对齐：按 ceil(w/6)×6 = 516 声明仍失败。
- 非 direct buffer：改为 `ByteBuffer.allocateDirect` 后仍失败。
- GL 状态污染：上传前 `glGetError()` 已为 0。
- 不可变纹理路径：`glTexStorage2D(…, 0x93B2, 12, 12)` 返回 0x0（接受），
  但随后 `glCompressedTexSubImage2D` 仍返回 0x501 → 卡在数据上传这一步。
- ES 版本：把 EGL 上下文从 ES 3.0 改为请求 3.2（EGL_CONTEXT_MINOR_VERSION=2），
  结果完全不变。

## 结论

**本机驱动只接受 ASTC 4×4，其余块尺寸一律 GL_INVALID_VALUE。**
而 Uma 的贴图分布是：6×6 占 13,041 / 13,320，4×4 只有 19 张，UI 图集 3,000 张里 2,997 张是 6×6。
⇒ GPU 直传这条路对官方资源不可用。

## 后续两条路

1. **CPU 解码**：把 6×6 解成 RGBA8 再 `glTexImage2D`。保真、可直接吃官方 ASTC，
   但需要完整实现权重解码（ISE trits/quints）、端点反量化、权重插值；
   每张 512×512 约几十毫秒，需缓存。
2. **离线预烘**：一次性把用到的贴图转成 PNG/ETC1 打包，安装包变大，但引擎侧零改动。

短期用 2 出画面，长期换 1。


---

# 来源：ASTC_CPU_DECODER_PLAN.md

# 长久路线：引擎内置 ASTC CPU 解码器

## 一、为什么必须走这条

`ci/ASTC_DEVICE_LIMIT.md` 已定案：本机驱动只接受 ASTC 4×4，
而官方 13,320 张贴图里 13,041 张是 6×6，UI 图集 3,000 张里 2,997 张是 6×6。
GPU 直传对官方资源不可用，只能 CPU 解成 RGBA8 再 `glTexImage2D`。

## 二、移植依据（已取到本地 `ref/astc/`）

| 文件 | 行数 | 承担什么 |
|---|---|---|
| astcenc_block_sizes.cpp | 1,079 | `decode_block_mode_2d`：权重网格、量化级别、双平面、权重位数 |
| astcenc_symbolic_physical.cpp | 553 | 物理位流取数（`get_bits`）、权重反量化、端点反量化入口 |
| astcenc_integer_sequence.cpp | 1,043 | ISE 三进制/五进制序列解码与位数计算 |
| astcenc_decompress_symbolic.cpp | 1,659 | 主解码流程：取端点→取权重→分区→插值 |
| astcenc_color_unquantize.cpp | 1,037 | 各端点模式（luminance/RGB/RGBA/带 delta）展开 |
| astcenc_partition_tables.cpp | 696 | 分区种子哈希与分区图样选择 |
| astcenc_quantization.cpp | 2,414 | `quant_and_xfer_tables`、量化级别表 |
| astcenc_mathlib_softfloat.cpp | 385 | 半精度/HDR 辅助（LDR 路径可跳过） |

关键函数已确认存在：`unpack_color_endpoints`、`unpack_weights`、
`get_ise_sequence_bitcount`、`decode_ise`、`select_partition`、`get_quant_level`。

## 三、Kotlin 侧结构

```
format/astc/AstcDecoder.kt       对外: decode(ByteArray, w, h) -> ByteBuffer(RGBA8)
format/astc/BlockMode.kt         块模式解析（含 void-extent 与权重网格表）
format/astc/IntegerSequence.kt   ISE 解码（trit/quint，含位数表）
format/astc/PartitionTable.kt    分区图样（可代码生成，不硬编码巨型表）
format/astc/ColorUnpack.kt       端点模式展开 + 反量化
format/astc/WeightInfill.kt      权重双线性/单纯形插值 + 双平面
```

数据表生成：分区图样与量化表体积大，用 CI 一次性从参考实现生成
Kotlin 常量文件（`GeneratedTables.kt`），避免手抄出错。

## 四、性能基线（实测）

在 Node 上做「逐块读 128 位 + 解析模式位」基准：每块 **0.05 µs**，
512×512（7,396 块）单遍 **341 µs**。Kotlin/ART 预计慢 3–5 倍，
即每张 512×512 约 **1–1.7 ms** 的纯解析开销；加上端点/权重计算，
整体估计 **4–8 ms/张**。一屏用 10–20 张贴图 → 40–160 ms，可接受，
但必须做缓存，不能每帧解。

## 五、集成设计

- 解码在 worker 线程，GL 线程只做 `glTexImage2D` 上传，先上 1×1 占位再替换。
- 解码结果进 LRU（按字节计上限，例如 64MB），键为 `包hash+对象pathID`。
- 大图按需降采样到 512 或 256（UI 图集多数 ≤512）。
- 失败块用上一次成功块的颜色兜底，不整张丢弃。

## 六、里程碑

| 阶段 | 覆盖 | 验收 |
|---|---|---|
| M1 | void-extent + 单分区单平面 | 纯色 UI 面板/按钮可出正确色块 |
| M2 | 多分区（2–4）+ 双平面 | UI 图标、按钮描边正确 |
| M3 | 全模式 + 性能优化 | 角色贴图与背景无可见错误 |
| M4 | 缓存与异步 | 大厅首屏 < 300 ms，滚动不卡 |

## 七、验证方法

1. **金标准对照**：官方 19 张 4×4 贴图可直接走 GPU，CPU 解码结果与 GPU 渲染
   逐像素比对，作为解码器正确性基准（这是本机唯一能拿到的权威参照）。
2. **离线出图**：解出的 RGBA 写成 PPM/PNG，与官方截图目视比对。
3. **回归**：把 M1–M3 的样本块固定成单测向量，防重构破坏。

## 八、备选与兜底

- 若 M3 性能不达标：把解码器写成 C，走 NDK 编译进 `libastcdec.so`，
  预计再快 3–5 倍；接口不变。
- 短期出画面仍可用离线预烘 PNG/ETC1，两者不冲突：预烘产物可作为
  CPU 解码器的对照输入。


---

# 来源：RENDER_SKIN_EXTRACT.md

# 渲染 / 蒙皮可扒资产（2026-12-14）

结论：这两块离线还能扒的都扒完了，真正只剩"GL 是否接受 ASTC"这一条要实机。

## 一、Shader：744 个结构全导出

`compressedBlob` 解压后是 **编译产物二进制**（实测 104,360 字节，
头 `39 00 00 00 b0 02 00 00`，只有 `unity_ObjectToWorld` 这类 uniform 名，
无 `#version`/`void main`/`gl_Position`）⇒ 这版 Android 包不留 GLSL 源码。

可扒到的（已导出 `out/shaders/*.json`）：

| 项 | 数量 |
|---|---|
| Shader 总数 | 744（读取失败 0） |
| 带 m_PropInfo 参数表 | 736 |
| 带 m_KeywordNames | 744 |
| 带 m_SubShaders / Pass | 744 |
| 唯一 uniform 名 | 920 |

每个 JSON 含：参数名/类型/默认值、关键字、SubShader 的 Tags+LOD+Pass 列表、
Pass 的 Tags 与状态键、从编译块抽出的 uniform 名。
=> 自研重写 shader 所需的输入齐全，缺的只是源码本身（官方也没留给 Android）。

## 二、骨骼 / 蒙皮：119 份骨架

- 含 SMR 的包 111 个，导出 119 份 `out/skins/<pack>.json`（4.7MB）。
- 最丰富一份（`WQABGE3WUWMIJXCUPH4O2RPBCFGXGWN4`）：
  170 个 Transform、133 根骨骼、4 个 SMR（M_Hair 4020 顶点 / M_Face 1363 / M_Mayu 62 / 身体），
  字段含 `bones`（路径+层级+局部/世界变换）、`bindPose`、`ibm`、`skinMatrices`。
- 骨骼名哈希经 Avatar 的 `m_TOS` 命中 3/3（`skeleton.js` 已验证）。
- **关键修正**：Unity 2022 的绑定姿势在 **Mesh.m_BindPose**，SMR 上通常没有
  （全量 156 个 SMR 里带 m_BindPose 的是 0 个；M_Body 的 Mesh 上有 113 个，
  与 113 骨骼一一对应）。引擎已改为从 Mesh 取、SMR 兜底。

## 三、贴图：13,063 张已导出且数据可信

抽 40 张统计零字节占比：0 张全黑，零率 2%–11%。
⇒ 渲染全黑不是数据问题。

## 四、只剩实机的一条

`glCompressedTexImage2D(0x93B2=ASTC_6x6, 118336B)` 上传后采样恒黑。
已排除：载荷完整、块模式合法（0x143）、imageSize 正确、无 mipmap 完整性、
纹理单元绑定、Mesh UV（UV 实测 0..1 且用已知可用 Sprite 通道画同一贴图也是黑）。
剩：GL 上下文是否接受该压缩格式（ES 3.0 下 ASTC 需扩展，否则 GL_INVALID_ENUM
→ 纹理不完整 → 恒采样 0）。日志代码已在 `MainActivity.uploadCompressed` 里埋好，
装一次看 `err=0x…` 与 `astcExt=` 即可定案。


---

# 来源：GL.md

# GL / GLES 完整文档

> 由 2 篇合并：GL_AUDIT_FIXES / GLES_NOTES

## 一、审计修复（10 处，含 2 个致命）


---

## 一、已修复（10 处）

### 1. `GlState.beginFrame()` 不复位 depthMask/colorMask 【致命】

**问题**：`invalidate()` 只把缓存设 -1，不实际调 GL。上一帧若以 `depthWrite=false`（透明批次）或 `colorMask=false`（pushMask）收尾 → 帧末 `glDepthMask=false` → 下一帧 `glClear(GL_DEPTH_BUFFER_BIT)` 被**静默丢弃**。

**这正是 `GLES_NOTES §五` 第 1 行的原坑**，`Stencil.kt` 对 `glStencilMask` 做对了、depth 侧漏改。

**修法**（Pipeline.kt:57-64）：
```kotlin
fun beginFrame() {
    invalidate()
    GLES20.glDepthMask(true); depthWrite = 1
    GLES20.glColorMask(true, true, true, true); colorMask = 1
    stateChanges = 0
}
```

### 2. `Stencil.beginFrame()` 全仓无人调用 【100% 必崩】

**问题**：`StencilAllocator.beginFrame()` 永不执行 → `next` 跨帧只增不减。`interval=8` 时 ref=1,9,…,249，**第 31 次 `alloc()` 必抛 `IllegalArgumentException`**（`require(next < 256)`）。症状：UI 用一会儿就崩，崩因与现象完全无关联。

**修法**（Pipeline.kt:198-202）：
```kotlin
fun beginFrame() {
    stats = Stats(); items.clear(); GlState.beginFrame(); GlState.frontFaceCw()
    Stencil.beginFrame()   // ← 必须接线
}
```

### 3. `drawNine()` 不断批 【影响所有带边框 UI】

**问题**：单精灵路径 `draw()` 有 `if (tex != currentTex) { flush(); currentTex = tex }`，**九宫格没有** → 九宫格被并进上一个纹理的批次 → 用错纹理；撞 `maxQuads` 时还会把一个九宫格劈成两批。

**修法**（SpriteRenderer.kt `drawRegion` 开头）：
```kotlin
if (tex != currentTex) { flush(); currentTex = tex }
if (quadCount >= maxQuads) flush()
```

### 4. `model` / `normalMatrix` 默认全 0 【静默黑屏】

**问题**：`FloatArray(16)` / `FloatArray(9)` 默认全 0。漏设时整批顶点乘零矩阵被裁掉，**且 GL 不报错**。

**修法**：默认改单位阵，`reset()` 里也复单位阵。

### 5. `reset()` 不复位 model/normalMatrix

**修法**：`reset()` 里显式写单位阵。

### 6. `stencilFunc` 的 key 漏了 mask 【潜伏】

**问题**：`val key = func * 100003 + ref`。`(EQUAL, 8, 0xFF)` 和 `(EQUAL, 8, 0x0F)` 同 key → mask 改了不生效。

**修法**：
```kotlin
val key = (func shl 16) or ((ref and 0xFF) shl 8) or (mask and 0xFF)
```

### 7. `stencilOp` / `stencilWriteMask` 无 dirty check 【性能】

**问题**：`Pipeline` 对每个非遮罩 item 调 `Stencil.disable()` → 无遮罩场景每 draw 一次多余 `glStencilMask`。1000 draw = 1000 次。

**修法**：加 `stencilOpKey` / `stencilWriteMask` 缓存，`invalidate()` 里重置。

**注意**：第一次改时因为原代码已有 `stencilOp(sfail, dpfail, dppass)` 而产生**重复定义**（Kotlin 按类型不按参数名），已删除旧版。

### 8. `popMask()` 在 depth==0 时越界

**问题**：`stack[--depth]` 当 `depth==0` → `ArrayIndexOutOfBounds`。且不复位 `colorMask`/`depthWrite`。

**修法**：
```kotlin
fun popMask() {
    if (depth <= 0) { depth = 0; disable(); return }
    StencilAllocator.release(stack[--depth])
    if (depth == 0) { disable(); endMask() } else useMask(stack[depth - 1])
}
```

### 9. `premultiplied` 默认 `true` 但顶点色是 straight

**问题**：顶点色来自 ARGB int（straight）、纹理一般也 straight → 少乘 a → 半透明偏亮/白边。

**修法**：默认改 `false`。

### 10. uniform location 不校验

**问题**：`glUniform(-1)` 是 no-op 不报错 → 名字拼错就静默无输出。

**修法**：`if (uProj < 0) Log.w(...)`。

---

## 二、未修复（需先验证前提）

### A. `viewDepth` 全仓无赋值 → 半透明排序恒错

**问题**：`computeKey()` 用 `viewDepth`，但无一处赋值（`reset()` 归 0）→ 所有 item `d=0` → 透明队列退化成只按 `material.id` 排 → 3D 半透明层叠顺序恒错，**看起来像美术问题**。

**为什么没修**：`Pipeline` 没有相机概念，`viewDepth` 应该由调用方（渲染器）从相机空间算。需要先定义相机接口，是**架构决策**不是 bug 修复。

**建议**：`RenderItem.setDepthFromWorld(x,y,z, camera)` 或 `Pipeline.setCamera(view, proj)`。

### B. 嵌套遮罩用 ref 步长而非 bit 分层

**问题**：`pushMask` 一律 `ALWAYS/REPLACE/writeMask=0xFF` → 画内层时覆盖外层 ref 位 → `popMask` 回外层 `EQUAL` 时嵌套区内容整片消失。

**为什么没修 —— 前提存疑**：

`SHADER_ALGORITHMS §4` 明确写原版 UI 遮罩走 `_ClipRect`（22 文件）+ `_UI_CLIP_RECT`，**不是 stencil**。

而 `Stencil.kt` 整套多级 ref 分配器是照「原版 `AnRoot._stencilRefInterval`」写的，但这个字段**没有在 `A2U_VERIFIED.md` / `A2U_RUNTIME.md` 里核到实测值**。

**如果确认原版只用 clip-rect，Stencil 应该退化成单层**，嵌套遮罩的问题会一起消失，省一轮返工。

**验证方法**：
```bash
node tools/a2u_dump.js <某个 UI bundle> | grep -i "clip\|stencil"
node tools/sf.js --batch packs/full 2>/dev/null | grep -c "_ClipRect"
```

### C. `Material` 只有 `stencilRef` 没有 `stencilCmp`

**问题**：`STACK.md L164` 的 `nodeSetSort(..., stencilCmp, ...)` 要求可配，当前固定 `GL_EQUAL` → 遮罩反转/挖洞表达不了。

**需要**：先确认原版有几种 cmp 模式。

### D. `StencilAllocator.release()` 不清 bit

**问题**：还 ref 但不清 bit → 复用同一 ref 时旧遮罩残影/变胖。

**修法**：`release()` 里对该 ref 位做 `glStencilMask(bit)` + `glClear`，或者干脆不复用 ref（`free` 列表永不出栈）。

---

## 三、缺失模块（仓库里根本不存在）

| 模块 | 状态 | 说明 |
|---|---|---|
| 纹理上传 | ❌ | `glGenTextures` / `glCompressedTexImage2D` / `glGenerateMipmap` 全仓 0 命中 |
| Shader 编译 | ❌ | `glCreateProgram` / `glGetAttribLocation` 全仓 0 命中 |
| EGL 配置 | ❌ | `EGL14` 全仓 0 命中 |
| 帧循环 | ❌ | 无 `onDrawFrame` |
| `glGetError` 钩子 | ❌ | `GLES_NOTES §六.10` 的自检做不了 |

**关键**：`Pipeline` / `SpriteRenderer` / `Stencil` 三个文件**当前无任何调用方**（只在类声明处命中），结论全是静态审查。

**`STACK.md` L116-117 写 `Gfx.Pipeline ❌ 待写`、`Gfx.Batch ❌ 待做`，与现状不符 → 文档滞后。**

---

## 四、做对了、重构时别改坏的

1. `SpriteRenderer` 的 staging 用 `position(0)` + `limit` 字节数 + `nativeOrder`（`§三.6` / `§三.7` / `§七` 三坑全避开）
2. EBO 在 VAO 期间绑定（`§三.8`）
3. `glActiveTexture` + `glUniform1i` 配对（`§五`）
4. 单精灵路径断批
5. `Pipeline` 的 `glFrontFace(CW)`（`§四.1`）
6. `Stencil` 的 `stencilMask(0xFF)` 在 `glClear` 之前
7. Y 翻转只在投影矩阵做一次（`m[5]=-2/h, m[13]=+1`，数学正确）

---

## 五、建议补进 GLES_NOTES.md 的三章

原文没有对应条目，下一轮审计还会卡在同样的判据缺口：

- **§九** stencil 分配/复用规则（ref 位擦除、嵌套用 bit 分层不用步长）
- **§十** 状态缓存 dirty check 清单（哪些 `gl*` 必须缓存）
- **§十一** 帧首 clear 前的 mask 复位（depth / stencil / color 三个都要）

---

## 六、修复统计

```
Pipeline.kt        236 → 260 行  (+24)  修复 1,2,6,7
Stencil.kt          81 →  83 行  (+2)   修复 8
SpriteRenderer.kt  203 → 212 行  (+9)   修复 3,9,10
AndroidSqlDriver.kt   0 → 105 行  (+105) 新增（SqlDriver 的 Android 实现）
```

**括号平衡已静态检查：4 个文件全部 braces=0 parens=0。**

## 二、GLES 踩坑笔记（30+ 条）

---

## 一、骨骼 uniform 预算（最关键）

### 公式

```
4N + uModel(4) + uViewProj(4) + uNormalMatrix(3) + 光照/色带/高光/描边(8) + reserve(12)
    ≤ GL_MAX_VERTEX_UNIFORM_VECTORS
```

ES 3.0 最小值 = 256 vec4。

### 实测结论

| 骨骼数 N | 占用 vec4 | 判定 |
|---|---|---|
| **64** | **275** | **❌ 必定链接失败** |
| 56 | 243 | ⚠️ 无余量 |
| **48** | **211** | ✅ **推荐** |
| 32 | 147 | ✅ 弱机兜底 |
| 16 | 83 | ✅ 极弱机 |

### 正确做法：UBO 为主路径

```glsl
// ES 3.1 UBO，不占 vertex uniform 预算
layout(std140) uniform BoneBlock {
    mat4 uBones[128];
};
```

- ES 3.1 最小 `GL_MAX_UNIFORM_BLOCK_SIZE = 16384` 字节
- 16384 / 64 = **256 个 mat4**
- `mat4 uBones[128]` 只占 8192 字节，**完全够用**

**超过 256 骨骼**才需要 texelFetch 顶点纹理蒙皮。

### 降级阶梯（运行时 probe 实测）

```
128 → 96 → 64 → 48 → 32 → 16
```

**不要靠规范值猜**，用「真编译真链接」probe 取首个成功值。

---

## 二、GLSL 编译失败类

| # | 错误 | 正确 |
|---|---|---|
| 1 | `texture2d<half>` （Metal） | `sampler2D` |
| 2 | `half4` / `float4` | `vec4` |
| 3 | `saturate()` | `clamp(x, 0.0, 1.0)` |
| 4 | `lerp()` | `mix()` |
| 5 | `discard_fragment()` | `discard` |
| 6 | `varying` / `attribute` | `in` / `out` |
| 7 | `gl_FragColor` | 自定义 `out vec4` |
| 8 | `texture2D()` | `texture()` |
| 9 | 片元缺 `precision highp float;` | **必须加**（顶点默认 highp，片元无默认） |
| 10 | `#include` | **GLSL 没有**，CPU 端递归展开 |
| 11 | `-D` 宏注入 | **GL 无此概念**，CPU 拼串，且**必须插在 `#version` 行之后** |

### 顶点精度警告

**顶点着色器不要写 `mediump`**，否则蒙皮矩阵精度不够会抖动。

---

## 三、Kotlin/GLES API 误用

| # | 问题 | 正确 |
|---|---|---|
| 1 | 骨骼属性用 `glVertexAttribPointer` | `glVertexAttribIPointer`（type 必须 GL_INT/GL_UNSIGNED_INT） |
| 2 | `glUniformMatrix4fv` 的 offset 当字节 | **是 float 下标**，不是字节 |
| 3 | 数组 uniform 用裸名 `"uBones"` | 用 `"uBones[0]"`（部分驱动裸名返回 -1） |
| 4 | `EGL14.EGL_OPENGL_ES3_BIT` | **EGL14 里没有**，手写 `0x40` |
| 5 | 压缩纹理用 `glTexImage2D` | `glCompressedTexImage2D`，否则 `GL_INVALID_ENUM` 全黑 |
| 6 | `ByteBuffer` 忘 `nativeOrder()` | 必须 `order(ByteOrder.nativeOrder())` |
| 7 | `ByteBuffer` 忘 `position(0)` | `remaining()` 会变 0，**静默传空** |
| 8 | EBO 绑定时 VAO 已解绑 | EBO 绑定**必须在 VAO 期间** |
| 9 | 顶点 > 65535 用 `UNSIGNED_SHORT` | 用 `UNSIGNED_INT` |
| 10 | 用 `GLES31` 调 ES3.0 函数 | 用 `GLES30`（VAO/UBO/IPointer/glTexStorage2D） |

### uniform 位置断言

```kotlin
// uHightLightParam 拼写不一致会静默返回 -1
// 所有 uniform 加 requireLoc 断言
fun requireLoc(name: String): Int {
    val loc = glGetUniformLocation(id, name)
    check(loc >= 0) { "uniform $name 未找到（可能被优化掉或拼写错）" }
    return loc
}
```

---

## 四、画面错误类

### 4.1 Unity 网格是 CW 正面

```
Unity 的三角形绕序 = 顺时针（CW）
OpenGL 默认 = 逆时针（CCW）
```

**直接 `glCullFace(GL_FRONT)` 会剔掉正面！**

正确做法：
```kotlin
GLES30.glFrontFace(GLES30.GL_CW)   // 先声明 CW 是正面
GLES30.glCullFace(GLES30.GL_FRONT) // 再剔除正面 → 只画背面壳
```

### 4.2 描边宽度用世界空间会近粗远细

```glsl
// ❌ 错误：世界空间外扩
worldPos.xyz += worldNormal * uOutlineWidth;

// ✅ 正确：NDC 空间外扩，像素宽度恒定
vec4 clip = uViewProj * worldPos;
vec3 nW = normalize(uNormalMatrix * worldNormal);
vec2 dir = normalize((uViewProj * vec4(nW, 0.0)).xy);
float ndcW = 2.0 * uOutlinePixels / uScreenHeight;
clip.xy += dir * (ndcW * clip.w);
gl_Position = clip;
```

### 4.3 骨骼矩阵双重变换

```kotlin
// ❌ 错误：uBones 已含世界变换，又乘 uModel
gl_Position = uMVP * skin * vec4(aPosition, 1.0);

// ✅ 正确：CPU 端算好
// bone = inverse(meshWorld) * boneWorld * bindPoseInv
```

### 4.4 色带方向反直觉

```glsl
// ndl = dot(N,L)*0.5+0.5  →  [0,1]
// toonCoord = clamp((_ToonStep - _ToonFeather - ndl)/_ToonFeather + 1, 0, 1)
//
// ndl = step（临界）时 toonCoord = 0
// ndl = 1（正对光）时 toonCoord = 0
// ndl = 0（背光）时 toonCoord = 1
//
// 所以 ramp 纹理左边 = 亮部，右边 = 暗部
// 美术如果按「左暗右亮」画，会明暗颠倒
```

**解决**：加 `#ifdef TOON_RAMP_FLIP_X` 开关，或者采样时用 `1.0 - toonCoord`。

### 4.5 除零/未定义

```glsl
float feather = max(uToonFeather, 1e-3);          // 除零
float ty = max(uHightLightParam.y, 1e-3);         // 除零
// smoothstep(edge0 >= edge1, x) 是未定义行为
float g = 1.0 - smoothstep(0.0, 1.0, x);          // 正确写法
vec3 n = normalize(v);                            // v=0 时 NaN，先判断长度
```

### 4.6 骨骼索引越界

```glsl
// 越界读 → Adreno 可能 GPU hang
int bi = clamp(aBoneIndices[i], 0, MAX_BONES - 1);
```

### 4.7 权重不归一

```glsl
float wsum = dot(aBoneWeights, vec4(1.0));
mat4 skin = ...;
if (wsum < 1e-5) return mat4(1.0);
return skin / wsum;   // 归一化，否则整体缩放
```

---

## 五、状态管理

| 问题 | 正确 |
|---|---|
| 上一帧 `depthMask(false)` 后 clear | clear 前先 `glDepthMask(true)` |
| 忘 `glActiveTexture` | 每次 bind 前设 |
| sampler 未 `glUniform1i` | 必须显式设纹理单元 |
| `EGL_CONTEXT_LOST` 未处理 | 所有 GL 对象需整链重建 |

---

## 六、上机自检 10 条

```
1.  GL_VERSION / GL_SHADING_LANGUAGE_VERSION
2.  四个 GL_MAX_*（VERTEX_UNIFORM_VECTORS / UNIFORM_BLOCK_SIZE / TEXTURE_SIZE / VERTEX_ATTRIBS）
3.  骨骼 probe 落白名单（128/96/64/48/32/16）
4.  逐层加属性（pos → normal → uv → weights → indices）
5.  单骨骼 identity 验证（骨骼矩阵 = 单位阵时，顶点应与静态模型重合）
6.  8 级灰阶 ramp 验方向
7.  关 cull 验绕序 + 远近描边等宽
8.  索引故意设 999 验钳位
9.  切后台验上下文重建
10. logcat 零 GL_INVALID_*
```

---

## 七、UBO 的正确写法

```glsl
// toon.vert
#version 310 es
layout(std140) uniform BoneBlock {
    mat4 uBones[128];   // 8192 字节，远小于 16384 上限
};
```

```kotlin
// Kotlin
val blockIndex = GLES30.glGetUniformBlockIndex(program, "BoneBlock")
GLES30.glUniformBlockBinding(program, blockIndex, 0)
GLES30.glBindBufferBase(GLES30.GL_UNIFORM_BUFFER, 0, ubo)

// 上传
staging.position(0)
staging.limit(count * 64)   // 64 = mat4 byte size
GLES30.glBufferSubData(GLES30.GL_UNIFORM_BUFFER, 0, count * 64, staging)
```

**关键**：`staging.position(0)` 必须调，否则 `remaining()` 可能为 0，静默传空。

---

## 八、std140 布局的坑

```glsl
// ❌ mat3 在 std140 里每列补到 vec4（48 字节）
uniform mat3 uNormalMatrix;   // 占 48 字节

// 如果 CPU 按 9 个 float（36 字节）打包 → 错位
```

**解决**：要么用 `mat4`，要么 CPU 端也补到 48 字节。


---

# 来源：SHADER_ALGORITHMS.md

# Shader 算法骨架（486 blob / 285 模板 实测）

> 来源：486 个 GfxBlob（43 MB）的 grep 统计 + shader_006 逐行反编译
> **本文纠正了之前 4 个错误假设**

---

## 0. 规模与结构

```
486 个 blob ≠ 486 个 shader
每个 blob 内含多条独立 program（shader_006 = 18 条 = 18 vertex + 18 fragment）
源码是 hlslcc 摊平后的 Metal，#define/#ifdef 命中 0 → 变体已烘焙
按「文件内全部 _xxx 字段集合」去重 = 285 种参数模板
```

### 8 标志分类矩阵（相加 = 486）

| 特征码 | 数量 | 含义 |
|---|---|---|
| `TOHE` | **74** | 角色主 toon：Toon+Outline+Hair+EnvMap |
| `TOE` | 35 | toon+描边+环境（无高光） |
| `TO` | 18 | toon+描边 |
| `T` | 8 | 只有 toon 参数（脸/眼族） |
| `TOH` | 1 | 中间态 |
| `S` | 58 | 只有 `_StencilMask`（UI/2D 遮罩） |
| `U` | 22 | `_ClipRect` UI |
| `DS` | 21 | Distortion+Stencil |
| `D` | 4 | 只有 `_Distortion*` |
| `P` | 3 | `_PostFilm` 后期 |
| `E` | 2 | 只有 `_EnvMap` |
| `ES` | 1 | EnvMap+Stencil |
| 空 | 239 | 极简 unlit/fade/纯色/文字 |

### 单项指标

```
角色 Toon (_ToonStep/_ToonMap/_HightLightParam)  137 文件
遮罩染色 (_MaskColor)                            140 文件
描边 (_OutlineWidth)                             128 文件
环境 (_EnvMap)                                   112 文件
头发 (_Hair)                                      48 文件（实为 _HairNormalBlend）
高光带 (_HightLightParam)                         75 文件
特效 (_Effect/_Distortion/_Glow)                   34 文件
UI (_ClipRect / _UI)                           22 / 21
后期 (_PostFilm / _Bloom)                         3 / 3
粒子 (_Particle/_SoftParticle)                      0  ← 用 _Timer/_WaveRate 那套
```

---

## 1. 色带 / Toon Ramp —— 三种机制并存

### 机制 A：贴图 ramp（主力，102/137 文件）

```metal
toonRGB = _ToonMap.sample(sampler_ToonMap, UV0, bias(_GlobalMipBias.x)).rgb
        * _MainLightColor.rgb * _GlobalToonColor.rgb;
```

**关键纠正**：UV 是 **UV0（网格 UV）**，`_ToonMap` 是材质自带的 ramp 贴图，
**不是按 NdotL 索引的 1D LUT**。

### 机制 B：数学色带（toonCoord）

```metal
ndl01 = dot(N, L) * 0.5 + 0.5;
t = clamp(((_ToonStep - _ToonFeather) - ndl01) / _ToonFeather + 1.0, 0, 1);
if (_ToonFeather <= 0) t = 0;               // 硬边退化成 0
k = 1.0 - (1.0 - vertexColor.w) * _VertexColorToonPower * min(t, 0.5);
```

### 机制 C：亮/暗色档（alpha 当开关位）

```metal
hasBright = (_ToonBrightColor.a < 0.5);
mul = 1.0 + k * hasBright * (_ToonBrightColor.rgb - 1.0);   // 乘法色
add = (hasBright ? 0.0 : _ToonBrightColor.rgb) * k;          // 加色
lit = rimResult * mul + add;

// dark 同构，作用在 toonRGB 上
toonRGB = toonRGB * mulD + addD;

// ★ toonCoord 的真实去向：lerp 权重
color = fma(t, toonRGB - lit, lit);
```

**`_ToonColor` 在 shader_006 里声明但零引用**（历史残留）。

---

## 2. 描边 —— clip-space 屏幕空间外扩

```metal
// shader_006 三条描边 program 逐字
viewN  = normalize(NORMAL0);
projY  = float3(mtx_projection[1].y, [2].y, [3].y) · viewN;
fovK   = _GlobalCameraFov * 0.5 + 0.75;
w      = _GlobalOutlineWidth * 0.0028 * vertexColor.r * _OutlineWidth;
pos.xy += projY.xy * fovK * w;                                 // clip 空间平移
pos.z  += -(1.0 - vertexColor.g) * _GlobalCameraFov * _GlobalOutlineOffset * 0.01875;
```

**关键纠正**：`_OutlineWidth` **不是世界单位**，是 NDC 相对量 × FOV 补偿。

### 参数命名（全库只有 6 个，无 _LineWidth/_EdgeWidth）

```metal
half   _OutlineWidth;          // 2405 块 / 128 文件
float4 _OutlineParam;          // 2405 块，代码零引用（gradient 变体用）
float4 _OutlineColor;
int    _IsGradientOutline;
texture2d<half> _OutlineTex;   // 仅 6 文件（描边贴图）
half4  _BoldOutlineColor; half _BoldOutlineWidth;  // 1 文件
half   _GlobalOutlineWidth;    // 全局 216 块
float  _GlobalOutlineOffset;   // 全局 211 块
```

### 实现变体（按数学分，不按命名分）

| 变体 | 证据 |
|---|---|
| **A. 反向外壳 + clip-space 外扩**（主力） | 见上面公式 |
| **B. 顶点色驱动宽度/深度** | `COLOR0.x` 乘宽度、`COLOR0.y` 控 z 偏移 |
| **C. 渐变描边** | `_IsGradientOutline` + `_GradientStartPos→EndPos` |
| **D. 描边贴图** | `_OutlineTex`（6 文件） |
| **E. 后处理描边 / 深度边缘** | **不存在**（全库 depth2d 只命中 1 文件） |

---

## 3. 头发高光 —— 只有 1 套实现

```metal
// vertex
t  = clamp((worldPos.y - _HightLightParam.x) / _HightLightParam.y, 0, 1);
w  = 1.0 - t;
A  = 2.0 - w;
B  = fma(-w, 2.0, 3.0);             // 3-2w
xz = float2(2.0 - w, w) * w;        // x=(2-w)w, z=w²
B2 = fma(z, B, -x);                 // w²(3-2w) - (2-w)w   ← 三次项
b0 = _HightLightParam.z >= 2.5;
b1 = >= 1.5;
b2 = >= 0.5;
v  = fma(b0, B2, A);
v += -w*w;
v  = fma(b1, v, w*w);
v += -w;
v  = fma(b2, v, w);
out.TEXCOORD10.xyz = v * _HightLightColor.xyz;
```

**`_HightLightParam = (baseY, heightRange, bandLevel, 未用)`**
- `.z` 是 band 档位（3.0=三段全开，2.0=两段，1.0=一段）

### 关键否证

```
MatCap 命中 0
Aniso/Anisotropy 命中 0
_HairSpec* 命中 0
```

**没有 Kajiya-Kay、没有 AnisoDir、没有 MatCap。**

`_HairNormalBlend`（931 块）是**脸部**把刘海法线往脸法线掺，不是高光。

---

## 4. 遮罩 / Stencil

- `_StencilComp / _StencilOp / _StencilMask`：**代码零引用**，只作为材质属性驱动 render state
- toon 族声明为 `float`，UI 族声明为 `int`（类型不同可作为区分指纹）
- UI 遮罩走 `_ClipRect`（22 文件）+ keyword `_UI_CLIP_RECT`/`_UI_ALPHACLIP`，是 **alpha/rect 裁剪**，不是 stencil
- 颜色遮罩是纹理三通道：`_TripleMaskMap.zzz` 取 B 通道 → `_MaskColorB1/B2` 区间染色

---

## 5. 角色 Toon 完整参数模板

### 5.1 共有参数（2430 材质块中 ≥2405 次）

```metal
float4 _MainTex_ST;
float  _StencilComp;  float _StencilOp;          // 代码零引用
float  _Silhouette;   float _Saturation;
float  _NormalizeNormal;
half   _ToonStep;  half _ToonFeather;
int    _UseOriginalDirectionalLight;
float3 _OriginalDirectionalLightDir;
float4 _ToonColor; float4 _ToonBrightColor; float4 _ToonDarkColor;  // w 是开关位
half   _VertexColorToonPower;
float4 _SpecularColor; half _SpecularPower; half _EnvRate; half _EnvBias;
half _RimStep; half _RimFeather; half _RimShadow; half _RimSpecRate;
half _RimHorizonOffset; half _RimVerticalOffset; float _RimShadowRate; float4 _RimColor;
half _RimStep2; ... float4 _RimColor2;
float4 _MaskColorR1/R2/G1/G2/B1/B2;
float4 _MaskToonColorR1/R2/G1/G2/B1/B2;
int    _UseOptionMaskMap;
half   _OutlineWidth; float4 _OutlineColor; float4 _OutlineParam;
half   _Cutoff; float4 _CharaColor; float4 _LightProbeColor; float4 _EmissiveColor;
float4 _DirtTex_ST; float4 _DirtRate; float _DirtScale;
```

### 5.2 变体维度（源码无宏，全在记录头 keyword 表）

```
_LODF 1337 | _MASK_COLOR 735 | _ADDITIONAL_LIGHTS 678 | _TARGET0 510
_MAIN_LIGHT_SHADOWS 226 | _UI_ALPHACLIP 73 | _LERP 66 | _ONLY 54 | _NONE 54
_UI_CLIP_RECT 30 | _DEPTH 29 | _DEPTH_CANCEL_RECT 19
_VIGNETTE_MUL/_LERP/_ADD 12 | _MONOCHROME 12 | _SCREENBLEND 11
```

**同一个 blob 里 18 条 program 的差别 = 这 4~5 个关键字的笛卡尔积**
（LODF × MASK_COLOR × ADDITIONAL_LIGHTS × MAIN_LIGHT_SHADOWS × TARGET0）

---

## 6. 还没搞清楚的

| 参数 | 状态 |
|---|---|
| `_OutlineParam` (float4) | 2405 块都有，代码零引用 |
| `_ToonColor` (float4) | 声明但零引用 |
| `_HightLightParam.w` | 只读 .x/.y/.z，.w 用途不明 |
| `_StencilComp/Op/Mask` 具体值 | 代码零引用，值在 Material 资产里 |
| `_ToonMap` 的 UV 语义 | 确认取 UV0，但「网格 UV」还是「烘焙 ramp UV」待验证 |
| `_Limit / _CameraLength / _FixProjection` | 脸/眼族专用，语义推测是眼位投影修正 |


---

# 来源：3D_ASSETS_AVAILABLE.md

# 3D 资源证实可用（2026-12-13）

> 之前「`packs/full` 里没有 3D 模型」的结论 **是错的**
> 修正 `align4` 后，全量扫描发现 **395 个 Mesh / 111 个 SkinnedMeshRenderer / 151 个 Avatar**

---

## 一、完整 classID 清单（25,771 个包，338,362 个对象）

```
142  AssetBundle              25771
114  MonoBehaviour            14258
 28  Texture2D                11732
115  MonoScript                7393
 74  AnimationClip            5312
 21  Material                 3352
  1  GameObject               1836
  4  Transform                1499
 49  TextAsset                 569
198  ParticleSystemRenderer    431
199  ParticleSystem           431
 43  Mesh                     395
224  RectTransform            356
 23  MeshRenderer             289
 33  MeshFilter               289
222  CanvasRenderer           258
 48  Shader                   246
 95  Animator                 168
 90  Avatar                   151
137  SkinnedMeshRenderer      111
213  Sprite                    41
 91  AnimatorController        20
223  Canvas                    10
111  ?                          7
225  CanvasGroup                6
128  Font                      3
331  ?                          3
 20  Camera                     1
108  Light                      1
```

---

## 二、第一个验证成功的完整角色包

**`7TSOMIGEZOXGKG4WQAFEV4ANJXBRJ5ZB`**（517,179 B）

```
容器      UnityFS  SF v22  platform=9  types=9  objects=183
类分布    GameObject×88  Transform×88  Mesh×1  Avatar×1  Animator×1
          MonoBehaviour×1  MonoScript×1  SkinnedMeshRenderer×1  AssetBundle×1

Mesh      M_Body
          顶点 10,483   三角 22,160   submesh 2   通道 14 / stream 3
          布局 s0@0×40 s1@419328×20 s2@628992×32 → 964448 / m_DataSize 964448
          索引 UInt16 max=10482
          权重 Σw 最大偏差 0.000000  超标 0/10,483
          包围盒 Δ 0.0000
          BindPose 84 个矩阵
          自校验 PASS

Skeleton  SMR 1 个，主 M_Body，骨骼 84，bindPose 84 (row-major)
          Avatar 有，m_TOS 3 条
          哈希判定 crc32/path via m_TOS  命中 3/3 (100.0%)
```

**导出**：`out/mesh/M_Body.obj`（1,889,570 B / 10,483 v / 22,160 tri）

---

## 三、395 个 Mesh 包分布

前 60 个里 **全部** 含 `Avatar(90) + SkinnedMeshRenderer(137) + Animator(95) + Mesh(43)`。

**说明这是结构统一的角色包，不是零散模型。**

Mesh 大小分布（前 8）：
```
7TSOMIGEZOXGKG4WQAFEV4ANJXBRJ5ZB   mesh=1  1,105,256 B
3OUK5ZWF3FSNAOTW4QT7OZKPMIMJGAJC   mesh=3  18,864 / 1,066,760 / 18,088
EIZS2KCVLBWRKFORHW2NQ4WN7NSBPW2Q   mesh=1  1,033,344 B
2Z77LKAHHD2KG27VCNB3ZQ3Y6F5YPEMP   mesh=1  1,030,560 B
UV4ZLNGHA5ISN2N7MIZPI4LMLHGRZQEJ   mesh=1  1,013,416 B
3RUUGUHE4IZXA2L55EMPWL...          mesh=3  1,003,492 / 37,896 / 37,352
C6R7EFVZLZ3O24DHVXYI6J...          mesh=3  893,800 / 24,888 / 117,224
OLXCVSAFDFZQSFCO5RGS3Y...          mesh=1  877,584 B
```

完整列表：`out/mesh_bundles.json`

---

## 四、这些包在哪个分类下

从 manifest 反查（`out/mesh_bundles.json` + `out/manifest.jsonl`）：

```bash
node -e '
const fs=require("fs");
const mesh=JSON.parse(fs.readFileSync("/sdcard/umameta/out/mesh_bundles.json"));
const lines=fs.readFileSync("/sdcard/umameta/out/manifest.jsonl","utf8").trim().split("\n");
const hashTo={};
for(const l of lines){ const o=JSON.parse(l); if(o.h&&o.n) hashTo[o.h]=o.n; }
for(const m of mesh.slice(0,10)) console.log(hashTo[m.f] || "(未在 manifest)");
'
```

---

## 五、下一步

| # | 任务 | 状态 |
|---|---|---|
| 1 | 导出全部 395 个 OBJ | ⬜ |
| 2 | 验证 111 个 SkinnedMeshRenderer 的骨骼绑定 | ⬜ |
| 3 | 验证 151 个 Avatar 的 m_TOS | ⬜ |
| 4 | 解 5,312 个 AnimationClip | ⬜ |
| 5 | 写「格式规格文档」 | ⬜ |
| 6 | Kotlin 移植 | ⬜ |

**「扒完」的最大障碍（工具只有 43%）已经消除。**
