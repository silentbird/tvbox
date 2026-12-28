import crypto from 'node:crypto';
import { SPORT_KEYWORDS } from './aliases.js';
import type { SportCategory, SportsConfig, SportsExternalSignal, SportsMatch } from './types.js';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const ZHIBO90_PATHS: Record<SportCategory, string> = {
  all: '/',
  tennis: '/live/wangqiu/',
  football: '/live/zuqiu/',
  basketball: '/live/basketball/',
  table_tennis: '/live/pingpangqiu/',
  badminton: '/live/yumaoqiu/',
  f1: '/live/f1/',
  snooker: '/live/sinuoke/',
  other: '/',
};

interface ScheduleCacheEntry {
  at: number;
  matches: SportsMatch[];
  via: 'relay' | 'direct';
}

interface ResolveCacheEntry {
  at: number;
  url: string;
}

const scheduleCache = new Map<string, ScheduleCacheEntry>();
const scheduleInflight = new Map<
  string,
  Promise<{ matches: SportsMatch[]; via: 'relay' | 'direct'; blocked: boolean; error?: string }>
>();
const resolveCache = new Map<string, ResolveCacheEntry>();

// 熔断器：若服务端当前出口（如国内 VPS 直连 90zhibo 403 或 *.workers.dev 超时）不可达，
// 5 分钟内直接 0ms 短路返回，不再每次切换分类傻等超时，同时让前端秒级接管本地兜底。
interface CircuitState {
  until: number;
  blocked: boolean;
  via: 'relay' | 'direct';
  error: string;
}
const circuitBreaker = new Map<string, CircuitState>();
const CIRCUIT_TTL_MS = 5 * 60_000;
const SCHEDULE_FRESH_TTL_MS = 90_000;
const SCHEDULE_STALE_TTL_MS = 15 * 60_000;

export function resetZhibo90CircuitBreaker(): void {
  circuitBreaker.clear();
}

function circuitKeyFor(config: SportsConfig): string {
  return `${(config.relayUrl || '').trim()}|${(config.zhibo90BaseUrl || '').trim()}`;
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

function getShanghaiTodayIso(): { iso: string; label: string } {
  const parts = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'long',
  }).formatToParts(new Date());
  const get = (t: string) => parts.find(p => p.type === t)?.value || '';
  const y = get('year');
  const m = get('month');
  const d = get('day');
  return {
    iso: `${y}-${m}-${d}`,
    label: `${y}年${Number(m)}月${Number(d)}日 ${get('weekday')}`,
  };
}

function inferSportCategory(
  text: string,
  hint: SportCategory,
): Exclude<SportCategory, 'all'> {
  if (hint !== 'all' && hint !== 'other') return hint;
  const lower = text.toLowerCase();
  const order: Array<Exclude<SportCategory, 'all'>> = [
    'tennis',
    'table_tennis',
    'badminton',
    'f1',
    'snooker',
    'basketball',
    'football',
  ];
  for (const sp of order) {
    if (SPORT_KEYWORDS[sp].some(kw => lower.includes(kw))) {
      return sp;
    }
  }
  return 'other';
}

function parseStartTimestamp(dateIso: string, hhmm: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateIso);
  const tm = /^(\d{1,2}):(\d{2})$/.exec(hhmm);
  if (!m || !tm) return Date.now();
  const iso = `${m[1]}-${m[2]}-${m[3]}T${tm[1].padStart(2, '0')}:${tm[2]}:00+08:00`;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : Date.now();
}

function inferStatusByTime(startTs: number, sport: Exclude<SportCategory, 'all'>): 'live' | 'upcoming' | 'ended' {
  const now = Date.now();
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

function stableMatchId(sport: string, date: string, time: string, title: string): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${sport}|${date}|${time}|${title}`)
    .digest('hex')
    .slice(0, 12);
  return `z90_${sport}_${hash}`;
}

export function parseZhibo90ScheduleHtml(
  html: string,
  sportHint: SportCategory,
  baseUrl: string,
): SportsMatch[] {
  const cleanBase = baseUrl.replace(/\/+$/, '');
  const today = getShanghaiTodayIso();
  const matches: SportsMatch[] = [];
  const seen = new Set<string>();

  // 按顺序扫描日期标题（如 2026年12月28日 星期一 90直播表）和比赛 <li>
  const tokenRegex =
    /<h[234][^>]*>([\s\S]*?)<\/h[234]>|<li[^>]*>\s*<div[^>]*class=['"][^'"]*tit[^'"]*['"][^>]*>([\s\S]*?)<\/div>\s*<div[^>]*class=['"][^'"]*con[^'"]*['"][^>]*>([\s\S]*?)<\/div>\s*<\/li>/gi;

  let currentDateIso = today.iso;
  let currentDateLabel = today.label;
  let currentHeadingLeague = '';

  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(html)) !== null) {
    if (match[1] !== undefined) {
      const heading = stripTags(match[1]);
      const dm = /(\d{4})年(\d{1,2})月(\d{1,2})日(?:\s*(星期[一二三四五六日天]))?/.exec(heading);
      if (dm) {
        const y = dm[1];
        const mo = dm[2].padStart(2, '0');
        const da = dm[3].padStart(2, '0');
        currentDateIso = `${y}-${mo}-${da}`;
        currentDateLabel = `${y}年${Number(mo)}月${Number(da)}日${dm[4] ? ` ${dm[4]}` : ''}`;
        currentHeadingLeague = '';
      } else if (heading && !/正在进行|赛历|积分/.test(heading)) {
        const cleaned = heading.replace(/直播表$/g, '').trim();
        if (cleaned.length >= 2 && cleaned.length <= 24) {
          currentHeadingLeague = cleaned;
        }
      }
      continue;
    }

    const titHtml = match[2] || '';
    const conHtml = match[3] || '';

    const timeMatch = /<i[^>]*>(\d{1,2}:\d{2})<\/i>/i.exec(titHtml);
    const time = timeMatch ? timeMatch[1].padStart(5, '0') : '00:00';

    const strongMatch = /<strong[^>]*>([\s\S]*?)<\/strong>/i.exec(titHtml);
    const leagueRaw = strongMatch ? stripTags(strongMatch[1]) : '';

    // 提取比赛标题（去掉时间和 strong 标签）
    const titleHtml = titHtml
      .replace(/<i[^>]*>[\s\S]*?<\/i>/gi, ' ')
      .replace(/<strong[^>]*>[\s\S]*?<\/strong>/gi, ' ');
    const title = stripTags(titleHtml);
    if (!title) continue;

    // 提取所有信号链接
    const externalSignals: SportsExternalSignal[] = [];
    const linkRegex = /<a[^>]+href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/gi;
    let lm: RegExpExecArray | null;
    while ((lm = linkRegex.exec(conHtml)) !== null) {
      const href = decodeHtmlEntities(lm[1]).trim();
      const label = stripTags(lm[2]) || '高清直播';
      if (!href || href.startsWith('javascript:')) continue;
      const idMatch = /[?&]id=([^&#]+)/.exec(href);
      if (!idMatch) continue;
      const rawId = decodeURIComponent(idMatch[1]);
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

    const sport = inferSportCategory(`${leagueRaw} ${title} ${externalSignals[0].label}`, sportHint);
    const vsParts = title.split(/\s+vs\.?\s+|\s+VS\.?\s+/);
    const home = (vsParts[0] || title).trim();
    const away = (vsParts[1] || '').trim();
    const startTs = parseStartTimestamp(currentDateIso, time);
    const status = inferStatusByTime(startTs, sport);
    const id = stableMatchId(sport, currentDateIso, time, title);
    if (seen.has(id)) continue;
    seen.add(id);

    const genericLeague = !leagueRaw || /^(网球|足球|篮球|乒乓球|羽毛球|斯诺克|F1)$/i.test(leagueRaw);
    const finalLeague = genericLeague && currentHeadingLeague ? currentHeadingLeague : leagueRaw || (sport === 'tennis' ? '网球' : '体育赛事');

    matches.push({
      id,
      sport,
      date: currentDateIso,
      dateLabel: currentDateLabel,
      time,
      startTs,
      league: finalLeague,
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

export function parseZhibo90RedirectHtml(html: string): string | null {
  const regex = /atob\(\s*['"]([A-Za-z0-9+/=_-]+)['"]\s*\)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(html)) !== null) {
    try {
      const decoded = Buffer.from(m[1], 'base64').toString('utf8').trim();
      if (/^https?:\/\//i.test(decoded)) {
        const u = new URL(decoded);
        if (u.protocol === 'https:' || u.protocol === 'http:') {
          return u.href;
        }
      }
    } catch {
      // continue
    }
  }
  return null;
}

async function fetchHtmlViaRelayOrDirect(
  targetUrl: string,
  config: SportsConfig,
  referer?: string,
): Promise<{ html: string; via: 'relay' | 'direct'; blocked: boolean; status: number }> {
  const relayBase = (config.relayUrl || '').trim();
  const headers: Record<string, string> = {
    'user-agent': BROWSER_UA,
    accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
  };
  if (referer) headers.referer = referer;

  if (relayBase && /^https?:\/\//i.test(relayBase)) {
    const relayUrl = new URL(relayBase);
    relayUrl.searchParams.set('url', targetUrl);
    if (referer) relayUrl.searchParams.set('referer', referer);
    const relayHeaders: Record<string, string> = {
      accept: 'text/html,application/json,*/*',
    };
    if (config.relayToken) {
      relayHeaders['x-relay-token'] = config.relayToken;
    }
    try {
      const res = await fetch(relayUrl.href, {
        headers: relayHeaders,
        signal: AbortSignal.timeout(3_500),
      });
      const text = await res.text();
      const blocked =
        res.status === 403 ||
        res.status === 503 ||
        /Attention Required! \| Cloudflare|Just a moment\.\.\./i.test(text);
      return { html: text, via: 'relay', blocked, status: res.status };
    } catch (err) {
      const isWorkersDev = /\.workers\.dev$/i.test(relayUrl.hostname);
      const hint = isWorkersDev
        ? '中继连接超时（*.workers.dev 默认域名在国内机房常被阻断，请在 Cloudflare 给该 Worker 绑定自定义子域名如 sports-relay.flyo.fun，或给 Worker 加 CORS 头部/更新直连扩展 v1.0.3）'
        : `中继请求失败：${err instanceof Error ? err.message : String(err)}`;
      throw new Error(hint);
    }
  }

  const res = await fetch(targetUrl, {
    headers,
    signal: AbortSignal.timeout(3_500),
  });
  const text = await res.text();
  const blocked =
    res.status === 403 ||
    res.status === 503 ||
    /Attention Required! \| Cloudflare|Just a moment\.\.\./i.test(text);
  return { html: text, via: 'direct', blocked, status: res.status };
}

export async function getZhibo90Schedule(
  sport: SportCategory,
  config: SportsConfig,
  forceRefresh = false,
): Promise<{
  matches: SportsMatch[];
  via: 'relay' | 'direct';
  blocked: boolean;
  error?: string;
}> {
  const cacheKey = `${config.zhibo90BaseUrl}|${config.relayUrl}|${sport}`;
  const cached = scheduleCache.get(cacheKey);
  const age = cached ? Date.now() - cached.at : Infinity;
  if (!forceRefresh && cached && age < SCHEDULE_FRESH_TTL_MS) {
    return { matches: cached.matches, via: cached.via, blocked: false };
  }

  // 熔断命中：0ms 直接返回已有旧缓存或失败状态，不再等待超时
  const cKey = circuitKeyFor(config);
  const tripped = circuitBreaker.get(cKey);
  if (!forceRefresh && tripped && Date.now() < tripped.until) {
    if (cached && age < SCHEDULE_STALE_TTL_MS) {
      return { matches: cached.matches, via: cached.via, blocked: false };
    }
    return {
      matches: [],
      via: tripped.via,
      blocked: tripped.blocked,
      error: tripped.error,
    };
  }

  // SWR：旧缓存仍在 15 分钟内，立即秒返旧数据，同时后台静默刷新
  if (!forceRefresh && cached && age < SCHEDULE_STALE_TTL_MS) {
    if (!scheduleInflight.has(cacheKey)) {
      void getZhibo90Schedule(sport, config, true).catch(() => {});
    }
    return { matches: cached.matches, via: cached.via, blocked: false };
  }

  const running = scheduleInflight.get(cacheKey);
  if (running) return running;

  const task = (async () => {
    const cleanBase = (config.zhibo90BaseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
    const path = ZHIBO90_PATHS[sport] || '/';
    const targetUrl = `${cleanBase}${path}`;

    try {
      const { html, via, blocked, status } = await fetchHtmlViaRelayOrDirect(targetUrl, config);
      if (blocked || status >= 400) {
        const error = blocked
          ? `服务端拉取 90zhibo 被 Cloudflare 拦截 (${status})，请配置 CF Worker 中继或使用直连扩展兜底`
          : `上游 HTTP ${status}`;
        circuitBreaker.set(cKey, {
          until: Date.now() + CIRCUIT_TTL_MS,
          blocked,
          via,
          error,
        });
        if (cached) {
          return { matches: cached.matches, via, blocked, error };
        }
        return { matches: [], via, blocked, error };
      }

      circuitBreaker.delete(cKey);
      const matches = parseZhibo90ScheduleHtml(html, sport, cleanBase);
      scheduleCache.set(cacheKey, { at: Date.now(), matches, via });
      return { matches, via, blocked: false };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const via = config.relayUrl ? ('relay' as const) : ('direct' as const);
      circuitBreaker.set(cKey, {
        until: Date.now() + CIRCUIT_TTL_MS,
        blocked: false,
        via,
        error: msg,
      });
      if (cached) {
        return { matches: cached.matches, via: cached.via, blocked: false, error: msg };
      }
      return { matches: [], via, blocked: false, error: msg };
    }
  })().finally(() => {
    scheduleInflight.delete(cacheKey);
  });

  scheduleInflight.set(cacheKey, task);
  return task;
}

export function seedZhibo90ScheduleFromClientHtml(
  sport: SportCategory,
  html: string,
  config: SportsConfig,
  writeSharedCache = true,
): SportsMatch[] {
  const cleanBase = (config.zhibo90BaseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const matches = parseZhibo90ScheduleHtml(html, sport, cleanBase);
  if (writeSharedCache && matches.length > 0) {
    const cacheKey = `${config.zhibo90BaseUrl}|${config.relayUrl}|${sport}`;
    scheduleCache.set(cacheKey, { at: Date.now(), matches, via: 'relay' });
  }
  return matches;
}

export async function resolveZhibo90Signal(
  rawId: string,
  config: SportsConfig,
): Promise<{
  ok: boolean;
  url: string;
  fallbackUrl: string;
  blocked: boolean;
  via: 'relay' | 'direct';
  error?: string;
}> {
  const cleanBase = (config.zhibo90BaseUrl || 'https://www.90zhibo.com').replace(/\/+$/, '');
  const fallbackUrl = `${cleanBase}/zhibo.html?id=${encodeURIComponent(rawId)}`;
  const cacheKey = `${cleanBase}|${rawId}`;
  const cached = resolveCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 120_000) {
    return {
      ok: true,
      url: cached.url,
      fallbackUrl,
      blocked: false,
      via: config.relayUrl ? 'relay' : 'direct',
    };
  }

  // 熔断命中：0ms 短路返回，避免每次进直播间或切信号都傻等 3.5s 超时
  const cKey = circuitKeyFor(config);
  const tripped = circuitBreaker.get(cKey);
  if (tripped && Date.now() < tripped.until) {
    return {
      ok: false,
      url: fallbackUrl,
      fallbackUrl,
      blocked: tripped.blocked,
      via: tripped.via,
      error: tripped.error,
    };
  }

  try {
    const { html, via, blocked, status } = await fetchHtmlViaRelayOrDirect(
      fallbackUrl,
      config,
      `${cleanBase}/`,
    );
    if (blocked || status >= 400) {
      const error = blocked ? `服务端解析被 Cloudflare 拦截 (${status})` : `上游 HTTP ${status}`;
      if (blocked) {
        circuitBreaker.set(cKey, {
          until: Date.now() + CIRCUIT_TTL_MS,
          blocked: true,
          via,
          error,
        });
      }
      return {
        ok: false,
        url: fallbackUrl,
        fallbackUrl,
        blocked,
        via,
        error,
      };
    }
    const decoded = parseZhibo90RedirectHtml(html);
    if (!decoded) {
      return {
        ok: false,
        url: fallbackUrl,
        fallbackUrl,
        blocked: false,
        via,
        error: '未在中转页中找到跳转地址，已回退到原中转页',
      };
    }
    circuitBreaker.delete(cKey);
    resolveCache.set(cacheKey, { at: Date.now(), url: decoded });
    return { ok: true, url: decoded, fallbackUrl, blocked: false, via };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    const via = config.relayUrl ? ('relay' as const) : ('direct' as const);
    circuitBreaker.set(cKey, {
      until: Date.now() + CIRCUIT_TTL_MS,
      blocked: false,
      via,
      error,
    });
    return {
      ok: false,
      url: fallbackUrl,
      fallbackUrl,
      blocked: false,
      via,
      error,
    };
  }
}
