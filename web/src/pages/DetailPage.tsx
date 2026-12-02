import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Clock,
  Loader2,
  Play,
  Search,
  Sparkles,
  User,
} from 'lucide-react';
import { api, proxyImageUrl, tmdbImageUrl } from '../lib/api';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { matchEpisodeRef, shouldNumberByOrder } from '../lib/tmdbMatcher';
import { EpisodeShelf } from '../components/EpisodeShelf';
import { MultiRatingBar } from '../components/MultiRatingBar';
import { TMDBMatchModal } from '../components/TMDBMatchModal';
import { WatchStatusControl } from '../components/WatchStatusControl';
import type { TMDBSearchItem, WatchStatus } from '../lib/types';

export function DetailPage() {
  const { siteKey = '', vodId = '' } = useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const decodedSiteKey = decodeURIComponent(siteKey);
  const decodedVodId = decodeURIComponent(vodId);

  const [selectedSourceIdx, setSelectedSourceIdx] = useState<number | null>(null);
  const [selectedSeason, setSelectedSeason] = useState<number | undefined>(undefined);
  const [showMatchModal, setShowMatchModal] = useState(false);
  const [togglingFav, setTogglingFav] = useState(false);

  const [episodeOverrides, setEpisodeOverrides] = useState<Record<string, string>>({});
  const [aiMatches, setAiMatches] = useState<Record<string, string>>({});
  const [isAiMatching, setIsAiMatching] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: ['spider', 'detail', decodedSiteKey, decodedVodId],
    queryFn: () => api.spiderDetail(decodedSiteKey, decodedVodId),
    enabled: Boolean(decodedSiteKey && decodedVodId),
  });

  const { data: config } = useQuery({
    queryKey: ['config'],
    queryFn: api.getConfig,
  });

  const { data: favData } = useQuery({
    queryKey: ['favorites'],
    queryFn: () => api.getFavorites(),
  });

  const info = data?.info;
  const history = data?.history ?? null;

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
    isFetching: tmdbFetching,
    refetch: refetchTmdb,
  } = useQuery({
    queryKey: [
      'tmdb',
      'match',
      decodedSiteKey,
      info?.vod_name,
      info?.vod_year,
      selectedSeason ?? 'auto',
    ],
    queryFn: () =>
      api.matchTmdb({
        siteKey: decodedSiteKey,
        vodName: info!.vod_name,
        year: info?.vod_year,
        episodeCount: maxEpisodeCount,
        episodeNames,
        season: selectedSeason,
      }),
    enabled: Boolean(info?.vod_name),
    staleTime: 10 * 60_000,
  });

  const meta = tmdbData?.metadata ?? null;
  useDocumentTitle(meta?.title || info?.vod_name || undefined);
  const episodeGroupKey =
    info && meta ? `${decodedSiteKey}|${info.vod_name}|${meta.tmdbID}|S${meta.season ?? 1}` : '';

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
    if (!meta || meta.mediaType !== 'tv' || !currentSource || !episodeGroupKey) return;
    const names = currentSource.episodes.map(e => e.name);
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
        title: info?.vod_name || meta.title,
        names: pending,
        tmdbType: meta.mediaType,
        tmdbID: meta.tmdbID,
        season: meta.season ?? 1,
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
  }, [meta, currentSource, episodeGroupKey, episodeOverrides, info]);

  const currentFavorite = useMemo(() => {
    const list = favData?.items ?? [];
    const hit = list.find(
      f =>
        (f.siteKey === decodedSiteKey && f.vodId === info?.vod_id) ||
        Boolean(meta && f.tmdbType === meta.mediaType && f.tmdbId === meta.tmdbID),
    );
    return hit ?? data?.favorite ?? null;
  }, [favData?.items, decodedSiteKey, info?.vod_id, meta, data?.favorite]);

  if (isLoading) {
    return (
      <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-zinc-400">
        <Loader2 className="h-7 w-7 animate-spin text-amber-400" />
        <p className="text-sm">正在获取影片详情...</p>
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
          onClick={() => navigate(-1)}
          className="mt-4 rounded-xl bg-white/10 px-4 py-2 text-xs text-white hover:bg-white/15"
        >
          返回上一页
        </button>
      </div>
    );
  }

  const siteName = config?.sites.find(s => s.key === decodedSiteKey)?.name || decodedSiteKey;
  const backdropUrl =
    tmdbImageUrl(meta?.imageBase, meta?.backdropPath, 'w1280') ??
    proxyImageUrl(info.vod_pic_slide || info.vod_pic);
  const posterUrl =
    tmdbImageUrl(meta?.imageBase, meta?.posterPath, 'w500') ?? proxyImageUrl(info.vod_pic);
  const logoUrl = tmdbImageUrl(meta?.imageBase, meta?.logoPath, 'w500');

  const displayTitle = meta?.title || info.vod_name;
  const displayOverview =
    meta?.overview || (info.vod_content ? info.vod_content.replace(/<[^>]+>/g, '').trim() : '');
  const displayDate = meta?.releaseDate || info.vod_year;

  const openPlay = (sIdx: number, eIdx: number) => {
    const q = new URLSearchParams({
      source: String(sIdx),
      ep: String(eIdx),
    });
    if (meta) {
      q.set('tmdbType', meta.mediaType);
      q.set('tmdbId', String(meta.tmdbID));
      if (meta.mediaType === 'tv') {
        q.set('season', String(selectedSeason ?? meta.season ?? 1));
      }
    }
    navigate(
      `/play/${encodeURIComponent(decodedSiteKey)}/${encodeURIComponent(decodedVodId)}?${q.toString()}`,
    );
  };

  const handleSetWatchStatus = async (status: WatchStatus) => {
    setTogglingFav(true);
    try {
      const inferredMediaType = meta?.mediaType ?? (maxEpisodeCount > 1 ? 'tv' : 'movie');
      await api.upsertFavorite({
        siteKey: decodedSiteKey,
        siteName,
        vodId: info.vod_id,
        vodName: meta?.title || info.vod_name,
        vodPic: meta?.posterPath
          ? `${(meta.imageBase || 'https://image.tmdb.org').replace(/\/+$/, '')}/t/p/w342${meta.posterPath}`
          : info.vod_pic,
        vodRemarks: info.vod_remarks,
        status,
        mediaType: inferredMediaType,
        totalEpisodes:
          inferredMediaType === 'tv'
            ? meta?.episodeCount ?? (maxEpisodeCount > 1 ? maxEpisodeCount : undefined)
            : undefined,
        ...(meta
          ? {
              tmdbType: meta.mediaType,
              tmdbId: meta.tmdbID,
              tmdbSeason: meta.mediaType === 'tv' ? selectedSeason ?? meta.season ?? 1 : undefined,
            }
          : {}),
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
    setSelectedSeason(undefined);
    await queryClient.invalidateQueries({
      queryKey: ['tmdb', 'match', decodedSiteKey, info.vod_name],
    });
    await refetchTmdb();
  };

  const handleSetEpisodeOverride = async (episodeName: string, ref: string | null) => {
    if (!episodeGroupKey) return;
    const res = await api.setEpisodeOverride(episodeGroupKey, episodeName, ref);
    setEpisodeOverrides(res.overrides);
  };

  return (
    <div className="relative pb-20">
      {backdropUrl && (
        <div className="pointer-events-none absolute inset-x-0 top-0 h-[480px] overflow-hidden">
          <img
            src={backdropUrl}
            alt=""
            className={`h-full w-full object-cover object-top ${
              meta?.backdropPath ? 'opacity-45' : 'scale-110 opacity-25 blur-3xl'
            }`}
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
            onClick={() => setShowMatchModal(true)}
            className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-black/45 px-3.5 py-1.5 text-xs font-medium text-zinc-300 backdrop-blur-md transition hover:border-amber-400/40 hover:text-amber-200"
          >
            {tmdbFetching ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
            ) : (
              <Sparkles className="h-3.5 w-3.5 text-amber-400" />
            )}
            {meta ? '重新匹配 TMDB' : '手动匹配 TMDB'}
          </button>
        </div>

        {/* 头部信息区 */}
        <div className="flex flex-col gap-6 md:flex-row md:gap-8">
          <div className="w-44 shrink-0 overflow-hidden rounded-2xl bg-zinc-900 shadow-2xl ring-1 ring-white/15 sm:w-52">
            {posterUrl ? (
              <img src={posterUrl} alt={displayTitle} className="aspect-[2/3] w-full object-cover" />
            ) : (
              <div className="flex aspect-[2/3] items-center justify-center text-sm text-zinc-600">
                暂无海报
              </div>
            )}
          </div>

          <div className="flex flex-1 flex-col justify-between">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-md bg-amber-400/18 px-2 py-0.5 text-xs font-medium text-amber-300 ring-1 ring-amber-400/30">
                  {siteName}
                </span>
                {meta && (
                  <span className="rounded-md bg-sky-400/15 px-2 py-0.5 text-xs font-medium text-sky-300 ring-1 ring-sky-400/25">
                    TMDB · {meta.mediaType === 'tv' ? '剧集' : '电影'}
                  </span>
                )}
                {meta?.certification && (
                  <span className="rounded-md border border-white/20 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200">
                    {meta.certification}
                  </span>
                )}
                {displayDate && (
                  <span className="rounded-md bg-white/8 px-2 py-0.5 text-xs text-zinc-300">
                    {displayDate}
                  </span>
                )}
                {meta?.runtime && (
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
                    alt={displayTitle}
                    className="max-h-20 max-w-xs object-contain drop-shadow-[0_4px_16px_rgba(0,0,0,0.8)] sm:max-w-md"
                  />
                  <p className="mt-2 text-xs text-zinc-400">
                    {displayTitle}
                    {meta?.originalTitle && meta.originalTitle !== displayTitle
                      ? ` · ${meta.originalTitle}`
                      : ''}
                  </p>
                </div>
              ) : (
                <div className="mt-3">
                  <h1 className="text-2xl font-bold tracking-tight text-white sm:text-4xl">
                    {displayTitle}
                  </h1>
                  {meta?.originalTitle && meta.originalTitle !== displayTitle && (
                    <p className="mt-1 text-sm text-zinc-400">{meta.originalTitle}</p>
                  )}
                </div>
              )}

              <MultiRatingBar
                meta={meta}
                fallbackTitle={info.vod_name}
                fallbackYear={info.vod_year}
                fallbackRating={info.vod_score}
                className="mt-3.5"
              />

              <div className="mt-3 flex flex-wrap items-center gap-2">
                {(meta?.genres ?? []).map(g => (
                  <span
                    key={g}
                    className="rounded-full border border-white/10 bg-white/[0.05] px-2.5 py-0.5 text-xs text-zinc-300"
                  >
                    {g}
                  </span>
                ))}
                {info.vod_remarks && (
                  <span className="text-xs font-medium text-amber-300/90">{info.vod_remarks}</span>
                )}
              </div>

              <div className="mt-4 space-y-1.5 text-xs leading-relaxed text-zinc-400">
                {!meta?.cast.length && info.vod_director && (
                  <p>
                    <span className="text-zinc-500">导演：</span>
                    {info.vod_director}
                  </p>
                )}
                {!meta?.cast.length && info.vod_actor && (
                  <p className="line-clamp-2">
                    <span className="text-zinc-500">主演：</span>
                    {info.vod_actor}
                  </p>
                )}
                {displayOverview && (
                  <p className="max-w-3xl pt-1 text-sm leading-6 text-zinc-200/90">
                    {displayOverview}
                  </p>
                )}
              </div>
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              {info.sources.length > 0 && (
                <button
                  type="button"
                  onClick={() => openPlay(history?.sourceIndex ?? sourceIdx, history?.episodeIndex ?? 0)}
                  className="inline-flex items-center gap-2 rounded-xl bg-amber-400 px-6 py-2.5 text-sm font-semibold text-zinc-950 shadow-lg shadow-amber-400/20 transition hover:bg-amber-300"
                >
                  <Play className="h-4 w-4 fill-current" />
                  {history
                    ? `继续播放 · ${history.episodeName || `第 ${history.episodeIndex + 1} 集`}${
                        history.duration > 0 && history.progress >= history.duration * 0.95
                          ? ' (已看完)'
                          : history.progress > 5
                            ? ` (${formatDuration(history.progress)})`
                            : ''
                      }`
                    : '立即播放'}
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
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/12 bg-white/[0.05] px-4 py-2.5 text-sm text-zinc-300 transition hover:bg-white/10 hover:text-white"
              >
                <Search className="h-4 w-4" />
                搜索同名其他源
              </button>
            </div>
          </div>
        </div>

        {/* 播放线路与 16:9 分集海报画廊 */}
        <section className="mt-10 rounded-2xl border border-white/8 bg-white/[0.025] p-5">
          {info.sources.length === 0 ? (
            <p className="text-sm text-zinc-400">当前站点未提供可播放剧集，可点击上方“搜索同名其他源”。</p>
          ) : (
            <>
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 border-b border-white/8 pb-3">
                <div className="no-scrollbar flex items-center gap-2 overflow-x-auto">
                  {info.sources.map((src, idx) => (
                    <button
                      key={`${src.flag}_${idx}`}
                      type="button"
                      onClick={() => setSelectedSourceIdx(idx)}
                      className={`shrink-0 rounded-full px-4 py-1 text-xs font-medium transition ${
                        idx === sourceIdx
                          ? 'bg-amber-400 text-zinc-950'
                          : 'bg-white/[0.06] text-zinc-300 hover:bg-white/12 hover:text-white'
                      }`}
                    >
                      {src.flag} ({src.episodes.length})
                    </button>
                  ))}
                </div>

                {meta && meta.seasons.length > 1 && (
                  <select
                    value={selectedSeason ?? meta.season ?? 1}
                    onChange={e => setSelectedSeason(Number(e.target.value))}
                    className="rounded-lg border border-white/10 bg-black/40 px-2.5 py-1.5 text-xs text-zinc-200 focus:border-amber-400/60 focus:outline-none"
                    title="切换匹配的 TMDB 季数以校准分集简介与剧照"
                  >
                    {meta.seasons.map(s => (
                      <option key={s.number} value={s.number}>
                        TMDB {s.name || `第 ${s.number} 季`}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {currentSource && (
                <EpisodeShelf
                  episodes={currentSource.episodes}
                  metadata={meta}
                  posterUrl={posterUrl}
                  activeIndex={
                    history && history.sourceIndex === sourceIdx ? history.episodeIndex : undefined
                  }
                  activeProgress={
                    history && history.sourceIndex === sourceIdx
                      ? { progress: history.progress, duration: history.duration }
                      : null
                  }
                  episodeOverrides={episodeOverrides}
                  aiMatches={aiMatches}
                  isAiMatching={isAiMatching}
                  onPlay={epIdx => openPlay(sourceIdx, epIdx)}
                  onSetEpisodeOverride={handleSetEpisodeOverride}
                />
              )}
            </>
          )}
        </section>

        {/* TMDB 演职员画廊 */}
        {meta && meta.cast.length > 0 && (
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

      <TMDBMatchModal
        open={showMatchModal}
        initialQuery={info.vod_name}
        onClose={() => setShowMatchModal(false)}
        onSelect={handleSelectTmdbOverride}
      />
    </div>
  );
}
