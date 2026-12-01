import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { SubtitleInfo } from '../types.js';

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

  rewriteM3u8(content: string, baseUrl: string, sessionId: string): string {
    const toProxy = (rawRef: string): string => {
      try {
        const absolute = new URL(rawRef.trim(), baseUrl).toString();
        return `/api/proxy/stream/${sessionId}?u=${encodeURIComponent(absolute)}`;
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

    const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const headers = this.buildUpstreamHeaders(session.headers, range);

    let upstream: Response;
    try {
      upstream = await fetch(targetUrl, {
        method: req.method === 'HEAD' ? 'HEAD' : 'GET',
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(25_000),
      });
    } catch (err) {
      const cause = err instanceof Error ? (err as Error & { cause?: { code?: string; message?: string } }).cause : undefined;
      const detail = cause?.code || cause?.message || (err instanceof Error ? err.message : '连接上游失败');
      reply.code(502).send({
        error: `上游视频源拒绝连接或超时 (${detail})，该线路可能屏蔽了服务端请求或已失效`,
      });
      return;
    }

    const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
    const finalUrl = upstream.url || targetUrl;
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

    reply.code(upstream.status);
    const passthroughHeaders = [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'etag',
      'last-modified',
    ];
    for (const h of passthroughHeaders) {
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
    const upstream = await fetch(sub.url, {
      headers: this.buildUpstreamHeaders(session.headers),
      redirect: 'follow',
      signal: AbortSignal.timeout(20_000),
    });
    if (!upstream.ok) {
      reply.code(upstream.status).send({ error: `获取字幕失败 (${upstream.status})` });
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    const ct = upstream.headers.get('content-type') || 'text/plain; charset=utf-8';
    reply.header('Content-Type', ct).header('Cache-Control', 'private, max-age=3600').send(buf);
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
    }

    try {
      const upstream = await fetch(rawUrl, {
        headers,
        redirect: 'follow',
        signal: AbortSignal.timeout(15_000),
      });
      if (!upstream.ok) {
        reply.code(upstream.status).send();
        return;
      }
      const ct = upstream.headers.get('content-type') || 'image/jpeg';
      if (!ct.startsWith('image/')) {
        reply.code(415).send();
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      reply
        .header('Content-Type', ct)
        .header('Cache-Control', 'public, max-age=86400')
        .send(buf);
    } catch {
      reply.code(502).send();
    }
  }
}

export const proxyService = new ProxyService();
