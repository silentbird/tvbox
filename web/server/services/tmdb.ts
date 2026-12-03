import fs from 'node:fs';
import path from 'node:path';
import type {
  TMDBDiscoverSortBy,
  TMDBEpisode,
  TMDBEpisodeBrief,
  TMDBFilterParams,
  TMDBMediaType,
  TMDBPerson,
  TMDBSearchItem,
  TMDBSeason,
  VodMetadata,
} from '../types.js';
import { store } from './store.js';

const BUILT_IN_API_KEY = '18ecaade61d81dcfbcfd19966163bd7b';
const MATCHED_TTL_MS = 7 * 24 * 3600 * 1000;
const AIRING_TTL_MS = 6 * 3600 * 1000;
const UNMATCHED_TTL_MS = 24 * 3600 * 1000;

interface CacheEntry {
  metadata: VodMetadata | null;
  date: number;
}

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

function normalizeText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function isPlaceholderEpisodeName(name?: string): boolean {
  if (!name || !name.trim()) return true;
  return /^(第\s*\d+\s*[集話话]|Episode\s*\d+)$/i.test(name.trim());
}

function shiftDate(dateStr: string, days: number): string {
  const m = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateStr;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days));
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function parseOverride(value: string): { type: TMDBMediaType; id: number } | null {
  const parts = value.split(':');
  if (parts.length !== 2) return null;
  const type = parts[0] === 'movie' || parts[0] === 'tv' ? parts[0] : null;
  const id = Number.parseInt(parts[1], 10);
  if (!type || !Number.isFinite(id)) return null;
  return { type, id };
}

// MARK: - EpisodeMatcher (对应 iOS EpisodeMatcher.swift)

function cleanEpisodeName(name: string): string {
  return name
    .replace(/[\[【(（][^\]】)）]*[\]】)）]/g, ' ')
    .replace(/\.(mkv|mp4|avi|ts|flv|rmvb|mov|m4v|webm|iso)\s*$/i, '')
    .replace(/\b(4k|2160p|1080p|720p|hdr|sdr|dv|hevc|h265|h264|x265|x264|web-dl|remux|60fps|aac|dts)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function varietyKey(name: string): { airDate: string | null; title: string; isPart: boolean } {
  let title = cleanEpisodeName(name);
  let airDate: string | null = null;
  const dateMatch = title.match(/(20\d{2})[._-]?(0[1-9]|1[0-2])[._-]?(0[1-9]|[12]\d|3[01])(?!\d)/);
  if (dateMatch) {
    airDate = `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}`;
    title = title
      .replace(dateMatch[0], ' ')
      .replace(/^[\s._-]+|[\s._-]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }
  const isPart = /([上中下])(\s|$)|加更|彩蛋|先导|花絮|纯享|特辑|特别篇|超前|未播|衍生|陪看|抢先|vlog/i.test(title);
  return { airDate, title, isPart };
}

function extractEpisodeNumber(name: string): number | null {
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

export function matchEpisodeForSite(
  episodeName: string,
  index: number,
  numberByOrder: boolean,
  metadata: VodMetadata,
): TMDBEpisode | null {
  const parsedNumber = extractEpisodeNumber(episodeName);
  const variety = varietyKey(episodeName);

  if (variety.isPart || variety.airDate !== null || parsedNumber === null) {
    const all = [
      ...metadata.episodes.map(ep => ({ ep, isSpecial: false })),
      ...metadata.specials.map(ep => ({ ep, isSpecial: true })),
    ];
    const candidates = variety.airDate
      ? all.filter(x => x.ep.airDate === variety.airDate)
      : all;
    const key = normalizeVariety(variety.title);
    if (key) {
      const hit = candidates.find(({ ep }) => {
        const epKey = normalizeVariety(ep.name ?? '');
        return (
          epKey.length > 0 &&
          (epKey.includes(key) || (key.includes(epKey) && /\d/.test(epKey)))
        );
      });
      if (hit) return hit.ep;
    }
    if (variety.airDate && candidates.length > 0) {
      if (candidates.length === 1) return candidates[0].ep;
      const regular = candidates.filter(c => !c.isSpecial);
      const special = candidates.filter(c => c.isSpecial);
      if (!variety.isPart && regular.length === 1) return regular[0].ep;
      if (variety.isPart && special.length === 1) return special[0].ep;
    }
  }

  const num = (variety.isPart ? null : parsedNumber) ?? (numberByOrder ? index + 1 : null);
  if (num !== null) {
    return metadata.episodes.find(ep => ep.number === num) ?? null;
  }
  return null;
}

export function matchEpisodesBatch(
  episodeNames: string[],
  metadata: VodMetadata,
): Array<TMDBEpisode | null> {
  const numberByOrder = !episodeNames.some(n => /\d/.test(n));
  return episodeNames.map((name, idx) => matchEpisodeForSite(name, idx, numberByOrder, metadata));
}

// MARK: - TMDB Service

class TMDBService {
  private memoryCache = new Map<string, CacheEntry>();
  private discoverCache = new Map<
    string,
    {
      items: TMDBSearchItem[];
      page: number;
      totalPages: number;
      totalResults: number;
      expiresAt: number;
    }
  >();
  private readonly cacheDir: string;

  constructor() {
    this.cacheDir = path.join(store.dataDir, 'tmdb-cache');
  }

  getEffectiveSettings() {
    const s = store.getTmdbSettings();
    const proxy = s.proxy.replace(/\/+$/, '');
    return {
      enabled: s.enabled,
      hasCustomKey: Boolean(s.apiKey),
      apiKey: s.apiKey || BUILT_IN_API_KEY,
      proxy,
      language: s.language,
      apiBase: proxy || 'https://api.tmdb.org',
      imageBase: proxy || 'https://image.tmdb.org',
    };
  }

  isConfigured(): boolean {
    const s = this.getEffectiveSettings();
    return s.enabled && Boolean(s.apiKey);
  }

  cacheKey(siteKey: string, vodName: string): string {
    return `${siteKey}|${vodName}`;
  }

  private cacheFile(key: string): string {
    const encoded = Buffer.from(key, 'utf8')
      .toString('base64')
      .replaceAll('/', '_')
      .replaceAll('+', '-')
      .replaceAll('=', '');
    return path.join(this.cacheDir, `${encoded}.json`);
  }

  private readCache(key: string): CacheEntry | null {
    const mem = this.memoryCache.get(key);
    if (mem) return mem;
    const file = this.cacheFile(key);
    if (!fs.existsSync(file)) return null;
    try {
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as CacheEntry;
      this.memoryCache.set(key, parsed);
      return parsed;
    } catch {
      return null;
    }
  }

  private writeCache(key: string, entry: CacheEntry): void {
    this.memoryCache.set(key, entry);
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.cacheFile(key), JSON.stringify(entry), 'utf8');
    } catch {
      // ignore disk cache write failure
    }
  }

  private removeCache(key: string): void {
    this.memoryCache.delete(key);
    try {
      fs.unlinkSync(this.cacheFile(key));
    } catch {
      // ignore
    }
  }

  cachedCount(): number {
    try {
      if (!fs.existsSync(this.cacheDir)) return 0;
      return fs.readdirSync(this.cacheDir).filter(f => f.endsWith('.json')).length;
    } catch {
      return 0;
    }
  }

  clearCache(): void {
    this.memoryCache.clear();
    this.discoverCache.clear();
    try {
      fs.rmSync(this.cacheDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }

  private async getJson<T>(
    apiPath: string,
    query: Record<string, string> = {},
    languageOverride?: string,
  ): Promise<T> {
    const settings = this.getEffectiveSettings();
    if (!settings.apiKey) {
      throw new Error('未填写 TMDB API Key');
    }

    const url = new URL(`${settings.apiBase}/3${apiPath}`);
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v);
    }
    url.searchParams.set('language', languageOverride ?? settings.language);

    const isBearer = settings.apiKey.startsWith('eyJ');
    if (!isBearer) {
      url.searchParams.set('api_key', settings.apiKey);
    }

    const headers: Record<string, string> = { Accept: 'application/json' };
    if (isBearer) {
      headers.Authorization = `Bearer ${settings.apiKey}`;
    }

    const res = await fetch(url, {
      headers,
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 401) {
      throw new Error('TMDB API Key 无效');
    }
    if (!res.ok) {
      throw new Error(`TMDB 接口返回错误 (${res.status})`);
    }
    return (await res.json()) as T;
  }

  async testConnection(): Promise<{ ok: boolean; imageBase: string }> {
    await this.getJson('/configuration');
    return { ok: true, imageBase: this.getEffectiveSettings().imageBase };
  }

  private setDiscoverCache(
    key: string,
    value: { items: TMDBSearchItem[]; page: number; totalPages: number; totalResults: number },
  ): void {
    if (this.discoverCache.size >= 200) {
      const oldestKey = this.discoverCache.keys().next().value;
      if (oldestKey) this.discoverCache.delete(oldestKey);
    }
    this.discoverCache.set(key, {
      ...value,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });
  }

  private mapDiscoverResults(
    results: Array<{
      id: number;
      media_type?: string;
      title?: string;
      name?: string;
      original_title?: string;
      original_name?: string;
      release_date?: string;
      first_air_date?: string;
      poster_path?: string | null;
      backdrop_path?: string | null;
      overview?: string;
      vote_average?: number;
      vote_count?: number;
      genre_ids?: number[];
    }>,
    forcedType: TMDBMediaType | undefined,
    imageBase: string,
  ): TMDBSearchItem[] {
    const items: TMDBSearchItem[] = [];
    for (const item of results) {
      const mediaType: TMDBMediaType | null =
        forcedType ?? (item.media_type === 'movie' || item.media_type === 'tv' ? item.media_type : null);
      if (!mediaType) continue;
      const title = item.title || item.name;
      if (!title) continue;
      const date = item.release_date || item.first_air_date || '';
      items.push({
        tmdbID: item.id,
        mediaType,
        title,
        originalTitle: item.original_title || item.original_name || undefined,
        year: date.length >= 4 ? date.slice(0, 4) : undefined,
        posterPath: item.poster_path || undefined,
        backdropPath: item.backdrop_path || undefined,
        overview: item.overview || undefined,
        rating: item.vote_average && item.vote_average > 0 ? Number(item.vote_average.toFixed(1)) : undefined,
        voteCount: typeof item.vote_count === 'number' && item.vote_count > 0 ? item.vote_count : undefined,
        genreIds: Array.isArray(item.genre_ids) && item.genre_ids.length > 0 ? item.genre_ids : undefined,
        imageBase,
      });
    }
    return items;
  }

  async discover(
    category: 'trending' | 'movie_popular' | 'tv_popular' | 'movie_top' | 'tv_top',
    page = 1,
  ): Promise<{ items: TMDBSearchItem[]; page: number; totalPages: number; totalResults: number }> {
    const settings = this.getEffectiveSettings();
    const safePage = Math.max(1, Math.min(50, Math.floor(page)));
    const cacheKey = `${category}|${safePage}|${settings.language}`;
    const hit = this.discoverCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        items: hit.items.map(i => ({ ...i, imageBase: settings.imageBase })),
        page: hit.page,
        totalPages: hit.totalPages,
        totalResults: hit.totalResults,
      };
    }

    const endpointMap: Record<typeof category, { path: string; forcedType?: TMDBMediaType }> = {
      trending: { path: '/trending/all/week' },
      movie_popular: { path: '/movie/popular', forcedType: 'movie' },
      tv_popular: { path: '/tv/popular', forcedType: 'tv' },
      movie_top: { path: '/movie/top_rated', forcedType: 'movie' },
      tv_top: { path: '/tv/top_rated', forcedType: 'tv' },
    };
    const def = endpointMap[category] ?? endpointMap.trending;
    const res = await this.getJson<{
      page?: number;
      total_pages?: number;
      total_results?: number;
      results?: Array<{
        id: number;
        media_type?: string;
        title?: string;
        name?: string;
        original_title?: string;
        original_name?: string;
        release_date?: string;
        first_air_date?: string;
        poster_path?: string | null;
        backdrop_path?: string | null;
        overview?: string;
        vote_average?: number;
        vote_count?: number;
        genre_ids?: number[];
      }>;
    }>(def.path, { page: String(safePage) });

    const items = this.mapDiscoverResults(res.results ?? [], def.forcedType, settings.imageBase);
    const result = {
      items,
      page: res.page ?? safePage,
      totalPages: Math.min(50, res.total_pages ?? 1),
      totalResults: res.total_results ?? items.length,
    };
    this.setDiscoverCache(cacheKey, result);
    return result;
  }

  async filterDiscover(
    params: TMDBFilterParams,
  ): Promise<{ items: TMDBSearchItem[]; page: number; totalPages: number; totalResults: number }> {
    const settings = this.getEffectiveSettings();
    const mediaType: TMDBMediaType = params.mediaType === 'tv' ? 'tv' : 'movie';
    const safePage = Math.max(1, Math.min(50, Math.floor(params.page || 1)));
    const genres = Array.from(
      new Set((params.genres ?? []).filter(n => Number.isInteger(n) && n > 0)),
    ).sort((a, b) => a - b);
    const region = (params.region ?? '').trim().toUpperCase();
    const year = (params.year ?? '').trim();
    const minRating =
      typeof params.minRating === 'number' && Number.isFinite(params.minRating)
        ? Math.max(0, Math.min(9.9, params.minRating))
        : 0;
    const allowedSorts: TMDBDiscoverSortBy[] = [
      'popularity.desc',
      'vote_average.desc',
      'vote_count.desc',
      'release_date.desc',
    ];
    const sortBy: TMDBDiscoverSortBy = allowedSorts.includes(params.sortBy as TMDBDiscoverSortBy)
      ? (params.sortBy as TMDBDiscoverSortBy)
      : 'popularity.desc';
    const maxVotes =
      typeof params.maxVotes === 'number' && Number.isFinite(params.maxVotes) && params.maxVotes > 0
        ? Math.floor(params.maxVotes)
        : 0;

    const query: Record<string, string> = {
      page: String(safePage),
      include_adult: 'false',
      sort_by:
        sortBy === 'release_date.desc'
          ? mediaType === 'movie'
            ? 'primary_release_date.desc'
            : 'first_air_date.desc'
          : sortBy,
    };

    if (genres.length > 0) {
      query.with_genres = genres.join(',');
    }

    if (region === 'ZH') {
      query.with_original_language = 'zh';
    } else if (/^[A-Z]{2}$/.test(region)) {
      query.with_origin_country = region;
    }

    const now = new Date();
    const currentYear = now.getFullYear();
    const todayStr = `${currentYear}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const gteKey = mediaType === 'movie' ? 'primary_release_date.gte' : 'first_air_date.gte';
    const lteKey = mediaType === 'movie' ? 'primary_release_date.lte' : 'first_air_date.lte';

    if (year === 'recent') {
      query[gteKey] = `${currentYear - 1}-01-01`;
      query[lteKey] = todayStr;
    } else if (/^\d{4}$/.test(year)) {
      const y = Number(year);
      query[gteKey] = `${y}-01-01`;
      query[lteKey] = y >= currentYear ? todayStr : `${y}-12-31`;
    } else {
      const rangeMatch = year.match(/^(\d{4})-(\d{4})$/);
      if (rangeMatch) {
        const y1 = Number(rangeMatch[1]);
        const y2 = Number(rangeMatch[2]);
        query[gteKey] = `${y1}-01-01`;
        query[lteKey] = y2 >= currentYear ? todayStr : `${y2}-12-31`;
      }
    }

    if (sortBy === 'release_date.desc' && !query[lteKey]) {
      query[lteKey] = todayStr;
    }

    if (minRating > 0) {
      query['vote_average.gte'] = String(minRating);
    }

    const smallerPool =
      mediaType === 'tv' ||
      ['ZH', 'CN', 'HK', 'TW', 'TH', 'IN'].includes(region) ||
      genres.length >= 2;

    if (maxVotes > 0) {
      query['vote_count.lte'] = String(maxVotes);
      query['vote_count.gte'] = String(smallerPool ? 25 : 50);
    } else if (sortBy === 'vote_average.desc') {
      query['vote_count.gte'] = String(smallerPool ? 40 : 200);
    } else if (minRating >= 7.5) {
      query['vote_count.gte'] = String(smallerPool ? 25 : 80);
    } else if (minRating > 0) {
      query['vote_count.gte'] = String(smallerPool ? 15 : 30);
    } else if (sortBy === 'release_date.desc') {
      query['vote_count.gte'] = '5';
    }

    const cacheKey = `filter|${mediaType}|${settings.language}|${Object.entries(query)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('&')}`;
    const hit = this.discoverCache.get(cacheKey);
    if (hit && hit.expiresAt > Date.now()) {
      return {
        items: hit.items.map(i => ({ ...i, imageBase: settings.imageBase })),
        page: hit.page,
        totalPages: hit.totalPages,
        totalResults: hit.totalResults,
      };
    }

    const res = await this.getJson<{
      page?: number;
      total_pages?: number;
      total_results?: number;
      results?: Array<{
        id: number;
        title?: string;
        name?: string;
        original_title?: string;
        original_name?: string;
        release_date?: string;
        first_air_date?: string;
        poster_path?: string | null;
        backdrop_path?: string | null;
        overview?: string;
        vote_average?: number;
        vote_count?: number;
        genre_ids?: number[];
      }>;
    }>(mediaType === 'movie' ? '/discover/movie' : '/discover/tv', query);

    const items = this.mapDiscoverResults(res.results ?? [], mediaType, settings.imageBase);
    const result = {
      items,
      page: res.page ?? safePage,
      totalPages: Math.min(50, res.total_pages ?? 1),
      totalResults: res.total_results ?? items.length,
    };
    this.setDiscoverCache(cacheKey, result);
    return result;
  }

  async search(query: string): Promise<TMDBSearchItem[]> {
    const settings = this.getEffectiveSettings();
    const res = await this.getJson<{
      results?: Array<{
        id: number;
        media_type?: string;
        title?: string;
        name?: string;
        original_title?: string;
        original_name?: string;
        release_date?: string;
        first_air_date?: string;
        poster_path?: string | null;
        overview?: string;
      }>;
    }>('/search/multi', { query });

    const out: TMDBSearchItem[] = [];
    for (const item of res.results ?? []) {
      if (item.media_type !== 'movie' && item.media_type !== 'tv') continue;
      const title = item.title || item.name;
      if (!title) continue;
      const date = item.release_date || item.first_air_date || '';
      out.push({
        tmdbID: item.id,
        mediaType: item.media_type,
        title,
        originalTitle: item.original_title || item.original_name || undefined,
        year: date.length >= 4 ? date.slice(0, 4) : undefined,
        posterPath: item.poster_path || undefined,
        overview: item.overview || undefined,
        imageBase: settings.imageBase,
      });
    }
    return out;
  }

  private async matchAuto(
    query: string,
    year: string | undefined,
    preferTV: boolean,
  ): Promise<{ type: TMDBMediaType; id: number } | null> {
    if (!query) return null;
    const items = await this.search(query);
    const normalizedQuery = normalizeText(query);
    const targetYear = year ? Number.parseInt(year.slice(0, 4), 10) : NaN;

    let best: { score: number; item: TMDBSearchItem } | null = null;
    for (const item of items) {
      const names = [item.title, item.originalTitle]
        .filter((x): x is string => Boolean(x))
        .map(normalizeText);
      const isExact = names.includes(normalizedQuery);
      const isPartial = names.some(
        n => n.length > 0 && (n.includes(normalizedQuery) || normalizedQuery.includes(n)),
      );
      if (!isExact && !isPartial) continue;

      let score = isExact ? 4 : 1;
      let yearMatches = false;
      const itemYear = item.year ? Number.parseInt(item.year, 10) : NaN;
      if (Number.isFinite(targetYear) && Number.isFinite(itemYear)) {
        const diff = Math.abs(itemYear - targetYear);
        score += diff === 0 ? 3 : diff === 1 ? 1 : -3;
        yearMatches = diff <= 1;
      }
      if (!isExact && !yearMatches) continue;
      if ((item.mediaType === 'tv') === preferTV) score += 2;
      if (!best || score > best.score) {
        best = { score, item };
      }
    }
    return best ? { type: best.item.mediaType, id: best.item.tmdbID } : null;
  }

  private pickLogo(
    logos: Array<{ file_path: string; iso_639_1?: string | null }> | undefined,
    originalLanguage?: string,
  ): string | undefined {
    if (!logos || logos.length === 0) return undefined;
    const langPrefix = this.getEffectiveSettings().language.slice(0, 2);
    const order: Array<string | null | undefined> = [langPrefix, 'en', originalLanguage, null];
    for (const target of order) {
      const found = logos.find(l => (l.iso_639_1 ?? null) === (target ?? null));
      if (found) return found.file_path;
    }
    return logos[0]?.file_path;
  }

  private pickCertification(ratings: Array<[string | undefined, string | undefined]>): string | undefined {
    const valid = ratings.filter(([, r]) => Boolean(r && r.trim()));
    for (const region of ['CN', 'US', 'JP']) {
      const hit = valid.find(([iso]) => iso === region);
      if (hit?.[1]) return hit[1];
    }
    return valid[0]?.[1];
  }

  private makeEpisode(raw: {
    episode_number: number;
    name?: string;
    overview?: string;
    still_path?: string | null;
    runtime?: number | null;
    air_date?: string | null;
  }): TMDBEpisode {
    return {
      number: raw.episode_number,
      name: isPlaceholderEpisodeName(raw.name) ? undefined : raw.name,
      overview: raw.overview?.trim() ? raw.overview : undefined,
      stillPath: raw.still_path || undefined,
      runtime: raw.runtime && raw.runtime > 0 ? raw.runtime : undefined,
      airDate: raw.air_date || undefined,
    };
  }

  private makeEpisodeBrief(raw?: {
    season_number?: number;
    episode_number?: number;
    name?: string;
    overview?: string;
    air_date?: string | null;
    still_path?: string | null;
    runtime?: number | null;
    episode_type?: string | null;
  } | null): TMDBEpisodeBrief | undefined {
    if (
      !raw ||
      typeof raw.season_number !== 'number' ||
      typeof raw.episode_number !== 'number'
    ) {
      return undefined;
    }
    return {
      seasonNumber: raw.season_number,
      episodeNumber: raw.episode_number,
      name: isPlaceholderEpisodeName(raw.name) ? undefined : raw.name?.trim() || undefined,
      overview: raw.overview?.trim() ? raw.overview.trim() : undefined,
      airDate: raw.air_date || undefined,
      stillPath: raw.still_path || undefined,
      runtime: raw.runtime && raw.runtime > 0 ? raw.runtime : undefined,
      episodeType: raw.episode_type || undefined,
    };
  }

  private isCacheFresh(entry: CacheEntry): boolean {
    const age = Date.now() - entry.date;
    if (!entry.metadata) {
      return age < UNMATCHED_TTL_MS;
    }
    if (entry.metadata.mediaType === 'tv') {
      // 旧版缓存缺少 status 字段时触发一次刷新以补齐连载状态与下集预告
      if (entry.metadata.status === undefined) {
        return false;
      }
      const nextAirDate = entry.metadata.nextEpisodeToAir?.airDate;
      if (nextAirDate) {
        const now = new Date();
        const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
        if (nextAirDate < today) {
          return false;
        }
      }
      const isOngoing =
        entry.metadata.inProduction === true ||
        Boolean(entry.metadata.nextEpisodeToAir) ||
        entry.metadata.status === 'Returning Series' ||
        entry.metadata.status === 'In Production' ||
        entry.metadata.status === 'Planned';
      return age < (isOngoing ? AIRING_TTL_MS : MATCHED_TTL_MS);
    }
    return age < MATCHED_TTL_MS;
  }

  private async loadTV(id: number, season: number): Promise<VodMetadata> {
    const settings = this.getEffectiveSettings();
    const imageLanguages = `${settings.language.slice(0, 2)},en,ja,null`;

    const detail = await this.getJson<{
      name: string;
      original_name?: string;
      overview?: string;
      backdrop_path?: string | null;
      poster_path?: string | null;
      vote_average?: number;
      vote_count?: number;
      genres?: Array<{ id?: number; name: string }>;
      first_air_date?: string;
      episode_run_time?: number[];
      number_of_episodes?: number;
      number_of_seasons?: number;
      status?: string;
      in_production?: boolean;
      last_episode_to_air?: {
        season_number?: number;
        episode_number?: number;
        name?: string;
        overview?: string;
        air_date?: string | null;
        still_path?: string | null;
        runtime?: number | null;
        episode_type?: string | null;
      } | null;
      next_episode_to_air?: {
        season_number?: number;
        episode_number?: number;
        name?: string;
        overview?: string;
        air_date?: string | null;
        still_path?: string | null;
        runtime?: number | null;
        episode_type?: string | null;
      } | null;
      networks?: Array<{ name?: string }>;
      original_language?: string;
      external_ids?: {
        imdb_id?: string | null;
      };
      seasons?: Array<{
        season_number: number;
        name?: string;
        episode_count?: number;
        air_date?: string;
      }>;
      aggregate_credits?: {
        cast?: Array<{
          name: string;
          profile_path?: string | null;
          roles?: Array<{ character?: string }>;
        }>;
        crew?: Array<{
          name: string;
          profile_path?: string | null;
          jobs?: Array<{ job?: string }>;
        }>;
      };
      content_ratings?: {
        results?: Array<{ iso_3166_1?: string; rating?: string }>;
      };
      images?: {
        logos?: Array<{ file_path: string; iso_639_1?: string | null }>;
      };
    }>(`/tv/${id}`, {
      append_to_response: 'aggregate_credits,content_ratings,images,external_ids',
      include_image_language: imageLanguages,
    });

    type RawEp = {
      episode_number: number;
      name?: string;
      overview?: string;
      still_path?: string | null;
      runtime?: number | null;
      air_date?: string | null;
    };

    let episodes: TMDBEpisode[] = [];
    let episodeCount = detail.number_of_episodes;

    const allSeasons = detail.seasons ?? [];
    if (allSeasons.some(s => s.season_number === season)) {
      const seasonDetail = await this.getJson<{ episodes?: RawEp[] }>(`/tv/${id}/season/${season}`);
      let rawEpisodes = seasonDetail.episodes ?? [];

      const origLang = detail.original_language || '';
      if (
        origLang &&
        !settings.language.startsWith(origLang) &&
        rawEpisodes.some(ep => !ep.overview || isPlaceholderEpisodeName(ep.name))
      ) {
        try {
          const origSeason = await this.getJson<{ episodes?: RawEp[] }>(
            `/tv/${id}/season/${season}`,
            {},
            origLang,
          );
          const fallbackMap = new Map<number, RawEp>();
          for (const ep of origSeason.episodes ?? []) {
            if (!fallbackMap.has(ep.episode_number)) fallbackMap.set(ep.episode_number, ep);
          }
          rawEpisodes = rawEpisodes.map(ep => {
            const other = fallbackMap.get(ep.episode_number);
            if (!other) return ep;
            return {
              ...ep,
              overview: ep.overview || other.overview,
              name:
                isPlaceholderEpisodeName(ep.name) && !isPlaceholderEpisodeName(other.name)
                  ? other.name
                  : ep.name,
            };
          });
        } catch {
          // ignore fallback error
        }
      }

      episodes = rawEpisodes.map(ep => this.makeEpisode(ep));
      episodeCount = rawEpisodes.length;
    }

    let specials: TMDBEpisode[] = [];
    if (season !== 0 && allSeasons.some(s => s.season_number === 0)) {
      const start = allSeasons.find(s => s.season_number === season)?.air_date;
      if (start) {
        try {
          const specialSeason = await this.getJson<{ episodes?: RawEp[] }>(`/tv/${id}/season/0`);
          const from = shiftDate(start, -30);
          const nextDates = allSeasons
            .filter(s => s.season_number > season && s.air_date)
            .map(s => s.air_date!)
            .sort();
          const end = nextDates[0];
          specials = (specialSeason.episodes ?? [])
            .filter(ep => {
              if (!ep.air_date) return false;
              return ep.air_date >= from && (!end || ep.air_date < end);
            })
            .map(ep => this.makeEpisode(ep));
        } catch {
          // ignore specials error
        }
      }
    }

    const directors: TMDBPerson[] = (detail.aggregate_credits?.crew ?? [])
      .filter(c => c.jobs?.some(j => j.job === 'Director' || j.job === 'Series Director'))
      .slice(0, 2)
      .map(c => ({
        name: c.name,
        profilePath: c.profile_path || undefined,
        isDirector: true,
      }));

    const actors: TMDBPerson[] = (detail.aggregate_credits?.cast ?? []).slice(0, 20).map(c => ({
      name: c.name,
      character: c.roles?.[0]?.character || undefined,
      profilePath: c.profile_path || undefined,
      isDirector: false,
    }));

    const seasons: TMDBSeason[] = allSeasons
      .filter(s => s.season_number > 0)
      .map(s => ({
        number: s.season_number,
        name: s.name || undefined,
        episodeCount: s.episode_count,
        airDate: s.air_date || undefined,
      }));

    const ratings: Array<[string | undefined, string | undefined]> = (
      detail.content_ratings?.results ?? []
    ).map(r => [r.iso_3166_1, r.rating]);

    return {
      tmdbID: id,
      mediaType: 'tv',
      title: detail.name,
      originalTitle: detail.original_name || undefined,
      overview: detail.overview?.trim() ? detail.overview : undefined,
      backdropPath: detail.backdrop_path || undefined,
      posterPath: detail.poster_path || undefined,
      logoPath: this.pickLogo(detail.images?.logos, detail.original_language),
      rating: detail.vote_average && detail.vote_average > 0 ? detail.vote_average : undefined,
      voteCount: detail.vote_count && detail.vote_count > 0 ? detail.vote_count : undefined,
      imdbId: detail.external_ids?.imdb_id || undefined,
      originalLanguage: detail.original_language || undefined,
      certification: this.pickCertification(ratings),
      genres: (detail.genres ?? []).map(g => g.name),
      genreIds: (detail.genres ?? [])
        .map(g => g.id)
        .filter((id): id is number => typeof id === 'number' && Number.isFinite(id)),
      releaseDate: seasons.find(s => s.number === season)?.airDate || detail.first_air_date || undefined,
      runtime: detail.episode_run_time?.[0] ?? episodes[0]?.runtime,
      episodeCount,
      status: detail.status || undefined,
      inProduction: typeof detail.in_production === 'boolean' ? detail.in_production : undefined,
      numberOfSeasons:
        typeof detail.number_of_seasons === 'number' && detail.number_of_seasons > 0
          ? detail.number_of_seasons
          : seasons.length || undefined,
      numberOfEpisodes:
        typeof detail.number_of_episodes === 'number' && detail.number_of_episodes > 0
          ? detail.number_of_episodes
          : undefined,
      lastEpisodeToAir: this.makeEpisodeBrief(detail.last_episode_to_air),
      nextEpisodeToAir: this.makeEpisodeBrief(detail.next_episode_to_air),
      networks: (detail.networks ?? [])
        .map(n => n.name?.trim())
        .filter((n): n is string => Boolean(n)),
      episodes,
      specials,
      cast: [...directors, ...actors],
      seasons,
      season,
      imageBase: settings.imageBase,
    };
  }

  private async loadMovie(id: number): Promise<VodMetadata> {
    const settings = this.getEffectiveSettings();
    const imageLanguages = `${settings.language.slice(0, 2)},en,ja,null`;

    const detail = await this.getJson<{
      title: string;
      original_title?: string;
      overview?: string;
      backdrop_path?: string | null;
      poster_path?: string | null;
      vote_average?: number;
      vote_count?: number;
      imdb_id?: string | null;
      genres?: Array<{ id?: number; name: string }>;
      release_date?: string;
      runtime?: number;
      original_language?: string;
      external_ids?: {
        imdb_id?: string | null;
      };
      credits?: {
        cast?: Array<{ name: string; character?: string; profile_path?: string | null }>;
        crew?: Array<{ name: string; job?: string; profile_path?: string | null }>;
      };
      release_dates?: {
        results?: Array<{
          iso_3166_1?: string;
          release_dates?: Array<{ certification?: string }>;
        }>;
      };
      images?: {
        logos?: Array<{ file_path: string; iso_639_1?: string | null }>;
      };
    }>(`/movie/${id}`, {
      append_to_response: 'credits,release_dates,images,external_ids',
      include_image_language: imageLanguages,
    });

    const directors: TMDBPerson[] = (detail.credits?.crew ?? [])
      .filter(c => c.job === 'Director')
      .slice(0, 2)
      .map(c => ({
        name: c.name,
        profilePath: c.profile_path || undefined,
        isDirector: true,
      }));

    const actors: TMDBPerson[] = (detail.credits?.cast ?? []).slice(0, 20).map(c => ({
      name: c.name,
      character: c.character || undefined,
      profilePath: c.profile_path || undefined,
      isDirector: false,
    }));

    const ratings: Array<[string | undefined, string | undefined]> = (
      detail.release_dates?.results ?? []
    ).map(r => [r.iso_3166_1, r.release_dates?.find(x => x.certification?.trim())?.certification]);

    return {
      tmdbID: id,
      mediaType: 'movie',
      title: detail.title,
      originalTitle: detail.original_title || undefined,
      overview: detail.overview?.trim() ? detail.overview : undefined,
      backdropPath: detail.backdrop_path || undefined,
      posterPath: detail.poster_path || undefined,
      logoPath: this.pickLogo(detail.images?.logos, detail.original_language),
      rating: detail.vote_average && detail.vote_average > 0 ? detail.vote_average : undefined,
      voteCount: detail.vote_count && detail.vote_count > 0 ? detail.vote_count : undefined,
      imdbId: detail.external_ids?.imdb_id || detail.imdb_id || undefined,
      originalLanguage: detail.original_language || undefined,
      certification: this.pickCertification(ratings),
      genres: (detail.genres ?? []).map(g => g.name),
      genreIds: (detail.genres ?? [])
        .map(g => g.id)
        .filter((id): id is number => typeof id === 'number' && Number.isFinite(id)),
      releaseDate: detail.release_date || undefined,
      runtime: detail.runtime && detail.runtime > 0 ? detail.runtime : undefined,
      episodes: [],
      specials: [],
      cast: [...directors, ...actors],
      seasons: [],
      imageBase: settings.imageBase,
    };
  }

  async getExternalImdbId(type: TMDBMediaType, id: number): Promise<string | undefined> {
    if (!this.isConfigured()) return undefined;
    try {
      const res = await this.getJson<{ imdb_id?: string | null }>(`/${type}/${id}/external_ids`);
      return res.imdb_id || undefined;
    } catch {
      return undefined;
    }
  }

  async loadById(type: TMDBMediaType, id: number, season = 1): Promise<VodMetadata | null> {
    if (!this.isConfigured()) return null;
    const key = `tmdb|${type}:${id}|${type === 'tv' ? season : 0}|${this.getEffectiveSettings().language}`;
    const cached = this.readCache(key);
    if (cached?.metadata && this.isCacheFresh(cached)) {
      return { ...cached.metadata, imageBase: this.getEffectiveSettings().imageBase };
    }
    try {
      const metadata = type === 'tv' ? await this.loadTV(id, season) : await this.loadMovie(id);
      this.writeCache(key, { metadata, date: Date.now() });
      return metadata;
    } catch {
      return cached?.metadata ?? null;
    }
  }

  async metadataForSite(input: {
    siteKey: string;
    vodName: string;
    year?: string;
    episodeCount: number;
    seasonOverride?: number;
  }): Promise<VodMetadata | null> {
    if (!this.isConfigured()) return null;

    const baseKey = this.cacheKey(input.siteKey, input.vodName);
    const cacheKeyWithSeason =
      input.seasonOverride != null
        ? `${baseKey}|S${input.seasonOverride}|${this.getEffectiveSettings().language}`
        : `${baseKey}|${this.getEffectiveSettings().language}`;

    const cached = this.readCache(cacheKeyWithSeason);
    if (cached && this.isCacheFresh(cached)) {
      return cached.metadata
        ? { ...cached.metadata, imageBase: this.getEffectiveSettings().imageBase }
        : null;
    }

    const parsed = parseTitle(input.vodName);
    const override = store.getTmdbSettings().overrides[baseKey];

    try {
      let target: { type: TMDBMediaType; id: number } | null = null;
      if (override === 'none') {
        target = null;
      } else if (override) {
        target = parseOverride(override);
      } else {
        target = await this.matchAuto(
          parsed.query,
          input.year,
          input.episodeCount > 1 || parsed.season !== null,
        );
      }

      let metadata: VodMetadata | null = null;
      if (target) {
        const season = input.seasonOverride ?? parsed.season ?? 1;
        metadata = target.type === 'tv' ? await this.loadTV(target.id, season) : await this.loadMovie(target.id);
      }

      this.writeCache(cacheKeyWithSeason, { metadata, date: Date.now() });
      return metadata;
    } catch (err) {
      console.warn(`[tmdb] 刮削失败 (${input.vodName}):`, err);
      return cached?.metadata ?? null;
    }
  }

  setOverride(siteKey: string, vodName: string, type: TMDBMediaType | null, id: number | null): void {
    const baseKey = this.cacheKey(siteKey, vodName);
    const value = type && id ? `${type}:${id}` : 'none';
    store.setTmdbOverride(baseKey, value);
    // 清除当前语言下的缓存
    for (const lang of ['zh-CN', 'zh-TW', 'en-US']) {
      this.removeCache(`${baseKey}|${lang}`);
    }
  }
}

export const tmdbService = new TMDBService();
