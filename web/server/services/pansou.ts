import type { MovieItem, PanSouSettings, PlayerContent, VodInfo } from '../types.js';
import { baiduPanService, parseBaiduSharePayload, parseBaiduShareUrl } from './baiduPan.js';
import { parseQuarkSharePayload, parseQuarkShareUrl, quarkPanService } from './quarkPan.js';
import { store } from './store.js';

export const BUILTIN_PANSOU_SITE_KEY = 'builtin_pansou';
export const BUILTIN_PANSOU_SITE_NAME = 'PanSou┃网盘聚合';

interface PanSouMergedItem {
  url?: string;
  password?: string;
  note?: string;
  datetime?: string;
  source?: string;
  images?: string[];
}

interface PanSouRawLink {
  type?: string;
  url?: string;
  password?: string;
}

interface PanSouRawResult {
  title?: string;
  content?: string;
  datetime?: string;
  channel?: string;
  source?: string;
  links?: PanSouRawLink[];
}

interface PanSouSearchPayload {
  total?: number;
  merged_by_type?: Record<string, PanSouMergedItem[]>;
  results?: PanSouRawResult[];
}

interface PanSouVodToken {
  t: 'quark' | 'baidu';
  u: string;
  p?: string;
  n: string;
  s?: string;
}

const PANSOU_VOD_PREFIX = 'pansou:';

const CLOUD_LABEL: Record<string, string> = {
  quark: '夸克',
  baidu: '百度',
  uc: 'UC',
  aliyun: '阿里',
  xunlei: '迅雷',
  '115': '115',
  '123': '123',
};

function encodeVodToken(token: PanSouVodToken): string {
  const json = JSON.stringify(token);
  return `${PANSOU_VOD_PREFIX}${Buffer.from(json, 'utf8').toString('base64url')}`;
}

function decodeVodToken(vodId: string): PanSouVodToken | null {
  if (!vodId.startsWith(PANSOU_VOD_PREFIX)) return null;
  try {
    const raw = Buffer.from(vodId.slice(PANSOU_VOD_PREFIX.length), 'base64url').toString('utf8');
    const obj = JSON.parse(raw) as Partial<PanSouVodToken>;
    if ((obj.t === 'quark' || obj.t === 'baidu') && typeof obj.u === 'string' && obj.u) {
      return {
        t: obj.t,
        u: obj.u,
        p: typeof obj.p === 'string' && obj.p ? obj.p : undefined,
        n: typeof obj.n === 'string' ? obj.n : '',
        s: typeof obj.s === 'string' ? obj.s : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * 从 PanSou 标题/备注中提取干净的片名用于 matchSource 匹配：
 * 保留季数/中文/英文/括号年份，去掉前导装饰、多行简介与尾部画质噪音
 */
export function cleanPanSouNoteTitle(rawNote: string, fallbackKeyword = ''): string {
  const firstLine = rawNote
    .replace(/\r/g, '\n')
    .split('\n')
    .map(l => l.trim())
    .find(Boolean) ?? '';
  let text = firstLine
    .replace(/^【[^】]{1,16}】\s*/g, '')
    .replace(/^\[[^\]]{1,16}\]\s*/g, '')
    .replace(/^(?:资源|影视|剧集|电影|美剧|英剧|韩剧|日剧|国产剧|动漫|综艺|分享|推荐)\s*[:：]\s*/i, '')
    .replace(/^[🔥✨🌟🎬📺🎥⚡💥📌💎🎯🚀]+\s*/gu, '')
    .trim();

  // 去掉「名称：xxx」前缀
  const namePrefix = text.match(/^(?:名称|片名|剧名|标题)\s*[:：]\s*(.+)$/);
  if (namePrefix?.[1]) text = namePrefix[1].trim();

  // 截断「简介：/描述：/链接：/提取码：」之后的说明文字
  text = text.replace(/\s*(?:简介|剧情|描述|链接|地址|提取码|密码|大小|格式)\s*[:：].*$/i, '').trim();

  // 去掉书名号，避免干扰前缀匹配
  text = text.replace(/^[《「『]+|[》」』]+$/g, '').trim();

  if (text.length > 96) {
    text = text.slice(0, 96).trim();
  }
  return text || fallbackKeyword || '网盘资源';
}

export function extractExplicitYearFromText(text: string): string | undefined {
  const maxYear = new Date().getFullYear() + 2;
  // 优先匹配括号内年份 (2026) / [2026] / （2026）
  const bracketMatches = text.matchAll(/[\[【(（]\s*(19\d{2}|20\d{2})\s*[\]】)）]/g);
  for (const m of bracketMatches) {
    const y = Number.parseInt(m[1], 10);
    if (y >= 1950 && y <= maxYear) return m[1];
  }
  // 其次匹配独立 4 位年份（避免 1080/2160/4K 等画质数字）
  const plainMatches = text.matchAll(/(?<!\d)(19\d{2}|20\d{2})(?!\d)/g);
  for (const m of plainMatches) {
    const y = Number.parseInt(m[1], 10);
    if (y >= 1950 && y <= maxYear && y !== 2160 && y !== 1080) return m[1];
  }
  return undefined;
}

function normalizeShareDedupKey(cloud: 'quark' | 'baidu', url: string): string | null {
  if (cloud === 'quark') {
    const p = parseQuarkShareUrl(url);
    return p ? `quark:${p.pwdId}` : null;
  }
  const p = parseBaiduShareUrl(url);
  return p ? `baidu:${p.surl}` : null;
}

function formatShortDate(iso?: string): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

class PanSouService {
  private cachedAuthToken: { key: string; token: string; expiresAt: number } | null = null;

  getSettings(): PanSouSettings {
    return store.getPanSouSettings();
  }

  isEnabled(): boolean {
    const s = this.getSettings();
    return Boolean(s.enabled && s.baseUrl);
  }

  private async resolveAuthHeader(settings: PanSouSettings): Promise<Record<string, string>> {
    if (settings.token) {
      return { Authorization: `Bearer ${settings.token}` };
    }
    if (!settings.username || !settings.password) {
      return {};
    }
    const cacheKey = `${settings.baseUrl}|${settings.username}|${settings.password}`;
    if (
      this.cachedAuthToken &&
      this.cachedAuthToken.key === cacheKey &&
      this.cachedAuthToken.expiresAt > Date.now()
    ) {
      return { Authorization: `Bearer ${this.cachedAuthToken.token}` };
    }
    try {
      const res = await fetch(`${settings.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: settings.username, password: settings.password }),
        signal: AbortSignal.timeout(6_000),
      });
      if (!res.ok) return {};
      const data = (await res.json()) as { token?: string; data?: { token?: string } };
      const token = data.token || data.data?.token || '';
      if (token) {
        this.cachedAuthToken = {
          key: cacheKey,
          token,
          expiresAt: Date.now() + 20 * 60_000,
        };
        return { Authorization: `Bearer ${token}` };
      }
    } catch {
      // ignore login error, let caller surface HTTP error
    }
    return {};
  }

  async testConnection(override?: Partial<PanSouSettings>): Promise<{
    ok: boolean;
    message: string;
    pluginsCount?: number;
    channelsCount?: number;
  }> {
    const current = this.getSettings();
    const settings: PanSouSettings = {
      ...current,
      ...override,
      baseUrl: (override?.baseUrl ?? current.baseUrl).trim().replace(/\/+$/, ''),
    };
    if (!settings.baseUrl) {
      return { ok: false, message: '请先填写 PanSou 服务地址（例如 http://pansou:8888）' };
    }

    try {
      const authHeaders = await this.resolveAuthHeader(settings);
      const res = await fetch(`${settings.baseUrl}/api/health`, {
        headers: { ...authHeaders, Accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!res.ok) {
        return { ok: false, message: `连接失败（HTTP ${res.status}）` };
      }
      const data = (await res.json()) as {
        status?: string;
        plugins_enabled?: boolean;
        plugin_count?: number;
        plugins?: string[];
        channels_count?: number;
        channels?: string[];
      };
      const pluginsCount =
        typeof data.plugin_count === 'number'
          ? data.plugin_count
          : Array.isArray(data.plugins)
            ? data.plugins.length
            : undefined;
      const channelsCount =
        typeof data.channels_count === 'number'
          ? data.channels_count
          : Array.isArray(data.channels)
            ? data.channels.length
            : undefined;
      const parts = ['PanSou 服务正常'];
      if (pluginsCount !== undefined) parts.push(`${pluginsCount} 个搜索插件`);
      if (channelsCount !== undefined) parts.push(`${channelsCount} 个频道`);
      return {
        ok: true,
        message: parts.join(' · '),
        pluginsCount,
        channelsCount,
      };
    } catch (err) {
      return {
        ok: false,
        message: err instanceof Error ? `连接失败：${err.message}` : '连接 PanSou 失败',
      };
    }
  }

  async search(
    keyword: string,
    options?: { limit?: number; timeoutMs?: number; cloudTypes?: string[] },
  ): Promise<MovieItem[]> {
    const settings = this.getSettings();
    if (!settings.enabled || !settings.baseUrl) return [];
    const kw = keyword.trim();
    if (!kw) return [];

    // 仅拉取本站可直接转存直连播放的网盘（夸克、百度）
    const configuredClouds = options?.cloudTypes ?? settings.cloudTypes;
    const playableClouds = configuredClouds.filter(
      (c): c is 'quark' | 'baidu' => c === 'quark' || c === 'baidu',
    );
    const activeClouds: Array<'quark' | 'baidu'> =
      playableClouds.length > 0 ? playableClouds : ['quark', 'baidu'];

    const authHeaders = await this.resolveAuthHeader(settings);
    const timeoutMs = options?.timeoutMs ?? 12_000;

    let rawJson: unknown;
    try {
      const res = await fetch(`${settings.baseUrl}/api/search`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...authHeaders,
        },
        body: JSON.stringify({
          kw,
          cloud_types: activeClouds,
          res: 'merge',
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      rawJson = await res.json();
    } catch {
      // 部分部署版本偏好 GET /api/search?kw=...
      const qs = new URLSearchParams({
        kw,
        cloud_types: activeClouds.join(','),
        res: 'merge',
      });
      const res = await fetch(`${settings.baseUrl}/api/search?${qs.toString()}`, {
        headers: { Accept: 'application/json', ...authHeaders },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        throw new Error(`PanSou 搜索失败 (HTTP ${res.status})`);
      }
      rawJson = await res.json();
    }

    const wrapped = rawJson as { data?: PanSouSearchPayload } & PanSouSearchPayload;
    const payload: PanSouSearchPayload =
      wrapped?.data && typeof wrapped.data === 'object' ? wrapped.data : wrapped;

    const candidates: Array<{
      cloud: 'quark' | 'baidu';
      url: string;
      password?: string;
      note: string;
      datetime?: string;
      source?: string;
      ts: number;
    }> = [];

    if (payload.merged_by_type && typeof payload.merged_by_type === 'object') {
      for (const cloud of activeClouds) {
        const list = payload.merged_by_type[cloud];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          const url = item.url?.trim();
          if (!url) continue;
          const note = (item.note || '').trim();
          const ts = item.datetime ? Date.parse(item.datetime) : 0;
          candidates.push({
            cloud,
            url,
            password: item.password?.trim() || undefined,
            note,
            datetime: item.datetime,
            source: item.source,
            ts: Number.isFinite(ts) ? ts : 0,
          });
        }
      }
    }

    if (candidates.length === 0 && Array.isArray(payload.results)) {
      for (const item of payload.results) {
        if (!Array.isArray(item.links)) continue;
        const note = (item.title || item.content || '').trim();
        const ts = item.datetime ? Date.parse(item.datetime) : 0;
        for (const link of item.links) {
          const cloud = link.type?.toLowerCase();
          if (cloud !== 'quark' && cloud !== 'baidu') continue;
          if (!activeClouds.includes(cloud)) continue;
          const url = link.url?.trim();
          if (!url) continue;
          candidates.push({
            cloud,
            url,
            password: link.password?.trim() || undefined,
            note,
            datetime: item.datetime,
            source: item.channel || item.source,
            ts: Number.isFinite(ts) ? ts : 0,
          });
        }
      }
    }

    // 优先展示最新发布与夸克网盘资源（追 0-day 新剧时最新分享最可能命中）
    candidates.sort((a, b) => {
      if (b.ts !== a.ts) return b.ts - a.ts;
      if (a.cloud !== b.cloud) return a.cloud === 'quark' ? -1 : 1;
      return 0;
    });

    const limit = options?.limit ?? 30;
    const seenShare = new Set<string>();
    const items: MovieItem[] = [];

    for (const c of candidates) {
      const dedupKey = normalizeShareDedupKey(c.cloud, c.url);
      if (!dedupKey || seenShare.has(dedupKey)) continue;
      seenShare.add(dedupKey);

      const cleanTitle = cleanPanSouNoteTitle(c.note, kw);
      const year = extractExplicitYearFromText(c.note);
      const shortDate = formatShortDate(c.datetime);
      const remarkParts = [
        CLOUD_LABEL[c.cloud] || c.cloud,
        c.source ? c.source.replace(/^plugin:/i, '') : '',
        shortDate,
      ].filter(Boolean);

      const vodId = encodeVodToken({
        t: c.cloud,
        u: c.url,
        p: c.password,
        n: cleanTitle,
        s: c.source,
      });

      items.push({
        vod_id: vodId,
        vod_name: cleanTitle,
        vod_year: year,
        vod_remarks: remarkParts.join(' · '),
        sourceKey: BUILTIN_PANSOU_SITE_KEY,
        sourceName: BUILTIN_PANSOU_SITE_NAME,
      });

      if (items.length >= limit) break;
    }

    return items;
  }

  async detail(vodId: string): Promise<VodInfo> {
    const token = decodeVodToken(vodId);
    if (!token) {
      throw new Error('无效的 PanSou 资源标识');
    }

    if (token.t === 'quark') {
      const listed = await quarkPanService.listShareVideos(token.u, token.p);
      if (listed.files.length === 0) {
        throw new Error('该夸克分享中未找到可播放视频文件');
      }
      const effectiveTitle = listed.folderTitle || token.n || '夸克网盘资源';
      const inferredYear =
        extractExplicitYearFromText(effectiveTitle) ||
        extractExplicitYearFromText(token.n) ||
        extractExplicitYearFromText(listed.files[0]?.rawName || '');
      return {
        vod_id: vodId,
        vod_name: effectiveTitle,
        vod_year: inferredYear,
        vod_remarks: `夸克 · ${listed.files.length} 个视频`,
        sources: [
          {
            flag: '夸克原画',
            episodes: listed.files.map(f => ({ name: f.name, url: f.playId })),
          },
        ],
        siteKey: BUILTIN_PANSOU_SITE_KEY,
      };
    }

    const listed = await baiduPanService.listShareVideos(token.u, token.p);
    if (listed.files.length === 0) {
      throw new Error('该百度网盘分享中未找到可播放视频文件');
    }
    const effectiveTitle = listed.folderTitle || token.n || '百度网盘资源';
    const inferredYear =
      extractExplicitYearFromText(effectiveTitle) ||
      extractExplicitYearFromText(token.n) ||
      extractExplicitYearFromText(listed.files[0]?.rawName || '');
    return {
      vod_id: vodId,
      vod_name: effectiveTitle,
      vod_year: inferredYear,
      vod_remarks: `百度 · ${listed.files.length} 个视频`,
      sources: [
        {
          flag: '百度原画',
          episodes: listed.files.map(f => ({ name: f.name, url: f.playId })),
        },
      ],
      siteKey: BUILTIN_PANSOU_SITE_KEY,
    };
  }

  async play(
    flag: string,
    id: string,
    options?: { forceRefresh?: boolean },
  ): Promise<PlayerContent> {
    const quarkPayload = parseQuarkSharePayload(id, flag);
    if (quarkPayload) {
      if (!quarkPanService.hasCookie()) {
        return {
          url: '',
          parse: 0,
          flag,
          message: '夸克网盘未配置，请先在网盘配置中心扫码登录夸克网盘',
          subs: [],
        };
      }
      return quarkPanService.resolveShareToPlay(quarkPayload, flag, options);
    }

    const baiduPayload = parseBaiduSharePayload(id, flag);
    if (baiduPayload) {
      if (!baiduPanService.hasCookie()) {
        return {
          url: '',
          parse: 0,
          flag,
          message: '百度网盘未配置，请先在网盘配置中心扫码登录百度网盘',
          subs: [],
        };
      }
      return baiduPanService.resolveShareToPlay(baiduPayload, flag, options);
    }

    throw new Error('无法识别的 PanSou 网盘播放载荷');
  }
}

export const pansouService = new PanSouService();
