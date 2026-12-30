import { lookup } from 'node:dns/promises';
import { request as http } from 'node:http';
import { request as https } from 'node:https';
import { promisify } from 'node:util';
import { brotliDecompress, gunzip, inflate } from 'node:zlib';
import ipaddr from 'ipaddr.js';
import iconv from 'iconv-lite';

export function isReadingAddress(address: string) {
  return ipaddr.isValid(address) && ipaddr.process(address).range() === 'unicast';
}

interface RequestOptions {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  charset?: string;
}

export async function decodeSourceBody(bytes: Buffer, encoding: string | undefined, maxOutputLength: number) {
  switch (encoding?.trim().toLowerCase()) {
    case undefined: case 'identity': return bytes;
    case 'gzip': return promisify(gunzip)(bytes, { maxOutputLength });
    case 'br': return promisify(brotliDecompress)(bytes, { maxOutputLength });
    case 'deflate': return promisify(inflate)(bytes, { maxOutputLength });
    default: throw Error('不支持此源的压缩格式');
  }
}

// Resolve and pin each hop. Source code never gets the browser's cookies or a general-purpose proxy.
export async function sourceRequest(input: string, options: RequestOptions = {}, image = false, redirects = 3): Promise<{ status: number; type: string; bytes: Buffer; url: string; body: string }> {
  const url = new URL(input);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port || input.length > 8192) {
    throw Error('仅支持公网 HTTP(S) 地址和默认端口');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const { address, family } = await lookup(host, { order: 'ipv4first' });
  if (!isReadingAddress(address)) throw Error('不允许访问内网地址');
  const headers: Record<string, string> = { 'user-agent': 'Mozilla/5.0 (compatible; CineBoxReader/1.0)' };
  for (const [key, value] of Object.entries(options.headers || {})) {
    if (/^(accept|accept-language|user-agent|referer|origin|content-type|x-requested-with)$/i.test(key) &&
        typeof value === 'string' && value.length <= 2048) headers[key.toLowerCase()] = value;
  }
  const post = options.method?.toUpperCase() === 'POST';
  if (post) headers['content-type'] ??= 'application/x-www-form-urlencoded';
  const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const req = (url.protocol === 'https:' ? https : http)(url, {
      method: post ? 'POST' : 'GET', headers, agent: false, family,
      lookup: (_name, _opts, done) => done(null, address, family),
      signal: AbortSignal.timeout(image ? 15000 : 7000),
    }, resolve);
    req.on('error', reject);
    req.end(post ? String(options.body ?? '').slice(0, 65536) : undefined);
  });
  const status = response.statusCode || 0;
  if ([301, 302, 303, 307, 308].includes(status) && response.headers.location && redirects) {
    response.destroy();
    return sourceRequest(new URL(response.headers.location, url).href,
      [307, 308].includes(status) ? options : { headers, charset: options.charset }, image, redirects - 1);
  }
  const type = response.headers['content-type'] || '';
  const limit = (image ? 14 : 4) * 1024 * 1024;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of response) {
    size += part.length;
    if (size > limit) throw Error('源站响应过大');
    chunks.push(part);
  }
  const bytes = await decodeSourceBody(Buffer.concat(chunks), response.headers['content-encoding'], limit);
  if (image && (!/^image\/(?:png|jpeg|webp|gif|avif)\b/i.test(type) || !bytes.length || status !== 200)) throw Error('图片加载失败');
  const charset = options.charset || /charset=["']?([\w-]+)/i.exec(type + ' ' + bytes.toString('ascii', 0, 1024))?.[1];
  return { status, type, bytes, url: url.href, body: image ? '' : iconv.decode(bytes, charset && iconv.encodingExists(charset) ? charset : 'utf8') };
}

/**
 * Checks whether an HTTPS image CDN serves the resource with no Referer (browser `referrerPolicy="no-referrer"`)
 * and whether it grants CORS read access. Destroys the response immediately after reading headers to save bandwidth.
 */
export async function probeDirectImageHeader(
  input: string,
  origin = 'https://tv.flyo.fun',
  redirects = 2,
): Promise<{ directOk: boolean; directCors: boolean }> {
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || input.length > 8192) {
      return { directOk: false, directCors: false };
    }
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const { address, family } = await lookup(host, { order: 'ipv4first' });
    if (!isReadingAddress(address)) return { directOk: false, directCors: false };
    const response = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
      const req = https(url, {
        method: 'GET',
        agent: false,
        family,
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
          accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
          origin,
        },
        lookup: (_name, _opts, done) => done(null, address, family),
        signal: AbortSignal.timeout(5000),
      }, resolve);
      req.on('error', reject);
      req.end();
    });
    const status = response.statusCode || 0;
    const location = response.headers.location;
    const contentType = String(response.headers['content-type'] || '');
    const acao = String(response.headers['access-control-allow-origin'] || '').trim();
    response.destroy();
    if ([301, 302, 303, 307, 308].includes(status) && location && redirects > 0) {
      return probeDirectImageHeader(new URL(location, url).href, origin, redirects - 1);
    }
    const directOk = status === 200 && /^image\/(?:png|jpeg|webp|gif|avif)\b/i.test(contentType);
    const directCors = directOk && (acao === '*' || acao === origin);
    return { directOk, directCors };
  } catch {
    return { directOk: false, directCors: false };
  }
}
