import crypto from 'node:crypto';

const MIXIN_KEY_ENC_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35,
  27, 43, 5, 49, 33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13,
  37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4,
  22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

export function md5(text: string): string {
  return crypto.createHash('md5').update(text).digest('hex');
}

export interface WbiImgKeys {
  img_url?: string;
  sub_url?: string;
}

export function signWbi(
  params: Record<string, string | number | undefined>,
  images?: WbiImgKeys,
  now = Date.now(),
): string {
  const extract = (raw?: string): string => {
    if (!raw) return '';
    try {
      const last = new URL(raw).pathname.split('/').at(-1) || '';
      return last.split('.')[0] || '';
    } catch {
      return '';
    }
  };
  const key = extract(images?.img_url) + extract(images?.sub_url);
  if (key.length !== 64) {
    throw new Error('B 站 WBI 签名信息暂不可用');
  }
  const mixinKey = MIXIN_KEY_ENC_TAB.map(i => key[i]).join('').slice(0, 32);
  const wts = String(Math.round(now / 1000));
  const merged: Record<string, string> = { wts };
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) {
      merged[k] = String(v);
    }
  }
  const query = Object.keys(merged)
    .sort()
    .map(k => `${encodeURIComponent(k)}=${encodeURIComponent(merged[k].replace(/[!'()*]/g, ''))}`)
    .join('&');
  const wRid = md5(query + mixinKey);
  return `${query}&w_rid=${wRid}`;
}

export function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<em[^>]*>|<\/em>/gi, '');
}

/** 从文本指定位置解析一个完整 JSON 对象/数组/字符串（移植自 FreeCast jsonAt） */
export function jsonAt(text: string, start: number): unknown {
  let idx = start;
  while (idx < text.length && /\s/.test(text[idx])) idx++;
  const first = text[idx];
  if (first !== '{' && first !== '[' && first !== '"') return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = idx; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (escaped) {
        escaped = false;
      } else if (c === '\\') {
        escaped = true;
      } else if (c === '"') {
        quoted = false;
        if (first === '"') {
          try {
            return JSON.parse(text.slice(idx, i + 1));
          } catch {
            return null;
          }
        }
      }
      continue;
    }
    if (c === '"') {
      quoted = true;
    } else if (c === '{' || c === '[') {
      depth++;
    } else if (c === '}' || c === ']') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(idx, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function namedJson(text: string, key: string): unknown {
  const re = new RegExp(`(?:"${key}"|\\b${key})\\s*[:=]\\s*`);
  const match = re.exec(text);
  return match ? jsonAt(text, match.index + match[0].length) : null;
}

export function normalizeHttpsUrl(raw?: string | null): string {
  if (!raw || typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    const normalized = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
    const u = new URL(normalized);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.protocol = 'https:';
    return u.href;
  } catch {
    return '';
  }
}
