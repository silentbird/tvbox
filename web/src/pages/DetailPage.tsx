import { useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Link2,
  Loader2,
  Play,
  Search,
} from 'lucide-react';
import { api, proxyImageUrl } from '../lib/api';
import { preloadRouteChunk } from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { EpisodeShelf } from '../components/EpisodeShelf';
import { MultiRatingBar } from '../components/MultiRatingBar';
import { TMDBMatchModal } from '../components/TMDBMatchModal';
import { WatchStatusControl } from '../components/WatchStatusControl';
import type { FavoriteItem, MovieItem, TMDBSearchItem, WatchStatus } from '../lib/types';

/**
 * `/detail/:siteKey/:vodId` 智能桥接与无 TMDB 兜底页：
 * 1. 自动用站点资源反查 TMDB，命中则直接重定向到统一的 `/tmdb/:type/:id`（并携带原站点作为优先片源）；
 * 2. 仅当 TMDB 确实未收录（如竖屏短剧、未播花絮、晚会等）时，以统一布局呈现「无 TMDB 兜底态」，
 *    并提供「手动关联 TMDB」按钮以便随时并入统一聚合页。
 */
export function DetailPage() {
  const { siteKey = '', vodId = '' } = useParams();
  const [searchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const decodedSiteKey = decodeURIComponent(siteKey);
  const decodedVodId = decodeURIComponent(vodId);
  const routeState = (location.state ?? null) as {
    siteName?: string;
    shortDrama?: boolean;
    previewItem?: MovieItem;
  } | null;
  const isDirectMode = searchParams.get('direct') === '1' || Boolean(routeState?.shortDrama);
  const isShortDrama = searchParams.get('kind') === 'short' || Boolean(routeState?.shortDrama);

  const [selectedSourceIdx, setSelectedSourceIdx] = useState<number | null>(null);
  const [showMatchModal, setShowMatchModal] = useState(false);
  const [overviewExpanded, setOverviewExpanded] = useState(false);
  const [togglingFav, setTogglingFav] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
    queryFn: () => api.spiderDetail(decodedSiteKey, decodedVodId),
    enabled: Boolean(decodedSiteKey && decodedVodId),
    staleTime: 60_000,
  });

  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
    enabled: !routeState?.siteName,
    staleTime: 60_000,
  });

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

  const info = data?.info;
  const history = data?.history ?? null;
  const siteName =
    routeState?.siteName ||
    config?.sites.find(s => s.key === decodedSiteKey)?.name ||
    decodedSiteKey;

  const sourceIdx =
    selectedSourceIdx ?? Math.min(history?.sourceIndex ?? 0, Math.max(0, (info?.sources.length ?? 1) - 1));
  const currentSource = info?.sources[sourceIdx];

  const episodeNames = useMemo(
    () => (currentSource?.episodes ?? []).map(ep => ep.name),
    [currentSource],
  );

  const maxEpisodeCount = useMemo(
    () => Math.max(1, ...(info?.sources ?? []).map(s => s.episodes.length)),
    [info?.sources],
  );

  const {
    data: tmdbData,
    isLoading: tmdbLoading,
    isFetching: tmdbFetching,
  } = useQuery({
    queryKey: [
      'tmdb',
      'match',
      decodedSiteKey,
      info?.vod_name,
      info?.vod_year,
      'auto',
    ],
    queryFn: () =>
      api.matchTmdb({
        siteKey: decodedSiteKey,
        vodName: info!.vod_name,
        year: info?.vod_year,
        episodeCount: maxEpisodeCount,
        episodeNames,
      }),
    enabled: Boolean(info?.vod_name) && !isDirectMode,
    staleTime: 10 * 60_000,
  });

  const meta = isDirectMode ? null : (tmdbData?.metadata ?? null);
  useDocumentTitle(meta?.title || info?.vod_name || undefined);

  // 命中 TMDB 时自动平滑重定向到统一 TMDB 详情页，并携带当前站点作为首选片源
  useEffect(() => {
    if (isDirectMode || !info || !meta) return;
    const sp = new URLSearchParams();
    if (meta.mediaType === 'tv' && meta.season) {
      sp.set('season', String(meta.season));
    }
    sp.set('preferSite', decodedSiteKey);
    sp.set('preferVod', info.vod_id);
    navigate(`/tmdb/${meta.mediaType}/${meta.tmdbID}?${sp.toString()}`, {
      replace: true,
      state: {
        preferSource: {
          siteKey: decodedSiteKey,
          siteName,
          info,
        },
      },
    });
  }, [info, meta, decodedSiteKey, siteName, navigate]);

  const currentFavorite = useMemo(() => {
    const list = favData?.items ?? [];
    const hit = list.find(f => f.siteKey === decodedSiteKey && f.vodId === info?.vod_id);
    return hit ?? data?.favorite ?? null;
  }, [favData?.items, decodedSiteKey, info?.vod_id, data?.favorite]);

  // 无 TMDB 跳转、停留在原站详情页时，延迟 350ms 静默预热首播集 + PlayPage chunk（网盘提前转存 + CDN 预连接）
  useEffect(() => {
    if (!info || meta || tmdbLoading) return;
    preloadRouteChunk('play');
    const sIdx = data?.history?.sourceIndex ?? 0;
    const src = info.sources[sIdx] ?? info.sources[0];
    if (!src || src.episodes.length === 0) return;
    const eIdx = Math.min(
      Math.max(0, data?.history?.episodeIndex ?? 0),
      Math.max(0, src.episodes.length - 1),
    );
    const ep = src.episodes[eIdx];
    if (!ep?.url) return;
    const timer = window.setTimeout(() => {
      void api.prefetchPlay(decodedSiteKey, src.flag, ep.url);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [info, meta, tmdbLoading, data?.history?.sourceIndex, data?.history?.episodeIndex, decodedSiteKey]);

  const handleGoBack = () => {
    const historyIdx =
      window.history.state && typeof window.history.state.idx === 'number'
        ? window.history.state.idx
        : 0;
    if (historyIdx > 0) {
      navigate(-1);
    } else {
      navigate('/', { replace: true });
    }
  };

  if (isLoading || (!isDirectMode && info && (tmdbLoading || Boolean(meta)))) {
    const preview = routeState?.previewItem;
    if (isLoading && isDirectMode && preview) {
      const previewPic = proxyImageUrl(preview.vod_pic);
      return (
        <div className="mx-auto max-w-[1320px] px-4 pb-12 pt-4 sm:px-6 sm:pt-6">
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
              正在加载分集…
            </span>
          </div>
          <div className="flex flex-col gap-5 md:flex-row md:gap-8">
            <div className="flex items-start gap-4 md:block">
              <div className="w-28 shrink-0 overflow-hidden rounded-xl bg-[#16181f] shadow-2xl shadow-black/60 ring-1 ring-white/14 sm:w-36 md:w-52 md:rounded-2xl">
                {previewPic ? (
                  <img
                    src={previewPic}
                    alt={preview.vod_name}
                    className="aspect-[2/3] w-full object-cover"
                  />
                ) : (
                  <div className="flex aspect-[2/3] items-center justify-center text-xs text-zinc-600">
                    暂无海报
                  </div>
                )}
              </div>
              <div className="min-w-0 flex-1 md:hidden">
                <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300">
                  {isShortDrama ? '短剧' : siteName}
                </span>
                <h1 className="mt-2 text-lg font-semibold leading-snug text-white">
                  {preview.vod_name}
                </h1>
                {preview.vod_remarks && (
                  <p className="mt-1 text-xs text-zinc-400">{preview.vod_remarks}</p>
                )}
              </div>
            </div>
            <div className="flex min-w-0 flex-1 flex-col gap-4">
              <div className="hidden md:block">
                <span className="rounded bg-amber-400/15 px-2 py-0.5 text-xs font-medium text-amber-300">
                  {isShortDrama ? `短剧 · ${siteName}` : siteName}
                </span>
                <h1 className="mt-3 text-3xl font-bold tracking-tight text-white">
                  {preview.vod_name}
                </h1>
                {preview.vod_remarks && (
                  <p className="mt-1.5 text-sm text-zinc-400">{preview.vod_remarks}</p>
                )}
              </div>
              <div className="h-11 w-36 animate-pulse rounded-xl bg-white/10" />
            </div>
          </div>
          <div className="mt-8 grid grid-cols-3 gap-2.5 sm:grid-cols-6 md:grid-cols-8">
            {Array.from({ length: 12 }).map((_, i) => (
              <div
                key={i}
                className="h-10 animate-pulse rounded-lg border border-white/6 bg-[#12141a]"
              />
            ))}
          </div>
        </div>
      );
    }
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-zinc-400">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <p className="text-sm">
          {isLoading ? '正在获取影片资料...' : '正在匹配 TMDB 作品资料...'}
        </p>
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-16 text-center">
        <p className="text-sm text-rose-300">
          {error instanceof Error ? error.message : '加载影片详情失败'}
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

  const backdropUrl = proxyImageUrl(info.vod_pic_slide || info.vod_pic);
  const posterUrl = proxyImageUrl(info.vod_pic);
  const displayTitle = info.vod_name;
  const displayOverview = info.vod_content ? info.vod_content.replace(/<[^>]+>/g, '').trim() : '';

  const openPlay = (sIdx: number, eIdx: number) => {
    const q = new URLSearchParams({
      source: String(sIdx),
      ep: String(eIdx),
    });
    const flag = info.sources[sIdx]?.flag;
    if (flag) q.set('flag', flag);
    navigate(
      `/play/${encodeURIComponent(decodedSiteKey)}/${encodeURIComponent(decodedVodId)}?${q.toString()}`,
      { state: { fromDetail: true, preloadedInfo: info } },
    );
  };

  const handleSetWatchStatus = async (status: WatchStatus) => {
    setTogglingFav(true);
    try {
      const inferredMediaType = maxEpisodeCount > 1 ? 'tv' : 'movie';
      await api.upsertFavorite({
        siteKey: decodedSiteKey,
        siteName,
        vodId: info.vod_id,
        vodName: info.vod_name,
        vodPic: info.vod_pic,
        vodRemarks: info.vod_remarks,
        status,
        mediaType: inferredMediaType,
        totalEpisodes: inferredMediaType === 'tv' && maxEpisodeCount > 1 ? maxEpisodeCount : undefined,
      });
      await queryClient.invalidateQueries({
        queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
      });
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
    } finally {
      setTogglingFav(false);
    }
  };

  const handleSaveWatchMeta = async (patch: { personalRating: number | null; note: string | null }) => {
    if (!currentFavorite) return;
    await api.updateFavorite(currentFavorite.id, patch);
    await queryClient.invalidateQueries({
      queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
    });
    await queryClient.invalidateQueries({ queryKey: ['favorites'] });
  };

  const handleRemoveWatchStatus = async () => {
    if (!currentFavorite) return;
    setTogglingFav(true);
    try {
      await api.deleteFavorite(currentFavorite.id);
      await queryClient.invalidateQueries({
        queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
      });
      await queryClient.invalidateQueries({ queryKey: ['favorites'] });
    } finally {
      setTogglingFav(false);
    }
  };

  const handleSelectTmdbOverride = async (item: TMDBSearchItem | null) => {
    await api.overrideTmdb({
      siteKey: decodedSiteKey,
      vodName: info.vod_name,
      mediaType: item ? item.mediaType : null,
      tmdbID: item ? item.tmdbID : null,
    });
    await queryClient.invalidateQueries({
      queryKey: ['tmdb', 'match', decodedSiteKey, info.vod_name],
    });
    if (item) {
      const sp = new URLSearchParams({
        preferSite: decodedSiteKey,
        preferVod: info.vod_id,
      });
      navigate(`/tmdb/${item.mediaType}/${item.tmdbID}?${sp.toString()}`, {
        replace: true,
        state: {
          searchItem: item,
          preferSource: {
            siteKey: decodedSiteKey,
            siteName,
            info,
          },
        },
      });
    }
  };

  return (
    <div className="relative pb-12 sm:pb-20">
      {backdropUrl && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[360px] overflow-hidden sm:h-[480px]">
          <img
            src={backdropUrl}
            alt=""
            className="h-full w-full scale-110 object-cover object-top opacity-25 blur-3xl"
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
            onClick={() => setShowMatchModal(true)}
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-400/35 bg-amber-400/12 px-3 text-xs font-medium text-amber-200 backdrop-blur-sm transition-colors hover:bg-amber-400/20"
          >
            {tmdbFetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
            ) : (
              <Link2 className="h-3.5 w-3.5 text-amber-400" strokeWidth={1.75} />
            )}
            关联 TMDB
          </button>
        </div>

        {/* 统一头部信息区（手机端左图右文紧凑排布，桌面端舒展双栏） */}
        <div className="flex flex-col gap-5 md:flex-row md:gap-8">
          <div className="flex items-start gap-4 md:block">
            <div className="w-28 shrink-0 overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/12 sm:w-36 md:w-52 md:rounded-2xl">
              {posterUrl ? (
                <img src={posterUrl} alt={displayTitle} className="aspect-[2/3] w-full object-cover" />
              ) : (
                <div className="flex aspect-[2/3] items-center justify-center text-xs text-zinc-600">
                  暂无海报
                </div>
              )}
            </div>

            {/* 手机端海报右侧核心标题与徽标 */}
            <div className="min-w-0 flex-1 md:hidden">
              <div className="flex flex-wrap items-center gap-1.5">
                {isShortDrama ? (
                  <span className="rounded bg-amber-400/20 px-1.5 py-0.5 text-[11px] font-medium text-amber-300">
                    短剧直连
                  </span>
                ) : (
                  <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[11px] font-medium text-rose-300">
                    兜底模式
                  </span>
                )}
                <span className="rounded bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-300">
                  {siteName}
                </span>
                {info.vod_year && (
                  <span className="rounded bg-white/8 px-1.5 py-0.5 text-[11px] text-zinc-300 tabular-nums">
                    {info.vod_year}
                  </span>
                )}
              </div>
              <h1 className="mt-2 text-lg font-semibold leading-snug tracking-tight text-white sm:text-xl">
                {displayTitle}
              </h1>
              {info.vod_remarks && (
                <p className="mt-1 text-xs font-medium text-amber-300/90">{info.vod_remarks}</p>
              )}
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col justify-between">
            <div>
              {/* 手机端评分全宽展示，避免窄列折行把播放按钮推下首屏 */}
              {!isShortDrama && (
                <div className="mb-3 md:hidden">
                  <MultiRatingBar
                    meta={null}
                    fallbackTitle={info.vod_name}
                    fallbackYear={info.vod_year}
                    fallbackRating={info.vod_score}
                  />
                </div>
              )}

              <div className="hidden md:block">
                <div className="flex flex-wrap items-center gap-2">
                  {isShortDrama ? (
                    <span className="rounded bg-amber-400/20 px-2 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/35">
                      短剧频道 · 源站直连秒播
                    </span>
                  ) : (
                    <span className="rounded bg-rose-500/15 px-2 py-0.5 text-xs font-medium text-rose-300 ring-1 ring-rose-400/25">
                      未收录于 TMDB · 兜底模式
                    </span>
                  )}
                  <span className="rounded bg-amber-400/15 px-2 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/25">
                    来源：{siteName}
                  </span>
                  {info.vod_year && (
                    <span className="rounded bg-white/8 px-2 py-0.5 text-xs text-zinc-300 tabular-nums">
                      {info.vod_year}
                    </span>
                  )}
                </div>

                <div className="mt-3">
                  <h1 className="text-3xl font-semibold tracking-tight text-white lg:text-4xl">
                    {displayTitle}
                  </h1>
                  <p className="mt-1.5 text-xs text-zinc-400">
                    {isShortDrama
                      ? '短剧直连模式 · 已跳过 TMDB 匹配直接加载选集；如需切换其他站片源，可在播放页点击「换站」'
                      : 'TMDB 暂未匹配到此条目，可点击右上角「关联 TMDB」并入全站多源聚合页'}
                  </p>
                </div>

                {!isShortDrama && (
                  <MultiRatingBar
                    meta={null}
                    fallbackTitle={info.vod_name}
                    fallbackYear={info.vod_year}
                    fallbackRating={info.vod_score}
                    className="mt-3"
                  />
                )}

                {info.vod_remarks && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <span className="text-xs font-medium text-amber-300/90">{info.vod_remarks}</span>
                  </div>
                )}
              </div>

              <div className="space-y-1.5 text-xs leading-relaxed text-zinc-400 md:mt-4">
                {info.vod_director && (
                  <p>
                    <span className="text-zinc-500">导演：</span>
                    {info.vod_director}
                  </p>
                )}
                {info.vod_actor && (
                  <p className="line-clamp-2">
                    <span className="text-zinc-500">主演：</span>
                    {info.vod_actor}
                  </p>
                )}
                {displayOverview && (
                  <div className="max-w-3xl pt-1">
                    <p
                      className={`text-sm leading-6 text-zinc-200/90 ${
                        overviewExpanded ? '' : 'line-clamp-3 md:line-clamp-none'
                      }`}
                    >
                      {displayOverview}
                    </p>
                    {displayOverview.length > 72 && (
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
              </div>
            </div>

            <div className="mt-5 flex flex-col gap-2.5 sm:mt-6 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
              {info.sources.length > 0 && (
                <button
                  type="button"
                  onClick={() => openPlay(history?.sourceIndex ?? sourceIdx, history?.episodeIndex ?? 0)}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] sm:h-10 sm:w-auto sm:px-6"
                >
                  <Play className="h-4 w-4 shrink-0 fill-current" />
                  <span className="truncate">
                    {history
                      ? `继续播放 · ${history.episodeName || `第 ${history.episodeIndex + 1} 集`}${
                          history.duration > 0 && history.progress >= history.duration * 0.95
                            ? ' (已看完)'
                            : history.progress > 5
                              ? ` (${formatDuration(history.progress)})`
                              : ''
                        }`
                      : `立即播放 · ${siteName}`}
                  </span>
                </button>
              )}

              <WatchStatusControl
                favorite={currentFavorite}
                busy={togglingFav}
                onSelectStatus={handleSetWatchStatus}
                onSaveMeta={handleSaveWatchMeta}
                onRemove={handleRemoveWatchStatus}
              />

              <button
                type="button"
                onClick={() => navigate(`/search?q=${encodeURIComponent(displayTitle)}`)}
                className="inline-flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-white/10 bg-[#12141a] px-4 text-sm text-zinc-300 transition-colors hover:bg-white/10 hover:text-white sm:w-auto"
              >
                <Search className="h-4 w-4" strokeWidth={1.75} />
                搜索同名其他源
              </button>
            </div>
          </div>
        </div>

        {/* 播放线路与选集区 */}
        <section className="mt-8 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:mt-10 sm:p-5">
          {info.sources.length === 0 ? (
            <p className="text-sm text-zinc-400">当前片源暂未提供可播放剧集，可点击上方“搜索同名其他源”</p>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <h2 className="text-sm font-medium text-white">线路</h2>
                  <span className="inline-flex items-center rounded-lg bg-amber-400/15 px-2.5 py-1 text-xs font-medium text-amber-300 ring-1 ring-amber-400/25">
                    {siteName}
                  </span>
                  <div className="scroll-fade-r no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto pr-4 sm:pr-0">
                    {info.sources.map((src, idx) => (
                      <button
                        key={`${src.flag}_${idx}`}
                        type="button"
                        onClick={() => setSelectedSourceIdx(idx)}
                        className={`h-9 shrink-0 rounded-lg px-3 text-xs font-medium transition-colors tabular-nums sm:h-8 ${
                          idx === sourceIdx
                            ? 'bg-amber-400 text-zinc-950'
                            : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12 hover:text-white'
                        }`}
                      >
                        {src.flag} ({src.episodes.length})
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {currentSource && (
                <EpisodeShelf
                  episodes={currentSource.episodes}
                  metadata={null}
                  posterUrl={posterUrl}
                  activeIndex={
                    history && history.sourceIndex === sourceIdx ? history.episodeIndex : undefined
                  }
                  activeProgress={
                    history && history.sourceIndex === sourceIdx
                      ? { progress: history.progress, duration: history.duration }
                      : null
                  }
                  onPlay={epIdx => openPlay(sourceIdx, epIdx)}
                />
              )}
            </>
          )}
        </section>
      </div>

      <TMDBMatchModal
        open={showMatchModal}
        initialQuery={info.vod_name}
        onClose={() => setShowMatchModal(false)}
        onSelect={handleSelectTmdbOverride}
      />
    </div>
  );
}
