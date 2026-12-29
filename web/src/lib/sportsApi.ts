import { parseWikisportHlsUrl, WIKISPORT_HLS_SOURCE } from '../../server/shared/wikisport';
import { accountFetch } from './accountSession';
import { isExternalProbeUrl, readMediaBytes } from './clientHlsProbe';
import { fetchHtmlViaExtension } from './directPlayExtension';
import type { LiveRoomCard, LiveStreamSource } from './liveTypes';
import { loadHls } from './loadMediaEngines';
import { isMobileDevice } from './mobile';

export type SportCategory =
  | 'all'
  | 'tennis'
  | 'football'
  | 'basketball'
  | 'table_tennis'
  | 'badminton'
  | 'f1'
  | 'snooker'
  | 'other';

export interface SportsConfig {
  zhibo90BaseUrl: string;
  jrskanBaseUrl: string;
  relayUrl: string;
  relayToken: string;
  enableZhibo90: boolean;
  enableJrskan: boolean;
  enable365Scores: boolean;
}

export interface SportsExternalSignal {
  id: string;
  provider: '90zhibo' | 'jrskan';
  label: string;
  rawId: string;
  fallbackUrl: string;
  pageUrl?: string;
  resolvedUrl?: string;
}

export interface SportsScorePeriod {
  label: string;
  home: string;
  away: string;
}

export interface SportsScoreDetail {
  homeScore: string;
  awayScore: string;
  summary: string;
  periods: SportsScorePeriod[];
  statusText: string;
  source: '365scores' | 'jrskan';
  externalId?: string;
}

export interface SportsMatch {
  id: string;
  sport: Exclude<SportCategory, 'all'>;
  date: string;
  dateLabel: string;
  time: string;
  startTs: number;
  league: string;
  title: string;
  home: string;
  away: string;
  homeLogo?: string;
  awayLogo?: string;
  homeCode?: string;
  awayCode?: string;
  homeColor?: string;
  awayColor?: string;
  isHot?: boolean;
  status: 'live' | 'upcoming' | 'ended';
  stage?: string;
  score?: SportsScoreDetail;
  externalSignals: SportsExternalSignal[];
  sources: Array<'90zhibo' | 'jrskan' | '365scores'>;
}

export interface SportsScheduleStatus {
  zhibo90: {
    enabled: boolean;
    ok: boolean;
    blocked: boolean;
    via: 'relay' | 'direct' | 'extension' | 'none';
    count: number;
    error?: string;
  };
  jrskan: {
    enabled: boolean;
    ok: boolean;
    count: number;
    error?: string;
    stale?: boolean;
    baseUrl?: string;
  };
  scores365: {
    enabled: boolean;
    ok: boolean;
    count: number;
    error?: string;
  };
  updatedAt: number;
}

export interface SportsScheduleResponse {
  sport: SportCategory;
  matches: SportsMatch[];
  status: SportsScheduleStatus;
  configSummary: {
    zhibo90BaseUrl: string;
    jrskanBaseUrl: string;
    relayUrl: string;
    hasRelay: boolean;
    enableZhibo90: boolean;
    enableJrskan: boolean;
    enable365Scores: boolean;
  };
}

export type JrskanChannelKind = 'kbs' | 'mgxl' | 'sm' | 'pao' | 'oo' | 'wen' | 'txf' | 'other';

export interface JrskanChannel {
  id: string;
  steamId: string;
  label: string;
  playPath: string;
  kind: JrskanChannelKind;
  priority: number;
  directPlayable: boolean;
  pageUrl: string;
}

export interface JrskanChannelsResponse {
  ok: boolean;
  steamId: string;
  playHost?: string;
  pageUrl?: string;
  channels: JrskanChannel[];
  cached?: boolean;
  error?: string;
}

export interface JrskanResolveResponse {
  ok: boolean;
  steamId: string;
  playPath: string;
  kind?: JrskanChannelKind;
  url?: string;
  type?: 'hls';
  headers?: Record<string, string>;
  expiresAt?: number;
  pageUrl?: string;
  offline?: boolean;
  cached?: boolean;
  error?: string;
}

export interface SportsResolveLinkResult {
  ok: boolean;
  url: string;
  fallbackUrl: string;
  blocked: boolean;
  via: 'relay' | 'direct' | 'extension';
  error?: string;
}

export const SPORTS_CATEGORY_META: Array<{
  id: SportCategory;
  label: string;
  icon: string;
  zhibo90Path: string;
}> = [
  { id: 'all', label: '全部', icon: '🌐', zhibo90Path: '/' },
  { id: 'tennis', label: '网球', icon: '🎾', zhibo90Path: '/live/wangqiu/' },
  { id: 'basketball', label: '篮球', icon: '🏀', zhibo90Path: '/live/basketball/' },
  { id: 'football', label: '足球', icon: '⚽', zhibo90Path: '/live/zuqiu/' },
  { id: 'table_tennis', label: '乒乓球', icon: '🏓', zhibo90Path: '/live/pingpangqiu/' },
  { id: 'badminton', label: '羽毛球', icon: '🏸', zhibo90Path: '/live/yumaoqiu/' },
  { id: 'f1', label: 'F1 赛车', icon: '🏎️', zhibo90Path: '/live/f1/' },
  { id: 'snooker', label: '斯诺克', icon: '🎱', zhibo90Path: '/live/sinuoke/' },
];

export const SPORT_LABEL_MAP: Record<Exclude<SportCategory, 'all'>, { label: string; icon: string }> = {
  tennis: { label: '网球', icon: '🎾' },
  basketball: { label: '篮球', icon: '🏀' },
  football: { label: '足球', icon: '⚽' },
  table_tennis: { label: '乒乓球', icon: '🏓' },
  badminton: { label: '羽毛球', icon: '🏸' },
  f1: { label: 'F1', icon: '🏎️' },
  snooker: { label: '斯诺克', icon: '🎱' },
  other: { label: '综合', icon: '🏆' },
};

async function sportsRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await accountFetch(url, {
    credentials: 'include',
    headers: {
      ...(init?.body ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
    ...init,
  });
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // ignore
    }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

export const sportsApi = {
  getScore: (gameId: string, provider: SportsScoreDetail['source']) =>
    sportsRequest<{ score: SportsScoreDetail | null }>(
      `/api/sports/score/${encodeURIComponent(gameId)}?provider=${provider}`,
    ),

  getUpcoming: (sport: SportCategory) =>
    sportsRequest<{ matches: SportsMatch[]; partial: boolean }>(`/api/sports/upcoming?sport=${sport}`),

  getSchedule: (sport: SportCategory = 'all', refresh = false) => {
    const qs = new URLSearchParams({ sport });
    if (refresh) qs.set('refresh', '1');
    return sportsRequest<SportsScheduleResponse>(`/api/sports/schedule?${qs.toString()}`);
  },

  getMatch: (id: string, sport: SportCategory = 'all', refresh = false) => {
    const qs = new URLSearchParams({ sport });
    if (refresh) qs.set('refresh', '1');
    return sportsRequest<{ match: SportsMatch }>(
      `/api/sports/match/${encodeURIComponent(id)}?${qs.toString()}`,
    );
  },

  resolveExternalLink: (rawId: string, provider: '90zhibo' | 'jrskan' = '90zhibo') => {
    const qs = new URLSearchParams({ provider, id: rawId });
    return sportsRequest<SportsResolveLinkResult>(`/api/sports/resolve-link?${qs.toString()}`);
  },

  getGoUrl: (rawId: string, provider: '90zhibo' | 'jrskan' = '90zhibo') =>
    `/api/sports/go?provider=${encodeURIComponent(provider)}&id=${encodeURIComponent(rawId)}`,

  getJrskanChannels: (
    steamId: string,
    opts?: { force?: boolean },
  ): Promise<JrskanChannelsResponse> => fetchJrskanChannelsWithCache(steamId, opts),

  resolveJrskanStream: (
    steamId: string,
    playPath: string,
    opts?: { force?: boolean },
  ): Promise<JrskanResolveResponse> => resolveJrskanStreamWithCache(steamId, playPath, opts),

  getConfig: () => sportsRequest<SportsConfig>('/api/sports/config'),

  updateConfig: (patch: Partial<SportsConfig>) =>
    sportsRequest<SportsConfig>('/api/sports/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  searchRooms: (q: string) => {
    const qs = new URLSearchParams({ q });
    return sportsRequest<{ items: LiveRoomCard[]; errors: Record<string, string> }>(
      `/api/sports/rooms?${qs.toString()}`,
    );
  },

  ingestClientHtml: (sport: SportCategory, html: string, via: 'extension' | 'relay') =>
    sportsRequest<SportsScheduleResponse>('/api/sports/ingest-html', {
      method: 'POST',
      body: JSON.stringify({ sport, html, via }),
    }),
};

// ==================== Jrskan In-Memory Cache & Prefetch ====================
const JRSKAN_CHANNELS_TTL_MS = 55_000;
const JRSKAN_STREAM_MAX_TTL_MS = 90_000;
const JRSKAN_EXPIRY_MARGIN_MS = 20_000;
const MAX_CONCURRENT_JRSKAN_PREFETCH = 2;

const jrskanChannelsCache = new Map<string, { data: JrskanChannelsResponse; validUntil: number }>();
const jrskanChannelsInflight = new Map<string, Promise<JrskanChannelsResponse>>();
const jrskanStreamCache = new Map<string, { data: JrskanResolveResponse; validUntil: number }>();
const jrskanStreamInflight = new Map<string, Promise<JrskanResolveResponse>>();
let activeJrskanPrefetchCount = 0;

function jrskanStreamKey(steamId: string, playPath: string): string {
  return `${steamId.trim()}|${playPath.trim()}`;
}

function computeJrskanStreamValidUntil(now: number, expiresAt?: number): number {
  const defaultUntil = now + JRSKAN_STREAM_MAX_TTL_MS;
  if (typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= 0) {
    return defaultUntil;
  }
  const expiresMs = expiresAt < 1e12 ? expiresAt * 1000 : expiresAt;
  const safeUntil = expiresMs - JRSKAN_EXPIRY_MARGIN_MS;
  if (safeUntil <= now + 10_000) return now + 15_000;
  return Math.min(defaultUntil, safeUntil);
}

export function readCachedJrskanChannels(steamId: string): JrskanChannelsResponse | null {
  const key = steamId.trim();
  if (!key) return null;
  const hit = jrskanChannelsCache.get(key);
  if (!hit) return null;
  if (Date.now() < hit.validUntil && hit.data.ok && hit.data.channels.length > 0) {
    return hit.data;
  }
  jrskanChannelsCache.delete(key);
  return null;
}

export function readCachedJrskanStream(
  steamId: string,
  playPath: string,
): JrskanResolveResponse | null {
  const key = jrskanStreamKey(steamId, playPath);
  const hit = jrskanStreamCache.get(key);
  if (!hit) return null;
  if (Date.now() < hit.validUntil && hit.data.ok && hit.data.url && !hit.data.offline) {
    return hit.data;
  }
  jrskanStreamCache.delete(key);
  return null;
}

export function invalidateJrskanStreamCache(steamId: string, playPath?: string): void {
  const sid = steamId.trim();
  if (!sid) return;
  if (playPath) {
    jrskanStreamCache.delete(jrskanStreamKey(sid, playPath));
    return;
  }
  const prefix = `${sid}|`;
  for (const k of jrskanStreamCache.keys()) {
    if (k.startsWith(prefix)) jrskanStreamCache.delete(k);
  }
  jrskanChannelsCache.delete(sid);
}

async function fetchJrskanChannelsWithCache(
  steamId: string,
  opts?: { force?: boolean },
): Promise<JrskanChannelsResponse> {
  const key = steamId.trim();
  const force = Boolean(opts?.force);
  if (!force) {
    const hit = readCachedJrskanChannels(key);
    if (hit) return hit;
    const running = jrskanChannelsInflight.get(key);
    if (running) return running;
  } else {
    jrskanChannelsCache.delete(key);
  }

  const qs = new URLSearchParams({ id: key });
  if (force) qs.set('force', '1');

  const task = sportsRequest<JrskanChannelsResponse>(
    `/api/sports/jrskan/channels?${qs.toString()}`,
  )
    .then(res => {
      if (res.ok && res.channels.length > 0) {
        jrskanChannelsCache.set(key, {
          data: res,
          validUntil: Date.now() + JRSKAN_CHANNELS_TTL_MS,
        });
        if (jrskanChannelsCache.size > 120) {
          const oldest = jrskanChannelsCache.keys().next().value;
          if (oldest) jrskanChannelsCache.delete(oldest);
        }
      }
      return res;
    })
    .finally(() => {
      if (jrskanChannelsInflight.get(key) === task) {
        jrskanChannelsInflight.delete(key);
      }
    });

  if (!force) {
    jrskanChannelsInflight.set(key, task);
  }
  return task;
}

async function resolveJrskanStreamWithCache(
  steamId: string,
  playPath: string,
  opts?: { force?: boolean },
): Promise<JrskanResolveResponse> {
  const sid = steamId.trim();
  const path = playPath.trim();
  const key = jrskanStreamKey(sid, path);
  const force = Boolean(opts?.force);

  if (!force) {
    const hit = readCachedJrskanStream(sid, path);
    if (hit) return { ...hit, cached: true };
    const running = jrskanStreamInflight.get(key);
    if (running) return running;
  } else {
    jrskanStreamCache.delete(key);
  }

  const task = sportsRequest<JrskanResolveResponse>('/api/sports/jrskan/resolve', {
    method: 'POST',
    body: JSON.stringify({ steamId: sid, playPath: path, force }),
  })
    .then(res => {
      if (res.ok && res.url && !res.offline) {
        const now = Date.now();
        jrskanStreamCache.set(key, {
          data: res,
          validUntil: computeJrskanStreamValidUntil(now, res.expiresAt),
        });
        if (jrskanStreamCache.size > 120) {
          const oldest = jrskanStreamCache.keys().next().value;
          if (oldest) jrskanStreamCache.delete(oldest);
        }
      }
      return res;
    })
    .finally(() => {
      if (jrskanStreamInflight.get(key) === task) {
        jrskanStreamInflight.delete(key);
      }
    });

  if (!force) {
    jrskanStreamInflight.set(key, task);
  }
  return task;
}

export function prefetchJrskanChannels(steamId: string): void {
  const key = steamId.trim();
  if (!key) return;
  if (readCachedJrskanChannels(key) || jrskanChannelsInflight.has(key)) return;
  if (activeJrskanPrefetchCount >= MAX_CONCURRENT_JRSKAN_PREFETCH) return;

  activeJrskanPrefetchCount += 1;
  void fetchJrskanChannelsWithCache(key)
    .catch(() => {})
    .finally(() => {
      activeJrskanPrefetchCount = Math.max(0, activeJrskanPrefetchCount - 1);
    });
}

// ==================== Session & Local SWR Cache (0ms 首屏与切 Tab 秒开) ====================
const MATCH_CACHE_KEY = 'cinebox:sports:match-cache:v2';
const SCHEDULE_SWR_PREFIX = 'cinebox:sports:schedule-swr:v2:';
const CLIENT_HTML_CACHE_PREFIX = 'cinebox:sports:client-html:v1:';
const RELAY_HINT_KEY = 'cinebox:sports:relay-hint:v1';
const SCHEDULE_SWR_MAX_AGE_MS = 30 * 60_000;
const CLIENT_HTML_TTL_MS = 3 * 60_000;

export function readSportsScheduleSwr(sport: SportCategory): SportsScheduleResponse | null {
  try {
    const raw = localStorage.getItem(`${SCHEDULE_SWR_PREFIX}${sport}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: number; data?: SportsScheduleResponse };
    if (!parsed?.data || !parsed.savedAt || Date.now() - parsed.savedAt > SCHEDULE_SWR_MAX_AGE_MS) {
      return null;
    }
    return parsed.data;
  } catch {
    return null;
  }
}

export function writeSportsScheduleSwr(sport: SportCategory, data: SportsScheduleResponse): void {
  try {
    localStorage.setItem(
      `${SCHEDULE_SWR_PREFIX}${sport}`,
      JSON.stringify({ savedAt: Date.now(), data }),
    );
    if (data.configSummary) {
      localStorage.setItem(
        RELAY_HINT_KEY,
        JSON.stringify({
          baseUrl: data.configSummary.zhibo90BaseUrl,
          relayUrl: data.configSummary.relayUrl,
          serverUnreachable: data.status.zhibo90.enabled && !data.status.zhibo90.ok,
        }),
      );
    }
  } catch {
    // ignore quota errors
  }
}

export function readSportsRelayHint(): {
  baseUrl: string;
  relayUrl: string;
  serverUnreachable: boolean;
} | null {
  try {
    const raw = localStorage.getItem(RELAY_HINT_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as {
      baseUrl?: string;
      relayUrl?: string;
      serverUnreachable?: boolean;
    };
    return {
      baseUrl: p.baseUrl || 'https://www.90zhibo.com',
      relayUrl: p.relayUrl || '',
      serverUnreachable: Boolean(p.serverUnreachable),
    };
  } catch {
    return null;
  }
}

export function readClientZhiboHtmlCache(
  sport: SportCategory,
): { html: string; via: 'relay' | 'extension'; at: number } | null {
  try {
    const raw = sessionStorage.getItem(`${CLIENT_HTML_CACHE_PREFIX}${sport}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { html?: string; via?: 'relay' | 'extension'; at?: number };
    if (!parsed?.html || !parsed.via || !parsed.at || Date.now() - parsed.at > CLIENT_HTML_TTL_MS) {
      return null;
    }
    return { html: parsed.html, via: parsed.via, at: parsed.at };
  } catch {
    return null;
  }
}

export function writeClientZhiboHtmlCache(
  sport: SportCategory,
  html: string,
  via: 'relay' | 'extension',
): void {
  try {
    sessionStorage.setItem(
      `${CLIENT_HTML_CACHE_PREFIX}${sport}`,
      JSON.stringify({ html, via, at: Date.now() }),
    );
  } catch {
    // ignore quota errors
  }
}

export function clearClientZhiboHtmlCache(sport?: SportCategory): void {
  try {
    if (sport) {
      sessionStorage.removeItem(`${CLIENT_HTML_CACHE_PREFIX}${sport}`);
      return;
    }
    for (const c of SPORTS_CATEGORY_META) {
      sessionStorage.removeItem(`${CLIENT_HTML_CACHE_PREFIX}${c.id}`);
    }
  } catch {
    // ignore
  }
}

export function cacheSportsMatchesInSession(matches: SportsMatch[]): void {
  try {
    const existing = loadAllCachedSportsMatches();
    for (const m of matches) {
      existing[m.id] = m;
    }
    const entries = Object.entries(existing).slice(-300);
    sessionStorage.setItem(MATCH_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage quota errors
  }
}

export function loadAllCachedSportsMatches(): Record<string, SportsMatch> {
  try {
    const raw = sessionStorage.getItem(MATCH_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, SportsMatch>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function loadCachedSportsMatch(id: string): SportsMatch | null {
  return loadAllCachedSportsMatches()[id] || null;
}

// ==================== Browser Extension Local Fallback ====================
function simpleHash(input: string): string {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function stripTags(html: string): string {
  return html
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function inferClientSport(text: string, hint: SportCategory): Exclude<SportCategory, 'all'> {
  if (hint !== 'all' && hint !== 'other') return hint;
  const s = text.toLowerCase();
  if (/网球|tennis|atp|wta|澳网|法网|温网|美网|六王/.test(s)) return 'tennis';
  if (/乒乓|wtt|ittf/.test(s)) return 'table_tennis';
  if (/羽毛球|bwf/.test(s)) return 'badminton';
  if (/f1|赛车|motogp/.test(s)) return 'f1';
  if (/斯诺克|台球|snooker/.test(s)) return 'snooker';
  if (/篮球|nba|cba|wcba|女篮|男篮/.test(s)) return 'basketball';
  if (/足球|英超|西甲|德甲|意甲|法甲|欧冠|英冠|中超|亚冠|杯|联/.test(s)) return 'football';
  return 'other';
}

export function parseZhibo90HtmlClient(
  html: string,
  sportHint: SportCategory,
  baseUrl: string,
): SportsMatch[] {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const now = new Date();
  const y0 = now.getFullYear();
  const m0 = String(now.getMonth() + 1).padStart(2, '0');
  const d0 = String(now.getDate()).padStart(2, '0');
  let curDate = `${y0}-${m0}-${d0}`;
  let curLabel = `${y0}年${Number(m0)}月${Number(d0)}日`;

  const matches: SportsMatch[] = [];
  const seen = new Set<string>();
  const tokenRegex =
    /<h[234][^>]*>([\s\S]*?)<\/h[234]>|<li[^>]*>\s*<div[^>]*class=['"][^'"]*tit[^'"]*['"][^>]*>([\s\S]*?)<\/div>\s*<div[^>]*class=['"][^'"]*con[^'"]*['"][^>]*>([\s\S]*?)<\/div>\s*<\/li>/gi;

  let m: RegExpExecArray | null;
  while ((m = tokenRegex.exec(html)) !== null) {
    if (m[1] !== undefined) {
      const heading = stripTags(m[1]);
      const dm = /(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(星期[一二三四五六日天]))?/.exec(heading);
      if (dm) {
        curDate = `${dm[1]}-${dm[2].padStart(2, '0')}-${dm[3].padStart(2, '0')}`;
        curLabel = `${dm[1]}年${Number(dm[2])}月${Number(dm[3])}日${dm[4] ? ` ${dm[4]}` : ''}`;
      }
      continue;
    }
    const titHtml = m[2] || '';
    const conHtml = m[3] || '';
    const tm = /<i[^>]*>(\d{1,2}:\d{2})<\/i>/i.exec(titHtml);
    const time = tm ? tm[1].padStart(5, '0') : '00:00';
    const sm = /<strong[^>]*>([\s\S]*?)<\/strong>/i.exec(titHtml);
    const league = sm ? stripTags(sm[1]) : '';
    const title = stripTags(
      titHtml
        .replace(/<i[^>]*>[\s\S]*?<\/i>/gi, ' ')
        .replace(/<strong[^>]*>[\s\S]*?<\/strong>/gi, ' '),
    );
    if (!title) continue;

    const externalSignals: SportsExternalSignal[] = [];
    const linkRe = /<a[^>]+href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
    let lm: RegExpExecArray | null;
    while ((lm = linkRe.exec(conHtml)) !== null) {
      const href = lm[1].replace(/&amp;/g, '&').trim();
      const label = stripTags(lm[2]) || '高清直播';
      const idm = /[?&]id=([^&#]+)/.exec(href);
      if (!idm) continue;
      const rawId = decodeURIComponent(idm[1]);
      const fallbackUrl = href.startsWith('http')
        ? href
        : `${cleanBase}${href.startsWith('/') ? '' : '/'}${href}`;
      externalSignals.push({
        id: `90z_${rawId}_${externalSignals.length}`,
        provider: '90zhibo',
        label,
        rawId,
        fallbackUrl,
      });
    }
    if (externalSignals.length === 0) continue;

    const sport = inferClientSport(`${league} ${title} ${externalSignals[0].label}`, sportHint);
    const vs = title.split(/\s+vs\.?\s+|\s+VS\.?\s+/);
    const home = (vs[0] || title).trim();
    const away = (vs[1] || '').trim();
    const startTs = Date.parse(`${curDate}T${time}:00+08:00`) || Date.now();
    const nowTs = Date.now();
    const dur = sport === 'tennis' ? 3.5 * 3600_000 : 2.3 * 3600_000;
    const status: 'live' | 'upcoming' | 'ended' =
      nowTs < startTs - 5 * 60_000 ? 'upcoming' : nowTs <= startTs + dur ? 'live' : 'ended';
    const id = `ext90_${sport}_${simpleHash(`${sport}|${curDate}|${time}|${title}`)}`;
    if (seen.has(id)) continue;
    seen.add(id);

    matches.push({
      id,
      sport,
      date: curDate,
      dateLabel: curLabel,
      time,
      startTs,
      league: league || SPORT_LABEL_MAP[sport].label,
      title,
      home,
      away,
      status,
      externalSignals,
      sources: ['90zhibo'],
    });
  }
  return matches;
}

export async function fetchZhibo90ScheduleViaExtension(
  sport: SportCategory,
  baseUrl: string,
): Promise<{ ok: boolean; matches: SportsMatch[]; error?: string }> {
  const cleanBase = (baseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const meta = SPORTS_CATEGORY_META.find(c => c.id === sport) || SPORTS_CATEGORY_META[0];
  const targetUrl = `${cleanBase}${meta.zhibo90Path}`;
  const res = await fetchHtmlViaExtension(targetUrl);
  if (!res.ok || !res.text) {
    return { ok: false, matches: [], error: res.error || `扩展拉取失败 (${res.status || 0})` };
  }
  if (/Attention Required! \| Cloudflare|Just a moment\.\.\./i.test(res.text)) {
    return { ok: false, matches: [], error: '本地浏览器访问 90zhibo 仍遇到 Cloudflare 验证' };
  }
  return { ok: true, matches: parseZhibo90HtmlClient(res.text, sport, cleanBase) };
}

export async function resolveZhibo90ViaExtension(
  rawId: string,
  baseUrl: string,
): Promise<SportsResolveLinkResult> {
  const cleanBase = (baseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const fallbackUrl = `${cleanBase}/zhibo.html?id=${encodeURIComponent(rawId)}`;
  const res = await fetchHtmlViaExtension(fallbackUrl, `${cleanBase}/`);
  if (!res.ok || !res.text) {
    return {
      ok: false,
      url: fallbackUrl,
      fallbackUrl,
      blocked: false,
      via: 'extension',
      error: res.error || '扩展拉取中转页失败',
    };
  }
  const re = /atob\(\s*['"]([A-Za-z0-9+/=_-]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(res.text)) !== null) {
    try {
      const decoded = atob(m[1]).trim();
      if (/^https?:\/\//i.test(decoded)) {
        return { ok: true, url: decoded, fallbackUrl, blocked: false, via: 'extension' };
      }
    } catch {
      // ignore
    }
  }
  return {
    ok: false,
    url: fallbackUrl,
    fallbackUrl,
    blocked: false,
    via: 'extension',
    error: '未在中转页中找到跳转地址',
  };
}

export async function fetchZhibo90HtmlClientFallback(
  sport: SportCategory,
  baseUrl: string,
  relayUrl: string,
  canUseExtension: boolean,
): Promise<{ ok: boolean; html?: string; via?: 'relay' | 'extension'; error?: string }> {
  const cleanBase = (baseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const meta = SPORTS_CATEGORY_META.find(c => c.id === sport) || SPORTS_CATEGORY_META[0];
  const targetUrl = `${cleanBase}${meta.zhibo90Path}`;

  // 1. 优先尝试浏览器直连已配置的 CF Worker（需 Worker 返回 CORS 头；浏览器有代理时可直接穿透 *.workers.dev）
  if (relayUrl && /^https?:\/\//i.test(relayUrl)) {
    try {
      const u = new URL(relayUrl);
      u.searchParams.set('url', targetUrl);
      const res = await fetch(u.href, { signal: AbortSignal.timeout(15_000) });
      if (res.ok) {
        const text = await res.text();
        if (text && !/Attention Required! \| Cloudflare|Just a moment\.\.\./i.test(text)) {
          return { ok: true, html: text, via: 'relay' };
        }
      }
    } catch {
      // fall through to extension
    }
  }

  // 2. 兜底走 CineBox 直连扩展（v1.0.3）使用本地浏览器网络拉取
  if (canUseExtension) {
    const res = await fetchHtmlViaExtension(targetUrl);
    if (res.ok && res.text && !/Attention Required! \| Cloudflare|Just a moment\.\.\./i.test(res.text)) {
      return { ok: true, html: res.text, via: 'extension' };
    }
    return { ok: false, error: res.error || '扩展拉取失败' };
  }

  return { ok: false, error: '浏览器直连中继失败且未安装 v1.0.3 直连扩展' };
}

function decodeAtobUrlFromHtml(html: string): string | null {
  const re = /atob\(\s*['"]([A-Za-z0-9+/=_-]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      const decoded = atob(m[1]).trim();
      if (/^https?:\/\//i.test(decoded)) return decoded;
    } catch {
      // ignore
    }
  }
  return null;
}

export async function resolveZhibo90ClientFallback(
  rawId: string,
  baseUrl: string,
  relayUrl: string,
  canUseExtension: boolean,
): Promise<SportsResolveLinkResult> {
  const cleanBase = (baseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const fallbackUrl = `${cleanBase}/zhibo.html?id=${encodeURIComponent(rawId)}`;

  if (relayUrl && /^https?:\/\//i.test(relayUrl)) {
    try {
      const u = new URL(relayUrl);
      u.searchParams.set('url', fallbackUrl);
      u.searchParams.set('referer', `${cleanBase}/`);
      const res = await fetch(u.href, { signal: AbortSignal.timeout(9_000) });
      if (res.ok) {
        const text = await res.text();
        const decoded = decodeAtobUrlFromHtml(text);
        if (decoded) {
          return { ok: true, url: decoded, fallbackUrl, blocked: false, via: 'relay' };
        }
      }
    } catch {
      // fall through
    }
  }

  if (canUseExtension) {
    const res = await fetchHtmlViaExtension(fallbackUrl, `${cleanBase}/`);
    if (res.ok && res.text) {
      const decoded = decodeAtobUrlFromHtml(res.text);
      if (decoded) {
        return { ok: true, url: decoded, fallbackUrl, blocked: false, via: 'extension' };
      }
    }
  }

  return {
    ok: false,
    url: fallbackUrl,
    fallbackUrl,
    blocked: false,
    via: 'extension',
    error: '未能解析目标地址，已回退原中转页',
  };
}

export interface WikispotStreamsResponse {
  ok: boolean;
  code?: number;
  title?: string;
  streams: Array<{ name: string; token: string }>;
  error?: string;
}

export interface WikispotResolvedPlayResponse {
  ok: boolean;
  urls: string[];
  expires?: number;
  channel?: string;
  error?: string;
}

export interface WikispotInAppStreamResult {
  ok: boolean;
  urls: string[];
  title?: string;
  expires?: number;
  via?: 'relay' | 'extension' | 'cache' | 'edge';
  error?: string;
}

export interface ResolvedSportsWebSignal {
  ok: boolean;
  browseUrl: string;
  fallbackUrl: string;
  urls: string[];
  title?: string;
  expires?: number;
  via?: 'relay' | 'extension' | 'direct' | 'cache' | 'edge';
  error?: string;
}

const WIKISPORT_CC_KEY = 'cinebox:sports:wikisport-cc:v1';
const WIKISPORT_CC_TTL_MS = 6 * 3600_000;
const WIKISPORT_SIGNAL_CACHE_KEY = 'cinebox:sports:wikisport-signal-cache:v1';
const WIKISPORT_SIGNAL_MAX_TTL_MS = 8 * 60_000;
const WIKISPORT_EXPIRY_MARGIN_MS = 90_000;

interface CachedWebSignalRecord {
  browseUrl: string;
  fallbackUrl: string;
  urls: string[];
  title?: string;
  expires?: number;
  via?: 'relay' | 'extension' | 'direct' | 'cache' | 'edge';
  cachedAt: number;
  validUntil: number;
}

const signalMemCache = new Map<string, CachedWebSignalRecord>();
const inflightSignalResolves = new Map<string, {
  baseUrl: string;
  relayUrl: string;
  canUseExtension: boolean;
  task: Promise<ResolvedSportsWebSignal>;
}>();
let preferredClientChannel: 'relay' | 'extension' | null = null;
let workerFastModeSupported: boolean | null = null;
let geoWarmupRunning = false;
let activePrefetchCount = 0;
const MAX_CONCURRENT_PREFETCH = 2;

function computeSignalValidUntil(now: number, expires?: number): number {
  const defaultUntil = now + WIKISPORT_SIGNAL_MAX_TTL_MS;
  if (typeof expires !== 'number' || !Number.isFinite(expires) || expires <= 0) {
    return defaultUntil;
  }
  const expiresMs = expires < 1e12 ? expires * 1000 : expires;
  const safeUntil = expiresMs - WIKISPORT_EXPIRY_MARGIN_MS;
  if (safeUntil <= now + 15_000) return now + 20_000;
  return Math.min(defaultUntil, safeUntil);
}

function loadSessionSignalCache(): Record<string, CachedWebSignalRecord> {
  try {
    const raw = sessionStorage.getItem(WIKISPORT_SIGNAL_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, CachedWebSignalRecord>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function persistSessionSignalCache(rawId: string, rec: CachedWebSignalRecord): void {
  try {
    const all = loadSessionSignalCache();
    const now = Date.now();
    for (const [k, v] of Object.entries(all)) {
      if (!v || v.validUntil <= now) delete all[k];
    }
    all[rawId] = rec;
    const entries = Object.entries(all).slice(-40);
    sessionStorage.setItem(WIKISPORT_SIGNAL_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore storage quota errors
  }
}

export function readCachedSportsWebSignal(rawId: string): ResolvedSportsWebSignal | null {
  const key = rawId.trim();
  if (!key) return null;
  const now = Date.now();
  const mem = signalMemCache.get(key);
  if (mem) {
    if (now < mem.validUntil && mem.urls.length > 0) {
      return {
        ok: true,
        browseUrl: mem.browseUrl,
        fallbackUrl: mem.fallbackUrl,
        urls: mem.urls,
        title: mem.title,
        expires: mem.expires,
        via: 'cache',
      };
    }
    signalMemCache.delete(key);
  }
  const persisted = loadSessionSignalCache()[key];
  if (persisted && now < persisted.validUntil && persisted.urls.length > 0) {
    signalMemCache.set(key, persisted);
    return {
      ok: true,
      browseUrl: persisted.browseUrl,
      fallbackUrl: persisted.fallbackUrl,
      urls: persisted.urls,
      title: persisted.title,
      expires: persisted.expires,
      via: 'cache',
    };
  }
  return null;
}

function writeCachedSportsWebSignal(rawId: string, res: ResolvedSportsWebSignal): void {
  const key = rawId.trim();
  if (!key || !res.ok || res.urls.length === 0) return;
  const now = Date.now();
  const rec: CachedWebSignalRecord = {
    browseUrl: res.browseUrl,
    fallbackUrl: res.fallbackUrl,
    urls: res.urls,
    title: res.title,
    expires: res.expires,
    via: res.via,
    cachedAt: now,
    validUntil: computeSignalValidUntil(now, res.expires),
  };
  signalMemCache.set(key, rec);
  persistSessionSignalCache(key, rec);
}

export function invalidateSportsWebSignalCache(rawId: string): void {
  const key = rawId.trim();
  if (!key) return;
  signalMemCache.delete(key);
  try {
    const all = loadSessionSignalCache();
    if (key in all) {
      delete all[key];
      sessionStorage.setItem(WIKISPORT_SIGNAL_CACHE_KEY, JSON.stringify(all));
    }
  } catch {
    // ignore
  }
  void sportsRequest('/api/sports/wikisport/cache', {
    method: 'POST',
    body: JSON.stringify({ rawId: key, invalidate: true }),
  }).catch(() => {});
}

function getFallbackCountryCode(): string {
  try {
    const raw = localStorage.getItem(WIKISPORT_CC_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { cc?: string; at?: number };
      if (parsed.cc && parsed.at && Date.now() - parsed.at < WIKISPORT_CC_TTL_MS) {
        return parsed.cc;
      }
    }
  } catch {
    // ignore
  }
  try {
    return (navigator.language.split('-').pop() || '').toUpperCase().slice(0, 8);
  } catch {
    return '';
  }
}

function warmWikisportGeoInBackground(
  liveUrl: string,
  relayUrl: string,
  canUseExtension: boolean,
): void {
  if (geoWarmupRunning) return;
  try {
    const raw = localStorage.getItem(WIKISPORT_CC_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { cc?: string; at?: number };
      if (parsed.cc && parsed.at && Date.now() - parsed.at < WIKISPORT_CC_TTL_MS) {
        return;
      }
    }
  } catch {
    // ignore
  }
  geoWarmupRunning = true;
  void (async () => {
    try {
      const search = new URL(liveUrl).search;
      const geo = await fetchWikisportHtmlClient(
        `https://wikisport.cc/tool/geo${search}`,
        relayUrl,
        canUseExtension,
        'https://wikisport.cc/',
      );
      if (geo.html) {
        const parsed = JSON.parse(geo.html) as { cc?: unknown };
        if (typeof parsed.cc === 'string' && parsed.cc.trim()) {
          localStorage.setItem(
            WIKISPORT_CC_KEY,
            JSON.stringify({ cc: parsed.cc.trim().toUpperCase().slice(0, 8), at: Date.now() }),
          );
        }
      }
    } catch {
      // ignore
    } finally {
      geoWarmupRunning = false;
    }
  })();
}

function decodeBase64Loose(input: string): string {
  const normalized = input.replace(/-/g, '+').replace(/_/g, '/').replace(/\s+/g, '');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  return atob(padded);
}

async function fetchViaRelayOnce(
  url: string,
  relayUrl: string,
  referer?: string,
  timeoutMs = 6_000,
): Promise<{ html?: string; via: 'relay'; error?: string }> {
  try {
    const u = new URL(relayUrl);
    u.searchParams.set('url', url);
    if (referer) u.searchParams.set('referer', referer);
    const res = await fetch(u.href, { signal: AbortSignal.timeout(timeoutMs) });
    const text = await res.text();
    if (res.ok && text && !/Attention Required! \| Cloudflare|Just a moment\.\.\./i.test(text)) {
      return { html: text, via: 'relay' };
    }
    return { via: 'relay', error: `中继 HTTP ${res.status}` };
  } catch (err) {
    return { via: 'relay', error: err instanceof Error ? err.message : '中继请求超时' };
  }
}

async function fetchViaExtensionOnce(
  url: string,
  referer?: string,
  timeoutMs = 6_000,
): Promise<{ html?: string; via: 'extension'; error?: string }> {
  const res = await fetchHtmlViaExtension(url, referer, timeoutMs);
  if (res.ok && res.text && !/Attention Required! \| Cloudflare|Just a moment\.\.\./i.test(res.text)) {
    return { html: res.text, via: 'extension' };
  }
  return { via: 'extension', error: res.error || '扩展拉取页面失败' };
}

async function fetchWikisportHtmlClient(
  url: string,
  relayUrl: string,
  canUseExtension: boolean,
  referer?: string,
): Promise<{ html?: string; via?: 'relay' | 'extension'; error?: string }> {
  const hasRelay = Boolean(relayUrl && /^https?:\/\//i.test(relayUrl));
  if (!hasRelay && !canUseExtension) {
    return { error: '未配置中继且未安装直连扩展，无法拉取 wikisport 页面' };
  }
  if (hasRelay && !canUseExtension) {
    const r = await fetchViaRelayOnce(url, relayUrl, referer);
    if (r.html) preferredClientChannel = 'relay';
    return r;
  }
  if (!hasRelay && canUseExtension) {
    const r = await fetchViaExtensionOnce(url, referer);
    if (r.html) preferredClientChannel = 'extension';
    return r;
  }

  // 双通道均可用时：优先走最近最快的通道；若 1.2s 内无响应则自动并发对冲备用通道，谁先返回谁赢
  const primary: 'relay' | 'extension' = preferredClientChannel || 'relay';
  const secondary: 'relay' | 'extension' = primary === 'relay' ? 'extension' : 'relay';
  const runChannel = (ch: 'relay' | 'extension') =>
    ch === 'relay'
      ? fetchViaRelayOnce(url, relayUrl, referer)
      : fetchViaExtensionOnce(url, referer);

  return new Promise(resolve => {
    let settled = false;
    let secondaryStarted = false;
    let primaryError: string | undefined;
    let remaining = 1;

    const finish = (res: { html?: string; via?: 'relay' | 'extension'; error?: string }) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(hedgeTimer);
      if (res.html && res.via) preferredClientChannel = res.via;
      resolve(res);
    };

    const startSecondary = () => {
      if (settled || secondaryStarted) return;
      secondaryStarted = true;
      remaining += 1;
      void runChannel(secondary).then(secRes => {
        remaining -= 1;
        if (secRes.html) {
          finish(secRes);
        } else if (remaining <= 0) {
          finish({ error: secRes.error || primaryError || '双通道拉取均失败' });
        }
      });
    };

    const hedgeTimer = window.setTimeout(startSecondary, 1_200);

    void runChannel(primary).then(priRes => {
      remaining -= 1;
      if (priRes.html) {
        finish(priRes);
        return;
      }
      primaryError = priRes.error;
      if (!secondaryStarted) {
        window.clearTimeout(hedgeTimer);
        startSecondary();
      } else if (remaining <= 0) {
        finish({ error: primaryError || '双通道拉取均失败' });
      }
    });
  });
}

function shareWikisportSignal(
  rawId: string,
  { urls, expires, browseUrl, title }: Pick<ResolvedSportsWebSignal, 'urls' | 'expires' | 'browseUrl' | 'title'>,
): void {
  void sportsRequest('/api/sports/wikisport/cache', {
    method: 'POST',
    body: JSON.stringify({ rawId, urls, expires, browseUrl, title }),
  }).catch(() => {});
}

async function resolveWikisportHlsPlayer(input: string): Promise<WikispotResolvedPlayResponse> {
  const url = parseWikisportHlsUrl(input);
  if (!url || !isExternalProbeUrl(url)) {
    return { ok: false, urls: [], error: '不支持的 wikisport 直播地址' };
  }

  // 上游在信号失效后仍会发放播放器地址，确认清单有效再写入缓存。
  try {
    const res = await fetch(url, {
      credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      signal: AbortSignal.timeout(6_000),
    });
    if (!res.ok) {
      void res.body?.cancel();
      return { ok: false, urls: [], error: `直播源暂不可用（HTTP ${res.status}），请切换信号` };
    }
    const header = new TextDecoder().decode(await readMediaBytes(res, 64)).trimStart();
    if (!/^#EXTM3U(?:\s|$)/.test(header)) {
      return { ok: false, urls: [], error: '直播源未返回有效的 HLS 清单，请切换信号' };
    }
    return { ok: true, urls: [url] };
  } catch {
    return { ok: false, urls: [], error: '无法读取直播清单，请重试或切换信号' };
  }
}

async function tryWorkerFastResolve(
  rawId: string,
  baseUrl: string,
  relayUrl: string,
): Promise<ResolvedSportsWebSignal | null> {
  if (!relayUrl || !/^https?:\/\//i.test(relayUrl) || workerFastModeSupported === false) {
    return null;
  }
  const cleanBase = (baseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const fallbackUrl = `${cleanBase}/zhibo.html?id=${encodeURIComponent(rawId)}`;
  try {
    const u = new URL(relayUrl);
    u.searchParams.set('mode', 'wikisport');
    u.searchParams.set('rawId', rawId);
    u.searchParams.set('base', cleanBase);
    const cc = getFallbackCountryCode();
    if (cc) u.searchParams.set('cc', cc);
    u.searchParams.set('sf', isMobileDevice() ? '0' : '1');

    const res = await fetch(u.href, { signal: AbortSignal.timeout(7_000) });
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.includes('application/json')) {
      workerFastModeSupported = false;
      return null;
    }
    const data = (await res.json()) as {
      ok?: boolean;
      browseUrl?: string;
      playUrl?: string;
      urls?: string[];
      expires?: number;
      title?: string;
      nonWikisport?: boolean;
      error?: string;
    };
    workerFastModeSupported = true;
    const playUrl = data.playUrl || data.browseUrl;
    if (data.ok && typeof playUrl === 'string' && WIKISPORT_HLS_SOURCE.test(playUrl)) {
      const resolved = await resolveWikisportHlsPlayer(playUrl);
      return {
        ...resolved,
        browseUrl: data.browseUrl || fallbackUrl,
        fallbackUrl,
        title: data.title,
        via: 'edge',
      };
    }
    if (data.ok && Array.isArray(data.urls) && data.urls.length > 0) {
      return {
        ok: true,
        browseUrl: data.browseUrl || fallbackUrl,
        fallbackUrl,
        urls: data.urls,
        title: data.title,
        expires: data.expires,
        via: 'edge',
      };
    }
    if (data.ok && data.nonWikisport && data.browseUrl) {
      return {
        ok: false,
        browseUrl: data.browseUrl,
        fallbackUrl,
        urls: [],
        via: 'edge',
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function isWikisportBrowseUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    return (
      (u.protocol === 'https:' || u.protocol === 'http:') &&
      (host === 'wikisport.cc' || host.endsWith('.wikisport.cc'))
    );
  } catch {
    return false;
  }
}

function parseWikisportBrowsePath(html: string): string | null {
  const re = /window\.location\s*=\s*atob\(\s*['"]([A-Za-z0-9+/=_-]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    try {
      const decoded = decodeBase64Loose(m[1]).trim();
      if (decoded.startsWith('/') || /^https?:\/\//i.test(decoded)) return decoded;
    } catch {
      // continue
    }
  }
  return null;
}

function parseWikisportLivePage(html: string): { apiUrl: string; token: string } | null {
  const apiMatch = /data-api\s*=\s*["']([^"']+)["']/i.exec(html);
  const tokenMatch = /data-token\s*=\s*["']([^"']+)["']/i.exec(html);
  if (!apiMatch || !tokenMatch) return null;
  try {
    let apiUrl = decodeBase64Loose(apiMatch[1].replace(/&amp;/g, '&')).trim();
    if (apiUrl.startsWith('//')) apiUrl = `https:${apiUrl}`;
    if (!/^https:\/\//i.test(apiUrl)) return null;
    const token = tokenMatch[1].trim();
    if (!token) return null;
    return { apiUrl, token };
  } catch {
    return null;
  }
}

function decodeWikisportPlayHtml(html: string): { url: string; type?: string } | null {
  const arrMatch = /const\s+data\s*=\s*(\[[\s\S]*?\]);/.exec(html);
  if (!arrMatch) return null;
  let data: unknown;
  try {
    data = JSON.parse(arrMatch[1]);
  } catch {
    return null;
  }
  if (!Array.isArray(data) || data.some(item => typeof item !== 'string')) return null;
  const digitMap: Record<string, string> = { l: 'a', s: 'b', k: 'c', v: 'd', z: 'e', o: 'f' };
  const hexParts = data
    .map(item => item.replace(/[lskvzo]/g, (ch: string) => digitMap[ch] || ch))
    .reverse()
    .map(item => item.replace(/^_0x/, ''));
  let decoded = '';
  for (const hex of hexParts) {
    if (hex.length % 2 !== 0) return null;
    for (let i = 0; i < hex.length; i += 2) {
      const code = Number.parseInt(hex.slice(i, i + 2), 16);
      if (!Number.isFinite(code)) return null;
      decoded += String.fromCharCode(code);
    }
  }
  try {
    const option = JSON.parse(decodeBase64Loose(decoded)) as { url?: unknown; type?: unknown };
    if (typeof option.url === 'string' && (/^https?:\/\//i.test(option.url) || WIKISPORT_HLS_SOURCE.test(option.url))) {
      return { url: option.url, type: typeof option.type === 'string' ? option.type : undefined };
    }
  } catch {
    // ignore
  }
  return null;
}

export function buildWikisportSources(urls: string[]): LiveStreamSource[] {
  return urls
    .filter(url => /^https?:\/\//i.test(url))
    .map((url, idx) => ({
      url,
      type: 'hls' as const,
      quality: 0,
      line: idx === 0 ? '主线' : `备线 ${idx}`,
    }));
}

/**
 * 在浏览器侧通过中继/直连扩展拉取 wikisport.cc 页面（该站对机房 IP 有 Cloudflare 拦截），
 * 服务端调用取流接口，浏览器验证 ah.html 中的直链，其他播放器交给服务端解析。
 */
export async function resolveWikisportInApp(
  browseUrl: string,
  options: { relayUrl: string; canUseExtension: boolean; rawId?: string },
): Promise<WikispotInAppStreamResult> {
  const { relayUrl, canUseExtension, rawId } = options;
  let via: 'relay' | 'extension' | undefined;

  const resolveDirect = async (input: string, title?: string) => {
    const resolved = await resolveWikisportHlsPlayer(input);
    if (resolved.ok && rawId) shareWikisportSignal(rawId, { ...resolved, browseUrl, title });
    return { ...resolved, title, via };
  };
  if (WIKISPORT_HLS_SOURCE.test(browseUrl)) return resolveDirect(browseUrl);

  const browse = await fetchWikisportHtmlClient(
    browseUrl,
    relayUrl,
    canUseExtension,
    'https://www.90zhibo.com/',
  );
  via = browse.via || via;
  if (!browse.html) {
    return { ok: false, urls: [], error: browse.error || '拉取 wikisport 入口页失败' };
  }

  const livePath = parseWikisportBrowsePath(browse.html);
  if (!livePath) return { ok: false, urls: [], error: '未能解析 wikisport 跳转地址' };
  const liveUrl = new URL(livePath, 'https://wikisport.cc').toString();

  const live = await fetchWikisportHtmlClient(
    liveUrl,
    relayUrl,
    canUseExtension,
    'https://wikisport.cc/live/browse',
  );
  via = live.via || via;
  if (!live.html) {
    return { ok: false, urls: [], error: live.error || '拉取 wikisport 播放页失败' };
  }

  const page = parseWikisportLivePage(live.html);
  if (!page) return { ok: false, urls: [], error: '未能解析 wikisport 页面令牌' };

  // 国家代码走 6h 本地缓存 + 后台异步预热，彻底消除阻塞关键路径的 /tool/geo 串行请求
  const cc = getFallbackCountryCode();
  warmWikisportGeoInBackground(liveUrl, relayUrl, canUseExtension);

  const streamsRes = await sportsRequest<WikispotStreamsResponse>('/api/sports/wikisport/streams', {
    method: 'POST',
    body: JSON.stringify({
      apiUrl: page.apiUrl,
      token: page.token,
      cc,
      sf: !isMobileDevice(),
    }),
  });
  if (!streamsRes.ok || streamsRes.streams.length === 0) {
    return {
      ok: false,
      urls: [],
      error: streamsRes.error || 'wikisport 未返回可用直播源',
      via,
    };
  }

  const playUrl = `https://wikisport.cc/play?token=${encodeURIComponent(streamsRes.streams[0].token)}`;
  const play = await fetchWikisportHtmlClient(playUrl, relayUrl, canUseExtension, liveUrl);
  via = play.via || via;
  if (!play.html) {
    return { ok: false, urls: [], error: play.error || '拉取 wikisport 播放器页面失败' };
  }

  const option = decodeWikisportPlayHtml(play.html);
  if (!option) return { ok: false, urls: [], error: '未能解析 wikisport 播放器地址' };

  if (WIKISPORT_HLS_SOURCE.test(option.url)) return resolveDirect(option.url, streamsRes.title);

  const resolved = await sportsRequest<WikispotResolvedPlayResponse>(
    '/api/sports/wikisport/resolve',
    {
      method: 'POST',
      body: JSON.stringify({
        playUrl: option.url,
        rawId,
        browseUrl,
        title: streamsRes.title,
      }),
    },
  );
  if (!resolved.ok || resolved.urls.length === 0) {
    return { ok: false, urls: [], error: resolved.error || '未能解析到 HLS 直播流', via };
  }

  return {
    ok: true,
    urls: resolved.urls,
    expires: resolved.expires,
    title: streamsRes.title,
    via,
  };
}

/**
 * 极速一体化体育外链信号解析：
 * 1) 同步并行预加载 HLS 引擎 chunk，不等解析完才下载播放器代码；
 * 2) 优先命中本地内存 / sessionStorage 缓存（0ms）；
 * 3) 自动合并并发中的预热 Promise（单飞去重）；
 * 4) 并行竞速「服务端全端共享流缓存（~20ms）」与「跳过无效服务端超时的客户端极速解析」；
 * 5) 支持新版 CF Worker 边缘单跳模式（1 次请求完成全部解析）并无感兼容旧版 Worker。
 */
export async function resolveSportsWebSignal(
  rawId: string,
  options: {
    baseUrl?: string;
    relayUrl?: string;
    canUseExtension: boolean;
    fallbackUrl?: string;
    forceRefresh?: boolean;
  },
): Promise<ResolvedSportsWebSignal> {
  const key = rawId.trim();
  const hint = readSportsRelayHint();
  const baseUrl = (options.baseUrl || hint?.baseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const relayUrl = options.relayUrl ?? hint?.relayUrl ?? '';
  const fallbackUrl = options.fallbackUrl || `${baseUrl}/zhibo.html?id=${encodeURIComponent(key)}`;

  // 立即并行预热 HLS 播放引擎，避免解析完流地址后再等 600KB JS chunk 加载
  void loadHls().catch(() => {});

  if (options.forceRefresh) {
    invalidateSportsWebSignalCache(key);
  } else {
    const cached = readCachedSportsWebSignal(key);
    if (cached) return cached;
    // 直达比赛页时，中继配置或扩展状态可能晚于比赛信息到达。
    const inflight = inflightSignalResolves.get(key);
    if (
      inflight?.baseUrl === baseUrl &&
      inflight.relayUrl === relayUrl &&
      inflight.canUseExtension === options.canUseExtension
    ) return inflight.task;
  }

  const runColdPipeline = async (): Promise<ResolvedSportsWebSignal> => {
    const canClientFetch = Boolean((relayUrl && /^https?:\/\//i.test(relayUrl)) || options.canUseExtension);

    // 1) 若部署了新版 CF Worker，边缘单跳 1 次请求完成 90zhibo -> wikisport -> m3u8 全部解析
    if (relayUrl && /^https?:\/\//i.test(relayUrl)) {
      const edgeRes = await tryWorkerFastResolve(key, baseUrl, relayUrl);
      if (edgeRes) {
        if (edgeRes.ok && edgeRes.urls.length > 0) {
          writeCachedSportsWebSignal(key, edgeRes);
          shareWikisportSignal(key, edgeRes);
        }
        return edgeRes;
      }
    }

    // 2) 解析 90zhibo -> wikisport browseUrl：已知服务端不可达（如国内 VPS 直连 403 / workers.dev 超时）时直接 0ms 跳过服务端
    const skipServer90 =
      canClientFetch &&
      (Boolean(hint?.serverUnreachable) || /\.workers\.dev$/i.test(relayUrl));

    let browseUrl = '';
    let via: 'relay' | 'extension' | 'direct' | undefined;
    let resolveErr: string | undefined;

    if (!skipServer90) {
      try {
        const serverRes = await sportsApi.resolveExternalLink(key);
        if (serverRes.ok && serverRes.url) {
          browseUrl = serverRes.url;
          via = serverRes.via;
        } else {
          resolveErr = serverRes.error;
        }
      } catch (err) {
        resolveErr = err instanceof Error ? err.message : '服务端解析失败';
      }
    }

    if (!browseUrl && canClientFetch) {
      const clientRes = await resolveZhibo90ClientFallback(
        key,
        baseUrl,
        relayUrl,
        options.canUseExtension,
      );
      if (clientRes.ok && clientRes.url) {
        browseUrl = clientRes.url;
        via = clientRes.via;
        resolveErr = undefined;
      } else {
        resolveErr = clientRes.error || resolveErr;
      }
    }

    if (!browseUrl) {
      return {
        ok: false,
        browseUrl: fallbackUrl,
        fallbackUrl,
        urls: [],
        via,
        error: resolveErr || '解析直播地址失败',
      };
    }

    if (!isWikisportBrowseUrl(browseUrl) && !WIKISPORT_HLS_SOURCE.test(browseUrl)) {
      return {
        ok: false,
        browseUrl,
        fallbackUrl,
        urls: [],
        via,
      };
    }

    // 3) 站内提取 wikisport HLS 流（服务端会自动写入共享缓存）
    const streamRes = await resolveWikisportInApp(browseUrl, {
      relayUrl,
      canUseExtension: options.canUseExtension,
      rawId: key,
    });
    const finalRes: ResolvedSportsWebSignal = {
      ok: streamRes.ok && streamRes.urls.length > 0,
      browseUrl,
      fallbackUrl,
      urls: streamRes.urls,
      title: streamRes.title,
      expires: streamRes.expires,
      via: streamRes.via || via,
      error: streamRes.error,
    };
    if (finalRes.ok) {
      writeCachedSportsWebSignal(key, finalRes);
    }
    return finalRes;
  };

  const task = (async (): Promise<ResolvedSportsWebSignal> => {
    if (!options.forceRefresh) {
      // 并行查服务端共享缓存（任意设备/用户已解析过即可 ~20ms 秒开），未命中则无缝继续冷解析
      const serverCachePromise = sportsRequest<{
        hit?: boolean;
        urls?: string[];
        expires?: number;
        browseUrl?: string;
        title?: string;
      }>(`/api/sports/wikisport/cached?id=${encodeURIComponent(key)}`)
        .then(res => {
          if (res.hit && Array.isArray(res.urls) && res.urls.length > 0) {
            const hitRes: ResolvedSportsWebSignal = {
              ok: true,
              browseUrl: res.browseUrl || fallbackUrl,
              fallbackUrl,
              urls: res.urls,
              title: res.title,
              expires: res.expires,
              via: 'cache',
            };
            writeCachedSportsWebSignal(key, hitRes);
            return hitRes;
          }
          return null;
        })
        .catch(() => null);

      const fastHit = await serverCachePromise;
      if (fastHit) return fastHit;
    }

    return runColdPipeline();
  })().finally(() => {
    if (inflightSignalResolves.get(key)?.task === task) {
      inflightSignalResolves.delete(key);
    }
  });

  inflightSignalResolves.set(key, { baseUrl, relayUrl, canUseExtension: options.canUseExtension, task });
  return task;
}

/** 静默后台预热指定外链信号（悬停比赛卡 / 大厅直播中热赛 / 切台预热相邻信号），限流防拥塞 */
export function prefetchSportsWebSignal(
  rawId: string,
  options: { baseUrl?: string; relayUrl?: string; canUseExtension: boolean },
): void {
  const key = rawId.trim();
  if (!key) return;
  if (readCachedSportsWebSignal(key) || inflightSignalResolves.has(key)) return;
  if (activePrefetchCount >= MAX_CONCURRENT_PREFETCH) return;
  const hint = readSportsRelayHint();
  const relayUrl = options.relayUrl ?? hint?.relayUrl ?? '';
  if (!relayUrl && !options.canUseExtension) return;

  activePrefetchCount += 1;
  void resolveSportsWebSignal(key, options)
    .catch(() => {})
    .finally(() => {
      activePrefetchCount = Math.max(0, activePrefetchCount - 1);
    });
}

export const CF_WORKER_RELAY_SNIPPET = `// 完整极速边缘版（支持 ?mode=wikisport 单跳 1 次请求解析 + 兼容 ?url= 中继）
// 源码位于 web/deploy/sports-relay-worker.js，可直接粘贴部署到 Cloudflare Worker
const UA='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const b64=s=>{const n=String(s||'').replace(/-/g,'+').replace(/_/g,'/').replace(/\\s+/g,'');return atob(n+'='.repeat((4-n.length%4)%4));};
const getText=async(u,r,o={})=>{const h=new Headers({'User-Agent':UA,Accept:'text/html,application/json,*/*;q=0.8','Accept-Language':'zh-CN,zh;q=0.9,en;q=0.8',...(o.headers||{})});if(r)h.set('Referer',r);const res=await fetch(u,{method:o.method||'GET',headers:h,body:o.body,redirect:'follow'});return{status:res.status,text:await res.text(),url:res.url||u};};
async function fastWiki(reqUrl,cfCc){
  const rawId=(reqUrl.searchParams.get('rawId')||'').trim(),base=(reqUrl.searchParams.get('base')||'https://www.90zhibo.com').replace(/\\/+$/,''),sf=reqUrl.searchParams.get('sf')==='0'?'0':'1',cc=(reqUrl.searchParams.get('cc')||cfCc||'').toUpperCase().slice(0,8);
  const z=await getText(base+'/zhibo.html?id='+encodeURIComponent(rawId),base+'/');
  let browseUrl='';for(const m of z.text.matchAll(/atob\\(\\s*['"]([A-Za-z0-9+/=_-]+)['"]\\s*\\)/g)){try{const d=b64(m[1]).trim();if(/^https?:\\/\\//i.test(d)){browseUrl=d;break;}}catch{}}
  if(!browseUrl)return{ok:false,error:'decode 90zhibo failed'};
  if(${WIKISPORT_HLS_SOURCE}.test(browseUrl))return{ok:true,browseUrl,playUrl:browseUrl};
  const host=new URL(browseUrl).hostname.toLowerCase();
  if(host!=='wikisport.cc'&&!host.endsWith('.wikisport.cc'))return{ok:true,browseUrl,urls:[],nonWikisport:true};
  const b=await getText(browseUrl,base+'/');
  let livePath='';for(const m of b.text.matchAll(/window\\.location\\s*=\\s*atob\\(\\s*['"]([A-Za-z0-9+/=_-]+)['"]\\s*\\)/g)){try{const d=b64(m[1]).trim();if(d.startsWith('/')||/^https?:\\/\\//i.test(d)){livePath=d;break;}}catch{}}
  if(!livePath)return{ok:false,browseUrl,error:'browse path failed'};
  const liveUrl=new URL(livePath,'https://wikisport.cc').toString(),lv=await getText(liveUrl,'https://wikisport.cc/live/browse');
  const am=/data-api\\s*=\\s*["']([^"']+)["']/i.exec(lv.text),tm=/data-token\\s*=\\s*["']([^"']+)["']/i.exec(lv.text);
  if(!am||!tm)return{ok:false,browseUrl,error:'live token failed'};
  let apiUrl=b64(am[1].replace(/&amp;/g,'&')).trim();if(apiUrl.startsWith('//'))apiUrl='https:'+apiUrl;
  const sr=await getText(apiUrl,'https://wikisport.cc/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded; charset=UTF-8',Origin:'https://wikisport.cc','X-Requested-With':'XMLHttpRequest'},body:new URLSearchParams({api:'stream',token:tm[1].trim(),cc,sf}).toString()});
  const sd=JSON.parse(sr.text),tok=sd?.streams?.find(x=>x?.token)?.token?.trim();
  if(!tok)return{ok:false,browseUrl,code:sd?.code,error:'no streams'};
  const pl=await getText('https://wikisport.cc/play?token='+encodeURIComponent(tok),liveUrl);
  const arr=/const\\s+data\\s*=\\s*(\\[[\\s\\S]*?\\]);/.exec(pl.text);if(!arr)return{ok:false,browseUrl,error:'play data failed'};
  const dm={l:'a',s:'b',k:'c',v:'d',z:'e',o:'f'};let hexStr='';for(const it of JSON.parse(arr[1]).map(x=>x.replace(/[lskvzo]/g,c=>dm[c]||c)).reverse().map(x=>x.replace(/^_0x/,''))){for(let i=0;i<it.length;i+=2)hexStr+=String.fromCharCode(parseInt(it.slice(i,i+2),16));}
  let cur=JSON.parse(b64(hexStr)).url,ref='https://wikisport.cc/';
  if(${WIKISPORT_HLS_SOURCE}.test(cur))return{ok:true,browseUrl,playUrl:cur,title:sd.title};
  for(let i=0;i<3;i++){const h=await getText(cur,ref);const cm=/const\\s+CONFIG\\s*=\\s*(\\{[\\s\\S]*?\\})\\s*;\\s*<\\/script>/i.exec(h.text);if(cm){const cfg=JSON.parse(cm[1]);if(cfg.urls?.length)return{ok:true,browseUrl,urls:cfg.urls.slice(0,4),expires:cfg.expires,title:sd.title};}const im=/<iframe[^>]+src\\s*=\\s*["']([^"']+)["']/i.exec(h.text);if(!im)break;ref=h.url;cur=new URL(im[1].replace(/&amp;/g,'&'),h.url).toString();}
  return{ok:false,browseUrl,error:'no m3u8'};
}
export default {
  async fetch(request, env) {
    const cors={'access-control-allow-origin':'*','access-control-allow-methods':'GET, OPTIONS','access-control-allow-headers':'X-Relay-Token, Content-Type'};
    if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
    if(request.method!=='GET')return new Response('Method Not Allowed',{status:405,headers:cors});
    const exp=String(env.RELAY_TOKEN||'').trim();if(exp&&request.headers.get('x-relay-token')!==exp)return new Response('Unauthorized',{status:401,headers:cors});
    const reqUrl=new URL(request.url);
    if(reqUrl.searchParams.get('mode')==='wikisport'){try{return new Response(JSON.stringify(await fastWiki(reqUrl,request.cf?.country||'')),{status:200,headers:{...cors,'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});}catch(e){return new Response(JSON.stringify({ok:false,error:String(e)}),{status:200,headers:{...cors,'content-type':'application/json; charset=utf-8'}});}}
    const targetRaw=reqUrl.searchParams.get('url');if(!targetRaw)return new Response('CineBox Sports Relay OK',{status:200,headers:cors});
    const target=new URL(targetRaw),allowed=String(env.ALLOWED_HOSTS||'90zhibo.com,wikisport.cc,wikisport.info,luvas.click').split(',').map(s=>s.trim().toLowerCase()).filter(Boolean),h=target.hostname.toLowerCase();
    if(!allowed.some(d=>h===d||h.endsWith('.'+d)))return new Response('Host not allowed',{status:403,headers:cors});
    const headers=new Headers({'User-Agent':UA,'Accept':'text/html,application/xhtml+xml,*/*;q=0.8','Accept-Language':'zh-CN,zh;q=0.9,en;q=0.8'});
    const ref=reqUrl.searchParams.get('referer');if(ref&&/^https?:\\/\\//i.test(ref))headers.set('Referer',ref);
    const up=await fetch(target.href,{headers,redirect:'follow'});
    return new Response(await up.text(),{status:up.status,headers:{...cors,'content-type':up.headers.get('content-type')||'text/html; charset=utf-8'}});
  },
};`;
