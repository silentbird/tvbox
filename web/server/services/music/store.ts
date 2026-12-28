import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { store } from '../store.js';
import { MemberSection, memberId } from '../accounts.js';
import type {
  MusicArtistRef,
  MusicDailyRecommendResponse,
  MusicPlaylist,
  MusicQuality,
  MusicRecommendTrack,
  MusicSourceConfig,
  MusicStoredState,
  MusicTrack,
} from './types.js';

const MAX_RECENT = 100;
const MAX_FAVORITES = 1000;
const MUSIC_DEFAULTS_VERSION = 2;

export function buildDefaultMusicSources(): MusicSourceConfig[] {
  const checkedAt = Date.parse('2026-12-23T08:37:00Z');
  const raw: Array<Omit<MusicSourceConfig, 'order'>> = [
    // T1: 三平台全通 + 4/4 真 FLAC
    {
      id: 'liuyunss-xingchen',
      name: '星尘音乐源 v1.1.0',
      kind: 'lx',
      url: 'https://gcore.jsdelivr.net/gh/liuyunss/LX-source@master/xingchen.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kg', 'kw', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 466,
      lastNote: '3/3平台 · 4/4真FLAC (38~53MB)',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'liuyunss-juhe',
      name: '多源聚合 v2.0.0',
      kind: 'lx',
      url: 'https://gcore.jsdelivr.net/gh/liuyunss/LX-source@master/juhe.js',
      enabled: true,
      platforms: ['kw', 'wy', 'kg', 'tx', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 914,
      lastNote: '3/3平台 · 4/4真FLAC · 四源并发',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'qixian',
      name: '栖弦 Dev1.1.2 蛊',
      kind: 'lx',
      url: 'https://raw.githubusercontent.com/Macrohard0001/lx-ikun-music-sources/main/V261204/A%E7%BA%A7/003_%5BA%5D%E6%A0%96%E5%BC%A6Dev1.1.2%E8%9B%8A_%E6%A9%98%E5%AD%90%C2%B7%E6%9C%80%E5%90%8E%E6%9B%B4%E6%96%B0%C2%B72026-11.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kg', 'kw', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 1001,
      lastNote: '3/3平台 · 4/4真FLAC (38~53MB)',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'doubao',
      name: '豆包定制 v11.11',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/doubao/latest.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 663,
      lastNote: '3/3平台 · 4/4 FLAC',
      lastCheckedAt: checkedAt,
    },
    // T2: 三平台全通 + 3/4 命中
    {
      id: 'qingliang',
      name: '轻量音源 v2.1.0',
      kind: 'lx',
      url: 'https://gcore.jsdelivr.net/gh/liuyunss/LX-source@master/qingliang.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kw', 'kg'],
      lastStatus: 'ok',
      lastLatencyMs: 1372,
      lastNote: '3/3平台 · 2 FLAC + 128k',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'huibi',
      name: '回避聚合 v0.0.1',
      kind: 'lx',
      url: 'https://raw.githubusercontent.com/Macrohard0001/lx-ikun-music-sources/main/V261204/A%E7%BA%A7/005_%5BA%5D%E5%9B%9E%E9%81%BF%E8%81%9A%E5%90%88%20(HuiBi%20Aggregate)_0.0.1.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 1092,
      lastNote: '3/3平台 · 2 FLAC + 320k',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'six-in-one',
      name: '六源合一 v1.7.0',
      kind: 'lx',
      url: 'https://gh-proxy.org/https://raw.githubusercontent.com/hebijunge/musicfree-plugins/master/plugins/lx.plugin.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kg', 'kw', 'mg', 'qs'],
      lastStatus: 'ok',
      lastLatencyMs: 2993,
      lastNote: '3/3平台 · 2 FLAC + 320k · 含汽水',
      lastCheckedAt: checkedAt,
    },
    // T3: 2/3 平台 + 2~3 FLAC
    {
      id: 'xinghai',
      name: '星海音乐源 v3.2.23',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/xinghai/latest.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kg', 'kw', 'mg', 'qs'],
      lastStatus: 'ok',
      lastLatencyMs: 897,
      lastNote: '网易/酷我 · 3/4真FLAC (38~53MB)',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'liuyunss-fish',
      name: 'fish_music v1.9.0',
      kind: 'lx',
      url: 'https://gcore.jsdelivr.net/gh/liuyunss/LX-source@master/fish-music.js',
      enabled: true,
      platforms: ['kw', 'wy', 'kg', 'tx', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 492,
      lastNote: '网易/酷我 · 3/4 FLAC',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'hyw',
      name: 'HYW 公益版 v1.3.2',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/hyw/latest.js',
      enabled: true,
      platforms: ['kw', 'tx', 'kg', 'wy', 'mg', 'xm', 'ytb', 'bili', 'qs'],
      lastStatus: 'ok',
      lastLatencyMs: 1543,
      lastNote: 'QQ/网易 · 3/4 FLAC (全HTTPS)',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'liuyunss-dialen',
      name: 'Dialen 音源 v1.0.11',
      kind: 'lx',
      url: 'https://gcore.jsdelivr.net/gh/liuyunss/LX-source@master/dialen.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 498,
      lastNote: '网易/酷我 · 2 FLAC + 320k',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'helloworld',
      name: 'HelloWorld 260925',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/helloworld/latest.js',
      enabled: true,
      platforms: ['kw', 'kg', 'tx', 'wy', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 1533,
      lastNote: '网易/酷我 · 3/4真FLAC (38~53MB)',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'fish',
      name: 'fish_music v1.10.0',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/fish/latest.js',
      enabled: true,
      platforms: ['kw', 'wy', 'kg', 'tx', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 1279,
      lastNote: '网易/酷我 · 2 FLAC + 320k',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'yuxi',
      name: '屿溪-终章 v0.1.0',
      kind: 'lx',
      url: 'https://raw.githubusercontent.com/Macrohard0001/lx-ikun-music-sources/main/V261204/A%E7%BA%A7/010_%5BA%5D%E5%B1%BF%E6%BA%AA-%E7%BB%88%E7%AB%A0%EF%BC%88%E4%BF%AE%E5%A4%8D%E7%89%88%EF%BC%89_0.1.0.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kg', 'kw'],
      lastStatus: 'ok',
      lastLatencyMs: 176,
      lastNote: '网易/酷我 · 极速 2/4 FLAC',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'xinglan',
      name: '星澜聚合 v4.0.2',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/xinglan/latest.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kw', 'kg', 'mg', 'qs'],
      lastStatus: 'ok',
      lastLatencyMs: 742,
      lastNote: 'QQ/网易 · 2/4 FLAC',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'jiexiang',
      name: '杰翔聚合 v2.4.8',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/jiexiang/latest.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 208,
      lastNote: '网易FLAC/酷我320k · 极速',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'xigua',
      name: '西瓜聚合源 v1.40',
      kind: 'lx',
      url: 'https://raw.githubusercontent.com/Macrohard0001/lx-ikun-music-sources/main/V261204/A%E7%BA%A7/012_%5BA%5D%E8%A5%BF%E7%93%9C%E8%81%9A%E5%90%88%E6%BA%90_v1.40.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 2979,
      lastNote: 'QQ/酷我 · FLAC + 320k',
      lastCheckedAt: checkedAt,
    },
    // T4: 单平台酷我备用
    {
      id: 'qdy',
      name: '全豆要 v9.7',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/qdy/latest.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kw', 'kg', 'mg', 'qsvip'],
      lastStatus: 'ok',
      lastLatencyMs: 302,
      lastNote: '酷我 FLAC (HTTPS)',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'kulao',
      name: '裤佬 SVIP v3.1.0',
      kind: 'lx',
      url: 'https://raw.githubusercontent.com/Macrohard0001/lx-ikun-music-sources/main/V261204/A%E7%BA%A7/006_%5BA%5D%F0%9F%91%96%E8%A3%A4%E4%BD%ACSVIP%E9%9F%B3%E6%BA%90(%E4%BA%8C%E6%94%B9%E6%95%B4%E5%90%88%E7%89%88)_v3.1.0.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
      lastStatus: 'ok',
      lastLatencyMs: 125,
      lastNote: '酷我 FLAC · 极速备用',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'molan',
      name: '墨澜聚合 v2.4.0',
      kind: 'lx',
      url: 'https://raw.githubusercontent.com/firely26710/molan-latest/main/latest.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kw', 'kg', 'mg', 'qs', 'sd', 'joox'],
      lastStatus: 'ok',
      lastLatencyMs: 1512,
      lastNote: '酷我 FLAC · 备用',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'feichangdao',
      name: '非常刀 v5',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/feichangdao/latest.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kw', 'kg', 'mg', 'qs'],
      lastStatus: 'ok',
      lastLatencyMs: 102,
      lastNote: '酷我 320k · 极速备用',
      lastCheckedAt: checkedAt,
    },
    // T5: 候补备用（本机测曲未命中，可能随节点/曲目/上游波动恢复）
    {
      id: 'liuyunss-kh',
      name: 'K×H 源 v1.7.17',
      kind: 'lx',
      url: 'https://gcore.jsdelivr.net/gh/liuyunss/LX-source@master/kh.js',
      enabled: true,
      platforms: ['wy', 'tx', 'kw', 'kg', 'mg'],
      lastStatus: 'warn',
      lastNote: '网易/酷狗候补（Actions 实测可用）',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'changqing',
      name: '长青 SVIP v1.3.0',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/changqing/latest.js',
      enabled: true,
      platforms: ['kg', 'tx', 'wy', 'kw', 'mg'],
      lastStatus: 'warn',
      lastNote: '本机测曲暂未命中 · 备用',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'suyin',
      name: '溯音音源 v1',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/suyin/latest.js',
      enabled: true,
      platforms: ['tx', 'wy', 'kw', 'mg'],
      lastStatus: 'warn',
      lastNote: '本机测曲暂未命中 · 备用',
      lastCheckedAt: checkedAt,
    },
    {
      id: 'huanyin',
      name: '幻音音源 v3',
      kind: 'lx',
      url: 'https://lx-ms.pages.dev/src/huanyin/latest.js',
      enabled: true,
      platforms: ['tx', 'kw', 'wy', 'mg'],
      lastStatus: 'warn',
      lastNote: '本机测曲暂未命中 · 备用',
      lastCheckedAt: checkedAt,
    },
    // 内置兜底
    {
      id: 'bilibili-dash',
      name: 'B 站 DASH 纯音频',
      kind: 'bilibili',
      url: 'builtin://bilibili-dash-audio',
      enabled: true,
      platforms: ['tx', 'wy', 'kw', 'bili'],
      lastStatus: 'ok',
      lastNote: '外部音源失效时自动兜底',
    },
  ];
  return raw.map((s, order) => ({ ...s, order }));
}

function normalizeQuality(raw: unknown): MusicQuality {
  if (raw === 'hires' || raw === 'flac' || raw === '320k' || raw === '128k') return raw;
  return 'flac';
}

function sanitizeArtistRefs(raw: unknown): MusicArtistRef[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: MusicArtistRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === 'string' ? rec.name.trim() : '';
    if (!name) continue;
    const platform =
      rec.platform === 'tx' || rec.platform === 'wy' || rec.platform === 'kw' || rec.platform === 'bili'
        ? rec.platform
        : undefined;
    out.push({
      name,
      id: typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : undefined,
      mid: typeof rec.mid === 'string' && rec.mid.trim() ? rec.mid.trim() : undefined,
      platform,
    });
  }
  return out.length > 0 ? out : undefined;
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
    artists: sanitizeArtistRefs(raw.artists),
    album: typeof raw.album === 'string' ? raw.album.trim() : '',
    albumMid: typeof raw.albumMid === 'string' ? raw.albumMid : undefined,
    albumId: typeof raw.albumId === 'string' || typeof raw.albumId === 'number' ? raw.albumId : undefined,
    cover: typeof raw.cover === 'string' && raw.cover.trim() ? raw.cover.trim() : null,
    durationSec: Number.isFinite(Number(raw.durationSec)) ? Math.max(0, Math.round(Number(raw.durationSec))) : 0,
    year: Number.isFinite(Number(raw.year)) && Number(raw.year) > 0 ? Math.round(Number(raw.year)) : undefined,
  };
}

function sanitizeRecommendTrack(raw: Partial<MusicRecommendTrack> | null | undefined): MusicRecommendTrack | null {
  const base = sanitizeTrack(raw);
  if (!base) return null;
  const reason = typeof raw?.reason === 'string' && raw.reason.trim() ? raw.reason.trim() : undefined;
  const channels = Array.isArray(raw?.channels)
    ? raw.channels.filter((c): c is string => typeof c === 'string' && Boolean(c.trim()))
    : undefined;
  return {
    ...base,
    reason,
    channels: channels && channels.length > 0 ? channels : undefined,
  };
}

function sanitizeDailyRecommend(raw: unknown): MusicDailyRecommendResponse | null {
  if (!raw || typeof raw !== 'object') return null;
  const rec = raw as Record<string, unknown>;
  const dateKey = typeof rec.dateKey === 'string' ? rec.dateKey.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) return null;
  const tracks = Array.isArray(rec.tracks)
    ? rec.tracks
        .map(t => sanitizeRecommendTrack(t as Partial<MusicRecommendTrack>))
        .filter((t): t is MusicRecommendTrack => Boolean(t))
    : [];
  if (tracks.length === 0) return null;
  const seedTracks = Array.isArray(rec.seedTracks)
    ? rec.seedTracks
        .map(item => {
          if (!item || typeof item !== 'object') return null;
          const s = item as Record<string, unknown>;
          const id = typeof s.id === 'string' ? s.id.trim() : '';
          const title = typeof s.title === 'string' ? s.title.trim() : '';
          const artist = typeof s.artist === 'string' ? s.artist.trim() : '';
          if (!id || !title) return null;
          return { id, title, artist };
        })
        .filter((s): s is { id: string; title: string; artist: string } => Boolean(s))
    : [];
  return {
    dateKey,
    seedSummary: typeof rec.seedSummary === 'string' ? rec.seedSummary.trim() : '',
    seedTracks,
    tracks,
    generatedAt: Number.isFinite(Number(rec.generatedAt)) ? Number(rec.generatedAt) : Date.now(),
  };
}

type Library = Pick<
  MusicStoredState,
  'preferredQuality' | 'favorites' | 'recent' | 'playlists' | 'dailyRecommend'
>;
const memberLibrary = new MemberSection<Library>('music', () => ({
  preferredQuality: 'flac',
  favorites: [],
  recent: [],
  playlists: [],
  dailyRecommend: null,
}));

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
      defaultsVersion: MUSIC_DEFAULTS_VERSION,
      preferredQuality: 'flac',
      sources: buildDefaultMusicSources(),
      favorites: [],
      recent: [],
      playlists: [],
      dailyRecommend: null,
    };
    try {
      if (!fs.existsSync(this.stateFile)) return fallback;
      const parsed = JSON.parse(fs.readFileSync(this.stateFile, 'utf8')) as Partial<MusicStoredState>;
      const storedVersion = Number(parsed.defaultsVersion) || 0;
      const defaults = buildDefaultMusicSources();
      const defaultIds = new Set(defaults.map(s => s.id));
      let needsSave = false;
      let sources: MusicSourceConfig[];

      if (storedVersion < MUSIC_DEFAULTS_VERSION) {
        // 升级默认音源库：写入最新实测排序的内置源，并保留用户自建的自定义源
        const existingCustom = Array.isArray(parsed.sources)
          ? parsed.sources.filter(
              s =>
                s &&
                typeof s.id === 'string' &&
                typeof s.url === 'string' &&
                !defaultIds.has(s.id) &&
                s.kind !== 'bilibili',
            )
          : [];
        const biliIdx = defaults.findIndex(s => s.kind === 'bilibili');
        sources = [...defaults];
        if (existingCustom.length > 0) {
          sources.splice(biliIdx >= 0 ? biliIdx : sources.length, 0, ...existingCustom);
        }
        sources = sources.map((s, idx) => ({ ...s, order: idx }));
        needsSave = true;
      } else {
        sources = Array.isArray(parsed.sources) && parsed.sources.length > 0
          ? parsed.sources
              .filter(s => s && typeof s.id === 'string' && typeof s.url === 'string')
              .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
              .map((s, idx) => ({ ...s, order: idx }))
          : defaults;
        // 确保内置 B 站兜底源始终存在
        if (!sources.some(s => s.kind === 'bilibili')) {
          sources.push({
            ...defaults.find(s => s.kind === 'bilibili')!,
            order: sources.length,
          });
        }
      }

      const loaded: MusicStoredState = {
        defaultsVersion: MUSIC_DEFAULTS_VERSION,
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
        dailyRecommend: sanitizeDailyRecommend(parsed.dailyRecommend),
      };
      if (needsSave) {
        this.state = loaded;
        this.save();
      }
      return loaded;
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

  private get library(): Library {
    return memberLibrary.get() ?? this.state;
  }

  private saveLibrary() {
    if (!memberLibrary.save()) this.save();
  }

  getPreferredQuality(): MusicQuality {
    return this.library.preferredQuality;
  }

  setPreferredQuality(q: MusicQuality): MusicQuality {
    this.library.preferredQuality = normalizeQuality(q);
    this.saveLibrary();
    return this.library.preferredQuality;
  }

  getSources(): MusicSourceConfig[] {
    return this.state.sources
      .slice()
      .sort((a, b) => a.order - b.order)
      .map(s => memberId()
        ? { id: s.id, name: s.name, enabled: s.enabled, kind: s.kind, order: s.order, platforms: s.platforms, url: '' }
        : { ...s, customScript: undefined });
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
    this.state.defaultsVersion = MUSIC_DEFAULTS_VERSION;
    this.state.sources = buildDefaultMusicSources();
    this.save();
    return this.getSources();
  }

  getFavorites(): MusicTrack[] {
    return this.library.favorites;
  }

  toggleFavorite(raw: Partial<MusicTrack>): { liked: boolean; favorites: MusicTrack[] } {
    const track = sanitizeTrack(raw);
    if (!track) return { liked: false, favorites: this.library.favorites };
    const idx = this.library.favorites.findIndex(t => t.id === track.id);
    let liked = false;
    if (idx >= 0) {
      this.library.favorites.splice(idx, 1);
      liked = false;
    } else {
      this.library.favorites.unshift(track);
      if (this.library.favorites.length > MAX_FAVORITES) {
        this.library.favorites.length = MAX_FAVORITES;
      }
      liked = true;
    }
    this.saveLibrary();
    return { liked, favorites: this.library.favorites };
  }

  getRecent(): MusicTrack[] {
    return this.library.recent;
  }

  recordRecent(raw: Partial<MusicTrack>): MusicTrack[] {
    const track = sanitizeTrack(raw);
    if (!track) return this.library.recent;
    this.library.recent = [track, ...this.library.recent.filter(t => t.id !== track.id)].slice(
      0,
      MAX_RECENT,
    );
    this.saveLibrary();
    return this.library.recent;
  }

  getPlaylists(): MusicPlaylist[] {
    return this.library.playlists;
  }

  getPlaylist(id: string): MusicPlaylist | null {
    return this.library.playlists.find(p => p.id === id) ?? null;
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
    this.library.playlists.unshift(playlist);
    this.saveLibrary();
    return playlist;
  }

  deletePlaylist(id: string): boolean {
    const prev = this.library.playlists.length;
    this.library.playlists = this.library.playlists.filter(p => p.id !== id);
    if (this.library.playlists.length === prev) return false;
    this.saveLibrary();
    return true;
  }

  addTrackToPlaylist(playlistId: string, raw: Partial<MusicTrack>): MusicPlaylist | null {
    const pl = this.library.playlists.find(p => p.id === playlistId);
    const track = sanitizeTrack(raw);
    if (!pl || !track) return null;
    if (!pl.tracks.some(t => t.id === track.id)) {
      pl.tracks.unshift(track);
      if (!pl.cover && track.cover) pl.cover = track.cover;
      pl.updatedAt = Date.now();
      this.saveLibrary();
    }
    return pl;
  }

  removeTrackFromPlaylist(playlistId: string, trackId: string): MusicPlaylist | null {
    const pl = this.library.playlists.find(p => p.id === playlistId);
    if (!pl) return null;
    pl.tracks = pl.tracks.filter(t => t.id !== trackId);
    pl.updatedAt = Date.now();
    this.saveLibrary();
    return pl;
  }

  getDailyRecommend(): MusicDailyRecommendResponse | null {
    return sanitizeDailyRecommend(this.library.dailyRecommend);
  }

  setDailyRecommend(daily: MusicDailyRecommendResponse | null): MusicDailyRecommendResponse | null {
    const sanitized = daily ? sanitizeDailyRecommend(daily) : null;
    this.library.dailyRecommend = sanitized;
    this.saveLibrary();
    return sanitized;
  }
}

export const musicStore = new MusicStoreService();
