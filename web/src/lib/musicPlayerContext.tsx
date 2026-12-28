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
import type {
  MusicEqPresetId,
  MusicQuality,
  MusicRepeatMode,
  MusicResolvedAudio,
  MusicTrack,
} from './musicTypes';

export type MusicPlayStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'error';

export type MusicRoamingMode = 'off' | 'taste' | 'track';

export type NowPlayingTab = 'lyrics' | 'similar' | 'queue' | 'sources';

export const MUSIC_EQ_PRESETS: Array<{
  id: MusicEqPresetId;
  label: string;
  bassDb: number;
  voiceDb: number;
  trebleDb: number;
  leveler: boolean;
}> = [
  { id: 'original', label: '原声', bassDb: 0, voiceDb: 0, trebleDb: 0, leveler: false },
  { id: 'vinyl', label: '黑胶暖声', bassDb: 3, voiceDb: 1.5, trebleDb: -2, leveler: false },
  { id: 'bass', label: '低频增强', bassDb: 6, voiceDb: 0, trebleDb: 1, leveler: false },
  { id: 'night', label: '夜间均衡', bassDb: -1, voiceDb: 2.5, trebleDb: 0, leveler: true },
];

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
const STORAGE_EQ = 'cinebox:music:eq';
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
      positionSec: Number.isFinite(Number(parsed.positionSec)) ? Math.max(0, Number(parsed.positionSec)) : 0,
      durationSec: Number.isFinite(Number(parsed.durationSec)) ? Math.max(0, Number(parsed.durationSec)) : 0,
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
      const start = Math.max(0, Math.min(queueIndex - Math.floor(maxLen / 2), queue.length - maxLen));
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
  const [resolved, setResolved] = useState<MusicResolvedAudio | null>(() => initSession?.resolved ?? null);
  const [status, setStatus] = useState<MusicPlayStatus>(() => (initSession ? 'paused' : 'idle'));
  const [error, setError] = useState<string | null>(null);
  const [positionSec, setPositionSec] = useState(() => initSession?.positionSec ?? 0);
  const [durationSec, setDurationSec] = useState(
    () => initSession?.durationSec || initSession?.queue[initSession.queueIndex]?.durationSec || 0,
  );
  const [volume, setVolumeState] = useState(() => Math.max(0, Math.min(1, readStoredNumber(STORAGE_VOL, 0.85))));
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
  const [eqPreset, setEqPreset] = useState<MusicEqPresetId>(() => {
    try {
      const v = localStorage.getItem(STORAGE_EQ);
      return v === 'vinyl' || v === 'bass' || v === 'night' ? v : 'original';
    } catch {
      return 'original';
    }
  });
  const [sleepAt, setSleepAt] = useState<number | null>(null);
  const [sleepAfterTrack, setSleepAfterTrack] = useState(false);
  const [preferredQuality, setPreferredQualityState] = useState<MusicQuality>('flac');
  const [favoriteIds, setFavoriteIds] = useState<Set<string>>(() => new Set());
  const [nowPlayingOpen, setNowPlayingOpen] = useState(false);
  const [nowPlayingTab, setNowPlayingTab] = useState<NowPlayingTab>('lyrics');
  const [roamingMode, setRoamingMode] = useState<MusicRoamingMode>('off');
  const [roamingLoading, setRoamingLoading] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const mediaSourceRef = useRef<MediaElementAudioSourceNode | null>(null);
  const eqNodesRef = useRef<AudioNode[]>([]);
  const playTokenRef = useRef(0);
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
  const positionSecRef = useRef(positionSec);
  const durationSecRef = useRef(durationSec);
  const lastSessionSaveRef = useRef(0);
  const repeatModeRef = useRef(repeatMode);
  const sleepAfterRef = useRef(sleepAfterTrack);
  const preferredQualityRef = useRef(preferredQuality);
  const volumeRef = useRef(volume);
  const mutedRef = useRef(muted);

  queueRef.current = queue;
  queueIndexRef.current = queueIndex;
  queueContextRef.current = queueContext;
  resolvedRef.current = resolved;
  positionSecRef.current = positionSec;
  durationSecRef.current = durationSec;
  repeatModeRef.current = repeatMode;
  sleepAfterRef.current = sleepAfterTrack;
  roamingModeRef.current = roamingMode;
  preferredQualityRef.current = preferredQuality;
  volumeRef.current = volume;
  mutedRef.current = muted;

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
      resolved: resolvedRef.current,
      savedAt: now,
    });
  }, []);

  const currentTrack = useMemo(
    () => (queueIndex >= 0 && queueIndex < queue.length ? queue[queueIndex] : null),
    [queue, queueIndex],
  );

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

  const ensureAudioElement = useCallback((): HTMLAudioElement => {
    if (audioRef.current) return audioRef.current;
    const el = document.createElement('audio');
    el.preload = 'auto';
    el.volume = volumeRef.current;
    el.muted = mutedRef.current;
    audioRef.current = el;
    return el;
  }, []);

  // 应用 Web Audio EQ（仅当选择非“原声”且同源或允许 CORS 时激活，避免跨站音频被静音）
  const applyEqGraph = useCallback(
    (presetId: MusicEqPresetId, allowWebAudio: boolean) => {
      const preset = MUSIC_EQ_PRESETS.find(p => p.id === presetId) ?? MUSIC_EQ_PRESETS[0];
      if (!allowWebAudio || preset.id === 'original') {
        if (audioCtxRef.current && mediaSourceRef.current) {
          try {
            mediaSourceRef.current.disconnect();
            for (const n of eqNodesRef.current) n.disconnect();
            eqNodesRef.current = [];
            mediaSourceRef.current.connect(audioCtxRef.current.destination);
          } catch {
            // ignore
          }
        }
        return;
      }
      const el = audioRef.current;
      if (!el) return;
      try {
        if (!audioCtxRef.current) {
          audioCtxRef.current = new AudioContext();
          mediaSourceRef.current = audioCtxRef.current.createMediaElementSource(el);
        }
        const ctx = audioCtxRef.current;
        const src = mediaSourceRef.current!;
        src.disconnect();
        for (const n of eqNodesRef.current) n.disconnect();
        eqNodesRef.current = [];

        let last: AudioNode = src;
        const chain = (node: AudioNode) => {
          last.connect(node);
          eqNodesRef.current.push(node);
          last = node;
        };

        if (preset.bassDb !== 0) {
          chain(new BiquadFilterNode(ctx, { type: 'lowshelf', frequency: 110, gain: preset.bassDb }));
        }
        if (preset.voiceDb !== 0) {
          chain(
            new BiquadFilterNode(ctx, {
              type: 'peaking',
              frequency: 2400,
              Q: 0.9,
              gain: preset.voiceDb,
            }),
          );
        }
        if (preset.trebleDb !== 0) {
          chain(
            new BiquadFilterNode(ctx, {
              type: 'highshelf',
              frequency: 8500,
              gain: preset.trebleDb,
            }),
          );
        }
        if (preset.leveler) {
          chain(
            new DynamicsCompressorNode(ctx, {
              threshold: -26,
              ratio: 3,
              attack: 0.01,
              release: 0.35,
            }),
          );
        }
        last.connect(ctx.destination);
        if (ctx.state === 'suspended') void ctx.resume();
      } catch {
        // 某些浏览器对跨域音频不允许 Web Audio 挂载，静默回退直出
      }
    },
    [],
  );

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
      },
    ) => {
      const list = opts?.listOverride ?? queueRef.current;
      if (idx < 0 || idx >= list.length) return;
      const track = list[idx];
      const token = ++playTokenRef.current;

      resolveAbortRef.current?.abort();
      const abortCtrl = new AbortController();
      resolveAbortRef.current = abortCtrl;

      setQueueIndex(idx);
      setStatus('loading');
      setError(null);
      setPositionSec(opts?.seekSec ?? 0);
      setDurationSec(track.durationSec || 0);

      const audioEl = ensureAudioElement();
      audioEl.pause();

      try {
        let resolvedAudio: MusicResolvedAudio;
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
        if (token !== playTokenRef.current) return;

        setResolved(resolvedAudio);
        // 仅同源代理流设 crossOrigin=anonymous，外链 CDN 不强设以免因缺 CORS 头播放失败
        if (resolvedAudio.needsProxy) {
          audioEl.crossOrigin = 'anonymous';
        } else {
          audioEl.removeAttribute('crossorigin');
        }
        audioEl.src = resolvedAudio.playUrl;
        audioEl.load();
        const targetSeek = opts?.seekSec && opts.seekSec > 0 ? opts.seekSec : 0;
        if (targetSeek > 0) {
          const applySeek = () => {
            if (token !== playTokenRef.current) return;
            const maxDur = Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration - 0.5 : targetSeek;
            audioEl.currentTime = Math.min(targetSeek, Math.max(0, maxDur));
          };
          if (audioEl.readyState >= 1) {
            applySeek();
          } else {
            audioEl.addEventListener('loadedmetadata', applySeek, { once: true });
          }
        }
        audioEl.volume = volumeRef.current;
        audioEl.muted = mutedRef.current;

        applyEqGraph(eqPreset, resolvedAudio.needsProxy);

        await audioEl.play();
        if (token !== playTokenRef.current) return;

        setStatus('playing');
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
    [applyEqGraph, ensureAudioElement, eqPreset, queryClient, scheduleNextPrefetch],
  );

  const stepTrack = useCallback(
    (delta: 1 | -1, isAutoEnd = false) => {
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
      let nextIdx = queueIndexRef.current;
      if (mode === 'shuffle' && list.length > 1) {
        const planned = nextShuffleIdxRef.current;
        if (delta === 1 && planned !== null && planned >= 0 && planned < list.length && planned !== queueIndexRef.current) {
          nextIdx = planned;
          nextShuffleIdxRef.current = null;
        } else {
          while (nextIdx === queueIndexRef.current) {
            nextIdx = Math.floor(Math.random() * list.length);
          }
        }
      } else {
        nextIdx = (queueIndexRef.current + delta + list.length) % list.length;
      }
      void startIndex(nextIdx);
    },
    [startIndex],
  );

  // 绑定底层 <audio> 生命周期事件
  useEffect(() => {
    const el = ensureAudioElement();
    const onTime = () => {
      const cur = el.currentTime || 0;
      setPositionSec(cur);
      positionSecRef.current = cur;
      if (Number.isFinite(el.duration) && el.duration > 0) {
        setDurationSec(el.duration);
        durationSecRef.current = el.duration;
      }
      persistCurrentSession(false);
    };
    const onPlay = () => setStatus('playing');
    const onPause = () => {
      persistCurrentSession(true);
      setStatus(prev => (prev === 'idle' || prev === 'error' || prev === 'loading' ? prev : 'paused'));
    };
    const onEnded = () => {
      stepTrack(1, true);
    };
    const onError = () => {
      // 如果直连播放报错（例如 CDN 临时断连或混合内容），自动重试一次走服务端换源
      const track = queueRef.current[queueIndexRef.current];
      if (!track) return;
      setStatus('error');
      setError('音频流播放中断，可点击右侧切换其他音源');
    };

    el.addEventListener('timeupdate', onTime);
    el.addEventListener('durationchange', onTime);
    el.addEventListener('playing', onPlay);
    el.addEventListener('pause', onPause);
    el.addEventListener('ended', onEnded);
    el.addEventListener('error', onError);
    return () => {
      el.removeEventListener('timeupdate', onTime);
      el.removeEventListener('durationchange', onTime);
      el.removeEventListener('playing', onPlay);
      el.removeEventListener('pause', onPause);
      el.removeEventListener('ended', onEnded);
      el.removeEventListener('error', onError);
    };
  }, [ensureAudioElement, stepTrack]);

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

  // 进入影视/直播播放路由或页面任意 <video> 播放时，自动暂停音乐避免串音
  useEffect(() => {
    const isVideoRoute =
      pathname.startsWith('/play/') ||
      pathname.startsWith('/live/watch/') ||
      pathname.startsWith('/live/studio');
    if (isVideoRoute && audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
  }, [pathname]);

  useEffect(() => {
    const onGlobalMediaPlay = (e: Event) => {
      if (e.target instanceof HTMLVideoElement && audioRef.current && !audioRef.current.paused) {
        audioRef.current.pause();
      }
    };
    document.addEventListener('play', onGlobalMediaPlay, true);
    return () => document.removeEventListener('play', onGlobalMediaPlay, true);
  }, []);

  // 定时关闭轮询
  useEffect(() => {
    if (!sleepAt) return;
    const t = window.setInterval(() => {
      if (Date.now() >= sleepAt) {
        setSleepAt(null);
        audioRef.current?.pause();
      }
    }, 1000);
    return () => window.clearInterval(t);
  }, [sleepAt]);

  // MediaSession 锁屏/耳机/系统媒体键集成
  useEffect(() => {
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
      ms.playbackState = status === 'playing' ? 'playing' : status === 'paused' ? 'paused' : 'none';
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
    bind('play', () => void audioRef.current?.play());
    bind('pause', () => audioRef.current?.pause());
    bind('nexttrack', () => stepTrack(1));
    bind('previoustrack', () => stepTrack(-1));
  }, [stepTrack]);

  // 切换 EQ 预设时动态更新
  useEffect(() => {
    applyEqGraph(eqPreset, Boolean(resolved?.needsProxy));
  }, [applyEqGraph, eqPreset, resolved?.needsProxy]);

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
        const keepPlayingCurrent =
          Boolean(opts?.seedTrack && cur?.id === opts.seedTrack.id && audioRef.current?.src);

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
        if (existing === queueIndexRef.current && audioRef.current?.src && status === 'paused') {
          void audioRef.current.play();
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
    const el = audioRef.current;
    if (!currentTrack) return;
    if (status === 'error' || !el?.src) {
      void startIndex(queueIndexRef.current, {
        seekSec: positionSecRef.current,
        bypassCache: status === 'error',
      });
      return;
    }
    if (el.paused) {
      if (audioCtxRef.current?.state === 'suspended') void audioCtxRef.current.resume();
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, [currentTrack, startIndex, status]);

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const seek = useCallback(
    (sec: number) => {
      const el = audioRef.current;
      const max =
        el && Number.isFinite(el.duration) && el.duration > 0 ? el.duration : durationSec;
      const clamped = Math.max(0, Math.min(sec, max || sec));
      if (el?.src) {
        el.currentTime = clamped;
      }
      setPositionSec(clamped);
      positionSecRef.current = clamped;
      persistCurrentSession(true);
    },
    [durationSec, persistCurrentSession],
  );

  const setVolume = useCallback((v: number) => {
    const clamped = Math.max(0, Math.min(1, v));
    setVolumeState(clamped);
    volumeRef.current = clamped;
    if (audioRef.current) {
      audioRef.current.volume = clamped;
      if (clamped > 0 && audioRef.current.muted) {
        audioRef.current.muted = false;
        setMutedState(false);
      }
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
      if (audioRef.current) audioRef.current.muted = next;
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

  const cycleEqPreset = useCallback(() => {
    setEqPreset(prev => {
      const idx = MUSIC_EQ_PRESETS.findIndex(p => p.id === prev);
      const next = MUSIC_EQ_PRESETS[(idx + 1) % MUSIC_EQ_PRESETS.length].id;
      try {
        localStorage.setItem(STORAGE_EQ, next);
      } catch {
        // ignore
      }
      return next;
    });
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
        seekSec: positionSec,
        bypassCache: true,
      });
    },
    [positionSec, startIndex],
  );

  const setPreferredQuality = useCallback(
    async (q: MusicQuality) => {
      setPreferredQualityState(q);
      preferredQualityRef.current = q;
      await musicApi.setPreferredQuality(q);
      void queryClient.invalidateQueries({ queryKey: ['music', 'sources'] });
    },
    [queryClient],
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

  const closeNowPlaying = useCallback(() => setNowPlayingOpen(false), []);

  const stopAndClear = useCallback(() => {
    playTokenRef.current++;
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current.removeAttribute('src');
      audioRef.current.load();
    }
    setQueue([]);
    setQueueIndex(-1);
    setResolved(null);
    setStatus('idle');
    setError(null);
    setPositionSec(0);
    setDurationSec(0);
    setNowPlayingOpen(false);
    setRoamingMode('off');
    roamingModeRef.current = 'off';
    roamingSeedRef.current = null;
    writeStoredSession(null);
  }, []);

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
      eqPreset,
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
      closeNowPlaying,
      currentTrack,
      cycleEqPreset,
      cycleRepeatMode,
      cycleSleepOption,
      durationSec,
      eqPreset,
      error,
      favoriteIds,
      isFavorite,
      muted,
      nowPlayingOpen,
      nowPlayingTab,
      openNowPlaying,
      pause,
      playQueue,
      playTrack,
      positionSec,
      preferredQuality,
      queue,
      queueContext,
      queueIndex,
      repeatMode,
      resolved,
      roamingLoading,
      roamingMode,
      seek,
      setPreferredQuality,
      setSleepMinutes,
      setVolume,
      sleepAfterTrack,
      sleepAt,
      startRoaming,
      status,
      stepTrack,
      stopAndClear,
      stopRoaming,
      switchSource,
      toggleFavorite,
      toggleMute,
      togglePlay,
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
