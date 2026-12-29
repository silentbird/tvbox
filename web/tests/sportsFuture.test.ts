import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import type { SportsMatch } from '../server/services/sports/types.js';
import { mergeSportsSchedules } from '../server/services/sports/index.js';
import { get365ScoreDetail, get365UpcomingMatches, get365ScoresMatches } from '../server/services/sports/scores365.js';

const baseTime = Date.parse('2026-12-28T16:01:00Z'); // 北京时间 12 月 29 日
const day = 86_400_000;

function game(id: number, offset: number, statusGroup = 2) {
  return {
    id,
    startTime: new Date(baseTime + offset * day).toISOString(),
    homeCompetitor: { name: 'Phoenix Suns' },
    awayCompetitor: { name: 'Golden State Warriors' },
    competitionDisplayName: 'NBA',
    statusGroup,
  };
}

function dayOffset(url: URL, key: string) {
  const [dd, mm, yyyy] = url.searchParams.get(key)!.split('/');
  return Math.round((Date.parse(`${yyyy}-${mm}-${dd}T00:01:00+08:00`) - baseTime) / day);
}

test('足球同名联赛按赛事 ID 本地化，跨源队徽匹配主客方向', async t => {
  t.mock.method(Date, 'now', () => baseTime);
  const leagues = [
    [7, 'Premier League', '英超'], [559, 'Premier League', '利比亚超'],
    [11, 'LaLiga', '西甲'], [12, 'LaLiga 2', '西乙'], [25, 'Bundesliga', '德甲'],
    [17, 'Serie A', '意甲'], [35, 'Ligue 1', '法甲'], [560, 'Ligue 1', '阿尔及利亚甲'],
    [5677, 'Non League Premier', '英格兰非职业超级联赛'], [6168, 'Serie C', '意丙'],
    [321, 'Club Friendlies', '球会友谊赛'], [8, 'FA Cup - 3rd Round', '英足总杯'],
  ] as const;
  const games = leagues.map(([competitionId, competitionDisplayName], i) => ({
    ...game(i + 1, 0), competitionId, competitionDisplayName,
    homeCompetitor: { id: 104, name: 'Arsenal' }, awayCompetitor: { id: 106, name: 'Chelsea' },
  }));
  t.mock.method(globalThis, 'fetch', async () => Response.json({ games }));
  const { matches } = await get365ScoresMatches('football', true);
  assert.deepEqual(matches.map(m => m.league), leagues.map(l => l[2]));
  assert.match(matches[0].homeLogo || '', /\/competitors\/104$/);
  assert.match(matches[0].awayLogo || '', /\/competitors\/106$/);
  const stream: SportsMatch = { ...matches[0], home: '切尔西', away: '阿森纳',
    id: 'stream', homeLogo: undefined, awayLogo: 'https://example.com/existing.png', sources: ['jrskan'] };
  const merged = mergeSportsSchedules([stream], [], [matches[0]]);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].homeLogo, matches[0].awayLogo);
  assert.equal(merged[0].awayLogo, stream.awayLogo);
});

test('简中接口保留 NBA 简称与真实队徽，只有直播源时也能补图', async t => {
  t.mock.method(Date, 'now', () => baseTime);
  const requests = t.mock.method(globalThis, 'fetch', async (_url: string) => Response.json({ games: [{
    ...game(13071310, 0), competitionId: 103, competitionDisplayName: '美国篮球职业联赛',
    homeCompetitor: { id: 1307, name: '亚特兰大老鹰', nameForURL: 'atlanta-hawks' },
    awayCompetitor: { id: 1310, name: '芝加哥公牛', nameForURL: 'chicago-bulls' },
  }] }));
  const { matches: [row] } = await get365ScoresMatches('basketball', true);
  assert.equal(new URL(String(requests.mock.calls[0].arguments[0])).searchParams.get('langId'), '141');
  assert.equal(row.league, 'NBA');
  assert.equal(row.title, '老鹰 vs 公牛');
  assert.match(row.homeLogo || '', /\/competitors\/1307$/);
  assert.match(row.awayLogo || '', /\/competitors\/1310$/);
  const [fallback] = mergeSportsSchedules([], [{
    ...row, homeLogo: undefined, awayLogo: undefined, sources: ['90zhibo'],
  }], []);
  assert.equal(fallback.homeLogo, row.homeLogo);
  assert.equal(fallback.awayLogo, row.awayLogo);
});

test('联合杯按选手 ID 加载头像，国家队按队名显示国旗，不能按选手国籍分配图标', async t => {
  t.mock.method(Date, 'now', () => baseTime);
  const seed = [
    ['Dino Prizmic', 69476, 'Alexander Shevchenko', 68716],
    ['Croatia', 57396, 'Kazakhstan', 12575],
    ['法国', 57401, 'Great Britain', 57410],
    ['Czechia', 82472, 'Greece', 67757],
    ['Belgium', 57395, 'Argentina', 57404],
    ['Alexander Blockx', 73901, 'Tomas Etcheverry', 56015],
  ] as const;
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    games: seed.map(([home, homeId, away, awayId], i) => ({
      ...game(500 + i, 1), competitionDisplayName: 'United Cup', competitionId: 7910,
      homeCompetitor: { id: homeId, name: home, countryId: 38 },
      awayCompetitor: { id: awayId, name: away, countryId: 88 },
    })),
  }));
  const { matches } = await get365ScoresMatches('tennis', true);
  assert.equal(matches.length, seed.length);
  for (const m of matches) {
    assert.equal(m.league, '联合杯');
    assert.doesNotMatch(m.home + m.away, /[a-z]/i);
  }
  assert.match(matches[0].homeLogo || '', /\/competitors\/69476$/);
  assert.match(matches[0].awayLogo || '', /\/competitors\/68716$/);
  assert.match(matches[5].homeLogo || '', /\/competitors\/73901$/);
  assert.match(matches[5].awayLogo || '', /\/competitors\/56015$/);
  const flags = matches.slice(1, 5).flatMap(m => [m.homeLogo, m.awayLogo]);
  assert.deepEqual(flags, ['hr', 'kz', 'fr', 'gb', 'cz', 'gr', 'be', 'ar'].map(code => `/flags/${code}.svg`));
  for (const flag of flags) assert.ok(existsSync(new URL(`../public${flag}`, import.meta.url)));
});

test('远期赛程按上海日期跨年、去重、并发复用，跨日自动换缓存', async t => {
  let now = baseTime;
  t.mock.method(Date, 'now', () => now);
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    const from = dayOffset(new URL(url), 'startDate');
    const to = dayOffset(new URL(url), 'endDate');
    const games = Array.from({ length: to - from + 1 }, (_, i) => game(from + i, from + i));
    return Response.json({ games: [...games, games[0], game(88, 1), game(99, 16), game(75, from, 4)] });
  });
  const [a, b] = await Promise.all([get365UpcomingMatches('basketball'), get365UpcomingMatches('basketball')]);
  assert.deepEqual(a, b);
  assert.equal(a.partial, false);
  assert.equal(a.matches.length, 12);
  assert.equal(a.matches[0].date, '2026-12-31');
  assert.equal(a.matches.at(-1)?.date, '2027-01-11');
  assert.equal(fetch.mock.callCount(), 4);
  await get365UpcomingMatches('basketball');
  await get365UpcomingMatches('snooker');
  assert.equal(fetch.mock.callCount(), 4);
  now += day;
  assert.equal((await get365UpcomingMatches('basketball')).matches.at(-1)?.date, '2027-01-12');
});

test('达到 850 场上限时自动拆分，单段失败保留其他日期', async t => {
  t.mock.method(Date, 'now', () => baseTime);
  let failed = false;
  const requests = t.mock.method(globalThis, 'fetch', async (url: string) => {
    const from = dayOffset(new URL(url), 'startDate');
    const to = dayOffset(new URL(url), 'endDate');
    if (from === 2 && to > 2) return Response.json({ games: Array(850).fill(game(2, 2)) });
    if (from === 5 && !failed) {
      failed = true;
      return new Response(null, { status: 503 });
    }
    const games = Array.from({ length: to - from + 1 }, (_, i) => game(from + i, from + i));
    return Response.json({ games });
  });
  const result = await get365UpcomingMatches('football');
  assert.equal(result.partial, true);
  assert.deepEqual(result.matches.map(m => m.date), [2, 3, 4, 8, 9, 10, 11, 12, 13].map(i =>
    new Date(baseTime + i * day + 8 * 3600_000).toISOString().slice(0, 10),
  ));
  const before = requests.mock.callCount();
  const retried = await get365UpcomingMatches('football');
  assert.equal(retried.partial, false);
  assert.equal(retried.matches.length, 12);
  assert.equal(requests.mock.callCount(), before + 1);
});

test('网球远期未排期时上游可省略 games，该日期视为空而不是失败', async t => {
  t.mock.method(Date, 'now', () => baseTime);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ competitions: [] }));
  assert.deepEqual(await get365UpcomingMatches('tennis'), { matches: [], partial: false });
});

test('网球的半决赛、季军赛和决赛共享赛事名称，比分对应正确选手', async t => {
  t.mock.method(Date, 'now', () => baseTime + day);
  const semi = {
    ...game(81, 1, 4), competitionDisplayName: 'Six Kings Slam - Semi Finals', roundName: 'Round',
    homeCompetitor: { name: 'Carlos Alcaraz', score: 0 },
    awayCompetitor: { name: 'Lorenzo Musetti', score: 2 },
  };
  const finals = ['3rd Place', 'Final'].map((round, i) => ({
    ...game(82 + i, 3), competitionDisplayName: 'Six Kings Slam - ' + round, roundName: 'Round',
  }));
  t.mock.method(globalThis, 'fetch', async (url: string) =>
    Response.json({ games: dayOffset(new URL(url), 'startDate') === 0 ? [semi] : finals }));
  const { matches } = await get365ScoresMatches('tennis', true);
  const later = await get365UpcomingMatches('tennis');
  const all = [...matches, ...later.matches];
  assert.deepEqual(all.map(m => m.league), Array(3).fill('利雅得六王赛'));
  assert.deepEqual(all.map(m => m.stage?.split(' · ')[0]), ['半决赛', '季军赛', '决赛']);
  const stale = { ...matches[0], id: 'old', away: '兹维列夫', title: '阿尔卡拉斯 vs 兹维列夫',
    sources: ['90zhibo'] as SportsMatch['sources'], score: undefined, stage: undefined };
  const merged = mergeSportsSchedules([], [stale], matches);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].away, '穆塞蒂');
  assert.equal(merged[0].score?.awayScore, '2');
});

test('近期遇到 850 场上限时按日补齐且不重复展示', async t => {
  t.mock.method(Date, 'now', () => baseTime);
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    const from = dayOffset(new URL(url), 'startDate');
    return Response.json({ games: from === -1 ? Array(850).fill(game(0, 0)) : [game(from, from)] });
  });
  const result = await get365ScoresMatches('football', true);
  assert.deepEqual(result.matches.map(m => m.date), ['2026-12-29', '2026-12-30']);
});

test('近期赛程保留昨夜跨日直播和全部明日场次，不跨日期合并同名对阵', async t => {
  t.mock.method(Date, 'now', () => baseTime);
  const games = [game(1, -1, 3), game(2, -1, 4), ...Array.from({ length: 130 }, (_, i) => game(100 + i, 1))];
  t.mock.method(globalThis, 'fetch', async () => Response.json({ games }));
  const result = await get365ScoresMatches('basketball', true);
  assert.equal(result.matches.length, 131);
  const previous = { ...result.matches[1], date: '2026-12-29', startTs: baseTime + day - 5 * 60_000, id: 'prev' };
  const merged = mergeSportsSchedules([previous], [], result.matches);
  assert.equal(merged.length, 132);
});

test('只对近期的有效比分 ID 查询分节，同一请求共享结果，过期后回退', async t => {
  let now = baseTime;
  t.mock.method(Date, 'now', () => now);
  const live = {
    ...game(4812645, 0, 3),
    homeCompetitor: { name: 'Phoenix Suns', score: 28 },
    awayCompetitor: { name: 'Golden State Warriors', score: 21 },
  };
  const fetch = t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.includes('/allscores/')) return Response.json({ games: [live, game(42, 1)] });
    return Response.json({ game: {
      ...live,
      stages: [{ shortName: 'Q1', homeCompetitorScore: 28, awayCompetitorScore: 21 }],
    } });
  });
  await get365ScoresMatches('basketball', true);
  for (const id of ['42', '999', '4812645&langId=2', '365_basketball_4812645']) {
    assert.equal(await get365ScoreDetail(id), null);
  }
  assert.equal(fetch.mock.callCount(), 1);
  const lookup = () => get365ScoreDetail('4812645');
  const [a, b] = await Promise.all([lookup(), lookup()]);
  assert.deepEqual(a?.periods, [{ label: 'Q1', home: '28', away: '21' }]);
  assert.deepEqual(a, b);
  await lookup();
  assert.equal(fetch.mock.callCount(), 2);
  now += 5_000;
  await lookup();
  assert.equal(fetch.mock.callCount(), 3);
  now += 10 * 60_000;
  assert.equal(await lookup(), null);
  assert.equal(fetch.mock.callCount(), 3);
});
