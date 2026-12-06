import { useEffect, useRef, useState, type MouseEvent } from 'react';
import {
  ArrowUpLeft,
  GripHorizontal,
  MessageSquare,
  MessageSquareOff,
  Pause,
  PictureInPicture2,
  Pin,
  PinOff,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  getDesktopMiniWindow,
  type DesktopResizeDirection,
} from '../lib/nativeShellBridge';
import { formatDuration } from '../lib/player';

const DESKTOP_RESIZE_HANDLES: Array<{
  dir: DesktopResizeDirection;
  className: string;
}> = [
  { dir: 'North', className: 'inset-x-3 top-0 h-[5px] cursor-n-resize' },
  { dir: 'South', className: 'inset-x-3 bottom-0 h-[5px] cursor-s-resize' },
  { dir: 'West', className: 'inset-y-3 left-0 w-[5px] cursor-w-resize' },
  { dir: 'East', className: 'inset-y-3 right-0 w-[5px] cursor-e-resize' },
  { dir: 'NorthWest', className: 'left-0 top-0 h-3 w-3 cursor-nw-resize' },
  { dir: 'NorthEast', className: 'right-0 top-0 h-3 w-3 cursor-ne-resize' },
  { dir: 'SouthWest', className: 'bottom-0 left-0 h-3 w-3 cursor-sw-resize' },
  { dir: 'SouthEast', className: 'bottom-0 right-0 h-3 w-3 cursor-se-resize' },
];

export interface PipMiniHudProps {
  kind: 'vod' | 'live';
  title?: string;
  subtitleText?: string;
  paused: boolean;
  muted: boolean;
  /** 0 ~ 1 */
  volume: number;
  danmakuEnabled: boolean;
  hasDanmaku?: boolean;
  pipWindow: Window | null;
  /** 是否运行于 CineBox Windows Desktop 原生无边框小窗模式（启用拖拽/8 向缩放/置顶切换） */
  desktopMini?: boolean;
  onTogglePlay: () => void;
  onToggleMute: () => void;
  onVolumeChange: (v01: number) => void;
  onToggleDanmaku?: () => void;
  onExitPip: () => void;
  // VOD optional controls
  currentTime?: number;
  duration?: number;
  onSeek?: (sec: number) => void;
  onPrevEpisode?: () => void;
  onNextEpisode?: () => void;
  // Live optional controls
  isLive?: boolean;
  reloading?: boolean;
  onRefreshStream?: () => void;
}

export function PipMiniHud({
  kind,
  title,
  subtitleText,
  paused,
  muted,
  volume,
  danmakuEnabled,
  hasDanmaku = true,
  pipWindow,
  desktopMini = false,
  onTogglePlay,
  onToggleMute,
  onVolumeChange,
  onToggleDanmaku,
  onExitPip,
  currentTime = 0,
  duration = 0,
  onSeek,
  onPrevEpisode,
  onNextEpisode,
  isLive = true,
  reloading = false,
  onRefreshStream,
}: PipMiniHudProps) {
  const [hovered, setHovered] = useState(false);
  const [pinnedOnTop, setPinnedOnTop] = useState(true);
  const hideTimerRef = useRef<number | null>(null);
  const suppressClickUntilRef = useRef(0);
  const actionsRef = useRef({
    onTogglePlay,
    onToggleMute,
    onToggleDanmaku,
    onExitPip,
    onSeek,
    currentTime,
    duration,
    kind,
    desktopMini,
  });
  actionsRef.current = {
    onTogglePlay,
    onToggleMute,
    onToggleDanmaku,
    onExitPip,
    onSeek,
    currentTime,
    duration,
    kind,
    desktopMini,
  };

  useEffect(() => {
    if (!desktopMini) return;
    setPinnedOnTop(true);
    // 刚进入桌面小窗时主动展示 3 秒控制条（露出拖拽区、置顶与「返回主窗」按钮），避免误以为无操作入口
    setHovered(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
    }
    hideTimerRef.current = window.setTimeout(() => {
      setHovered(false);
      hideTimerRef.current = null;
    }, 3000);
  }, [desktopMini]);

  const handleDesktopDragStart = (e: MouseEvent<HTMLDivElement>, thresholdPx = 5) => {
    if (!desktopMini || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest('button, input, a, [data-no-drag="true"]')) return;
    const miniApi = getDesktopMiniWindow();
    if (!miniApi) return;

    const startX = e.clientX;
    const startY = e.clientY;
    let dragged = false;

    const onMove = (mv: globalThis.MouseEvent) => {
      if (dragged) return;
      if (Math.hypot(mv.clientX - startX, mv.clientY - startY) >= thresholdPx) {
        dragged = true;
        suppressClickUntilRef.current = performance.now() + 600;
        cleanup();
        void miniApi.startDragging().catch(() => {});
      }
    };
    const cleanup = () => {
      window.removeEventListener('mousemove', onMove, true);
      window.removeEventListener('mouseup', cleanup, true);
      window.removeEventListener('blur', cleanup);
    };
    window.addEventListener('mousemove', onMove, true);
    window.addEventListener('mouseup', cleanup, true);
    window.addEventListener('blur', cleanup);
  };

  const handleToggleAlwaysOnTop = () => {
    const miniApi = getDesktopMiniWindow();
    if (!miniApi) return;
    const next = !pinnedOnTop;
    setPinnedOnTop(next);
    void miniApi
      .setAlwaysOnTop(next)
      .then(actual => setPinnedOnTop(Boolean(actual)))
      .catch(() => setPinnedOnTop(!next));
  };

  const bumpHud = () => {
    setHovered(true);
    if (hideTimerRef.current !== null) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
    if (!paused) {
      hideTimerRef.current = window.setTimeout(() => {
        setHovered(false);
        hideTimerRef.current = null;
      }, 2400);
    }
  };

  useEffect(() => {
    return () => {
      if (hideTimerRef.current !== null) {
        window.clearTimeout(hideTimerRef.current);
      }
    };
  }, []);

  // 置顶小窗内的快捷按键支持（桌面小窗走 capture 阶段并阻止冒泡，避免与主页面快捷键重复触发）
  useEffect(() => {
    if (!pipWindow || pipWindow.closed) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const a = actionsRef.current;
      const key = e.key.toLowerCase();
      let handled = false;
      if (e.code === 'Space') {
        handled = true;
        a.onTogglePlay();
      } else if (key === 'm') {
        handled = true;
        a.onToggleMute();
      } else if (key === 'd' && a.onToggleDanmaku) {
        handled = true;
        a.onToggleDanmaku();
      } else if (key === 'escape' || (a.desktopMini && key === 'p')) {
        handled = true;
        a.onExitPip();
      } else if (a.kind === 'vod' && a.onSeek && e.code === 'ArrowLeft') {
        handled = true;
        a.onSeek(Math.max(0, a.currentTime - 5));
      } else if (a.kind === 'vod' && a.onSeek && e.code === 'ArrowRight') {
        handled = true;
        a.onSeek(Math.min(a.duration || a.currentTime + 5, a.currentTime + 5));
      }
      if (handled) {
        e.preventDefault();
        if (a.desktopMini) {
          e.stopImmediatePropagation();
        }
      }
    };
    pipWindow.addEventListener('keydown', onKeyDown, true);
    return () => {
      try {
        pipWindow.removeEventListener('keydown', onKeyDown, true);
      } catch {
        // ignore
      }
    };
  }, [pipWindow]);

  const showChrome = hovered || paused;
  const pct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;

  const handleProgressClick = (e: MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (!onSeek || duration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    onSeek(ratio * duration);
  };

  return (
    <div
      className={`pointer-events-auto relative h-full w-full select-none ${
        desktopMini ? 'ring-1 ring-inset ring-white/15' : ''
      }`}
      onMouseDown={e => handleDesktopDragStart(e, 5)}
      onMouseMove={bumpHud}
      onMouseEnter={bumpHud}
      onMouseLeave={() => {
        if (hideTimerRef.current !== null) {
          window.clearTimeout(hideTimerRef.current);
          hideTimerRef.current = null;
        }
        setHovered(false);
      }}
      onClick={() => {
        if (performance.now() < suppressClickUntilRef.current) return;
        onTogglePlay();
        bumpHud();
      }}
      onDoubleClick={e => {
        e.stopPropagation();
        onExitPip();
      }}
    >
      {/* 桌面原生无边框小窗 8 向原生缩放热区 */}
      {desktopMini &&
        DESKTOP_RESIZE_HANDLES.map(handle => (
          <div
            key={handle.dir}
            data-no-drag="true"
            onMouseDown={e => {
              if (e.button !== 0) return;
              e.stopPropagation();
              e.preventDefault();
              void getDesktopMiniWindow()?.startResizeDragging(handle.dir).catch(() => {});
            }}
            onClick={e => e.stopPropagation()}
            onDoubleClick={e => e.stopPropagation()}
            className={`absolute z-40 ${handle.className}`}
          />
        ))}
      {/* 外挂文本字幕（点播模式下同步保留在置顶小窗内） */}
      {subtitleText && (
        <div
          className={`pointer-events-none absolute inset-x-3 z-10 flex justify-center text-center transition-[bottom] duration-200 ${
            showChrome ? 'bottom-12' : 'bottom-3'
          }`}
        >
          <span className="whitespace-pre-line rounded bg-black/70 px-2.5 py-0.5 text-[12px] leading-snug text-zinc-50 shadow">
            {subtitleText}
          </span>
        </div>
      )}

      {/* 顶部轻浮标题与返回按钮 */}
      <div
        onMouseDown={e => {
          e.stopPropagation();
          handleDesktopDragStart(e, 3);
        }}
        onClick={e => e.stopPropagation()}
        onDoubleClick={e => {
          const target = e.target as HTMLElement | null;
          if (target?.closest('button, input, a')) return;
          e.stopPropagation();
          onExitPip();
        }}
        title={desktopMini ? '按住拖动小窗位置 · 双击返回主窗口' : undefined}
        className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-2 bg-gradient-to-b from-black/82 via-black/38 to-transparent px-2.5 pb-5 pt-2 transition-opacity duration-200 ${
          desktopMini ? 'cursor-grab active:cursor-grabbing' : ''
        } ${showChrome ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      >
        <div className="flex min-w-0 items-center gap-1.5 rounded-full border border-white/12 bg-black/55 px-2 py-0.5 text-[11px] text-zinc-100 backdrop-blur-sm">
          {desktopMini && (
            <GripHorizontal className="h-3 w-3 shrink-0 text-zinc-400" strokeWidth={1.8} />
          )}
          {kind === 'live' && (
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                isLive ? 'bg-red-500 shadow-[0_0_0_2px_rgba(239,68,68,0.3)]' : 'bg-zinc-500'
              }`}
            />
          )}
          <span className="truncate font-medium">
            {title || (kind === 'live' ? '直播画中画' : '视频画中画')}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {desktopMini && (
            <button
              type="button"
              onClick={handleToggleAlwaysOnTop}
              title={pinnedOnTop ? '取消窗口置顶' : '恢复窗口置顶'}
              aria-label={pinnedOnTop ? '取消置顶' : '窗口置顶'}
              className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md border backdrop-blur-sm transition-colors ${
                pinnedOnTop
                  ? 'border-amber-400/40 bg-amber-400/20 text-amber-200 hover:bg-amber-400/30'
                  : 'border-white/14 bg-black/60 text-zinc-300 hover:bg-black/80 hover:text-white'
              }`}
            >
              {pinnedOnTop ? (
                <Pin className="h-3 w-3" strokeWidth={2} />
              ) : (
                <PinOff className="h-3 w-3" strokeWidth={2} />
              )}
            </button>
          )}

          <button
            type="button"
            onClick={onExitPip}
            title="返回主窗口 (Esc)"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/14 bg-black/60 px-2 py-1 text-[11px] font-medium text-zinc-100 backdrop-blur-sm transition-colors hover:border-amber-400/40 hover:bg-black/80 hover:text-amber-200"
          >
            <ArrowUpLeft className="h-3 w-3" strokeWidth={2} />
            <span>返回主窗</span>
          </button>
        </div>
      </div>

      {/* 暂停态居中大播放按钮 */}
      {paused && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <div className="flex h-11 w-11 items-center justify-center rounded-full border border-white/20 bg-black/65 text-zinc-100 shadow-lg backdrop-blur-sm">
            <Play className="ml-0.5 h-5 w-5 fill-current" />
          </div>
        </div>
      )}

      {/* 底部精简控制栏 */}
      <div
        onClick={e => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-20 flex flex-col gap-1 bg-gradient-to-t from-black/90 via-black/55 to-transparent px-2.5 pb-2 pt-5 transition-opacity duration-200 ${
          showChrome ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* 点播迷你进度条 */}
        {kind === 'vod' && duration > 0 && (
          <div
            onClick={handleProgressClick}
            className="group relative flex h-3.5 cursor-pointer items-center"
          >
            <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/25 transition-[height] group-hover:h-[4.5px]">
              <div
                className="absolute inset-y-0 left-0 bg-[#e5a93c]"
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}

        <div className="flex items-center justify-between gap-1.5">
          {/* 左侧播放控制 */}
          <div className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              onClick={onTogglePlay}
              title={paused ? '播放 (Space)' : '暂停 (Space)'}
              aria-label={paused ? '播放' : '暂停'}
              className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-100 transition-colors hover:bg-white/12"
            >
              {paused ? (
                <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
              ) : (
                <Pause className="h-3.5 w-3.5 fill-current" />
              )}
            </button>

            {kind === 'vod' && onPrevEpisode && (
              <button
                type="button"
                onClick={onPrevEpisode}
                title="上一集"
                aria-label="上一集"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/12 hover:text-white"
              >
                <SkipBack className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            )}

            {kind === 'vod' && onNextEpisode && (
              <button
                type="button"
                onClick={onNextEpisode}
                title="下一集"
                aria-label="下一集"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/12 hover:text-white"
              >
                <SkipForward className="h-3.5 w-3.5" strokeWidth={1.75} />
              </button>
            )}

            {kind === 'live' && onRefreshStream && (
              <button
                type="button"
                onClick={onRefreshStream}
                title="刷新直播流"
                aria-label="刷新直播流"
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/12 hover:text-white"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${reloading ? 'animate-spin text-amber-300' : ''}`}
                  strokeWidth={1.8}
                />
              </button>
            )}

            {/* 静音与紧凑音量滑块 */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onToggleMute}
                title={muted ? '取消静音 (M)' : '静音 (M)'}
                aria-label={muted ? '取消静音' : '静音'}
                className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/12 hover:text-white"
              >
                {muted || volume <= 0 ? (
                  <VolumeX className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
                ) : (
                  <Volume2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={e => onVolumeChange(Number(e.target.value))}
                aria-label="音量"
                className="h-1 w-14 cursor-pointer accent-[#e5a93c]"
              />
            </div>

            {kind === 'vod' && duration > 0 && (
              <span className="ml-1 truncate font-mono text-[10.5px] tabular-nums text-zinc-300">
                {formatDuration(currentTime)}
                <span className="text-zinc-500"> / {formatDuration(duration)}</span>
              </span>
            )}
          </div>

          {/* 右侧：弹幕开关 */}
          <div className="flex shrink-0 items-center gap-1">
            {onToggleDanmaku && (
              <button
                type="button"
                onClick={onToggleDanmaku}
                title={danmakuEnabled ? '关闭弹幕 (D)' : '开启弹幕 (D)'}
                aria-label={danmakuEnabled ? '关闭弹幕' : '开启弹幕'}
                className={`inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors ${
                  danmakuEnabled && hasDanmaku
                    ? 'border-amber-400/35 bg-amber-400/18 text-amber-200'
                    : 'border-white/10 bg-white/[0.06] text-zinc-400 hover:bg-white/12 hover:text-zinc-200'
                }`}
              >
                {danmakuEnabled ? (
                  <MessageSquare className="h-3 w-3" strokeWidth={1.8} />
                ) : (
                  <MessageSquareOff className="h-3 w-3" strokeWidth={1.8} />
                )}
                <span>弹幕</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface PipStagePlaceholderProps {
  danmakuEnabled: boolean;
  onReturnToMain: () => void;
}

export function PipStagePlaceholder({
  danmakuEnabled,
  onReturnToMain,
}: PipStagePlaceholderProps) {
  return (
    <div
      onClick={e => e.stopPropagation()}
      className="absolute inset-0 z-40 flex flex-col items-center justify-center gap-3 bg-[#08090d]/95 p-6 text-center backdrop-blur-sm"
    >
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-amber-400/30 bg-amber-400/12 text-amber-300 shadow-[0_0_24px_rgba(245,184,65,0.12)]">
        <PictureInPicture2 className="h-5 w-5" strokeWidth={1.75} />
      </div>
      <div className="space-y-1">
        <p className="text-sm font-medium text-zinc-100">正在置顶画中画小窗中播放</p>
        <p className="text-xs text-zinc-400">
          {danmakuEnabled
            ? '弹幕已同步渲染至小窗 · 可切换其他软件边看边用'
            : '画中画弹幕已暂停 · 可在小窗底部随时开启'}
        </p>
      </div>
      <button
        type="button"
        onClick={onReturnToMain}
        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 px-3.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/25"
      >
        <ArrowUpLeft className="h-3.5 w-3.5" strokeWidth={1.8} />
        <span>返回主窗口播放</span>
      </button>
    </div>
  );
}
