import fs from 'node:fs';
import path from 'node:path';
import { iptvService } from '../live/iptv.js';
import type { IptvChannel } from '../live/iptvTypes.js';
import { computeMatchSimilarity, extractCanonicalTokens, SPORT_KEYWORDS } from './aliases.js';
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
  SportsIptvMatch,
  SportsMatch,
  SportsScheduleResponse,
} from './types.js';

const DEFAULT_CONFIG: SportsConfig = {
  zhibo90BaseUrl: process.env.SPORTS_ZHIBO90_URL?.trim() || 'https://www.90zhibo.com',
  relayUrl: process.env.SPORTS_RELAY_URL?.trim() || '',
  relayToken: process.env.SPORTS_RELAY_TOKEN?.trim() || '',
  enableZhibo90: true,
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

export function prewarmSportsCache(): void {
  if (prewarmStarted) return;
  prewarmStarted = true;
  setTimeout(() => {
    // 后台预热 365Scores（网球/篮球/足球）与 90zhibo 探测，让首次打开页面 0 等待直出缓存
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
    relayUrl:
      typeof patch.relayUrl === 'string'
        ? patch.relayUrl.trim() === '' || /^https?:\/\//i.test(patch.relayUrl.trim())
          ? patch.relayUrl.trim()
          : cur.relayUrl
        : cur.relayUrl,
    relayToken: typeof patch.relayToken === 'string' ? patch.relayToken.trim() : cur.relayToken,
    enableZhibo90:
      typeof patch.enableZhibo90 === 'boolean' ? patch.enableZhibo90 : cur.enableZhibo90,
    enable365Scores:
      typeof patch.enable365Scores === 'boolean' ? patch.enable365Scores : cur.enable365Scores,
  };
  cachedConfig = next;
  resetZhibo90CircuitBreaker();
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

function matchIptvChannelsForEvent(
  match: SportsMatch,
  channels: IptvChannel[],
): SportsIptvMatch[] {
  if (channels.length === 0) return [];
  const matchTokens = extractCanonicalTokens(`${match.home} ${match.away} ${match.league} ${match.title}`);
  const sportKws = SPORT_KEYWORDS[match.sport] || [];
  const candidates: SportsIptvMatch[] = [];

  for (const ch of channels) {
    if (!ch.lines || ch.lines.length === 0) continue;
    const chNameLower = `${ch.name} ${ch.group}`.toLowerCase();
    const progTitle = ch.currentProgram?.title || '';
    const progLower = progTitle.toLowerCase();
    const isSportsChannel =
      /体育|sport|cctv-?5|espn|tennis|网球|nba|足球|五星|劲爆|高尔夫|台球|央视/i.test(chNameLower);
    if (!isSportsChannel) continue;

    let confidence = 0;

    // 1. EPG 当前节目精准命中选手/球队/赛事
    if (progTitle) {
      const progTokens = extractCanonicalTokens(progTitle);
      let overlap = 0;
      for (const t of matchTokens) {
        if (progTokens.has(t)) overlap += 1;
      }
      if (overlap >= 2) confidence = 0.95;
      else if (overlap === 1) confidence = 0.78;
      else if (sportKws.some(kw => progLower.includes(kw))) confidence = 0.55;
    }

    // 2. 频道本身是专项体育台（例如 Tennis Channel FAST 对网球赛事常驻推荐）
    if (confidence < 0.5) {
      if (match.sport === 'tennis' && /tennis|网球/i.test(chNameLower)) {
        confidence = 0.65;
      } else if (match.sport === 'basketball' && /nba|篮球/i.test(chNameLower)) {
        confidence = 0.52;
      } else if (match.sport === 'football' && /足球|英超|西甲|欧冠/i.test(chNameLower)) {
        confidence = 0.5;
      } else if (match.sport === 'table_tennis' && /cctv-?5\b|乒乓/i.test(chNameLower)) {
        confidence = 0.5;
      } else if (match.sport === 'f1' && /f1|赛车|五星体育/i.test(chNameLower)) {
        confidence = 0.5;
      }
    }

    if (confidence >= 0.5) {
      candidates.push({
        channelId: ch.id,
        name: ch.name,
        group: ch.group,
        logo: ch.logo,
        program: progTitle || undefined,
        confidence,
        lineCount: ch.lines.length,
      });
    }
  }

  candidates.sort((a, b) => b.confidence - a.confidence || b.lineCount - a.lineCount);
  return candidates.slice(0, 4);
}

function mergeSchedules(
  zhiboMatches: SportsMatch[],
  scoreMatches: SportsMatch[],
  channels: IptvChannel[],
): SportsMatch[] {
  const merged: SportsMatch[] = zhiboMatches.map(m => ({
    ...m,
    externalSignals: [...m.externalSignals],
    iptvSignals: [],
    sources: [...m.sources],
  }));

  const usedScoreIds = new Set<string>();

  // 将 365Scores 的实时比分、状态与阶段融合进对应的 90zhibo 赛程卡片
  for (const zm of merged) {
    let bestScore = 0;
    let bestMatch: SportsMatch | null = null;
    for (const sm of scoreMatches) {
      if (sm.sport !== zm.sport) continue;
      const sim = computeMatchSimilarity(zm, sm);
      if (sim > bestScore) {
        bestScore = sim;
        bestMatch = sm;
      }
    }
    if (bestMatch && bestScore >= 0.45) {
      usedScoreIds.add(bestMatch.id);
      zm.score = bestMatch.score;
      zm.status = bestMatch.status;
      if (bestMatch.stage) zm.stage = bestMatch.stage;
      if (!zm.sources.includes('365scores')) zm.sources.push('365scores');
    }
  }

  // 未被 90zhibo 覆盖但正在进行/即将开赛的 365Scores 赛事也一并展示（保障无中继/被拦时仍有完整实时比分赛程）
  const extraLimit = merged.length > 0 ? 40 : 120;
  const extras = scoreMatches
    .filter(sm => !usedScoreIds.has(sm.id))
    .sort((a, b) => {
      const rank = { live: 0, upcoming: 1, ended: 2 };
      return rank[a.status] - rank[b.status] || a.startTs - b.startTs;
    })
    .slice(0, extraLimit)
    .map(sm => ({
      ...sm,
      externalSignals: [],
      iptvSignals: [],
      sources: [...sm.sources],
    }));

  const combined = [...merged, ...extras];
  for (const item of combined) {
    item.iptvSignals = matchIptvChannelsForEvent(item, channels);
  }

  const statusOrder = { live: 0, upcoming: 1, ended: 2 };
  combined.sort(
    (a, b) =>
      statusOrder[a.status] - statusOrder[b.status] ||
      (b.externalSignals.length > 0 ? 1 : 0) - (a.externalSignals.length > 0 ? 1 : 0) ||
      a.startTs - b.startTs,
  );

  for (const m of combined) {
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

  const [zhiboRes, scoresRes, iptvRes] = await Promise.all([
    config.enableZhibo90
      ? getZhibo90Schedule(sport, config, forceRefresh)
      : Promise.resolve<{
          matches: SportsMatch[];
          via: 'relay' | 'direct';
          blocked: boolean;
          error?: string;
        }>({ matches: [], via: 'direct', blocked: false }),
    config.enable365Scores
      ? get365ScoresMatches(sport, forceRefresh)
      : Promise.resolve<{ matches: SportsMatch[]; ok: boolean; error?: string }>({
          matches: [],
          ok: true,
        }),
    iptvService
      .getChannels({ httpsOnly: false })
      .then(r => r.channels)
      .catch(() => [] as IptvChannel[]),
  ]);

  const matches = mergeSchedules(zhiboRes.matches, scoresRes.matches, iptvRes);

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
      relayUrl: config.relayUrl,
      hasRelay: Boolean(config.relayUrl),
      enableZhibo90: config.enableZhibo90,
      enable365Scores: config.enable365Scores,
    },
  };
  responseCache.set(sport, { at: Date.now(), resp });
  return resp;
}

/** 接收浏览器侧（直连扩展或浏览器 CORS Worker）拉取的 90zhibo HTML，走服务端统一中英文融合与 IPTV 匹配 */
export async function ingestClientZhibo90Html(
  sport: SportCategory,
  html: string,
  via: 'extension' | 'relay' = 'extension',
  writeSharedCache = true,
): Promise<SportsScheduleResponse> {
  const config = getSportsConfig();
  const zhiboMatches = seedZhibo90ScheduleFromClientHtml(sport, html, config, writeSharedCache);
  const [scoresRes, iptvRes] = await Promise.all([
    config.enable365Scores
      ? get365ScoresMatches(sport, false)
      : Promise.resolve<{ matches: SportsMatch[]; ok: boolean; error?: string }>({
          matches: [],
          ok: true,
        }),
    iptvService
      .getChannels({ httpsOnly: false })
      .then(r => r.channels)
      .catch(() => [] as IptvChannel[]),
  ]);
  const matches = mergeSchedules(zhiboMatches, scoresRes.matches, iptvRes);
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
      relayUrl: config.relayUrl,
      hasRelay: Boolean(config.relayUrl),
      enableZhibo90: config.enableZhibo90,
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

export async function resolveSportsExternalLink(rawId: string) {
  return resolveZhibo90Signal(rawId, getSportsConfig());
}
