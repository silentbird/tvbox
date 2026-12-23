import type {
  MusicAlternativeResult,
  MusicChartDetail,
  MusicChartSummary,
  MusicHomeResponse,
  MusicImportPreview,
  MusicLyricsResult,
  MusicPlatform,
  MusicPlaylist,
  MusicQuality,
  MusicResolvedAudio,
  MusicSourceConfig,
  MusicSourceKind,
  MusicTrack,
} from './musicTypes';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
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

export const musicApi = {
  getHome(): Promise<MusicHomeResponse> {
    return requestJson<MusicHomeResponse>('/api/music/home');
  },

  getCharts(): Promise<{ charts: MusicChartSummary[] }> {
    return requestJson<{ charts: MusicChartSummary[] }>('/api/music/charts');
  },

  getChartDetail(chartId: string): Promise<MusicChartDetail> {
    return requestJson<MusicChartDetail>(`/api/music/charts/${encodeURIComponent(chartId)}`);
  },

  search(
    q: string,
    platform: MusicPlatform | 'all' = 'all',
    page = 1,
  ): Promise<{ tracks: MusicTrack[]; query: string }> {
    const params = new URLSearchParams({ q, platform, page: String(page) });
    return requestJson<{ tracks: MusicTrack[]; query: string }>(`/api/music/search?${params.toString()}`);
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

  getAlternatives(track: MusicTrack, quality?: MusicQuality): Promise<{ items: MusicAlternativeResult[] }> {
    return requestJson<{ items: MusicAlternativeResult[] }>('/api/music/alternatives', {
      method: 'POST',
      body: JSON.stringify({ track, quality }),
    });
  },

  getLyrics(track: MusicTrack): Promise<MusicLyricsResult> {
    return requestJson<MusicLyricsResult>('/api/music/lyrics', {
      method: 'POST',
      body: JSON.stringify({ track }),
    });
  },

  getLibrary(): Promise<{
    preferredQuality: MusicQuality;
    favorites: MusicTrack[];
    recent: MusicTrack[];
    playlists: MusicPlaylist[];
  }> {
    return requestJson('/api/music/library');
  },

  toggleFavorite(track: MusicTrack): Promise<{ liked: boolean; favorites: MusicTrack[] }> {
    return requestJson('/api/music/favorites/toggle', {
      method: 'POST',
      body: JSON.stringify({ track }),
    });
  },

  recordRecent(track: MusicTrack): Promise<{ recent: MusicTrack[] }> {
    return requestJson('/api/music/recent', {
      method: 'POST',
      body: JSON.stringify({ track }),
    });
  },

  setPreferredQuality(preferredQuality: MusicQuality): Promise<{ preferredQuality: MusicQuality }> {
    return requestJson('/api/music/preferences', {
      method: 'PUT',
      body: JSON.stringify({ preferredQuality }),
    });
  },

  createPlaylist(input: {
    name: string;
    cover?: string | null;
    origin?: string;
    description?: string;
    tracks?: MusicTrack[];
  }): Promise<MusicPlaylist> {
    return requestJson('/api/music/playlists', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deletePlaylist(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/music/playlists/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  addTrackToPlaylist(playlistId: string, track: MusicTrack): Promise<MusicPlaylist> {
    return requestJson(`/api/music/playlists/${encodeURIComponent(playlistId)}/tracks`, {
      method: 'POST',
      body: JSON.stringify({ track }),
    });
  },

  removeTrackFromPlaylist(playlistId: string, trackId: string): Promise<MusicPlaylist> {
    return requestJson(
      `/api/music/playlists/${encodeURIComponent(playlistId)}/tracks/${encodeURIComponent(trackId)}`,
      { method: 'DELETE' },
    );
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
};
