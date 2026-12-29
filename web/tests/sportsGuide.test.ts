import assert from 'node:assert/strict';
import test from 'node:test';
import type { SportsMatch } from '../src/lib/sportsApi';
import {
  combineSchedule, guideDates, selectMatches, defaultFilters, tennisFinalNotices, leaguePriority, sortSchedule,
} from '../src/lib/sportsGuide';

const days = guideDates(Date.parse('2026-12-28T16:00:00Z'));
function match(id: string, patch: Partial<SportsMatch> = {}): SportsMatch {
  const date = patch.date || days[0].iso;
  return {
    id, date, dateLabel: date, sport: 'basketball', time: '10:00',
    startTs: Date.parse(`${date}T10:00:00+08:00`),
    league: 'NBA', title: '太阳 vs 勇士', home: '太阳', away: '勇士',
    externalSignals: [], sources: ['365scores'], status: 'upcoming', ...patch,
  };
}
const live = match('sun', {
  status: 'live', isHot: true, sources: ['jrskan'],
  externalSignals: [{ provider: 'jrskan', rawId: '123', label: '高清', fallbackUrl: '', id: 's' }],
});
const games = [live, match('n', { league: 'NCAA', home: '华盛顿大学', title: '大学篮球' }),
  match('past', { status: 'ended', externalSignals: live.externalSignals }),
  match('f', { date: days[13].iso, league: 'CBA' })];

test('北京时间跨年日历包含今天和未来 13 天', () => {
  assert.equal(days.length, 14);
  assert.equal(days[0].iso, '2026-12-29');
  assert.equal(days[13].iso, '2027-01-11');
  assert.equal(days[13].day, '周一');
  assert.equal(guideDates(Date.parse('2026-12-28T15:59:59Z'))[0].iso, '2026-12-28');
});

test('足球五大联赛仅按准确名称前置，手动置顶和其他项目的顺序仍然保留', () => {
  const leagues = ['英冠', '法甲', '西乙', '德甲', '意甲', '西甲', '英超', '澳超', '英超女足', '约旦超'];
  leagues.sort((a, b) => leaguePriority(a, 'all', ['澳超']) - leaguePriority(b, 'all', ['澳超']));
  assert.deepEqual(leagues, ['澳超', '英超', '西甲', '意甲', '德甲', '法甲', '英冠', '西乙', '英超女足', '约旦超']);
  assert.equal(leaguePriority('德甲', 'basketball', []), leaguePriority('其他', 'basketball', []));
});

test('14 天足球预览先按日期再按联赛优先级，单日按时间，分组保留同联赛开赛顺序', () => {
  const football = (league: string, startTs: number, date = days[0].iso) =>
    match(String(startTs), { sport: 'football', league, startTs, date });
  const items = [
    football('英超', 5), football('英冠', 1), football('西甲', 2),
    football('英超', 3), football('澳超', 4), football('澳超', 6, days[1].iso),
  ];
  const order = (allDates: boolean, grouped: boolean) =>
    sortSchedule(items, allDates, grouped, ['澳超']).map(m => m.startTs);
  assert.deepEqual(order(true, false), [4, 3, 5, 2, 1, 6]);
  assert.deepEqual(order(false, true), [4, 3, 5, 2, 1, 6]);
  assert.deepEqual(order(false, false), [1, 2, 3, 4, 5, 6]);
  const basket = [match('nba', { startTs: 3 }), match('cba', { startTs: 1, league: 'CBA' })];
  assert.deepEqual(sortSchedule(basket, true, false, ['NBA']).map(m => m.id), ['cba', 'nba']);
  const ended = items.map(m => ({ ...m, status: 'ended' as const }));
  assert.deepEqual(sortSchedule(ended, true, false, ['澳超']).map(m => m.startTs), [1, 2, 3, 4, 5, 6]);
});

test('联赛多选、直播源与状态交叉筛选，计数分别排除当前维度', () => {
  const res = selectMatches(games, days[0].iso, 'all', { ...defaultFilters, leagues: ['NBA', 'NCAA'] }, []);
  assert.deepEqual(res.matches.map(m => m.id), ['sun', 'n', 'past']);
  assert.deepEqual(res.statusCounts, { all: 3, live: 1, upcoming: 1, ended: 1 });
  assert.equal(res.dayCounts.get(days[13].iso), undefined);
  const direct = selectMatches(games, 'all', 'live', { ...defaultFilters, direct: true }, []);
  assert.deepEqual(direct.matches, [live]);
  assert.equal(direct.statusCounts.ended, 0);
  const faves = selectMatches(games, 'all', 'all', { ...defaultFilters, favorites: true, query: '华盛顿' }, ['n']);
  assert.deepEqual(faves.matches.map(m => m.id), ['n']);
  assert.deepEqual(selectMatches(games, 'all', 'all', { ...defaultFilters, playable: true }, []).matches, [live]);
  assert.deepEqual(selectMatches(games, 'all', 'all', { ...defaultFilters, hot: true }, []).matches, [live]);
});

test('跨日直播保留在今日，丢弃范围外的比赛，同一对阵隔天仍可见', () => {
  const fixture = match('jrs', { date: days[3].iso, externalSignals: live.externalSignals });
  const merged = combineSchedule([
    match('night', { date: '2026-12-28', status: 'live' }),
    match('old', { date: '2026-12-28', status: 'ended' }),
    fixture,
  ], [
    match('same', { date: days[3].iso, home: '勇士', away: '太阳', homeLogo: 'gsw.png', awayLogo: 'phx.png' }),
    match('other', { date: days[3].iso, home: '湖人', title: '湖人 vs 勇士' }),
    match('next', { date: days[4].iso }),
    match('too-far', { date: '2027-01-12' }),
  ], 'basketball', days);
  assert.deepEqual(merged.map(m => m.id), ['night', 'jrs', 'other', 'next']);
  assert.equal(merged[0].date, days[0].iso);
  assert.equal(merged[1].externalSignals[0].provider, 'jrskan');
  assert.equal(merged[1].homeLogo, 'phx.png');
  assert.equal(merged[1].awayLogo, 'gsw.png');
});

test('网球半决赛关联同赛事的决赛，单日可跳转，缺少排期时不推测选手或时间', () => {
  const tennis = { sport: 'tennis', league: '利雅得六王赛' } as const;
  const semi = match('semi', { ...tennis, status: 'ended', stage: '半决赛 · 已结束' });
  const bronze = match('bronze', { ...tennis, date: days[2].iso, stage: '季军赛' });
  const final = match('final', { ...tennis, date: days[2].iso, stage: '决赛' });
  const unrelated = match('other', { ...tennis, league: '另一赛事', stage: '决赛' });
  const all = [semi, bronze, final, unrelated];
  assert.deepEqual(tennisFinalNotices([semi], all), [{ league: tennis.league, final }]);
  assert.deepEqual(tennisFinalNotices(all, all), []);
  assert.deepEqual(tennisFinalNotices([semi], [semi, bronze, unrelated]), [{ league: tennis.league, final: undefined }]);
  const stream = { ...final, id: 'stream', stage: undefined, externalSignals: live.externalSignals };
  const merged = combineSchedule([stream], [{ ...final, homeLogo: 'first.png', awayLogo: 'second.png' }], 'tennis', days);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'stream');
  assert.equal(merged[0].stage, '决赛');
  assert.equal(merged[0].homeLogo, 'first.png');
  assert.equal(merged[0].awayLogo, 'second.png');
});
