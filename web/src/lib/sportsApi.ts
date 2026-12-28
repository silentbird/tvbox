import { accountFetch } from './accountSession';
import { fetchHtmlViaExtension } from './directPlayExtension';
import type { LiveRoomCard } from './liveTypes';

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
  relayUrl: string;
  relayToken: string;
  enableZhibo90: boolean;
  enable365Scores: boolean;
}

export interface SportsExternalSignal {
  id: string;
  provider: '90zhibo';
  label: string;
  rawId: string;
  fallbackUrl: string;
  resolvedUrl?: string;
}

export interface SportsIptvMatch {
  channelId: string;
  name: string;
  group: string;
  logo?: string;
  program?: string;
  confidence: number;
  lineCount: number;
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
  source: '365scores';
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
  status: 'live' | 'upcoming' | 'ended';
  stage?: string;
  score?: SportsScoreDetail;
  externalSignals: SportsExternalSignal[];
  iptvSignals: SportsIptvMatch[];
  sources: Array<'90zhibo' | '365scores'>;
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
    relayUrl: string;
    hasRelay: boolean;
    enableZhibo90: boolean;
    enable365Scores: boolean;
  };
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

  resolveExternalLink: (rawId: string) => {
    const qs = new URLSearchParams({ provider: '90zhibo', id: rawId });
    return sportsRequest<SportsResolveLinkResult>(`/api/sports/resolve-link?${qs.toString()}`);
  },

  getGoUrl: (rawId: string) =>
    `/api/sports/go?provider=90zhibo&id=${encodeURIComponent(rawId)}`,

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

// ==================== Session Cache for Instant Watch Room Open ====================
const MATCH_CACHE_KEY = 'cinebox:sports:match-cache:v1';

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
      iptvSignals: [],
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
      const res = await fetch(u.href, { signal: AbortSignal.timeout(9_000) });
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

export const CF_WORKER_RELAY_SNIPPET = `export default {
  async fetch(request, env) {
    const cors = {
      'access-control-allow-origin': '*',
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'X-Relay-Token, Content-Type',
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (request.method !== 'GET') return new Response('Method Not Allowed', { status: 405, headers: cors });
    const expected = String(env.RELAY_TOKEN || '').trim();
    if (expected && request.headers.get('x-relay-token') !== expected) {
      return new Response('Unauthorized', { status: 401, headers: cors });
    }
    const reqUrl = new URL(request.url);
    const targetRaw = reqUrl.searchParams.get('url');
    if (!targetRaw) return new Response('CineBox Sports Relay OK', { status: 200, headers: cors });
    const target = new URL(targetRaw);
    const allowed = String(env.ALLOWED_HOSTS || '90zhibo.com,wikisport.cc')
      .split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const h = target.hostname.toLowerCase();
    if (!allowed.some(d => h === d || h.endsWith('.' + d))) {
      return new Response('Host not allowed', { status: 403, headers: cors });
    }
    const headers = new Headers({
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
    });
    const ref = reqUrl.searchParams.get('referer');
    if (ref && /^https?:\\/\\//i.test(ref)) headers.set('Referer', ref);
    const up = await fetch(target.href, { headers, redirect: 'follow' });
    return new Response(await up.text(), {
      status: up.status,
      headers: { ...cors, 'content-type': up.headers.get('content-type') || 'text/html; charset=utf-8' },
    });
  },
};`;
