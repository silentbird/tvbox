import type { MovieItem } from '../types.js';
import { jarBridgeService } from './jarBridge.js';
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
  state: ScanJobState;
  finished: number;
  total: number;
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
  state: ScanJobState;
  finished: number;
  total: number;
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
    state: job.state,
    finished: job.finished,
    total: job.total,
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
    force?: boolean;
  }): TmdbScanJobSummary {
    const workKey = `${params.mediaType}_${params.tmdbId}`;
    const keyword = params.keyword.trim();
    const existing = this.jobs.get(workKey);

    if (
      existing &&
      !params.force &&
      (existing.state === 'starting' || existing.state === 'searching') &&
      existing.mode === params.mode &&
      existing.keyword === keyword
    ) {
      if (params.title) existing.title = params.title;
      existing.season = params.season;
      return toSummary(existing);
    }

    if (existing) {
      this.cancelJobInternal(existing);
    }

    if (params.mode === 'full' && keyword) {
      store.addSearchHistory(keyword);
    }

    const job: ScanJobInternal = {
      workKey,
      mediaType: params.mediaType,
      tmdbId: params.tmdbId,
      season: params.season,
      title: params.title || keyword,
      keyword,
      mode: params.mode,
      state: params.mode === 'jar' ? 'starting' : 'searching',
      finished: 0,
      total: 0,
      startedAt: Date.now(),
      finishedAt: null,
      items: [],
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

      const sites = onlyJar
        ? spiderService.getJarSearchableSites()
        : spiderService.getSearchableSites();
      job.total = sites.length;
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

      let cursor = 0;
      const concurrency = Math.min(onlyJar ? 4 : 8, sites.length);
      const timeoutMs = onlyJar ? 20_000 : 10_000;

      const worker = async () => {
        while (!job.cancelled) {
          const idx = cursor++;
          if (idx >= sites.length) return;
          const site = sites[idx];
          let items: MovieItem[] = [];
          let error: string | undefined;
          try {
            items = await Promise.race([
              spiderService.search(site.key, job.keyword, true, 1),
              new Promise<never>((_, reject) =>
                setTimeout(() => reject(new Error('timeout')), timeoutMs),
              ),
            ]);
          } catch (err) {
            error = err instanceof Error ? err.message : String(err);
          }
          if (job.cancelled) return;

          job.finished += 1;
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
        }
      };

      await Promise.all(Array.from({ length: concurrency }, () => worker()));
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
