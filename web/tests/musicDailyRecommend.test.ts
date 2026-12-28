import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { MusicRecommendTrack, MusicSimilarResponse, MusicTrack } from '../server/services/music/types.js';

const dir = mkdtempSync(join(tmpdir(), 'tvbox-music-daily-'));
process.env.TVBOX_DATA_DIR = dir;

const { musicStore } = await import('../server/services/music/store.js');
const { getDailyRecommendations } = await import('../server/services/music/recommend.js');

after(() => {
  rmSync(dir, { recursive: true, force: true });
});

function makeTrack(idNum: number, artist = `歌手${idNum}`, title = `歌曲${idNum}`): MusicTrack {
  return {
    id: `tx:song_${idNum}`,
    platform: 'tx',
    songmid: `song_${idNum}`,
    songId: idNum,
    title,
    artist,
    artists: [{ name: artist, id: `art_${idNum}`, mid: `art_${idNum}`, platform: 'tx' }],
    album: `专辑${idNum}`,
    albumMid: `alb_${idNum}`,
    albumId: idNum + 1000,
    cover: `https://example.com/${idNum}.jpg`,
    durationSec: 210,
  };
}

function makeFakeSimilar(batchOffset: () => number, callCounter: { count: number }) {
  return async (seedTrack: MusicTrack): Promise<MusicSimilarResponse> => {
    callCounter.count += 1;
    const base = batchOffset();
    const tracks: MusicRecommendTrack[] = [];
    for (let i = 0; i < 8; i += 1) {
      const n = base * 100 + callCounter.count * 10 + i;
      tracks.push({
        ...makeTrack(n, `推荐歌手${n}`, `推荐曲${n}`),
        reason: `契合《${seedTrack.title}》`,
        channels: ['qq_simi', 'wy_simi'],
      });
    }
    return {
      seed: { id: seedTrack.id, title: seedTrack.title, artist: seedTrack.artist },
      tracks,
      channelsUsed: ['qq_simi', 'wy_simi'],
    };
  };
}

test('每日推荐在同一天内播放/收藏/多次请求后保持稳定并持久化到磁盘', async () => {
  musicStore.toggleFavorite(makeTrack(1, '蔡琴', '渡口'));
  musicStore.toggleFavorite(makeTrack(2, '李圣杰', '痴心绝对'));
  musicStore.toggleFavorite(makeTrack(3, '萧亚轩', '舞舞舞'));
  musicStore.toggleFavorite(makeTrack(4, 'Allie X', 'Paper Love'));

  let batch = 1;
  const calls = { count: 0 };
  const fakeSimilar = makeFakeSimilar(() => batch, calls);

  // 北京时间 2026-12-28 09:00:00
  const morningMs = Date.parse('2026-12-28T01:00:00.000Z');
  const first = await getDailyRecommendations({ nowMs: morningMs, fetchSimilar: fakeSimilar });
  assert.equal(first.dateKey, '2026-12-28');
  assert.ok(first.tracks.length > 0);
  assert.ok(first.seedTracks.length > 0);
  assert.ok(first.tracks[0].reason);
  assert.ok(first.tracks[0].artists?.length);
  assert.ok(first.tracks[0].albumId);
  const callsAfterFirst = calls.count;
  assert.ok(callsAfterFirst > 0);

  // 确认持久化到 music-state.json
  const persisted = JSON.parse(readFileSync(join(dir, 'music-state.json'), 'utf8'));
  assert.equal(persisted.dailyRecommend.dateKey, '2026-12-28');
  assert.deepEqual(
    persisted.dailyRecommend.tracks.map((t: MusicTrack) => t.id),
    first.tracks.map(t => t.id),
  );

  // 模拟用户在当天不断听歌与收藏，并且过去 12 小时（仍是北京时间 2026-12-28 21:00）
  musicStore.recordRecent(makeTrack(901, '光良', '童话'));
  musicStore.recordRecent(makeTrack(902, '蔡依林', '妥协'));
  musicStore.toggleFavorite(makeTrack(903, '苏芮', '再回首'));
  batch = 2;

  const eveningMs = Date.parse('2026-12-28T13:00:00.000Z');
  const second = await getDailyRecommendations({ nowMs: eveningMs, fetchSimilar: fakeSimilar });
  assert.equal(calls.count, callsAfterFirst, '同一天内不应重新召回');
  assert.equal(second.generatedAt, first.generatedAt);
  assert.deepEqual(second.tracks, first.tracks);
  assert.deepEqual(second.seedTracks, first.seedTracks);
});

test('手动换一批会更新并持久化当日推荐，跨北京时间零点后自动重新生成', async () => {
  let batch = 5;
  const calls = { count: 0 };
  const fakeSimilar = makeFakeSimilar(() => batch, calls);

  const day1Ms = Date.parse('2026-12-28T14:00:00.000Z'); // 22:00 BJT
  const beforeRefresh = await getDailyRecommendations({ nowMs: day1Ms, fetchSimilar: fakeSimilar });

  batch = 6;
  const refreshed = await getDailyRecommendations({
    refresh: true,
    nowMs: day1Ms + 60_000,
    fetchSimilar: fakeSimilar,
  });
  assert.equal(refreshed.dateKey, '2026-12-28');
  assert.notDeepEqual(
    refreshed.tracks.map(t => t.id),
    beforeRefresh.tracks.map(t => t.id),
  );

  // 换一批之后再次普通读取，应稳定返回换一批后的新结果
  const callsAfterRefresh = calls.count;
  const afterRefreshRead = await getDailyRecommendations({
    nowMs: day1Ms + 120_000,
    fetchSimilar: fakeSimilar,
  });
  assert.equal(calls.count, callsAfterRefresh);
  assert.deepEqual(afterRefreshRead.tracks, refreshed.tracks);

  // 跨过北京时间零点：2026-12-29 00:05:00 BJT
  batch = 7;
  const nextDayMs = Date.parse('2026-12-28T16:05:00.000Z');
  const nextDay = await getDailyRecommendations({ nowMs: nextDayMs, fetchSimilar: fakeSimilar });
  assert.equal(nextDay.dateKey, '2026-12-29');
  assert.ok(calls.count > callsAfterRefresh);
  assert.notDeepEqual(
    nextDay.tracks.map(t => t.id),
    refreshed.tracks.map(t => t.id),
  );
});

test('同日并发首次请求只触发一轮召回，冷启动记录在有口味数据后升级一次即锁定', async () => {
  const day3Ms = Date.parse('2026-12-30T02:00:00.000Z'); // 10:00 BJT
  // 先写入一条冷启动快照（seedTracks 为空）
  musicStore.setDailyRecommend({
    dateKey: '2026-12-30',
    seedSummary: '暂无收藏或播放记录',
    seedTracks: [],
    tracks: [makeTrack(5001, '热歌歌手', '热歌1')],
    generatedAt: day3Ms - 1000,
  });

  const calls = { count: 0 };
  const slowSimilar = async (seedTrack: MusicTrack): Promise<MusicSimilarResponse> => {
    calls.count += 1;
    await new Promise(r => setTimeout(r, 25));
    return {
      seed: { id: seedTrack.id, title: seedTrack.title, artist: seedTrack.artist },
      tracks: [
        {
          ...makeTrack(7000 + calls.count, `并发歌手${calls.count}`, `并发曲${calls.count}`),
          reason: `契合《${seedTrack.title}》`,
        },
      ],
      channelsUsed: ['qq_simi'],
    };
  };

  // 并发两次请求应共享同一 in-flight 生成任务
  const [a, b] = await Promise.all([
    getDailyRecommendations({ nowMs: day3Ms, fetchSimilar: slowSimilar }),
    getDailyRecommendations({ nowMs: day3Ms, fetchSimilar: slowSimilar }),
  ]);
  assert.equal(a.dateKey, '2026-12-30');
  assert.ok(a.seedTracks.length > 0, '已有收藏数据时应从冷启动升级为个性化推荐');
  assert.deepEqual(a, b);
  assert.equal(calls.count, a.seedTracks.length, '并发请求应去重，仅执行一轮召回');

  // 升级后再次读取不再变化
  const c = await getDailyRecommendations({ nowMs: day3Ms + 60_000, fetchSimilar: slowSimilar });
  assert.equal(calls.count, a.seedTracks.length);
  assert.deepEqual(c, a);
});
