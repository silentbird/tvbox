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

  // 1) 资源品质 (0 ~ 30)
  let quality = 14; // 未采到画质时的中性基准
  if (rec.qualityTierAvg !== null) {
    const t = rec.qualityTierAvg;
    if (t >= 55) quality = 22;
    else if (t >= 45) quality = 20;
    else if (t >= 38) quality = 17;
    else if (t >= 28) quality = 13;
    else if (t >= 22) quality = 10;
    else if (t >= 18) quality = 11; // 未知清晰度默认中性
    else if (t >= 12) quality = 5;  // 标清
    else quality = 2;               // 枪版 TC
  }
  if (rec.hasPan) quality += 3;
  if (rec.hasOriginalStream) quality += 3;
  if (rec.playAttempts > 0) {
    const playRate = (rec.playSuccesses + 0.5) / (rec.playAttempts + 1);
    // 播放成功率高加最多 +3，老播不出来扣最多 -7
    quality += playRate >= 0.6 ? (playRate - 0.6) * 7.5 : (playRate - 0.6) * 14;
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

  const score = Math.max(0, Math.min(100, Math.round(total)));

  const poorQualityTier = rec.qualityTierAvg !== null && rec.qualityTierAvg <= 16;
  const poorPlayRate = rec.playAttempts >= 3 && rec.playSuccesses / rec.playAttempts < 0.35;
  const lowQuality =
    nonVideo ||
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
    if (sig.avgQualityTier !== null && rec.detailSamples === 0) {
      // 尚未采到详情样本时，先用列表 remarks 清晰度作为品质初值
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
    rec.qualityTierAvg = blendAvg(rec.qualityTierAvg, sig.bestQualityTier, rec.detailSamples <= 2 ? 0.65 : 0.35);
    if (sig.bestQualityLabel) {
      // 保留观察到的代表性高画质标签（如果本次明确识别出画质且比旧的高，或样本尚少则更新）
      if (!rec.bestQualityLabel || sig.bestQualityTier >= (rec.qualityTierAvg ?? 0) - 5) {
        rec.bestQualityLabel = sig.bestQualityLabel;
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
    const pinnedEligibleCount = sorted.filter(s => pinnedSet.has(s.key)).length;
    const curatedTarget = Math.max(pinnedEligibleCount, policy.curatedLimit);

    const requestedTier = options?.tier ?? (policy.curatedFirst ? 'curated' : 'full');

    if (requestedTier === 'rest') {
      const exclude = options?.excludeKeys;
      const restSites = exclude && exclude.size > 0
        ? sorted.filter(s => !exclude.has(s.key))
        : sorted.slice(curatedTarget);
      return {
        sites: restSites,
        effectiveTier: 'rest',
        totalEligible,
        curatedCount: Math.min(curatedTarget, totalEligible),
        remainingCount: 0,
        skippedCooldownCount,
      };
    }

    if (requestedTier === 'curated' && totalEligible > curatedTarget) {
      const curatedSites = sorted.slice(0, curatedTarget);
      return {
        sites: curatedSites,
        effectiveTier: 'curated',
        totalEligible,
        curatedCount: curatedSites.length,
        remainingCount: totalEligible - curatedSites.length,
        skippedCooldownCount,
      };
    }

    return {
      sites: sorted,
      effectiveTier: 'full',
      totalEligible,
      curatedCount: Math.min(curatedTarget, totalEligible),
      remainingCount: 0,
      skippedCooldownCount,
    };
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

      const rec = this.records.get(site.key);
      const nonVideo = isNonVideoSite(site.key, site.name);
      if (
        (!rec || (rec.searchAttempts === 0 && rec.lastProbeAt === null && rec.detailSamples === 0 && rec.playAttempts === 0)) &&
        !nonVideo
      ) {
        untestedCount += 1;
        continue;
      }

      const baseRec = rec ?? { ...createEmptyRecord(site.key), isNonVideo: nonVideo };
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
        lastProbeFinishedAt: this.lastProbeFinishedAt,
        lastProbeKeyword: this.lastProbeKeyword,
      },
      records: outRecords,
    };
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
