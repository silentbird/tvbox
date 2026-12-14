import { Dices, Film, Play, Search, Star, X } from 'lucide-react';
import { proxyImageUrl, tmdbImageUrl } from '../lib/api';
import { getTmdbGenreLabel } from '../lib/discoverFilters';
import type { MovieItem, TMDBSearchItem } from '../lib/types';

export type RandomPickTarget =
  | { source: 'tmdb'; item: TMDBSearchItem }
  | { source: 'douban'; item: MovieItem }
  | { source: 'short'; item: MovieItem };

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
  const isShort = pick.source === 'short';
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
    <div className="relative mb-6 overflow-hidden rounded-2xl border border-amber-400/25 bg-[#12141a]">
      {backdropUrl && (
        <img
          src={backdropUrl}
          alt=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-20 blur-xl"
        />
      )}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#0b0c10]/95 via-[#0b0c10]/85 to-[#0b0c10]/70" />

      <button
        type="button"
        onClick={onClose}
        title="收起推荐卡片"
        aria-label="收起推荐卡片"
        className="absolute right-2.5 top-2.5 z-10 inline-flex h-9 w-9 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:bg-white/10 hover:text-white"
      >
        <X className="h-4 w-4" strokeWidth={1.75} />
      </button>

      <div className="relative p-4 sm:p-5">
        <div className="flex items-start gap-4 sm:items-center sm:gap-5">
          {/* 海报：手机与桌面均保持左图右文紧凑比例 */}
          <button
            type="button"
            onClick={onOpen}
            className="relative aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/12 transition-colors hover:ring-amber-400/55 sm:w-28"
          >
            {posterUrl ? (
              <img src={posterUrl} alt={title} className="h-full w-full object-cover" />
            ) : (
              <div className="flex h-full w-full items-center justify-center text-zinc-600">
                <Film className="h-7 w-7" strokeWidth={1.5} />
              </div>
            )}
          </button>

          {/* 作品信息 */}
          <div className="min-w-0 flex-1 pr-7 sm:pr-8">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex items-center gap-1 rounded bg-amber-400/18 px-2 py-0.5 text-[11px] font-medium text-amber-300">
                <Dices className="h-3 w-3" strokeWidth={1.75} />
                随机挑中
              </span>

              {isTmdb && (
                <span className="rounded bg-white/10 px-2 py-0.5 text-[11px] font-medium text-zinc-200">
                  {pick.item.mediaType === 'tv' ? '剧集' : '电影'}
                </span>
              )}

              {ratingLabel && (
                <span className="inline-flex items-center gap-1 rounded bg-amber-400/12 px-2 py-0.5 text-[11px] font-medium text-amber-300 tabular-nums">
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
                  className="hidden rounded bg-white/[0.06] px-2 py-0.5 text-[11px] text-zinc-300 sm:inline"
                >
                  {g}
                </span>
              ))}
            </div>

            <h3 className="mt-2 line-clamp-2 text-base font-semibold tracking-tight text-white sm:truncate sm:text-xl">
              {title}
            </h3>
            {originalTitle && (
              <p className="mt-0.5 truncate text-xs text-zinc-400">{originalTitle}</p>
            )}

            {/* 桌面端简介与按钮直接跟在右侧 */}
            <div className="hidden sm:block">
              {isTmdb ? (
                <p className="mt-2 line-clamp-3 text-sm leading-relaxed text-zinc-300">
                  {pick.item.overview || '暂无中文简介，点击进入详情页查看演员表与全站片源。'}
                </p>
              ) : (
                <div className="mt-2 space-y-1 text-sm text-zinc-300">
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

              <div className="mt-4 flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={onOpen}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 transition-colors hover:bg-amber-300 active:scale-[0.98]"
                >
                  {isTmdb || isShort ? (
                    <Play className="h-3.5 w-3.5 fill-current" />
                  ) : (
                    <Search className="h-3.5 w-3.5" strokeWidth={1.75} />
                  )}
                  {isTmdb ? '查看详情 · 自动找源' : isShort ? '直连选集 · 立即观看' : '聚合搜索找源'}
                </button>

                <button
                  type="button"
                  disabled={loading}
                  onClick={onReroll}
                  className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-3.5 text-xs font-medium text-zinc-100 transition-colors hover:bg-white/12 active:scale-[0.98] disabled:opacity-50"
                >
                  <Dices className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                  {loading ? '挑选…' : '换一部'}
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* 手机端简介与全宽操作区 */}
        <div className="mt-3 sm:hidden">
          {isTmdb ? (
            <p className="line-clamp-2 text-xs leading-relaxed text-zinc-300">
              {pick.item.overview || '暂无中文简介，点击进入详情页查看演员表与全站片源。'}
            </p>
          ) : (
            <p className="line-clamp-2 text-xs leading-relaxed text-zinc-300">
              {[pick.item.vod_director ? `导演：${pick.item.vod_director}` : '', pick.item.vod_actor ? `主演：${pick.item.vod_actor}` : '']
                .filter(Boolean)
                .join(' · ') || '点击立即在已配置的视频源中聚合搜索这部作品。'}
            </p>
          )}
          <div className="mt-3 flex items-center gap-2">
            <button
              type="button"
              onClick={onOpen}
              className="inline-flex h-10 flex-1 items-center justify-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 transition-colors active:scale-[0.98]"
            >
              {isTmdb || isShort ? (
                <Play className="h-3.5 w-3.5 fill-current" />
              ) : (
                <Search className="h-3.5 w-3.5" strokeWidth={1.75} />
              )}
              {isTmdb ? '查看详情' : isShort ? '立即选集' : '聚合搜索'}
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={onReroll}
              className="inline-flex h-10 shrink-0 items-center justify-center gap-1.5 rounded-lg border border-white/12 bg-white/[0.06] px-4 text-xs font-medium text-zinc-100 transition-colors active:scale-[0.98] disabled:opacity-50"
            >
              <Dices className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} />
              {loading ? '挑选中' : '换一部'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
