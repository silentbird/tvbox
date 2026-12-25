import type { MovieItem, SiteBean } from '../types.js';
import { spiderService } from './spider.js';

export interface SiteSearchOutcome {
  site: SiteBean;
  items: MovieItem[];
  latencyMs: number;
  error?: string;
}

export interface SitePoolSearchOptions {
  sites: SiteBean[];
  keyword: string;
  /** 当第 1 页命中数 >= page2MinHits（默认 8）时，自动补拉第 2 页以防老 IP 挤出新剧 */
  includePage2?: boolean;
  page2MinHits?: number;
  isCancelled?: () => boolean;
  recordHealth?: boolean;
  onSiteDone: (outcome: SiteSearchOutcome) => void;
}

interface PoolBucket {
  sites: SiteBean[];
  concurrency: number;
  timeoutMs: number;
}

function getBucketConfig(site: SiteBean): { key: 'light' | 'js' | 'python' | 'jar'; concurrency: number; timeoutMs: number } {
  switch (site.runtime) {
    case 'android-jar':
      return { key: 'jar', concurrency: 4, timeoutMs: 18_000 };
    case 'python':
      return { key: 'python', concurrency: 4, timeoutMs: 10_000 };
    case 'drpy-js':
      return { key: 'js', concurrency: 8, timeoutMs: 7_500 };
    default:
      return { key: 'light', concurrency: 24, timeoutMs: 5_500 };
  }
}

export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message = 'timeout'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    promise.then(
      val => {
        clearTimeout(timer);
        resolve(val);
      },
      err => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * 分池并发搜索调度器：
 * - 轻量 HTTP/JSON/XML/XBPQ/CatNode：并发 24，单站超时 5.5s
 * - DRPY-JS：并发 8，单站超时 7.5s
 * - Python：并发 4，单站超时 10s
 * - Android JAR：并发 4，单站超时 18s
 * 各池并行互不阻塞，且池内保持健康评分优先顺序，完成即回写站点健康指标。
 */
export async function runSitePoolSearch(options: SitePoolSearchOptions): Promise<void> {
  const { sites, keyword, includePage2 = false, page2MinHits = 8, isCancelled, onSiteDone } = options;
  const recordHealth = options.recordHealth !== false;
  if (sites.length === 0) return;

  const bucketMap = new Map<string, PoolBucket>();
  for (const site of sites) {
    const cfg = getBucketConfig(site);
    let bucket = bucketMap.get(cfg.key);
    if (!bucket) {
      bucket = { sites: [], concurrency: cfg.concurrency, timeoutMs: cfg.timeoutMs };
      bucketMap.set(cfg.key, bucket);
    }
    bucket.sites.push(site);
  }

  const runBucket = async (bucket: PoolBucket) => {
    let cursor = 0;
    const workers = Math.min(bucket.concurrency, bucket.sites.length);
    const worker = async () => {
      while (!isCancelled?.()) {
        const idx = cursor++;
        if (idx >= bucket.sites.length) return;
        const site = bucket.sites[idx];
        const startedAt = Date.now();
        let items: MovieItem[] = [];
        let error: string | undefined;

        try {
          items = await withTimeout(
            spiderService.search(site.key, keyword, true, 1),
            bucket.timeoutMs,
            '搜索超时',
          );
          if (includePage2 && items.length >= page2MinHits && !isCancelled?.()) {
            try {
              const page2Items = await withTimeout(
                spiderService.search(site.key, keyword, true, 2),
                Math.min(bucket.timeoutMs, 5_000),
                '第2页搜索超时',
              );
              if (page2Items.length > 0) {
                const seenIds = new Set(items.map(it => it.vod_id));
                for (const p2 of page2Items) {
                  if (!seenIds.has(p2.vod_id)) {
                    seenIds.add(p2.vod_id);
                    items.push(p2);
                  }
                }
              }
            } catch {
              // 第 2 页失败不影响第 1 页结果
            }
          }
        } catch (err) {
          error = err instanceof Error ? err.message : String(err);
        }

        const latencyMs = Math.max(1, Date.now() - startedAt);
        // 站点健康度仅通过设置页体检更新，日常搜索不回写健康度
        void recordHealth;

        if (isCancelled?.()) return;
        onSiteDone({ site, items, latencyMs, error });
      }
    };
    await Promise.all(Array.from({ length: workers }, () => worker()));
  };

  await Promise.all([...bucketMap.values()].map(b => runBucket(b)));
}
