import { useEffect, useRef } from 'react';
import Artplayer from 'artplayer';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import type { SubtitleTrack } from '../lib/types';

export interface ArtPlayerViewProps {
  url: string;
  streamKind: 'auto' | 'hls' | 'flv' | 'native';
  title?: string;
  poster?: string;
  initialTime?: number;
  subs?: SubtitleTrack[];
  onReady?: () => void;
  onProgress?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onFatalError?: (reason: string) => void;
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
  subs = [],
  onReady,
  onProgress,
  onEnded,
  onFatalError,
}: ArtPlayerViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onReadyRef = useRef(onReady);
  const onProgressRef = useRef(onProgress);
  const onEndedRef = useRef(onEnded);
  const onFatalErrorRef = useRef(onFatalError);

  onReadyRef.current = onReady;
  onProgressRef.current = onProgress;
  onEndedRef.current = onEnded;
  onFatalErrorRef.current = onFatalError;

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !url) return;

    let hlsInstance: Hls | null = null;
    let mpegtsPlayer: mpegts.Player | null = null;
    let jassubInstance: { destroy?: () => void } | null = null;
    let soughtInitial = false;
    let lastReportAt = 0;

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
    const firstNonAssSub = subs.find(s => !isAssSubtitle(s));

    let art: Artplayer;
    try {
      art = new Artplayer({
        container,
        url,
        type,
        poster: poster || '',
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
        moreVideoAttr: {
          crossOrigin: 'anonymous',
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
        subs.length > 0
          ? [
              {
                html: '外挂字幕',
                tooltip: firstNonAssSub ? firstNonAssSub.name : '关闭',
                selector: [
                  { html: '关闭字幕', default: !firstNonAssSub, subIndex: -1 },
                  ...subs.map((s, idx) => ({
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
                  const chosen = subs[idx];
                  if (isAssSubtitle(chosen)) {
                    art.subtitle.show = false;
                    try {
                      const mod = await import('jassub');
                      const JASSUB = mod.default;
                      jassubInstance = new JASSUB({
                        video: art.video,
                        subUrl: chosen.proxyUrl,
                      });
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

    // 如果是单条 ASS 字幕且无 SRT/VTT，自动用 jassub 挂上
    if (!firstNonAssSub && subs.length > 0 && isAssSubtitle(subs[0])) {
      void import('jassub')
        .then(mod => {
          const JASSUB = mod.default;
          jassubInstance = new JASSUB({
            video: art.video,
            subUrl: subs[0].proxyUrl,
          });
        })
        .catch(() => {
          // ignore
        });
    }

    art.on('ready', () => {
      onReadyRef.current?.();
      if (title) {
        art.notice.show = title;
      }
      if (!soughtInitial && initialTime > 3) {
        soughtInitial = true;
        art.seek = initialTime;
      }
    });

    art.on('video:timeupdate', () => {
      const now = Date.now();
      if (now - lastReportAt < 5000) return;
      if (art.duration > 0 && art.currentTime > 0) {
        lastReportAt = now;
        onProgressRef.current?.(art.currentTime, art.duration);
      }
    });

    art.on('video:ended', () => {
      if (art.duration > 0) {
        onProgressRef.current?.(0, art.duration);
      }
      onEndedRef.current?.();
    });

    art.on('video:error', () => {
      onFatalErrorRef.current?.('浏览器原生播放失败（可能是 MKV / AC3 / HEVC 编码不兼容），可点击上方切换「无损转封装」或「硬件转码」');
    });

    return () => {
      if (art.duration > 0 && art.currentTime > 3) {
        onProgressRef.current?.(art.currentTime, art.duration);
      }
      cleanupMediaEngines();
      art.destroy(false);
    };
  }, [url, streamKind, title, poster, initialTime, subs]);

  return (
    <div
      ref={containerRef}
      className="aspect-video w-full overflow-hidden rounded-2xl bg-black shadow-2xl ring-1 ring-white/10"
    />
  );
}
