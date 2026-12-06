import QRCode from 'qrcode';
import { resilientFetch } from './http.js';

const BILI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function unescapeCmdCurl(input: string): string {
  return input
    .replace(/\^\r?\n/g, ' ')
    .replace(/\^([\\"&|%<>^])/g, '$1')
    .replace(/\\"/g, '"');
}

function cleanCookieString(raw: string): string {
  return raw
    .replace(/^['"`]+|['"`]+$/g, '')
    .replace(/\r?\n/g, ' ')
    .replace(/\s*;\s*/g, '; ')
    .replace(/^;\s*|;\s*$/g, '')
    .trim();
}

/**
 * 智能提取 Cookie 字符串：
 * - 支持直接粘贴 `k=v; k2=v2`
 * - 支持粘贴 `cookie: k=v; ...` / `Cookie: ...` 请求头
 * - 支持粘贴 Chrome / Edge / Firefox 的 `Copy as cURL`（bash / cmd）整段命令
 */
export function extractCookieHeader(rawInput: string): string {
  const raw = rawInput.trim();
  if (!raw) return '';

  // 1) Copy as cURL (bash / cmd / PowerShell)
  if (/^\s*curl(?:\.exe)?\s+/i.test(raw)) {
    const normalized = unescapeCmdCurl(raw).replace(/\\\r?\n/g, ' ');
    const patterns = [
      /(?:^|\s)(?:-b|--cookie)\s+'([^']+)'/i,
      /(?:^|\s)(?:-b|--cookie)\s+"([^"]+)"/i,
      /(?:^|\s)(?:-H|--header)\s+'cookie\s*:\s*([^']+)'/i,
      /(?:^|\s)(?:-H|--header)\s+"cookie\s*:\s*([^"]+)"/i,
    ];
    for (const re of patterns) {
      const m = normalized.match(re);
      if (m?.[1]) {
        const extracted = cleanCookieString(m[1]);
        if (extracted) return extracted;
      }
    }
  }

  // 2) 多行请求头或单行 `cookie: ...`
  const headerMatch = raw.match(/(?:^|\r?\n)\s*cookie\s*:\s*([^\r\n]+)/i);
  if (headerMatch?.[1]) {
    return cleanCookieString(headerMatch[1]);
  }

  // 3) 直接粘贴的 Cookie 串
  return cleanCookieString(raw);
}

export interface BilibiliQrGenerateResult {
  qrcodeKey: string;
  url: string;
  qrImageDataUrl: string;
}

export interface BilibiliQrPollResult {
  status: 'waiting' | 'scanned' | 'expired' | 'confirmed';
  message: string;
  cookie?: string;
}

export async function generateBilibiliQrLogin(): Promise<BilibiliQrGenerateResult> {
  const res = await resilientFetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', {
    headers: {
      'User-Agent': BILI_UA,
      Referer: 'https://www.bilibili.com/',
      Origin: 'https://www.bilibili.com',
    },
    timeoutMs: 8_000,
  });
  if (res.status !== 200) {
    throw new Error(`获取 B 站登录二维码失败 (HTTP ${res.status})`);
  }
  const json = (await res.json()) as {
    code?: number;
    message?: string;
    data?: { url?: string; qrcode_key?: string };
  };
  const url = json.data?.url?.trim() || '';
  const qrcodeKey = json.data?.qrcode_key?.trim() || '';
  if (json.code !== 0 || !url || !qrcodeKey) {
    throw new Error(json.message || 'B 站登录二维码生成失败');
  }
  const qrImageDataUrl = await QRCode.toDataURL(url, {
    width: 220,
    margin: 2,
    color: { dark: '#111827', light: '#ffffff' },
  });
  return { qrcodeKey, url, qrImageDataUrl };
}

function parseSetCookieHeaders(header: string | string[] | undefined): Map<string, string> {
  const map = new Map<string, string>();
  const list = Array.isArray(header) ? header : header ? [header] : [];
  for (const item of list) {
    const first = item.split(';')[0]?.trim();
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    const key = first.slice(0, eq).trim();
    const val = first.slice(eq + 1).trim();
    if (key && val) map.set(key, val);
  }
  return map;
}

async function fetchBilibiliBuvid(): Promise<{ buvid3?: string; buvid4?: string }> {
  try {
    const res = await resilientFetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: {
        'User-Agent': BILI_UA,
        Referer: 'https://live.bilibili.com/',
      },
      timeoutMs: 5_000,
    });
    if (res.status !== 200) return {};
    const json = (await res.json()) as {
      code?: number;
      data?: { b_3?: string; b_4?: string };
    };
    if (json.code !== 0) return {};
    return {
      buvid3: json.data?.b_3?.trim() || undefined,
      buvid4: json.data?.b_4?.trim() || undefined,
    };
  } catch {
    return {};
  }
}

export async function pollBilibiliQrLogin(qrcodeKey: string): Promise<BilibiliQrPollResult> {
  const key = qrcodeKey.trim();
  if (!key || !/^[a-zA-Z0-9_-]{8,128}$/.test(key)) {
    throw new Error('无效的二维码标识');
  }

  const res = await resilientFetch(
    `https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${encodeURIComponent(key)}`,
    {
      headers: {
        'User-Agent': BILI_UA,
        Referer: 'https://www.bilibili.com/',
        Origin: 'https://www.bilibili.com',
      },
      timeoutMs: 8_000,
    },
  );
  if (res.status !== 200) {
    throw new Error(`查询扫码状态失败 (HTTP ${res.status})`);
  }
  const json = (await res.json()) as {
    code?: number;
    message?: string;
    data?: {
      code?: number;
      message?: string;
      url?: string;
    };
  };
  if (json.code !== 0 || !json.data) {
    throw new Error(json.message || '查询 B 站扫码状态失败');
  }

  const stateCode = Number(json.data.code);
  if (stateCode === 86101) {
    return { status: 'waiting', message: '请使用哔哩哔哩 App 扫描二维码' };
  }
  if (stateCode === 86090) {
    return { status: 'scanned', message: '已扫码，请在手机上点击确认登录' };
  }
  if (stateCode === 86038) {
    return { status: 'expired', message: '二维码已过期，请重新获取' };
  }
  if (stateCode !== 0) {
    return { status: 'waiting', message: json.data.message || `等待扫码 (${stateCode})` };
  }

  // 登录成功：合并 Set-Cookie + 回调 URL 参数 + buvid3/buvid4
  const cookies = parseSetCookieHeaders(res.headers['set-cookie']);
  if (json.data.url) {
    try {
      const parsed = new URL(json.data.url);
      for (const k of ['DedeUserID', 'DedeUserID__ckMd5', 'SESSDATA', 'bili_jct', 'sid']) {
        const v = parsed.searchParams.get(k);
        if (v && !cookies.has(k)) cookies.set(k, v);
      }
    } catch {
      // ignore
    }
  }

  const spi = await fetchBilibiliBuvid();
  if (spi.buvid3 && !cookies.has('buvid3')) cookies.set('buvid3', spi.buvid3);
  if (spi.buvid4 && !cookies.has('buvid4')) cookies.set('buvid4', spi.buvid4);

  const cookieStr = [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  if (!cookies.has('SESSDATA') || !cookieStr) {
    throw new Error('扫码登录完成，但未返回有效的 SESSDATA');
  }

  return {
    status: 'confirmed',
    message: 'B 站登录成功，已自动保存 Cookie',
    cookie: cookieStr,
  };
}
