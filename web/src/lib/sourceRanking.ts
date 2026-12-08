import { isEpisodeSeasonMismatch, matchEpisodeRef, shouldNumberByOrder } from './tmdbMatcher';
import type { TMDBMediaType, VodInfo, VodMetadata, VodPlaySource } from './types';

export type SourceSortMode = 'balanced' | 'pan' | 'quality' | 'episodes';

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
  /** 4K(60) > 2K(50) > 1080P/蓝光(40) > HD(30) > 720P(25) > 未知(20) > 标清(15) > TC/枪版(5) */
  tier: number;
  /** 同档位加分（如 REMUX/原盘、HDR/DV、明确 1080p 文件名） */
  bonus: number;
  label: string | null;
  /** 文件平均/单集体积（GB），无法解析时为 0 */
  sizeGB: number;
  sizeLabel: string | null;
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
}

export interface RankedFlag {
  flagIdx: number;
  source: VodPlaySource;
  pan: PanInfo | null;
  quality: QualityInfo;
  completeness: CompletenessInfo;
  hasAdWarning: boolean;
  isExtraFlag: boolean;
  rawCount: number;
}

export interface SourceRankMeta {
  isNonVideo: boolean;
  rankedFlags: RankedFlag[];
  bestFlag: RankedFlag | null;
  /** 该站点拥有的全部去重网盘标签（按优先级排序） */
  panLabels: string[];
}

export interface RankContext {
  mediaType: TMDBMediaType;
  metadata: VodMetadata | null;
  /** 预计算好的预期集数（剧集为已播或总集数，电影为 1） */
  expectedEpisodes: number | null;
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

const AD_WARNING_RE = /有广|勿信广告|不要信广告|切勿相信|澳门|博彩/;
const EXTRA_FLAG_RE = /花絮|预告|彩蛋|特辑|片花/;
const TRAILER_ONLY_RE = /预告片?|花絮|彩蛋|纯享|先导片?|特辑|幕后|vlog|陪看|抢先看|片花|宣传片|解说|主题曲|片尾曲|插曲|\b(pv|mv|cm|ncop|nced)\b/i;

export function isNonVideoSite(siteKey: string, siteName: string): boolean {
  return NON_VIDEO_SITE_NAME_RE.test(siteName) || NON_VIDEO_SITE_KEY_RE.test(siteKey);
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
): RankContext {
  return {
    mediaType,
    metadata,
    expectedEpisodes: computeExpectedEpisodes(mediaType, metadata),
  };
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

  // 3) 兜底检查站点名/key（排除秒播/采集/动漫/云播等非网盘站）
  if (!provider && !/云播|秒播|采集|动漫|哔哩/.test(siteName)) {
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

interface ParsedResolution {
  tier: number;
  bonus: number;
  label: string | null;
}

function parseResolutionFromText(text: string, isFromFlagOnly: boolean): ParsedResolution {
  if (!text) return { tier: 20, bonus: 0, label: null };

  const hasRemux = /remux|原盘|bdmv|\.iso\b/i.test(text);
  const hasHdr = /(?<![a-z0-9])(dv|dovi|hdr10\+?|hdr)(?![a-z0-9])|杜比视界/i.test(text);
  const hasHighFps = /60fps|60帧|高帧|高码/i.test(text);
  const mediaBonus = (hasRemux ? 3 : 0) + (hasHdr ? 2 : 0) + (hasHighFps ? 1 : 0);

  if (/(?<![a-z0-9])(4k|2160p?|uhd)(?![a-z0-9])|超高清|原盘|remux/i.test(text)) {
    const label = hasRemux ? '4K原盘' : hasHdr ? '4K HDR' : '4K';
    // 线路名写“4K线路”但文件名没写时，比明确带 4K 文件名的网盘略低 1 分
    return { tier: 60, bonus: mediaBonus + (isFromFlagOnly ? 0 : 2), label };
  }
  if (/(?<![a-z0-9])(2k|1440p?)(?![a-z0-9])/i.test(text)) {
    return { tier: 50, bonus: mediaBonus + (isFromFlagOnly ? 0 : 2), label: '2K' };
  }
  if (/(?<![a-z0-9])(1080[pi]?|fhd)(?![a-z0-9])|1080zyk|bluray|blu-ray|bdrip/i.test(text)) {
    return { tier: 40, bonus: mediaBonus + (isFromFlagOnly ? 1 : 3), label: '1080P' };
  }
  if (/蓝光/i.test(text)) {
    return { tier: 40, bonus: mediaBonus + (isFromFlagOnly ? 0 : 2), label: '蓝光' };
  }
  if (/(?<![a-z0-9])hd(?![a-z0-9])|高清|超清/i.test(text)) {
    return { tier: 30, bonus: mediaBonus, label: 'HD' };
  }
  if (/(?<![a-z0-9])720p?(?![a-z0-9])/i.test(text)) {
    return { tier: 25, bonus: mediaBonus, label: '720P' };
  }
  if (/(?<![a-z0-9])(576p?|540p?|480p?|360p?|sd)(?![a-z0-9])|标清|普画|流畅/i.test(text)) {
    const m = text.match(/(?<![a-z0-9])(576|540|480|360)p?(?![a-z0-9])/i);
    return { tier: 15, bonus: 0, label: m ? `${m[1]}P` : '标清' };
  }
  if (/(?<![a-z0-9])(tc|ts|cam|hdcam|hdts|hdtc)(?![a-z0-9])|枪版|抢先版?|尝鲜版?/i.test(text)) {
    return { tier: 5, bonus: 0, label: '枪版/TC' };
  }
  return { tier: 20, bonus: 0, label: null };
}

function detectQualityInfo(source: VodPlaySource, vodInfo: VodInfo, pan: PanInfo | null): QualityInfo {
  const eps = source.episodes;
  // 采样前 5 集 + 末 2 集，避免超长剧集循环开销过大
  const sampled =
    eps.length <= 7 ? eps : [...eps.slice(0, 5), ...eps.slice(eps.length - 2)];

  let best: ParsedResolution = { tier: 20, bonus: 0, label: null };
  let sawAnyNonLowQualityEp = false;
  let sawLowQualityEp = false;

  const sizes: number[] = [];

  for (const ep of sampled) {
    const parsed = parseResolutionFromText(ep.name, false);
    if (parsed.tier <= 15) {
      sawLowQualityEp = true;
    } else {
      sawAnyNonLowQualityEp = true;
    }
    if (
      parsed.tier > best.tier ||
      (parsed.tier === best.tier && parsed.bonus > best.bonus) ||
      (parsed.tier === best.tier && !best.label && parsed.label)
    ) {
      best = parsed;
    }
    const sz = parseFileSizeGB(ep.name);
    if (sz > 0) sizes.push(sz);
  }

  // 如果所有采样分集都是 TC/枪版，降低档位；如果有 HD+TC 混合（如 dbm3u8 同时含 TC 和 HD），保留 HD
  if (sawLowQualityEp && !sawAnyNonLowQualityEp && best.tier === 20) {
    best = parseResolutionFromText(sampled[0]?.name ?? '', false);
  }

  // 合并 flag / vod_remarks / vod_name 的清晰度线索
  const flagParsed = parseResolutionFromText(source.flag, true);
  const metaParsed = parseResolutionFromText(
    `${vodInfo.vod_remarks ?? ''} ${vodInfo.vod_name ?? ''}`,
    false,
  );

  for (const candidate of [metaParsed, flagParsed]) {
    if (
      (best.tier === 20 && candidate.tier !== 20) ||
      candidate.tier > best.tier ||
      (candidate.tier === best.tier && candidate.bonus > best.bonus)
    ) {
      best = candidate;
    }
  }

  // 网盘原画但未标注具体分辨率时，至少高于“未知”，给到 HD/原画档
  if (best.tier === 20 && pan?.streamTier === 2) {
    best = { tier: 32, bonus: 1, label: '原画' };
  }

  const avgSizeGB =
    sizes.length > 0 ? sizes.reduce((sum, v) => sum + v, 0) / sizes.length : 0;

  return {
    tier: best.tier,
    bonus: best.bonus,
    label: best.label,
    sizeGB: avgSizeGB,
    sizeLabel: formatSizeGB(avgSizeGB),
  };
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
    };
  }

  return {
    score: covered,
    covered,
    expected: null,
    isComplete: covered > 0,
    label: covered > 0 ? `${covered}集` : null,
  };
}

export function compareRankedFlags(
  a: RankedFlag,
  b: RankedFlag,
  mode: SourceSortMode = 'balanced',
): number {
  if (a.isExtraFlag !== b.isExtraFlag) {
    return a.isExtraFlag ? 1 : -1;
  }

  const panA = a.pan?.priority ?? 0;
  const panB = b.pan?.priority ?? 0;
  const streamA = a.pan?.streamTier ?? -1;
  const streamB = b.pan?.streamTier ?? -1;

  const cmpCompleteness = () => {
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

  const cmpCleanAndCount = () => {
    if (a.hasAdWarning !== b.hasAdWarning) return a.hasAdWarning ? 1 : -1;
    if (a.rawCount !== b.rawCount) return b.rawCount - a.rawCount;
    return a.flagIdx - b.flagIdx;
  };

  let diff = 0;
  if (mode === 'pan') {
    diff = cmpPan() || cmpCompleteness() || cmpQuality() || cmpCleanAndCount();
  } else if (mode === 'quality') {
    diff = cmpQuality() || cmpCompleteness() || cmpPan() || cmpCleanAndCount();
  } else if (mode === 'episodes') {
    diff =
      cmpCompleteness() ||
      (b.rawCount - a.rawCount) ||
      cmpPan() ||
      cmpQuality() ||
      cmpCleanAndCount();
  } else {
    // 默认综合排序：集数完整优先于网盘，网盘优先夸克 > 百度 > UC，再按清晰度/体积
    diff = cmpCompleteness() || cmpPan() || cmpQuality() || cmpCleanAndCount();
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
  const rankedFlags: RankedFlag[] = vodInfo.sources.map((source, flagIdx) => {
    const pan = detectPanInfo(source.flag, siteKey, siteName, vodInfo, source);
    const quality = detectQualityInfo(source, vodInfo, pan);
    const completeness = detectCompleteness(source, ctx);
    const hasAdWarning = AD_WARNING_RE.test(source.flag);
    const isExtraFlag = EXTRA_FLAG_RE.test(source.flag);
    return {
      flagIdx,
      source,
      pan,
      quality,
      completeness,
      hasAdWarning,
      isExtraFlag,
      rawCount: source.episodes.length,
    };
  });

  rankedFlags.sort((a, b) => compareRankedFlags(a, b, mode));

  const panMap = new Map<PanProvider, PanInfo>();
  for (const rf of rankedFlags) {
    if (rf.pan && !panMap.has(rf.pan.provider)) {
      panMap.set(rf.pan.provider, rf.pan);
    }
  }
  const panLabels = [...panMap.values()]
    .sort((a, b) => b.priority - a.priority)
    .map(p => p.label);

  return {
    isNonVideo: nonVideo,
    rankedFlags,
    bestFlag: rankedFlags[0] ?? null,
    panLabels,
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
  if (!a.rank.bestFlag && !b.rank.bestFlag) return 0;
  if (!a.rank.bestFlag) return 1;
  if (!b.rank.bestFlag) return -1;
  return compareRankedFlags(a.rank.bestFlag, b.rank.bestFlag, mode);
}
