import {
  localizeCompetitorName,
  localizeLeagueName,
  localizeStatusText,
} from './aliases.js';
import type { SportCategory, SportsMatch, SportsScoreDetail, SportsScorePeriod } from './types.js';

const SCORES_365_BASE = 'https://webws.365scores.com/web/games/allscores/';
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

function formatShanghaiDateParts(d: Date): {
  iso: string;
  ddmmyyyy: string;
  label: string;
  hhmm: string;
} {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'long',
    hour12: false,
  }).formatToParts(d);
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

interface Raw365Game {
  id?: number;
  sportId?: number;
  competitionDisplayName?: string;
  roundName?: string;
  startTime?: string;
  statusGroup?: number;
  statusText?: string;
  shortStatusText?: string;
  gameTimeDisplay?: string;
  homeCompetitor?: { name?: string; score?: number };
  awayCompetitor?: { name?: string; score?: number };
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
    const label = (st.shortName || st.name || '').trim();
    if (!label) continue;
    if (/^(sets|total|full|score)$/i.test(label)) continue;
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
    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 3600_000);
    const tomorrow = new Date(now.getTime() + 24 * 3600_000);
    const startStr = formatShanghaiDateParts(yesterday).ddmmyyyy;
    const endStr = formatShanghaiDateParts(tomorrow).ddmmyyyy;

    const url =
      `${SCORES_365_BASE}?appTypeId=5&langId=1&timezoneName=Asia/Shanghai` +
      `&startDate=${encodeURIComponent(startStr)}&endDate=${encodeURIComponent(endStr)}&sports=${sportId}`;

    const res = await fetch(url, {
      headers: {
        'user-agent': UA,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`365Scores HTTP ${res.status}`);
    }
    const json = (await res.json()) as { games?: Raw365Game[] };
    const games = Array.isArray(json.games) ? json.games : [];

    const matches: SportsMatch[] = [];
    for (const g of games) {
      const homeRaw = (g.homeCompetitor?.name || '').trim();
      const awayRaw = (g.awayCompetitor?.name || '').trim();
      if (!homeRaw || !awayRaw) continue;
      const home = localizeCompetitorName(homeRaw);
      const away = localizeCompetitorName(awayRaw);
      const startDate = g.startTime ? new Date(g.startTime) : now;
      const startTs = Number.isFinite(startDate.getTime()) ? startDate.getTime() : now.getTime();
      const dp = formatShanghaiDateParts(new Date(startTs));
      const status = mapStatusGroup(g.statusGroup, g.statusText || '');
      const score = buildScoreDetail(sport, g, status);
      const leagueRaw = (g.competitionDisplayName || '').trim() || sport.toUpperCase();
      const league = localizeLeagueName(leagueRaw);
      const roundClean =
        g.roundName && !/^round$/i.test(g.roundName.trim())
          ? localizeLeagueName(g.roundName)
          : '';
      const stage = [roundClean, score?.statusText].filter(Boolean).join(' · ') || undefined;

      matches.push({
        id: `365_${sport}_${g.id || `${dp.iso}_${homeRaw}_${awayRaw}`}`,
        sport,
        date: dp.iso,
        dateLabel: dp.label,
        time: dp.hhmm,
        startTs,
        league,
        title: `${home} vs ${away}`,
        home,
        away,
        status,
        stage,
        score,
        externalSignals: [],
        iptvSignals: [],
        sources: ['365scores'],
      });
    }

    const hasLive = matches.some(m => m.status === 'live');
    cache.set(sport, { at: Date.now(), hasLive, matches });
    return matches;
  })().finally(() => {
    inflight.delete(sport);
  });

  inflight.set(sport, task);
  return task;
}

export async function get365ScoresMatches(
  sport: SportCategory,
  forceRefresh = false,
): Promise<{ matches: SportsMatch[]; ok: boolean; error?: string }> {
  const targets: Array<Exclude<SportCategory, 'all'>> =
    sport === 'all'
      ? ['tennis', 'basketball', 'football']
      : SPORT_ID_MAP[sport]
        ? [sport]
        : [];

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
