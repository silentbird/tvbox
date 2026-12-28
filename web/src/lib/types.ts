import type { QuarkPlayback } from '../../server/shared/quark';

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
  type: number;
  api: string;
  searchable: number;
  quickSearch: number;
  filterable: number;
  playerUrl?: string;
  ext?: string;
  jar?: string;
  categories?: string[];
  catNodeApi?: string;
  websiteBundleType?: number;
  runtime?: SiteRuntime;
  executable?: boolean;
  unavailableReason?: string;
  fingerprint?: string;
  fromSubscriptions?: string[];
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

export interface ParseBean {
  name: string;
  type: number;
  url: string;
  ext?: Record<string, unknown>;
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

export interface ConfigResponse {
  apiUrl: string;
  currentSiteKey: string | null;
  sites: SiteBean[];
  parses: ParseBean[];
  disabledSiteKeys: string[];
  pinnedSiteKeys: string[];
  siteSearchPolicy?: SiteSearchPolicy;
  subscriptions?: SubscriptionSource[];
  dedupRemovedCount?: number;
  catNodeRunning: boolean;
  catNodeConfigCenterPath: string | null;
  loadedAt: number | null;
  sourceType: 'none' | 'catnode' | 'json' | 'config-center' | 'unified';
  apiHistory: string[];
}

export interface SystemInfo {
  nodeVersion: string;
  platform: string;
  arch: string;
  ffmpeg: boolean;
  videoToolbox: boolean;
  passwordEnabled: boolean;
  catNodeRunning: boolean;
  catNodePort: number;
  lanUrls: string[];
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

export interface SearchGroup {
  siteKey: string;
  siteName: string;
  items: MovieItem[];
  error?: string;
}

export interface SubtitleTrack {
  name: string;
  url: string;
  proxyUrl: string;
  lang?: string;
  format?: string;
}

export type SubtitleProviderId = 'all' | 'xunlei' | 'opensubtitles';
export type SubtitleLangFilter = 'all' | 'zh-Hans' | 'zh-Hant' | 'bilingual' | 'en';
export type SubtitleLangCode = 'zh-Hans' | 'zh-Hant' | 'bilingual' | 'en' | 'other';

export interface OnlineSubtitleItem {
  id: string;
  provider: 'xunlei' | 'opensubtitles';
  providerName: string;
  title: string;
  fileName: string;
  format: 'srt' | 'ass' | 'ssa' | 'vtt';
  language: string;
  langCode: SubtitleLangCode;
  downloadUrl: string;
  proxyUrl: string;
  downloads?: number;
  rating?: number;
  durationMs?: number;
  releaseInfo?: string;
  score: number;
}

export interface OnlineSubtitleSearchResponse {
  items: OnlineSubtitleItem[];
  providers: Array<{
    id: 'xunlei' | 'opensubtitles';
    name: string;
    count: number;
    ok: boolean;
    error?: string;
  }>;
  resolvedImdbId?: string;
}

export interface MediaProbeInfo {
  available: boolean;
  container?: string;
  duration?: number;
  videoCodec?: string;
  audioCodec?: string;
  width?: number;
  height?: number;
  audioTracks: Array<{ index: number; codec: string; language?: string; title?: string }>;
  subtitleTracks: Array<{ index: number; codec: string; language?: string; title?: string }>;
  recommendedMode: 'direct' | 'remux' | 'videotoolbox';
  reason?: string;
}

export interface PlayResolveResponse {
  sessionId: string;
  quark?: QuarkPlayback;
  proxyUrl: string;
  rawUrl: string;
  rawHeaders?: Record<string, string>;
  hasCustomHeaders?: boolean;
  streamType?: 'auto' | 'hls' | 'flv' | 'dash';
  parse: number;
  usedParseName?: string;
  availableParses?: string[];
  format?: string;
  danmaku?: string;
  subs: SubtitleTrack[];
  probe: MediaProbeInfo | null;
}

export interface WatchHistoryItem {
  id: string;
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
  autoMarkWatching: boolean;
  autoMarkWatched: boolean;
}

export interface WatchlistCounts {
  all: number;
  want: number;
  watching: number;
  watched: number;
}

export interface WatchlistUpdateInfo {
  id: string;
  airedEpisodes: number;
  totalEpisodes: number;
  latestEpisodeName?: string;
  latestAirDate?: string;
}

export interface FavoriteItem {
  id: string;
  siteKey: string;
  siteName?: string;
  vodId: string;
  vodName: string;
  vodPic?: string;
  vodRemarks?: string;
  status: WatchStatus;
  personalRating?: number;
  note?: string;
  mediaType?: TMDBMediaType;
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

export type TMDBDiscoverCategory =
  | 'trending'
  | 'movie_popular'
  | 'tv_popular'
  | 'movie_top'
  | 'tv_top';

export type TMDBMediaType = 'movie' | 'tv';

export interface TMDBSettingsResponse {
  enabled: boolean;
  apiKey: string;
  proxy: string;
  language: 'zh-CN' | 'zh-TW' | 'en-US';
  cachedCount: number;
  usingBuiltInKey: boolean;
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

export interface RatingsSettingsResponse {
  enabled: boolean;
  omdbApiKey: string;
  mdblistApiKey: string;
  cachedCount: number;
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

export interface AIMatchSettings {
  enabled: boolean;
  baseURL: string;
  apiKey: string;
  model: string;
  cachedCount?: number;
}

export interface DanmakuSourceConfig {
  id: string;
  name: string;
  apiBase: string;
  enabled: boolean;
}

export interface DanmakuProviderInfo {
  id: string;
  name: string;
  type: 'auto' | 'builtin' | 'public' | 'custom';
  available: boolean;
  enabled: boolean;
  apiBase?: string;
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
  opacity: number;
  fontSize: number;
  speed: number;
  area: number;
  apiBase: string;
  activeSourceId: string;
  customSources: DanmakuSourceConfig[];
  bindings?: Record<string, DanmakuShowBinding>;
  sources?: DanmakuProviderInfo[];
  bindingCount?: number;
}

export interface DanmakuItem {
  text: string;
  time: number;
  color: string;
  mode: 0 | 1 | 2;
}

export interface DanmakuSearchAnime {
  animeId: string;
  animeTitle: string;
  typeDescription?: string;
  providerId: string;
  providerLabel: string;
  episodes: Array<{
    episodeId: string;
    episodeTitle: string;
  }>;
}

export interface DanmakuCandidate {
  id: string;
  providerId: string;
  providerLabel: string;
  animeId: string;
  animeTitle: string;
  episodeId: string;
  episodeTitle: string;
  typeDescription?: string;
  score: number;
  rawScore: number;
  reasons: string[];
  fromBinding?: boolean;
}

export interface DanmakuAutoMatchResponse {
  items: DanmakuItem[];
  count: number;
  sourceLabel: string | null;
  activeCandidateId: string | null;
  matchedProviderId: string | null;
  matchedAnimeId: string | null;
  matchedAnimeTitle: string | null;
  usedBinding: boolean;
  candidates: DanmakuCandidate[];
  notice?: string | null;
}

export interface SiteSearchPolicy {
  curatedFirst: boolean;
  curatedLimit: number;
  circuitBreakerThreshold: number;
  circuitBreakerCooldownHours: number;
  autoProbeEnabled: boolean;
  autoProbeIntervalHours: number;
  autoProbeHour: number;
  autoProbeMode: SiteProbeMode;
  autoProbeScope: SiteProbeScope;
  autoProbeAutoDisableFailed: boolean;
}

export interface SitePrefs {
  disabledKeys: string[];
  pinnedKeys: string[];
  searchPolicy?: SiteSearchPolicy;
}

export interface SiteRanking {
  score: number;
  latencyMs: number | null;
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

  qualityTierAvg: number | null;
  bestQualityLabel?: string;
  qualitySource?: 'probe' | 'size' | 'legacy';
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

  probeKeywordsTested: number;
  probeKeywordsHit: number;
  avgSourceFlags: number | null;
  avgEpisodes: number | null;
  homeCategoryCount: number;

  recentYearRatio: number | null;
  newestYear: number | null;
  ongoingUpdateRatio: number | null;
  freshKeywordHit: boolean | null;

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
  enabledDuplicateCount?: number;
  enabledDuplicateGroupCount?: number;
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

export interface PanSouSettings {
  enabled: boolean;
  baseUrl: string;
  token: string;
  username: string;
  password: string;
  cloudTypes: string[];
}

export interface ExpandScanInfo {
  backupWorkingCount: number;
  backupPanCount: number;
  cooldownCount: number;
  untestedCount: number;
  panSouEnabled: boolean;
  totalExpandable: number;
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

export interface BackupImportResult {
  ok: boolean;
  mode: 'merge' | 'replace';
  watchHistoryCount: number;
  favoritesCount: number;
  apiHistoryCount: number;
  tmdbOverridesCount: number;
}

export interface StoredSourceHit {
  siteKey: string;
  siteName?: string;
  vodId: string;
  vodName: string;
  vodYear?: string;
}

export interface StoredResolvedSource {
  id: string;
  siteKey: string;
  siteName: string;
  vodInfo: VodInfo;
  confidence: 'sure' | 'possible';
  reason: string | null;
}

export interface SourceStoreEntry {
  keyword: string;
  customKeyword?: string | null;
  date: number;
  siteCount: number;
  hits: StoredSourceHit[];
  seasons: Record<string, StoredResolvedSource[]>;
  selectedBySeason?: Record<string, { sourceId: string; flagIdx: number }>;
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
