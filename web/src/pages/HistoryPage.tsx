import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Clock, Loader2, Play, Trash2 } from 'lucide-react';
import { api, proxyImageUrl } from '../lib/api';
import { formatDuration } from '../lib/player';
import { useDocumentTitle } from '../lib/useDocumentTitle';

export function HistoryPage() {
  useDocumentTitle('观看历史');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['history'],
    queryFn: api.getHistory,
  });

  const items = data?.items ?? [];

  const handleDelete = async (id: string) => {
    await api.deleteHistory(id);
    await queryClient.invalidateQueries({ queryKey: ['history'] });
  };

  const handleClear = async () => {
    if (!window.confirm('确认清空全部观看历史吗？')) return;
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
            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-white/10 bg-[#12141a] px-3 text-xs text-zinc-300 transition-colors hover:border-rose-400/40 hover:text-rose-200"
          >
            <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
            清空历史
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
            return (
              <div
                key={item.id}
                className="group flex gap-3 rounded-2xl border border-white/8 bg-[#12141a] p-3 transition-colors hover:border-amber-400/35"
              >
                <button
                  type="button"
                  onClick={() => {
                    const q = new URLSearchParams({
                      source: String(item.sourceIndex),
                      ep: String(item.episodeIndex),
                    });
                    if (item.tmdbType && item.tmdbId) {
                      q.set('tmdbType', item.tmdbType);
                      q.set('tmdbId', String(item.tmdbId));
                      if (item.tmdbSeason) q.set('season', String(item.tmdbSeason));
                    }
                    navigate(
                      `/play/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}?${q.toString()}`,
                    );
                  }}
                  className="relative h-24 w-16 shrink-0 overflow-hidden rounded-xl bg-[#16181f] sm:h-28 sm:w-20"
                >
                  {img && <img src={img} alt={item.vodName} className="h-full w-full object-cover" />}
                  <div className="absolute inset-0 flex items-center justify-center bg-black/35 opacity-0 transition-opacity group-hover:opacity-100">
                    <Play className="h-5 w-5 fill-white text-white" />
                  </div>
                </button>

                <div className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          navigate(
                            item.tmdbType && item.tmdbId
                              ? `/tmdb/${item.tmdbType}/${item.tmdbId}${
                                  item.tmdbType === 'tv' && item.tmdbSeason
                                    ? `?season=${item.tmdbSeason}`
                                    : ''
                                }`
                              : `/detail/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}`,
                          )
                        }
                        className="truncate text-left text-sm font-medium text-white hover:text-amber-300"
                      >
                        {item.vodName}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(item.id)}
                        className="inline-flex h-8 w-8 shrink-0 -mr-1 -mt-1 items-center justify-center rounded-lg text-zinc-500 transition-colors hover:bg-white/10 hover:text-rose-300"
                        title="删除记录"
                        aria-label="删除记录"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-zinc-400">
                      {[
                        item.tmdbType === 'tv' && item.tmdbSeason ? `第 ${item.tmdbSeason} 季` : null,
                        item.episodeName || `第 ${item.episodeIndex + 1} 集`,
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
