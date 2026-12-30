import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  CheckCircle2,
  Download,
  HardDrive,
  Pause,
  Play,
  RotateCcw,
  Search,
  Trash2,
  X,
  Zap,
} from 'lucide-react';
import { formatCacheBytes } from '../../lib/clientCache';
import { musicDownloadQueue } from '../../lib/musicDownloadQueue';
import {
  getMusicCachePrefs,
  getMusicOfflineVersion,
  musicOfflineStore,
  musicOwner,
  subscribeMusicCachePrefs,
  subscribeMusicOffline,
  updateMusicCachePrefs,
  type OfflineMusicEntry,
  type OfflineMusicSummary,
} from '../../lib/musicOffline';
import { useMusicPlayer } from '../../lib/musicPlayerContext';
import { formatMusicTime, MusicCover } from './MusicCover';

const MUSIC_CAP_OPTIONS = [150, 300, 500, 1024] as const;

export function MusicOfflineView({ onShowToast }: { onShowToast?: (msg: string) => void }) {
  const owner = musicOwner();
  const { currentTrack, status, playQueue } = useMusicPlayer();
  const version = useSyncExternalStore(
    subscribeMusicOffline,
    getMusicOfflineVersion,
    getMusicOfflineVersion,
  );
  const allTasks = useSyncExternalStore(
    musicDownloadQueue.subscribe,
    musicDownloadQueue.getSnapshot,
    musicDownloadQueue.getSnapshot,
  );
  const cachePrefs = useSyncExternalStore(
    subscribeMusicCachePrefs,
    getMusicCachePrefs,
    getMusicCachePrefs,
  );

  const [entries, setEntries] = useState<OfflineMusicEntry[]>([]);
  const [summary, setSummary] = useState<OfflineMusicSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [filterText, setFilterText] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    void Promise.all([
      musicOfflineStore.listBucket('offline', owner),
      musicOfflineStore.getSummary(owner),
    ])
      .then(([list, sum]) => {
        if (!active) return;
        setEntries(list);
        setSummary(sum);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [owner, version]);

  const ownerTasks = useMemo(
    () => allTasks.filter(t => t.owner === owner),
    [allTasks, owner],
  );
  const hasFinishedTasks = ownerTasks.some(t => t.status === 'completed');

  const visibleEntries = useMemo(() => {
    const q = filterText.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      e =>
        e.track.title.toLowerCase().includes(q) ||
        e.track.artist.toLowerCase().includes(q) ||
        (e.track.album || '').toLowerCase().includes(q),
    );
  }, [entries, filterText]);

  const visibleTracks = useMemo(() => visibleEntries.map(e => e.track), [visibleEntries]);

  const handleRemoveOffline = async (entry: OfflineMusicEntry) => {
    await musicOfflineStore.removeEntry('offline', entry.trackId, owner);
    onShowToast?.(`已移除离线曲目「${entry.track.title}」`);
  };

  const handleClearStreamCache = async () => {
    await musicOfflineStore.clearBucket('streamCache', owner);
    onShowToast?.('已清空音乐边听边存缓存');
  };

  return (
    <div className="space-y-6">
      {/* 顶部摘要卡 */}
      <div className="flex flex-col gap-4 border-b border-white/8 pb-5 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-[#6c707a]">
            <span>{summary?.nativeBacked ? '原生文件系统（0 VPS 流量）' : '本机浏览器存储'}</span>
            <span>·</span>
            <span>{entries.length} 首离线</span>
            <span>·</span>
            <span>{formatCacheBytes(summary?.offlineBytes ?? 0)}</span>
          </div>
          <h1 className="mt-1 text-2xl font-medium text-[#ededf0]">离线音乐</h1>
          <p className="mt-1 text-[13px] text-[#9b9fa8]">
            已离线歌曲随同同步歌词与封面一并保存，支持断网秒播与原生 / Web 10 段 PEQ 音效。
          </p>
          {entries.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => playQueue(visibleTracks, 0, '离线音乐')}
                className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#ededf0] px-4 text-[13px] font-medium text-[#0b0c10]"
              >
                <Play className="h-3.5 w-3.5 fill-current" strokeWidth={1.5} />
                <span>播放全部</span>
              </button>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6c707a]"
                  strokeWidth={1.5}
                />
                <input
                  type="search"
                  value={filterText}
                  onChange={e => setFilterText(e.target.value)}
                  placeholder="筛选已离线歌曲"
                  className="h-9 w-48 rounded-lg border border-white/10 bg-[#13151c] pl-8 pr-3 text-xs text-[#ededf0] placeholder:text-[#6c707a] focus:border-white/20 focus:outline-none"
                />
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 边听边存 LRU 设置卡片 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-[#13151c] p-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-sm font-medium text-[#ededf0]">
            <Zap className="h-4 w-4 text-[#d9a441]" strokeWidth={1.6} />
            <span>边听边存（自动 LRU 缓存）</span>
            <span className="font-mono text-xs font-normal text-[#9b9fa8] tabular-nums">
              {summary?.cacheCount ?? 0} 首 · {formatCacheBytes(summary?.cacheBytes ?? 0)}
            </span>
          </div>
          <p className="mt-1 text-xs text-[#6c707a]">
            听歌时自动在后台缓存音频，单曲循环或切回重听 0 流量秒开；达到上限后自动淘汰最久未听曲目。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {cachePrefs.enabled && (
            <label className="flex items-center gap-1.5 text-xs text-[#9b9fa8]">
              <span>上限</span>
              <select
                value={cachePrefs.maxMb}
                onChange={e => {
                  updateMusicCachePrefs({ maxMb: Number(e.target.value) });
                  void musicOfflineStore.pruneStreamCache(owner);
                }}
                className="h-8 rounded-lg border border-white/12 bg-[#1a1d27] px-2 text-xs text-[#ededf0] outline-none"
              >
                {MUSIC_CAP_OPTIONS.map(mb => (
                  <option key={mb} value={mb}>
                    {mb >= 1024 ? '1 GB' : `${mb} MB`}
                  </option>
                ))}
              </select>
            </label>
          )}
          {(summary?.cacheCount ?? 0) > 0 && (
            <button
              type="button"
              onClick={() => void handleClearStreamCache()}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-[#9b9fa8] transition-colors hover:bg-white/10 hover:text-[#ededf0]"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>清空缓存</span>
            </button>
          )}
          <button
            type="button"
            role="switch"
            aria-checked={cachePrefs.enabled}
            onClick={() => updateMusicCachePrefs({ enabled: !cachePrefs.enabled })}
            className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
              cachePrefs.enabled
                ? 'border-[#d9a441]/50 bg-[#d9a441]'
                : 'border-white/15 bg-white/10'
            }`}
          >
            <span
              className={`inline-block h-4 w-4 rounded-full bg-[#0b0c10] transition-transform ${
                cachePrefs.enabled ? 'translate-x-5' : 'translate-x-1'
              }`}
            />
          </button>
        </div>
      </div>

      {/* 活跃下载队列 */}
      {ownerTasks.length > 0 && (
        <div className="rounded-xl border border-white/8 bg-[#13151c] p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-medium text-[#ededf0]">
              <Download className="h-4 w-4 text-[#d9a441]" strokeWidth={1.6} />
              <span>下载队列 ({ownerTasks.length})</span>
            </div>
            {hasFinishedTasks && (
              <button
                type="button"
                onClick={() => musicDownloadQueue.clearFinished(owner)}
                className="text-xs text-[#9b9fa8] transition-colors hover:text-[#ededf0]"
              >
                清除已完成
              </button>
            )}
          </div>
          <div className="space-y-2">
            {ownerTasks.map(task => {
              const isRunning = task.status === 'downloading' || task.status === 'queued';
              const pct = Math.max(task.status === 'completed' ? 100 : 3, Math.round(task.percent));
              return (
                <div
                  key={task.id}
                  className="rounded-lg border border-white/6 bg-black/25 px-3 py-2.5"
                >
                  <div className="flex items-center gap-2.5">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-[13px] font-medium text-[#ededf0]">
                          {task.track.title}
                        </span>
                        <span className="truncate text-xs text-[#6c707a]">
                          {task.track.artist}
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#9b9fa8] tabular-nums">
                        {task.label}
                        {task.totalBytes > 0
                          ? ` · ${formatCacheBytes(task.downloadedBytes)} / ${formatCacheBytes(task.totalBytes)}`
                          : ''}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      {isRunning ? (
                        <button
                          type="button"
                          onClick={() => musicDownloadQueue.pause(task.track.id, owner)}
                          title="暂停"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/[0.05] text-[#9b9fa8] hover:bg-white/10 hover:text-white"
                        >
                          <Pause className="h-3.5 w-3.5" />
                        </button>
                      ) : task.status === 'paused' ? (
                        <button
                          type="button"
                          onClick={() => musicDownloadQueue.resume(task.track.id, owner)}
                          title="继续"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/[0.05] text-[#d9a441] hover:bg-white/10"
                        >
                          <Play className="h-3.5 w-3.5" />
                        </button>
                      ) : task.status === 'error' ? (
                        <button
                          type="button"
                          onClick={() => musicDownloadQueue.retry(task.track.id, owner)}
                          title="重试"
                          className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/[0.05] text-[#d9a441] hover:bg-white/10"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                        </button>
                      ) : (
                        <CheckCircle2 className="mr-1 h-4 w-4 text-[#4cc38a]" />
                      )}
                      <button
                        type="button"
                        onClick={() => musicDownloadQueue.cancel(task.track.id, owner)}
                        title="移除"
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md bg-white/[0.05] text-[#6c707a] hover:bg-white/10 hover:text-white"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                  <div className="mt-2 h-1 overflow-hidden rounded-full bg-white/10">
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        task.status === 'error'
                          ? 'bg-[#e5484d]'
                          : task.status === 'completed'
                            ? 'bg-[#4cc38a]'
                            : 'bg-[#d9a441]'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* 已离线曲目表 */}
      {loading ? (
        <div className="rounded-xl border border-white/8 bg-[#13151c] px-6 py-12 text-center text-sm text-[#6c707a]">
          正在读取本机离线曲库…
        </div>
      ) : visibleEntries.length === 0 ? (
        <div className="flex flex-col items-center justify-center gap-2 rounded-xl border border-white/8 bg-[#13151c] px-6 py-14 text-center">
          <HardDrive className="h-8 w-8 text-[#6c707a]" strokeWidth={1.4} />
          <p className="text-sm text-[#9b9fa8]">
            {entries.length === 0
              ? '还没有手动离线下载的音乐'
              : '没有找到匹配的离线曲目'}
          </p>
          <p className="text-xs text-[#6c707a]">
            在任意歌曲列表点击下载图标，或在「喜欢 / 歌单」顶部点击「离线全部」即可缓存到本机。
          </p>
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-white/8 bg-[#13151c]">
          <div className="divide-y divide-white/[0.05]">
            {visibleEntries.map((entry, idx) => {
              const isCur = currentTrack?.id === entry.trackId;
              const isPlaying = isCur && status === 'playing';
              return (
                <div
                  key={entry.trackId}
                  onClick={() => playQueue(visibleTracks, idx, '离线音乐')}
                  className={`group flex cursor-pointer items-center gap-3 px-4 py-2.5 transition-colors hover:bg-white/[0.04] ${
                    isCur ? 'bg-white/[0.05]' : ''
                  }`}
                >
                  <div className="w-6 shrink-0 text-center font-mono text-xs tabular-nums text-[#6c707a]">
                    {isPlaying ? (
                      <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-[#4cc38a]" />
                    ) : (
                      idx + 1
                    )}
                  </div>
                  <MusicCover
                    src={entry.track.cover}
                    alt={entry.track.title}
                    className="h-10 w-10 shrink-0 rounded-md"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span
                        className={`truncate text-[13px] font-medium ${
                          isCur ? 'text-[#d9a441]' : 'text-[#ededf0]'
                        }`}
                      >
                        {entry.track.title}
                      </span>
                      <span className="shrink-0 rounded bg-[#4cc38a]/15 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#4cc38a]">
                        {entry.actualQuality || 'LOCAL'}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-[#6c707a]">
                      <span className="truncate">{entry.track.artist}</span>
                      {entry.track.album && (
                        <>
                          <span>·</span>
                          <span className="truncate">{entry.track.album}</span>
                        </>
                      )}
                      {entry.lyrics?.lines?.length ? (
                        <>
                          <span>·</span>
                          <span className="shrink-0 text-[#9b9fa8]">含歌词</span>
                        </>
                      ) : null}
                    </div>
                  </div>
                  <div className="hidden shrink-0 font-mono text-xs tabular-nums text-[#6c707a] sm:block">
                    {formatCacheBytes(entry.bytes)}
                  </div>
                  <div className="shrink-0 font-mono text-xs tabular-nums text-[#6c707a]">
                    {entry.track.durationSec > 0 ? formatMusicTime(entry.track.durationSec) : '--:--'}
                  </div>
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      void handleRemoveOffline(entry);
                    }}
                    title="移除本机离线文件"
                    aria-label={`移除《${entry.track.title}》的离线文件`}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#6c707a] transition-colors hover:bg-white/6 hover:text-[#e5484d]"
                  >
                    <Trash2 className="h-4 w-4" strokeWidth={1.5} />
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
