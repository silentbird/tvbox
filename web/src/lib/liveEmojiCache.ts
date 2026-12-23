export interface CachedEmojiEntry {
  status: 'loading' | 'loaded' | 'error';
  img?: HTMLImageElement;
  width: number;
  height: number;
  failedAt?: number;
}

const MAX_CACHE_SIZE = 256;
const ERROR_RETRY_MS = 60_000;
const cache = new Map<string, CachedEmojiEntry>();

function touch(url: string, entry: CachedEmojiEntry): void {
  cache.delete(url);
  cache.set(url, entry);
  while (cache.size > MAX_CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (!oldest) break;
    cache.delete(oldest);
  }
}

export function preloadEmojiImage(url: string): CachedEmojiEntry {
  const existing = cache.get(url);
  if (existing) {
    if (existing.status === 'error' && existing.failedAt && Date.now() - existing.failedAt > ERROR_RETRY_MS) {
      cache.delete(url);
    } else {
      touch(url, existing);
      return existing;
    }
  }

  const entry: CachedEmojiEntry = {
    status: 'loading',
    width: 0,
    height: 0,
  };
  touch(url, entry);

  if (typeof Image === 'undefined') {
    entry.status = 'error';
    entry.failedAt = Date.now();
    return entry;
  }

  const img = new Image();
  img.crossOrigin = url.startsWith('/') ? 'use-credentials' : 'anonymous';
  img.decoding = 'async';
  img.referrerPolicy = 'no-referrer';

  img.onload = () => {
    const w = img.naturalWidth || img.width || 0;
    const h = img.naturalHeight || img.height || 0;
    if (w > 0 && h > 0) {
      entry.status = 'loaded';
      entry.img = img;
      entry.width = w;
      entry.height = h;
    } else {
      entry.status = 'error';
      entry.failedAt = Date.now();
    }
  };
  img.onerror = () => {
    entry.status = 'error';
    entry.failedAt = Date.now();
  };
  img.src = url;

  return entry;
}

export function getEmojiImage(url: string): CachedEmojiEntry {
  return preloadEmojiImage(url);
}
