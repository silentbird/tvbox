import assert from 'node:assert/strict';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { chapterQuery, openingQuery, pageQuery } from '../src/components/reading/readerPreload.js';

test('首次打开时接手目录返回前的请求，只复用同账号、同书、同一章的结果', async t => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const chapter = { key: 'ch-3', title: '第三章' };
  const response = Promise.withResolvers<Response>();
  const request = t.mock.method(globalThis, 'fetch', () => response.promise);
  const early = openingQuery('a', 'book', 2);
  void client.prefetchQuery(early);
  const reading = client.fetchQuery(chapterQuery('a', 'book', chapter, 2));
  response.resolve(Response.json({ chapterKey: chapter.key, text: '第三章正文' }));
  assert.equal((await reading).text, '第三章正文');
  assert.equal(request.mock.callCount(), 1);
  assert.equal(client.getQueryData(openingQuery('b', 'book', 2).queryKey), undefined);
  assert.equal(client.getQueryData(openingQuery('a', 'another', 2).queryKey), undefined);
  assert.equal(client.getQueryData(openingQuery('a', 'book', 3).queryKey), undefined);
});

test('目录变更、手动换源或提前请求失败时，使用最新章节键重新获取', async t => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({ text: '正确正文' }));
  const chapter = { key: 'current', title: '新章节' };
  for (const [i, prefer] of ['', 'manual', ''].entries()) {
    request.mock.mockImplementationOnce(async () => i === 2 ? new Response(null, { status: 502 })
      : Response.json({ chapterKey: prefer ? chapter.key : 'old', text: '旧正文' }));
    void client.prefetchQuery(openingQuery('a', 'book', i));
    const result = await client.fetchQuery(chapterQuery('a', 'book', { ...chapter, key: i === 2 ? 'other' : chapter.key }, i, prefer));
    assert.equal(result.text, '正确正文');
    const params = new URL(request.mock.calls.at(-1)!.arguments[0], 'https://example.org').searchParams;
    assert.equal(params.get('prefer'), prefer);
    assert.equal(params.get('key'), i === 2 ? 'other' : chapter.key);
  }
  assert.equal(request.mock.callCount(), 6);
});

test('预读期间切章复用同一请求，预读不修改书源，账号和手动换源隔离', async t => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const chapter = { key: 'ch-2', title: '第二章' };
  const response = Promise.withResolvers<Response>();
  const request = t.mock.method(globalThis, 'fetch', () => response.promise);
  const preload = chapterQuery('a', 'book', chapter, 1, '', [], true);
  const unsubscribe = new QueryObserver(client, preload).subscribe(() => {});
  unsubscribe();
  const reading = chapterQuery('a', 'book', chapter, 1);
  const pending = client.fetchQuery(reading);
  response.resolve(Response.json({ text: '正文' }));
  assert.equal((await pending).text, '正文');
  assert.equal(request.mock.callCount(), 1);
  const params = new URL(request.mock.calls[0].arguments[0], 'https://example.org').searchParams;
  assert.equal(params.get('download'), '1');
  assert.equal(params.get('key'), chapter.key);
  assert.notDeepEqual(reading.queryKey, chapterQuery('b', 'book', chapter, 1).queryKey);
  assert.notDeepEqual(reading.queryKey, chapterQuery('a', 'book', chapter, 1, 'other').queryKey);
});

test('下一话首图在预读、正片和胶卷间共用，请求失败后仍能正常读取', async t => {
  const client = new QueryClient();
  t.after(() => client.clear());
  const url = '/api/reading/images/example/0';
  const request = t.mock.method(globalThis, 'fetch', async () =>
    new Response('image', { headers: { 'content-type': 'image/png' } }));
  request.mock.mockImplementationOnce(async () => new Response(null, { status: 502 }));
  await client.prefetchQuery(pageQuery('a', url, true));
  await client.prefetchQuery(pageQuery('a', url, true));
  const page = await client.fetchQuery(pageQuery('a', url));
  assert.equal(await page.text(), 'image');
  assert.equal(await client.fetchQuery(pageQuery('a', url)), page);
  assert.equal(request.mock.callCount(), 2);
  assert.equal(client.getQueryData(pageQuery('b', url).queryKey), undefined);
});
