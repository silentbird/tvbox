export type MusicPlatform = 'tx' | 'wy' | 'kw' | 'bili';

export type MusicQuality = 'flac' | '320k' | '128k';

export type MusicRepeatMode = 'all' | 'one' | 'shuffle';

export type MusicEqPresetId = 'original' | 'vinyl' | 'bass' | 'night';

export interface MusicTrack {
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
