import { accountKey } from './accountSession';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { musicApi } from './musicApi';
import { MusicAudioEngine } from './musicAudioEngine';
import {
  buildMusicStreamCacheKey,
  musicOfflineStore,
  triggerMusicStreamAutoCache,
  type MusicOfflineBucket,
  type ResolvedLocalMusicPlayback,
} from './musicOffline';
import {
  DEFAULT_DSP_CONFIG,
  MUSIC_DSP_PRESETS,
  applyDspPreset,
  computeEffectiveBands,
  computeEffectivePeqFilters,
  computeEffectivePreampDb,
  getDspBadgeLabel,
  isDspProcessingActive,
  readStoredDspConfig,
  sanitizeDspConfig,
  volumeToPerceptualGain,
  writeStoredDspConfig,
} from './musicDspConfig';
import {
  findHeadphoneProfile,
  formatHeadphoneLabel,
  isSpeakerOutputDevice,
  matchBuiltinHeadphoneForDevice,
  normalizeOutputDeviceKey,
  parseAutoEqParametricText,
  readStoredCustomHeadphones,
  readStoredDeviceBindings,
  writeStoredCustomHeadphones,
  writeStoredDeviceBindings,
} from './musicHeadphonePeq';
import {
  getNativeMusicEngine,
  isLocalShellProxyUrl,
  isNativeShell,
  rewriteUrlForNativeShell,
} from './nativeShellBridge';
import type {
  MusicAudioPathKind,
  MusicDeviceBinding,
  MusicDspConfig,
  MusicEqPresetId,
  MusicHeadphoneProfile,
  MusicQuality,
  MusicRepeatMode,
  MusicResolvedAudio,
  MusicTrack,
} from './musicTypes';

export type MusicPlayStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export type MusicRoamingMode = 'off' | 'taste' | 'track';

export type NowPlayingTab = 'lyrics' | 'similar' | 'queue' | 'sources';

export interface MusicOutputDeviceInfo {
  outputDevice?: string;
  sampleRate?: number;
  bitDepth?: number;
}

/** 保持旧导出兼容，同时升级为完整的 9 场景精选预设 */
export const MUSIC_EQ_PRESETS = MUSIC_DSP_PRESETS;

export const MUSIC_SLEEP_OPTIONS = [
  { minutes: 0, label: '定时' },
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '60 分钟' },
  { minutes: -1, label: '放完本首' },
] as const;

interface MusicPlayerContextValue {
  queue: MusicTrack[];
  queueIndex: number;
  queueContext: string;
  currentTrack: MusicTrack | null;
  resolved: MusicResolvedAudio | null;
  status: MusicPlayStatus;
  error: string | null;
  positionSec: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  repeatMode: MusicRepeatMode;
  eqPreset: MusicEqPresetId;
  dspConfig: MusicDspConfig;
  dspActive: boolean;
  dspBadgeLabel: string;
  customHeadphones: MusicHeadphoneProfile[];
  deviceBindings: Record<string, MusicDeviceBinding>;
  autoSwitchNotice: string | null;
  audioPath: MusicAudioPathKind;
  localSourceKind: MusicOfflineBucket | null;
  outputDeviceInfo: MusicOutputDeviceInfo | null;
  soundPanelOpen: boolean;
  nativeEngineAvailable: boolean;
  useNativeEngine: boolean;
  sleepAt: number | null;
  sleepAfterTrack: boolean;
  preferredQuality: MusicQuality;
  favoriteIds: Set<string>;
  nowPlayingOpen: boolean;
  nowPlayingTab: NowPlayingTab;
  roamingMode: MusicRoamingMode;
  roamingLoading: boolean;

  playQueue: (
    tracks: MusicTrack[],
    index?: number,
    contextLabel?: string,
    opts?: { keepRoaming?: boolean },
  ) => void;
  playTrack: (track: MusicTrack, contextLabel?: string) => void;
  startRoaming: (opts?: { seedTrack?: MusicTrack; openOverlay?: boolean }) => Promise<void>;
  stopRoaming: () => void;
  togglePlay: () => void;
  pause: () => void;
  nextTrack: () => void;
  prevTrack: () => void;
  seek: (sec: number) => void;
  setVolume: (v: number) => void;
  toggleMute: () => void;
  cycleRepeatMode: () => void;
  cycleEqPreset: () => void;
  setDspConfig: (next: MusicDspConfig) => void;
  updateDspConfig: (patch: Partial<MusicDspConfig>) => void;
  selectDspPreset: (presetId: Exclude<MusicEqPresetId, 'custom'>) => void;
  selectHeadphoneProfile: (profileId: string) => void;
  importAutoEqProfile: (rawText: string, nameHint?: string) => { ok: boolean; profile?: MusicHeadphoneProfile; error?: string };
  deleteCustomHeadphone: (profileId: string) => void;
  toggleDspEnabled: () => void;
  resetDspEq: () => void;
  openSoundPanel: () => void;
  closeSoundPanel: () => void;
  setUseNativeEngine: (enabled: boolean) => void;
  getSpectrumBins: (target: Uint8Array<ArrayBuffer>) => boolean;
  setSleepMinutes: (minutes: number) => void;
  cycleSleepOption: () => void;
  switchSource: (sourceId: string, directAudio?: MusicResolvedAudio) => Promise<void>;
  setPreferredQuality: (q: MusicQuality) => Promise<void>;
  toggleFavorite: (track: MusicTrack) => Promise<boolean>;
  isFavorite: (trackId: string) => boolean;
  openNowPlaying: (tab?: NowPlayingTab) => void;
  closeNowPlaying: () => void;
  setNowPlayingTab: (tab: NowPlayingTab) => void;
  stopAndClear: () => void;
}

const MusicPlayerContext = createContext<MusicPlayerContextValue | null>(null);

const STORAGE_VOL = 'cinebox:music:vol';
const STORAGE_MUTED = 'cinebox:music:muted';
const STORAGE_REPEAT = 'cinebox:music:repeat';
const STORAGE_NATIVE_ENGINE = 'cinebox:music:nativeEngine';
const STORAGE_SESSION = 'cinebox:music:session:v1';

interface StoredMusicSession {
  queue: MusicTrack[];
  queueIndex: number;
  queueContext: string;
  positionSec: number;
  durationSec: number;
  resolved: MusicResolvedAudio | null;
  savedAt: number;
}

function readStoredSession(): StoredMusicSession | null {
  try {
    const raw = localStorage.getItem(accountKey(STORAGE_SESSION));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredMusicSession>;
    if (!Array.isArray(parsed.queue) || parsed.queue.length === 0) return null;
    const idx = Number(parsed.queueIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= parsed.queue.length) return null;
    return {
      queue: parsed.queue,
      queueIndex: idx,
      queueContext: typeof parsed.queueContext === 'string' ? parsed.queueContext : '播放列表',
      positionSec: Number.isFinite(Number(parsed.positionSec))
        ? Math.max(0, Number(parsed.positionSec))
        : 0,
      durationSec: Number.isFinite(Number(parsed.durationSec))
        ? Math.max(0, Number(parsed.durationSec))
        : 0,
      resolved: parsed.resolved && typeof parsed.resolved === 'object' ? parsed.resolved : null,
      savedAt: Number(parsed.savedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

function writeStoredSession(session: StoredMusicSession | null): void {
  try {
    if (!session || session.queue.length === 0 || session.queueIndex < 0) {
      localStorage.removeItem(accountKey(STORAGE_SESSION));
      return;
    }
    const maxLen = 500;
    let queue = session.queue;
    let queueIndex = session.queueIndex;
    if (queue.length > maxLen) {
      const start = Math.max(
        0,
        Math.min(queueIndex - Math.floor(maxLen / 2), queue.length - maxLen),
      );
      queue = queue.slice(start, start + maxLen);
      queueIndex = queueIndex - start;
    }
    localStorage.setItem(
      accountKey(STORAGE_SESSION),
      JSON.stringify({
        ...session,
        queue,
        queueIndex,
        savedAt: Date.now(),
      }),
    );
  } catch {
    // 忽略配额或隐私模式异常
  }
}

function readStoredNumber(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    const n = Number(raw);
    return Number.isFinite(n) ? n : fallback;
  } catch {
    return fallback;
  }
}

/**
 * 为当前目标引擎和 DSP 状态构造安全、无 CORS 静音隐患的播放地址：
 * - 原生引擎：直传原始上游 URL + 必要 Referer，0 VPS 流量；
 * - 网页纯净直出：原样使用 `playUrl`，0 额外流量；
 * - 网页 DSP 模式：依次优先走（1）原生壳本地 127.0.0.1 零流量 CORS 代理 →（2）自带 CORS 的上游直链 →（3）同源 `/api/music/stream`。
 */
async function resolveStreamTarget(
  audio: MusicResolvedAudio,
  opts: { useNative: boolean; useWebDsp: boolean },
): Promise<{
  url: string;
  headers?: Record<string, string>;
  crossOriginAnonymous: boolean;
  path: MusicAudioPathKind;
}> {
  const rawUrl = audio.url || audio.playUrl;
  if (rawUrl.startsWith('blob:') || isLocalShellProxyUrl(rawUrl)) {
    if (opts.useNative) {
      return {
        url: rawUrl,
        crossOriginAnonymous: false,
        path: 'native_engine',
      };
    }
    if (!opts.useWebDsp) {
      return {
        url: rawUrl,
        crossOriginAnonymous: false,
        path: 'bypass',
      };
    }
    return {
      url: rawUrl,
      crossOriginAnonymous: isLocalShellProxyUrl(rawUrl),
      path: 'web_dsp_local_offline',
    };
  }
  const isBili =
    audio.resolvedPlatform === 'bili' || /bilivideo|bilibili|akamaized/i.test(rawUrl);
  const upstreamHeaders = isBili ? { Referer: 'https://www.bilibili.com/' } : undefined;

  if (opts.useNative) {
    return {
      url: rawUrl,
      headers: upstreamHeaders,
      crossOriginAnonymous: false,
      path: 'native_engine',
    };
  }

  if (!opts.useWebDsp) {
    return {
      url: audio.playUrl,
      crossOriginAnonymous: audio.needsProxy,
      path: 'bypass',
    };
  }

  // Web Audio DSP 激活，必须保证同源或 ACAO: *，绝不让 MediaElementSource 静音
  if (isNativeShell() && /^https?:\/\//i.test(rawUrl)) {
    try {
      const localUrl = await rewriteUrlForNativeShell(rawUrl, upstreamHeaders);
      if (isLocalShellProxyUrl(localUrl)) {
        return {
          url: localUrl,
          crossOriginAnonymous: true,
          path: 'web_dsp_local_proxy',
        };
      }
    } catch {
      // 本地代理不可用时优雅回落
    }
  }

  if (audio.needsProxy) {
    return {
      url: audio.playUrl,
      crossOriginAnonymous: true,
      path: 'web_dsp_server_proxy',
    };
  }

  if (audio.corsOk && rawUrl.startsWith('https://')) {
    return {
      url: rawUrl,
      crossOriginAnonymous: true,
      path: 'web_dsp_direct',
    };
  }

  const params = new URLSearchParams({ url: rawUrl });
  if (upstreamHeaders?.Referer) params.set('ref', upstreamHeaders.Referer);
  return {
    url: `/api/music/stream?${params.toString()}`,
    crossOriginAnonymous: true,
    path: 'web_dsp_server_proxy',
  };
}

export function MusicPlayerProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const initialSessionRef = useRef<StoredMusicSession | null | undefined>(undefined);
  if (initialSessionRef.current === undefined) {
    initialSessionRef.current = readStoredSession();
  }
  const initSession = initialSessionRef.current;

  const [queue, setQueue] = useState<MusicTrack[]>(() => initSession?.queue ?? []);
  const [queueIndex, setQueueIndex] = useState(() => initSession?.queueIndex ?? -1);
  const [queueContext, setQueueContext] = useState(() => initSession?.queueContext ?? '播放列表');
  const [resolved, setResolved] = useState<MusicResolvedAudio | null>(
    () => initSession?.resolved ?? null,
  );
  const [status, setStatus] = useState<MusicPlayStatus>(() => (initSession ? 'paused' : 'idle'));
  const [error, setError] = useState<string | null>(null);
  const [positionSec, setPositionSec] = useState(() => initSession?.positionSec ?? 0);
  const [durationSec, setDurationSec] = useState(
    () => initSession?.durationSec || initSession?.queue[initSession.queueIndex]?.durationSec || 0,
  );
  const [volume, setVolumeState] = useState(() =>
    Math.max(0, Math.min(1, readStoredNumber(STORAGE_VOL, 0.85))),
  );
  const [muted, setMutedState] = useState(() => {
    try {
      return localStorage.getItem(STORAGE_MUTED) === '1';
    } catch {
      return false;
    }
  });
  const [repeatMode, setRepeatMode] = useState<MusicRepeatMode>(() => {
    try {
      const v = localStorage.getItem(STORAGE_REPEAT);
      return v === 'one' || v === 'shuffle' ? v : 'all';
    } catch {
      return 'all';
    }
  });
  const [dspConfig, setDspConfigState] = useState<MusicDspConfig>(() => readStoredDspConfig());
  const [customHeadphones, setCustomHeadphones] = useState<MusicHeadphoneProfile[]>(() =>
    readStoredCustomHeadphones(),
  );
  const [deviceBindings, setDeviceBindings] = useState<Record<string, MusicDeviceBinding>>(() =>
    readStoredDeviceBindings(),
  );
  const [autoSwitchNotice, setAutoSwitchNotice] = useState<string | null>(null);
  const [audioPath, setAudioPath] = useState<MusicAudioPathKind>('bypass');
  const [localSourceKind, setLocalSourceKind] = useState<MusicOfflineBucket | null>(null);
  const [outputDeviceInfo, setOutputDeviceInfo] = useState<MusicOutputDeviceInfo | null>(null);
  const [soundPanelOpen, setSoundPanelOpen] = useState(false);

  const [nativeEngineAvailable, setNativeEngineAvailable] = useState(() =>
    Boolean(getNativeMusicEngine()),
  );
  const [useNativeEngineState, setUseNativeEngineState] = useState(() => {
    try {
      const saved = localStorage.getItem(STORAGE_NATIVE_ENGINE);
      if (saved === '0') return false;
      if (saved === '1') return true;
    } catch {
      // ignore
    }
    return true;
  });

  const [sleepAt, setSleepAt] = useState<number | null>(null);
  const [sleepAfterTrack, setSleepAfterTrack] = useState(false);
  const [preferredQuality, setPreferredQualityState] = useState<MusicQuality>('flac');
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingTab, setNowPlayingTab] = useState<NowPlayingTab>('lyrics');
  const [roamingMode, setRoamingMode] = useState<MusicRoamingMode>('off');
  const [roamingLoading, setRoamingLoading] = useState(false);

  const dspActive = useMemo(
    () => isDspProcessingActive(dspConfig, customHeadphones),
    [customHeadphones, dspConfig],
  );
  const dspBadgeLabel = useMemo(
    () => getDspBadgeLabel(dspConfig, customHeadphones),
    [customHeadphones, dspConfig],
  );
  const effectiveNativeEngine = nativeEngineAvailable && useNativeEngineState;

  const engineRef = useRef<MusicAudioEngine | null>(null);
  const activeObjectUrlRef = useRef<string | null>(null);
  const nativeActiveRef = useRef(false);

  const revokeActiveObjectUrl = useCallback(() => {
    if (activeObjectUrlRef.current) {
      try {
        URL.revokeObjectURL(activeObjectUrlRef.current);
      } catch {
        // ignore
      }
      activeObjectUrlRef.current = null;
    }
  }, []);

  useEffect(() => revokeActiveObjectUrl, [revokeActiveObjectUrl]);
  const playTokenRef = useRef(0);
  const hotSwitchTokenRef = useRef(0);
  const resolveAbortRef = useRef<AbortController | null>(null);
  const prefetchRef = useRef<{ trackId: string; audio: MusicResolvedAudio } | null>(null);
  const nextShuffleIdxRef = useRef<number | null>(null);
  const prefetchTimerRef = useRef<number | null>(null);
  const roamingModeRef = useRef<MusicRoamingMode>('off');
  const roamingSeedRef = useRef<MusicTrack | null>(null);
  const roamingFetchingRef = useRef(false);

  const queueRef = useRef(queue);
  const queueIndexRef = useRef(queueIndex);
  const queueContextRef = useRef(queueContext);
  const resolvedRef = useRef(resolved);
  const statusRef = useRef(status);
  const positionSecRef = useRef(positionSec);
  const durationSecRef = useRef(durationSec);
  const lastSessionSaveRef = useRef(0);
  const repeatModeRef = useRef(repeatMode);
  const sleepAfterRef = useRef(sleepAfterTrack);
  const preferredQualityRef = useRef(preferredQuality);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);
  const dspConfigRef = useRef(dspConfig);
  const customHeadphonesRef = useRef(customHeadphones);
  const deviceBindingsRef = useRef(deviceBindings);
  const outputDeviceInfoRef = useRef(outputDeviceInfo);
  const lastHandledDeviceKeyRef = useRef<string>('');
  const suppressBindingSaveRef = useRef(false);
  const dspActiveRef = useRef(dspActive);
  const effectiveNativeRef = useRef(effectiveNativeEngine);

  queueRef.current = queue;
  queueIndexRef.current = queueIndex;
  queueContextRef.current = queueContext;
  resolvedRef.current = resolved;
  statusRef.current = status;
  positionSecRef.current = positionSec;
  durationSecRef.current = durationSec;
  repeatModeRef.current = repeatMode;
  sleepAfterRef.current = sleepAfterTrack;
  roamingModeRef.current = roamingMode;
  preferredQualityRef.current = preferredQuality;
  volumeRef.current = volume;
  mutedRef.current = muted;
  dspConfigRef.current = dspConfig;
  customHeadphonesRef.current = customHeadphones;
  deviceBindingsRef.current = deviceBindings;
  outputDeviceInfoRef.current = outputDeviceInfo;
  dspActiveRef.current = dspActive;
  effectiveNativeRef.current = effectiveNativeEngine;

  const persistCurrentSession = useCallback((force = false) => {
    const now = Date.now();
    if (!force && now - lastSessionSaveRef.current < 2000) return;
    lastSessionSaveRef.current = now;
    if (queueRef.current.length === 0 || queueIndexRef.current < 0) {
      writeStoredSession(null);
      return;
    }
    writeStoredSession({
      queue: queueRef.current,
      queueIndex: queueIndexRef.current,
      queueContext: queueContextRef.current,
      positionSec: positionSecRef.current,
      durationSec: durationSecRef.current,
      resolved: resolvedRef.current?.url?.startsWith('blob:') ? null : resolvedRef.current,
      savedAt: now,
    });
  }, []);

  const currentTrack = useMemo(
    () => (queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null),
    [queue, queueIndex],
  );

  // 检测延迟注入的原生音乐桥接（部分 WebView 会在首帧后完成桥接挂载）
  useEffect(() => {
    if (nativeEngineAvailable) return;
    const check = () => {
      if (getNativeMusicEngine()) setNativeEngineAvailable(true);
    };
    const t1 = window.setTimeout(check, 250);
    const t2 = window.setTimeout(check, 1200);
    return () => {
      window.clearTimeout(t1);
      window.clearTimeout(t2);
    };
  }, [nativeEngineAvailable]);

  // 初始化同步喜欢 ID 列表与偏好音质
  useEffect(() => {
    let active = true;
    musicApi
      .getLibrary()
      .then(lib => {
        if (!active) return;
        setFavoriteIds(new Set(lib.favorites.map(t => t.id)));
        setPreferredQualityState(lib.preferredQuality);
      })
      .catch(() => {
        // 未登录或首次加载忽略
      });
    return () => {
      active = false;
    };
  }, []);

  const getOrCreateEngine = useCallback((): MusicAudioEngine => {
    if (engineRef.current) return engineRef.current;
    const eng = new MusicAudioEngine({
      onTimeUpdate: () => {},
      onPlaying: () => {},
      onPause: () => {},
      onEnded: () => {},
      onError: () => {},
    });
    eng.setVolume(volumeRef.current, mutedRef.current);
    eng.applyDspConfig(dspConfigRef.current, customHeadphonesRef.current);
    engineRef.current = eng;
    return eng;
  }, []);

  const scheduleNextPrefetch = useCallback((idx: number, list: MusicTrack[]) => {
    if (prefetchTimerRef.current) {
      window.clearTimeout(prefetchTimerRef.current);
      prefetchTimerRef.current = null;
    }
    if (list.length <= 1 || repeatModeRef.current === 'one') {
      nextShuffleIdxRef.current = null;
      return;
    }
    let nextIdx: number;
    if (repeatModeRef.current === 'shuffle') {
      nextIdx = idx;
      while (nextIdx === idx) {
        nextIdx = Math.floor(Math.random() * list.length);
      }
      nextShuffleIdxRef.current = nextIdx;
    } else {
      nextShuffleIdxRef.current = null;
      nextIdx = (idx + 1) % list.length;
    }
    const nextTrack = list[nextIdx];
    if (!nextTrack || prefetchRef.current?.trackId === nextTrack.id) return;
    prefetchTimerRef.current = window.setTimeout(() => {
      musicApi
        .resolveAudio(nextTrack, { quality: preferredQualityRef.current })
        .then(audio => {
          prefetchRef.current = { trackId: nextTrack.id, audio };
        })
        .catch(() => {
          // 预解析失败静默忽略
        });
    }, 1500);
  }, []);

  const startIndex = useCallback(
    async (
      idx: number,
      opts?: {
        sourceId?: string;
        seekSec?: number;
        directAudio?: MusicResolvedAudio;
        bypassCache?: boolean;
        listOverride?: MusicTrack[];
        autoplay?: boolean;
        crossfadeSec?: number;
        forceWebEngine?: boolean;
      },
    ) => {
      const list = opts?.listOverride ?? queueRef.current;
      if (idx < 0 || idx >= list.length) return;
      const track = list[idx];
      const token = ++playTokenRef.current;
      const shouldAutoplay = opts?.autoplay !== false;

      resolveAbortRef.current?.abort();
      const abortCtrl = new AbortController();
      resolveAbortRef.current = abortCtrl;

      setQueueIndex(idx);
      setStatus('loading');
      setError(null);
      setPositionSec(opts?.seekSec ?? 0);
      setDurationSec(track.durationSec || 0);

      const engine = getOrCreateEngine();
      const nativeMusic = !opts?.forceWebEngine && effectiveNativeRef.current
        ? getNativeMusicEngine()
        : null;

      // 无交叉淡化时先暂停旧轨
      if (!opts?.crossfadeSec) {
        if (nativeActiveRef.current) {
          try {
            void getNativeMusicEngine()?.pause();
          } catch {
            // ignore
          }
        }
        engine.pause();
      }

      try {
        let localHit: ResolvedLocalMusicPlayback | null = null;
        if (!opts?.directAudio && !opts?.sourceId && !opts?.bypassCache) {
          localHit = await musicOfflineStore.resolveLocalPlayback(track.id).catch(() => null);
          if (token !== playTokenRef.current) {
            if (localHit?.isObjectUrl) URL.revokeObjectURL(localHit.url);
            return;
          }
        }

        let resolvedAudio: MusicResolvedAudio;
        if (localHit) {
          const entry = localHit.entry;
          if (entry.lyrics?.lines?.length) {
            queryClient.setQueryData(['music', 'lyrics', track.id], entry.lyrics);
          }
          resolvedAudio = {
            url: localHit.url,
            playUrl: localHit.url,
            needsProxy: false,
            corsOk: true,
            sourceId: entry.sourceId || 'local',
            sourceName: localHit.source === 'offline' ? '本机离线库' : '本机缓存',
            resolvedPlatform: track.platform,
            requestedQuality: entry.quality,
            actualQuality: entry.actualQuality || 'LOCAL',
            format: entry.mimeType?.includes('flac')
              ? 'FLAC'
              : entry.mimeType?.includes('mp4')
                ? 'M4A'
                : 'MP3',
            sizeBytes: entry.bytes,
            latencyMs: 0,
            spec: entry.spec,
          };
          setLocalSourceKind(localHit.source);
        } else {
          setLocalSourceKind(null);
          if (opts?.directAudio) {
            resolvedAudio = opts.directAudio;
          } else if (
            !opts?.sourceId &&
            !opts?.bypassCache &&
            prefetchRef.current?.trackId === track.id
          ) {
            resolvedAudio = prefetchRef.current.audio;
            prefetchRef.current = null;
          } else {
            resolvedAudio = await musicApi.resolveAudio(track, {
              sourceId: opts?.sourceId,
              quality: preferredQualityRef.current,
              bypassCache: opts?.bypassCache,
              signal: abortCtrl.signal,
            });
          }
        }
        if (token !== playTokenRef.current) {
          if (localHit?.isObjectUrl) URL.revokeObjectURL(localHit.url);
          return;
        }

        setResolved(resolvedAudio);
        resolvedRef.current = resolvedAudio;

        const wantWebDsp = dspActiveRef.current;
        // 浏览器 IndexedDB Blob (blob: URL) 仅 WebView 内可读，此时平滑切由 Web Audio 引擎播（保留完整 DSP）
        const canUseNative = Boolean(nativeMusic && (!localHit || localHit.isNativeLocal));
        const target = localHit
          ? {
              url: localHit.url,
              headers: undefined,
              crossOriginAnonymous: false,
              path: (canUseNative
                ? 'native_engine'
                : wantWebDsp
                  ? 'web_dsp_local_offline'
                  : 'bypass') as MusicAudioPathKind,
            }
          : await resolveStreamTarget(resolvedAudio, {
              useNative: canUseNative,
              useWebDsp: wantWebDsp,
            });
        if (token !== playTokenRef.current) {
          if (localHit?.isObjectUrl) URL.revokeObjectURL(localHit.url);
          return;
        }

        revokeActiveObjectUrl();
        if (localHit?.isObjectUrl) {
          activeObjectUrlRef.current = localHit.url;
        }

        if (canUseNative && nativeMusic) {
          engine.stopAndClear();
          nativeActiveRef.current = true;
          setAudioPath('native_engine');
          const curDsp = dspConfigRef.current;
          const effBands = computeEffectiveBands(curDsp);
          const peqFilters = computeEffectivePeqFilters(curDsp, customHeadphonesRef.current);
          const effPreamp = computeEffectivePreampDb(curDsp, effBands, peqFilters);
          await Promise.resolve(
            nativeMusic.load({
              url: target.url,
              headers: target.headers,
              cacheKey: localHit
                ? undefined
                : buildMusicStreamCacheKey(track.id, preferredQualityRef.current),
              title: track.title,
              artist: track.artist,
              album: track.album || queueContextRef.current,
              cover: track.cover,
              durationSec: track.durationSec || 0,
              seekSec: opts?.seekSec && opts.seekSec > 0 ? opts.seekSec : 0,
              autoplay: shouldAutoplay,
              volume: volumeToPerceptualGain(volumeRef.current),
              muted: mutedRef.current,
              dsp: curDsp,
              effectiveBands: effBands,
              peqFilters,
              effectivePreampDb: effPreamp,
            }),
          );
          if (token !== playTokenRef.current) return;
          setStatus(shouldAutoplay ? 'playing' : 'paused');
        } else {
          if (nativeActiveRef.current) {
            nativeActiveRef.current = false;
            try {
              void getNativeMusicEngine()?.stop();
            } catch {
              // ignore
            }
          }
          engine.applyDspConfig(dspConfigRef.current, customHeadphonesRef.current);
          engine.setVolume(volumeRef.current, mutedRef.current);

          try {
            await engine.loadAndPlay({
              url: target.url,
              useDsp: wantWebDsp,
              crossOriginAnonymous: target.crossOriginAnonymous,
              seekSec: opts?.seekSec,
              autoplay: shouldAutoplay,
              crossfadeSec: opts?.crossfadeSec,
            });
            setAudioPath(target.path);
          } catch (playErr) {
            if (token !== playTokenRef.current) return;
            // 若 Web DSP 直连/代理播放异常，自动降级一次纯净直出，确保音乐不中断
            if (wantWebDsp && target.url !== resolvedAudio.playUrl) {
              await engine.loadAndPlay({
                url: resolvedAudio.playUrl,
                useDsp: false,
                crossOriginAnonymous: resolvedAudio.needsProxy,
                seekSec: opts?.seekSec,
                autoplay: shouldAutoplay,
                crossfadeSec: 0,
              });
              setAudioPath('bypass');
            } else {
              throw playErr;
            }
          }

          if (token !== playTokenRef.current) return;
          const sr = engine.getContextSampleRate();
          setOutputDeviceInfo(sr ? { sampleRate: sr } : null);
          setStatus(shouldAutoplay ? 'playing' : 'paused');
        }

        // 在线起播后静默触发「边听边存」，后续重听 / 断网 0 流量秒开
        if (!localHit) {
          triggerMusicStreamAutoCache(track, preferredQualityRef.current, resolvedAudio);
        }

        scheduleNextPrefetch(idx, list);

        // 私人漫游模式下，当队列剩余 <= 2 首时自动静默续播下一批推荐曲目
        if (
          roamingModeRef.current !== 'off' &&
          !roamingFetchingRef.current &&
          list.length - 1 - idx <= 2
        ) {
          roamingFetchingRef.current = true;
          const activeMode = roamingModeRef.current;
          const excludeIds = list.slice(-60).map(t => t.id);
          const seedForNext =
            activeMode === 'track' ? (roamingSeedRef.current ?? track) : track;
          void musicApi
            .getRoamBatch({
              mode: activeMode === 'track' ? 'track' : 'taste',
              seedTrack: seedForNext,
              excludeIds,
              limit: 10,
            })
            .then(batch => {
              if (roamingModeRef.current === 'off') return;
              const existingIds = new Set(queueRef.current.map(t => t.id));
              const fresh = batch.tracks.filter(t => !existingIds.has(t.id));
              if (fresh.length === 0) return;
              const merged = [...queueRef.current, ...fresh];
              queueRef.current = merged;
              setQueue(merged);
            })
            .catch(() => {
              // 静默忽略续播网络异常
            })
            .finally(() => {
              roamingFetchingRef.current = false;
            });
        }

        void musicApi
          .recordRecent(track)
          .then(() => {
            void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
          })
          .catch(() => {});
      } catch (err) {
        if (token !== playTokenRef.current) return;
        const msg = err instanceof Error ? err.message : '音频加载失败';
        setStatus('error');
        setError(msg);
      }
    },
    [getOrCreateEngine, queryClient, revokeActiveObjectUrl, scheduleNextPrefetch],
  );

  const computeNextIndex = useCallback(
    (delta: 1 | -1): number => {
      const list = queueRef.current;
      if (list.length === 0) return -1;
      const mode = repeatModeRef.current;
      if (mode === 'shuffle' && list.length > 1) {
        const planned = nextShuffleIdxRef.current;
        if (
          delta === 1 &&
          planned !== null &&
          planned >= 0 &&
          planned < list.length &&
          planned !== queueIndexRef.current
        ) {
          nextShuffleIdxRef.current = null;
          return planned;
        }
        let nextIdx = queueIndexRef.current;
        while (nextIdx === queueIndexRef.current) {
          nextIdx = Math.floor(Math.random() * list.length);
        }
        return nextIdx;
      }
      return (queueIndexRef.current + delta + list.length) % list.length;
    },
    [],
  );

  const stepTrack = useCallback(
    (delta: 1 | -1, isAutoEnd = false, crossfadeSec = 0) => {
      const list = queueRef.current;
      if (list.length === 0) return;
      if (isAutoEnd && sleepAfterRef.current) {
        setSleepAfterTrack(false);
        setStatus('paused');
        return;
      }
      const mode = repeatModeRef.current;
      if (isAutoEnd && mode === 'one') {
        void startIndex(queueIndexRef.current, { seekSec: 0 });
        return;
      }
      const nextIdx = computeNextIndex(delta);
      if (nextIdx >= 0) {
        void startIndex(nextIdx, crossfadeSec > 0 ? { crossfadeSec } : undefined);
      }
    },
    [computeNextIndex, startIndex],
  );

  // 绑定 Web Audio 引擎生命周期事件
  useEffect(() => {
    const engine = getOrCreateEngine();
    engine.updateCallbacks({
      onTimeUpdate: (cur, dur) => {
        if (nativeActiveRef.current) return;
        setPositionSec(cur);
        positionSecRef.current = cur;
        if (dur > 0) {
          setDurationSec(dur);
          durationSecRef.current = dur;
        }
        persistCurrentSession(false);
      },
      onPlaying: () => {
        if (nativeActiveRef.current) return;
        setStatus('playing');
      },
      onPause: () => {
        if (nativeActiveRef.current) return;
        persistCurrentSession(true);
        setStatus(prev =>
          prev === 'idle' || prev === 'error' || prev === 'loading' ? prev : 'paused',
        );
      },
      onEnded: () => {
        if (nativeActiveRef.current) return;
        stepTrack(1, true);
      },
      onError: () => {
        if (nativeActiveRef.current) return;
        const track = queueRef.current[queueIndexRef.current];
        if (!track) return;
        setStatus('error');
        setError('音频流播放中断，可点击右侧切换其他音源');
      },
      onCrossfadeTrigger: remainingSec => {
        if (nativeActiveRef.current) return;
        const list = queueRef.current;
        if (list.length <= 1 || repeatModeRef.current === 'one' || sleepAfterRef.current) return;
        const cfSec = Math.min(remainingSec, dspConfigRef.current.crossfadeSec);
        if (cfSec > 0.2) {
          stepTrack(1, false, cfSec);
        }
      },
    });
  }, [getOrCreateEngine, persistCurrentSession, stepTrack]);

  const applyAutoSwitchForOutputDevice = useCallback((deviceName?: string) => {
    const key = normalizeOutputDeviceKey(deviceName);
    if (!key || key === lastHandledDeviceKeyRef.current) return;
    lastHandledDeviceKeyRef.current = key;

    const cur = dspConfigRef.current;
    if (!cur.autoSwitchByOutputDevice) return;

    const saved = deviceBindingsRef.current[key];
    if (saved) {
      suppressBindingSaveRef.current = true;
      setDspConfigState(prev =>
        sanitizeDspConfig({
          ...prev,
          headphoneProfileId: saved.headphoneProfileId,
          headphoneIntensity: saved.headphoneIntensity,
          crossfeed: saved.crossfeed,
          deviceProfileId: saved.deviceProfileId,
          enabled: saved.enabled,
        }),
      );
      const hp = findHeadphoneProfile(saved.headphoneProfileId, customHeadphonesRef.current);
      setAutoSwitchNotice(
        hp
          ? `检测到「${deviceName}」，已自动切回 ${formatHeadphoneLabel(hp)}`
          : `检测到「${deviceName}」，已自动切回专属配置`,
      );
      return;
    }

    if (isSpeakerOutputDevice(deviceName)) {
      if (cur.headphoneProfileId !== 'none' || cur.crossfeed > 0) {
        suppressBindingSaveRef.current = true;
        setDspConfigState(prev => {
          const next = sanitizeDspConfig({
            ...prev,
            headphoneProfileId: 'none',
            crossfeed: 0,
          });
          // 若没有任何其它效果，自动恢复纯净直出
          if (!isDspProcessingActive({ ...next, enabled: true }, customHeadphonesRef.current)) {
            return { ...next, enabled: false };
          }
          return next;
        });
        setAutoSwitchNotice(`切回外放「${deviceName}」，已自动关闭耳机校准`);
      }
      return;
    }

    const autoMatched = matchBuiltinHeadphoneForDevice(deviceName);
    if (autoMatched) {
      suppressBindingSaveRef.current = true;
      setDspConfigState(prev =>
        sanitizeDspConfig({
          ...prev,
          enabled: true,
          headphoneProfileId: autoMatched.id,
          headphoneIntensity: 1,
          deviceProfileId: 'none',
          crossfeed:
            prev.crossfeed > 0 ? prev.crossfeed : (autoMatched.recommendedCrossfeed ?? 0.15),
        }),
      );
      setAutoSwitchNotice(`识别到「${deviceName}」，已自动匹配 ${formatHeadphoneLabel(autoMatched)}`);
    }
  }, []);

  // 绑定原生音乐引擎事件（方案 D：iOS / Android 壳）
  useEffect(() => {
    const nativeMusic = getNativeMusicEngine();
    if (!nativeMusic) return;
    return nativeMusic.onEvent(ev => {
      if (!nativeActiveRef.current && ev.type !== 'route') return;
      if (ev.type === 'time') {
        if (typeof ev.positionSec === 'number' && Number.isFinite(ev.positionSec)) {
          setPositionSec(ev.positionSec);
          positionSecRef.current = ev.positionSec;
        }
        if (typeof ev.durationSec === 'number' && Number.isFinite(ev.durationSec) && ev.durationSec > 0) {
          setDurationSec(ev.durationSec);
          durationSecRef.current = ev.durationSec;
        }
        persistCurrentSession(false);
      } else if (ev.type === 'state') {
        if (ev.status === 'playing') setStatus('playing');
        else if (ev.status === 'paused') {
          persistCurrentSession(true);
          setStatus(prev => (prev === 'idle' || prev === 'error' ? prev : 'paused'));
        } else if (ev.status === 'loading') {
          setStatus('loading');
        }
        if (ev.outputDevice || ev.sampleRate || ev.bitDepth) {
          setOutputDeviceInfo(prev => ({
            outputDevice: ev.outputDevice ?? prev?.outputDevice,
            sampleRate: ev.sampleRate ?? prev?.sampleRate,
            bitDepth: ev.bitDepth ?? prev?.bitDepth,
          }));
          if (ev.outputDevice) applyAutoSwitchForOutputDevice(ev.outputDevice);
        }
      } else if (ev.type === 'route') {
        setOutputDeviceInfo(prev => ({
          outputDevice: ev.outputDevice ?? prev?.outputDevice,
          sampleRate: ev.sampleRate ?? prev?.sampleRate,
          bitDepth: ev.bitDepth ?? prev?.bitDepth,
        }));
        if (ev.outputDevice) applyAutoSwitchForOutputDevice(ev.outputDevice);
      } else if (ev.type === 'ended') {
        stepTrack(1, true);
      } else if (ev.type === 'error') {
        // 原生解码报错时自动降级到 Web 引擎重试一次
        if (queueIndexRef.current >= 0) {
          nativeActiveRef.current = false;
          void startIndex(queueIndexRef.current, {
            seekSec: positionSecRef.current,
            directAudio: resolvedRef.current ?? undefined,
            forceWebEngine: true,
          });
        } else {
          setStatus('error');
          setError(ev.message || '原生音频播放失败');
        }
      } else if (ev.type === 'remote') {
        if (ev.action === 'next') stepTrack(1);
        else if (ev.action === 'prev') stepTrack(-1);
        else if (ev.action === 'play') void nativeMusic.play();
        else if (ev.action === 'pause') void nativeMusic.pause();
        else if (ev.action === 'seek' && typeof ev.seekSec === 'number') {
          void nativeMusic.seek(ev.seekSec);
          setPositionSec(ev.seekSec);
          positionSecRef.current = ev.seekSec;
        }
      }
    });
  }, [applyAutoSwitchForOutputDevice, nativeEngineAvailable, persistCurrentSession, startIndex, stepTrack]);

  // 实时同步 DSP 参数到 Web Audio / 原生引擎，并在手动调整时记住当前输出设备绑定
  useEffect(() => {
    writeStoredDspConfig(dspConfig);

    // 若当前已知输出设备且并非自动切回触发，则记住该设备的耳机校准与音效偏好
    if (suppressBindingSaveRef.current) {
      suppressBindingSaveRef.current = false;
    } else if (dspConfig.autoSwitchByOutputDevice && outputDeviceInfoRef.current?.outputDevice) {
      const label = outputDeviceInfoRef.current.outputDevice;
      const key = normalizeOutputDeviceKey(label);
      if (key) {
        setDeviceBindings(prev => {
          const curBind = prev[key];
          if (
            curBind &&
            curBind.headphoneProfileId === dspConfig.headphoneProfileId &&
            curBind.headphoneIntensity === dspConfig.headphoneIntensity &&
            curBind.crossfeed === dspConfig.crossfeed &&
            curBind.deviceProfileId === dspConfig.deviceProfileId &&
            curBind.enabled === dspConfig.enabled
          ) {
            return prev;
          }
          const next = {
            ...prev,
            [key]: {
              deviceKey: key,
              deviceLabel: label,
              headphoneProfileId: dspConfig.headphoneProfileId,
              headphoneIntensity: dspConfig.headphoneIntensity,
              crossfeed: dspConfig.crossfeed,
              deviceProfileId: dspConfig.deviceProfileId,
              enabled: dspConfig.enabled,
              updatedAt: Date.now(),
            },
          };
          writeStoredDeviceBindings(next);
          return next;
        });
      }
    }

    const effBands = computeEffectiveBands(dspConfig);
    const peqFilters = computeEffectivePeqFilters(dspConfig, customHeadphones);
    const effPreamp = computeEffectivePreampDb(dspConfig, effBands, peqFilters);

    if (nativeActiveRef.current) {
      const nativeMusic = getNativeMusicEngine();
      if (nativeMusic) {
        void nativeMusic.setDsp({
          dsp: dspConfig,
          effectiveBands: effBands,
          peqFilters,
          effectivePreampDb: effPreamp,
        });
      }
      return;
    }

    const engine = engineRef.current;
    if (!engine) return;
    engine.applyDspConfig(dspConfig, customHeadphones);

    const currentlyDsp = engine.getActiveMode() === 'dsp';
    if (currentlyDsp === dspActive) return;

    const curResolved = resolvedRef.current;
    if (!curResolved || !engine.hasSource()) return;

    const swToken = ++hotSwitchTokenRef.current;
    const curPos = engine.getCurrentTime();
    const wasPlaying = !engine.isPaused();

    void (async () => {
      const target = await resolveStreamTarget(curResolved, {
        useNative: false,
        useWebDsp: dspActive,
      });
      if (swToken !== hotSwitchTokenRef.current) return;
      try {
        await engine.loadAndPlay({
          url: target.url,
          useDsp: dspActive,
          crossOriginAnonymous: target.crossOriginAnonymous,
          seekSec: curPos,
          autoplay: wasPlaying,
          crossfadeSec: 0,
        });
        if (swToken !== hotSwitchTokenRef.current) return;
        setAudioPath(target.path);
        const sr = engine.getContextSampleRate();
        setOutputDeviceInfo(sr ? { sampleRate: sr } : null);
      } catch {
        // 若热切 DSP 通道失败，自动恢复直出避免中断播放
        if (swToken !== hotSwitchTokenRef.current) return;
        await engine
          .loadAndPlay({
            url: curResolved.playUrl,
            useDsp: false,
            crossOriginAnonymous: curResolved.needsProxy,
            seekSec: curPos,
            autoplay: wasPlaying,
            crossfadeSec: 0,
          })
          .catch(() => {});
        setAudioPath('bypass');
      }
    })();
  }, [customHeadphones, dspActive, dspConfig]);

  // 切歌、换队列、切音源或页面刷新/关闭时持久化当前播放状态
  useEffect(() => {
    persistCurrentSession(true);
  }, [persistCurrentSession, queue, queueIndex, queueContext, resolved]);

  useEffect(() => {
    const flush = () => persistCurrentSession(true);
    const onVis = () => {
      if (document.visibilityState === 'hidden') persistCurrentSession(true);
    };
    window.addEventListener('pagehide', flush);
    window.addEventListener('beforeunload', flush);
    document.addEventListener('visibilitychange', onVis);
    return () => {
      window.removeEventListener('pagehide', flush);
      window.removeEventListener('beforeunload', flush);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [persistCurrentSession]);

  const pauseCurrentPlayback = useCallback(() => {
    if (nativeActiveRef.current) {
      void getNativeMusicEngine()?.pause();
    }
    engineRef.current?.pause();
  }, []);

  // 进入影视/直播播放路由或页面任意 <video> 播放时，自动暂停音乐避免串音
  useEffect(() => {
    const isVideoRoute =
      pathname.startsWith('/play/') ||
      pathname.startsWith('/live/watch/') ||
      pathname.startsWith('/live/studio');
    if (isVideoRoute && statusRef.current === 'playing') {
      pauseCurrentPlayback();
    }
  }, [pathname, pauseCurrentPlayback]);

  useEffect(() => {
    const onGlobalMediaPlay = (e: Event) => {
      if (e.target instanceof HTMLVideoElement && statusRef.current === 'playing') {
        pauseCurrentPlayback();
      }
    };
    document.addEventListener('play', onGlobalMediaPlay, true);
    return () => document.removeEventListener('play', onGlobalMediaPlay, true);
  }, [pauseCurrentPlayback]);

  // 定时关闭轮询
  useEffect(() => {
    if (!sleepAt) return;
    const t = window.setInterval(() => {
      if (Date.now() >= sleepAt) {
        setSleepAt(null);
        pauseCurrentPlayback();
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [pauseCurrentPlayback, sleepAt]);

  // MediaSession 锁屏/耳机/系统媒体键集成（Web 引擎模式下生效；原生引擎由系统原生产生锁屏卡片）
  useEffect(() => {
    if (nativeActiveRef.current) return;
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    if (!currentTrack) {
      ms.metadata = null;
      ms.playbackState = 'none';
      return;
    }
    try {
      ms.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: currentTrack.album || queueContext,
        artwork: currentTrack.cover ? [{ src: currentTrack.cover }] : [],
      });
      ms.playbackState =
        status === 'playing' ? 'playing' : status === 'paused' ? 'paused' : 'none';
    } catch {
      // ignore
    }
  }, [currentTrack, queueContext, status]);

  useEffect(() => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    const bind = (action: MediaSessionAction, fn: MediaSessionActionHandler) => {
      try {
        ms.setActionHandler(action, fn);
      } catch {
        // unsupported action
      }
    };
    bind('play', () => {
      if (nativeActiveRef.current) void getNativeMusicEngine()?.play();
      else void engineRef.current?.play().catch(() => {});
    });
    bind('pause', () => pauseCurrentPlayback());
    bind('nexttrack', () => stepTrack(1));
    bind('previoustrack', () => stepTrack(-1));
  }, [pauseCurrentPlayback, stepTrack]);

  const playQueue = useCallback(
    (
      tracks: MusicTrack[],
      index = 0,
      contextLabel = '播放列表',
      opts?: { keepRoaming?: boolean },
    ) => {
      if (tracks.length === 0) return;
      if (!opts?.keepRoaming) {
        setRoamingMode('off');
        roamingModeRef.current = 'off';
        roamingSeedRef.current = null;
      }
      const safeIndex = Math.max(0, Math.min(index, tracks.length - 1));
      setQueue(tracks);
      queueRef.current = tracks;
      setQueueContext(contextLabel);
      void startIndex(safeIndex, { listOverride: tracks });
    },
    [startIndex],
  );

  const startRoaming = useCallback(
    async (opts?: { seedTrack?: MusicTrack; openOverlay?: boolean }) => {
      if (roamingFetchingRef.current) return;
      roamingFetchingRef.current = true;
      setRoamingLoading(true);
      try {
        const mode: MusicRoamingMode = opts?.seedTrack ? 'track' : 'taste';
        const batch = await musicApi.getRoamBatch({
          mode: mode === 'track' ? 'track' : 'taste',
          seedTrack: opts?.seedTrack,
          excludeIds: opts?.seedTrack ? [opts.seedTrack.id] : [],
          limit: 12,
        });
        const nextTracks: MusicTrack[] = opts?.seedTrack
          ? [opts.seedTrack, ...batch.tracks.filter(t => t.id !== opts.seedTrack!.id)]
          : batch.tracks;
        if (nextTracks.length === 0) {
          throw new Error('暂时没有匹配到漫游曲目，请稍后再试');
        }
        setRoamingMode(mode);
        roamingModeRef.current = mode;
        roamingSeedRef.current = opts?.seedTrack ?? null;
        setRepeatMode('all');
        repeatModeRef.current = 'all';

        const cur = queueRef.current[queueIndexRef.current];
        const hasLoaded = nativeActiveRef.current || Boolean(engineRef.current?.hasSource());
        const keepPlayingCurrent = Boolean(opts?.seedTrack && cur?.id === opts.seedTrack.id && hasLoaded);

        setQueue(nextTracks);
        queueRef.current = nextTracks;
        setQueueContext(batch.seedLabel || '私人漫游');

        if (keepPlayingCurrent) {
          setQueueIndex(0);
          queueIndexRef.current = 0;
          scheduleNextPrefetch(0, nextTracks);
        } else {
          void startIndex(0, { listOverride: nextTracks });
        }

        if (opts?.openOverlay) {
          setNowPlayingOpen(true);
        }
      } finally {
        roamingFetchingRef.current = false;
        setRoamingLoading(false);
      }
    },
    [scheduleNextPrefetch, startIndex],
  );

  const stopRoaming = useCallback(() => {
    setRoamingMode('off');
    roamingModeRef.current = 'off';
    roamingSeedRef.current = null;
  }, []);

  const playTrack = useCallback(
    (track: MusicTrack, contextLabel = '单曲播放') => {
      const existing = queueRef.current.findIndex(t => t.id === track.id);
      if (existing >= 0) {
        const hasLoaded = nativeActiveRef.current || Boolean(engineRef.current?.hasSource());
        if (existing === queueIndexRef.current && hasLoaded && status === 'paused') {
          if (nativeActiveRef.current) void getNativeMusicEngine()?.play();
          else void engineRef.current?.play().catch(() => {});
          return;
        }
        void startIndex(existing);
        return;
      }
      const nextList = [track, ...queueRef.current];
      setQueue(nextList);
      queueRef.current = nextList;
      setQueueContext(contextLabel);
      void startIndex(0, { listOverride: nextList });
    },
    [startIndex, status],
  );

  const togglePlay = useCallback(() => {
    if (!currentTrack) return;
    const hasLoaded = nativeActiveRef.current || Boolean(engineRef.current?.hasSource());
    if (status === 'error' || !hasLoaded) {
      void startIndex(queueIndexRef.current, {
        seekSec: positionSecRef.current,
        bypassCache: status === 'error',
      });
      return;
    }
    if (nativeActiveRef.current) {
      const nm = getNativeMusicEngine();
      if (statusRef.current === 'playing') void nm?.pause();
      else void nm?.play();
      return;
    }
    const engine = engineRef.current;
    if (!engine) return;
    if (engine.isPaused()) {
      void engine.play().catch(() => {});
    } else {
      engine.pause();
    }
  }, [currentTrack, startIndex, status]);

  const pause = useCallback(() => {
    pauseCurrentPlayback();
  }, [pauseCurrentPlayback]);

  const seek = useCallback(
    (sec: number) => {
      const dur = nativeActiveRef.current
        ? durationSecRef.current
        : engineRef.current?.getDuration() || durationSecRef.current;
      const clamped = Math.max(0, Math.min(sec, dur || sec));
      if (nativeActiveRef.current) {
        void getNativeMusicEngine()?.seek(clamped);
      } else {
        engineRef.current?.seek(clamped);
      }
      setPositionSec(clamped);
      positionSecRef.current = clamped;
      persistCurrentSession(true);
    },
    [persistCurrentSession],
  );

  const setVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    volumeRef.current = clamped;
    const nextMuted = clamped > 0 ? false : mutedRef.current;
    if (clamped > 0 && mutedRef.current) {
      setMutedState(false);
      mutedRef.current = false;
    }
    engineRef.current?.setVolume(clamped, nextMuted);
    if (nativeActiveRef.current) {
      void getNativeMusicEngine()?.setVolume(volumeToPerceptualGain(clamped), nextMuted);
    }
    try {
      localStorage.setItem(STORAGE_VOL, String(clamped));
      if (clamped > 0) localStorage.setItem(STORAGE_MUTED, '0');
    } catch {
      // ignore
    }
  }, []);

  const toggleMute = useCallback(() => {
    setMutedState(prev => {
      const next = !prev;
      mutedRef.current = next;
      engineRef.current?.setVolume(volumeRef.current, next);
      if (nativeActiveRef.current) {
        void getNativeMusicEngine()?.setVolume(volumeToPerceptualGain(volumeRef.current), next);
      }
      try {
        localStorage.setItem(STORAGE_MUTED, next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const cycleRepeatMode = useCallback(() => {
    setRepeatMode(prev => {
      const next: MusicRepeatMode = prev === 'all' ? 'one' : prev === 'one' ? 'shuffle' : 'all';
      try {
        localStorage.setItem(STORAGE_REPEAT, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const setDspConfig = useCallback((next: MusicDspConfig) => {
    setDspConfigState(sanitizeDspConfig(next));
  }, []);

  const updateDspConfig = useCallback((patch: Partial<MusicDspConfig>) => {
    setDspConfigState(prev => sanitizeDspConfig({ ...prev, ...patch }));
  }, []);

  const selectDspPreset = useCallback((presetId: Exclude<MusicEqPresetId, 'custom'>) => {
    setDspConfigState(prev => applyDspPreset(prev, presetId));
  }, []);

  const selectHeadphoneProfile = useCallback((profileId: string) => {
    setAutoSwitchNotice(null);
    if (!profileId || profileId === 'none') {
      setDspConfigState(prev => {
        const next = sanitizeDspConfig({ ...prev, headphoneProfileId: 'none' });
        if (!isDspProcessingActive({ ...next, enabled: true }, customHeadphonesRef.current)) {
          return { ...next, enabled: false };
        }
        return next;
      });
      return;
    }
    const profile = findHeadphoneProfile(profileId, customHeadphonesRef.current);
    setDspConfigState(prev =>
      sanitizeDspConfig({
        ...prev,
        enabled: true,
        headphoneProfileId: profileId,
        // 选定具体耳机型号 PEQ 时，自动清除粗粒度泛设备补偿，避免双重叠加
        deviceProfileId: 'none',
        crossfeed:
          prev.crossfeed > 0
            ? prev.crossfeed
            : (profile?.recommendedCrossfeed ?? prev.crossfeed),
      }),
    );
  }, []);

  const importAutoEqProfile = useCallback(
    (rawText: string, nameHint?: string) => {
      const parsed = parseAutoEqParametricText(rawText, nameHint);
      if (!parsed) {
        return {
          ok: false,
          error: '未识别到有效的 AutoEQ ParametricEQ 滤波器行（如 Filter 1: ON PK Fc 5850 Hz Gain -4.2 dB Q 4.2）',
        };
      }
      setCustomHeadphones(prev => {
        const next = [parsed.profile, ...prev].slice(0, 32);
        customHeadphonesRef.current = next;
        writeStoredCustomHeadphones(next);
        return next;
      });
      setDspConfigState(prev =>
        sanitizeDspConfig({
          ...prev,
          enabled: true,
          headphoneProfileId: parsed.profile.id,
          headphoneIntensity: 1,
          deviceProfileId: 'none',
        }),
      );
      setAutoSwitchNotice(null);
      return { ok: true, profile: parsed.profile };
    },
    [],
  );

  const deleteCustomHeadphone = useCallback((profileId: string) => {
    setCustomHeadphones(prev => {
      const next = prev.filter(p => p.id !== profileId);
      customHeadphonesRef.current = next;
      writeStoredCustomHeadphones(next);
      return next;
    });
    setDspConfigState(prev =>
      prev.headphoneProfileId === profileId
        ? sanitizeDspConfig({ ...prev, headphoneProfileId: 'none' })
        : prev,
    );
  }, []);

  const toggleDspEnabled = useCallback(() => {
    setDspConfigState(prev => {
      if (prev.enabled) return { ...prev, enabled: false };
      // 若当前全平无任何效果，打开总开关时默认帮用户切到温和细腻的 Hi-Fi 监听预设
      const candidate = { ...prev, enabled: true };
      if (!isDspProcessingActive(candidate, customHeadphonesRef.current)) {
        return applyDspPreset(candidate, 'hifi');
      }
      return candidate;
    });
  }, []);

  const resetDspEq = useCallback(() => {
    setDspConfigState(prev => ({
      ...prev,
      presetId: 'original',
      bands: [...DEFAULT_DSP_CONFIG.bands],
    }));
  }, []);

  const cycleEqPreset = useCallback(() => {
    setDspConfigState(prev => {
      const idx = MUSIC_DSP_PRESETS.findIndex(p => p.id === prev.presetId);
      const next = MUSIC_DSP_PRESETS[(idx + 1) % MUSIC_DSP_PRESETS.length].id;
      return applyDspPreset(prev, next);
    });
  }, []);

  const setUseNativeEngine = useCallback(
    (enabled: boolean) => {
      setUseNativeEngineState(enabled);
      effectiveNativeRef.current = nativeEngineAvailable && enabled;
      try {
        localStorage.setItem(STORAGE_NATIVE_ENGINE, enabled ? '1' : '0');
      } catch {
        // ignore
      }
      // 播放中切换原生/网页引擎时，无缝按当前进度接力
      if (
        queueIndexRef.current >= 0 &&
        resolvedRef.current &&
        (statusRef.current === 'playing' || statusRef.current === 'paused')
      ) {
        void startIndex(queueIndexRef.current, {
          seekSec: positionSecRef.current,
          directAudio: resolvedRef.current,
          autoplay: statusRef.current === 'playing',
        });
      }
    },
    [nativeEngineAvailable, startIndex],
  );

  const getSpectrumBins = useCallback((target: Uint8Array<ArrayBuffer>): boolean => {
    if (nativeActiveRef.current || !engineRef.current) return false;
    return engineRef.current.getSpectrumBins(target);
  }, []);

  const setSleepMinutes = useCallback((minutes: number) => {
    if (minutes === -1) {
      setSleepAfterTrack(true);
      setSleepAt(null);
    } else if (minutes > 0) {
      setSleepAfterTrack(false);
      setSleepAt(Date.now() + minutes * 60_000);
    } else {
      setSleepAfterTrack(false);
      setSleepAt(null);
    }
  }, []);

  const cycleSleepOption = useCallback(() => {
    if (sleepAfterTrack) {
      setSleepMinutes(0);
    } else if (!sleepAt) {
      setSleepMinutes(15);
    } else {
      const remainMin = Math.ceil((sleepAt - Date.now()) / 60_000);
      if (remainMin <= 16) setSleepMinutes(30);
      else if (remainMin <= 32) setSleepMinutes(60);
      else setSleepMinutes(-1);
    }
  }, [setSleepMinutes, sleepAfterTrack, sleepAt]);

  const switchSource = useCallback(
    async (sourceId: string, directAudio?: MusicResolvedAudio) => {
      if (queueIndexRef.current < 0) return;
      await startIndex(queueIndexRef.current, {
        sourceId,
        directAudio,
        seekSec: positionSecRef.current,
        bypassCache: true,
      });
    },
    [startIndex],
  );

  const setPreferredQuality = useCallback(
    async (q: MusicQuality) => {
      const changed = preferredQualityRef.current !== q;
      setPreferredQualityState(q);
      preferredQualityRef.current = q;
      prefetchRef.current = null;
      await musicApi.setPreferredQuality(q);
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
      // 若当前正加载着曲目且音质档位已变更，无缝按当前进度热切到新目标音质
      if (
        changed &&
        queueIndexRef.current >= 0 &&
        (statusRef.current === 'playing' || statusRef.current === 'paused')
      ) {
        const hasLoaded = nativeActiveRef.current || Boolean(engineRef.current?.hasSource());
        if (hasLoaded) {
          void startIndex(queueIndexRef.current, {
            seekSec: positionSecRef.current,
            bypassCache: true,
            autoplay: statusRef.current === 'playing',
          });
        }
      }
    },
    [queryClient, startIndex],
  );

  const toggleFavorite = useCallback(
    async (track: MusicTrack): Promise<boolean> => {
      const res = await musicApi.toggleFavorite(track);
      setFavoriteIds(new Set(res.favorites.map(t => t.id)));
      void queryClient.invalidateQueries({ queryKey: ['music', 'home'] });
      void queryClient.invalidateQueries({ queryKey: ['music', 'library'] });
      return res.liked;
    },
    [queryClient],
  );

  const isFavorite = useCallback((trackId: string) => favoriteIds.has(trackId), [favoriteIds]);

  const openNowPlaying = useCallback((tab?: NowPlayingTab) => {
    if (tab) setNowPlayingTab(tab);
    setNowPlayingOpen(true);
  }, []);

  const closeNowPlaying = useCallback(() => {
    setSoundPanelOpen(false);
    setNowPlayingOpen(false);
  }, []);

  const openSoundPanel = useCallback(() => setSoundPanelOpen(true), []);
  const closeSoundPanel = useCallback(() => setSoundPanelOpen(false), []);

  const stopAndClear = useCallback(() => {
    playTokenRef.current++;
    if (nativeActiveRef.current) {
      nativeActiveRef.current = false;
      try {
        void getNativeMusicEngine()?.stop();
      } catch {
        // ignore
      }
    }
    engineRef.current?.stopAndClear();
    revokeActiveObjectUrl();
    setLocalSourceKind(null);
    setQueue([]);
    setQueueIndex(-1);
    setResolved(null);
    setStatus('idle');
    setError(null);
    setPositionSec(0);
    setDurationSec(0);
    setSoundPanelOpen(false);
    setNowPlayingOpen(false);
    setRoamingMode('off');
    roamingModeRef.current = 'off';
    roamingSeedRef.current = null;
    writeStoredSession(null);
  }, [revokeActiveObjectUrl]);

  const value = useMemo<MusicPlayerContextValue>(
    () => ({
      queue,
      queueIndex,
      queueContext,
      currentTrack,
      resolved,
      status,
      error,
      positionSec,
      durationSec,
      volume,
      muted,
      repeatMode,
      eqPreset: dspConfig.presetId,
      dspConfig,
      dspActive,
      dspBadgeLabel,
      customHeadphones,
      deviceBindings,
      autoSwitchNotice,
      audioPath,
      localSourceKind,
      outputDeviceInfo,
      soundPanelOpen,
      nativeEngineAvailable,
      useNativeEngine: useNativeEngineState,
      sleepAt,
      sleepAfterTrack,
      preferredQuality,
      favoriteIds,
      nowPlayingOpen,
      nowPlayingTab,
      roamingMode,
      roamingLoading,
      playQueue,
      playTrack,
      startRoaming,
      stopRoaming,
      togglePlay,
      pause,
      nextTrack: () => stepTrack(1),
      prevTrack: () => stepTrack(-1),
      seek,
      setVolume,
      toggleMute,
      cycleRepeatMode,
      cycleEqPreset,
      setDspConfig,
      updateDspConfig,
      selectDspPreset,
      selectHeadphoneProfile,
      importAutoEqProfile,
      deleteCustomHeadphone,
      toggleDspEnabled,
      resetDspEq,
      openSoundPanel,
      closeSoundPanel,
      setUseNativeEngine,
      getSpectrumBins,
      setSleepMinutes,
      cycleSleepOption,
      switchSource,
      setPreferredQuality,
      toggleFavorite,
      isFavorite,
      openNowPlaying,
      closeNowPlaying,
      setNowPlayingTab,
      stopAndClear,
    }),
    [
      audioPath,
      autoSwitchNotice,
      closeNowPlaying,
      closeSoundPanel,
      currentTrack,
      customHeadphones,
      cycleEqPreset,
      cycleRepeatMode,
      cycleSleepOption,
      deleteCustomHeadphone,
      deviceBindings,
      dspActive,
      dspBadgeLabel,
      dspConfig,
      durationSec,
      error,
      favoriteIds,
      getSpectrumBins,
      importAutoEqProfile,
      isFavorite,
      localSourceKind,
      muted,
      nativeEngineAvailable,
      nowPlayingOpen,
      nowPlayingTab,
      openNowPlaying,
      openSoundPanel,
      outputDeviceInfo,
      pause,
      playQueue,
      playTrack,
      positionSec,
      preferredQuality,
      queue,
      queueContext,
      queueIndex,
      repeatMode,
      resetDspEq,
      resolved,
      roamingLoading,
      roamingMode,
      seek,
      selectDspPreset,
      selectHeadphoneProfile,
      setDspConfig,
      setPreferredQuality,
      setSleepMinutes,
      setUseNativeEngine,
      setVolume,
      sleepAfterTrack,
      sleepAt,
      soundPanelOpen,
      startRoaming,
      status,
      stepTrack,
      stopAndClear,
      stopRoaming,
      switchSource,
      toggleDspEnabled,
      toggleFavorite,
      toggleMute,
      togglePlay,
      updateDspConfig,
      useNativeEngineState,
      volume,
    ],
  );

  return <MusicPlayerContext.Provider value={value}>{children}</MusicPlayerContext.Provider>;
}

export function useMusicPlayer(): MusicPlayerContextValue {
  const ctx = useContext(MusicPlayerContext);
  if (!ctx) throw new Error('useMusicPlayer must be used within MusicPlayerProvider');
  return ctx;
}
