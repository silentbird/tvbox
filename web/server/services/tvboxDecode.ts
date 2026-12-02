import crypto from 'node:crypto';

export const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
export const OKHTTP_UA = 'okhttp/3.15';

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
): Promise<{ res: Response; buf: Buffer; text: string; finalUrl: string; pk?: string }> {
  const parsed = parseTvboxUrl(rawUrl);
  const headers: Record<string, string> = {
    'User-Agent': options.ua ?? BROWSER_UA,
    ...(options.headers ?? {}),
  };
  if (parsed.authorization && !headers.Authorization && !headers.authorization) {
    headers.Authorization = parsed.authorization;
  }

  const res = await fetch(parsed.fetchUrl, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(options.timeoutMs ?? 25_000),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = buf.toString('utf8');
  return {
    res,
    buf,
    text,
    finalUrl: res.url || parsed.fetchUrl,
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
  // 去掉 TVBox 配置文件里常见的整行 // / # 注释与块注释，同时保留字符串 URL 里的 https://
  return input
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map(line => {
      const trimmed = line.trim();
      if (trimmed.startsWith('//') || trimmed.startsWith('#')) {
        return '';
      }
      return line;
    })
    .join('\n')
    .replace(/^\uFEFF/, '');
}

export function tryParseLooseJson(input: string): Record<string, unknown> | null {
  const cleaned = stripJsonComments(input).trim();
  if (!cleaned) return null;
  try {
    const val = JSON.parse(cleaned);
    return val && typeof val === 'object' && !Array.isArray(val)
      ? (val as Record<string, unknown>)
      : null;
  } catch {
    // 兼容部分 TVBox JSON 尾随逗号
    try {
      const noTrailingComma = cleaned.replace(/,\s*([}\]])/g, '$1');
      const val = JSON.parse(noTrailingComma);
      return val && typeof val === 'object' && !Array.isArray(val)
        ? (val as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }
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
