import type { TMDBEpisode, TMDBMediaType, VodMetadata, VodPlayItem } from './types';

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
  if (text === '十') return 10;
  const tenIdx = text.indexOf('十');
  if (tenIdx >= 0) {
    const tens = tenIdx > 0 ? CN_DIGITS[text[0]] ?? 1 : 1;
    const ones = tenIdx + 1 < text.length ? CN_DIGITS[text[tenIdx + 1]] ?? 0 : 0;
    return tens * 10 + ones;
  }
  return text.length > 0 ? CN_DIGITS[text[0]] ?? null : null;
}

export function parseTitle(name: string): { query: string; season: number | null } {
  let query = name.replace(/[\[【(（][^\]】)）]*[\]】)）]/g, ' ');
  let season: number | null = null;
  const patterns: RegExp[] = [
    /第\s*([0-9一二三四五六七八九十]+)\s*季/,
    /season\s*([0-9]+)/i,
    /\bS([0-9]{1,2})$/i,
  ];
  for (const regex of patterns) {
    const match = query.match(regex);
    if (match && match[1]) {
      const parsed = Number.parseInt(match[1], 10);
      season = Number.isFinite(parsed) ? parsed : chineseNumber(match[1]);
      query = query.replace(match[0], ' ');
      break;
    }
  }
  return { query: query.replace(/\s+/g, ' ').trim(), season };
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
}

export interface SourceMatchResult {
  confidence: 'sure' | 'possible';
  reason: string | null;
}

/** 对应 iOS SourceMatcher.match */
export function matchSource(
  name: string,
  year: string | undefined,
  target: SourceMatchTarget,
): SourceMatchResult | null {
  const titles = new Set(target.titles.map(normalize).filter(Boolean));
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

  const reasons: string[] = [];
  if (target.mediaType === 'movie') {
    if (season !== null) return null;
  } else {
    if (target.season !== null) {
      if (season !== null) {
        if (season !== target.season) return null;
      } else if (target.season > 1) {
        reasons.push('未标季数');
      }
    }
  }

  const checksYear = target.mediaType === 'movie' || target.season !== null;
  const siteYear = year ? Number.parseInt(year.slice(0, 4), 10) : NaN;
  if (checksYear && target.year && Number.isFinite(siteYear) && siteYear > 1900) {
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

export type EpisodeRefString = string; // "E5" | "S0E12" | "none"

export function resolveEpisodeByRef(
  metadata: VodMetadata | null,
  ref: EpisodeRefString | null | undefined,
): TMDBEpisode | null {
  if (!metadata || !ref) return null;
  const upper = ref.toUpperCase();
  if (upper === 'NONE') return null;
  if (upper.startsWith('S0E')) {
    const n = Number.parseInt(upper.slice(3), 10);
    return Number.isFinite(n) ? metadata.specials.find(e => e.number === n) ?? null : null;
  }
  if (upper.startsWith('E')) {
    const n = Number.parseInt(upper.slice(1), 10);
    return Number.isFinite(n) ? metadata.episodes.find(e => e.number === n) ?? null : null;
  }
  return null;
}

export function cleanEpisodeName(name: string): string {
  return name
    .replace(/[\[【(（][^\]】)）]*[\]】)）]/g, ' ')
    .replace(/\.(mkv|mp4|avi|ts|flv|rmvb|mov|m4v|webm|iso)\s*$/i, '')
    .replace(/\b(4k|2160p|1080p|720p|hdr|sdr|dv|hevc|h265|h264|x265|x264|web-dl|remux|60fps|aac|dts)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function varietyKey(name: string): { airDate: string | null; title: string; isPart: boolean } {
  let title = cleanEpisodeName(name);
  let airDate: string | null = null;
  const dateMatch = title.match(/(20\d{2})[._-]?(0[1-9]|1[0-2])[._-]?(0[1-9]|[12]\d|3[01])(?!\d)/);
  if (dateMatch) {
    airDate = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
    title = title.replace(dateMatch[0], ' ').replace(/^[\s._-]+|[\s._-]+$/g, '').replace(/\s+/g, ' ').trim();
  }
  title = title
    .replace(/(?:^|\s)(?:正片|完整版|未删减版?|高清版?|超清版?|蓝光版?|标清版?)(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const isPart = /([上中下])(\s|$)|加更|彩蛋|先导|花絮|纯享|特辑|特别篇|超前|未播|衍生|陪看|抢先|vlog/i.test(title);
  return { airDate, title, isPart };
}

export function extractEpisodeNumber(name: string): number | null {
  const cleaned = cleanEpisodeName(name);
  const patterns: RegExp[] = [
    /第?\s*(\d{1,4})\s*[集话話]/,
    /episode\s*(\d{1,4})/i,
    /(?<![a-z])(?:s\d{1,2}\s*)?ep?\s*(\d{1,4})(?!\d)/i,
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
    .toLowerCase()
    .replaceAll('期', '集')
    .replace(/[^\p{L}\p{N}]/gu, '');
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
  const parsedNumber = extractEpisodeNumber(episodeName);
  const variety = varietyKey(episodeName);

  if (variety.isPart || variety.airDate !== null || parsedNumber === null) {
    const all: Array<{ ref: EpisodeRefString; ep: TMDBEpisode; isSpecial: boolean }> = [
      ...metadata.episodes.map(ep => ({ ref: `E${ep.number}`, ep, isSpecial: false })),
      ...metadata.specials.map(ep => ({ ref: `S0E${ep.number}`, ep, isSpecial: true })),
    ];
    const candidates = variety.airDate ? all.filter(x => x.ep.airDate === variety.airDate) : all;
    const key = normalizeVariety(variety.title);

    if (key) {
      const hit = candidates.find(({ ep }) => {
        const epKey = normalizeVariety(ep.name ?? '');
        return epKey.length > 0 && (epKey.includes(key) || (key.includes(epKey) && /\d/.test(epKey)));
      });
      if (hit) {
        const isSpecific = key.length >= 2 || /\d/.test(key);
        return {
          ref: hit.ref,
          confidence: isSpecific ? 3 : 2,
          specificity: key.length + (variety.airDate ? 10 : 0),
        };
      }
    }

    if (variety.airDate && candidates.length > 0) {
      // 当天只播了一集直接命中
      if (candidates.length === 1) {
        return { ref: candidates[0].ref, confidence: 2, specificity: 3 };
      }
      // 如果文件带「加更/纯享/花絮/先导/彩蛋」等词，优先找当天对应的特别篇；否则如果当天只有 1 条正片，直接命正片
      const regular = candidates.filter(c => !c.isSpecial);
      const special = candidates.filter(c => c.isSpecial);
      if (!variety.isPart && regular.length === 1) {
        return { ref: regular[0].ref, confidence: 2, specificity: 2 };
      }
      if (variety.isPart && special.length === 1) {
        return { ref: special[0].ref, confidence: 2, specificity: 1 };
      }
    }
  }

  const num = (variety.isPart ? null : parsedNumber) ?? (numberByOrder ? index + 1 : null);
  if (num !== null && metadata.episodes.some(ep => ep.number === num)) {
    return {
      ref: `E${num}`,
      confidence: parsedNumber !== null ? 3 : 2,
      specificity: parsedNumber !== null ? 10 : 1,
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

export function shouldNumberByOrder(episodeNames: string[]): boolean {
  return !episodeNames.some(n => /\d/.test(n));
}

export function matchEpisodesBatch(
  episodeNames: string[],
  metadata: VodMetadata | null,
): Array<TMDBEpisode | null> {
  if (!metadata) return episodeNames.map(() => null);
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

/** 仅基于 TMDB 分集元数据格式化标题（不依赖原站集名，无源占位卡片也能一致展示） */
export function formatTmdbEpisodeTitle(
  tmdbEp: TMDBEpisode,
  isSpecial: boolean,
): string {
  const raw = (tmdbEp.name ?? '').replace(/^第\s*\d+\s*季\s*/, '').trim();
  if (isSpecial) {
    return raw || `特别篇 ${tmdbEp.number}`;
  }
  if (!raw) {
    return `第 ${tmdbEp.number} 集`;
  }
  // 综艺/自带「第X期/集/话」或「E01」前缀的标题直接展示
  if (/^(?:第\s*\d+\s*[期集话話]|E\d{1,3}\b)/i.test(raw)) {
    return raw;
  }
  return `E${String(tmdbEp.number).padStart(2, '0')} · ${raw}`;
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
  sortBucket: 0 | 1;
  sortOrder: number;
  title: string;
  /** 匹配到该 TMDB 分集的所有源站候选（按置信度降序，candidates[0] 为默认主源） */
  candidates: CanonicalEpisodeCandidate[];
  /** 当前线路的默认可播源；为 null 表示当前线路暂无该集资源，不可播放 */
  primary: CanonicalEpisodeCandidate | null;
}

export interface TmdbEpisodeGrouping {
  /** 是否启用「TMDB 为主、原站填充」模式（TV 且 TMDB 有分集数据时始终启用） */
  isTmdbCanonical: boolean;
  /** 完整的 TMDB 规范分集列表（全部正片 + 当季特别篇，严格按 TMDB 集序，无源项 primary=null） */
  items: CanonicalTmdbEpisode[];
  /** 当前线路实际可播放的 TMDB 分集子集（按 TMDB 集序） */
  playableItems: CanonicalTmdbEpisode[];
  regularCount: number;
  totalRegularCount: number;
  specialCount: number;
  totalSpecialCount: number;
  /** 原站分集索引 -> 所属 TMDB 分集 */
  byEpisodeIndex: Map<number, CanonicalTmdbEpisode>;
  /** 规范化 ref (如 "E3" / "S0E1") -> 所属 TMDB 分集 */
  byRef: Map<string, CanonicalTmdbEpisode>;
}

/**
 * 以 TMDB 分集为主轴，将原站线路的条目按匹配到的 TMDB ref 聚合填充：
 * - 完整保留 TMDB 正片与当季特别篇骨架（1 集 = 1 张卡片）；
 * - 有原站匹配的条目按置信度排序填入 `candidates`，`primary` 为默认播放源；
 * - 同一个 TMDB 分集的多条原站匹配项全部留在 `candidates`，供播放页在该集的线路切换中切换；
 * - 当前线路无匹配资源的 TMDB 分集保留在列表中且 `primary = null`（展示为暂无资源、不可播放）；
 * - 原站未匹配到任何 TMDB 分集的杂项条目不进入规范分集列表。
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

  const byOrder = shouldNumberByOrder(episodes.map(e => e.name));
  const candidatesByRef = new Map<string, CanonicalEpisodeCandidate[]>();

  episodes.forEach((ep, idx) => {
    const manualRef = episodeOverrides[ep.name];
    let rawRef: EpisodeRefString | null = null;
    let confidence = 0;
    let specificity = 0;
    let isManual = false;

    if (manualRef !== undefined) {
      rawRef = manualRef;
      confidence = 4;
      specificity = 100;
      isManual = true;
    } else {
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

    if (!rawRef) return;
    const normalizedRef = rawRef.toUpperCase();
    const tmdbEp = resolveEpisodeByRef(metadata, normalizedRef);
    if (!tmdbEp) return;

    const candidate: CanonicalEpisodeCandidate = {
      ep,
      idx,
      isManual,
      confidence,
      specificity,
    };

    const list = candidatesByRef.get(normalizedRef);
    if (list) {
      list.push(candidate);
    } else {
      candidatesByRef.set(normalizedRef, [candidate]);
    }
  });

  const items: CanonicalTmdbEpisode[] = [];
  const playableItems: CanonicalTmdbEpisode[] = [];
  const byEpisodeIndex = new Map<number, CanonicalTmdbEpisode>();
  const byRef = new Map<string, CanonicalTmdbEpisode>();
  let regularCount = 0;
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

  const pushCanonical = (tmdbEp: TMDBEpisode, isSpecial: boolean) => {
    const ref = isSpecial ? `S0E${tmdbEp.number}` : `E${tmdbEp.number}`;
    if (byRef.has(ref)) return;
    const candidates = [...(candidatesByRef.get(ref) ?? [])].sort((a, b) => {
      if (a.confidence !== b.confidence) return b.confidence - a.confidence;
      const compatDiff = scoreBrowserCompat(b.ep.name) - scoreBrowserCompat(a.ep.name);
      if (compatDiff !== 0) return compatDiff;
      if (a.specificity !== b.specificity) return b.specificity - a.specificity;
      return a.idx - b.idx;
    });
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
  for (const ep of [...metadata.specials].sort((a, b) => a.number - b.number)) {
    pushCanonical(ep, true);
  }

  return {
    isTmdbCanonical: true,
    items,
    playableItems,
    regularCount,
    totalRegularCount: metadata.episodes.length,
    specialCount,
    totalSpecialCount: metadata.specials.length,
    byEpisodeIndex,
    byRef,
  };
}
