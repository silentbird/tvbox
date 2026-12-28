import { useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Link2,
  Loader2,
  Play,
  Search,
} from 'lucide-react';
import { navigateBackWithPosterTransition } from '../lib/viewTransition';
import { isPreview } from '../lib/preview';
import { api, proxyImageUrl } from '../lib/api';
import { prepareVodStart, preloadRouteChunk } from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { EpisodeShelf } from '../components/EpisodeShelf';
import { WorkHeader } from '../components/WorkHeader';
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
  const [togglingFav, setTogglingFav] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
    queryFn: () => api.spiderDetail(decodedSiteKey, decodedVodId),
    enabled: Boolean(decodedSiteKey && decodedVodId),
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
    data?.site?.name ||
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

  const resume = isPreview && history?.sourceIndex !== sourceIdx ? null : history;
  const primaryPlayEpIdx = Math.min(
    Math.max(0, resume?.episodeIndex ?? 0), Math.max(0, (currentSource?.episodes.length ?? 1) - 1),
  );
  const preparePlay = useCallback((episode: number, intent: 'hover' | 'selected' = 'selected') => {
    if (info) void prepareVodStart(info, sourceIdx, episode, data?.site?.direct, intent);
  }, [info, sourceIdx, data?.site?.direct]);

  useEffect(() => {
    if (!info || meta || tmdbLoading) return;
    preloadRouteChunk('play');
    const timer = window.setTimeout(() => preparePlay(primaryPlayEpIdx), 100);
    return () => window.clearTimeout(timer);
  }, [info, meta, tmdbLoading, preparePlay, primaryPlayEpIdx]);

  const handleGoBack = useCallback(() => navigateBackWithPosterTransition(navigate, '/'), [navigate]);

  if (isLoading || (!isDirectMode && info && (tmdbLoading || Boolean(meta)))) {
    const preview = routeState?.previewItem;
    return (
      <div data-tv-pending="" className="pv-work relative">
        <div className="pv-work-body">
          <WorkHeader
            title={preview?.vod_name || info?.vod_name || ''}
            poster={proxyImageUrl(preview?.vod_pic || info?.vod_pic)} onBack={handleGoBack}
          />
        </div>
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
    preparePlay(eIdx);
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
    <div className="pv-work relative pb-12 sm:pb-20">
      <div className="pv-work-body">
        <WorkHeader
          title={displayTitle} backdrop={backdropUrl} poster={posterUrl}
          overview={displayOverview} onBack={handleGoBack}
          tool={(
            <button type="button" onClick={() => setShowMatchModal(true)}>
              {tmdbFetching ? <Loader2 className="animate-spin" size={16} /> : <Link2 size={16} />}
              关联 TMDB
            </button>
          )}
          facts={(
            <>
              <span>{isShortDrama ? '短剧' : '站点详情'}</span>
              <span>{siteName}</span>
              {info.vod_year && <span>{info.vod_year}</span>}
              {info.vod_remarks && <span>{info.vod_remarks}</span>}
            </>
          )}
          ratings={!isShortDrama && (
            <MultiRatingBar meta={null} fallbackTitle={info.vod_name}
              fallbackYear={info.vod_year} fallbackRating={info.vod_score} />
          )}
        >
          <div className="pv-work-actions mt-5 flex flex-col gap-2.5 sm:mt-6 sm:flex-row sm:flex-wrap sm:items-center sm:gap-3">
            {info.sources.length > 0 && (
              <button
                type="button"
                onPointerEnter={() => preparePlay(primaryPlayEpIdx)}
                onFocus={() => preparePlay(primaryPlayEpIdx)}
                data-tv-default=""
                onClick={() => openPlay(sourceIdx, primaryPlayEpIdx)}
                className="pv-primary inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-amber-400 px-5 text-sm font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98] sm:h-10 sm:w-auto sm:px-6"
              >
                <Play className="h-4 w-4 shrink-0 fill-current" />
                <span className="truncate">
                  {resume
                    ? `继续播放 · ${resume.episodeName || `第 ${resume.episodeIndex + 1} 集`}${
                        resume.duration > 0 && resume.progress >= resume.duration * 0.95
                          ? ' (已看完)'
                          : resume.progress > 5
                            ? ` (${formatDuration(resume.progress)})`
                            : ''
                      }`
                    : isPreview ? '立即播放' : `立即播放 · ${siteName}`}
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
              {isPreview ? '更多片源' : '搜索同名其他源'}
            </button>
          </div>
        </WorkHeader>
        {(info.vod_director || info.vod_actor) && (
          <div className="pv-credits">
            {info.vod_director && <p>导演　{info.vod_director}</p>}
            {info.vod_actor && <p className="line-clamp-2">主演　{info.vod_actor}</p>}
          </div>
        )}

        {/* 播放线路与选集区 */}
        <section className="pv-work-sources mt-8 rounded-2xl border border-white/8 bg-[#12141a] p-4 sm:mt-10 sm:p-5">
          {info.sources.length === 0 ? (
            <p className="text-sm text-zinc-400">当前片源暂未提供可播放剧集，可点击上方“搜索同名其他源”</p>
          ) : (
            <>
              <div className="pv-source-line mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <h2 className="text-sm font-medium text-white">{isPreview ? (maxEpisodeCount > 1 ? '选集' : '播放线路') : '线路'}</h2>
                  <span className="inline-flex items-center rounded-lg bg-amber-400/15 px-2.5 py-1 text-xs font-medium text-amber-300 ring-1 ring-amber-400/25">
                    {siteName}
                  </span>
                  <div className="scroll-fade-r no-scrollbar flex max-w-full items-center gap-1.5 overflow-x-auto pr-4 sm:pr-0">
                    {info.sources.map((src, idx) => (
                      <button
                        key={`${src.flag}_${idx}`}
                        type="button"
                        aria-pressed={idx === sourceIdx}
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
                  onPrepare={idx => preparePlay(idx, 'hover')}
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
