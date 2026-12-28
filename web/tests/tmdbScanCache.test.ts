import assert from 'node:assert/strict';
import { setTimeout as schedule } from 'node:timers';
import { setImmediate } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { api } from '../src/lib/api';
import { tmdbScanManager } from '../src/lib/tmdbScanManager';
import type { SourceStoreEntry, VodMetadata } from '../src/lib/types';

const title = '喜人奇妙夜';
const oldHit = { siteKey: 'slow', vodId: 'old', vodName: title + '第三季' };
const source = {
  id: 'fast|ok', siteKey: 'fast', siteName: '高清片库', confidence: 'sure' as const, reason: null,
  vodInfo: {
    siteKey: 'fast', vod_id: 'ok', vod_name: title + '第三季',
    sources: [{ flag: '高清', episodes: [{ name: '第1期', url: 'ep-1' }] }],
  },
};

function cachedEntry(): SourceStoreEntry {
  return {
    keyword: title, date: Date.now(), siteCount: 20,
    hits: [
      { siteKey: 'fast', vodId: 'ok', vodName: title + '第三季' },
      oldHit,
      { siteKey: 'other', vodId: 'four', vodName: title + '第四季' },
    ],
    seasons: { 3: [source] },
    selectedBySeason: { 3: { sourceId: 'fast|ok', flagIdx: 0 } },
  };
}

function setup(t: TestContext, tmdbId: number, entry: SourceStoreEntry | null) {
  // 允许进程在空闲会话的自动回收定时器到期前退出。
  t.mock.method(globalThis, 'setTimeout', (...args: Parameters<typeof schedule>) => schedule(...args).unref());
  const workKey = 'tv_' + tmdbId;
  const batches: string[][] = [];
  const saves: SourceStoreEntry[] = [];
  t.mock.method(api, 'saveSourceSelection', async () => ({ ok: true }));
  t.mock.method(api, 'getSourceCache', async () => ({ entry }));
  t.mock.method(api, 'getTmdbScanStatus', async () => ({ job: null }));
  t.mock.method(api, 'batchSpiderDetails', async function* (targets: Array<{ vodId: string }>) {
    batches.push(targets.map(item => item.vodId));
    yield [];
  });
  t.mock.method(api, 'saveSourceCache', async (_type: string, _id: number, data: SourceStoreEntry) => {
    saves.push(data);
    return { entry: data };
  });
  const work = { mediaType: 'tv' as const, tmdbId, season: 3, title };
  const sync = (season = 3, preferKey?: string) => {
    const meta: VodMetadata = {
      mediaType: 'tv', title, tmdbID: tmdbId, genres: [], season, imageBase: '',
      episodes: [{ number: 1, name: '第1期' }], specials: [], seasons: [], cast: [],
    };
    tmdbScanManager.syncContext({
      ...work, season, preferKey, keyword: title, meta,
      matchTarget: { mediaType: 'tv', season, titles: [title], year: null, episodeCount: 1 },
    });
  };
  return { work, workKey, sync, batches, saves, snapshot: () => tmdbScanManager.getSnapshot(workKey) };
}

test('本季已有可播缓存时，打开详情直接复用，不再补查旧候选或回写原缓存', async t => {
  const ctx = setup(t, 301, cachedEntry());
  tmdbScanManager.ensureHydrated(ctx.work);
  await setImmediate();
  ctx.sync();
  assert.equal(ctx.snapshot()?.resolvedCount, 1);
  assert.equal(ctx.snapshot()?.loadingDetailBatches, 0);
  assert.deepEqual(ctx.batches, []);
  assert.equal(tmdbScanManager.getSavedEntry(ctx.workKey)?.selectedBySeason?.['3'].sourceId, 'fast|ok');
  await setImmediate();
  assert.equal(ctx.saves.length, 0);
});

test('慢任务状态不阻塞已有缓存，返回时也不覆盖新选的线路', async t => {
  const ctx = setup(t, 302, cachedEntry());
  const status = Promise.withResolvers<{ job: null }>();
  t.mock.method(api, 'getTmdbScanStatus', () => status.promise);
  try {
    tmdbScanManager.ensureHydrated(ctx.work);
    await setImmediate();
    assert.equal(ctx.snapshot()?.cacheHydrated, true);
    assert.equal(tmdbScanManager.getDetailCache(ctx.workKey)?.get('fast|ok')?.info.vod_id, 'ok');
    tmdbScanManager.persistSelection(ctx.workKey, '3', { sourceId: 'fast|ok', flagIdx: 1 });
  } finally {
    status.resolve({ job: null });
  }
  await setImmediate();
  assert.equal(tmdbScanManager.getSavedEntry(ctx.workKey)?.selectedBySeason?.['3'].flagIdx, 1);
});

test('没有缓存时需等后台任务状态返回后再决定是否发起全站扫描', async t => {
  const ctx = setup(t, 303, null);
  const status = Promise.withResolvers<{ job: null }>();
  t.mock.method(api, 'getTmdbScanStatus', () => status.promise);
  tmdbScanManager.ensureHydrated(ctx.work);
  await setImmediate();
  assert.equal(ctx.snapshot()?.cacheHydrated, false);
  status.resolve({ job: null });
  await setImmediate();
  assert.equal(ctx.snapshot()?.cacheHydrated, true);
  assert.equal(ctx.snapshot()?.hasSearchedSites, false);
});

test('新带入的搜索结果和未缓存季仍获取详情，补查全失败不重复上传', async t => {
  const ctx = setup(t, 304, cachedEntry());
  tmdbScanManager.ensureHydrated({
    ...ctx.work, routeCandidates: [{ sourceKey: 'fresh', vod_id: 'new', vod_name: title + '第三季' }],
  });
  await setImmediate();
  ctx.sync();
  await setImmediate();
  ctx.sync(4);
  await setImmediate();
  assert.deepEqual(ctx.batches, [['new'], ['four']]);
  assert.equal(ctx.saves.length, 0);
});

test('没有可播的精准缓存时仍尝试加载', async t => {
  const sample = cachedEntry();
  sample.seasons['3'] = [];
  const ctx = setup(t, 305, sample);
  tmdbScanManager.ensureHydrated(ctx.work);
  await setImmediate();
  ctx.sync();
  await setImmediate();
  assert.deepEqual(ctx.batches.flat().sort(), ['ok', 'old']);
  assert.equal(ctx.saves.length, 0);
});

test('用户指定的未缓存站点优先于已缓存的普通站点', async t => {
  const ctx = setup(t, 306, cachedEntry());
  tmdbScanManager.ensureHydrated({ ...ctx.work, preferKey: 'slow|old' });
  await setImmediate();
  ctx.sync(3, 'slow|old');
  await setImmediate();
  assert.deepEqual(ctx.batches, [['old']]);
});

test('迟到的空闲任务状态不再次刷新已展示的线路', async t => {
  const ctx = setup(t, 307, cachedEntry());
  const status = Promise.withResolvers<{ job: null }>();
  t.mock.method(api, 'getTmdbScanStatus', () => status.promise);
  tmdbScanManager.ensureHydrated(ctx.work);
  await setImmediate();
  ctx.sync();
  const ready = ctx.snapshot();
  assert.equal(ready?.resolvedCount, 1);
  status.resolve({ job: null });
  await setImmediate();
  assert.strictEqual(ctx.snapshot(), ready);
});

for (const reenter of [false, true]) {
  test(`${reenter ? '返回详情' : '首次打开'}时过期的后台任务响应不能抢回用户刚手动发起的新检索`, async t => {
    const ctx = setup(t, reenter ? 309 : 308, cachedEntry());
    if (reenter) {
      tmdbScanManager.ensureHydrated(ctx.work);
      await setImmediate();
    }
    const status = Promise.withResolvers<object>();
    t.mock.method(api, 'getTmdbScanStatus', () => status.promise);
    t.mock.method(api, 'startTmdbScan', () => new Promise(() => {}));
    tmdbScanManager.ensureHydrated(ctx.work);
    await setImmediate();
    ctx.sync();
    tmdbScanManager.startFullScan({
      ...ctx.work, keyword: '新片名', reset: true, meta: null,
      matchTarget: { mediaType: 'tv', season: 3, titles: [title], year: null, episodeCount: 1 },
    });
    status.resolve({ job: { state: 'searching', mode: 'full', startedAt: 10, keyword: '旧片名' } });
    await setImmediate();
    assert.equal(ctx.snapshot()?.keyword, '新片名');
    assert.equal(ctx.snapshot()?.searchingSites, true);
    assert.equal(ctx.snapshot()?.candidates.length, 0);
  });
}

test('普通进度通知复用关键词，补搜新词时才触发线路重排且不改旧快照', async t => {
  const ctx = setup(t, 310, cachedEntry());
  t.mock.method(api, 'startTmdbScan', () => new Promise(() => {}));
  tmdbScanManager.ensureHydrated(ctx.work);
  await setImmediate();
  ctx.sync();
  const words = ctx.snapshot()?.extraMatchedKeywords;
  tmdbScanManager.dismissToast(ctx.workKey);
  assert.strictEqual(ctx.snapshot()?.extraMatchedKeywords, words);
  tmdbScanManager.startSupplementScan({
    ...ctx.work, keyword: '关键词', extraKeywords: ['别名'], meta: null,
    matchTarget: { mediaType: 'tv', season: 3, titles: [title], year: null, episodeCount: 1 },
  });
  assert.deepEqual(words, []);
  assert.deepEqual(ctx.snapshot()?.extraMatchedKeywords, ['关键词', '别名']);
});
