import type { HomeContent, MovieItem, VodInfo, VodPlaySource } from '../types.js';

const NON_VIDEO_SITE_NAME_RE =
  /音乐|听书|有声|歌曲|戏曲|课堂|教育|启蒙|早教|幼儿|国学|相声|小品|评书|电台|小说|阅读|广播|播客|音乐台|演唱会|广场舞|健身|养生|短剧解说|电影解说|看球|体育|虎牙直播|斗鱼|310直播|JRKAN|兔小贝|推送|配置中心|我的网盘|网盘管理|日期:|(?<![a-z])(?:DJ|MV)(?![a-z])/i;
const NON_VIDEO_SITE_KEY_RE =
  /(?:^|[_-])(music|book|ting|audio|xiqu|biliych|radio|novel|push|sport|live|douyu|tuxiaobei|config)|教育|课堂|推送|配置/i;
/** 明确是正常影视/动漫/短剧采集站时避免被“直播/虎牙”等词误伤 */
const VOD_WHITELIST_RE = /虎牙(?:采集|资源)|影视采集|资源站/i;

const AD_WARNING_RE = /有广|勿信广告|不要信广告|切勿相信|澳门|博彩|赌博|彩票/;
const ONGOING_UPDATE_RE =
  /更新至|连载|今日|最新|新更|抢先|第\s*\d+\s*[集话期]|更至|EP?\s*\d+/i;

export interface ResolutionSignal {
  /** 4K(60) > 2K(50) > 1080P/蓝光(40) > HD(30) > 720P(25) > 未知(20) > 标清(15) > TC/枪版(5) */
  tier: number;
  label: string | null;
}

export interface ListContentSignal {
  categoryCount: number;
  videoCount: number;
  recentYearRatio: number | null;
  newestYear: number | null;
  ongoingUpdateRatio: number | null;
  avgQualityTier: number | null;
  bestQualityLabel: string | null;
  hasAdWarning: boolean;
}

export interface StreamProbeSummary {
  tested: number;
  alive: number;
  dead: number;
  bestFlag?: string;
  bestLatencyMs?: number | null;
}

export interface DetailContentSignal {
  bestQualityTier: number;
  bestQualityLabel: string | null;
  /** 画质判定来源：probe=256KB媒体头实测，size=网盘体积推算，none=未测/无体积信息 */
  qualitySource: 'probe' | 'size' | 'none';
  streamProbe?: StreamProbeSummary;
  hasPan: boolean;
  panLabels: string[];
  hasOriginalStream: boolean;
  hasAdWarning: boolean;
  sourceFlagsCount: number;
  maxEpisodesCount: number;
  vodYear: number | null;
}

export function isNonVideoSite(siteKey: string, siteName: string, siteApi?: string): boolean {
  if (VOD_WHITELIST_RE.test(siteName)) return false;
  if (siteApi && /csp_(?:Push|Live|Sport)/i.test(siteApi)) return true;
  return NON_VIDEO_SITE_NAME_RE.test(siteName) || NON_VIDEO_SITE_KEY_RE.test(siteKey);
}

const CANONICAL_SITE_ALIASES: Array<[RegExp, string]> = [
  [/^(?:玩偶哥哥|阿里玩偶|玩偶|玩耦|wogg|wo4k|wanoupan|玩偶聚合\d*)$/i, '玩偶'],
  [/^(?:木偶哥哥|木偶|muou)$/i, '木偶'],
  [/^(?:多多影音|多多|duoduo)$/i, '多多'],
  [/^(?:虎斑盘|虎斑|huban)$/i, '虎斑'],
  [/^(?:至臻盘|至臻|zhizhen)$/i, '至臻'],
  [/^(?:蜡笔盘|蜡笔|labi)$/i, '蜡笔'],
  [/^(?:二小放牛娃|二小|erxiao)$/i, '二小'],
  [/^(?:闪电优汐|闪电|shandian)$/i, '闪电'],
  [/^(?:欧哥|欧歌|ouge)$/i, '欧歌'],
  [/^(?:立播|libvio|lib)$/i, 'libvio'],
  [/^(?:低端|ddys)$/i, '低端'],
  [/^(?:厂长|czzy|changzhang)$/i, '厂长'],
  [/^(?:量子|lzzy|liangzi)$/i, '量子'],
  [/^(?:非凡|ffzy|feifan)$/i, '非凡'],
  [/^(?:暴风|暴风影音|bfzy)$/i, '暴风'],
  [/^(?:极速|jszy)$/i, '极速'],
  [/^(?:金鹰|jyzy)$/i, '金鹰'],
  [/^(?:卧龙|wlzy)$/i, '卧龙'],
  [/^(?:光速|gszy)$/i, '光速'],
  [/^(?:红牛|hnzy)$/i, '红牛'],
  [/^(?:无尽|wjzy)$/i, '无尽'],
  [/^(?:索尼|snzy)$/i, '索尼'],
  [/^(?:如意|ryzy)$/i, '如意'],
  [/^(?:旺旺|wwzy)$/i, '旺旺'],
  [/^(?:黑木耳|木耳|heimuer)$/i, '黑木耳'],
  [/^(?:ikun|ik)$/i, 'ikun'],
  [/^(?:瓜子|guazi)$/i, '瓜子'],
  [/^(?:农民|nongmin)$/i, '农民'],
  [/^(?:骚火|saohuo)$/i, '骚火'],
  [/^(?:荐片|jianpian)$/i, '荐片'],
  [/^(?:素白白|subaibai)$/i, '素白白'],
  [/^(?:厂长|czzy)$/i, '厂长'],
  [/^(?:耐看|naikan)$/i, '耐看'],
  [/^(?:毒舌|dushe)$/i, '毒舌'],
  [/^(?:热播|rebo)$/i, '热播'],
  [/^(?:小苹果|pingguo)$/i, '小苹果'],
  [/^(?:电影天堂|天堂|dytt)$/i, '电影天堂'],
  [/^(?:爱旦|艾旦|lovedan)$/i, '爱旦'],
  [/^(?:哔哩哔哩|哔哩|哔哔|bili)$/i, '哔哩'],
  [/^(?:星芽短剧|星芽)$/i, '星芽短剧'],
  [/^(?:河马短剧|河马)$/i, '河马短剧'],
  [/^(?:红果短剧|红果)$/i, '红果短剧'],
];

/**
 * 计算站点的语义归并分组键（用于 Layer-2「同站择优去重」）：
 * 剥离表情、装饰符、分辨率/协议标签、订阅源前缀及常见别名，将跨协议/跨 JAR 的同一站点归入同组。
 */
export function computeCanonicalSiteGroup(site: {
  key: string;
  name: string;
  runtime?: string;
  api?: string;
}): string | null {
  let n = (site.name || '').trim();
  if (!n) return null;

  // 1) 去 Emoji、变体选择符与常见装饰符
  n = n
    .replace(/[\u{1F000}-\u{1FFFF}\u2600-\u27BF\uFE0F\u200D]/gu, ' ')
    .replace(/[┃｜|┆丨•·*▪▫◆◇■□●○★☆❤♥♡♠♣♦]+/g, ' ')
    .replace(/[()（）[\]【】<>《》]/g, ' ')
    .replace(/[①②③④⑤⑥⑦⑧⑨⑩]/g, ' ');

  // 2) 去订阅前缀 / 通用前缀
  n = n
    .replace(/^(?:雷蒙影视规则专线|雷蒙影视|乐哥甄选|夏夏影视|小飞|初忆|影视|搜索|云盘|弹幕|直播|体育|动漫|短剧频道|新)\s+/i, '')
    .replace(/乐哥甄选|高峰不卡/g, ' ');

  // 3) 去画质/协议/线路/备用标签
  n = n
    .replace(/(?:^|\s)(?:4k|2k|1080p?|720p?|hd|bd|蓝光|超清|高清|原画|臻享|弹幕|直连|秒播|app|drpy|xbpq|catjs|jar|js|py|html|切|备用?\d*|线路\d*|专线\d*)(?=$|\s)/gi, ' ')
    .replace(/(?:4k|2k|1080p|弹幕|直连|秒播|drpy|xbpq|catjs|jar|app|html)$/gi, '')
    .replace(/(?:采集|资源站?|网盘|云盘|影视|影院|电影|视频|剧场)$/g, '')
    .replace(/\s+/g, '')
    .replace(/[-_.,:：!！?？~～/\\]+/g, '')
    .toLowerCase()
    .trim();

  // 再次剥离粘连在末尾的 4k/2k/app/盘/备用数字
  n = n
    .replace(/(?:4k|2k|1080p|弹幕|直连|秒播|drpy|xbpq|catjs|jar|js|py|app|盘|备\d*)+$/gi, '')
    .trim();

  if (n.length < 2) return null;

  for (const [re, canonical] of CANONICAL_SITE_ALIASES) {
    if (re.test(n)) return canonical;
  }
  return n;
}

function tryDecodeBase64Snippet(raw: string): string {
  if (!raw || raw.length > 4096 || !raw.startsWith('eyJ')) return '';
  try {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
    return Buffer.from(normalized, 'base64').toString('utf8').slice(0, 512);
  } catch {
    return '';
  }
}

function detectPanLabelFromText(text: string): string | null {
  if (!text) return null;
  if (/夸克|夸父|quark|pan\.quark\.cn/i.test(text)) return '夸克';
  if (/百度|度盘|bdpan|baidu|pan\.baidu\.com|yun\.baidu\.com/i.test(text)) return '百度';
  if (/(?:^|[^a-z])uc(?:[^a-z]|$)|优视|优汐|drive\.uc\.cn|fast\.uc\.cn/i.test(text)) return 'UC';
  if (/(?:^|[^0-9])115(?:[^0-9]|$)|pan115|115\.com|115cdn\.com/i.test(text)) return '115';
  if (/阿里|阿狸|小纸条|alipan|aliyundrive/i.test(text)) return '阿里';
  if (/天翼|天意|189云|tianyi|cloud\.189\.cn/i.test(text)) return '天翼';
  if (/123盘|123云|123pan|123684|123865/i.test(text)) return '123盘';
  if (/移动|和彩云|caiyun|yidong|yun\.139\.com/i.test(text)) return '移动';
  if (/迅雷|xunlei|pan\.xunlei\.com/i.test(text)) return '迅雷';
  if (/网盘|云盘/.test(text)) return '网盘';
  return null;
}

function parseFileSizeGB(text: string): number {
  if (!text) return 0;
  const explicit = text.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)(?![a-z])/i);
  if (explicit) {
    const val = Number.parseFloat(explicit[1]);
    const unit = explicit[2].toUpperCase();
    if (!Number.isFinite(val) || val <= 0) return 0;
    if (unit === 'TB') return val * 1024;
    if (unit === 'GB') return val;
    if (unit === 'MB') return val / 1024;
  }
  const compact = text.match(
    /(?:[\[(（]\s*(\d+(?:\.\d+)?)\s*([GM])\s*[\])）]|(\d+\.\d+)\s*([GM])(?![a-z]))/i,
  );
  if (compact) {
    const val = Number.parseFloat(compact[1] || compact[3]);
    const unit = (compact[2] || compact[4] || '').toUpperCase();
    if (!Number.isFinite(val) || val <= 0) return 0;
    return unit === 'G' ? val : val / 1024;
  }
  return 0;
}

/** 网盘单集体积推算清晰度（按标准剧集 ~45 分钟、电影 ~110 分钟换算 GB/小时） */
function estimatePanQualityFromSize(avgSizeGB: number, isMovieLikely: boolean): ResolutionSignal {
  if (avgSizeGB <= 0) return { tier: 20, label: null };
  const durationMin = isMovieLikely ? 110 : 45;
  const gbPerHour = (avgSizeGB / durationMin) * 60;
  if (gbPerHour >= 15.0) return { tier: 60, label: '4K原盘' };
  if (gbPerHour >= 5.0) return { tier: 60, label: '4K' };
  if (gbPerHour >= 1.1) return { tier: 40, label: '1080P' };
  if (gbPerHour >= 0.45) return { tier: 30, label: '720P' };
  return { tier: 15, label: '标清' };
}

export function parseQualityFromText(text: string): ResolutionSignal {
  if (!text) return { tier: 20, label: null };
  if (/(?<![a-z0-9])(tc|ts|cam|hdts|hdtc)(?![a-z0-9])|枪版|抢先版|尝鲜版/i.test(text)) {
    return { tier: 5, label: '枪版TC' };
  }
  if (/(?<![a-z0-9])(576p?|540p?|480p?|360p?|sd)(?![a-z0-9])|标清|普画|流畅/i.test(text)) {
    return { tier: 15, label: '标清' };
  }
  return { tier: 20, label: null };
}

function parsePlausibleYear(raw?: string | null, fallbackText?: string): number | null {
  const currentYear = new Date().getFullYear();
  const tryMatch = (str?: string | null): number | null => {
    if (!str) return null;
    const matches = str.match(/(?:19|20)\d{2}/g);
    if (!matches) return null;
    let best: number | null = null;
    for (const m of matches) {
      const y = Number.parseInt(m, 10);
      if (y >= 1980 && y <= currentYear + 1) {
        if (best === null || y > best) best = y;
      }
    }
    return best;
  };
  return tryMatch(raw) ?? tryMatch(fallbackText);
}

/**
 * 分析首页或搜索结果列表的更新新鲜度、年份分布与画质标签（零额外网络开销）
 */
export function analyzeMovieList(
  videos: MovieItem[],
  categoryCount = 0,
  nowYear = new Date().getFullYear(),
): ListContentSignal {
  let withYear = 0;
  let recentYear = 0;
  let newestYear: number | null = null;
  let withRemarks = 0;
  let ongoingCount = 0;
  let qualitySum = 0;
  let qualitySamples = 0;
  let bestTier = 0;
  let bestQualityLabel: string | null = null;
  let hasAdWarning = false;

  for (const item of videos.slice(0, 60)) {
    const year = parsePlausibleYear(item.vod_year, `${item.vod_name} ${item.vod_remarks ?? ''}`);
    if (year !== null) {
      withYear += 1;
      if (year >= nowYear - 1) recentYear += 1;
      if (newestYear === null || year > newestYear) newestYear = year;
    }

    const remarks = (item.vod_remarks ?? '').trim();
    if (remarks) {
      withRemarks += 1;
      if (ONGOING_UPDATE_RE.test(remarks)) {
        ongoingCount += 1;
      }
      if (AD_WARNING_RE.test(remarks) || AD_WARNING_RE.test(item.vod_name)) {
        hasAdWarning = true;
      }
      const q = parseQualityFromText(`${remarks} ${item.vod_name}`);
      if (q.label) {
        qualitySum += q.tier;
        qualitySamples += 1;
        if (q.tier > bestTier) {
          bestTier = q.tier;
          bestQualityLabel = q.label;
        }
      }
    }
  }

  return {
    categoryCount,
    videoCount: videos.length,
    recentYearRatio: withYear >= 2 ? Number((recentYear / withYear).toFixed(3)) : null,
    newestYear,
    ongoingUpdateRatio: withRemarks >= 2 ? Number((ongoingCount / withRemarks).toFixed(3)) : null,
    avgQualityTier: qualitySamples > 0 ? Math.round(qualitySum / qualitySamples) : null,
    bestQualityLabel,
    hasAdWarning,
  };
}

export function analyzeHomeContent(home: HomeContent): ListContentSignal {
  return analyzeMovieList(home.videos ?? [], home.categories?.length ?? 0);
}

/**
 * 分析单部片源详情（VodInfo）的画质档位、网盘原画、广告警告、线路与集数完整度
 */
export function analyzeVodDetail(
  info: VodInfo,
  siteKey: string,
  siteName: string,
  verifiedHls?: { tier: number; label: string | null } | null,
  streamProbe?: StreamProbeSummary | null,
): DetailContentSignal {
  const sources: VodPlaySource[] = Array.isArray(info.sources) ? info.sources : [];
  const panSet = new Set<string>();
  let hasOriginalStream = false;
  let hasAdWarning =
    AD_WARNING_RE.test(info.vod_remarks ?? '') ||
    AD_WARNING_RE.test(info.vod_content ?? '') ||
    AD_WARNING_RE.test(info.vod_name ?? '');

  let bestTier = 0;
  let bestLabel: string | null = null;
  let qualitySource: 'probe' | 'size' | 'none' = 'none';
  let maxEpisodesCount = 0;

  const baseQ = parseQualityFromText(`${info.vod_name ?? ''} ${info.vod_remarks ?? ''}`);
  if (baseQ.label) {
    bestTier = baseQ.tier;
    bestLabel = baseQ.label;
  }

  for (const src of sources) {
    const epCount = Array.isArray(src.episodes) ? src.episodes.length : 0;
    if (epCount > maxEpisodesCount) maxEpisodesCount = epCount;

    const flag = src.flag ?? '';
    if (AD_WARNING_RE.test(flag)) hasAdWarning = true;

    const firstUrl = src.episodes?.[0]?.url ?? '';
    const firstName = src.episodes?.[0]?.name ?? '';
    const decodedUrl = tryDecodeBase64Snippet(firstUrl);

    // 检测网盘与原画（排除 .m3u8 直链线路按站名误判为网盘，如 “百度(dbm3u8)”）
    const looksLikeCmsM3u8 =
      /m3u8$/i.test(flag.trim()) || /\.m3u8(?:$|\?)/i.test(firstUrl.trim());
    let panLabel =
      detectPanLabelFromText(flag) ??
      detectPanLabelFromText(`${info.vod_id} ${firstUrl} ${decodedUrl}`);
    if (!panLabel && !looksLikeCmsM3u8 && !/云播|秒播|采集|动漫|哔哩/.test(siteName)) {
      panLabel = detectPanLabelFromText(`${siteName} ${siteKey}`);
    }
    if (panLabel) {
      panSet.add(panLabel);
      if (/原画|"mode"\s*:\s*"original"|"quality"\s*:\s*"original"/i.test(`${flag} ${decodedUrl}`)) {
        hasOriginalStream = true;
      }
      // 网盘画质严格按单集文件体积推算（不轻信线路名/站名虚标的 4K/蓝光）
      const eps = Array.isArray(src.episodes) ? src.episodes : [];
      const sampled = eps.length <= 5 ? eps : [...eps.slice(0, 3), ...eps.slice(eps.length - 2)];
      const sizes = sampled.map(ep => parseFileSizeGB(ep.name ?? '')).filter(s => s > 0);
      if (sizes.length > 0) {
        const avgSizeGB = sizes.reduce((sum, v) => sum + v, 0) / sizes.length;
        const est = estimatePanQualityFromSize(avgSizeGB, eps.length <= 2);
        if (est.tier > bestTier || (est.tier === bestTier && est.label && !bestLabel)) {
          bestTier = est.tier;
          bestLabel = est.label;
          qualitySource = 'size';
        }
      }
    }

    const q = parseQualityFromText(`${flag} ${firstName} ${decodedUrl}`);
    if (q.tier <= 5 && bestTier === 0) {
      bestTier = q.tier;
      bestLabel = q.label;
    }
  }

  // 非网盘以 256KB 真实像素分辨率探测为准（保留 TC/枪版降权）
  if (verifiedHls && verifiedHls.label && verifiedHls.tier > 0 && bestTier !== 5) {
    bestTier = verifiedHls.tier;
    bestLabel = verifiedHls.label;
    qualitySource = 'probe';
  } else if (bestTier === 0) {
    bestTier = 20;
  }

  const vodYear = parsePlausibleYear(info.vod_year, `${info.vod_name} ${info.vod_remarks ?? ''}`);

  return {
    bestQualityTier: bestTier,
    bestQualityLabel: bestLabel,
    qualitySource,
    ...(streamProbe && streamProbe.tested > 0 ? { streamProbe } : {}),
    hasPan: panSet.size > 0,
    panLabels: [...panSet].slice(0, 4),
    hasOriginalStream,
    hasAdWarning,
    sourceFlagsCount: sources.length,
    maxEpisodesCount,
    vodYear,
  };
}
