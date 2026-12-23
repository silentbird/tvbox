import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { store } from '../store.js';
import type {
  MusicPlaylist,
  MusicQuality,
  MusicSourceConfig,
  MusicStoredState,
  MusicTrack,
} from './types.js';

const MAX_RECENT = 100;
const MAX_FAVORITES = 1000;

export function buildDefaultMusicSources(): MusicSourceConfig[] {
  return [
    {
      id: 'xinglan',
      name: '星澜聚合 v4.0.2',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/xinglan/latest.js',
      enabled: true,
      order: 0,
      platforms: ['tx', 'wy', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastNote: 'QQ 官方真 FLAC',
    },
    {
      id: 'doubao',
      name: '豆包定制 v11.11',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/doubao/latest.js',
      enabled: true,
      order: 1,
      platforms: ['tx', 'wy', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastNote: 'FLAC 三平台跨源全通',
    },
    {
      id: 'qingliang',
      name: '轻量音源 v2.1.0',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/qingliang/latest.js',
      enabled: true,
      order: 2,
      platforms: ['kw', 'tx', 'wy', 'kg'],
      lastStatus: 'ok',
      lastNote: '酷我多线路并发 FLAC',
    },
    {
      id: 'hyw',
      name: 'HYW 公益版 v1.3.2',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/hyw/latest.js',
      enabled: true,
      order: 3,
      platforms: ['tx', 'kw', 'wy', 'kg', 'mg'],
      lastStatus: 'warn',
      lastNote: 'QQ 官方 320k 备用',
    },
    {
      id: 'bilibili-dash',
      name: 'B 站 DASH 纯音频',
      kind: 'bilibili',
      url: 'builtin://bilibili-dash-audio',
      enabled: true,
      order: 4,
      platforms: ['tx', 'wy', 'kw', 'bili'],
      lastStatus: 'ok',
      lastNote: '外部音源失效时自动兜底',
    },
  ];
}

function normalizeQuality(raw: unknown): MusicQuality {
  if (raw === 'flac' || raw === '320k' || raw === '128k') return raw;
  return 'flac';
}

function sanitizeTrack(raw: Partial<MusicTrack> | null | undefined): MusicTrack | null {
  if (!raw || typeof raw.id !== 'string' || !raw.id.trim()) return null;
  const platform =
    raw.platform === 'tx' || raw.platform === 'wy' || raw.platform === 'kw' || raw.platform === 'bili'
      ? raw.platform
      : raw.id.startsWith('wy:')
        ? 'wy'
        : raw.id.startsWith('kw:')
          ? 'kw'
          : raw.id.startsWith('bili:')
            ? 'bili'
            : 'tx';
  const songmid =
    typeof raw.songmid === 'string' && raw.songmid.trim()
      ? raw.songmid.trim()
      : raw.id.includes(':')
        ? raw.id.slice(raw.id.indexOf(':') + 1)
        : raw.id;
  return {
    id: raw.id.trim(),
    platform,
    songmid,
    mediaMid: typeof raw.mediaMid === 'string' ? raw.mediaMid : undefined,
    songId: typeof raw.songId === 'string' || typeof raw.songId === 'number' ? raw.songId : undefined,
    title: typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '未知曲目',
    artist: typeof raw.artist === 'string' ? raw.artist.trim() : '',
    album: typeof raw.album === 'string' ? raw.album.trim() : '',
    albumMid: typeof raw.albumMid === 'string' ? raw.albumMid : undefined,
    cover: typeof raw.cover === 'string' && raw.cover.trim() ? raw.cover.trim() : null,
    durationSec: Number.isFinite(Number(raw.durationSec)) ? Math.max(0, Math.round(Number(raw.durationSec))) : 0,
    year: Number.isFinite(Number(raw.year)) && Number(raw.year) > 0 ? Math.round(Number(raw.year)) : undefined,
  };
}

class MusicStoreService {
  private readonly stateFile: string;
  readonly scriptsDir: string;
  private state: MusicStoredState;

  constructor() {
    this.stateFile = path.join(store.dataDir, 'music-state.json');
    this.scriptsDir = path.join(store.dataDir, 'music-sources');
    this.state = this.load();
  }

  private load(): MusicStoredState {
    const fallback: MusicStoredState = {
      preferredQuality: 'flac',
      sources: buildDefaultMusicSources(),
      favorites: [],
      recent: [],
      playlists: [],
    };
    try {
      if (!fs.existsSync(this.stateFile)) return fallback;
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Partial<MusicStoredState>;
      const sources = Array.isArray(parsed.sources) && parsed.sources.length > 0
        ? parsed.sources
            .filter(s => s && typeof s.id === 'string' && typeof s.url === 'string')
            .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
            .map((s, idx) => ({ ...s, order: idx }))
        : buildDefaultMusicSources();
      // 确保内置 B 站兜底源始终存在
      if (!sources.some(s => s.kind === 'bilibili')) {
        sources.push({
          ...buildDefaultMusicSources().find(s => s.kind === 'bilibili')!,
          order: sources.length,
        });
      }
      return {
        preferredQuality: normalizeQuality(parsed.preferredQuality),
        sources,
        favorites: Array.isArray(parsed.favorites)
          ? parsed.favorites.map(sanitizeTrack).filter((t): t is MusicTrack => Boolean(t))
          : [],
        recent: Array.isArray(parsed.recent)
          ? parsed.recent.map(sanitizeTrack).filter((t): t is MusicTrack => Boolean(t))
          : [],
        playlists: Array.isArray(parsed.playlists)
          ? parsed.playlists
              .filter(p => p && typeof p.id === 'string' && typeof p.name === 'string')
              .map(p => ({
                id: p.id,
                name: p.name,
                cover: typeof p.cover === 'string' ? p.cover : null,
                origin: typeof p.origin === 'string' ? p.origin : '自建歌单',
                description: typeof p.description === 'string' ? p.description : '',
                createdAt: Number(p.createdAt) || Date.now(),
                updatedAt: Number(p.updatedAt) || Date.now(),
                tracks: Array.isArray(p.tracks)
                  ? p.tracks.map(sanitizeTrack).filter((t): t is MusicTrack => Boolean(t))
                  : [],
              }))
          : [],
      };
    } catch (err) {
      console.warn('[music-store] 读取 music-state.json 失败，使用默认配置:', err);
      return fallback;
    }
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.stateFile), { recursive: true });
      const tmp = `${this.stateFile}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2), 'utf8');
      fs.renameSync(tmp, this.stateFile);
    } catch (err) {
      console.warn('[music-store] 保存 music-state.json 失败:', err);
    }
  }

  getPreferredQuality(): MusicQuality {
    return this.state.preferredQuality;
  }

  setPreferredQuality(q: MusicQuality): MusicQuality {
    this.state.preferredQuality = normalizeQuality(q);
    this.save();
    return this.state.preferredQuality;
  }

  getSources(): MusicSourceConfig[] {
    return this.state.sources
      .slice()
      .sort((a, b) => a.order - b.order)
      .map(s => ({ ...s, customScript: undefined }));
  }

  getSourceRaw(id: string): MusicSourceConfig | undefined {
    return this.state.sources.find(s => s.id === id);
  }

  getEnabledSourcesOrdered(): MusicSourceConfig[] {
    return this.state.sources
      .filter(s => s.enabled)
      .sort((a, b) => a.order - b.order);
  }

  addSource(input: {
    name?: string;
    kind: MusicSourceConfig['kind'];
    url: string;
    customScript?: string;
  }): MusicSourceConfig {
    const cleanUrl = input.url.trim();
    const id = `src_${crypto.randomBytes(4).toString('hex')}`;
    const derivedName =
      input.name?.trim() ||
      (() => {
        try {
          const u = new URL(cleanUrl);
          const seg = u.pathname.split('/').filter(Boolean);
          return seg.length >= 2 && seg[seg.length - 1] === 'latest.js'
            ? seg[seg.length - 2]
            : u.hostname;
        } catch {
          return '自定义音源';
        }
      })();
    // 插入到内置 B 站兜底源之前
    const biliIdx = this.state.sources.findIndex(s => s.kind === 'bilibili');
    const insertAt = biliIdx >= 0 ? biliIdx : this.state.sources.length;
    const item: MusicSourceConfig = {
      id,
      name: derivedName,
      kind: input.kind,
      url: cleanUrl,
      enabled: true,
      order: insertAt,
      customScript: input.customScript,
      lastStatus: 'na',
      lastNote: '待体检',
    };
    this.state.sources.splice(insertAt, 0, item);
    this.state.sources.forEach((s, i) => {
      s.order = i;
    });
    this.save();
    return { ...item, customScript: undefined };
  }

  updateSource(
    id: string,
    patch: Partial<
      Pick<
        MusicSourceConfig,
        | 'name'
        | 'url'
        | 'enabled'
        | 'platforms'
        | 'lastStatus'
        | 'lastLatencyMs'
        | 'lastNote'
        | 'lastCheckedAt'
      >
    >,
  ): MusicSourceConfig | null {
    const target = this.state.sources.find(s => s.id === id);
    if (!target) return null;
    Object.assign(target, patch);
    this.save();
    return { ...target, customScript: undefined };
  }

  reorderSources(orderedIds: string[]): MusicSourceConfig[] {
    const map = new Map(this.state.sources.map(s => [s.id, s]));
    const next: MusicSourceConfig[] = [];
    for (const id of orderedIds) {
      const item = map.get(id);
      if (item) {
        next.push(item);
        map.delete(id);
      }
    }
    for (const rest of map.values()) next.push(rest);
    next.forEach((s, i) => {
      s.order = i;
    });
    this.state.sources = next;
    this.save();
    return this.getSources();
  }

  deleteSource(id: string): boolean {
    const target = this.state.sources.find(s => s.id === id);
    if (!target || target.kind === 'bilibili') return false;
    this.state.sources = this.state.sources
      .filter(s => s.id !== id)
      .map((s, i) => ({ ...s, order: i }));
    this.save();
    return true;
  }

  resetDefaultSources(): MusicSourceConfig[] {
    this.state.sources = buildDefaultMusicSources();
    this.save();
    return this.getSources();
  }

  getFavorites(): MusicTrack[] {
    return this.state.favorites;
  }

  toggleFavorite(raw: Partial<MusicTrack>): { liked: boolean; favorites: MusicTrack[] } {
    const track = sanitizeTrack(raw);
    if (!track) return { liked: false, favorites: this.state.favorites };
    const idx = this.state.favorites.findIndex(t => t.id === track.id);
    let liked = false;
    if (idx >= 0) {
      this.state.favorites.splice(idx, 1);
      liked = false;
    } else {
      this.state.favorites.unshift(track);
      if (this.state.favorites.length > MAX_FAVORITES) {
        this.state.favorites.length = MAX_FAVORITES;
      }
      liked = true;
    }
    this.save();
    return { liked, favorites: this.state.favorites };
  }

  getRecent(): MusicTrack[] {
    return this.state.recent;
  }

  recordRecent(raw: Partial<MusicTrack>): MusicTrack[] {
    const track = sanitizeTrack(raw);
    if (!track) return this.state.recent;
    this.state.recent = [track, ...this.state.recent.filter(t => t.id !== track.id)].slice(
      0,
      MAX_RECENT,
    );
    this.save();
    return this.state.recent;
  }

  getPlaylists(): MusicPlaylist[] {
    return this.state.playlists;
  }

  getPlaylist(id: string): MusicPlaylist | null {
    return this.state.playlists.find(p => p.id === id) ?? null;
  }

  createPlaylist(input: {
    name: string;
    cover?: string | null;
    origin?: string;
    description?: string;
    tracks?: Partial<MusicTrack>[];
  }): MusicPlaylist {
    const now = Date.now();
    const tracks = Array.isArray(input.tracks)
      ? input.tracks.map(sanitizeTrack).filter((t): t is MusicTrack => Boolean(t))
      : [];
    const playlist: MusicPlaylist = {
      id: `pl_${crypto.randomBytes(4).toString('hex')}`,
      name: input.name.trim() || '新建歌单',
      cover: input.cover ?? tracks[0]?.cover ?? null,
      origin: input.origin?.trim() || '自建歌单',
      description: input.description?.trim() || '',
      createdAt: now,
      updatedAt: now,
      tracks,
    };
    this.state.playlists.unshift(playlist);
    this.save();
    return playlist;
  }

  deletePlaylist(id: string): boolean {
    const prev = this.state.playlists.length;
    this.state.playlists = this.state.playlists.filter(p => p.id !== id);
    if (this.state.playlists.length === prev) return false;
    this.save();
    return true;
  }

  addTrackToPlaylist(playlistId: string, raw: Partial<MusicTrack>): MusicPlaylist | null {
    const pl = this.state.playlists.find(p => p.id === playlistId);
    const track = sanitizeTrack(raw);
    if (!pl || !track) return null;
    if (!pl.tracks.some(t => t.id === track.id)) {
      pl.tracks.unshift(track);
      if (!pl.cover && track.cover) pl.cover = track.cover;
      pl.updatedAt = Date.now();
      this.save();
    }
    return pl;
  }

  removeTrackFromPlaylist(playlistId: string, trackId: string): MusicPlaylist | null {
    const pl = this.state.playlists.find(p => p.id === playlistId);
    if (!pl) return null;
    pl.tracks = pl.tracks.filter(t => t.id !== trackId);
    pl.updatedAt = Date.now();
    this.save();
    return pl;
  }
}

export const musicStore = new MusicStoreService();
