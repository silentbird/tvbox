import assert from 'node:assert/strict';
import test, { after } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify from 'fastify';

const dir = mkdtempSync(join(tmpdir(), 'tvbox-playback-'));
process.env.TVBOX_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

test('旧页面批量请求线路实测时，不再由 VPS 解析地址或拉取媒体', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { spiderService } = await import('../server/services/spider.js');
  await registerApiRoutes(app, 0);
  const fetchSpy = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  const resolveSpy = t.mock.method(spiderService, 'play', async () => ({ url: '', subs: [] }));
  const routes = ['https://example.org/film.m3u8', 'https://example.org/v.mp4', 'needs-resolve']
    .map(url => ({ flag: '高清', url }));
  const response = await app.inject({
    method: 'POST', url: '/api/spider/probe-routes', payload: { targets: [{ siteKey: 'demo', routes }] },
  });
  assert.equal(resolveSpy.mock.callCount(), 0);
  assert.equal(fetchSpy.mock.callCount(), 0);
  assert.deepEqual(response.json().results, []);
});

test('播放详情只下发当前站点的必要信息，直连限于无需解析的 CMS', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { configService } = await import('../server/services/config.js');
  const { spiderService } = await import('../server/services/spider.js');
  const { parserService } = await import('../server/services/parser.js');
  await registerApiRoutes(app, 0);
  const site = { key: 'one', name: '示例站', runtime: 'cms-json', type: 1, playerUrl: '', ext: 'private' };
  t.mock.method(configService, 'getSite', () => site);
  t.mock.method(parserService, 'getJsonParses', () => [{ name: '备用解析', url: 'private' }]);
  t.mock.method(spiderService, 'detail', async () => ({
    vod_id: 'one', siteKey: site.key, vod_name: '测试', sources: [{ flag: '高清', episodes: [] }],
  }));
  const getSite = async () => (await app.inject('/api/spider/detail?siteKey=one&id=one')).json().site;
  assert.deepEqual(await getSite(), {
    name: '示例站', runtime: 'cms-json', direct: true, availableParses: ['备用解析'],
  });
  site.playerUrl = 'https://example.org/parse';
  assert.equal((await getSite()).direct, false);
  Object.assign(site, { runtime: 'catnode', type: 8, playerUrl: '' });
  assert.equal((await getSite()).direct, false);
});

test('网页直连无字幕时无需分配代理会话，外挂字幕和旧客户端仍可用', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { spiderService } = await import('../server/services/spider.js');
  const { proxyService } = await import('../server/services/proxy.js');
  await registerApiRoutes(app, 0);
  const subs: { name: string; url: string }[] = [];
  t.mock.method(spiderService, 'play', async () => ({ url: 'https://example.org/a.m3u8', parse: 0, subs }));
  const session = t.mock.method(proxyService, 'createSession', () => ({ id: 's1' }));
  const play = async (directOnly?: boolean) => (await app.inject({
    url: '/api/spider/play', method: 'POST', payload: { siteKey: 'one', id: 'token', directOnly },
  })).json();
  assert.equal((await play(true)).rawUrl, 'https://example.org/a.m3u8');
  assert.equal(session.mock.callCount(), 0);
  assert.equal((await play()).sessionId, 's1');
  subs.push({ name: '中文', url: 'https://example.org/sub.vtt' });
  assert.equal((await play(true)).subs[0].proxyUrl, '/api/proxy/subtitle/s1/0');
  assert.equal(session.mock.callCount(), 2);
});

test('服务端强制重试后，较早开始的预热不能覆盖最新播放地址', async t => {
  const { configService } = await import('../server/services/config.js');
  const { spiderService } = await import('../server/services/spider.js');
  t.mock.method(configService, 'getSite', () => ({
    key: 'race', name: '测试远程站', type: 4, api: 'https://example.org/demo',
  }));
  const slow = Promise.withResolvers<Response>();
  let calls = 0;
  const result = (id: string) => Response.json({ url: 'https://example.org/' + id + '.m3u8', parse: 0 });
  t.mock.method(globalThis, 'fetch', async () => ++calls === 1 ? slow.promise : result('fresh'));
  const get = (forceRefresh = false) => spiderService.play('race', '高清', 'episode', { forceRefresh });
  const pending = get();
  const latest = await get(true);
  slow.resolve(result('old'));
  await pending;
  assert.equal((await get()).url, latest.url);
  assert.equal(calls, 2);
});

test('续播只读取所选季和站点的可用线路，常规详情和缓存缺集时仍实时取源', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { sourceStore } = await import('../server/services/sourceStore.js');
  const { spiderService } = await import('../server/services/spider.js');
  const { store } = await import('../server/services/store.js');
  await registerApiRoutes(app, 0);

  const info = (name: string) => ({
    siteKey: 'one', vod_id: 'film', vod_name: name,
    sources: [{ flag: '指定线路', episodes: [{ name: '第一集', url: 'ep1' }, { name: '第二集', url: 'ep2' }] }],
  });
  const saved = { siteKey: 'one', vodInfo: info('本季快照') };
  const entry = {
    date: 123, seasons: {
      '1': [{ ...saved, vodInfo: info('其他季') }],
      '2': [{ ...saved, siteKey: 'other' }, { ...saved, vodInfo: { ...info('同站不同作品'), vod_id: 'other' } }, saved],
    },
  };
  const history = { siteKey: 'one', vodId: 'film', sourceIndex: 0, episodeIndex: 1, progress: 125 };
  t.mock.method(sourceStore, 'get', (type: string, id: number) => type === 'tv' && id === 42 ? entry : null);
  t.mock.method(store, 'getWatchHistoryItem', () => history);
  const request = t.mock.method(spiderService, 'detail', async () => info('实时详情'));

  const base = '/api/spider/detail?siteKey=one&id=film&tmdbType=tv&tmdbId=42';
  const fetchDetail = async (extra: string) => (await app.inject(base + extra)).json();
  const fast = await fetchDetail('&cached=1&season=2&source=0&ep=1');
  assert.equal(request.mock.callCount(), 0);
  assert.equal(fast.fromCache, true);
  assert.equal(fast.cacheDate, 123);
  assert.deepEqual(fast.info, saved.vodInfo);
  assert.deepEqual(fast.history, history);
  for (const params of [
    '&season=2', '&cached=1&season=3', '&cached=1&season=2&ep=2',
    '&cached=1&season=2&source=3', '&cached=1&season=2&flag=unknown',
  ]) {
    assert.deepEqual((await fetchDetail(params)).info, info('实时详情'));
  }
  assert.equal(request.mock.callCount(), 5);
});

test('轻量站点排序与完整体检的分数和延迟一致，不生成完整报告', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { siteHealthService } = await import('../server/services/siteHealth.js');
  const { siteProbeJobService } = await import('../server/services/siteProbeJob.js');
  await registerApiRoutes(app, 0);
  const sites = ['first', 'second', 'unknown'].map(key => ({ key, name: key, api: 'https://example.org/' + key, type: 1 }));
  t.mock.method(siteProbeJobService, 'getExecutableSites', () => sites);
  siteHealthService.recordSearchResult('first', { ok: true, latencyMs: 101, hitCount: 1 });
  siteHealthService.recordProbeResult('second', {
    homeOk: true, homeLatencyMs: 315, homeCount: 2, searchOk: true, searchLatencyMs: 210, searchCount: 2,
  });
  siteHealthService.saveNow();
  const full = (await app.inject('/api/sites/health')).json();
  assert.ok(full.overview && full.records.first && full.records.second);
  assert.equal(full.records.unknown, undefined);
  const heavy = t.mock.method(siteHealthService, 'getOverviewAndRecords');
  const compact = (await app.inject('/api/sites/health?view=ranking')).json();
  assert.equal(heavy.mock.callCount(), 0);
  assert.deepEqual(compact, { records: {
    first: { score: full.records.first.score, latencyMs: 101 },
    second: { score: full.records.second.score, latencyMs: 210 },
  } });
});
