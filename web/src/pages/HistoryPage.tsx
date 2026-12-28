import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Loader2, Play, Search, Trash2 } from 'lucide-react';
import { navigateWithPosterTransition } from '../lib/viewTransition';
import { ResumeArtwork } from '../components/ResumeShelf';
import { api } from '../lib/api';
import {
  cancelHoverIntent,
  historyDetailUrl,
  historyPlayUrl,
  prefetchPlayFromHistory,
  prefetchSpiderDetail,
  prefetchTmdbDetail,
  scheduleHoverIntent,
} from '../lib/routePrefetch';
import { readSwrCache, wrapSwrQuery } from '../lib/swrCache';
import { isPreview } from '../lib/preview';
import { formatDuration, formatRelativeDate } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import type { WatchHistoryItem } from '../lib/types';

function RecentActivity({ items }: { items: WatchHistoryItem[] }) {
  // 历史按作品更新进度，只统计各条记录最后一次播放所在的本地日期。
  const today = new Date();
  const days = Array.from({ length: 7 }, (_, i) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 6 + i);
    return { date, count: 0 };
  });
  for (const item of items) {
    if (item.updatedAt < days[0].date.getTime()) continue;
    const date = new Date(item.updatedAt).toDateString();
    const day = days.find(d => d.date.toDateString() === date);
    if (day) day.count++;
  }
  const total = days.reduce((n, day) => n + day.count, 0);
  if (!total) return null;
  const peak = Math.max(...days.map(day => day.count));
  return (
    <section className="pv-activity" aria-label="近七天观看记录">
      <div>
        <h2>近 7 天</h2>
        <p><strong>{total}</strong> 条记录</p>
        <small>按最近播放日期</small>
      </div>
      <ol>
        {days.map(({ date, count }) => {
          const label = `${date.getMonth() + 1} 月 ${date.getDate()} 日，${count} 条记录`;
          return (
            <li key={date.getTime()} aria-label={label} title={label}>
              <div><i style={{ height: `${count / peak * 100}%` }} data-peak={count === peak || undefined} /></div>
              {'日一二三四五六'[date.getDay()]}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function HistoryPage() {
  useDocumentTitle('观看历史');
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirmClear, setConfirmClear] = useState(false);
  const [filter, setFilter] = useState('');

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
  const keyword = filter.trim().toLowerCase();
  const visibleItems = keyword
    ? items.filter(item => [item.vodName, item.episodeTitle, item.episodeName, item.siteName]
        .some(text => text?.toLowerCase().includes(keyword)))
    : items;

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
    <div className="pv-library mx-auto max-w-[1280px] px-4 pb-10 pt-4 sm:px-6 sm:pb-16 sm:pt-6">
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 sm:mb-6">
        <div className="flex items-center gap-2.5">
          <h1 className="text-lg font-semibold text-white sm:text-xl">观看历史</h1>
          {items.length > 0 && <span className="tabular-nums">{items.length}</span>}
        </div>

        {isPreview && items.length > 0 && (
          <div className="relative order-last w-full sm:order-none sm:ml-auto sm:w-64">
            <Search size={16} className="pointer-events-none absolute left-3 top-3 text-zinc-400" />
            <input
              type="search"
              aria-label="筛选观看历史"
              placeholder="筛片名、集名或站点"
              value={filter}
              onChange={e => { setFilter(e.target.value); setConfirmClear(false); }}
              className="h-10 w-full rounded-xl border border-white/10 bg-white/5 pr-3 pl-9 text-sm focus:border-amber-300/60 focus:outline-none"
            />
          </div>
        )}
        {items.length > 0 && !keyword && (
          <button
            type="button"
            onClick={() => void handleClear()}
            className={`inline-flex h-9 items-center gap-1.5 rounded-lg border px-3 text-xs transition-colors ${
              confirmClear
                ? 'border-rose-400/50 bg-rose-500/20 font-medium text-rose-200'
                : 'border-transparent bg-white/8 text-white/80 hover:bg-rose-500/15 hover:text-rose-200'
            }`}
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            {confirmClear ? '再次点击确认清空' : '清空历史'}
          </button>
        )}
      </div>

      {!keyword && items.length > 0 && <RecentActivity items={items} />}
      {isLoading ? (
        <div className="flex min-h-[240px] items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
        </div>
      ) : items.length === 0 ? (
        <div className="pv-library-empty">
          <Clock size={34} strokeWidth={1.6} />
          播放影片后，可以在这里继续观看
        </div>
      ) : visibleItems.length === 0 ? (
        <div className="py-14 text-center text-sm text-zinc-400">
          没有匹配的观看记录
          <button type="button" onClick={() => setFilter('')} className="ml-3 text-amber-300">清除筛选</button>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">
          {visibleItems.map(item => {
            const isFinished =
              item.duration > 0 &&
              (item.progress <= 0 || item.progress >= item.duration * 0.95);
            const pct = isFinished
              ? 100
              : item.duration > 0
                ? Math.min(100, Math.round((item.progress / item.duration) * 100))
                : 0;
            const episode = item.tmdbType === 'movie' ? null : [
              item.tmdbSeason ? `第${item.tmdbSeason}季` : null,
              item.episodeTitle || item.episodeName || `第${item.episodeIndex + 1}集`,
            ].filter(Boolean).join(' · ');
            const detailUrl = historyDetailUrl(item);
            return (
              <div
                key={item.id}
                className="pv-library-item relative flex items-center gap-3 p-2.5 transition-colors"
              >
                <Link
                  data-poster-key={item.id}
                  to={historyPlayUrl(item)}
                  state={{ resumeHistory: item }}
                  title="直接续播"
                  aria-label={`直接播放 ${item.vodName}`}
                  onPointerEnter={e =>
                    scheduleHoverIntent(e.currentTarget, () =>
                      prefetchPlayFromHistory(queryClient, item),
                    )
                  }
                  onPointerLeave={e => cancelHoverIntent(e.currentTarget)}
                  onPointerDown={() => prefetchPlayFromHistory(queryClient, item)}
                  className="play-poster pv-resume-art z-10 shrink-0"
                >
                  <ResumeArtwork item={item} />
                  <span className="pv-resume-progress">
                    <Play size={11} fill="currentColor" />
                    {item.duration > 0 && (
                      <>
                        <span><i style={{ width: `${pct}%` }} /></span>
                        {pct}%
                      </>
                    )}
                  </span>
                </Link>

                <div className="flex min-w-0 flex-1 flex-col justify-between gap-1 self-stretch py-0.5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <Link
                        to={detailUrl}
                        title="查看详情"
                        onClick={event => {
                          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                          event.preventDefault();
                          const previewItem = { vod_id: item.vodId, vod_name: item.vodName, vod_pic: item.vodPic };
                          navigateWithPosterTransition(navigate, detailUrl, { state: { previewItem } },
                            event.currentTarget.closest('.pv-library-item')!.querySelector('[data-poster-key]'));
                        }}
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
                        className="min-w-0 flex-1 text-left text-white after:absolute after:inset-0 after:rounded-2xl"
                      >
                        <span className="block truncate">{item.vodName}</span>
                      </Link>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item.id)}
                        className="delete-btn relative z-10 inline-flex -mr-2 -mt-2 -mb-2 size-10 shrink-0 items-center justify-center hover:bg-rose-500/15 hover:text-rose-200"
                        title="删除记录"
                        aria-label="删除记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="truncate text-xs text-white/60">
                      {formatRelativeDate(item.updatedAt)} · {item.siteName || item.siteKey}
                    </p>
                  </div>
                  <div className="text-xs leading-relaxed text-white/75">
                    {episode && <p className="truncate">{episode}</p>}
                    <p className="tabular-nums">
                      {isFinished ? '已看完' : item.progress > 0 ? formatDuration(item.progress) : '刚开始'}
                      {item.duration > 0 && ` / ${formatDuration(item.duration)}`}
                    </p>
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
