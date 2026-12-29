import { localizeCompetitorName, supplementBadges } from '../../server/services/sports/aliases';
import type { SportCategory, SportsMatch } from './sportsApi';

const DAY = 86_400_000;
const majorLeagues = ['英超', '西甲', '意甲', '德甲', '法甲'];
const compareLeagues = new Intl.Collator('zh-CN').compare;

export function leaguePriority(name: string, sport: SportCategory, pins: string[]) {
  if (pins.includes(name || '其他')) return -1;
  const rank = sport === 'football' || sport === 'all' ? majorLeagues.indexOf(name) : -1;
  return rank < 0 ? majorLeagues.length : rank;
}

export function sortSchedule(matches: SportsMatch[], allDates: boolean, grouped: boolean, pins: string[]) {
  // 多日视图每天只预览前几场，单日时间表仍严格按开赛时间排列。
  const prioritize = grouped || (allDates && matches.some(m => m.sport === 'football' && m.status === 'upcoming'));
  return [...matches].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    if (prioritize) {
      const diff = leaguePriority(a.league, a.sport, pins) - leaguePriority(b.league, b.sport, pins);
      if (diff) return diff;
      if (grouped && a.league !== b.league) return compareLeagues(a.league, b.league);
    }
    return a.startTs - b.startTs;
  });
}

export function guideDates(now: number) {
  return Array.from({ length: 14 }, (_, i) => {
    const date = new Date(now + 8 * 3600_000 + i * DAY);
    const iso = date.toISOString().slice(0, 10);
    const day = ['今天', '明天'][i] || '周' + '日一二三四五六'[date.getUTCDay()];
    return { iso, day, label: `${day} ${iso.slice(5).replace('-', '.')}` };
  });
}

function fixtureKey(m: SportsMatch) {
  const teams = [m.home, m.away].map(s => localizeCompetitorName(s, m.sport !== 'tennis').trim().toLowerCase()).sort();
  return [m.sport, m.date, ...teams].join('|');
}

export function combineSchedule(
  current: SportsMatch[], future: SportsMatch[], sport: SportCategory, days: ReturnType<typeof guideDates>,
) {
  const today = days[0].iso;
  const yesterday = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10);
  const matches: SportsMatch[] = [];
  const ids = new Set<string>();
  const fixtures = new Map<string, number[]>();
  for (const list of [current, future]) {
    for (const m of list) {
      if (sport !== 'all' && m.sport !== sport || ids.has(m.id)) continue;
      const overnight = m.date === yesterday && m.status === 'live';
      if (!overnight && (m.date < today || m.date > days[13].iso)) continue;
      // 优先保留带线路的原始比赛，跨源对阵可能交换主客顺序。
      if (m.date >= days[2].iso && m.home && m.away) {
        const key = fixtureKey(m);
        const indices = fixtures.get(key) || [];
        if (list === current) fixtures.set(key, [...indices, matches.length]);
        else {
          const index = indices.find(i => Math.abs(matches[i].startTs - m.startTs) <= 3 * 3600_000);
          if (index !== undefined) {
            const existing = { ...matches[index] };
            supplementBadges(existing, m);
            if (m.sport === 'tennis' && m.stage) {
              existing.league = m.league;
              existing.stage = m.stage;
            }
            if (existing.league === '足球' || existing.league === '篮球') existing.league = m.league;
            matches[index] = existing;
            continue;
          }
        }
      }
      ids.add(m.id);
      matches.push(overnight ? { ...m, date: today } : m);
    }
  }
  return matches;
}

export function tennisRound(match: SportsMatch) {
  if (match.sport !== 'tennis') return;
  return /^(决赛|半决赛|季军赛|1\/4决赛|16强赛|32强赛|64强赛|小组赛|资格赛)(?: · |$)/.exec(match.stage || '')?.[1];
}

export function tennisFinalNotices(visible: SportsMatch[], games: SportsMatch[]) {
  const leagues = new Set(visible
    .filter(m => m.status === 'ended' && tennisRound(m) === '半决赛')
    .map(m => m.league));
  return [...leagues].flatMap(league => {
    const final = games.find(m => m.league === league && tennisRound(m) === '决赛');
    if (final && (final.status === 'ended' || visible.includes(final))) return [];
    return [{ league, final }];
  });
}

export type GuideStatus = SportsMatch['status'] | 'all';
export interface GuideFilters {
  query: string;
  leagues: string[];
  playable: boolean;
  direct: boolean;
  hot: boolean;
  favorites: boolean;
}

export const defaultFilters: GuideFilters = {
  query: '', leagues: [], playable: false, direct: false, hot: false, favorites: false,
};

export function selectMatches(
  games: SportsMatch[], date: string, status: GuideStatus, filters: GuideFilters, favorites: string[],
) {
  const matches: SportsMatch[] = [];
  const dayCounts = new Map<string, number>();
  const statusCounts = { all: 0, live: 0, upcoming: 0, ended: 0 };
  const leagues = new Map<string, { count: number; live: boolean }>();
  const q = filters.query.trim().toLowerCase();
  for (const m of games) {
    const onDay = date === 'all' || date === m.date;
    const inStatus = status === 'all' || m.status === status;
    const name = m.league || '其他';
    if (onDay && !leagues.has(name)) leagues.set(name, { count: 0, live: false });
    if (filters.hot && !m.isHot || filters.favorites && !favorites.includes(m.id)) continue;
    if ((filters.playable || filters.direct) && (m.status === 'ended' || !m.externalSignals.length)) continue;
    if (filters.direct && !m.externalSignals.some(s => s.provider === 'jrskan')) continue;
    if (q && !`${m.title} ${name} ${m.home} ${m.away} ${m.stage || ''}`.toLowerCase().includes(q)) continue;
    const league = leagues.get(name);
    if (onDay && inStatus && league) {
      league.count++;
      if (m.status === 'live') league.live = true;
    }
    if (filters.leagues.length && !filters.leagues.includes(name)) continue;
    dayCounts.set(m.date, (dayCounts.get(m.date) || 0) + 1);
    if (!onDay) continue;
    statusCounts.all++;
    statusCounts[m.status]++;
    if (inStatus) matches.push(m);
  }
  return { matches, dayCounts, statusCounts, leagues };
}
