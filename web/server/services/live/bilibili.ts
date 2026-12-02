import { resilientFetch } from './http.js';
import type {
  LiveQualityOption,
  LiveResolvedRoom,
  LiveRoomCard,
  LiveRoomStatus,
  LiveStreamSource,
} from './types.js';
import { decodeHtmlEntities, normalizeHttpsUrl, signWbi, type WbiImgKeys } from './wbi.js';

const BILI_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const BILI_REFERER = 'https://live.bilibili.com/';
const BILI_ORIGIN = 'https://live.bilibili.com';

const VALID_QUALITIES = [80, 150, 250, 400, 10000, 15000, 20000, 30000];

interface CachedWbi {
  keys: WbiImgKeys;
  at: number;
}

interface CachedBuvid {
  b3: string;
  b4: string;
  at: number;
}

let cachedWbi: CachedWbi | null = null;
let cachedBuvid: CachedBuvid | null = null;

function isTrustedStreamHost(host: string): boolean {
  return ['bilibili.com', 'bilivideo.com', 'bilivideo.cn', 'biliapi.net', 'hdslb.com', 'smtcdns.net', 'bytefcdnrd.com'].some(
    d => host === d || host.endsWith('.' + d),
  );
}

function parseCookieField(cookie: string, key: string): string {
  const re = new RegExp(`(?:^|;\\s*)${key}=([^;]+)`);
  return re.exec(cookie)?.[1]?.trim() || '';
}

async function ensureAnonymousBuvid(): Promise<CachedBuvid> {
  if (cachedBuvid && Date.now() - cachedBuvid.at < 6 * 60 * 60 * 1000) {
    return cachedBuvid;
  }
  try {
    const res = await resilientFetch('https://api.bilibili.com/x/frontend/finger/spi', {
      headers: { 'User-Agent': BILI_UA, Referer: 'https://www.bilibili.com/' },
      timeoutMs: 4_500,
    });
    const json = (await res.json()) as { code?: number; data?: { b_3?: string; b_4?: string } };
    if (json.code === 0 && json.data?.b_3) {
      cachedBuvid = {
        b3: json.data.b_3,
        b4: json.data.b_4 || '',
        at: Date.now(),
      };
      return cachedBuvid;
    }
  } catch {
    // ignore fallback
  }
  const fallback = { b3: '00000000-0000-0000-0000-000000000000infoc', b4: '', at: Date.now() };
  cachedBuvid = fallback;
  return fallback;
}

async function buildHeaders(userCookie?: string, referer = BILI_REFERER): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'User-Agent': BILI_UA,
    Referer: referer,
    Origin: new URL(referer).origin,
    Accept: 'application/json, text/plain, */*',
  };
  const trimmed = (userCookie || '').trim();
  if (trimmed) {
    if (!/buvid3=/i.test(trimmed)) {
      const buvid = await ensureAnonymousBuvid();
      headers.Cookie = `${trimmed}; buvid3=${buvid.b3}${buvid.b4 ? `; buvid4=${buvid.b4}` : ''}`;
    } else {
      headers.Cookie = trimmed;
    }
  } else {
    const buvid = await ensureAnonymousBuvid();
    headers.Cookie = `buvid3=${buvid.b3}${buvid.b4 ? `; buvid4=${buvid.b4}` : ''}`;
  }
  return headers;
}

async function fetchBiliJson<T = Record<string, unknown>>(
  url: string,
  userCookie?: string,
  referer = BILI_REFERER,
): Promise<T> {
  const headers = await buildHeaders(userCookie, referer);
  const res = await resilientFetch(url, {
    headers,
    timeoutMs: 6_000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`B 站接口 HTTP ${res.status}`);
  }
  const json = (await res.json()) as { code?: number; message?: string; msg?: string; data?: T };
  if (json.code !== 0) {
    throw new Error(`B 站接口错误 (${json.code}): ${json.message || json.msg || '请求失败'}`);
  }
  return (json.data ?? {}) as T;
}

async function ensureWbiKeys(userCookie?: string): Promise<WbiImgKeys> {
  if (cachedWbi && Date.now() - cachedWbi.at < 30 * 60 * 1000) {
    return cachedWbi.keys;
  }
  const headers = await buildHeaders(userCookie, 'https://www.bilibili.com/');
  const res = await resilientFetch('https://api.bilibili.com/x/web-interface/nav', {
    headers,
    timeoutMs: 5_000,
  });
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`获取 B 站 WBI 密钥失败 (HTTP ${res.status})`);
  }
  const json = (await res.json()) as { data?: { wbi_img?: WbiImgKeys } };
  const keys = json.data?.wbi_img;
  if (!keys?.img_url || !keys?.sub_url) {
    throw new Error('B 站未返回 WBI 签名密钥');
  }
  cachedWbi = { keys, at: Date.now() };
  return keys;
}

export function normalizeBilibiliRoomId(input: string): string {
  const s = input.trim();
  if (/^\d+$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.endsWith('bilibili.com')) {
      const m = /\/(\d+)/.exec(u.pathname);
      if (m) return m[1];
    }
  } catch {
    // ignore
  }
  throw new Error('无效的 B 站直播间号或链接');
}

export async function resolveBilibiliRoom(
  rawRoomId: string,
  quality = 10000,
  userCookie?: string,
): Promise<LiveResolvedRoom> {
  const inputId = normalizeBilibiliRoomId(rawRoomId);
  const qn = VALID_QUALITIES.includes(Number(quality)) ? Number(quality) : 10000;

  const init = await fetchBiliJson<{
    room_id?: number;
    uid?: number;
    live_status?: number;
    encrypted?: boolean;
    is_locked?: boolean;
    is_hidden?: boolean;
  }>(`https://api.live.bilibili.com/room/v1/Room/room_init?id=${inputId}`, userCookie);

  const realRoomId = String(init.room_id || inputId);
  const isLive = init.live_status === 1;

  const [info, anchor] = await Promise.all([
    fetchBiliJson<{
      title?: string;
      user_cover?: string;
      keyframe?: string;
      online?: number;
      uid?: number;
    }>(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${realRoomId}`, userCookie).catch(
      () => ({} as Record<string, never>),
    ),
    fetchBiliJson<{ info?: { uname?: string; face?: string } }>(
      `https://api.live.bilibili.com/live_user/v1/UserInfo/get_anchor_in_room?roomid=${realRoomId}`,
      userCookie,
    ).catch(() => ({} as { info?: { uname?: string; face?: string } })),
  ]);

  const anchorName = anchor.info?.uname || `UP ${init.uid || info.uid || realRoomId}`;
  const avatar = normalizeHttpsUrl(anchor.info?.face);
  const cover = normalizeHttpsUrl(info.user_cover || info.keyframe);
  const title = decodeHtmlEntities(info.title || `B 站直播间 ${realRoomId}`);

  if (!isLive) {
    return {
      platform: 'bilibili',
      roomId: realRoomId,
      inputId,
      title,
      anchorName,
      anchorId: String(init.uid || info.uid || ''),
      avatar,
      cover,
      isLive: false,
      online: Number(info.online || 0),
      qualities: [],
      requestedQuality: qn,
      lines: [],
      sources: [],
    };
  }
  if (init.encrypted || init.is_locked || init.is_hidden) {
    throw new Error('该 B 站直播间存在访问限制');
  }

  const play = await fetchBiliJson<{
    playurl_info?: {
      playurl?: {
        g_qn_desc?: Array<{ qn: number; desc: string }>;
        stream?: Array<{
          protocol_name?: string;
          format?: Array<{
            format_name?: string;
            codec?: Array<{
              codec_name?: string;
              drm?: boolean;
              current_qn?: number;
              accept_qn?: number[];
              base_url?: string;
              url_info?: Array<{ host?: string; extra?: string }>;
            }>;
          }>;
        }>;
      };
    };
  }>(
    `https://api.live.bilibili.com/xlive/web-room/v2/index/getRoomPlayInfo?room_id=${realRoomId}&protocol=0,1&format=0,1,2&codec=0&qn=${qn}&platform=web&ptype=8`,
    userCookie,
  );

  const sources: LiveStreamSource[] = [];
  const acceptedQn = new Set<number>();
  const streamHeaders = {
    Referer: BILI_REFERER,
    Origin: BILI_ORIGIN,
    'User-Agent': BILI_UA,
  };

  for (const stream of play.playurl_info?.playurl?.stream || []) {
    for (const fmt of stream.format || []) {
      const fmtName = fmt.format_name || '';
      const kind: 'flv' | 'hls' = fmtName === 'flv' ? 'flv' : 'hls';
      for (const codec of fmt.codec || []) {
        if (codec.codec_name !== 'avc' || codec.drm) continue;
        for (const aqn of codec.accept_qn || []) acceptedQn.add(aqn);
        for (const u of codec.url_info || []) {
          if (!u.host || !codec.base_url) continue;
          try {
            const parsed = new URL(u.host + codec.base_url + (u.extra || ''));
            if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') continue;
            if (!isTrustedStreamHost(parsed.hostname)) continue;
            sources.push({
              url: parsed.href,
              type: kind,
              quality: codec.current_qn || qn,
              line: `${kind.toUpperCase()} · ${parsed.hostname.split('.')[0]}`,
              headers: streamHeaders,
            });
          } catch {
            // skip malformed url
          }
        }
      }
    }
  }

  // FLV 优先：连续流更适合双房对齐的本地缓冲
  sources.sort((a, b) => Number(b.type === 'flv') - Number(a.type === 'flv'));

  const qualities: LiveQualityOption[] = (play.playurl_info?.playurl?.g_qn_desc || [])
    .filter(item => acceptedQn.has(item.qn))
    .map(item => ({ value: item.qn, label: item.desc }));

  return {
    platform: 'bilibili',
    roomId: realRoomId,
    inputId,
    title,
    anchorName,
    anchorId: String(init.uid || info.uid || ''),
    avatar,
    cover,
    isLive: true,
    online: Number(info.online || 0),
    qualities: qualities.length ? qualities : [{ value: qn, label: '默认画质' }],
    requestedQuality: sources[0]?.quality ?? qn,
    lines: sources.map((s, idx) => ({ value: String(idx), label: s.line || `线路 ${idx + 1}` })),
    line: '0',
    sources,
  };
}

export async function getBilibiliRoomStatus(
  rawRoomId: string,
  userCookie?: string,
): Promise<LiveRoomStatus> {
  const roomId = normalizeBilibiliRoomId(rawRoomId);
  const info = await fetchBiliJson<{
    room_id?: number;
    uid?: number;
    title?: string;
    live_status?: number;
    online?: number;
    user_cover?: string;
    keyframe?: string;
  }>(`https://api.live.bilibili.com/room/v1/Room/get_info?room_id=${roomId}`, userCookie);

  const realId = String(info.room_id || roomId);
  const anchor = await fetchBiliJson<{ info?: { uname?: string; face?: string } }>(
    `https://api.live.bilibili.com/live_user/v1/UserInfo/get_anchor_in_room?roomid=${realId}`,
    userCookie,
  ).catch(() => ({} as { info?: { uname?: string; face?: string } }));

  return {
    platform: 'bilibili',
    roomId: realId,
    isLive: info.live_status === 1,
    title: decodeHtmlEntities(info.title || `B 站直播间 ${realId}`),
    anchorName: anchor.info?.uname || `UP ${info.uid || realId}`,
    avatar: normalizeHttpsUrl(anchor.info?.face),
    cover: normalizeHttpsUrl(info.user_cover || info.keyframe),
    online: Number(info.online || 0),
  };
}

export async function getBilibiliRecommend(
  area: { parentAreaId: number; areaId: number } | undefined,
  page = 1,
  userCookie?: string,
): Promise<LiveRoomCard[]> {
  let url: string;
  if (area && (area.parentAreaId > 0 || area.areaId > 0)) {
    const qs = new URLSearchParams({
      platform: 'web',
      parent_area_id: String(area.parentAreaId),
      area_id: String(area.areaId),
      sort_type: 'online',
      page: String(page),
      page_size: '24',
    }).toString();
    url = `https://api.live.bilibili.com/room/v3/area/getRoomList?${qs}`;
  } else {
    const keys = await ensureWbiKeys(userCookie).catch(() => undefined);
    const params = {
      platform: 'web',
      sort: 'online',
      page_size: 24,
      page,
    };
    const qs = keys
      ? signWbi(params, keys)
      : new URLSearchParams(
          Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]),
        ).toString();
    url = `https://api.live.bilibili.com/xlive/web-interface/v1/second/getListByArea?${qs}`;
  }

  const data = await fetchBiliJson<{
    list?: Array<{
      roomid?: number;
      title?: string;
      uname?: string;
      face?: string;
      cover?: string;
      system_cover?: string;
      user_cover?: string;
      area_name?: string;
      online?: number;
    }>;
  }>(url, userCookie);

  return (data.list || [])
    .filter(item => item.roomid)
    .map(item => ({
      platform: 'bilibili' as const,
      roomId: String(item.roomid),
      title: decodeHtmlEntities(item.title || ''),
      anchorName: item.uname || '',
      avatar: normalizeHttpsUrl(item.face),
      cover: normalizeHttpsUrl(item.cover || item.user_cover || item.system_cover),
      category: item.area_name || '哔哩哔哩',
      online: Number(item.online || 0),
      isLive: true,
    }));
}

export async function searchBilibiliRooms(
  keyword: string,
  page = 1,
  userCookie?: string,
): Promise<LiveRoomCard[]> {
  const keys = await ensureWbiKeys(userCookie).catch(() => undefined);
  const params = {
    search_type: 'live_room',
    keyword,
    page,
    page_size: 20,
  };
  const qs = keys
    ? signWbi(params, keys)
    : new URLSearchParams(
        Object.entries(params).map(([k, v]): [string, string] => [k, String(v)]),
      ).toString();

  const data = await fetchBiliJson<{
    result?: Array<{
      roomid?: number;
      title?: string;
      uname?: string;
      uface?: string;
      user_cover?: string;
      cover?: string;
      cate_name?: string;
      online?: number;
      live_status?: number;
    }>;
  }>(
    `https://api.bilibili.com/x/web-interface/wbi/search/type?${qs}`,
    userCookie,
    'https://search.bilibili.com/',
  );

  return (data.result || [])
    .filter(item => item.roomid)
    .map(item => ({
      platform: 'bilibili' as const,
      roomId: String(item.roomid),
      title: decodeHtmlEntities(item.title || ''),
      anchorName: decodeHtmlEntities(item.uname || ''),
      avatar: normalizeHttpsUrl(item.uface),
      cover: normalizeHttpsUrl(item.user_cover || item.cover),
      category: item.cate_name || '哔哩哔哩',
      online: Number(item.online || 0),
      isLive: item.live_status === 1,
    }));
}

export interface BilibiliDanmuConfig {
  roomId: number;
  hosts: string[];
  token: string;
  uid: number;
  buvid: string;
}

export async function getBilibiliDanmuConfig(
  rawRoomId: string,
  userCookie?: string,
): Promise<BilibiliDanmuConfig> {
  const inputId = normalizeBilibiliRoomId(rawRoomId);
  const init = await fetchBiliJson<{ room_id?: number }>(
    `https://api.live.bilibili.com/room/v1/Room/room_init?id=${inputId}`,
    userCookie,
  );
  const room = Number(init.room_id || inputId);
  const keys = await ensureWbiKeys(userCookie);
  const qs = signWbi({ id: room, type: 0, web_location: '444.8' }, keys);
  const cfg = await fetchBiliJson<{
    token?: string;
    host_list?: Array<{ host?: string; wss_port?: number }>;
  }>(`https://api.live.bilibili.com/xlive/web-room/v1/index/getDanmuInfo?${qs}`, userCookie);

  const hosts = (cfg.host_list || [])
    .filter(x => typeof x.host === 'string' && /^[\w.-]+\.chat\.bilibili\.com$/.test(x.host))
    .map(x => {
      const port = Number(x.wss_port);
      return Number.isInteger(port) && port > 0 && port !== 443 ? `${x.host}:${port}` : x.host!;
    });

  if (!cfg.token || !hosts.length) {
    throw new Error('B 站弹幕鉴权暂不可用');
  }

  const trimmed = (userCookie || '').trim();
  const uid = Number(parseCookieField(trimmed, 'DedeUserID') || 0);
  let buvid = parseCookieField(trimmed, 'buvid3');
  if (!buvid) {
    buvid = (await ensureAnonymousBuvid()).b3;
  }

  return {
    roomId: room,
    hosts: [...new Set(hosts)],
    token: cfg.token,
    uid: Number.isFinite(uid) ? uid : 0,
    buvid,
  };
}
