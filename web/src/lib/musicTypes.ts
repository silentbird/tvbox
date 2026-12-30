export type MusicPlatform = 'tx' | 'wy' | 'kw' | 'bili';

export type MusicQuality = 'hires' | 'flac' | '320k' | '128k';

export type MusicRepeatMode = 'all' | 'one' | 'shuffle';

export type MusicEqPresetId =
  | 'original'
  | 'vinyl'
  | 'hifi'
  | 'vocal'
  | 'bass'
  | 'live'
  | 'classical'
  | 'acg'
  | 'night'
  | 'custom';

export type MusicReverbPresetId = 'off' | 'studio' | 'vinyl_room' | 'livehouse' | 'concert_hall';

export type MusicDeviceProfileId =
  | 'none'
  | 'airpods_pro'
  | 'over_ear_anc'
  | 'desktop_speaker'
  | 'tv_speaker';

export type MusicPeqFilterType = 'peaking' | 'lowshelf' | 'highshelf';

export interface MusicPeqBand {
  type: MusicPeqFilterType;
  /** 中心频率 Hz（20 ~ 20000） */
  freq: number;
  /** 增益 dB（-15 ~ +15） */
  gainDb: number;
  /** 品质因数 Q（0.3 ~ 12.0） */
  q: number;
}

export interface MusicHeadphoneProfile {
  id: string;
  brand: string;
  model: string;
  variant?: string;
  formFactor: 'iem' | 'tws' | 'over_ear' | 'speaker';
  source: string;
  preampDb: number;
  filters: MusicPeqBand[];
  recommendedCrossfeed?: number;
  matchHints?: string[];
  pinned?: boolean;
  isCustom?: boolean;
}

export interface MusicDeviceBinding {
  deviceKey: string;
  deviceLabel: string;
  headphoneProfileId: string;
  headphoneIntensity: number;
  crossfeed: number;
  deviceProfileId: MusicDeviceProfileId;
  enabled: boolean;
  updatedAt: number;
}

export type MusicAudioPathKind =
  | 'bypass'
  | 'web_dsp_direct'
  | 'web_dsp_local_proxy'
  | 'web_dsp_local_offline'
  | 'web_dsp_server_proxy'
  | 'native_engine';

export interface MusicAudioSpec {
  sampleRate?: number;
  bitDepth?: number;
  channels?: number;
  bitrateKbps?: number;
  isHiRes?: boolean;
}

export interface MusicDspConfig {
  enabled: boolean;
  presetId: MusicEqPresetId;
  /** 10 段参量均衡器增益 dB（31Hz ~ 16kHz），范围 [-12, +12] */
  bands: number[];
  /** 自动净空衰减，防止正增益导致削波失真 */
  preampAuto: boolean;
  /** 手动前置增益 dB，范围 [-12, +6] */
  preampDb: number;
  /** 防削波真峰值软限幅器 */
  limiterEnabled: boolean;
  /** 智能响度均衡（缩小不同平台/年代歌曲响度落差） */
  loudnessNormalize: boolean;
  /** 声场宽度：0 = 单声道，1 = 原声，1.5 = 宽广声场 */
  stereoWidth: number;
  /** 耳机交叉馈送：0 = 关闭，1 = 最强 */
  crossfeed: number;
  /** 空间混响预设 */
  reverbPreset: MusicReverbPresetId;
  /** 空间混响干湿比 0 ~ 0.45 */
  reverbWet: number;
  /** 黑胶/胆机温暖谐波 0 ~ 1 */
  tubeWarmth: number;
  /** 播放设备声学补偿曲线 */
  deviceProfileId: MusicDeviceProfileId;
  /** 真 PEQ 耳机型号校准 ID（'none' 表示关闭） */
  headphoneProfileId: string;
  /** 耳机 PEQ 校准强度（0.25 ~ 1.25，默认 1.0 = 100%） */
  headphoneIntensity: number;
  /** 是否按连接的输出设备自动记忆与切换耳机校准配置 */
  autoSwitchByOutputDevice: boolean;
  /** 切歌交叉淡化时长（秒），0 表示关闭 */
  crossfadeSec: number;
}

export interface MusicArtistRef {
  name: string;
  id?: string;
  mid?: string;
  platform?: MusicPlatform;
}

export interface MusicTrack {
  id: string;
  platform: MusicPlatform;
  songmid: string;
  mediaMid?: string;
  songId?: string | number;
  title: string;
  artist: string;
  artists?: MusicArtistRef[];
  album: string;
  albumMid?: string;
  albumId?: string | number;
  cover: string | null;
  durationSec: number;
  year?: number;
}

export type MusicSearchType = 'all' | 'song' | 'artist' | 'album';

export interface MusicArtistSummary {
  id: string;
  platform: MusicPlatform;
  artistId: string;
  name: string;
  alias?: string;
  avatar: string | null;
  songCount?: number;
  albumCount?: number;
}

export interface MusicAlbumSummary {
  id: string;
  platform: MusicPlatform;
  albumId: string;
  title: string;
  artist: string;
  artists?: MusicArtistRef[];
  cover: string | null;
  publishDate?: string;
  songCount?: number;
  albumType?: string;
}

export interface MusicSearchResponse {
  query: string;
  platform: MusicPlatform | 'all';
  type: MusicSearchType;
  page: number;
  tracks: MusicTrack[];
  artists: MusicArtistSummary[];
  albums: MusicAlbumSummary[];
}

export interface MusicArtistDetail {
  id: string;
  platform: MusicPlatform;
  artistId: string;
  name: string;
  alias?: string;
  avatar: string | null;
  bio: string;
  songCount?: number;
  albumCount?: number;
  hotTracks: MusicTrack[];
  albums: MusicAlbumSummary[];
}

export interface MusicAlbumDetail {
  id: string;
  platform: MusicPlatform;
  albumId: string;
  title: string;
  artist: string;
  artists?: MusicArtistRef[];
  cover: string | null;
  publishDate?: string;
  description: string;
  company?: string;
  albumType?: string;
  tracks: MusicTrack[];
}

export type MusicSourceKind = 'lx' | 'meting' | 'gd' | 'bilibili';

export interface MusicSourceConfig {
  id: string;
  name: string;
  kind: MusicSourceKind;
  url: string;
  enabled: boolean;
  order: number;
  platforms?: string[];
  lastStatus?: 'ok' | 'warn' | 'dead' | 'na';
  lastLatencyMs?: number | null;
  lastNote?: string;
  lastCheckedAt?: number;
}

export interface MusicResolvedAudio {
  url: string;
  playUrl: string;
  sourceId: string;
  sourceName: string;
  requestedQuality: MusicQuality;
  actualQuality: string;
  format: string;
  sizeBytes: number | null;
  latencyMs: number;
  needsProxy: boolean;
  corsOk?: boolean;
  spec?: MusicAudioSpec;
  resolvedPlatform?: string;
}

export interface MusicAlternativeResult {
  sourceId: string;
  sourceName: string;
  ok: boolean;
  quality?: string;
  format?: string;
  sizeBytes?: number | null;
  latencyMs: number;
  host?: string;
  note?: string;
  playUrl?: string;
  rawUrl?: string;
  needsProxy?: boolean;
  corsOk?: boolean;
  spec?: MusicAudioSpec;
}

export interface MusicLyricLine {
  timeMs: number;
  text: string;
  translation?: string;
}

export interface MusicLyricsResult {
  lines: MusicLyricLine[];
  source: string;
}

export interface MusicChartSummary {
  id: string;
  title: string;
  subtitle: string;
  description: string;
  cover: string | null;
  source: 'qq' | 'spotify' | 'apple';
  trackCount?: number;
}

export interface MusicChartDetail extends MusicChartSummary {
  tracks: MusicTrack[];
}

export interface MusicPlaylist {
  id: string;
  name: string;
  cover: string | null;
  origin: string;
  description: string;
  createdAt: number;
  updatedAt: number;
  tracks: MusicTrack[];
  trackCount?: number;
}

export interface MusicHomeResponse {
  preferredQuality: MusicQuality;
  charts: MusicChartSummary[];
  recent: MusicTrack[];
  favorites: MusicTrack[];
  favoritesCount: number;
  playlists: MusicPlaylist[];
  sources: MusicSourceConfig[];
}

export interface MusicImportPreview {
  name: string;
  origin: string;
  cover: string | null;
  description: string;
  tracks: MusicTrack[];
}

export interface MusicRecommendTrack extends MusicTrack {
  reason?: string;
  channels?: string[];
}

export interface MusicDailyRecommendResponse {
  dateKey: string;
  seedSummary: string;
  seedTracks: Array<{ id: string; title: string; artist: string }>;
  tracks: MusicRecommendTrack[];
  generatedAt: number;
}

export interface MusicSimilarResponse {
  seed: { id: string; title: string; artist: string };
  tracks: MusicRecommendTrack[];
  channelsUsed: string[];
}

export interface MusicRoamBatchResponse {
  mode: 'taste' | 'track';
  seedLabel: string;
  tracks: MusicRecommendTrack[];
}

export interface MusicDiscoverPlaylistSummary {
  id: string;
  platform: 'wy' | 'tx';
  rawId: string;
  name: string;
  cover: string | null;
  creator: string;
  description: string;
  playCount?: number;
  trackCount?: number;
  tags: string[];
  copywriter?: string;
}

export interface MusicDiscoverPlaylistDetail extends MusicDiscoverPlaylistSummary {
  tracks: MusicTrack[];
}

export interface MusicDiscoverPlaylistsResponse {
  category: string;
  categories: string[];
  items: MusicDiscoverPlaylistSummary[];
}

export interface MusicAiRadioPreset {
  id: string;
  label: string;
  prompt: string;
  subtitle: string;
}

export interface MusicAiRadioStatus {
  configured: boolean;
  enabled: boolean;
  model: string;
  baseURL: string;
  hasTasteData: boolean;
  presets: MusicAiRadioPreset[];
}

export interface MusicAiRadioResponse {
  id: string;
  prompt: string;
  title: string;
  subtitle: string;
  moodTags: string[];
  usedAi: boolean;
  model?: string;
  notice?: string;
  tracks: MusicRecommendTrack[];
  generatedAt: number;
}
