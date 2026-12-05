import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Bookmark,
  LayoutGrid,
  Maximize2,
  MessageSquare,
  MessageSquareOff,
  Minimize2,
  PictureInPicture2,
  RefreshCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { LivePlayer, type LivePlayerHandle } from '../components/live/LivePlayer';
import { LiveShell } from '../components/live/LiveShell';
import { proxyImageUrl } from '../lib/api';
import { isIosDevice, isMobileDevice } from '../lib/mobile';
import { liveApi, subscribeLiveDanmaku } from '../lib/liveApi';
import {
  addRoomToMultiSlots,
  assignDualSlot,
  formatOnlineCount,
  PLATFORM_META,
  type LiveDanmakuEvent,
  type LivePlatform,
  type WebLivePlatform,
} from '../lib/liveTypes';
import { useDocumentTitle } from '../lib/useDocumentTitle';

interface StageBullet {
  key: string;
  text: string;
  color: string;
  lane: number;
}

export function LiveWatchPage() {
  const { platform: rawPlatform = 'bilibili', roomId: rawRoomId = '' } = useParams();
  const platform = rawPlatform as LivePlatform;
  const roomId = decodeURIComponent(rawRoomId);
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const playerRef = useRef<LivePlayerHandle | null>(null);
  const stageContainerRef = useRef<HTMLDivElement | null>(null);
  const chatListRef = useRef<HTMLDivElement | null>(null);

  const [quality, setQuality] = useState<number | undefined>(undefined);
  const [line, setLine] = useState<string>('');
  const [sourceIdx, setSourceIdx] = useState(0);
  const [muted, setMuted] = useState(false);
  const [volume, setVolume] = useState(85);
  const [showStageDanmaku, setShowStageDanmaku] = useState(true);
  const [danmakuStatus, setDanmakuStatus] = useState('未连接');
  const [messages, setMessages] = useState<LiveDanmakuEvent[]>([]);
  const [stageBullets, setStageBullets] = useState<StageBullet[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(curr => (curr === msg ? null : curr)), 2200);
  };

  const {
    data: resolved,
    isLoading,
    error,
    refetch,
  } = useQuery({
    queryKey: ['live', 'resolve', platform, roomId, quality, line],
    queryFn: () => liveApi.resolveRoom(platform, roomId, quality, line || undefined),
    enabled: Boolean(platform && roomId),
    retry: 1,
    refetchOnWindowFocus: false,
  });

  const { data: favData } = useQuery({
    queryKey: ['live', 'favorites'],
    queryFn: () => liveApi.getFavorites(false),
    staleTime: 30_000,
  });

  const favId = `${platform}:${resolved?.roomId || roomId}`;
  const isFav = useMemo(
    () => (favData?.items ?? []).some(f => f.id === favId),
    [favData?.items, favId],
  );

  useDocumentTitle(resolved ? `${resolved.anchorName} · 直播` : '直播间');

  const toggleFavMut = useMutation({
    mutationFn: async () => {
      if (isFav) {
        await liveApi.removeFavorite(favId);
        return false;
      }
      await liveApi.addFavorite({
        platform,
        roomId: resolved?.roomId || roomId,
        anchorName: resolved?.anchorName || roomId,
        avatar: resolved?.avatar || '',
        title: resolved?.title || '',
      });
      return true;
    },
    onSuccess: added => {
      void queryClient.invalidateQueries({ queryKey: ['live', 'favorites'] });
      showToast(added ? '已收藏该主播' : '已取消收藏');
    },
  });

  // Subscribe live danmaku via SSE
  useEffect(() => {
    if (platform !== 'bilibili' && platform !== 'huya' && platform !== 'douyu') {
      setDanmakuStatus('该来源无弹幕');
      return;
    }
    const targetRoomId = resolved?.roomId || roomId;
    if (!targetRoomId) return;

    setMessages([]);
    setStageBullets([]);
    let lane = 0;

    const unsub = subscribeLiveDanmaku(platform as WebLivePlatform, targetRoomId, ev => {
      if (ev.type === 'status') {
        setDanmakuStatus(ev.text);
        return;
      }
      setMessages(prev => {
        const next = [...prev, ev];
        return next.length > 200 ? next.slice(-200) : next;
      });
      const bulletKey = `${ev.receivedAt}_${Math.random().toString(36).slice(2, 7)}`;
      const assignedLane = lane++ % 6;
      setStageBullets(prev => [
        ...prev.slice(-18),
        {
          key: bulletKey,
          text: ev.text,
          color: ev.color || '#eef0f5',
          lane: assignedLane,
        },
      ]);
      window.setTimeout(() => {
        setStageBullets(prev => prev.filter(b => b.key !== bulletKey));
      }, 6500);
    });

    return () => {
      unsub();
    };
  }, [platform, resolved?.roomId, roomId]);

  useEffect(() => {
    const el = chatListRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (nearBottom) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages]);

  const meta = PLATFORM_META[platform] || PLATFORM_META.direct;
  const currentRef = {
    platform,
    roomId: resolved?.roomId || roomId,
    anchorName: resolved?.anchorName || roomId,
    avatar: resolved?.avatar || '',
    title: resolved?.title || '',
  };

  const [isFullscreen, setIsFullscreen] = useState(false);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  const handleFullscreen = () => {
    const el = stageContainerRef.current;
    if (!el) return;
    const orientation = (
      screen as Screen & {
        orientation?: { lock?: (mode: string) => Promise<void>; unlock?: () => void };
      }
    ).orientation;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
      try {
        orientation?.unlock?.();
      } catch {
        // ignore
      }
      return;
    }
    const video = playerRef.current?.getVideo() as
      | (HTMLVideoElement & { webkitEnterFullscreen?: () => void })
      | null;
    if (typeof el.requestFullscreen === 'function') {
      void el
        .requestFullscreen()
        .then(() => {
          if (isMobileDevice()) void orientation?.lock?.('landscape').catch(() => {});
        })
        .catch(() => {
          video?.webkitEnterFullscreen?.();
        });
      return;
    }
    video?.webkitEnterFullscreen?.();
  };

  const iosDevice = isIosDevice();

  return (
    <LiveShell
      fullBleed
      rightSlot={
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => navigate('/live')}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-200 hover:bg-[#212530]"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span>大厅</span>
          </button>
          <button
            type="button"
            onClick={() => {
              addRoomToMultiSlots(currentRef);
              navigate('/live/multi');
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-200 hover:bg-[#212530]"
          >
            <LayoutGrid className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span className="hidden sm:inline">加入多屏</span>
          </button>
          <button
            type="button"
            onClick={() => {
              assignDualSlot('a', currentRef);
              navigate('/live/studio');
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-[#5bb8f5] hover:bg-[#212530]"
            title="作为 A 路进入双房合并"
          >
            <PictureInPicture2 className="h-3.5 w-3.5" strokeWidth={1.5} />
            <span className="hidden sm:inline">双房合并</span>
          </button>
          <button
            type="button"
            onClick={() => toggleFavMut.mutate()}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
              isFav
                ? 'border-amber-400/40 bg-amber-400/15 text-amber-300'
                : 'border-white/[0.08] bg-[#191c24] text-zinc-200 hover:bg-[#212530]'
            }`}
          >
            <Bookmark
              className="h-3.5 w-3.5"
              strokeWidth={1.5}
              fill={isFav ? 'currentColor' : 'none'}
            />
            <span>{isFav ? '已收藏' : '收藏'}</span>
          </button>
        </div>
      }
    >
      <div className="mx-auto grid max-w-[1600px] grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px]">
        {/* 左侧主监视器与控制条 */}
        <div className="flex flex-col border-b border-white/[0.08] lg:border-b-0 lg:border-r">
          {/* 房间抬头 */}
          <div className="flex items-center justify-between gap-3 border-b border-white/[0.08] bg-[#0b0c10] px-4 py-3">
            <div className="flex min-w-0 items-center gap-3">
              <div className="h-9 w-9 shrink-0 overflow-hidden rounded-lg border border-white/[0.08] bg-[#12141a]">
                {resolved?.avatar ? (
                  <img
                    src={proxyImageUrl(resolved.avatar)}
                    alt={resolved.anchorName}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-xs text-zinc-400">
                    {(resolved?.anchorName || roomId).slice(0, 1)}
                  </div>
                )}
              </div>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-medium text-zinc-100">
                  {resolved?.title || `${meta.name} ${roomId}`}
                </h1>
                <div className="mt-0.5 flex min-w-0 items-center gap-2 text-xs text-zinc-400">
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: meta.dotColor }}
                  />
                  <span className="truncate">{resolved?.anchorName || roomId}</span>
                  <span className="shrink-0">·</span>
                  <span className="shrink-0 font-mono tabular-nums text-zinc-500">
                    {resolved?.isLive
                      ? `在线 ${formatOnlineCount(resolved.online)}`
                      : isLoading
                        ? '解析中'
                        : '未开播'}
                  </span>
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void refetch()}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#191c24] px-2.5 text-xs text-zinc-300 hover:bg-[#212530] sm:h-8"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>刷新流</span>
            </button>
          </div>

          {/* 16:9 播放舞台（手机端吸顶，翻弹幕不丢画面；全屏态内嵌退出按钮） */}
          <div
            ref={stageContainerRef}
            className="safe-sticky-live sticky z-20 aspect-video w-full overflow-hidden bg-[#06070a] lg:static"
          >
            {error ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
                <p className="text-sm text-red-400">
                  {error instanceof Error ? error.message : '直播间解析失败'}
                </p>
                <button
                  type="button"
                  onClick={() => void refetch()}
                  className="h-9 rounded-lg border border-white/10 bg-[#191c24] px-3 text-xs text-zinc-200 hover:bg-[#212530] sm:h-8"
                >
                  重试解析
                </button>
              </div>
            ) : resolved && !resolved.isLive ? (
              <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
                <p className="text-sm font-medium text-zinc-200">主播当前未开播</p>
                <p className="text-xs text-zinc-500">
                  可先收藏该主播，开播后会在大厅「收藏主播」栏自动亮起绿点
                </p>
              </div>
            ) : (
              <LivePlayer
                ref={playerRef}
                sources={resolved?.sources ?? []}
                activeSourceIndex={sourceIdx}
                muted={muted}
                volume={volume / 100}
                label={resolved?.anchorName}
                onRequestRefreshSources={() => void refetch()}
              />
            )}

            {/* 全屏状态下内嵌退出全屏与静音快捷浮钮，避免 Android 全屏后控制栏被隐藏在容器外 */}
            {isFullscreen && (
              <div className="absolute bottom-4 right-4 z-30 flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMuted(m => !m)}
                  aria-label={muted ? '取消静音' : '静音'}
                  className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-white/15 bg-black/75 text-zinc-100 backdrop-blur-sm"
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" strokeWidth={1.5} />
                  ) : (
                    <Volume2 className="h-4 w-4" strokeWidth={1.5} />
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleFullscreen}
                  aria-label="退出全屏"
                  className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-white/15 bg-black/75 px-3 text-xs font-medium text-zinc-100 backdrop-blur-sm"
                >
                  <Minimize2 className="h-4 w-4" strokeWidth={1.5} />
                  <span>退出全屏</span>
                </button>
              </div>
            )}

            {/* 画面弹幕层（由右边缘左移穿透整个舞台，手机端限 4 轨防裁剪） */}
            {showStageDanmaku && stageBullets.length > 0 && (
              <div className="pointer-events-none absolute inset-x-0 top-2 bottom-1/3 overflow-hidden sm:top-3 sm:bottom-1/2">
                {stageBullets.map(b => (
                  <div
                    key={b.key}
                    className="absolute left-full whitespace-nowrap text-xs font-medium drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] sm:text-sm"
                    style={{
                      top: `${(b.lane % 4) * 24 + 4}px`,
                      color: b.color,
                      animation: 'live-dm-slide 7.5s linear forwards',
                    }}
                  >
                    {b.text}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* 底部导播控制条 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 bg-[#0b0c10] px-4 py-2.5 sm:gap-3 sm:py-3">
            <div className="flex flex-wrap items-center gap-2">
              {resolved && resolved.qualities.length > 0 && (
                <select
                  aria-label="切换画质"
                  value={quality ?? resolved.requestedQuality}
                  onChange={e => {
                    setQuality(Number(e.target.value));
                    setSourceIdx(0);
                  }}
                  className="h-9 rounded-lg border border-white/[0.08] bg-[#12141a] px-2.5 text-xs text-zinc-200 focus:border-white/20 focus:outline-none sm:h-8"
                >
                  {resolved.qualities.map(q => (
                    <option key={q.value} value={q.value}>
                      {q.label}
                    </option>
                  ))}
                </select>
              )}

              {resolved && resolved.lines.length > 1 && (
                <select
                  aria-label="切换线路"
                  value={platform === 'douyu' ? line || resolved.line || '' : String(sourceIdx)}
                  onChange={e => {
                    if (platform === 'douyu') {
                      setLine(e.target.value);
                    } else {
                      setSourceIdx(Number(e.target.value));
                    }
                  }}
                  className="h-9 rounded-lg border border-white/[0.08] bg-[#12141a] px-2.5 text-xs text-zinc-200 focus:border-white/20 focus:outline-none sm:h-8"
                >
                  {resolved.lines.map(l => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
              )}

              <button
                type="button"
                onClick={() => setShowStageDanmaku(v => !v)}
                className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors sm:h-8 ${
                  showStageDanmaku
                    ? 'border-white/15 bg-[#191c24] text-zinc-100'
                    : 'border-white/[0.08] bg-[#12141a] text-zinc-400'
                }`}
              >
                {showStageDanmaku ? (
                  <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.5} />
                ) : (
                  <MessageSquareOff className="h-3.5 w-3.5" strokeWidth={1.5} />
                )}
                <span>画内弹幕</span>
              </button>
            </div>

            <div className="flex items-center gap-2.5">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setMuted(m => !m)}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-[#12141a] text-zinc-300 hover:bg-[#191c24] sm:h-8 sm:w-8"
                  aria-label={muted ? '取消静音' : '静音'}
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" strokeWidth={1.5} />
                  ) : (
                    <Volume2 className="h-4 w-4" strokeWidth={1.5} />
                  )}
                </button>
                {!iosDevice && (
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={muted ? 0 : volume}
                    onChange={e => {
                      const v = Number(e.target.value);
                      setVolume(v);
                      if (v > 0 && muted) setMuted(false);
                    }}
                    aria-label="音量"
                    className="h-1 w-20 accent-amber-400 sm:w-24"
                  />
                )}
              </div>

              <button
                type="button"
                onClick={handleFullscreen}
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-white/[0.08] bg-[#12141a] text-zinc-300 hover:bg-[#191c24] sm:h-8 sm:w-8"
                aria-label="全屏"
              >
                <Maximize2 className="h-4 w-4" strokeWidth={1.5} />
              </button>
            </div>
          </div>
        </div>

        {/* 右侧实时弹幕栏（手机端自适应剩余视口高度，减少双层滚动冲突） */}
        <aside className="flex h-[calc(100dvh-390px)] min-h-[260px] flex-col bg-[#0b0c10] lg:h-[calc(100dvh-108px)]">
          <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3">
            <span className="text-sm font-medium text-zinc-100">实时弹幕</span>
            <span className="font-mono text-[11px] text-zinc-400">{danmakuStatus}</span>
          </div>

          <div
            ref={chatListRef}
            className="flex flex-1 flex-col gap-2 overflow-y-auto px-4 py-3 text-[13px] leading-5"
          >
            {messages.length === 0 ? (
              <div className="my-auto text-center text-xs text-zinc-500">等待弹幕消息…</div>
            ) : (
              messages.map((m, idx) => (
                <div
                  key={`${m.receivedAt}_${idx}`}
                  className={
                    m.type === 'superchat'
                      ? 'rounded-lg border border-amber-400/30 bg-amber-400/10 p-2 text-xs'
                      : 'break-words'
                  }
                >
                  {m.type === 'superchat' && (
                    <div className="mb-1 flex items-center justify-between font-mono text-[11px] text-amber-300">
                      <span>{m.user}</span>
                      <span>¥{m.price}</span>
                    </div>
                  )}
                  {m.type !== 'superchat' && (
                    <span className="mr-1.5 font-medium text-zinc-400">{m.user}</span>
                  )}
                  <span style={{ color: m.color || '#eef0f5' }}>{m.text}</span>
                </div>
              ))
            )}
          </div>
        </aside>
      </div>

      {toast && (
        <div className="safe-toast-play fixed left-1/2 z-50 -translate-x-1/2 rounded-lg border border-white/15 bg-[#191c24] px-3.5 py-2 text-xs text-zinc-100 shadow-lg">
          {toast}
        </div>
      )}
    </LiveShell>
  );
}
