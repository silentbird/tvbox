import { Dices, Film, Play, Search, Sparkles, Star, X } from 'lucide-react';
import { proxyImageUrl, tmdbImageUrl } from '../lib/api';
import { getTmdbGenreLabel } from '../lib/discoverFilters';
import type { MovieItem, TMDBSearchItem } from '../lib/types';

export type RandomPickTarget =
  | { source: 'tmdb'; item: TMDBSearchItem }
  | { source: 'douban'; item: MovieItem };

interface RandomPickCardProps {
  pick: RandomPickTarget;
  loading: boolean;
  onReroll: () => void;
  onOpen: () => void;
  onClose: () => void;
}

export function RandomPickCard({
  pick,
  loading,
  onReroll,
  onOpen,
  onClose,
}: RandomPickCardProps) {
  const isTmdb = pick.source === 'tmdb';
  const title = isTmdb ? pick.item.title : pick.item.vod_name;
  const originalTitle =
    isTmdb && pick.item.originalTitle && pick.item.originalTitle !== pick.item.title
      ? pick.item.originalTitle
      : undefined;
  const posterUrl = isTmdb
    ? tmdbImageUrl(pick.item.imageBase, pick.item.posterPath, 'w342')
    : proxyImageUrl(pick.item.vod_pic);
  const backdropUrl = isTmdb
    ? tmdbImageUrl(pick.item.imageBase, pick.item.backdropPath || pick.item.posterPath, 'w780')
    : proxyImageUrl(pick.item.vod_pic);

  const ratingLabel = isTmdb
    ? pick.item.rating
      ? pick.item.rating.toFixed(1)
      : undefined
    : pick.item.vod_remarks?.replace(/^豆瓣\s*/, '') || undefined;

  const genres = isTmdb
    ? (pick.item.genreIds ?? [])
        .map(id => getTmdbGenreLabel(id))
        .filter((g): g is string => Boolean(g))
        .slice(0, 4)
    : [];

  return (
    <div className="relative mb-6 overflow-hidden rounded-2xl border border-amber-400/30 bg-zinc-950 shadow-2xl shadow-black/40">
      {/* 氛围背景 */}
      {backdropUrl && (
        <img
          src={backdropUrl}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full scale-105 object-cover opacity-25 blur-xl"
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0b0c10]/95 via-[#0b0c10]/85 to-[#0b0c10]/70" />

      <button
        type="button"
        onClick={onClose}
        title="收起推荐卡片"
        className="absolute right-3 top-3 z-10 rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white"
      >
        <X className="h-4 w-4" />
      </button>

      <div className="relative flex flex-col gap-4 p-4 sm:flex-row sm:items-center sm:gap-5 sm:p-5">
        {/* 海报 */}
        <button
          type="button"
          onClick={onOpen}
          className="group relative h-40 w-[106px] shrink-0 overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/15 shadow-lg transition hover:ring-amber-400/60 sm:h-44 sm:w-[118px]"
        >
          {posterUrl ? (
            <img
              src={posterUrl}
              alt={title}
              className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
            />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-zinc-600">
              <Film className="h-8 w-8" />
            </div>
          )}
        </button>

        {/* 作品信息 */}
        <div className="min-w-0 flex-1 pr-6 sm:pr-8">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-400/20 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300 ring-1 ring-amber-400/35">
              <Sparkles className="h-3 w-3" />
              为你随机挑中
            </span>

            {isTmdb && (
              <span className="rounded-md bg-white/10 px-2 py-0.5 text-[11px] font-medium text-sky-300">
                {pick.item.mediaType === 'tv' ? '剧集' : '电影'}
              </span>
            )}

            {ratingLabel && (
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-400/15 px-2 py-0.5 text-[11px] font-semibold text-amber-300">
                <Star className="h-3 w-3 fill-current" />
                {isTmdb ? ratingLabel : `豆瓣 ${ratingLabel}`}
              </span>
            )}

            {isTmdb && pick.item.year && (
              <span className="text-xs text-zinc-400 tabular-nums">{pick.item.year}</span>
            )}

            {genres.map(g => (
              <span
                key={g}
                className="rounded-md bg-white/[0.06] px-2 py-0.5 text-[11px] text-zinc-300"
              >
                {g}
              </span>
            ))}
          </div>

          <h3 className="mt-2 truncate text-lg font-bold tracking-tight text-white sm:text-xl">
            {title}
          </h3>
          {originalTitle && (
            <p className="mt-0.5 truncate text-xs text-zinc-400">{originalTitle}</p>
          )}

          {isTmdb ? (
            <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-zinc-300 sm:text-sm">
              {pick.item.overview || '暂无中文简介，点击进入详情页查看演员表与全站片源。'}
            </p>
          ) : (
            <div className="mt-2 space-y-1 text-xs text-zinc-300 sm:text-sm">
              {pick.item.vod_director && (
                <p className="line-clamp-1">
                  <span className="text-zinc-500">导演：</span>
                  {pick.item.vod_director}
                </p>
              )}
              {pick.item.vod_actor && (
                <p className="line-clamp-2">
                  <span className="text-zinc-500">主演：</span>
                  {pick.item.vod_actor}
                </p>
              )}
              {!pick.item.vod_director && !pick.item.vod_actor && (
                <p className="text-zinc-400">点击立即在已配置的视频源中聚合搜索这部作品。</p>
              )}
            </div>
          )}

          <div className="mt-4 flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-4 py-2 text-xs font-semibold text-zinc-950 shadow-lg shadow-amber-400/15 transition hover:bg-amber-300"
            >
              {isTmdb ? <Play className="h-3.5 w-3.5 fill-current" /> : <Search className="h-3.5 w-3.5" />}
              {isTmdb ? '查看详情 · 自动找源' : '聚合搜索找源'}
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={onReroll}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/[0.07] px-3.5 py-2 text-xs font-medium text-zinc-100 transition hover:bg-white/14 disabled:opacity-50"
            >
              <Dices className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              {loading ? '正在挑选...' : '换一部'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
