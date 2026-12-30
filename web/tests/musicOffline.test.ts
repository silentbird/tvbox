import assert from 'node:assert/strict';
import test from 'node:test';
import type { MusicTrack } from '../src/lib/musicTypes.js';
import {
  buildMusicNativeId,
  buildMusicStreamCacheKey,
  createMemoryMusicOfflineBackend,
  createMusicOfflineStore,
  updateMusicCachePrefs,
} from '../src/lib/musicOffline.js';
import { createMusicDownloadQueue } from '../src/lib/musicDownloadQueue.js';

function makeTrack(id: string, title: string): MusicTrack {
  return {
    id,
    songId: id,
    platform: 'tx',
    title,
    artist: '测试歌手',
    album: '测试专辑',
    durationSec: 210,
    cover: null,
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
}

test('音乐离线库与边听边存桶隔离：离线优先命中，边听边存按字节上限 LRU 淘汰且不波及离线曲目', async t => {
  let now = 1_000_000;
  t.mock.method(Date, 'now', () => now);
  updateMusicCachePrefs({ enabled: true, maxMb: 50 });
  t.after(() => {
    updateMusicCachePrefs({ enabled: true, maxMb: 300 });
  });

  const backend = createMemoryMusicOfflineBackend();
  const store = createMusicOfflineStore(() => backend);
  const makeBlob = (mb: number) => new Blob([new Uint8Array(mb * 1024 * 1024)], { type: 'audio/flac' });

  // 手动离线 1 首 30MB
  await store.saveEntry({
    owner: 'alice',
    trackId: 't-off',
    bucket: 'offline',
    track: makeTrack('t-off', '离线曲'),
    quality: 'flac',
    actualQuality: 'FLAC',
    bytes: 30 * 1024 * 1024,
    audioBlob: makeBlob(30),
    savedAt: now,
    accessedAt: now,
  });

  // 边听边存 3 首各 20MB（总 60MB > 50MB 上限），应淘汰最久未访问的 t-c1
  now += 1000;
  await store.saveEntry({
    owner: 'alice',
    trackId: 't-c1',
    bucket: 'streamCache',
    track: makeTrack('t-c1', '缓存 1'),
    quality: 'flac',
    actualQuality: 'FLAC',
    bytes: 20 * 1024 * 1024,
    audioBlob: makeBlob(20),
    savedAt: now,
    accessedAt: now,
  });
  now += 1000;
  await store.saveEntry({
    owner: 'alice',
    trackId: 't-c2',
    bucket: 'streamCache',
    track: makeTrack('t-c2', '缓存 2'),
    quality: 'flac',
    actualQuality: 'FLAC',
    bytes: 20 * 1024 * 1024,
    audioBlob: makeBlob(20),
    savedAt: now,
    accessedAt: now,
  });
  now += 1000;
  await store.saveEntry({
    owner: 'alice',
    trackId: 't-c3',
    bucket: 'streamCache',
    track: makeTrack('t-c3', '缓存 3'),
    quality: 'flac',
    actualQuality: 'FLAC',
    bytes: 20 * 1024 * 1024,
    audioBlob: makeBlob(20),
    savedAt: now,
    accessedAt: now,
  });

  assert.ok(await store.getEntry('offline', 't-off', 'alice'));
  assert.equal(await store.getEntry('streamCache', 't-c1', 'alice'), undefined);
  assert.ok(await store.getEntry('streamCache', 't-c2', 'alice'));
  assert.ok(await store.getEntry('streamCache', 't-c3', 'alice'));

  const summary = await store.getSummary('alice');
  assert.equal(summary.offlineCount, 1);
  assert.equal(summary.cacheCount, 2);
  assert.equal(summary.offlineBytes, 30 * 1024 * 1024);
  assert.equal(summary.cacheBytes, 40 * 1024 * 1024);

  // 清空边听边存绝不删除手动离线库
  await store.clearBucket('streamCache', 'alice');
  const afterClear = await store.getSummary('alice');
  assert.equal(afterClear.cacheCount, 0);
  assert.equal(afterClear.offlineCount, 1);
});

test('音乐离线下载队列支持批量入队、自动跳过已离线曲目、2 路并发、暂停恢复与重试', async () => {
  const executed: string[] = [];
  let failOnce = true;
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();

  const queue = createMusicDownloadQueue(
    async (input, signal, onProgress) => {
      executed.push(input.track.id);
      if (input.track.id === 't2' && failOnce) {
        failOnce = false;
        throw new Error('网络超时');
      }
      if (input.track.id === 't3') {
        const gate = Promise.withResolvers<void>();
        gates.set('t3', gate);
        signal.addEventListener('abort', () => gate.reject(new DOMException('已取消', 'AbortError')), { once: true });
        onProgress({ downloadedBytes: 1024, totalBytes: 4096, percent: 25, label: '下载中 25%' });
        await gate.promise;
      }
      onProgress({ downloadedBytes: 4096, totalBytes: 4096, percent: 100, label: '完成' });
    },
    async (_owner, trackId) => trackId === 't1',
  );

  const added = queue.enqueueBatch(
    [makeTrack('t1', '已离线'), makeTrack('t2', '需重试'), makeTrack('t3', '可暂停')],
    'flac',
    'alice',
  );
  assert.equal(added, 3);
  await flushMicrotasks(8);

  // t1 被跳过未执行下载器；t2 首次失败进入 error；t3 停在 downloading
  assert.equal(executed.includes('t1'), false);
  assert.equal(queue.getTask('t1', 'alice')?.status, 'completed');
  assert.equal(queue.getTask('t2', 'alice')?.status, 'error');
  assert.equal(queue.getTask('t3', 'alice')?.status, 'downloading');

  // 暂停 t3 -> 进入 paused
  queue.pause('t3', 'alice');
  await flushMicrotasks(6);
  assert.equal(queue.getTask('t3', 'alice')?.status, 'paused');

  // 重试 t2 -> 成功完成
  queue.retry('t2', 'alice');
  await flushMicrotasks(6);
  assert.equal(queue.getTask('t2', 'alice')?.status, 'completed');

  // 恢复 t3 -> 放行并完成
  queue.resume('t3', 'alice');
  await flushMicrotasks(4);
  gates.get('t3')?.resolve();
  await flushMicrotasks(6);
  assert.equal(queue.getTask('t3', 'alice')?.status, 'completed');

  queue.clearFinished('alice');
  assert.equal(queue.getSnapshot().length, 0);
});

test('原生离线键与 ExoPlayer 缓存键稳定规范且去特殊字符', () => {
  const id = buildMusicNativeId('user:1/a', 'offline', 'tx:001/abc?x=1');
  assert.match(id, /^[a-zA-Z0-9_.-]+$/);
  assert.ok(id.startsWith('mo_'));
  assert.equal(buildMusicStreamCacheKey('tx:123', 'flac'), 'music:tx:123:flac');
});
