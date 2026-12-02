import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronRight,
  Clock,
  Compass,
  Dices,
  EyeOff,
  Film,
  Flame,
  Loader2,
  Play,
  RefreshCw,
  Settings2,
  SlidersHorizontal,
  Sparkles,
  Star,
  X,
} from 'lucide-react';
import { api, proxyImageUrl, tmdbImageUrl } from '../lib/api';
import {
  countDoubanActiveFilters,
  countTmdbActiveFilters,
  doubanFilterToApiParams,
  doubanFilterToUrlPatch,
  parseDoubanFilterFromUrl,
  parseTmdbFilterFromUrl,
  tmdbFilterToApiParams,
  tmdbFilterToUrlPatch,
  type DoubanFilterState,
  type TMDBFilterState,
} from '../lib/discoverFilters';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import {
  buildWatchStatusIndex,
  lookupWatchFavorite,
  WATCH_STATUS_META,
} from '../lib/watchStatus';
import { DiscoverFilterPanel } from '../components/DiscoverFilterPanel';
import { MovieCard } from '../components/MovieCard';
import { RandomPickCard, type RandomPickTarget } from '../components/RandomPickCard';
import type { MovieItem, SiteBean, TMDBDiscoverCategory, TMDBSearchItem, WatchHistoryItem } from '../lib/types';

function isContentSite(site: SiteBean): boolean {
  if (typeof site.executable === 'boolean') return site.executable;
  if (site.type === 8) {
    return Boolean(site.catNodeApi) && site.websiteBundleType !== 4;
  }
  return site.type === 1 || site.type === 0 || site.type === 4;
}

const TMDB_DISCOVER_TABS: Array<{ id: TMDBDiscoverCategory; label: string }> = [
  { id: 'trending', label: '本周趋势' },
  { id: 'movie_popular', label: '热门电影' },
  { id: 'tv_popular', label: '热门剧集' },
  { id: 'movie_top', label: '高分电影' },
  { id: 'tv_top', label: '高分剧集' },
];

function buildPlayUrl(item: WatchHistoryItem): string {
  const params = new URLSearchParams({
    source: String(item.sourceIndex),
    ep: String(item.episodeIndex),
  });
  if (item.tmdbType && item.tmdbId) {
    params.set('tmdbType', item.tmdbType);
    params.set('tmdbId', String(item.tmdbId));
    if (item.tmdbSeason) params.set('season', String(item.tmdbSeason));
  }
  return `/play/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}?${params.toString()}`;
}

export function HomePage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const { data: config, isLoading: configLoading } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
  });

  const { data: historyData } = useQuery({
    queryKey: ['history'],
    queryFn: api.getHistory,
    staleTime: 15_000,
  });

  const { data: favoritesData } = useQuery({
    queryKey: ['favorites'],
    queryFn: () => api.getFavorites(),
    staleTime: 30_000,
  });

  const watchStatusIndex = useMemo(
    () => buildWatchStatusIndex(favoritesData?.items ?? []),
    [favoritesData?.items],
  );
  const watchedCount = useMemo(
    () =>
      favoritesData?.counts?.watched ??
      (favoritesData?.items ?? []).filter(i => i.status === 'watched').length,
    [favoritesData],
  );

  const hideWatched = searchParams.get('hw') === '1';

  const continueWatching = useMemo(() => {
    const items = historyData?.items ?? [];
    return items.slice(0, 12);
  }, [historyData?.items]);

  const contentSites = useMemo(() => {
    const disabled = new Set(config?.disabledSiteKeys ?? []);
    return (config?.sites ?? []).filter(s => isContentSite(s) && !disabled.has(s.key));
  }, [config?.sites, config?.disabledSiteKeys]);

  // 浏览状态全部同步在 URL query 中，点进详情返回可精准保留分类/筛选/页码
  const viewParam = searchParams.get('view');
  const activeView: 'tmdb' | 'douban' | string = useMemo(() => {
    if (viewParam === 'tmdb' || viewParam === 'douban') return viewParam;
    if (viewParam && contentSites.some(s => s.key === viewParam)) return viewParam;
    if (config?.currentSiteKey && contentSites.some(s => s.key === config.currentSiteKey)) {
      return config.currentSiteKey;
    }
    return 'douban';
  }, [viewParam, contentSites, config?.currentSiteKey]);

  const isTmdbView = activeView === 'tmdb';
  const isDoubanView = activeView === 'douban';
  const activeSite =
    !isTmdbView && !isDoubanView ? contentSites.find(s => s.key === activeView) ?? null : null;

  useDocumentTitle(isTmdbView ? 'TMDB 发现' : activeSite ? activeSite.name : undefined);

  const tmdbCatParam = searchParams.get('tcat');
  const tmdbTab: TMDBDiscoverCategory | 'filter' =
    tmdbCatParam === 'filter'
      ? 'filter'
      : TMDB_DISCOVER_TABS.some(t => t.id === tmdbCatParam)
        ? (tmdbCatParam as TMDBDiscoverCategory)
        : 'trending';
  const isTmdbFilter = isTmdbView && tmdbTab === 'filter';
  const tmdbFilter = useMemo<TMDBFilterState>(
    () => parseTmdbFilterFromUrl(searchParams),
    [searchParams],
  );
  const tmdbFilterCount = useMemo(() => countTmdbActiveFilters(tmdbFilter), [tmdbFilter]);

  const doubanCat = searchParams.get('dcat') || 'hot';
  const isDoubanFilter = isDoubanView && doubanCat === 'filter';
  const doubanFilter = useMemo<DoubanFilterState>(
    () => parseDoubanFilterFromUrl(searchParams),
    [searchParams],
  );
  const doubanFilterCount = useMemo(() => countDoubanActiveFilters(doubanFilter), [doubanFilter]);

  const selectedTid = searchParams.get('tid') || '';
  const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1);

  const extendFilters = useMemo<Record<string, string>>(() => {
    const raw = searchParams.get('ext');
    if (!raw) return {};
    try {
      const parsed = JSON.parse(raw) as Record<string, string>;
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }, [searchParams]);

  const updateUrlParams = (patch: Record<string, string | null>, replace = false) => {
    const next = new URLSearchParams(searchParams);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setSearchParams(next, { replace });
  };

  const toggleHideWatched = () => {
    updateUrlParams({ hw: hideWatched ? null : '1' }, true);
  };

  const {
    data: tmdbDiscover,
    isLoading: tmdbLoading,
    error: tmdbError,
    refetch: refetchTmdbDiscover,
  } = useQuery({
    queryKey: ['tmdb', 'discover', tmdbTab, page],
    queryFn: () => api.discoverTmdb(tmdbTab as TMDBDiscoverCategory, page),
    enabled: isTmdbView && !isTmdbFilter,
    staleTime: 10 * 60_000,
  });

  const {
    data: tmdbFiltered,
    isLoading: tmdbFilterLoading,
    error: tmdbFilterError,
    refetch: refetchTmdbFilter,
  } = useQuery({
    queryKey: ['tmdb', 'filter', tmdbFilter, page],
    queryFn: () => api.filterTmdb(tmdbFilterToApiParams(tmdbFilter, page)),
    enabled: isTmdbFilter,
    staleTime: 10 * 60_000,
  });

  const activeTmdbData = isTmdbFilter ? tmdbFiltered : tmdbDiscover;

  const { data: doubanCats } = useQuery({
    queryKey: ['douban', 'categories'],
    queryFn: api.doubanCategories,
    enabled: isDoubanView,
    staleTime: 30 * 60_000,
  });

  const {
    data: doubanData,
    isLoading: doubanLoading,
    error: doubanError,
    refetch: refetchDouban,
  } = useQuery({
    queryKey: ['douban', 'list', doubanCat, page],
    queryFn: () => api.doubanList(doubanCat, page),
    enabled: isDoubanView && !isDoubanFilter,
    staleTime: 10 * 60_000,
  });

  const {
    data: doubanFiltered,
    isLoading: doubanFilterLoading,
    error: doubanFilterError,
    refetch: refetchDoubanFilter,
  } = useQuery({
    queryKey: ['douban', 'filter', doubanFilter, page],
    queryFn: () => api.filterDouban(doubanFilterToApiParams(doubanFilter, page)),
    enabled: isDoubanFilter,
    staleTime: 10 * 60_000,
  });

  const {
    data: siteHome,
    isLoading: siteHomeLoading,
    error: siteHomeError,
    refetch: refetchSiteHome,
  } = useQuery({
    queryKey: ['spider', 'home', activeSite?.key],
    queryFn: () => api.spiderHome(activeSite!.key),
    enabled: Boolean(activeSite),
    staleTime: 5 * 60_000,
  });

  const {
    data: siteCategory,
    isLoading: siteCatLoading,
    error: siteCatError,
    refetch: refetchSiteCategory,
  } = useQuery({
    queryKey: ['spider', 'category', activeSite?.key, selectedTid, page, extendFilters],
    queryFn: () => api.spiderCategory(activeSite!.key, selectedTid, page, extendFilters),
    enabled: Boolean(activeSite && selectedTid),
    staleTime: 3 * 60_000,
  });

  // 「随便挑一部」随机抽签状态（切换视角或筛选条件自动重置）
  const [randomPick, setRandomPick] = useState<RandomPickTarget | null>(null);
  const [pickingRandom, setPickingRandom] = useState(false);
  const [randomTip, setRandomTip] = useState<string | null>(null);
  const seenPickKeysRef = useRef<Set<string>>(new Set());

  const randomContextKey = useMemo(() => {
    const hwKey = hideWatched ? ':hw1' : ':hw0';
    if (isTmdbView) {
      return (isTmdbFilter ? `tmdb:filter:${JSON.stringify(tmdbFilter)}` : `tmdb:${tmdbTab}`) + hwKey;
    }
    if (isDoubanView) {
      return (isDoubanFilter ? `douban:filter:${JSON.stringify(doubanFilter)}` : `douban:${doubanCat}`) + hwKey;
    }
    return `site:${activeSite?.key ?? ''}${hwKey}`;
  }, [isTmdbView, isTmdbFilter, tmdbFilter, tmdbTab, isDoubanView, isDoubanFilter, doubanFilter, doubanCat, activeSite?.key, hideWatched]);

  useEffect(() => {
    setRandomPick(null);
    setRandomTip(null);
    seenPickKeysRef.current.clear();
  }, [randomContextKey]);

  const isTmdbItemWatched = (item: TMDBSearchItem): boolean =>
    lookupWatchFavorite(watchStatusIndex, {
      tmdbType: item.mediaType,
      tmdbId: item.tmdbID,
      title: item.title,
    })?.status === 'watched';

  const isMovieItemWatched = (item: MovieItem, siteKey?: string): boolean =>
    lookupWatchFavorite(watchStatusIndex, {
      siteKey: siteKey || item.sourceKey,
      vodId: item.vod_id,
      title: item.vod_name,
    })?.status === 'watched';

  const handlePickRandom = async () => {
    if (pickingRandom) return;
    setPickingRandom(true);
    setRandomTip(null);

    try {
      if (isTmdbView) {
        const filterPool = (items: TMDBSearchItem[]) =>
          hideWatched ? items.filter(it => !isTmdbItemWatched(it)) : items;
        const currentItems = activeTmdbData?.items ?? [];
        const maxSamplePages = Math.max(1, Math.min(8, activeTmdbData?.totalPages ?? 1));
        const shouldExploreOtherPage =
          maxSamplePages > 1 &&
          (seenPickKeysRef.current.size >= 2 || filterPool(currentItems).length === 0);

        let pool: TMDBSearchItem[] = filterPool(currentItems);
        if (shouldExploreOtherPage) {
          const attempts = Math.min(3, maxSamplePages);
          for (let attempt = 0; attempt < attempts; attempt += 1) {
            const randomPage = Math.floor(Math.random() * maxSamplePages) + 1;
            const fetched = isTmdbFilter
              ? await queryClient.fetchQuery({
                  queryKey: ['tmdb', 'filter', tmdbFilter, randomPage],
                  queryFn: () => api.filterTmdb(tmdbFilterToApiParams(tmdbFilter, randomPage)),
                  staleTime: 10 * 60_000,
                })
              : await queryClient.fetchQuery({
                  queryKey: ['tmdb', 'discover', tmdbTab, randomPage],
                  queryFn: () => api.discoverTmdb(tmdbTab as TMDBDiscoverCategory, randomPage),
                  staleTime: 10 * 60_000,
                });
            const filtered = filterPool(fetched.items);
            if (filtered.length > 0) {
              pool = filtered;
              break;
            }
          }
        } else if (pool.length === 0 && currentItems.length === 0) {
          const fetched = isTmdbFilter
            ? await queryClient.fetchQuery({
                queryKey: ['tmdb', 'filter', tmdbFilter, 1],
                queryFn: () => api.filterTmdb(tmdbFilterToApiParams(tmdbFilter, 1)),
                staleTime: 10 * 60_000,
              })
            : await queryClient.fetchQuery({
                queryKey: ['tmdb', 'discover', tmdbTab, 1],
                queryFn: () => api.discoverTmdb(tmdbTab as TMDBDiscoverCategory, 1),
                staleTime: 10 * 60_000,
              });
          pool = filterPool(fetched.items);
        }

        if (pool.length === 0) {
          setRandomTip(
            hideWatched
              ? '当前条件下抽样到的作品都已标记为「已看」，试试放宽条件或关闭「隐藏已看」。'
              : '当前筛选条件下暂无可推荐作品，试试放宽评分或减少题材条件。',
          );
          return;
        }

        let unseen = pool.filter(
          item => !seenPickKeysRef.current.has(`${item.mediaType}:${item.tmdbID}`),
        );
        if (unseen.length === 0) {
          seenPickKeysRef.current.clear();
          unseen = pool;
        }
        const chosen = unseen[Math.floor(Math.random() * unseen.length)];
        seenPickKeysRef.current.add(`${chosen.mediaType}:${chosen.tmdbID}`);
        setRandomPick({ source: 'tmdb', item: chosen });
        return;
      }

      if (isDoubanView) {
        const filterPool = (items: MovieItem[]) =>
          hideWatched ? items.filter(it => !isMovieItemWatched(it)) : items;
        // 豆瓣接口频率较敏感：优先从已加载列表抽签，抽完本页再请求下一页
        let rawPool = isDoubanFilter ? doubanFiltered?.items ?? [] : doubanData?.items ?? [];
        if (rawPool.length === 0) {
          if (isDoubanFilter) {
            const fetched = await queryClient.fetchQuery({
              queryKey: ['douban', 'filter', doubanFilter, page],
              queryFn: () => api.filterDouban(doubanFilterToApiParams(doubanFilter, page)),
              staleTime: 10 * 60_000,
            });
            rawPool = fetched.items;
          } else {
            const fetched = await queryClient.fetchQuery({
              queryKey: ['douban', 'list', doubanCat, page],
              queryFn: () => api.doubanList(doubanCat, page),
              staleTime: 10 * 60_000,
            });
            rawPool = fetched.items;
          }
        }

        let pool = filterPool(rawPool);
        let unseen = pool.filter(item => !seenPickKeysRef.current.has(item.vod_id || item.vod_name));
        if (unseen.length === 0) {
          const canFetchNext = isDoubanFilter ? Boolean(doubanFiltered?.hasMore) && page < 5 : page < 5;
          if (canFetchNext) {
            const nextPage = page + 1;
            const fetched = isDoubanFilter
              ? await queryClient.fetchQuery({
                  queryKey: ['douban', 'filter', doubanFilter, nextPage],
                  queryFn: () => api.filterDouban(doubanFilterToApiParams(doubanFilter, nextPage)),
                  staleTime: 10 * 60_000,
                })
              : await queryClient.fetchQuery({
                  queryKey: ['douban', 'list', doubanCat, nextPage],
                  queryFn: () => api.doubanList(doubanCat, nextPage),
                  staleTime: 10 * 60_000,
                });
            const nextFiltered = filterPool(fetched.items);
            if (nextFiltered.length > 0) {
              pool = nextFiltered;
              unseen = nextFiltered.filter(
                item => !seenPickKeysRef.current.has(item.vod_id || item.vod_name),
              );
            }
          }
          if (unseen.length === 0 && pool.length > 0) {
            seenPickKeysRef.current.clear();
            unseen = pool;
          }
        }

        if (unseen.length === 0) {
          setRandomTip(
            hideWatched
              ? '当前列表中的作品都已标记为「已看」，试试翻页、放宽条件或关闭「隐藏已看」。'
              : '当前筛选条件下暂无可推荐作品，试试放宽评分或减少标签条件。',
          );
          return;
        }

        const chosen = unseen[Math.floor(Math.random() * unseen.length)];
        seenPickKeysRef.current.add(chosen.vod_id || chosen.vod_name);
        setRandomPick({ source: 'douban', item: chosen });
      }
    } catch (err) {
      setRandomTip(err instanceof Error ? err.message : '随机挑选失败，请稍后重试');
    } finally {
      setPickingRandom(false);
    }
  };

  const handleSelectView = async (target: 'tmdb' | 'douban' | string) => {
    const next = new URLSearchParams();
    next.set('view', target);
    setSearchParams(next);

    if (target === 'douban' || target === 'tmdb') {
      if (config?.currentSiteKey !== null) {
        await api.setCurrentSite(null);
        await queryClient.invalidateQueries({ queryKey: ['config'] });
      }
    } else if (config?.currentSiteKey !== target) {
      await api.setCurrentSite(target);
      await queryClient.invalidateQueries({ queryKey: ['config'] });
    }
  };

  const handleRemoveHistory = async (id: string) => {
    await api.deleteHistory(id);
    await queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const activeFilters = selectedTid ? siteHome?.filters?.[selectedTid] ?? [] : [];
  const rawVideos = activeSite
    ? selectedTid
      ? siteCategory?.videos ?? []
      : siteHome?.videos ?? []
    : isDoubanView
      ? isDoubanFilter
        ? doubanFiltered?.items ?? []
        : doubanData?.items ?? []
      : [];

  const rawTmdbItems = activeTmdbData?.items ?? [];
  const displayedTmdbItems = hideWatched
    ? rawTmdbItems.filter(it => !isTmdbItemWatched(it))
    : rawTmdbItems;
  const hiddenTmdbCount = rawTmdbItems.length - displayedTmdbItems.length;

  const videos =
    hideWatched && (isDoubanView || activeSite)
      ? rawVideos.filter(it => !isMovieItemWatched(it, activeSite?.key))
      : rawVideos;
  const hiddenVideoCount = rawVideos.length - videos.length;

  const isLoading =
    configLoading ||
    (isTmdbView
      ? isTmdbFilter
        ? tmdbFilterLoading
        : tmdbLoading
      : isDoubanView
        ? isDoubanFilter
          ? doubanFilterLoading
          : doubanLoading
        : selectedTid
          ? siteCatLoading
          : siteHomeLoading);

  const activeError = isTmdbView
    ? isTmdbFilter
      ? tmdbFilterError
      : tmdbError
    : isDoubanView
      ? isDoubanFilter
        ? doubanFilterError
        : doubanError
      : selectedTid
        ? siteCatError
        : siteHomeError;

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-16 pt-6 sm:px-6">
      {/* 未配置提示条 */}
      {!configLoading && (!config?.apiUrl || contentSites.length === 0) && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] px-5 py-4">
          <div className="flex items-start gap-3">
            <Sparkles className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div>
              <p className="text-sm font-medium text-amber-100">尚未导入 TVBox 视频源</p>
              <p className="mt-0.5 text-xs text-zinc-400">
                当前正在浏览推荐榜单。导入你的 CatNode 配置包（index.js.md5）或 JSON 配置源后即可搜索并直接观看。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 transition hover:bg-amber-300"
          >
            <Settings2 className="h-3.5 w-3.5" />
            去配置视频源
          </button>
        </div>
      )}

      {/* 继续观看横栏 */}
      {continueWatching.length > 0 && (
        <section className="mb-6">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-amber-400" />
              <h2 className="text-sm font-semibold text-white">继续观看</h2>
            </div>
            <Link
              to="/history"
              className="inline-flex items-center gap-0.5 text-xs text-zinc-400 transition hover:text-amber-300"
            >
              全部记录
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="no-scrollbar flex gap-3 overflow-x-auto pb-1">
            {continueWatching.map(item => {
              const isFinished =
                item.duration > 0 && (item.progress <= 0 || item.progress >= item.duration * 0.95);
              const pct = isFinished
                ? 100
                : item.duration > 0
                  ? Math.min(100, Math.round((item.progress / item.duration) * 100))
                  : 0;
              const img = proxyImageUrl(item.vodPic);
              return (
                <div
                  key={item.id}
                  className="group relative flex w-[252px] shrink-0 gap-3 rounded-2xl border border-white/8 bg-white/[0.03] p-2.5 transition hover:border-amber-400/40 hover:bg-white/[0.06]"
                >
                  <button
                    type="button"
                    onClick={() => navigate(buildPlayUrl(item))}
                    className="relative h-20 w-14 shrink-0 overflow-hidden rounded-lg bg-zinc-900"
                  >
                    {img ? (
                      <img src={img} alt={item.vodName} loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-zinc-600">
                        <Film className="h-5 w-5" />
                      </div>
                    )}
                    <div className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition group-hover:opacity-100">
                      <Play className="h-5 w-5 fill-white text-white" />
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate(buildPlayUrl(item))}
                    className="flex min-w-0 flex-1 flex-col justify-between py-0.5 text-left"
                  >
                    <div className="pr-5">
                      <p className="truncate text-xs font-semibold text-white group-hover:text-amber-300">
                        {item.vodName}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                        {item.episodeName || `第 ${item.episodeIndex + 1} 集`}
                      </p>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[10px] text-zinc-500">
                        <span className="truncate">
                          {isFinished
                            ? '已看完'
                            : item.progress > 0
                              ? formatDuration(item.progress)
                              : '刚开始'}
                        </span>
                        {pct > 0 && <span className="text-amber-300 tabular-nums">{pct}%</span>}
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                        <div className="h-full rounded-full bg-amber-400" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation();
                      void handleRemoveHistory(item.id);
                    }}
                    title="从继续观看移除"
                    className="absolute right-2 top-2 rounded-md p-1 text-zinc-500 opacity-0 transition group-hover:opacity-100 hover:bg-white/10 hover:text-rose-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 站点/发现切换栏 */}
      <section className="mb-5">
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
          <button
            type="button"
            onClick={() => void handleSelectView('tmdb')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium transition ${
              isTmdbView
                ? 'bg-amber-400 text-zinc-950 shadow-lg shadow-amber-400/15'
                : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            TMDB 发现
          </button>

          <button
            type="button"
            onClick={() => void handleSelectView('douban')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-4 py-1.5 text-sm font-medium transition ${
              isDoubanView
                ? 'bg-amber-400 text-zinc-950 shadow-lg shadow-amber-400/15'
                : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
            }`}
          >
            <Compass className="h-3.5 w-3.5" />
            豆瓣热门
          </button>

          {contentSites.map(site => (
            <button
              key={site.key}
              type="button"
              onClick={() => void handleSelectView(site.key)}
              className={`shrink-0 rounded-full px-4 py-1.5 text-sm font-medium transition ${
                activeSite?.key === site.key
                  ? 'bg-white text-zinc-950 shadow-lg'
                  : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.09] hover:text-white'
              }`}
            >
              {site.name}
            </button>
          ))}
        </div>
      </section>

      {/* 二级分类栏：TMDB 发现 / 豆瓣频道 / 站点分类 */}
      {isTmdbView ? (
        <div className="mb-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto py-1">
              {TMDB_DISCOVER_TABS.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => updateUrlParams({ view: 'tmdb', tcat: tab.id, page: null })}
                  className={`shrink-0 rounded-xl border px-3.5 py-1.5 text-xs font-medium transition ${
                    tmdbTab === tab.id
                      ? 'border-white/20 bg-white/15 text-white'
                      : 'border-transparent text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => updateUrlParams({ view: 'tmdb', tcat: 'filter', page: null })}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-medium transition ${
                  isTmdbFilter
                    ? 'border-amber-400/45 bg-amber-400/20 text-amber-300'
                    : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:border-amber-400/35 hover:text-amber-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                筛选找片
                {tmdbFilterCount > 0 && (
                  <span className="rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold leading-none text-zinc-950 tabular-nums">
                    {tmdbFilterCount}
                  </span>
                )}
              </button>
            </div>

            {!isTmdbFilter && (
              <div className="flex items-center gap-2">
                {(watchedCount > 0 || hideWatched) && (
                  <button
                    type="button"
                    onClick={toggleHideWatched}
                    title="隐藏已标记为「已看」的影片（随机抽签也会跳过）"
                    className={`inline-flex shrink-0 items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                      hideWatched
                        ? 'border-violet-400/45 bg-violet-500/20 text-violet-200'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    隐藏已看
                  </button>
                )}
                <button
                  type="button"
                  disabled={pickingRandom}
                  onClick={() => void handlePickRandom()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/12 px-3 py-1.5 text-xs font-medium text-amber-300 transition hover:bg-amber-400/22 disabled:opacity-50"
                >
                  <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} />
                  随便挑一部
                </button>
              </div>
            )}
          </div>

          {isTmdbFilter && (
            <DiscoverFilterPanel
              mode="tmdb"
              value={tmdbFilter}
              onChange={next => updateUrlParams(tmdbFilterToUrlPatch(next))}
              totalResults={tmdbFiltered?.totalResults}
              pickingRandom={pickingRandom}
              onPickRandom={() => void handlePickRandom()}
              hideWatched={hideWatched}
              watchedCount={watchedCount}
              onToggleHideWatched={toggleHideWatched}
            />
          )}
        </div>
      ) : isDoubanView ? (
        <div className="mb-5">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto py-1">
              {(doubanCats?.categories ?? []).map(cat => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => updateUrlParams({ view: 'douban', dcat: cat.id, page: null })}
                  className={`shrink-0 rounded-xl border px-3.5 py-1.5 text-xs font-medium transition ${
                    doubanCat === cat.id
                      ? 'border-white/20 bg-white/15 text-white'
                      : 'border-transparent text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
              <button
                type="button"
                onClick={() => updateUrlParams({ view: 'douban', dcat: 'filter', page: null })}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-medium transition ${
                  isDoubanFilter
                    ? 'border-amber-400/45 bg-amber-400/20 text-amber-300'
                    : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:border-amber-400/35 hover:text-amber-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                筛选找片
                {doubanFilterCount > 0 && (
                  <span className="rounded-full bg-amber-400 px-1.5 py-0.5 text-[10px] font-bold leading-none text-zinc-950 tabular-nums">
                    {doubanFilterCount}
                  </span>
                )}
              </button>
            </div>

            {!isDoubanFilter && (
              <div className="flex items-center gap-2">
                {(watchedCount > 0 || hideWatched) && (
                  <button
                    type="button"
                    onClick={toggleHideWatched}
                    title="隐藏已标记为「已看」的影片（随机抽签也会跳过）"
                    className={`inline-flex shrink-0 items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                      hideWatched
                        ? 'border-violet-400/45 bg-violet-500/20 text-violet-200'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" />
                    隐藏已看
                  </button>
                )}
                <button
                  type="button"
                  disabled={pickingRandom}
                  onClick={() => void handlePickRandom()}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-amber-400/30 bg-amber-400/12 px-3 py-1.5 text-xs font-medium text-amber-300 transition hover:bg-amber-400/22 disabled:opacity-50"
                >
                  <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} />
                  随便挑一部
                </button>
              </div>
            )}
          </div>

          {isDoubanFilter && (
            <DiscoverFilterPanel
              mode="douban"
              value={doubanFilter}
              onChange={next => updateUrlParams(doubanFilterToUrlPatch(next))}
              pickingRandom={pickingRandom}
              onPickRandom={() => void handlePickRandom()}
              hideWatched={hideWatched}
              watchedCount={watchedCount}
              onToggleHideWatched={toggleHideWatched}
            />
          )}
        </div>
      ) : (
        siteHome &&
        siteHome.categories.length > 0 && (
          <div className="mb-5 space-y-3">
            <div className="no-scrollbar flex items-center gap-2 overflow-x-auto py-1">
              <button
                type="button"
                onClick={() => updateUrlParams({ tid: null, page: null, ext: null })}
                className={`shrink-0 rounded-xl border px-3.5 py-1.5 text-xs font-medium transition ${
                  selectedTid === ''
                    ? 'border-white/20 bg-white/15 text-white'
                    : 'border-transparent text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                }`}
              >
                推荐
              </button>
              {siteHome.categories.map(cat => (
                <button
                  key={cat.type_id}
                  type="button"
                  onClick={() => updateUrlParams({ tid: cat.type_id, page: null, ext: null })}
                  className={`shrink-0 rounded-xl border px-3.5 py-1.5 text-xs font-medium transition ${
                    selectedTid === cat.type_id
                      ? 'border-white/20 bg-white/15 text-white'
                      : 'border-transparent text-zinc-400 hover:bg-white/6 hover:text-zinc-200'
                  }`}
                >
                  {cat.type_name}
                </button>
              ))}
            </div>

            {/* 筛选行 */}
            {activeFilters.length > 0 && (
              <div className="space-y-2 rounded-2xl border border-white/8 bg-white/[0.025] p-3.5">
                {activeFilters.map(filter => (
                  <div key={filter.key} className="flex items-start gap-3">
                    <span className="mt-1 w-12 shrink-0 text-xs text-zinc-500">{filter.name}</span>
                    <div className="flex flex-wrap gap-1.5">
                      {filter.value.map(opt => {
                        const selected = (extendFilters[filter.key] ?? '') === opt.v;
                        return (
                          <button
                            key={`${filter.key}_${opt.v}`}
                            type="button"
                            onClick={() => {
                              const next = { ...extendFilters };
                              if (!opt.v) {
                                delete next[filter.key];
                              } else {
                                next[filter.key] = opt.v;
                              }
                              updateUrlParams({
                                page: null,
                                ext: Object.keys(next).length > 0 ? JSON.stringify(next) : null,
                              });
                            }}
                            className={`rounded-lg px-2.5 py-1 text-xs transition ${
                              selected
                                ? 'bg-amber-400/20 text-amber-300 ring-1 ring-amber-400/40'
                                : 'text-zinc-400 hover:bg-white/8 hover:text-zinc-200'
                            }`}
                          >
                            {opt.n}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      )}

      {/* 「随便挑一部」抽签提示或聚焦推荐卡 */}
      {randomTip && (
        <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-2.5 text-xs text-amber-200">
          <span>{randomTip}</span>
          <button
            type="button"
            onClick={() => setRandomTip(null)}
            className="rounded-md p-1 text-amber-300/70 hover:bg-white/10 hover:text-amber-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {randomPick && (isTmdbView || isDoubanView) && (
        <RandomPickCard
          pick={randomPick}
          loading={pickingRandom}
          onReroll={() => void handlePickRandom()}
          onClose={() => setRandomPick(null)}
          onOpen={() => {
            if (randomPick.source === 'tmdb') {
              navigate(`/tmdb/${randomPick.item.mediaType}/${randomPick.item.tmdbID}`, {
                state: { searchItem: randomPick.item },
              });
            } else {
              navigate(`/search?q=${encodeURIComponent(randomPick.item.vod_name)}`);
            }
          }}
        />
      )}

      {/* 内容网格 */}
      {isLoading ? (
        <div className="flex min-h-[360px] flex-col items-center justify-center gap-3 text-zinc-400">
          <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
          <p className="text-sm">正在加载片单...</p>
        </div>
      ) : activeError ? (
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-8 text-center">
          <p className="text-sm text-rose-300">
            {activeError instanceof Error ? activeError.message : '加载失败'}
          </p>
          <button
            type="button"
            onClick={() => {
              if (isTmdbView) {
                if (isTmdbFilter) void refetchTmdbFilter();
                else void refetchTmdbDiscover();
              } else if (isDoubanView) {
                if (isDoubanFilter) void refetchDoubanFilter();
                else void refetchDouban();
              } else if (selectedTid) void refetchSiteCategory();
              else void refetchSiteHome();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/8 px-4 py-2 text-xs font-medium text-white hover:bg-white/14"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </button>
        </div>
      ) : isTmdbView ? (
        displayedTmdbItems.length === 0 ? (
          <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-8 text-center text-sm text-zinc-400">
            <p>
              {hiddenTmdbCount > 0
                ? `本页 ${hiddenTmdbCount} 部影片均已标记为「已看」。`
                : isTmdbFilter
                  ? '没有符合当前筛选条件的作品，试试减少题材组合或适当放宽评分/年代。'
                  : '暂无 TMDB 推荐内容，请检查设置页中的 TMDB 连接。'}
            </p>
            {hiddenTmdbCount > 0 && (
              <button
                type="button"
                onClick={toggleHideWatched}
                className="rounded-xl border border-white/12 bg-white/8 px-4 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/14"
              >
                显示已看影片
              </button>
            )}
          </div>
        ) : (
          <>
            {hiddenTmdbCount > 0 && (
              <div className="mb-3 flex items-center justify-between rounded-xl border border-violet-400/20 bg-violet-500/[0.07] px-3.5 py-2 text-xs text-violet-200">
                <span>已隐藏本页 {hiddenTmdbCount} 部已看影片</span>
                <button
                  type="button"
                  onClick={toggleHideWatched}
                  className="underline decoration-violet-300/60 underline-offset-2 hover:text-white"
                >
                  显示全部
                </button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-5 xl:gap-5">
              {displayedTmdbItems.map(item => {
                const poster = tmdbImageUrl(item.imageBase, item.posterPath, 'w342');
                const fav = lookupWatchFavorite(watchStatusIndex, {
                  tmdbType: item.mediaType,
                  tmdbId: item.tmdbID,
                  title: item.title,
                });
                return (
                  <button
                    key={`${item.mediaType}_${item.tmdbID}`}
                    type="button"
                    onClick={() =>
                      navigate(`/tmdb/${item.mediaType}/${item.tmdbID}`, {
                        state: { searchItem: item },
                      })
                    }
                    className="group flex flex-col text-left focus:outline-none"
                  >
                    <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/8 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:ring-amber-400/45 group-hover:shadow-xl group-hover:shadow-black/50">
                      {poster ? (
                        <img
                          src={poster}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-600">
                          <Film className="h-8 w-8" />
                          <span className="max-w-[80%] truncate text-xs">{item.title}</span>
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />
                      <span className="absolute left-2 top-2 rounded-md bg-black/70 px-1.5 py-0.5 text-[10px] font-medium text-sky-300 backdrop-blur-md">
                        {item.mediaType === 'tv' ? '剧集' : '电影'}
                      </span>
                      {fav && (
                        <span
                          className={`absolute right-2 top-2 rounded-md px-1.5 py-0.5 text-[10px] font-semibold shadow-sm backdrop-blur-md ${WATCH_STATUS_META[fav.status].badgeClass}`}
                        >
                          {WATCH_STATUS_META[fav.status].shortLabel}
                        </span>
                      )}
                      {item.rating && (
                        <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded-md bg-black/70 px-1.5 py-0.5 text-[11px] font-semibold text-amber-300 backdrop-blur-md">
                          <Star className="h-3 w-3 fill-current" />
                          {item.rating.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <h3 className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100 transition-colors group-hover:text-amber-300">
                      {item.title}
                    </h3>
                    {item.year && (
                      <p className="mt-0.5 line-clamp-1 text-xs text-zinc-500">{item.year}</p>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="mt-8 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  updateUrlParams({ page: page - 1 > 1 ? String(page - 1) : null });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                上一页
              </button>
              <span className="text-xs text-zinc-400">
                第 {page} 页
                {activeTmdbData?.totalPages && activeTmdbData.totalPages > 1
                  ? ` / ${activeTmdbData.totalPages}`
                  : ''}
              </span>
              <button
                type="button"
                disabled={Boolean(activeTmdbData && page >= activeTmdbData.totalPages)}
                onClick={() => {
                  updateUrlParams({ page: String(page + 1) });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                下一页
              </button>
            </div>
          </>
        )
      ) : videos.length === 0 ? (
        <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-white/[0.02] p-8 text-center text-sm text-zinc-400">
          <p>
            {hiddenVideoCount > 0
              ? `本页 ${hiddenVideoCount} 部影片均已标记为「已看」。`
              : isDoubanFilter
                ? '没有符合当前筛选条件的豆瓣条目，试试减少标签组合或放宽评分/年代。'
                : '当前分类暂无内容，请切换其他分类或站点试试。'}
          </p>
          {hiddenVideoCount > 0 && (
            <button
              type="button"
              onClick={toggleHideWatched}
              className="rounded-xl border border-white/12 bg-white/8 px-4 py-1.5 text-xs font-medium text-zinc-200 hover:bg-white/14"
            >
              显示已看影片
            </button>
          )}
        </div>
      ) : (
        <>
          {hiddenVideoCount > 0 && (
            <div className="mb-3 flex items-center justify-between rounded-xl border border-violet-400/20 bg-violet-500/[0.07] px-3.5 py-2 text-xs text-violet-200">
              <span>已隐藏本页 {hiddenVideoCount} 部已看影片</span>
              <button
                type="button"
                onClick={toggleHideWatched}
                className="underline decoration-violet-300/60 underline-offset-2 hover:text-white"
              >
                显示全部
              </button>
            </div>
          )}
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-5 xl:gap-5">
            {videos.map((item, idx) => {
              const fav = lookupWatchFavorite(watchStatusIndex, {
                siteKey: activeSite?.key || item.sourceKey,
                vodId: item.vod_id,
                title: item.vod_name,
              });
              return (
                <MovieCard
                  key={`${item.sourceKey || activeSite?.key || 'douban'}_${item.vod_id}_${idx}`}
                  title={item.vod_name}
                  pic={item.vod_pic}
                  remarks={item.vod_remarks}
                  watchStatus={fav?.status ?? null}
                  subtitle={activeSite ? item.vod_year || item.type_name : undefined}
                  onClick={() => {
                    if (!activeSite) {
                      navigate(`/search?q=${encodeURIComponent(item.vod_name)}`);
                    } else {
                      navigate(
                        `/detail/${encodeURIComponent(activeSite.key)}/${encodeURIComponent(item.vod_id)}`,
                      );
                    }
                  }}
                />
              );
            })}
          </div>

          {/* 分页控件 */}
          {(!activeSite || selectedTid) && (
            <div className="mt-8 flex items-center justify-center gap-3">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => {
                  updateUrlParams({ page: page - 1 > 1 ? String(page - 1) : null });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                上一页
              </button>
              <span className="text-xs text-zinc-400">
                第 {page} 页
                {activeSite && siteCategory?.pageCount && siteCategory.pageCount > 1
                  ? ` / ${siteCategory.pageCount}`
                  : ''}
              </span>
              <button
                type="button"
                disabled={Boolean(
                  (activeSite && siteCategory && page >= siteCategory.pageCount) ||
                    (isDoubanFilter && doubanFiltered && !doubanFiltered.hasMore),
                )}
                onClick={() => {
                  updateUrlParams({ page: String(page + 1) });
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }}
                className="rounded-xl border border-white/10 bg-white/[0.05] px-4 py-2 text-xs font-medium text-zinc-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
