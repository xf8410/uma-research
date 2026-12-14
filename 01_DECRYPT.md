# 01_DECRYPT

解密相关全部结论：AssetBundle、USM 视频/音频、剧本文本、动画数组。


---

# 来源：AB_DECRYPT_SOLVED.md

# 赛马娘新版 AssetBundle 加密完全破解（2026-12-13）

> 从 `libil2cpp.so` 逆向出完整算法，实测 3/3 包全部解开。

---

## 一、算法（完整）

### 1.1 静态基础表

```js
const XBASE = [0x53, 0xfb, 0x83, 0xee, 0x99, 0x4c, 0x0f, 0x11, 0xef, 0x96, 0xd4];
// 11 个常量，每个重复 8 次 → 88 字节基础表
// _keyBase[i] = XBASE[i / 8]
```

**⚠️ 注意**：这不是 `skeleton.js` 里那个 `XOR_BASE`（`53 2b 46 31 e4 a7 b9 47 3e 7c fb`），那是**旧版**的。

### 1.2 paramKey 派生

```js
const KEY_XOR = 0xa8;

function paramKeyFrom(manifestKey /* Int64 */) {
  let v = BigInt(manifestKey);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const kb = Buffer.alloc(8);
  for (let i = 0; i < 8; i++) {
    kb[i] = Number(v & 0xffn) ^ KEY_XOR;   // ← 每字节 ^ 0xa8
    v >>= 8n;
  }
  return kb;
}
```

**实测证明**：
```
honor750000:  manifest key = 2739069699651157458
              小端 = d2 3d be 2e 61 21 03 26
              实测 paramKey = 7a 95 16 86 c9 89 ab 8e
              XOR = a8 a8 a8 a8 a8 a8 a8 a8   ← 全 0xa8 ✓

supportcard01: manifest key = 17550797979039684139
              小端 = 2b d6 4d 19 c6 f5 90 f3
              实测 paramKey = 83 7e e5 b1 6e 5d 38 5b
              XOR = a8 a8 a8 a8 a8 a8 a8 a8   ← 同样 ✓
```

### 1.3 构建 88 字节 key

```js
function buildKey88(paramKey) {
  const ks = Buffer.alloc(88);
  for (let i = 0; i < 11; i++)
    for (let j = 0; j < 8; j++)
      ks[i * 8 + j] = XBASE[i] ^ paramKey[j];
  return ks;
}
```

### 1.4 解密

```js
function decryptBundle(data, manifestKey) {
  const ks = buildKey88(paramKeyFrom(manifestKey));
  const out = Buffer.from(data);
  for (let i = 256; i < out.length; i++)
    out[i] ^= ks[(i - 256) % 88];      // ← 从 byte 256 开始，周期 88
  return out;
}
```

**关键**：前 256 字节**不加密**（UnityFS 头 + blocksInfo 都是明文）。

---

## 二、manifest 链路（key 从哪来）

```
① root manifest
   GET Manifest/ZQ/ZQFWDCIVBSFX3CQRW6QLC2SY7BCYN6N5
   → 77B, LZ4帧, block 62B 明文
   → parseSimple → 3 行: Windows / iOS / Android

② platform manifest
   GET Manifest/{androidHash}
   → 778B, LZ4帧 linked blocks
   → 41 个 category

③ category manifest
   GET Manifest/{catHash}
   → 例: uianimation = 191KB → 947,835B
   → parseFull → 5,688 行
   → 每行 { name, deps, group, size, cs, key }

④ key 字段
   RawAsset.key (Int64) ← 就是 paramKey 的来源
```

### manifest 格式（二进制，非 MessagePack）

```
[2B headerSize]
[VLQ rows]
[VLQ ?]
[VLQ ?]
[VLQ sectionCount][sections...]

simple: { name, size, cs(8B) }
full:   { name, deps, ?, group, size, cs(8B), key(8B) }
```

**⚠️ 精度陷阱**：`cs` 和 `key` 都是 8 字节，**必须用 BigInt**，JS Number 只有 53 位。

---

## 三、逆向路径（怎么找到的）

### 3.1 关键函数

```
dump.cs 里：
  // Namespace: Cute.AssetBundle
  public class AssetBundleStream : FileStream
  {
      public Void .ctor(String filename, Int64 key)         RVA=0x4acdae4
      public override Int32 Read(Byte[] buffer, ...)        RVA=0x4acdcb8
      public static Void Convert(Byte[] bytes, Int64 key)   RVA=0x4acdd94
      public Void ..cctor()                                 RVA=0x4acdf88
  }
```

### 3.2 反汇编关键行

**`..ctor`（构建 88 字节 key）：**
```asm
0x04acdc74  ldrb  w13, [x23, x8]     ; paramKey[x8]
0x04acdc78  ldrb  w14, [x12, x8]     ; _key[i+x8]
0x04acdc7c  eor   w13, w13, w14
0x04acdc80  strb  w13, [x12, x8]     ; _key[i+x8] ^= paramKey[x8]
0x04acdc88  cmp   x8, #8             ; 内层 8 次
0x04acdc94  add   x20, x20, #8       ; 每 8 字节
```

**`Read`（解密）：**
```asm
0x04acdd38  ldr   x12, [x20, #0x70]   ; this._key (88 字节数组)
0x04acdd40  ldr   w14, [x12, #0x18]   ; _key.Length
0x04acdd44  sdiv  w13, w9, w14
0x04acdd48  msub  w13, w13, w14, w9   ; w13 = w9 % 88
0x04acdd54  add   x12, x12, w13, sxtw
0x04acdd5c  ldrb  w12, [x12, #0x20]   ; _key[i % 88]
0x04acdd6c  eor   w12, w12, w14       ; key ^ data
0x04acdd70  strb  w12, [x10], #1
```

**`..cctor`（静态基表）：**
```asm
0x04acdfe8  mov   w1, #0xb            ; 11 个元素
0x04acdfec  bl    #0x46e5adc          ; new Array[11]
0x04acdffc  bl    #0x704ece4          ; RuntimeHelpers.InitializeArray
0x04ace00c  str   x19, [x8]           ; 存到静态字段
```

**11 × 8 = 88 字节 ✓**

### 3.3 key 来源追踪

```asm
#### AssetLoader.LoadOne RVA=0xac17f60
0x0ac17fd0  ldr   x21, [x20, #0x28]   ; key = request.key (Int64)
0x0ac17ffc  bl    #0x4acdae4          ; AssetBundleStream..ctor(filename, key)
```

```csharp
public class AssetRequest {
    public Byte kind;      // 0x10
    public Byte state;     // 0x11
    public String hname;   // 0x18
    public String path;    // 0x20
    public Int64 key;      // 0x28   ← 这里！
    public String category;// 0x30
}
```

```csharp
public class RawAsset {
    public String name;              // 0x10
    public String hash;              // 0x18
    public Int32 size;               // 0x20
    public Int32 group;              // 0x24
    public Int32 downloadPriority;   // 0x28
    public Int64 key;                // 0x30   ← 最终来源
}

public class Category {
    public String name;              // 0x10
    public Asset[] assets;           // 0x18
    public Asset[] encryptedAssets;  // 0x20
}
```

---

## 四、验证

### 4.1 单包验证

```
new_honor750000.bin (3260B, 加密)
  → 解密后 raw[256..] 熵: 6.852（从 7.872 降下来）
  → 与旧版 packs/full/YBSD7BGS... 逐字节对比: 差异 1/3260
  → 唯一差异 b[180]: 旧 0x09 (Android) vs 新 0x0d (platform 13)
```

### 4.2 批量验证

```
common           9093B blocks=1 ✓ 能解 17,992B
campaign         2445B blocks=1 ✓ 能解  5,816B
factorresearch   2442B blocks=1 ✓ 能解  5,872B
```

**3/3 全部解开。**

---

## 五、完整资源映射

```
下载了全部 41 个 category 的 manifest：
  总资源: 377,074 条
  每条都有 { name, hash, size, key, category }

映射表：ui_dl/manifests/hash_key_map.json

主要分类：
  _3d_cutt   185,429
  story       58,951
  lipsync     41,014
  sound       34,193
  chara       21,146
  outgame      6,449
  uianimation  5,688
  race         4,948
  home         3,687
  ...
```

---

## 六、工具

| 工具 | 用途 |
|---|---|
| `tools/abdecrypt.js` | **解密器**（paramKeyFrom / buildKey88 / decryptBundle） |
| `tools/manifest_parse.js` | manifest 解析（parseSimple / parseFull，保留 key） |
| `tools/lz4frame.js` | LZ4 帧解码（支持 linked blocks） |
| `ci/fetch_manifests.js` | 下载全部 41 个 category manifest，建 hash→key 映射 |

### 用法

```bash
# 1. 下载全部 manifest（一次）
node ci/fetch_manifests.js
# → ui_dl/manifests/hash_key_map.json

# 2. 解密单个包
node tools/abdecrypt.js <bundle> <manifest_key> [out]

# 3. 代码里用
const D = require('./tools/abdecrypt.js');
const decrypted = D.decryptBundle(encryptedBuffer, manifestKey);
```

---

## 七、和旧版的差异

| 项 | 旧版 | 新版 |
|---|---|---|
| manifest 字段 | 有 `e`（XOR key） | 有 `key`（在 category manifest 里） |
| base 表 | `53 2b 46 31 e4 a7 b9 47 3e 7c fb` | `53 fb 83 ee 99 4c 0f 11 ef 96 d4` |
| 解密起点 | byte 256 | byte 256 |
| 周期 | 88 | 88 |
| **能否混用** | **❌ 不能** | **❌ 不能** |

**同一个逻辑路径，两版 hash 不同、key 不同、base 表不同 —— 完全两套体系。**


---

# 来源：USM_STREAMKEY_VERDICT.md

# USM 流密钥定位结论（2026-12-13 本地全量实测）

> 问题：视频流密钥到底用在了哪里？怕幸存者偏差（只读到未加密部分）。
> 答案：本地 31 个 unique USM 里流密钥出现次数 = 0。不是抽样运气，是逐块链式普查。

## 方法（不用 indexOf 扫标签，改沿 nextOff 链从 @2048 走到 EOF）

- 块链完整性：31/31 文件链恰好走到文件末尾（end == filesize），无截断无错位。
- 包内头：41,812 个数据块（@SFV/@SFA/@ALP）的 data[4..12] 全部为 0，100% 明文。
- codec 签名逐块分类：data+12 起，三族 100% 命中，UNKNOWN = 0 块。

| 族 | 文件 | SFV 块签名 | 证据 |
|---|---|---|---|
| H.264 | 17 | 每块 `00000001`+合法 NAL type | 全流 SPS 可解析，AUD 数 == 块数（title 801/801、contents_0001 4681/4681、announce 408/408） |
| VP9-IVF | 9 | 首块 DKIF+VP90，其余 IVF 记录 | 每块 tsLE@+16 == 块序号（live_1001 383/383、header_0105 476/476），length 字段恒 ≤ 块长 |
| 第三族(mystery) | 5 race + 多个 ALP | 每块 `000001`+索引单元 | 重复结构在密文里不可能出现：`70101470` 一字不差重复 6 次、索引字节 01..06 递增、SFV/ALP 双块头部前 76B 几乎一致 |

第三族未定性：非 H.264（NAL 头非法）、非 VP9。疑 HEVC 或 Sofdec2 原生，
VIDEO_HDRINFO 的 mpeg_codec 枚举未解（UTF 列类型未破）。但与加密无关。

## 流密钥在 CRI 标准里用在哪（理论层，本游戏未触发）

- 文件内没有 key 字段：CRID/@UTF/块头（nextOff/channel/type/size/frameNo/packetSize）都不存 key。
- 密钥由播放端通过 CriMana API 注入，Mana 流层对喂给解码器的 stream 数据逐字节
  LCG XOR（乘数 0x343FD、增量 0x269EC3、每字节推进、取 (state>>16)&0xFF）。
- 本游戏分发版本该层关闭：内部文件名 `_no_encrypted`（music/live 的源文件分别是
  `.264_med` 与 `.ivf`，race 源是 `.avi`）。`cri_auth`（256B 随机）实测与 USM 无关
  （506 个种子/掩码组合 0 命中，见 USM_CODEC_TRUTH.md）。

## 幸存者偏差的真实来源（已排除）

1. 旧 probe 首块命中即停：race 文件被标 H.264，掩盖第三族存在。
2. 旧 findLcgKey 偏移口径错误：以 at+12 为 payload 且期望 +16 是 startcode，
   实际 codec 在 data+12（at+32）。其 24 位扫描失败证明不了任何事。
3. 对齐重扫（race blk1，按 data+12 起算、8 字节约束）：16,777,216 个 key，0 命中；
   且重复单元结构在 LCG XOR 下不可能保留——与 key 位数无关的证伪。

## 未闭环（不编造）

- 495 全量未下到本地（仅 31 个 unique，7 类别）。HANDOFF_SUMMARY 的
  「267 H.264 + 228 VP9」二分与第三族冲突，下完 495 后用 tools/usmcensus.js 复测。
- 未覆盖类别：gacha 56、heroes、tutorial 等本地无样本。

工具：tools/usmcensus.js（链式逐块分类）、~/work/verify2.js（VP9 ts/LCG/SPS 复核）。

## 播放认证（2026-12-13）

方法：原始字节零变换重封装为标准容器，交给系统解码器播。
- H.264（title_movie_02）：AnnexB -> MP4(avcC)，浏览器/MediaCodec 播完 801 帧
  （0:21，720x1600，标题 logo 动画画面正常）。零解密变换 => 明文认证通过。
- VP9（mov_live_1001）：USM 包重组 IVF，384 帧记录逐个解析恰好到文件尾、
  时间戳 0..383 连续 => 结构认证通过；WebM 手搓封装未播通（封装器问题），
  待用 ffprobe/VLC 或修正 WebM 后补解码认证。
- 第三族（race/ALP）：codec 未定性，无法播放认证，这是剩余缺口。

产物：out/title_test.mp4、out/live1001.ivf、out/live1001.webm；
脚本 ~/work/mkmp4.js、mkivf.js、mkwebm.js。

## 第三族定性（2026-12-13，VIDEO_HDRINFO 行数据破译）

UTF 行布局（以 AUDIO_HDRINFO 标定：audio_codec=u8 值 4=HCA、sampling_rate u32):
VIDEO_HDRINFO 行 = [8B 常量伪列][width..disp_h 各 u32][scrn_w u32=0]
  [dcprec u8][codec u8][alpha 区][total_frames/fpsn/fpsd 各 u16 高半字]...

codec 字节（行+37）在本地 31 文件、全部 VIDEO_HDRINFO 表上与普查三族一一对应：
- 5 = H.264（17 文件 SFV）
- 9 = VP9（9 文件 SFV，行+36 dcprec=0）
- 1 = 第三族（5 个 race 文件 SFV+ALP、带透明通道文件的 ALP；
  dcprec=11 与 H.264 相同那一组）

第三族排除其他标准编码：
- 非 HEVC：NAL 头 byte2 算出的 layer_id 为 31/36，非法。
- 非 H.264：每 P 帧出现 type0 未定义 NAL + type1..6 递增单元，不合规范。
- 非 VP9/AV1：无 DKIF、帧标记非法。
- 码流结构：IDR 帧头带 04/08/10/1c 量化表样字节，P 帧为索引瓦片单元
  （01..06 + 恒定尾 70101470），源文件为 .avi。

结论：第三族 = Sofdec2 原生编码（CRI 自有编解码器，USM 是其容器）。
枚举名 1 的官方释义本地无据（libil2cpp 无字符串、vgmstream 只处理音频），
此定性靠码流结构排除法；播放认证需要 Sofdec2 解码器（ffmpeg 无），是剩余缺口。

工具盘点（回答"自研工具都在哪"）：
- /sdcard/umameta/tools/  137 项（125 个 js/mjs）主力工具箱
- /sdcard/umameta/engine/  Kotlin 引擎 16 个 .kt + gradle
- /sdcard/umameta/ci/      26 个 md + 74 个 py/mjs/yml 脚本与 workflow
- /sdcard/umameta/ref/     vgmstream cri_keys.c / crid.c 参考源码
- /sdcard/umameta/dsh-plugin/  上下文插件
- ~/work/                  本轮脚本 mkmp4/mkivf/mkwebm/utf*/codecbyte

## 更正：第三族 = MPEG-1（2026-12-13 晚，NovelVM 头文件 + 序列头实测）

上一节的 Sofdec2 原生定性作废。mpeg_codec 枚举（行+37）经 ScummVM 系
NovelVM 的 usm_decoder.h 确认：1=MPEG1，5=H264，9=VP9（该文件注明
实现自 FFmpeg libavformat/usmdec.c，VP9 以 Persona 5 Royal 实样验证）。

race/ALP 码流即 MPEG-1 基本流：startcode 序列 B3 后逐位读出
width=720 height=1600 aspect=1 fpsCode=5(30fps) bitrate18=262143
loadIntraQ=1，后接量化矩阵（4,4,8,4,4,8,8,8...）；P 帧单元即
picture(00)+slice(01..06) startcode。与 UTF 表 dims/fps 完全一致。
MPEG-1 可用 ffmpeg 解码（本机无 ffmpeg，播放认证待补）。

朋友的流密钥来源亦确认：部分游戏（Persona 5 Royal）USM 数据块确有
CRI 掩码加密——64 位标题密钥（key1/key2）按固定 add/xor 序列展开为
32 字节 XOR 表（见 ref/cri_mask.h/.cpp，源自 NovelVM），仅掩码
@SFV/@SFA 数据块 0x40 之后区域，metadata 块不动，key 不在文件内。
与旧文档的 LCG 逐字节算法不是一回事，LCG 说法无实样支撑。本游戏
数据块 0x40 后区域为可解析明文码流（MPEG1/H264/VP9 全流验证），
两种方案下结论一致：未加密。

## 播放认证进展（2026-12-13 晚，ffmpeg 7.0.2 经 Shizuku /data/local/tmp/ff61）

- H.264：title_movie_02 + announce_0030478 均 MP4 封装后浏览器播完
  （21s/13.6s，画面正常）。注意：AnnexB 直拼喂 ffmpeg 会 MB 报错——
  USM 码流无仿真预防字节（00 00 00 在 slice 内出现上万次），必须按
  USM 包边界长度喂解码器（MP4/MediaCodec 方式），扫描起始码会切错。
- VP9：live1001 的 IVF 由 ff61 remux 为 WebM 后浏览器播完（12.8s，
  1920x1080）。ffmpeg 自身 VP9 解码路径拒绝 superframe 包提交，
  是封装层问题，不是码流问题。
- MPEG-1：仍未播通。FFmpeg usm demuxer 与 mpeg1video 解码器均拒绝
  Uma 包（I 帧包在序列头+量化矩阵之后缺少 picture/slice 起始码，
  P 帧包有起始码）；量化矩阵逐位解析在第 52 项后发散，疑 CriMana
  私有截短表。需下一步做起始码补插研究。
- 音频：announce 的 @SFA 已抽出（out/announce_sfa.raw），待用团队
  hcadec.js 验证 HCA 帧同步与解码。

## 495 全量普查结果（2026-12-13，out/re/all 解压后链式逐块）

228,498 个 SFV 块，UNKNOWN = 0。按文件计（不含 APK 内 title 样本）：

| 编码 | 文件数 | 分布 |
|---|---|---|
| H.264 (mpeg_codec=5) | 225 | announce 8、gacha 56、heroes 2、mainstory 3、race 2、prologue 30、storyevent 118、tutorial 2、singlemode 等 4 |
| VP9 (9) | 62 | live 52、mainstory 10 |
| MPEG-1 (1) | 208 | race 208（另有 2 个 race 为 H.264） |

带 ALP 透明轨的 248 个文件，ALP 轨全部是 MPEG-1（包括 SFV 为
H.264 的 prologue/storyevent 文件）。旧文档「267 H.264 + 228 VP9」
二分法不成立，已被全量数据取代。

## 音频掩码新发现（announce，待最终确认）

announce 的 @SFA 数据包在载荷偏移 +320 (0x140) 起出现严格的
32 字节周期重复（静音段可整段提取候选掩码表
60557352f9559e43...，跨包共享同一掩码），与 NovelVM cri_mask.h
记录的 maskAudioChunk 偏移 0x140、32 字节静态 XOR 表完全吻合。
但用该掩码解开后按标准 ADX 头合成的文件被 ffmpeg 拒绝
（error parsing ADX header），且解开数据里找不到 ADX 同步字 ——
掩码来源（CriMana 音频掩码）与 ADX 帧头剥离方式仍待确证；
视频轨同法位置无此周期（P 包在 +332 立即破坏周期），与视频
明文的播放验证一致。音频 codec=UTF audio_codec 字段逐文件不同
（announce=2 ADX、race=4 HCA），两条路径都要处理。

## 音频解密破译（2026-12-13，cri_mask 密钥恢复）

announce 的 @SFA 包在载荷偏移 +320 (0x140) 起出现 32 字节周期重复，
与 NovelVM 记录的 maskAudioChunk 偏移/静态 XOR 表完全吻合。
从静音段提取候选掩码
`60557352f9559e43 2c558c52 6055a743 e755bb52 2b556d43 5c55aa52 3a553b43`：
奇数位精确等于 cri_mask 的 "URUC" 字面量；偶数位按展开公式反推
密钥 key1=0x608C479F、key2 低 24 位=0x00450D（key2 高字节不影响掩码表），
再生掩码与候选逐字节一致（32/32）。

解码验证（announce，ADX）：解掩后按标准 ADX 解码 RMS=1326、无削波、
样本数 652800 与 ADX 头字段精确一致；不解掩 RMS=27420 满幅噪声。

495 全量音频普查：
- ADX 音轨 165 个：全部 cri_mask 掩码（108 个静音段签名命中同密钥；
  其余逐个解掩 decode RMS 正常，不解掩为噪声）
- HCA 音轨 150 个：全部明文（同步字裸露；抽测 race 全 955 帧
  不解掩 0 错误、解掩全灭）
- 无音轨 180 个

规律：ADX 音频掩码、HCA 音频与全部视频轨明文。
引擎实现：engine/src/format/CriMask.kt（init/音频解掩/视频 CFB 解掩/
从掩码反推密钥并自检），Uma 密钥常量已内置走查。

## MPEG-1 起始码补插（2026-12-14 进展）

race 的 I 帧包结构：B3 序列头 → intra 量化矩阵(64B) → non-intra 量化矩阵(64B)
→ 直接接 slice 数据，缺 picture 起始码（P 帧包本身带 `00 00 01 00`）。

在字节 140（矩阵之后）插入 `00 00 01 00` + I 帧头（TR=0, type=1, vbv=0xFFFF）
后，FFmpeg 7.0.2 **接受**该流并解出 2 帧 720x1600 30fps，仍有
`slice mismatch / MVs not available` 告警，说明方向正确，剩余问题在
picture 头字段或「一包=若干 slice 带而非整帧」的分帧方式。

验证产物：out/race_patched.m1v（前 40 包）。下一步：按 slice_vertical_position
组装整帧，并核对 picture 头字段是否需从包内其它位置取值。


---

# 来源：DECRYPT_ROUND2.md

# 第二轮解密（2026-12-14 02:00–03:00）

## 一、动画 muscle 数据：原始数组已全导出

- 800 个含 clip 的包 → **806 个 clip**，41.5MB，读取失败 0。
- 覆盖：StreamedClip 715、DenseClip 376、ConstantClip 578。
- 每个 JSON 含 `streamed.words`（原始 u32）、`dense.samples`、`constant.values`、
  `indexArray`、`delta`（Start/Stop 对）、`referencePose`。
- 实测样本 `anm_set_type00_012_02_01_c04_D`：IndexArray 200 项（前段多为 -1，
  表示该曲线不走 valueArray）、Delta 420 对、StreamedClip 136 曲线 5840 字。
- **未解**：Unity 的 muscle 重建语义未公开（indexArray + delta.Start/Stop +
  referencePose 如何合成骨骼局部量），先保原始数据，重建算法需另行验证。
  这是「数据已拿到、语义未定」，不是数据缺失。

## 二、ACB/AWB 音频容器：解密路径打通

- `sound_sample.awb`：AFS2 @0、ver=2、numFiles=1、align=0x20、subkey=0x5c63；
  内嵌 HCA v2.0 单声道 24kHz、ciph=56、crc ok。
- 解码结果：0.13 秒 / 3 帧 / RMS 2681 / 峰值 12863，正常音频；
  errFrames=2 是样本本身只有 3 帧导致尾部不完整，非解密失败。
- `tools/hcadec.js` 的 `--info/--out` 双路可用，ACB/AWB 与 USM 内 HCA 共用同一解码器。

## 三、材质↔贴图 pathID：跨包不可直连（重要结论）

跑了 3352 个含 Material 的包：材质 3516、贴图 3659、失败 0。
**但按 `_MainTex` 的 pathID 能对上的只有 11 个**。

原因：Unity 的 PPtr pathID 只在本 bundle 内唯一，贴图通常在另一个 bundle，
跨包解析必须走 AssetBundle 的 m_PreloadTable / 依赖表。

可行替代：**名称前缀匹配**——材质名 `mtl_bdy0013_00_*` 与贴图名
`tex_bdy0013_00_00_*` 共享角色/部件前缀，可据此在 `tex-index.json` 里定位。
引擎侧应按此实现，而不是直连 pathID。

## 四、产物

| 内容 | 路径 | 规模 |
|---|---|---|
| 动画原始数组 | `out/anims/*.json` | 806 个，41.5MB |
| 材质贴图映射表 | `out/full/mat-tex-map.json` | 3516 材质 / 3659 贴图 |
| 前一轮全量索引 | `out/full/index.jsonl` | 25,771 行 |
| 贴图 | `out/full/tex/` | 13,063 张，2.2GB |
| 骨架 | `out/skins/` | 119 份，4.7MB |
| Shader 结构 | `out/shaders/` | 744 份，3.0MB |

工具新增：`tools/anim_export.js`、`tools/mat_tex_map.js`。

## 五、MPEG-1 整组组装（race 1001）

结构摸清：659 个 @SFV 包里 **54 个 I 帧**（以 B3 序列头 + 两张量化矩阵开头）
与 **605 个 P/B 帧**（自带 `00 00 01 00`）。总帧数字段 = 659，与包数一致。

组装方法：对每个 I 帧包，在量化矩阵之后插入 `00 00 01 00` + I 帧头
（TR=0 / type=1 / vbv=0xFFFF）；P/B 帧原样拼接；每包先剥 `pad` 字节。

结果：
- 完整成流 10,253,109 字节，FFmpeg 7.0.2 解出 **600 帧 / 20.00 秒 / 720x1600 / 30fps**。
- 缺 59 帧 ≈ 54 个 I 帧 + 5，且每个 I 帧都报
  `concealing ... in I frame` / `corrupt decoded frame`。
- 变体实验：去掉后续重复 B3 序列头（仅保留首帧序列头）仍为 600 帧，
  说明不是序列头重复导致，而是 **I 帧 picture 头字段仍未对齐**。
- 已产出可播 MP4：`out/race_group.mp4`（600 帧，转 H.264）。

剩余问题精确定位为：I 帧的 picture header 里除了 TR/type/vbv_delay，
可能还依赖包内其它位置的值（如 vbv 或 full_pel_backward_vector），
或者 I 帧的切片带需要按上一条 picture 的 slice 顺序接续。下一步做
「I 帧包内起始码分布 + 首帧解码像素与官方截图比对」即可收敛。


---

# 来源：STORY_DECRYPT.md

# 剧本数据解密（2026-12-14）

## 一、文本正文：全量

`master_jp.mdb` 是**明文 SQLite**（46MB，头 `SQLite format 3`），644 张表。
Node 24 自带 `node:sqlite` 直接可读，不需要任何解密。

`text_data(id, category, "index", text)`：**99,637 行 / 392 个类别 / 2,047,366 字**。
最大类别：181 → 19,989 行；67 → 8,860；28 → 3,432；29 → 3,406；32 → 2,809。

导出：
- `out/story/text_data.jsonl`（全量）
- `out/story/by_category/<category>.jsonl`（392 个按类拆分）
- `out/story/story_tables.json`（37 张剧情表的结构 + 行数 + 样例）

样例（category 1，系统文本）：`ただいまメンテナンス中です\n完了までしばらくお待ちください…`

## 二、剧情结构表：37 张

| 表 | 行数 |
|---|---|
| single_mode_story_data | 20,857 |
| chara_story_data | 952 |
| single_mode_story_condition_set | 488 |
| main_story_race_chara_data | 460 |
| main_story_data | 169 |
| main_story_race_data | 40 |
| main_story_race_bonus | 29 |
| campaign_story_data | 16 |

`single_mode_story_data` 里 distinct story_id = **16,916**。
字段含 story_id / short_story_id / card_id / card_chara_id / support_card_id 等，
可直接把「文本 ↔ 角色 ↔ 卡」对上。

## 三、演出时间线：本地这层已解完

`story/data/XX/...` 下资产命名分布：
- `storytimeline_*` 22,084 个 + `storytimeline_*_resources` 22,119 个（主脚本）
- `ast_ruby_*` 9,017（注音）、`ast_dot_*` 808（强调点）、`ast_font_*` 101（字体）、
  `ast_comment_*` 11、`ast_param_change_effect_*` 3

这些是 MonoBehaviour(classID 114)。抽样 120 包：**23,209 个对象全部可读**，
1,891 个直接带文本类字段（Text/Cue/CharaId 等）。

全量导出（本地已有部分）：886 个剧本包、**187,297 个时间线对象**、
**15,038 个带文本**、886 份 JSON、17.4MB → `out/story/timeline/`。

## 四、必须说清的覆盖度

| 项 | 数量 |
|---|---|
| manifest 总条目 | 334,117 |
| 本地已有包 | 25,771（7.7%） |
| manifest 中 story/data 条目 | 54,143 |
| 本地已有 story/data 包 | **886（1.6%）** |

即：**剧本文本 100% 拿到**（它在 master.mdb 里，不依赖资源包）；
**演出脚本只覆盖本地的 886 个包**，其余 53,257 个没下载，属于「没拿到」而非「解不开」。

## 五、工具

`tools/story_export.js`（文本 + 37 张表）、`tools/story_timeline.js`（演出时间线）。


---

# 来源：AUDIO_EXPORT.md

# USM 音频导出报告

- 生成 2026-12-13T16:53:42.510Z
- 扫描 USM 495 / 总计 495
- 成功 315，失败 180，其中无音频轨/未知签名 180

| 编码 | 成功 | 失败 |
|---|---|---|
| ADX（cri_mask 掩码） | 165 | 0 |
| HCA（明文） | 150 | 0 |

## 抽样（时长最长 5 个）

| 文件 | 编码 | 声道 | 采样率 | 时长s | 峰值 | RMS | 错误帧 |
|---|---|---|---|---|---|---|---|
| movie/m/mainstory/contents/mainstory_contents_0001.usm | ADX | 2 | 48000 | 195.04 | 25125 | 3421 | 0 |
| movie/m/tutorial/tutorial_movie_02.usm | ADX | 2 | 48000 | 108.67 | 12468 | 3933 | 0 |
| movie/m/tutorial/tutorial_movie_01.usm | ADX | 2 | 48000 | 104.79 | 13022 | 3391 | 0 |
| movie/m/mainstory/contents/mainstory_contents_0002.usm | ADX | 2 | 48000 | 90.00 | 16530 | 4098 | 0 |
| movie/m/mainstory/contents/mainstory_contents_2001.usm | ADX | 2 | 48000 | 76.00 | 17177 | 2161 | 0 |

## 满幅噪声判断

峰值 ≥ 32000 的 5 / 315，需抽查

| 文件 | 编码 | 峰值 |
|---|---|---|
| movie/m/singlemode/mov_prologue_logo_00_02.usm | ADX | 32701 |
| movie/m/storyevent/mov_storyevent_logo_16_01.usm | ADX | 32381 |
| movie/m/storyevent/mov_storyevent_logo_19_01.usm | ADX | 32768 |
| movie/m/storyevent/mov_storyevent_logo_21_01.usm | ADX | 32768 |
| movie/m/storyevent/mov_storyevent_logo_25_01.usm | ADX | 32767 |

## 失败清单（180）

| 文件 | 原因 |
|---|---|
| movie/m/gacha/10001/gacha_10001_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/10002/gacha_10002_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20001/gacha_20001_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20002/gacha_20002_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20003/gacha_20003_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20004/gacha_20004_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20005/gacha_20005_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20006/gacha_20006_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20007/gacha_20007_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20008/gacha_20008_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20009/gacha_20009_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20010/gacha_20010_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20011/gacha_20011_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20012/gacha_20012_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20013/gacha_20013_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20014/gacha_20014_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20015/gacha_20015_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20016/gacha_20016_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20017/gacha_20017_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20018/gacha_20018_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20019/gacha_20019_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20020/gacha_20020_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20021/gacha_20021_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20022/gacha_20022_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20023/gacha_20023_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20024/gacha_20024_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20025/gacha_20025_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20026/gacha_20026_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20027/gacha_20027_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20028/gacha_20028_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20029/gacha_20029_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20030/gacha_20030_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20031/gacha_20031_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20032/gacha_20032_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20033/gacha_20033_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/20034/gacha_20034_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30478/gacha_30478_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30479/gacha_30479_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30480/gacha_30480_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30482/gacha_30482_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30483/gacha_30483_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30484/gacha_30484_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30485/gacha_30485_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30486/gacha_30486_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30487/gacha_30487_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30488/gacha_30488_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/30490/gacha_30490_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50224/gacha_50224_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50225/gacha_50225_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50249/gacha_50249_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50250/gacha_50250_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50251/gacha_50251_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50252/gacha_50252_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50253/gacha_50253_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50254/gacha_50254_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/gacha/50255/gacha_50255_1.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1001/mov_live_1001.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1004/mov_live_1004.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1005/mov_live_1005.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1006/mov_live_1006.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1007/mov_live_1007.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1008/mov_live_1008.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1009/mov_live_1009.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1010/mov_live_1010.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1012/mov_live_1012.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1025/mov_live_1025.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1026/mov_live_1026.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1027/mov_live_1027.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1028/mov_live_1028.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1029/mov_live_1029.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1030/mov_live_1030.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1031/mov_live_1031.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1032/mov_live_1032.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1033/mov_live_1033.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1034/mov_live_1034.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1035/mov_live_1035.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1036/mov_live_1036.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1037/mov_live_1037.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1048/mov_live_1048.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1050/mov_live_1050.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1051/mov_live_1051.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1053/mov_live_1053.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1054/mov_live_1054.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1058/mov_live_1058.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1059/mov_live_1059.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1060/mov_live_1060.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1081/mov_live_1081.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1082/mov_live_1082.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1083/mov_live_1083.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1084/mov_live_1084.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1088/mov_live_1088.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1089/mov_live_1089.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1092/mov_live_1092.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1093/mov_live_1093.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1094/mov_live_1094.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1126/mov_live_1126.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1150/mov_live_1150.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1151/mov_live_1151.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1154/mov_live_1154.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1155/mov_live_1155.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1156/mov_live_1156.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1157/mov_live_1157.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1175/mov_live_1175.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1176/mov_live_1176.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1177/mov_live_1177.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1181/mov_live_1181.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1193/mov_live_1193.usm | 未知载荷签名 (无 @SFA) |
| movie/m/live/1195/mov_live_1195.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0101.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0102.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0103.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0104.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0105.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0106.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0107.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0201.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0202.usm | 未知载荷签名 (无 @SFA) |
| movie/m/mainstory/mainstory_header_0203.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_17203_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_17203_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9041_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9041_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9042_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9042_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9043_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9043_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9044_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9044_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9045_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9045_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9051_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9051_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9052_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9052_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9053_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9053_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9054_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9054_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9055_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9055_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9061_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9061_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9062_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9062_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9063_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9063_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9064_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9064_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9065_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9065_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9081_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9081_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9082_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9082_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9083_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9083_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9085_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9085_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9091_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9091_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9092_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9092_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9093_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9093_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9094_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9094_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9095_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9095_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9101_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9101_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9102_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9102_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9103_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9103_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9104_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9104_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9105_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9105_00_11.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9106_00_01.usm | 未知载荷签名 (无 @SFA) |
| movie/m/race/racetitle/mov_race_rt_9106_00_11.usm | 未知载荷签名 (无 @SFA) |
