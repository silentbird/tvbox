import { useEffect, useMemo, useRef } from 'react';
import Artplayer from 'artplayer';
import artplayerPluginDanmuku, { type Result as DanmukuPluginResult } from 'artplayer-plugin-danmuku';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import type { DanmakuItem, DanmakuSettings, SubtitleTrack } from '../lib/types';

export interface ArtPlayerViewProps {
  url: string;
  streamKind: 'auto' | 'hls' | 'flv' | 'native';
  title?: string;
  poster?: string;
  initialTime?: number;
  /** 自动跳过片头秒数（仅在无断点续播时触发） */
  introSkipSec?: number;
  /** FFmpeg 从中间 -ss 起播时的时间偏移（秒），用于对齐 ASS 外挂字幕和弹幕时间轴 */
  timeOffset?: number;
  subs?: SubtitleTrack[];
  danmaku?: DanmakuItem[];
  danmakuSettings?: DanmakuSettings;
  onReady?: () => void;
  onTimeTick?: (currentTime: number, duration: number) => void;
  onProgress?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  onFatalError?: (reason: string) => void;
}

let cjkFontAvailablePromise: Promise<boolean> | null = null;
function hasServerCjkFont(): Promise<boolean> {
  if (!cjkFontAvailablePromise) {
    cjkFontAvailablePromise = fetch('/api/fonts/cjk', { method: 'HEAD' })
      .then(res => res.ok)
      .catch(() => false);
  }
  return cjkFontAvailablePromise;
}

async function mountJassub(
  video: HTMLVideoElement,
  subUrl: string,
  timeOffset: number,
): Promise<{ destroy?: () => void }> {
  const [mod, hasCjk] = await Promise.all([import('jassub'), hasServerCjkFont()]);
  const JASSUB = mod.default;
  return new JASSUB({
    video,
    subUrl,
    timeOffset: timeOffset > 0 ? -timeOffset : 0,
    queryFonts: 'localandremote',
    ...(hasCjk
      ? {
          availableFonts: { 'cjk-fallback': '/api/fonts/cjk' },
          defaultFont: 'cjk-fallback',
        }
      : {}),
  });
}

function guessType(url: string, kind: ArtPlayerViewProps['streamKind']): string {
  if (kind === 'hls') return 'm3u8';
  if (kind === 'flv') return 'flv';
  if (kind === 'native') return '';
  const clean = url.split('?')[0].toLowerCase();
  if (clean.endsWith('.m3u8')) return 'm3u8';
  if (clean.endsWith('.flv')) return 'flv';
  if (clean.endsWith('.ts')) return 'ts';
  return '';
}

function isAssSubtitle(sub: SubtitleTrack): boolean {
  const probe = `${sub.format || ''} ${sub.url} ${sub.name}`.toLowerCase();
  return probe.includes('.ass') || probe.includes('.ssa') || probe === 'ass' || probe === 'ssa';
}

export function ArtPlayerView({
  url,
  streamKind,
  title,
  poster,
  initialTime = 0,
  introSkipSec = 0,
  timeOffset = 0,
  subs = [],
  danmaku = [],
  danmakuSettings,
  onReady,
  onTimeTick,
  onProgress,
  onEnded,
  onNextEpisode,
  onPrevEpisode,
  onFatalError,
}: ArtPlayerViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const artRef = useRef<Artplayer | null>(null);
  const danmukuPluginRef = useRef<DanmukuPluginResult | null>(null);
  const danmakuRef = useRef<DanmakuItem[]>(danmaku);
  const danmakuSettingsRef = useRef<DanmakuSettings | undefined>(danmakuSettings);
  const titleRef = useRef(title);
  const posterRef = useRef(poster);
  const initialTimeRef = useRef(initialTime);
  const subsRef = useRef<SubtitleTrack[]>(subs);
  const introSkipSecRef = useRef(introSkipSec);
  const onReadyRef = useRef(onReady);
  const onTimeTickRef = useRef(onTimeTick);
  const onProgressRef = useRef(onProgress);
  const onEndedRef = useRef(onEnded);
  const onNextEpisodeRef = useRef(onNextEpisode);
  const onPrevEpisodeRef = useRef(onPrevEpisode);
  const onFatalErrorRef = useRef(onFatalError);

  danmakuRef.current = danmaku;
  danmakuSettingsRef.current = danmakuSettings;
  titleRef.current = title;
  posterRef.current = poster;
  initialTimeRef.current = initialTime;
  subsRef.current = subs;
  introSkipSecRef.current = introSkipSec;
  onReadyRef.current = onReady;
  onTimeTickRef.current = onTimeTick;
  onProgressRef.current = onProgress;
  onEndedRef.current = onEnded;
  onNextEpisodeRef.current = onNextEpisode;
  onPrevEpisodeRef.current = onPrevEpisode;
  onFatalErrorRef.current = onFatalError;

  const subsKey = useMemo(
    () => subs.map(s => `${s.proxyUrl}|${s.name}|${s.format ?? ''}`).join('\n'),
    [subs],
  );

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !url) return;

    let hlsInstance: Hls | null = null;
    let mpegtsPlayer: mpegts.Player | null = null;
    let jassubInstance: { destroy?: () => void } | null = null;
    let soughtInitial = false;
    let lastReportAt = 0;
    let lastTickAt = 0;

    const cleanupMediaEngines = () => {
      if (hlsInstance) {
        hlsInstance.destroy();
        hlsInstance = null;
      }
      if (mpegtsPlayer) {
        try {
          mpegtsPlayer.unload();
          mpegtsPlayer.detachMediaElement();
          mpegtsPlayer.destroy();
        } catch {
          // ignore
        }
        mpegtsPlayer = null;
      }
      if (jassubInstance) {
        try {
          jassubInstance.destroy?.();
        } catch {
          // ignore
        }
        jassubInstance = null;
      }
    };

    const type = guessType(url, streamKind);
    const currentSubs = subsRef.current;
    const firstNonAssSub = currentSubs.find(s => !isAssSubtitle(s));

    // 与桌面端长按右键保持一致：移动端长按也使用 2x 倍速
    Artplayer.FAST_FORWARD_VALUE = 2;

    const isSameOrigin = (() => {
      if (url.startsWith('/')) return true;
      try {
        return new URL(url, window.location.origin).origin === window.location.origin;
      } catch {
        return false;
      }
    })();

    let art: Artplayer;
    try {
      art = new Artplayer({
        container,
        url,
        type,
        poster: posterRef.current || '',
        volume: 0.9,
        autoplay: true,
        pip: true,
        autoSize: false,
        autoMini: false,
        screenshot: true,
        setting: true,
        loop: false,
        flip: true,
        playbackRate: true,
        aspectRatio: true,
        fullscreen: true,
        fullscreenWeb: true,
        subtitleOffset: true,
        miniProgressBar: true,
        mutex: true,
        backdrop: true,
        playsInline: true,
        autoPlayback: false,
        airplay: true,
        theme: '#f59e0b',
        lang: 'zh-cn',
        fastForward: true,
        plugins: [
          artplayerPluginDanmuku({
            danmuku: [],
            emitter: false,
            antiOverlap: true,
            synchronousPlayback: true,
            opacity: danmakuSettingsRef.current?.opacity ?? 0.85,
            fontSize: danmakuSettingsRef.current?.fontSize ?? 22,
            speed: danmakuSettingsRef.current?.speed ?? 7,
            margin: [10, `${Math.max(0, 100 - (danmakuSettingsRef.current?.area ?? 50))}%`],
            visible: danmakuSettingsRef.current?.enabled ?? true,
          }),
        ],
        layers: [
          {
            name: 'longPressSpeed',
            html: `<div style="display:flex;align-items:center;gap:6px;padding:6px 14px;border-radius:9999px;background:rgba(0,0,0,0.72);backdrop-filter:blur(8px);border:1px solid rgba(251,191,36,0.45);color:#fef3c7;font-size:13px;font-weight:600;letter-spacing:0.02em;box-shadow:0 8px 24px rgba(0,0,0,0.45);pointer-events:none;user-select:none;"><span style="color:#fbbf24;">▶▶</span><span>2x 倍速播放中</span></div>`,
            style: {
              display: 'none',
              position: 'absolute',
              top: '18px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: '40',
              pointerEvents: 'none',
            },
          },
        ],
        moreVideoAttr: {
          // 仅同源代理流启用 crossOrigin（避免跨域第三方 MP4 未返回 ACAO 头被浏览器 CORS 直接拦截）
          ...(isSameOrigin ? { crossOrigin: 'anonymous' } : {}),
          playsInline: true,
        },
        ...(firstNonAssSub
          ? {
              subtitle: {
                url: firstNonAssSub.proxyUrl,
                encoding: 'utf-8',
                escape: true,
                style: {
                  color: '#ffffff',
                  fontSize: '22px',
                  textShadow: '0 2px 6px rgba(0,0,0,0.9)',
                },
              },
            }
          : {}),
      settings:
        currentSubs.length > 0
          ? [
              {
                html: '外挂字幕',
                tooltip: firstNonAssSub ? firstNonAssSub.name : '关闭',
                selector: [
                  { html: '关闭字幕', default: !firstNonAssSub, subIndex: -1 },
                  ...currentSubs.map((s, idx) => ({
                    html: s.name || `字幕 ${idx + 1}`,
                    default: firstNonAssSub === s,
                    subIndex: idx,
                  })),
                ],
                onSelect: async item => {
                  const idx = (item as unknown as { subIndex: number }).subIndex;
                  if (jassubInstance) {
                    jassubInstance.destroy?.();
                    jassubInstance = null;
                  }
                  if (idx < 0) {
                    art.subtitle.show = false;
                    return '关闭';
                  }
                  const chosen = currentSubs[idx];
                  if (isAssSubtitle(chosen)) {
                    art.subtitle.show = false;
                    try {
                      jassubInstance = await mountJassub(art.video, chosen.proxyUrl, timeOffset);
                    } catch (err) {
                      console.warn('[player] JASSUB 加载 ASS 字幕失败，回退普通字幕:', err);
                      art.subtitle.url = chosen.proxyUrl;
                      art.subtitle.show = true;
                    }
                  } else {
                    art.subtitle.url = chosen.proxyUrl;
                    art.subtitle.show = true;
                  }
                  return chosen.name || `字幕 ${idx + 1}`;
                },
              },
            ]
          : [],
      customType: {
        m3u8(video: HTMLVideoElement, src: string) {
          cleanupMediaEngines();
          if (Hls.isSupported()) {
            let networkRetries = 0;
            let mediaRetries = 0;
            const hls = new Hls({
              enableWorker: true,
              lowLatencyMode: false,
              backBufferLength: 60,
              maxBufferLength: 60,
              manifestLoadingMaxRetry: 1,
              levelLoadingMaxRetry: 1,
            });
            hls.loadSource(src);
            hls.attachMedia(video);
            hls.on(Hls.Events.ERROR, (_evt, data) => {
              if (!data.fatal) return;
              if (data.type === Hls.ErrorTypes.NETWORK_ERROR && networkRetries < 1) {
                networkRetries += 1;
                hls.startLoad();
                return;
              }
              if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
                mediaRetries += 1;
                hls.recoverMediaError();
                return;
              }
              const code = data.response?.code ? `HTTP ${data.response.code}` : data.details;
              hls.destroy();
              hlsInstance = null;
              onFatalErrorRef.current?.(`视频流加载失败（${code}），该线路可能失效或拒绝连接`);
            });
            hlsInstance = hls;
          } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
            video.src = src;
          } else {
            onFatalErrorRef.current?.('当前浏览器不支持 HLS 播放');
          }
        },
        flv(video: HTMLVideoElement, src: string) {
          cleanupMediaEngines();
          if (mpegts.getFeatureList().mseLivePlayback) {
            const player = mpegts.createPlayer({ type: 'flv', url: src, isLive: false });
            player.on(mpegts.Events.ERROR, (_type, detail) => {
              onFatalErrorRef.current?.(`FLV 流加载失败 (${String(detail)})`);
            });
            player.attachMediaElement(video);
            player.load();
            player.play();
            mpegtsPlayer = player;
          } else {
            onFatalErrorRef.current?.('当前浏览器不支持 FLV MSE 播放');
          }
        },
        ts(video: HTMLVideoElement, src: string) {
          cleanupMediaEngines();
          if (mpegts.getFeatureList().mseLivePlayback) {
            const player = mpegts.createPlayer({ type: 'mpegts', url: src, isLive: true });
            player.on(mpegts.Events.ERROR, (_type, detail) => {
              onFatalErrorRef.current?.(`TS 流加载失败 (${String(detail)})`);
            });
            player.attachMediaElement(video);
            player.load();
            player.play();
            mpegtsPlayer = player;
          } else {
            onFatalErrorRef.current?.('当前浏览器不支持 MPEG-TS 播放');
          }
        },
      },
      });
    } catch (err) {
      cleanupMediaEngines();
      onFatalErrorRef.current?.(
        `播放器初始化失败：${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    artRef.current = art;
    danmukuPluginRef.current = (art.plugins as unknown as {
      artplayerPluginDanmuku?: DanmukuPluginResult;
    }).artplayerPluginDanmuku ?? null;

    if (danmukuPluginRef.current && danmakuRef.current.length > 0) {
      const shifted =
        timeOffset > 0
          ? danmakuRef.current
              .filter(d => d.time >= timeOffset)
              .map(d => ({ ...d, time: Number((d.time - timeOffset).toFixed(2)) }))
          : danmakuRef.current;
      danmukuPluginRef.current.config({ danmuku: shifted });
      void danmukuPluginRef.current.load();
    }

    // 如果是单条 ASS 字幕且无 SRT/VTT，自动用 jassub 挂上
    let cancelled = false;
    if (!firstNonAssSub && currentSubs.length > 0 && isAssSubtitle(currentSubs[0])) {
      void mountJassub(art.video, currentSubs[0].proxyUrl, timeOffset)
        .then(inst => {
          if (cancelled) {
            inst.destroy?.();
          } else {
            jassubInstance = inst;
          }
        })
        .catch(() => {
          // ignore
        });
    }

    art.on('ready', () => {
      onReadyRef.current?.();
      const noticeTitle = titleRef.current;
      if (!soughtInitial) {
        soughtInitial = true;
        const seekTarget = initialTimeRef.current;
        const skipIntro = introSkipSecRef.current;
        if (seekTarget > 3) {
          art.seek = seekTarget;
          if (noticeTitle) art.notice.show = noticeTitle;
        } else if (timeOffset === 0 && skipIntro > 3) {
          art.seek = skipIntro;
          const m = Math.floor(skipIntro / 60);
          const s = String(skipIntro % 60).padStart(2, '0');
          art.notice.show = `已自动跳过片头 (${m}:${s})`;
        } else if (noticeTitle) {
          art.notice.show = noticeTitle;
        }
      } else if (noticeTitle) {
        art.notice.show = noticeTitle;
      }
    });

    art.on('video:timeupdate', () => {
      const now = Date.now();
      if (art.duration > 0 && art.currentTime > 0 && now - lastTickAt >= 1000) {
        lastTickAt = now;
        onTimeTickRef.current?.(art.currentTime, art.duration);
      }
      if (now - lastReportAt < 5000) return;
      if (art.duration > 0 && art.currentTime > 0) {
        lastReportAt = now;
        onProgressRef.current?.(art.currentTime, art.duration);
      }
    });

    art.on('video:ended', () => {
      if (art.duration > 0) {
        onProgressRef.current?.(art.duration, art.duration);
      }
      onEndedRef.current?.();
    });

    art.on('video:error', () => {
      const errCode = art.video?.error?.code;
      if (errCode === 2) {
        onFatalErrorRef.current?.('视频流网络加载失败，可切换「代理」或尝试其他线路');
      } else if (errCode === 3) {
        onFatalErrorRef.current?.('浏览器视频解码失败（常见于 HEVC / AC3 / 异常封装），可切换「转码 H.264」或「无损转封装」');
      } else {
        onFatalErrorRef.current?.('浏览器无法直接播放该流（可能是 DASH / MKV / HEVC 不兼容或防盗链），可切换「无损转封装」或「转码 H.264」');
      }
    });

    // 短按右方向键快进 5 秒，长按右方向键 2x 倍速播放（松开恢复原倍速）
    const hotkeyKeys = (art.hotkey as unknown as { keys?: Record<string, unknown> })?.keys;
    if (hotkeyKeys && 'ArrowRight' in hotkeyKeys) {
      delete hotkeyKeys.ArrowRight;
    }

    const LONG_PRESS_MS = 260;
    let rightKeyDown = false;
    let isLongPressSpeed = false;
    let savedPlaybackRate = 1;
    let longPressTimer: number | null = null;

    const setSpeedBadgeVisible = (visible: boolean) => {
      const layer = art.layers?.longPressSpeed as HTMLElement | undefined;
      if (layer) {
        layer.style.display = visible ? 'block' : 'none';
      }
    };

    const isEditableTarget = (target: EventTarget | null): boolean => {
      const el = (target instanceof HTMLElement ? target : document.activeElement) as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName.toUpperCase();
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
      const editable = el.getAttribute('contenteditable');
      return editable === '' || editable === 'true';
    };

    const stopLongPressSpeed = (triggerShortSeek: boolean) => {
      if (!rightKeyDown) return;
      rightKeyDown = false;
      if (longPressTimer !== null) {
        window.clearTimeout(longPressTimer);
        longPressTimer = null;
      }
      if (isLongPressSpeed) {
        isLongPressSpeed = false;
        setSpeedBadgeVisible(false);
        art.playbackRate = savedPlaybackRate;
      } else if (triggerShortSeek) {
        art.forward = Artplayer.SEEK_STEP;
      }
    };

    const SPEED_STEPS = [0.5, 0.75, 1, 1.25, 1.5, 2];

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isEditableTarget(e.target)) return;

      if (e.code === 'ArrowRight') {
        e.preventDefault();
        if (rightKeyDown || e.repeat) return;

        rightKeyDown = true;
        isLongPressSpeed = false;
        longPressTimer = window.setTimeout(() => {
          longPressTimer = null;
          if (!rightKeyDown) return;
          isLongPressSpeed = true;
          savedPlaybackRate = art.playbackRate || 1;
          art.playbackRate = 2;
          setSpeedBadgeVisible(true);
        }, LONG_PRESS_MS);
        return;
      }

      if (e.repeat) return;

      if (e.code === 'KeyF') {
        e.preventDefault();
        art.fullscreen = !art.fullscreen;
      } else if (e.code === 'KeyM') {
        e.preventDefault();
        art.muted = !art.muted;
        art.notice.show = art.muted ? '已静音' : '已取消静音';
      } else if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
        e.preventDefault();
        const cur = art.playbackRate || 1;
        let idx = SPEED_STEPS.findIndex(v => Math.abs(v - cur) < 0.05);
        if (idx < 0) idx = 2; // 1.0x
        const nextIdx =
          e.code === 'BracketRight'
            ? Math.min(SPEED_STEPS.length - 1, idx + 1)
            : Math.max(0, idx - 1);
        const nextRate = SPEED_STEPS[nextIdx];
        art.playbackRate = nextRate;
        art.notice.show = `倍速 ${nextRate}x`;
      } else if (e.code === 'KeyN') {
        e.preventDefault();
        onNextEpisodeRef.current?.();
      } else if (e.code === 'KeyP') {
        e.preventDefault();
        onPrevEpisodeRef.current?.();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'ArrowRight') return;
      stopLongPressSpeed(true);
    };

    const handleWindowBlur = () => {
      stopLongPressSpeed(false);
    };

    const handleVisibilityChange = () => {
      if (document.hidden) {
        stopLongPressSpeed(false);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('keyup', handleKeyUp, true);
    window.addEventListener('blur', handleWindowBlur);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      artRef.current = null;
      danmukuPluginRef.current = null;
      stopLongPressSpeed(false);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('keyup', handleKeyUp, true);
      window.removeEventListener('blur', handleWindowBlur);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (art.duration > 0 && art.currentTime > 3) {
        onProgressRef.current?.(art.currentTime, art.duration);
      }
      cleanupMediaEngines();
      art.destroy(false);
    };
  }, [url, streamKind, timeOffset, subsKey]);

  // 弹幕内容热更新：先更新 option.danmuku 再无参调用 load() 彻底替换旧队列（避免叠加），并在播放中立即启动渲染循环
  useEffect(() => {
    const plugin = danmukuPluginRef.current;
    if (!plugin) return;
    const shifted =
      timeOffset > 0
        ? danmaku
            .filter(d => d.time >= timeOffset)
            .map(d => ({ ...d, time: Number((d.time - timeOffset).toFixed(2)) }))
        : danmaku;
    plugin.config({ danmuku: shifted });
    void plugin.load().then(() => {
      const art = artRef.current;
      if (art && !art.video.paused && !plugin.isHide) {
        (plugin as unknown as { start?: () => void }).start?.();
      }
    });
  }, [danmaku, timeOffset]);

  // 弹幕外观与开关热更新
  useEffect(() => {
    const plugin = danmukuPluginRef.current;
    if (!plugin || !danmakuSettings) return;
    plugin.config({
      opacity: danmakuSettings.opacity,
      fontSize: danmakuSettings.fontSize,
      speed: Math.min(10, Math.max(1, danmakuSettings.speed)),
      margin: [10, `${Math.max(0, 100 - danmakuSettings.area)}%`],
      antiOverlap: true,
      synchronousPlayback: true,
    } as Parameters<DanmukuPluginResult['config']>[0]);
    if (danmakuSettings.enabled) {
      plugin.show();
    } else {
      plugin.hide();
    }
  }, [danmakuSettings]);

  return (
    <div
      ref={containerRef}
      className="relative z-0 isolate aspect-video w-full overflow-hidden rounded-none bg-black sm:rounded-2xl sm:ring-1 sm:ring-white/10"
    />
  );
}
