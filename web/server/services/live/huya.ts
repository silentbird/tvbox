import type {
  LiveQualityOption,
  LiveResolvedRoom,
  LiveRoomCard,
  LiveRoomStatus,
  LiveStreamSource,
} from './types.js';
import { decodeHtmlEntities, md5, namedJson, normalizeHttpsUrl } from './wbi.js';

const HUYA_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const HUYA_REFERER = 'https://www.huya.com/';
const HUYA_ORIGIN = 'https://www.huya.com';

export function normalizeHuyaRoomId(input: string): string {
  const s = input.trim();
  if (/^[a-zA-Z0-9_-]{1,64}$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (u.hostname.endsWith('huya.com')) {
      const seg = u.pathname.replace(/^\/+|\/+$/g, '').split('/')[0];
      if (seg) return seg;
    }
  } catch {
    // ignore
  }
  throw new Error('无效的虎牙直播间号或链接');
}

function decodeHuyaStream(html: string): Record<string, unknown> | null {
  let data = namedJson(html, 'stream');
  if (typeof data === 'string') {
    try {
      data = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
    } catch {
      data = null;
    }
  }
  return data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
}

/** 虎牙 FLV 鉴权参数生成（移植自 FreeCast huyaParams） */
function buildHuyaFlvParams(
  antiCode: string,
  streamName: string,
  bitrate: number,
  now = Date.now(),
): URLSearchParams {
  const params = new URLSearchParams(decodeHtmlEntities(antiCode));
  const fm = params.get('fm');
  const wsTime = params.get('wsTime');
  if (!fm || !wsTime) {
    throw new Error('虎牙直播鉴权数据不完整');
  }
  const uid = 12340000 + Math.floor(Math.random() * 10000);
  const prefix = Buffer.from(decodeURIComponent(fm), 'base64').toString('utf8').split('_')[0];
  const user = ((uid << 8) | (uid >>> 24)) >>> 0;
  const seq = uid + now;
  const ctype = params.get('ctype') || 'huya_live';
  const t = 100;
  const secret = md5(`${prefix}_${user}_${streamName}_${md5(`${seq}|${ctype}|${t}`)}_${wsTime}`);
  return new URLSearchParams({
    wsSecret: secret,
    wsTime,
    ctype,
    fs: params.get('fs') || '',
    seqid: String(seq),
    u: String(user),
    sdk_sid: String(now),
    ratio: String(bitrate),
    t: String(t),
    ver: '1',
    sv: '2401090219',
    codec: '264',
  });
}

async function fetchHuyaHtml(roomId: string): Promise<string> {
  const url = `https://www.huya.com/${encodeURIComponent(roomId)}`;
  const res = await fetch(url, {
    headers: {
      'User-Agent': HUYA_UA,
      Referer: HUYA_REFERER,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9',
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) {
    throw new Error(`虎牙页面请求失败 (HTTP ${res.status})`);
  }
  const text = await res.text();
  if (text.length > 12_000_000) {
    throw new Error('虎牙页面数据异常');
  }
  return text;
}

interface HuyaStreamItem {
  sFlvUrl?: string;
  sFlvAntiCode?: string;
  sFlvUrlSuffix?: string;
  sStreamName?: string;
  sCdnType?: string;
}

interface HuyaBitrateItem {
  iBitRate?: number;
  sDisplayName?: string;
  iCodecType?: number;
}

export async function resolveHuyaRoom(
  rawRoomId: string,
  quality = 0,
): Promise<LiveResolvedRoom> {
  const inputId = normalizeHuyaRoomId(rawRoomId);
  const html = await fetchHuyaHtml(inputId);

  const streamData = decodeHuyaStream(html);
  const dataArr = Array.isArray(streamData?.data) ? (streamData.data as Array<Record<string, unknown>>) : [];
  const entry = dataArr[0] || {};
  const info = (entry.gameLiveInfo as Record<string, unknown>) || {};
  const anchor = (namedJson(html, 'TT_PROFILE_INFO') as Record<string, unknown>) || {};
  const meta = (namedJson(html, 'TT_ROOM_DATA') as Record<string, unknown>) || {};

  const roomId = String(anchor.profileRoom || meta.profileRoom || info.profileRoom || inputId);
  const anchorId = String(anchor.lp || info.uid || '');
  const anchorName = String(anchor.nick || info.nick || `虎牙 ${roomId}`);
  const avatar = normalizeHttpsUrl(String(anchor.avatar || info.avatar180 || info.avatar || ''));
  const cover = normalizeHttpsUrl(String(info.screenshot || meta.screenshot || ''));
  const title = decodeHtmlEntities(String(meta.introduction || info.roomName || `虎牙直播 ${roomId}`));
  const online = Number(info.totalCount || meta.totalCount || 0);

  if (info.isSecret) {
    throw new Error('该虎牙房间存在访问限制');
  }

  const streamList = Array.isArray(entry.gameStreamInfoList)
    ? (entry.gameStreamInfoList as HuyaStreamItem[])
    : [];

  if (!streamList.length) {
    return {
      platform: 'huya',
      roomId,
      inputId,
      title,
      anchorName,
      anchorId,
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

  const multiInfo = Array.isArray(streamData?.vMultiStreamInfo)
    ? (streamData.vMultiStreamInfo as HuyaBitrateItem[])
    : [{ iBitRate: 0, sDisplayName: '原画' }];

  const seenQ = new Set<number>();
  const qualities: LiveQualityOption[] = [];
  for (const q of multiInfo) {
    if (q.iCodecType) continue;
    const val = Number(q.iBitRate || 0);
    if (seenQ.has(val)) continue;
    seenQ.add(val);
    qualities.push({
      value: val,
      label: q.sDisplayName || (val ? `${val} kbps` : '原画'),
    });
  }
  if (!qualities.length) qualities.push({ value: 0, label: '原画' });

  const selected = qualities.some(q => q.value === Number(quality)) ? Number(quality) : qualities[0].value;
  const streamHeaders = {
    Referer: `https://www.huya.com/${roomId}`,
    Origin: HUYA_ORIGIN,
    'User-Agent': HUYA_UA,
  };

  const sources: LiveStreamSource[] = [];
  for (const s of streamList) {
    if (!s.sFlvUrl || !s.sFlvAntiCode || !s.sStreamName) continue;
    try {
      const base = normalizeHttpsUrl(decodeHtmlEntities(s.sFlvUrl));
      if (!base) continue;
      const u = new URL(`${base.replace(/\/$/, '')}/${s.sStreamName}.${s.sFlvUrlSuffix || 'flv'}`);
      u.protocol = 'https:';
      u.search = buildHuyaFlvParams(s.sFlvAntiCode, s.sStreamName, selected).toString();
      sources.push({
        url: u.href,
        type: 'flv',
        quality: selected,
        line: s.sCdnType || `线路 ${sources.length + 1}`,
        headers: streamHeaders,
      });
    } catch {
      // skip invalid stream line
    }
  }

  return {
    platform: 'huya',
    roomId,
    inputId,
    title,
    anchorName,
    anchorId,
    avatar,
    cover,
    isLive: sources.length > 0,
    online,
    qualities,
    requestedQuality: selected,
    lines: sources.map((s, idx) => ({ value: String(idx), label: s.line || `线路 ${idx + 1}` })),
    line: '0',
    sources,
  };
}

export async function getHuyaRoomStatus(rawRoomId: string): Promise<LiveRoomStatus> {
  const roomId = normalizeHuyaRoomId(rawRoomId);
  try {
    const res = await fetch(
      `https://mp.huya.com/cache.php?m=Live&do=profileRoom&roomid=${encodeURIComponent(roomId)}`,
      {
        headers: { 'User-Agent': HUYA_UA, Referer: HUYA_REFERER },
        signal: AbortSignal.timeout(8_000),
      },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        status?: number;
        data?: {
          liveStatus?: string;
          profileInfo?: { nick?: string; avatar180?: string; profileRoom?: number | string };
          liveData?: { introduction?: string; roomName?: string; screenshot?: string; totalCount?: number };
        };
      };
      if (json.status === 200 && json.data?.profileInfo) {
        const p = json.data.profileInfo;
        const l = json.data.liveData || {};
        return {
          platform: 'huya',
          roomId: String(p.profileRoom || roomId),
          isLive: json.data.liveStatus === 'ON',
          title: decodeHtmlEntities(l.introduction || l.roomName || `虎牙 ${roomId}`),
          anchorName: p.nick || `虎牙 ${roomId}`,
          avatar: normalizeHttpsUrl(p.avatar180),
          cover: normalizeHttpsUrl(l.screenshot),
          online: Number(l.totalCount || 0),
        };
      }
    }
  } catch {
    // fallback to html
  }

  const resolved = await resolveHuyaRoom(roomId, 0);
  return {
    platform: 'huya',
    roomId: resolved.roomId,
    isLive: resolved.isLive,
    title: resolved.title,
    anchorName: resolved.anchorName,
    avatar: resolved.avatar,
    cover: resolved.cover,
    online: resolved.online,
  };
}

export async function getHuyaRecommend(gameId = 0, page = 1): Promise<LiveRoomCard[]> {
  const params = new URLSearchParams({
    m: 'LiveList',
    do: 'getLiveListByPage',
    tagAll: '0',
    page: String(page),
  });
  if (gameId > 0) params.set('gameId', String(gameId));

  const res = await fetch(`https://www.huya.com/cache.php?${params.toString()}`, {
    headers: { 'User-Agent': HUYA_UA, Referer: HUYA_REFERER },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`虎牙列表请求失败 (HTTP ${res.status})`);
  const json = (await res.json()) as {
    data?: {
      datas?: Array<{
        profileRoom?: string | number;
        introduction?: string;
        roomName?: string;
        nick?: string;
        avatar180?: string;
        screenshot?: string;
        gameFullName?: string;
        totalCount?: string | number;
      }>;
    };
  };

  return (json.data?.datas || [])
    .filter(item => item.profileRoom)
    .map(item => ({
      platform: 'huya' as const,
      roomId: String(item.profileRoom),
      title: decodeHtmlEntities(item.introduction || item.roomName || ''),
      anchorName: item.nick || '',
      avatar: normalizeHttpsUrl(item.avatar180),
      cover: normalizeHttpsUrl(item.screenshot),
      category: item.gameFullName || '虎牙',
      online: Number(item.totalCount || 0),
      isLive: true,
    }));
}

export async function searchHuyaRooms(keyword: string, page = 1): Promise<LiveRoomCard[]> {
  const rows = 20;
  const start = (Math.max(1, page) - 1) * rows;
  const params = new URLSearchParams({
    m: 'Search',
    do: 'getSearchContent',
    q: keyword,
    uid: '0',
    v: '4',
    typ: '-5',
    livestate: '0',
    rows: String(rows),
    start: String(start),
  });
  const res = await fetch(`https://search.cdn.huya.com/?${params.toString()}`, {
    headers: { 'User-Agent': HUYA_UA, Referer: HUYA_REFERER },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`虎牙搜索失败 (HTTP ${res.status})`);
  const json = (await res.json()) as {
    response?: {
      '1'?: {
        docs?: Array<{
          room_id?: number | string;
          game_liveLink?: string;
          gameLiveOn?: boolean;
          live_intro?: string;
          recommended_text?: string;
          game_nick?: string;
          game_avatarUrl180?: string;
          game_avatarUrl52?: string;
          game_imgUrl?: string;
          game_screenshot?: string;
          game_name?: string;
          rec_game_name?: string;
          game_total_count?: number;
        }>;
      };
      '3'?: {
        docs?: Array<{
          room_id?: number | string;
          game_introduction?: string;
          game_roomName?: string;
          game_nick?: string;
          game_imgUrl?: string;
          game_avatarUrl180?: string;
          game_screenshot?: string;
          gameName?: string;
          game_total_count?: number;
        }>;
      };
    };
  };

  const out: LiveRoomCard[] = [];
  const seenRoomIds = new Set<string>();

  // 1) response['3']: 当前正在开播的直播间（带实时封面与人气）
  const liveDocs = json.response?.['3']?.docs || [];
  for (const d of liveDocs) {
    const roomId = d.room_id ? String(d.room_id) : '';
    if (!roomId || seenRoomIds.has(roomId)) continue;
    seenRoomIds.add(roomId);
    out.push({
      platform: 'huya',
      roomId,
      title: decodeHtmlEntities(d.game_introduction || d.game_roomName || ''),
      anchorName: decodeHtmlEntities(d.game_nick || ''),
      avatar: normalizeHttpsUrl(d.game_imgUrl || d.game_avatarUrl180),
      cover: normalizeHttpsUrl(d.game_screenshot || d.game_imgUrl || d.game_avatarUrl180),
      category: d.gameName || '虎牙',
      online: Number(d.game_total_count || 0),
      isLive: true,
    });
  }

  // 2) response['1']: 匹配到的主播列表（含未开播/离线主播，避免主播下播时完全搜不到）
  const anchorDocs = json.response?.['1']?.docs || [];
  for (const d of anchorDocs) {
    let roomId = d.room_id && String(d.room_id) !== '0' ? String(d.room_id) : '';
    if (!roomId && d.game_liveLink) {
      roomId = normalizeHuyaRoomId(d.game_liveLink);
    }
    if (!roomId || seenRoomIds.has(roomId)) continue;
    seenRoomIds.add(roomId);
    const nick = decodeHtmlEntities(d.game_nick || '');
    const avatar = normalizeHttpsUrl(d.game_avatarUrl180 || d.game_avatarUrl52 || d.game_imgUrl);
    const isLive = Boolean(d.gameLiveOn);
    out.push({
      platform: 'huya',
      roomId,
      title: decodeHtmlEntities(
        d.live_intro || d.recommended_text || (nick ? `${nick} 的直播间` : `虎牙 ${roomId}`),
      ),
      anchorName: nick || `虎牙 ${roomId}`,
      avatar,
      cover: normalizeHttpsUrl(d.game_screenshot) || avatar,
      category: d.game_name || d.rec_game_name || '虎牙',
      online: isLive ? Number(d.game_total_count || 0) : 0,
      isLive,
    });
  }

  return out;
}

export interface HuyaDanmuConfig {
  uid: string;
  tid: string;
  sid: string;
  url: string;
}

export async function getHuyaDanmuConfig(rawRoomId: string): Promise<HuyaDanmuConfig> {
  const roomId = normalizeHuyaRoomId(rawRoomId);
  const html = await fetchHuyaHtml(roomId);
  const anchor = (namedJson(html, 'TT_PROFILE_INFO') as Record<string, unknown>) || {};
  const meta = (namedJson(html, 'TT_ROOM_DATA') as Record<string, unknown>) || {};
  const streamData = decodeHuyaStream(html);
  const dataArr = Array.isArray(streamData?.data) ? (streamData.data as Array<Record<string, unknown>>) : [];
  const info = (dataArr[0]?.gameLiveInfo as Record<string, unknown>) || {};

  const strId = (v: unknown): string =>
    typeof v === 'string' ? v : typeof v === 'number' && Number.isSafeInteger(v) ? String(v) : '';

  const uid = strId(anchor.lp || info.uid);
  const tid = strId(meta.channel || info.channel || meta.liveChannel || info.liveChannel);
  const sid = strId(meta.liveChannel || info.liveChannel || meta.sid || tid);

  if (!/^\d+$/.test(uid) || !/^\d+$/.test(tid) || !/^\d+$/.test(sid)) {
    throw new Error('虎牙弹幕房间参数不完整');
  }

  return {
    uid,
    tid,
    sid,
    url: 'wss://cdnws.api.huya.com/',
  };
}
