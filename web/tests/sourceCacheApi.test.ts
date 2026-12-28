import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import Fastify from 'fastify';

const dir = mkdtempSync(join(tmpdir(), 'tvbox-source-cache-'));
process.env.TVBOX_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

test('重复读取同一部作品不传输未变的线路，改选线路或更新分集后仍能取到新数据', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { sourceStore } = await import('../server/services/sourceStore.js');
  await registerApiRoutes(app, 0);
  const snapshot = {
    keyword: '本季剧集', date: 1000, siteCount: 1,
    selectedBySeason: {} as Record<string, { sourceId: string; flagIdx: number }>,
    hits: [{ siteKey: 'demo', vodId: 'v1', vodName: '本季剧集' }],
    seasons: { '3': [{
      id: 'demo|v1', siteKey: 'demo', siteName: '测试站', confidence: 'sure' as const, reason: null,
      vodInfo: { siteKey: 'demo', vod_id: 'v1', vod_name: '本季剧集', sources: [
        { flag: '高清', episodes: [{ name: '第1集', url: 'ep1' }] },
        { flag: '蓝光', episodes: [{ name: '第1集', url: 'ep1-HD' }] },
      ] },
    }] },
  };
  // 隔离异步磁盘写入，只模拟存储层返回的快照。
  t.mock.method(sourceStore, 'get', (type: string, id: number) => type === 'tv' && id === 123 ? snapshot : null);
  const url = '/api/tmdb/sources/cache?type=tv&id=123';
  const first = await app.inject(url);
  assert.deepEqual(first.json(), { entry: snapshot });
  assert.match(first.headers['cache-control'] ?? '', /private/);
  assert.match(first.headers['cache-control'] ?? '', /no-cache/);
  assert.match(first.headers.vary ?? '', /Cookie/i);
  assert.match(first.headers.vary ?? '', /Accept-Encoding/i);
  assert.ok(first.headers.etag);
  const read = (tag: string) => app.inject({ url, headers: { 'if-none-match': tag } });
  const same = await read(first.headers.etag);
  assert.equal(same.statusCode, 304);
  assert.equal(same.headers.vary, first.headers.vary);
  assert.equal(same.body, '');
  snapshot.selectedBySeason['3'] = { sourceId: 'demo|v1', flagIdx: 1 };
  const changed = await read(first.headers.etag);
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().entry.selectedBySeason['3'].flagIdx, 1);
  assert.ok(changed.headers.etag);
  snapshot.seasons['3'][0].vodInfo.sources[0].episodes.push({ name: '第2集', url: 'ep2' });
  const update = await read(changed.headers.etag);
  assert.equal(update.statusCode, 200);
  assert.equal(update.json().entry.seasons['3'][0].vodInfo.sources[0].episodes.length, 2);
});

test('冷启动的同批慢站不阻塞快站，最后保留两站结果并兼容普通 JSON 请求', async t => {
  const app = Fastify();
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { spiderService } = await import('../server/services/spider.js');
  const { api } = await import('../src/lib/api');
  const { tmdbScanManager } = await import('../src/lib/tmdbScanManager');
  await registerApiRoutes(app, 0);
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  const slow = Promise.withResolvers<void>();
  const bothStarted = Promise.withResolvers<void>();
  const started = new Set<string>();
  const result = (id: string) => ({
    siteKey: id, vod_id: id, vod_name: '本季剧集',
    sources: [{ flag: '高清', episodes: [{ name: '正片', url: 'ep-' + id }] }],
  });
  t.after(async () => {
    slow.resolve();
    await app.close();
  });
  t.mock.method(spiderService, 'detail', async (id: string) => {
    started.add(id);
    if (started.size === 2) bothStarted.resolve();
    if (id === 'slow') await slow.promise;
    return result(id);
  });
  const fetchImpl = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url: string, options: RequestInit) =>
    fetchImpl(new URL(url, origin), options));
  t.mock.method(api, 'getSourceCache', async () => ({ entry: null }));
  t.mock.method(api, 'getTmdbScanStatus', async () => ({ job: null }));
  t.mock.method(api, 'saveSourceCache', async () => ({ entry: null }));
  const work = { mediaType: 'movie' as const, tmdbId: 746, season: 1, title: '本季剧集' };
  const key = 'movie_746';
  const first = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  tmdbScanManager.subscribeWork(key, () => {
    const state = tmdbScanManager.getSnapshot(key);
    if (state?.resolvedCount === 1) first.resolve();
    if (state?.resolvedCount === 2 && !state.loadingDetailBatches) done.resolve();
  });
  tmdbScanManager.ensureHydrated({
    ...work, searchedAllSites: true,
    routeCandidates: ['slow', 'fast'].map(id => ({ sourceKey: id, vod_id: id, vod_name: work.title })),
  });
  await new Promise<void>(resolve => setImmediate(resolve));
  tmdbScanManager.syncContext({
    ...work, keyword: work.title,
    meta: { mediaType: 'movie', tmdbID: 746, title: work.title, genres: [], seasons: [], episodes: [], specials: [], cast: [], imageBase: '' },
    matchTarget: { mediaType: 'movie', titles: [work.title], season: null, year: null, episodeCount: null },
  });
  const until = (task: Promise<void>) => Promise.race([
    task.then(() => true),
    new Promise(resolve => setTimeout(() => resolve(false), 1200).unref()),
  ]);
  try {
    assert.equal(await until(bothStarted.promise), true);
    assert.equal(await until(first.promise), true, '快站应该在慢站返回之前可用');
    assert.equal(tmdbScanManager.getDetailCache(key)?.get('fast|fast')?.info.vod_id, 'fast');
  } finally {
    slow.resolve();
    await until(done.promise);
  }
  assert.equal(tmdbScanManager.getSnapshot(key)?.resolvedCount, 2);
  const json = await app.inject({
    url: '/api/spider/details/batch', method: 'POST', payload: { targets: [{ siteKey: 'fast', vodId: 'fast' }] },
  });
  assert.deepEqual(json.json().results[0].info, result('fast'));
});

test('流式响应兼容跨网络分块的中文和旧服务端 JSON', async t => {
  const { api } = await import('../src/lib/api');
  const targets = [{ siteKey: 'a', vodId: '1' }, { siteKey: 'b', vodId: '2' }];
  const results = targets.map(item => ({ ...item, siteName: '片库', info: { vod_name: '中文' } }));
  const bytes = new TextEncoder().encode(results.map(item => 'data: ' + JSON.stringify(item) + '\n\n').join(''));
  const cut = bytes.findIndex(x => x > 127) + 1;
  const body = new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, cut));
      controller.enqueue(bytes.slice(cut));
      controller.close();
    },
  });
  const responses = [
    new Response(body, { headers: { 'Content-Type': 'text/event-stream' } }),
    Response.json({ results }),
  ];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  for (let i = 0; i < 2; i++) {
    const received = [];
    for await (const batch of api.batchSpiderDetails(targets, true)) received.push(...batch);
    assert.deepEqual(received, results);
  }
});
