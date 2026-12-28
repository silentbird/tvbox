import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { api } from '../src/lib/api';

const response = (key: string) => Response.json({
  rawUrl: 'https://media.example.org/' + key + '.m3u8', sessionId: key,
  proxyUrl: '', streamType: 'hls', parse: 0, subs: [{ name: '中文', url: 'sub-' + key }], probe: null,
});

function mockResolver(t: TestContext) {
  const requests: Array<Record<string, unknown>> = [];
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    requests.push({ path, ...JSON.parse(String(options.body)) });
    return response(String(requests.length));
  });
  return requests;
}

test('预热与点击共用同一播放解析，命中时连同字幕和会话复用', async t => {
  const requests = mockResolver(t);
  const warm = api.prefetchPlay('one', '高清', 'token');
  const play = api.resolvePlay('one', '高清', 'token');
  const [result, first] = await Promise.all([warm, play]);
  assert.equal(result.ok, true);
  assert.equal(first.sessionId, '1');
  assert.equal(first.subs[0].url, 'sub-1');
  const again = await api.resolvePlay('one', '高清', 'token');
  assert.deepEqual(again, first);
  assert.equal(requests.length, 1);
});

test('站点、线路、集数和解析接口隔离，只有相同播放目标可以复用', async t => {
  const requests = mockResolver(t);
  const lookup = (site = 'two', flag = '高清', id = '1', parser?: string) =>
    api.resolvePlay(site, flag, id, false, parser);
  await lookup();
  await lookup('alt');
  await lookup('two', '蓝光');
  await lookup('two', '高清', '2');
  await lookup('two', '高清', '1', '备用解析');
  assert.equal((await lookup()).sessionId, '1');
  assert.equal(requests.length, 5);
});

test('重试优先，旧预热晚到不能回写，过期后重新获取', async t => {
  const late = Promise.withResolvers<Response>();
  let count = 0;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async () => ++count === 1 ? late.promise : response(String(count)));
  const warm = api.prefetchPlay('three', '高清', 'token');
  const fresh = await api.resolvePlay('three', '高清', 'token', false, undefined, true);
  late.resolve(response('old'));
  await warm;
  assert.equal(fresh.sessionId, '2');
  assert.equal((await api.resolvePlay('three', '高清', 'token')).sessionId, '2');
  now += 5 * 60_000;
  assert.equal((await api.resolvePlay('three', '高清', 'token')).sessionId, '3');
});

test('预热失败不缓存错误，退出登录后不复用旧地址和请求头', async t => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path.includes('/auth/')) return Response.json({ ok: true });
    return ++calls === 1 ? Response.json({ error: '失效' }, { status: 404 }) : response(String(calls));
  });
  assert.equal((await api.prefetchPlay('four', '高清', 'token')).ok, false);
  assert.equal((await api.resolvePlay('four', '高清', 'token')).sessionId, '2');
  await api.logout();
  assert.equal((await api.resolvePlay('four', '高清', 'token')).sessionId, '3');
});

test('同一 CMS 的分享页只复用同名、同域且资源编号完全一致的配套线路', async () => {
  const { pairedCmsStream } = await import('../src/lib/sourceRanking');
  const make = (flag: string, url: string, name = '第3集') => ({ flag, episodes: [{ name, url }] });
  const page = make('alpha', 'https://example.org/share/season/3');
  const hls = 'https://example.org/media/season/3/index.m3u8';
  const options = [page, make('alpham3u8', hls)];
  assert.equal(pairedCmsStream(options, 0, 0), hls);
  assert.equal(pairedCmsStream(options, 1, 0), undefined);
  for (const other of [
    make('alpham3u8', hls.replace('/3/', '/30/')),
    make('alpham3u8', hls.replace('example.org', 'example.net')),
    make('alpham3u8', hls, '第4集'),
    make('beta', hls),
  ]) assert.equal(pairedCmsStream([page, other], 0, 0), undefined);
});
