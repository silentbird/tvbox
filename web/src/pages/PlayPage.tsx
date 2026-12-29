import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Calendar,
  Cast,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FastForward,
  Flame,
  HardDrive,
  Layers,
  List,
  Loader2,
  MessageSquareText,
  Moon,
  PanelRightClose,
  PanelRightOpen,
  QrCode,
  RefreshCw,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Subtitles,
  Tv,
  X,
} from 'lucide-react';
import { isPreview } from '../lib/preview';
import { accountFetch, currentAccount } from '../lib/accountSession';
import { api, getPreparedPlay, preconnectOrigin, proxyImageUrl, tmdbImageUrl } from '../lib/api';
import { cancelHoverIntent, playbackParams, scheduleHoverIntent, shouldSkipBackgroundIdlePrefetch, spiderDetailKey } from '../lib/routePrefetch';
import { warmVodPlaylist } from '../lib/vodPlaylist';
import {
  applyDirectPlayRule,
  canUseExtensionDirect,
  clearDirectPlayRule,
  isPublicHttpUrlForBrowser,
  pingDirectPlayExtension,
  useDirectPlayExtension,
} from '../lib/directPlayExtension';
import {
  castToDlnaDevice,
  compareShellVersions,
  dlnaStop,
  getAndroidShell,
  getDesktopShell,
  getEmbeddedNativePlayer,
  getIosShell,
  getMobileAutoNativePlayer,
  hasSeparateMobileNativePlayer,
  isDlnaSupported,
  launchMobileNativePlayer,
  rewriteUrlForNativeShell,
  setMobileAutoNativePlayer,
  subscribeMobilePlayerEvents,
  type DlnaDevice,
} from '../lib/nativeShellBridge';
import { formatDuration, getExternalPlayerLinks } from '../lib/player';
import {
  copyTextToClipboard,
  isTouchPrimaryDevice,
  useBodyScrollLock,
  useEscapeKey,
} from '../lib/mobile';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  extractEpisodeNumber,
  extractOverflowEpisodeNumber,
  groupEpisodesByTmdb,
  isAmbiguousMixedVariety,
  isEpisodeSeasonMismatch,
  matchEpisodeRef,
  mixedVarietyRefs,
  resolveHistoryPlayback,
  shouldNumberByOrder,
  type EpisodeResume,
} from '../lib/tmdbMatcher';
import { computeTvSeasonSchedule, getEpisodeUpcomingMeta } from '../lib/tvSchedule';
import {
  buildRankContext,
  compareRankedSources,
  evaluateSourceRank,
  findMgtvVideo,
  isDirectMediaUrl,
  pairedCmsStream,
  type RankedFlag,
  type SourceRankMeta,
} from '../lib/sourceRanking';
import { markRouteProbeDead } from '../lib/clientHlsProbe';
import { RouteProbeButton } from '../components/RouteProbeButton';
import { DanmakuModal } from '../components/DanmakuModal';
import { SubtitleSearchModal } from '../components/SubtitleSearchModal';
import { DlnaCastModal, DlnaRemoteBar } from '../components/DlnaCastModal';
import { ExtensionGuideModal } from '../components/ExtensionGuideModal';
import { PanConfigModal } from '../components/PanConfigModal';
import { SkipConfigModal } from '../components/SkipConfigModal';
import {
  PortraitEpisodeGrid,
  type PortraitEpisodeCell,
} from '../components/PortraitEpisodeGrid';
import { SwipeableSheet } from '../components/SwipeableSheet';
import {
  UnifiedPlayerView,
  type PlayerEngineKind,
  type PlayerMediaInfo,
  type PlayerSubtitleTrackInfo,
  type PlayerTelemetrySnapshot,
} from '../components/UnifiedPlayerView';
import { formatBufferSec, formatSpeedBps } from '../lib/playerTelemetry';
import { useQuarkQuality } from '../lib/quarkQuality';
import { tvEpisodes } from '../lib/tvRemote';
import {
  formatBytesShort,
  parseFormatFromFileName,
  probeMediaHeaderInBrowser,
  type ClientMediaFormatInfo,
} from '../lib/clientMediaProbe';
import { diagnosePlayPanError } from '../lib/panConfig';
import type {
  DanmakuCandidate,
  DanmakuItem,
  DanmakuSearchAnime,
  DanmakuSettings,
  PlayResolveResponse,
  SkipConfig,
  StoredResolvedSource,
  SubtitleTrack,
  TMDBMediaType,
  VodInfo,
  WatchHistoryItem,
} from '../lib/types';

const EMPTY_SUBS: SubtitleTrack[] = [];

function episodeKey(site: string, vod: string, flag?: string, url?: string) {
  return flag && url ? JSON.stringify([site, vod, flag, url]) : '';
}

function inferFileExtHint(episodeName?: string, format?: string): string | undefined {
  const nameMatch = episodeName?.toLowerCase().match(/\.(mkv|mp4|m4v|webm|mov|ts|flv|avi|m3u8|mpd)\b/);
  if (nameMatch?.[1]) return nameMatch[1];
  const fmt = (format || '').toLowerCase();
  if (fmt.includes('matroska') || fmt.includes('mkv')) return 'mkv';
  if (fmt.includes('mp4')) return 'mp4';
  if (fmt.includes('webm')) return 'webm';
  if (fmt.includes('flv')) return 'flv';
  if (fmt.includes('mp2t')) return 'ts';
  if (fmt.includes('dash') || fmt.includes('mpd')) return 'mpd';
  if (fmt.includes('hls') || fmt.includes('m3u8')) return 'm3u8';
  return undefined;
}

interface ParsedEpisodeFileMeta {
  displayName: string;
  sizeLabel: string | null;
  qualityLabel: string | null;
  qualityTone: 'violet' | 'sky' | 'emerald' | null;
}

function parseEpisodeFileMeta(rawName: string): ParsedEpisodeFileMeta {
  const trimmed = rawName.trim();
  const sizeMatch = trimmed.match(
    /(?:[\[【(（]\s*)?(\d+(?:\.\d+)?)\s*(TB|GB|MB|KB|[GM]B?)(?:\s*[\]】)）])?/i,
  );
  let sizeLabel: string | null = null;
  if (sizeMatch) {
    const unitRaw = sizeMatch[2].toUpperCase();
    // 仅识别带 B 后缀或括号包裹的体积，避免误把 "2026G" 之类当作文件大小
    const hasBracket = /^[\[【(（]/.test(sizeMatch[0]);
    if (unitRaw.endsWith('B') || hasBracket) {
      const unit = unitRaw === 'G' ? 'GB' : unitRaw === 'M' ? 'MB' : unitRaw;
      sizeLabel = `${sizeMatch[1]}${unit}`;
    }
  }

  let qualityLabel: string | null = null;
  let qualityTone: ParsedEpisodeFileMeta['qualityTone'] = null;
  if (/4K|2160P/i.test(trimmed)) {
    const suffix = /杜比|DV\b|Dolby/i.test(trimmed)
      ? ' DV'
      : /HDR/i.test(trimmed)
        ? ' HDR'
        : /60\s*(?:帧|fps)/i.test(trimmed)
          ? ' 60fps'
          : '';
    qualityLabel = `4K${suffix}`;
    qualityTone = 'violet';
  } else if (/2K|1440P/i.test(trimmed)) {
    qualityLabel = '2K';
    qualityTone = 'violet';
  } else if (/REMUX|原盘|蓝光|BD/i.test(trimmed)) {
    qualityLabel = '蓝光';
    qualityTone = 'violet';
  } else if (/1080P/i.test(trimmed)) {
    qualityLabel = '1080P';
    qualityTone = 'sky';
  } else if (/720P/i.test(trimmed)) {
    qualityLabel = '720P';
    qualityTone = 'sky';
  } else if (/纯享|加更|未删减|导演剪辑|花絮|抢先|先导|特辑/.test(trimmed)) {
    const tagMatch = trimmed.match(/纯享版?|加更版?|未删减版?|导演剪辑版?|花絮|抢先版?|先导片?|特辑/);
    qualityLabel = tagMatch?.[0] ?? '特别版';
    qualityTone = 'emerald';
  }

  let displayName = trimmed
    .replace(/[\[【(（]\s*\d+(?:\.\d+)?\s*(?:TB|GB|MB|KB|G|M)\s*[\]】)）]/gi, ' ')
    .replace(/\.(?:mp4|mkv|ts|avi|mov|flv|m4v|webm|rmvb)$/i, '')
    .replace(/^[\s·._-]+|[\s·._-]+$/g, '')
    .replace(/\s{2,}/g, ' ');

  if (!displayName) displayName = trimmed;

  return { displayName, sizeLabel, qualityLabel, qualityTone };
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

function isDirectPlayableInNativeShell(rawUrl: string | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      !host ||
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === 'host.docker.internal'
    ) {
      return false;
    }
    return true;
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
  const navState = location.state as {
    fromDetail?: boolean;
    preloadedInfo?: VodInfo;
    resume?: EpisodeResume;
    resumeHistory?: WatchHistoryItem;
  } | null;
  const fromDetail = Boolean(navState?.fromDetail);
  const {
    installed: extInstalled,
    version: extVersion,
    needsUpdate: extNeedsUpdate,
    latestVersion: extLatestVersion,
    extensionSupported: extSupported,
    recheck: recheckExtension,
  } = useDirectPlayExtension();
  const extInstalledRef = useRef(extInstalled);
  extInstalledRef.current = extInstalled;
  const desktopShell = getDesktopShell();
  const androidShell = getAndroidShell();
  const tvPicker = androidShell?.isTv && compareShellVersions(androidShell.version, '1.0.10') >= 0;
  const iosShell = getIosShell();
  const mobileShell = androidShell || iosShell;
  const separateMobileNative = hasSeparateMobileNativePlayer();
  const inNativeShell = Boolean(desktopShell || mobileShell);
  const [usedExtDirect, setUsedExtDirect] = useState(false);
  const [needsExtension, setNeedsExtension] = useState(false);
  const [extGuideOpen, setExtGuideOpen] = useState(false);
  const [activeEngine, setActiveEngine] = useState<PlayerEngineKind>(() => {
    const embedded = getEmbeddedNativePlayer();
    if (embedded) return embedded.platform === 'ios' ? 'ios-native' : 'mpv';
    return 'native';
  });
  const [playerReloadKey, setPlayerReloadKey] = useState(0);
  const [mobileAutoNative, setMobileAutoNative] = useState<boolean>(() =>
    getMobileAutoNativePlayer(),
  );
  const autoLaunchedMobileEpRef = useRef<string>('');
  const pendingMobileNativeSwitchRef = useRef<boolean>(false);
  const tvSource = useRef<VodInfo['sources'][number] | null>(null);
  const [tvFallback, setTvFallback] = useState('');
  const [showDlnaModal, setShowDlnaModal] = useState(false);
  const [activeCastDevice, setActiveCastDevice] = useState<DlnaDevice | null>(null);
  const [activeCastProxyMode, setActiveCastProxyMode] = useState<'direct' | 'lan_proxy'>('direct');
  const [dlnaForceProxy, setDlnaForceProxy] = useState(false);
  const lastCastEpKeyRef = useRef<string>('');
  const canShowDlnaCast = Boolean(mobileShell || isDlnaSupported());

  useEffect(() => {
    return () => {
      void clearDirectPlayRule(0);
    };
  }, []);

  const decodedSiteKey = decodeURIComponent(siteKey);
  const decodedVodId = decodeURIComponent(vodId);

  const {
    sourceIndex: rawSourceIdx, episodeIndex: rawEpIdx, playFlag: urlFlag = '',
    tmdbType: urlTmdbType, tmdbId: urlTmdbId, tmdbSeason: urlTmdbSeason = 1,
    resume: fromHistory,
  } = playbackParams(searchParams);

  const {
    data: detailData,
    isLoading: detailLoading,
    isError: detailIsError,
    error: detailError,
    refetch: refetchDetail,
    isFetching: detailFetching,
  } = useQuery({
    queryKey: spiderDetailKey(decodedSiteKey, decodedVodId, urlTmdbType, urlTmdbId, urlTmdbSeason),
    queryFn: () =>
      api.spiderDetail(
        decodedSiteKey,
        decodedVodId,
        urlTmdbType && urlTmdbId
          ? { tmdbType: urlTmdbType, tmdbId: urlTmdbId, season: urlTmdbSeason }
          : undefined,
      ),
    enabled: Boolean(decodedSiteKey && decodedVodId),
    staleTime: 60_000,
    retry: false,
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
          detailData?.info?.sources[rawSourceIdx]?.episodes ??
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

  const [ready, setReady] = useState<{ selection: string; key: string } | null>(null);
  const readyKey = ready?.key;
  const [loadAlternatives, setLoadAlternatives] = useState(false);

  // 起播先取一个站点，出画后再同步实时详情和其他候选。慢源或失败时仍及时开放换站。
  useEffect(() => {
    if (readyKey || loadAlternatives) return;
    const timer = window.setTimeout(() => setLoadAlternatives(true), 1500);
    return () => window.clearTimeout(timer);
  }, [readyKey, loadAlternatives]);
  const canLoadAlternatives = Boolean(readyKey || loadAlternatives || detailIsError);
  useEffect(() => {
    if (canLoadAlternatives && detailData?.fromCache && !detailData.liveError) {
      void refetchDetail({ cancelRefetch: false });
    }
  }, [canLoadAlternatives, detailData?.fromCache, detailData?.liveError, refetchDetail]);

  const { data: sourceCacheRes, isLoading: sourceCacheLoading } = useQuery({
    queryKey: ['tmdb', 'sources', 'cache', tmdbType, tmdbId],
    queryFn: () => api.getSourceCache(tmdbType!, tmdbId!),
    enabled: canLoadAlternatives && Boolean(tmdbType && tmdbId),
    staleTime: 60_000,
  });

  const { data: serverSkipConfig } = useQuery({
    queryKey: ['player', 'skip', skipKey],
    queryFn: () => api.getSkipConfig(skipKey),
    enabled: Boolean(skipKey),
    staleTime: 60_000,
  });

  const { data: config } = useQuery({
    queryKey: ['config', 'summary'],
    queryFn: api.getConfigSummary,
    staleTime: 60_000,
  });

  const pinnedKeysSet = useMemo(
    () => new Set<string>(config?.pinnedSiteKeys ?? []),
    [config?.pinnedSiteKeys],
  );

  const tmdbMeta = tmdbRes?.metadata ?? matchedMeta ?? null;
  const [probeVersion, refreshProbes] = useReducer(value => value + 1, 0);
  const [showSiteSwitcher, setShowSiteSwitcher] = useState(false);
  const [portraitPanelTab, setPortraitPanelTab] = useState<'episodes' | 'sources' | 'tools'>('episodes');
  const { data: siteHealthData } = useQuery({
    queryKey: ['sites', 'health', 'ranking'],
    queryFn: api.getSiteRankings,
    enabled: showSiteSwitcher || portraitPanelTab === 'sources',
    staleTime: 60_000,
  });
  const crossSiteCount = sourceCacheRes?.entry?.seasons?.[seasonKey]?.length ?? 0;
  const crossSiteSources: Array<StoredResolvedSource & { rank: SourceRankMeta }> = useMemo(() => {
    if (!showSiteSwitcher && portraitPanelTab !== 'sources') return [];
    const raw = sourceCacheRes?.entry?.seasons?.[seasonKey] ?? [];
    if (raw.length === 0) return [];
    const ctx = buildRankContext(tmdbType === 'movie' ? 'movie' : 'tv', tmdbMeta, {
      pinnedKeys: pinnedKeysSet,
      healthRecords: siteHealthData?.records,
    });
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
  }, [sourceCacheRes?.entry, seasonKey, tmdbType, tmdbMeta, pinnedKeysSet, siteHealthData?.records, probeVersion, showSiteSwitcher, portraitPanelTab]);

  const [skipConfig, setSkipConfig] = useState<SkipConfig>({
    introSec: 0,
    outroSec: 0,
    autoNext: true,
  });
  const [showSkipModal, setShowSkipModal] = useState(false);
  const [cinemaLightsOff, setCinemaLightsOff] = useState(false);
  const [wideScreen, setWideScreen] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(!isPreview);
  // 竖屏短剧影院模式（自动识别 videoHeight > videoWidth，同剧切集保持稳定不回弹）
  const portraitShowKey = `${decodedSiteKey}|${decodedVodId}`;
  const [detectedPortraitKey, setDetectedPortraitKey] = useState('');
  const [portraitOverride, setPortraitOverride] = useState<'auto' | 'portrait' | 'standard'>('auto');
  const [portraitPanelOpen, setPortraitPanelOpen] = useState(true);
  const [portraitAmbient, setPortraitAmbient] = useState(false);
  const [showPortraitEpSheet, setShowPortraitEpSheet] = useState(false);
  const [mobileSheetTab, setMobileSheetTab] = useState<'episodes' | 'tools'>('episodes');
  const lastWheelSwitchRef = useRef(0);

  useEffect(() => {
    setPortraitOverride('auto');
    setShowPortraitEpSheet(false);
  }, [portraitShowKey]);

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

  const { data: serverDanmakuSettings, isPending: danmakuSettingsPending } = useQuery({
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
  const [showSubtitleModal, setShowSubtitleModal] = useState(false);
  const [mountedSubs, setMountedSubs] = useState<SubtitleTrack[]>([]);
  const [activeMountedSubUrl, setActiveMountedSubUrl] = useState<string | null>(null);
  const [playerSubTracks, setPlayerSubTracks] = useState<PlayerSubtitleTrackInfo[]>([]);
  const [selectedSubTrackId, setSelectedSubTrackId] = useState<number>(-1);
  const [subSelectRequest, setSubSelectRequest] = useState<{ id: number; nonce: number } | null>(
    null,
  );
  const [selectedParseName, setSelectedParseName] = useState<string>('');
  const [mobileSheet, setMobileSheet] = useState<null | 'source' | 'tools'>(null);
  const [mobileScheduleExpanded, setMobileScheduleExpanded] = useState(false);
  const autoDanmakuRef = useRef<AbortController | null>(null);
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

  const cachedSourceMatch = useMemo(() => {
    const seasons = sourceCacheRes?.entry?.seasons;
    if (!seasons) return null;
    const direct = (seasons[seasonKey] ?? []).find(
      s => s.siteKey === decodedSiteKey && s.vodInfo.vod_id === decodedVodId,
    );
    if (direct) return direct;
    for (const [k, list] of Object.entries(seasons)) {
      if (k === seasonKey || !Array.isArray(list)) continue;
      const hit = list.find(
        s => s.siteKey === decodedSiteKey && s.vodInfo.vod_id === decodedVodId,
      );
      if (hit) return hit;
    }
    return null;
  }, [sourceCacheRes?.entry?.seasons, seasonKey, decodedSiteKey, decodedVodId]);

  const preloadedInfo =
    navState?.preloadedInfo &&
    navState.preloadedInfo.siteKey === decodedSiteKey &&
    navState.preloadedInfo.vod_id === decodedVodId &&
    navState.preloadedInfo.sources.length > 0
      ? navState.preloadedInfo
      : undefined;

  const detailResume = preloadedInfo && navState?.resume?.playFlag === urlFlag ? navState.resume : undefined;
  const fallbackCachedInfo =
    cachedSourceMatch?.vodInfo && cachedSourceMatch.vodInfo.sources.length > 0
      ? cachedSourceMatch.vodInfo
      : undefined;

  const liveInfo = detailData?.info;
  const usingClientCacheFallback = Boolean(
    fallbackCachedInfo &&
      (detailIsError || (liveInfo && liveInfo.sources.length === 0)),
  );
  // 优先立即使用从详情页透传的 preloadedInfo（或本地缓存），零等待直接起播，后台静默同步最新详情与历史
  const availableInfo = usingClientCacheFallback
    ? fallbackCachedInfo
    : liveInfo && liveInfo.sources.length > 0
      ? liveInfo
      : preloadedInfo ?? liveInfo ?? fallbackCachedInfo;
  // 若后台更新移除了刚点选的分集，保留详情页已确认的线路，不拿新列表中的同位置条目替代。
  const info = useMemo(() => {
    if (!detailResume || !preloadedInfo || availableInfo === preloadedInfo) return availableInfo;
    const source = availableInfo?.sources.find(s => s.flag === detailResume.playFlag);
    return source?.episodes.some(ep => ep.name === detailResume.episodeName && ep.url)
      ? availableInfo : preloadedInfo;
  }, [availableInfo, preloadedInfo, detailResume]);
  const usingCachedDetail = Boolean(detailData?.fromCache || usingClientCacheFallback || info !== availableInfo);
  const cachedDetailErrorMsg =
    detailData?.liveError ||
    (detailError instanceof Error && detailError.message ? detailError.message : '');

  // 保留点选时的分集身份。新标签页没有路由 state，可从站点详情恢复记录。
  const historyItem = fromHistory ? navState?.resumeHistory ?? detailData?.history : null;
  const requestedResume = useMemo(() => {
    if (!fromHistory) return detailResume;
    if (!historyItem || !info) return null;
    if (historyItem.tmdbType && urlTmdbType && historyItem.tmdbType !== urlTmdbType) return null;
    if (historyItem.tmdbId && urlTmdbId && historyItem.tmdbId !== urlTmdbId) return null;
    if (historyItem.tmdbSeason && urlTmdbType === 'tv' && historyItem.tmdbSeason !== urlTmdbSeason) return null;
    return resolveHistoryPlayback(historyItem, info, tmdbMeta, tmdbLoading);
  }, [fromHistory, detailResume, historyItem, info, urlTmdbId, urlTmdbType, urlTmdbSeason, tmdbMeta, tmdbLoading]);
  const checkingHistory = fromHistory && !requestedResume && (tmdbLoading || detailFetching);

  // 线路/分集下标容错：防止缓存线路数与实时详情不一致导致 source/ep 越界卡死在空播放器
  const { sourceIdx, epIdx } = useMemo(() => {
    const sources = info?.sources;
    if (!sources || sources.length === 0) {
      return { sourceIdx: rawSourceIdx, epIdx: rawEpIdx };
    }
    if (fromHistory) {
      if (requestedResume) return { sourceIdx: requestedResume.sourceIndex, epIdx: requestedResume.episodeIndex };
      // 未确认目标时只展示选集，不自动播放原序号或第一条视频。
      const idx = urlFlag ? sources.findIndex(s => s.flag === urlFlag) : rawSourceIdx;
      return { sourceIdx: sources[idx] ? idx : 0, epIdx: -1 };
    }

    const cachedSource = cachedSourceMatch?.vodInfo.sources[rawSourceIdx];
    const intendedFlag = urlFlag || cachedSource?.flag || '';
    const intendedEpName = requestedResume?.episodeName || cachedSource?.episodes[rawEpIdx]?.name || '';

    let nextSourceIdx = rawSourceIdx;
    const directSource = sources[rawSourceIdx];
    const directMatchesFlag = Boolean(
      directSource && (!urlFlag || directSource.flag === urlFlag),
    );

    if (!directSource || directSource.episodes.length === 0 || !directMatchesFlag) {
      const matchedFlagIdx = intendedFlag
        ? sources.findIndex(s => s.flag === intendedFlag && s.episodes.length > 0)
        : -1;
      if (matchedFlagIdx >= 0) {
        nextSourceIdx = matchedFlagIdx;
      } else if (!directSource || directSource.episodes.length === 0) {
        const firstPlayableIdx = sources.findIndex(s => s.episodes.length > 0);
        nextSourceIdx = firstPlayableIdx >= 0 ? firstPlayableIdx : 0;
      }
    }

    const targetSource = sources[nextSourceIdx];
    const targetEpisodes = targetSource?.episodes ?? [];
    if (targetEpisodes.length === 0) {
      return { sourceIdx: nextSourceIdx, epIdx: 0 };
    }

    let nextEpIdx = rawEpIdx;
    const routeChanged = nextSourceIdx !== rawSourceIdx;

    if ((routeChanged || requestedResume) && intendedEpName && targetEpisodes[rawEpIdx]?.name !== intendedEpName) {
      const exactIdx = targetEpisodes.findIndex(e => e.name === intendedEpName);
      if (exactIdx >= 0) {
        nextEpIdx = exactIdx;
      } else if (tmdbMeta && cachedSource) {
        const cachedGrouping = groupEpisodesByTmdb(cachedSource.episodes, tmdbMeta);
        const intendedCanonical = cachedGrouping.byEpisodeIndex.get(rawEpIdx);
        if (intendedCanonical) {
          const targetGrouping = groupEpisodesByTmdb(targetEpisodes, tmdbMeta);
          const alignedIdx = targetGrouping.byRef.get(intendedCanonical.ref)?.primary?.idx;
          if (alignedIdx !== undefined) {
            nextEpIdx = alignedIdx;
          }
        }
      }
    }

    if (nextEpIdx < 0 || nextEpIdx >= targetEpisodes.length) {
      nextEpIdx = Math.max(0, Math.min(nextEpIdx, targetEpisodes.length - 1));
    }

    // 多季网盘合集在当前季打开时，若初始下标落到明确属于其他季的文件（如 ep=0 的 S01E01），自动切到本季首个可播分集
    if (
      tmdbMeta &&
      tmdbMeta.mediaType === 'tv' &&
      targetEpisodes[nextEpIdx] &&
      isEpisodeSeasonMismatch(targetEpisodes[nextEpIdx].name, tmdbMeta)
    ) {
      const targetGrouping = groupEpisodesByTmdb(targetEpisodes, tmdbMeta);
      const firstPlayableIdx = targetGrouping.playableItems[0]?.primary?.idx;
      if (firstPlayableIdx !== undefined) {
        nextEpIdx = firstPlayableIdx;
      }
    }

    return { sourceIdx: nextSourceIdx, epIdx: nextEpIdx };
  }, [
    info?.sources,
    rawSourceIdx,
    rawEpIdx,
    urlFlag,
    fromHistory,
    requestedResume,
    cachedSourceMatch,
    tmdbMeta,
  ]);

  useEffect(() => {
    if (!info || info.sources.length === 0 || epIdx < 0) return;
    const resolvedFlag = info.sources[sourceIdx]?.flag;
    if (sourceIdx === rawSourceIdx && epIdx === rawEpIdx && (!fromHistory || urlFlag === resolvedFlag)) return;
    const next = new URLSearchParams(searchParams);
    next.set('source', String(sourceIdx));
    next.set('ep', String(epIdx));
    if (resolvedFlag) next.set('flag', resolvedFlag);
    else next.delete('flag');
    setSearchParams(next, { replace: true, state: location.state });
  }, [info, sourceIdx, epIdx, rawSourceIdx, rawEpIdx, fromHistory, urlFlag, searchParams, setSearchParams, location.state]);

  const currentSite = detailData?.site;
  const siteName = currentSite?.name || cachedSourceMatch?.siteName || decodedSiteKey;
  const isAndroidJarSite = currentSite?.runtime === 'android-jar';
  const currentSource = info?.sources[sourceIdx];
  const currentEpisode = currentSource?.episodes[epIdx];
  const currentSourceFlag = currentSource?.flag ?? '';
  const currentEpisodeUrl = currentEpisode?.url ?? '';
  const currentEpisodeName = currentEpisode?.name ?? '';
  const pairedUrl = useMemo(() => info && pairedCmsStream(info.sources, sourceIdx, epIdx),
    [info, sourceIdx, epIdx]);
  const directUrl = !selectedParseName && currentSite?.direct
    ? pairedUrl ?? (isDirectMediaUrl(currentEpisodeUrl) ? currentEpisodeUrl : undefined)
    : undefined;

  const [baseResolved, setResolved] = useState<PlayResolveResponse | null>(null);
  const [resolvedEpKey, setResolvedEpKey] = useState<string>('');
  const [mediaInfo, setMediaInfo] = useState<PlayerMediaInfo | null>(null);
  const [headerFormat, setHeaderFormat] = useState<ClientMediaFormatInfo | null>(null);
  const [telemetry, setTelemetry] = useState<PlayerTelemetrySnapshot | null>(null);
  const [statsPanelOpen, setStatsPanelOpen] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [resolveError, setResolveError] = useState<string | null>(null);
  const [resolveRetryKey, setResolveRetryKey] = useState(0);
  // 站点后台刷新可能只更换临时签名。已起播的同一集继续使用当前连接，重试或换集时取新地址。
  const selection = JSON.stringify([
    decodedSiteKey, decodedVodId, currentSourceFlag, epIdx, currentEpisodeName, selectedParseName, resolveRetryKey,
  ]);
  const currentEpKey = ready?.selection === selection
    ? ready.key
    : episodeKey(decodedSiteKey, decodedVodId, currentSourceFlag, currentEpisodeUrl);
  const tvNative = androidShell?.isTv && mobileAutoNative && tvFallback !== currentEpKey;
  const forceRefreshNextRef = useRef(false);
  const triggerResolveRetry = useCallback(() => {
    forceRefreshNextRef.current = true;
    setResolveRetryKey(k => k + 1);
  }, []);
  const [showPanConfigModal, setShowPanConfigModal] = useState(false);

  const panDiagnosis = useMemo(
    () =>
      diagnosePlayPanError({
        flagName: currentSourceFlag,
        episodeUrl: currentEpisodeUrl,
        vodId: info?.vod_id,
        siteKey: decodedSiteKey,
        siteName,
        errorMessage: resolveError,
      }),
    [currentSourceFlag, currentEpisodeUrl, info?.vod_id, decodedSiteKey, siteName, resolveError],
  );

  const [baseUrl, setActiveUrl] = useState<string>('');
  const [playerNotice, setPlayerNotice] = useState<string | null>(null);
  const [fatalError, setFatalError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const currentProgressRef = useRef<number>(0);
  const playerWrapRef = useRef<HTMLDivElement>(null);
  const switchResumeRef = useRef<{ key: string; time: number } | null>(null);
  const playbackPosition = useCallback(() =>
    playerWrapRef.current?.querySelector('video')?.currentTime || currentProgressRef.current, []);
  const knownDurationRef = useRef<number>(0);
  const triedExtCorsRef = useRef(false);
  const playedSuccessfullyRef = useRef(false);
  const autoTriedRoutesRef = useRef<Set<number>>(new Set());
  const autoSwitchEpisodeKeyRef = useRef<string>('');
  const routeItemsRef = useRef<
    Array<{
      sourceIdx: number;
      flag: string;
      hasCurrentEpisode: boolean;
      targetEpIdx: number;
      isActive: boolean;
      isDead: boolean;
    }>
  >([]);
  const goToEpisodeRef = useRef<((nextSourceIdx: number, nextEpIdx: number) => void) | null>(null);
  const routeDropdownRef = useRef<HTMLDivElement | null>(null);
  const activeEpisodeBtnRef = useRef<HTMLElement | null>(null);
  const [routeDropdownOpen, setRouteDropdownOpen] = useState(false);
  const [onlyPlayableEps, setOnlyPlayableEps] = useState(false);
  const [expandedEpisodeRef, setExpandedEpisodeRef] = useState<string | null>(null);

  // 点击外部或按 Escape 时关闭线路下拉浮层
  useEffect(() => {
    if (!routeDropdownOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (routeDropdownRef.current && !routeDropdownRef.current.contains(e.target as Node)) {
        setRouteDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRouteDropdownOpen(false);
    };
    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [routeDropdownOpen]);

  // 切换剧集或站点时重置下拉状态与筛选
  useEffect(() => {
    setRouteDropdownOpen(false);
    setOnlyPlayableEps(false);
  }, [decodedSiteKey, decodedVodId]);

  // 选集列表：仅桌面双栏侧边栏内自动定位当前集，避免手机端触发外层页面跳滚
  useEffect(() => {
    if (typeof window !== 'undefined' && window.innerWidth < 1024) return;
    const rafId = requestAnimationFrame(() => {
      activeEpisodeBtnRef.current?.scrollIntoView({
        block: 'nearest',
        behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
      });
    });
    return () => cancelAnimationFrame(rafId);
  }, [epIdx, sourceIdx, decodedSiteKey, decodedVodId, currentSource?.episodes.length, wideScreen]);

  // 播放可能比实时详情更早就绪，优先使用详情页 / 观看历史已拿到的同站同集进度。
  const episodeHistory = useMemo(() => {
    const cached = queryClient.getQueryData<{ items: WatchHistoryItem[] }>(['history'])?.items.find(
      h => h.siteKey === decodedSiteKey && h.vodId === decodedVodId,
    );
    const detail = detailData?.history ?? queryClient.getQueryData<{ history: WatchHistoryItem | null }>(
      ['spider', 'detail', decodedSiteKey, decodedVodId],
    )?.history;
    const h = cached && (!detail || cached.updatedAt > detail.updatedAt) ? cached : detail;
    const resume = requestedResume?.playFlag === currentSourceFlag && requestedResume.episodeName === currentEpisodeName
      ? requestedResume : undefined;
    if (!h || (h.tmdbSeason && tmdbType === 'tv' && h.tmdbSeason !== tmdbSeason)) return resume;
    if (h.playFlag ? h.playFlag !== currentSourceFlag : h.sourceIndex !== sourceIdx) return resume;
    if (h.episodeName ? h.episodeName !== currentEpisodeName : h.episodeIndex !== epIdx) return resume;
    return resume && resume.updatedAt > h.updatedAt ? resume : h;
  }, [queryClient, detailData?.history, decodedSiteKey, decodedVodId, sourceIdx, epIdx,
    currentSourceFlag, currentEpisodeName, tmdbType, tmdbSeason, requestedResume]);

  const initialTime = episodeHistory && episodeHistory.progress > 5 &&
    !(episodeHistory.duration > 0 && episodeHistory.progress >= episodeHistory.duration * 0.95)
      ? episodeHistory.progress : 0;

  const quarkSource = !inNativeShell && baseUrl && resolvedEpKey === currentEpKey && !selectedParseName
    ? baseResolved?.quark : undefined;
  const quality = useQuarkQuality({
    source: quarkSource, player: playerWrapRef, position: currentProgressRef, duration: knownDurationRef,
    casting: Boolean(activeCastDevice), onNotice: setPlayerNotice,
  });
  const variant = quality.stream;
  const activeUrl = variant?.url ?? baseUrl;
  const resolved = useMemo<PlayResolveResponse | null>(() => {
    if (!baseResolved || !variant) return baseResolved;
    return {
      ...baseResolved, rawUrl: variant.url, format: variant.format,
      streamType: variant.format.includes('mpegurl') ? 'hls' : 'auto',
    };
  }, [baseResolved, variant]);
  const quarkCloud = Boolean(variant || (quarkSource && !quarkSource.original));

  useEffect(() => {
    if (episodeHistory?.duration) {
      knownDurationRef.current = Math.max(knownDurationRef.current, episodeHistory.duration);
    }
  }, [episodeHistory]);

  // 解析当前剧集的直链地址（纯前端直连播放，严禁服务端拉流代理、转码与探测）
  useEffect(() => {
    if (!currentSourceFlag || !currentEpisodeUrl) {
      setResolving(false);
      setResolved(null);
      setResolvedEpKey('');
      setResolveError(null);
      setFatalError(null);
      setNeedsExtension(false);
      setActiveUrl('');
      setMediaInfo(null);
      setHeaderFormat(null);
      return;
    }
    if (directUrl && activeUrl === directUrl && readyKey && !fatalError && !forceRefreshNextRef.current) {
      setReady({ selection, key: currentEpKey });
      setResolvedEpKey(currentEpKey);
      return;
    }
    let cancelled = false;

    const run = async () => {
      setResolving(true);
      setReady(null);
      setResolved(null);
      setResolveError(null);
      setPlayerNotice(null);
      setFatalError(null);
      if (autoSwitchEpisodeKeyRef.current !== `${decodedSiteKey}|${decodedVodId}|${currentEpisodeName}`) {
        autoSwitchEpisodeKeyRef.current = `${decodedSiteKey}|${decodedVodId}|${currentEpisodeName}`;
        autoTriedRoutesRef.current = new Set();
      }
      setNeedsExtension(false);
      setMediaInfo(null);
      setHeaderFormat(null);
      const embedded = getEmbeddedNativePlayer();
      setActiveEngine(embedded ? (embedded.platform === 'ios' ? 'ios-native' : 'mpv') : 'native');
      triedExtCorsRef.current = false;
      playedSuccessfullyRef.current = false;
      const resume = switchResumeRef.current;
      switchResumeRef.current = null;
      currentProgressRef.current = resolvedEpKey === currentEpKey
        ? playbackPosition()
        : resume?.key === currentEpKey ? resume.time : 0;
      knownDurationRef.current = episodeHistory?.duration || 0;
      danmakuReqSeqRef.current += 1;
      setDanmakuLoading(false);
      setDanmakuItems([]);
      setDanmakuSourceLabel(null);
      setDanmakuCandidates([]);
      setActiveDanmakuCandidateId(null);
      setDanmakuNotice(null);
      setDanmakuUsedBinding(false);
      setResolvedEpKey('');
      setNextCountdown(null);
      outroTriggeredRef.current = false;
      setActiveUrl('');

      try {
        const shouldForceRefresh = forceRefreshNextRef.current;
        forceRefreshNextRef.current = false;
        const prepared = !shouldForceRefresh && getPreparedPlay(
          decodedSiteKey, currentSourceFlag, currentEpisodeUrl, selectedParseName,
        );
        let res: PlayResolveResponse;
        if (!shouldForceRefresh && directUrl) {
          // 服务端已确认该 CMS 将媒体地址原样返回。保留下方直连、扩展和原生壳的检查。
          res = {
            rawUrl: directUrl, proxyUrl: '', sessionId: '', parse: 0,
            availableParses: currentSite?.availableParses, subs: EMPTY_SUBS, probe: null,
          };
        } else if (prepared) {
          res = prepared;
        } else {
          try {
            res = await api.resolvePlay(
              decodedSiteKey,
              currentSourceFlag,
              currentEpisodeUrl,
              false,
              selectedParseName || undefined,
              shouldForceRefresh,
            );
          } catch (firstErr) {
            const msg = firstErr instanceof Error ? firstErr.message.toLowerCase() : '';
            const isTransient =
              msg.includes('fetch failed') ||
              msg.includes('failed to fetch') ||
              msg.includes('load failed') ||
              msg.includes('networkerror') ||
              msg.includes('桥接连接中断') ||
              msg.includes('502') ||
              msg.includes('504');
            if (!isTransient || cancelled) throw firstErr;
            await new Promise(r => setTimeout(r, 900));
            if (cancelled) return;
            res = await api.resolvePlay(
              decodedSiteKey,
              currentSourceFlag,
              currentEpisodeUrl,
              false,
              selectedParseName || undefined,
              true,
            );
          }
        }
        if (cancelled) return;
        // 从详情页透传的快照可先于站点信息到达，仅对服务端原样返回的分享页使用配对结果。
        if (pairedUrl && !selectedParseName && res.parse === 0 && !res.rawHeaders &&
            res.rawUrl === currentEpisodeUrl && currentSite?.direct !== false) {
          res = { ...res, rawUrl: pairedUrl, streamType: 'hls' };
        }
        preconnectOrigin(res.rawUrl);
        setResolved(res);
        setResolvedEpKey(currentEpKey);

        // Windows 桌面端（Tauri + libmpv）：直连所有非本机流，由 libmpv 原生注入请求头（0 插件 / 0 VPS 流量）
        if (desktopShell) {
          if (isDirectPlayableInNativeShell(res.rawUrl)) {
            setUsedExtDirect(true);
            setActiveUrl(res.rawUrl);
            return;
          }
          setUsedExtDirect(false);
          setFatalError(
            '该线路返回的是服务端本机中转地址，不支持客户端直连（已禁止服务器代理），请切换其他线路或换站',
          );
          return;
        }

        // Android / iOS 客户端壳：通过本机 127.0.0.1 直连桥接改写 WebView 播放地址，同时支持一键/自动唤起原生硬解播放器
        if (mobileShell) {
          if (isDirectPlayableInNativeShell(res.rawUrl)) {
            const isHlsStream =
              res.streamType === 'hls' ||
              res.rawUrl.toLowerCase().includes('.m3u8') ||
              Boolean(res.format?.toLowerCase().includes('hls'));
            const needsShellProxy =
              Boolean(res.hasCustomHeaders) ||
              !isHlsStream ||
              (typeof window !== 'undefined' &&
                window.location.protocol === 'https:' &&
                /^http:\/\//i.test(res.rawUrl));
            if (needsShellProxy) {
              const proxiedUrl = await rewriteUrlForNativeShell(
                res.rawUrl,
                res.rawHeaders ?? {},
                0,
              );
              if (cancelled) return;
              setUsedExtDirect(true);
              setActiveUrl(proxiedUrl);
              return;
            }
            setUsedExtDirect(false);
            setActiveUrl(res.rawUrl);
            return;
          }
          setUsedExtDirect(false);
          setFatalError(
            '该线路返回的是服务端本机中转地址，不支持客户端直连（已禁止服务器代理），请切换其他线路或换站',
          );
          return;
        }

        if (canUseBrowserDirect(res)) {
          // 如果已装扩展，顺手为公开直链补 CORS 响应头，以便必要时前端 WASM 引擎也能无缝 Range 拉流
          if (extInstalledRef.current && isPublicHttpUrlForBrowser(res.rawUrl)) {
            const applied = await applyDirectPlayRule(res.rawUrl, {}, 0);
            if (cancelled) return;
            setUsedExtDirect(applied.ok);
          } else {
            setUsedExtDirect(false);
            void clearDirectPlayRule(0);
          }
          setActiveUrl(res.rawUrl);
          return;
        }

        if (canUseExtensionDirect(res)) {
          let hasExt = extInstalledRef.current;
          if (!hasExt) {
            const ping = await pingDirectPlayExtension();
            if (cancelled) return;
            hasExt = ping.installed;
          }
          if (hasExt) {
            const applied = await applyDirectPlayRule(res.rawUrl, res.rawHeaders!, 0);
            if (cancelled) return;
            if (applied.ok) {
              setUsedExtDirect(true);
              setActiveUrl(res.rawUrl);
              return;
            }
            setUsedExtDirect(false);
            setFatalError(
              applied.error || '直连扩展注入请求头失败，请更新或刷新扩展后重试',
            );
            return;
          }
          setUsedExtDirect(false);
          setNeedsExtension(true);
          return;
        }

        setUsedExtDirect(false);
        void clearDirectPlayRule(0);
        const isMixedHttp =
          typeof window !== 'undefined' &&
          window.location.protocol === 'https:' &&
          /^http:\/\//i.test(res.rawUrl);
        setFatalError(
          isMixedHttp
            ? '该线路为 HTTP 直链，HTTPS 页面下浏览器拦截混合内容（已禁止服务器代理），请切换 HTTPS 线路或换站'
            : '该线路返回的是本地/非公网中转地址，不支持纯前端直连（已禁止服务器代理），请切换其他线路或换站',
        );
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
  }, [
    currentEpKey,
    selectedParseName,
    resolveRetryKey,
  ]);

  const handleFatalError = useCallback(
    (msg: string) => {
      if (quality.recover()) return;
      if (
        mobileShell &&
        !triedExtCorsRef.current &&
        resolved?.rawUrl &&
        activeUrl === resolved.rawUrl &&
        isDirectPlayableInNativeShell(resolved.rawUrl)
      ) {
        triedExtCorsRef.current = true;
        void rewriteUrlForNativeShell(resolved.rawUrl, resolved.rawHeaders ?? {}, 0).then(
          proxiedUrl => {
            if (proxiedUrl && proxiedUrl !== activeUrl) {
              setUsedExtDirect(true);
              setActiveUrl(proxiedUrl);
              setPlayerReloadKey(k => k + 1);
            } else {
              setFatalError(msg);
            }
          },
        );
        return;
      }
      if (
        !inNativeShell &&
        !triedExtCorsRef.current &&
        extInstalledRef.current &&
        resolved &&
        !usedExtDirect &&
        isPublicHttpUrlForBrowser(resolved.rawUrl)
      ) {
        triedExtCorsRef.current = true;
        void applyDirectPlayRule(resolved.rawUrl, resolved.rawHeaders ?? {}, 0).then(applied => {
          if (applied.ok) {
            setUsedExtDirect(true);
            setPlayerReloadKey(k => k + 1);
          } else {
            setFatalError(msg);
          }
        });
        return;
      }

      // 将起播即致命报错的线路标记为失效（如 avformat can't open input / 404），同步反映到外层线路列表
      if (decodedSiteKey && currentSourceFlag && currentEpisodeUrl) {
        markRouteProbeDead(decodedSiteKey, currentSourceFlag, currentEpisodeUrl, msg);
        refreshProbes();
      }

      // 起播失败只自动切到同一集，不能用备用线路的第一集覆盖原观看记录。
      if (!playedSuccessfullyRef.current && goToEpisodeRef.current) {
        autoTriedRoutesRef.current.add(sourceIdx);
        const nextRoute = routeItemsRef.current.find(
          r =>
            r.sourceIdx !== sourceIdx &&
            r.hasCurrentEpisode &&
            !r.isDead &&
            !autoTriedRoutesRef.current.has(r.sourceIdx),
        );
        if (nextRoute) {
          setPlayerNotice(`线路「${currentSourceFlag}」无法播放，已自动切换至「${nextRoute.flag}」`);
          goToEpisodeRef.current(nextRoute.sourceIdx, nextRoute.targetEpIdx);
          return;
        }
      }

      const friendlyMsg = /avformat can't open input/i.test(msg)
        ? `当前视频源已失效或无法打开（${msg}）`
        : msg;
      setFatalError(friendlyMsg);
    },
    [
      mobileShell,
      inNativeShell,
      resolved,
      activeUrl,
      usedExtDirect,
      decodedSiteKey,
      currentSourceFlag,
      currentEpisodeUrl,
      sourceIdx,
      refreshProbes,
      quality.recover,
    ],
  );

  // TMDB 分集匹配与规范分组（TMDB 为主，原站填充；同一集多条源收入本集线路切换）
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

  const [aiMatches, setAiMatches] = useState<Record<string, string>>({});
  const completedAiSigRef = useRef<string>('');
  const pendingAiPayloadRef = useRef<{ names: string[]; title: string } | null>(null);

  useEffect(() => {
    completedAiSigRef.current = '';
    setAiMatches({});
  }, [episodeGroupKey]);

  const pendingAiMatch = useMemo(() => {
    if (!tmdbMeta || tmdbMeta.mediaType !== 'tv' || !currentSource || !episodeGroupKey) return null;
    const names = currentSource.episodes.map(e => e.name);
    if (names.length <= 1) return null;
    if (mixedVarietyRefs(names, tmdbMeta) || isAmbiguousMixedVariety(names, tmdbMeta)) return null;
    const overrides = epOverridesRes?.overrides ?? {};
    const byOrder = shouldNumberByOrder(names);
    const pending = names.filter(
      (name, idx) =>
        overrides[name] === undefined &&
        !isEpisodeSeasonMismatch(name, tmdbMeta) &&
        matchEpisodeRef(name, idx, byOrder, tmdbMeta) === null &&
        extractOverflowEpisodeNumber(name, idx, byOrder, tmdbMeta) === null,
    );
    if (pending.length === 0) return null;
    return {
      sig: `${episodeGroupKey}||${currentSource.flag}||${pending.join('\u0001')}`,
      names: pending,
      title: info?.vod_name || tmdbMeta.title,
    };
  }, [tmdbMeta, currentSource, episodeGroupKey, epOverridesRes?.overrides, info?.vod_name]);

  const pendingAiSig = pendingAiMatch?.sig ?? '';
  pendingAiPayloadRef.current = pendingAiMatch
    ? { names: pendingAiMatch.names, title: pendingAiMatch.title }
    : null;

  useEffect(() => {
    if (!pendingAiSig || !tmdbMeta || tmdbMeta.mediaType !== 'tv' || !episodeGroupKey) return;
    if (completedAiSigRef.current === pendingAiSig) return;
    const payload = pendingAiPayloadRef.current;
    if (!payload || payload.names.length === 0) return;

    let cancelled = false;
    const timer = setTimeout(() => {
      if (cancelled) return;
      void api
        .matchEpisodesWithAi({
          groupKey: episodeGroupKey,
          title: payload.title,
          names: payload.names,
          tmdbType: tmdbMeta.mediaType,
          tmdbID: tmdbMeta.tmdbID,
          season: tmdbSeason,
        })
        .then(res => {
          if (cancelled) return;
          completedAiSigRef.current = pendingAiSig;
          const incoming = res.matches ?? {};
          const keys = Object.keys(incoming);
          if (keys.length > 0) {
            setAiMatches(prev => {
              let changed = false;
              for (const k of keys) {
                if (prev[k] !== incoming[k]) {
                  changed = true;
                  break;
                }
              }
              return changed ? { ...prev, ...incoming } : prev;
            });
          }
        })
        .catch(() => {
          // ignore
        });
    }, 300);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [pendingAiSig, episodeGroupKey, tmdbMeta?.mediaType, tmdbMeta?.tmdbID, tmdbSeason]);

  const tmdbGrouping = useMemo(
    () =>
      groupEpisodesByTmdb(
        currentSource?.episodes ?? [],
        tmdbMeta,
        epOverridesRes?.overrides ?? {},
        aiMatches,
      ),
    [currentSource?.episodes, tmdbMeta, epOverridesRes?.overrides, aiMatches],
  );

  const currentCanonical = tmdbGrouping.isTmdbCanonical
    ? (tmdbGrouping.byEpisodeIndex.get(epIdx) ?? null)
    : null;

  const historyEpisode = useMemo(() => {
    if (!info || !currentSourceFlag || !currentEpisodeName) return null;
    const imageBase = (tmdbMeta?.imageBase || 'https://image.tmdb.org').replace(/\/+$/, '');
    const still = currentCanonical?.tmdbEp.stillPath;
    return {
      siteKey: decodedSiteKey,
      siteName,
      vodId: info.vod_id,
      vodName: tmdbMeta?.title || info.vod_name,
      vodPic: tmdbMeta?.posterPath ? `${imageBase}/t/p/w342${tmdbMeta.posterPath}` : info.vod_pic,
      vodBackdrop: still ? `${imageBase}/t/p/w300${still}`
        : tmdbMeta?.backdropPath ? `${imageBase}/t/p/w780${tmdbMeta.backdropPath}` : info.vod_pic_slide,
      sourceIndex: sourceIdx,
      episodeIndex: epIdx,
      playFlag: currentSourceFlag,
      episodeName: currentEpisodeName,
      episodeTitle: currentCanonical?.title,
      ...(tmdbType && tmdbId ? { tmdbType, tmdbId, tmdbSeason } : {}),
    };
  }, [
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
    currentCanonical?.title,
    currentCanonical?.tmdbEp.stillPath,
  ]);

  useEffect(() => {
    const flushOnLeave = () => {
      if (historyEpisode && currentProgressRef.current > 3) {
        const payload = {
          ...historyEpisode,
          progress: currentProgressRef.current,
          duration: knownDurationRef.current,
        };
        void accountFetch('/api/history', {
          method: 'POST', keepalive: true, credentials: 'include',
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
        }).catch(() => {});
      }
    };
    window.addEventListener('pagehide', flushOnLeave);
    return () => {
      window.removeEventListener('pagehide', flushOnLeave);
    };
  }, [historyEpisode]);

  const handleProgress = useCallback(
    (time: number, duration: number) => {
      const effectiveTime = time;
      const effectiveDuration = Math.max(duration > 0 ? duration : 0, knownDurationRef.current);

      currentProgressRef.current = effectiveTime;
      if (effectiveDuration > 0) {
        knownDurationRef.current = effectiveDuration;
      }

      if (!historyEpisode) return;
      void api
        .saveHistory({
          ...historyEpisode,
          progress: effectiveTime,
          duration: effectiveDuration,
        })
        .then(() => {
          void queryClient.invalidateQueries({ queryKey: ['history'] });
        })
        .catch(() => {
          // ignore
        });
    },
    [historyEpisode, queryClient],
  );

  const activePlayableIdx = currentCanonical
    ? tmdbGrouping.playableItems.findIndex(item => item.ref === currentCanonical.ref)
    : -1;

  const prevTargetIdx = useMemo(() => {
    if (tmdbGrouping.isTmdbCanonical && activePlayableIdx >= 0) {
      return activePlayableIdx > 0
        ? (tmdbGrouping.playableItems[activePlayableIdx - 1]?.primary?.idx ?? null)
        : null;
    }
    return epIdx > 0 ? epIdx - 1 : null;
  }, [tmdbGrouping, activePlayableIdx, epIdx]);

  const nextTargetIdx = useMemo(() => {
    if (epIdx < 0) return null;
    if (tmdbGrouping.isTmdbCanonical && activePlayableIdx >= 0) {
      return activePlayableIdx + 1 < tmdbGrouping.playableItems.length
        ? (tmdbGrouping.playableItems[activePlayableIdx + 1]?.primary?.idx ?? null)
        : null;
    }
    return currentSource && epIdx + 1 < currentSource.episodes.length ? epIdx + 1 : null;
  }, [tmdbGrouping, activePlayableIdx, currentSource, epIdx]);

  const nextEpisodeLabel = useMemo(() => {
    if (tmdbGrouping.isTmdbCanonical && activePlayableIdx >= 0) {
      return tmdbGrouping.playableItems[activePlayableIdx + 1]?.title ?? '';
    }
    return nextTargetIdx !== null ? (currentSource?.episodes[nextTargetIdx]?.name ?? '') : '';
  }, [tmdbGrouping, activePlayableIdx, nextTargetIdx, currentSource]);

  const hasNext = nextTargetIdx !== null;

  // 当前集若包含多个视频候选，默认展开其内联视频源抽屉
  const currentCanonicalRef = currentCanonical?.ref ?? null;
  const currentCanonicalCandidateCount = currentCanonical?.candidates.length ?? 0;
  useEffect(() => {
    if (currentCanonicalRef && currentCanonicalCandidateCount > 1) {
      setExpandedEpisodeRef(currentCanonicalRef);
    } else {
      setExpandedEpisodeRef(null);
    }
  }, [currentCanonicalRef, currentCanonicalCandidateCount, sourceIdx]);

  // 当前站点的线路综合评测（供线路下拉框展示本机实测清晰度 / 失效状态，并优先排好线路）
  const currentSiteRank = useMemo(() => {
    if (!info) return null;
    const ctx = buildRankContext(tmdbType === 'movie' ? 'movie' : 'tv', tmdbMeta, {
      pinnedKeys: pinnedKeysSet,
      healthRecords: siteHealthData?.records,
    });
    return evaluateSourceRank(decodedSiteKey, siteName, info, ctx, 'balanced');
  }, [info, tmdbType, tmdbMeta, pinnedKeysSet, siteHealthData?.records, probeVersion, decodedSiteKey, siteName]);

  // 线路维度列表（严格按 src.flag 聚合，不把单集多视频混进线路栏）+ 空资源集的跨线路可播索引
  const { routeItems, otherRoutesByEpisodeRef } = useMemo(() => {
    const routes: Array<{
      sourceIdx: number;
      flag: string;
      playableCount: number;
      totalCount: number;
      currentEpCount: number;
      hasCurrentEpisode: boolean;
      targetEpIdx: number;
      isActive: boolean;
      rankedFlag: RankedFlag | null;
      rankOrder: number;
      isDead: boolean;
    }> = [];
    const altMap = new Map<string, Array<{ sourceIdx: number; flag: string; epIdx: number }>>();
    if (!info) return { routeItems: routes, otherRoutesByEpisodeRef: altMap };

    const rankByIdx = new Map<number, { rf: RankedFlag; order: number }>();
    currentSiteRank?.rankedFlags.forEach((rf, order) => {
      rankByIdx.set(rf.flagIdx, { rf, order });
    });

    const overrides = epOverridesRes?.overrides ?? {};
    info.sources.forEach((src, sIdx) => {
      const rankEntry = rankByIdx.get(sIdx);
      const rankedFlag = rankEntry?.rf ?? null;
      const rankOrder = rankEntry?.order ?? sIdx;
      const isDead = Boolean(rankedFlag?.isDead && !(currentSite?.direct && pairedCmsStream(info.sources, sIdx, 0)));

      if (tmdbGrouping.isTmdbCanonical) {
        const grouping =
          sIdx === sourceIdx
            ? tmdbGrouping
            : groupEpisodesByTmdb(src.episodes, tmdbMeta, overrides, aiMatches);

        if (sIdx !== sourceIdx) {
          for (const item of grouping.playableItems) {
            if (!item.primary) continue;
            const list = altMap.get(item.ref);
            const entry = { sourceIdx: sIdx, flag: src.flag, epIdx: item.primary.idx };
            if (list) list.push(entry);
            else altMap.set(item.ref, [entry]);
          }
        }

        const matched = currentCanonical ? grouping.byRef.get(currentCanonical.ref) : undefined;
        if (matched && matched.primary) {
          routes.push({
            sourceIdx: sIdx,
            flag: src.flag,
            playableCount: grouping.playableItems.length,
            totalCount: grouping.items.length,
            currentEpCount: matched.candidates.length,
            hasCurrentEpisode: true,
            targetEpIdx: sIdx === sourceIdx ? epIdx : matched.primary.idx,
            isActive: sIdx === sourceIdx,
            rankedFlag,
            rankOrder,
            isDead,
          });
          return;
        }

        const sameNameIdx = currentEpisode
          ? src.episodes.findIndex(e => e.name === currentEpisode.name)
          : -1;
        const firstPlayable = grouping.playableItems[0]?.primary?.idx;
        const fallbackIdx =
          sameNameIdx >= 0
            ? sameNameIdx
            : firstPlayable !== undefined
              ? firstPlayable
              : Math.min(epIdx, Math.max(0, src.episodes.length - 1));
        routes.push({
          sourceIdx: sIdx,
          flag: src.flag,
          playableCount: grouping.playableItems.length,
          totalCount: grouping.items.length,
          currentEpCount: 0,
          hasCurrentEpisode: false,
          targetEpIdx: fallbackIdx,
          isActive: sIdx === sourceIdx,
          rankedFlag,
          rankOrder,
          isDead,
        });
        return;
      }

      const sameNameIdx = currentEpisode
        ? src.episodes.findIndex(e => e.name === currentEpisode.name)
        : -1;
      const fallbackIdx =
        sameNameIdx >= 0 ? sameNameIdx : Math.min(epIdx, Math.max(0, src.episodes.length - 1));
      const hasCurrentEpisode = sameNameIdx >= 0 || (tmdbType === 'movie' && src.episodes.length === 1);
      routes.push({
        sourceIdx: sIdx,
        flag: src.flag,
        playableCount: src.episodes.length,
        totalCount: src.episodes.length,
        currentEpCount: hasCurrentEpisode ? 1 : 0,
        hasCurrentEpisode,
        targetEpIdx: sIdx === sourceIdx ? epIdx : fallbackIdx,
        isActive: sIdx === sourceIdx,
        rankedFlag,
        rankOrder,
        isDead,
      });
    });

    routes.sort((a, b) => a.rankOrder - b.rankOrder);
    return { routeItems: routes, otherRoutesByEpisodeRef: altMap };
  }, [info, currentSite, currentSiteRank, epOverridesRes?.overrides, tmdbGrouping, currentCanonical, sourceIdx, tmdbMeta, tmdbType, aiMatches, epIdx, currentEpisode]);

  routeItemsRef.current = routeItems;

  const activeRouteItem = useMemo(
    () => routeItems.find(r => r.isActive) ?? routeItems[0] ?? null,
    [routeItems],
  );

  const tvSchedule = useMemo(() => computeTvSeasonSchedule(tmdbMeta), [tmdbMeta]);

  const { upcomingByRef, unairedCount } = useMemo(() => {
    const map = new Map<string, ReturnType<typeof getEpisodeUpcomingMeta>>();
    let count = 0;
    if (tmdbGrouping.isTmdbCanonical && tvSchedule) {
      for (const item of tmdbGrouping.items) {
        if (item.primary !== null) continue;
        const meta = getEpisodeUpcomingMeta(item.tmdbEp, item.ref, tvSchedule, item.isSpecial);
        if (meta) {
          map.set(item.ref, meta);
          count += 1;
        }
      }
    }
    return { upcomingByRef: map, unairedCount: count };
  }, [tmdbGrouping, tvSchedule]);

  const visibleTmdbItems = useMemo(() => {
    if (!tmdbGrouping.isTmdbCanonical) return [];
    return onlyPlayableEps ? tmdbGrouping.playableItems : tmdbGrouping.items;
  }, [tmdbGrouping, onlyPlayableEps]);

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
      if (currentCanonical?.isSpecial) return;
      const expectedTotal = tmdbMeta.episodeCount ?? tmdbMeta.episodes.length;
      const currentNum = currentCanonical ? currentCanonical.tmdbEp.number : epIdx + 1;
      if (expectedTotal > 1 && currentNum < expectedTotal) return;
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
    currentCanonical,
    epIdx,
    matchedFavorite?.status,
    decodedSiteKey,
    info?.vod_id,
    buildFavoriteBasePayload,
    queryClient,
    currentSource,
  ]);

  // 切换同一集的不同线路时保留进度，切到另一集或线路缺集时不带入上集的时间。
  const rememberPosition = useCallback((key: string, sameEpisode: boolean) => {
    const time = playbackPosition() || (!playedSuccessfullyRef.current ? initialTime : 0);
    switchResumeRef.current = sameEpisode && time > 0.5 ? { key, time } : null;
  }, [playbackPosition, initialTime]);

  const goToEpisode = useCallback(
    (sIdx: number, eIdx: number) => {
      const target = info?.sources[sIdx];
      const episode = target?.episodes[eIdx];
      if (!target || !episode) return;
      const sameEpisode = sIdx !== sourceIdx && (
        episode.name === currentEpisodeName ||
        routeItems.some(r => r.sourceIdx === sIdx && r.hasCurrentEpisode && r.targetEpIdx === eIdx)
      );
      if (sameEpisode) autoSwitchEpisodeKeyRef.current = `${decodedSiteKey}|${decodedVodId}|${episode.name}`;
      rememberPosition(episodeKey(decodedSiteKey, decodedVodId, target.flag, episode.url), sameEpisode);
      setSelectedParseName('');
      setNextCountdown(null);
      outroTriggeredRef.current = false;
      const next = new URLSearchParams(searchParams);
      next.delete('resume');
      next.set('source', String(sIdx));
      next.set('ep', String(eIdx));
      if (target.flag) next.set('flag', target.flag);
      else next.delete('flag');
      setSearchParams(next, {
        replace: true,
        state: navState?.resume || navState?.resumeHistory
          ? { ...navState, resume: undefined, resumeHistory: undefined } : location.state,
      });
    },
    [searchParams, setSearchParams, location.state, navState, info?.sources, sourceIdx, currentEpisodeName,
      routeItems, rememberPosition, decodedSiteKey, decodedVodId],
  );

  const switchToCrossSite = useCallback(
    (target: StoredResolvedSource, targetFlagIdx: number) => {
      const targetEps = target.vodInfo.sources[targetFlagIdx]?.episodes ?? [];
      let nextEpIdx = -1;
      let sameEpisode = false;
      if (tmdbMeta) {
        const targetGrouping = groupEpisodesByTmdb(targetEps, tmdbMeta);
        if (currentCanonical) {
          nextEpIdx = targetGrouping.byRef.get(currentCanonical.ref)?.primary?.idx ?? -1;
          sameEpisode = nextEpIdx >= 0;
        }
        if (nextEpIdx < 0 && targetGrouping.isTmdbCanonical) {
          nextEpIdx = targetGrouping.playableItems[0]?.primary?.idx ?? -1;
        }
      }
      if (nextEpIdx < 0 && currentEpisodeName) {
        nextEpIdx = targetEps.findIndex(e => e.name === currentEpisodeName);
      }
      if (nextEpIdx < 0) {
        nextEpIdx = Math.min(epIdx, Math.max(0, targetEps.length - 1));
      }
      const q = new URLSearchParams({
        source: String(targetFlagIdx),
        ep: String(nextEpIdx),
      });
      const targetFlag = target.vodInfo.sources[targetFlagIdx]?.flag;
      if (targetFlag) q.set('flag', targetFlag);
      rememberPosition(
        episodeKey(target.siteKey, target.vodInfo.vod_id, targetFlag, targetEps[nextEpIdx]?.url),
        sameEpisode || targetEps[nextEpIdx]?.name === currentEpisodeName,
      );
      setSelectedParseName('');
      if (tmdbType && tmdbId) {
        q.set('tmdbType', tmdbType);
        q.set('tmdbId', String(tmdbId));
        if (tmdbType === 'tv') q.set('season', String(tmdbSeason));
      }
      setShowSiteSwitcher(false);
      navigate(
        `/play/${encodeURIComponent(target.siteKey)}/${encodeURIComponent(target.vodInfo.vod_id)}?${q.toString()}`,
        { replace: true, state: { fromDetail, preloadedInfo: target.vodInfo } },
      );
    },
    [currentCanonical, tmdbMeta, currentEpisodeName, epIdx, tmdbType, tmdbId, tmdbSeason, navigate, fromDetail, rememberPosition],
  );

  const nextRoute = useMemo(() => {
    if (routeItems.length < 2) return null;
    const alive = routeItems.filter(r => !r.isDead || r.isActive);
    const preferred = alive.filter(r => r.hasCurrentEpisode);
    const pool = preferred.length > 1 ? preferred : alive.length > 1 ? alive : routeItems;
    return pool[(pool.findIndex(r => r.isActive) + 1) % pool.length];
  }, [routeItems]);

  const preparingRef = useRef(new Set<Promise<PlayResolveResponse>>());
  const prepareEpisode = useCallback((sIdx: number, eIdx: number, allowPan = false) => {
    if (document.hidden || shouldSkipBackgroundIdlePrefetch()) return;
    const source = info?.sources[sIdx];
    const paired = currentSite?.direct && info ? pairedCmsStream(info.sources, sIdx, eIdx) : undefined;
    const url = paired ?? source?.episodes[eIdx]?.url;
    if (!source || !url || (sIdx === sourceIdx && eIdx === epIdx)) return;
    const route = routeItems.find(r => r.sourceIdx === sIdx);
    if (route?.isDead || (!allowPan && route?.rankedFlag?.pan)) return;
    const warm = (rawUrl: string) => {
      preconnectOrigin(rawUrl);
      if (!inNativeShell && !document.hidden && isPublicHttpUrlForBrowser(rawUrl)) {
        void warmVodPlaylist(rawUrl);
      }
    };
    if (currentSite?.direct && isDirectMediaUrl(url)) {
      if (url !== activeUrl) warm(url);
      return;
    }
    const preparing = preparingRef.current;
    if (preparing.size >= 2) return;
    const task = api.resolvePlay(decodedSiteKey, source.flag, url);
    if (preparing.has(task)) return;
    preparing.add(task);
    void task.then(result => {
      if (!playerWrapRef.current || getPreparedPlay(decodedSiteKey, source.flag, url) !== result) return;
      if (!result.hasCustomHeaders && !result.rawHeaders) warm(result.rawUrl);
      else preconnectOrigin(result.rawUrl);
    }).catch(() => {}).finally(() => preparing.delete(task));
  }, [info, sourceIdx, epIdx, routeItems, currentSite, decodedSiteKey, inNativeShell, activeUrl]);

  // 出画后只预热下一集和一条同集备用线路，避免抢占当前集的解析和网络。
  useEffect(() => {
    if (!currentEpKey || readyKey !== currentEpKey || fatalError || resolving || quarkSource || tvNative) return;
    const next = window.setTimeout(() => {
      if (nextTargetIdx !== null) prepareEpisode(sourceIdx, nextTargetIdx, true);
    }, 380);
    const backup = window.setTimeout(() => {
      if (nextRoute?.hasCurrentEpisode) prepareEpisode(nextRoute.sourceIdx, nextRoute.targetEpIdx);
    }, 720);
    return () => {
      window.clearTimeout(next);
      window.clearTimeout(backup);
    };
  }, [currentEpKey, readyKey, fatalError, resolving, quarkSource, tvNative, nextTargetIdx, sourceIdx, nextRoute, prepareEpisode]);

  const prepareOnIntent = (sIdx: number, eIdx: number) => ({
    onPointerMove: (event: React.PointerEvent) => {
      if (event.pointerType === 'mouse') {
        const button = event.currentTarget;
        scheduleHoverIntent(button, () => {
          if (button.isConnected) prepareEpisode(sIdx, eIdx);
        }, 140);
      }
    },
    onPointerLeave: (event: React.PointerEvent) => cancelHoverIntent(event.currentTarget),
    onPointerDown: (event: React.PointerEvent) => {
      cancelHoverIntent(event.currentTarget);
      if (event.button === 0) prepareEpisode(sIdx, eIdx);
    },
  });

  const switchToNextSource = useCallback(() => {
    if (nextRoute) {
      setRouteDropdownOpen(false);
      goToEpisode(nextRoute.sourceIdx, nextRoute.targetEpIdx);
      return;
    }
    if (currentCanonical && currentCanonical.candidates.length > 1) {
      const idx = currentCanonical.candidates.findIndex(c => c.idx === epIdx);
      const nextCand = currentCanonical.candidates[(idx + 1) % currentCanonical.candidates.length];
      if (nextCand) goToEpisode(sourceIdx, nextCand.idx);
    }
  }, [nextRoute, currentCanonical, epIdx, sourceIdx, goToEpisode]);

  goToEpisodeRef.current = goToEpisode;

  const warmedEndingRef = useRef('');
  // 1 秒心跳：检测进入片尾区间时启动 5 秒自动连播倒计时
  const handleTimeTick = useCallback(
    (time: number, duration: number) => {
      const effectiveTime = time;
      const effectiveDuration = Math.max(duration > 0 ? duration : 0, knownDurationRef.current);
      currentProgressRef.current = effectiveTime;
      if (effectiveDuration > 0) {
        knownDurationRef.current = effectiveDuration;
      }

      if (effectiveTime >= 5) {
        tryAutoMarkWatching();
      }
      // 长视频播到片尾时，开播时预热的短期地址可能已经过期。
      if (effectiveDuration > 90 && nextTargetIdx !== null && warmedEndingRef.current !== currentEpKey &&
          effectiveDuration - effectiveTime <= 35 + (skipConfig.autoNext ? skipConfig.outroSec : 0)) {
        warmedEndingRef.current = currentEpKey;
        prepareEpisode(sourceIdx, nextTargetIdx, true);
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
    [skipConfig.autoNext, skipConfig.outroSec, hasNext, tryAutoMarkWatching, tryAutoMarkWatched,
      currentEpKey, nextTargetIdx, sourceIdx, prepareEpisode],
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
      if (nextTargetIdx !== null) {
        goToEpisode(sourceIdx, nextTargetIdx);
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setNextCountdown(c => (c !== null ? c - 1 : null));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [nextCountdown, nextTargetIdx, goToEpisode, sourceIdx]);

  const currentEpisodeDisplay = currentCanonical?.title || currentEpisode?.name || '';
  useDocumentTitle(
    info
      ? [tmdbMeta?.title || info.vod_name, currentEpisodeDisplay].filter(Boolean).join(' ')
      : '正在播放',
  );
  const currentMatchedTmdbEp = currentCanonical?.tmdbEp ?? null;
  const mgtvVideo = info && currentSource && currentMatchedTmdbEp?.name?.includes('期')
    ? findMgtvVideo(info.sources, currentSource, epIdx)
    : undefined;
  const currentDanmakuBinding = danmakuSettings.bindings?.[skipKey] ?? null;

  const runAutoDanmaku = useCallback(
    async (opts?: { sourceId?: string; ignoreBinding?: boolean; preferSiteDanmakuUrl?: string }) => {
      if (!info?.vod_name) return;
      autoDanmakuRef.current?.abort();
      const controller = new AbortController();
      autoDanmakuRef.current = controller;
      const { signal } = controller;
      const reqSeq = ++danmakuReqSeqRef.current;
      setDanmakuLoading(true);
      setDanmakuNotice(null);
      try {
        if (opts?.preferSiteDanmakuUrl) {
          try {
            const dm = await api.fetchDanmakuUrl(opts.preferSiteDanmakuUrl, signal);
            if (signal.aborted || reqSeq !== danmakuReqSeqRef.current) return;
            if (dm.items.length > 0) {
              setDanmakuItems(dm.items);
              setDanmakuSourceLabel('源站自带弹幕');
              setActiveDanmakuCandidateId(null);
              setDanmakuUsedBinding(false);
              return;
            }
          } catch {
            if (signal.aborted || reqSeq !== danmakuReqSeqRef.current) return;
            // 源站自带弹幕拉取失败时继续走弹幕库自动匹配
          }
        }

        const autoDm = await api.autoDanmaku({
          title: info.vod_name,
          episode: currentEpisodeName,
          episodeTitle: currentMatchedTmdbEp?.name,
          mgtvVideo,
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
        }, signal);
        if (signal.aborted || reqSeq !== danmakuReqSeqRef.current) return;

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
        if (autoDanmakuRef.current === controller) {
          autoDanmakuRef.current = null;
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
      mgtvVideo,
      currentMatchedTmdbEp?.number,
      currentSource?.episodes.length,
      skipKey,
    ],
  );

  // 只取消旧弹幕请求，不影响正在解析、播放的视频。
  useEffect(() => () => autoDanmakuRef.current?.abort(), [currentEpKey, danmakuSettings.enabled]);

  // 先等用户设置返回，避免默认开关触发下载。重新开启时保留本集已加载或手动选择的弹幕。
  const autoDanmakuEnabled =
    !danmakuSettingsPending && danmakuSettings.enabled && serverDanmakuSettings?.enabled !== false;
  useEffect(() => {
    if (!autoDanmakuEnabled || !currentEpKey || resolvedEpKey !== currentEpKey) return;
    if (danmakuItems.length) return;
    if (tmdbType && tmdbId && tmdbLoading) return;
    void runAutoDanmaku({ preferSiteDanmakuUrl: resolved?.danmaku || undefined });
  }, [autoDanmakuEnabled, currentEpKey, resolvedEpKey, resolved?.danmaku, tmdbType, tmdbId, tmdbLoading, runAutoDanmaku]);

  const handlePickDanmakuCandidate = useCallback(
    async (cand: DanmakuCandidate, lockShow: boolean) => {
      autoDanmakuRef.current?.abort();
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
      if (lockShow && skipKey && cand.animeId) {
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
      autoDanmakuRef.current?.abort();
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
    () => (resolved?.rawUrl ? getExternalPlayerLinks(resolved.rawUrl) : []),
    [resolved?.rawUrl],
  );

  const streamKind = useMemo<'auto' | 'hls' | 'flv' | 'dash' | 'native'>(() => {
    if (
      resolved?.streamType === 'hls' ||
      resolved?.streamType === 'flv' ||
      resolved?.streamType === 'dash'
    ) {
      return resolved.streamType;
    }
    const raw = (resolved?.rawUrl || '').toLowerCase();
    if (raw.includes('.mpd')) return 'dash';
    if (raw.includes('.m3u8') || resolved?.format?.toLowerCase().includes('hls')) return 'hls';
    if (raw.includes('.flv')) return 'flv';
    return 'auto';
  }, [resolved]);

  const fileExtHint = useMemo(
    () => inferFileExtHint(quarkCloud ? undefined : currentEpisodeName, resolved?.format),
    [quarkCloud, currentEpisodeName, resolved?.format],
  );

  const launchMobileNative = useCallback(() => {
    if (!mobileShell || !resolved?.rawUrl) return;
    const titleText = [tmdbMeta?.title || info?.vod_name, currentEpisodeDisplay]
      .filter(Boolean)
      .join(' - ');
    const pos = Math.floor(currentProgressRef.current || initialTime || 0);
    const dur = Math.floor(knownDurationRef.current || 0);
    const subsPayload = (resolved.subs ?? [])
      .map(s => ({
        name: s.name || '字幕',
        url: s.url || s.proxyUrl,
      }))
      .filter(s => Boolean(s.url));
    if (tvPicker) tvSource.current = currentSource ?? null;
    const ok = launchMobileNativePlayer({
      url: resolved.rawUrl,
      headers: resolved.rawHeaders ?? {},
      title: titleText,
      positionSec: pos,
      durationSec: dur,
      subs: subsPayload,
      hasNext: nextTargetIdx !== null,
      hasPrev: prevTargetIdx !== null,
      ...(tvPicker && currentSource ? {
        episodes: tvEpisodes(currentSource.episodes, tmdbGrouping.isTmdbCanonical ? tmdbGrouping.playableItems : null, epIdx),
        episodeIndex: epIdx,
      } : {}),
    });
    if (androidShell?.isTv) {
      setTvFallback(ok ? '' : currentEpKey);
      if (ok) setReady({ selection, key: currentEpKey });
    }
    if (!ok) {
      setPlayerNotice(
        iosShell
          ? '唤起 iOS 原生播放器失败，可继续使用网页内播放'
          : '唤起安卓原生播放器失败，可继续使用网页内播放',
      );
    }
  }, [
    mobileShell,
    iosShell,
    androidShell?.isTv, tvPicker, currentSource, tmdbGrouping, epIdx, currentEpKey, selection,
    resolved?.rawUrl,
    resolved?.rawHeaders,
    resolved?.subs,
    tmdbMeta?.title,
    info?.vod_name,
    currentEpisodeDisplay,
    initialTime,
    nextTargetIdx,
    prevTargetIdx,
  ]);

  const toggleMobileAutoNative = useCallback(() => {
    setMobileAutoNative(prev => {
      const next = !prev;
      setMobileAutoNativePlayer(next);
      return next;
    });
  }, []);

  const pauseLocalVideos = useCallback(() => {
    if (typeof document === 'undefined') return;
    document.querySelectorAll('video').forEach(v => {
      try {
        v.pause();
      } catch {
        // ignore
      }
    });
    const embedded = getEmbeddedNativePlayer();
    if (embedded) {
      void embedded.api.pause().catch(() => {});
    }
  }, []);

  const handleStopDlnaCast = useCallback(async () => {
    const dev = activeCastDevice;
    setActiveCastDevice(null);
    lastCastEpKeyRef.current = '';
    if (dev) {
      await dlnaStop(dev.id);
    }
  }, [activeCastDevice]);

  // 投屏期间切换集数/线路时，自动将新集推送到当前连接的电视
  useEffect(() => {
    if (
      !activeCastDevice ||
      !resolved?.rawUrl ||
      !currentEpKey ||
      resolvedEpKey !== currentEpKey ||
      lastCastEpKeyRef.current === currentEpKey
    ) {
      return;
    }
    lastCastEpKeyRef.current = currentEpKey;
    const castTitle = [tmdbMeta?.title || info?.vod_name, currentEpisodeDisplay]
      .filter(Boolean)
      .join(' - ');
    const hasHeaders = Boolean(resolved.rawHeaders && Object.keys(resolved.rawHeaders).length > 0);
    pauseLocalVideos();
    void castToDlnaDevice({
      deviceId: activeCastDevice.id,
      url: resolved.rawUrl,
      headers: resolved.rawHeaders ?? {},
      title: castTitle,
      positionSec: Math.floor(initialTime || 0),
      forceProxy: dlnaForceProxy || hasHeaders,
    }).then(res => {
      if (res.ok) {
        if (res.proxyMode) setActiveCastProxyMode(res.proxyMode);
      } else {
        setPlayerNotice(res.error || `切换集数投屏到「${activeCastDevice.name}」失败`);
      }
    });
  }, [
    activeCastDevice,
    resolved?.rawUrl,
    resolved?.rawHeaders,
    currentEpKey,
    resolvedEpKey,
    tmdbMeta?.title,
    info?.vod_name,
    currentEpisodeDisplay,
    initialTime,
    dlnaForceProxy,
    pauseLocalVideos,
  ]);

  // Android 壳（或旧版无内嵌播放器的 iOS 壳）：开启自动原生播放或在原生播放器内切换上下集时自动唤起独立播放器
  useEffect(() => {
    if (
      activeCastDevice ||
      !separateMobileNative ||
      !resolved?.rawUrl ||
      !currentEpKey ||
      resolvedEpKey !== currentEpKey
    ) {
      return;
    }
    const shouldLaunch = mobileAutoNative || pendingMobileNativeSwitchRef.current;
    if (!shouldLaunch) return;
    if (
      autoLaunchedMobileEpRef.current === currentEpKey &&
      !pendingMobileNativeSwitchRef.current
    ) {
      return;
    }
    autoLaunchedMobileEpRef.current = currentEpKey;
    pendingMobileNativeSwitchRef.current = false;
    launchMobileNative();
  }, [
    activeCastDevice,
    separateMobileNative,
    mobileAutoNative,
    resolved?.rawUrl,
    currentEpKey,
    resolvedEpKey,
    launchMobileNative,
  ]);

  // Android / 旧版 iOS 壳：订阅独立原生播放器回传事件
  useEffect(() => {
    if (!separateMobileNative) return;
    return subscribeMobilePlayerEvents(detail => {
      if (androidShell?.isTv && ['episode', 'next', 'prev'].includes(detail.type) && detail.currentTime) {
        handleProgress(detail.currentTime, detail.duration || knownDurationRef.current);
      }
      if (detail.type === 'episode' && androidShell?.isTv) {
        // 播放期间源站可能增集或重排。以打开原生播放器时的文件校验，而非直接沿用旧下标。
        const old = tvSource.current;
        const picked = old?.episodes[detail.episodeIndex ?? -1];
        if (!picked || !currentSource || old?.flag !== currentSource.flag) return;
        const matches = currentSource.episodes.filter(ep => ep.name === picked.name);
        const target = matches.find(ep => ep.url === picked.url) ?? (matches.length === 1 ? matches[0] : null);
        if (!target?.url) {
          setPlayerNotice('片源列表已更新，请重新选集');
          return;
        }
        pendingMobileNativeSwitchRef.current = true;
        goToEpisode(sourceIdx, currentSource.episodes.indexOf(target));
        return;
      }
      if (detail.type === 'progress') {
        const cur = typeof detail.currentTime === 'number' ? detail.currentTime : 0;
        const dur =
          typeof detail.duration === 'number' && detail.duration > 0
            ? detail.duration
            : knownDurationRef.current;
        if (cur > 0) {
          handleTimeTick(cur, dur);
          handleProgress(cur, dur);
        }
      } else if (detail.type === 'ended') {
        const dur =
          typeof detail.duration === 'number' && detail.duration > 0
            ? detail.duration
            : knownDurationRef.current;
        const cur =
          typeof detail.currentTime === 'number' && detail.currentTime > 0
            ? detail.currentTime
            : dur;
        if (cur > 0) {
          handleProgress(cur, dur);
        }
        if (hasNext && skipConfig.autoNext && nextTargetIdx !== null) {
          pendingMobileNativeSwitchRef.current = true;
          tryAutoMarkWatched();
          goToEpisode(sourceIdx, nextTargetIdx);
        } else {
          handleEnded();
        }
      } else if (detail.type === 'next') {
        if (nextTargetIdx !== null) {
          pendingMobileNativeSwitchRef.current = true;
          goToEpisode(sourceIdx, nextTargetIdx);
        }
      } else if (detail.type === 'prev') {
        if (prevTargetIdx !== null) {
          pendingMobileNativeSwitchRef.current = true;
          goToEpisode(sourceIdx, prevTargetIdx);
        }
      } else if (detail.type === 'closed') {
        const cur = typeof detail.currentTime === 'number' ? detail.currentTime : 0;
        const dur =
          typeof detail.duration === 'number' && detail.duration > 0
            ? detail.duration
            : knownDurationRef.current;
        if (cur > 0) {
          currentProgressRef.current = cur;
          handleProgress(cur, dur);
        }
        if (androidShell?.isTv) {
          requestAnimationFrame(() => {
            const button = playerWrapRef.current?.querySelector<HTMLElement>('[data-tv-native]');
            if (button) {
              window.scrollTo(0, 0);
              button.focus({ preventScroll: true });
            }
          });
        }
      } else if (detail.type === 'error') {
        if (androidShell?.isTv) setTvFallback(currentEpKey);
        const prefix = iosShell ? 'iOS 原生播放器提示：' : '安卓原生播放器提示：';
        setPlayerNotice(
          detail.message
            ? `${prefix}${detail.message}`
            : '原生播放器播放失败，可继续使用网页内播放或切换线路',
        );
      }
    });
  }, [
    separateMobileNative,
    iosShell,
    androidShell?.isTv, currentSource, currentEpKey,
    handleTimeTick,
    handleProgress,
    handleEnded,
    hasNext,
    skipConfig.autoNext,
    nextTargetIdx,
    prevTargetIdx,
    sourceIdx,
    goToEpisode,
    tryAutoMarkWatched,
  ]);

  // 纯前端直连 CDN 拉取前 64KB 文件头解析真实容器/编码/帧率/体积（0 VPS 流量）
  useEffect(() => {
    if (!activeUrl || readyKey !== currentEpKey || tvNative || quarkCloud || quarkSource?.sizeBytes) {
      setHeaderFormat(null);
      return;
    }
    const ctrl = new AbortController();
    void probeMediaHeaderInBrowser(activeUrl, ctrl.signal, resolved?.rawHeaders).then(res => {
      if (!ctrl.signal.aborted && res) {
        setHeaderFormat(res);
      }
    });
    return () => ctrl.abort();
  }, [activeUrl, resolved?.rawHeaders, readyKey, currentEpKey, tvNative, quarkCloud, quarkSource?.sizeBytes]);

  useEffect(() => {
    setTelemetry(null);
    setMountedSubs([]);
    setActiveMountedSubUrl(null);
    setPlayerSubTracks([]);
    setSelectedSubTrackId(-1);
    setSubSelectRequest(null);
  }, [currentEpKey, selectedParseName, resolveRetryKey, playerReloadKey]);

  const parsedFileFormat = useMemo(
    () => parseFormatFromFileName(currentEpisodeName, resolved?.format),
    [currentEpisodeName, resolved?.format],
  );

  const knownFileSizeBytes = variant ? variant.sizeBytes || undefined : quarkSource?.sizeBytes ||
    (!quarkCloud ? headerFormat?.fileSizeBytes || parsedFileFormat.fileSizeBytes : undefined);
  const knownSourceFps = mediaInfo?.fps || headerFormat?.fps || parsedFileFormat.fps;

  const baseRouteLabel =
    activeEngine === 'mpv'
      ? '桌面端 libmpv · 0 流量'
      : activeEngine === 'ios-native'
        ? 'iOS 硬解直连 · 0 流量'
        : activeEngine === 'wasm'
          ? '前端兼容解码 · 0 流量'
          : iosShell
            ? 'iOS 端内置直连 · 0 流量'
            : androidShell
              ? '安卓端内置直连 · 0 流量'
              : desktopShell
                ? '桌面端内置直连 · 0 流量'
                : usedExtDirect
                  ? '扩展直连 · 0 流量'
                  : '前端直连 · 0 流量';

  const shortRouteName =
    activeEngine === 'mpv'
      ? '桌面端 libmpv'
      : activeEngine === 'ios-native'
        ? 'iOS 直连'
        : activeEngine === 'wasm'
          ? '前端兼容解码'
          : iosShell
            ? 'iOS 端直连'
            : androidShell
              ? '安卓端直连'
              : desktopShell
                ? '桌面端直连'
                : usedExtDirect
                  ? '扩展直连'
                  : '前端直连';

  const detailedFormatText = useMemo(() => {
    const fromName = parsedFileFormat;
    const container =
      headerFormat?.container ||
      mediaInfo?.container ||
      fromName.container ||
      (streamKind === 'hls' ? 'HLS' : streamKind === 'flv' ? 'FLV' : streamKind === 'dash' ? 'DASH' : undefined);
    const vCodec = mediaInfo?.videoCodec || headerFormat?.videoCodec || fromName.videoCodec;
    const bitDepth = headerFormat?.bitDepth || fromName.bitDepth;
    const aCodec = mediaInfo?.audioCodec || headerFormat?.audioCodec || fromName.audioCodec;
    const aCh = mediaInfo?.audioChannels || headerFormat?.audioChannels || fromName.audioChannels;
    const fps = mediaInfo?.fps || headerFormat?.fps || fromName.fps;
    const sizeText = formatBytesShort(knownFileSizeBytes);

    const parts: string[] = [];
    if (mediaInfo && mediaInfo.width > 0 && mediaInfo.height > 0) {
      parts.push(`${mediaInfo.width}×${mediaInfo.height}`);
    }
    if (container) parts.push(container);
    const videoPart = vCodec ? (bitDepth ? `${vCodec} ${bitDepth}bit` : vCodec) : '';
    const audioPart = aCodec ? (aCh ? `${aCodec} ${aCh}` : aCodec) : '';
    if (videoPart && audioPart) parts.push(`${videoPart} / ${audioPart}`);
    else if (videoPart) parts.push(videoPart);
    else if (audioPart) parts.push(audioPart);
    if (fps) parts.push(`${fps}fps`);
    if (sizeText) parts.push(sizeText);
    return parts.join(' · ');
  }, [mediaInfo, headerFormat, parsedFileFormat, streamKind, knownFileSizeBytes]);

  // 自动识别竖屏（如 720x1280 短剧）且切集不闪烁；兼容 Web、iOS 原生壳与 Windows mpv（内嵌原生壳时保持舞台透明透出底层硬解视频）
  const isEmbeddedNative = activeEngine === 'mpv' || activeEngine === 'ios-native';
  const isPortraitVideoNow = Boolean(
    mediaInfo && mediaInfo.width > 0 && mediaInfo.height > 0 && mediaInfo.height > mediaInfo.width,
  );
  const isPortraitShow = detectedPortraitKey === portraitShowKey || isPortraitVideoNow;
  const isPortraitTheater =
    portraitOverride === 'portrait' || (portraitOverride === 'auto' && isPortraitShow);

  useBodyScrollLock(showSiteSwitcher || isPortraitTheater || mobileSheet !== null);
  useEscapeKey(showSiteSwitcher || mobileSheet !== null, () => {
    setShowSiteSwitcher(false);
    setMobileSheet(null);
  });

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

  const siteSwitcherModal = (
    <SwipeableSheet
      open={showSiteSwitcher}
      onClose={() => setShowSiteSwitcher(false)}
      ariaLabel="切换其他站点片源"
    >
      <div className="pv-switch-station flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
        <div>
          <h2 className="text-base font-medium text-white">切换其他站点片源</h2>
          <p className="mt-0.5 flex items-center gap-2 text-xs text-zinc-400 tabular-nums">
            <span>自动对齐当前集数，无需退回详情页</span>
          </p>
        </div>
        <button
          type="button"
          aria-label="关闭"
          onClick={() => setShowSiteSwitcher(false)}
          className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
      <div className="flex-1 space-y-2.5 overflow-y-auto overscroll-contain p-4">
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
                    {src.rank.allDead ? (
                      <span className="cb-pill-in rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                        全线失效
                      </span>
                    ) : (
                      <>
                        {src.rank.totalNonPanCount > 1 &&
                          src.rank.probedCount > 0 &&
                          best &&
                          !best.isDead && (
                            <span className="cb-pill-in rounded bg-amber-400/18 px-1.5 py-0.5 text-[10px] font-medium text-amber-200">
                              最优: {best.source.flag}
                            </span>
                          )}
                        {best?.quality.label && (
                          <span
                            className={`cb-pill-in rounded px-1.5 py-0.5 text-[10px] font-medium ${
                              best.quality.source === 'probe'
                                ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30'
                                : best.quality.source === 'size'
                                  ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/30'
                                  : 'bg-white/10 text-zinc-300'
                            }`}
                          >
                            {best.quality.source === 'probe'
                              ? `实测 ${best.quality.label}`
                              : best.quality.source === 'size'
                                ? `推算 ${best.quality.label}`
                                : best.quality.label}
                            {best.quality.sizeLabel ? ` · ${best.quality.sizeLabel}` : ''}
                          </span>
                        )}
                        {best?.probeMs !== null && best?.probeMs !== undefined && (
                          <span className="cb-pill-in rounded bg-emerald-500/12 px-1.5 py-0.5 text-[10px] text-emerald-300 tabular-nums">
                            {best.probeMs}ms
                          </span>
                        )}
                      </>
                    )}
                    <span className="truncate text-xs font-normal text-zinc-400">
                      {src.vodInfo.vod_name}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <RouteProbeButton siteKey={src.siteKey} rank={src.rank} onMeasured={refreshProbes} />
                    {isCurrentSite && <Check className="h-4 w-4 shrink-0 text-amber-400" />}
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {src.rank.rankedFlags.map(rf => {
                    const tagParts: string[] = [];
                    if (rf.isDead) {
                      tagParts.push('失效');
                    } else {
                      if (rf.quality.label) {
                        tagParts.push(
                          rf.quality.source === 'probe'
                            ? `实测${rf.quality.label}`
                            : rf.quality.source === 'size'
                              ? `推算${rf.quality.label}`
                              : rf.quality.label,
                        );
                      }
                      if (rf.quality.sizeLabel) tagParts.push(rf.quality.sizeLabel);
                      if (rf.probeMs !== null) tagParts.push(`${rf.probeMs}ms`);
                    }
                    const hint = tagParts.join('·');
                    return (
                      <button
                        key={`${rf.source.flag}_${rf.flagIdx}`}
                        type="button"
                        data-tv-default={isCurrentSite && rf.flagIdx === sourceIdx ? '' : undefined}
                        onClick={() => switchToCrossSite(src, rf.flagIdx)}
                        className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                          isCurrentSite && rf.flagIdx === sourceIdx
                            ? 'border-amber-400 bg-amber-400 font-semibold text-zinc-950'
                            : rf.isDead
                              ? 'border-rose-500/20 bg-rose-500/8 text-rose-300/65 line-through hover:border-rose-400/40'
                              : 'border-white/10 bg-black/30 text-zinc-200 hover:border-amber-400/50 hover:text-amber-200'
                        }`}
                      >
                        {rf.source.flag}
                        {hint ? ` · ${hint}` : ''} ({rf.rawCount})
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
      </div>
    </SwipeableSheet>
  );

  if (!info && (detailLoading || (detailIsError && sourceCacheLoading))) {
    return (
      <div className="flex min-h-[60dvh] flex-col items-center justify-center gap-3 text-zinc-400">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <p className="text-sm">正在准备播放页...</p>
      </div>
    );
  }

  if (!info) {
    const errMsg =
      detailError instanceof Error && detailError.message
        ? detailError.message
        : '当前站点暂不可用或未返回影片详情';
    return (
      <div className="safe-top mx-auto flex min-h-[60dvh] max-w-lg flex-col items-center justify-center gap-4 px-6 py-12 text-center">
        <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-rose-500/25 bg-rose-500/10">
          <AlertTriangle className="h-6 w-6 text-rose-400" strokeWidth={1.75} />
        </div>
        <div className="space-y-1.5">
          <h1 className="text-base font-semibold text-white">获取播放详情失败</h1>
          <p className="text-xs text-zinc-400">
            站点：{siteName}
            {tmdbMeta?.title ? ` · ${tmdbMeta.title}` : ''}
          </p>
          <p className="break-words text-xs leading-relaxed text-rose-300/90">{errMsg}</p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            disabled={detailFetching}
            onClick={() => void refetchDetail()}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300 disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${detailFetching ? 'animate-spin' : ''}`} strokeWidth={1.75} />
            {detailFetching ? '正在重试…' : '重试加载'}
          </button>
          {crossSiteCount > 0 && (
            <button
              type="button"
              onClick={() => setShowSiteSwitcher(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/12 px-3.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
            >
              <Layers className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
              <span className="tabular-nums">换站 ({crossSiteCount})</span>
            </button>
          )}
          <button
            type="button"
            onClick={handleBack}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.04] px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
            返回
          </button>
        </div>
        {siteSwitcherModal}
      </div>
    );
  }

  const showExtensionAction = extSupported && !inNativeShell && (!extInstalled || extNeedsUpdate);
  const quarkHeight = variant?.height || quarkSource?.height;
  const qualityControl = quarkSource && !activeCastDevice && (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="inline-flex items-center gap-1.5 text-zinc-300" aria-live="polite">
        {quality.busy && <Loader2 size={13} className="animate-spin text-amber-300" />}
        {quality.busy ? '正在获取夸克画质' : `夸克 · ${quarkHeight ? quarkHeight + 'p' : quarkCloud ? '云端' : '原画'}`}
      </span>
      <div role="group" aria-label="夸克画质" className="inline-flex rounded-xl border border-white/10 bg-black/30 p-0.5">
        {([['auto', '自动'], ['smooth', '流畅'], ['original', quarkSource.original ? '原画' : '默认']] as const).map(([id, label]) => (
          <button
            key={id}
            type="button"
            aria-pressed={quality.mode === id}
            disabled={quality.busy && id === 'smooth'}
            onClick={() => quality.choose(id)}
            className="min-h-8 rounded-[9px] px-3 font-medium text-zinc-400 hover:text-white aria-pressed:bg-amber-400/15 aria-pressed:text-amber-300 disabled:opacity-60"
          >{label}</button>
        ))}
      </div>
    </div>
  );
  const showKeyboardHints = !isTouchPrimaryDevice();
  const playAmbientThumbUrl =
    tmdbImageUrl(tmdbMeta?.imageBase, tmdbMeta?.posterPath || tmdbMeta?.backdropPath, 'w185') ||
    proxyImageUrl(info.vod_pic);

  const portraitEpCells: PortraitEpisodeCell[] = tmdbGrouping.isTmdbCanonical
    ? visibleTmdbItems.map(item => {
        const playable = item.primary !== null;
        const active = playable && item.candidates.some(c => c.idx === epIdx);
        return {
          key: item.ref,
          label: item.isSpecial ? `SP${item.tmdbEp.number}` : String(item.tmdbEp.number),
          title: item.title,
          epIdx: item.primary?.idx ?? null,
          active,
          playable,
        };
      })
    : (currentSource?.episodes ?? []).map((ep, idx) => {
        const parsed = extractEpisodeNumber(ep.name);
        return {
          key: `${ep.name}_${idx}`,
          label: parsed !== null ? String(parsed) : String(idx + 1),
          title: ep.name,
          epIdx: idx,
          active: idx === epIdx,
          playable: true,
        };
      });

  const portraitTotalCount = portraitEpCells.length;
  const portraitActiveNum = Math.max(1, portraitEpCells.findIndex(c => c.active) + 1);
  const portraitSynopsis = (
    tmdbMeta?.overview ||
    (info.vod_content ? info.vod_content.replace(/<[^>]+>/g, '').trim() : '')
  ).trim();
  const portraitPosterUrl =
    tmdbImageUrl(tmdbMeta?.imageBase, tmdbMeta?.posterPath, 'w185') || proxyImageUrl(info.vod_pic);

  const handlePortraitStageWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (!isPortraitTheater) return;
    const now = Date.now();
    if (now - lastWheelSwitchRef.current < 380 || Math.abs(e.deltaY) < 14) return;
    const target = e.deltaY > 0 ? nextTargetIdx : prevTargetIdx;
    if (target === null) return;
    lastWheelSwitchRef.current = now;
    goToEpisode(sourceIdx, target);
  };

  return (
    <div
      data-wide={wideScreen || undefined}
      data-dimmed={cinemaLightsOff || undefined}
      className={
        isPortraitTheater
          ? `pv-short-player fixed inset-0 z-20 flex overflow-hidden overscroll-none sm:relative sm:inset-auto sm:z-auto sm:h-[calc(100dvh-3.75rem)] sm:w-full ${
              isEmbeddedNative ? 'bg-transparent' : 'bg-black'
            }`
          : 'pv-player safe-top relative mx-auto max-w-[1440px] px-4 pb-10 pt-2 sm:px-6 sm:pb-12 sm:pt-4 xl:max-w-[min(96vw,2360px)]'
      }
    >
      {/* #5 播放页动态海报氛围光晕（内嵌透明原生壳及竖屏全高剧场时不渲染） */}
      {!isPreview && !isPortraitTheater && playAmbientThumbUrl && activeEngine !== 'mpv' && activeEngine !== 'ios-native' && (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-x-0 top-0 -z-10 h-[360px] overflow-hidden opacity-[0.18]"
        >
          <img
            key={playAmbientThumbUrl}
            src={playAmbientThumbUrl}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            className="cb-fade-in h-full w-full scale-125 object-cover blur-[72px] saturate-150"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent to-[#0b0c10]" />
        </div>
      )}
      {/* 顶部标题条与快捷操作（标准模式展示；竖屏剧场已收入左右黑区与右侧面板，吃满整屏高度） */}
      {!isPortraitTheater && (
      <div className="pv-player-head mb-2 flex flex-col gap-2 sm:mb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-3">
        <div className="pv-player-title flex min-w-0 items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={handleBack}
            title={tmdbType && tmdbId ? '返回 TMDB 作品详情' : '返回影片详情'}
            aria-label={tmdbType && tmdbId ? '返回 TMDB 作品详情' : '返回影片详情'}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-[#12141a] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:h-9 sm:w-9"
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
            <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-zinc-400 tabular-nums">
              <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                {activeUrl && !fatalError && !tvNative && (
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full sm:hidden ${
                      telemetry?.tone === 'bad'
                        ? 'animate-pulse bg-rose-400'
                        : telemetry?.tone === 'warn' || activeEngine === 'wasm'
                          ? 'animate-pulse bg-amber-400'
                          : 'bg-emerald-400'
                    }`}
                  />
                )}
                <span className="truncate">
                  {siteName} · {activeRouteItem?.flag || currentSource?.flag}
                </span>
              </span>
              {usingCachedDetail && (
                <button
                  type="button"
                  disabled={detailFetching}
                  onClick={() => void refetchDetail()}
                  title={
                    cachedDetailErrorMsg
                      ? `源站实时详情不可用（${cachedDetailErrorMsg}），当前使用缓存线路播放。点击重试刷新`
                      : '源站实时详情暂不可用，当前使用缓存线路播放。点击重试刷新'
                  }
                  className="inline-flex items-center gap-1 rounded-full border border-amber-400/35 bg-amber-400/12 px-2 py-0.5 text-[11px] font-medium text-amber-200 transition-colors hover:bg-amber-400/20 disabled:opacity-60"
                >
                  <RefreshCw
                    className={`h-2.5 w-2.5 ${detailFetching ? 'animate-spin' : ''}`}
                    strokeWidth={2}
                  />
                  <span>{detailFetching ? '刷新详情…' : '缓存线路'}</span>
                </button>
              )}
              {currentCanonical && currentCanonical.candidates.length > 1 && currentEpisode?.name && (
                <span className="hidden truncate text-zinc-500 sm:inline">
                  · {parseEpisodeFileMeta(currentEpisode.name).displayName}
                </span>
              )}
              {activeUrl && !fatalError && !tvNative && (
                <button
                  type="button"
                  onClick={() => setStatsPanelOpen(v => !v)}
                  aria-expanded={statsPanelOpen}
                  title="点击展开/收起实时网速与解码诊断 (快捷键 I)"
                  className={`hidden items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[11px] transition-colors sm:inline-flex ${
                    telemetry?.tone === 'bad'
                      ? 'border-rose-400/35 bg-rose-400/12 text-rose-200 hover:bg-rose-400/20'
                      : telemetry?.tone === 'warn' || activeEngine === 'wasm'
                        ? 'border-amber-400/35 bg-amber-400/12 text-amber-200 hover:bg-amber-400/20'
                        : 'border-emerald-400/28 bg-emerald-400/10 text-emerald-200 hover:bg-emerald-400/18'
                  }`}
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                      telemetry?.tone === 'bad'
                        ? 'animate-pulse bg-rose-400'
                        : telemetry?.tone === 'warn' || activeEngine === 'wasm'
                          ? 'animate-pulse bg-amber-400'
                          : 'bg-emerald-400'
                    }`}
                  />
                  <span>
                    {isPreview ? (
                      telemetry?.tone === 'bad' ? '缓冲不足' : '播放信息'
                    ) : telemetry ? (
                      <>
                        {shortRouteName} ·{' '}
                        {activeEngine === 'wasm'
                          ? 'WebCodecs+WASM'
                          : activeEngine === 'mpv' || activeEngine === 'ios-native'
                            ? '硬解'
                            : '原生直解'}{' '}
                        ·{' '}
                        {telemetry.bufferIdleFull
                          ? '缓冲充足'
                          : telemetry.speedBps !== null
                            ? `↓ ${formatSpeedBps(telemetry.speedBps)}`
                            : '测速中…'}{' '}
                        · 缓冲 {formatBufferSec(telemetry.bufferAheadSec)}
                      </>
                    ) : (
                      baseRouteLabel
                    )}
                  </span>
                </button>
              )}
              {toolsOpen && detailedFormatText && (
                <span className="hidden text-zinc-500 sm:inline">· {detailedFormatText}</span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setMobileSheet('tools')}
            aria-label="更多播放工具与诊断"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/10 bg-[#12141a] text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:hidden"
          >
            <Ellipsis className="h-4 w-4" strokeWidth={1.75} />
          </button>
        </div>

        <div className="pv-player-nav hidden flex-wrap items-center gap-2 sm:flex">
          {isPreview && (
            <button type="button" className="pv-wide-toggle" aria-pressed={wideScreen}
              title={wideScreen ? '恢复右侧选集' : '收起选集，放大画面'}
              onClick={() => setWideScreen(value => !value)}
            >
              {wideScreen ? <PanelRightOpen size={16} /> : <PanelRightClose size={16} />}
              {wideScreen ? '展开选集' : '宽屏'}
            </button>
          )}
          {isPortraitShow && (
            <button
              type="button"
              onClick={() => setPortraitOverride('portrait')}
              title="切换为红果风格全视口竖屏短剧剧场"
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/12 px-3 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
            >
              <Sparkles className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
              <span>竖屏剧场</span>
            </button>
          )}
          <button
            type="button"
            aria-pressed={cinemaLightsOff}
            onClick={() => setCinemaLightsOff(v => !v)}
            title={cinemaLightsOff ? '关闭影院熄灯模式' : '开启影院熄灯模式（柔暗周边选集区，悬停即恢复）'}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
              cinemaLightsOff
                ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                : 'border-white/10 bg-[#12141a] text-zinc-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Moon className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{cinemaLightsOff ? '开灯' : '熄灯'}</span>
          </button>
          {crossSiteCount > 1 && (
            <button
              type="button"
              onClick={() => setShowSiteSwitcher(true)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/12 px-3 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
            >
              <Layers className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
              <span className="tabular-nums">换站 ({crossSiteCount})</span>
            </button>
          )}
          {routeItems.length > 1 && (
            <button
              type="button"
              onClick={switchToNextSource}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
            >
              <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
              换线路
            </button>
          )}
          {prevTargetIdx !== null && (
            <button
              type="button"
              onClick={() => goToEpisode(sourceIdx, prevTargetIdx)}
              className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
              title="上一集 (快捷键 P)"
            >
              <SkipBack className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>上一集</span>
            </button>
          )}
          {nextTargetIdx !== null && (
            <button
              type="button"
              onClick={() => goToEpisode(sourceIdx, nextTargetIdx)}
              className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/10"
              data-next-episode=""
              title="下一集 (快捷键 N)"
            >
              <SkipForward className="h-3.5 w-3.5" strokeWidth={1.75} />
              下一集
            </button>
          )}
        </div>
      </div>
      )}

      {/* 主布局：保持稳定 DOM 层级，切换标准模式 / 红果全高竖屏剧场时 UnifiedPlayerView 绝不卸载重播 */}
      <div
        className={
          isPortraitTheater
            ? 'flex h-full w-full min-w-0'
            : 'pv-player-grid grid grid-cols-1 gap-3 sm:gap-5 lg:grid-cols-[minmax(0,1fr)_340px] 2xl:grid-cols-[minmax(0,1fr)_380px] min-[2000px]:grid-cols-[minmax(0,1fr)_420px]'
        }
      >
        <div
          onWheel={handlePortraitStageWheel}
          className={
            isPortraitTheater
              ? `relative flex h-full min-w-0 flex-1 flex-col ${
                  isEmbeddedNative ? 'bg-transparent' : 'bg-black'
                }`
              : 'pv-player-left space-y-2.5 sm:space-y-4'
          }
        >
          {/* 手机端满宽贴边 + 吸顶播放器；竖屏剧场下直接吃满 100% 高度（保留 cinebox-player-sticky-wrap 以兼容内嵌壳透明规则） */}
          <div
            ref={playerWrapRef}
            className={
              isPortraitTheater
                ? `cinebox-player-sticky-wrap relative h-full w-full flex-1 ${
                    isEmbeddedNative ? 'bg-transparent' : 'bg-black'
                  }`
                : 'cinebox-player-sticky-wrap sticky top-0 z-30 -mx-4 bg-[#0b0c10] sm:relative sm:mx-0'
            }
          >
            {checkingHistory || (resolving && inNativeShell) ? (
              <div
                className={
                  isPortraitTheater
                    ? 'flex h-full w-full flex-col items-center justify-center gap-3 bg-black'
                    : 'flex aspect-video w-full flex-col items-center justify-center gap-3 bg-[#07080a] sm:rounded-xl sm:border sm:border-white/8'
                }
              >
                <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
                <p className="px-4 text-center text-xs text-zinc-400 sm:text-sm">
                  {checkingHistory ? '正在核对上次观看的分集…' : '正在解析视频直链…'}
                </p>
              </div>
            ) : needsExtension ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-[#0d0e11] p-6 text-center sm:rounded-xl sm:border sm:border-white/8">
                <Download className="h-7 w-7 text-zinc-300" strokeWidth={1.5} />
                <div className="max-w-md space-y-1.5">
                  <p className="text-sm font-medium text-white">
                    需要安装直连插件才能 0 流量直连播放
                  </p>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    该网盘直链需要浏览器注入请求头，已禁止服务器中转以节省 VPS 流量。点击下方按钮自动下载扩展包并复制浏览器扩展页地址。
                  </p>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  <button
                    type="button"
                    onClick={() => setExtGuideOpen(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-zinc-100 px-4 text-xs font-medium text-zinc-950 transition-colors hover:bg-white"
                  >
                    <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                    前往安装插件
                  </button>
                  {routeItems.length > 1 && (
                    <button
                      type="button"
                      onClick={switchToNextSource}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#14161b] px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
                    >
                      切换下一条线路
                    </button>
                  )}
                </div>
              </div>
            ) : resolveError ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-zinc-950 p-5 text-center sm:rounded-2xl sm:p-6 sm:ring-1 sm:ring-rose-500/30">
                <AlertTriangle
                  className={`h-7 w-7 ${panDiagnosis.isAuthError ? 'text-amber-400' : 'text-rose-400'}`}
                />

                {panDiagnosis.meta && (
                  <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/30 bg-amber-400/12 px-3 py-1 text-[11px] font-medium text-amber-200">
                    <HardDrive className="h-3.5 w-3.5 text-amber-300" />
                    <span>
                      当前线路「{currentSourceFlag}」属于 {panDiagnosis.meta.name}
                    </span>
                  </div>
                )}

                {panDiagnosis.isAuthError ? (
                  <div className="max-w-md space-y-1.5">
                    <p className="text-sm font-medium text-white sm:text-base">
                      {panDiagnosis.meta
                        ? `${panDiagnosis.meta.name}未配置或授权已失效`
                        : '当前网盘未配置或授权已失效'}
                    </p>
                    <p className="text-xs leading-relaxed text-zinc-400">
                      {panDiagnosis.meta
                        ? `播放此线路需要完成「${panDiagnosis.meta.name}」扫码登录或更新 Cookie，点击下方按钮可直接配置。`
                        : '当前线路需要完成对应网盘的扫码授权或填写 Cookie 后才能观看。'}
                    </p>
                    <p className="pt-0.5 text-[11px] text-rose-300/85">原始提示：{resolveError}</p>
                  </div>
                ) : (
                  <p className="max-w-md text-xs text-rose-300 sm:text-sm">{resolveError}</p>
                )}

                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {currentAccount()?.role !== 'member' && (panDiagnosis.isAuthError || panDiagnosis.provider) && (
                    <button
                      type="button"
                      onClick={() => setShowPanConfigModal(true)}
                      className={
                        panDiagnosis.isAuthError
                          ? 'inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300'
                          : 'inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/12 px-3.5 text-xs font-medium text-amber-200 transition hover:bg-amber-400/20'
                      }
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      {panDiagnosis.meta
                        ? `立即配置${panDiagnosis.meta.name}`
                        : '立即配置网盘'}
                    </button>
                  )}

                  {info.sources.length > 1 && (
                    <button
                      type="button"
                      onClick={switchToNextSource}
                      className={
                        panDiagnosis.isAuthError
                          ? 'inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/15 bg-white/8 px-3.5 text-xs font-medium text-white transition hover:bg-white/15'
                          : 'h-9 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300'
                      }
                    >
                      切换下一条线路
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={triggerResolveRetry}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.04] px-3.5 text-xs text-zinc-200 transition hover:bg-white/10"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重试
                  </button>
                </div>
              </div>
            ) : tvNative && resolved?.rawUrl ? (
              <div className="relative grid aspect-video w-full place-items-center overflow-hidden rounded-xl border border-white/10 bg-[#12141a]">
                {playAmbientThumbUrl && <img src={playAmbientThumbUrl} alt="" className="absolute inset-0 h-full w-full object-cover opacity-25 blur-sm" />}
                <div className="relative flex max-w-full flex-col items-center gap-5 px-5">
                  <span className="line-clamp-2 text-center text-lg font-semibold">{currentEpisodeDisplay}</span>
                  <button type="button" data-tv-native="" data-tv-default="" onClick={launchMobileNative}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-[#ffcd60] px-6 font-semibold text-black">
                    <Tv size={19} />继续播放
                  </button>
                  {tvPicker && currentSource && currentSource.episodes.length > 1 && (
                    <span className="text-sm text-zinc-200">播放时按遥控器下键选集</span>
                  )}
                </div>
              </div>
            ) : activeUrl || resolving ? (
              <UnifiedPlayerView
                key={inNativeShell ? `${activeUrl}_${playerReloadKey}` : playerReloadKey}
                url={activeUrl}
                rawUrl={resolved?.rawUrl}
                headers={resolved?.rawHeaders}
                streamKind={streamKind}
                fileExtHint={fileExtHint}
                fileSizeBytes={knownFileSizeBytes}
                sourceFps={knownSourceFps}
                routeLabel={baseRouteLabel}
                qualityControl={qualityControl}
                quarkCloud={quarkCloud}
                showStatsPanel={statsPanelOpen}
                onToggleStatsPanel={() => setStatsPanelOpen(v => !v)}
                onTelemetry={sample => {
                  setTelemetry(sample);
                  quality.sample(sample);
                }}
                title={`${tmdbMeta?.title || info.vod_name} - ${currentEpisodeDisplay}`}
                poster={proxyImageUrl(info.vod_pic)}
                initialTime={currentProgressRef.current || initialTime}
                introSkipSec={skipConfig.introSec}
                subs={resolved?.subs ?? EMPTY_SUBS}
                extraSubs={mountedSubs}
                preferredExtraSubUrl={activeMountedSubUrl}
                subSelectRequest={subSelectRequest}
                onSubtitleTracksChange={(tracks, selId) => {
                  setPlayerSubTracks(tracks);
                  setSelectedSubTrackId(selId);
                }}
                onOpenSubtitleSearch={() => setShowSubtitleModal(true)}
                danmaku={danmakuItems}
                danmakuSettings={danmakuSettings}
                onToggleDanmaku={() =>
                  handleUpdateDanmakuSettings({ enabled: !danmakuSettings.enabled })
                }
                onLaunchNativePlayer={separateMobileNative ? launchMobileNative : undefined}
                onEngineChange={eng => setActiveEngine(eng)}
                onMediaInfo={m => {
                  setMediaInfo(prev => {
                    const nextW = m.width || prev?.width || 0;
                    const nextH = m.height || prev?.height || 0;
                    if (nextW > 0 && nextH > 0) {
                      if (nextH > nextW) {
                        setDetectedPortraitKey(portraitShowKey);
                      } else if (nextW > nextH) {
                        setDetectedPortraitKey(cur => (cur === portraitShowKey ? '' : cur));
                      }
                    }
                    return {
                      width: nextW,
                      height: nextH,
                      duration: m.duration || prev?.duration || 0,
                      container: m.container ?? prev?.container,
                      videoCodec: m.videoCodec ?? prev?.videoCodec,
                      audioCodec: m.audioCodec ?? prev?.audioCodec,
                      audioChannels: m.audioChannels ?? prev?.audioChannels,
                      fps: m.fps ?? prev?.fps,
                    };
                  });
                  if (m.duration > 0) {
                    knownDurationRef.current = Math.max(knownDurationRef.current, m.duration);
                  }
                }}
                onReady={() => {
                  playedSuccessfullyRef.current = true;
                  if (readyKey !== currentEpKey) setReady({ selection, key: currentEpKey });
                  setFatalError(null);
                }}
                onTimeTick={handleTimeTick}
                onProgress={handleProgress}
                onEnded={handleEnded}
                onNextEpisode={nextTargetIdx !== null ? () => goToEpisode(sourceIdx, nextTargetIdx) : undefined}
                onPrevEpisode={prevTargetIdx !== null ? () => goToEpisode(sourceIdx, prevTargetIdx) : undefined}
                onFatalError={handleFatalError}
                portraitMode={isPortraitTheater}
                fillHeight={isPortraitTheater}
                ambientBackdrop={isPortraitTheater && portraitAmbient}
              />
            ) : fatalError ? (
              <div className="aspect-video w-full bg-[#07080a] sm:rounded-xl sm:border sm:border-white/8" />
            ) : !currentSourceFlag || !currentEpisodeUrl ? (
              <div className="flex aspect-video w-full flex-col items-center justify-center gap-3 bg-[#0d0e11] p-5 text-center sm:rounded-xl sm:border sm:border-white/8 sm:p-6">
                <AlertTriangle className="h-7 w-7 text-amber-400" strokeWidth={1.6} />
                <div className="max-w-md space-y-1">
                  <p className="text-sm font-medium text-white">
                    {fromHistory && !requestedResume
                      ? '未找到上次观看的分集'
                      : info.sources.length === 0
                        ? '当前站点暂无可播线路或剧集'
                        : '当前线路暂无对应可播分集'}
                  </p>
                  <p className="text-xs leading-relaxed text-zinc-400">
                    {fromHistory && !requestedResume
                      ? '已保留原观看进度，可重新选集或切换片源。'
                      : '可能是源站线路变动或网盘资源已失效，可切换其他线路、换站或重新加载详情。'}
                  </p>
                </div>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {crossSiteCount > 1 && (
                    <button
                      type="button"
                      onClick={() => setShowSiteSwitcher(true)}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                    >
                      <Layers className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span className="tabular-nums">换站 ({crossSiteCount})</span>
                    </button>
                  )}
                  {routeItems.length > 1 && !fromHistory && (
                    <button
                      type="button"
                      onClick={switchToNextSource}
                      className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3.5 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/12"
                    >
                      <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                      切换下一条线路
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={detailFetching}
                    onClick={() => void refetchDetail()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.04] px-3.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:opacity-60"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${detailFetching ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                    {detailFetching ? '正在刷新…' : '重新加载'}
                  </button>
                </div>
              </div>
            ) : (
              <div
                className={
                  isPortraitTheater
                    ? 'flex h-full w-full flex-col items-center justify-center gap-3 bg-black'
                    : 'flex aspect-video w-full flex-col items-center justify-center gap-3 bg-[#07080a] sm:rounded-xl sm:border sm:border-white/8'
                }
              >
                <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
                <p className="px-4 text-center text-xs text-zinc-400 sm:text-sm">
                  正在解析视频直链…
                </p>
              </div>
            )}

            {/* 红果同款竖屏剧场浮层（位于左右黑区/移动端边缘，不遮挡中间 9:16 画面） */}
            {isPortraitTheater && (
              <>
                {/* 桌面端左上角极简面包屑 */}
                <div className="pointer-events-none absolute left-4 top-3.5 z-20 hidden max-w-[28%] items-center gap-1.5 text-xs text-zinc-400 md:flex">
                  <button
                    type="button"
                    onClick={handleBack}
                    className="pointer-events-auto inline-flex shrink-0 items-center gap-1 rounded-md bg-black/45 px-2 py-1 text-zinc-300 backdrop-blur-sm transition-colors hover:bg-white/12 hover:text-white"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    返回
                  </button>
                  <span className="text-zinc-600">/</span>
                  <span className="truncate font-medium text-zinc-200">
                    {tmdbMeta?.title || info.vod_name}
                  </span>
                  {currentEpisodeDisplay && (
                    <>
                      <span className="text-zinc-600">/</span>
                      <span className="shrink-0 text-amber-300">{currentEpisodeDisplay}</span>
                    </>
                  )}
                </div>

                {/* 桌面端右上角实时状态 + 氛围光 + 侧栏展开 */}
                <div className="pointer-events-none absolute right-4 top-3.5 z-20 hidden items-center gap-2 md:flex">
                  {activeUrl && !fatalError && (
                    <button
                      type="button"
                      onClick={() => setStatsPanelOpen(v => !v)}
                      className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-emerald-400/25 bg-black/55 px-2.5 py-1 font-mono text-[11px] text-emerald-200 backdrop-blur-sm transition-colors hover:bg-emerald-400/15"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                      <span>
                        {telemetry?.speedBps != null
                          ? `↓ ${formatSpeedBps(telemetry.speedBps)}`
                          : baseRouteLabel}
                      </span>
                      {mediaInfo && mediaInfo.width > 0 && mediaInfo.height > 0 && (
                        <span className="text-zinc-400">
                          · {mediaInfo.width}×{mediaInfo.height}
                        </span>
                      )}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setPortraitAmbient(v => !v)}
                    title="开关两侧柔和海报氛围背光（默认纯黑）"
                    className={`pointer-events-auto inline-flex h-7 items-center gap-1 rounded-lg border px-2.5 text-[11px] backdrop-blur-sm transition-colors ${
                      portraitAmbient
                        ? 'border-amber-400/45 bg-amber-400/18 text-amber-200'
                        : 'border-white/12 bg-black/55 text-zinc-300 hover:bg-white/12 hover:text-white'
                    }`}
                  >
                    <Sparkles className="h-3 w-3" />
                    氛围光
                  </button>
                  {!portraitPanelOpen && (
                    <button
                      type="button"
                      onClick={() => setPortraitPanelOpen(true)}
                      className="pointer-events-auto hidden h-7 items-center gap-1 rounded-lg border border-white/15 bg-black/65 px-2.5 text-[11px] font-medium text-zinc-100 backdrop-blur-sm transition-colors hover:border-amber-400/45 hover:text-amber-200 lg:inline-flex"
                    >
                      <List className="h-3.5 w-3.5" />
                      展开选集
                    </button>
                  )}
                </div>

                {/* 桌面宽屏左下角剧集信息卡（位于左侧黑区，不遮挡视频） */}
                <div className="pointer-events-none absolute bottom-[74px] left-5 z-20 hidden w-[236px] flex-col gap-2 xl:flex">
                  <div className="line-clamp-2 text-[15px] font-semibold leading-snug text-white drop-shadow">
                    {tmdbMeta?.title || info.vod_name}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {activeRouteItem?.rankedFlag?.quality.label && (
                      <span className="rounded bg-amber-400/18 px-1.5 py-0.5 text-[11px] font-medium text-amber-200">
                        {activeRouteItem.rankedFlag.quality.source === 'probe'
                          ? `实测 ${activeRouteItem.rankedFlag.quality.label}`
                          : activeRouteItem.rankedFlag.quality.label}
                      </span>
                    )}
                    <span className="max-w-[140px] truncate rounded bg-white/10 px-1.5 py-0.5 text-[11px] text-zinc-200">
                      {siteName}
                    </span>
                    {info.type_name && (
                      <span className="rounded bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-300">
                        {info.type_name}
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setPortraitPanelOpen(true);
                      setPortraitPanelTab('episodes');
                    }}
                    className="pointer-events-auto flex h-9 w-full items-center justify-between rounded-lg border border-white/12 bg-white/[0.09] px-3 text-xs text-zinc-100 backdrop-blur-sm transition-colors hover:border-amber-400/45 hover:bg-white/[0.14]"
                  >
                    <span className="tabular-nums">
                      选集 · 第 {portraitActiveNum} / {portraitTotalCount} 集
                    </span>
                    <ChevronRight className="h-3.5 w-3.5 text-zinc-400" />
                  </button>
                </div>

                {/* 桌面端右下角极简竖排操作条（位于右侧黑区） */}
                <div className="pointer-events-none absolute bottom-[74px] right-4 z-20 hidden flex-col items-center gap-3 lg:flex">
                  {prevTargetIdx !== null && (
                    <button
                      type="button"
                      onClick={() => goToEpisode(sourceIdx, prevTargetIdx)}
                      title="上一集 (↑)"
                      className="pointer-events-auto flex flex-col items-center gap-1 text-[11px] text-zinc-200 transition-colors hover:text-amber-300"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-white/[0.08] backdrop-blur-sm">
                        <ChevronUp className="h-4 w-4" />
                      </span>
                      <span>上集</span>
                    </button>
                  )}
                  {nextTargetIdx !== null && (
                    <button
                      type="button"
                      onClick={() => goToEpisode(sourceIdx, nextTargetIdx)}
                      title="下一集 (↓)"
                      className="pointer-events-auto flex flex-col items-center gap-1 text-[11px] text-zinc-200 transition-colors hover:text-amber-300"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-full border border-amber-400/35 bg-amber-400/15 text-amber-200 backdrop-blur-sm">
                        <ChevronDown className="h-4 w-4" />
                      </span>
                      <span>下集</span>
                    </button>
                  )}
                  {crossSiteCount > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPortraitPanelOpen(true);
                        setPortraitPanelTab('sources');
                      }}
                      className="pointer-events-auto flex flex-col items-center gap-1 text-[11px] text-zinc-200 transition-colors hover:text-amber-300"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-white/[0.08] backdrop-blur-sm">
                        <Layers className="h-4 w-4" />
                      </span>
                      <span className="tabular-nums">换站 {crossSiteCount}</span>
                    </button>
                  )}
                  {routeItems.length > 1 && (
                    <button
                      type="button"
                      onClick={switchToNextSource}
                      className="pointer-events-auto flex flex-col items-center gap-1 text-[11px] text-zinc-200 transition-colors hover:text-amber-300"
                    >
                      <span className="flex h-9 w-9 items-center justify-center rounded-full border border-white/12 bg-white/[0.08] backdrop-blur-sm">
                        <RefreshCw className="h-3.5 w-3.5" />
                      </span>
                      <span>换线</span>
                    </button>
                  )}
                </div>

                {/* 手机端竖屏沉浸悬浮操作（安全区顶部返回 + 右侧极简操作栈：上下集/选集/换站/工具，避让 iOS 壳右上角悬浮按钮） */}
                <div
                  style={{ top: 'max(0.75rem, var(--cb-safe-top))' }}
                  className="pointer-events-none absolute left-3 z-20 flex items-center gap-2 lg:hidden"
                >
                  <button
                    type="button"
                    onClick={handleBack}
                    className="pointer-events-auto inline-flex h-8 items-center gap-1 rounded-full border border-white/15 bg-black/55 px-2.5 text-xs text-white backdrop-blur-md"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    返回
                  </button>
                </div>

                <div className="pointer-events-none absolute bottom-28 right-3 z-20 flex flex-col items-center gap-2.5 lg:hidden">
                  {prevTargetIdx !== null && (
                    <button
                      type="button"
                      onClick={() => goToEpisode(sourceIdx, prevTargetIdx)}
                      aria-label="上一集"
                      className="pointer-events-auto flex h-10 w-10 flex-col items-center justify-center rounded-full border border-white/15 bg-black/55 text-white backdrop-blur-md active:scale-95"
                    >
                      <ChevronUp className="h-4 w-4" />
                    </button>
                  )}
                  {nextTargetIdx !== null && (
                    <button
                      type="button"
                      onClick={() => goToEpisode(sourceIdx, nextTargetIdx)}
                      aria-label="下一集"
                      className="pointer-events-auto flex h-10 w-10 flex-col items-center justify-center rounded-full border border-amber-400/45 bg-amber-400/20 text-amber-200 backdrop-blur-md active:scale-95"
                    >
                      <ChevronDown className="h-4 w-4" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheetTab('episodes');
                      setShowPortraitEpSheet(true);
                    }}
                    className="pointer-events-auto flex flex-col items-center gap-0.5 text-[10px] font-medium text-white drop-shadow"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-full border border-white/18 bg-black/55 backdrop-blur-md active:scale-95">
                      <List className="h-4 w-4 text-amber-300" />
                    </span>
                    <span className="tabular-nums">
                      {portraitActiveNum}/{portraitTotalCount}
                    </span>
                  </button>
                  {crossSiteCount > 1 && (
                    <button
                      type="button"
                      onClick={() => setShowSiteSwitcher(true)}
                      className="pointer-events-auto flex flex-col items-center gap-0.5 text-[10px] font-medium text-amber-200 drop-shadow"
                    >
                      <span className="flex h-10 w-10 items-center justify-center rounded-full border border-amber-400/35 bg-black/55 backdrop-blur-md active:scale-95">
                        <Layers className="h-4 w-4 text-amber-300" />
                      </span>
                      <span className="tabular-nums">换站 {crossSiteCount}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheetTab('tools');
                      setShowPortraitEpSheet(true);
                    }}
                    className="pointer-events-auto flex flex-col items-center gap-0.5 text-[10px] font-medium text-zinc-200 drop-shadow"
                  >
                    <span className="flex h-10 w-10 items-center justify-center rounded-full border border-white/15 bg-black/55 backdrop-blur-md active:scale-95">
                      <SlidersHorizontal className="h-4 w-4" />
                    </span>
                    <span>工具</span>
                  </button>
                </div>
              </>
            )}

            {/* 片尾 / 播完 5 秒倒计时自动下一集浮层 */}
            {nextCountdown !== null && nextTargetIdx !== null && !fatalError && (
              <div className="absolute inset-x-2 bottom-12 z-30 flex items-center justify-between gap-3 rounded-xl border border-amber-400/35 bg-black/88 px-3.5 py-2.5 text-xs text-white backdrop-blur-sm sm:inset-x-auto sm:bottom-16 sm:right-4 sm:px-4 sm:py-3">
                <div className="min-w-0">
                  <p className="font-medium text-amber-200 tabular-nums">
                    {nextCountdown} 秒后播放下一集
                  </p>
                  <p className="mt-0.5 truncate text-[11px] text-zinc-400 sm:max-w-[200px]">
                    {nextEpisodeLabel}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => goToEpisode(sourceIdx, nextTargetIdx)}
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

            {/* 播放失败可视化浮层（仅原生与前端 WASM 均失败时提示） */}
            {fatalError && !resolving && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-[#0b0c0f]/92 p-5 text-center backdrop-blur-xs sm:rounded-xl sm:p-6">
                <AlertTriangle className="h-6 w-6 text-[#e5a93c]" strokeWidth={1.5} />
                <p className="max-w-md text-xs font-medium text-zinc-100 sm:text-sm">{fatalError}</p>
                <p className="hidden max-w-md text-xs text-zinc-400 sm:block">
                  已禁止服务器中转与转码以节省 VPS 流量。可切换其他线路、换站，或使用外置播放器打开。
                </p>
                <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
                  {routeItems.length > 1 && (
                    <button
                      type="button"
                      onClick={switchToNextSource}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-zinc-100 px-3.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-white"
                    >
                      <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                      切换下一条线路
                    </button>
                  )}
                  {crossSiteCount > 1 && (
                    <button
                      type="button"
                      onClick={() => setShowSiteSwitcher(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-[#14161b] px-3 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10"
                    >
                      <Layers className="h-3.5 w-3.5" strokeWidth={1.5} />
                      换站 ({crossSiteCount})
                    </button>
                  )}
                  {separateMobileNative && resolved?.rawUrl && (
                    <button
                      type="button"
                      onClick={launchMobileNative}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400 px-3.5 text-xs font-medium text-zinc-950 transition-colors hover:bg-amber-300"
                    >
                      <Tv className="h-3.5 w-3.5" strokeWidth={1.75} />
                      使用原生播放器
                    </button>
                  )}
                  {showExtensionAction && (
                    <button
                      type="button"
                      onClick={() => setExtGuideOpen(true)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20"
                    >
                      <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                      {extNeedsUpdate ? `更新插件 v${extLatestVersion}` : '前往安装插件'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={triggerResolveRetry}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-transparent px-3 text-xs text-zinc-300 transition-colors hover:bg-white/8 hover:text-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.5} />
                    重试
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* 标准模式底部快捷栏/工具栏/快捷键提示（竖屏剧场时收纳至右侧工具 Tab，释放整屏高度） */}
          {!isPortraitTheater && (
          <>
          {/* 手机端方案 A：精简 1 行片源聚合条 + 快捷换线 + 下一集 */}
          <div className="pv-mobile-quick flex items-center gap-1.5 sm:hidden">
            <button
              type="button"
              onClick={() => setMobileSheet('source')}
              className="flex h-9 min-w-0 flex-1 items-center justify-between gap-1.5 rounded-full border border-white/12 bg-[#161820] px-3 text-left text-xs font-medium text-zinc-100 transition-colors active:bg-white/10"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    activeRouteItem?.isDead
                      ? 'bg-rose-400'
                      : activeRouteItem?.hasCurrentEpisode !== false
                        ? 'bg-emerald-400'
                        : 'bg-zinc-500'
                  }`}
                />
                <span className="truncate">
                  {siteName}
                  {routeItems.length > 1 ? ` · ${routeItems.length}线` : ''}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-0.5 text-[11px] text-zinc-400 tabular-nums">
                <span>{crossSiteCount > 1 ? `${crossSiteCount}站` : '线路'}</span>
                <ChevronDown className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.75} />
              </span>
            </button>
            {routeItems.length > 1 && (
              <button
                type="button"
                onClick={switchToNextSource}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-white/12 bg-[#161820] px-3 text-xs font-medium text-zinc-200 transition-colors active:bg-white/10"
              >
                <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>换线</span>
              </button>
            )}
            {nextTargetIdx !== null ? (
              <button
                type="button"
                onClick={() => goToEpisode(sourceIdx, nextTargetIdx)}
                data-next-episode=""
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full px-3.5 text-xs font-semibold transition-colors active:opacity-90"
              >
                <span>下一集</span>
                <SkipForward className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            ) : prevTargetIdx !== null ? (
              <button
                type="button"
                onClick={() => goToEpisode(sourceIdx, prevTargetIdx)}
                className="inline-flex h-9 shrink-0 items-center gap-1 rounded-full border border-white/12 bg-[#161820] px-3 text-xs font-medium text-zinc-200 transition-colors active:bg-white/10"
              >
                <SkipBack className="h-3.5 w-3.5" strokeWidth={1.75} />
                <span>上一集</span>
              </button>
            ) : null}
          </div>

          {qualityControl}
          {/* 轻量观影状态提示（可关闭，绝不出现服务端转封装提示） */}
          {playerNotice && !fatalError && (
            <div className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#14161b] px-3.5 py-2 text-xs text-zinc-300">
              <span>{playerNotice}</span>
              <button
                type="button"
                onClick={() => setPlayerNotice(null)}
                aria-label="关闭提示"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-zinc-500 transition-colors hover:bg-white/8 hover:text-zinc-200"
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.5} />
              </button>
            </div>
          )}

          {/* 正在 DLNA 投屏时的内联遥控条 */}
          {activeCastDevice && (
            <DlnaRemoteBar
              device={activeCastDevice}
              proxyMode={activeCastProxyMode}
              episodeTitle={[tmdbMeta?.title || info.vod_name, currentEpisodeDisplay]
                .filter(Boolean)
                .join(' - ')}
              hasPrev={prevTargetIdx !== null}
              hasNext={nextTargetIdx !== null}
              onPrev={() => {
                if (prevTargetIdx !== null) goToEpisode(sourceIdx, prevTargetIdx);
              }}
              onNext={() => {
                if (nextTargetIdx !== null) goToEpisode(sourceIdx, nextTargetIdx);
              }}
              onSwitchDevice={() => setShowDlnaModal(true)}
              onStopCast={handleStopDlnaCast}
              onProgressSync={(posSec, durSec) => {
                currentProgressRef.current = posSec;
                if (durSec > 0) knownDurationRef.current = durSec;
              }}
            />
          )}

          {/* 手机端方案 A：4 等分轻工具条（高/低频分层，低频项收入「更多」底部抽屉） */}
          {resolved && (
            <div className="space-y-2 sm:hidden">
              {separateMobileNative && (
                <button
                  type="button"
                  onClick={launchMobileNative}
                  className="flex h-9 w-full items-center justify-center gap-1.5 rounded-full bg-amber-400 px-3 text-xs font-semibold text-zinc-950 transition-colors active:bg-amber-300"
                >
                  <Tv className="h-3.5 w-3.5" strokeWidth={1.75} />
                  <span>调用原生播放器硬解播放</span>
                </button>
              )}
              <div className="grid grid-cols-4 gap-1 border-t border-white/[0.07] pt-1.5">
                <button
                  type="button"
                  onClick={() => setShowDanmakuModal(true)}
                  className={`flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition-colors active:bg-white/[0.06] ${
                    danmakuItems.length > 0 && danmakuSettings.enabled
                      ? 'text-amber-200'
                      : 'text-zinc-300'
                  }`}
                >
                  {danmakuLoading ? (
                    <Loader2 className="h-4 w-4 animate-spin text-amber-400" strokeWidth={1.6} />
                  ) : (
                    <MessageSquareText className="h-4 w-4" strokeWidth={1.6} />
                  )}
                  <span className="truncate tabular-nums">
                    弹幕
                    {danmakuLoading
                      ? '…'
                      : danmakuItems.length >= 10000
                        ? ` ${(danmakuItems.length / 10000).toFixed(1).replace(/\.0$/, '')}w`
                        : danmakuItems.length > 0
                          ? ` ${danmakuItems.length}`
                          : ''}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowSubtitleModal(true)}
                  className={`flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition-colors active:bg-white/[0.06] ${
                    selectedSubTrackId >= 0 || mountedSubs.length > 0
                      ? 'text-amber-200'
                      : 'text-zinc-300'
                  }`}
                >
                  <Subtitles className="h-4 w-4" strokeWidth={1.6} />
                  <span className="truncate tabular-nums">
                    字幕{playerSubTracks.length > 0 ? ` ${playerSubTracks.length}` : ''}
                  </span>
                </button>
                {canShowDlnaCast ? (
                  <button
                    type="button"
                    onClick={() => setShowDlnaModal(true)}
                    className={`flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition-colors active:bg-white/[0.06] ${
                      activeCastDevice ? 'text-amber-200' : 'text-zinc-300'
                    }`}
                  >
                    <Cast className="h-4 w-4" strokeWidth={1.6} />
                    <span className="truncate">{activeCastDevice ? '投屏中' : '投屏'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setShowSkipModal(true)}
                    className={`flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-medium transition-colors active:bg-white/[0.06] ${
                      skipConfig.introSec > 0 || skipConfig.outroSec > 0
                        ? 'text-amber-200'
                        : 'text-zinc-300'
                    }`}
                  >
                    <FastForward className="h-4 w-4" strokeWidth={1.6} />
                    <span className="truncate">片头尾</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setMobileSheet('tools')}
                  className="flex flex-col items-center justify-center gap-1 rounded-xl py-1.5 text-[11px] font-medium text-zinc-300 transition-colors active:bg-white/[0.06]"
                >
                  <SlidersHorizontal className="h-4 w-4" strokeWidth={1.6} />
                  <span className="truncate">更多</span>
                </button>
              </div>
            </div>
          )}

          {/* 桌面端精简单行控制条（手机端由上方方案 A 轻工具条与抽屉接管） */}
          {resolved && (
            <div className="pv-player-tools hidden flex-col gap-3 rounded-xl border border-white/8 bg-[#14161b] px-3 py-2.5 sm:flex lg:flex-row lg:items-center lg:justify-between">
              <div className="scroll-fade-r no-scrollbar flex flex-nowrap items-center gap-2 overflow-x-auto pr-4 sm:flex-wrap sm:pr-0">
                {canShowDlnaCast && (
                  <button
                    type="button"
                    onClick={() => setShowDlnaModal(true)}
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                      activeCastDevice
                        ? 'border-amber-400/50 bg-amber-400/20 text-amber-200 hover:bg-amber-400/25'
                        : 'border-white/10 bg-[#1b1e25] text-zinc-200 hover:bg-white/10 hover:text-white'
                    }`}
                    title={
                      activeCastDevice
                        ? `正在投屏到 ${activeCastDevice.name}，点击切换设备或退出`
                        : '扫描局域网 DLNA 电视/盒子投屏'
                    }
                  >
                    <Cast className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
                    <span>{activeCastDevice ? '投屏中' : '投屏'}</span>
                  </button>
                )}
                {separateMobileNative && (
                  <>
                    <button
                      type="button"
                      onClick={launchMobileNative}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-amber-400 px-3 text-xs font-semibold text-zinc-950 transition-colors hover:bg-amber-300"
                      title={
                        iosShell
                          ? '调用 iOS 原生播放器（KSPlayer / AVPlayer）全屏硬解播放 4K/HDR'
                          : '调用安卓原生 Media3 (ExoPlayer) 全屏硬解播放 4K/HDR'
                      }
                    >
                      <Tv className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span>原生播放器</span>
                    </button>
                    <button
                      type="button"
                      onClick={toggleMobileAutoNative}
                      className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors ${
                        mobileAutoNative
                          ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200 hover:bg-emerald-500/20'
                          : 'border-white/8 bg-[#1b1e25] text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                      }`}
                      title={
                        iosShell
                          ? '进入播放页后自动唤起 iOS 原生播放器'
                          : '进入播放页后自动唤起安卓原生 Media3 播放器'
                      }
                    >
                      <span>{mobileAutoNative ? '自动原生：开' : '自动原生：关'}</span>
                    </button>
                  </>
                )}
                {showExtensionAction && (toolsOpen || extNeedsUpdate) && (
                  <button
                    type="button"
                    onClick={() => setExtGuideOpen(true)}
                    className="pv-extension inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-zinc-100 px-3 text-xs font-medium text-zinc-950 transition-colors hover:bg-white"
                    title={
                      extNeedsUpdate
                        ? `当前直连插件 v${extVersion}，点击下载并更新至 v${extLatestVersion}`
                        : '点击下载直连扩展并复制浏览器扩展管理页地址'
                    }
                  >
                    <Download className="h-3.5 w-3.5" strokeWidth={1.5} />
                    {extNeedsUpdate ? `更新插件 v${extLatestVersion}` : '前往安装插件'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowDanmakuModal(true)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                    danmakuItems.length > 0 && danmakuSettings.enabled
                      ? 'border-amber-400/30 bg-amber-400/8 text-amber-200 hover:bg-amber-400/15'
                      : 'border-white/8 bg-[#1b1e25] text-zinc-300 hover:bg-white/10 hover:text-white'
                  }`}
                  title={
                    danmakuSourceLabel
                      ? `当前弹幕：${danmakuSourceLabel}（点击切换备选或调整设置）`
                      : '弹幕显示设置、切换备选弹幕库或在线搜索'
                  }
                >
                  {danmakuLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" strokeWidth={1.5} />
                  ) : (
                    <MessageSquareText className="h-3.5 w-3.5" strokeWidth={1.5} />
                  )}
                  <span>弹幕</span>
                  <span className="tabular-nums text-[11px] opacity-80">
                    {danmakuLoading ? '…' : danmakuItems.length}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowSubtitleModal(true)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                    selectedSubTrackId >= 0 || mountedSubs.length > 0
                      ? 'border-amber-400/30 bg-amber-400/8 text-amber-200 hover:bg-amber-400/15'
                      : 'border-white/8 bg-[#1b1e25] text-zinc-300 hover:bg-white/10 hover:text-white'
                  }`}
                  title="切换影片自带内封字幕，或在线搜索/挂载外部中文字幕"
                >
                  <Subtitles className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>字幕</span>
                  {playerSubTracks.length > 0 && (
                    <span className="tabular-nums text-[11px] opacity-80">
                      {playerSubTracks.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setShowSkipModal(true)}
                  className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                    skipConfig.introSec > 0 || skipConfig.outroSec > 0
                      ? 'border-amber-400/30 bg-amber-400/8 text-amber-200 hover:bg-amber-400/15'
                      : 'border-white/8 bg-[#1b1e25] text-zinc-300 hover:bg-white/10 hover:text-white'
                  }`}
                  title="设置本剧自动跳过片头/片尾与自动连播"
                >
                  <FastForward className="h-3.5 w-3.5" strokeWidth={1.5} />
                  <span>片头尾</span>
                  {(skipConfig.introSec > 0 || skipConfig.outroSec > 0) && (
                    <span className="tabular-nums text-[11px] opacity-80">
                      {skipConfig.introSec > 0 ? formatDuration(skipConfig.introSec) : '0'}/
                      {skipConfig.outroSec > 0 ? formatDuration(skipConfig.outroSec) : '0'}
                    </span>
                  )}
                </button>
                {(resolved.availableParses?.length ?? 0) > 0 && (
                  <label className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/8 bg-[#1b1e25] px-2.5 text-xs text-zinc-300">
                    <SlidersHorizontal className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.5} />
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
                {isPreview && (
                  <button type="button" className="pv-more-tools" aria-expanded={toolsOpen}
                    onClick={() => setToolsOpen(open => !open)}
                  >
                    <Ellipsis size={17} />{toolsOpen ? '收起工具' : '更多工具'}
                  </button>
                )}
              </div>

              <div hidden={!toolsOpen} className="scroll-fade-r no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto border-t border-white/8 pt-2.5 pr-4 sm:flex-wrap sm:pr-0 lg:border-t-0 lg:pt-0">
                <span className="mr-1 shrink-0 text-xs text-zinc-500">外置</span>
                {externalLinks.map(link => (
                  <a
                    key={link.name}
                    href={link.href}
                    title={link.hint}
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/8 bg-[#1b1e25] px-2.5 text-xs text-zinc-300 transition-colors hover:border-white/15 hover:text-white sm:h-8"
                  >
                    {link.name.split(' ')[0]}
                    <ExternalLink className="h-3 w-3 text-zinc-500" strokeWidth={1.5} />
                  </a>
                ))}
                <button
                  type="button"
                  onClick={() => {
                    void copyTextToClipboard(resolved.rawUrl).then(ok => {
                      if (ok) {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 2000);
                      } else {
                        setPlayerNotice('当前浏览器限制自动复制，请长按链接手动复制');
                      }
                    });
                  }}
                  className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-white/8 bg-[#1b1e25] px-2.5 text-xs text-zinc-300 transition-colors hover:border-white/15 hover:text-white sm:h-8"
                >
                  {copied ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
                  ) : (
                    <Copy className="h-3.5 w-3.5" strokeWidth={1.5} />
                  )}
                  {copied ? '已复制' : '复制直链'}
                </button>
              </div>
            </div>
          )}

          {/* 桌面快捷键键帽提示（触控设备自动隐藏） */}
          {showKeyboardHints && toolsOpen && (
          <div className="hidden flex-wrap items-center gap-x-3 gap-y-1.5 px-0.5 text-[11.5px] text-zinc-500 sm:flex">
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                Space
              </kbd>
              <span>播放/暂停</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                ←
              </kbd>
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                →
              </kbd>
              <span>步进 / 长按 2x</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                ↑
              </kbd>
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                ↓
              </kbd>
              <span>音量</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                [
              </kbd>
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                ]
              </kbd>
              <span>倍速</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                W
              </kbd>
              <span>网页全屏</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                F
              </kbd>
              <span>全屏</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                M
              </kbd>
              <span>静音</span>
            </span>
            <span className="inline-flex items-center gap-1">
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                P
              </kbd>
              <kbd className="inline-flex h-5 items-center rounded border border-white/10 bg-[#14161b] px-1.5 font-mono text-[10.5px] text-zinc-400">
                N
              </kbd>
              <span>上下集</span>
            </span>
          </div>
          )}
          </>
          )}
        </div>

        {/* 右侧 / 下方选集 & 线路面板（竖屏剧场为红果同款可折叠 3 Tab 面板，标准模式保留原卡片） */}
        <aside
          className={
            isPortraitTheater
              ? `hidden h-full shrink-0 flex-col overflow-hidden border-l border-white/8 bg-[#13151b] transition-all duration-250 lg:flex ${
                  portraitPanelOpen
                    ? 'w-[368px] opacity-100'
                    : 'pointer-events-none w-0 border-l-0 opacity-0'
                }`
              : `pv-queue flex min-w-0 flex-col rounded-2xl border border-white/8 bg-[#12141a] p-4 transition-all duration-300 lg:max-h-[calc(100dvh-10rem)] ${
                  cinemaLightsOff ? 'lg:opacity-30 lg:saturate-50 lg:hover:opacity-100 lg:hover:saturate-100' : ''
                }`
          }
        >
          {isPortraitTheater ? (
            <>
              {/* 红果风格顶部 3 Tab + 右上角收起按钮 */}
              <div className="flex h-12 shrink-0 items-center justify-between border-b border-white/8 px-4">
                <div className="flex h-full items-center gap-5">
                  <button
                    type="button"
                    onClick={() => setPortraitPanelTab('episodes')}
                    className={`relative flex h-full items-center text-sm font-medium transition-colors ${
                      portraitPanelTab === 'episodes' ? 'font-semibold text-white' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    选集
                    {portraitPanelTab === 'episodes' && (
                      <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-amber-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPortraitPanelTab('sources')}
                    className={`relative flex h-full items-center gap-1 text-sm font-medium transition-colors ${
                      portraitPanelTab === 'sources' ? 'font-semibold text-white' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    <span>片源</span>
                    {crossSiteCount > 0 && (
                      <span className="text-xs text-amber-300 tabular-nums">{crossSiteCount}</span>
                    )}
                    {portraitPanelTab === 'sources' && (
                      <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-amber-400" />
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => setPortraitPanelTab('tools')}
                    className={`relative flex h-full items-center text-sm font-medium transition-colors ${
                      portraitPanelTab === 'tools' ? 'font-semibold text-white' : 'text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    工具
                    {portraitPanelTab === 'tools' && (
                      <span className="absolute inset-x-0 bottom-0 h-0.5 rounded-full bg-amber-400" />
                    )}
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setPortraitPanelOpen(false)}
                  title="收起右侧面板"
                  aria-label="收起右侧面板"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              {/* 红果风格：海报 + 剧名 + 标签 + 两行简介 */}
              <div className="flex shrink-0 gap-3 border-b border-white/8 p-4">
                <div className="h-[88px] w-[62px] shrink-0 overflow-hidden rounded-lg bg-[#1c1f28] ring-1 ring-white/10">
                  {portraitPosterUrl ? (
                    <img
                      src={portraitPosterUrl}
                      alt={tmdbMeta?.title || info.vod_name}
                      referrerPolicy="no-referrer"
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center px-1 text-center text-[11px] font-medium text-amber-200">
                      {(tmdbMeta?.title || info.vod_name).slice(0, 6)}
                    </div>
                  )}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                  <h2 className="line-clamp-2 text-sm font-semibold leading-snug text-white">
                    {tmdbMeta?.title || info.vod_name}
                  </h2>
                  <div className="flex flex-wrap gap-1">
                    <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300 tabular-nums">
                      全 {portraitTotalCount} 集
                    </span>
                    {info.type_name && (
                      <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10.5px] text-zinc-300">
                        {info.type_name}
                      </span>
                    )}
                    {info.vod_year && (
                      <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10.5px] text-zinc-400 tabular-nums">
                        {info.vod_year}
                      </span>
                    )}
                  </div>
                  {portraitSynopsis && (
                    <p className="line-clamp-2 text-[11.5px] leading-relaxed text-zinc-500">
                      {portraitSynopsis}
                    </p>
                  )}
                </div>
              </div>

              {/* Tab 1: 选集（线路下拉 + 30 集分段 5 列大正方形数字格） */}
              {portraitPanelTab === 'episodes' && (
                <div className="flex min-h-0 flex-1 flex-col p-4 pt-3">
                  <div className="mb-2.5 flex shrink-0 items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-zinc-200">选集</span>
                    {routeItems.length > 0 && activeRouteItem && (
                      <div className="flex items-center gap-1.5">
                        <span className="max-w-[165px] truncate rounded-md border border-white/10 bg-white/[0.04] px-2 py-1 text-[11px] text-zinc-300">
                          {activeRouteItem.flag}
                          {activeRouteItem.rankedFlag?.quality.label
                            ? ` · ${activeRouteItem.rankedFlag.quality.label}`
                            : ''}
                        </span>
                        {routeItems.length > 1 && (
                          <button
                            type="button"
                            onClick={switchToNextSource}
                            className="inline-flex h-6 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] text-zinc-300 hover:border-amber-400/40 hover:text-amber-200"
                          >
                            <RefreshCw className="h-3 w-3" />
                            换线
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  <PortraitEpisodeGrid
                    items={portraitEpCells}
                    chunkSize={30}
                    onSelect={idx => goToEpisode(sourceIdx, idx)}
                  />
                </div>
              )}

              {/* Tab 2: 片源（快速切换站点 + 按需本机测速） */}
              {portraitPanelTab === 'sources' && (
                <div className="flex min-h-0 flex-1 flex-col p-4 pt-3">
                  <div className="mb-2.5 flex shrink-0 items-center justify-between">
                    <span className="text-xs text-zinc-400 tabular-nums">
                      共 {crossSiteCount || 1} 个可用站源
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowSiteSwitcher(true)}
                      className="inline-flex h-7 items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-400/12 px-2.5 text-[11px] font-medium text-amber-200 hover:bg-amber-400/20"
                    >
                      <Layers className="h-3 w-3" />
                      全部片源与本机测速
                    </button>
                  </div>
                  <div className="flex-1 space-y-2 overflow-y-auto pr-0.5">
                    {crossSiteCount > 0 ? (
                      crossSiteSources.map(src => {
                        const isCur = src.siteKey === decodedSiteKey && src.vodInfo.vod_id === decodedVodId;
                        const firstFlag = src.vodInfo.sources[0];
                        return (
                          <button
                            key={src.id}
                            type="button"
                            onClick={() => switchToCrossSite(src, 0)}
                            className={`w-full rounded-xl border p-3 text-left transition-colors ${
                              isCur
                                ? 'border-amber-400/45 bg-amber-400/10'
                                : 'border-white/8 bg-[#1c1f28] hover:border-white/18 hover:bg-[#232734]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="truncate text-xs font-semibold text-white">
                                {src.siteName}
                              </span>
                              <span className="shrink-0 text-[11px] text-zinc-400 tabular-nums">
                                {firstFlag ? `${firstFlag.episodes.length} 集` : ''}
                              </span>
                            </div>
                            <p className="mt-1 truncate text-[11px] text-zinc-400">
                              {isCur ? '当前正在使用 · ' : ''}
                              {src.vodInfo.sources.map(s => s.flag).slice(0, 3).join(' / ')}
                            </p>
                          </button>
                        );
                      })
                    ) : (
                      <div className="rounded-xl border border-white/8 bg-[#1c1f28] p-4 text-center text-xs text-zinc-400">
                        当前为单站直连模式，点击右上角可全站搜索同名片源
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* Tab 3: 工具（自动连播、弹幕、字幕、片头尾、氛围光、切换标准布局、外置播放器） */}
              {portraitPanelTab === 'tools' && (
                <div className="flex-1 space-y-2 overflow-y-auto p-4 text-xs">
                  <button
                    type="button"
                    onClick={() => void handleSaveSkipConfig({ autoNext: !skipConfig.autoNext })}
                    className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3 py-2.5 text-zinc-200 hover:border-white/15"
                  >
                    <span>播完自动连播下一集</span>
                    <span className={skipConfig.autoNext ? 'font-semibold text-emerald-300' : 'text-zinc-500'}>
                      {skipConfig.autoNext ? '已开启' : '已关闭'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPortraitAmbient(v => !v)}
                    className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3 py-2.5 text-zinc-200 hover:border-white/15"
                  >
                    <span>两侧海报氛围背光</span>
                    <span className={portraitAmbient ? 'font-semibold text-amber-300' : 'text-zinc-500'}>
                      {portraitAmbient ? '已开启' : '纯黑'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDanmakuModal(true)}
                    className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3 py-2.5 text-zinc-200 hover:border-white/15"
                  >
                    <span className="inline-flex items-center gap-2">
                      <MessageSquareText className="h-3.5 w-3.5 text-amber-300" />
                      弹幕设置
                    </span>
                    <span className="text-zinc-400 tabular-nums">{danmakuItems.length} 条 ›</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSubtitleModal(true)}
                    className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3 py-2.5 text-zinc-200 hover:border-white/15"
                  >
                    <span className="inline-flex items-center gap-2">
                      <Subtitles className="h-3.5 w-3.5 text-zinc-300" />
                      外挂字幕
                    </span>
                    <span className="text-zinc-400">搜索 / 挂载 ›</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowSkipModal(true)}
                    className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3 py-2.5 text-zinc-200 hover:border-white/15"
                  >
                    <span className="inline-flex items-center gap-2">
                      <FastForward className="h-3.5 w-3.5 text-zinc-300" />
                      跳过片头片尾
                    </span>
                    <span className="text-zinc-400 tabular-nums">
                      {skipConfig.introSec > 0 || skipConfig.outroSec > 0
                        ? `${skipConfig.introSec}s / ${skipConfig.outroSec}s`
                        : '未设置 ›'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setStatsPanelOpen(v => !v)}
                    className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3 py-2.5 text-zinc-200 hover:border-white/15"
                  >
                    <span>实时解码与网速诊断</span>
                    <span className="text-zinc-400">{statsPanelOpen ? '隐藏' : '展开'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPortraitOverride('standard')}
                    className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3 py-2.5 text-zinc-200 hover:border-amber-400/35 hover:text-amber-200"
                  >
                    <span>切换回标准横屏页面布局</span>
                    <span className="text-zinc-400">切换 ›</span>
                  </button>

                  {resolved?.rawUrl && (
                    <div className="rounded-xl border border-white/8 bg-[#1c1f28] p-3">
                      <p className="mb-2 text-[11px] text-zinc-400">外置播放器与直链</p>
                      <div className="flex flex-wrap gap-1.5">
                        {externalLinks.map(link => (
                          <a
                            key={link.name}
                            href={link.href}
                            className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] text-zinc-200 hover:border-amber-400/35 hover:text-amber-200"
                          >
                            {link.name}
                            <ExternalLink className="h-2.5 w-2.5 opacity-60" />
                          </a>
                        ))}
                        <button
                          type="button"
                          onClick={() => {
                            if (!resolved?.rawUrl) return;
                            void copyTextToClipboard(resolved.rawUrl).then(ok => {
                              if (ok) {
                                setCopied(true);
                                setTimeout(() => setCopied(false), 2000);
                              }
                            });
                          }}
                          className="inline-flex h-7 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-[11px] text-zinc-200 hover:bg-white/10"
                        >
                          {copied ? <Check className="h-3 w-3 text-emerald-400" /> : <Copy className="h-3 w-3" />}
                          {copied ? '已复制' : '复制直链'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          ) : (
          <>
          <div className="pv-queue-title mb-2.5 flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <h2 className="shrink-0 text-sm font-medium text-white">
                <span className="sm:hidden">选集</span>
                <span className="hidden sm:inline">选集与线路</span>
              </h2>
              <span className="truncate text-xs text-zinc-500 tabular-nums sm:hidden">
                {tmdbGrouping.isTmdbCanonical
                  ? `${tmdbGrouping.playableItems.length}/${Math.max(tmdbGrouping.playableItems.length, tmdbGrouping.items.length - unairedCount)}集`
                  : `共${currentSource?.episodes.length ?? 0}集`}
              </span>
              {currentSiteRank && (
                <span className="hidden sm:inline-flex">
                  <RouteProbeButton siteKey={decodedSiteKey} rank={currentSiteRank} onMeasured={refreshProbes} />
                </span>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
              <span className="hidden text-xs text-zinc-500 tabular-nums sm:inline">
                {tmdbGrouping.isTmdbCanonical
                  ? unairedCount > 0
                    ? `可播 ${tmdbGrouping.playableItems.length}/${Math.max(tmdbGrouping.playableItems.length, tmdbGrouping.items.length - unairedCount)} 集 · ${unairedCount}集待播`
                    : `可播 ${tmdbGrouping.playableItems.length}/${tmdbGrouping.items.length} 集`
                  : `共 ${currentSource?.episodes.length ?? 0} 集`}
              </span>
              {tmdbGrouping.isTmdbCanonical && tvSchedule?.nextEpisode && (
                <button
                  type="button"
                  aria-expanded={mobileScheduleExpanded}
                  onClick={() => setMobileScheduleExpanded(v => !v)}
                  className={`rounded-full border px-2 py-0.5 text-[11px] font-medium tabular-nums transition-colors sm:hidden ${
                    tvSchedule.nextEpisode.isToday && !tvSchedule.nextEpisode.isNextSeasonPremiere
                      ? 'border-amber-400/40 bg-amber-400/15 text-amber-200'
                      : 'border-sky-400/30 bg-sky-400/12 text-sky-200'
                  }`}
                >
                  {tvSchedule.nextEpisode.isToday && !tvSchedule.nextEpisode.isNextSeasonPremiere
                    ? '今日更新'
                    : tvSchedule.nextEpisode.countdownShort}
                </button>
              )}
              {tmdbGrouping.isTmdbCanonical &&
                tmdbGrouping.playableItems.length > 0 &&
                tmdbGrouping.playableItems.length < tmdbGrouping.items.length && (
                  <button
                    type="button"
                    aria-pressed={onlyPlayableEps}
                    onClick={() => setOnlyPlayableEps(v => !v)}
                    className={`rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                      onlyPlayableEps
                        ? 'border-amber-400/45 bg-amber-400/15 text-amber-200'
                        : 'border-white/10 bg-white/[0.04] text-zinc-400 hover:bg-white/10 hover:text-zinc-200'
                    }`}
                  >
                    {onlyPlayableEps ? '✓ 仅看可播' : '仅看可播'}
                  </button>
                )}
            </div>
          </div>

          {/* A1：全宽单行线路下拉选择器 + 快捷换线（桌面端保留；手机端已归口至视频下方片源条与抽屉） */}
          {routeItems.length > 0 && activeRouteItem && (
            <div ref={routeDropdownRef} className="relative mb-3 hidden shrink-0 sm:block">
              <div className="flex items-stretch gap-1.5">
                {routeItems.length > 1 ? (
                  <button
                    type="button"
                    onClick={() => setRouteDropdownOpen(v => !v)}
                    aria-expanded={routeDropdownOpen}
                    aria-haspopup="listbox"
                    className={`flex h-9 min-w-0 flex-1 items-center justify-between gap-2 rounded-xl border px-2.5 text-left transition-colors ${
                      routeDropdownOpen
                        ? 'border-amber-400/50 bg-white/[0.08]'
                        : 'border-white/10 bg-white/[0.04] hover:border-white/20 hover:bg-white/[0.07]'
                    }`}
                  >
                    <span className="flex min-w-0 flex-1 items-center gap-2">
                      <span className="shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                        线路
                      </span>
                      <span
                        className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                          activeRouteItem.hasCurrentEpisode ? 'bg-emerald-400' : 'bg-zinc-500'
                        }`}
                      />
                      <span className="truncate text-xs font-medium text-white" title={activeRouteItem.flag}>
                        {activeRouteItem.flag}{pairedUrl && resolved?.rawUrl === pairedUrl ? ' · 同源直连' : ''}
                      </span>
                      {activeRouteItem.isDead ? (
                        <span className="shrink-0 rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300">
                          失效
                        </span>
                      ) : activeRouteItem.rankedFlag?.quality.label ? (
                        <span
                          className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                            activeRouteItem.rankedFlag.quality.source === 'probe'
                              ? 'bg-emerald-500/20 text-emerald-200'
                              : activeRouteItem.rankedFlag.quality.source === 'size'
                                ? 'bg-sky-500/20 text-sky-200'
                                : 'bg-white/[0.08] text-zinc-300'
                          }`}
                        >
                          {activeRouteItem.rankedFlag.quality.source === 'probe'
                            ? `实测${activeRouteItem.rankedFlag.quality.label}`
                            : activeRouteItem.rankedFlag.quality.source === 'size'
                              ? `推算${activeRouteItem.rankedFlag.quality.label}`
                              : activeRouteItem.rankedFlag.quality.label}
                        </span>
                      ) : null}
                    </span>
                    <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-zinc-400 tabular-nums">
                      <span>{routeItems.length}条</span>
                      <ChevronDown
                        className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${
                          routeDropdownOpen ? 'rotate-180 text-amber-300' : ''
                        }`}
                      />
                    </span>
                  </button>
                ) : (
                  <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-white/8 bg-white/[0.03] px-2.5">
                    <span className="shrink-0 rounded bg-white/[0.07] px-1.5 py-0.5 text-[10px] font-medium text-zinc-400">
                      线路
                    </span>
                    <span
                      className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                        activeRouteItem.hasCurrentEpisode ? 'bg-emerald-400' : 'bg-zinc-500'
                      }`}
                    />
                    <span className="truncate text-xs font-medium text-zinc-200" title={activeRouteItem.flag}>
                      {activeRouteItem.flag}
                    </span>
                  </div>
                )}

                {routeItems.length > 1 && (
                  <button
                    type="button"
                    onClick={switchToNextSource}
                    title="快速切换到下一条可用线路"
                    className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl border border-white/10 bg-white/[0.04] px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:bg-white/10 hover:text-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" strokeWidth={1.75} />
                    <span>换线</span>
                  </button>
                )}
              </div>

              {routeDropdownOpen && routeItems.length > 1 && (
                <div
                  role="listbox"
                  data-tv-layer=""
                  aria-label="切换播放线路"
                  className="absolute inset-x-0 top-[calc(100%+6px)] z-30 max-h-[280px] space-y-1 overflow-y-auto rounded-xl border border-white/14 bg-[#171a23] p-1.5 shadow-2xl shadow-black/70"
                >
                  {routeItems.map(route => (
                    <button
                      key={`${route.sourceIdx}_${route.flag}`}
                      type="button"
                      role="option"
                      aria-selected={route.isActive}
                      {...prepareOnIntent(route.sourceIdx, route.targetEpIdx)}
                      onClick={() => {
                        setRouteDropdownOpen(false);
                        goToEpisode(route.sourceIdx, route.targetEpIdx);
                      }}
                      title={
                        route.hasCurrentEpisode
                          ? route.flag
                          : `${route.flag}（暂未收录当前集，点击切换该线路）`
                      }
                      className={`flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                        route.isActive
                          ? 'border-amber-400/40 bg-amber-400/15 text-amber-100'
                          : route.hasCurrentEpisode
                            ? 'border-transparent text-zinc-200 hover:bg-white/[0.07] hover:text-white'
                            : 'border-transparent text-zinc-500 hover:bg-white/[0.05] hover:text-zinc-300'
                      }`}
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-2">
                        <span
                          className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                            route.isDead
                              ? 'bg-rose-400'
                              : route.hasCurrentEpisode
                                ? 'bg-emerald-400'
                                : 'bg-zinc-600'
                          }`}
                        />
                        <span className={`truncate font-medium ${route.isDead ? 'text-rose-300/75 line-through' : ''}`}>
                          {route.flag}
                        </span>
                        {route.isDead ? (
                          <span className="shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
                            失效
                          </span>
                        ) : route.rankedFlag?.quality.label ? (
                          <span
                            className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                              route.rankedFlag.quality.source === 'probe'
                                ? 'bg-emerald-500/18 text-emerald-200'
                                : route.rankedFlag.quality.source === 'size'
                                  ? 'bg-sky-500/18 text-sky-200'
                                  : 'bg-white/[0.08] text-zinc-300'
                            }`}
                          >
                            {route.rankedFlag.quality.source === 'probe'
                              ? `实测${route.rankedFlag.quality.label}`
                              : route.rankedFlag.quality.source === 'size'
                                ? `推算${route.rankedFlag.quality.label}`
                                : route.rankedFlag.quality.label}
                            {route.rankedFlag.quality.sizeLabel
                              ? `·${route.rankedFlag.quality.sizeLabel}`
                              : ''}
                          </span>
                        ) : null}
                        {!route.isDead && route.rankedFlag?.probeMs !== null && route.rankedFlag?.probeMs !== undefined && (
                          <span className="shrink-0 text-[10px] text-zinc-400 tabular-nums">
                            {route.rankedFlag.probeMs}ms
                          </span>
                        )}
                      </span>
                      <span className="flex shrink-0 items-center gap-1.5 text-[10.5px] tabular-nums">
                        {tmdbGrouping.isTmdbCanonical &&
                          (route.currentEpCount > 1 ? (
                            <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-amber-300">
                              本集{route.currentEpCount}视频
                            </span>
                          ) : route.hasCurrentEpisode ? (
                            <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-300">
                              含本集
                            </span>
                          ) : (
                            <span className="rounded bg-white/[0.05] px-1.5 py-0.5 text-zinc-500">
                              缺本集
                            </span>
                          ))}
                        <span className="min-w-[34px] text-right text-zinc-400">
                          {route.playableCount}集
                        </span>
                        {route.isActive && <Check className="h-3.5 w-3.5 text-amber-400" />}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {tmdbGrouping.isTmdbCanonical && tvSchedule?.nextEpisode && (
            <div
              className={`mb-2.5 shrink-0 items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-[11px] ${
                mobileScheduleExpanded ? 'flex' : 'hidden sm:flex'
              } ${
                tvSchedule.nextEpisode.isToday && !tvSchedule.nextEpisode.isNextSeasonPremiere
                  ? 'border-amber-400/35 bg-gradient-to-r from-amber-400/[0.13] to-white/[0.02] text-amber-100'
                  : 'border-sky-400/25 bg-gradient-to-r from-sky-400/[0.10] to-white/[0.02] text-zinc-200'
              }`}
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {tvSchedule.nextEpisode.isToday && !tvSchedule.nextEpisode.isNextSeasonPremiere ? (
                  <Flame className="h-3.5 w-3.5 shrink-0 text-amber-300" />
                ) : (
                  <Calendar className="h-3.5 w-3.5 shrink-0 text-sky-300" />
                )}
                <span className="truncate tabular-nums">
                  {tvSchedule.nextEpisode.isToday && !tvSchedule.nextEpisode.isNextSeasonPremiere
                    ? `今日更新：${tvSchedule.nextEpisode.code}`
                    : tvSchedule.nextEpisode.isNextSeasonPremiere
                      ? `第 ${tvSchedule.nextEpisode.seasonNumber} 季首播：${tvSchedule.nextEpisode.code}`
                      : `下集预告：${tvSchedule.nextEpisode.code}`}
                  {tvSchedule.nextEpisode.shortDate
                    ? ` · ${tvSchedule.nextEpisode.shortDate}${
                        tvSchedule.nextEpisode.weekday ? ` (${tvSchedule.nextEpisode.weekday})` : ''
                      }`
                    : ''}
                  {tvSchedule.cadenceText && !tvSchedule.nextEpisode.isNextSeasonPremiere
                    ? ` · ${tvSchedule.cadenceText}`
                    : ''}
                </span>
              </div>
              <span
                className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold tabular-nums ${
                  tvSchedule.nextEpisode.isToday && !tvSchedule.nextEpisode.isNextSeasonPremiere
                    ? 'border-amber-400/40 bg-amber-400/20 text-amber-200'
                    : 'border-sky-400/35 bg-sky-400/18 text-sky-200'
                }`}
              >
                {tvSchedule.nextEpisode.countdownLong}
              </span>
            </div>
          )}

          {tmdbGrouping.isTmdbCanonical ? (
            <div className="pv-queue-list flex-1 space-y-2 overflow-y-auto pr-1">
              {visibleTmdbItems.map(item => {
                const playable = item.primary !== null;
                const active = playable && item.candidates.some(c => c.idx === epIdx);
                const hasMultiVideos = playable && item.candidates.length > 1;
                const isExpanded = hasMultiVideos && expandedEpisodeRef === item.ref;
                const still = tmdbImageUrl(tmdbMeta?.imageBase, item.tmdbEp.stillPath, 'w300');
                const posterFallback = tmdbImageUrl(tmdbMeta?.imageBase, tmdbMeta?.posterPath, 'w185');
                const otherRoutes = !playable ? (otherRoutesByEpisodeRef.get(item.ref) ?? []) : [];
                const upcoming =
                  !playable && otherRoutes.length === 0
                    ? (upcomingByRef.get(item.ref) ?? null)
                    : null;
                const activeFileMeta =
                  active && currentEpisode?.name ? parseEpisodeFileMeta(currentEpisode.name) : null;

                return (
                  <div
                    key={item.ref}
                    aria-current={active ? 'true' : undefined}
                    ref={
                      active
                        ? el => {
                            activeEpisodeBtnRef.current = el;
                          }
                        : undefined
                    }
                    className={`overflow-hidden rounded-xl border transition-colors ${
                      upcoming
                        ? upcoming.isToday
                          ? 'border-dashed border-amber-400/50 bg-gradient-to-r from-amber-400/[0.10] to-white/[0.015] text-amber-100'
                          : upcoming.isNext
                            ? 'border-dashed border-sky-400/45 bg-gradient-to-r from-sky-400/[0.08] to-white/[0.015] text-sky-100'
                            : upcoming.isTbd
                              ? 'border-dashed border-white/12 bg-white/[0.015] text-zinc-400 opacity-80'
                              : 'border-dashed border-white/18 bg-white/[0.02] text-zinc-300'
                        : !playable
                          ? 'border-white/5 bg-white/[0.015] text-zinc-500 opacity-65'
                          : active
                            ? 'border-amber-400/65 bg-amber-400/10 text-amber-100'
                            : 'border-white/8 bg-white/[0.03] text-zinc-200 hover:border-white/20 hover:bg-white/[0.06] hover:text-white'
                    }`}
                  >
                    <button
                      type="button"
                      disabled={!playable}
                      data-tv-episode={item.primary?.idx}
                      {...(item.primary && prepareOnIntent(sourceIdx, item.primary.idx))}
                      onClick={() => {
                        if (!item.primary) return;
                        if (active && tvNative && !hasMultiVideos) return launchMobileNative();
                        if (active && hasMultiVideos) {
                          setExpandedEpisodeRef(prev => (prev === item.ref ? null : item.ref));
                          return;
                        }
                        if (hasMultiVideos) {
                          setExpandedEpisodeRef(item.ref);
                        }
                        goToEpisode(sourceIdx, item.primary.idx);
                      }}
                      title={
                        playable
                          ? item.title
                          : upcoming
                            ? `${item.title}（${upcoming.dateDesc}）`
                            : `${item.title}（当前线路暂无资源）`
                      }
                      className={`flex w-full items-center gap-2.5 p-1.5 text-left ${
                        !playable ? 'cursor-not-allowed' : ''
                      }`}
                    >
                      <div className="relative h-12 w-[86px] shrink-0 overflow-hidden rounded-lg bg-[#16181f]">
                        {still ? (
                          <img
                            src={still}
                            alt=""
                            loading="lazy"
                            decoding="async"
                            onError={event => { event.currentTarget.hidden = true; }}
                            className={`h-full w-full object-cover ${
                              playable ? '' : upcoming ? 'opacity-70 grayscale-[20%]' : 'grayscale-[55%]'
                            }`}
                          />
                        ) : (
                          <div className="relative flex h-full w-full items-center justify-center overflow-hidden bg-[#16181f]">
                            {posterFallback && (
                              <img
                                src={posterFallback}
                                alt=""
                                loading="lazy"
                                className={`absolute inset-0 h-full w-full scale-110 object-cover blur-sm ${
                                  upcoming ? 'opacity-25' : 'opacity-40'
                                }`}
                              />
                            )}
                            {upcoming && (
                              <div
                                className={`absolute inset-0 ${
                                  upcoming.isToday
                                    ? 'bg-gradient-to-br from-amber-500/20 via-black/40 to-black/60'
                                    : upcoming.isNext
                                      ? 'bg-gradient-to-br from-sky-500/18 via-black/40 to-black/60'
                                      : 'bg-black/45'
                                }`}
                              />
                            )}
                            <span
                              className={`relative z-10 text-xs font-semibold tabular-nums ${
                                upcoming ? 'mt-2.5' : ''
                              } ${
                                upcoming?.isToday
                                  ? 'text-amber-200'
                                  : upcoming?.isNext
                                    ? 'text-sky-200'
                                    : upcoming
                                      ? 'text-zinc-300'
                                      : 'text-white/85'
                              }`}
                            >
                              {item.isSpecial ? 'SP' : String(item.tmdbEp.number).padStart(2, '0')}
                            </span>
                          </div>
                        )}
                        {active && (
                          <span className="absolute left-1 top-1 inline-flex items-center gap-1 rounded bg-amber-400 px-1.5 py-0.5 text-[9.5px] font-semibold leading-none text-zinc-950">
                            <span className="cb-eq-bars" style={{ height: '9px' }}>
                              <i style={{ background: '#09090b' }} />
                              <i style={{ background: '#09090b' }} />
                              <i style={{ background: '#09090b' }} />
                            </span>
                            播放中
                          </span>
                        )}
                        {item.tmdbEp.runtime && (
                          <span className="absolute bottom-1 right-1 rounded bg-black/75 px-1 py-0.5 text-[10px] leading-none text-zinc-200 tabular-nums">
                            {item.tmdbEp.runtime}m
                          </span>
                        )}
                        {upcoming ? (
                          <span
                            className={`absolute left-1 top-1 rounded px-1 py-0.5 text-[9px] font-semibold leading-none backdrop-blur-sm ${
                              upcoming.isToday
                                ? 'bg-amber-400 text-zinc-950'
                                : upcoming.isNext
                                  ? 'border border-sky-400/40 bg-sky-500/25 text-sky-200'
                                  : 'bg-white/12 text-zinc-300'
                            }`}
                          >
                            {upcoming.badgeLabel}
                          </span>
                        ) : !playable ? (
                          <span className="absolute inset-0 flex items-center justify-center bg-black/45 text-[10px] font-medium text-zinc-200">
                            无资源
                          </span>
                        ) : null}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <p className="truncate text-xs font-medium">{item.title}</p>
                            {hasMultiVideos && (
                              <span className="inline-flex shrink-0 items-center gap-0.5 rounded border border-amber-400/25 bg-amber-400/15 px-1.5 py-0.5 text-[10px] font-medium leading-none text-amber-300 tabular-nums">
                                {item.candidates.length}个视频
                                <ChevronDown
                                  className={`h-2.5 w-2.5 transition-transform ${
                                    isExpanded ? 'rotate-180' : ''
                                  }`}
                                />
                              </span>
                            )}
                          </div>
                          {upcoming && (
                            <span
                              className={`shrink-0 rounded-full border px-1.5 py-0.5 text-[9.5px] font-semibold leading-none tabular-nums ${
                                upcoming.isToday
                                  ? 'border-amber-400/40 bg-amber-400/20 text-amber-200'
                                  : upcoming.isNext
                                    ? 'border-sky-400/35 bg-sky-400/16 text-sky-200'
                                    : 'border-white/12 bg-white/[0.06] text-zinc-400'
                              }`}
                            >
                              {upcoming.countdownShort}
                            </span>
                          )}
                        </div>
                        {active && hasMultiVideos && !isExpanded && activeFileMeta ? (
                          <div className="mt-1 flex items-center gap-1 text-[10.5px] text-zinc-300">
                            {activeFileMeta.qualityLabel && (
                              <span
                                className={`shrink-0 rounded px-1 py-0.5 text-[9.5px] font-medium leading-none ${
                                  activeFileMeta.qualityTone === 'violet'
                                    ? 'bg-violet-500/20 text-violet-300'
                                    : activeFileMeta.qualityTone === 'emerald'
                                      ? 'bg-emerald-500/15 text-emerald-300'
                                      : 'bg-sky-500/15 text-sky-300'
                                }`}
                              >
                                {activeFileMeta.qualityLabel}
                              </span>
                            )}
                            {activeFileMeta.sizeLabel && (
                              <span className="shrink-0 text-zinc-400 tabular-nums">
                                {activeFileMeta.sizeLabel}
                              </span>
                            )}
                            <span className="truncate text-zinc-400">{activeFileMeta.displayName}</span>
                          </div>
                        ) : item.tmdbEp.overview ? (
                          <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-500">
                            {item.tmdbEp.overview}
                          </p>
                        ) : item.isSpecial ? (
                          <p className="mt-0.5 text-[11px] text-zinc-500">特别篇</p>
                        ) : null}
                        {upcoming ? (
                          <p
                            className={`mt-0.5 truncate text-[10.5px] tabular-nums ${
                              upcoming.isToday
                                ? 'text-amber-300'
                                : upcoming.isNext
                                  ? 'text-sky-300'
                                  : 'text-zinc-400'
                            }`}
                          >
                            {upcoming.isToday ? `${upcoming.dateDesc} · 等待片源同步` : upcoming.dateDesc}
                          </p>
                        ) : !playable ? (
                          <p className="mt-0.5 truncate text-[10.5px] text-zinc-400">
                            {otherRoutes.length > 1
                              ? `当前线路暂无 · ${otherRoutes[0].flag} 等 ${otherRoutes.length} 线可播`
                              : otherRoutes.length === 1
                                ? `当前线路暂无 · ${otherRoutes[0].flag} 可播`
                                : '当前线路暂无资源'}
                          </p>
                        ) : item.isSpecial && item.tmdbEp.overview ? (
                          <p className="mt-0.5 text-[10px] text-zinc-500">特别篇</p>
                        ) : null}
                      </div>
                    </button>

                    {/* 无资源集提供一键切到其他可用线路的快捷入口 */}
                    {!playable && otherRoutes.length > 0 && (
                      <div className="flex items-center justify-between gap-2 border-t border-white/5 bg-black/25 px-2.5 py-1.5 text-[10.5px]">
                        <span className="truncate text-zinc-400">
                          可用线路：{otherRoutes.slice(0, 2).map(r => r.flag).join(' / ')}
                          {otherRoutes.length > 2 ? ` 等${otherRoutes.length}条` : ''}
                        </span>
                        <button
                          type="button"
                          {...prepareOnIntent(otherRoutes[0].sourceIdx, otherRoutes[0].epIdx)}
                          onClick={() => goToEpisode(otherRoutes[0].sourceIdx, otherRoutes[0].epIdx)}
                          className="shrink-0 rounded-md bg-amber-400/15 px-2 py-0.5 font-medium text-amber-300 transition-colors hover:bg-amber-400/25 hover:text-amber-200"
                        >
                          切线播放
                        </button>
                      </div>
                    )}

                    {/* 方案一核心：卡片内联展开本集的多个视频文件 */}
                    {isExpanded && (
                      <div className="space-y-1 border-t border-amber-400/20 bg-black/30 p-1.5">
                        <div className="flex items-center justify-between px-1 pb-0.5 text-[10.5px] text-zinc-400">
                          <span className="truncate">
                            {activeRouteItem?.flag || currentSource?.flag} · 本集 {item.candidates.length} 个视频
                          </span>
                          <span className="shrink-0 text-zinc-500">点击切换</span>
                        </div>
                        {item.candidates.map(cand => {
                          const candActive = cand.idx === epIdx;
                          const meta = parseEpisodeFileMeta(cand.ep.name);
                          return (
                            <button
                              key={`${item.ref}_cand_${cand.idx}`}
                              type="button"
                              {...prepareOnIntent(sourceIdx, cand.idx)}
                              onClick={() => goToEpisode(sourceIdx, cand.idx)}
                              title={cand.ep.name}
                              className={`flex w-full items-center gap-2 rounded-lg border px-2 py-1.5 text-left transition-colors ${
                                candActive
                                  ? 'border-amber-400/45 bg-amber-400/15 text-amber-100'
                                  : 'border-transparent bg-white/[0.03] text-zinc-300 hover:bg-white/[0.08] hover:text-white'
                              }`}
                            >
                              <span
                                className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border ${
                                  candActive ? 'border-amber-400' : 'border-zinc-600'
                                }`}
                              >
                                {candActive && <span className="h-1.5 w-1.5 rounded-full bg-amber-400" />}
                              </span>
                              <span className="min-w-0 flex-1 truncate text-[11.5px] font-medium">
                                {meta.displayName}
                              </span>
                              {(meta.qualityLabel || meta.sizeLabel) && (
                                <span className="flex shrink-0 items-center gap-1">
                                  {meta.qualityLabel && (
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${
                                        meta.qualityTone === 'violet'
                                          ? 'bg-violet-500/20 text-violet-300'
                                          : meta.qualityTone === 'emerald'
                                            ? 'bg-emerald-500/15 text-emerald-300'
                                            : 'bg-sky-500/15 text-sky-300'
                                      }`}
                                    >
                                      {meta.qualityLabel}
                                    </span>
                                  )}
                                  {meta.sizeLabel && (
                                    <span className="rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] leading-none text-zinc-400 tabular-nums">
                                      {meta.sizeLabel}
                                    </span>
                                  )}
                                </span>
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="grid flex-1 auto-rows-max content-start grid-cols-3 gap-2 pr-0.5 sm:grid-cols-5 lg:grid-cols-3 lg:overflow-y-auto lg:pr-1">
              {(currentSource?.episodes ?? []).map((ep, idx) => {
                const active = idx === epIdx;
                return (
                  <button
                    key={`${ep.name}_${idx}`}
                    ref={
                      active
                        ? el => {
                            activeEpisodeBtnRef.current = el;
                          }
                        : undefined
                    }
                    type="button"
                    {...prepareOnIntent(sourceIdx, idx)}
                    data-tv-episode={idx}
                    onClick={() => active && tvNative ? launchMobileNative() : goToEpisode(sourceIdx, idx)}
                    aria-current={active ? 'true' : undefined}
                    title={ep.name}
                    className={`min-h-[40px] truncate rounded-lg border px-2 py-2 text-center text-xs font-medium transition-colors ${
                      active
                        ? 'border-amber-400 bg-amber-400/20 text-amber-200'
                        : 'border-white/8 bg-white/[0.04] text-zinc-300 hover:border-white/20 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {ep.name}
                  </button>
                );
              })}
            </div>
          )}
          </>
          )}
        </aside>
      </div>

      {/* 手机端方案 A 底部抽屉：片源与线路 / 更多工具 */}
      {!isPortraitTheater && (
        <SwipeableSheet
          open={mobileSheet !== null}
          onClose={() => setMobileSheet(null)}
          ariaLabel={mobileSheet === 'source' ? '片源与线路' : '更多播放工具'}
          maxWidthClass="max-w-lg"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-white/8 px-4 py-3">
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-white">
                {mobileSheet === 'source' ? '片源与线路' : '更多工具'}
              </h3>
              {mobileSheet === 'tools' && detailedFormatText && (
                <p className="mt-0.5 truncate text-[11px] text-zinc-400 tabular-nums">
                  {detailedFormatText}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => setMobileSheet(null)}
              aria-label="关闭抽屉"
              className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {mobileSheet === 'source' ? (
            <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 pb-[calc(1rem+env(safe-area-inset-bottom))]">
              {/* 当前站源与换站/本机测速 */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2.5">
                <div className="min-w-0">
                  <div className="text-[11px] text-zinc-400">当前站点</div>
                  <div className="truncate text-xs font-semibold text-white">{siteName}</div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {currentSiteRank && (
                    <RouteProbeButton siteKey={decodedSiteKey} rank={currentSiteRank} onMeasured={refreshProbes} />
                  )}
                  {crossSiteCount > 1 && (
                    <button
                      type="button"
                      onClick={() => {
                        setMobileSheet(null);
                        setShowSiteSwitcher(true);
                      }}
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/15 px-2.5 text-xs font-medium text-amber-200 active:bg-amber-400/25"
                    >
                      <Layers className="h-3.5 w-3.5" strokeWidth={1.75} />
                      <span className="tabular-nums">换站 ({crossSiteCount})</span>
                    </button>
                  )}
                </div>
              </div>

              {/* 当前站线路列表 */}
              {routeItems.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-0.5 text-[11px] text-zinc-400">
                    <span>播放线路（{routeItems.length} 条）</span>
                    {routeItems.length > 1 && (
                      <button
                        type="button"
                        onClick={() => {
                          setMobileSheet(null);
                          switchToNextSource();
                        }}
                        className="inline-flex items-center gap-1 text-amber-300"
                      >
                        <RefreshCw className="h-3 w-3" />
                        <span>快速切下一条</span>
                      </button>
                    )}
                  </div>
                  <div className="space-y-1">
                    {routeItems.map(route => (
                      <button
                        key={`ms_${route.sourceIdx}_${route.flag}`}
                        type="button"
                        {...prepareOnIntent(route.sourceIdx, route.targetEpIdx)}
                        onClick={() => {
                          setMobileSheet(null);
                          goToEpisode(route.sourceIdx, route.targetEpIdx);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left text-xs transition-colors ${
                          route.isActive
                            ? 'border-amber-400/40 bg-amber-400/15 text-amber-100'
                            : route.hasCurrentEpisode
                              ? 'border-white/8 bg-white/[0.03] text-zinc-200 active:bg-white/10'
                              : 'border-white/6 bg-white/[0.02] text-zinc-500 active:bg-white/[0.06]'
                        }`}
                      >
                        <span className="flex min-w-0 flex-1 items-center gap-2">
                          <span
                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                              route.isDead
                                ? 'bg-rose-400'
                                : route.hasCurrentEpisode
                                  ? 'bg-emerald-400'
                                  : 'bg-zinc-600'
                            }`}
                          />
                          <span className={`truncate font-medium ${route.isDead ? 'text-rose-300/75 line-through' : ''}`}>
                            {route.flag}
                            {route.isActive && pairedUrl && resolved?.rawUrl === pairedUrl ? ' · 同源直连' : ''}
                          </span>
                          {route.isDead ? (
                            <span className="shrink-0 rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-300">
                              失效
                            </span>
                          ) : route.rankedFlag?.quality.label ? (
                            <span
                              className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${
                                route.rankedFlag.quality.source === 'probe'
                                  ? 'bg-emerald-500/18 text-emerald-200'
                                  : route.rankedFlag.quality.source === 'size'
                                    ? 'bg-sky-500/18 text-sky-200'
                                    : 'bg-white/[0.08] text-zinc-300'
                              }`}
                            >
                              {route.rankedFlag.quality.source === 'probe'
                                ? `实测${route.rankedFlag.quality.label}`
                                : route.rankedFlag.quality.source === 'size'
                                  ? `推算${route.rankedFlag.quality.label}`
                                  : route.rankedFlag.quality.label}
                            </span>
                          ) : null}
                          {!route.isDead && route.rankedFlag?.probeMs != null && (
                            <span className="shrink-0 text-[10px] text-zinc-400 tabular-nums">
                              {route.rankedFlag.probeMs}ms
                            </span>
                          )}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums">
                          <span className="text-zinc-400">{route.playableCount}集</span>
                          {route.isActive && <Check className="h-3.5 w-3.5 text-amber-400" />}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* JSON 解析接口 */}
              {(resolved?.availableParses?.length ?? 0) > 0 && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-3 py-2.5">
                  <span className="text-xs text-zinc-300">解析接口</span>
                  <select
                    value={selectedParseName}
                    onChange={e => setSelectedParseName(e.target.value)}
                    className="max-w-[60%] rounded-lg border border-white/10 bg-[#181a22] px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none"
                  >
                    <option value="" className="bg-zinc-900">
                      {resolved?.usedParseName ? `自动 (${resolved.usedParseName})` : '自动解析'}
                    </option>
                    {resolved!.availableParses!.map(pName => (
                      <option key={pName} value={pName} className="bg-zinc-900">
                        {pName}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          ) : (
            <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3 pb-[calc(1rem+env(safe-area-inset-bottom))] text-xs">
              {prevTargetIdx !== null && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheet(null);
                    goToEpisode(sourceIdx, prevTargetIdx);
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-white/[0.03] px-3.5 py-3 text-zinc-200 active:bg-white/10"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <SkipBack className="h-4 w-4 text-zinc-400" />
                    <span>播放上一集</span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-zinc-500" />
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setMobileSheet(null);
                  setShowSkipModal(true);
                }}
                className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-white/[0.03] px-3.5 py-3 text-zinc-200 active:bg-white/10"
              >
                <span className="inline-flex items-center gap-2.5">
                  <FastForward className="h-4 w-4 text-zinc-400" />
                  <span>跳过片头片尾 / 自动连播</span>
                </span>
                <span className="inline-flex items-center gap-1 text-zinc-400 tabular-nums">
                  <span>
                    {skipConfig.introSec > 0 || skipConfig.outroSec > 0
                      ? `${skipConfig.introSec > 0 ? formatDuration(skipConfig.introSec) : '0'}/${skipConfig.outroSec > 0 ? formatDuration(skipConfig.outroSec) : '0'}`
                      : skipConfig.autoNext
                        ? '连播已开'
                        : '设置'}
                  </span>
                  <ChevronRight className="h-4 w-4 text-zinc-500" />
                </span>
              </button>

              {activeUrl && !fatalError && !tvNative && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheet(null);
                    setStatsPanelOpen(v => !v);
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-white/[0.03] px-3.5 py-3 text-zinc-200 active:bg-white/10"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Activity className="h-4 w-4 text-zinc-400" />
                    <span>实时播放诊断（网速 / 解码）</span>
                  </span>
                  <span className="inline-flex items-center gap-1.5 text-[11px] font-mono text-zinc-400">
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        telemetry?.tone === 'bad'
                          ? 'bg-rose-400'
                          : telemetry?.tone === 'warn' || activeEngine === 'wasm'
                            ? 'bg-amber-400'
                            : 'bg-emerald-400'
                      }`}
                    />
                    <span>
                      {statsPanelOpen
                        ? '已展开'
                        : telemetry?.bufferIdleFull
                          ? '满缓'
                          : telemetry?.speedBps != null
                            ? formatSpeedBps(telemetry.speedBps)
                            : '查看'}
                    </span>
                  </span>
                </button>
              )}

              {isPortraitShow && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheet(null);
                    setPortraitOverride('portrait');
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-amber-400/25 bg-amber-400/10 px-3.5 py-3 text-amber-100 active:bg-amber-400/18"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Sparkles className="h-4 w-4 text-amber-300" />
                    <span>进入竖屏短剧剧场</span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-amber-300/70" />
                </button>
              )}

              {separateMobileNative && (
                <button
                  type="button"
                  onClick={toggleMobileAutoNative}
                  className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-white/[0.03] px-3.5 py-3 text-zinc-200 active:bg-white/10"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Tv className="h-4 w-4 text-zinc-400" />
                    <span>进入播放页自动唤起原生播放器</span>
                  </span>
                  <span className={mobileAutoNative ? 'text-emerald-300' : 'text-zinc-500'}>
                    {mobileAutoNative ? '已开启' : '已关闭'}
                  </span>
                </button>
              )}

              {(resolved?.availableParses?.length ?? 0) > 0 && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-3.5 py-2.5">
                  <span className="inline-flex items-center gap-2.5 text-zinc-200">
                    <SlidersHorizontal className="h-4 w-4 text-zinc-400" />
                    <span>解析接口</span>
                  </span>
                  <select
                    value={selectedParseName}
                    onChange={e => setSelectedParseName(e.target.value)}
                    className="max-w-[55%] rounded-lg border border-white/10 bg-[#181a22] px-2.5 py-1.5 text-xs text-zinc-100 focus:outline-none"
                  >
                    <option value="" className="bg-zinc-900">
                      {resolved?.usedParseName ? `自动 (${resolved.usedParseName})` : '自动解析'}
                    </option>
                    {resolved!.availableParses!.map(pName => (
                      <option key={pName} value={pName} className="bg-zinc-900">
                        {pName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {showExtensionAction && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheet(null);
                    setExtGuideOpen(true);
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-white/[0.03] px-3.5 py-3 text-zinc-200 active:bg-white/10"
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Download className="h-4 w-4 text-zinc-400" />
                    <span>{extNeedsUpdate ? `更新直连插件 v${extLatestVersion}` : '安装直连加速插件'}</span>
                  </span>
                  <ChevronRight className="h-4 w-4 text-zinc-500" />
                </button>
              )}

              {resolved?.rawUrl && (
                <div className="rounded-xl border border-white/8 bg-white/[0.03] p-3">
                  <div className="mb-2 text-[11px] text-zinc-400">外置播放器与视频直链</div>
                  <div className="flex flex-wrap gap-2">
                    {externalLinks.map(link => (
                      <a
                        key={link.name}
                        href={link.href}
                        title={link.hint}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#1b1e25] px-2.5 text-xs text-zinc-200 active:bg-white/10"
                      >
                        <span>{link.name.split(' ')[0]}</span>
                        <ExternalLink className="h-3 w-3 text-zinc-500" strokeWidth={1.5} />
                      </a>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        void copyTextToClipboard(resolved.rawUrl).then(ok => {
                          if (ok) {
                            setCopied(true);
                            setTimeout(() => setCopied(false), 2000);
                          } else {
                            setPlayerNotice('当前浏览器限制自动复制，请长按链接手动复制');
                          }
                        });
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-[#1b1e25] px-2.5 text-xs text-zinc-200 active:bg-white/10"
                    >
                      {copied ? (
                        <Check className="h-3.5 w-3.5 text-emerald-400" strokeWidth={1.5} />
                      ) : (
                        <Copy className="h-3.5 w-3.5 text-zinc-400" strokeWidth={1.5} />
                      )}
                      <span>{copied ? '已复制' : '复制直链'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </SwipeableSheet>
      )}

      {/* 手机端竖屏短剧底部抽屉（选集 30 集方格 + 工具/外置播放器，支持手势下拉关闭） */}
      {isPortraitTheater && (
        <SwipeableSheet
          open={showPortraitEpSheet}
          onClose={() => setShowPortraitEpSheet(false)}
          ariaLabel="短剧选集与工具"
          maxWidthClass="max-w-lg"
        >
          <div className="flex shrink-0 items-center justify-between border-b border-white/8 px-4 py-2.5">
            <div className="flex items-center gap-4">
              <button
                type="button"
                onClick={() => setMobileSheetTab('episodes')}
                className={`relative py-1 text-sm font-medium ${
                  mobileSheetTab === 'episodes' ? 'font-semibold text-white' : 'text-zinc-400'
                }`}
              >
                选集 ({portraitTotalCount})
                {mobileSheetTab === 'episodes' && (
                  <span className="absolute inset-x-0 -bottom-2.5 h-0.5 rounded-full bg-amber-400" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setMobileSheetTab('tools')}
                className={`relative py-1 text-sm font-medium ${
                  mobileSheetTab === 'tools' ? 'font-semibold text-white' : 'text-zinc-400'
                }`}
              >
                工具与外置
                {mobileSheetTab === 'tools' && (
                  <span className="absolute inset-x-0 -bottom-2.5 h-0.5 rounded-full bg-amber-400" />
                )}
              </button>
            </div>
            <div className="flex items-center gap-1.5">
              {routeItems.length > 1 && (
                <button
                  type="button"
                  onClick={switchToNextSource}
                  className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-200"
                >
                  <RefreshCw className="h-3 w-3" />
                  换线
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowPortraitEpSheet(false)}
                aria-label="关闭抽屉"
                className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {mobileSheetTab === 'episodes' ? (
            <div className="flex min-h-0 flex-1 flex-col p-4 pt-3">
              <p className="mb-2 truncate text-[11px] text-zinc-400">
                {tmdbMeta?.title || info.vod_name} · {siteName} · {activeRouteItem?.flag || currentSource?.flag}
              </p>
              <PortraitEpisodeGrid
                items={portraitEpCells}
                chunkSize={30}
                onSelect={idx => {
                  goToEpisode(sourceIdx, idx);
                  setShowPortraitEpSheet(false);
                }}
              />
            </div>
          ) : (
            <div className="flex-1 space-y-2 overflow-y-auto p-4 text-xs">
              {isDlnaSupported() && resolved?.rawUrl && (
                <button
                  type="button"
                  onClick={() => {
                    setShowPortraitEpSheet(false);
                    setShowDlnaModal(true);
                  }}
                  className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3.5 py-3 text-zinc-200"
                >
                  <span className="inline-flex items-center gap-2">
                    <Cast className="h-4 w-4 text-amber-300" />
                    DLNA 投屏
                  </span>
                  <span className="text-zinc-400">打开 ›</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setShowPortraitEpSheet(false);
                  setShowDanmakuModal(true);
                }}
                className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3.5 py-3 text-zinc-200"
              >
                <span className="inline-flex items-center gap-2">
                  <MessageSquareText className="h-4 w-4 text-amber-300" />
                  弹幕设置
                </span>
                <span className="text-zinc-400 tabular-nums">{danmakuItems.length} 条 ›</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPortraitEpSheet(false);
                  setShowSubtitleModal(true);
                }}
                className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3.5 py-3 text-zinc-200"
              >
                <span className="inline-flex items-center gap-2">
                  <Subtitles className="h-4 w-4 text-zinc-300" />
                  外挂字幕
                </span>
                <span className="text-zinc-400">搜索 / 挂载 ›</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPortraitEpSheet(false);
                  setShowSkipModal(true);
                }}
                className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3.5 py-3 text-zinc-200"
              >
                <span className="inline-flex items-center gap-2">
                  <FastForward className="h-4 w-4 text-zinc-300" />
                  跳过片头片尾 / 自动连播
                </span>
                <span className="text-zinc-400">{skipConfig.autoNext ? '连播已开 ›' : '设置 ›'}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowPortraitEpSheet(false);
                  setPortraitOverride('standard');
                }}
                className="flex w-full items-center justify-between rounded-xl border border-white/8 bg-[#1c1f28] px-3.5 py-3 text-zinc-200"
              >
                <span>切换回标准布局</span>
                <span className="text-zinc-400">切换 ›</span>
              </button>
              {resolved?.rawUrl && (
                <div className="rounded-xl border border-white/8 bg-[#1c1f28] p-3">
                  <p className="mb-2 text-[11px] text-zinc-400">外置播放器与直链</p>
                  <div className="flex flex-wrap gap-2">
                    {externalLinks.map(link => (
                      <a
                        key={link.name}
                        href={link.href}
                        className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-200"
                      >
                        {link.name}
                        <ExternalLink className="h-3 w-3 opacity-60" />
                      </a>
                    ))}
                    <button
                      type="button"
                      onClick={() => {
                        if (!resolved?.rawUrl) return;
                        void copyTextToClipboard(resolved.rawUrl).then(ok => {
                          if (ok) {
                            setCopied(true);
                            setTimeout(() => setCopied(false), 2000);
                          }
                        });
                      }}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-white/10 bg-white/[0.04] px-2.5 text-xs text-zinc-200"
                    >
                      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
                      {copied ? '已复制' : '复制直链'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </SwipeableSheet>
      )}

      {/* 播放页内跨站切换片源弹窗（手机端底部抽屉） */}
      {siteSwitcherModal}

      <SkipConfigModal
        open={showSkipModal}
        config={skipConfig}
        currentTime={currentProgressRef.current}
        duration={knownDurationRef.current}
        onClose={() => setShowSkipModal(false)}
        onSave={handleSaveSkipConfig}
      />

      <PanConfigModal
        open={showPanConfigModal}
        initialProvider={panDiagnosis.provider}
        currentFlag={currentSourceFlag}
        isAndroidJarSite={isAndroidJarSite}
        catNodeRunning={config?.catNodeRunning ?? true}
        onClose={() => setShowPanConfigModal(false)}
        onConfigured={() => {
          setShowPanConfigModal(false);
          triggerResolveRetry();
        }}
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
          autoDanmakuRef.current?.abort();
          setDanmakuItems(items);
          setDanmakuSourceLabel(label);
          setActiveDanmakuCandidateId(null);
          setDanmakuNotice(null);
        }}
        onClearDanmaku={() => {
          autoDanmakuRef.current?.abort();
          setDanmakuItems([]);
          setDanmakuSourceLabel(null);
          setActiveDanmakuCandidateId(null);
        }}
      />
      <SubtitleSearchModal
        open={showSubtitleModal}
        title={tmdbMeta?.title || info.vod_name}
        originalTitle={tmdbMeta?.originalTitle}
        fileName={currentEpisodeName}
        season={tmdbType === 'tv' ? tmdbSeason : undefined}
        episode={currentMatchedTmdbEp?.number}
        tmdbId={tmdbId ?? undefined}
        mediaType={tmdbType ?? undefined}
        imdbId={tmdbMeta?.imdbId}
        activeEngine={activeEngine}
        playerSubTracks={playerSubTracks}
        selectedSubTrackId={selectedSubTrackId}
        mountedSubs={mountedSubs}
        activeMountedUrl={activeMountedSubUrl}
        onClose={() => setShowSubtitleModal(false)}
        onSelectTrack={trackId => {
          setSubSelectRequest(prev => ({ id: trackId, nonce: (prev?.nonce ?? 0) + 1 }));
          if (trackId < 0) {
            setActiveMountedSubUrl(null);
          } else {
            const matched = playerSubTracks.find(t => t.id === trackId);
            setActiveMountedSubUrl(matched?.externalUrl ?? null);
          }
        }}
        onMountSubtitle={sub => {
          const targetUrl = sub.proxyUrl || sub.url;
          setMountedSubs(prev =>
            prev.some(s => (s.proxyUrl || s.url) === targetUrl) ? prev : [...prev, sub],
          );
          setActiveMountedSubUrl(targetUrl);
        }}
      />
      <ExtensionGuideModal
        open={extGuideOpen}
        mode={extNeedsUpdate ? 'update' : 'install'}
        currentVersion={extVersion}
        onClose={() => setExtGuideOpen(false)}
        onRecheck={recheckExtension}
        onVerified={() => {
          setNeedsExtension(false);
          triggerResolveRetry();
        }}
      />
      <DlnaCastModal
        open={showDlnaModal}
        streamUrl={resolved?.rawUrl || ''}
        headers={resolved?.rawHeaders}
        title={[tmdbMeta?.title || info.vod_name, currentEpisodeDisplay].filter(Boolean).join(' - ')}
        positionSec={Math.floor(currentProgressRef.current || initialTime || 0)}
        activeDevice={activeCastDevice}
        forceProxy={dlnaForceProxy}
        onChangeForceProxy={setDlnaForceProxy}
        onClose={() => setShowDlnaModal(false)}
        onCastSuccess={(device, proxyMode) => {
          lastCastEpKeyRef.current = currentEpKey;
          setActiveCastDevice(device);
          setActiveCastProxyMode(proxyMode);
          pauseLocalVideos();
          setPlayerNotice(
            `已投屏至「${device.name}」（${proxyMode === 'lan_proxy' ? '本机局域网中继' : '电视直连'}）`,
          );
        }}
        onStopCast={handleStopDlnaCast}
      />
    </div>
  );
}
