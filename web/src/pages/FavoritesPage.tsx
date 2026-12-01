import { useNavigate } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Heart, Loader2, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useDocumentTitle } from '../lib/useDocumentTitle';
import { MovieCard } from '../components/MovieCard';

export function FavoritesPage() {
  useDocumentTitle('我的收藏');
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  const { data, isLoading } = useQuery({
    queryKey: ['favorites'],
    queryFn: api.getFavorites,
  });

  const items = data?.items ?? [];

  const handleRemove = async (id: string) => {
    await api.deleteFavorite(id);
    await queryClient.invalidateQueries({ queryKey: ['favorites'] });
  };

  return (
    <div className="mx-auto max-w-[1440px] px-4 pb-16 pt-6 sm:px-6">
      <div className="mb-6 flex items-center gap-2.5">
        <Heart className="h-5 w-5 text-rose-400" />
        <h1 className="text-xl font-semibold text-white">我的收藏</h1>
        <span className="rounded-full bg-white/8 px-2.5 py-0.5 text-xs text-zinc-400">
          {items.length}
        </span>
      </div>

      {isLoading ? (
        <div className="flex min-h-[260px] items-center justify-center">
          <Loader2 className="h-6 w-6 animate-spin text-amber-400" />
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-white/8 bg-white/[0.02] p-14 text-center text-sm text-zinc-400">
          还没有收藏影片，在影片详情页点击“收藏”即可保存到这里。
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {items.map(item => {
            const targetUrl =
              item.tmdbType && item.tmdbId
                ? `/tmdb/${item.tmdbType}/${item.tmdbId}${
                    item.tmdbType === 'tv' && item.tmdbSeason ? `?season=${item.tmdbSeason}` : ''
                  }`
                : `/detail/${encodeURIComponent(item.siteKey)}/${encodeURIComponent(item.vodId)}`;
            return (
              <div key={item.id} className="relative">
                <MovieCard
                  title={item.vodName}
                  pic={item.vodPic}
                  remarks={item.vodRemarks}
                  badge={item.tmdbId ? 'TMDB' : item.siteName || item.siteKey}
                  subtitle={item.tmdbId ? `上次源 · ${item.siteName || item.siteKey}` : undefined}
                  onClick={() => navigate(targetUrl)}
                />
                <button
                  type="button"
                  onClick={() => void handleRemove(item.id)}
                  title="取消收藏"
                  className="absolute right-2 top-2 rounded-lg bg-black/70 p-1.5 text-zinc-300 backdrop-blur-md transition hover:bg-rose-500/80 hover:text-white"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
