import fs from 'node:fs';
import path from 'node:path';
import type {
  MovieItem,
  SiteBean,
  SiteCleanAction,
  SiteHealthOverview,
  SiteHealthRecord,
  VodInfo,
} from '../types.js';
import {
  analyzeMovieList,
  analyzeVodDetail,
  computeCanonicalSiteGroup,
  isNonVideoSite,
  type DetailContentSignal,
  type ListContentSignal,
} from './siteContentAnalyzer.js';
import { store } from './store.js';

type StoredSiteHealthRecord = Omit<
  SiteHealthRecord,
  'score' | 'qualityScore' | 'coverageScore' | 'freshnessScore' | 'stabilityScore' | 'staleSite' | 'lowQuality'
>;

interface StoredSiteHealthFile {
  version: number;
  lastProbeFinishedAt: number | null;
  lastProbeKeyword: string | null;
  records: Record<string, StoredSiteHealthRecord>;
}

export type SearchTier = 'curated' | 'rest' | 'full';

export interface SiteSelectionResult {
  sites: SiteBean[];
  effectiveTier: SearchTier;
  totalEligible: number;
  curatedCount: number;
  remainingCount: number;
  skippedCooldownCount: number;
}

export interface SiteScoreBreakdown {
  score: number;
  qualityScore: number;
  coverageScore: number;
  freshnessScore: number;
  stabilityScore: number;
  staleSite: boolean;
  lowQuality: boolean;
}

const SAVE_DEBOUNCE_MS = 2_000;
const SLOW_LATENCY_DEFAULT_MS = 3_000;

function createEmptyRecord(key: string): StoredSiteHealthRecord {
  return {
    key,
    searchAttempts: 0,
    searchSuccesses: 0,
    searchHits: 0,
    consecutiveFailures: 0,
    avgLatencyMs: null,
    lastSearchOk: null,
    lastSearchAt: null,
    lastProbeAt: null,
    lastProbeHomeOk: null,
    lastProbeHomeLatencyMs: null,
    lastProbeHomeCount: 0,
    lastProbeSearchOk: null,
    lastProbeSearchLatencyMs: null,
    lastProbeSearchCount: 0,
    cooldownUntil: null,

    qualityTierAvg: null,
    bestQualityLabel: undefined,
    qualitySource: undefined,
    probedRoutesTested: 0,
    probedRoutesAlive: 0,
    probedRoutesDead: 0,
    bestProbedFlag: undefined,
    probeStreamLatencyMs: null,
    hasPan: false,
    panLabels: undefined,
    hasOriginalStream: false,
    hasAdWarning: false,
    isNonVideo: false,
    detailSamples: 0,
    playAttempts: 0,
    playSuccesses: 0,

    probeKeywordsTested: 0,
    probeKeywordsHit: 0,
    avgSourceFlags: null,
    avgEpisodes: null,
    homeCategoryCount: 0,

    recentYearRatio: null,
    newestYear: null,
    ongoingUpdateRatio: null,
    freshKeywordHit: null,
  };
}

function getEffectiveLatencyMs(rec: StoredSiteHealthRecord | undefined): number | null {
  if (!rec) return null;
  return rec.avgLatencyMs ?? rec.lastProbeSearchLatencyMs ?? rec.lastProbeHomeLatencyMs ?? null;
}

function isRecordFailed(rec: StoredSiteHealthRecord | undefined, now = Date.now()): boolean {
  if (!rec) return false;
  if (rec.cooldownUntil !== null && rec.cooldownUntil > now) return true;
  if (rec.lastProbeHomeOk === false && (!rec.lastSearchAt || (rec.lastProbeAt ?? 0) >= rec.lastSearchAt)) {
    return true;
  }
  if (rec.lastProbeSearchOk === false && (!rec.lastSearchAt || (rec.lastProbeAt ?? 0) >= rec.lastSearchAt)) {
    return true;
  }
  if (rec.lastSearchOk === false && rec.consecutiveFailures >= 2) {
    return true;
  }
  return false;
}

function isRecordEmptySearch(rec: StoredSiteHealthRecord | undefined): boolean {
  if (!rec) return false;
  return (
    rec.lastProbeHomeOk === true &&
    rec.lastProbeSearchOk === true &&
    rec.lastProbeSearchCount === 0 &&
    rec.probeKeywordsHit === 0 &&
    rec.searchHits === 0
  );
}

/**
 * 四维综合评估：
 * - 资源品质 (0 ~ 30)：4K/原画/1080P/网盘 vs 枪版TC/标清/广告/播不出来/非影视站
 * - 资源全不全 (0 ~ 25)：多词覆盖率 + 日常跨片命中率 + 多线路/分类丰富度
 * - 更新快不快 (0 ~ 20)：最新热播剧命中 + 首页近两年新片占比 + 在播连载密度
 * - 速度与稳定 (0 ~ 25)：连通率 + 响应延迟 - 连续失败/熔断惩罚
 */
export function evaluateSiteHealth(
  rec: StoredSiteHealthRecord | undefined,
  siteMeta?: { key: string; name?: string },
  now = Date.now(),
): SiteScoreBreakdown {
  const nonVideo =
    rec?.isNonVideo ||
    (siteMeta ? isNonVideoSite(siteMeta.key, siteMeta.name ?? '') : false);

  if (!rec || (rec.searchAttempts === 0 && rec.lastProbeAt === null && rec.detailSamples === 0 && rec.playAttempts === 0)) {
    if (nonVideo) {
      return {
        score: 12,
        qualityScore: 2,
        coverageScore: 3,
        freshnessScore: 2,
        stabilityScore: 5,
        staleSite: false,
        lowQuality: true,
      };
    }
    return {
      score: 50,
      qualityScore: 15,
      coverageScore: 12,
      freshnessScore: 10,
      stabilityScore: 13,
      staleSite: false,
      lowQuality: false,
    };
  }

  const currentYear = new Date(now).getFullYear();

  // 1) 资源品质 (0 ~ 30)：非网盘严格以 256KB 实测分辨率为准，网盘严格按单集体积推算（不给标题“原画/4K”虚标加分）
  let quality = 12; // 未实测画质时的中性基准
  if (rec.qualityTierAvg !== null) {
    const t = rec.qualityTierAvg;
    if (t >= 55) quality = 25;       // 4K / 4K原盘
    else if (t >= 45) quality = 22;  // 2K
    else if (t >= 38) quality = 20;  // 1080P
    else if (t >= 28) quality = 14;  // 720P
    else if (t >= 22) quality = 12;
    else if (t >= 18) quality = 11;  // 未测/未知
    else if (t >= 12) quality = 5;   // 标清
    else quality = 2;                // 枪版 TC
  }
  if (rec.hasPan) quality += 2;
  if (rec.playAttempts > 0) {
    const playRate = (rec.playSuccesses + 0.5) / (rec.playAttempts + 1);
    // 播放成功率高加最多 +3，老播不出来扣最多 -7
    quality += playRate >= 0.6 ? (playRate - 0.6) * 7.5 : (playRate - 0.6) * 14;
  }
  const probedTested = rec.probedRoutesTested ?? 0;
  const probedAlive = rec.probedRoutesAlive ?? 0;
  const probedDead = rec.probedRoutesDead ?? 0;
  const allStreamsDead = !rec.hasPan && probedTested > 0 && probedAlive === 0 && probedDead > 0;
  if (allStreamsDead) {
    quality = Math.min(quality, 4);
  } else if (!rec.hasPan && probedTested >= 2 && probedDead / probedTested > 0.5) {
    quality -= 3;
  }
  if (rec.hasAdWarning) quality -= 5;
  if (nonVideo) quality = Math.min(quality, 3);
  const qualityScore = Math.max(0, Math.min(30, Math.round(quality)));

  // 2) 资源全不全 / 覆盖度 (0 ~ 25)
  let coverage = 0;
  // 2a) 体检多词覆盖率 (0 ~ 13)
  if (rec.probeKeywordsTested > 0) {
    const kwRate = rec.probeKeywordsHit / rec.probeKeywordsTested;
    coverage += kwRate * 13;
  } else if (rec.lastProbeSearchOk === true) {
    coverage += rec.lastProbeSearchCount > 0 ? 10 : 1;
  } else if (rec.lastProbeSearchOk === false) {
    coverage += 0;
  } else {
    coverage += 6; // 未做搜索体检时给中性分
  }
  // 2b) 日常跨片搜索命中率 (0 ~ 8)
  if (rec.searchAttempts > 0 && rec.searchSuccesses > 0) {
    const hitRate = rec.searchHits / rec.searchSuccesses;
    coverage += Math.min(8, hitRate * 6.5 + Math.min(rec.searchHits, 5) * 0.4);
  } else if (rec.searchAttempts === 0) {
    coverage += 4;
  }
  // 2c) 多线路冗余 & 分类/集数丰富度 (0 ~ 4)
  if (rec.avgSourceFlags !== null) {
    if (rec.avgSourceFlags >= 3) coverage += 2.2;
    else if (rec.avgSourceFlags >= 2) coverage += 1.4;
    else if (rec.avgSourceFlags >= 1) coverage += 0.6;
  } else {
    coverage += 1;
  }
  if (rec.homeCategoryCount >= 6) coverage += 1.2;
  else if (rec.homeCategoryCount >= 3) coverage += 0.7;
  if (rec.avgEpisodes !== null && rec.avgEpisodes >= 10) coverage += 0.6;

  if (isRecordEmptySearch(rec)) {
    coverage = Math.min(coverage, 3);
  }
  const coverageScore = Math.max(0, Math.min(25, Math.round(coverage)));

  // 3) 更新快不快 / 新鲜度 (0 ~ 20)
  let freshness = 0;
  // 3a) 最新热播新剧是否已上架 (0 ~ 7)
  if (rec.freshKeywordHit === true) freshness += 7;
  else if (rec.freshKeywordHit === false) freshness += 0;
  else freshness += 3.5;

  // 3b) 近两年新片占比 (0 ~ 7)
  if (rec.recentYearRatio !== null) {
    freshness += Math.min(7, rec.recentYearRatio * 8.5);
  } else if (rec.newestYear !== null) {
    if (rec.newestYear >= currentYear) freshness += 6;
    else if (rec.newestYear >= currentYear - 1) freshness += 4.5;
    else if (rec.newestYear >= currentYear - 2) freshness += 2;
    else freshness += 0;
  } else {
    freshness += 3.5;
  }

  // 3c) 在播连载/跟更密度 (0 ~ 6)
  if (rec.ongoingUpdateRatio !== null) {
    freshness += Math.min(6, rec.ongoingUpdateRatio * 10);
  } else {
    freshness += 2.5;
  }

  const staleSite =
    rec.newestYear !== null &&
    rec.newestYear <= currentYear - 2 &&
    (rec.ongoingUpdateRatio ?? 0) < 0.08 &&
    rec.freshKeywordHit !== true;

  if (staleSite) {
    freshness = Math.min(freshness, 3);
  }
  const freshnessScore = Math.max(0, Math.min(20, Math.round(freshness)));

  // 4) 速度与稳定 (0 ~ 25)
  let reliability = 9;
  if (rec.searchAttempts > 0) {
    const smoothRate = (rec.searchSuccesses + 1) / (rec.searchAttempts + 2);
    reliability = smoothRate * 15;
  } else if (rec.lastProbeHomeOk === true) {
    reliability = rec.lastProbeSearchOk === false ? 7 : 13;
  } else if (rec.lastProbeHomeOk === false) {
    reliability = 1;
  }
  if (rec.lastProbeHomeOk === false && (!rec.lastSearchAt || (rec.lastProbeAt ?? 0) >= rec.lastSearchAt)) {
    reliability = Math.min(reliability, 2);
  }

  const lat = getEffectiveLatencyMs(rec);
  let speed = 5;
  if (lat !== null && Number.isFinite(lat)) {
    if (lat <= 700) speed = 10;
    else if (lat <= 1500) speed = 10 - ((lat - 700) / 800) * 2.5;
    else if (lat <= 3000) speed = 7.5 - ((lat - 1500) / 1500) * 3.5;
    else if (lat <= 5000) speed = 4 - ((lat - 3000) / 2000) * 3;
    else speed = 0.5;
  }
  const stabilityScore = Math.max(0, Math.min(25, Math.round(reliability + speed)));

  // 总分合成 + 失败/熔断约束
  let total = qualityScore + coverageScore + freshnessScore + stabilityScore;
  if (rec.consecutiveFailures > 0) {
    total -= rec.consecutiveFailures * 16;
  }
  if (rec.lastProbeHomeOk === false && (!rec.lastSearchAt || (rec.lastProbeAt ?? 0) >= rec.lastSearchAt)) {
    total = Math.min(total, 14);
  }
  if (rec.cooldownUntil !== null && rec.cooldownUntil > now) {
    total = Math.min(total, 8);
  }
  if (nonVideo) {
    total = Math.min(total, 15);
  }
  if (allStreamsDead) {
    // 搜索/详情虽通但抽测播放流全线 404/失效，封顶 28 分并归入低品质站
    total = Math.min(total, 28);
  }

  const score = Math.max(0, Math.min(100, Math.round(total)));

  const poorQualityTier = rec.qualityTierAvg !== null && rec.qualityTierAvg <= 16;
  const poorPlayRate = rec.playAttempts >= 3 && rec.playSuccesses / rec.playAttempts < 0.35;
  const lowQuality =
    nonVideo ||
    allStreamsDead ||
    poorQualityTier ||
    poorPlayRate ||
    (rec.hasAdWarning && qualityScore <= 12) ||
    staleSite;

  return {
    score,
    qualityScore,
    coverageScore,
    freshnessScore,
    stabilityScore,
    staleSite,
    lowQuality,
  };
}

function hydrateRecord(
  rec: StoredSiteHealthRecord,
  siteMeta?: { key: string; name?: string },
  now = Date.now(),
): SiteHealthRecord {
  const evalRes = evaluateSiteHealth(rec, siteMeta, now);
  return {
    ...rec,
    cooldownUntil: rec.cooldownUntil && rec.cooldownUntil > now ? rec.cooldownUntil : null,
    ...evalRes,
  };
}

function blendAvg(prev: number | null, next: number, weightNext = 0.4): number {
  if (prev === null || !Number.isFinite(prev)) return Number(next.toFixed(2));
  return Number((prev * (1 - weightNext) + next * weightNext).toFixed(2));
}

class SiteHealthService {
  private readonly filePath: string;
  private records = new Map<string, StoredSiteHealthRecord>();
  private lastProbeFinishedAt: number | null = null;
  private lastProbeKeyword: string | null = null;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.filePath = path.join(store.dataDir, 'site-health.json');
    this.load();
  }

  private load(): void {
    try {
      if (!fs.existsSync(this.filePath)) return;
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<StoredSiteHealthFile>;
      this.lastProbeFinishedAt =
        typeof raw.lastProbeFinishedAt === 'number' ? raw.lastProbeFinishedAt : null;
      this.lastProbeKeyword = typeof raw.lastProbeKeyword === 'string' ? raw.lastProbeKeyword : null;
      const entries = raw.records && typeof raw.records === 'object' ? Object.entries(raw.records) : [];
      for (const [key, rec] of entries) {
        if (!rec || typeof rec !== 'object') continue;
        this.records.set(key, {
          ...createEmptyRecord(key),
          ...rec,
          key,
        });
      }
    } catch (err) {
      console.warn('[site-health] 读取 site-health.json 失败，使用空统计:', err);
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, SAVE_DEBOUNCE_MS);
    this.saveTimer.unref();
  }

  saveNow(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    try {
      fs.mkdirSync(store.dataDir, { recursive: true });
      const payload: StoredSiteHealthFile = {
        version: 2,
        lastProbeFinishedAt: this.lastProbeFinishedAt,
        lastProbeKeyword: this.lastProbeKeyword,
        records: Object.fromEntries(this.records.entries()),
      };
      const tmp = `${this.filePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, this.filePath);
    } catch (err) {
      console.warn('[site-health] 保存 site-health.json 失败:', err);
    }
  }

  private mergeListSignal(rec: StoredSiteHealthRecord, sig: ListContentSignal): void {
    if (sig.categoryCount > 0) {
      rec.homeCategoryCount = sig.categoryCount;
    }
    if (sig.recentYearRatio !== null) {
      rec.recentYearRatio =
        rec.recentYearRatio === null
          ? sig.recentYearRatio
          : Number((rec.recentYearRatio * 0.4 + sig.recentYearRatio * 0.6).toFixed(3));
    }
    if (sig.newestYear !== null) {
      rec.newestYear =
        rec.newestYear === null ? sig.newestYear : Math.max(rec.newestYear, sig.newestYear);
    }
    if (sig.ongoingUpdateRatio !== null) {
      rec.ongoingUpdateRatio =
        rec.ongoingUpdateRatio === null
          ? sig.ongoingUpdateRatio
          : Number((rec.ongoingUpdateRatio * 0.4 + sig.ongoingUpdateRatio * 0.6).toFixed(3));
    }
    if (
      sig.avgQualityTier !== null &&
      sig.avgQualityTier <= 15 &&
      rec.qualitySource !== 'probe' &&
      rec.qualitySource !== 'size'
    ) {
      // 列表仅保留 TC/枪版/标清 负向信号，绝不用列表标题吹高画质
      rec.qualityTierAvg = blendAvg(rec.qualityTierAvg, sig.avgQualityTier, 0.5);
      if (sig.bestQualityLabel && !rec.bestQualityLabel) {
        rec.bestQualityLabel = sig.bestQualityLabel;
      }
    }
    if (sig.hasAdWarning) {
      rec.hasAdWarning = true;
    }
  }

  private mergeDetailSignal(rec: StoredSiteHealthRecord, sig: DetailContentSignal): void {
    rec.detailSamples += 1;

    // 仅在拥有 256KB 实测(probe) / 网盘体积推算(size) / 明确枪版标清(<=15) 时更新画质，
    // 绝不让普通未实测详情(tier=20)去稀释已有实测分，并直接覆写历史标题党残留假 4K
    if (sig.qualitySource === 'probe' || sig.qualitySource === 'size') {
      const wasVerified = rec.qualitySource === 'probe' || rec.qualitySource === 'size';
      rec.qualityTierAvg = wasVerified
        ? blendAvg(rec.qualityTierAvg, sig.bestQualityTier, 0.75)
        : sig.bestQualityTier;
      rec.qualitySource = sig.qualitySource;
      if (sig.bestQualityLabel) {
        rec.bestQualityLabel = sig.bestQualityLabel;
      }
    } else if (sig.bestQualityTier <= 15) {
      rec.qualityTierAvg = blendAvg(rec.qualityTierAvg, sig.bestQualityTier, 0.6);
      if (sig.bestQualityLabel) {
        rec.bestQualityLabel = sig.bestQualityLabel;
      }
    }

    if (sig.streamProbe && sig.streamProbe.tested > 0) {
      rec.probedRoutesTested = sig.streamProbe.tested;
      rec.probedRoutesAlive = sig.streamProbe.alive;
      rec.probedRoutesDead = sig.streamProbe.dead;
      rec.bestProbedFlag = sig.streamProbe.bestFlag;
      if (
        typeof sig.streamProbe.bestLatencyMs === 'number' &&
        Number.isFinite(sig.streamProbe.bestLatencyMs) &&
        sig.streamProbe.bestLatencyMs > 0
      ) {
        rec.probeStreamLatencyMs = Math.round(sig.streamProbe.bestLatencyMs);
      } else if (sig.streamProbe.alive === 0) {
        rec.probeStreamLatencyMs = null;
      }
      // 同步计入播放可用性统计
      rec.playAttempts += 1;
      if (sig.streamProbe.alive > 0) {
        rec.playSuccesses += 1;
      } else if (sig.streamProbe.dead > 0 && rec.qualitySource !== 'probe') {
        // 抽测全线失效且之前没有可靠实测，清掉旧标题残留标签
        rec.bestQualityLabel = undefined;
        rec.qualityTierAvg = null;
      }
    }

    if (sig.hasPan) {
      rec.hasPan = true;
      const merged = Array.from(new Set([...(rec.panLabels ?? []), ...sig.panLabels])).slice(0, 4);
      rec.panLabels = merged;
    }
    if (sig.hasOriginalStream) {
      rec.hasOriginalStream = true;
    }
    if (sig.hasAdWarning) {
      rec.hasAdWarning = true;
    }
    if (sig.sourceFlagsCount > 0) {
      rec.avgSourceFlags = blendAvg(rec.avgSourceFlags, sig.sourceFlagsCount, 0.4);
    }
    if (sig.maxEpisodesCount > 0) {
      rec.avgEpisodes = blendAvg(rec.avgEpisodes, sig.maxEpisodesCount, 0.4);
    }
    if (sig.vodYear !== null) {
      rec.newestYear =
        rec.newestYear === null ? sig.vodYear : Math.max(rec.newestYear, sig.vodYear);
    }
  }

  getRecord(key: string, siteName?: string, now = Date.now()): SiteHealthRecord | null {
    const rec = this.records.get(key);
    if (!rec) return null;
    return hydrateRecord(rec, { key, name: siteName }, now);
  }

  isInCooldown(key: string, now = Date.now()): boolean {
    const rec = this.records.get(key);
    return Boolean(rec && rec.cooldownUntil !== null && rec.cooldownUntil > now);
  }

  recordSearchResult(
    key: string,
    result: {
      ok: boolean;
      latencyMs: number;
      hitCount: number;
      items?: MovieItem[];
      siteName?: string;
      error?: string;
    },
  ): SiteHealthRecord {
    const now = Date.now();
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    if (result.siteName && isNonVideoSite(key, result.siteName)) {
      rec.isNonVideo = true;
    }
    const prefs = store.getSitePrefs();
    const policy = store.getSiteSearchPolicy();
    const isPinned = prefs.pinnedKeys.includes(key);

    rec.searchAttempts += 1;
    rec.lastSearchAt = now;
    rec.lastSearchOk = result.ok;

    if (result.ok) {
      rec.searchSuccesses += 1;
      if (result.hitCount > 0) {
        rec.searchHits += 1;
        if (result.items && result.items.length > 0) {
          this.mergeListSignal(rec, analyzeMovieList(result.items, 0));
        }
      }
      rec.consecutiveFailures = 0;
      rec.cooldownUntil = null;
      rec.lastSearchError = undefined;
      const clampedLat = Math.max(1, Math.round(result.latencyMs));
      rec.avgLatencyMs =
        rec.avgLatencyMs === null
          ? clampedLat
          : Math.round(rec.avgLatencyMs * 0.65 + clampedLat * 0.35);
    } else {
      rec.consecutiveFailures += 1;
      rec.lastSearchError = result.error ? result.error.slice(0, 140) : '搜索失败';
      if (
        !isPinned &&
        policy.circuitBreakerThreshold > 0 &&
        rec.consecutiveFailures >= policy.circuitBreakerThreshold
      ) {
        rec.cooldownUntil = now + policy.circuitBreakerCooldownHours * 3600_000;
      }
    }

    this.records.set(key, rec);
    this.scheduleSave();
    return hydrateRecord(rec, { key, name: result.siteName }, now);
  }

  /** 日常浏览/拉详情时无感采集站点画质、网盘原画、广告与线路完整度 */
  recordDetailSample(key: string, siteName: string, info: VodInfo): SiteHealthRecord {
    const now = Date.now();
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    if (isNonVideoSite(key, siteName)) {
      rec.isNonVideo = true;
    }
    const sig = analyzeVodDetail(info, key, siteName);
    this.mergeDetailSignal(rec, sig);
    this.records.set(key, rec);
    this.scheduleSave();
    return hydrateRecord(rec, { key, name: siteName }, now);
  }

  /** 256KB 真实媒体头实测画质、延迟与多节点存活率反哺（直接替换历史标题党虚标分） */
  recordQualitySample(
    key: string,
    siteName: string | undefined,
    sample: {
      tier?: number;
      label?: string | null;
      latencyMs?: number;
      qualitySource?: 'probe' | 'size';
      tested?: number;
      alive?: number;
      dead?: number;
      bestFlag?: string;
    },
  ): SiteHealthRecord {
    const now = Date.now();
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    if (siteName && isNonVideoSite(key, siteName)) {
      rec.isNonVideo = true;
    }
    const source = sample.qualitySource ?? 'probe';
    if (typeof sample.tier === 'number' && Number.isFinite(sample.tier) && sample.tier > 0) {
      const clampedTier = Math.max(5, Math.min(60, Math.round(sample.tier)));
      rec.detailSamples += 1;
      const wasVerified = rec.qualitySource === 'probe' || rec.qualitySource === 'size';
      // 首次从历史标题估算切换为实测时，直接覆写，立刻洗掉虚标 4K
      rec.qualityTierAvg = wasVerified
        ? blendAvg(rec.qualityTierAvg, clampedTier, 0.75)
        : clampedTier;
      rec.qualitySource = source;
      if (sample.label && sample.label.trim()) {
        rec.bestQualityLabel = sample.label.trim().slice(0, 16);
      }
    }
    if (typeof sample.tested === 'number' && sample.tested > 0) {
      rec.probedRoutesTested = sample.tested;
      rec.probedRoutesAlive = Math.max(0, sample.alive ?? 0);
      rec.probedRoutesDead = Math.max(0, sample.dead ?? 0);
      if (sample.bestFlag) {
        rec.bestProbedFlag = sample.bestFlag.slice(0, 32);
      }
      if (rec.probedRoutesAlive === 0 && rec.probedRoutesDead > 0) {
        rec.probeStreamLatencyMs = null;
        if (rec.qualitySource !== 'probe') {
          rec.bestQualityLabel = undefined;
          rec.qualityTierAvg = null;
        }
      }
    }
    if (
      typeof sample.latencyMs === 'number' &&
      Number.isFinite(sample.latencyMs) &&
      sample.latencyMs > 0 &&
      sample.latencyMs < 30_000
    ) {
      const clampedLat = Math.max(1, Math.round(sample.latencyMs));
      rec.probeStreamLatencyMs = clampedLat;
      rec.avgLatencyMs =
        rec.avgLatencyMs === null
          ? clampedLat
          : Math.round(rec.avgLatencyMs * 0.7 + clampedLat * 0.3);
    }
    this.records.set(key, rec);
    this.scheduleSave();
    return hydrateRecord(rec, { key, name: siteName }, now);
  }

  /** 真实播放解析成败回写 */
  recordPlayResult(key: string, ok: boolean): void {
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    rec.playAttempts += 1;
    if (ok) rec.playSuccesses += 1;
    this.records.set(key, rec);
    this.scheduleSave();
  }

  recordProbeResult(
    key: string,
    result: {
      siteName?: string;
      homeOk: boolean;
      homeLatencyMs: number;
      homeCount: number;
      homeSignal?: ListContentSignal | null;
      searchOk: boolean | null;
      searchLatencyMs: number | null;
      searchCount: number;
      keywordsTested?: number;
      keywordsHit?: number;
      freshKeywordHit?: boolean | null;
      detailSignal?: DetailContentSignal | null;
      error?: string;
    },
  ): SiteHealthRecord {
    const now = Date.now();
    const rec = this.records.get(key) ?? createEmptyRecord(key);
    if (result.siteName && isNonVideoSite(key, result.siteName)) {
      rec.isNonVideo = true;
    }
    const prefs = store.getSitePrefs();
    const policy = store.getSiteSearchPolicy();
    const isPinned = prefs.pinnedKeys.includes(key);

    rec.lastProbeAt = now;
    rec.lastProbeHomeOk = result.homeOk;
    rec.lastProbeHomeLatencyMs = Math.max(1, Math.round(result.homeLatencyMs));
    rec.lastProbeHomeCount = Math.max(0, result.homeCount);
    rec.lastProbeSearchOk = result.searchOk;
    rec.lastProbeSearchLatencyMs =
      result.searchLatencyMs !== null ? Math.max(1, Math.round(result.searchLatencyMs)) : null;
    rec.lastProbeSearchCount = Math.max(0, result.searchCount);
    rec.lastProbeError = result.error ? result.error.slice(0, 140) : undefined;

    if (typeof result.keywordsTested === 'number' && result.keywordsTested > 0) {
      rec.probeKeywordsTested = result.keywordsTested;
      rec.probeKeywordsHit = Math.max(0, result.keywordsHit ?? 0);
    }
    if (result.freshKeywordHit !== undefined) {
      rec.freshKeywordHit = result.freshKeywordHit;
    }
    if (result.homeSignal) {
      this.mergeListSignal(rec, result.homeSignal);
    }
    if (result.detailSignal) {
      this.mergeDetailSignal(rec, result.detailSignal);
    }

    const overallOk = result.homeOk && result.searchOk !== false;
    if (overallOk) {
      rec.consecutiveFailures = 0;
      rec.cooldownUntil = null;
      const sampleLat = result.searchLatencyMs ?? result.homeLatencyMs;
      const clampedLat = Math.max(1, Math.round(sampleLat));
      rec.avgLatencyMs =
        rec.avgLatencyMs === null
          ? clampedLat
          : Math.round(rec.avgLatencyMs * 0.6 + clampedLat * 0.4);
    } else {
      rec.consecutiveFailures += 1;
      if (
        !isPinned &&
        policy.circuitBreakerThreshold > 0 &&
        rec.consecutiveFailures >= policy.circuitBreakerThreshold
      ) {
        rec.cooldownUntil = now + policy.circuitBreakerCooldownHours * 3600_000;
      }
    }

    this.records.set(key, rec);
    this.scheduleSave();
    return hydrateRecord(rec, { key, name: result.siteName }, now);
  }

  markProbeFinished(keyword: string): void {
    this.lastProbeFinishedAt = Date.now();
    this.lastProbeKeyword = keyword || null;
    this.saveNow();
  }

  getLastProbeFinishedAt(): number | null {
    return this.lastProbeFinishedAt;
  }

  /** 按 置顶 > 四维综合评分 > 品质分 > 响应延迟 排序 */
  sortSitesByHealth(sites: SiteBean[], now = Date.now()): SiteBean[] {
    const { pinnedKeys } = store.getSitePrefs();
    const pinOrder = new Map(pinnedKeys.map((k, idx) => [k, idx]));

    return [...sites].sort((a, b) => {
      const pa = pinOrder.get(a.key);
      const pb = pinOrder.get(b.key);
      if (pa !== undefined && pb !== undefined) return pa - pb;
      if (pa !== undefined) return -1;
      if (pb !== undefined) return 1;

      const recA = this.records.get(a.key);
      const recB = this.records.get(b.key);
      const evA = evaluateSiteHealth(recA, { key: a.key, name: a.name }, now);
      const evB = evaluateSiteHealth(recB, { key: b.key, name: b.name }, now);
      if (evA.score !== evB.score) return evB.score - evA.score;
      if (evA.qualityScore !== evB.qualityScore) return evB.qualityScore - evA.qualityScore;
      if (evA.coverageScore !== evB.coverageScore) return evB.coverageScore - evA.coverageScore;

      const latA = getEffectiveLatencyMs(recA) ?? 99_999;
      const latB = getEffectiveLatencyMs(recB) ?? 99_999;
      if (latA !== latB) return latA - latB;

      return 0;
    });
  }

  selectSearchSites(
    allSites: SiteBean[],
    options?: {
      tier?: SearchTier;
      excludeKeys?: Set<string>;
      includeCooldown?: boolean;
    },
  ): SiteSelectionResult {
    const now = Date.now();
    const prefs = store.getSitePrefs();
    const policy = store.getSiteSearchPolicy();
    const pinnedSet = new Set(prefs.pinnedKeys);

    let skippedCooldownCount = 0;
    const eligible: SiteBean[] = [];
    for (const site of allSites) {
      if (
        !options?.includeCooldown &&
        !pinnedSet.has(site.key) &&
        this.isInCooldown(site.key, now)
      ) {
        skippedCooldownCount += 1;
        continue;
      }
      eligible.push(site);
    }

    const sorted = this.sortSitesByHealth(eligible, now);
    const totalEligible = sorted.length;

    // 影视搜索统一仅检索所有已启用站点（按综合健康分与置顶优先排序并发返回，不再做 Top N 截断）
    if (options?.tier === 'rest') {
      const exclude = options?.excludeKeys;
      const restSites = exclude && exclude.size > 0
        ? sorted.filter(s => !exclude.has(s.key))
        : [];
      return {
        sites: restSites,
        effectiveTier: 'rest',
        totalEligible,
        curatedCount: totalEligible,
        remainingCount: 0,
        skippedCooldownCount,
      };
    }

    return {
      sites: sorted,
      effectiveTier: 'full',
      totalEligible,
      curatedCount: totalEligible,
      remainingCount: 0,
      skippedCooldownCount,
    };
  }

  /**
   * 识别网盘/盘搜/4K 原盘/美剧外剧优先站点（追当天新剧时最先出片）
   */
  isPanOrPriorityExpandSite(
    site: Pick<SiteBean, 'key' | 'name'>,
    rec?: Pick<SiteHealthRecord, 'hasPan'>,
  ): boolean {
    if (rec?.hasPan) return true;
    return /盘|搜|网盘|夸克|阿里|uc|百度|迅雷|115|云盘|原盘|4k|美剧|外剧|海外|团长|玩偶|蜡笔|木偶|闪电|虎斑|欧哥|快映|立播|盘库|盘迷|剧透|聚剧/i.test(
      `${site.name} ${site.key}`,
    );
  }

  /**
   * 为详情页「深度扩搜」临时挑选备选站点池（绝不修改全局 disabledKeys）：
   * 1) 已启用但处于熔断冷却的站点
   * 2) 禁用池中历史体检有命中的可用站点（网盘/4K/盘搜优先，含慢速站，过滤非影视杂项）
   * 3) 禁用池中尚未体检的可执行影视站（上限 80 个，防止拖慢扩搜）
   */
  selectDeepExpandSites(
    allExecutableSearchable: SiteBean[],
    options?: { excludeKeys?: Set<string>; maxUntested?: number },
  ): {
    sites: SiteBean[];
    backupWorkingCount: number;
    backupPanCount: number;
    cooldownCount: number;
    untestedCount: number;
  } {
    const now = Date.now();
    const prefs = store.getSitePrefs();
    const disabledSet = new Set(prefs.disabledKeys);
    const exclude = options?.excludeKeys;
    const maxUntested = options?.maxUntested ?? 80;

    const cooldownSites: SiteBean[] = [];
    const backupPanSites: SiteBean[] = [];
    const backupOtherWorkingSites: SiteBean[] = [];
    const untestedSites: SiteBean[] = [];

    for (const site of allExecutableSearchable) {
      if (exclude?.has(site.key)) continue;
      const rec = this.records.get(site.key);
      const nonVideo = rec?.isNonVideo ?? isNonVideoSite(site.key, site.name, site.api);
      if (nonVideo) continue;

      if (!disabledSet.has(site.key)) {
        if (this.isInCooldown(site.key, now)) {
          cooldownSites.push(site);
        }
        continue;
      }

      const isUntested =
        !rec ||
        (rec.searchAttempts === 0 &&
          rec.lastProbeAt === null &&
          rec.detailSamples === 0 &&
          rec.playAttempts === 0);

      if (isUntested) {
        untestedSites.push(site);
        continue;
      }

      if (rec.searchHits > 0) {
        if (this.isPanOrPriorityExpandSite(site, rec)) {
          backupPanSites.push(site);
        } else {
          backupOtherWorkingSites.push(site);
        }
      }
    }

    const sortWorking = (list: SiteBean[]) =>
      list.sort((a, b) => {
        const ra = this.records.get(a.key);
        const rb = this.records.get(b.key);
        const hitsDiff = (rb?.searchHits ?? 0) - (ra?.searchHits ?? 0);
        if (hitsDiff !== 0) return hitsDiff;
        const latA = getEffectiveLatencyMs(ra) ?? 99_999;
        const latB = getEffectiveLatencyMs(rb) ?? 99_999;
        return latA - latB;
      });

    sortWorking(backupPanSites);
    sortWorking(backupOtherWorkingSites);
    const sortedCooldown = this.sortSitesByHealth(cooldownSites, now);
    const pickedUntested = untestedSites
      .sort((a, b) => {
        const pa = this.isPanOrPriorityExpandSite(a) ? 0 : 1;
        const pb = this.isPanOrPriorityExpandSite(b) ? 0 : 1;
        return pa - pb;
      })
      .slice(0, maxUntested);

    const combined = [
      ...backupPanSites,
      ...sortedCooldown,
      ...backupOtherWorkingSites,
      ...pickedUntested,
    ];

    return {
      sites: combined,
      backupWorkingCount: backupPanSites.length + backupOtherWorkingSites.length,
      backupPanCount: backupPanSites.length,
      cooldownCount: sortedCooldown.length,
      untestedCount: pickedUntested.length,
    };
  }

  /**
   * 为多关键词增量补搜挑选网盘/4K/高分核心站点，保证在数秒内完成多词补充
   */
  selectMultiKeywordSites(allExecutableSearchable: SiteBean[], maxSites = 55): SiteBean[] {
    const now = Date.now();
    const prefs = store.getSitePrefs();
    const disabledSet = new Set(prefs.disabledKeys);
    const panEnabled: SiteBean[] = [];
    const panBackup: SiteBean[] = [];
    const topEnabled: SiteBean[] = [];

    for (const site of allExecutableSearchable) {
      const rec = this.records.get(site.key);
      const nonVideo = rec?.isNonVideo ?? isNonVideoSite(site.key, site.name, site.api);
      if (nonVideo) continue;
      const isPan = this.isPanOrPriorityExpandSite(site, rec);
      if (!disabledSet.has(site.key)) {
        if (isPan) panEnabled.push(site);
        else topEnabled.push(site);
      } else if (isPan && rec && rec.searchHits > 0) {
        panBackup.push(site);
      }
    }

    const combined = [
      ...this.sortSitesByHealth(panEnabled, now),
      ...this.sortSitesByHealth(panBackup, now),
      ...this.sortSitesByHealth(topEnabled, now),
    ];

    const out: SiteBean[] = [];
    const seen = new Set<string>();
    for (const s of combined) {
      if (seen.has(s.key)) continue;
      seen.add(s.key);
      out.push(s);
      if (out.length >= maxSites) break;
    }
    return out;
  }

  private recordForOverview(site: SiteBean): StoredSiteHealthRecord | undefined {
    const rec = this.records.get(site.key);
    const nonVideo = isNonVideoSite(site.key, site.name, site.api);
    if (!nonVideo && (!rec || (rec.searchAttempts === 0 && rec.lastProbeAt === null &&
        rec.detailSamples === 0 && rec.playAttempts === 0))) return;
    return rec ?? { ...createEmptyRecord(site.key), isNonVideo: nonVideo };
  }

  // 播放选源只用分数和响应时间，无需计算重复站点清理计划或传输完整体检报告。
  getRankingRecords(sites: SiteBean[]) {
    const records: Record<string, { score: number; latencyMs: number | null }> = Object.create(null);
    const now = Date.now();
    for (const site of sites) {
      const rec = this.recordForOverview(site);
      if (!rec) continue;
      records[site.key] = {
        score: evaluateSiteHealth(rec, site, now).score,
        latencyMs: getEffectiveLatencyMs(rec),
      };
    }
    return records;
  }

  getOverviewAndRecords(
    executableSites: SiteBean[],
    disabledKeys: string[],
    slowThresholdMs = SLOW_LATENCY_DEFAULT_MS,
  ): {
    overview: SiteHealthOverview;
    records: Record<string, SiteHealthRecord>;
  } {
    const now = Date.now();
    const disabledSet = new Set(disabledKeys);
    const outRecords: Record<string, SiteHealthRecord> = {};

    let enabledCount = 0;
    let healthyCount = 0;
    let slowCount = 0;
    let emptySearchCount = 0;
    let lowQualityCount = 0;
    let staleCount = 0;
    let failedCount = 0;
    let cooldownCount = 0;
    let untestedCount = 0;

    for (const site of executableSites) {
      const isEnabled = !disabledSet.has(site.key);
      if (isEnabled) enabledCount += 1;

      const baseRec = this.recordForOverview(site);
      if (!baseRec) {
        untestedCount += 1;
        continue;
      }

      const hydrated = hydrateRecord(baseRec, { key: site.key, name: site.name }, now);
      outRecords[site.key] = hydrated;

      if (hydrated.cooldownUntil) cooldownCount += 1;

      const failed = isRecordFailed(baseRec, now);
      const emptySearch = !failed && isRecordEmptySearch(baseRec);
      const lat = getEffectiveLatencyMs(baseRec);
      const slow = !failed && lat !== null && lat > slowThresholdMs;

      if (failed) {
        failedCount += 1;
      } else {
        if (emptySearch) emptySearchCount += 1;
        if (slow) slowCount += 1;
        if (hydrated.lowQuality) lowQualityCount += 1;
        if (hydrated.staleSite) staleCount += 1;
        if (!emptySearch && !slow && !hydrated.lowQuality && hydrated.score >= 60) {
          healthyCount += 1;
        }
      }
    }

    const pinnedSet = new Set(store.getSitePrefs().pinnedKeys);
    const dupPlan = this.computeEnabledDuplicatePlan(executableSites, disabledSet, pinnedSet, now);
    let enabledNonVodCount = 0;
    for (const site of executableSites) {
      if (disabledSet.has(site.key) || pinnedSet.has(site.key)) continue;
      if (isNonVideoSite(site.key, site.name, site.api)) {
        enabledNonVodCount += 1;
      }
    }

    return {
      overview: {
        totalExecutable: executableSites.length,
        enabledCount,
        healthyCount,
        slowCount,
        emptySearchCount,
        lowQualityCount,
        staleCount,
        failedCount,
        cooldownCount,
        untestedCount,
        enabledDuplicateCount: dupPlan.toDisable.size,
        enabledDuplicateGroupCount: dupPlan.groupCount,
        enabledNonVodCount,
        lastProbeFinishedAt: this.lastProbeFinishedAt,
        lastProbeKeyword: this.lastProbeKeyword,
      },
      records: outRecords,
    };
  }

  /** Layer-2 同站择优去重计划：按归一化核心站名归组，结合健康度仅保留每组最优 1 条（置顶站始终保留） */
  private computeEnabledDuplicatePlan(
    executableSites: SiteBean[],
    disabledSet: Set<string>,
    pinnedSet: Set<string>,
    now = Date.now(),
  ): { toDisable: Set<string>; groupCount: number } {
    const groups = new Map<string, SiteBean[]>();
    for (const site of executableSites) {
      if (disabledSet.has(site.key)) continue;
      const gKey = computeCanonicalSiteGroup(site);
      if (!gKey) continue;
      const list = groups.get(gKey);
      if (list) list.push(site);
      else groups.set(gKey, [site]);
    }

    const runtimeRank = (rt: SiteBean['runtime']): number => {
      switch (rt) {
        case 'cms-json':
          return 5;
        case 'catnode':
          return 4;
        case 'drpy-js':
        case 'python':
          return 3;
        case 'xbpq':
        case 'cms-xml':
        case 'remote-http':
          return 2;
        default:
          return 1;
      }
    };

    const toDisable = new Set<string>();
    let groupCount = 0;

    for (const members of groups.values()) {
      if (members.length < 2) continue;
      const ranked = [...members].sort((a, b) => {
        const pinA = pinnedSet.has(a.key) ? 1 : 0;
        const pinB = pinnedSet.has(b.key) ? 1 : 0;
        if (pinA !== pinB) return pinB - pinA;

        const recA = this.records.get(a.key);
        const recB = this.records.get(b.key);
        const failA = isRecordFailed(recA, now) ? 1 : 0;
        const failB = isRecordFailed(recB, now) ? 1 : 0;
        if (failA !== failB) return failA - failB;

        const evA = evaluateSiteHealth(recA, { key: a.key, name: a.name }, now);
        const evB = evaluateSiteHealth(recB, { key: b.key, name: b.name }, now);
        const badA = evA.lowQuality || evA.staleSite ? 1 : 0;
        const badB = evB.lowQuality || evB.staleSite ? 1 : 0;
        if (badA !== badB) return badA - badB;

        if (evA.score !== evB.score) return evB.score - evA.score;

        const latA = getEffectiveLatencyMs(recA) ?? 999_999;
        const latB = getEffectiveLatencyMs(recB) ?? 999_999;
        if (latA !== latB) return latA - latB;

        return runtimeRank(b.runtime) - runtimeRank(a.runtime);
      });

      const hasPinned = ranked.some(s => pinnedSet.has(s.key));
      let droppedInGroup = 0;
      ranked.forEach((site, idx) => {
        if (pinnedSet.has(site.key)) return;
        if (!hasPinned && idx === 0) return;
        toDisable.add(site.key);
        droppedInGroup += 1;
      });
      if (droppedInGroup > 0) groupCount += 1;
    }

    return { toDisable, groupCount };
  }

  clearCooldown(keys?: string[]): number {
    const now = Date.now();
    let cleared = 0;
    if (keys && keys.length > 0) {
      for (const k of keys) {
        const rec = this.records.get(k);
        if (!rec) continue;
        if ((rec.cooldownUntil && rec.cooldownUntil > now) || rec.consecutiveFailures > 0) {
          rec.cooldownUntil = null;
          rec.consecutiveFailures = 0;
          cleared += 1;
        }
      }
    } else {
      for (const rec of this.records.values()) {
        if ((rec.cooldownUntil && rec.cooldownUntil > now) || rec.consecutiveFailures > 0) {
          rec.cooldownUntil = null;
          rec.consecutiveFailures = 0;
          cleared += 1;
        }
      }
    }
    if (cleared > 0) this.saveNow();
    return cleared;
  }

  resetAll(): void {
    this.records.clear();
    this.lastProbeFinishedAt = null;
    this.lastProbeKeyword = null;
    this.saveNow();
  }

  cleanSites(
    executableSites: SiteBean[],
    action: SiteCleanAction,
    params?: { maxLatencyMs?: number; topN?: number; keys?: string[] },
  ): { affectedCount: number; message: string } {
    const now = Date.now();
    const prefs = store.getSitePrefs();
    const disabledSet = new Set(prefs.disabledKeys);
    const pinnedSet = new Set(prefs.pinnedKeys);

    if (action === 'clear_cooldown') {
      const count = this.clearCooldown(params?.keys);
      return {
        affectedCount: count,
        message: count > 0 ? `已解除 ${count} 个站点的熔断冷却` : '当前没有处于熔断冷却中的站点',
      };
    }

    if (action === 'reset_health') {
      this.resetAll();
      return { affectedCount: 0, message: '已清空所有站点健康统计与体检记录' };
    }

    const toDisable = new Set<string>();

    if (action === 'disable_failed') {
      for (const site of executableSites) {
        if (pinnedSet.has(site.key) || disabledSet.has(site.key)) continue;
        const rec = this.records.get(site.key);
        if (isRecordFailed(rec, now)) {
          toDisable.add(site.key);
        }
      }
      if (toDisable.size > 0) {
        store.updateSitePrefs({ disabledKeys: [...disabledSet, ...toDisable] });
      }
      return {
        affectedCount: toDisable.size,
        message: toDisable.size > 0 ? `已禁用 ${toDisable.size} 个异常/不可用站点` : '没有可禁用的异常站点',
      };
    }

    if (action === 'disable_slow') {
      const maxLat = Math.max(500, Math.min(20_000, Number(params?.maxLatencyMs) || SLOW_LATENCY_DEFAULT_MS));
      for (const site of executableSites) {
        if (pinnedSet.has(site.key) || disabledSet.has(site.key)) continue;
        const rec = this.records.get(site.key);
        const lat = getEffectiveLatencyMs(rec);
        if (lat !== null && lat > maxLat) {
          toDisable.add(site.key);
        }
      }
      if (toDisable.size > 0) {
        store.updateSitePrefs({ disabledKeys: [...disabledSet, ...toDisable] });
      }
      return {
        affectedCount: toDisable.size,
        message:
          toDisable.size > 0
            ? `已禁用 ${toDisable.size} 个响应超过 ${maxLat}ms 的慢站`
            : `没有响应超过 ${maxLat}ms 的启用站点`,
      };
    }

    if (action === 'disable_empty_search') {
      for (const site of executableSites) {
        if (pinnedSet.has(site.key) || disabledSet.has(site.key)) continue;
        const rec = this.records.get(site.key);
        if (isRecordEmptySearch(rec)) {
          toDisable.add(site.key);
        }
      }
      if (toDisable.size > 0) {
        store.updateSitePrefs({ disabledKeys: [...disabledSet, ...toDisable] });
      }
      return {
        affectedCount: toDisable.size,
        message:
          toDisable.size > 0
            ? `已禁用 ${toDisable.size} 个体检搜索为空的假活站点`
            : '没有符合条件的空搜索站点',
      };
    }

    if (action === 'disable_low_quality') {
      for (const site of executableSites) {
        if (pinnedSet.has(site.key) || disabledSet.has(site.key)) continue;
        const rec = this.records.get(site.key);
        const ev = evaluateSiteHealth(rec, { key: site.key, name: site.name }, now);
        if (ev.lowQuality || ev.staleSite) {
          toDisable.add(site.key);
        }
      }
      if (toDisable.size > 0) {
        store.updateSitePrefs({ disabledKeys: [...disabledSet, ...toDisable] });
      }
      return {
        affectedCount: toDisable.size,
        message:
          toDisable.size > 0
            ? `已禁用 ${toDisable.size} 个低品质 / 枪版 / 停更 / 非影视站点`
            : '没有符合条件的低品质或停更站点',
      };
    }

    if (action === 'disable_duplicates') {
      const plan = this.computeEnabledDuplicatePlan(executableSites, disabledSet, pinnedSet, now);
      if (plan.toDisable.size > 0) {
        store.updateSitePrefs({ disabledKeys: [...disabledSet, ...plan.toDisable] });
      }
      return {
        affectedCount: plan.toDisable.size,
        message:
          plan.toDisable.size > 0
            ? `同站择优去重完成：合并 ${plan.groupCount} 组重名/同源马甲，禁用 ${plan.toDisable.size} 个冗余站，每组均保留最高分可用线路`
            : '当前已启用站点中没有可精简的同站重复马甲',
      };
    }

    if (action === 'disable_non_vod') {
      for (const site of executableSites) {
        if (pinnedSet.has(site.key) || disabledSet.has(site.key)) continue;
        if (isNonVideoSite(site.key, site.name, site.api)) {
          toDisable.add(site.key);
        }
      }
      if (toDisable.size > 0) {
        store.updateSitePrefs({ disabledKeys: [...disabledSet, ...toDisable] });
      }
      return {
        affectedCount: toDisable.size,
        message:
          toDisable.size > 0
            ? `已一键禁用 ${toDisable.size} 个非影视杂项（课堂/教育/音乐/听书/戏曲/直播/推送等）`
            : '当前已启用站点中没有非影视杂项',
      };
    }

    if (action === 'disable_cooldown') {
      for (const site of executableSites) {
        if (pinnedSet.has(site.key) || disabledSet.has(site.key)) continue;
        if (this.isInCooldown(site.key, now)) {
          toDisable.add(site.key);
        }
      }
      if (toDisable.size > 0) {
        store.updateSitePrefs({ disabledKeys: [...disabledSet, ...toDisable] });
      }
      return {
        affectedCount: toDisable.size,
        message:
          toDisable.size > 0
            ? `已将 ${toDisable.size} 个熔断冷却站点转为永久禁用`
            : '当前没有可禁用的熔断站点',
      };
    }

    if (action === 'keep_healthy') {
      const slowThresholdMs = Math.max(500, Number(params?.maxLatencyMs) || SLOW_LATENCY_DEFAULT_MS);
      const keep = new Set<string>();
      let healthyCount = 0;

      for (const site of executableSites) {
        if (pinnedSet.has(site.key)) {
          keep.add(site.key);
        }
        const rec = this.records.get(site.key);
        const nonVideo = isNonVideoSite(site.key, site.name);
        if (
          (!rec || (rec.searchAttempts === 0 && rec.lastProbeAt === null && rec.detailSamples === 0 && rec.playAttempts === 0)) &&
          !nonVideo
        ) {
          continue;
        }
        const baseRec = rec ?? { ...createEmptyRecord(site.key), isNonVideo: nonVideo };
        const hydrated = hydrateRecord(baseRec, { key: site.key, name: site.name }, now);
        const failed = isRecordFailed(baseRec, now);
        const emptySearch = !failed && isRecordEmptySearch(baseRec);
        const lat = getEffectiveLatencyMs(baseRec);
        const slow = !failed && lat !== null && lat > slowThresholdMs;
        if (
          !failed &&
          !emptySearch &&
          !slow &&
          !hydrated.lowQuality &&
          !hydrated.staleSite &&
          hydrated.score >= 60
        ) {
          keep.add(site.key);
          healthyCount += 1;
        }
      }

      if (keep.size === 0) {
        return {
          affectedCount: 0,
          message: '当前暂无已评定的优质线路，请先运行一次健康体检',
        };
      }

      const nextDisabled: string[] = [];
      let changedCount = 0;
      for (const site of executableSites) {
        if (keep.has(site.key)) {
          if (disabledSet.has(site.key)) changedCount += 1;
        } else {
          nextDisabled.push(site.key);
          if (!disabledSet.has(site.key)) changedCount += 1;
        }
      }
      const execSet = new Set(executableSites.map(s => s.key));
      for (const oldKey of disabledSet) {
        if (!execSet.has(oldKey)) nextDisabled.push(oldKey);
      }
      store.updateSitePrefs({ disabledKeys: nextDisabled });
      const extraPinned = keep.size - healthyCount;
      return {
        affectedCount: changedCount,
        message: `已启用全部 ${healthyCount} 个优质线路${extraPinned > 0 ? `（另保留 ${extraPinned} 个置顶站）` : ''}，禁用其余 ${executableSites.length - keep.size} 个站点`,
      };
    }

    if (action === 'keep_top_n') {
      const topN = Math.max(10, Math.min(1000, Math.round(Number(params?.topN) || 120)));
      const sorted = this.sortSitesByHealth(executableSites, now);
      const keep = new Set<string>();
      for (const site of sorted) {
        if (pinnedSet.has(site.key)) {
          keep.add(site.key);
        }
      }
      for (const site of sorted) {
        if (keep.size >= topN) break;
        if (keep.has(site.key)) continue;
        const rec = this.records.get(site.key);
        const ev = evaluateSiteHealth(rec, { key: site.key, name: site.name }, now);
        if (isRecordFailed(rec, now) || ev.lowQuality || ev.staleSite) continue;
        keep.add(site.key);
      }
      for (const site of sorted) {
        if (keep.size >= topN) break;
        const rec = this.records.get(site.key);
        if (isRecordFailed(rec, now)) continue;
        keep.add(site.key);
      }
      for (const site of sorted) {
        if (keep.size >= topN) break;
        keep.add(site.key);
      }

      const nextDisabled: string[] = [];
      let newlyDisabled = 0;
      for (const site of executableSites) {
        if (!keep.has(site.key)) {
          nextDisabled.push(site.key);
          if (!disabledSet.has(site.key)) newlyDisabled += 1;
        }
      }
      const execSet = new Set(executableSites.map(s => s.key));
      for (const oldKey of disabledSet) {
        if (!execSet.has(oldKey)) nextDisabled.push(oldKey);
      }
      store.updateSitePrefs({ disabledKeys: nextDisabled });
      return {
        affectedCount: newlyDisabled,
        message: `已按综合品质与更新速度保留最优 ${keep.size} 个站点，禁用其余 ${executableSites.length - keep.size} 个站点`,
      };
    }

    return { affectedCount: 0, message: '未知清洗操作' };
  }
}

export const siteHealthService = new SiteHealthService();
