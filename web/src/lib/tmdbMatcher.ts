import type { TMDBEpisode, TMDBMediaType, VodInfo, VodMetadata, VodPlayItem } from './types';
import {
  formatTmdbEpisodeTitle,
  isAmbiguousMixedVariety,
  mixedVarietyRefs,
  resolveEpisodeByRef,
  type EpisodeRefString,
} from '../../server/shared/episodes';
import {
  extractBaiduShareFolderTitle,
  getEffectiveVodName,
} from '../../server/shared/panTitle';

export { extractBaiduShareFolderTitle, getEffectiveVodName };
export { isAmbiguousMixedVariety, mixedVarietyRefs };

export { formatTmdbEpisodeTitle, resolveEpisodeByRef, type EpisodeRefString };

const CN_DIGITS: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

function chineseNumber(text: string): number | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (trimmed === '十') return 10;
  const tenIdx = trimmed.indexOf('十');
  if (tenIdx >= 0) {
    if (trimmed.indexOf('十', tenIdx + 1) >= 0) return null;
    if (tenIdx > 1 || trimmed.length - tenIdx - 1 > 1) return null;
    const tens = tenIdx === 1 ? CN_DIGITS[trimmed[0]] : 1;
    if (!tens) return null;
    const ones = tenIdx + 1 < trimmed.length ? CN_DIGITS[trimmed[tenIdx + 1]] : 0;
    if (tenIdx + 1 < trimmed.length && !ones) return null;
    return tens * 10 + ones;
  }
  if (trimmed.length !== 1) return null;
  return CN_DIGITS[trimmed[0]] ?? null;
}

export function parseTitle(name: string): { query: string; season: number | null } {
  let working = name;
  let season: number | null = null;
  const patterns: RegExp[] = [
    /第\s*([0-9一二三四五六七八九十]+)\s*季/,
    /season\s*([0-9]+)/i,
    /\bS([0-9]{1,2})(?=\s*[\]】)）]*$)/i,
  ];
  for (const regex of patterns) {
    const match = working.match(regex);
    if (match && match[1]) {
      const parsed = Number.parseInt(match[1], 10);
      season = Number.isFinite(parsed) ? parsed : chineseNumber(match[1]);
      working = working.replace(match[0], ' ');
      break;
    }
  }
  const query = working.replace(/[\[【(（][^\]】)）]*[\]】)）]/g, ' ');
  return { query: query.replace(/\s+/g, ' ').trim(), season };
}

export function parsePlausibleYear(text: string | undefined): number | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed === '0' || /^1970-01-01\b/.test(trimmed)) return null;
  const m = trimmed.match(/(?<!\d)(19\d{2}|20\d{2})(?!\d)/);
  if (!m) return null;
  const y = Number.parseInt(m[1], 10);
  const maxYear = new Date().getFullYear() + 5;
  if (!Number.isFinite(y) || y < 1900 || y > maxYear) return null;
  return y;
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function stripVersion(name: string): string {
  return name.replace(
    /\s*(国语|粤语|普通话|台配|日语|英语|中字|未删减|完整|导演剪辑|加长|蓝光|高清)版?\s*$/,
    '',
  );
}

function splitTrailingNumber(key: string): { name: string; number: number } | null {
  const m = key.match(/^(.+?)(\d+)$/);
  if (!m) return null;
  const num = Number.parseInt(m[2], 10);
  if (num < 2 || num > 30) return null;
  return { name: m[1], number: num };
}

export interface SourceMatchTarget {
  mediaType: TMDBMediaType;
  titles: string[];
  season: number | null;
  year: number | null;
  episodeCount: number | null;
  /** 用户手动输入的自定义检索关键词（精确命中时放宽未标季数限制，避免独立译名续季被误杀） */
  customKeyword?: string;
}

export interface SourceMatchResult {
  confidence: 'sure' | 'possible';
  reason: string | null;
}

interface CachedMatchTarget {
  titles: Set<string>;
  titleCount: number;
  customRaw: string;
  customKey: string;
  customParsedKey: string;
}

const matchTargetCache = new WeakMap<SourceMatchTarget, CachedMatchTarget>();

function getPreparedMatchTarget(target: SourceMatchTarget): CachedMatchTarget {
  const customRaw = target.customKeyword?.trim() ?? '';
  const cached = matchTargetCache.get(target);
  if (cached && cached.titleCount === target.titles.length && cached.customRaw === customRaw) {
    return cached;
  }
  const titles = new Set(target.titles.map(normalize).filter(Boolean));
  const customStripped = customRaw ? stripVersion(customRaw) : '';
  const customKey = customStripped ? normalize(customStripped) : '';
  const customParsedKey = customStripped ? normalize(parseTitle(customStripped).query) : '';
  const prepared: CachedMatchTarget = {
    titles,
    titleCount: target.titles.length,
    customRaw,
    customKey,
    customParsedKey,
  };
  matchTargetCache.set(target, prepared);
  return prepared;
}

/** 对应 iOS SourceMatcher.match */
export function matchSource(
  name: string,
  year: string | undefined,
  target: SourceMatchTarget,
): SourceMatchResult | null {
  const { titles, customKey, customParsedKey } = getPreparedMatchTarget(target);
  if (titles.size === 0) return null;

  const stripped = stripVersion(name);
  const parsed = parseTitle(stripped);
  let key = normalize(parsed.query);
  let season = parsed.season;

  const strippedNorm = normalize(stripped);
  if (titles.has(strippedNorm)) {
    key = strippedNorm;
    season = null;
  } else if (!titles.has(key)) {
    if (target.mediaType !== 'tv' || season !== null) return null;
    const split = splitTrailingNumber(key);
    if (!split || !titles.has(split.name)) return null;
    key = split.name;
    season = split.number;
  }

  const matchedCustomKeyword = Boolean(
    customKey &&
      (strippedNorm === customKey ||
        key === customKey ||
        (customParsedKey && (strippedNorm === customParsedKey || key === customParsedKey))),
  );

  const reasons: string[] = [];
  if (target.mediaType === 'movie') {
    if (season !== null) return null;
  } else {
    if (target.season !== null) {
      if (season !== null) {
        if (season !== target.season) return null;
      } else if (target.season > 1 && !matchedCustomKeyword) {
        reasons.push('未标季数');
      }
    }
  }

  const checksYear = target.mediaType === 'movie' || target.season !== null;
  const siteYear = parsePlausibleYear(year);
  if (checksYear && target.year && siteYear !== null) {
    if (Math.abs(siteYear - target.year) > 1) {
      reasons.push(`年份不符 · ${siteYear}`);
    } else if (reasons.length === 1 && reasons[0] === '未标季数') {
      reasons.length = 0;
    }
  }

  return reasons.length === 0
    ? { confidence: 'sure', reason: null }
    : { confidence: 'possible', reason: reasons.join(' · ') };
}

const SEO_DETAIL_TAIL_RE =
  /(?:\s*(?:剧情简介|分集剧情|剧情介绍|简介|详情|在线观看|免费观看|在线播放|免费播放|高清完整版|完整版|未删减版?|全集|高清|超清|蓝光|免费|在线|观看|播放|下载|电影|电视剧|连续剧|综艺|动漫|短剧))+$/i;

const PAN_UPDATE_TAIL_RE =
  /(?:\s+(?:更至?|更新至?|更)\s*第?[0-9一二三四五六七八九十两]+\s*[集期话話]?|\s+全\s*\d+\s*[集期话話]|\s*(?:全集|完结|连载中))+$/i;

const PAN_TAG_TAIL_RE =
  /(?:\s+(?:4k|2k|2160p|1080p|720p|hdr\d*\+?|dv|sdr|杜比视界?|杜比|原画|臻彩|蓝光|超清|高清|高码率?|60帧|120帧|中英?双?字幕?|中字|国语|粤语|韩语|日语|英语|无删减|未删减|完整版?|恐怖|惊悚|悬疑|喜剧|爱情|动作|科幻|剧情|奇幻|犯罪|动画|纪录片?|韩剧|美剧|日剧|国产剧|港剧|台剧|泰剧|综艺)+)+$/i;

function isUsableDetailTitle(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed || trimmed === '未知片名') return false;
  if (/^https?:\/\//i.test(trimmed)) return false;
  return true;
}

function extractBracketYear(text: string): number | null {
  const matches = text.matchAll(/[\[【(（]\s*(19\d{2}|20\d{2})\s*[\]】)）]/g);
  for (const m of matches) {
    const y = parsePlausibleYear(m[1]);
    if (y !== null) return y;
  }
  return null;
}

function buildDetailTitleCandidates(
  rawTitle: string,
  target: SourceMatchTarget,
): Array<{ name: string; embeddedYear: number | null }> {
  const out: Array<{ name: string; embeddedYear: number | null }> = [];
  const seen = new Set<string>();
  const add = (name: string, embeddedYear: number | null) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    const key = `${trimmed}\u0000${embeddedYear ?? ''}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ name: trimmed, embeddedYear });
  };

  const trimmed = rawTitle.trim();
  const bracketYear = extractBracketYear(trimmed);
  add(trimmed, bracketYear);

  // 1) 去除影视网页常见 SEO 尾巴（如 "天赋 剧情简介"、"天赋电视剧免费高清完整版在线观看"）
  const noSeo = trimmed.replace(SEO_DETAIL_TAIL_RE, '').trim();
  if (noSeo && noSeo !== trimmed) {
    add(noSeo, extractBracketYear(noSeo) ?? bracketYear);
  }

  // 2) 书名号格式（如 "| 悬疑犯罪剧《信号》第二季" -> "信号 第二季"；"2025动作惊悚片《天赋的代价》" -> "天赋的代价"）
  const bookMatch = trimmed.match(/《([^》]+)》\s*((?:第\s*[0-9一二三四五六七八九十]+\s*季|season\s*\d+|s\d{1,2})?)/i);
  if (bookMatch && bookMatch[1]) {
    const inner = `${bookMatch[1].trim()} ${(bookMatch[2] || '').trim()}`.trim();
    const outerYear = parsePlausibleYear(trimmed.replace(bookMatch[0], ' '));
    add(inner, outerYear ?? bracketYear);
  }

  // 3) 网盘目录名常见前后缀（字母索引前缀 "C痴迷"、更新尾巴 "好好生活 更第二期"、画质/类型标签 "痴迷  4K恐怖"、尾部年份 "好好生活2011"）
  let pan = noSeo || trimmed;
  let panYear: number | null = bracketYear;
  pan = pan.replace(/^[A-Z](?:[\s._-]+|(?=[\u4e00-\u9fff]))/, '').trim();
  pan = pan.replace(PAN_UPDATE_TAIL_RE, '').trim();
  pan = pan.replace(PAN_TAG_TAIL_RE, '').trim();
  if (pan && pan !== trimmed) {
    add(pan, panYear);
  }

  // 尾部年份（仅剥离并记录为年份，避免 "银翼杀手2049" 误拆：原串已在首项加入）
  const trailingYearMatch = pan.match(/^(.+?)[\s._-]*(19\d{2}|20\d{2})$/);
  if (trailingYearMatch && trailingYearMatch[1].trim()) {
    const y = parsePlausibleYear(trailingYearMatch[2]);
    const prefix = trailingYearMatch[1].replace(PAN_TAG_TAIL_RE, '').trim();
    if (prefix && y !== null) {
      panYear = y;
      add(prefix, y);
      pan = prefix;
    }
  }

  // 双语网盘目录（如 "痴迷 Obsession 2026" -> 仅当英文副标题也命中 target.titles 时才允许拆出中文主标题）
  const bilingualMatch = pan.match(/^([\u4e00-\u9fff][\u4e00-\u9fff0-9·.\s]{0,30}?)\s+([a-zA-Z][a-zA-Z0-9\s.'&:_-]{1,60})$/);
  if (bilingualMatch) {
    const cjkPart = bilingualMatch[1].trim();
    const latinNorm = normalize(bilingualMatch[2]);
    const targetNorms = new Set(target.titles.map(normalize).filter(Boolean));
    if (cjkPart && latinNorm && targetNorms.has(latinNorm)) {
      add(cjkPart, panYear);
    }
  }

  return out;
}

function splitMatchReasons(reason: string | null): string[] {
  if (!reason) return [];
  return reason
    .split(' · ')
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * 拉取站点详情后进行二次校验：
 * 1. 核对真实详情片名（百度网盘优先取分享根目录名，防止外部爬虫并发串名）是否仍匹配 TMDB 片名与季数；
 * 2. 补检详情页返回（或目录名内嵌）的年份，修复搜索列表缺年份导致老片/错片进入精准匹配的问题。
 * 返回 null 表示详情片名/季数明确不符，应彻底排除。
 */
export function verifyResolvedSourceMatch(
  vodInfo: Pick<VodInfo, 'vod_name' | 'vod_year' | 'sources'>,
  hitMatch: SourceMatchResult,
  target: SourceMatchTarget,
  options?: { isPreferKey?: boolean },
): SourceMatchResult | null {
  if (options?.isPreferKey) return hitMatch;

  const effectiveName = getEffectiveVodName(vodInfo);
  const detailYear = parsePlausibleYear(vodInfo.vod_year);
  const checksYear = target.mediaType === 'movie' || target.season !== null;
  const hitReasons = splitMatchReasons(hitMatch.reason);
  const hitHadUnmarkedSeason = hitReasons.includes('未标季数');
  const hitYearMismatch = hitReasons.find(r => r.startsWith('年份不符')) ?? null;

  if (!isUsableDetailTitle(effectiveName)) {
    if (checksYear && target.year && detailYear !== null) {
      const nextReasons = hitReasons.filter(r => !r.startsWith('年份不符'));
      if (Math.abs(detailYear - target.year) > 1) {
        nextReasons.push(`年份不符 · ${detailYear}`);
      } else if (nextReasons.length === 1 && nextReasons[0] === '未标季数') {
        nextReasons.length = 0;
      }
      return nextReasons.length === 0
        ? { confidence: 'sure', reason: null }
        : { confidence: 'possible', reason: nextReasons.join(' · ') };
    }
    return hitMatch;
  }

  const candidates = buildDetailTitleCandidates(effectiveName, target);
  let best: SourceMatchResult | null = null;
  let bestYearUsed: number | null = null;

  for (const cand of candidates) {
    const yearToCheck = detailYear ?? cand.embeddedYear;
    const m = matchSource(
      cand.name,
      yearToCheck !== null ? String(yearToCheck) : undefined,
      target,
    );
    if (!m) continue;
    if (
      !best ||
      (m.confidence === 'sure' && best.confidence !== 'sure') ||
      (m.confidence === best.confidence &&
        splitMatchReasons(m.reason).length < splitMatchReasons(best.reason).length)
    ) {
      best = m;
      bestYearUsed = yearToCheck;
      if (m.confidence === 'sure') break;
    }
  }

  if (!best) return null;

  const reasons = splitMatchReasons(best.reason);
  // 若搜索列表标题已明确带季数（hitMatch 无“未标季数”），但详情页标题省略了季数，不因此降级
  if (!hitHadUnmarkedSeason) {
    const idx = reasons.indexOf('未标季数');
    if (idx >= 0) reasons.splice(idx, 1);
  }
  // 若详情未提供年份，则保留搜索列表阶段已判定的年份不符提示
  if (bestYearUsed === null && hitYearMismatch && !reasons.some(r => r.startsWith('年份不符'))) {
    reasons.push(hitYearMismatch);
  }

  return reasons.length === 0
    ? { confidence: 'sure', reason: null }
    : { confidence: 'possible', reason: reasons.join(' · ') };
}

/** 对应 iOS SourceMatcher.episodeMismatch */
export function checkEpisodeMismatch(count: number, target: SourceMatchTarget): string | null {
  if (target.mediaType === 'tv') {
    return count === 1 && (target.episodeCount ?? 2) > 1 ? '只有 1 集' : null;
  }
  return count > 5 ? `集数不符 · ${count} 集` : null;
}

/** 和 iOS TMDBSearchView 一致：片名需包含关键词按空格拆开后的每一段 */
export function containsKeyword(vodName: string, query: string): boolean {
  const words = query
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return true;
  const lower = vodName.toLowerCase();
  return words.every(w => lower.includes(w.toLowerCase()));
}

// MARK: - EpisodeRef & EpisodeMatcher (完整对应 iOS EpisodeMatcher.swift + 强化网盘日期综艺匹配)

const EXTRA_KEYWORD_RE =
  /还有加更|加更|彩蛋|先导|花絮|纯享|特辑|特别篇|超前|未播|衍生|陪看|抢先|抢鲜|番外|回顾|直播|路透|母带|送机|首映|加码|沉浸|尝鲜|vlog/i;
const SUB_PART_RE =
  /(?:^|[\s._·\-:：]|第\s*[0-9一二三四五六七八九十]+\s*[期集话話])([上中下])(?=$|[\s._·\-:：])/;
const STRICT_EXTRA_TAGS = [
  '纯享',
  '还有加更',
  '加更',
  '先导',
  '回顾',
  '直播',
  '番外',
  '陪看',
  '送机',
  '首映',
  '沉浸',
  '尝鲜',
  '加码',
  '抢先',
  '超前营业',
] as const;

function splitEpisodeFileAndFolder(name: string): { filePart: string; folderPath: string } {
  const trimmed = name.trim();
  if (!trimmed.endsWith('】')) {
    return { filePart: trimmed, folderPath: '' };
  }
  let depth = 0;
  let openIdx = -1;
  for (let i = trimmed.length - 1; i >= 0; i -= 1) {
    const ch = trimmed[i];
    if (ch === '】') {
      depth += 1;
    } else if (ch === '【') {
      depth -= 1;
      if (depth === 0) {
        openIdx = i;
        break;
      }
    }
  }
  if (openIdx <= 0) {
    return { filePart: trimmed, folderPath: '' };
  }
  return {
    filePart: trimmed.slice(0, openIdx).trim(),
    folderPath: trimmed.slice(openIdx + 1, -1).trim(),
  };
}

function parseSeasonToken(raw: string): number | null {
  const trimmed = raw.trim();
  if (/^\d{1,2}$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n >= 0 && n <= 99 ? n : null;
  }
  return chineseNumber(trimmed);
}

function stripMultiSeasonRanges(text: string, isFolder: boolean): string {
  let out = text
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/[全共]\s*[0-9一二三四五六七八九十两二]+\s*季/g, ' ')
    .replace(
      /第?\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*[-~～至到&+、/]\s*第?\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*季/g,
      ' ',
    )
    .replace(
      /第\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*季\s*[-~～至到&+、/]\s*第?\s*(?:\d{1,2}|[一二三四五六七八九十]+)\s*季/g,
      ' ',
    )
    .replace(/(?<![a-z0-9])s0*\d{1,2}\s*[-~～&+,/]\s*s0*\d{1,2}(?![a-z0-9])/gi, ' ')
    .replace(
      /(?<![a-z0-9])seasons?[\s._-]*0*\d{1,2}\s*[-~～&+,/]\s*(?:seasons?[\s._-]*)?0*\d{1,2}(?![a-z0-9])/gi,
      ' ',
    )
    .replace(/(?<![a-z0-9])(?:all\s+)?\d{1,2}\s*seasons(?![a-z0-9])/gi, ' ');
  if (isFolder) {
    out = out.replace(/(?<![a-z0-9])s0*\d{1,2}\s*[-~～&+,/]\s*0*\d{1,2}(?![a-z0-9])/gi, ' ');
  }
  return out;
}

function extractSeasonFromSegment(
  segment: string,
  allowStandaloneS: boolean,
  isFolder: boolean,
): number | null {
  if (!segment) return null;
  const cleaned = stripMultiSeasonRanges(segment, isFolder);
  const found = new Set<number>();

  const collect = (re: RegExp, input: string = cleaned) => {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(input)) !== null) {
      const n = parseSeasonToken(m[1] ?? '');
      if (n !== null) found.add(n);
    }
  };

  // 1) 明确 SxxExx / Sxx EPxx / Sxx 第x集（最高优先级）
  collect(/(?<![a-z0-9])s0*(\d{1,2})[\s._-]*(?:ep?\s*\d{1,4}|第\s*\d{1,4}\s*[集期话話])(?!\d)/gi);
  if (found.size === 1) return [...found][0];
  if (found.size > 1) return null;

  // 2) 明确「第X季」与「Season X / 2nd Season」
  collect(/(?<![全共\d])第\s*(\d{1,2}|[一二三四五六七八九十]+)\s*季/g);
  collect(/(?<![a-z0-9])season[\s._-]*0*(\d{1,2})(?![a-z0-9])/gi);
  collect(/(?<![a-z0-9])(\d{1,2})(?:st|nd|rd|th)[\s._-]+season(?![a-z0-9])/gi);
  if (found.size === 1) return [...found][0];
  if (found.size > 1) return null;

  // 3) 独立季标 S01 / S04（如目录 "S04 纯享"、"S04.2026.2160p" 或文件名 "极速前进S39 1-1"）
  if (allowStandaloneS) {
    const noDevice = cleaned.replace(
      /\b(?:galaxy|iphone|pixel|redmi|mate|nova|watch|tab|audi|bmw|benz|tesla|sony|canon|nikon|ps)\s+s0*\d{1,2}\b/gi,
      ' ',
    );
    collect(/(?<![a-z0-9])s0*(\d{1,2})(?![a-z0-9])/gi, noDevice);
    if (found.size === 1) return [...found][0];
  }

  return null;
}

/** 从网盘/站点单集文件名及附带目录路径中提取明确的季数（0 表示特别篇 S00，null 表示未标季数或多季合集） */
export function extractEpisodeSeason(name: string): number | null {
  const { filePart, folderPath } = splitEpisodeFileAndFolder(name);

  // 1) 文件名本身的强季标（S01E01 / 第1季 / Season 1）最可靠
  const strongFromFile = extractSeasonFromSegment(filePart, false, false);
  if (strongFromFile !== null) return strongFromFile;

  // 2) 网盘附带目录路径（从最内层子目录向外层逐级查找）
  if (folderPath) {
    const segments = folderPath
      .split(/[\\/]/)
      .map(s => s.trim())
      .filter(Boolean);
    for (let i = segments.length - 1; i >= 0; i -= 1) {
      const fromDir = extractSeasonFromSegment(segments[i], true, true);
      if (fromDir !== null) return fromDir;
    }
  }

  // 3) 兜底检查文件名中的独立季标
  return extractSeasonFromSegment(filePart, true, false);
}

/** 判断该单集是否明确标注了与当前 TMDB 季数冲突的其他正片季（如当前为第2季但文件明确标为 S01 / 第一季） */
export function isEpisodeSeasonMismatch(
  episodeName: string,
  metadata: VodMetadata | null,
): boolean {
  if (!metadata || metadata.mediaType !== 'tv') return false;
  const targetSeason =
    typeof metadata.season === 'number' && metadata.season > 0 ? metadata.season : null;
  if (targetSeason === null) return false;
  const episodeSeason = extractEpisodeSeason(episodeName);
  return episodeSeason !== null && episodeSeason !== 0 && episodeSeason !== targetSeason;
}

export function cleanEpisodeName(name: string): string {
  const { filePart } = splitEpisodeFileAndFolder(name);
  return filePart
    // 仅剥离方括号/粗方括号里的体积、画质、季标等标签（如 [516.57MB]、【第1季】），
    // 保留圆括号内的分集与纯享/加更副标题（如 20261017(第2期上·二指追击战纯享)）
    .replace(/[\[【][^\]】]*[\]】]/g, ' ')
    .replace(/[()（）]/g, ' ')
    .replace(/\.(mkv|mp4|avi|ts|flv|rmvb|mov|m4v|webm|iso)\s*$/i, '')
    .replace(/_\d{8,14}$/, '')
    .replace(/(?<![a-z0-9])\d+(?:\.\d+)?\s*(?:TB|GB|MB)(?![a-z0-9])/gi, ' ')
    .replace(/(?:60帧|120帧|高码率|高码|极清|超清|高清|蓝光|标清|臻彩|原画|杜比视界|杜比)版?/g, ' ')
    .replace(
      /(?<![a-z0-9])(?:4k|2160p?|1080[pi]?|720p?|hdr10\+?|hdr|sdr|dv|hevc|h\.?265|h\.?264|x265|x264|web-?dl|remux|60fps|120fps|aac|dts|ddp|atmos)(?![a-z0-9])版?/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
}

export function varietyKey(name: string): {
  airDate: string | null;
  title: string;
  isPart: boolean;
  isExtra: boolean;
} {
  let title = cleanEpisodeName(name);
  let airDate: string | null = null;
  const dateMatch =
    title.match(
      /(?:第\s*)?(?<![0-9])(20\d{2})[._/-](0?[1-9]|1[0-2])[._/-](0?[1-9]|[12]\d|3[01])(?!\d)(?:\s*期)?/,
    ) ??
    title.match(
      /(?:第\s*)?(?<![0-9])(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])(?!\d)(?:\s*期)?/,
    );
  if (dateMatch) {
    airDate = `${dateMatch[1]}-${dateMatch[2].padStart(2, '0')}-${dateMatch[3].padStart(2, '0')}`;
    title = title
      .replace(dateMatch[0], ' ')
      .replace(/^[\s._·-]+|[\s._·-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  title = title
    .replace(/(?:^|\s)(?:正片|完整版|未删减版?)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isExtra = EXTRA_KEYWORD_RE.test(title);
  const isPart = isExtra || SUB_PART_RE.test(title);
  return { airDate, title, isPart, isExtra };
}

export function extractEpisodeNumber(name: string): number | null {
  const cleaned = cleanEpisodeName(name);
  const patterns: RegExp[] = [
    /第?\s*(\d{1,4})\s*[集话話]/,
    /episode\s*(\d{1,4})/i,
    /(?<![a-z])(?:s\d{1,2}[\s._-]*)?ep?\s*(\d{1,4})(?!\d)/i,
    /^\s*(\d{1,4})\s*$/,
    /^(\d{1,3})(?=[\s._-])/,
  ];
  for (const regex of patterns) {
    const m = cleaned.match(regex);
    if (m && m[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function normalizeVariety(text: string): string {
  return text
    .replace(/^第\s*[0-9一二三四五六七八九十]+\s*季\s*/g, '')
    .replace(/^20\d{2}\s+/, '')
    .replace(/第\s*([一二三四五六七八九十]+)\s*([期集话話])/g, (m, cn: string, unit: string) => {
      const n = chineseNumber(cn);
      return n !== null ? `第${n}${unit}` : m;
    })
    .toLowerCase()
    .replaceAll('期', '集')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

interface VarietySignature {
  norm: string;
  periodNum: number | null;
  subPart: string | null;
  extraTags: Set<string>;
  core: string;
}

function extractExtraTags(norm: string): Set<string> {
  const tags = new Set<string>();
  if (norm.includes('还有加更')) tags.add('还有加更');
  else if (norm.includes('加更')) tags.add('加更');
  if (norm.includes('纯享')) tags.add('纯享');
  if (norm.includes('先导')) tags.add('先导');
  if (norm.includes('超前营业')) tags.add('超前营业');
  else if (norm.includes('超前')) tags.add('超前');
  if (norm.includes('彩蛋')) tags.add('彩蛋');
  if (norm.includes('花絮')) tags.add('花絮');
  if (norm.includes('特辑')) tags.add('特辑');
  if (norm.includes('特别篇')) tags.add('特别篇');
  if (norm.includes('回顾')) tags.add('回顾');
  if (norm.includes('直播')) tags.add('直播');
  if (norm.includes('陪看')) tags.add('陪看');
  if (norm.includes('番外')) tags.add('番外');
  if (norm.includes('未播')) tags.add('未播');
  if (norm.includes('衍生')) tags.add('衍生');
  if (norm.includes('抢先') || norm.includes('抢鲜')) tags.add('抢先');
  if (norm.includes('送机')) tags.add('送机');
  if (norm.includes('首映')) tags.add('首映');
  if (norm.includes('加码')) tags.add('加码');
  if (norm.includes('沉浸')) tags.add('沉浸');
  if (norm.includes('尝鲜')) tags.add('尝鲜');
  if (norm.includes('母带')) tags.add('母带');
  if (norm.includes('vlog')) tags.add('vlog');
  return tags;
}

function parseVarietySignature(text: string): VarietySignature {
  const norm = normalizeVariety(text);
  const periodMatch = norm.match(/第0*(\d+)集([上中下])?/);
  const periodNum = periodMatch ? Number.parseInt(periodMatch[1], 10) : null;
  let subPart = periodMatch?.[2] ?? null;
  if (!subPart) {
    if (norm === '上' || norm === '中' || norm === '下') {
      subPart = norm;
    } else {
      const sp = norm.match(/(?:先导片?|正片|回顾|特辑)([上中下])$/);
      if (sp) subPart = sp[1];
    }
  }
  const extraTags = extractExtraTags(norm);
  let core = norm
    .replace(/第0*\d+集[上中下]?/g, '')
    .replace(
      /还有加更|加更版?|纯享版?|先导片?|超前营业|超前|彩蛋|花絮|特辑|特别篇|回顾|直播回放|直播|陪看记?|番外篇?|未播|衍生|抢先版?|抢鲜版?|送机篇?|首映篇?|正片加码|加码|沉浸版?|尝鲜篇?|母带大放送|母带|vlog/g,
      '',
    );
  if (subPart && core.endsWith(subPart)) {
    core = core.slice(0, -1);
  }
  return { norm, periodNum, subPart, extraTags, core };
}

function parseAirDateDay(d: string | null | undefined): number | null {
  if (!d) return null;
  const t = Date.parse(`${d}T00:00:00Z`);
  return Number.isFinite(t) ? Math.round(t / 86_400_000) : null;
}

interface PreparsedVarietyCandidate {
  ref: EpisodeRefString;
  ep: TMDBEpisode;
  isSpecial: boolean;
  sig: VarietySignature;
  airDateDay: number | null;
  order: number;
}

interface MetadataMatchIndex {
  epLen: number;
  spLen: number;
  episodeNumSet: Set<number>;
  specialNumSet: Set<number>;
  maxEpisodeNum: number;
  allCandidates: PreparsedVarietyCandidate[];
  specialCandidates: PreparsedVarietyCandidate[];
  allByAirDateDay: Map<number, PreparsedVarietyCandidate[]>;
  specialByAirDateDay: Map<number, PreparsedVarietyCandidate[]>;
  allByExactDate: Map<string, PreparsedVarietyCandidate[]>;
}

const metadataMatchIndexCache = new WeakMap<VodMetadata, MetadataMatchIndex>();

function getMetadataMatchIndex(metadata: VodMetadata): MetadataMatchIndex {
  const cached = metadataMatchIndexCache.get(metadata);
  if (
    cached &&
    cached.epLen === metadata.episodes.length &&
    cached.spLen === metadata.specials.length
  ) {
    return cached;
  }

  const episodeNumSet = new Set<number>();
  const specialNumSet = new Set<number>();
  let maxEpisodeNum = 0;
  const allCandidates: PreparsedVarietyCandidate[] = [];
  const specialCandidates: PreparsedVarietyCandidate[] = [];
  const allByAirDateDay = new Map<number, PreparsedVarietyCandidate[]>();
  const specialByAirDateDay = new Map<number, PreparsedVarietyCandidate[]>();
  const allByExactDate = new Map<string, PreparsedVarietyCandidate[]>();

  const pushToMap = <K, V>(map: Map<K, V[]>, key: K, val: V) => {
    const arr = map.get(key);
    if (arr) arr.push(val);
    else map.set(key, [val]);
  };

  let order = 0;
  for (const ep of metadata.episodes) {
    episodeNumSet.add(ep.number);
    if (ep.number > maxEpisodeNum) maxEpisodeNum = ep.number;
    const cand: PreparsedVarietyCandidate = {
      ref: `E${ep.number}`,
      ep,
      isSpecial: false,
      sig: parseVarietySignature(ep.name ?? ''),
      airDateDay: parseAirDateDay(ep.airDate),
      order: order++,
    };
    allCandidates.push(cand);
    if (cand.airDateDay !== null) pushToMap(allByAirDateDay, cand.airDateDay, cand);
    if (ep.airDate) pushToMap(allByExactDate, ep.airDate, cand);
  }

  for (const ep of metadata.specials) {
    specialNumSet.add(ep.number);
    const cand: PreparsedVarietyCandidate = {
      ref: `S0E${ep.number}`,
      ep,
      isSpecial: true,
      sig: parseVarietySignature(ep.name ?? ''),
      airDateDay: parseAirDateDay(ep.airDate),
      order: order++,
    };
    allCandidates.push(cand);
    specialCandidates.push(cand);
    if (cand.airDateDay !== null) {
      pushToMap(allByAirDateDay, cand.airDateDay, cand);
      pushToMap(specialByAirDateDay, cand.airDateDay, cand);
    }
    if (ep.airDate) pushToMap(allByExactDate, ep.airDate, cand);
  }

  const index: MetadataMatchIndex = {
    epLen: metadata.episodes.length,
    spLen: metadata.specials.length,
    episodeNumSet,
    specialNumSet,
    maxEpisodeNum,
    allCandidates,
    specialCandidates,
    allByAirDateDay,
    specialByAirDateDay,
    allByExactDate,
  };
  metadataMatchIndexCache.set(metadata, index);
  return index;
}

function areExtraTagsCompatible(fileTags: Set<string>, epTags: Set<string>): boolean {
  let shared = 0;
  for (const t of fileTags) {
    if (epTags.has(t)) shared += 1;
  }
  if (shared === 0) return false;
  for (const t of STRICT_EXTRA_TAGS) {
    if (fileTags.has(t) !== epTags.has(t)) return false;
  }
  return true;
}

function scoreVarietyCandidate(
  fileSig: VarietySignature,
  fileDate: string | null,
  fileDateDay: number | null,
  cand: PreparsedVarietyCandidate,
): { ref: EpisodeRefString; score: number; confidence: number; specificity: number; order: number } | null {
  const epSig = cand.sig;
  const fileIsExtra = fileSig.extraTags.size > 0;
  const epHasExtraTag = epSig.extraTags.size > 0;

  // 正片与纯享/加更/花絮等衍生内容严格隔离，防止纯享混入正片或正片误入纯享
  if (fileIsExtra) {
    if (!cand.isSpecial && !epHasExtraTag) return null;
    if (!areExtraTagsCompatible(fileSig.extraTags, epSig.extraTags)) return null;
  } else if (fileSig.norm.length > 0) {
    if (epHasExtraTag) return null;
  }

  // 允许 ±3 天日期容差（常见网盘上传者把周日下集/次日加更写成前一天日期）
  const diff =
    fileDateDay !== null && cand.airDateDay !== null
      ? Math.abs(fileDateDay - cand.airDateDay)
      : null;
  if (fileDate && (diff === null || diff > 3)) {
    return null;
  }

  // 期号与上/中/下分部校验
  if (fileSig.periodNum !== null && epSig.periodNum !== null) {
    if (fileSig.periodNum !== epSig.periodNum) return null;
  } else if (fileSig.periodNum !== null && epSig.periodNum === null) {
    if (
      !fileSig.core ||
      !epSig.core ||
      (!epSig.core.includes(fileSig.core) && !fileSig.core.includes(epSig.core))
    ) {
      return null;
    }
  }

  if (fileSig.subPart !== null && epSig.subPart !== null) {
    if (fileSig.subPart !== epSig.subPart) return null;
  } else if (fileSig.subPart !== null && epSig.subPart === null) {
    return null;
  }

  // 核心副标题校验（无视「纯享」前后词序，精确区分同一天多条纯享）
  let coreScore = 0;
  if (fileSig.core && epSig.core) {
    if (fileSig.core === epSig.core) {
      coreScore = 40;
    } else if (epSig.core.includes(fileSig.core) && fileSig.core.length >= 2) {
      coreScore = 30 + Math.min(fileSig.core.length, 10);
    } else if (fileSig.core.includes(epSig.core) && epSig.core.length >= 2) {
      coreScore = 25 + Math.min(epSig.core.length, 10);
    } else {
      return null;
    }
  } else if (fileSig.core && !epSig.core) {
    return null;
  }

  const hasPeriodMatch = fileSig.periodNum !== null && fileSig.periodNum === epSig.periodNum;
  const hasSubPartDateMatch =
    fileSig.subPart !== null && fileSig.subPart === epSig.subPart && diff === 0;
  const hasDirectSubstr =
    fileSig.norm.length > 0 &&
    epSig.norm.length > 0 &&
    (epSig.norm.includes(fileSig.norm) || (fileSig.norm.includes(epSig.norm) && /\d/.test(epSig.norm)));
  const hasTagOnlyMatch =
    fileIsExtra &&
    areExtraTagsCompatible(fileSig.extraTags, epSig.extraTags) &&
    (diff === 0 || (hasPeriodMatch && (!fileSig.subPart || fileSig.subPart === epSig.subPart)));

  if (!coreScore && !hasPeriodMatch && !hasDirectSubstr && !hasTagOnlyMatch && !hasSubPartDateMatch) {
    return null;
  }

  let score = 0;
  if (diff === 0) score += 30;
  else if (diff === 1) score += 15;
  else if (diff !== null && diff <= 3) score += 8;

  score += coreScore;
  if (hasPeriodMatch) score += 20;
  if (fileSig.subPart && fileSig.subPart === epSig.subPart) score += 10;
  if (hasDirectSubstr) score += 10;
  if (fileIsExtra && cand.isSpecial) score += 5;
  if (!fileIsExtra && !cand.isSpecial) score += 5;

  const isSpecific =
    coreScore > 0 ||
    (hasPeriodMatch && (!fileIsExtra || !epSig.core)) ||
    (hasDirectSubstr && (!fileIsExtra || !epSig.core));
  return {
    ref: cand.ref,
    score,
    confidence: isSpecific ? 3 : 2,
    specificity: score,
    order: cand.order,
  };
}

function findBestVarietyCandidate(
  fileSig: VarietySignature,
  fileDate: string | null,
  allCandidates: PreparsedVarietyCandidate[],
  byAirDateDay: Map<number, PreparsedVarietyCandidate[]>,
): { ref: EpisodeRefString; score: number; confidence: number; specificity: number; order: number } | null {
  let best: {
    ref: EpisodeRefString;
    score: number;
    confidence: number;
    specificity: number;
    order: number;
  } | null = null;

  const tryCand = (cand: PreparsedVarietyCandidate, fileDateDay: number | null) => {
    const scored = scoreVarietyCandidate(fileSig, fileDate, fileDateDay, cand);
    if (
      scored &&
      (!best ||
        scored.score > best.score ||
        (scored.score === best.score && scored.order < best.order))
    ) {
      best = scored;
    }
  };

  if (fileDate) {
    const fileDateDay = parseAirDateDay(fileDate);
    if (fileDateDay === null) return null;
    for (let d = fileDateDay - 3; d <= fileDateDay + 3; d += 1) {
      const bucket = byAirDateDay.get(d);
      if (!bucket) continue;
      for (const cand of bucket) {
        tryCand(cand, fileDateDay);
      }
    }
    return best;
  }

  for (const cand of allCandidates) {
    tryCand(cand, null);
  }
  return best;
}

export interface EpisodeRuleMatch {
  ref: EpisodeRefString;
  /** 3 = 明确集号 / 日期+具体关键词；2 = 单字方位词或仅日期兜底 */
  confidence: number;
  /** 同置信度下的区分度（关键词越长越靠前） */
  specificity: number;
}

export function matchEpisodeRefDetailed(
  episodeName: string,
  index: number,
  numberByOrder: boolean,
  metadata: VodMetadata | null,
): EpisodeRuleMatch | null {
  if (!metadata) return null;
  const targetSeason =
    metadata.mediaType === 'tv' && typeof metadata.season === 'number' && metadata.season > 0
      ? metadata.season
      : null;
  const episodeSeason = targetSeason !== null ? extractEpisodeSeason(episodeName) : null;
  // 明确标注了其他季数（如多季网盘合集中的 S01E01 / 第一季 落在第 2 季），直接排除
  if (targetSeason !== null && episodeSeason !== null && episodeSeason !== 0 && episodeSeason !== targetSeason) {
    return null;
  }

  const metaIdx = getMetadataMatchIndex(metadata);
  const parsedNumber = extractEpisodeNumber(episodeName);
  const variety = varietyKey(episodeName);

  // S00 / 第0季 明确指向 TMDB 特别篇（Season 0），不误归入正片分集
  if (episodeSeason === 0) {
    if (parsedNumber !== null && metaIdx.specialNumSet.has(parsedNumber)) {
      return { ref: `S0E${parsedNumber}`, confidence: 3, specificity: 15 };
    }
    const fileSig = parseVarietySignature(variety.title);
    if (fileSig.norm.length > 0 && metaIdx.specialCandidates.length > 0) {
      const best = findBestVarietyCandidate(
        fileSig,
        variety.airDate,
        metaIdx.specialCandidates,
        metaIdx.specialByAirDateDay,
      );
      if (best) {
        return {
          ref: best.ref,
          confidence: best.confidence,
          specificity: best.specificity,
        };
      }
    }
    return null;
  }

  const seasonSpecificityBonus =
    targetSeason !== null && episodeSeason === targetSeason ? 5 : 0;

  if (variety.isPart || variety.airDate !== null || parsedNumber === null) {
    const fileSig = parseVarietySignature(variety.title);

    if (fileSig.norm.length > 0) {
      const best = findBestVarietyCandidate(
        fileSig,
        variety.airDate,
        metaIdx.allCandidates,
        metaIdx.allByAirDateDay,
      );
      if (best) {
        return {
          ref: best.ref,
          confidence: best.confidence,
          specificity: best.specificity + seasonSpecificityBonus,
        };
      }
    }

    // 仅当文件名完全没有标题文字（如纯日期 20230813.mp4）时，才按当天唯一条目/唯一正片兜底
    if (variety.airDate && fileSig.norm.length === 0 && !variety.isExtra) {
      const exact = metaIdx.allByExactDate.get(variety.airDate);
      if (exact) {
        if (exact.length === 1) {
          return { ref: exact[0].ref, confidence: 2, specificity: 3 + seasonSpecificityBonus };
        }
        const regular = exact.filter(c => !c.isSpecial);
        if (regular.length === 1) {
          return { ref: regular[0].ref, confidence: 2, specificity: 2 + seasonSpecificityBonus };
        }
      }
    }
  }

  const num = variety.isExtra
    ? null
    : (variety.isPart ? null : parsedNumber) ?? (numberByOrder ? index + 1 : null);
  if (num !== null && metaIdx.episodeNumSet.has(num)) {
    return {
      ref: `E${num}`,
      confidence: parsedNumber !== null ? 3 : 2,
      specificity: (parsedNumber !== null ? 10 : 1) + seasonSpecificityBonus,
    };
  }
  return null;
}

export function matchEpisodeRef(
  episodeName: string,
  index: number,
  numberByOrder: boolean,
  metadata: VodMetadata | null,
): EpisodeRefString | null {
  return matchEpisodeRefDetailed(episodeName, index, numberByOrder, metadata)?.ref ?? null;
}

/**
 * 识别超出 TMDB 当季收录集数上限的常规连续编号正片集号（如 TMDB 仅收录 1~4 集，但源站实际有 1~143 集）。
 * 严格排除明确标注其他季、特别篇（S00）、衍生花絮/加更/纯享、上/中/下分部及纯日期命名条目。
 */
export function extractOverflowEpisodeNumber(
  episodeName: string,
  index: number,
  numberByOrder: boolean,
  metadata: VodMetadata | null,
): number | null {
  if (!metadata || metadata.mediaType !== 'tv') return null;
  if (isEpisodeSeasonMismatch(episodeName, metadata)) return null;
  const episodeSeason = extractEpisodeSeason(episodeName);
  if (episodeSeason === 0) return null;

  const variety = varietyKey(episodeName);
  if (variety.isExtra || variety.isPart || variety.airDate !== null) return null;

  const parsedNumber = extractEpisodeNumber(episodeName);
  const num = parsedNumber ?? (numberByOrder ? index + 1 : null);
  if (num === null || num <= 0) return null;

  const { maxEpisodeNum } = getMetadataMatchIndex(metadata);
  return num > maxEpisodeNum ? num : null;
}

export function shouldNumberByOrder(episodeNames: string[]): boolean {
  return !episodeNames.some(n => /\d/.test(n));
}

export function matchEpisodesBatch(
  episodeNames: string[],
  metadata: VodMetadata | null,
): Array<TMDBEpisode | null> {
  if (!metadata) return episodeNames.map(() => null);
  const mixedRefs = mixedVarietyRefs(episodeNames, metadata);
  if (mixedRefs) return mixedRefs.map(ref => resolveEpisodeByRef(metadata, ref));
  if (isAmbiguousMixedVariety(episodeNames, metadata)) return episodeNames.map(() => null);
  const byOrder = shouldNumberByOrder(episodeNames);
  return episodeNames.map((name, idx) =>
    resolveEpisodeByRef(metadata, matchEpisodeRef(name, idx, byOrder, metadata)),
  );
}

/** 格式化分集卡片主标题（与 iOS DetailView.episodeCard 一致） */
export function formatEpisodeCardTitle(
  episodeName: string,
  ref: EpisodeRefString | null,
  tmdbEp: TMDBEpisode | null,
): string {
  if (!tmdbEp?.name) return episodeName;
  const cleanedName = tmdbEp.name.replace(/^第\s*\d+\s*季\s*/, '').trim();
  if (!cleanedName) return episodeName;
  const parsedNumber = extractEpisodeNumber(episodeName);
  const variety = varietyKey(episodeName);
  if (ref && ref.startsWith('E') && parsedNumber !== null && !variety.isPart && variety.airDate === null) {
    const num = Number.parseInt(ref.slice(1), 10);
    if (Number.isFinite(num)) {
      return `E${String(num).padStart(2, '0')} · ${cleanedName}`;
    }
  }
  return cleanedName;
}

export interface CanonicalEpisodeCandidate {
  ep: VodPlayItem;
  idx: number;
  isManual: boolean;
  /** 4=手动覆盖, 3=精确规则, 2=弱规则, 1=AI */
  confidence: number;
  specificity: number;
}

export interface CanonicalTmdbEpisode {
  ref: EpisodeRefString;
  tmdbEp: TMDBEpisode;
  isSpecial: boolean;
  /** 是否为超出 TMDB 收录集数上限的源站扩展正片集 */
  isOverflow?: boolean;
  sortBucket: 0 | 1;
  sortOrder: number;
  title: string;
  /** 匹配到该 TMDB 分集的所有源站候选（按置信度降序，candidates[0] 为默认主源） */
  candidates: CanonicalEpisodeCandidate[];
  /** 当前线路的默认可播源；为 null 表示当前线路暂无该集资源，不可播放 */
  primary: CanonicalEpisodeCandidate | null;
}

export interface TmdbEpisodeGrouping {
  /** 是否启用「TMDB 为主、原站填充」模式（TV 且 TMDB 有分集数据时启用） */
  isTmdbCanonical: boolean;
  /** 完整的分集列表（全部 TMDB 正片 + 超出 TMDB 上限的源站正片 + 当季特别篇，无源项 primary=null） */
  items: CanonicalTmdbEpisode[];
  /** 当前线路实际可播放的分集子集 */
  playableItems: CanonicalTmdbEpisode[];
  regularCount: number;
  totalRegularCount: number;
  /** 超出 TMDB 收录上限、由源站自动补齐的常规正片集数 */
  overflowCount: number;
  specialCount: number;
  totalSpecialCount: number;
  /** 原站分集索引 -> 所属分集 */
  byEpisodeIndex: Map<number, CanonicalTmdbEpisode>;
  /** 规范化 ref (如 "E3" / "S0E1") -> 所属分集 */
  byRef: Map<string, CanonicalTmdbEpisode>;
}

/**
 * 以 TMDB 分集为主轴，将原站线路的条目按匹配到的 TMDB ref 聚合填充：
 * - 完整保留 TMDB 正片与当季特别篇骨架（1 集 = 1 张卡片）；
 * - 若源站存在超出 TMDB 收录上限的清晰连续正片集号（如 TMDB 仅录 4 集而源站有 143 集），自动扩展纳入正片列表，不再静默截断；
 * - 有原站匹配的条目按置信度排序填入 `candidates`，`primary` 为默认播放源；
 * - 若源站大量常规正片均无法对齐 TMDB（如分集命名完全错位），自动回退为原站完整列表以防漏集。
 */
export function groupEpisodesByTmdb(
  episodes: VodPlayItem[],
  metadata: VodMetadata | null,
  episodeOverrides: Record<string, string> = {},
  aiMatches: Record<string, string> = {},
): TmdbEpisodeGrouping {
  const empty: TmdbEpisodeGrouping = {
    isTmdbCanonical: false,
    items: [],
    playableItems: [],
    regularCount: 0,
    totalRegularCount: 0,
    overflowCount: 0,
    specialCount: 0,
    totalSpecialCount: 0,
    byEpisodeIndex: new Map(),
    byRef: new Map(),
  };
  if (
    !metadata ||
    metadata.mediaType !== 'tv' ||
    (metadata.episodes.length === 0 && metadata.specials.length === 0)
  ) {
    return empty;
  }

  const names = episodes.map(e => e.name);
  const byOrder = shouldNumberByOrder(names);
  const mixedRefs = mixedVarietyRefs(names, metadata);
  if (!mixedRefs && isAmbiguousMixedVariety(names, metadata)) {
    return empty;
  }
  const candidatesByRef = new Map<string, CanonicalEpisodeCandidate[]>();
  const overflowByNum = new Map<number, CanonicalEpisodeCandidate[]>();
  let unmatchedCleanCount = 0;

  episodes.forEach((ep, idx) => {
    const manualRef = episodeOverrides[ep.name];
    let rawRef: EpisodeRefString | null = null;
    let confidence = 0;
    let specificity = 0;
    let isManual = false;
    const seasonMismatch = manualRef === undefined && isEpisodeSeasonMismatch(ep.name, metadata);

    if (manualRef !== undefined) {
      rawRef = manualRef;
      confidence = 4;
      specificity = 100;
      isManual = true;
    } else if (mixedRefs) {
      rawRef = mixedRefs[idx];
      confidence = 2;
    } else if (!seasonMismatch) {
      const ruleHit = matchEpisodeRefDetailed(ep.name, idx, byOrder, metadata);
      if (ruleHit) {
        rawRef = ruleHit.ref;
        confidence = ruleHit.confidence;
        specificity = ruleHit.specificity;
      } else {
        const aiRef = aiMatches[ep.name] ?? null;
        if (aiRef) {
          rawRef = aiRef;
          confidence = 1;
          specificity = 0;
        }
      }
    }

    if (rawRef) {
      const normalizedRef = rawRef.toUpperCase();
      const tmdbEp = resolveEpisodeByRef(metadata, normalizedRef);
      if (tmdbEp) {
        const candidate: CanonicalEpisodeCandidate = {
          ep,
          idx,
          isManual,
          confidence,
          specificity,
        };
        const list = candidatesByRef.get(normalizedRef);
        if (list) list.push(candidate);
        else candidatesByRef.set(normalizedRef, [candidate]);
        return;
      }
    }

    // 未命中 TMDB 现有集号：若为清晰超出上限的正片集号（如第 5~143 集），归入扩展正片，不丢失可播集数
    if (manualRef === 'none' || seasonMismatch) return;
    const overflowNum = extractOverflowEpisodeNumber(ep.name, idx, byOrder, metadata);
    if (overflowNum !== null) {
      const candidate: CanonicalEpisodeCandidate = {
        ep,
        idx,
        isManual: false,
        confidence: extractEpisodeNumber(ep.name) !== null ? 3 : 2,
        specificity: 10,
      };
      const list = overflowByNum.get(overflowNum);
      if (list) list.push(candidate);
      else overflowByNum.set(overflowNum, [candidate]);
      return;
    }

    const variety = varietyKey(ep.name);
    if (!variety.isExtra && extractEpisodeSeason(ep.name) !== 0) {
      unmatchedCleanCount += 1;
    }
  });

  const items: CanonicalTmdbEpisode[] = [];
  const playableItems: CanonicalTmdbEpisode[] = [];
  const byEpisodeIndex = new Map<number, CanonicalTmdbEpisode>();
  const byRef = new Map<string, CanonicalTmdbEpisode>();
  let regularCount = 0;
  let overflowCount = 0;
  let specialCount = 0;

  /** 同置信度下优先选择浏览器原生兼容性更好的视频文件（MP4/AAC > MKV > ISO/DTS/杜比） */
  const scoreBrowserCompat = (name: string): number => {
    const lower = name.toLowerCase();
    let score = 0;
    if (/\.(mp4|m4v|webm|m3u8)\b/.test(lower)) score += 20;
    else if (/\.mkv\b/.test(lower)) score += 5;
    else if (/\.(iso|rmvb|avi|wmv|vob|mpg|mpeg)\b/.test(lower)) score -= 30;

    if (/\baac\b/i.test(name)) score += 4;
    if (/\b(dts|truehd|ac3|ac-3|eac3|e-ac-3|ddp|atmos)\b|杜比全景声/i.test(name)) score -= 8;
    if (/\bdv\b|dolby\s*vision|杜比视界/i.test(name)) score -= 6;
    return score;
  };

  const sortCandidates = (raw: CanonicalEpisodeCandidate[]) =>
    [...raw].sort((a, b) => {
      if (a.confidence !== b.confidence) return b.confidence - a.confidence;
      const compatDiff = scoreBrowserCompat(b.ep.name) - scoreBrowserCompat(a.ep.name);
      if (compatDiff !== 0) return compatDiff;
      if (a.specificity !== b.specificity) return b.specificity - a.specificity;
      return a.idx - b.idx;
    });

  const pushCanonical = (tmdbEp: TMDBEpisode, isSpecial: boolean) => {
    const ref = isSpecial ? `S0E${tmdbEp.number}` : `E${tmdbEp.number}`;
    if (byRef.has(ref)) return;
    const candidates = sortCandidates(candidatesByRef.get(ref) ?? []);
    const primary = candidates[0] ?? null;
    const canonical: CanonicalTmdbEpisode = {
      ref,
      tmdbEp,
      isSpecial,
      sortBucket: isSpecial ? 1 : 0,
      sortOrder: tmdbEp.number,
      title: formatTmdbEpisodeTitle(tmdbEp, isSpecial),
      candidates,
      primary,
    };
    items.push(canonical);
    byRef.set(ref, canonical);
    if (primary) {
      playableItems.push(canonical);
      if (isSpecial) specialCount += 1;
      else regularCount += 1;
      for (const cand of candidates) {
        byEpisodeIndex.set(cand.idx, canonical);
      }
    }
  };

  for (const ep of [...metadata.episodes].sort((a, b) => a.number - b.number)) {
    pushCanonical(ep, false);
  }

  for (const num of [...overflowByNum.keys()].sort((a, b) => a - b)) {
    const ref = `E${num}`;
    if (byRef.has(ref)) continue;
    const candidates = sortCandidates(overflowByNum.get(num) ?? []);
    const primary = candidates[0] ?? null;
    if (!primary) continue;
    const synthEp: TMDBEpisode = { number: num, name: '' };
    const canonical: CanonicalTmdbEpisode = {
      ref,
      tmdbEp: synthEp,
      isSpecial: false,
      isOverflow: true,
      sortBucket: 0,
      sortOrder: num,
      title: `第 ${num} 集`,
      candidates,
      primary,
    };
    items.push(canonical);
    byRef.set(ref, canonical);
    playableItems.push(canonical);
    regularCount += 1;
    overflowCount += 1;
    for (const cand of candidates) {
      byEpisodeIndex.set(cand.idx, canonical);
    }
  }

  for (const ep of [...metadata.specials].sort((a, b) => a.number - b.number)) {
    pushCanonical(ep, true);
  }

  // 安全兜底：若源站存在大量常规正片集但无法与 TMDB 对齐（例如命名体系完全不同），回退为原站完整列表
  if (
    (playableItems.length === 0 && unmatchedCleanCount > 0) ||
    (unmatchedCleanCount >= 4 && unmatchedCleanCount > playableItems.length)
  ) {
    return empty;
  }

  return {
    isTmdbCanonical: true,
    items,
    playableItems,
    regularCount,
    totalRegularCount: metadata.episodes.length,
    overflowCount,
    specialCount,
    totalSpecialCount: metadata.specials.length,
    byEpisodeIndex,
    byRef,
  };
}
