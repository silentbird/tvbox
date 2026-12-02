import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronRight,
  Film,
  Layers,
  Loader2,
  Search,
  Sparkles,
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
import { MovieCard } from '../components/MovieCard';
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
  const modeParam = params.get('mode'); // 'tmdb' | 'sites' | null
  const [input, setInput] = useState(q);
  const [mediaFilter, setMediaFilter] = useState<TMDBMediaType | null>(null);
  const [showOthers, setShowOthers] = useState(false);

  useEffect(() => {
    setInput(q);
  }, [q]);

  const { data: tmdbSettings } = useQuery({
    queryKey: ['tmdb', 'settings'],
    queryFn: api.getTmdbSettings,
    staleTime: 60_000,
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

  const { data: history } = useQuery({
    queryKey: ['search', 'history'],
    queryFn: api.searchHistory,
  });

  const useTmdbMode = modeParam === 'sites' ? false : modeParam === 'tmdb' ? true : (tmdbSettings?.enabled ?? true);

  // TMDB 优先搜索状态（与 iOS TMDBSearchView 一致）
  const parsed = useMemo(() => parseTitle(q), [q]);
  const cleanQuery = parsed.query || q;

  const [tmdbItems, setTmdbItems] = useState<TMDBSearchItem[]>([]);
  const [tmdbLoading, setTmdbLoading] = useState(false);
  const [tmdbError, setTmdbError] = useState<string | null>(null);

  const [siteItems, setSiteItems] = useState<MovieItem[]>([]);
  const [finishedSites, setFinishedSites] = useState(0);
  const [totalSites, setTotalSites] = useState(0);
  const [siteSearchDone, setSiteSearchDone] = useState(false);

  // 站点分组模式
  const {
    data: siteModeData,
    isLoading: siteModeLoading,
    error: siteModeError,
  } = useQuery({
    queryKey: ['spider', 'search', q],
    queryFn: () => api.spiderSearch(q),
    enabled: Boolean(q && !useTmdbMode),
    staleTime: 60_000,
  });

  useEffect(() => {
    if (!q || !useTmdbMode) return;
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
  }, [q, cleanQuery, useTmdbMode, queryClient]);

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
    const next: Record<string, string> = { q: trimmed };
    if (modeParam) next.mode = modeParam;
    setParams(next);
  };

  const switchSearchMode = (mode: 'tmdb' | 'sites') => {
    const next: Record<string, string> = { mode };
    if (q) next.q = q;
    setParams(next);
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

  const siteGroups = siteModeData?.groups ?? [];
  const siteTotalCount = siteGroups.reduce((acc, g) => acc + g.items.length, 0);

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-16 pt-6 sm:px-6">
      <form onSubmit={handleSubmit} className="mb-5 flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
          <input
            type="search"
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder={
              useTmdbMode
                ? '搜索 TMDB 影视作品，后台自动匹配全部站点片源...'
                : '按站点分组聚合搜索全部已配置片源...'
            }
            className="w-full rounded-2xl border border-white/10 bg-white/[0.05] py-3 pl-10 pr-4 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none"
          />
        </div>
        <button
          type="submit"
          className="rounded-2xl bg-amber-400 px-6 py-3 text-sm font-semibold text-zinc-950 transition hover:bg-amber-300"
        >
          搜索
        </button>
      </form>

      {/* 搜索模式切换 + TMDB 过滤栏 */}
      {q && (
        <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {useTmdbMode && (
              <>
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
                      className={`rounded-full px-4 py-1.5 text-xs font-medium transition ${
                        selected
                          ? 'bg-amber-400 text-zinc-950'
                          : 'border border-white/10 bg-white/[0.04] text-zinc-300 hover:bg-white/10 hover:text-white'
                      }`}
                    >
                      {chip.label}
                    </button>
                  );
                })}
              </>
            )}

            <div className="ml-1 flex rounded-full border border-white/10 bg-black/30 p-0.5 text-xs">
              <button
                type="button"
                onClick={() => switchSearchMode('tmdb')}
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1 transition ${
                  useTmdbMode ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Sparkles className="h-3 w-3 text-amber-400" />
                TMDB 搜索
              </button>
              <button
                type="button"
                onClick={() => switchSearchMode('sites')}
                className={`inline-flex items-center gap-1 rounded-full px-3 py-1 transition ${
                  !useTmdbMode ? 'bg-white/15 text-white' : 'text-zinc-400 hover:text-zinc-200'
                }`}
              >
                <Layers className="h-3 w-3" />
                按站点查看
              </button>
            </div>
          </div>

          {useTmdbMode ? (
            <div className="flex items-center gap-2 text-xs text-zinc-400 tabular-nums">
              {isSearchingSites ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                  <span>
                    正在匹配站点 {finishedSites}/{totalSites || '...'}
                  </span>
                </>
              ) : (
                <span>
                  已扫 {totalSites} 个站点 ·{' '}
                  <strong className="font-semibold text-emerald-300">{itemsWithSourcesCount}</strong> 部有资源
                </span>
              )}
            </div>
          ) : (
            !siteModeLoading && (
              <p className="text-xs text-zinc-400">
                共在 <span className="text-amber-300">{siteGroups.length}</span> 个站点找到{' '}
                <span className="text-white">{siteTotalCount}</span> 条结果
              </p>
            )
          )}
        </div>
      )}

      {/* 搜索历史 */}
      {!q && (history?.items.length ?? 0) > 0 && (
        <section className="mb-8">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-medium uppercase tracking-wider text-zinc-400">最近搜索</h2>
            <button
              type="button"
              onClick={async () => {
                await api.clearSearchHistory();
                await queryClient.invalidateQueries({ queryKey: ['search', 'history'] });
              }}
              className="inline-flex items-center gap-1 text-xs text-zinc-500 hover:text-zinc-300"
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
                className="rounded-full border border-white/10 bg-white/[0.04] px-3.5 py-1.5 text-xs text-zinc-300 transition hover:bg-white/10 hover:text-white"
              >
                {item}
              </button>
            ))}
          </div>
        </section>
      )}

      {/* 模式 A：TMDB 优先搜索（复刻 iOS TMDBSearchView） */}
      {q && useTmdbMode && (
        <div className="space-y-8">
          {tmdbLoading ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
              <p className="text-sm">正在搜索 TMDB「{cleanQuery}」...</p>
            </div>
          ) : tmdbError ? (
            <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 p-6 text-center">
              <p className="text-sm text-rose-200">TMDB 搜索失败：{tmdbError}</p>
              <button
                type="button"
                onClick={() => switchSearchMode('sites')}
                className="mt-4 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 hover:bg-amber-300"
              >
                改用按站点搜索
              </button>
            </div>
          ) : (
            <>
              {filteredTmdbItems.length === 0 ? (
                <div className="rounded-2xl border border-white/8 bg-white/[0.02] p-10 text-center text-sm text-zinc-400">
                  TMDB 没有找到「{cleanQuery}」
                  {others.length > 0 ? '，可查看下方站点搜到的结果。' : '。'}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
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
                        className="group flex flex-col text-left focus:outline-none"
                      >
                        <div
                          className={`relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/10 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:ring-amber-400/50 group-hover:shadow-xl group-hover:shadow-black/50 ${
                            isEmpty ? 'opacity-55 grayscale' : ''
                          }`}
                        >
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

                          {fav && (
                            <span
                              className={`absolute right-2 top-2 rounded-md px-1.5 py-0.5 text-[10px] font-semibold shadow-sm backdrop-blur-md ${WATCH_STATUS_META[fav.status].badgeClass}`}
                            >
                              {WATCH_STATUS_META[fav.status].shortLabel}
                            </span>
                          )}

                          {/* 左下角实时资源数角标：查找中 → 🟢 N 源 → 无源 */}
                          <span className="absolute bottom-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-black/70 px-2.5 py-1 text-[11px] font-semibold text-white backdrop-blur-md tabular-nums">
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

                        <h3 className="mt-2 line-clamp-1 text-sm font-semibold text-zinc-100 transition-colors group-hover:text-amber-300">
                          {item.title}
                        </h3>
                        <p className="mt-0.5 line-clamp-1 text-xs text-zinc-500">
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
                <section className="rounded-2xl border border-white/8 bg-white/[0.025]">
                  <button
                    type="button"
                    onClick={() => setShowOthers(v => !v)}
                    className="flex w-full items-center justify-between px-5 py-4 text-left"
                  >
                    <div className="flex items-center gap-2">
                      {showOthers || filteredTmdbItems.length === 0 ? (
                        <ChevronDown className="h-4 w-4 text-zinc-400" />
                      ) : (
                        <ChevronRight className="h-4 w-4 text-zinc-400" />
                      )}
                      <span className="text-sm font-semibold text-white">站点结果（TMDB 未收录）</span>
                    </div>
                    <span className="rounded-full bg-white/8 px-2.5 py-0.5 text-xs text-zinc-400">
                      {others.length}
                    </span>
                  </button>

                  {(showOthers || filteredTmdbItems.length === 0) && (
                    <div className="divide-y divide-white/6 border-t border-white/8 px-5 pb-2">
                      {others.slice(0, 80).map((movie, idx) => (
                        <button
                          key={`${movie.sourceKey || 's'}_${movie.vod_id}_${idx}`}
                          type="button"
                          onClick={() =>
                            navigate(
                              `/detail/${encodeURIComponent(movie.sourceKey || '')}/${encodeURIComponent(movie.vod_id)}`,
                            )
                          }
                          className="flex w-full items-center justify-between gap-4 py-3 text-left text-sm transition hover:text-amber-300"
                        >
                          <span className="truncate text-zinc-100">{movie.vod_name}</span>
                          <span className="shrink-0 text-xs text-zinc-500">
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

      {/* 模式 B：按站点分组搜索 */}
      {q && !useTmdbMode && (
        <div>
          {siteModeLoading ? (
            <div className="flex min-h-[280px] flex-col items-center justify-center gap-3 text-zinc-400">
              <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
              <p className="text-sm">正在并发搜索全部站点「{q}」...</p>
            </div>
          ) : siteModeError ? (
            <div className="rounded-2xl border border-rose-500/20 bg-rose-500/10 p-5 text-sm text-rose-200">
              {siteModeError instanceof Error ? siteModeError.message : '搜索失败'}
            </div>
          ) : siteGroups.length === 0 ? (
            <div className="rounded-2xl border border-white/8 bg-white/[0.02] p-12 text-center text-sm text-zinc-400">
              未搜索到相关影片。
            </div>
          ) : (
            <div className="space-y-10">
              {siteGroups.map(group => (
                <section key={group.siteKey}>
                  <div className="mb-4 flex items-center gap-2.5">
                    <h2 className="text-base font-semibold text-white">{group.siteName}</h2>
                    <span className="rounded-full bg-white/8 px-2.5 py-0.5 text-xs text-zinc-400">
                      {group.items.length}
                    </span>
                  </div>
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
                    {group.items.map((item, idx) => {
                      const fav = lookupWatchFavorite(watchStatusIndex, {
                        siteKey: group.siteKey,
                        vodId: item.vod_id,
                        title: item.vod_name,
                      });
                      return (
                        <MovieCard
                          key={`${group.siteKey}_${item.vod_id}_${idx}`}
                          title={item.vod_name}
                          pic={item.vod_pic}
                          remarks={item.vod_remarks}
                          badge={group.siteName}
                          watchStatus={fav?.status ?? null}
                          subtitle={item.vod_year || item.type_name}
                          onClick={() =>
                            navigate(
                              `/detail/${encodeURIComponent(group.siteKey)}/${encodeURIComponent(item.vod_id)}`,
                            )
                          }
                        />
                      );
                    })}
                  </div>
                </section>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
