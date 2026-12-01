import type { DanmakuItem } from '../types.js';
import { catNodeRuntime } from './catnode.js';
import { fetchWithSafeRedirects } from './proxy.js';
import { store } from './store.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// 与 Android DanmakuApi.java 保持一致的公共弹幕兜底服务
const FALLBACK_PUBLIC_API = 'https://logvardanmu.konfan.cn';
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

function downsampleUniform(items: DanmakuItem[], maxItems: number): DanmakuItem[] {
  if (items.length <= maxItems) return items;
  const step = items.length / maxItems;
  const sampled: DanmakuItem[] = [];
  for (let i = 0; i < maxItems; i++) {
    sampled.push(items[Math.floor(i * step)]);
  }
  return sampled;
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
  }
  out.sort((a, b) => a.time - b.time);
  return downsampleUniform(out, MAX_DANMAKU_ITEMS);
}

export function parseJsonDanmaku(raw: unknown): DanmakuItem[] {
  const out: DanmakuItem[] = [];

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
  }

  out.sort((a, b) => a.time - b.time);
  return downsampleUniform(out, MAX_DANMAKU_ITEMS);
}

function parseTextDanmaku(text: string): DanmakuItem[] {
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

function extractEpNum(text: string): number | null {
  const m =
    text.match(/第\s*(\d{1,4})\s*[集期话話]/) ||
    text.match(/(?:s\d{1,2}\s*)?ep?\s*(\d{1,4})(?!\d)/i) ||
    text.match(/^\s*(\d{1,4})\s*$/);
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1], 10);
  return Number.isFinite(n) ? n : null;
}

function normalizeEpisodeText(text: string): string {
  return text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

function pickBestEpisode(
  animes: DanmakuSearchAnime[],
  episodeName?: string,
): { animeTitle: string; episodeId: string; episodeTitle: string } | null {
  const epName = (episodeName || '').trim();
  const targetNum = epName ? extractEpNum(epName) : null;
  const targetNorm = epName ? normalizeEpisodeText(epName) : '';
  const targetDate = epName.match(/(20\d{2})[._-]?(0[1-9]|1[0-2])[._-]?(0[1-9]|[12]\d|3[01])/)?.[0]?.replace(/[._-]/g, '') ?? null;
  const partSuffix = epName.match(/([上中下])(\s|$)/)?.[1] ?? null;

  let firstCandidate: { animeTitle: string; episodeId: string; episodeTitle: string } | null = null;
  let numMatch: { animeTitle: string; episodeId: string; episodeTitle: string } | null = null;

  for (const anime of animes) {
    for (const ep of anime.episodes) {
      const candidate = {
        animeTitle: anime.animeTitle,
        episodeId: ep.episodeId,
        episodeTitle: ep.episodeTitle,
      };
      if (!firstCandidate) firstCandidate = candidate;
      if (!epName) return candidate;

      const titleNorm = normalizeEpisodeText(ep.episodeTitle);
      if (targetNorm && titleNorm && (titleNorm.includes(targetNorm) || targetNorm.includes(titleNorm))) {
        return candidate;
      }

      const candDate = ep.episodeTitle.match(/(20\d{2})[._-]?(0[1-9]|1[0-2])[._-]?(0[1-9]|[12]\d|3[01])/)?.[0]?.replace(/[._-]/g, '') ?? null;
      if (targetDate && candDate === targetDate) {
        if (!partSuffix || ep.episodeTitle.includes(partSuffix)) {
          return candidate;
        }
      }

      if (targetNum !== null && !numMatch) {
        const candNum = extractEpNum(ep.episodeTitle);
        if (candNum === targetNum && (!partSuffix || ep.episodeTitle.includes(partSuffix))) {
          numMatch = candidate;
        }
      }
    }
  }

  return numMatch ?? firstCandidate;
}

class DanmakuService {
  /** 按优先级返回可用的弹幕 API 列表：自定义配置 -> CatNode 内置弹幕库 -> 公共兜底服务 */
  private getApiCandidates(): Array<{ base: string; allowLocal: boolean; label: string }> {
    const out: Array<{ base: string; allowLocal: boolean; label: string }> = [];
    const custom = store.getDanmakuSettings().apiBase.trim().replace(/\/+$/, '');
    if (custom) {
      out.push({ base: custom, allowLocal: false, label: '自定义弹幕库' });
    }
    if (catNodeRuntime.baseURL) {
      out.push({ base: catNodeRuntime.baseURL, allowLocal: true, label: 'CatNode 内置弹幕库' });
    }
    if (!custom || custom !== FALLBACK_PUBLIC_API) {
      out.push({ base: FALLBACK_PUBLIC_API, allowLocal: false, label: '公共弹幕库' });
    }
    return out;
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
    return parseTextDanmaku(await response.text());
  }

  private async searchOnBase(
    base: string,
    allowLocal: boolean,
    keyword: string,
    episode?: string,
  ): Promise<DanmakuSearchAnime[]> {
    const url = new URL(`${base}/api/v2/search/episodes`);
    url.searchParams.set('anime', keyword);
    if (episode?.trim()) {
      url.searchParams.set('episode', episode.trim());
    }

    const { response } = await fetchWithSafeRedirects(url.toString(), {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
      timeoutMs: 15_000,
      allowCatNodeLocal: allowLocal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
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

  async search(keyword: string, episode?: string): Promise<DanmakuSearchAnime[]> {
    const q = keyword.trim();
    if (!q) return [];
    const candidates = this.getApiCandidates();
    let lastErr: Error | null = null;

    for (const cand of candidates) {
      try {
        const animes = await this.searchOnBase(cand.base, cand.allowLocal, q, episode);
        if (animes.length > 0) return animes;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (lastErr) {
      throw new Error(`弹幕搜索失败 (${lastErr.message})，可在设置页配置自定义弹幕 API 或手动贴 XML 链接`);
    }
    return [];
  }

  async fetchByEpisodeId(episodeId: string): Promise<DanmakuItem[]> {
    const id = episodeId.trim();
    if (!id) return [];
    const candidates = this.getApiCandidates();
    let lastErr: Error | null = null;

    for (const cand of candidates) {
      try {
        const url = `${cand.base}/api/v2/comment/${encodeURIComponent(id)}?withRelated=true&format=json`;
        const { response } = await fetchWithSafeRedirects(url, {
          method: 'GET',
          headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json, application/xml, */*' },
          timeoutMs: 15_000,
          allowCatNodeLocal: cand.allowLocal,
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const items = parseTextDanmaku(await response.text());
        if (items.length > 0) return items;
      } catch (err) {
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (lastErr) {
      throw new Error(`获取分集弹幕失败 (${lastErr.message})`);
    }
    return [];
  }

  /** 开播自动匹配弹幕：优先 CatNode 内置 /danmu/auto，回退至 /api/v2 搜索匹配 */
  async autoMatch(
    title: string,
    episode?: string,
  ): Promise<{ items: DanmakuItem[]; sourceLabel: string | null }> {
    const cleanTitle = title.replace(/[\[【(（][^\]】)）]*[\]】)）]/g, ' ').trim();
    if (!cleanTitle) return { items: [], sourceLabel: null };

    const customApi = store.getDanmakuSettings().apiBase.trim();

    // 1. 若未指定自定义弹幕 API 且 CatNode 正在运行，直接调用 CatNode 内置 /danmu/auto
    if (!customApi && catNodeRuntime.baseURL) {
      try {
        const autoUrl = new URL('/danmu/auto', catNodeRuntime.baseURL);
        autoUrl.searchParams.set('name', cleanTitle);
        if (episode?.trim()) {
          autoUrl.searchParams.set('episode', episode.trim());
        }
        const { response } = await fetchWithSafeRedirects(autoUrl.toString(), {
          method: 'GET',
          headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/xml, text/xml, application/json, */*' },
          timeoutMs: 25_000,
          allowCatNodeLocal: true,
        });
        if (response.ok) {
          const items = parseTextDanmaku(await response.text());
          if (items.length > 0) {
            return { items, sourceLabel: 'CatNode 自动匹配' };
          }
        }
      } catch {
        // 回退到 api/v2 搜索匹配
      }
    }

    // 2. 通过可用弹幕 API 搜索并匹配最接近分集
    for (const cand of this.getApiCandidates()) {
      try {
        const animes = await this.searchOnBase(cand.base, cand.allowLocal, cleanTitle);
        const picked = pickBestEpisode(animes, episode);
        if (!picked) continue;
        const url = `${cand.base}/api/v2/comment/${encodeURIComponent(picked.episodeId)}?withRelated=true&format=json`;
        const { response } = await fetchWithSafeRedirects(url, {
          method: 'GET',
          headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json, application/xml, */*' },
          timeoutMs: 15_000,
          allowCatNodeLocal: cand.allowLocal,
        });
        if (!response.ok) continue;
        const items = parseTextDanmaku(await response.text());
        if (items.length > 0) {
          return {
            items,
            sourceLabel: `${cand.label} · ${picked.episodeTitle}`,
          };
        }
      } catch {
        // 尝试下一个候选弹幕源
      }
    }

    return { items: [], sourceLabel: null };
  }
}

export const danmakuService = new DanmakuService();
