import type { TMDBEpisode, TMDBMediaType, VodMetadata } from './types';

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

export function matchEpisodeRef(
  episodeName: string,
  index: number,
  numberByOrder: boolean,
  metadata: VodMetadata | null,
): EpisodeRefString | null {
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
      if (hit) return hit.ref;
    }

    if (variety.airDate && candidates.length > 0) {
      // 当天只播了一集直接命中
      if (candidates.length === 1) return candidates[0].ref;
      // 如果文件带「加更/纯享/花絮/先导/彩蛋」等词，优先找当天对应的特别篇；否则如果当天只有 1 条正片，直接命正片
      const regular = candidates.filter(c => !c.isSpecial);
      const special = candidates.filter(c => c.isSpecial);
      if (!variety.isPart && regular.length === 1) {
        return regular[0].ref;
      }
      if (variety.isPart && special.length === 1) {
        return special[0].ref;
      }
    }
  }

  const num = (variety.isPart ? null : parsedNumber) ?? (numberByOrder ? index + 1 : null);
  if (num !== null && metadata.episodes.some(ep => ep.number === num)) {
    return `E${num}`;
  }
  return null;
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
