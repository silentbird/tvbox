import type {
  DoubanFilterParams,
  DoubanSortBy,
  TMDBDiscoverSortBy,
  TMDBFilterParams,
  TMDBMediaType,
} from './types';

export interface FilterOption<T extends string | number = string> {
  value: T;
  label: string;
}

export interface TMDBFilterState {
  mediaType: TMDBMediaType;
  genres: number[];
  region: string;
  year: string;
  minRating: number;
  sortBy: TMDBDiscoverSortBy;
  maxVotes: number;
}

export interface DoubanFilterState {
  form: string;
  genres: string[];
  region: string;
  year: string;
  minRating: number;
  sortBy: DoubanSortBy;
}

export const DEFAULT_TMDB_FILTER: TMDBFilterState = {
  mediaType: 'movie',
  genres: [],
  region: '',
  year: '',
  minRating: 0,
  sortBy: 'popularity.desc',
  maxVotes: 0,
};

export const DEFAULT_DOUBAN_FILTER: DoubanFilterState = {
  form: '',
  genres: [],
  region: '',
  year: '',
  minRating: 0,
  sortBy: 'U',
};

export const TMDB_MOVIE_GENRES: Array<FilterOption<number>> = [
  { value: 18, label: '剧情' },
  { value: 35, label: '喜剧' },
  { value: 28, label: '动作' },
  { value: 878, label: '科幻' },
  { value: 9648, label: '悬疑' },
  { value: 53, label: '惊悚' },
  { value: 80, label: '犯罪' },
  { value: 10749, label: '爱情' },
  { value: 16, label: '动画' },
  { value: 14, label: '奇幻' },
  { value: 12, label: '冒险' },
  { value: 27, label: '恐怖' },
  { value: 10752, label: '战争' },
  { value: 36, label: '历史' },
  { value: 99, label: '纪录' },
  { value: 10751, label: '家庭' },
  { value: 10402, label: '音乐' },
];

export const TMDB_TV_GENRES: Array<FilterOption<number>> = [
  { value: 18, label: '剧情' },
  { value: 35, label: '喜剧' },
  { value: 10759, label: '动作冒险' },
  { value: 10765, label: '科幻奇幻' },
  { value: 9648, label: '悬疑' },
  { value: 80, label: '犯罪' },
  { value: 16, label: '动画' },
  { value: 99, label: '纪录' },
  { value: 10751, label: '家庭' },
  { value: 10764, label: '真人秀' },
  { value: 10768, label: '战争政治' },
  { value: 10767, label: '脱口秀' },
  { value: 10762, label: '儿童' },
];

const TMDB_GENRE_LABEL_MAP = new Map<number, string>([
  ...TMDB_MOVIE_GENRES.map(g => [g.value, g.label] as const),
  ...TMDB_TV_GENRES.map(g => [g.value, g.label] as const),
  [37, '西部'],
  [10770, '电视电影'],
]);

export function getTmdbGenreLabel(id: number): string | undefined {
  return TMDB_GENRE_LABEL_MAP.get(id);
}

/** 切换电影/剧集时尽量把等价题材自动映射过去 */
export function remapTmdbGenres(genres: number[], targetType: TMDBMediaType): number[] {
  const validSet = new Set(
    (targetType === 'movie' ? TMDB_MOVIE_GENRES : TMDB_TV_GENRES).map(g => g.value),
  );
  const mapped: number[] = [];
  for (const id of genres) {
    if (validSet.has(id)) {
      mapped.push(id);
      continue;
    }
    if (targetType === 'tv') {
      if (id === 28 || id === 12) mapped.push(10759);
      else if (id === 878 || id === 14) mapped.push(10765);
      else if (id === 10752) mapped.push(10768);
    } else {
      if (id === 10759) mapped.push(28);
      else if (id === 10765) mapped.push(878);
      else if (id === 10768) mapped.push(10752);
    }
  }
  return Array.from(new Set(mapped));
}

export const TMDB_REGIONS: Array<FilterOption<string>> = [
  { value: '', label: '全部地区' },
  { value: 'ZH', label: '华语' },
  { value: 'CN', label: '中国大陆' },
  { value: 'HK', label: '中国香港' },
  { value: 'TW', label: '中国台湾' },
  { value: 'US', label: '美国' },
  { value: 'JP', label: '日本' },
  { value: 'KR', label: '韩国' },
  { value: 'GB', label: '英国' },
  { value: 'FR', label: '法国' },
  { value: 'DE', label: '德国' },
  { value: 'TH', label: '泰国' },
  { value: 'IN', label: '印度' },
];

export function buildYearOptions(): Array<FilterOption<string>> {
  const y = new Date().getFullYear();
  return [
    { value: '', label: '全部年代' },
    { value: 'recent', label: '近两年' },
    { value: String(y), label: String(y) },
    { value: String(y - 1), label: String(y - 1) },
    { value: String(y - 2), label: String(y - 2) },
    { value: String(y - 3), label: String(y - 3) },
    { value: String(y - 4), label: String(y - 4) },
    { value: `2020-${y - 5 > 2020 ? y - 5 : 2021}`, label: '2020年代初' },
    { value: '2010-2019', label: '2010年代' },
    { value: '2000-2009', label: '2000年代' },
    { value: '1990-1999', label: '90年代' },
    { value: '1900-1989', label: '更早经典' },
  ];
}

export const RATING_OPTIONS: Array<FilterOption<number>> = [
  { value: 0, label: '不限' },
  { value: 6, label: '6分+' },
  { value: 7, label: '7分+' },
  { value: 7.5, label: '7.5分+' },
  { value: 8, label: '8分+' },
  { value: 8.5, label: '8.5分+' },
];

export const TMDB_SORT_OPTIONS: Array<FilterOption<TMDBDiscoverSortBy>> = [
  { value: 'popularity.desc', label: '热门优先' },
  { value: 'vote_average.desc', label: '评分最高' },
  { value: 'vote_count.desc', label: '口碑最多' },
  { value: 'release_date.desc', label: '最新上映' },
];

export interface TMDBFilterPreset {
  id: string;
  label: string;
  hint: string;
  state: TMDBFilterState;
}

export const TMDB_PRESETS: TMDBFilterPreset[] = [
  {
    id: 'top_must_watch',
    label: '高分必看',
    hint: '8分+ 口碑电影',
    state: {
      mediaType: 'movie',
      genres: [],
      region: '',
      year: '',
      minRating: 8,
      sortBy: 'vote_count.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'mind_bending',
    label: '烧脑悬疑',
    hint: '悬疑 + 惊悚',
    state: {
      mediaType: 'movie',
      genres: [9648, 53],
      region: '',
      year: '',
      minRating: 7,
      sortBy: 'popularity.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'scifi_epic',
    label: '科幻大片',
    hint: '高分科幻电影',
    state: {
      mediaType: 'movie',
      genres: [878],
      region: '',
      year: '',
      minRating: 7,
      sortBy: 'vote_count.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'easy_comedy',
    label: '下饭喜剧',
    hint: '轻松高分喜剧',
    state: {
      mediaType: 'movie',
      genres: [35],
      region: '',
      year: '',
      minRating: 7,
      sortBy: 'popularity.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'recent_hits',
    label: '近期新片',
    hint: '近两年 7分+ 新片',
    state: {
      mediaType: 'movie',
      genres: [],
      region: '',
      year: 'recent',
      minRating: 7,
      sortBy: 'release_date.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'chinese_gems',
    label: '华语佳作',
    hint: '高口碑华语片',
    state: {
      mediaType: 'movie',
      genres: [],
      region: 'ZH',
      year: '',
      minRating: 7.5,
      sortBy: 'vote_count.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'us_series',
    label: '高分美剧',
    hint: '8分+ 口碑美剧',
    state: {
      mediaType: 'tv',
      genres: [],
      region: 'US',
      year: '',
      minRating: 8,
      sortBy: 'vote_count.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'kr_drama',
    label: '精选韩剧',
    hint: '热门高分韩剧',
    state: {
      mediaType: 'tv',
      genres: [],
      region: 'KR',
      year: '',
      minRating: 7.5,
      sortBy: 'popularity.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'jp_anime',
    label: '高分日漫',
    hint: '8分+ 日本动画',
    state: {
      mediaType: 'tv',
      genres: [16],
      region: 'JP',
      year: '',
      minRating: 8,
      sortBy: 'vote_average.desc',
      maxVotes: 0,
    },
  },
  {
    id: 'hidden_gems',
    label: '冷门佳作',
    hint: '小众高分宝藏片',
    state: {
      mediaType: 'movie',
      genres: [],
      region: '',
      year: '',
      minRating: 7.5,
      sortBy: 'vote_average.desc',
      maxVotes: 800,
    },
  },
];

// ===== Douban =====

export const DOUBAN_FORMS: Array<FilterOption<string>> = [
  { value: '', label: '全部' },
  { value: '电影', label: '电影' },
  { value: '电视剧', label: '电视剧' },
  { value: '动漫', label: '动漫' },
  { value: '综艺', label: '综艺' },
  { value: '纪录片', label: '纪录片' },
  { value: '短片', label: '短片' },
];

export const DOUBAN_GENRES: Array<FilterOption<string>> = [
  { value: '剧情', label: '剧情' },
  { value: '喜剧', label: '喜剧' },
  { value: '动作', label: '动作' },
  { value: '爱情', label: '爱情' },
  { value: '科幻', label: '科幻' },
  { value: '动画', label: '动画' },
  { value: '悬疑', label: '悬疑' },
  { value: '惊悚', label: '惊悚' },
  { value: '恐怖', label: '恐怖' },
  { value: '犯罪', label: '犯罪' },
  { value: '奇幻', label: '奇幻' },
  { value: '冒险', label: '冒险' },
  { value: '家庭', label: '家庭' },
  { value: '战争', label: '战争' },
  { value: '历史', label: '历史' },
  { value: '古装', label: '古装' },
  { value: '武侠', label: '武侠' },
  { value: '治愈', label: '治愈' },
];

export const DOUBAN_REGIONS: Array<FilterOption<string>> = [
  { value: '', label: '全部地区' },
  { value: '中国大陆', label: '中国大陆' },
  { value: '中国香港', label: '中国香港' },
  { value: '中国台湾', label: '中国台湾' },
  { value: '美国', label: '美国' },
  { value: '日本', label: '日本' },
  { value: '韩国', label: '韩国' },
  { value: '英国', label: '英国' },
  { value: '法国', label: '法国' },
  { value: '德国', label: '德国' },
  { value: '泰国', label: '泰国' },
  { value: '印度', label: '印度' },
];

export const DOUBAN_SORT_OPTIONS: Array<FilterOption<DoubanSortBy>> = [
  { value: 'U', label: '近期热门' },
  { value: 'T', label: '标记最多' },
  { value: 'S', label: '评分最高' },
  { value: 'R', label: '最新上映' },
];

export interface DoubanFilterPreset {
  id: string;
  label: string;
  hint: string;
  state: DoubanFilterState;
}

export const DOUBAN_PRESETS: DoubanFilterPreset[] = [
  {
    id: 'db_top_movie',
    label: '豆瓣高分电影',
    hint: '8分+ 经典佳作',
    state: {
      form: '电影',
      genres: [],
      region: '',
      year: '',
      minRating: 8,
      sortBy: 'S',
    },
  },
  {
    id: 'db_mystery',
    label: '烧脑悬疑',
    hint: '7.5分+ 悬疑片',
    state: {
      form: '电影',
      genres: ['悬疑'],
      region: '',
      year: '',
      minRating: 7.5,
      sortBy: 'U',
    },
  },
  {
    id: 'db_comedy',
    label: '下饭喜剧',
    hint: '7分+ 热门喜剧',
    state: {
      form: '电影',
      genres: ['喜剧'],
      region: '',
      year: '',
      minRating: 7,
      sortBy: 'U',
    },
  },
  {
    id: 'db_recent',
    label: '近期新片',
    hint: '近两年 7分+ 新片',
    state: {
      form: '电影',
      genres: [],
      region: '',
      year: 'recent',
      minRating: 7,
      sortBy: 'R',
    },
  },
  {
    id: 'db_cn_drama',
    label: '高分国产剧',
    hint: '7.5分+ 口碑国产剧',
    state: {
      form: '电视剧',
      genres: [],
      region: '中国大陆',
      year: '',
      minRating: 7.5,
      sortBy: 'U',
    },
  },
  {
    id: 'db_jp_drama',
    label: '口碑日剧',
    hint: '8分+ 日剧精选',
    state: {
      form: '电视剧',
      genres: [],
      region: '日本',
      year: '',
      minRating: 8,
      sortBy: 'S',
    },
  },
  {
    id: 'db_kr_drama',
    label: '热门韩剧',
    hint: '7.5分+ 韩国剧集',
    state: {
      form: '电视剧',
      genres: [],
      region: '韩国',
      year: '',
      minRating: 7.5,
      sortBy: 'U',
    },
  },
  {
    id: 'db_anime',
    label: '高分动漫',
    hint: '8分+ 动画番剧',
    state: {
      form: '动漫',
      genres: [],
      region: '',
      year: '',
      minRating: 8,
      sortBy: 'S',
    },
  },
];

// ===== URL Param Serializers =====

export function parseTmdbFilterFromUrl(sp: URLSearchParams): TMDBFilterState {
  const rawType = sp.get('tf_type');
  const mediaType: TMDBMediaType = rawType === 'tv' ? 'tv' : 'movie';
  const rawGenres = sp.get('tf_genres') || '';
  const genres = rawGenres
    ? Array.from(
        new Set(
          rawGenres
            .split(',')
            .map(s => Number.parseInt(s.trim(), 10))
            .filter(n => Number.isInteger(n) && n > 0),
        ),
      )
    : [];
  const region = (sp.get('tf_region') || '').trim().toUpperCase();
  const year = (sp.get('tf_year') || '').trim();
  const rawRate = Number.parseFloat(sp.get('tf_rate') || '0');
  const minRating = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 0;
  const rawSort = sp.get('tf_sort') as TMDBDiscoverSortBy | null;
  const sortBy: TMDBDiscoverSortBy = TMDB_SORT_OPTIONS.some(o => o.value === rawSort)
    ? rawSort!
    : 'popularity.desc';
  const rawMaxV = Number.parseInt(sp.get('tf_maxv') || '0', 10);
  const maxVotes = Number.isFinite(rawMaxV) && rawMaxV > 0 ? rawMaxV : 0;
  return { mediaType, genres, region, year, minRating, sortBy, maxVotes };
}

export function tmdbFilterToUrlPatch(state: TMDBFilterState): Record<string, string | null> {
  return {
    view: 'tmdb',
    tcat: 'filter',
    page: null,
    tf_type: state.mediaType !== 'movie' ? state.mediaType : null,
    tf_genres: state.genres.length > 0 ? state.genres.join(',') : null,
    tf_region: state.region || null,
    tf_year: state.year || null,
    tf_rate: state.minRating > 0 ? String(state.minRating) : null,
    tf_sort: state.sortBy !== 'popularity.desc' ? state.sortBy : null,
    tf_maxv: state.maxVotes > 0 ? String(state.maxVotes) : null,
  };
}

export function tmdbFilterToApiParams(state: TMDBFilterState, page: number): TMDBFilterParams {
  return {
    mediaType: state.mediaType,
    genres: state.genres,
    region: state.region || undefined,
    year: state.year || undefined,
    minRating: state.minRating > 0 ? state.minRating : undefined,
    sortBy: state.sortBy,
    maxVotes: state.maxVotes > 0 ? state.maxVotes : undefined,
    page,
  };
}

export function isSameTmdbFilter(a: TMDBFilterState, b: TMDBFilterState): boolean {
  if (
    a.mediaType !== b.mediaType ||
    a.region !== b.region ||
    a.year !== b.year ||
    a.minRating !== b.minRating ||
    a.sortBy !== b.sortBy ||
    a.maxVotes !== b.maxVotes ||
    a.genres.length !== b.genres.length
  ) {
    return false;
  }
  const sortedA = [...a.genres].sort((x, y) => x - y);
  const sortedB = [...b.genres].sort((x, y) => x - y);
  return sortedA.every((v, idx) => v === sortedB[idx]);
}

export function countTmdbActiveFilters(state: TMDBFilterState): number {
  let n = 0;
  if (state.mediaType !== 'movie') n += 1;
  n += state.genres.length;
  if (state.region) n += 1;
  if (state.year) n += 1;
  if (state.minRating > 0) n += 1;
  if (state.sortBy !== 'popularity.desc') n += 1;
  if (state.maxVotes > 0) n += 1;
  return n;
}

export function parseDoubanFilterFromUrl(sp: URLSearchParams): DoubanFilterState {
  const form = (sp.get('df_form') || '').trim();
  const rawGenres = sp.get('df_genres') || '';
  const genres = rawGenres
    ? Array.from(
        new Set(
          rawGenres
            .split(',')
            .map(s => s.trim())
            .filter(Boolean),
        ),
      )
    : [];
  const region = (sp.get('df_region') || '').trim();
  const year = (sp.get('df_year') || '').trim();
  const rawRate = Number.parseFloat(sp.get('df_rate') || '0');
  const minRating = Number.isFinite(rawRate) && rawRate > 0 ? rawRate : 0;
  const rawSort = sp.get('df_sort') as DoubanSortBy | null;
  const sortBy: DoubanSortBy = DOUBAN_SORT_OPTIONS.some(o => o.value === rawSort) ? rawSort! : 'U';
  return { form, genres, region, year, minRating, sortBy };
}

export function doubanFilterToUrlPatch(state: DoubanFilterState): Record<string, string | null> {
  return {
    view: 'douban',
    dcat: 'filter',
    page: null,
    df_form: state.form || null,
    df_genres: state.genres.length > 0 ? state.genres.join(',') : null,
    df_region: state.region || null,
    df_year: state.year || null,
    df_rate: state.minRating > 0 ? String(state.minRating) : null,
    df_sort: state.sortBy !== 'U' ? state.sortBy : null,
  };
}

export function doubanFilterToApiParams(state: DoubanFilterState, page: number): DoubanFilterParams {
  return {
    form: state.form || undefined,
    genres: state.genres,
    region: state.region || undefined,
    year: state.year || undefined,
    minRating: state.minRating > 0 ? state.minRating : undefined,
    sortBy: state.sortBy,
    page,
  };
}

export function isSameDoubanFilter(a: DoubanFilterState, b: DoubanFilterState): boolean {
  if (
    a.form !== b.form ||
    a.region !== b.region ||
    a.year !== b.year ||
    a.minRating !== b.minRating ||
    a.sortBy !== b.sortBy ||
    a.genres.length !== b.genres.length
  ) {
    return false;
  }
  const sortedA = [...a.genres].sort();
  const sortedB = [...b.genres].sort();
  return sortedA.every((v, idx) => v === sortedB[idx]);
}

export function countDoubanActiveFilters(state: DoubanFilterState): number {
  let n = 0;
  if (state.form) n += 1;
  n += state.genres.length;
  if (state.region) n += 1;
  if (state.year) n += 1;
  if (state.minRating > 0) n += 1;
  if (state.sortBy !== 'U') n += 1;
  return n;
}
