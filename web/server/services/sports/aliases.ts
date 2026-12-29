import type { SportCategory, SportsMatch } from './types.js';

/** [标准英文键, 中文展示名, ...其他中英文别名] */
const ENTITY_TABLE: Array<[string, string, ...string[]]> = [
  // 网球男子球星
  ['carlos alcaraz', '阿尔卡拉斯', 'alcaraz', '阿卡'],
  ['novak djokovic', '德约科维奇', 'djokovic', '德约', '焦科维奇'],
  ['jannik sinner', '辛纳', 'sinner'],
  ['alexander zverev', '兹韦列夫', 'zverev', '兹维列夫', '紫薇'],
  ['daniil medvedev', '梅德韦杰夫', 'medvedev', '梅德维德夫', '梅总'],
  ['lorenzo musetti', '穆塞蒂', 'musetti', '穆塞提'],
  ['casper ruud', '鲁德', 'ruud'],
  ['taylor fritz', '弗里茨', 'fritz'],
  ['alex de minaur', '德米纳尔', 'de minaur'],
  ['andrey rublev', '卢布列夫', 'rublev'],
  ['stefanos tsitsipas', '西西帕斯', 'tsitsipas'],
  ['holger rune', '鲁内', 'rune'],
  ['ben shelton', '谢尔顿', 'shelton'],
  ['jack draper', '德雷珀', 'draper'],
  ['frances tiafoe', '蒂亚福', 'tiafoe'],
  ['grigor dimitrov', '迪米特洛夫', 'dimitrov'],
  ['tommy paul', '保罗', 'paul'],
  ['hubert hurkacz', '胡尔卡奇', 'hurkacz'],
  ['felix auger-aliassime', '阿利亚西姆', 'auger-aliassime'],
  ['ugo humbert', '安贝尔', 'humbert'],
  ['arthur fils', '菲斯', 'fils'],
  ['dino prižmić', '普里兹米奇', 'dino prizmic'],
  ['alexander shevchenko', '舍甫琴科'],
  ['jérôme kym', '基姆', 'jerome kym'],
  ['arthur féry', '费里', 'arthur fery'],
  ['flavio cobolli', '科博利'],
  ['jiří lehečka', '莱赫奇卡', 'jiri lehecka'],
  ['alexander blockx', '布洛克斯'],
  ['tomás martín etcheverry', '埃切维里', 'tomas martin etcheverry', 'tomas etcheverry'],
  ['tomás etcheverry', '埃切维里'],
  ['karen khachanov', '卡恰诺夫', 'khachanov'],
  ['sebastian korda', '科达', 'korda'],
  ['matteoberrettini', '贝雷蒂尼', 'matteo berrettini', 'berrettini'],
  ['zhizhen zhang', '张之臻', 'zhang zhizhen'],
  ['juncheng shang', '商竣程', 'shang juncheng'],
  ['yunchaokete bu', '布云朝克特', 'bu yunchaokete'],
  // 网球女子球星
  ['aryna sabalenka', '萨巴伦卡', 'sabalenka'],
  ['iga swiatek', '斯瓦泰克', 'swiatek', '斯维亚泰克'],
  ['coco gauff', '高芙', 'gauff'],
  ['qinwen zheng', '郑钦文', 'zheng qinwen'],
  ['elena rybakina', '莱巴金娜', 'rybakina'],
  ['jasmine paolini', '保利尼', 'paolini'],
  ['jessica pegula', '佩古拉', 'pegula'],
  ['emma navarro', '纳瓦罗', 'navarro'],
  ['daria kasatkina', '卡萨金娜', 'kasatkina'],
  ['barbora krejcikova', '克雷吉茨科娃', 'krejcikova'],
  ['mirra andreeva', '米拉·安德烈耶娃', 'andreeva'],
  ['naomi osaka', '大坂直美', 'osaka'],
  ['xinyu wang', '王欣瑜', 'wang xinyu'],
  // 网球赛事
  ['six kings slam', '利雅得六王赛', 'six kings', '六王赛', '六王大满贯', '沙特六王赛'],
  ['united cup', '联合杯'],
  ['australian open', '澳网'],
  ['french open', '法网', 'roland garros'],
  ['wimbledon', '温网'],
  ['us open', '美网'],
  ['next gen atp finals', 'ATP新生代总决赛'],
  ['atp finals', 'ATP年终总决赛'],
  ['wta finals', 'WTA年终总决赛'],
  ['davis cup', '戴维斯杯'],

  // NBA 30 支球队
  ['los angeles lakers', '湖人', 'lakers', 'la lakers'],
  ['golden state warriors', '勇士', 'warriors'],
  ['boston celtics', '凯尔特人', 'celtics'],
  ['denver nuggets', '掘金', 'nuggets'],
  ['milwaukee bucks', '雄鹿', 'bucks'],
  ['phoenix suns', '太阳', 'suns'],
  ['dallas mavericks', '独行侠', 'mavericks'],
  ['la clippers', '快船', 'los angeles clippers', 'clippers'],
  ['oklahoma city thunder', '雷霆', 'thunder'],
  ['minnesota timberwolves', '森林狼', 'timberwolves'],
  ['new york knicks', '尼克斯', 'knicks'],
  ['miami heat', '热火', 'heat'],
  ['philadelphia 76ers', '76人', '76ers', '费城'],
  ['cleveland cavaliers', '骑士', 'cavaliers'],
  ['houston rockets', '火箭', 'rockets'],
  ['san antonio spurs', '马刺', 'spurs'],
  ['memphis grizzlies', '灰熊', 'grizzlies'],
  ['new orleans pelicans', '鹈鹕', 'pelicans'],
  ['toronto raptors', '猛龙', 'raptors'],
  ['indiana pacers', '步行者', 'pacers'],
  ['orlando magic', '魔术', 'magic'],
  ['atlanta hawks', '老鹰', 'hawks'],
  ['chicago bulls', '公牛', 'bulls'],
  ['brooklyn nets', '篮网', 'nets'],
  ['sacramento kings', '国王', 'kings'],
  ['detroit pistons', '活塞', 'pistons'],
  ['charlotte hornets', '黄蜂', 'hornets'],
  ['washington wizards', '奇才', 'wizards'],
  ['utah jazz', '爵士', 'jazz'],
  ['portland trail blazers', '开拓者', 'trail blazers', 'blazers'],

  // CBA 与澳篮，避免同名队伍被误归为 NBA 球队
  ['ningbo rockets', '宁波火箭'],
  ['shenzhen leopards', '深圳'],
  ['guangdong southern tigers', '广东'],
  ['liaoning flying leopards', '辽宁'],
  ['beijing ducks', '北京首钢'],
  ['beijing royal fighters', '北京北控'],
  ['shanghai sharks', '上海'],
  ['zhejiang golden bulls', '浙江稠州'],
  ['zhejiang lions', '浙江广厦'],
  ['xinjiang flying tigers', '新疆'],
  ['jiangsu dragons', '江苏'],
  ['shandong golden stars', '山东'],
  ['shanxi brave dragons', '山西'],
  ['jilin northeast tigers', '吉林'],
  ['tianjin gold lions', '天津'],
  ['guangzhou loong lions', '广州'],
  ['nanjing monkey king', '南京同曦'],
  ['fujian sturgeons', '福建'],
  ['qingdao eagles', '青岛'],
  ['sichuan blue whales', '四川'],
  ['sydney kings', '悉尼国王'],
  ['melbourne united', '墨尔本联'],

  // 足球豪门与主流联赛
  ['manchester city', '曼城', 'man city'],
  ['manchester united', '曼联', 'man utd'],
  ['arsenal', '阿森纳'],
  ['liverpool', '利物浦'],
  ['chelsea', '切尔西'],
  ['tottenham hotspur', '热刺', 'tottenham'],
  ['newcastle united', '纽卡斯尔', 'newcastle', '纽卡'],
  ['aston villa', '阿斯顿维拉', '维拉'],
  ['brighton', '布莱顿', 'brighton & hove albion'],
  ['west ham united', '西汉姆联', 'west ham'],
  ['everton', '埃弗顿'],
  ['fulham', '富勒姆'],
  ['brentford', '布伦特福德'],
  ['crystal palace', '水晶宫'],
  ['nottingham forest', '诺丁汉森林'],
  ['wolverhampton', '狼队', 'wolves'],
  ['leicester city', '莱斯特城', 'leicester'],
  ['leeds united', '利兹联', 'leeds'],
  ['hull city', '赫尔城', 'hull'],
  ['real madrid', '皇家马德里', '皇马'],
  ['barcelona', '巴塞罗那', 'fc barcelona', '巴萨'],
  ['atletico madrid', '马德里竞技', '马竞'],
  ['sevilla', '塞维利亚'],
  ['villarreal', '比利亚雷亚尔'],
  ['real sociedad', '皇家社会'],
  ['athletic bilbao', '毕尔巴鄂竞技', 'athletic club'],
  ['bayern munich', '拜仁慕尼黑', 'bayern', '拜仁'],
  ['borussia dortmund', '多特蒙德', 'dortmund', '多特'],
  ['bayer leverkusen', '勒沃库森', 'leverkusen'],
  ['rb leipzig', '莱比锡红牛', 'leipzig'],
  ['inter milan', '国际米兰', 'inter', '国米'],
  ['ac milan', 'AC米兰', 'milan', '米兰'],
  ['juventus', '尤文图斯', '尤文'],
  ['napoli', '那不勒斯'],
  ['as roma', '罗马', 'roma'],
  ['lazio', '拉齐奥'],
  ['atalanta', '亚特兰大'],
  ['paris saint-germain', '巴黎圣日耳曼', 'psg', '大巴黎'],
  ['marseille', '马赛', 'olympique marseille'],
  ['lyon', '里昂', 'olympique lyonnais'],
  ['monaco', '摩纳哥', 'as monaco'],
  ['premier league', '英超'],
  ['championship', '英冠'],
  ['la liga', '西甲'],
  ['bundesliga', '德甲'],
  ['serie a', '意甲'],
  ['ligue 1', '法甲'],
  ['uefa champions league', '欧冠', 'champions league'],
  ['uefa europa league', '欧联杯', 'europa league'],
  ['fa cup', '英足总杯'],
  ['efl cup', '英联杯', 'carabao cup'],
];

// 联合杯国家队名只做完整匹配，避免把俱乐部名的末尾误认成国家。
const NATIONAL_TEAMS = new Map([
  ['argentina', '阿根廷'], ['australia', '澳大利亚'], ['belgium', '比利时'],
  ['canada', '加拿大'], ['croatia', '克罗地亚'], ['czechia', '捷克'],
  ['czech republic', '捷克'], ['denmark', '丹麦'], ['france', '法国'],
  ['germany', '德国'], ['great britain', '英国'], ['greece', '希腊'],
  ['hungary', '匈牙利'], ['italy', '意大利'], ['kazakhstan', '哈萨克斯坦'],
  ['poland', '波兰'], ['spain', '西班牙'], ['switzerland', '瑞士'],
  ['united states', '美国'], ['united states of america', '美国'], ['usa', '美国'],
]);

const TOKEN_TO_CANONICAL = new Map<string, string>();
const ENGLISH_TO_ZH = new Map<string, string>();

for (const [canonical, zh, ...rest] of ENTITY_TABLE) {
  const cLower = canonical.toLowerCase();
  TOKEN_TO_CANONICAL.set(cLower, cLower);
  TOKEN_TO_CANONICAL.set(zh.toLowerCase(), cLower);
  ENGLISH_TO_ZH.set(cLower, zh);
  for (const alias of rest) {
    const aLower = alias.toLowerCase();
    TOKEN_TO_CANONICAL.set(aLower, cLower);
    if (/^[a-z0-9 .&-]+$/i.test(aLower) && aLower.length >= 4) {
      ENGLISH_TO_ZH.set(aLower, zh);
    }
  }
}

export function normalizeText(input: string): string {
  return String(input || '')
    .toLowerCase()
    .replace(/[（(][^）)]*[）)]/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, ' ')
    .trim();
}

/** 将英文选手名/球队名优先翻译为中文展示名（未命中保留原名） */
export function localizeCompetitorName(raw: string, exactOnly = false): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  if (/[\u4e00-\u9fa5]/.test(trimmed)) return trimmed;
  const lower = trimmed.toLowerCase();
  const exact = NATIONAL_TEAMS.get(lower) || ENGLISH_TO_ZH.get(lower);
  if (exact || exactOnly) return exact || trimmed;
  // 匹配完整词或知名姓氏（例如 "C. Alcaraz"）
  for (const [eng, zh] of ENGLISH_TO_ZH.entries()) {
    if (eng.length >= 5 && (lower === eng || lower.endsWith(` ${eng}`))) {
      return zh;
    }
  }
  return trimmed;
}

// 比分源与直播源的主客顺序可能相反，不能按数组位置直接复制队徽。
export function supplementBadges(target: SportsMatch, source: SportsMatch) {
  if (!['football', 'basketball', 'tennis'].includes(target.sport)) return;
  if (!source.homeLogo && !source.awayLogo) return;
  const key = (name: string) => {
    const normalized = normalizeText(localizeCompetitorName(name, true));
    return TOKEN_TO_CANONICAL.get(normalized) || normalized;
  };
  const home = key(source.home);
  const away = key(source.away);
  for (const side of ['home', 'away'] as const) {
    if (target[`${side}Logo`] || !target[side]) continue;
    const team = key(target[side]);
    if (team === home) target[`${side}Logo`] = source.homeLogo;
    else if (team === away) target[`${side}Logo`] = source.awayLogo;
  }
}

/** 将英文赛事/轮次名翻译为中文展示名 */
export function localizeLeagueName(raw: string): string {
  let out = String(raw || '').trim();
  if (!out) return '';
  const replacements: Array<[RegExp, string]> = [
    [/^NCAA Basketball \(W\)$/i, 'NCAA 女篮'],
    [/^NCAA Basketball$/i, 'NCAA 男篮'],
    [/^NBA G League(?: · Regular Season)?$/i, 'NBA-G'],
    [/^Korean Basketball League(?: · Regular Season)?$/i, '韩篮甲'],
    [/^Non League Premier$/i, '英格兰非职业超级联赛'],
    [/^Club Friendlies$/i, '球会友谊赛'],
    [/^Serie C$/i, '意丙'],
    [/^Primera Division RFEF$/i, '西协甲'],
    [/^Segunda RFEF$/i, '西协乙'],
    [/^La ?Liga 2$/i, '西乙'],
    [/^Regular Season$/i, '常规赛'],
    [/^Group (\w+)$/i, '$1组'],
    [/^(\d+)(?:st|nd|rd|th) Round$/i, '第$1轮'],
    [/^(\d+)(?:st|nd|rd|th) Stage$/i, '第$1阶段'],
    [/^Play-in$/i, '附加赛'],
    [/^Grand Final$/i, '总决赛'],
    [/\bSix Kings Slam\b/gi, '利雅得六王赛'],
    [/\bUnited Cup\b/gi, '联合杯'],
    [/\bAustralian Open\b/gi, '澳网'],
    [/\bFrench Open\b|\bRoland Garros\b/gi, '法网'],
    [/\bWimbledon\b/gi, '温网'],
    [/\bUS Open\b/gi, '美网'],
    [/\bNext Gen ATP Finals\b/gi, 'ATP新生代总决赛'],
    [/\bATP Finals\b/gi, 'ATP年终总决赛'],
    [/\bWTA Finals\b/gi, 'WTA年终总决赛'],
    [/\bPremier League\b/gi, '英超'],
    [/\bChampionship\b/gi, '英冠'],
    [/\bLa ?Liga\b/gi, '西甲'],
    [/\bBundesliga\b/gi, '德甲'],
    [/\bSerie A\b/gi, '意甲'],
    [/\bLigue 1\b/gi, '法甲'],
    [/\bUEFA Champions League\b|\bChampions League\b/gi, '欧冠'],
    [/\bUEFA Europa League\b|\bEuropa League\b/gi, '欧联杯'],
    [/\bSemi[- ]?Finals?\b/gi, '半决赛'],
    [/\bQuarter[- ]?Finals?\b/gi, '1/4决赛'],
    [/\b(?:Third|3rd)[- ]?Place\b/gi, '季军赛'],
    [/\bRound of 16\b/gi, '16强赛'],
    [/\bRound of 32\b/gi, '32强赛'],
    [/\bRound of 64\b/gi, '64强赛'],
    [/\bFinal\b/gi, '决赛'],
    [/\bQualification\b|\bQualifying\b/gi, '资格赛'],
  ];
  for (const [re, zh] of replacements) {
    out = out.replace(re, zh);
  }
  return out.replace(/\s*-\s*/g, ' · ').replace(/\s+/g, ' ').trim();
}

/** 将 365Scores 英文状态文本中文化 */
export function localizeStatusText(raw: string): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  const map: Array<[RegExp, string]> = [
    [/^Ended$|^结束$/i, '已结束'],
    [/^Final$/i, '完场'],
    [/^Full[- ]?Time$|^FT$/i, '完场'],
    [/^Scheduled$/i, '未开赛'],
    [/^Postponed$/i, '推迟'],
    [/^Cancelled$/i, '取消'],
    [/^Walkover$/i, '退赛'],
    [/^Half[- ]?Time$|^HT$/i, '中场休息'],
    [/^Set\s*(\d+)$/i, '第$1盘'],
    [/^S(\d+)$/i, '第$1盘'],
    [/^Q(\d+)$/i, '第$1节'],
    [/^(\d+)(?:st|nd|rd|th)\s*Quarter$/i, '第$1节'],
    [/^1st\s*Half$/i, '上半场'],
    [/^2nd\s*Half$/i, '下半场'],
    [/^OT$|^Overtime$/i, '加时'],
  ];
  for (const [re, zh] of map) {
    if (re.test(s)) return s.replace(re, zh);
  }
  return s;
}

/** 提取文本中的归一化语义词元（包含映射后的标准中英文别名） */
export function extractCanonicalTokens(input: string): Set<string> {
  const norm = normalizeText(input);
  const out = new Set<string>();
  if (!norm) return out;

  for (const [alias, canonical] of TOKEN_TO_CANONICAL.entries()) {
    if (alias.length >= 2 && norm.includes(alias)) {
      out.add(canonical);
    }
  }

  for (const part of norm.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]+$/.test(part)) {
      if (
        part.length >= 3 &&
        !['the', 'and', 'cup', 'pro', 'open', 'club', 'city', 'united', 'live'].includes(part)
      ) {
        out.add(TOKEN_TO_CANONICAL.get(part) || part);
      }
    } else if (part.length >= 2) {
      out.add(TOKEN_TO_CANONICAL.get(part) || part);
    }
  }
  return out;
}

export function computeMatchSimilarity(
  a: { title: string; home: string; away: string; league: string; startTs: number },
  b: { title: string; home: string; away: string; league: string; startTs: number },
): number {
  if (a.startTs > 0 && b.startTs > 0 && Math.abs(a.startTs - b.startTs) > 14 * 3600_000) {
    return 0;
  }

  const aComp = extractCanonicalTokens(`${a.home} ${a.away} ${a.title}`);
  const bComp = extractCanonicalTokens(`${b.home} ${b.away} ${b.title}`);
  if (aComp.size === 0 || bComp.size === 0) return 0;

  let overlap = 0;
  for (const t of aComp) {
    if (bComp.has(t)) overlap += 1;
  }
  if (overlap === 0) return 0;

  let score = overlap * 0.45;
  if (a.startTs > 0 && b.startTs > 0) {
    const diffMin = Math.abs(a.startTs - b.startTs) / 60_000;
    if (diffMin <= 45) score += 0.25;
    else if (diffMin <= 180) score += 0.12;
  }
  const aLeague = extractCanonicalTokens(a.league);
  const bLeague = extractCanonicalTokens(b.league);
  for (const t of aLeague) {
    if (bLeague.has(t)) {
      score += 0.15;
      break;
    }
  }
  return Math.min(1, score);
}

export const SPORT_KEYWORDS: Record<Exclude<SportCategory, 'all'>, string[]> = {
  tennis: ['网球', 'tennis', 'atp', 'wta', '澳网', '法网', '温网', '美网', '六王'],
  football: ['足球', '英超', '西甲', '德甲', '意甲', '法甲', '欧冠', '英冠', '亚冠', '中超', 'soccer', 'football'],
  basketball: ['篮球', 'nba', 'cba', 'wcba', 'basketball'],
  table_tennis: ['乒乓', 'wtt', 'ittf', 'table tennis'],
  badminton: ['羽毛球', 'bwf', 'badminton'],
  f1: ['f1', '赛车', 'motogp', 'formula'],
  snooker: ['斯诺克', '台球', 'snooker'],
  other: ['排球', '棒球', '冰球', '高尔夫', '搏击', 'ufc'],
};
