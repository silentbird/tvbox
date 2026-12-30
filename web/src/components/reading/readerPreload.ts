import { useSyncExternalStore } from 'react';
import { queryOptions, useQueries } from '@tanstack/react-query';
import type { OnlineChapter, ReadingBook, ReadingLibrary } from '../../../server/shared/reading';
import { accountFetch } from '../../lib/accountSession';
import { clientCache, getCachePrefs } from '../../lib/clientCache';
import {
  canUseNativeShellForComics,
  prepareChapterDirectPages,
  shouldRequestComicSourcePages,
} from '../../lib/directPlayExtension';
import { readingRequest, type Chapter } from '../../lib/readingApi';
import { cacheKey, readerId } from '../../lib/readingOffline';
import { firstPage, readerPreloadTarget } from '../../lib/readerLayout';
import { shouldSkipBackgroundIdlePrefetch } from '../../lib/routePrefetch';

// 目录尚未返回时，先按路由中的序号取首章。临时结果不能直接写入正式章节缓存。
export function openingQuery(owner: string, id: string, index: number) {
  return queryOptions({
    queryKey: ['online-chapter', owner, id, 'opening', index],
    queryFn: async ({ client }): Promise<OnlineChapter> => {
      const extParam = shouldRequestComicSourcePages() ? '&ext=1' : '';
      const raw: OnlineChapter = await (await readingRequest('chapters/' + id + '/' + index + '?opening=1&download=1' + extParam)).json();
      const data = await prepareChapterDirectPages(raw);
      // 直达漫画时首图可与书库并行下载，章节仍须通过目录键校验才会展示。
      if (data.pages?.length && data.chapterKey && canPreload() && owner === readerId()) {
        const saved = client.getQueryData<ReadingLibrary>(['reading-library', owner])?.progress[id];
        const page = firstPage(saved?.chapter === index ? saved.offset : 0, data.pages.length, 1);
        const directUrl = data.directPages?.[page];
        if (directUrl && data.directCors) {
          void client.prefetchQuery(pageQuery(owner, directUrl, true, true));
        } else if (!directUrl && !(canUseNativeShellForComics() && data.sourcePages?.[page])) {
          void client.prefetchQuery(pageQuery(owner, data.pages[page], true));
        }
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
      const chKey = cacheKey(chapter, index);
      const canAutoCache = typeof indexedDB !== 'undefined' && getCachePrefs().readingAutoEnabled;
      if (canAutoCache && !prefer && !skip.length) {
        const cached = await clientCache.read<OnlineChapter>('reading-auto', `ch:${id}:${chKey}`, { owner });
        if (cached?.data?.text && !cached.data.pages?.length) {
          return cached.data;
        }
      }
      if (chapter.key && !prefer && !skip.length) {
        const opening = openingQuery(owner, id, index);
        const state = ctx.client.getQueryState(opening.queryKey);
        if (state && state.status !== 'error') {
          const early = await ctx.client.ensureQueryData(opening).catch(() => undefined);
          // 追更可能使章节序号发生变化，只有目录键一致才复用。
          if (early?.chapterKey === chapter.key) {
            if (canAutoCache && early.text && !early.pages?.length) {
              void clientCache.write('reading-auto', `ch:${id}:${chKey}`, early, { owner });
            }
            return early;
          }
        }
      }
      const params = new URLSearchParams({ prefer, skip: skip.join(',') });
      if (chapter.key) params.set('key', chapter.key);
      // Speculative reads must not change the account's preferred source.
      if (preload) params.set('download', '1');
      if (shouldRequestComicSourcePages()) params.set('ext', '1');
      const raw: OnlineChapter = await (await readingRequest('chapters/' + id + '/' + index + '?' + params, { signal: preload ? undefined : ctx.signal })).json();
      const fetched = await prepareChapterDirectPages(raw);
      if (canAutoCache && fetched?.text && !fetched.pages?.length) {
        void clientCache.write('reading-auto', `ch:${id}:${chKey}`, fetched, { owner });
      }
      return fetched;
    },
    gcTime: 120000, staleTime: 15 * 60_000, retry: false,
  });
}

export function pageQuery(owner: string, url: string, preload = false, direct = false) {
  return queryOptions({
    queryKey: ['comic-page', owner, url],
    queryFn: async ctx => {
      const signal = preload ? undefined : ctx.signal;
      const res = direct
        ? await fetch(url, { mode: 'cors', referrerPolicy: 'no-referrer', signal })
        : await accountFetch(url, { signal });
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
export function ReaderPreload({ book, chapter, index, pages = [], directPages = [], directCors = false, sourcePages = [], offset = 0 }: {
  book: ReadingBook; chapter?: Chapter; index: number; pages?: string[];
  directPages?: (string | null)[]; directCors?: boolean;
  sourcePages?: ({ url: string; referer?: string } | null)[]; offset?: number;
}) {
  const owner = readerId();
  const nativeComic = canUseNativeShellForComics();
  const target = useSyncExternalStore(subscribe, () => readerPreloadTarget({
    title: chapter?.title, offline: !navigator.onLine, hidden: document.hidden, saveData: shouldSkipBackgroundIdlePrefetch(),
  }), () => 'none');
  const queries = target === 'chapter' && book.format === 'online' && chapter
    ? [chapterQuery(owner, book.id, chapter, index, '', [], true)] : [];
  const [next] = useQueries({ queries });
  const count = book.format === 'pepper' && chapter && 'pages' in chapter && typeof chapter.pages === 'number'
    ? chapter.pages : next?.data?.pages?.length ?? 0;
  const first = firstPage(offset, count, 1);
  const currentTargets = pages.flatMap((url, idx) => {
    const directUrl = directPages[idx];
    if (directUrl) return directCors ? [{ url: directUrl, direct: true }] : [];
    if (nativeComic && sourcePages[idx]) return [];
    return [{ url, direct: false }];
  });
  const headTargets = book.format === 'pepper'
    ? [first, first + 1].filter(i => i < count).map(i => ({ url: '/api/reading/pepper/' + index + '/' + i, direct: false }))
    : (next?.data?.pages?.slice(first, first + 2) ?? []).flatMap((url, idx) => {
        const directUrl = next?.data?.directPages?.[first + idx];
        if (directUrl) return next?.data?.directCors ? [{ url: directUrl, direct: true }] : [];
        if (nativeComic && next?.data?.sourcePages?.[first + idx]) return [];
        return [{ url, direct: false }];
      });
  const preloadItems = target === 'chapter' ? [...currentTargets, ...headTargets] : currentTargets;
  useQueries({ queries: target === 'none' ? [] : preloadItems.map(item => pageQuery(owner, item.url, true, item.direct)) });
  return null;
}
