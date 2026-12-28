import { memo, useState } from 'react';
import { Film } from 'lucide-react';
import { tmdbImageUrl } from '../lib/api';
import type { TMDBSearchItem } from '../lib/types';

export const TmdbPoster = memo(function TmdbPoster({ item, eager = false, wide = false }: {
  item: TMDBSearchItem;
  eager?: boolean;
  wide?: boolean;
}) {
  const [size, setSize] = useState<'w780' | 'w342' | 'w185' | null>(wide && item.backdropPath ? 'w780' : 'w342');
  const src = size && tmdbImageUrl(item.imageBase, size === 'w780' ? item.backdropPath : item.posterPath, size);
  if (!src) {
    return (
      <span className="flex h-full w-full flex-col items-center justify-center gap-2 bg-linear-to-br from-slate-800 to-zinc-950 p-2 text-zinc-400">
        <Film size={28} strokeWidth={1.5} />
        <span className="line-clamp-3 break-words text-center text-xs">{item.title}</span>
      </span>
    );
  }
  return (
    <img
      src={src}
      alt=""
      loading={eager ? 'eager' : 'lazy'}
      fetchPriority={eager ? 'high' : 'auto'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setSize(size === 'w780' ? 'w342' : size === 'w342' ? 'w185' : null)}
      className="h-full w-full object-cover"
    />
  );
});
