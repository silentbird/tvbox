import { accountKey } from './accountSession';
/**
 * 轻量级同步 SWR 持久缓存（内存镜像 + 异步 localStorage 落盘）：
 * - 首次读取从 localStorage 装载后缓存在内存 Map 中，后续重渲染 O(1) 零 I/O、零 JSON.parse；
 * - 写入立即更新内存镜像，并合并在空闲帧异步落盘，避免序列化大对象阻塞交互帧；
 * - 配合 React Query 的 initialData + initialDataUpdatedAt + staleTime，实现 0ms 秒开 + 后台静默刷新。
 */

const PREFIX = 'cinebox:swr:v1:';
const MAX_ENTRY_BYTES = 360_000;

interface SwrEnvelope<T> {
  t: number;
  d: T;
}

// null 表示已确认 localStorage 中无此 key，避免每次 render 重复查询 storage
const memCache = new Map<string, SwrEnvelope<unknown> | null>();
const pendingWrites = new Map<string, SwrEnvelope<unknown>>();
let flushScheduled = false;

function scheduleFlush(): void {
  if (flushScheduled || typeof window === 'undefined') return;
  flushScheduled = true;
  const run = () => {
    flushScheduled = false;
    if (pendingWrites.size === 0) return;
    const batch = Array.from(pendingWrites.entries());
    pendingWrites.clear();
    for (const [key, envelope] of batch) {
      try {
        const payload = JSON.stringify(envelope);
        if (payload.length > MAX_ENTRY_BYTES) continue;
        window.localStorage.setItem(PREFIX + key, payload);
      } catch {
        // 隐私模式或存储空间不足时静默降级为纯内存
      }
    }
  };
  const ric = (window as Window & { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
    .requestIdleCallback;
  if (typeof ric === 'function') {
    ric(run, { timeout: 1200 });
  } else {
    window.setTimeout(run, 16);
  }
}

export function readSwrCache<T>(
  key: string,
  maxAgeMs = 24 * 3600_000,
): { data: T; savedAt: number } | undefined {
  if (typeof window === 'undefined') return undefined;

  key = accountKey(key);
  if (memCache.has(key)) {
    const cached = memCache.get(key);
    if (!cached) return undefined;
    if (Date.now() - cached.t > maxAgeMs) return undefined;
    return { data: cached.d as T, savedAt: cached.t };
  }

  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) {
      memCache.set(key, null);
      return undefined;
    }
    const parsed = JSON.parse(raw) as Partial<SwrEnvelope<T>>;
    if (typeof parsed?.t !== 'number' || parsed.d === undefined) {
      memCache.set(key, null);
      return undefined;
    }
    const envelope: SwrEnvelope<T> = { t: parsed.t, d: parsed.d };
    memCache.set(key, envelope);
    if (Date.now() - envelope.t > maxAgeMs) return undefined;
    return { data: envelope.d, savedAt: envelope.t };
  } catch {
    memCache.set(key, null);
    return undefined;
  }
}

export function writeSwrCache<T>(key: string, data: T): void {
  if (typeof window === 'undefined') return;
  key = accountKey(key);
  const envelope: SwrEnvelope<T> = { t: Date.now(), d: data };
  memCache.set(key, envelope);
  pendingWrites.set(key, envelope);
  scheduleFlush();
}

export function removeSwrCache(key: string): void {
  if (typeof window === 'undefined') return;
  key = accountKey(key);
  memCache.set(key, null);
  pendingWrites.delete(key);
  try {
    window.localStorage.removeItem(PREFIX + key);
  } catch {
    // ignore
  }
}

export function wrapSwrQuery<T>(key: string, fetcher: () => Promise<T>): () => Promise<T> {
  return async () => {
    const data = await fetcher();
    writeSwrCache(key, data);
    return data;
  };
}

export function getSwrCacheStats(): { count: number; bytes: number } {
  if (typeof window === 'undefined') return { count: 0, bytes: 0 };
  let count = 0;
  let bytes = 0;
  try {
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (!k || !k.startsWith(PREFIX)) continue;
      const v = window.localStorage.getItem(k);
      count++;
      bytes += (k.length + (v ? v.length : 0)) * 2;
    }
  } catch {
    // ignore
  }
  return { count, bytes };
}

export function clearAllSwrCache(): void {
  memCache.clear();
  pendingWrites.clear();
  if (typeof window === 'undefined') return;
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) window.localStorage.removeItem(k);
  } catch {
    // ignore
  }
}
