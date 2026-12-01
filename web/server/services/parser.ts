import type { ParseBean } from '../types.js';
import { configService } from './config.js';
import { fetchWithSafeRedirects } from './proxy.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface ResolvedParseResult {
  url: string;
  header?: Record<string, string>;
  parseName: string;
}

function buildParseRequestUrl(parseUrl: string, targetVideoUrl: string): string {
  const encoded = encodeURIComponent(targetVideoUrl);
  if (parseUrl.includes('{url}')) {
    return parseUrl.replaceAll('{url}', encoded);
  }
  if (parseUrl.endsWith('=') || parseUrl.endsWith('?') || parseUrl.endsWith('&')) {
    return `${parseUrl}${encoded}`;
  }
  const sep = parseUrl.includes('?') ? '&' : '?';
  return `${parseUrl}${sep}url=${encoded}`;
}

function parseExtFlags(ext?: Record<string, unknown>): string[] {
  if (!ext) return [];
  const raw = ext.flag;
  if (Array.isArray(raw)) {
    return raw.map(v => String(v).toLowerCase());
  }
  if (typeof raw === 'string') {
    return raw
      .split(/[,|]/)
      .map(s => s.trim().toLowerCase())
      .filter(Boolean);
  }
  return [];
}

function parseExtHeaders(ext?: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  if (!ext || !ext.header || typeof ext.header !== 'object' || Array.isArray(ext.header)) {
    return out;
  }
  for (const [k, v] of Object.entries(ext.header as Record<string, unknown>)) {
    if (v != null) out[k] = String(v);
  }
  return out;
}

function extractVideoUrlFromJson(data: unknown): { url: string; header?: Record<string, string> } | null {
  if (!data || typeof data !== 'object') return null;
  const obj = data as Record<string, unknown>;
  const nested = obj.data && typeof obj.data === 'object' ? (obj.data as Record<string, unknown>) : null;
  const rawUrl =
    (typeof obj.url === 'string' && obj.url) ||
    (typeof nested?.url === 'string' && nested.url) ||
    '';
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;

  let header: Record<string, string> | undefined;
  const rawHeader = obj.header ?? obj.headers ?? nested?.header ?? nested?.headers;
  if (rawHeader && typeof rawHeader === 'object' && !Array.isArray(rawHeader)) {
    header = {};
    for (const [k, v] of Object.entries(rawHeader as Record<string, unknown>)) {
      if (v != null) header[k] = String(v);
    }
  } else if (typeof obj['user-agent'] === 'string' || typeof obj.Referer === 'string') {
    header = {};
    if (typeof obj['user-agent'] === 'string') header['User-Agent'] = obj['user-agent'];
    if (typeof obj.Referer === 'string') header.Referer = obj.Referer;
  }

  return { url: trimmed, header };
}

class ParserService {
  getJsonParses(): ParseBean[] {
    return configService
      .getParses()
      .filter(p => (p.type === 1 || p.type === 2 || p.type === 3) && /^https?:\/\//i.test(p.url));
  }

  private async trySingleParse(
    parser: ParseBean,
    rawVideoUrl: string,
  ): Promise<ResolvedParseResult> {
    const reqUrl = buildParseRequestUrl(parser.url, rawVideoUrl);
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: 'application/json, text/plain, */*',
      ...parseExtHeaders(parser.ext),
    };

    const { response } = await fetchWithSafeRedirects(reqUrl, {
      method: 'GET',
      headers,
      timeoutMs: 8_000,
      allowCatNodeLocal: false,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    const text = await response.text();
    const json = JSON.parse(text) as unknown;
    const extracted = extractVideoUrlFromJson(json);
    if (!extracted) {
      throw new Error('解析接口未返回有效视频地址');
    }
    return {
      url: extracted.url,
      header: extracted.header,
      parseName: parser.name,
    };
  }

  async resolveWithParses(
    rawVideoUrl: string,
    options?: { flag?: string; parseName?: string; sitePlayUrl?: string },
  ): Promise<ResolvedParseResult | null> {
    const candidates: ParseBean[] = [];

    if (options?.sitePlayUrl && /^https?:\/\//i.test(options.sitePlayUrl)) {
      candidates.push({
        name: '站点内置解析',
        type: 1,
        url: options.sitePlayUrl,
      });
    }

    const configParses = this.getJsonParses();
    if (options?.parseName) {
      const picked = configParses.find(p => p.name === options.parseName);
      if (!picked) {
        throw new Error(`未找到解析接口: ${options.parseName}`);
      }
      return this.trySingleParse(picked, rawVideoUrl);
    }

    const flagLower = (options?.flag || '').toLowerCase();
    const prioritized = [...configParses].sort((a, b) => {
      const aMatch = flagLower && parseExtFlags(a.ext).some(f => flagLower.includes(f)) ? 1 : 0;
      const bMatch = flagLower && parseExtFlags(b.ext).some(f => flagLower.includes(f)) ? 1 : 0;
      return bMatch - aMatch;
    });

    candidates.push(...prioritized);
    if (candidates.length === 0) return null;

    // 并发竞速前 6 个候选 JSON 解析接口，取最快返回有效视频直链的那个
    const batch = candidates.slice(0, 6);
    try {
      return await Promise.any(batch.map(p => this.trySingleParse(p, rawVideoUrl)));
    } catch {
      return null;
    }
  }
}

export const parserService = new ParserService();
