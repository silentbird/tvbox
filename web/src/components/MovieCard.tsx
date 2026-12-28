import { useCallback, useState, type PointerEventHandler } from 'react';
import { Film, Play } from 'lucide-react';
import { proxyImageUrl } from '../lib/api';
import { WATCH_STATUS_META } from '../lib/watchStatus';
import type { WatchStatus } from '../lib/types';

interface MovieCardProps {
  title: string;
  pic?: string;
  remarks?: string;
  badge?: string;
  watchStatus?: WatchStatus | null;
  subtitle?: string;
  priority?: boolean;
  posterKey: string;
  onClick: (poster: HTMLElement | null) => void;
  onPointerEnter?: PointerEventHandler<HTMLButtonElement>;
  onPointerLeave?: PointerEventHandler<HTMLButtonElement>;
  onPointerDown?: PointerEventHandler<HTMLButtonElement>;
}

const POSTER_GRADIENTS = [
  'from-slate-800 via-zinc-900 to-zinc-950',
  'from-amber-950/60 via-zinc-900 to-zinc-950',
  'from-sky-950/60 via-zinc-900 to-zinc-950',
  'from-emerald-950/55 via-zinc-900 to-zinc-950',
  'from-indigo-950/60 via-zinc-900 to-zinc-950',
  'from-rose-950/55 via-zinc-900 to-zinc-950',
];

function posterGradientForTitle(title: string): string {
  let h = 0;
  for (let i = 0; i < title.length; i += 1) {
    h = (h * 31 + title.charCodeAt(i)) | 0;
  }
  return POSTER_GRADIENTS[Math.abs(h) % POSTER_GRADIENTS.length];
}

export function MovieCard({
  title,
  pic,
  remarks,
  badge,
  watchStatus,
  subtitle,
  priority = false,
  posterKey,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
}: MovieCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const src = proxyImageUrl(pic);

  // 浏览器缓存已命中的图片在挂载瞬间即 complete，跳过 opacity-0 淡入闪烁
  const imgRef = useCallback((el: HTMLImageElement | null) => {
    if (el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, []);

  return (
    <button
      type="button"
      onClick={event => onClick(event.currentTarget.querySelector('[data-poster-key]'))}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
      onPointerDown={onPointerDown}
      className="cb-card group relative flex flex-col text-left focus:outline-none"
    >
      <div
        data-poster-key={posterKey}
        className={`cb-card-frame relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-gradient-to-br ${posterGradientForTitle(title)} ring-1 ring-white/8 group-hover:ring-amber-400/55 ${
          src && !imgFailed && !imgLoaded ? 'cb-sweep' : ''
        }`}
      >
        {src && !imgFailed ? (
          <img
            ref={imgRef}
            src={src}
            alt={title}
            loading={priority ? 'eager' : 'lazy'}
            decoding="async"
            fetchPriority={priority ? 'high' : 'auto'}
            referrerPolicy="no-referrer"
            onLoad={() => setImgLoaded(true)}
            onError={() => setImgFailed(true)}
            className={`h-full w-full object-cover transition-opacity duration-200 ${
              imgLoaded ? 'opacity-100' : 'opacity-0'
            }`}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-500">
            <Film className="h-8 w-8" strokeWidth={1.5} />
            <span className="max-w-[80%] truncate text-xs text-zinc-300">{title}</span>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />

        <span
          aria-hidden="true"
          className="cb-play-pop pointer-events-none absolute bottom-9 right-2.5 z-20 hidden h-8 w-8 items-center justify-center rounded-full bg-amber-400 text-zinc-950 shadow-lg shadow-black/60 sm:inline-flex"
        >
          <Play className="ml-0.5 h-3.5 w-3.5 fill-current" />
        </span>

        {badge && (
          <span className="absolute left-2 top-2 z-10 max-w-[70%] truncate rounded bg-black/75 px-1.5 py-0.5 text-[11px] font-medium text-amber-300 backdrop-blur-sm">
            {badge}
          </span>
        )}

        {watchStatus && (
          <span
            className={`absolute right-2 top-2 z-10 rounded px-1.5 py-0.5 text-[11px] font-medium backdrop-blur-sm ${WATCH_STATUS_META[watchStatus].badgeClass}`}
          >
            {WATCH_STATUS_META[watchStatus].shortLabel}
          </span>
        )}

        {remarks && (
          <span className="absolute bottom-2 right-2 z-10 max-w-[85%] truncate rounded bg-black/70 px-1.5 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-sm">
            {remarks}
          </span>
        )}
      </div>

      <h3 className="mt-2 line-clamp-1 text-sm font-medium text-zinc-100 transition-colors group-hover:text-amber-300">
        {title}
      </h3>
      {subtitle && <p className="mt-0.5 line-clamp-1 text-xs text-zinc-500">{subtitle}</p>}
    </button>
  );
}
