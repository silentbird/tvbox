import fs from 'node:fs';
import path from 'node:path';
import { computeMatchSimilarity, supplementBadges } from './aliases.js';
import { fallbackBadge } from './clubBadges.js';
import {
  getJrskanSchedule,
  isSafePublicHttpUrl,
  resetJrskanCaches,
  resolveJrskanExternalLink,
} from './jrskan.js';
import { get365ScoresMatches } from './scores365.js';
import {
  getZhibo90Schedule,
  resetZhibo90CircuitBreaker,
  resolveZhibo90Signal,
  seedZhibo90ScheduleFromClientHtml,
} from './zhibo90.js';
import type {
  SportCategory,
  SportsConfig,
  SportsExternalSignal,
  SportsMatch,
  SportsScheduleResponse,
} from './types.js';

const DEFAULT_CONFIG: SportsConfig = {
  zhibo90BaseUrl: process.env.SPORTS_ZHIBO90_URL?.trim() || 'https://www.90zhibo.com',
  jrskanBaseUrl: process.env.SPORTS_JRSKAN_URL?.trim() || '',
  relayUrl: process.env.SPORTS_RELAY_URL?.trim() || '',
  relayToken: process.env.SPORTS_RELAY_TOKEN?.trim() || '',
  enableZhibo90: true,
  enableJrskan: true,
  enable365Scores: true,
};

function getConfigFilePath(): string {
  const dataDir = path.resolve(process.env.TVBOX_DATA_DIR || path.join(process.cwd(), 'data'));
  return path.join(dataDir, 'sports-config.json');
}

let cachedConfig: SportsConfig | null = null;
const matchSnapshotById = new Map<string, SportsMatch>();
const responseCache = new Map<SportCategory, { at: number; resp: SportsScheduleResponse }>();
const RESPONSE_FAST_TTL_MS = 15_000;
let prewarmStarted = false;

export function resetSportsRuntimeCaches(): void {
  cachedConfig = null;
  responseCache.clear();
  matchSnapshotById.clear();
  resetZhibo90CircuitBreaker();
  resetJrskanCaches();
}

export function prewarmSportsCache(): void {
  if (prewarmStarted) return;
  prewarmStarted = true;
  setTimeout(() => {
    // 后台预热 JRS 直播、365Scores 与 90zhibo，让首次打开页面 0 等待直出缓存
    void getSportsSchedule('all', false).catch(() => {});
  }, 1_500);
}

export function getSportsConfig(): SportsConfig {
  if (cachedConfig) return { ...cachedConfig };
  const file = getConfigFilePath();
  let stored: Partial<SportsConfig> = {};
  try {
    if (fs.existsSync(file)) {
      stored = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<SportsConfig>;
    }
  } catch {
    // ignore corrupt config
  }
  cachedConfig = {
    zhibo90BaseUrl:
      typeof stored.zhibo90BaseUrl === 'string' && stored.zhibo90BaseUrl.trim()
        ? stored.zhibo90BaseUrl.trim().replace(/\/+$/, '')
        : DEFAULT_CONFIG.zhibo90BaseUrl,
    jrskanBaseUrl:
      typeof stored.jrskanBaseUrl === 'string' &&
      (stored.jrskanBaseUrl.trim() === '' || isSafePublicHttpUrl(stored.jrskanBaseUrl.trim()))
        ? stored.jrskanBaseUrl.trim().replace(/\/+$/, '')
        : DEFAULT_CONFIG.jrskanBaseUrl,
    relayUrl:
      typeof stored.relayUrl === 'string'
        ? stored.relayUrl.trim()
        : DEFAULT_CONFIG.relayUrl,
    relayToken:
      typeof stored.relayToken === 'string'
        ? stored.relayToken.trim()
        : DEFAULT_CONFIG.relayToken,
    enableZhibo90:
      typeof stored.enableZhibo90 === 'boolean' ? stored.enableZhibo90 : DEFAULT_CONFIG.enableZhibo90,
    enableJrskan:
      typeof stored.enableJrskan === 'boolean' ? stored.enableJrskan : DEFAULT_CONFIG.enableJrskan,
    enable365Scores:
      typeof stored.enable365Scores === 'boolean'
        ? stored.enable365Scores
        : DEFAULT_CONFIG.enable365Scores,
  };
  return { ...cachedConfig };
}

export function updateSportsConfig(patch: Partial<SportsConfig>): SportsConfig {
  const cur = getSportsConfig();
  const next: SportsConfig = {
    zhibo90BaseUrl:
      typeof patch.zhibo90BaseUrl === 'string' && /^https?:\/\//i.test(patch.zhibo90BaseUrl.trim())
        ? patch.zhibo90BaseUrl.trim().replace(/\/+$/, '')
        : cur.zhibo90BaseUrl,
    jrskanBaseUrl:
      typeof patch.jrskanBaseUrl === 'string'
        ? patch.jrskanBaseUrl.trim() === ''
          ? ''
          : isSafePublicHttpUrl(patch.jrskanBaseUrl.trim())
            ? patch.jrskanBaseUrl.trim().replace(/\/+$/, '')
            : cur.jrskanBaseUrl
        : cur.jrskanBaseUrl,
    relayUrl:
      typeof patch.relayUrl === 'string'
        ? patch.relayUrl.trim() === '' || /^https?:\/\//i.test(patch.relayUrl.trim())
          ? patch.relayUrl.trim()
          : cur.relayUrl
        : cur.relayUrl,
    relayToken: typeof patch.relayToken === 'string' ? patch.relayToken.trim() : cur.relayToken,
    enableZhibo90:
      typeof patch.enableZhibo90 === 'boolean' ? patch.enableZhibo90 : cur.enableZhibo90,
    enableJrskan:
      typeof patch.enableJrskan === 'boolean' ? patch.enableJrskan : cur.enableJrskan,
    enable365Scores:
      typeof patch.enable365Scores === 'boolean' ? patch.enable365Scores : cur.enable365Scores,
  };
  cachedConfig = next;
  resetZhibo90CircuitBreaker();
  resetJrskanCaches();
  responseCache.clear();
  const file = getConfigFilePath();
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
    fs.renameSync(tmp, file);
  } catch {
    // ignore fs errors
  }
  return { ...next };
}

function dedupeExternalSignals(
  primary: SportsExternalSignal[],
  secondary: SportsExternalSignal[],
): SportsExternalSignal[] {
  const out: SportsExternalSignal[] = [];
  const seen = new Set<string>();
  for (const sig of [...primary, ...secondary]) {
    const key = `${sig.provider}:${sig.rawId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ ...sig });
  }
  return out;
}

function pickBestStatus(
  base: SportsMatch,
  incoming: SportsMatch,
): 'live' | 'upcoming' | 'ended' {
  // 若已有来自 JRS 实时事件流的状态/比分，优先保留其权威状态
  if (base.score || base.stage) return base.status;
  if (base.status === 'live' || incoming.status === 'live') return 'live';
  if (base.status === 'ended' || incoming.status === 'ended') return 'ended';
  return 'upcoming';
}

export function mergeSportsSchedules(
  jrskanMatches: SportsMatch[],
  zhiboMatches: SportsMatch[],
  scoreMatches: SportsMatch[],
): SportsMatch[] {
  // 1. 先以 JRS 直播场次为底（其信号支持 HTTPS 直连且带队标与实时比分）
  const merged: SportsMatch[] = jrskanMatches.map(m => ({
    ...m,
    externalSignals: m.externalSignals.map(s => ({ ...s })),
    sources: [...m.sources],
  }));

  // 2. 跨源去重合并 90zhibo（同项目、开赛相差 <= 3h、相似度 >= 0.45）
  const pairedJrskanIndexes = new Set<number>();
  for (const zm of zhiboMatches) {
    let bestScore = 0;
    let bestIdx = -1;
    for (let i = 0; i < merged.length; i += 1) {
      if (pairedJrskanIndexes.has(i)) continue;
      const jm = merged[i];
      if (!jm.sources.includes('jrskan')) continue;
      if (jm.sport !== zm.sport) continue;
      if (jm.startTs > 0 && zm.startTs > 0 && Math.abs(jm.startTs - zm.startTs) > 3 * 3600_000) {
        continue;
      }
      const sim = computeMatchSimilarity(jm, zm);
      if (sim > bestScore) {
        bestScore = sim;
        bestIdx = i;
      }
    }

    if (bestIdx >= 0 && bestScore >= 0.45) {
      pairedJrskanIndexes.add(bestIdx);
      const target = merged[bestIdx];
      target.externalSignals = dedupeExternalSignals(target.externalSignals, zm.externalSignals);
      if (!target.sources.includes('90zhibo')) target.sources.push('90zhibo');
      supplementBadges(target, zm);
      if (!target.isHot && zm.isHot) target.isHot = true;
      target.status = pickBestStatus(target, zm);
    } else {
      merged.push({
        ...zm,
        externalSignals: zm.externalSignals.map(s => ({ ...s })),
        sources: [...zm.sources],
      });
    }
  }

  // 3. 将 365Scores 的实时比分（含分节/分盘）、状态与阶段融合进已合并的赛程卡片
  const usedScoreIds = new Set<string>();
  for (const item of merged) {
    let bestScore = 0;
    let bestMatch: SportsMatch | null = null;
    for (const sm of scoreMatches) {
      if (usedScoreIds.has(sm.id)) continue;
      if (sm.sport !== item.sport || sm.date !== item.date) continue;
      if (sm.startTs && item.startTs && Math.abs(sm.startTs - item.startTs) > 3 * 3600_000) continue;
      const sim = computeMatchSimilarity(item, sm);
      if (sim > bestScore) {
        bestScore = sim;
        bestMatch = sm;
      }
    }
    if (bestMatch && bestScore >= 0.45) {
      usedScoreIds.add(bestMatch.id);
      supplementBadges(item, bestMatch);
      if (item.league === '足球' || item.league === '篮球') item.league = bestMatch.league;
      // 网球直播预告可能沿用早期签表。赛果的选手顺序必须与比分源一致。
      if (item.sport === 'tennis' && bestMatch.status === 'ended' && bestMatch.score) {
        const { id, externalSignals, sources } = item;
        Object.assign(item, bestMatch, { id, externalSignals, sources });
      }
      // 优先使用 365Scores 分节比分；若尚未产出则保留 JRS 实时比分
      if (bestMatch.score) {
        item.score = bestMatch.score;
      }
      item.status = bestMatch.status;
      if (bestMatch.stage) item.stage = bestMatch.stage;
      if (!item.sources.includes('365scores')) item.sources.push('365scores');
    }
    item.homeLogo ||= fallbackBadge(item, 'home');
    item.awayLogo ||= fallbackBadge(item, 'away');
  }

  // 4. 未被覆盖的 365Scores 赛事补充展示（保障无信号源时仍有完整实时比分赛程）
  const extras = scoreMatches
    .filter(sm => !usedScoreIds.has(sm.id))
    .map(sm => ({
      ...sm,
      externalSignals: [],
      sources: [...sm.sources],
    }));

  const combined = [...merged, ...extras];

  const statusOrder = { live: 0, upcoming: 1, ended: 2 };
  combined.sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      (b.externalSignals.length > 0 ? 1 : 0) - (a.externalSignals.length > 0 ? 1 : 0) ||
      a.startTs - b.startTs,
  );

  // 直播间优先命中可播场次，避免大量纯比分补充场次挤出直播快照。
  for (const m of [...extras, ...merged]) {
    matchSnapshotById.delete(m.id);
    matchSnapshotById.set(m.id, m);
  }
  if (matchSnapshotById.size > 1200) {
    const keys = Array.from(matchSnapshotById.keys());
    for (const k of keys.slice(0, keys.length - 800)) {
      matchSnapshotById.delete(k);
    }
  }

  return combined;
}

export async function getSportsSchedule(
  sport: SportCategory = 'all',
  forceRefresh = false,
): Promise<SportsScheduleResponse> {
  const fastHit = responseCache.get(sport);
  if (!forceRefresh && fastHit && Date.now() - fastHit.at < RESPONSE_FAST_TTL_MS) {
    return fastHit.resp;
  }

  const config = getSportsConfig();

  const [zhiboRes, jrskanRes, scoresRes] = await Promise.all([
    config.enableZhibo90
      ? getZhibo90Schedule(sport, config, forceRefresh)
      : Promise.resolve<{
          matches: SportsMatch[];
          via: 'relay' | 'direct';
          blocked: boolean;
          error?: string;
        }>({ matches: [], via: 'direct', blocked: false }),
    config.enableJrskan
      ? getJrskanSchedule(sport, config, forceRefresh)
      : Promise.resolve<{
          matches: SportsMatch[];
          ok: boolean;
          stale: boolean;
          baseUrl?: string;
          error?: string;
        }>({ matches: [], ok: true, stale: false }),
    config.enable365Scores
      ? get365ScoresMatches(sport, forceRefresh)
      : Promise.resolve<{ matches: SportsMatch[]; ok: boolean; error?: string }>({
          matches: [],
          ok: true,
        }),
  ]);

  const matches = mergeSportsSchedules(jrskanRes.matches, zhiboRes.matches, scoresRes.matches);

  const resp: SportsScheduleResponse = {
    sport,
    matches,
    status: {
      zhibo90: {
        enabled: config.enableZhibo90,
        ok: !zhiboRes.blocked && !zhiboRes.error,
        blocked: zhiboRes.blocked,
        via: config.enableZhibo90 ? zhiboRes.via : 'none',
        count: zhiboRes.matches.length,
        error: zhiboRes.error,
      },
      jrskan: {
        enabled: config.enableJrskan,
        ok: jrskanRes.ok,
        count: jrskanRes.matches.length,
        ...(jrskanRes.error ? { error: jrskanRes.error } : {}),
        ...(jrskanRes.stale ? { stale: true } : {}),
        ...(jrskanRes.baseUrl ? { baseUrl: jrskanRes.baseUrl } : {}),
      },
      scores365: {
        enabled: config.enable365Scores,
        ok: scoresRes.ok,
        count: scoresRes.matches.length,
        error: scoresRes.error,
      },
      updatedAt: Date.now(),
    },
    configSummary: {
      zhibo90BaseUrl: config.zhibo90BaseUrl,
      jrskanBaseUrl: config.jrskanBaseUrl,
      relayUrl: config.relayUrl,
      hasRelay: Boolean(config.relayUrl),
      enableZhibo90: config.enableZhibo90,
      enableJrskan: config.enableJrskan,
      enable365Scores: config.enable365Scores,
    },
  };
  responseCache.set(sport, { at: Date.now(), resp });
  return resp;
}

/** 接收浏览器侧（直连扩展或浏览器 CORS Worker）拉取的 90zhibo HTML，走服务端统一多源融合 */
export async function ingestClientZhibo90Html(
  sport: SportCategory,
  html: string,
  via: 'extension' | 'relay' = 'extension',
  writeSharedCache = true,
): Promise<SportsScheduleResponse> {
  const config = getSportsConfig();
  const zhiboMatches = seedZhibo90ScheduleFromClientHtml(sport, html, config, writeSharedCache);
  const [jrskanRes, scoresRes] = await Promise.all([
    config.enableJrskan
      ? getJrskanSchedule(sport, config, false)
      : Promise.resolve<{
          matches: SportsMatch[];
          ok: boolean;
          stale: boolean;
          baseUrl?: string;
          error?: string;
        }>({ matches: [], ok: true, stale: false }),
    config.enable365Scores
      ? get365ScoresMatches(sport, false)
      : Promise.resolve<{ matches: SportsMatch[]; ok: boolean; error?: string }>({
          matches: [],
          ok: true,
        }),
  ]);
  const matches = mergeSportsSchedules(jrskanRes.matches, zhiboMatches, scoresRes.matches);
  const resp: SportsScheduleResponse = {
    sport,
    matches,
    status: {
      zhibo90: {
        enabled: config.enableZhibo90,
        ok: zhiboMatches.length > 0,
        blocked: false,
        via: via === 'extension' ? 'relay' : 'relay',
        count: zhiboMatches.length,
      },
      jrskan: {
        enabled: config.enableJrskan,
        ok: jrskanRes.ok,
        count: jrskanRes.matches.length,
        ...(jrskanRes.error ? { error: jrskanRes.error } : {}),
        ...(jrskanRes.stale ? { stale: true } : {}),
        ...(jrskanRes.baseUrl ? { baseUrl: jrskanRes.baseUrl } : {}),
      },
      scores365: {
        enabled: config.enable365Scores,
        ok: scoresRes.ok,
        count: scoresRes.matches.length,
        error: scoresRes.error,
      },
      updatedAt: Date.now(),
    },
    configSummary: {
      zhibo90BaseUrl: config.zhibo90BaseUrl,
      jrskanBaseUrl: config.jrskanBaseUrl,
      relayUrl: config.relayUrl,
      hasRelay: Boolean(config.relayUrl),
      enableZhibo90: config.enableZhibo90,
      enableJrskan: config.enableJrskan,
      enable365Scores: config.enable365Scores,
    },
  };
  if (writeSharedCache && zhiboMatches.length > 0) {
    responseCache.set(sport, { at: Date.now(), resp });
  }
  return resp;
}

export async function getSportsMatchById(
  id: string,
  sportHint: SportCategory = 'all',
  forceRefresh = false,
): Promise<SportsMatch | null> {
  if (!forceRefresh && matchSnapshotById.has(id)) {
    const existing = matchSnapshotById.get(id)!;
    // 刷新该项目的最新实时比分
    await getSportsSchedule(existing.sport, false).catch(() => {});
    return matchSnapshotById.get(id) || existing;
  }

  // 尝试从指定项目或全量拉一次
  const res = await getSportsSchedule(sportHint, forceRefresh);
  const found = res.matches.find(m => m.id === id) || matchSnapshotById.get(id);
  if (found) return found;

  if (sportHint !== 'all') {
    const allRes = await getSportsSchedule('all', forceRefresh);
    return allRes.matches.find(m => m.id === id) || matchSnapshotById.get(id) || null;
  }
  return null;
}

export async function resolveSportsExternalLink(
  rawId: string,
  provider: '90zhibo' | 'jrskan' = '90zhibo',
) {
  const config = getSportsConfig();
  if (provider === 'jrskan') {
    return resolveJrskanExternalLink(rawId, config);
  }
  return resolveZhibo90Signal(rawId, config);
}
