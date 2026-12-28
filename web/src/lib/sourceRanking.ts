import {
  getCachedRouteProbe,
  heightToQualityTier,
  makeRouteProbeKey,
  type HlsProbeResult,
} from './clientHlsProbe';
import {
  extractSourceYear,
  isAmbiguousMixedVariety,
  isEpisodeSeasonMismatch,
  matchEpisodeRef,
  mixedVarietyRefs,
  parsePlausibleYear,
  shouldNumberByOrder,
} from './tmdbMatcher';
import type { SiteRanking, TMDBMediaType, VodInfo, VodMetadata, VodPlaySource } from './types';

export type SourceSortMode = 'balanced' | 'direct' | 'pan' | 'quality' | 'episodes';

export type PanProvider =
  | 'quark'
  | 'baidu'
  | 'uc'
  | '115'
  | 'ali'
  | 'tianyi'
  | '123'
  | 'yidong'
  | 'xunlei'
  | 'guangya'
  | 'other_pan';

export interface PanInfo {
  provider: PanProvider;
  label: string;
  /** 夸克(100) > 百度(90) > UC(80) > 其他网盘 > 非网盘(0) */
  priority: number;
  /** 原画(2) > 默认(1) > 极速/转码(0) */
  streamTier: number;
  streamLabel: string | null;
}

export interface QualityInfo {
  /** 4K(60) > 2K(50) > 1080P(40) > 720P(30) > 未知(20) > 标清(15) > 低清(10) > TC/枪版(5) > 失效(0) */
  tier: number;
  /** 同档位加分（如 256KB 实测码率/原盘体积） */
  bonus: number;
  label: string | null;
  /** 是否经 256KB 真实媒体头探测验证 */
  verified?: boolean;
  /** 画质来源：probe=256KB媒体头实测，size=网盘单集体积推算，none=未测/未知 */
  source: 'probe' | 'size' | 'none';
  /** 文件平均/单集体积（GB），无法解析时为 0 */
  sizeGB: number;
  sizeLabel: string | null;
  /** MP4 实测码率（kbps），可选 */
  bitrateKbps?: number;
}

export interface CompletenessInfo {
  /** 电影：完整正片(1) vs 异常/纯预告(0)；剧集：覆盖的有效正片集数（封顶于预期集数） */
  score: number;
  /** 匹配到的正片集数（或回退统计的有效集数） */
  covered: number;
  /** 预期集数（剧集为 TMDB 已播/总集数；电影为 1） */
  expected: number | null;
  /** 是否视为集数完整 */
  isComplete: boolean;
  /** 简短展示标签，例如 "全12集" / "10/12集" */
  label: string | null;
  /** 是否确实命中了 TMDB 正片编号（区别于未对齐仅按条数兜底的路透/杂项线路） */
  tmdbMatched?: boolean;
}

export interface DurationMismatchInfo {
  actualMin: number;
  expectedMin: number;
  kind: 'too_long' | 'too_short';
  reason: string;
  shortLabel: string;
}

export interface RankedFlag {
  flagIdx: number;
  source: VodPlaySource;
  pan: PanInfo | null;
  quality: QualityInfo;
  completeness: CompletenessInfo;
  /** 是否为可直接由播放器直连的公网媒体流（.m3u8/.mp4 等，区别于 /share/ 网页播放页） */
  isDirectStream: boolean;
  /** 是否经 256KB 探测或起播确认失效（404 / 非有效流） */
  isDead: boolean;
  /** 256KB 实测响应耗时（ms），未测或失败时为 null */
  probeMs: number | null;
  /** 256KB 实测结果（如有） */
  probe: HlsProbeResult | null;
  /** 实测时长与 TMDB 预期时长严重不符（如 62 分钟剧集测出 152 分钟电影，或正片测出 2 分钟预告） */
  durationMismatch: DurationMismatchInfo | null;
  hasAdWarning: boolean;
  isExtraFlag: boolean;
  rawCount: number;
}

export interface SourceRankMeta {
  isNonVideo: boolean;
  /** 短剧/漫剧专站匹配到常规长片/非动画长剧，应降权至“可能相关”避免抢占默认首选 */
  isShortDramaMismatch: boolean;
  /** 全部线路均为预告/花絮/特辑，无正片线路 */
  isExtraOnly: boolean;
  /** 实测时长全部不符时的原因（用于将整站降级为“可能相关”并展示提示） */
  durationMismatchReason: string | null;
  /** 片源年份与 TMDB 上映/首播年份的匹配状态 */
  yearMatchState: 'exact' | 'unknown' | 'mismatch';
  /** 与 TMDB 目标年份的绝对差值（年），任一缺失时为 null */
  yearDiff: number | null;
  isPinned: boolean;
  healthScore: number;
  healthLatencyMs: number | null;
  rankedFlags: RankedFlag[];
  bestFlag: RankedFlag | null;
  /** 该站点拥有的全部去重网盘标签（按优先级排序） */
  panLabels: string[];
  /** 已完成 256KB 探测的非网盘线路数 */
  probedCount: number;
  /** 非网盘线路总数 */
  totalNonPanCount: number;
  /** 经 256KB 探测确认失效的线路数 */
  deadCount: number;
  /** 是否全部非网盘线路均已失效（无网盘线路时整站降权） */
  allDead: boolean;
}

export interface RankContext {
  mediaType: TMDBMediaType;
  metadata: VodMetadata | null;
  /** 预计算好的预期集数（剧集为已播或总集数，电影为 1） */
  expectedEpisodes: number | null;
  /** 用户置顶站点集合 */
  pinnedKeys?: ReadonlySet<string>;
  /** 服务端站点健康记录（综合分与延迟） */
  healthRecords?: Record<string, SiteRanking>;
  /** 浏览器端 128KB HLS 实测结果映射（按首集 M3U8 URL 索引） */
  hlsProbes?: ReadonlyMap<string, HlsProbeResult>;
}

const PAN_META: Record<PanProvider, { label: string; priority: number }> = {
  quark: { label: '夸克', priority: 100 },
  baidu: { label: '百度', priority: 90 },
  uc: { label: 'UC', priority: 80 },
  '115': { label: '115', priority: 70 },
  ali: { label: '阿里', priority: 65 },
  tianyi: { label: '天翼', priority: 60 },
  '123': { label: '123盘', priority: 55 },
  yidong: { label: '移动', priority: 50 },
  xunlei: { label: '迅雷', priority: 45 },
  guangya: { label: '光鸭', priority: 42 },
  other_pan: { label: '网盘', priority: 40 },
};

const NON_VIDEO_SITE_NAME_RE =
  /音乐|听书|有声|歌曲|戏曲|课堂|教育|相声|评书|电台|小说|广播|音乐台/;
const NON_VIDEO_SITE_KEY_RE =
  /(?:^|[_-])(music|book|ting|audio|xiqu|biliych)|教育|课堂/i;

const SHORT_DRAMA_SITE_NAME_RE = /漫剧|漫短|短剧/;
const SHORT_DRAMA_SITE_KEY_RE = /(?:manju|duanju)/i;

const AD_WARNING_RE = /有广|勿信广告|不要信广告|切勿相信|澳门|博彩/;
const EXTRA_FLAG_RE = /花絮|预告|彩蛋|特辑|片花/;
const TRAILER_ONLY_RE = /预告片?|花絮|彩蛋|纯享|先导片?|特辑|幕后|路透|直播回放|vlog|陪看|抢先看|片花|宣传片|解说|主题曲|片尾曲|插曲|\b(pv|mv|cm|ncop|nced)\b/i;

export function isNonVideoSite(siteKey: string, siteName: string): boolean {
  return NON_VIDEO_SITE_NAME_RE.test(siteName) || NON_VIDEO_SITE_KEY_RE.test(siteKey);
}

export function isShortDramaSite(siteKey: string, siteName: string): boolean {
  return SHORT_DRAMA_SITE_NAME_RE.test(siteName) || SHORT_DRAMA_SITE_KEY_RE.test(siteKey);
}

export function isShortDramaMismatch(
  siteKey: string,
  siteName: string,
  mediaType: TMDBMediaType,
  metadata: VodMetadata | null,
): boolean {
  if (!isShortDramaSite(siteKey, siteName)) return false;
  if (mediaType === 'movie') return true;
  if (!metadata) return false;
  // 动画/动漫（TMDB genre 16）可能本来就是国漫/漫剧，不降权
  if (metadata.genreIds?.includes(16)) return false;
  const epRuntimes = (metadata.episodes ?? [])
    .map(ep => ep.runtime ?? 0)
    .filter(rt => rt > 0);
  const avgEpRuntime =
    epRuntimes.length > 0
      ? epRuntimes.reduce((sum, v) => sum + v, 0) / epRuntimes.length
      : (metadata.runtime ?? 0);
  return avgEpRuntime >= 25;
}

/** 计算当前季的预期集数（优先使用 TMDB 已播正片集数，避免未播出的未来集数拉低完整度） */
export function computeExpectedEpisodes(
  mediaType: TMDBMediaType,
  metadata: VodMetadata | null,
): number | null {
  if (mediaType === 'movie') return 1;
  if (!metadata) return null;

  const eps = metadata.episodes ?? [];
  if (eps.length > 0) {
    // 给 1 天时区容差，避免国内已更新但 TMDB 按北美日期算明天的情况
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    let hasAnyDate = false;
    let airedCount = 0;
    for (const ep of eps) {
      if (ep.airDate && /^\d{4}-\d{2}-\d{2}/.test(ep.airDate)) {
        hasAnyDate = true;
        if (ep.airDate.slice(0, 10) <= tomorrow) {
          airedCount += 1;
        }
      }
    }
    if (hasAnyDate && airedCount > 0) {
      return airedCount;
    }
    return eps.length;
  }

  return metadata.episodeCount && metadata.episodeCount > 0 ? metadata.episodeCount : null;
}

export function buildRankContext(
  mediaType: TMDBMediaType,
  metadata: VodMetadata | null,
  extra?: {
    pinnedKeys?: ReadonlySet<string>;
    healthRecords?: Record<string, SiteRanking>;
    hlsProbes?: ReadonlyMap<string, HlsProbeResult>;
  },
): RankContext {
  return {
    mediaType,
    metadata,
    expectedEpisodes: computeExpectedEpisodes(mediaType, metadata),
    pinnedKeys: extra?.pinnedKeys,
    healthRecords: extra?.healthRecords,
    hlsProbes: extra?.hlsProbes,
  };
}

export function isDirectMediaUrl(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  const cleanPath = trimmed.split('?')[0].toLowerCase();
  return (
    cleanPath.endsWith('.m3u8') ||
    cleanPath.endsWith('.mp4') ||
    cleanPath.endsWith('.flv') ||
    cleanPath.endsWith('.mkv') ||
    cleanPath.endsWith('.webm') ||
    cleanPath.endsWith('.ts') ||
    /[?&](?:type|format)=m3u8/i.test(trimmed)
  );
}

// 部分 CMS 把同一份视频列成分享页和配套 m3u8 两条线路。只接受片源明确给出的同源同集地址。
export function pairedCmsStream(sources: VodPlaySource[], sourceIndex: number, episodeIndex: number) {
  const source = sources[sourceIndex];
  const episode = source?.episodes[episodeIndex];
  if (!episode?.name || !episode.url.includes('/share/')) return;
  const sibling = sources.find(s => s.flag.toLowerCase() === source.flag.toLowerCase() + 'm3u8');
  if (!sibling) return;
  try {
    const page = new URL(episode.url);
    const id = page.pathname.match(/^\/share\/([^/]+\/[^/]+)\/?$/)?.[1];
    if (!id || page.search || page.hash || !/^https?:$/.test(page.protocol)) return;
    for (const candidate of sibling.episodes) {
      if (candidate.name !== episode.name) continue;
      const stream = new URL(candidate.url);
      if (stream.origin === page.origin && stream.pathname.endsWith('/' + id + '/index.m3u8')) {
        return candidate.url;
      }
    }
  } catch {
    return;
  }
}

function tryDecodeBase64Snippet(raw: string): string {
  if (!raw || raw.length > 4096) return '';
  if (!raw.startsWith('eyJ')) return '';
  try {
    const normalized = raw.replace(/-/g, '+').replace(/_/g, '/');
    const decoded = atob(normalized);
    // 只取可打印 ASCII 字符足够识别 providerId / mode / pan 域名
    return decoded.slice(0, 512);
  } catch {
    return '';
  }
}

// 同一片源的直连线路可能只有播放 ID，芒果线路则保留了对应的节目页。
export function findMgtvVideo(sources: VodPlaySource[], current: VodPlaySource, idx: number): string | undefined {
  for (const source of sources) {
    const ep = source.episodes[idx];
    if (!ep || ep.name !== current.episodes[idx]?.name) continue;
    let url = ep.url;
    const decoded = tryDecodeBase64Snippet(url);
    if (decoded) {
      try {
        const data = JSON.parse(decoded);
        if (data.vodPlayFrom !== 'mgtv') continue;
        url = data.playUrl;
      } catch {
        continue;
      }
    }
    const match = /^https?:\/\/www\.mgtv\.com\/b\/(\d+\/\d+)\.html(?:[?#]|$)/i.exec(url);
    if (match) return match[1];
  }
}

export function detectPanProviderFromFlag(text: string): PanProvider | null {
  if (!text) return null;
  if (/夸克|夸父|quark/i.test(text)) return 'quark';
  if (/百度|度盘|嘟嘟|度度|bdpan|baidu/i.test(text)) return 'baidu';
  if (/(?:^|[^a-z])uc(?:[^a-z]|$)/i.test(text) || /优视|优汐/.test(text)) return 'uc';
  if (/(?:^|[^0-9])115(?:[^0-9]|$)/.test(text) || /pan115/i.test(text)) return '115';
  if (/阿里|阿狸|小纸条|alipan|aliyundrive/i.test(text)) return 'ali';
  if (/天翼|天意|189云|tianyi|pan189/i.test(text)) return 'tianyi';
  if (/123盘|123云|123pan|pan123/i.test(text)) return '123';
  if (/移动|和彩云|caiyun|yidong|139云|new139/i.test(text)) return 'yidong';
  if (/迅雷|xunlei|thunder/i.test(text)) return 'xunlei';
  if (/光鸭|guangya/i.test(text)) return 'guangya';
  if (/网盘|云盘/.test(text)) return 'other_pan';
  return null;
}

export function detectPanProviderFromUrlOrToken(text: string): PanProvider | null {
  if (!text) return null;
  if (
    /pan\.quark\.cn|"providerId"\s*:\s*"quark"|"(?:share_fid_token|pdir_fid)"\s*:|"flag"\s*:\s*"夸父/i.test(
      text,
    )
  ) {
    return 'quark';
  }
  if (
    /(?:pan|yun)\.baidu\.com|"providerId"\s*:\s*"baidu"/i.test(text) ||
    (/"share_id"\s*:/i.test(text) && /"(?:surl|fs_id|seKey)"\s*:/i.test(text))
  ) {
    return 'baidu';
  }
  if (/(?:drive|fast)\.uc\.cn|"providerId"\s*:\s*"uc"/i.test(text)) return 'uc';
  if (/(?:115\.com|115cdn\.com|anxia\.com)|"providerId"\s*:\s*"(?:115|pan115)"/i.test(text)) return '115';
  if (/(?:alipan|aliyundrive)\.com|"providerId"\s*:\s*"ali"/i.test(text)) return 'ali';
  if (/cloud\.189\.cn|"providerId"\s*:\s*"(?:tianyi|pan189)"/i.test(text)) return 'tianyi';
  if (/(?:123pan|123684|123865|123912)\.(?:com|cn)|"providerId"\s*:\s*"(?:123|pan123)"/i.test(text)) {
    return '123';
  }
  if (/(?:caiyun|yun)\.139\.com|"providerId"\s*:\s*"(?:yidong|new139)"/i.test(text)) return 'yidong';
  if (/pan\.xunlei\.com|"providerId"\s*:\s*"(?:xunlei|thunder)"/i.test(text)) return 'xunlei';
  if (/"providerId"\s*:\s*"guangya"/i.test(text)) return 'guangya';
  return null;
}

function detectPanInfo(
  flagName: string,
  siteKey: string,
  siteName: string,
  vodInfo: VodInfo,
  source: VodPlaySource,
): PanInfo | null {
  // 1) 线路名本身最可靠（同一站点常同时包含夸克/百度/UC等多条线路）
  let provider = detectPanProviderFromFlag(flagName);

  // 2) 检查 vod_id / 首集 URL（仅匹配明确网盘域名或 base64 JSON 中的 providerId，避免加密串误匹配）
  if (!provider) {
    const firstUrl = source.episodes[0]?.url ?? '';
    const decodedUrl = tryDecodeBase64Snippet(firstUrl);
    const urlCorpus = [vodInfo.vod_id, firstUrl, decodedUrl].join(' ');
    provider = detectPanProviderFromUrlOrToken(urlCorpus);
  }

  // 3) 兜底检查站点名/key（排除秒播/采集/动漫/云播及已是直链 m3u8 的普通资源站，防止“百度(dbm3u8)”等被误判为网盘）
  const firstUrl = source.episodes[0]?.url ?? '';
  const looksLikeCmsM3u8 = /m3u8$/i.test(flagName.trim()) || isDirectMediaUrl(firstUrl);
  if (!provider && !looksLikeCmsM3u8 && !/云播|秒播|采集|动漫|哔哩/.test(siteName)) {
    const siteCorpus = `${siteName} ${siteKey}`;
    provider = detectPanProviderFromFlag(siteCorpus);
    if (!provider && /pansoo/i.test(siteKey)) {
      provider = 'other_pan';
    }
  }

  if (!provider) return null;

  const meta = PAN_META[provider];
  const firstUrlDecoded = tryDecodeBase64Snippet(source.episodes[0]?.url ?? '');
  const streamText = `${flagName} ${firstUrlDecoded}`;

  let streamTier = 1;
  let streamLabel: string | null = null;
  if (/原画|"mode"\s*:\s*"original"|"quality"\s*:\s*"original"/i.test(streamText)) {
    streamTier = 2;
    streamLabel = '原画';
  } else if (/极速|普画|流畅|转码|"mode"\s*:\s*"speed"|"quality"\s*:\s*"speed"/i.test(streamText)) {
    streamTier = 0;
    streamLabel = '极速';
  }

  return {
    provider,
    label: meta.label,
    priority: meta.priority,
    streamTier,
    streamLabel,
  };
}

function parseFileSizeGB(text: string): number {
  if (!text) return 0;
  // 优先匹配带明确单位 TB/GB/MB
  const explicit = text.match(/(\d+(?:\.\d+)?)\s*(TB|GB|MB)(?![a-z])/i);
  if (explicit) {
    const val = Number.parseFloat(explicit[1]);
    const unit = explicit[2].toUpperCase();
    if (!Number.isFinite(val) || val <= 0) return 0;
    if (unit === 'TB') return val * 1024;
    if (unit === 'GB') return val;
    if (unit === 'MB') return val / 1024;
  }
  // 兜底匹配带括号或小数的单字母 G/M，避免把 “5G” 误识别为文件体积
  const compact = text.match(/(?:[\[(（]\s*(\d+(?:\.\d+)?)\s*([GM])\s*[\])）]|(\d+\.\d+)\s*([GM])(?![a-z]))/i);
  if (compact) {
    const val = Number.parseFloat(compact[1] || compact[3]);
    const unit = (compact[2] || compact[4] || '').toUpperCase();
    if (!Number.isFinite(val) || val <= 0) return 0;
    return unit === 'G' ? val : val / 1024;
  }
  return 0;
}

function formatSizeGB(sizeGB: number): string | null {
  if (sizeGB <= 0) return null;
  if (sizeGB >= 1) return `${sizeGB.toFixed(1)}GB`;
  return `${Math.round(sizeGB * 1024)}MB`;
}

const CAM_WARNING_RE =
  /(?<![a-z0-9])(tc|ts|cam|hdcam|hdts|hdtc)(?![a-z0-9])|枪版|抢先版?|尝鲜版?/i;

function estimateEpisodeDurationMinutes(ctx: RankContext): number {
  if (ctx.mediaType === 'movie') {
    const rt = ctx.metadata?.runtime;
    if (rt && rt >= 30 && rt <= 300) return rt;
    return 110;
  }
  const eps = ctx.metadata?.episodes ?? [];
  const validRuntimes = eps
    .map(ep => ep.runtime ?? 0)
    .filter(rt => rt >= 10 && rt <= 180);
  if (validRuntimes.length > 0) {
    const avg = validRuntimes.reduce((sum, v) => sum + v, 0) / validRuntimes.length;
    return Math.min(240, Math.max(15, Math.round(avg)));
  }
  if (ctx.metadata?.runtime && ctx.metadata.runtime >= 15 && ctx.metadata.runtime <= 180) {
    return ctx.metadata.runtime;
  }
  return 45;
}

/** 网盘画质严格按单集体积与片长（GB/小时）推算，不采信标题/线路名虚标 */
function estimatePanQualityFromSize(
  avgSizeGB: number,
  durationMin: number,
): { tier: number; bonus: number; label: string } {
  const gbPerHour = (avgSizeGB / Math.max(15, durationMin)) * 60;
  if (gbPerHour >= 15.0) {
    return { tier: 60, bonus: 4, label: '4K原盘' };
  }
  if (gbPerHour >= 5.0) {
    return { tier: 60, bonus: 2, label: '4K' };
  }
  if (gbPerHour >= 1.1) {
    return { tier: 40, bonus: Math.min(3, Math.floor(gbPerHour)), label: '1080P' };
  }
  if (gbPerHour >= 0.45) {
    return { tier: 30, bonus: 1, label: '720P' };
  }
  return { tier: 15, bonus: 0, label: '标清' };
}

function detectQualityInfo(
  source: VodPlaySource,
  vodInfo: VodInfo,
  pan: PanInfo | null,
  ctx: RankContext,
  probe?: HlsProbeResult | null,
): QualityInfo {
  const eps = source.episodes;
  // 采样前 5 集 + 末 2 集，避免超长剧集循环开销过大
  const sampled =
    eps.length <= 7 ? eps : [...eps.slice(0, 5), ...eps.slice(eps.length - 2)];

  const sizes: number[] = [];
  let camEpCount = 0;
  for (const ep of sampled) {
    if (CAM_WARNING_RE.test(ep.name)) camEpCount += 1;
    const sz = parseFileSizeGB(ep.name);
    if (sz > 0) sizes.push(sz);
  }

  // 仅保留枪版/TC 负面降权（正向高画质绝不信任标题/线路名虚标）
  const isAllCam =
    (sampled.length > 0 && camEpCount === sampled.length) ||
    CAM_WARNING_RE.test(`${vodInfo.vod_remarks ?? ''} ${source.flag}`);

  const epAvgSizeGB =
    sizes.length > 0 ? sizes.reduce((sum, v) => sum + v, 0) / sizes.length : 0;

  // 1) 网盘线路：严格按单集文件体积推算清晰度
  if (pan) {
    if (isAllCam) {
      return {
        tier: 5,
        bonus: 0,
        label: '枪版/TC',
        verified: false,
        source: 'none',
        sizeGB: epAvgSizeGB,
        sizeLabel: formatSizeGB(epAvgSizeGB),
      };
    }
    if (epAvgSizeGB > 0) {
      const durationMin = estimateEpisodeDurationMinutes(ctx);
      const est = estimatePanQualityFromSize(epAvgSizeGB, durationMin);
      return {
        tier: est.tier,
        bonus: est.bonus,
        label: est.label,
        verified: false,
        source: 'size',
        sizeGB: epAvgSizeGB,
        sizeLabel: formatSizeGB(epAvgSizeGB),
      };
    }
    return {
      tier: 20,
      bonus: 0,
      label: null,
      verified: false,
      source: 'none',
      sizeGB: 0,
      sizeLabel: null,
    };
  }

  // 2) 非网盘线路：严格按 256KB 媒体头实测结果判别（绝不依标题“超高清/蓝光/4K”打高分）
  if (probe?.dead) {
    return {
      tier: 0,
      bonus: 0,
      label: null,
      verified: false,
      source: 'none',
      sizeGB: 0,
      sizeLabel: null,
    };
  }

  const probedSizeGB = probe?.sizeBytes && probe.sizeBytes > 0 ? probe.sizeBytes / 1073741824 : 0;
  const effectiveSizeGB = probedSizeGB > 0 ? probedSizeGB : epAvgSizeGB;

  if (probe?.ok && probe.height > 0 && probe.label) {
    const verifiedTier = heightToQualityTier(probe.height);
    const bitrateBonus = probe.bitrateKbps ? Math.min(3, Math.floor(probe.bitrateKbps / 1500)) : 0;
    return {
      tier: isAllCam ? 5 : verifiedTier,
      bonus: isAllCam ? 0 : 4 + bitrateBonus,
      label: isAllCam ? '枪版/TC' : probe.label,
      verified: !isAllCam,
      source: 'probe',
      sizeGB: effectiveSizeGB,
      sizeLabel: formatSizeGB(effectiveSizeGB),
      bitrateKbps: probe.bitrateKbps,
    };
  }

  if (isAllCam) {
    return {
      tier: 5,
      bonus: 0,
      label: '枪版/TC',
      verified: false,
      source: 'none',
      sizeGB: effectiveSizeGB,
      sizeLabel: formatSizeGB(effectiveSizeGB),
    };
  }

  // 未完成 256KB 探测或暂未解析出分辨率：保持未知档（不按标题虚标清晰度）
  return {
    tier: 20,
    bonus: 0,
    label: null,
    verified: false,
    source: 'none',
    sizeGB: effectiveSizeGB,
    sizeLabel: formatSizeGB(effectiveSizeGB),
    bitrateKbps: probe?.bitrateKbps,
  };
}

const NULL_METADATA_KEY: object = {};
const completenessCache = new WeakMap<
  VodPlaySource,
  WeakMap<object, Map<string, CompletenessInfo>>
>();

function detectCompletenessCached(source: VodPlaySource, ctx: RankContext): CompletenessInfo {
  const eps = source.episodes;
  const metaKey: object = ctx.metadata ?? NULL_METADATA_KEY;
  const firstEpName = eps[0]?.name ?? '';
  const lastEpName = eps.length > 1 ? (eps[eps.length - 1]?.name ?? '') : firstEpName;
  const cacheKey = `${ctx.mediaType}|${ctx.expectedEpisodes ?? ''}|${ctx.metadata?.episodes.length ?? 0}|${ctx.metadata?.specials.length ?? 0}|${eps.length}|${firstEpName}|${lastEpName}`;

  let byMeta = completenessCache.get(source);
  if (byMeta) {
    const byKey = byMeta.get(metaKey);
    const hit = byKey?.get(cacheKey);
    if (hit) return hit;
  }

  const computed = detectCompleteness(source, ctx);
  if (!byMeta) {
    byMeta = new WeakMap<object, Map<string, CompletenessInfo>>();
    completenessCache.set(source, byMeta);
  }
  let byKey = byMeta.get(metaKey);
  if (!byKey) {
    byKey = new Map<string, CompletenessInfo>();
    byMeta.set(metaKey, byKey);
  }
  if (byKey.size >= 8) byKey.clear();
  byKey.set(cacheKey, computed);
  return computed;
}

function detectCompleteness(source: VodPlaySource, ctx: RankContext): CompletenessInfo {
  const eps = source.episodes;
  const rawCount = eps.length;

  if (ctx.mediaType === 'movie') {
    const validMovies = eps.filter(ep => !TRAILER_ONLY_RE.test(ep.name));
    const hasFeature = validMovies.length > 0;
    const isNormalMovieCount = rawCount >= 1 && rawCount <= 5;
    const isComplete = hasFeature && isNormalMovieCount;
    return {
      score: isComplete ? 1 : 0,
      covered: hasFeature ? Math.min(validMovies.length, 1) : 0,
      expected: 1,
      isComplete,
      label: isComplete ? null : hasFeature ? `${rawCount}条` : '仅预告/花絮',
    };
  }

  // 剧集 / 综艺：先尝试通过 TMDB 分集匹配统计去重正片集数
  const expected = ctx.expectedEpisodes;
  const names = eps.map(e => e.name);
  const byOrder = shouldNumberByOrder(names);

  let matchedRegularCount = 0;
  let seasonMismatchCount = 0;
  if (ctx.metadata && (ctx.metadata.episodes.length > 0 || ctx.metadata.specials.length > 0)) {
    const mixedRefs = mixedVarietyRefs(names, ctx.metadata);
    if (mixedRefs) {
      const regularSet = new Set<string>();
      for (const ref of mixedRefs) {
        if (ref.startsWith('E')) {
          regularSet.add(ref);
        }
      }
      matchedRegularCount = regularSet.size;
    } else if (isAmbiguousMixedVariety(names, ctx.metadata)) {
      return {
        score: 0,
        covered: 0,
        expected: expected && expected > 0 ? expected : null,
        isComplete: false,
        label: `纯数字混排 · ${rawCount}条`,
      };
    } else {
      const regularSet = new Set<string>();
      for (let i = 0; i < names.length; i += 1) {
        if (isEpisodeSeasonMismatch(names[i], ctx.metadata)) {
          seasonMismatchCount += 1;
          continue;
        }
        const ref = matchEpisodeRef(names[i], i, byOrder, ctx.metadata);
        if (ref && ref.startsWith('E')) {
          regularSet.add(ref);
        }
      }
      matchedRegularCount = regularSet.size;
    }
  }

  const nonExtraCount = eps.filter(
    ep => !TRAILER_ONLY_RE.test(ep.name) && !isEpisodeSeasonMismatch(ep.name, ctx.metadata),
  ).length;
  if (matchedRegularCount === 0 && seasonMismatchCount > 0 && nonExtraCount === 0) {
    return {
      score: 0,
      covered: 0,
      expected: expected && expected > 0 ? expected : null,
      isComplete: false,
      label: '仅其他季',
    };
  }
  // 若成功匹配到 TMDB 正片编号，优先用去重正片数（防止综艺混入几十个花絮/纯享虚高集数）
  // 若有条目因季数不符被排除，也不把其他季条目回退算作本季集数
  const covered =
    matchedRegularCount > 0
      ? matchedRegularCount
      : seasonMismatchCount > 0
        ? nonExtraCount
        : nonExtraCount > 0
          ? nonExtraCount
          : rawCount;

  const tmdbMatched = matchedRegularCount > 0;
  if (expected && expected > 0) {
    const capped = Math.min(covered, expected);
    const isComplete = capped >= expected;
    const label = isComplete ? `全${expected}集` : `${capped}/${expected}集`;
    return {
      score: capped,
      covered: capped,
      expected,
      isComplete,
      label,
      tmdbMatched,
    };
  }

  return {
    score: covered,
    covered,
    expected: null,
    isComplete: covered > 0,
    label: covered > 0 ? `${covered}集` : null,
    tmdbMatched,
  };
}

export function detectDurationMismatch(
  source: VodPlaySource,
  probe: HlsProbeResult | null,
  ctx: RankContext,
): DurationMismatchInfo | null {
  if (!probe?.ok || !probe.durationSec || probe.durationSec <= 0 || !ctx.metadata) {
    return null;
  }
  const firstEpName = source.episodes[0]?.name ?? '';
  if (firstEpName && TRAILER_ONLY_RE.test(firstEpName)) {
    return null;
  }

  const actualMinFloat = probe.durationSec / 60;
  const actualMin = Math.max(1, Math.round(actualMinFloat));

  if (ctx.mediaType === 'movie') {
    const refMin = ctx.metadata.runtime ?? 0;
    if (refMin < 40) return null;
    if (actualMinFloat < refMin * 0.55 && refMin - actualMinFloat >= 30) {
      return {
        actualMin,
        expectedMin: refMin,
        kind: 'too_short',
        reason:
          actualMinFloat < 15
            ? `疑似预告 · 实测${actualMin}分钟`
            : `时长不符 · 实测${actualMin}分钟`,
        shortLabel: `${actualMin}分(不符)`,
      };
    }
    if (actualMinFloat > refMin * 1.9 && actualMinFloat - refMin >= 50) {
      return {
        actualMin,
        expectedMin: refMin,
        kind: 'too_long',
        reason: `时长不符 · 实测${actualMin}分钟`,
        shortLabel: `${actualMin}分(不符)`,
      };
    }
    return null;
  }

  // 剧集：优先对齐首条对应的 TMDB 分集时长，并结合当季正片时长区间避免误伤长短集
  let matchedEpRuntime = 0;
  if (firstEpName) {
    const ref = matchEpisodeRef(firstEpName, 0, false, ctx.metadata);
    if (ref && ref.startsWith('E')) {
      const epNum = Number.parseInt(ref.slice(1), 10);
      const ep = ctx.metadata.episodes.find(e => e.number === epNum);
      if (ep?.runtime && ep.runtime >= 10 && ep.runtime <= 240) {
        matchedEpRuntime = ep.runtime;
      }
    }
  }

  const epRuntimes = (ctx.metadata.episodes ?? [])
    .map(ep => ep.runtime ?? 0)
    .filter(rt => rt >= 10 && rt <= 240);
  const metaRuntime =
    ctx.metadata.runtime && ctx.metadata.runtime >= 10 && ctx.metadata.runtime <= 240
      ? ctx.metadata.runtime
      : 0;

  let minEpMin = epRuntimes.length > 0 ? Math.min(...epRuntimes) : metaRuntime;
  let maxEpMin = epRuntimes.length > 0 ? Math.max(...epRuntimes) : metaRuntime;
  if (matchedEpRuntime > 0) {
    minEpMin = minEpMin > 0 ? Math.min(minEpMin, matchedEpRuntime) : matchedEpRuntime;
    maxEpMin = maxEpMin > 0 ? Math.max(maxEpMin, matchedEpRuntime) : matchedEpRuntime;
  }
  if (minEpMin <= 0 && maxEpMin <= 0) return null;

  const expectedMin =
    matchedEpRuntime ||
    (ctx.metadata.episodes[0]?.runtime ?? 0) ||
    metaRuntime ||
    Math.round((minEpMin + maxEpMin) / 2);

  // 综艺/访谈（TMDB genre 10764 / 10767）常在 TMDB 标注偏短时长而正片长达 2 小时以上，仅检测过短不判电影版
  const isVarietyOrTalk = Boolean(
    ctx.metadata.genreIds?.some(id => id === 10764 || id === 10767),
  );

  if (!isVarietyOrTalk && maxEpMin >= 20 && actualMinFloat >= maxEpMin * 1.85 && actualMinFloat - maxEpMin >= 40) {
    return {
      actualMin,
      expectedMin,
      kind: 'too_long',
      reason: `疑似电影版 · 实测${actualMin}分钟`,
      shortLabel: `${actualMin}分(疑似电影)`,
    };
  }

  if (minEpMin >= 20 && actualMinFloat < minEpMin * 0.35 && minEpMin - actualMinFloat >= 20) {
    return {
      actualMin,
      expectedMin,
      kind: 'too_short',
      reason:
        actualMinFloat < 15
          ? `疑似预告 · 实测${actualMin}分钟`
          : `时长过短 · 实测${actualMin}分钟`,
      shortLabel: `${actualMin}分(过短)`,
    };
  }

  return null;
}

export function isHardSourceMismatch(
  matchReason: string | null | undefined,
  rank: SourceRankMeta,
): boolean {
  if (
    rank.isNonVideo ||
    rank.isShortDramaMismatch ||
    rank.isExtraOnly ||
    Boolean(rank.durationMismatchReason) ||
    (rank.yearDiff !== null && rank.yearDiff >= 3)
  ) {
    return true;
  }
  if (!matchReason) return false;
  return /疑似电影版|疑似电影合集|电影分类|剧集分类|时长不符|时长过短|疑似预告/.test(matchReason);
}

export function compareRankedFlags(
  a: RankedFlag,
  b: RankedFlag,
  mode: SourceSortMode = 'balanced',
): number {
  // 确认失效的线路（404 / 非有效媒体流）绝对沉底
  if (a.isDead !== b.isDead) {
    return a.isDead ? 1 : -1;
  }
  if (a.isExtraFlag !== b.isExtraFlag) {
    return a.isExtraFlag ? 1 : -1;
  }
  // 实测时长严重不符（例如 62 分钟剧集测出 152 分钟电影版）排在正常线路之后
  const aDurBad = Boolean(a.durationMismatch);
  const bDurBad = Boolean(b.durationMismatch);
  if (aDurBad !== bDurBad) {
    return aDurBad ? 1 : -1;
  }

  const panA = a.pan?.priority ?? 0;
  const panB = b.pan?.priority ?? 0;
  const streamA = a.pan?.streamTier ?? -1;
  const streamB = b.pan?.streamTier ?? -1;

  const cmpCompleteness = () => {
    const aMatched = Boolean(a.completeness.tmdbMatched);
    const bMatched = Boolean(b.completeness.tmdbMatched);
    if (aMatched !== bMatched) {
      return aMatched ? -1 : 1;
    }
    if (a.completeness.isComplete !== b.completeness.isComplete) {
      return a.completeness.isComplete ? -1 : 1;
    }
    if (a.completeness.score !== b.completeness.score) {
      return b.completeness.score - a.completeness.score;
    }
    return 0;
  };

  const cmpPan = () => {
    if (panA !== panB) return panB - panA;
    if (streamA !== streamB) return streamB - streamA;
    return 0;
  };

  const cmpQuality = () => {
    if (a.quality.tier !== b.quality.tier) return b.quality.tier - a.quality.tier;
    if (a.quality.bonus !== b.quality.bonus) return b.quality.bonus - a.quality.bonus;
    if (Math.abs(a.quality.sizeGB - b.quality.sizeGB) > 0.05) {
      return b.quality.sizeGB - a.quality.sizeGB;
    }
    return 0;
  };

  const cmpDirect = () => {
    if (a.isDirectStream !== b.isDirectStream) return a.isDirectStream ? -1 : 1;
    return 0;
  };

  const cmpProbeSpeed = () => {
    const aOk = a.probe?.ok === true;
    const bOk = b.probe?.ok === true;
    if (aOk !== bOk) return aOk ? -1 : 1;
    if (a.probeMs !== null && b.probeMs !== null) {
      // 耗时差超过 120ms 才作为明显速度优劣区分，避免微小抖动导致列表跳动
      if (Math.abs(a.probeMs - b.probeMs) >= 120) {
        return a.probeMs - b.probeMs;
      }
    }
    return 0;
  };

  const cmpCleanAndCount = () => {
    if (a.hasAdWarning !== b.hasAdWarning) return a.hasAdWarning ? 1 : -1;
    if (a.rawCount !== b.rawCount) return b.rawCount - a.rawCount;
    return a.flagIdx - b.flagIdx;
  };

  let diff = 0;
  if (mode === 'direct') {
    // 直链秒播优先：非网盘直链(.m3u8/.mp4) › 集数完整 › 真实清晰度 › 实测响应耗时 › 无广告
    diff =
      cmpDirect() ||
      cmpCompleteness() ||
      cmpQuality() ||
      cmpProbeSpeed() ||
      cmpCleanAndCount();
  } else if (mode === 'pan') {
    diff = cmpPan() || cmpCompleteness() || cmpQuality() || cmpDirect() || cmpCleanAndCount();
  } else if (mode === 'quality') {
    diff =
      cmpQuality() ||
      cmpCompleteness() ||
      cmpPan() ||
      cmpDirect() ||
      cmpProbeSpeed() ||
      cmpCleanAndCount();
  } else if (mode === 'episodes') {
    diff =
      cmpCompleteness() ||
      (b.rawCount - a.rawCount) ||
      cmpPan() ||
      cmpDirect() ||
      cmpQuality() ||
      cmpCleanAndCount();
  } else {
    // 默认综合排序：集数完整 › 网盘(夸克/百度/UC) › 清晰度(实测优先) › 直链优先于网页解析 › 实测速度 › 广告/条数
    diff =
      cmpCompleteness() ||
      cmpPan() ||
      cmpQuality() ||
      cmpDirect() ||
      cmpProbeSpeed() ||
      cmpCleanAndCount();
  }

  return diff;
}

export function evaluateSourceRank(
  siteKey: string,
  siteName: string,
  vodInfo: VodInfo,
  ctx: RankContext,
  mode: SourceSortMode = 'balanced',
): SourceRankMeta {
  const nonVideo = isNonVideoSite(siteKey, siteName);
  const shortDramaMismatch = isShortDramaMismatch(siteKey, siteName, ctx.mediaType, ctx.metadata);
  const isPinned = Boolean(ctx.pinnedKeys?.has(siteKey));
  const healthRec = ctx.healthRecords?.[siteKey];
  const healthScore = healthRec ? healthRec.score : 50;
  const healthLatencyMs = healthRec?.latencyMs ?? null;

  const rankedFlags: RankedFlag[] = vodInfo.sources.map((source, flagIdx) => {
    const pan = detectPanInfo(source.flag, siteKey, siteName, vodInfo, source);
    const firstUrl = source.episodes[0]?.url?.trim() ?? '';
    const probe =
      !pan && firstUrl
        ? (ctx.hlsProbes?.get(makeRouteProbeKey(siteKey, source.flag, firstUrl)) ??
            ctx.hlsProbes?.get(firstUrl) ??
            getCachedRouteProbe(siteKey, source.flag, firstUrl))
        : null;
    const isDirectStream =
      !pan &&
      (isDirectMediaUrl(firstUrl) ||
        /m3u8$/i.test(source.flag.trim()) ||
        Boolean(probe?.ok && (probe.container === 'hls' || probe.container === 'mp4')));
    const quality = detectQualityInfo(source, vodInfo, pan, ctx, probe);
    const completeness = detectCompletenessCached(source, ctx);
    const hasAdWarning = AD_WARNING_RE.test(source.flag);
    const isExtraFlag = EXTRA_FLAG_RE.test(source.flag);
    const durationMismatch = !pan && !isExtraFlag ? detectDurationMismatch(source, probe, ctx) : null;
    return {
      flagIdx,
      source,
      pan,
      quality,
      completeness,
      isDirectStream,
      isDead: Boolean(probe?.dead),
      probeMs: probe?.ok && probe.latencyMs > 0 ? probe.latencyMs : null,
      probe,
      durationMismatch,
      hasAdWarning,
      isExtraFlag,
      rawCount: source.episodes.length,
    };
  });

  rankedFlags.sort((a, b) => compareRankedFlags(a, b, mode));

  const panMap = new Map<PanProvider, PanInfo>();
  let totalNonPanCount = 0;
  let probedCount = 0;
  let deadCount = 0;
  let probedDurationCount = 0;
  let durationMatchOkCount = 0;
  let firstDurationMismatch: DurationMismatchInfo | null = null;
  for (const rf of rankedFlags) {
    if (rf.pan) {
      if (!panMap.has(rf.pan.provider)) {
        panMap.set(rf.pan.provider, rf.pan);
      }
    } else {
      totalNonPanCount += 1;
      if (rf.probe?.ok || rf.probe?.dead) probedCount += 1;
      if (rf.isDead) deadCount += 1;
      if (!rf.isDead && !rf.isExtraFlag && rf.probe?.ok && rf.probe.durationSec && rf.probe.durationSec > 0) {
        probedDurationCount += 1;
        if (rf.durationMismatch) {
          if (!firstDurationMismatch) firstDurationMismatch = rf.durationMismatch;
        } else {
          durationMatchOkCount += 1;
        }
      }
    }
  }
  const panLabels = [...panMap.values()]
    .sort((a, b) => b.priority - a.priority)
    .map(p => p.label);
  const allDead =
    panLabels.length === 0 && totalNonPanCount > 0 && deadCount === totalNonPanCount;
  const isExtraOnly = rankedFlags.length > 0 && rankedFlags.every(rf => rf.isExtraFlag);
  const durationMismatchReason =
    probedDurationCount > 0 && durationMatchOkCount === 0 && firstDurationMismatch
      ? firstDurationMismatch.reason
      : null;

  const targetYear = parsePlausibleYear(ctx.metadata?.releaseDate);
  const sourceYear = extractSourceYear(
    vodInfo,
    ctx.metadata
      ? {
          titles: [
            ctx.metadata.title,
            ctx.metadata.originalTitle ?? '',
            ...(ctx.metadata.alternativeTitles ?? []),
          ].filter(Boolean),
        }
      : undefined,
  );
  let yearMatchState: 'exact' | 'unknown' | 'mismatch' = 'unknown';
  let yearDiff: number | null = null;
  if (targetYear !== null && sourceYear !== null) {
    yearDiff = Math.abs(sourceYear - targetYear);
    yearMatchState = yearDiff <= 1 ? 'exact' : 'mismatch';
  }

  return {
    isNonVideo: nonVideo,
    isShortDramaMismatch: shortDramaMismatch,
    isExtraOnly,
    durationMismatchReason,
    yearMatchState,
    yearDiff,
    isPinned,
    healthScore,
    healthLatencyMs,
    rankedFlags,
    bestFlag: rankedFlags[0] ?? null,
    panLabels,
    probedCount,
    totalNonPanCount,
    deadCount,
    allDead,
  };
}

export function compareRankedSources(
  a: { confidence: 'sure' | 'possible'; rank: SourceRankMeta },
  b: { confidence: 'sure' | 'possible'; rank: SourceRankMeta },
  mode: SourceSortMode = 'balanced',
): number {
  if (a.confidence !== b.confidence) {
    return a.confidence === 'sure' ? -1 : 1;
  }
  if (a.rank.isNonVideo !== b.rank.isNonVideo) {
    return a.rank.isNonVideo ? 1 : -1;
  }
  // 用户置顶站点优先展示
  if (a.rank.isPinned !== b.rank.isPinned) {
    return a.rank.isPinned ? -1 : 1;
  }
  // 同为可能相关时，优先把年份/时长正常与正片源排在错年份/错时长/纯预告源之前
  if (a.confidence === 'possible' && b.confidence === 'possible') {
    const aDurBad = Boolean(a.rank.durationMismatchReason);
    const bDurBad = Boolean(b.rank.durationMismatchReason);
    if (aDurBad !== bDurBad) return aDurBad ? 1 : -1;
    if (a.rank.isExtraOnly !== b.rank.isExtraOnly) return a.rank.isExtraOnly ? 1 : -1;
    const yearWeight = (s: 'exact' | 'unknown' | 'mismatch') =>
      s === 'exact' ? 0 : s === 'unknown' ? 1 : 2;
    const ywDiff = yearWeight(a.rank.yearMatchState) - yearWeight(b.rank.yearMatchState);
    if (ywDiff !== 0) return ywDiff;
    if (
      a.rank.yearMatchState === 'mismatch' &&
      b.rank.yearMatchState === 'mismatch' &&
      a.rank.yearDiff !== null &&
      b.rank.yearDiff !== null &&
      a.rank.yearDiff !== b.rank.yearDiff
    ) {
      return a.rank.yearDiff - b.rank.yearDiff;
    }
  }
  if (!a.rank.bestFlag && !b.rank.bestFlag) return 0;
  if (!a.rank.bestFlag) return 1;
  if (!b.rank.bestFlag) return -1;

  // 对比两站点最优线路（注意：不让 flagIdx 提前打破平局，把站点健康分/延迟纳入跨站排序）
  const flagDiff = compareRankedFlags(
    { ...a.rank.bestFlag, flagIdx: 0 },
    { ...b.rank.bestFlag, flagIdx: 0 },
    mode,
  );
  if (flagDiff !== 0) return flagDiff;

  // 同梯队站点优先选明确年份匹配的片源（如 2026 明确匹配 > 无年份 > 年份不符）
  const yearRank = (s: 'exact' | 'unknown' | 'mismatch') =>
    s === 'exact' ? 0 : s === 'unknown' ? 1 : 2;
  const yrDiff = yearRank(a.rank.yearMatchState) - yearRank(b.rank.yearMatchState);
  if (yrDiff !== 0) return yrDiff;

  // 同梯队站点按健康分与实测响应延迟排序（替代原有的随机返回顺序）
  if (a.rank.healthScore !== b.rank.healthScore) {
    return b.rank.healthScore - a.rank.healthScore;
  }
  const latA = a.rank.bestFlag.probeMs ?? a.rank.healthLatencyMs;
  const latB = b.rank.bestFlag.probeMs ?? b.rank.healthLatencyMs;
  if (latA !== null && latB !== null && Math.abs(latA - latB) >= 50) {
    return latA - latB;
  }
  if (latA !== null && latB === null) return -1;
  if (latA === null && latB !== null) return 1;
  return 0;
}
