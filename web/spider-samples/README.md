# TVBox Spider 样本结构与文件作用说明

> 采集时间：2026-12-02  
> 来源参考：[../源站.txt](../源站.txt) · 兼容规划：[../TODO.md](../TODO.md)（`v0.7.0`）

本目录保存了三个典型安卓 TVBox `type=3` 爬虫配置包（**饭太硬**、**王二小**、**肥猫**）的原包与解压内容，用于对照分析 TVBox `.jar` 爬虫的组织形式及 Web 端兼容边界。

---

## 目录结构

```text
spider-samples/
├── README.md
├── fantaiying/                      # 饭太硬（带 Native .so 保护壳的典型结构）
│   ├── 饭太硬.jar                   # 原始配置包（1.3 MB，ZIP 容器，对外常伪装为 .jpg/.png 后缀）
│   ├── classes.dex                  # 引导层 Android DEX 字节码（37 KB）
│   └── assets/
│       ├── ftyguard_v8.so           # ARM64 (arm64-v8a) Android Native 动态库（100 KB）
│       ├── ftyguard_v7.so           # ARMv7 (armeabi-v7a) Android Native 动态库（84 KB）
│       └── ftyshinidie.guard        # 受保护的核心载荷文件（1.2 MB）
├── wangerxiao/                      # 王二小（与饭太硬同类，带 Native .so 保护壳）
│   ├── 王二小.jar                   # 原始配置包（1.0 MB，MD5: 231915407140da7d4319728bf4266174）
│   ├── classes.dex                  # 引导层 Android DEX 字节码（39 KB）
│   └── assets/
│       ├── wexguard_v8.so           # ARM64 (arm64-v8a) Android Native 动态库（48 KB）
│       ├── wexguard_v7.so           # ARMv7 (armeabi-v7a) Android Native 动态库（47 KB）
│       └── wexshinidie.guard        # 受保护的核心载荷文件（963 KB）
└── feimao/                          # 肥猫（无 .so 壳的纯 DEX 典型结构）
    ├── 肥猫.jar                     # 原始配置包（1.1 MB，ZIP 容器）
    ├── classes.dex                  # 完整 Android DEX 字节码（2.3 MB）
    └── assets/
        └── push.html                # 局域网推送配套静态页面（3.6 KB）
```

---

## 各文件功能与作用

### 1. `*.jar`（TVBox 爬虫主包）
* **作用**：由 TVBox 配置文件中的 `spider` 字段指定（通常带 `;md5;<hash>` 校验，外链后缀常伪装成 `.jpg` / `.png` 以适配图床托管）。
* **本质**：标准 ZIP 归档文件（`PK` 文件头），并非传统桌面 JVM 的 `.class` JAR 包，而是给 Android `DexClassLoader` 加载的容器。
* **加载入口**：在本仓库安卓端由 `android/app/src/main/java/com/github/catvod/crawler/JarLoader.java` 负责下载、校验 MD5 并动态加载。

### 2. `classes.dex`（Android Dalvik / ART 字节码）
* **作用**：Android 虚拟机（Dalvik / ART）可执行的字节码文件，存放实现 `com.github.catvod.crawler.Spider` 接口的各类站点爬虫（如配置中 `api: "csp_xxx"` 对应的类），提供 `init` / `homeContent` / `categoryContent` / `detailContent` / `searchContent` / `playerContent` 等方法。
* **两类样本的差异**：
  * **肥猫 `classes.dex`（2.3 MB）**：直接包含全部爬虫实现类与辅助逻辑，不依赖额外 `.so` 壳。
  * **饭太硬 `classes.dex`（37 KB）与王二小 `classes.dex`（39 KB）**：体积很小，仅作为引导加载层，负责在 Android 运行时按 CPU 架构提取对应的 `.so` 并加载受保护载荷。

### 3. `assets/*guard_v8.so` 与 `assets/*guard_v7.so`（Android Native 动态库）
* **作用**：编译给 Android 平台的 ELF C/C++ 原生共享库（`v8` 对应 64 位 `arm64-v8a`，`v7` 对应 32 位 `armeabi-v7a`），面向 Android Bionic libc 与 ART JNI 接口构建（如饭太硬的 `ftyguard_v8.so`、王二小的 `wexguard_v8.so`）。
* **职责**：在安卓端加载 `.jar` 时由引导层通过 JNI 调用，负责在运行期内存环境里加载受保护的 `.guard` 载荷并提供防篡改/环境校验保护。

### 4. `assets/*shinidie.guard`（受保护载荷）
* **作用**：饭太硬（1.2 MB）与王二小（963 KB）爬虫的核心业务代码载荷，以受保护格式打包在 `assets/` 中，不直接以明文 `classes.dex` 形式暴露，需在安卓环境中由上述 `.so` 动态加载。

### 5. `assets/push.html`（推送辅助页面）
* **作用**：肥猫包内附带的轻量 HTML 页面，配合 TVBox 本地 HTTP 服务提供局域网手机向电视端推送链接/配置的功能。

---

## 对 Web 端兼容的影响总结

| 特征 | 肥猫类（纯 DEX） | 饭太硬 / 王二小类（DEX + Native `.so`） |
| :--- | :--- | :--- |
| **是否依赖 Android `classes.dex` + 系统 API** | 是（依赖 `android.*`、`WebView`、宿主库） | 是 |
| **是否依赖 Android ARM Native `.so`（Bionic + ART JNI）** | 否 | 是 |
| **Node.js Web 后端能否直接运行** | 否 | 否 |
| **桌面 JVM（`dex2jar`）能否完整运行** | 仅部分无系统/WebView 依赖的站点可能勉强运行，稳定性差 | 否（无法加载 Android `.so`） |
| **完整兼容方案** | 通过 Android 运行环境（旧安卓机/盒或 Mac mini 无头 ARM64 模拟器）运行本仓库 `android/` 的 `JarLoader` 并暴露 HTTP Spider Bridge 给 Web 端 | 同左（唯一 100% 兼容方案） |

---

## 逆向分析结果

三份样本的保护壳还原、真实爬虫清单与核心算法拆解见 [ANALYSIS.md](./ANALYSIS.md)：

* 饭太硬 / 王二小的 `.guard` 解包算法与校验值；
* 配置解码、字符串 XOR、App99/App3Q/WexAppV7/WexAi\* 签名与加密协议；
* 可复现脚本 `tools/unpack_guard.py`、`tools/deobf_feimao.py`；
* 核心类反编译节选 `decompiled/`（完整反编译按 ANALYSIS 第 6 节命令重建）。
