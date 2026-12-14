import fs from 'node:fs';
import path from 'node:path';
import type { DoubanFilterParams, DoubanSortBy, MovieItem } from '../types.js';
import { store } from './store.js';

export interface DoubanCategoryDef {
  id: string;
  name: string;
  apiUrl: string;
}

const DOUBAN_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CacheEntry {
  items: MovieItem[];
  expiresAt: number;
  staleUntil: number;
}

const cache = new Map<string, CacheEntry>();
const inFlight = new Map<string, Promise<MovieItem[]>>();
const CACHE_TTL_MS = 15 * 60 * 1000;
const STALE_TTL_MS = 24 * 3600 * 1000;
const MAX_CACHE_ENTRIES = 160;
let diskLoaded = false;
let saveTimer: NodeJS.Timeout | null = null;

function getDoubanDiskCacheFile(): string {
  return path.join(store.dataDir, 'douban-discover-cache.json');
}

function ensureDoubanDiskLoaded(): void {
  if (diskLoaded) return;
  diskLoaded = true;
  try {
    const file = getDoubanDiskCacheFile();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, CacheEntry>;
    const now = Date.now();
    for (const [k, v] of Object.entries(raw)) {
      if (!v || !Array.isArray(v.items) || v.items.length === 0) continue;
      if (typeof v.staleUntil === 'number' && v.staleUntil > now) {
        cache.set(k, v);
      }
    }
  } catch {
    // ignore corrupted cache
  }
}

function scheduleDoubanDiskSave(): void {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try {
      const now = Date.now();
      const persisted: Record<string, CacheEntry> = {};
      let count = 0;
      for (const [k, v] of cache.entries()) {
        if (!k.startsWith('cat:') || !k.endsWith(':0')) continue;
        if (v.staleUntil <= now) continue;
        persisted[k] = v;
        count += 1;
        if (count >= 16) break;
      }
      fs.mkdirSync(store.dataDir, { recursive: true });
      const file = getDoubanDiskCacheFile();
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(persisted), 'utf8');
      fs.renameSync(tmp, file);
    } catch {
      // ignore save error
    }
  }, 1500);
  saveTimer.unref();
}

function setDoubanCache(key: string, items: MovieItem[]): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  const now = Date.now();
  cache.set(key, { items, expiresAt: now + CACHE_TTL_MS, staleUntil: now + STALE_TTL_MS });
  if (key.startsWith('cat:') && key.endsWith(':0')) {
    scheduleDoubanDiskSave();
  }
}

function parseDoubanItems(rawList: Array<Record<string, unknown>>): MovieItem[] {
  return rawList.map(item => {
    const rate = item.rate ? String(item.rate) : '';
    const directors = Array.isArray(item.directors)
      ? item.directors.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    const casts = Array.isArray(item.casts)
      ? item.casts.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      : [];
    return {
      vod_id: String(item.id ?? ''),
      vod_name: String(item.title ?? ''),
      vod_pic: typeof item.cover === 'string' ? item.cover : undefined,
      vod_remarks: rate ? `豆瓣 ${rate}` : undefined,
      vod_director: directors.length > 0 ? directors.slice(0, 2).join(' / ') : undefined,
      vod_actor: casts.length > 0 ? casts.slice(0, 4).join(' / ') : undefined,
      sourceKey: 'douban',
      sourceName: '豆瓣',
    };
  });
}

async function fetchDoubanJson(url: URL): Promise<MovieItem[]> {
  const res = await fetch(url, {
    headers: {
      'User-Agent': DOUBAN_UA,
      Referer: 'https://movie.douban.com/',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`豆瓣接口请求失败 (HTTP ${res.status})`);
  }

  const json = (await res.json()) as {
    r?: number;
    msg?: string;
    subjects?: Array<Record<string, unknown>>;
    data?: Array<Record<string, unknown>>;
  };

  if (json.r === 1 || (typeof json.msg === 'string' && json.msg.trim().length > 0 && !json.data && !json.subjects)) {
    throw new Error('豆瓣接口触发频率限制，请稍后再试或切换至「TMDB 发现」');
  }

  const rawList = json.subjects ?? json.data ?? [];
  return parseDoubanItems(rawList);
}

export function getDoubanCategories(): DoubanCategoryDef[] {
  const year = new Date().getFullYear();
  return [
    {
      id: 'hot',
      name: '热门推荐',
      apiUrl: `https://movie.douban.com/j/new_search_subjects?sort=U&range=0,10&tags=&playable=1&start=0&year_range=${year - 1},${year}`,
    },
    {
      id: 'movie',
      name: '热门电影',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=movie&tag=%E7%83%AD%E9%97%A8&page_limit=20&page_start=0',
    },
    {
      id: 'tv',
      name: '热门剧集',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%83%AD%E9%97%A8&page_limit=20&page_start=0',
    },
    {
      id: 'top_movie',
      name: '豆瓣高分',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=movie&tag=%E8%B1%86%E7%93%A3%E9%AB%98%E5%88%86&page_limit=20&page_start=0',
    },
    {
      id: 'cn_tv',
      name: '国产剧',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=tv&tag=%E5%9B%BD%E4%BA%A7%E5%89%A7&page_limit=20&page_start=0',
    },
    {
      id: 'variety',
      name: '综艺节目',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%BB%BC%E8%89%BA&page_limit=20&page_start=0',
    },
  ];
}

export async function fetchDoubanCategory(categoryId: string, page = 1): Promise<MovieItem[]> {
  ensureDoubanDiskLoaded();
  const categories = getDoubanCategories();
  const def = categories.find(c => c.id === categoryId) ?? categories[0];
  const pageSize = 20;
  const start = Math.max(0, (page - 1) * pageSize);
  const cacheKey = `cat:${def.id}:${start}`;
  const now = Date.now();
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > now) {
    return hit.items;
  }

  const fetchFresh = () => {
    const existing = inFlight.get(cacheKey);
    if (existing) return existing;
    const url = new URL(def.apiUrl);
    if (url.searchParams.has('page_start')) {
      url.searchParams.set('page_start', String(start));
    } else if (url.searchParams.has('start')) {
      url.searchParams.set('start', String(start));
    }
    const work = fetchDoubanJson(url)
      .then(items => {
        setDoubanCache(cacheKey, items);
        return items;
      })
      .finally(() => {
        if (inFlight.get(cacheKey) === work) {
          inFlight.delete(cacheKey);
        }
      });
    inFlight.set(cacheKey, work);
    return work;
  };

  if (hit && hit.staleUntil > now) {
    void fetchFresh().catch(() => {});
    return hit.items;
  }

  return fetchFresh();
}

const ALLOWED_DOUBAN_SORTS: DoubanSortBy[] = ['U', 'T', 'S', 'R'];

interface RexxarRecommendItem {
  id?: string;
  type?: string;
  title?: string;
  year?: string;
  card_subtitle?: string;
  pic?: {
    normal?: string;
    large?: string;
  };
  rating?: {
    value?: number;
    count?: number;
  };
}

interface RexxarRecommendResponse {
  total?: number;
  items?: RexxarRecommendItem[];
}

function resolveRexxarYearTag(year?: string): string | null {
  const trimmed = (year ?? '').trim();
  if (!trimmed) return null;
  if (trimmed === 'recent') return '2020年代';
  if (/^\d{4}$/.test(trimmed)) return trimmed;
  const rangeMatch = trimmed.match(/^(\d{4})-(\d{4})$/);
  if (rangeMatch) {
    const startYear = Number.parseInt(rangeMatch[1], 10);
    const endYear = Number.parseInt(rangeMatch[2], 10);
    if (endYear <= 1989) return '更早';
    if (startYear === 1990) return '90年代';
    if (startYear === 2000) return '2000年代';
    if (startYear === 2010) return '2010年代';
    if (startYear >= 2020) return '2020年代';
  }
  return null;
}

function parseRexxarItem(item: RexxarRecommendItem): MovieItem {
  const rateVal =
    typeof item.rating?.value === 'number' && item.rating.value > 0
      ? item.rating.value.toFixed(1)
      : '';
  const parts = (item.card_subtitle ?? '')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean);
  const year = item.year?.trim() || (parts[0] && /^\d{4}$/.test(parts[0]) ? parts[0] : undefined);
  const area = parts.length >= 2 ? parts[1] : undefined;
  const director = parts.length >= 4 ? parts[3] : undefined;
  const actor = parts.length >= 5 ? parts[4] : undefined;

  return {
    vod_id: String(item.id ?? ''),
    vod_name: String(item.title ?? ''),
    vod_pic: item.pic?.normal || item.pic?.large || undefined,
    vod_remarks: rateVal ? `豆瓣 ${rateVal}` : undefined,
    vod_year: year,
    vod_area: area,
    vod_director: director,
    vod_actor: actor,
    sourceKey: 'douban',
    sourceName: '豆瓣',
  };
}

async function fetchRexxarRecommend(opts: {
  channel: 'movie' | 'tv';
  tags: string[];
  selectedCategories: Record<string, string>;
  minRating: number;
  sort: DoubanSortBy;
  start: number;
  count: number;
  recentOnly?: boolean;
}): Promise<{ items: MovieItem[]; total: number }> {
  const url = new URL(`https://m.douban.com/rexxar/api/v2/${opts.channel}/recommend`);
  url.searchParams.set('refresh', '0');
  url.searchParams.set('start', String(opts.start));
  // 豆瓣 rexxar 的 score_range 仅接受整数，小数分（如 7.5/8.5）向下取整请求后在本地精滤，多拉取一倍余量
  const hasFractionalRating = opts.minRating > 0 && !Number.isInteger(opts.minRating);
  const fetchCount = hasFractionalRating || opts.recentOnly ? Math.min(50, opts.count * 2) : opts.count;
  url.searchParams.set('count', String(fetchCount));
  url.searchParams.set('selected_categories', JSON.stringify(opts.selectedCategories));
  url.searchParams.set('uncollect', 'false');
  url.searchParams.set('score_range', `${Math.floor(opts.minRating)},10`);
  url.searchParams.set('tags', opts.tags.join(','));
  url.searchParams.set('sort', opts.sort);

  const res = await fetch(url, {
    headers: {
      'User-Agent': DOUBAN_UA,
      Referer: opts.channel === 'tv' ? 'https://movie.douban.com/tv/' : 'https://movie.douban.com/explore',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`豆瓣筛选接口请求失败 (HTTP ${res.status})`);
  }

  const text = await res.text();
  if (!text.trim().startsWith('{')) {
    throw new Error('豆瓣筛选接口返回异常，请稍后重试或切换至「TMDB 发现」');
  }
  const json = JSON.parse(text) as RexxarRecommendResponse;
  const currentYear = new Date().getFullYear();

  const filtered = (json.items ?? []).filter(item => {
    if (!item.id || (item.type !== 'movie' && item.type !== 'tv')) return false;
    if (opts.minRating > 0) {
      const val = typeof item.rating?.value === 'number' ? item.rating.value : 0;
      if (val < opts.minRating) return false;
    }
    if (opts.recentOnly && item.year) {
      const y = Number.parseInt(item.year, 10);
      if (Number.isFinite(y) && y < currentYear - 2) return false;
    }
    return true;
  });

  return {
    items: filtered.slice(0, opts.count).map(parseRexxarItem),
    total: typeof json.total === 'number' ? json.total : filtered.length,
  };
}

export async function fetchDoubanFilter(
  params: DoubanFilterParams,
): Promise<{ items: MovieItem[]; page: number; hasMore: boolean }> {
  const safePage = Math.max(1, Math.min(30, Math.floor(params.page || 1)));
  const pageSize = 20;
  const sort: DoubanSortBy = ALLOWED_DOUBAN_SORTS.includes(params.sortBy as DoubanSortBy)
    ? (params.sortBy as DoubanSortBy)
    : 'U';
  const minRating =
    typeof params.minRating === 'number' && Number.isFinite(params.minRating)
      ? Math.max(0, Math.min(9.9, params.minRating))
      : 0;
  const form = (params.form ?? '').trim();
  const region = (params.region ?? '').trim();
  const genres = Array.from(
    new Set((params.genres ?? []).map(g => g.trim()).filter(Boolean)),
  ).slice(0, 4);
  const rawYear = (params.year ?? '').trim();
  const yearTag = resolveRexxarYearTag(rawYear);
  const recentOnly = rawYear === 'recent';

  const cacheKey = `rexxar:${sort}|${minRating}|${form}|${genres.join(',')}|${region}|${rawYear}|${safePage}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return {
      items: hit.items,
      page: safePage,
      hasMore: hit.items.length >= pageSize,
    };
  }

  const baseTags = [...genres, region, ...(yearTag ? [yearTag] : [])].filter(Boolean);
  const baseCategories: Record<string, string> = {};
  if (region) baseCategories['地区'] = region;

  let items: MovieItem[] = [];
  let hasMore = false;

  if (!form) {
    // 形式=全部：并发查电影 + 剧集各取 10 条交错合并，凑齐每页 20 条
    const half = pageSize / 2;
    const start = (safePage - 1) * half;
    const [movieRes, tvRes] = await Promise.allSettled([
      fetchRexxarRecommend({
        channel: 'movie',
        tags: baseTags,
        selectedCategories: baseCategories,
        minRating,
        sort,
        start,
        count: half,
        recentOnly,
      }),
      fetchRexxarRecommend({
        channel: 'tv',
        tags: baseTags,
        selectedCategories: baseCategories,
        minRating,
        sort,
        start,
        count: half,
        recentOnly,
      }),
    ]);

    const movieItems = movieRes.status === 'fulfilled' ? movieRes.value.items : [];
    const tvItems = tvRes.status === 'fulfilled' ? tvRes.value.items : [];
    if (movieItems.length === 0 && tvItems.length === 0) {
      if (movieRes.status === 'rejected') throw movieRes.reason;
      if (tvRes.status === 'rejected') throw tvRes.reason;
    }

    const seen = new Set<string>();
    const maxLen = Math.max(movieItems.length, tvItems.length);
    for (let i = 0; i < maxLen; i++) {
      for (const candidate of [movieItems[i], tvItems[i]]) {
        if (!candidate || !candidate.vod_id || seen.has(candidate.vod_id)) continue;
        seen.add(candidate.vod_id);
        items.push(candidate);
      }
    }
    const movieTotal = movieRes.status === 'fulfilled' ? movieRes.value.total : 0;
    const tvTotal = tvRes.status === 'fulfilled' ? tvRes.value.total : 0;
    hasMore = start + half < movieTotal || start + half < tvTotal;
  } else {
    const start = (safePage - 1) * pageSize;
    const isTvChannel = form === '电视剧' || form === '综艺' || form === '动漫';
    const channel: 'movie' | 'tv' = isTvChannel ? 'tv' : 'movie';
    const categories = { ...baseCategories };
    const tags = [...baseTags];

    if (form === '电视剧') {
      categories['类型'] = '电视剧';
    } else if (form === '综艺') {
      categories['类型'] = '综艺';
      if (!tags.includes('综艺')) tags.unshift('综艺');
    } else if (form === '动漫') {
      if (!tags.includes('动画')) tags.unshift('动画');
    } else if (form === '纪录片' || form === '短片') {
      if (!tags.includes(form)) tags.unshift(form);
    }

    const res = await fetchRexxarRecommend({
      channel,
      tags,
      selectedCategories: categories,
      minRating,
      sort,
      start,
      count: pageSize,
      recentOnly,
    });
    items = res.items;
    hasMore = start + pageSize < res.total && items.length > 0;
  }

  setDoubanCache(cacheKey, items);
  return {
    items,
    page: safePage,
    hasMore,
  };
}

export interface DoubanPersonAlias {
  title: string;
  imdbId?: string;
  chineseAliases: string[];
  foreignNames: string[];
}

const personAliasCache = new Map<string, { items: DoubanPersonAlias[]; expiresAt: number }>();

function splitDoubanAliasList(raw?: string): string[] {
  if (!raw) return [];
  return raw
    .split('/')
    .map(part => part.replace(/[（(][^）)]*[）)]/g, '').trim())
    .filter(Boolean);
}

/**
 * 通过豆瓣影人检索解析中文译名/昵称（如「赵茹真」「寡姐」「卷福」）对应的 IMDb ID 与标准名，
 * 用于补充 TMDB 在中文别名/错译检索上的盲区。失败时静默返回空数组。
 */
export async function searchDoubanPersonAliases(query: string): Promise<DoubanPersonAlias[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const cacheKey = trimmed.toLowerCase();
  const hit = personAliasCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.items;
  }

  try {
    const url = new URL('https://m.douban.com/rexxar/api/v2/search/subjects');
    url.searchParams.set('q', trimmed);
    url.searchParams.set('type', 'person');
    url.searchParams.set('count', '5');

    const res = await fetch(url, {
      headers: {
        'User-Agent': DOUBAN_UA,
        Referer: 'https://m.douban.com/search/',
      },
      signal: AbortSignal.timeout(4_000),
    });
    if (!res.ok) return [];

    const text = await res.text();
    if (!text.trim().startsWith('{')) return [];

    const json = JSON.parse(text) as {
      subjects?: {
        items?: Array<{
          layout?: string;
          target?: {
            title?: string;
            extra?: {
              info?: Array<[string, string]>;
            };
          };
        }>;
      };
    };

    const items: DoubanPersonAlias[] = [];
    for (const entry of json.subjects?.items ?? []) {
      if (entry.layout !== 'person') continue;
      const target = entry.target;
      const title = target?.title?.trim();
      if (!title) continue;

      const infoMap = new Map<string, string>();
      for (const pair of target?.extra?.info ?? []) {
        if (Array.isArray(pair) && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
          infoMap.set(pair[0].trim(), pair[1].trim());
        }
      }

      const imdbMatch = infoMap.get('IMDb编号')?.match(/nm\d+/i);
      items.push({
        title,
        imdbId: imdbMatch ? imdbMatch[0].toLowerCase() : undefined,
        chineseAliases: splitDoubanAliasList(infoMap.get('更多中文名')),
        foreignNames: splitDoubanAliasList(infoMap.get('更多外文名')),
      });
      if (items.length >= 4) break;
    }

    if (personAliasCache.size >= 200) {
      const oldestKey = personAliasCache.keys().next().value;
      if (oldestKey) personAliasCache.delete(oldestKey);
    }
    personAliasCache.set(cacheKey, { items, expiresAt: Date.now() + 30 * 60 * 1000 });
    return items;
  } catch {
    return [];
  }
}
