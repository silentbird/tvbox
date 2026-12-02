# 反编译节选（核心算法对照）

本目录只保留与**协议/签名/加密**直接相关的类，完整反编译结果请按
`../ANALYSIS.md` 第 6 节命令在本地重建（约 36 MB，未纳入仓库）。

来源：

| 目录 | 来源 DEX | 说明 |
| --- | --- | --- |
| `feimao/` | 肥猫 `classes.dex` | `App99` / `App3Q` / `AppYsV2` 已用 `tools/deobf_feimao.py` 替换 XOR 字符串；`FeimaoPack` 为原始 jadx 输出 |
| `wangerxiao/` | 王二小 `wexshinidie.guard` 解包后的 DEX | R8 重命名，但字符串明文；`WexAppV7` + `merge/i/a` 是 crypto 代理协议核心 |
| `fantaiying/` | 饭太硬 `ftyshinidie.guard` 解包后的 DEX | `Fy` 为 `maihaolian.com` 站点爬虫 |

反编译工具：`jadx 1.5.7`（`--no-res --no-imports`）。

注意：

* `feimao/` 里的代码仍残留其他包装形式的 XOR 字符串（如
  `merge.p001b.t.a(...)`、`merge.p012n.C0112d.b(...)`），关键常量已可读，
  但不是 100% 去混淆。
* 这些是第三方 App 的私有实现，仅作兼容性研究；不要直接再分发。