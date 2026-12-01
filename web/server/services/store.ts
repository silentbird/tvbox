import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { AIMatchSettings, FavoriteItem, StoredState, TMDBSettings, WatchHistoryItem } from '../types.js';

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

const DEFAULT_STATE: StoredState = {
  apiUrl: '',
  currentSiteKey: null,
  apiHistory: [],
  searchHistory: [],
  watchHistory: [],
  favorites: [],
  tmdb: { ...DEFAULT_TMDB_SETTINGS },
  aiMatch: { ...DEFAULT_AI_SETTINGS },
};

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
}

export const store = new StoreService();
