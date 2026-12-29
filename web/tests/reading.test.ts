import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

test('阅读书库、进度和文件按账号隔离，不含预置公版书，重启后仍能续读与删除', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'reading-test-'));
  process.env.TVBOX_DATA_DIR = dir;
  process.env.TVBOX_PASSWORD = 'test-password';
  const { registerAccountRoutes } = await import('../server/routes/accounts.js');
  const { registerReadingRoutes } = await import('../server/routes/readingApi.js');
  async function start() {
    const app = Fastify();
    await app.register(cookie);
    registerAccountRoutes(app);
    await app.register(registerReadingRoutes);
    return app;
  }
  let app = await start();
  t.after(async () => { await app.close(); rmSync(dir, { recursive: true, force: true }); });
  const call = (session: string, method: 'GET' | 'POST' | 'DELETE' | 'PUT', url: string, payload?: object) =>
    app.inject({ url: '/api/' + url, method, payload, headers: {
      cookie: session, ...(Buffer.isBuffer(payload) ? { 'content-type': 'application/octet-stream' } : {}),
    } });
  const login = async (username: string) => String((await call('', 'POST', 'auth/login',
    { username, password: 'test-password' })).headers['set-cookie']).split(';')[0];
  assert.equal((await call('', 'GET', 'reading/library')).statusCode, 401);
  const admin = await login('admin');
  assert.equal((await call(admin, 'POST', 'accounts', { username: 'reader', password: 'test-password' })).statusCode, 201);
  const reader = await login('reader');
  const library = async (user: string) => (await call(user, 'GET', 'reading/library')).json();
  const initial = await library(reader);
  // 新账号默认书库为空，不再预置西游记等公版古典小说或内置漫画
  assert.deepEqual(initial.books, []);
  assert.deepEqual(initial.shelf, []);
  assert.deepEqual(initial.episodes, []);
  assert.equal((await call(reader, 'GET', 'reading/books/journey')).statusCode, 404);

  // 直达阅读仅附带当前账号所选书籍的目录，不返回书源内部标识。
  const id = 'net-' + 'a'.repeat(24);
  const owner = (await call(reader, 'GET', 'auth/status')).json().user.id;
  const db = new DatabaseSync(join(dir, 'reading.sqlite'));
  try {
    db.prepare('INSERT INTO online(owner,id,book,refs,primarySource,toc) VALUES(?,?,?,?,?,?)')
      .run(owner, id, JSON.stringify({ id, title: '神通者', author: '作者', kind: 'novel', format: 'online', count: 50, revision: 3 }), '[]', 'source',
        JSON.stringify({ chapters: [{ id: 'private', title: '第一章' }] }));
    const direct = 'reading/library?open=' + id;
    const entries = (await call(reader, 'GET', direct)).json().directory;
    assert.deepEqual(entries, (await call(reader, 'GET', 'reading/books/' + id)).json());
    assert.deepEqual(Object.keys(entries[0]).sort(), ['key', 'title']);
    assert.equal((await call(admin, 'GET', direct)).json().directory, undefined);
    assert.equal((await library(reader)).directory, undefined);

    // 在线小说保存进度、收藏与校验边界
    const onlineUrl = 'reading/books/' + id;
    for (const value of [{ chapter: 50, offset: 0 }, { chapter: -1, offset: 0 }, { chapter: 1, offset: 1.1 }]) {
      assert.equal((await call(reader, 'PUT', onlineUrl, value)).statusCode, 400);
    }
    await call(reader, 'PUT', onlineUrl, { chapter: 2, offset: 0.7, anchor: 'p:15', fraction: 0.027 });
    await call(reader, 'PUT', onlineUrl, { saved: true });
  } finally { db.close(); }

  // 云端阅读偏好按账号隔离
  const prefSave = await call(reader, 'PUT', 'reading/prefs', { theme: 'sepia', size: 22, columns: '2', opencc: 't2s' });
  assert.equal(prefSave.statusCode, 200);
  assert.equal((await call(admin, 'GET', 'reading/prefs')).json().theme, undefined);

  const imported = await call(reader, 'POST', 'reading/import?title=demo&author=&format=txt&count=1', Buffer.from('测试'));
  assert.equal(imported.statusCode, 200);
  const file = 'reading/books/' + imported.json().id;
  // 支持新电子书格式导入与本地封面上传/读取隔离
  const mobi = await call(reader, 'POST', 'reading/import?title=book&author=auth&format=mobi&count=5', Buffer.from('MOBI'));
  assert.equal(mobi.statusCode, 200);
  const mobiId = mobi.json().id;
  const coverBytes = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  assert.equal((await call(reader, 'PUT', `reading/import/${mobiId}/cover?type=image/jpeg`, coverBytes)).statusCode, 200);
  const coverRes = await call(reader, 'GET', `reading/covers/${mobiId}`);
  assert.equal(coverRes.statusCode, 200);
  assert.equal(coverRes.headers['content-type'], 'image/jpeg');
  assert.equal((await call(admin, 'GET', `reading/covers/${mobiId}`)).statusCode, 404);

  assert.equal((await call(reader, 'GET', file)).body, '测试');
  assert.equal((await call(admin, 'GET', file)).statusCode, 404);
  assert.equal((await call(admin, 'DELETE', file)).statusCode, 404);
  assert.equal((await call(admin, 'PUT', file, { saved: true })).statusCode, 404);
  assert.deepEqual((await library(admin)).shelf, []);
  assert.deepEqual((await library(admin)).progress, {});
  await app.close();
  app = await start();
  const restarted = await library(reader);
  assert.equal(restarted.progress[id].offset, 0.7);
  assert.equal(restarted.progress[id].anchor, 'p:15');
  assert.equal(restarted.progress[id].fraction, 0.027);
  assert.equal(restarted.prefs.theme, 'sepia');
  assert.equal(restarted.prefs.columns, '2');
  assert.ok(restarted.books.find((b: { id: string }) => b.id === mobiId)?.hasCover);
  assert.ok(restarted.shelf.includes(id));
  // 支持删除在线小说与导入文件，并同步清理书架和阅读进度
  assert.equal((await call(reader, 'DELETE', 'reading/books/' + id)).statusCode, 200);
  await call(reader, 'DELETE', file);
  await call(reader, 'DELETE', 'reading/books/' + mobiId);
  const afterDelete = await library(reader);
  assert.deepEqual(afterDelete.books, []);
  assert.deepEqual(afterDelete.shelf, []);
  assert.deepEqual(afterDelete.progress, {});
  assert.equal((await call(reader, 'GET', file)).statusCode, 404);
});
