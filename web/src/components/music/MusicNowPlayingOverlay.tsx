import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Disc3,
  Download,
  Heart,
  ListMusic,
  Loader2,
  Music2,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Sliders,
  Sparkles,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useBodyScrollLock } from '../../lib/mobile';
import { isPreview } from '../../lib/preview';
import { MusicSeekBar } from './MusicSeekBar';
import { musicApi } from '../../lib/musicApi';
import { formatMusicAudioSpec } from '../../lib/musicDspConfig';
import { musicDownloadQueue } from '../../lib/musicDownloadQueue';
import {
  getMusicOfflineVersion,
  musicOfflineStore,
  musicOwner,
  subscribeMusicOffline,
} from '../../lib/musicOffline';
import { useMusicPlayer } from '../../lib/musicPlayerContext';
import type { MusicAlternativeResult, MusicArtistRef } from '../../lib/musicTypes';
import { formatAudioSize, formatMusicTime, MusicCover } from './MusicCover';
import {
  buildMusicAlbumUrl,
  buildMusicArtistUrl,
  MusicArtistLinks,
} from './MusicArtistLinks';

const ALT_CLIENT_CACHE_TTL_MS = 2 * 60_000;
const altClientCache = new Map<string, { expiresAt: number; items: MusicAlternativeResult[] }>();
const MOBILE_PORTRAIT_QUERY = '(max-width: 767px) and (min-height: 501px)';

function useIsMobilePortrait(): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== 'undefined' ? window.matchMedia(MOBILE_PORTRAIT_QUERY).matches : false,
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia(MOBILE_PORTRAIT_QUERY);
    const onChange = (event: MediaQueryListEvent) => setMatches(event.matches);
    setMatches(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    mq.addListener(onChange);
    return () => mq.removeListener(onChange);
  }, []);

  return matches;
}

function getHostFromUrl(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).host;
  } catch {
    return '';
  }
}

export function MusicNowPlayingOverlay() {
  const navigate = useNavigate();
  const {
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
    dspActive,
    dspBadgeLabel,
    localSourceKind,
    soundPanelOpen,
    openSoundPanel,
    sleepAt,
    sleepAfterTrack,
    preferredQuality,
    nowPlayingOpen,
    nowPlayingTab,
    roamingMode,
    roamingLoading,
    playQueue,
    startRoaming,
    togglePlay,
    nextTrack,
    prevTrack,
    seek,
    setVolume,
    toggleMute,
    cycleRepeatMode,
    cycleSleepOption,
    switchSource,
    toggleFavorite,
    isFavorite,
    closeNowPlaying,
    stopAndClear,
    setNowPlayingTab,
  } = useMusicPlayer();

  useBodyScrollLock(isPreview && nowPlayingOpen);
  const isMobilePortrait = useIsMobilePortrait();
  const [mobileStage, setMobileStage] = useState<'vinyl' | 'lyrics'>('vinyl');
  const [backdropFailed, setBackdropFailed] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  const lyricsBoxRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLButtonElement | null>(null);
  const activeQueueRef = useRef<HTMLButtonElement | null>(null);
  const wasOpenRef = useRef(false);

  // 每次重新展开全屏播放页时回到黑胶主态（队列/音源入口仍自动弹起对应抽屉）
  useEffect(() => {
    if (nowPlayingOpen && !wasOpenRef.current) {
      setMobileStage('vinyl');
    }
    wasOpenRef.current = nowPlayingOpen;
  }, [nowPlayingOpen]);

  useEffect(() => {
    setBackdropFailed(false);
  }, [currentTrack?.cover]);

  // ESC 键收起全屏播放页（移动端先关底部抽屉）、空格暂停/播放
  useEffect(() => {
    if (!nowPlayingOpen) return;
    if (isPreview) panelRef.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (isPreview && e.key === 'Tab' && panelRef.current) {
        const controls = Array.from(panelRef.current.querySelectorAll<HTMLElement>(
          'button:enabled, input:enabled, a[href], [tabindex="0"]',
        )).filter(el => el.offsetWidth);
        const first = controls[0];
        const last = controls[controls.length - 1];
        if (e.shiftKey && (e.target === first || e.target === panelRef.current)) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && e.target === last) {
          e.preventDefault();
          first?.focus();
        }
      } else if (e.key === 'Escape') {
        if (soundPanelOpen) return;
        e.preventDefault();
        if (isMobilePortrait && nowPlayingTab !== 'lyrics') {
          setNowPlayingTab('lyrics');
        } else {
          closeNowPlaying();
        }
      } else if (
        e.key === ' ' &&
        !(e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) &&
        !(isPreview && e.target instanceof HTMLElement && e.target.closest('button, a, select, [role="button"]'))
      ) {
        e.preventDefault();
        togglePlay();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [closeNowPlaying, isMobilePortrait, nowPlayingOpen, nowPlayingTab, setNowPlayingTab, soundPanelOpen, togglePlay]);

  // 同步歌词查询
  const { data: lyricsData, isLoading: lyricsLoading } = useQuery({
    queryKey: ['music', 'lyrics', currentTrack?.id],
    queryFn: () => musicApi.getLyrics(currentTrack!),
    enabled: Boolean(nowPlayingOpen && currentTrack),
    staleTime: 24 * 60 * 60_000,
  });

  // 候选音源流式探测（切到「音源切换」Tab 时逐条实时展示，无需等全部音源超时）
  const [altItems, setAltItems] = useState<MusicAlternativeResult[]>([]);
  const [altTotal, setAltTotal] = useState(0);
  const [altCompleted, setAltCompleted] = useState(0);
  const [altFetching, setAltFetching] = useState(false);
  const [altError, setAltError] = useState<string | null>(null);
  const [altRefreshNonce, setAltRefreshNonce] = useState(0);
  const altForceRefreshRef = useRef(false);
  const resolvedRef = useRef(resolved);
  resolvedRef.current = resolved;

  const refetchAlts = useCallback(() => {
    if (!currentTrack) return;
    altClientCache.delete(`${currentTrack.id}:${preferredQuality}`);
    altForceRefreshRef.current = true;
    setAltRefreshNonce(n => n + 1);
  }, [currentTrack, preferredQuality]);

  useEffect(() => {
    if (!nowPlayingOpen || nowPlayingTab !== 'sources' || !currentTrack) return;
    const cacheKey = `${currentTrack.id}:${preferredQuality}`;
    const forceRefresh = altForceRefreshRef.current;
    altForceRefreshRef.current = false;

    if (!forceRefresh) {
      const cached = altClientCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        setAltItems(cached.items);
        setAltTotal(cached.items.length);
        setAltCompleted(cached.items.length);
        setAltFetching(false);
        setAltError(null);
        return;
      }
    }

    const controller = new AbortController();
    const curResolved = resolvedRef.current;
    const seedItems: MusicAlternativeResult[] =
      !forceRefresh && curResolved
        ? [
            {
              sourceId: curResolved.sourceId,
              sourceName: curResolved.sourceName,
              ok: true,
              quality: curResolved.actualQuality,
              format: curResolved.format,
              sizeBytes: curResolved.sizeBytes,
              latencyMs: curResolved.latencyMs,
              host: getHostFromUrl(curResolved.url),
              note: curResolved.needsProxy ? '服务端代理' : '当前使用中',
              playUrl: curResolved.playUrl,
              rawUrl: curResolved.url,
              needsProxy: curResolved.needsProxy,
              corsOk: curResolved.corsOk,
              spec: curResolved.spec,
            },
          ]
        : [];

    setAltItems(seedItems);
    setAltTotal(0);
    setAltCompleted(0);
    setAltFetching(true);
    setAltError(null);

    musicApi
      .streamAlternatives(currentTrack, {
        quality: preferredQuality,
        refresh: forceRefresh,
        signal: controller.signal,
        onStart: ({ total }) => {
          if (controller.signal.aborted) return;
          setAltTotal(total);
        },
        onItem: (item, completed, total) => {
          if (controller.signal.aborted) return;
          if (total > 0) setAltTotal(total);
          setAltCompleted(completed);
          setAltItems(prev => {
            const idx = prev.findIndex(x => x.sourceId === item.sourceId);
            if (idx >= 0) {
              const next = prev.slice();
              next[idx] = item;
              return next;
            }
            return [...prev, item];
          });
        },
      })
      .then(finalItems => {
        if (controller.signal.aborted) return;
        altClientCache.set(cacheKey, {
          expiresAt: Date.now() + ALT_CLIENT_CACHE_TTL_MS,
          items: finalItems,
        });
        if (altClientCache.size > 24) {
          const oldest = altClientCache.keys().next().value;
          if (oldest) altClientCache.delete(oldest);
        }
        setAltTotal(finalItems.length);
        setAltCompleted(finalItems.length);
        setAltFetching(false);
      })
      .catch(err => {
        if (controller.signal.aborted) return;
        setAltFetching(false);
        setAltError(err instanceof Error ? err.message : '探测失败');
      });

    return () => {
      controller.abort();
    };
  }, [nowPlayingOpen, nowPlayingTab, currentTrack, preferredQuality, altRefreshNonce]);

  const { okAltItems, failedAltItems } = useMemo(() => {
    const ok: MusicAlternativeResult[] = [];
    const failed: MusicAlternativeResult[] = [];
    for (const item of altItems) {
      if (item.ok) ok.push(item);
      else failed.push(item);
    }
    const activeId = resolved?.sourceId;
    if (activeId) {
      const idx = ok.findIndex(x => x.sourceId === activeId);
      if (idx > 0) {
        const [picked] = ok.splice(idx, 1);
        ok.unshift(picked);
      }
    }
    return { okAltItems: ok, failedAltItems: failed };
  }, [altItems, resolved?.sourceId]);

  // 相似推荐（仅切到「相似推荐」Tab 时拉取）
  const {
    data: similarData,
    isLoading: similarLoading,
    refetch: refetchSimilar,
    isFetching: similarFetching,
  } = useQuery({
    queryKey: ['music', 'similar', currentTrack?.id],
    queryFn: () => musicApi.getSimilarTracks(currentTrack!, { limit: 18 }),
    enabled: Boolean(nowPlayingOpen && nowPlayingTab === 'similar' && currentTrack),
    staleTime: 20 * 60_000,
  });

  const lyricsLines = lyricsData?.lines ?? [];
  const activeLyricIdx = useMemo(() => {
    if (lyricsLines.length === 0) return -1;
    const posMs = positionSec * 1000 + 250;
    let idx = -1;
    for (let i = 0; i < lyricsLines.length; i++) {
      if (lyricsLines[i].timeMs <= posMs) idx = i;
      else break;
    }
    return idx;
  }, [lyricsLines, positionSec]);

  useEffect(() => {
    if (!nowPlayingOpen || nowPlayingTab !== 'lyrics') return;
    if (isMobilePortrait && mobileStage !== 'lyrics') return;
    activeLineRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [activeLyricIdx, isMobilePortrait, mobileStage, nowPlayingOpen, nowPlayingTab]);

  // 移动端打开队列抽屉时自动定位到当前播放曲目
  useEffect(() => {
    if (!nowPlayingOpen || !isMobilePortrait || nowPlayingTab !== 'queue') return;
    const timer = window.setTimeout(() => {
      activeQueueRef.current?.scrollIntoView({ behavior: 'auto', block: 'center' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [isMobilePortrait, nowPlayingOpen, nowPlayingTab, queueIndex]);

  const mOwner = musicOwner();
  const offlineVersion = useSyncExternalStore(
    subscribeMusicOffline,
    getMusicOfflineVersion,
    getMusicOfflineVersion,
  );
  const musicDlTasks = useSyncExternalStore(
    musicDownloadQueue.subscribe,
    musicDownloadQueue.getSnapshot,
    musicDownloadQueue.getSnapshot,
  );
  const [currentTrackOffline, setCurrentTrackOffline] = useState(false);

  useEffect(() => {
    if (!currentTrack?.id) {
      setCurrentTrackOffline(false);
      return;
    }
    let active = true;
    void musicOfflineStore
      .getEntry('offline', currentTrack.id, mOwner)
      .then(entry => {
        if (active) setCurrentTrackOffline(Boolean(entry));
      })
      .catch(() => {
        if (active) setCurrentTrackOffline(false);
      });
    return () => {
      active = false;
    };
  }, [currentTrack?.id, mOwner, offlineVersion]);

  if (!nowPlayingOpen || !currentTrack) return null;

  const curDlTask = musicDlTasks.find(t => t.owner === mOwner && t.track.id === currentTrack.id);
  const curDlBusy = curDlTask?.status === 'downloading' || curDlTask?.status === 'queued';
  const handleToggleOfflineCurrent = () => {
    if (currentTrackOffline) return;
    if (curDlBusy) {
      musicDownloadQueue.cancel(currentTrack.id, mOwner);
    } else {
      musicDownloadQueue.enqueueTrack(currentTrack, preferredQuality, mOwner);
    }
  };

  const pct = durationSec > 0 ? Math.min(100, (positionSec / durationSec) * 100) : 0;
  const liked = isFavorite(currentTrack.id);
  const isSpinning = status === 'playing';
  const isHiRes = Boolean(resolved?.spec?.isHiRes || resolved?.actualQuality === 'Hi-Res');
  const isFlac =
    isHiRes || resolved?.actualQuality === 'FLAC' || resolved?.format === 'FLAC';
  const specCompact = formatMusicAudioSpec(resolved?.spec, { compact: true });
  const specFull = formatMusicAudioSpec(resolved?.spec);
  const eqLabel = dspBadgeLabel;
  const sleepLabel = sleepAfterTrack
    ? '放完本首'
    : sleepAt
      ? `${Math.max(1, Math.ceil((sleepAt - Date.now()) / 60_000))} 分钟`
      : '定时';
  const sleepShortLabel = sleepAfterTrack
    ? '本首后'
    : sleepAt
      ? `${Math.max(1, Math.ceil((sleepAt - Date.now()) / 60_000))}分`
      : '定时';
  const repeatLabel =
    repeatMode === 'one' ? '单曲循环' : repeatMode === 'shuffle' ? '随机播放' : '列表循环';
  const mobileSheet = isMobilePortrait && nowPlayingTab !== 'lyrics' ? nowPlayingTab : null;
  const activeLyric =
    activeLyricIdx >= 0
      ? lyricsLines[activeLyricIdx]
      : lyricsLines.length > 0
        ? lyricsLines[0]
        : null;
  const queueBadgeText = queue.length > 999 ? '999+' : String(queue.length);
  const mobileBackdropCover = currentTrack.cover && !backdropFailed ? currentTrack.cover : null;

  const handleScrub = (e: MouseEvent<HTMLDivElement>) => {
    if (!durationSec) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    seek(durationSec * ratio);
  };

  const handleVolClick = (e: MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setVolume(ratio);
  };

  const handleOpenArtistFromOverlay = (artist: MusicArtistRef) => {
    closeNowPlaying();
    navigate(buildMusicArtistUrl(artist));
  };

  const handleOpenAlbumFromOverlay = () => {
    if (!currentTrack.album) return;
    closeNowPlaying();
    navigate(
      buildMusicAlbumUrl({
        platform: currentTrack.platform,
        id:
          currentTrack.albumMid ||
          (currentTrack.albumId !== undefined ? String(currentTrack.albumId) : undefined),
        title: currentTrack.album,
        artist: currentTrack.artist,
      }),
    );
  };

  const handlePickAlternative = (item: MusicAlternativeResult) => {
    if (!item.ok) return;
    if (item.playUrl && item.rawUrl) {
      void switchSource(item.sourceId, {
        url: item.rawUrl,
        playUrl: item.playUrl,
        sourceId: item.sourceId,
        sourceName: item.sourceName,
        requestedQuality: preferredQuality,
        actualQuality: item.quality || preferredQuality.toUpperCase(),
        format: item.format || 'AUDIO',
        sizeBytes: item.sizeBytes ?? null,
        latencyMs: item.latencyMs,
        needsProxy: Boolean(item.needsProxy),
        corsOk: item.corsOk,
        spec: item.spec,
      });
    } else {
      void switchSource(item.sourceId);
    }
  };

  const renderSimilarPanel = () => (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain pr-1">
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6c707a]">
        <span className="truncate">基于《{currentTrack.title}》的多路召回推荐</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={roamingLoading}
            onClick={() => void startRoaming({ seedTrack: currentTrack })}
            className="inline-flex items-center gap-1 rounded-md border border-[#d9a441]/35 bg-[#d9a441]/10 px-2.5 py-1 text-[11px] font-medium text-[#d9a441] transition-colors hover:bg-[#d9a441]/18 disabled:opacity-50"
          >
            {roamingLoading ? (
              <Loader2 className="h-3 w-3 animate-spin" />
            ) : (
              <Radio className="h-3 w-3" strokeWidth={1.6} />
            )}
            <span>以此歌开启漫游</span>
          </button>
          <button
            type="button"
            onClick={() => void refetchSimilar()}
            disabled={similarFetching}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[#9b9fa8] hover:bg-white/6 hover:text-[#ededf0]"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${similarFetching ? 'animate-spin' : ''}`}
              strokeWidth={1.5}
            />
            <span>换一批</span>
          </button>
        </div>
      </div>
      {similarLoading ? (
        <div className="flex flex-1 items-center justify-center gap-2 py-12 text-sm text-[#6c707a]">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>正在多路召回相似曲目…</span>
        </div>
      ) : (similarData?.tracks ?? []).length === 0 ? (
        <div className="flex flex-1 items-center justify-center py-12 text-sm text-[#6c707a]">
          暂未找到相似曲目，可点击「换一批」重试
        </div>
      ) : (
        (similarData?.tracks ?? []).map((item, idx) => {
          const isCur = item.id === currentTrack.id;
          return (
            <button
              key={`${item.id}-${idx}`}
              type="button"
              onClick={() =>
                playQueue(
                  similarData?.tracks ?? [item],
                  idx,
                  `相似推荐 · ${currentTrack.title}`,
                )
              }
              className={`flex shrink-0 items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors ${
                isCur ? 'bg-[#1f232e]' : 'hover:bg-white/5'
              }`}
            >
              <MusicCover src={item.cover} alt={item.title} className="h-9 w-9 rounded-md" />
              <div className="min-w-0 flex-1">
                <div
                  className={`truncate text-[13px] font-medium ${
                    isCur ? 'text-[#d9a441]' : 'text-[#ededf0]'
                  }`}
                >
                  {item.title}
                </div>
                <div className="mt-0.5 flex items-center gap-2 truncate text-xs text-[#6c707a]">
                  <span className="truncate">
                    <MusicArtistLinks
                      artist={item.artist}
                      artists={item.artists}
                      platform={item.platform}
                      onArtistClick={handleOpenArtistFromOverlay}
                      asSpan
                    />
                  </span>
                  {item.reason && (
                    <span className="shrink-0 rounded bg-white/5 px-1.5 py-0.5 text-[10px] text-[#9b9fa8]">
                      {item.reason}
                    </span>
                  )}
                </div>
              </div>
              <span className="font-mono text-xs tabular-nums text-[#6c707a]">
                {formatMusicTime(item.durationSec)}
              </span>
            </button>
          );
        })
      )}
    </div>
  );

  const renderQueuePanel = () => (
    <div className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto overscroll-contain pr-1">
      {queue.map((item, idx) => {
        const isCur = idx === queueIndex;
        return (
          <button
            key={`${item.id}-${idx}`}
            ref={isCur ? activeQueueRef : undefined}
            type="button"
            aria-current={isCur ? 'true' : undefined}
            onClick={() =>
              isPreview && isCur
                ? togglePlay()
                : playQueue(queue, idx, queueContext, { keepRoaming: roamingMode !== 'off' })
            }
            className={`flex h-12 shrink-0 items-center gap-3 rounded-lg px-2.5 text-left transition-colors ${
              isCur ? 'bg-[#1f232e]' : 'hover:bg-white/5'
            }`}
          >
            <span
              className={`w-6 text-right font-mono text-[11px] tabular-nums ${
                isCur ? 'text-[#d9a441]' : 'text-[#6c707a]'
              }`}
            >
              {idx + 1}
            </span>
            <MusicCover src={item.cover} alt={item.title} className="h-8 w-8 rounded-md" />
            <div className="min-w-0 flex-1">
              <div
                className={`truncate text-[13px] font-medium ${
                  isCur ? 'text-[#d9a441]' : 'text-[#ededf0]'
                }`}
              >
                {item.title}
              </div>
              <div className="truncate text-xs text-[#6c707a]">
                <MusicArtistLinks
                  artist={item.artist}
                  artists={item.artists}
                  platform={item.platform}
                  onArtistClick={handleOpenArtistFromOverlay}
                  asSpan
                />
              </div>
            </div>
            <span className="font-mono text-xs tabular-nums text-[#6c707a]">
              {formatMusicTime(item.durationSec)}
            </span>
          </button>
        );
      })}
    </div>
  );

  const renderSourcesPanel = () => (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain pr-1">
      <div className="mb-1 flex items-center justify-between gap-2 text-xs text-[#6c707a]">
        <span className="flex min-w-0 items-center gap-1.5 truncate">
          {altFetching ? (
            <>
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#d9a441]" />
              <span className="truncate">
                {altTotal > 0
                  ? `正在实时探测 ${altCompleted}/${altTotal} · 已发现 ${okAltItems.length} 个可用音源`
                  : '正在并发探测各音源音频头与体积…'}
              </span>
            </>
          ) : altError ? (
            <span className="truncate text-[#e5484d]">{altError}</span>
          ) : (
            <span className="truncate">
              {altTotal > 0
                ? `共探测 ${altTotal} 个音源 · ${okAltItems.length} 个可用，自动过滤试听切片与提示音`
                : '实时探测当前已启用的音源，自动过滤试听切片与提示音'}
            </span>
          )}
        </span>
        <button
          type="button"
          onClick={refetchAlts}
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[#9b9fa8] hover:bg-white/6 hover:text-[#ededf0]"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${altFetching ? 'animate-spin' : ''}`} strokeWidth={1.5} />
          <span>重新探测</span>
        </button>
      </div>
      {altFetching && altItems.length === 0 ? (
        <div className="flex flex-1 items-center justify-center gap-2 py-12 text-sm text-[#6c707a]">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>正在并发校验各音源音频头与体积…</span>
        </div>
      ) : (
        <>
          {okAltItems.map(item => {
            const isSelected = resolved?.sourceId === item.sourceId;
            return (
              <button
                key={item.sourceId}
                type="button"
                onClick={() => handlePickAlternative(item)}
                className={`flex w-full shrink-0 items-center justify-between rounded-[10px] border px-3.5 py-3 text-left transition-colors ${
                  isSelected
                    ? 'border-[#d9a441] bg-[#1f232e]'
                    : 'border-white/8 bg-[#171a22] hover:border-white/16'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 text-[13px] font-medium text-[#ededf0]">
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        item.quality === 'Hi-Res' || item.spec?.isHiRes
                          ? 'ncm-dot-gold'
                          : item.quality === 'FLAC'
                            ? 'ncm-dot-green'
                            : 'ncm-dot-gold'
                      }`}
                    />
                    <span className="truncate">{item.sourceName}</span>
                    {item.quality && (
                      <span
                        className={`font-mono text-[11px] ${
                          item.quality === 'Hi-Res' || item.spec?.isHiRes
                            ? 'ncm-text-gold'
                            : item.quality === 'FLAC'
                              ? 'ncm-text-green'
                              : 'ncm-text-gold'
                        }`}
                      >
                        {item.quality}
                      </span>
                    )}
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] tabular-nums text-[#6c707a]">
                    {[
                      formatMusicAudioSpec(item.spec),
                      formatAudioSize(item.sizeBytes),
                      item.host,
                      item.note,
                      `${item.latencyMs} ms`,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                </div>
                <span
                  className={`ml-3 shrink-0 text-xs ${
                    isSelected ? 'ncm-text-gold' : 'text-[#9b9fa8]'
                  }`}
                >
                  {isSelected ? '使用中' : '切换'}
                </span>
              </button>
            );
          })}

          {failedAltItems.length > 0 && (
            <>
              <div className="mt-1 px-1 text-[11px] text-[#6c707a]">
                暂不可用 ({failedAltItems.length})
              </div>
              {failedAltItems.map(item => (
                <div
                  key={item.sourceId}
                  className="flex w-full shrink-0 cursor-not-allowed items-center justify-between rounded-[10px] border border-white/6 bg-[#13151c] px-3.5 py-2.5 text-left opacity-55"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-[13px] font-medium text-[#ededf0]">
                      <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#e5484d]" />
                      <span className="truncate">{item.sourceName}</span>
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] tabular-nums text-[#6c707a]">
                      {[item.note, `${item.latencyMs} ms`].filter(Boolean).join(' · ')}
                    </div>
                  </div>
                  <span className="ml-3 shrink-0 text-xs text-[#6c707a]">不可用</span>
                </div>
              ))}
            </>
          )}
        </>
      )}
    </div>
  );

  const backdropNode = mobileBackdropCover ? (
    <div className="ncm-backdrop" aria-hidden="true">
      <img
        src={mobileBackdropCover}
        alt=""
        decoding="async"
        referrerPolicy="no-referrer"
        onError={() => setBackdropFailed(true)}
      />
    </div>
  ) : null;

  if (isMobilePortrait) {
    const mobileSheetMeta =
      mobileSheet === 'queue'
        ? { title: `播放队列 (${queue.length})`, sub: `来自${queueContext}` }
        : mobileSheet === 'sources'
          ? { title: '音源切换', sub: altTotal > 0 ? `已探测 ${altCompleted}/${altTotal}` : '' }
          : mobileSheet === 'similar'
            ? { title: '相似推荐', sub: '多路召回' }
            : null;

    return (
      <section
        ref={panelRef}
        tabIndex={isPreview ? -1 : undefined}
        role="dialog"
        aria-modal="true"
        aria-label="沉浸式音乐播放界面"
        className={`pv-now is-mobile-ncm safe-top safe-bottom fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#0d0f14] text-[#ededf0] ${
          mobileStage === 'lyrics' ? 'ncm-mode-lyrics' : ''
        } ${isSpinning ? 'ncm-is-playing' : 'ncm-is-paused'}`}
      >
        {backdropNode}

        {/* 移动端极简顶栏（自动兼容旧版 iOS 壳悬浮「线路」按钮） */}
        <header className="ncm-header relative z-10 flex h-12 shrink-0 items-center justify-between gap-2">
          <button
            type="button"
            data-tv-dismiss=""
            onClick={closeNowPlaying}
            aria-label="收起播放页"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/88 transition-colors active:scale-92 hover:bg-white/10"
          >
            <ChevronDown className="h-6 w-6" strokeWidth={1.85} />
          </button>

          <div className="flex min-w-0 flex-1 flex-col items-center justify-center px-1 text-center">
            {mobileStage === 'vinyl' ? (
              <div className="flex max-w-full items-center gap-1.5">
                {roamingMode !== 'off' && (
                  <span className="ncm-roam-pill inline-flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[10px] font-medium">
                    <Radio className="h-2.5 w-2.5 animate-pulse" strokeWidth={1.8} />
                    <span>漫游</span>
                  </span>
                )}
                {resolved && (
                  <button
                    type="button"
                    onClick={() => setNowPlayingTab('sources')}
                    title={`${resolved.actualQuality}${specFull ? ` · ${specFull}` : ''} · ${resolved.sourceName}`}
                    className="ncm-head-pill inline-flex h-7 max-w-full items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 font-mono text-[11px] leading-none tabular-nums"
                  >
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        isHiRes ? 'ncm-dot-gold' : isFlac ? 'ncm-dot-green' : 'ncm-dot-gold'
                      }`}
                    />
                    <span className={`shrink-0 font-semibold ${isHiRes ? 'ncm-text-gold' : 'text-white/92'}`}>
                      {resolved.actualQuality}
                    </span>
                    <span className="min-w-0 truncate text-white/68">{resolved.sourceName}</span>
                  </button>
                )}
              </div>
            ) : (
              <div className="flex min-w-0 max-w-full flex-col items-center">
                <strong className="w-full truncate text-[15px] font-semibold leading-tight text-white">
                  {currentTrack.title}
                </strong>
                <span className="mt-0.5 w-full truncate text-[11px] text-white/58">
                  {currentTrack.artist}
                  {currentTrack.album ? ` · ${currentTrack.album}` : ''}
                </span>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setMobileStage(prev => (prev === 'vinyl' ? 'lyrics' : 'vinyl'))}
            aria-label={mobileStage === 'vinyl' ? '切换至全屏歌词' : '返回黑胶唱片'}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-white/85 transition-colors active:scale-92 hover:bg-white/10"
          >
            {mobileStage === 'vinyl' ? (
              <Music2 className="h-[19px] w-[19px]" strokeWidth={1.75} />
            ) : (
              <Disc3 className="h-[20px] w-[20px]" strokeWidth={1.75} />
            )}
          </button>
        </header>

        {/* 中央舞台：黑胶主态 ↔ 全屏歌词态 */}
        <div className="ncm-stage relative z-10 min-h-0 flex-1 overflow-hidden">
          {/* 1) 黑胶唱片主态 */}
          <div
            aria-hidden={mobileStage !== 'vinyl'}
            className="ncm-vinyl-view absolute inset-0 flex flex-col items-center justify-between px-6 pb-2 pt-1"
          >
            {/* 磨砂光环大黑胶 + 顶部金属唱臂 */}
            <div
              role="button"
              tabIndex={mobileStage === 'vinyl' ? 0 : -1}
              aria-label="点击唱片展开全屏歌词"
              onClick={() => setMobileStage('lyrics')}
              onKeyDown={e => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  setMobileStage('lyrics');
                }
              }}
              className="ncm-turntable flex w-full shrink-0 cursor-pointer items-end justify-center"
            >
              <div className="ncm-disc-stage relative">
                {/* 顶部锚定金属唱臂 */}
                <svg
                  className="ncm-tonearm pointer-events-none"
                  viewBox="0 0 112 150"
                  aria-hidden="true"
                >
                  <defs>
                    <linearGradient id="cbNcmArmMetal" x1="0" y1="0" x2="1" y2="1">
                      <stop offset="0%" stopColor="#f2f3f5" />
                      <stop offset="48%" stopColor="#b8bcc6" />
                      <stop offset="100%" stopColor="#e4e6ea" />
                    </linearGradient>
                    <radialGradient id="cbNcmPivotGrad" cx="45%" cy="35%" r="65%">
                      <stop offset="0%" stopColor="#ffffff" />
                      <stop offset="48%" stopColor="#c9cdd6" />
                      <stop offset="100%" stopColor="#5d6270" />
                    </radialGradient>
                  </defs>
                  <circle cx="26" cy="14" r="18" fill="rgba(0,0,0,0.45)" />
                  <circle cx="26" cy="14" r="16" fill="#23262f" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
                  <circle cx="26" cy="14" r="10.5" fill="url(#cbNcmPivotGrad)" />
                  <circle cx="26" cy="14" r="4" fill="#3a3f4a" />
                  <path
                    d="M26 14 L30 78 Q31 94 42 105 L56 118"
                    fill="none"
                    stroke="rgba(0,0,0,0.42)"
                    strokeWidth="7.2"
                    strokeLinecap="round"
                    transform="translate(1,2)"
                  />
                  <path
                    d="M26 14 L30 78 Q31 94 42 105 L56 118"
                    fill="none"
                    stroke="url(#cbNcmArmMetal)"
                    strokeWidth="5.6"
                    strokeLinecap="round"
                  />
                  <path
                    d="M26 14 L30 78 Q31 94 42 105 L56 118"
                    fill="none"
                    stroke="rgba(255,255,255,0.68)"
                    strokeWidth="1.2"
                    strokeLinecap="round"
                  />
                  <rect
                    x="24"
                    y="64"
                    width="10"
                    height="7"
                    rx="2"
                    transform="rotate(-3 29 67)"
                    fill="#4b505d"
                    stroke="rgba(255,255,255,0.24)"
                    strokeWidth="0.7"
                  />
                  <g transform="translate(59,122) rotate(44)">
                    <rect
                      x="-13"
                      y="-6.5"
                      width="24"
                      height="13"
                      rx="3"
                      fill="#22252f"
                      stroke="rgba(255,255,255,0.34)"
                      strokeWidth="0.9"
                    />
                    <rect x="-8" y="-3.5" width="14" height="7" rx="1.2" fill="#e6e8ec" opacity="0.88" />
                    <rect x="6" y="-2" width="6" height="4" rx="1" fill="#d9a441" />
                  </g>
                </svg>

                {/* 磨砂玻璃外环 + 大比例黑胶唱盘 */}
                <div className="ncm-disc-halo">
                  <div
                    className="ncm-disc"
                    style={{
                      animation: 'cbVinylSpin 24s linear infinite',
                      animationPlayState: isSpinning ? 'running' : 'paused',
                    }}
                  >
                    <div className="ncm-disc-cover">
                      <MusicCover
                        src={currentTrack.cover}
                        alt={currentTrack.title}
                        className="h-full w-full rounded-full border-0"
                      />
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* 精简 1~2 行歌词预览 */}
            <button
              type="button"
              tabIndex={mobileStage === 'vinyl' ? 0 : -1}
              onClick={() => setMobileStage('lyrics')}
              className="ncm-lyric-peek w-full rounded-xl px-2 py-1.5 text-center transition-colors hover:bg-white/5"
            >
              {lyricsLoading ? (
                <div className="text-[13px] text-white/50">正在加载歌词…</div>
              ) : activeLyric ? (
                <>
                  <div className="truncate text-[14.5px] font-medium leading-snug text-white/92">
                    {activeLyric.text}
                  </div>
                  {activeLyric.translation ? (
                    <div className="mt-0.5 truncate text-[12px] text-white/48">
                      {activeLyric.translation}
                    </div>
                  ) : (
                    <div className="mt-0.5 text-[10.5px] text-white/32">
                      轻点展开全屏歌词
                    </div>
                  )}
                </>
              ) : (
                <div className="text-[13px] text-white/46">暂无同步歌词 · 轻点查看</div>
              )}
            </button>

            {/* 网易云 v9 下沉式歌曲信息行 + 右侧红心 */}
            <div className="w-full space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-[21px] font-bold leading-tight tracking-[-0.02em] text-white">
                    {currentTrack.title}
                  </h2>
                  <p className="mt-1 flex min-w-0 items-center truncate text-[13px] text-white/60">
                    <span className="truncate">
                      <MusicArtistLinks
                        artist={currentTrack.artist}
                        artists={currentTrack.artists}
                        platform={currentTrack.platform}
                        onArtistClick={handleOpenArtistFromOverlay}
                      />
                      {currentTrack.album && (
                        <>
                          <span className="mx-1 opacity-55">·</span>
                          <button
                            type="button"
                            tabIndex={mobileStage === 'vinyl' ? 0 : -1}
                            onClick={handleOpenAlbumFromOverlay}
                            className="inline hover:text-white"
                          >
                            {currentTrack.album}
                          </button>
                        </>
                      )}
                    </span>
                    {currentTrack.album && (
                      <ChevronRight className="ml-0.5 h-3.5 w-3.5 shrink-0 opacity-60" />
                    )}
                  </p>
                  {status === 'error' && error && (
                    <p className="mt-1 truncate text-xs text-[#ff6b72]">{error}</p>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    tabIndex={mobileStage === 'vinyl' ? 0 : -1}
                    onClick={handleToggleOfflineCurrent}
                    aria-label={
                      currentTrackOffline
                        ? '已离线缓存'
                        : curDlBusy
                          ? '取消离线下载'
                          : '离线下载本曲'
                    }
                    title={
                      currentTrackOffline
                        ? '已离线缓存'
                        : curDlBusy
                          ? `下载中 ${Math.round(curDlTask?.percent ?? 0)}%`
                          : '离线下载到本机'
                    }
                    className={`inline-flex h-10 w-10 items-center justify-center rounded-full transition-colors hover:bg-white/8 active:scale-92 ${
                      currentTrackOffline
                        ? 'text-[#4cc38a]'
                        : curDlBusy
                          ? 'text-[#d9a441]'
                          : 'text-white/80'
                    }`}
                  >
                    {curDlBusy ? (
                      <Loader2 className="h-[20px] w-[20px] animate-spin" strokeWidth={1.8} />
                    ) : currentTrackOffline ? (
                      <Check className="h-[21px] w-[21px]" strokeWidth={2} />
                    ) : (
                      <Download className="h-[20px] w-[20px]" strokeWidth={1.75} />
                    )}
                  </button>
                  <button
                    type="button"
                    tabIndex={mobileStage === 'vinyl' ? 0 : -1}
                    onClick={() => void toggleFavorite(currentTrack)}
                    aria-label={liked ? '取消喜欢' : '喜欢'}
                    aria-pressed={liked}
                    className={`ncm-heart-btn inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white/85 transition-colors hover:bg-white/8 active:scale-92 ${
                      liked ? 'is-liked' : ''
                    }`}
                  >
                    <Heart className="h-[23px] w-[23px]" strokeWidth={1.75} />
                  </button>
                </div>
              </div>

              {/* 轻量化无边框 4 图标行（取代中部 4-Tab 药丸框） */}
              <div className="grid grid-cols-4 gap-1 pt-0.5">
                <button
                  type="button"
                  tabIndex={mobileStage === 'vinyl' ? 0 : -1}
                  onClick={() => setNowPlayingTab('sources')}
                  className="ncm-util-btn"
                >
                  {resolved && (
                    <span className={`ncm-util-badge ${localSourceKind || (isFlac && !isHiRes) ? 'is-flac' : ''}`}>
                      {localSourceKind === 'offline'
                        ? '已离线'
                        : localSourceKind === 'streamCache'
                          ? '已缓存'
                          : resolved.actualQuality}
                    </span>
                  )}
                  <Radio className="h-[19px] w-[19px]" strokeWidth={1.7} />
                  <span>音源</span>
                </button>

                <button
                  type="button"
                  tabIndex={mobileStage === 'vinyl' ? 0 : -1}
                  onClick={openSoundPanel}
                  className={`ncm-util-btn ${dspActive ? 'is-active' : ''}`}
                >
                  <Sliders className="h-[19px] w-[19px]" strokeWidth={1.7} />
                  <span className="max-w-full truncate px-0.5">
                    {dspActive ? eqLabel : '音效'}
                  </span>
                </button>

                <button
                  type="button"
                  tabIndex={mobileStage === 'vinyl' ? 0 : -1}
                  onClick={() => setNowPlayingTab('similar')}
                  className="ncm-util-btn"
                >
                  <Sparkles className="h-[19px] w-[19px]" strokeWidth={1.7} />
                  <span>相似</span>
                </button>

                <button
                  type="button"
                  tabIndex={mobileStage === 'vinyl' ? 0 : -1}
                  onClick={cycleSleepOption}
                  className={`ncm-util-btn ${sleepAt || sleepAfterTrack ? 'is-active' : ''}`}
                >
                  <Clock className="h-[19px] w-[19px]" strokeWidth={1.7} />
                  <span>{sleepShortLabel}</span>
                </button>
              </div>
            </div>
          </div>

          {/* 2) 全屏沉浸滚动歌词态 */}
          <div
            aria-hidden={mobileStage !== 'lyrics'}
            className="ncm-lyrics-view absolute inset-0 flex flex-col px-6 pb-2 pt-1"
          >
            <div
              ref={lyricsBoxRef}
              className="ncm-lyrics-scroll flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain"
            >
              {lyricsLoading ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-sm text-white/55">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在加载歌词…</span>
                </div>
              ) : lyricsLines.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 text-sm text-white/55">
                  <span>暂无同步歌词</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      tabIndex={mobileStage === 'lyrics' ? 0 : -1}
                      onClick={() => setMobileStage('vinyl')}
                      className="ncm-mini-pill"
                    >
                      返回黑胶
                    </button>
                    <button
                      type="button"
                      tabIndex={mobileStage === 'lyrics' ? 0 : -1}
                      onClick={() => setNowPlayingTab('queue')}
                      className="ncm-mini-pill"
                    >
                      查看队列
                    </button>
                  </div>
                </div>
              ) : (
                lyricsLines.map((line, i) => {
                  const isActive = i === activeLyricIdx;
                  return (
                    <button
                      key={`${line.timeMs}-${i}`}
                      ref={isActive ? activeLineRef : undefined}
                      type="button"
                      tabIndex={mobileStage === 'lyrics' ? 0 : -1}
                      onClick={() => seek(line.timeMs / 1000)}
                      className={`ncm-lyric-line rounded-xl px-2 py-1 text-center ${
                        isActive ? 'is-active' : ''
                      }`}
                    >
                      <div className="ncm-lyric-main">{line.text}</div>
                      {line.translation && (
                        <div className="ncm-lyric-sub">{line.translation}</div>
                      )}
                    </button>
                  );
                })
              )}
            </div>

            <div className="flex shrink-0 items-center justify-between pt-1.5">
              <button
                type="button"
                tabIndex={mobileStage === 'lyrics' ? 0 : -1}
                onClick={() => setMobileStage('vinyl')}
                className="ncm-mini-pill"
              >
                <Disc3 className="h-3.5 w-3.5" strokeWidth={1.8} />
                <span>返回黑胶</span>
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  tabIndex={mobileStage === 'lyrics' ? 0 : -1}
                  onClick={() => void toggleFavorite(currentTrack)}
                  aria-label={liked ? '取消喜欢' : '喜欢'}
                  className={`ncm-mini-pill ncm-heart-btn ${liked ? 'is-liked' : ''}`}
                >
                  <Heart className="h-3.5 w-3.5" strokeWidth={1.8} />
                  <span>{liked ? '已喜欢' : '喜欢'}</span>
                </button>
                <button
                  type="button"
                  tabIndex={mobileStage === 'lyrics' ? 0 : -1}
                  onClick={() => setNowPlayingTab('sources')}
                  className="ncm-mini-pill"
                >
                  <span>{resolved ? resolved.actualQuality : '音源'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 底部播控栏：极简进度条 + 绝对居中 5 等分对称播控 */}
        <footer className="ncm-footer relative z-10 shrink-0 px-6 pb-3 pt-1.5">
          <div className="flex flex-col gap-0.5">
            {isPreview ? (
              <MusicSeekBar />
            ) : (
              <div onClick={handleScrub} className="flex h-5 w-full cursor-pointer items-center">
                <div className="h-[2.5px] w-full overflow-hidden rounded-full bg-white/18">
                  <div className="h-full bg-white/92" style={{ width: `${pct}%` }} />
                </div>
              </div>
            )}
            <div className="flex items-center justify-between font-mono text-[10.5px] tabular-nums text-white/46">
              <span>{formatMusicTime(positionSec)}</span>
              <span>{formatMusicTime(durationSec)}</span>
            </div>
          </div>

          <div className="ncm-transport mt-2 grid grid-cols-5 items-center justify-items-center">
            <button
              type="button"
              aria-label={repeatLabel}
              onClick={cycleRepeatMode}
              className="ncm-tr-btn text-white/75"
            >
              {repeatMode === 'one' ? (
                <Repeat1 className="h-5 w-5" strokeWidth={1.8} />
              ) : repeatMode === 'shuffle' ? (
                <Shuffle className="h-5 w-5" strokeWidth={1.8} />
              ) : (
                <Repeat className="h-5 w-5" strokeWidth={1.8} />
              )}
            </button>

            <button
              type="button"
              onClick={prevTrack}
              aria-label="上一首"
              className="ncm-tr-btn text-white/92"
            >
              <SkipBack className="h-[25px] w-[25px] fill-current" strokeWidth={1.5} />
            </button>

            <button
              type="button"
              onClick={togglePlay}
              aria-label={status === 'playing' ? '暂停' : '播放'}
              className="ncm-play-btn inline-flex h-[60px] w-[60px] items-center justify-center rounded-full bg-[#f7f7f9] text-[#0d0f14] transition-transform active:scale-93"
            >
              {status === 'loading' ? (
                <Loader2 className="h-6 w-6 animate-spin" strokeWidth={2.2} />
              ) : status === 'playing' ? (
                <Pause className="h-6 w-6 fill-current" strokeWidth={1.5} />
              ) : (
                <Play className="ml-0.5 h-6 w-6 fill-current" strokeWidth={1.5} />
              )}
            </button>

            <button
              type="button"
              onClick={nextTrack}
              aria-label="下一首"
              className="ncm-tr-btn text-white/92"
            >
              <SkipForward className="h-[25px] w-[25px] fill-current" strokeWidth={1.5} />
            </button>

            <button
              type="button"
              onClick={() => setNowPlayingTab('queue')}
              aria-label={`播放队列，共 ${queue.length} 首`}
              className="ncm-tr-btn relative text-white/75"
            >
              {queue.length > 0 && (
                <span className="ncm-queue-badge">{queueBadgeText}</span>
              )}
              <ListMusic className="h-[22px] w-[22px]" strokeWidth={1.8} />
            </button>
          </div>
        </footer>

        {/* 底部弹出抽屉（队列 / 音源切换 / 相似推荐） */}
        {mobileSheet && mobileSheetMeta && (
          <div
            className="ncm-sheet-backdrop fixed inset-0 z-20 flex items-end"
            onClick={e => {
              if (e.target === e.currentTarget) setNowPlayingTab('lyrics');
            }}
          >
            <div
              role="dialog"
              aria-modal="true"
              aria-label={mobileSheetMeta.title}
              className="ncm-sheet flex w-full flex-col overflow-hidden"
            >
              <div className="mx-auto mt-2.5 h-1 w-9 shrink-0 rounded-full bg-white/22" />
              <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/8 px-4 pb-2.5 pt-2">
                <div className="flex min-w-0 items-baseline gap-2">
                  <h3 className="truncate text-[15px] font-semibold text-white">
                    {mobileSheetMeta.title}
                  </h3>
                  {mobileSheetMeta.sub && (
                    <span className="truncate text-[11px] text-white/48">
                      {mobileSheetMeta.sub}
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {mobileSheet === 'queue' && (
                    <button
                      type="button"
                      onClick={stopAndClear}
                      className="rounded-full border border-white/12 bg-white/6 px-2.5 py-1 text-[11px] font-medium text-white/75 transition-colors hover:bg-white/12 hover:text-white"
                    >
                      停止播放
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="关闭抽屉"
                    onClick={() => setNowPlayingTab('lyrics')}
                    className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-white/65 hover:bg-white/10 hover:text-white"
                  >
                    <X className="h-4 w-4" strokeWidth={1.8} />
                  </button>
                </div>
              </div>
              <div className="ncm-sheet-body flex min-h-0 flex-1 flex-col px-3 pt-2.5">
                {mobileSheet === 'queue' && renderQueuePanel()}
                {mobileSheet === 'sources' && renderSourcesPanel()}
                {mobileSheet === 'similar' && renderSimilarPanel()}
              </div>
            </div>
          </div>
        )}

        <style>{`
          @keyframes cbVinylSpin {
            from { transform: rotate(0deg); }
            to { transform: rotate(360deg); }
          }
        `}</style>
      </section>
    );
  }

  return (
    <section
      ref={panelRef}
      tabIndex={isPreview ? -1 : undefined}
      role="dialog"
      aria-modal="true"
      aria-label="沉浸式音乐播放界面"
      className="pv-now safe-top safe-bottom fixed inset-0 z-50 flex flex-col overflow-hidden bg-[#0d0f14] text-[#ededf0]"
    >
      {backdropNode}

      {/* 顶部单栏：收起 + 上下文 + 音源徽标 */}
      <header className="relative z-10 flex h-14 shrink-0 items-center justify-between border-b border-white/8 px-4 sm:px-6">
        <button
          type="button"
          data-tv-dismiss=""
          onClick={closeNowPlaying}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
        >
          <ChevronDown className="h-4 w-4" strokeWidth={1.5} />
          <span>收起播放页</span>
        </button>

        <div className="flex min-w-0 items-center gap-2.5 text-xs text-[#9b9fa8]">
          {roamingMode !== 'off' && (
            <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border border-[#d9a441]/30 bg-[#d9a441]/10 px-2 text-[11px] font-medium text-[#d9a441]">
              <Radio className="h-3 w-3 animate-pulse" strokeWidth={1.75} />
              <span>漫游续播中</span>
            </span>
          )}
          <span className="hidden truncate sm:inline">来自{queueContext}</span>
          {resolved && (
            <button
              type="button"
              onClick={() => setNowPlayingTab('sources')}
              title={`${resolved.actualQuality}${specFull ? ` · ${specFull}` : ''} · ${resolved.sourceName}（点击切换当前曲目音源）`}
              className="inline-flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border border-white/8 bg-[#13151c] px-2 font-mono text-[11px] leading-none tabular-nums text-[#9b9fa8] transition-colors hover:border-white/16 hover:text-[#ededf0]"
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  isHiRes ? 'bg-[#d9a441]' : isFlac ? 'bg-[#4cc38a]' : 'bg-[#d9a441]'
                }`}
              />
              <span
                className={`shrink-0 whitespace-nowrap font-medium ${
                  isHiRes ? 'text-[#d9a441]' : 'text-[#ededf0]'
                }`}
              >
                {resolved.actualQuality}
              </span>
              {specCompact && (
                <span className="hidden shrink-0 text-[10px] text-[#9b9fa8] sm:inline">
                  {specCompact}
                </span>
              )}
              <span className="max-w-[110px] truncate">{resolved.sourceName}</span>
            </button>
          )}
        </div>
      </header>

      {/* 中间主体：左黑胶唱盘 / 右歌词·队列·音源切换 */}
      <div className="pv-now-body relative z-10 mx-auto grid min-h-0 w-full max-w-[1280px] flex-1 grid-cols-1 items-center gap-6 overflow-hidden px-5 py-6 md:grid-cols-[minmax(280px,0.95fr)_minmax(0,1.15fr)] md:gap-12 md:px-10">
        {/* 左侧：物理质感黑胶唱机 */}
        <div className="pv-now-record flex flex-col items-center gap-5">
          <div className="relative grid h-[220px] w-[220px] place-items-center sm:h-[296px] sm:w-[296px]">
            <div
              className="relative grid h-[196px] w-[196px] place-items-center rounded-full border border-white/10 shadow-[0_18px_48px_rgba(0,0,0,0.55)] sm:h-[268px] sm:w-[268px]"
              style={{
                background:
                  'conic-gradient(from 25deg, transparent 0deg, rgba(255,255,255,0.06) 28deg, transparent 56deg, transparent 180deg, rgba(255,255,255,0.04) 210deg, transparent 240deg), repeating-radial-gradient(circle at center, #111216 0 2.5px, #1a1c22 2.5px 3.2px, #111216 3.2px 6px)',
                animation: 'cbVinylSpin 26s linear infinite',
                animationPlayState: isSpinning ? 'running' : 'paused',
              }}
            >
              <div className="relative h-[88px] w-[88px] overflow-hidden rounded-full border-2 border-[#0b0c10] sm:h-[118px] sm:w-[118px]">
                <MusicCover
                  src={currentTrack.cover}
                  alt={currentTrack.title}
                  className="h-full w-full rounded-full border-0"
                />
                <div className="absolute left-1/2 top-1/2 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/25 bg-[#14161c]" />
              </div>
            </div>

            {/* 金属唱臂 */}
            <svg
              viewBox="0 0 112 176"
              aria-hidden="true"
              className="pointer-events-none absolute -right-1 -top-1.5 h-[132px] w-[84px] transition-transform duration-300 sm:h-[176px] sm:w-[112px]"
              style={{
                transformOrigin: '70% 15%',
                transform: isSpinning ? 'rotate(2deg)' : 'rotate(-20deg)',
                transitionTimingFunction: 'cubic-bezier(0.22, 1, 0.36, 1)',
              }}
            >
              <circle cx="78" cy="26" r="14" fill="#181b22" stroke="rgba(255,255,255,0.14)" strokeWidth="1" />
              <circle cx="78" cy="26" r="6" fill="#2c303b" stroke="rgba(255,255,255,0.22)" strokeWidth="1" />
              <path
                d="M78 26 L78 96 Q78 118 60 134 L48 145"
                fill="none"
                stroke="#c8ccd4"
                strokeWidth="3"
                strokeLinecap="round"
              />
              <path
                d="M78 26 L78 96 Q78 118 60 134 L48 145"
                fill="none"
                stroke="rgba(255,255,255,0.45)"
                strokeWidth="0.8"
                strokeLinecap="round"
              />
              <rect
                x="35"
                y="138"
                width="18"
                height="9"
                rx="2"
                transform="rotate(-42 44 142)"
                fill="#242834"
                stroke="rgba(255,255,255,0.24)"
                strokeWidth="0.8"
              />
              <circle cx="38" cy="149" r="1.8" fill="#d9a441" />
            </svg>
          </div>

          <div className="max-w-[340px] text-center">
            <h2 className="truncate text-xl font-medium tracking-[-0.015em] text-[#ededf0]">
              {currentTrack.title}
            </h2>
            <p className="mt-1 truncate text-[13px] text-[#9b9fa8]">
              <MusicArtistLinks
                artist={currentTrack.artist}
                artists={currentTrack.artists}
                platform={currentTrack.platform}
                onArtistClick={handleOpenArtistFromOverlay}
              />
              {currentTrack.album && (
                <>
                  <span className="mx-1.5 opacity-60">·</span>
                  <button
                    type="button"
                    title={`查看专辑：${currentTrack.album}`}
                    onClick={handleOpenAlbumFromOverlay}
                    className="inline cursor-pointer transition-colors hover:text-[#ededf0] hover:underline"
                  >
                    {currentTrack.album}
                  </button>
                </>
              )}
            </p>
            {status === 'error' && error && (
              <p className="mt-2 text-xs text-[#e5484d]">{error}</p>
            )}
          </div>
        </div>

        {/* 右侧：歌词 / 队列 / 音源切换 */}
        <div className="pv-now-panel flex h-full min-h-0 flex-col">
          <div className="mb-4 flex shrink-0 items-center justify-between gap-3">
            <div className="inline-flex gap-1 rounded-[10px] border border-white/8 bg-[#13151c] p-1">
              {(
                [
                  ['lyrics', '歌词'],
                  ['similar', '相似推荐'],
                  ['queue', `队列 (${queue.length})`],
                  ['sources', '音源切换'],
                ] as const
              ).map(([tabId, label]) => (
                <button
                  key={tabId}
                  type="button"
                  aria-pressed={nowPlayingTab === tabId}
                  onClick={() => setNowPlayingTab(tabId)}
                  className={`h-7 rounded-md px-3 text-xs font-medium transition-colors ${
                    nowPlayingTab === tabId
                      ? 'bg-[#1f232e] text-[#ededf0] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]'
                      : 'text-[#9b9fa8] hover:text-[#ededf0]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <span className="hidden font-mono text-[11px] tabular-nums text-[#6c707a] sm:inline">
              {resolved
                ? [
                    resolved.format,
                    specFull,
                    formatAudioSize(resolved.sizeBytes),
                    `${resolved.latencyMs} ms`,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                : ''}
            </span>
          </div>

          {/* 歌词面板 */}
          {nowPlayingTab === 'lyrics' && (
            <div
              ref={lyricsBoxRef}
              className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto py-4 pr-2"
              style={{
                maskImage:
                  'linear-gradient(to bottom, transparent 0%, #000 8%, #000 86%, transparent 100%)',
                WebkitMaskImage:
                  'linear-gradient(to bottom, transparent 0%, #000 8%, #000 86%, transparent 100%)',
              }}
            >
              {lyricsLoading ? (
                <div className="flex flex-1 items-center justify-center gap-2 text-sm text-[#6c707a]">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>正在加载歌词…</span>
                </div>
              ) : lyricsLines.length === 0 ? (
                <div className="flex flex-1 items-center justify-center text-sm text-[#6c707a]">
                  {isPreview ? (
                    <div className="pv-no-lyrics">
                      <span>暂无同步歌词</span>
                      <button type="button" onClick={() => setNowPlayingTab('queue')}>查看播放队列</button>
                    </div>
                  ) : '暂无同步歌词'}
                </div>
              ) : (
                lyricsLines.map((line, i) => {
                  const isActive = i === activeLyricIdx;
                  return (
                    <button
                      key={`${line.timeMs}-${i}`}
                      ref={isActive ? activeLineRef : undefined}
                      type="button"
                      onClick={() => seek(line.timeMs / 1000)}
                      className={`rounded-lg px-2 py-1 text-left transition-colors hover:bg-white/5 ${
                        isActive
                          ? 'text-[18px] font-medium text-[#ededf0] sm:text-[19px]'
                          : 'text-[15px] text-[#6c707a] hover:text-[#9b9fa8]'
                      }`}
                    >
                      <div>{line.text}</div>
                      {line.translation && (
                        <div
                          className={`mt-0.5 text-[13px] font-normal ${
                            isActive ? 'text-[#9b9fa8]' : 'text-[#6c707a]/80'
                          }`}
                        >
                          {line.translation}
                        </div>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}

          {/* 相似推荐面板 */}
          {nowPlayingTab === 'similar' && renderSimilarPanel()}

          {/* 队列面板 */}
          {nowPlayingTab === 'queue' && renderQueuePanel()}

          {/* 音源切换面板 */}
          {nowPlayingTab === 'sources' && renderSourcesPanel()}
        </div>
      </div>

      {/* 底部唯一一套完整播控栏 */}
      <footer className="relative z-10 shrink-0 border-t border-white/8 px-5 py-3.5 sm:px-10 sm:py-4">
        <div className="mx-auto flex max-w-[1280px] flex-col gap-3">
          {/* 进度条 */}
          <div className="flex items-center gap-3">
            <span className="w-10 font-mono text-xs tabular-nums text-[#6c707a]">
              {formatMusicTime(positionSec)}
            </span>
            {isPreview ? <MusicSeekBar /> : (
              <div onClick={handleScrub} className="flex h-5 flex-1 cursor-pointer items-center">
                <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                  <div className="h-full bg-[#d9a441]" style={{ width: `${pct}%` }} />
                </div>
              </div>
            )}
            <span className="w-10 text-right font-mono text-xs tabular-nums text-[#6c707a]">
              {formatMusicTime(durationSec)}
            </span>
          </div>

          {/* 播控行：左 模式/音效/定时 | 中 上一首/播放/下一首 | 右 喜欢/音量 */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1 sm:gap-2">
              <button
                type="button"
                aria-label={repeatLabel}
                onClick={cycleRepeatMode}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                {repeatMode === 'one' ? (
                  <Repeat1 className="h-4 w-4" strokeWidth={1.5} />
                ) : repeatMode === 'shuffle' ? (
                  <Shuffle className="h-4 w-4" strokeWidth={1.5} />
                ) : (
                  <Repeat className="h-4 w-4" strokeWidth={1.5} />
                )}
                <span className="hidden sm:inline">{repeatLabel}</span>
              </button>
              <button
                type="button"
                onClick={openSoundPanel}
                title={`打开音质与音效工作台（当前：${eqLabel}）`}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors hover:bg-white/6 ${
                  dspActive
                    ? 'text-[#d9a441]'
                    : 'text-[#9b9fa8] hover:text-[#ededf0]'
                }`}
              >
                <Sliders className="h-4 w-4" strokeWidth={1.5} />
                <span className="hidden sm:inline">{eqLabel}</span>
              </button>
              <button
                type="button"
                onClick={cycleSleepOption}
                title={isPreview ? `定时关闭 · ${sleepLabel}` : '定时关闭'}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors hover:bg-white/6 ${
                  sleepAt || sleepAfterTrack
                    ? 'text-[#d9a441]'
                    : 'text-[#9b9fa8] hover:text-[#ededf0]'
                }`}
              >
                <Clock className="h-4 w-4" strokeWidth={1.5} />
                <span className="hidden sm:inline">{sleepLabel}</span>
              </button>
            </div>

            <div className="flex items-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={prevTrack}
                title="上一首"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                <SkipBack className="h-[18px] w-[18px]" strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={togglePlay}
                title={status === 'playing' ? '暂停' : '播放'}
                className="pv-music-toggle inline-flex h-10 w-10 items-center justify-center rounded-full bg-[#ededf0] text-[#0b0c10] transition-opacity hover:opacity-90 active:scale-95"
              >
                {status === 'loading' ? (
                  <Loader2 className="h-[18px] w-[18px] animate-spin" strokeWidth={2} />
                ) : status === 'playing' ? (
                  <Pause className="h-[18px] w-[18px] fill-current" strokeWidth={1.5} />
                ) : (
                  <Play className="ml-0.5 h-[18px] w-[18px] fill-current" strokeWidth={1.5} />
                )}
              </button>
              <button
                type="button"
                onClick={nextTrack}
                title="下一首"
                className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                <SkipForward className="h-[18px] w-[18px]" strokeWidth={1.5} />
              </button>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2">
              {localSourceKind && (
                <span className="hidden rounded-md border border-[#4cc38a]/30 bg-[#4cc38a]/12 px-2 py-0.5 text-[11px] font-medium text-[#4cc38a] sm:inline-flex">
                  {localSourceKind === 'offline' ? '本机离线' : '本机缓存'}
                </span>
              )}
              <button
                type="button"
                onClick={handleToggleOfflineCurrent}
                title={
                  currentTrackOffline
                    ? '已离线缓存'
                    : curDlBusy
                      ? `下载中 ${Math.round(curDlTask?.percent ?? 0)}%（点击取消）`
                      : '离线下载本曲'
                }
                className={`inline-flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-white/6 ${
                  currentTrackOffline
                    ? 'text-[#4cc38a]'
                    : curDlBusy
                      ? 'text-[#d9a441]'
                      : 'text-[#9b9fa8] hover:text-[#ededf0]'
                }`}
              >
                {curDlBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.7} />
                ) : currentTrackOffline ? (
                  <Check className="h-4 w-4" strokeWidth={2} />
                ) : (
                  <Download className="h-4 w-4" strokeWidth={1.5} />
                )}
              </button>
              <button
                type="button"
                onClick={() => void toggleFavorite(currentTrack)}
                title={liked ? '取消喜欢' : '喜欢'}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
              >
                <Heart
                  className={`h-4 w-4 ${liked ? 'fill-[#e5484d] text-[#e5484d]' : ''}`}
                  strokeWidth={1.5}
                />
              </button>
              <div className="hidden items-center gap-1.5 sm:inline-flex">
                <button
                  type="button"
                  onClick={toggleMute}
                  title={muted ? '取消静音' : '静音'}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[#9b9fa8] transition-colors hover:bg-white/6 hover:text-[#ededf0]"
                >
                  {muted || volume === 0 ? (
                    <VolumeX className="h-4 w-4" strokeWidth={1.5} />
                  ) : (
                    <Volume2 className="h-4 w-4" strokeWidth={1.5} />
                  )}
                </button>
                <div
                  onClick={handleVolClick}
                  title="调节音量"
                  className="flex h-5 w-20 cursor-pointer items-center"
                >
                  <div className="h-[3px] w-full overflow-hidden rounded-full bg-white/12">
                    <div
                      className="h-full bg-[#9b9fa8]"
                      style={{ width: `${muted ? 0 : Math.round(volume * 100)}%` }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </footer>

      <style>{`
        @keyframes cbVinylSpin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </section>
  );
}
