import test, { type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import { registerOnline } from '../server/routes/readingOnline.js';
import { accountScope } from '../server/services/accounts.js';
import { createReadingCache } from '../server/services/readingCache.js';
import { builtins, type runSource } from '../server/services/readingSources.js';

test('缓存限制单项大小、总条数和在途请求，三分钟后重新加载', async t => {
  let now = 1;
  t.mock.method(Date, 'now', () => now);
  const cache = createReadingCache<string>(1, 3, s => s.length);
  const load = (key: string, value: string) => cache.get(key, async () => value);
  const first = load('a', 'one');
  const duplicate = load('a', 'two');
  assert.equal(await load('b', 'two'), 'two');
  assert.deepEqual(await Promise.all([first, duplicate]), ['one', 'one']);
  now += 179999;
  assert.equal(await load('a', 'two'), 'one');
  now++;
  assert.equal(await load('a', 'two'), 'two');
  assert.equal(await load('b', 'three'), 'three');
  assert.equal(await load('b', 'new'), 'new');
  assert.equal(await load('a', 'one'), 'one');
});

function setup(t: TestContext, comic = false) {
  const app = Fastify();
  const db = new DatabaseSync(':memory:');
  t.after(async () => { await app.close(); db.close(); });
  app.addHook('preHandler', (req, _reply, done) => {
    const id = String(req.headers.user);
    accountScope.run({ id, username: id, role: 'member' }, done);
  });
  const calls = { content: 0, image: 0, resolve: 0, fail: false, onFetch: () => {} };
  const execute = (async (_source: unknown, action: string, args: { url: string }) => {
    if (action === 'image') {
      calls.resolve++;
      return { url: args.url };
    }
    assert.equal(action, 'content');
    calls.content++;
    await new Promise(resolve => setImmediate(resolve));
    if (!comic) return { text: calls.fail ? '本章为VIP章节' : '正文' };
    return { pages: [0, 1, 2].map(i => ({ url: 'https://img.test/' + i, deferred: i === 1 })) };
  }) as typeof runSource;
  registerOnline(app, db, execute, async url => {
    calls.image++;
    await new Promise(resolve => setImmediate(resolve));
    calls.onFetch();
    if (calls.fail) throw Error('图片失败');
    return { url, status: 200, type: 'image/png', bytes: Buffer.from('page'), body: '' };
  });
  const source = builtins.find(s => s.enabled && s.type === (comic ? 'venera' : 'legado'))!.id;
  const toc = (title: string) => JSON.stringify({ chapters: [{ id: 'one', title }] });
  for (const owner of ['one', 'two']) {
    db.prepare('INSERT INTO online(owner,id,book,refs,primarySource,toc) VALUES(?,?,?,?,?,?)')
      .run(owner, 'net-book', JSON.stringify({ id: 'net-book', kind: comic ? 'comic' : 'novel' }),
        JSON.stringify([{ source, id: 'ref' }]), source, toc('第一章'));
  }
  const get = (url: string, user = 'one') => app.inject({ url, headers: { user } });
  return { calls, get, source, db, path: '/api/reading/chapters/net-book/0',
    lock: () => db.prepare('UPDATE online SET toc=?').run(toc('🔒第一章')),
    disable: () => db.prepare('INSERT INTO sources(id,enabled) VALUES(?,0)').run(source) };
}

test('同账号复用已校验正文，并发合并，预读与正式阅读各自处理偏好', async t => {
  const { calls, get, db, source, path, lock } = setup(t);
  const preferred = () => db.prepare("SELECT preferred FROM online WHERE owner='one'").get()?.preferred;
  calls.fail = true;
  assert.equal((await get(path)).statusCode, 502);
  calls.fail = false;
  const cold = await Promise.all([get(path + '?opening=1'), get(path + '?download=1')]);
  assert.deepEqual(cold.map(r => r.json().text), ['正文', '正文']);
  assert.equal(preferred(), null);
  assert.equal((await get(path)).json().text, '正文');
  assert.equal(preferred(), source);
  assert.equal(calls.content, 2);
  assert.equal((await get(path + '?skip=' + source)).statusCode, 502);
  assert.equal((await get(path, 'two')).json().text, '正文');
  assert.equal(calls.content, 3);
  lock();
  assert.equal((await get(path + '?opening=1')).statusCode, 403);
  assert.equal((await get(path)).statusCode, 502);
  assert.equal(calls.content, 3);
});

test('漫画重发令牌，前两页按账号合并复用，失败、后页、失效权限不复用', async t => {
  const { calls, path, get, disable } = setup(t, true);
  const pages = (await get(path)).json().pages;
  const newer = (await get(path)).json().pages;
  assert.notEqual(pages[0], newer[0]);
  assert.equal(calls.content, 1);
  assert.equal(calls.image, 0);
  assert.equal((await get(pages[0], 'two')).statusCode, 404);
  calls.fail = true;
  assert.equal((await get(pages[0])).statusCode, 502);
  calls.fail = false;
  const pair = await Promise.all([get(pages[0]), get(newer[0])]);
  assert.deepEqual(pair.map(r => r.body), ['page', 'page']);
  assert.equal((await get(newer[0])).body, 'page');
  assert.equal(calls.image, 2);
  for (const urls of [pages, newer]) {
    assert.equal((await get(urls[1])).body, 'page');
    assert.equal((await get(urls[2])).body, 'page');
  }
  assert.equal(calls.resolve, 1);
  assert.equal(calls.image, 5);
  const other = (await get(path, 'two')).json().pages;
  assert.equal((await get(other[0], 'two')).statusCode, 200);
  assert.equal(calls.image, 6);
  disable();
  assert.equal((await get(path)).statusCode, 502);
  assert.equal((await get(pages[0])).statusCode, 404);
  assert.equal((await get(pages[1])).statusCode, 404);
  assert.equal(calls.image, 6);
});

test('目录在取图过程中锁章，当前请求和之后的旧令牌均不可继续读取', async t => {
  const { calls, path, get, lock } = setup(t, true);
  const [page] = (await get(path)).json().pages;
  calls.onFetch = lock;
  assert.equal((await get(page)).statusCode, 404);
  assert.equal((await get(page)).statusCode, 404);
  assert.equal(calls.image, 1);
});

test('追更追加章节后仍能看完当前话，新目录重新取图且不复用旧版缓存', async t => {
  const { get, path, db, calls } = setup(t, true);
  const [oldPage] = (await get(path)).json().pages;
  assert.equal((await get(oldPage)).statusCode, 200);
  db.prepare("UPDATE online SET book=json_set(book,'$.revision',2),toc=? WHERE owner='one'").run(
    JSON.stringify({ chapters: [{ id: 'one', title: '第一章' }, { id: 'two', title: '第二章' }] }));
  assert.equal((await get(oldPage)).statusCode, 200);
  assert.equal(calls.image, 1);
  const [newPage] = (await get(path)).json().pages;
  assert.equal((await get(newPage)).statusCode, 200);
  assert.equal(calls.content, 2);
  assert.equal(calls.image, 2);
});

test('在线书籍封面服务端缓存复用并附带私有浏览器缓存头', async t => {
  const { calls, get, db, source } = setup(t);
  db.exec('CREATE TABLE IF NOT EXISTS imports (owner TEXT, id TEXT, cover BLOB, coverType TEXT, PRIMARY KEY(owner,id))');
  db.prepare('UPDATE online SET refs=? WHERE owner=? AND id=?').run(
    JSON.stringify([{ source, id: 'ref', cover: 'https://img.test/cover.jpg' }]),
    'one',
    'net-book',
  );
  const first = await get('/api/reading/covers/net-book');
  assert.equal(first.statusCode, 200);
  assert.equal(first.headers['cache-control'], 'private, max-age=86400');
  assert.equal(first.body, 'page');
  const second = await get('/api/reading/covers/net-book');
  assert.equal(second.statusCode, 200);
  assert.equal(second.headers['cache-control'], 'private, max-age=86400');
  assert.equal(second.body, 'page');
  assert.equal(calls.image, 1);
});
