# 小说书源实测

2026-12-28 · 腾讯 VPS · TVBox Web 阅读模块

**新增 21 个独立入口，默认开启 9 个，其余 12 个可在[书源管理](https://tv.flyo.fun/reading?tab=sources)启用。** 加上原有古诗集、国学梦和纵横榜单，共 24 个小说及古籍源。现有账号的自定义源和已设开关继续生效。

复测《神通者》时发现，新笔趣阁对只有一个匹配项的查询会直接跳转到作品页。已补充详情页解析并默认启用，管理员之前手动设置的开关优先。

## 入选源

每行列出一轮通过验证的作品样本。正文数字为两个不同章节的汉字数，不含标点。章节数是该源返回的可选目录条目，可能含序言、番外和公告。起点、QQ 阅读、潇湘和晋江只列网页公开章节。不同站点的同一作品可能有不同的章节划分。

| 源 | 默认 | 样本 | 目录条目 | 两章汉字数 | 正文请求域名 |
| --- | --- | --- | ---: | --- | --- |
| 笔趣阁 · 5200 | 开启 | 《诡秘之主》 | 1418 | 2126 / 2814 | www.bqg9.xyz |
| 顶点小说网 | 开启 | 《诡秘之主》 | 1418 | 2141 / 2818 | www.biqvge99.cc |
| 起点中文网 · 免费章节 | 开启 | 《诡秘之主》 | 153 | 2126 / 2697 | m.qidian.com |
| 潇湘书院 · 免费章节 | 开启 | 《诡秘之主》 | 153 | 2126 / 2697 | www.xxsy.net |
| QQ 阅读 · 免费章节 | 开启 | 《诡秘之主》 | 153 | 2126 / 2697 | book.qq.com |
| 晋江文学城 · 免费章节 | 开启 | 《天官赐福》 | 20 | 1975 / 2992 | www.jjwxc.net |
| 五六中文网 | 开启 | 《诡秘之主》 | 1452 | 2141 / 2818 | www.isu8.com |
| 00 小说网 | 开启 | 《诡秘之主》 | 1452 | 2141 / 2818 | www.00shuge.com |
| 就爱文学 | 按需 | 《诡秘之主》 | 1454 | 2141 / 2818 | www.92xs.info |
| 笔趣阁 · B5200 | 按需 | 《诡秘之主》 | 1418 | 2126 / 2814 | www.bqg6.xyz |
| 新笔趣阁 | 开启 | 《诡秘之主》 | 1436 | 2138 / 2818 | www.biqusan.com |
| 必去书库 | 按需 | 《诡秘之主》 | 1590 | 2175 / 2852 | www.biqusk.info |
| 新百强小说 | 按需 | 《诡秘之主》 | 1454 | 2141 / 2818 | www.iinbqg.com |
| 蚂蚁阅读 | 按需 | 《诡秘之主》 | 1462 | 2141 / 2818 | www.mayitxt.info |
| 鬼吹灯 | 按需 | 《诡秘之主》 | 1454 | 2141 / 2818 | www.gdbzkz.la |
| 无极小说 | 按需 | 《诡秘之主》 | 1447 | 2176 / 2853 | wujiwx.info |
| 77 读书 | 按需 | 《诡秘之主》 | 1445 | 2162 / 2839 | www.77shuku.info |
| 碧曲书库 | 按需 | 《诡秘之主》 | 1453 | 2141 / 2818 | www.biqugere.net |
| 笔尖中文 | 按需 | 《诡秘之主》 | 1454 | 2141 / 2818 | www.xbiquwk.com |
| 亿软小说 | 按需 | 《诡秘之主》 | 1454 | 2141 / 2818 | www.iyruan.info |
| 蚂蚁文学 | 按需 | 《庆余年》 | 813 | 1933 / 1938 | www.mayiwsk.info |

## 测试口径

- 以规则条目计数，共检查 447 条。首轮有 258 条发出网络请求，另外 189 条在格式、脚本、选择器或编码检查阶段停止。没有把未连通的规则计为源站停服。
- 对能匹配的作品，依次验证目录、两个不同章节的正文，排除过短、重复、明显乱码以及只返回登录或验证提示的结果。对解压、分页、表格索引和网页结构有变化的候选重新适配并复测。通过项均在多轮抽测中读到正文。未下载整书，未使用个人 Cookie。
- 发现 13 条重复或共用正文域名的规则，合并到对应入口。必去小说网有目录错序，来读读的关键词搜索复测失败，均未入选。77 读书、蚂蚁文学、碧曲书库等在个别请求中超时，保留为备用。部分社区源和重定向使用 HTTP，可能包含推广文字，抽测结果不保证其他作品的可读性和长期稳定性。
- 旧版规则先转换成当前阅读器的声明式格式。破冰和关耳仅取文本类型。luanmuc 从 v3.2.38 的 1,913 条中选取前 11 条和可用常见列表选择器的 HTTPS www 站点，按主机去重后共 101 条。源名称和编号沿用快照，适配后的显示名称见结果列。

| 目录快照 | 检查规则 | 首轮网络请求涉及的规则 | 主采用规则 |
| --- | ---: | ---: | ---: |
| [XIU2 阅读](https://github.com/XIU2/Yuedu/blob/426b24f59aa763ee0f2d9cc094612d2ef42c8293/shuyuan) | 22 | 6 | 1 |
| [nozerowu 阅读](https://github.com/nozerowu/yuedu/blob/47cd6ac942530b83f105a96dde7de00d083c5d69/shuyuan) | 125 | 98 | 2 |
| [破冰书源](https://github.com/aoaostar/legado/blob/05a26fd52be03c928d2594092c2ce370219857d4/sources/4dc410d1.json) | 121 | 47 | 6 |
| [关耳女频](https://github.com/aoaostar/legado/blob/05a26fd52be03c928d2594092c2ce370219857d4/sources/e3e5d620.json) | 78 | 19 | 0 |
| [luanmuc 选测](https://github.com/luanmuc/legado-book-sources/releases/tag/v3.2.38) | 101 | 88 | 12 |
| 合计 | 447 | 258 | 21 |

## 逐项结果


### XIU2 阅读

| 原编号 | 规则 | 入口主机 | 结果或停止环节 |
| ---: | --- | --- | --- |
| 1 | 起点中文 | www.qidian.com | 依赖 JS、XPath 或动态变量 |
| 2 | 番茄小说2 | fqapi.komr.cn | 依赖 JS、XPath 或动态变量 |
| 3 | 酷我小说 | appi.kuwo.cn | 依赖 JS、XPath 或动态变量 |
| 4 | 69书吧.com | www.69shuba.com | 依赖 JS、XPath 或动态变量 |
| 5 | 69书吧 | 69shuba.cx | 依赖 JS、XPath 或动态变量 |
| 6 | 速读谷 | www.sudugu.co | 依赖 JS、XPath 或动态变量 |
| 7 | 得奇小说网 | www.deqixs.com | 搜索 · HTTP 404 |
| 8 | 快书网 | www.kuaishu5.com | 搜索 · 证书校验失败 |
| 9 | 天天看小说 | cn.ttkan.co | 搜索 · HTTP 502 |
| 10 | 独步小说网 | www.dbxsd.com | 搜索 · 无匹配结果 |
| 11 | 手机小说 | www.shoujix.com | 依赖 JS、XPath 或动态变量 |
| 12 | 铅笔小说 | www.23qb.com | 搜索 · HTTP 403 |
| 13 | 来看文学 | m.laikan9.com | 依赖 JS、XPath 或动态变量 |
| 14 | 大文学无错小说网 | www.wcxsw.org | 依赖 JS、XPath 或动态变量 |
| 15 | 和图书 | hetushu.com | 依赖 JS、XPath 或动态变量 |
| 16 | 思路客 | www.siluke.com | 依赖 JS、XPath 或动态变量 |
| 17 | 顶点小说 ddxs | www.ddxs.com | 依赖 JS、XPath 或动态变量 |
| 18 | 艾途小说 | m.aitbooks.com | 依赖 JS、XPath 或动态变量 |
| 19 | 阅友小说 | m.suixkan.com | 依赖 JS、XPath 或动态变量 |
| 20 | 就爱文学 | www.92xs.info | 采用 · 就爱文学 |
| 21 | 八一中文 | www.81zw2.com | 依赖 JS、XPath 或动态变量 |
| 22 | 武林中文网 | www.50zw.so | 依赖 JS、XPath 或动态变量 |

### nozerowu 阅读

| 原编号 | 规则 | 入口主机 | 结果或停止环节 |
| ---: | --- | --- | --- |
| 1 | 114中文网 | www.114zw.la | 搜索 · 请求超时或中断 |
| 2 | 31小说网 | m.xx31xs.org | 依赖 JS、XPath 或动态变量 |
| 3 | 58小说网 | www.58xs.tw | 搜索 · HTTP 404 |
| 4 | 666文学 | www.666wx.cc | 搜索 · HTTP 404 |
| 5 | 八一中文网 | www.zwdu.com | 搜索 · 请求超时或中断 |
| 6 | 百合小说网 | www.baihexs.com | 搜索 · 请求超时或中断 |
| 7 | 笔趣阁 biquge11 | www.biquge11.com | 搜索 · 域名解析失败 |
| 8 | 笔趣阁 biquge5200 | www.biquge5200.cc | 采用 · 笔趣阁 · 5200 |
| 9 | 笔趣阁 biqugecomcn | www.biquge.com.cn | 搜索 · 证书校验失败 |
| 10 | 笔趣阁 biqugelu | www.biquge.lu | 搜索 · 无匹配结果 |
| 11 | 笔趣阁 biqugemm | www.biqugemm.com | 地址不符合公网访问限制 |
| 12 | 笔趣阁 xbiqugecc | www.xbiquge.cc | 搜索 · 请求超时或中断 |
| 13 | 灯笔小说网 | www.dengbi.cc | 搜索 · 无匹配结果 |
| 14 | 大文学 | www.dawenxue.net | 搜索 · 连接被拒绝或重置 |
| 15 | E小说 | www.zwda.com | 搜索 · HTTP 404 |
| 16 | 风雨小说网 | www.fengyu.cc | 搜索 · HTTP 404 |
| 17 | 恋上你看书网 | www.630ksw.com | 搜索 · 连接被拒绝或重置 |
| 18 | 飘天中文网 | www.piaotianzw.com | 搜索 · HTTP 404 |
| 19 | 铅笔小说 | www.x23qb.com | 搜索 · 请求超时或中断 |
| 20 | 全本小说网 | www.qb5.tw | 搜索 · HTTP 404 |
| 21 | 全本小说网 xiaoshuo5 | www.xiaoshuo5.org | 搜索 · 无匹配结果 |
| 22 | 千千小说网 | www.qqxsw.la | 搜索 · 请求超时或中断 |
| 23 | 奇书网 | www.qsw.la | 搜索 · HTTP 503 |
| 24 | 神马小说网 | www.shenmaxs.com | 搜索 · 域名解析失败 |
| 25 | 圣墟小说网 | www.zhetian.org | 搜索 · 请求超时或中断 |
| 26 | 淘淘全本小说 | www.taotao3.com | 搜索 · 域名解析失败 |
| 27 | 武林中文网 | www.50zw.com | 搜索 · 无匹配结果 |
| 28 | 无图小说网 | www.wutuxs.com | 搜索 · 无匹配结果 |
| 29 | 文学巴士 | www.wx84.com | 搜索 · 请求超时或中断 |
| 30 | 新笔下文学 | www.xbxwx.net | 搜索 · 请求超时或中断 |
| 31 | 衍墨轩 org | www.ymoxuan.org | 搜索 · 连接被拒绝或重置 |
| 32 | 元尊小说网 | www.yuanzun888.com | 搜索 · HTTP 404 |
| 33 | 追书网 zhuishu5 | www.zhuishu5.com | 搜索 · HTTP 404 |
| 34 | 斋书苑 | www.zhaishuyuan.com | 搜索 · 证书校验失败 |
| 35 | ABC小说 | www.yb3.cc | 搜索 · 域名解析失败 |
| 36 | ABC小说网 | m.abcxs.com | 依赖 JS、XPath 或动态变量 |
| 37 | 爱书吧 | www.2shu8.com | 搜索 · 请求超时或中断 |
| 38 | 爱小说网 | www.ixs.cc | 地址不符合公网访问限制 |
| 39 | 傲宇阁 | www.aoyuge.com | 搜索 · 无匹配结果 |
| 40 | 菠萝小说 | www.boluoxs.com | 依赖 JS、XPath 或动态变量 |
| 41 | 笔趣阁 b5200 | www.b5200.net | 采用 · 笔趣阁 · B5200 |
| 42 | 笔趣阁 biqubao | www.biqubao.com | 搜索 · 证书校验失败 |
| 43 | 笔趣阁 biqubu | www.biqubu.com | 搜索 · HTTP 403 |
| 44 | 笔趣阁 biquku | www.biquku.la | 搜索 · 无匹配结果 |
| 45 | 笔趣阁 biquwu | www.biquwu.cc | 搜索 · HTTP 404 |
| 46 | 笔趣阁 bqg5 | www.bqg5.cc | 搜索 · 请求超时或中断 |
| 47 | 笔趣阁 ibiquge | m.ibiquge.net | 依赖 JS、XPath 或动态变量 |
| 48 | 笔趣阁 kuxiaoshuo | www.kuxiaoshuo.com | 搜索 · 源站未响应 |
| 49 | 笔趣阁 mibaoge | www.mibaoge.com | 搜索 · HTTP 404 |
| 50 | 笔趣阁 wqge | www.wqge.cc | 搜索 · 请求超时或中断 |
| 51 | 笔趣阁 zanghaihuatxt | www.zanghaihuatxt.com | 搜索 · 无匹配结果 |
| 52 | 笔趣轩 | www.biqux.com | 依赖 JS、XPath 或动态变量 |
| 53 | 顶点小说 208xs | www.208xs.com | 搜索 · 无匹配结果 |
| 54 | 顶点小说 booktxt | www.booktxt.com | 搜索 · HTTP 404 |
| 55 | 顶点小说 x23us | www.x23us.me | 搜索 · 域名解析失败 |
| 56 | 读一读 du1du | www.du1du.cc | 搜索 · HTTP 401 |
| 57 | 读一读 duyidu | duyidu.net | 搜索 · HTTP 404 |
| 58 | 番茄小说 | m.fqxs.org | 搜索 · 连接被拒绝或重置 |
| 59 | 官术网 | www.3dllc.com | 搜索 · HTTP 404 |
| 60 | 官术网 biyuwu | www.biyuwu.cc | 搜索 · 请求超时或中断 |
| 61 | 幻月书院 | www.huanyue123.com | 搜索 · 请求超时或中断 |
| 62 | 看毛线小说 | www.kanmaoxian.com | 搜索 · 请求超时或中断 |
| 63 | 看书啦 | www.kanshula.com | 搜索 · 请求超时或中断 |
| 64 | 恋上你看书网630book | www.630book.cc | 依赖 JS、XPath 或动态变量 |
| 65 | 棉花糖小说网 | www.mht.tw | 依赖 JS、XPath 或动态变量 |
| 66 | 品书网 | www.vodtw.com | 搜索 · HTTP 404 |
| 67 | 全小说 | qxs.la | 搜索 · 请求超时或中断 |
| 68 | 求小说网 | www.qiuxiaoshuo.org | 搜索 · HTTP 403 |
| 69 | 燃文小说 | www.ranwena.com | 搜索 · 连接被拒绝或重置 |
| 70 | 书海阁 | www.shuhaige.com | 搜索 · HTTP 404 |
| 71 | 书荒啦文学网 | m.shuhuang.la | 搜索 · HTTP 401 |
| 72 | 思路客 | www.siluke.tw | 搜索 · HTTP 404 |
| 73 | 无弹窗小说网530p | www.530p.com | 搜索 · 请求超时或中断 |
| 74 | 搜小说 | www.soxs.cc | 依赖 JS、XPath 或动态变量 |
| 75 | 天籁小说 | www.23txt.com | 搜索 · 域名解析失败 |
| 76 | U小说 | www.uxiaoshuo.com | 搜索 · 连接被拒绝或重置 |
| 77 | 无错小说网 | www.xquledu.com | 搜索 · 无匹配结果 |
| 78 | 武林中文网 | www.50zw.net | 搜索 · 域名解析失败 |
| 79 | 无名小说网 | www.wmtxt.com | 搜索 · 请求超时或中断 |
| 80 | 无弹窗小说网 | www.22ff.com | 搜索 · HTTP 403 |
| 81 | 歪歪书屋 | m.yytxt.com | 搜索 · 请求超时或中断 |
| 82 | 文学迷 | www.wenxuemi.com | 搜索 · 证书校验失败 |
| 83 | 梧州中文台 wzzw | www.wzzw.la | 搜索 · 域名解析失败 |
| 84 | 新八一中文网 | m.x81zw.com | 依赖 JS、XPath 或动态变量 |
| 85 | 新热门小说 | www.xinremenxs.com | 搜索 · 请求超时或中断 |
| 86 | 小说族 | www.xiaoshuozu.com | 搜索 · 无匹配结果 |
| 87 | 小说中文网 | www.xszww.com | 搜索 · 无匹配结果 |
| 88 | 新书在线 | www.xinshuxs.com | 搜索 · 请求超时或中断 |
| 89 | 一本读 | www.ybdu.me | 搜索 · 请求超时或中断 |
| 90 | 幽冰中文 | www.97ub.cc | 搜索 · 请求超时或中断 |
| 91 | 云来阁小说 | www.yunlaige.com | 搜索 · 字符编码不兼容 |
| 92 | 衍墨轩 | www.ymoxuan.com | 搜索 · 请求超时或中断 |
| 93 | 雅文小说 | www.yawen365.com | 搜索 · 连接被拒绝或重置 |
| 94 | 着笔中文网 | www.zbzw.la | 搜索 · 无匹配结果 |
| 95 | 誅仙Ⅱ | www.zhuxian2.net | 搜索 · HTTP 404 |
| 96 | 起点 | www.qidian.com | 缺少必要规则 |
| 97 | 排行 | ku.mumuceo.com | 缺少必要规则 |
| 98 | 有兔 | app.youzibank.com | 依赖 JS、XPath 或动态变量 |
| 99 | 九桃 | www.9txs.com | 搜索 · 请求超时或中断 |
| 100 | E小说 | www.zwda.com | 缺少必要规则 |
| 101 | 全小说 | qxs.la | 缺少必要规则 |
| 102 | 斋书苑 | m.zhaishuyuan.com | 缺少必要规则 |
| 103 | 搜书网 | m.soshuw.com | 搜索 · 请求超时或中断 |
| 104 | 下书网 | m.xiashucom.com | 搜索 · 请求超时或中断 |
| 105 | 衍墨轩 | www.ymoxuan.org | 搜索 · 连接被拒绝或重置 |
| 106 | 妙笔阁 | www.imiaobige.com | 缺少必要规则 |
| 107 | 采墨阁 | www.caimoge.com | 搜索 · HTTP 403 |
| 108 | 笔趣阁 | www.b5200.net | 合并至 笔趣阁 · B5200 |
| 109 | 萌文库 | xs.kdays.net | 搜索 · 域名解析失败 |
| 110 | 38看书 | m.38kanshu.cc | 缺少必要规则 |
| 111 | 玫瑰小说 | www.meiguixs.net | 缺少必要规则 |
| 112 | 🧸铅笔小说 | www.x23qb.com | 搜索 · 请求超时或中断 |
| 113 | 天籁小说 | www.23txt.com | 缺少必要规则 |
| 114 | 顶点小说 | www.23us.net | 缺少必要规则 |
| 115 | 八一中文 | www.zwdu.com | 搜索 · 请求超时或中断 |
| 116 | 云中书库 | m.yunxs.com | 目录 · HTTP 404 |
| 117 | 亲之文库 | www.linovel.net | 搜索 · 无匹配结果 |
| 118 | 一百本网 | www.100ben.net | 搜索 · 证书校验失败 |
| 119 | 九九藏书 | www.99csw.com | 缺少必要规则 |
| 120 | 超星图书 | yz4.chaoxing.com | 缺少必要规则 |
| 121 | 无弹窗小说 | www.22ff.com | 搜索 · HTTP 403 |
| 122 | 梧州中文台 | www.ztv.la | 搜索 · 无匹配结果 |
| 123 | 稻草人书屋 | www.daocaorenshuwu.com | 缺少必要规则 |
| 124 | 万界小说网 | www.wanjiexianwang.com | 缺少必要规则 |
| 125 | 三千五中文网 | www.cn3k5.com | 缺少必要规则 |

### 破冰书源

| 原编号 | 规则 | 入口主机 | 结果或停止环节 |
| ---: | --- | --- | --- |
| 1 | 猴子阅读 | api.leeyegy.com | 依赖 JS、XPath 或动态变量 |
| 2 | 书香之家 | s.lhdqsb.cn | 依赖 JS、XPath 或动态变量 |
| 3 | 猫眼看书 | api.jmlldsc.com | 依赖 JS、XPath 或动态变量 |
| 4 | 熬夜看书 | get.aoyekanshu.com | 依赖 JS、XPath 或动态变量 |
| 5 | 读书阁 | www.lianjianxsw.com | 依赖 JS、XPath 或动态变量 |
| 6 | 9x阅读器 | novel-api.elklk.cn | 依赖 JS、XPath 或动态变量 |
| 7 | 文趣阁 | m.nshkedu.com | 依赖 JS、XPath 或动态变量 |
| 8 | 番薯小说 | ggs.manmeng168.com | 依赖 JS、XPath 或动态变量 |
| 9 | 爱青果 | api-new.iqingguo.com | 依赖 JS、XPath 或动态变量 |
| 10 | 番薯免费小说 | g21.manmeng168.com | 依赖 JS、XPath 或动态变量 |
| 11 | 追书小说 | js.jsxsapp.com | 依赖 JS、XPath 或动态变量 |
| 12 | 爱下电子书 | api.aixdzs.com | 依赖 JS、XPath 或动态变量 |
| 13 | 花生小说 | api.wan123x.com | 依赖 JS、XPath 或动态变量 |
| 14 | 灯读文学💰 | s30001.zhongyue001.com | 依赖 JS、XPath 或动态变量 |
| 15 | 下书文学 | get.xiashuzhan.com | 依赖 JS、XPath 或动态变量 |
| 16 | 看书神 | apitt.kanshushenapp.com | 依赖 JS、XPath 或动态变量 |
| 17 | 听小说 | ts.txs12.com | 依赖 JS、XPath 或动态变量 |
| 18 | 企鹅听书 | pub.ddrd8.com | 依赖 JS、XPath 或动态变量 |
| 19 | 猫耳小说 | wd.wdxsb.com | 依赖 JS、XPath 或动态变量 |
| 20 | 必看悦读 | api.97yd.com | 依赖 JS、XPath 或动态变量 |
| 21 | 笔书阁❶ | m.damaoli.com | 依赖 JS、XPath 或动态变量 |
| 22 | 笔书阁❷ | m.dushuapp.net | 依赖 JS、XPath 或动态变量 |
| 23 | 番茄小说① | www.fanqianxs.com | 依赖 JS、XPath 或动态变量 |
| 24 | 番茄小说② | www.88ttv.com | 依赖 JS、XPath 或动态变量 |
| 25 | 八一中文① | www.zwduxs.com | 搜索 · 请求超时或中断 |
| 26 | 无错小说① | www.wucuoxs.com | 依赖 JS、XPath 或动态变量 |
| 27 | 无错小说② | www.quledu.com | 依赖 JS、XPath 或动态变量 |
| 28 | 燃文小说① | www.ranwen.org | 依赖 JS、XPath 或动态变量 |
| 29 | 燃文小说② | www.ranwena.com | 依赖 JS、XPath 或动态变量 |
| 30 | 燃文小说③ | www.wzxywj.com | 依赖 JS、XPath 或动态变量 |
| 31 | 燃文小说④ | www.ranwen.net | 依赖 JS、XPath 或动态变量 |
| 32 | 顶点小说① | www.znxdxs.com | 依赖 JS、XPath 或动态变量 |
| 33 | 顶点小说③ | www.23uswx.net | 搜索 · 证书校验失败 |
| 34 | 思路客① | www.shuquzw.info | 搜索 · 请求超时或中断 |
| 35 | 思路客② | www.isiluke.net | 依赖 JS、XPath 或动态变量 |
| 36 | 思路客③ | www.rucedu.net | 依赖 JS、XPath 或动态变量 |
| 37 | 全本小说① | www.qbtxt.net | 搜索 · 选择器不兼容 |
| 38 | 全本小说② | www.quanbentxt.net | 搜索 · HTTP 404 |
| 39 | 全本小说③ | www.quanbenba.com | 依赖 JS、XPath 或动态变量 |
| 40 | 全本小说④ | www.heenee.com | 依赖 JS、XPath 或动态变量 |
| 41 | 笔趣阁① | www.bqg6.com | 搜索 · HTTP 404 |
| 42 | 笔趣阁③ | www.biquge99.cc | 采用 · 顶点小说网 |
| 43 | 笔趣阁④ | www.biqukun.com | 搜索 · 无匹配结果 |
| 44 | 笔趣阁⑤ | www.bqg24.com | 搜索 · HTTP 404 |
| 45 | 笔趣阁⑦ | www.bqg36.com | 搜索 · HTTP 404 |
| 46 | 笔趣阁⑧ | www.bqg5.com | 搜索 · 域名解析失败 |
| 47 | 笔趣阁⑨ | www.bqg1.com | 搜索 · HTTP 404 |
| 48 | 笔趣阁⑮ | www.dzxzh.com | 依赖 JS、XPath 或动态变量 |
| 49 | 笔趣阁⑯ | www.xzmncy.com | 依赖 JS、XPath 或动态变量 |
| 50 | 笔趣阁⑰ | www.zgbnt.com | 依赖 JS、XPath 或动态变量 |
| 51 | 笔趣阁⑱ | www.ydxrf.com | 依赖 JS、XPath 或动态变量 |
| 52 | 笔趣阁⑲ | www.ibiqu.net | 搜索 · 无匹配结果 |
| 53 | 笔趣阁⑳ | www.sypvm.com | 依赖 JS、XPath 或动态变量 |
| 54 | 笔趣阁㉑ | www.shqxjx.com | 依赖 JS、XPath 或动态变量 |
| 55 | 笔趣阁㉒ | www.xinbqg.org | 采用 · 新百强小说 |
| 56 | 笔趣阁㉔ | www.biquge2023.com | 搜索 · 无匹配结果 |
| 57 | 笔趣阁㉕ | www.dnmcn.com | 依赖 JS、XPath 或动态变量 |
| 58 | 69书吧① | www.69shu.com | 搜索 · 请求超时或中断 |
| 59 | 六九中文 | www.liujiuzw.com | 搜索 · 域名解析失败 |
| 60 | 趣书吧 | www.39shuwu.com | 依赖 JS、XPath 或动态变量 |
| 61 | 大文学① | www.dawenxue.net | 依赖 JS、XPath 或动态变量 |
| 62 | 阅友小说 | sma.yueyouxs.com | 搜索 · 无匹配结果 |
| 63 | 书趣阁 | www.ishuquge.la | 搜索 · 无匹配结果 |
| 64 | 选书网 | www.ixuanshu.net | 搜索 · 域名解析失败 |
| 65 | 天域小说网 | www.tycqzw.la | 搜索 · 证书校验失败 |
| 66 | 恋上你看书 | www.630book.io | 搜索 · 域名解析失败 |
| 67 | 文学迷 | www.juzixs.vip | 依赖 JS、XPath 或动态变量 |
| 68 | 蚂蚁阅读 | www.xmayitxt.com | 采用 · 蚂蚁阅读 |
| 69 | 有度中文网 | www.yodu.org | 搜索 · 请求超时或中断 |
| 70 | 小说部落 | www.xiaoshuobuluo.com | 搜索 · HTTP 410 |
| 71 | 飘天文学 | www.piaotian.so | 搜索 · HTTP 404 |
| 72 | 鬼吹灯 | www.gdbzkz.com | 采用 · 鬼吹灯 |
| 73 | 鸟书网 | www.99mk.org | 依赖 JS、XPath 或动态变量 |
| 74 | UU小说 | www.uuxs.info | 搜索 · 无匹配结果 |
| 75 | 笔趣网 | www.biquw.info | 未采用 · 存在目录错序 |
| 76 | 铅笔小说 | m.x23qb.com | 依赖 JS、XPath 或动态变量 |
| 77 | 零零小说 | www.00shu.la | 合并至 00 小说网 |
| 78 | 乐阅读 | www.27k.net | 搜索 · 请求超时或中断 |
| 79 | 求书网 | www.aidusk.info | 依赖 JS、XPath 或动态变量 |
| 80 | 四三中文 | www.zw43.com | 搜索 · 无匹配结果 |
| 81 | 御书房 | www.ysfwxc.com | 搜索 · HTTP 202 |
| 82 | 抖音小说 | www.douyinxs.com | 正文 · HTTP 404 |
| 83 | 三一小说 | www.31xs.com | 搜索 · 无匹配结果 |
| 84 | 趣书网 | www.97mv.cn | 搜索 · 连接被拒绝或重置 |
| 85 | 必去书库 | www.biqusk.com | 合并至 必去书库 |
| 86 | 落秋中文 | www.luoqiu.cc | 依赖 JS、XPath 或动态变量 |
| 87 | 无极小说 | wujixsw.info | 采用 · 无极小说 |
| 88 | 无限小说 | www.wenxuesk.net | 依赖 JS、XPath 或动态变量 |
| 89 | 香书小说 | www.ibiquges.org | 搜索 · 证书校验失败 |
| 90 | 溜达小说 | www.liudatxt.net | 搜索 · 无匹配结果 |
| 91 | 乐文小说① | www.syhzzf.com | 依赖 JS、XPath 或动态变量 |
| 92 | 乐文小说② | www.jwzhn.com | 依赖 JS、XPath 或动态变量 |
| 93 | 顶点小说④ | www.skynan.com | 依赖 JS、XPath 或动态变量 |
| 94 | 顶点小说⑤ | www.yjcard.com | 依赖 JS、XPath 或动态变量 |
| 95 | 顶点小说⑥ | www.xiaoshuopu.com | 依赖 JS、XPath 或动态变量 |
| 96 | 书旗小说 | www.shuq.net | 依赖 JS、XPath 或动态变量 |
| 97 | 笔趣阁㉖ | www.njxhds.com | 依赖 JS、XPath 或动态变量 |
| 98 | 笔趣阁㉗ | www.zzxx.org | 依赖 JS、XPath 或动态变量 |
| 99 | 笔趣阁㉘ | www.biquge5200.com | 搜索 · 无匹配结果 |
| 100 | 大文学② | www.ssdzgj.com | 依赖 JS、XPath 或动态变量 |
| 101 | 全免小说 | www.quanmianxs.com | 依赖 JS、XPath 或动态变量 |
| 102 | 爱尚小说 | www.aslwx.com | 搜索 · 域名解析失败 |
| 103 | 77读书 | www.77shuku.net | 采用 · 77 读书 |
| 104 | 完本小说 | www.wanbenxs.com | 依赖 JS、XPath 或动态变量 |
| 105 | 一读小说 | www.121du.net | 依赖 JS、XPath 或动态变量 |
| 106 | 九一中文 | www.91zww.com | 搜索 · 无匹配结果 |
| 107 | 必读小说 | www.biquxs.me | 依赖 JS、XPath 或动态变量 |
| 108 | 米读小说 | www.nsdkh.com | 依赖 JS、XPath 或动态变量 |
| 109 | 书本网 | www.ibookben.com | 依赖 JS、XPath 或动态变量 |
| 110 | 笔趣阁㉚ | www.xjjfcw.com | 依赖 JS、XPath 或动态变量 |
| 111 | 笔趣阁㉛ | www.bxetv.com | 依赖 JS、XPath 或动态变量 |
| 112 | 69书吧③ | www.69shuba.com | 搜索 · HTTP 403 |
| 113 | 经致文学💰 | www.jingzhi5.com | 搜索 · 无匹配结果 |
| 114 | 百里中文💰 | www.bailizw.com | 依赖 JS、XPath 或动态变量 |
| 115 | 黑岩阅读💰 | www.heiyan.com | 依赖 JS、XPath 或动态变量 |
| 116 | 起点中文网💰 | www.qidian.com | 依赖 JS、XPath 或动态变量 |
| 117 | 飞卢小说💰 | b.faloo.com | 目录 · 有效章节少于2 |
| 118 | 磨铁中文💰 | app2.motie.com | 依赖 JS、XPath 或动态变量 |
| 119 | 酷匠阅读💰 | app.kujiang.com | 依赖 JS、XPath 或动态变量 |
| 120 | 铁血读书💰 | androidapi.junshishu.com | 依赖 JS、XPath 或动态变量 |
| 121 | 宜搜小说💰 | api.ieasou.com | 依赖 JS、XPath 或动态变量 |

### 关耳女频

| 原编号 | 规则 | 入口主机 | 结果或停止环节 |
| ---: | --- | --- | --- |
| 3 | 🏷晋江文学 | m.jjwxc.net | 依赖 JS、XPath 或动态变量 |
| 4 | 🔰悸花乐读 | api.lestory.cn | 依赖 JS、XPath 或动态变量 |
| 5 | 🔰长佩文学 | webapi.gongzicp.com | 依赖 JS、XPath 或动态变量 |
| 6 | 🌸mjj | mjjxs.net | 依赖 JS、XPath 或动态变量 |
| 7 | 🌸思兔（需要🛫） | www.sto.cx | 依赖 JS、XPath 或动态变量 |
| 9 | 🌸夜伴书屋 | www.yeban360.com | 搜索 · 无匹配结果 |
| 10 | 🌸七猫 | api-bc.wtzw.com | 依赖 JS、XPath 或动态变量 |
| 11 | 🌸小说路上 | m.xs63.biz | 依赖 JS、XPath 或动态变量 |
| 12 | 🌸起舞中文 | www.75zhongwen.com | 依赖 JS、XPath 或动态变量 |
| 13 | 🌸红袖招 | hongxiua.com | 搜索 · 连接被拒绝或重置 |
| 14 | 🌸番茄小说 | api5-normal-lf.fqnovel.com | 依赖 JS、XPath 或动态变量 |
| 15 | 🌸宝书网 | www.baoshus.com | 搜索 · 请求超时或中断 |
| 16 | 🌸玫瑰小说 | api.meiguixsapp.com | 依赖 JS、XPath 或动态变量 |
| 17 | 🌸101言情 | www.txt101.com | 依赖 JS、XPath 或动态变量 |
| 18 | 🌸红甘泉 | www.hgq26.com | 依赖 JS、XPath 或动态变量 |
| 19 | 🌸饭饭论坛 | bbs.fanfanu.com | 依赖 JS、XPath 或动态变量 |
| 20 | 🌸若晨文学 | m.ruochenwenxue.com | 搜索 · 请求超时或中断 |
| 21 | 🌸神书网 | www.pi12345.com | 搜索 · 无匹配结果 |
| 22 | 🌸格格党① | www.51ggd.com | 依赖 JS、XPath 或动态变量 |
| 23 | 🌸和图书 | hetushu.com | 依赖 JS、XPath 或动态变量 |
| 24 | 🌸四零二零 | www.iwurexs.com | 依赖 JS、XPath 或动态变量 |
| 25 | 🌸随心看 | m.suixkan.com | 依赖 JS、XPath 或动态变量 |
| 26 | 🌸八一中文 | www.zwduxs.com | 搜索 · 连接被拒绝或重置 |
| 27 | 🌸笔趣阁① | m.gashuw.com | 依赖 JS、XPath 或动态变量 |
| 28 | 🌸和图书 | m.hetushu.com | 依赖 JS、XPath 或动态变量 |
| 29 | 🌸笔趣阁② | m.ibiquge.net | 依赖 JS、XPath 或动态变量 |
| 30 | 🌸大米小说 | www.damixs.biz | 依赖 JS、XPath 或动态变量 |
| 31 | 🌸耽美小说 | m.88danmei.com | 搜索 · 无匹配结果 |
| 32 | 🌸七七读书 | www.77shuku.net | 合并至 77 读书 |
| 33 | 🌸梦远书城 | m.mengyuanshucheng.com | 依赖 JS、XPath 或动态变量 |
| 34 | 🌸山海八荒 | www.bixia66.cc | 搜索 · 连接被拒绝或重置 |
| 35 | 🌸晨曦小说 | m.chenxixsw.com | 依赖 JS、XPath 或动态变量 |
| 36 | 🌸百合小说 | m.baihexs.com | 搜索 · 请求超时或中断 |
| 37 | 🌸多多书院 | www.txtduo.com | 搜索 · 无匹配结果 |
| 38 | 🌸2K小说 | www.2kxs.info | 依赖 JS、XPath 或动态变量 |
| 39 | 🌸笔趣阁③ | www.xsbiquge.net | 搜索 · 请求超时或中断 |
| 40 | 🎈海棠搜书「PO文」 | www.haitangsoushu.com | 依赖 JS、XPath 或动态变量 |
| 41 | 🎈黑粉小说 | m.heifenxs.org | 依赖 JS、XPath 或动态变量 |
| 42 | 🎈海棠书屋 | www.beiyongzhan1.com | 依赖 JS、XPath 或动态变量 |
| 43 | 🎈耽美小说 | danmeirouwen.net | 依赖 JS、XPath 或动态变量 |
| 44 | 🎈绿竹小说 | www.lvzhu.cc | 依赖 JS、XPath 或动态变量 |
| 45 | 🎈腐小说 | www.jiqinw.com | 依赖 JS、XPath 或动态变量 |
| 46 | 🎈私塾网 | m.4shuwang.net | 搜索 · HTTP 404 |
| 47 | 🎈CP文库 | www.cpwenku.com | 搜索 · 请求超时或中断 |
| 48 | 🎈心跳书城 | www.gaohbook.net | 搜索 · 证书校验失败 |
| 49 | 🎈1gtxt | www.haitangzhu.com | 依赖 JS、XPath 或动态变量 |
| 50 | 🎈52书库 | www.52shuku.vip | 搜索 · 请求超时或中断 |
| 51 | 📖Lofter | newsmiss.lofter.com | 依赖 JS、XPath 或动态变量 |
| 52 | 📖POPO✈️ | www.popo.tw | 依赖 JS、XPath 或动态变量 |
| 53 | 📖AO3✈️ | 1.ao3-cn.top | 依赖 JS、XPath 或动态变量 |
| 54 | 📖PO18✈️ | www.po18.tw | 依赖 JS、XPath 或动态变量 |
| 55 | 📖镜文学🛫 | mirrorfiction.com | 依赖 JS、XPath 或动态变量 |
| 56 | 📖青花鱼 | allcp.net | 依赖 JS、XPath 或动态变量 |
| 57 | 📖海棠文学 | www.htlvbooks.com | 依赖 JS、XPath 或动态变量 |
| 58 | 📖米国度 | www.myrics.com | 依赖 JS、XPath 或动态变量 |
| 59 | 📖百合会论坛 | bbs.yamibo.com | 依赖 JS、XPath 或动态变量 |
| 60 | 📖废文网 | xn--pxtr7m.com | 依赖 JS、XPath 或动态变量 |
| 61 | 📖百合会（小说） | www.yamibo.com | 搜索 · 无匹配结果 |
| 62 | 📚稻草人 | www.07dcr.com | 依赖 JS、XPath 或动态变量 |
| 63 | 📚九九藏书 | www.99csw.com | 依赖 JS、XPath 或动态变量 |
| 64 | 📚超星图书 | yz4.chaoxing.com | 搜索 · 选择器不兼容 |
| 65 | 📚豆瓣阅读 | read.douban.com | 依赖 JS、XPath 或动态变量 |
| 66 | 📚坏蛋1234 | www.huaidan1234.com | 依赖 JS、XPath 或动态变量 |
| 67 | 📚天天读书 | www.ttd3.cn | 搜索 · 请求超时或中断 |
| 68 | 📚无锡图书馆 | es.bookan.com.cn1 | 依赖 JS、XPath 或动态变量 |
| 69 | 📚 世界名著 | t.icesmall.cn | 依赖 JS、XPath 或动态变量 |
| 70 | 📚移动阅读 | m.ndlib.cn | 依赖 JS、XPath 或动态变量 |
| 71 | 📜豆瓣读书 | www.douban.com | 依赖 JS、XPath 或动态变量 |
| 72 | 📜晋江评论 | m.jjwxc.net | 依赖 JS、XPath 或动态变量 |
| 74 | 📥搬书匠 | www.banshujiang.cn | 缺少必要规则 |
| 75 | 📥知轩藏书 | www.zxcs.info | 缺少必要规则 |
| 76 | 🔎百度贴吧 | tieba.baidu.com | 依赖 JS、XPath 或动态变量 |
| 77 | 🔎百度图片 | image.baidu.com | 依赖 JS、XPath 或动态变量 |
| 81 | 🎉MM小说网 | www.mmtxt.com | 依赖 JS、XPath 或动态变量 |
| 82 | 🎉路虎小说 | m.luhubook.com | 依赖 JS、XPath 或动态变量 |
| 83 | 🎉魔爪小说 | m.wenzhug.com | 依赖 JS、XPath 或动态变量 |
| 84 | 🎉一品小说 | m.ypxxs.com | 依赖 JS、XPath 或动态变量 |
| 85 | 🎉旭日小说 | m.xuribook.com | 依赖 JS、XPath 或动态变量 |

### luanmuc 选测

| 原编号 | 规则 | 入口主机 | 结果或停止环节 |
| ---: | --- | --- | --- |
| 1 | 起点中文（手机版） | m.qidian.com | 采用 · 起点中文网 · 免费章节 |
| 2 | 番茄小说 | fanqienovel.com | 依赖 JS、XPath 或动态变量 |
| 3 | 创世中文 | chuangshi.qq.com | 依赖 JS、XPath 或动态变量 |
| 4 | 红袖添香 | hongxiua.com | 搜索 · 连接被拒绝或重置 |
| 5 | 书旗小说 | www.shuqi.com | 依赖 JS、XPath 或动态变量 |
| 6 | QQ阅读 | ubook.reader.qq.com | 采用 · QQ 阅读 · 免费章节 |
| 7 | 纵横中文 | m.zongheng.com | 依赖 JS、XPath 或动态变量 |
| 8 | 潇湘书院 | www.xxsy.net | 采用 · 潇湘书院 · 免费章节 |
| 9 | 晋江文学 | www.jjwxc.net | 采用 · 晋江文学城 · 免费章节 |
| 10 | 磨铁中文 | api.motie.com | 依赖 JS、XPath 或动态变量 |
| 11 | 黑岩阅读 | www.heiyan.com | 依赖 JS、XPath 或动态变量 |
| 122 | 笔趣阁111 | www.8tsw.com | 依赖 JS、XPath 或动态变量 |
| 124 | 笔趣阁113 | www.biqg8.com | 依赖 JS、XPath 或动态变量 |
| 125 | 笔趣阁114 | www.biqooge.com | 搜索 · HTTP 403 |
| 130 | 笔趣阁119 | www.biquge.company | 搜索 · 请求超时或中断 |
| 136 | 笔趣阁125 | www.biquge5200.cc | 合并至 笔趣阁 · 5200 |
| 142 | 笔趣阁131 | www.biquge99.cc | 合并至 顶点小说网 |
| 145 | 笔趣阁134 | www.biqugesk.org | 采用 · 碧曲书库 |
| 147 | 笔趣阁136 | www.biqukan.cc | 搜索 · 请求超时或中断 |
| 150 | 笔趣阁139 | www.biqusan.com | 采用 · 新笔趣阁 |
| 151 | 笔趣阁140 | www.biqusk.com | 采用 · 必去书库 |
| 152 | 笔趣阁141 | www.biquwx.la | 采用 · 笔尖中文 |
| 153 | 笔趣阁142 | www.biquzw.info | 搜索 · 证书校验失败 |
| 154 | 笔趣阁143 | www.biqvge99.cc | 合并至 顶点小说网 |
| 156 | 笔趣阁145 | www.blquge99.cc | 合并至 顶点小说网 |
| 157 | 笔趣阁146 | www.bqg2.org | 搜索 · HTTP 503 |
| 167 | 笔趣阁156 | www.ibiquge.la | 搜索 · 证书校验失败 |
| 169 | 笔趣阁158 | www.ibiquges.com | 搜索 · 证书校验失败 |
| 173 | 笔趣阁162 | www.piaotian.org | 搜索 · 请求超时或中断 |
| 174 | 笔趣阁163 | www.piaotian.so | 搜索 · HTTP 404 |
| 184 | 笔趣阁173 | www.xbiquge.la | 搜索 · 证书校验失败 |
| 187 | 笔趣阁176 | www.xbiquwx.la | 合并至 笔尖中文 |
| 197 | 笔趣阁186 | www.yuanzunxs.cc | 搜索 · HTTP 404 |
| 277 | 三五中文2 | www.xkushu.com | 搜索 · 无匹配结果 |
| 380 | 书迷楼书 | www.shumilou.co | 搜索 · HTTP 403 |
| 399 | 五六中文1 | www.56yz.com | 采用 · 五六中文网 |
| 400 | 五六中文2 | www.56zw.com | 合并至 五六中文网 |
| 401 | 五六中文3 | www.isu8.com | 合并至 五六中文网 |
| 414 | 亿软网吧1 | www.iyruan.com | 搜索 · 证书校验失败 |
| 415 | 亿软网吧2 | www.yruan.com | 采用 · 亿软小说 |
| 462 | 全本小说16 | www.qbxsb.com | 搜索 · 连接被拒绝或重置 |
| 464 | 全本小说18 | www.quanben.net | 搜索 · HTTP 403 |
| 468 | 全本小说22 | www.xiaoshuo5.org | 搜索 · 无匹配结果 |
| 503 | 刺猬猫猫 | www.ciweimao.com | 正文 · 源站未响应 |
| 535 | 吉内斯小 | www.jnsxs.com | 正文 · HTTP 404 |
| 545 | 吧来读读 | www.xlaidudu.net | 搜索 · 无匹配结果 |
| 616 | 大美书网 | www.dameishuwang.net | 依赖 JS、XPath 或动态变量 |
| 627 | 天域小说5 | www.tycqxs.com | 搜索 · 证书校验失败 |
| 628 | 天域小说6 | www.tycqzw.com | 搜索 · 证书校验失败 |
| 629 | 天域小说7 | www.tycqzw.la | 搜索 · 证书校验失败 |
| 631 | 天域小说9 | www.zmccx.com | 搜索 · 证书校验失败 |
| 651 | 奇书网书4 | www.qishuta.info | 搜索 · 连接被拒绝或重置 |
| 652 | 奇书网书5 | www.qishuta.la | 搜索 · 连接被拒绝或重置 |
| 664 | 妙笔文学 | www.mbtxtt.com | 搜索 · 请求超时或中断 |
| 665 | 妙笔阁阅 | www.mbgbook.com | 搜索 · 请求超时或中断 |
| 833 | 思路客小2 | www.siluke520.com | 搜索 · HTTP 404 |
| 847 | 悟空看书 | www.wkxs.net | 搜索 · 请求超时或中断 |
| 856 | 懒人小说 | www.lrxsw.org | 搜索 · 请求超时或中断 |
| 876 | 择日小说 | www.zrfsxs.com | 搜索 · HTTP 404 |
| 884 | 搜书网书 | www.soshuw.net | 搜索 · HTTP 404 |
| 933 | 无奈书库1 | www.52shuku123.cc | 搜索 · 无匹配结果 |
| 934 | 无奈书库2 | www.52shuku123.org | 正文 · HTTP 404 |
| 951 | 无限小说5 | www.wenxuesk.com | 依赖 JS、XPath 或动态变量 |
| 952 | 无限小说6 | www.wenxuesk.net | 依赖 JS、XPath 或动态变量 |
| 954 | 旧时光书 | www.oldtimescc.com | 搜索 · 请求超时或中断 |
| 972 | 晚班小说 | www.99mk.info | 正文 · HTTP 404 |
| 991 | 来读读书 | www.xlaidudu.org | 搜索 · 无匹配结果 |
| 993 | 来读读破 | www.laidudu.com | 未采用 · 关键词检索复测失败 |
| 1002 | 格格党书5 | www.haogushi8.cc | 正文 · 单次读取请求数过多 |
| 1004 | 格格党站 | www.huilingtian.com | 正文 · 单次读取请求数过多 |
| 1023 | 梦阮读书1 | www.kunnu8.com | 搜索 · 选择器不兼容 |
| 1024 | 梦阮读书2 | www.mengruan.com | 搜索 · 选择器不兼容 |
| 1026 | 棉花糖小 | www.mhtxs.la | 搜索 · 证书校验失败 |
| 1039 | 武林中文 | www.50zww.net | 搜索 · HTTP 410 |
| 1100 | 火高小说2 | www.00shu.info | 合并至 00 小说网 |
| 1101 | 火高小说3 | www.00shuge.com | 采用 · 00 小说网 |
| 1119 | 燃文小说6 | www.ranwen.tw | 搜索 · HTTP 404 |
| 1121 | 燃文小说8 | www.ranwenxs.net | 搜索 · HTTP 404 |
| 1130 | 爱下书小3 | www.aixiawx.com | 搜索 · 无匹配结果 |
| 1131 | 爱下书小4 | www.aixiaxsw.com | 搜索 · 无匹配结果 |
| 1143 | 爱书包阅1 | www.ishubao.org | 搜索 · 证书校验失败 |
| 1144 | 爱书包阅2 | www.shubaoge.org | 正文 · 单次读取请求数过多 |
| 1145 | 爱书包阅3 | www.txt.com | 搜索 · 证书校验失败 |
| 1214 | 甜梦文库1 | www.tmwk.cc | 搜索 · 无匹配结果 |
| 1215 | 甜梦文库2 | www.tmwk9.com | 搜索 · 连接被拒绝或重置 |
| 1245 | 看书小说2 | www.58kanshu.cc | 搜索 · 连接被拒绝或重置 |
| 1305 | 第一小说2 | www.diyitxt.com | 搜索 · 连接被拒绝或重置 |
| 1400 | 蚂蚁文学5 | www.mayiwsk.com | 搜索 · 证书校验失败 |
| 1401 | 蚂蚁文学6 | www.mayiwxw.com | 采用 · 蚂蚁文学 |
| 1489 | 速读谷阅 | www.sudugu.org | 搜索 · 无匹配结果 |
| 1540 | 零零书阅 | www.shu.la | 合并至 00 小说网 |
| 1583 | 风雨小说 | www.fengyu.cc | 搜索 · HTTP 404 |
| 1594 | 馊虎系列 | www.erciyan.com | 搜索 · HTTP 403 |
| 1611 | 鲤鱼乡书1 | www.liyuxiang.vip | 正文 · HTTP 404 |
| 1612 | 鲤鱼乡书2 | www.liyuxiangku.org | 搜索 · 无匹配结果 |
| 1614 | 鲲弩小说 | www.kunnu.com | 搜索 · 无匹配结果 |
| 1631 | 龙腾小说1 | www.10000api.net | 正文 · 正文过短、分页不全、乱码或需验证 |
| 1637 | PO18_御宅屋 | www.po18xs.com | 搜索 · 请求超时或中断 |
| 1648 | UPU小说网🔞 | www.upu.cc | 搜索 · HTTP 404 |
| 1800 | 🔞 色小说网 | www.sssxsw.com | 搜索 · HTTP 204 |
| 1902 | 🚬 夜书文苑 | www.yeshuyuan.com | 搜索 · 请求超时或中断 |
