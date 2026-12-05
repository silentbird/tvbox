import { useEffect, useState, type FormEvent } from 'react';
import { Film, Loader2, Search, X } from 'lucide-react';
import { api, tmdbImageUrl } from '../lib/api';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import type { TMDBSearchItem } from '../lib/types';

interface TMDBMatchModalProps {
  open: boolean;
  initialQuery: string;
  onClose: () => void;
  onSelect: (item: TMDBSearchItem | null) => Promise<void> | void;
}

export function TMDBMatchModal({ open, initialQuery, onClose, onSelect }: TMDBMatchModalProps) {
  const [query, setQuery] = useState(initialQuery);
  const [items, setItems] = useState<TMDBSearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useBodyScrollLock(open);
  useEscapeKey(open, onClose);

  const runSearch = async (keyword: string) => {
    const trimmed = keyword.trim();
    if (!trimmed) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.searchTmdb(trimmed);
      setItems(res.items);
      if (res.parsedQuery && keyword === initialQuery) {
        setQuery(res.parsedQuery);
      }
    } catch (err) {
      setItems([]);
      setError(err instanceof Error ? err.message : '搜索 TMDB 失败');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setQuery(initialQuery);
    void runSearch(initialQuery);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialQuery]);

  if (!open) return null;

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void runSearch(query);
  };

  const handlePick = async (item: TMDBSearchItem | null) => {
    setSubmitting(true);
    try {
      await onSelect(item);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="safe-bottom flex max-h-[86dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()}
      >
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-white/15 sm:hidden" />
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
          <div>
            <h2 className="text-base font-medium text-white">重新匹配 TMDB 资料</h2>
            <p className="mt-0.5 text-xs text-zinc-400">搜索并选择正确的影片，后续进入详情页将自动记住</p>
          </div>
          <button
            type="button"
            aria-label="关闭"
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex gap-2 border-b border-white/8 p-4">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-500" />
            <input
              type="search"
              enterKeyHint="search"
              value={query}
              onChange={e => setQuery(e.target.value)}
              placeholder="输入片名或英文原名搜索 TMDB..."
              className="h-10 w-full rounded-xl border border-white/10 bg-black/30 pl-9 pr-3 text-base text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none sm:text-sm"
            />
          </div>
          <button
            type="submit"
            disabled={loading || !query.trim()}
            className="h-10 shrink-0 rounded-xl bg-amber-400 px-4 text-xs font-semibold text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
          >
            搜索
          </button>
        </form>

        <div className="flex-1 overflow-y-auto overscroll-contain p-3">
          {loading ? (
            <div className="flex min-h-[200px] items-center justify-center gap-2 text-xs text-zinc-400">
              <Loader2 className="h-5 w-5 animate-spin text-amber-400" />
              正在查询 TMDB...
            </div>
          ) : error ? (
            <div className="p-6 text-center text-xs text-rose-300">{error}</div>
          ) : items.length === 0 ? (
            <div className="p-8 text-center text-xs text-zinc-500">没有找到匹配的 TMDB 条目，试试换个关键词</div>
          ) : (
            <div className="space-y-2">
              {items.map(item => {
                const poster = tmdbImageUrl(item.imageBase, item.posterPath, 'w154');
                return (
                  <button
                    key={`${item.mediaType}_${item.tmdbID}`}
                    type="button"
                    disabled={submitting}
                    onClick={() => void handlePick(item)}
                    className="flex w-full items-start gap-3 rounded-xl border border-white/6 bg-white/[0.03] p-2.5 text-left transition hover:border-amber-400/40 hover:bg-white/[0.07]"
                  >
                    <div className="h-20 w-14 shrink-0 overflow-hidden rounded-lg bg-zinc-900">
                      {poster ? (
                        <img src={poster} alt={item.title} className="h-full w-full object-cover" />
                      ) : (
                        <div className="flex h-full w-full items-center justify-center text-zinc-600">
                          <Film className="h-5 w-5" />
                        </div>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-medium text-white">{item.title}</span>
                        <span className="shrink-0 rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-zinc-300">
                          {item.mediaType === 'tv' ? '剧集' : '电影'}
                        </span>
                        {item.year && <span className="shrink-0 text-xs text-zinc-400">{item.year}</span>}
                      </div>
                      {item.originalTitle && item.originalTitle !== item.title && (
                        <p className="mt-0.5 truncate text-xs text-zinc-500">{item.originalTitle}</p>
                      )}
                      {item.overview && (
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-400">
                          {item.overview}
                        </p>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/8 bg-[#12141a] px-4 py-3">
          <button
            type="button"
            disabled={submitting}
            onClick={() => void handlePick(null)}
            className="inline-flex h-9 items-center rounded-lg px-2 text-xs text-rose-300 hover:bg-rose-500/10 hover:text-rose-200 disabled:opacity-50"
          >
            不使用 TMDB 资料（恢复原始信息）
          </button>
          <button
            type="button"
            onClick={onClose}
            className="h-9 rounded-lg border border-white/10 px-3.5 text-xs text-zinc-300 hover:bg-white/10"
          >
            取消
          </button>
        </div>
      </div>
    </div>
  );
}
