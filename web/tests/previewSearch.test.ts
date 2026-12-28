import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import Fastify from 'fastify';
import { createSearchMatcher } from '../src/lib/searchRanking';
import type { MovieItem, TMDBSearchItem } from '../src/lib/types';

const dir = mkdtempSync(join(tmpdir(), 'tvbox-search-'));
process.env.TVBOX_DATA_DIR = dir;
after(() => rmSync(dir, { recursive: true, force: true }));

test('站点陆续返回时复用匹配，保留同名候选、年份置信度、原名和未收录结果', () => {
  const movie: TMDBSearchItem = {
    tmdbID: 1, mediaType: 'movie', title: '沙丘', originalTitle: 'Dune', year: '2021', imageBase: '',
  };
  const group = createSearchMatcher([movie, { ...movie, mediaType: 'tv' }]);
  const item: MovieItem = { vod_id: 'a', vod_name: '沙丘', vod_year: '2021', sourceKey: 'one' };
  const first = group([item]);
  const items = [
    item, { ...item, vod_id: 'b' }, { ...item, vod_name: 'Dune', sourceKey: 'two' },
    { ...item, vod_year: '1984', sourceKey: 'old' },
    { ...item, vod_name: '沙丘 第二季', sourceKey: 'series' },
    { ...item, vod_name: '沙丘幕后' },
  ];
  const all = group(items);
  assert.deepEqual(first.matchedByTmdb.movie_1, [item]);
  assert.deepEqual(all.matchedByTmdb.movie_1, items.slice(0, 4));
  assert.deepEqual(all.sureSitesByTmdb.movie_1, new Set(['one', 'two']));
  assert.deepEqual(all.sureSitesByTmdb.tv_1, new Set(['one', 'two', 'old', 'series']));
  assert.deepEqual(all.others, [items[5]]);
  assert.deepEqual(group([]).matchedByTmdb, {});
  assert.deepEqual(createSearchMatcher([])(items).others, items);
});

test('快速搜索不等待影人补全，并发及短期重复查询只请求一次综合索引，失败后可重试', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  await registerApiRoutes(app, 0);
  const calls: string[] = [];
  const people = Promise.withResolvers<void>();
  let fail = true;
  t.mock.method(globalThis, 'fetch', async (input: URL) => {
    const url = new URL(input);
    calls.push(url.pathname);
    if (url.pathname === '/3/search/person') {
      await people.promise;
      return Response.json({ results: [{ id: 9, name: 'Director' }] });
    }
    if (url.searchParams.get('query') === 'retry' && fail) {
      fail = false;
      return new Response('', { status: 503 });
    }
    return Response.json({ results: [{ media_type: 'movie', title: 'Dune', id: 1 }] });
  });
  const quick = () => app.inject('/api/tmdb/search?q=Dune&quick=1');
  const full = app.inject('/api/tmdb/search?q=Dune').then(res => res.json());
  try {
    const [one, two] = await Promise.all([quick(), quick()]);
    assert.equal(one.json().items[0].title, 'Dune');
    assert.deepEqual(two.json(), one.json());
    assert.deepEqual(one.json().people, []);
  } finally {
    people.resolve();
  }
  assert.equal((await full).people[0].name, 'Director');
  await quick();
  assert.equal(calls.filter(path => path === '/3/search/multi').length, 1);
  assert.equal(calls.filter(path => path === '/3/search/person').length, 1);
  assert.equal((await app.inject('/api/tmdb/search?q=retry&quick=1')).statusCode, 502);
  assert.equal((await app.inject('/api/tmdb/search?q=retry&quick=1')).statusCode, 200);
});

test('预览的站点流保留匹配、展示和详情定位信息，无需传递播放列表和长简介', async t => {
  const app = Fastify();
  t.after(() => app.close());
  const { registerApiRoutes } = await import('../server/routes/api.js');
  const { spiderService } = await import('../server/services/spider.js');
  const { siteHealthService } = await import('../server/services/siteHealth.js');
  await registerApiRoutes(app, 0);
  const site = { key: 'one', name: '测试站点' };
  const item = {
    sourceKey: site.key, sourceName: site.name, vod_id: '1', vod_name: '沙丘',
    vod_year: '2021', vod_remarks: '高清', vod_pic: 'poster', type_name: '电影',
  };
  const fullItem = { ...item, vod_play_url: '1$video', vod_content: '简介'.repeat(1000) };
  t.mock.method(spiderService, 'getSearchableSites', () => [site]);
  t.mock.method(siteHealthService, 'selectSearchSites', () => ({ sites: [site], effectiveTier: 'rest' }));
  t.mock.method(spiderService, 'search', async () => [fullItem]);
  const read = async (extra: string) => {
    const res = await app.inject('/api/spider/search/stream?keyword=Dune&tier=rest' + extra);
    const events = res.body.trim().split('\n\n').map(line => JSON.parse(line.slice(6)));
    assert.deepEqual(events.map(event => event.type), ['start', 'site', 'done']);
    return events[1].items;
  };
  assert.deepEqual(await read('&compact=1'), [item]);
  assert.deepEqual(await read(''), [fullItem]);
});
