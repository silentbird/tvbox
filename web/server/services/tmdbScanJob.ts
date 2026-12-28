import type { MovieItem } from '../types.js';
import { jarBridgeService } from './jarBridge.js';
import { BUILTIN_PANSOU_SITE_KEY, BUILTIN_PANSOU_SITE_NAME, pansouService } from './pansou.js';
import { siteHealthService, type SearchTier } from './siteHealth.js';
import { runSitePoolSearch } from './siteSearchRunner.js';
import { spiderService } from './spider.js';
import { store } from './store.js';
import { profileId } from './accounts.js';

export type ScanJobMode = 'full' | 'jar' | 'deep' | 'supplement';
export type ScanJobState = 'starting' | 'searching' | 'done' | 'error' | 'cancelled';

export interface TmdbScanJobSummary {
  workKey: string;
  mediaType: 'movie' | 'tv';
  tmdbId: number;
  season: number;
  title: string;
  keyword: string;
  extraKeywords?: string[];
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
  extraKeywords: string[];
  includePage2: boolean;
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
    extraKeywords: job.extraKeywords.length > 0 ? [...job.extraKeywords] : undefined,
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
  private readonly jobsByUser = new Map<string, Map<string, ScanJobInternal>>();

  private get jobs() {
    const id = profileId() ?? 'admin';
    if (!this.jobsByUser.has(id)) this.jobsByUser.set(id, new Map());
    return this.jobsByUser.get(id)!;
  }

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
    extraKeywords?: string[];
    includePage2?: boolean;
    mode: ScanJobMode;
    tier?: SearchTier;
    force?: boolean;
  }): TmdbScanJobSummary {
    const workKey = `${params.mediaType}_${params.tmdbId}`;
    const keyword = params.keyword.trim();
    const extraKeywords: string[] = [];
    const seenKw = new Set([keyword.toLowerCase()]);
    for (const rawKw of params.extraKeywords ?? []) {
      const k = String(rawKw ?? '').trim();
      if (!k) continue;
      const lower = k.toLowerCase();
      if (seenKw.has(lower)) continue;
      seenKw.add(lower);
      extraKeywords.push(k);
      if (extraKeywords.length >= 4) break;
    }

    const existing = this.jobs.get(workKey);
    const requestedTier: SearchTier | undefined =
      params.mode === 'full' ? params.tier : 'full';

    if (
      existing &&
      !params.force &&
      (existing.state === 'starting' || existing.state === 'searching') &&
      existing.mode === params.mode &&
      existing.keyword === keyword &&
      existing.extraKeywords.join('\u0000') === extraKeywords.join('\u0000') &&
      (!requestedTier || existing.requestedTier === requestedTier || existing.tier === requestedTier)
    ) {
      if (params.title) existing.title = params.title;
      existing.season = params.season;
      return toSummary(existing);
    }

    // 续搜/增量模式保留已有命中，防止中途刷新丢失结果
    const shouldCarryPrevious =
      existing &&
      (params.mode === 'deep' ||
        params.mode === 'supplement' ||
        (requestedTier === 'rest' && existing.mode === 'full' && existing.keyword === keyword));

    const carryExcludeKeys =
      requestedTier === 'rest' &&
      existing &&
      existing.mode === 'full' &&
      existing.keyword === keyword &&
      existing.searchedKeys.size > 0
        ? new Set(existing.searchedKeys)
        : undefined;
    const carryItems = shouldCarryPrevious ? [...existing.items] : [];

    if (existing) {
      this.cancelJobInternal(existing);
    }

    if ((params.mode === 'full' || params.mode === 'supplement') && requestedTier !== 'rest' && keyword) {
      store.addSearchHistory(keyword);
    }

    const defaultTier: SearchTier = 'full';

    const job: ScanJobInternal = {
      workKey,
      mediaType: params.mediaType,
      tmdbId: params.tmdbId,
      season: params.season,
      title: params.title || keyword,
      keyword,
      extraKeywords,
      includePage2: Boolean(params.includePage2 || params.mode === 'deep'),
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

  private async runPanSouForKeywords(job: ScanJobInternal, keywords: string[]): Promise<void> {
    if (!pansouService.isEnabled() || job.cancelled || keywords.length === 0) return;
    const seen = new Set<string>();
    const merged: MovieItem[] = [];
    let lastError: string | undefined;

    await Promise.all(
      keywords.map(async kw => {
        if (job.cancelled) return;
        try {
          const list = await pansouService.search(kw, { limit: 24, timeoutMs: 12_000 });
          for (const item of list) {
            const k = `${item.sourceKey}|${item.vod_id}`;
            if (!seen.has(k)) {
              seen.add(k);
              merged.push(item);
            }
          }
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }),
    );

    if (job.cancelled) return;
    job.finished += 1;
    job.searchedKeys.add(BUILTIN_PANSOU_SITE_KEY);
    if (merged.length > 0) {
      job.items.push(...merged);
    }
    this.broadcast(job, {
      type: 'site',
      job: toSummary(job),
      siteKey: BUILTIN_PANSOU_SITE_KEY,
      siteName: BUILTIN_PANSOU_SITE_NAME,
      items: merged,
      error: merged.length === 0 ? lastError : undefined,
    });
  }

  private async runJob(job: ScanJobInternal): Promise<void> {
    try {
      const onlyJar = job.mode === 'jar';
      const isDeep = job.mode === 'deep';
      const isSupplement = job.mode === 'supplement';
      const panSouEnabled = !onlyJar && pansouService.isEnabled();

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

      const emitSiteOutcome = ({
        site,
        items,
        error,
      }: {
        site: { key: string; name: string };
        items: MovieItem[];
        error?: string;
      }) => {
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
      };

      if (isDeep) {
        const allExec = spiderService.getAllExecutableSearchableSites();
        const deepSel = siteHealthService.selectDeepExpandSites(allExec);
        const extraKwSites =
          job.extraKeywords.length > 0
            ? siteHealthService.selectMultiKeywordSites(allExec, 48)
            : [];
        // 深度扩搜也会对已启用的网盘/高分站用主关键词补拉第 2 页，防止老 IP 挤出新剧
        const enabledPanPage2Sites = spiderService
          .getSearchableSites()
          .filter(s => siteHealthService.isPanOrPriorityExpandSite(s))
          .slice(0, 24);

        const totalUnits =
          deepSel.sites.length +
          enabledPanPage2Sites.length +
          extraKwSites.length * job.extraKeywords.length +
          (panSouEnabled ? 1 : 0);

        job.tier = 'full';
        job.total = totalUnits;
        job.totalEligible = totalUnits;
        job.remainingCount = 0;
        job.skippedCooldownCount = 0;
        job.state = 'searching';
        this.broadcast(job, { type: 'state', job: toSummary(job) });

        if (totalUnits === 0) {
          job.state = 'done';
          job.finishedAt = Date.now();
          this.broadcast(job, { type: 'done', job: toSummary(job) });
          job.subscribers.clear();
          this.scheduleCleanup(job);
          return;
        }

        const tasks: Array<Promise<void>> = [];
        if (panSouEnabled) {
          tasks.push(this.runPanSouForKeywords(job, [job.keyword, ...job.extraKeywords]));
        }
        if (deepSel.sites.length > 0) {
          tasks.push(
            runSitePoolSearch({
              sites: deepSel.sites,
              keyword: job.keyword,
              includePage2: true,
              page2MinHits: 8,
              isCancelled: () => job.cancelled,
              onSiteDone: emitSiteOutcome,
            }),
          );
        }
        if (enabledPanPage2Sites.length > 0) {
          tasks.push(
            runSitePoolSearch({
              sites: enabledPanPage2Sites,
              keyword: job.keyword,
              includePage2: true,
              page2MinHits: 4,
              isCancelled: () => job.cancelled,
              onSiteDone: emitSiteOutcome,
            }),
          );
        }
        if (extraKwSites.length > 0 && job.extraKeywords.length > 0) {
          tasks.push(
            (async () => {
              for (const extraKw of job.extraKeywords) {
                if (job.cancelled) return;
                await runSitePoolSearch({
                  sites: extraKwSites,
                  keyword: extraKw,
                  includePage2: false,
                  isCancelled: () => job.cancelled,
                  onSiteDone: emitSiteOutcome,
                });
              }
            })(),
          );
        }

        await Promise.all(tasks);
        if (job.cancelled) return;

        job.state = 'done';
        job.finishedAt = Date.now();
        this.broadcast(job, { type: 'done', job: toSummary(job) });
        job.subscribers.clear();
        this.scheduleCleanup(job);
        return;
      }

      const allSites = onlyJar
        ? spiderService.getJarSearchableSites()
        : spiderService.getSearchableSites();

      const selection = onlyJar
        ? siteHealthService.selectSearchSites(allSites, { tier: 'full', includeCooldown: true })
        : siteHealthService.selectSearchSites(allSites, {
            tier: job.requestedTier,
            excludeKeys: job.excludeKeys,
            includeCooldown: isSupplement,
          });

      const sites = selection.sites;
      const panSouUnit = panSouEnabled ? 1 : 0;
      const multiKwSites =
        job.extraKeywords.length > 0
          ? sites.filter(s => siteHealthService.isPanOrPriorityExpandSite(s)).slice(0, 32)
          : [];
      const extraUnits = multiKwSites.length * job.extraKeywords.length;

      job.tier = selection.effectiveTier;
      job.total = sites.length + extraUnits + panSouUnit;
      job.totalEligible = selection.totalEligible + panSouUnit;
      job.remainingCount = selection.remainingCount;
      job.skippedCooldownCount = selection.skippedCooldownCount;
      job.state = 'searching';
      this.broadcast(job, { type: 'state', job: toSummary(job) });

      if (job.total === 0) {
        job.state = 'done';
        job.finishedAt = Date.now();
        this.broadcast(job, { type: 'done', job: toSummary(job) });
        job.subscribers.clear();
        this.scheduleCleanup(job);
        return;
      }

      const tasks: Array<Promise<void>> = [];
      if (panSouEnabled) {
        tasks.push(this.runPanSouForKeywords(job, [job.keyword, ...job.extraKeywords]));
      }
      if (sites.length > 0) {
        tasks.push(
          runSitePoolSearch({
            sites,
            keyword: job.keyword,
            includePage2: job.includePage2,
            isCancelled: () => job.cancelled,
            onSiteDone: emitSiteOutcome,
          }),
        );
      }
      if (multiKwSites.length > 0 && job.extraKeywords.length > 0) {
        tasks.push(
          (async () => {
            for (const extraKw of job.extraKeywords) {
              if (job.cancelled) return;
              await runSitePoolSearch({
                sites: multiKwSites,
                keyword: extraKw,
                includePage2: false,
                isCancelled: () => job.cancelled,
                onSiteDone: emitSiteOutcome,
              });
            }
          })(),
        );
      }

      await Promise.all(tasks);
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
