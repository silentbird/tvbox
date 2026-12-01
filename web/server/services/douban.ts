import type { MovieItem } from '../types.js';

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
  const start = Math.max(0, (page - 1) * 24);
  const cacheKey = `${def.id}:${start}`;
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
    subjects?: Array<Record<string, unknown>>;
    data?: Array<Record<string, unknown>>;
  };
  const rawList = json.subjects ?? json.data ?? [];
  const items: MovieItem[] = rawList.map(item => {
    const rate = item.rate ? String(item.rate) : '';
    return {
      vod_id: String(item.id ?? ''),
      vod_name: String(item.title ?? ''),
      vod_pic: typeof item.cover === 'string' ? item.cover : undefined,
      vod_remarks: rate ? `豆瓣 ${rate}` : undefined,
      sourceKey: 'douban',
      sourceName: '豆瓣',
    };
  });

  cache.set(cacheKey, { items, expiresAt: Date.now() + CACHE_TTL_MS });
  return items;
}
