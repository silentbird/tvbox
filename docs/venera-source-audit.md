# Venera 漫画源实测

2026-12-28 · 腾讯 VPS · [上游 80 项目录](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/index.json) · [授权说明](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/NOTICE.md)

**22 项通过，58 项暂不接入。** 通过项包括 12 个新增默认源、8 个新增可选源，以及已有的快看和 xkcd 繁中站。另一个原有的 xkcd 简中站不在此目录内。当前服务共有 23 个漫画和图集源，默认启用 15 个。管理员可在[书源管理](https://tv.flyo.fun/reading?tab=sources)调整。

## 测试范围

- 同一份目录固定到提交 dd3bfea5881a。在独立容器内使用项目的 QuickJS 适配器和网络请求逻辑，依次验证脚本、关键词搜索、章节目录、图片列表和图片下载。前一步失败时，后续步骤记为未验证。
- 使用公开访问，不传入私人 Cookie 或账号。搜索最多尝试列表首两部候选，取公开章节样本。成人向站点只接受指定的普通漫画样本。补齐嵌套 Map、DOM 按 ID 查找、Base64 与 UTF-8 解码和异步取图后，复测受影响的源。
- 通过项至少两次读到图，复核时对首、中、末不同图片实际解码。页数为接口返回的图片条目数，单章最多返回 500 个条目。只验证抽样作品与章节，未逐页检查全站，未测长期稳定性。
- 使用部署后的镜像和独立测试库，“柯南”“狐妖小红娘”“罗德岛”分别约 7.6、5.1、3.9 秒返回。停用《名侦探柯南 超百科全书》的首选源后，阅读器从极速漫画自动切换到动漫屋，匹配到同章并取回首图。备用源可按需启用，部分面向外文、热门榜单或预览图集。第三方站点可能调整地区、登录或付费限制。

## 通过的 22 项

编号按目录顺序从 1 起算。关键词列记录取样时提交的搜索词。个别站点会同时返回推荐内容。米卡插画仅提供图集预览，漫画160 部分查询只能检索榜单，xkcd 繁中站曾出现请求超时。嬉皮漫畫两次取图通过，但换关键词“皇帝”复查时图片请求又超时，因此保留为可选源，默认关闭。

| 编号 | 源与版本 | 状态 | 关键词 | 抽样作品 | 章节条目 | 图片条目 | 解码张数 |
| ---: | --- | --- | --- | --- | ---: | ---: | ---: |
| 6 | [《崩坏3》IP站](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/bh3.js) 1.0.2 | 新增 · 开启 | 崩坏 | 第二次崩坏 | 67 | 18 | 3 |
| 12 | [comick](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/comick.js) 1.2.0 | 新增 · 按需 | Naruto | Naruto: The Path Lit by the Full Moon | 1 | 90 | 3 |
| 16 | [动漫屋](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/dm5.js) 7.0.3 | 新增 · 开启 | 柯南 | 名侦探柯南 超百科全书 | 4 | 466 | 3 |
| 18 | [咚漫](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/dongmanmanhua.js) 1.0.6 | 新增 · 开启 | 女神降临 | 女神降临 | 10 | 3 | 3 |
| 21 | [飞翔漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/ffppt.js) 1.0.8 | 新增 · 按需 | 野蛮人柯南 | 野蛮人柯南漫画版 | 3 | 23 | 3 |
| 24 | [瓜子漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/guazi_manhua_v1.1.0.js) 1.0.4 | 新增 · 开启 | 柯南 | 名侦探柯南 来自黑衣组织的女子/与黑衣组织的再会 | 1 | 500 | 3 |
| 27 | [嬉皮漫畫](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/hipmh.js) 1.0.1 | 新增 · 按需 | 柯南 | 请给皇帝种颗爱心吧 | 60 | 42 | 3 |
| 32 | [极速漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/jisumanhua.js) 1.0.0 | 新增 · 开启 | 柯南 | 名侦探柯南 超百科全书 | 4 | 193 | 3 |
| 36 | [快看漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/kuaikanmanhua.js) 1.0.0 | 沿用已有 | 非人哉 | 非人哉 | 580 | 36 | 3 |
| 40 | [漫本](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manben.js) 1.0.1 | 新增 · 开启 | 兮兮罗曼史 | 兮兮罗曼史 | 30 | 20 | 3 |
| 44 | [漫画人](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manhuaren.js) 1.0.1 | 新增 · 开启 | 柯南 | 名侦探柯南 超百科全书 | 4 | 466 | 3 |
| 45 | [漫画社](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manhuashe.js) 1.0.2 | 新增 · 开启 | 魔术快斗 | 魔术快斗vs名... | 1 | 164 | 3 |
| 46 | [香蕉漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manhuauo_fixed_v2.js) 1.0.3 | 新增 · 开启 | 柯南 | 名侦探柯南 超百科全书 | 4 | 193 | 3 |
| 50 | [漫画1234](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/mh1234.js) 1.0.0 | 新增 · 开启 | 斗罗大陆 | 斗罗大陆外传神界传说 | 179 | 22 | 3 |
| 51 | [漫画160](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/mh160.js) 1.0.0 | 新增 · 按需 | 斗罗大陆 | 斗罗大陆 | 1102 | 26 | 3 |
| 54 | [米卡插画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/mikagogo.js) 1.0.0 | 新增 · 按需 | 猫 | 动漫插画 水手服少女 小猫咪 绝区零 千夏 蔚蓝档案 阿罗娜 动漫游戏壁纸推荐 | 1 | 9 | 3 |
| 62 | [腾讯动漫（正版）](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/tencent_comic_official.js) 1.0.3 | 新增 · 开启 | 狐妖小红娘 | 狐妖小红娘 | 850 | 23 | 3 |
| 70 | [泰拉记事社](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/terrahistoricus.js) 1.0.1 | 新增 · 开启 | 罗德岛 | 罗德岛源石记事——莱茵生命 | 13 | 61 | 3 |
| 72 | [图库漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/tuku_cc.js) 1.0.1 | 新增 · 按需 | 柯南 | 名侦探柯南 | 702 | 94 | 3 |
| 76 | [xkcd 中文](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/xkcd.js) 1.0.2 | 沿用已有 | 1234 | 道格拉斯·恩格爾巴特 (1925-2013) | 1 | 1 | 1 |
| 77 | [优酷漫画 (修复版)](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/youku.js) 1.0.7 | 新增 · 按需 | 柯南 | 柯南 | 571 | 183 | 3 |
| 80 | [zero搬运网](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/zerobyw33.js) 1.2.0 | 新增 · 按需 | 柯南 | 名侦探柯南 | 107 | 182 | 3 |

## 未通过的 58 项

按复测的停止环节统计，初始化 1 项，搜索 46 项，目录 6 项，取页 3 项，图片 2 项。结果只反映本次运行环境和测试样本。

| 编号 | 源与版本 | 停止环节 | 尝试关键词 | 原因 |
| ---: | --- | --- | --- | --- |
| 1 | [古风漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/gfmh.js) 1.3.0 | 搜索 | 斗罗、修仙 | 域名解析失败 |
| 2 | [Komiic](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/komiic_dual.js) 1.0.8 | 搜索 | 葬送、柯南 | 搜索返回 HTTP 400 |
| 3 | [漫画柜](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/manhuagui.js) 1.2.1 | 搜索 | 柯南、海贼王 | 连接超时 |
| 4 | [百合会](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/baihehui.js) 1.0.0 | 搜索 | 摇曳、猫、百合、花 | 四个关键词均未匹配到作品 |
| 5 | [包子漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/baozi.js) 1.2.2 | 取页 | 斗罗大陆、一人之下 | 阅读页返回 HTTP 400 |
| 7 | [嗶哩漫畫](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/bilimanga.js) 1.2.9 | 搜索 | 蓝色 | 脚本依赖 Cookie API |
| 8 | [CCC追漫台](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/ccc.js) 1.0.1 | 搜索 | 臺北、貓 | API 超时，未取得 JSON |
| 9 | [カドコミ](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/comic_walker.js) 1.0.1 | 搜索 | 異世界、魔法 | 移动端接口返回 HTTP 403 |
| 10 | [無限動漫](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/comicabc.js) 1.0.0 | 搜索 | 柯南、海賊王 | HTTP 403 |
| 11 | [Comic Fury 中文](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/comicfury.js) 1.0.0 | 目录 | cat、猫、a | 取得搜索结果，但目录请求超过单次上限 |
| 13 | [拷贝漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/copy_manga.js) 1.7.2 | 搜索 | 柯南 | 调用了不支持的函数 |
| 14 | [拷贝漫画(多账号)](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/copy_manga_multi_accounts.js) 1.4.1 | 搜索 | 柯南 | 转换函数不兼容，未取得列表 |
| 15 | [CxC](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/cxc.js) 1.0.3 | 初始化 | 未执行 | 初始化需要 randomInt 和访客会话支持 |
| 17 | [动漫啦](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/dongman_la_fixed_v101.js) 1.0.5 | 搜索 | 柯南、海贼王、斗罗大陆、猫 | 无法从响应中解析作品 |
| 19 | [E-Hentai / ExHentai](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/ehentai.js) 1.2.0 | 搜索 | 柯南 | 脚本数据解析失败 |
| 20 | [喜漫漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/favcomic.js) 1.0.0 | 搜索 | 柯南、猫 | 连接被重置 |
| 22 | [GlobalComix 中文](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/globalcomix.js) 1.0.0 | 搜索 | cat、hero | 站点返回 HTTP 403，未取得所需标识 |
| 23 | [GoDa漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/goda.js) 1.2.1 | 搜索 | 柯南、海賊王 | 请求超时 |
| 25 | [嗨皮漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/happy.js) 1.0.0 | 搜索 | 柯南、猫 | 域名解析失败 |
| 26 | [H-Comic](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/hcomic.js) 1.0.0 | 搜索 | 柯南、猫 | 请求超时 |
| 28 | [hitomi.la](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/hitomi.js) 1.1.2 | 搜索 | 柯南 | 所需转换方法不兼容 |
| 29 | [热辣漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/hot_manga.js) 1.0.0 | 目录 | 柯南 | 详情接口响应无法转换为目录 |
| 30 | [爱看漫](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/ikmmh_v2.js) 3.0.1 | 搜索 | 柯南、猫 | 站点拒绝当前地区的请求，HTTP 403 |
| 31 | [jcomic.net](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/jcomic.js) 1.0.0 | 搜索 | 柯南、猫 | 连接被拒绝 |
| 33 | [禁漫天堂](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/jm.js) 1.4.0 | 搜索 | 柯南 | 脚本读取未定义属性 |
| 34 | [Kavita](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/kavita.js) 1.0.0 | 搜索 | 柯南、猫 | 自托管源，演示地址超时 |
| 35 | [Komga](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/komga.js) 1.0.0 | 搜索 | 柯南、猫 | 自托管源，演示地址要求登录 |
| 37 | [来漫画（分流）](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/laimanhua_split_hosts_v1.2.1_configurable.js) 1.2.1 | 搜索 | 柯南 | 编码或网络方法不兼容 |
| 38 | [Lanraragi](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/lanraragi.js) 1.2.0 | 搜索 | 柯南 | 自托管源，脚本调用了不支持的函数 |
| 39 | [栗子漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/lizimh.js) 1.2.4 | 搜索 | 柯南 | 脚本超出导入大小限制，单独运行也未取得列表 |
| 41 | [51漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manga51.js) 1.2.0 | 搜索 | 柯南、猫 | 连接被拒绝 |
| 42 | [MangaDex](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/manga_dex.js) 1.2.0 | 搜索 | SPY、One Piece | 初次搜索超时，复查响应无法按 JSON 解析 |
| 43 | [Mangabz](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/mangabz.js) 1.0.0 | 搜索 | 柯南、海贼王 | 请求超时 |
| 47 | [漫画屋](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manhuawu.js) 1.0.1 | 图片 | 柯南 | 取得章节图片地址，多次取图超时 |
| 48 | [漫蛙吧](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manwaba_fixed_v113.js) 1.1.3 | 搜索 | 柯南 | 调用了不支持的函数 |
| 49 | [漫网](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/manwang_fixed_v120.js) 1.2.0 | 搜索 | 柯南 | 搜索超时 |
| 52 | [18漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/mh18.js) 1.0.0 | 搜索 | 柯南、猫 | 连接超时 |
| 53 | [4399漫画网](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/mh4399.js) 1.0.3 | 图片 | 赛尔号、斗罗 | 多次未能获取有效图片 |
| 55 | [MOJOIN](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/mojoin_fixed_v107.js) 1.0.7 | 搜索 | 貓、我 | API 返回 HTTP 401 |
| 56 | [漫小肆](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/mxs.js) 1.0.0 | 搜索 | 柯南、猫 | 请求超时 |
| 57 | [MYCOMIC](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/mycomic.js) 1.1.0 | 搜索 | 猫、仙 | 连接被重置 |
| 58 | [NamiComi 中文](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/namicomi.js) 1.0.0 | 目录 | cat、hero | 曾成功取图，但后续多次请求被重置或超时 |
| 59 | [nhentai](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/nhentai.js) 1.1.0 | 搜索 | 柯南、猫 | 请求超时 |
| 60 | [NoyManga](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/noymanga.js) 1.1.5 | 搜索 | 柯南、猫 | 需要登录 |
| 61 | [Picacg](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/picacg.js) 1.0.6 | 搜索 | 柯南 | 脚本依赖 createUuid |
| 63 | [Rawkuma](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/rawkuma.js) 1.1.0 | 搜索 | ワンピース、異世界 | HTTP 404 |
| 64 | [熱辣漫畫](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/relamanhua.js) 1.0.0 | 搜索 | 柯南、猫 | 连接被重置 |
| 65 | [如漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/rumanhua_fixed_v16.js) 1.2.8 | 搜索 | 柯南、猫 | 样本关键词无结果 |
| 66 | [SF漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/sfacg_manhua.js) 1.0.0 | 目录 | 修仙、魔王 | 搜索有结果，作品没有可解析章节 |
| 67 | [少年ジャンプ＋](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/shonen_jump_plus.js) 1.2.0 | 取页 | SPY、怪獣 | 返回图片仍需额外拼图处理 |
| 68 | [六漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/sixmh.js) 1.0.1 | 搜索 | 柯南、猫 | 域名解析失败 |
| 69 | [サンデーうぇぶり](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/sunday_webry.js) 1.0.0 | 取页 | コナン | 返回图片仍需额外拼图处理 |
| 71 | [Toomics 玩漫（繁中）](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/toomics.js) 1.0.0 | 搜索 | 我、貓 | 请求超时 |
| 73 | [LINE WEBTOON](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/webtoons_zh_hant.js) 1.0.0 | 目录 | 看臉時代 | 网站提示当前地区受限 |
| 74 | [W漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/wmanhua.js) 1.0.3 | 搜索 | 柯南 | 调用了不支持的函数 |
| 75 | [紳士漫畫](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/wnacg.js) 1.0.6 | 搜索 | 柯南、猫 | 连接被拒绝 |
| 78 | [再漫画](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera-configs/zaimanhua.js) 1.0.2 | 目录 | 雏蜂、星 | 多次获取详情提示作品已删除 |
| 79 | [杂志迷](https://github.com/ZhiLin-Sam/venera-sources/blob/dd3bfea5881a08ac70ca6e677d28c30e80a2fcd3/sources/mirror/venera_comic_source/zazhimi.js) 1.0.2 | 搜索 | 国家地理、读者、中国、科学 | 四个关键词未匹配到可读期刊 |
