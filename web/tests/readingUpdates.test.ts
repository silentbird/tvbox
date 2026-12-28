import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createReadingUpdates } from '../server/services/readingUpdates.js';

test('追更按账号检查小说和漫画，保留进度，跳过缩短的目录，失败后可重试', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE reading (owner TEXT,id TEXT,saved INTEGER,chapter INTEGER,offset REAL,updated INTEGER);
    CREATE TABLE online (owner TEXT,id TEXT,book TEXT,refs TEXT,primarySource TEXT,toc TEXT);
  `);
  const list = (...ids: string[]) => ({ chapters: ids.map(id => ({ id, title: '第' + id + '章' })) });
  for (const [owner, id, kind] of [['a','book','novel'], ['a','strip','comic'], ['b','book','novel']]) {
    db.prepare('INSERT INTO reading VALUES(?,?,1,1,0.64,123)').run(owner,id);
    db.prepare('INSERT INTO online VALUES(?,?,?,?,?,?)').run(owner,id,JSON.stringify({ id,kind,count:2 }),
      JSON.stringify([{ source:'site',id }]),'site',JSON.stringify(list('1','2')));
  }
  let calls = 0;
  let fail = false;
  const updates = createReadingUpdates(db, async (_source, id) => {
    calls++;
    if (fail) throw Error('timeout');
    return id === 'book' ? list('1','2','3') : list('3','1','2');
  });
  await updates.check('a');
  assert.equal(calls, 2);
  assert.deepEqual(updates.list('a').book.unread, [2]);
  assert.deepEqual(updates.list('a').strip.unread, [0]);
  assert.deepEqual(updates.list('b').book.unread, []);
  const pos = db.prepare("SELECT * FROM reading WHERE owner='a' AND id='strip'").get()!;
  assert.equal(pos.chapter, 2);
  assert.equal(pos.offset, 0.64);
  assert.equal(pos.updated, 123);
  await updates.check('a');
  assert.deepEqual(updates.list('a').strip.unread, [0]);
  updates.seen('a','strip',0);
  assert.deepEqual(updates.list('a').strip.unread, []);
  updates.follow('a','book',false);
  fail = true;
  await updates.check('a');
  assert.equal(calls,5);
  assert.equal(updates.list('a').strip.failed,true);
  assert.equal(updates.list('a').book.enabled,false);
  fail = false;
  await updates.check();
  assert.equal(calls,6);
  assert.deepEqual(updates.list('b').book.unread,[2]);
  const next = createReadingUpdates(db, async () => list('1'));
  await next.check('a');
  assert.equal(next.list('a').strip.failed,true);
  assert.equal(JSON.parse(String(db.prepare("SELECT toc FROM online WHERE owner='a' AND id='strip'").get()?.toc)).chapters.length,3);
  db.close();
});
