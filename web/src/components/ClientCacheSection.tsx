import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import {
  BookMarked,
  Check,
  Database,
  Film,
  HardDrive,
  Loader2,
  MessageSquareText,
  Music2,
  RefreshCw,
  Trash2,
  Zap,
} from 'lucide-react';
import {
  cacheOwner,
  clientCache,
  estimateBrowserStorage,
  formatCacheBytes,
  getCachePrefs,
  subscribeCachePrefs,
  updateCachePrefs,
  type ClientCacheNamespace,
  type ClientCacheNamespaceStats,
} from '../lib/clientCache';
import { offlineStorageSummary, readerId } from '../lib/readingOffline';
import {
  getMusicCachePrefs,
  musicOfflineStore,
  musicOwner,
  subscribeMusicCachePrefs,
  updateMusicCachePrefs,
  type OfflineMusicSummary,
} from '../lib/musicOffline';
import { clearAllSwrCache, getSwrCacheStats } from '../lib/swrCache';

interface CacheOverview {
  namespaces: Record<ClientCacheNamespace, ClientCacheNamespaceStats>;
  offlineBooks: { books: number; chapters: number; bytes: number };
  musicOffline: OfflineMusicSummary;
  swr: { count: number; bytes: number };
  estimate: { usage: number; quota: number } | null;
}

const AUTO_CAP_OPTIONS = [50, 100, 200, 500] as const;
const MUSIC_CAP_OPTIONS = [150, 300, 500, 1024] as const;

const NS_META: Array<{
  ns: ClientCacheNamespace;
  label: string;
  desc: string;
  icon: typeof Database;
}> = [
  {
    ns: 'reading-auto',
    label: '阅读边读边缓',
    desc: '自动保留最近阅读的小说章节与漫画画页（LRU 淘汰）',
    icon: BookMarked,
  },
  {
    ns: 'reading-meta',
    label: '阅读书库与目录',
    desc: '书架快照与在线书源章节目录，进入阅读页秒开',
    icon: BookMarked,
  },
  {
    ns: 'music',
    label: '音乐与同步歌词',
    desc: '音乐首页、歌单、榜单、每日推荐与 30 天同步歌词缓存',
    icon: Music2,
  },
  {
    ns: 'tmdb',
    label: '影视元数据',
    desc: 'TMDB 详情、剧照与分集元数据本地缓存',
    icon: Film,
  },
  {
    ns: 'danmaku',
    label: '视频弹幕',
    desc: '已加载剧集的弹幕快照，二刷免重复拉取',
    icon: MessageSquareText,
  },
];

export function ClientCacheSection() {
  const owner = cacheOwner();
  const readingOwner = readerId();
  const mOwner = musicOwner();
  const prefs = useSyncExternalStore(subscribeCachePrefs, getCachePrefs, getCachePrefs);
  const musicPrefs = useSyncExternalStore(subscribeMusicCachePrefs, getMusicCachePrefs, getMusicCachePrefs);
  const [overview, setOverview] = useState<CacheOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadStats = useCallback(async () => {
    setLoading(true);
    try {
      const [nsList, offlineBooks, musicOffline, estimate] = await Promise.all([
        clientCache.getStats(owner),
        offlineStorageSummary(readingOwner),
        musicOfflineStore.getSummary(mOwner),
        estimateBrowserStorage(),
      ]);
      const namespaces = {} as Record<ClientCacheNamespace, ClientCacheNamespaceStats>;
      for (const item of nsList) namespaces[item.ns] = item;
      setOverview({
        namespaces,
        offlineBooks,
        musicOffline,
        swr: getSwrCacheStats(),
        estimate,
      });
    } finally {
      setLoading(false);
    }
  }, [mOwner, owner, readingOwner]);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const showNotice = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => {
      setNotice(prev => (prev === msg ? null : prev));
    }, 2600);
  };

  const handleClearNs = async (ns: ClientCacheNamespace, label: string) => {
    setBusyKey(ns);
    try {
      await clientCache.clearNamespace(ns, owner);
      await loadStats();
      showNotice(`已清理「${label}」缓存`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearSwr = async () => {
    setBusyKey('swr');
    try {
      clearAllSwrCache();
      await loadStats();
      showNotice('已清理首页与列表轻量 SWR 缓存');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearMusicCache = async () => {
    setBusyKey('music-cache');
    try {
      await musicOfflineStore.clearBucket('streamCache', mOwner);
      await loadStats();
      showNotice('已清理音乐边听边存缓存');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClearAllTemp = async () => {
    setBusyKey('all');
    try {
      await clientCache.clearAll(owner);
      await musicOfflineStore.clearBucket('streamCache', mOwner);
      clearAllSwrCache();
      await loadStats();
      showNotice('已清空全部临时缓存（手动离线下载的书籍与音乐已保留）');
    } finally {
      setBusyKey(null);
    }
  };

  const tempBytes = overview
    ? Object.values(overview.namespaces).reduce((sum, item) => sum + item.bytes, 0) +
      overview.swr.bytes +
      overview.musicOffline.cacheBytes
    : 0;
  const offlineBytes = (overview?.offlineBooks.bytes ?? 0) + (overview?.musicOffline.offlineBytes ?? 0);
  const totalManagedBytes = tempBytes + offlineBytes;
  const quotaPct =
    overview?.estimate && overview.estimate.quota > 0
      ? Math.min(100, (overview.estimate.usage / overview.estimate.quota) * 100)
      : null;

  return (
    <section
      id="sec-cache"
      className="scroll-mt-28 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <HardDrive className="h-4 w-4 text-amber-400" />
          <div>
            <h2 className="text-base font-medium text-white">本机缓存与离线存储</h2>
            <p className="mt-0.5 text-xs text-zinc-400">
              缓存在当前设备的浏览器 / App 本地存储中，提升二次打开速度并减少重复流量消耗。
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadStats()}
            disabled={loading || busyKey !== null}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/10 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新统计
          </button>
          <button
            type="button"
            onClick={() => void handleClearAllTemp()}
            disabled={loading || busyKey !== null || tempBytes === 0}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-400/25 bg-rose-500/10 px-2.5 text-xs font-medium text-rose-200 transition-colors hover:bg-rose-500/20 disabled:opacity-45"
          >
            {busyKey === 'all' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Trash2 className="h-3.5 w-3.5" />
            )}
            清理全部临时缓存
          </button>
        </div>
      </div>

      {notice && (
        <p role="status" className="mb-3 flex items-center gap-1.5 text-xs text-emerald-300">
          <Check className="h-3.5 w-3.5 shrink-0" />
          {notice}
        </p>
      )}

      {/* 总占用概览 */}
      <div className="mb-4 rounded-xl border border-white/6 bg-black/25 p-3.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="text-xs text-zinc-400">
            本账号已管理本地数据：
            <span className="ml-1 font-medium text-white tabular-nums">
              {formatCacheBytes(totalManagedBytes)}
            </span>
            <span className="ml-2 text-zinc-500 tabular-nums">
              （临时缓存 {formatCacheBytes(tempBytes)} · 离线内容 {formatCacheBytes(offlineBytes)}）
            </span>
          </div>
          {overview?.estimate && (
            <span className="text-[11px] text-zinc-400 tabular-nums">
              站点总计 {formatCacheBytes(overview.estimate.usage)} / 配额{' '}
              {formatCacheBytes(overview.estimate.quota)}
            </span>
          )}
        </div>
        {quotaPct !== null && (
          <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="h-full rounded-full bg-amber-400/80 transition-all"
              style={{ width: `${Math.max(1.5, quotaPct)}%` }}
            />
          </div>
        )}
      </div>

      {/* 阅读边读边缓开关与上限 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/6 bg-black/25 p-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
            <Zap className="h-3.5 w-3.5 text-amber-400" />
            阅读边读边缓（自动 LRU）
          </div>
          <p className="mt-0.5 text-xs text-zinc-400">
            在线阅读小说和漫画时自动缓存已读正文与画页，回翻章节、弱网或临时断网也能秒开。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {prefs.readingAutoEnabled && (
            <label className="flex items-center gap-1.5 text-xs text-zinc-400">
              <span>上限</span>
              <select
                value={prefs.readingAutoMaxMb}
                onChange={e => {
                  const nextMb = Number(e.target.value);
                  updateCachePrefs({ readingAutoMaxMb: nextMb });
                  void clientCache.pruneNamespace('reading-auto', owner).then(() => loadStats());
                }}
                className="h-8 rounded-lg border border-white/12 bg-[#161922] px-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
              >
                {AUTO_CAP_OPTIONS.map(mb => (
                  <option key={mb} value={mb}>
                    {mb} MB
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={prefs.readingAutoEnabled}
            onClick={() => updateCachePrefs({ readingAutoEnabled: !prefs.readingAutoEnabled })}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
              prefs.readingAutoEnabled
                ? 'border-amber-400/40 bg-amber-400'
                : 'border-white/15 bg-white/10'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-zinc-950 transition-transform ${
                prefs.readingAutoEnabled ? 'translate-x-5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {/* 音乐边听边存开关与上限 */}
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/6 bg-black/25 p-3.5">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
            <Music2 className="h-3.5 w-3.5 text-amber-400" />
            音乐边听边存（自动 LRU）
          </div>
          <p className="mt-0.5 text-xs text-zinc-400">
            播放音乐时自动缓存音频至本机，单曲循环或重听 0 流量秒开（{overview?.musicOffline.nativeBacked ? '原生文件系统直连' : '浏览器本机存储'}）。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {musicPrefs.enabled && (
            <label className="flex items-center gap-1.5 text-xs text-zinc-400">
              <span>上限</span>
              <select
                value={musicPrefs.maxMb}
                onChange={e => {
                  const nextMb = Number(e.target.value);
                  updateMusicCachePrefs({ maxMb: nextMb });
                  void musicOfflineStore.pruneStreamCache(mOwner).then(() => loadStats());
                }}
                className="h-8 rounded-lg border border-white/12 bg-[#161922] px-2 text-xs text-zinc-100 outline-none focus:border-amber-400/60"
              >
                {MUSIC_CAP_OPTIONS.map(mb => (
                  <option key={mb} value={mb}>
                    {mb >= 1024 ? '1 GB' : `${mb} MB`}
                  </option>
                ))}
              </select>
            </label>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={musicPrefs.enabled}
            onClick={() => updateMusicCachePrefs({ enabled: !musicPrefs.enabled })}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
              musicPrefs.enabled
                ? 'border-amber-400/40 bg-amber-400'
                : 'border-white/15 bg-white/10'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-zinc-950 transition-transform ${
                musicPrefs.enabled ? 'translate-x-5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {/* 分类占用明细 */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {/* 手动离线书库（单独保护） */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/15 bg-amber-400/[0.04] p-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-amber-200">
              <Database className="h-3.5 w-3.5 shrink-0" />
              离线阅读书库（手动下载）
            </div>
            <p className="mt-1 text-[11px] text-zinc-400 tabular-nums">
              {overview
                ? `${overview.offlineBooks.books} 部作品 · ${overview.offlineBooks.chapters} 项 · ${formatCacheBytes(overview.offlineBooks.bytes)}`
                : '统计中…'}
            </p>
          </div>
          <Link
            to="/reading?tab=offline"
            className="inline-flex h-8 shrink-0 items-center rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
          >
            去管理
          </Link>
        </div>

        {/* 手动离线音乐（单独保护） */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/15 bg-amber-400/[0.04] p-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-amber-200">
              <Music2 className="h-3.5 w-3.5 shrink-0" />
              离线音乐曲库（手动下载）
            </div>
            <p className="mt-1 text-[11px] text-zinc-400 tabular-nums">
              {overview
                ? `${overview.musicOffline.offlineCount} 首曲目 · ${formatCacheBytes(overview.musicOffline.offlineBytes)}`
                : '统计中…'}
            </p>
          </div>
          <Link
            to="/music?view=offline"
            className="inline-flex h-8 shrink-0 items-center rounded-lg border border-amber-400/30 bg-amber-400/10 px-2.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
          >
            去管理
          </Link>
        </div>

        {/* 音乐边听边存缓存 */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/6 bg-black/20 p-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <Music2 className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              音乐边听边存音频缓存
            </div>
            <p className="mt-1 text-[11px] text-zinc-400 tabular-nums">
              {overview
                ? `${overview.musicOffline.cacheCount} 首音频 · ${formatCacheBytes(overview.musicOffline.cacheBytes)}`
                : '统计中…'}
            </p>
          </div>
          <button
            type="button"
            disabled={busyKey !== null || !overview?.musicOffline.cacheCount}
            onClick={() => void handleClearMusicCache()}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/10 disabled:opacity-40"
          >
            {busyKey === 'music-cache' ? <Loader2 className="h-3 w-3 animate-spin" /> : '清理'}
          </button>
        </div>

        {/* 轻量 SWR 缓存 */}
        <div className="flex items-center justify-between gap-3 rounded-xl border border-white/6 bg-black/20 p-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
              <Zap className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
              首页与列表 SWR 缓存
            </div>
            <p className="mt-1 text-[11px] text-zinc-400 tabular-nums">
              {overview
                ? `${overview.swr.count} 条快照 · ${formatCacheBytes(overview.swr.bytes)}`
                : '统计中…'}
            </p>
          </div>
          <button
            type="button"
            disabled={busyKey !== null || !overview?.swr.count}
            onClick={() => void handleClearSwr()}
            className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/10 disabled:opacity-40"
          >
            {busyKey === 'swr' ? <Loader2 className="h-3 w-3 animate-spin" /> : '清理'}
          </button>
        </div>

        {/* IndexedDB 分类缓存 */}
        {NS_META.map(({ ns, label, desc, icon: Icon }) => {
          const stat = overview?.namespaces[ns];
          return (
            <div
              key={ns}
              className="flex items-center justify-between gap-3 rounded-xl border border-white/6 bg-black/20 p-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-200">
                  <Icon className="h-3.5 w-3.5 shrink-0 text-zinc-400" />
                  <span>{label}</span>
                  <span className="text-[11px] font-normal text-zinc-400 tabular-nums">
                    · {stat ? formatCacheBytes(stat.bytes) : '…'}
                  </span>
                </div>
                <p className="mt-0.5 truncate text-[11px] text-zinc-500" title={desc}>
                  {stat ? `${stat.count} 条 · ` : ''}
                  {desc}
                </p>
              </div>
              <button
                type="button"
                disabled={busyKey !== null || !stat?.count}
                onClick={() => void handleClearNs(ns, label)}
                className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/10 disabled:opacity-40"
              >
                {busyKey === ns ? <Loader2 className="h-3 w-3 animate-spin" /> : '清理'}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
