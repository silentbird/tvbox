import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  ExternalLink,
  FastForward,
  Globe,
  Layers,
  Loader2,
  MessageSquareText,
  Play,
  RefreshCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Wrench,
  X,
} from 'lucide-react';
import { api, proxyImageUrl, tmdbImageUrl } from '../lib/api';
import { buildAbsoluteUrl, formatDuration, getExternalPlayerLinks } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  formatEpisodeCardTitle,
  matchEpisodeRef,
  resolveEpisodeByRef,
  shouldNumberByOrder,
} from '../lib/tmdbMatcher';
import {
  buildRankContext,
  compareRankedSources,
  evaluateSourceRank,
  type SourceRankMeta,
} from '../lib/sourceRanking';
import { ArtPlayerView } from '../components/ArtPlayerView';
import { DanmakuModal } from '../components/DanmakuModal';
import { SkipConfigModal } from '../components/SkipConfigModal';
import type {
  DanmakuCandidate,
  DanmakuItem,
  DanmakuSearchAnime,
  DanmakuSettings,
  MediaProbeInfo,
  PlayResolveResponse,
  SkipConfig,
  StoredResolvedSource,
  SubtitleTrack,
  TMDBMediaType,
} from '../lib/types';

type PlaybackMode = 'direct' | 'browser' | 'remux' | 'videotoolbox';

const EMPTY_SUBS: SubtitleTrack[] = [];

let cachedHevcSupport: boolean | null = null;
function browserSupportsHevc(): boolean {
  if (cachedHevcSupport !== null) return cachedHevcSupport;
  if (typeof document === 'undefined') return true;
  const video = document.createElement('video');
  cachedHevcSupport =
    Boolean(video.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"')) ||
    Boolean(video.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"'));
  return cachedHevcSupport;
}

function canUseBrowserDirect(res: PlayResolveResponse | null): boolean {
  if (!res?.rawUrl) return false;
  if (res.hasCustomHeaders) return false;
  try {
    const u = new URL(res.rawUrl);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return false;
    // HTTPS 页面下浏览器会拦截 HTTP 视频流（Mixed Content），这类流直接走服务端代理
    if (window.location.protocol === 'https:' && u.protocol === 'http:') return false;
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch {
    return false;
  }
}

export function PlayPage() {
  const { siteKey = '', vodId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const fromDetail = Boolean((location.state as { fromDetail?: boolean } | null)?.fromDetail);

  const decodedSiteKey = decodeURIComponent(siteKey);
  const decodedVodId = decodeURIComponent(vodId);

  const sourceIdx = Math.max(0, Number(searchParams.get('source') ?? 0));
  const epIdx = Math.max(0, Number(searchParams.get('ep') ?? 0));

  // TMDB 上下文：优先读取 URL 透传参数；若旧入口未携带则自动用片名补全匹配
  const rawTmdbType = searchParams.get('tmdbType');
  const urlTmdbType: TMDBMediaType | null =
    rawTmdbType === 'movie' || rawTmdbType === 'tv' ? rawTmdbType : null;
  const parsedTmdbId = Number.parseInt(searchParams.get('tmdbId') || '', 10);
  const urlTmdbId = urlTmdbType && Number.isFinite(parsedTmdbId) ? parsedTmdbId : null;
  const urlTmdbSeason =
    urlTmdbType === 'tv' ? Math.max(1, Number.parseInt(searchParams.get('season') || '1', 10) || 1) : 1;

  const { data: detailData, isLoading: detailLoading } = useQuery({
    queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
    queryFn: () => api.spiderDetail(decodedSiteKey, decodedVodId),
    enabled: Boolean(decodedSiteKey && decodedVodId),
  });

  const { data: fallbackTmdbRes } = useQuery({
    queryKey: ['tmdb', 'match', 'play', decodedSiteKey, detailData?.info?.vod_name, detailData?.info?.vod_year],
    queryFn: () =>
      api.matchTmdb({
        siteKey: decodedSiteKey,
        vodName: detailData!.info.vod_name,
        year: detailData?.info?.vod_year,
        episodeCount: Math.max(1, ...(detailData?.info?.sources ?? []).map(s => s.episodes.length)),
        episodeNames: (
          detailData?.info?.sources[sourceIdx]?.episodes ??
          detailData?.info?.sources[0]?.episodes ??
          []
        ).map(ep => ep.name),
      }),
    enabled: Boolean(!urlTmdbId && detailData?.info?.vod_name),
    staleTime: 10 * 60_000,
  });

  const matchedMeta = fallbackTmdbRes?.metadata ?? null;
  const tmdbType: TMDBMediaType | null = urlTmdbType ?? matchedMeta?.mediaType ?? null;
  const tmdbId: number | null = urlTmdbId ?? matchedMeta?.tmdbID ?? null;
  const tmdbSeason =
    tmdbType === 'tv'
      ? urlTmdbId
        ? urlTmdbSeason
        : Math.max(1, matchedMeta?.season ?? 1)
      : 1;
  const seasonKey = tmdbType === 'tv' ? String(tmdbSeason) : '0';

  const backUrl =
    tmdbType && tmdbId
      ? `/tmdb/${tmdbType}/${tmdbId}${tmdbType === 'tv' ? `?season=${tmdbSeason}` : ''}`
      : `/detail/${encodeURIComponent(decodedSiteKey)}/${encodeURIComponent(decodedVodId)}`;

  const skipKey =
    tmdbType && tmdbId ? `tmdb:${tmdbType}:${tmdbId}:S${tmdbSeason}` : `${decodedSiteKey}_${decodedVodId}`;

  const { data: tmdbRes, isLoading: tmdbLoading } = useQuery({
    queryKey: ['tmdb', 'detail', tmdbType, tmdbId, tmdbSeason],
    queryFn: () => api.tmdbDetail(tmdbType!, tmdbId!, tmdbSeason),
    enabled: Boolean(urlTmdbType && urlTmdbId),
    staleTime: 10 * 60_000,
  });

  const { data: sourceCacheRes } = useQuery({
    queryKey: ['tmdb', 'sources', 'cache', tmdbType, tmdbId],
    queryFn: () => api.getSourceCache(tmdbType!, tmdbId!),
    enabled: Boolean(tmdbType && tmdbId),
    staleTime: 60_000,
  });

  const { data: serverSkipConfig } = useQuery({
    queryKey: ['player', 'skip', skipKey],
    queryFn: () => api.getSkipConfig(skipKey),
    enabled: Boolean(skipKey),
    staleTime: 60_000,
  });

  const tmdbMeta = tmdbRes?.metadata ?? matchedMeta ?? null;
  const crossSiteSources: Array<StoredResolvedSource & { rank: SourceRankMeta }> = useMemo(() => {
    const raw = sourceCacheRes?.entry?.seasons?.[seasonKey] ?? [];
    if (raw.length === 0) return [];
    const ctx = buildRankContext(tmdbType === 'movie' ? 'movie' : 'tv', tmdbMeta);
    return raw
      .map(s => {
        const rank = evaluateSourceRank(s.siteKey, s.siteName, s.vodInfo, ctx, 'balanced');
        const confidence: 'sure' | 'possible' = rank.isNonVideo ? 'possible' : s.confidence;
        return { ...s, confidence, rank };
      })
      .sort((a, b) =>
        compareRankedSources(
          { confidence: a.confidence, rank: a.rank },
          { confidence: b.confidence, rank: b.rank },
          'balanced',
        ),
      );
  }, [sourceCacheRes?.entry, seasonKey, tmdbType, tmdbMeta]);

  const [skipConfig, setSkipConfig] = useState<SkipConfig>({
    introSec: 0,
    outroSec: 0,
    autoNext: true,
  });
  const [showSkipModal, setShowSkipModal] = useState(false);
  const [showSiteSwitcher, setShowSiteSwitcher] = useState(false);
  const [nextCountdown, setNextCountdown] = useState<number | null>(null);
  const outroTriggeredRef = useRef(false);

  useEffect(() => {
    if (serverSkipConfig) {
      setSkipConfig(serverSkipConfig);
    }
  }, [serverSkipConfig]);

  const handleSaveSkipConfig = useCallback(
    async (patch: Partial<SkipConfig>) => {
      const updated = await api.saveSkipConfig(skipKey, patch);
      setSkipConfig(updated);
      await queryClient.invalidateQueries({ queryKey: ['player', 'skip', skipKey] });
    },
    [skipKey, queryClient],
  );

  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
  });

  const { data: serverDanmakuSettings } = useQuery({
    queryKey: ['danmaku', 'settings'],
    queryFn: api.getDanmakuSettings,
    staleTime: 60_000,
  });

  const { data: watchStatusSettings } = useQuery({
    queryKey: ['watchlist', 'settings'],
    queryFn: api.getWatchStatusSettings,
    staleTime: 60_000,
  });

  const { data: favoritesData } = useQuery({
    queryKey: ['favorites'],
    queryFn: () => api.getFavorites(),
    staleTime: 30_000,
  });

  const autoWatchingFiredRef = useRef<string>('');
  const autoWatchedFiredRef = useRef<string>('');

  const [danmakuSettings, setDanmakuSettings] = useState<DanmakuSettings>({
    enabled: true,
    opacity: 0.85,
    fontSize: 22,
    speed: 7,
    area: 50,
    apiBase: '',
    activeSourceId: 'auto',
    customSources: [],
    bindings: {},
  });
  const [danmakuItems, setDanmakuItems] = useState<DanmakuItem[]>([]);
  const [danmakuSourceLabel, setDanmakuSourceLabel] = useState<string | null>(null);
  const [danmakuCandidates, setDanmakuCandidates] = useState<DanmakuCandidate[]>([]);
  const [activeDanmakuCandidateId, setActiveDanmakuCandidateId] = useState<string | null>(null);
  const [danmakuNotice, setDanmakuNotice] = useState<string | null>(null);
  const [danmakuUsedBinding, setDanmakuUsedBinding] = useState(false);
  const [danmakuLoading, setDanmakuLoading] = useState(false);
  const [showDanmakuModal, setShowDanmakuModal] = useState(false);
  const [selectedParseName, setSelectedParseName] = useState<string>('');
  const danmakuEnabledRef = useRef<boolean>(true);
  danmakuEnabledRef.current = danmakuSettings.enabled;
  const danmakuReqSeqRef = useRef(0);

  useEffect(() => {
    if (serverDanmakuSettings) {
      setDanmakuSettings(serverDanmakuSettings);
    }
  }, [serverDanmakuSettings]);

  const handleUpdateDanmakuSettings = useCallback(
    (patch: Partial<DanmakuSettings>) => {
      setDanmakuSettings(prev => {
        const next = { ...prev, ...patch };
        void api
          .updateDanmakuSettings(patch)
          .then(() => queryClient.invalidateQueries({ queryKey: ['danmaku', 'settings'] }))
          .catch(() => {
            // ignore
          });
        return next;
      });
    },
    [queryClient],
  );

  const info = detailData?.info;
  const siteName = config?.sites.find(s => s.key === decodedSiteKey)?.name || decodedSiteKey;
  const currentSource = info?.sources[sourceIdx];
  const currentEpisode = currentSource?.episodes[epIdx];
  const currentSourceFlag = currentSource?.flag ?? '';
  const currentEpisodeUrl = currentEpisode?.url ?? '';
  const currentEpisodeName = currentEpisode?.name ?? '';

  const [resolved, setResolved] = useState<PlayResolveResponse | null>(null);
  const [resolvedEpKey, setResolvedEpKey] = useState<string>('');
  const [probeInfo, setProbeInfo] = useState<MediaProbeInfo | null>(null);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);

  const [mode, setMode] = useState<PlaybackMode>('browser');
  const [activeUrl, setActiveUrl] = useState<string>('');
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [transcodeOffset, setTranscodeOffset] = useState<number>(0);
  const [switchingMode, setSwitchingMode] = useState(false);
  const [playerNotice, setPlayerNotice] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [triedAutoFallback, setTriedAutoFallback] = useState(false);
  const [copied, setCopied] = useState(false);

  const currentProgressRef = useRef<number>(0);
  const knownDurationRef = useRef<number>(0);
  const transcodeOffsetRef = useRef<number>(0);
  transcodeOffsetRef.current = transcodeOffset;
  const modeRef = useRef<PlaybackMode>('browser');
  modeRef.current = mode;
  const activeJobIdRef = useRef<string | null>(null);
  activeJobIdRef.current = activeJobId;
  const triedAutoTranscodeRef = useRef(false);
  const sourceListRef = useRef<HTMLDivElement | null>(null);
  const activeSourceBtnRef = useRef<HTMLButtonElement | null>(null);
  const activeEpisodeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [sourceScrollState, setSourceScrollState] = useState({ left: false, right: false });

  const updateSourceScrollState = useCallback(() => {
    const el = sourceListRef.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setSourceScrollState(prev => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);

  const scrollSourceListBy = useCallback((delta: number) => {
    const el = sourceListRef.current;
    if (!el) return;
    el.scrollBy({ left: delta, behavior: 'smooth' });
  }, []);

  // 线路栏：自动居中定位到当前选中项 + 支持鼠标滚轮横向滚动 + 动态更新左右箭头状态
  useEffect(() => {
    const el = sourceListRef.current;
    if (!el) return;

    const rafId = requestAnimationFrame(() => {
      const activeBtn = activeSourceBtnRef.current;
      if (activeBtn) {
        const targetLeft = activeBtn.offsetLeft - (el.clientWidth - activeBtn.offsetWidth) / 2;
        el.scrollTo({ left: Math.max(0, targetLeft), behavior: 'smooth' });
      }
      updateSourceScrollState();
    });

    const handleWheel = (e: WheelEvent) => {
      if (el.scrollWidth <= el.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        el.scrollLeft += e.deltaY;
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    window.addEventListener('resize', updateSourceScrollState);
    return () => {
      cancelAnimationFrame(rafId);
      el.removeEventListener('wheel', handleWheel);
      window.removeEventListener('resize', updateSourceScrollState);
    };
  }, [sourceIdx, decodedSiteKey, decodedVodId, info?.sources.length, updateSourceScrollState]);

  // 选集列表：切换集数或进入播放页时自动定位到当前集
  useEffect(() => {
    const rafId = requestAnimationFrame(() => {
      activeEpisodeBtnRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    return () => cancelAnimationFrame(rafId);
  }, [epIdx, sourceIdx, decodedSiteKey, decodedVodId, currentSource?.episodes.length]);

  const initialTime = useMemo(() => {
    const h = detailData?.history;
    if (h && h.sourceIndex === sourceIdx && h.episodeIndex === epIdx && h.progress > 5) {
      // 已看完的剧集再次点开时从头播放，而不是跳到片尾结束处
      if (h.duration > 0 && h.progress >= h.duration * 0.95) {
        return 0;
      }
      return h.progress;
    }
    return 0;
  }, [detailData?.history, sourceIdx, epIdx]);

  useEffect(() => {
    const h = detailData?.history;
    if (h && h.sourceIndex === sourceIdx && h.episodeIndex === epIdx && h.duration > 0) {
      knownDurationRef.current = Math.max(knownDurationRef.current, h.duration);
    }
  }, [detailData?.history, sourceIdx, epIdx]);

  const stopCurrentTranscode = useCallback(async () => {
    const jobId = activeJobIdRef.current;
    if (jobId) {
      activeJobIdRef.current = null;
      setActiveJobId(null);
      try {
        await api.stopTranscode(jobId);
      } catch {
        // ignore
      }
    }
  }, []);

  useEffect(() => {
    const flushOnLeave = () => {
      const jobId = activeJobIdRef.current;
      if (jobId) {
        activeJobIdRef.current = null;
        navigator.sendBeacon?.(`/api/transcode/${encodeURIComponent(jobId)}/stop`);
      }
      if (info && currentSourceFlag && currentEpisodeName && currentProgressRef.current > 3) {
        const payload = {
          siteKey: decodedSiteKey,
          siteName,
          vodId: info.vod_id,
          vodName: tmdbMeta?.title || info.vod_name,
          vodPic: tmdbMeta?.posterPath
            ? `${(tmdbMeta.imageBase || 'https://image.tmdb.org').replace(/\/+$/, '')}/t/p/w342${tmdbMeta.posterPath}`
            : info.vod_pic,
          sourceIndex: sourceIdx,
          episodeIndex: epIdx,
          playFlag: currentSourceFlag,
          episodeName: currentEpisodeName,
          progress: currentProgressRef.current,
          duration: knownDurationRef.current,
          ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
        };
        navigator.sendBeacon?.(
          '/api/history',
          new Blob([JSON.stringify(payload)], { type: 'application/json' }),
        );
      }
    };
    window.addEventListener('pagehide', flushOnLeave);
    return () => {
      window.removeEventListener('pagehide', flushOnLeave);
      void stopCurrentTranscode();
    };
  }, [
    stopCurrentTranscode,
    info,
    tmdbMeta,
    tmdbType,
    tmdbId,
    tmdbSeason,
    decodedSiteKey,
    siteName,
    sourceIdx,
    epIdx,
    currentSourceFlag,
    currentEpisodeName,
  ]);

  // 解析当前剧集的播放地址（仅依赖稳定的 flag 与 url，避免 detail 刷新导致播放器中断重载）
  useEffect(() => {
    if (!currentSourceFlag || !currentEpisodeUrl) return;
    let cancelled = false;

    const run = async () => {
      await stopCurrentTranscode();
      setResolving(true);
      setResolveError(null);
      setPlayerNotice(null);
      setFatalError(null);
      setTriedAutoFallback(false);
      triedAutoTranscodeRef.current = false;
      setProbeInfo(null);
      setTranscodeOffset(0);
      transcodeOffsetRef.current = 0;
      currentProgressRef.current = 0;
      knownDurationRef.current = 0;
      setDanmakuItems([]);
      setDanmakuSourceLabel(null);
      setDanmakuCandidates([]);
      setActiveDanmakuCandidateId(null);
      setDanmakuNotice(null);
      setDanmakuUsedBinding(false);
      setResolvedEpKey('');
      setNextCountdown(null);
      outroTriggeredRef.current = false;
      setMode('browser');
      setActiveUrl('');

      const epKey = `${currentSourceFlag}|${currentEpisodeUrl}`;

      try {
        const res = await api.resolvePlay(
          decodedSiteKey,
          currentSourceFlag,
          currentEpisodeUrl,
          false,
          selectedParseName || undefined,
        );
        if (cancelled) return;
        setResolved(res);
        setResolvedEpKey(epKey);

        const startAutoTranscode = async (
          targetMode: 'remux' | 'videotoolbox',
          noticeText: string,
        ) => {
          triedAutoTranscodeRef.current = true;
          setSwitchingMode(true);
          setFatalError(null);
          setPlayerNotice(noticeText);
          try {
            await stopCurrentTranscode();
            const startAt = Math.floor(currentProgressRef.current || 0);
            const job = await api.startTranscode(res.sessionId, targetMode, startAt);
            if (cancelled) {
              void api.stopTranscode(job.jobId).catch(() => {});
              return;
            }
            setActiveJobId(job.jobId);
            setTranscodeOffset(startAt);
            transcodeOffsetRef.current = startAt;
            setMode(targetMode);
            setActiveUrl(job.playlistUrl);
          } catch (err) {
            if (!cancelled) {
              setFatalError(err instanceof Error ? err.message : '自动转封装/转码失败');
            }
          } finally {
            if (!cancelled) setSwitchingMode(false);
          }
        };

        // DASH 音视频分离流（如 B 站 MPD）浏览器原生无法直接播放，自动启用无损转封装
        if (res.streamType === 'dash') {
          await startAutoTranscode(
            'remux',
            '检测到 DASH 音视频分离流，已自动启用无损转封装为 HLS 播放',
          );
        } else if (canUseBrowserDirect(res)) {
          // 默认优先浏览器直连（省服务器带宽且避开服务端风控）；带自定义 Header / 本地代理流 / 混合内容则走服务端代理
          setMode('browser');
          setActiveUrl(res.rawUrl);
        } else {
          setMode('direct');
          setActiveUrl(res.proxyUrl);
        }

        // 后台异步探测格式：识别 DASH / HEVC 不兼容时自动切换，发现 MKV / AC3 / DTS 提示用户一键转封装
        void api
          .probePlay(res.sessionId)
          .then(probe => {
            if (cancelled) return;
            setProbeInfo(probe);
            if (probe.duration && probe.duration > 0) {
              knownDurationRef.current = Math.max(knownDurationRef.current, probe.duration);
            }
            const isDirectLike = modeRef.current === 'direct' || modeRef.current === 'browser';
            const isDashContainer = Boolean(probe.container?.toLowerCase().includes('dash'));
            const isHevc = probe.videoCodec === 'hevc' || probe.videoCodec === 'h265';

            if (isDirectLike && !triedAutoTranscodeRef.current && isDashContainer) {
              void startAutoTranscode(
                'remux',
                '检测到 DASH 音视频分离流，已自动启用无损转封装为 HLS 播放',
              );
              return;
            }
            if (isDirectLike && !triedAutoTranscodeRef.current && isHevc && !browserSupportsHevc()) {
              void startAutoTranscode(
                'videotoolbox',
                '当前浏览器不支持 HEVC (H.265) 原生解码，已自动转码为 H.264 播放',
              );
              return;
            }
            if (probe.recommendedMode !== 'direct' && probe.reason && isDirectLike) {
              setPlayerNotice(probe.reason);
            }
          })
          .catch(() => {
            // ignore
          });
      } catch (err) {
        if (!cancelled) {
          setResolveError(err instanceof Error ? err.message : '解析播放地址失败');
        }
      } finally {
        if (!cancelled) setResolving(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [decodedSiteKey, currentSourceFlag, currentEpisodeUrl, selectedParseName, stopCurrentTranscode]);

  const switchMode = useCallback(
    async (targetMode: PlaybackMode) => {
      if (!resolved) return;
      setSwitchingMode(true);
      setPlayerNotice(null);
      setFatalError(null);
      try {
        await stopCurrentTranscode();
        if (targetMode === 'direct') {
          setTranscodeOffset(0);
          transcodeOffsetRef.current = 0;
          setMode('direct');
          setActiveUrl(resolved.proxyUrl);
        } else if (targetMode === 'browser') {
          setTranscodeOffset(0);
          transcodeOffsetRef.current = 0;
          setMode('browser');
          setActiveUrl(resolved.rawUrl);
        } else {
          const startAt = Math.floor(currentProgressRef.current || initialTime || 0);
          const job = await api.startTranscode(resolved.sessionId, targetMode, startAt);
          setActiveJobId(job.jobId);
          setTranscodeOffset(startAt);
          transcodeOffsetRef.current = startAt;
          setMode(targetMode);
          setActiveUrl(job.playlistUrl);
        }
      } catch (err) {
        setFatalError(err instanceof Error ? err.message : '切换播放模式失败');
      } finally {
        setSwitchingMode(false);
      }
    },
    [resolved, stopCurrentTranscode, initialTime],
  );

  const handleFatalError = useCallback(
    (msg: string) => {
      // 默认浏览器直连若遇到跨域 CORS 或防盗链失败，自动回退一次服务端代理直连
      if (mode === 'browser' && !triedAutoFallback && resolved) {
        setTriedAutoFallback(true);
        setPlayerNotice('浏览器直连失败（可能存在跨域 CORS 或防盗链），已自动切换为服务端代理播放...');
        setMode('direct');
        setActiveUrl(resolved.proxyUrl);
        return;
      }
      // 代理/直连均无法原生解码时：针对 DASH 或当前浏览器不支持的 HEVC 自动兜底一次转封装/转码
      if ((mode === 'direct' || mode === 'browser') && !triedAutoTranscodeRef.current && resolved) {
        const isDash =
          resolved.streamType === 'dash' ||
          Boolean(probeInfo?.container?.toLowerCase().includes('dash'));
        const isHevc = probeInfo?.videoCodec === 'hevc' || probeInfo?.videoCodec === 'h265';
        if (isDash) {
          triedAutoTranscodeRef.current = true;
          void switchMode('remux');
          return;
        }
        if (isHevc && !browserSupportsHevc()) {
          triedAutoTranscodeRef.current = true;
          void switchMode('videotoolbox');
          return;
        }
      }
      // 反向兜底：手动切代理失败时如支持浏览器直连也自动试一次
      if (mode === 'direct' && !triedAutoFallback && canUseBrowserDirect(resolved)) {
        setTriedAutoFallback(true);
        setPlayerNotice('服务端代理被视频源拒绝，已自动切换为浏览器直连尝试播放...');
        setMode('browser');
        setActiveUrl(resolved!.rawUrl);
        return;
      }
      setFatalError(msg);
    },
    [mode, triedAutoFallback, resolved, probeInfo, switchMode],
  );

  const handleProgress = useCallback(
    (time: number, duration: number) => {
      const isTranscode = modeRef.current === 'remux' || modeRef.current === 'videotoolbox';
      const offset = isTranscode ? transcodeOffsetRef.current : 0;
      const effectiveTime = offset + time;
      const candidateDuration = duration > 0 ? offset + duration : 0;
      const effectiveDuration = Math.max(candidateDuration, knownDurationRef.current);

      currentProgressRef.current = effectiveTime;
      if (effectiveDuration > 0) {
        knownDurationRef.current = effectiveDuration;
      }

      if (!info || !currentSourceFlag || !currentEpisodeName) return;
      void api
        .saveHistory({
          siteKey: decodedSiteKey,
          siteName,
          vodId: info.vod_id,
          vodName: tmdbMeta?.title || info.vod_name,
          vodPic: tmdbMeta?.posterPath
            ? `${(tmdbMeta.imageBase || 'https://image.tmdb.org').replace(/\/+$/, '')}/t/p/w342${tmdbMeta.posterPath}`
            : info.vod_pic,
          sourceIndex: sourceIdx,
          episodeIndex: epIdx,
          playFlag: currentSourceFlag,
          episodeName: currentEpisodeName,
          progress: effectiveTime,
          duration: effectiveDuration,
          ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
        })
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['history'] });
        })
        .catch(() => {
          // ignore
        });
    },
    [
      info,
      tmdbMeta,
      tmdbType,
      tmdbId,
      tmdbSeason,
      currentSourceFlag,
      currentEpisodeName,
      decodedSiteKey,
      siteName,
      sourceIdx,
      epIdx,
      queryClient,
    ],
  );

  const hasPrev = epIdx > 0;
  const hasNext = Boolean(currentSource && epIdx + 1 < currentSource.episodes.length);

  const matchedFavorite = useMemo(() => {
    const list = favoritesData?.items ?? [];
    if (list.length === 0) return null;
    return (
      list.find(
        f =>
          (tmdbType && tmdbId && f.tmdbType === tmdbType && f.tmdbId === tmdbId) ||
          Boolean(info && f.siteKey === decodedSiteKey && f.vodId === info.vod_id),
      ) ?? null
    );
  }, [favoritesData?.items, tmdbType, tmdbId, info, decodedSiteKey]);

  const buildFavoriteBasePayload = useCallback(() => {
    if (!info) return null;
    const epCount = currentSource?.episodes.length ?? 1;
    const inferredMediaType = tmdbType ?? (epCount > 1 ? 'tv' : 'movie');
    return {
      siteKey: decodedSiteKey,
      siteName,
      vodId: info.vod_id,
      vodName: tmdbMeta?.title || info.vod_name,
      vodPic: tmdbMeta?.posterPath
        ? `${(tmdbMeta.imageBase || 'https://image.tmdb.org').replace(/\/+$/, '')}/t/p/w342${tmdbMeta.posterPath}`
        : info.vod_pic,
      vodRemarks: info.vod_remarks,
      mediaType: inferredMediaType,
      totalEpisodes:
        inferredMediaType === 'tv'
          ? tmdbMeta?.episodeCount ?? (epCount > 1 ? epCount : undefined)
          : undefined,
      ...(tmdbType && tmdbId
        ? { tmdbType, tmdbId, tmdbSeason: tmdbType === 'tv' ? tmdbSeason : undefined }
        : {}),
    };
  }, [info, currentSource?.episodes.length, tmdbType, decodedSiteKey, siteName, tmdbMeta, tmdbId, tmdbSeason]);

  const tryAutoMarkWatching = useCallback(() => {
    if (watchStatusSettings && !watchStatusSettings.autoMarkWatching) return;
    if (!matchedFavorite || matchedFavorite.status !== 'want') return;
    const key = `${decodedSiteKey}|${info?.vod_id ?? ''}|${tmdbType ?? ''}|${tmdbId ?? ''}`;
    if (autoWatchingFiredRef.current === key) return;
    const base = buildFavoriteBasePayload();
    if (!base) return;
    autoWatchingFiredRef.current = key;
    void api
      .upsertFavorite({ ...base, status: 'watching' })
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ['favorites'] });
        setPlayerNotice('已自动将本片从「想看」移入「正在追」');
      })
      .catch(() => {
        autoWatchingFiredRef.current = '';
      });
  }, [
    watchStatusSettings,
    matchedFavorite,
    decodedSiteKey,
    info?.vod_id,
    tmdbType,
    tmdbId,
    buildFavoriteBasePayload,
    queryClient,
  ]);

  const tryAutoMarkWatched = useCallback(() => {
    if (watchStatusSettings && !watchStatusSettings.autoMarkWatched) return;
    if (hasNext) return;
    // 若是剧集且 TMDB 已知总集数，仅当当前集已到最后一集（避免 1 集坏源误标整部剧已看）
    if (tmdbMeta?.mediaType === 'tv') {
      const expectedTotal = tmdbMeta.episodeCount ?? tmdbMeta.episodes.length;
      if (expectedTotal > 1 && epIdx + 1 < expectedTotal) return;
    }
    if (matchedFavorite?.status === 'watched') return;
    const key = `${decodedSiteKey}|${info?.vod_id ?? ''}|${epIdx}`;
    if (autoWatchedFiredRef.current === key) return;
    const base = buildFavoriteBasePayload();
    if (!base) return;
    autoWatchedFiredRef.current = key;
    void api
      .upsertFavorite({ ...base, status: 'watched' })
      .then(() => {
        void queryClient.invalidateQueries({ queryKey: ['favorites'] });
        setPlayerNotice(
          (tmdbMeta?.mediaType ?? (currentSource && currentSource.episodes.length > 1 ? 'tv' : 'movie')) ===
            'tv'
            ? '本季最后一集已播完，已自动标记为「已看」'
            : '本片已播完，已自动标记为「已看」',
        );
      })
      .catch(() => {
        autoWatchedFiredRef.current = '';
      });
  }, [
    watchStatusSettings,
    hasNext,
    tmdbMeta,
    epIdx,
    matchedFavorite?.status,
    decodedSiteKey,
    info?.vod_id,
    buildFavoriteBasePayload,
    queryClient,
    currentSource,
  ]);

  const goToEpisode = useCallback(
    (sIdx: number, eIdx: number) => {
      setSelectedParseName('');
      setNextCountdown(null);
      outroTriggeredRef.current = false;
      const next = new URLSearchParams(searchParams);
      next.set('source', String(sIdx));
      next.set('ep', String(eIdx));
      setSearchParams(next, { replace: true, state: location.state });
    },
    [searchParams, setSearchParams, location.state],
  );

  const switchToCrossSite = useCallback(
    (target: StoredResolvedSource, targetFlagIdx: number) => {
      const targetEps = target.vodInfo.sources[targetFlagIdx]?.episodes ?? [];
      const sameNameIdx = currentEpisodeName
        ? targetEps.findIndex(e => e.name === currentEpisodeName)
        : -1;
      const nextEpIdx =
        sameNameIdx >= 0 ? sameNameIdx : Math.min(epIdx, Math.max(0, targetEps.length - 1));
      const q = new URLSearchParams({
        source: String(targetFlagIdx),
        ep: String(nextEpIdx),
      });
      if (tmdbType && tmdbId) {
        q.set('tmdbType', tmdbType);
        q.set('tmdbId', String(tmdbId));
        if (tmdbType === 'tv') q.set('season', String(tmdbSeason));
      }
      setShowSiteSwitcher(false);
      navigate(
        `/play/${encodeURIComponent(target.siteKey)}/${encodeURIComponent(target.vodInfo.vod_id)}?${q.toString()}`,
        { replace: true, state: location.state },
      );
    },
    [currentEpisodeName, epIdx, tmdbType, tmdbId, tmdbSeason, navigate, location.state],
  );

  const switchToSourceIndex = useCallback(
    (nextSourceIdx: number) => {
      if (!info || !info.sources[nextSourceIdx]) return;
      const targetEps = info.sources[nextSourceIdx].episodes;
      // 尽量按同名集对齐
      const sameNameIdx = currentEpisode
        ? targetEps.findIndex(e => e.name === currentEpisode.name)
        : -1;
      const nextEpIdx = sameNameIdx >= 0 ? sameNameIdx : Math.min(epIdx, Math.max(0, targetEps.length - 1));
      goToEpisode(nextSourceIdx, nextEpIdx);
    },
    [info, currentEpisode, epIdx, goToEpisode],
  );

  const switchToNextSource = useCallback(() => {
    if (!info || info.sources.length <= 1) return;
    const nextIdx = (sourceIdx + 1) % info.sources.length;
    switchToSourceIndex(nextIdx);
  }, [info, sourceIdx, switchToSourceIndex]);

  // 1 秒心跳：检测进入片尾区间时启动 5 秒自动连播倒计时
  const handleTimeTick = useCallback(
    (time: number, duration: number) => {
      const isTranscode = modeRef.current === 'remux' || modeRef.current === 'videotoolbox';
      const offset = isTranscode ? transcodeOffsetRef.current : 0;
      const effectiveTime = offset + time;
      const effectiveDuration = Math.max(duration > 0 ? offset + duration : 0, knownDurationRef.current);
      currentProgressRef.current = effectiveTime;
      if (effectiveDuration > 0) {
        knownDurationRef.current = effectiveDuration;
      }

      if (effectiveTime >= 5) {
        tryAutoMarkWatching();
      }
      if (effectiveDuration > 60 && effectiveTime >= effectiveDuration * 0.95) {
        tryAutoMarkWatched();
      }

      if (
        skipConfig.autoNext &&
        skipConfig.outroSec > 0 &&
        hasNext &&
        !outroTriggeredRef.current &&
        effectiveDuration > skipConfig.outroSec + 15 &&
        effectiveDuration - effectiveTime <= skipConfig.outroSec
      ) {
        outroTriggeredRef.current = true;
        setNextCountdown(5);
      }
    },
    [skipConfig.autoNext, skipConfig.outroSec, hasNext, tryAutoMarkWatching, tryAutoMarkWatched],
  );

  const handleEnded = useCallback(() => {
    tryAutoMarkWatched();
    if (!hasNext || !skipConfig.autoNext) return;
    outroTriggeredRef.current = true;
    setNextCountdown(prev => (prev !== null ? prev : 5));
  }, [hasNext, skipConfig.autoNext, tryAutoMarkWatched]);

  // 5 秒倒计时自动切下一集
  useEffect(() => {
    if (nextCountdown === null) return;
    if (nextCountdown <= 0) {
      setNextCountdown(null);
      if (hasNext) {
        goToEpisode(sourceIdx, epIdx + 1);
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setNextCountdown(c => (c !== null ? c - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [nextCountdown, hasNext, goToEpisode, sourceIdx, epIdx]);

  // TMDB 分集匹配与标题/剧照格式化（用于右侧选集面板）
  const episodeGroupKey =
    info && tmdbMeta
      ? `${decodedSiteKey}|${info.vod_name}|${tmdbMeta.tmdbID}|S${tmdbSeason}`
      : '';
  const { data: epOverridesRes } = useQuery({
    queryKey: ['tmdb', 'episode-overrides', episodeGroupKey],
    queryFn: () => api.getEpisodeOverrides(episodeGroupKey),
    enabled: Boolean(episodeGroupKey),
    staleTime: 60_000,
  });

  const formattedEpisodes = useMemo(() => {
    const eps = currentSource?.episodes ?? [];
    const overrides = epOverridesRes?.overrides ?? {};
    const byOrder = shouldNumberByOrder(eps.map(e => e.name));
    return eps.map((ep, idx) => {
      const ref =
        overrides[ep.name] !== undefined
          ? overrides[ep.name]
          : matchEpisodeRef(ep.name, idx, byOrder, tmdbMeta);
      const tmdbEp = resolveEpisodeByRef(tmdbMeta, ref);
      const label = formatEpisodeCardTitle(ep.name, ref, tmdbEp);
      const still = tmdbImageUrl(tmdbMeta?.imageBase, tmdbEp?.stillPath, 'w185');
      return { ep, idx, label, tmdbEp, still };
    });
  }, [currentSource?.episodes, epOverridesRes?.overrides, tmdbMeta]);

  const currentEpisodeDisplay = formattedEpisodes[epIdx]?.label || currentEpisode?.name || '';
  useDocumentTitle(
    info
      ? [tmdbMeta?.title || info.vod_name, currentEpisodeDisplay].filter(Boolean).join(' ')
      : '正在播放',
  );
  const currentMatchedTmdbEp = formattedEpisodes[epIdx]?.tmdbEp ?? null;
  const currentDanmakuBinding = danmakuSettings.bindings?.[skipKey] ?? null;

  const runAutoDanmaku = useCallback(
    async (opts?: { sourceId?: string; ignoreBinding?: boolean; preferSiteDanmakuUrl?: string }) => {
      if (!info?.vod_name) return;
      const reqSeq = ++danmakuReqSeqRef.current;
      setDanmakuLoading(true);
      setDanmakuNotice(null);
      try {
        if (opts?.preferSiteDanmakuUrl) {
          try {
            const dm = await api.fetchDanmakuUrl(opts.preferSiteDanmakuUrl);
            if (reqSeq !== danmakuReqSeqRef.current) return;
            if (dm.items.length > 0) {
              setDanmakuItems(dm.items);
              setDanmakuSourceLabel('源站自带弹幕');
              setActiveDanmakuCandidateId(null);
              setDanmakuUsedBinding(false);
              return;
            }
          } catch {
            // 源站自带弹幕拉取失败时继续走弹幕库自动匹配
          }
        }

        const autoDm = await api.autoDanmaku({
          title: info.vod_name,
          episode: currentEpisodeName,
          episodeTitle: currentMatchedTmdbEp?.name,
          tmdbTitle: tmdbMeta?.title,
          originalTitle: tmdbMeta?.originalTitle,
          year: tmdbMeta?.releaseDate?.slice(0, 4) || info.vod_year,
          season: tmdbType === 'tv' ? tmdbSeason : undefined,
          episodeNumber: currentMatchedTmdbEp?.number,
          mediaType: tmdbType ?? undefined,
          episodeCount: currentSource?.episodes.length,
          bindingKey: skipKey,
          sourceId: opts?.sourceId,
          ignoreBinding: opts?.ignoreBinding,
        });
        if (reqSeq !== danmakuReqSeqRef.current) return;

        setDanmakuCandidates(autoDm.candidates ?? []);
        setDanmakuNotice(autoDm.notice ?? null);
        setDanmakuUsedBinding(Boolean(autoDm.usedBinding));
        if (autoDm.items.length > 0) {
          setDanmakuItems(autoDm.items);
          setDanmakuSourceLabel(autoDm.sourceLabel || '自动匹配弹幕');
          setActiveDanmakuCandidateId(autoDm.activeCandidateId ?? null);
        } else {
          setDanmakuItems([]);
          setDanmakuSourceLabel(null);
          setActiveDanmakuCandidateId(null);
        }
      } catch {
        // 弹幕加载失败不影响正常播放
      } finally {
        if (reqSeq === danmakuReqSeqRef.current) {
          setDanmakuLoading(false);
        }
      }
    },
    [
      info?.vod_name,
      info?.vod_year,
      currentEpisodeName,
      tmdbMeta?.title,
      tmdbMeta?.originalTitle,
      tmdbMeta?.releaseDate,
      tmdbType,
      tmdbSeason,
      currentMatchedTmdbEp?.name,
      currentMatchedTmdbEp?.number,
      currentSource?.episodes.length,
      skipKey,
    ],
  );

  // 独立触发开播自动匹配弹幕：等待当前集播放解析完成且 TMDB 元数据就绪（若有），不干扰视频播放
  const currentEpKey =
    currentSourceFlag && currentEpisodeUrl ? `${currentSourceFlag}|${currentEpisodeUrl}` : '';
  useEffect(() => {
    if (!currentEpKey || resolvedEpKey !== currentEpKey) return;
    if (!danmakuEnabledRef.current) return;
    if (tmdbType && tmdbId && tmdbLoading) return;
    void runAutoDanmaku({ preferSiteDanmakuUrl: resolved?.danmaku || undefined });
  }, [currentEpKey, resolvedEpKey, resolved?.danmaku, tmdbType, tmdbId, tmdbLoading, runAutoDanmaku]);

  const handlePickDanmakuCandidate = useCallback(
    async (cand: DanmakuCandidate, lockShow: boolean) => {
      const reqSeq = ++danmakuReqSeqRef.current;
      const res = await api.fetchDanmakuEpisode(cand.episodeId, cand.providerId);
      if (reqSeq !== danmakuReqSeqRef.current) return;
      if (res.items.length === 0) {
        throw new Error('该备选分集暂无有效弹幕，请尝试其他候选');
      }
      setDanmakuItems(res.items);
      setDanmakuSourceLabel(`${cand.animeTitle} · ${cand.episodeTitle}（${cand.providerLabel}）`);
      setActiveDanmakuCandidateId(cand.id);
      setDanmakuNotice(null);
      if (lockShow && skipKey) {
        await api.setDanmakuBinding(skipKey, {
          providerId: cand.providerId,
          providerLabel: cand.providerLabel,
          animeId: cand.animeId,
          animeTitle: cand.animeTitle,
        });
        setDanmakuUsedBinding(true);
        await queryClient.invalidateQueries({ queryKey: ['danmaku', 'settings'] });
      }
    },
    [skipKey, queryClient],
  );

  const handlePickSearchEpisode = useCallback(
    async (anime: DanmakuSearchAnime, episodeId: string, episodeTitle: string, lockShow: boolean) => {
      const reqSeq = ++danmakuReqSeqRef.current;
      const res = await api.fetchDanmakuEpisode(episodeId, anime.providerId);
      if (reqSeq !== danmakuReqSeqRef.current) return;
      if (res.items.length === 0) {
        throw new Error('该分集暂无有效弹幕');
      }
      const candId = `${anime.providerId}:${episodeId}`;
      setDanmakuItems(res.items);
      setDanmakuSourceLabel(`${anime.animeTitle} · ${episodeTitle}（${anime.providerLabel}）`);
      setActiveDanmakuCandidateId(candId);
      setDanmakuNotice(null);
      if (lockShow && skipKey) {
        await api.setDanmakuBinding(skipKey, {
          providerId: anime.providerId,
          providerLabel: anime.providerLabel,
          animeId: anime.animeId,
          animeTitle: anime.animeTitle,
        });
        setDanmakuUsedBinding(true);
        await queryClient.invalidateQueries({ queryKey: ['danmaku', 'settings'] });
      }
    },
    [skipKey, queryClient],
  );

  const handleClearDanmakuBinding = useCallback(async () => {
    if (!skipKey) return;
    await api.setDanmakuBinding(skipKey, null);
    setDanmakuUsedBinding(false);
    await queryClient.invalidateQueries({ queryKey: ['danmaku', 'settings'] });
    await runAutoDanmaku({ ignoreBinding: true });
  }, [skipKey, queryClient, runAutoDanmaku]);

  const externalLinks = useMemo(
    () => (resolved ? getExternalPlayerLinks(resolved.proxyUrl) : []),
    [resolved],
  );

  const streamKind = useMemo<'auto' | 'hls' | 'flv' | 'native'>(() => {
    if (mode === 'remux' || mode === 'videotoolbox') return 'hls';
    if (resolved?.streamType === 'hls' || resolved?.streamType === 'flv') {
      return resolved.streamType;
    }
    const raw = (resolved?.rawUrl || '').toLowerCase();
    if (raw.includes('.m3u8') || resolved?.format?.toLowerCase().includes('hls')) return 'hls';
    if (raw.includes('.flv')) return 'flv';
    return 'auto';
  }, [mode, resolved]);

  if (detailLoading || !info) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-zinc-400">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <p className="text-sm">正在准备播放页...</p>
      </div>
    );
  }

  const allowBrowserDirect = canUseBrowserDirect(resolved);

  const handleBack = () => {
    const historyIdx =
      window.history.state && typeof window.history.state.idx === 'number'
        ? window.history.state.idx
        : 0;
    if (fromDetail && historyIdx > 0) {
      navigate(-1);
    } else {
      navigate(backUrl, { replace: true });
    }
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-10 pt-3 sm:px-6 sm:pb-16 sm:pt-4">
      {/* 顶部标题条与快捷操作（手机端紧凑单行不挤占视频区） */}
      <div className="mb-3 flex flex-col gap-2.5 sm:mb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          <button
            type="button"
            onClick={handleBack}
            title={tmdbType && tmdbId ? '返回 TMDB 作品详情' : '返回影片详情'}
            aria-label={tmdbType && tmdbId ? '返回 TMDB 作品详情' : '返回影片详情'}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#12141a] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
          >
            <ArrowLeft className="h-4 w-4" strokeWidth={1.75} />
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-sm font-semibold text-white sm:text-lg">
              {tmdbMeta?.title || info.vod_name}
              {currentEpisodeDisplay && (
                <span className="ml-2 text-xs font-normal text-amber-300 sm:text-sm">
                  {currentEpisodeDisplay}
                </span>
              )}
            </h1>
            <p className="truncate text-xs text-zinc-400">
              {siteName} · {currentSource?.flag}
              {probeInfo?.videoCodec && (
                <span className="ml-2 text-zinc-500 tabular-nums">
                  {probeInfo.width && probeInfo.height ? `${probeInfo.width}×${probeInfo.height} · ` : ''}
                  {probeInfo.videoCodec.toUpperCase()}
                  {probeInfo.audioCodec ? ` / ${probeInfo.audioCodec.toUpperCase()}` : ''}
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="no-scrollbar flex flex-nowrap items-center gap-2 overflow-x-auto sm:flex-wrap">
          {crossSiteSources.length > 1 && (
            <button
              type="button"
              onClick={() => setShowSiteSwitcher(true)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/12 px-3 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20 sm:h-9"
            >
              <Layers className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
              <span className="tabular-nums">换站 ({crossSiteSources.length})</span>
            </button>
          )}
          {info.sources.length > 1 && (
            <button
              type="button"
              onClick={switchToNextSource}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 sm:h-9"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              换线路
            </button>
          )}
          {hasPrev && (
            <button
              type="button"
              onClick={() => goToEpisode(sourceIdx, epIdx - 1)}
              className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 sm:h-9"
              title="上一集 (快捷键 P)"
            >
              <SkipBack className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>上一集</span>
            </button>
          )}
          {hasNext && (
            <button
              type="button"
              onClick={() => goToEpisode(sourceIdx, epIdx + 1)}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/10 sm:h-9"
              title="下一集 (快捷键 N)"
            >
              <SkipForward className="h-3.5 w-3.5" strokeWidth={1.75} />
              下一集
            </button>
          )}
        </div>
      </div>

      {/* 主布局：左侧播放器 + 控制工具条，右侧选集面板 */}
      <div className="grid grid-cols-1 gap-4 sm:gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-3 sm:space-y-4">
          {/* 手机端满宽贴边播放器，最大化观影画面 */}
          <div className="relative -mx-4 sm:mx-0">
            {resolving || switchingMode ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-black sm:rounded-2xl sm:ring-1 sm:ring-white/10">
                <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
                <p className="px-4 text-center text-xs text-zinc-300 sm:text-sm">
                  {switchingMode
                    ? '正在启动 FFmpeg 实时转封装流…'
                    : '正在解析视频直链…'}
                </p>
              </div>
            ) : resolveError ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-zinc-950 p-5 text-center sm:rounded-2xl sm:p-6 sm:ring-1 sm:ring-rose-500/30">
                <AlertTriangle className="h-7 w-7 text-rose-400" />
                <p className="text-xs text-rose-300 sm:text-sm">{resolveError}</p>
                {info.sources.length > 1 && (
                  <button
                    type="button"
                    onClick={switchToNextSource}
                    className="h-9 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300"
                  >
                    切换下一条线路
                  </button>
                )}
              </div>
            ) : activeUrl ? (
              <ArtPlayerView
                key={`${activeUrl}_${mode}`}
                url={activeUrl}
                streamKind={streamKind}
                title={`${tmdbMeta?.title || info.vod_name} - ${currentEpisodeDisplay}`}
                poster={proxyImageUrl(info.vod_pic)}
                initialTime={
                  mode === 'direct' || mode === 'browser'
                    ? Math.floor(currentProgressRef.current || initialTime)
                    : 0
                }
                introSkipSec={skipConfig.introSec}
                timeOffset={mode === 'remux' || mode === 'videotoolbox' ? transcodeOffset : 0}
                subs={resolved?.subs ?? EMPTY_SUBS}
                danmaku={danmakuItems}
                danmakuSettings={danmakuSettings}
                onReady={() => setFatalError(null)}
                onTimeTick={handleTimeTick}
                onProgress={handleProgress}
                onEnded={handleEnded}
                onNextEpisode={hasNext ? () => goToEpisode(sourceIdx, epIdx + 1) : undefined}
                onPrevEpisode={hasPrev ? () => goToEpisode(sourceIdx, epIdx - 1) : undefined}
                onFatalError={handleFatalError}
              />
            ) : null}

            {/* 片尾 / 播完 5 秒倒计时自动下一集浮层 */}
            {nextCountdown !== null && hasNext && !fatalError && (
              <div className="absolute inset-x-2 bottom-12 z-30 flex items-center justify-between gap-3 rounded-xl border border-amber-400/35 bg-black/88 px-3.5 py-2.5 text-xs text-white backdrop-blur-sm sm:inset-x-auto sm:bottom-16 sm:right-4 sm:px-4 sm:py-3">
                <div className="min-w-0">
                  <p className="font-medium text-amber-200 tabular-nums">
                    {nextCountdown} 秒后播放下一集
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-zinc-400 sm:max-w-[200px]">
                    {formattedEpisodes[epIdx + 1]?.label || currentSource?.episodes[epIdx + 1]?.name}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => goToEpisode(sourceIdx, epIdx + 1)}
                    className="h-8 rounded-lg bg-amber-400 px-3 font-medium text-zinc-950 hover:bg-amber-300"
                  >
                    立即播
                  </button>
                  <button
                    type="button"
                    onClick={() => setNextCountdown(null)}
                    className="h-8 rounded-lg border border-white/15 px-2.5 text-zinc-300 hover:bg-white/10"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}

            {/* 播放失败可视化浮层 */}
            {fatalError && !resolving && !switchingMode && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2.5 bg-black/88 p-4 text-center backdrop-blur-xs sm:gap-3 sm:rounded-2xl sm:p-6">
                <AlertTriangle className="h-8 w-8 text-amber-400" />
                <p className="max-w-md text-xs font-medium text-white sm:text-sm">{fatalError}</p>
                <p className="hidden max-w-md text-xs text-zinc-400 sm:block">
                  部分采集线路可能已失效或拒绝非原生客户端连接，建议切换其他线路，或尝试无损转封装。
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {info.sources.length > 1 && (
                    <button
                      type="button"
                      onClick={switchToNextSource}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-medium text-zinc-950 hover:bg-amber-300"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                      切换下一条线路
                    </button>
                  )}
                  {mode !== 'remux' && (
                    <button
                      type="button"
                      onClick={() => void switchMode('remux')}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3.5 text-xs font-medium text-white hover:bg-white/15"
                    >
                      <Wrench className="h-3.5 w-3.5" />
                      无损转封装
                    </button>
                  )}
                  {mode !== 'videotoolbox' && (
                    <button
                      type="button"
                      onClick={() => void switchMode('videotoolbox')}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-3.5 text-xs font-medium text-white hover:bg-white/15"
                    >
                      <Cpu className="h-3.5 w-3.5" />
                      转码 H.264
                    </button>
                  )}
                  {mode === 'browser' && (
                    <button
                      type="button"
                      onClick={() => void switchMode('direct')}
                      className="h-9 rounded-lg border border-white/15 bg-white/10 px-3.5 text-xs text-zinc-200 hover:bg-white/15"
                    >
                      代理直连
                    </button>
                  )}
                </div>
              </div>
            )}
          </div>

          {/* 播放兼容提示 */}
          {playerNotice && !fatalError && (
            <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-amber-400/25 bg-amber-400/[0.08] px-3.5 py-2.5 text-xs text-amber-200 sm:px-4 sm:py-3">
              <span>{playerNotice}</span>
              {(mode === 'direct' || mode === 'browser') && resolved && (
                <button
                  type="button"
                  onClick={() => void switchMode('remux')}
                  className="h-8 shrink-0 rounded-lg bg-amber-400 px-3 font-medium text-zinc-950 hover:bg-amber-300"
                >
                  无损转封装修复
                </button>
              )}
            </div>
          )}

          {/* 播放引擎模式 + 外置播放器工具栏（手机端单行横滑，避免多行堆砌） */}
          {resolved && (
            <div className="flex flex-col gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-3.5 sm:p-4 lg:flex-row lg:items-center lg:justify-between">
              <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:gap-2">
                <span className="mr-1 shrink-0 text-xs text-zinc-500">播放</span>
                {allowBrowserDirect && (
                  <button
                    type="button"
                    onClick={() => void switchMode('browser')}
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:px-3 ${
                      mode === 'browser'
                        ? 'bg-amber-400 text-zinc-950'
                        : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                    }`}
                    title="由浏览器直接拉取公开视频流，不消耗服务器带宽"
                  >
                    <Globe className="h-3.5 w-3.5" strokeWidth={1.75} />
                    直连
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void switchMode('direct')}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:px-3 ${
                    mode === 'direct'
                      ? 'bg-amber-400 text-zinc-950'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                >
                  <Play className="h-3.5 w-3.5" strokeWidth={1.75} />
                  代理
                </button>
                <button
                  type="button"
                  onClick={() => void switchMode('remux')}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:px-3 ${
                    mode === 'remux'
                      ? 'bg-amber-400 text-zinc-950'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                  title="视频无损直通，仅将 AC3/DTS 音频转为 AAC 并转封装 HLS"
                >
                  <Wrench className="h-3.5 w-3.5" strokeWidth={1.75} />
                  转封装
                </button>
                <button
                  type="button"
                  onClick={() => void switchMode('videotoolbox')}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:px-3 ${
                    mode === 'videotoolbox'
                      ? 'bg-amber-400 text-zinc-950'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                  title="调用硬件编码器实时转 H.264"
                >
                  <Cpu className="h-3.5 w-3.5" strokeWidth={1.75} />
                  硬解转码
                </button>
                <button
                  type="button"
                  onClick={() => setShowDanmakuModal(true)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:px-3 ${
                    danmakuItems.length > 0 && danmakuSettings.enabled
                      ? 'border border-amber-400/40 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                  title={
                    danmakuSourceLabel
                      ? `当前弹幕：${danmakuSourceLabel}（点击切换备选或调整设置）`
                      : '弹幕显示设置、切换备选弹幕库或在线搜索'
                  }
                >
                  {danmakuLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  ) : (
                    <MessageSquareText className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  弹幕
                  {danmakuLoading ? (
                    <span className="text-[11px] opacity-80">…</span>
                  ) : danmakuItems.length > 0 ? (
                    <span className="tabular-nums text-[11px] opacity-85">
                      ({danmakuItems.length})
                    </span>
                  ) : (
                    <span className="text-[11px] text-zinc-500">(0)</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setShowSkipModal(true)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-colors sm:px-3 ${
                    skipConfig.introSec > 0 || skipConfig.outroSec > 0
                      ? 'border border-amber-400/40 bg-amber-400/15 text-amber-200 hover:bg-amber-400/25'
                      : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12'
                  }`}
                  title="设置本剧自动跳过片头/片尾与自动连播"
                >
                  <FastForward className="h-3.5 w-3.5" strokeWidth={1.75} />
                  片头尾
                  {(skipConfig.introSec > 0 || skipConfig.outroSec > 0) && (
                    <span className="tabular-nums text-[11px] opacity-85">
                      {skipConfig.introSec > 0 ? formatDuration(skipConfig.introSec) : '0'}
                      /
                      {skipConfig.outroSec > 0 ? formatDuration(skipConfig.outroSec) : '0'}
                    </span>
                  )}
                </button>
                {(resolved.availableParses?.length ?? 0) > 0 && (
                  <label className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-black/30 px-2.5 text-xs text-zinc-300">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
                    <span className="text-zinc-500">解析</span>
                    <select
                      value={selectedParseName}
                      onChange={e => setSelectedParseName(e.target.value)}
                      className="bg-transparent text-xs text-zinc-200 focus:outline-none"
                      title="切换 TVBox 配置中的 JSON 解析接口"
                    >
                      <option value="" className="bg-zinc-900">
                        {resolved.usedParseName ? `自动 (${resolved.usedParseName})` : '自动解析'}
                      </option>
                      {resolved.availableParses!.map(pName => (
                        <option key={pName} value={pName} className="bg-zinc-900">
                          {pName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>

              <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto border-t border-white/8 pt-2.5 sm:flex-wrap lg:border-t-0 lg:pt-0">
                <span className="mr-1 shrink-0 text-xs text-zinc-500">外置</span>
                {externalLinks.map(link => (
                  <a
                    key={link.name}
                    href={link.href}
                    title={link.hint}
                    className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-300 transition-colors hover:border-amber-400/40 hover:text-white"
                  >
                    {link.name.split(' ')[0]}
                    <ExternalLink className="h-3 w-3 text-zinc-500" />
                  </a>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(buildAbsoluteUrl(resolved.proxyUrl));
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  }}
                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white"
                >
                  {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? '已复制' : '复制直链'}
                </button>
              </div>
            </div>
          )}

          {/* 桌面快捷键提示 */}
          <p className="hidden text-xs text-zinc-500 sm:block">
            快捷键：<span className="text-zinc-400">空格</span> 播放/暂停 ·{' '}
            <span className="text-zinc-400">← / →</span> 快退/快进 ·{' '}
            <span className="text-zinc-400">长按 →</span> 2x 倍速 ·{' '}
            <span className="text-zinc-400">[ / ]</span> 调倍速 ·{' '}
            <span className="text-zinc-400">F</span> 全屏 ·{' '}
            <span className="text-zinc-400">M</span> 静音 ·{' '}
            <span className="text-zinc-400">P / N</span> 上下集
          </p>
        </div>

        {/* 右侧 / 下方选集 & 线路面板 */}
        <aside className="flex min-w-0 max-h-[420px] flex-col rounded-2xl border border-white/8 bg-[#12141a] p-4 lg:max-h-[680px]">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-medium text-white">选集与线路</h2>
            <span className="text-xs text-zinc-500 tabular-nums">
              共 {currentSource?.episodes.length ?? 0} 集
            </span>
          </div>

          <div className="relative mb-3">
            {sourceScrollState.left && (
              <button
                type="button"
                onClick={() => scrollSourceListBy(-160)}
                aria-label="向左滚动线路"
                className="absolute left-0 top-0 z-10 inline-flex h-8 w-7 items-center justify-center rounded-l-lg bg-gradient-to-r from-[#12141a] via-[#12141a]/95 to-transparent text-zinc-300 transition-colors hover:text-white"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
            )}
            <div
              ref={sourceListRef}
              onScroll={updateSourceScrollState}
              className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1"
            >
              {info.sources.map((src, idx) => {
                const isActive = idx === sourceIdx;
                return (
                  <button
                    key={`${src.flag}_${idx}`}
                    ref={isActive ? activeSourceBtnRef : undefined}
                    type="button"
                    onClick={() => switchToSourceIndex(idx)}
                    className={`h-8 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors ${
                      isActive
                        ? 'bg-amber-400 text-zinc-950'
                        : 'bg-white/[0.05] text-zinc-300 hover:bg-white/10'
                    }`}
                  >
                    {src.flag}
                  </button>
                );
              })}
            </div>
            {sourceScrollState.right && (
              <button
                type="button"
                onClick={() => scrollSourceListBy(160)}
                aria-label="向右滚动线路"
                className="absolute right-0 top-0 z-10 inline-flex h-8 w-7 items-center justify-center rounded-r-lg bg-gradient-to-l from-[#12141a] via-[#12141a]/95 to-transparent text-zinc-300 transition-colors hover:text-white"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            )}
          </div>

          {tmdbMeta && formattedEpisodes.some(f => Boolean(f.tmdbEp)) ? (
            <div className="flex-1 space-y-1.5 overflow-y-auto pr-1">
              {formattedEpisodes.map(({ ep, idx, label, still }) => {
                const active = idx === epIdx;
                return (
                  <button
                    key={`${ep.name}_${idx}`}
                    ref={active ? activeEpisodeBtnRef : undefined}
                    type="button"
                    onClick={() => goToEpisode(sourceIdx, idx)}
                    title={ep.name}
                    className={`flex min-h-[48px] w-full items-center gap-2.5 rounded-xl border p-1.5 text-left transition-colors ${
                      active
                        ? 'border-amber-400 bg-amber-400/15 text-amber-200'
                        : 'border-white/8 bg-white/[0.03] text-zinc-300 hover:border-white/20 hover:bg-white/8 hover:text-white'
                    }`}
                  >
                    {still && (
                      <img
                        src={still}
                        alt=""
                        loading="lazy"
                        className="h-10 w-16 shrink-0 rounded-lg bg-[#16181f] object-cover"
                      />
                    )}
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium">{label}</p>
                      {label !== ep.name && (
                        <p className="mt-0.5 truncate text-[11px] text-zinc-500">{ep.name}</p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="grid flex-1 auto-rows-max content-start grid-cols-4 gap-2 overflow-y-auto pr-1 sm:grid-cols-5 lg:grid-cols-3">
              {formattedEpisodes.map(({ ep, idx, label }) => {
                const active = idx === epIdx;
                return (
                  <button
                    key={`${ep.name}_${idx}`}
                    ref={active ? activeEpisodeBtnRef : undefined}
                    type="button"
                    onClick={() => goToEpisode(sourceIdx, idx)}
                    title={ep.name}
                    className={`min-h-[40px] truncate rounded-lg border px-2 py-2 text-center text-xs font-medium transition-colors ${
                      active
                        ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                        : 'border-white/8 bg-white/[0.04] text-zinc-300 hover:border-white/20 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </aside>
      </div>

      {/* 播放页内跨站切换片源弹窗（手机端底部抽屉） */}
      {showSiteSwitcher && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
          onClick={() => setShowSiteSwitcher(false)}
        >
          <div
            className="safe-bottom flex max-h-[86dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
              <div>
                <h2 className="text-base font-medium text-white">切换其他站点片源</h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  自动对齐当前集数，无需退回详情页
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowSiteSwitcher(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 space-y-2.5 overflow-y-auto p-4">
              {crossSiteSources.map(src => {
                const isCurrentSite =
                  src.siteKey === decodedSiteKey && src.vodInfo.vod_id === decodedVodId;
                const best = src.rank.bestFlag;
                return (
                  <div
                    key={src.id}
                    className={`rounded-xl border p-3 ${
                      isCurrentSite
                        ? 'border-amber-400/50 bg-amber-400/10'
                        : 'border-white/8 bg-white/[0.03]'
                    }`}
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-white">
                          {src.siteName}
                        </span>
                        {!src.rank.isNonVideo && best?.completeness.label && (
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              best.completeness.isComplete
                                ? 'bg-emerald-500/15 text-emerald-300'
                                : 'bg-amber-500/15 text-amber-300'
                            }`}
                          >
                            {best.completeness.label}
                          </span>
                        )}
                        {src.rank.panLabels.map(panLabel => (
                          <span
                            key={panLabel}
                            className="rounded bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-medium text-sky-300"
                          >
                            {panLabel}网盘
                          </span>
                        ))}
                        {best?.quality.label && (
                          <span className="rounded bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-medium text-violet-300">
                            {best.quality.label}
                            {best.quality.sizeLabel ? ` · ${best.quality.sizeLabel}` : ''}
                          </span>
                        )}
                        <span className="truncate text-xs font-normal text-zinc-400">
                          {src.vodInfo.vod_name}
                        </span>
                      </div>
                      {isCurrentSite && <Check className="h-4 w-4 shrink-0 text-amber-400" />}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {src.rank.rankedFlags.map(rf => (
                        <button
                          key={`${rf.source.flag}_${rf.flagIdx}`}
                          type="button"
                          onClick={() => switchToCrossSite(src, rf.flagIdx)}
                          className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                            isCurrentSite && rf.flagIdx === sourceIdx
                              ? 'border-amber-400 bg-amber-400 font-semibold text-zinc-950'
                              : 'border-white/10 bg-black/30 text-zinc-200 hover:border-amber-400/50 hover:text-amber-200'
                          }`}
                        >
                          {rf.source.flag} ({rf.rawCount})
                        </button>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      <SkipConfigModal
        open={showSkipModal}
        config={skipConfig}
        currentTime={currentProgressRef.current}
        duration={knownDurationRef.current}
        onClose={() => setShowSkipModal(false)}
        onSave={handleSaveSkipConfig}
      />

      <DanmakuModal
        open={showDanmakuModal}
        defaultQuery={tmdbMeta?.title || info.vod_name}
        defaultUrl={resolved?.danmaku || ''}
        loadedCount={danmakuItems.length}
        sourceLabel={danmakuSourceLabel}
        notice={danmakuNotice}
        matching={danmakuLoading}
        candidates={danmakuCandidates}
        activeCandidateId={activeDanmakuCandidateId}
        currentBinding={currentDanmakuBinding}
        usedBinding={danmakuUsedBinding}
        settings={danmakuSettings}
        onClose={() => setShowDanmakuModal(false)}
        onUpdateSettings={handleUpdateDanmakuSettings}
        onRematch={opts => runAutoDanmaku(opts)}
        onPickCandidate={handlePickDanmakuCandidate}
        onPickSearchEpisode={handlePickSearchEpisode}
        onClearBinding={handleClearDanmakuBinding}
        onLoadDanmaku={(items, label) => {
          setDanmakuItems(items);
          setDanmakuSourceLabel(label);
          setActiveDanmakuCandidateId(null);
          setDanmakuNotice(null);
        }}
        onClearDanmaku={() => {
          setDanmakuItems([]);
          setDanmakuSourceLabel(null);
          setActiveDanmakuCandidateId(null);
        }}
      />
    </div>
  );
}
