import { useSyncExternalStore } from 'react';
import { queryOptions, useQueries } from '@tanstack/react-query';
import type { OnlineChapter, ReadingBook, ReadingLibrary } from '../../../server/shared/reading';
import { accountFetch } from '../../lib/accountSession';
import { readingRequest, type Chapter } from '../../lib/readingApi';
import { cacheKey, readerId } from '../../lib/readingOffline';
import { firstPage, readerPreloadTarget } from '../../lib/readerLayout';
import { shouldSkipBackgroundIdlePrefetch } from '../../lib/routePrefetch';

// 目录尚未返回时，先按路由中的序号取首章。临时结果不能直接写入正式章节缓存。
export function openingQuery(owner: string, id: string, index: number) {
  return queryOptions({
    queryKey: ['online-chapter', owner, id, 'opening', index],
    queryFn: async ({ client }): Promise<OnlineChapter> => {
      const data: OnlineChapter = await (await readingRequest('chapters/' + id + '/' + index + '?opening=1&download=1')).json();
      // 直达漫画时首图可与书库并行下载，章节仍须通过目录键校验才会展示。
      if (data.pages?.length && data.chapterKey && canPreload() && owner === readerId()) {
        const saved = client.getQueryData<ReadingLibrary>(['reading-library', owner])?.progress[id];
        const page = firstPage(saved?.chapter === index ? saved.offset : 0, data.pages.length, 1);
        void client.prefetchQuery(pageQuery(owner, data.pages[page], true));
      }
      return data;
    },
    meta: { preload: true }, staleTime: 10_000, gcTime: 10_000, retry: false,
  });
}

export function chapterQuery(owner: string, id: string, chapter: Chapter, index: number,
  prefer = '', skip: string[] = [], preload = false) {
  return queryOptions({
    queryKey: ['online-chapter', owner, id, cacheKey(chapter, index), prefer, skip],
    meta: { preload },
    queryFn: async (ctx): Promise<OnlineChapter> => {
      if (chapter.key && !prefer && !skip.length) {
        const opening = openingQuery(owner, id, index);
        const state = ctx.client.getQueryState(opening.queryKey);
        if (state && state.status !== 'error') {
          const early = await ctx.client.ensureQueryData(opening).catch(() => undefined);
          // 追更可能使章节序号发生变化，只有目录键一致才复用。
          if (early?.chapterKey === chapter.key) return early;
        }
      }
      const params = new URLSearchParams({ prefer, skip: skip.join(',') });
      if (chapter.key) params.set('key', chapter.key);
      // Speculative reads must not change the account's preferred source.
      if (preload) params.set('download', '1');
      return (await readingRequest('chapters/' + id + '/' + index + '?' + params, { signal: preload ? undefined : ctx.signal })).json();
    },
    gcTime: 120000, staleTime: 15 * 60_000, retry: false,
  });
}

export function pageQuery(owner: string, url: string, preload = false) {
  return queryOptions({
    queryKey: ['comic-page', owner, url],
    queryFn: async ctx => {
      const res = await accountFetch(url, { signal: preload ? undefined : ctx.signal });
      if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) throw Error('图片加载失败');
      return res.blob();
    },
    gcTime: 45000, staleTime: Infinity, retry: false,
  });
}

function subscribe(onChange: () => void) {
  const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
  document.addEventListener('visibilitychange', onChange);
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  connection?.addEventListener('change', onChange);
  return () => {
    document.removeEventListener('visibilitychange', onChange);
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
    connection?.removeEventListener('change', onChange);
  };
}

function canPreload() {
  return navigator.onLine && !document.hidden && !shouldSkipBackgroundIdlePrefetch();
}

export function usePreloadAllowed() {
  return useSyncExternalStore(subscribe, canPreload, () => false);
}

// 只订阅目标章节和附近画页，长时间阅读也不会让下一章被回收。
// 预读不消费 ctx.signal，切章时旧组件卸载，新的阅读页仍能接手在途请求。
export function ReaderPreload({ book, chapter, index, pages = [], offset = 0 }: {
  book: ReadingBook; chapter?: Chapter; index: number; pages?: string[]; offset?: number;
}) {
  const owner = readerId();
  const target = useSyncExternalStore(subscribe, () => readerPreloadTarget({
    title: chapter?.title, offline: !navigator.onLine, hidden: document.hidden, saveData: shouldSkipBackgroundIdlePrefetch(),
  }), () => 'none');
  const queries = target === 'chapter' && book.format === 'online' && chapter
    ? [chapterQuery(owner, book.id, chapter, index, '', [], true)] : [];
  const [next] = useQueries({ queries });
  const count = book.format === 'pepper' && chapter && 'pages' in chapter && typeof chapter.pages === 'number'
    ? chapter.pages : next?.data?.pages?.length ?? 0;
  const first = firstPage(offset, count, 1);
  const head = book.format === 'pepper'
    ? [first, first + 1].filter(i => i < count).map(i => '/api/reading/pepper/' + index + '/' + i)
    : next?.data?.pages?.slice(first, first + 2) ?? [];
  const urls = target === 'chapter' ? [...pages, ...head] : pages;
  useQueries({ queries: target === 'none' ? [] : urls.map(url => pageQuery(owner, url, true)) });
  return null;
}
