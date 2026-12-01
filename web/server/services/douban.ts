import type { DoubanFilterParams, DoubanSortBy, MovieItem } from '../types.js';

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
}

const cache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 15 * 60 * 1000;
const MAX_CACHE_ENTRIES = 160;

function setDoubanCache(key: string, items: MovieItem[]): void {
  if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, { items, expiresAt: Date.now() + CACHE_TTL_MS });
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
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=movie&tag=%E7%83%AD%E9%97%A8&page_limit=24&page_start=0',
    },
    {
      id: 'tv',
      name: '热门剧集',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%83%AD%E9%97%A8&page_limit=24&page_start=0',
    },
    {
      id: 'top_movie',
      name: '豆瓣高分',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=movie&tag=%E8%B1%86%E7%93%A3%E9%AB%98%E5%88%86&page_limit=24&page_start=0',
    },
    {
      id: 'cn_tv',
      name: '国产剧',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=tv&tag=%E5%9B%BD%E4%BA%A7%E5%89%A7&page_limit=24&page_start=0',
    },
    {
      id: 'variety',
      name: '综艺节目',
      apiUrl: 'https://movie.douban.com/j/search_subjects?type=tv&tag=%E7%BB%BC%E8%89%BA&page_limit=24&page_start=0',
    },
  ];
}

export async function fetchDoubanCategory(categoryId: string, page = 1): Promise<MovieItem[]> {
  const categories = getDoubanCategories();
  const def = categories.find(c => c.id === categoryId) ?? categories[0];
  const isNewSearch = def.apiUrl.includes('new_search_subjects');
  const pageSize = isNewSearch ? 20 : 24;
  const start = Math.max(0, (page - 1) * pageSize);
  const cacheKey = `cat:${def.id}:${start}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.items;
  }

  const url = new URL(def.apiUrl);
  if (url.searchParams.has('page_start')) {
    url.searchParams.set('page_start', String(start));
  } else if (url.searchParams.has('start')) {
    url.searchParams.set('start', String(start));
  }

  const items = await fetchDoubanJson(url);
  setDoubanCache(cacheKey, items);
  return items;
}

const ALLOWED_DOUBAN_SORTS: DoubanSortBy[] = ['U', 'T', 'S', 'R'];

function resolveDoubanYearRange(year?: string): string | null {
  const trimmed = (year ?? '').trim();
  if (!trimmed) return null;
  const currentYear = new Date().getFullYear();
  if (trimmed === 'recent') {
    return `${currentYear - 1},${currentYear}`;
  }
  if (/^\d{4}$/.test(trimmed)) {
    return `${trimmed},${trimmed}`;
  }
  const rangeMatch = trimmed.match(/^(\d{4})-(\d{4})$/);
  if (rangeMatch) {
    return `${rangeMatch[1]},${rangeMatch[2]}`;
  }
  return null;
}

export async function fetchDoubanFilter(
  params: DoubanFilterParams,
): Promise<{ items: MovieItem[]; page: number; hasMore: boolean }> {
  const safePage = Math.max(1, Math.min(30, Math.floor(params.page || 1)));
  const start = (safePage - 1) * 20;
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
  const yearRange = resolveDoubanYearRange(params.year);

  const tags = [form, ...genres, region].filter(Boolean).join(',');
  const range = `${minRating},10`;

  const cacheKey = `filter:${sort}|${range}|${tags}|${yearRange ?? ''}|${start}`;
  const hit = cache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return {
      items: hit.items,
      page: safePage,
      hasMore: hit.items.length >= 20,
    };
  }

  const url = new URL('https://movie.douban.com/j/new_search_subjects');
  url.searchParams.set('sort', sort);
  url.searchParams.set('range', range);
  url.searchParams.set('tags', tags);
  url.searchParams.set('start', String(start));
  if (yearRange) {
    url.searchParams.set('year_range', yearRange);
  }

  const items = await fetchDoubanJson(url);
  setDoubanCache(cacheKey, items);
  return {
    items,
    page: safePage,
    hasMore: items.length >= 20,
  };
}
