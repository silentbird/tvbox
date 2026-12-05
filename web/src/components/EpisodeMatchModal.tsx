import { useState } from 'react';
import { Check, Film, Search, X } from 'lucide-react';
import { tmdbImageUrl } from '../lib/api';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import type { TMDBEpisode, VodMetadata } from '../lib/types';

interface EpisodeMatchModalProps {
  open: boolean;
  episodeName: string;
  metadata: VodMetadata;
  currentRef: string | null;
  isManual: boolean;
  onClose: () => void;
  onSelect: (ref: string | null) => Promise<void> | void;
}

export function EpisodeMatchModal({
  open,
  episodeName,
  metadata,
  currentRef,
  isManual,
  onClose,
  onSelect,
}: EpisodeMatchModalProps) {
  const [filter, setFilter] = useState('');
  const [saving, setSaving] = useState(false);
  useBodyScrollLock(open);
  useEscapeKey(open, onClose);

  if (!open) return null;

  const q = filter.trim().toLowerCase();
  const matchesFilter = (ep: TMDBEpisode, ref: string) => {
    if (!q) return true;
    const text = `${ref} ${ep.name || ''} ${ep.airDate || ''} ${ep.overview || ''}`.toLowerCase();
    return text.includes(q);
  };

  const regular = metadata.episodes.filter(ep => matchesFilter(ep, `E${ep.number}`));
  const specials = metadata.specials.filter(ep => matchesFilter(ep, `S0E${ep.number}`));

  const pick = async (ref: string | null) => {
    setSaving(true);
    try {
      await onSelect(ref);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const renderRow = (ep: TMDBEpisode, ref: string) => {
    const selected = currentRef?.toUpperCase() === ref.toUpperCase();
    const still = tmdbImageUrl(metadata.imageBase, ep.stillPath, 'w300');
    return (
      <button
        key={ref}
        type="button"
        disabled={saving}
        onClick={() => void pick(ref)}
        className={`flex w-full items-center gap-3 rounded-xl border p-2 text-left transition ${
          selected
            ? 'border-amber-400/60 bg-amber-400/12'
            : 'border-white/6 bg-white/[0.03] hover:border-white/15 hover:bg-white/[0.07]'
        }`}
      >
        <div className="aspect-video w-24 shrink-0 overflow-hidden rounded-lg bg-zinc-900">
          {still ? (
            <img src={still} alt={ep.name || ref} className="h-full w-full object-cover" />
          ) : (
            <div className="flex h-full w-full items-center justify-center text-zinc-600">
              <Film className="h-4 w-4" />
            </div>
          )}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] font-semibold text-amber-300">
              {ref}
            </span>
            {ep.airDate && <span className="text-[11px] text-zinc-500">{ep.airDate}</span>}
          </div>
          <p className="mt-1 truncate text-xs font-medium text-white">
            {ep.name || `第 ${ep.number} 集`}
          </p>
        </div>
        {selected && <Check className="h-4 w-4 shrink-0 text-amber-400" />}
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 p-0 backdrop-blur-sm sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        className="safe-bottom flex max-h-[86dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl border-t border-white/12 bg-[#12141a] sm:rounded-2xl sm:border"
        onClick={e => e.stopPropagation()}
      >
        <div className="mx-auto mt-2.5 h-1 w-10 shrink-0 rounded-full bg-white/15 sm:hidden" />
        <div className="flex items-center justify-between border-b border-white/8 px-4 py-3.5 sm:px-5 sm:py-4">
          <div className="min-w-0">
            <h2 className="text-base font-medium text-white">对应 TMDB 分集</h2>
            <p className="mt-0.5 truncate text-xs text-zinc-400" title={episodeName}>
              当前文件：{episodeName}
            </p>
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

        <div className="border-b border-white/8 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
            <input
              type="search"
              enterKeyHint="search"
              value={filter}
              onChange={e => setFilter(e.target.value)}
              placeholder="筛选集数、日期或标题..."
              className="h-10 w-full rounded-xl border border-white/10 bg-black/30 pl-8 pr-3 text-sm text-white placeholder:text-zinc-500 focus:border-amber-400/60 focus:outline-none sm:h-9 sm:text-xs"
            />
          </div>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto overscroll-contain p-3">
          {regular.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-[11px] font-medium text-zinc-400">
                正片 ({regular.length})
              </p>
              {regular.map(ep => renderRow(ep, `E${ep.number}`))}
            </div>
          )}

          {specials.length > 0 && (
            <div className="space-y-1.5">
              <p className="px-1 text-[11px] font-medium text-zinc-400">
                特别篇 / 加更 / 先导片 ({specials.length})
              </p>
              {specials.map(ep => renderRow(ep, `S0E${ep.number}`))}
            </div>
          )}

          {regular.length === 0 && specials.length === 0 && (
            <p className="py-8 text-center text-xs text-zinc-500">当前季暂无可对应的 TMDB 分集</p>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/8 bg-[#12141a] px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={saving}
              onClick={() => void pick('none')}
              className="inline-flex h-9 items-center rounded-lg px-2.5 text-xs text-rose-300 hover:bg-rose-500/10 hover:text-rose-200 disabled:opacity-50"
            >
              不对应任何分集
            </button>
            {isManual && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void pick(null)}
                className="inline-flex h-9 items-center rounded-lg px-2.5 text-xs text-amber-300 hover:bg-amber-400/10 hover:text-amber-200 disabled:opacity-50"
              >
                恢复自动匹配
              </button>
            )}
          </div>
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
