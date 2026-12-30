/// <reference types="vite/client" />
import { accountFetch, currentAccount, offlineAccount } from './accountSession';
import {
  canUseNativeShellForComics,
  prepareChapterDirectPages,
  resolveComicNativePageUrl,
  shouldRequestComicSourcePages,
} from './directPlayExtension';
import { readingRequest, type Chapter } from './readingApi';
import { isRichEbookFormat, type OnlineChapter, type ReadingBook, type ReadingLibrary, type ReadingProgress } from '../../server/shared/reading';
import { getBookBlob } from './readingApi';
import { queryOptions } from '@tanstack/react-query';

export interface Download {
  book: ReadingBook;
  chapters: { key: string; title: string; href?: string; level?: number }[];
  sizes: Record<string, number>;
  episodes?: ReadingLibrary['episodes'];
  progress?: ReadingProgress;
  hasRawFile?: boolean;
}
export interface LocalChapter {
  text?: string;
  pages?: Blob[];
  file?: Blob;
  source?: string;
  url?: string;
}

export function readerId() {
  return currentAccount()?.id || offlineAccount() || 'local';
}

const stores = ['books', 'chapters'];
let database: Promise<IDBDatabase> | undefined;
function open() {
  if (!database) database = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('cinebox-reading', 1);
    request.onupgradeneeded = () => { for (const name of stores) request.result.createObjectStore(name); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return database;
}

function result<T>(req: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function downloads(owner: string): Promise<Download[]> {
  const db = await open();
  return result(db.transaction('books').objectStore('books').getAll(IDBKeyRange.bound([owner], [owner, []])));
}

export async function localChapter(owner: string, id: string, key: string): Promise<LocalChapter | undefined> {
  const db = await open();
  return result(db.transaction('chapters').objectStore('chapters').get([owner, id, key]));
}

export async function localRawFile(owner: string, id: string): Promise<Blob | undefined> {
  const rec = await localChapter(owner, id, '__raw__');
  return rec?.file;
}

export function ebookFileQuery(owner: string, id: string, offline: boolean) {
  return queryOptions({
    queryKey: ['reading-raw-file', owner, id, offline ? 'offline' : 'online'],
    queryFn: async () => {
      if (!offline) return getBookBlob(id);
      const blob = await localRawFile(owner, id);
      if (!blob) throw new Error('本机尚未缓存这本电子书');
      return blob;
    },
    networkMode: offline ? 'always' : 'online',
    staleTime: Infinity, gcTime: 120000, retry: false,
  });
}

async function write(fn: (books: IDBObjectStore, chapters: IDBObjectStore) => void) {
  const db = await open();
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error || Error('无法保存，请检查设备剩余空间'));
    try { fn(tx.objectStore('books'), tx.objectStore('chapters')); }
    catch (error) { tx.abort(); reject(error); }
  });
}

export async function clearDownload(owner: string, id: string) {
  await write((books, chapters) => {
    books.delete([owner, id]);
    chapters.delete(IDBKeyRange.bound([owner, id], [owner, id, []]));
  });
  localStorage.removeItem(progressKey(owner, id));
}

export const progressKey = (owner: string, id: string) => 'rd-position:' + owner + ':' + id;
type LocalPosition = ReadingProgress & { key?: string; pending?: boolean };
export function localPosition(owner: string, id: string, item?: Download): LocalPosition | null {
  try {
    const pos: LocalPosition | null = JSON.parse(localStorage.getItem(progressKey(owner, id)) || 'null');
    if (pos?.key && item) pos.chapter = item.chapters.findIndex(c => c.key === pos.key);
    return pos;
  } catch { return null; }
}

export async function syncPositions(owner: string, library: ReadingLibrary) {
  for (const book of library.books) {
    const key = progressKey(owner, book.id);
    const position = localPosition(owner, book.id);
    if (!position?.pending) continue;
    try {
      const res = await readingRequest('books/' + book.id, { method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...position, offlineAt: position.updated }) });
      const confirmed: ReadingProgress = await res.json();
      if (localPosition(owner, book.id)?.updated === position.updated) {
        localStorage.setItem(key, JSON.stringify({ ...confirmed, key: position.key }));
        library.progress[book.id] = confirmed;
        const follow = library.follows[book.id];
        if (follow) follow.unread = follow.unread.filter(i => i !== confirmed.chapter);
      }
    } catch { /* 网络中断时保留进度，下一次加载书库再同步。 */ }
  }
  return library;
}

export interface DownloadProgressInfo {
  completed: number;
  total: number;
  bytes: number;
  label: string;
  /** Fractional overall progress in [0, 1], including within-chapter comic image progress. */
  progress?: number;
  /** Number of chapters newly written in this run. */
  newlyCached?: number;
  /** Number of chapters skipped because they were already cached locally. */
  skipped?: number;
  committed?: boolean;
  swReady?: boolean;
}

export async function offlineStorageSummary(owner: string): Promise<{
  books: number;
  chapters: number;
  bytes: number;
}> {
  if (typeof indexedDB === 'undefined') return { books: 0, chapters: 0, bytes: 0 };
  try {
    const list = await downloads(owner);
    let chapters = 0;
    let bytes = 0;
    for (const item of list) {
      const vals = Object.values(item.sizes);
      chapters += vals.length;
      for (const v of vals) bytes += Math.max(0, v);
    }
    return { books: list.length, chapters, bytes };
  } catch {
    return { books: 0, chapters: 0, bytes: 0 };
  }
}

let ready: Promise<boolean> | undefined;
export function enableOffline(): Promise<boolean> {
  if (!import.meta.env?.PROD) return Promise.resolve(false);
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    // iOS WKWebView / 局域网 HTTP 等无 Service Worker 环境降级为纯 IndexedDB 离线缓存，不再阻断下载。
    return Promise.resolve(false);
  }
  return ready ??= Promise.race([
    navigator.serviceWorker.register('/reading-worker.js').then(async registration => {
      const worker = registration.installing;
      if (worker) await new Promise<void>((resolve, reject) => {
        const check = () => {
          if (worker.state === 'activated') resolve();
          if (worker.state === 'redundant') reject(Error('离线页面安装失败，请刷新后重试'));
        };
        worker.addEventListener('statechange', check);
        check();
      });
      await navigator.serviceWorker.ready;
      return true;
    }),
    new Promise<boolean>(resolve => setTimeout(() => resolve(false), 12000)),
  ]).catch(() => {
    ready = undefined;
    return false;
  });
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
  await new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('已取消', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function withTransientRetry<T>(
  fn: () => Promise<T>,
  signal: AbortSignal,
  retries = 2,
): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (signal.aborted) throw new DOMException('已取消', 'AbortError');
      if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'QuotaExceededError')) {
        throw err;
      }
      if (attempt >= retries) throw err;
      attempt++;
      await sleepWithAbort(attempt === 1 ? 600 : 1500, signal);
    }
  }
}

function shortChapterTitle(title?: string): string {
  const clean = (title || '').trim();
  if (!clean) return '';
  return clean.length > 22 ? clean.slice(0, 21) + '…' : clean;
}

const COMIC_IMAGE_CONCURRENCY = 3;

export const cacheKey = (chapter: Chapter, index: number) => chapter.key ?? String(index);
export async function downloadRange(
  owner: string,
  book: ReadingBook,
  chapters: Chapter[],
  library: ReadingLibrary,
  start: number,
  end: number,
  signal: AbortSignal,
  status: (message: string) => void,
  onProgress?: (info: DownloadProgressInfo) => void,
) {
  // 离线页面 Service Worker 注册放后台并行，绝不阻塞 IndexedDB 章节与图片下载。
  let swReady = false;
  void enableOffline().then(ok => { swReady = ok; });

  const isRich = isRichEbookFormat(book.format);
  const unit = book.kind === 'novel' ? '章' : book.format === 'online' || book.format === 'pepper' ? '话' : '页';
  if (!isRich && chapters.length === 0) {
    throw Error('暂无可缓存的章节目录');
  }

  const safeStart = Math.max(0, Math.min(start, Math.max(0, chapters.length - 1)));
  const safeEnd = Math.max(safeStart, Math.min(end, Math.max(0, chapters.length - 1)));
  const totalCount = isRich ? 1 : safeEnd - safeStart + 1;

  const initMsg = isRich ? '正在准备缓存完整电子书…' : `正在检查本地缓存（共 ${totalCount} ${unit}）…`;
  status(initMsg);
  onProgress?.({ completed: 0, total: totalCount, bytes: 0, progress: 0, newlyCached: 0, skipped: 0, label: initMsg, swReady });

  const previous = (await downloads(owner)).find(item => item.book.id === book.id);
  const meta: Download = {
    book, chapters: chapters.map((c, i) => ({ title: c.title, key: cacheKey(c, i), href: c.href, level: c.level })),
    episodes: book.format === 'pepper' ? library.episodes : undefined,
    progress: library.progress[book.id], sizes: { ...previous?.sizes },
    hasRawFile: previous?.hasRawFile,
  };
  let accumulatedBytes = 0;

  // Rich ebooks (EPUB/MOBI/AZW3/KF8/FB2) are cached as a single original file so foliate-js renders them offline with images & formatting intact.
  if (isRich) {
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const msg = '正在下载完整电子书文件…';
    status(msg);
    onProgress?.({ completed: 0, total: 1, bytes: 0, progress: 0.12, newlyCached: 0, skipped: 0, label: msg, swReady });
    const blob = await withTransientRetry(() => getBookBlob(book.id), signal);
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    meta.hasRawFile = true;
    meta.sizes.__raw__ = blob.size;
    for (let i = 0; i < meta.chapters.length; i++) {
      meta.sizes[meta.chapters[i].key] = meta.sizes[meta.chapters[i].key] || 1;
    }
    await write((books, contents) => {
      contents.put({ file: blob }, [owner, book.id, '__raw__']);
      books.put(meta, [owner, book.id]);
    });
    onProgress?.({
      completed: 1,
      total: 1,
      bytes: blob.size,
      progress: 1,
      newlyCached: 1,
      skipped: 0,
      label: '已缓存完整电子书',
      committed: true,
      swReady,
    });
    return;
  }
  // TXT and built-in classics already have all text in memory. Avoid rewriting
  // a potentially thousands-of-entries directory for every individual paragraph group.
  if (book.kind === 'novel' && book.format !== 'online') {
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const msg = `正在写入 ${totalCount} ${unit}到本地…`;
    status(msg);
    onProgress?.({ completed: 0, total: totalCount, bytes: 0, progress: 0.15, newlyCached: 0, skipped: 0, label: msg, swReady });
    let rawTxt: Blob | undefined;
    if (book.format === 'txt' && !previous?.hasRawFile) {
      try { rawTxt = await getBookBlob(book.id); } catch { /* chapters still cached below */ }
    }
    let newlyCached = 0;
    let skipped = 0;
    await write((books, contents) => {
      if (rawTxt) {
        meta.hasRawFile = true;
        contents.put({ file: rawTxt }, [owner, book.id, '__raw__']);
      }
      for (let i = safeStart; i <= safeEnd; i++) {
        const key = meta.chapters[i].key;
        if (meta.sizes[key]) {
          skipped++;
          continue;
        }
        const text = chapters[i].text!;
        const size = new Blob([text]).size;
        meta.sizes[key] = size;
        accumulatedBytes += size;
        newlyCached++;
        contents.put({ text }, [owner, book.id, key]);
      }
      books.put(meta, [owner, book.id]);
    });
    const finalLabel = newlyCached === 0 && skipped > 0
      ? `所选 ${totalCount} ${unit}均已在本地缓存`
      : skipped > 0
        ? `缓存完成 · 新增 ${newlyCached} ${unit}（跳过 ${skipped} ${unit}）`
        : `缓存完成 · 共 ${newlyCached} ${unit}`;
    onProgress?.({
      completed: totalCount,
      total: totalCount,
      bytes: accumulatedBytes,
      progress: 1,
      newlyCached,
      skipped,
      label: finalLabel,
      committed: newlyCached > 0 || !!rawTxt,
      swReady,
    });
    return;
  }

  let doneCount = 0;
  let newlyCached = 0;
  let skipped = 0;
  for (let i = safeStart; i <= safeEnd; i++) {
    const key = meta.chapters[i].key;
    const titleHint = shortChapterTitle(chapters[i]?.title);
    if (meta.sizes[key]) {
      doneCount++;
      skipped++;
      const skipLabel = `已缓存，跳过 ${doneCount}/${totalCount}` + (titleHint ? ` · ${titleHint}` : '');
      onProgress?.({
        completed: doneCount,
        total: totalCount,
        bytes: accumulatedBytes,
        progress: doneCount / totalCount,
        newlyCached,
        skipped,
        label: skipLabel,
        swReady,
      });
      continue;
    }
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const stepPrefix = `正在缓存 ${doneCount + 1}/${totalCount}`;
    const label = titleHint ? `${stepPrefix} · ${titleHint}` : stepPrefix;
    status(label);
    onProgress?.({
      completed: doneCount,
      total: totalCount,
      bytes: accumulatedBytes,
      progress: (doneCount + 0.05) / totalCount,
      newlyCached,
      skipped,
      label,
      swReady,
    });
    const chapter = chapters[i];
    const data: LocalChapter = {};
    let urls: string[] | undefined;
    let directPages: (string | null)[] | undefined;
    let sourcePages: OnlineChapter['sourcePages'];
    let directCors = false;
    if (book.format === 'online') {
      const params = new URLSearchParams({ download: '1', key });
      if (shouldRequestComicSourcePages()) params.set('ext', '1');
      const raw = await withTransientRetry<OnlineChapter>(async () => {
        const res = await readingRequest('chapters/' + book.id + '/' + i + '?' + params, { signal });
        return res.json();
      }, signal);
      const content = await prepareChapterDirectPages(raw);
      data.text = content.text;
      data.source = content.name;
      data.url = content.url;
      urls = content.pages;
      directPages = content.directPages;
      sourcePages = content.sourcePages;
      directCors = !!content.directCors;
    } else if (book.format === 'pepper') {
      urls = Array.from({ length: library.episodes[i].pages }, (_, page) => '/api/reading/pepper/' + i + '/' + page);
    } else if (chapter.image) {
      data.pages = [await chapter.image()];
    }
    if (urls) {
      const totalPages = urls.length;
      const pages: Blob[] = new Array(totalPages);
      let pagesDone = 0;
      let chapterBytes = 0;
      const initialPageLabel = `${stepPrefix} · 图片 0/${totalPages}`;
      status(initialPageLabel);
      onProgress?.({
        completed: doneCount,
        total: totalCount,
        bytes: accumulatedBytes,
        progress: (doneCount + 0.08) / totalCount,
        newlyCached,
        skipped,
        label: initialPageLabel,
        swReady,
      });

      let cursor = 0;
      const workerCount = Math.min(COMIC_IMAGE_CONCURRENCY, totalPages);
      const runImageWorker = async () => {
        while (true) {
          if (signal.aborted) throw new DOMException('已取消', 'AbortError');
          const pageIndex = cursor++;
          if (pageIndex >= totalPages) return;
          const url = urls[pageIndex];
          const directUrl = directCors ? directPages?.[pageIndex] : undefined;
          const nativePage = !directUrl && canUseNativeShellForComics() ? sourcePages?.[pageIndex] : undefined;
          const blob = await withTransientRetry(async () => {
            let response: Response | undefined;
            const localDirectUrl = directUrl || (nativePage ? await resolveComicNativePageUrl(nativePage) : undefined);
            if (localDirectUrl) {
              try {
                const directRes = await fetch(localDirectUrl, { mode: 'cors', referrerPolicy: 'no-referrer', signal });
                if (directRes.ok && directRes.headers.get('content-type')?.startsWith('image/')) {
                  response = directRes;
                }
              } catch { /* fall back to VPS proxy */ }
            }
            if (!response) response = await accountFetch(url, { signal });
            if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw Error('图片下载失败，请重试');
            const b = await response.blob();
            if (!b.size) throw Error('图片为空，请重试');
            if (typeof Image !== 'undefined' && typeof URL.createObjectURL === 'function') {
              const src = URL.createObjectURL(b);
              try {
                const image = new Image();
                image.src = src;
                await image.decode();
              } finally { URL.revokeObjectURL(src); }
            }
            return b;
          }, signal);
          pages[pageIndex] = blob;
          pagesDone++;
          chapterBytes += blob.size;
          const pageLabel = `${stepPrefix} · 图片 ${pagesDone}/${totalPages}`;
          status(pageLabel);
          onProgress?.({
            completed: doneCount,
            total: totalCount,
            bytes: accumulatedBytes + chapterBytes,
            progress: (doneCount + (pagesDone / Math.max(1, totalPages)) * 0.94) / totalCount,
            newlyCached,
            skipped,
            label: pageLabel,
            swReady,
          });
        }
      };
      await Promise.all(Array.from({ length: workerCount }, () => runImageWorker()));
      data.pages = pages;
    }
    const bytes = data.pages?.reduce((total, page) => total + page.size, 0) ?? new Blob([data.text || '']).size;
    if (!bytes) throw Error('章节内容为空');
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    meta.sizes[key] = bytes;
    accumulatedBytes += bytes;
    // A chapter becomes readable only after every page and its directory entry commit together.
    await write((books, contents) => {
      contents.put(data, [owner, book.id, key]);
      books.put(meta, [owner, book.id]);
    });
    doneCount++;
    newlyCached++;
    onProgress?.({
      completed: doneCount,
      total: totalCount,
      bytes: accumulatedBytes,
      progress: doneCount / totalCount,
      newlyCached,
      skipped,
      label: `已缓存 ${doneCount}/${totalCount}` + (titleHint ? ` · ${titleHint}` : ''),
      committed: true,
      swReady,
    });
  }

  const finalLabel = newlyCached === 0 && skipped > 0
    ? `所选 ${totalCount} ${unit}均已在本地缓存`
    : skipped > 0
      ? `缓存完成 · 新增 ${newlyCached} ${unit}（跳过 ${skipped} ${unit}）`
      : `缓存完成 · 共 ${newlyCached} ${unit}`;
  status(finalLabel);
  onProgress?.({
    completed: totalCount,
    total: totalCount,
    bytes: accumulatedBytes,
    progress: 1,
    newlyCached,
    skipped,
    label: finalLabel,
    committed: newlyCached > 0,
    swReady,
  });
}
