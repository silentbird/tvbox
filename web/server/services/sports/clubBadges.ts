import type { SportsMatch } from './types.js';

// 仅有中文队名的直播源没有 competitor ID，按项目和确切队名补图。
const nba: Record<string, number> = {
  凯尔特人: 1300, 活塞: 1301, 魔术: 1302, 骑士: 1303, 奇才: 1304, 猛龙: 1305,
  '76人': 1306, 老鹰: 1307, 篮网: 1308, 步行者: 1309, 公牛: 1310, 黄蜂: 1311,
  雄鹿: 1312, 尼克斯: 1313, 热火: 1314, 鹈鹕: 1315, 马刺: 1316, 湖人: 1317,
  爵士: 1318, 火箭: 1319, 太阳: 1320, 独行侠: 1321, 勇士: 1322, 掘金: 1323,
  开拓者: 1324, 国王: 1325, 快船: 1326, 灰熊: 1327, 森林狼: 1328, 雷霆: 1330,
};

const football: Record<string, number> = {
  阿森纳: 104, 曼联: 105, 切尔西: 106, 埃弗顿: 107, 利物浦: 108, 阿斯顿维拉: 109,
  曼城: 110, 热刺: 114, 纽卡斯尔联: 116, 纽卡斯尔: 116, 桑德兰: 117, 富勒姆: 120,
  布莱顿: 38, 赫尔城: 11, 利兹联: 36, 诺丁汉森林: 29, 水晶宫: 10, 伯恩茅斯: 50,
  考文垂: 24, 布伦特福德: 63, 伊普斯维奇: 9, 伊普斯维奇城: 9,
  皇家马德里: 131, 皇马: 131, 巴塞罗那: 132, 巴萨: 132, 比利亚雷亚尔: 133,
  马德里竞技: 134, 马竞: 134, 塞维利亚: 135, 西班牙人: 136, 桑坦德竞技: 137,
  瓦伦西亚: 139, 赫塔菲: 140, 奥萨苏纳: 143, 毕尔巴鄂竞技: 144, 皇家贝蒂斯: 146,
  拉科鲁尼亚: 148, 莱万特: 150, 马拉加: 152, 皇家社会: 154, 埃尔切: 156, 塞尔塔: 158,
  阿拉维斯: 168, 巴列卡诺: 174, 国际米兰: 224, 国米: 224, 罗马: 225, 尤文图斯: 226,
  AC米兰: 227, 佛罗伦萨: 228, 乌迪内斯: 229, 热那亚: 231, 亚特兰大: 232, 那不勒斯: 234,
  都灵: 235, 拉齐奥: 236, 帕尔马: 241, 卡利亚里: 243, 博洛尼亚: 245, 莱切: 246,
  弗罗西诺内: 254, 萨索洛: 266, 蒙扎: 293, 威尼斯: 308, 科莫: 6117,
  拜仁慕尼黑: 331, 拜仁: 331, 云达不莱梅: 332, 勒沃库森: 333, 汉堡: 334, 沙尔克04: 335,
  法兰克福: 337, 斯图加特: 338, 多特蒙德: 341, 门兴格拉德巴赫: 349, 科隆: 350,
  霍芬海姆: 351, 美因茨: 352, 美因茨05: 352, 弗赖堡: 354, 奥格斯堡: 358, 帕德博恩: 366,
  柏林联合: 392, 埃弗斯堡: 418, 莱比锡红牛: 7171, RB莱比锡: 7171,
  里昂: 465, 勒芒: 468, 马赛: 469, 尼斯: 470, 摩纳哥: 471, 洛里昂: 472,
  欧塞尔: 476, 雷恩: 477, 里尔: 478, 斯特拉斯堡: 479, 巴黎圣日耳曼: 480,
  朗斯: 481, 图卢兹: 482, 勒阿弗尔: 485, 特鲁瓦: 488, 昂热: 493, 布雷斯特: 534, 巴黎FC: 6075,
};

// 联合杯选手和国家队的 type 都是 4，且部分国家队的 countryId 指向 ATP。
const tennisCountries: Record<string, string> = {
  阿根廷: 'ar', 澳大利亚: 'au', 比利时: 'be', 加拿大: 'ca', 克罗地亚: 'hr', 捷克: 'cz',
  丹麦: 'dk', 法国: 'fr', 德国: 'de', 英国: 'gb', 希腊: 'gr', 匈牙利: 'hu',
  意大利: 'it', 哈萨克斯坦: 'kz', 波兰: 'pl', 西班牙: 'es', 瑞士: 'ch', 美国: 'us',
  中国: 'cn', 日本: 'jp', 韩国: 'kr', 塞尔维亚: 'rs', 挪威: 'no', 荷兰: 'nl', 巴西: 'br',
};

export function tennisFlag(name: string) {
  if (Object.hasOwn(tennisCountries, name)) return `/flags/${tennisCountries[name]}.svg`;
}

export function competitorImage(id?: number) {
  if (!id || !Number.isSafeInteger(id) || id <= 0) return;
  return `https://imagecache.365scores.com/image/upload/f_png,w_80,h_80,c_limit,q_auto:eco,dpr_1/competitors/${id}`;
}

export function fallbackBadge(match: SportsMatch, side: 'home' | 'away') {
  if (match.sport === 'football') return competitorImage(football[match[side]]);
  if (match.sport === 'basketball' && match.league === 'NBA') return competitorImage(nba[match[side]]);
  if (match.sport === 'tennis') return tennisFlag(match[side]);
}
