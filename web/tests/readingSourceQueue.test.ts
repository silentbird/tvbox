import test from 'node:test';
import assert from 'node:assert/strict';
import { runSource } from '../server/services/readingSources.js';

const source = { type: 'legado' as const, rule: JSON.stringify({
  bookSourceUrl: 'https://fiction.test', searchUrl: '/{{key}}',
  ruleSearch: { bookList: '@css:li a', name: 'text', bookUrl: 'href' },
  ruleToc: { chapterList: 'class.list@tag.a', chapterName: 'text', chapterUrl: 'href' },
  ruleContent: { content: 'id.main.0@text' },
}) };
const body = '<li><a href="/work">小说</a></li><p id="main">章节正文</p>';
const mock = (url: string) => ({ url, body, type: 'text/html', bytes: Buffer.from(body), status: 200 });

test('前台阅读先于排队的搜索，同级先进先出，已运行的搜索正常完成', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  // Occupy three slots so the fourth runs the queue one task at a time.
  const held = Array.from({ length: 3 }, () => runSource(source, 'search', { keyword: 'held' }, async url => {
    await gate;
    return mock(url);
  }));
  const order: string[] = [];
  const transport = async (url: string) => {
    order.push(decodeURIComponent(new URL(url).pathname));
    return mock(url);
  };
  const search = (keyword: string) => runSource(source, 'search', { keyword }, transport);
  const read = (id: string) => runSource(source, 'content', { chapter: 'https://fiction.test/' + id }, transport, 'foreground');
  try {
    await Promise.all([search('active'), search('search1'), read('read1'), search('search2'), read('read2')]);
    assert.deepEqual(order, ['/active', '/read1', '/read2', '/search1', '/search2']);
  } finally {
    release();
    await Promise.all(held);
  }
});

test('两种优先级共享四个执行名额和三十二个排队名额', async () => {
  const search = () => runSource(source, 'search', { keyword: 'book' }, async url => mock(url));
  const read = () => runSource(source, 'content', { chapter: 'https://fiction.test/ch' }, async url => mock(url), 'foreground');
  const accepted = Array.from({ length: 36 }, (_, i) => i % 2 ? search() : read());
  await Promise.all([...accepted, assert.rejects(search(), /源站请求较多/), assert.rejects(read(), /源站请求较多/)]);
});
