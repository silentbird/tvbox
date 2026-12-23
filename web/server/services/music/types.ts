export type MusicPlatform = 'tx' | 'wy' | 'kw' | 'bili';

export type MusicQuality = 'flac' | '320k' | '128k';

export interface MusicTrack {
  /** 全局唯一 ID，例如 tx:0039MnYb0qxYhV / wy:186016 / kw:228908 / bili:BV1xx:123 */
  id: string;
  platform: MusicPlatform;
  songmid: string;
  mediaMid?: string;
  songId?: string | number;
  title: string;
  artist: string;
  album: string;
  albumMid?: string;
  cover: string | null;
  durationSec: number;
  year?: number;
}

export type MusicSourceKind = 'lx' | 'meting' | 'gd' | 'bilibili';

export interface MusicSourceConfig {
  id: string;
  name: string;
  kind: MusicSourceKind;
  /** 洛雪脚本 URL、HTTP API 根地址或 builtin://bilibili-dash-audio */
  url: string;
  enabled: boolean;
  order: number;
  /** 可选：直接粘贴的洛雪脚本源码 */
  customScript?: string;
  /** 初始化解析出的支持平台列表 */
  platforms?: string[];
  lastStatus?: 'ok' | 'warn' | 'dead' | 'na';
  lastLatencyMs?: number | null;
  lastNote?: string;
  lastCheckedAt?: number;
}

export interface MusicResolvedAudio {
  url: string;
  /** 前端实际播放地址（直连或 /api/music/stream?...） */
  playUrl: string;
  sourceId: string;
  sourceName: string;
  requestedQuality: MusicQuality;
  actualQuality: string;
  format: string;
  sizeBytes: number | null;
  latencyMs: number;
  needsProxy: boolean;
  /** 匹配到的真实平台（例如跨平台走 kw） */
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
}

export interface MusicStoredState {
  preferredQuality: MusicQuality;
  sources: MusicSourceConfig[];
  favorites: MusicTrack[];
  recent: MusicTrack[];
  playlists: MusicPlaylist[];
}
