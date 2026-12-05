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
  if (item.playFlag) params.set('flag', item.playFlag);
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

  // 浏览状态全部同步在 URL query 中，全站统一以 TMDB 发现（默认）与豆瓣热门为发现入口
  const viewParam = searchParams.get('view');
  const activeView: 'tmdb' | 'douban' = viewParam === 'douban' ? 'douban' : 'tmdb';

  const isTmdbView = activeView === 'tmdb';
  const isDoubanView = activeView === 'douban';

  useDocumentTitle(isTmdbView ? 'TMDB 发现' : '豆瓣热门');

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

  const page = Math.max(1, Number.parseInt(searchParams.get('page') || '1', 10) || 1);
  const [resolvingDoubanTitle, setResolvingDoubanTitle] = useState<string | null>(null);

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

  const openDoubanItem = async (item: MovieItem) => {
    if (resolvingDoubanTitle) return;
    setResolvingDoubanTitle(item.vod_name);
    try {
      const inferredTv =
        (isDoubanFilter && /剧|综艺|动漫|番/i.test(doubanFilter.form)) ||
        (!isDoubanFilter && /tv|show|anime|drama/i.test(doubanCat)) ||
        Boolean(item.vod_remarks && /更新至|全\d+[集期]|第\d+[集期季]/.test(item.vod_remarks));
      const res = await api.matchTmdb({
        siteKey: 'douban',
        vodName: item.vod_name,
        year: item.vod_year,
        episodeCount: inferredTv ? 2 : 1,
        episodeNames: [],
      });
      if (res.metadata) {
        const meta = res.metadata;
        const seasonQuery = meta.mediaType === 'tv' && meta.season ? `?season=${meta.season}` : '';
        navigate(`/tmdb/${meta.mediaType}/${meta.tmdbID}${seasonQuery}`);
        return;
      }
    } catch {
      // ignore and fallback to search
    } finally {
      setResolvingDoubanTitle(null);
    }
    navigate(`/search?q=${encodeURIComponent(item.vod_name)}`);
  };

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
    return (isDoubanFilter ? `douban:filter:${JSON.stringify(doubanFilter)}` : `douban:${doubanCat}`) + hwKey;
  }, [isTmdbView, isTmdbFilter, tmdbFilter, tmdbTab, isDoubanFilter, doubanFilter, doubanCat, hideWatched]);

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

  const handleSelectView = (target: 'tmdb' | 'douban') => {
    const next = new URLSearchParams();
    if (target !== 'tmdb') {
      next.set('view', target);
    }
    setSearchParams(next);
  };

  const handleRemoveHistory = async (id: string) => {
    await api.deleteHistory(id);
    await queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const rawVideos = isDoubanView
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
    hideWatched && isDoubanView
      ? rawVideos.filter(it => !isMovieItemWatched(it))
      : rawVideos;
  const hiddenVideoCount = rawVideos.length - videos.length;

  const isLoading =
    configLoading ||
    (isTmdbView
      ? isTmdbFilter
        ? tmdbFilterLoading
        : tmdbLoading
      : isDoubanFilter
        ? doubanFilterLoading
        : doubanLoading);

  const activeError = isTmdbView
    ? isTmdbFilter
      ? tmdbFilterError
      : tmdbError
    : isDoubanFilter
      ? doubanFilterError
      : doubanError;

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-10 pt-4 sm:px-6 sm:pb-16 sm:pt-6">
      {/* 未配置提示条 */}
      {!configLoading && (!config?.apiUrl || contentSites.length === 0) && (
        <div className="mb-6 flex flex-col gap-3 rounded-2xl border border-amber-400/20 bg-amber-400/[0.06] p-4 sm:flex-row sm:items-center sm:justify-between sm:px-5">
          <div className="flex items-start gap-3">
            <Settings2 className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" strokeWidth={1.75} />
            <div>
              <p className="text-sm font-medium text-amber-100">尚未导入 TVBox 视频源</p>
              <p className="mt-0.5 text-xs leading-relaxed text-zinc-400">
                当前正在浏览推荐榜单。导入 CatNode 配置包或 JSON 配置源后即可搜索并直接观看。
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => navigate('/settings')}
            className="inline-flex h-10 w-full shrink-0 items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] sm:h-9 sm:w-auto"
          >
            <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            去配置视频源
          </button>
        </div>
      )}

      {/* 继续观看横栏 */}
      {continueWatching.length > 0 && (
        <section className="mb-6">
          <div className="mb-3 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Clock className="h-4 w-4 text-amber-400" strokeWidth={1.75} />
              <h2 className="text-sm font-medium text-white">继续观看</h2>
            </div>
            <Link
              to="/history"
              className="inline-flex items-center gap-0.5 py-1 text-xs text-zinc-400 transition-colors hover:text-amber-300"
            >
              全部记录
              <ChevronRight className="h-3.5 w-3.5" />
            </Link>
          </div>
          <div className="no-scrollbar flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1">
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
                  className="group relative flex w-60 shrink-0 snap-start gap-3 rounded-xl border border-white/8 bg-[#12141a] p-2.5 transition-colors hover:border-amber-400/35 sm:w-64"
                >
                  <button
                    type="button"
                    onClick={() => navigate(buildPlayUrl(item))}
                    className="relative h-20 w-14 shrink-0 overflow-hidden rounded-lg bg-[#181b22]"
                  >
                    {img ? (
                      <img src={img} alt={item.vodName} loading="lazy" className="h-full w-full object-cover" />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-zinc-600">
                        <Film className="h-5 w-5" strokeWidth={1.5} />
                      </div>
                    )}
                    <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-85 transition-opacity sm:opacity-0 sm:group-hover:opacity-100">
                      <Play className="h-5 w-5 fill-white text-white" />
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => navigate(buildPlayUrl(item))}
                    className="flex min-w-0 flex-1 flex-col justify-between py-0.5 text-left"
                  >
                    <div className="pr-7">
                      <p className="truncate text-xs font-medium text-white group-hover:text-amber-300">
                        {item.vodName}
                      </p>
                      <p className="mt-0.5 truncate text-[11px] text-zinc-400">
                        {item.episodeName || `第 ${item.episodeIndex + 1} 集`}
                      </p>
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-500 tabular-nums">
                        <span className="truncate">
                          {isFinished
                            ? '已看完'
                            : item.progress > 0
                              ? formatDuration(item.progress)
                              : '刚开始'}
                        </span>
                        {pct > 0 && <span className="text-amber-300">{pct}%</span>}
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
                    aria-label="从继续观看移除"
                    className="absolute right-1.5 top-1.5 inline-flex h-7 w-7 items-center justify-center rounded-md text-zinc-500 opacity-75 transition-opacity sm:opacity-0 sm:group-hover:opacity-100 hover:bg-white/10 hover:text-rose-300"
                  >
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* 发现视角切换栏 */}
      <section className="mb-4 flex flex-wrap items-center justify-between gap-2 sm:mb-5">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleSelectView('tmdb')}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors ${
              isTmdbView
                ? 'bg-amber-400 text-zinc-950'
                : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <Flame className="h-4 w-4" strokeWidth={1.75} />
            TMDB 发现
          </button>

          <button
            type="button"
            onClick={() => handleSelectView('douban')}
            className={`inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg px-3.5 text-sm font-medium transition-colors ${
              isDoubanView
                ? 'bg-amber-400 text-zinc-950'
                : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/[0.08] hover:text-white'
            }`}
          >
            <Compass className="h-4 w-4" strokeWidth={1.75} />
            豆瓣热门
          </button>
        </div>

        {contentSites.length > 0 && (
          <Link
            to="/settings"
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-white/8 bg-[#12141a] px-2.5 text-xs text-zinc-400 transition-colors hover:border-amber-400/35 hover:text-zinc-200"
            title="管理后台聚合片源站点"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
            <span className="hidden sm:inline">片源引擎已启用</span>
            <strong className="font-medium text-zinc-200 tabular-nums">{contentSites.length} 站</strong>
          </Link>
        )}
      </section>

      {/* 二级分类栏：TMDB 发现 / 豆瓣频道 */}
      {isTmdbView ? (
        <div className="mb-5">
          <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="scroll-fade-r no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5 pr-4 sm:pr-0">
              {TMDB_DISCOVER_TABS.map(tab => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => updateUrlParams({ view: 'tmdb', tcat: tab.id, page: null })}
                  className={`h-9 shrink-0 rounded-lg border px-3 text-xs font-medium transition-colors sm:h-8 ${
                    tmdbTab === tab.id
                      ? 'border-white/18 bg-white/12 text-white'
                      : 'border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
              <button
                type="button"
                onClick={() => updateUrlParams({ view: 'tmdb', tcat: 'filter', page: null })}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                  isTmdbFilter
                    ? 'border-amber-400/40 bg-amber-400/18 text-amber-300'
                    : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:border-amber-400/35 hover:text-amber-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                筛选找片
                {tmdbFilterCount > 0 && (
                  <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-medium leading-none text-zinc-950 tabular-nums">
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
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                      hideWatched
                        ? 'border-white/25 bg-white/14 text-white'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                    隐藏已看
                  </button>
                )}
                <button
                  type="button"
                  disabled={pickingRandom}
                  onClick={() => void handlePickRandom()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/12 px-3 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-400/20 disabled:opacity-50"
                >
                  <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} strokeWidth={1.75} />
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
      ) : (
        <div className="mb-5">
          <div className="mb-4 flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
            <div className="scroll-fade-r no-scrollbar flex items-center gap-1.5 overflow-x-auto py-0.5 pr-4 sm:pr-0">
              {(doubanCats?.categories ?? []).map(cat => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => updateUrlParams({ view: 'douban', dcat: cat.id, page: null })}
                  className={`h-9 shrink-0 rounded-lg border px-3 text-xs font-medium transition-colors sm:h-8 ${
                    doubanCat === cat.id
                      ? 'border-white/18 bg-white/12 text-white'
                      : 'border-transparent text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
              <button
                type="button"
                onClick={() => updateUrlParams({ view: 'douban', dcat: 'filter', page: null })}
                className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                  isDoubanFilter
                    ? 'border-amber-400/40 bg-amber-400/18 text-amber-300'
                    : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:border-amber-400/35 hover:text-amber-200'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" strokeWidth={1.75} />
                筛选找片
                {doubanFilterCount > 0 && (
                  <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[11px] font-medium leading-none text-zinc-950 tabular-nums">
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
                    className={`inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border px-3 text-xs font-medium transition-colors ${
                      hideWatched
                        ? 'border-white/25 bg-white/14 text-white'
                        : 'border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <EyeOff className="h-3.5 w-3.5" strokeWidth={1.75} />
                    隐藏已看
                  </button>
                )}
                <button
                  type="button"
                  disabled={pickingRandom}
                  onClick={() => void handlePickRandom()}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-amber-400/30 bg-amber-400/12 px-3 text-xs font-medium text-amber-300 transition-colors hover:bg-amber-400/20 disabled:opacity-50"
                >
                  <Dices className={`h-3.5 w-3.5 ${pickingRandom ? 'animate-spin' : ''}`} strokeWidth={1.75} />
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
      )}

      {/* 「随便挑一部」抽签提示或聚焦推荐卡 */}
      {randomTip && (
        <div className="mb-5 flex items-center justify-between gap-3 rounded-xl border border-amber-400/25 bg-amber-400/[0.06] px-4 py-2.5 text-xs text-amber-200">
          <span>{randomTip}</span>
          <button
            type="button"
            onClick={() => setRandomTip(null)}
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-amber-300/70 hover:bg-white/10 hover:text-amber-200"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {randomPick && (
        <RandomPickCard
          pick={randomPick}
          loading={pickingRandom || Boolean(resolvingDoubanTitle)}
          onReroll={() => void handlePickRandom()}
          onClose={() => setRandomPick(null)}
          onOpen={() => {
            if (randomPick.source === 'tmdb') {
              navigate(`/tmdb/${randomPick.item.mediaType}/${randomPick.item.tmdbID}`, {
                state: { searchItem: randomPick.item },
              });
            } else {
              void openDoubanItem(randomPick.item);
            }
          }}
        />
      )}

      {/* 内容网格 */}
      {isLoading ? (
        <div className="flex min-h-[320px] flex-col items-center justify-center gap-3 text-zinc-400">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
          <p className="text-sm">正在加载片单</p>
        </div>
      ) : activeError ? (
        <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center">
          <p className="text-sm text-rose-300">
            {activeError instanceof Error ? activeError.message : '加载失败'}
          </p>
          <button
            type="button"
            onClick={() => {
              if (isTmdbView) {
                if (isTmdbFilter) void refetchTmdbFilter();
                else void refetchTmdbDiscover();
              } else if (isDoubanFilter) {
                void refetchDoubanFilter();
              } else {
                void refetchDouban();
              }
            }}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-white hover:bg-white/14"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            重试
          </button>
        </div>
      ) : isTmdbView ? (
        displayedTmdbItems.length === 0 ? (
          <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center text-sm text-zinc-400">
            <p>
              {hiddenTmdbCount > 0
                ? `本页 ${hiddenTmdbCount} 部影片均已标记为「已看」`
                : isTmdbFilter
                  ? '没有符合当前筛选条件的作品，试试减少题材组合或放宽评分/年代'
                  : '暂无 TMDB 推荐内容，请检查设置页中的 TMDB 连接'}
            </p>
            {hiddenTmdbCount > 0 && (
              <button
                type="button"
                onClick={toggleHideWatched}
                className="h-9 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-zinc-200 hover:bg-white/14"
              >
                显示已看影片
              </button>
            )}
          </div>
        ) : (
          <>
            {hiddenTmdbCount > 0 && (
              <div className="mb-3 flex items-center justify-between rounded-xl border border-white/10 bg-[#12141a] px-3.5 py-2 text-xs text-zinc-300">
                <span>已隐藏本页 {hiddenTmdbCount} 部已看影片</span>
                <button
                  type="button"
                  onClick={toggleHideWatched}
                  className="text-amber-300 hover:text-amber-200"
                >
                  显示全部
                </button>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5 lg:gap-5">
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
                    className="group flex flex-col text-left transition-transform duration-150 active:scale-[0.98] focus:outline-none"
                  >
                    <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/8 transition-colors duration-150 group-hover:ring-amber-400/45">
                      {poster ? (
                        <img
                          src={poster}
                          alt={item.title}
                          loading="lazy"
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-600">
                          <Film className="h-8 w-8" strokeWidth={1.5} />
                          <span className="max-w-[80%] truncate text-xs">{item.title}</span>
                        </div>
                      )}
                      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />
                      <span className="absolute left-2 top-2 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
                        {item.mediaType === 'tv' ? '剧集' : '电影'}
                      </span>
                      {fav && (
                        <span
                          className={`absolute right-2 top-2 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${WATCH_STATUS_META[fav.status].badgeClass}`}
                        >
                          {WATCH_STATUS_META[fav.status].shortLabel}
                        </span>
                      )}
                      {item.rating && (
                        <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 tabular-nums backdrop-blur-sm">
                          <Star className="h-3 w-3 fill-current" />
                          {item.rating.toFixed(1)}
                        </span>
                      )}
                    </div>
                    <h3 className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100 transition-colors group-hover:text-amber-300">
                      {item.title}
                    </h3>
                    {item.year && (
                      <p className="mt-0.5 line-clamp-1 text-xs text-zinc-500 tabular-nums">{item.year}</p>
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
                className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
              >
                上一页
              </button>
              <span className="text-xs text-zinc-400 tabular-nums">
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
                className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
              >
                下一页
              </button>
            </div>
          </>
        )
      ) : videos.length === 0 ? (
        <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-6 text-center text-sm text-zinc-400">
          <p>
            {hiddenVideoCount > 0
              ? `本页 ${hiddenVideoCount} 部影片均已标记为「已看」`
              : isDoubanFilter
                ? '没有符合当前筛选条件的豆瓣条目，试试减少标签组合或放宽评分/年代'
                : '当前分类暂无内容，请切换其他分类试试'}
          </p>
          {hiddenVideoCount > 0 && (
            <button
              type="button"
              onClick={toggleHideWatched}
              className="h-9 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-zinc-200 hover:bg-white/14"
            >
              显示已看影片
            </button>
          )}
        </div>
      ) : (
        <>
          {hiddenVideoCount > 0 && (
            <div className="mb-3 flex items-center justify-between rounded-xl border border-white/10 bg-[#12141a] px-3.5 py-2 text-xs text-zinc-300">
              <span>已隐藏本页 {hiddenVideoCount} 部已看影片</span>
              <button
                type="button"
                onClick={toggleHideWatched}
                className="text-amber-300 hover:text-amber-200"
              >
                显示全部
              </button>
            </div>
          )}
          {resolvingDoubanTitle && (
            <div className="mb-3 flex items-center gap-2 rounded-xl border border-amber-400/25 bg-amber-400/[0.07] px-3.5 py-2 text-xs text-amber-200">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
              <span>正在为「{resolvingDoubanTitle}」匹配 TMDB 作品页…</span>
            </div>
          )}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4 lg:grid-cols-5 lg:gap-5">
            {videos.map((item, idx) => {
              const fav = lookupWatchFavorite(watchStatusIndex, {
                siteKey: item.sourceKey,
                vodId: item.vod_id,
                title: item.vod_name,
              });
              return (
                <MovieCard
                  key={`${item.sourceKey || 'douban'}_${item.vod_id}_${idx}`}
                  title={item.vod_name}
                  pic={item.vod_pic}
                  remarks={item.vod_remarks}
                  watchStatus={fav?.status ?? null}
                  onClick={() => void openDoubanItem(item)}
                />
              );
            })}
          </div>

          {/* 分页控件 */}
          <div className="mt-8 flex items-center justify-center gap-3">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => {
                updateUrlParams({ page: page - 1 > 1 ? String(page - 1) : null });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
            >
              上一页
            </button>
            <span className="text-xs text-zinc-400 tabular-nums">第 {page} 页</span>
            <button
              type="button"
              disabled={Boolean(isDoubanFilter && doubanFiltered && !doubanFiltered.hasMore)}
              onClick={() => {
                updateUrlParams({ page: String(page + 1) });
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="h-10 rounded-lg border border-white/10 bg-[#12141a] px-4 text-xs font-medium text-zinc-200 transition-colors hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35 sm:h-9"
            >
              下一页
            </button>
          </div>
        </>
      )}
    </div>
  );
}
