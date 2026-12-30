import { currentAccount, offlineAccount } from './accountSession';

export type ClientCacheNamespace =
  | 'music'
  | 'tmdb'
  | 'danmaku'
  | 'reading-meta'
  | 'reading-auto';

export interface ClientCacheRecord<T = unknown> {
  owner: string;
  ns: ClientCacheNamespace;
  key: string;
  value: T;
  bytes: number;
  savedAt: number;
  accessedAt: number;
  expiresAt: number;
}

export interface ClientCacheNamespaceStats {
  ns: ClientCacheNamespace;
  count: number;
  bytes: number;
}

export interface ClientCachePrefs {
  readingAutoEnabled: boolean;
  readingAutoMaxMb: number;
}

export interface ClientCacheBackend {
  get(owner: string, ns: ClientCacheNamespace, key: string): Promise<ClientCacheRecord | undefined>;
  put(record: ClientCacheRecord): Promise<void>;
  delete(owner: string, ns: ClientCacheNamespace, key: string): Promise<void>;
  listNamespace(owner: string, ns: ClientCacheNamespace): Promise<ClientCacheRecord[]>;
  clearNamespace(owner: string, ns: ClientCacheNamespace): Promise<void>;
  clearOwner(owner: string): Promise<void>;
}

const DB_NAME = 'cinebox-client-cache';
const DB_VERSION = 1;
const STORE_NAME = 'entries';
const CACHE_PREFS_KEY = 'cinebox:cache-prefs:v1';
const L1_MAX_ITEMS = 180;
const L1_MAX_ENTRY_BYTES = 260_000;

export const DEFAULT_CACHE_PREFS: ClientCachePrefs = {
  readingAutoEnabled: true,
  readingAutoMaxMb: 100,
};

interface NamespaceLimits {
  maxItems: number;
  maxBytes: number;
  defaultTtlMs: number;
}

const BASE_LIMITS: Record<ClientCacheNamespace, NamespaceLimits> = {
  music: {
    maxItems: 400,
    maxBytes: 16 * 1024 * 1024,
    defaultTtlMs: 24 * 3600_000,
  },
  tmdb: {
    maxItems: 160,
    maxBytes: 12 * 1024 * 1024,
    defaultTtlMs: 6 * 3600_000,
  },
  danmaku: {
    maxItems: 100,
    maxBytes: 16 * 1024 * 1024,
    defaultTtlMs: 7 * 24 * 3600_000,
  },
  'reading-meta': {
    maxItems: 140,
    maxBytes: 12 * 1024 * 1024,
    defaultTtlMs: 24 * 3600_000,
  },
  'reading-auto': {
    maxItems: 320,
    maxBytes: 100 * 1024 * 1024,
    defaultTtlMs: 14 * 24 * 3600_000,
  },
};

export const ALL_CACHE_NAMESPACES: readonly ClientCacheNamespace[] = [
  'reading-auto',
  'reading-meta',
  'music',
  'tmdb',
  'danmaku',
];

export function cacheOwner(): string {
  return currentAccount()?.id || offlineAccount() || 'local';
}

export function estimateValueBytes(value: unknown): number {
  if (value === null || value === undefined) return 0;
  if (typeof Blob !== 'undefined' && value instanceof Blob) return value.size;
  if (value instanceof ArrayBuffer) return value.byteLength;
  if (ArrayBuffer.isView(value)) return value.byteLength;
  if (typeof value === 'string') return value.length * 2;
  if (typeof value === 'object') {
    const rec = value as Record<string, unknown>;
    if (Array.isArray(rec.pages) && rec.pages.some(p => typeof Blob !== 'undefined' && p instanceof Blob)) {
      let total = 0;
      for (const p of rec.pages) {
        if (typeof Blob !== 'undefined' && p instanceof Blob) total += p.size;
      }
      if (typeof rec.text === 'string') total += rec.text.length * 2;
      return Math.max(total, 64);
    }
    try {
      return JSON.stringify(value).length * 2;
    } catch {
      return 1024;
    }
  }
  return 32;
}

function containsBlob(value: unknown): boolean {
  if (typeof Blob === 'undefined' || !value || typeof value !== 'object') return false;
  if (value instanceof Blob) return true;
  const rec = value as Record<string, unknown>;
  if (rec.file instanceof Blob) return true;
  if (Array.isArray(rec.pages) && rec.pages.some(p => p instanceof Blob)) return true;
  return false;
}

const prefListeners = new Set<() => void>();
let cachedPrefs: ClientCachePrefs | null = null;

export function getCachePrefs(): ClientCachePrefs {
  if (cachedPrefs) return cachedPrefs;
  if (typeof window === 'undefined') return DEFAULT_CACHE_PREFS;
  try {
    const raw = window.localStorage.getItem(CACHE_PREFS_KEY);
    if (!raw) {
      cachedPrefs = { ...DEFAULT_CACHE_PREFS };
      return cachedPrefs;
    }
    const parsed = JSON.parse(raw) as Partial<ClientCachePrefs>;
    const maxMb = Number(parsed.readingAutoMaxMb);
    cachedPrefs = {
      readingAutoEnabled: parsed.readingAutoEnabled !== false,
      readingAutoMaxMb: Number.isFinite(maxMb) && maxMb >= 20 && maxMb <= 1024 ? Math.round(maxMb) : DEFAULT_CACHE_PREFS.readingAutoMaxMb,
    };
    return cachedPrefs;
  } catch {
    cachedPrefs = { ...DEFAULT_CACHE_PREFS };
    return cachedPrefs;
  }
}

export function updateCachePrefs(patch: Partial<ClientCachePrefs>): ClientCachePrefs {
  const prev = getCachePrefs();
  const nextMax = patch.readingAutoMaxMb !== undefined
    ? Math.max(20, Math.min(1024, Math.round(patch.readingAutoMaxMb)))
    : prev.readingAutoMaxMb;
  const next: ClientCachePrefs = {
    readingAutoEnabled: patch.readingAutoEnabled ?? prev.readingAutoEnabled,
    readingAutoMaxMb: nextMax,
  };
  cachedPrefs = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(CACHE_PREFS_KEY, JSON.stringify(next));
    } catch {
      // ignore quota/private mode error
    }
  }
  prefListeners.forEach(cb => cb());
  return next;
}

export function subscribeCachePrefs(listener: () => void): () => void {
  prefListeners.add(listener);
  return () => {
    prefListeners.delete(listener);
  };
}

function getNamespaceLimits(ns: ClientCacheNamespace): NamespaceLimits {
  const base = BASE_LIMITS[ns];
  if (ns === 'reading-auto') {
    const prefs = getCachePrefs();
    return {
      ...base,
      maxBytes: prefs.readingAutoMaxMb * 1024 * 1024,
      maxItems: Math.max(120, Math.round((prefs.readingAutoMaxMb / 100) * 320)),
    };
  }
  return base;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function createIndexedDbBackend(): ClientCacheBackend | null {
  if (typeof indexedDB === 'undefined') return null;
  let dbPromise: Promise<IDBDatabase> | null = null;
  const open = () => {
    if (!dbPromise) {
      dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            const store = db.createObjectStore(STORE_NAME, { keyPath: ['owner', 'ns', 'key'] });
            store.createIndex('by_owner_ns', ['owner', 'ns'], { unique: false });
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
    async get(owner, ns, key) {
      const db = await open();
      return idbReq<ClientCacheRecord | undefined>(
        db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).get([owner, ns, key]),
      );
    },
    async put(record) {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error || new Error('cache write aborted'));
        tx.onerror = () => reject(tx.error || new Error('cache write error'));
        tx.objectStore(STORE_NAME).put(record);
      });
    },
    async delete(owner, ns, key) {
      const db = await open();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(STORE_NAME).delete([owner, ns, key]);
      });
    },
    async listNamespace(owner, ns) {
      const db = await open();
      const index = db.transaction(STORE_NAME, 'readonly').objectStore(STORE_NAME).index('by_owner_ns');
      return idbReq<ClientCacheRecord[]>(index.getAll([owner, ns]));
    },
    async clearNamespace(owner, ns) {
      const db = await open();
      const range = IDBKeyRange.bound([owner, ns], [owner, ns, []]);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(STORE_NAME).delete(range);
      });
    },
    async clearOwner(owner) {
      const db = await open();
      const range = IDBKeyRange.bound([owner], [owner, []]);
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.objectStore(STORE_NAME).delete(range);
      });
    },
  };
}

export function createMemoryCacheBackend(): ClientCacheBackend {
  const map = new Map<string, ClientCacheRecord>();
  const compound = (owner: string, ns: ClientCacheNamespace, key: string) => `${owner}\0${ns}\0${key}`;
  return {
    async get(owner, ns, key) {
      return map.get(compound(owner, ns, key));
    },
    async put(record) {
      map.set(compound(record.owner, record.ns, record.key), record);
    },
    async delete(owner, ns, key) {
      map.delete(compound(owner, ns, key));
    },
    async listNamespace(owner, ns) {
      const list: ClientCacheRecord[] = [];
      for (const rec of map.values()) {
        if (rec.owner === owner && rec.ns === ns) list.push(rec);
      }
      return list;
    },
    async clearNamespace(owner, ns) {
      for (const [k, rec] of map.entries()) {
        if (rec.owner === owner && rec.ns === ns) map.delete(k);
      }
    },
    async clearOwner(owner) {
      for (const [k, rec] of map.entries()) {
        if (rec.owner === owner) map.delete(k);
      }
    },
  };
}

export interface ClientCacheManager {
  peek<T>(ns: ClientCacheNamespace, key: string, maxAgeMs?: number, owner?: string): { data: T; savedAt: number } | undefined;
  read<T>(ns: ClientCacheNamespace, key: string, opts?: { maxAgeMs?: number; allowExpired?: boolean; owner?: string }): Promise<{ data: T; savedAt: number; expired: boolean } | undefined>;
  write<T>(ns: ClientCacheNamespace, key: string, value: T, opts?: { ttlMs?: number; owner?: string; skipL1?: boolean }): Promise<void>;
  remove(ns: ClientCacheNamespace, key: string, owner?: string): Promise<void>;
  removeByPrefix(ns: ClientCacheNamespace, prefix: string, owner?: string): Promise<void>;
  clearNamespace(ns: ClientCacheNamespace, owner?: string): Promise<void>;
  clearAll(owner?: string): Promise<void>;
  pruneNamespace(ns: ClientCacheNamespace, owner?: string): Promise<number>;
  getStats(owner?: string): Promise<ClientCacheNamespaceStats[]>;
}

export function createClientCacheManager(
  backendProvider: () => ClientCacheBackend | null,
): ClientCacheManager {
  const l1 = new Map<string, { value: unknown; savedAt: number; expiresAt: number }>();
  const l1Key = (owner: string, ns: ClientCacheNamespace, key: string) => `${owner}\0${ns}\0${key}`;
  const pruningInFlight = new Set<string>();

  function setL1(owner: string, ns: ClientCacheNamespace, key: string, value: unknown, bytes: number, savedAt: number, expiresAt: number) {
    if (bytes > L1_MAX_ENTRY_BYTES || containsBlob(value)) return;
    const k = l1Key(owner, ns, key);
    l1.delete(k);
    if (l1.size >= L1_MAX_ITEMS) {
      const oldest = l1.keys().next().value;
      if (oldest !== undefined) l1.delete(oldest);
    }
    l1.set(k, { value, savedAt, expiresAt });
  }

  function peek<T>(
    ns: ClientCacheNamespace,
    key: string,
    maxAgeMs?: number,
    owner = cacheOwner(),
  ): { data: T; savedAt: number } | undefined {
    const k = l1Key(owner, ns, key);
    const hit = l1.get(k);
    if (!hit) return undefined;
    const now = Date.now();
    if (now > hit.expiresAt) {
      l1.delete(k);
      return undefined;
    }
    if (maxAgeMs !== undefined && now - hit.savedAt > maxAgeMs) return undefined;
    // refresh LRU position
    l1.delete(k);
    l1.set(k, hit);
    return { data: hit.value as T, savedAt: hit.savedAt };
  }

  async function read<T>(
    ns: ClientCacheNamespace,
    key: string,
    opts?: { maxAgeMs?: number; allowExpired?: boolean; owner?: string },
  ): Promise<{ data: T; savedAt: number; expired: boolean } | undefined> {
    const owner = opts?.owner ?? cacheOwner();
    const now = Date.now();
    const mem = peek<T>(ns, key, opts?.maxAgeMs, owner);
    if (mem) {
      return { data: mem.data, savedAt: mem.savedAt, expired: false };
    }
    const backend = backendProvider();
    if (!backend) return undefined;
    try {
      const rec = await backend.get(owner, ns, key);
      if (!rec) return undefined;
      const isExpired =
        now > rec.expiresAt ||
        (opts?.maxAgeMs !== undefined && now - rec.savedAt > opts.maxAgeMs);
      if (isExpired && !opts?.allowExpired) {
        if (now > rec.expiresAt) {
          void backend.delete(owner, ns, key).catch(() => {});
        }
        return undefined;
      }
      if (!isExpired) {
        setL1(owner, ns, key, rec.value, rec.bytes, rec.savedAt, rec.expiresAt);
      }
      // Touch LRU timestamp at most once per 60s to avoid excessive IDB writes
      if (now - rec.accessedAt > 60_000) {
        void backend.put({ ...rec, accessedAt: now }).catch(() => {});
      }
      return { data: rec.value as T, savedAt: rec.savedAt, expired: isExpired };
    } catch {
      return undefined;
    }
  }

  async function pruneNamespace(ns: ClientCacheNamespace, owner = cacheOwner()): Promise<number> {
    const backend = backendProvider();
    if (!backend) return 0;
    const lockKey = `${owner}\0${ns}`;
    if (pruningInFlight.has(lockKey)) return 0;
    pruningInFlight.add(lockKey);
    try {
      const records = await backend.listNamespace(owner, ns);
      const limits = getNamespaceLimits(ns);
      const now = Date.now();
      let removed = 0;

      const alive: ClientCacheRecord[] = [];
      for (const rec of records) {
        if (now > rec.expiresAt) {
          await backend.delete(owner, ns, rec.key);
          l1.delete(l1Key(owner, ns, rec.key));
          removed++;
        } else {
          alive.push(rec);
        }
      }

      let totalBytes = alive.reduce((sum, r) => sum + Math.max(0, r.bytes), 0);
      if (alive.length <= limits.maxItems && totalBytes <= limits.maxBytes) {
        return removed;
      }

      // Oldest accessed first (true LRU eviction)
      alive.sort((a, b) => a.accessedAt - b.accessedAt);
      let remaining = alive.length;
      for (const rec of alive) {
        if (remaining <= limits.maxItems && totalBytes <= limits.maxBytes) break;
        await backend.delete(owner, ns, rec.key);
        l1.delete(l1Key(owner, ns, rec.key));
        totalBytes -= Math.max(0, rec.bytes);
        remaining--;
        removed++;
      }
      return removed;
    } catch {
      return 0;
    } finally {
      pruningInFlight.delete(lockKey);
    }
  }

  async function write<T>(
    ns: ClientCacheNamespace,
    key: string,
    value: T,
    opts?: { ttlMs?: number; owner?: string; skipL1?: boolean },
  ): Promise<void> {
    const owner = opts?.owner ?? cacheOwner();
    const limits = getNamespaceLimits(ns);
    const bytes = estimateValueBytes(value);
    if (bytes > limits.maxBytes) return;
    const now = Date.now();
    const ttl = opts?.ttlMs ?? limits.defaultTtlMs;
    const expiresAt = now + ttl;
    if (!opts?.skipL1) {
      setL1(owner, ns, key, value, bytes, now, expiresAt);
    }
    const backend = backendProvider();
    if (!backend) return;
    try {
      await backend.put({
        owner,
        ns,
        key,
        value,
        bytes,
        savedAt: now,
        accessedAt: now,
        expiresAt,
      });
      void pruneNamespace(ns, owner);
    } catch {
      // Ignore quota exceeded / private browsing write failures silently
    }
  }

  async function remove(ns: ClientCacheNamespace, key: string, owner = cacheOwner()): Promise<void> {
    l1.delete(l1Key(owner, ns, key));
    const backend = backendProvider();
    if (!backend) return;
    try {
      await backend.delete(owner, ns, key);
    } catch {
      // ignore
    }
  }

  async function removeByPrefix(ns: ClientCacheNamespace, prefix: string, owner = cacheOwner()): Promise<void> {
    const l1Prefix = `${owner}\0${ns}\0${prefix}`;
    for (const k of l1.keys()) {
      if (k.startsWith(l1Prefix)) l1.delete(k);
    }
    const backend = backendProvider();
    if (!backend) return;
    try {
      const records = await backend.listNamespace(owner, ns);
      await Promise.all(
        records
          .filter(r => r.key.startsWith(prefix))
          .map(r => backend.delete(owner, ns, r.key)),
      );
    } catch {
      // ignore
    }
  }

  async function clearNamespace(ns: ClientCacheNamespace, owner = cacheOwner()): Promise<void> {
    const l1Prefix = `${owner}\0${ns}\0`;
    for (const k of l1.keys()) {
      if (k.startsWith(l1Prefix)) l1.delete(k);
    }
    const backend = backendProvider();
    if (!backend) return;
    try {
      await backend.clearNamespace(owner, ns);
    } catch {
      // ignore
    }
  }

  async function clearAll(owner = cacheOwner()): Promise<void> {
    const l1Prefix = `${owner}\0`;
    for (const k of l1.keys()) {
      if (k.startsWith(l1Prefix)) l1.delete(k);
    }
    const backend = backendProvider();
    if (!backend) return;
    try {
      await backend.clearOwner(owner);
    } catch {
      // ignore
    }
  }

  async function getStats(owner = cacheOwner()): Promise<ClientCacheNamespaceStats[]> {
    const backend = backendProvider();
    if (!backend) {
      return ALL_CACHE_NAMESPACES.map(ns => ({ ns, count: 0, bytes: 0 }));
    }
    const now = Date.now();
    return Promise.all(
      ALL_CACHE_NAMESPACES.map(async ns => {
        try {
          const list = await backend.listNamespace(owner, ns);
          let count = 0;
          let bytes = 0;
          for (const rec of list) {
            if (now <= rec.expiresAt) {
              count++;
              bytes += Math.max(0, rec.bytes);
            }
          }
          return { ns, count, bytes };
        } catch {
          return { ns, count: 0, bytes: 0 };
        }
      }),
    );
  }

  return {
    peek,
    read,
    write,
    remove,
    removeByPrefix,
    clearNamespace,
    clearAll,
    pruneNamespace,
    getStats,
  };
}

let defaultBackend: ClientCacheBackend | null | undefined;
function getDefaultBackend(): ClientCacheBackend | null {
  if (defaultBackend === undefined) {
    defaultBackend = createIndexedDbBackend();
  }
  return defaultBackend;
}

export const clientCache = createClientCacheManager(getDefaultBackend);

/**
 * 缓存优先策略（适用于歌词、弹幕、已读小说章节等长时效静态内容）：
 * 命中有效缓存直接 0 网络返回；未命中则请求网络并异步落盘。
 */
export async function cachedFetch<T>(
  ns: ClientCacheNamespace,
  key: string,
  fetcher: () => Promise<T>,
  opts?: {
    ttlMs?: number;
    owner?: string;
    shouldCache?: (value: T) => boolean;
    bypassCache?: boolean;
  },
): Promise<T> {
  if (!opts?.bypassCache) {
    const hit = await clientCache.read<T>(ns, key, { owner: opts?.owner });
    if (hit && !hit.expired) {
      return hit.data;
    }
  }
  try {
    const fresh = await fetcher();
    if (!opts?.shouldCache || opts.shouldCache(fresh)) {
      void clientCache.write(ns, key, fresh, { ttlMs: opts?.ttlMs, owner: opts?.owner });
    }
    return fresh;
  } catch (err) {
    // 网络失败时降级返回已过期但仍可读的旧缓存，避免断网/弱网白屏
    const stale = await clientCache.read<T>(ns, key, {
      allowExpired: true,
      owner: opts?.owner,
    });
    if (stale) return stale.data;
    throw err;
  }
}

/**
 * SWR 网络优先并落盘（适用于首页、书库、歌单、TMDB 详情等动态列表）：
 * 请求成功自动刷新缓存；网络不可用时自动降级回本地缓存快照。
 */
export async function swrClientFetch<T>(
  ns: ClientCacheNamespace,
  key: string,
  fetcher: () => Promise<T>,
  opts?: {
    ttlMs?: number;
    owner?: string;
    shouldCache?: (value: T) => boolean;
  },
): Promise<T> {
  try {
    const fresh = await fetcher();
    if (!opts?.shouldCache || opts.shouldCache(fresh)) {
      void clientCache.write(ns, key, fresh, { ttlMs: opts?.ttlMs, owner: opts?.owner });
    }
    return fresh;
  } catch (err) {
    const fallback = await clientCache.read<T>(ns, key, {
      allowExpired: true,
      owner: opts?.owner,
    });
    if (fallback) return fallback.data;
    throw err;
  }
}

export async function estimateBrowserStorage(): Promise<{
  usage: number;
  quota: number;
} | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
  try {
    const est = await navigator.storage.estimate();
    if (typeof est.usage === 'number' && typeof est.quota === 'number' && est.quota > 0) {
      return { usage: est.usage, quota: est.quota };
    }
    return null;
  } catch {
    return null;
  }
}

export function formatCacheBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
