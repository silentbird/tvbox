import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { configService } from '../config.js';
import { store } from '../store.js';
import {
  decodeTvboxConfig,
  fetchBufferWithIpv4Fallback,
  fetchTvboxResource,
  OKHTTP_UA,
  parseTvboxLivesList,
  parseTvboxUrl,
  tryParseLooseJson,
} from '../tvboxDecode.js';
import {
  epgService,
  getCanonicalCctvDisplayName,
  normalizeIptvChannelKey,
} from './epg.js';
import { IPTV_PRESETS } from './iptvPresets.js';
import type {
  DiscoveredTvboxLive,
  EpgProgram,
  IptvChannel,
  IptvChannelLine,
  IptvGroupSummary,
  IptvPresetItem,
  IptvSettings,
  IptvSourceConfig,
} from './iptvTypes.js';
import type { LiveResolvedRoom, LiveRoomStatus, LiveStreamSource } from './types.js';

export { IPTV_PRESETS, buildDefaultIptvSettings } from './iptvPresets.js';

interface RawParsedEntry {
  name: string;
  url: string;
  group: string;
  tvgId?: string;
  tvgName?: string;
  logo?: string;
  headers?: Record<string, string>;
  lineLabel?: string;
}

const GROUP_PRIORITY: string[] = [
  '央视',
  '卫视',
  '体育',
  '影视',
  '港澳台',
  '新闻',
  '少儿',
  '纪录片',
  '音乐',
  '地方',
  '国际',
  '其他',
];

function isNoiseNoticeEntry(group: string, channelName: string): boolean {
  const g = group.trim();
  const n = channelName.trim();
  if (/更新时间|更新日期|免责声明|公众号|防失联|通知公告|支持作者|打赏|赞助/.test(g)) return true;
  if (
    /^(更新时间|更新日期|支持作者|打赏作者|赞助支持|免责声明|接口说明|使用说明|202\d[-/.年]\d{1,2}[-/.月]\d{1,2}|.*关注公众号|.*免费分享|.*请勿倒卖)/.test(
      n,
    )
  ) {
    return true;
  }
  return false;
}

function normalizeGroupName(rawGroup: string, channelName: string): string {
  const g = rawGroup
    .replace(/^[\p{Extended_Pictographic}\p{Symbol}\p{Punctuation}\uFE0F\u200D\s•·]+/gu, '')
    .replace(/[\uFE0F\u200D]+/gu, '')
    .trim();
  const gl = g.toLowerCase();

  // Channel-name overrides for well-known Chinese categories
  if (/^cctv[\s-]*(5|16)\b/i.test(channelName) || /体育|劲爆体育|五星体育|广东体育|高尔夫|网球|tennis|espn|fox\s*sports|bein\s*sports|dazn/i.test(channelName)) {
    return '体育';
  }
  if (/^cctv[\s-]*(1[0-7]|[1-9]|4k|8k)\b/i.test(channelName) || /^cgtn/i.test(channelName)) {
    return '央视';
  }
  if (/卫视/.test(channelName) && !/凤凰|澳亚|星空|莲花/.test(channelName)) {
    return '卫视';
  }

  if (/央视|cctv|中央/.test(gl)) return '央视';
  if (/卫视/.test(gl)) return '卫视';
  if (/体育|sport|足球|篮球|网球|乒乓|电竞|赛事/.test(gl)) return '体育';
  if (/影视|电影|剧场|movie|cinema|series|轮播|经典|数字/.test(gl)) return '影视';
  if (/港澳台|港[·\s]*澳|香港|台湾|澳门|港台|hk|tw|粤语/.test(gl)) return '港澳台';
  if (/新闻|news|资讯|财经|business/.test(gl)) return '新闻';
  if (/少儿|动漫|动画|卡通|儿童|kids|animation/.test(gl)) return '少儿';
  if (/纪录|纪实|探索|科学|教育|科教|documentary|education|science/.test(gl)) return '纪录片';
  if (/音乐|music|戏曲|综艺|娱乐|entertainment|comedy/.test(gl)) return '音乐';
  if (/游戏|解说/.test(gl)) return '游戏';
  if (/地方|省市|省台|城市|北京|上海|广东|浙江|江苏|湖南|四川|湖北|山东|河南|河北|福建|安徽|陕西|山西|辽宁|吉林|黑龙江|云南|贵州|广西|海南|新疆|西藏|内蒙古|宁夏|青海|甘肃|重庆|天津|江西/.test(gl)) {
    return '地方';
  }
  if (/国际|海外|欧美|日韩|general|classic|culture|lifestyle|travel|religious|shop|weather|auto|cooking|outdoor|relax|legislative|public|family/.test(gl)) {
    return '国际';
  }

  if (!g || /未分组|default|undefined|other|misc/i.test(gl)) {
    if (/^[a-z0-9\s\-+&.'()]+$/i.test(channelName)) return '国际';
    return '其他';
  }
  return g.slice(0, 16);
}

function cleanDisplayChannelName(raw: string, normalizedKey: string): string {
  const cctv = getCanonicalCctvDisplayName(normalizedKey);
  if (cctv) return cctv;
  const cetvMatch = normalizedKey.match(/^cetv([1-4])$/);
  if (cetvMatch) return `CETV-${cetvMatch[1]}`;
  let name = raw
    .replace(/\s*[\[(（][^\])）]*(?:1080p|720p|576p|480p|geo-blocked|not 24\/7|ipv[46]|hd|sd)[^\])）]*[\])）]/gi, '')
    .replace(/^CCTV[\s-]*(?=(?:第一剧场|风云剧场|风云足球|风云音乐|怀旧剧场|兵器科技|世界地理|文化精品|女性时尚|电视指南|高尔夫网球|央视台球)$)/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!name) name = raw.trim();
  return name.slice(0, 64);
}

function extractLineQualityTag(rawName: string, rawLabel?: string): string | undefined {
  if (rawLabel?.trim()) return rawLabel.trim().slice(0, 24);
  const m = rawName.match(/\b(4K|8K|2160p|1080p|720p|576p|480p|FHD|UHD|HD)\b/i);
  return m ? m[1].toUpperCase() : undefined;
}

function parseStreamUrlAndHeaders(
  rawUrl: string,
  baseHeaders?: Record<string, string>,
): { url: string; headers?: Record<string, string>; label?: string } | null {
  let text = rawUrl.trim();
  if (!text) return null;

  let label: string | undefined;
  // Handle TVBox `$label` suffix (only if not part of query)
  const dollarIdx = text.indexOf('$');
  if (dollarIdx > 8) {
    label = text.slice(dollarIdx + 1).trim() || undefined;
    text = text.slice(0, dollarIdx).trim();
  }

  const headers: Record<string, string> = { ...(baseHeaders ?? {}) };

  // Handle Kodi / TVBox inline `|User-Agent=...&Referer=...` headers
  const pipeIdx = text.indexOf('|');
  if (pipeIdx > 8) {
    const headerPart = text.slice(pipeIdx + 1).trim();
    text = text.slice(0, pipeIdx).trim();
    for (const pair of headerPart.split('&')) {
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      const k = decodeURIComponent(pair.slice(0, eq).trim());
      const v = decodeURIComponent(pair.slice(eq + 1).trim());
      if (k && v) headers[k] = v;
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  return {
    url: parsed.href,
    headers: Object.keys(headers).length > 0 ? headers : undefined,
    label,
  };
}

function isIpv6Url(urlStr: string): boolean {
  try {
    const u = new URL(urlStr);
    return u.hostname.includes(':');
  } catch {
    return /https?:\/\/\[/.test(urlStr);
  }
}

function inferStreamFormat(urlStr: string): 'hls' | 'flv' {
  try {
    const pathname = new URL(urlStr).pathname.toLowerCase();
    if (pathname.endsWith('.flv')) return 'flv';
  } catch {
    // ignore
  }
  return 'hls';
}

function parseExtInfAttributes(attrStr: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s,]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').trim();
  }
  return attrs;
}

export function parsePlaylistContent(
  text: string,
  defaultHeaders?: Record<string, string>,
): { entries: RawParsedEntry[]; discoveredEpgUrls: string[] } {
  const cleanText = text.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/);
  const entries: RawParsedEntry[] = [];
  const discoveredEpgUrls: string[] = [];

  const isM3u = lines.some(l => l.trim().startsWith('#EXTM3U') || l.trim().startsWith('#EXTINF'));

  if (isM3u) {
    let pendingMeta: {
      name: string;
      group: string;
      tvgId?: string;
      tvgName?: string;
      logo?: string;
      headers: Record<string, string>;
    } | null = null;

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;

      if (line.startsWith('#EXTM3U')) {
        const attrs = parseExtInfAttributes(line.slice(7));
        const tvgUrlRaw = attrs['x-tvg-url'] || attrs['url-tvg'] || '';
        if (tvgUrlRaw) {
          for (const part of tvgUrlRaw.split(',')) {
            const u = part.trim();
            if (/^https?:\/\//i.test(u)) discoveredEpgUrls.push(u);
          }
        }
        continue;
      }

      if (line.startsWith('#EXTINF')) {
        // Split attribute header and display name on the last comma outside quotes
        let inQuote = false;
        let commaIdx = -1;
        for (let i = 0; i < line.length; i++) {
          const ch = line[i];
          if (ch === '"') inQuote = !inQuote;
          else if (ch === ',' && !inQuote) commaIdx = i;
        }
        const metaPart = commaIdx >= 0 ? line.slice(0, commaIdx) : line;
        const namePart = commaIdx >= 0 ? line.slice(commaIdx + 1).trim() : '';
        const attrs = parseExtInfAttributes(metaPart);
        const headers: Record<string, string> = { ...(defaultHeaders ?? {}) };
        if (attrs['http-user-agent']) headers['User-Agent'] = attrs['http-user-agent'];
        if (attrs['http-referrer'] || attrs['http-referer']) {
          headers.Referer = attrs['http-referrer'] || attrs['http-referer'];
        }
        pendingMeta = {
          name: namePart || attrs['tvg-name'] || attrs['tvg-id'] || '',
          group: attrs['group-title'] || '',
          tvgId: attrs['tvg-id'] || undefined,
          tvgName: attrs['tvg-name'] || undefined,
          logo: attrs['tvg-logo'] || undefined,
          headers,
        };
        continue;
      }

      if (line.startsWith('#EXTVLCOPT:')) {
        if (pendingMeta) {
          const opt = line.slice('#EXTVLCOPT:'.length).trim();
          const eq = opt.indexOf('=');
          if (eq > 0) {
            const k = opt.slice(0, eq).trim().toLowerCase();
            const v = opt.slice(eq + 1).trim();
            if (k === 'http-user-agent' && v) pendingMeta.headers['User-Agent'] = v;
            else if ((k === 'http-referrer' || k === 'http-referer') && v) pendingMeta.headers.Referer = v;
          }
        }
        continue;
      }

      if (line.startsWith('#')) {
        continue;
      }

      if (pendingMeta) {
        const parsed = parseStreamUrlAndHeaders(line, pendingMeta.headers);
        if (parsed && pendingMeta.name) {
          entries.push({
            name: pendingMeta.name,
            url: parsed.url,
            group: pendingMeta.group,
            tvgId: pendingMeta.tvgId,
            tvgName: pendingMeta.tvgName,
            logo: pendingMeta.logo,
            headers: parsed.headers,
            lineLabel: extractLineQualityTag(pendingMeta.name, parsed.label),
          });
        }
        pendingMeta = null;
      }
    }
    return { entries, discoveredEpgUrls };
  }

  // TVBox TXT format: `分组,#genre#` + `频道名,url1#url2`
  let currentGroup = '';
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    const commaIdx = line.indexOf(',');
    if (commaIdx <= 0) continue;
    const left = line.slice(0, commaIdx).trim();
    const right = line.slice(commaIdx + 1).trim();
    if (!left || !right) continue;
    if (right.toLowerCase() === '#genre#') {
      currentGroup = left;
      continue;
    }
    for (const urlPart of right.split('#')) {
      const parsed = parseStreamUrlAndHeaders(urlPart, defaultHeaders);
      if (!parsed) continue;
      entries.push({
        name: left,
        url: parsed.url,
        group: currentGroup,
        headers: parsed.headers,
        lineLabel: extractLineQualityTag(left, parsed.label),
      });
    }
  }

  return { entries, discoveredEpgUrls };
}

interface SourceCacheEntry {
  sourceId: string;
  sourceName: string;
  entries: RawParsedEntry[];
  discoveredEpgUrls: string[];
  syncedAt: number;
  error: string | null;
}

interface IptvDiskCache {
  updatedAt: number;
  bySource: Record<string, SourceCacheEntry>;
}

const MAX_LINES_PER_CHANNEL = 16;
const AUTO_REFRESH_TTL_MS = 6 * 3600_000;

class IptvService {
  private readonly cacheFile: string;
  private bySource = new Map<string, SourceCacheEntry>();
  private channels: IptvChannel[] = [];
  private channelById = new Map<string, IptvChannel>();
  private groups: IptvGroupSummary[] = [];
  private updatedAt = 0;
  private refreshingPromise: Promise<void> | null = null;
  private initialized = false;

  constructor() {
    const dataDir = path.resolve(process.env.TVBOX_DATA_DIR || path.join(process.cwd(), 'data'));
    this.cacheFile = path.join(dataDir, 'iptv-channels-cache.json');
    this.loadCacheFromDisk();
  }

  private loadCacheFromDisk(): void {
    try {
      if (!fs.existsSync(this.cacheFile)) return;
      const raw = fs.readFileSync(this.cacheFile, 'utf8');
      const data = JSON.parse(raw) as Partial<IptvDiskCache>;
      if (data.bySource && typeof data.bySource === 'object') {
        for (const [id, entry] of Object.entries(data.bySource)) {
          if (entry && Array.isArray(entry.entries)) {
            this.bySource.set(id, entry);
          }
        }
      }
      this.updatedAt = data.updatedAt || 0;
      this.rebuildMergedChannels();
      this.initialized = this.channels.length > 0;
    } catch {
      // ignore invalid cache
    }
  }

  private saveCacheToDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
      const payload: IptvDiskCache = {
        updatedAt: this.updatedAt,
        bySource: Object.fromEntries(this.bySource.entries()),
      };
      const tmp = `${this.cacheFile}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, this.cacheFile);
    } catch (err) {
      console.warn('[iptv] 保存频道缓存失败:', err);
    }
  }

  private getEffectiveSources(): IptvSourceConfig[] {
    const settings = store.getIptvSettings();
    const list: IptvSourceConfig[] = settings.sources.filter(s => s.enabled);

    if (settings.autoSyncTvboxLives) {
      const discovered = this.getDiscoveredTvboxLives();
      const existingUrls = new Set(list.map(s => s.url.trim().toLowerCase()));
      for (const live of discovered) {
        if (existingUrls.has(live.url.trim().toLowerCase())) continue;
        existingUrls.add(live.url.trim().toLowerCase());
        const id = `tvbox_${crypto.createHash('md5').update(live.url).digest('hex').slice(0, 10)}`;
        list.push({
          id,
          name: `TVBox · ${live.name}`,
          type: 'tvbox_lives',
          url: live.url,
          epgUrl: live.epgUrl,
          ua: live.ua,
          enabled: true,
        });
      }
    }
    return list;
  }

  getDiscoveredTvboxLives(): DiscoveredTvboxLive[] {
    return configService.getDiscoveredLives();
  }

  getPresets(): IptvPresetItem[] {
    return IPTV_PRESETS;
  }

  getSourcesWithRuntime(): {
    settings: IptvSettings;
    discoveredTvboxLives: DiscoveredTvboxLive[];
    epgStatus: ReturnType<typeof epgService.getStatus>;
    updatedAt: number;
    totalChannels: number;
    refreshing: boolean;
  } {
    const settings = store.getIptvSettings();
    const enrichedSources = settings.sources.map(src => {
      const cached = this.bySource.get(src.id);
      return {
        ...src,
        channelCount: cached ? cached.entries.length : src.channelCount ?? 0,
        lastSyncAt: cached ? cached.syncedAt : src.lastSyncAt ?? null,
        lastError: cached ? cached.error : src.lastError ?? null,
      };
    });
    return {
      settings: {
        ...settings,
        sources: enrichedSources,
      },
      discoveredTvboxLives: this.getDiscoveredTvboxLives(),
      epgStatus: epgService.getStatus(),
      updatedAt: this.updatedAt,
      totalChannels: this.channels.length,
      refreshing: Boolean(this.refreshingPromise),
    };
  }

  private async fetchRemoteBuffer(
    rawUrl: string,
    options: {
      ua?: string;
      referer?: string;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<{ buf: Buffer; text: string; finalUrl: string; pk?: string }> {
    const parsed = parseTvboxUrl(rawUrl);
    const headers: Record<string, string> = {
      'User-Agent': options.ua || 'Mozilla/5.0 (compatible; CineBox-IPTV/1.0)',
      ...(options.headers ?? {}),
    };
    if (options.referer) headers.Referer = options.referer;
    if (parsed.authorization && !headers.Authorization && !headers.authorization) {
      headers.Authorization = parsed.authorization;
    }
    const res = await fetchBufferWithIpv4Fallback(parsed.fetchUrl, {
      headers,
      timeoutMs: options.timeoutMs ?? 14_000,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return {
      buf: res.buf,
      text: res.buf.toString('utf8'),
      finalUrl: res.finalUrl || parsed.fetchUrl,
      pk: parsed.pk,
    };
  }

  private async expandTvboxConfigLives(
    buf: Buffer,
    sourceUrl: string,
    pk?: string,
    fallbackHeaders?: Record<string, string>,
  ): Promise<{ entries: RawParsedEntry[]; discoveredEpgUrls: string[] } | null> {
    const decoded = decodeTvboxConfig(buf, pk);
    const obj = tryParseLooseJson(decoded.text);
    if (!obj) return null;

    const lives = parseTvboxLivesList(obj.lives, sourceUrl);
    if (lives.length === 0) return null;

    const limitedLives = lives.slice(0, 16);
    const allEntries: RawParsedEntry[] = [];
    const epgSet = new Set<string>();
    const subErrors: string[] = [];

    await Promise.all(
      limitedLives.map(async live => {
        if (live.epgUrl) epgSet.add(live.epgUrl);
        const subHeaders: Record<string, string> = {
          ...(fallbackHeaders ?? {}),
          ...(live.headers ?? {}),
        };
        if (live.ua) {
          subHeaders['User-Agent'] = live.ua;
        }
        const effectiveUa =
          live.ua || subHeaders['User-Agent'] || 'Mozilla/5.0 (compatible; CineBox-IPTV/1.0)';

        const tryFetchAndParse = async (ua: string) => {
          const reqHeaders: Record<string, string> = {
            ...subHeaders,
            'User-Agent': ua,
          };
          const fetched = await this.fetchRemoteBuffer(live.url, {
            ua,
            headers: reqHeaders,
            timeoutMs: 14_000,
          });
          return parsePlaylistContent(fetched.text, reqHeaders);
        };

        try {
          let parsed = await tryFetchAndParse(effectiveUa);
          if (parsed.entries.length === 0 && !live.ua && effectiveUa !== OKHTTP_UA) {
            parsed = await tryFetchAndParse(OKHTTP_UA).catch(() => parsed);
          }
          if (parsed.entries.length === 0) {
            subErrors.push(`${live.name}: 未解析到频道`);
            return;
          }
          for (const epg of parsed.discoveredEpgUrls) epgSet.add(epg);
          allEntries.push(...parsed.entries);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          subErrors.push(`${live.name}: ${msg}`);
        }
      }),
    );

    if (allEntries.length === 0) {
      const detail = subErrors.slice(0, 2).join('; ');
      throw new Error(
        `已从 TVBox 配置提取 ${limitedLives.length} 个直播源，但拉取失败${detail ? ` (${detail})` : ''}`,
      );
    }

    return {
      entries: allEntries,
      discoveredEpgUrls: Array.from(epgSet),
    };
  }

  private async fetchAndParseSource(
    src: IptvSourceConfig,
  ): Promise<{ entries: RawParsedEntry[]; discoveredEpgUrls: string[] }> {
    const defaultHeaders: Record<string, string> = { ...(src.headers ?? {}) };
    if (src.ua) defaultHeaders['User-Agent'] = src.ua;
    if (src.referer) defaultHeaders.Referer = src.referer;
    const baseHeaders = Object.keys(defaultHeaders).length > 0 ? defaultHeaders : undefined;

    if (src.type === 'inline' && typeof src.content === 'string') {
      const parsed = parsePlaylistContent(src.content, baseHeaders);
      if (parsed.entries.length > 0) return parsed;
      const expanded = await this.expandTvboxConfigLives(
        Buffer.from(src.content, 'utf8'),
        src.url || 'http://localhost/',
        undefined,
        baseHeaders,
      );
      if (expanded) return expanded;
      return parsed;
    }

    let primaryErr: unknown = null;
    try {
      const primary = await this.fetchRemoteBuffer(src.url, {
        ua: src.ua,
        referer: src.referer,
        headers: src.headers,
        timeoutMs: 14_000,
      });

      const directParsed = parsePlaylistContent(primary.text, baseHeaders);
      if (directParsed.entries.length > 0) {
        return directParsed;
      }

      // 优先尝试直接解码本次拉取的响应（如肥猫 AES-2423 或明文 TVBox JSON，无需二次请求）
      const expandedDirect = await this.expandTvboxConfigLives(
        primary.buf,
        primary.finalUrl,
        primary.pk,
        baseHeaders,
      );
      if (expandedDirect) {
        return expandedDirect;
      }
    } catch (err) {
      primaryErr = err;
    }

    // 回退走 TVBox 智能拉取（自动切换 okhttp/3.15 处理图片隐写/反爬导航页，如饭太硬）
    try {
      const fetched = await fetchTvboxResource(src.url, 15_000);
      const expanded = await this.expandTvboxConfigLives(
        fetched.buf,
        fetched.finalUrl,
        fetched.pk,
        baseHeaders,
      );
      if (expanded) {
        return expanded;
      }

      const fallbackHeaders: Record<string, string> = {
        ...(baseHeaders ?? {}),
        'User-Agent': src.ua || fetched.usedUa,
      };
      const parsedFallback = parsePlaylistContent(fetched.text, fallbackHeaders);
      if (parsedFallback.entries.length > 0) {
        return parsedFallback;
      }

      if (primaryErr) throw primaryErr;
      return parsedFallback;
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('已从 TVBox 配置提取')) {
        throw err;
      }
      if (primaryErr) throw primaryErr;
      throw err;
    }
  }

  private rebuildMergedChannels(): void {
    const effective = this.getEffectiveSources();
    const enabledIds = new Set(effective.map(s => s.id));
    const channelMap = new Map<
      string,
      {
        id: string;
        name: string;
        tvgId?: string;
        tvgName?: string;
        logo?: string;
        group: string;
        lines: IptvChannelLine[];
        seenUrls: Set<string>;
      }
    >();

    for (const src of effective) {
      if (!enabledIds.has(src.id)) continue;
      const cached = this.bySource.get(src.id);
      if (!cached || !cached.entries.length) continue;

      for (const entry of cached.entries) {
        if (isNoiseNoticeEntry(entry.group, entry.name)) continue;
        const rawKey = normalizeIptvChannelKey(entry.name);
        const id =
          rawKey ||
          `ch_${crypto.createHash('md5').update(entry.name).digest('hex').slice(0, 10)}`;
        const group = normalizeGroupName(entry.group, entry.name);
        const protocol: 'https' | 'http' = entry.url.startsWith('https://') ? 'https' : 'http';
        const isIpv6 = isIpv6Url(entry.url);
        const format = inferStreamFormat(entry.url);

        const line: IptvChannelLine = {
          url: entry.url,
          headers: entry.headers,
          sourceId: src.id,
          sourceName: src.name,
          label: entry.lineLabel,
          protocol,
          isIpv6,
          format,
        };

        const existing = channelMap.get(id);
        if (!existing) {
          const seenUrls = new Set<string>([entry.url]);
          channelMap.set(id, {
            id,
            name: cleanDisplayChannelName(entry.name, id),
            tvgId: entry.tvgId,
            tvgName: entry.tvgName,
            logo: entry.logo,
            group,
            lines: [line],
            seenUrls,
          });
        } else {
          if (!existing.logo && entry.logo) existing.logo = entry.logo;
          if (!existing.tvgId && entry.tvgId) existing.tvgId = entry.tvgId;
          if (!existing.tvgName && entry.tvgName) existing.tvgName = entry.tvgName;
          // Prefer more specific canonical group over '其他' or '国际'
          if (existing.group === '其他' && group !== '其他') {
            existing.group = group;
          }
          if (!existing.seenUrls.has(entry.url)) {
            existing.seenUrls.add(entry.url);
            existing.lines.push(line);
          }
        }
      }
    }

    const lineScore = (l: IptvChannelLine): number => {
      let score = 0;
      if (l.protocol === 'https') score += 40;
      if (!l.isIpv6) score += 20;
      if (l.format === 'hls') score += 5;
      if (l.label && /4K|2160|1080/i.test(l.label)) score += 3;
      return score;
    };

    const channels: IptvChannel[] = [];
    for (const ch of channelMap.values()) {
      // Rank lines: HTTPS IPv4 first, then HTTP IPv4, then IPv6; ensure source diversity
      ch.lines.sort((a, b) => lineScore(b) - lineScore(a));
      const trimmed: IptvChannelLine[] = [];
      const perSourceCount = new Map<string, number>();
      for (const l of ch.lines) {
        const used = perSourceCount.get(l.sourceId) ?? 0;
        if (used >= 4 && trimmed.length >= 6) continue;
        perSourceCount.set(l.sourceId, used + 1);
        trimmed.push(l);
        if (trimmed.length >= MAX_LINES_PER_CHANNEL) break;
      }

      const hasHttps = trimmed.some(l => l.protocol === 'https');
      const hasIpv4 = trimmed.some(l => !l.isIpv6);
      const hasIpv6 = trimmed.some(l => l.isIpv6);

      channels.push({
        id: ch.id,
        name: ch.name,
        tvgId: ch.tvgId,
        tvgName: ch.tvgName,
        logo: ch.logo,
        group: ch.group,
        lines: trimmed,
        hasHttps,
        hasIpv4,
        hasIpv6,
      });
    }

    // Smart channel sorting: canonical TV order per group + natural numeric/pinyin order
    const groupRank = (g: string): number => {
      const idx = GROUP_PRIORITY.indexOf(g);
      return idx >= 0 ? idx : GROUP_PRIORITY.length;
    };

    const CCTV_DIGITAL_ORDER = [
      '第一剧场',
      '风云剧场',
      '怀旧剧场',
      '风云音乐',
      '兵器科技',
      '世界地理',
      '文化精品',
      '女性时尚',
      '电视指南',
      '发现之旅',
      '老故事',
      '卫生健康',
      '中学生',
    ];
    const SATELLITE_ORDER = [
      '湖南卫视',
      '浙江卫视',
      '江苏卫视',
      '东方卫视',
      '北京卫视',
      '深圳卫视',
      '安徽卫视',
      '山东卫视',
      '广东卫视',
      '天津卫视',
      '四川卫视',
      '湖北卫视',
      '辽宁卫视',
      '黑龙江卫视',
      '河北卫视',
      '河南卫视',
      '东南卫视',
      '江西卫视',
      '重庆卫视',
      '吉林卫视',
      '贵州卫视',
      '云南卫视',
      '陕西卫视',
      '广西卫视',
      '海南卫视',
      '山西卫视',
      '内蒙古卫视',
      '新疆卫视',
      '甘肃卫视',
      '宁夏卫视',
      '青海卫视',
      '西藏卫视',
      '兵团卫视',
      '农林卫视',
      '三沙卫视',
    ];
    const SPORTS_ORDER = [
      'cctv5',
      'cctv5plus',
      'cctv16',
      '广东体育',
      '五星体育',
      '劲爆体育',
      '北京体育休闲',
      '风云足球',
      '高尔夫网球',
      '央视台球',
      'tennischannelinternational',
      'tennischannelt2',
    ];
    const HKTW_ORDER = ['凤凰中文', '凤凰资讯', '凤凰香港', '翡翠台', '明珠台', '无线新闻'];

    const channelPriority = (ch: IptvChannel): number => {
      const id = ch.id;
      if (ch.group === '央视') {
        if (id === 'cctv5plus') return 5.5;
        if (id === 'cctv4eu') return 4.1;
        if (id === 'cctv4us') return 4.2;
        const m = id.match(/^cctv(\d+)$/);
        if (m) return Number(m[1]);
        if (id === 'cctv4k') return 18;
        if (id === 'cctv8k') return 19;
        const digIdx = CCTV_DIGITAL_ORDER.indexOf(id);
        if (digIdx >= 0) return 30 + digIdx;
        if (id.startsWith('cgtn')) return 100;
        const cetv = id.match(/^cetv(\d+)$/);
        if (cetv) return 150 + Number(cetv[1]);
        return 500;
      }
      if (ch.group === '卫视') {
        const idx = SATELLITE_ORDER.findIndex(s => id === s || ch.name.startsWith(s));
        return idx >= 0 ? idx : 200;
      }
      if (ch.group === '体育') {
        const idx = SPORTS_ORDER.findIndex(s => id === s || id.startsWith(s));
        return idx >= 0 ? idx : 200;
      }
      if (ch.group === '港澳台') {
        const idx = HKTW_ORDER.findIndex(s => id.includes(s) || ch.name.includes(s));
        return idx >= 0 ? idx : 200;
      }
      return 500;
    };

    const nameCollator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

    channels.sort((a, b) => {
      const ga = groupRank(a.group);
      const gb = groupRank(b.group);
      if (ga !== gb) return ga - gb;
      const pa = channelPriority(a);
      const pb = channelPriority(b);
      if (pa !== pb) return pa - pb;
      return nameCollator.compare(a.name, b.name);
    });

    const groupCountMap = new Map<string, number>();
    for (const ch of channels) {
      groupCountMap.set(ch.group, (groupCountMap.get(ch.group) ?? 0) + 1);
    }
    const groups: IptvGroupSummary[] = [...groupCountMap.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => {
        const ga = groupRank(a.name);
        const gb = groupRank(b.name);
        if (ga !== gb) return ga - gb;
        return b.count - a.count;
      });

    this.channels = channels;
    this.channelById = new Map(channels.map(c => [c.id, c]));
    this.groups = groups;
  }

  async refresh(options?: { sourceId?: string; forceEpg?: boolean }): Promise<void> {
    if (this.refreshingPromise) {
      return this.refreshingPromise;
    }

    this.refreshingPromise = (async () => {
      const effective = this.getEffectiveSources();
      const targets = options?.sourceId
        ? effective.filter(s => s.id === options.sourceId)
        : effective;

      await Promise.all(
        targets.map(async src => {
          try {
            const parsed = await this.fetchAndParseSource(src);
            this.bySource.set(src.id, {
              sourceId: src.id,
              sourceName: src.name,
              entries: parsed.entries,
              discoveredEpgUrls: parsed.discoveredEpgUrls,
              syncedAt: Date.now(),
              error: parsed.entries.length === 0 ? '未解析到有效频道条目' : null,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const prev = this.bySource.get(src.id);
            this.bySource.set(src.id, {
              sourceId: src.id,
              sourceName: src.name,
              entries: prev?.entries ?? [],
              discoveredEpgUrls: prev?.discoveredEpgUrls ?? [],
              syncedAt: Date.now(),
              error: msg,
            });
          }
        }),
      );

      this.updatedAt = Date.now();
      this.rebuildMergedChannels();
      this.initialized = true;
      this.saveCacheToDisk();

      // Load EPG in background/await (deduped single-flight)
      const settings = store.getIptvSettings();
      const extraEpg = effective
        .map(s => s.epgUrl)
        .filter((u): u is string => Boolean(u && /^https?:\/\//i.test(u)));
      const epgUrls = Array.from(new Set([...settings.epgUrls, ...extraEpg]));
      await epgService.ensureLoaded(epgUrls, Boolean(options?.forceEpg)).catch(() => {});
    })().finally(() => {
      this.refreshingPromise = null;
    });

    return this.refreshingPromise;
  }

  async ensureReady(): Promise<void> {
    const effective = this.getEffectiveSources();
    const missingAny = effective.some(s => !this.bySource.has(s.id));
    const stale = !this.updatedAt || Date.now() - this.updatedAt > AUTO_REFRESH_TTL_MS;

    if (!this.initialized || this.channels.length === 0 || missingAny) {
      await this.refresh();
      return;
    }

    // Trigger EPG load if not loaded yet (non-blocking if cached, await if fast disk cache)
    const settings = store.getIptvSettings();
    void epgService.ensureLoaded(settings.epgUrls).catch(() => {});

    if (stale && !this.refreshingPromise) {
      void this.refresh().catch(() => {});
    }
  }

  onSettingsChanged(): void {
    this.rebuildMergedChannels();
  }

  async getChannels(params?: {
    group?: string;
    q?: string;
    httpsOnly?: boolean;
    hideIpv6?: boolean;
    favoritesOnly?: boolean;
  }): Promise<{
    channels: IptvChannel[];
    groups: IptvGroupSummary[];
    total: number;
    updatedAt: number;
    epgStatus: ReturnType<typeof epgService.getStatus>;
  }> {
    await this.ensureReady();
    const now = Date.now();
    const settings = store.getIptvSettings();
    const hideIpv6 = params?.hideIpv6 ?? settings.hideIpv6;
    const httpsOnly = Boolean(params?.httpsOnly);
    const q = (params?.q || '').trim().toLowerCase();
    const groupFilter = (params?.group || '').trim();

    const favIds = params?.favoritesOnly
      ? new Set(
          store
            .getLiveFavorites()
            .filter(f => f.platform === 'iptv')
            .map(f => f.roomId),
        )
      : null;

    // First filter lines per protocol preference, and attach EPG now/next
    const enrichedAll: IptvChannel[] = [];
    const filteredGroupsMap = new Map<string, number>();

    for (const ch of this.channels) {
      let lines = ch.lines;
      if (hideIpv6) lines = lines.filter(l => !l.isIpv6);
      if (httpsOnly) lines = lines.filter(l => l.protocol === 'https');
      if (lines.length === 0) continue;

      const { currentProgram, nextProgram } = epgService.getChannelNowNext(ch, now);
      const item: IptvChannel = {
        ...ch,
        lines,
        hasHttps: lines.some(l => l.protocol === 'https'),
        hasIpv4: lines.some(l => !l.isIpv6),
        hasIpv6: lines.some(l => l.isIpv6),
        currentProgram,
        nextProgram,
      };
      enrichedAll.push(item);
      filteredGroupsMap.set(item.group, (filteredGroupsMap.get(item.group) ?? 0) + 1);
    }

    const groupRank = (g: string): number => {
      const idx = GROUP_PRIORITY.indexOf(g);
      return idx >= 0 ? idx : GROUP_PRIORITY.length;
    };
    const groups: IptvGroupSummary[] = [...filteredGroupsMap.entries()]
      .map(([name, count]) => ({ name, count }))
      .sort((a, b) => {
        const ga = groupRank(a.name);
        const gb = groupRank(b.name);
        if (ga !== gb) return ga - gb;
        return b.count - a.count;
      });

    let result = enrichedAll;
    if (favIds) {
      result = result.filter(ch => favIds.has(ch.id));
    } else if (groupFilter && groupFilter !== 'all' && groupFilter !== '全部') {
      result = result.filter(ch => ch.group === groupFilter);
    }

    if (q) {
      result = result.filter(ch => {
        if (ch.name.toLowerCase().includes(q)) return true;
        if (ch.id.includes(q)) return true;
        if (ch.group.toLowerCase().includes(q)) return true;
        if (ch.currentProgram?.title.toLowerCase().includes(q)) return true;
        if (ch.nextProgram?.title.toLowerCase().includes(q)) return true;
        return false;
      });
    }

    return {
      channels: result,
      groups,
      total: enrichedAll.length,
      updatedAt: this.updatedAt,
      epgStatus: epgService.getStatus(),
    };
  }

  async getChannelById(channelId: string): Promise<IptvChannel | null> {
    await this.ensureReady();
    const raw =
      this.channelById.get(channelId) ??
      this.channelById.get(normalizeIptvChannelKey(channelId)) ??
      null;
    if (!raw) return null;
    const { currentProgram, nextProgram } = epgService.getChannelNowNext(raw);
    return {
      ...raw,
      currentProgram,
      nextProgram,
    };
  }

  async getChannelEpg(channelId: string): Promise<{
    channel: IptvChannel | null;
    programs: EpgProgram[];
  }> {
    const channel = await this.getChannelById(channelId);
    if (!channel) return { channel: null, programs: [] };
    const settings = store.getIptvSettings();
    const programs = await epgService.getChannelSchedule(channel, settings.epgUrls);
    return { channel, programs };
  }

  async resolveIptvRoom(channelId: string, preferredLine?: string): Promise<LiveResolvedRoom> {
    const channel = await this.getChannelById(channelId);
    if (!channel || channel.lines.length === 0) {
      throw new Error(`未找到 IPTV 频道「${channelId}」，请先刷新订阅源`);
    }

    const lineOptions = channel.lines.map((l, idx) => {
      const proto = l.protocol.toUpperCase();
      const net = l.isIpv6 ? 'IPv6' : 'IPv4';
      const extra = l.label ? ` · ${l.label}` : '';
      const shortSrc = l.sourceName.split(/[·\s/]/)[0] || l.sourceName;
      return {
        value: String(idx),
        label: `线路 ${idx + 1} · ${proto}${l.isIpv6 ? `/${net}` : ''}${extra} (${shortSrc})`,
      };
    });

    const parsedLineIdx =
      preferredLine !== undefined && /^\d+$/.test(preferredLine)
        ? Math.min(channel.lines.length - 1, Math.max(0, Number.parseInt(preferredLine, 10)))
        : 0;

    // Put selected line first, keep remaining lines in order so LivePlayer auto-fallbacks seamlessly
    const orderedPairs = channel.lines.map((l, idx) => ({ l, idx }));
    if (parsedLineIdx > 0) {
      const [picked] = orderedPairs.splice(parsedLineIdx, 1);
      orderedPairs.unshift(picked);
    }

    const sources: LiveStreamSource[] = orderedPairs.map(({ l, idx }) => ({
      url: l.url,
      type: l.format,
      quality: 0,
      line: lineOptions[idx]?.label || `线路 ${idx + 1}`,
      ...(l.headers && Object.keys(l.headers).length > 0 ? { headers: l.headers } : {}),
    }));

    const title = channel.currentProgram
      ? `正在播出：${channel.currentProgram.title}`
      : `${channel.group} · 电视直播`;

    return {
      platform: 'iptv',
      roomId: channel.id,
      inputId: channelId,
      title,
      anchorName: channel.name,
      anchorId: channel.id,
      avatar: channel.logo || '',
      cover: channel.logo || '',
      isLive: true,
      online: channel.lines.length,
      qualities: [{ value: 0, label: '直播原画' }],
      requestedQuality: 0,
      lines: lineOptions,
      line: String(parsedLineIdx),
      sources,
    };
  }

  async getIptvRoomStatus(channelId: string): Promise<LiveRoomStatus> {
    const channel = await this.getChannelById(channelId);
    if (!channel) {
      return {
        platform: 'iptv',
        roomId: channelId,
        isLive: false,
        title: '频道不可用',
        anchorName: channelId,
        avatar: '',
        cover: '',
        online: 0,
      };
    }
    return {
      platform: 'iptv',
      roomId: channel.id,
      isLive: channel.lines.length > 0,
      title: channel.currentProgram?.title || `${channel.group} · ${channel.lines.length} 条线路`,
      anchorName: channel.name,
      avatar: channel.logo || '',
      cover: channel.logo || '',
      online: channel.lines.length,
    };
  }
}

export const iptvService = new IptvService();
