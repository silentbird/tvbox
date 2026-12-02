import type {
  LiveLineOption,
  LiveQualityOption,
  LiveResolvedRoom,
  LiveRoomCard,
  LiveRoomStatus,
} from './types.js';
import { decodeHtmlEntities, jsonAt, md5, normalizeHttpsUrl } from './wbi.js';

const DOUYU_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const DOUYU_REFERER = 'https://www.douyu.com/';
const DOUYU_ORIGIN = 'https://www.douyu.com';
const DOUYU_DID = '10000000000000000000000000001501';

export function normalizeDouyuRoomId(input: string): string {
  const s = input.trim();
  if (/^\d+$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.endsWith('douyu.com')) {
      const m = /^\/(?:topic\/[^/]+)?.*?(\d+)/.exec(u.pathname) || /rid=(\d+)/.exec(u.search);
      if (m) return m[1];
      const seg = u.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
      if (seg) return seg;
    }
  } catch {
    // ignore
  }
  throw new Error('无效的斗鱼直播间号或链接');
}

interface DouyuRoomMeta {
  room?: {
    room_id?: number | string;
    room_name?: string;
    nickname?: string;
    owner_name?: string;
    owner_uid?: number | string;
    show_status?: number | string;
    room_pic?: string;
    avatar?: string | { big?: string; middle?: string; small?: string };
    owner_avatar?: string;
    avatar_mid?: string;
    avatar_small?: string;
    room_biz_all?: { hot?: string | number };
    online?: number;
    multirates?: Array<{ rate: number; name?: string; bit?: number }>;
  };
}

function parseDouyuFlightPage(page: string): DouyuRoomMeta | null {
  let flight = '';
  for (const match of page.matchAll(/self\.__next_f\.push\(\s*/g)) {
    const chunk = jsonAt(page, match.index + match[0].length);
    if (Array.isArray(chunk) && chunk[0] === 1 && typeof chunk[1] === 'string') {
      flight += chunk[1];
    }
  }
  for (const text of [flight, page]) {
    for (const match of text.matchAll(/"roomInfo"\s*:\s*/g)) {
      const info = jsonAt(text, match.index + match[0].length) as DouyuRoomMeta | null;
      if (info?.room && /^\d+$/.test(String(info.room.room_id || ''))) {
        return info;
      }
    }
  }
  return null;
}

async function fetchDouyuMeta(rawRoomId: string): Promise<{ rid: string; meta: DouyuRoomMeta }> {
  let rid = normalizeDouyuRoomId(rawRoomId);
  if (!/^\d+$/.test(rid)) {
    const pageRes = await fetch(`https://www.douyu.com/${encodeURIComponent(rid)}`, {
      headers: { 'User-Agent': DOUYU_UA, Referer: DOUYU_REFERER },
      signal: AbortSignal.timeout(12_000),
    });
    if (pageRes.ok) {
      const page = await pageRes.text();
      const m = /(?:"room_id"|\$ROOM\.room_id)\s*[:=]\s*"?(\d+)/.exec(page);
      if (m) rid = m[1];
    }
  }
  if (!/^\d+$/.test(rid)) {
    throw new Error('斗鱼链接未解析出有效房间号');
  }

  let meta: DouyuRoomMeta | null = null;
  try {
    const res = await fetch(`https://www.douyu.com/betard/${rid}`, {
      headers: { 'User-Agent': DOUYU_UA, Referer: DOUYU_REFERER },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      meta = (await res.json()) as DouyuRoomMeta;
    }
  } catch {
    // fallback to HTML flight payload
  }

  if (!meta?.room?.room_id) {
    const pageRes = await fetch(`https://www.douyu.com/${rid}`, {
      headers: { 'User-Agent': DOUYU_UA, Referer: DOUYU_REFERER },
      signal: AbortSignal.timeout(12_000),
    });
    if (pageRes.ok) {
      meta = parseDouyuFlightPage(await pageRes.text());
    }
  }

  if (!meta?.room) {
    throw new Error('斗鱼暂未返回房间资料');
  }
  return { rid: String(meta.room.room_id || rid), meta };
}

function extractDouyuAvatar(room: NonNullable<DouyuRoomMeta['room']>): string {
  const candidates: Array<string | undefined> = [
    typeof room.avatar === 'object' ? room.avatar?.big : undefined,
    room.owner_avatar,
    typeof room.avatar === 'string' ? room.avatar : undefined,
    room.avatar_mid,
    typeof room.avatar === 'object' ? room.avatar?.middle : undefined,
    room.avatar_small,
  ];
  for (const c of candidates) {
    const u = normalizeHttpsUrl(c);
    if (u) return u;
  }
  return '';
}

/** 斗鱼 N 轮 MD5 鉴权（移植自 FreeCast douyuAuth） */
function computeDouyuAuth(
  rid: string,
  timestamp: string,
  data: { enc_time?: number; key?: string; rand_str?: string; is_special?: number },
): string {
  if (
    !Number.isInteger(data.enc_time) ||
    (data.enc_time ?? -1) < 0 ||
    (data.enc_time ?? 99999) > 10000 ||
    typeof data.key !== 'string' ||
    typeof data.rand_str !== 'string'
  ) {
    throw new Error('斗鱼鉴权参数异常');
  }
  let value = data.rand_str;
  for (let i = 0; i < data.enc_time!; i++) {
    value = md5(value + data.key);
  }
  return md5(value + data.key + (data.is_special === 1 ? '' : rid + timestamp));
}

export async function resolveDouyuRoom(
  rawRoomId: string,
  quality = 0,
  line = '',
): Promise<LiveResolvedRoom> {
  const { rid, meta } = await fetchDouyuMeta(rawRoomId);
  const room = meta.room!;
  const isLive = Number(room.show_status) === 1;
  const anchorName = room.nickname || room.owner_name || `斗鱼 ${rid}`;
  const avatar = extractDouyuAvatar(room);
  const cover = normalizeHttpsUrl(room.room_pic);
  const title = decodeHtmlEntities(room.room_name || `斗鱼直播 ${rid}`);
  const online = Number(room.online || room.room_biz_all?.hot || 0);

  if (!isLive) {
    return {
      platform: 'douyu',
      roomId: rid,
      inputId: rawRoomId,
      title,
      anchorName,
      anchorId: String(room.owner_uid || ''),
      avatar,
      cover,
      isLive: false,
      online,
      qualities: [],
      requestedQuality: 0,
      lines: [],
      sources: [],
    };
  }

  const encRes = await fetch(
    `https://www.douyu.com/wgapi/livenc/liveweb/websec/getEncryption?did=${DOUYU_DID}`,
    {
      headers: { 'User-Agent': DOUYU_UA, Referer: `https://www.douyu.com/${rid}` },
      signal: AbortSignal.timeout(10_000),
    },
  );
  if (!encRes.ok) throw new Error(`斗鱼鉴权接口失败 (HTTP ${encRes.status})`);
  const encryption = (await encRes.json()) as {
    error?: number;
    data?: { enc_data?: string; enc_time?: number; key?: string; rand_str?: string; is_special?: number };
  };
  if (encryption.error !== 0 || !encryption.data?.enc_data) {
    throw new Error('斗鱼直播鉴权不可用');
  }

  const headerDate = Date.parse(encRes.headers.get('date') || '');
  const ts = String(Math.floor((Number.isFinite(headerDate) ? headerDate : Date.now()) / 1000));
  const rate = Number.isSafeInteger(Number(quality)) && Number(quality) >= 0 && Number(quality) < 10000 ? Number(quality) : 0;
  const safeLine = typeof line === 'string' && /^[\w-]{0,40}$/.test(line) ? line : '';

  const body = new URLSearchParams({
    enc_data: encryption.data.enc_data,
    tt: ts,
    did: DOUYU_DID,
    auth: computeDouyuAuth(rid, ts, encryption.data),
    cdn: safeLine,
    rate: String(rate),
    hevc: '0',
    fa: '0',
    ive: '0',
  });

  const playRes = await fetch(`https://www.douyu.com/lapi/live/getH5PlayV1/${rid}`, {
    method: 'POST',
    headers: {
      'User-Agent': DOUYU_UA,
      Referer: `https://www.douyu.com/${rid}`,
      Origin: DOUYU_ORIGIN,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
    signal: AbortSignal.timeout(12_000),
  });
  if (!playRes.ok) throw new Error(`斗鱼线路接口失败 (HTTP ${playRes.status})`);
  const playJson = (await playRes.json()) as {
    error?: number;
    msg?: string;
    data?: {
      rtmp_url?: string;
      rtmp_live?: string;
      rate?: number;
      cdn?: string;
      multirates?: Array<{ rate: number; name?: string; bit?: number }>;
      cdnsWithName?: Array<{ cdn?: string; name?: string }>;
    };
  };

  if (playJson.error !== 0 || !playJson.data?.rtmp_url || !playJson.data.rtmp_live) {
    throw new Error(`斗鱼未返回可播放线路: ${playJson.msg || playJson.error || '未知错误'}`);
  }

  const d = playJson.data;
  const mediaUrl = `${d.rtmp_url!.replace(/\/$/, '')}/${d.rtmp_live!}`;
  const kind: 'flv' | 'hls' = /\.m3u8(?:\?|$)/i.test(mediaUrl) ? 'hls' : 'flv';

  const qualities: LiveQualityOption[] = (d.multirates || room.multirates || []).map(q => ({
    value: q.rate,
    label: q.name || (q.bit ? `${q.bit} kbps` : '原画'),
  }));
  const lines: LiveLineOption[] = (d.cdnsWithName || [])
    .filter(x => typeof x.cdn === 'string' && /^[\w-]{1,40}$/.test(x.cdn))
    .map((x, idx) => ({ value: x.cdn!, label: x.name || `线路 ${idx + 1}` }));

  const activeLine = d.cdn || safeLine || lines[0]?.value || '';

  return {
    platform: 'douyu',
    roomId: rid,
    inputId: rawRoomId,
    title,
    anchorName,
    anchorId: String(room.owner_uid || ''),
    avatar,
    cover,
    isLive: true,
    online,
    qualities: qualities.length ? qualities : [{ value: 0, label: '原画' }],
    requestedQuality: d.rate ?? rate,
    lines,
    line: activeLine,
    sources: [
      {
        url: mediaUrl,
        type: kind,
        quality: d.rate ?? rate,
        line: lines.find(l => l.value === activeLine)?.label || activeLine || '主线路',
        headers: {
          Referer: `https://www.douyu.com/${rid}`,
          Origin: DOUYU_ORIGIN,
          'User-Agent': DOUYU_UA,
        },
      },
    ],
  };
}

export async function getDouyuRoomStatus(rawRoomId: string): Promise<LiveRoomStatus> {
  const { rid, meta } = await fetchDouyuMeta(rawRoomId);
  const room = meta.room!;
  return {
    platform: 'douyu',
    roomId: rid,
    isLive: Number(room.show_status) === 1,
    title: decodeHtmlEntities(room.room_name || `斗鱼直播 ${rid}`),
    anchorName: room.nickname || room.owner_name || `斗鱼 ${rid}`,
    avatar: extractDouyuAvatar(room),
    cover: normalizeHttpsUrl(room.room_pic),
    online: Number(room.online || room.room_biz_all?.hot || 0),
  };
}

export async function getDouyuRecommend(cate2 = '', page = 1): Promise<LiveRoomCard[]> {
  const pathSeg = cate2 ? `2_${encodeURIComponent(cate2)}` : '0_0';
  const res = await fetch(`https://www.douyu.com/gapi/rkc/directory/mixList/${pathSeg}/${page}`, {
    headers: { 'User-Agent': DOUYU_UA, Referer: DOUYU_REFERER },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`斗鱼列表请求失败 (HTTP ${res.status})`);
  const json = (await res.json()) as {
    data?: {
      rl?: Array<{
        type?: number;
        rid?: number;
        rn?: string;
        nn?: string;
        av?: string;
        rs1?: string;
        rs16?: string;
        c2name?: string;
        ol?: number;
      }>;
    };
  };

  return (json.data?.rl || [])
    .filter(item => item.rid && (item.type === undefined || item.type === 1))
    .map(item => {
      const av = item.av
        ? item.av.startsWith('http')
          ? item.av
          : `https://apic.douyucdn.cn/upload/${item.av}_middle.jpg`
        : '';
      return {
        platform: 'douyu' as const,
        roomId: String(item.rid),
        title: decodeHtmlEntities(item.rn || ''),
        anchorName: item.nn || '',
        avatar: normalizeHttpsUrl(av),
        cover: normalizeHttpsUrl(item.rs16 || item.rs1),
        category: item.c2name || '斗鱼',
        online: Number(item.ol || 0),
        isLive: true,
      };
    });
}

export async function searchDouyuRooms(keyword: string, page = 1): Promise<LiveRoomCard[]> {
  const params = new URLSearchParams({
    kw: keyword,
    page: String(page),
    pageSize: '20',
  });
  const res = await fetch(`https://www.douyu.com/japi/search/api/searchShow?${params.toString()}`, {
    headers: { 'User-Agent': DOUYU_UA, Referer: 'https://www.douyu.com/search/' },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`斗鱼搜索失败 (HTTP ${res.status})`);
  const json = (await res.json()) as {
    data?: {
      relateShow?: Array<{
        rid?: number;
        roomName?: string;
        nickName?: string;
        avatar?: string;
        roomSrc?: string;
        cateName?: string;
        hot?: string | number;
        roomType?: number;
      }>;
    };
  };

  const parseHot = (val?: string | number): number => {
    if (typeof val === 'number') return val;
    if (!val) return 0;
    const s = String(val).trim();
    if (s.endsWith('万')) return Math.round(parseFloat(s) * 10000) || 0;
    return Number(s) || 0;
  };

  return (json.data?.relateShow || [])
    .filter(item => item.rid)
    .map(item => ({
      platform: 'douyu' as const,
      roomId: String(item.rid),
      title: decodeHtmlEntities(item.roomName || ''),
      anchorName: decodeHtmlEntities(item.nickName || ''),
      avatar: normalizeHttpsUrl(item.avatar),
      cover: normalizeHttpsUrl(item.roomSrc),
      category: item.cateName || '斗鱼',
      online: parseHot(item.hot),
      isLive: item.roomType === 0 || item.roomType === 1,
    }));
}

export interface DouyuDanmuConfig {
  roomId: string;
  urls: string[];
}

export async function getDouyuDanmuConfig(rawRoomId: string): Promise<DouyuDanmuConfig> {
  const { rid } = await fetchDouyuMeta(rawRoomId);
  return {
    roomId: rid,
    urls: [8506, 8503, 8502, 8505, 8504, 8501].map(p => `wss://danmuproxy.douyu.com:${p}/`),
  };
}
