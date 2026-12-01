import { useState } from 'react';
import { Film } from 'lucide-react';
import { proxyImageUrl } from '../lib/api';

interface MovieCardProps {
  title: string;
  pic?: string;
  remarks?: string;
  badge?: string;
  subtitle?: string;
  onClick: () => void;
}

export function MovieCard({ title, pic, remarks, badge, subtitle, onClick }: MovieCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const src = proxyImageUrl(pic);

  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex flex-col text-left focus:outline-none"
    >
      <div className="relative aspect-[2/3] w-full overflow-hidden rounded-xl bg-zinc-900 ring-1 ring-white/8 transition-all duration-200 group-hover:-translate-y-0.5 group-hover:ring-amber-400/40 group-hover:shadow-xl group-hover:shadow-black/50">
        {src && !imgFailed ? (
          <img
            src={src}
            alt={title}
            loading="lazy"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-zinc-900 text-zinc-600">
            <Film className="h-8 w-8" />
            <span className="max-w-[80%] truncate text-xs">{title}</span>
          </div>
        )}

        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-20 bg-gradient-to-t from-black/85 via-black/30 to-transparent" />

        {badge && (
          <span className="absolute left-2 top-2 max-w-[80%] truncate rounded-md bg-black/70 px-2 py-0.5 text-[11px] font-medium text-amber-300 backdrop-blur-md">
            {badge}
          </span>
        )}

        {remarks && (
          <span className="absolute bottom-2 right-2 max-w-[85%] truncate rounded-md bg-black/65 px-2 py-0.5 text-[11px] font-medium text-zinc-200 backdrop-blur-md">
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
