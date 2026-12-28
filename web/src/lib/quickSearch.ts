import { api } from './api';

export function quickSearchOptions(keyword: string) {
  return {
    queryKey: ['tmdb', 'quick', keyword],
    queryFn: ({ signal }: { signal: AbortSignal }) => api.searchTmdb(keyword, signal, true),
    staleTime: 60_000,
    gcTime: 2 * 60_000,
    retry: false,
  };
}
