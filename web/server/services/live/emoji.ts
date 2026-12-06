import type { LiveDanmakuSegment } from './types.js';

const DESKTOP_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/** 允许通过 /api/live/emoji 代理的四家直播平台官方表情图床域名白名单 */
const ALLOWED_EMOJI_HOST_SUFFIXES = [
  // Bilibili
  'hdslb.com',
  // Douyin / ByteDance
  'douyinpic.com',
  'douyinstatic.com',
  'byteimg.com',
  'bytedance.com',
  'ibytedtos.com',
  'bytecdn.cn',
  'snssdk.com',
  'pstatp.com',
  // Douyu
  'douyucdn.cn',
  'douyu.com',
  // Huya
  'msstatic.com',
  'huya.com',
];

export interface EmojiEntry {
  alt: string;
  url: string;
  width?: number;
  height?: number;
  isBig?: boolean;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function normalizeAllowedEmojiUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string') return null;
  let trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('//')) {
    trimmed = `https:${trimmed}`;
  } else if (trimmed.startsWith('http://')) {
    trimmed = `https://${trimmed.slice(7)}`;
  }
  if (!trimmed.startsWith('https://')) return null;

  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.toLowerCase();
    if (!host || parsed.username || parsed.password) return null;
    const allowed = ALLOWED_EMOJI_HOST_SUFFIXES.some(
      suffix => host === suffix || host.endsWith(`.${suffix}`),
    );
    if (!allowed) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function toEmojiProxyUrl(rawUrl: unknown): string | null {
  const normalized = normalizeAllowedEmojiUrl(rawUrl);
  if (!normalized) return null;
  return `/api/live/emoji?u=${encodeURIComponent(normalized)}`;
}

function resolveUpstreamReferer(hostname: string): string | undefined {
  const h = hostname.toLowerCase();
  if (h === 'hdslb.com' || h.endsWith('.hdslb.com')) {
    return 'https://live.bilibili.com/';
  }
  if (
    h.endsWith('.douyinpic.com') ||
    h.endsWith('.douyinstatic.com') ||
    h.endsWith('.byteimg.com') ||
    h.endsWith('.ibytedtos.com') ||
    h.endsWith('.bytecdn.cn') ||
    h.endsWith('.snssdk.com')
  ) {
    return 'https://live.douyin.com/';
  }
  if (h === 'douyucdn.cn' || h.endsWith('.douyucdn.cn') || h.endsWith('.douyu.com')) {
    return 'https://www.douyu.com/';
  }
  if (h === 'msstatic.com' || h.endsWith('.msstatic.com') || h.endsWith('.huya.com')) {
    return 'https://www.huya.com/';
  }
  return undefined;
}

// ==================== 服务端表情图片轻量 LRU 缓存 ====================
interface CachedImage {
  data: Buffer;
  contentType: string;
  at: number;
}

const IMAGE_CACHE_TTL_MS = 60 * 60 * 1000;
const IMAGE_CACHE_MAX_ITEMS = 400;
const IMAGE_CACHE_MAX_BYTES = 16 * 1024 * 1024;
const MAX_SINGLE_EMOJI_BYTES = 2 * 1024 * 1024;

const emojiImageCache = new Map<string, CachedImage>();
let emojiImageCacheBytes = 0;

function evictImageCacheIfNeeded(): void {
  const now = Date.now();
  for (const [k, v] of emojiImageCache) {
    if (now - v.at > IMAGE_CACHE_TTL_MS) {
      emojiImageCache.delete(k);
      emojiImageCacheBytes -= v.data.byteLength;
    }
  }
  while (
    emojiImageCache.size > IMAGE_CACHE_MAX_ITEMS ||
    emojiImageCacheBytes > IMAGE_CACHE_MAX_BYTES
  ) {
    const oldest = emojiImageCache.keys().next().value;
    if (!oldest) break;
    const item = emojiImageCache.get(oldest);
    emojiImageCache.delete(oldest);
    if (item) emojiImageCacheBytes -= item.data.byteLength;
  }
}

export async function fetchProxiedEmojiImage(
  rawUrl: string,
): Promise<{ data: Buffer; contentType: string }> {
  const normalized = normalizeAllowedEmojiUrl(rawUrl);
  if (!normalized) {
    throw new Error('不允许的表情图片地址');
  }

  const cached = emojiImageCache.get(normalized);
  if (cached && Date.now() - cached.at < IMAGE_CACHE_TTL_MS) {
    // refresh LRU position
    emojiImageCache.delete(normalized);
    emojiImageCache.set(normalized, cached);
    return { data: cached.data, contentType: cached.contentType };
  }

  const parsed = new URL(normalized);
  const headers: Record<string, string> = {
    'User-Agent': DESKTOP_UA,
    Accept: 'image/avif,image/webp,image/apng,image/png,image/gif,image/jpeg,image/*;q=0.8,*/*;q=0.5',
  };
  const referer = resolveUpstreamReferer(parsed.hostname);
  if (referer) headers.Referer = referer;

  const res = await fetch(normalized, {
    headers,
    redirect: 'follow',
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) {
    throw new Error(`上游表情图返回 HTTP ${res.status}`);
  }

  const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!ct.startsWith('image/')) {
    throw new Error(`非图片响应 (${ct || 'unknown'})`);
  }

  const contentLength = Number(res.headers.get('content-length') || 0);
  if (contentLength > MAX_SINGLE_EMOJI_BYTES) {
    throw new Error('表情图片体积过大');
  }

  const arr = new Uint8Array(await res.arrayBuffer());
  if (arr.byteLength === 0 || arr.byteLength > MAX_SINGLE_EMOJI_BYTES) {
    throw new Error('表情图片内容无效');
  }
  const data = Buffer.from(arr);

  emojiImageCache.delete(normalized);
  emojiImageCache.set(normalized, { data, contentType: ct, at: Date.now() });
  emojiImageCacheBytes += data.byteLength;
  evictImageCacheIfNeeded();

  return { data, contentType: ct };
}

// ==================== 通用文本分段工具 ====================
function pushTextSegment(out: LiveDanmakuSegment[], text: string): void {
  if (!text) return;
  const last = out[out.length - 1];
  if (last && last.type === 'text') {
    last.text += text;
  } else {
    out.push({ type: 'text', text });
  }
}

export function buildSegmentsByPattern(
  text: string,
  pattern: RegExp,
  lookup: (token: string, match: RegExpExecArray) => EmojiEntry | undefined,
): LiveDanmakuSegment[] | undefined {
  if (!text) return undefined;
  const re = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
  const segments: LiveDanmakuSegment[] = [];
  let lastIndex = 0;
  let hasEmoji = false;
  let match: RegExpExecArray | null;

  while ((match = re.exec(text)) !== null) {
    if (match[0].length === 0) {
      re.lastIndex += 1;
      continue;
    }
    const entry = lookup(match[0], match);
    if (!entry) continue;

    if (match.index > lastIndex) {
      pushTextSegment(segments, text.slice(lastIndex, match.index));
    }
    segments.push({
      type: 'emoji',
      alt: entry.alt || match[0],
      url: entry.url,
      ...(entry.width ? { width: entry.width } : {}),
      ...(entry.height ? { height: entry.height } : {}),
      ...(entry.isBig ? { isBig: true } : {}),
    });
    hasEmoji = true;
    lastIndex = match.index + match[0].length;
  }

  if (!hasEmoji) return undefined;
  if (lastIndex < text.length) {
    pushTextSegment(segments, text.slice(lastIndex));
  }
  return segments;
}

export function buildSingleEmojiSegment(
  alt: string,
  rawUrl: unknown,
  opts: { width?: number; height?: number; isBig?: boolean } = {},
): LiveDanmakuSegment[] | undefined {
  const url = toEmojiProxyUrl(rawUrl);
  if (!url) return undefined;
  return [
    {
      type: 'emoji',
      alt,
      url,
      ...(opts.width && opts.width > 0 ? { width: opts.width } : {}),
      ...(opts.height && opts.height > 0 ? { height: opts.height } : {}),
      ...(opts.isBig ? { isBig: true } : {}),
    },
  ];
}

// ==================== 1. Bilibili 表情解析 ====================
export function parseBilibiliDanmakuSegments(
  text: string,
  meta0: unknown[],
): LiveDanmakuSegment[] | undefined {
  // 1) 整条大表情包：info[0][12] === 1 且 info[0][13] 带 url
  if (Number(meta0[12]) === 1 && meta0[13]) {
    let sticker: Record<string, unknown> | null = null;
    if (typeof meta0[13] === 'object') {
      sticker = meta0[13] as Record<string, unknown>;
    } else if (typeof meta0[13] === 'string' && meta0[13].startsWith('{')) {
      try {
        sticker = JSON.parse(meta0[13]) as Record<string, unknown>;
      } catch {
        sticker = null;
      }
    }
    if (sticker?.url) {
      const segs = buildSingleEmojiSegment(text || '[表情]', sticker.url, {
        width: Number(sticker.width) || undefined,
        height: Number(sticker.height) || undefined,
        isBig: true,
      });
      if (segs) return segs;
    }
  }

  // 2) 行内小表情 & 房间/UP主专属表情：info[0][15].extra -> JSON -> emots
  const meta15 = meta0[15];
  if (meta15 && typeof meta15 === 'object') {
    const extraRaw = (meta15 as Record<string, unknown>).extra;
    if (typeof extraRaw === 'string' && extraRaw.includes('emots')) {
      try {
        const extra = JSON.parse(extraRaw) as {
          emots?: Record<
            string,
            {
              url?: string;
              descript?: string;
              emoji?: string;
              width?: number;
              height?: number;
            }
          > | null;
        };
        const emots = extra?.emots;
        if (emots && typeof emots === 'object') {
          const map = new Map<string, EmojiEntry>();
          for (const [key, item] of Object.entries(emots)) {
            if (!key || !item?.url) continue;
            const proxyUrl = toEmojiProxyUrl(item.url);
            if (!proxyUrl) continue;
            map.set(key, {
              alt: item.descript || item.emoji || key,
              url: proxyUrl,
              width: Number(item.width) || undefined,
              height: Number(item.height) || undefined,
            });
          }
          if (map.size > 0) {
            const keys = [...map.keys()].sort((a, b) => b.length - a.length);
            const pattern = new RegExp(keys.map(escapeRegExp).join('|'), 'g');
            return buildSegmentsByPattern(text, pattern, token => map.get(token));
          }
        }
      } catch {
        // ignore malformed extra json
      }
    }
  }

  return undefined;
}

// ==================== 2. 抖音表情字典与解析 ====================
const DOUYIN_EMOJI_TTL_MS = 6 * 60 * 60 * 1000;
const DOUYIN_EMOJI_RETRY_MS = 2 * 60 * 1000;
let douyinEmojiMap = new Map<string, EmojiEntry>();
let douyinEmojiFetchedAt = 0;
let douyinEmojiFailedAt = 0;
let douyinEmojiLoading: Promise<void> | null = null;

export function warmupDouyinEmojis(): void {
  const now = Date.now();
  if (douyinEmojiMap.size > 0 && now - douyinEmojiFetchedAt < DOUYIN_EMOJI_TTL_MS) return;
  if (douyinEmojiFailedAt > 0 && now - douyinEmojiFailedAt < DOUYIN_EMOJI_RETRY_MS) return;
  if (douyinEmojiLoading) return;

  douyinEmojiLoading = (async () => {
    try {
      const res = await fetch('https://www.douyin.com/aweme/v1/web/emoji/list', {
        headers: {
          'User-Agent': DESKTOP_UA,
          Referer: 'https://live.douyin.com/',
          Accept: 'application/json, text/plain, */*',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as {
        emoji_list?: Array<{
          display_name?: string;
          emoji_url?: { url_list?: string[]; width?: number; height?: number };
        }>;
      };
      const next = new Map<string, EmojiEntry>();
      for (const item of json.emoji_list || []) {
        const name = typeof item.display_name === 'string' ? item.display_name.trim() : '';
        const rawUrl = item.emoji_url?.url_list?.[0];
        if (!name || !rawUrl) continue;
        const proxyUrl = toEmojiProxyUrl(rawUrl);
        if (!proxyUrl) continue;
        next.set(name, {
          alt: name,
          url: proxyUrl,
          width: Number(item.emoji_url?.width) || undefined,
          height: Number(item.emoji_url?.height) || undefined,
        });
      }
      if (next.size > 0) {
        douyinEmojiMap = next;
        douyinEmojiFetchedAt = Date.now();
        douyinEmojiFailedAt = 0;
      } else {
        douyinEmojiFailedAt = Date.now();
      }
    } catch {
      douyinEmojiFailedAt = Date.now();
    } finally {
      douyinEmojiLoading = null;
    }
  })();
}

const BRACKET_EMOJI_RE = /\[[^\[\]\s]{1,12}\]/g;

export function parseDouyinTextSegments(text: string): LiveDanmakuSegment[] | undefined {
  if (!text || !text.includes('[')) return undefined;
  if (douyinEmojiMap.size === 0) {
    warmupDouyinEmojis();
    return undefined;
  }
  return buildSegmentsByPattern(text, BRACKET_EMOJI_RE, token => douyinEmojiMap.get(token));
}

export function normalizeDouyinRtfSegments(
  pieces: Array<
    | { type: 'text'; text: string }
    | { type: 'image'; alt: string; url: string; width?: number; height?: number; isBig?: boolean }
  >,
): LiveDanmakuSegment[] | undefined {
  if (pieces.length === 0) return undefined;
  const out: LiveDanmakuSegment[] = [];
  let hasEmoji = false;

  for (const p of pieces) {
    if (p.type === 'text') {
      const sub = parseDouyinTextSegments(p.text);
      if (sub) {
        hasEmoji = true;
        for (const s of sub) {
          if (s.type === 'text') pushTextSegment(out, s.text);
          else out.push(s);
        }
      } else {
        pushTextSegment(out, p.text);
      }
    } else {
      const proxyUrl = toEmojiProxyUrl(p.url);
      if (proxyUrl) {
        hasEmoji = true;
        out.push({
          type: 'emoji',
          alt: p.alt || '[表情]',
          url: proxyUrl,
          ...(p.width && p.width > 0 ? { width: p.width } : {}),
          ...(p.height && p.height > 0 ? { height: p.height } : {}),
          ...(p.isBig ? { isBig: true } : {}),
        });
      } else if (p.alt) {
        pushTextSegment(out, p.alt);
      }
    }
  }

  return hasEmoji ? out : undefined;
}

// ==================== 3. 斗鱼全站 + 房间专属表情与梗图 ====================
const DOUYU_STATIC_TTL_MS = 12 * 60 * 60 * 1000;
const DOUYU_ROOM_TTL_MS = 15 * 60 * 1000;
const DOUYU_RETRY_MS = 2 * 60 * 1000;

interface DouyuRoomEmojiCache {
  faceMap: Map<string, EmojiEntry>;
  gengMap: Map<number, EmojiEntry>;
  at: number;
}

let douyuStaticMap = new Map<string, EmojiEntry>();
let douyuStaticFetchedAt = 0;
let douyuStaticFailedAt = 0;
let douyuStaticLoading: Promise<void> | null = null;

const douyuRoomCache = new Map<string, DouyuRoomEmojiCache>();
const douyuRoomLoading = new Map<string, Promise<void>>();

function parseDouyuStaticChunk(js: string): Map<string, EmojiEntry> {
  const map = new Map<string, EmojiEntry>();

  // 1) 收集所有变量 -> 静态图片 URL 映射，如 kr="https://shark2.douyucdn.cn/.../dy101.xxxx.png"
  const varToUrl = new Map<string, string>();
  const urlDeclRe =
    /\b([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*"(https:\/\/shark2\.douyucdn\.cn\/front-publish\/ord-m-douyu-front-nodejs-master\/client\/assets\/static\/[^"]+\.(?:png|webp|gif))"/g;
  let m: RegExpExecArray | null;
  while ((m = urlDeclRe.exec(js)) !== null) {
    varToUrl.set(m[1], m[2]);
  }

  // 2) 直接解析经典 dy001..dy161 (从文件名 dy\d+ 直接映射)
  for (const rawUrl of varToUrl.values()) {
    const fileMatch = rawUrl.match(/\/(dy\d+)\.[^/.]+\.(?:png|webp|gif)$/i);
    if (!fileMatch) continue;
    const dyCode = fileMatch[1].toLowerCase(); // e.g. dy101
    const numCode = dyCode.slice(2); // e.g. 101
    const proxyUrl = toEmojiProxyUrl(rawUrl);
    if (!proxyUrl) continue;
    const entry: EmojiEntry = { alt: `[emot:${dyCode}]`, url: proxyUrl };
    map.set(dyCode, entry);
    map.set(numCode, entry);
  }

  // 3) 解析中文命名表情包（斗鱼/鲨鱼娘/鱼丸/弱鸡/火箭/弹幕君/定制/TES 等）
  //    结构：B={caishen:"财神",...} 和 {"./asset/face/douyu/caishen.png":Ms,...}
  //    先把 "./asset/face/<pack>/<key>.png":<var>（优先 _small 小图，若无则用主图）收起来
  const keyToUrlByPack = new Map<string, Map<string, string>>();
  const assetEntryRe = /"\.\/asset\/face\/([a-z0-9_]+)\/([^"]+)\.png":([A-Za-z_$][A-Za-z0-9_$]*)/gi;
  while ((m = assetEntryRe.exec(js)) !== null) {
    const rawPack = m[1];
    const isSmall = rawPack.endsWith('_small');
    const pack = isSmall ? rawPack.slice(0, -6) : rawPack;
    const key = m[2];
    const varName = m[3];
    const url = varToUrl.get(varName);
    if (!url) continue;
    let packMap = keyToUrlByPack.get(pack);
    if (!packMap) {
      packMap = new Map();
      keyToUrlByPack.set(pack, packMap);
    }
    // 优先使用非 _small 高清图（清晰度更好），若还没有则写入
    if (!isSmall || !packMap.has(key)) {
      packMap.set(key, url);
    }
  }

  // 解析 key:"中文标题" 字典，结合 packMap 填入 [中文标题] -> url
  const allKeyToUrl = new Map<string, string>();
  for (const packMap of keyToUrlByPack.values()) {
    for (const [k, u] of packMap) {
      if (!allKeyToUrl.has(k)) allKeyToUrl.set(k, u);
    }
  }

  const dictObjRe = /\{((?:[A-Za-z0-9_]+:"[^"\\]{1,12}",){3,}[A-Za-z0-9_]+:"[^"\\]{1,12}")\}/g;
  while ((m = dictObjRe.exec(js)) !== null) {
    const body = m[1];
    const pairRe = /([A-Za-z0-9_]+):"([^"\\]{1,12})"/g;
    let pm: RegExpExecArray | null;
    while ((pm = pairRe.exec(body)) !== null) {
      const key = pm[1];
      const title = pm[2].trim();
      const rawUrl = allKeyToUrl.get(key);
      if (!title || !rawUrl || map.has(title)) continue;
      const proxyUrl = toEmojiProxyUrl(rawUrl);
      if (!proxyUrl) continue;
      map.set(title, { alt: `[${title}]`, url: proxyUrl });
    }
  }

  return map;
}

function extractDouyuFaceInfoFromHtml(html: string): DouyuRoomEmojiCache {
  const faceMap = new Map<string, EmojiEntry>();
  const gengMap = new Map<number, EmojiEntry>();

  const marker = '"faceInfo":{';
  const start = html.indexOf(marker);
  if (start >= 0) {
    const jsonStart = start + '"faceInfo":'.length;
    let depth = 0;
    let inStr = false;
    let esc = false;
    let end = -1;
    for (let i = jsonStart; i < html.length && i < jsonStart + 120_000; i++) {
      const ch = html[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth += 1;
      else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          end = i + 1;
          break;
        }
      }
    }
    if (end > jsonStart) {
      try {
        const parsed = JSON.parse(html.slice(jsonStart, end)) as {
          faceConfig?: Array<{ title?: string; url?: string; url1?: string }>;
          genDanmuConfig?: Array<{
            msgId?: number | string;
            name?: string;
            webPic?: string;
            webPicWidth?: number;
            webPicHeight?: number;
          }>;
        };
        for (const item of parsed.faceConfig || []) {
          const title = typeof item.title === 'string' ? item.title.trim() : '';
          const rawUrl = item.url1 || item.url;
          if (!title || !rawUrl) continue;
          const proxyUrl = toEmojiProxyUrl(rawUrl);
          if (!proxyUrl) continue;
          faceMap.set(title, { alt: `[${title}]`, url: proxyUrl });
        }
        for (const g of parsed.genDanmuConfig || []) {
          const msgId = Number(g.msgId);
          if (!Number.isInteger(msgId) || msgId <= 0 || !g.webPic) continue;
          const proxyUrl = toEmojiProxyUrl(g.webPic);
          if (!proxyUrl) continue;
          gengMap.set(msgId, {
            alt: g.name ? `[${g.name}]` : '[梗弹幕]',
            url: proxyUrl,
            width: Number(g.webPicWidth) || undefined,
            height: Number(g.webPicHeight) || undefined,
            isBig: true,
          });
        }
      } catch {
        // ignore malformed faceInfo json
      }
    }
  }

  return { faceMap, gengMap, at: Date.now() };
}

async function loadDouyuStaticFromHtml(html: string): Promise<void> {
  const now = Date.now();
  if (douyuStaticMap.size > 0 && now - douyuStaticFetchedAt < DOUYU_STATIC_TTL_MS) return;
  if (douyuStaticFailedAt > 0 && now - douyuStaticFailedAt < DOUYU_RETRY_MS) return;
  if (douyuStaticLoading) return;

  douyuStaticLoading = (async () => {
    try {
      const chunkUrls = [
        ...new Set(
          html.match(
            /https:\/\/shark2\.douyucdn\.cn\/front-publish\/ord-m-douyu-front-nodejs-master\/client\/assets\/(?:chunks\/chunk-|entries\/src_pages_Room)[^"'\s<>]+\.js/g,
          ) || [],
        ),
      ];
      // Room entry 里动态 import 了 chunk-*.js，把那些也补进来
      const roomEntry = chunkUrls.find(u => u.includes('src_pages_Room'));
      const candidateChunks = new Set(chunkUrls.filter(u => u.includes('/chunks/chunk-')));
      if (roomEntry) {
        try {
          const entryJs = await (
            await fetch(roomEntry, {
              headers: { 'User-Agent': MOBILE_UA },
              signal: AbortSignal.timeout(8_000),
            })
          ).text();
          const base = roomEntry.slice(0, roomEntry.indexOf('/entries/') + 1);
          for (const m of entryJs.matchAll(/chunks\/chunk-[A-Za-z0-9_-]+\.js/g)) {
            candidateChunks.add(`${base}${m[0]}`);
          }
        } catch {
          // ignore
        }
      }

      for (const url of candidateChunks) {
        try {
          const res = await fetch(url, {
            headers: { 'User-Agent': MOBILE_UA },
            signal: AbortSignal.timeout(8_000),
          });
          if (!res.ok) continue;
          const js = await res.text();
          if (!js.includes('dy001.') || !js.includes('dy101.')) continue;
          const parsed = parseDouyuStaticChunk(js);
          if (parsed.size > 30) {
            douyuStaticMap = parsed;
            douyuStaticFetchedAt = Date.now();
            douyuStaticFailedAt = 0;
            return;
          }
        } catch {
          // try next chunk
        }
      }
      douyuStaticFailedAt = Date.now();
    } catch {
      douyuStaticFailedAt = Date.now();
    } finally {
      douyuStaticLoading = null;
    }
  })();
}

export function warmupDouyuEmojis(roomId: string): void {
  const cleanId = roomId.trim();
  if (!cleanId) return;
  const now = Date.now();
  const cached = douyuRoomCache.get(cleanId);
  if (
    cached &&
    now - cached.at < DOUYU_ROOM_TTL_MS &&
    douyuStaticMap.size > 0 &&
    now - douyuStaticFetchedAt < DOUYU_STATIC_TTL_MS
  ) {
    return;
  }
  if (douyuRoomLoading.has(cleanId)) return;

  const task = (async () => {
    try {
      const res = await fetch(`https://m.douyu.com/${encodeURIComponent(cleanId)}`, {
        headers: {
          'User-Agent': MOBILE_UA,
          Referer: 'https://m.douyu.com/',
        },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return;
      const html = await res.text();
      const roomInfo = extractDouyuFaceInfoFromHtml(html);
      douyuRoomCache.set(cleanId, roomInfo);
      // 限制房间缓存上限
      if (douyuRoomCache.size > 60) {
        const oldest = douyuRoomCache.keys().next().value;
        if (oldest) douyuRoomCache.delete(oldest);
      }
      void loadDouyuStaticFromHtml(html);
    } catch {
      // ignore
    } finally {
      douyuRoomLoading.delete(cleanId);
    }
  })();

  douyuRoomLoading.set(cleanId, task);
}

const DOUYU_TOKEN_RE = /\[emot:(dy\d+|[a-z0-9_\u4e00-\u9fa5]{1,12})\]|\[([^\[\]\s]{1,12})\]/gi;

export function parseDouyuSegments(
  roomId: string,
  text: string,
  gag?: number,
): LiveDanmakuSegment[] | undefined {
  const roomCache = douyuRoomCache.get(roomId);

  // 1) 斗鱼梗弹幕大图（chatmsg.gag > 0）
  if (gag && gag > 0 && roomCache) {
    const geng = roomCache.gengMap.get(gag);
    if (geng) {
      return [
        {
          type: 'emoji',
          alt: geng.alt || text,
          url: geng.url,
          ...(geng.width ? { width: geng.width } : {}),
          ...(geng.height ? { height: geng.height } : {}),
          isBig: true,
        },
      ];
    }
  }

  if (!text || !text.includes('[')) return undefined;

  return buildSegmentsByPattern(text, DOUYU_TOKEN_RE, (_token, match) => {
    const emotCode = match[1];
    const bracketTitle = match[2];
    if (emotCode) {
      const lower = emotCode.toLowerCase();
      const stripped = lower.startsWith('dy') ? lower.slice(2) : lower;
      return (
        roomCache?.faceMap.get(emotCode) ||
        roomCache?.faceMap.get(stripped) ||
        douyuStaticMap.get(lower) ||
        douyuStaticMap.get(stripped)
      );
    }
    if (bracketTitle) {
      return roomCache?.faceMap.get(bracketTitle) || douyuStaticMap.get(bracketTitle);
    }
    return undefined;
  });
}

// ==================== 4. 虎牙官方表情字典与解析 ====================
const HUYA_DEFAULT_EMOTICONS: ReadonlyArray<{ code: string; name: string }> = [
  { code: 'dx', name: '大笑' },
  { code: 'sh', name: '送花' },
  { code: 'tx', name: '偷笑' },
  { code: 'dk', name: '大哭' },
  { code: 'hh', name: '嘿哈' },
  { code: '66', name: '666' },
  { code: 'gd', name: '感动' },
  { code: 'yw', name: '疑问' },
  { code: 'xh', name: '喜欢' },
  { code: 'jx', name: '奸笑' },
  { code: 'zan', name: '赞' },
  { code: 'ka', name: '可爱' },
  { code: 'am', name: '傲慢' },
  { code: 'kx', name: '开心' },
  { code: '88', name: '拜拜' },
  { code: 'hx', name: '害羞' },
  { code: 'zs', name: '衰' },
  { code: 'pu', name: '吐血' },
  { code: 'zc', name: '嘴馋' },
  { code: 'sq', name: '生气' },
  { code: 'fe', name: '扶额' },
  { code: 'bz', name: '闭嘴' },
  { code: 'kw', name: '枯萎' },
  { code: 'xu', name: '嘘' },
  { code: 'xk', name: '笑哭' },
  { code: 'lh', name: '流汗' },
  { code: 'bk', name: '不看' },
  { code: 'hq', name: '哈欠' },
  { code: 'tp', name: '调皮' },
  { code: 'gl', name: '鬼脸' },
  { code: 'cl', name: '戳脸' },
  { code: 'dg', name: '大哥' },
  { code: 'kun', name: '困' },
  { code: 'yb', name: '拥抱' },
  { code: 'zt', name: '猪头' },
  { code: 'kl', name: '骷髅' },
  { code: 'cc', name: '臭臭' },
  { code: 'xd', name: '心动' },
  { code: 'dao', name: '刀' },
];

const huyaEmojiMap = new Map<string, EmojiEntry>();
for (const item of HUYA_DEFAULT_EMOTICONS) {
  const url = toEmojiProxyUrl(`https://a.msstatic.com/huya/main/emot_png/${item.code}.png`);
  if (!url) continue;
  const entry: EmojiEntry = { alt: `[${item.name}]`, url };
  huyaEmojiMap.set(`/{${item.code}`, entry);
  huyaEmojiMap.set(`[${item.name}]`, entry);
}

const HUYA_TOKEN_RE = new RegExp(
  [...huyaEmojiMap.keys()]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join('|'),
  'g',
);

export function parseHuyaSegments(text: string): LiveDanmakuSegment[] | undefined {
  if (!text || (!text.includes('/{') && !text.includes('['))) return undefined;
  return buildSegmentsByPattern(text, HUYA_TOKEN_RE, token => huyaEmojiMap.get(token));
}
