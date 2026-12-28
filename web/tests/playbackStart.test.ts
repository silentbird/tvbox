import assert from 'node:assert/strict';
import test from 'node:test';
import { api, getPreparedPlay } from '../src/lib/api';
import { takeVodPlaylist } from '../src/lib/vodPlaylist';
import type { VodInfo } from '../src/lib/types';

const playlist = '#EXTM3U\n#EXTINF:6,\n0.ts\n#EXT-X-ENDLIST\n';
const direct = 'https://media.example.org/movie/season/2/index.m3u8';
const info: VodInfo = {
  vod_id: 'film', siteKey: 'vod', vod_name: '本季剧集',
  sources: [
    { flag: 'demo', episodes: [
      { name: '第一集', url: 'https://media.example.org/share/season/1' },
      { name: '第二集', url: 'https://media.example.org/share/season/2' },
    ] },
    { flag: 'demom3u8', episodes: [{ name: '第二集', url: direct }] },
    { flag: '需解析', episodes: [{ name: '第二集', url: 'opaque-id' }] },
  ],
};

test('首次播放前只准备用户选中那集的同源 HLS 清单，直连站点不重复解析', async t => {
  const { prepareVodStart } = await import('../src/lib/routePrefetch');
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return new Response(playlist);
  });
  await Promise.all([prepareVodStart(info, 0, 1, true), prepareVodStart(info, 0, 1, true)]);
  assert.deepEqual(calls, [direct]);
  assert.equal((await takeVodPlaylist(direct))?.data, playlist);
});

test('首次点击与正在预热的解析合并，按真实返回地址准备播放清单', async t => {
  const { prepareVodStart } = await import('../src/lib/routePrefetch');
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return url === direct ? new Response(playlist) : Response.json({ rawUrl: direct, parse: 0, subs: [] });
  });
  const warm = prepareVodStart(info, 2, 0, false);
  await api.resolvePlay('vod', '需解析', 'opaque-id');
  await warm;
  assert.deepEqual(calls, ['/api/spider/play', direct]);
  assert.equal(getPreparedPlay('vod', '需解析', 'opaque-id')?.rawUrl, direct);
  assert.ok(await takeVodPlaylist(direct));
});

test('保留需要请求头的线路，私网、非清单和不存在的分集不预取媒体', async t => {
  const { prepareVodStart } = await import('../src/lib/routePrefetch');
  const calls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls.push(url);
    return Response.json({ rawUrl: direct, hasCustomHeaders: true, rawHeaders: { Referer: 'test' }, subs: [] });
  });
  await prepareVodStart({ ...info, siteKey: 'header' }, 2, 0, false);
  for (const url of ['http://127.0.0.1/unsafe.m3u8', 'https://media.example.org/video.mp4']) {
    const source = { flag: '原画', episodes: [{ name: '第一集', url }] };
    await prepareVodStart({ ...info, sources: [source] }, 0, 0, true);
  }
  await prepareVodStart(info, 0, 23, true);
  assert.deepEqual(calls, ['/api/spider/play']);
  assert.equal(takeVodPlaylist(direct), undefined);
});

test('直达链接和继续播放使用同一季、线路、分集参数，无效下标不会误选', async () => {
  const { playbackParams } = await import('../src/lib/routePrefetch');
  assert.deepEqual(playbackParams(new URLSearchParams('tmdbType=tv&tmdbId=42&season=3&source=2&ep=9&flag=4K')), {
    tmdbType: 'tv', tmdbId: 42, tmdbSeason: 3, sourceIndex: 2, episodeIndex: 9, playFlag: '4K',
  });
  const invalid = playbackParams(new URLSearchParams('tmdbType=other&tmdbId=nan&season=-9&source=-3&ep=no'));
  assert.equal(invalid.tmdbId, undefined);
  assert.equal(invalid.sourceIndex, 0);
  assert.equal(invalid.episodeIndex, 0);
});

test('普通详情页进入播放时复用原站点查询，不为同一影片再取一次详情', async t => {
  const { QueryClient } = await import('@tanstack/react-query');
  const { prefetchPlayFromHistory } = await import('../src/lib/routePrefetch');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const requests = t.mock.method(api, 'spiderDetail', async () => {
    throw new Error('不应访问源站');
  });
  const source = { flag: '清晰', episodes: [{ name: '第一集', url: 'https://media.example.org/1.mp4' }] };
  client.setQueryData(['spider', 'detail', 'vod', 'film'], {
    info: { ...info, sources: [source] }, site: { direct: true },
  });
  prefetchPlayFromHistory(client, { siteKey: 'vod', vodId: 'film', sourceIndex: 0, episodeIndex: 0 });
  assert.equal(requests.mock.callCount(), 0);
  client.clear();
});

test('浏览其他网盘分集时不触发转存解析，选中播放后才取地址', async t => {
  const { prepareVodStart } = await import('../src/lib/routePrefetch');
  const calls = t.mock.method(api, 'prefetchPlay', async () => ({ ok: false, origin: '' }));
  const files = { ...info, sources: [{ flag: '夸克网盘', episodes: [{ name: '第八集', url: 'cloud-id' }] }] };
  await prepareVodStart(files, 0, 0, false, 'hover');
  assert.equal(calls.mock.callCount(), 0);
  await prepareVodStart(files, 0, 0, false, 'selected');
  assert.equal(calls.mock.callCount(), 1);
});

test('历史入口只预热重新定位后的分集，缺集时不预热；普通直达链接尊重明确选择', async t => {
  const { QueryClient } = await import('@tanstack/react-query');
  const { prefetchPlayFromHistory } = await import('../src/lib/routePrefetch');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });
  const seen: string[] = [];
  t.mock.method(api, 'prefetchPlay', async (_site: string, _flag: string, url: string) => {
    seen.push(url);
    return { ok: false, origin: '' };
  });
  const record = {
    id: 'rec', siteKey: 'vod', vodId: 'film', vodName: '测试', sourceIndex: 0, episodeIndex: 0,
    playFlag: 'demo', episodeName: '第二集', progress: 580, duration: 1200, updatedAt: 30,
  };
  const key = ['spider', 'detail', 'vod', 'film'];
  client.setQueryData(key, { info, history: record });
  prefetchPlayFromHistory(client, record);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, [info.sources[0].episodes[1].url]);
  prefetchPlayFromHistory(client, { ...record, episodeName: '未收录的集' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(seen.length, 1);
  prefetchPlayFromHistory(client, { siteKey: 'vod', vodId: 'film', sourceIndex: 0, episodeIndex: 0 });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(seen.at(-1), info.sources[0].episodes[0].url);
  client.clear();
});

test('续播链接可在新标签页识别记录，不把观看时间或分集标题写进地址', async () => {
  const { historyPlayUrl, playbackParams } = await import('../src/lib/routePrefetch');
  const item = {
    siteKey: '站 A', vodId: 'film', sourceIndex: 0, episodeIndex: 7, playFlag: '高清',
    id: 'h', vodName: '测试', episodeName: '第2期下', tmdbType: 'tv' as const, tmdbId: 42, tmdbSeason: 4,
    progress: 3640, duration: 4004, updatedAt: 123,
  };
  const url = new URL(historyPlayUrl(item), 'https://example.org');
  assert.equal(playbackParams(url.searchParams).resume, true);
  assert.equal(url.searchParams.get('season'), '4');
  assert.doesNotMatch(decodeURI(url.href), /3640|第2期下/);
});
