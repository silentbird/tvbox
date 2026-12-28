import {
  api,
  subscribeTmdbScanJob,
  type SiteSearchTier,
  type TmdbScanJobSummary,
} from './api';
import { buildRankContext, compareRankedSources, evaluateSourceRank } from './sourceRanking';
import {
  checkEpisodeMismatch,
  checkMediaTypeMismatch,
  isPanOrPrioritySite,
  matchSource,
  parsePlausibleYear,
  stripSearchPunctuation,
  verifyResolvedSourceMatch,
  type SourceMatchResult,
  type SourceMatchTarget,
} from './tmdbMatcher';
import type {
  JarBridgeStatus,
  MovieItem,
  SourceStoreEntry,
  StoredResolvedSource,
  StoredSourceHit,
  TMDBMediaType,
  VodInfo,
  VodMetadata,
} from './types';

export interface CachedVodDetail {
  siteKey: string;
  siteName: string;
  info: VodInfo;
  restored?: boolean;
}

export interface PreferSourceSeed {
  siteKey: string;
  siteName: string;
  info: VodInfo;
}

export interface TmdbScanSnapshot {
  workKey: string;
  mediaType: TMDBMediaType;
  tmdbId: number;
  season: number;
  seasonKey: string;
  title: string;
  keyword: string;
  customKeyword: string | null;
  extraMatchedKeywords: string[];
  cacheHydrated: boolean;

  searchingSites: boolean;
  activeScanMode: 'full' | 'jar' | 'deep' | 'supplement' | null;
  searchProgress: { finished: number; total: number };
  searchTier: SiteSearchTier;
  remainingSites: number;
  totalEligibleSites: number;
  skippedCooldownSites: number;
  hasSearchedSites: boolean;
  lastSearchDate: number | null;
  siteCount: number;

  jarPhase: 'idle' | 'starting' | 'searching';
  jarProgress: { finished: number; total: number };
  jarMsg: { type: 'ok' | 'err'; text: string } | null;
  expandMsg: { type: 'ok' | 'err'; text: string } | null;

  loadingDetailBatches: number;
  candidates: MovieItem[];
  detailCacheVersion: number;
  resolvedCount: number;

  isActive: boolean;
  finishedAt: number | null;
  lastFinishedSummary: string | null;
  dismissedToast: boolean;
}

interface SessionInternal {
  workKey: string;
  mediaType: TMDBMediaType;
  tmdbId: number;
  season: number;
  seasonKey: string;
  title: string;
  keyword: string;
  customKeyword: string | null;
  matchTarget: SourceMatchTarget | null;
  meta: VodMetadata | null;
  preferKey: string | null;

  cacheHydrated: boolean;
  hydratingPromise: Promise<void> | null;
  savedEntry: SourceStoreEntry | null;

  candidates: MovieItem[];
  pendingRawItems: MovieItem[];
  detailCache: Map<string, CachedVodDetail>;
  requestedSet: Set<string>;
  detailCacheVersion: number;
  batchSession: number;
  loadingDetailBatches: number;

  searchingSites: boolean;
  searchProgress: { finished: number; total: number };
  searchTier: SiteSearchTier;
  remainingSites: number;
  totalEligibleSites: number;
  skippedCooldownSites: number;
  hasSearchedSites: boolean;
  lastSearchDate: number | null;
  siteCount: number;

  jarPhase: 'idle' | 'starting' | 'searching';
  jarProgress: { finished: number; total: number };
  jarMsg: { type: 'ok' | 'err'; text: string } | null;
  jarAddedCount: number;
  expandMsg: { type: 'ok' | 'err'; text: string } | null;
  expandAddedCount: number;
  extraMatchedKeywords: string[];

  streamUnsub: (() => void) | null;
  streamToken: number;
  attachedJobStartedAt: number | null;
  attachedJobMode: 'full' | 'jar' | 'deep' | 'supplement' | null;
  onBridgeStatus?: (status: JarBridgeStatus) => void;

  dirtyForCache: boolean;
  lastSavedSig: string;
  finishedAt: number | null;
  lastFinishedSummary: string | null;
  dismissedToast: boolean;
  evictTimer: ReturnType<typeof setTimeout> | null;
  toastTimer: ReturnType<typeof setTimeout> | null;
  persistTimer: ReturnType<typeof setTimeout> | null;

  resolvedCountCacheKey: string;
  resolvedCountMatchTarget: SourceMatchTarget | null;
  cachedResolvedCount: number;

  snapshot: TmdbScanSnapshot;
}

export function getTmdbWorkKey(mediaType: TMDBMediaType, tmdbId: number): string {
  return `${mediaType}_${tmdbId}`;
}

function hitToMovie(h: StoredSourceHit): MovieItem {
  return {
    vod_id: h.vodId,
    vod_name: h.vodName,
    vod_year: h.vodYear,
    sourceKey: h.siteKey,
    sourceName: h.siteName,
  };
}

function movieToHit(m: MovieItem): StoredSourceHit {
  return {
    siteKey: m.sourceKey || '',
    siteName: m.sourceName,
    vodId: m.vod_id,
    vodName: m.vod_name,
    vodYear: m.vod_year,
  };
}

function computeSeasonResolvedCount(session: SessionInternal): number {
  if (!session.matchTarget) return 0;
  let count = 0;
  const seen = new Set<string>();
  for (const movie of session.candidates) {
    if (!movie.sourceKey) continue;
    const key = `${movie.sourceKey}|${movie.vod_id}`;
    if (seen.has(key)) continue;
    let m = matchSource(movie.vod_name, movie.vod_year, session.matchTarget);
    if (!m && session.preferKey && key === session.preferKey) {
      m = { confidence: 'sure', reason: null };
    }
    if (!m) continue;
    seen.add(key);
    const cached = session.detailCache.get(key);
    if (cached && cached.info.sources.length > 0) {
      const verified = verifyResolvedSourceMatch(cached.info, m, session.matchTarget, {
        isPreferKey: Boolean(session.preferKey && key === session.preferKey),
      });
      if (verified) {
        count += 1;
      }
    }
  }
  return count;
}

function getCachedSeasonResolvedCount(session: SessionInternal): number {
  const key = `${session.seasonKey}|${session.candidates.length}|${session.detailCacheVersion}|${session.preferKey ?? ''}`;
  if (
    session.resolvedCountMatchTarget === session.matchTarget &&
    session.resolvedCountCacheKey === key
  ) {
    return session.cachedResolvedCount;
  }
  const count = computeSeasonResolvedCount(session);
  session.resolvedCountMatchTarget = session.matchTarget;
  session.resolvedCountCacheKey = key;
  session.cachedResolvedCount = count;
  return count;
}

function getEffectiveMatchTarget(session: SessionInternal): SourceMatchTarget | null {
  if (!session.matchTarget) return null;
  if (session.extraMatchedKeywords.length === 0) return session.matchTarget;
  const seen = new Set(session.matchTarget.titles.map(t => t.toLowerCase()));
  const merged = [...session.matchTarget.titles];
  for (const kw of session.extraMatchedKeywords) {
    const clean = kw.trim();
    if (!clean) continue;
    const lower = clean.toLowerCase();
    if (!seen.has(lower)) {
      seen.add(lower);
      merged.push(clean);
    }
  }
  if (merged.length === session.matchTarget.titles.length) return session.matchTarget;
  return {
    ...session.matchTarget,
    titles: merged,
  };
}

/**
 * 为自动拉取详情排队：
 * 1) 优先处理年份匹配（±1年）的候选
 * 2) 为网盘/盘搜/4K 站点预留保底配额（panReserve），避免被大量无年份老电影挤出
 * 3) 第一轮限制单站无年份条目数（maxPerSiteUnyeared），避免单个多条站点吃光网盘配额
 */
export function prioritizePendingDetails<T extends { movie: MovieItem }>(
  pending: T[],
  options: {
    targetYear: number | null;
    quota: number;
    panReserve?: number;
    maxPerSiteUnyeared?: number;
  },
): T[] {
  const { targetYear, quota, panReserve = 28, maxPerSiteUnyeared = 4 } = options;
  if (quota <= 0 || pending.length === 0) return [];

  const yearPriority = (movie: MovieItem): number => {
    if (!targetYear) return 1;
    const y = parsePlausibleYear(movie.vod_year);
    if (y === null) return 1;
    const diff = Math.abs(y - targetYear);
    return diff <= 1 ? 0 : 2 + diff;
  };

  const panItems: T[] = [];
  const otherItems: T[] = [];
  const yearMatched: T[] = [];

  for (const item of pending) {
    const yp = yearPriority(item.movie);
    if (yp === 0) {
      yearMatched.push(item);
    } else if (isPanOrPrioritySite(item.movie.sourceKey, item.movie.sourceName)) {
      panItems.push(item);
    } else {
      otherItems.push(item);
    }
  }

  yearMatched.sort((a, b) => {
    const pa = isPanOrPrioritySite(a.movie.sourceKey, a.movie.sourceName) ? 0 : 1;
    const pb = isPanOrPrioritySite(b.movie.sourceKey, b.movie.sourceName) ? 0 : 1;
    return pa - pb;
  });

  panItems.sort((a, b) => {
    const aBuilt = a.movie.sourceKey === 'builtin_pansou' ? 0 : 1;
    const bBuilt = b.movie.sourceKey === 'builtin_pansou' ? 0 : 1;
    if (aBuilt !== bBuilt) return aBuilt - bBuilt;
    return yearPriority(a.movie) - yearPriority(b.movie);
  });

  otherItems.sort((a, b) => yearPriority(a.movie) - yearPriority(b.movie));

  const picked: T[] = [];
  const pickedSet = new Set<T>();
  const siteCounts = new Map<string, number>();

  const tryPush = (item: T, enforceSiteCap: boolean): boolean => {
    if (picked.length >= quota || pickedSet.has(item)) return false;
    const sk = item.movie.sourceKey || '';
    if (enforceSiteCap && sk && yearPriority(item.movie) > 0) {
      const cnt = siteCounts.get(sk) ?? 0;
      if (cnt >= maxPerSiteUnyeared) return false;
      siteCounts.set(sk, cnt + 1);
    }
    picked.push(item);
    pickedSet.add(item);
    return true;
  };

  for (const item of yearMatched) {
    if (picked.length >= quota) break;
    tryPush(item, false);
  }

  const panCap = Math.min(quota - picked.length, Math.max(0, panReserve));
  let panAdded = 0;
  for (const item of panItems) {
    if (panAdded >= panCap) break;
    if (tryPush(item, true)) panAdded += 1;
  }

  for (const item of otherItems) {
    if (picked.length >= quota) break;
    tryPush(item, true);
  }

  if (picked.length < quota) {
    for (const item of [...panItems, ...otherItems]) {
      if (picked.length >= quota) break;
      tryPush(item, false);
    }
  }

  return picked;
}

function buildSnapshot(session: SessionInternal): TmdbScanSnapshot {
  const isActive =
    session.searchingSites || session.jarPhase !== 'idle' || session.loadingDetailBatches > 0;
  return {
    workKey: session.workKey,
    mediaType: session.mediaType,
    tmdbId: session.tmdbId,
    season: session.season,
    seasonKey: session.seasonKey,
    title: session.title,
    keyword: session.keyword,
    customKeyword: session.customKeyword,
    extraMatchedKeywords: session.extraMatchedKeywords,
    cacheHydrated: session.cacheHydrated,
    searchingSites: session.searchingSites,
    activeScanMode: session.searchingSites || session.jarPhase !== 'idle' ? session.attachedJobMode : null,
    searchProgress: { ...session.searchProgress },
    searchTier: session.searchTier,
    remainingSites: session.remainingSites,
    totalEligibleSites: session.totalEligibleSites,
    skippedCooldownSites: session.skippedCooldownSites,
    hasSearchedSites: session.hasSearchedSites,
    lastSearchDate: session.lastSearchDate,
    siteCount: session.siteCount,
    jarPhase: session.jarPhase,
    jarProgress: { ...session.jarProgress },
    jarMsg: session.jarMsg ? { ...session.jarMsg } : null,
    expandMsg: session.expandMsg ? { ...session.expandMsg } : null,
    loadingDetailBatches: session.loadingDetailBatches,
    candidates: session.candidates,
    detailCacheVersion: session.detailCacheVersion,
    resolvedCount: getCachedSeasonResolvedCount(session),
    isActive,
    finishedAt: session.finishedAt,
    lastFinishedSummary: session.lastFinishedSummary,
    dismissedToast: session.dismissedToast,
  };
}

const EVICT_IDLE_MS = 5 * 60_000;
const TOAST_AUTO_DISMISS_MS = 12_000;

class TmdbScanManager {
  private sessions = new Map<string, SessionInternal>();
  private globalListeners = new Set<() => void>();
  private workListeners = new Map<string, Set<() => void>>();
  private cachedAllSnapshots: TmdbScanSnapshot[] = [];
  private syncedActiveOnce = false;

  subscribeAll = (listener: () => void): (() => void) => {
    this.globalListeners.add(listener);
    return () => {
      this.globalListeners.delete(listener);
    };
  };

  subscribeWork = (workKey: string, listener: () => void): (() => void) => {
    let set = this.workListeners.get(workKey);
    if (!set) {
      set = new Set();
      this.workListeners.set(workKey, set);
    }
    set.add(listener);
    const session = this.sessions.get(workKey);
    if (session?.evictTimer) {
      clearTimeout(session.evictTimer);
      session.evictTimer = null;
    }
    return () => {
      const current = this.workListeners.get(workKey);
      if (current) {
        current.delete(listener);
        if (current.size === 0) {
          this.workListeners.delete(workKey);
          const s = this.sessions.get(workKey);
          if (s) this.scheduleEvictIfIdle(s);
        }
      }
    };
  };

  getAllSnapshots = (): TmdbScanSnapshot[] => this.cachedAllSnapshots;

  getSnapshot = (workKey: string): TmdbScanSnapshot | null => {
    return this.sessions.get(workKey)?.snapshot ?? null;
  };

  getDetailCache(workKey: string): Map<string, CachedVodDetail> | null {
    return this.sessions.get(workKey)?.detailCache ?? null;
  }

  getSavedEntry(workKey: string): SourceStoreEntry | null {
    return this.sessions.get(workKey)?.savedEntry ?? null;
  }

  /**
   * 应用启动或刷新后调用：同步服务端正在进行的后台检索任务，使浮条与详情页即时恢复进度
   */
  syncActiveFromServer(): void {
    if (this.syncedActiveOnce) return;
    this.syncedActiveOnce = true;
    void api
      .getActiveTmdbScans()
      .then(({ jobs }) => {
        for (const job of jobs) {
          const session = this.getOrCreateSession(job.mediaType, job.tmdbId, job.season);
          if (job.title) session.title = job.title;
          if (job.keyword) session.keyword = job.keyword;
          if (
            !session.streamUnsub ||
            session.attachedJobStartedAt !== job.startedAt ||
            session.attachedJobMode !== job.mode
          ) {
            this.attachServerJob(session, job);
          }
        }
      })
      .catch(() => {
        this.syncedActiveOnce = false;
      });
  }

  private emit(session: SessionInternal): void {
    session.snapshot = buildSnapshot(session);
    this.rebuildAllSnapshots();
    const listeners = this.workListeners.get(session.workKey);
    if (listeners) {
      for (const fn of listeners) fn();
    }
    for (const fn of this.globalListeners) fn();
  }

  private rebuildAllSnapshots(): void {
    this.cachedAllSnapshots = Array.from(this.sessions.values()).map(s => s.snapshot);
  }

  private scheduleEvictIfIdle(session: SessionInternal): void {
    if (session.evictTimer) {
      clearTimeout(session.evictTimer);
      session.evictTimer = null;
    }
    const isActive =
      session.searchingSites || session.jarPhase !== 'idle' || session.loadingDetailBatches > 0;
    const hasSubscribers = (this.workListeners.get(session.workKey)?.size ?? 0) > 0;
    if (isActive || hasSubscribers) return;

    session.evictTimer = setTimeout(() => {
      const current = this.sessions.get(session.workKey);
      if (!current) return;
      const stillActive =
        current.searchingSites || current.jarPhase !== 'idle' || current.loadingDetailBatches > 0;
      const stillWatched = (this.workListeners.get(session.workKey)?.size ?? 0) > 0;
      if (!stillActive && !stillWatched) {
        if (current.toastTimer) clearTimeout(current.toastTimer);
        if (current.persistTimer) {
          clearTimeout(current.persistTimer);
          current.persistTimer = null;
        }
        if (current.dirtyForCache) {
          this.persistCacheNow(current);
        }
        this.sessions.delete(session.workKey);
        this.rebuildAllSnapshots();
        for (const fn of this.globalListeners) fn();
      }
    }, EVICT_IDLE_MS);
  }

  private getOrCreateSession(
    mediaType: TMDBMediaType,
    tmdbId: number,
    season: number,
  ): SessionInternal {
    const workKey = getTmdbWorkKey(mediaType, tmdbId);
    const existing = this.sessions.get(workKey);
    if (existing) {
      if (existing.evictTimer) {
        clearTimeout(existing.evictTimer);
        existing.evictTimer = null;
      }
      return existing;
    }

    const seasonKey = mediaType === 'tv' ? String(season) : '0';
    const session: SessionInternal = {
      workKey,
      mediaType,
      tmdbId,
      season,
      seasonKey,
      title: '',
      keyword: '',
      customKeyword: null,
      matchTarget: null,
      meta: null,
      preferKey: null,
      cacheHydrated: false,
      hydratingPromise: null,
      savedEntry: null,
      candidates: [],
      pendingRawItems: [],
      detailCache: new Map(),
      requestedSet: new Set(),
      detailCacheVersion: 0,
      batchSession: 0,
      loadingDetailBatches: 0,
      searchingSites: false,
      searchProgress: { finished: 0, total: 0 },
      searchTier: 'full',
      remainingSites: 0,
      totalEligibleSites: 0,
      skippedCooldownSites: 0,
      hasSearchedSites: false,
      lastSearchDate: null,
      siteCount: 0,
      jarPhase: 'idle',
      jarProgress: { finished: 0, total: 0 },
      jarMsg: null,
      jarAddedCount: 0,
      expandMsg: null,
      expandAddedCount: 0,
      extraMatchedKeywords: [],
      streamUnsub: null,
      streamToken: 0,
      attachedJobStartedAt: null,
      attachedJobMode: null,
      dirtyForCache: false,
      lastSavedSig: '',
      finishedAt: null,
      lastFinishedSummary: null,
      dismissedToast: false,
      evictTimer: null,
      toastTimer: null,
      persistTimer: null,
      resolvedCountCacheKey: '',
      resolvedCountMatchTarget: null,
      cachedResolvedCount: 0,
      snapshot: null as unknown as TmdbScanSnapshot,
    };
    session.snapshot = buildSnapshot(session);
    this.sessions.set(workKey, session);
    this.rebuildAllSnapshots();
    return session;
  }

  private mergePreferSource(session: SessionInternal, preferSource?: PreferSourceSeed): boolean {
    if (!preferSource) return false;
    const psKey = `${preferSource.siteKey}|${preferSource.info.vod_id}`;
    session.preferKey = psKey;
    const hadDetail = session.detailCache.has(psKey);
    session.detailCache.set(psKey, {
      siteKey: preferSource.siteKey,
      siteName: preferSource.siteName,
      info: preferSource.info,
    });
    session.requestedSet.add(psKey);
    let changed = !hadDetail;
    if (!session.candidates.some(m => `${m.sourceKey}|${m.vod_id}` === psKey)) {
      session.candidates = [
        {
          vod_id: preferSource.info.vod_id,
          vod_name: preferSource.info.vod_name,
          vod_pic: preferSource.info.vod_pic,
          vod_remarks: preferSource.info.vod_remarks,
          vod_year: preferSource.info.vod_year,
          sourceKey: preferSource.siteKey,
          sourceName: preferSource.siteName,
        },
        ...session.candidates,
      ];
      changed = true;
    }
    if (changed) {
      session.detailCacheVersion += 1;
    }
    return changed;
  }

  private mergeRouteCandidates(session: SessionInternal, routeCandidates?: MovieItem[]): boolean {
    if (!routeCandidates || routeCandidates.length === 0) return false;
    const seen = new Set(session.candidates.map(m => `${m.sourceKey}|${m.vod_id}`));
    const extra: MovieItem[] = [];
    for (const c of routeCandidates) {
      const k = `${c.sourceKey}|${c.vod_id}`;
      if (!seen.has(k)) {
        seen.add(k);
        extra.push(c);
      }
    }
    if (extra.length === 0) return false;
    session.candidates = [...session.candidates, ...extra];
    return true;
  }

  private ingestRawItems(
    session: SessionInternal,
    rawItems: MovieItem[],
    trackMode: 'full' | 'jar' | 'deep' | 'supplement' | null = null,
  ): boolean {
    if (rawItems.length === 0) return false;
    const effectiveTarget = getEffectiveMatchTarget(session);
    if (!effectiveTarget) {
      session.pendingRawItems.push(...rawItems);
      return false;
    }
    const anySeasonTarget: SourceMatchTarget = { ...effectiveTarget, season: null };
    const seen = new Set(session.candidates.map(p => `${p.sourceKey}|${p.vod_id}`));
    const fresh: MovieItem[] = [];
    for (const item of rawItems) {
      if (matchSource(item.vod_name, item.vod_year, anySeasonTarget) === null) continue;
      const k = `${item.sourceKey}|${item.vod_id}`;
      if (!seen.has(k)) {
        seen.add(k);
        fresh.push(item);
      }
    }
    if (fresh.length === 0) return false;
    if (trackMode === 'jar') {
      session.jarAddedCount += fresh.length;
    } else if (trackMode === 'deep' || trackMode === 'supplement') {
      session.expandAddedCount += fresh.length;
    }
    session.candidates = [...session.candidates, ...fresh];
    session.dirtyForCache = true;
    return true;
  }

  private drainPendingRawItems(session: SessionInternal): boolean {
    if (!session.matchTarget || session.pendingRawItems.length === 0) return false;
    const pending = session.pendingRawItems;
    session.pendingRawItems = [];
    const added = this.ingestRawItems(session, pending, session.attachedJobMode);
    if (added && session.attachedJobMode === 'jar' && session.jarPhase === 'idle' && session.jarAddedCount > 0) {
      session.jarMsg = {
        type: 'ok',
        text: `JAR 补搜完成，新增 ${session.jarAddedCount} 个候选（正自动拉取线路并缓存）`,
      };
    }
    return added;
  }

  /**
   * 详情页进入作品时调用：
   * 1. 若前端会话已就绪直接复用，并检查服务端是否有正在运行的后台任务；
   * 2. 若未初始化（含刷新页面/新标签页），同时读取服务端缓存与服务端后台任务状态，自动无缝接回进度。
   */
  ensureHydrated(params: {
    mediaType: TMDBMediaType;
    tmdbId: number;
    season: number;
    title?: string;
    routeCandidates?: MovieItem[];
    searchedAllSites?: boolean;
    preferSource?: PreferSourceSeed;
    preferKey?: string | null;
  }): void {
    if (!Number.isFinite(params.tmdbId)) return;
    const session = this.getOrCreateSession(params.mediaType, params.tmdbId, params.season);
    if (params.title) session.title = params.title;
    if (params.preferKey) session.preferKey = params.preferKey;

    const token = session.streamToken;
    if (session.cacheHydrated) {
      let changed = false;
      if (this.mergeRouteCandidates(session, params.routeCandidates)) changed = true;
      if (this.mergePreferSource(session, params.preferSource)) changed = true;
      if (changed) {
        this.emit(session);
        this.schedulePendingDetails(session, 'restore');
      }
      // 若当前没有活跃订阅，探测一次服务端是否有后台任务正在跑（例如其它设备/标签页触发）
      if (!session.streamUnsub && !session.hydratingPromise) {
        void api
          .getTmdbScanStatus(params.mediaType, params.tmdbId)
          .then(({ job }) => {
            if (!job || session.streamToken !== token) return;
            const isRunning = job.state === 'starting' || job.state === 'searching';
            if (isRunning && session.attachedJobStartedAt !== job.startedAt) {
              this.attachServerJob(session, job);
            }
          })
          .catch(() => {});
      }
      return;
    }

    if (session.hydratingPromise) return;

    const status = api.getTmdbScanStatus(params.mediaType, params.tmdbId).catch(() => ({ job: null }));
    const cache = api.getSourceCache(params.mediaType, params.tmdbId).catch(() => ({ entry: null }));
    session.hydratingPromise = cache.then(async ({ entry }) => {
      session.savedEntry = entry;
      if (entry) {
        for (const seasonList of Object.values(entry.seasons ?? {})) {
          for (const src of seasonList) {
            const detailItem: CachedVodDetail = {
              siteKey: src.siteKey,
              siteName: src.siteName,
              info: src.vodInfo,
              restored: true,
            };
            const vodKey = `${src.siteKey}|${src.vodInfo.vod_id}`;
            session.detailCache.set(vodKey, detailItem);
            session.requestedSet.add(vodKey);
            if (src.id && src.id !== vodKey) {
              session.detailCache.set(src.id, detailItem);
              session.requestedSet.add(src.id);
            }
          }
        }
        const existingBefore = session.candidates;
        session.candidates = entry.hits.map(hitToMovie);
        this.mergeRouteCandidates(session, existingBefore);
        this.mergeRouteCandidates(session, params.routeCandidates);
        this.mergePreferSource(session, params.preferSource);
        session.lastSearchDate = entry.date;
        session.siteCount = entry.siteCount;
        if (entry.customKeyword) {
          session.customKeyword = entry.customKeyword;
        }
        session.hasSearchedSites = true;
        session.detailCacheVersion += 1;
      } else if (params.searchedAllSites && (params.routeCandidates?.length ?? 0) > 0) {
        this.mergeRouteCandidates(session, params.routeCandidates);
        this.mergePreferSource(session, params.preferSource);
        session.lastSearchDate = Date.now();
        session.hasSearchedSites = true;
        session.dirtyForCache = true;
        session.detailCacheVersion += 1;
      } else {
        this.mergeRouteCandidates(session, params.routeCandidates);
        this.mergePreferSource(session, params.preferSource);
        session.hasSearchedSites = false;
      }

      const publish = () => {
        this.drainPendingRawItems(session);
        this.emit(session);
        this.schedulePendingDetails(session, 'restore');
      };
      // 有缓存先展示一次。没有缓存时，等状态检查结束再决定是否需要启动新检索。
      if (entry) {
        session.cacheHydrated = true;
        publish();
      }
      const { job } = await status;
      session.cacheHydrated = true;
      session.hydratingPromise = null;

      // 状态请求期间若已手动重新检索或接管其他任务，不用旧响应覆盖它。
      if (job && session.streamToken === token) {
        const isRunning = job.state === 'starting' || job.state === 'searching';
        const isFreshDone =
          job.state === 'done' &&
          job.finishedAt !== null &&
          job.finishedAt > (entry?.date ?? 0);
        if (isRunning || isFreshDone) {
          const alreadyAttached =
            Boolean(session.streamUnsub) &&
            session.attachedJobStartedAt === job.startedAt &&
            session.attachedJobMode === job.mode;
          if (!alreadyAttached) {
            this.attachServerJob(session, job);
            return;
          }
        }
      }

      if (!entry) publish();
    });
  }

  /**
   * 同步当前详情页的元数据、季数、匹配目标（切季/加载完 TMDB 详情时调用，不会中断后台检索）
   */
  syncContext(params: {
    mediaType: TMDBMediaType;
    tmdbId: number;
    season: number;
    title: string;
    keyword: string;
    matchTarget: SourceMatchTarget | null;
    meta: VodMetadata | null;
    preferKey?: string | null;
  }): void {
    if (!Number.isFinite(params.tmdbId)) return;
    const session = this.sessions.get(getTmdbWorkKey(params.mediaType, params.tmdbId));
    if (!session) return;

    const seasonChanged = session.season !== params.season;
    const hadTarget = Boolean(session.matchTarget);
    const hadMeta = Boolean(session.meta);

    session.season = params.season;
    session.seasonKey = params.mediaType === 'tv' ? String(params.season) : '0';
    if (params.title) session.title = params.title;
    if (params.keyword) session.keyword = params.keyword;
    session.matchTarget = params.matchTarget;
    session.meta = params.meta;
    if (params.preferKey !== undefined) session.preferKey = params.preferKey;

    const drained = this.drainPendingRawItems(session);

    if (seasonChanged || drained || (!hadTarget && params.matchTarget) || (!hadMeta && params.meta)) {
      this.emit(session);
      this.schedulePendingDetails(session, 'restore');
      this.maybePersistCache(session);
    }
  }

  private applyJobStateToSession(session: SessionInternal, job: TmdbScanJobSummary): void {
    if (job.title) session.title = job.title;
    if (job.keyword) session.keyword = job.keyword;
    session.attachedJobStartedAt = job.startedAt;
    session.attachedJobMode = job.mode;

    if (job.mode === 'jar') {
      session.jarProgress = { finished: job.finished, total: job.total };
      if (job.state === 'starting') {
        session.jarPhase = 'starting';
      } else if (job.state === 'searching') {
        session.jarPhase = 'searching';
      } else {
        session.jarPhase = 'idle';
      }
    } else {
      session.searchProgress = { finished: job.finished, total: job.total };
      if (job.tier) session.searchTier = job.tier;
      if (typeof job.remainingCount === 'number') session.remainingSites = job.remainingCount;
      if (typeof job.totalEligible === 'number') session.totalEligibleSites = job.totalEligible;
      if (typeof job.skippedCooldownCount === 'number') {
        session.skippedCooldownSites = job.skippedCooldownCount;
      }
      if (job.tier === 'rest') {
        if (job.totalEligible && job.totalEligible > 0) {
          session.siteCount = job.totalEligible;
        }
      } else if (job.mode === 'full' && job.total > 0) {
        session.siteCount = job.total;
      }
      session.searchingSites = job.state === 'starting' || job.state === 'searching';
      if (job.state === 'done') {
        session.hasSearchedSites = true;
      }
    }
  }

  private attachServerJob(session: SessionInternal, initialJob: TmdbScanJobSummary): void {
    const isSameJob =
      session.attachedJobStartedAt === initialJob.startedAt &&
      session.attachedJobMode === initialJob.mode;
    this.stopLocalStream(session);
    const token = ++session.streamToken;

    if (initialJob.mode === 'jar' && !isSameJob) {
      session.jarAddedCount = 0;
      session.jarMsg = null;
    }
    if ((initialJob.mode === 'deep' || initialJob.mode === 'supplement') && !isSameJob) {
      session.expandAddedCount = 0;
      session.expandMsg = null;
    }
    session.finishedAt = null;
    session.lastFinishedSummary = null;
    session.dismissedToast = false;
    if (session.toastTimer) {
      clearTimeout(session.toastTimer);
      session.toastTimer = null;
    }

    this.applyJobStateToSession(session, initialJob);
    this.emit(session);

    session.streamUnsub = subscribeTmdbScanJob(
      session.workKey,
      evt => {
        if (session.streamToken !== token) return;

        if (evt.type === 'none') {
          session.streamUnsub = null;
          session.searchingSites = false;
          session.jarPhase = 'idle';
          this.emit(session);
          this.scheduleEvictIfIdle(session);
          return;
        }

        if (evt.type === 'snapshot') {
          this.applyJobStateToSession(session, evt.job);
          const added = this.ingestRawItems(session, evt.items, evt.job.mode);
          if (evt.job.state === 'done') {
            session.streamUnsub = null;
            this.handleJobDone(session, evt.job);
          } else if (evt.job.state === 'error') {
            session.streamUnsub = null;
            this.handleJobError(session, evt.job, evt.job.error || '检索失败');
          } else if (evt.job.state === 'cancelled') {
            session.streamUnsub = null;
            session.searchingSites = false;
            session.jarPhase = 'idle';
            this.emit(session);
            this.scheduleEvictIfIdle(session);
          } else {
            this.emit(session);
          }
          if (added) {
            this.schedulePendingDetails(session);
          }
          return;
        }

        if (evt.type === 'state') {
          const prevJarPhase = session.jarPhase;
          this.applyJobStateToSession(session, evt.job);
          if (prevJarPhase === 'starting' && session.jarPhase === 'searching' && session.onBridgeStatus) {
            void api
              .getJarBridgeStatus()
              .then(st => session.onBridgeStatus?.(st))
              .catch(() => {});
          }
          this.emit(session);
          return;
        }

        if (evt.type === 'site') {
          this.applyJobStateToSession(session, evt.job);
          const added = this.ingestRawItems(session, evt.items, evt.job.mode);
          this.emit(session);
          if (added) {
            this.schedulePendingDetails(session);
          }
          return;
        }

        if (evt.type === 'done') {
          session.streamUnsub = null;
          this.handleJobDone(session, evt.job);
          return;
        }

        if (evt.type === 'error') {
          session.streamUnsub = null;
          this.handleJobError(session, evt.job, evt.error);
          return;
        }

        if (evt.type === 'cancelled') {
          session.streamUnsub = null;
          session.searchingSites = false;
          session.jarPhase = 'idle';
          this.emit(session);
          this.scheduleEvictIfIdle(session);
        }
      },
      () => {
        if (session.streamToken !== token) return;
        session.streamUnsub = null;
        // SSE 意外抖动时不直接判死：延迟 1.5s 查询服务端状态，仍在跑则自动重连
        setTimeout(() => {
          if (session.streamToken !== token) return;
          void api
            .getTmdbScanStatus(session.mediaType, session.tmdbId)
            .then(({ job }) => {
              if (session.streamToken !== token) return;
              if (job && (job.state === 'starting' || job.state === 'searching')) {
                this.attachServerJob(session, job);
              } else if (job && job.state === 'done') {
                this.attachServerJob(session, job);
              } else {
                session.searchingSites = false;
                session.jarPhase = 'idle';
                if (session.attachedJobMode === 'jar') {
                  session.jarMsg = { type: 'err', text: 'JAR 站点补搜连接中断，请重试' };
                }
                this.emit(session);
                this.scheduleEvictIfIdle(session);
              }
            })
            .catch(() => {
              if (session.streamToken !== token) return;
              session.searchingSites = false;
              session.jarPhase = 'idle';
              this.emit(session);
              this.scheduleEvictIfIdle(session);
            });
        }, 1500);
      },
    );
  }

  private handleJobDone(session: SessionInternal, job: TmdbScanJobSummary): void {
    this.applyJobStateToSession(session, job);
    session.lastSearchDate = job.finishedAt || Date.now();
    session.hasSearchedSites = true;
    session.dirtyForCache = true;

    if (job.mode === 'jar') {
      session.jarPhase = 'idle';
      if (job.total === 0) {
        session.jarMsg = { type: 'ok', text: '当前配置中没有可搜索的 JAR 站点' };
      } else {
        session.jarMsg = {
          type: 'ok',
          text:
            session.jarAddedCount > 0
              ? `JAR 补搜完成，新增 ${session.jarAddedCount} 个候选（正自动拉取线路并缓存）`
              : `已检索 ${job.total} 个 JAR 站点，未发现新增片源`,
        };
      }
      // 立即落盘最新检索时间与候选（不等后续详情批次全部跑完，避免中途刷新丢记录）
      this.persistCacheNow(session);
      this.onScanFinished(session, 'jar');
    } else if (job.mode === 'deep' || job.mode === 'supplement') {
      session.searchingSites = false;
      const modeLabel = job.mode === 'deep' ? '深度扩搜' : `增量补搜「${job.keyword}」`;
      session.expandMsg = {
        type: 'ok',
        text:
          session.expandAddedCount > 0
            ? `${modeLabel}完成，新增 ${session.expandAddedCount} 个候选（正自动拉取线路并缓存）`
            : `${modeLabel}完成（共检测 ${job.total} 项），暂未发现新增匹配候选`,
      };
      this.persistCacheNow(session);
      this.onScanFinished(session, job.mode);
    } else {
      session.searchingSites = false;
      this.persistCacheNow(session);
      this.onScanFinished(session, 'full');
    }
  }

  private handleJobError(session: SessionInternal, job: TmdbScanJobSummary, error: string): void {
    this.applyJobStateToSession(session, job);
    session.searchingSites = false;
    session.jarPhase = 'idle';
    if (job.mode === 'jar') {
      session.jarMsg = { type: 'err', text: error || 'JAR 补搜失败' };
    } else if (job.mode === 'deep' || job.mode === 'supplement') {
      session.expandMsg = { type: 'err', text: error || '扩展检索失败' };
    }
    this.emit(session);
    this.scheduleEvictIfIdle(session);
  }

  private isNetworkFetchError(err: unknown): boolean {
    if (!(err instanceof Error)) return false;
    const msg = err.message.toLowerCase();
    return (
      err.name === 'TypeError' &&
      (msg.includes('failed to fetch') ||
        msg.includes('load failed') ||
        msg.includes('networkerror') ||
        msg.includes('network request failed'))
    );
  }

  private async startScanWithRetry(
    params: Parameters<typeof api.startTmdbScan>[0],
  ): Promise<{ job: TmdbScanJobSummary }> {
    try {
      return await api.startTmdbScan(params);
    } catch (err) {
      if (!this.isNetworkFetchError(err)) throw err;
      // 经过 Cloudflare Tunnel / HTTP2 长连接复用偶发断连时自动退避重试一次（服务端 startJob 幂等）
      await new Promise(resolve => setTimeout(resolve, 400));
      return api.startTmdbScan(params);
    }
  }

  /**
   * 启动全站流式检索（服务端后台托管，切页/返回/刷新均不中断）
   */
  startFullScan(params: {
    mediaType: TMDBMediaType;
    tmdbId: number;
    season: number;
    title: string;
    keyword: string;
    customKeyword?: string | null;
    matchTarget: SourceMatchTarget;
    meta: VodMetadata | null;
    tier?: SiteSearchTier;
    reset?: boolean;
  }): void {
    const keyword = params.keyword.trim();
    if (!keyword || !Number.isFinite(params.tmdbId)) return;

    const session = this.getOrCreateSession(params.mediaType, params.tmdbId, params.season);
    if (session.searchingSites && !params.reset && params.tier !== 'rest') return;

    this.stopLocalStream(session);

    session.title = params.title || session.title;
    session.keyword = keyword;
    if (params.customKeyword !== undefined) {
      session.customKeyword = params.customKeyword;
    }
    session.season = params.season;
    session.seasonKey = params.mediaType === 'tv' ? String(params.season) : '0';
    session.matchTarget = params.matchTarget;
    session.meta = params.meta;

    if (params.reset) {
      session.savedEntry = null;
      session.candidates = [];
      session.pendingRawItems = [];
      session.detailCache.clear();
      session.requestedSet.clear();
      session.batchSession += 1;
      session.loadingDetailBatches = 0;
      session.lastSavedSig = '';
      session.lastSearchDate = null;
      session.siteCount = 0;
      session.remainingSites = 0;
      session.totalEligibleSites = 0;
      session.skippedCooldownSites = 0;
      session.detailCacheVersion += 1;
      session.jarMsg = null;
      session.expandMsg = null;
      session.extraMatchedKeywords = [];
    }

    const strippedKw = stripSearchPunctuation(keyword);
    const autoExtraKeywords =
      strippedKw && strippedKw.toLowerCase() !== keyword.toLowerCase() ? [strippedKw] : undefined;

    session.cacheHydrated = true;
    session.searchingSites = true;
    if (params.tier !== 'rest') {
      session.hasSearchedSites = false;
    }
    if (params.tier) {
      session.searchTier = params.tier;
    }
    session.searchProgress = { finished: 0, total: 0 };
    session.finishedAt = null;
    session.lastFinishedSummary = null;
    session.dismissedToast = false;
    session.dirtyForCache = true;
    this.emit(session);

    const token = ++session.streamToken;
    void this.startScanWithRetry({
      type: params.mediaType,
      id: params.tmdbId,
      season: params.season,
      title: session.title,
      keyword,
      extraKeywords: autoExtraKeywords,
      mode: 'full',
      tier: params.tier,
      force: Boolean(params.reset || params.tier === 'rest'),
    })
      .then(({ job }) => {
        if (session.streamToken !== token) return;
        this.attachServerJob(session, job);
      })
      .catch(() => {
        if (session.streamToken !== token) return;
        session.searchingSites = false;
        session.hasSearchedSites = true;
        this.emit(session);
        this.scheduleEvictIfIdle(session);
      });
  }

  /**
   * 启动 Android JAR 站按需唤醒与补搜（服务端后台托管，返回/刷新不中断）
   */
  async startJarSupplement(params: {
    mediaType: TMDBMediaType;
    tmdbId: number;
    season: number;
    title: string;
    keyword: string;
    customKeyword: string | null;
    matchTarget: SourceMatchTarget;
    meta: VodMetadata | null;
    onBridgeStatus?: (status: JarBridgeStatus) => void;
  }): Promise<void> {
    const keyword = params.keyword.trim();
    if (!keyword || !Number.isFinite(params.tmdbId)) return;

    const session = this.getOrCreateSession(params.mediaType, params.tmdbId, params.season);
    if (session.jarPhase !== 'idle') return;

    session.title = params.title || session.title;
    session.keyword = keyword;
    session.customKeyword = params.customKeyword;
    session.season = params.season;
    session.seasonKey = params.mediaType === 'tv' ? String(params.season) : '0';
    session.matchTarget = params.matchTarget;
    session.meta = params.meta;
    session.onBridgeStatus = params.onBridgeStatus;
    session.jarMsg = null;
    session.jarAddedCount = 0;
    session.jarPhase = 'starting';
    session.jarProgress = { finished: 0, total: 0 };
    session.finishedAt = null;
    session.lastFinishedSummary = null;
    session.dismissedToast = false;
    this.emit(session);

    const token = ++session.streamToken;
    try {
      const { job } = await this.startScanWithRetry({
        type: params.mediaType,
        id: params.tmdbId,
        season: params.season,
        title: session.title,
        keyword,
        mode: 'jar',
        force: false,
      });
      if (session.streamToken !== token) return;
      this.attachServerJob(session, job);
    } catch (err) {
      if (session.streamToken !== token) return;
      session.jarPhase = 'idle';
      const rawMsg = err instanceof Error ? err.message : '';
      session.jarMsg = {
        type: 'err',
        text: this.isNetworkFetchError(err)
          ? `无法连接到服务端（${rawMsg || '网络中断'}），请检查网络或 Tunnel 连接后重试`
          : rawMsg || '启动 JAR 补搜失败',
      };
      this.emit(session);
      this.scheduleEvictIfIdle(session);
    }
  }

  /**
   * 详情页「深度扩搜」：临时解锁备选/网盘/慢速/熔断站 + 多关键词变体 + 第2页补漏 + PanSou 网盘聚合，结果增量合并
   */
  startDeepExpand(params: {
    mediaType: TMDBMediaType;
    tmdbId: number;
    season: number;
    title: string;
    keyword: string;
    extraKeywords?: string[];
    matchTarget: SourceMatchTarget;
    meta: VodMetadata | null;
  }): void {
    const keyword = params.keyword.trim();
    if (!keyword || !Number.isFinite(params.tmdbId)) return;

    const session = this.getOrCreateSession(params.mediaType, params.tmdbId, params.season);
    if (session.searchingSites) return;

    this.stopLocalStream(session);

    session.title = params.title || session.title;
    session.keyword = keyword;
    session.season = params.season;
    session.seasonKey = params.mediaType === 'tv' ? String(params.season) : '0';
    session.matchTarget = params.matchTarget;
    session.meta = params.meta;
    session.expandMsg = null;
    session.expandAddedCount = 0;
    for (const kw of params.extraKeywords ?? []) {
      const clean = kw.trim();
      if (clean && !session.extraMatchedKeywords.includes(clean)) {
        session.extraMatchedKeywords = [...session.extraMatchedKeywords, clean];
      }
    }

    session.cacheHydrated = true;
    session.searchingSites = true;
    session.attachedJobMode = 'deep';
    session.searchProgress = { finished: 0, total: 0 };
    session.finishedAt = null;
    session.lastFinishedSummary = null;
    session.dismissedToast = false;
    session.dirtyForCache = true;
    this.emit(session);

    const token = ++session.streamToken;
    void this.startScanWithRetry({
      type: params.mediaType,
      id: params.tmdbId,
      season: params.season,
      title: session.title,
      keyword,
      extraKeywords: params.extraKeywords,
      includePage2: true,
      mode: 'deep',
      force: true,
    })
      .then(({ job }) => {
        if (session.streamToken !== token) return;
        this.attachServerJob(session, job);
      })
      .catch(err => {
        if (session.streamToken !== token) return;
        session.searchingSites = false;
        session.expandMsg = {
          type: 'err',
          text: err instanceof Error ? err.message : '深度扩搜启动失败',
        };
        this.emit(session);
        this.scheduleEvictIfIdle(session);
      });
  }

  /**
   * 多关键词「增量补搜」：使用新关键词检索已启用站点与 PanSou，并将命中增量合并到现有结果中（不清空旧片源）
   */
  startSupplementScan(params: {
    mediaType: TMDBMediaType;
    tmdbId: number;
    season: number;
    title: string;
    keyword: string;
    extraKeywords?: string[];
    matchTarget: SourceMatchTarget;
    meta: VodMetadata | null;
  }): void {
    const keyword = params.keyword.trim();
    if (!keyword || !Number.isFinite(params.tmdbId)) return;

    const session = this.getOrCreateSession(params.mediaType, params.tmdbId, params.season);
    if (session.searchingSites) return;

    this.stopLocalStream(session);

    session.title = params.title || session.title;
    session.season = params.season;
    session.seasonKey = params.mediaType === 'tv' ? String(params.season) : '0';
    session.matchTarget = params.matchTarget;
    session.meta = params.meta;
    session.expandMsg = null;
    session.expandAddedCount = 0;
    if (!session.extraMatchedKeywords.includes(keyword)) {
      session.extraMatchedKeywords = [...session.extraMatchedKeywords, keyword];
    }
    for (const kw of params.extraKeywords ?? []) {
      const clean = kw.trim();
      if (clean && !session.extraMatchedKeywords.includes(clean)) {
        session.extraMatchedKeywords = [...session.extraMatchedKeywords, clean];
      }
    }

    session.cacheHydrated = true;
    session.searchingSites = true;
    session.attachedJobMode = 'supplement';
    session.searchProgress = { finished: 0, total: 0 };
    session.finishedAt = null;
    session.lastFinishedSummary = null;
    session.dismissedToast = false;
    session.dirtyForCache = true;
    this.emit(session);

    const token = ++session.streamToken;
    void this.startScanWithRetry({
      type: params.mediaType,
      id: params.tmdbId,
      season: params.season,
      title: session.title,
      keyword,
      extraKeywords: params.extraKeywords,
      includePage2: false,
      mode: 'supplement',
      force: true,
    })
      .then(({ job }) => {
        if (session.streamToken !== token) return;
        this.attachServerJob(session, job);
      })
      .catch(err => {
        if (session.streamToken !== token) return;
        session.searchingSites = false;
        session.expandMsg = {
          type: 'err',
          text: err instanceof Error ? err.message : '增量补搜启动失败',
        };
        this.emit(session);
        this.scheduleEvictIfIdle(session);
      });
  }

  clearJarMsg(workKey: string): void {
    const session = this.sessions.get(workKey);
    if (!session || !session.jarMsg) return;
    session.jarMsg = null;
    this.emit(session);
  }

  clearExpandMsg(workKey: string): void {
    const session = this.sessions.get(workKey);
    if (!session || !session.expandMsg) return;
    session.expandMsg = null;
    this.emit(session);
  }

  dismissToast(workKey: string): void {
    const session = this.sessions.get(workKey);
    if (!session) return;
    session.dismissedToast = true;
    if (session.toastTimer) {
      clearTimeout(session.toastTimer);
      session.toastTimer = null;
    }
    this.emit(session);
  }

  cancelScan(workKey: string): void {
    void api.cancelTmdbScan(workKey).catch(() => {});
    const session = this.sessions.get(workKey);
    if (!session) return;
    this.stopLocalStream(session);
    session.batchSession += 1;
    session.loadingDetailBatches = 0;
    session.searchingSites = false;
    session.jarPhase = 'idle';
    session.finishedAt = null;
    session.lastFinishedSummary = null;
    session.dismissedToast = true;
    if (session.candidates.length > 0 && !session.hasSearchedSites) {
      session.hasSearchedSites = true;
      session.lastSearchDate = Date.now();
    }
    this.emit(session);
    this.maybePersistCache(session);
    this.scheduleEvictIfIdle(session);
  }

  /**
   * 详情页手动切换片源/线路后同步持久化到服务端缓存
   */
  persistSelection(
    workKey: string,
    seasonKey: string,
    selection: { sourceId: string; flagIdx: number },
  ): void {
    const session = this.sessions.get(workKey);
    if (!session) return;
    if (session.savedEntry && !session.dirtyForCache) {
      session.savedEntry = {
        ...session.savedEntry,
        selectedBySeason: {
          ...(session.savedEntry.selectedBySeason ?? {}),
          [seasonKey]: selection,
        },
      };
      void api
        .saveSourceSelection(session.mediaType, session.tmdbId, seasonKey, selection)
        .then(res => {
          if (!res.ok) {
            this.persistCacheNow(session, { seasonKey, selection });
          }
        })
        .catch(() => {
          this.persistCacheNow(session, { seasonKey, selection });
        });
      return;
    }
    this.persistCacheNow(session, { seasonKey, selection });
  }

  private stopLocalStream(session: SessionInternal): void {
    session.streamToken += 1;
    if (session.streamUnsub) {
      session.streamUnsub();
      session.streamUnsub = null;
    }
  }

  private schedulePendingDetails(session: SessionInternal, mode: 'restore' | 'scan' = 'scan'): void {
    const effectiveTarget = getEffectiveMatchTarget(session);
    if (!session.cacheHydrated || !effectiveTarget) return;

    // hits 包含超时、空线路和验片淘汰的站点。已有本季可播快照时，只补新候选及指定站点。
    const saved = session.savedEntry;
    const reuse = mode === 'restore' && !session.searchingSites && session.jarPhase === 'idle' &&
      saved?.seasons[session.seasonKey]?.some(src =>
        src.confidence === 'sure' && src.vodInfo.sources.some(line => line.episodes.length > 0),
      ) && getCachedSeasonResolvedCount(session) > 0;
    const restoredHits = saved && reuse ? new Set(saved.hits.map(hit => `${hit.siteKey}|${hit.vodId}`)) : null;
    const selected = saved?.selectedBySeason?.[session.seasonKey]?.sourceId;

    const matched: Array<{ movie: MovieItem; match: SourceMatchResult }> = [];
    const seen = new Set<string>();
    for (const movie of session.candidates) {
      if (!movie.sourceKey) continue;
      const key = `${movie.sourceKey}|${movie.vod_id}`;
      if (seen.has(key)) continue;
      let m = matchSource(movie.vod_name, movie.vod_year, effectiveTarget);
      if (!m && session.preferKey && key === session.preferKey) {
        m = { confidence: 'sure', reason: null };
      }
      if (!m) continue;
      seen.add(key);
      matched.push({ movie, match: m });
    }

    const MAX_AUTO_DETAIL_SURE = 80;
    const MAX_AUTO_DETAIL_POSSIBLE = 20;

    let sureExistingCount = 0;
    let possibleExistingCount = 0;
    const surePendingAll: typeof matched = [];
    const possiblePendingAll: typeof matched = [];

    for (const item of matched) {
      const key = `${item.movie.sourceKey}|${item.movie.vod_id}`;
      const alreadyHandled = session.detailCache.has(key) || session.requestedSet.has(key);
      if (!alreadyHandled && restoredHits?.has(key) && key !== session.preferKey && key !== selected) continue;
      if (item.match.confidence === 'sure') {
        if (alreadyHandled) sureExistingCount += 1;
        else surePendingAll.push(item);
      } else {
        if (alreadyHandled) possibleExistingCount += 1;
        else possiblePendingAll.push(item);
      }
    }

    const sureQuota = Math.max(0, MAX_AUTO_DETAIL_SURE - sureExistingCount);
    const possibleQuota = Math.max(0, MAX_AUTO_DETAIL_POSSIBLE - possibleExistingCount);
    const preferPending = session.preferKey
      ? surePendingAll.filter(
          ({ movie }) => `${movie.sourceKey}|${movie.vod_id}` === session.preferKey,
        )
      : [];
    const targetYear = effectiveTarget.year;
    const restSureCandidates = session.preferKey
      ? surePendingAll.filter(
          ({ movie }) => `${movie.sourceKey}|${movie.vod_id}` !== session.preferKey,
        )
      : surePendingAll;

    const surePending = [
      ...preferPending,
      ...prioritizePendingDetails(restSureCandidates, {
        targetYear,
        quota: Math.max(0, sureQuota - preferPending.length),
        panReserve: 28,
        maxPerSiteUnyeared: 4,
      }),
    ];
    const possiblePending = prioritizePendingDetails(possiblePendingAll, {
      targetYear,
      quota: possibleQuota,
      panReserve: 8,
      maxPerSiteUnyeared: 3,
    });

    const queue = [...surePending, ...possiblePending];
    if (queue.length === 0) return;

    const batchId = session.batchSession;
    const batches: Array<typeof queue> = [];
    for (let i = 0; i < queue.length; i += 10) {
      batches.push(queue.slice(i, i + 10));
    }

    for (const item of queue) {
      session.requestedSet.add(`${item.movie.sourceKey}|${item.movie.vod_id}`);
    }

    session.loadingDetailBatches += 1;
    this.emit(session);

    const runBatches = async () => {
      try {
        for (const batch of batches) {
          if (session.batchSession !== batchId) return;
          try {
            const targets = batch.map(({ movie }) => ({ siteKey: movie.sourceKey!, vodId: movie.vod_id }));
            const progressive = targets.length > 1 && getCachedSeasonResolvedCount(session) === 0;
            for await (const results of api.batchSpiderDetails(targets, progressive)) {
              if (session.batchSession !== batchId) return;
              if (!results.length) continue;
              for (const r of results) {
                session.detailCache.set(`${r.siteKey}|${r.vodId}`, {
                  siteKey: r.siteKey,
                  siteName: r.siteName,
                  info: r.info,
                });
              }
              session.detailCacheVersion += 1;
              session.dirtyForCache = true;
              this.emit(session);
              this.scheduleIncrementalPersist(session);
            }
          } catch {
            // 忽略单批异常
          }
        }
      } finally {
        if (session.batchSession === batchId) {
          session.loadingDetailBatches = Math.max(0, session.loadingDetailBatches - 1);
          this.maybeFinalizeWhenIdle(session);
          this.emit(session);
          this.maybePersistCache(session);
          this.scheduleEvictIfIdle(session);
        }
      }
    };

    void runBatches();
  }

  private onScanFinished(session: SessionInternal, kind: 'full' | 'jar' | 'deep' | 'supplement'): void {
    const resolved = computeSeasonResolvedCount(session);
    if (kind === 'jar') {
      session.lastFinishedSummary =
        session.jarAddedCount > 0
          ? `JAR 补搜新增 ${session.jarAddedCount} 个候选`
          : `JAR 补搜完成，共 ${resolved} 个片源`;
    } else if (kind === 'deep' || kind === 'supplement') {
      const label = kind === 'deep' ? '深度扩搜' : '增量补搜';
      session.lastFinishedSummary =
        session.expandAddedCount > 0
          ? `${label}新增 ${session.expandAddedCount} 个候选`
          : `${label}完成，共 ${resolved} 个片源`;
    } else {
      session.lastFinishedSummary =
        resolved > 0 ? `共找到 ${resolved} 个片源，已缓存` : '检索完成，暂未匹配到片源';
    }
    this.maybeFinalizeWhenIdle(session);
    this.emit(session);
    this.maybePersistCache(session);
    this.scheduleEvictIfIdle(session);
  }

  private maybeFinalizeWhenIdle(session: SessionInternal): void {
    const isActive =
      session.searchingSites || session.jarPhase !== 'idle' || session.loadingDetailBatches > 0;
    if (isActive) return;

    if (session.lastFinishedSummary && !session.finishedAt) {
      const resolved = computeSeasonResolvedCount(session);
      if (session.jarAddedCount > 0 && session.lastFinishedSummary.startsWith('JAR 补搜新增')) {
        session.lastFinishedSummary = `JAR 补搜完成（新增 ${session.jarAddedCount} 个候选，共 ${resolved} 个片源）`;
      } else if (
        session.lastFinishedSummary.startsWith('共找到') ||
        session.lastFinishedSummary.startsWith('检索完成')
      ) {
        session.lastFinishedSummary =
          resolved > 0 ? `共找到 ${resolved} 个片源，已缓存` : '检索完成，暂未匹配到片源';
      }
      session.finishedAt = Date.now();
      session.dismissedToast = false;
      if (session.toastTimer) clearTimeout(session.toastTimer);
      session.toastTimer = setTimeout(() => {
        session.dismissedToast = true;
        session.toastTimer = null;
        this.emit(session);
      }, TOAST_AUTO_DISMISS_MS);
    }
  }

  private scheduleIncrementalPersist(session: SessionInternal): void {
    if (!session.cacheHydrated || !session.hasSearchedSites || !session.meta || !session.matchTarget) {
      return;
    }
    if (session.persistTimer) return;
    session.persistTimer = setTimeout(() => {
      session.persistTimer = null;
      if (session.dirtyForCache) {
        this.persistCacheNow(session);
      }
    }, 10_000);
  }

  private maybePersistCache(session: SessionInternal): void {
    if (
      !session.cacheHydrated ||
      !session.hasSearchedSites ||
      session.searchingSites ||
      session.jarPhase !== 'idle' ||
      session.loadingDetailBatches > 0 ||
      !session.meta ||
      !session.matchTarget ||
      !session.dirtyForCache
    ) {
      return;
    }
    if (session.persistTimer) {
      clearTimeout(session.persistTimer);
      session.persistTimer = null;
    }
    this.persistCacheNow(session);
  }

  private persistCacheNow(
    session: SessionInternal,
    override?: { seasonKey: string; selection: { sourceId: string; flagIdx: number } },
  ): void {
    if (!session.meta || !session.matchTarget || !Number.isFinite(session.tmdbId)) return;

    const rankContext = buildRankContext(session.mediaType, session.meta);
    const rankedList: Array<{
      stored: StoredResolvedSource;
      confidence: 'sure' | 'possible';
      rank: ReturnType<typeof evaluateSourceRank>;
    }> = [];
    const seen = new Set<string>();

    for (const movie of session.candidates) {
      if (!movie.sourceKey) continue;
      const id = `${movie.sourceKey}|${movie.vod_id}`;
      if (seen.has(id)) continue;
      let match = matchSource(movie.vod_name, movie.vod_year, session.matchTarget);
      if (!match && session.preferKey && id === session.preferKey) {
        match = { confidence: 'sure', reason: null };
      }
      if (!match) continue;
      seen.add(id);

      const cached = session.detailCache.get(id);
      if (!cached || cached.info.sources.length === 0) continue;

      const detailMatch = verifyResolvedSourceMatch(cached.info, match, session.matchTarget, {
        isPreferKey: Boolean(session.preferKey && id === session.preferKey),
      });
      if (!detailMatch) continue;

      const rank = evaluateSourceRank(
        cached.siteKey,
        cached.siteName,
        cached.info,
        rankContext,
        'balanced',
      );
      const maxEp = Math.max(0, ...cached.info.sources.map(s => s.episodes.length));
      const mismatch = checkEpisodeMismatch(maxEp, session.matchTarget);
      const mediaTypeMismatch = checkMediaTypeMismatch(cached.info, session.matchTarget);
      const durReason = rank.durationMismatchReason;
      const effectiveMediaMismatch =
        mediaTypeMismatch === '疑似电影版' && durReason?.startsWith('疑似电影版')
          ? null
          : mediaTypeMismatch;
      const reasons = [
        detailMatch.reason,
        mismatch,
        effectiveMediaMismatch,
        durReason,
        rank.isExtraOnly ? '仅预告/花絮' : null,
        rank.isNonVideo ? '非影视站点' : null,
        rank.isShortDramaMismatch ? '短剧/漫剧站点' : null,
      ].filter((r): r is string => Boolean(r));
      const finalConfidence: 'sure' | 'possible' =
        reasons.length > 0 ? 'possible' : detailMatch.confidence;
      const finalReason = reasons.length > 0 ? reasons.join(' · ') : detailMatch.reason;

      rankedList.push({
        stored: {
          id,
          siteKey: cached.siteKey,
          siteName: cached.siteName,
          vodInfo: cached.info,
          confidence: finalConfidence,
          reason: finalReason,
        },
        confidence: finalConfidence,
        rank,
      });
    }

    rankedList.sort((a, b) =>
      compareRankedSources(
        { confidence: a.confidence, rank: a.rank },
        { confidence: b.confidence, rank: b.rank },
        'balanced',
      ),
    );

    const storedSources = rankedList.map(r => r.stored);
    const saveDate = session.lastSearchDate || Date.now();
    const sig = `${session.mediaType}_${session.tmdbId}_${session.seasonKey}_${saveDate}_${session.candidates.length}_${storedSources.map(s => s.id).join(',')}`;
    if (!override && session.lastSavedSig === sig) return;
    session.lastSavedSig = sig;
    session.dirtyForCache = false;

    const existing = session.savedEntry;
    const selectedBySeason = { ...(existing?.selectedBySeason ?? {}) };
    if (override) {
      selectedBySeason[override.seasonKey] = override.selection;
    }

    const localEntry: SourceStoreEntry = {
      keyword: session.keyword || session.meta.title,
      customKeyword: session.customKeyword,
      date: saveDate,
      siteCount: session.siteCount || existing?.siteCount || 0,
      hits: session.candidates.filter(m => m.sourceKey).map(movieToHit),
      seasons: {
        ...(existing?.seasons ?? {}),
        [session.seasonKey]: storedSources,
      },
      selectedBySeason,
    };

    // 仅上传当前季 + hits，由服务端与已有其他季合并，避免多季全量重复上传撑爆请求体
    const mergeSeasons = Boolean(existing);
    const payloadEntry: SourceStoreEntry = mergeSeasons
      ? {
          ...localEntry,
          seasons: {
            [session.seasonKey]: storedSources,
          },
        }
      : localEntry;

    session.savedEntry = localEntry;
    void api
      .saveSourceCache(session.mediaType, session.tmdbId, payloadEntry, mergeSeasons)
      .catch(err => {
        console.warn('[tmdb-scan] 保存片源缓存失败:', err);
        if (session.lastSavedSig === sig) {
          session.lastSavedSig = '';
          session.dirtyForCache = true;
        }
        if (session.attachedJobMode === 'jar') {
          session.jarMsg = {
            type: 'err',
            text: `JAR 片源缓存保存失败：${err instanceof Error ? err.message : '请求异常'}`,
          };
          this.emit(session);
        }
      });
  }
}

export const tmdbScanManager = new TmdbScanManager();
