# TVBox Spider 样本逆向分析：保护壳还原与核心算法

> 分析对象：`web/spider-samples/` 下三份安卓 TVBox `type=3` 爬虫包（2026-12-02 采集）
> 分析日期：2026-12-02
> 配套工具：`tools/unpack_guard.py`、`tools/deobf_feimao.py`
> 配套反编译节选：`decompiled/`

---

## 0. 结论摘要（TL;DR）

| 样本 | 保护方式 | 还原结果 |
| --- | --- | --- |
| **肥猫** | 无壳，`classes.dex` 明文 | 直接取得 2,424,412 字节 DEX，46 个爬虫类 |
| **饭太硬** | `classes.dex` 引导层 + `libftyguard.so` + `ftyshinidie.guard` | 壳算法 = **字节替换 `1↔6`、`2↔5` + raw deflate**；还原出 2,686,200 字节 DEX |
| **王二小** | `classes.dex` 引导层 + `libwexguard.so` + `wexshinidie.guard` | 壳算法 = **256 字节替换表（S-box）+ raw deflate**；还原出 2,146,416 字节 DEX |

三份 JAR 的实际业务代码全部拿到并已用 jadx 反编译（合计约 2,500 个 Java 文件）。本报告把其中**可复用于 Web 的核心算法**单独拆出来：

1. **TVBox 配置文件解码**（Base64 隐写 / `2423…2324…` AES-CBC / `;pk;` AES-ECB）——Web 端 v0.7.0 可直接实现。
2. **肥猫的字符串 XOR 混淆器**与 **App99 / App3Q 两套 App 协议**（AES-256-CBC + IV 前置 + SHA-256 签名）。
3. **王二小的 WexAppV7 协议**（服务端 crypto 代理：`api.txt` AES-CBC 解密 → `crypto.php` config/encrypt/decrypt → `/v7/logs` 业务请求；已对线上接口验证成功）。
4. **王二小 WexAi\* 系签名**（时间种子随机串 `sign/ssid/token` + 10 字符分段反转的 Base64 变体）。
5. **饭太硬 Fy 爬虫**（`maihaolian.com` 的首页/搜索/详情/播放与验证码流程）。
6. **引导层与真实类绑定规则**：配置里的 `csp_XxxGuard` → 壳内 `XxxGuard` → 载荷内 `Xxx`（去掉 `Guard` 后缀）。

> **Web 可行性结论**：配置解码、字符串解码、请求签名、crypto 代理协议、站点 HTTP 接口都可以用 TypeScript 直接复刻；**不要试图在 Node.js 里执行 DEX**。任意新 JAR 的壳解包依赖 ARM 原生代码（本样本的表是逐样本恢复的），长期方案仍是 v0.7.0 规划的 Android JAR 桥接；已知协议的站点可以走原生 TS 实现。

---

## 1. 样本与文件作用（与 README 对照）

```text
spider-samples/
├── fantaiying/  饭太硬.jar (1.3 MB, md5 fa149671d3bfb3a718b98c77f47cef45)
│   ├── classes.dex                 37 KB 引导层（Init / DexNative / 49 个 *Guard 包装类）
│   └── assets/
│       ├── ftyguard_v7.so          86 KB  ARMv7 原生壳
│       ├── ftyguard_v8.so         102 KB  ARM64 原生壳（JNI_OnLoad 注册 8 个 native 方法）
│       └── ftyshinidie.guard      1.2 MB  受保护载荷（字节替换后的 ZIP + raw deflate）
├── wangerxiao/  王二小.jar (1.0 MB, md5 231915407140da7d4319728bf4266174)
│   ├── classes.dex                 39 KB 引导层（Init / DexNative / ~100 个 *Guard）
│   └── assets/
│       ├── wexguard_v7.so          47 KB  ARMv7 原生壳
│       ├── wexguard_v8.so          49 KB  ARM64 原生壳（JNI_OnLoad 注册 3 个 native 方法）
│       └── wexshinidie.guard      963 KB  受保护载荷（S-box 替换后的 ZIP + raw deflate）
└── feimao/      肥猫.jar (1.1 MB, md5 5c98ab9adb1c5ae8aecc03749fc007fb)
    ├── classes.dex                2.3 MB  完整业务 DEX（无壳）
    └── assets/push.html           3.6 KB  局域网推送页面
```

README 对文件用途的判断是正确的，补充两点：

* `.guard` 本身不是标准 ZIP（缺少中央目录），而是**只保留 ZIP 本地文件头 + deflate 流**的裁剪格式；解出后能看到条目名就是 `classes.dex`。
* 引导层 `classes.dex` 里的 `*Guard` 只是**委托壳**：`XxxGuard extends BaseSpiderGuard`，所有 `homeContent/categoryContent/...` 都转发给 `Init.getSpider(getClass().getName())` 返回的真实对象。真实类在载荷 DEX 中，名字是去掉 `Guard` 后的 `Xxx`。

---

## 2. 保护壳还原（可复现）

### 2.1 饭太硬（fantaiying）

**引导层**（`classes.dex`，37 KB）：

* `com.github.catvod.spider.DexNative` 声明 8 个 native 方法：
  `proxyInvoke`、`getSpider`、`getLoader`、`encrypt`、`decrypt`、`native_ting_md5`、`calcResult`、`noxSign`。
* `Init.init(Context)` → `DexNative.getLoader(context)`；`Init.getSpider(name)` → `DexNative.getSpider(loader, name)`。
* `DexNative` 的静态块把 `assets/ftyguard_v7.so` / `v8.so` 释放到 `cacheDir/.ftyfnw<随机串>`，`System.load()`。

**壳 .so**：`ftyguard_v8.so` 为 OLLVM 8.0.0 混淆的 AArch64 ELF，导出 `JNI_OnLoad`，三个 `.datadiv_decode*` 初始化函数在启动时解密 `.data` 中的字符串/常量。其 JNINativeMethod 表（`.data` 0x19008 起）为：

| 方法 | v8 地址 |
| --- | --- |
| proxyInvoke | `0xd4bc` |
| getSpider | `0x12fac` |
| getLoader | `0x13bc8` |
| encrypt | `0xde30` |
| decrypt | `0xe90c` |
| native_ting_md5 | `0x108fc` |
| calcResult | `0x11488` |
| noxSign | `0xfc10` |

**`getLoader` 的 Java 调用序列**（用 Unicorn 伪造 JNIEnv 跟踪得到）：

1. `context.getCodeCacheDir()` → `.../code_cache`；
2. 创建 `.../sharedb/config.jar` 并清理旧文件；
3. `Init.classLoader().getResourceAsStream("assets/ftyshinidie.guard")`；
4. 每次 `read(byte[8192])` → native 原地变换 → `FileOutputStream.write`；
5. `new DexClassLoader(.../config.jar, ..., Init.classLoader())` 返回。

**载荷变换**（关键）：对 guard 文件**逐字节**做替换，只有 4 个值发生变化：

```text
1 -> 6
6 -> 1
2 -> 5
5 -> 2
其余字节不变
```

等价写法：`if (b in {1,2,5,6}) b ^= 7`。
替换后的文件以 `PK\x03\x04` 开头，本地文件头：

* 条目名 `classes.dex`，压缩方法 8（deflate）
* CRC `0x1c580459`，压缩大小 `1,276,094`，解压大小 `2,686,200`
* 缺少中央目录，但数据流完整

直接 raw-inflate 即得 DEX：

```text
长度 2,686,200
CRC32 0x1c580459（与 ZIP 头一致）
MD5   5c4a3be6a3e795b0fa03ba21f82c9273
```

复现命令：

```bash
python3 tools/unpack_guard.py fantaiying/饭太硬.jar -o /tmp/out
# -> /tmp/out/fantaiying-classes.dex
```

> 注：该 4 值替换是**本样本实测结果**，实现见 `tools/unpack_guard.py::fty_sub`。它很可能就是“饭太硬”这一版壳的固定变换，但不同版本是否变化未验证。

### 2.2 王二小（wangerxiao）

**引导层**：同样是 `Init` + `DexNative`，但 native 方法只有 3 个：`proxyInvoke`、`getSpider`、`getLoader`。`getLoader` 的 Java 流程与饭太硬几乎一致，输出文件为 `.../sharedb/config.db`，读取 `assets/wexshinidie.guard`。

**壳 .so**：`wexguard_v8.so`，OLLVM 混淆，导出 `JNI_OnLoad`，`.data` 中 JNINativeMethod 表：

| 方法 | v8 地址 |
| --- | --- |
| proxyInvoke | `0x4634` |
| getSpider | `0x4f90` |
| getLoader | `0x5894` |

**载荷变换**：整份 guard 经过一个 **256 字节全排列替换表**。对本样本逐字节恢复出的 S-box 为（hex，下标即输入字节）：

```text
af2f2b2eab2dac2cadaeaa2aa929a828a727a626a525a424a323a222a121a020
bf3fbe3ebd3dbc3cbb3bba3ab939b838b737b636b535b434b333b232b131b030
8f0f8e0e8d0d8c0c8b0b8a0a8909880887078606850584048303820281018000
9f1f9e1e9d1d9c1c9b1b9a1a9919981897179616951594149313921291119010
ef6fee6eed6dec6ceb6bea6ae969e868e767e666e565e464e363e262e161e060
ff7ffe7efd7dfc7cfb7bfa7af979f878f777f676f575f474f373f272f171f070
cf4fce4ecd4dcc4ccb4bca4ac949c848c747c646c545c444c343c242c141c040
df5fde5edd5ddc5cdb5bda5ad959d858d757d656d555d454d353d252d151d050
```

替换后的文件同样是 `PK\x03\x04` 本地头：

* 条目 `classes.dex`，flags `0x0808`（第 3 位 data descriptor + UTF-8）
* 本地头中的 CRC/大小字段为 0，真实值在 deflate 流后的 data descriptor：
  `PK\x07\x08` + CRC `0x34184aa3` + 压缩大小 `869,758` + 解压大小 `2,146,416`

raw-inflate 后得到：

```text
长度 2,146,416
CRC32 0x34184aa3（与 data descriptor 一致）
MD5   0a0ad6578ac62816f69d37ece7712fa3
```

复现命令：

```bash
python3 tools/unpack_guard.py wangerxiao/王二小.jar -o /tmp/out
# -> /tmp/out/wangerxiao-classes.dex
```

> **重要限制**：该 S-box 在 .so 的 `.data/.rodata` 中并不以明文存在（我们搜索过原表与逆表都没有命中），是 `getLoader` 运行时生成的。因此换一份新的 `.guard` 不能保证复用同一张表；需要重新跑原生加载器（Android 桥接）或做 ARM 模拟。本表只对当前样本有效。

### 2.3 肥猫（feimao）

无壳。`肥猫.jar` 内 `classes.dex` 就是完整实现，jadx 可直接反编译（794 个 Java 文件），另有 `assets/push.html` 是局域网推送页。

复现命令：

```bash
python3 tools/unpack_guard.py feimao/肥猫.jar -o /tmp/out
# -> /tmp/out/feimao-classes.dex  (md5 fb17986e2a89ed63c00cc5cfa05e483d)
```

### 2.4 引导层 → 载荷的类绑定规则

以王二小配置 `newwex.json` 为证：95 个站点全部写成 `"api": "csp_XxxGuard"`。链路为：

```text
配置 api = csp_WexAppV7Guard
  → JarLoader 加载引导层 com.github.catvod.spider.WexAppV7Guard
  → BaseSpiderGuard 构造时调用 Init.getSpider("com.github.catvod.spider.WexAppV7Guard")
  → DexNative.getSpider(DexClassLoader, name)  （native）
  → 载荷中查找 com.github.catvod.spider.WexAppV7（去掉 "Guard"）
  → 所有 Spider 方法转发给真实对象
```

所以：**看到配置里的 `csp_<X>Guard`，真实实现就是载荷里的 `<X>` 类**。这也是 Web 端做站点清单/适配时的映射规则。

---

## 3. 三个样本的真实爬虫清单

### 3.1 饭太硬：49 个 `*Guard`

```text
AiDj Aliso Alllive Anime1 App99 Appgz AppSx AppTT AppYsV2 Auete Bili BpanSo
Bttwoo Dm84 Doubao DouDou FirstAid Fy Hanquan Hmys Huashu JPJ Jpys JumiTv
Kanqiu KkSs Libvio LiveGz MaiDuiDui Music MyDrive NewCz Nmyswv Push S_zps
Seedhub Sir88 SixV Sssp T4 UuSs WebDAV WoGG YCyz YGP Youtube YpanSo YueTing
```

对应载荷类去掉 `Guard`，另含 `C0048…C0063`（控制流/字符串混淆辅助类）、`InitOrigin`、`ProxyOrigin`、`DexNative` 等。

### 3.2 王二小：107 个 `*Guard`，配置 95 个站点

`newwex.json` 中按使用频次：

| 次数 | api | 说明 |
| --- | --- | --- |
| 7 | `csp_BiliGuard` | B 站合集/戏曲/歌曲/教育等，ext 内是 JSON 列表地址 |
| 6 | `csp_WexAppV7Guard` | 大师兄/粉猪/追剧达人/小柚子/蒙太奇/小黄人，ext 为 `{"config":"AppV7Xxx"}` |
| 2 | `csp_NewDouBanGuard` | 豆瓣榜单入口 |
| 1×86 | 其余 86 个类 | 短剧/动漫/听书/音乐/儿歌/体育/网盘搜索/Emby/WebDAV/AList 等 |

`WexAppV7` 的 6 个站点共用同一套 crypto 代理协议，只是 `ext.config` 不同；这是“一个算法覆盖 6 个站点”的典型。

### 3.3 肥猫：46 个爬虫类

```text
AppFQ Qfeng Wwys WangPan GoProxy Jiaozi Xlys YGP MiSou Kanqiu TingBook
DuoDuoTv AppDrama Kugou AppGet Duopan Jianpian Douban XBPQ App99 Gulu
AppDrama2 SaoHuo AppRJ Dm84 Tvyb Bili Push Market Gz360 Ali Czsapp
PanMarket Jpys Hxq AList Alllive GuaziTY AppYsV2 JSDemo AppQi App3Q
AppYQK FirstAid PanSearch SP360
```

肥猫的特点是大量 App 站共用同一套模板（`AppYsV2`、`App99`、`App3Q` 等），差异只在 ext 中的 host/密钥/签名盐。**先实现模板，再填配置**，比逐站抓 HTML 划算。

---

## 4. 核心算法拆解

### 4.1 TVBox 配置解码（Web 可直接用）

三种格式在安卓端 `ApiConfig.FindResult` / `configUrl` 中实现（本仓库 `android/app/src/main/java/com/github/tvbox/osc/api/ApiConfig.java`），与具体 JAR 无关，属于 TVBox 通用格式：

1. **`;pk;` 密钥**：配置 URL 形如 `http://host/config.json;pk;1234567890abcdef`。`;pk;` 前的部分是真实 URL，后面是 AES key。
2. **Base64 隐写**（饭太硬用的就是这种）：正文中出现 `[A-Za-z0-9]{8}\*\*` 标记；从标记位置 +10 个字符开始，剩余内容做标准 Base64 解码，得到明文 JSON。`getImgJar` 用同一规则可从图片正文里取出一个 JAR（Base64）。饭太硬把配置藏在导航页/图床返回体里，正是这个格式。
3. **`2423…2324…` 十六进制 + AES-CBC**（肥猫这类“AES-128-CBC 十六进制”常见）：
   * 去掉所有空白；
   * 取 `indexOf("2324")+4` 到 `len-26` 之间的子串作为密文 hex；
   * 对整个 hex 串做 hex 解码再按 UTF-8 转字符串并小写；
   * key = `$#` 与 `#$` 之间的文本右补 `0` 到 16 字节；
   * iv = 解码文本最后 13 个字符右补 `0` 到 16 字节；
   * AES-128-CBC / PKCS7 解密。
4. **`;pk;` 回退**：内容是 hex，key 右补 `0` 到 16 字节，AES-128-ECB / PKCS7 解密。

TypeScript 参考实现（Node 18+）：

```ts
import crypto from 'node:crypto';

const rightPad = (s: string, ch: string, len: number) => {
  s = s.trim();
  return s.length >= len ? s.slice(0, len) : s + ch.repeat(len - s.length);
};

const ecbDecrypt = (hex: string, key: string) => {
  const d = crypto.createDecipheriv('aes-128-ecb', Buffer.from(rightPad(key, '0', 16)), null);
  d.setAutoPadding(true);
  return Buffer.concat([d.update(Buffer.from(hex, 'hex')), d.final()]).toString('utf8');
};

export function decodeTvBoxConfig(body: string, pk?: string): string {
  let content = body;

  // 1) Base64 隐写：8 位字母数字 + **
  const marker = content.match(/[A-Za-z0-9]{8}\*\*/);
  if (marker?.index !== undefined) {
    content = Buffer.from(content.slice(marker.index + 10), 'base64').toString('utf8');
  }
  content = content.trim();
  try { JSON.parse(content); return content; } catch { /* continue */ }

  // 2) 2423 格式：hex -> 文本内含 $#key#$，前 16 字节 IV 由末尾 13 字符补齐
  if (content.startsWith('2423')) {
    content = content.replace(/\s+/g, '');
    const data = content.slice(content.indexOf('2324') + 4, content.length - 26);
    const text = Buffer.from(content, 'hex').toString('utf8').toLowerCase();
    const key = rightPad(text.slice(text.indexOf('$#') + 2, text.indexOf('#$')), '0', 16);
    const iv = rightPad(text.slice(-13), '0', 16);
    const d = crypto.createDecipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(iv));
    return Buffer.concat([d.update(Buffer.from(data, 'hex')), d.final()]).toString('utf8');
  }

  // 3) ;pk; 回退：hex + AES-ECB
  if (pk && !content.startsWith('{')) return ecbDecrypt(content, pk);
  return content;
}
```

> 以上与安卓实现逐行对应；`2423` 分支的“hex 解码后再当文本”看起来绕，但这是原始逻辑（`$#` 的 ASCII 编码正好是 `2423` / `2324`）。

### 4.2 肥猫：字符串 XOR 混淆器

肥猫 DEX 把常量写成：

```java
com.github.catvod.spider.merge.p000a.a.a(new byte[]{...}, new byte[]{...})
```

实现（`merge/p000a/a.java`）：

```java
public static String a(byte[] data, byte[] key) {
    int k = 0;
    for (int i = 0; i < data.length; i++) {
        if (k >= key.length) k = 0;
        data[i] = (byte) (data[i] ^ key[k]);
        k++;
    }
    return new String(data);   // UTF-8
}
```

即 `out[i] = data[i] ^ key[i % key.length]`。全量解码 8,545 处调用后，App 站的 host、AES key、签名盐、接口路径全部可读。`tools/deobf_feimao.py` 就是做这件事。

示例（App3Q，解码后）：

```text
appKey      = SF-C3B2B41F6EFFFF9869176CF68F6790E8F07506FC88632C94B4F5F0430D5498CA
package     = com.sunshine.tv
secret      = SK-thanks
version     = 4
signFormat  = finger=%s&id=%s&nonce=%s&sk=%s&time=%s&v=%s
```

> 同一族里还有 `merge.p001b.t.a(data, key, StringBuilder, ...)` 等“追加到 StringBuilder”的包装，底层仍是同一个 XOR；部分 helper 类（`C0048…C0063`）另有控制流平坦化和短整型数组字符串，需要时再单独还原。

### 4.3 肥猫：App99 协议（AES-256-CBC + IV 前置 + SHA-256）

这是肥猫里最完整的一套 App 协议模板，`App99` 的 ext 提供：
`host`、`name`、`buildSignature`、`buildNumber`、`versionName`、`package`、`uuid`、`ua`、`version`、`LoginPath`。

**请求加密**（`App99.b`）：

```text
plain   = UTF-8(JSON body)
key     = UTF-8(uuid.replace("-", ""))          // 32 字节 -> AES-256
iv      = 随机 16 字节
ct      = AES/CBC/PKCS5(plain, key, iv)
body    = Base64(iv || ct)                      // Android Base64.NO_WRAP
```

**响应解密**（`App99.a`）：

```text
raw     = Base64Decode(body)
iv      = raw[0..16]
ct      = raw[16..]
plain   = AES/CBC/PKCS5Decrypt(ct, key, iv)
if (plain 是 gzip) plain = gunzip(plain)
```

**签名**（`App99.f`）：

```text
sign = SHA256(`${body}:${timestamp}:${nonce}:${userToken}`).hex
```

其中 `userToken` 来自登录（`this.b`，初始为空）；登录请求体里还会带
`version/buildNumber/package/buildSignature/install/update` 等 App 指纹。

**关键接口**（字符串解码所得）：

```text
POST {host}/app/systemInit        初始化/登录，返回 user_token
POST {host}/app/userInfo          用户信息（默认 LoginPath）
POST {host}/vod/search            搜索
POST {host}/vod/detail            详情
POST {host}/app/vodParser         播放解析
```

请求头：

```text
User-Agent: ext.ua（默认 Chrome 151 UA）
Accept: application/json
Content-Type: application/json
client_type: android
uuid: ext.uuid
timestamp: 秒级时间戳
nonce: 16 字节随机数的 Base64（NO_WRAP）
sign: 上文 SHA-256
version: ext.version
api_version: v1
```

TypeScript 参考：

```ts
import crypto from 'node:crypto';
import { gunzipSync } from 'node:zlib';

const sign = (body: string, ts: string, nonce: string, token: string) =>
  crypto.createHash('sha256').update(`${body}:${ts}:${nonce}:${token}`).digest('hex');

export function encryptApp99(json: string, uuid: string) {
  const key = Buffer.from(uuid.replace(/-/g, ''), 'utf8');   // 32B
  const iv = crypto.randomBytes(16);
  const c = crypto.createCipheriv('aes-256-cbc', key, iv);
  return Buffer.concat([iv, c.update(json, 'utf8'), c.final()]).toString('base64');
}

export function decryptApp99(body: string, uuid: string) {
  const raw = Buffer.from(body, 'base64');
  const key = Buffer.from(uuid.replace(/-/g, ''), 'utf8');
  const d = crypto.createDecipheriv('aes-256-cbc', key, raw.subarray(0, 16));
  let out = Buffer.concat([d.update(raw.subarray(16)), d.final()]);
  if (out[0] === 0x1f && out[1] === 0x8b) out = gunzipSync(out);
  return out.toString('utf8');
}
```

> 注意：Java `SecretKeySpec` 接受 32 字节 key，等价 AES-256。若某些站的 uuid 不是 32 字符，需要按实际长度落到 AES-128/192。

### 4.4 肥猫：App3Q 协议（每请求签名）

`App3Q` 是一个更“轻”的模板：固定 App 密钥 + 每请求时间/随机数签名，不加密 body。

```text
appKey  e = SF-C3B2B41F6EFFFF9869176CF68F6790E8F07506FC88632C94B4F5F0430D5498CA
package f = com.sunshine.tv
secret  g = SK-thanks
version h = 4
base      = init 的 ext（默认 https://qqqys.com）
time      = 秒级时间戳
nonce     = String(new Random().nextInt(999) + 1)
sign      = SHA256(`finger=${e}&id=${f}&nonce=${nonce}&sk=${g}&time=${time}&v=${h}`)
            .toString('hex').toUpperCase()
```

请求头：

```text
user-agent: okhttp/4.12.0
x-ave: 4
x-aid: com.sunshine.tv
x-time: <time>
x-nonc: <nonce>
x-sign: <sign>
x-device-id:    0b4328287a5d953e
x-device-brand: OnePlus
x-device-model: HD1900
x-update-id:    73dc2ffc-8350-c022-fac9-da982c95f513
```

接口：`/api.php/app/index/home`、`/api.php/app/...` 系列（解码后的字符串见 `decompiled/feimao/App3Q.java`）。这套算法在肥猫多个 App 站中是同一模板，只需替换 ext/常量。

### 4.5 王二小：WexAppV7 协议（服务端 crypto 代理，已线上验证）

`WexAppV7` 覆盖配置里 6 个站点。它不在客户端做站点加解密，而是把加解密委托给配置下发的 `crypto.php`：

1. **取控制端地址**：内置三个 `api.txt` 镜像（`upload.baicanuc.cn`、`ossduo.baicanuc.cn`、`9280.kstore.vip`），并发测速取最快。
   `api.txt` 内容是 AES-128-CBC(PKCS5) + Base64：

   ```text
   key = "nifanbianyikeyia"
   iv  = "keyijiangjiudian"
   明文 = http://103.36.222.35:9595/
   ```

   客户端再拼出 `base = <api.txt 明文去尾斜杠> + "/wexfnwshinidie"`。

2. **取站点配置**：

   ```http
   GET {base}/appv7/crypto.php?action=config&key=AppV7Dsx
   ```

   线上实测返回（节选）：

   ```json
   {"data":{"key":"AppV7Dsx","name":"大师兄","home_url":"https://dsxys.com/",
   "host":"http://app2.dsx.ac/ndsx.php","version":"4.0.0","version_number":"4000",
   "pk_id":"com.qdsj.zxt.hzjc","build_time":"1786613938967",
   "sign_md5":"56a4bb80bd67422e9c5b48f003d445c8","apk_length":"59954699",
   "parse_key":"DSX","platform":"android","platform_version":"TP1A.220624.014",
   "user_agent":"Dart/3.11 (dart:io)"}}
   ```

3. **请求加密**（`crypto.php?action=encrypt`）：

   ```http
   POST {base}/appv7/crypto.php?action=encrypt
   Content-Type: application/json

   {"key":"AppV7Dsx","raw":"{\"method\":\"nav\",\"data\":{},\"csrf\":1234567890}"}
   ```

   返回 `{"body":"<密文>"}`。**注意：加密在服务端完成，客户端不需要知道站点 AES 密钥。**

4. **业务请求**：

   ```http
   POST {host}/v7/logs
   user-agent: <config.user_agent>
   version: <config.version>
   version-number: <config.version_number>
   pk-id: <config.pk_id>
   build-time: <config.build_time>
   platform: <config.platform>
   platform-version: <config.platform_version>
   content-type: text/plain
   content-length: <body 长度>
   host: <host 的 authority>

   <encrypt 返回的 body>
   ```

   线上实测 `http://app2.dsx.ac/ndsx.php/v7/logs` 返回 HTTP 200；因缺少完整 App 设备/签名校验，业务层回 `{"code":999,"msg":"请求验证失败"}`，但协议链路已验证。

5. **响应解密**（`crypto.php?action=decrypt`）：

   ```json
   {"key":"AppV7Dsx","raw":"<响应文本>"}
   ```

   返回 `{data: ...}` 或 `{text: "..."}`；若响应本身是 JSON 则直接使用。

6. **action 集合**：`config`、`encrypt`、`decrypt`、`nav`、`video_list`、`video_detail`、`search`、`parse_decrypt` 等。

7. **播放地址解密**（客户端本地完成）：详情返回的 `vod_url_with_player` 每个元素是
   `Base64( AES-ECB/PKCS5( JSON, key="0123456789abcdef" ) )`；解出：

   ```json
   {"code":"...","url":"...","parse_api":"...","extra_parse_api":"...",
    "parse_secret":false,"headers":"...","core_params":[...]}
   ```

   然后按 `parse_api` 走解析链，或 `url` 直接播放。详情请求还会带
   `sign_md5 / apk_path / apk_length` 三个 App 指纹字段。

> Web 端实现这套协议不需要逆向站点加密：只要复刻 `crypto.php` 客户端流程即可。`api.txt` 的 AES key/iv 是硬编码的，可直接用。
> 已把 `merge/i/a.java`、`merge/n/a.java`、`merge/r0/a.java`、`merge/b0/f.java` 放入 `decompiled/` 供对照。

### 4.6 王二小：WexAi\* 签名（独播库等）

以 `WexAiDuBoKu` 为例（`https://api.dbokutv.com`）：

**签名查询串**（`g()`）：

```text
t   = floor(now / 1000)
sign  = randomString(60, seed = t + 60 + t, alphabet 33)
token = randomString(38, seed = t + t + 38, alphabet 88)
ssid  = Base64( interleave( (100000000 + n) + (900000000 - n), String(nowMs) ) ).replace("=", ".")
        n = new Random(t).nextInt(800000000) % 800000001
返回 "?sign=" + sign + "&ssid=" + ssid + "&token=" + token
```

字母表：

```text
33: 0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ
88: XYZ0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVW
```

`Random(seed)` 是 Java `java.util.Random`（48 位 LCG）；如果要和客户端完全一致，需要实现同款 LCG。若服务端只校验格式/时间窗口，普通随机串也可。

**自定义 Base64 解码**（`a(String)`，用于播放地址 `HId`）：

```text
每 10 个字符为一组，组内字符反转；
把 "." 替换为 "="；
标准 Base64 解码 -> UTF-8
```

**接口**（全部在 URL 后拼 `g()`）：

```text
GET  /home                                          首页
GET  /vodshow/{cateId}-{area}-{by}-{class}-{lang}----{page}---{year}
GET  {detailId}                                     详情（id 本身是路径）
GET  /vodsearch?wd={kw}                             搜索
GET  {playId}                                       播放，返回 HId
```

播放头：`User-Agent: Chrome 140`、`Origin: https://w.duboku.io`、`Referer: https://w.duboku.io/`。
`WexAiGuaZi`、`WexAiYueYue`、`WexAiHanXiaoQuan` 等同类站点的结构基本一致，差异在 host/字母表/字段名。

### 4.7 饭太硬：Fy（maihaolian.com）

`Fy` 是饭太硬的主站爬虫，纯 HTTP + HTML 解析，不涉及加密：

* 站点：`https://maihaolian.com`
* 首页：`init` 先请求站点根路径，把返回的 JSON 键值存入 `yq`（动态配置）；分类/筛选由 `Gc()` 在本地拼装。
* 搜索：`/cupfox-search/-------------.html?wd=<URL 编码关键词>`
* 详情：`/detail/<id>.html`；播放：`/play/<id>.html`
* 播放解析：先 `Gd(id, flag)`，失败再 `v3(id, flag)`，最后回退到 `mplayer.php` 解析地址：
  * `https://zzrs.mfdyvip.com/player/mplayer.php`
  * `https://fgsrg.hzqingshan.com/player/mplayer.php`
* 反爬：页面出现 `captcha.php?type=verify` 或“系统安全验证”时，走验证码流程：
  1. `GET https://maihaolian.com/captcha.php?type=code&r=<ms>` 取 `{cookie, code}`；
  2. 对 code 的 4~6 位做候选切分，`POST https://maihaolian.com/captcha.php?type=verify`，form 字段 `check=<候选>`；
  3. 带 `Referer/Origin/x-requested-with: com.hiker.youtoo`，成功标志 `"code":1` 或“验证成功”。
* `Fy` 的播放缓存：`(id + "_" + flag)` → 结果，90 秒内复用。

> 这类站点没有可复用的加密协议，属于 HTML 解析工作量；Web 端如果要做，建议用通用 `cheerio` 解析器 + 站点配置，而不是把 Java 逐行翻译。

### 4.8 其他值得注意的类

* **Bili**（三个样本都有）：B 站资源聚合。王二小的 `Bili` 依赖 ext 里的 JSON 列表（合集/戏曲/歌曲/教育等），播放走 B 站接口/直链。
* **PanConfig / MyPan**（王二小）：网盘配置中心与“我的网盘”，体量很大（3523 / 1656 行），主要是网盘账号、分享链接、转存逻辑，不是单一算法。
* **Gulu**（肥猫）：包含 PB 解析与 `GuluCrypto`，是肥猫里另一套加密工具集。
* **FeimaoPack**（肥猫）：配置包/推送相关（ZIP 解包、排除 `META-INF`/`.DS_Store` 等），与爬虫协议无关。
* **YueTingCrypto / TweetNaclFast**（饭太硬）：听书站的加密与 NaCl 实现，按需再拆。

---

## 5. Web 端复用建议

### 5.1 可直接移植（纯 TypeScript）

| 能力 | 来源 | 说明 |
| --- | --- | --- |
| TVBox 配置解码 | `ApiConfig.FindResult` | Base64 隐写 / `2423` AES-CBC / `;pk;` AES-ECB；Node `crypto` 即可 |
| 字符串 XOR 解码 | 肥猫 `merge.p000a.a.a` | 只用于离线分析/生成常量表，运行时不需要 |
| App99 协议 | 肥猫 `App99` | AES-256-CBC + IV 前置 + SHA-256 签名，依赖 ext 参数 |
| App3Q 协议 | 肥猫 `App3Q` | 固定密钥 + 时间/nonce SHA-256，最容易移植 |
| WexAppV7 协议 | 王二小 `WexAppV7` + `merge/i/a` | 服务端 crypto 代理，客户端只负责 HTTP 编排 |
| WexAi\* 签名/解码 | 王二小 `WexAiDuBoKu` 等 | 时间种子随机串 + 自定义 Base64 |
| Fy 解析流程 | 饭太硬 `Fy` | 需要 HTML 解析与验证码处理 |

### 5.2 不能直接移植（需要安卓环境）

* **DEX 执行**：Node 无法加载 Dalvik 字节码；不要尝试 `dex2jar` + JVM，依赖 `android.*`/OkHttp/WebView 的类会失败。
* **`.so` 壳解包**：`getLoader` 依赖 ARM64/ARMv7 Bionic + JNI；本次是在 macOS 上用 Unicorn 伪造 JNIEnv 模拟执行才拿到的。Node 里没有等价能力。
  * 已知样本可以用 `tools/unpack_guard.py` 的表直接解；
  * 新样本 / 新版本需要 Android 桥接（仓库 `android/` 的 `JarLoader` + HTTP Spider Bridge，即 v0.7.0 的方案）。

### 5.3 推荐路线

1. **先做配置层**：把 `decodeTvBoxConfig` 接进 `web/server/services/config.ts`，让饭太硬/肥猫的配置可以被导入（只取其中 `type=1` 的 JSON 源也能立刻用）。
2. **再做高频协议**：按站点数量排序，先 `WexAppV7`（6 站）→ `WexAi*`（12 站）→ 肥猫 App 模板（App99/App3Q 等）→ `Fy`（1 站，但工作量大）。
3. **其余站点**：保留 Android JAR 桥接兜底，不在 Web 里逐站复刻。

---

## 6. 复现步骤

```bash
# 1. 解包三份样本（纯标准库）
python3 tools/unpack_guard.py fantaiying/饭太硬.jar -o /tmp/spiders
python3 tools/unpack_guard.py wangerxiao/王二小.jar -o /tmp/spiders
python3 tools/unpack_guard.py feimao/肥猫.jar -o /tmp/spiders

# 2. 反编译（需要 jadx，输出到临时目录）
jadx -d /tmp/spiders/src-fty --no-res --no-imports /tmp/spiders/fantaiying-classes.dex
jadx -d /tmp/spiders/src-wex --no-res --no-imports /tmp/spiders/wangerxiao-classes.dex
jadx -d /tmp/spiders/src-fm  --no-res --no-imports /tmp/spiders/feimao-classes.dex

# 3. 肥猫字符串去混淆（生成可读副本）
python3 tools/deobf_feimao.py /tmp/spiders/src-fm /tmp/spiders/src-fm-deobf

# 4. 只看某个类的解码字符串
python3 tools/deobf_feimao.py /tmp/spiders/src-fm --report
```

校验值（用于确认解包结果一致）：

| 文件 | 长度 | CRC32 | MD5 |
| --- | --- | --- | --- |
| 饭太硬 载荷 DEX | 2,686,200 | `0x1c580459` | `5c4a3be6a3e795b0fa03ba21f82c9273` |
| 王二小 载荷 DEX | 2,146,416 | `0x34184aa3` | `0a0ad6578ac62816f69d37ece7712fa3` |
| 肥猫 DEX | 2,424,412 | `0x50d9367e` | `fb17986e2a89ed63c00cc5cfa05e483d` |

---

## 附录 A：王二小 95 站点 × api 对照（节选）

完整清单可从 `newwex.json` 解析；按 api 聚合如下（`csp_` 前缀省略）：

```text
BiliGuard ×7            WexAppV7Guard ×6         NewDouBanGuard ×2
PanConfigGuard ×1       MyPanGuard ×1            PushGuard ×1
AiNewHuaJuanGuard …     AiNewZhiZhenGuard ×20    AiPan1MeGuard
WexAiHanXiaoQuanGuard … WexAiIkanBotGuard ×12    WexFengYe4KGuard
LiveAiHuYa/DouYu/BiLiGuard ×3                     ManJuAi* ×5
DuanJuAi* ×4            AnimeAi*/AnimeXiFanGuard ×4   Book*/Music*/Children* ×12
SportAi* ×6             SoAi*/SoKaKaGuard ×6      FakeAi115ShareGuard
EmbyGuard/EmbyDiyGuard  AListGuard/WebDAVGuard/DiyVodGuard
BiliYsGuard
```

`WexAppV7Guard` 的 6 个 `ext` 分别是：

```text
{"config":"AppV7Dsx"}  {"config":"AppV7Fz"}  {"config":"AppV7Zjdr"}
{"config":"AppV7Xyz"}  {"config":"AppV7Mtq"} {"config":"AppV7Xhr"}
```

## 附录 B：原生方法表与关键字符串

* 饭太硬 `ftyguard_v8.so`：8 个 native 方法（见 2.1 表），`.data` 解密后可见
  `fantaiying921`、`J9gSpfUlzYxE8Hn5IXiGaD2jVMrwAm0K`、`%Y%m%d`、
  `assets/ftyshinidie.guard`、`com.github.catvod.spider.ProxyOrigin` 等。
* 王二小 `wexguard_v8.so`：3 个 native 方法（见 2.2 表），`.data` 解密后可见
  `libDexNative.so`、`com.github.catvod.spider.`、`Guard`、`config.db`、
  `sharedb` 以及 getLoader 用到的 JNI 方法名/签名。

## 附录 C：本次分析使用的工具

* `jadx 1.5.7`：DEX → Java。
* `Unicorn 2.x` + `pyelftools` + `capstone`：加载 Android AArch64 ELF、应用 RELATIVE/JUMP_SLOT 重定位、伪造 JNIEnv 表、模拟 `getLoader` 的 Java 调用（File/InputStream/OutputStream/DexClassLoader）。
* 字符串 XOR 解码、S-box 恢复、CRC 校验均为 Python 脚本一次性完成。

> 说明：`decompiled/` 只放了少量“核心算法”相关类，完整反编译结果体积约 36 MB，未纳入仓库；按第 6 节命令可随时重建。

---

## 附录 D：风险与边界

1. **样本特定性**：饭太硬的 4 值替换、王二小的 S-box 都是对当前样本实测得到的；不同版本/不同壳可能变化。不要把它当成通用解包器。
2. **签名/密钥时效**：App 站点的 `buildSignature`、`uuid`、`user_token`、`pk_id`、`sign_md5` 等可能随版本更新；报告中给出的是当前样本的常量与算法结构。
3. **合规**：这些是第三方 App 的私有接口与密钥，仅用于个人自托管学习/兼容；公开部署前请自行评估法律与平台条款，并控制请求频率、尊重验证码。
4. **线上验证范围**：WexAppV7 的 `config` / `encrypt` / `decrypt` 与 `/v7/logs` 链路已实测；业务层因设备指纹校验返回 `code:999`，不影响协议结论。