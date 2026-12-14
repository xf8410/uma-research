# 05_PROCESS

工程流程、路线、复盘、交接。


---

# 来源：ROADMAP.md

# ROADMAP —— 该干什么

> **2026-12-13 更新**：
> - ✅ HCA 音频**已完成**（不需要 key，64/64 文件解出）→ 组 D 删除
> - ✅ 3D 资源**已确认存在**（395 Mesh / 111 SMR / 151 Avatar）→ 组 B 改为「导出验证」
> - ✅ 容器层 **100%**（25,771/25,771）→ 前置条件已满足
> - 新重点：**Kotlin 移植**（见 `FORMATS.md`）

> 任务按**独立性**分组，A/B/C/D 组可**并行**给不同 AI。
> 每个任务都有：具体命令 / 预期输出 / 验证标准

---

## 组 A：纹理导出（最简单，独立）

### A1 导出 Texture2D 为 `.astc`

```bash
cd /sdcard/umameta
node tools/texture2d.js out/ui_statusbox.bundle --info --out out/tex
```

**预期**：
```
obj8 typeID=6 Texture2D nodes=48 size=256
  m_Name = "tx_uTex_fl_singlemode_sport_training_statusbox00_0_C"
  m_Width = 2048  m_Height = 1024  m_TextureFormat = 50 (ASTC_6x6)
  → astc 935728 B (16 头 + 935712 数据)
```

**验证**：
```bash
ls -la out/tex/*.astc
# 大小应为 935,728（16 + 342×171×16）
```

**已知问题**：
- 纹理数据在 `.resS` 节点里（935,712 B）
- `texture2d.js` 的 `texPayload` 会找 `bundle.nodes` 里的 `.resS`
- **如果报 `resS-missing`，说明 `m_StreamData.offset/size` 没对上**

### A2 ASTC 转 PNG（可选）

```bash
# 需要 astcenc（x86_64 Linux 二进制）
# GitHub Actions 里跑：
wget https://github.com/ARM-software/astc-encoder/releases/download/4.5.0/astcenc-4.5.0-linux-x64.zip
unzip astcenc*.zip
./astcenc -dl out/tex/*.astc out/tex/out.png
```

**或者**：直接在 GLES 里用 `glCompressedTexImage2D`（`GL_COMPRESSED_RGBA_ASTC_6x6_KHR`），**不需要转 PNG**。

---

## 组 B：3D 模型资源（最缺，独立）

### B1 问题：`packs/full` 里没有 Mesh

**实测**：
```
packs/full 分类：
  3d              10,320   ← 全是 "3d/motionse/.../anm_..." 动画
  chara            4,390   ← 全是 "chara/chr1021/chr_icon_..." 图标 / "chara_stand_..." 立绘
  sourceresources  3,759   ← materials
```

**`3d/chara/body` 的 33,766 条 Mesh 资源一个都没下。**

### B2 下载 Mesh

```bash
# 1. 从 manifest 找 3d/chara/body 的 hash
node -e '
const fs=require("fs");
const lines=fs.readFileSync("/sdcard/umameta/out/manifest.jsonl","utf8").trim().split("\n");
const out=[];
for(const l of lines){
  const o=JSON.parse(l);
  if(/^3d\/chara\/body\//.test(o.n) && !/tex|mat|shader/.test(o.n)) out.push(o);
}
console.log(out.length);
fs.writeFileSync("/sdcard/umameta/tmp/mesh_list.json", JSON.stringify(out.slice(0,100),null,1));
'

# 2. 用 GitHub Actions 下载（手机 403）
# 参考 .github/workflows/fetch_batch.yml 的模式
```

**关键**：Mesh 的路径可能是 `3d/chara/body/chr1021/...` 或 `sourceresources/3d/chara/body/...`。

**先确认**：
```bash
node -e '
const fs=require("fs");
const lines=fs.readFileSync("/sdcard/umameta/out/manifest.jsonl","utf8").trim().split("\n");
const pats={};
for(const l of lines){
  const o=JSON.parse(l);
  if(!o.n) continue;
  const m=o.n.match(/^(3d\/chara\/(\w+)\/|sourceresources\/3d\/chara\/(\w+)\/)/);
  if(m){ const k=m[2]||m[3]; pats[k]=(pats[k]||0)+1; }
}
console.log(pats);
'
```

### B3 验证 Mesh 解析

```bash
node tools/meshparse.js <下载的 mesh bundle> --obj out.obj
# 或
node tools/meshparse.js <bundle> --json out.json
```

**验证标准**：顶点数 > 0，三角数 > 0，`--strict` 不报错。

---

## 组 C：APK 构建（独立）

### C1 触发 CI

```bash
export GH_TOKEN=ghp_...
curl -X POST \
  -H "Authorization: Bearer $GH_TOKEN" \
  https://api.github.com/repos/xf8410/uma-offline/actions/workflows/engine-apk.yml/dispatches \
  -d '{"ref":"main"}'
```

**预期**：30 分钟内产出 `engine-apk` artifact。

**可能的失败点**（见 `ci/PITFALLS.md`）：
- `sourceSets` 没覆盖 `src/game|gfx|a2u` → 空 APK
- 无 `HostActivity` → 装了没图标
- `gradle-wrapper.jar` 缺失 → `./gradlew` 崩

### C2 补 `HostActivity`

`engine/src/main/AndroidManifest.xml` 现在没有 launcher activity。

需要新建 `engine/src/game/HostActivity.kt`：

```kotlin
package game

import android.app.Activity
import android.opengl.GLSurfaceView
import android.os.Bundle

class HostActivity : Activity() {
    private lateinit var view: GLSurfaceView
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        view = GLSurfaceView(this)
        view.setEGLContextClientVersion(3)
        view.setRenderer(EngineRenderer(this))
        setContentView(view)
    }
    override fun onPause() { super.onPause(); view.onPause() }
    override fun onResume() { super.onResume(); view.onResume() }
}
```

然后 manifest 加：
```xml
<activity android:name=".HostActivity" android:exported="true">
    <intent-filter>
        <action android:name="android.intent.action.MAIN" />
        <category android:name="android.intent.category.LAUNCHER" />
    </intent-filter>
</activity>
```

---

## 组 D：HCA key（等 CI）

### D1 查 CI v3 结果

```bash
export GH_TOKEN=ghp_...
curl -H "Authorization: Bearer $GH_TOKEN" \
  https://api.github.com/repos/xf8410/uma-offline/actions/runs?per_page=3
```

**如果 `completed/success` 且 `artifacts > 0`**：解出来了。

**如果 `artifacts = 0`**：零候选，需要换方向。

### D2 零候选时：建立 ground truth

**这是唯一剩下的路。** 见 `ci/HCA_CRITERION_BREAKTHROUGH.md` 第七节。

```bash
# GitHub Actions 里跑
git clone https://github.com/krkr-ver1/libhca
cd libhca && make
./hca dec -k <KEY> sample.hca ref.wav

# 与 hcadec.js 输出比对
node tools/hcadec.js sample.hca --key <KEY> --raw > our.pcm
ffmpeg -f s16le -i our.pcm -f s16le - | md5sum
md5sum ref.wav
```

**注意**：`libhca` 的 `-k` 参数接受 **keycode 或 base key**，需看它的 CLI 定义。

### D3 另一个思路：Frida hook

**需要游戏运行时**。如果游戏维护结束：

```javascript
// frida -U -f com.komoe.kmumamusumegp -l hook.js
Java.perform(function() {
  const CriWareDecrypter = Java.use("Org.Criware.CriWareDecrypter");
  CriWareDecrypter.SetDecryptionKey.implementation = function(key) {
    console.log("[KEY] " + key);
    return this.SetDecryptionKey(key);
  };
});
```

**或者 hook native**：
```javascript
Interceptor.attach(Module.findExportByName("libcri_ware_unity.so", "criAtomExAcb_SetDecryptionKey"), {
  onEnter: function(args) {
    console.log("[KEY] " + args[0]);
  }
});
```

**注意**：`libcri_ware_unity.so` **在 APK 里不存在**（已验证），可能在其他 `.so` 或内联在 `libil2cpp.so`。

---

## 组 E：引擎补完（依赖 A/B）

### E1 A2U 运行时编译验证

**现状**：`engine/src/a2u/` 663 行，3 处 P0 已修（`scale`/`color` replace、`objectType`、`rot=e[5]`），但**未编译**。

**步骤**：
1. 补 `HostActivity`（见 C2）
2. 触发 `engine-apk.yml`
3. 看 `gradle-log` artifact

### E2 补 A2U 缺失功能

按 `ci/A2U_AUDIT_FIXES.md` 的优先级：

| 优先级 | 缺口 | 位置 |
|---|---|---|
| P0-5 | `_timeRange` 门控 | `Motion.kt` |
| P0-6 | `_childMotionID` + 父子树 | `Motion.kt` |
| P1-10 | `_nextLabel=""` 顺延 | `Motion.kt:74/89-96` |
| P0-7 | 图集按 `_textureName` 查 | `A2URenderer.kt:87-92` |
| P0-9 | 文字渲染 | 新增 |

### E3 GL 渲染验证

**现状**：`engine/src/gfx/` 520 行，10 处已修，**未编译**。

**缺失**：
- 纹理上传（`glGenTextures` / `glCompressedTexImage2D`）
- Shader 编译（`glCreateProgram`）
- EGL 配置（`EGL14`）
- 帧循环（`onDrawFrame`）

**这些在仓库里 0 命中**（见 `ci/GL_AUDIT_FIXES.md` 第三节）。

---

## 组 F：最小可运行画面（A + E 的交汇）

### F1 目标

屏幕上出现 `pf_fl_singlemode_sport_training_statusbox00` 的九宫格面板。

**实测尺寸**：
```
1 个 A2U 页 + 90 个图集条目 + 2048×1024 ASTC 纹理 = 0.38 MB
```

### F2 步骤

```bash
# 1. 解 A2U（已完成）
node tools/a2u_extract.js out/ui_statusbox.bundle --out out/a2u

# 2. 导出纹理（组 A）
node tools/texture2d.js out/ui_statusbox.bundle --out out/tex

# 3. 读 obj6 的 90 个图集条目，取对象用的那个
node -e '
const d=require("/sdcard/umameta/out/a2u/ui_statusbox.obj6.json").data;
const g=d._meshParameterGroupList.Array[0];
console.log("图集名:", g._textureSetName);
console.log("尺寸:", g._textureSetSize);
console.log("条目:", g._meshInfoParameterList.Array.length);
console.log("第一个:", JSON.stringify(g._meshInfoParameterList.Array[0],null,1));
'

# 4. 读 obj9 的第 0 帧对象列表
node -e '
const d=require("/sdcard/umameta/out/a2u/ui_statusbox.obj9.json").data;
const m=d._motionParameterGroup._motionParameterList.Array[0];
const l=m._labelParamList.Array[0];
console.log("label:", l._name, l._timeRange);
const objs=l._objectControlInfoParamList.Array;
console.log("对象数:", objs.length);
console.log("第一个:", JSON.stringify(objs[0],null,1).slice(0,800));
'

# 5. 画一个 textured quad，UV 按 mesh 条目的 _uvOffset/_uvSize
```

**关键简化**：`ui_statusbox.bundle` 的对象表里**没有 Material / Shader / Font** → 材质是运行时造的 → 第一版自写 sprite shader 即可，**不用碰 9MB 的 shader bundle**。

---

## 组 G：文档维护（任何时候都能做）

### G1 补 `GLES_NOTES.md` 三章

原文缺：
- **§九** stencil 分配/复用规则
- **§十** 状态缓存 dirty check 清单
- **§十一** 帧首 clear 前的 mask 复位

### G2 修正文档滞后

`ci/STACK.md` L116-117 写 `Gfx.Pipeline ❌ 待写`、`Gfx.Batch ❌ 待做`，与现状不符。

---

## 并行建议

| 组 | 独立度 | 预计时间 | 依赖 |
|---|---|---|---|
| **A** 纹理导出 | 完全独立 | 0.5h | 无 |
| **B** 3D 资源 | 完全独立 | 2h | 无（需 CDN） |
| **C** APK 构建 | 完全独立 | 1h | 无 |
| **D** HCA key | 等 CI | 1h | CI v3 结果 |
| **E** 引擎补完 | 依赖 C | 4h | C |
| **F** 最小画面 | 依赖 A+E | 2h | A, E |
| **G** 文档 | 完全独立 | 0.5h | 无 |

**四个 AI 并行**：A / B / C / G 同时开，D 等 CI，E 等 C，F 最后。

---

## 验证清单（做完打勾）

```
[ ] A1  out/tex/*.astc 存在且 = 935,728 B
[ ] A2  ASTC 能解出 PNG 或能被 GLES 上传
[ ] B1  确认 Mesh 的确切路径模式
[ ] B2  下载 ≥ 50 个 Mesh bundle
[ ] B3  meshparse 顶点数 > 0
[ ] C1  engine-apk artifact 存在
[ ] C2  APK 装上能启动
[ ] D1  CI v3 有结果
[ ] D2  HCA ground truth 建立
[ ] E1  gradle assembleDebug 成功
[ ] E2  A2U 运行时 3 处 P0 编译通过
[ ] E3  GL 渲染器能画出三角形
[ ] F1  屏上出现九宫格面板
[ ] G1  GLES_NOTES 补齐 3 章
```


---

# 来源：ENGINE_PLAN.md

# 自研 App 缺口与实施计划（2026-12-13）

> **顺序修订（2026-12-13）**：不再按层横推，改为大厅垂直切片优先。
> 大厅（主页）= 3D 家园背景 + 角色待机（SMR+idle 动画）+ Canvas UI + BGM，
> 一屏打通数据→渲染→UI→输入全链路。已完成的格式层解析器按需被大厅引用，
> 未用到的（粒子/比赛演出等）后置。阶段划分见文末「修订顺序」。


> 硬约束不变：1:1 复刻、不碰 Unity 与官方 `.so`、结论有实测。
> 不用 Unity 的代价在代码层，不在授权层：ASTC 直传 GPU、H.264/VP9 走
> MediaCodec、master.db 走 SQLite，都是系统原生能力。

## 一、现状盘点（engine/ 实测，非文档口径）

16 个 .kt、2526 行，未编译验证。

| 目录 | 文件 | 状态 |
|---|---|---|
| gfx/ | Pipeline.kt(260)、SpriteRenderer.kt(212)、Stencil.kt(83) | 管线抽象、混合/光栅状态、ES3 Sprite 渲染已有 |
| a2u/ | KeyCurve、Stage、Motion、A2URenderer（共 675 行） | 2D 动画播放后半边已有 |
| game/ | Models、GameEngine、MasterDb、Training、Turn、SupportCard、Festa、Race（共 1371 行） | 玩法逻辑骨架已有，未编译、未与原作数值对拍 |
| render/、shaders/ | 空目录 | 无场景渲染器、无任何 shader 程序 |
| main/ | 只有 AndroidManifest.xml，无 Activity | App 启动不了；Manifest 无 activity、无 GL Surface 宿主 |
| 构建 | build.gradle.kts 有，gradle-wrapper.properties 有，无 gradlew/wrapper jar | 本地不可构建；CI workflow 在 ci/wf_android_build.yml（GitHub Actions） |

结论：渲染与玩法的「消费端」写了一半，数据「生产端」（格式读取）Kotlin
端为零——全部验证过的解析器都在 JS 工具里（tools/ 125 个 js/mjs）。

## 二、缺口分层（按依赖顺序）

### 第 0 层 入口与构建（让 App 活起来）

- MainActivity + GLSurfaceView（或 SurfaceView+自管 EGL）宿主、触摸输入
- gradle wrapper 补齐（gradlew + wrapper jar），或固定走 Actions 构建
- 离线包路径约定：直读 packs/full 与 out/re 的既定布局，不联网

验证：APK 能装、能打开、GL 画面清屏色正确。

### 第 1 层 格式读取 Kotlin 移植（让 App 认识数据）

JS 工具 → Kotlin 模块一一对应，逐件移植时用 JS 端已验证的测试向量回归：

| # | 模块 | 对应 JS 工具 | 已验证基线 |
|---|---|---|---|
| 1 | UnityFS 容器 + LZ4 块解压 | unityfs.js、lz4block.js、lz4dec.js | 25,771/25,771 包 |
| 2 | SerializedFile 对象表解析 | serializedfile.js、sf.js、typedread.js | 全仓 classID 分布已知 |
| 3 | Texture2D（ASTC 直传 glCompressedTexImage2D） | texture2d.js | 71/71 导出，.resS 节点定位法已知 |
| 4 | Mesh（含 streamData/.resS 顶点流） | meshparse.js | 395/395、912,898 顶点 |
| 5 | AnimationClip + StreamedClip 采样 | animparse.js、streamedclip.js | 5,312 包、2,703,722 key、99.91% |
| 6 | SMR + Avatar 蒙皮 | skeleton.js | 159/159、6,813 骨骼 |
| 7 | Material 读取 | matparse.js、matscan.js | 未批量验证（3,352 包）见第 3 层 |
| 8 | manifest 定位（LZ4 先行解压） | manifest_parse.js、manifest_tree.mjs | bundle 查找路径已知 |
| 9 | HCA 解码 | hcadec.js、hcafast.js | 64/64、9,258 帧误差 0 |
| 10 | USM 解复用 | usmdemux.js、usmprobe.js、usmsps.js、usmcensus.js | 三族 codec 已定性（见 USM_STREAMKEY_VERDICT.md） |

验证：同一批样本 Kotlin 与 JS 输出逐字节/逐值一致（顶点数、SPS 参数、
帧数、hash 回归）。

### 第 2 层 最小可视（一个角色站上屏幕）

- 场景图最小集：节点变换、相机、光照（方向光+环境项先行）
- 静态 Mesh + ASTC 纹理 + 默认 Lambert shader 上屏（不用原 Shader）
- SMR 蒙皮接 AnimationClip 采样，跑通一个待机动作

验证：角色模型与官方截图并排一致（silhouette/比例/朝向）。

### 第 3 层 Material / Shader（最大未知数）

- Material 3,352 包批量读取验证：shader 引用、纹理槽位、float/color 属性
- Shader 285 个 Unity Shader 模板 → GLSL ES 翻译并逐个编译验证；
  Uma 角色 toon shader 是重点，先行翻译并与官方截图比色
- gfx/Pipeline.kt 的 MaterialBinder 与翻译结果对接

验证：285/285 编译通过；代表性材质截图与官方同场景一致。
风险：Unity ShaderLab 语义（render queue、stencil、变体宏）无现成
翻译器，逐个模板手翻是主要工作量。

### 第 4 层 UI / 粒子 / 文字

- CanvasRenderer 258 包：UI 层级、Sprite、锚点布局规则复刻
- ParticleSystem 431 包：粒子模块参数 → 自研粒子渲染器
- 文字：字体资源定位 + 排版（字号/对齐/描边与原作一致）

验证：标题画面与官方逐像素并排对齐。

### 第 5 层 媒体播放

- 音频：HCA 解码流 → AudioTrack；BGM/SE/语音通道与混音规则对拍
- 视频：USM 解复用 → MediaCodec（H.264/VP9 两族已实测可播）
- MPEG-1（race 族）：系统解码器不支持，需自研 MPEG-1 解码器，
  或先完成 CriMana 包的起始码补插重构（见 USM_STREAMKEY_VERDICT.md）

验证：三族各播一个文件到尾、帧数与 UTF total_frames 一致。

### 第 6 层 玩法数值对拍

- game/ 逻辑先编译通过，再用 meta_plain_20261207.db 与原作实测回归：
  育成判定、回合结算、支援卡效果、RNG 序列
- RaceSystem 仅 56 行，比赛 3D 实况演出（镜头/名次播报/实况字幕）待补全

验证：同种子同输入下输出与原作一致（数值级，不是画面级）。

## 三、顺序（依赖决定）

第 0 层 → 第 1 层（1-4 件）→ 第 2 层 → 第 1 层其余件与第 3 层并行 →
第 4/5 层按需插入 → 第 6 层在可运行后持续对拍。

## 四、明确不做

- 不引 Unity 工程、不套官方 .so（libcri_mana/libil2cpp 只作离线研究对照）
- 不转码纹理（ASTC 直传）、不预解压全部资产（按需读包）
- 不联网分发：离线直读本地包目录

## 修订顺序（大厅垂直切片）

1. 模型上屏：修通真机加载（mesh_cab 样本包进 App 外部目录），静态 Mesh+ASTC
2. 骨架静态站姿：SMR bindpose + Skeleton 世界矩阵，模型摆正确姿势
3. 待机动画：AnimationClip legacy/muscle 曲线求值驱动骨骼（idle 循环）
4. 大厅场景：home 背景包（ui_dl home-part）+ 相机/光照
5. UI 覆盖层：CanvasRenderer 解析 + SpriteRenderer 已有，文字排版随后
6. BGM：HCA（ACB）或 USM 音频落地后接 AudioTrack


---

# 来源：SPEEDUP.md

# 进度加速方案（2026-12-13）

## 一、慢在哪（实测）

| 环节 | 单次耗时 | 说明 |
|---|---|---|
| GitHub Actions 排队 | 1–4 min | 高峰期可达 4 min，无法压缩，只能减少轮次 |
| Actions 编译（APK） | 1.5 min | 每轮必付 |
| 装机 + 读 logcat | 1 min | 需要 shizuku/run-as，人工串行 |
| 手机全量扫描 495 USM | 3–10 min | 读 6 GB，单核；只读头部可降到 10–30 s |

**病根：一次只推一处修复。** Kotlin 编译错误往往十几条，一次只暴露一条，
等于把「1 次编译」拖成「N 次编译」。CriMask 一轮就白烧 5 min。

## 二、加速手段（按收益排序）

1. **JVM 单测替代装机回路**（已落地）
   格式层是纯 Kotlin，可在 CI 里 `gradle testDebugUnitTest` 一次跑完。
   已建 `engine/src/test/kotlin/FormatPortTest.kt` + `.github/workflows/engine-test.yml`。
   收益：原本「编译→装机→logcat→改」≈ 4 min/轮，变成「一次 test 报全量」≈ 1.5 min。

2. **金标准向量由 JS 产出，Kotlin 对齐**
   JS 工具已验证 100%，用它输出期望值写进测试（cri_mask 密钥、StreamedClip 帧、
   b32sha1、UnityFS 节点表）。Kotlin 不一致时测试直接报差异，不用猜。

3. **批量提交，一次看全部错误**
   改动攒成一批再推；Kotlin 编译错误本身会一次报多条（本轮 CriMask 就一次报了 8 条）。

4. **扫描只读头部**
   判定编码/掩码只需前 2 MB（@UTF + 前几十个包）。
   实测：全量 6 GB 扫描 10 min → 读头部 <30 s（脚本 `~/work/verify_audio_light.js`）。

5. **只在渲染相关改动时走 APK 回路**
   纯解析改动绝不装机；渲染/GL 改动才装机。

6. **用 --console=plain + grep 关键行**
   Actions 日志里只抓 `e: file:` / `FAILED` / 断言差异，减少上下文消耗。

## 三、本轮已改动的文件

- `engine/build.gradle.kts`：加 test 源集 + junit4 + `unitTests.isReturnDefaultValues`
- `engine/src/test/kotlin/FormatPortTest.kt`：7 个金标准用例（cri_mask 密钥回归、
  非掩码拒绝、LZ4 字面量、StreamedClip 帧 0、HCA ciph56 恒等表、
  common strings 解析、合成 UnityFS 往返、manifest b32sha1）
- `engine/src/game/Models.kt`：`Log` 在无 android 运行时下静默（JVM 单测可用）
- `.github/workflows/engine-test.yml`：push 到 format/test 路径即自动跑


---

# 来源：SESSION_RETRO.md

# 会话复盘（2026-12-13）

## 一、任务主线与产出

### 1. USM 视频流密钥定性（争议终结）

| 结论 | 证据 |
|---|---|
| 本地 31 个样本逐块普查 41,812 块，块链 31/31 走到文件尾 | `tools/usmcensus.js` |
| 三族编码：H.264 / VP9-IVF / MPEG-1（不是 Sofdec2 原生） | `USM_CODEC_TRUTH.md` + `usmprobe.js` |
| MPEG-1 判定依据：B3 序列头 720x1600/30fps，`mpeg_codec` 枚举 1 | 逐位解析 + NovelVM 头文件 |
| 495 全量（解压后 228,498 块，UNKNOWN=0）：H.264 225 / VP9 62 / MPEG-1 208 | `out/re/all` 普查日志 |
| H.264、VP9 已用独立解码器完整播完 | MP4/WebM + 系统解码器截图 |
| MPEG-1 未播通：I 帧缺 picture/slice 起始码（CriMana 私有封装） | ffmpeg 拒绝 + 逐位解析发散 |

### 2. 音频解密破译（本轮最大进展）

- 从 announce 静音段提取 32 字节周期掩码，奇数位等于 cri_mask 的 `URUC` 字面量。
- 按展开公式反推 **key1=0x608C479F、key2 低 24 位=0x00450D**，再生掩码 32/32 逐字节一致。
- 解码验证：解掩后 ADX RMS 1326、样本数 652800 与头字段精确一致；不解掩 RMS 27420 满幅噪声。
- 495 全量：**ADX 165 个全部同密钥掩码，HCA 150 个全部明文，无音轨 180 个**。
- 引擎落地：`engine/src/format/CriMask.kt`（展开/解掩/从掩码反推密钥并自检）。

### 3. 引擎格式层移植（Kotlin）

已推入 `xf8410/uma-offline`：UnityFS+LZ4、SerializedFile v22、TypedRead+CommonStrings、
Texture2D、Mesh（含 .resS 与压缩网格兜底）、AnimationClip、StreamedClip、Skeleton、
Material、Manifest、HCA 解码、CriMask、MainActivity(GL 入口)、GlMesh、sprite/mesh shader。

### 4. 真机状态

- APK 能装、能跑、不再闪退（修过 `#version` 首行与非加密 shader 失败降级）。
- 3D 模型**仍未加载**：日志停在 `Mesh "(unnamed)": 没有顶点数据`，
  说明 Kotlin TypedRead 与 JS 版在 Mesh 对象上有分歧（JS 侧 413/413 全过）。
  诊断日志（字段名/长度/流数据）已加入，但未取到结果。

## 二、踩过的坑（工程侧）

| 坑 | 代价 |
|---|---|
| 一次只改一处就推 CI | CriMask 一轮 8 条错误被拆成多轮，白烧约 5 分钟/轮 |
| `github_upload_files` 的 prefix 没先确认 | 三次放错目录（`engine/GlMesh.kt` 等），两次删除 |
| 陈述跑在证据前 | 说过 TypedRead 分歧，但当时没有任何 Kotlin 侧日志 |
| 长回复 | ctx-slim 实测 assistant/message 占 64.5%，是当前最大上下文膨胀源 |

## 三、已建立的加速设施

- `.github/workflows/engine-test.yml` + `engine/src/test/kotlin/FormatPortTest.kt`：
  8 个金标准用例（cri_mask 密钥回归、非掩码拒绝、LZ4、StreamedClip、HCA ciph56、
  common strings、合成 UnityFS、manifest b32sha1），一次 test 报全量错误。
- `ci/SPEEDUP.md`：完整加速方案与耗时实测。
- 扫描只读头部：全量 6 GB → 前 2 MB，10 min → 30 s。

## 四、下一步优先级

1. 定位 Kotlin Mesh 读取分歧：把同一对象的 JS 与 Kotlin 键名/长度对照表打出来，一次性修。
2. ADX 解码器移植（HCA 已有，音频链路只差这一半）。
3. MPEG-1 起始码补插（race 208 个文件的可播性）。
4. 大厅垂直切片：静态模型上屏 → 骨架 bindpose → idle 动画 → UI → BGM。


---

# 来源：NIGHT_REPORT.md

# 夜间成果（2026-12-14 00:30–01:10，无需安装）

## 一、音频解密：全部完成并验证

- 495 个 USM 全量导出：**成功 315，失败 180**（180 个是「无 @SFA 音频轨」，非解密失败）。
- ADX（cri_mask 掩码）：**165/165**；HCA（明文）：**150/150**。错误帧 0。
- 产物：`out/audio/<类别>/<文件名>.wav`，报告 `ci/AUDIO_EXPORT.md`。
- 抽样最长的 `mainstory_contents_0001` 195 秒；峰值校验：5 个满幅文件经 ffmpeg 复测
  （`mov_prologue_logo_00_02` mean −25.1 dB / max −0.0 dB）确认为真实瞬态而非噪声。
- 工具：`tools/export_audio.js`（含 ADX/HCA 双分支，HCA 魔数按 `(u32 & 0x7F7F7F7F)==0x48434100` 判定）。

## 二、四类资产：全部抽出，零失败

扫描 packs/full 前 6000 包（文件级零失败）：

| 类别 | 包数 | 对象数 | 成功 | 失败 |
|---|---|---|---|---|
| Material | 818 | 859 | 859 | 0 |
| Shader | 60 | 60 | 60 | 0 |
| ParticleSystem | 103 | 841 | 841 | 0 |
| CanvasRenderer | 59 | 331 | 331 | 0 |

产物：`out/assets4/<类别>/*.json`（2091 个），报告 `ci/ASSET4_SCAN.md`；
工具 `tools/assets4_scan.js`。

**指标更正**（原报告 `_MainTex 0/859` 是统计口径错，`m_TexEnvs` 是 `{Array:[...]}`）：
- 含 `_MainTex` **856/859**、含 `_Color` **419/859**、纹理槽非空 **858/859**
- Top 纹理参数：`_MainTex` 856、`_EmissiveTex` 192、`_MaskColorTex` 167、`_DirtTex` 142、`_EnvMap` 141
- Shader 60 个全部有 `m_ParsedForm`，含 `m_PropInfo/m_SubShaders/m_KeywordNames`；
  `compressedBlob` 与 `platforms` 是 `{Array:[...]}` 包装，需拆包后取值

## 三、MPEG-1 视频：找到可播的关键一步

race 的 I 帧包 = B3 序列头 → intra 量化矩阵(64B) → non-intra 量化矩阵(64B) → slice 数据，
**缺 picture 起始码**；P 帧包本身带 `00 00 01 00`。

在字节 140 处补 `00 00 01 00` + I 帧头（TR=0/type=1/vbv=0xFFFF）后，
FFmpeg 7.0.2 **接受并解出 2 帧 720x1600 30fps**，仅剩 `slice mismatch` 告警。
产物 `out/race_patched.m1v`，结论已并入 `ci/USM_STREAMKEY_VERDICT.md`。
剩余：按 slice_vertical_position 组装整帧。

## 四、渲染侧仍未解决（需要装机验证，等你醒）

- 贴图采样全黑已定位到「贴图上传/格式」而非网格 UV：用已知可用的 Sprite 通道
  画同一张贴图，方块也是黑的。
- 已确认数据侧正常：载荷 118336 字节 = 512×512 ASTC 6x6 无 mip 的精确块数，
  零字节仅 4.9%，块结构规整；字段名是 `image data`（带空格）。
- 下一步（需装机）：查 `glGetError` 与 ASTC 扩展、对比一张纯色 RGBA 贴图上传是否正常。
  相关诊断代码已推入仓库，装一次即可判定。

## 五、无法自主完成的部分

设备安装与 adb 操作需要审批，你睡觉期间无人确认，所以 App 侧验证全部暂停；
子代理会话为只读权限，也跑不了脚本，本轮全部离线工作由主会话完成。


---

# 来源：HANDOFF_SUMMARY.md

# 交接总览（开新对话从这里读）

> 34 个 md / 402 KB。这份是索引 + 一页摘要，15 分钟能接管。

## 一、目标（硬约束）

1. 1:1 复刻赛马娘单机版，**不是网页版**
2. **全自研**：不碰 Unity 工程、不套官方 `.so`
3. 不编造：结论必须有实测数据

## 二、已验证完成度（日服，25,771 包）

| 项 | 结果 |
|---|---|
| UnityFS 容器 | 25,771/25,771 |
| Mesh | 395/395（912,898 顶点） |
| Texture2D | 71/71 导出（ASTC 直出） |
| HCA 音频 | 64/64，9,258 帧误差 0 |
| A2U | 48 motion / 121 label / 90 图集条目 |
| AnimationClip | 5,312 包；StreamedClip 2,703,722 key（99.91%） |
| SMR + Avatar | 159/159（6,813 骨骼） |
| USM 视频 | 495 个：267 H.264 + 228 VP9，**全部明文** |

## 三、未做

- Material 3,352 包批量验证
- Shader 285 模板编译验证
- ParticleSystem 431 包 / CanvasRenderer 258 包
- Kotlin 移植（核心工作量，`engine/` 21 文件 2,526 行未编译）
- USM：VP9 拼 `.ivf`、音频流分析、race 166 个未逐个确认编码

## 四、必须记住的坑（踩过的）

| 坑 | 真相 |
|---|---|
| HCA 要 key | **不要**，`ciph=56` 只是标记，数据明文 |
| 对象表直接读 | `count` 之后每个记录前必须 `align4` |
| `flags & 0x40` 是 atEnd | 是 **`0x80`** |
| `packetSize` 是单帧大小 | 是**累积值**，帧大小 = `nextOff - 4` |
| `no_encrypted` 是加密标记 | **不成立**，10 个不带标记的反而是明文 |
| 高熵 = 加密 | **VP9 熵也是 7.99**，必须看 `DKIF`+`VP90` |
| `manifest.bin` 直接解析 | 必须先用 `extractBlock` 解 LZ4 |
| LCG 流密钥能解 USM | 24 位扫出 3 个候选 key，全 payload 验证全失败 |

## 五、文档索引

| 类别 | 文档 |
|---|---|
| 总入口 | `HANDOFF.md`（目标/现状/待办）、本文件 |
| 格式规范 | `ci/FORMATS.md`、`ci/MESH_BATCH_VERIFY.md`、`ci/TEXTURE2D_EXPORT.md`、`ci/ANIMCLIP_VERIFY.md`、`ci/SKELETON_VERIFY.md` |
| 逆向过程 | `ci/REVERSE.md`（157 KB 主日志）、`ci/A2U.md`、`ci/GL.md` |
| 加解密 | `ci/AB_DECRYPT_SOLVED.md`、`ci/STREAMEDCLIP_RESEARCH.md`、`ci/LOCATE_TABLE_FIX.md` |
| 视频 | `ci/USM_视频解密_交接文档.md`、`ci/USM_CODEC_TRUTH.md`、`ci/USM_VIDEO.md`、`ci/USM_SCAN_ALL.md` |
| 踩坑汇总 | `ci/PITFALLS.md` |
| 工具 | `tools/README.md`、`dsh-plugin/SKILL.md` |
| 已作废 | `ci/USM_ENCRYPTION.md`（四条结论被推翻，仅存档）、`ci/archive/*` |

## 六、环境

- CDN：`prd-storage-game-umamusume.akamaized.net`（日服）
- 国服数据已分离到 `xf8410/uma-cn-archive`
- 本地样本：`/sdcard/umameta/packs/full`（1.5 GB）、`out/re/movie*`
- 工具：`tools/` 75 个（Unity/CRI/赛马娘三类，无服务器绑定）
- 上下文插件：`dsh-plugin/`，更新后跑 `restore.sh`

## 七、下一步优先级

1. Kotlin 移植（`engine/` → 可运行 APK）
2. `usmdemux.js` 加 VP9 分支（拼 `.ivf`）
3. Material 批量 + Shader 编译验证
