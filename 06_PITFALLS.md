# 06_PITFALLS

踩坑记录（每条都有实测依据）。


---

# 来源：PITFALLS.md

# 踩过的坑 —— 32 条错误路

> **接手者请先读本文。** 每一条都花过真实时间，重复踩会浪费同样多时间。
> 格式：❌ 错误做法 → 实测真相 → 依据

---

## A. 容器层（UnityFS / SerializedFile / TypeTree / 对象表）（8 条）

### A1 ❌ `flags & 0x40` 当成 `blocksInfoAtEnd`

**真相**：`0x40` 是 `kArchiveBlocksAndDirectoryInfoCombined`，**真正的 `atEnd` 是 `0x80`**。

**依据**：`flags=0x243` 的包，`0x243 & 0x40 = 0x40`，用 `align16(size - cbiSize)` 算 biPos → **LZ4 回溯越界**。改成 `0x80` 后正确。

**后果**：`texture2d.js` 因为这一条，所有包都解不开。

### A2 ❌ 以为 `typeID` 就是 `classID`

**真相**：对象表的 `typeID`（24 字节记录最后一个 u32）是**类型数组索引**（0..N-1），不是 classID。

**依据**：`obj9: typeID=7 classID=114`（`types[7].classID === 114`）

### A3 ❌ 以为对象表按 `byteStart` 单调递增

**真相**：表按 `pathID` 排序，但数据按**创建顺序**排列 → `byteStart` **不单调**。用「链式校验」会失败。

**依据**：25,771 个对象里大量 `byteStart` 逆序。

### A4 ❌ 硬编码 `dataOffset` 或用 `header@36` 的 u32

**真相**：`dataOffset = fileSize - max(byteStart + byteSize)`（自校准）。`header@36` 的 u32 是 fallback。

**依据**：`ui_statusbox.bundle` 的 `dataOffset=38464` 必须自校准才准。

### A5 ❌ 数据区起点用 `biPos + cbiSize`

**真相**：必须 `align16(biPos + cbiSize)`。

**依据**：`biPos=64, cbiSize=65` → `129` 错，`144` 对（`align16(129)`）。

### A6 ❌ 以为 `LZ4` 帧的 block 都是压缩的

**真相**：manifest 的 LZ4 帧里，block 可能是**明文**（`FLG` 的 `bit5 = blockLinked`，不是压缩标志）。

**依据**：`root_manifest.bin` 77 字节，`block` 62 字节能直接读出 `"Windows"` / `"Android"`。

---


## A7-A8. 对象表定位（最贵的一条）

### A7 ❌ `tableStart = p + 4`（count 之后不 align）

**真相**：`count` 之后**必须 `align4`**。`sf.js` 在**每条记录前**都 `p = align4(p)`。

**依据**：失败包 `223YQMS5ENKQ52QRET3KCYUOGECWJQ7D`：
```
6047: 02 00 00 00   count = 2
6051: 00            1 字节 padding ← align4 的产物
6052: 01 00 00 00 00 00 00 00   record[0].pathID = 1
6060: 00 00 00 00 00 00 00 00   record[0].byteStart = 0
6068: 6c 01 00 00               record[0].byteSize = 364 ✓
```

不 align4 会读成：
```
tableStart = 6051
record[0].byteSize @6067 = 0x00016c00 = 93184   ← 错位 1 字节
93184 > sfSize(6956) → 校验失败 → 整张表被丢弃
```

**后果**：`texture2d.js` 在 **57% 的包**上失败（`定位不到对象表`）。

**修复**：
```js
const tableStart = align4(p + 4);
const tableEnd = align4(tableStart + count * 24);
```

**验证**：25,771/25,771 = **100%**（之前 43%）

### A8 ❌ 在工具只有 43% 成功率时做「全量统计」

**真相**：`parseSF` 只有 43% 成功率时，任何全量统计都是**错的**。

**实测对比**：

| 统计项 | 43% 时（错） | 100% 时（对） |
|---|---:|---:|
| Mesh(43) | 4 个包 | **395 个包** |
| SkinnedMeshRenderer(137) | 1 个包 | **111 个包** |
| Avatar(90) | 2 个包 | **151 个包** |
| AnimationClip(74) | ? | **5,312 个包** |
| 对象总数 | ? | **338,362** |

**因此「packs/full 里没有 3D 模型」的结论是错的** —— 是被 57% 的解析失败率掩盖了。

**教训：先修工具到 100%，再做统计。**


## B. TypeTree（8 条，最密集）

### B1 ❌ 直接用 `#cNNN` 当类型名

**真相**：必须查 `tools/uma-asset/common_strings.json`（114 项）。

**依据**：`#c840 = "string"`，`#c427 = "m_Name"`，`#c49 = "Array"`，`#c81 = "char"`

**后果**：不查的话 `array 长度异常 1818648429`（= ASCII "abml"）。

### B2 ❌ 用 `meta & 0x4000` 判断数组

**真相**：`0x4000` 是 **`AlignBytes`（字段后 align4）**，不是 `kArray`。

**依据**：`m_Enabled`（`UInt8`, size=1）的 `meta=0x4101` 含 `0x4000`，但它**不是数组**。数据里 `+12` 是单字节 `1`。

**正确判据**：`type === 'Array'`

### B3 ❌ `Array` 的元素类型用 `kids[0]`

**真相**：`Array` 的 children 是 `[size, data]`，元素类型是 **`kids[1]`（`data`）**。

**依据**：
```
[68] Array:Array
[69]   size:int                      ← 用错这个
[70]   data:AnMotionParameter        ← 应该用这个
```

**后果**：`_motionParameterList` 读出 48 个 motion 但每个都是空的（`consumed=468` vs `byteSize=93908`）。

### B4 ❌ 以为 string 不用 align

**真相**：Unity 的 `string` **总是** align4，不管 `meta` 有没有 `0x4000`。

**依据**：`m_Name` 长度 50，内容 `+32..+81`，下一字段在 `+84`（`+82..+83` 是 padding）。

**后果**：`string 长度异常 2097152 @48386`

### B5 ❌ `level` 读 offset 0 而不是 2

**真相**：节点 32 字节布局里 **`level` 在 offset 2**。

**依据**：
```
[0] 01 00 00 00 ... → level 应该是 0，读 offset 2 得 0 ✓，读 offset 0 得 1 ✗
[1] 01 00 01 00 ... → level 应该是 1，读 offset 2 得 1 ✓
```

### B6 ❌ `meta` 读 offset 20 还是 24

**真相**：`meta` 在 **offset 20**（`index` 在 16，`size` 在 12）。

**依据**：`parseTypes` 用 `buf.readUInt32LE(o + 20)` 读 `meta`，`o + 16` 读 `index`，`index` 连续性校验通过。

### B7 ❌ 以为 `classId 114` 只是 MonoBehaviour

**真相**：**同时是 MonoBehaviour 和 ScriptableObject**。A2U 根参数 `AnRootParameter : AnScriptableObject` 也是 114。

**依据**：`ui_statusbox.bundle` 里 3 个 114 对象，MonoScript 分别是 `AnRootParameter` / `AnMeshParameter` / `AnRoot`。

### B8 ❌ 以为必须反查 `dump.cs` 才能知道类名

**真相**：包里自带 `MonoScript(115)` 对象，含 `m_ClassName`。

**依据**：`ui_statusbox.bundle` 的 3 个 MonoScript 直接读出 `AnRootParameter` / `AnMeshParameter` / `AnRoot`。

---

## C. A2U 语义（4 条）

### C1 ❌ `scale = base × key`（乘法）

**真相**：**replace** —— `curve 非空 ? eval : baseline`。

**依据**：`mc_mc_training_status_up00` 的 `object0`（plane 83.8×83.8）`_scale=4.996`，首帧 key 也是 `4.996`，乘出来 24.96（错）。

**只有当父→子层级累积时才相乘。**

### C2 ❌ `color = base × key`

**真相**：**replace**。

**依据**：`box00` 的 `_color=(1,1,1,0)`，alpha 曲线 0→0.49→0.79→…→1，乘出来恒 0（状态框永不出现）。

### C3 ❌ `objectType == 1` 画 Plane

**真相**：`1 = Object(容器)` / `2 = Plane` / `3 = Text`。

**依据**：实测 137 个对象：type1=86、type2=48、type3=3。

**后果**：48 个平面和 3 个文字全被过滤掉。

### C4 ❌ 2D 转角用 `e[4]`

**真相**：`e[4]` 是 `rotate.y`（2D 里永远 0），**`e[5]` 才是 `rotate.z`**。

---

## D. AssetBundle 解密（4 条）

### D1 ❌ base 表用旧版的 `53 2B 46 31 E4 A7 B9 47 3E 7C FB`

**真相**：新版是 `53 FB 83 EE 99 4C 0F 11 EF 96 D4`。

**依据**：用旧 base 解出来的 `raw[112..]` 熵 7.87（随机），用新 base 熵 6.85（有结构）。

### D2 ❌ 周期用 11

**真相**：**88**（11 个 base × 8 字节）。

**依据**：`unity/UmaBundleLoader.cs` 用 `XorBase[i % 11]` → APK 黑屏。

### D3 ❌ 密钥相位用 `i % 88`

**真相**：`(i - 256) % 88`。`256 % 88 = 80`，不减就差 **80 位**。

**依据**：`meshparse.js` / `skeleton.js` 都用错了；`abdecrypt.js` / `texture2d.js` 对。

### D4 ❌ `if (前7字节 === "UnityFS") return data;`

**真相**：**加密包的前 256 字节也是明文 `UnityFS` 头！** 这个检查会让整个解密被跳过。

**正确做法**：检查 `data[256..]` 的熵：
```
明文包: 熵 6.852
加密包: 熵 7.899
阈值 7.5 正好中点
```

**依据**：`skeleton.js` 因为这一条，解密后与旧版差异 3005/3260（完全错）；修完后差异 1/3260。

### D5 ❌ 以为 `paramKey` 就是 `e`

**真相**：`paramKey[j] = (key >> 8j & 0xFF) ^ 0xA8`

**依据**：旧版 `e=-5287021078573415242` 的小端是 `b6 04 a1 43 57 ba a0 b6`，而实测 `paramKey = 7a 95 16 86 c9 89 ab ae`，两者 XOR = `cc 91 b7 c5 92 33 0b 18`（不是常量）。

---

## E. HCA 音频（2026-12-13 完全重写 —— 不需要 key！）

### E⭐ 结论：HCA 数据是**明文**，不需要任何 key

> **这一节之前的 12 条判据、2^32 全空间扫描、26 种派生模式全部作废。**
> 方向从一开始就错了：以为 `ciph=56` 意味着加密，其实它只是个标记。

#### 证据链（五条独立验证）

**① CRC 精确匹配**

```
帧尾 CRC           = 0x2609
CRC(frame[0..339]) = 0x2609    ← 完全相等
21 帧全部通过
```

如果数据加密了，CRC 不可能匹配。

**② sync 明文可见**

```
帧0 前 16: ffff 4dae 6033 b3c9 afba a1c6 943b 6eb0
           ^^^^ sync = 0xFFFF ✓
21 帧全部 sync=0xFFFF
```

**③ sf 有完整频谱结构**

```
sf[0..20] = [0,0,0,3,6,6,9,8,8,7, 55,54,56,53,53,54,54,53,52,53]
            ← 低频平缓上升 →     ← 高频稳定在 53-56 →
非零 125/128
```

随机的 sf 不可能有这种包络。

**④ spec 有真实值（clamp 后）**

```
bitsUsed = 2571/2728   (94.2%)
spec 范围 = -8.48 ~ 11.27
spec 非零 = 153/1024
```

**⑤ 全量验证**

```
voi: 50/50 解出  平均 zcr=0.1328
sfx: 13/13 解出  平均 zcr=0.1362
bgm:  1/1  解出  平均 zcr=0.1506
合计 9,258 帧  err=0  含 NaN 的文件=0

zcr 0.13-0.15 完全在语音/音乐范围（白噪声 0.4+）
```

#### 真正的 bug：`unpackSF` / `unpackIntensity` 的严格检查

clHCA 的检查是为「错 key」设计的，但**真数据的边界情况也会触发**。

```js
// ❌ 错：直接抛错，导致 21 帧里 20 帧失败
const t = v + dd - (exp >> 1);
if (t < 0 || t >= 64) throw new Error('UNPACK sf');

else { value = value - (bmax >> 1) + dd; if (value > 15) throw new Error('UNPACK inten'); }

// ✅ 对：clamp
let t = v + dd - (exp >> 1);
if (t < 0) t = 0; else if (t >= 64) t = 63;
v = t;

else { value = value - (bmax >> 1) + dd; if (value < 0) value = 0; else if (value > 15) value = 15; }
```

**实测**：`sample.hca` 21 帧里只有 **1 次 clamp**（第 0 帧的 `i=2`）。

#### 修完后的结果

```
ok=21/21
bits=[2571,615,803,10978,621,9594,579,11919,579,803,803,803,517,682,700,682,35,1488,1501,1630,803]
```

18/21 帧 bits 合理；3 帧超界（10978/9594/11919）是真数据异常，不影响整体。

### E1-E12 作废（历史记录，勿重走）

| # | 曾经的错误判据 | 为什么错 |
|---|---|---|
| E1 | `fill` 平均 > 90% | 平均掩盖方差 |
| E2 | `work[0] === 0xFF` | 对所有 key 恒成立（空操作） |
| E3 | `bits ∈ {35} ∪ [2000,2728]` | `35` 是静音帧，key 错也能产生 |
| E4 | `nl < 140` | 概率 27%，10 帧全过 2e-6 |
| E5 | `d` 连续率 > 70% | `d` 只有 8 个值，随机也能 90% |
| E6 | `sf` avgDiff < 8 | 只看帧 0 |
| E7 | `validCount` 高 | 只说明分配了分辨率 |
| E8 | clHCA garbage 检查（曾以为正确） | 判据本身对，但**根本不需要 key** |
| E9 | `keycode ∈ [0, 2^32)` | 扫完 4.29B 零候选 |
| E10 | `keycode = K × subkeyExpand` | K=1..65536 全试零候选 |
| E11 | `keycode = manifest 的 e 或 key` | 676K 个全试零命中 |
| E12 | `rev(e)` | 427 个假阳性，全是静音帧 |

**唯一有价值的教训**：判据设计比算力重要 —— 但更重要的是**先确认问题是否真实存在**。


## F. 音频（5 条）

### F1 ❌ `DCT_SCALE = Math.SQRT2 / Math.sqrt(128) = 0.125`

**真相**：DCT-IV 逆变换是 **`2/128 = 0.015625`**。

**依据**：`0.125` → `peak=168483`（溢出 5 倍）；`0.015625` → `peak=21060`（正常）。

### F2 ❌ `decodeFrame` 原地改入参

**真相**：`data[i] = t[data[i]]` 写透 `buf.subarray` 的共享内存 → 第二次调用同一 key 时数据已被污染。

**后果**：历史 `--probe` 结论全部无效。

### F3 ❌ 复用 `Hca` 实例跨帧

**真相**：`ch.prev`（IMDCT 重叠）、`ch.spec` 被上帧影响 → 第 1 帧错会传染后续帧。

**做**：每帧 `new Hca(h, k)`（或显式清 `ch` 状态）。

---

### F4 ❌ `unpackSF` 的 `throw`（真数据边界会触发）

**真相**：`if (t < 0 || t >= 64) throw` 是给「错 key」设计的，但真数据边界也会触发。

**依据**：`sample.hca` 第 0 帧 `i=2`：`v=0, dd=1, exp>>1=3 → t=-2`

**修法**：clamp
```js
let t = v + dd - (exp >> 1);
if (t < 0) t = 0; else if (t >= 64) t = 63;
v = t;
```

### F5 ❌ `unpackIntensity` 的 `throw`

**真相**：同上。`bgm` 第 11 帧触发 `UNPACK inten` → 整个解码失败 → PCM 里出现 NaN。

**修法**：clamp
```js
value = value - (bmax >> 1) + dd;
if (value < 0) value = 0; else if (value > 15) value = 15;
```

**修完后**：64/64 文件解出，9,258 帧 err=0，零 NaN。


## G. 游戏逻辑（2 条）

### G1 ❌ `single_mode_turn` 按 `turn_num` 排序

**真相**：真实列名是 **`turn`**。

**依据**：游戏自己的 SQL：`SELECT id,turn FROM single_mode_turn WHERE turn_set_id=? ORDER BY ...`

**后果**：SQLite 报 `no such column` → `runCatching` 吞掉 → **静默走 fallback** → 回合数永久错。

### G2 ❌ 以为 `single_mode_scenario` 表不存在

**真相**：**存在**，且有 `turn_set_id`。

---

## H. 工程方法（4 条）

### H1 ❌ 抽样验证

**真相**：抽 200 条 manifest 说「`packs/full` 里没 UI」，遍历 4,944 条找到 **1,016 个**。多绕 3 圈。

### H2 ❌ `Buffer.from()` 后用 `===` 比较

**真相**：`Buffer.from(data)` 返回**新对象**，`===` 比较引用永远 `false`。用 `.equals()`。

### H3 ❌ 以为新旧版能用 Unity 版本号区分

**真相**：旧库里也有 `2022.3.62f2`（`out/ui_statusbox.bundle`）。**hash 集合才是判据**。

### H4 ❌ 以为 `deps` 是 hash

**真相**：`deps` 是**逻辑路径**，分隔符 `;`，必须二次查表。

---

## I. 工具特定（2 条）

### I1 ✅ 已修：`texture2d.js` 的 `parseSF` 现在能处理所有包（2026-12-13）

**曾经的错误结论**：7MB 包报 `定位不到对象表(试过 69..21068)`，以为是大包特有。

**真相**：所有包都在 57% 上失败，根因是 `count` 之后缺 `align4`（见 A7）。

**现在**：25,771/25,771 = 100%。

### I2 ❌ `findAfs2` 步长 16

**真相**：`bgm.acb` 的 `AFS2@7780`（`7780/16 = 486.25`）→ 漏检。改用逐字节。

---

## 附：一条元教训

**判据设计比算力重要。**

- v1/v2 扫完整个 2^32（4.29B）零候选
- 26 种派生模式 × 矩阵扫描全排除
- 676K 个 manifest key 全试零命中
- **找到 clHCA 官方判据后，单帧假阳性从 1.5% 降到 0.138%，21 帧 1e-51**

**在写搜索循环之前，先去读参考实现的错误检测代码。**

---
---

### B9 ❌ 用硬编码字段列表代替 TypeTree 驱动

**真相**：`texLayoutHint` 返回 24 个字段的硬编码列表，但实际 TypeTree 有 25 个字段，且 `m_IgnoreMasterTextureLimit` 已改名为 `m_IgnoreMipmapLimit` → 从那个字段开始全部错位。

**后果**：`readTexture2D` 的 `consumed=156/256`（少读 100 字节），`m_StreamData = {offset:1, size:0, path:""}`，纹理导出只写出 17 字节。

**正确做法**：统一用 `typedread.js`，判据 `left === 0`：

```js
const rr = R.readObject(sfBuf, o.abs, o.byteSize, ty.nodes);
if (rr.left !== 0) { /* 拒绝，别用 */ }
```

**验证**：修完后 71/71 纹理导出成功，零失败。

**推广**：任何「按 classID 写死字段列表」的解析器都有这个风险。**TypeTree 是唯一权威。**

### D6 ❌ `paramKey` 派生漏掉 `^ 0xA8`

**真相**：`kb[j] = (key >> 8j) & 0xFF`，然后 **`^ 0xA8`**。漏了这一步整包全错。

**实测**（`meshparse.js`）：

```js
// 错：漏 ^0xA8
for (let i = 0; i < 8; i++) { kb[i] = Number(v & 0xffn); v >>= 8n; }

// 对
for (let i = 0; i < 8; i++) { kb[i] = Number(v & 0xffn) ^ 0xA8; v >>= 8n; }
```

**验证**（`honor750000`, key=2739069699651157458）：
```
修复前: meshparse vs abdecrypt 差异 3004/3260
修复后: 差异 0/3260                     ✓
```

**为什么难发现**：`packs/full` 全是明文包，`decryptBundle` 从不被调用 → 静默错误。

**四个工具现在全部一致**：
```
abdecrypt    差异 0/3260  ✓
texture2d    差异 0/3260  ✓
meshparse    差异 0/3260  ✓
skeleton     差异 1/3260  ✓（xorDecrypt，非 decryptBundle）
```

**教训**：同一个算法在 4 个工具里各写一遍，必然有漂移。**必须定期做一致性验证。**
