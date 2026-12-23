import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import net from 'node:net';
import zlib from 'node:zlib';
import type { TMDBMediaType } from '../types.js';
import { signResourceToken } from './auth.js';
import { tmdbService } from './tmdb.js';

export type SubtitleProviderId = 'all' | 'xunlei' | 'opensubtitles';
export type SubtitleLangFilter = 'all' | 'zh-Hans' | 'zh-Hant' | 'bilingual' | 'en';
export type SubtitleLangCode = 'zh-Hans' | 'zh-Hant' | 'bilingual' | 'en' | 'other';
export type SubtitleFormat = 'srt' | 'ass' | 'ssa' | 'vtt';

export interface OnlineSubtitleItem {
  id: string;
  provider: 'xunlei' | 'opensubtitles';
  providerName: string;
  title: string;
  fileName: string;
  format: SubtitleFormat;
  language: string;
  langCode: SubtitleLangCode;
  downloadUrl: string;
  proxyUrl: string;
  downloads?: number;
  rating?: number;
  durationMs?: number;
  releaseInfo?: string;
  score: number;
}

export interface OnlineSubtitleSearchParams {
  keyword?: string;
  title?: string;
  originalTitle?: string;
  fileName?: string;
  season?: number;
  episode?: number;
  tmdbId?: number;
  mediaType?: TMDBMediaType;
  imdbId?: string;
  provider?: SubtitleProviderId;
  lang?: SubtitleLangFilter;
}

export interface OnlineSubtitleSearchResult {
  items: OnlineSubtitleItem[];
  providers: Array<{
    id: 'xunlei' | 'opensubtitles';
    name: string;
    count: number;
    ok: boolean;
    error?: string;
  }>;
  resolvedImdbId?: string;
}

export interface DownloadedSubtitlePayload {
  text: string;
  format: SubtitleFormat;
  contentType: string;
  fileName: string;
}

const SUPPORTED_FORMATS = new Set<SubtitleFormat>(['srt', 'ass', 'ssa', 'vtt']);
const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024;
const SEARCH_TIMEOUT_MS = 8500;
const DOWNLOAD_TIMEOUT_MS = 12000;

interface CacheEntry<T> {
  value: T;
  expiresAt: number;
}

const downloadCache = new Map<string, CacheEntry<DownloadedSubtitlePayload>>();
const MAX_DOWNLOAD_CACHE = 64;
const DOWNLOAD_CACHE_TTL_MS = 30 * 60 * 1000;

function isPrivateIpAddress(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const norm = ip.toLowerCase();
    if (norm === '::1' || norm === '::' || norm.startsWith('fe80:') || norm.startsWith('fc') || norm.startsWith('fd')) {
      return true;
    }
    const mapped = norm.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return isPrivateIpAddress(mapped[1]);
    return false;
  }
  return true;
}

async function assertSafeSubtitleUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('无效的字幕链接');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('仅支持 http/https 字幕链接');
  }
  const host = parsed.hostname.toLowerCase();
  if (!host || host === 'localhost' || host.endsWith('.local') || host.endsWith('.internal')) {
    throw new Error('禁止访问内网字幕地址');
  }
  if (net.isIP(host)) {
    if (isPrivateIpAddress(host)) throw new Error('禁止访问内网 IP 地址');
    return parsed;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    if (records.length === 0) throw new Error('域名解析失败');
    for (const rec of records) {
      if (isPrivateIpAddress(rec.address)) {
        throw new Error('禁止访问内网目标地址');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('禁止')) throw err;
    throw new Error('字幕域名无法解析');
  }
  return parsed;
}

function normalizeFormat(raw?: string, fileName?: string, url?: string): SubtitleFormat | null {
  const candidates = [
    raw,
    fileName?.split('.').pop(),
    url?.split('?')[0].replace(/\.gz$/i, '').split('.').pop(),
  ];
  for (const c of candidates) {
    const clean = (c || '').trim().toLowerCase().replace(/^\./, '');
    if (SUPPORTED_FORMATS.has(clean as SubtitleFormat)) {
      return clean as SubtitleFormat;
    }
  }
  return null;
}

function detectLanguage(
  rawLangs: string[],
  textHint: string,
): { langCode: SubtitleLangCode; language: string } {
  const joined = [...rawLangs, textHint].join(' ').toLowerCase();

  const isBilingual =
    /双语|雙語|中英|简英|繁英|chs[.&_\-\s]*eng|cht[.&_\-\s]*eng|eng[.&_\-\s]*chs|bilingual|\bzhe\b/.test(
      joined,
    );
  if (isBilingual) {
    return { langCode: 'bilingual', language: '中英双语' };
  }

  const hasHant = /繁体|繁體|\bcht\b|big5|zh-tw|zh-hk|\bzht\b|traditional/.test(joined);
  const hasHans = /简体|簡體|\bchs\b|\bgb\b|gbk|zh-cn|\bchi\b|\bzho\b|simplified|中字|中文/.test(
    joined,
  );
  if (hasHans && hasHant) {
    return { langCode: 'zh-Hans', language: '简繁中文' };
  }
  if (hasHant) {
    return { langCode: 'zh-Hant', language: '繁体中文' };
  }
  if (hasHans) {
    return { langCode: 'zh-Hans', language: '简体中文' };
  }
  if (/英文|英语|\beng\b|\ben\b|english/.test(joined)) {
    return { langCode: 'en', language: '英文' };
  }
  return { langCode: 'other', language: rawLangs[0] || '其他' };
}

function formatSeasonEpisodeTag(season?: number, episode?: number): string {
  if (!episode || episode <= 0) return '';
  const s = season && season > 0 ? season : 1;
  return `S${String(s).padStart(2, '0')}E${String(episode).padStart(2, '0')}`;
}

function extractEpisodeNumberFromText(text: string): { season?: number; episode?: number } {
  const sxe = text.match(/S(\d{1,2})\s*E(\d{1,3})/i);
  if (sxe) {
    return { season: Number(sxe[1]), episode: Number(sxe[2]) };
  }
  const ep = text.match(/(?:EP?|第)\s*0*(\d{1,3})(?:\s*[集话話]|(?![0-9pP]))/i);
  if (ep) {
    return { episode: Number(ep[1]) };
  }
  return {};
}

function extractReleaseTokens(text?: string): string[] {
  if (!text) return [];
  const tokens = text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(t => t.length >= 3 && !/^(mkv|mp4|avi|srt|ass|vtt|the|and|1080p|2160p|720p)$/.test(t));
  return [...new Set(tokens)];
}

function scoreSubtitleCandidate(
  item: Omit<OnlineSubtitleItem, 'score'>,
  params: OnlineSubtitleSearchParams,
): number {
  let score = 0;

  // Language preference: bilingual > zh-Hans > zh-Hant > en > other
  switch (item.langCode) {
    case 'bilingual':
      score += 42;
      break;
    case 'zh-Hans':
      score += 38;
      break;
    case 'zh-Hant':
      score += 30;
      break;
    case 'en':
      score += 12;
      break;
    default:
      score += 4;
  }

  // Format preference: ASS keeps typesetting, SRT is universally clean
  if (item.format === 'ass' || item.format === 'ssa') {
    score += 4;
  } else if (item.format === 'srt') {
    score += 2;
  }

  const combinedText = `${item.title} ${item.fileName} ${item.releaseInfo || ''}`;

  // Episode matching
  if (params.episode && params.episode > 0) {
    const parsed = extractEpisodeNumberFromText(combinedText);
    if (parsed.episode !== undefined) {
      if (parsed.episode === params.episode) {
        score += 45;
        if (params.season && parsed.season && parsed.season === params.season) {
          score += 12;
        }
      } else {
        score -= 45;
      }
    }
  }

  // Release / filename token overlap
  const targetTokens = extractReleaseTokens(params.fileName || params.keyword);
  if (targetTokens.length > 0) {
    const low = combinedText.toLowerCase();
    let matched = 0;
    for (const tok of targetTokens) {
      if (low.includes(tok)) matched += 1;
    }
    score += Math.min(20, matched * 4);
  }

  // Popularity bonus (OpenSubtitles download count)
  if (item.downloads && item.downloads > 0) {
    score += Math.min(12, Math.round(Math.log10(item.downloads + 1) * 3));
  }

  return score;
}

function buildProxyUrl(downloadUrl: string, format: SubtitleFormat, fileName: string, langCode: SubtitleLangCode): string {
  const sp = new URLSearchParams({
    url: downloadUrl,
    format,
    name: fileName.slice(0, 120),
    lang: langCode,
  });
  const exp = Math.floor(Date.now() / 1000) + 24 * 3600;
  const sig = signResourceToken('subtitle', downloadUrl, exp);
  if (sig) {
    sp.set('exp', String(exp));
    sp.set('sig', sig);
  }
  return `/api/subtitles/download?${sp.toString()}`;
}

function makeItemId(provider: string, url: string): string {
  return `${provider}_${crypto.createHash('sha1').update(url).digest('hex').slice(0, 12)}`;
}

async function fetchJsonWithTimeout<T>(
  url: string,
  headers: Record<string, string>,
  timeoutMs = SEARCH_TIMEOUT_MS,
): Promise<T> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers,
      signal: ctrl.signal,
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return (await res.json()) as T;
  } finally {
    clearTimeout(timer);
  }
}

interface XunleiSubRow {
  gcid?: string;
  cid?: string;
  url?: string;
  ext?: string;
  name?: string;
  simple_name?: string;
  extra_name?: string;
  duration?: number;
  languages?: string[];
  score?: number;
}

interface XunleiSubResponse {
  code?: number;
  data?: XunleiSubRow[];
}

async function searchXunlei(
  params: OnlineSubtitleSearchParams,
): Promise<OnlineSubtitleItem[]> {
  const queries: string[] = [];
  const pushQuery = (q?: string) => {
    const clean = (q || '').trim();
    if (!clean) return;
    if (!queries.some(x => x.toLowerCase() === clean.toLowerCase())) {
      queries.push(clean);
    }
  };

  const seTag = formatSeasonEpisodeTag(params.season, params.episode);
  if (params.keyword?.trim()) {
    pushQuery(params.keyword);
    if (seTag && !/S\d{1,2}E\d{1,3}/i.test(params.keyword)) {
      pushQuery(`${params.keyword.trim()} ${seTag}`);
    }
  } else {
    pushQuery(params.fileName);
    if (params.title) {
      pushQuery(seTag ? `${params.title} ${seTag}` : params.title);
    }
    if (params.originalTitle && params.originalTitle !== params.title) {
      pushQuery(seTag ? `${params.originalTitle} ${seTag}` : params.originalTitle);
    }
  }

  const effectiveQueries = queries.slice(0, 3);
  if (effectiveQueries.length === 0) return [];

  const responses = await Promise.allSettled(
    effectiveQueries.map(q => {
      const apiUrl = `https://api-shoulei-ssl.xunlei.com/oracle/subtitle?name=${encodeURIComponent(q)}`;
      return fetchJsonWithTimeout<XunleiSubResponse>(apiUrl, {
        Accept: 'application/json',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) CineBox/1.0',
      });
    }),
  );

  const seen = new Set<string>();
  const results: OnlineSubtitleItem[] = [];
  let hadSuccess = false;
  let lastError: unknown = null;

  for (const r of responses) {
    if (r.status === 'rejected') {
      lastError = r.reason;
      continue;
    }
    hadSuccess = true;
    const rows = Array.isArray(r.value?.data) ? r.value.data : [];
    for (const row of rows) {
      const downloadUrl = (row.url || '').trim();
      if (!downloadUrl || seen.has(downloadUrl)) continue;
      const rawName = (row.name || row.simple_name || '').trim();
      const format = normalizeFormat(row.ext, rawName, downloadUrl);
      if (!format) continue;

      seen.add(downloadUrl);
      const langs = Array.isArray(row.languages) ? row.languages : [];
      const title = (row.simple_name || rawName || '迅雷字幕').trim();
      const fileName = rawName || `${title}.${format}`;
      const { langCode, language } = detectLanguage(langs, `${title} ${fileName}`);

      const baseItem: Omit<OnlineSubtitleItem, 'score'> = {
        id: makeItemId('xunlei', downloadUrl),
        provider: 'xunlei',
        providerName: '迅雷字幕库',
        title,
        fileName,
        format,
        language,
        langCode,
        downloadUrl,
        proxyUrl: buildProxyUrl(downloadUrl, format, fileName, langCode),
        durationMs: typeof row.duration === 'number' && row.duration > 0 ? row.duration : undefined,
        releaseInfo: row.extra_name ? `${fileName} ${row.extra_name}`.trim() : fileName,
      };
      results.push({
        ...baseItem,
        score: scoreSubtitleCandidate(baseItem, params),
      });
    }
  }

  if (!hadSuccess && lastError) {
    throw lastError;
  }

  return results;
}

interface OpenSubtitlesRow {
  IDSubtitleFile?: string;
  SubFileName?: string;
  SubFormat?: string;
  SubLanguageID?: string;
  LanguageName?: string;
  SubDownloadLink?: string;
  SubDownloadsCnt?: string | number;
  SubRating?: string | number;
  MovieReleaseName?: string;
  InfoReleaseGroup?: string;
}

function buildOpenSubtitlesUrl(opts: {
  imdbId?: string;
  query?: string;
  season?: number;
  episode?: number;
  subLanguageId?: string;
}): string | null {
  // OpenSubtitles legacy REST requires path segments in strict alphabetical order by key!
  const segments: Array<[string, string]> = [];
  if (opts.episode && opts.episode > 0) {
    segments.push(['episode', String(opts.episode)]);
  }
  if (opts.imdbId) {
    const numeric = opts.imdbId.replace(/^tt/i, '').replace(/\D/g, '');
    if (numeric) {
      segments.push(['imdbid', numeric.padStart(7, '0')]);
    }
  }
  if (!opts.imdbId && opts.query) {
    const clean = opts.query
      .replace(/[\\/]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
    if (clean) {
      segments.push(['query', encodeURIComponent(clean)]);
    }
  }
  if (opts.season && opts.season > 0) {
    segments.push(['season', String(opts.season)]);
  }
  if (opts.subLanguageId) {
    segments.push(['sublanguageid', opts.subLanguageId]);
  }
  if (!segments.some(([k]) => k === 'imdbid' || k === 'query')) {
    return null;
  }
  segments.sort(([a], [b]) => a.localeCompare(b));
  return `https://rest.opensubtitles.org/search/${segments.map(([k, v]) => `${k}-${v}`).join('/')}`;
}

async function searchOpenSubtitles(
  params: OnlineSubtitleSearchParams,
  resolvedImdbId?: string,
): Promise<OnlineSubtitleItem[]> {
  const langCodes: string[] = [];
  if (params.lang === 'zh-Hans') {
    langCodes.push('chi', 'zhe');
  } else if (params.lang === 'zh-Hant') {
    langCodes.push('zht', 'zhe');
  } else if (params.lang === 'bilingual') {
    langCodes.push('zhe', 'chi', 'zht');
  } else if (params.lang === 'en') {
    langCodes.push('eng');
  } else {
    langCodes.push('chi', 'zht', 'zhe', 'eng');
  }

  const isManualKeyword = Boolean(params.keyword?.trim());
  const useImdb = !isManualKeyword && Boolean(resolvedImdbId);
  const queryText = (params.keyword || params.originalTitle || params.title || '').trim();

  const urls = langCodes
    .map(lang =>
      buildOpenSubtitlesUrl({
        imdbId: useImdb ? resolvedImdbId : undefined,
        query: useImdb ? undefined : queryText,
        season: params.season,
        episode: params.episode,
        subLanguageId: lang,
      }),
    )
    .filter((u): u is string => Boolean(u));

  if (urls.length === 0) return [];

  const responses = await Promise.allSettled(
    urls.map(u =>
      fetchJsonWithTimeout<OpenSubtitlesRow[]>(u, {
        Accept: 'application/json',
        'User-Agent': 'VLSub 0.11.1',
      }),
    ),
  );

  const seen = new Set<string>();
  const results: OnlineSubtitleItem[] = [];
  let hadSuccess = false;
  let lastError: unknown = null;

  for (const r of responses) {
    if (r.status === 'rejected') {
      lastError = r.reason;
      continue;
    }
    hadSuccess = true;
    const rows = Array.isArray(r.value) ? r.value : [];
    for (const row of rows.slice(0, 25)) {
      const downloadUrl = (row.SubDownloadLink || '').trim();
      if (!downloadUrl || seen.has(downloadUrl)) continue;
      const fileName = (row.SubFileName || '').trim();
      const format = normalizeFormat(row.SubFormat, fileName, downloadUrl);
      if (!format) continue;

      seen.add(downloadUrl);
      const rawLang = (row.SubLanguageID || '').toLowerCase();
      const langHints = [rawLang, row.LanguageName || ''];
      const { langCode, language } = detectLanguage(
        langHints,
        `${fileName} ${row.MovieReleaseName || ''}`,
      );
      const downloads = Number(row.SubDownloadsCnt);
      const rating = Number(row.SubRating);

      const baseItem: Omit<OnlineSubtitleItem, 'score'> = {
        id: makeItemId('opensubtitles', downloadUrl),
        provider: 'opensubtitles',
        providerName: 'OpenSubtitles',
        title: fileName || row.MovieReleaseName || 'OpenSubtitles 字幕',
        fileName: fileName || `subtitle.${format}`,
        format,
        language,
        langCode,
        downloadUrl,
        proxyUrl: buildProxyUrl(downloadUrl, format, fileName || `subtitle.${format}`, langCode),
        downloads: Number.isFinite(downloads) && downloads > 0 ? downloads : undefined,
        rating: Number.isFinite(rating) && rating > 0 ? rating : undefined,
        releaseInfo: row.MovieReleaseName || row.InfoReleaseGroup || undefined,
      };
      results.push({
        ...baseItem,
        score: scoreSubtitleCandidate(baseItem, params),
      });
    }
  }

  if (!hadSuccess && lastError) {
    throw lastError;
  }

  return results;
}

function countReplacementChars(s: string): number {
  let count = 0;
  for (let i = 0; i < s.length; i += 1) {
    if (s.charCodeAt(i) === 0xfffd) count += 1;
  }
  return count;
}

function decodeSubtitleBytesToUtf8(buf: Buffer, langHint?: string): string {
  // 1. BOM checks
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) {
    return new TextDecoder('utf-8').decode(buf.subarray(3));
  }
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(buf.subarray(2));
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(buf.subarray(2));
  }

  // 2. Strict UTF-8 check
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    // Fallback to CJK legacy encodings (GB18030 / Big5)
  }

  const preferBig5 = langHint === 'zh-Hant';
  const tryDecode = (enc: string): string | null => {
    try {
      return new TextDecoder(enc, { fatal: false }).decode(buf);
    } catch {
      return null;
    }
  };

  const gb = tryDecode('gb18030');
  const big5 = tryDecode('big5');
  if (gb && big5) {
    const gbBad = countReplacementChars(gb);
    const big5Bad = countReplacementChars(big5);
    if (preferBig5 && big5Bad <= gbBad) return big5;
    if (gbBad <= big5Bad) return gb;
    return big5;
  }
  return gb || big5 || new TextDecoder('utf-8', { fatal: false }).decode(buf);
}

function contentTypeForFormat(format: SubtitleFormat): string {
  switch (format) {
    case 'vtt':
      return 'text/vtt; charset=utf-8';
    case 'ass':
    case 'ssa':
      return 'text/x-ssa; charset=utf-8';
    default:
      return 'text/plain; charset=utf-8';
  }
}

function pruneDownloadCache() {
  const now = Date.now();
  for (const [k, entry] of downloadCache.entries()) {
    if (entry.expiresAt <= now) downloadCache.delete(k);
  }
  while (downloadCache.size >= MAX_DOWNLOAD_CACHE) {
    const firstKey = downloadCache.keys().next().value;
    if (!firstKey) break;
    downloadCache.delete(firstKey);
  }
}

class SubtitleService {
  async search(params: OnlineSubtitleSearchParams): Promise<OnlineSubtitleSearchResult> {
    const provider = params.provider || 'all';
    const langFilter = params.lang || 'all';

    let resolvedImdbId = params.imdbId?.trim() || undefined;
    if (
      !resolvedImdbId &&
      !params.keyword?.trim() &&
      params.tmdbId &&
      params.tmdbId > 0 &&
      (params.mediaType === 'movie' || params.mediaType === 'tv') &&
      (provider === 'all' || provider === 'opensubtitles')
    ) {
      resolvedImdbId = await tmdbService
        .getExternalImdbId(params.mediaType, params.tmdbId)
        .catch(() => undefined);
    }

    const tasks: Array<
      Promise<{
        id: 'xunlei' | 'opensubtitles';
        name: string;
        items: OnlineSubtitleItem[];
        ok: boolean;
        error?: string;
      }>
    > = [];

    if (provider === 'all' || provider === 'xunlei') {
      tasks.push(
        searchXunlei(params)
          .then(items => ({
            id: 'xunlei' as const,
            name: '迅雷字幕库',
            items,
            ok: true,
          }))
          .catch(err => ({
            id: 'xunlei' as const,
            name: '迅雷字幕库',
            items: [],
            ok: false,
            error: err instanceof Error ? err.message : '搜索失败',
          })),
      );
    }

    if (provider === 'all' || provider === 'opensubtitles') {
      tasks.push(
        searchOpenSubtitles(params, resolvedImdbId)
          .then(items => ({
            id: 'opensubtitles' as const,
            name: 'OpenSubtitles',
            items,
            ok: true,
          }))
          .catch(err => ({
            id: 'opensubtitles' as const,
            name: 'OpenSubtitles',
            items: [],
            ok: false,
            error: err instanceof Error ? err.message : '搜索失败',
          })),
      );
    }

    const settled = await Promise.all(tasks);
    const merged: OnlineSubtitleItem[] = [];
    const seenUrls = new Set<string>();

    for (const group of settled) {
      for (const item of group.items) {
        if (seenUrls.has(item.downloadUrl)) continue;
        seenUrls.add(item.downloadUrl);
        if (langFilter !== 'all' && item.langCode !== langFilter) {
          // Bilingual matches zh-Hans / zh-Hant / en queries too
          if (!(item.langCode === 'bilingual' && (langFilter === 'zh-Hans' || langFilter === 'zh-Hant'))) {
            continue;
          }
        }
        merged.push(item);
      }
    }

    merged.sort((a, b) => b.score - a.score || (b.downloads ?? 0) - (a.downloads ?? 0));

    return {
      items: merged.slice(0, 60),
      providers: settled.map(g => ({
        id: g.id,
        name: g.name,
        count: g.items.length,
        ok: g.ok,
        error: g.error,
      })),
      resolvedImdbId,
    };
  }

  async download(opts: {
    url: string;
    format?: string;
    fileName?: string;
    lang?: string;
  }): Promise<DownloadedSubtitlePayload> {
    const cleanUrl = opts.url.trim();
    const cacheKey = `${cleanUrl}|${opts.format || ''}|${opts.lang || ''}`;
    const cached = downloadCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }

    await assertSafeSubtitleUrl(cleanUrl);

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), DOWNLOAD_TIMEOUT_MS);

    let currentUrl = cleanUrl;
    let res: Response | null = null;
    try {
      for (let hop = 0; hop < 4; hop += 1) {
        res = await fetch(currentUrl, {
          method: 'GET',
          headers: {
            'User-Agent': 'VLSub 0.11.1',
            Accept: '*/*',
          },
          redirect: 'manual',
          signal: ctrl.signal,
        });
        if (res.status >= 300 && res.status < 400) {
          const loc = res.headers.get('location');
          if (!loc) break;
          const next = new URL(loc, currentUrl).toString();
          await assertSafeSubtitleUrl(next);
          currentUrl = next;
          continue;
        }
        break;
      }

      if (!res || !res.ok) {
        throw new Error(`字幕下载失败 (HTTP ${res?.status ?? 0})`);
      }

      const contentLength = Number(res.headers.get('content-length') || '0');
      if (contentLength > MAX_SUBTITLE_BYTES) {
        throw new Error('字幕文件过大');
      }

      const arrayBuf = await res.arrayBuffer();
      if (arrayBuf.byteLength > MAX_SUBTITLE_BYTES) {
        throw new Error('字幕文件过大');
      }

      let rawBuf: Buffer = Buffer.from(arrayBuf);
      const isGzip =
        (rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b) ||
        /\.gz(\?|$)/i.test(currentUrl);
      if (isGzip) {
        try {
          rawBuf = zlib.gunzipSync(rawBuf);
        } catch {
          // If server already transparently decompressed, keep rawBuf
        }
      }

      let text = decodeSubtitleBytesToUtf8(rawBuf, opts.lang);
      text = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

      // Infer actual format from content when needed
      let format = normalizeFormat(opts.format, opts.fileName, cleanUrl) || 'srt';
      const head = text.slice(0, 400);
      if (/^WEBVTT/i.test(head.trimStart())) {
        format = 'vtt';
      } else if (/\[Script Info\]/i.test(head) || /\[V4\+?\s*Styles\]/i.test(head)) {
        format = 'ass';
      }

      const safeBaseName = (opts.fileName || `subtitle.${format}`)
        .replace(/[\r\n"\\/]+/g, '_')
        .slice(0, 120);
      const finalFileName = safeBaseName.toLowerCase().endsWith(`.${format}`)
        ? safeBaseName
        : `${safeBaseName}.${format}`;

      const payload: DownloadedSubtitlePayload = {
        text,
        format,
        contentType: contentTypeForFormat(format),
        fileName: finalFileName,
      };

      pruneDownloadCache();
      downloadCache.set(cacheKey, {
        value: payload,
        expiresAt: Date.now() + DOWNLOAD_CACHE_TTL_MS,
      });

      return payload;
    } finally {
      clearTimeout(timer);
    }
  }
}

export const subtitleService = new SubtitleService();
