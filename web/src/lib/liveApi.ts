import { accountFetch } from './accountSession';
import type {
  EpgProgram,
  IptvChannel,
  IptvChannelsResponse,
  IptvPresetItem,
  IptvSourceConfig,
  IptvSourcesResponse,
  LiveCategoryItem,
  LiveDanmakuEvent,
  LiveDualPreset,
  LiveFavoriteItem,
  LiveMultiPreset,
  LivePlatform,
  LiveResolvedRoom,
  LiveRoomCard,
  LiveRoomStatus,
  LiveSettingsResponse,
  WebLivePlatform,
} from './liveTypes';

async function liveRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await accountFetch(url, {
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
    ...init,
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const liveApi = {
  getCategories: () => liveRequest<{ categories: LiveCategoryItem[] }>('/api/live/categories'),

  getRecommend: (platform: WebLivePlatform | 'all' = 'all', category = 'all', page = 1) => {
    const qs = new URLSearchParams({ platform, category, page: String(page) });
    return liveRequest<{ items: LiveRoomCard[]; errors: Record<string, string>; hasMore?: boolean }>(
      `/api/live/recommend?${qs.toString()}`,
    );
  },

  searchRooms: (q: string, platform: WebLivePlatform | 'all' = 'all', page = 1) => {
    const qs = new URLSearchParams({ q, platform, page: String(page) });
    return liveRequest<{ items: LiveRoomCard[]; errors: Record<string, string> }>(
      `/api/live/search?${qs.toString()}`,
    );
  },

  parseInput: (input: string) =>
    liveRequest<{ platform: LivePlatform; roomId: string }>('/api/live/parse', {
      method: 'POST',
      body: JSON.stringify({ input }),
    }),

  resolveRoom: (platform: LivePlatform, roomId: string, quality?: number, line?: string) => {
    const qs = new URLSearchParams({ platform, roomId });
    if (quality !== undefined) qs.set('quality', String(quality));
    if (line) qs.set('line', line);
    return liveRequest<LiveResolvedRoom>(`/api/live/resolve?${qs.toString()}`);
  },

  getRoomStatus: (platform: LivePlatform, roomId: string, refresh = false) => {
    const qs = new URLSearchParams({ platform, roomId });
    if (refresh) qs.set('refresh', '1');
    return liveRequest<LiveRoomStatus>(`/api/live/status?${qs.toString()}`);
  },

  // Favorites
  getFavorites: (withStatus = false, refresh = false) => {
    const qs = new URLSearchParams();
    if (withStatus) qs.set('withStatus', '1');
    if (refresh) qs.set('refresh', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return liveRequest<{ items: LiveFavoriteItem[]; statuses?: Record<string, LiveRoomStatus> }>(
      `/api/live/favorites${suffix}`,
    );
  },

  addFavorite: (payload: {
    platform: LivePlatform;
    roomId: string;
    anchorName: string;
    avatar?: string;
    title?: string;
  }) =>
    liveRequest<{ item: LiveFavoriteItem; items: LiveFavoriteItem[] }>('/api/live/favorites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  removeFavorite: (id: string) =>
    liveRequest<{ ok: boolean; items: LiveFavoriteItem[] }>(
      `/api/live/favorites/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Dual Presets
  getDualPresets: () => liveRequest<{ items: LiveDualPreset[] }>('/api/live/presets/dual'),

  saveDualPreset: (
    preset: Omit<LiveDualPreset, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ) =>
    liveRequest<{ item: LiveDualPreset; items: LiveDualPreset[] }>('/api/live/presets/dual', {
      method: 'POST',
      body: JSON.stringify(preset),
    }),

  removeDualPreset: (id: string) =>
    liveRequest<{ ok: boolean; items: LiveDualPreset[] }>(
      `/api/live/presets/dual/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Multi Presets
  getMultiPresets: () => liveRequest<{ items: LiveMultiPreset[] }>('/api/live/presets/multi'),

  saveMultiPreset: (
    preset: Omit<LiveMultiPreset, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ) =>
    liveRequest<{ item: LiveMultiPreset; items: LiveMultiPreset[] }>('/api/live/presets/multi', {
      method: 'POST',
      body: JSON.stringify(preset),
    }),

  removeMultiPreset: (id: string) =>
    liveRequest<{ ok: boolean; items: LiveMultiPreset[] }>(
      `/api/live/presets/multi/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  // Settings
  getSettings: () => liveRequest<LiveSettingsResponse>('/api/live/settings'),

  updateSettings: (patch: {
    bilibiliCookie?: string;
    douyinCookie?: string;
    defaultBaseBuffer?: 3 | 5 | 8;
  }) =>
    liveRequest<LiveSettingsResponse>('/api/live/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),

  generateBilibiliQr: () =>
    liveRequest<{ qrcodeKey: string; url: string; qrImageDataUrl: string }>(
      '/api/live/auth/bilibili/qr',
    ),

  pollBilibiliQr: (qrcodeKey: string) =>
    liveRequest<{
      status: 'waiting' | 'scanned' | 'expired' | 'confirmed';
      message: string;
      hasBilibiliCookie?: boolean;
      bilibiliCookieMasked?: string;
    }>(`/api/live/auth/bilibili/qr/poll?qrcodeKey=${encodeURIComponent(qrcodeKey)}`),

  // ==================== IPTV ====================

  getIptvPresets: () => liveRequest<{ presets: IptvPresetItem[] }>('/api/iptv/presets'),

  getIptvSources: () => liveRequest<IptvSourcesResponse>('/api/iptv/sources'),

  addIptvSource: (
    payload:
      | { presetId: string }
      | {
          id?: string;
          name: string;
          type: 'm3u' | 'txt' | 'tvbox_lives' | 'inline';
          url?: string;
          content?: string;
          epgUrl?: string;
          ua?: string;
          referer?: string;
          enabled?: boolean;
        },
  ) =>
    liveRequest<{ item: IptvSourceConfig } & IptvSourcesResponse>('/api/iptv/sources', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateIptvSource: (id: string, patch: Partial<IptvSourceConfig>) =>
    liveRequest<{ item: IptvSourceConfig } & IptvSourcesResponse>(
      `/api/iptv/sources/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    ),

  removeIptvSource: (id: string) =>
    liveRequest<{ ok: boolean } & IptvSourcesResponse>(
      `/api/iptv/sources/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    ),

  updateIptvSettings: (patch: {
    epgUrls?: string[];
    autoSyncTvboxLives?: boolean;
    hideIpv6?: boolean;
  }) =>
    liveRequest<IptvSourcesResponse>('/api/iptv/settings', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),

  refreshIptv: (payload?: { sourceId?: string; forceEpg?: boolean }) =>
    liveRequest<IptvSourcesResponse>('/api/iptv/refresh', {
      method: 'POST',
      body: JSON.stringify(payload ?? {}),
    }),

  getIptvChannels: (params?: {
    group?: string;
    q?: string;
    httpsOnly?: boolean;
    hideIpv6?: boolean;
    favoritesOnly?: boolean;
  }) => {
    const qs = new URLSearchParams();
    if (params?.group) qs.set('group', params.group);
    if (params?.q) qs.set('q', params.q);
    if (params?.httpsOnly) qs.set('httpsOnly', '1');
    if (params?.hideIpv6 !== undefined) qs.set('hideIpv6', params.hideIpv6 ? '1' : '0');
    if (params?.favoritesOnly) qs.set('favoritesOnly', '1');
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return liveRequest<IptvChannelsResponse>(`/api/iptv/channels${suffix}`);
  },

  getIptvChannelEpg: (channelId: string) =>
    liveRequest<{ channel: IptvChannel; programs: EpgProgram[] }>(
      `/api/iptv/channels/${encodeURIComponent(channelId)}/epg`,
    ),
};

/** 订阅后端聚合的实时弹幕 SSE 流 */
export function subscribeLiveDanmaku(
  platform: WebLivePlatform,
  roomId: string,
  onEvent: (event: LiveDanmakuEvent) => void,
): () => void {
  const qs = new URLSearchParams({ platform, roomId });
  const es = new EventSource(`/api/live/danmaku/stream?${qs.toString()}`, {
    withCredentials: true,
  });

  es.onmessage = ev => {
    try {
      const data = JSON.parse(ev.data) as LiveDanmakuEvent;
      onEvent(data);
    } catch {
      // ignore parse error
    }
  };

  es.onerror = () => {
    onEvent({
      type: 'status',
      platform,
      roomId,
      text: '弹幕连接重连中…',
      receivedAt: Date.now(),
    });
  };

  return () => {
    es.close();
  };
}

/** 订阅多屏聚合实时弹幕 SSE 流（单连接复用多路房间） */
export function subscribeLiveDanmakuMulti(
  rooms: Array<{ platform: WebLivePlatform; roomId: string }>,
  onEvent: (event: LiveDanmakuEvent) => void,
): () => void {
  const uniqueKeys = Array.from(
    new Set(
      rooms
        .map(r => ({ platform: r.platform, roomId: r.roomId.trim() }))
        .filter(r => r.roomId.length > 0)
        .map(r => `${r.platform}:${r.roomId}`),
    ),
  ).sort();

  if (uniqueKeys.length === 0) {
    return () => {};
  }

  const qs = new URLSearchParams({ rooms: uniqueKeys.join(',') });
  const es = new EventSource(`/api/live/danmaku/multi-stream?${qs.toString()}`, {
    withCredentials: true,
  });

  es.onmessage = ev => {
    try {
      const data = JSON.parse(ev.data) as LiveDanmakuEvent;
      onEvent(data);
    } catch {
      // ignore parse error
    }
  };

  return () => {
    es.close();
  };
}
