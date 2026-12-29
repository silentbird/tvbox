import {
  localizeCompetitorName,
  localizeLeagueName,
  localizeStatusText,
} from './aliases.js';
import { competitionNames } from './competitionNames.js';
import { basketballName } from './basketballNames.js';
import { footballName } from './footballNames.js';
import { competitorImage, tennisFlag } from './clubBadges.js';
import localizedTeams from './competitors.zh-CN.json' with { type: 'json' };
import type { SportCategory, SportsMatch, SportsScoreDetail, SportsScorePeriod } from './types.js';

const SCORES_365_BASE = 'https://webws.365scores.com/web/games/allscores/';
const clubNames: Record<number, string> = localizedTeams;
const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const SPORT_ID_MAP: Partial<Record<Exclude<SportCategory, 'all'>, number>> = {
  football: 1,
  basketball: 2,
  tennis: 3,
};

interface CacheBucket {
  at: number;
  hasLive: boolean;
  matches: SportsMatch[];
}

const cache = new Map<string, CacheBucket>();
const inflight = new Map<string, Promise<SportsMatch[]>>();
const STALE_SERVE_MAX_MS = 10 * 60_000; // 10 分钟内旧数据秒返 + 后台静默刷新

const DAY_MS = 86_400_000;
const GAMES_LIMIT = 850;
const shanghaiFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  weekday: 'long',
  hour12: false,
});

function formatShanghaiDateParts(d: Date): {
  iso: string;
  ddmmyyyy: string;
  label: string;
  hhmm: string;
} {
  const parts = shanghaiFormatter.formatToParts(d);
  const get = (type: string) => parts.find(p => p.type === type)?.value || '';
  const yyyy = get('year');
  const mm = get('month');
  const dd = get('day');
  const hh = get('hour') === '24' ? '00' : get('hour');
  const mi = get('minute');
  const wd = get('weekday');
  return {
    iso: `${yyyy}-${mm}-${dd}`,
    ddmmyyyy: `${dd}/${mm}/${yyyy}`,
    label: `${yyyy}年${Number(mm)}月${Number(dd)}日 ${wd}`,
    hhmm: `${hh}:${mi}`,
  };
}

function cleanNum(val: unknown): string {
  if (typeof val !== 'number' || !Number.isFinite(val) || val < 0) return '-';
  return Number.isInteger(val) ? String(val) : String(Math.round(val));
}

function mapStatusGroup(group: unknown, statusText: string): 'live' | 'upcoming' | 'ended' {
  const n = Number(group);
  if (n === 3) return 'live';
  if (n === 4) return 'ended';
  if (n === 2) return 'upcoming';
  const s = statusText.toLowerCase();
  if (s.includes('end') || s.includes('final') || s.includes('after') || s.includes('walkover')) {
    return 'ended';
  }
  if (s.includes('sched') || s.includes('postp') || s.includes('canc')) {
    return 'upcoming';
  }
  return 'live';
}

interface Raw365Stage {
  name?: string;
  shortName?: string;
  homeCompetitorScore?: number;
  awayCompetitorScore?: number;
}

interface RawCompetitor {
  id?: number;
  name?: string;
  nameForURL?: string;
  score?: number;
  symbolicName?: string;
  color?: string;
}

interface Raw365Game {
  id?: number;
  sportId?: number;
  competitionId?: number;
  competitionDisplayName?: string;
  stageName?: string;
  roundName?: string;
  startTime?: string;
  statusGroup?: number;
  statusText?: string;
  shortStatusText?: string;
  gameTimeDisplay?: string;
  homeCompetitor?: RawCompetitor;
  awayCompetitor?: RawCompetitor;
  stages?: Raw365Stage[];
}

function buildScoreDetail(
  sport: Exclude<SportCategory, 'all'>,
  game: Raw365Game,
  status: 'live' | 'upcoming' | 'ended',
): SportsScoreDetail | undefined {
  if (status === 'upcoming') return undefined;
  const h = cleanNum(game.homeCompetitor?.score);
  const a = cleanNum(game.awayCompetitor?.score);
  if (h === '-' && a === '-') return undefined;

  const periods: SportsScorePeriod[] = [];
  const rawStages = Array.isArray(game.stages) ? game.stages : [];
  for (const st of rawStages) {
    let label = (st.shortName || st.name || '').trim();
    if (!label) continue;
    if (/^(sets|total|full|score|盘|总分|当前比分|比分)$/i.test(label)) continue;
    if (sport === 'tennis' && /^\d+$/.test(label)) label = 'S' + label;
    const hs = cleanNum(st.homeCompetitorScore);
    const as = cleanNum(st.awayCompetitorScore);
    if (hs === '-' && as === '-') continue;
    periods.push({ label, home: hs, away: as });
  }

  let summary = '';
  if (sport === 'tennis') {
    const sets = periods.filter(p => !/^game$/i.test(p.label));
    const curGame = periods.find(p => /^game$/i.test(p.label));
    const parts = sets.map(p => `${p.label} ${p.home}-${p.away}`);
    if (curGame && status === 'live') {
      parts.push(`本局 ${curGame.home}-${curGame.away}`);
    }
    summary = parts.join(' · ');
  } else {
    summary = periods.slice(0, 4).map(p => `${p.label} ${p.home}-${p.away}`).join(' | ');
  }

  const timeDisp = (game.gameTimeDisplay || '').trim();
  const baseStatus = localizeStatusText(game.shortStatusText || game.statusText || '');
  const statusText = [baseStatus, timeDisp]
    .filter(Boolean)
    .join(' ')
    .trim();

  return {
    homeScore: h,
    awayScore: a,
    summary,
    periods,
    statusText: statusText || (status === 'ended' ? '已结束' : '进行中'),
    source: '365scores',
    externalId: game.id ? String(game.id) : undefined,
  };
}

async function requestGames(
  sportId: number,
  start: number,
  end: number,
  signal: AbortSignal,
): Promise<Raw365Game[]> {
  const startStr = formatShanghaiDateParts(new Date(start)).ddmmyyyy;
  const endStr = formatShanghaiDateParts(new Date(end)).ddmmyyyy;
  const url =
    `${SCORES_365_BASE}?appTypeId=5&langId=141&timezoneName=Asia/Shanghai` +
    `&startDate=${encodeURIComponent(startStr)}&endDate=${encodeURIComponent(endStr)}&sports=${sportId}`;

  const res = await fetch(url, {
    headers: {
      'user-agent': UA,
      accept: 'application/json',
    },
    signal,
  });
  if (!res.ok) {
    throw new Error(`365Scores HTTP ${res.status}`);
  }
  const json = (await res.json()) as { games?: Raw365Game[]; competitions?: unknown[] };
  // 365Scores 对尚未排期的日期返回空赛事列表并省略 games。
  if (json.games === undefined && json.competitions?.length === 0) return [];
  if (!Array.isArray(json.games)) throw new Error('365Scores 赛程格式异常');
  return json.games;
}

function displayTeam(sport: SportsMatch['sport'], team: RawCompetitor) {
  // 中文接口仍有未翻译的队名；用原文别名统一简称，避免「金州勇士」和「勇士」重复。
  const name = team.name?.trim() || '';
  const alias = team.nameForURL?.replaceAll('-', ' ') || name;
  const lookup = sport === 'basketball' ? basketballName : sport === 'football' ? footballName : undefined;
  const translated = lookup?.(name) || lookup?.(alias) || localizeCompetitorName(alias, true);
  if (/[\u4e00-\u9fa5]/.test(translated)) return translated;
  if (sport !== 'tennis' && team.id && clubNames[team.id] && !/[\u4e00-\u9fa5]/.test(name)) return clubNames[team.id];
  return localizeCompetitorName(name, sport !== 'tennis');
}

function parseGames(sport: Exclude<SportCategory, 'all'>, games: Raw365Game[]): SportsMatch[] {
  const matches: SportsMatch[] = [];
  for (const g of games) {
    if (!g.homeCompetitor?.name?.trim() || !g.awayCompetitor?.name?.trim()) continue;
    const home = displayTeam(sport, g.homeCompetitor);
    const away = displayTeam(sport, g.awayCompetitor);
    const startTs = Date.parse(g.startTime || '');
    if (!Number.isFinite(startTs)) continue;
    const dp = formatShanghaiDateParts(new Date(startTs));
    const status = mapStatusGroup(g.statusGroup, g.statusText || '');
    const score = buildScoreDetail(sport, g, status);
    const leagueRaw = (g.competitionDisplayName || '').trim() || sport.toUpperCase();
    const displayName = localizeLeagueName(leagueRaw);
    // 网球淘汰赛常把轮次写在赛事名末尾，roundName 却只有 "Round"。
    const suffix = sport === 'tennis'
      ? /^(.+) · (决赛|半决赛|季军赛|1\/4决赛|16强赛|32强赛|64强赛)$/.exec(displayName)
      : null;
    const league = competitionNames[g.competitionId ?? 0] || suffix?.[1] || displayName;
    const roundClean =
      g.roundName && !/^round$/i.test(g.roundName.trim())
        ? localizeLeagueName(g.roundName)
        : '';
    const round = suffix?.[2] || roundClean || (g.stageName ? localizeLeagueName(g.stageName) : '');
    const stage = [round, score?.statusText].filter(Boolean).join(' · ') || undefined;

    matches.push({
      id: `365_${sport}_${g.id || `${dp.iso}_${g.homeCompetitor.name}_${g.awayCompetitor.name}`}`,
      sport,
      date: dp.iso,
      dateLabel: dp.label,
      time: dp.hhmm,
      startTs,
      league,
      title: `${home} vs ${away}`,
      home,
      away,
      homeLogo: (sport === 'tennis' && tennisFlag(home)) || competitorImage(g.homeCompetitor.id),
      awayLogo: (sport === 'tennis' && tennisFlag(away)) || competitorImage(g.awayCompetitor.id),
      homeCode: g.homeCompetitor?.symbolicName,
      awayCode: g.awayCompetitor?.symbolicName,
      homeColor: g.homeCompetitor?.color,
      awayColor: g.awayCompetitor?.color,
      status,
      stage,
      score,
      externalSignals: [],
      sources: ['365scores'],
    });
  }

  return matches;
}

async function fetch365SportGames(
  sport: Exclude<SportCategory, 'all'>,
  forceRefresh = false,
): Promise<SportsMatch[]> {
  const sportId = SPORT_ID_MAP[sport];
  if (!sportId) return [];

  const cached = cache.get(sport);
  const ttl = cached?.hasLive ? 20_000 : 120_000;
  const age = cached ? Date.now() - cached.at : Infinity;
  if (!forceRefresh && cached && age < ttl) {
    return cached.matches;
  }
  // SWR：缓存略过期但在 10 分钟内，先 0ms 返回旧数据，后台异步刷新最新比分
  if (!forceRefresh && cached && age < STALE_SERVE_MAX_MS) {
    if (!inflight.has(sport)) {
      void fetch365SportGames(sport, true).catch(() => {});
    }
    return cached.matches;
  }

  const running = inflight.get(sport);
  if (running) return running;

  const task = (async () => {
    const now = Date.now();
    const today = formatShanghaiDateParts(new Date(now)).iso;
    const signal = AbortSignal.timeout(10_000);
    const games = await requestGames(sportId, now - DAY_MS, now + DAY_MS, signal);
    const byId = new Map<string, SportsMatch>();
    const add = (rows: Raw365Game[]) => {
      for (const m of parseGames(sport, rows)) {
        if (m.date >= today || m.status === 'live') byId.set(m.id, m);
      }
    };
    add(games);
    if (games.length >= GAMES_LIMIT) {
      const days = await Promise.allSettled([now, now + DAY_MS].map(ts => requestGames(sportId, ts, ts, signal)));
      for (const result of days) if (result.status === 'fulfilled') add(result.value);
    }
    const matches = [...byId.values()];
    const hasLive = matches.some(m => m.status === 'live');
    cache.set(sport, { at: Date.now(), hasLive, matches });
    return matches;
  })().finally(() => {
    inflight.delete(sport);
  });

  inflight.set(sport, task);
  return task;
}

function scoresTargets(sport: SportCategory): Exclude<SportCategory, 'all'>[] {
  if (sport === 'all') return ['tennis', 'basketball', 'football'];
  return SPORT_ID_MAP[sport] ? [sport] : [];
}

export async function get365ScoresMatches(
  sport: SportCategory,
  forceRefresh = false,
): Promise<{ matches: SportsMatch[]; ok: boolean; error?: string }> {
  const targets = scoresTargets(sport);
  if (targets.length === 0) {
    return { matches: [], ok: true };
  }

  const settled = await Promise.allSettled(
    targets.map(sp => fetch365SportGames(sp, forceRefresh)),
  );
  const all: SportsMatch[] = [];
  const errors: string[] = [];
  for (const r of settled) {
    if (r.status === 'fulfilled') all.push(...r.value);
    else errors.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
  }

  return {
    matches: all,
    ok: errors.length < targets.length,
    error: errors.length ? errors.join('; ') : undefined,
  };
}

interface UpcomingResult {
  matches: SportsMatch[];
  partial: boolean;
}

// 各三天区间独立超时，避免慢请求耗尽后续日期的时间。
async function loadUpcoming(sport: Exclude<SportCategory, 'all'>, now: number, offset: number): Promise<UpcomingResult> {
  const matches = new Map<string, SportsMatch>();
  const signal = AbortSignal.timeout(12_000);
  let partial = false;
  async function collect(first: number, last: number): Promise<void> {
    const start = now + first * DAY_MS;
    const end = now + last * DAY_MS;
    try {
      const games = await requestGames(SPORT_ID_MAP[sport]!, start, end, signal);
      if (games.length >= GAMES_LIMIT) {
        if (first < last) {
          for (let i = first; i <= last; i++) await collect(i, i);
          return;
        }
        partial = true;
      }
      const from = formatShanghaiDateParts(new Date(start)).iso;
      const to = formatShanghaiDateParts(new Date(end)).iso;
      for (const m of parseGames(sport, games)) {
        // 上游也会返回取消或延期的比赛（statusGroup=4），不能显示为未来已完赛。
        if (m.status === 'upcoming' && m.date >= from && m.date <= to) matches.set(m.id, m);
      }
    } catch {
      partial = true;
    }
  }
  await collect(offset, offset + 2);
  return { matches: [...matches.values()], partial };
}

const upcomingCache = new Map<string, { day: string; expires: number; task: Promise<UpcomingResult> }>();

export async function get365UpcomingMatches(sport: SportCategory): Promise<UpcomingResult> {
  const now = Date.now();
  const day = formatShanghaiDateParts(new Date(now)).iso;
  function segment(target: Exclude<SportCategory, 'all'>, offset: number) {
    const key = `${target}:${offset}`;
    const hit = upcomingCache.get(key);
    if (hit && hit.day === day && hit.expires > now) return hit.task;
    const entry = { day, expires: now + (target === 'tennis' ? 2 : 30) * 60_000, task: loadUpcoming(target, now, offset) };
    upcomingCache.set(key, entry);
    void entry.task.then(result => {
      if (result.partial && upcomingCache.get(key) === entry) upcomingCache.delete(key);
    });
    return entry.task;
  }
  // 每个运动最多两个并行请求，失败后重试只补缺失的区间。
  const lanes = scoresTargets(sport).flatMap(target =>
    [2, 8].map(async offset => [await segment(target, offset), await segment(target, offset + 3)]),
  );
  const results = (await Promise.all(lanes)).flat();
  const matches = new Map<string, SportsMatch>();
  for (const result of results) for (const match of result.matches) matches.set(match.id, match);
  return {
    matches: [...matches.values()].sort((a, b) => a.startTs - b.startTs),
    partial: results.some(r => r.partial),
  };
}

const scoreDetails = new Map<string, { expires: number; task: Promise<SportsScoreDetail | null> }>();

async function loadScoreDetail(gameId: string, sport: SportsMatch['sport']): Promise<SportsScoreDetail | null> {
  const url = `https://webws.365scores.com/web/game/?appTypeId=5&langId=1&timezoneName=Asia/Shanghai&gameId=${gameId}`;
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json' },
    signal: AbortSignal.timeout(6_000),
  });
  if (!res.ok) return null;
  const { game } = await res.json() as { game?: Raw365Game };
  if (!game || String(game.id) !== gameId) return null;
  const status = mapStatusGroup(game.statusGroup, game.statusText || '');
  return buildScoreDetail(sport, game, status) ?? null;
}

export async function get365ScoreDetail(gameId: string): Promise<SportsScoreDetail | null> {
  if (!/^\d+$/.test(gameId)) return null;
  const now = Date.now();
  for (const bucket of cache.values()) {
    if (now - bucket.at >= STALE_SERVE_MAX_MS) continue;
    const match = bucket.matches.find(m => m.score?.externalId === gameId);
    if (!match) continue;
    if (match.status === 'ended' && match.score?.periods.length) return match.score;
    for (const [id, entry] of scoreDetails) if (entry.expires <= now) scoreDetails.delete(id);
    const hit = scoreDetails.get(gameId);
    if (hit) return hit.task;
    const task = loadScoreDetail(gameId, match.sport).catch(() => null);
    const expires = now + (match.status === 'ended' ? STALE_SERVE_MAX_MS : 4_500);
    scoreDetails.set(gameId, { expires, task });
    return task;
  }
  return null;
}
