/// <reference types="vite/client" />
import { accountFetch, currentAccount, offlineAccount } from './accountSession';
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

let ready: Promise<unknown> | undefined;
export function enableOffline() {
  if (!import.meta.env.PROD) return Promise.resolve();
  if (!('serviceWorker' in navigator)) return Promise.reject(Error('请使用支持离线阅读的 HTTPS 浏览器'));
  return ready ??= navigator.serviceWorker.register('/reading-worker.js').then(async registration => {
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
  }).catch(error => { ready = undefined; throw error; });
}

export const cacheKey = (chapter: Chapter, index: number) => chapter.key ?? String(index);
export async function downloadRange(
  owner: string, book: ReadingBook, chapters: Chapter[], library: ReadingLibrary, start: number, end: number,
  signal: AbortSignal, status: (message: string) => void,
) {
  await enableOffline();
  const previous = (await downloads(owner)).find(item => item.book.id === book.id);
  const meta: Download = {
    book, chapters: chapters.map((c, i) => ({ title: c.title, key: cacheKey(c, i), href: c.href, level: c.level })),
    episodes: book.format === 'pepper' ? library.episodes : undefined,
    progress: library.progress[book.id], sizes: { ...previous?.sizes },
    hasRawFile: previous?.hasRawFile,
  };
  // Rich ebooks (EPUB/MOBI/AZW3/KF8/FB2) are cached as a single original file so foliate-js renders them offline with images & formatting intact.
  if (isRichEbookFormat(book.format)) {
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    status('正在缓存完整电子书文件…');
    const blob = await getBookBlob(book.id);
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    meta.hasRawFile = true;
    meta.sizes.__raw__ = blob.size;
    for (let i = 0; i < meta.chapters.length; i++) {
      meta.sizes[meta.chapters[i].key] = meta.sizes[meta.chapters[i].key] || 1;
    }
    return write((books, contents) => {
      contents.put({ file: blob }, [owner, book.id, '__raw__']);
      books.put(meta, [owner, book.id]);
    });
  }
  // TXT and built-in classics already have all text in memory. Avoid rewriting
  // a potentially thousands-of-entries directory for every individual paragraph group.
  if (book.kind === 'novel' && book.format !== 'online') {
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    let rawTxt: Blob | undefined;
    if (book.format === 'txt' && !previous?.hasRawFile) {
      try { rawTxt = await getBookBlob(book.id); } catch { /* chapters still cached below */ }
    }
    return write((books, contents) => {
      if (rawTxt) {
        meta.hasRawFile = true;
        contents.put({ file: rawTxt }, [owner, book.id, '__raw__']);
      }
      for (let i = start; i <= end; i++) {
        const key = meta.chapters[i].key;
        if (meta.sizes[key]) continue;
        const text = chapters[i].text!;
        meta.sizes[key] = new Blob([text]).size;
        contents.put({ text }, [owner, book.id, key]);
      }
      books.put(meta, [owner, book.id]);
    });
  }

  for (let i = start; i <= end; i++) {
    const key = meta.chapters[i].key;
    if (meta.sizes[key]) continue;
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    const label = '正在缓存 ' + (i - start + 1) + ' / ' + (end - start + 1);
    status(label);
    const chapter = chapters[i];
    const data: LocalChapter = {};
    let urls: string[] | undefined;
    if (book.format === 'online') {
      const params = new URLSearchParams({ download: '1', key });
      const res = await readingRequest('chapters/' + book.id + '/' + i + '?' + params, { signal });
      const content: OnlineChapter = await res.json();
      data.text = content.text;
      data.source = content.name;
      data.url = content.url;
      urls = content.pages;
    } else if (book.format === 'pepper') {
      urls = Array.from({ length: library.episodes[i].pages }, (_, page) => '/api/reading/pepper/' + i + '/' + page);
    } else if (chapter.image) {
      data.pages = [await chapter.image()];
    }
    if (urls) {
      data.pages = [];
      for (const [page, url] of urls.entries()) {
        status(label + ' · 图片 ' + (page + 1) + '/' + urls.length);
        const response = await accountFetch(url, { signal });
        if (!response.ok || !response.headers.get('content-type')?.startsWith('image/')) throw Error('图片下载失败，请重试');
        const blob = await response.blob();
        if (!blob.size) throw Error('图片为空，请重试');
        const src = URL.createObjectURL(blob);
        try {
          const image = new Image();
          image.src = src;
          await image.decode();
        } finally { URL.revokeObjectURL(src); }
        data.pages.push(blob);
      }
    }
    const bytes = data.pages?.reduce((total, page) => total + page.size, 0) ?? new Blob([data.text || '']).size;
    if (!bytes) throw Error('章节内容为空');
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    meta.sizes[key] = bytes;
    // A chapter becomes readable only after every page and its directory entry commit together.
    await write((books, contents) => {
      contents.put(data, [owner, book.id, key]);
      books.put(meta, [owner, book.id]);
    });
  }
}
