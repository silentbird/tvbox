import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';

test('阅读书库、进度和文件按账号隔离，重启后仍能续读', async t => {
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
  assert.equal(initial.episodes.length, 39);
  for (const book of initial.books.filter(b => b.kind === 'novel')) {
    const chapters = JSON.parse(gunzipSync((await call(reader, 'GET', 'reading/books/' + book.id)).rawPayload).toString());
    assert.equal(chapters.length, book.count);
    assert.ok(chapters.every(c => c.title && c.text.length > 100));
  }
  assert.equal((await call(reader, 'GET', 'reading/pepper/0/1')).headers['content-type'], 'image/jpeg');
  assert.equal((await call(reader, 'GET', 'reading/pepper/39/1')).statusCode, 404);
  const url = 'reading/books/journey';
  for (const value of [{ chapter: 100, offset: 0 }, { chapter: -1, offset: 0 }, { chapter: 1, offset: 1.1 }]) {
    assert.equal((await call(reader, 'PUT', url, value)).statusCode, 400);
  }
  await call(reader, 'PUT', url, { chapter: 2, offset: 0.7 });
  await call(reader, 'PUT', url, { saved: true });
  const imported = await call(reader, 'POST', 'reading/import?title=demo&author=&format=txt&count=1', Buffer.from('测试'));
  assert.equal(imported.statusCode, 200);
  const file = 'reading/books/' + imported.json().id;
  assert.equal((await call(reader, 'GET', file)).body, '测试');
  assert.equal((await call(admin, 'GET', file)).statusCode, 404);
  assert.equal((await call(admin, 'DELETE', file)).statusCode, 404);
  assert.equal((await call(admin, 'PUT', file, { saved: true })).statusCode, 404);
  assert.deepEqual((await library(admin)).shelf, []);
  assert.deepEqual((await library(admin)).progress, {});
  await app.close();
  app = await start();
  assert.equal((await library(reader)).progress.journey.offset, 0.7);
  assert.ok((await library(reader)).shelf.includes('journey'));
  await call(reader, 'PUT', url, { saved: false });
  await call(reader, 'DELETE', file);
  assert.deepEqual((await library(reader)).shelf, []);
  assert.equal((await library(reader)).progress.journey.chapter, 2);
  assert.equal((await call(reader, 'GET', file)).statusCode, 404);
});
