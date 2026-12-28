import fs from 'node:fs';
import path from 'node:path';
import type { TMDBMediaType, VodInfo } from '../types.js';
import { configService } from './config.js';
import { store } from './store.js';
import { profileId } from './accounts.js';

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
  /** key 为季数字符串（如 "1"、"2"，电影用 "0"） */
  seasons: Record<string, StoredResolvedSource[]>;
  /** 记住用户在每一季主动选过的站点与线路 */
  selectedBySeason?: Record<string, { sourceId: string; flagIdx: number }>;
}

/** 对应 iOS SourceStore.swift：按 TMDB 作品持久化各站点检索结果，重启与刷新页面后秒开，点「重新检索」才覆盖 */
class SourceStoreService {
  private memoryCache = new Map<string, SourceStoreEntry>();
  private writeChains = new Map<string, Promise<void>>();
  private latestPendingWrite = new Map<string, SourceStoreEntry>();
  private readonly dir: string;

  constructor() {
    this.dir = path.join(store.dataDir, 'tmdb-sources');
  }

  private key(type: TMDBMediaType, id: number): string {
    const user = profileId();
    return user ? `${user}_${type}_${id}` : `${type}_${id}`;
  }

  private filePath(cacheKey: string): string {
    return path.join(this.dir, `${cacheKey}.json`);
  }

  get(type: TMDBMediaType, id: number): SourceStoreEntry | null {
    const cacheKey = this.key(type, id);
    let entry = this.memoryCache.get(cacheKey) ?? null;

    if (!entry) {
      const file = this.filePath(cacheKey);
      if (!fs.existsSync(file)) return null;
      try {
        entry = JSON.parse(fs.readFileSync(file, 'utf8')) as SourceStoreEntry;
        this.memoryCache.set(cacheKey, entry);
      } catch {
        return null;
      }
    }

    // 过滤掉已不在当前配置里的站点（与 iOS restore(sites:) 一致）
    const activeSites = new Map(configService.getSites().map(s => [s.key, s.name]));
    if (activeSites.size === 0) return entry;

    const filteredSeasons: Record<string, StoredResolvedSource[]> = {};
    for (const [seasonKey, list] of Object.entries(entry.seasons ?? {})) {
      filteredSeasons[seasonKey] = list
        .filter(src => activeSites.has(src.siteKey))
        .map(src => ({
          ...src,
          siteName: activeSites.get(src.siteKey) ?? src.siteName,
        }));
    }

    return {
      ...entry,
      hits: (entry.hits ?? [])
        .filter(h => activeSites.has(h.siteKey))
        .map(h => ({ ...h, siteName: activeSites.get(h.siteKey) ?? h.siteName })),
      seasons: filteredSeasons,
    };
  }

  save(type: TMDBMediaType, id: number, entry: SourceStoreEntry): SourceStoreEntry {
    const cacheKey = this.key(type, id);
    this.memoryCache.set(cacheKey, entry);
    this.scheduleDiskWrite(cacheKey, entry);
    return entry;
  }

  private scheduleDiskWrite(cacheKey: string, entry: SourceStoreEntry): void {
    this.latestPendingWrite.set(cacheKey, entry);
    if (this.writeChains.has(cacheKey)) return;

    const task = (async () => {
      while (true) {
        const nextEntry = this.latestPendingWrite.get(cacheKey);
        if (!nextEntry) break;
        this.latestPendingWrite.delete(cacheKey);
        try {
          await fs.promises.mkdir(this.dir, { recursive: true });
          const file = this.filePath(cacheKey);
          const tmp = `${file}.tmp`;
          await fs.promises.writeFile(tmp, JSON.stringify(nextEntry), 'utf8');
          await fs.promises.rename(tmp, file);
        } catch (err) {
          console.warn('[source-store] 保存片源缓存失败:', err);
        }
      }
    })().finally(() => {
      this.writeChains.delete(cacheKey);
      if (this.latestPendingWrite.has(cacheKey)) {
        const pending = this.latestPendingWrite.get(cacheKey)!;
        this.scheduleDiskWrite(cacheKey, pending);
      }
    });

    this.writeChains.set(cacheKey, task);
  }

  /** 合并单季/增量缓存，避免每次保存都全量上传所有季并防止覆盖其他季数据 */
  mergeSave(type: TMDBMediaType, id: number, patch: SourceStoreEntry): SourceStoreEntry {
    const cacheKey = this.key(type, id);
    let existing = this.memoryCache.get(cacheKey) ?? null;
    if (!existing) {
      const file = this.filePath(cacheKey);
      if (fs.existsSync(file)) {
        try {
          existing = JSON.parse(fs.readFileSync(file, 'utf8')) as SourceStoreEntry;
        } catch {
          existing = null;
        }
      }
    }
    const merged: SourceStoreEntry = {
      ...patch,
      seasons: {
        ...(existing?.seasons ?? {}),
        ...(patch.seasons ?? {}),
      },
      selectedBySeason: {
        ...(existing?.selectedBySeason ?? {}),
        ...(patch.selectedBySeason ?? {}),
      },
    };
    return this.save(type, id, merged);
  }

  /** 仅更新当前季的用户所选站点与线路，免去全量序列化传输 */
  updateSelection(
    type: TMDBMediaType,
    id: number,
    seasonKey: string,
    selection: { sourceId: string; flagIdx: number },
  ): SourceStoreEntry | null {
    const cacheKey = this.key(type, id);
    let existing = this.memoryCache.get(cacheKey) ?? null;
    if (!existing) {
      const file = this.filePath(cacheKey);
      if (!fs.existsSync(file)) return null;
      try {
        existing = JSON.parse(fs.readFileSync(file, 'utf8')) as SourceStoreEntry;
      } catch {
        return null;
      }
    }
    const next: SourceStoreEntry = {
      ...existing,
      selectedBySeason: {
        ...(existing.selectedBySeason ?? {}),
        [seasonKey]: selection,
      },
    };
    return this.save(type, id, next);
  }

  /**
   * 当源站实时 detail 失败或返回空线路时，按 siteKey + vodId 查找之前检索持久化的 VodInfo 兜底。
   * 优先使用传入的 TMDB 提示做 O(1) 读取，其次回退历史/片单关联的 TMDB 记录与内存缓存。
   */
  findCachedVod(
    siteKey: string,
    vodId: string,
    hint?: { tmdbType?: TMDBMediaType; tmdbId?: number; season?: number },
  ): { vodInfo: VodInfo; cacheDate: number } | null {
    const pickFromEntry = (
      entry: SourceStoreEntry | null,
      preferredSeason?: string,
    ): { vodInfo: VodInfo; cacheDate: number } | null => {
      if (!entry?.seasons) return null;
      const orderedLists: StoredResolvedSource[][] = [];
      if (preferredSeason && Array.isArray(entry.seasons[preferredSeason])) {
        orderedLists.push(entry.seasons[preferredSeason]);
      }
      for (const [k, list] of Object.entries(entry.seasons)) {
        if (k === preferredSeason || !Array.isArray(list)) continue;
        orderedLists.push(list);
      }
      for (const list of orderedLists) {
        const hit = list.find(
          src =>
            src.siteKey === siteKey &&
            src.vodInfo?.vod_id === vodId &&
            Array.isArray(src.vodInfo.sources) &&
            src.vodInfo.sources.length > 0,
        );
        if (hit) {
          return { vodInfo: hit.vodInfo, cacheDate: entry.date };
        }
      }
      return null;
    };

    const triedKeys = new Set<string>();
    const tryTmdb = (
      type?: TMDBMediaType,
      id?: number,
      season?: number,
    ): { vodInfo: VodInfo; cacheDate: number } | null => {
      if (!type || !id || !Number.isFinite(id)) return null;
      const cacheKey = this.key(type, id);
      if (triedKeys.has(cacheKey)) return null;
      triedKeys.add(cacheKey);
      const preferredSeason = type === 'tv' ? String(Math.max(1, season ?? 1)) : '0';
      return pickFromEntry(this.get(type, id), preferredSeason);
    };

    const byHint = tryTmdb(hint?.tmdbType, hint?.tmdbId, hint?.season);
    if (byHint) return byHint;

    const history = store.getWatchHistoryItem(siteKey, vodId);
    const byHistory = tryTmdb(history?.tmdbType, history?.tmdbId, history?.tmdbSeason);
    if (byHistory) return byHistory;

    const favorite = store.findFavorite(siteKey, vodId);
    const byFavorite = tryTmdb(favorite?.tmdbType, favorite?.tmdbId, favorite?.tmdbSeason);
    if (byFavorite) return byFavorite;

    const user = profileId();
    for (const [cacheKey, entry] of this.memoryCache.entries()) {
      if (user ? !cacheKey.startsWith(user + '_') : !/^(?:tv|movie)_/.test(cacheKey)) continue;
      if (triedKeys.has(cacheKey)) continue;
      const found = pickFromEntry(entry);
      if (found) return found;
    }

    return null;
  }

  clearAll(): void {
    this.memoryCache.clear();
    try {
      fs.rmSync(this.dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

export const sourceStore = new SourceStoreService();
