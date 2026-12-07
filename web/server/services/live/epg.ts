import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fetchBufferWithIpv4Fallback } from '../tvboxDecode.js';
import type { EpgProgram } from './iptvTypes.js';

export const DEFAULT_EPG_URLS = [
  'https://raw.githubusercontent.com/fanmingming/live/main/e.xml',
  'https://epg.pw/xmltv/epg_CN.xml.gz',
];

const DIYP_FALLBACK_ENDPOINT = 'https://epg.51zmt.top:8001/api/diyp/';

const CCTV_DISPLAY_NAMES: Record<string, string> = {
  cctv1: 'CCTV-1 综合',
  cctv2: 'CCTV-2 财经',
  cctv3: 'CCTV-3 综艺',
  cctv4: 'CCTV-4 中文国际',
  cctv5: 'CCTV-5 体育',
  cctv5plus: 'CCTV-5+ 体育赛事',
  cctv6: 'CCTV-6 电影',
  cctv7: 'CCTV-7 国防军事',
  cctv8: 'CCTV-8 电视剧',
  cctv9: 'CCTV-9 纪录',
  cctv10: 'CCTV-10 科教',
  cctv11: 'CCTV-11 戏曲',
  cctv12: 'CCTV-12 社会与法',
  cctv13: 'CCTV-13 新闻',
  cctv14: 'CCTV-14 少儿',
  cctv15: 'CCTV-15 音乐',
  cctv16: 'CCTV-16 奥林匹克',
  cctv17: 'CCTV-17 农业农村',
  cctv4k: 'CCTV-4K 超高清',
  cctv8k: 'CCTV-8K 超高清',
};

/**
 * Normalize a channel name or tvg-id/tvg-name into a canonical lookup key
 * so M3U playlists and XMLTV EPG entries match reliably across naming styles.
 */
export function normalizeIptvChannelKey(raw: string): string {
  if (!raw) return '';
  let s = raw.trim();
  // Strip @SD/@HD/@4K suffixes and country suffixes like .cn .hk .tw .us
  s = s.replace(/@[a-z0-9]+$/i, '');
  s = s.replace(/\.(cn|hk|tw|mo|us|uk|jp|kr|sg|my|au|ca|de|fr|es|it|nl|ru|in)$/i, '');
  // Remove bracketed/parenthesized annotations such as (1080p), [Geo-blocked], (备), [Not 24/7]
  s = s.replace(/[\[(（【][^\])）】]{0,40}[\])）】]/g, ' ');
  // Normalize full-width characters and plus signs
  s = s.replace(/＋/g, '+').replace(/[－—–_]/g, '-');

  // Special-case CCTV channels
  const cctvPlus = s.match(/cctv[\s-]*5\s*(?:\+|plus|赛事)/i);
  if (cctvPlus) return 'cctv5plus';

  const cctvUhd = s.match(/cctv[\s-]*(4k|8k)\b/i);
  if (cctvUhd) return `cctv${cctvUhd[1].toLowerCase()}`;

  const cctvNum = s.match(/cctv[\s-]*(\d{1,2})(?!\d)/i);
  if (cctvNum) {
    const num = Number.parseInt(cctvNum[1], 10);
    if (num >= 1 && num <= 17) {
      // Distinguish CCTV-4 Europe/America if explicitly labeled
      if (num === 4 && /欧洲|eu/i.test(s)) return 'cctv4eu';
      if (num === 4 && /美洲|us|am/i.test(s)) return 'cctv4us';
      return `cctv${num}`;
    }
  }

  // Merge CCTV digital pay-TV channel aliases (e.g. "CCTV第一剧场" === "第一剧场")
  const cctvDigital = s.match(
    /^(?:cctv[\s-]*)?(第一剧场|风云剧场|风云足球|风云音乐|怀旧剧场|兵器科技|世界地理|央视文化精品|文化精品|女性时尚|电视指南|高尔夫网球|央视台球|卫生健康|发现之旅|老故事|中学生)$/i,
  );
  if (cctvDigital) {
    const canon = cctvDigital[1].replace(/^央视文化精品$/, '文化精品');
    return canon;
  }

  // Normalize CETV channels (e.g. "CETV-1", "CETV1", "中国教育1台")
  const cetvMatch = s.match(/(?:cetv|中国教育(?:电视台)?)[\s-]*([1-4])/i);
  if (cetvMatch) {
    return `cetv${cetvMatch[1]}`;
  }

  // Strip common quality / stream tokens
  s = s
    .replace(/\b(uhd|fhd|hd|sd|4k|8k|1080p|720p|576p|480p|hevc|h265|h264|ipv4|ipv6)\b/gi, ' ')
    .replace(/(超高清|超清|高清|标清|蓝光|流畅|测试|备用|备\d*|线路\d*|频道)$/g, '')
    .replace(/[\s\-·•.,:：/\\|]+/g, '')
    .toLowerCase();

  return s;
}

export function getCanonicalCctvDisplayName(key: string): string | undefined {
  return CCTV_DISPLAY_NAMES[key];
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function parseXmltvTime(raw: string): number {
  const m = raw.trim().match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\s*([+-])(\d{2})(\d{2}))?/);
  if (!m) return 0;
  const year = Number(m[1]);
  const month = Number(m[2]) - 1;
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  let offsetMs = 8 * 3600_000; // Default to Asia/Shanghai (+0800) if omitted
  if (m[7]) {
    const sign = m[7] === '-' ? -1 : 1;
    offsetMs = sign * (Number(m[8]) * 60 + Number(m[9])) * 60_000;
  }
  return Date.UTC(year, month, day, hour, minute, second) - offsetMs;
}

function formatDateKeyCst(now = Date.now()): string {
  // Use Asia/Shanghai (UTC+8) natural day key for Chinese TV guides
  const d = new Date(now + 8 * 3600_000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

interface EpgDiskCache {
  dateKey: string;
  updatedAt: number;
  urlsHash: string;
  programsByKey: Record<string, Array<{ t: string; d?: string; s: number; e: number }>>;
}

class EpgService {
  private readonly cacheDir: string;
  private dateKey = '';
  private urlsHash = '';
  private updatedAt = 0;
  private programsByKey = new Map<string, EpgProgram[]>();
  private loadingPromise: Promise<void> | null = null;
  private lastError: string | null = null;
  private diypCache = new Map<string, { at: number; programs: EpgProgram[] }>();

  constructor() {
    const dataDir = path.resolve(process.env.TVBOX_DATA_DIR || path.join(process.cwd(), 'data'));
    this.cacheDir = path.join(dataDir, 'epg-cache');
  }

  getStatus(): {
    dateKey: string;
    channelCount: number;
    updatedAt: number;
    loading: boolean;
    lastError: string | null;
  } {
    return {
      dateKey: this.dateKey,
      channelCount: this.programsByKey.size,
      updatedAt: this.updatedAt,
      loading: Boolean(this.loadingPromise),
      lastError: this.lastError,
    };
  }

  private computeUrlsHash(urls: string[]): string {
    return crypto.createHash('md5').update(urls.join('|')).digest('hex').slice(0, 10);
  }

  private getCacheFilePath(dateKey: string): string {
    return path.join(this.cacheDir, `epg-${dateKey}.json`);
  }

  private loadFromDisk(dateKey: string, urlsHash: string): boolean {
    try {
      const file = this.getCacheFilePath(dateKey);
      if (!fs.existsSync(file)) return false;
      const raw = fs.readFileSync(file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<EpgDiskCache>;
      if (parsed.dateKey !== dateKey || !parsed.programsByKey) return false;
      if (parsed.urlsHash && parsed.urlsHash !== urlsHash) return false;
      const nextMap = new Map<string, EpgProgram[]>();
      for (const [key, items] of Object.entries(parsed.programsByKey)) {
        if (!Array.isArray(items) || items.length === 0) continue;
        nextMap.set(
          key,
          items.map(it => ({
            channelId: key,
            title: it.t,
            desc: it.d,
            start: it.s,
            end: it.e,
          })),
        );
      }
      if (nextMap.size === 0) return false;
      this.programsByKey = nextMap;
      this.dateKey = dateKey;
      this.urlsHash = urlsHash;
      this.updatedAt = parsed.updatedAt || Date.now();
      return true;
    } catch {
      return false;
    }
  }

  private saveToDisk(dateKey: string, urlsHash: string): void {
    try {
      fs.mkdirSync(this.cacheDir, { recursive: true });
      const compact: EpgDiskCache['programsByKey'] = {};
      for (const [key, items] of this.programsByKey.entries()) {
        compact[key] = items.map(it => ({
          t: it.title,
          ...(it.desc ? { d: it.desc } : {}),
          s: it.start,
          e: it.end,
        }));
      }
      const payload: EpgDiskCache = {
        dateKey,
        updatedAt: this.updatedAt,
        urlsHash,
        programsByKey: compact,
      };
      const file = this.getCacheFilePath(dateKey);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, file);

      // Clean up old cache files (keep last 3 days)
      const files = fs.readdirSync(this.cacheDir).filter(f => /^epg-\d{4}-\d{2}-\d{2}\.json$/.test(f));
      files.sort();
      while (files.length > 3) {
        const oldest = files.shift();
        if (oldest) {
          try {
            fs.unlinkSync(path.join(this.cacheDir, oldest));
          } catch {
            // ignore
          }
        }
      }
    } catch (err) {
      console.warn('[epg] 写入缓存失败:', err);
    }
  }

  private async fetchXmltvText(url: string): Promise<string> {
    const res = await fetchBufferWithIpv4Fallback(url, {
      timeoutMs: 18_000,
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; CineBox-IPTV/1.0)',
        Accept: 'application/xml, text/xml, application/gzip, */*',
      },
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const buf = res.buf;
    // Detect gzip magic bytes 0x1f 0x8b regardless of extension
    if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
      return zlib.gunzipSync(buf).toString('utf8');
    }
    return buf.toString('utf8');
  }

  private parseXmltvIntoMap(
    xml: string,
    target: Map<string, EpgProgram[]>,
    windowStart: number,
    windowEnd: number,
  ): number {
    // 1. Map raw channel id -> list of normalized lookup keys
    const idToKeys = new Map<string, Set<string>>();
    const channelRe = /<channel\b[^>]*\bid=["']([^"']+)["'][^>]*>([\s\S]*?)<\/channel>/gi;
    const displayNameRe = /<display-name\b[^>]*>([\s\S]*?)<\/display-name>/gi;

    let chMatch: RegExpExecArray | null;
    while ((chMatch = channelRe.exec(xml)) !== null) {
      const rawId = decodeXmlEntities(chMatch[1]).trim();
      const body = chMatch[2];
      const keys = idToKeys.get(rawId) ?? new Set<string>();
      const normId = normalizeIptvChannelKey(rawId);
      if (normId) keys.add(normId);
      displayNameRe.lastIndex = 0;
      let dnMatch: RegExpExecArray | null;
      while ((dnMatch = displayNameRe.exec(body)) !== null) {
        const dn = decodeXmlEntities(dnMatch[1]).trim();
        const normDn = normalizeIptvChannelKey(dn);
        if (normDn) keys.add(normDn);
      }
      if (keys.size > 0) idToKeys.set(rawId, keys);
    }

    // 2. Parse <programme start="..." stop="..." channel="...">
    const progRe =
      /<programme\b([^>]*)>([\s\S]*?)<\/programme>/gi;
    const startAttrRe = /\bstart=["']([^"']+)["']/i;
    const stopAttrRe = /\bstop=["']([^"']+)["']/i;
    const channelAttrRe = /\bchannel=["']([^"']+)["']/i;
    const titleRe = /<title\b[^>]*>([\s\S]*?)<\/title>/i;
    const descRe = /<desc\b[^>]*>([\s\S]*?)<\/desc>/i;

    let added = 0;
    let pMatch: RegExpExecArray | null;
    while ((pMatch = progRe.exec(xml)) !== null) {
      const attrs = pMatch[1];
      const body = pMatch[2];
      const startRaw = startAttrRe.exec(attrs)?.[1];
      const stopRaw = stopAttrRe.exec(attrs)?.[1];
      const rawCh = channelAttrRe.exec(attrs)?.[1];
      if (!startRaw || !rawCh) continue;

      const start = parseXmltvTime(startRaw);
      const end = stopRaw ? parseXmltvTime(stopRaw) : start + 3600_000;
      if (!start || end <= windowStart || start >= windowEnd) continue;

      const titleRaw = titleRe.exec(body)?.[1];
      if (!titleRaw) continue;
      const title = decodeXmlEntities(titleRaw).replace(/\s+/g, ' ').trim();
      if (!title) continue;
      const descRaw = descRe.exec(body)?.[1];
      const desc = descRaw ? decodeXmlEntities(descRaw).replace(/\s+/g, ' ').trim().slice(0, 180) : undefined;

      const decodedCh = decodeXmlEntities(rawCh).trim();
      const keys = idToKeys.get(decodedCh);
      const keyList = keys && keys.size > 0 ? [...keys] : [normalizeIptvChannelKey(decodedCh)].filter(Boolean);
      if (keyList.length === 0) continue;

      for (const k of keyList) {
        let list = target.get(k);
        if (!list) {
          list = [];
          target.set(k, list);
        }
        list.push({
          channelId: k,
          title,
          ...(desc ? { desc } : {}),
          start,
          end: end > start ? end : start + 1800_000,
        });
      }
      added++;
    }

    return added;
  }

  async ensureLoaded(epgUrls: string[], force = false): Promise<void> {
    const cleanUrls = Array.from(
      new Set(
        (epgUrls.length > 0 ? epgUrls : DEFAULT_EPG_URLS)
          .map(u => u.trim())
          .filter(u => /^https?:\/\//i.test(u)),
      ),
    );
    const urls = cleanUrls.length > 0 ? cleanUrls : DEFAULT_EPG_URLS;
    const todayKey = formatDateKeyCst();
    const urlsHash = this.computeUrlsHash(urls);

    if (!force && this.dateKey === todayKey && this.urlsHash === urlsHash && this.programsByKey.size > 0) {
      return;
    }

    if (!force && this.loadFromDisk(todayKey, urlsHash)) {
      return;
    }

    if (this.loadingPromise) {
      return this.loadingPromise;
    }

    this.loadingPromise = (async () => {
      const now = Date.now();
      // Keep programs from -6h to +32h so today's full schedule and late-night shows are covered
      const windowStart = now - 18 * 3600_000;
      const windowEnd = now + 32 * 3600_000;
      const merged = new Map<string, EpgProgram[]>();
      const errors: string[] = [];

      for (const url of urls) {
        try {
          const xml = await this.fetchXmltvText(url);
          const count = this.parseXmltvIntoMap(xml, merged, windowStart, windowEnd);
          if (count > 0) {
            // Merge sequentially; first source takes priority for overlapping slots during dedup
          }
        } catch (err) {
          errors.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      if (merged.size > 0) {
        // Sort and deduplicate each channel's timeline
        for (const [key, list] of merged.entries()) {
          list.sort((a, b) => a.start - b.start);
          const deduped: EpgProgram[] = [];
          for (const item of list) {
            const prev = deduped[deduped.length - 1];
            if (prev && Math.abs(prev.start - item.start) < 60_000 && prev.title === item.title) {
              continue;
            }
            if (prev && Math.abs(prev.start - item.start) < 60_000) {
              // Prefer earlier source entry
              continue;
            }
            deduped.push(item);
          }
          merged.set(key, deduped);
        }
        this.programsByKey = merged;
        this.dateKey = todayKey;
        this.urlsHash = urlsHash;
        this.updatedAt = Date.now();
        this.lastError = errors.length > 0 && errors.length === urls.length ? errors.join('; ') : null;
        this.saveToDisk(todayKey, urlsHash);
      } else if (errors.length > 0) {
        this.lastError = errors.join('; ');
      }
    })().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  private lookupPrograms(candidates: Array<string | undefined>): EpgProgram[] {
    for (const raw of candidates) {
      if (!raw) continue;
      const key = normalizeIptvChannelKey(raw);
      if (!key) continue;
      const hit = this.programsByKey.get(key);
      if (hit && hit.length > 0) return hit;
    }
    return [];
  }

  getChannelNowNext(
    channel: { id: string; name: string; tvgId?: string; tvgName?: string },
    now = Date.now(),
  ): { currentProgram?: EpgProgram; nextProgram?: EpgProgram } {
    const list = this.lookupPrograms([channel.id, channel.tvgId, channel.tvgName, channel.name]);
    if (list.length === 0) return {};

    let currentIdx = -1;
    for (let i = 0; i < list.length; i++) {
      if (list[i].start <= now && list[i].end > now) {
        currentIdx = i;
        break;
      }
    }
    if (currentIdx >= 0) {
      return {
        currentProgram: list[currentIdx],
        nextProgram: list[currentIdx + 1],
      };
    }

    // If gap between programs, find the soonest upcoming program
    const nextIdx = list.findIndex(p => p.start > now);
    if (nextIdx >= 0) {
      return {
        nextProgram: list[nextIdx],
      };
    }
    return {};
  }

  async getChannelSchedule(
    channel: { id: string; name: string; tvgId?: string; tvgName?: string },
    epgUrls: string[],
  ): Promise<EpgProgram[]> {
    await this.ensureLoaded(epgUrls).catch(() => {});
    const list = this.lookupPrograms([channel.id, channel.tvgId, channel.tvgName, channel.name]);
    if (list.length > 0) {
      return list;
    }

    // Lightweight DIYP JSON fallback for single-channel view
    const queryName = (channel.tvgName || channel.name).replace(/\s+/g, '').slice(0, 32);
    if (!queryName) return [];
    const dateKey = formatDateKeyCst();
    const cacheKey = `${dateKey}:${queryName}`;
    const cached = this.diypCache.get(cacheKey);
    if (cached && Date.now() - cached.at < 30 * 60_000) {
      return cached.programs;
    }

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 5_000);
      const url = `${DIYP_FALLBACK_ENDPOINT}?ch=${encodeURIComponent(queryName)}&date=${dateKey}`;
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': 'Mozilla/5.0' },
      });
      clearTimeout(timer);
      if (!res.ok) return [];
      const data = (await res.json()) as {
        date?: string;
        epg_data?: Array<{ start?: string; end?: string; title?: string; desc?: string }>;
      };
      const items = Array.isArray(data.epg_data) ? data.epg_data : [];
      const dayStr = (data.date || dateKey).replace(/-/g, '');
      const programs: EpgProgram[] = [];
      for (const item of items) {
        if (!item.start || !item.title) continue;
        const startStr = `${dayStr}${item.start.replace(':', '')}00 +0800`;
        const endRaw = item.end ? `${dayStr}${item.end.replace(':', '')}00 +0800` : '';
        const start = parseXmltvTime(startStr);
        let end = endRaw ? parseXmltvTime(endRaw) : start + 3600_000;
        if (end <= start) end += 24 * 3600_000;
        if (!start) continue;
        programs.push({
          channelId: channel.id,
          title: item.title.trim(),
          ...(item.desc ? { desc: item.desc.trim() } : {}),
          start,
          end,
        });
      }
      this.diypCache.set(cacheKey, { at: Date.now(), programs });
      if (this.diypCache.size > 150) {
        const oldestKey = this.diypCache.keys().next().value;
        if (oldestKey) this.diypCache.delete(oldestKey);
      }
      return programs;
    } catch {
      return [];
    }
  }
}

export const epgService = new EpgService();
