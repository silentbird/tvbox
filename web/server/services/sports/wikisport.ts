import { parseWikisportHlsUrl } from '../../shared/wikisport.js';
import { fetchWithSafeRedirects } from '../proxy.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const WIKISPORT_CODE_MESSAGES: Record<number, string> = {
  5000: '获取直播源失败',
  5001: '比赛尚未开始',
  5002: '获取直播源失败',
  5003: '比赛已经结束',
  5004: '比赛状态异常',
  5101: '主播暂时不在线',
  5403: '源站系统错误',
  5404: '当前直播暂不可用',
  5410: '页面已过期，请刷新重试',
  5413: '此路信号暂时不可用',
  5503: '获取直播源失败',
  5555: '受版权限制，当前地区无法观看此信号',
};

export interface WikispotStreamsResult {
  ok: boolean;
  code?: number;
  title?: string;
  streams: Array<{ name: string; token: string }>;
  error?: string;
}

export interface WikispotResolvedPlayResult {
  ok: boolean;
  urls: string[];
  expires?: number;
  channel?: string;
  error?: string;
}

export interface WikispotCachedSignalEntry {
  urls: string[];
  expires?: number;
  browseUrl?: string;
  title?: string;
  channel?: string;
  cachedAt: number;
  validUntil: number;
}

const STREAM_CACHE_MAX_TTL_MS = 10 * 60_000;
const PLAY_CACHE_MAX_TTL_MS = 5 * 60_000;
const EXPIRY_SAFETY_MARGIN_MS = 90_000;

const cachedSignalByRawId = new Map<string, WikispotCachedSignalEntry>();
const cachedPlayByUrl = new Map<string, { res: WikispotResolvedPlayResult; validUntil: number }>();
const inflightPlayByUrl = new Map<string, Promise<WikispotResolvedPlayResult>>();

function computeValidUntil(now: number, maxTtlMs: number, expires?: number): number {
  const defaultUntil = now + maxTtlMs;
  if (typeof expires !== 'number' || !Number.isFinite(expires) || expires <= 0) {
    return defaultUntil;
  }
  const expiresMs = expires < 1e12 ? expires * 1000 : expires;
  const safeExpires = expiresMs - EXPIRY_SAFETY_MARGIN_MS;
  if (safeExpires <= now + 15_000) {
    return now + Math.min(30_000, maxTtlMs);
  }
  return Math.min(defaultUntil, safeExpires);
}

export function getCachedWikisportSignal(rawId: string): WikispotCachedSignalEntry | null {
  const key = rawId.trim();
  if (!key) return null;
  const hit = cachedSignalByRawId.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.validUntil || hit.urls.length === 0) {
    cachedSignalByRawId.delete(key);
    return null;
  }
  return hit;
}

export function setCachedWikisportSignal(
  rawId: string,
  input: {
    urls: string[];
    expires?: number;
    browseUrl?: string;
    title?: string;
    channel?: string;
  },
): void {
  const key = rawId.trim();
  const safeUrls = (input.urls || []).filter(u => isSafePublicHttpsUrl(u)).slice(0, 4);
  if (!key || safeUrls.length === 0) return;
  const now = Date.now();
  cachedSignalByRawId.set(key, {
    urls: safeUrls,
    expires: input.expires,
    browseUrl:
      typeof input.browseUrl === 'string' && isSafePublicHttpsUrl(input.browseUrl)
        ? input.browseUrl
        : undefined,
    title: typeof input.title === 'string' ? input.title.slice(0, 200) : undefined,
    channel: typeof input.channel === 'string' ? input.channel.slice(0, 80) : undefined,
    cachedAt: now,
    validUntil: computeValidUntil(now, STREAM_CACHE_MAX_TTL_MS, input.expires),
  });
  if (cachedSignalByRawId.size > 400) {
    for (const [k, v] of cachedSignalByRawId) {
      if (v.validUntil <= now || cachedSignalByRawId.size > 300) {
        cachedSignalByRawId.delete(k);
      }
    }
  }
}

export function invalidateCachedWikisportSignal(rawId?: string): void {
  if (rawId) {
    cachedSignalByRawId.delete(rawId.trim());
    return;
  }
  cachedSignalByRawId.clear();
}

function hostAllowed(hostname: string, suffixes: string[]): boolean {
  const host = hostname.toLowerCase();
  return suffixes.some(suffix => host === suffix || host.endsWith(`.${suffix}`));
}

function decodeHtmlAttr(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function isSafePublicHttpsUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost')) {
      return false;
    }
    if (/^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) || /^172\.(1[6-9]|2\d|3[01])\./.test(host)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchWikisportText(
  rawUrl: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    referer?: string;
  } = {},
): Promise<{ status: number; text: string; finalUrl: string }> {
  const headers: Record<string, string> = {
    'user-agent': BROWSER_UA,
    accept: 'text/html,application/json,application/xhtml+xml,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
    ...options.headers,
  };
  if (options.referer) headers.referer = options.referer;
  const { response, finalUrl } = await fetchWithSafeRedirects(rawUrl, {
    method: options.method || 'GET',
    headers,
    body: options.body,
    timeoutMs: 8_000,
    allowCatNodeLocal: false,
  });
  const text = await response.text();
  if (text.length > 1024 * 1024) {
    throw new Error('上游页面内容过大');
  }
  return { status: response.status, text, finalUrl };
}

export async function fetchWikisportStreams(input: {
  apiUrl: string;
  token: string;
  cc?: string;
  sf?: boolean;
}): Promise<WikispotStreamsResult> {
  let apiUrl: URL;
  try {
    apiUrl = new URL(String(input.apiUrl || ''));
  } catch {
    return { ok: false, streams: [], error: '无效的 wikisport 接口地址' };
  }
  if (apiUrl.protocol !== 'https:' || !hostAllowed(apiUrl.hostname, ['wikisport.cc'])) {
    return { ok: false, streams: [], error: '不支持的 wikisport 接口域名' };
  }

  const token = String(input.token || '').trim();
  if (!token || token.length > 4096) {
    return { ok: false, streams: [], error: '无效的 wikisport 页面令牌' };
  }

  const body = new URLSearchParams({
    api: 'stream',
    token,
    cc: String(input.cc || '').trim().slice(0, 8),
    sf: input.sf === false ? '0' : '1',
  }).toString();

  try {
    const { status, text } = await fetchWikisportText(apiUrl.toString(), {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        accept: 'application/json, text/javascript, */*; q=0.01',
        origin: 'https://wikisport.cc',
        referer: 'https://wikisport.cc/',
        'x-requested-with': 'XMLHttpRequest',
      },
      body,
    });

    type WikisportApiResponse = {
      code?: number;
      title?: string;
      streams?: Array<{ name?: string; token?: string }>;
    };
    let data: WikisportApiResponse | null = null;
    try {
      data = JSON.parse(text) as WikisportApiResponse;
    } catch {
      data = null;
    }
    if (!data) {
      return {
        ok: false,
        streams: [],
        error: status >= 400 ? `wikisport 接口 HTTP ${status}` : 'wikisport 接口返回异常',
      };
    }

    const code = typeof data.code === 'number' ? data.code : undefined;
    const streams = Array.isArray(data.streams)
      ? data.streams
          .filter(s => s && typeof s.token === 'string' && s.token.trim())
          .slice(0, 12)
          .map((s, idx) => ({
            name: String(s.name || `线路 ${idx + 1}`),
            token: String(s.token).trim(),
          }))
      : [];

    if (streams.length === 0) {
      return {
        ok: false,
        code,
        streams: [],
        error:
          (code !== undefined ? WIKISPORT_CODE_MESSAGES[code] : undefined) ||
          (code !== undefined ? `wikisport 未返回可用直播源 (code ${code})` : 'wikisport 未返回可用直播源'),
      };
    }

    return {
      ok: true,
      code,
      title: typeof data.title === 'string' ? data.title : undefined,
      streams,
    };
  } catch (err) {
    return {
      ok: false,
      streams: [],
      error: err instanceof Error ? err.message : 'wikisport 接口请求失败',
    };
  }
}

function extractM3u8Urls(text: string): string[] {
  const normalized = text
    .replace(/\\\//g, '/')
    .replace(/\\u0026/gi, '&')
    .replace(/&amp;/g, '&');
  const re = /https?:\/\/[^"'\s<>\\]+?\.m3u8(?:\?[^"'\s<>\\]*)?/gi;
  const found = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(normalized)) !== null) {
    const url = m[0];
    if (isSafePublicHttpsUrl(url)) found.add(url);
  }
  return Array.from(found).slice(0, 4);
}

function parseLuvasConfig(text: string): { urls: string[]; expires?: number; channel?: string } | null {
  const match = /const\s+CONFIG\s*=\s*(\{[\s\S]*?\})\s*;\s*<\/script>/i.exec(text);
  if (!match) return null;
  try {
    const cfg = JSON.parse(match[1]) as { urls?: unknown; expires?: unknown; channel?: unknown };
    const urls = Array.isArray(cfg.urls)
      ? cfg.urls.filter((u): u is string => typeof u === 'string' && isSafePublicHttpsUrl(u))
      : [];
    return {
      urls: Array.from(new Set(urls)),
      expires: typeof cfg.expires === 'number' ? cfg.expires : undefined,
      channel: typeof cfg.channel === 'string' ? cfg.channel : undefined,
    };
  } catch {
    return null;
  }
}

export async function resolveWikisportPlayUrl(
  playUrlInput: string,
  meta?: { rawId?: string; browseUrl?: string; title?: string },
): Promise<WikispotResolvedPlayResult> {
  // 直链由观看端校验后写缓存，服务端不代取媒体。
  const direct = parseWikisportHlsUrl(playUrlInput);
  if (direct) return { ok: true, urls: [direct] };

  let current: URL;
  try {
    current = new URL(String(playUrlInput || ''));
  } catch {
    return { ok: false, urls: [], error: '无效的播放地址' };
  }
  if (current.protocol !== 'https:' || !hostAllowed(current.hostname, ['wikisport.info', 'luvas.click'])) {
    return { ok: false, urls: [], error: '不支持的播放源域名' };
  }

  const cacheKey = current.toString();
  const cached = cachedPlayByUrl.get(cacheKey);
  if (cached && Date.now() < cached.validUntil && cached.res.ok && cached.res.urls.length > 0) {
    if (meta?.rawId) {
      setCachedWikisportSignal(meta.rawId, {
        urls: cached.res.urls,
        expires: cached.res.expires,
        browseUrl: meta.browseUrl,
        title: meta.title,
        channel: cached.res.channel,
      });
    }
    return cached.res;
  }

  const existing = inflightPlayByUrl.get(cacheKey);
  if (existing) {
    const res = await existing;
    if (res.ok && meta?.rawId) {
      setCachedWikisportSignal(meta.rawId, {
        urls: res.urls,
        expires: res.expires,
        browseUrl: meta.browseUrl,
        title: meta.title,
        channel: res.channel,
      });
    }
    return res;
  }

  const task = (async (): Promise<WikispotResolvedPlayResult> => {
    const visited = new Set<string>();
    let referer = 'https://wikisport.cc/';
    let hopUrl = current;
    for (let hop = 0; hop < 3; hop++) {
      const href = hopUrl.toString();
      if (visited.has(href)) break;
      visited.add(href);

      let page: { status: number; text: string; finalUrl: string };
      try {
        page = await fetchWikisportText(href, { referer });
      } catch (err) {
        return {
          ok: false,
          urls: [],
          error: err instanceof Error ? err.message : '拉取 wikisport 播放页失败',
        };
      }
      if (page.status >= 400) {
        return { ok: false, urls: [], error: `wikisport 播放页 HTTP ${page.status}` };
      }

      const config = parseLuvasConfig(page.text);
      if (config && config.urls.length > 0) {
        const result: WikispotResolvedPlayResult = {
          ok: true,
          urls: config.urls.slice(0, 4),
          expires: config.expires,
          channel: config.channel,
        };
        const now = Date.now();
        cachedPlayByUrl.set(cacheKey, {
          res: result,
          validUntil: computeValidUntil(now, PLAY_CACHE_MAX_TTL_MS, result.expires),
        });
        return result;
      }

      const directUrls = extractM3u8Urls(page.text);
      if (directUrls.length > 0) {
        const result: WikispotResolvedPlayResult = { ok: true, urls: directUrls };
        cachedPlayByUrl.set(cacheKey, {
          res: result,
          validUntil: Date.now() + PLAY_CACHE_MAX_TTL_MS,
        });
        return result;
      }

      const iframeMatch = /<iframe[^>]+src\s*=\s*["']([^"']+)["']/i.exec(page.text);
      if (!iframeMatch) break;
      let next: URL;
      try {
        next = new URL(decodeHtmlAttr(iframeMatch[1]), page.finalUrl);
      } catch {
        break;
      }
      if (next.protocol !== 'https:' || !hostAllowed(next.hostname, ['luvas.click'])) break;
      referer = page.finalUrl;
      hopUrl = next;
    }

    return { ok: false, urls: [], error: '未能从播放页提取到 HLS 直播流' };
  })().finally(() => {
    inflightPlayByUrl.delete(cacheKey);
  });

  inflightPlayByUrl.set(cacheKey, task);
  const res = await task;
  if (res.ok && meta?.rawId) {
    setCachedWikisportSignal(meta.rawId, {
      urls: res.urls,
      expires: res.expires,
      browseUrl: meta.browseUrl,
      title: meta.title,
      channel: res.channel,
    });
  }
  return res;
}
