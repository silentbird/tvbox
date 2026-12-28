import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';

test('历史接口为旧记录补齐混排期名，保留续播定位，并保存播放器传来的标题', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'tvbox-history-'));
  process.env.TVBOX_DATA_DIR = dir;
  const app = Fastify();
  t.after(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { registerApiRoutes } = await import('../server/routes/api.js');
  await registerApiRoutes(app, 0);
  const metadata = {
    mediaType: 'tv', genreIds: [10764],
    episodes: [
      { number: 1, airDate: '2026-11-28' },
      { number: 2, airDate: '2026-12-05', name: '第2期：3小时听我的' },
    ],
    specials: [
      { number: 1, airDate: '2026-11-28' },
      { number: 2, airDate: '2026-11-29', name: '第1季 好好聊天第1期' },
    ],
  };
  const key = Buffer.from('tmdb|tv:343957|1|zh-CN').toString('base64url');
  mkdirSync(join(dir, 'tmdb-cache'), { recursive: true });
  writeFileSync(join(dir, 'tmdb-cache', key + '.json'), JSON.stringify({ metadata }));
  const episodes = ['1', '2', '3', '4'].map(name => ({ name, url: name }));
  const vodInfo = { vod_id: '204959', vod_name: '好好生活', sources: [{ flag: '独家4k', episodes }] };
  mkdirSync(join(dir, 'tmdb-sources'), { recursive: true });
  writeFileSync(join(dir, 'tmdb-sources/tv_343957.json'), JSON.stringify({
    seasons: { 1: [{ siteKey: 'apple', vodInfo }] },
  }));
  const payload = {
    siteKey: 'apple', vodId: '204959', vodName: '好好生活', playFlag: '独家4k',
    sourceIndex: 0, episodeIndex: 3, episodeName: '4', progress: 2427, duration: 5431,
    tmdbType: 'tv', tmdbId: 343957, tmdbSeason: 1,
  };
  const save = async (changes = {}) =>
    (await app.inject({ method: 'POST', url: '/api/history', payload: { ...payload, ...changes } })).json().item;
  const read = async () => (await app.inject('/api/history')).json().items[0];
  const old = await save();
  assert.deepEqual(await read(), { ...old, episodeTitle: '第2期：3小时听我的' });
  await save({ episodeIndex: 2, episodeName: '3' });
  assert.equal((await read()).episodeTitle, '好好聊天第1期');
  await save({ playFlag: '另一线路' });
  assert.equal((await read()).episodeTitle, undefined);
  await save({ episodeTitle: '手动对应的标题' });
  assert.equal((await read()).episodeTitle, '手动对应的标题');

  // 续播横图和竖版海报分别保留，不能改变原来命中的集数、时间或手动期名。
  const still = await save({ vodPic: 'poster.jpg', vodBackdrop: 'still.jpg', episodeTitle: '手动对应的标题' });
  assert.equal(still.vodBackdrop, 'still.jpg');
  assert.deepEqual(await read(), still);

  const movieKey = Buffer.from('tmdb|movie:101|0|zh-CN').toString('base64url');
  writeFileSync(join(dir, 'tmdb-cache', movieKey + '.json'), JSON.stringify({
    metadata: { mediaType: 'movie', backdropPath: '/landscape.jpg' },
  }));
  const movie = await save({ tmdbType: 'movie', tmdbId: 101, vodPic: 'poster.jpg' });
  assert.equal(movie.vodBackdrop, undefined);
  assert.deepEqual(await read(), { ...movie, vodBackdrop: 'https://image.tmdb.org/t/p/w780/landscape.jpg' });
});
