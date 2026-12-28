import type { IptvSettings } from './services/live/iptvTypes.js';
import type { QuarkPlayback } from './shared/quark.js';
import type {
  LiveDualPreset,
  LiveFavoriteItem,
  LiveMultiPreset,
  LiveSettings,
} from './services/live/types.js';

export type SiteRuntime =
  | 'catnode'
  | 'cms-json'
  | 'cms-xml'
  | 'xbpq'
  | 'python'
  | 'drpy-js'
  | 'remote-http'
  | 'android-jar'
  | 'unsupported';

export interface SiteBean {
  key: string;
  name: string;
  /** 0: xml, 1: json, 3: js/jar/xbpq/py, 4: remote, 8: CatNode / WebsiteBundle */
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
  /** 统一后的执行引擎类型 */
  runtime?: SiteRuntime;
  /** 当前 Web 端是否可直接执行 */
  executable?: boolean;
  /** 不可执行时的原因说明 */
  unavailableReason?: string;
  /** 去重指纹（用于跨订阅合并） */
  fingerprint?: string;
  /** 该站点所属的订阅源名称列表 */
  fromSubscriptions?: string[];
  /** 原始配置基地址（用于解析相对路径） */
  sourceUrl?: string;
}

export interface SubscriptionSource {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  sourceType?: 'catnode' | 'json' | 'config-center' | 'multi-repo' | 'unknown';
  siteCount?: number;
  executableCount?: number;
  lastSyncAt?: number | null;
  lastError?: string | null;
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
  quark?: QuarkPlayback;
  header?: Record<string, string>;
  parse: number;
  playUrl?: string;
  flag?: string;
  danmaku?: string;
  format?: string;
  message?: string;
  subs: SubtitleInfo[];
}

export interface WatchHistoryItem {
  id: string; // `${siteKey}_${vodId}`
  siteKey: string;
  siteName?: string;
  vodId: string;
  vodName: string;
  vodPic?: string;
  vodBackdrop?: string;
  sourceIndex: number;
  episodeIndex: number;
  playFlag?: string;
  episodeName?: string;
  episodeTitle?: string;
  progress: number;
  duration: number;
  updatedAt: number;
  tmdbType?: TMDBMediaType;
  tmdbId?: number;
  tmdbSeason?: number;
}

export type WatchStatus = 'want' | 'watching' | 'watched';

export interface WatchStatusSettings {
  /** 起播「想看」影片时自动转为「正在追」 */
  autoMarkWatching: boolean;
  /** 电影或剧集最后一集播完时自动标记为「已看」 */
  autoMarkWatched: boolean;
}

export interface FavoriteItem {
  id: string; // `${siteKey}_${vodId}`
  siteKey: string;
  siteName?: string;
  vodId: string;
  vodName: string;
  vodPic?: string;
  vodRemarks?: string;
  status: WatchStatus;
  /** 个人评分（1 ~ 10 分） */
  personalRating?: number;
  /** 个人短评（最多 300 字） */
  note?: string;
  /** 电影/剧集类型（便于片单筛选） */
  mediaType?: TMDBMediaType;
  /** 剧集总集数或已播集数快照 */
  totalEpisodes?: number;
  createdAt: number;
  updatedAt: number;
  tmdbType?: TMDBMediaType;
  tmdbId?: number;
  tmdbSeason?: number;
}

export interface SkipConfig {
  introSec: number;
  outroSec: number;
  autoNext: boolean;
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

export interface TMDBEpisodeBrief {
  seasonNumber: number;
  episodeNumber: number;
  name?: string;
  overview?: string;
  airDate?: string;
  stillPath?: string;
  runtime?: number;
  episodeType?: string;
}

export interface TMDBPerson {
  id?: number;
  name: string;
  character?: string;
  profilePath?: string;
  isDirector: boolean;
}

export interface TMDBPersonKnownForItem {
  tmdbID: number;
  mediaType: TMDBMediaType;
  title: string;
  year?: string;
  posterPath?: string;
  rating?: number;
}

export interface TMDBPersonSearchItem {
  id: number;
  name: string;
  originalName?: string;
  matchedAlias?: string;
  knownForDepartment?: string;
  profilePath?: string;
  popularity?: number;
  knownFor: TMDBPersonKnownForItem[];
  imageBase: string;
}

export interface TMDBPersonCredit {
  tmdbID: number;
  mediaType: TMDBMediaType;
  title: string;
  originalTitle?: string;
  year?: string;
  releaseDate?: string;
  posterPath?: string;
  backdropPath?: string;
  overview?: string;
  rating?: number;
  voteCount?: number;
  popularity?: number;
  genreIds?: number[];
  character?: string;
  episodeCount?: number;
  jobs?: string[];
  departments?: string[];
  imageBase: string;
}

export interface TMDBPersonDetail {
  id: number;
  name: string;
  originalName?: string;
  alsoKnownAs: string[];
  knownForDepartment?: string;
  gender?: number;
  birthday?: string;
  deathday?: string;
  placeOfBirth?: string;
  biography?: string;
  profilePath?: string;
  imdbId?: string;
  popularity?: number;
  imageBase: string;
  castCredits: TMDBPersonCredit[];
  crewCredits: TMDBPersonCredit[];
}

export interface VodMetadata {
  tmdbID: number;
  mediaType: TMDBMediaType;
  title: string;
  originalTitle?: string;
  alternativeTitles?: string[];
  overview?: string;
  backdropPath?: string;
  posterPath?: string;
  logoPath?: string;
  trailerKey?: string | null;
  country?: string;
  backdropPaths?: string[];
  similar?: TMDBSearchItem[];
  rating?: number;
  voteCount?: number;
  imdbId?: string;
  originalLanguage?: string;
  certification?: string;
  genres: string[];
  genreIds?: number[];
  releaseDate?: string;
  runtime?: number;
  episodeCount?: number;
  status?: string;
  inProduction?: boolean;
  numberOfSeasons?: number;
  numberOfEpisodes?: number;
  lastEpisodeToAir?: TMDBEpisodeBrief;
  nextEpisodeToAir?: TMDBEpisodeBrief;
  networks?: string[];
  episodes: TMDBEpisode[];
  specials: TMDBEpisode[];
  cast: TMDBPerson[];
  seasons: TMDBSeason[];
  season?: number;
  imageBase: string;
}

export type ExternalRatingSource =
  | 'tmdb'
  | 'imdb'
  | 'douban'
  | 'rotten_tomatoes'
  | 'metacritic'
  | 'letterboxd'
  | 'bangumi'
  | 'anilist';

export interface ExternalRatingItem {
  source: ExternalRatingSource;
  label: string;
  displayScore: string;
  score: number;
  scale: 10 | 100 | 5;
  audienceScore?: number;
  certified?: boolean;
  votes?: number;
  url: string;
  isDirectUrl?: boolean;
}

export interface ExternalRatingsResponse {
  items: ExternalRatingItem[];
  imdbId?: string;
  cached?: boolean;
  fetchedAt: number;
}

export interface RatingsSettings {
  enabled: boolean;
  omdbApiKey: string;
  mdblistApiKey: string;
}

export interface TMDBSearchItem {
  tmdbID: number;
  mediaType: TMDBMediaType;
  title: string;
  originalTitle?: string;
  year?: string;
  posterPath?: string;
  backdropPath?: string;
  overview?: string;
  rating?: number;
  voteCount?: number;
  popularity?: number;
  genreIds?: number[];
  imageBase: string;
}

export type TMDBDiscoverSortBy =
  | 'popularity.desc'
  | 'vote_average.desc'
  | 'vote_count.desc'
  | 'release_date.desc';

export interface TMDBFilterParams {
  mediaType: TMDBMediaType;
  genres?: number[];
  region?: string;
  year?: string;
  minRating?: number;
  sortBy?: TMDBDiscoverSortBy;
  maxVotes?: number;
  page?: number;
}

export type DoubanSortBy = 'U' | 'T' | 'S' | 'R';

export interface DoubanFilterParams {
  form?: string;
  genres?: string[];
  region?: string;
  year?: string;
  minRating?: number;
  sortBy?: DoubanSortBy;
  page?: number;
}

export interface ParseBean {
  name: string;
  /** 0: web/嗅探, 1: json, 2: json 扩展, 3: 聚合 */
  type: number;
  url: string;
  ext?: Record<string, unknown>;
}

export interface SiteSearchPolicy {
  /** 启用分层精选搜索（总可搜站点超过 curatedLimit 时优先搜精选池） */
  curatedFirst: boolean;
  /** 第一层精选池大小（默认 120） */
  curatedLimit: number;
  /** 连续失败/超时多少次自动熔断冷却（默认 3，0 表示关闭） */
  circuitBreakerThreshold: number;
  /** 熔断冷却时长（小时，默认 72） */
  circuitBreakerCooldownHours: number;
  /** 开启后台定期自动健康体检 */
  autoProbeEnabled: boolean;
  /** 定期体检间隔小时（24 / 72 / 168 / 336） */
  autoProbeIntervalHours: number;
  /** 定期体检偏好触发小时（0 ~ 23，默认凌晨 4 点） */
  autoProbeHour: number;
  /** 定期体检模式 */
  autoProbeMode: SiteProbeMode;
  /** 定期体检范围 */
  autoProbeScope: SiteProbeScope;
  /** 定期体检结束后是否自动禁用异常/失效的非置顶站 */
  autoProbeAutoDisableFailed: boolean;
}

export interface SitePrefs {
  disabledKeys: string[];
  pinnedKeys: string[];
  searchPolicy?: SiteSearchPolicy;
}

export interface SiteHealthRecord {
  key: string;
  searchAttempts: number;
  searchSuccesses: number;
  searchHits: number;
  consecutiveFailures: number;
  avgLatencyMs: number | null;
  lastSearchOk: boolean | null;
  lastSearchError?: string;
  lastSearchAt: number | null;
  lastProbeAt: number | null;
  lastProbeHomeOk: boolean | null;
  lastProbeHomeLatencyMs: number | null;
  lastProbeHomeCount: number;
  lastProbeSearchOk: boolean | null;
  lastProbeSearchLatencyMs: number | null;
  lastProbeSearchCount: number;
  lastProbeError?: string;
  cooldownUntil: number | null;

  // 资源品质维度
  qualityTierAvg: number | null;
  bestQualityLabel?: string;
  /** 画质判定来源：probe=256KB媒体头实测，size=网盘单集体积推算，legacy=历史标题估算 */
  qualitySource?: 'probe' | 'size' | 'legacy';
  /** 最近一次多节点 256KB 探测统计 */
  probedRoutesTested?: number;
  probedRoutesAlive?: number;
  probedRoutesDead?: number;
  bestProbedFlag?: string;
  probeStreamLatencyMs?: number | null;
  hasPan: boolean;
  panLabels?: string[];
  hasOriginalStream: boolean;
  hasAdWarning: boolean;
  isNonVideo: boolean;
  detailSamples: number;
  playAttempts: number;
  playSuccesses: number;

  // 资源全不全（覆盖度）维度
  probeKeywordsTested: number;
  probeKeywordsHit: number;
  avgSourceFlags: number | null;
  avgEpisodes: number | null;
  homeCategoryCount: number;

  // 更新快不快（新鲜度）维度
  recentYearRatio: number | null;
  newestYear: number | null;
  ongoingUpdateRatio: number | null;
  freshKeywordHit: boolean | null;

  // 综合总分 & 四维分项（动态计算）
  score: number;
  qualityScore: number;
  coverageScore: number;
  freshnessScore: number;
  stabilityScore: number;
  staleSite: boolean;
  lowQuality: boolean;
}

export interface SiteHealthOverview {
  totalExecutable: number;
  enabledCount: number;
  healthyCount: number;
  slowCount: number;
  emptySearchCount: number;
  lowQualityCount: number;
  staleCount: number;
  failedCount: number;
  cooldownCount: number;
  untestedCount: number;
  /** 当前已启用站点中，可通过「同站择优去重」精简掉的重复马甲数 */
  enabledDuplicateCount?: number;
  /** 存在重复马甲的同站分组数 */
  enabledDuplicateGroupCount?: number;
  /** 当前已启用站点中，可一键禁用的非影视杂项数（课堂/音乐/听书/直播/推送等） */
  enabledNonVodCount?: number;
  lastProbeFinishedAt: number | null;
  lastProbeKeyword: string | null;
}

export type SiteProbeMode = 'deep' | 'quick' | 'home';
export type SiteProbeScope = 'enabled' | 'all' | 'jar';
export type SiteProbeState = 'idle' | 'running' | 'done' | 'cancelled' | 'error';

export interface SiteProbeJobSummary {
  state: SiteProbeState;
  mode: SiteProbeMode;
  scope: SiteProbeScope;
  trigger?: 'manual' | 'scheduled';
  keyword: string;
  keywords: string[];
  finished: number;
  total: number;
  okCount: number;
  failedCount: number;
  emptySearchCount: number;
  startedAt: number | null;
  finishedAt: number | null;
  error?: string;
}

export interface SiteProbeScheduleStatus {
  enabled: boolean;
  nextRunAt: number | null;
  lastAutoRunAt: number | null;
  lastAutoSummary: string | null;
}

export interface SiteScopeCounts {
  webTotal: number;
  webEnabled: number;
  jarTotal: number;
  jarEnabled: number;
  jarReady: boolean;
}

export type SiteCleanAction =
  | 'disable_failed'
  | 'disable_slow'
  | 'disable_empty_search'
  | 'disable_low_quality'
  | 'disable_duplicates'
  | 'disable_non_vod'
  | 'disable_cooldown'
  | 'keep_healthy'
  | 'keep_top_n'
  | 'clear_cooldown'
  | 'reset_health';

export interface JarBridgeSettings {
  enabled: boolean;
  mode: 'emulator' | 'external';
  externalUrl: string;
  avdName: string;
  memoryMb: number;
  idleShutdownMinutes: number;
  autoStart: boolean;
}

export interface JarBridgeStatus {
  enabled: boolean;
  mode: 'emulator' | 'external';
  state: 'stopped' | 'starting' | 'running' | 'error';
  bridgeUrl: string | null;
  avdName: string;
  avdExists: boolean;
  emulatorAvailable: boolean;
  apkBuilt: boolean;
  pid: number | null;
  memoryMb: number;
  idleShutdownMinutes: number;
  autoStart: boolean;
  startedAt: number | null;
  lastUsedAt: number | null;
  idleRemainingSec: number | null;
  loadedJars: number;
  loadedSpiders: number;
  androidVersion?: string;
  abi?: string;
  lastError: string | null;
}

export interface DanmakuSourceConfig {
  id: string;
  name: string;
  /** 兼容弹弹play / danmu_api 的基地址 */
  apiBase: string;
  enabled: boolean;
}

export interface DanmakuShowBinding {
  providerId: string;
  providerLabel: string;
  animeId: string;
  animeTitle: string;
  updatedAt: number;
}

export interface DanmakuSettings {
  enabled: boolean;
  /** 透明度 0.1 ~ 1 */
  opacity: number;
  /** 字号 px (14 ~ 36) */
  fontSize: number;
  /** 弹幕持续时间秒数 (3 ~ 12，越小越快) */
  speed: number;
  /** 显示区域百分比 (25 | 50 | 75 | 100) */
  area: number;
  /** 兼容旧字段：首个已启用的自定义弹幕 API 基地址 */
  apiBase: string;
  /** 当前选择的弹幕库策略：'auto' | 'catnode' | 'public' | 自定义源 id */
  activeSourceId: string;
  /** 自定义 / 备选弹幕 API 列表 */
  customSources: DanmakuSourceConfig[];
  /** 按作品记住的弹幕库绑定，切集时自动沿用 */
  bindings: Record<string, DanmakuShowBinding>;
}

export interface DanmakuItem {
  text: string;
  time: number;
  color: string;
  /** 0: 滚动, 1: 顶部, 2: 底部 */
  mode: 0 | 1 | 2;
}

export interface PanSouSettings {
  /** 是否启用独立 PanSou 网盘聚合搜索 */
  enabled: boolean;
  /** PanSou 服务地址（如 http://pansou:8888 或 https://your-pansou.example.com） */
  baseUrl: string;
  /** 可选：静态 Bearer Token（若 PanSou 开启认证也可使用下方账号密码自动换取） */
  token: string;
  /** 可选：PanSou AUTH_USERS 用户名 */
  username: string;
  /** 可选：PanSou AUTH_USERS 密码 */
  password: string;
  /** 启用的网盘类型（默认 quark, baidu，对应本站 0 流量直连解析） */
  cloudTypes: string[];
}

export interface StoredState {
  siteName: string;
  apiUrl: string;
  currentSiteKey: string | null;
  apiHistory: string[];
  subscriptions: SubscriptionSource[];
  searchHistory: string[];
  watchHistory: WatchHistoryItem[];
  favorites: FavoriteItem[];
  tmdb: TMDBSettings;
  ratings: RatingsSettings;
  aiMatch: AIMatchSettings;
  sitePrefs: SitePrefs;
  jarBridge: JarBridgeSettings;
  panSou: PanSouSettings;
  danmaku: DanmakuSettings;
  skipConfigs: Record<string, SkipConfig>;
  watchStatusSettings: WatchStatusSettings;
  liveFavorites: LiveFavoriteItem[];
  liveDualPresets: LiveDualPreset[];
  liveMultiPresets: LiveMultiPreset[];
  liveSettings: LiveSettings;
  iptvSettings: IptvSettings;
}

export interface ConfigSummary {
  apiUrl: string;
  currentSiteKey: string | null;
  totalSiteCount: number;
  executableSiteCount: number;
  enabledSiteCount: number;
  pinnedSiteKeys: string[];
  catNodeRunning: boolean;
  catNodeConfigCenterPath: string | null;
  loadedAt: number | null;
  sourceType: 'none' | 'catnode' | 'json' | 'config-center' | 'unified';
}

export interface ConfigSnapshot {
  apiUrl: string;
  currentSiteKey: string | null;
  sites: SiteBean[];
  parses: ParseBean[];
  disabledSiteKeys: string[];
  pinnedSiteKeys: string[];
  siteSearchPolicy: SiteSearchPolicy;
  subscriptions: SubscriptionSource[];
  dedupRemovedCount: number;
  catNodeRunning: boolean;
  catNodeConfigCenterPath: string | null;
  loadedAt: number | null;
  sourceType: 'none' | 'catnode' | 'json' | 'config-center' | 'unified';
}

export interface ShortDramaTab {
  id: string;
  title: string;
  siteKey: string;
  siteName: string;
  typeId: string;
  isLatest?: boolean;
}

export interface ShortDramaSection extends ShortDramaTab {
  items: MovieItem[];
}

export interface ShortsOverviewResponse {
  updatedAt: number;
  tabs: ShortDramaTab[];
  sections: ShortDramaSection[];
}

export interface ShortsListResponse {
  items: MovieItem[];
  page: number;
  pageCount: number;
  total: number;
  hasMore: boolean;
  siteKey: string;
  siteName: string;
  typeId: string;
}
