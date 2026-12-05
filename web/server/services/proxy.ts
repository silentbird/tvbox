import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SubtitleInfo } from '../types.js';
import { catNodeRuntime } from './catnode.js';
import { jarBridgeService } from './jarBridge.js';

export type StreamKindHint = 'auto' | 'hls' | 'flv' | 'dash';

export interface PlaySession {
  id: string;
  url: string;
  headers: Record<string, string>;
  format?: string;
  subs: SubtitleInfo[];
  createdAt: number;
  expiresAt: number;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SESSION_TTL_MS = 6 * 60 * 60 * 1000; // 6 小时
const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_REDIRECTS = 5;

/**
 * 百度 P2SP CDN (baidupcs.com) 拒绝无 Range 或开放式 Range (bytes=0-)，
 * 必须携带明确结束字节 (bytes=start-(size-1)) 才返回 206。
 */
function rewriteBoundedRangeForUrl(targetUrl: string, range?: string): string | undefined {
  if (!/^https?:\/\/[^/]*baidupcs\.com\//i.test(targetUrl)) return range;
  let totalSize = 0;
  try {
    const sizeStr = new URL(targetUrl).searchParams.get('size');
    totalSize = sizeStr ? Number.parseInt(sizeStr, 10) : 0;
  } catch {
    totalSize = 0;
  }
  if (!Number.isFinite(totalSize) || totalSize <= 0) return range;

  if (!range) {
    return `bytes=0-${totalSize - 1}`;
  }
  const openMatch = range.trim().match(/^bytes=(\d+)-$/i);
  if (openMatch) {
    const start = Number.parseInt(openMatch[1], 10);
    if (Number.isFinite(start) && start >= 0 && start < totalSize) {
      return `bytes=${start}-${totalSize - 1}`;
    }
  }
  return range;
}

function isPrivateIPv4(ip: string): boolean {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (parts[2] === 0 || parts[2] === 2)) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedIp(rawIp: string): boolean {
  const ip = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '');
  const version = net.isIP(ip);
  if (version === 4) {
    return isPrivateIPv4(ip);
  }
  if (version === 6) {
    if (ip === '::' || ip === '::1') return true;
    // IPv4-mapped IPv6 ::ffff:a.b.c.d or ::ffff:xxxx:xxxx
    const mappedV4 = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedV4) {
      return isPrivateIPv4(mappedV4[1]);
    }
    const mappedHex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = Number.parseInt(mappedHex[1], 16);
      const lo = Number.parseInt(mappedHex[2], 16);
      const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateIPv4(v4);
    }
    // Unique local fc00::/7 (fc.. or fd..), link-local fe80::/10 (fe80..febf), multicast ff00::/8
    if (/^(fc|fd|ff)/.test(ip)) return true;
    if (/^fe[89ab]/.test(ip)) return true;
    return false;
  }
  return true;
}

function isAllowedCatNodeLocalUrl(parsed: URL): boolean {
  if (parsed.protocol === 'http:') {
    const port = catNodeRuntime.port;
    const host = parsed.hostname.toLowerCase();
    if (port && (host === '127.0.0.1' || host === 'localhost') && Number(parsed.port) === port) {
      return true;
    }
  }
  const bridgeOrigin = jarBridgeService.getTrustedBridgeOrigin();
  if (
    bridgeOrigin &&
    parsed.origin === bridgeOrigin &&
    (parsed.pathname.startsWith('/proxy') || parsed.pathname.startsWith('/emu-proxy/'))
  ) {
    return true;
  }
  return false;
}

export class SsrfBlockedError extends Error {
  constructor(message = '禁止访问内网或本地地址') {
    super(message);
    this.name = 'SsrfBlockedError';
  }
}

async function assertSafeTargetUrl(rawUrl: string, allowCatNodeLocal: boolean): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('无效的 URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http/https 协议');
  }

  if (allowCatNodeLocal && isAllowedCatNodeLocalUrl(parsed)) {
    return parsed;
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
    throw new SsrfBlockedError();
  }

  if (net.isIP(host)) {
    if (isBlockedIp(host)) {
      throw new SsrfBlockedError();
    }
    return parsed;
  }

  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.lookup(host, { all: true });
  } catch {
    throw new Error(`域名解析失败: ${host}`);
  }
  if (addresses.length === 0 || addresses.some(a => isBlockedIp(a.address))) {
    throw new SsrfBlockedError();
  }
  return parsed;
}

export async function fetchWithSafeRedirects(
  rawUrl: string,
  options: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
    allowCatNodeLocal: boolean;
  },
): Promise<{ response: Response; finalUrl: string }> {
  let currentUrl = rawUrl;
  let method = options.method;
  let body = options.body;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertSafeTargetUrl(currentUrl, options.allowCatNodeLocal);
    const res = await fetch(currentUrl, {
      method,
      headers: options.headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(options.timeoutMs),
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (location) {
        try {
          await res.body?.cancel();
        } catch {
          // ignore
        }
        if ((res.status === 301 || res.status === 302 || res.status === 303) && method.toUpperCase() === 'POST') {
          method = 'GET';
          body = undefined;
        }
        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }
    }

    return { response: res, finalUrl: currentUrl };
  }
  throw new Error('上游重定向次数过多');
}

async function readResponseWithLimit(res: Response, maxBytes: number): Promise<Buffer | null> {
  const lenHeader = res.headers.get('content-length');
  if (lenHeader) {
    const declared = Number(lenHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      try {
        await res.body?.cancel();
      } catch {
        // ignore
      }
      return null;
    }
  }
  if (!res.body) return Buffer.alloc(0);

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total);
}

class ProxyService {
  private sessions = new Map<string, PlaySession>();

  constructor() {
    setInterval(() => this.cleanup(), 15 * 60 * 1000).unref();
  }

  createSession(input: {
    url: string;
    headers?: Record<string, string>;
    format?: string;
    subs?: SubtitleInfo[];
  }): PlaySession {
    const id = crypto.randomBytes(12).toString('hex');
    const now = Date.now();
    const session: PlaySession = {
      id,
      url: input.url,
      headers: input.headers ?? {},
      format: input.format,
      subs: input.subs ?? [],
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    };
    this.sessions.set(id, session);
    return session;
  }

  getSession(id: string): PlaySession | undefined {
    const session = this.sessions.get(id);
    if (!session) return undefined;
    if (session.expiresAt < Date.now()) {
      this.sessions.delete(id);
      return undefined;
    }
    // 滑动续期
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    return session;
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [id, session] of this.sessions.entries()) {
      if (session.expiresAt < now) {
        this.sessions.delete(id);
      }
    }
  }

  buildUpstreamHeaders(
    baseHeaders: Record<string, string>,
    reqRange?: string,
  ): Record<string, string> {
    const out: Record<string, string> = {};
    let hasUA = false;
    for (const [k, v] of Object.entries(baseHeaders)) {
      const lower = k.toLowerCase();
      if (lower === 'host' || lower === 'content-length' || lower === 'connection') continue;
      if (lower === 'user-agent') hasUA = true;
      out[k] = v;
    }
    if (!hasUA) {
      out['User-Agent'] = DEFAULT_UA;
    }
    if (reqRange) {
      out.Range = reqRange;
    }
    return out;
  }

  /** 纯字符串推断流媒体类型（不发起任何上游网络请求，零服务器流量） */
  detectStreamTypeByUrl(url: string, format?: string): StreamKindHint {
    const fmt = (format || '').toLowerCase();
    if (fmt.includes('dash') || fmt.includes('mpd')) return 'dash';
    if (fmt.includes('hls') || fmt.includes('m3u8') || fmt.includes('mpegurl')) return 'hls';
    if (fmt.includes('flv')) return 'flv';

    const cleanPath = url.split('?')[0].toLowerCase();
    if (cleanPath.endsWith('.mpd') || cleanPath.includes('/proxy/mpd/') || cleanPath.includes('/mpd/')) {
      return 'dash';
    }
    if (cleanPath.endsWith('.m3u8')) return 'hls';
    if (cleanPath.endsWith('.flv')) return 'flv';
    return 'auto';
  }

  /** 对没有明显扩展名的播放地址做轻量嗅探，识别无 .m3u8 后缀的 HLS / FLV / DASH 流 */
  async detectStreamType(session: PlaySession): Promise<StreamKindHint> {
    const fmt = (session.format || '').toLowerCase();
    if (fmt.includes('dash') || fmt.includes('mpd')) return 'dash';
    if (fmt.includes('hls') || fmt.includes('m3u8') || fmt.includes('mpegurl')) return 'hls';
    if (fmt.includes('flv')) return 'flv';

    const cleanPath = session.url.split('?')[0].toLowerCase();
    if (cleanPath.endsWith('.mpd') || cleanPath.includes('/proxy/mpd/') || cleanPath.includes('/mpd/')) {
      return 'dash';
    }
    if (cleanPath.endsWith('.m3u8')) return 'hls';
    if (cleanPath.endsWith('.flv')) return 'flv';
    if (/\.(mp4|mkv|webm|mov|m4v|avi|ts)$/.test(cleanPath)) return 'auto';

    try {
      const headers = this.buildUpstreamHeaders(session.headers, 'bytes=0-511');
      const { response, finalUrl } = await fetchWithSafeRedirects(session.url, {
        method: 'GET',
        headers,
        timeoutMs: 4_000,
        allowCatNodeLocal: true,
      });

      const finalClean = finalUrl.split('?')[0].toLowerCase();
      const ct = (response.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('dash+xml') || finalClean.endsWith('.mpd') || finalClean.includes('/mpd/')) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        return 'dash';
      }
      if (ct.includes('mpegurl') || finalClean.endsWith('.m3u8')) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        return 'hls';
      }
      if (ct.includes('x-flv') || ct.includes('video/flv') || finalClean.endsWith('.flv')) {
        try {
          await response.body?.cancel();
        } catch {
          // ignore
        }
        return 'flv';
      }

      if (response.ok && response.body) {
        const reader = response.body.getReader();
        const { value } = await reader.read();
        try {
          await reader.cancel();
        } catch {
          // ignore
        }
        if (value && value.byteLength > 0) {
          const head = Buffer.from(value.slice(0, 256)).toString('utf8').trimStart();
          if (head.startsWith('#EXTM3U')) return 'hls';
          if (head.includes('<MPD') || (head.startsWith('<?xml') && head.includes('MPD'))) {
            return 'dash';
          }
          if (value.byteLength >= 3 && value[0] === 0x46 && value[1] === 0x4c && value[2] === 0x56) {
            return 'flv';
          }
        }
      }
    } catch {
      // 探测失败不影响正常起播
    }

    return 'auto';
  }

  rewriteM3u8(content: string, baseUrl: string, sessionId: string, routePrefix = '/api/proxy/stream'): string {
    const toProxy = (rawRef: string): string => {
      try {
        const absolute = new URL(rawRef.trim(), baseUrl).toString();
        return `${routePrefix}/${sessionId}?u=${encodeURIComponent(absolute)}`;
      } catch {
        return rawRef;
      }
    };

    return content
      .split(/\r?\n/)
      .map(line => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          // 重写 #EXT-X-KEY / #EXT-X-MAP / #EXT-X-MEDIA 里的 URI="..."
          return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${toProxy(uri)}"`);
        }
        return toProxy(trimmed);
      })
      .join('\n');
  }

  async proxyStream(
    req: FastifyRequest<{ Params: { sessionId: string }; Querystring: { u?: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { sessionId } = req.params;
    const session = this.getSession(sessionId);
    if (!session) {
      reply.code(404).send({ error: '播放会话不存在或已过期，请重新打开' });
      return;
    }

    const targetUrl = req.query.u ? req.query.u : session.url;
    if (!/^https?:\/\//i.test(targetUrl)) {
      reply.code(400).send({ error: '无效的流地址' });
      return;
    }

    const rawRange = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const range = rewriteBoundedRangeForUrl(targetUrl, rawRange);
    const headers = this.buildUpstreamHeaders(session.headers, range);

    let upstream: Response;
    let finalUrl: string;
    try {
      const result = await fetchWithSafeRedirects(targetUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        timeoutMs: 25_000,
        allowCatNodeLocal: true,
      });
      upstream = result.response;
      finalUrl = result.finalUrl;
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        reply.code(403).send({ error: err.message });
        return;
      }
      const cause = err instanceof Error ? (err as Error & { cause?: { code?: string; message?: string } }).cause : undefined;
      const detail = cause?.code || cause?.message || (err instanceof Error ? err.message : '连接上游失败');
      reply.code(502).send({
        error: `上游视频源拒绝连接或超时 (${detail})，该线路可能屏蔽了服务端请求或已失效`,
      });
      return;
    }

    const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
    const looksLikeM3u8 =
      contentType.toLowerCase().includes('mpegurl') ||
      finalUrl.toLowerCase().split('?')[0].endsWith('.m3u8');

    if (looksLikeM3u8 && upstream.ok && req.method !== 'HEAD') {
      const text = await upstream.text();
      if (text.trimStart().startsWith('#EXTM3U')) {
        const rewritten = this.rewriteM3u8(text, finalUrl, sessionId);
        reply
          .code(200)
          .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
          .header('Cache-Control', 'no-cache')
          .send(rewritten);
        return;
      }
      reply.code(upstream.status).header('Content-Type', contentType).send(text);
      return;
    }

    const syntheticFullRange = !rawRange && Boolean(range) && upstream.status === 206;
    reply.code(syntheticFullRange ? 200 : upstream.status);
    const passthroughHeaders = [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'etag',
      'last-modified',
    ];
    for (const h of passthroughHeaders) {
      if (syntheticFullRange && h === 'content-range') continue;
      const val = upstream.headers.get(h);
      if (val) reply.header(h, val);
    }
    reply.header('Cache-Control', 'private, max-age=300');

    if (req.method === 'HEAD' || !upstream.body) {
      reply.send();
      return;
    }

    // Web ReadableStream -> Node Readable
    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
    req.raw.on('close', () => {
      nodeStream.destroy();
    });
    return reply.send(nodeStream);
  }

  /**
   * 直播长流专用代理：仅在建立上游连接/等待响应头阶段设超时，
   * 响应头返回后立即清除超时，避免 HTTP-FLV 持续直播流被 AbortSignal.timeout 在 25s 掐断。
   */
  async proxyLiveStream(
    req: FastifyRequest<{ Params: { sessionId: string }; Querystring: { u?: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const { sessionId } = req.params;
    const session = this.getSession(sessionId);
    if (!session) {
      reply.code(404).send({ error: '直播代理会话不存在或已过期，请刷新重连' });
      return;
    }

    const targetUrl = req.query.u ? req.query.u : session.url;
    if (!/^https?:\/\//i.test(targetUrl)) {
      reply.code(400).send({ error: '无效的直播流地址' });
      return;
    }

    const headers = this.buildUpstreamHeaders(session.headers);
    const controller = new AbortController();
    req.raw.on('close', () => {
      controller.abort();
    });

    let currentUrl = targetUrl;
    let upstream: Response | null = null;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        await assertSafeTargetUrl(currentUrl, false);
        const connectTimer = setTimeout(() => controller.abort(), 18_000);
        let res: Response;
        try {
          res = await fetch(currentUrl, {
            method: req.method === 'HEAD' ? 'HEAD' : 'GET',
            headers,
            redirect: 'manual',
            signal: controller.signal,
          });
        } finally {
          clearTimeout(connectTimer);
        }

        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (loc) {
            try {
              await res.body?.cancel();
            } catch {
              // ignore
            }
            currentUrl = new URL(loc, currentUrl).toString();
            continue;
          }
        }
        upstream = res;
        break;
      }
      if (!upstream) {
        throw new Error('直播源重定向次数过多');
      }
    } catch (err) {
      if (req.raw.destroyed) return;
      if (err instanceof SsrfBlockedError) {
        reply.code(403).send({ error: err.message });
        return;
      }
      reply.code(502).send({
        error: `连接直播源失败: ${err instanceof Error ? err.message : '未知错误'}`,
      });
      return;
    }

    const contentType = upstream.headers.get('content-type') ?? 'video/x-flv';
    const looksLikeM3u8 =
      contentType.toLowerCase().includes('mpegurl') ||
      currentUrl.toLowerCase().split('?')[0].endsWith('.m3u8');

    if (looksLikeM3u8 && upstream.ok && req.method !== 'HEAD') {
      const text = await upstream.text();
      if (text.trimStart().startsWith('#EXTM3U')) {
        const rewritten = this.rewriteM3u8(text, currentUrl, sessionId, '/api/proxy/live');
        reply
          .code(200)
          .header('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8')
          .header('Cache-Control', 'no-cache, no-store')
          .send(rewritten);
        return;
      }
      reply.code(upstream.status).header('Content-Type', contentType).send(text);
      return;
    }

    reply.code(upstream.status);
    reply.header('Content-Type', contentType);
    reply.header('Cache-Control', 'no-cache, no-store');
    reply.header('X-Accel-Buffering', 'no');

    if (req.method === 'HEAD' || !upstream.body) {
      reply.send();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as import('node:stream/web').ReadableStream);
    req.raw.on('close', () => {
      nodeStream.destroy();
    });
    return reply.send(nodeStream);
  }

  async proxySubtitle(
    req: FastifyRequest<{ Params: { sessionId: string; index: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const session = this.getSession(req.params.sessionId);
    const idx = Number(req.params.index);
    if (!session || !Number.isInteger(idx) || idx < 0 || idx >= session.subs.length) {
      reply.code(404).send({ error: '字幕不存在' });
      return;
    }
    const sub = session.subs[idx];
    try {
      const { response: upstream } = await fetchWithSafeRedirects(sub.url, {
        method: 'GET',
        headers: this.buildUpstreamHeaders(session.headers),
        timeoutMs: 20_000,
        allowCatNodeLocal: true,
      });
      if (!upstream.ok) {
        reply.code(upstream.status).send({ error: `获取字幕失败 (${upstream.status})` });
        return;
      }
      const buf = await readResponseWithLimit(upstream, MAX_IMAGE_BYTES);
      if (!buf) {
        reply.code(413).send({ error: '字幕文件过大' });
        return;
      }
      const ct = upstream.headers.get('content-type') || 'text/plain; charset=utf-8';
      reply.header('Content-Type', ct).header('Cache-Control', 'private, max-age=3600').send(buf);
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        reply.code(403).send({ error: err.message });
        return;
      }
      reply.code(502).send({ error: err instanceof Error ? err.message : '获取字幕失败' });
    }
  }

  async proxyImage(
    req: FastifyRequest<{ Querystring: { url?: string } }>,
    reply: FastifyReply,
  ): Promise<void> {
    const rawUrl = req.query.url;
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      reply.code(400).send({ error: '无效图片地址' });
      return;
    }

    const headers: Record<string, string> = { 'User-Agent': DEFAULT_UA };
    if (rawUrl.includes('doubanio.com') || rawUrl.includes('douban.com')) {
      headers.Referer = 'https://movie.douban.com/';
    } else if (rawUrl.includes('douyinpic.com')) {
      headers.Referer = 'https://live.douyin.com/';
    }

    try {
      const { response: upstream } = await fetchWithSafeRedirects(rawUrl, {
        method: 'GET',
        headers,
        timeoutMs: 15_000,
        allowCatNodeLocal: false,
      });
      if (!upstream.ok) {
        reply.code(upstream.status).send();
        return;
      }
      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      if (!ct.toLowerCase().startsWith('image/')) {
        reply.code(415).send();
        return;
      }
      const buf = await readResponseWithLimit(upstream, MAX_IMAGE_BYTES);
      if (!buf) {
        reply.code(413).send({ error: '图片体积超过限制' });
        return;
      }
      reply
        .header('Content-Type', ct)
        .header('Cache-Control', 'public, max-age=86400')
        .send(buf);
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        reply.code(403).send({ error: err.message });
        return;
      }
      reply.code(502).send();
    }
  }
}

export const proxyService = new ProxyService();
