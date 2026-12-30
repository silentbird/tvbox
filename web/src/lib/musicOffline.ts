import { accountFetch, currentAccount, offlineAccount } from './accountSession';
import { proxyImageUrl } from './api';
import { clientCache } from './clientCache';
import { musicApi } from './musicApi';
import { enableOffline } from './readingOffline';
import type {
  MusicAudioSpec,
  MusicLyricsResult,
  MusicQuality,
  MusicResolvedAudio,
  MusicTrack,
} from './musicTypes';
import {
  getNativeOfflineApi,
  isLocalShellProxyUrl,
  isNativeShell,
  rewriteUrlForNativeShell,
} from './nativeShellBridge';

export type MusicOfflineBucket = 'offline' | 'streamCache';

export interface OfflineMusicEntry {
  owner: string;
  trackId: string;
  bucket: MusicOfflineBucket;
  track: MusicTrack;
  quality: MusicQuality;
  actualQuality: string;
  sourceId?: string;
  sourceName?: string;
  spec?: MusicAudioSpec;
  lyrics?: MusicLyricsResult;
  mimeType?: string;
  bytes: number;
  nativeId?: string;
  audioBlob?: Blob;
  coverBlob?: Blob;
  savedAt: number;
  accessedAt: number;
}

export interface OfflineMusicSummary {
  offlineCount: number;
  offlineBytes: number;
  cacheCount: number;
  cacheBytes: number;
  nativeBacked: boolean;
}

export interface MusicAutoCachePrefs {
  enabled: boolean;
  maxMb: number;
}

export interface ResolvedLocalMusicPlayback {
  source: MusicOfflineBucket;
  url: string;
  isObjectUrl: boolean;
  isNativeLocal: boolean;
  entry: OfflineMusicEntry;
}

export interface MusicOfflineBackend {
  get(bucket: MusicOfflineBucket, owner: string, trackId: string): Promise<OfflineMusicEntry | undefined>;
  put(entry: OfflineMusicEntry): Promise<void>;
  delete(bucket: MusicOfflineBucket, owner: string, trackId: string): Promise<void>;
  list(bucket: MusicOfflineBucket, owner: string): Promise<OfflineMusicEntry[]>;
  clear(bucket: MusicOfflineBucket, owner: string): Promise<void>;
}

const DB_NAME = 'cinebox-music-offline';
const DB_VERSION = 1;
const STORE_OFFLINE = 'offline';
const STORE_CACHE = 'streamCache';
const PREFS_KEY = 'cinebox:music-cache-prefs:v1';
const MAX_COVER_BYTES = 3 * 1024 * 1024;
const MAX_SINGLE_AUDIO_BYTES = 260 * 1024 * 1024;

export const DEFAULT_MUSIC_CACHE_PREFS: MusicAutoCachePrefs = {
  enabled: true,
  maxMb: 300,
};

export function musicOwner(): string {
  return currentAccount()?.id || offlineAccount() || 'local';
}

export function buildMusicNativeId(
  owner: string,
  bucket: MusicOfflineBucket,
  trackId: string,
): string {
  const safeOwner = owner.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32) || 'local';
  const safeTrack = trackId.replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 96);
  const prefix = bucket === 'offline' ? 'mo' : 'mc';
  return `${prefix}_${safeOwner}_${safeTrack}`;
}

export function buildMusicStreamCacheKey(trackId: string, quality: MusicQuality): string {
  return `music:${trackId}:${quality}`;
}

const prefListeners = new Set<() => void>();
let cachedPrefs: MusicAutoCachePrefs | null = null;

export function getMusicCachePrefs(): MusicAutoCachePrefs {
  if (cachedPrefs) return cachedPrefs;
  if (typeof window === 'undefined') return DEFAULT_MUSIC_CACHE_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) {
      cachedPrefs = { ...DEFAULT_MUSIC_CACHE_PREFS };
      return cachedPrefs;
    }
    const parsed = JSON.parse(raw) as Partial<MusicAutoCachePrefs>;
    const maxMb = Number(parsed.maxMb);
    cachedPrefs = {
      enabled: parsed.enabled !== false,
      maxMb: Number.isFinite(maxMb) && maxMb >= 50 && maxMb <= 4096
        ? Math.round(maxMb)
        : DEFAULT_MUSIC_CACHE_PREFS.maxMb,
    };
    return cachedPrefs;
  } catch {
    cachedPrefs = { ...DEFAULT_MUSIC_CACHE_PREFS };
    return cachedPrefs;
  }
}

export function updateMusicCachePrefs(patch: Partial<MusicAutoCachePrefs>): MusicAutoCachePrefs {
  const prev = getMusicCachePrefs();
  const nextMb = patch.maxMb !== undefined
    ? Math.max(50, Math.min(4096, Math.round(patch.maxMb)))
    : prev.maxMb;
  const next: MusicAutoCachePrefs = {
    enabled: patch.enabled ?? prev.enabled,
    maxMb: nextMb,
  };
  cachedPrefs = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }
  const native = getNativeOfflineApi();
  if (native?.setCacheLimit) {
    void native.setCacheLimit('music_cache', next.maxMb * 1024 * 1024).catch(() => {});
  }
  prefListeners.forEach(cb => cb());
  return next;
}

export function subscribeMusicCachePrefs(listener: () => void): () => void {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function storeForBucket(bucket: MusicOfflineBucket): string {
  return bucket === 'offline' ? STORE_OFFLINE : STORE_CACHE;
}

function createIndexedDbMusicBackend(): MusicOfflineBackend | null {
  if (typeof indexedDB === 'undefined') return null;
  let dbPromise: Promise<IDBDatabase> | null = null;
  const open = () => {
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          for (const name of [STORE_OFFLINE, STORE_CACHE]) {
            if (!db.objectStoreNames.contains(name)) {
              db.createObjectStore(name, { keyPath: ['owner', 'trackId'] });
            }
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => {
          dbPromise = null;
          reject(req.error);
        };
      });
    }
    return dbPromise;
  };

  return {
    async get(bucket, owner, trackId) {
      const db = await open();
      const store = storeForBucket(bucket);
      return idbReq<OfflineMusicEntry | undefined>(
        db.transaction(store, 'readonly').objectStore(store).get([owner, trackId]),
      );
    },
    async put(entry) {
      const db = await open();
      const store = storeForBucket(entry.bucket);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error('无法写入本地音频，请检查剩余空间'));
        tx.onerror = () => reject(tx.error || new Error('本地音频写入失败'));
        tx.objectStore(store).put(entry);
      });
    },
    async delete(bucket, owner, trackId) {
      const db = await open();
      const store = storeForBucket(bucket);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(store).delete([owner, trackId]);
      });
    },
    async list(bucket, owner) {
      const db = await open();
      const store = storeForBucket(bucket);
      const range = IDBKeyRange.bound([owner], [owner, []]);
      return idbReq<OfflineMusicEntry[]>(
        db.transaction(store, 'readonly').objectStore(store).getAll(range),
      );
    },
    async clear(bucket, owner) {
      const db = await open();
      const store = storeForBucket(bucket);
      const range = IDBKeyRange.bound([owner], [owner, []]);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(store, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(store).delete(range);
      });
    },
  };
}

export function createMemoryMusicOfflineBackend(): MusicOfflineBackend {
  const stores: Record<MusicOfflineBucket, Map<string, OfflineMusicEntry>> = {
    offline: new Map(),
    streamCache: new Map(),
  };
  const key = (owner: string, trackId: string) => `${owner}\0${trackId}`;
  return {
    async get(bucket, owner, trackId) {
      return stores[bucket].get(key(owner, trackId));
    },
    async put(entry) {
      stores[entry.bucket].set(key(entry.owner, entry.trackId), entry);
    },
    async delete(bucket, owner, trackId) {
      stores[bucket].delete(key(owner, trackId));
    },
    async list(bucket, owner) {
      const out: OfflineMusicEntry[] = [];
      for (const rec of stores[bucket].values()) {
        if (rec.owner === owner) out.push(rec);
      }
      return out;
    },
    async clear(bucket, owner) {
      for (const [k, rec] of stores[bucket].entries()) {
        if (rec.owner === owner) stores[bucket].delete(k);
      }
    },
  };
}

let defaultBackend: MusicOfflineBackend | null | undefined;
function getDefaultBackend(): MusicOfflineBackend | null {
  if (defaultBackend === undefined) {
    defaultBackend = createIndexedDbMusicBackend();
  }
  return defaultBackend;
}

const changeListeners = new Set<() => void>();
let changeVersion = 0;

function emitChange() {
  changeVersion++;
  changeListeners.forEach(cb => {
    try {
      cb();
    } catch {
      // ignore
    }
  });
}

export function subscribeMusicOffline(listener: () => void): () => void {
  changeListeners.add(listener);
  return () => {
    changeListeners.delete(listener);
  };
}

export function getMusicOfflineVersion(): number {
  return changeVersion;
}

export function createMusicOfflineStore(backendProvider: () => MusicOfflineBackend | null) {
  async function listBucket(bucket: MusicOfflineBucket, owner = musicOwner()): Promise<OfflineMusicEntry[]> {
    const backend = backendProvider();
    if (!backend) return [];
    try {
      const rows = await backend.list(bucket, owner);
      return rows.sort((a, b) => b.savedAt - a.savedAt);
    } catch {
      return [];
    }
  }

  async function getEntry(
    bucket: MusicOfflineBucket,
    trackId: string,
    owner = musicOwner(),
  ): Promise<OfflineMusicEntry | undefined> {
    const backend = backendProvider();
    if (!backend) return undefined;
    try {
      return await backend.get(bucket, owner, trackId);
    } catch {
      return undefined;
    }
  }

  async function pruneStreamCache(owner = musicOwner()): Promise<number> {
    const backend = backendProvider();
    if (!backend) return 0;
    const prefs = getMusicCachePrefs();
    const maxBytes = prefs.maxMb * 1024 * 1024;
    const rows = await listBucket('streamCache', owner);
    let total = rows.reduce((sum, r) => sum + Math.max(0, r.bytes), 0);
    if (total <= maxBytes) return 0;
    const sorted = [...rows].sort((a, b) => a.accessedAt - b.accessedAt);
    const native = getNativeOfflineApi();
    let evicted = 0;
    for (const rec of sorted) {
      if (total <= maxBytes) break;
      await backend.delete('streamCache', owner, rec.trackId);
      if (rec.nativeId && native) {
        void native.remove(rec.nativeId).catch(() => {});
      }
      total -= Math.max(0, rec.bytes);
      evicted++;
    }
    if (evicted > 0) emitChange();
    return evicted;
  }

  async function saveEntry(entry: OfflineMusicEntry): Promise<void> {
    const backend = backendProvider();
    if (!backend) return;
    await backend.put(entry);
    if (entry.lyrics && entry.lyrics.lines.length > 0) {
      void clientCache.write('music', `lyrics:${entry.trackId}`, entry.lyrics, {
        owner: entry.owner,
        ttlMs: 30 * 24 * 3600_000,
      });
    }
    if (entry.bucket === 'streamCache') {
      await pruneStreamCache(entry.owner);
    }
    emitChange();
  }

  async function removeEntry(
    bucket: MusicOfflineBucket,
    trackId: string,
    owner = musicOwner(),
  ): Promise<void> {
    const backend = backendProvider();
    if (!backend) return;
    const existing = await getEntry(bucket, trackId, owner);
    await backend.delete(bucket, owner, trackId);
    if (existing?.nativeId) {
      const native = getNativeOfflineApi();
      if (native) {
        await native.remove(existing.nativeId).catch(() => false);
      }
    }
    emitChange();
  }

  async function clearBucket(bucket: MusicOfflineBucket, owner = musicOwner()): Promise<void> {
    const backend = backendProvider();
    const rows = await listBucket(bucket, owner);
    if (backend) {
      await backend.clear(bucket, owner);
    }
    const native = getNativeOfflineApi();
    if (native) {
      for (const rec of rows) {
        if (rec.nativeId) {
          await native.remove(rec.nativeId).catch(() => false);
        }
      }
      if (bucket === 'streamCache') {
        await native.clearKind('music_cache').catch(() => false);
      }
    }
    emitChange();
  }

  async function getSummary(owner = musicOwner()): Promise<OfflineMusicSummary> {
    const [offlineRows, cacheRows] = await Promise.all([
      listBucket('offline', owner),
      listBucket('streamCache', owner),
    ]);
    return {
      offlineCount: offlineRows.length,
      offlineBytes: offlineRows.reduce((sum, r) => sum + Math.max(0, r.bytes), 0),
      cacheCount: cacheRows.length,
      cacheBytes: cacheRows.reduce((sum, r) => sum + Math.max(0, r.bytes), 0),
      nativeBacked: getNativeOfflineApi() !== null,
    };
  }

  async function resolveLocalPlayback(
    trackId: string,
    owner = musicOwner(),
  ): Promise<ResolvedLocalMusicPlayback | null> {
    const native = getNativeOfflineApi();
    for (const bucket of ['offline', 'streamCache'] as const) {
      const entry = await getEntry(bucket, trackId, owner);
      if (!entry) continue;
      if (entry.nativeId && native) {
        const nativeItem = await native.get(entry.nativeId).catch(() => null);
        if (nativeItem?.localUrl) {
          const now = Date.now();
          if (now - entry.accessedAt > 60_000) {
            void backendProvider()?.put({ ...entry, accessedAt: now }).catch(() => {});
          }
          return {
            source: bucket,
            url: nativeItem.localUrl,
            isObjectUrl: false,
            isNativeLocal: true,
            entry,
          };
        }
        // Native file was cleaned externally — drop stale index entry
        await backendProvider()?.delete(bucket, owner, trackId).catch(() => {});
        continue;
      }
      if (entry.audioBlob && entry.audioBlob.size > 0) {
        const now = Date.now();
        if (now - entry.accessedAt > 60_000) {
          void backendProvider()?.put({ ...entry, accessedAt: now }).catch(() => {});
        }
        return {
          source: bucket,
          url: URL.createObjectURL(entry.audioBlob),
          isObjectUrl: true,
          isNativeLocal: false,
          entry,
        };
      }
    }
    return null;
  }

  return {
    listBucket,
    getEntry,
    saveEntry,
    removeEntry,
    clearBucket,
    pruneStreamCache,
    getSummary,
    resolveLocalPlayback,
  };
}

export const musicOfflineStore = createMusicOfflineStore(getDefaultBackend);

function inferAudioExtension(url: string, quality: MusicQuality, mimeType?: string): string {
  const lowerMime = (mimeType || '').toLowerCase();
  if (lowerMime.includes('flac')) return 'flac';
  if (lowerMime.includes('wav')) return 'wav';
  if (lowerMime.includes('ogg')) return 'ogg';
  if (lowerMime.includes('mp4') || lowerMime.includes('m4a') || lowerMime.includes('aac')) return 'm4a';
  if (lowerMime.includes('mpeg') || lowerMime.includes('mp3')) return 'mp3';
  const cleanPath = url.split('?')[0].toLowerCase();
  const match = cleanPath.match(/\.(flac|mp3|m4a|aac|ogg|wav|ape)$/);
  if (match) return match[1];
  return quality === 'flac' || quality === 'hires' ? 'flac' : 'mp3';
}

function buildUpstreamAudioHeaders(audio: MusicResolvedAudio): Record<string, string> | undefined {
  const rawUrl = audio.url || audio.playUrl;
  const isBili =
    audio.resolvedPlatform === 'bili' || /bilivideo|bilibili|akamaized/i.test(rawUrl);
  return isBili ? { Referer: 'https://www.bilibili.com/' } : undefined;
}

async function fetchCoverBlob(coverUrl?: string | null, signal?: AbortSignal): Promise<Blob | undefined> {
  if (!coverUrl) return undefined;
  try {
    const target = coverUrl.startsWith('/') ? coverUrl : (proxyImageUrl(coverUrl) || coverUrl);
    const res = await accountFetch(target, { signal });
    if (!res.ok) return undefined;
    const ct = res.headers.get('content-type') || '';
    if (!ct.toLowerCase().startsWith('image/')) return undefined;
    const blob = await res.blob();
    if (!blob.size || blob.size > MAX_COVER_BYTES) return undefined;
    return blob;
  } catch {
    return undefined;
  }
}

async function fetchAudioBlobWithProgress(
  url: string,
  signal: AbortSignal,
  onProgress?: (downloaded: number, total: number) => void,
  useAccountFetch = false,
): Promise<{ blob: Blob; mimeType: string }> {
  const res = useAccountFetch
    ? await accountFetch(url, { signal })
    : await fetch(url, { signal, credentials: 'omit', mode: 'cors' });
  if (!res.ok) {
    throw new Error(`音频下载失败 (${res.status})`);
  }
  const mimeType = (res.headers.get('content-type') || 'audio/mpeg').split(';')[0].trim();
  const total = Number(res.headers.get('content-length') || 0);
  if (total > MAX_SINGLE_AUDIO_BYTES) {
    throw new Error('音频文件体积超出本地缓存限制');
  }
  if (!res.body) {
    const blob = await res.blob();
    if (!blob.size) throw new Error('音频内容为空');
    onProgress?.(blob.size, blob.size);
    return { blob, mimeType: blob.type || mimeType };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let loaded = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (signal.aborted) throw new DOMException('已取消', 'AbortError');
      if (value && value.byteLength > 0) {
        loaded += value.byteLength;
        if (loaded > MAX_SINGLE_AUDIO_BYTES) {
          throw new Error('音频文件体积超出本地缓存限制');
        }
        chunks.push(new Uint8Array(value));
        onProgress?.(loaded, total > 0 ? total : 0);
      }
    }
  } finally {
    reader.releaseLock();
  }
  if (loaded <= 0) throw new Error('音频内容为空');
  const blob = new Blob(chunks, { type: mimeType || 'audio/mpeg' });
  onProgress?.(loaded, loaded);
  return { blob, mimeType: blob.type || mimeType };
}

export interface DownloadMusicTrackOptions {
  owner?: string;
  track: MusicTrack;
  quality: MusicQuality;
  bucket: MusicOfflineBucket;
  resolvedAudio?: MusicResolvedAudio;
  signal: AbortSignal;
  onProgress?: (info: { downloadedBytes: number; totalBytes: number; percent: number; label: string }) => void;
}

/**
 * 将单曲（含同步歌词 + 封面）下载到本地离线库或边听边存缓存：
 * - 新版三端原生壳：通过 NativeOfflineApi 0 VPS 流量直连落盘到原生文件系统；
 * - 旧版原生壳：通过本地 127.0.0.1 直连代理拉取入 IndexedDB（同样 0 VPS 流量）；
 * - 纯浏览器：优先 CORS 直连落盘；自动「边听边存」严格不走服务端代理，手动离线下载支持同源流兜底。
 */
export async function downloadMusicTrack(opts: DownloadMusicTrackOptions): Promise<OfflineMusicEntry> {
  const owner = opts.owner ?? musicOwner();
  const { track, quality, bucket, signal, onProgress } = opts;

  if (bucket === 'offline') {
    void enableOffline().catch(() => {});
  }

  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
  onProgress?.({ downloadedBytes: 0, totalBytes: 0, percent: 2, label: '正在解析音源…' });

  const resolvedAudio =
    opts.resolvedAudio ??
    (await musicApi.resolveAudio(track, { quality, signal }));

  if (signal.aborted) throw new DOMException('已取消', 'AbortError');

  const rawUrl = resolvedAudio.url || resolvedAudio.playUrl;
  const headers = buildUpstreamAudioHeaders(resolvedAudio);
  const ext = inferAudioExtension(rawUrl, quality);

  // 并行顺手获取歌词与封面，不阻塞主音频错误
  const metaPromise = Promise.all([
    musicApi.getLyrics(track).catch(() => undefined),
    fetchCoverBlob(track.cover, signal),
  ]);

  const native = getNativeOfflineApi();
  if (native && /^https?:\/\//i.test(rawUrl)) {
    const nativeId = buildMusicNativeId(owner, bucket, track.id);
    const nativeKind = bucket === 'offline' ? 'music' : 'music_cache';
    const unsubscribe = native.onEvent(ev => {
      if (ev.id !== nativeId) return;
      if (ev.status === 'downloading') {
        onProgress?.({
          downloadedBytes: ev.downloadedBytes,
          totalBytes: ev.totalBytes,
          percent: ev.percent,
          label:
            ev.totalBytes > 0
              ? `原生直连下载 ${Math.round(ev.percent)}%`
              : '原生直连下载中…',
        });
      }
    });
    const onAbort = () => {
      void native.cancel(nativeId).catch(() => {});
    };
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await native.download({
        id: nativeId,
        kind: nativeKind,
        url: rawUrl,
        headers,
        fileName: `${nativeId}.${ext}`,
        meta: {
          owner,
          trackId: track.id,
          title: track.title,
          artist: track.artist,
          album: track.album,
          durationSec: track.durationSec || 0,
          cover: track.cover || null,
          quality: resolvedAudio.actualQuality,
        },
      });
      if (signal.aborted) throw new DOMException('已取消', 'AbortError');
      if (!res.ok || !res.localUrl) {
        throw new Error(res.error || '原生离线下载失败');
      }
      const [lyrics, coverBlob] = await metaPromise;
      const now = Date.now();
      const entry: OfflineMusicEntry = {
        owner,
        trackId: track.id,
        bucket,
        track,
        quality,
        actualQuality: resolvedAudio.actualQuality,
        sourceId: resolvedAudio.sourceId,
        sourceName: resolvedAudio.sourceName,
        spec: resolvedAudio.spec,
        lyrics,
        mimeType: ext === 'flac' ? 'audio/flac' : ext === 'm4a' ? 'audio/mp4' : 'audio/mpeg',
        bytes: res.bytes || 0,
        nativeId,
        coverBlob,
        savedAt: now,
        accessedAt: now,
      };
      await musicOfflineStore.saveEntry(entry);
      onProgress?.({
        downloadedBytes: entry.bytes,
        totalBytes: entry.bytes,
        percent: 100,
        label: '已保存至本机',
      });
      return entry;
    } finally {
      signal.removeEventListener('abort', onAbort);
      unsubscribe();
    }
  }

  // 非原生离线桥接路径：优先本地代理（0 VPS 流量）→ CORS 直连（0 VPS 流量）→ 手动下载同源流兜底
  let downloadUrl: string | null = null;
  let useAccountFetch = false;

  if (isNativeShell() && /^https?:\/\//i.test(rawUrl)) {
    const localUrl = await rewriteUrlForNativeShell(rawUrl, headers).catch(() => rawUrl);
    if (isLocalShellProxyUrl(localUrl)) {
      downloadUrl = localUrl;
    }
  }

  if (!downloadUrl && resolvedAudio.corsOk && rawUrl.startsWith('https://')) {
    downloadUrl = rawUrl;
  }

  if (!downloadUrl) {
    if (bucket === 'streamCache') {
      // 纯浏览器后台「边听边存」绝不借道 VPS 代理，保护服务器带宽
      throw new Error('SKIP_BROWSER_PROXY_AUTOCACHE');
    }
    if (resolvedAudio.needsProxy && resolvedAudio.playUrl.startsWith('/')) {
      downloadUrl = resolvedAudio.playUrl;
      useAccountFetch = true;
    } else {
      const sp = new URLSearchParams({ url: rawUrl });
      if (headers?.Referer) sp.set('ref', headers.Referer);
      downloadUrl = `/api/music/stream?${sp.toString()}`;
      useAccountFetch = true;
    }
  }

  onProgress?.({ downloadedBytes: 0, totalBytes: 0, percent: 5, label: '正在下载音频…' });

  let audioResult: { blob: Blob; mimeType: string };
  try {
    audioResult = await fetchAudioBlobWithProgress(
      downloadUrl,
      signal,
      (downloaded, total) => {
        const pct = total > 0 ? Math.min(98, Math.round((downloaded / total) * 100)) : 50;
        onProgress?.({
          downloadedBytes: downloaded,
          totalBytes: total,
          percent: pct,
          label: total > 0 ? `正在下载 ${pct}%` : '正在下载音频…',
        });
      },
      useAccountFetch,
    );
  } catch (err) {
    if (signal.aborted) throw new DOMException('已取消', 'AbortError');
    // 手动离线下载时若 CORS 直连失败，自动回落同源流重试一次
    if (bucket === 'offline' && !useAccountFetch && /^https?:\/\//i.test(rawUrl)) {
      const sp = new URLSearchParams({ url: rawUrl });
      if (headers?.Referer) sp.set('ref', headers.Referer);
      audioResult = await fetchAudioBlobWithProgress(
        `/api/music/stream?${sp.toString()}`,
        signal,
        (downloaded, total) => {
          const pct = total > 0 ? Math.min(98, Math.round((downloaded / total) * 100)) : 50;
          onProgress?.({
            downloadedBytes: downloaded,
            totalBytes: total,
            percent: pct,
            label: total > 0 ? `正在下载 ${pct}%` : '正在下载音频…',
          });
        },
        true,
      );
    } else {
      throw err;
    }
  }

  const [lyrics, coverBlob] = await metaPromise;
  if (signal.aborted) throw new DOMException('已取消', 'AbortError');
  const now = Date.now();
  const entry: OfflineMusicEntry = {
    owner,
    trackId: track.id,
    bucket,
    track,
    quality,
    actualQuality: resolvedAudio.actualQuality,
    sourceId: resolvedAudio.sourceId,
    sourceName: resolvedAudio.sourceName,
    spec: resolvedAudio.spec,
    lyrics,
    mimeType: audioResult.mimeType,
    bytes: audioResult.blob.size,
    audioBlob: audioResult.blob,
    coverBlob,
    savedAt: now,
    accessedAt: now,
  };
  await musicOfflineStore.saveEntry(entry);
  onProgress?.({
    downloadedBytes: entry.bytes,
    totalBytes: entry.bytes,
    percent: 100,
    label: '已缓存至本机',
  });
  return entry;
}

const activeAutoCacheJobs = new Map<string, AbortController>();

/**
 * 静默触发当前播放歌曲的「边听边存」任务（自动去重，不阻断播放，异常静默忽略）。
 */
export function triggerMusicStreamAutoCache(
  track: MusicTrack,
  quality: MusicQuality,
  resolvedAudio: MusicResolvedAudio,
): void {
  if (typeof window === 'undefined') return;
  if (!getMusicCachePrefs().enabled) return;
  const owner = musicOwner();
  const jobKey = `${owner}:${track.id}`;
  if (activeAutoCacheJobs.has(jobKey)) return;

  const controller = new AbortController();
  activeAutoCacheJobs.set(jobKey, controller);

  void (async () => {
    try {
      // 已经在手动离线库或边听边存缓存中则跳过
      const [inOffline, inCache] = await Promise.all([
        musicOfflineStore.getEntry('offline', track.id, owner),
        musicOfflineStore.getEntry('streamCache', track.id, owner),
      ]);
      if (inOffline || inCache) return;
      await downloadMusicTrack({
        owner,
        track,
        quality,
        bucket: 'streamCache',
        resolvedAudio,
        signal: controller.signal,
      });
    } catch {
      // 边听边存为后台增强能力，任何失败或 SKIP_BROWSER_PROXY_AUTOCACHE 静默忽略
    } finally {
      if (activeAutoCacheJobs.get(jobKey) === controller) {
        activeAutoCacheJobs.delete(jobKey);
      }
    }
  })();
}
