import { useEffect } from 'react';
import { queryOptions, useQueryClient } from '@tanstack/react-query';
import type { OnlineChapter, ReadingBook } from '../../../server/shared/reading';
import { accountFetch } from '../../lib/accountSession';
import { readingRequest, type Chapter } from '../../lib/readingApi';
import { cacheKey } from '../../lib/readingOffline';
import { shouldWarmChapter } from '../../lib/readerLayout';
import { shouldSkipBackgroundIdlePrefetch } from '../../lib/routePrefetch';

export function chapterQuery(owner: string, id: string, chapter: Chapter, index: number,
  prefer = '', skip: string[] = [], preload = false) {
  return queryOptions({
    queryKey: ['online-chapter', owner, id, cacheKey(chapter, index), prefer, skip],
    queryFn: async ({ signal }): Promise<OnlineChapter> => {
      const params = new URLSearchParams({ prefer, skip: skip.join(',') });
      if (chapter.key) params.set('key', chapter.key);
      // Speculative reads must not change the account's preferred source.
      if (preload) params.set('download', '1');
      return (await readingRequest('chapters/' + id + '/' + index + '?' + params, { signal })).json();
    },
    gcTime: 120000, staleTime: 120000, retry: false,
  });
}

export function pageQuery(owner: string, url: string) {
  return queryOptions({
    queryKey: ['comic-page', owner, url],
    queryFn: async ({ signal }) => {
      const res = await accountFetch(url, { signal });
      if (!res.ok || !res.headers.get('content-type')?.startsWith('image/')) throw Error('图片加载失败');
      return res.blob();
    },
    gcTime: 45000, staleTime: 45000, retry: false,
  });
}

export function useReaderPreload(owner: string, book: ReadingBook, chapters: Chapter[], current: number,
  offline: boolean, nearEnd: boolean, nextPages: string[]) {
  const client = useQueryClient();
  const next = chapters[current + 1];
  const first = nextPages[0], second = nextPages[1];
  useEffect(() => {
    if (offline || (!nearEnd && !first)) return;
    let disposed = false;
    const allowed = () => !disposed && navigator.onLine && !document.hidden && !shouldSkipBackgroundIdlePrefetch();
    const pending: (readonly unknown[])[] = [];
    async function warmImages(urls: (string | undefined)[]) {
      for (const url of urls) {
        if (!url || !allowed()) break;
        const options = pageQuery(owner, url);
        pending.push(options.queryKey);
        await client.prefetchQuery(options);
      }
    }
    async function start() {
      if (!allowed()) return;
      await warmImages([first, second]);
      if (!allowed() || !nearEnd || !next) return;
      if (book.format === 'pepper') {
        const path = '/api/reading/pepper/' + (current + 1) + '/';
        await warmImages([path + '0', path + '1']);
      } else if (book.format === 'online') {
        const options = chapterQuery(owner, book.id, next, current + 1, '', [], true);
        pending.push(options.queryKey);
        await client.prefetchQuery(options);
        const data = client.getQueryData(options.queryKey);
        if (data?.pages) await warmImages(data.pages.slice(0, 2));
      }
    }
    const pause = () => {
      for (const queryKey of pending) void client.cancelQueries({ queryKey, type: 'inactive', exact: true });
    };
    const onVisibility = () => { if (document.hidden) pause(); else void start(); };
    const timer = window.setTimeout(() => void start(), 450);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('offline', pause);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('offline', pause);
      // A page being turned to may still be in flight. Keep that request reusable.
      window.setTimeout(pause, 0);
    };
  }, [owner, book.id, book.format, client, current, offline, next, nearEnd, first, second]);
}

export function warmNearEnd(offset: number, remaining: number, next: Chapter | undefined, offline: boolean) {
  return shouldWarmChapter({ offset, remaining, title: next?.title, offline,
    hidden: document.hidden, saveData: shouldSkipBackgroundIdlePrefetch() });
}
