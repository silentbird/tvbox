import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  Film,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from 'lucide-react';
import { api, subscribeSiteSearch, tmdbImageUrl } from '../lib/api';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { containsKeyword, matchSource, parseTitle } from '../lib/tmdbMatcher';
import {
  buildWatchStatusIndex,
  lookupWatchFavorite,
  WATCH_STATUS_META,
} from '../lib/watchStatus';
import type { MovieItem, TMDBMediaType, TMDBSearchItem } from '../lib/types';

function tmdbItemId(item: TMDBSearchItem): string {
  return `${item.mediaType}_${item.tmdbID}`;
}

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const q = (params.get('q') || '').trim();
  useDocumentTitle(q ? `搜索：${q}` : '搜索');
  const [input, setInput] = useState(q);
  const [mediaFilter, setMediaFilter] = useState<TMDBMediaType | null>(null);
  const [showOthers, setShowOthers] = useState(false);
  const [retryEpoch, setRetryEpoch] = useState(0);

  useEffect(() => {
    setInput(q);
  }, [q]);

  const { data: favoritesData } = useQuery({
    queryKey: ['favorites'],
    queryFn: () => api.getFavorites(),
    staleTime: 30_000,
  });

  const watchStatusIndex = useMemo(
    () => buildWatchStatusIndex(favoritesData?.items ?? []),
    [favoritesData?.items],
  );

  const { data: history } = useQuery({
    queryKey: ['search', 'history'],
    queryFn: api.searchHistory,
  });

  // 全站统一 TMDB 优先搜索
  const parsed = useMemo(() => parseTitle(q), [q]);
  const cleanQuery = parsed.query || q;

  const [tmdbItems, setTmdbItems] = useState<TMDBSearchItem[]>([]);
  const [tmdbLoading, setTmdbLoading] = useState(false);
  const [tmdbError, setTmdbError] = useState<string | null>(null);

  const [siteItems, setSiteItems] = useState<MovieItem[]>([]);
  const [finishedSites, setFinishedSites] = useState(0);
  const [totalSites, setTotalSites] = useState(0);
  const [siteSearchDone, setSiteSearchDone] = useState(false);

  useEffect(() => {
    if (!q) return;
    let cancelled = false;

    setTmdbItems([]);
    setTmdbError(null);
    setTmdbLoading(true);
    setSiteItems([]);
    setFinishedSites(0);
    setTotalSites(0);
    setSiteSearchDone(false);
    setMediaFilter(null);
    setShowOthers(false);

    // 1. 立即搜索 TMDB
    void api
      .searchTmdb(cleanQuery)
      .then(res => {
        if (cancelled) return;
        setTmdbItems(res.items);
      })
      .catch(err => {
        if (cancelled) return;
        setTmdbError(err instanceof Error ? err.message : 'TMDB 搜索失败');
      })
      .finally(() => {
        if (!cancelled) setTmdbLoading(false);
      });

    // 2. 并行流式搜索所有已配置站点
    const unsubscribe = subscribeSiteSearch(
      cleanQuery,
      evt => {
        if (cancelled) return;
        if (evt.type === 'start') {
          setTotalSites(evt.total);
        } else if (evt.type === 'site') {
          setFinishedSites(evt.finished);
          setTotalSites(evt.total);
          if (evt.items.length > 0) {
            const relevant = evt.items.filter(m => containsKeyword(m.vod_name, cleanQuery));
            if (relevant.length > 0) {
              setSiteItems(prev => [...prev, ...relevant]);
            }
          }
        } else if (evt.type === 'done') {
          setFinishedSites(evt.finished);
          setTotalSites(evt.total);
          setSiteSearchDone(true);
          void queryClient.invalidateQueries({ queryKey: ['search', 'history'] });
        }
      },
      () => {
        if (!cancelled) setSiteSearchDone(true);
      },
    );

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [q, cleanQuery, queryClient, retryEpoch]);

  // 与 iOS TMDBSearchViewModel.assign 一致的归类逻辑
  const { matchedByTmdb, sureSitesByTmdb, others } = useMemo(() => {
    const matched: Record<string, MovieItem[]> = {};
    const sureSites: Record<string, Set<string>> = {};
    const unmatched: MovieItem[] = [];

    for (const movie of siteItems) {
      let hit = false;
      for (const item of tmdbItems) {
        const yearNum = item.year ? Number.parseInt(item.year, 10) : null;
        const m = matchSource(movie.vod_name, movie.vod_year, {
          mediaType: item.mediaType,
          titles: [item.title, item.originalTitle].filter((x): x is string => Boolean(x)),
          season: null, // 搜索页还不限定季
          year: Number.isFinite(yearNum) ? yearNum : null,
          episodeCount: null,
        });
        if (!m) continue;
        hit = true;
        const id = tmdbItemId(item);
        (matched[id] ??= []).push(movie);
        if (m.confidence === 'sure' && movie.sourceKey) {
          (sureSites[id] ??= new Set()).add(movie.sourceKey);
        }
      }
      if (!hit) {
        unmatched.push(movie);
      }
    }

    return { matchedByTmdb: matched, sureSitesByTmdb: sureSites, others: unmatched };
  }, [siteItems, tmdbItems]);

  const filteredTmdbItems = useMemo(() => {
    const list = tmdbItems.filter(item => !mediaFilter || item.mediaType === mediaFilter);
    // 有资源的排在前面，方便第一时间点开看
    return [...list].sort((a, b) => {
      const ca = sureSitesByTmdb[tmdbItemId(a)]?.size ?? 0;
      const cb = sureSitesByTmdb[tmdbItemId(b)]?.size ?? 0;
      if ((ca > 0) !== (cb > 0)) return cb - ca;
      return 0;
    });
  }, [tmdbItems, mediaFilter, sureSitesByTmdb]);

  const itemsWithSourcesCount = useMemo(
    () => Object.values(sureSitesByTmdb).filter(s => s.size > 0).length,
    [sureSitesByTmdb],
  );

  const isSearchingSites = !siteSearchDone && (totalSites === 0 || finishedSites < totalSites);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    setParams({ q: trimmed });
  };

  const openTmdbDetail = (item: TMDBSearchItem) => {
    const id = tmdbItemId(item);
    const candidates = matchedByTmdb[id] ?? [];
    const seasonQuery = item.mediaType === 'tv' && parsed.season ? `?season=${parsed.season}` : '';
    navigate(`/tmdb/${item.mediaType}/${item.tmdbID}${seasonQuery}`, {
      state: {
        searchItem: item,
        candidates,
        searchedAllSites: siteSearchDone,
      },
    });
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-10 pt-3 sm:px-6 sm:pb-16 sm:pt-6">
      <div className="safe-sticky-live sticky z-20 -mx-4 mb-4 border-b border-white/6 bg-[#0b0c10]/94 px-4 py-2.5 backdrop-blur-md sm:static sm:mx-0 sm:mb-5 sm:border-b-0 sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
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
              placeholder="搜索影片、剧集"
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

        {/* TMDB 类型过滤栏 + 后台片源匹配进度 */}
        {q && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2.5 sm:mt-4">
            <div className="flex items-center gap-2">
              {(
                [
                  { label: '全部', value: null },
                  { label: '剧集', value: 'tv' },
                  { label: '电影', value: 'movie' },
                ] as const
              ).map(chip => {
                const selected = mediaFilter === chip.value;
                return (
                  <button
                    key={chip.label}
                    type="button"
                    onClick={() => setMediaFilter(chip.value)}
                    className={`h-9 rounded-lg px-3.5 text-xs font-medium transition-colors sm:h-8 ${
                      selected
                        ? 'bg-amber-400 text-zinc-950'
                        : 'border border-white/10 bg-[#12141a] text-zinc-300 hover:bg-white/10 hover:text-white'
                    }`}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2 text-xs text-zinc-400 tabular-nums">
              {isSearchingSites ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  <span>
                    匹配片源 {finishedSites}/{totalSites || '…'}
                  </span>
                </>
              ) : (
                <span>
                  已扫 {totalSites} 站 ·{' '}
                  <strong className="font-medium text-emerald-300">{itemsWithSourcesCount}</strong> 部有源
                </span>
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

      {/* 全站统一 TMDB 搜索结果 */}
      {q && (
        <div className="space-y-6 sm:space-y-8">
          {tmdbLoading ? (
            <div className="flex min-h-[240px] flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
              <p className="text-sm">正在搜索「{cleanQuery}」</p>
            </div>
          ) : (
            <>
              {tmdbError ? (
                <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 p-6 text-center">
                  <p className="text-sm text-rose-200">TMDB 搜索失败：{tmdbError}</p>
                  <button
                    type="button"
                    onClick={() => setRetryEpoch(v => v + 1)}
                    className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重试搜索
                  </button>
                </div>
              ) : filteredTmdbItems.length === 0 ? (
                <div className="flex flex-col items-center gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-10 text-center text-sm text-zinc-400">
                  <p>
                    {mediaFilter && tmdbItems.length > 0
                      ? `当前「${mediaFilter === 'tv' ? '剧集' : '电影'}」筛选下暂无结果（共 ${tmdbItems.length} 条其他类型结果）`
                      : `TMDB 没有找到「${cleanQuery}」${others.length > 0 ? '，可查看下方站点搜到的结果' : ''}`}
                  </p>
                  {mediaFilter && tmdbItems.length > 0 && (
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
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                  {filteredTmdbItems.map(item => {
                    const id = tmdbItemId(item);
                    const count = sureSitesByTmdb[id]?.size ?? 0;
                    const isEmpty = count === 0 && !isSearchingSites;
                    const poster = tmdbImageUrl(item.imageBase, item.posterPath, 'w342');
                    const fav = lookupWatchFavorite(watchStatusIndex, {
                      tmdbType: item.mediaType,
                      tmdbId: item.tmdbID,
                      title: item.title,
                    });
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => openTmdbDetail(item)}
                        className="group flex flex-col text-left transition-transform duration-150 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-400/70 rounded-xl"
                      >
                        <div
                          className={`relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/10 transition-colors duration-150 group-hover:ring-amber-400/50 ${
                            isEmpty ? 'opacity-55 grayscale' : ''
                          }`}
                        >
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

                          {fav && (
                            <span
                              className={`absolute right-2 top-2 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${WATCH_STATUS_META[fav.status].badgeClass}`}
                            >
                              {WATCH_STATUS_META[fav.status].shortLabel}
                            </span>
                          )}

                          {/* 左下角实时资源数角标 */}
                          <span className="absolute bottom-2 left-2 inline-flex items-center gap-1.5 rounded bg-black/75 px-2 py-0.5 text-[11px] font-medium text-white backdrop-blur-sm tabular-nums">
                            {count > 0 && (
                              <>
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                                <span>{count} 源</span>
                              </>
                            )}
                            {isSearchingSites ? (
                              <>
                                <Loader2 className="h-3 w-3 animate-spin text-amber-300" />
                                {count === 0 && <span>查找中</span>}
                              </>
                            ) : (
                              count === 0 && <span className="text-zinc-400">无源</span>
                            )}
                          </span>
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
              )}

              {/* TMDB 未收录的站点结果 */}
              {others.length > 0 && (
                <section className="rounded-2xl border border-white/8 bg-[#12141a]">
                  <button
                    type="button"
                    onClick={() => setShowOthers(v => !v)}
                    className="flex w-full items-center justify-between px-4 py-3.5 text-left sm:px-5 sm:py-4"
                  >
                    <div className="flex items-center gap-2">
                      {showOthers || filteredTmdbItems.length === 0 ? (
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

                  {(showOthers || filteredTmdbItems.length === 0) && (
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
