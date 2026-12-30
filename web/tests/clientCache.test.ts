import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createClientCacheManager,
  createMemoryCacheBackend,
  formatCacheBytes,
  updateCachePrefs,
} from '../src/lib/clientCache.js';

test('客户端缓存按账号隔离，清理单账号不影响其他账号', async () => {
  const backend = createMemoryCacheBackend();
  const cache = createClientCacheManager(() => backend);

  await cache.write('music', 'lyrics:track-1', { lines: [{ timeMs: 0, text: 'Hello' }], source: 'qq' }, { owner: 'alice' });
  await cache.write('music', 'lyrics:track-1', { lines: [{ timeMs: 0, text: 'World' }], source: 'wy' }, { owner: 'bob' });

  const aliceHit = await cache.read<{ source: string }>('music', 'lyrics:track-1', { owner: 'alice' });
  const bobHit = await cache.read<{ source: string }>('music', 'lyrics:track-1', { owner: 'bob' });
  assert.equal(aliceHit?.data.source, 'qq');
  assert.equal(bobHit?.data.source, 'wy');

  await cache.clearAll('alice');
  assert.equal(await cache.read('music', 'lyrics:track-1', { owner: 'alice' }), undefined);
  assert.equal((await cache.read<{ source: string }>('music', 'lyrics:track-1', { owner: 'bob' }))?.data.source, 'wy');
});

test('TTL 过期后默认不可命中，开启 allowExpired 可做弱网降级兜底', async t => {
  let now = 10_000;
  t.mock.method(Date, 'now', () => now);
  const backend = createMemoryCacheBackend();
  const cache = createClientCacheManager(() => backend);

  await cache.write('tmdb', 'detail:movie:1:1', { title: 'Test' }, { owner: 'u1', ttlMs: 5_000 });
  assert.equal(cache.peek<{ title: string }>('tmdb', 'detail:movie:1:1', undefined, 'u1')?.data.title, 'Test');

  now += 6_000;
  assert.equal(cache.peek('tmdb', 'detail:movie:1:1', undefined, 'u1'), undefined);
  const stale = await cache.read<{ title: string }>('tmdb', 'detail:movie:1:1', {
    owner: 'u1',
    allowExpired: true,
  });
  assert.equal(stale?.data.title, 'Test');
  assert.equal(stale?.expired, true);

  // 普通读取触发过期淘汰
  assert.equal(await cache.read('tmdb', 'detail:movie:1:1', { owner: 'u1' }), undefined);
});

test('reading-auto 命名空间按字节上限执行 LRU 淘汰，保留最近访问条目', async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  const prevPrefs = updateCachePrefs({ readingAutoEnabled: true, readingAutoMaxMb: 20 });
  t.after(() => {
    updateCachePrefs({ readingAutoEnabled: true, readingAutoMaxMb: 100 });
  });
  assert.equal(prevPrefs.readingAutoMaxMb, 20);

  const backend = createMemoryCacheBackend();
  const cache = createClientCacheManager(() => backend);
  // 每条 ~8 MB Blob，上限 20 MB 最多保留 2 条
  const makeBlob = (mb: number) => new Blob([new Uint8Array(mb * 1024 * 1024)]);

  await cache.write('reading-auto', 'img:b:0:0', makeBlob(8), { owner: 'u1', skipL1: true });
  now += 120_000;
  await cache.write('reading-auto', 'img:b:0:1', makeBlob(8), { owner: 'u1', skipL1: true });
  now += 120_000;
  // 访问第一条刷新其 accessedAt，使第二条成为最久未访问项
  const touched = await cache.read<Blob>('reading-auto', 'img:b:0:0', { owner: 'u1' });
  assert.equal(touched?.data.size, 8 * 1024 * 1024);
  now += 120_000;
  // 写入第三条 8 MB，总计 24 MB > 20 MB，应淘汰最久未访问的 img:b:0:1
  await cache.write('reading-auto', 'img:b:0:2', makeBlob(8), { owner: 'u1', skipL1: true });
  await cache.pruneNamespace('reading-auto', 'u1');

  assert.ok(await cache.read('reading-auto', 'img:b:0:0', { owner: 'u1' }));
  assert.equal(await cache.read('reading-auto', 'img:b:0:1', { owner: 'u1' }), undefined);
  assert.ok(await cache.read('reading-auto', 'img:b:0:2', { owner: 'u1' }));

  const stats = await cache.getStats('u1');
  const autoStat = stats.find(s => s.ns === 'reading-auto');
  assert.equal(autoStat?.count, 2);
  assert.equal(autoStat?.bytes, 16 * 1024 * 1024);
});

test('removeByPrefix 精准删除前缀并保留同命名空间其他记录', async () => {
  const backend = createMemoryCacheBackend();
  const cache = createClientCacheManager(() => backend);

  await cache.write('danmaku', 'auto:showA:ep1', { items: [1] }, { owner: 'u1' });
  await cache.write('danmaku', 'auto:showA:ep2', { items: [2] }, { owner: 'u1' });
  await cache.write('danmaku', 'url:https://dm.test/1', { items: [3] }, { owner: 'u1' });

  await cache.removeByPrefix('danmaku', 'auto:', 'u1');
  assert.equal(await cache.read('danmaku', 'auto:showA:ep1', { owner: 'u1' }), undefined);
  assert.equal(await cache.read('danmaku', 'auto:showA:ep2', { owner: 'u1' }), undefined);
  assert.ok(await cache.read('danmaku', 'url:https://dm.test/1', { owner: 'u1' }));
});

test('formatCacheBytes 格式化各量级容量文本', () => {
  assert.equal(formatCacheBytes(0), '0 B');
  assert.equal(formatCacheBytes(512), '512 B');
  assert.equal(formatCacheBytes(2048), '2.0 KB');
  assert.equal(formatCacheBytes(5 * 1024 * 1024), '5.0 MB');
  assert.equal(formatCacheBytes(1.5 * 1024 * 1024 * 1024), '1.50 GB');
});
