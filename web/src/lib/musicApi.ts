import { accountFetch } from './accountSession';
import { cachedFetch, clientCache, swrClientFetch } from './clientCache';
import type {
  MusicAiRadioResponse,
  MusicAiRadioStatus,
  MusicAlbumDetail,
  MusicAlternativeResult,
  MusicArtistDetail,
  MusicChartDetail,
  MusicChartSummary,
  MusicDailyRecommendResponse,
  MusicDiscoverPlaylistDetail,
  MusicDiscoverPlaylistsResponse,
  MusicHomeResponse,
  MusicImportPreview,
  MusicLyricsResult,
  MusicPlatform,
  MusicPlaylist,
  MusicQuality,
  MusicResolvedAudio,
  MusicRoamBatchResponse,
  MusicSearchResponse,
  MusicSearchType,
  MusicSimilarResponse,
  MusicSourceConfig,
  MusicSourceKind,
  MusicTrack,
} from './musicTypes';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await accountFetch(url, {
    credentials: 'same-origin',
    ...init,
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    // non-json
  }
  if (!res.ok) {
    const errMsg =
      (parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : null) || `请求失败 (${res.status})`;
    throw new Error(errMsg);
  }
  return parsed as T;
}

function invalidateMusicLibraryCache() {
  void clientCache.remove('music', 'home');
  void clientCache.remove('music', 'library');
}

export const musicApi = {
  getHome(): Promise<MusicHomeResponse> {
    return swrClientFetch('music', 'home', () => requestJson<MusicHomeResponse>('/api/music/home'), {
      ttlMs: 12 * 3600_000,
    });
  },

  getCharts(): Promise<{ charts: MusicChartSummary[] }> {
    return swrClientFetch(
      'music',
      'charts',
      () => requestJson<{ charts: MusicChartSummary[] }>('/api/music/charts'),
      { ttlMs: 12 * 3600_000 },
    );
  },

  getChartDetail(chartId: string): Promise<MusicChartDetail> {
    return swrClientFetch(
      'music',
      `chart:${chartId}`,
      () => requestJson<MusicChartDetail>(`/api/music/charts/${encodeURIComponent(chartId)}`),
      { ttlMs: 6 * 3600_000 },
    );
  },

  search(
    q: string,
    platform: MusicPlatform | 'all' = 'all',
    type: MusicSearchType = 'all',
    page = 1,
  ): Promise<MusicSearchResponse> {
    const params = new URLSearchParams({ q, platform, type, page: String(page) });
    return requestJson<MusicSearchResponse>(`/api/music/search?${params.toString()}`);
  },

  getArtistDetail(input: {
    platform?: MusicPlatform;
    id?: string;
    name?: string;
  }): Promise<MusicArtistDetail> {
    const params = new URLSearchParams();
    if (input.platform) params.set('platform', input.platform);
    if (input.id) params.set('id', input.id);
    if (input.name) params.set('name', input.name);
    return requestJson<MusicArtistDetail>(`/api/music/artist?${params.toString()}`);
  },

  getAlbumDetail(input: {
    platform?: MusicPlatform;
    id?: string;
    title?: string;
    artist?: string;
  }): Promise<MusicAlbumDetail> {
    const params = new URLSearchParams();
    if (input.platform) params.set('platform', input.platform);
    if (input.id) params.set('id', input.id);
    if (input.title) params.set('title', input.title);
    if (input.artist) params.set('artist', input.artist);
    return requestJson<MusicAlbumDetail>(`/api/music/album?${params.toString()}`);
  },

  resolveAudio(
    track: MusicTrack,
    opts?: { sourceId?: string; quality?: MusicQuality; bypassCache?: boolean; signal?: AbortSignal },
  ): Promise<MusicResolvedAudio> {
    const { signal, ...rest } = opts ?? {};
    return requestJson<MusicResolvedAudio>('/api/music/resolve', {
      method: 'POST',
      signal,
      body: JSON.stringify({ track, ...rest }),
    });
  },

  getAlternatives(
    track: MusicTrack,
    quality?: MusicQuality,
    refresh = false,
  ): Promise<{ items: MusicAlternativeResult[] }> {
    return requestJson<{ items: MusicAlternativeResult[] }>('/api/music/alternatives', {
      method: 'POST',
      body: JSON.stringify({ track, quality, refresh }),
    });
  },

  async streamAlternatives(
    track: MusicTrack,
    opts: {
      quality?: MusicQuality;
      refresh?: boolean;
      signal?: AbortSignal;
      onStart?: (info: { total: number }) => void;
      onItem?: (item: MusicAlternativeResult, completed: number, total: number) => void;
    } = {},
  ): Promise<MusicAlternativeResult[]> {
    const res = await accountFetch('/api/music/alternatives/stream', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify({
        track,
        quality: opts.quality,
        refresh: Boolean(opts.refresh),
      }),
      signal: opts.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw new Error(text || `探测请求失败 (${res.status})`);
    }
    if (!res.body) {
      const fallback = await musicApi.getAlternatives(track, opts.quality, opts.refresh);
      opts.onStart?.({ total: fallback.items.length });
      fallback.items.forEach((item, idx) => opts.onItem?.(item, idx + 1, fallback.items.length));
      return fallback.items;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const collected: MusicAlternativeResult[] = [];
    let finalItems: MusicAlternativeResult[] | null = null;

    const processBlock = (block: string) => {
      const dataLines = block
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim());
      if (dataLines.length === 0) return;
      const raw = dataLines.join('\n');
      if (!raw) return;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      if (parsed.type === 'start') {
        opts.onStart?.({ total: Number(parsed.total) || 0 });
      } else if (parsed.type === 'item' && parsed.item) {
        const item = parsed.item as MusicAlternativeResult;
        collected.push(item);
        opts.onItem?.(item, Number(parsed.completed) || collected.length, Number(parsed.total) || 0);
      } else if (parsed.type === 'done' && Array.isArray(parsed.items)) {
        finalItems = parsed.items as MusicAlternativeResult[];
      } else if (parsed.type === 'error') {
        throw new Error(typeof parsed.error === 'string' ? parsed.error : '音源探测失败');
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\r?\n\r?\n/);
        buffer = parts.pop() ?? '';
        for (const part of parts) processBlock(part);
      }
      buffer += decoder.decode();
      if (buffer.trim()) processBlock(buffer);
    } finally {
      reader.releaseLock();
    }

    return finalItems ?? collected;
  },

  getLyrics(track: MusicTrack): Promise<MusicLyricsResult> {
    return cachedFetch(
      'music',
      `lyrics:${track.id}`,
      () =>
        requestJson<MusicLyricsResult>('/api/music/lyrics', {
          method: 'POST',
          body: JSON.stringify({ track }),
        }),
      {
        ttlMs: 30 * 24 * 3600_000,
        shouldCache: res => Array.isArray(res?.lines) && res.lines.length > 0,
      },
    );
  },

  getLibrary(): Promise<{
    preferredQuality: MusicQuality;
    favorites: MusicTrack[];
    recent: MusicTrack[];
    playlists: MusicPlaylist[];
  }> {
    return swrClientFetch('music', 'library', () => requestJson('/api/music/library'), {
      ttlMs: 12 * 3600_000,
    });
  },

  async toggleFavorite(track: MusicTrack): Promise<{ liked: boolean; favorites: MusicTrack[] }> {
    const res = await requestJson<{ liked: boolean; favorites: MusicTrack[] }>('/api/music/favorites/toggle', {
      method: 'POST',
      body: JSON.stringify({ track }),
    });
    invalidateMusicLibraryCache();
    return res;
  },

  async recordRecent(track: MusicTrack): Promise<{ recent: MusicTrack[] }> {
    const res = await requestJson<{ recent: MusicTrack[] }>('/api/music/recent', {
      method: 'POST',
      body: JSON.stringify({ track }),
    });
    invalidateMusicLibraryCache();
    return res;
  },

  async setPreferredQuality(preferredQuality: MusicQuality): Promise<{ preferredQuality: MusicQuality }> {
    const res = await requestJson<{ preferredQuality: MusicQuality }>('/api/music/preferences', {
      method: 'PUT',
      body: JSON.stringify({ preferredQuality }),
    });
    invalidateMusicLibraryCache();
    return res;
  },

  async createPlaylist(input: {
    name: string;
    cover?: string | null;
    origin?: string;
    description?: string;
    tracks?: MusicTrack[];
  }): Promise<MusicPlaylist> {
    const res = await requestJson<MusicPlaylist>('/api/music/playlists', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    invalidateMusicLibraryCache();
    return res;
  },

  async deletePlaylist(id: string): Promise<{ ok: boolean }> {
    const res = await requestJson<{ ok: boolean }>(`/api/music/playlists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    invalidateMusicLibraryCache();
    return res;
  },

  async addTrackToPlaylist(playlistId: string, track: MusicTrack): Promise<MusicPlaylist> {
    const res = await requestJson<MusicPlaylist>(`/api/music/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: 'POST',
      body: JSON.stringify({ track }),
    });
    invalidateMusicLibraryCache();
    return res;
  },

  async removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<MusicPlaylist> {
    const res = await requestJson<MusicPlaylist>(
      `/api/music/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: 'DELETE' },
    );
    invalidateMusicLibraryCache();
    return res;
  },

  parseImport(input: { mode: 'link' | 'text'; content: string; name?: string }): Promise<MusicImportPreview> {
    return requestJson('/api/music/import/parse', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getSources(): Promise<{ sources: MusicSourceConfig[]; preferredQuality: MusicQuality }> {
    return requestJson('/api/music/sources');
  },

  addSource(input: {
    name?: string;
    kind?: MusicSourceKind;
    url: string;
    customScript?: string;
  }): Promise<MusicSourceConfig> {
    return requestJson('/api/music/sources', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateSource(
    id: string,
    patch: { name?: string; url?: string; enabled?: boolean },
  ): Promise<MusicSourceConfig> {
    return requestJson(`/api/music/sources/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  reorderSources(ids: string[]): Promise<{ sources: MusicSourceConfig[] }> {
    return requestJson('/api/music/sources/reorder', {
      method: 'PUT',
      body: JSON.stringify({ ids }),
    });
  },

  deleteSource(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/music/sources/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  resetSources(): Promise<{ sources: MusicSourceConfig[] }> {
    return requestJson('/api/music/sources/reset', { method: 'POST' });
  },

  probeSources(): Promise<{ sources: MusicSourceConfig[] }> {
    return requestJson('/api/music/sources/probe', { method: 'POST' });
  },

  async getDailyRecommendations(refresh = false): Promise<MusicDailyRecommendResponse> {
    const qs = refresh ? '?refresh=1' : '';
    if (refresh) {
      const fresh = await requestJson<MusicDailyRecommendResponse>(`/api/music/recommend/daily${qs}`);
      void clientCache.write('music', 'daily', fresh, { ttlMs: 6 * 3600_000 });
      return fresh;
    }
    return swrClientFetch(
      'music',
      'daily',
      () => requestJson<MusicDailyRecommendResponse>(`/api/music/recommend/daily${qs}`),
      { ttlMs: 6 * 3600_000 },
    );
  },

  getSimilarTracks(
    track: MusicTrack,
    opts?: { limit?: number; excludeIds?: string[]; bypassCache?: boolean },
  ): Promise<MusicSimilarResponse> {
    return requestJson<MusicSimilarResponse>('/api/music/recommend/similar', {
      method: 'POST',
      body: JSON.stringify({ track, ...opts }),
    });
  },

  getRoamBatch(input?: {
    mode?: 'taste' | 'track';
    seedTrack?: MusicTrack;
    excludeIds?: string[];
    excludeKeys?: string[];
    limit?: number;
  }): Promise<MusicRoamBatchResponse> {
    return requestJson<MusicRoamBatchResponse>('/api/music/recommend/roam', {
      method: 'POST',
      body: JSON.stringify(input ?? {}),
    });
  },

  getDiscoverPlaylists(cat = '全部精选'): Promise<MusicDiscoverPlaylistsResponse> {
    const params = new URLSearchParams({ cat });
    return swrClientFetch(
      'music',
      `discover:${cat}`,
      () =>
        requestJson<MusicDiscoverPlaylistsResponse>(
          `/api/music/discover/playlists?${params.toString()}`,
        ),
      { ttlMs: 6 * 3600_000 },
    );
  },

  getDiscoverPlaylistDetail(id: string): Promise<MusicDiscoverPlaylistDetail> {
    return swrClientFetch(
      'music',
      `discover-detail:${id}`,
      () =>
        requestJson<MusicDiscoverPlaylistDetail>(
          `/api/music/discover/playlists/${encodeURIComponent(id)}`,
        ),
      { ttlMs: 6 * 3600_000 },
    );
  },

  getAiRadioStatus(): Promise<MusicAiRadioStatus> {
    return requestJson<MusicAiRadioStatus>('/api/music/ai-radio/status');
  },

  generateAiMoodRadio(input: {
    prompt: string;
    useTaste?: boolean;
    count?: number;
  }): Promise<MusicAiRadioResponse> {
    return requestJson<MusicAiRadioResponse>('/api/music/ai-radio/generate', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  saveAiSettings(patch: {
    enabled?: boolean;
    baseURL?: string;
    apiKey?: string;
    model?: string;
  }): Promise<{ enabled: boolean; baseURL: string; apiKey: string; model: string }> {
    return requestJson('/api/tmdb/ai/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  },

  testAiSettings(): Promise<{ ok: boolean; model: string; latencyMs: number }> {
    return requestJson('/api/tmdb/ai/test', { method: 'POST' });
  },
};
