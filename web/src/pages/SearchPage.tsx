import { useMemo, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  User,
} from 'lucide-react';
import { navigateWithPosterTransition } from '../lib/viewTransition';
import { TmdbPoster } from '../components/TmdbPoster';
import { api, tmdbImageUrl } from '../lib/api';
import { isPreview } from '../lib/preview';
import { currentAccount } from '../lib/accountSession';
import { quickSearchOptions } from '../lib/quickSearch';
import { useSiteSearch } from '../lib/useSiteSearch';
import {
  cancelHoverIntent,
  prefetchPersonDetail,
  prefetchTmdbDetail,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { formatDepartment } from '../lib/personLabels';
import {
  createSearchMatcher,
  rankSearchSections,
  sortMediaByRelevance,
  sortPeopleByRelevance,
  type SearchSectionKind,
} from '../lib/searchRanking';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { parseTitle } from '../lib/tmdbMatcher';
import {
  buildWatchStatusIndex,
  lookupWatchFavorite,
  WATCH_STATUS_META,
} from '../lib/watchStatus';
import type {
  FavoriteItem,
  TMDBMediaType,
  TMDBPersonSearchItem,
  TMDBSearchItem,
  WatchStatus,
} from '../lib/types';

type SearchFilter = TMDBMediaType | 'person' | null;

function tmdbItemId(item: TMDBSearchItem): string {
  return `${item.mediaType}_${item.tmdbID}`;
}

const noMedia: TMDBSearchItem[] = [];
const noPeople: TMDBPersonSearchItem[] = [];

export function SearchPage() {
  const [params] = useSearchParams();
  const q = (params.get('q') || '').trim();
  return <SearchResults key={q} q={q} />;
}

function SearchResults({ q }: { q: string }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useDocumentTitle(q ? `搜索：${q}` : '搜索');
  const [input, setInput] = useState(q);
  const [localFilter, setLocalFilter] = useState<SearchFilter>(null);
  const filter = params.get('type');
  const mediaFilter = isPreview
    ? (filter === 'movie' || filter === 'tv' || filter === 'person' ? filter : null)
    : localFilter;
  const setMediaFilter = (type: SearchFilter) => {
    if (!isPreview) return setLocalFilter(type);
    setParams(type ? { q, type } : { q }, { replace: true });
  };
  const [expandOthers, setExpandOthers] = useState<boolean>();

  const cachedFavs = readSwrCache<{
    items: FavoriteItem[];
    counts: Record<WatchStatus, number>;
  }>('home:favorites');
  const { data: favoritesData } = useQuery({
    queryKey: ['favorites'],
    queryFn: wrapSwrQuery('home:favorites', () => api.getFavorites()),
    staleTime: 30_000,
    initialData: cachedFavs?.data,
    initialDataUpdatedAt: cachedFavs?.savedAt,
  });

  const watchStatusIndex = useMemo(
    () => buildWatchStatusIndex(favoritesData?.items ?? []),
    [favoritesData?.items],
  );

  const { data: history } = useQuery({
    queryKey: ['search', 'history'],
    queryFn: api.searchHistory,
    enabled: !q,
  });

  const { data: trending } = useQuery({
    queryKey: ['tmdb', 'discover', 'trending', 1],
    queryFn: () => api.discoverTmdb('trending', 1),
    enabled: isPreview && !q,
    staleTime: 10 * 60_000,
  });

  // 全站统一 TMDB 优先搜索
  const parsed = useMemo(() => parseTitle(q), [q]);
  const cleanQuery = parsed.query || q;

  const full = useQuery({
    queryKey: ['tmdb', 'search', cleanQuery],
    queryFn: ({ signal }) => api.searchTmdb(cleanQuery, signal),
    enabled: Boolean(cleanQuery),
    retry: false,
    staleTime: isPreview ? 60_000 : 0,
  });
  const quick = useQuery({
    ...quickSearchOptions(cleanQuery),
    enabled: isPreview && Boolean(cleanQuery) && full.isPending,
  });
  const results = full.data ?? quick.data;
  const tmdbItems = results?.items ?? noMedia;
  const tmdbPeople = results?.people ?? noPeople;
  const hasResults = tmdbItems.length + tmdbPeople.length > 0;
  const tmdbError = !hasResults && full.error?.message;
  const tmdbLoading = full.isFetching && (!hasResults || (mediaFilter === 'person' && !tmdbPeople.length));
  const {
    siteItems, totalSites, finishedSites, siteSearchDone, searchTier, remainingSites,
    skippedCooldownSites, interrupted, handleExpandRestSites, retrySites,
  } = useSiteSearch(cleanQuery);

  const groupSources = useMemo(() => createSearchMatcher(tmdbItems), [tmdbItems]);
  const { matchedByTmdb, sureSitesByTmdb, others } = useMemo(
    () => groupSources(siteItems),
    [groupSources, siteItems],
  );

  const tvTmdbItems = useMemo(
    () =>
      sortMediaByRelevance(
        tmdbItems.filter(item => item.mediaType === 'tv'),
        cleanQuery,
        sureSitesByTmdb,
        parsed.season,
      ),
    [tmdbItems, cleanQuery, sureSitesByTmdb, parsed.season],
  );

  const movieTmdbItems = useMemo(
    () =>
      sortMediaByRelevance(
        tmdbItems.filter(item => item.mediaType === 'movie'),
        cleanQuery,
        sureSitesByTmdb,
        parsed.season,
      ),
    [tmdbItems, cleanQuery, sureSitesByTmdb, parsed.season],
  );

  const rankedPeople = useMemo(
    () => sortPeopleByRelevance(tmdbPeople, cleanQuery),
    [tmdbPeople, cleanQuery],
  );

  // 根据各板块（剧集 / 电影 / 影人）与搜索词的综合匹配程度，动态决定展示先后顺序
  const orderedSections = useMemo<SearchSectionKind[]>(() => {
    if (mediaFilter === 'tv') return tvTmdbItems.length > 0 ? ['tv'] : [];
    if (mediaFilter === 'movie') return movieTmdbItems.length > 0 ? ['movie'] : [];
    if (mediaFilter === 'person') return rankedPeople.length > 0 ? ['person'] : [];
    return rankSearchSections({
      query: cleanQuery,
      seasonHint: parsed.season,
      tvItems: tvTmdbItems,
      movieItems: movieTmdbItems,
      people: rankedPeople,
    });
  }, [mediaFilter, cleanQuery, parsed.season, tvTmdbItems, movieTmdbItems, rankedPeople]);

  const totalTmdbHits = tmdbItems.length + tmdbPeople.length;
  const hasVisibleTmdbResults = orderedSections.length > 0;

  const itemsWithSourcesCount = useMemo(
    () => Object.values(sureSitesByTmdb).filter(s => s.size > 0).length,
    [sureSitesByTmdb],
  );

  const isSearchingSites = !siteSearchDone;
  const showSourceBadge = !isPreview || isSearchingSites || totalSites > 0 || interrupted;
  const showOthers = expandOthers ?? !hasVisibleTmdbResults;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    setParams({ q: trimmed });
  };

  const openTmdbDetail = (item: TMDBSearchItem, button: HTMLButtonElement) => {
    const id = tmdbItemId(item);
    const candidates = matchedByTmdb[id] ?? [];
    const seasonQuery = item.mediaType === 'tv' && parsed.season ? `?season=${parsed.season}` : '';
    navigateWithPosterTransition(navigate, `/tmdb/${item.mediaType}/${item.tmdbID}${seasonQuery}`, {
      state: {
        searchItem: item,
        candidates,
        searchedAllSites: siteSearchDone && !interrupted,
      },
    }, button.querySelector('[data-poster-key]'));
  };

  const openPersonDetail = (person: TMDBPersonSearchItem) => {
    navigate(`/person/${person.id}`, {
      state: { personPreview: person },
    });
  };

  return (
    <div className={isPreview ? 'pv-results' : 'mx-auto max-w-[1440px] px-4 pb-10 pt-3 sm:px-6 sm:pb-16 sm:pt-6'}>
      {isPreview && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1>{q ? <>搜索结果 <span>“{q}”</span></> : '搜索影片、剧集或影人'}</h1>
          {q && <Link to={'/reading?q=' + encodeURIComponent(q)}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-2 text-sm hover:bg-white/15">
            <BookOpen size={16} />搜小说和漫画
          </Link>}
        </div>
      )}
      <div className={isPreview ? 'pv-result-tools' : 'safe-sticky-live sticky z-20 -mx-4 mb-4 border-b border-white/6 bg-[#0b0c10]/94 px-4 py-2.5 backdrop-blur-md sm:static sm:mx-0 sm:mb-5 sm:border-b-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none'}>
        {!isPreview && (
          <form onSubmit={handleSubmit} className="flex gap-2">
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500"
                strokeWidth={1.75}
              />
              <input
                type="search"
                enterKeyHint="search"
                value={input}
                onChange={e => setInput(e.target.value)}
                placeholder="搜索影片、剧集、演员或导演"
                className="h-11 w-full rounded-xl border border-white/10 bg-[#12141a] pl-10 pr-4 text-base text-white placeholder:text-zinc-500 transition-colors focus:border-amber-400/50 focus:outline-none sm:text-sm"
              />
            </div>
            <button
              type="submit"
              className="h-11 shrink-0 rounded-xl bg-amber-400 px-5 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] sm:px-6"
            >
              搜索
            </button>
          </form>
        )}

        {/* TMDB 类型过滤栏 + 后台片源匹配进度 */}
        {q && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 sm:mt-4">
            <div className="flex items-center gap-2">
              {(
                [
                  { label: '全部', value: null },
                  { label: '剧集', value: 'tv', count: tvTmdbItems.length },
                  { label: '电影', value: 'movie', count: movieTmdbItems.length },
                  { label: '影人', value: 'person', count: rankedPeople.length },
                ] as ReadonlyArray<{ label: string; value: SearchFilter; count?: number }>
              ).map(chip => {
                const selected = mediaFilter === chip.value;
                return (
                  <button
                    key={chip.label}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setMediaFilter(chip.value)}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-lg px-3.5 text-xs font-medium transition-colors sm:h-8 ${
                      selected
                        ? 'bg-amber-400 text-zinc-950'
                        : 'border border-white/10 bg-[#12141a] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    <span>{chip.label}</span>
                    {chip.count !== undefined && chip.count > 0 && (
                      <span
                        className={`rounded px-1 text-[10px] tabular-nums ${
                          selected ? 'bg-black/15 text-zinc-950' : 'bg-white/10 text-zinc-300'
                        }`}
                      >
                        {chip.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 tabular-nums">
              {interrupted ? (
                <button type="button" onClick={retrySites} className="inline-flex items-center gap-2 py-1 text-amber-300">
                  <RefreshCw size={14} />片源检索中断，点击重试
                </button>
              ) : isSearchingSites ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  <span>
                    {searchTier === 'curated'
                      ? '精选匹配'
                      : searchTier === 'rest'
                        ? '扩展匹配'
                        : '匹配片源'}{' '}
                    {finishedSites}/{totalSites || '…'}
                  </span>
                </>
              ) : isPreview && !totalSites && !remainingSites ? (
                currentAccount()?.role === 'member' ? <span>暂无可检索站点，请联系管理员</span> : (
                  <Link to="/settings" className="inline-flex items-center gap-1 text-amber-300">
                    暂无可检索站点，检查片源设置 <ChevronRight size={14} />
                  </Link>
                )
              ) : (
                <>
                  <span>
                    {searchTier === 'curated' && remainingSites > 0
                      ? `已检索 ${totalSites} 个精选站点`
                      : `已检索 ${totalSites} 个站点`}
                    {' · '}
                    <strong className="font-medium text-emerald-300">{itemsWithSourcesCount}</strong> 部有源
                    {skippedCooldownSites > 0 ? ` · 跳过 ${skippedCooldownSites} 个暂不可用站点` : ''}
                  </span>
                  {remainingSites > 0 && (
                    <button
                      type="button"
                      onClick={handleExpandRestSites}
                      className="inline-flex h-7 items-center rounded-lg border border-sky-400/30 bg-sky-500/12 px-2.5 text-[11px] font-medium text-sky-200 transition-colors hover:bg-sky-500/22"
                    >
                      继续搜剩余 {remainingSites} 站
                    </button>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </div>

      {/* 搜索历史 */}
      {!q && (history?.items.length ?? 0) > 0 && (
        <section className="mb-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-medium text-zinc-400">最近搜索</h2>
            <button
              type="button"
              onClick={async () => {
                await api.clearSearchHistory();
                await queryClient.invalidateQueries({ queryKey: ['search', 'history'] });
              }}
              className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs text-zinc-500 transition-colors hover:bg-white/8 hover:text-zinc-300"
            >
              <Trash2 className="h-3.5 w-3.5" />
              清空
            </button>
          </div>
          <div className="flex flex-wrap gap-2">
            {history!.items.map(item => (
              <button
                key={item}
                type="button"
                onClick={() => {
                  setInput(item);
                  setParams({ q: item });
                }}
                className="h-9 max-w-full truncate rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:h-8"
              >
                {item}
              </button>
            ))}
          </div>
        </section>
      )}

      {isPreview && !q && trending?.items.length ? (
        <section>
          <h2 className="mb-4">本周趋势</h2>
          <div className="pv-media-grid grid grid-cols-3 gap-4 md:grid-cols-6">
            {trending.items.slice(0, 6).map(item => (
              <button key={tmdbItemId(item)} type="button" className="text-left" onClick={() => setParams({ q: item.title })}>
                <div className="aspect-[2/3] overflow-hidden rounded-xl bg-zinc-900"><TmdbPoster item={item} /></div>
                <h3 className="truncate">{item.title}</h3>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* 全站统一 TMDB 搜索结果 */}
      {q && (
        <div className="space-y-6 sm:space-y-8">
          {tmdbLoading ? (
            <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
              <p className="text-sm" role="status">正在搜索「{cleanQuery}」</p>
              {isPreview && siteItems.length > 0 && !mediaFilter && (
                <span className="text-xs">站点已返回 {siteItems.length} 条候选，正在核对片名</span>
              )}
            </div>
          ) : (
            <>
              {tmdbError ? (
                <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 p-6 text-center">
                  <p className="text-sm text-rose-200">TMDB 搜索失败：{tmdbError}</p>
                  <button
                    type="button"
                    onClick={() => void full.refetch()}
                    className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重试搜索
                  </button>
                </div>
              ) : !hasVisibleTmdbResults ? (
                <div className="flex flex-col items-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-10 text-center text-sm text-zinc-400">
                  <p>
                    {mediaFilter && totalTmdbHits > 0
                      ? `当前「${
                          mediaFilter === 'tv'
                            ? '剧集'
                            : mediaFilter === 'movie'
                              ? '电影'
                              : '影人'
                        }」筛选下暂无结果（共 ${totalTmdbHits} 条其他类型结果）`
                      : `没有找到「${cleanQuery}」${others.length > 0 ? '，可查看下方站点结果' : '，试试更短的片名或原名'}`}
                  </p>
                  {mediaFilter && totalTmdbHits > 0 && (
                    <button
                      type="button"
                      onClick={() => setMediaFilter(null)}
                      className="h-9 rounded-lg border border-white/12 bg-white/8 px-4 text-xs font-medium text-zinc-100 hover:bg-white/14"
                    >
                      查看全部结果
                    </button>
                  )}
                </div>
              ) : (
                <div className="space-y-6 sm:space-y-8">
                  {orderedSections.map((sectionKind, sectionIdx) => {
                    const isSingleSection = mediaFilter !== null || orderedSections.length === 1;
                    const isPrimarySection = sectionIdx === 0;

                    if (sectionKind === 'person') {
                      const limit = isSingleSection
                        ? rankedPeople.length
                        : isPrimarySection
                          ? 6
                          : 3;
                      const visiblePeople = rankedPeople.slice(0, limit);
                      return (
                        <section key="person">
                          <div className="mb-3 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <h2 className="text-sm font-medium text-zinc-200">
                                {mediaFilter === 'person' ? '演员 / 导演' : '相关影人'}
                              </h2>
                              <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-400 tabular-nums">
                                {rankedPeople.length}
                              </span>
                            </div>
                            {mediaFilter === null && rankedPeople.length > visiblePeople.length && (
                              <button
                                type="button"
                                onClick={() => setMediaFilter('person')}
                                className="inline-flex items-center gap-0.5 text-xs font-medium text-amber-300 transition-colors hover:text-amber-200"
                              >
                                <span>查看全部 {rankedPeople.length} 位</span>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            {visiblePeople.map(person => {
                              const avatar = tmdbImageUrl(person.imageBase, person.profilePath, 'w185');
                              const deptLabel = formatDepartment(person.knownForDepartment);
                              const knownForText = person.knownFor.map(k => k.title).join(' · ');
                              const subName = [
                                person.matchedAlias ? `又名 ${person.matchedAlias}` : null,
                                person.originalName,
                              ]
                                .filter(Boolean)
                                .join(' · ');
                              return (
                                <button
                                  key={person.id}
                                  type="button"
                                  onPointerEnter={e =>
                                    scheduleHoverIntent(e.currentTarget, () =>
                                      prefetchPersonDetail(queryClient, person.id),
                                    )
                                  }
                                  onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                                  onPointerDown={() => prefetchPersonDetail(queryClient, person.id)}
                                  onClick={() => openPersonDetail(person)}
                                  className="group flex items-center gap-3.5 rounded-2xl border border-white/8 bg-[#12141a] p-3 text-left transition-colors hover:border-amber-400/40 hover:bg-[#171a22] active:scale-[0.99] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
                                >
                                  <div className="h-16 w-16 shrink-0 overflow-hidden rounded-full bg-zinc-900 ring-1 ring-white/10 transition-colors group-hover:ring-amber-400/50">
                                    {avatar ? (
                                      <img
                                        src={avatar}
                                        alt={person.name}
                                        loading="lazy"
                                        onError={e => { e.currentTarget.hidden = true; }}
                                        className="h-full w-full object-cover"
                                      />
                                    ) : (
                                      <div className="flex h-full w-full items-center justify-center text-zinc-600">
                                        <User className="h-7 w-7" strokeWidth={1.5} />
                                      </div>
                                    )}
                                  </div>

                                  <div className="min-w-0 flex-1">
                                    <div className="flex items-center gap-2">
                                      <h3 className="truncate text-sm font-semibold text-white transition-colors group-hover:text-amber-300">
                                        {person.name}
                                      </h3>
                                      <span className="shrink-0 rounded-md border border-amber-400/25 bg-amber-400/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-200">
                                        {deptLabel}
                                      </span>
                                    </div>
                                    {subName && (
                                      <p className="mt-0.5 truncate text-xs text-zinc-400">{subName}</p>
                                    )}
                                    <p className="mt-1 line-clamp-1 text-xs text-zinc-500">
                                      {knownForText ? `代表作：${knownForText}` : '点击查看参演与执导作品'}
                                    </p>
                                  </div>

                                  <ChevronRight className="h-4 w-4 shrink-0 text-zinc-600 transition-transform group-hover:translate-x-0.5 group-hover:text-amber-300" />
                                </button>
                              );
                            })}
                          </div>
                        </section>
                      );
                    }

                    const isTv = sectionKind === 'tv';
                    const allItems = isTv ? tvTmdbItems : movieTmdbItems;
                    const limit = isSingleSection
                      ? allItems.length
                      : isPrimarySection
                        ? 12
                        : 6;
                    const visibleItems = allItems.slice(0, limit);

                    return (
                      <section key={sectionKind}>
                        {(orderedSections.length > 1 || mediaFilter === null) && (
                          <div className="mb-3 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                              <h2 className="text-sm font-medium text-zinc-200">
                                {isTv ? '相关剧集' : '相关电影'}
                              </h2>
                              <span className="rounded-md bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-400 tabular-nums">
                                {allItems.length}
                              </span>
                            </div>
                            {mediaFilter === null && allItems.length > visibleItems.length && (
                              <button
                                type="button"
                                onClick={() => setMediaFilter(sectionKind)}
                                className="inline-flex items-center gap-0.5 text-xs font-medium text-amber-300 transition-colors hover:text-amber-200"
                              >
                                <span>查看全部 {allItems.length} 部</span>
                                <ChevronRight className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                        <div className="pv-media-grid grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                          {visibleItems.map((item, position) => {
                            const id = tmdbItemId(item);
                            const count = sureSitesByTmdb[id]?.size ?? 0;
                            const isEmpty = !isPreview && count === 0 && !isSearchingSites;
                            const fav = lookupWatchFavorite(watchStatusIndex, {
                              tmdbType: item.mediaType,
                              tmdbId: item.tmdbID,
                              title: item.title,
                            });
                            return (
                              <button
                                key={id}
                                type="button"
                                data-tv-id={id}
                                aria-label={`${item.title} ${item.year ?? ''} ${count ? count + ' 个片源' : ''}`.trim()}
                                onPointerEnter={e =>
                                  scheduleHoverIntent(e.currentTarget, () =>
                                    prefetchTmdbDetail(queryClient, item.mediaType, item.tmdbID),
                                  )
                                }
                                onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                                onPointerDown={() =>
                                  prefetchTmdbDetail(queryClient, item.mediaType, item.tmdbID)
                                }
                                onClick={e => openTmdbDetail(item, e.currentTarget)}
                                className="group flex flex-col rounded-xl text-left transition-transform duration-150 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70"
                              >
                                <div
                                  data-poster-key={id}
                                  className={`relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/10 transition-colors duration-150 group-hover:ring-amber-400/50 ${
                                    isEmpty ? 'opacity-55 grayscale' : ''
                                  }`}
                                >
                                  <TmdbPoster
                                    key={item.posterPath}
                                    item={item}
                                    eager={isPreview && isPrimarySection && position < 3}
                                  />
                                  <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />

                                  {fav && (
                                    <span
                                      className={`absolute right-2 top-2 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${WATCH_STATUS_META[fav.status].badgeClass}`}
                                    >
                                      {WATCH_STATUS_META[fav.status].shortLabel}
                                    </span>
                                  )}

                                  {/* 左下角实时资源数角标 */}
                                  {showSourceBadge && (
                                    <span className="absolute bottom-2 left-2 inline-flex items-center gap-1.5 rounded bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm tabular-nums">
                                      {count > 0 && (
                                        <>
                                          <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                          <span>{count} 源</span>
                                        </>
                                      )}
                                      {isSearchingSites && (!isPreview || !count) ? (
                                        <>
                                          <Loader2 className="h-3 w-3 animate-spin text-amber-300" />
                                          {count === 0 && <span>查找中</span>}
                                        </>
                                      ) : (
                                        count === 0 && <span className="text-zinc-300">{interrupted || remainingSites ? '待匹配' : '暂未匹配'}</span>
                                      )}
                                    </span>
                                  )}
                                </div>

                                <h3 className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100 transition-colors group-hover:text-amber-300">
                                  {item.title}
                                </h3>
                                <p className="mt-0.5 line-clamp-1 text-xs text-zinc-500 tabular-nums">
                                  {[item.mediaType === 'tv' ? '剧集' : '电影', item.year]
                                    .filter(Boolean)
                                    .join(' · ')}
                                </p>
                              </button>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}

              {/* TMDB 未收录的站点结果 */}
              {others.length > 0 && (!isPreview || !mediaFilter) && (
                <section className="rounded-2xl border border-white/8 bg-[#12141a]">
                  <button
                    type="button"
                    aria-expanded={showOthers}
                    onClick={() => setExpandOthers(!showOthers)}
                    className="flex w-full items-center justify-between px-4 py-3.5 text-left sm:px-5 sm:py-4"
                  >
                    <div className="flex items-center gap-2">
                      {showOthers ? (
                        <ChevronDown className="h-4 w-4 text-zinc-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-zinc-400" />
                      )}
                      <span className="text-sm font-medium text-white">站点结果（TMDB 未收录）</span>
                    </div>
                    <span className="rounded-md bg-white/8 px-2 py-0.5 text-xs text-zinc-400 tabular-nums">
                      {others.length}
                    </span>
                  </button>

                  {showOthers && (
                    <div className="divide-y divide-white/6 border-t border-white/8 px-4 pb-2 sm:px-5">
                      {others.slice(0, 80).map((movie, idx) => (
                        <button
                          key={`${movie.sourceKey || 's'}_${movie.vod_id}_${idx}`}
                          type="button"
                          onClick={() =>
                            navigate(
                              `/detail/${encodeURIComponent(movie.sourceKey || '')}/${encodeURIComponent(movie.vod_id)}`,
                            )
                          }
                          className="flex min-h-[44px] w-full items-center justify-between gap-3 py-2.5 text-left text-sm transition-colors hover:text-amber-300"
                        >
                          <span className="min-w-0 flex-1 truncate text-zinc-100">{movie.vod_name}</span>
                          <span className="max-w-[44%] shrink-0 truncate text-xs text-zinc-500">
                            {[movie.sourceName || movie.sourceKey, movie.vod_remarks]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}
