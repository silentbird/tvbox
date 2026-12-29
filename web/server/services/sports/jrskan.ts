import crypto from 'node:crypto';
import type {
  JrskanChannel,
  JrskanChannelKind,
  JrskanChannelsResponse,
  JrskanResolveResponse,
  SportCategory,
  SportsConfig,
  SportsMatch,
  SportsScoreDetail,
} from './types.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const JRSKAN_INDEX_URL = 'https://im-imgs-bucket.oss-accelerate.aliyuncs.com/index.js';
export const JRSKAN_EVENT_URL = 'https://im-imgs-bucket.oss-accelerate.aliyuncs.com/tmp/event?type=zqlq';
export const JRSKAN_MM_URL = 'https://im-imgs-bucket.oss-accelerate.aliyuncs.com/mm.js';

export const JRSKAN_EVENT_AES_KEY = 'abcdabcdabcdabcd';
export const JRSKAN_XXTEA_KEY = 'ABCDEFGHIJKLMNOPQRSTUVWX';

const DEFAULT_MIRRORS = [
  'https://m.jrs21.com',
  'https://m.jrs80.com',
  'https://m.jrkan77.com',
  'https://m.jrs33.com',
];

export const FALLBACK_PLAY_HOSTS = [
  'https://play.sportsteam356.com',
  'https://play.sportsteam53.com',
  'http://play.jgdhds.com',
  'http://play.sportsteam368.com',
];

const KNOWN_DEAD_PLAY_HOSTS = new Set(['play.sportsteam7777.com']);
const KNOWN_HTTPS_PLAY_HOSTS = new Set(['play.sportsteam356.com', 'play.sportsteam53.com']);

const STEAM_ID_RE = /^\d{1,12}$/;
const PLAY_PATH_RE = /^\/play\/[a-zA-Z0-9_./?=&%-]+$/;
const SM_ROOM_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;

const SCHEDULE_FRESH_TTL_MS = 90_000;
const SCHEDULE_STALE_TTL_MS = 15 * 60_000;
const CIRCUIT_TTL_MS = 5 * 60_000;
const PLAY_HOSTS_TTL_MS = 2 * 3600_000;
const CHANNELS_CACHE_TTL_MS = 60_000;
const RESOLVE_SM_TTL_MS = 240_000;
const RESOLVE_XXTEA_TTL_MS = 120_000;
const FETCH_TIMEOUT_MS = 6_000;
const MIRROR_PROBE_TIMEOUT_MS = 4_000;

export interface JrskanEventRow {
  id: number;
  sportid: number;
  status: number;
  s1: number;
  s2: number;
  hs1: number;
  hs2: number;
  hot: number;
  mtype: number;
  stFirst: number;
}

export interface JrskanEventFeed {
  finished: Set<number>;
  byEventId: Map<number, JrskanEventRow>;
}

interface ScheduleCacheEntry {
  at: number;
  matches: SportsMatch[];
  baseUrl: string;
}

interface CircuitState {
  until: number;
  error: string;
}

interface PlayHostsCacheEntry {
  at: number;
  hosts: string[];
}

interface ChannelsCacheEntry {
  at: number;
  res: JrskanChannelsResponse;
}

interface ResolveCacheEntry {
  expiresAt: number;
  res: JrskanResolveResponse;
}

const scheduleCache = new Map<string, ScheduleCacheEntry>();
let liveEvents: { expires: number; task: Promise<JrskanEventFeed | null> } | undefined;
const scheduleInflight = new Map<
  string,
  Promise<{ matches: SportsMatch[]; ok: boolean; stale: boolean; baseUrl?: string; error?: string }>
>();
const circuitBreaker = new Map<string, CircuitState>();
const playHostsCache = new Map<string, PlayHostsCacheEntry>();
const playHostsInflight = new Map<string, Promise<string[]>>();
const channelsCache = new Map<string, ChannelsCacheEntry>();
const channelsInflight = new Map<string, Promise<JrskanChannelsResponse>>();
const resolveCache = new Map<string, ResolveCacheEntry>();
const resolveInflight = new Map<string, Promise<JrskanResolveResponse>>();

export function resetJrskanCaches(): void {
  liveEvents = undefined;
  circuitBreaker.clear();
  scheduleCache.clear();
  playHostsCache.clear();
  channelsCache.clear();
  resolveCache.clear();
}

export function resetJrskanCircuitBreaker(): void {
  circuitBreaker.clear();
}

function isPrivateIpv4(host: string): boolean {
  return (
    /^0\./.test(host) ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
  );
}

function isPrivateOrLocalHostname(rawHost: string): boolean {
  const host = rawHost.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost')) {
    return true;
  }
  if (host.includes(':')) {
    if (host === '::1' || host === '::' || /^0(:0)*$/.test(host)) {
      return true;
    }
    // IPv6 Unique Local (fc00::/7) and Link-Local (fe80::/10)
    if (/^(fc|fd)[0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host)) {
      return true;
    }
    // Reject IPv4-mapped (::ffff:7f00:1 / ::ffff:127.0.0.1) and IPv4-compatible IPv6 literals
    if (/(^|:)ffff:/.test(host) || /^::[0-9a-f]{1,4}:[0-9a-f]{1,4}$/.test(host)) {
      return true;
    }
    const v4Tail = host.match(/(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1];
    if (v4Tail && isPrivateIpv4(v4Tail)) {
      return true;
    }
    return false;
  }
  return isPrivateIpv4(host);
}

export function isSafePublicHttpUrl(raw: string, requireHttps = false): boolean {
  try {
    const u = new URL(raw);
    if (requireHttps) {
      if (u.protocol !== 'https:') return false;
    } else if (u.protocol !== 'https:' && u.protocol !== 'http:') {
      return false;
    }
    if (u.username || u.password) return false;
    if (isPrivateOrLocalHostname(u.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

export function validateJrskanSteamId(steamId: string): string | null {
  const s = String(steamId || '').trim();
  return STEAM_ID_RE.test(s) ? s : null;
}

export function validateJrskanPlayPath(playPath: string): string | null {
  const p = String(playPath || '').trim();
  if (!p || p.length > 256) return null;
  if (!PLAY_PATH_RE.test(p)) return null;
  if (p.includes('..') || p.includes('//') || p.includes('\\') || p.includes('@')) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(p);
  } catch {
    return null;
  }
  if (
    !decoded.startsWith('/play/') ||
    decoded.includes('..') ||
    decoded.includes('//') ||
    decoded.includes('\\') ||
    decoded.includes('@') ||
    decoded.includes('\0')
  ) {
    return null;
  }

  try {
    const decodedTwice = decodeURIComponent(decoded);
    if (
      decodedTwice.includes('..') ||
      decodedTwice.includes('\\') ||
      decodedTwice.includes('\0')
    ) {
      return null;
    }
  } catch {
    return null;
  }

  try {
    const rawUrl = new URL(p, 'https://example.invalid');
    const decUrl = new URL(decoded, 'https://example.invalid');
    if (
      rawUrl.origin !== 'https://example.invalid' ||
      decUrl.origin !== 'https://example.invalid'
    ) {
      return null;
    }
    if (!rawUrl.pathname.startsWith('/play/') || !decUrl.pathname.startsWith('/play/')) {
      return null;
    }
    const rawPathOnly = p.split('?')[0];
    if (/%2e|%2f|%5c|%00/i.test(rawPathOnly)) {
      return null;
    }
  } catch {
    return null;
  }
  return p;
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function formatShanghaiDateLabel(dateIso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  if (!m) return dateIso;
  const ts = Date.parse(`${m[1]}-${m[2]}-${m[3]}T12:00:00+08:00`);
  if (!Number.isFinite(ts)) return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
  const wd =
    new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', weekday: 'long' }).format(
      new Date(ts),
    ) || '';
  return `${m[1]}年${Number(m[2])}月${Number(m[3])}日${wd ? ` ${wd}` : ''}`;
}

function inferStatusByTime(
  startTs: number,
  sport: Exclude<SportCategory, 'all'>,
  now = Date.now(),
): 'live' | 'upcoming' | 'ended' {
  const durationMs =
    sport === 'tennis' || sport === 'snooker'
      ? 3.5 * 3600_000
      : sport === 'f1'
        ? 2.5 * 3600_000
        : 2.2 * 3600_000;
  if (now < startTs - 5 * 60_000) return 'upcoming';
  if (now <= startTs + durationMs) return 'live';
  return 'ended';
}

export function mapJrskanSportType(sportTypeRaw: string): Exclude<SportCategory, 'all'> {
  switch (String(sportTypeRaw || '').trim()) {
    case '1':
      return 'football';
    case '2':
      return 'basketball';
    case '101':
      return 'tennis';
    case '91':
      return 'table_tennis';
    case '131':
      return 'badminton';
    case '81':
      return 'snooker';
    default:
      return 'other';
  }
}

export function mapJrskanEventStatus(
  sportId: number,
  statusCode: number,
  isFinished = false,
): { status: 'live' | 'upcoming' | 'ended'; statusText: string } {
  if (isFinished || statusCode === -1) {
    return { status: 'ended', statusText: '完场' };
  }
  if (sportId === 1) {
    switch (statusCode) {
      case 0:
        return { status: 'upcoming', statusText: '未开赛' };
      case 1:
        return { status: 'live', statusText: '上半场' };
      case 2:
        return { status: 'live', statusText: '中场' };
      case 3:
        return { status: 'live', statusText: '下半场' };
      case 4:
      case 5:
        return { status: 'live', statusText: '加时' };
      case 6:
        return { status: 'live', statusText: '点球' };
      case 7:
        return { status: 'ended', statusText: '完场' };
      case 8:
        return { status: 'upcoming', statusText: '推迟' };
      case 9:
        return { status: 'live', statusText: '中断' };
      case 10:
        return { status: 'ended', statusText: '腰斩' };
      case 11:
        return { status: 'ended', statusText: '取消' };
      case 12:
        return { status: 'upcoming', statusText: '待定' };
      default:
        return statusCode > 0
          ? { status: 'live', statusText: '进行中' }
          : { status: 'upcoming', statusText: '未开赛' };
    }
  }
  if (sportId === 2) {
    switch (statusCode) {
      case 0:
        return { status: 'upcoming', statusText: '未开赛' };
      case 1:
        return { status: 'live', statusText: '第一节' };
      case 2:
        return { status: 'live', statusText: '第一节完' };
      case 3:
        return { status: 'live', statusText: '第二节' };
      case 4:
        return { status: 'live', statusText: '第二节完' };
      case 5:
        return { status: 'live', statusText: '第三节' };
      case 6:
        return { status: 'live', statusText: '第三节完' };
      case 7:
        return { status: 'live', statusText: '第四节' };
      case 8:
        return { status: 'live', statusText: '加时' };
      case 9:
        return { status: 'ended', statusText: '完场' };
      case 10:
        return { status: 'live', statusText: '中断' };
      case 11:
        return { status: 'ended', statusText: '取消' };
      case 12:
        return { status: 'upcoming', statusText: '推迟' };
      case 13:
        return { status: 'ended', statusText: '腰斩' };
      case 14:
        return { status: 'upcoming', statusText: '待定' };
      default:
        return statusCode > 0
          ? { status: 'live', statusText: '进行中' }
          : { status: 'upcoming', statusText: '未开赛' };
    }
  }
  return statusCode > 0
    ? { status: 'live', statusText: '进行中' }
    : { status: 'upcoming', statusText: '未开赛' };
}

export function decryptJrskanEventPayload(rawText: string): JrskanEventFeed | null {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return null;

  let cipherB64: string | null = null;
  const jsonpMatch = /\(\s*(\[[\s\S]*\])\s*\)\s*;?$/.exec(trimmed);
  const arrayStr = jsonpMatch ? jsonpMatch[1] : trimmed.startsWith('[') ? trimmed : null;
  if (!arrayStr) return null;

  try {
    const arr = JSON.parse(arrayStr) as unknown;
    if (Array.isArray(arr) && typeof arr[0] === 'string' && arr[0].trim()) {
      cipherB64 = arr[0].trim();
    }
  } catch {
    return null;
  }
  if (!cipherB64) return null;

  let plain: string;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-128-ecb',
      Buffer.from(JRSKAN_EVENT_AES_KEY, 'utf8'),
      null,
    );
    plain = decipher.update(cipherB64, 'base64', 'utf8') + decipher.final('utf8');
  } catch {
    return null;
  }

  let parsed: {
    finished?: unknown[];
    list?: { fields?: string[]; values?: unknown[][] };
  };
  try {
    parsed = JSON.parse(plain) as typeof parsed;
  } catch {
    return null;
  }

  const finished = new Set<number>();
  if (Array.isArray(parsed.finished)) {
    for (const id of parsed.finished) {
      const n = Number(id);
      if (Number.isFinite(n) && n > 0) finished.add(n);
    }
  }

  const byEventId = new Map<number, JrskanEventRow>();
  const fields = Array.isArray(parsed.list?.fields) ? parsed.list!.fields! : [];
  const values = Array.isArray(parsed.list?.values) ? parsed.list!.values! : [];
  const idxOf = (name: string, fallback: number) => {
    const idx = fields.indexOf(name);
    return idx >= 0 ? idx : fallback;
  };
  const iId = idxOf('id', 0);
  const iSport = idxOf('sportid', 1);
  const iStFirst = idxOf('st_first', 2);
  const iStatus = idxOf('status', 7);
  const iMtype = idxOf('mtype', 8);
  const iS1 = idxOf('s1', 9);
  const iS2 = idxOf('s2', 10);
  const iHot = idxOf('hot', 13);
  const iHs1 = idxOf('hs1', 14);
  const iHs2 = idxOf('hs2', 15);

  for (const row of values) {
    if (!Array.isArray(row)) continue;
    const id = Number(row[iId]);
    if (!Number.isFinite(id) || id <= 0) continue;
    byEventId.set(id, {
      id,
      sportid: Number(row[iSport]) || 0,
      stFirst: Number(row[iStFirst]) || 0,
      status: Number(row[iStatus]) || 0,
      mtype: Number(row[iMtype]) || 0,
      s1: Number(row[iS1]) || 0,
      s2: Number(row[iS2]) || 0,
      hot: Number(row[iHot]) || 0,
      hs1: Number(row[iHs1]) || 0,
      hs2: Number(row[iHs2]) || 0,
    });
  }

  return { finished, byEventId };
}

function eventScore(row: JrskanEventRow, statusText: string): SportsScoreDetail {
  return {
    homeScore: String(row.s1),
    awayScore: String(row.s2),
    summary: '',
    periods: [],
    statusText,
    source: 'jrskan',
    externalId: String(row.id),
  };
}

// 全场比分来自同一份事件表，轮询时不重复获取赛程、队标和播放节点。
export async function getJrskanScoreDetail(gameId: string): Promise<SportsScoreDetail | null> {
  if (!/^\d{1,12}$/.test(gameId)) return null;
  const now = Date.now();
  if (!liveEvents || liveEvents.expires <= now) {
    const task = fetchText(JRSKAN_EVENT_URL, { timeoutMs: 4_000 })
      .then(res => res.status === 200 ? decryptJrskanEventPayload(res.text) : null)
      .catch(() => null);
    liveEvents = { expires: now + 4_500, task };
  }
  const feed = await liveEvents.task;
  const row = feed?.byEventId.get(Number(gameId));
  if (!feed || !row) return null;
  const state = mapJrskanEventStatus(row.sportid, row.status, feed.finished.has(row.id));
  return state.status === 'upcoming' ? null : eventScore(row, state.statusText);
}

function normalizeLogoUrl(raw?: string): string | undefined {
  if (!raw) return undefined;
  let u = decodeHtmlEntities(raw).trim();
  if (!u) return undefined;
  if (u.startsWith('//')) u = `https:${u}`;
  return isSafePublicHttpUrl(u) ? u : undefined;
}

export function parseJrskanIndexJs(
  jsText: string,
  eventFeed?: JrskanEventFeed | null,
  playHost = FALLBACK_PLAY_HOSTS[0],
  now = Date.now(),
): SportsMatch[] {
  const cleanPlayHost = playHost.replace(/\/+$/, '');

  // Replace concatenated getPlayUrl("lineN", "<steamId>") expressions inside document.write('...')
  const normalizedJs = String(jsText || '').replace(
    /(['"])\s*\+\s*getPlayUrl\(\s*['"]([^'"]+)['"]\s*,\s*['"](\d{1,12})['"]\s*\)\s*\+\s*\1/g,
    'jrskan-play://$2/$3',
  );

  let html = '';
  const writeRe = /document\.write(?:ln)?\(\s*(['"])([\s\S]*?)\1\s*\)\s*;?/g;
  const parts: string[] = [];
  let wm: RegExpExecArray | null;
  while ((wm = writeRe.exec(normalizedJs)) !== null) {
    parts.push(wm[2]);
  }
  html = parts.length > 0 ? parts.join('\n') : normalizedJs;

  const matches: SportsMatch[] = [];
  const seenSteamIds = new Set<string>();

  const ulRe = /<ul\b([^>]*)>([\s\S]*?)<\/ul>/gi;
  let um: RegExpExecArray | null;
  while ((um = ulRe.exec(html)) !== null) {
    const ulAttrs = um[1] || '';
    const ulBody = um[2] || '';

    const ulClass = /\bclass\s*=\s*['"]([^'"]*)['"]/i.exec(ulAttrs)?.[1] || '';
    const dataLid = /\bdata-lid\s*=\s*['"]([^'"]*)['"]/i.exec(ulAttrs)?.[1] || '';
    const dataStart = /\bdata-start\s*=\s*['"]([^'"]*)['"]/i.exec(ulAttrs)?.[1] || '';
    if (!dataLid || !dataStart) continue;

    // Extract real signal steamId while strictly skipping ok_kqt / openRandomUrl ad links
    const channelSection =
      /<li\b[^>]*class\s*=\s*['"][^'"]*\blab_channel\b[^'"]*['"][^>]*>([\s\S]*?)<\/li>/i.exec(
        ulBody,
      )?.[1] || '';
    if (!channelSection) continue;

    let steamId: string | null = null;
    const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
    let am: RegExpExecArray | null;
    while ((am = anchorRe.exec(channelSection)) !== null) {
      const aAttrs = am[1] || '';
      const aClass = /\bclass\s*=\s*['"]([^'"]*)['"]/i.exec(aAttrs)?.[1] || '';
      if (/\bok_kqt\b/i.test(aClass)) continue;
      if (/openRandomUrl/i.test(aAttrs)) continue;
      const href = decodeHtmlEntities(
        /\bhref\s*=\s*['"]([^'"]*)['"]/i.exec(aAttrs)?.[1] || '',
      ).trim();
      if (!href || /^javascript:/i.test(href)) continue;

      const playMatch =
        /^jrskan-play:\/\/[^/]+\/(\d{1,12})$/.exec(href) ||
        /\/play\/steam(\d{1,12})\.html(?:$|[?#])/i.exec(href);
      if (playMatch) {
        steamId = validateJrskanSteamId(playMatch[1]);
        if (steamId) break;
      }
    }
    if (!steamId || seenSteamIds.has(steamId)) continue;

    const lidParts = dataLid.split(',').map(s => s.trim());
    const sportTypeStr = lidParts[1] || '';
    const eventIdNum = Number(lidParts[2]);
    const sport = mapJrskanSportType(sportTypeStr);

    const startMatch = /^(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(dataStart.trim());
    if (!startMatch) continue;
    const date = startMatch[1];
    const time = `${startMatch[2]}:${startMatch[3]}`;
    const sec = startMatch[4] || '00';
    const startTs = Date.parse(`${date}T${time}:${sec}+08:00`);
    if (!Number.isFinite(startTs)) continue;
    const dateLabel = formatShanghaiDateLabel(date);

    const leagueHtml =
      /<li\b[^>]*class\s*=\s*['"][^'"]*\blab_events\b[^'"]*['"][^>]*>[\s\S]*?<span\b[^>]*class\s*=\s*['"][^'"]*\bname\b[^'"]*['"][^>]*>([\s\S]*?)<\/span>/i.exec(
        ulBody,
      )?.[1] || '';
    const league = stripTags(leagueHtml) || (sport === 'basketball' ? '篮球' : sport === 'football' ? '足球' : '体育赛事');

    const homeSection =
      /<li\b[^>]*class\s*=\s*['"][^'"]*\blab_team_home\b[^'"]*['"][^>]*>([\s\S]*?)<\/li>/i.exec(
        ulBody,
      )?.[1] || '';
    const awaySection =
      /<li\b[^>]*class\s*=\s*['"][^'"]*\blab_team_away\b[^'"]*['"][^>]*>([\s\S]*?)<\/li>/i.exec(
        ulBody,
      )?.[1] || '';

    const home = stripTags(/<strong\b[^>]*class\s*=\s*['"][^'"]*\bname\b[^'"]*['"][^>]*>([\s\S]*?)<\/strong>/i.exec(homeSection)?.[1] || '');
    const away = stripTags(/<strong\b[^>]*class\s*=\s*['"][^'"]*\bname\b[^'"]*['"][^>]*>([\s\S]*?)<\/strong>/i.exec(awaySection)?.[1] || '');
    if (!home) continue;

    const homeLogo = normalizeLogoUrl(/<img\b[^>]*\bsrc\s*=\s*['"]([^'"]+)['"]/i.exec(homeSection)?.[1]);
    const awayLogo = normalizeLogoUrl(/<img\b[^>]*\bsrc\s*=\s*['"]([^'"]+)['"]/i.exec(awaySection)?.[1]);

    const eventRow = Number.isFinite(eventIdNum) ? eventFeed?.byEventId.get(eventIdNum) : undefined;
    const isFinished = Number.isFinite(eventIdNum) ? Boolean(eventFeed?.finished.has(eventIdNum)) : false;

    let status: 'live' | 'upcoming' | 'ended';
    let stage: string | undefined;
    let score: SportsScoreDetail | undefined;

    if (eventRow || isFinished) {
      const spId = eventRow?.sportid || Number(sportTypeStr) || 0;
      const mapped = mapJrskanEventStatus(spId, eventRow?.status ?? -1, isFinished);
      status = mapped.status;
      if (mapped.statusText && mapped.status !== 'upcoming') {
        stage = mapped.statusText;
      }
      if (eventRow && (status === 'live' || status === 'ended')) {
        score = eventScore(eventRow, mapped.statusText);
      }
    } else {
      status = inferStatusByTime(startTs, sport, now);
    }

    const isHot = /\bhot\b/i.test(ulClass) || (eventRow ? eventRow.hot > 0 : false) || undefined;
    const title = away ? `${home} vs ${away}` : home;
    const pageUrl = `${cleanPlayHost}/play/steam${steamId}.html`;

    seenSteamIds.add(steamId);
    matches.push({
      id: `jrs_${sport}_${steamId}`,
      sport,
      date,
      dateLabel,
      time,
      startTs,
      league,
      title,
      home,
      away,
      ...(homeLogo ? { homeLogo } : {}),
      ...(awayLogo ? { awayLogo } : {}),
      ...(isHot ? { isHot: true } : {}),
      status,
      ...(stage ? { stage } : {}),
      ...(score ? { score } : {}),
      externalSignals: [
        {
          id: `jrs_${steamId}`,
          provider: 'jrskan',
          label: 'JRS 直播',
          rawId: steamId,
          fallbackUrl: pageUrl,
          pageUrl,
        },
      ],
      sources: ['jrskan'],
    });
  }

  return matches;
}

export function extractPlayHostsFromMirrorHtml(html: string): string[] {
  const hosts: string[] = [];
  const blockMatch = /PLAY_HOSTS\s*=\s*\{([\s\S]*?)\}/i.exec(html);
  const scope = blockMatch ? blockMatch[1] : html;

  const atobRe = /atob\(\s*['"]([A-Za-z0-9+/=_-]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = atobRe.exec(scope)) !== null) {
    try {
      const decoded = Buffer.from(m[1], 'base64').toString('utf8').trim();
      hosts.push(decoded);
    } catch {
      // ignore invalid base64
    }
  }

  if (blockMatch) {
    const literalRe = /['"](https?:\/\/[^'"\s]+)['"]/g;
    while ((m = literalRe.exec(scope)) !== null) {
      hosts.push(m[1].trim());
    }
  }

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const raw of hosts) {
    if (!isSafePublicHttpUrl(raw)) continue;
    const u = new URL(raw);
    const hostname = u.hostname.toLowerCase();
    if (KNOWN_DEAD_PLAY_HOSTS.has(hostname)) continue;
    const protocol = KNOWN_HTTPS_PLAY_HOSTS.has(hostname) ? 'https:' : u.protocol;
    const origin = `${protocol}//${u.host}`;
    if (!seen.has(origin)) {
      seen.add(origin);
      normalized.push(origin);
    }
  }

  normalized.sort((a, b) => {
    const aHttps = a.startsWith('https://') ? 0 : 1;
    const bHttps = b.startsWith('https://') ? 0 : 1;
    return aHttps - bHttps;
  });
  return normalized;
}

export function classifyJrskanChannelKind(playPath: string): {
  kind: JrskanChannelKind;
  priority: number;
  directPlayable: boolean;
} {
  const lower = playPath.toLowerCase();
  if (lower.startsWith('/play/kbs/')) {
    return { kind: 'kbs', priority: 1, directPlayable: true };
  }
  if (lower.startsWith('/play/mgxl/')) {
    return { kind: 'mgxl', priority: 1, directPlayable: true };
  }
  if (lower.startsWith('/play/sm.html')) {
    return { kind: 'sm', priority: 2, directPlayable: true };
  }
  if (lower.startsWith('/play/pao/')) {
    return { kind: 'pao', priority: 3, directPlayable: true };
  }
  if (lower.startsWith('/play/oo/')) {
    return { kind: 'oo', priority: 3, directPlayable: true };
  }
  if (lower.startsWith('/play/wen/')) {
    return { kind: 'wen', priority: 3, directPlayable: true };
  }
  if (lower.startsWith('/play/txf/')) {
    return { kind: 'txf', priority: 9, directPlayable: false };
  }
  return { kind: 'other', priority: 9, directPlayable: false };
}

export function parseJrskanSteamChannelsHtml(
  html: string,
  steamId: string,
  playHost: string,
): JrskanChannel[] {
  const cleanHost = playHost.replace(/\/+$/, '');
  const pageUrl = `${cleanHost}/play/steam${steamId}.html`;
  const parsed: Array<{ channel: JrskanChannel; order: number }> = [];
  const seenPaths = new Set<string>();

  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  let order = 0;
  while ((m = anchorRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const inner = m[2] || '';
    const cls = /\bclass\s*=\s*['"]([^'"]*)['"]/i.exec(attrs)?.[1] || '';
    if (!/\bok\b/i.test(cls) || /\bok_kqt\b/i.test(cls)) continue;

    const rawPlay = decodeHtmlEntities(
      /\bdata-play\s*=\s*['"]([^'"]*)['"]/i.exec(attrs)?.[1] || '',
    ).trim();
    const playPath = validateJrskanPlayPath(rawPlay);
    if (!playPath || seenPaths.has(playPath)) continue;
    seenPaths.add(playPath);

    const strongMatch = /<strong[^>]*>([\s\S]*?)<\/strong>/i.exec(inner);
    const label = stripTags(strongMatch ? strongMatch[1] : inner) || `线路 ${order + 1}`;
    const { kind, priority, directPlayable } = classifyJrskanChannelKind(playPath);

    parsed.push({
      order,
      channel: {
        id: `jrs_${steamId}_${kind}_${order}`,
        steamId,
        label,
        playPath,
        kind,
        priority,
        directPlayable,
        pageUrl,
      },
    });
    order += 1;
  }

  parsed.sort((a, b) => a.channel.priority - b.channel.priority || a.order - b.order);
  return parsed.map(item => item.channel);
}

/**
 * 还原 /play/<roomId>.html 内 msss.html?id=... 的直播流地址：
 * msss.html 会将主域名的倒数第二个点分段反转（如 hdl3.hwshb.com -> hdl3.bhswh.com）。
 */
export function restoreJrskanSmUrl(raw: string): string | null {
  const value = String(raw || '').trim();
  if (!value) return null;
  const withoutProtocol = value.replace(/^(https?:)?\/\//i, '');
  if (!withoutProtocol) return null;

  const slashIdx = withoutProtocol.indexOf('/');
  const reversedHost = slashIdx === -1 ? withoutProtocol : withoutProtocol.slice(0, slashIdx);
  const restPath = slashIdx === -1 ? '' : withoutProtocol.slice(slashIdx);

  const hostParts = reversedHost.split(':');
  const domainParts = hostParts[0].split('.');
  if (domainParts.length >= 2) {
    const mainIdx = domainParts.length - 2;
    domainParts[mainIdx] = domainParts[mainIdx].split('').reverse().join('');
  }
  hostParts[0] = domainParts.join('.');
  const restored = `https://${hostParts.join(':')}${restPath}`;
  return isSafePublicHttpUrl(restored, true) ? restored : null;
}

const XXTEA_DELTA = 0x9e3779b9;

function bytesToUint32Array(buf: Buffer, includeLength: boolean): number[] {
  const len = buf.length;
  let n = len >> 2;
  if ((len & 3) !== 0) n += 1;
  const out = new Array<number>(includeLength ? n + 1 : n).fill(0);
  if (includeLength) out[n] = len;
  for (let i = 0; i < len; i++) {
    out[i >> 2] |= buf[i] << ((i & 3) << 3);
  }
  for (let i = 0; i < out.length; i++) {
    out[i] >>>= 0;
  }
  return out;
}

function uint32ArrayToBuffer(arr: number[], includeLength: boolean): Buffer | null {
  const n = arr.length;
  let m = n << 2;
  if (includeLength) {
    const dataLen = arr[n - 1] >>> 0;
    m -= 4;
    if (dataLen < m - 3 || dataLen > m) return null;
    m = dataLen;
  }
  const out = Buffer.alloc(n << 2);
  for (let i = 0; i < n; i++) {
    out.writeUInt32LE(arr[i] >>> 0, i << 2);
  }
  return out.subarray(0, m);
}

function xxteaMx(sum: number, y: number, z: number, p: number, e: number, k: number[]): number {
  const left = (((z >>> 5) ^ (y << 2)) + ((y >>> 3) ^ (z << 4))) >>> 0;
  const right = ((sum ^ y) + (k[(p & 3) ^ e] ^ z)) >>> 0;
  return (left ^ right) >>> 0;
}

export function xxteaEncryptToBase64(plaintext: string, key = JRSKAN_XXTEA_KEY): string {
  const dataBuf = Buffer.from(plaintext, 'utf8');
  if (dataBuf.length === 0) return '';
  const v = bytesToUint32Array(dataBuf, true);
  const k = bytesToUint32Array(Buffer.from(key, 'utf8'), false);
  while (k.length < 4) k.push(0);

  const n = v.length;
  const last = n - 1;
  let z = v[last];
  let sum = 0;
  let q = Math.floor(6 + 52 / n);
  while (q-- > 0) {
    sum = (sum + XXTEA_DELTA) >>> 0;
    const e = (sum >>> 2) & 3;
    for (let p = 0; p < last; p++) {
      const y = v[p + 1];
      z = v[p] = (v[p] + xxteaMx(sum, y, z, p, e, k)) >>> 0;
    }
    const y = v[0];
    z = v[last] = (v[last] + xxteaMx(sum, y, z, last, e, k)) >>> 0;
  }
  const enc = uint32ArrayToBuffer(v, false);
  return enc ? enc.toString('base64') : '';
}

export function xxteaDecryptFromBase64(
  base64Input: string,
  key = JRSKAN_XXTEA_KEY,
): string | null {
  const clean = String(base64Input || '').replace(/\s+/g, '');
  if (!clean) return null;
  let raw: Buffer;
  try {
    raw = Buffer.from(clean, 'base64');
  } catch {
    return null;
  }
  if (raw.length < 8 || raw.length % 4 !== 0) return null;

  const v = bytesToUint32Array(raw, false);
  const k = bytesToUint32Array(Buffer.from(key, 'utf8'), false);
  while (k.length < 4) k.push(0);

  const n = v.length;
  const last = n - 1;
  let y = v[0];
  let sum = (Math.floor(6 + 52 / n) * XXTEA_DELTA) >>> 0;
  while (sum !== 0) {
    const e = (sum >>> 2) & 3;
    for (let p = last; p > 0; p--) {
      const z = v[p - 1];
      y = v[p] = (v[p] - xxteaMx(sum, y, z, p, e, k)) >>> 0;
    }
    const z = v[last];
    y = v[0] = (v[0] - xxteaMx(sum, y, z, 0, e, k)) >>> 0;
    sum = (sum - XXTEA_DELTA) >>> 0;
  }

  const out = uint32ArrayToBuffer(v, true);
  if (!out) return null;
  return out.toString('utf8');
}

function normalizeResolvedStreamUrl(raw: string): string | null {
  let u = String(raw || '').trim();
  if (!u) return null;
  if (u.startsWith('//')) u = `https:${u}`;
  if (!isSafePublicHttpUrl(u, true)) return null;
  return u;
}

async function fetchText(
  url: string,
  opts: { referer?: string; timeoutMs?: number } = {},
): Promise<{ status: number; text: string }> {
  const headers: Record<string, string> = {
    'user-agent': BROWSER_UA,
    accept: 'text/html,application/javascript,application/json,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };
  if (opts.referer) headers.referer = opts.referer;
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(opts.timeoutMs ?? FETCH_TIMEOUT_MS),
  });
  const text = await res.text();
  if (text.length > 2 * 1024 * 1024) {
    throw new Error('JRS 上游响应过大');
  }
  return { status: res.status, text };
}

function dedupeAndSortPlayHosts(candidates: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of candidates) {
    if (!isSafePublicHttpUrl(raw)) continue;
    const u = new URL(raw);
    const hostname = u.hostname.toLowerCase();
    if (KNOWN_DEAD_PLAY_HOSTS.has(hostname)) continue;
    const proto = KNOWN_HTTPS_PLAY_HOSTS.has(hostname) ? 'https:' : u.protocol;
    const origin = `${proto}//${u.host}`;
    if (!seen.has(origin)) {
      seen.add(origin);
      out.push(origin);
    }
  }
  return out;
}

export async function discoverJrskanPlayHosts(
  config: SportsConfig,
  forceRefresh = false,
): Promise<string[]> {
  const override = (config.jrskanBaseUrl || '').trim().replace(/\/+$/, '');
  const cacheKey = override || 'default';
  const cached = playHostsCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.at < PLAY_HOSTS_TTL_MS) {
    return cached.hosts;
  }

  const running = playHostsInflight.get(cacheKey);
  if (running) return running;

  const task = (async () => {
    const prioritized: string[] = [];
    const mirrorsToProbe: string[] = [];

    if (override && isSafePublicHttpUrl(override)) {
      const u = new URL(override);
      if (u.hostname.toLowerCase().startsWith('play.') || u.pathname.startsWith('/play')) {
        prioritized.push(`${u.protocol}//${u.host}`);
      } else {
        mirrorsToProbe.push(`${u.protocol}//${u.host}`);
      }
    }

    for (const m of DEFAULT_MIRRORS) {
      if (!mirrorsToProbe.includes(m)) mirrorsToProbe.push(m);
    }

    let discovered: string[] = [];
    for (const mirror of mirrorsToProbe) {
      try {
        const { status, text } = await fetchText(`${mirror}/`, {
          timeoutMs: MIRROR_PROBE_TIMEOUT_MS,
        });
        if (status >= 200 && status < 400) {
          const found = extractPlayHostsFromMirrorHtml(text);
          if (found.length > 0) {
            discovered = found;
            break;
          }
        }
      } catch {
        // try next mirror
      }
    }

    // Fallback: extract literal mobile mirrors from mm.js if all default mirrors failed
    if (discovered.length === 0) {
      try {
        const { status, text } = await fetchText(JRSKAN_MM_URL, {
          timeoutMs: MIRROR_PROBE_TIMEOUT_MS,
        });
        if (status >= 200 && status < 400) {
          const mmMirrors = Array.from(
            new Set(
              Array.from(text.matchAll(/['"](https:\/\/m\.[a-z0-9-]+\.com)['"]/gi)).map(m => m[1]),
            ),
          ).filter(u => !mirrorsToProbe.includes(u) && isSafePublicHttpUrl(u, true));
          for (const mirror of mmMirrors.slice(0, 3)) {
            try {
              const res = await fetchText(`${mirror}/`, { timeoutMs: MIRROR_PROBE_TIMEOUT_MS });
              if (res.status >= 200 && res.status < 400) {
                const found = extractPlayHostsFromMirrorHtml(res.text);
                if (found.length > 0) {
                  discovered = found;
                  break;
                }
              }
            } catch {
              // continue
            }
          }
        }
      } catch {
        // ignore and fall back to verified defaults
      }
    }

    const merged = dedupeAndSortPlayHosts([
      ...prioritized,
      ...discovered,
      ...FALLBACK_PLAY_HOSTS,
    ]);
    // Keep explicit override first; otherwise ensure HTTPS hosts precede HTTP fallbacks
    const finalHosts =
      prioritized.length > 0
        ? merged
        : [
            ...merged.filter(h => h.startsWith('https://')),
            ...merged.filter(h => !h.startsWith('https://')),
          ];

    playHostsCache.set(cacheKey, { at: Date.now(), hosts: finalHosts });
    return finalHosts;
  })().finally(() => {
    playHostsInflight.delete(cacheKey);
  });

  playHostsInflight.set(cacheKey, task);
  return task;
}

function filterMatchesBySport(matches: SportsMatch[], sport: SportCategory): SportsMatch[] {
  if (sport === 'all') return matches;
  return matches.filter(m => m.sport === sport);
}

export async function getJrskanSchedule(
  sport: SportCategory,
  config: SportsConfig,
  forceRefresh = false,
): Promise<{
  matches: SportsMatch[];
  ok: boolean;
  stale: boolean;
  baseUrl?: string;
  error?: string;
}> {
  const cacheKey = (config.jrskanBaseUrl || '').trim().replace(/\/+$/, '') || 'default';
  const cached = scheduleCache.get(cacheKey);
  const age = cached ? Date.now() - cached.at : Infinity;

  if (!forceRefresh && cached && age < SCHEDULE_FRESH_TTL_MS) {
    return {
      matches: filterMatchesBySport(cached.matches, sport),
      ok: true,
      stale: false,
      baseUrl: cached.baseUrl,
    };
  }

  const tripped = circuitBreaker.get(cacheKey);
  if (!forceRefresh && tripped && Date.now() < tripped.until) {
    if (cached && age < SCHEDULE_STALE_TTL_MS) {
      return {
        matches: filterMatchesBySport(cached.matches, sport),
        ok: true,
        stale: true,
        baseUrl: cached.baseUrl,
        error: tripped.error,
      };
    }
    return {
      matches: [],
      ok: false,
      stale: false,
      error: tripped.error,
    };
  }

  if (!forceRefresh && cached && age < SCHEDULE_STALE_TTL_MS) {
    if (!scheduleInflight.has(cacheKey)) {
      void getJrskanSchedule('all', config, true).catch(() => {});
    }
    return {
      matches: filterMatchesBySport(cached.matches, sport),
      ok: true,
      stale: true,
      baseUrl: cached.baseUrl,
    };
  }

  const running = scheduleInflight.get(cacheKey);
  if (running) {
    const res = await running;
    return { ...res, matches: filterMatchesBySport(res.matches, sport) };
  }

  const task = (async () => {
    try {
      const [indexRes, eventSettled, hostsSettled] = await Promise.all([
        fetchText(JRSKAN_INDEX_URL, { timeoutMs: FETCH_TIMEOUT_MS }),
        fetchText(JRSKAN_EVENT_URL, { timeoutMs: FETCH_TIMEOUT_MS }).catch(() => null),
        discoverJrskanPlayHosts(config, false).catch(() => FALLBACK_PLAY_HOSTS),
      ]);

      if (indexRes.status >= 400) {
        throw new Error(`JRS 赛程接口 HTTP ${indexRes.status}`);
      }

      const eventFeed =
        eventSettled && eventSettled.status < 400
          ? decryptJrskanEventPayload(eventSettled.text)
          : null;
      const primaryPlayHost = hostsSettled[0] || FALLBACK_PLAY_HOSTS[0];
      const allMatches = parseJrskanIndexJs(indexRes.text, eventFeed, primaryPlayHost);

      circuitBreaker.delete(cacheKey);
      scheduleCache.set(cacheKey, {
        at: Date.now(),
        matches: allMatches,
        baseUrl: primaryPlayHost,
      });

      return {
        matches: allMatches,
        ok: true,
        stale: false,
        baseUrl: primaryPlayHost,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      circuitBreaker.set(cacheKey, {
        until: Date.now() + CIRCUIT_TTL_MS,
        error: msg,
      });
      if (cached && Date.now() - cached.at < SCHEDULE_STALE_TTL_MS) {
        return {
          matches: cached.matches,
          ok: true,
          stale: true,
          baseUrl: cached.baseUrl,
          error: msg,
        };
      }
      return {
        matches: [],
        ok: false,
        stale: false,
        error: msg,
      };
    }
  })().finally(() => {
    scheduleInflight.delete(cacheKey);
  });

  scheduleInflight.set(cacheKey, task);
  const res = await task;
  return { ...res, matches: filterMatchesBySport(res.matches, sport) };
}

export async function getJrskanChannels(
  steamIdInput: string,
  config: SportsConfig,
  forceRefresh = false,
): Promise<JrskanChannelsResponse> {
  const steamId = validateJrskanSteamId(steamIdInput);
  if (!steamId) {
    return {
      ok: false,
      steamId: String(steamIdInput || '').trim(),
      channels: [],
      error: '无效的 JRS 场次 ID',
    };
  }

  const cacheKey = `${(config.jrskanBaseUrl || '').trim()}|${steamId}`;
  const cached = channelsCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() - cached.at < CHANNELS_CACHE_TTL_MS) {
    return { ...cached.res, cached: true };
  }

  const running = channelsInflight.get(cacheKey);
  if (running) return running;

  const task = (async (): Promise<JrskanChannelsResponse> => {
    const hosts = await discoverJrskanPlayHosts(config, forceRefresh);
    let lastError = '未能拉取 JRS 直播信号列表';

    for (const host of hosts) {
      const pageUrl = `${host}/play/steam${steamId}.html`;
      try {
        const { status, text } = await fetchText(pageUrl, {
          referer: `${DEFAULT_MIRRORS[0]}/`,
          timeoutMs: FETCH_TIMEOUT_MS,
        });
        if (status >= 400) {
          lastError = `JRS 播放页 HTTP ${status}`;
          continue;
        }
        const channels = parseJrskanSteamChannelsHtml(text, steamId, host);
        const res: JrskanChannelsResponse = {
          ok: channels.length > 0,
          steamId,
          playHost: host,
          pageUrl,
          channels,
          cached: false,
          ...(channels.length === 0 ? { error: '该场次暂无可用直播信号' } : {}),
        };
        if (channels.length > 0) {
          channelsCache.set(cacheKey, { at: Date.now(), res });
        }
        return res;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      ok: false,
      steamId,
      channels: [],
      error: lastError,
    };
  })().finally(() => {
    channelsInflight.delete(cacheKey);
  });

  channelsInflight.set(cacheKey, task);
  return task;
}

export async function resolveJrskanStream(
  steamIdInput: string,
  playPathInput: string,
  config: SportsConfig,
  forceRefresh = false,
): Promise<JrskanResolveResponse> {
  const steamId = validateJrskanSteamId(steamIdInput);
  if (!steamId) {
    return {
      ok: false,
      steamId: String(steamIdInput || '').trim(),
      playPath: String(playPathInput || '').trim(),
      error: '无效的 JRS 场次 ID',
    };
  }

  const playPath = validateJrskanPlayPath(playPathInput);
  if (!playPath) {
    return {
      ok: false,
      steamId,
      playPath: String(playPathInput || '').trim(),
      error: '无效的 JRS 信号路径',
    };
  }

  const { kind, directPlayable } = classifyJrskanChannelKind(playPath);
  const hosts = await discoverJrskanPlayHosts(config, false);
  const defaultPageUrl = `${hosts[0] || FALLBACK_PLAY_HOSTS[0]}/play/steam${steamId}.html`;

  if (!directPlayable) {
    return {
      ok: false,
      steamId,
      playPath,
      kind,
      pageUrl: defaultPageUrl,
      error: '该线路暂不支持站内直连解析，请切换其他高清线路或外链打开',
    };
  }

  const cacheKey = `${(config.jrskanBaseUrl || '').trim()}|${steamId}|${playPath}`;
  const cached = resolveCache.get(cacheKey);
  if (!forceRefresh && cached && Date.now() < cached.expiresAt) {
    return { ...cached.res, cached: true };
  }

  const running = resolveInflight.get(cacheKey);
  if (running) return running;

  const task = (async (): Promise<JrskanResolveResponse> => {
    if (kind === 'sm') {
      const qs = playPath.includes('?') ? playPath.slice(playPath.indexOf('?') + 1) : '';
      const params = new URLSearchParams(qs);
      const roomId = (params.get('id') || '').trim();
      if (!SM_ROOM_ID_RE.test(roomId)) {
        return {
          ok: false,
          steamId,
          playPath,
          kind,
          pageUrl: defaultPageUrl,
          error: '无效的主播解说信号 ID',
        };
      }

      let lastError = '解析主播解说流失败';
      for (const host of hosts) {
        const pageUrl = `${host}/play/steam${steamId}.html`;
        const roomUrl = `${host}/play/${roomId}.html`;
        try {
          const { status, text } = await fetchText(roomUrl, {
            referer: `${host}/play/sm.html?id=${encodeURIComponent(roomId)}&id2=`,
            timeoutMs: FETCH_TIMEOUT_MS,
          });
          if (status >= 400) {
            lastError = `JRS 子播放页 HTTP ${status}`;
            continue;
          }
          const trimmed = text.trim();
          if (!trimmed || trimmed === '.') {
            return {
              ok: false,
              steamId,
              playPath,
              kind,
              offline: true,
              pageUrl,
              error: '该信号暂未开播或已下线',
            };
          }

          let streamUrl: string | null = null;
          const msssMatch = /msss\.html\?id=([^"'&\s<>]+)/i.exec(trimmed);
          if (msssMatch) {
            let decodedParam = msssMatch[1];
            try {
              decodedParam = decodeURIComponent(decodedParam);
            } catch {
              // keep raw param
            }
            streamUrl = restoreJrskanSmUrl(decodedParam);
          }

          if (!streamUrl) {
            const directM3u8 = /((?:https?:)?\/\/[^"'\s<>\\]+?\.m3u8(?:\?[^"'\s<>\\]*)?)/i.exec(
              trimmed,
            );
            if (directM3u8) {
              streamUrl = normalizeResolvedStreamUrl(directM3u8[1]);
            }
          }

          if (!streamUrl) {
            return {
              ok: false,
              steamId,
              playPath,
              kind,
              offline: true,
              pageUrl,
              error: '未在主播解说页找到可用 HLS 流',
            };
          }

          const expiresAt = Date.now() + RESOLVE_SM_TTL_MS;
          const res: JrskanResolveResponse = {
            ok: true,
            steamId,
            playPath,
            kind,
            url: streamUrl,
            type: 'hls',
            headers: {},
            expiresAt,
            pageUrl,
            cached: false,
          };
          resolveCache.set(cacheKey, { expiresAt, res });
          return res;
        } catch (err) {
          lastError = err instanceof Error ? err.message : String(err);
        }
      }

      return {
        ok: false,
        steamId,
        playPath,
        kind,
        pageUrl: defaultPageUrl,
        error: lastError,
      };
    }

    // XXTEA-encoded routes: kbs / mgxl / pao / oo / wen
    let lastError = '解析 JRS 高清信号失败';
    for (const host of hosts) {
      const pageUrl = `${host}/play/steam${steamId}.html`;
      const targetUrl = `${host}${playPath}`;
      try {
        const { status, text } = await fetchText(targetUrl, {
          referer: pageUrl,
          timeoutMs: FETCH_TIMEOUT_MS,
        });
        if (status >= 400) {
          lastError = `JRS 信号页 HTTP ${status}`;
          continue;
        }
        const trimmed = text.trim();
        if (!trimmed || trimmed === '.') {
          return {
            ok: false,
            steamId,
            playPath,
            kind,
            offline: true,
            pageUrl,
            error: '该信号暂未开播或已下线',
          };
        }

        const encMatch = /var\s+encodedStr\s*=\s*['"]([^'"]+)['"]/.exec(trimmed);
        if (!encMatch) {
          return {
            ok: false,
            steamId,
            playPath,
            kind,
            offline: true,
            pageUrl,
            error: '该信号暂未开播或已下线',
          };
        }

        const decrypted = xxteaDecryptFromBase64(encMatch[1], JRSKAN_XXTEA_KEY);
        if (!decrypted) {
          return {
            ok: false,
            steamId,
            playPath,
            kind,
            pageUrl,
            error: 'JRS 信号解密失败',
          };
        }

        let payload: { url?: unknown; ts?: unknown };
        try {
          payload = JSON.parse(decrypted) as { url?: unknown; ts?: unknown };
        } catch {
          return {
            ok: false,
            steamId,
            playPath,
            kind,
            pageUrl,
            error: 'JRS 信号载荷解析失败',
          };
        }

        const streamUrl =
          typeof payload.url === 'string' ? normalizeResolvedStreamUrl(payload.url) : null;
        if (!streamUrl) {
          return {
            ok: false,
            steamId,
            playPath,
            kind,
            pageUrl,
            error: 'JRS 返回了无效或不安全的播放地址',
          };
        }

        const expiresAt = Date.now() + RESOLVE_XXTEA_TTL_MS;
        const res: JrskanResolveResponse = {
          ok: true,
          steamId,
          playPath,
          kind,
          url: streamUrl,
          type: 'hls',
          headers: {},
          expiresAt,
          pageUrl,
          cached: false,
        };
        resolveCache.set(cacheKey, { expiresAt, res });
        return res;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
      }
    }

    return {
      ok: false,
      steamId,
      playPath,
      kind,
      pageUrl: defaultPageUrl,
      error: lastError,
    };
  })().finally(() => {
    resolveInflight.delete(cacheKey);
  });

  resolveInflight.set(cacheKey, task);
  return task;
}

export async function resolveJrskanExternalLink(
  steamIdInput: string,
  config: SportsConfig,
): Promise<{
  ok: boolean;
  url: string;
  fallbackUrl: string;
  blocked: boolean;
  via: 'direct';
  error?: string;
}> {
  const steamId = validateJrskanSteamId(steamIdInput);
  const fallbackBase = FALLBACK_PLAY_HOSTS[0];
  if (!steamId) {
    return {
      ok: false,
      url: fallbackBase,
      fallbackUrl: fallbackBase,
      blocked: false,
      via: 'direct',
      error: '无效的 JRS 场次 ID',
    };
  }
  const hosts = await discoverJrskanPlayHosts(config, false).catch(() => FALLBACK_PLAY_HOSTS);
  const primary = hosts[0] || fallbackBase;
  const pageUrl = `${primary}/play/steam${steamId}.html`;
  return {
    ok: true,
    url: pageUrl,
    fallbackUrl: pageUrl,
    blocked: false,
    via: 'direct',
  };
}
