import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { load } from 'cheerio';
import type { ReadingBook, ReadingLibrary } from '../server/shared/reading.js';
import { DownloadPanel } from '../src/components/reading/ReadingTools.js';
import {
  createReadingDownloadQueue,
  type EnqueueReadingDownloadInput,
} from '../src/lib/readingDownloadQueue.js';
import { enableOffline } from '../src/lib/readingOffline.js';

function makeInput(bookId: string, title: string, count = 3): EnqueueReadingDownloadInput {
  const book: ReadingBook = {
    id: bookId,
    title,
    author: '作者',
    kind: 'novel',
    format: 'online',
    count,
  };
  const library: ReadingLibrary = {
    books: [book],
    shelf: [bookId],
    progress: {},
    follows: {},
    episodes: [],
    prefs: {},
  };
  const chapters = Array.from({ length: count }, (_, i) => ({
    key: `ch-${i}`,
    title: `第 ${i + 1} 章`,
  }));
  return {
    owner: 'alice',
    book,
    chapters,
    library,
    startIndex: 0,
    endIndex: count - 1,
  };
}

async function flushMicrotasks(rounds = 8) {
  for (let i = 0; i < rounds; i++) {
    await new Promise(resolve => setImmediate(resolve));
  }
}

test('enableOffline 在无 Service Worker 的环境（如 iOS WKWebView）降级返回 false 而不阻断下载', async () => {
  const ok = await enableOffline();
  assert.equal(ok, false);
});

test('下载队列顺序执行多本任务并触发进度和变更回调', async () => {
  const order: string[] = [];
  const changed: string[] = [];
  const queue = createReadingDownloadQueue(async (input, _signal, _onStatus, onProgress) => {
    order.push(input.book.id);
    onProgress({ completed: 1, total: 2, bytes: 1024, label: '1/2', committed: true });
    await new Promise(resolve => setImmediate(resolve));
    onProgress({ completed: 2, total: 2, bytes: 2048, label: '2/2', committed: true });
  });
  queue.onDownloadsChanged((_owner, bookId) => changed.push(bookId));

  queue.enqueue(makeInput('book-1', '第一本', 2));
  queue.enqueue(makeInput('book-2', '第二本', 2));
  assert.equal(queue.getTask('alice', 'book-1')?.status, 'downloading');
  assert.equal(queue.getTask('alice', 'book-2')?.status, 'queued');

  await flushMicrotasks(10);

  assert.deepEqual(order, ['book-1', 'book-2']);
  assert.equal(queue.getTask('alice', 'book-1')?.status, 'completed');
  assert.equal(queue.getTask('alice', 'book-2')?.status, 'completed');
  assert.ok(changed.includes('book-1'));
  assert.ok(changed.includes('book-2'));

  queue.clearFinished('alice');
  assert.equal(queue.getSnapshot().length, 0);
});

test('暂停后保留任务状态，恢复续传可完成，取消会立即移除并推进后续队列', async () => {
  const gates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
  let runCount = 0;

  const queue = createReadingDownloadQueue(async (input, signal, _onStatus, onProgress) => {
    runCount++;
    const key = `${input.book.id}#${runCount}`;
    const gate = Promise.withResolvers<void>();
    gates.set(key, gate);
    signal.addEventListener('abort', () => gate.reject(new DOMException('已取消', 'AbortError')), { once: true });
    onProgress({ completed: 1, total: 3, bytes: 512, label: '缓存中', committed: true });
    await gate.promise;
    onProgress({ completed: 3, total: 3, bytes: 1536, label: '已完成', committed: true });
  });

  queue.enqueue(makeInput('book-a', '书 A', 3));
  queue.enqueue(makeInput('book-b', '书 B', 3));
  await flushMicrotasks(3);
  assert.equal(queue.getTask('alice', 'book-a')?.status, 'downloading');

  // 暂停 book-a -> 立即触发 book-b 开始
  queue.pause('alice', 'book-a');
  await flushMicrotasks(4);
  assert.equal(queue.getTask('alice', 'book-a')?.status, 'paused');
  assert.equal(queue.getTask('alice', 'book-b')?.status, 'downloading');

  // 取消 book-b -> 从队列移除
  queue.cancel('alice', 'book-b');
  await flushMicrotasks(4);
  assert.equal(queue.getTask('alice', 'book-b'), undefined);

  // 恢复 book-a -> 再次执行并完成
  queue.resume('alice', 'book-a');
  await flushMicrotasks(3);
  assert.equal(queue.getTask('alice', 'book-a')?.status, 'downloading');
  gates.get(`book-a#${runCount}`)?.resolve();
  await flushMicrotasks(4);
  assert.equal(queue.getTask('alice', 'book-a')?.status, 'completed');
});

test('下载异常展示友好错误并支持一键重试，QuotaExceededError 提示空间不足', async () => {
  let attempts = 0;
  const queue = createReadingDownloadQueue(async (_input, _signal, _onStatus, onProgress) => {
    attempts++;
    if (attempts === 1) {
      throw new DOMException('Disk full', 'QuotaExceededError');
    }
    onProgress({ completed: 1, total: 1, bytes: 100, label: '完成', committed: true });
  });

  queue.enqueue(makeInput('book-err', '异常书', 1));
  await flushMicrotasks(5);
  const failed = queue.getTask('alice', 'book-err');
  assert.equal(failed?.status, 'error');
  assert.match(failed?.error || '', /空间不足/);

  queue.retry('alice', 'book-err');
  await flushMicrotasks(5);
  assert.equal(queue.getTask('alice', 'book-err')?.status, 'completed');
});

test('漫画单话图片级子进度实时更新 progress 并在全部已缓存时保留明确摘要', async () => {
  const seenProgress: number[] = [];
  const queue = createReadingDownloadQueue(async (_input, _signal, _onStatus, onProgress) => {
    onProgress({ completed: 0, total: 1, bytes: 204800, progress: 0.3, newlyCached: 0, skipped: 0, label: '正在缓存 1/1 · 图片 3/10' });
    await new Promise(resolve => setImmediate(resolve));
    onProgress({ completed: 0, total: 1, bytes: 614400, progress: 0.7, newlyCached: 0, skipped: 0, label: '正在缓存 1/1 · 图片 7/10' });
    await new Promise(resolve => setImmediate(resolve));
    onProgress({ completed: 1, total: 1, bytes: 0, progress: 1, newlyCached: 0, skipped: 1, label: '所选 1 话均已在本地缓存' });
  });
  queue.subscribe(() => {
    const t = queue.getTask('alice', 'comic-1');
    if (t) seenProgress.push(t.progress);
  });

  const input = makeInput('comic-1', '测试漫画', 1);
  input.book.kind = 'comic';
  queue.enqueue(input);
  await flushMicrotasks(8);

  assert.ok(seenProgress.some(p => p > 0 && p < 1), '应在单话完成前实时上报小数进度');
  const done = queue.getTask('alice', 'comic-1');
  assert.equal(done?.status, 'completed');
  assert.equal(done?.progress, 1);
  assert.equal(done?.skipped, 1);
  assert.equal(done?.label, '所选 1 话均已在本地缓存');
});

test('DownloadPanel 在 SSR 渲染下正常输出入口按钮与已缓存统计', () => {
  const input = makeInput('novel-ssr', '雪国列车', 45);
  const html = renderToStaticMarkup(createElement(
    MemoryRouter,
    null,
    createElement(DownloadPanel, {
      book: input.book,
      chapters: input.chapters,
      library: input.library,
      item: {
        book: input.book,
        chapters: input.chapters.map((c, i) => ({ key: c.key ?? String(i), title: c.title })),
        sizes: { 'ch-0': 4096, 'ch-1': 8192 },
      },
    }),
  ));
  const $ = load(html);
  assert.match($('.rd-download button').first().text(), /离线缓存/);
  assert.match($('.rd-download a').first().text(), /已缓存 2 章/);
});
