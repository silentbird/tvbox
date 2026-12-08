import type { MovieItem } from '../types.js';
import { jarBridgeService } from './jarBridge.js';
import { siteHealthService, type SearchTier } from './siteHealth.js';
import { runSitePoolSearch } from './siteSearchRunner.js';
import { spiderService } from './spider.js';
import { store } from './store.js';

export type ScanJobMode = 'full' | 'jar';
export type ScanJobState = 'starting' | 'searching' | 'done' | 'error' | 'cancelled';

export interface TmdbScanJobSummary {
  workKey: string;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  season: number;
  title: string;
  keyword: string;
  mode: ScanJobMode;
  tier: SearchTier;
  state: ScanJobState;
  finished: number;
  total: number;
  totalEligible: number;
  remainingCount: number;
  skippedCooldownCount: number;
  startedAt: number;
  finishedAt: number | null;
  error?: string;
  itemCount: number;
}

export type TmdbScanJobEvent =
  | { type: 'snapshot'; job: TmdbScanJobSummary; items: MovieItem[] }
  | { type: 'state'; job: TmdbScanJobSummary }
  | {
      type: 'site';
      job: TmdbScanJobSummary;
      siteKey: string;
      siteName: string;
      items: MovieItem[];
      error?: string;
    }
  | { type: 'done'; job: TmdbScanJobSummary }
  | { type: 'error'; job: TmdbScanJobSummary; error: string }
  | { type: 'cancelled'; job: TmdbScanJobSummary };

interface ScanJobInternal {
  workKey: string;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  season: number;
  title: string;
  keyword: string;
  mode: ScanJobMode;
  requestedTier?: SearchTier;
  tier: SearchTier;
  state: ScanJobState;
  finished: number;
  total: number;
  totalEligible: number;
  remainingCount: number;
  skippedCooldownCount: number;
  searchedKeys: Set<string>;
  excludeKeys?: Set<string>;
  startedAt: number;
  finishedAt: number | null;
  error?: string;
  items: MovieItem[];
  cancelled: boolean;
  subscribers: Set<(evt: TmdbScanJobEvent) => void>;
  cleanupTimer: NodeJS.Timeout | null;
}

const FINISHED_RETENTION_MS = 10 * 60_000;

function toSummary(job: ScanJobInternal): TmdbScanJobSummary {
  return {
    workKey: job.workKey,
    mediaType: job.mediaType,
    tmdbId: job.tmdbId,
    season: job.season,
    title: job.title,
    keyword: job.keyword,
    mode: job.mode,
    tier: job.tier,
    state: job.state,
    finished: job.finished,
    total: job.total,
    totalEligible: job.totalEligible,
    remainingCount: job.remainingCount,
    skippedCooldownCount: job.skippedCooldownCount,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error,
    itemCount: job.items.length,
  };
}

class TmdbScanJobService {
  private jobs = new Map<string, ScanJobInternal>();

  getActiveJobs(): TmdbScanJobSummary[] {
    const out: TmdbScanJobSummary[] = [];
    for (const job of this.jobs.values()) {
      if (job.state === 'starting' || job.state === 'searching') {
        out.push(toSummary(job));
      }
    }
    return out;
  }

  getJobSummary(workKey: string): TmdbScanJobSummary | null {
    const job = this.jobs.get(workKey);
    return job ? toSummary(job) : null;
  }

  startJob(params: {
    mediaType: 'movie' | 'tv';
    tmdbId: number;
    season: number;
    title: string;
    keyword: string;
    mode: ScanJobMode;
    tier?: SearchTier;
    force?: boolean;
  }): TmdbScanJobSummary {
    const workKey = `${params.mediaType}_${params.tmdbId}`;
    const keyword = params.keyword.trim();
    const existing = this.jobs.get(workKey);
    const requestedTier: SearchTier | undefined =
      params.mode === 'jar' ? 'full' : params.tier;

    if (
      existing &&
      !params.force &&
      (existing.state === 'starting' || existing.state === 'searching') &&
      existing.mode === params.mode &&
      existing.keyword === keyword &&
      (!requestedTier || existing.requestedTier === requestedTier || existing.tier === requestedTier)
    ) {
      if (params.title) existing.title = params.title;
      existing.season = params.season;
      return toSummary(existing);
    }

    // 如果是续搜剩余站点，保留同关键词旧任务已搜过的站点集合与已有命中，防止刷新丢结果
    const carryExcludeKeys =
      requestedTier === 'rest' &&
      existing &&
      existing.mode === 'full' &&
      existing.keyword === keyword &&
      existing.searchedKeys.size > 0
        ? new Set(existing.searchedKeys)
        : undefined;
    const carryItems =
      requestedTier === 'rest' &&
      existing &&
      existing.mode === 'full' &&
      existing.keyword === keyword
        ? [...existing.items]
        : [];

    if (existing) {
      this.cancelJobInternal(existing);
    }

    if (params.mode === 'full' && requestedTier !== 'rest' && keyword) {
      store.addSearchHistory(keyword);
    }

    const defaultTier: SearchTier =
      params.mode === 'jar'
        ? 'full'
        : requestedTier ?? (store.getSiteSearchPolicy().curatedFirst ? 'curated' : 'full');

    const job: ScanJobInternal = {
      workKey,
      mediaType: params.mediaType,
      tmdbId: params.tmdbId,
      season: params.season,
      title: params.title || keyword,
      keyword,
      mode: params.mode,
      requestedTier,
      tier: defaultTier,
      state: params.mode === 'jar' ? 'starting' : 'searching',
      finished: 0,
      total: 0,
      totalEligible: 0,
      remainingCount: 0,
      skippedCooldownCount: 0,
      searchedKeys: carryExcludeKeys ? new Set(carryExcludeKeys) : new Set(),
      excludeKeys: carryExcludeKeys,
      startedAt: Date.now(),
      finishedAt: null,
      items: carryItems,
      cancelled: false,
      subscribers: new Set(),
      cleanupTimer: null,
    };

    this.jobs.set(workKey, job);
    void this.runJob(job);
    return toSummary(job);
  }

  cancelJob(workKey: string): boolean {
    const job = this.jobs.get(workKey);
    if (!job) return false;
    this.cancelJobInternal(job);
    return true;
  }

  subscribe(workKey: string, listener: (evt: TmdbScanJobEvent) => void): (() => void) | null {
    const job = this.jobs.get(workKey);
    if (!job) return null;

    listener({
      type: 'snapshot',
      job: toSummary(job),
      items: [...job.items],
    });

    if (job.state === 'starting' || job.state === 'searching') {
      job.subscribers.add(listener);
      return () => {
        job.subscribers.delete(listener);
      };
    }

    return () => {};
  }

  private cancelJobInternal(job: ScanJobInternal): void {
    if (job.cleanupTimer) {
      clearTimeout(job.cleanupTimer);
      job.cleanupTimer = null;
    }
    const wasRunning = job.state === 'starting' || job.state === 'searching';
    job.cancelled = true;
    if (wasRunning) {
      job.state = 'cancelled';
      job.finishedAt = Date.now();
      this.broadcast(job, { type: 'cancelled', job: toSummary(job) });
    }
    job.subscribers.clear();
    if (this.jobs.get(job.workKey) === job) {
      this.jobs.delete(job.workKey);
    }
  }

  private broadcast(job: ScanJobInternal, evt: TmdbScanJobEvent): void {
    for (const fn of job.subscribers) {
      try {
        fn(evt);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private scheduleCleanup(job: ScanJobInternal): void {
    if (job.cleanupTimer) clearTimeout(job.cleanupTimer);
    job.cleanupTimer = setTimeout(() => {
      if (this.jobs.get(job.workKey) === job) {
        this.jobs.delete(job.workKey);
      }
    }, FINISHED_RETENTION_MS);
    job.cleanupTimer.unref();
  }

  private async runJob(job: ScanJobInternal): Promise<void> {
    try {
      const onlyJar = job.mode === 'jar';

      if (onlyJar) {
        const status = await jarBridgeService.getStatus(true);
        if (job.cancelled) return;
        if (!status.enabled) {
          throw new Error('请先在设置页启用 Android JAR 桥接');
        }
        if (status.state !== 'running') {
          job.state = 'starting';
          this.broadcast(job, { type: 'state', job: toSummary(job) });
          await jarBridgeService.start();
          if (job.cancelled) return;
        }
      }

      const allSites = onlyJar
        ? spiderService.getJarSearchableSites()
        : spiderService.getSearchableSites();

      const selection = onlyJar
        ? siteHealthService.selectSearchSites(allSites, { tier: 'full', includeCooldown: true })
        : siteHealthService.selectSearchSites(allSites, {
            tier: job.requestedTier,
            excludeKeys: job.excludeKeys,
          });

      const sites = selection.sites;
      job.tier = selection.effectiveTier;
      job.total = sites.length;
      job.totalEligible = selection.totalEligible;
      job.remainingCount = selection.remainingCount;
      job.skippedCooldownCount = selection.skippedCooldownCount;
      job.state = 'searching';
      this.broadcast(job, { type: 'state', job: toSummary(job) });

      if (sites.length === 0) {
        job.state = 'done';
        job.finishedAt = Date.now();
        this.broadcast(job, { type: 'done', job: toSummary(job) });
        job.subscribers.clear();
        this.scheduleCleanup(job);
        return;
      }

      await runSitePoolSearch({
        sites,
        keyword: job.keyword,
        isCancelled: () => job.cancelled,
        onSiteDone: ({ site, items, error }) => {
          if (job.cancelled) return;
          job.finished += 1;
          job.searchedKeys.add(site.key);
          if (items.length > 0) {
            job.items.push(...items);
          }
          this.broadcast(job, {
            type: 'site',
            job: toSummary(job),
            siteKey: site.key,
            siteName: site.name,
            items,
            error,
          });
        },
      });
      if (job.cancelled) return;

      job.state = 'done';
      job.finishedAt = Date.now();
      this.broadcast(job, { type: 'done', job: toSummary(job) });
      job.subscribers.clear();
      this.scheduleCleanup(job);
    } catch (err) {
      if (job.cancelled) return;
      const msg = err instanceof Error ? err.message : String(err);
      job.state = 'error';
      job.error = msg;
      job.finishedAt = Date.now();
      this.broadcast(job, { type: 'error', job: toSummary(job), error: msg });
      job.subscribers.clear();
      this.scheduleCleanup(job);
    }
  }
}

export const tmdbScanJobService = new TmdbScanJobService();
