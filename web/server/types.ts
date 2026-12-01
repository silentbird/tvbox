export interface SiteBean {
  key: string;
  name: string;
  /** 0: xml, 1: json, 3: js/jar, 4: remote, 8: CatNode / WebsiteBundle */
  type: number;
  api: string;
  searchable: number;
  quickSearch: number;
  filterable: number;
  playerUrl?: string;
  ext?: string;
  jar?: string;
  categories?: string[];
  /** CatNode 模式下对应的 `/spider/{key}/{type}` 路径 */
  catNodeApi?: string;
  /** CatNode 内部站点类型，4 通常为 baseset/push 配置类 */
  websiteBundleType?: number;
}

export interface MovieFilterValue {
  n: string;
  v: string;
}

export interface MovieFilter {
  key: string;
  name: string;
  value: MovieFilterValue[];
}

export interface MovieCategory {
  type_id: string;
  type_name: string;
  type_flag?: string;
}

export interface MovieItem {
  vod_id: string;
  vod_name: string;
  vod_pic?: string;
  vod_remarks?: string;
  vod_year?: string;
  vod_area?: string;
  vod_actor?: string;
  vod_director?: string;
  vod_content?: string;
  vod_play_from?: string;
  vod_play_url?: string;
  vod_tag?: string;
  type_name?: string;
  sourceKey?: string;
  sourceName?: string;
}

export interface VodPlayItem {
  name: string;
  url: string;
}

export interface VodPlaySource {
  flag: string;
  episodes: VodPlayItem[];
}

export interface VodInfo {
  vod_id: string;
  vod_name: string;
  vod_pic?: string;
  vod_year?: string;
  vod_area?: string;
  vod_actor?: string;
  vod_director?: string;
  vod_content?: string;
  vod_remarks?: string;
  type_name?: string;
  vod_pic_slide?: string;
  vod_score?: number;
  sources: VodPlaySource[];
  siteKey: string;
}

export interface HomeContent {
  categories: MovieCategory[];
  videos: MovieItem[];
  filters: Record<string, MovieFilter[]>;
}

export interface CategoryContent {
  videos: MovieItem[];
  page: number;
  pageCount: number;
  total: number;
}

export interface SubtitleInfo {
  name: string;
  url: string;
  lang?: string;
  format?: string;
}

export interface PlayerContent {
  url: string;
  header?: Record<string, string>;
  parse: number;
  playUrl?: string;
  flag?: string;
  danmaku?: string;
  format?: string;
  subs: SubtitleInfo[];
}

export interface WatchHistoryItem {
  id: string; // `${siteKey}_${vodId}`
  siteKey: string;
  siteName?: string;
  vodId: string;
  vodName: string;
  vodPic?: string;
  sourceIndex: number;
  episodeIndex: number;
  playFlag?: string;
  episodeName?: string;
  progress: number;
  duration: number;
  updatedAt: number;
}

export interface FavoriteItem {
  id: string; // `${siteKey}_${vodId}`
  siteKey: string;
  siteName?: string;
  vodId: string;
  vodName: string;
  vodPic?: string;
  vodRemarks?: string;
  createdAt: number;
}

export type TMDBMediaType = 'movie' | 'tv';

export interface TMDBSettings {
  enabled: boolean;
  apiKey: string;
  proxy: string;
  language: 'zh-CN' | 'zh-TW' | 'en-US';
  overrides: Record<string, string>;
  /** 手动对应的分集，key 为 `${siteKey}|${vodName}|${tmdbID}`，value 为 集名 -> "E5" | "S0E12" | "none" */
  episodeOverrides: Record<string, Record<string, string>>;
}

export interface AIMatchSettings {
  enabled: boolean;
  baseURL: string;
  apiKey: string;
  model: string;
}

export interface TMDBSeason {
  number: number;
  name?: string;
  episodeCount?: number;
  airDate?: string;
}

export interface TMDBEpisode {
  number: number;
  name?: string;
  overview?: string;
  stillPath?: string;
  runtime?: number;
  airDate?: string;
}

export interface TMDBPerson {
  name: string;
  character?: string;
  profilePath?: string;
  isDirector: boolean;
}

export interface VodMetadata {
  tmdbID: number;
  mediaType: TMDBMediaType;
  title: string;
  originalTitle?: string;
  overview?: string;
  backdropPath?: string;
  posterPath?: string;
  logoPath?: string;
  rating?: number;
  certification?: string;
  genres: string[];
  releaseDate?: string;
  runtime?: number;
  episodeCount?: number;
  episodes: TMDBEpisode[];
  specials: TMDBEpisode[];
  cast: TMDBPerson[];
  seasons: TMDBSeason[];
  season?: number;
  imageBase: string;
}

export interface TMDBSearchItem {
  tmdbID: number;
  mediaType: TMDBMediaType;
  title: string;
  originalTitle?: string;
  year?: string;
  posterPath?: string;
  overview?: string;
  imageBase: string;
}

export interface StoredState {
  apiUrl: string;
  currentSiteKey: string | null;
  apiHistory: string[];
  searchHistory: string[];
  watchHistory: WatchHistoryItem[];
  favorites: FavoriteItem[];
  tmdb: TMDBSettings;
  aiMatch: AIMatchSettings;
}

export interface ConfigSnapshot {
  apiUrl: string;
  currentSiteKey: string | null;
  sites: SiteBean[];
  catNodeRunning: boolean;
  catNodeConfigCenterPath: string | null;
  loadedAt: number | null;
  sourceType: 'none' | 'catnode' | 'json' | 'config-center';
}
