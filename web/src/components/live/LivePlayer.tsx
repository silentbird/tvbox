import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
} from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import { AlertCircle, Download, Loader2, RefreshCw } from 'lucide-react';
import {
  applyDirectPlayRule,
  clearDirectPlayRule,
  getInstalledExtensionVersionSync,
  useDirectPlayExtension,
} from '../../lib/directPlayExtension';
import { isNativeShell, rewriteUrlForNativeShell } from '../../lib/nativeShellBridge';
import type { BufferedRange } from '../../lib/liveSync';
import type { LiveStreamSource } from '../../lib/liveTypes';
import { ExtensionGuideModal } from '../ExtensionGuideModal';

let nextLiveRuleSlot = 1;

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
  className?: string;
  videoStyle?: CSSProperties;
  onStateChange?: (state: 'loading' | 'playing' | 'error' | 'idle', message?: string) => void;
  onRequestRefreshSources?: () => void;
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
    className = '',
    videoStyle,
    onStateChange,
    onRequestRefreshSources,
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
  const { installed: extInstalled, version: extVersion, needsUpdate: extNeedsUpdate, recheck: recheckExt } =
    useDirectPlayExtension();
  const [extGuideOpen, setExtGuideOpen] = useState(false);
  const onStateChangeRef = useRef(onStateChange);
  const onRefreshRef = useRef(onRequestRefreshSources);
  onStateChangeRef.current = onStateChange;
  onRefreshRef.current = onRequestRefreshSources;

  const [sourceIdx, setSourceIdx] = useState(activeSourceIndex);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [status, setStatus] = useState<'idle' | 'loading' | 'playing' | 'error'>('idle');
  const [errorText, setErrorText] = useState('');

  useEffect(() => {
    setSourceIdx(activeSourceIndex);
    retryAttemptRef.current = 0;
  }, [activeSourceIndex, sources]);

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
    const video = videoRef.current;
    if (!video) return;
    video.muted = muted;
    video.volume = Math.max(0, Math.min(1, volume));
  }, [muted, volume]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || syncManaged) return;
    if (paused) {
      video.pause();
    } else if (video.readyState >= 2) {
      void video.play().catch(() => {});
    }
  }, [paused, syncManaged]);

  // Attach / destroy media engine
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const cleanupEngine = () => {
      if (retryTimerRef.current !== null) {
        window.clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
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
    let disposed = false;

    setStatus('loading');
    setErrorText('');
    onStateChangeRef.current?.('loading');

    const scheduleFallback = (reason: string) => {
      if (disposed || retryTimerRef.current !== null) return;
      if (sourceIdx + 1 < sources.length) {
        setStatus('loading');
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          if (!disposed) setSourceIdx(idx => idx + 1);
        }, 500);
        return;
      }
      retryAttemptRef.current += 1;
      if (retryAttemptRef.current <= 2) {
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
      const extHint =
        needsCustomHeaders && !isNativeShell() && !getInstalledExtensionVersionSync()
          ? '（需要安装直连扩展注入平台请求头，已禁止服务器代理）'
          : '';
      const finalErr = `${reason || '直播流中断'}${extHint}`;
      setStatus('error');
      setErrorText(finalErr);
      onStateChangeRef.current?.('error', finalErr);
    };

    const onPlaying = () => {
      if (disposed) return;
      retryAttemptRef.current = 0;
      setStatus('playing');
      setErrorText('');
      onStateChangeRef.current?.('playing');
    };

    const onWaiting = () => {
      if (disposed) return;
      if (video.readyState < 3) {
        setStatus('loading');
      }
    };

    video.addEventListener('playing', onPlaying);
    video.addEventListener('waiting', onWaiting);

    const startEngine = async () => {
      let effectiveUrl = playUrl;
      if (isNativeShell()) {
        const shouldRewrite =
          needsCustomHeaders ||
          src.type !== 'hls' ||
          (typeof window !== 'undefined' &&
            window.location.protocol === 'https:' &&
            /^http:\/\//i.test(playUrl));
        if (shouldRewrite) {
          effectiveUrl = await rewriteUrlForNativeShell(
            playUrl,
            src.headers ?? {},
            extSlotRef.current,
          );
          if (disposed) return;
        }
      } else if (getInstalledExtensionVersionSync()) {
        await applyDirectPlayRule(playUrl, src.headers ?? {}, extSlotRef.current).catch(() => {});
        if (disposed) return;
      }

      try {
        if (src.type === 'flv' && mpegts.isSupported()) {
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
            void Promise.resolve(player.play()).catch(() => {});
          }
        } else if (src.type === 'hls' && Hls.isSupported()) {
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: !syncManaged,
            backBufferLength: syncManaged ? 150 : 30,
            maxBufferLength: syncManaged ? 120 : 30,
            maxMaxBufferLength: syncManaged ? 150 : 60,
            liveSyncDuration: syncManaged ? 3 : 2,
            liveMaxLatencyDuration: syncManaged ? Infinity : 12,
          });
          hlsRef.current = hls;
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (!disposed && data.fatal) {
              scheduleFallback(String(data.details || 'HLS 直播流中断'));
            }
          });
          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (!disposed && !paused && !syncManaged) {
              void video.play().catch(() => {});
            }
          });
          hls.loadSource(effectiveUrl);
          hls.attachMedia(video);
        } else {
          video.src = effectiveUrl;
          if (!paused && !syncManaged) {
            void video.play().catch(() => {});
          }
        }
      } catch (err) {
        scheduleFallback(err instanceof Error ? err.message : '播放器初始化失败');
      }
    };

    void startEngine();

    return () => {
      disposed = true;
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('waiting', onWaiting);
      void clearDirectPlayRule(extSlotRef.current);
      cleanupEngine();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sources, sourceIdx, reloadNonce, syncManaged]);

  return (
    <div className={`relative h-full w-full overflow-hidden bg-[#06070a] ${className}`}>
      <video
        ref={videoRef}
        playsInline
        autoPlay={!paused && !syncManaged}
        muted={muted}
        className="h-full w-full object-contain"
        style={videoStyle}
      />

      {status === 'loading' && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#06070a]/55">
          <Loader2 className="h-5 w-5 animate-spin text-amber-400" strokeWidth={1.75} />
          {label && <span className="text-xs text-zinc-400">{label} 连接中</span>}
        </div>
      )}

      {status === 'error' && (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-[#06070a]/85 p-4 text-center">
          <AlertCircle className="h-5 w-5 text-red-400" strokeWidth={1.5} />
          <div className="max-w-xs text-xs text-zinc-300">{errorText || '直播流连接中断'}</div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {!isNativeShell() && (!extInstalled || extNeedsUpdate) && (
              <button
                type="button"
                onClick={() => setExtGuideOpen(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-medium text-zinc-950 transition-colors hover:bg-white"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                <span>{extNeedsUpdate ? '更新插件' : '前往安装插件'}</span>
              </button>
            )}
            <button
              type="button"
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
