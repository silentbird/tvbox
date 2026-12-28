import crypto from 'node:crypto';
import { MemberSection } from './accounts.js';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_EPG_URLS } from './live/epg.js';
import { buildDefaultIptvSettings } from './live/iptvPresets.js';
import type { IptvSettings, IptvSourceConfig, IptvSourceType } from './live/iptvTypes.js';
import type {
  LiveDualPreset,
  LiveFavoriteItem,
  LiveMultiPreset,
  LiveSettings,
} from './live/types.js';
import type {
  AIMatchSettings,
  DanmakuSettings,
  DanmakuShowBinding,
  DanmakuSourceConfig,
  FavoriteItem,
  JarBridgeSettings,
  PanSouSettings,
  RatingsSettings,
  SitePrefs,
  SiteSearchPolicy,
  SkipConfig,
  StoredState,
  SubscriptionSource,
  TMDBMediaType,
  TMDBSettings,
  WatchHistoryItem,
  WatchStatus,
  WatchStatusSettings,
} from '../types.js';

const DATA_DIR = path.resolve(process.env.TVBOX_DATA_DIR || path.join(process.cwd(), 'data'));
const STATE_FILE = path.join(DATA_DIR, 'state.json');

const DEFAULT_TMDB_SETTINGS: TMDBSettings = {
  enabled: true,
  apiKey: '',
  proxy: '',
  language: 'zh-CN',
  overrides: {},
  episodeOverrides: {},
};

const DEFAULT_AI_SETTINGS: AIMatchSettings = {
  enabled: false,
  baseURL: '',
  apiKey: '',
  model: '',
};

const DEFAULT_RATINGS_SETTINGS: RatingsSettings = {
  enabled: true,
  omdbApiKey: '',
  mdblistApiKey: '',
};

export const DEFAULT_SITE_SEARCH_POLICY: SiteSearchPolicy = {
  curatedFirst: false,
  curatedLimit: 120,
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownHours: 72,
  autoProbeEnabled: false,
  autoProbeIntervalHours: 72,
  autoProbeHour: 4,
  autoProbeMode: 'deep',
  autoProbeScope: 'enabled',
  autoProbeAutoDisableFailed: false,
};

function normalizeSiteSearchPolicy(raw?: Partial<SiteSearchPolicy> | null): SiteSearchPolicy {
  const limitRaw = Number(raw?.curatedLimit);
  const thresholdRaw = Number(raw?.circuitBreakerThreshold);
  const cooldownRaw = Number(raw?.circuitBreakerCooldownHours);
  const intervalRaw = Number(raw?.autoProbeIntervalHours);
  const hourRaw = Number(raw?.autoProbeHour);
  const mode =
    raw?.autoProbeMode === 'home' || raw?.autoProbeMode === 'quick' || raw?.autoProbeMode === 'deep'
      ? raw.autoProbeMode
      : DEFAULT_SITE_SEARCH_POLICY.autoProbeMode;
  const scope =
    raw?.autoProbeScope === 'all' || raw?.autoProbeScope === 'enabled' || raw?.autoProbeScope === 'jar'
      ? raw.autoProbeScope
      : DEFAULT_SITE_SEARCH_POLICY.autoProbeScope;
  return {
    curatedFirst:
      typeof raw?.curatedFirst === 'boolean'
        ? raw.curatedFirst
        : DEFAULT_SITE_SEARCH_POLICY.curatedFirst,
    curatedLimit: Number.isFinite(limitRaw)
      ? Math.max(20, Math.min(1000, Math.round(limitRaw)))
      : DEFAULT_SITE_SEARCH_POLICY.curatedLimit,
    circuitBreakerThreshold: Number.isFinite(thresholdRaw)
      ? Math.max(0, Math.min(20, Math.round(thresholdRaw)))
      : DEFAULT_SITE_SEARCH_POLICY.circuitBreakerThreshold,
    circuitBreakerCooldownHours: Number.isFinite(cooldownRaw)
      ? Math.max(1, Math.min(720, Math.round(cooldownRaw)))
      : DEFAULT_SITE_SEARCH_POLICY.circuitBreakerCooldownHours,
    autoProbeEnabled:
      typeof raw?.autoProbeEnabled === 'boolean'
        ? raw.autoProbeEnabled
        : DEFAULT_SITE_SEARCH_POLICY.autoProbeEnabled,
    autoProbeIntervalHours: Number.isFinite(intervalRaw)
      ? Math.max(6, Math.min(720, Math.round(intervalRaw)))
      : DEFAULT_SITE_SEARCH_POLICY.autoProbeIntervalHours,
    autoProbeHour: Number.isFinite(hourRaw)
      ? Math.max(0, Math.min(23, Math.round(hourRaw)))
      : DEFAULT_SITE_SEARCH_POLICY.autoProbeHour,
    autoProbeMode: mode,
    autoProbeScope: scope,
    autoProbeAutoDisableFailed:
      typeof raw?.autoProbeAutoDisableFailed === 'boolean'
        ? raw.autoProbeAutoDisableFailed
        : DEFAULT_SITE_SEARCH_POLICY.autoProbeAutoDisableFailed,
  };
}

const DEFAULT_SITE_PREFS: SitePrefs = {
  disabledKeys: [],
  pinnedKeys: [],
  searchPolicy: { ...DEFAULT_SITE_SEARCH_POLICY },
};

function resolveEnvJarBridgeUrl(): string {
  const raw = (process.env.JAR_BRIDGE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  // macOS 本机非 Docker 环境下忽略默认的 Docker 内网 redroid 地址，避免误配覆盖本机模拟器模式
  if (process.platform === 'darwin' && /^https?:\/\/redroid(?::\d+)?$/i.test(raw)) {
    return '';
  }
  return raw;
}

const ENV_JAR_BRIDGE_URL = resolveEnvJarBridgeUrl();

const DEFAULT_JAR_BRIDGE_SETTINGS: JarBridgeSettings = {
  enabled: Boolean(ENV_JAR_BRIDGE_URL),
  mode: ENV_JAR_BRIDGE_URL ? 'external' : 'emulator',
  externalUrl: ENV_JAR_BRIDGE_URL,
  avdName: 'tvbox_bridge',
  memoryMb: 1024,
  idleShutdownMinutes: 20,
  autoStart: true,
};

const ENV_PANSOU_URL = (process.env.PANSOU_URL || '').trim().replace(/\/+$/, '');
const ALLOWED_PANSOU_CLOUDS = new Set(['quark', 'baidu', 'uc', 'aliyun', 'xunlei', '115', '123']);

const DEFAULT_PANSOU_SETTINGS: PanSouSettings = {
  enabled: Boolean(ENV_PANSOU_URL),
  baseUrl: ENV_PANSOU_URL,
  token: (process.env.PANSOU_TOKEN || '').trim(),
  username: (process.env.PANSOU_USERNAME || '').trim(),
  password: (process.env.PANSOU_PASSWORD || '').trim(),
  cloudTypes: ['quark', 'baidu'],
};

const DEFAULT_DANMAKU_SETTINGS: DanmakuSettings = {
  enabled: true,
  opacity: 0.85,
  fontSize: 22,
  speed: 7,
  area: 50,
  apiBase: '',
  activeSourceId: 'auto',
  customSources: [],
  bindings: {},
};

const DEFAULT_SKIP_CONFIG: SkipConfig = {
  introSec: 0,
  outroSec: 0,
  autoNext: true,
};

const DEFAULT_WATCH_STATUS_SETTINGS: WatchStatusSettings = {
  autoMarkWatching: true,
  autoMarkWatched: true,
};

const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  bilibiliCookie: '',
  douyinCookie: '',
  defaultBaseBuffer: 3,
};

function normalizeLiveSettings(raw: Partial<LiveSettings> | undefined): LiveSettings {
  const buf = raw?.defaultBaseBuffer;
  return {
    bilibiliCookie: typeof raw?.bilibiliCookie === 'string' ? raw.bilibiliCookie.trim().slice(0, 4096) : '',
    douyinCookie: typeof raw?.douyinCookie === 'string' ? raw.douyinCookie.trim().slice(0, 4096) : '',
    defaultBaseBuffer: buf === 5 || buf === 8 ? buf : 3,
  };
}

function isValidIptvSourceType(v: unknown): v is IptvSourceType {
  return v === 'm3u' || v === 'txt' || v === 'tvbox_lives' || v === 'inline';
}

function sanitizeIptvSources(raw: unknown): IptvSourceConfig[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: IptvSourceConfig[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<IptvSourceConfig>;
    const type: IptvSourceType = isValidIptvSourceType(s.type) ? s.type : 'm3u';
    const url = typeof s.url === 'string' ? s.url.trim().slice(0, 2048) : '';
    const content = typeof s.content === 'string' ? s.content.slice(0, 2_000_000) : undefined;
    if (type !== 'inline' && !/^https?:\/\//i.test(url)) continue;
    if (type === 'inline' && !content?.trim()) continue;
    const id =
      typeof s.id === 'string' && s.id.trim()
        ? s.id.trim().slice(0, 64)
        : `iptv_${crypto.createHash('md5').update(url || content || String(out.length)).digest('hex').slice(0, 10)}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const headers: Record<string, string> = {};
    if (s.headers && typeof s.headers === 'object') {
      for (const [k, v] of Object.entries(s.headers)) {
        if (typeof v === 'string' && k.trim() && v.trim()) {
          headers[k.trim().slice(0, 64)] = v.trim().slice(0, 512);
        }
      }
    }
    out.push({
      id,
      name:
        typeof s.name === 'string' && s.name.trim()
          ? s.name.trim().slice(0, 80)
          : url || '自定义 IPTV 源',
      type,
      url: url || `inline://${id}`,
      ...(content !== undefined ? { content } : {}),
      ...(typeof s.epgUrl === 'string' && /^https?:\/\//i.test(s.epgUrl.trim())
        ? { epgUrl: s.epgUrl.trim().slice(0, 1024) }
        : {}),
      enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
      ...(typeof s.ua === 'string' && s.ua.trim() ? { ua: s.ua.trim().slice(0, 256) } : {}),
      ...(typeof s.referer === 'string' && s.referer.trim()
        ? { referer: s.referer.trim().slice(0, 512) }
        : {}),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
      ...(typeof s.presetId === 'string' && s.presetId.trim() ? { presetId: s.presetId.trim() } : {}),
      ...(typeof s.repoUrl === 'string' && /^https?:\/\//i.test(s.repoUrl.trim())
        ? { repoUrl: s.repoUrl.trim() }
        : {}),
      ...(typeof s.starsLabel === 'string' && s.starsLabel.trim()
        ? { starsLabel: s.starsLabel.trim().slice(0, 32) }
        : {}),
      ...(typeof s.builtin === 'boolean' ? { builtin: s.builtin } : {}),
    });
    if (out.length >= 40) break;
  }
  return out;
}

function normalizeIptvSettings(raw: Partial<IptvSettings> | undefined): IptvSettings {
  if (!raw || typeof raw !== 'object') {
    return buildDefaultIptvSettings();
  }
  const hasExplicitSources = Array.isArray(raw.sources);
  const sources = hasExplicitSources
    ? sanitizeIptvSources(raw.sources)
    : buildDefaultIptvSettings().sources;
  const epgUrls = Array.isArray(raw.epgUrls)
    ? Array.from(
        new Set(
          raw.epgUrls
            .filter((u): u is string => typeof u === 'string')
            .map(u => u.trim())
            .filter(u => /^https?:\/\//i.test(u)),
        ),
      ).slice(0, 10)
    : [...DEFAULT_EPG_URLS];
  return {
    sources,
    epgUrls: epgUrls.length > 0 ? epgUrls : [...DEFAULT_EPG_URLS],
    autoSyncTvboxLives:
      typeof raw.autoSyncTvboxLives === 'boolean' ? raw.autoSyncTvboxLives : true,
    hideIpv6: typeof raw.hideIpv6 === 'boolean' ? raw.hideIpv6 : false,
  };
}

function sanitizeLiveFavorites(raw: unknown): LiveFavoriteItem[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LiveFavoriteItem[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Partial<LiveFavoriteItem>;
    const platform = f.platform;
    if (
      platform !== 'bilibili' &&
      platform !== 'huya' &&
      platform !== 'douyu' &&
      platform !== 'douyin' &&
      platform !== 'iptv' &&
      platform !== 'direct'
    ) {
      continue;
    }
    const roomId = typeof f.roomId === 'string' ? f.roomId.trim() : '';
    if (!roomId) continue;
    const id = `${platform}:${roomId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      platform,
      roomId,
      anchorName: typeof f.anchorName === 'string' && f.anchorName.trim() ? f.anchorName.trim().slice(0, 100) : roomId,
      avatar: typeof f.avatar === 'string' ? f.avatar.trim().slice(0, 1024) : '',
      title: typeof f.title === 'string' ? f.title.trim().slice(0, 200) : '',
      addedAt: typeof f.addedAt === 'number' && Number.isFinite(f.addedAt) ? f.addedAt : Date.now(),
    });
  }
  return out.slice(0, 200);
}

function sanitizeLiveDualPresets(raw: unknown): LiveDualPreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LiveDualPreset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<LiveDualPreset>;
    if (!p.id || !p.name || !p.roomA?.roomId || !p.roomB?.roomId || !p.mix) continue;
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p as LiveDualPreset);
  }
  return out.slice(0, 50);
}

function sanitizeLiveMultiPresets(raw: unknown): LiveMultiPreset[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: LiveMultiPreset[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Partial<LiveMultiPreset>;
    if (!p.id || !p.name || !Array.isArray(p.slots)) continue;
    if (seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p as LiveMultiPreset);
  }
  return out.slice(0, 50);
}

const DEFAULT_SITE_NAME = (process.env.TVBOX_SITE_NAME || '').trim() || 'CineBox';

const DEFAULT_STATE: StoredState = {
  siteName: DEFAULT_SITE_NAME,
  apiUrl: '',
  currentSiteKey: null,
  apiHistory: [],
  subscriptions: [],
  searchHistory: [],
  watchHistory: [],
  favorites: [],
  tmdb: { ...DEFAULT_TMDB_SETTINGS },
  ratings: { ...DEFAULT_RATINGS_SETTINGS },
  aiMatch: { ...DEFAULT_AI_SETTINGS },
  sitePrefs: {
    disabledKeys: [],
    pinnedKeys: [],
    searchPolicy: { ...DEFAULT_SITE_SEARCH_POLICY },
  },
  jarBridge: { ...DEFAULT_JAR_BRIDGE_SETTINGS },
  panSou: { ...DEFAULT_PANSOU_SETTINGS, cloudTypes: [...DEFAULT_PANSOU_SETTINGS.cloudTypes] },
  danmaku: { ...DEFAULT_DANMAKU_SETTINGS },
  skipConfigs: {},
  watchStatusSettings: { ...DEFAULT_WATCH_STATUS_SETTINGS },
  liveFavorites: [],
  liveDualPresets: [],
  liveMultiPresets: [],
  liveSettings: { ...DEFAULT_LIVE_SETTINGS },
  iptvSettings: buildDefaultIptvSettings(),
};

function normalizeJarBridgeSettings(
  raw: Partial<JarBridgeSettings> | undefined,
): JarBridgeSettings {
  if (!raw && ENV_JAR_BRIDGE_URL) {
    return { ...DEFAULT_JAR_BRIDGE_SETTINGS };
  }
  const mode = raw?.mode === 'external' ? 'external' : raw?.mode === 'emulator' ? 'emulator' : DEFAULT_JAR_BRIDGE_SETTINGS.mode;
  const mem = Number(raw?.memoryMb ?? DEFAULT_JAR_BRIDGE_SETTINGS.memoryMb);
  const idle = Number(raw?.idleShutdownMinutes ?? DEFAULT_JAR_BRIDGE_SETTINGS.idleShutdownMinutes);
  const rawExtUrl = typeof raw?.externalUrl === 'string' ? raw.externalUrl.trim().replace(/\/+$/, '') : '';
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_JAR_BRIDGE_SETTINGS.enabled,
    mode,
    externalUrl: rawExtUrl || ENV_JAR_BRIDGE_URL,
    avdName:
      typeof raw?.avdName === 'string' && raw.avdName.trim()
        ? raw.avdName.trim().slice(0, 64)
        : DEFAULT_JAR_BRIDGE_SETTINGS.avdName,
    memoryMb: Number.isFinite(mem) ? Math.min(4096, Math.max(768, Math.round(mem))) : 1024,
    idleShutdownMinutes: Number.isFinite(idle) ? Math.min(240, Math.max(0, Math.round(idle))) : 20,
    autoStart: typeof raw?.autoStart === 'boolean' ? raw.autoStart : DEFAULT_JAR_BRIDGE_SETTINGS.autoStart,
  };
}

function normalizePanSouSettings(raw: Partial<PanSouSettings> | undefined): PanSouSettings {
  if (!raw) {
    return {
      ...DEFAULT_PANSOU_SETTINGS,
      cloudTypes: [...DEFAULT_PANSOU_SETTINGS.cloudTypes],
    };
  }
  const baseUrl =
    typeof raw.baseUrl === 'string'
      ? raw.baseUrl.trim().replace(/\/+$/, '')
      : DEFAULT_PANSOU_SETTINGS.baseUrl;
  const rawClouds = Array.isArray(raw.cloudTypes) ? raw.cloudTypes : DEFAULT_PANSOU_SETTINGS.cloudTypes;
  const cloudTypes: string[] = [];
  for (const c of rawClouds) {
    const key = String(c ?? '').trim().toLowerCase();
    if (ALLOWED_PANSOU_CLOUDS.has(key) && !cloudTypes.includes(key)) {
      cloudTypes.push(key);
    }
  }
  return {
    enabled:
      typeof raw.enabled === 'boolean'
        ? raw.enabled
        : Boolean(baseUrl || DEFAULT_PANSOU_SETTINGS.enabled),
    baseUrl: baseUrl || ENV_PANSOU_URL,
    token: typeof raw.token === 'string' ? raw.token.trim() : DEFAULT_PANSOU_SETTINGS.token,
    username: typeof raw.username === 'string' ? raw.username.trim() : DEFAULT_PANSOU_SETTINGS.username,
    password: typeof raw.password === 'string' ? raw.password.trim() : DEFAULT_PANSOU_SETTINGS.password,
    cloudTypes: cloudTypes.length > 0 ? cloudTypes : ['quark', 'baidu'],
  };
}

function normalizeWatchStatusSettings(
  raw: Partial<WatchStatusSettings> | undefined,
): WatchStatusSettings {
  return {
    autoMarkWatching:
      typeof raw?.autoMarkWatching === 'boolean'
        ? raw.autoMarkWatching
        : DEFAULT_WATCH_STATUS_SETTINGS.autoMarkWatching,
    autoMarkWatched:
      typeof raw?.autoMarkWatched === 'boolean'
        ? raw.autoMarkWatched
        : DEFAULT_WATCH_STATUS_SETTINGS.autoMarkWatched,
  };
}

function isValidWatchStatus(val: unknown): val is WatchStatus {
  return val === 'want' || val === 'watching' || val === 'watched';
}

function normalizePersonalRating(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(Math.min(10, Math.max(1, n)));
}

function normalizeNote(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 300);
  return trimmed || undefined;
}

function normalizeTotalEpisodes(raw: unknown): number | undefined {
  if (raw === null || raw === undefined || raw === '') return undefined;
  const n = Math.round(Number(raw));
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

function inferFavoriteMediaType(f: {
  tmdbType?: TMDBMediaType;
  mediaType?: TMDBMediaType;
  totalEpisodes?: number | null;
  vodRemarks?: string;
}): TMDBMediaType | undefined {
  if (f.tmdbType === 'movie' || f.tmdbType === 'tv') return f.tmdbType;
  if (f.mediaType === 'movie' || f.mediaType === 'tv') return f.mediaType;
  if (typeof f.totalEpisodes === 'number' && f.totalEpisodes > 1) return 'tv';
  if (f.vodRemarks && /更新至|全\d+[集期]|第\d+[集期季]/.test(f.vodRemarks)) return 'tv';
  return undefined;
}

function inferLegacyStatus(
  raw: Partial<FavoriteItem>,
  historyList: WatchHistoryItem[],
): WatchStatus {
  if (isValidWatchStatus(raw.status)) return raw.status;
  const id = raw.id || (raw.siteKey && raw.vodId ? `${raw.siteKey}_${raw.vodId}` : '');
  const hit = historyList.find(
    h =>
      (id && h.id === id) ||
      Boolean(raw.tmdbType && raw.tmdbId && h.tmdbType === raw.tmdbType && h.tmdbId === raw.tmdbId),
  );
  if (!hit) return 'want';
  const mediaType = inferFavoriteMediaType(raw);
  if (mediaType === 'movie' && hit.duration > 0 && hit.progress >= hit.duration * 0.9) {
    return 'watched';
  }
  return 'watching';
}

function sanitizeWatchHistory(raw: unknown): WatchHistoryItem[] {
  if (!Array.isArray(raw)) return [];
  const valid = raw
    .filter(
      (h): h is WatchHistoryItem =>
        Boolean(
          h &&
            typeof h === 'object' &&
            typeof (h as Partial<WatchHistoryItem>).siteKey === 'string' &&
            typeof (h as Partial<WatchHistoryItem>).vodId === 'string' &&
            typeof (h as Partial<WatchHistoryItem>).vodName === 'string',
        ),
    )
    .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));

  const out: WatchHistoryItem[] = [];
  const seenIds = new Set<string>();
  const seenTmdb = new Set<string>();

  for (const h of valid) {
    const id = typeof h.id === 'string' && h.id.trim() ? h.id.trim() : `${h.siteKey}_${h.vodId}`;
    const tmdbType = h.tmdbType === 'movie' || h.tmdbType === 'tv' ? h.tmdbType : undefined;
    const tmdbId = Number.isFinite(h.tmdbId) ? Number(h.tmdbId) : undefined;
    const tmdbSeason = Number.isFinite(h.tmdbSeason) ? Number(h.tmdbSeason) : undefined;
    const tmdbKey = tmdbType && tmdbId ? `${tmdbType}:${tmdbId}` : null;

    if (seenIds.has(id) || (tmdbKey && seenTmdb.has(tmdbKey))) continue;
    seenIds.add(id);
    if (tmdbKey) seenTmdb.add(tmdbKey);

    out.push({
      ...h,
      id,
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
    });
    if (out.length >= 200) break;
  }

  return out;
}

function sanitizeFavorites(raw: unknown, historyList: WatchHistoryItem[]): FavoriteItem[] {
  if (!Array.isArray(raw)) return [];
  const out: FavoriteItem[] = [];
  const seenIds = new Set<string>();
  const seenTmdb = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const f = item as Partial<FavoriteItem>;
    if (typeof f.siteKey !== 'string' || typeof f.vodId !== 'string' || typeof f.vodName !== 'string') {
      continue;
    }
    const id = typeof f.id === 'string' && f.id.trim() ? f.id.trim() : `${f.siteKey}_${f.vodId}`;
    const tmdbType = f.tmdbType === 'movie' || f.tmdbType === 'tv' ? f.tmdbType : undefined;
    const tmdbId = Number.isFinite(f.tmdbId) ? Number(f.tmdbId) : undefined;
    const tmdbSeason = Number.isFinite(f.tmdbSeason) ? Number(f.tmdbSeason) : undefined;
    const tmdbKey = tmdbType && tmdbId ? `${tmdbType}:${tmdbId}` : null;

    if (seenIds.has(id) || (tmdbKey && seenTmdb.has(tmdbKey))) continue;
    seenIds.add(id);
    if (tmdbKey) seenTmdb.add(tmdbKey);

    const createdAt =
      typeof f.createdAt === 'number' && Number.isFinite(f.createdAt) ? f.createdAt : Date.now();
    const updatedAt =
      typeof f.updatedAt === 'number' && Number.isFinite(f.updatedAt) ? f.updatedAt : createdAt;

    out.push({
      id,
      siteKey: f.siteKey,
      siteName: typeof f.siteName === 'string' ? f.siteName : undefined,
      vodId: f.vodId,
      vodName: f.vodName,
      vodPic: typeof f.vodPic === 'string' ? f.vodPic : undefined,
      vodRemarks: typeof f.vodRemarks === 'string' ? f.vodRemarks : undefined,
      status: inferLegacyStatus(f, historyList),
      personalRating: normalizePersonalRating(f.personalRating),
      note: normalizeNote(f.note),
      mediaType: inferFavoriteMediaType(f),
      totalEpisodes: normalizeTotalEpisodes(f.totalEpisodes),
      createdAt,
      updatedAt,
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
    });
    if (out.length >= 500) break;
  }

  return out;
}

function normalizeSkipConfig(raw: Partial<SkipConfig> | undefined): SkipConfig {
  return {
    introSec: Math.round(clamp(Number(raw?.introSec ?? 0), 0, 1800, 0)),
    outroSec: Math.round(clamp(Number(raw?.outroSec ?? 0), 0, 1800, 0)),
    autoNext: typeof raw?.autoNext === 'boolean' ? raw.autoNext : true,
  };
}

function sanitizeSkipConfigs(raw: unknown): Record<string, SkipConfig> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, SkipConfig> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    out[k] = normalizeSkipConfig(v as Partial<SkipConfig>);
  }
  return out;
}

const MAX_DISABLED_SITE_KEYS = 20_000;
const MAX_PINNED_SITE_KEYS = 5_000;

/** 站点 key 可能带有原始订阅里的前导/尾随空格（如 " 在线┃直播2"），清洗时仅剔除纯空白串，不能 trim 改写原值 */
function sanitizeExactKeyList(raw: unknown, max: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string' || item.trim().length === 0) continue;
    if (seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (out.length >= max) break;
  }
  return out;
}

function sanitizeStringList(raw: unknown, max = 500): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= max) break;
  }
  return out;
}

function clamp(n: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function sanitizeCustomSources(raw: unknown): DanmakuSourceConfig[] {
  if (!Array.isArray(raw)) return [];
  const out: DanmakuSourceConfig[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<DanmakuSourceConfig>;
    const apiBase = typeof obj.apiBase === 'string' ? obj.apiBase.trim().replace(/\/+$/, '') : '';
    if (!apiBase || !/^https?:\/\//i.test(apiBase)) continue;
    const urlKey = apiBase.toLowerCase();
    if (seenUrls.has(urlKey)) continue;
    seenUrls.add(urlKey);
    let id =
      typeof obj.id === 'string' && obj.id.trim()
        ? obj.id.trim()
        : `custom-${crypto.createHash('md5').update(urlKey).digest('hex').slice(0, 8)}`;
    if (id === 'auto' || id === 'catnode' || id === 'public' || seenIds.has(id)) {
      id = `custom-${crypto.createHash('md5').update(`${urlKey}:${out.length}`).digest('hex').slice(0, 8)}`;
    }
    seenIds.add(id);
    const name =
      typeof obj.name === 'string' && obj.name.trim()
        ? obj.name.trim().slice(0, 40)
        : `自定义源 ${out.length + 1}`;
    out.push({
      id,
      name,
      apiBase,
      enabled: typeof obj.enabled === 'boolean' ? obj.enabled : true,
    });
    if (out.length >= 20) break;
  }
  return out;
}

function sanitizeDanmakuBindings(raw: unknown): Record<string, DanmakuShowBinding> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const entries: Array<[string, DanmakuShowBinding]> = [];
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!key || !value || typeof value !== 'object' || Array.isArray(value)) continue;
    const obj = value as Partial<DanmakuShowBinding>;
    if (
      typeof obj.providerId !== 'string' ||
      !obj.providerId.trim() ||
      typeof obj.animeId !== 'string' ||
      !obj.animeId.trim() ||
      typeof obj.animeTitle !== 'string' ||
      !obj.animeTitle.trim()
    ) {
      continue;
    }
    entries.push([
      key,
      {
        providerId: obj.providerId.trim(),
        providerLabel:
          typeof obj.providerLabel === 'string' && obj.providerLabel.trim()
            ? obj.providerLabel.trim()
            : obj.providerId.trim(),
        animeId: obj.animeId.trim(),
        animeTitle: obj.animeTitle.trim(),
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : Date.now(),
      },
    ]);
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  return Object.fromEntries(entries.slice(0, 200));
}

function normalizeDanmakuSettings(raw: Partial<DanmakuSettings> | undefined): DanmakuSettings {
  const areaCandidate = Number(raw?.area ?? DEFAULT_DANMAKU_SETTINGS.area);
  const allowedAreas = [25, 50, 75, 100];
  const area = allowedAreas.includes(areaCandidate) ? areaCandidate : DEFAULT_DANMAKU_SETTINGS.area;
  const legacyApiBase = typeof raw?.apiBase === 'string' ? raw.apiBase.trim().replace(/\/+$/, '') : '';
  let customSources = sanitizeCustomSources(raw?.customSources);
  if (customSources.length === 0 && legacyApiBase && /^https?:\/\//i.test(legacyApiBase)) {
    customSources = [
      {
        id: 'custom-default',
        name: '自定义弹幕库',
        apiBase: legacyApiBase,
        enabled: true,
      },
    ];
  }
  const firstEnabledCustom = customSources.find(s => s.enabled)?.apiBase ?? '';
  const rawActive = typeof raw?.activeSourceId === 'string' ? raw.activeSourceId.trim() : 'auto';
  const validSourceIds = new Set(['auto', 'catnode', 'public', ...customSources.map(s => s.id)]);
  const activeSourceId = validSourceIds.has(rawActive) ? rawActive : 'auto';
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_DANMAKU_SETTINGS.enabled,
    opacity: Number(clamp(Number(raw?.opacity ?? DEFAULT_DANMAKU_SETTINGS.opacity), 0.1, 1, 0.85).toFixed(2)),
    fontSize: Math.round(clamp(Number(raw?.fontSize ?? DEFAULT_DANMAKU_SETTINGS.fontSize), 14, 36, 22)),
    speed: Math.round(clamp(Number(raw?.speed ?? DEFAULT_DANMAKU_SETTINGS.speed), 1, 10, 7)),
    area,
    apiBase: firstEnabledCustom || legacyApiBase,
    activeSourceId,
    customSources,
    bindings: sanitizeDanmakuBindings(raw?.bindings),
  };
}

function inferSubscriptionName(url: string): string {
  try {
    const cleaned = url.split(';pk;')[0].trim();
    const u = new URL(/^https?:\/\//i.test(cleaned) ? cleaned : `https://${cleaned}`);
    const host = u.hostname.replace(/^www\./i, '');
    const seg = u.pathname
      .split('/')
      .filter(Boolean)
      .slice(-2)
      .join('/');
    if (!seg) return host;
    const decoded = decodeURIComponent(seg);
    return `${host}/${decoded}`.slice(0, 48);
  } catch {
    return url.slice(0, 48) || '未命名订阅';
  }
}

function sanitizeSubscriptions(raw: unknown): SubscriptionSource[] {
  if (!Array.isArray(raw)) return [];
  const out: SubscriptionSource[] = [];
  const seenUrls = new Set<string>();
  const seenIds = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Partial<SubscriptionSource>;
    const url = typeof s.url === 'string' ? s.url.trim() : '';
    if (!url) continue;
    const urlKey = url.toLowerCase();
    if (seenUrls.has(urlKey)) continue;
    seenUrls.add(urlKey);
    const id =
      typeof s.id === 'string' && s.id.trim() && !seenIds.has(s.id.trim())
        ? s.id.trim()
        : `sub_${crypto.createHash('md5').update(url).digest('hex').slice(0, 10)}`;
    seenIds.add(id);
    const name =
      typeof s.name === 'string' && s.name.trim()
        ? s.name.trim().slice(0, 60)
        : inferSubscriptionName(url);
    out.push({
      id,
      name,
      url,
      enabled: typeof s.enabled === 'boolean' ? s.enabled : true,
      sourceType:
        s.sourceType === 'catnode' ||
        s.sourceType === 'json' ||
        s.sourceType === 'config-center' ||
        s.sourceType === 'multi-repo'
          ? s.sourceType
          : 'unknown',
      siteCount: typeof s.siteCount === 'number' && Number.isFinite(s.siteCount) ? s.siteCount : undefined,
      executableCount:
        typeof s.executableCount === 'number' && Number.isFinite(s.executableCount)
          ? s.executableCount
          : undefined,
      lastSyncAt: typeof s.lastSyncAt === 'number' && Number.isFinite(s.lastSyncAt) ? s.lastSyncAt : null,
      lastError: typeof s.lastError === 'string' ? s.lastError : null,
    });
  }
  return out.slice(0, 80);
}

type ViewerState = Pick<StoredState,
  'searchHistory' | 'watchHistory' | 'favorites' | 'watchStatusSettings' | 'skipConfigs' |
  'danmaku' | 'liveFavorites' | 'liveDualPresets' | 'liveMultiPresets'
> & { tmdb: Pick<TMDBSettings, 'overrides' | 'episodeOverrides'> };

const memberViewer = new MemberSection<ViewerState>('viewer', () => ({
  searchHistory: [], watchHistory: [], favorites: [], skipConfigs: {},
  watchStatusSettings: { ...DEFAULT_WATCH_STATUS_SETTINGS },
  danmaku: structuredClone(DEFAULT_DANMAKU_SETTINGS),
  liveFavorites: [], liveDualPresets: [], liveMultiPresets: [], tmdb: { overrides: {}, episodeOverrides: {} },
}));

class StoreService {
  private state: StoredState;
  private saveTimer: NodeJS.Timeout | null = null;
  private dirty = false;

  constructor() {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    this.state = this.loadFromDisk();
    process.on('exit', () => this.flushSync());
  }

  get dataDir(): string {
    return DATA_DIR;
  }

  private loadFromDisk(): StoredState {
    try {
      if (!fs.existsSync(STATE_FILE)) {
        return { ...DEFAULT_STATE };
      }
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredState>;
      const rawTmdb = (parsed.tmdb ?? {}) as Partial<TMDBSettings>;
      const rawRatings = (parsed.ratings ?? {}) as Partial<RatingsSettings>;
      const rawAi = (parsed.aiMatch ?? {}) as Partial<AIMatchSettings>;
      const rawSitePrefs = (parsed.sitePrefs ?? {}) as Partial<SitePrefs>;
      const rawDanmaku = (parsed.danmaku ?? {}) as Partial<DanmakuSettings>;
      const lang =
        rawTmdb.language === 'zh-TW' || rawTmdb.language === 'en-US' ? rawTmdb.language : 'zh-CN';
      const watchHistory = sanitizeWatchHistory(parsed.watchHistory);
      return {
        siteName:
          typeof parsed.siteName === 'string' && parsed.siteName.trim()
            ? parsed.siteName.trim().slice(0, 32)
            : DEFAULT_SITE_NAME,
        apiUrl: typeof parsed.apiUrl === 'string' ? parsed.apiUrl : '',
        currentSiteKey: typeof parsed.currentSiteKey === 'string' ? parsed.currentSiteKey : null,
        apiHistory: Array.isArray(parsed.apiHistory) ? parsed.apiHistory : [],
        subscriptions: sanitizeSubscriptions(parsed.subscriptions),
        searchHistory: Array.isArray(parsed.searchHistory) ? parsed.searchHistory : [],
        watchHistory,
        favorites: sanitizeFavorites(parsed.favorites, watchHistory),
        tmdb: {
          enabled: typeof rawTmdb.enabled === 'boolean' ? rawTmdb.enabled : true,
          apiKey: typeof rawTmdb.apiKey === 'string' ? rawTmdb.apiKey : '',
          proxy: typeof rawTmdb.proxy === 'string' ? rawTmdb.proxy : '',
          language: lang,
          overrides:
            rawTmdb.overrides && typeof rawTmdb.overrides === 'object' && !Array.isArray(rawTmdb.overrides)
              ? { ...rawTmdb.overrides }
              : {},
          episodeOverrides:
            rawTmdb.episodeOverrides &&
            typeof rawTmdb.episodeOverrides === 'object' &&
            !Array.isArray(rawTmdb.episodeOverrides)
              ? { ...rawTmdb.episodeOverrides }
              : {},
        },
        ratings: {
          enabled: typeof rawRatings.enabled === 'boolean' ? rawRatings.enabled : true,
          omdbApiKey: typeof rawRatings.omdbApiKey === 'string' ? rawRatings.omdbApiKey.trim() : '',
          mdblistApiKey: typeof rawRatings.mdblistApiKey === 'string' ? rawRatings.mdblistApiKey.trim() : '',
        },
        aiMatch: {
          enabled: typeof rawAi.enabled === 'boolean' ? rawAi.enabled : false,
          baseURL: typeof rawAi.baseURL === 'string' ? rawAi.baseURL : '',
          apiKey: typeof rawAi.apiKey === 'string' ? rawAi.apiKey : '',
          model: typeof rawAi.model === 'string' ? rawAi.model : '',
        },
        sitePrefs: {
          disabledKeys: sanitizeExactKeyList(rawSitePrefs.disabledKeys, MAX_DISABLED_SITE_KEYS),
          pinnedKeys: sanitizeExactKeyList(rawSitePrefs.pinnedKeys, MAX_PINNED_SITE_KEYS),
          searchPolicy: normalizeSiteSearchPolicy(rawSitePrefs.searchPolicy),
        },
        jarBridge: normalizeJarBridgeSettings(parsed.jarBridge),
        panSou: normalizePanSouSettings(parsed.panSou),
        danmaku: normalizeDanmakuSettings(rawDanmaku),
        skipConfigs: sanitizeSkipConfigs(parsed.skipConfigs),
        watchStatusSettings: normalizeWatchStatusSettings(parsed.watchStatusSettings),
        liveFavorites: sanitizeLiveFavorites(parsed.liveFavorites),
        liveDualPresets: sanitizeLiveDualPresets(parsed.liveDualPresets),
        liveMultiPresets: sanitizeLiveMultiPresets(parsed.liveMultiPresets),
        liveSettings: normalizeLiveSettings(parsed.liveSettings),
        iptvSettings: normalizeIptvSettings(parsed.iptvSettings),
      };
    } catch (err) {
      console.warn('[store] 读取 state.json 失败，使用默认状态:', err);
      return { ...DEFAULT_STATE };
    }
  }

  private writeDiskAtomic(): void {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmp = `${STATE_FILE}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
      this.dirty = false;
    } catch (err) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore cleanup error
      }
      throw err;
    }
  }

  private save(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.writeDiskAtomic();
  }

  private scheduleSave(delayMs = 300): void {
    this.dirty = true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
    }
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      if (this.dirty) {
        try {
          this.writeDiskAtomic();
        } catch (err) {
          console.warn('[store] 防抖写入 state.json 失败:', err);
        }
      }
    }, delayMs);
    this.saveTimer.unref();
  }

  flushSync(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (this.dirty) {
      try {
        this.writeDiskAtomic();
      } catch (err) {
        console.warn('[store] 退出刷盘 state.json 失败:', err);
      }
    }
  }

  getState(): StoredState {
    return this.state;
  }

  getSiteName(): string {
    return this.state.siteName || DEFAULT_SITE_NAME;
  }

  setSiteName(name: string): string {
    const cleaned = name.trim().slice(0, 32) || DEFAULT_SITE_NAME;
    this.state.siteName = cleaned;
    this.save();
    return cleaned;
  }

  setApiUrl(url: string): void {
    const trimmed = url.trim();
    this.state.apiUrl = trimmed;
    if (trimmed) {
      this.state.apiHistory = [trimmed, ...this.state.apiHistory.filter(u => u !== trimmed)].slice(0, 20);
    }
    this.save();
  }

  removeApiHistory(url: string): void {
    this.state.apiHistory = this.state.apiHistory.filter(u => u !== url);
    this.save();
  }

  clearApiHistory(): void {
    this.state.apiHistory = [];
    this.save();
  }

  getSubscriptions(): SubscriptionSource[] {
    return this.state.subscriptions.map(s => ({ ...s }));
  }

  setSubscriptions(list: SubscriptionSource[]): SubscriptionSource[] {
    this.state.subscriptions = sanitizeSubscriptions(list);
    this.save();
    return this.getSubscriptions();
  }

  upsertSubscription(input: {
    id?: string;
    name?: string;
    url: string;
    enabled?: boolean;
    sourceType?: SubscriptionSource['sourceType'];
    siteCount?: number;
    executableCount?: number;
    lastSyncAt?: number | null;
    lastError?: string | null;
  }): SubscriptionSource {
    const trimmedUrl = input.url.trim();
    const existingIdx = this.state.subscriptions.findIndex(
      s => (input.id && s.id === input.id) || s.url.toLowerCase() === trimmedUrl.toLowerCase(),
    );
    const id =
      existingIdx >= 0
        ? this.state.subscriptions[existingIdx].id
        : input.id?.trim() || `sub_${crypto.createHash('md5').update(trimmedUrl).digest('hex').slice(0, 10)}`;
    const prev = existingIdx >= 0 ? this.state.subscriptions[existingIdx] : undefined;
    const record: SubscriptionSource = {
      id,
      name: (input.name?.trim() || prev?.name || inferSubscriptionName(trimmedUrl)).slice(0, 60),
      url: trimmedUrl,
      enabled: input.enabled ?? prev?.enabled ?? true,
      sourceType: input.sourceType ?? prev?.sourceType ?? 'unknown',
      siteCount: input.siteCount ?? prev?.siteCount,
      executableCount: input.executableCount ?? prev?.executableCount,
      lastSyncAt: input.lastSyncAt !== undefined ? input.lastSyncAt : prev?.lastSyncAt ?? null,
      lastError: input.lastError !== undefined ? input.lastError : prev?.lastError ?? null,
    };
    if (existingIdx >= 0) {
      this.state.subscriptions[existingIdx] = record;
    } else {
      this.state.subscriptions = [...this.state.subscriptions, record].slice(0, 80);
    }
    if (trimmedUrl) {
      this.state.apiHistory = [trimmedUrl, ...this.state.apiHistory.filter(u => u !== trimmedUrl)].slice(0, 30);
    }
    this.save();
    return { ...record };
  }

  removeSubscription(id: string): SubscriptionSource[] {
    this.state.subscriptions = this.state.subscriptions.filter(s => s.id !== id);
    this.save();
    return this.getSubscriptions();
  }

  setCurrentSiteKey(key: string | null): void {
    this.state.currentSiteKey = key;
    this.save();
  }

  private get viewer(): ViewerState {
    return memberViewer.get() ?? this.state;
  }

  private saveViewer(deferred = false) {
    if (memberViewer.save()) return;
    if (deferred) this.scheduleSave();
    else this.save();
  }

  getSearchHistory(): string[] {
    return this.viewer.searchHistory;
  }

  addSearchHistory(keyword: string): void {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    this.viewer.searchHistory = [trimmed, ...this.viewer.searchHistory.filter(k => k !== trimmed)].slice(0, 20);
    this.saveViewer();
  }

  clearSearchHistory(): void {
    this.viewer.searchHistory = [];
    this.saveViewer();
  }

  // Watch History
  getWatchHistory(): WatchHistoryItem[] {
    return [...this.viewer.watchHistory].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getWatchHistoryItem(siteKey: string, vodId: string): WatchHistoryItem | undefined {
    const id = `${siteKey}_${vodId}`;
    return this.viewer.watchHistory.find(h => h.id === id);
  }

  upsertWatchHistory(item: Omit<WatchHistoryItem, 'id' | 'updatedAt'>): WatchHistoryItem {
    const id = `${item.siteKey}_${item.vodId}`;
    const prevById = this.viewer.watchHistory.find(h => h.id === id);
    const tmdbType = item.tmdbType ?? prevById?.tmdbType;
    const tmdbId = item.tmdbId ?? prevById?.tmdbId;
    const tmdbSeason = item.tmdbSeason ?? prevById?.tmdbSeason;

    const record: WatchHistoryItem = {
      ...item,
      id,
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
      updatedAt: Date.now(),
    };
    this.viewer.watchHistory = [
      record,
      ...this.viewer.watchHistory.filter(
        h =>
          h.id !== id &&
          !(tmdbType && tmdbId && h.tmdbType === tmdbType && h.tmdbId === tmdbId),
      ),
    ].slice(0, 200);
    this.saveViewer(true);
    return record;
  }

  deleteWatchHistory(id: string): void {
    this.viewer.watchHistory = this.viewer.watchHistory.filter(h => h.id !== id);
    this.saveViewer();
  }

  clearWatchHistory(): void {
    this.viewer.watchHistory = [];
    this.saveViewer();
  }

  // Favorites / Watchlist (想看 / 正在追 / 已看)
  getFavorites(filter?: { status?: WatchStatus; mediaType?: TMDBMediaType }): FavoriteItem[] {
    let list = [...this.viewer.favorites];
    if (filter?.status) {
      list = list.filter(f => f.status === filter.status);
    }
    if (filter?.mediaType) {
      list = list.filter(f => (f.tmdbType ?? f.mediaType) === filter.mediaType);
    }
    return list.sort((a, b) => (b.updatedAt ?? b.createdAt) - (a.updatedAt ?? a.createdAt));
  }

  getFavoriteCounts(): { all: number; want: number; watching: number; watched: number } {
    let want = 0;
    let watching = 0;
    let watched = 0;
    for (const f of this.viewer.favorites) {
      if (f.status === 'watching') watching += 1;
      else if (f.status === 'watched') watched += 1;
      else want += 1;
    }
    return { all: this.viewer.favorites.length, want, watching, watched };
  }

  findFavorite(
    siteKey: string,
    vodId: string,
    tmdbType?: TMDBMediaType,
    tmdbId?: number,
  ): FavoriteItem | undefined {
    const id = `${siteKey}_${vodId}`;
    return this.viewer.favorites.find(
      f =>
        f.id === id ||
        Boolean(tmdbType && tmdbId && f.tmdbType === tmdbType && f.tmdbId === tmdbId),
    );
  }

  isFavorite(siteKey: string, vodId: string, tmdbType?: TMDBMediaType, tmdbId?: number): boolean {
    return Boolean(this.findFavorite(siteKey, vodId, tmdbType, tmdbId));
  }

  upsertFavorite(input: {
    siteKey: string;
    siteName?: string;
    vodId: string;
    vodName: string;
    vodPic?: string;
    vodRemarks?: string;
    status?: WatchStatus;
    personalRating?: number | null;
    note?: string | null;
    mediaType?: TMDBMediaType;
    totalEpisodes?: number | null;
    tmdbType?: TMDBMediaType;
    tmdbId?: number;
    tmdbSeason?: number;
  }): FavoriteItem {
    const now = Date.now();
    const id = `${input.siteKey}_${input.vodId}`;
    const existing = this.findFavorite(input.siteKey, input.vodId, input.tmdbType, input.tmdbId);

    const nextRating =
      input.personalRating === null
        ? undefined
        : input.personalRating !== undefined
          ? normalizePersonalRating(input.personalRating)
          : existing?.personalRating;
    const nextNote =
      input.note === null
        ? undefined
        : input.note !== undefined
          ? normalizeNote(input.note)
          : existing?.note;
    const nextTotalEp =
      input.totalEpisodes === null
        ? undefined
        : input.totalEpisodes !== undefined
          ? normalizeTotalEpisodes(input.totalEpisodes)
          : existing?.totalEpisodes;

    const tmdbType = input.tmdbType ?? existing?.tmdbType;
    const tmdbId = input.tmdbId ?? existing?.tmdbId;
    const tmdbSeason = input.tmdbSeason ?? existing?.tmdbSeason;

    // 若原本是占位 'tmdb' 源而本次传入真实播放站点，则升级 siteKey/vodId，保持原 ID 或平滑替换
    const useNewSite = existing && existing.siteKey === 'tmdb' && input.siteKey !== 'tmdb';
    const recordId = useNewSite ? id : existing?.id ?? id;
    const recordSiteKey = useNewSite ? input.siteKey : existing?.siteKey ?? input.siteKey;
    const recordSiteName = useNewSite
      ? input.siteName
      : input.siteName ?? existing?.siteName;
    const recordVodId = useNewSite ? input.vodId : existing?.vodId ?? input.vodId;

    const record: FavoriteItem = {
      id: recordId,
      siteKey: recordSiteKey,
      siteName: recordSiteName,
      vodId: recordVodId,
      vodName: input.vodName || existing?.vodName || '',
      vodPic: input.vodPic ?? existing?.vodPic,
      vodRemarks: input.vodRemarks ?? existing?.vodRemarks,
      status: isValidWatchStatus(input.status) ? input.status : existing?.status ?? 'want',
      personalRating: nextRating,
      note: nextNote,
      mediaType: input.mediaType ?? tmdbType ?? existing?.mediaType ?? inferFavoriteMediaType(input),
      totalEpisodes: nextTotalEp,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
    };

    this.viewer.favorites = [
      record,
      ...this.viewer.favorites.filter(
        f =>
          f.id !== record.id &&
          f.id !== existing?.id &&
          !(tmdbType && tmdbId && f.tmdbType === tmdbType && f.tmdbId === tmdbId),
      ),
    ].slice(0, 500);
    this.saveViewer();
    return record;
  }

  updateFavorite(
    id: string,
    patch: {
      status?: WatchStatus;
      personalRating?: number | null;
      note?: string | null;
      totalEpisodes?: number | null;
      tmdbSeason?: number;
    },
  ): FavoriteItem | null {
    const idx = this.viewer.favorites.findIndex(f => f.id === id);
    if (idx < 0) return null;
    const prev = this.viewer.favorites[idx];
    const next: FavoriteItem = {
      ...prev,
      status: isValidWatchStatus(patch.status) ? patch.status : prev.status,
      personalRating:
        patch.personalRating === null
          ? undefined
          : patch.personalRating !== undefined
            ? normalizePersonalRating(patch.personalRating)
            : prev.personalRating,
      note:
        patch.note === null
          ? undefined
          : patch.note !== undefined
            ? normalizeNote(patch.note)
            : prev.note,
      totalEpisodes:
        patch.totalEpisodes === null
          ? undefined
          : patch.totalEpisodes !== undefined
            ? normalizeTotalEpisodes(patch.totalEpisodes)
            : prev.totalEpisodes,
      tmdbSeason: Number.isFinite(patch.tmdbSeason) ? Number(patch.tmdbSeason) : prev.tmdbSeason,
      updatedAt: Date.now(),
    };
    this.viewer.favorites = [next, ...this.viewer.favorites.filter((_, i) => i !== idx)];
    this.saveViewer();
    return next;
  }

  toggleFavorite(
    item: Omit<FavoriteItem, 'id' | 'createdAt' | 'updatedAt' | 'status'> & { status?: WatchStatus },
  ): { favorited: boolean; item?: FavoriteItem } {
    const id = `${item.siteKey}_${item.vodId}`;
    const matchesTarget = (f: FavoriteItem) =>
      f.id === id ||
      Boolean(item.tmdbType && item.tmdbId && f.tmdbType === item.tmdbType && f.tmdbId === item.tmdbId);
    const exists = this.viewer.favorites.some(matchesTarget);
    if (exists) {
      this.viewer.favorites = this.viewer.favorites.filter(f => !matchesTarget(f));
      this.saveViewer();
      return { favorited: false };
    }
    const record = this.upsertFavorite({ ...item, status: item.status ?? 'want' });
    return { favorited: true, item: record };
  }

  removeFavorite(id: string): void {
    this.viewer.favorites = this.viewer.favorites.filter(f => f.id !== id);
    this.saveViewer();
  }

  // Watch Status Auto-Flow Settings
  getWatchStatusSettings(): WatchStatusSettings {
    return { ...this.viewer.watchStatusSettings };
  }

  updateWatchStatusSettings(patch: Partial<WatchStatusSettings>): WatchStatusSettings {
    this.viewer.watchStatusSettings = normalizeWatchStatusSettings({
      ...this.viewer.watchStatusSettings,
      ...patch,
    });
    this.saveViewer();
    return this.getWatchStatusSettings();
  }

  // TMDB Settings
  getTmdbSettings(): TMDBSettings {
    const personal = memberViewer.get();
    return personal ? { ...this.state.tmdb, ...personal.tmdb } : this.state.tmdb;
  }

  updateTmdbSettings(patch: Partial<Omit<TMDBSettings, 'overrides'>>): TMDBSettings {
    if (typeof patch.enabled === 'boolean') this.state.tmdb.enabled = patch.enabled;
    if (typeof patch.apiKey === 'string') this.state.tmdb.apiKey = patch.apiKey.trim();
    if (typeof patch.proxy === 'string') this.state.tmdb.proxy = patch.proxy.trim();
    if (patch.language === 'zh-CN' || patch.language === 'zh-TW' || patch.language === 'en-US') {
      this.state.tmdb.language = patch.language;
    }
    this.save();
    return this.state.tmdb;
  }

  setTmdbOverride(cacheKey: string, value: string): void {
    this.viewer.tmdb.overrides[cacheKey] = value;
    this.saveViewer();
  }

  getEpisodeOverrides(groupKey: string): Record<string, string> {
    return { ...(this.viewer.tmdb.episodeOverrides[groupKey] ?? {}) };
  }

  setEpisodeOverride(groupKey: string, episodeName: string, ref: string | null): Record<string, string> {
    const group = { ...(this.viewer.tmdb.episodeOverrides[groupKey] ?? {}) };
    if (ref === null) {
      delete group[episodeName];
    } else {
      group[episodeName] = ref;
    }
    if (Object.keys(group).length === 0) {
      delete this.viewer.tmdb.episodeOverrides[groupKey];
    } else {
      this.viewer.tmdb.episodeOverrides[groupKey] = group;
    }
    this.saveViewer();
    return group;
  }

  // Multi-platform Ratings Settings
  getRatingsSettings(): RatingsSettings {
    return { ...this.state.ratings };
  }

  updateRatingsSettings(patch: Partial<RatingsSettings>): RatingsSettings {
    if (typeof patch.enabled === 'boolean') this.state.ratings.enabled = patch.enabled;
    if (typeof patch.omdbApiKey === 'string') this.state.ratings.omdbApiKey = patch.omdbApiKey.trim();
    if (typeof patch.mdblistApiKey === 'string') this.state.ratings.mdblistApiKey = patch.mdblistApiKey.trim();
    this.save();
    return this.getRatingsSettings();
  }

  // AI Episode Match Settings
  getAiMatchSettings(): AIMatchSettings {
    return this.state.aiMatch;
  }

  updateAiMatchSettings(patch: Partial<AIMatchSettings>): AIMatchSettings {
    if (typeof patch.enabled === 'boolean') this.state.aiMatch.enabled = patch.enabled;
    if (typeof patch.baseURL === 'string') this.state.aiMatch.baseURL = patch.baseURL.trim();
    if (typeof patch.apiKey === 'string') this.state.aiMatch.apiKey = patch.apiKey.trim();
    if (typeof patch.model === 'string') this.state.aiMatch.model = patch.model.trim();
    this.save();
    return this.state.aiMatch;
  }

  // Site Prefs
  getSitePrefs(): SitePrefs {
    return {
      disabledKeys: [...this.state.sitePrefs.disabledKeys],
      pinnedKeys: [...this.state.sitePrefs.pinnedKeys],
      searchPolicy: normalizeSiteSearchPolicy(this.state.sitePrefs.searchPolicy),
    };
  }

  getSiteSearchPolicy(): SiteSearchPolicy {
    return normalizeSiteSearchPolicy(this.state.sitePrefs.searchPolicy);
  }

  updateSitePrefs(patch: Partial<SitePrefs>): SitePrefs {
    if (patch.disabledKeys !== undefined) {
      this.state.sitePrefs.disabledKeys = sanitizeExactKeyList(
        patch.disabledKeys,
        MAX_DISABLED_SITE_KEYS,
      );
    }
    if (patch.pinnedKeys !== undefined) {
      this.state.sitePrefs.pinnedKeys = sanitizeExactKeyList(
        patch.pinnedKeys,
        MAX_PINNED_SITE_KEYS,
      );
    }
    if (patch.searchPolicy !== undefined) {
      this.state.sitePrefs.searchPolicy = normalizeSiteSearchPolicy({
        ...this.state.sitePrefs.searchPolicy,
        ...patch.searchPolicy,
      });
    }
    this.save();
    return this.getSitePrefs();
  }

  getJarBridgeSettings(): JarBridgeSettings {
    return { ...this.state.jarBridge };
  }

  updateJarBridgeSettings(patch: Partial<JarBridgeSettings>): JarBridgeSettings {
    this.state.jarBridge = normalizeJarBridgeSettings({
      ...this.state.jarBridge,
      ...patch,
    });
    this.save();
    return this.getJarBridgeSettings();
  }

  getPanSouSettings(): PanSouSettings {
    return {
      ...this.state.panSou,
      cloudTypes: [...this.state.panSou.cloudTypes],
    };
  }

  updatePanSouSettings(patch: Partial<PanSouSettings>): PanSouSettings {
    this.state.panSou = normalizePanSouSettings({
      ...this.state.panSou,
      ...patch,
    });
    this.save();
    return this.getPanSouSettings();
  }

  // Danmaku Settings
  getDanmakuSettings(): DanmakuSettings {
    return {
      ...this.viewer.danmaku,
      customSources: this.viewer.danmaku.customSources.map(s => ({ ...s })),
      bindings: { ...this.viewer.danmaku.bindings },
    };
  }

  updateDanmakuSettings(patch: Partial<DanmakuSettings>): DanmakuSettings {
    const merged: Partial<DanmakuSettings> = {
      ...this.viewer.danmaku,
      ...patch,
    };
    // 仅传旧版 apiBase 字段且未显式传 customSources 时，同步更新/清空 custom-default
    if (patch.apiBase !== undefined && patch.customSources === undefined) {
      const cleaned = patch.apiBase.trim().replace(/\/+$/, '');
      const others = this.viewer.danmaku.customSources.filter(s => s.id !== 'custom-default');
      if (cleaned && /^https?:\/\//i.test(cleaned)) {
        merged.customSources = [
          { id: 'custom-default', name: '自定义弹幕库', apiBase: cleaned, enabled: true },
          ...others.filter(s => s.apiBase.toLowerCase() !== cleaned.toLowerCase()),
        ];
      } else {
        merged.customSources = others;
      }
    }
    this.viewer.danmaku = normalizeDanmakuSettings(merged);
    this.saveViewer();
    return this.getDanmakuSettings();
  }

  getDanmakuBinding(key: string): DanmakuShowBinding | null {
    const hit = this.viewer.danmaku.bindings[key];
    return hit ? { ...hit } : null;
  }

  setDanmakuBinding(key: string, binding: DanmakuShowBinding | null): Record<string, DanmakuShowBinding> {
    const nextBindings = { ...this.viewer.danmaku.bindings };
    if (binding === null) {
      delete nextBindings[key];
    } else {
      nextBindings[key] = { ...binding, updatedAt: Date.now() };
    }
    this.viewer.danmaku = normalizeDanmakuSettings({
      ...this.viewer.danmaku,
      bindings: nextBindings,
    });
    this.saveViewer();
    return { ...this.viewer.danmaku.bindings };
  }

  clearDanmakuBindings(): void {
    this.viewer.danmaku = {
      ...this.viewer.danmaku,
      bindings: {},
    };
    this.saveViewer();
  }

  // Skip Intro / Outro per series
  getSkipConfig(key: string): SkipConfig {
    const hit = this.viewer.skipConfigs[key];
    return hit ? { ...hit } : { ...DEFAULT_SKIP_CONFIG };
  }

  setSkipConfig(key: string, patch: Partial<SkipConfig>): SkipConfig {
    const prev = this.viewer.skipConfigs[key] ?? DEFAULT_SKIP_CONFIG;
    const next = normalizeSkipConfig({ ...prev, ...patch });
    if (next.introSec === 0 && next.outroSec === 0 && next.autoNext === true) {
      delete this.viewer.skipConfigs[key];
    } else {
      this.viewer.skipConfigs[key] = next;
    }
    this.saveViewer();
    return next;
  }

  // Backup & Restore
  exportBackup(): { schemaVersion: number; exportedAt: number; state: StoredState } {
    this.flushSync();
    return {
      schemaVersion: 1,
      exportedAt: Date.now(),
      state: JSON.parse(JSON.stringify(this.state)) as StoredState,
    };
  }

  importBackup(
    incomingRaw: Partial<StoredState>,
    mode: 'merge' | 'replace' = 'merge',
  ): {
    mode: 'merge' | 'replace';
    watchHistoryCount: number;
    favoritesCount: number;
    apiHistoryCount: number;
    tmdbOverridesCount: number;
  } {
    const incomingApiHistory = sanitizeStringList(incomingRaw.apiHistory, 20);
    const incomingSearchHistory = sanitizeStringList(incomingRaw.searchHistory, 20);
    const incomingHistory = sanitizeWatchHistory(incomingRaw.watchHistory);
    const incomingFavorites = sanitizeFavorites(incomingRaw.favorites, incomingHistory);

    if (mode === 'replace') {
      const rawTmdb = (incomingRaw.tmdb ?? {}) as Partial<TMDBSettings>;
      const rawRatings = (incomingRaw.ratings ?? {}) as Partial<RatingsSettings>;
      const rawAi = (incomingRaw.aiMatch ?? {}) as Partial<AIMatchSettings>;
      const rawSitePrefs = (incomingRaw.sitePrefs ?? {}) as Partial<SitePrefs>;
      const lang =
        rawTmdb.language === 'zh-TW' || rawTmdb.language === 'en-US' ? rawTmdb.language : 'zh-CN';
      this.state = {
        siteName:
          typeof incomingRaw.siteName === 'string' && incomingRaw.siteName.trim()
            ? incomingRaw.siteName.trim().slice(0, 32)
            : DEFAULT_SITE_NAME,
        apiUrl: typeof incomingRaw.apiUrl === 'string' ? incomingRaw.apiUrl.trim() : '',
        currentSiteKey: typeof incomingRaw.currentSiteKey === 'string' ? incomingRaw.currentSiteKey : null,
        apiHistory: incomingApiHistory,
        subscriptions: sanitizeSubscriptions(incomingRaw.subscriptions),
        searchHistory: incomingSearchHistory,
        watchHistory: incomingHistory.slice(0, 200),
        favorites: incomingFavorites.slice(0, 500),
        tmdb: {
          enabled: typeof rawTmdb.enabled === 'boolean' ? rawTmdb.enabled : true,
          apiKey: typeof rawTmdb.apiKey === 'string' ? rawTmdb.apiKey.trim() : '',
          proxy: typeof rawTmdb.proxy === 'string' ? rawTmdb.proxy.trim() : '',
          language: lang,
          overrides:
            rawTmdb.overrides && typeof rawTmdb.overrides === 'object' && !Array.isArray(rawTmdb.overrides)
              ? { ...rawTmdb.overrides }
              : {},
          episodeOverrides:
            rawTmdb.episodeOverrides &&
            typeof rawTmdb.episodeOverrides === 'object' &&
            !Array.isArray(rawTmdb.episodeOverrides)
              ? { ...rawTmdb.episodeOverrides }
              : {},
        },
        ratings: {
          enabled: typeof rawRatings.enabled === 'boolean' ? rawRatings.enabled : true,
          omdbApiKey: typeof rawRatings.omdbApiKey === 'string' ? rawRatings.omdbApiKey.trim() : '',
          mdblistApiKey: typeof rawRatings.mdblistApiKey === 'string' ? rawRatings.mdblistApiKey.trim() : '',
        },
        aiMatch: {
          enabled: typeof rawAi.enabled === 'boolean' ? rawAi.enabled : false,
          baseURL: typeof rawAi.baseURL === 'string' ? rawAi.baseURL.trim() : '',
          apiKey: typeof rawAi.apiKey === 'string' ? rawAi.apiKey.trim() : '',
          model: typeof rawAi.model === 'string' ? rawAi.model.trim() : '',
        },
        sitePrefs: {
          disabledKeys: sanitizeExactKeyList(rawSitePrefs.disabledKeys, MAX_DISABLED_SITE_KEYS),
          pinnedKeys: sanitizeExactKeyList(rawSitePrefs.pinnedKeys, MAX_PINNED_SITE_KEYS),
          searchPolicy: normalizeSiteSearchPolicy(rawSitePrefs.searchPolicy),
        },
        jarBridge: normalizeJarBridgeSettings(incomingRaw.jarBridge),
        panSou: normalizePanSouSettings(incomingRaw.panSou),
        danmaku: normalizeDanmakuSettings(incomingRaw.danmaku),
        skipConfigs: sanitizeSkipConfigs(incomingRaw.skipConfigs),
        watchStatusSettings: normalizeWatchStatusSettings(incomingRaw.watchStatusSettings),
        liveFavorites: sanitizeLiveFavorites(incomingRaw.liveFavorites),
        liveDualPresets: sanitizeLiveDualPresets(incomingRaw.liveDualPresets),
        liveMultiPresets: sanitizeLiveMultiPresets(incomingRaw.liveMultiPresets),
        liveSettings: normalizeLiveSettings(incomingRaw.liveSettings),
        iptvSettings: normalizeIptvSettings(incomingRaw.iptvSettings),
      };
    } else {
      // merge: 保留现有数据，按 ID 合并（保留更新时间较新的记录）
      if (!this.state.apiUrl && typeof incomingRaw.apiUrl === 'string' && incomingRaw.apiUrl.trim()) {
        this.state.apiUrl = incomingRaw.apiUrl.trim();
      }
      if (
        this.state.siteName === DEFAULT_SITE_NAME &&
        typeof incomingRaw.siteName === 'string' &&
        incomingRaw.siteName.trim()
      ) {
        this.state.siteName = incomingRaw.siteName.trim().slice(0, 32);
      }
      this.state.apiHistory = sanitizeStringList([...this.state.apiHistory, ...incomingApiHistory], 20);
      if (Array.isArray(incomingRaw.subscriptions) && incomingRaw.subscriptions.length > 0) {
        this.state.subscriptions = sanitizeSubscriptions([
          ...this.state.subscriptions,
          ...incomingRaw.subscriptions,
        ]);
      }
      this.state.searchHistory = sanitizeStringList([...this.state.searchHistory, ...incomingSearchHistory], 20);

      const historyMap = new Map<string, WatchHistoryItem>();
      const historyKeyOf = (h: WatchHistoryItem) =>
        h.tmdbType && h.tmdbId ? `tmdb:${h.tmdbType}:${h.tmdbId}` : h.id || `${h.siteKey}_${h.vodId}`;
      for (const h of this.state.watchHistory) historyMap.set(historyKeyOf(h), h);
      for (const h of incomingHistory) {
        const id = h.id || `${h.siteKey}_${h.vodId}`;
        const k = historyKeyOf({ ...h, id });
        const prev = historyMap.get(k);
        if (!prev || (h.updatedAt ?? 0) > (prev.updatedAt ?? 0)) {
          historyMap.set(k, { ...h, id });
        }
      }
      this.state.watchHistory = [...historyMap.values()]
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, 200);

      const favMap = new Map<string, FavoriteItem>();
      const favKeyOf = (f: FavoriteItem) =>
        f.tmdbType && f.tmdbId ? `tmdb:${f.tmdbType}:${f.tmdbId}` : f.id;
      for (const f of this.state.favorites) favMap.set(favKeyOf(f), f);
      for (const f of incomingFavorites) {
        const k = favKeyOf(f);
        const prev = favMap.get(k);
        if (!prev || (f.updatedAt ?? f.createdAt ?? 0) > (prev.updatedAt ?? prev.createdAt ?? 0)) {
          favMap.set(k, f);
        }
      }
      this.state.favorites = [...favMap.values()]
        .sort((a, b) => (b.updatedAt ?? b.createdAt ?? 0) - (a.updatedAt ?? a.createdAt ?? 0))
        .slice(0, 500);

      if (incomingRaw.watchStatusSettings) {
        this.state.watchStatusSettings = normalizeWatchStatusSettings({
          ...this.state.watchStatusSettings,
          ...incomingRaw.watchStatusSettings,
        });
      }

      if (incomingRaw.tmdb?.overrides && typeof incomingRaw.tmdb.overrides === 'object') {
        this.state.tmdb.overrides = { ...incomingRaw.tmdb.overrides, ...this.state.tmdb.overrides };
      }
      if (incomingRaw.tmdb?.episodeOverrides && typeof incomingRaw.tmdb.episodeOverrides === 'object') {
        const mergedEp = { ...this.state.tmdb.episodeOverrides };
        for (const [k, v] of Object.entries(incomingRaw.tmdb.episodeOverrides)) {
          if (v && typeof v === 'object') {
            mergedEp[k] = { ...v, ...(mergedEp[k] ?? {}) };
          }
        }
        this.state.tmdb.episodeOverrides = mergedEp;
      }
      if (incomingRaw.sitePrefs) {
        this.state.sitePrefs = {
          disabledKeys: sanitizeExactKeyList(
            [
              ...this.state.sitePrefs.disabledKeys,
              ...(incomingRaw.sitePrefs.disabledKeys ?? []),
            ],
            MAX_DISABLED_SITE_KEYS,
          ),
          pinnedKeys: sanitizeExactKeyList(
            [
              ...this.state.sitePrefs.pinnedKeys,
              ...(incomingRaw.sitePrefs.pinnedKeys ?? []),
            ],
            MAX_PINNED_SITE_KEYS,
          ),
          searchPolicy: normalizeSiteSearchPolicy({
            ...this.state.sitePrefs.searchPolicy,
            ...(incomingRaw.sitePrefs.searchPolicy ?? {}),
          }),
        };
      }
      if (incomingRaw.jarBridge) {
        this.state.jarBridge = normalizeJarBridgeSettings({
          ...this.state.jarBridge,
          ...incomingRaw.jarBridge,
        });
      }
      if (incomingRaw.panSou) {
        this.state.panSou = normalizePanSouSettings({
          ...this.state.panSou,
          ...incomingRaw.panSou,
        });
      }
      if (incomingRaw.danmaku) {
        const mergedSources = sanitizeCustomSources([
          ...this.state.danmaku.customSources,
          ...(incomingRaw.danmaku.customSources ?? []),
        ]);
        const mergedBindings = sanitizeDanmakuBindings({
          ...(incomingRaw.danmaku.bindings ?? {}),
          ...this.state.danmaku.bindings,
        });
        this.state.danmaku = normalizeDanmakuSettings({
          ...this.state.danmaku,
          ...incomingRaw.danmaku,
          customSources: mergedSources,
          bindings: mergedBindings,
        });
      }
      if (incomingRaw.skipConfigs) {
        this.state.skipConfigs = {
          ...sanitizeSkipConfigs(incomingRaw.skipConfigs),
          ...this.state.skipConfigs,
        };
      }
      if (Array.isArray(incomingRaw.liveFavorites) && incomingRaw.liveFavorites.length > 0) {
        this.state.liveFavorites = sanitizeLiveFavorites([
          ...this.state.liveFavorites,
          ...incomingRaw.liveFavorites,
        ]);
      }
      if (Array.isArray(incomingRaw.liveDualPresets) && incomingRaw.liveDualPresets.length > 0) {
        this.state.liveDualPresets = sanitizeLiveDualPresets([
          ...this.state.liveDualPresets,
          ...incomingRaw.liveDualPresets,
        ]);
      }
      if (Array.isArray(incomingRaw.liveMultiPresets) && incomingRaw.liveMultiPresets.length > 0) {
        this.state.liveMultiPresets = sanitizeLiveMultiPresets([
          ...this.state.liveMultiPresets,
          ...incomingRaw.liveMultiPresets,
        ]);
      }
      if (incomingRaw.liveSettings) {
        this.state.liveSettings = normalizeLiveSettings({
          ...this.state.liveSettings,
          ...incomingRaw.liveSettings,
        });
      }
      if (incomingRaw.iptvSettings) {
        const incomingIptv = normalizeIptvSettings(incomingRaw.iptvSettings);
        const existingUrls = new Set(this.state.iptvSettings.sources.map(s => s.url.toLowerCase()));
        const mergedSources = [
          ...this.state.iptvSettings.sources,
          ...incomingIptv.sources.filter(s => !existingUrls.has(s.url.toLowerCase())),
        ].slice(0, 40);
        this.state.iptvSettings = normalizeIptvSettings({
          ...this.state.iptvSettings,
          ...incomingIptv,
          sources: mergedSources,
        });
      }
    }

    this.save();
    return {
      mode,
      watchHistoryCount: this.state.watchHistory.length,
      favoritesCount: this.state.favorites.length,
      apiHistoryCount: this.state.apiHistory.length,
      tmdbOverridesCount: Object.keys(this.state.tmdb.overrides).length,
    };
  }

  // Live Favorites, Presets & Settings
  getLiveFavorites(): LiveFavoriteItem[] {
    return this.viewer.liveFavorites.map(item => ({ ...item }));
  }

  upsertLiveFavorite(input: Omit<LiveFavoriteItem, 'id' | 'addedAt'>): LiveFavoriteItem {
    const id = `${input.platform}:${input.roomId.trim()}`;
    const existing = this.viewer.liveFavorites.find(f => f.id === id);
    const next: LiveFavoriteItem = {
      id,
      platform: input.platform,
      roomId: input.roomId.trim(),
      anchorName: input.anchorName.trim().slice(0, 100) || input.roomId.trim(),
      avatar: (input.avatar || '').trim().slice(0, 1024),
      title: (input.title || '').trim().slice(0, 200),
      addedAt: existing?.addedAt ?? Date.now(),
    };
    this.viewer.liveFavorites = [
      next,
      ...this.viewer.liveFavorites.filter(f => f.id !== id),
    ].slice(0, 200);
    this.saveViewer();
    return next;
  }

  removeLiveFavorite(id: string): boolean {
    const before = this.viewer.liveFavorites.length;
    this.viewer.liveFavorites = this.viewer.liveFavorites.filter(f => f.id !== id);
    if (this.viewer.liveFavorites.length !== before) {
      this.saveViewer();
      return true;
    }
    return false;
  }

  getLiveDualPresets(): LiveDualPreset[] {
    return this.viewer.liveDualPresets.map(p => ({ ...p }));
  }

  saveLiveDualPreset(
    preset: Omit<LiveDualPreset, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ): LiveDualPreset {
    const now = Date.now();
    const id = preset.id?.trim() || `dual_${crypto.randomBytes(6).toString('hex')}`;
    const existing = this.viewer.liveDualPresets.find(p => p.id === id);
    const saved: LiveDualPreset = {
      ...preset,
      id,
      name: preset.name.trim().slice(0, 60) || '未命名组合',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.viewer.liveDualPresets = [
      saved,
      ...this.viewer.liveDualPresets.filter(p => p.id !== id),
    ].slice(0, 50);
    this.saveViewer();
    return saved;
  }

  removeLiveDualPreset(id: string): boolean {
    const before = this.viewer.liveDualPresets.length;
    this.viewer.liveDualPresets = this.viewer.liveDualPresets.filter(p => p.id !== id);
    if (this.viewer.liveDualPresets.length !== before) {
      this.saveViewer();
      return true;
    }
    return false;
  }

  getLiveMultiPresets(): LiveMultiPreset[] {
    return this.viewer.liveMultiPresets.map(p => ({ ...p }));
  }

  saveLiveMultiPreset(
    preset: Omit<LiveMultiPreset, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ): LiveMultiPreset {
    const now = Date.now();
    const id = preset.id?.trim() || `multi_${crypto.randomBytes(6).toString('hex')}`;
    const existing = this.viewer.liveMultiPresets.find(p => p.id === id);
    const saved: LiveMultiPreset = {
      ...preset,
      id,
      name: preset.name.trim().slice(0, 60) || '未命名多屏布局',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.viewer.liveMultiPresets = [
      saved,
      ...this.viewer.liveMultiPresets.filter(p => p.id !== id),
    ].slice(0, 50);
    this.saveViewer();
    return saved;
  }

  removeLiveMultiPreset(id: string): boolean {
    const before = this.viewer.liveMultiPresets.length;
    this.viewer.liveMultiPresets = this.viewer.liveMultiPresets.filter(p => p.id !== id);
    if (this.viewer.liveMultiPresets.length !== before) {
      this.saveViewer();
      return true;
    }
    return false;
  }

  getLiveSettings(): LiveSettings {
    return { ...this.state.liveSettings };
  }

  updateLiveSettings(patch: Partial<LiveSettings>): LiveSettings {
    this.state.liveSettings = normalizeLiveSettings({
      ...this.state.liveSettings,
      ...patch,
    });
    this.save();
    return this.getLiveSettings();
  }

  getIptvSettings(): IptvSettings {
    return {
      ...this.state.iptvSettings,
      sources: this.state.iptvSettings.sources.map(s => ({
        ...s,
        ...(s.headers ? { headers: { ...s.headers } } : {}),
      })),
      epgUrls: [...this.state.iptvSettings.epgUrls],
    };
  }

  updateIptvSettings(patch: Partial<IptvSettings>): IptvSettings {
    this.state.iptvSettings = normalizeIptvSettings({
      ...this.state.iptvSettings,
      ...patch,
    });
    this.save();
    return this.getIptvSettings();
  }

  upsertIptvSource(
    input: Partial<IptvSourceConfig> & { name: string; type?: IptvSourceType; url?: string },
  ): IptvSourceConfig {
    const type: IptvSourceType = isValidIptvSourceType(input.type) ? input.type : 'm3u';
    const id =
      input.id?.trim() ||
      input.presetId?.trim() ||
      `iptv_${crypto.randomBytes(6).toString('hex')}`;
    const existing = this.state.iptvSettings.sources.find(s => s.id === id);
    const merged: IptvSourceConfig = {
      ...(existing ?? {}),
      ...input,
      id,
      type,
      name: input.name.trim().slice(0, 80) || existing?.name || '自定义 IPTV 源',
      url:
        type === 'inline'
          ? input.url?.trim() || existing?.url || `inline://${id}`
          : (input.url ?? existing?.url ?? '').trim(),
      enabled: typeof input.enabled === 'boolean' ? input.enabled : existing?.enabled ?? true,
    };
    const [sanitized] = sanitizeIptvSources([merged]);
    if (!sanitized) {
      throw new Error('IPTV 源地址或内容无效');
    }
    const others = this.state.iptvSettings.sources.filter(s => s.id !== sanitized.id);
    const nextList = existing
      ? this.state.iptvSettings.sources.map(s => (s.id === sanitized.id ? sanitized : s))
      : [...others, sanitized];
    this.state.iptvSettings = normalizeIptvSettings({
      ...this.state.iptvSettings,
      sources: nextList,
    });
    this.save();
    return sanitized;
  }

  removeIptvSource(id: string): boolean {
    const before = this.state.iptvSettings.sources.length;
    this.state.iptvSettings = normalizeIptvSettings({
      ...this.state.iptvSettings,
      sources: this.state.iptvSettings.sources.filter(s => s.id !== id),
    });
    if (this.state.iptvSettings.sources.length !== before) {
      this.save();
      return true;
    }
    return false;
  }
}

export const store = new StoreService();
