import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  BookOpen,
  Film,
  HardDrive,
  Home,
  Music2,
  Play,
  RefreshCw,
  Server,
  Trash2,
  WifiOff,
} from 'lucide-react';
import { formatCacheBytes } from '../lib/clientCache';
import { useOnlineStatus } from '../lib/mobile';
import {
  getNativeOfflineApi,
  isNativeShell,
  launchMobileNativePlayer,
  openNativeServerSettings,
  type NativeOfflineItem,
} from '../lib/nativeShellBridge';
import { downloads, readerId } from '../lib/readingOffline';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { MusicOfflineView } from '../components/music/MusicOfflineView';
import { OfflineList } from '../components/reading/ReadingTools';

export type OfflineHubTab = 'music' | 'reading' | 'video';

function parseTab(raw: string | null, fallback: OfflineHubTab): OfflineHubTab {
  if (raw === 'music' || raw === 'reading' || raw === 'video') return raw;
  return fallback;
}

export function OfflineHubPage({
  cold = false,
  initialTab = 'music',
  onReconnect,
}: {
  cold?: boolean;
  initialTab?: OfflineHubTab;
  onReconnect?: () => void;
}) {
  const connected = useOnlineStatus();
  const isOffline = cold || !connected;
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get('tab'), initialTab);
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [videoItems, setVideoItems] = useState<NativeOfflineItem[]>([]);
  const [videoLoading, setVideoLoading] = useState(false);

  useDocumentTitle(isOffline ? '离线模式' : '离线中心');

  const owner = readerId();
  const readingQuery = useQuery({
    queryKey: ['downloads', owner],
    queryFn: () => downloads(owner),
    networkMode: 'always',
    retry: false,
  });

  const refreshVideos = async () => {
    const native = getNativeOfflineApi();
    if (!native) {
      setVideoItems([]);
      return;
    }
    setVideoLoading(true);
    try {
      const list = await native.list('video');
      setVideoItems(Array.isArray(list) ? list : []);
    } catch {
      setVideoItems([]);
    } finally {
      setVideoLoading(false);
    }
  };

  useEffect(() => {
    void refreshVideos();
  }, []);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => {
      setToastMsg(prev => (prev === msg ? null : prev));
    }, 2600);
  };

  const setTab = (next: OfflineHubTab) => {
    setSearchParams({ tab: next }, { replace: true });
  };

  const handlePlayOfflineVideo = (item: NativeOfflineItem) => {
    const title =
      typeof item.meta?.title === 'string' && item.meta.title
        ? item.meta.title
        : item.id;
    const launched = launchMobileNativePlayer({
      url: item.localUrl,
      title,
    });
    if (!launched) {
      window.open(item.localUrl, '_blank', 'noopener,noreferrer');
    }
  };

  const handleRemoveOfflineVideo = async (item: NativeOfflineItem) => {
    const native = getNativeOfflineApi();
    if (!native) return;
    await native.remove(item.id);
    await refreshVideos();
    showToast('已删除离线视频文件');
  };

  const readingItems = readingQuery.data ?? [];

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 pb-28 text-zinc-100 sm:px-6 sm:py-8">
      {/* 顶部离线状态栏 */}
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
        <div className="flex min-w-0 items-center gap-3">
          <div
            className={`grid h-10 w-10 shrink-0 place-items-center rounded-xl border ${
              isOffline
                ? 'border-amber-400/30 bg-amber-400/12 text-amber-300'
                : 'border-emerald-400/25 bg-emerald-400/10 text-emerald-300'
            }`}
          >
            {isOffline ? <WifiOff className="h-5 w-5" /> : <HardDrive className="h-5 w-5" />}
          </div>
          <div className="min-w-0">
            <h1 className="text-lg font-semibold text-white">
              {isOffline ? '离线模式' : '本机离线中心'}
            </h1>
            <p className="mt-0.5 text-xs text-zinc-400">
              {isOffline
                ? '当前未连接到服务器，可直接收听本机离线音乐、继续离线阅读或播放本地已下载视频。'
                : '集中管理当前设备的离线音乐、离线书库与已下载媒体。'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isOffline ? (
            <button
              type="button"
              onClick={() => (onReconnect ? onReconnect() : window.location.reload())}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              重新连接
            </button>
          ) : (
            <Link
              to="/"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
            >
              <Home className="h-3.5 w-3.5" />
              返回主页
            </Link>
          )}
          {isNativeShell() && (
            <button
              type="button"
              onClick={() => void openNativeServerSettings()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
            >
              <Server className="h-3.5 w-3.5" />
              服务器线路
            </button>
          )}
        </div>
      </div>

      {toastMsg && (
        <div
          role="status"
          className="mb-4 rounded-xl border border-amber-400/25 bg-amber-400/10 px-3.5 py-2 text-xs text-amber-200"
        >
          {toastMsg}
        </div>
      )}

      {/* 三大离线分区切换 */}
      <div
        role="tablist"
        aria-label="离线内容分类"
        className="mb-6 inline-flex flex-wrap gap-1.5 rounded-xl border border-white/8 bg-[#12141a] p-1.5"
      >
        {(
          [
            ['music', '离线音乐', Music2, null],
            ['reading', '离线阅读', BookOpen, readingItems.length || null],
            ['video', '离线影视', Film, videoItems.length || null],
          ] as const
        ).map(([id, label, Icon, badge]) => {
          const active = tab === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(id)}
              className={`inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-xs font-medium transition-colors ${
                active
                  ? 'bg-[#222634] text-white shadow-sm'
                  : 'text-zinc-400 hover:bg-white/[0.04] hover:text-zinc-200'
              }`}
            >
              <Icon className={`h-3.5 w-3.5 ${active ? 'text-amber-300' : 'text-zinc-500'}`} />
              <span>{label}</span>
              {badge !== null && (
                <span className="rounded-md bg-white/8 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-zinc-300">
                  {badge}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 内容面板 */}
      {tab === 'music' && <MusicOfflineView onShowToast={showToast} />}

      {tab === 'reading' && (
        <div className="rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:p-5">
          <OfflineList
            embedded
            items={readingItems}
            disconnected={isOffline}
            reconnect={onReconnect}
          />
        </div>
      )}

      {tab === 'video' && (
        <div className="rounded-2xl border border-white/8 bg-[#12141a] p-5">
          {videoLoading ? (
            <p className="py-10 text-center text-sm text-zinc-400">正在读取本机离线视频…</p>
          ) : videoItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-2 py-12 text-center">
              <Film className="h-8 w-8 text-zinc-500" strokeWidth={1.4} />
              <p className="text-sm text-zinc-300">当前本机还没有已下载的离线影视</p>
              <p className="max-w-md text-xs leading-relaxed text-zinc-500">
                {getNativeOfflineApi()
                  ? '原生离线文件系统已就绪，下一阶段（影视剧集离线下载）上线后，在影片播放页下载的剧集会自动出现在此处支持断网播放。'
                  : '影视大文件离线下载仅在 iOS / Android / Desktop 原生客户端壳中提供（0 VPS 流量直连落盘）。'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-white/[0.06]">
              {videoItems.map(item => {
                const title =
                  typeof item.meta?.title === 'string' && item.meta.title
                    ? item.meta.title
                    : item.id;
                const episode =
                  typeof item.meta?.episode === 'string' ? item.meta.episode : '';
                return (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-zinc-100">
                        {title}
                        {episode ? ` · ${episode}` : ''}
                      </p>
                      <p className="mt-0.5 font-mono text-xs text-zinc-400 tabular-nums">
                        {formatCacheBytes(item.bytes)}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handlePlayOfflineVideo(item)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
                      >
                        <Play className="h-3.5 w-3.5 fill-current" />
                        播放
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleRemoveOfflineVideo(item)}
                        title="删除离线视频"
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] text-zinc-400 hover:text-rose-300"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
