import type { DanmakuItem } from '../types.js';
import { fetchWithSafeRedirects } from './proxy.js';
import { store } from './store.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DEFAULT_DANMAKU_API = 'https://api.dandanplay.net';
const MAX_DANMAKU_ITEMS = 12000;

export interface DanmakuSearchAnime {
  animeId: string;
  animeTitle: string;
  typeDescription?: string;
  episodes: Array<{
    episodeId: string;
    episodeTitle: string;
  }>;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function mapBiliMode(rawMode: number): 0 | 1 | 2 {
  if (rawMode === 5) return 1; // 顶部
  if (rawMode === 4) return 2; // 底部
  return 0; // 滚动
}

function normalizeColor(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
    if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed}`;
    const num = Number(trimmed);
    if (Number.isFinite(num) && num >= 0) {
      return `#${(Math.floor(num) & 0xffffff).toString(16).padStart(6, '0')}`;
    }
    return '#ffffff';
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return `#${(Math.floor(raw) & 0xffffff).toString(16).padStart(6, '0')}`;
  }
  return '#ffffff';
}

export function parseBilibiliXml(xml: string): DanmakuItem[] {
  const out: DanmakuItem[] = [];
  const regex = /<d\s+[^>]*p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const pParts = match[1].split(',');
    const time = Number.parseFloat(pParts[0] || '0');
    const rawMode = Number.parseInt(pParts[1] || '1', 10);
    // B 站格式: time,mode,fontSize,color,... ；弹弹play 格式: time,mode,color,uid
    const rawColor = pParts.length >= 4 ? pParts[3] : pParts[2];
    const text = decodeXmlEntities(match[2]).trim();
    if (!text || !Number.isFinite(time) || time < 0) continue;
    out.push({
      text,
      time,
      mode: mapBiliMode(rawMode),
      color: normalizeColor(rawColor),
    });
    if (out.length >= MAX_DANMAKU_ITEMS) break;
  }
  return out.sort((a, b) => a.time - b.time);
}

export function parseJsonDanmaku(raw: unknown): DanmakuItem[] {
  const out: DanmakuItem[] = [];

  // Dandanplay / danmu_api: { comments: [{ p: "time,mode,color,uid", m: "text" }] }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const list = Array.isArray(obj.comments)
      ? obj.comments
      : Array.isArray(obj.danmuku)
        ? obj.danmuku
        : Array.isArray(obj.data)
          ? obj.data
          : null;
    if (list) {
      return parseJsonDanmaku(list);
    }
    return [];
  }

  if (!Array.isArray(raw)) return [];

  for (const entry of raw) {
    if (Array.isArray(entry)) {
      // [time, mode, color, author, text]
      const time = Number(entry[0]);
      const modeVal = Number(entry[1]);
      const color = normalizeColor(entry[2]);
      const text = String(entry[4] ?? entry[3] ?? '').trim();
      if (!text || !Number.isFinite(time) || time < 0) continue;
      out.push({
        text,
        time,
        mode: modeVal === 1 || modeVal === 5 ? 1 : modeVal === 2 || modeVal === 4 ? 2 : 0,
        color,
      });
    } else if (entry && typeof entry === 'object') {
      const item = entry as Record<string, unknown>;
      if (typeof item.p === 'string' && typeof item.m === 'string') {
        const parts = item.p.split(',');
        const time = Number.parseFloat(parts[0] || '0');
        const rawMode = Number.parseInt(parts[1] || '1', 10);
        const color = normalizeColor(parts[2]);
        const text = item.m.trim();
        if (!text || !Number.isFinite(time) || time < 0) continue;
        out.push({ text, time, mode: mapBiliMode(rawMode), color });
      } else {
        const text = String(item.text ?? item.content ?? item.m ?? '').trim();
        const time = Number(item.time ?? item.t ?? 0);
        const modeRaw = Number(item.mode ?? item.type ?? 0);
        const mode: 0 | 1 | 2 =
          modeRaw === 1 || modeRaw === 5 ? 1 : modeRaw === 2 || modeRaw === 4 ? 2 : 0;
        if (!text || !Number.isFinite(time) || time < 0) continue;
        out.push({ text, time, mode, color: normalizeColor(item.color) });
      }
    }
    if (out.length >= MAX_DANMAKU_ITEMS) break;
  }

  return out.sort((a, b) => a.time - b.time);
}

class DanmakuService {
  private getApiBase(): string {
    const custom = store.getDanmakuSettings().apiBase.trim().replace(/\/+$/, '');
    return custom || DEFAULT_DANMAKU_API;
  }

  async fetchFromUrl(rawUrl: string): Promise<DanmakuItem[]> {
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('弹幕地址必须以 http:// 或 https:// 开头');
    }
    const { response } = await fetchWithSafeRedirects(trimmed, {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/xml, text/xml, application/json, */*' },
      timeoutMs: 15_000,
      allowCatNodeLocal: true,
    });
    if (!response.ok) {
      throw new Error(`拉取弹幕失败 (HTTP ${response.status})`);
    }
    const text = await response.text();
    const cleaned = text.trim();
    if (!cleaned) return [];
    if (cleaned.startsWith('<') || cleaned.includes('<d p=')) {
      return parseBilibiliXml(cleaned);
    }
    try {
      return parseJsonDanmaku(JSON.parse(cleaned));
    } catch {
      return parseBilibiliXml(cleaned);
    }
  }

  async search(keyword: string, episode?: string): Promise<DanmakuSearchAnime[]> {
    const q = keyword.trim();
    if (!q) return [];
    const base = this.getApiBase();
    const url = new URL(`${base}/api/v2/search/episodes`);
    url.searchParams.set('anime', q);
    if (episode?.trim()) {
      url.searchParams.set('episode', episode.trim());
    }

    const { response } = await fetchWithSafeRedirects(url.toString(), {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
      timeoutMs: 15_000,
      allowCatNodeLocal: false,
    });

    if (!response.ok) {
      const hint =
        base === DEFAULT_DANMAKU_API && (response.status === 401 || response.status === 403)
          ? '（官方弹弹play 接口已开启鉴权，请在设置页配置自建弹幕 API 地址，或直接粘贴 XML 弹幕链接）'
          : '';
      throw new Error(`弹幕搜索接口返回 HTTP ${response.status}${hint}`);
    }

    const data = (await response.json()) as {
      animes?: Array<{
        animeId?: number | string;
        animeTitle?: string;
        typeDescription?: string;
        episodes?: Array<{ episodeId?: number | string; episodeTitle?: string }>;
      }>;
    };

    return (data.animes ?? [])
      .filter(a => a.animeId != null && a.animeTitle)
      .map(a => ({
        animeId: String(a.animeId),
        animeTitle: String(a.animeTitle),
        typeDescription: a.typeDescription,
        episodes: (a.episodes ?? [])
          .filter(ep => ep.episodeId != null)
          .map(ep => ({
            episodeId: String(ep.episodeId),
            episodeTitle: String(ep.episodeTitle || `第 ${ep.episodeId} 集`),
          })),
      }));
  }

  async fetchByEpisodeId(episodeId: string): Promise<DanmakuItem[]> {
    const id = episodeId.trim();
    if (!id) return [];
    const base = this.getApiBase();
    const url = `${base}/api/v2/comment/${encodeURIComponent(id)}?withRelated=true`;
    return this.fetchFromUrl(url);
  }
}

export const danmakuService = new DanmakuService();
