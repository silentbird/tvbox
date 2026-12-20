import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Loader2, Play, Trash2 } from 'lucide-react';
import { api, proxyImageUrl } from '../lib/api';
import {
  cancelHoverIntent,
  prefetchPlayFromHistory,
  prefetchSpiderDetail,
  prefetchTmdbDetail,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import type { WatchHistoryItem } from '../lib/types';

export function HistoryPage() {
  useDocumentTitle('观看历史');
  const queryClient = useQueryClient();
  const [confirmClear, setConfirmClear] = useState(false);

  useEffect(() => {
    if (!confirmClear) return;
    const t = window.setTimeout(() => setConfirmClear(false), 3500);
    return () => window.clearTimeout(t);
  }, [confirmClear]);

  const cachedHistory = readSwrCache<{ items: WatchHistoryItem[] }>('home:history:v2');
  const { data, isLoading } = useQuery({
    queryKey: ['history'],
    queryFn: wrapSwrQuery('home:history:v2', api.getHistory),
    staleTime: 15_000,
    initialData: cachedHistory?.data,
    initialDataUpdatedAt: cachedHistory?.savedAt,
  });

  const items = data?.items ?? [];

  const handleDelete = async (id: string) => {
    await api.deleteHistory(id);
    await queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const handleClear = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    setConfirmClear(false);
    await api.clearHistory();
    await queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  return (
    <div className="mx-auto max-w-[1280px] px-4 pb-10 pt-4 sm:px-6 sm:pb-16 sm:pt-6">
      <div className="mb-5 flex items-center justify-between gap-3 sm:mb-6">
        <div className="flex items-center gap-2.5">
          <Clock className="h-5 w-5 text-amber-400" strokeWidth={1.75} />
          <h1 className="text-lg font-semibold text-white sm:text-xl">观看历史</h1>
          <span className="rounded-md bg-white/8 px-2 py-0.5 text-xs text-zinc-400 tabular-nums">
            {items.length}
          </span>
        </div>

        {items.length > 0 && (
          <button
            type="button"
            onClick={() => void handleClear()}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs transition-colors ${
              confirmClear
                ? 'border-rose-400/50 bg-rose-500/20 font-medium text-rose-200'
                : 'border-white/10 bg-[#12141a] text-zinc-300 hover:border-rose-400/40 hover:text-rose-200'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            {confirmClear ? '再次点击确认清空' : '清空历史'}
          </button>
        )}
      </div>

      {isLoading ? (
        <div className="flex min-h-[240px] items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-white/8 bg-[#12141a] p-10 text-center text-sm text-zinc-400 sm:p-14">
          暂无观看记录，播放影片后会自动同步到这里
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-3.5 lg:grid-cols-3">
          {items.map(item => {
            const isFinished =
              item.duration > 0 &&
              (item.progress <= 0 || item.progress >= item.duration * 0.95);
            const pct = isFinished
              ? 100
              : item.duration > 0
                ? Math.min(100, Math.round((item.progress / item.duration) * 100))
                : 0;
            const img = proxyImageUrl(item.vodPic);
            const detailUrl =
              item.tmdbType && item.tmdbId
                ? `/tmdb/${item.tmdbType}/${item.tmdbId}${
                    item.tmdbType === 'tv' && item.tmdbSeason
                      ? `?season=${item.tmdbSeason}`
                      : ''
                  }`
                : `/detail/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}`;
            const playParams = new URLSearchParams({
              source: String(item.sourceIndex),
              ep: String(item.episodeIndex),
            });
            if (item.playFlag) playParams.set('flag', item.playFlag);
            if (item.tmdbType && item.tmdbId) {
              playParams.set('tmdbType', item.tmdbType);
              playParams.set('tmdbId', String(item.tmdbId));
              if (item.tmdbSeason) playParams.set('season', String(item.tmdbSeason));
            }
            const playUrl = `/play/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}?${playParams.toString()}`;

            return (
              <div
                key={item.id}
                className="group/card relative flex gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-3 transition-colors duration-200 hover:border-white/20 hover:bg-[#171a22] has-[.play-poster:hover]:border-amber-400/50 has-[.play-poster:hover]:bg-[#14161e] has-[.play-poster:focus-visible]:border-amber-400/50"
              >
                <Link
                  to={playUrl}
                  title="直接续播"
                  aria-label={`直接播放 ${item.vodName}`}
                  onPointerEnter={e =>
                    scheduleHoverIntent(e.currentTarget, () =>
                      prefetchPlayFromHistory(queryClient, item),
                    )
                  }
                  onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                  onPointerDown={() => prefetchPlayFromHistory(queryClient, item)}
                  className="play-poster group/play relative z-10 h-24 w-16 shrink-0 overflow-hidden rounded-xl bg-[#16181f] ring-1 ring-white/10 transition-all duration-200 hover:ring-2 hover:ring-amber-400/90 hover:shadow-[0_0_18px_-4px_rgba(251,191,36,0.55)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 active:scale-95 sm:h-28 sm:w-20"
                >
                  {img && (
                    <img
                      src={img}
                      alt={item.vodName}
                      className="h-full w-full object-cover transition-transform duration-300 group-hover/play:scale-105"
                    />
                  )}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-80 transition-all duration-200 sm:opacity-0 sm:group-hover/card:opacity-100 group-hover/play:opacity-100 group-hover/play:bg-gradient-to-t group-hover/play:from-amber-500/35 group-hover/play:via-black/35 group-hover/play:to-black/15 group-focus-visible/play:opacity-100">
                    <span className="flex h-8 w-8 items-center justify-center rounded-full border border-white/25 bg-black/55 text-white backdrop-blur-[2px] transition-all duration-200 group-hover/play:scale-110 group-hover/play:border-amber-300 group-hover/play:bg-amber-400 group-hover/play:text-zinc-950 group-hover/play:shadow-md group-hover/play:shadow-amber-500/40 group-active/play:bg-amber-300">
                      <Play className="h-3.5 w-3.5 translate-x-[0.5px] fill-current" />
                    </span>
                  </div>
                </Link>

                <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        to={detailUrl}
                        title="查看详情"
                        onPointerEnter={e =>
                          scheduleHoverIntent(e.currentTarget, () => {
                            if (item.tmdbType && item.tmdbId) {
                              prefetchTmdbDetail(
                                queryClient,
                                item.tmdbType,
                                item.tmdbId,
                                item.tmdbSeason ?? 1,
                              );
                            } else {
                              prefetchSpiderDetail(queryClient, item.siteKey, item.vodId);
                            }
                          })
                        }
                        onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                        onPointerDown={() => {
                          if (item.tmdbType && item.tmdbId) {
                            prefetchTmdbDetail(
                              queryClient,
                              item.tmdbType,
                              item.tmdbId,
                              item.tmdbSeason ?? 1,
                            );
                          } else {
                            prefetchSpiderDetail(queryClient, item.siteKey, item.vodId);
                          }
                        }}
                        className="min-w-0 flex-1 text-left text-sm font-medium text-white transition-colors after:absolute after:inset-0 after:z-0 after:rounded-2xl group-hover/card:text-amber-300 group-has-[.play-poster:hover]/card:text-white group-has-[.delete-btn:hover]/card:text-white focus-visible:outline-none focus-visible:text-amber-300 focus-visible:after:ring-2 focus-visible:after:ring-amber-400/70"
                      >
                        <span className="block truncate">{item.vodName}</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item.id)}
                        className="delete-btn relative z-10 inline-flex h-8 w-8 shrink-0 -mr-1 -mt-1 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-rose-500/15 hover:text-rose-300"
                        title="删除记录"
                        aria-label="删除记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-zinc-400">
                      {[
                        item.tmdbType === 'tv' && item.tmdbSeason ? `第 ${item.tmdbSeason} 季` : null,
                        item.episodeTitle || item.episodeName || `第 ${item.episodeIndex + 1} 集`,
                        item.siteName || item.siteKey,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  </div>

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-[11px] text-zinc-500 tabular-nums">
                      <span>
                        {isFinished
                          ? '已看完'
                          : item.progress > 0
                            ? `已看 ${formatDuration(item.progress)}`
                            : '刚开始'}
                        {item.duration > 0 ? ` / ${formatDuration(item.duration)}` : ''}
                      </span>
                      {pct > 0 && <span className="text-amber-300">{pct}%</span>}
                    </div>
                    <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
                      <div className="h-full rounded-full bg-amber-400" style={{ width: `${pct}%` }} />
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
