import type { HomeContent, MovieItem, VodInfo, VodPlaySource } from '../types.js';

const NON_VIDEO_SITE_NAME_RE =
  /音乐|听书|有声|歌曲|戏曲|课堂|教育|相声|评书|电台|小说|广播|音乐台|短剧解说|DJ|MV/i;
const NON_VIDEO_SITE_KEY_RE =
  /(?:^|[_-])(music|book|ting|audio|xiqu|biliych|radio|novel)|教育|课堂/i;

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

export interface DetailContentSignal {
  bestQualityTier: number;
  bestQualityLabel: string | null;
  hasPan: boolean;
  panLabels: string[];
  hasOriginalStream: boolean;
  hasAdWarning: boolean;
  sourceFlagsCount: number;
  maxEpisodesCount: number;
  vodYear: number | null;
}

export function isNonVideoSite(siteKey: string, siteName: string): boolean {
  return NON_VIDEO_SITE_NAME_RE.test(siteName) || NON_VIDEO_SITE_KEY_RE.test(siteKey);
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

export function parseQualityFromText(text: string): ResolutionSignal {
  if (!text) return { tier: 20, label: null };
  const hasRemux = /remux|原盘|bdmv|\.iso\b/i.test(text);
  const hasHdr = /(?<![a-z0-9])(dv|dovi|hdr10\+?|hdr)(?![a-z0-9])|杜比视界/i.test(text);

  if (/(?<![a-z0-9])(4k|2160p?|uhd)(?![a-z0-9])|超高清|原盘|remux/i.test(text)) {
    return {
      tier: 60,
      label: hasRemux ? '4K原盘' : hasHdr ? '4K HDR' : '4K',
    };
  }
  if (/(?<![a-z0-9])(2k|1440p?)(?![a-z0-9])/i.test(text)) {
    return { tier: 50, label: '2K' };
  }
  if (/(?<![a-z0-9])(1080[pi]?|fhd)(?![a-z0-9])|1080zyk|bluray|blu-ray|bdrip/i.test(text)) {
    return { tier: 40, label: '1080P' };
  }
  if (/蓝光/i.test(text)) {
    return { tier: 40, label: '蓝光' };
  }
  if (/(?<![a-z0-9])hd(?![a-z0-9])|高清|超清/i.test(text)) {
    return { tier: 30, label: 'HD' };
  }
  if (/(?<![a-z0-9])720p?(?![a-z0-9])/i.test(text)) {
    return { tier: 25, label: '720P' };
  }
  if (/(?<![a-z0-9])(576p?|540p?|480p?|360p?|sd)(?![a-z0-9])|标清|普画|流畅/i.test(text)) {
    return { tier: 15, label: '标清' };
  }
  if (/(?<![a-z0-9])(tc|ts|cam|hdts|hdtc)(?![a-z0-9])|枪版|抢先版|尝鲜版/i.test(text)) {
    return { tier: 5, label: '枪版TC' };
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

    // 检测网盘与原画
    let panLabel =
      detectPanLabelFromText(flag) ??
      detectPanLabelFromText(`${info.vod_id} ${firstUrl} ${decodedUrl}`);
    if (!panLabel && !/云播|秒播|采集|动漫|哔哩/.test(siteName)) {
      panLabel = detectPanLabelFromText(`${siteName} ${siteKey}`);
    }
    if (panLabel) {
      panSet.add(panLabel);
      if (/原画|"mode"\s*:\s*"original"|"quality"\s*:\s*"original"/i.test(`${flag} ${decodedUrl}`)) {
        hasOriginalStream = true;
      }
    }

    const q = parseQualityFromText(`${flag} ${firstName} ${decodedUrl}`);
    if (q.tier > bestTier || (q.tier === bestTier && q.label && !bestLabel)) {
      bestTier = q.tier;
      bestLabel = q.label;
    }
  }

  // 网盘原画至少视为 1080P 起步（未明写分辨率时）
  if (panSet.size > 0 && hasOriginalStream && bestTier < 40) {
    bestTier = 45;
    bestLabel = bestLabel ?? '原画';
  } else if (bestTier === 0) {
    bestTier = 20;
  }

  const vodYear = parsePlausibleYear(info.vod_year, `${info.vod_name} ${info.vod_remarks ?? ''}`);

  return {
    bestQualityTier: bestTier,
    bestQualityLabel: bestLabel,
    hasPan: panSet.size > 0,
    panLabels: [...panSet].slice(0, 4),
    hasOriginalStream,
    hasAdWarning,
    sourceFlagsCount: sources.length,
    maxEpisodesCount,
    vodYear,
  };
}
