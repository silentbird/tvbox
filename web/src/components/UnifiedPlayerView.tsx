import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import mpegts from 'mpegts.js';
import type AVPlayer from '@libmedia/avplayer';
import {
  Loader2,
  Maximize,
  Minimize,
  Monitor,
  Pause,
  Play,
  SkipForward,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { loadAVPlayer } from '../lib/loadAvPlayer';
import { getDesktopShell, type DesktopMpvBounds } from '../lib/nativeShellBridge';
import { formatDuration } from '../lib/player';
import type { DanmakuItem, DanmakuSettings, SubtitleTrack } from '../lib/types';

export type PlayerEngineKind = 'native' | 'wasm' | 'mpv';

export interface PlayerMediaInfo {
  width: number;
  height: number;
  duration: number;
  container?: string;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: string;
  fps?: number;
}

export interface UnifiedPlayerViewProps {
  url: string;
  /** 原始直链地址（供桌面端 libmpv 直连拉流，绕过本地代理转发） */
  rawUrl?: string;
  /** 播放流自定义请求头（供桌面端 libmpv 直接注入 User-Agent / Referer / Cookie） */
  headers?: Record<string, string>;
  streamKind: 'auto' | 'hls' | 'flv' | 'dash' | 'native';
  /** 源文件名扩展名提示（如 mkv / mp4 / flv / ts），供前端 WASM 解封装器识别无后缀网盘直链 */
  fileExtHint?: string;
  title?: string;
  poster?: string;
  initialTime?: number;
  introSkipSec?: number;
  subs?: SubtitleTrack[];
  danmaku?: DanmakuItem[];
  danmakuSettings?: DanmakuSettings;
  /** 安卓壳环境下的一键唤起原生 Media3 播放器回调 */
  onLaunchNativePlayer?: () => void;
  onEngineChange?: (engine: PlayerEngineKind, reason?: string) => void;
  onMediaInfo?: (info: PlayerMediaInfo) => void;
  onReady?: () => void;
  onTimeTick?: (currentTime: number, duration: number) => void;
  onProgress?: (currentTime: number, duration: number) => void;
  onEnded?: () => void;
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  onFatalError?: (reason: string) => void;
}

interface InternalAudioTrack {
  id: number;
  label: string;
}

interface InternalSubTrack {
  id: number;
  label: string;
  externalUrl?: string;
  isAss?: boolean;
}

interface ParsedCue {
  start: number;
  end: number;
  text: string;
}

interface ActiveDanmaku {
  id: number;
  text: string;
  color: string;
  mode: number;
  track: number;
  x: number;
  width: number;
  speedPx: number;
  bornAt: number;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

type VideoFitMode = 'contain' | 'cover' | 'fill';

const FIT_OPTIONS: { value: VideoFitMode; label: string; desc: string }[] = [
  { value: 'contain', label: '适应', desc: '保持原比例' },
  { value: 'cover', label: '平铺', desc: '铺满去黑边' },
  { value: 'fill', label: '拉伸', desc: '铺满画面' },
];

function formatPlaybackRate(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  return Number.isInteger(rounded) ? `${rounded.toFixed(1)}x` : `${rounded}x`;
}

const VIDEO_CODEC_NAME_MAP: Record<number, string> = {
  2: 'MPEG2',
  27: 'H.264',
  167: 'VP9',
  173: 'HEVC',
  226: 'AV1',
};

const CODEC_NAME_MAP: Record<number, string> = {
  86018: 'AAC',
  86019: 'AC-3',
  86056: 'E-AC-3',
  86020: 'DTS',
  86060: 'TrueHD',
  86028: 'FLAC',
  86017: 'MP3',
  86076: 'Opus',
  86021: 'Vorbis',
};

function normalizeHlsCodec(raw?: string): string | undefined {
  if (!raw) return undefined;
  const low = raw.toLowerCase();
  if (low.startsWith('hvc') || low.startsWith('hev')) return 'HEVC';
  if (low.startsWith('avc')) return 'H.264';
  if (low.startsWith('av01')) return 'AV1';
  if (low.startsWith('vp09') || low.startsWith('vp9')) return 'VP9';
  if (low.startsWith('mp4a')) return 'AAC';
  if (low.startsWith('ec-3')) return 'E-AC-3';
  if (low.startsWith('ac-3')) return 'AC-3';
  if (low.startsWith('opus')) return 'Opus';
  if (low.startsWith('flac')) return 'FLAC';
  return undefined;
}

function guessExtFromUrlOrHint(url: string, hint?: string): string | undefined {
  if (hint) {
    const clean = hint.replace(/^\./, '').toLowerCase();
    if (/^(mkv|mp4|m4v|webm|mov|ts|flv|avi|m3u8|mpd)$/.test(clean)) return clean;
  }
  const cleanUrl = url.split('?')[0].toLowerCase();
  const m = cleanUrl.match(/\.(mkv|mp4|m4v|webm|mov|ts|flv|avi|m3u8|mpd)$/);
  return m?.[1];
}

function isAssSubtitle(sub: SubtitleTrack): boolean {
  const probe = `${sub.format || ''} ${sub.url} ${sub.name}`.toLowerCase();
  return probe.includes('.ass') || probe.includes('.ssa') || probe === 'ass' || probe === 'ssa';
}

function parseSrtOrVttTime(raw: string): number {
  const clean = raw.trim().replace(',', '.');
  const parts = clean.split(':').map(Number);
  if (parts.some(n => !Number.isFinite(n))) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function parseSubtitleText(text: string): ParsedCue[] {
  const cues: ParsedCue[] = [];
  const blocks = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n').map(l => l.trim()).filter(Boolean);
    const timeIdx = lines.findIndex(l => l.includes('-->'));
    if (timeIdx < 0) continue;
    const [startStr, endPart] = lines[timeIdx].split('-->');
    if (!startStr || !endPart) continue;
    const endStr = endPart.trim().split(/\s+/)[0];
    const start = parseSrtOrVttTime(startStr);
    const end = parseSrtOrVttTime(endStr);
    const content = lines
      .slice(timeIdx + 1)
      .join('\n')
      .replace(/<[^>]+>/g, '')
      .trim();
    if (content && end > start) {
      cues.push({ start, end, text: content });
    }
  }
  return cues;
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

async function mountJassub(video: HTMLVideoElement, subUrl: string): Promise<{ destroy?: () => void }> {
  const [mod, hasCjk] = await Promise.all([import('jassub'), hasServerCjkFont()]);
  const JASSUB = mod.default;
  return new JASSUB({
    video,
    subUrl,
    queryFonts: 'localandremote',
    ...(hasCjk
      ? {
          availableFonts: { 'cjk-fallback': '/api/fonts/cjk' },
          defaultFont: 'cjk-fallback',
        }
      : {}),
  });
}

function extractMpvNumber(payload: unknown, keys: string[]): number | null {
  if (typeof payload === 'number' && Number.isFinite(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === 'number' && Number.isFinite(v)) return v;
    }
  }
  return null;
}

function extractMpvBoolean(payload: unknown, keys: string[]): boolean | null {
  if (typeof payload === 'boolean') return payload;
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === 'boolean') return v;
    }
  }
  return null;
}

function extractMpvString(payload: unknown, keys: string[]): string | null {
  if (typeof payload === 'string' && payload.trim()) return payload.trim();
  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    for (const k of keys) {
      const v = rec[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  return null;
}

interface RawMpvTrackItem {
  id?: number;
  type?: string;
  label?: string;
  title?: string;
  lang?: string;
  codec?: string;
  selected?: boolean;
}

function formatMpvTrackLabel(item: RawMpvTrackItem, fallbackPrefix: string, index: number): string {
  if (item.label && item.label.trim()) return item.label.trim();
  const base =
    [item.title, item.lang].filter((v): v is string => Boolean(v && v.trim())).join(' · ') ||
    `${fallbackPrefix} ${index + 1}`;
  return item.codec ? `${base} (${item.codec})` : base;
}

function parseMpvTracksPayload(payload: unknown): {
  audio: InternalAudioTrack[];
  sub: InternalSubTrack[];
  selectedAudioId?: number;
  selectedSubId?: number;
} {
  const audio: InternalAudioTrack[] = [];
  const sub: InternalSubTrack[] = [];
  let selectedAudioId: number | undefined;
  let selectedSubId: number | undefined;

  if (Array.isArray(payload)) {
    for (const entry of payload as RawMpvTrackItem[]) {
      if (!entry || typeof entry.id !== 'number') continue;
      if (entry.type === 'audio') {
        audio.push({ id: entry.id, label: formatMpvTrackLabel(entry, '音轨', audio.length) });
        if (entry.selected) selectedAudioId = entry.id;
      } else if (entry.type === 'sub' || entry.type === 'subtitle') {
        sub.push({ id: entry.id, label: formatMpvTrackLabel(entry, '字幕', sub.length) });
        if (entry.selected) selectedSubId = entry.id;
      }
    }
    return { audio, sub, selectedAudioId, selectedSubId };
  }

  if (payload && typeof payload === 'object') {
    const rec = payload as Record<string, unknown>;
    if (Array.isArray(rec.tracks)) {
      return parseMpvTracksPayload(rec.tracks);
    }
    const rawAudio = (rec.audio ?? rec.audioTracks) as RawMpvTrackItem[] | undefined;
    const rawSub = (rec.sub ?? rec.subs ?? rec.subTracks ?? rec.subtitle) as
      | RawMpvTrackItem[]
      | undefined;

    if (Array.isArray(rawAudio)) {
      rawAudio.forEach((entry, idx) => {
        if (!entry || typeof entry.id !== 'number') return;
        audio.push({ id: entry.id, label: formatMpvTrackLabel(entry, '音轨', idx) });
        if (entry.selected) selectedAudioId = entry.id;
      });
    }
    if (Array.isArray(rawSub)) {
      rawSub.forEach((entry, idx) => {
        if (!entry || typeof entry.id !== 'number') return;
        sub.push({ id: entry.id, label: formatMpvTrackLabel(entry, '字幕', idx) });
        if (entry.selected) selectedSubId = entry.id;
      });
    }
    if (typeof rec.selectedAudioId === 'number') selectedAudioId = rec.selectedAudioId;
    if (typeof rec.selectedSubId === 'number') selectedSubId = rec.selectedSubId;
  }

  return { audio, sub, selectedAudioId, selectedSubId };
}

function parseMpvMediaInfoPayload(payload: unknown, fallbackDuration: number): PlayerMediaInfo | null {
  if (!payload || typeof payload !== 'object') return null;
  const rec = payload as Record<string, unknown>;
  const width = extractMpvNumber(rec, ['width', 'videoWidth']) ?? 0;
  const height = extractMpvNumber(rec, ['height', 'videoHeight']) ?? 0;
  const duration = extractMpvNumber(rec, ['duration']) ?? fallbackDuration;
  const container = extractMpvString(rec, ['container', 'format']) ?? undefined;
  const videoCodec = extractMpvString(rec, ['videoCodec', 'video_codec']) ?? undefined;
  const audioCodec = extractMpvString(rec, ['audioCodec', 'audio_codec']) ?? undefined;
  const audioChannels = extractMpvString(rec, ['audioChannels', 'audio_channels']) ?? undefined;
  const rawFps = extractMpvNumber(rec, ['fps', 'containerFps']);
  const fps =
    rawFps !== null && rawFps >= 10 && rawFps <= 240
      ? Math.abs(rawFps - Math.round(rawFps)) < 0.08
        ? Math.round(rawFps)
        : Math.round(rawFps * 100) / 100
      : undefined;

  return {
    width,
    height,
    duration,
    ...(container ? { container } : {}),
    ...(videoCodec ? { videoCodec } : {}),
    ...(audioCodec ? { audioCodec } : {}),
    ...(audioChannels ? { audioChannels } : {}),
    ...(fps ? { fps } : {}),
  };
}

/**
 * 统一前端播放壳（Unslop 影院风格 + 多内核静默自动切换）：
 * - Windows 桌面端自动接入原生 `libmpv`（透明 WebView2 顶层叠加统一 OSD / 快捷键 / Canvas 弹幕）
 * - 浏览器默认优先原生 `<video>`（GPU 硬解、零额外开销）
 * - 遇到 MKV 报错 / DASH 流 / 杜比 DTS 有画无声时，静默切至前端 `@libmedia/avplayer`（WebCodecs GPU 硬解 + WASM 拆封装与音频软解）
 * - 所有内核共享完全一致的控制栏、弹幕层、字幕、快捷键与进度记录，全程 0 VPS 媒体流量
 */
export function UnifiedPlayerView({
  url,
  rawUrl,
  headers,
  streamKind,
  fileExtHint,
  title,
  poster,
  initialTime = 0,
  introSkipSec = 0,
  subs = [],
  danmaku = [],
  danmakuSettings,
  onLaunchNativePlayer,
  onEngineChange,
  onMediaInfo,
  onReady,
  onTimeTick,
  onProgress,
  onEnded,
  onNextEpisode,
  onPrevEpisode,
  onFatalError,
}: UnifiedPlayerViewProps) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const wasmHostRef = useRef<HTMLDivElement | null>(null);
  const avPlayerRef = useRef<AVPlayer | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const mpegtsRef = useRef<mpegts.Player | null>(null);
  const jassubRef = useRef<{ destroy?: () => void } | null>(null);
  const danmakuCanvasRef = useRef<HTMLCanvasElement | null>(null);

  const [engine, setEngine] = useState<PlayerEngineKind>(() => {
    if (getDesktopShell()?.mpv) return 'mpv';
    return streamKind === 'dash' ? 'wasm' : 'native';
  });
  const engineRef = useRef<PlayerEngineKind>(engine);
  engineRef.current = engine;

  const [loading, setLoading] = useState(true);
  const [paused, setPaused] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [fitMode, setFitMode] = useState<VideoFitMode>('contain');
  const [isWebFullscreen, setIsWebFullscreen] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hoverTime, setHoverTime] = useState<{ ratio: number; sec: number } | null>(null);
  const [openMenu, setOpenMenu] = useState<'none' | 'fit' | 'speed' | 'audio' | 'sub'>('none');
  const [toastText, setToastText] = useState<string | null>(null);
  const [longPress2x, setLongPress2x] = useState(false);

  const [audioTracks, setAudioTracks] = useState<InternalAudioTrack[]>([]);
  const [selectedAudioId, setSelectedAudioId] = useState<number>(-1);
  const [subTracks, setSubTracks] = useState<InternalSubTrack[]>([]);
  const [selectedSubId, setSelectedSubId] = useState<number>(-1);
  const [parsedCues, setParsedCues] = useState<ParsedCue[]>([]);

  const resumeTimeRef = useRef<number>(initialTime);
  const soughtInitialRef = useRef(false);
  const triedWasmFallbackRef = useRef(false);
  const hideTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const lastTickAtRef = useRef(0);
  const lastReportAtRef = useRef(0);
  const currentTimeRef = useRef(0);
  const durationRef = useRef(0);
  const pausedRef = useRef(false);
  const playbackRateRef = useRef(1);
  const fitModeRef = useRef<VideoFitMode>('contain');
  const volumeRef = useRef(0.9);
  const mutedRef = useRef(false);

  currentTimeRef.current = currentTime;
  durationRef.current = duration;
  pausedRef.current = paused;
  playbackRateRef.current = playbackRate;
  fitModeRef.current = fitMode;
  volumeRef.current = volume;
  mutedRef.current = muted;

  const callbacksRef = useRef({
    onEngineChange,
    onMediaInfo,
    onReady,
    onTimeTick,
    onProgress,
    onEnded,
    onNextEpisode,
    onPrevEpisode,
    onFatalError,
  });
  callbacksRef.current = {
    onEngineChange,
    onMediaInfo,
    onReady,
    onTimeTick,
    onProgress,
    onEnded,
    onNextEpisode,
    onPrevEpisode,
    onFatalError,
  };

  const showToast = useCallback((text: string, ms = 4200) => {
    setToastText(text);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setToastText(null);
      toastTimerRef.current = null;
    }, ms);
  }, []);

  const bumpControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current !== null) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (!pausedRef.current) {
        setControlsVisible(false);
        setOpenMenu('none');
      }
    }, 3000);
  }, []);

  // 重置新视频状态
  useEffect(() => {
    const startEngine: PlayerEngineKind = getDesktopShell()?.mpv
      ? 'mpv'
      : streamKind === 'dash'
        ? 'wasm'
        : 'native';
    triedWasmFallbackRef.current = startEngine !== 'native';
    soughtInitialRef.current = false;
    resumeTimeRef.current = initialTime;
    setEngine(startEngine);
    setLoading(true);
    setPaused(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setAudioTracks([]);
    setSelectedAudioId(-1);
    setParsedCues([]);
    setOpenMenu('none');
    callbacksRef.current.onEngineChange?.(startEngine);
  }, [url, rawUrl, streamKind, initialTime]);

  const switchToWasmEngine = useCallback(
    (reason: string) => {
      if (triedWasmFallbackRef.current || engineRef.current === 'wasm') return false;
      triedWasmFallbackRef.current = true;
      resumeTimeRef.current =
        currentTimeRef.current > 1 ? currentTimeRef.current : resumeTimeRef.current;
      soughtInitialRef.current = false;
      setLoading(true);
      setEngine('wasm');
      showToast(reason, 5000);
      callbacksRef.current.onEngineChange?.('wasm', reason);
      return true;
    },
    [showToast],
  );

  // 统一时间进度上报
  const reportTime = useCallback((sec: number, dur: number) => {
    setCurrentTime(sec);
    if (dur > 0) setDuration(dur);
    const now = Date.now();
    if (dur > 0 && sec > 0 && now - lastTickAtRef.current >= 1000) {
      lastTickAtRef.current = now;
      callbacksRef.current.onTimeTick?.(sec, dur);
    }
    if (dur > 0 && sec > 0 && now - lastReportAtRef.current >= 5000) {
      lastReportAtRef.current = now;
      callbacksRef.current.onProgress?.(sec, dur);
    }
  }, []);

  // 引擎 1：原生 <video> + hls.js + mpegts.js
  useEffect(() => {
    if (engine !== 'native' || !url) return;
    const video = videoRef.current;
    if (!video) return;

    let disposed = false;
    let unmutedPlayStart = 0;
    let audioCheckDone = false;

    const cleanup = () => {
      if (hlsRef.current) {
        try {
          hlsRef.current.destroy();
        } catch {
          // ignore
        }
        hlsRef.current = null;
      }
      if (mpegtsRef.current) {
        try {
          mpegtsRef.current.pause();
          mpegtsRef.current.unload();
          mpegtsRef.current.detachMediaElement();
          mpegtsRef.current.destroy();
        } catch {
          // ignore
        }
        mpegtsRef.current = null;
      }
      if (jassubRef.current) {
        try {
          jassubRef.current.destroy?.();
        } catch {
          // ignore
        }
        jassubRef.current = null;
      }
      video.pause();
      video.removeAttribute('src');
      video.load();
    };

    cleanup();
    setLoading(true);
    video.volume = volumeRef.current;
    video.muted = mutedRef.current;
    video.playbackRate = playbackRateRef.current;

    // 整理外挂字幕列表
    const extSubList: InternalSubTrack[] = subs.map((s, idx) => ({
      id: idx,
      label: s.name || `字幕 ${idx + 1}`,
      externalUrl: s.proxyUrl || s.url,
      isAss: isAssSubtitle(s),
    }));
    setSubTracks(extSubList);
    setSelectedSubId(extSubList.length > 0 ? 0 : -1);

    const handleNativeFailure = (msg: string, allowWasmFallback: boolean) => {
      if (disposed) return;
      if (allowWasmFallback && switchToWasmEngine('原生播放器不支持该封装/编码，已自动切至前端兼容解码')) {
        return;
      }
      setLoading(false);
      callbacksRef.current.onFatalError?.(msg);
    };

    const onLoadedMetadata = () => {
      if (disposed) return;
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      const width = video.videoWidth || 0;
      const height = video.videoHeight || 0;
      if (dur > 0) setDuration(dur);
      callbacksRef.current.onMediaInfo?.({ width, height, duration: dur });

      if (!soughtInitialRef.current) {
        soughtInitialRef.current = true;
        if (resumeTimeRef.current > 3 && (dur === 0 || resumeTimeRef.current < dur - 5)) {
          video.currentTime = resumeTimeRef.current;
        } else if (introSkipSec > 3 && (dur === 0 || introSkipSec < dur - 10)) {
          video.currentTime = introSkipSec;
          showToast(`已自动跳过片头 (${formatDuration(introSkipSec)})`, 2600);
        }
      }
    };

    const onCanPlay = () => {
      if (disposed) return;
      setLoading(false);
      callbacksRef.current.onReady?.();
      void video.play().catch(() => {
        if (!disposed) setPaused(true);
      });
    };

    const onPlaying = () => {
      if (disposed) return;
      setLoading(false);
      setPaused(false);
      if (!video.muted && video.volume > 0 && unmutedPlayStart === 0) {
        unmutedPlayStart = performance.now();
      }
    };

    const onPause = () => {
      if (!disposed) setPaused(true);
    };

    const onWaiting = () => {
      if (!disposed) setLoading(true);
    };

    const onTimeUpdate = () => {
      if (disposed) return;
      const sec = video.currentTime || 0;
      const dur = Number.isFinite(video.duration) ? video.duration : 0;
      reportTime(sec, dur);

      if (video.buffered.length > 0) {
        setBufferedEnd(video.buffered.end(video.buffered.length - 1));
      }

      // 静默检测「有画无声」（如 MKV 内 AC-3 / E-AC-3 / DTS / TrueHD 音轨导致 Chrome 解出 0 音频字节）
      if (
        !audioCheckDone &&
        !triedWasmFallbackRef.current &&
        unmutedPlayStart > 0 &&
        !video.paused &&
        !video.muted &&
        video.volume > 0 &&
        video.videoWidth > 0 &&
        performance.now() - unmutedPlayStart >= 2200
      ) {
        audioCheckDone = true;
        const decodedAudioBytes = (video as HTMLVideoElement & { webkitAudioDecodedByteCount?: number })
          .webkitAudioDecodedByteCount;
        if (typeof decodedAudioBytes === 'number' && decodedAudioBytes === 0) {
          switchToWasmEngine('检测到音轨不支持原生解码，已自动切至前端兼容解码');
        }
      }
    };

    const onEndedEvent = () => {
      if (disposed) return;
      setPaused(true);
      callbacksRef.current.onEnded?.();
    };

    const onErrorEvent = () => {
      if (disposed) return;
      const code = video.error?.code;
      const isFormatOrDecode = code === 3 || code === 4;
      const detail =
        code === 2
          ? '视频网络加载中断，请检查网络或直连扩展'
          : code === 3
            ? '浏览器原生解码失败'
            : code === 4
              ? '浏览器不支持当前视频封装或编码格式'
              : '视频加载失败';
      handleNativeFailure(detail, isFormatOrDecode || streamKind === 'auto');
    };

    video.addEventListener('loadedmetadata', onLoadedMetadata);
    video.addEventListener('canplay', onCanPlay);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('pause', onPause);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('ended', onEndedEvent);
    video.addEventListener('error', onErrorEvent);

    const ext = guessExtFromUrlOrHint(url, fileExtHint);
    const effectiveKind =
      streamKind === 'hls' || ext === 'm3u8'
        ? 'hls'
        : streamKind === 'flv' || ext === 'flv'
          ? 'flv'
          : ext === 'ts'
            ? 'ts'
            : 'native';

    try {
      if (effectiveKind === 'hls') {
        if (Hls.isSupported()) {
          let netRetries = 0;
          let mediaRetries = 0;
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 60,
            maxBufferLength: 60,
            manifestLoadingMaxRetry: 1,
            levelLoadingMaxRetry: 1,
          });
          hlsRef.current = hls;
          hls.loadSource(url);
          hls.attachMedia(video);
          hls.on(Hls.Events.LEVEL_SWITCHED, (_ev, data) => {
            if (disposed) return;
            const lvl = hls.levels[data.level];
            if (!lvl) return;
            callbacksRef.current.onMediaInfo?.({
              width: lvl.width || video.videoWidth || 0,
              height: lvl.height || video.videoHeight || 0,
              duration: Number.isFinite(video.duration) ? video.duration : durationRef.current,
              container: 'HLS',
              videoCodec: normalizeHlsCodec(lvl.videoCodec),
              audioCodec: normalizeHlsCodec(lvl.audioCodec),
              fps: lvl.frameRate && lvl.frameRate > 0 ? Math.round(lvl.frameRate) : undefined,
            });
          });
          hls.on(Hls.Events.ERROR, (_ev, data) => {
            if (!data.fatal || disposed) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && netRetries < 1) {
              netRetries += 1;
              hls.startLoad();
              return;
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRetries < 1) {
              mediaRetries += 1;
              hls.recoverMediaError();
              return;
            }
            handleNativeFailure(
              `HLS 流加载失败 (${data.response?.code ? `HTTP ${data.response.code}` : data.details})`,
              data.type === Hls.ErrorTypes.MEDIA_ERROR,
            );
          });
        } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
          video.src = url;
        } else {
          handleNativeFailure('当前浏览器不支持 HLS 播放', true);
        }
      } else if (effectiveKind === 'flv' || effectiveKind === 'ts') {
        if (mpegts.getFeatureList().mseLivePlayback) {
          const player = mpegts.createPlayer({
            type: effectiveKind === 'flv' ? 'flv' : 'mpegts',
            url,
            isLive: false,
          });
          mpegtsRef.current = player;
          player.on(mpegts.Events.ERROR, (_type, detail) => {
            handleNativeFailure(`流加载失败 (${String(detail)})`, true);
          });
          player.attachMediaElement(video);
          player.load();
          void Promise.resolve(player.play()).catch(() => {});
        } else {
          handleNativeFailure('当前浏览器不支持 FLV/TS 播放', true);
        }
      } else {
        video.src = url;
      }
    } catch (err) {
      handleNativeFailure(err instanceof Error ? err.message : '原生播放器初始化失败', true);
    }

    return () => {
      disposed = true;
      video.removeEventListener('loadedmetadata', onLoadedMetadata);
      video.removeEventListener('canplay', onCanPlay);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('ended', onEndedEvent);
      video.removeEventListener('error', onErrorEvent);
      cleanup();
    };
  }, [engine, url, streamKind, fileExtHint, subs, introSkipSec, reportTime, showToast, switchToWasmEngine]);

  // 引擎 1 外挂字幕挂载（VTT/SRT 与 ASS）
  useEffect(() => {
    if (engine !== 'native') return;
    let cancelled = false;
    setParsedCues([]);
    if (jassubRef.current) {
      try {
        jassubRef.current.destroy?.();
      } catch {
        // ignore
      }
      jassubRef.current = null;
    }

    const activeSub = subTracks.find(s => s.id === selectedSubId);
    if (!activeSub?.externalUrl) return;

    if (activeSub.isAss && videoRef.current) {
      void mountJassub(videoRef.current, activeSub.externalUrl)
        .then(inst => {
          if (cancelled) inst.destroy?.();
          else jassubRef.current = inst;
        })
        .catch(() => {
          // ignore
        });
    } else {
      void fetch(activeSub.externalUrl)
        .then(r => (r.ok ? r.text() : ''))
        .then(text => {
          if (!cancelled && text) setParsedCues(parseSubtitleText(text));
        })
        .catch(() => {
          // ignore
        });
    }

    return () => {
      cancelled = true;
    };
  }, [engine, selectedSubId, subTracks]);

  // 引擎 2：前端 WASM 全能引擎（@libmedia/avplayer：WebCodecs 视频硬解 + WASM 拆封装 + WASM 杜比/DTS 音频软解）
  useEffect(() => {
    if (engine !== 'wasm' || !url) return;
    const host = wasmHostRef.current;
    if (!host) return;

    let disposed = false;
    let player: AVPlayer | null = null;

    const startWasm = async () => {
      setLoading(true);
      try {
        const AVPlayerCtor = await loadAVPlayer();
        if (disposed) return;

        host.innerHTML = '';
        player = new AVPlayerCtor({
          container: host,
          enableHardware: true,
          enableWebCodecs: true,
          enableWebGPU: false,
          enableWorker: true,
          enableAudioWorklet: true,
          preLoadTime: 12,
          // 进入 WASM 引擎说明原生硬解已受限，禁用 MSE 改走 WebCodecs GPU 视频硬解 + WASM 音频软解
          checkUseMSE: () => false,
        });
        avPlayerRef.current = player;

        player.on(AVPlayerCtor.Events.TIME, (pts: bigint) => {
          if (disposed || !player) return;
          const sec = Number(pts) / 1000;
          const durMs = Number(player.getDuration());
          const dur = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : durationRef.current;
          reportTime(sec, dur);
        });

        player.on(AVPlayerCtor.Events.PLAYED, () => {
          if (disposed) return;
          setLoading(false);
          setPaused(false);
          callbacksRef.current.onReady?.();
        });

        player.on(AVPlayerCtor.Events.PAUSED, () => {
          if (!disposed) setPaused(true);
        });

        player.on(AVPlayerCtor.Events.SEEKING, () => {
          if (!disposed) setLoading(true);
        });

        player.on(AVPlayerCtor.Events.SEEKED, () => {
          if (!disposed) setLoading(false);
        });

        player.on(AVPlayerCtor.Events.ENDED, () => {
          if (disposed) return;
          setPaused(true);
          callbacksRef.current.onEnded?.();
        });

        player.on(AVPlayerCtor.Events.ERROR, (err: Error) => {
          if (disposed) return;
          setLoading(false);
          callbacksRef.current.onFatalError?.(
            `前端兼容解码失败：${err?.message || '不支持该视频编码或连接中断'}`,
          );
        });

        const ext = guessExtFromUrlOrHint(url, fileExtHint);
        await player.load(url, {
          ...(ext ? { ext } : {}),
          http: { credentials: 'omit' },
        });
        if (disposed) return;

        // 读取内封流信息（分辨率、时长、音轨、内封字幕）
        const streams = player.getStreams();
        const videoStream = streams.find(s => String(s.mediaType).toLowerCase().includes('video'));
        const primaryAudioStream = streams.find(s => String(s.mediaType).toLowerCase().includes('audio'));
        const durMs = Number(player.getDuration());
        const durSec = Number.isFinite(durMs) && durMs > 0 ? durMs / 1000 : 0;
        const vWidth = Number(videoStream?.codecparProxy?.width ?? 0);
        const vHeight = Number(videoStream?.codecparProxy?.height ?? 0);
        const vCodecId = Number(videoStream?.codecparProxy?.codecId ?? 0);
        const aCodecId = Number(primaryAudioStream?.codecparProxy?.codecId ?? 0);
        const aCh = Number(primaryAudioStream?.codecparProxy?.chLayout?.nbChannels ?? 0);
        const fpsNum = Number(videoStream?.codecparProxy?.framerate?.num ?? 0);
        const fpsDen = Number(videoStream?.codecparProxy?.framerate?.den ?? 0);
        const fpsVal =
          fpsNum > 0 && fpsDen > 0 && fpsNum / fpsDen >= 10 && fpsNum / fpsDen <= 240
            ? Math.round(fpsNum / fpsDen)
            : undefined;
        if (durSec > 0) setDuration(durSec);
        callbacksRef.current.onMediaInfo?.({
          width: vWidth,
          height: vHeight,
          duration: durSec,
          container: ext ? ext.toUpperCase() : undefined,
          videoCodec: VIDEO_CODEC_NAME_MAP[vCodecId],
          audioCodec: CODEC_NAME_MAP[aCodecId],
          audioChannels:
            aCh === 6 ? '5.1' : aCh === 8 ? '7.1' : aCh === 2 ? '2.0' : aCh === 1 ? '1.0' : undefined,
          fps: fpsVal,
        });

        const aList: InternalAudioTrack[] = streams
          .filter(s => String(s.mediaType).toLowerCase().includes('audio'))
          .map((s, i) => {
            const codecId = Number(s.codecparProxy?.codecId ?? 0);
            const codecLabel = CODEC_NAME_MAP[codecId] || '';
            const meta = (s.metadata ?? {}) as Record<string, string>;
            const titlePart = meta.title || meta.language || `音轨 ${i + 1}`;
            const label = codecLabel ? `${titlePart} (${codecLabel})` : titlePart;
            return { id: Number(s.id), label };
          });
        setAudioTracks(aList);
        setSelectedAudioId(Number(player.getSelectedAudioStreamId()));

        const sList: InternalSubTrack[] = streams
          .filter(s => String(s.mediaType).toLowerCase().includes('subtitle'))
          .map((s, i) => {
            const meta = (s.metadata ?? {}) as Record<string, string>;
            return { id: Number(s.id), label: meta.title || meta.language || `内封字幕 ${i + 1}` };
          });
        for (const extSub of subs) {
          const srcUrl = extSub.proxyUrl || extSub.url;
          if (!srcUrl) continue;
          try {
            const extId = await player.loadExternalSubtitle({
              source: srcUrl,
              title: extSub.name,
            });
            sList.push({ id: extId, label: extSub.name || '外挂字幕', externalUrl: srcUrl });
          } catch {
            // ignore external sub load error
          }
        }
        setSubTracks(sList);
        setSelectedSubId(Number(player.getSelectedSubtitleStreamId()));

        player.setVolume(mutedRef.current ? 0 : volumeRef.current);
        player.setPlaybackRate(playbackRateRef.current);
        player.setRenderMode(fitModeRef.current === 'contain' ? 0 : 1);

        await player.play({ audio: true, video: true, subtitle: sList.length > 0 });
        if (disposed) return;

        if (!soughtInitialRef.current) {
          soughtInitialRef.current = true;
          const targetSec =
            resumeTimeRef.current > 3
              ? resumeTimeRef.current
              : introSkipSec > 3
                ? introSkipSec
                : 0;
          if (targetSec > 3 && (durSec === 0 || targetSec < durSec - 5)) {
            await player.seek(BigInt(Math.floor(targetSec * 1000))).catch(() => {});
          }
        }
      } catch (err) {
        if (!disposed) {
          setLoading(false);
          callbacksRef.current.onFatalError?.(
            `前端兼容解码启动失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    };

    void startWasm();

    return () => {
      disposed = true;
      const inst = player;
      avPlayerRef.current = null;
      if (inst) {
        void inst.destroy().catch(() => {});
      }
      host.innerHTML = '';
    };
  }, [engine, url, fileExtHint, subs, introSkipSec, reportTime]);

  // Windows 桌面端 libmpv 激活时启用文档透明穿透（离开播放页或非 mpv 引擎时立即恢复）
  useEffect(() => {
    if (engine !== 'mpv' || typeof document === 'undefined') return;
    document.documentElement.dataset.cineboxMpvActive = 'true';
    return () => {
      delete document.documentElement.dataset.cineboxMpvActive;
    };
  }, [engine]);

  // 引擎 3：Windows 桌面端原生 libmpv（零拷贝 GPU 硬解 + 原生请求头直连 + 透明顶层 OSD/弹幕）
  useEffect(() => {
    const mpvTargetUrl = rawUrl || url;
    if (engine !== 'mpv' || !mpvTargetUrl) return;
    const desktop = getDesktopShell();
    if (!desktop?.mpv) return;

    let disposed = false;
    setLoading(true);
    setPaused(false);

    const mpv = desktop.mpv;
    const unsub = mpv.onEvent(ev => {
      if (disposed || !ev) return;
      switch (ev.type) {
        case 'time': {
          const sec = extractMpvNumber(ev.payload, ['currentTime', 'time', 'sec', 'value']);
          const dur = extractMpvNumber(ev.payload, ['duration']) ?? durationRef.current;
          if (sec !== null) {
            reportTime(sec, dur);
          }
          break;
        }
        case 'duration': {
          const dur = extractMpvNumber(ev.payload, ['duration', 'value']);
          if (dur !== null && dur > 0) setDuration(dur);
          break;
        }
        case 'buffered': {
          const buf = extractMpvNumber(ev.payload, ['buffered', 'end', 'value']);
          if (buf !== null && buf >= 0) setBufferedEnd(buf);
          break;
        }
        case 'paused': {
          const p = extractMpvBoolean(ev.payload, ['paused', 'value']);
          if (p !== null) setPaused(p);
          break;
        }
        case 'loading': {
          const l = extractMpvBoolean(ev.payload, ['loading', 'buffering', 'value']);
          if (l !== null) setLoading(l);
          break;
        }
        case 'ready': {
          setLoading(false);
          callbacksRef.current.onReady?.();
          break;
        }
        case 'ended': {
          setPaused(true);
          callbacksRef.current.onEnded?.();
          break;
        }
        case 'error': {
          setLoading(false);
          const msg =
            extractMpvString(ev.payload, ['message', 'error', 'reason']) ||
            'libmpv 播放失败，请尝试切换线路';
          callbacksRef.current.onFatalError?.(msg);
          break;
        }
        case 'mediaInfo': {
          const parsed = parseMpvMediaInfoPayload(ev.payload, durationRef.current);
          if (parsed) {
            if (parsed.duration > 0) setDuration(parsed.duration);
            callbacksRef.current.onMediaInfo?.(parsed);
          }
          break;
        }
        case 'tracks': {
          const parsed = parseMpvTracksPayload(ev.payload);
          setAudioTracks(parsed.audio);
          if (parsed.selectedAudioId !== undefined) {
            setSelectedAudioId(parsed.selectedAudioId);
          }
          setSubTracks(parsed.sub);
          if (parsed.selectedSubId !== undefined) {
            setSelectedSubId(parsed.selectedSubId);
          }
          break;
        }
      }
    });

    const startMpv = async () => {
      try {
        const useIntroSkip = resumeTimeRef.current <= 3 && introSkipSec > 3;
        const startSec =
          resumeTimeRef.current > 3
            ? resumeTimeRef.current
            : useIntroSkip
              ? introSkipSec
              : undefined;
        soughtInitialRef.current = true;

        const subList = subs
          .map(s => ({ name: s.name || '字幕', url: s.url || s.proxyUrl }))
          .filter(s => Boolean(s.url));

        await mpv.load({
          url: mpvTargetUrl,
          ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
          ...(startSec !== undefined ? { startSec } : {}),
          ...(title ? { title } : {}),
          ...(subList.length > 0 ? { subs: subList } : {}),
        });
        if (disposed) return;

        if (useIntroSkip) {
          showToast(`已自动跳过片头 (${formatDuration(introSkipSec)})`, 2600);
        }

        await Promise.allSettled([
          mpv.setVolume(volumeRef.current),
          mpv.setMuted(mutedRef.current),
          mpv.setRate(playbackRateRef.current),
          mpv.setFitMode(fitModeRef.current),
        ]);
      } catch (err) {
        if (!disposed) {
          setLoading(false);
          callbacksRef.current.onFatalError?.(
            `libmpv 启动失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    };

    void startMpv();

    return () => {
      disposed = true;
      try {
        unsub();
      } catch {
        // ignore
      }
      void mpv.stop().catch(() => {});
    };
  }, [engine, url, rawUrl, headers, title, subs, introSkipSec, reportTime, showToast]);

  // Windows 桌面端 libmpv 窗口几何位置与可见性同步（ResizeObserver + 滚动/窗口缩放）
  useEffect(() => {
    if (engine !== 'mpv') return;
    const desktop = getDesktopShell();
    const stage = stageRef.current;
    if (!desktop?.mpv || !stage) return;

    let rafId = 0;
    let lastBounds: DesktopMpvBounds | null = null;

    const pushBounds = (forceHide = false) => {
      const dpr = window.devicePixelRatio || 1;
      const rect = stage.getBoundingClientRect();
      const visible = !forceHide && !document.hidden && rect.width > 0 && rect.height > 0;
      const next: DesktopMpvBounds = visible
        ? {
            x: Math.round(rect.left),
            y: Math.round(rect.top),
            width: Math.round(rect.width),
            height: Math.round(rect.height),
            dpr,
            visible: true,
          }
        : { x: 0, y: 0, width: 0, height: 0, dpr, visible: false };

      if (
        lastBounds &&
        lastBounds.x === next.x &&
        lastBounds.y === next.y &&
        lastBounds.width === next.width &&
        lastBounds.height === next.height &&
        lastBounds.dpr === next.dpr &&
        lastBounds.visible === next.visible
      ) {
        return;
      }
      lastBounds = next;
      void desktop.mpv.setBounds(next).catch(() => {});
    };

    const scheduleSync = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        pushBounds(false);
      });
    };

    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleSync) : null;
    ro?.observe(stage);
    window.addEventListener('resize', scheduleSync, { passive: true });
    window.addEventListener('scroll', scheduleSync, { passive: true, capture: true });
    const onVisibility = () => pushBounds(document.hidden);
    document.addEventListener('visibilitychange', onVisibility);

    pushBounds(false);

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener('resize', scheduleSync);
      window.removeEventListener('scroll', scheduleSync, true);
      document.removeEventListener('visibilitychange', onVisibility);
      pushBounds(true);
    };
  }, [engine, isWebFullscreen, isFullscreen]);

  // 统一弹幕 Canvas 渲染层（在 Native <video> 与 WASM <canvas> 上 100% 一致）
  const sortedDanmaku = useMemo(
    () => [...danmaku].sort((a, b) => a.time - b.time),
    [danmaku],
  );
  const danmakuEnabled = danmakuSettings?.enabled ?? true;
  const danmakuOpacity = danmakuSettings?.opacity ?? 0.85;
  const danmakuFontSize = danmakuSettings?.fontSize ?? 22;
  const danmakuSpeed = danmakuSettings?.speed ?? 7;
  const danmakuArea = danmakuSettings?.area ?? 50;

  useEffect(() => {
    const canvas = danmakuCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let rafId = 0;
    let nextIdx = 0;
    let lastTimeSec = -1;
    let lastFrameAt = performance.now();
    let seq = 0;
    let active: ActiveDanmaku[] = [];
    const trackLastRight = new Map<number, { x: number; width: number }>();

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.floor(rect.width * dpr));
      const h = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { width: rect.width, height: rect.height };
    };

    const resetAt = (sec: number) => {
      active = [];
      trackLastRight.clear();
      // 二分定位到当前时间点
      let lo = 0;
      let hi = sortedDanmaku.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (sortedDanmaku[mid].time < sec) lo = mid + 1;
        else hi = mid;
      }
      nextIdx = lo;
    };

    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - lastFrameAt) / 1000));
      lastFrameAt = now;
      const { width, height } = syncSize();
      ctx.clearRect(0, 0, width, height);

      if (danmakuEnabled && sortedDanmaku.length > 0 && width > 80 && height > 60) {
        const sec = currentTimeRef.current;
        if (lastTimeSec < 0 || sec < lastTimeSec - 0.5 || sec > lastTimeSec + 2.5) {
          resetAt(sec);
        }
        lastTimeSec = sec;

        const fontSize = Math.max(13, Math.min(28, Math.round((danmakuFontSize / 22) * (width < 640 ? 15 : 20))));
        const lineHeight = fontSize + 8;
        const topOffset = 38;
        const maxTracks = Math.max(2, Math.floor(((height * danmakuArea) / 100 - topOffset) / lineHeight));
        const durationSec = Math.max(4.5, 13 - danmakuSpeed * 0.7);
        ctx.font = `500 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
        ctx.textBaseline = 'top';

        if (!pausedRef.current) {
          while (nextIdx < sortedDanmaku.length && sortedDanmaku[nextIdx].time <= sec) {
            const item = sortedDanmaku[nextIdx];
            nextIdx += 1;
            if (sec - item.time > 1.2) continue;
            const textW = ctx.measureText(item.text).width;
            let chosenTrack = -1;
            for (let t = 0; t < maxTracks; t += 1) {
              const prev = active.find(a => a.track === t && a.x + a.width > width - 24);
              if (!prev) {
                chosenTrack = t;
                break;
              }
            }
            if (chosenTrack < 0) continue;
            active.push({
              id: ++seq,
              text: item.text,
              color: item.color || '#ffffff',
              mode: item.mode ?? 0,
              track: chosenTrack,
              x: width + 8,
              width: textW,
              speedPx: (width + textW + 16) / durationSec,
              bornAt: now,
            });
          }
        }

        ctx.globalAlpha = danmakuOpacity;
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = 'rgba(0, 0, 0, 0.72)';

        const remaining: ActiveDanmaku[] = [];
        for (const d of active) {
          if (!pausedRef.current) {
            d.x -= d.speedPx * dt * playbackRateRef.current;
          }
          if (d.x + d.width < -16) continue;
          const y = topOffset + d.track * lineHeight;
          ctx.strokeText(d.text, d.x, y);
          ctx.fillStyle = d.color;
          ctx.fillText(d.text, d.x, y);
          remaining.push(d);
        }
        active = remaining;
        ctx.globalAlpha = 1;
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [sortedDanmaku, danmakuEnabled, danmakuOpacity, danmakuFontSize, danmakuSpeed, danmakuArea]);

  // 统一播放控制方法（透明代理给 Native、WASM 或桌面端 libmpv 内核）
  const togglePlay = useCallback(() => {
    bumpControls();
    if (engineRef.current === 'mpv') {
      const mpv = getDesktopShell()?.mpv;
      if (!mpv) return;
      if (pausedRef.current) {
        void mpv.play().catch(() => {});
        setPaused(false);
      } else {
        void mpv.pause().catch(() => {});
        setPaused(true);
      }
      return;
    }
    if (engineRef.current === 'wasm') {
      const p = avPlayerRef.current;
      if (!p) return;
      if (pausedRef.current) {
        void p.resume().catch(() => {});
        void p.play({ audio: true, video: true, subtitle: selectedSubId >= 0 }).catch(() => {});
        setPaused(false);
      } else {
        void p.pause().catch(() => {});
        setPaused(true);
      }
      return;
    }
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, [bumpControls, selectedSubId]);

  const seekTo = useCallback(
    (targetSec: number) => {
      const clamped = Math.max(0, durationRef.current > 0 ? Math.min(durationRef.current, targetSec) : targetSec);
      setCurrentTime(clamped);
      if (engineRef.current === 'mpv') {
        void getDesktopShell()?.mpv.seek(clamped).catch(() => {});
        return;
      }
      if (engineRef.current === 'wasm') {
        const p = avPlayerRef.current;
        if (p) {
          void p.seek(BigInt(Math.floor(clamped * 1000))).catch(() => {});
        }
        return;
      }
      const v = videoRef.current;
      if (v) v.currentTime = clamped;
    },
    [],
  );

  const applyVolume = useCallback((nextVol: number) => {
    const v = Math.round(Math.max(0, Math.min(1, nextVol)) * 100) / 100;
    volumeRef.current = v;
    mutedRef.current = v === 0;
    setVolume(v);
    setMuted(v === 0);
    if (engineRef.current === 'mpv') {
      const mpv = getDesktopShell()?.mpv;
      void mpv?.setVolume(v).catch(() => {});
      void mpv?.setMuted(v === 0).catch(() => {});
    } else if (engineRef.current === 'wasm') {
      avPlayerRef.current?.setVolume(v);
    } else if (videoRef.current) {
      videoRef.current.volume = v;
      videoRef.current.muted = v === 0;
    }
    return v;
  }, []);

  const toggleMute = useCallback(() => {
    const nextMuted = !mutedRef.current;
    setMuted(nextMuted);
    if (engineRef.current === 'mpv') {
      void getDesktopShell()?.mpv.setMuted(nextMuted).catch(() => {});
    } else if (engineRef.current === 'wasm') {
      avPlayerRef.current?.setVolume(nextMuted ? 0 : volumeRef.current);
    } else if (videoRef.current) {
      videoRef.current.muted = nextMuted;
    }
  }, []);

  const applyRate = useCallback((rate: number) => {
    const r = Math.max(0.5, Math.min(3, rate));
    setPlaybackRate(r);
    if (engineRef.current === 'mpv') {
      void getDesktopShell()?.mpv.setRate(r).catch(() => {});
    } else if (engineRef.current === 'wasm') {
      avPlayerRef.current?.setPlaybackRate(r);
    } else if (videoRef.current) {
      videoRef.current.playbackRate = r;
    }
  }, []);

  const applyFitMode = useCallback(
    (mode: VideoFitMode) => {
      setFitMode(mode);
      if (engineRef.current === 'mpv') {
        void getDesktopShell()?.mpv.setFitMode(mode).catch(() => {});
      } else if (engineRef.current === 'wasm') {
        avPlayerRef.current?.setRenderMode(mode === 'contain' ? 0 : 1);
      }
      const label = FIT_OPTIONS.find(o => o.value === mode)?.label ?? mode;
      showToast(`画面：${label}`, 1200);
    },
    [showToast],
  );

  const toggleWebFullscreen = useCallback(() => {
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    }
    setIsWebFullscreen(prev => !prev);
    bumpControls();
  }, [bumpControls]);

  const toggleFullscreen = useCallback(() => {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen().catch(() => {});
    } else {
      setIsWebFullscreen(false);
      void el.requestFullscreen().catch(() => {});
    }
  }, []);

  useEffect(() => {
    const onFs = () => setIsFullscreen(Boolean(document.fullscreenElement));
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  useEffect(() => {
    if (!isWebFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isWebFullscreen]);

  // WASM 模式下容器尺寸变化（网页全屏 / 全屏 / 窗口缩放）时同步画布尺寸与填充模式
  useEffect(() => {
    if (engine !== 'wasm') return;
    const host = wasmHostRef.current;
    if (!host || typeof ResizeObserver === 'undefined') return;
    const syncSize = () => {
      const rect = host.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        avPlayerRef.current?.resize(Math.floor(rect.width), Math.floor(rect.height));
      }
    };
    const ro = new ResizeObserver(syncSize);
    ro.observe(host);
    syncSize();
    return () => ro.disconnect();
  }, [engine, isWebFullscreen, isFullscreen]);

  // 统一快捷键（空格、左右步进/长按 2x、[ / ] 倍速、F 全屏、M 静音、P / N 上下集）
  useEffect(() => {
    let rightHoldTimer: number | null = null;
    let rightHolding = false;
    let savedRate = 1;

    const isEditable = (target: EventTarget | null): boolean => {
      if (!(target instanceof HTMLElement)) return false;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditable(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'ArrowUp') {
        e.preventDefault();
        const base = mutedRef.current ? 0 : volumeRef.current;
        const next = applyVolume(base + 0.05);
        showToast(`音量 ${Math.round(next * 100)}%`, 1200);
        bumpControls();
      } else if (e.code === 'ArrowDown') {
        e.preventDefault();
        const base = mutedRef.current ? 0 : volumeRef.current;
        const next = applyVolume(base - 0.05);
        showToast(next === 0 ? '已静音' : `音量 ${Math.round(next * 100)}%`, 1200);
        bumpControls();
      } else if (e.code === 'ArrowLeft') {
        e.preventDefault();
        seekTo(currentTimeRef.current - 5);
        bumpControls();
      } else if (e.code === 'ArrowRight') {
        e.preventDefault();
        if (e.repeat) return;
        rightHoldTimer = window.setTimeout(() => {
          rightHolding = true;
          savedRate = playbackRateRef.current;
          applyRate(2);
          setLongPress2x(true);
        }, 280);
      } else if (e.key === '[') {
        const idx = SPEED_OPTIONS.findIndex(s => s >= playbackRateRef.current);
        applyRate(SPEED_OPTIONS[Math.max(0, (idx < 0 ? 1 : idx) - 1)]);
      } else if (e.key === ']') {
        const idx = SPEED_OPTIONS.findIndex(s => s >= playbackRateRef.current);
        applyRate(SPEED_OPTIONS[Math.min(SPEED_OPTIONS.length - 1, (idx < 0 ? 1 : idx) + 1)]);
      } else if (e.key === 'f' || e.key === 'F') {
        e.preventDefault();
        toggleFullscreen();
      } else if (e.key === 'w' || e.key === 'W') {
        e.preventDefault();
        toggleWebFullscreen();
      } else if (e.key === 'Escape' && isWebFullscreen) {
        e.preventDefault();
        setIsWebFullscreen(false);
      } else if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        toggleMute();
      } else if (e.key === 'p' || e.key === 'P') {
        callbacksRef.current.onPrevEpisode?.();
      } else if (e.key === 'n' || e.key === 'N') {
        callbacksRef.current.onNextEpisode?.();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code !== 'ArrowRight') return;
      if (rightHoldTimer !== null) {
        window.clearTimeout(rightHoldTimer);
        rightHoldTimer = null;
      }
      if (rightHolding) {
        rightHolding = false;
        applyRate(savedRate);
        setLongPress2x(false);
      } else if (!isEditable(e.target)) {
        seekTo(currentTimeRef.current + 5);
        bumpControls();
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      if (rightHoldTimer !== null) window.clearTimeout(rightHoldTimer);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [togglePlay, seekTo, applyVolume, applyRate, toggleFullscreen, toggleWebFullscreen, isWebFullscreen, toggleMute, bumpControls, showToast]);

  const activeCueText = useMemo(() => {
    if (engine !== 'native' || parsedCues.length === 0) return '';
    const hit = parsedCues.find(c => currentTime >= c.start && currentTime <= c.end);
    return hit?.text ?? '';
  }, [engine, parsedCues, currentTime]);

  const progressPct = duration > 0 ? Math.min(100, Math.max(0, (currentTime / duration) * 100)) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, Math.max(0, (bufferedEnd / duration) * 100)) : 0;
  const videoFitClass =
    fitMode === 'cover' ? 'object-cover' : fitMode === 'fill' ? 'object-fill' : 'object-contain';
  const wasmCanvasFitClass =
    fitMode === 'cover'
      ? '[&_canvas]:object-cover'
      : fitMode === 'fill'
        ? '[&_canvas]:object-fill'
        : '[&_canvas]:object-contain';
  const currentFitLabel =
    fitMode === 'contain' ? '画面' : fitMode === 'cover' ? '平铺' : '拉伸';

  return (
    <div
      ref={stageRef}
      onMouseMove={bumpControls}
      onMouseLeave={() => {
        if (!paused) {
          setControlsVisible(false);
          setOpenMenu('none');
        }
      }}
      className={
        isWebFullscreen && !isFullscreen
          ? `fixed inset-0 z-50 h-screen w-screen overflow-hidden ${engine === 'mpv' ? 'bg-transparent' : 'bg-[#07080a]'} select-none`
          : `relative aspect-video w-full overflow-hidden ${engine === 'mpv' ? 'bg-transparent' : 'bg-[#07080a]'} select-none sm:rounded-xl sm:border sm:border-white/8`
      }
    >
      {/* Windows 桌面端 libmpv 透明交互舞台（底层由 Win32 libmpv 窗口零拷贝渲染） */}
      {engine === 'mpv' && (
        <div
          onClick={togglePlay}
          onDoubleClick={toggleFullscreen}
          className="absolute inset-0 cursor-pointer bg-transparent"
        />
      )}

      {/* 原生硬解视图 */}
      <video
        ref={videoRef}
        poster={poster}
        playsInline
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        className={`h-full w-full cursor-pointer ${videoFitClass} ${engine === 'native' ? 'block' : 'hidden'}`}
      />

      {/* 前端 WASM 全能解码视图（WebCodecs GPU 视频 + WASM 音轨） */}
      <div
        ref={wasmHostRef}
        onClick={togglePlay}
        onDoubleClick={toggleFullscreen}
        className={`h-full w-full cursor-pointer [&_canvas]:h-full [&_canvas]:w-full ${wasmCanvasFitClass} ${
          engine === 'wasm' ? 'block' : 'hidden'
        }`}
      />

      {/* 统一前端弹幕层 */}
      <canvas
        ref={danmakuCanvasRef}
        className="pointer-events-none absolute inset-0 z-10 h-full w-full"
      />

      {/* 原生外挂文本字幕层 */}
      {activeCueText && (
        <div className="pointer-events-none absolute inset-x-6 bottom-14 z-10 flex justify-center text-center">
          <span className="whitespace-pre-line rounded bg-black/60 px-3 py-1 text-sm font-normal text-zinc-50 sm:text-base">
            {activeCueText}
          </span>
        </div>
      )}

      {/* 长按 2x 倍速轻提示 */}
      {longPress2x && (
        <div className="pointer-events-none absolute left-1/2 top-4 z-20 -translate-x-1/2 rounded-lg border border-white/12 bg-[#0d0e11]/85 px-3 py-1.5 text-xs font-medium text-amber-200 backdrop-blur-sm tabular-nums">
          2.0x 倍速播放中
        </div>
      )}

      {/* 内核静默切换 / 跳过片头轻提示 */}
      {toastText && (
        <div className="pointer-events-none absolute left-3 top-3 z-20 inline-flex items-center gap-2 rounded-lg border border-white/10 bg-[#0d0e11]/85 px-3 py-1.5 text-xs text-zinc-200 backdrop-blur-sm">
          <span
            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
              engine === 'wasm' ? 'bg-amber-400' : 'bg-emerald-400'
            }`}
          />
          <span>{toastText}</span>
        </div>
      )}

      {/* 缓冲加载指示 */}
      {loading && (
        <div className="pointer-events-none absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-black/25">
          <Loader2 className="h-7 w-7 animate-spin text-amber-400" strokeWidth={1.75} />
          {engine === 'wasm' && (
            <span className="text-xs text-zinc-300">前端兼容解码加载中…</span>
          )}
          {engine === 'mpv' && (
            <span className="text-xs text-zinc-300">libmpv 硬件解码加载中…</span>
          )}
        </div>
      )}

      {/* 暂停时居中的克制播放图标 */}
      {paused && !loading && (
        <button
          type="button"
          onClick={togglePlay}
          aria-label="继续播放"
          className="absolute left-1/2 top-1/2 z-10 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-[#0d0e11]/75 text-white backdrop-blur-xs transition-colors hover:bg-[#0d0e11]/90"
        >
          <Play className="ml-0.5 h-5 w-5 fill-current" strokeWidth={1.5} />
        </button>
      )}

      {/* 顶部标题轻浮层（仅随控制栏显示） */}
      {title && (
        <div
          className={`pointer-events-none absolute inset-x-0 top-0 z-10 bg-gradient-to-b from-black/65 to-transparent px-4 pb-6 pt-3 transition-opacity duration-200 ${
            controlsVisible ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <p className="truncate text-xs font-medium text-zinc-200/90">{title}</p>
        </div>
      )}

      {/* 音轨 / 字幕 / 倍速弹出菜单 */}
      {openMenu === 'audio' && audioTracks.length > 0 && (
        <div
          className="absolute bottom-14 right-3 z-30 w-56 rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 backdrop-blur-md"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[11px] text-zinc-500">音频轨道</div>
          {audioTracks.map(track => (
            <button
              key={track.id}
              type="button"
              onClick={() => {
                setSelectedAudioId(track.id);
                setOpenMenu('none');
                if (engine === 'mpv') {
                  void getDesktopShell()?.mpv.selectAudio(track.id).catch(() => {});
                } else {
                  void avPlayerRef.current?.selectAudio(track.id).catch(() => {});
                }
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                selectedAudioId === track.id
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span className="truncate">{track.label}</span>
              {selectedAudioId === track.id && <span className="text-[11px]">✓</span>}
            </button>
          ))}
        </div>
      )}

      {openMenu === 'sub' && subTracks.length > 0 && (
        <div
          className="absolute bottom-14 right-3 z-30 w-56 rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 backdrop-blur-md"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[11px] text-zinc-500">字幕轨道</div>
          <button
            type="button"
            onClick={() => {
              setSelectedSubId(-1);
              setOpenMenu('none');
              if (engine === 'mpv') {
                void getDesktopShell()?.mpv.selectSub(-1).catch(() => {});
              } else if (engine === 'wasm') {
                avPlayerRef.current?.setSubtitleEnable(false);
              }
            }}
            className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
              selectedSubId < 0
                ? 'bg-amber-400/15 text-amber-200'
                : 'text-zinc-300 hover:bg-white/8 hover:text-white'
            }`}
          >
            <span>关闭字幕</span>
            {selectedSubId < 0 && <span className="text-[11px]">✓</span>}
          </button>
          {subTracks.map(track => (
            <button
              key={track.id}
              type="button"
              onClick={() => {
                setSelectedSubId(track.id);
                setOpenMenu('none');
                if (engine === 'mpv') {
                  void getDesktopShell()?.mpv.selectSub(track.id).catch(() => {});
                } else if (engine === 'wasm') {
                  avPlayerRef.current?.setSubtitleEnable(true);
                  void avPlayerRef.current?.selectSubtitle(track.id).catch(() => {});
                }
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                selectedSubId === track.id
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span className="truncate">{track.label}</span>
              {selectedSubId === track.id && <span className="text-[11px]">✓</span>}
            </button>
          ))}
        </div>
      )}

      {openMenu === 'fit' && (
        <div
          className="absolute bottom-14 right-24 z-30 w-40 rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 backdrop-blur-md"
          onClick={e => e.stopPropagation()}
        >
          <div className="px-2 py-1 text-[11px] text-zinc-500">画面比例</div>
          {FIT_OPTIONS.map(opt => (
            <button
              key={opt.value}
              type="button"
              onClick={() => {
                applyFitMode(opt.value);
                setOpenMenu('none');
              }}
              className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                fitMode === opt.value
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span className="flex flex-col">
                <span className="font-medium">{opt.label}</span>
                <span className="text-[10.5px] text-zinc-500">{opt.desc}</span>
              </span>
              {fitMode === opt.value && <span className="text-[11px]">✓</span>}
            </button>
          ))}
        </div>
      )}

      {openMenu === 'speed' && (
        <div
          className="absolute bottom-14 right-16 z-30 w-28 rounded-xl border border-white/10 bg-[#14161b]/95 p-1.5 backdrop-blur-md"
          onClick={e => e.stopPropagation()}
        >
          {SPEED_OPTIONS.map(r => (
            <button
              key={r}
              type="button"
              onClick={() => {
                applyRate(r);
                setOpenMenu('none');
              }}
              className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-xs tabular-nums transition-colors ${
                playbackRate === r
                  ? 'bg-amber-400/15 text-amber-200'
                  : 'text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              <span>{formatPlaybackRate(r)}</span>
              {playbackRate === r && <span className="text-[11px]">✓</span>}
            </button>
          ))}
        </div>
      )}

      {/* 统一底部 OSD 控制栏（Native 与 WASM 100% 相同） */}
      <div
        onClick={e => e.stopPropagation()}
        className={`absolute inset-x-0 bottom-0 z-20 flex flex-col gap-1.5 bg-gradient-to-t from-black/88 via-black/45 to-transparent px-3.5 pb-2.5 pt-7 transition-opacity duration-200 ${
          controlsVisible || paused ? 'opacity-100' : 'pointer-events-none opacity-0'
        }`}
      >
        {/* 进度条 */}
        <div
          className="group relative flex h-3 cursor-pointer items-center"
          onMouseMove={e => {
            if (duration <= 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            setHoverTime({ ratio, sec: ratio * duration });
          }}
          onMouseLeave={() => setHoverTime(null)}
          onClick={e => {
            if (duration <= 0) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
            seekTo(ratio * duration);
          }}
        >
          {hoverTime && (
            <span
              style={{ left: `${hoverTime.ratio * 100}%` }}
              className="pointer-events-none absolute -top-7 -translate-x-1/2 rounded bg-[#0d0e11]/90 px-1.5 py-0.5 font-mono text-[11px] text-zinc-100 tabular-nums"
            >
              {formatDuration(hoverTime.sec)}
            </span>
          )}
          <div className="relative h-[3px] w-full overflow-hidden rounded-full bg-white/20 transition-[height] group-hover:h-[5px]">
            <div
              className="absolute inset-y-0 left-0 bg-white/25"
              style={{ width: `${bufferedPct}%` }}
            />
            <div
              className="absolute inset-y-0 left-0 bg-[#e5a93c]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <span
            style={{ left: `${progressPct}%` }}
            className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 rounded-full bg-zinc-100 opacity-0 transition-opacity group-hover:opacity-100"
          />
        </div>

        {/* 控件行 */}
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={togglePlay}
              aria-label={paused ? '播放' : '暂停'}
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-100 transition-colors hover:bg-white/10"
            >
              {paused ? (
                <Play className="h-4 w-4 fill-current" strokeWidth={1.5} />
              ) : (
                <Pause className="h-4 w-4 fill-current" strokeWidth={1.5} />
              )}
            </button>

            {onNextEpisode && (
              <button
                type="button"
                onClick={onNextEpisode}
                title="下一集 (N)"
                aria-label="下一集"
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
              >
                <SkipForward className="h-4 w-4" strokeWidth={1.5} />
              </button>
            )}

            <div className="group/vol flex items-center gap-1.5">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={muted ? '取消静音' : '静音'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
              >
                {muted || volume === 0 ? (
                  <VolumeX className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <Volume2 className="h-4 w-4" strokeWidth={1.5} />
                )}
              </button>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={muted ? 0 : volume}
                onChange={e => applyVolume(Number(e.target.value))}
                aria-label="音量"
                className="hidden h-1 w-16 cursor-pointer accent-[#e5a93c] sm:block"
              />
            </div>

            <span className="font-mono text-[11.5px] text-zinc-200 tabular-nums">
              {formatDuration(currentTime)}
              <span className="text-zinc-500"> / {formatDuration(duration)}</span>
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {onLaunchNativePlayer && (
              <button
                type="button"
                onClick={onLaunchNativePlayer}
                title="使用安卓原生 Media3 播放器全屏硬解播放"
                className="inline-flex h-7 items-center gap-1 rounded-md bg-amber-400/15 px-2 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/25"
              >
                <Tv className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>原生播放</span>
              </button>
            )}

            {audioTracks.length > 0 && (
              <button
                type="button"
                onClick={() => setOpenMenu(m => (m === 'audio' ? 'none' : 'audio'))}
                className={`h-7 rounded-md px-2 text-xs font-medium transition-colors ${
                  openMenu === 'audio'
                    ? 'bg-white/12 text-amber-300'
                    : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                音轨
              </button>
            )}

            {subTracks.length > 0 && (
              <button
                type="button"
                onClick={() => setOpenMenu(m => (m === 'sub' ? 'none' : 'sub'))}
                className={`h-7 rounded-md px-2 text-xs font-medium transition-colors ${
                  openMenu === 'sub'
                    ? 'bg-white/12 text-amber-300'
                    : 'text-zinc-200 hover:bg-white/10 hover:text-white'
                }`}
              >
                字幕
              </button>
            )}

            <button
              type="button"
              onClick={() => setOpenMenu(m => (m === 'fit' ? 'none' : 'fit'))}
              title="画面填充模式（适应 / 平铺 / 拉伸）"
              className={`h-7 rounded-md px-2 text-xs font-medium transition-colors ${
                openMenu === 'fit' || fitMode !== 'contain'
                  ? 'text-amber-300 hover:bg-white/10'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {currentFitLabel}
            </button>

            <button
              type="button"
              onClick={() => setOpenMenu(m => (m === 'speed' ? 'none' : 'speed'))}
              className={`h-7 rounded-md px-2 text-xs font-medium tabular-nums transition-colors ${
                openMenu === 'speed' || playbackRate !== 1
                  ? 'text-amber-300 hover:bg-white/10'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              {formatPlaybackRate(playbackRate)}
            </button>

            <button
              type="button"
              onClick={toggleWebFullscreen}
              title={isWebFullscreen ? '退出网页全屏 (W)' : '网页全屏 (W)'}
              aria-label="网页全屏"
              className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
                isWebFullscreen
                  ? 'bg-white/12 text-amber-300'
                  : 'text-zinc-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <Monitor className="h-4 w-4" strokeWidth={1.5} />
            </button>

            <button
              type="button"
              onClick={toggleFullscreen}
              title="全屏 (F)"
              aria-label="全屏"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-200 transition-colors hover:bg-white/10 hover:text-white"
            >
              {isFullscreen ? (
                <Minimize className="h-4 w-4" strokeWidth={1.5} />
              ) : (
                <Maximize className="h-4 w-4" strokeWidth={1.5} />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
