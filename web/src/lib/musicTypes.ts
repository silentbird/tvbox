export type MusicPlatform = 'tx' | 'wy' | 'kw' | 'bili';

export type MusicQuality = 'flac' | '320k' | '128k';

export type MusicRepeatMode = 'all' | 'one' | 'shuffle';

export type MusicEqPresetId = 'original' | 'vinyl' | 'bass' | 'night';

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
