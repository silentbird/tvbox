import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type FormEvent,
} from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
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
import { isPreview } from '../lib/preview';
import { api, proxyImageUrl, tmdbImageUrl } from '../lib/api';
import {
  cancelHoverIntent,
  prefetchPersonDetail,
  prepareVodStart,
  preloadRouteChunk,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { clientCache } from '../lib/clientCache';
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
  resolveEpisodeResume,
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
import { RouteProbeButton } from '../components/RouteProbeButton';
import { EpisodeShelf, TMDBPlaceholderShelf } from '../components/EpisodeShelf';
import { WorkHeader } from '../components/WorkHeader';
import { WorkGallery } from '../components/WorkGallery';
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
  VodMetadata,
  WatchHistoryItem,
  WatchStatus,
} from '../lib/types';

const EMPTY_CANDIDATES: MovieItem[] = [];
const EMPTY_PROGRESS = { finished: 0, total: 0 };
const PICKER_INITIAL_SURE_LIMIT = 36;
const PICKER_INITIAL_POSSIBLE_LIMIT = 16;

interface RouterState {
  searchItem?: TMDBSearchItem;
  previewItem?: Pick<MovieItem, 'vod_name' | 'vod_pic'>;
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
  { value: 'balanced', label: '综合推荐', hint: '置顶 › 集数完整 › 网盘(按体积) › 本机实测清晰度 › 健康速度' },
  { value: 'direct', label: '直链秒播', hint: '非网盘直链 › 集数完整 › 本机实测画质 › 实测速度' },
  { value: 'pan', label: '网盘优先', hint: '夸克 › 百度 › UC › 单集体积推算清晰度' },
  { value: 'quality', label: '清晰度优先', hint: '本机实测/网盘体积推算清晰度 › 码率体积 › 完整度' },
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

  const cachedTmdbDetail = Number.isFinite(tmdbId)
    ? clientCache.peek<{ metadata: VodMetadata }>('tmdb', `detail:${mediaType}:${tmdbId}:${season}`, 6 * 3600_000)
    : undefined;
  const {
    data: tmdbRes,
    isLoading: tmdbLoading,
    error: tmdbError,
  } = useQuery({
    queryKey: ['tmdb', 'detail', mediaType, tmdbId, season],
    queryFn: () => api.tmdbDetail(mediaType, tmdbId, season),
    enabled: Number.isFinite(tmdbId),
    staleTime: 10 * 60_000,
    initialData: cachedTmdbDetail?.data,
    initialDataUpdatedAt: cachedTmdbDetail?.savedAt,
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
    queryKey: ['sites', 'health', 'ranking'],
    queryFn: api.getSiteRankings,
    staleTime: 60_000,
  });

  const pinnedKeysSet = useMemo(
    () => new Set<string>(configData?.pinnedSiteKeys ?? []),
    [configData?.pinnedSiteKeys],
  );
  const healthRecords = siteHealthData?.records;

  const [probeVersion, refreshProbes] = useReducer(value => value + 1, 0);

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
      }),
    [mediaType, meta, pinnedKeysSet, healthRecords, probeVersion],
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
    if (!activeVodSource || !activeTmdbGrouping || !meta) return null;
    const history = historyData?.items.find(
      h => h.siteKey === activeVodSource.siteKey && h.vodId === activeVodSource.vodInfo.vod_id,
    ) ?? tmdbHistory;
    if (!history || (mediaType === 'tv' && history.tmdbSeason && history.tmdbSeason !== season)) return null;
    return resolveEpisodeResume(history, activeVodSource.vodInfo, effectiveFlagIdx, meta, activeTmdbGrouping);
  }, [historyData?.items, tmdbHistory, activeVodSource, effectiveFlagIdx, meta, activeTmdbGrouping, mediaType, season]);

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

  const primaryPlayEpIdx = activeHistory?.episodeIndex ?? activeTmdbGrouping?.playableItems[0]?.primary?.idx ?? 0;

  const preparePlay = useCallback((eIdx: number, intent: 'hover' | 'selected' = 'selected') => {
    if (!activeVodSource || !activeFlag) return;
    void prepareVodStart(activeVodSource.vodInfo, effectiveFlagIdx, eIdx, liveDetail?.site?.direct, intent);
  }, [activeVodSource, activeFlag, effectiveFlagIdx, liveDetail?.site?.direct]);

  useEffect(() => {
    if (!activeFlag?.episodes.length) return;
    preloadRouteChunk('play');
    const timer = window.setTimeout(() => preparePlay(primaryPlayEpIdx), 100);
    return () => window.clearTimeout(timer);
  }, [activeFlag, preparePlay, primaryPlayEpIdx]);

  const openPlay = (eIdx: number) => {
    if (!activeVodSource || !activeFlag) return;
    preparePlay(eIdx);
    const entry = tmdbScanManager.getSavedEntry(workKey);
    if (entry?.seasons[seasonKey]?.length) {
      queryClient.setQueryData(['tmdb', 'sources', 'cache', mediaType, tmdbId], { entry });
    }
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
      { state: {
        fromDetail: true,
        preloadedInfo: activeVodSource.vodInfo,
        resume: eIdx === activeHistory?.episodeIndex ? activeHistory : undefined,
      } },
    );
  };

  const handleGoBack = useCallback(() => navigateBackWithPosterTransition(navigate, '/'), [navigate]);

  if (tmdbLoading) {
    const preview = state.searchItem;
    return (
      <div data-tv-pending="" className="pv-work relative">
        <div className="pv-work-body">
          <WorkHeader
            title={preview?.title || state.previewItem?.vod_name || ''} originalTitle={preview?.originalTitle}
            backdrop={preview && tmdbImageUrl(preview.imageBase, preview.backdropPath, 'w1280')}
            poster={preview ? tmdbImageUrl(preview.imageBase, preview.posterPath, 'w500') : proxyImageUrl(state.previewItem?.vod_pic)}
            overview={preview?.overview} onBack={handleGoBack}
            facts={preview && <><span>{preview.mediaType === 'tv' ? '剧集' : '电影'}</span><span>{preview.year}</span></>}
          />
        </div>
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
  const logoUrl = tmdbImageUrl(meta.imageBase, meta.logoPath, 'w500');
  const relativeDateText = formatRelativeTime(lastSearchDate);

  return (
    <div className="pv-work relative pb-12 sm:pb-20">
      <div className="pv-work-body">
        <WorkHeader
          title={meta.title} originalTitle={meta.originalTitle} logo={logoUrl}
          backdrop={backdropUrl} poster={posterUrl} overview={meta.overview} onBack={handleGoBack}
          tool={(
            <button type="button" onClick={() => {
              setKeywordDraft(customSearchQuery || meta.title);
              setShowKeywordModal(true);
            }}><Search size={17} />换片名找源</button>
          )}
          facts={(
            <>
              {meta.releaseDate && <span>{meta.releaseDate.replace(/^(\d{4})-0?(\d+)-0?(\d+)$/, '$1年$2月$3日')}</span>}
              <span>{meta.country || (meta.mediaType === 'tv' ? '剧集' : '电影')}</span>
              {!!meta.runtime && <span>{meta.runtime} 分钟</span>}
              {meta.certification && <span>{meta.certification}</span>}
              {tvSchedule && <TvScheduleStatusPill schedule={tvSchedule} compact />}
            </>
          )}
          ratings={<MultiRatingBar meta={meta} />}
        >
          <div data-tv-pending={!activeFlag && isFindingSources ? '' : undefined} className="pv-work-actions mt-5 flex flex-col gap-2.5 sm:mt-6 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
            {activeVodSource && activeFlag && (
              <button
                type="button"
                onPointerEnter={() => preparePlay(primaryPlayEpIdx)}
                onFocus={() => preparePlay(primaryPlayEpIdx)}
                onClick={() => openPlay(primaryPlayEpIdx)}
                data-tv-default=""
                className="pv-primary inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] sm:h-10 sm:w-auto sm:px-6"
              >
                <Play className="h-4 w-4 shrink-0 fill-current" />
                {isPreview && activeHistory && (
                  <span className="truncate sm:hidden">
                    续播 · {activeHistory.episodeName || `第 ${activeHistory.episodeIndex + 1} 集`}
                  </span>
                )}
                <span className={isPreview && activeHistory ? 'hidden truncate sm:inline' : 'truncate'}>
                  {activeHistory
                    ? `继续播放 · ${
                        activeTmdbGrouping?.byEpisodeIndex.get(activeHistory.episodeIndex)?.title ||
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
                    : isPreview ? '立即播放' : `立即播放 · ${activeVodSource.siteName}`}
                </span>
                {activeHistory && !isPreview && (
                  <span className="hidden text-xs font-medium opacity-75 sm:inline">
                    · {activeVodSource.siteName}
                  </span>
                )}
              </button>
            )}

            {isPreview && !activeVodSource && !isFindingSources && (
              <button type="button" className="pv-primary" onClick={() => triggerDeepExpand()}>
                <Sparkles size={17} />深度找源
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowSourcePicker(true)}
              className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-white/10 bg-[#12141a] px-4 text-sm font-medium text-zinc-100 transition-colors hover:bg-white/10 sm:w-auto"
            >
              <Layers className="h-4 w-4 text-amber-400" strokeWidth={1.75} />
              <span className="tabular-nums">
                {isPreview && !resolvedSources.length ? (isFindingSources ? '正在查找片源' : '查看片源') : `切换片源 (${resolvedSources.length})`}
              </span>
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
        </WorkHeader>

        {/* 多季选择器 */}
        {meta.seasons.length > 1 && (
          <div className="pv-seasons scroll-fade-r no-scrollbar mt-3.5 flex items-center gap-2 overflow-x-auto pb-1 pr-4 md:mt-5 md:pr-0">
            {meta.seasons.map(s => {
              const active = s.number === season;
              const isWatchingSeason = watchingSeasonNum === s.number;
              return (
                <button
                  key={s.number}
                  type="button"
                  aria-pressed={active}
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
        {tvSchedule && (!isPreview || tvSchedule.nextEpisode) && (
          <TvScheduleStrip
            schedule={tvSchedule}
            seasonCount={meta.seasons.length}
            playableRegularCount={
              activeTmdbGrouping?.isTmdbCanonical ? activeTmdbGrouping.regularCount : undefined
            }
            todayEpisodePlayable={todayEpisodePlayable}
          />
        )}

        {/* 线路与分集画廊区 */}
        <section className="pv-work-sources mt-8 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:mt-10 sm:p-5">
          <div className="pv-source-line mb-4 flex flex-col gap-3 border-b border-white/8 pb-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-sm font-medium text-white">{isPreview ? (meta.mediaType === 'tv' ? '选集' : '播放线路') : '线路'}</h2>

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
                  <RouteProbeButton siteKey={activeVodSource.siteKey} rank={activeVodSource.rank} onMeasured={refreshProbes} />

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
                          aria-pressed={rf.flagIdx === effectiveFlagIdx}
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
                        : activeFlag?.episodes.length
                          ? `${resolvedSources.length} 个片源 · 后台补充中`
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
                    hidden={isPreview && !activeVodSource}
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
            <div className="pv-upcoming">
              <TMDBPlaceholderShelf
                episodes={meta.episodes}
                imageBase={meta.imageBase}
                posterUrl={posterUrl}
                schedule={tvSchedule}
              />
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
                      hidden={isPreview}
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
            </div>
          ) : activeFlag && activeFlag.episodes.length > 0 ? (
            <EpisodeShelf
              episodes={activeFlag.episodes}
              metadata={meta}
              posterUrl={posterUrl}
              schedule={tvSchedule}
              tmdbGrouping={activeTmdbGrouping}
              activeIndex={activeHistory?.episodeIndex}
              activeProgress={activeHistory}
              episodeOverrides={episodeOverrides}
              aiMatches={aiMatches}
              isAiMatching={isAiMatching}
              onPrepare={idx => preparePlay(idx, 'hover')}
              onPlay={openPlay}
              onSetEpisodeOverride={handleSetEpisodeOverride}
            />
          ) : null}
        </section>

        {/* 演职员画廊 */}
        {meta.cast.length > 0 && (
          <section className="pv-cast mt-10">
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
                    <div data-initial={person.name.slice(0, 1)} className="mx-auto h-20 w-20 overflow-hidden rounded-full bg-zinc-900 ring-1 ring-white/10 transition-colors group-hover:ring-amber-400/50">
                      {avatar ? (
                        <img
                          src={avatar}
                          alt={person.name}
                          onError={e => { e.currentTarget.hidden = true; }}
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
        <WorkGallery key={workKey} meta={meta} />
      </div>

      {/* 切换片源弹窗（#9 支持手机端下拉跟手阻尼关闭；关闭时不构建内部上百个片源节点） */}
      <SwipeableSheet
        open={showSourcePicker}
        onClose={() => setShowSourcePicker(false)}
        ariaLabel="选择站点与线路"
      >
        {() => <>
        <div className="pv-source-picker flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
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
                                            title={`本机已实测 ${src.rank.probedCount}/${src.rank.totalNonPanCount} 条线路，综合推荐「${best.source.flag}」`}
                                            className="cb-pill-in rounded bg-amber-400/18 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
                                          >
                                            最优: {best.source.flag}
                                          </span>
                                        )}
                                      {best?.quality.label && (
                                        <span
                                          title={
                                            best.quality.source === 'probe'
                                              ? '本机直测的分辨率'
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
                                              ? '本机直测的响应耗时'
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
                                  <RouteProbeButton siteKey={src.siteKey} rank={src.rank} onMeasured={refreshProbes} />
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
                                      data-tv-default={isPickedFlag ? '' : undefined}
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
        </>}
      </SwipeableSheet>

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
