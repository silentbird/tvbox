import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import type Hls from 'hls.js';
import type mpegts from 'mpegts.js';
import { AlertCircle, Download, Loader2, Play, RefreshCw } from 'lucide-react';
import { loadHls, loadMpegts } from '../../lib/loadMediaEngines';
import {
  clearDirectPlayRule,
  getInstalledExtensionVersionSync,
  resolveLivePlaybackUrl,
  useDirectPlayExtension,
} from '../../lib/directPlayExtension';
import { canInstallDesktopExtension, isMobileDevice } from '../../lib/mobile';
import { isNativeShell, type EmbeddedNativePlayerApi } from '../../lib/nativeShellBridge';
import type { BufferedRange } from '../../lib/liveSync';
import type { LiveStreamSource } from '../../lib/liveTypes';
import { ExtensionGuideModal } from '../ExtensionGuideModal';

let nextLiveRuleSlot = 1;
const HLS_NOT_FOUND = '未找到直播清单（HTTP 404），请检查链接或切换信号';

export interface LivePlayerHandle {
  getVideo: () => HTMLVideoElement | null;
  getBufferedRanges: () => BufferedRange[];
  getEdge: (now?: number) => number | null;
  reload: () => void;
}

export interface LivePlayerProps {
  sources: LiveStreamSource[];
  activeSourceIndex?: number;
  muted?: boolean;
  volume?: number; // 0 ~ 1
  paused?: boolean;
  /** 双房合并模式由外部 Sync 引擎接管播放速率与延迟缓冲，禁用播放器自带追帧 */
  syncManaged?: boolean;
  /** 仅用于显示加载/错误提示时的清晰标识 */
  label?: string;
  /** 若当前线路长时间无首帧且存在备选线路，超时自动切换下一条线路（ms） */
  autoFallbackTimeoutMs?: number;
  className?: string;
  videoStyle?: CSSProperties;
  onStateChange?: (state: 'loading' | 'playing' | 'error' | 'idle', message?: string) => void;
  onActiveSourceChange?: (index: number) => void;
  onRequestRefreshSources?: () => void;
  iosPlayer?: EmbeddedNativePlayerApi;
  onRequestIosPlayer?: () => void;
}

export const LivePlayer = forwardRef<LivePlayerHandle, LivePlayerProps>(function LivePlayer(
  {
    sources,
    activeSourceIndex = 0,
    muted = false,
    volume = 1,
    paused = false,
    syncManaged = false,
    label,
    autoFallbackTimeoutMs = 0,
    className = '',
    videoStyle,
    onStateChange,
    onActiveSourceChange,
    onRequestRefreshSources,
    iosPlayer,
    onRequestIosPlayer,
  },
  ref,
) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const flvRef = useRef<mpegts.Player | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const latestEdgeRef = useRef<{ end: number; at: number } | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryAttemptRef = useRef(0);
  const extSlotRef = useRef<number>(1 + ((nextLiveRuleSlot++ - 1) % 15));
  const {
    installed: extInstalled,
    version: extVersion,
    needsUpdate: extNeedsUpdate,
    extensionSupported: extSupported,
    recheck: recheckExt,
  } = useDirectPlayExtension();
  const [extGuideOpen, setExtGuideOpen] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const onStateChangeRef = useRef(onStateChange);
  const onActiveSourceChangeRef = useRef(onActiveSourceChange);
  const onRefreshRef = useRef(onRequestRefreshSources);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  onStateChangeRef.current = onStateChange;
  onActiveSourceChangeRef.current = onActiveSourceChange;
  onRefreshRef.current = onRequestRefreshSources;

  const [sourceIdx, setSourceIdx] = useState(activeSourceIndex);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    setSourceIdx(activeSourceIndex);
    retryAttemptRef.current = 0;
  }, [activeSourceIndex, sources]);

  useEffect(() => {
    onActiveSourceChangeRef.current?.(sourceIdx);
  }, [sourceIdx]);

  useImperativeHandle(
    ref,
    () => ({
      getVideo: () => videoRef.current,
      getBufferedRanges: () => {
        const video = videoRef.current;
        if (!video) return [];
        const ranges: BufferedRange[] = [];
        for (let i = 0; i < video.buffered.length; i++) {
          ranges.push([video.buffered.start(i), video.buffered.end(i)]);
        }
        if (ranges.length) {
          const end = ranges[ranges.length - 1][1];
          const prev = latestEdgeRef.current;
          if (!prev || end > prev.end + 0.01) {
            latestEdgeRef.current = { end, at: performance.now() };
          }
        }
        return ranges;
      },
      getEdge: (now = performance.now()) => {
        const latest = latestEdgeRef.current;
        if (!latest) return null;
        return latest.end + Math.min(5, (now - latest.at) / 1000);
      },
      reload: () => {
        retryAttemptRef.current = 0;
        setReloadNonce(n => n + 1);
      },
    }),
    [],
  );

  // Sync volume & muted & paused
  useEffect(() => {
    if (iosPlayer) {
      void iosPlayer.setMuted(muted).catch(() => {});
      void iosPlayer.setVolume(volume).catch(() => {});
      return;
    }
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
    video.volume = Math.max(0, Math.min(1, volume));
  }, [muted, volume, iosPlayer]);

  useEffect(() => {
    if (iosPlayer) {
      void (paused ? iosPlayer.pause() : iosPlayer.play()).catch(() => {});
      return;
    }
    const video = videoRef.current;
    if (!video || syncManaged) return;
    if (paused) {
      video.pause();
    } else if (video.readyState >= 2) {
      void video.play().catch(() => {});
    }
  }, [paused, syncManaged, iosPlayer]);

  // Attach / destroy media engine
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const clearPendingRetry = () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
    };

    const cleanupEngine = () => {
      clearPendingRetry();
      if (flvRef.current) {
        try {
          flvRef.current.pause();
          flvRef.current.unload();
          flvRef.current.detachMediaElement();
          flvRef.current.destroy();
        } catch {
          // ignore
        }
        flvRef.current = null;
      }
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // ignore
        }
        hlsRef.current = null;
      }
      latestEdgeRef.current = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    cleanupEngine();

    if (!sources.length) {
      setStatus('idle');
      setErrorText('');
      onStateChangeRef.current?.('idle');
      return cleanupEngine;
    }

    const src = sources[sourceIdx] ?? sources[0];
    if (!src) {
      setStatus('error');
      setErrorText('没有可用的直播线路');
      onStateChangeRef.current?.('error', '没有可用的直播线路');
      return cleanupEngine;
    }

    // 纯前端直连直播 CDN（已禁止服务端直播流代理以节省 VPS 流量）
    const playUrl = src.url;
    const needsCustomHeaders = Boolean(src.headers && Object.keys(src.headers).length > 0);
    const isMixedContentBlocked =
      !isNativeShell() &&
      typeof window !== 'undefined' &&
      window.location.protocol === 'https:' &&
      /^http:\/\//i.test(playUrl);
    let disposed = false;
    let loadTimeoutTimer: number | null = null;
    const clearLoadTimeout = () => {
      if (loadTimeoutTimer !== null) {
        window.clearTimeout(loadTimeoutTimer);
        loadTimeoutTimer = null;
      }
    };

    setStatus('loading');
    setErrorText('');
    setAutoplayBlocked(false);
    onStateChangeRef.current?.('loading');

    const scheduleFallback = (reason: string) => {
      clearLoadTimeout();
      if (disposed || retryTimerRef.current !== null) return;
      if (!iosPlayer && onRequestIosPlayer) {
        onRequestIosPlayer();
        return;
      }
      if (sourceIdx + 1 < sources.length) {
        setStatus('loading');
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          if (!disposed) setSourceIdx(idx => idx + 1);
        }, 350);
        return;
      }
      retryAttemptRef.current += 1;
      if (!isMixedContentBlocked && retryAttemptRef.current <= 2) {
        const waitMs = 1500 * retryAttemptRef.current;
        setStatus('loading');
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          if (!disposed) {
            onRefreshRef.current?.();
            setReloadNonce(n => n + 1);
          }
        }, waitMs);
        return;
      }
      const mixedHint = isMixedContentBlocked
        ? '（当前为 HTTPS 页面，浏览器会拦截 HTTP 直播流；请切换 HTTPS 线路、开启「仅 HTTPS」筛选，或使用桌面端/移动端客户端播放）'
        : '';
      const extHint =
        !mixedHint && needsCustomHeaders && canInstallDesktopExtension() && !getInstalledExtensionVersionSync()
          ? '（需要安装直连扩展注入平台请求头，已禁止服务器代理）'
          : !mixedHint && needsCustomHeaders && !isNativeShell() && !canInstallDesktopExtension()
            ? '（当前移动浏览器限制直连带自定义请求头的流，可切换其他线路或使用安卓客户端）'
            : '';
      const finalErr = `${reason || '直播流中断'}${mixedHint || extHint}`;
      setStatus('error');
      setErrorText(finalErr);
      onStateChangeRef.current?.('error', finalErr);
    };

    if (isMixedContentBlocked) {
      scheduleFallback('当前线路为 HTTP 协议，HTTPS 页面无法直接播放');
      return () => {
        disposed = true;
        clearLoadTimeout();
        cleanupEngine();
      };
    }

    if (autoFallbackTimeoutMs > 0 && (sourceIdx + 1 < sources.length || onRequestIosPlayer || iosPlayer)) {
      loadTimeoutTimer = window.setTimeout(() => {
        loadTimeoutTimer = null;
        if (!disposed) {
          scheduleFallback('当前线路连接超时，正在切换备选线路');
        }
      }, autoFallbackTimeoutMs);
    }

    const onPlaying = () => {
      if (disposed) return;
      clearLoadTimeout();
      clearPendingRetry();
      retryAttemptRef.current = 0;
      setAutoplayBlocked(false);
      setStatus('playing');
      setErrorText('');
      onStateChangeRef.current?.('playing');
    };

    // WebKit 拉流失败时，让客户端携带原始请求头拉流，网页继续绘制弹幕和播控。
    if (iosPlayer) {
      const unsubscribe = iosPlayer.onEvent(event => {
        if (event.type === 'ready') {
          if (pausedRef.current) void iosPlayer.pause().catch(() => {});
          onPlaying();
        }
        if (event.type === 'error' || event.type === 'ended') scheduleFallback('内置播放器连接中断');
      });
      void iosPlayer.load({ url: playUrl, headers: src.headers, title: label })
        .catch(() => scheduleFallback('内置播放器启动失败'));
      return () => {
        disposed = true;
        clearLoadTimeout();
        unsubscribe();
        void iosPlayer.stop().catch(() => {});
        cleanupEngine();
      };
    }

    const onWaiting = () => {
      if (disposed) return;
      if (video.readyState < 3) {
        setStatus('loading');
      }
    };

    const onVideoError = () => {
      if (disposed) return;
      const code = video.error?.code;
      scheduleFallback(
        code === 4
          ? '浏览器不支持当前直播流格式'
          : code === 3
            ? '直播视频解码异常'
            : '原生直播流加载失败',
      );
    };

    const tryPlayMedia = (playFn: () => Promise<unknown> | void) => {
      try {
        const p = playFn();
        if (p && typeof (p as Promise<unknown>).catch === 'function') {
          void (p as Promise<unknown>).catch(() => {
            if (!disposed) {
              setAutoplayBlocked(true);
              setStatus('idle');
            }
          });
        }
      } catch {
        if (!disposed) {
          setAutoplayBlocked(true);
          setStatus('idle');
        }
      }
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('error', onVideoError);

    const startEngine = async () => {
      try {
        const url = resolveLivePlaybackUrl(src, extSlotRef.current);
        if (src.type === 'flv') {
          const [mpegts, effectiveUrl] = await Promise.all([loadMpegts(), url]);
          if (disposed) return;
          if (mpegts.isSupported()) {
            const player = mpegts.createPlayer(
              {
                type: 'flv',
                isLive: true,
                url: effectiveUrl,
                cors: true,
              },
              {
                enableWorker: false,
                lazyLoad: false,
                liveBufferLatencyChasing: !syncManaged,
                liveBufferLatencyMaxLatency: syncManaged ? 120 : 4.5,
                liveBufferLatencyMinRemain: syncManaged ? 2 : 0.8,
                autoCleanupSourceBuffer: true,
                autoCleanupMaxBackwardDuration: syncManaged ? 150 : 30,
                autoCleanupMinBackwardDuration: syncManaged ? 120 : 15,
                stashInitialSize: 128,
                fixAudioTimestampGap: true,
              },
            );
            flvRef.current = player;
            player.on(mpegts.Events.ERROR, (_type, detail) => {
              if (!disposed) {
                scheduleFallback(String(detail || _type || 'FLV 直播流中断'));
              }
            });
            player.attachMediaElement(video);
            player.load();
            if (!paused && !syncManaged) {
              tryPlayMedia(() => player.play());
            }
          } else {
            // iOS Safari 等不支持 MSE 的环境无法直接播 FLV，立即切到下一条（通常是 HLS）
            scheduleFallback('当前浏览器不支持 FLV，正在切换 HLS 线路');
          }
        } else if (src.type === 'hls') {
          const [Hls, effectiveUrl] = await Promise.all([loadHls(), url]);
          if (disposed) return;
          if (Hls.isSupported()) {
            const mobile = isMobileDevice();
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: !syncManaged,
              startFragPrefetch: true,
              backBufferLength: syncManaged ? 150 : mobile ? 15 : 30,
              maxBufferLength: syncManaged ? 120 : mobile ? 20 : 30,
              maxMaxBufferLength: syncManaged ? 150 : mobile ? 30 : 60,
              liveSyncDuration: syncManaged ? 3 : 2,
              liveMaxLatencyDuration: syncManaged ? Infinity : 12,
            });
            hlsRef.current = hls;
            hls.on(Hls.Events.ERROR, (_ev, data) => {
              if (!disposed && data.fatal) {
                const missing = data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR && data.response?.code === 404;
                scheduleFallback(missing ? HLS_NOT_FOUND : String(data.details || 'HLS 直播流中断'));
              }
            });
            hls.on(Hls.Events.MANIFEST_PARSED, () => {
              if (!disposed && !paused && !syncManaged) {
                tryPlayMedia(() => video.play());
              }
            });
            hls.loadSource(effectiveUrl);
            hls.attachMedia(video);
          } else {
            video.src = effectiveUrl;
            if (!paused && !syncManaged) {
              tryPlayMedia(() => video.play());
            }
          }
        } else {
          const effectiveUrl = await url;
          if (disposed) return;
          video.src = effectiveUrl;
          if (!paused && !syncManaged) {
            tryPlayMedia(() => video.play());
          }
        }
      } catch (err) {
        scheduleFallback(err instanceof Error ? err.message : '播放器初始化失败');
      }
    };

    void startEngine();

    return () => {
      disposed = true;
      clearLoadTimeout();
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('error', onVideoError);
      void clearDirectPlayRule(extSlotRef.current);
      cleanupEngine();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources, sourceIdx, reloadNonce, syncManaged, iosPlayer, onRequestIosPlayer, autoFallbackTimeoutMs]);

  const x5Attrs = {
    'webkit-playsinline': 'true',
    'x5-playsinline': 'true',
    'x5-video-player-type': 'h5-page',
    'x5-video-player-fullscreen': 'true',
  } as Record<string, string>;

  return (
    <div className={`relative h-full w-full overflow-hidden ${iosPlayer ? 'bg-transparent' : 'bg-[#06070a]'} ${className}`}>
      <video
        ref={videoRef}
        playsInline
        {...x5Attrs}
        autoPlay={!paused && !syncManaged}
        muted={muted}
        className={iosPlayer ? 'hidden' : 'h-full w-full object-contain'}
        style={videoStyle}
      />

      {autoplayBlocked && status !== 'error' && (
        <button
          type="button"
          onClick={() => {
            const v = videoRef.current;
            if (!v) return;
            setAutoplayBlocked(false);
            setStatus('loading');
            void v.play().catch(() => {
              v.muted = true;
              void v.play().catch(() => setAutoplayBlocked(true));
            });
          }}
          className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/55 backdrop-blur-[1px]"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full border border-white/20 bg-amber-400 text-zinc-950 shadow-lg">
            <Play className="ml-0.5 h-5 w-5 fill-current" />
          </span>
          <span className="rounded-md bg-black/70 px-2.5 py-1 text-xs font-medium text-zinc-100">
            点击开始播放直播
          </span>
        </button>
      )}

      {status === 'loading' && !autoplayBlocked && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#06070a]/55">
          <Loader2 className="h-5 w-5 animate-spin text-amber-400" strokeWidth={1.75} />
          {label && <span className="text-xs text-zinc-400">{label} 连接中</span>}
        </div>
      )}

      {status === 'error' && (
        <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-[#06070a]/88 px-4 pt-4 pb-12 text-center sm:gap-3 sm:pb-11">
          <AlertCircle className="h-5 w-5 text-red-400" strokeWidth={1.5} />
          <div className="max-w-xs text-xs leading-relaxed text-zinc-300">
            {errorText === 'Exception'
              ? '直播流加载异常，请重试或切换线路'
              : errorText || '直播流连接中断'}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {errorText !== HLS_NOT_FOUND && extSupported && !isNativeShell() && (!extInstalled || extNeedsUpdate) && (
              <button
                type="button"
                data-hud-interactive="true"
                onClick={() => setExtGuideOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-medium text-zinc-950 transition-colors hover:bg-white"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>{extNeedsUpdate ? '更新插件' : '前往安装插件'}</span>
              </button>
            )}
            <button
              type="button"
              data-hud-interactive="true"
              onClick={() => {
                retryAttemptRef.current = 0;
                setSourceIdx(0);
                onRefreshRef.current?.();
                setReloadNonce(n => n + 1);
              }}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/12 bg-[#191c24] px-3 text-xs font-medium text-zinc-100 transition-colors hover:bg-[#212530]"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
              <span>重新连接</span>
            </button>
          </div>
        </div>
      )}

      <ExtensionGuideModal
        open={extGuideOpen}
        mode={extNeedsUpdate ? 'update' : 'install'}
        currentVersion={extVersion}
        onClose={() => setExtGuideOpen(false)}
        onRecheck={recheckExt}
        onVerified={() => {
          retryAttemptRef.current = 0;
          setReloadNonce(n => n + 1);
        }}
      />
    </div>
  );
});
