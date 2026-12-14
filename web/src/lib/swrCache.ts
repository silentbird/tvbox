/**
 * 轻量级同步 SWR 持久缓存（基于 localStorage）：
 * - 在首帧 React Query 初始化时同步提供 initialData，彻底消除刷新/二次打开的白屏转圈；
 * - 配合 initialDataUpdatedAt + staleTime，超时后自动在后台静默刷新最新数据；
 * - 所有写入做异常兜底（隐私模式 / 配额满时静默降级为纯内存）。
 */

const PREFIX = 'cinebox:swr:v1:';
const MAX_ENTRY_BYTES = 180_000;

interface SwrEnvelope<T> {
  t: number;
  d: T;
}

export function readSwrCache<T>(
  key: string,
  maxAgeMs = 24 * 3600_000,
): { data: T; savedAt: number } | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(PREFIX + key);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as Partial<SwrEnvelope<T>>;
    if (typeof parsed?.t !== 'number' || parsed.d === undefined) return undefined;
    if (Date.now() - parsed.t > maxAgeMs) return undefined;
    return { data: parsed.d as T, savedAt: parsed.t };
  } catch {
    return undefined;
  }
}

export function writeSwrCache<T>(key: string, data: T): void {
  if (typeof window === 'undefined') return;
  try {
    const payload = JSON.stringify({ t: Date.now(), d: data });
    if (payload.length > MAX_ENTRY_BYTES) return;
    window.localStorage.setItem(PREFIX + key, payload);
  } catch {
    // 隐私模式或存储空间不足时静默忽略
  }
}

export function removeSwrCache(key: string): void {
  if (typeof window === 'undefined') return;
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
