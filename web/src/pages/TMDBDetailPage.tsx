import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Check,
  Clock,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Search,
  Smartphone,
  Sparkles,
  User,
  X,
} from 'lucide-react';
import { api, tmdbImageUrl } from '../lib/api';
import {
  cancelHoverIntent,
  prefetchPersonDetail,
  preloadRouteChunk,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { isMobileDevice, useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import { formatDuration } from '../lib/player';
import { getTmdbWorkKey, tmdbScanManager } from '../lib/tmdbScanManager';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { buildWatchStatusIndex, lookupWatchFavorite } from '../lib/watchStatus';
import {
  buildSmartSearchVariants,
  checkEpisodeMismatch,
  checkMediaTypeMismatch,
  extractOverflowEpisodeNumber,
  getEffectiveVodName,
  groupEpisodesByTmdb,
  isEpisodeSeasonMismatch,
  matchEpisodeRef,
  matchSource,
  shouldNumberByOrder,
  verifyResolvedSourceMatch,
  type SourceMatchResult,
  type SourceMatchTarget,
} from '../lib/tmdbMatcher';
import {
  buildRankContext,
  compareRankedSources,
  evaluateSourceRank,
  isHardSourceMismatch,
  type RankedFlag,
  type SourceRankMeta,
  type SourceSortMode,
} from '../lib/sourceRanking';
import {
  getCachedRouteProbe,
  makeRouteProbeKey,
  setCachedRouteProbe,
  type HlsProbeResult,
} from '../lib/clientHlsProbe';
import { EpisodeShelf, TMDBPlaceholderShelf } from '../components/EpisodeShelf';
import { MultiRatingBar } from '../components/MultiRatingBar';
import { SlidingTabs } from '../components/SlidingTabs';
import { SwipeableSheet } from '../components/SwipeableSheet';
import { TvScheduleStatusPill, TvScheduleStrip } from '../components/TvScheduleBanner';
import { WatchStatusControl } from '../components/WatchStatusControl';
import { navigateBackWithPosterTransition } from '../lib/viewTransition';
import { computeTvSeasonSchedule } from '../lib/tvSchedule';
import type {
  ConfigSummary,
  FavoriteItem,
  MovieItem,
  TMDBMediaType,
  TMDBSearchItem,
  VodInfo,
  WatchHistoryItem,
  WatchStatus,
} from '../lib/types';

const EMPTY_CANDIDATES: MovieItem[] = [];
const EMPTY_PROGRESS = { finished: 0, total: 0 };
const AUTO_PROBE_CLOSED_LIMIT = 8;
const AUTO_PROBE_OPEN_LIMIT = 24;
const AUTO_PROBE_POSSIBLE_LIMIT = 6;
const PICKER_INITIAL_SURE_LIMIT = 36;
const PICKER_INITIAL_POSSIBLE_LIMIT = 16;

interface RouterState {
  searchItem?: TMDBSearchItem;
  candidates?: MovieItem[];
  searchedAllSites?: boolean;
  preferSource?: {
    siteKey: string;
    siteName: string;
    info: VodInfo;
  };
}

interface ResolvedVodSource {
  id: string;
  siteKey: string;
  siteName: string;
  vodInfo: VodInfo;
  match: SourceMatchResult;
  rank: SourceRankMeta;
}

const SORT_MODE_OPTIONS: Array<{ value: SourceSortMode; label: string; hint: string }> = [
  { value: 'balanced', label: '综合推荐', hint: '置顶 › 集数完整 › 网盘(按体积) › 256KB实测清晰度 › 健康速度' },
  { value: 'direct', label: '直链秒播', hint: '非网盘直链 › 集数完整 › 256KB实测画质 › 实测速度' },
  { value: 'pan', label: '网盘优先', hint: '夸克 › 百度 › UC › 单集体积推算清晰度' },
  { value: 'quality', label: '清晰度优先', hint: '256KB实测/网盘体积推算清晰度 › 码率体积 › 完整度' },
  { value: 'episodes', label: '集数最全', hint: '正片完整度 › 总条目数 › 网盘' },
];

function formatFlagHint(rf: RankedFlag): string | null {
  if (rf.isDead) return '失效';
  const parts: string[] = [];
  if (rf.quality.label) {
    if (rf.quality.source === 'probe') {
      parts.push(`实测${rf.quality.label}`);
    } else if (rf.quality.source === 'size') {
      parts.push(`推算${rf.quality.label}`);
    } else {
      parts.push(rf.quality.label);
    }
  }
  if (rf.quality.sizeLabel) {
    parts.push(rf.quality.sizeLabel);
  }
  if (rf.durationMismatch) {
    parts.push(rf.durationMismatch.shortLabel);
  } else if (rf.probe?.ok && rf.probe.durationSec && rf.probe.durationSec >= 60) {
    parts.push(`${Math.round(rf.probe.durationSec / 60)}分`);
  }
  if (rf.probeMs !== null) {
    parts.push(`${rf.probeMs}ms`);
  }
  return parts.length > 0 ? parts.join('·') : null;
}

function formatRelativeTime(ts: number | null): string {
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

const EMPTY_KEYWORDS: string[] = [];

export function TMDBDetailPage() {
  const { mediaType: rawType = 'tv', id: rawId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const mediaType: TMDBMediaType = rawType === 'movie' ? 'movie' : 'tv';
  const tmdbId = Number.parseInt(rawId, 10);
  const rawSeasonParam = searchParams.get('season');
  const preferSiteParam = searchParams.get('preferSite') || '';
  const preferVodParam = searchParams.get('preferVod') || '';

  const state = (location.state ?? {}) as RouterState;

  // 观影清单与历史状态（复用 SWR 持久缓存，首帧即知续播季数与追剧状态）
  const cachedFavs = readSwrCache<{
    items: FavoriteItem[];
    counts: Record<WatchStatus, number>;
  }>('home:favorites');
  const { data: favData } = useQuery({
    queryKey: ['favorites'],
    queryFn: wrapSwrQuery('home:favorites', () => api.getFavorites()),
    staleTime: 30_000,
    initialData: cachedFavs?.data,
    initialDataUpdatedAt: cachedFavs?.savedAt,
  });
  const cachedHistory = readSwrCache<{ items: WatchHistoryItem[] }>('home:history:v2');
  const { data: historyData } = useQuery({
    queryKey: ['history'],
    queryFn: wrapSwrQuery('home:history:v2', api.getHistory),
    staleTime: 15_000,
    initialData: cachedHistory?.data,
    initialDataUpdatedAt: cachedHistory?.savedAt,
  });

  const watchStatusIndex = useMemo(
    () => buildWatchStatusIndex(favData?.items ?? []),
    [favData?.items],
  );

  const tmdbHistory = useMemo(() => {
    if (!Number.isFinite(tmdbId)) return null;
    return (
      historyData?.items.find(h => h.tmdbType === mediaType && h.tmdbId === tmdbId) ?? null
    );
  }, [historyData?.items, mediaType, tmdbId]);

  const tmdbFavoriteById = useMemo(
    () =>
      Number.isFinite(tmdbId)
        ? lookupWatchFavorite(watchStatusIndex, { tmdbType: mediaType, tmdbId })
        : null,
    [watchStatusIndex, mediaType, tmdbId],
  );

  const defaultSeason =
    mediaType === 'tv'
      ? Math.max(1, tmdbHistory?.tmdbSeason ?? tmdbFavoriteById?.tmdbSeason ?? 1)
      : 1;
  const season =
    mediaType === 'tv'
      ? rawSeasonParam
        ? Math.max(1, Number.parseInt(rawSeasonParam, 10) || 1)
        : defaultSeason
      : 1;
  const seasonKey = mediaType === 'tv' ? String(season) : '0';

  const {
    data: tmdbRes,
    isLoading: tmdbLoading,
    error: tmdbError,
  } = useQuery({
    queryKey: ['tmdb', 'detail', mediaType, tmdbId, season],
    queryFn: () => api.tmdbDetail(mediaType, tmdbId, season),
    enabled: Number.isFinite(tmdbId),
    staleTime: 10 * 60_000,
  });

  const cachedConfigSummary = readSwrCache<ConfigSummary>('config:summary');
  const { data: configData } = useQuery({
    queryKey: ['config', 'summary'],
    queryFn: wrapSwrQuery('config:summary', api.getConfigSummary),
    staleTime: 60_000,
    initialData: cachedConfigSummary?.data,
    initialDataUpdatedAt: cachedConfigSummary?.savedAt,
  });
  const { data: siteHealthData } = useQuery({
    queryKey: ['sites', 'health'],
    queryFn: () => api.getSiteHealth(),
    staleTime: 60_000,
  });

  const pinnedKeysSet = useMemo(
    () => new Set<string>(configData?.pinnedSiteKeys ?? []),
    [configData?.pinnedSiteKeys],
  );
  const healthRecords = siteHealthData?.records;

  // 256KB 媒体头多节点实测结果（覆盖 HLS + MP4 + token 线路；按 siteKey\0flag\0url 索引）
  const [hlsProbes, setHlsProbes] = useState<Map<string, HlsProbeResult>>(() => new Map());
  const [probingSiteKeys, setProbingSiteKeys] = useState<Set<string>>(() => new Set());

  const meta = tmdbRes?.metadata ?? null;
  useDocumentTitle(meta?.title || state.searchItem?.title || undefined);

  // 绑定全局后台检索会话（返回或切页后检索、拉详情、写缓存均在后台继续，重进秒接管进度）
  const workKey = Number.isFinite(tmdbId) ? getTmdbWorkKey(mediaType, tmdbId) : '';
  const scanSnap = useSyncExternalStore(
    useCallback(
      cb => (workKey ? tmdbScanManager.subscribeWork(workKey, cb) : () => {}),
      [workKey],
    ),
    useCallback(
      () => (workKey ? tmdbScanManager.getSnapshot(workKey) : null),
      [workKey],
    ),
  );

  const { data: expandInfo } = useQuery({
    queryKey: ['tmdb', 'expand-info'],
    queryFn: api.getTmdbExpandInfo,
    staleTime: 60_000,
  });

  const cacheHydrated = scanSnap?.cacheHydrated ?? false;
  const lastSearchDate = scanSnap?.lastSearchDate ?? null;
  const cachedSiteCount = scanSnap?.siteCount ?? 0;
  const allCandidates = scanSnap?.candidates ?? EMPTY_CANDIDATES;
  const hasSearchedSites = scanSnap?.hasSearchedSites ?? false;
  const searchingSites = scanSnap?.searchingSites ?? false;
  const activeScanMode = scanSnap?.activeScanMode ?? null;
  const searchProgress = scanSnap?.searchProgress ?? EMPTY_PROGRESS;
  const searchTier = scanSnap?.searchTier ?? 'full';
  const remainingSites = scanSnap?.remainingSites ?? 0;
  const skippedCooldownSites = scanSnap?.skippedCooldownSites ?? 0;
  const customSearchQuery = scanSnap?.customKeyword ?? null;
  const extraMatchedKeywords = scanSnap?.extraMatchedKeywords ?? EMPTY_KEYWORDS;
  const detailCacheVersion = scanSnap?.detailCacheVersion ?? 0;
  const loadingDetails = (scanSnap?.loadingDetailBatches ?? 0) > 0;
  const jarSupplementPhase = scanSnap?.jarPhase ?? 'idle';
  const jarSupplementProgress = scanSnap?.jarProgress ?? EMPTY_PROGRESS;
  const jarSupplementMsg = scanSnap?.jarMsg ?? null;
  const expandMsg = scanSnap?.expandMsg ?? null;

  // 选中的片源与线路（selectedFlagIdx 为 null 时自动取排序最佳线路）
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedFlagIdx, setSelectedFlagIdx] = useState<number | null>(null);
  const [selectionOrigin, setSelectionOrigin] = useState<'manual' | 'restored' | null>(null);
  const [sourceSortMode, setSourceSortMode] = useState<SourceSortMode>('balanced');

  // 弹窗状态
  const [showSourcePicker, setShowSourcePicker] = useState(false);
  const [showAllPickerSources, setShowAllPickerSources] = useState(false);
  const [showKeywordModal, setShowKeywordModal] = useState(false);
  const [keywordDraft, setKeywordDraft] = useState('');
  const [togglingFav, setTogglingFav] = useState(false);
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const keywordBackdropDownRef = useRef(false);

  useBodyScrollLock(showSourcePicker || showKeywordModal);
  useEscapeKey(showSourcePicker, () => setShowSourcePicker(false));
  useEscapeKey(showKeywordModal, () => setShowKeywordModal(false));

  useEffect(() => {
    if (!showSourcePicker) setShowAllPickerSources(false);
  }, [showSourcePicker, seasonKey, sourceSortMode]);

  // 单集手动对应 & AI 匹配
  const [episodeOverrides, setEpisodeOverrides] = useState<Record<string, string>>({});
  const [aiMatches, setAiMatches] = useState<Record<string, string>>({});
  const [isAiMatching, setIsAiMatching] = useState(false);

  // Android JAR 站点状态查询
  const { data: jarBridgeStatus } = useQuery({
    queryKey: ['jar-bridge', 'status'],
    queryFn: () => api.getJarBridgeStatus(),
    staleTime: 30_000,
    retry: false,
  });

  const preferKey = state.preferSource
    ? `${state.preferSource.siteKey}|${state.preferSource.info.vod_id}`
    : preferSiteParam && preferVodParam
      ? `${preferSiteParam}|${preferVodParam}`
      : null;

  // 第一步：进入作品时若后台已有进行中/已缓存会话则无损接管，否则从服务端读取持久化缓存
  useEffect(() => {
    if (!Number.isFinite(tmdbId)) return;
    tmdbScanManager.ensureHydrated({
      mediaType,
      tmdbId,
      season,
      title: state.searchItem?.title,
      routeCandidates: state.candidates,
      searchedAllSites: state.searchedAllSites,
      preferSource: state.preferSource,
      preferKey,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaType, tmdbId]);

  // 切季时恢复该季上次选中的站点和线路（优先响应 /detail 重定向传入的 preferSource / preferSite）
  useEffect(() => {
    if (state.preferSource) {
      setSelectedSourceId(`${state.preferSource.siteKey}|${state.preferSource.info.vod_id}`);
      setSelectedFlagIdx(null);
      setSelectionOrigin('manual');
      return;
    }
    if (preferSiteParam && preferVodParam) {
      setSelectedSourceId(`${preferSiteParam}|${preferVodParam}`);
      setSelectedFlagIdx(null);
      setSelectionOrigin('manual');
      return;
    }
    const savedSel = workKey
      ? tmdbScanManager.getSavedEntry(workKey)?.selectedBySeason?.[seasonKey]
      : undefined;
    if (savedSel) {
      setSelectedSourceId(savedSel.sourceId);
      setSelectedFlagIdx(savedSel.flagIdx);
      setSelectionOrigin('restored');
    } else if (
      tmdbHistory &&
      (mediaType === 'movie' || !tmdbHistory.tmdbSeason || tmdbHistory.tmdbSeason === season)
    ) {
      setSelectedSourceId(`${tmdbHistory.siteKey}|${tmdbHistory.vodId}`);
      setSelectedFlagIdx(tmdbHistory.sourceIndex);
      setSelectionOrigin('restored');
    } else {
      setSelectedSourceId(null);
      setSelectedFlagIdx(null);
      setSelectionOrigin(null);
    }
  }, [workKey, seasonKey, cacheHydrated, preferSiteParam, preferVodParam, state.preferSource, tmdbHistory, mediaType, season]);

  const buildMatchTitles = useCallback(
    (customKw?: string | null): string[] => {
      if (!meta) return customKw?.trim() ? [customKw.trim()] : [];
      const currentSeasonName =
        meta.mediaType === 'tv'
          ? meta.seasons.find(s => s.number === season)?.name?.trim()
          : undefined;
      const isGenericSeasonName = Boolean(
        currentSeasonName &&
          /^(?:第\s*[0-9一二三四五六七八九十两]+\s*季|season\s*\d+|s\d+)$/i.test(currentSeasonName),
      );
      const rawList = [
        meta.title,
        meta.originalTitle,
        ...(meta.alternativeTitles ?? []),
        !isGenericSeasonName ? currentSeasonName : undefined,
        customKw,
        ...extraMatchedKeywords,
      ];
      const seen = new Set<string>();
      const out: string[] = [];
      for (const item of rawList) {
        const t = item?.trim();
        if (!t) continue;
        const lower = t.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        out.push(t);
      }
      return out;
    },
    [meta, season, extraMatchedKeywords],
  );

  const matchTarget = useMemo<SourceMatchTarget | null>(() => {
    if (!meta) return null;
    const titles = buildMatchTitles(customSearchQuery);
    const yearNum = meta.releaseDate ? Number.parseInt(meta.releaseDate.slice(0, 4), 10) : null;
    return {
      mediaType: meta.mediaType,
      titles,
      season: meta.mediaType === 'tv' ? season : null,
      year: yearNum && Number.isFinite(yearNum) ? yearNum : null,
      episodeCount: meta.episodeCount ?? (meta.episodes.length > 0 ? meta.episodes.length : null),
      episodeNames: meta.episodes.map(e => e.name).filter((n): n is string => Boolean(n)),
      customKeyword: customSearchQuery?.trim() || undefined,
    };
  }, [meta, season, customSearchQuery, buildMatchTitles]);

  const activeKeyword = customSearchQuery ?? meta?.title ?? state.searchItem?.title ?? '';

  const smartSearchVariants = useMemo(
    () => buildSmartSearchVariants(meta ?? null, season, activeKeyword),
    [meta, season, activeKeyword],
  );

  // 同步当前季、TMDB 元数据与匹配目标到后台管理器（切季会自动补拉该季详情并缓存，且不中断正在进行的检索）
  useEffect(() => {
    if (!Number.isFinite(tmdbId) || !cacheHydrated) return;
    tmdbScanManager.syncContext({
      mediaType,
      tmdbId,
      season,
      title: meta?.title || state.searchItem?.title || '',
      keyword: activeKeyword,
      matchTarget,
      meta,
      preferKey,
    });
  }, [mediaType, tmdbId, cacheHydrated, season, meta, state.searchItem?.title, activeKeyword, matchTarget, preferKey]);

  // 第二步：只有在服务端无缓存且后台未在检索时才自动发起全站流式检索（组件卸载不会取消）
  useEffect(() => {
    if (!cacheHydrated || !activeKeyword || !matchTarget || hasSearchedSites || searchingSites) return;
    tmdbScanManager.startFullScan({
      mediaType,
      tmdbId,
      season,
      title: meta?.title || state.searchItem?.title || activeKeyword,
      keyword: activeKeyword,
      customKeyword: customSearchQuery,
      matchTarget,
      meta,
      reset: false,
    });
  }, [
    cacheHydrated,
    activeKeyword,
    matchTarget,
    hasSearchedSites,
    searchingSites,
    mediaType,
    tmdbId,
    season,
    meta,
    state.searchItem?.title,
    customSearchQuery,
  ]);

  // 过滤匹配当前季的候选站点（精准匹配排最前）
  const seasonCandidates = useMemo(() => {
    if (!matchTarget) return [] as Array<{ movie: MovieItem; match: SourceMatchResult }>;
    const list: Array<{ movie: MovieItem; match: SourceMatchResult }> = [];
    const seen = new Set<string>();
    for (const movie of allCandidates) {
      if (!movie.sourceKey) continue;
      const key = `${movie.sourceKey}|${movie.vod_id}`;
      if (seen.has(key)) continue;
      let m = matchSource(movie.vod_name, movie.vod_year, matchTarget);
      if (!m && preferKey && key === preferKey) {
        m = { confidence: 'sure', reason: null };
      }
      if (!m) continue;
      seen.add(key);
      list.push({ movie, match: m });
    }
    return list.sort(
      (a, b) => (a.match.confidence === 'sure' ? -1 : 1) - (b.match.confidence === 'sure' ? -1 : 1),
    );
  }, [allCandidates, matchTarget, preferKey]);

  const rankContext = useMemo(
    () =>
      buildRankContext(mediaType, meta, {
        pinnedKeys: pinnedKeysSet,
        healthRecords,
        hlsProbes,
      }),
    [mediaType, meta, pinnedKeysSet, healthRecords, hlsProbes],
  );

  // 当前季全部可用片源（含集数复查、非影视降权、以及集数完整度/网盘/清晰度综合排序）
  const resolvedSources = useMemo<ResolvedVodSource[]>(() => {
    void detailCacheVersion;
    if (!matchTarget || !workKey) return [];
    const detailCache = tmdbScanManager.getDetailCache(workKey);
    if (!detailCache) return [];
    const list: ResolvedVodSource[] = [];
    for (const { movie, match } of seasonCandidates) {
      const id = `${movie.sourceKey}|${movie.vod_id}`;
      const cached = detailCache.get(id);
      if (!cached || cached.info.sources.length === 0) continue;

      const detailMatch = verifyResolvedSourceMatch(cached.info, match, matchTarget, {
        isPreferKey: Boolean(preferKey && id === preferKey),
      });
      if (!detailMatch) continue;

      const rank = evaluateSourceRank(
        cached.siteKey,
        cached.siteName,
        cached.info,
        rankContext,
        sourceSortMode,
      );

      const maxEp = Math.max(0, ...cached.info.sources.map(s => s.episodes.length));
      const mismatch = checkEpisodeMismatch(maxEp, matchTarget);
      const mediaTypeMismatch = checkMediaTypeMismatch(cached.info, matchTarget);
      const durReason = rank.durationMismatchReason;
      const effectiveMediaMismatch =
        mediaTypeMismatch === '疑似电影版' && durReason?.startsWith('疑似电影版')
          ? null
          : mediaTypeMismatch;
      const reasons = [
        detailMatch.reason,
        mismatch,
        effectiveMediaMismatch,
        durReason,
        rank.isExtraOnly ? '仅预告/花絮' : null,
        rank.isNonVideo ? '非影视站点' : null,
        rank.isShortDramaMismatch ? '短剧/漫剧站点' : null,
      ].filter((r): r is string => Boolean(r));
      const finalMatch: SourceMatchResult =
        reasons.length > 0
          ? {
              confidence: 'possible',
              reason: reasons.join(' · '),
            }
          : detailMatch;

      list.push({
        id,
        siteKey: cached.siteKey,
        siteName: cached.siteName,
        vodInfo: cached.info,
        match: finalMatch,
        rank,
      });
    }

    return list.sort((a, b) =>
      compareRankedSources(
        { confidence: a.match.confidence, rank: a.rank },
        { confidence: b.match.confidence, rank: b.rank },
        sourceSortMode,
      ),
    );
  }, [seasonCandidates, matchTarget, workKey, detailCacheVersion, rankContext, sourceSortMode]);

  const sureSources = useMemo(
    () => resolvedSources.filter(s => s.match.confidence === 'sure'),
    [resolvedSources],
  );

  const possibleSources = useMemo(
    () => resolvedSources.filter(s => s.match.confidence === 'possible'),
    [resolvedSources],
  );

  const isFindingSources = !cacheHydrated || searchingSites || loadingDetails;

  // 自动选用最佳片源（跳过非影视站点与年份/时长/形态明确错版源，优先取排序最佳线路）
  const cachedSource = useMemo(() => {
    if (selectedSourceId) {
      const hit = resolvedSources.find(s => s.id === selectedSourceId);
      if (hit) {
        if (selectionOrigin === 'manual' || !isHardSourceMismatch(hit.match.reason, hit.rank)) {
          return hit;
        }
      }
    }
    if (preferSiteParam) {
      const bySite = resolvedSources.find(s => s.siteKey === preferSiteParam);
      if (bySite) return bySite;
    }
    if (sureSources.length > 0) return sureSources[0];
    if (!isFindingSources && resolvedSources.length > 0) {
      const safeFallback = resolvedSources.find(
        s => !isHardSourceMismatch(s.match.reason, s.rank),
      );
      return safeFallback ?? null;
    }
    return null;
  }, [
    selectedSourceId,
    selectionOrigin,
    preferSiteParam,
    resolvedSources,
    sureSources,
    isFindingSources,
  ]);

  // 综艺的片源快照可能比 TMDB 少最新的特别篇，与播放页共用当前站点的实时详情。
  const siteKey = cachedSource?.siteKey;
  const vodId = cachedSource?.vodInfo.vod_id;
  const refreshVariety = Boolean(
    siteKey && vodId && mediaType === 'tv' && meta?.genreIds?.includes(10764) &&
    meta.specials.length && cachedSource.vodInfo.sources.some(
      s => s.episodes.length < meta.episodes.length + meta.specials.length,
    ),
  );
  const { data: liveDetail } = useQuery({
    queryKey: ['spider', 'detail', siteKey, vodId, mediaType, tmdbId, season],
    queryFn: () => api.spiderDetail(siteKey!, vodId!, { tmdbType: mediaType, tmdbId, season }),
    enabled: refreshVariety,
    staleTime: 60_000,
    retry: false,
  });
  const activeVodSource = useMemo(() => {
    if (!refreshVariety || !cachedSource || !liveDetail?.info.sources.length) return cachedSource;
    const vodInfo = liveDetail.info;
    // 线路索引用于续播，避免换成顺序不同或缺失线路的详情。
    if (!cachedSource.vodInfo.sources.every((s, i) =>
      vodInfo.sources[i]?.flag === s.flag && vodInfo.sources[i].episodes.length >= s.episodes.length
    )) return cachedSource;
    return {
      ...cachedSource,
      vodInfo,
      rank: evaluateSourceRank(cachedSource.siteKey, cachedSource.siteName, vodInfo, rankContext, sourceSortMode),
    };
  }, [cachedSource, refreshVariety, liveDetail, rankContext, sourceSortMode]);

  const mergeRouteProbes = useCallback(
    (items: Array<{ siteKey: string; flag: string; url: string; probe: HlsProbeResult }>) => {
      if (items.length === 0) return;
      for (const item of items) {
        setCachedRouteProbe(item.siteKey, item.flag, item.url, item.probe);
      }
      setHlsProbes(prev => {
        let changed = false;
        const next = new Map(prev);
        for (const item of items) {
          const key = makeRouteProbeKey(item.siteKey, item.flag, item.url);
          const cur = next.get(key);
          if (!cur || cur.probedAt !== item.probe.probedAt) {
            next.set(key, item.probe);
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    },
    [],
  );

  const probeSiteAllRoutes = useCallback(
    async (src: ResolvedVodSource) => {
      const routes = src.rank.rankedFlags
        .filter(rf => !rf.pan)
        .map(rf => ({
          flag: rf.source.flag,
          url: rf.source.episodes[0]?.url?.trim() ?? '',
        }))
        .filter(r => r.url.length > 0)
        .slice(0, 10);
      if (routes.length === 0) return;
      setProbingSiteKeys(prev => {
        const next = new Set(prev);
        next.add(src.siteKey);
        return next;
      });
      try {
        const res = await api.probeSpiderRoutes([
          { siteKey: src.siteKey, siteName: src.siteName, routes },
        ]);
        mergeRouteProbes(res.results ?? []);
      } catch {
        // ignore probe error
      } finally {
        setProbingSiteKeys(prev => {
          if (!prev.has(src.siteKey)) return prev;
          const next = new Set(prev);
          next.delete(src.siteKey);
          return next;
        });
      }
    },
    [mergeRouteProbes],
  );

  // 按优先级收敛自动 256KB 实测队列：默认仅测当前片源及前 8 个高优站点，展开切换片源弹窗后再扩测前 24 个（避免百站综艺连续发几十批请求反复重绘）
  const activeVodSourceId = activeVodSource?.id ?? null;
  const probeSiteTargets = useMemo(() => {
    const out: Array<{
      siteKey: string;
      siteName: string;
      routes: Array<{ flag: string; url: string }>;
      priority: number;
    }> = [];
    const seenSites = new Set<string>();

    const collectSite = (src: ResolvedVodSource, basePriority: number, orderBonus: number) => {
      if (src.rank.isNonVideo || seenSites.has(src.siteKey)) return;
      const panFlagIdxSet = new Set<number>();
      let hasCompleteNonPan = false;
      for (const rf of src.rank.rankedFlags) {
        if (rf.pan) {
          panFlagIdxSet.add(rf.flagIdx);
        } else if (rf.completeness.isComplete) {
          hasCompleteNonPan = true;
        }
      }
      // 按原始 vodInfo.sources 顺序取线路，确保批次返回引发重排时队列 key 保持稳定不中断
      const routes: Array<{ flag: string; url: string }> = [];
      src.vodInfo.sources.forEach((s, idx) => {
        if (panFlagIdxSet.has(idx)) return;
        const url = s.episodes[0]?.url?.trim() ?? '';
        if (!url) return;
        routes.push({ flag: s.flag, url });
      });
      const sliced = routes.slice(0, 8);
      if (sliced.length === 0) return;
      seenSites.add(src.siteKey);
      const isActivePick = activeVodSourceId !== null && src.id === activeVodSourceId;
      const isExplicitPick =
        (selectedSourceId !== null && src.id === selectedSourceId) ||
        (Boolean(preferSiteParam) && src.siteKey === preferSiteParam);
      const pri =
        basePriority +
        (isActivePick ? 20_000 : 0) +
        (isExplicitPick ? 10_000 : 0) +
        (src.rank.isPinned ? 200 : 0) +
        (hasCompleteNonPan ? 100 : 0) +
        orderBonus +
        src.rank.healthScore;
      out.push({ siteKey: src.siteKey, siteName: src.siteName, routes: sliced, priority: pri });
    };

    if (activeVodSource) {
      collectSite(activeVodSource, 2_000, 100);
    }
    sureSources.forEach((src, idx) => {
      collectSite(src, 1_000, Math.max(0, 60 - idx));
    });
    if (showSourcePicker) {
      possibleSources.slice(0, AUTO_PROBE_POSSIBLE_LIMIT).forEach((src, idx) => {
        collectSite(src, 0, Math.max(0, 20 - idx));
      });
    }

    out.sort((a, b) => b.priority - a.priority || a.siteKey.localeCompare(b.siteKey));
    const maxAutoSites = showSourcePicker ? AUTO_PROBE_OPEN_LIMIT : AUTO_PROBE_CLOSED_LIMIT;
    return out.slice(0, maxAutoSites);
  }, [
    activeVodSource,
    activeVodSourceId,
    sureSources,
    possibleSources,
    showSourcePicker,
    selectedSourceId,
    preferSiteParam,
  ]);

  const probeTargetsKey = useMemo(
    () =>
      probeSiteTargets
        .map(
          t =>
            `${t.siteKey}\u0001${t.siteName}\u0001${t.routes.map(r => `${r.flag}\u0002${r.url}`).join('\u0003')}`,
        )
        .join('\n'),
    [probeSiteTargets],
  );

  const probeOverallProgress = useMemo(() => {
    const total = probeSiteTargets.length;
    if (total === 0) return { done: 0, total: 0 };
    let done = 0;
    for (const t of probeSiteTargets) {
      const allCached = t.routes.every(r => {
        const key = makeRouteProbeKey(t.siteKey, r.flag, r.url);
        return hlsProbes.has(key) || getCachedRouteProbe(t.siteKey, r.flag, r.url) !== null;
      });
      if (allCached) done += 1;
    }
    return { done, total };
  }, [probeSiteTargets, hlsProbes]);

  useEffect(() => {
    if (!probeTargetsKey) return;
    const parsedTargets = probeTargetsKey
      .split('\n')
      .filter(Boolean)
      .map(line => {
        const [siteKey, siteName, rawRoutes = ''] = line.split('\u0001');
        const routes = rawRoutes
          .split('\u0003')
          .filter(Boolean)
          .map(pair => {
            const [flag, url] = pair.split('\u0002');
            return { flag: flag ?? '', url: url ?? '' };
          })
          .filter(r => r.url.length > 0);
        return { siteKey, siteName, routes };
      })
      .filter(t => t.routes.length > 0);
    if (parsedTargets.length === 0) return;

    let cancelled = false;
    const immediateHits: Array<{ siteKey: string; flag: string; url: string; probe: HlsProbeResult }> = [];
    const pendingTargets: Array<{
      siteKey: string;
      siteName: string;
      routes: Array<{ flag: string; url: string }>;
    }> = [];

    for (const target of parsedTargets) {
      const uncachedRoutes: Array<{ flag: string; url: string }> = [];
      for (const r of target.routes) {
        const hit = getCachedRouteProbe(target.siteKey, r.flag, r.url);
        if (hit) {
          immediateHits.push({ siteKey: target.siteKey, flag: r.flag, url: r.url, probe: hit });
        } else {
          uncachedRoutes.push(r);
        }
      }
      if (uncachedRoutes.length > 0) {
        pendingTargets.push({
          siteKey: target.siteKey,
          siteName: target.siteName,
          routes: uncachedRoutes,
        });
      }
    }

    if (immediateHits.length > 0) {
      mergeRouteProbes(immediateHits);
    }
    if (pendingTargets.length === 0) return;

    const timer = window.setTimeout(() => {
      if (cancelled) return;
      void (async () => {
        const batches: Array<typeof pendingTargets> = [];
        if (pendingTargets.length > 0) {
          batches.push([pendingTargets[0]]);
        }
        for (let i = 1; i < pendingTargets.length; i += 2) {
          batches.push(pendingTargets.slice(i, i + 2));
        }

        for (let bi = 0; bi < batches.length; bi += 1) {
          if (cancelled) return;
          const batch = batches[bi];
          const keys = batch.map(b => b.siteKey);
          setProbingSiteKeys(prev => {
            const next = new Set(prev);
            for (const k of keys) next.add(k);
            return next;
          });
          try {
            const res = await api.probeSpiderRoutes(batch);
            if (!cancelled) {
              mergeRouteProbes(res.results ?? []);
            }
          } catch {
            // 单批失败不影响后续站点继续顺序探测
          } finally {
            setProbingSiteKeys(prev => {
              const next = new Set(prev);
              for (const k of keys) next.delete(k);
              return next;
            });
          }
          if (!cancelled && bi + 1 < batches.length) {
            await new Promise(resolve => window.setTimeout(resolve, 120));
          }
        }
      })();
    }, 260);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [probeTargetsKey, mergeRouteProbes]);

  const effectiveFlagIdx =
    selectedFlagIdx !== null && activeVodSource?.vodInfo.sources[selectedFlagIdx]
      ? selectedFlagIdx
      : activeVodSource?.rank.bestFlag?.flagIdx ?? 0;

  const activeFlag =
    activeVodSource?.vodInfo.sources[effectiveFlagIdx] ?? activeVodSource?.vodInfo.sources[0] ?? null;

  const handlePickSource = (sourceId: string, flagIdx: number) => {
    setSelectedSourceId(sourceId);
    setSelectedFlagIdx(flagIdx);
    setSelectionOrigin('manual');
    setShowSourcePicker(false);
    if (workKey) {
      tmdbScanManager.persistSelection(workKey, seasonKey, { sourceId, flagIdx });
    }
  };

  // 手动触发「重新检索」：清空旧缓存并重新检索全部已启用站点
  const triggerFullRescan = (newCustomKeyword?: string) => {
    if (!matchTarget) return;
    const nextCustom = newCustomKeyword !== undefined ? newCustomKeyword : customSearchQuery;
    const nextKeyword = (nextCustom ?? meta?.title ?? state.searchItem?.title ?? '').trim();
    if (!nextKeyword) return;

    const nextTitles = buildMatchTitles(nextCustom);
    setSelectedSourceId(null);
    setSelectedFlagIdx(null);
    setSelectionOrigin(null);
    tmdbScanManager.startFullScan({
      mediaType,
      tmdbId,
      season,
      title: meta?.title || state.searchItem?.title || nextKeyword,
      keyword: nextKeyword,
      customKeyword: nextCustom,
      matchTarget: {
        ...matchTarget,
        titles: nextTitles.length > 0 ? nextTitles : matchTarget.titles,
        customKeyword: nextCustom?.trim() || undefined,
      },
      meta,
      reset: true,
    });
  };

  // 深度扩搜：临时解锁禁用池可用站/网盘站/慢速站/熔断站 + 多词变体 + 第2页补漏 + PanSou 聚合（增量合并）
  const triggerDeepExpand = () => {
    if (!matchTarget || !activeKeyword) return;
    const extraKeywords = smartSearchVariants.slice(0, 3);
    const nextTitles = buildMatchTitles(customSearchQuery);
    tmdbScanManager.startDeepExpand({
      mediaType,
      tmdbId,
      season,
      title: meta?.title || state.searchItem?.title || activeKeyword,
      keyword: activeKeyword,
      extraKeywords,
      matchTarget: {
        ...matchTarget,
        titles: nextTitles.length > 0 ? nextTitles : matchTarget.titles,
      },
      meta,
    });
  };

  // 多关键词增量补搜：保留现有候选与缓存，使用新关键词补充搜索
  const triggerSupplementKeyword = (kw: string) => {
    const trimmed = kw.trim();
    if (!trimmed || !matchTarget) return;
    const nextTitles = Array.from(new Set([...buildMatchTitles(customSearchQuery), trimmed]));
    tmdbScanManager.startSupplementScan({
      mediaType,
      tmdbId,
      season,
      title: meta?.title || state.searchItem?.title || trimmed,
      keyword: trimmed,
      matchTarget: {
        ...matchTarget,
        titles: nextTitles,
        customKeyword: trimmed,
      },
      meta,
    });
  };

  // 继续检索精选池以外的剩余站点（保留现有片源和线路缓存）
  const triggerExpandScan = () => {
    if (!matchTarget) return;
    const nextKeyword = (customSearchQuery ?? meta?.title ?? state.searchItem?.title ?? '').trim();
    if (!nextKeyword) return;

    const nextTitles = buildMatchTitles(customSearchQuery);
    tmdbScanManager.startFullScan({
      mediaType,
      tmdbId,
      season,
      title: meta?.title || state.searchItem?.title || nextKeyword,
      keyword: nextKeyword,
      customKeyword: customSearchQuery,
      matchTarget: {
        ...matchTarget,
        titles: nextTitles.length > 0 ? nextTitles : matchTarget.titles,
        customKeyword: customSearchQuery?.trim() || undefined,
      },
      meta,
      tier: 'rest',
      reset: false,
    });
  };

  // 加载手动分集覆盖 & 按需触发 AI 匹配
  const episodeGroupKey =
    activeVodSource && meta
      ? `${activeVodSource.siteKey}|${activeVodSource.vodInfo.vod_name}|${meta.tmdbID}|S${season}`
      : '';

  const completedAiSigRef = useRef<string>('');
  const pendingAiPayloadRef = useRef<{ names: string[]; title: string } | null>(null);

  useEffect(() => {
    completedAiSigRef.current = '';
    if (!episodeGroupKey) {
      setEpisodeOverrides({});
      setAiMatches({});
      setIsAiMatching(false);
      return;
    }
    let cancelled = false;
    setAiMatches({});
    void api
      .getEpisodeOverrides(episodeGroupKey)
      .then(res => {
        if (!cancelled) setEpisodeOverrides(res.overrides);
      })
      .catch(() => {
        if (!cancelled) setEpisodeOverrides({});
      });
    return () => {
      cancelled = true;
    };
  }, [episodeGroupKey]);

  // 自动选源尚未稳定时（未手动锁定片源且全站检索/首批详情仍在进行）先不触发 AI 匹配，避免给临时排第一的站点浪费 Token
  const isAutoSourceUnstable =
    !selectedSourceId && !preferSiteParam && (searchingSites || loadingDetails);

  const pendingAiMatch = useMemo(() => {
    if (!meta || meta.mediaType !== 'tv' || !activeFlag || !episodeGroupKey) return null;
    const names = activeFlag.episodes.map(e => e.name);
    if (names.length <= 1) return null;
    const byOrder = shouldNumberByOrder(names);
    const pending = names.filter(
      (name, idx) =>
        episodeOverrides[name] === undefined &&
        !isEpisodeSeasonMismatch(name, meta) &&
        matchEpisodeRef(name, idx, byOrder, meta) === null &&
        extractOverflowEpisodeNumber(name, idx, byOrder, meta) === null,
    );
    if (pending.length === 0) return null;
    return {
      sig: `${episodeGroupKey}||${activeFlag.flag}||${pending.join('\u0001')}`,
      names: pending,
      title: activeVodSource?.vodInfo.vod_name || meta.title,
    };
  }, [meta, activeFlag, episodeGroupKey, episodeOverrides, activeVodSource?.vodInfo.vod_name]);

  const pendingAiSig = pendingAiMatch?.sig ?? '';
  pendingAiPayloadRef.current = pendingAiMatch
    ? { names: pendingAiMatch.names, title: pendingAiMatch.title }
    : null;

  useEffect(() => {
    if (!pendingAiSig || isAutoSourceUnstable || !meta || meta.mediaType !== 'tv' || !episodeGroupKey) {
      setIsAiMatching(false);
      return;
    }
    // 同一站点/线路/待匹配集名已经请求过，后台补搜刷新其他站点时不再重发，彻底避免闪烁和重复扣费
    if (completedAiSigRef.current === pendingAiSig) {
      setIsAiMatching(false);
      return;
    }

    const payload = pendingAiPayloadRef.current;
    if (!payload || payload.names.length === 0) {
      setIsAiMatching(false);
      return;
    }

    let cancelled = false;
    let spinnerTimer: ReturnType<typeof setTimeout> | null = null;
    const debounceTimer = setTimeout(() => {
      if (cancelled) return;
      // 命中服务端磁盘缓存通常 <50ms 返回，延迟 180ms 再显示加载提示，避免一闪而过
      spinnerTimer = setTimeout(() => {
        if (!cancelled) setIsAiMatching(true);
      }, 180);

      void api
        .matchEpisodesWithAi({
          groupKey: episodeGroupKey,
          title: payload.title,
          names: payload.names,
          tmdbType: meta.mediaType,
          tmdbID: meta.tmdbID,
          season,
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
        })
        .finally(() => {
          if (spinnerTimer) clearTimeout(spinnerTimer);
          if (!cancelled) setIsAiMatching(false);
        });
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(debounceTimer);
      if (spinnerTimer) clearTimeout(spinnerTimer);
      setIsAiMatching(false);
    };
  }, [pendingAiSig, isAutoSourceUnstable, episodeGroupKey, meta?.mediaType, meta?.tmdbID, season]);

  const handleSetEpisodeOverride = async (episodeName: string, ref: string | null) => {
    if (!episodeGroupKey) return;
    const res = await api.setEpisodeOverride(episodeGroupKey, episodeName, ref);
    setEpisodeOverrides(res.overrides);
  };

  const activeTmdbGrouping = useMemo(
    () =>
      activeFlag
        ? groupEpisodesByTmdb(activeFlag.episodes, meta, episodeOverrides, aiMatches)
        : null,
    [activeFlag, meta, episodeOverrides, aiMatches],
  );

  const tvSchedule = useMemo(() => computeTvSeasonSchedule(meta), [meta]);
  const todayEpisodePlayable = useMemo(() => {
    const ref = tvSchedule?.nextEpisode?.isToday ? tvSchedule.nextEpisode.refInCurrentSeason : null;
    if (!ref || !activeTmdbGrouping?.isTmdbCanonical) return false;
    return Boolean(activeTmdbGrouping.byRef.get(ref)?.primary);
  }, [tvSchedule, activeTmdbGrouping]);

  // 跨站点统一匹配片单与观看历史（按 TMDB ID -> siteKey+vodId -> 归一化片名）
  const currentFavorite = useMemo(
    () =>
      lookupWatchFavorite(watchStatusIndex, {
        tmdbType: mediaType,
        tmdbId,
        siteKey: activeVodSource?.siteKey,
        vodId: activeVodSource?.vodInfo.vod_id,
        title: meta?.title,
      }),
    [watchStatusIndex, mediaType, tmdbId, activeVodSource, meta?.title],
  );

  const activeHistory = useMemo(() => {
    const list = historyData?.items ?? [];
    if (activeVodSource) {
      const exact = list.find(
        h => h.siteKey === activeVodSource.siteKey && h.vodId === activeVodSource.vodInfo.vod_id,
      );
      if (exact) return exact;
    }
    if (
      tmdbHistory &&
      (mediaType === 'movie' || !tmdbHistory.tmdbSeason || tmdbHistory.tmdbSeason === season)
    ) {
      return tmdbHistory;
    }
    return null;
  }, [historyData?.items, activeVodSource, tmdbHistory, mediaType, season]);

  const activeHistoryMatchesCurrentSource = Boolean(
    activeHistory &&
      activeVodSource &&
      activeHistory.siteKey === activeVodSource.siteKey &&
      activeHistory.vodId === activeVodSource.vodInfo.vod_id &&
      activeHistory.sourceIndex === effectiveFlagIdx,
  );

  const watchingSeasonNum =
    mediaType === 'tv'
      ? tmdbHistory?.tmdbSeason ??
        (currentFavorite?.status === 'watching' ? currentFavorite.tmdbSeason : undefined)
      : undefined;

  const handleSetWatchStatus = async (status: WatchStatus) => {
    if (!meta) return;
    setTogglingFav(true);
    try {
      await api.upsertFavorite({
        siteKey: activeVodSource?.siteKey ?? 'tmdb',
        siteName: activeVodSource?.siteName ?? 'TMDB',
        vodId: activeVodSource?.vodInfo.vod_id ?? `${meta.mediaType}_${meta.tmdbID}`,
        vodName: meta.title,
        vodPic: meta.posterPath
          ? `${(meta.imageBase || 'https://image.tmdb.org').replace(/\/+$/, '')}/t/p/w342${meta.posterPath}`
          : activeVodSource?.vodInfo.vod_pic,
        vodRemarks: activeVodSource?.vodInfo.vod_remarks,
        status,
        mediaType: meta.mediaType,
        totalEpisodes:
          meta.mediaType === 'tv'
            ? meta.episodeCount ?? (meta.episodes.length > 0 ? meta.episodes.length : undefined)
            : undefined,
        tmdbType: meta.mediaType,
        tmdbId: meta.tmdbID,
        tmdbSeason: meta.mediaType === 'tv' ? season : undefined,
      });
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
    } finally {
      setTogglingFav(false);
    }
  };

  const handleSaveWatchMeta = async (patch: { personalRating: number | null; note: string | null }) => {
    if (!currentFavorite) return;
    await api.updateFavorite(currentFavorite.id, patch);
    await queryClient.invalidateQueries({ queryKey: ['favorites'] });
  };

  const handleRemoveWatchStatus = async () => {
    if (!currentFavorite) return;
    setTogglingFav(true);
    try {
      await api.deleteFavorite(currentFavorite.id);
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
    } finally {
      setTogglingFav(false);
    }
  };

  const handleCustomKeywordSearch = (e: FormEvent, mode: 'supplement' | 'reset' = 'supplement') => {
    e.preventDefault();
    const trimmed = keywordDraft.trim();
    if (!trimmed) return;
    setShowKeywordModal(false);
    if (mode === 'supplement' && allCandidates.length > 0) {
      triggerSupplementKeyword(trimmed);
    } else {
      triggerFullRescan(trimmed);
    }
  };

  const handleJarSupplementSearch = async () => {
    if (jarSupplementPhase !== 'idle' || !activeKeyword || !matchTarget) return;
    await tmdbScanManager.startJarSupplement({
      mediaType,
      tmdbId,
      season,
      title: meta?.title || state.searchItem?.title || activeKeyword,
      keyword: activeKeyword,
      customKeyword: customSearchQuery,
      matchTarget,
      meta,
      onBridgeStatus: status => {
        queryClient.setQueryData(['jar-bridge', 'status'], status);
      },
    });
  };

  const primaryPlayEpIdx = useMemo(() => {
    if (!activeFlag || activeFlag.episodes.length === 0) return 0;
    if (activeHistory) {
      return Math.min(
        Math.max(0, activeHistory.episodeIndex),
        Math.max(0, activeFlag.episodes.length - 1),
      );
    }
    if (activeTmdbGrouping?.isTmdbCanonical && activeTmdbGrouping.playableItems[0]?.primary) {
      return activeTmdbGrouping.playableItems[0].primary.idx;
    }
    return 0;
  }, [activeFlag, activeHistory, activeTmdbGrouping]);

  // 详情页选中可播片源后静默预热首播分集 + PlayPage 路由 chunk（网盘提前转存取直链 + CDN 预连接，点播放即可秒开）
  useEffect(() => {
    if (!activeVodSource || !activeFlag) return;
    preloadRouteChunk('play');
    const ep = activeFlag.episodes[primaryPlayEpIdx];
    if (!ep?.url) return;
    const timer = window.setTimeout(() => {
      void api.prefetchPlay(activeVodSource.siteKey, activeFlag.flag, ep.url);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [activeVodSource, activeFlag, primaryPlayEpIdx]);

  const openPlay = (eIdx: number) => {
    if (!activeVodSource || !activeFlag) return;
    const sIdx = Math.max(0, activeVodSource.vodInfo.sources.indexOf(activeFlag));
    const q = new URLSearchParams({
      source: String(sIdx),
      ep: String(eIdx),
      tmdbType: mediaType,
      tmdbId: String(tmdbId),
    });
    if (activeFlag.flag) {
      q.set('flag', activeFlag.flag);
    }
    if (mediaType === 'tv') {
      q.set('season', String(season));
    }
    navigate(
      `/play/${encodeURIComponent(activeVodSource.siteKey)}/${encodeURIComponent(activeVodSource.vodInfo.vod_id)}?${q.toString()}`,
      { state: { fromDetail: true, preloadedInfo: activeVodSource.vodInfo } },
    );
  };

  const handleGoBack = () => {
    navigateBackWithPosterTransition(navigate, '/', `${mediaType}_${tmdbId}`);
  };

  if (tmdbLoading) {
    const preview = state.searchItem;
    if (preview) {
      const previewBackdrop = tmdbImageUrl(preview.imageBase, preview.backdropPath, 'w1280');
      const previewPoster = tmdbImageUrl(preview.imageBase, preview.posterPath, 'w500');
      const previewAmbient = tmdbImageUrl(
        preview.imageBase,
        preview.posterPath || preview.backdropPath,
        'w185',
      );
      return (
        <div className="relative pb-12 sm:pb-20">
          {previewAmbient && (
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-[440px] overflow-hidden sm:h-[560px]"
            >
              <img
                src={previewAmbient}
                alt=""
                decoding="async"
                referrerPolicy="no-referrer"
                className="h-full w-full scale-125 object-cover opacity-[0.26] blur-[68px] saturate-150"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#0b0c10]/65 to-[#0b0c10]" />
            </div>
          )}
          {previewBackdrop && (
            <div className="pointer-events-none absolute inset-x-0 top-0 h-[360px] overflow-hidden sm:h-[480px]">
              <img
                src={previewBackdrop}
                alt=""
                className="h-full w-full object-cover object-top opacity-40"
              />
              <div className="absolute inset-0 bg-gradient-to-b from-[#0b0c10]/35 via-[#0b0c10]/75 to-[#0b0c10]" />
              <div className="absolute inset-0 bg-gradient-to-r from-[#0b0c10]/90 via-[#0b0c10]/30 to-transparent" />
            </div>
          )}
          <div className="relative mx-auto max-w-[1320px] px-4 pt-4 sm:px-6 sm:pt-6">
            <div className="mb-4 flex items-center justify-between gap-3 sm:mb-6">
              <button
                type="button"
                onClick={handleGoBack}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-black/50 px-3 text-xs font-medium text-zinc-200 backdrop-blur-sm transition-colors hover:bg-white/12 hover:text-white"
              >
                <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
                返回
              </button>
              <span className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/40 px-3 py-1.5 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                正在加载完整资料…
              </span>
            </div>

            <div className="flex flex-col gap-5 md:flex-row md:gap-8">
              <div className="flex items-start gap-4 md:block">
                <div
                  style={{ viewTransitionName: 'cb-poster' }}
                  className="w-28 shrink-0 overflow-hidden rounded-xl bg-[#16181f] shadow-2xl shadow-black/60 ring-1 ring-white/14 sm:w-36 md:w-52 md:rounded-2xl"
                >
                  {previewPoster ? (
                    <img
                      src={previewPoster}
                      alt={preview.title}
                      className="aspect-[2/3] w-full object-cover"
                    />
                  ) : (
                    <div className="flex aspect-[2/3] items-center justify-center text-xs text-zinc-600">
                      暂无海报
                    </div>
                  )}
                </div>
                <div className="min-w-0 flex-1 md:hidden">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200">
                      {preview.mediaType === 'tv' ? '剧集' : '电影'}
                    </span>
                    {preview.year && (
                      <span className="rounded bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-300 tabular-nums">
                        {preview.year}
                      </span>
                    )}
                    {preview.rating ? (
                      <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 tabular-nums">
                        TMDB {preview.rating.toFixed(1)}
                      </span>
                    ) : null}
                  </div>
                  <h1 className="mt-2 text-lg font-semibold leading-snug tracking-tight text-white sm:text-xl">
                    {preview.title}
                  </h1>
                  {preview.originalTitle && preview.originalTitle !== preview.title && (
                    <p className="mt-0.5 truncate text-xs text-zinc-400">{preview.originalTitle}</p>
                  )}
                </div>
              </div>

              <div className="flex min-w-0 flex-1 flex-col gap-4">
                <div className="hidden md:block">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-white/10 px-2 py-0.5 text-xs font-medium text-zinc-200">
                      TMDB · {preview.mediaType === 'tv' ? '剧集' : '电影'}
                    </span>
                    {preview.year && (
                      <span className="rounded bg-white/8 px-2 py-0.5 text-xs text-zinc-300 tabular-nums">
                        {preview.year}
                      </span>
                    )}
                    {preview.rating ? (
                      <span className="rounded bg-amber-400/15 px-2 py-0.5 text-xs font-medium text-amber-300 tabular-nums">
                        TMDB {preview.rating.toFixed(1)}
                      </span>
                    ) : null}
                  </div>
                  <h1 className="mt-3 text-3xl font-bold tracking-tight text-white">
                    {preview.title}
                  </h1>
                  {preview.originalTitle && preview.originalTitle !== preview.title && (
                    <p className="mt-1 text-sm text-zinc-400">{preview.originalTitle}</p>
                  )}
                </div>

                {preview.overview && (
                  <p className="line-clamp-3 max-w-3xl text-sm leading-relaxed text-zinc-300">
                    {preview.overview}
                  </p>
                )}

                <div className="mt-1 flex flex-wrap items-center gap-2.5">
                  <div className="h-11 w-36 animate-pulse rounded-xl bg-white/10" />
                  <div className="h-11 w-28 animate-pulse rounded-xl bg-white/[0.06]" />
                </div>
              </div>
            </div>

            <div className="mt-8 grid grid-cols-2 gap-3 sm:grid-cols-4 md:grid-cols-6">
              {Array.from({ length: 6 }).map((_, i) => (
                <div
                  key={i}
                  className="h-11 animate-pulse rounded-xl border border-white/6 bg-[#12141a]"
                />
              ))}
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-zinc-400">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <p className="text-sm">正在加载 TMDB 作品资料...</p>
      </div>
    );
  }

  if (tmdbError || !meta) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center">
        <p className="text-sm text-rose-300">
          {tmdbError instanceof Error ? tmdbError.message : '加载 TMDB 详情失败'}
        </p>
        <button
          type="button"
          onClick={handleGoBack}
          className="mt-4 rounded-xl bg-white/10 px-4 py-2 text-xs text-white hover:bg-white/15"
        >
          返回上一页
        </button>
      </div>
    );
  }

  const backdropUrl = tmdbImageUrl(meta.imageBase, meta.backdropPath, 'w1280');
  const posterUrl = tmdbImageUrl(meta.imageBase, meta.posterPath, 'w500');
  const ambientThumbUrl = tmdbImageUrl(meta.imageBase, meta.posterPath || meta.backdropPath, 'w185');
  const logoUrl = tmdbImageUrl(meta.imageBase, meta.logoPath, 'w500');
  const relativeDateText = formatRelativeTime(lastSearchDate);

  return (
    <div className="relative pb-12 sm:pb-20">
      {/* #5 动态海报氛围光晕（Ambient Backdrop Bleed） */}
      {ambientThumbUrl && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-[440px] overflow-hidden sm:h-[560px]"
        >
          <img
            key={ambientThumbUrl}
            src={ambientThumbUrl}
            alt=""
            decoding="async"
            referrerPolicy="no-referrer"
            className="cb-fade-in h-full w-full scale-125 object-cover opacity-[0.26] blur-[68px] saturate-150 transition-opacity duration-500"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-[#0b0c10]/65 to-[#0b0c10]" />
        </div>
      )}
      {backdropUrl && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[360px] overflow-hidden sm:h-[480px]">
          <img
            src={backdropUrl}
            alt=""
            className="h-full w-full object-cover object-top opacity-40"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-[#0b0c10]/35 via-[#0b0c10]/75 to-[#0b0c10]" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0b0c10]/90 via-[#0b0c10]/30 to-transparent" />
        </div>
      )}

      <div className="relative mx-auto max-w-[1320px] px-4 pt-4 sm:px-6 sm:pt-6">
        <div className="mb-4 flex items-center justify-between gap-3 sm:mb-6">
          <button
            type="button"
            onClick={handleGoBack}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-black/50 px-3 text-xs font-medium text-zinc-200 backdrop-blur-sm transition-colors hover:bg-white/12 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" strokeWidth={1.75} />
            返回
          </button>

          <button
            type="button"
            onClick={() => {
              setKeywordDraft(customSearchQuery || meta.title);
              setShowKeywordModal(true);
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-black/50 px-3 text-xs font-medium text-zinc-300 backdrop-blur-sm transition-colors hover:border-amber-400/40 hover:text-amber-200"
          >
            <Search className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
            换片名找源
          </button>
        </div>

        {/* 头部信息区：手机端左海报右标题紧凑排布，首屏即可直达播放按钮 */}
        <div className="flex flex-col gap-5 md:flex-row md:gap-8">
          <div className="flex items-start gap-4 md:block">
            <div
              style={{ viewTransitionName: 'cb-poster' }}
              className="w-28 shrink-0 overflow-hidden rounded-xl bg-[#16181f] shadow-2xl shadow-black/60 ring-1 ring-white/14 sm:w-36 md:w-52 md:rounded-2xl"
            >
              {posterUrl ? (
                <img src={posterUrl} alt={meta.title} className="aspect-[2/3] w-full object-cover" />
              ) : (
                <div className="flex aspect-[2/3] items-center justify-center text-xs text-zinc-600">
                  暂无海报
                </div>
              )}
            </div>

            {/* 手机端海报右侧核心信息 */}
            <div className="min-w-0 flex-1 md:hidden">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded bg-white/10 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200">
                  {meta.mediaType === 'tv' ? '剧集' : '电影'}
                </span>
                {meta.certification && (
                  <span className="rounded border border-white/20 px-1.5 py-0.5 text-[11px] text-zinc-200">
                    {meta.certification}
                  </span>
                )}
                {meta.releaseDate && (
                  <span className="rounded bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-300 tabular-nums">
                    {meta.releaseDate.slice(0, 4)}
                  </span>
                )}
                {meta.runtime && (
                  <span className="inline-flex items-center gap-1 rounded bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-300 tabular-nums">
                    {meta.runtime} 分钟
                  </span>
                )}
                {tvSchedule && <TvScheduleStatusPill schedule={tvSchedule} compact />}
              </div>

              <h1 className="mt-2 text-lg font-semibold leading-snug tracking-tight text-white sm:text-xl">
                {meta.title}
              </h1>
              {meta.originalTitle && meta.originalTitle !== meta.title && (
                <p className="mt-0.5 truncate text-xs text-zinc-400">{meta.originalTitle}</p>
              )}
              {meta.genres.length > 0 && (
                <div className="mt-2 flex flex-wrap items-center gap-1">
                  {meta.genres.slice(0, 4).map(g => (
                    <span
                      key={g}
                      className="rounded border border-white/10 bg-white/[0.04] px-1.5 py-0.5 text-[11px] text-zinc-300"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col justify-between">
            <div>
              {/* 手机端多平台评分单独全宽横向展示，避免在 200px 窄列折成 4-5 行挤走播放按钮 */}
              <div className="mb-3 md:hidden">
                <MultiRatingBar meta={meta} />
              </div>

              {/* 桌面端完整标题与元信息 */}
              <div className="hidden md:block">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded bg-white/10 px-2 py-0.5 text-xs font-medium text-zinc-200">
                    TMDB · {meta.mediaType === 'tv' ? '剧集' : '电影'}
                  </span>
                  {meta.certification && (
                    <span className="rounded border border-white/20 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200">
                      {meta.certification}
                    </span>
                  )}
                  {meta.releaseDate && (
                    <span className="rounded bg-white/8 px-2 py-0.5 text-xs text-zinc-300 tabular-nums">
                      {meta.releaseDate}
                    </span>
                  )}
                  {meta.runtime && (
                    <span className="inline-flex items-center gap-1 rounded bg-white/8 px-2 py-0.5 text-xs text-zinc-300 tabular-nums">
                      <Clock className="h-3 w-3 text-zinc-400" />
                      {meta.runtime} 分钟
                    </span>
                  )}
                  {tvSchedule && <TvScheduleStatusPill schedule={tvSchedule} />}
                  {activeVodSource && (
                    <button
                      type="button"
                      onClick={() => setShowSourcePicker(true)}
                      className="rounded bg-amber-400/15 px-2 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/25 transition-colors hover:bg-amber-400/25"
                      title="点击切换其他站点片源"
                    >
                      当前片源：{activeVodSource.siteName}
                    </button>
                  )}
                </div>

                {logoUrl ? (
                  <div className="mt-4">
                    <img
                      src={logoUrl}
                      alt={meta.title}
                      className="max-h-20 max-w-xs object-contain drop-shadow-[0_4px_16px_rgba(0,0,0,0.8)] sm:max-w-md"
                    />
                    <p className="mt-2 text-xs text-zinc-400">
                      {meta.title}
                      {meta.originalTitle && meta.originalTitle !== meta.title
                        ? ` · ${meta.originalTitle}`
                        : ''}
                    </p>
                  </div>
                ) : (
                  <div className="mt-3">
                    <h1 className="text-3xl font-semibold tracking-tight text-white lg:text-4xl">
                      {meta.title}
                    </h1>
                    {meta.originalTitle && meta.originalTitle !== meta.title && (
                      <p className="mt-1 text-sm text-zinc-400">{meta.originalTitle}</p>
                    )}
                  </div>
                )}

                <MultiRatingBar meta={meta} className="mt-3" />
              </div>

              {meta.genres.length > 0 && (
                <div className="hidden flex-wrap items-center gap-1.5 md:mt-3 md:flex">
                  {meta.genres.map(g => (
                    <span
                      key={g}
                      className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-xs text-zinc-300"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}

              {meta.overview && (
                <div className="mt-2 max-w-3xl md:mt-4">
                  <p
                    className={`text-sm leading-6 text-zinc-200/90 ${
                      overviewExpanded ? '' : 'line-clamp-3 md:line-clamp-none'
                    }`}
                  >
                    {meta.overview}
                  </p>
                  {meta.overview.length > 72 && (
                    <button
                      type="button"
                      onClick={() => setOverviewExpanded(v => !v)}
                      className="mt-1 inline-flex h-7 items-center text-xs font-medium text-amber-300 md:hidden"
                    >
                      {overviewExpanded ? '收起简介' : '展开全部简介'}
                    </button>
                  )}
                </div>
              )}

              {/* 多季选择器 */}
              {meta.seasons.length > 1 && (
                <div className="scroll-fade-r no-scrollbar mt-3.5 flex items-center gap-2 overflow-x-auto pb-1 pr-4 md:mt-5 md:pr-0">
                  {meta.seasons.map(s => {
                    const active = s.number === season;
                    const isWatchingSeason = watchingSeasonNum === s.number;
                    return (
                      <button
                        key={s.number}
                        type="button"
                        onClick={() => setSearchParams({ season: String(s.number) }, { replace: true })}
                        className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors tabular-nums sm:h-8 ${
                          active
                            ? 'bg-white text-zinc-950'
                            : 'border border-white/10 bg-[#12141a] text-zinc-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {isWatchingSeason && (
                          <span
                            className="h-1.5 w-1.5 rounded-full bg-emerald-400"
                            title="上次观看到这一季"
                          />
                        )}
                        {s.name || `第 ${s.number} 季`}
                        {active && tvSchedule?.seasonCountText
                          ? ` (${tvSchedule.seasonCountText})`
                          : s.episodeCount
                            ? ` (${s.episodeCount})`
                            : ''}
                      </button>
                    );
                  })}
                </div>
              )}

              {/* 剧集更新进度与下次更新时间提示条 */}
              {tvSchedule && (
                <TvScheduleStrip
                  schedule={tvSchedule}
                  seasonCount={meta.seasons.length}
                  playableRegularCount={
                    activeTmdbGrouping?.isTmdbCanonical ? activeTmdbGrouping.regularCount : undefined
                  }
                  todayEpisodePlayable={todayEpisodePlayable}
                />
              )}
            </div>

            {/* 操作按钮栏：手机端主播放按钮全宽 */}
            <div className="mt-5 flex flex-col gap-2.5 sm:mt-6 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
              {activeVodSource && activeFlag && (
                <button
                  type="button"
                  onMouseEnter={() => {
                    const ep = activeFlag.episodes[primaryPlayEpIdx];
                    if (ep?.url) {
                      void api.prefetchPlay(activeVodSource.siteKey, activeFlag.flag, ep.url);
                    }
                  }}
                  onClick={() => openPlay(primaryPlayEpIdx)}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] sm:h-10 sm:w-auto sm:px-6"
                >
                  <Play className="h-4 w-4 shrink-0 fill-current" />
                  <span className="truncate">
                    {activeHistory
                      ? `继续播放 · ${
                          (activeHistoryMatchesCurrentSource
                            ? activeTmdbGrouping?.byEpisodeIndex.get(activeHistory.episodeIndex)?.title
                            : null) ||
                          activeHistory.episodeName ||
                          `第 ${activeHistory.episodeIndex + 1} 集`
                        }${
                          activeHistory.duration > 0 &&
                          activeHistory.progress >= activeHistory.duration * 0.95
                            ? ' (已看完)'
                            : activeHistory.progress > 5
                              ? ` (${formatDuration(activeHistory.progress)})`
                              : ''
                        }`
                      : `立即播放 · ${activeVodSource.siteName}`}
                  </span>
                  {activeHistory && (
                    <span className="hidden text-xs font-medium opacity-75 sm:inline">
                      · {activeVodSource.siteName}
                    </span>
                  )}
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowSourcePicker(true)}
                className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#12141a] px-4 text-sm font-medium text-zinc-100 transition-colors hover:bg-white/10 sm:w-auto"
              >
                <Layers className="h-4 w-4 text-amber-400" strokeWidth={1.75} />
                <span className="tabular-nums">切换片源 ({resolvedSources.length})</span>
                {isFindingSources && <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />}
              </button>

              <WatchStatusControl
                favorite={currentFavorite}
                busy={togglingFav}
                onSelectStatus={handleSetWatchStatus}
                onSaveMeta={handleSaveWatchMeta}
                onRemove={handleRemoveWatchStatus}
              />
            </div>
          </div>
        </div>

        {/* 线路与分集画廊区 */}
        <section className="mt-8 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:mt-10 sm:p-5">
          <div className="mb-4 flex flex-col gap-3 border-b border-white/8 pb-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-sm font-medium text-white">线路</h2>

              {activeVodSource && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowSourcePicker(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-400/15 px-2.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/25 hover:bg-amber-400/25"
                  >
                    <span>{activeVodSource.siteName}</span>
                    {activeVodSource.match.reason && (
                      <span className="text-[11px] text-amber-200/80">
                        · {activeVodSource.match.reason}
                      </span>
                    )}
                  </button>

                  <div className="no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto">
                    {activeVodSource.rank.rankedFlags.map(rf => {
                      const hint = formatFlagHint(rf);
                      const isBestProbed =
                        !rf.isDead &&
                        !rf.durationMismatch &&
                        activeVodSource.rank.totalNonPanCount > 1 &&
                        activeVodSource.rank.probedCount > 0 &&
                        activeVodSource.rank.bestFlag?.flagIdx === rf.flagIdx;
                      return (
                        <button
                          key={`${rf.source.flag}_${rf.flagIdx}`}
                          type="button"
                          onClick={() => handlePickSource(activeVodSource.id, rf.flagIdx)}
                          className={`h-8 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors tabular-nums ${
                            rf.flagIdx === effectiveFlagIdx
                              ? 'bg-amber-400 text-zinc-950'
                              : rf.isDead
                                ? 'bg-rose-500/10 text-rose-300/70 line-through hover:bg-rose-500/20'
                                : rf.durationMismatch
                                  ? 'bg-rose-500/12 text-rose-200/85 ring-1 ring-rose-400/25 hover:bg-rose-500/22'
                                  : isBestProbed
                                    ? 'bg-emerald-500/15 text-emerald-200 ring-1 ring-emerald-400/30 hover:bg-emerald-500/25'
                                    : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12 hover:text-white'
                          }`}
                        >
                          {isBestProbed && rf.flagIdx !== effectiveFlagIdx ? '最优 ' : ''}
                          {rf.source.flag}
                          {hint ? ` · ${hint}` : ''} ({rf.rawCount})
                        </button>
                      );
                    })}
                    {probingSiteKeys.has(activeVodSource.siteKey) && (
                      <span className="inline-flex h-8 shrink-0 items-center gap-1 rounded-lg bg-white/[0.04] px-2.5 text-[11px] text-zinc-400">
                        <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                        256K实测中
                      </span>
                    )}
                  </div>
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-400 sm:justify-end">
              {isFindingSources ? (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  {jarSupplementPhase === 'starting'
                    ? '唤醒模拟器…'
                    : jarSupplementPhase === 'searching'
                      ? `JAR 补搜 ${jarSupplementProgress.finished}/${jarSupplementProgress.total || '…'}`
                      : searchingSites
                        ? `${
                            activeScanMode === 'deep'
                              ? '深度扩搜'
                              : activeScanMode === 'supplement'
                                ? '增量补搜'
                                : searchTier === 'curated'
                                  ? '精选检索'
                                  : searchTier === 'rest'
                                    ? '扩展检索'
                                    : '检索站点'
                          } ${searchProgress.finished}/${searchProgress.total || '…'}`
                        : '加载线路中…'}
                </span>
              ) : (
                <>
                  <span className="tabular-nums">
                    {[
                      resolvedSources.length > 0 ? `${resolvedSources.length} 个片源` : '暂无片源',
                      searchTier === 'curated' && remainingSites > 0
                        ? `已搜精选 ${searchProgress.total || cachedSiteCount} 站`
                        : relativeDateText
                          ? `已缓存 · ${relativeDateText}`
                          : '',
                      skippedCooldownSites > 0 ? `已跳过 ${skippedCooldownSites} 熔断站` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {remainingSites > 0 && (
                    <button
                      type="button"
                      onClick={() => triggerExpandScan()}
                      title={`精选池已检索完毕，点击继续搜索剩余 ${remainingSites} 个站点（保留已有片源）`}
                      className="inline-flex h-8 items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/12 px-2.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/22 tabular-nums"
                    >
                      继续搜剩余 {remainingSites} 站
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => triggerDeepExpand()}
                    title={
                      expandInfo
                        ? `临时扩搜 ${expandInfo.backupWorkingCount} 个备选可用站（含 ${expandInfo.backupPanCount} 个4K/网盘站）、${expandInfo.cooldownCount} 个熔断站、${expandInfo.untestedCount} 个未测站${expandInfo.panSouEnabled ? ' + PanSou 网盘聚合' : ''} + 多词变体与第2页补漏（不修改全局禁用设置）`
                        : '临时扩搜备选/网盘/熔断站 + 多词变体 + 第2页补漏（不修改全局禁用设置）'
                    }
                    className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/12 px-2.5 text-xs font-medium text-sky-200 transition-colors hover:bg-sky-500/22 tabular-nums"
                  >
                    <Sparkles className="h-3.5 w-3.5 text-sky-300" strokeWidth={1.75} />
                    深度扩搜
                    {expandInfo && expandInfo.totalExpandable > 0 ? (
                      <span className="text-[10px] text-sky-300/80">
                        +{expandInfo.totalExpandable}
                      </span>
                    ) : null}
                  </button>
                  {jarBridgeStatus?.enabled && (
                    <button
                      type="button"
                      disabled={jarSupplementPhase !== 'idle'}
                      onClick={() => void handleJarSupplementSearch()}
                      title={
                        jarBridgeStatus.state === 'running'
                          ? '仅补搜 Android JAR 站点并合并写入本地缓存'
                          : '按需唤醒无头模拟器，补搜 Android JAR 站点并合并写入本地缓存'
                      }
                      className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-amber-400/25 bg-amber-400/10 px-2.5 text-xs font-medium text-amber-200 transition-colors hover:bg-amber-400/20 disabled:cursor-wait disabled:opacity-65 tabular-nums"
                    >
                      {jarSupplementPhase !== 'idle' ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      ) : (
                        <Smartphone className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
                      )}
                      {jarSupplementPhase === 'starting'
                        ? '唤醒模拟器…'
                        : jarSupplementPhase === 'searching'
                          ? `JAR 补搜 ${jarSupplementProgress.finished}/${jarSupplementProgress.total || '…'}`
                          : 'JAR 补搜'}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => triggerFullRescan()}
                    title="重新检索全部站点（覆盖当前缓存）"
                    aria-label="重新检索全部站点"
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-white/10 bg-white/[0.05] text-zinc-300 transition-colors hover:bg-white/12 hover:text-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {expandMsg && (
            <div
              className={`mb-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                expandMsg.type === 'ok'
                  ? 'border-sky-400/25 bg-sky-500/10 text-sky-200'
                  : 'border-rose-400/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              <span>{expandMsg.text}</span>
              <button
                type="button"
                onClick={() => workKey && tmdbScanManager.clearExpandMsg(workKey)}
                className="rounded p-0.5 text-current/70 hover:text-current"
                aria-label="关闭提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {jarSupplementMsg && (
            <div
              className={`mb-3 flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${
                jarSupplementMsg.type === 'ok'
                  ? 'border-emerald-400/25 bg-emerald-500/10 text-emerald-200'
                  : 'border-rose-400/30 bg-rose-500/10 text-rose-200'
              }`}
            >
              <span>{jarSupplementMsg.text}</span>
              <button
                type="button"
                onClick={() => workKey && tmdbScanManager.clearJarMsg(workKey)}
                className="rounded p-0.5 text-current/70 hover:text-current"
                aria-label="关闭提示"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {!activeVodSource ? (
            <div>
              {!isFindingSources && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-4 py-3 text-xs text-zinc-300">
                  <span>
                    {possibleSources.length > 0
                      ? `未在已配置站点找到「${meta.title}${
                          meta.mediaType === 'tv' && meta.seasons.length > 1 ? ` 第 ${season} 季` : ''
                        }」的精准资源（已排除 ${possibleSources.length} 个年份/时长或版本不符的候选，可点「切换片源」查看）。`
                      : `未在已配置站点找到「${meta.title}${
                          meta.mediaType === 'tv' && meta.seasons.length > 1 ? ` 第 ${season} 季` : ''
                        }」的精准资源，可换个片名再搜或查看原始站点结果。`}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => triggerDeepExpand()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 px-3 py-1.5 font-medium text-sky-200 ring-1 ring-sky-400/35 hover:bg-sky-500/30"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      一键深度扩搜
                      {expandInfo && expandInfo.totalExpandable > 0
                        ? ` (+${expandInfo.totalExpandable} 站/多词)`
                        : ''}
                    </button>
                    {possibleSources.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowSourcePicker(true)}
                        className="rounded-lg bg-white/10 px-3 py-1.5 text-white hover:bg-white/15"
                      >
                        查看可能相关 ({possibleSources.length})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setKeywordDraft(smartSearchVariants[0] || meta.title);
                        setShowKeywordModal(true);
                      }}
                      className="rounded-lg bg-white/10 px-3 py-1.5 text-white hover:bg-white/15"
                    >
                      多词增量补搜
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate(`/search?q=${encodeURIComponent(meta.title)}`)}
                      className="rounded-lg bg-amber-400/15 px-3 py-1.5 text-amber-300 hover:bg-amber-400/25"
                    >
                      去全站搜索
                    </button>
                  </div>
                </div>
              )}

              <TMDBPlaceholderShelf
                episodes={meta.episodes}
                imageBase={meta.imageBase}
                posterUrl={posterUrl}
                schedule={tvSchedule}
              />
            </div>
          ) : activeFlag && activeFlag.episodes.length > 0 ? (
            <EpisodeShelf
              episodes={activeFlag.episodes}
              metadata={meta}
              posterUrl={posterUrl}
              schedule={tvSchedule}
              tmdbGrouping={activeTmdbGrouping}
              activeIndex={
                activeHistoryMatchesCurrentSource && activeHistory
                  ? activeHistory.episodeIndex
                  : undefined
              }
              activeProgress={
                activeHistoryMatchesCurrentSource && activeHistory
                  ? { progress: activeHistory.progress, duration: activeHistory.duration }
                  : null
              }
              episodeOverrides={episodeOverrides}
              aiMatches={aiMatches}
              isAiMatching={isAiMatching}
              onPlay={openPlay}
              onSetEpisodeOverride={handleSetEpisodeOverride}
            />
          ) : null}
        </section>

        {/* 演职员画廊 */}
        {meta.cast.length > 0 && (
          <section className="mt-10">
            <h2 className="mb-4 text-base font-semibold text-white">演职员</h2>
            <div className="no-scrollbar flex gap-3.5 overflow-x-auto pb-2">
              {meta.cast.map((person, idx) => {
                const avatar = tmdbImageUrl(meta.imageBase, person.profilePath, 'w185');
                return (
                  <button
                    key={`${person.id ?? person.name}_${idx}`}
                    type="button"
                    onPointerEnter={e => {
                      if (!person.id) return;
                      scheduleHoverIntent(e.currentTarget, () =>
                        prefetchPersonDetail(queryClient, person.id!),
                      );
                    }}
                    onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                    onPointerDown={() => {
                      if (person.id) prefetchPersonDetail(queryClient, person.id);
                    }}
                    onClick={() => {
                      if (person.id) {
                        navigate(`/person/${person.id}`, {
                          state: {
                            personPreview: {
                              id: person.id,
                              name: person.name,
                              profilePath: person.profilePath,
                              knownForDepartment: person.isDirector ? 'Directing' : 'Acting',
                              imageBase: meta.imageBase,
                              knownFor: [],
                            },
                          },
                        });
                      } else {
                        navigate(`/search?q=${encodeURIComponent(person.name)}`);
                      }
                    }}
                    className="group w-28 shrink-0 rounded-2xl border border-white/6 bg-white/[0.025] p-2.5 text-center transition-colors hover:border-amber-400/35 hover:bg-white/[0.05] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
                  >
                    <div className="mx-auto h-20 w-20 overflow-hidden rounded-full bg-zinc-900 ring-1 ring-white/10 transition-colors group-hover:ring-amber-400/50">
                      {avatar ? (
                        <img
                          src={avatar}
                          alt={person.name}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-zinc-600">
                          <User className="h-7 w-7" />
                        </div>
                      )}
                    </div>
                    <p className="mt-2.5 line-clamp-1 text-xs font-medium text-zinc-100 transition-colors group-hover:text-amber-300">
                      {person.name}
                    </p>
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-500">
                      {person.isDirector ? '导演' : person.character || '演员'}
                    </p>
                  </button>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* 切换片源弹窗（#9 支持手机端下拉跟手阻尼关闭；关闭时不构建内部上百个片源节点） */}
      {showSourcePicker && (
      <SwipeableSheet
        open={showSourcePicker}
        onClose={() => setShowSourcePicker(false)}
        ariaLabel="选择站点与线路"
      >
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0">
                  <h2 className="text-base font-medium text-white">选择站点与线路</h2>
                  <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-zinc-400 tabular-nums">
                    <span className="truncate">
                      {sureSources.length} 个精准匹配，{possibleSources.length} 个可能相关
                      {!isFindingSources && cachedSiteCount > 0 && relativeDateText
                        ? ` · ${relativeDateText} (${cachedSiteCount} 站)`
                        : ''}
                    </span>
                    {isFindingSources && (
                      <span className="inline-flex shrink-0 items-center gap-1 text-amber-300">
                        <Loader2 className="h-3 w-3 animate-spin" />
                        {jarSupplementPhase === 'starting'
                          ? '唤醒模拟器…'
                          : jarSupplementPhase === 'searching'
                            ? `JAR 补搜 ${jarSupplementProgress.finished}/${jarSupplementProgress.total || '…'}`
                            : searchingSites
                              ? `${searchTier === 'curated' ? '精选检索' : searchTier === 'rest' ? '扩展检索' : '检索中'} ${searchProgress.finished}/${searchProgress.total || '…'}`
                              : '加载线路中…'}
                      </span>
                    )}
                    {probeOverallProgress.total > 0 && (
                      <span
                        className={`inline-flex shrink-0 items-center gap-1 ${
                          probeOverallProgress.done < probeOverallProgress.total
                            ? 'text-emerald-300'
                            : 'text-zinc-500'
                        }`}
                      >
                        {probeOverallProgress.done < probeOverallProgress.total && (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        )}
                        256K实测 {probeOverallProgress.done}/{probeOverallProgress.total}
                      </span>
                    )}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  {!isFindingSources && (
                    <button
                      type="button"
                      onClick={() => triggerDeepExpand()}
                      title="临时扩搜备选/网盘/熔断站 + 多词变体 + 第2页补漏（保留已有片源）"
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/12 px-2.5 text-xs font-medium text-sky-200 hover:bg-sky-500/22 sm:h-8 tabular-nums"
                    >
                      <Sparkles className="h-3 w-3 text-sky-300" />
                      深度扩搜
                    </button>
                  )}
                  {!isFindingSources && remainingSites > 0 && (
                    <button
                      type="button"
                      onClick={() => triggerExpandScan()}
                      className="inline-flex h-9 items-center gap-1 rounded-lg border border-sky-400/30 bg-sky-500/12 px-2.5 text-xs font-medium text-sky-200 hover:bg-sky-500/22 sm:h-8 tabular-nums"
                    >
                      搜剩余 {remainingSites} 站
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={isFindingSources}
                    onClick={() => triggerFullRescan()}
                    title={isFindingSources ? '正在检索全部站点…' : '重新检索全部站点'}
                    className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 px-2.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white disabled:cursor-wait disabled:opacity-60 sm:h-8"
                  >
                    {isFindingSources && <RefreshCw className="h-3 w-3 animate-spin text-amber-400" />}
                    {isFindingSources ? '检索中' : '重新检索'}
                  </button>
                  <button
                    type="button"
                    aria-label="关闭"
                    onClick={() => setShowSourcePicker(false)}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              </div>

              <div className="border-b border-white/8 bg-white/[0.02] px-4 py-2.5 sm:px-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SlidingTabs<SourceSortMode>
                    variant="amber"
                    size="sm"
                    value={sourceSortMode}
                    onChange={setSourceSortMode}
                    items={SORT_MODE_OPTIONS.map(opt => ({
                      value: opt.value,
                      label: opt.label,
                      title: opt.hint,
                    }))}
                  />
                  <span className="text-[11px] text-zinc-500">
                    {SORT_MODE_OPTIONS.find(o => o.value === sourceSortMode)?.hint}
                  </span>
                </div>
              </div>

              <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain p-4">
                {resolvedSources.length === 0 ? (
                  <div className="flex flex-col items-center justify-center gap-2 py-10 text-xs text-zinc-400 tabular-nums">
                    {isFindingSources && <Loader2 className="h-5 w-5 animate-spin text-amber-400" />}
                    <p>
                      {isFindingSources
                        ? searchingSites
                          ? `正在${searchTier === 'curated' ? '精选检索' : searchTier === 'rest' ? '扩展检索' : '检索站点'} ${searchProgress.finished}/${searchProgress.total || '…'}，匹配到片源后将实时展示…`
                          : '正在加载更多片源...'
                        : remainingSites > 0
                          ? `前 ${searchProgress.total || cachedSiteCount} 个精选站点暂未找到片源，可继续检索剩余 ${remainingSites} 个站点`
                          : '暂无可用片源'}
                    </p>
                    {!isFindingSources && remainingSites > 0 && (
                      <button
                        type="button"
                        onClick={() => triggerExpandScan()}
                        className="mt-1 inline-flex h-8 items-center rounded-lg border border-sky-400/30 bg-sky-500/15 px-3 text-xs font-medium text-sky-200 hover:bg-sky-500/25"
                      >
                        继续检索剩余 {remainingSites} 个站点
                      </button>
                    )}
                  </div>
                ) : (
                <>
                  {sureSources.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-medium text-emerald-300">精准匹配</h3>
                      <div className="space-y-2">
                        {(showAllPickerSources
                          ? sureSources
                          : sureSources.slice(0, PICKER_INITIAL_SURE_LIMIT)
                        ).map(src => {
                          const isCurrent = activeVodSource?.id === src.id;
                          const best = src.rank.bestFlag;
                          return (
                            <div
                              key={src.id}
                              className={`rounded-xl border p-3 ${
                                isCurrent
                                  ? 'border-amber-400/50 bg-amber-400/10'
                                  : 'border-white/8 bg-white/[0.03]'
                              }`}
                            >
                              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <span className="text-sm font-medium text-white">
                                    {src.siteName}
                                  </span>
                                  {src.rank.isPinned && (
                                    <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[10px] font-medium text-amber-300">
                                      置顶
                                    </span>
                                  )}
                                  {best?.completeness.label && (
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
                                  {best?.isDirectStream && src.rank.panLabels.length === 0 && (
                                    <span className="rounded bg-teal-500/15 px-1.5 py-0.5 text-[10px] font-medium text-teal-300">
                                      直链
                                    </span>
                                  )}
                                  {src.rank.allDead ? (
                                    <span className="cb-pill-in rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-medium text-rose-300">
                                      全线失效 ({src.rank.deadCount}/{src.rank.totalNonPanCount})
                                    </span>
                                  ) : (
                                    <>
                                      {src.rank.totalNonPanCount > 1 &&
                                        src.rank.probedCount > 0 &&
                                        best &&
                                        !best.isDead && (
                                          <span
                                            title={`已 256KB 实测 ${src.rank.probedCount}/${src.rank.totalNonPanCount} 条线路，综合推荐「${best.source.flag}」`}
                                            className="cb-pill-in rounded bg-amber-400/18 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
                                          >
                                            最优: {best.source.flag}
                                          </span>
                                        )}
                                      {best?.quality.label && (
                                        <span
                                          title={
                                            best.quality.source === 'probe'
                                              ? '256KB 媒体头实测真实像素分辨率'
                                              : best.quality.source === 'size'
                                                ? '按网盘单集文件体积与片长推算清晰度'
                                                : '画质提示'
                                          }
                                          className={`cb-pill-in rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                            best.quality.source === 'probe'
                                              ? 'bg-emerald-500/20 text-emerald-200 ring-1 ring-emerald-400/30'
                                              : best.quality.source === 'size'
                                                ? 'bg-sky-500/20 text-sky-200 ring-1 ring-sky-400/30'
                                                : best.quality.tier <= 15
                                                  ? 'bg-rose-500/15 text-rose-300'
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
                                      {(best?.probeMs !== null || src.rank.healthLatencyMs !== null) && (
                                        <span
                                          title={
                                            best?.probeMs !== null
                                              ? '256KB 实测响应耗时'
                                              : `站点健康分 ${src.rank.healthScore} · 平均响应耗时`
                                          }
                                          className={`cb-pill-in rounded px-1.5 py-0.5 text-[10px] tabular-nums ${
                                            (best?.probeMs ?? src.rank.healthLatencyMs ?? 9999) <= 600
                                              ? 'bg-emerald-500/12 text-emerald-300'
                                              : 'bg-white/[0.07] text-zinc-400'
                                          }`}
                                        >
                                          {best?.probeMs ?? src.rank.healthLatencyMs}ms
                                        </span>
                                      )}
                                      {src.rank.totalNonPanCount > 1 && src.rank.probedCount > 0 && (
                                        <span className="cb-pill-in rounded bg-white/[0.06] px-1.5 py-0.5 text-[10px] text-zinc-400 tabular-nums">
                                          已测 {src.rank.probedCount}/{src.rank.totalNonPanCount}
                                          {src.rank.deadCount > 0 ? ` · ${src.rank.deadCount}失效` : ''}
                                        </span>
                                      )}
                                    </>
                                  )}
                                  {!best?.quality.label && best?.quality.sizeLabel && (
                                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300">
                                      {best.quality.sizeLabel}
                                    </span>
                                  )}
                                  <span className="truncate text-xs font-normal text-zinc-400">
                                    {getEffectiveVodName(src.vodInfo)}
                                  </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                  {src.rank.totalNonPanCount > 0 &&
                                    src.rank.probedCount < src.rank.totalNonPanCount && (
                                      <button
                                        type="button"
                                        disabled={probingSiteKeys.has(src.siteKey)}
                                        onClick={() => void probeSiteAllRoutes(src)}
                                        className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/[0.05] px-2 py-0.5 text-[10px] text-zinc-300 transition hover:border-amber-400/40 hover:text-amber-200 disabled:opacity-60"
                                      >
                                        {probingSiteKeys.has(src.siteKey) ? (
                                          <>
                                            <Loader2 className="h-2.5 w-2.5 animate-spin text-amber-400" />
                                            测速中
                                          </>
                                        ) : (
                                          <>测全线 ({src.rank.totalNonPanCount})</>
                                        )}
                                      </button>
                                    )}
                                  {isCurrent && <Check className="h-4 w-4 shrink-0 text-amber-400" />}
                                </div>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {src.rank.rankedFlags.map(rf => {
                                  const isPickedFlag = isCurrent && rf.flagIdx === effectiveFlagIdx;
                                  const isBestProbed =
                                    !rf.isDead &&
                                    src.rank.totalNonPanCount > 1 &&
                                    src.rank.probedCount > 0 &&
                                    best?.flagIdx === rf.flagIdx;
                                  const hint = formatFlagHint(rf);
                                  return (
                                    <button
                                      key={`${rf.source.flag}_${rf.flagIdx}`}
                                      type="button"
                                      onClick={() => handlePickSource(src.id, rf.flagIdx)}
                                      className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                                        isPickedFlag
                                          ? 'border-amber-400 bg-amber-400 font-semibold text-zinc-950'
                                          : rf.isDead
                                            ? 'border-rose-500/20 bg-rose-500/8 text-rose-300/65 line-through hover:border-rose-400/40'
                                            : isBestProbed
                                              ? 'border-emerald-400/35 bg-emerald-500/12 text-emerald-100 hover:border-amber-400/50'
                                              : rf.hasAdWarning
                                                ? 'border-white/8 bg-black/20 text-zinc-400 hover:border-amber-400/40 hover:text-zinc-200'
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
                    </div>
                  )}

                  {possibleSources.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-medium text-zinc-400">可能相关</h3>
                      <div className="space-y-2">
                        {(showAllPickerSources
                          ? possibleSources
                          : possibleSources.slice(0, PICKER_INITIAL_POSSIBLE_LIMIT)
                        ).map(src => {
                          const isCurrent = activeVodSource?.id === src.id;
                          const best = src.rank.bestFlag;
                          return (
                            <div
                              key={src.id}
                              className={`rounded-xl border p-3 ${
                                isCurrent
                                  ? 'border-amber-400/50 bg-amber-400/10'
                                  : 'border-white/8 bg-white/[0.02]'
                              }`}
                            >
                              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                  <span className="text-sm font-medium text-zinc-200">
                                    {src.siteName}
                                  </span>
                                  {!src.rank.isNonVideo && best?.completeness.label && (
                                    <span className="rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-zinc-300">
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
                                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300">
                                      {best.quality.label}
                                      {best.quality.sizeLabel ? ` · ${best.quality.sizeLabel}` : ''}
                                    </span>
                                  )}
                                  <span className="truncate text-xs font-normal text-zinc-400">
                                    {getEffectiveVodName(src.vodInfo)}
                                  </span>
                                </div>
                                {src.match.reason && (
                                  <span className="shrink-0 rounded bg-white/8 px-1.5 py-0.5 text-[10px] text-amber-300">
                                    {src.match.reason}
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {src.rank.rankedFlags.map(rf => {
                                  const isPickedFlag = isCurrent && rf.flagIdx === effectiveFlagIdx;
                                  const hint = formatFlagHint(rf);
                                  return (
                                    <button
                                      key={`${rf.source.flag}_${rf.flagIdx}`}
                                      type="button"
                                      onClick={() => handlePickSource(src.id, rf.flagIdx)}
                                      className={`rounded-lg border px-2.5 py-1 text-xs transition ${
                                        isPickedFlag
                                          ? 'border-amber-400 bg-amber-400 font-semibold text-zinc-950'
                                          : 'border-white/10 bg-black/30 text-zinc-300 hover:border-amber-400/50 hover:text-amber-200'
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
                    </div>
                  )}

                  {!showAllPickerSources &&
                    (sureSources.length > PICKER_INITIAL_SURE_LIMIT ||
                      possibleSources.length > PICKER_INITIAL_POSSIBLE_LIMIT) && (
                      <div className="flex justify-center pt-1">
                        <button
                          type="button"
                          onClick={() => setShowAllPickerSources(true)}
                          className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.04] px-4 text-xs font-medium text-zinc-200 transition-colors hover:border-amber-400/40 hover:bg-white/10 hover:text-amber-200 tabular-nums"
                        >
                          展开剩余{' '}
                          {Math.max(0, sureSources.length - PICKER_INITIAL_SURE_LIMIT) +
                            Math.max(0, possibleSources.length - PICKER_INITIAL_POSSIBLE_LIMIT)}{' '}
                          个片源（共 {resolvedSources.length} 个）
                        </button>
                      </div>
                    )}
                </>
              )}
              </div>
      </SwipeableSheet>
      )}

      {/* 换个片名找源弹窗 */}
      {showKeywordModal &&
        createPortal(
          <div
            role="dialog"
            aria-modal="true"
            className="fixed inset-0 z-50 isolate flex items-end justify-center p-0 sm:items-center sm:p-4"
            onPointerDown={e => {
              keywordBackdropDownRef.current = e.target === e.currentTarget;
            }}
            onClick={e => {
              if (keywordBackdropDownRef.current && e.target === e.currentTarget) {
                setShowKeywordModal(false);
              }
              keywordBackdropDownRef.current = false;
            }}
          >
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-0 bg-black/75 backdrop-blur-sm [transform:translateZ(0)]"
            />
            <form
              onSubmit={handleCustomKeywordSearch}
              onClick={e => e.stopPropagation()}
              className="safe-bottom-sheet relative z-10 max-h-[88dvh] w-full max-w-md overflow-y-auto overscroll-contain rounded-t-2xl border-t border-white/12 bg-[#12141a] p-5 shadow-2xl [transform:translateZ(0)] sm:rounded-2xl sm:border"
            >
              <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15 sm:hidden" />
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-medium text-white">多词补搜 / 换个片名</h2>
                  <p className="mt-1 text-xs text-zinc-400">
                    支持保留现有结果增量补搜（推荐用于去标点、英文原名、年份/季数），或清空重搜
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="关闭"
                  onClick={() => setShowKeywordModal(false)}
                  className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <input
                type="search"
                enterKeyHint="search"
                autoFocus={!isMobileDevice()}
                value={keywordDraft}
                onChange={e => setKeywordDraft(e.target.value)}
                placeholder="输入去标点片名、英文原名或年份…"
                className="mt-4 h-11 w-full rounded-lg border border-white/10 bg-black/30 px-3 text-base text-white focus:border-amber-400/60 focus:outline-none sm:h-10 sm:text-sm"
              />
              {smartSearchVariants.length > 0 && (
                <div className="mt-3">
                  <p className="mb-1.5 text-[11px] text-zinc-400">推荐扩展词（点击即可增量补搜）</p>
                  <div className="flex flex-wrap gap-1.5">
                    {smartSearchVariants.map(variant => (
                      <button
                        key={variant}
                        type="button"
                        onClick={() => {
                          setShowKeywordModal(false);
                          triggerSupplementKeyword(variant);
                        }}
                        className="rounded-lg border border-sky-400/25 bg-sky-500/10 px-2.5 py-1 text-xs text-sky-200 transition hover:border-sky-400/50 hover:bg-sky-500/20"
                      >
                        + {variant}
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div className="mt-4 flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowKeywordModal(false)}
                  className="h-10 rounded-lg border border-white/10 px-3.5 text-xs text-zinc-300 hover:bg-white/10 sm:h-9"
                >
                  取消
                </button>
                {allCandidates.length > 0 && (
                  <button
                    type="button"
                    onClick={e => handleCustomKeywordSearch(e, 'reset')}
                    className="h-10 rounded-lg border border-white/12 bg-white/[0.05] px-3.5 text-xs text-zinc-200 hover:bg-white/10 sm:h-9"
                  >
                    清空重搜
                  </button>
                )}
                <button
                  type="submit"
                  className="h-10 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300 sm:h-9"
                >
                  {allCandidates.length > 0 ? '增量补搜（保留现有）' : '开始查找'}
                </button>
              </div>
            </form>
          </div>,
          document.body,
        )}
    </div>
  );
}
