import type {
  MovieItem,
  SiteBean,
  SiteHealthRecord,
  SiteProbeJobSummary,
  SiteProbeMode,
  SiteProbeScheduleStatus,
  SiteProbeScope,
  SiteScopeCounts,
  SiteSearchPolicy,
} from '../types.js';
import { configService, isSiteExecutable } from './config.js';
import { fetchDoubanCategory } from './douban.js';
import {
  isDirectMediaStreamUrl,
  probeMediaStreamOnServer,
} from './hlsProbe.js';
import { jarBridgeService } from './jarBridge.js';
import {
  analyzeHomeContent,
  analyzeVodDetail,
  type DetailContentSignal,
  type ListContentSignal,
  type StreamProbeSummary,
} from './siteContentAnalyzer.js';
import { siteHealthService } from './siteHealth.js';
import { withTimeout } from './siteSearchRunner.js';
import { spiderService } from './spider.js';
import { store } from './store.js';
import { tmdbService } from './tmdb.js';

export type SiteProbeJobEvent =
  | { type: 'snapshot'; job: SiteProbeJobSummary }
  | { type: 'start'; job: SiteProbeJobSummary; total: number }
  | {
      type: 'site';
      job: SiteProbeJobSummary;
      finished: number;
      total: number;
      key: string;
      name: string;
      ok: boolean;
      latencyMs: number;
      count: number;
      searchOk: boolean | null;
      searchCount: number;
      searchLatencyMs: number | null;
      error?: string;
      record: SiteHealthRecord;
    }
  | { type: 'done'; job: SiteProbeJobSummary; finished: number; total: number }
  | { type: 'cancelled'; job: SiteProbeJobSummary; finished: number; total: number }
  | { type: 'error'; job: SiteProbeJobSummary; error: string };

const FALLBACK_DEEP_KEYWORDS = ['藏海传', '庆余年', '流浪地球'];
const DEFAULT_QUICK_KEYWORD = '庆余年';

/**
 * 带真正 AbortSignal 取消的超时封装：
 * 超时时立刻 abort 底层 HTTP/DNS 请求，避免死站累积僵尸连接饿死 libuv DNS 线程池。
 */
function withAbortTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  ms: number,
  timeoutMessage: string,
): Promise<T> {
  const ac = new AbortController();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      ac.abort(new Error(timeoutMessage));
      reject(new Error(timeoutMessage));
    }, ms);

    let work: Promise<T>;
    try {
      work = fn(ac.signal);
    } catch (err) {
      clearTimeout(timer);
      settled = true;
      reject(err);
      return;
    }

    work.then(
      val => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          resolve(val);
        }
      },
      err => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      },
    );
  });
}

function parseUserKeywords(raw?: string): string[] {
  if (!raw || !raw.trim()) return [];
  const parts = raw
    .split(/[,，、;；|\n]+/)
    .map(s => s.trim())
    .filter(Boolean);
  return Array.from(new Set(parts)).slice(0, 3);
}

function isGoodFreshTitle(raw?: string): boolean {
  const title = (raw || '').trim();
  if (title.length < 2 || title.length > 10) return false;
  if (!/[\u4e00-\u9fa5]/.test(title)) return false;
  // 避开含季号/数字续集的歧义片名（如“信号2” vs “第二个信号”），优先用国内与豆瓣译名一致的独立热播片名
  if (/第\s*[0-9一二三四五六七八九十两]+\s*[季部]|season\s*\d+|[:：]/i.test(title)) return false;
  return true;
}

/**
 * 自动构建跨维度动态测试词矩阵（深度体检默认 3 词）：
 * 1) 近期热播新剧（优先从豆瓣热播剧/国产剧实时拉取，回退 TMDB 正在热播，确保与国内站命名一致，测「剧集追新」）
 * 2) 近期热门新电影（优先从豆瓣热门电影实时拉取，回退 TMDB 热映电影，测「新片上新 + 1080P/4K 画质」）
 * 3) 国民经典长剧（「庆余年」，测「片库覆盖度与多集完整度」）
 */
async function resolveProbeKeywords(mode: SiteProbeMode, rawInput?: string): Promise<string[]> {
  if (mode === 'home') return [];
  const userList = parseUserKeywords(rawInput);
  if (userList.length > 0) {
    return mode === 'quick' ? [userList[0]] : userList;
  }
  if (mode === 'quick') {
    return [DEFAULT_QUICK_KEYWORD];
  }

  let freshTvTitle: string | null = null;
  let freshMovieTitle: string | null = null;

  // 1) 优先豆瓣近期热播剧 + 近期热门电影（中文片名与国内采集站/网盘高度一致）
  const [doubanCnTv, doubanHotTv, doubanHotMovie] = await Promise.all([
    withTimeout(fetchDoubanCategory('cn_tv', 1), 3_500, 'douban cn_tv timeout').catch(() => []),
    withTimeout(fetchDoubanCategory('tv', 1), 3_500, 'douban tv timeout').catch(() => []),
    withTimeout(fetchDoubanCategory('movie', 1), 3_500, 'douban movie timeout').catch(() => []),
  ]);

  const tvPool = [...doubanCnTv, ...doubanHotTv];
  const pickedTv = tvPool.find(it => isGoodFreshTitle(it.vod_name));
  if (pickedTv?.vod_name) {
    freshTvTitle = pickedTv.vod_name.trim();
  }

  const pickedMovie = doubanHotMovie.find(
    it => isGoodFreshTitle(it.vod_name) && it.vod_name.trim() !== freshTvTitle,
  );
  if (pickedMovie?.vod_name) {
    freshMovieTitle = pickedMovie.vod_name.trim();
  }

  // 2) 豆瓣不可用时回退 TMDB 正在热播剧集 / 热映电影
  const currentYear = new Date().getFullYear();
  if (!freshTvTitle) {
    try {
      const res = await withTimeout(tmdbService.discover('tv_popular', 1), 2_500, 'tmdb tv timeout');
      const candidate =
        res.items.find(item => {
          const year = item.year ? Number.parseInt(item.year, 10) : 0;
          return isGoodFreshTitle(item.title) && year >= currentYear;
        }) ??
        res.items.find(item => {
          const year = item.year ? Number.parseInt(item.year, 10) : 0;
          return isGoodFreshTitle(item.title) && year >= currentYear - 1;
        });
      if (candidate?.title) freshTvTitle = candidate.title.trim();
    } catch {
      // ignore fallback error
    }
  }

  if (!freshMovieTitle) {
    try {
      const res = await withTimeout(tmdbService.discover('movie_popular', 1), 2_500, 'tmdb movie timeout');
      const candidate =
        res.items.find(item => {
          const year = item.year ? Number.parseInt(item.year, 10) : 0;
          return (
            isGoodFreshTitle(item.title) &&
            item.title.trim() !== freshTvTitle &&
            year >= currentYear
          );
        }) ??
        res.items.find(item => {
          const year = item.year ? Number.parseInt(item.year, 10) : 0;
          return (
            isGoodFreshTitle(item.title) &&
            item.title.trim() !== freshTvTitle &&
            year >= currentYear - 1
          );
        });
      if (candidate?.title) freshMovieTitle = candidate.title.trim();
    } catch {
      // ignore fallback error
    }
  }

  const base = [
    freshTvTitle ?? FALLBACK_DEEP_KEYWORDS[0],
    freshMovieTitle ?? FALLBACK_DEEP_KEYWORDS[2],
    '庆余年',
  ];
  return Array.from(new Set(base)).slice(0, 3);
}

function getProbePoolConfig(site: SiteBean): {
  key: 'light' | 'xbpq' | 'js' | 'python' | 'jar';
  concurrency: number;
  homeTimeoutMs: number;
  searchTimeoutMs: number;
  detailTimeoutMs: number;
} {
  switch (site.runtime) {
    case 'android-jar':
      return {
        key: 'jar',
        concurrency: 4,
        homeTimeoutMs: 12_000,
        searchTimeoutMs: 14_000,
        detailTimeoutMs: 14_000,
      };
    case 'python':
      return {
        key: 'python',
        concurrency: 4,
        homeTimeoutMs: 7_000,
        searchTimeoutMs: 8_000,
        detailTimeoutMs: 8_000,
      };
    case 'drpy-js':
      return {
        key: 'js',
        concurrency: 6,
        homeTimeoutMs: 6_000,
        searchTimeoutMs: 6_500,
        detailTimeoutMs: 6_500,
      };
    case 'xbpq':
      return {
        key: 'xbpq',
        concurrency: 8,
        homeTimeoutMs: 4_500,
        searchTimeoutMs: 5_000,
        detailTimeoutMs: 5_000,
      };
    default:
      return {
        key: 'light',
        concurrency: 12,
        homeTimeoutMs: 6_000,
        searchTimeoutMs: 6_000,
        detailTimeoutMs: 6_000,
      };
  }
}

function alignToNextHour(fromMs: number, targetHour: number): number {
  const d = new Date(fromMs);
  d.setMinutes(0, 0, 0);
  d.setHours(targetHour);
  if (d.getTime() < fromMs) {
    d.setDate(d.getDate() + 1);
  }
  return d.getTime();
}

function computeNextAutoProbeAt(
  policy: SiteSearchPolicy,
  lastRunAt: number | null,
  now = Date.now(),
): number | null {
  if (!policy.autoProbeEnabled) return null;
  const intervalMs = policy.autoProbeIntervalHours * 3_600_000;
  if (!lastRunAt) {
    return alignToNextHour(now + 60_000, policy.autoProbeHour);
  }
  const earliest = lastRunAt + intervalMs;
  if (earliest <= now) {
    return now;
  }
  return alignToNextHour(earliest, policy.autoProbeHour);
}

class SiteProbeJobService {
  private summary: SiteProbeJobSummary = {
    state: 'idle',
    mode: 'deep',
    scope: 'enabled',
    trigger: 'manual',
    keyword: '',
    keywords: [],
    finished: 0,
    total: 0,
    okCount: 0,
    failedCount: 0,
    emptySearchCount: 0,
    startedAt: null,
    finishedAt: null,
  };
  private runToken = 0;
  private cancelled = false;
  private subscribers = new Set<(evt: SiteProbeJobEvent) => void>();
  private schedulerTimer: NodeJS.Timeout | null = null;
  private lastAutoRunAt: number | null = null;
  private lastAutoSummary: string | null = null;
  private lastScheduledAttemptAt = 0;

  getSummary(): SiteProbeJobSummary {
    return { ...this.summary, keywords: [...this.summary.keywords] };
  }

  isRunning(): boolean {
    return this.summary.state === 'running';
  }

  initScheduler(): void {
    if (this.schedulerTimer) return;
    // 每分钟轻量检查一次是否到达定期健康体检时间，避免长定时器漂移与重启丢失
    this.schedulerTimer = setInterval(() => {
      this.checkAndRunScheduledProbe();
    }, 60_000);
    this.schedulerTimer.unref();
  }

  getSiteScopeCounts(): SiteScopeCounts {
    const allSites = configService.getSites();
    const disabledSet = new Set(store.getSitePrefs().disabledKeys);
    const jarReady = jarBridgeService.isReadyForSearch();
    let webTotal = 0;
    let webEnabled = 0;
    let jarTotal = 0;
    let jarEnabled = 0;

    for (const site of allSites) {
      if (site.runtime === 'android-jar') {
        jarTotal += 1;
        if (!disabledSet.has(site.key)) jarEnabled += 1;
      } else if (isSiteExecutable(site)) {
        webTotal += 1;
        if (!disabledSet.has(site.key)) webEnabled += 1;
      }
    }

    return { webTotal, webEnabled, jarTotal, jarEnabled, jarReady };
  }

  getScheduleStatus(): SiteProbeScheduleStatus {
    const policy = store.getSiteSearchPolicy();
    const lastReference = Math.max(
      this.lastAutoRunAt ?? 0,
      siteHealthService.getLastProbeFinishedAt() ?? 0,
    ) || null;
    const nextRunAt = computeNextAutoProbeAt(policy, lastReference);
    return {
      enabled: policy.autoProbeEnabled,
      nextRunAt,
      lastAutoRunAt: this.lastAutoRunAt,
      lastAutoSummary: this.lastAutoSummary,
    };
  }

  private checkAndRunScheduledProbe(): void {
    const policy = store.getSiteSearchPolicy();
    if (!policy.autoProbeEnabled) return;
    if (this.isRunning()) return;

    const now = Date.now();
    // 防止因异常短时间重复触发
    if (now - this.lastScheduledAttemptAt < 10 * 60_000) return;

    const lastReference = Math.max(
      this.lastAutoRunAt ?? 0,
      siteHealthService.getLastProbeFinishedAt() ?? 0,
    ) || null;
    const nextRunAt = computeNextAutoProbeAt(policy, lastReference, now);
    if (nextRunAt === null || now < nextRunAt) return;

    const scope: SiteProbeScope =
      policy.autoProbeScope === 'jar' && !jarBridgeService.isReadyForSearch()
        ? 'enabled'
        : policy.autoProbeScope;

    const targets = this.resolveTargetSites(scope);
    if (targets.length === 0) return;

    this.lastScheduledAttemptAt = now;
    console.log(
      `[site-probe] 触发定期健康体检: mode=${policy.autoProbeMode}, scope=${scope}, sites=${targets.length}`,
    );
    this.start({
      mode: policy.autoProbeMode,
      scope,
      trigger: 'scheduled',
    });
  }

  getExecutableSites(): SiteBean[] {
    const jarReady = jarBridgeService.isReadyForSearch();
    return configService
      .getSites()
      .filter(s => (s.runtime === 'android-jar' ? jarReady : isSiteExecutable(s)));
  }

  private resolveTargetSites(scope: SiteProbeScope): SiteBean[] {
    const disabledSet = new Set(store.getSitePrefs().disabledKeys);
    if (scope === 'jar') {
      if (!jarBridgeService.isReadyForSearch()) return [];
      return configService.getSites().filter(s => s.runtime === 'android-jar');
    }
    const allExec = this.getExecutableSites();
    return scope === 'enabled' ? allExec.filter(s => !disabledSet.has(s.key)) : allExec;
  }

  start(params?: {
    mode?: SiteProbeMode;
    scope?: SiteProbeScope;
    keyword?: string;
    trigger?: 'manual' | 'scheduled';
  }): SiteProbeJobSummary {
    if (this.summary.state === 'running') {
      return this.getSummary();
    }

    const mode: SiteProbeMode =
      params?.mode === 'home' ? 'home' : params?.mode === 'quick' ? 'quick' : 'deep';
    const scope: SiteProbeScope =
      params?.scope === 'all' ? 'all' : params?.scope === 'jar' ? 'jar' : 'enabled';
    const trigger: 'manual' | 'scheduled' = params?.trigger === 'scheduled' ? 'scheduled' : 'manual';
    const rawKeyword = (params?.keyword || '').trim();
    const initialKeywords =
      mode === 'home'
        ? []
        : parseUserKeywords(rawKeyword).length > 0
          ? parseUserKeywords(rawKeyword)
          : mode === 'quick'
            ? [DEFAULT_QUICK_KEYWORD]
            : [...FALLBACK_DEEP_KEYWORDS];

    const targetSites = this.resolveTargetSites(scope);

    const token = ++this.runToken;
    this.cancelled = false;
    this.summary = {
      state: 'running',
      mode,
      scope,
      trigger,
      keyword: initialKeywords.join(' / '),
      keywords: initialKeywords,
      finished: 0,
      total: targetSites.length,
      okCount: 0,
      failedCount: 0,
      emptySearchCount: 0,
      startedAt: Date.now(),
      finishedAt: null,
      error: undefined,
    };

    this.broadcast({ type: 'start', job: this.getSummary(), total: targetSites.length });
    void this.run(token, targetSites, mode, rawKeyword, trigger);
    return this.getSummary();
  }

  cancel(): SiteProbeJobSummary {
    if (this.summary.state !== 'running') {
      return this.getSummary();
    }
    this.cancelled = true;
    this.runToken += 1;
    this.summary.state = 'cancelled';
    this.summary.finishedAt = Date.now();
    siteHealthService.saveNow();
    const snap = this.getSummary();
    this.broadcast({
      type: 'cancelled',
      job: snap,
      finished: snap.finished,
      total: snap.total,
    });
    return snap;
  }

  subscribe(listener: (evt: SiteProbeJobEvent) => void): () => void {
    listener({ type: 'snapshot', job: this.getSummary() });
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private broadcast(evt: SiteProbeJobEvent): void {
    for (const fn of this.subscribers) {
      try {
        fn(evt);
      } catch {
        // ignore subscriber errors
      }
    }
  }

  private async run(
    token: number,
    sites: SiteBean[],
    mode: SiteProbeMode,
    rawKeyword: string,
    trigger: 'manual' | 'scheduled',
  ): Promise<void> {
    try {
      const keywords = await resolveProbeKeywords(mode, rawKeyword);
      if (this.cancelled || this.runToken !== token) return;

      this.summary.keywords = keywords;
      this.summary.keyword = keywords.join(' / ');
      this.broadcast({ type: 'start', job: this.getSummary(), total: sites.length });

      if (sites.length === 0) {
        this.summary.state = 'done';
        this.summary.finishedAt = Date.now();
        const snap = this.getSummary();
        this.broadcast({ type: 'done', job: snap, finished: 0, total: 0 });
        return;
      }

      const buckets = new Map<
        string,
        {
          sites: SiteBean[];
          concurrency: number;
          homeTimeoutMs: number;
          searchTimeoutMs: number;
          detailTimeoutMs: number;
        }
      >();

      for (const site of sites) {
        const cfg = getProbePoolConfig(site);
        let b = buckets.get(cfg.key);
        if (!b) {
          b = {
            sites: [],
            concurrency: cfg.concurrency,
            homeTimeoutMs: cfg.homeTimeoutMs,
            searchTimeoutMs: cfg.searchTimeoutMs,
            detailTimeoutMs: cfg.detailTimeoutMs,
          };
          buckets.set(cfg.key, b);
        }
        b.sites.push(site);
      }

      const runBucket = async (bucket: {
        sites: SiteBean[];
        concurrency: number;
        homeTimeoutMs: number;
        searchTimeoutMs: number;
        detailTimeoutMs: number;
      }) => {
        let cursor = 0;
        const workers = Math.min(bucket.concurrency, bucket.sites.length);

        const worker = async () => {
          while (!this.cancelled && this.runToken === token) {
            const idx = cursor++;
            if (idx >= bucket.sites.length) return;
            const site = bucket.sites[idx];

            // Step 1: 首页连通 + 新片新鲜度/连载密度分析（超时时真正 abort 底层请求，并做 1 次轻量重试防偶发抖动误杀）
            let homeStart = Date.now();
            let homeOk = false;
            let homeCount = 0;
            let homeSignal: ListContentSignal | null = null;
            let error: string | undefined;

            const homeTimeoutLabel = `首页超时 (>${(bucket.homeTimeoutMs / 1000).toFixed(1)}s)`;
            for (let attempt = 0; attempt < 2; attempt += 1) {
              if (this.cancelled || this.runToken !== token) return;
              if (attempt > 0) {
                await new Promise(r => setTimeout(r, 300));
                if (this.cancelled || this.runToken !== token) return;
                homeStart = Date.now();
              }
              error = undefined;
              try {
                const home = await withAbortTimeout(
                  signal => spiderService.home(site.key, false, signal),
                  bucket.homeTimeoutMs,
                  homeTimeoutLabel,
                );
                homeCount = home.categories.length + home.videos.length;
                homeOk = homeCount > 0;
                if (homeOk) {
                  homeSignal = analyzeHomeContent(home);
                } else {
                  error = '站点首页返回空数据';
                }
                break;
              } catch (err) {
                error = err instanceof Error ? err.message : String(err);
                const isTransientTimeout =
                  error.includes('首页超时') || /timeout|ETIMEDOUT|ECONNRESET|socket hang up/i.test(error);
                if (!isTransientTimeout || attempt === 1) {
                  break;
                }
              }
            }
            const homeLatencyMs = Math.max(1, Date.now() - homeStart);

            if (this.cancelled || this.runToken !== token) return;

            // Step 2: 搜索测试（quick 测 1 词，deep 测多词矩阵并统计覆盖率与新剧上架）
            let searchOk: boolean | null = null;
            let searchCount = 0;
            let searchLatencyMs: number | null = null;
            let keywordsTested = 0;
            let keywordsHit = 0;
            let freshKeywordHit: boolean | null = null;
            let sampleHitItem: MovieItem | null = null;

            if (mode !== 'home' && homeOk && site.searchable === 1 && keywords.length > 0) {
              let latSum = 0;
              let latCnt = 0;
              let anySuccess = false;
              let firstErr: string | undefined;
              let freshTested = 0;
              let freshHits = 0;

              for (let ki = 0; ki < keywords.length; ki++) {
                if (this.cancelled || this.runToken !== token) return;
                const kw = keywords[ki];
                keywordsTested += 1;
                const isFreshSlot = mode === 'deep' && ki <= 1;
                if (isFreshSlot) freshTested += 1;
                const sStart = Date.now();
                try {
                  const items = await withAbortTimeout(
                    signal => spiderService.search(site.key, kw, true, 1, signal),
                    bucket.searchTimeoutMs,
                    `搜索超时 (>${(bucket.searchTimeoutMs / 1000).toFixed(1)}s)`,
                  );
                  anySuccess = true;
                  latSum += Math.max(1, Date.now() - sStart);
                  latCnt += 1;
                  searchCount += items.length;
                  if (items.length > 0) {
                    keywordsHit += 1;
                    if (isFreshSlot) freshHits += 1;
                    if (!sampleHitItem) sampleHitItem = items[0];
                  }
                } catch (err) {
                  firstErr = firstErr ?? (err instanceof Error ? err.message : String(err));
                  // 首词就报错/超时，直接短路，不再浪费时间测后续词
                  if (ki === 0) break;
                }
              }

              if (freshTested > 0) {
                freshKeywordHit = freshHits > 0;
              }
              searchOk = anySuccess;
              if (!anySuccess && firstErr) {
                error = firstErr;
              }
              if (latCnt > 0) {
                searchLatencyMs = Math.round(latSum / latCnt);
              }
            }

            if (this.cancelled || this.runToken !== token) return;

            // Step 3: 深度模式抽样拉取首条命中片源详情，全量(最多6条) 256KB 实测非网盘节点真实分辨率与存活率；网盘按单集体积推算
            let detailSignal: DetailContentSignal | null = null;
            if (mode === 'deep' && sampleHitItem?.vod_id) {
              try {
                const detail = await withAbortTimeout(
                  signal => spiderService.detail(site.key, sampleHitItem!.vod_id, { signal }),
                  bucket.detailTimeoutMs,
                  '详情超时',
                );
                if (detail.sources && detail.sources.length > 0) {
                  const initialSig = analyzeVodDetail(detail, site.key, site.name);
                  let verifiedHls: { tier: number; label: string | null } | null = null;
                  let streamProbe: StreamProbeSummary | null = null;
                  if (!initialSig.hasPan) {
                    // 并发抽测最多 6 条线路（直链直接 256KB 探测，token 线路先 play() 再 256KB 探测），记录存活/失效比并选出最优线路
                    const routesToProbe = detail.sources
                      .map(src => ({ flag: src.flag, url: src.episodes?.[0]?.url?.trim() ?? '' }))
                      .filter(r => r.url.length > 0)
                      .slice(0, 6);

                    if (routesToProbe.length > 0) {
                      let tested = 0;
                      let alive = 0;
                      let dead = 0;
                      let bestTier = 0;
                      let bestLabel: string | null = null;
                      let bestFlag: string | undefined;
                      let bestLatencyMs: number | null = null;

                      let rCursor = 0;
                      const rConc = Math.min(3, routesToProbe.length);
                      const probeWorker = async () => {
                        while (!this.cancelled && this.runToken === token) {
                          const idx = rCursor++;
                          if (idx >= routesToProbe.length) return;
                          const route = routesToProbe[idx];
                          tested += 1;
                          try {
                            let mediaUrl = route.url;
                            let headers: Record<string, string> | undefined;
                            if (!isDirectMediaStreamUrl(route.url)) {
                              const playRes = await withAbortTimeout(
                                () => spiderService.play(site.key, route.flag, route.url),
                                3_500,
                                '解析超时',
                              );
                              if (!playRes?.url || !/^https?:\/\//i.test(playRes.url)) {
                                dead += 1;
                                continue;
                              }
                              mediaUrl = playRes.url;
                              headers = playRes.header;
                            }
                            const probeRes = await probeMediaStreamOnServer(mediaUrl, {
                              headers,
                              timeoutMs: 4_200,
                            });
                            if (probeRes.ok) {
                              alive += 1;
                              const tier = probeRes.height > 0 ? probeRes.tier : 20;
                              const lat = probeRes.latencyMs > 0 ? probeRes.latencyMs : null;
                              const betterTier =
                                tier > bestTier ||
                                (tier === bestTier && Boolean(probeRes.label) && !bestLabel);
                              const sameTierFaster =
                                tier === bestTier &&
                                lat !== null &&
                                (bestLatencyMs === null || lat < bestLatencyMs);
                              if (!bestFlag || betterTier || sameTierFaster) {
                                bestTier = tier;
                                if (probeRes.label) bestLabel = probeRes.label;
                                bestFlag = route.flag;
                                if (lat !== null) bestLatencyMs = lat;
                              }
                            } else if (probeRes.dead) {
                              dead += 1;
                            }
                          } catch (err) {
                            const msg = err instanceof Error ? err.message : '';
                            if (/404|无有效|解析失败/.test(msg)) {
                              dead += 1;
                            }
                          }
                        }
                      };
                      await Promise.all(Array.from({ length: rConc }, () => probeWorker()));

                      if (bestLabel && bestTier > 0) {
                        verifiedHls = { tier: bestTier, label: bestLabel };
                      }
                      streamProbe = {
                        tested,
                        alive,
                        dead,
                        ...(bestFlag ? { bestFlag } : {}),
                        ...(bestLatencyMs !== null ? { bestLatencyMs } : {}),
                      };
                      if (tested > 0 && alive === 0 && dead > 0 && !error) {
                        error = `抽测 ${dead}/${tested} 条播放流全部失效`;
                      }
                    }
                  }
                  detailSignal =
                    verifiedHls || streamProbe
                      ? analyzeVodDetail(detail, site.key, site.name, verifiedHls, streamProbe)
                      : initialSig;
                }
              } catch {
                // 抽样详情或流探测失败不直接判死站，仅不记品质加分
              }
            }

            if (this.cancelled || this.runToken !== token) return;

            const record = siteHealthService.recordProbeResult(site.key, {
              siteName: site.name,
              homeOk,
              homeLatencyMs,
              homeCount,
              homeSignal,
              searchOk,
              searchLatencyMs,
              searchCount,
              keywordsTested,
              keywordsHit,
              freshKeywordHit,
              detailSignal,
              error,
            });

            const overallOk = homeOk && searchOk !== false;
            this.summary.finished += 1;
            if (overallOk) {
              this.summary.okCount += 1;
              if (searchOk === true && searchCount === 0) {
                this.summary.emptySearchCount += 1;
              }
            } else {
              this.summary.failedCount += 1;
            }

            const snap = this.getSummary();
            this.broadcast({
              type: 'site',
              job: snap,
              finished: snap.finished,
              total: snap.total,
              key: site.key,
              name: site.name,
              ok: overallOk,
              latencyMs: searchLatencyMs ?? homeLatencyMs,
              count: homeCount,
              searchOk,
              searchCount,
              searchLatencyMs,
              error,
              record,
            });
          }
        };

        await Promise.all(Array.from({ length: workers }, () => worker()));
      };

      await Promise.all([...buckets.values()].map(b => runBucket(b)));

      if (this.cancelled || this.runToken !== token) return;
      this.summary.state = 'done';
      this.summary.finishedAt = Date.now();
      siteHealthService.markProbeFinished(keywords.join(' / '));

      if (trigger === 'scheduled') {
        this.lastAutoRunAt = this.summary.finishedAt;
        let autoDisabled = 0;
        const policy = store.getSiteSearchPolicy();
        if (policy.autoProbeAutoDisableFailed) {
          const cleanRes = siteHealthService.cleanSites(this.getExecutableSites(), 'disable_failed');
          autoDisabled = cleanRes.affectedCount;
        }
        this.lastAutoSummary = `正常 ${this.summary.okCount} · 异常 ${this.summary.failedCount}${
          autoDisabled > 0 ? ` · 已自动禁用 ${autoDisabled} 个异常站` : ''
        }`;
        console.log(`[site-probe] 定期健康体检完成: ${this.lastAutoSummary}`);
      }

      const snap = this.getSummary();
      this.broadcast({
        type: 'done',
        job: snap,
        finished: snap.finished,
        total: snap.total,
      });
    } catch (err) {
      if (this.cancelled || this.runToken !== token) return;
      const msg = err instanceof Error ? err.message : String(err);
      this.summary.state = 'error';
      this.summary.error = msg;
      this.summary.finishedAt = Date.now();
      siteHealthService.saveNow();
      this.broadcast({
        type: 'error',
        job: this.getSummary(),
        error: msg,
      });
    }
  }
}

export const siteProbeJobService = new SiteProbeJobService();
