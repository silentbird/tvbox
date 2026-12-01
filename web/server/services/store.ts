import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type {
  AIMatchSettings,
  DanmakuSettings,
  FavoriteItem,
  SitePrefs,
  StoredState,
  TMDBSettings,
  WatchHistoryItem,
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

const DEFAULT_SITE_PREFS: SitePrefs = {
  disabledKeys: [],
  pinnedKeys: [],
};

const DEFAULT_DANMAKU_SETTINGS: DanmakuSettings = {
  enabled: true,
  opacity: 0.85,
  fontSize: 22,
  speed: 7,
  area: 50,
  apiBase: '',
};

const DEFAULT_STATE: StoredState = {
  apiUrl: '',
  currentSiteKey: null,
  apiHistory: [],
  searchHistory: [],
  watchHistory: [],
  favorites: [],
  tmdb: { ...DEFAULT_TMDB_SETTINGS },
  aiMatch: { ...DEFAULT_AI_SETTINGS },
  sitePrefs: { disabledKeys: [], pinnedKeys: [] },
  danmaku: { ...DEFAULT_DANMAKU_SETTINGS },
};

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

function normalizeDanmakuSettings(raw: Partial<DanmakuSettings> | undefined): DanmakuSettings {
  const areaCandidate = Number(raw?.area ?? DEFAULT_DANMAKU_SETTINGS.area);
  const allowedAreas = [25, 50, 75, 100];
  const area = allowedAreas.includes(areaCandidate) ? areaCandidate : DEFAULT_DANMAKU_SETTINGS.area;
  return {
    enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_DANMAKU_SETTINGS.enabled,
    opacity: Number(clamp(Number(raw?.opacity ?? DEFAULT_DANMAKU_SETTINGS.opacity), 0.1, 1, 0.85).toFixed(2)),
    fontSize: Math.round(clamp(Number(raw?.fontSize ?? DEFAULT_DANMAKU_SETTINGS.fontSize), 14, 36, 22)),
    speed: Math.round(clamp(Number(raw?.speed ?? DEFAULT_DANMAKU_SETTINGS.speed), 1, 10, 7)),
    area,
    apiBase: typeof raw?.apiBase === 'string' ? raw.apiBase.trim().replace(/\/+$/, '') : '',
  };
}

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
      const rawAi = (parsed.aiMatch ?? {}) as Partial<AIMatchSettings>;
      const rawSitePrefs = (parsed.sitePrefs ?? {}) as Partial<SitePrefs>;
      const rawDanmaku = (parsed.danmaku ?? {}) as Partial<DanmakuSettings>;
      const lang =
        rawTmdb.language === 'zh-TW' || rawTmdb.language === 'en-US' ? rawTmdb.language : 'zh-CN';
      return {
        apiUrl: typeof parsed.apiUrl === 'string' ? parsed.apiUrl : '',
        currentSiteKey: typeof parsed.currentSiteKey === 'string' ? parsed.currentSiteKey : null,
        apiHistory: Array.isArray(parsed.apiHistory) ? parsed.apiHistory : [],
        searchHistory: Array.isArray(parsed.searchHistory) ? parsed.searchHistory : [],
        watchHistory: Array.isArray(parsed.watchHistory) ? parsed.watchHistory : [],
        favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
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
        aiMatch: {
          enabled: typeof rawAi.enabled === 'boolean' ? rawAi.enabled : false,
          baseURL: typeof rawAi.baseURL === 'string' ? rawAi.baseURL : '',
          apiKey: typeof rawAi.apiKey === 'string' ? rawAi.apiKey : '',
          model: typeof rawAi.model === 'string' ? rawAi.model : '',
        },
        sitePrefs: {
          disabledKeys: sanitizeStringList(rawSitePrefs.disabledKeys),
          pinnedKeys: sanitizeStringList(rawSitePrefs.pinnedKeys),
        },
        danmaku: normalizeDanmakuSettings(rawDanmaku),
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

  setCurrentSiteKey(key: string | null): void {
    this.state.currentSiteKey = key;
    this.save();
  }

  addSearchHistory(keyword: string): void {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    this.state.searchHistory = [trimmed, ...this.state.searchHistory.filter(k => k !== trimmed)].slice(0, 20);
    this.save();
  }

  clearSearchHistory(): void {
    this.state.searchHistory = [];
    this.save();
  }

  // Watch History
  getWatchHistory(): WatchHistoryItem[] {
    return [...this.state.watchHistory].sort((a, b) => b.updatedAt - a.updatedAt);
  }

  getWatchHistoryItem(siteKey: string, vodId: string): WatchHistoryItem | undefined {
    const id = `${siteKey}_${vodId}`;
    return this.state.watchHistory.find(h => h.id === id);
  }

  upsertWatchHistory(item: Omit<WatchHistoryItem, 'id' | 'updatedAt'>): WatchHistoryItem {
    const id = `${item.siteKey}_${item.vodId}`;
    const record: WatchHistoryItem = {
      ...item,
      id,
      updatedAt: Date.now(),
    };
    this.state.watchHistory = [
      record,
      ...this.state.watchHistory.filter(h => h.id !== id),
    ].slice(0, 200);
    this.scheduleSave();
    return record;
  }

  deleteWatchHistory(id: string): void {
    this.state.watchHistory = this.state.watchHistory.filter(h => h.id !== id);
    this.save();
  }

  clearWatchHistory(): void {
    this.state.watchHistory = [];
    this.save();
  }

  // Favorites
  getFavorites(): FavoriteItem[] {
    return [...this.state.favorites].sort((a, b) => b.createdAt - a.createdAt);
  }

  isFavorite(siteKey: string, vodId: string): boolean {
    const id = `${siteKey}_${vodId}`;
    return this.state.favorites.some(f => f.id === id);
  }

  toggleFavorite(item: Omit<FavoriteItem, 'id' | 'createdAt'>): { favorited: boolean; item?: FavoriteItem } {
    const id = `${item.siteKey}_${item.vodId}`;
    const exists = this.state.favorites.some(f => f.id === id);
    if (exists) {
      this.state.favorites = this.state.favorites.filter(f => f.id !== id);
      this.save();
      return { favorited: false };
    }
    const record: FavoriteItem = {
      ...item,
      id,
      createdAt: Date.now(),
    };
    this.state.favorites = [record, ...this.state.favorites].slice(0, 500);
    this.save();
    return { favorited: true, item: record };
  }

  removeFavorite(id: string): void {
    this.state.favorites = this.state.favorites.filter(f => f.id !== id);
    this.save();
  }

  // TMDB Settings
  getTmdbSettings(): TMDBSettings {
    return this.state.tmdb;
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
    this.state.tmdb.overrides[cacheKey] = value;
    this.save();
  }

  getEpisodeOverrides(groupKey: string): Record<string, string> {
    return { ...(this.state.tmdb.episodeOverrides[groupKey] ?? {}) };
  }

  setEpisodeOverride(groupKey: string, episodeName: string, ref: string | null): Record<string, string> {
    const group = { ...(this.state.tmdb.episodeOverrides[groupKey] ?? {}) };
    if (ref === null) {
      delete group[episodeName];
    } else {
      group[episodeName] = ref;
    }
    if (Object.keys(group).length === 0) {
      delete this.state.tmdb.episodeOverrides[groupKey];
    } else {
      this.state.tmdb.episodeOverrides[groupKey] = group;
    }
    this.save();
    return group;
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
    };
  }

  updateSitePrefs(patch: Partial<SitePrefs>): SitePrefs {
    if (patch.disabledKeys !== undefined) {
      this.state.sitePrefs.disabledKeys = sanitizeStringList(patch.disabledKeys);
    }
    if (patch.pinnedKeys !== undefined) {
      this.state.sitePrefs.pinnedKeys = sanitizeStringList(patch.pinnedKeys);
    }
    this.save();
    return this.getSitePrefs();
  }

  // Danmaku Settings
  getDanmakuSettings(): DanmakuSettings {
    return { ...this.state.danmaku };
  }

  updateDanmakuSettings(patch: Partial<DanmakuSettings>): DanmakuSettings {
    this.state.danmaku = normalizeDanmakuSettings({ ...this.state.danmaku, ...patch });
    this.save();
    return this.getDanmakuSettings();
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
    const incomingHistory = Array.isArray(incomingRaw.watchHistory)
      ? incomingRaw.watchHistory.filter(
          (h): h is WatchHistoryItem =>
            Boolean(h && typeof h.siteKey === 'string' && typeof h.vodId === 'string' && typeof h.vodName === 'string'),
        )
      : [];
    const incomingFavorites = Array.isArray(incomingRaw.favorites)
      ? incomingRaw.favorites.filter(
          (f): f is FavoriteItem =>
            Boolean(f && typeof f.siteKey === 'string' && typeof f.vodId === 'string' && typeof f.vodName === 'string'),
        )
      : [];

    if (mode === 'replace') {
      const rawTmdb = (incomingRaw.tmdb ?? {}) as Partial<TMDBSettings>;
      const rawAi = (incomingRaw.aiMatch ?? {}) as Partial<AIMatchSettings>;
      const rawSitePrefs = (incomingRaw.sitePrefs ?? {}) as Partial<SitePrefs>;
      const lang =
        rawTmdb.language === 'zh-TW' || rawTmdb.language === 'en-US' ? rawTmdb.language : 'zh-CN';
      this.state = {
        apiUrl: typeof incomingRaw.apiUrl === 'string' ? incomingRaw.apiUrl.trim() : '',
        currentSiteKey: typeof incomingRaw.currentSiteKey === 'string' ? incomingRaw.currentSiteKey : null,
        apiHistory: incomingApiHistory,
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
        aiMatch: {
          enabled: typeof rawAi.enabled === 'boolean' ? rawAi.enabled : false,
          baseURL: typeof rawAi.baseURL === 'string' ? rawAi.baseURL.trim() : '',
          apiKey: typeof rawAi.apiKey === 'string' ? rawAi.apiKey.trim() : '',
          model: typeof rawAi.model === 'string' ? rawAi.model.trim() : '',
        },
        sitePrefs: {
          disabledKeys: sanitizeStringList(rawSitePrefs.disabledKeys),
          pinnedKeys: sanitizeStringList(rawSitePrefs.pinnedKeys),
        },
        danmaku: normalizeDanmakuSettings(incomingRaw.danmaku),
      };
    } else {
      // merge: 保留现有数据，按 ID 合并（保留更新时间较新的记录）
      if (!this.state.apiUrl && typeof incomingRaw.apiUrl === 'string' && incomingRaw.apiUrl.trim()) {
        this.state.apiUrl = incomingRaw.apiUrl.trim();
      }
      this.state.apiHistory = sanitizeStringList([...this.state.apiHistory, ...incomingApiHistory], 20);
      this.state.searchHistory = sanitizeStringList([...this.state.searchHistory, ...incomingSearchHistory], 20);

      const historyMap = new Map<string, WatchHistoryItem>();
      for (const h of this.state.watchHistory) historyMap.set(h.id, h);
      for (const h of incomingHistory) {
        const id = h.id || `${h.siteKey}_${h.vodId}`;
        const prev = historyMap.get(id);
        if (!prev || (h.updatedAt ?? 0) > (prev.updatedAt ?? 0)) {
          historyMap.set(id, { ...h, id });
        }
      }
      this.state.watchHistory = [...historyMap.values()]
        .sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))
        .slice(0, 200);

      const favMap = new Map<string, FavoriteItem>();
      for (const f of this.state.favorites) favMap.set(f.id, f);
      for (const f of incomingFavorites) {
        const id = f.id || `${f.siteKey}_${f.vodId}`;
        if (!favMap.has(id)) {
          favMap.set(id, { ...f, id });
        }
      }
      this.state.favorites = [...favMap.values()]
        .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
        .slice(0, 500);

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
          disabledKeys: sanitizeStringList([
            ...this.state.sitePrefs.disabledKeys,
            ...(incomingRaw.sitePrefs.disabledKeys ?? []),
          ]),
          pinnedKeys: sanitizeStringList([
            ...this.state.sitePrefs.pinnedKeys,
            ...(incomingRaw.sitePrefs.pinnedKeys ?? []),
          ]),
        };
      }
      if (incomingRaw.danmaku) {
        this.state.danmaku = normalizeDanmakuSettings({ ...this.state.danmaku, ...incomingRaw.danmaku });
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
}

export const store = new StoreService();
