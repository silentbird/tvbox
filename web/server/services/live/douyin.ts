import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import type {
  LiveQualityOption,
  LiveResolvedRoom,
  LiveRoomCard,
  LiveRoomStatus,
  LiveStreamSource,
} from './types.js';
import { normalizeHttpsUrl } from './wbi.js';

const DOUYIN_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DOUYIN_ORIGIN = 'https://live.douyin.com';
const DOUYIN_REFERER = 'https://live.douyin.com/';

interface CachedTtwid {
  value: string;
  at: number;
}

interface CachedPartition {
  items: LiveRoomCard[];
  at: number;
}

let cachedTtwid: CachedTtwid | null = null;
const TTWID_TTL_MS = 30 * 60 * 1000;

const partitionCache = new Map<string, CachedPartition>();
const PARTITION_TTL_MS = 20_000;

function generateAcNonce(): string {
  return crypto.randomBytes(11).toString('hex').slice(0, 21);
}

function extractCookieValue(cookie: string, key: string): string {
  const m = cookie.match(new RegExp(`(?:^|;\\s*)${key}=([^;]+)`));
  return m ? m[1].trim() : '';
}

async function getTtwid(forceRefresh = false): Promise<string> {
  if (!forceRefresh && cachedTtwid && Date.now() - cachedTtwid.at < TTWID_TTL_MS && cachedTtwid.value) {
    return cachedTtwid.value;
  }
  const res = await fetch(DOUYIN_REFERER, {
    headers: {
      'User-Agent': DOUYIN_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Cookie: `__ac_nonce=${generateAcNonce()}`,
    },
    signal: AbortSignal.timeout(12_000),
  });
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [res.headers.get('set-cookie') || ''];
  const joined = setCookies.join('; ');
  const m = joined.match(/ttwid=([^;]+)/);
  if (m && m[1]) {
    cachedTtwid = { value: m[1].trim(), at: Date.now() };
    return cachedTtwid.value;
  }
  return cachedTtwid?.value || '';
}

async function buildDouyinCookie(userCookie = '', forceRefreshTtwid = false): Promise<string> {
  const parts: string[] = [];
  const trimmed = userCookie.trim();
  const hasTtwid = Boolean(extractCookieValue(trimmed, 'ttwid'));
  const hasNonce = Boolean(extractCookieValue(trimmed, '__ac_nonce'));

  if (trimmed) {
    parts.push(trimmed);
  }
  if (!hasTtwid) {
    const ttwid = await getTtwid(forceRefreshTtwid).catch(() => '');
    if (ttwid) parts.push(`ttwid=${ttwid}`);
  }
  if (!hasNonce) {
    parts.push(`__ac_nonce=${generateAcNonce()}`);
  }
  return parts.join('; ');
}

function buildEnterUrl(webRid: string): string {
  const params = new URLSearchParams({
    aid: '6383',
    app_name: 'douyin_web',
    live_id: '1',
    device_platform: 'web',
    language: 'zh-CN',
    enter_from: 'web_live',
    cookie_enabled: 'true',
    screen_width: '1920',
    screen_height: '1080',
    browser_language: 'zh-CN',
    browser_platform: 'MacIntel',
    browser_name: 'Chrome',
    browser_version: '131.0.0.0',
    web_rid: webRid,
  });
  return `${DOUYIN_ORIGIN}/webcast/room/web/enter/?${params.toString()}`;
}

function parseOnlineCount(val: unknown): number {
  if (typeof val === 'number' && Number.isFinite(val)) return Math.max(0, Math.round(val));
  if (typeof val !== 'string') return 0;
  const s = val.trim().replace(/\+/g, '');
  if (!s) return 0;
  const wan = s.match(/^([\d.]+)\s*万/);
  if (wan) return Math.round(Number(wan[1]) * 10000);
  const num = Number(s.replace(/[^\d.]/g, ''));
  return Number.isFinite(num) ? Math.round(num) : 0;
}

function pickUrlFromList(obj: unknown): string {
  if (!obj || typeof obj !== 'object') return '';
  const list = (obj as { url_list?: unknown }).url_list;
  if (Array.isArray(list)) {
    for (const u of list) {
      if (typeof u === 'string' && u.trim()) return normalizeHttpsUrl(u.trim());
    }
  }
  return '';
}

function toSafeHttpsStreamUrl(url: string): string {
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('http://')) return `https://${trimmed.slice('http://'.length)}`;
  return trimmed;
}

export function normalizeDouyinRoomId(input: string): string {
  const s = input.trim();
  if (/^\d{4,20}$/.test(s)) return s;
  try {
    const u = new URL(s);
    const host = u.hostname.toLowerCase();
    if (host === 'live.douyin.com' || host.endsWith('.live.douyin.com')) {
      const seg = u.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
      if (seg && /^\d{4,20}$/.test(seg)) return seg;
    }
    if (host === 'www.douyin.com' || host === 'douyin.com') {
      const m = u.pathname.match(/\/(?:follow\/)?live\/(\d{4,20})/);
      if (m) return m[1];
    }
  } catch {
    // ignore
  }
  throw new Error('无效的抖音直播间号或链接');
}

async function resolveWebRidFromReflowRoomId(roomId: string): Promise<string | null> {
  const url = `https://webcast.amemv.com/webcast/room/reflow/info/?type_id=0&live_id=1&room_id=${encodeURIComponent(roomId)}&app_id=1128`;
  const res = await fetch(url, {
    headers: { 'User-Agent': DOUYIN_UA },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) return null;
  const json = (await res.json().catch(() => null)) as {
    data?: { room?: { owner?: { web_rid?: string }; id_str?: string } };
  } | null;
  const webRid = json?.data?.room?.owner?.web_rid;
  return typeof webRid === 'string' && /^\d+$/.test(webRid) ? webRid : null;
}

/**
 * 解析抖音直播间链接（支持 live.douyin.com、www.douyin.com/follow/live/、
 * webcast.amemv.com/douyin/webcast/reflow/ 以及 v.douyin.com 分享短链）
 */
export async function resolveDouyinInput(rawUrl: string): Promise<string> {
  const trimmed = rawUrl.trim();
  try {
    return normalizeDouyinRoomId(trimmed);
  } catch {
    // continue to short-link / reflow handling
  }

  let currentUrl: URL;
  try {
    currentUrl = new URL(trimmed);
  } catch {
    throw new Error('无效的抖音直播间链接');
  }

  const host = currentUrl.hostname.toLowerCase();

  // 短链 v.douyin.com 跟踪重定向
  if (host === 'v.douyin.com' || host.endsWith('.v.douyin.com')) {
    const res = await fetch(currentUrl.href, {
      method: 'GET',
      redirect: 'follow',
      headers: { 'User-Agent': DOUYIN_UA },
      signal: AbortSignal.timeout(10_000),
    });
    const finalHref = res.url || '';
    if (finalHref) {
      try {
        return normalizeDouyinRoomId(finalHref);
      } catch {
        currentUrl = new URL(finalHref);
      }
    }
  }

  // 移动端 reflow 链接：https://webcast.amemv.com/douyin/webcast/reflow/{room_id}
  const reflowHost = currentUrl.hostname.toLowerCase();
  if (
    reflowHost.endsWith('amemv.com') ||
    reflowHost.endsWith('iesdouyin.com') ||
    reflowHost.endsWith('douyin.com')
  ) {
    const reflowMatch = currentUrl.pathname.match(/\/reflow\/(\d{8,25})/);
    const roomIdParam = currentUrl.searchParams.get('room_id') || reflowMatch?.[1] || '';
    if (roomIdParam && /^\d+$/.test(roomIdParam)) {
      const webRid = await resolveWebRidFromReflowRoomId(roomIdParam);
      if (webRid) return webRid;
    }
    const pathDigits = currentUrl.pathname.match(/\/(\d{4,20})(?:\/|$)/);
    if (pathDigits) return pathDigits[1];
  }

  throw new Error('未能从该抖音链接中提取到直播间号，请确认是正在直播或有效的直播间分享链接');
}

interface DouyinEnterRoom {
  id_str?: string;
  status?: number;
  title?: string;
  user_count_str?: string;
  cover?: { url_list?: string[] };
  owner?: {
    id_str?: string;
    nickname?: string;
    avatar_thumb?: { url_list?: string[] };
  };
  room_view_stats?: {
    display_value?: number;
    display_short?: string;
  };
  stats?: {
    user_count_str?: string;
  };
  stream_url?: {
    flv_pull_url?: Record<string, string>;
    hls_pull_url_map?: Record<string, string>;
    live_core_sdk_data?: {
      pull_data?: {
        stream_data?: string;
        options?: {
          qualities?: Array<{
            name?: string;
            sdk_key?: string;
            level?: number;
            disable?: number;
          }>;
        };
      };
    };
  };
}

interface DouyinEnterPayload {
  status_code?: number;
  data?: {
    data?: DouyinEnterRoom[];
    room_status?: number;
    user?: {
      id_str?: string;
      nickname?: string;
      avatar_thumb?: { url_list?: string[] };
    };
  };
}

async function fetchDouyinEnter(webRid: string, userCookie = ''): Promise<DouyinEnterPayload> {
  const attempt = async (forceRefresh: boolean): Promise<DouyinEnterPayload | null> => {
    const cookie = await buildDouyinCookie(userCookie, forceRefresh);
    const res = await fetch(buildEnterUrl(webRid), {
      headers: {
        'User-Agent': DOUYIN_UA,
        Referer: `${DOUYIN_ORIGIN}/${webRid}`,
        Accept: 'application/json, text/plain, */*',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Cookie: cookie,
      },
      signal: AbortSignal.timeout(12_000),
    });
    if (!res.ok) {
      throw new Error(`抖音接口请求失败 (HTTP ${res.status})`);
    }
    const text = await res.text();
    if (!text.trim()) return null;
    return JSON.parse(text) as DouyinEnterPayload;
  };

  let payload = await attempt(false);
  if (!payload) {
    payload = await attempt(true);
  }
  if (!payload) {
    throw new Error('抖音接口未返回数据，请稍后重试或在直播设置中配置抖音 Cookie');
  }
  return payload;
}

const LEGACY_QUALITY_ORDER: Array<{ key: string; value: number; label: string }> = [
  { key: 'ORIGIN', value: 5, label: '原画' },
  { key: 'FULL_HD1', value: 4, label: '蓝光' },
  { key: 'HD1', value: 3, label: '超清' },
  { key: 'SD2', value: 2, label: '高清' },
  { key: 'SD1', value: 1, label: '标清' },
];

const SDK_KEY_LEVEL_FALLBACK: Record<string, { value: number; label: string }> = {
  origin: { value: 5, label: '原画' },
  uhd: { value: 4, label: '蓝光' },
  hd: { value: 3, label: '超清' },
  sd: { value: 2, label: '高清' },
  ld: { value: 1, label: '标清' },
  md: { value: 1, label: '标清' },
};

function extractDouyinQualitiesAndSources(
  room: DouyinEnterRoom,
  requestedQuality: number,
): {
  qualities: LiveQualityOption[];
  selectedQuality: number;
  sources: LiveStreamSource[];
  lines: Array<{ value: string; label: string }>;
} {
  const streamUrl = room.stream_url;
  if (!streamUrl) {
    return { qualities: [], selectedQuality: 0, sources: [], lines: [] };
  }

  interface QualityBucket {
    value: number;
    label: string;
    flvUrls: string[];
    hlsUrls: string[];
  }

  const buckets = new Map<number, QualityBucket>();
  const addUrl = (bucket: QualityBucket, kind: 'flv' | 'hls', raw?: string) => {
    if (!raw || typeof raw !== 'string') return;
    const u = toSafeHttpsStreamUrl(raw);
    if (!u) return;
    const arr = kind === 'flv' ? bucket.flvUrls : bucket.hlsUrls;
    if (!arr.includes(u)) arr.push(u);
  };

  // 1. 优先解析 live_core_sdk_data（包含原画 origin + 完整多清晰度 FLV/HLS）
  const pullData = streamUrl.live_core_sdk_data?.pull_data;
  let sdkStreamMap: Record<string, { main?: { flv?: string; hls?: string } }> = {};
  if (typeof pullData?.stream_data === 'string' && pullData.stream_data.trim()) {
    try {
      const parsed = JSON.parse(pullData.stream_data) as {
        data?: Record<string, { main?: { flv?: string; hls?: string } }>;
      };
      if (parsed?.data && typeof parsed.data === 'object') {
        sdkStreamMap = parsed.data;
      }
    } catch {
      // ignore malformed sdk stream_data
    }
  }

  const rawQualities = Array.isArray(pullData?.options?.qualities) ? pullData.options.qualities : [];
  for (const q of rawQualities) {
    const sdkKey = String(q.sdk_key || '').trim();
    if (!sdkKey || q.disable === 1) continue;
    const entry = sdkStreamMap[sdkKey]?.main;
    if (!entry?.flv && !entry?.hls) continue;
    const fallback = SDK_KEY_LEVEL_FALLBACK[sdkKey];
    const value =
      typeof q.level === 'number' && q.level > 0
        ? q.level
        : fallback?.value ?? 1;
    const label = String(q.name || fallback?.label || sdkKey).trim();
    let bucket = buckets.get(value);
    if (!bucket) {
      bucket = { value, label, flvUrls: [], hlsUrls: [] };
      buckets.set(value, bucket);
    }
    addUrl(bucket, 'flv', entry.flv);
    addUrl(bucket, 'hls', entry.hls);
  }

  // 如果 options.qualities 为空但 stream_data 有数据，按已知 sdk_key 兜底
  if (!buckets.size && Object.keys(sdkStreamMap).length) {
    for (const [sdkKey, meta] of Object.entries(SDK_KEY_LEVEL_FALLBACK)) {
      const entry = sdkStreamMap[sdkKey]?.main;
      if (!entry?.flv && !entry?.hls) continue;
      let bucket = buckets.get(meta.value);
      if (!bucket) {
        bucket = { value: meta.value, label: meta.label, flvUrls: [], hlsUrls: [] };
        buckets.set(meta.value, bucket);
      }
      addUrl(bucket, 'flv', entry.flv);
      addUrl(bucket, 'hls', entry.hls);
    }
  }

  // 2. 补充合并 flv_pull_url / hls_pull_url_map（作为备用或兜底流）
  const flvMap = streamUrl.flv_pull_url || {};
  const hlsMap = streamUrl.hls_pull_url_map || {};
  for (const item of LEGACY_QUALITY_ORDER) {
    const flv = flvMap[item.key];
    const hls = hlsMap[item.key];
    if (!flv && !hls) continue;
    let bucket = buckets.get(item.value);
    if (!bucket) {
      bucket = { value: item.value, label: item.label, flvUrls: [], hlsUrls: [] };
      buckets.set(item.value, bucket);
    }
    addUrl(bucket, 'flv', flv);
    addUrl(bucket, 'hls', hls);
  }

  // 3. 兜底任何未知 key
  if (!buckets.size) {
    const anyFlv = Object.values(flvMap).find(v => typeof v === 'string' && v.trim());
    const anyHls = Object.values(hlsMap).find(v => typeof v === 'string' && v.trim());
    if (anyFlv || anyHls) {
      const bucket: QualityBucket = { value: 4, label: '高清', flvUrls: [], hlsUrls: [] };
      addUrl(bucket, 'flv', anyFlv);
      addUrl(bucket, 'hls', anyHls);
      buckets.set(4, bucket);
    }
  }

  const sorted = [...buckets.values()].sort((a, b) => b.value - a.value);
  if (!sorted.length) {
    return { qualities: [], selectedQuality: 0, sources: [], lines: [] };
  }

  const qualities: LiveQualityOption[] = sorted.map(b => ({ value: b.value, label: b.label }));
  const target =
    (requestedQuality > 0 ? sorted.find(b => b.value === requestedQuality) : undefined) || sorted[0];

  const sources: LiveStreamSource[] = [];
  const lines: Array<{ value: string; label: string }> = [];

  // FLV 优先（低延迟），紧跟 HLS（兼容 iOS Safari 与备用）
  target.flvUrls.forEach((url, idx) => {
    const label = idx === 0 ? 'FLV 主线' : `FLV 备用${idx}`;
    lines.push({ value: String(sources.length), label });
    sources.push({
      url,
      type: 'flv',
      quality: target.value,
      line: label,
    });
  });

  target.hlsUrls.forEach((url, idx) => {
    const label = idx === 0 ? 'HLS 线路' : `HLS 备用${idx}`;
    lines.push({ value: String(sources.length), label });
    sources.push({
      url,
      type: 'hls',
      quality: target.value,
      line: label,
    });
  });

  return {
    qualities,
    selectedQuality: target.value,
    sources,
    lines,
  };
}

export async function resolveDouyinRoom(
  rawRoomId: string,
  quality = 0,
  userCookie = '',
): Promise<LiveResolvedRoom> {
  const webRid = await resolveDouyinInput(rawRoomId);
  const payload = await fetchDouyinEnter(webRid, userCookie);
  const room = payload.data?.data?.[0];
  const fallbackUser = payload.data?.user;

  if (!room && !fallbackUser) {
    throw new Error('抖音直播间不存在或暂时无法访问');
  }

  const owner = room?.owner || fallbackUser;
  const anchorName = String(owner?.nickname || `抖音 ${webRid}`);
  const anchorId = String(owner?.id_str || '');
  const avatar = pickUrlFromList(owner?.avatar_thumb);
  const cover = pickUrlFromList(room?.cover);
  const title = String(room?.title || `${anchorName}的直播间`);
  const online =
    parseOnlineCount(room?.room_view_stats?.display_value) ||
    parseOnlineCount(room?.user_count_str) ||
    parseOnlineCount(room?.stats?.user_count_str);
  const isLive = room?.status === 2;

  if (!isLive || !room) {
    return {
      platform: 'douyin',
      roomId: webRid,
      inputId: webRid,
      title,
      anchorName,
      anchorId,
      avatar,
      cover,
      isLive: false,
      online: 0,
      qualities: [],
      requestedQuality: 0,
      lines: [],
      sources: [],
    };
  }

  const { qualities, selectedQuality, sources, lines } = extractDouyinQualitiesAndSources(room, quality);

  return {
    platform: 'douyin',
    roomId: webRid,
    inputId: webRid,
    title,
    anchorName,
    anchorId,
    avatar,
    cover,
    isLive: sources.length > 0,
    online,
    qualities,
    requestedQuality: selectedQuality,
    lines,
    line: lines[0]?.value,
    sources,
  };
}

export async function getDouyinRoomStatus(
  rawRoomId: string,
  userCookie = '',
): Promise<LiveRoomStatus> {
  const webRid = await resolveDouyinInput(rawRoomId);
  const payload = await fetchDouyinEnter(webRid, userCookie);
  const room = payload.data?.data?.[0];
  const owner = room?.owner || payload.data?.user;
  const isLive = room?.status === 2;

  return {
    platform: 'douyin',
    roomId: webRid,
    isLive,
    title: String(room?.title || `${owner?.nickname || webRid}的直播间`),
    anchorName: String(owner?.nickname || `抖音 ${webRid}`),
    avatar: pickUrlFromList(owner?.avatar_thumb),
    cover: pickUrlFromList(room?.cover),
    online: isLive
      ? parseOnlineCount(room?.room_view_stats?.display_value) ||
        parseOnlineCount(room?.user_count_str) ||
        parseOnlineCount(room?.stats?.user_count_str)
      : 0,
  };
}

interface DouyinSsrRoomItem {
  web_rid?: string;
  tag_name?: string;
  cover?: string;
  avatar?: string;
  room?: {
    id_str?: string;
    title?: string;
    status?: number;
    user_count_str?: string;
    cover?: { url_list?: string[] };
    owner?: {
      nickname?: string;
      avatar_thumb?: { url_list?: string[] };
    };
    room_view_stats?: {
      display_value?: number;
    };
    stats?: {
      user_count_str?: string;
    };
  };
}

function findSsrRoomArray(node: unknown): DouyinSsrRoomItem[] | null {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    if (
      node.length > 0 &&
      node[0] &&
      typeof node[0] === 'object' &&
      'web_rid' in (node[0] as Record<string, unknown>) &&
      'room' in (node[0] as Record<string, unknown>)
    ) {
      return node as DouyinSsrRoomItem[];
    }
    for (const child of node) {
      const found = findSsrRoomArray(child);
      if (found) return found;
    }
    return null;
  }
  for (const val of Object.values(node as Record<string, unknown>)) {
    const found = findSsrRoomArray(val);
    if (found) return found;
  }
  return null;
}

async function fetchDouyinCategorySsr(
  partitionKey: string,
  fallbackCategoryLabel: string,
  userCookie = '',
): Promise<LiveRoomCard[]> {
  const cached = partitionCache.get(partitionKey);
  if (cached && Date.now() - cached.at < PARTITION_TTL_MS) {
    return cached.items;
  }

  const cookie = await buildDouyinCookie(userCookie);
  const res = await fetch(`${DOUYIN_ORIGIN}/categorynew/${encodeURIComponent(partitionKey)}`, {
    headers: {
      'User-Agent': DOUYIN_UA,
      Referer: DOUYIN_REFERER,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
      Cookie: cookie,
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) {
    throw new Error(`抖音分类页请求失败 (HTTP ${res.status})`);
  }
  const html = await res.text();
  const pushes = html.matchAll(/self\.__pace_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)/g);

  const items: LiveRoomCard[] = [];
  const seen = new Set<string>();

  for (const match of pushes) {
    let chunk: string;
    try {
      chunk = JSON.parse(`"${match[1]}"`) as string;
    } catch {
      continue;
    }
    if (!chunk.includes('"web_rid":')) continue;
    const arrStart = chunk.indexOf('[');
    if (arrStart < 0) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(chunk.slice(arrStart));
    } catch {
      continue;
    }
    const rooms = findSsrRoomArray(parsed);
    if (!rooms) continue;

    for (const entry of rooms) {
      const webRid = String(entry.web_rid || '').trim();
      if (!webRid || seen.has(webRid)) continue;
      seen.add(webRid);
      const room = entry.room;
      const owner = room?.owner;
      const cover = pickUrlFromList(room?.cover) || (entry.cover ? normalizeHttpsUrl(entry.cover) : '');
      const avatar =
        pickUrlFromList(owner?.avatar_thumb) || (entry.avatar ? normalizeHttpsUrl(entry.avatar) : '');
      const online =
        parseOnlineCount(room?.room_view_stats?.display_value) ||
        parseOnlineCount(room?.user_count_str) ||
        parseOnlineCount(room?.stats?.user_count_str);

      items.push({
        platform: 'douyin',
        roomId: webRid,
        title: String(room?.title || `${owner?.nickname || webRid}的直播间`),
        anchorName: String(owner?.nickname || `抖音 ${webRid}`),
        avatar,
        cover,
        category: String(entry.tag_name || fallbackCategoryLabel || '抖音直播'),
        online,
        isLive: true,
      });
    }
  }

  partitionCache.set(partitionKey, { items, at: Date.now() });
  if (partitionCache.size > 30) {
    const oldest = partitionCache.keys().next().value;
    if (oldest) partitionCache.delete(oldest);
  }
  return items;
}

export async function getDouyinRecommend(
  partition?: { key: string; label?: string },
  page = 1,
  userCookie = '',
): Promise<LiveRoomCard[]> {
  // 全部热门：并行聚合综合热门(1_720) + 游戏(4_103) + 聊天(4_101)
  if (!partition) {
    const buckets =
      page === 1
        ? [
            { key: '1_720', label: '热门' },
            { key: '4_103', label: '游戏' },
          ]
        : page === 2
          ? [
              { key: '4_101', label: '聊天' },
              { key: '4_102', label: '音乐' },
            ]
          : [];
    if (!buckets.length) return [];

    const results = await Promise.all(
      buckets.map(b => fetchDouyinCategorySsr(b.key, b.label, userCookie).catch(() => [] as LiveRoomCard[])),
    );
    const seen = new Set<string>();
    const merged: LiveRoomCard[] = [];
    const maxLen = Math.max(...results.map(r => r.length), 0);
    for (let i = 0; i < maxLen; i++) {
      for (const arr of results) {
        const item = arr[i];
        if (!item || seen.has(item.roomId)) continue;
        seen.add(item.roomId);
        merged.push(item);
      }
    }
    return merged;
  }

  if (page > 1) return [];
  return fetchDouyinCategorySsr(partition.key, partition.label || '抖音直播', userCookie);
}

export interface DouyinSearchResult {
  items: LiveRoomCard[];
  notice?: string;
}

const DOUYIN_KEYWORD_PARTITIONS: Array<{ re: RegExp; key: string; label: string }> = [
  { re: /英雄联盟|lol|lpl|云顶|金铲铲/i, key: '1_1010014', label: '英雄联盟' },
  { re: /王者|kpl|农药/i, key: '1_1010045', label: '王者荣耀' },
  { re: /无畏契约|瓦罗兰特|valorant|瓦/i, key: '1_1010017', label: '无畏契约' },
  { re: /csgo|cs2|反恐/i, key: '1_1010003', label: 'CSGO' },
  { re: /音乐|唱歌|吉他|钢琴|电台/i, key: '4_102', label: '音乐' },
];

function parseDouyinSearchRoomCard(raw: unknown): LiveRoomCard | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const r = (obj.room && typeof obj.room === 'object' ? obj.room : obj) as DouyinEnterRoom & {
    web_rid?: string | number;
    owner?: {
      web_rid?: string | number;
      web_rid_str?: string;
      nickname?: string;
      avatar_thumb?: { url_list?: string[] };
    };
  };
  const owner = r.owner || (obj.owner as typeof r.owner);
  const webRid = String(
    owner?.web_rid || owner?.web_rid_str || r.web_rid || obj.web_rid || '',
  ).trim();
  if (!webRid) return null;
  const nickname = String(owner?.nickname || `抖音 ${webRid}`);
  return {
    platform: 'douyin',
    roomId: webRid,
    title: String(r.title || `${nickname}的直播间`),
    anchorName: nickname,
    avatar: pickUrlFromList(owner?.avatar_thumb),
    cover: pickUrlFromList(r.cover),
    category: '抖音直播',
    online:
      parseOnlineCount(r.room_view_stats?.display_value) ||
      parseOnlineCount(r.user_count_str) ||
      parseOnlineCount(r.stats?.user_count_str),
    isLive: r.status === undefined ? true : r.status === 2,
  };
}

export async function searchDouyinRooms(
  keyword: string,
  page = 1,
  userCookie = '',
): Promise<DouyinSearchResult> {
  const kw = keyword.trim();
  if (!kw) return { items: [] };

  // 1. 直接输入抖音链接、分享文案或 4~20 位房间号时，直接精准解析该房间
  const hasDouyinLink = /douyin\.com|amemv\.com|iesdouyin\.com/i.test(kw);
  if (page === 1 && (hasDouyinLink || /^\d{4,20}$/.test(kw))) {
    try {
      const target = hasDouyinLink ? kw.match(/https?:\/\/[^\s"'<>]+/i)?.[0] || kw : kw;
      const resolvedId = hasDouyinLink ? await resolveDouyinInput(target) : target;
      const status = await getDouyinRoomStatus(resolvedId, userCookie);
      return {
        items: [
          {
            platform: 'douyin',
            roomId: status.roomId,
            title: status.title,
            anchorName: status.anchorName,
            avatar: status.avatar,
            cover: status.cover,
            category: '抖音直播',
            online: status.online,
            isLive: status.isLive,
          },
        ],
      };
    } catch {
      if (hasDouyinLink) {
        return { items: [], notice: '未能解析该抖音直播间链接，请确认链接有效或主播已开播' };
      }
    }
  }

  let officialNotice: string | undefined;

  // 2. 已配置抖音登录 Cookie 时，调用抖音官方全站直播搜索接口（支持翻页）
  if (userCookie.trim()) {
    const safePage = Math.max(1, Math.min(5, page));
    const offset = (safePage - 1) * 20;
    const cookie = await buildDouyinCookie(userCookie);
    const params = new URLSearchParams({
      device_platform: 'webapp',
      aid: '6383',
      channel: 'channel_pc_web',
      search_channel: 'aweme_live',
      search_source: 'switch_tab',
      query_correct_type: '1',
      need_filter_settings: '1',
      list_type: 'single',
      cookie_enabled: 'true',
      keyword: kw,
      offset: String(offset),
      count: '20',
    });

    const endpoints = [
      {
        url: `https://live.douyin.com/aweme/v1/web/live/search/?${params.toString()}`,
        referer: 'https://live.douyin.com/',
      },
      {
        url: `https://www.douyin.com/aweme/v1/web/live/search/?${params.toString()}`,
        referer: 'https://www.douyin.com/search/',
      },
    ];

    for (const ep of endpoints) {
      try {
        const res = await fetch(ep.url, {
          headers: {
            'User-Agent': DOUYIN_UA,
            Referer: ep.referer,
            Accept: 'application/json, text/plain, */*',
            'Accept-Language': 'zh-CN,zh;q=0.9',
            Cookie: cookie,
          },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) continue;
        const json = (await res.json().catch(() => null)) as {
          status_code?: number;
          status_msg?: string;
          data?: Array<{
            lives?: {
              rawdata?: string;
              room_info?: Record<string, unknown>;
            };
          }>;
        } | null;
        if (!json) continue;
        if (json.status_code === 2483) {
          officialNotice = '抖音全站搜索需登录态，当前抖音 Cookie 已失效或不含登录会话，请在设置中更新';
          break;
        }
        if (json.status_code !== 0) {
          officialNotice = json.status_msg
            ? `抖音官方搜索受限：${json.status_msg}`
            : `抖音官方搜索返回状态 ${json.status_code}`;
          continue;
        }
        const cards: LiveRoomCard[] = [];
        const seen = new Set<string>();
        for (const row of json.data || []) {
          let parsed: unknown = null;
          if (row?.lives?.rawdata) {
            try {
              parsed = JSON.parse(row.lives.rawdata);
            } catch {
              parsed = null;
            }
          } else if (row?.lives?.room_info) {
            parsed = row.lives.room_info;
          }
          const card = parseDouyinSearchRoomCard(parsed);
          if (!card || seen.has(card.roomId)) continue;
          seen.add(card.roomId);
          cards.push(card);
        }
        if (cards.length > 0 || safePage > 1) {
          return { items: cards };
        }
        break;
      } catch {
        // try next endpoint
      }
    }
  } else {
    officialNotice =
      '抖音全站关键词搜索需登录态，游客模式仅匹配热门分区与房间号/分享链接；可在设置页填写抖音 Cookie 解锁完整搜索';
  }

  if (page > 1) {
    return { items: [], notice: officialNotice };
  }

  // 3. 游客模式 / 官方搜索受限兜底：在热门/游戏/聊天/音乐及关键词相关分区 SSR 池中匹配
  const lower = kw.toLowerCase();
  const buckets: Array<{ key: string; label: string }> = [
    { key: '1_720', label: '热门' },
    { key: '4_103', label: '游戏' },
    { key: '4_101', label: '聊天' },
    { key: '4_102', label: '音乐' },
  ];
  for (const extra of DOUYIN_KEYWORD_PARTITIONS) {
    if (extra.re.test(kw) && !buckets.some(b => b.key === extra.key)) {
      buckets.push({ key: extra.key, label: extra.label });
    }
  }

  const pools = await Promise.all(
    buckets.map(b => fetchDouyinCategorySsr(b.key, b.label, userCookie).catch(() => [] as LiveRoomCard[])),
  );
  const seen = new Set<string>();
  const matched: LiveRoomCard[] = [];
  for (const list of pools) {
    for (const card of list) {
      if (seen.has(card.roomId)) continue;
      const hay = `${card.anchorName} ${card.title} ${card.category} ${card.roomId}`.toLowerCase();
      if (hay.includes(lower)) {
        seen.add(card.roomId);
        matched.push(card);
      }
    }
  }
  return {
    items: matched.slice(0, 20),
    notice: matched.length === 0 ? officialNotice : undefined,
  };
}

// ==================== Douyin Live Danmaku Config & Signature ====================

const DOUYIN_DANMU_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';
const DOUYIN_DANMU_SDK_VERSION = '1.3.0';

type DouyinSignFn = (msStub: string, userAgent: string) => string;
let cachedDouyinSignFn: DouyinSignFn | null = null;

function loadDouyinSignFn(): DouyinSignFn {
  if (cachedDouyinSignFn) return cachedDouyinSignFn;
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(dir, '../../js-lib/douyin-webmssdk.js'),
    path.resolve(dir, '../../../server/js-lib/douyin-webmssdk.js'),
    path.resolve(process.cwd(), 'server/js-lib/douyin-webmssdk.js'),
  ];
  const scriptPath = candidates.find(p => fs.existsSync(p));
  if (!scriptPath) {
    throw new Error('缺少抖音弹幕签名脚本 server/js-lib/douyin-webmssdk.js');
  }
  const code = fs.readFileSync(scriptPath, 'utf8');
  const ctx: Record<string, unknown> = {
    console,
    Date,
    Math,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Uint8Array,
    Int8Array,
    Uint16Array,
    Uint32Array,
    Int32Array,
    Float32Array,
    Float64Array,
    ArrayBuffer,
    DataView,
    JSON,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    escape,
    unescape,
    atob: (s: string) => Buffer.from(s, 'base64').toString('binary'),
    btoa: (s: string) => Buffer.from(s, 'binary').toString('base64'),
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  vm.runInNewContext(code, ctx, { timeout: 5000 });
  const fn = ctx.getMSSDKSignature;
  if (typeof fn !== 'function') {
    throw new Error('抖音弹幕签名脚本初始化失败');
  }
  cachedDouyinSignFn = fn as DouyinSignFn;
  return cachedDouyinSignFn;
}

function generateDouyinWsSignature(roomId: string, userUniqueId: string): string {
  const stubStr = [
    'live_id=1',
    'aid=6383',
    'version_code=180800',
    `webcast_sdk_version=${DOUYIN_DANMU_SDK_VERSION}`,
    `room_id=${roomId}`,
    'sub_room_id=',
    'sub_channel_id=',
    'did_rule=3',
    `user_unique_id=${userUniqueId}`,
    'device_platform=web',
    'device_type=',
    'ac=',
    'identity=audience',
  ].join(',');
  const msStub = crypto.createHash('md5').update(stubStr).digest('hex');
  const signFn = loadDouyinSignFn();
  let sig = '';
  for (let i = 0; i < 12; i++) {
    sig = String(signFn(msStub, DOUYIN_DANMU_UA) || '');
    if (sig && !/[-=+/]/.test(sig)) {
      return sig;
    }
  }
  if (!sig) {
    throw new Error('生成抖音弹幕签名失败');
  }
  return encodeURIComponent(sig);
}

function randomDouyinUserUniqueId(): string {
  const suffix = String(crypto.randomInt(100_000_000_000, 999_999_999_999)).padStart(12, '0');
  const tail = String(crypto.randomInt(10_000, 99_999));
  return `73${suffix}${tail}`;
}

export interface DouyinDanmuConfig {
  webRid: string;
  roomId: string;
  userUniqueId: string;
  cookie: string;
  userAgent: string;
  urls: string[];
}

export async function getDouyinDanmuConfig(
  webRidInput: string,
  userCookie = '',
): Promise<DouyinDanmuConfig> {
  const webRid = normalizeDouyinRoomId(webRidInput);
  const baseCookie = await buildDouyinCookie(userCookie, false);

  let realRoomId = '';
  let userUniqueId = '';
  let finalTtwid = extractCookieValue(baseCookie, 'ttwid');

  // 1. 拉取直播间页面，获取与当前会话一致的 ttwid、真实 roomId 与 user_unique_id
  try {
    const pageRes = await fetch(`${DOUYIN_ORIGIN}/${webRid}`, {
      headers: {
        'User-Agent': DOUYIN_DANMU_UA,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
        Cookie: baseCookie,
      },
      signal: AbortSignal.timeout(12_000),
    });
    const setCookies =
      typeof pageRes.headers.getSetCookie === 'function'
        ? pageRes.headers.getSetCookie()
        : [pageRes.headers.get('set-cookie') || ''];
    const ttwidFromPage = setCookies.join('; ').match(/ttwid=([^;]+)/)?.[1]?.trim();
    if (ttwidFromPage) {
      finalTtwid = ttwidFromPage;
      cachedTtwid = { value: ttwidFromPage, at: Date.now() };
    }
    const html = await pageRes.text();
    const roomMatch =
      html.match(/roomId[\\"]*:[\\"]*(\d{15,22})/) ||
      html.match(/"id_str"[\\"]*:[\\"]*(\d{15,22})/);
    if (roomMatch?.[1]) {
      realRoomId = roomMatch[1];
    }
    const uidMatch = html.match(/user_unique_id[\\"]*:[\\"]*(\d{15,22})/);
    if (uidMatch?.[1]) {
      userUniqueId = uidMatch[1];
    }
  } catch {
    // fall back to enter API below
  }

  // 2. 兜底通过 webcast/room/web/enter/ 获取真实 roomId
  if (!realRoomId) {
    const enter = await fetchDouyinEnter(webRid, userCookie);
    const room = enter?.data?.data?.[0];
    if (room?.id_str && /^\d+$/.test(room.id_str)) {
      realRoomId = room.id_str;
    }
  }

  if (!realRoomId) {
    throw new Error('未能获取抖音直播间真实房间号（主播可能未开播）');
  }

  if (!finalTtwid) {
    finalTtwid = await getTtwid(true).catch(() => '');
  }
  if (!userUniqueId) {
    userUniqueId = randomDouyinUserUniqueId();
  }

  const trimmedUserCookie = userCookie.trim();
  const wsCookie = trimmedUserCookie
    ? extractCookieValue(trimmedUserCookie, 'ttwid')
      ? trimmedUserCookie
      : finalTtwid
        ? `${trimmedUserCookie}; ttwid=${finalTtwid}`
        : trimmedUserCookie
    : finalTtwid
      ? `ttwid=${finalTtwid}`
      : '';

  const sig = generateDouyinWsSignature(realRoomId, userUniqueId);
  const ts = Date.now();
  const qs =
    new URLSearchParams({
      app_name: 'douyin_web',
      version_code: '180800',
      webcast_sdk_version: DOUYIN_DANMU_SDK_VERSION,
      update_version_code: DOUYIN_DANMU_SDK_VERSION,
      compress: 'gzip',
      cursor: `h-1_t-${ts}_r-1_d-1_u-1`,
      host: DOUYIN_ORIGIN,
      aid: '6383',
      live_id: '1',
      did_rule: '3',
      debug: 'false',
      maxCacheMessageNumber: '20',
      endpoint: 'live_pc',
      support_wrds: '1',
      im_path: '/webcast/im/fetch/',
      user_unique_id: userUniqueId,
      device_platform: 'web',
      cookie_enabled: 'true',
      screen_width: '1920',
      screen_height: '1080',
      browser_language: 'zh-CN',
      browser_platform: 'Win32',
      browser_name: 'Mozilla',
      browser_version: DOUYIN_DANMU_UA.replace('Mozilla/', ''),
      browser_online: 'true',
      tz_name: 'Asia/Shanghai',
      identity: 'audience',
      room_id: realRoomId,
      heartbeatDuration: '0',
    }).toString() + `&signature=${sig}`;

  return {
    webRid,
    roomId: realRoomId,
    userUniqueId,
    cookie: wsCookie,
    userAgent: DOUYIN_DANMU_UA,
    urls: [
      `wss://webcast5-ws-web-lf.douyin.com/webcast/im/push/v2/?${qs}`,
      `wss://webcast3-ws-web-lq.douyin.com/webcast/im/push/v2/?${qs}`,
      `wss://webcast5-ws-web-hl.douyin.com/webcast/im/push/v2/?${qs}`,
    ],
  };
}
