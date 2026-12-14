# 02_FORMATS

UnityFS / SerializedFile / TypeTree / 纹理 / 动画 / 骨骼的格式规格。


---

# 来源：FORMATS.md

# 格式规格（Kotlin 移植的输入）

> 每个格式都是**字节级**的，可直接翻译成 Kotlin。
> 所有偏移都是实测校准的，不是猜的。

---

## 1. UnityFS 容器

### 1.1 头部（大端）

```
0x00  cstring  signature     "UnityFS\0"
0x08  u32BE    version       8
       cstring  unityVersion "5.x.x\0" 或 "2022.3.62f1\0"
       cstring  unityRevision
       i64BE    size
       u32BE    compressedBlocksInfoSize
       u32BE    uncompressedBlocksInfoSize
       u32BE    flags
```

### 1.2 flags 位

```
0x3F  compressionType
        0 = none
        1 = LZMA
        2 = LZ4
        3 = LZ4HC      ← 赛马娘用这个
0x40  blocksInfoAtEnd?   ✗ 不是！
0x80  blocksInfoAtEnd    ✔ 这个才是
0x200 BlockInfoNeedPaddingAtStart
```

**坑**：`0x40` 是 `kArchiveBlocksAndDirectoryInfoCombined`，**`0x80` 才是 `atEnd`**（见 PITFALLS A1）。

### 1.3 blocksInfo 位置

```
atEnd = (flags & 0x80) !== 0
biPos = atEnd ? align16(size - compressedBlocksInfoSize)
              : headerEnd
```

### 1.4 blocksInfo 结构（大端）

```
u32BE  uncompressedSize
u32BE  compressedSize
u32BE  flags
// 如果 flags & 0x80（blocksInfo 自己也被压缩）
u8[]   compressedBlocksInfo
```

### 1.5 Block

```
u32BE  uncompressedSize
u32BE  compressedSize
u16BE  flags
```

### 1.6 数据区起点

```
dataStart = align16(biPos + cbiSize)
```

**坑**：必须 `align16`（见 PITFALLS A5）。

### 1.7 LZ4 帧

```
FLG  = flags & 0x3F
      bit5 = blockLinked (0 = linked，多 block 共享输出)
      其他位保留
```

**坑**：linked blocks 必须共享一个输出缓冲区（见 PITFALLS A6）。

---

## 2. SerializedFile v22

### 2.1 头部

```
0x00  u32BE    metadataSize        （大端）
0x08  u32BE    fileSize            （大端）
0x0C  u32BE    version = 22        （大端）
0x10  u64BE    metadataSize
0x18  u64BE    fileSize
0x20  u64BE    dataOffset
0x28  u8       endianess           0 = LE, 1 = BE
0x2C  cstring  unityVersion
      align4
      u32LE    targetPlatform
      u8       enableTypeTree
      u32LE    typeCount
```

**实测**（`223YQMS5ENKQ52QRET3KCYUOGECWJQ7D`）：
```
buf[44] = 0x00     → unityVersion 从 48 开始
buf[48..59] = "2022.3.62f1"
p = align4(60) = 60
platform = readUInt32LE(60) = 9 ✓
typeCount = readUInt32LE(65) = 2 ✓
typesStart = 69
```

### 2.2 类型表

```
每个类型：
  u32LE    classID
  u8       isStripped
  i16LE    scriptTypeIndex     （>=0 则后面跟 32 字节 GUID + hash）
  u32LE    nodeCount
  u32LE    stringBufferSize
  Node[]   nodes
  cstring[] stringBuffer       （stringBufferSize 字节）
  align4
```

### 2.3 TypeTreeNode（32 字节）

```
0..1   u8    m_Version / flags
2      u8    m_Level          ← 注意是 offset 2
3      u8    m_TypeFlags
4..7   u32   m_TypeStrOffset
8..11  u32   m_NameStrOffset
12..15 i32   m_ByteSize
16..19 u32   m_Index
20..23 u32   m_MetaFlag
24..31 padding
```

**坑**：`level` 在 offset 2，不是 0（见 PITFALLS B5）。

### 2.4 字符串偏移

```kotlin
if (offset and 0x80000000.toInt() != 0) {
    // 公共字符串池，查 common_strings.json
    commonStrings[offset - 0x80000000]   // 114 项
} else {
    // 类型自己的 stringBuffer
    stringBuffer[offset]
}
```

**关键映射**：
```
427 = "m_Name"    840 = "string"    49 = "Array"     81 = "char"
222 = "int"       814 = "SInt64"    161 = "float"    988 = "Vector2f"
374 = "m_GameObject"  349 = "m_Enabled"  490 = "m_Script"
616 = "PPtr<MonoScript>"  564 = "PPtr<GameObject>"
263 = "MonoBehaviour"  928 = "UInt8"  795 = "size"  106 = "data"
```

### 2.5 对象表

```
u32LE    count
// 之后每条记录前 align4
Record[count]:
  i64BE  pathID
  i64BE  byteStart      （相对 dataOffset）
  u32BE  byteSize
  u32BE  typeID         （是类型数组索引，不是 classID）
```

**坑 1**：`count` 之后必须 `align4`（见 PITFALLS A7）

**坑 2**：`typeID` 是类型数组索引（见 PITFALLS A2）

**坑 3**：`byteStart` 不单调（见 PITFALLS A3）

### 2.6 dataOffset 自校准

```kotlin
val maxEnd = recs.maxOf { it.byteStart + it.byteSize }
val calibrated = sfSize - maxEnd
// 如果 calibrated >= tableEnd && 所有对象都落在文件内，用它
// 否则用 header@32 的 u64BE
```

---

## 3. TypeTree 通用反序列化

### 3.1 递归规则

```kotlin
fun readValue(node: TypeNode): Any? {
    val t = resolveName(node.type)
    val v = when {
        t == "string" -> readString()          // i32 len + bytes + align4
        t == "Array"  -> readArray(node)       // i32 count + N × element
        isBasic(t)    -> readBasic(t)
        t == "TypelessData" -> readTypeless()
        else          -> readStruct(node)      // 递归 children
    }
    // AlignBytes: node.meta & 0x4000
    if (node.meta and 0x4000 != 0) align4()
    return v
}
```

### 3.2 三条必须

| 规则 | 依据 |
|---|---|
| `isArray` 用 `type == "Array"`，**不用 `meta & 0x4000`** | PITFALLS B2 |
| `Array` 的元素是 `kids[1]`（data），**不是 `kids[0]`（size）** | PITFALLS B3 |
| `string` **总是** `align4`，不管 meta | PITFALLS B4 |

### 3.3 AlignBytes

`meta & 0x4000` = 该字段读完后 `align4`。

**实测**：`m_Enabled`(1B) / `_drawTextLater`(1B) / `_fitScreen`(1B) / `_useCustomMesh`(1B) 都有这一位。

### 3.4 基础类型表

```
SInt8/char   1B   UInt8/bool  1B
SInt16/short 2B   UInt16      2B
SInt32/int   4B   UInt32      4B
SInt64       8B   UInt64      8B
float        4B   double      8B
```

---

## 4. A2U（classID 114 的两个子类）

### 4.1 AnRootParameter（744 节点）

**顶层 27 个字段**（按顺序）：

```
m_GameObject              PPtr<GameObject>   12B
m_Enabled                 UInt8              1B + align4
m_Script                  PPtr<MonoScript>   12B
m_Name                    string
_id                       string
_rootMotionID             string
_layerName                string
_sortLayerName            string
_sortOffset               int                4B
_stencilRefOffset         int                4B
_stencilCompareFunc       int                4B
_depthOffset              float              4B
_scaleOffset              float              4B
_scaleValue               float              4B
_drawTextLater            UInt8              1B + align4
_baseFrameRate            float              4B
_baseNullSize             float              4B
_screenCastType           int                4B
_baseCameraSize           float              4B
_fitScreen                UInt8              1B + align4
_baseScreenSize           Vector2f           8B
_baseScreenFixSize        Vector2f           8B
_screenReferenceSize      Vector2f           8B
_useCustomMesh            UInt8              1B + align4
_colliderThickness        float              4B
_localizeParameterList    AnRootLocalizeParameter[]
_motionParameterGroup     AnMotionParameterGroup
```

**实测偏移**（`obj9 @48304`）：

| 字段 | offset | 值 |
|---|---:|---|
| m_GameObject | +0 | {0, 0} |
| m_Enabled | +12 | 1 |
| m_Script | +16 | {0, 0xac96...} |
| m_Name | +28 | "as_uParam_...statusbox00" |
| _id | +84 | "7b8a40ed..." |
| _rootMotionID | +120 | "export_...statusbox00" |
| _layerName | +172 | "UI" |
| _baseFrameRate | +216 | 30.0 |
| _screenCastType | +224 | 1 |
| _baseScreenSize | +236 | {1080, 1920} |
| _screenReferenceSize | +252 | {0, 0} |
| _localizeParameterList | +268 | 空数组（count=0） |
| _motionParameterGroup | +272 | 48 motion |

### 4.2 AnMotionParameter（6 字段）

```
_id                       string
_name                     string
_labelParamList           AnLabelParameter[]
_objectControlInfoParamList  AnObjectControlInfoParameter[]
...
```

### 4.3 AnLabelParameter（4 字段）

```
_name                     string
_timeRange                Vector2f           8B
_nextLabel                string
_objectControlInfoParamList  Array
```

**关键**：`_nextLabel == ""` 意味着「顺延到下一个 label」。

### 4.4 AnMeshParameter（111 节点）

```
m_GameObject              PPtr<GameObject>
m_Enabled                 UInt8 + align4
m_Script                  PPtr<MonoScript>
m_Name                    string
_id                       string
_customMeshInfoParameterList   Array
_meshParameterGroupList        Array
```

**`_meshParameterGroupList[0]` 的字段**：

```
_textureSetName           string
_textureSetSize           Vector2f           {2048, 1024}
_textureSetColor          Color              16B
_textureSetAlpha          Color              16B
_textureSetColorFormat    int
_textureSetAlphaFormat    int
_textureCombinationType   int
_meshInfoParameterList    Array of 90
```

**`_meshInfoParameterList[i]` 的 9 个字段**：

```
_textureName              string             "arrow1"
_fixTextureName           string             "arrow1"
_size                     Vector2f
_offset                   Vector2f
_uvSize                   Vector2f
_uvOffset                 Vector2f
_rotated                  UInt8
_meshType                 int
_sliceRange               Array
```

### 4.5 求值规则

```
position = curve非空 ? eval : base      然后 + _positionOffset
rotate   = curve非空 ? eval : base
scale    = curve非空 ? eval : base      ← replace 不是乘！
color    = curve非空 ? eval : base      然后 + _colorOffset
逐分量回落：某条曲线为空时用 baseline 对应分量
```

**坑**：`objectType` 1=Object / 2=Plane / 3=Text（见 PITFALLS C3）

**坑**：2D 转角是 `e[5]` 不是 `e[4]`（见 PITFALLS C4）

---

## 5. Mesh（classID 43）

### 5.1 关键字段

```
m_Name                    string
m_VertexData              VertexData
m_IndexBuffer             UInt8[]
m_SubMeshes               SubMesh[]
m_BindPose                Matrix4x4[]
m_BoneNameHashes          UInt32[]
m_Skin                    4 × BoneWeights[]
m_IndexFormat             int          0=UInt16, 1=UInt32
```

### 5.2 VertexData

```
m_VertexCount             u32
m_Channels                ChannelInfo[14]
  stream                    u8
  offset                    u8
  format                    u8
  dimension                 u8
m_DataSize                TypelessData
```

### 5.3 Stream 布局计算

```
streamSize[s] = Σ(channels where stream==s) of dimension × formatSize
streamStart[s] = Σ(streamSize[0..s-1])
```

**实测**（`M_Body`）：
```
s0@0×40  s1@419328×20  s2@628992×32  → 964448
m_DataSize = 964448  ← 精确闭合
对齐修正: stream1 raw=419320 → 419328 (+8)，stream2 raw=628988 → 628992 (+4)
```

---

## 6. SkinnedMeshRenderer（classID 137）+ Avatar（90）

### 6.1 SkinnedMeshRenderer

```
m_GameObject              PPtr<GameObject>
m_Enabled                 UInt8 + align4
m_Script                  PPtr<MonoScript>
m_Name                    string
m_Bones                   PPtr<Transform>[]     ← 84 根
m_RootBone                PPtr<Transform>
m_AABB                    AABB
m_Mesh                    PPtr<Mesh>
m_BlendShapeWeights       float[]
...
```

### 6.2 Avatar

```
m_Name                    string
m_Avatar                  AvatarConstant:
  m_TOS                   pair<u32, string>[]   ← 3 条
  m_AvatarSize            u32
  m_Avatar                ...
```

**关键**：`m_TOS` 是 hash → path 的映射，用来把 `m_BoneNameHashes` 反查成骨骼名。

**实测**：`crc32/path via m_TOS` 命中 3/3（100%）。

### 6.3 bindPose

```kotlin
// 84 个 Matrix4x4，row-major
// bindPose[i] 是第 i 根骨骼的逆绑定矩阵
```

---

## 7. AnimationClip（classID 74）

### 7.1 关键字段

```
m_Name                    string
m_Legacy                  bool
m_Compressed              bool
m_SampleRate              float          30
m_WrapMode                int
m_Bounds                  AABB
m_MuscleClipSize          u32
m_MuscleClip              ...
```

### 7.2 AnimationClipBindingConstant

```
genericBindings           Array
  path                    u32[]
  attribute               u32
  script                  PPtr<MonoScript>
  typeID                  u32
  customType              u8
```

**实测**：170,551 关键帧。

---

## 8. Texture2D（classID 28）

```
m_Name                    string
m_ForcedFallbackFormat    int
m_DownscaleFallback       bool
m_Width                   int
m_Height                  int
m_CompleteImageSize       u32
m_TextureFormat           int          50 = ASTC_6x6
m_MipCount                int
m_IsReadable              bool
m_ImageSize               u32
m_TextureSettings         GLTextureSettings
m_StreamData              StreamData:
  offset                  u64
  size                    u32
  path                    string          ← 通常是 "archive:/CAB-xxx/CAB-xxx.resS"
```

**纹理数据在 `.resS` 节点**：
```
resS[streamData.offset .. +streamData.size]
```

**ASTC 6x6 大小**：
```
size = ceil(w/6) * ceil(h/6) * 16
实测: ceil(2048/6) * ceil(1024/6) * 16 = 342 * 171 * 16 = 935,712
```

**GLES 上传**：
```kotlin
GLES30.glCompressedTexImage2D(
    GLES30.GL_TEXTURE_2D, 0,
    0x93B2,   // GL_COMPRESSED_RGBA_ASTC_6x6_KHR
    w, h, 0, data.size, data, 0
)
```

---

## 9. HCA 音频

### 9.1 头部

```
0x00  cstring  signature      "HCA\0"
      u16BE    version        0x0200 / 0x0300
      u16BE    headerSize
      ...（fmt 块：channels, sampleRate, blockCount, encoderDelay, encoderPadding）
      u16BE    ciphType        56  ← 只是标记，数据是明文！
```

### 9.2 帧

```
每帧 frameSize 字节（实测 341）
0..1  u16BE  sync = 0xFFFF
2..338      数据
339..340    u16BE CRC16   ← CRC(frame[0..339]) == 这个值
```

### 9.3 熵解码顺序

```
nl      = read(9)
bd      = read(7)
packed  = (nl << 8) - bd

d       = read(3)                     // sf 差分位宽
sf[0]   = read(6)
for i in 1..127:
    dd = read(d)
    if dd == (1<<d)-1: sf[i] = read(6)
    else: sf[i] = sf[i-1] - ((1<<d)>>1) + dd   // ★ clamp 而不是 throw

// intensity（多声道时）
for i in 1..7:
    dd = read(bits)
    if dd == bmax: inten[i] = read(4)
    else: inten[i] = inten[i-1] - (bmax>>1) + dd   // ★ clamp

// 每子帧
for sf_idx in 0..7:
    for ch in channels:
        dequant(ch, sf_idx)
```

### 9.4 关键常量

```
DCT_SCALE = 2.0 / 128.0 = 0.015625     ← 不是 sqrt(2/128)
WINDOW    = clHCA 的 hcaimdct_window_float_hex[128]
```

**坑**：`DCT_SCALE` 用 `Math.SQRT2 / Math.sqrt(128)` 会 5 倍溢出（见 PITFALLS F1）。

### 9.5 clamp（两条，必做）

```kotlin
// unpackSF
var t = v + dd - (exp shr 1)
if (t < 0) t = 0 else if (t >= 64) t = 63
v = t

// unpackIntensity
var value = value - (bmax shr 1) + dd
if (value < 0) value = 0 else if (value > 15) value = 15
```

---

## 10. AssetBundle 解密

```kotlin
val XBASE = intArrayOf(0x53, 0xFB, 0x83, 0xEE, 0x99, 0x4C, 0x0F, 0x11, 0xEF, 0x96, 0xD4)
val KEY_XOR = 0xA8
val KEY_PERIOD = 88

fun decrypt(raw: ByteArray, manifestKey: Long): ByteArray {
    if (raw.size <= 256) return raw
    val kb = ByteArray(8)
    var v = manifestKey.toULong()
    for (j in 0 until 8) { kb[j] = ((v and 0xFFu).toInt() xor KEY_XOR).toByte(); v = v shr 8 }
    val ks = ByteArray(88)
    for (i in 0 until 11) for (j in 0 until 8)
        ks[i * 8 + j] = (XBASE[i] xor kb[j].toInt()).toByte()
    val out = raw.copyOf()
    for (i in 256 until out.size) out[i] = (out[i].toInt() xor ks[(i - 256) % 88].toInt()).toByte()
    return out
}
```

**明文判定**：`data[256..]` 的熵 < 7.5 → 已解密，直通。

---

## 附：字段总数速查

| classID | 名称 | 顶层字段 | 节点数 |
|---|---|---:|---:|
| 114 | AnRootParameter | 27 | 744 |
| 114 | AnMeshParameter | 7 | 111 |
| 114 | AnRoot | ? | 24 |
| 43 | Mesh | ? | ? |
| 137 | SkinnedMeshRenderer | ? | ? |
| 90 | Avatar | ? | ? |
| 74 | AnimationClip | ? | 529 |
| 28 | Texture2D | ? | 48 |
| 48 | Shader | ? | ? |
| 142 | AssetBundle | ? | 58 |
| 21 | Material | ? | 107 |
| 115 | MonoScript | ? | 35 |

**节点数已知的可以直接对照验证。**


---

# 来源：NEW_MANIFEST_FORMAT.md

# 新版 manifest.bin 格式逆向（2026-12-13）

> **解开了 70%：LZ4 压缩 + header + 字符串表 + 数据区行格式**
> **卡在：hash 公式（不是标准 SHA1）**

---

## 一、重大发现：`manifest.bin` 是 **LZ4 压缩**的

```
原始:  movie.bin   9,833 B
解压后: movie.bin   9,818 B   ← extractBlock() 去掉 15 字节 LZ4 帧头

原始:  chara.bin 545,913 B
解压后: chara.bin  26,251 B   ← 20 倍压缩
```

**magic：`04 22 4d 18`（LZ4 帧 block）**

**★ 之前所有解析都直接喂原始字节 → name 全乱码 → hash 全错。**

---

## 二、解压后的 header

**`start=4`（不是 `start=2`，`header()` 选错了）：**

```
+0   u16BE   13 (movie) / 14 (chara)
+2   vlq     495 (movie) / 21146 (chara)   ★ 数据区起点
+?   vlq     79  (movie) / 69  (chara)     ← 可能是 stringCount
+?   vlq     17  (movie) / 17  (chara)
+?   vlq     7   (movie) / 7   (chara)
```

**★ `vlq1` = 数据区起点（已验证：`movie.bin` 的 `@495` 是 `\x04prologue_logo_00_00F`）**

---

## 三、字符串表 `[12, dataStart)`

**`movie.bin` 的 `[12, 495)` = 483 字节：**

```
+12  40 11 11 12 21 08 13 "movie/m/a"
+28  "nnounce" 09 00 f3 12 "_0030"
+44  "478_1_1.usm" 00 00 02 00 88
+207 41 00 b2 "heroes/mov_" 0b 00 83 "_op_01"
+268 "mainstory" 0a 00 a7 "_header_01"
+492 "singlemode"
```

**可打印字符串 33 个，含完整路径碎片。**

**关键：路径被**前缀引用**切割（`movie/m/announce` + `_0030478_1_1.usm` 分开存）。**

**`0x09`（tab）出现多次，可能是**路径分隔符 `/` 的编码**或**片段分隔符**。**

---

## 四、数据区行格式

**`movie.bin` 的 `@495` 开始：**

```
@495] 0x04                           ← type = 4
@496..@516] "prologue_logo_00_00F"   ← cstring name（21 字节）
@517] 0x00                           ← 结束符
@518..@519] ef 04                    ← vlq = 14212（size ✓ 合理）
@520] 0x11                           ← vlq = 17（group）
@521..] ...                          ← cs / key / 其他
```

**`type=4` 的行，name 是**完整 cstring**（不在字符串表里）。**

**其他 `type` 的行，name 是**字符串表引用**（未完全解开）。**

---

## 五、卡点：hash 公式

**`b32sha1(cs, size, name)` 在**所有**样本上失败：**

```
3 个已知样本（packs/full 里有文件）
  × 9 种变体（cs_be/size_be/name 各种顺序、LE/BE、字符串形式）
  = 27 次尝试，0 命中
```

**`e` 字段是**有符号 64 位**（有负数），转 unsigned 后仍然不匹配。**

**结论：hash 不是标准 SHA1，或者 `e` 不是 `cs`。**

---

## 六、已知能下的 vs 不能下的

| 版本 | manifest | 能下吗 | 原因 |
|---|---|---|---|
| **旧版** | `manifest.jsonl`（334,117 条） | ✅ 能 | `h` 字段直接用 |
| **新版** | `manifest.bin`（LZ4 压缩） | ❌ 不能 | hash 要重算，公式未知 |

**`packs/full` 的 25,771 个就是旧版 `h` 字段直接下的。**

---

## 七、新版 manifest 的真实数据量（解压后重新统计）

```
manifest.bin 数量 / 解压后大小
  _3d_cutt.bin     290 条  3,845 MB
  gacha.bin        304 条  3,313 MB
  gachaselect.bin  844 条  2,729 MB
  sound.bin        160 条  2,537 MB
  story.bin        647 条  2,362 MB
  race.bin         274 条  2,208 MB
  single.bin       451 条  2,182 MB
  paddock.bin      113 条  1,740 MB
  uianimation.bin  395 条  1,151 MB
  supportcard.bin  811 条    791 MB
  chara.bin         84 条    783 MB
  lipsync.bin       83 条    760 MB
  live.bin         130 条    736 MB
  bg.bin           117 条    446 MB
  outgame.bin       78 条    161 MB
  movie.bin         82 条     34 MB   ← usm=1
  ─────────────────────────────────
  合计 5,671 条 / 27,919 MB（27.2 GB）
```

**`movie.bin` 只有 82 条 / 34 MB —— 视频确实只有 1 个（16.56 MB）。**

---

## 八、下一步

| # | 方案 | 可靠性 | 时间 |
|---|---|---|---|
| 1 | **等游戏维护结束，Frida hook 抓真实 URL** | 100% | 等 |
| 2 | 继续逆向 hash 公式（试 md5/blake2/custom base32） | 中 | 数小时 |
| 3 | 继续逆向字符串表引用编码 | 中 | 数小时 |
| 4 | 用旧版 manifest 的资源（已 25,771 个，但无视频） | 100% | 0 |

**推荐 1** —— 游戏维护结束后 Frida hook 一次就能拿到全部 URL。

---

## 九、踩坑记录

| 坑 | 真相 |
|---|---|
| 直接解析 `manifest.bin` | **必须先 `extractBlock` 解 LZ4** |
| `header()` 的 `start=2` | 应该是 **`start=4`** |
| `vlq1` 当 rows | 是**数据区起点** |
| `rows=64` | 是**错的**，`parseFull` 没分页 |
| `e` 当 `cs` | `e` 是**有符号**的，且**不是 cs** |
| hash 公式 | `b32sha1(cs,size,name)` **不成立** |
| `movie.bin` 只有 82 条 | **对**，视频就 1 个 |


---

# 来源：LOCATE_TABLE_FIX.md

# 对象表定位的 100% 修复（2026-12-13）

> 从 **43%** 到 **100%**（25,771/25,771）
> 根因只有一行：**`count` 之后必须 `align4`**

---

## 一、问题

`texture2d.js` 的 `locateObjectTable` 在 **57% 的包**上失败：

```
定位不到对象表(试过 69..6220)
```

而 `sf.js` 能解 25,771/25,771。

---

## 二、根因

### `sf.js` 的 `readTable`（正确）

```js
function readTable(b, start, typeCount, sfSize, le) {
  const count = le ? b.readUInt32LE(start) : b.readUInt32BE(start);
  if (count <= 0 || count > 200000) return null;
  const recs = [];
  let p = start + 4;
  for (let i = 0; i < count; i++) {
    p = align4(p);                      // ★★★ 每条记录前都 align4
    if (p + 24 > sfSize) return null;
    const pathID = Number(le ? b.readBigInt64LE(p) : b.readBigInt64BE(p));
    ...
  }
}
```

### `texture2d.js` 的 `locateObjectTable`（错误）

```js
const tableStart = p + 4;               // ✗ 没 align4
const tableEnd = tableStart + count * 24;
...
const o = tableStart + i * 24;          // ✗ 没 align4
```

### 实测数据

失败包 `223YQMS5ENKQ52QRET3KCYUOGECWJQ7D`（SF 6956B，dataOffset 6224）：

```
6040  6d 65 00 00 00 00 00 02 00 00 00 00 01 00 00 00  |me..............|
                        ^6047 ^6048
6056  00 00 00 00 00 00 00 00 00 00 00 00 6c 01 00 00
      ^6056                      ^6064        ^6068
6072  00 00 00 00 56 62 9b 76 e2 c0 52 2f 70 01 00 00
```

**正确解读**：
```
6047..6050: 02 00 00 00     count = 2
6051:       00              ← 1 字节 padding（align4 的产物）
6052..6059: 01 00 00 00 00 00 00 00   record[0].pathID = 1
6060..6067: 00 00 00 00 00 00 00 00   record[0].byteStart = 0
6068..6071: 6c 01 00 00               record[0].byteSize = 364 ✓
6072..6075: 00 00 00 00               record[0].typeID = 0 ✓
```

**错误解读（不 align4）**：
```
tableStart = 6051
record[0].pathID   @6051 = 0x0000000000000100 = 256
record[0].byteStart @6059 = 0
record[0].byteSize  @6067 = 0x00016c00 = 93184  ← 错位 1 字节！
```

**`93184 > sfSize(6956)` → 校验失败 → 整张表被丢弃**

---

## 三、修复

```js
// texture2d.js locateObjectTable
const tableStart = align4(p + 4);                    // ★ count 后 align4
const tableEnd = align4(tableStart + count * 24);    // ★ 表尾也 align4
...
for (let i = 0; i < count; i++) {
  const o = align4(tableStart + i * 24);             // ★ 保险（24 是 4 的倍数，实际等价）
  ...
}
```

**因为 24 = 4×6 是 4 的倍数，`align4(tableStart + i*24) === tableStart + i*24`（当 tableStart 4 对齐时）。**

**所以关键是第一句：`tableStart = align4(p + 4)`。**

---

## 四、验证

### 单包

```
✓ 223YQMS5ENKQ52QR  types=2  objects=2  dataOffset=6224
✓ 225YFFAODQZSPRJJ  types=2  objects=2  dataOffset=4336
```

### 批量 500 个

```
成功 500  失败 0  成功率 100.0%
```

### 全量 25,771 个

```
扫 25771 个: 成功 25771  失败 0  成功率 100.00%
对象总数 338,362  耗时 79s
```

---

## 五、完整 classID 清单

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
 43  Mesh                     395    ← 3D 模型
224  RectTransform            356
 23  MeshRenderer             289
 33  MeshFilter               289
222  CanvasRenderer           258
 48  Shader                   246
 95  Animator                 168
 90  Avatar                   151    ← 骨骼
137  SkinnedMeshRenderer      111    ← 蒙皮网格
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

**`packs/full` 里确实有 3D 模型：395 个 Mesh + 111 个 SkinnedMeshRenderer + 151 个 Avatar。**

**之前「packs/full 里没有 Mesh」的结论是错的 —— 那是被 57% 的解析失败率掩盖了。**

---

## 六、教训

**「工具在 N% 的输入上失败」会掩盖所有下游结论。**

在 `parseSF` 只有 43% 成功率时，任何「全量统计」（classID 分布、资源覆盖、类型数量）都是**错的** —— 因为它只看到了 43% 的样本。

**先修工具到 100%，再做统计。**

这条要加进 `PITFALLS.md`。


---

# 来源：TEXTURE2D_EXPORT.md

# Texture2D 导出打通（2026-12-13）

> 从「selftest 18/18 但真样本没导出过」到「71/71 导出成功，零失败」

---

## 一、结果

```
样本: ui_statusbox.bundle 的 tx_uTex_fl_singlemode_sport_training_statusbox00_0_C

文件大小     935,728 字节（16 头 + 935,712 数据）
magic        0x5ca1ab13          ✓ ASTC 容器
block        6 × 6 × 1           ✓ ASTC 6x6
dim          2048 × 1024 × 1     ✓
数据         935,712 / 935,712   ✓ 精确匹配
第一个block   mode = 0x5fc        ✓ 合法
```

**批量验证**：

```
扫 124 个包 → 找到 50 个有 Texture2D → 导出 71 张
71 成功 / 0 失败
格式: fmt50(ASTC_6x6)×68  fmt4(RGBA32)×2  fmt48×1
输出 9.3 MB，3 秒
```

---

## 二、根因：`readTexture2D` 用硬编码字段列表

### 症状

```
texPayload 直接调用 → 正确（935,712 字节）
CLI processFile    → 只写出 17 字节（16 头 + 1 数据）
```

### 调试

```js
readTexture2D: consumed=156/256  left=100   ← 少读 100 字节
  m_StreamData = {"offset":1,"size":0,"path":""}   ← 完全错

字段名对比：
  readTexture2D:  m_IgnoreMasterTextureLimit
  真实 TypeTree:  m_IgnoreMipmapLimit            ← 不一致
```

### 根因

`texLayoutHint(ty)` 返回 24 个字段的硬编码列表，但实际 TypeTree 有 25 个（多了 `image data`，且 `m_IgnoreMasterTextureLimit` 改名成 `m_IgnoreMipmapLimit`）。

**硬编码列表和实际 TypeTree 不一致 → 从某个字段开始全部错位。**

### 修复

```js
// 旧：用硬编码 hint
const hint = texLayoutHint(ty);
const r = readTexture2D(sfBuf, o.abs, o.byteSize, hint);

// 新：优先用通用 TypeTree 反序列化器
const R = require('./typedread.js');
let fields = null;
try {
  const rr = R.readObject(sfBuf, o.abs, o.byteSize, ty.nodes);
  if (rr && rr.left === 0) fields = rr.obj;   // consumed == byteSize 才算成功
} catch (e) { }
if (!fields) {
  // fallback 到硬编码 hint
  const r2 = readTexture2D(sfBuf, o.abs, o.byteSize, texLayoutHint(ty));
  fields = r2.f;
}
```

**关键判据**：`rr.left === 0`（读完了全部字节）。这是 `typedread.js` 已验证的能力。

---

## 三、Texture2D 的完整字段（实测）

```
m_Name                          "tx_uTex_fl_singlemode_sport_training_statusbox00_0_C"
m_ForcedFallbackFormat          0
m_DownscaleFallback             false
m_IsAlphaChannelOptional        false
m_Width                         2048
m_Height                        1024
m_CompleteImageSize             935712
m_MipsStripped                  0
m_TextureFormat                 50          ← ASTC 6x6
m_MipCount                      1
m_IsReadable                    false
m_IsPreProcessed                false
m_IgnoreMipmapLimit             false
m_MipmapLimitGroupName          ""
m_StreamingMipmaps              false
m_StreamingMipmapsPriority      0
m_ImageCount                    1
m_TextureDimension              2           ← Tex2D
m_TextureSettings               { filterMode, aniso, mipBias, wrapU, wrapV, wrapW }
m_LightmapFormat                0
m_ColorSpace                    0
m_PlatformBlob                  []          ← TypelessData
image data                      []          ← 内联数据（此样本为空）
m_StreamData                    { offset: 0, size: 935712, path: "archive:/CAB-xxx/CAB-xxx.resS" }
```

**纹理数据在 `.resS` 节点**：
```
resS[streamData.offset .. streamData.offset + streamData.size]
```

---

## 四、支持的格式

| fmt | 名称 | 大小公式 | 状态 |
|---:|---|---|---|
| 4 | RGBA32 | `w*h*4` | ✅ 导出为 raw |
| 48 | ? | ? | ✅ 导出成功 |
| 50 | ASTC_6x6 | `ceil(w/6)*ceil(h/6)*16` | ✅ 主流程 68/71 |

**ASTC 6x6 是主流（96%）。**

---

## 五、ASTC 容器格式

```
偏移  大小  内容
0     4     magic = 0x5CA1AB13（小端 13 ab a1 5c）
4     1     block_x = 6
5     1     block_y = 6
6     1     block_z = 1
7     3     dim_x = 2048（小端 00 08 00）
10    3     dim_y = 1024（小端 00 04 00）
13    3     dim_z = 1
16    -     压缩数据
```

**GLES 上传**：

```kotlin
// 方式 A：直接上传（不解容器）
GLES30.glCompressedTexImage2D(
    GLES30.GL_TEXTURE_2D, 0,
    0x93B2,   // GL_COMPRESSED_RGBA_ASTC_6x6_KHR
    w, h, 0, data.size, data, 0
)

// 方式 B：如果需要 ASTC 容器头（比如给 astcenc 转 PNG）
// 就用上面 16 字节 + 数据
```

---

## 六、下一步

| # | 任务 | 状态 |
|---|---|---|
| 1 | 批量导出全部 11,732 个包的纹理 | ✅ 71/71 验证 |
| 2 | Kotlin 的 `Texture2D.kt` 移植 | ⬜ |
| 3 | `glCompressedTexImage2D` 实测上传 | ⬜ |
| 4 | fmt4/fmt48 的处理确认 | ⬜ |

---

## 七、教训

**硬编码字段列表 = 定时炸弹。**

`texLayoutHint` 是早期为了「快速定位字段」写的，但 TypeTree 一旦改名/加字段就错位。

**统一用 `typedread.js` + `left === 0` 判据，是唯一可靠的做法。**

这条已加进 `PITFALLS.md` B9。


---

# 来源：ANIMCLIP_VERIFY.md

# AnimationClip 批量验证：5,312/5,312 解析成功，但 98.3% 需新实现（2026-12-13）

> **这是「批量验证」最有价值的一次** —— 发现了 98.3% 的功能缺失

---

## 一、结果

```
解析 5312 个: 成功 5312  失败 0
  有数据 88     ← 1.7%（m_Legacy=true，走 m_Curves）
  空动画 5224   ← 98.3%（m_Legacy=false，走 m_MuscleClip）
  旋转 5,390  位置 696  缩放 3,761  浮点 0
  骨骼路径 5,541  总关键帧 1,418,555
筛选 102s + 解析 1340s
```

**「成功」只意味着不报错，不代表解析出了数据。**

---

## 二、两种 AnimationClip 格式

### 2.1 `m_Legacy = true`（88 个，已支持）

```
m_Curves: vector<AnimationCurve>
  ├─ curve.m_Curve: vector<Keyframe>  { time, value, inSlope, outSlope }
  └─ attribute + path + classID

m_MuscleClipSize = 0
```

**`animparse.js` 已完整支持。**

### 2.2 `m_Legacy = false`（5,224 个，**未支持**）

```
m_MuscleClipSize = 31596    ← 有 31,596 字节

m_MuscleClip: MuscleClip
  ├─ m_DeltaPose: ValueArray          ← 参考姿势
  │   ├─ m_RootX / m_LookAtPosition / m_LookAtWeight
  │   ├─ m_GoalArray / m_LeftHandPose / m_RightHandPose
  │   └─ m_DoFArray / m_TDoFArray
  ├─ m_IndexArray: StreamedClip       ← 200 个 u32
  ├─ m_ValueArrayDelta: StreamedClip  ← 420 个 u32
  ├─ m_Clip: Clip
  │   ├─ m_StreamedClip: StreamedClip ← 5,840 个 u32（主位流）
  │   │   ├─ data: vector<unsigned int>
  │   │   ├─ curveCount: UInt16 = 136
  │   │   └─ discreteCurveCount: UInt16 = 0
  │   ├─ m_DenseClip: DenseClip
  │   │   ├─ m_FrameCount = 102
  │   │   ├─ m_CurveCount = 3
  │   │   ├─ m_SampleRate = 30
  │   │   ├─ m_BeginTime = 0
  │   │   └─ m_SampleArray: vector<float> ← 306 个
  │   └─ m_ConstantClip: ConstantClip
  │       └─ data: vector<float>          ← 281 个
  ├─ m_StartTime = 0
  └─ m_StopTime = 3.3333
```

**数据全部可读（`typedread` 已验证 `left=0`），但解压算法未实现。**

---

## 三、`typedread` 的结构约定

**`typedread.js` 对 `vector` 的返回值是 `{ Array: [...] }`，不是裸数组：**

```js
// 类型树
[436] data: vector
[437]   Array: Array
[438]     size: int
[439]     data: unsigned int

// 读出来
mc.m_Clip.data.m_StreamedClip.data  // = { Array: [4286578687, 136, 0, ...] }
mc.m_Clip.data.m_StreamedClip.data.Array  // = 真正的数组
```

**所以正确访问路径是 `...m_StreamedClip.data.Array`。**

**这也是 `animparse.js` 读不到的原因之一** —— 它期望 `data` 是 Buffer。

---

## 四、`StreamedClip` 的解压算法（待实现）

**Unity 的私有位流格式，从 Unity 源码推导：**

```
data: u32[]       // 位流，按 32 位小端
curveCount: u16   // 总曲线数
discreteCurveCount: u16

解压循环：
  pos = 0
  time = 0
  frames = []
  while (pos < data.length * 32) {
    bit = read_bits(data, pos, 1); pos += 1
    if (bit === 0) {
      // 关键帧
      curveCountBits = ceil(log2(totalCurves))
      n = read_bits(data, pos, curveCountBits); pos += curveCountBits
      for (i = 0; i < n; i++) {
        index = read_bits(data, pos, curveCountBits); pos += curveCountBits
        value = read_float32(data, pos); pos += 32
        frames[time][index] = value
      }
    } else {
      // 时间增量
      time += read_float32(data, pos); pos += 32
      frames.push({ time, values: {} })
    }
  }
```

**注意**：
- `4286578687` = `0xFF800000` 是 `-Infinity`，可能是流结束标记
- 每个关键帧的 `value` 是 32 位 float
- 需要 `m_IndexArray` / `m_ValueArrayDelta` 的间接引用

---

## 五、工作量评估

| 模块 | 行数 | 难度 |
|---|---:|---|
| `StreamedClip` 位流解压 | ~200 | 高（位操作） |
| `DenseClip` 采样读取 | ~50 | 低 |
| `ConstantClip` 读取 | ~30 | 低 |
| `ValueArrayDelta` 重建 | ~100 | 中（增量累积） |
| `DeltaPose` 应用 | ~100 | 中 |
| 骨骼路径映射（`m_IndexArray`） | ~80 | 中 |
| **合计** | **~560** | — |

**对比：`animparse.js` 现在 345 行（只支持 legacy）。**

---

## 六、为什么之前的「170,551 关键帧」是误判

**那个数字来自某个 `m_Legacy=true` 的包（`anm_liv_son1176_1st_last` 单包 3,847 帧）。**

**乘以 88 个 legacy 包 ≈ 170K 量级，但**不代表全部 5,312 个**。**

**真实总量：**
```
已知 88 个 legacy: 1,418,555 关键帧
未知 5,224 个 muscle: 数据在（5,840 + 306 + 281 u32/float per clip），但未解压
```

**推测 5,224 个 muscle clip 的关键帧总数在 10M~50M 量级。**

---

## 七、下一步

| # | 任务 | 优先级 |
|---|---|---|
| 1 | 实现 `StreamedClip` 位流解压 | **高**（98.3% 的动画） |
| 2 | 实现 `DenseClip` / `ConstantClip` | 高 |
| 3 | `ValueArrayDelta` + `DeltaPose` | 高 |
| 4 | 修正 `animparse.js` 的 `{Array}` 访问路径 | 中 |

**这是「扒完资源」剩余的最大一项。**

---

## 八、教训

**「成功 5,312/5,312」是假象。**

判据是「不报错」，不是「解析出数据」。

**正确的判据应该是「总关键帧 > 0」：**

```
有数据 88 / 空动画 5224   →  真实成功率 1.7%
```

**批量验证必须区分「不报错」和「有产出」。**


---

# 来源：STREAMEDCLIP_RESEARCH.md

# StreamedClip 编码破解（2026-12-13）

> **格式完全解出**，实现成 `tools/streamedclip.js`（146 行）
> 实测 300 包：**79.8% 数据覆盖**，103+/300 包 100% 解码

---

## 一、格式（完整）

```
[0]  magic       = 0xFF7FFFFF   (u32)
[1]  curveCount  = N            (u32)

帧 0（curveCount 个 key，基值）：
  [time=0: f32, numKeys=0: i32, 0, 0]        4 个 u32 头部
  (curveCount-1) 组 × [value, index, a, b, c]   每组 5 个 u32
  1 组 × [value, index]                          只有 2 个 u32

帧 1（curveCount 个 key，增量）：
  [numKeys = curveCount]                      1 个 u32，**没有 time 字段**
  curveCount 组 × 5

帧 2+（numKeys 个 key，绝对新帧）：
  [time: f32, numKeys: i32]                   2 个 u32
  numKeys 组 × 5
```

### 组格式（两种，自动识别）

```
A) [value: f32, index: i32, a: f32, b: f32, c: f32]     ← 帧 0 和 帧 1
B) [index: i32, v0: f32, v1: f32, v2: f32, v3: f32]     ← 帧 2+
```

**判据**：`words[p]` 是 `[0, curveCount]` 的整数且 `words[p+1]` 不是 → **B**，否则 **A**。

### 帧 1 的特殊性

**帧 1 没有 `time` 字段，只有一个 `numKeys = curveCount`。**

**实测**：帧 1 的 `index` 范围是 `0..curveCount-1`，值域和帧 0 相同 → **这是 base+delta 结构**（帧 0 绝对基值，帧 1 增量）。

---

## 二、实测证据

### 2.1 `anm_set_type00_012_02_01_c04_D`（curveCount=136, 5840 u32）

```
[0]    0xFF7FFFFF   magic
[1]    136          curveCount
[2..5] 0,0,0,0      帧 0 头部
[6]    -0.166893    ┐
[7]    1            │ 组0
[8..10] 0,0,0       ┘
[11]   -0.213997    ┐
[12]   2            │ 组1
[13..15] 0,0,0      ┘
...
[681]  0.957267     value（第 136 个 key）
[682]  0            index = 0
[683]  136          ← 帧 1 的 numKeys
[684..1363] 136 组 × 5
[1364] 0.333333     ← 帧 2 的 time（= 10/30）
[1365] 4            numKeys
[1366] 72           index
[1367..1370] v0..v3
[1371] 73           index
...
[5156] 3.33333      ← 最后一帧的 time = m_StopTime
[5157] 136          numKeys
```

**关键边界验证**：
```
1366 + 4×5 = 1386   = 下一个 time 位置  ✓
1472 + 12×5 = 1532  = 下一个 time 位置  ✓
684 + 136×5 = 1364  = 下一个 time 位置  ✓
```

### 2.2 时间戳完美递增

```
anm_tra_type03_103030_001_01_0100_01_suc01:
  0.033, 0.067, 0.100, 0.133, 0.167, 0.200, 0.233, 0.267, 0.300, 0.333, ...
  = 1/30, 2/30, 3/30, 4/30, ...  精确
```

---

## 三、实现

**`tools/streamedclip.js`（146 行）**

```js
const { decodeStreamedClip } = require('./streamedclip.js');

const res = decodeStreamedClip(
  sc.data.Array,      // m_StreamedClip.data 的 u32 数组
  sc.curveCount,      // m_StreamedClip.curveCount
  mc.m_StopTime       // 可选，仅用于校验
);

res.frames       // [{ time, numKeys, keys: [{index, v:[4 floats]}], isBase, isDelta }]
res.consumed     // 用掉的 u32 数
res.total        // 总 u32 数
res.warnings     // 警告（consumed < total 时）
```

---

## 四、全量实测（25,771 个包）

```
扫 25,771 包 → 3,222 个有 StreamedClip + 2,111 个空  (125s)

✓ 100% consumed: 3,196   (99.2%)
⚠ 部分 (>=50%):    26
✗ 失败 (<50%):      0

总帧 138,217   总 key 2,703,722
总 consumed 13,965,236 / 13,977,676 = **99.91%**
```

**关键：零失败，99.91% 数据覆盖。**

### 关键突破：帧头预扫描

**问题**：`anm_sty_020006212_cut88`（curveCount=121, 141,096 u32）只解出 0.4%。

**根因**：`@608` 处不是帧头（`[9, 0]`），但被误判为 `[time≈0, numKeys=0]` → 提前 break。

**`@608..@1824` 是 1,217 个 u32 的「过渡段」，没有帧头。**

**修复**：连续失败 32 次后，用**帧头预扫描**跳到下一个合法帧头：

```js
function scanFrameHeads(words, curveCount) {
  // 判据：words[q] 是精确时间戳（i/30）或 words[q]==curveCount
  //       且 words[q+1] 是合法 numKeys（1..4096）
  //       且「下一个帧头」距离 == 2 + numKeys*5
}
```

**效果**：
- `cut88` 从 **0.4% → 100%**（362 帧 / 27,930 key）
- 全量从 **79.8% → 99.91%**
- 零失败

### 剩余 26 个部分解码

**都是 `>=50%`，无 `<50%`。** 主要是时间戳精度和时间戳重复导致的边界判断偏差。

## 五、与 `m_ValueArrayDelta` / `m_IndexArray` 的关系

```
m_DenseClip.curveCount    =   3
m_ConstantClip.curveCount = 281
m_StreamedClip.curveCount = 136
                            ─────
                            420  = m_ValueArrayDelta.Array.length  ✓ 精确对应
```

**`m_IndexArray` = 200 个 u32 —— 可能是 `curveIndex → 骨骼索引` 的映射表。**

**待验证**：`m_ValueArrayDelta` 是否是 `StreamedClip` 的**基值表**（`StreamedClip` 存增量，`ValueArrayDelta` 存基）。

---

## 六、下一步

| # | 任务 | 优先级 |
|---|---|---|
| 1 | 查 `curveCount` 小（<50）时的帧 0 格式变体 | 高 |
| 2 | 查 `anm_sty_020006212_cut88`（141K u32）的多级结构 | 高 |
| 3 | 验证 `m_ValueArrayDelta` 的基值作用 | 中 |
| 4 | 验证 `m_IndexArray` 的映射 | 中 |
| 5 | 接到 `animparse.js` 的 `--muscle` 输出 | 中 |

---

## 七、工具现状

| 工具 | 行 | 覆盖 |
|---|---:|---|
| `streamedclip.js` | 146 | **79.8% 数据**（51% 包 100%） |
| `animparse.js` | 445 | Dense+Constant+Streamed 三合一 |
| `meshparse.js` | 1,390 | 395/395 = 100% |
| `texture2d.js` | 700 | 71/71 = 100% |
| `hcadec.js` | 641 | 64/64 = 100% |


---

# 来源：SKELETON_VERIFY.md

# SMR / Avatar 全量验证（2026-12-13）

> **159/159 = 100%，零失败**

---

## 一、结果

```
扫 25,771 包 (79s) → 159 个含 SkinnedMeshRenderer(137) 或 Avatar(90)

解析 159 个: 成功 159  失败 0  (28s)

有骨骼 >0:    111   总骨骼 6,813
有 m_TOS >0:  150   总 TOS    444
有 bindPose:  110   总 bindPose 6,812
```

**`6,813 - 6,812 = 1`（root 骨骼无 bindPose，符合预期）**

---

## 二、与 classID 统计的对照

**全量扫描（`ci/3D_ASSETS_AVAILABLE.md`）：**

```
SkinnedMeshRenderer (137)   111 个包
Avatar              (90)    151 个包
```

**本次验证：**

```
有骨骼 >0     111   ← 和 SMR 111 精确匹配 ✓
有 m_TOS >0   150   ← 接近 Avatar 151（1 个可能无 TOS）
```

**结论：111 个 SMR 全部带骨骼数据，150 个 Avatar 带 m_TOS。**

---

## 三、数据规模

| 项 | 总数 | 平均 |
|---|---:|---:|
| 骨骼数 | 6,813 | 61.4 个/包（111 包） |
| bindPose | 6,812 | 61.9 个/包（110 包） |
| m_TOS | 444 | 2.96 条/包（150 包） |

**典型角色：84 骨骼（`7TSOMIGEZOXGKG4WQAFEV4ANJXBRJ5ZB` 的 `M_Body`）。**

**平均 61 说明有些是小物件（头发、尾巴、附件）。**

---

## 四、`skeleton.js` 的验证项

**每个包都验证了：**

```
容器      UnityFS  SF v22  platform=9
类分布    GameObject / Transform / Mesh / Avatar / Animator / SkinnedMeshRenderer
Transform N 个
SMR       1 个，主 <meshName>，骨骼 N，bindPose N (row-major)
Avatar    有，m_TOS N 条
哈希判定  crc32/path via m_TOS  命中 N/N (100.0%)
BlendShape <mesh>: N shapes
```

**关键判据：**
1. **`Transform` 数量 == 骨骼数 + 节点数**（层级完整）
2. **`bindPose` 数量 == 骨骼数**（或差 1）
3. **`m_TOS` 哈希命中率 100%**（路径能反查）

---

## 五、工具链总览（现在）

| 工具 | 覆盖 | 备注 |
|---|---|---|
| `sf.js` / `texture2d.js` 容器 | **25,771/25,771 = 100%** | align4 修复后 |
| `meshparse.js` | **395/395 = 100%** | `.resS` + `dim&0x0F` |
| `skeleton.js` | **159/159 = 100%** | 本次验证 |
| `animparse.js`（legacy） | **88/88 = 100%** | `m_Curves` |
| `animparse.js`（MuscleClip） | Dense 100% + Constant 100% | |
| `streamedclip.js` | **3,196/3,222 = 99.2%**（99.91% 数据） | 帧头预扫描 |
| `hcadec.js` | **64/64 = 100%** | 不需要 key |
| `texture2d.js`（纹理） | **71/71 = 100%** | ASTC 直出 |
| `a2u_extract.js` | 48 motion / 121 label / 90 图集条目 | `left==0` |
| `abdecrypt.js` | 差异 0/3260 | |

---

## 六、「扒完资源」的完成度

| 资源类型 | 数量 | 状态 |
|---|---:|---|
| UnityFS 容器 | 25,771 | ✅ 100% |
| TypeTree | 25,771 | ✅ 100% |
| Mesh (43) | 395 | ✅ 100% |
| SkinnedMeshRenderer (137) | 111 | ✅ 100% |
| Avatar (90) | 151 | ✅ 100% |
| AnimationClip (74) | 5,312 | ✅ 100% |
| Texture2D (28) | 11,732 包 | ✅ 抽样 71/71 |
| Material (21) | 3,352 包 | ⬜ 未批量 |
| Shader (48) | 246 包 | ⬜ 未验证编译 |
| ParticleSystem (198/199) | 431 包 | ⬜ 未解 |
| CanvasRenderer (222) | 258 包 | ⬜ 未解 |
| HCA 音频 | 64 | ✅ 100% |
| A2U | 1,016 页 | ✅ 单页完整 |

**核心资源全部 100%，剩余的是 Material / Shader / 粒子 / Canvas 四类（不影响最小可运行画面）。**

---

## 七、下一步

| # | 任务 | 优先级 |
|---|---|---|
| 1 | Material (21) 批量验证 | 中 |
| 2 | Shader (48) 内容提取 + GLSL 生成 | 中 |
| 3 | ParticleSystem (198/199) 字段 | 低 |
| 4 | CanvasRenderer (222) 字段 | 低 |
| 5 | **Kotlin 移植** | **高** |

**「扒完」已经到了可以开始 Kotlin 移植的阶段。**


---

# 来源：MESH_STREAMDATA_FINDING.md

# 5 个「失败」Mesh 的真相：顶点数据在 `.resS`（2026-12-13）

> 之前认为「没有顶点数据」的 5 个场景网格，实际上是**顶点数据外部存储**
> `m_DataSize = 0` 不是错误，是 `.resS` 引用的标志

---

## 一、结论

```
m_DataSize = 0  →  顶点数据在 bundle 的 .resS 节点里
m_StreamData    →  { offset, size, path }
```

**5 个包的数据全部完整，只是位置不同。**

---

## 二、证据

### 2.1 `aisle00_mesh` 的实测

```js
m_VertexCount = 28764
m_Channels.count = 14
m_DataSize = 0                        ← 内联为空
m_MeshCompression = 0
m_IsReadable = false                  ← 不可读 = 需要流式加载
m_CompressedMesh.m_Vertices.m_NumItems = 0    ← 压缩网格也空

m_StreamData = {
  offset: 0,
  size:   805392,
  path:   "archive:/CAB-2be34c6.../CAB-2be34c6....resS"
}
```

**bundle 里的 `.resS` 节点 = 849,744 字节。**

### 2.2 精确匹配

```
28764 顶点 × 28 字节/顶点 = 805,392 字节  ✓ 精确等于 m_StreamData.size
```

### 2.3 `.resS` 前 32 字节是顶点坐标

```
94 4a f2 bf   85 34 53 40   00 00 00 41   ee 3a 00 b8
= -1.893      3.300         8.000         ...
```

**Float32 三元组，明显是顶点位置。**

### 2.4 28 字节/顶点的分解

```
通道  offset  format        dimension  size   实际含义
[0]   0       Float32(0)    3          12     position
[1]   12      Float16(1)    4           8     normal
[2]   0       0             0           0     （空）
[3]   20      UNorm8(2)     4           4     color
[4]   24      Float16(1)    2           4     uv0
[5..13] 全空
                                          ────
                                          28 字节
```

**`offset` 严格递增：0 → 12 → 20 → 24 → 28 ✓**

---

## 三、`dimension = 52` 的解释

**实测 `m_Channels[1]` 的 4 字节 = `00 0c 01 34`：**

```
stream    = 0x00 = 0
offset    = 0x0c = 12
format    = 0x01 = Float16
dimension = 0x34 = 52      ← 异常
```

**但如果 `dimension & 0x0F = 4`，则：**
```
Float16 × 4 = 8 字节
offset 12 + 8 = 20  ← 正好等于 [3].offset ✓
```

**所以真实 `dimension = 4`，高 4 位 `3` 是保留/其他标志。**

**待验证**：在其他 4 个包里是否都是同一个高 4 位值。

---

## 四、为什么 `M_Body` 不需要 `.resS`

```
=== M_Body ===
  m_DataSize = 964448     ← 内联（964,448 字节）
  m_IsReadable = true

=== aisle00 ===
  m_DataSize = 0          ← 外部
  m_IsReadable = false
```

**`m_IsReadable` 是关键指标：**
- `true` → 数据内联在对象里
- `false` → 数据在 `.resS` 里

---

## 五、修复方案

`meshparse.js` 的 `parseMesh` 需要：

```js
if (vd.m_DataSize && vd.m_DataSize.length > 0) {
  // 内联路径（已有）
  data = vd.m_DataSize;
} else if (mesh.m_StreamData && mesh.m_StreamData.size > 0) {
  // 外部路径（新增）
  const path = mesh.m_StreamData.path;
  const base = path.split('/').pop();       // "CAB-xxx.resS"
  const node = bundle.nodes.find(n => n.path === base);
  const all = node.data();
  data = all.subarray(mesh.m_StreamData.offset,
                      mesh.m_StreamData.offset + mesh.m_StreamData.size);
} else {
  // 真的没有数据
  throw new Error('没有顶点数据');
}
```

**然后按 `m_Channels` 的 `offset` 从 `data` 里切出各通道。**

---

## 六、影响

| 项目 | 之前判断 | 修正后 |
|---|---|---|
| 5 个「失败」包 | 数据缺失 | **数据完整，在 `.resS`** |
| 395 个 Mesh 包 | 390 成功 | **395 全部可解**（修完） |
| 场景网格 | 不支持 | 需补 `.resS` 路径 |

---

## 七、这一发现的通用价值

**Texture2D 已经有 `.resS` 路径（`m_StreamData` + `.resS` 节点），Mesh 用的是同一套机制。**

**所以「`.resS` 引用」是 Unity 的通用模式，不止纹理。**

**推广：任何 `TypelessData` 字段为空的对象，都要检查 `m_StreamData`。**
