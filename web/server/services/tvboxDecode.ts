import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';

export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const OKHTTP_UA = 'okhttp/3.15';

export interface ParsedTvboxLiveItem {
  name: string;
  url: string;
  epgUrl?: string;
  ua?: string;
  headers?: Record<string, string>;
}

export interface FallbackFetchResult {
  ok: boolean;
  status: number;
  buf: Buffer;
  finalUrl: string;
  headers: Record<string, string>;
}

function isIpLiteral(hostname: string): boolean {
  const clean = hostname.replace(/^\[|\]$/g, '');
  return net.isIP(clean) !== 0;
}

function decompressHttpBody(buf: Buffer, encoding?: string): Buffer {
  const enc = (encoding || '').toLowerCase().trim();
  if (!enc || enc === 'identity') return buf;
  try {
    if (enc.includes('gzip')) return zlib.gunzipSync(buf);
    if (enc.includes('br')) return zlib.brotliDecompressSync(buf);
    if (enc.includes('deflate')) return zlib.inflateSync(buf);
  } catch {
    // fallback to raw buffer if upstream header lies about encoding
  }
  return buf;
}

function requestWithIpv4(
  urlStr: string,
  headers: Record<string, string>,
  timeoutMs: number,
  redirectsLeft = 5,
): Promise<FallbackFetchResult> {
  return new Promise((resolve, reject) => {
    let target: URL;
    try {
      target = new URL(urlStr);
    } catch (err) {
      reject(err);
      return;
    }

    const isHttps = target.protocol === 'https:';
    const lib = isHttps ? https : http;
    const reqHeaders: Record<string, string> = {
      'Accept-Encoding': 'gzip, deflate, br',
      ...headers,
    };

    let settled = false;
    const finishErr = (err: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    const finishOk = (result: FallbackFetchResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };

    const req = lib.request(
      {
        protocol: target.protocol,
        hostname: target.hostname,
        port: target.port || undefined,
        path: `${target.pathname}${target.search}`,
        method: 'GET',
        headers: reqHeaders,
        family: 4,
      },
      res => {
        const status = res.statusCode ?? 0;
        const location = res.headers.location;
        if (
          location &&
          redirectsLeft > 0 &&
          (status === 301 || status === 302 || status === 303 || status === 307 || status === 308)
        ) {
          res.resume();
          const nextUrl = new URL(location, target).toString();
          clearTimeout(timer);
          settled = true;
          requestWithIpv4(nextUrl, headers, timeoutMs, redirectsLeft - 1).then(resolve, reject);
          return;
        }

        const chunks: Buffer[] = [];
        res.on('data', chunk => {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
        });
        res.on('end', () => {
          const rawBuf = Buffer.concat(chunks);
          const contentEncoding =
            typeof res.headers['content-encoding'] === 'string'
              ? res.headers['content-encoding']
              : undefined;
          const buf = decompressHttpBody(rawBuf, contentEncoding);
          const flatHeaders: Record<string, string> = {};
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') flatHeaders[k.toLowerCase()] = v;
            else if (Array.isArray(v)) flatHeaders[k.toLowerCase()] = v.join(', ');
          }
          finishOk({
            ok: status >= 200 && status < 300,
            status,
            buf,
            finalUrl: target.toString(),
            headers: flatHeaders,
          });
        });
        res.on('error', finishErr);
      },
    );

    const timer = setTimeout(() => {
      req.destroy(new Error(`请求超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    req.on('error', finishErr);
    req.end();
  });
}

/**
 * 带 IPv4 回退的 HTTP GET：
 * 优先使用 Node fetch；当网络层异常（如 Cloudflare 双栈域名走 IPv6 触发 TLS Connection reset）
 * 且目标主机为域名时，自动使用 family: 4 重试，避免影响 IPv6-only 站点。
 */
export async function fetchBufferWithIpv4Fallback(
  urlStr: string,
  options: {
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {},
): Promise<FallbackFetchResult> {
  const timeoutMs = options.timeoutMs ?? 15_000;
  const headers = options.headers ?? {};

  try {
    const res = await fetch(urlStr, {
      headers,
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const buf = Buffer.from(await res.arrayBuffer());
    const flatHeaders: Record<string, string> = {};
    res.headers.forEach((v, k) => {
      flatHeaders[k.toLowerCase()] = v;
    });
    return {
      ok: res.ok,
      status: res.status,
      buf,
      finalUrl: res.url || urlStr,
      headers: flatHeaders,
    };
  } catch (primaryErr) {
    let shouldFallbackIpv4 = false;
    try {
      const u = new URL(urlStr);
      if ((u.protocol === 'http:' || u.protocol === 'https:') && !isIpLiteral(u.hostname)) {
        shouldFallbackIpv4 = true;
      }
    } catch {
      shouldFallbackIpv4 = false;
    }

    if (!shouldFallbackIpv4) {
      throw primaryErr;
    }

    try {
      return await requestWithIpv4(urlStr, headers, timeoutMs);
    } catch {
      throw primaryErr;
    }
  }
}

export interface ParsedTvboxUrl {
  /** 去掉 ;pk; 后缀的原始地址 */
  cleanUrl: string;
  /** 可直接传给 Node fetch 的无凭据 URL */
  fetchUrl: string;
  /** 如果原 URL 含有 ;pk;<key>，则提取出的 AES key */
  pk?: string;
  /** 从 user:pass@host 提取出的 Basic Authorization 头 */
  authorization?: string;
}

export function parseTvboxUrl(raw: string): ParsedTvboxUrl {
  let trimmed = raw.trim();
  let pk: string | undefined;
  const pkIdx = trimmed.indexOf(';pk;');
  if (pkIdx >= 0) {
    pk = trimmed.slice(pkIdx + 4).trim() || undefined;
    trimmed = trimmed.slice(0, pkIdx).trim();
  }
  if (!/^https?:\/\//i.test(trimmed)) {
    trimmed = `https://${trimmed}`;
  }
  const cleanUrl = trimmed;
  try {
    const u = new URL(cleanUrl);
    let authorization: string | undefined;
    if (u.username || u.password) {
      const user = decodeURIComponent(u.username);
      const pass = decodeURIComponent(u.password);
      authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
      u.username = '';
      u.password = '';
    }
    return {
      cleanUrl,
      fetchUrl: u.toString(),
      pk,
      authorization,
    };
  } catch {
    return { cleanUrl, fetchUrl: cleanUrl, pk };
  }
}

export async function fetchAuthSafe(
  rawUrl: string,
  options: {
    ua?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
  } = {},
): Promise<{
  res: { ok: boolean; status: number };
  buf: Buffer;
  text: string;
  finalUrl: string;
  pk?: string;
}> {
  const parsed = parseTvboxUrl(rawUrl);
  const headers: Record<string, string> = {
    'User-Agent': options.ua ?? BROWSER_UA,
    ...(options.headers ?? {}),
  };
  if (parsed.authorization && !headers.Authorization && !headers.authorization) {
    headers.Authorization = parsed.authorization;
  }

  const fetched = await fetchBufferWithIpv4Fallback(parsed.fetchUrl, {
    headers,
    timeoutMs: options.timeoutMs ?? 25_000,
  });
  const text = fetched.buf.toString('utf8');
  return {
    res: { ok: fetched.ok, status: fetched.status },
    buf: fetched.buf,
    text,
    finalUrl: fetched.finalUrl || parsed.fetchUrl,
    pk: parsed.pk,
  };
}

export function isConfigCenterHTML(content: string): boolean {
  const trimmed = content.trim();
  return (
    (trimmed.startsWith('<!DOCTYPE html>') || trimmed.startsWith('<html') || trimmed.startsWith('<!doctype html>')) &&
    trimmed.includes('/full-config') &&
    trimmed.includes('/website')
  );
}

export function isGenericHtml(content: string): boolean {
  const trimmed = content.trim().toLowerCase();
  return (
    trimmed.startsWith('<!doctype html') ||
    trimmed.startsWith('<html') ||
    (trimmed.includes('<head') && trimmed.includes('<body'))
  );
}

export function isCatNodeBundle(content: string): boolean {
  const trimmed = content.trim();
  return trimmed.startsWith('globalThis.websiteBundle') || content.includes('catServerFactory');
}

function rightPad(s: string, ch: string, len: number): string {
  const trimmed = s.trim();
  return trimmed.length >= len ? trimmed.slice(0, len) : trimmed + ch.repeat(len - trimmed.length);
}

export function stripJsonComments(input: string): string {
  // 去掉 TVBox 配置文件里常见的 // / /* */ 注释与整行 # 注释，同时保留字符串字面量内的 https:// 等内容
  const source = input.replace(/^\uFEFF/, '');
  let out = '';
  let inString = false;
  let escaped = false;
  let lineStart = true;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    const next = source[i + 1];

    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      lineStart = false;
      out += ch;
      continue;
    }

    if (ch === '/' && next === '/') {
      while (i < source.length && source[i] !== '\n') i++;
      if (i < source.length && source[i] === '\n') {
        out += '\n';
        lineStart = true;
      }
      continue;
    }

    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i++;
      }
      i++; // skip '/'
      continue;
    }

    if (lineStart && ch === '#') {
      while (i < source.length && source[i] !== '\n') i++;
      if (i < source.length && source[i] === '\n') {
        out += '\n';
        lineStart = true;
      }
      continue;
    }

    if (ch === '\n') {
      lineStart = true;
    } else if (ch !== ' ' && ch !== '\t' && ch !== '\r') {
      lineStart = false;
    }
    out += ch;
  }

  return out;
}

export function escapeControlCharsInJsonStrings(input: string, fixInvalidEscapes = false): string {
  // 兼容部分 TVBox 配置与站点接口在字符串值内直接写裸换行/制表符（如 "优\n酷"、多行简介）及非法转义（如 \'）
  let out = '';
  let inString = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    const code = ch.charCodeAt(0);

    if (!inString) {
      if (ch === '"') inString = true;
      out += ch;
      continue;
    }

    if (ch === '\\') {
      const next = input[i + 1];
      if (next === undefined) {
        out += '\\\\';
        continue;
      }
      if (next === '\r' || next === '\n') {
        if (next === '\r' && input[i + 2] === '\n') i += 2;
        else i += 1;
        out += '\\n';
        continue;
      }
      const isValidEscape =
        next === '"' ||
        next === '\\' ||
        next === '/' ||
        next === 'b' ||
        next === 'f' ||
        next === 'n' ||
        next === 'r' ||
        next === 't' ||
        (next === 'u' && /^[0-9a-fA-F]{4}$/.test(input.slice(i + 2, i + 6)));
      if (!fixInvalidEscapes || isValidEscape) {
        out += ch + next;
      } else {
        out += '\\\\' + next;
      }
      i += 1;
      continue;
    }

    if (ch === '"') {
      inString = false;
      out += ch;
      continue;
    }

    if (code < 0x20) {
      if (ch === '\r') {
        if (input[i + 1] === '\n') continue;
        out += '\\r';
      } else if (ch === '\n') {
        out += '\\n';
      } else if (ch === '\t') {
        out += '\\t';
      }
      continue;
    }

    out += ch;
  }

  return out;
}

function parseJsonObjectCandidate(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const attempts = [
    () => raw,
    () => raw.replace(/,\s*([}\]])/g, '$1'),
    () => escapeControlCharsInJsonStrings(raw, false).replace(/,\s*([}\]])/g, '$1'),
    () => escapeControlCharsInJsonStrings(raw, true).replace(/,\s*([}\]])/g, '$1'),
  ];
  for (const build of attempts) {
    try {
      const val = JSON.parse(build());
      if (val && typeof val === 'object' && !Array.isArray(val)) {
        return val as Record<string, unknown>;
      }
    } catch {
      // try next strategy
    }
  }
  return null;
}

export function tryParseLooseJson(input: string): Record<string, unknown> | null {
  const cleaned = stripJsonComments(input).trim();
  if (!cleaned) return null;
  const direct = parseJsonObjectCandidate(cleaned);
  if (direct) return direct;

  // 兼容免费托管空间在 JSON 前后注入的 HTML 广告片段（如 fh4u.org 尾部 <div>）
  const firstBrace = cleaned.indexOf('{');
  const lastBrace = cleaned.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace && (firstBrace > 0 || lastBrace < cleaned.length - 1)) {
    return parseJsonObjectCandidate(cleaned.slice(firstBrace, lastBrace + 1));
  }
  return null;
}

function tryDecodeBase64Stego(buf: Buffer): string | null {
  const latin = buf.toString('latin1');
  // 优先匹配标准 8 位字母数字 + **
  const marker = latin.match(/[A-Za-z0-9]{8}\*\*/);
  const idx = marker?.index !== undefined ? marker.index + 10 : latin.indexOf('**') >= 0 ? latin.indexOf('**') + 2 : -1;
  if (idx < 0) return null;
  const b64 = latin.slice(idx).trim();
  if (b64.length < 20) return null;
  try {
    const decoded = Buffer.from(b64, 'base64').toString('utf8').trim();
    if (decoded.includes('{') && (decoded.includes('sites') || decoded.includes('urls') || decoded.includes('spider'))) {
      return decoded;
    }
  } catch {
    // ignore
  }
  return null;
}

function tryDecode2423Aes(rawText: string): string | null {
  const compact = rawText.replace(/\s+/g, '');
  if (!compact.startsWith('2423') || !compact.includes('2324') || compact.length < 40) {
    return null;
  }
  try {
    const sepIdx = compact.indexOf('2324');
    const dataHex = compact.slice(sepIdx + 4, compact.length - 26);
    const decodedHeader = Buffer.from(compact, 'hex').toString('utf8').toLowerCase();
    const keyStart = decodedHeader.indexOf('$#');
    const keyEnd = decodedHeader.indexOf('#$');
    if (keyStart < 0 || keyEnd <= keyStart + 2) return null;
    const key = rightPad(decodedHeader.slice(keyStart + 2, keyEnd), '0', 16);
    const iv = rightPad(decodedHeader.slice(-13), '0', 16);
    const decipher = crypto.createDecipheriv('aes-128-cbc', Buffer.from(key, 'utf8'), Buffer.from(iv, 'utf8'));
    decipher.setAutoPadding(true);
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

function tryDecodePkEcb(rawText: string, pk?: string): string | null {
  if (!pk) return null;
  const compact = rawText.replace(/\s+/g, '');
  if (!/^[0-9a-fA-F]+$/.test(compact) || compact.length < 32) return null;
  try {
    const key = rightPad(pk, '0', 16);
    const decipher = crypto.createDecipheriv('aes-128-ecb', Buffer.from(key, 'utf8'), null);
    decipher.setAutoPadding(true);
    return Buffer.concat([decipher.update(Buffer.from(compact, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    return null;
  }
}

export function decodeTvboxConfig(buf: Buffer, pk?: string): { text: string; encoding: string } {
  const utf8 = buf.toString('utf8');

  // 1) 明文 JSON
  if (tryParseLooseJson(utf8)) {
    return { text: utf8, encoding: 'plain' };
  }

  // 2) Base64 隐写（如饭太硬 **Base64）
  const stego = tryDecodeBase64Stego(buf);
  if (stego && tryParseLooseJson(stego)) {
    return { text: stego, encoding: 'base64-stego' };
  }

  // 3) 2423...2324... AES-128-CBC（如肥猫）
  const aes2423 = tryDecode2423Aes(utf8);
  if (aes2423 && tryParseLooseJson(aes2423)) {
    return { text: aes2423, encoding: 'aes-2423' };
  }

  // 4) ;pk; AES-128-ECB
  const pkDec = tryDecodePkEcb(utf8, pk);
  if (pkDec && tryParseLooseJson(pkDec)) {
    return { text: pkDec, encoding: 'aes-pk' };
  }

  return { text: utf8, encoding: 'raw' };
}

/**
 * 兼容 TVBox 源站的智能拉取：
 * 1. 自动剥离 BasicAuth 凭据和 ;pk; 密钥
 * 2. 若浏览器 UA 拉取失败或返回非配置中心的 HTML 导航页，自动回退 okhttp/3.15 重试
 */
export async function fetchTvboxResource(
  rawUrl: string,
  timeoutMs = 25_000,
): Promise<{
  buf: Buffer;
  text: string;
  finalUrl: string;
  pk?: string;
  usedUa: string;
}> {
  let firstErr: unknown = null;
  try {
    const first = await fetchAuthSafe(rawUrl, { ua: BROWSER_UA, timeoutMs });
    if (first.res.ok) {
      // 如果拿到的是配置中心 HTML、CatNode 包，或者能直接解出 JSON，则直接返回
      if (
        isConfigCenterHTML(first.text) ||
        isCatNodeBundle(first.text) ||
        decodeTvboxConfig(first.buf, first.pk).encoding !== 'raw'
      ) {
        return {
          buf: first.buf,
          text: first.text,
          finalUrl: first.finalUrl,
          pk: first.pk,
          usedUa: BROWSER_UA,
        };
      }
      // 否则如果拿到普通 HTML 导航页（如王二小/饭太硬/肥猫），回退 okhttp UA 再拉一次
      if (isGenericHtml(first.text)) {
        const retry = await fetchAuthSafe(rawUrl, { ua: OKHTTP_UA, timeoutMs });
        if (retry.res.ok) {
          return {
            buf: retry.buf,
            text: retry.text,
            finalUrl: retry.finalUrl,
            pk: retry.pk,
            usedUa: OKHTTP_UA,
          };
        }
      }
      return {
        buf: first.buf,
        text: first.text,
        finalUrl: first.finalUrl,
        pk: first.pk,
        usedUa: BROWSER_UA,
      };
    }
    firstErr = new Error(`HTTP ${first.res.status}`);
  } catch (err) {
    firstErr = err;
  }

  // 首次请求非 200 或网络异常，尝试 okhttp UA 兜底
  try {
    const fallback = await fetchAuthSafe(rawUrl, { ua: OKHTTP_UA, timeoutMs });
    if (fallback.res.ok) {
      return {
        buf: fallback.buf,
        text: fallback.text,
        finalUrl: fallback.finalUrl,
        pk: fallback.pk,
        usedUa: OKHTTP_UA,
      };
    }
    throw new Error(`下载配置失败 (HTTP ${fallback.res.status})`);
  } catch (err) {
    const msg =
      err instanceof Error
        ? err.message
        : firstErr instanceof Error
          ? firstErr.message
          : String(err);
    throw new Error(`下载配置失败: ${msg}`);
  }
}

export function resolveRelativeUrl(raw: string, baseUrl: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('./') || trimmed.startsWith('../') || trimmed.startsWith('/')) {
    try {
      return new URL(trimmed, baseUrl).toString();
    } catch {
      return trimmed;
    }
  }
  return trimmed;
}

export function parseTvboxLivesList(raw: unknown, sourceUrl: string): ParsedTvboxLiveItem[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedTvboxLiveItem[] = [];
  const seen = new Set<string>();

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const rawUrl = typeof obj.url === 'string' ? obj.url.trim() : '';
    if (rawUrl) {
      const resolvedUrl =
        rawUrl.startsWith('./') || rawUrl.startsWith('../') || rawUrl.startsWith('/')
          ? resolveRelativeUrl(rawUrl, sourceUrl)
          : rawUrl;
      if (/^https?:\/\//i.test(resolvedUrl) && !seen.has(resolvedUrl)) {
        seen.add(resolvedUrl);
        const epgRaw = typeof obj.epg === 'string' ? obj.epg.trim() : '';
        const epgUrl =
          epgRaw && /^https?:\/\//i.test(epgRaw) && !epgRaw.includes('{') ? epgRaw : undefined;
        let headers: Record<string, string> | undefined;
        const rawHeaders = obj.header ?? obj.headers;
        if (rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders)) {
          const collected: Record<string, string> = {};
          for (const [k, v] of Object.entries(rawHeaders as Record<string, unknown>)) {
            if (typeof v === 'string' && v.trim()) {
              collected[k] = v.trim();
            }
          }
          if (Object.keys(collected).length > 0) headers = collected;
        }
        out.push({
          name: String(obj.name ?? obj.group ?? 'TVBox 直播源').trim().slice(0, 60) || 'TVBox 直播源',
          url: resolvedUrl,
          epgUrl,
          ua: typeof obj.ua === 'string' && obj.ua.trim() ? obj.ua.trim().slice(0, 200) : undefined,
          headers,
        });
      }
      continue;
    }

    // Legacy TVBox lives format: { group: "redirect", channels: [{ name, urls: ["proxy://do=live&type=txt&ext=<base64>"] }] }
    if (Array.isArray(obj.channels)) {
      for (const ch of obj.channels as Array<Record<string, unknown>>) {
        const urls = Array.isArray(ch?.urls) ? ch.urls : [];
        for (const u of urls) {
          if (typeof u !== 'string') continue;
          const m = u.match(/[?&]ext=([^&]+)/i);
          if (!m) continue;
          try {
            const decoded = Buffer.from(decodeURIComponent(m[1]), 'base64').toString('utf8').trim();
            if (/^https?:\/\//i.test(decoded) && !seen.has(decoded)) {
              seen.add(decoded);
              out.push({
                name: String(ch.name ?? obj.group ?? 'TVBox 直播源').trim().slice(0, 60) || 'TVBox 直播源',
                url: decoded,
              });
            }
          } catch {
            // ignore
          }
        }
      }
    }
  }
  return out;
}

export function normalizeEndpointKey(raw: string): string {
  try {
    const u = new URL(raw.trim());
    const host = u.host.toLowerCase();
    const pathname = u.pathname.replace(/\/+$/, '') || '/';
    // 去掉常见的默认无害参数，保留决定站点语义的参数
    const params = new URLSearchParams(u.search);
    if (params.get('ac') === 'list') params.delete('ac');
    const qs = params.toString();
    return `${host}${pathname}${qs ? `?${qs}` : ''}`;
  } catch {
    return raw.trim().toLowerCase();
  }
}
