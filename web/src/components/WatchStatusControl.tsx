import { useEffect, useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  Loader2,
  MessageSquare,
  PlayCircle,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { WATCH_STATUS_META } from '../lib/watchStatus';
import { useBodyScrollLock, useEscapeKey } from '../lib/mobile';
import type { FavoriteItem, WatchStatus } from '../lib/types';

interface WatchStatusControlProps {
  favorite: FavoriteItem | null;
  busy?: boolean;
  onSelectStatus: (status: WatchStatus) => Promise<void> | void;
  onSaveMeta?: (patch: { personalRating: number | null; note: string | null }) => Promise<void> | void;
  onRemove: () => Promise<void> | void;
}

const STATUS_BUTTONS: Array<{
  value: WatchStatus;
  label: string;
  Icon: typeof Bookmark;
}> = [
  { value: 'want', label: '想看', Icon: Bookmark },
  { value: 'watching', label: '正在追', Icon: PlayCircle },
  { value: 'watched', label: '已看', Icon: CheckCircle2 },
];

export function WatchStatusControl({
  favorite,
  busy = false,
  onSelectStatus,
  onSaveMeta,
  onRemove,
}: WatchStatusControlProps) {
  const [editorOpen, setEditorOpen] = useState(false);
  const [ratingDraft, setRatingDraft] = useState<number>(favorite?.personalRating ?? 0);
  const [noteDraft, setNoteDraft] = useState<string>(favorite?.note ?? '');
  const [savingMeta, setSavingMeta] = useState(false);

  const isMobileSheetOpen =
    editorOpen && typeof window !== 'undefined' && window.innerWidth < 640;
  useBodyScrollLock(isMobileSheetOpen);
  useEscapeKey(editorOpen, () => setEditorOpen(false));

  useEffect(() => {
    setRatingDraft(favorite?.personalRating ?? 0);
    setNoteDraft(favorite?.note ?? '');
    if (!favorite) setEditorOpen(false);
  }, [favorite]);

  const handleClickStatus = (status: WatchStatus) => {
    if (busy) return;
    if (favorite?.status === status) {
      void onRemove();
      return;
    }
    void onSelectStatus(status);
  };

  const handleSubmitMeta = async () => {
    if (!onSaveMeta) return;
    setSavingMeta(true);
    try {
      await onSaveMeta({
        personalRating: ratingDraft > 0 ? ratingDraft : null,
        note: noteDraft.trim() ? noteDraft.trim() : null,
      });
      setEditorOpen(false);
    } finally {
      setSavingMeta(false);
    }
  };

  return (
    <div className="pv-status relative flex w-full flex-wrap items-center gap-2 sm:w-auto">
      <div className="inline-flex flex-1 items-center rounded-xl border border-white/10 bg-[#12141a] p-1 sm:flex-none">
        {STATUS_BUTTONS.map(({ value, label, Icon }) => {
          const active = favorite?.status === value;
          return (
            <button
              key={value}
              type="button"
              disabled={busy}
              aria-pressed={active}
              onClick={() => handleClickStatus(value)}
              title={active ? `点击取消「${label}」` : `标记为「${label}」`}
              className={`inline-flex h-9 flex-1 items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium transition-colors disabled:opacity-50 sm:h-8 sm:flex-none sm:px-3 ${
                active
                  ? WATCH_STATUS_META[value].pillActiveClass
                  : 'border-transparent text-zinc-300 hover:bg-white/8 hover:text-white'
              }`}
            >
              {busy && active ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
              )}
              {label}
            </button>
          );
        })}
      </div>

      {favorite && onSaveMeta && (
        <button
          type="button"
          onClick={() => setEditorOpen(v => !v)}
          className={`inline-flex h-10 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors sm:h-9 ${
            favorite.personalRating || favorite.note
              ? 'border-amber-400/35 bg-amber-400/12 text-amber-200 hover:bg-amber-400/20'
              : 'border-white/10 bg-[#12141a] text-zinc-300 hover:bg-white/10 hover:text-white'
          }`}
        >
          {favorite.personalRating ? (
            <>
              <Star className="h-3.5 w-3.5 fill-amber-400 text-amber-400" />
              <span className="tabular-nums">{favorite.personalRating} 分</span>
            </>
          ) : (
            <>
              <MessageSquare className="h-3.5 w-3.5" strokeWidth={1.75} />
              <span>评分 / 短评</span>
            </>
          )}
          {favorite.note && (
            <span className="max-w-[96px] truncate text-[11px] opacity-80">· {favorite.note}</span>
          )}
        </button>
      )}

      {editorOpen && favorite && onSaveMeta && (
        <>
          <div
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-xs sm:hidden"
            onClick={() => setEditorOpen(false)}
          />
          <div
            role="dialog"
            aria-modal="true"
            className="safe-bottom-sheet fixed inset-x-0 bottom-0 z-50 max-h-[86dvh] overflow-y-auto overscroll-contain rounded-t-2xl border-t border-white/12 bg-[#141720] p-5 sm:absolute sm:inset-auto sm:left-0 sm:top-full sm:z-30 sm:mt-2 sm:max-h-none sm:w-80 sm:overflow-visible sm:rounded-2xl sm:border sm:p-4 sm:shadow-2xl sm:shadow-black/70"
          >
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-white/15 sm:hidden" />
            <div className="mb-3 flex items-center justify-between">
              <span className="text-sm font-medium text-white sm:text-xs">我的评分与短评</span>
              <button
                type="button"
                aria-label="关闭"
                onClick={() => setEditorOpen(false)}
                className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-zinc-400 hover:bg-white/10 hover:text-white sm:h-8 sm:w-8"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mb-4">
              <div className="mb-2 flex items-center justify-between text-xs text-zinc-400">
                <span>个人评分（1~10 分）</span>
                {ratingDraft > 0 && (
                  <button
                    type="button"
                    onClick={() => setRatingDraft(0)}
                    className="inline-flex h-8 items-center rounded-md px-2 text-zinc-400 hover:bg-white/8 hover:text-zinc-200"
                  >
                    清除评分
                  </button>
                )}
              </div>
              <div className="grid grid-cols-5 gap-1.5 sm:grid-cols-10 sm:gap-1">
                {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(n => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setRatingDraft(ratingDraft === n ? 0 : n)}
                    className={`h-10 rounded-lg text-xs font-medium tabular-nums transition-colors sm:h-7 sm:rounded-md ${
                      ratingDraft === n
                        ? 'bg-amber-400 text-zinc-950'
                        : n <= ratingDraft
                          ? 'bg-amber-400/20 text-amber-200'
                          : 'bg-white/[0.05] text-zinc-400 hover:bg-white/12 hover:text-white'
                    }`}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            <div className="mb-4">
              <label className="mb-1.5 block text-xs text-zinc-400">短评（可选）</label>
              <textarea
                rows={2}
                maxLength={300}
                value={noteDraft}
                onChange={e => setNoteDraft(e.target.value)}
                placeholder="记一句观影感受"
                className="w-full resize-none rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-zinc-100 placeholder:text-zinc-500 focus:border-amber-400/50 focus:outline-none sm:text-xs"
              />
            </div>

            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setEditorOpen(false);
                  void onRemove();
                }}
                className="inline-flex h-9 items-center gap-1 rounded-lg px-2.5 text-xs text-rose-300 hover:bg-rose-500/15"
              >
                <Trash2 className="h-3.5 w-3.5" />
                移出片单
              </button>
              <button
                type="button"
                disabled={savingMeta}
                onClick={() => void handleSubmitMeta()}
                className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-amber-400 px-4 text-xs font-medium text-zinc-950 hover:bg-amber-300 disabled:opacity-50"
              >
                {savingMeta && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                保存
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
