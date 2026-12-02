import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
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
  User,
  X,
} from 'lucide-react';
import { api, subscribeSiteSearch, tmdbImageUrl } from '../lib/api';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  checkEpisodeMismatch,
  matchEpisodeRef,
  matchSource,
  shouldNumberByOrder,
  type SourceMatchResult,
  type SourceMatchTarget,
} from '../lib/tmdbMatcher';
import {
  buildRankContext,
  compareRankedSources,
  evaluateSourceRank,
  type RankedFlag,
  type SourceRankMeta,
  type SourceSortMode,
} from '../lib/sourceRanking';
import { EpisodeShelf, TMDBPlaceholderShelf } from '../components/EpisodeShelf';
import { MultiRatingBar } from '../components/MultiRatingBar';
import { WatchStatusControl } from '../components/WatchStatusControl';
import type {
  MovieItem,
  SourceStoreEntry,
  StoredResolvedSource,
  StoredSourceHit,
  TMDBMediaType,
  TMDBSearchItem,
  VodInfo,
  WatchStatus,
} from '../lib/types';

interface RouterState {
  searchItem?: TMDBSearchItem;
  candidates?: MovieItem[];
  searchedAllSites?: boolean;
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
  { value: 'balanced', label: '综合推荐', hint: '集数完整 › 网盘(夸克/百度/UC) › 清晰度' },
  { value: 'pan', label: '网盘优先', hint: '夸克 › 百度 › UC › 其他网盘 › 清晰度' },
  { value: 'quality', label: '清晰度优先', hint: '4K/原盘 › 1080P/蓝光 › 体积 › 完整度' },
  { value: 'episodes', label: '集数最全', hint: '正片完整度 › 总条目数 › 网盘' },
];

function formatFlagHint(rf: RankedFlag): string | null {
  const parts: string[] = [];
  const flagUpper = rf.source.flag.toUpperCase();
  if (rf.quality.label && !flagUpper.includes(rf.quality.label.toUpperCase())) {
    parts.push(rf.quality.label);
  }
  if (rf.quality.sizeLabel) {
    parts.push(rf.quality.sizeLabel);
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

function hitToMovie(h: StoredSourceHit): MovieItem {
  return {
    vod_id: h.vodId,
    vod_name: h.vodName,
    vod_year: h.vodYear,
    sourceKey: h.siteKey,
    sourceName: h.siteName,
  };
}

function movieToHit(m: MovieItem): StoredSourceHit {
  return {
    siteKey: m.sourceKey || '',
    siteName: m.sourceName,
    vodId: m.vod_id,
    vodName: m.vod_name,
    vodYear: m.vod_year,
  };
}

export function TMDBDetailPage() {
  const { mediaType: rawType = 'tv', id: rawId = '' } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const mediaType: TMDBMediaType = rawType === 'movie' ? 'movie' : 'tv';
  const tmdbId = Number.parseInt(rawId, 10);
  const season =
    mediaType === 'tv' ? Math.max(1, Number.parseInt(searchParams.get('season') || '1', 10) || 1) : 1;
  const seasonKey = mediaType === 'tv' ? String(season) : '0';

  const state = (location.state ?? {}) as RouterState;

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

  const meta = tmdbRes?.metadata ?? null;
  useDocumentTitle(meta?.title || state.searchItem?.title || undefined);

  // 服务端持久化缓存（对应 iOS SourceStore）
  const savedEntryRef = useRef<SourceStoreEntry | null>(null);
  const [cacheHydrated, setCacheHydrated] = useState(false);
  const [lastSearchDate, setLastSearchDate] = useState<number | null>(null);
  const [cachedSiteCount, setCachedSiteCount] = useState<number>(0);

  // 全季候选池 & 检索状态
  const [allCandidates, setAllCandidates] = useState<MovieItem[]>(() => state.candidates ?? []);
  const [hasSearchedSites, setHasSearchedSites] = useState<boolean>(false);
  const [searchingSites, setSearchingSites] = useState(false);
  const [searchProgress, setSearchProgress] = useState({ finished: 0, total: 0 });
  const [customSearchQuery, setCustomSearchQuery] = useState<string | null>(null);
  const [searchEpoch, setSearchEpoch] = useState(0);

  // 已拉回详情的片源池（按 `${siteKey}|${vodId}` 缓存）
  const detailCacheRef = useRef<Map<string, { siteKey: string; siteName: string; info: VodInfo }>>(
    new Map(),
  );
  const requestedSetRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  const batchSessionRef = useRef(0);
  const [detailCacheVersion, setDetailCacheVersion] = useState(0);
  const [loadingDetailBatches, setLoadingDetailBatches] = useState(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // 选中的片源与线路（selectedFlagIdx 为 null 时自动取排序最佳线路）
  const [selectedSourceId, setSelectedSourceId] = useState<string | null>(null);
  const [selectedFlagIdx, setSelectedFlagIdx] = useState<number | null>(null);
  const [sourceSortMode, setSourceSortMode] = useState<SourceSortMode>('balanced');

  // 弹窗状态
  const [showSourcePicker, setShowSourcePicker] = useState(false);
  const [showKeywordModal, setShowKeywordModal] = useState(false);
  const [keywordDraft, setKeywordDraft] = useState('');
  const [togglingFav, setTogglingFav] = useState(false);

  // 单集手动对应 & AI 匹配
  const [episodeOverrides, setEpisodeOverrides] = useState<Record<string, string>>({});
  const [aiMatches, setAiMatches] = useState<Record<string, string>>({});
  const [isAiMatching, setIsAiMatching] = useState(false);

  // 第一步：进入作品时先从服务端读取持久化片源缓存（刷新页面秒开，不重搜 90+ 站点！）
  useEffect(() => {
    if (!Number.isFinite(tmdbId)) return;
    let cancelled = false;

    setCacheHydrated(false);
    savedEntryRef.current = null;
    detailCacheRef.current.clear();
    requestedSetRef.current.clear();
    batchSessionRef.current += 1;
    setLoadingDetailBatches(0);

    void api
      .getSourceCache(mediaType, tmdbId)
      .then(({ entry }) => {
        if (cancelled) return;
        savedEntryRef.current = entry;

        if (entry) {
          // 恢复全季 hits 和已缓存各季的详情
          for (const seasonList of Object.values(entry.seasons ?? {})) {
            for (const src of seasonList) {
              const key = `${src.siteKey}|${src.vodInfo.vod_id}`;
              detailCacheRef.current.set(key, {
                siteKey: src.siteKey,
                siteName: src.siteName,
                info: src.vodInfo,
              });
              requestedSetRef.current.add(key);
            }
          }

          // 合并路由带来的新候选与缓存 hits
          const mergedHits = [...entry.hits.map(hitToMovie)];
          const seen = new Set(mergedHits.map(m => `${m.sourceKey}|${m.vod_id}`));
          for (const c of state.candidates ?? []) {
            const k = `${c.sourceKey}|${c.vod_id}`;
            if (!seen.has(k)) {
              seen.add(k);
              mergedHits.push(c);
            }
          }

          setAllCandidates(mergedHits);
          setLastSearchDate(entry.date);
          setCachedSiteCount(entry.siteCount);
          if (entry.customKeyword) {
            setCustomSearchQuery(entry.customKeyword);
          }
          setHasSearchedSites(true);
          setDetailCacheVersion(v => v + 1);
        } else if (state.searchedAllSites && (state.candidates?.length ?? 0) > 0) {
          // 搜索页已经扫完所有站点并把候选带过来了
          setAllCandidates(state.candidates ?? []);
          setLastSearchDate(Date.now());
          setHasSearchedSites(true);
        } else {
          setAllCandidates(state.candidates ?? []);
          setHasSearchedSites(false);
        }
        setCacheHydrated(true);
      })
      .catch(() => {
        if (cancelled) return;
        setHasSearchedSites(Boolean(state.searchedAllSites && (state.candidates?.length ?? 0) > 0));
        setCacheHydrated(true);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mediaType, tmdbId]);

  // 切季时恢复该季上次选中的站点和线路
  useEffect(() => {
    const savedSel = savedEntryRef.current?.selectedBySeason?.[seasonKey];
    if (savedSel) {
      setSelectedSourceId(savedSel.sourceId);
      setSelectedFlagIdx(savedSel.flagIdx);
    } else {
      setSelectedSourceId(null);
      setSelectedFlagIdx(null);
    }
  }, [seasonKey, cacheHydrated]);

  const matchTarget = useMemo<SourceMatchTarget | null>(() => {
    if (!meta) return null;
    const titles = [meta.title, meta.originalTitle, customSearchQuery].filter((x): x is string =>
      Boolean(x && x.trim()),
    );
    const yearNum = meta.releaseDate ? Number.parseInt(meta.releaseDate.slice(0, 4), 10) : null;
    return {
      mediaType: meta.mediaType,
      titles,
      season: meta.mediaType === 'tv' ? season : null,
      year: yearNum && Number.isFinite(yearNum) ? yearNum : null,
      episodeCount: meta.episodeCount ?? (meta.episodes.length > 0 ? meta.episodes.length : null),
    };
  }, [meta, season, customSearchQuery]);

  const activeKeyword = customSearchQuery ?? meta?.title ?? state.searchItem?.title ?? '';

  // 第二步：只有在服务端无缓存（或用户主动点“重新检索”/“换个片名”）时才流式扫全部站点
  useEffect(() => {
    if (!cacheHydrated || !activeKeyword || !matchTarget || hasSearchedSites) return;
    let cancelled = false;

    setSearchingSites(true);
    setSearchProgress({ finished: 0, total: 0 });
    const anySeasonTarget: SourceMatchTarget = { ...matchTarget, season: null };

    const unsubscribe = subscribeSiteSearch(
      activeKeyword,
      evt => {
        if (cancelled) return;
        if (evt.type === 'start') {
          setSearchProgress({ finished: 0, total: evt.total });
          setCachedSiteCount(evt.total);
        } else if (evt.type === 'site') {
          setSearchProgress({ finished: evt.finished, total: evt.total });
          setCachedSiteCount(evt.total);
          if (evt.items.length > 0) {
            const hits = evt.items.filter(
              item => matchSource(item.vod_name, item.vod_year, anySeasonTarget) !== null,
            );
            if (hits.length > 0) {
              setAllCandidates(prev => {
                const seen = new Set(prev.map(p => `${p.sourceKey}|${p.vod_id}`));
                const merged = [...prev];
                for (const h of hits) {
                  const key = `${h.sourceKey}|${h.vod_id}`;
                  if (!seen.has(key)) {
                    seen.add(key);
                    merged.push(h);
                  }
                }
                return merged;
              });
            }
          }
        } else if (evt.type === 'done') {
          setSearchProgress({ finished: evt.finished, total: evt.total });
          setCachedSiteCount(evt.total);
          setLastSearchDate(Date.now());
          setSearchingSites(false);
          setHasSearchedSites(true);
        }
      },
      () => {
        if (!cancelled) {
          setLastSearchDate(Date.now());
          setSearchingSites(false);
          setHasSearchedSites(true);
        }
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
      setSearchingSites(false);
    };
  }, [cacheHydrated, activeKeyword, matchTarget, hasSearchedSites, searchEpoch]);

  // 过滤匹配当前季的候选站点（精准匹配排最前）
  const seasonCandidates = useMemo(() => {
    if (!matchTarget) return [] as Array<{ movie: MovieItem; match: SourceMatchResult }>;
    const list: Array<{ movie: MovieItem; match: SourceMatchResult }> = [];
    const seen = new Set<string>();
    for (const movie of allCandidates) {
      if (!movie.sourceKey) continue;
      const key = `${movie.sourceKey}|${movie.vod_id}`;
      if (seen.has(key)) continue;
      const m = matchSource(movie.vod_name, movie.vod_year, matchTarget);
      if (!m) continue;
      seen.add(key);
      list.push({ movie, match: m });
    }
    return list.sort(
      (a, b) => (a.match.confidence === 'sure' ? -1 : 1) - (b.match.confidence === 'sure' ? -1 : 1),
    );
  }, [allCandidates, matchTarget]);

  // 分批并发拉取尚未缓存详情的候选片源（如果该季已在 SourceStore 里恢复则 0 请求！）
  useEffect(() => {
    if (!cacheHydrated) return;

    const surePending = seasonCandidates.filter(
      ({ movie, match }) =>
        match.confidence === 'sure' &&
        !detailCacheRef.current.has(`${movie.sourceKey}|${movie.vod_id}`) &&
        !requestedSetRef.current.has(`${movie.sourceKey}|${movie.vod_id}`),
    );
    const possiblePending = seasonCandidates
      .filter(
        ({ movie, match }) =>
          match.confidence === 'possible' &&
          !detailCacheRef.current.has(`${movie.sourceKey}|${movie.vod_id}`) &&
          !requestedSetRef.current.has(`${movie.sourceKey}|${movie.vod_id}`),
      )
      .slice(0, 12);

    const queue = [...surePending, ...possiblePending];
    if (queue.length === 0) return;

    const sessionId = batchSessionRef.current;
    const batches: Array<typeof queue> = [];
    for (let i = 0; i < queue.length; i += 10) {
      batches.push(queue.slice(i, i + 10));
    }

    for (const item of queue) {
      requestedSetRef.current.add(`${item.movie.sourceKey}|${item.movie.vod_id}`);
    }

    const isStale = () => !mountedRef.current || batchSessionRef.current !== sessionId;

    const runBatches = async () => {
      setLoadingDetailBatches(c => c + 1);
      try {
        for (const batch of batches) {
          if (isStale()) return;
          try {
            const res = await api.batchSpiderDetails(
              batch.map(({ movie }) => ({ siteKey: movie.sourceKey!, vodId: movie.vod_id })),
            );
            if (isStale()) return;
            for (const r of res.results) {
              detailCacheRef.current.set(`${r.siteKey}|${r.vodId}`, {
                siteKey: r.siteKey,
                siteName: r.siteName,
                info: r.info,
              });
            }
            setDetailCacheVersion(v => v + 1);
          } catch {
            // 忽略单批异常
          }
        }
      } finally {
        if (!isStale()) {
          setLoadingDetailBatches(c => Math.max(0, c - 1));
        }
      }
    };

    void runBatches();
  }, [cacheHydrated, seasonCandidates]);

  const loadingDetails = loadingDetailBatches > 0;

  const rankContext = useMemo(() => buildRankContext(mediaType, meta), [mediaType, meta]);

  // 当前季全部可用片源（含集数复查、非影视降权、以及集数完整度/网盘/清晰度综合排序）
  const resolvedSources = useMemo<ResolvedVodSource[]>(() => {
    void detailCacheVersion;
    if (!matchTarget) return [];
    const list: ResolvedVodSource[] = [];
    for (const { movie, match } of seasonCandidates) {
      const id = `${movie.sourceKey}|${movie.vod_id}`;
      const cached = detailCacheRef.current.get(id);
      if (!cached || cached.info.sources.length === 0) continue;

      const rank = evaluateSourceRank(
        cached.siteKey,
        cached.siteName,
        cached.info,
        rankContext,
        sourceSortMode,
      );

      const maxEp = Math.max(0, ...cached.info.sources.map(s => s.episodes.length));
      const mismatch = checkEpisodeMismatch(maxEp, matchTarget);
      const reasons = [
        match.reason,
        mismatch,
        rank.isNonVideo ? '非影视站点' : null,
      ].filter((r): r is string => Boolean(r));
      const finalMatch: SourceMatchResult =
        reasons.length > 0
          ? {
              confidence: 'possible',
              reason: reasons.join(' · '),
            }
          : match;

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
  }, [seasonCandidates, matchTarget, detailCacheVersion, rankContext, sourceSortMode]);

  const sureSources = useMemo(
    () => resolvedSources.filter(s => s.match.confidence === 'sure'),
    [resolvedSources],
  );
  const possibleSources = useMemo(
    () => resolvedSources.filter(s => s.match.confidence === 'possible'),
    [resolvedSources],
  );

  const isFindingSources = !cacheHydrated || searchingSites || loadingDetails;

  // 持久化当前检索结果到服务端 SourceStore（搜索与拉详情均完成后写盘）
  const persistCache = useCallback(
    (overrideSelection?: { sourceId: string; flagIdx: number }) => {
      if (!meta || !Number.isFinite(tmdbId)) return;
      const existing = savedEntryRef.current;
      const storedSources: StoredResolvedSource[] = resolvedSources.map(s => ({
        id: s.id,
        siteKey: s.siteKey,
        siteName: s.siteName,
        vodInfo: s.vodInfo,
        confidence: s.match.confidence,
        reason: s.match.reason,
      }));
      const selectedBySeason = { ...(existing?.selectedBySeason ?? {}) };
      if (overrideSelection) {
        selectedBySeason[seasonKey] = overrideSelection;
      }

      const nextEntry: SourceStoreEntry = {
        keyword: activeKeyword || meta.title,
        customKeyword: customSearchQuery,
        date: lastSearchDate || Date.now(),
        siteCount: cachedSiteCount || existing?.siteCount || 0,
        hits: allCandidates.filter(m => m.sourceKey).map(movieToHit),
        seasons: {
          ...(existing?.seasons ?? {}),
          [seasonKey]: storedSources,
        },
        selectedBySeason,
      };
      savedEntryRef.current = nextEntry;
      void api.saveSourceCache(mediaType, tmdbId, nextEntry).catch(() => {
        // ignore save error
      });
    },
    [
      meta,
      tmdbId,
      resolvedSources,
      seasonKey,
      activeKeyword,
      customSearchQuery,
      lastSearchDate,
      cachedSiteCount,
      allCandidates,
      mediaType,
    ],
  );

  const lastSavedSignatureRef = useRef<string>('');
  useEffect(() => {
    if (!cacheHydrated || !hasSearchedSites || searchingSites || loadingDetails || !meta) return;
    const sig = `${mediaType}_${tmdbId}_${seasonKey}_${allCandidates.length}_${resolvedSources.map(s => s.id).join(',')}`;
    if (lastSavedSignatureRef.current === sig) return;
    lastSavedSignatureRef.current = sig;
    persistCache();
  }, [
    cacheHydrated,
    hasSearchedSites,
    searchingSites,
    loadingDetails,
    meta,
    mediaType,
    tmdbId,
    seasonKey,
    allCandidates.length,
    resolvedSources,
    persistCache,
  ]);

  // 自动选用最佳片源（跳过非影视站点，优先取排序最佳线路）
  const activeVodSource = useMemo(() => {
    if (selectedSourceId) {
      const hit = resolvedSources.find(s => s.id === selectedSourceId);
      if (hit) return hit;
    }
    if (sureSources.length > 0) return sureSources[0];
    if (!isFindingSources && resolvedSources.length > 0) {
      return resolvedSources.find(s => !s.rank.isNonVideo) ?? resolvedSources[0];
    }
    return null;
  }, [selectedSourceId, resolvedSources, sureSources, isFindingSources]);

  const effectiveFlagIdx =
    selectedFlagIdx !== null && activeVodSource?.vodInfo.sources[selectedFlagIdx]
      ? selectedFlagIdx
      : activeVodSource?.rank.bestFlag?.flagIdx ?? 0;

  const activeFlag =
    activeVodSource?.vodInfo.sources[effectiveFlagIdx] ?? activeVodSource?.vodInfo.sources[0] ?? null;

  const handlePickSource = (sourceId: string, flagIdx: number) => {
    setSelectedSourceId(sourceId);
    setSelectedFlagIdx(flagIdx);
    setShowSourcePicker(false);
    persistCache({ sourceId, flagIdx });
  };

  // 手动触发「重新检索」：清空旧缓存并重新扫全部站点
  const triggerFullRescan = (newCustomKeyword?: string) => {
    if (newCustomKeyword !== undefined) {
      setCustomSearchQuery(newCustomKeyword);
    }
    savedEntryRef.current = null;
    detailCacheRef.current.clear();
    requestedSetRef.current.clear();
    batchSessionRef.current += 1;
    setLoadingDetailBatches(0);
    lastSavedSignatureRef.current = '';
    setAllCandidates([]);
    setSelectedSourceId(null);
    setSelectedFlagIdx(null);
    setDetailCacheVersion(v => v + 1);
    setHasSearchedSites(false);
    setSearchEpoch(e => e + 1);
  };

  // 加载手动分集覆盖 & 按需触发 AI 匹配
  const episodeGroupKey =
    activeVodSource && meta
      ? `${activeVodSource.siteKey}|${activeVodSource.vodInfo.vod_name}|${meta.tmdbID}|S${season}`
      : '';

  useEffect(() => {
    if (!episodeGroupKey) {
      setEpisodeOverrides({});
      setAiMatches({});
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

  useEffect(() => {
    if (!meta || meta.mediaType !== 'tv' || !activeFlag || !episodeGroupKey) return;
    const names = activeFlag.episodes.map(e => e.name);
    if (names.length <= 1) return;
    const byOrder = shouldNumberByOrder(names);
    const pending = names.filter(
      (name, idx) =>
        episodeOverrides[name] === undefined && matchEpisodeRef(name, idx, byOrder, meta) === null,
    );
    if (pending.length === 0) return;

    let cancelled = false;
    setIsAiMatching(true);
    void api
      .matchEpisodesWithAi({
        groupKey: episodeGroupKey,
        title: activeVodSource?.vodInfo.vod_name || meta.title,
        names: pending,
        tmdbType: meta.mediaType,
        tmdbID: meta.tmdbID,
        season,
      })
      .then(res => {
        if (!cancelled && Object.keys(res.matches).length > 0) {
          setAiMatches(prev => ({ ...prev, ...res.matches }));
        }
      })
      .catch(() => {
        // ignore
      })
      .finally(() => {
        if (!cancelled) setIsAiMatching(false);
      });

    return () => {
      cancelled = true;
    };
  }, [meta, activeFlag, episodeGroupKey, episodeOverrides, activeVodSource, season]);

  const handleSetEpisodeOverride = async (episodeName: string, ref: string | null) => {
    if (!episodeGroupKey) return;
    const res = await api.setEpisodeOverride(episodeGroupKey, episodeName, ref);
    setEpisodeOverrides(res.overrides);
  };

  // 观影清单与历史状态
  const { data: favData } = useQuery({
    queryKey: ['favorites'],
    queryFn: () => api.getFavorites(),
  });
  const { data: historyData } = useQuery({ queryKey: ['history'], queryFn: api.getHistory });

  const currentFavorite = useMemo(
    () =>
      favData?.items.find(
        f =>
          (f.tmdbType === mediaType && f.tmdbId === tmdbId) ||
          Boolean(
            activeVodSource &&
              f.siteKey === activeVodSource.siteKey &&
              f.vodId === activeVodSource.vodInfo.vod_id,
          ),
      ) ?? null,
    [favData?.items, mediaType, tmdbId, activeVodSource],
  );

  const activeHistory = useMemo(() => {
    if (!activeVodSource) return null;
    return (
      historyData?.items.find(
        h => h.siteKey === activeVodSource.siteKey && h.vodId === activeVodSource.vodInfo.vod_id,
      ) ?? null
    );
  }, [historyData, activeVodSource]);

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

  const handleCustomKeywordSearch = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = keywordDraft.trim();
    if (!trimmed) return;
    setShowKeywordModal(false);
    triggerFullRescan(trimmed);
  };

  const openPlay = (eIdx: number) => {
    if (!activeVodSource || !activeFlag) return;
    const sIdx = Math.max(0, activeVodSource.vodInfo.sources.indexOf(activeFlag));
    const q = new URLSearchParams({
      source: String(sIdx),
      ep: String(eIdx),
      tmdbType: mediaType,
      tmdbId: String(tmdbId),
    });
    if (mediaType === 'tv') {
      q.set('season', String(season));
    }
    navigate(
      `/play/${encodeURIComponent(activeVodSource.siteKey)}/${encodeURIComponent(activeVodSource.vodInfo.vod_id)}?${q.toString()}`,
    );
  };

  if (tmdbLoading) {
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
          onClick={() => navigate(-1)}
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
    <div className="relative pb-20">
      {backdropUrl && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[480px] overflow-hidden">
          <img
            src={backdropUrl}
            alt=""
            className="h-full w-full object-cover object-top opacity-45"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-[#0b0c10]/35 via-[#0b0c10]/75 to-[#0b0c10]" />
          <div className="absolute inset-0 bg-gradient-to-r from-[#0b0c10]/90 via-[#0b0c10]/30 to-transparent" />
        </div>
      )}

      <div className="relative mx-auto max-w-[1320px] px-4 pt-6 sm:px-6">
        <div className="mb-6 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => navigate(-1)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-black/45 px-3.5 py-1.5 text-xs font-medium text-zinc-200 backdrop-blur-md hover:bg-white/12 hover:text-white"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            返回
          </button>

          <button
            type="button"
            onClick={() => {
              setKeywordDraft(customSearchQuery || meta.title);
              setShowKeywordModal(true);
            }}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-black/45 px-3.5 py-1.5 text-xs font-medium text-zinc-300 backdrop-blur-md transition hover:border-amber-400/40 hover:text-amber-200"
          >
            <Search className="h-3.5 w-3.5 text-amber-400" />
            换个片名找源
          </button>
        </div>

        {/* 头部信息区 */}
        <div className="flex flex-col gap-6 md:flex-row md:gap-8">
          <div className="w-44 shrink-0 overflow-hidden rounded-2xl bg-zinc-900 shadow-2xl ring-1 ring-white/15 sm:w-52">
            {posterUrl ? (
              <img src={posterUrl} alt={meta.title} className="aspect-[2/3] w-full object-cover" />
            ) : (
              <div className="flex aspect-[2/3] items-center justify-center text-sm text-zinc-600">
                暂无海报
              </div>
            )}
          </div>

          <div className="flex flex-1 flex-col justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-sky-400/15 px-2 py-0.5 text-xs font-medium text-sky-300 ring-1 ring-sky-400/25">
                  TMDB · {meta.mediaType === 'tv' ? '剧集' : '电影'}
                </span>
                {meta.certification && (
                  <span className="rounded-md border border-white/20 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200">
                    {meta.certification}
                  </span>
                )}
                {meta.releaseDate && (
                  <span className="rounded-md bg-white/8 px-2 py-0.5 text-xs text-zinc-300">
                    {meta.releaseDate}
                  </span>
                )}
                {meta.runtime && (
                  <span className="inline-flex items-center gap-1 rounded-md bg-white/8 px-2 py-0.5 text-xs text-zinc-300">
                    <Clock className="h-3 w-3 text-zinc-400" />
                    {meta.runtime} 分钟
                  </span>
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
                  <h1 className="text-2xl font-bold tracking-tight text-white sm:text-4xl">
                    {meta.title}
                  </h1>
                  {meta.originalTitle && meta.originalTitle !== meta.title && (
                    <p className="mt-1 text-sm text-zinc-400">{meta.originalTitle}</p>
                  )}
                </div>
              )}

              <MultiRatingBar meta={meta} className="mt-3.5" />

              {meta.genres.length > 0 && (
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {meta.genres.map(g => (
                    <span
                      key={g}
                      className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-0.5 text-xs text-zinc-300"
                    >
                      {g}
                    </span>
                  ))}
                </div>
              )}

              {meta.overview && (
                <p className="mt-4 max-w-3xl text-sm leading-6 text-zinc-200/90">{meta.overview}</p>
              )}

              {/* 多季选择器 */}
              {meta.seasons.length > 1 && (
                <div className="no-scrollbar mt-5 flex items-center gap-2 overflow-x-auto pb-1">
                  {meta.seasons.map(s => {
                    const active = s.number === season;
                    return (
                      <button
                        key={s.number}
                        type="button"
                        onClick={() => setSearchParams({ season: String(s.number) }, { replace: true })}
                        className={`shrink-0 rounded-xl px-3.5 py-1.5 text-xs font-medium transition ${
                          active
                            ? 'bg-white text-zinc-950 shadow'
                            : 'border border-white/10 bg-white/[0.05] text-zinc-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        {s.name || `第 ${s.number} 季`}
                        {s.episodeCount ? ` (${s.episodeCount})` : ''}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* 操作按钮栏 */}
            <div className="mt-6 flex flex-wrap items-center gap-3">
              {activeVodSource && activeFlag && (
                <button
                  type="button"
                  onClick={() =>
                    openPlay(
                      activeHistory && activeHistory.sourceIndex === effectiveFlagIdx
                        ? activeHistory.episodeIndex
                        : 0,
                    )
                  }
                  className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-6 py-2.5 text-sm font-semibold text-zinc-950 shadow-lg shadow-amber-400/20 transition hover:bg-amber-300"
                >
                  <Play className="h-4 w-4 fill-current" />
                  立即播放 · {activeVodSource.siteName}
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowSourcePicker(true)}
                className="inline-flex items-center gap-2 rounded-xl border border-white/12 bg-white/[0.06] px-4 py-2.5 text-sm font-medium text-zinc-100 transition hover:bg-white/12"
              >
                <Layers className="h-4 w-4 text-amber-400" />
                切换片源 ({resolvedSources.length})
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
        <section className="mt-10 rounded-2xl border border-white/8 bg-white/[0.025] p-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-white">线路</h2>

              {activeVodSource && (
                <>
                  <button
                    type="button"
                    onClick={() => setShowSourcePicker(true)}
                    className="inline-flex items-center gap-1.5 rounded-full bg-amber-400/15 px-3 py-1 text-xs font-semibold text-amber-300 ring-1 ring-amber-400/30 hover:bg-amber-400/25"
                  >
                    <span>{activeVodSource.siteName}</span>
                    {activeVodSource.match.reason && (
                      <span className="text-[10px] text-amber-200/80">
                        · {activeVodSource.match.reason}
                      </span>
                    )}
                  </button>

                  <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto">
                    {activeVodSource.rank.rankedFlags.map(rf => {
                      const hint = formatFlagHint(rf);
                      return (
                        <button
                          key={`${rf.source.flag}_${rf.flagIdx}`}
                          type="button"
                          onClick={() => handlePickSource(activeVodSource.id, rf.flagIdx)}
                          className={`shrink-0 rounded-full px-3.5 py-1 text-xs font-medium transition ${
                            rf.flagIdx === effectiveFlagIdx
                              ? 'bg-amber-400 text-zinc-950'
                              : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12 hover:text-white'
                          }`}
                        >
                          {rf.source.flag}
                          {hint ? ` · ${hint}` : ''} ({rf.rawCount})
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            <div className="flex items-center gap-2 text-xs text-zinc-400">
              {isFindingSources ? (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  {searchingSites
                    ? `检索站点 ${searchProgress.finished}/${searchProgress.total || '...'}`
                    : '正在加载线路...'}
                </span>
              ) : (
                <>
                  <span>
                    {[
                      resolvedSources.length > 0 ? `${resolvedSources.length} 个片源` : '暂无片源',
                      relativeDateText ? `已缓存 · ${relativeDateText}` : '',
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  <button
                    type="button"
                    onClick={() => triggerFullRescan()}
                    title="重新检索全部站点（覆盖当前缓存）"
                    className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-zinc-300 hover:bg-white/12 hover:text-white"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                  </button>
                </>
              )}
            </div>
          </div>

          {!activeVodSource ? (
            <div>
              {!isFindingSources && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-white/8 bg-white/[0.03] px-4 py-3 text-xs text-zinc-300">
                  <span>
                    未在已配置站点找到「{meta.title}
                    {meta.mediaType === 'tv' && meta.seasons.length > 1 ? ` 第 ${season} 季` : ''}
                    」的精准资源，可换个片名再搜或查看原始站点结果。
                  </span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setKeywordDraft(meta.title);
                        setShowKeywordModal(true);
                      }}
                      className="rounded-lg bg-white/10 px-3 py-1.5 text-white hover:bg-white/15"
                    >
                      换个片名搜索
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        navigate(`/search?q=${encodeURIComponent(meta.title)}&mode=sites`)
                      }
                      className="rounded-lg bg-amber-400/15 px-3 py-1.5 text-amber-300 hover:bg-amber-400/25"
                    >
                      查看原始站点结果
                    </button>
                  </div>
                </div>
              )}

              <TMDBPlaceholderShelf
                episodes={meta.episodes}
                imageBase={meta.imageBase}
                posterUrl={posterUrl}
              />
            </div>
          ) : activeFlag && activeFlag.episodes.length > 0 ? (
            <EpisodeShelf
              episodes={activeFlag.episodes}
              metadata={meta}
              posterUrl={posterUrl}
              activeIndex={
                activeHistory && activeHistory.sourceIndex === effectiveFlagIdx
                  ? activeHistory.episodeIndex
                  : undefined
              }
              activeProgress={
                activeHistory && activeHistory.sourceIndex === effectiveFlagIdx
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
                  <div
                    key={`${person.name}_${idx}`}
                    className="w-28 shrink-0 rounded-2xl border border-white/6 bg-white/[0.025] p-2.5 text-center"
                  >
                    <div className="mx-auto h-20 w-20 overflow-hidden rounded-full bg-zinc-900 ring-1 ring-white/10">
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
                    <p className="mt-2.5 line-clamp-1 text-xs font-medium text-zinc-100">
                      {person.name}
                    </p>
                    <p className="mt-0.5 line-clamp-1 text-[11px] text-zinc-500">
                      {person.isDirector ? '导演' : person.character || '演员'}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* 切换片源弹窗 */}
      {showSourcePicker && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
          onClick={() => setShowSourcePicker(false)}
        >
          <div
            className="flex max-h-[82vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-white/12 bg-[#12141a] shadow-2xl"
            onClick={e => e.stopPropagation()}
          >
            <div className="flex items-center justify-between border-b border-white/8 px-5 py-4">
              <div>
                <h2 className="text-base font-semibold text-white">选择站点与线路</h2>
                <p className="mt-0.5 text-xs text-zinc-400">
                  已找到 {sureSources.length} 个精准匹配，{possibleSources.length} 个可能相关
                  {cachedSiteCount > 0 && relativeDateText
                    ? ` · 上次检索 ${relativeDateText} (${cachedSiteCount} 站)`
                    : ''}
                </p>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setShowSourcePicker(false);
                    triggerFullRescan();
                  }}
                  title="重新检索全部站点"
                  className="rounded-lg border border-white/10 px-2.5 py-1.5 text-xs text-zinc-300 hover:bg-white/10 hover:text-white"
                >
                  重新检索
                </button>
                <button
                  type="button"
                  onClick={() => setShowSourcePicker(false)}
                  className="rounded-lg p-1.5 text-zinc-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="border-b border-white/8 bg-white/[0.02] px-5 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {SORT_MODE_OPTIONS.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => setSourceSortMode(opt.value)}
                      title={opt.hint}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-medium transition ${
                        sourceSortMode === opt.value
                          ? 'bg-amber-400 text-zinc-950'
                          : 'bg-white/[0.05] text-zinc-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <span className="text-[11px] text-zinc-500">
                  {SORT_MODE_OPTIONS.find(o => o.value === sourceSortMode)?.hint}
                </span>
              </div>
            </div>

            <div className="flex-1 space-y-5 overflow-y-auto p-4">
              {resolvedSources.length === 0 ? (
                <p className="py-10 text-center text-xs text-zinc-400">
                  {isFindingSources ? '正在加载更多片源...' : '暂无可用片源'}
                </p>
              ) : (
                <>
                  {sureSources.length > 0 && (
                    <div>
                      <h3 className="mb-2 text-xs font-medium text-emerald-300">精准匹配</h3>
                      <div className="space-y-2">
                        {sureSources.map(src => {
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
                                  {best?.quality.label && (
                                    <span
                                      className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                        best.quality.tier >= 60
                                          ? 'bg-amber-400/20 text-amber-300'
                                          : best.quality.tier >= 40
                                            ? 'bg-violet-500/20 text-violet-300'
                                            : best.quality.tier <= 15
                                              ? 'bg-rose-500/15 text-rose-300'
                                              : 'bg-white/10 text-zinc-300'
                                      }`}
                                    >
                                      {best.quality.label}
                                      {best.quality.sizeLabel ? ` · ${best.quality.sizeLabel}` : ''}
                                    </span>
                                  )}
                                  {!best?.quality.label && best?.quality.sizeLabel && (
                                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300">
                                      {best.quality.sizeLabel}
                                    </span>
                                  )}
                                  <span className="truncate text-xs font-normal text-zinc-400">
                                    {src.vodInfo.vod_name}
                                  </span>
                                </div>
                                {isCurrent && <Check className="h-4 w-4 shrink-0 text-amber-400" />}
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
                        {possibleSources.map(src => {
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
                                    {src.vodInfo.vod_name}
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
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 换个片名找源弹窗 */}
      {showKeywordModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md"
          onClick={() => setShowKeywordModal(false)}
        >
          <form
            onSubmit={handleCustomKeywordSearch}
            onClick={e => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-white/12 bg-[#12141a] p-5 shadow-2xl"
          >
            <h2 className="text-base font-semibold text-white">换个片名搜索片源</h2>
            <p className="mt-1 text-xs text-zinc-400">
              用别名、原名或更短的关键词在所有已配置站点重新匹配
            </p>
            <input
              type="text"
              autoFocus
              value={keywordDraft}
              onChange={e => setKeywordDraft(e.target.value)}
              className="mt-4 w-full rounded-xl border border-white/10 bg-black/30 px-3.5 py-2.5 text-sm text-white focus:border-amber-400/60 focus:outline-none"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowKeywordModal(false)}
                className="rounded-xl border border-white/10 px-4 py-2 text-xs text-zinc-300 hover:bg-white/10"
              >
                取消
              </button>
              <button
                type="submit"
                className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
              >
                重新查找
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
