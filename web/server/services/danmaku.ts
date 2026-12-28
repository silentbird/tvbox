import type { DanmakuItem, DanmakuShowBinding, TMDBMediaType } from '../types.js';
import { catNodeRuntime } from './catnode.js';
import { fetchWithSafeRedirects } from './proxy.js';
import { store } from './store.js';

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
// 与 Android DanmakuApi.java 保持一致的公共弹幕兜底服务
const FALLBACK_PUBLIC_API = 'https://logvardanmu.konfan.cn';
const MAX_DANMAKU_ITEMS = 12000;
const MIN_AUTO_ACCEPT_SCORE = 260;
const HIGH_CONFIDENCE_SCORE = 560;
const MAX_RETURNED_CANDIDATES = 16;

export interface DanmakuProviderInfo {
  id: string;
  name: string;
  type: 'auto' | 'builtin' | 'public' | 'custom';
  available: boolean;
  enabled: boolean;
  apiBase?: string;
}

export interface DanmakuSearchAnime {
  animeId: string;
  animeTitle: string;
  typeDescription?: string;
  providerId: string;
  providerLabel: string;
  episodes: Array<{
    episodeId: string;
    episodeTitle: string;
  }>;
}

export interface DanmakuCandidate {
  id: string;
  providerId: string;
  providerLabel: string;
  animeId: string;
  animeTitle: string;
  episodeId: string;
  episodeTitle: string;
  typeDescription?: string;
  score: number;
  rawScore: number;
  reasons: string[];
  fromBinding?: boolean;
}

export interface DanmakuAutoMatchInput {
  title: string;
  mgtvVideo?: string;
  episode?: string;
  episodeTitle?: string;
  tmdbTitle?: string;
  originalTitle?: string;
  year?: string;
  season?: number;
  episodeNumber?: number;
  mediaType?: TMDBMediaType;
  episodeCount?: number;
  bindingKey?: string;
  sourceId?: string;
  ignoreBinding?: boolean;
}

export interface DanmakuAutoMatchResult {
  items: DanmakuItem[];
  sourceLabel: string | null;
  activeCandidateId: string | null;
  matchedProviderId: string | null;
  matchedAnimeId: string | null;
  matchedAnimeTitle: string | null;
  usedBinding: boolean;
  candidates: DanmakuCandidate[];
  notice?: string | null;
}

interface ResolvedProvider {
  id: string;
  label: string;
  base: string;
  allowLocal: boolean;
}

interface ParsedTarget {
  rawTitle: string;
  rawEpisode: string;
  episodeTitle: string;
  targetTitles: string[];
  searchKeywords: string[];
  year: number | null;
  season: number | null;
  episodeNumber: number | null;
  airDate: string | null;
  partSuffix: string | null;
  specialTag: string | null;
  isSpecialEpisode: boolean;
  isVarietyEpisode: boolean;
  preferCantonese: boolean;
  isMovie: boolean;
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  〇: 0,
  一: 1,
  二: 2,
  两: 2,
  兩: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const ROMAN_SEASON: Record<string, number> = {
  II: 2,
  III: 3,
  IV: 4,
  V: 5,
  VI: 6,
  Ⅱ: 2,
  Ⅲ: 3,
  Ⅳ: 4,
  Ⅴ: 5,
  Ⅵ: 6,
};

const JUNK_EPISODE_RE =
  /预告|預告|花絮|片花|彩蛋|抢先|搶先|特辑|特輯|采访|采訪|幕后|幕後|看点|看點|先导|先導|宣发|宣传|宣傳|主题曲|主題曲|片尾曲|片头曲|插曲|\b(?:pv|cm|mv|ncop|nced|teaser|trailer)\b/i;

const SPECIAL_EPISODE_RE =
  /预告|預告|花絮|片花|彩蛋|加更|纯享|純享|特辑|特輯|特别篇|特別篇|番外|先导|先導|超前|未播|衍生|陪看|抢先|搶先|vlog|\b(?:sp|ova|oad|pv)\b/i;

const SPECIAL_TAG_PATTERNS: Array<{ tag: string; re: RegExp }> = [
  { tag: '还有加更', re: /还有加更|再加更/ },
  { tag: '加更', re: /加更/ },
  { tag: '纯享', re: /纯享|純享/ },
  { tag: '先导', re: /先导|先導/ },
  { tag: '超前', re: /超前/ },
  { tag: '陪看', re: /陪看/ },
  { tag: '未播', re: /未播/ },
  { tag: '番外', re: /番外/ },
  { tag: '特别篇', re: /特别篇|特別篇|\bsp\b/i },
  { tag: '特辑', re: /特辑|特輯/ },
  { tag: '衍生', re: /衍生/ },
  { tag: 'vlog', re: /\bvlog\b/i },
  { tag: '花絮', re: /花絮|片花|幕后|幕後/ },
  { tag: '预告', re: /预告|預告|\b(?:pv|teaser|trailer)\b/i },
  { tag: '彩蛋', re: /彩蛋/ },
  { tag: '抢先', re: /抢先|搶先/ },
];

const TITLE_NOISE_RE =
  /\b(?:4k|8k|2160p|1440p|1080p|720p|480p|uhd|fhd|hd|bd|tc|ts|hdr|sdr|dv|hevc|h\.?265|h\.?264|x265|x264|web-?dl|remux|bluray|blu-ray|aac|dts|ddp|60fps|120fps)\b|国语版|國語版|粤语版|粵語版|日语版|日語版|英语版|英語版|国配|國配|中配|日配|台配|粤配|粵配|国语|國語|粤语|粵語|中字|双语|雙語|原声|原聲|未删减|未刪減|完整版|无修|無修|修复版|修復版|抢先版|搶先版|加长版|加長版|导演剪辑版|導演剪輯版|蓝光|藍光|超清|高清|标清|標清|更新至\s*\d+\s*[集期话話]?|全\s*\d+\s*[集期话話]|已完结|已完結|完结|完結|连载中|連載中/gi;

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    });
}

function mapBiliMode(rawMode: number): 0 | 1 | 2 {
  if (rawMode === 5) return 1; // 顶部
  if (rawMode === 4) return 2; // 底部
  return 0; // 滚动
}

function normalizeColor(raw: unknown): string {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
    if (/^[0-9a-fA-F]{6}$/.test(trimmed)) return `#${trimmed}`;
    const num = Number(trimmed);
    if (Number.isFinite(num) && num >= 0) {
      return `#${(Math.floor(num) & 0xffffff).toString(16).padStart(6, '0')}`;
    }
    return '#ffffff';
  }
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return `#${(Math.floor(raw) & 0xffffff).toString(16).padStart(6, '0')}`;
  }
  return '#ffffff';
}

function downsampleUniform(items: DanmakuItem[], maxItems: number): DanmakuItem[] {
  if (items.length <= maxItems) return items;
  const step = items.length / maxItems;
  const sampled: DanmakuItem[] = [];
  for (let i = 0; i < maxItems; i++) {
    sampled.push(items[Math.floor(i * step)]);
  }
  return sampled;
}

export function parseBilibiliXml(xml: string): DanmakuItem[] {
  const out: DanmakuItem[] = [];
  const regex = /<d\s+[^>]*p="([^"]+)"[^>]*>([\s\S]*?)<\/d>/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const pParts = match[1].split(',');
    const time = Number.parseFloat(pParts[0] || '0');
    const rawMode = Number.parseInt(pParts[1] || '1', 10);
    // B 站格式: time,mode,fontSize,color,... ；弹弹play 格式: time,mode,color,uid
    const rawColor = pParts.length >= 4 ? pParts[3] : pParts[2];
    const text = decodeXmlEntities(match[2]).trim();
    if (!text || !Number.isFinite(time) || time < 0) continue;
    out.push({
      text,
      time,
      mode: mapBiliMode(rawMode),
      color: normalizeColor(rawColor),
    });
  }
  out.sort((a, b) => a.time - b.time);
  return downsampleUniform(out, MAX_DANMAKU_ITEMS);
}

export function parseJsonDanmaku(raw: unknown): DanmakuItem[] {
  const out: DanmakuItem[] = [];

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    const list = Array.isArray(obj.comments)
      ? obj.comments
      : Array.isArray(obj.danmuku)
        ? obj.danmuku
        : Array.isArray(obj.data)
          ? obj.data
          : null;
    if (list) {
      return parseJsonDanmaku(list);
    }
    return [];
  }

  if (!Array.isArray(raw)) return [];

  for (const entry of raw) {
    if (Array.isArray(entry)) {
      const time = Number(entry[0]);
      const modeVal = Number(entry[1]);
      const color = normalizeColor(entry[2]);
      const text = String(entry[4] ?? entry[3] ?? '').trim();
      if (!text || !Number.isFinite(time) || time < 0) continue;
      out.push({
        text,
        time,
        mode: modeVal === 1 || modeVal === 5 ? 1 : modeVal === 2 || modeVal === 4 ? 2 : 0,
        color,
      });
    } else if (entry && typeof entry === 'object') {
      const item = entry as Record<string, unknown>;
      if (typeof item.p === 'string' && typeof item.m === 'string') {
        const parts = item.p.split(',');
        const time = Number.parseFloat(parts[0] || '0');
        const rawMode = Number.parseInt(parts[1] || '1', 10);
        const color = normalizeColor(parts[2]);
        const text = item.m.trim();
        if (!text || !Number.isFinite(time) || time < 0) continue;
        out.push({ text, time, mode: mapBiliMode(rawMode), color });
      } else {
        const text = String(item.text ?? item.content ?? item.m ?? '').trim();
        const time = Number(item.time ?? item.t ?? 0);
        const modeRaw = Number(item.mode ?? item.type ?? 0);
        const mode: 0 | 1 | 2 =
          modeRaw === 1 || modeRaw === 5 ? 1 : modeRaw === 2 || modeRaw === 4 ? 2 : 0;
        if (!text || !Number.isFinite(time) || time < 0) continue;
        out.push({ text, time, mode, color: normalizeColor(item.color) });
      }
    }
  }

  out.sort((a, b) => a.time - b.time);
  return downsampleUniform(out, MAX_DANMAKU_ITEMS);
}

function parseTextDanmaku(text: string): DanmakuItem[] {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.startsWith('<') || cleaned.includes('<d p=')) {
    return parseBilibiliXml(cleaned);
  }
  try {
    return parseJsonDanmaku(JSON.parse(cleaned));
  } catch {
    return parseBilibiliXml(cleaned);
  }
}

function parseChineseOrArabicNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
  }
  if (trimmed === '十') return 10;
  const tenIdx = trimmed.indexOf('十');
  if (tenIdx >= 0) {
    const tens = tenIdx > 0 ? CN_DIGITS[trimmed[0]] ?? 1 : 1;
    const ones = tenIdx + 1 < trimmed.length ? CN_DIGITS[trimmed[tenIdx + 1]] ?? 0 : 0;
    const n = tens * 10 + ones;
    return n > 0 ? n : null;
  }
  const single = CN_DIGITS[trimmed[0]];
  return single && single > 0 ? single : null;
}

function extractYear(text?: string): number | null {
  if (!text) return null;
  const matches = [...text.matchAll(/(?<!\d)(19[5-9]\d|20[0-3]\d)(?!\d)/g)];
  if (matches.length === 0) return null;
  const y = Number.parseInt(matches[matches.length - 1][1], 10);
  return Number.isFinite(y) ? y : null;
}

function extractSeason(text: string, allowTrailingDigit = false): number | null {
  if (!text) return null;
  const patterns: RegExp[] = [
    /第\s*([0-9一二两兩三四五六七八九十]+)\s*[季部辑輯]/,
    /season\s*0*(\d{1,2})(?!\d)/i,
    /(?<![a-z])s0*(\d{1,2})(?:\s*e\d+|\b)/i,
    /part\s*0*(\d{1,2})(?!\d)/i,
  ];
  for (const re of patterns) {
    const m = text.match(re);
    if (m?.[1]) {
      const n = parseChineseOrArabicNumber(m[1]);
      if (n !== null && n >= 1 && n <= 30) return n;
    }
  }
  const romanMatch = text.match(/(?:^|\s|[\u4e00-\u9fa5])(III|II|IV|VI|V|Ⅱ|Ⅲ|Ⅳ|Ⅴ|Ⅵ)(?:\s|$|[：:\-（(【\[])/);
  if (romanMatch?.[1] && ROMAN_SEASON[romanMatch[1]]) {
    return ROMAN_SEASON[romanMatch[1]];
  }
  if (allowTrailingDigit) {
    // 仅在剥离括号年份与杂词后，匹配紧跟中文片名末尾的 2~9（如「庆余年2」「唐朝诡事录 2」）
    const cleaned = stripBracketsAndNoise(text);
    const trailing = cleaned.match(/[\u4e00-\u9fa5]{2,}\s*([2-9])$/);
    if (trailing?.[1]) {
      const n = Number.parseInt(trailing[1], 10);
      if (n >= 2 && n <= 9) return n;
    }
  }
  return null;
}

function stripBracketsAndNoise(text: string): string {
  let out = text.trim();
  const bookMatch = out.match(/《([^》]+)》/);
  if (bookMatch?.[1] && bookMatch[1].trim().length >= 2) {
    out = out.replace(/《([^》]+)》/g, '$1');
  }
  out = out
    .replace(/[\[【(（][^\]】)）]*[\]】)）]/g, ' ')
    .replace(/「[^」]*」/g, ' ')
    .replace(TITLE_NOISE_RE, ' ')
    .replace(/(?<!\d)(19[5-9]\d|20[0-3]\d)(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return out;
}

function stripSeasonPhrases(text: string): string {
  return text
    .replace(/第\s*[0-9一二两兩三四五六七八九十]+\s*[季部辑輯]/g, ' ')
    .replace(/\bseason\s*0*\d{1,2}\b/gi, ' ')
    .replace(/(?<![a-z])s0*\d{1,2}\b/gi, ' ')
    .replace(/\bpart\s*0*\d{1,2}\b/gi, ' ')
    .replace(/(?<=[\u4e00-\u9fa5]{2,})\s*(?:III|II|IV|VI|V|Ⅱ|Ⅲ|Ⅳ|Ⅴ|Ⅵ)\s*$/u, ' ')
    .replace(/(?<=[\u4e00-\u9fa5]{2,})\s*[2-9]\s*$/u, ' ')
    .replace(/[：:·\-—_]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function normalizeEpisodeText(text: string): string {
  return text
    .toLowerCase()
    .replaceAll('期', '集')
    .replaceAll('话', '集')
    .replaceAll('話', '集')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function extractAirDate(text: string): string | null {
  const m = text.match(/(?<!\d)(20\d{2})[._\-/年]?(0[1-9]|1[0-2])[._\-/月]?(0[1-9]|[12]\d|3[01])(?!\d)/);
  if (!m) return null;
  return `${m[1]}${m[2]}${m[3]}`;
}

function getEpisodeMetaSegment(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  const colonIdx = trimmed.search(/[：:]/);
  if (colonIdx > 0) {
    const head = trimmed.slice(0, colonIdx).trim();
    if (
      /第\s*(?:\d{1,4}|[一二两兩三四五六七八九十]+)\s*[集期话話]/.test(head) ||
      extractAirDate(head) !== null ||
      JUNK_EPISODE_RE.test(head) ||
      SPECIAL_EPISODE_RE.test(head)
    ) {
      return head;
    }
  }
  return trimmed;
}

function extractSpecialTag(text: string): string | null {
  if (!text) return null;
  for (const item of SPECIAL_TAG_PATTERNS) {
    if (item.re.test(text)) return item.tag;
  }
  return null;
}

export function extractPartSuffix(text: string): string | null {
  if (!text) return null;
  // 优先匹配紧跟在「第X期/集/话」后的上/中/下，支持「第1期下：xxx」「第2期上：xxx」「第1期(下篇)」等写法
  const afterEp = text.match(
    /第\s*(?:\d{1,4}|[一二两兩三四五六七八九十百零〇]+)\s*[集期话話]\s*[（(\[【]?\s*([上中下])(?:[篇部集期版])?(?=[）)\]】(\[（【\s：:·\-_—–/|]|$)/,
  );
  if (afterEp?.[1]) return afterEp[1];

  const m = text.match(
    /(?:[（(\[【\s]|^|\d|[集期话話])([上中下])(?:[篇部集期版])?(?=[）)\]】(\[（【\s：:·\-_—–/|]|$)/,
  );
  return m?.[1] ?? null;
}

function cleanEpisodeForNum(text: string): string {
  return text
    .replace(/\.(?:mkv|mp4|avi|ts|flv|rmvb|mov|m4v|webm|iso)\s*$/i, '')
    .replace(/(?<!\d)(20\d{2})[._\-/]?(0[1-9]|1[0-2])[._\-/]?(0[1-9]|[12]\d|3[01])(?!\d)/g, ' ')
    .replace(/\b(?:2160|1440|1080|720|480|360)[pi]\b/gi, ' ')
    .replace(/\b(?:4k|8k|h\.?265|h\.?264|x265|x264|hevc|avc|av1|ddp?5\.1|aac2\.0|60fps|120fps|10bit|8bit)\b/gi, ' ')
    .replace(/(?<!\d)(19[5-9]\d|20[0-3]\d)(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractExplicitEpNum(text: string): number | null {
  if (!text) return null;
  const cleaned = cleanEpisodeForNum(text);
  const patterns: RegExp[] = [
    /第\s*0*([0-9]{1,4}|[一二两兩三四五六七八九十]+)\s*[集期话話]/,
    /(?<![a-z])s\d{1,2}\s*e0*(\d{1,4})(?!\d)/i,
    /episode\s*0*(\d{1,4})(?!\d)/i,
    /(?<![a-z])ep?\s*0*(\d{1,4})(?!\d)/i,
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (m?.[1]) {
      const n = parseChineseOrArabicNumber(m[1]);
      if (n !== null && n > 0 && n <= 2000) return n;
    }
  }
  return null;
}

function extractEpNum(text: string): number | null {
  if (!text) return null;
  const explicit = extractExplicitEpNum(text);
  if (explicit !== null) return explicit;
  const cleaned = cleanEpisodeForNum(text);
  const patterns: RegExp[] = [
    /^\s*0*(\d{1,4})\s*$/,
    /^0*(\d{1,3})(?=[\s._\-])/,
    /(?:^|[\u4e00-\u9fa5\s._\-])0*(\d{1,3})\s*$/,
  ];
  for (const re of patterns) {
    const m = cleaned.match(re);
    if (m?.[1]) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > 0 && n <= 2000) return n;
    }
  }
  return null;
}

function diceSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) {
    return a.includes(b) || b.includes(a) ? 0.6 : 0;
  }
  const bigramsA = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    bigramsA.set(bg, (bigramsA.get(bg) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const count = bigramsA.get(bg) ?? 0;
    if (count > 0) {
      overlap += 1;
      bigramsA.set(bg, count - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

export function parseAutoMatchTarget(input: DanmakuAutoMatchInput): ParsedTarget {
  const rawTitle = (input.title || '').trim();
  const rawEpisode = (input.episode || '').trim();
  const episodeTitle = (input.episodeTitle || '').trim();
  const tmdbTitle = (input.tmdbTitle || '').trim();
  const originalTitle = (input.originalTitle || '').trim();

  const year = extractYear(input.year) ?? extractYear(rawTitle) ?? extractYear(tmdbTitle);

  const explicitSeason =
    typeof input.season === 'number' && Number.isFinite(input.season) && input.season >= 1
      ? Math.floor(input.season)
      : null;
  const parsedSeason =
    extractSeason(rawTitle, true) ??
    extractSeason(tmdbTitle, true) ??
    extractSeason(rawEpisode, false);
  // 若来自 TMDB TV 且显式有 season（含第 1 季），优先用它；电影则不带季号
  const season = input.mediaType === 'movie' ? null : (explicitSeason ?? parsedSeason);

  const cleanedRaw = stripBracketsAndNoise(rawTitle);
  const cleanedRawBase = stripSeasonPhrases(cleanedRaw);
  const cleanedTmdb = tmdbTitle ? stripBracketsAndNoise(tmdbTitle) : '';
  const cleanedTmdbBase = cleanedTmdb ? stripSeasonPhrases(cleanedTmdb) : '';
  const cleanedOriginal = originalTitle ? stripBracketsAndNoise(originalTitle) : '';

  const targetTitles: string[] = [];
  const pushTarget = (t: string) => {
    const n = normalizeForMatch(t);
    if (n && !targetTitles.includes(n)) targetTitles.push(n);
  };
  if (cleanedTmdbBase) pushTarget(cleanedTmdbBase);
  if (cleanedTmdb) pushTarget(cleanedTmdb);
  if (cleanedRawBase) pushTarget(cleanedRawBase);
  if (cleanedRaw) pushTarget(cleanedRaw);
  if (cleanedOriginal) pushTarget(cleanedOriginal);

  const searchKeywords: string[] = [];
  const pushKeyword = (k: string) => {
    const trimmed = k.trim();
    if (trimmed.length >= 1 && !searchKeywords.includes(trimmed)) {
      searchKeywords.push(trimmed);
    }
  };
  // 优先用剥离季号后的标准译名搜索（能同时召回「片名2」「片名 第二季」「片名(年份)」等全部条目，再由本地打分精准选季）
  if (cleanedTmdbBase) pushKeyword(cleanedTmdbBase);
  if (cleanedRawBase) pushKeyword(cleanedRawBase);
  if (season && season > 1 && cleanedTmdbBase) pushKeyword(`${cleanedTmdbBase} 第${season}季`);
  if (cleanedTmdb) pushKeyword(cleanedTmdb);
  if (cleanedRaw) pushKeyword(cleanedRaw);
  if (cleanedOriginal && cleanedOriginal !== cleanedTmdbBase) pushKeyword(cleanedOriginal);
  // 含副标题（冒号分隔）时追加主标题作为兜底搜索词
  const colonBase = (cleanedTmdbBase || cleanedRawBase).split(/[：:]/)[0]?.trim();
  if (colonBase && colonBase.length >= 2) pushKeyword(colonBase);

  const rawEpMeta = getEpisodeMetaSegment(rawEpisode);
  const titleEpMeta = getEpisodeMetaSegment(episodeTitle);
  const airDate = extractAirDate(rawEpisode) ?? extractAirDate(episodeTitle);
  const partSuffix = extractPartSuffix(rawEpMeta) ?? extractPartSuffix(titleEpMeta);
  const specialTag = extractSpecialTag(rawEpMeta) ?? extractSpecialTag(titleEpMeta);
  const isSpecialEpisode =
    specialTag !== null || SPECIAL_EPISODE_RE.test(rawEpMeta) || SPECIAL_EPISODE_RE.test(titleEpMeta);
  const isVarietyEpisode =
    /第\s*(?:\d{1,4}|[一二两兩三四五六七八九十]+)\s*期/.test(rawEpisode) ||
    /第\s*(?:\d{1,4}|[一二两兩三四五六七八九十]+)\s*期/.test(episodeTitle) ||
    airDate !== null ||
    partSuffix !== null;
  const preferCantonese =
    /粤语|粵語/.test(rawEpisode) || /粤语|粵語/.test(episodeTitle) || /粤语|粵語/.test(rawTitle);

  const explicitEpNum =
    typeof input.episodeNumber === 'number' && Number.isFinite(input.episodeNumber) && input.episodeNumber > 0
      ? Math.floor(input.episodeNumber)
      : null;
  const explicitRawEpNum = extractExplicitEpNum(rawEpisode);
  const explicitTitleEpNum = extractExplicitEpNum(episodeTitle);
  const parsedRawEpNum = extractEpNum(rawEpisode);

  // 综艺常把「第1期上 / 第1期下 / 第1期加更」在 TMDB 中顺排为 E01 / E02 / E03：
  // 当 TMDB 分集名或综艺源集名本身带有明确的「第X期/集」时，优先采信语义期号，避免用顺序集号错配到第 2 期。
  let episodeNumber: number | null = null;
  if (input.mediaType !== 'movie') {
    if (explicitTitleEpNum !== null) {
      episodeNumber = explicitTitleEpNum;
    } else if (isVarietyEpisode && explicitRawEpNum !== null) {
      episodeNumber = explicitRawEpNum;
    } else if (isSpecialEpisode && explicitRawEpNum === null) {
      episodeNumber = null;
    } else {
      episodeNumber = explicitEpNum ?? parsedRawEpNum;
    }
  }

  const isMovie =
    input.mediaType === 'movie' ||
    (input.mediaType !== 'tv' &&
      input.episodeCount === 1 &&
      episodeNumber === null &&
      airDate === null &&
      !isSpecialEpisode &&
      !/第\s*(?:\d+|[一二两兩三四五六七八九十]+)\s*[集期话話]/.test(`${rawEpisode} ${episodeTitle}`));

  return {
    rawTitle,
    rawEpisode,
    episodeTitle,
    targetTitles,
    searchKeywords,
    year,
    season,
    episodeNumber,
    airDate,
    partSuffix,
    specialTag,
    isSpecialEpisode,
    isVarietyEpisode,
    preferCantonese,
    isMovie,
  };
}

function parseCandidateAnimeMeta(animeTitle: string, typeDescription?: string, episodeCount?: number) {
  const year = extractYear(animeTitle);
  const season = extractSeason(animeTitle, true);
  const cleanedFull = stripBracketsAndNoise(animeTitle);
  const cleanedBase = stripSeasonPhrases(cleanedFull);
  const typeText = `${typeDescription || ''} ${animeTitle}`;
  const isMovie =
    /电影|電影|剧场版|劇場版|movie/i.test(typeText) ||
    (episodeCount === 1 && !/电视剧|電視劇|剧集|劇集|综艺|綜藝|动漫|動漫|番剧|番劇/i.test(typeText));
  return {
    year,
    season,
    normFull: normalizeForMatch(cleanedFull),
    normBase: normalizeForMatch(cleanedBase || cleanedFull),
    isMovie,
  };
}

function scoreTitleMatch(targetTitles: string[], candNormBase: string, candNormFull: string): { score: number; reason: string | null } {
  let bestScore = -350;
  let bestReason: string | null = null;

  for (const target of targetTitles) {
    if (!target) continue;
    for (const cand of [candNormBase, candNormFull]) {
      if (!cand) continue;
      if (target === cand) {
        return { score: 500, reason: '片名精确' };
      }
      if (cand.includes(target) || target.includes(cand)) {
        const ratio = Math.min(cand.length, target.length) / Math.max(cand.length, target.length);
        const s = Math.round(260 + ratio * 180);
        if (s > bestScore) {
          bestScore = s;
          bestReason = ratio >= 0.7 ? '片名高度匹配' : '片名包含';
        }
        continue;
      }
      const dice = diceSimilarity(target, cand);
      const s = dice >= 0.25 ? Math.round(dice * 330) : Math.round(dice * 200) - 320;
      if (s > bestScore) {
        bestScore = s;
        bestReason = dice >= 0.6 ? '片名相似' : null;
      }
    }
  }

  return { score: bestScore, reason: bestReason };
}

function scoreSpecialAndPart(
  target: ParsedTarget,
  candPart: string | null,
  candSpecialTag: string | null,
  candIsSpecial: boolean,
): { score: number; reasons: string[]; mismatch: boolean } {
  let score = 0;
  const reasons: string[] = [];
  let mismatch = false;

  if (!target.isSpecialEpisode && candIsSpecial) {
    score -= 240;
    mismatch = true;
  } else if (target.isSpecialEpisode && !candIsSpecial) {
    score -= 220;
    mismatch = true;
  } else if (target.isSpecialEpisode && candIsSpecial) {
    if (target.specialTag && candSpecialTag) {
      if (target.specialTag === candSpecialTag) {
        score += 120;
        reasons.push(target.specialTag);
      } else if (
        target.specialTag.includes(candSpecialTag) ||
        candSpecialTag.includes(target.specialTag)
      ) {
        score += 20;
      } else {
        score -= 160;
        mismatch = true;
      }
    } else {
      score += 60;
    }
  }

  if (target.partSuffix) {
    if (candPart === target.partSuffix) {
      score += 90;
      reasons.push(`${target.partSuffix}篇`);
    } else if (candPart && candPart !== target.partSuffix) {
      score -= 200;
      mismatch = true;
    } else {
      score -= 40;
    }
  } else if (!target.isSpecialEpisode && candPart) {
    score -= 15;
  }

  return { score, reasons, mismatch };
}

function scoreEpisodeOnly(
  epTitle: string,
  target: ParsedTarget,
  candAnimeIsMovie: boolean,
  animeEpisodeCount: number,
): { score: number; reason: string | null } {
  const rawEp = target.rawEpisode;
  const reasons: string[] = [];
  let score = 0;

  const candMeta = getEpisodeMetaSegment(epTitle);
  const candSpecialTag = extractSpecialTag(candMeta);
  const candIsSpecial = candSpecialTag !== null || SPECIAL_EPISODE_RE.test(candMeta);

  // 若目标不是花絮/预告，大幅惩罚候选里的花絮/预告/彩蛋（仅检查分集前缀，避免误伤正片副标题）
  if (!target.isSpecialEpisode && JUNK_EPISODE_RE.test(candMeta)) {
    return { score: -320, reason: null };
  }

  const candNorm = normalizeEpisodeText(epTitle);
  const targetNorms = [rawEp, target.episodeTitle]
    .map(s => (s ? normalizeEpisodeText(s) : ''))
    .filter(Boolean);
  const candDate = extractAirDate(epTitle);
  const candNum = extractEpNum(epTitle);
  const candPart = extractPartSuffix(candMeta);

  if (target.isMovie) {
    if (candAnimeIsMovie || animeEpisodeCount === 1) {
      score += 180;
    }
    if (target.preferCantonese) {
      if (/粤语|粵語/.test(epTitle)) {
        score += 90;
        reasons.push('粤语匹配');
      } else if (/国语|國語|普通话|普通話/.test(epTitle)) {
        score -= 40;
      }
    } else if (/国语|國語|普通话|普通話|原声|原聲|正片|完整/.test(epTitle)) {
      score += 70;
      reasons.push('正片优先');
    } else if (/粤语|粵語/.test(epTitle)) {
      score -= 30;
    }
    if (candNorm && targetNorms.some(tn => candNorm === tn || candNorm.includes(tn))) {
      score += 80;
    }
    return { score, reason: reasons[0] ?? (candAnimeIsMovie ? '电影匹配' : null) };
  }

  if (candNorm && targetNorms.some(tn => candNorm === tn)) {
    return { score: 450, reason: '集名精确' };
  }

  if (target.airDate && candDate) {
    if (candDate === target.airDate) {
      score += 420;
      reasons.push('日期一致');
      const sp = scoreSpecialAndPart(target, candPart, candSpecialTag, candIsSpecial);
      score += sp.score;
      reasons.push(...sp.reasons);
      let epMismatch = false;
      if (target.episodeNumber !== null && candNum !== null && candNum !== target.episodeNumber) {
        score -= 220;
        epMismatch = true;
      }
      return { score, reason: sp.mismatch || epMismatch ? null : reasons.join('·') };
    }
    // 同为日期类节目但日期不对，直接降分
    score -= 220;
  }

  if (target.episodeNumber !== null) {
    if (candNum !== null) {
      if (candNum === target.episodeNumber) {
        score += 380;
        const sp = scoreSpecialAndPart(target, candPart, candSpecialTag, candIsSpecial);
        score += sp.score;
        if (!sp.mismatch) {
          const unit = target.isVarietyEpisode ? '期' : '集';
          if (target.partSuffix && candPart === target.partSuffix) {
            reasons.push(`第${target.episodeNumber}${unit}${target.partSuffix}`);
          } else if (target.specialTag && candSpecialTag === target.specialTag) {
            reasons.push(`第${target.episodeNumber}${unit}${target.specialTag}`);
          } else {
            reasons.push(`第${target.episodeNumber}${unit}`);
          }
        }
        return { score, reason: reasons[0] ?? null };
      }
      return { score: -380, reason: null };
    }
    // 目标明确有集号，候选完全无集号
    score -= 140;
  }

  if (target.isSpecialEpisode && target.specialTag && candSpecialTag) {
    if (candSpecialTag === target.specialTag) {
      score += 340;
      return { score, reason: target.specialTag };
    }
    if (candSpecialTag.includes(target.specialTag) || target.specialTag.includes(candSpecialTag)) {
      score += 180;
      return { score, reason: candSpecialTag };
    }
  }

  if (candNorm && targetNorms.length > 0 && candIsSpecial === target.isSpecialEpisode) {
    let bestRatio = 0;
    for (const tn of targetNorms) {
      if (candNorm.includes(tn) || tn.includes(candNorm)) {
        const ratio = Math.min(candNorm.length, tn.length) / Math.max(candNorm.length, tn.length);
        if (ratio > bestRatio) bestRatio = ratio;
      }
    }
    if (bestRatio >= 0.4) {
      score += Math.round(180 + bestRatio * 150);
      return { score, reason: '集名相近' };
    }
  }

  if (!rawEp && !target.episodeTitle) {
    return { score: 40, reason: null };
  }

  return { score, reason: null };
}

export function scoreCandidate(
  anime: DanmakuSearchAnime,
  ep: { episodeId: string; episodeTitle: string },
  target: ParsedTarget,
  bonus = 0,
  extraReasons: string[] = [],
  fromBinding = false,
): DanmakuCandidate {
  const reasons: string[] = [...extraReasons];
  const meta = parseCandidateAnimeMeta(anime.animeTitle, anime.typeDescription, anime.episodes.length);

  let rawScore = bonus;

  // 1. 片名相似度（绑定作品已由用户确认，跳过片名扣分）
  if (fromBinding) {
    rawScore += 550;
    if (!reasons.includes('已锁定本剧')) reasons.unshift('已锁定本剧');
  } else {
    const titleRes = scoreTitleMatch(target.targetTitles, meta.normBase, meta.normFull);
    rawScore += titleRes.score;
    if (titleRes.reason) reasons.push(titleRes.reason);

    // 2. 季号匹配
    if (!target.isMovie) {
      if (target.season !== null) {
        if (meta.season === target.season) {
          rawScore += 240;
          reasons.push(`第${target.season}季`);
        } else if (meta.season !== null && meta.season !== target.season) {
          rawScore -= 360;
        } else if (target.season === 1 && meta.season === null) {
          rawScore += 100;
        } else if (target.season > 1 && meta.season === null) {
          rawScore -= 150;
        }
      } else if (meta.season !== null && meta.season > 1) {
        rawScore -= 180;
      }
    }

    // 3. 年份匹配
    if (target.year !== null && meta.year !== null) {
      const diff = Math.abs(target.year - meta.year);
      if (diff === 0) {
        rawScore += 160;
        reasons.push('年份一致');
      } else if (diff === 1) {
        rawScore += 40;
      } else if (diff >= 3) {
        rawScore -= 180;
      }
    }

    // 4. 媒体类型匹配（电影 vs 剧集）
    if (target.isMovie) {
      if (meta.isMovie) {
        rawScore += 150;
      } else {
        rawScore -= 180;
      }
    } else if (target.episodeNumber !== null || target.airDate !== null) {
      if (!meta.isMovie) {
        rawScore += 80;
      } else {
        rawScore -= 220;
      }
    }
  }

  // 5. 分集匹配
  const epRes = scoreEpisodeOnly(ep.episodeTitle, target, meta.isMovie, anime.episodes.length);
  rawScore += epRes.score;
  if (epRes.reason && !reasons.includes(epRes.reason)) {
    reasons.push(epRes.reason);
  }

  // 映射为直观的 0~99 匹配度百分比
  const maxRef = fromBinding ? 1000 : 1200;
  const pct = Math.max(5, Math.min(99, Math.round((Math.max(0, rawScore) / maxRef) * 100)));

  return {
    id: `${anime.providerId}:${ep.episodeId}`,
    providerId: anime.providerId,
    providerLabel: anime.providerLabel,
    animeId: anime.animeId,
    animeTitle: anime.animeTitle,
    episodeId: ep.episodeId,
    episodeTitle: ep.episodeTitle,
    typeDescription: anime.typeDescription,
    score: pct,
    rawScore,
    reasons: reasons.slice(0, 4),
    fromBinding,
  };
}

class DanmakuService {
  /** 返回所有可用弹幕库（含运行态状态，供设置页与播放页弹窗选择） */
  getAvailableSources(): DanmakuProviderInfo[] {
    const settings = store.getDanmakuSettings();
    const list: DanmakuProviderInfo[] = [
      {
        id: 'auto',
        name: '自动（按优先级回退）',
        type: 'auto',
        available: true,
        enabled: true,
      },
      {
        id: 'catnode',
        name: 'CatNode 内置弹幕库',
        type: 'builtin',
        available: Boolean(catNodeRuntime.baseURL),
        enabled: true,
        apiBase: catNodeRuntime.baseURL ?? undefined,
      },
      {
        id: 'public',
        name: '公共弹幕库 (logvardanmu)',
        type: 'public',
        available: true,
        enabled: true,
        apiBase: FALLBACK_PUBLIC_API,
      },
    ];
    for (const src of settings.customSources) {
      list.push({
        id: src.id,
        name: src.name,
        type: 'custom',
        available: src.enabled,
        enabled: src.enabled,
        apiBase: src.apiBase,
      });
    }
    return list;
  }

  private getProviderById(providerId: string): ResolvedProvider | null {
    if (providerId === 'catnode') {
      if (!catNodeRuntime.baseURL) return null;
      return {
        id: 'catnode',
        label: 'CatNode 内置',
        base: catNodeRuntime.baseURL,
        allowLocal: true,
      };
    }
    if (providerId === 'public') {
      return {
        id: 'public',
        label: '公共弹幕库',
        base: FALLBACK_PUBLIC_API,
        allowLocal: false,
      };
    }
    const settings = store.getDanmakuSettings();
    const custom = settings.customSources.find(s => s.id === providerId);
    if (!custom) return null;
    return {
      id: custom.id,
      label: custom.name,
      base: custom.apiBase.replace(/\/+$/, ''),
      allowLocal: false,
    };
  }

  /** 根据所选源策略返回待尝试的弹幕提供方列表 */
  private resolveProviders(overrideSourceId?: string): ResolvedProvider[] {
    const settings = store.getDanmakuSettings();
    const effectiveId = (overrideSourceId || settings.activeSourceId || 'auto').trim();

    if (effectiveId !== 'auto') {
      const single = this.getProviderById(effectiveId);
      return single ? [single] : [];
    }

    const out: ResolvedProvider[] = [];
    const seenBases = new Set<string>();

    // 1. 已启用的自定义/备选弹幕库（按配置顺序）
    for (const src of settings.customSources) {
      if (!src.enabled) continue;
      const base = src.apiBase.replace(/\/+$/, '');
      const key = base.toLowerCase();
      if (seenBases.has(key)) continue;
      seenBases.add(key);
      out.push({
        id: src.id,
        label: src.name,
        base,
        allowLocal: false,
      });
    }

    // 2. CatNode 内置弹幕库
    if (catNodeRuntime.baseURL) {
      out.push({
        id: 'catnode',
        label: 'CatNode 内置',
        base: catNodeRuntime.baseURL,
        allowLocal: true,
      });
    }

    // 3. 公共兜底库
    if (!seenBases.has(FALLBACK_PUBLIC_API.toLowerCase())) {
      out.push({
        id: 'public',
        label: '公共弹幕库',
        base: FALLBACK_PUBLIC_API,
        allowLocal: false,
      });
    }

    return out;
  }

  async fetchFromUrl(rawUrl: string, signal?: AbortSignal): Promise<DanmakuItem[]> {
    const trimmed = rawUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      throw new Error('弹幕地址必须以 http:// 或 https:// 开头');
    }
    const { response } = await fetchWithSafeRedirects(trimmed, {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/xml, text/xml, application/json, */*' },
      timeoutMs: 15_000,
      signal,
      allowCatNodeLocal: true,
    });
    if (!response.ok) {
      throw new Error(`拉取弹幕失败 (HTTP ${response.status})`);
    }
    return parseTextDanmaku(await response.text());
  }

  private async searchOnProvider(
    provider: ResolvedProvider,
    keyword: string,
    episode?: string,
    signal?: AbortSignal,
  ): Promise<DanmakuSearchAnime[]> {
    const url = new URL(`${provider.base}/api/v2/search/episodes`);
    url.searchParams.set('anime', keyword);
    if (episode?.trim()) {
      url.searchParams.set('episode', episode.trim());
    }

    const { response } = await fetchWithSafeRedirects(url.toString(), {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
      timeoutMs: 15_000,
      signal,
      allowCatNodeLocal: provider.allowLocal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const data = (await response.json()) as {
      animes?: Array<{
        animeId?: number | string;
        animeTitle?: string;
        typeDescription?: string;
        episodes?: Array<{ episodeId?: number | string; episodeTitle?: string }>;
      }>;
    };

    return (data.animes ?? [])
      .filter(a => a.animeId != null && a.animeTitle)
      .map(a => ({
        animeId: String(a.animeId),
        animeTitle: String(a.animeTitle),
        typeDescription: a.typeDescription,
        providerId: provider.id,
        providerLabel: provider.label,
        episodes: (a.episodes ?? [])
          .filter(ep => ep.episodeId != null)
          .map(ep => ({
            episodeId: String(ep.episodeId),
            episodeTitle: String(ep.episodeTitle || `第 ${ep.episodeId} 集`),
          })),
      }));
  }

  private async fetchBangumiOnProvider(
    provider: ResolvedProvider,
    animeId: string,
    fallbackTitle: string,
    signal?: AbortSignal,
  ): Promise<DanmakuSearchAnime | null> {
    try {
      const url = `${provider.base}/api/v2/bangumi/${encodeURIComponent(animeId)}`;
      const { response } = await fetchWithSafeRedirects(url, {
        method: 'GET',
        headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json' },
        timeoutMs: 12_000,
        signal,
        allowCatNodeLocal: provider.allowLocal,
      });
      if (response.ok) {
        const data = (await response.json()) as {
          bangumi?: {
            animeId?: number | string;
            animeTitle?: string;
            typeDescription?: string;
            episodes?: Array<{ episodeId?: number | string; episodeTitle?: string }>;
          };
        };
        const b = data.bangumi;
        if (b && Array.isArray(b.episodes) && b.episodes.length > 0) {
          return {
            animeId: String(b.animeId ?? animeId),
            animeTitle: String(b.animeTitle || fallbackTitle),
            typeDescription: b.typeDescription,
            providerId: provider.id,
            providerLabel: provider.label,
            episodes: b.episodes
              .filter(ep => ep.episodeId != null)
              .map(ep => ({
                episodeId: String(ep.episodeId),
                episodeTitle: String(ep.episodeTitle || `第 ${ep.episodeId} 集`),
              })),
          };
        }
      }
    } catch {
      // 回退到按片名搜索并过滤同 animeId
    }

    try {
      const animes = await this.searchOnProvider(provider, stripBracketsAndNoise(fallbackTitle) || fallbackTitle, undefined, signal);
      return animes.find(a => a.animeId === animeId) ?? animes.find(a => a.animeTitle === fallbackTitle) ?? null;
    } catch {
      return null;
    }
  }

  // CatNode 可按芒果单集页面检索。核对完整前缀，区分正片和同一期的衍生节目。
  private async matchMgtvPage(
    provider: ResolvedProvider,
    target: ParsedTarget,
    video?: string,
    signal?: AbortSignal,
  ): Promise<DanmakuCandidate[]> {
    if (provider.id !== 'catnode' || !video || !/^\d{1,12}\/\d{1,12}$/.test(video)) return [];
    const label = getEpisodeMetaSegment(target.episodeTitle).replace(/^第\s*\d+\s*季\s*/, '');
    if (!/第\s*\d+\s*期/.test(label)) return [];
    const page = `https://www.mgtv.com/b/${video}.html`;
    const results = await this.searchOnProvider(provider, page, undefined, signal);
    for (const anime of results) {
      if (anime.animeTitle !== page) continue;
      for (const ep of anime.episodes) {
        const head = getEpisodeMetaSegment(ep.episodeTitle.replace(/^【imgo】\s*/i, ''));
        const title = target.searchKeywords.find(t => normalizeForMatch(t + label) === normalizeForMatch(head));
        if (!title) continue;
        // 单集页面没有可跨集绑定的作品 ID。
        return [scoreCandidate(
          { ...anime, animeId: '', animeTitle: title, typeDescription: '综艺' },
          ep, target, 300, ['芒果TV单集页面'],
        )];
      }
    }
    return [];
  }

  private async tryStructuredMatchOnProvider(
    provider: ResolvedProvider,
    target: ParsedTarget,
    signal?: AbortSignal,
  ): Promise<DanmakuCandidate[]> {
    const primaryTitle = target.searchKeywords[0];
    if (!primaryTitle) return [];

    let fileName = primaryTitle;
    if (target.isMovie) {
      fileName = target.year ? `${primaryTitle} (${target.year})` : primaryTitle;
    } else if (target.partSuffix || target.isSpecialEpisode) {
      const seasonPart = target.season && target.season > 1 ? ` 第${target.season}季` : '';
      const epLabel =
        target.episodeNumber !== null
          ? `第${target.episodeNumber}${target.isVarietyEpisode ? '期' : '集'}${target.partSuffix ?? ''}${target.specialTag ?? ''}`
          : target.episodeTitle || target.rawEpisode;
      fileName = `${primaryTitle}${seasonPart} ${epLabel}`.trim();
    } else if (target.episodeNumber !== null) {
      const sTag = `S${String(target.season ?? 1).padStart(2, '0')}`;
      const eTag = `E${String(target.episodeNumber).padStart(2, '0')}`;
      fileName = `${primaryTitle} ${sTag}${eTag}`;
    } else if (target.episodeTitle || target.rawEpisode) {
      fileName = `${primaryTitle} ${target.episodeTitle || target.rawEpisode}`;
    }

    try {
      const url = `${provider.base}/api/v2/match`;
      const { response } = await fetchWithSafeRedirects(url, {
        method: 'POST',
        headers: {
          'User-Agent': DEFAULT_UA,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ fileName }),
        timeoutMs: 10_000,
        signal,
        allowCatNodeLocal: provider.allowLocal,
      });
      if (!response.ok) return [];
      const data = (await response.json()) as {
        isMatched?: boolean;
        matches?: Array<{
          episodeId?: number | string;
          animeId?: number | string;
          animeTitle?: string;
          episodeTitle?: string;
          typeDescription?: string;
        }>;
      };
      if (!Array.isArray(data.matches) || data.matches.length === 0) return [];
      const out: DanmakuCandidate[] = [];
      for (const m of data.matches) {
        if (m.episodeId == null || !m.animeTitle) continue;
        const anime: DanmakuSearchAnime = {
          animeId: String(m.animeId ?? m.episodeId),
          animeTitle: String(m.animeTitle),
          typeDescription: m.typeDescription,
          providerId: provider.id,
          providerLabel: provider.label,
          episodes: [
            {
              episodeId: String(m.episodeId),
              episodeTitle: String(m.episodeTitle || target.rawEpisode || '正片'),
            },
          ],
        };
        const epTitle = anime.episodes[0].episodeTitle;
        const candMeta = getEpisodeMetaSegment(epTitle);
        const candPart = extractPartSuffix(candMeta);
        const candSpecial = extractSpecialTag(candMeta) !== null || SPECIAL_EPISODE_RE.test(candMeta);
        const partMismatch = Boolean(target.partSuffix && candPart && candPart !== target.partSuffix);
        const specialMismatch = candSpecial !== target.isSpecialEpisode;
        const animeMeta = parseCandidateAnimeMeta(anime.animeTitle, anime.typeDescription, anime.episodes.length);
        const epOnly = scoreEpisodeOnly(epTitle, target, animeMeta.isMovie, anime.episodes.length);
        const allowMatchBonus = epOnly.score > 0 && !partMismatch && !specialMismatch;
        out.push(
          allowMatchBonus
            ? scoreCandidate(anime, anime.episodes[0], target, 120, ['精准匹配接口'])
            : scoreCandidate(anime, anime.episodes[0], target, 0, []),
        );
      }
      return out;
    } catch {
      return [];
    }
  }

  private async fetchCommentOnProvider(
    provider: ResolvedProvider,
    episodeId: string,
    signal?: AbortSignal,
  ): Promise<DanmakuItem[]> {
    const url = `${provider.base}/api/v2/comment/${encodeURIComponent(episodeId)}?withRelated=true&format=json`;
    const { response } = await fetchWithSafeRedirects(url, {
      method: 'GET',
      headers: { 'User-Agent': DEFAULT_UA, Accept: 'application/json, application/xml, */*' },
      timeoutMs: 15_000,
      signal,
      allowCatNodeLocal: provider.allowLocal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return parseTextDanmaku(await response.text());
  }

  async search(
    keyword: string,
    episode?: string,
    sourceId?: string,
    signal?: AbortSignal,
  ): Promise<DanmakuSearchAnime[]> {
    const q = keyword.trim();
    if (!q) return [];
    const providers = this.resolveProviders(sourceId);
    if (providers.length === 0) {
      throw new Error('所选弹幕库当前不可用（请检查 CatNode 是否运行或在设置页启用其他弹幕库）');
    }

    const effectiveSourceId = (sourceId || store.getDanmakuSettings().activeSourceId || 'auto').trim();
    let lastErr: Error | null = null;
    const allResults: DanmakuSearchAnime[] = [];

    for (const provider of providers) {
      try {
        const animes = await this.searchOnProvider(provider, q, episode, signal);
        if (animes.length > 0) {
          allResults.push(...animes);
          // 非 auto 或已经搜到足够多结果时直接返回，保持响应速度
          if (effectiveSourceId !== 'auto' || allResults.length >= 8) {
            return allResults;
          }
        }
      } catch (err) {
        signal?.throwIfAborted();
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (allResults.length > 0) return allResults;
    if (lastErr) {
      throw new Error(`弹幕搜索失败 (${lastErr.message})，可切换弹幕库或手动贴 XML 链接`);
    }
    return [];
  }

  async fetchByEpisodeId(episodeId: string, providerId?: string, signal?: AbortSignal): Promise<DanmakuItem[]> {
    const id = episodeId.trim();
    if (!id) return [];

    const providers = providerId
      ? [this.getProviderById(providerId)].filter((p): p is ResolvedProvider => Boolean(p))
      : this.resolveProviders('auto');

    if (providers.length === 0) {
      throw new Error('目标弹幕库当前不可用');
    }

    let lastErr: Error | null = null;
    for (const provider of providers) {
      try {
        const items = await this.fetchCommentOnProvider(provider, id, signal);
        if (items.length > 0) return items;
      } catch (err) {
        signal?.throwIfAborted();
        lastErr = err instanceof Error ? err : new Error(String(err));
      }
    }

    if (lastErr) {
      throw new Error(`获取分集弹幕失败 (${lastErr.message})`);
    }
    return [];
  }

  async testSource(opts: { sourceId?: string; apiBase?: string }): Promise<{
    ok: boolean;
    latencyMs: number;
    animeCount: number;
    message: string;
  }> {
    let provider: ResolvedProvider | null = null;
    if (opts.apiBase?.trim()) {
      const cleaned = opts.apiBase.trim().replace(/\/+$/, '');
      if (!/^https?:\/\//i.test(cleaned)) {
        throw new Error('弹幕 API 地址必须以 http:// 或 https:// 开头');
      }
      provider = { id: 'test', label: '测试源', base: cleaned, allowLocal: false };
    } else if (opts.sourceId?.trim()) {
      provider = this.getProviderById(opts.sourceId.trim());
    }
    if (!provider) {
      throw new Error('目标弹幕库不可用或未运行');
    }

    const start = Date.now();
    const animes = await this.searchOnProvider(provider, '三体');
    const latencyMs = Date.now() - start;
    return {
      ok: true,
      latencyMs,
      animeCount: animes.length,
      message: `连接成功 · 返回 ${animes.length} 部测试作品 · 耗时 ${latencyMs}ms`,
    };
  }

  private collectBestCandidatesFromAnimes(
    animes: DanmakuSearchAnime[],
    target: ParsedTarget,
    fromBinding = false,
  ): DanmakuCandidate[] {
    const out: DanmakuCandidate[] = [];
    for (const anime of animes) {
      if (!anime.episodes.length) continue;
      const scoredEps = anime.episodes
        .map(ep => scoreCandidate(anime, ep, target, 0, [], fromBinding))
        .sort((a, b) => b.rawScore - a.rawScore);

      if (scoredEps.length > 0) {
        // 每部作品保留最匹配的 1 集（若第 2 集分数也接近，比如上/下篇或国/粤语版，也保留第 2 集）
        out.push(scoredEps[0]);
        if (scoredEps.length > 1 && scoredEps[0].rawScore - scoredEps[1].rawScore <= 90 && scoredEps[1].rawScore >= 180) {
          out.push(scoredEps[1]);
        }
      }
    }
    return out;
  }

  /**
   * 综合自动匹配：
   * 1. 优先沿用同剧手动绑定（bindingKey）
   * 2. 结合 POST /api/v2/match 与 GET /api/v2/search/episodes 收集多源候选并按片名/季号/年份/类型/分集多维打分
   * 3. 自动拉取排名最高且过阈值的弹幕（若为空自动顺延 Top2/Top3），同时返回 Top 备选列表供播放页一键切换
   */
  async autoMatch(input: DanmakuAutoMatchInput, signal?: AbortSignal): Promise<DanmakuAutoMatchResult> {
    signal?.throwIfAborted();
    const target = parseAutoMatchTarget(input);
    if (target.searchKeywords.length === 0) {
      return {
        items: [],
        sourceLabel: null,
        activeCandidateId: null,
        matchedProviderId: null,
        matchedAnimeId: null,
        matchedAnimeTitle: null,
        usedBinding: false,
        candidates: [],
      };
    }

    const effectiveSourceId = (input.sourceId || store.getDanmakuSettings().activeSourceId || 'auto').trim();
    const providers = this.resolveProviders(effectiveSourceId);
    if (providers.length === 0) {
      return {
        items: [],
        sourceLabel: null,
        activeCandidateId: null,
        matchedProviderId: null,
        matchedAnimeId: null,
        matchedAnimeTitle: null,
        usedBinding: false,
        candidates: [],
        notice: '当前所选弹幕库不可用，请在弹幕设置中切换其他弹幕库',
      };
    }

    const candidateMap = new Map<string, DanmakuCandidate>();
    const hasIssueNumber = /第\s*\d+\s*期/.test(target.episodeTitle || target.rawEpisode);
    const addCandidates = (list: DanmakuCandidate[]) => {
      for (const c of list) {
        // 期号相同不能抵消作品类型或年份冲突。用户手动绑定的作品仍优先沿用。
        if (hasIssueNumber && !c.fromBinding) {
          if (/电视剧|電視劇|电影|電影/.test(`${c.typeDescription ?? ''} ${c.animeTitle}`)) continue;
          const year = extractYear(c.animeTitle);
          if (target.year && year && Math.abs(target.year - year) >= 2) continue;
        }
        const prev = candidateMap.get(c.id);
        if (!prev || c.rawScore > prev.rawScore) {
          candidateMap.set(c.id, c);
        }
      }
    };

    // 1. 尝试同剧记忆绑定
    let binding: DanmakuShowBinding | null = null;
    if (input.bindingKey && !input.ignoreBinding) {
      const saved = store.getDanmakuBinding(input.bindingKey);
      if (saved && (effectiveSourceId === 'auto' || effectiveSourceId === saved.providerId)) {
        binding = saved;
      }
    }

    if (binding) {
      const boundProvider = this.getProviderById(binding.providerId);
      if (boundProvider) {
        const boundAnime = await this.fetchBangumiOnProvider(
          boundProvider,
          binding.animeId,
          binding.animeTitle,
          signal,
        );
        if (boundAnime) {
          const boundCands = this.collectBestCandidatesFromAnimes([boundAnime], target, true);
          addCandidates(boundCands);
        }
      }
    }

    // 2. 从提供方收集候选并打分
    const hasStrongBindingHit = [...candidateMap.values()].some(
      c => c.fromBinding && c.rawScore >= 500,
    );

    for (const provider of providers) {
      signal?.throwIfAborted();
      // 如果同剧绑定已精准命中，仍然只补充拉取当前提供方的备选（避免多余外部请求拖慢开播）
      if (hasStrongBindingHit && binding && provider.id !== binding.providerId) {
        continue;
      }

      try {
        // 并行调用结构化 match + 主关键词 search/episodes
        const [matchCands, primaryAnimes, pageCands] = await Promise.all([
          this.tryStructuredMatchOnProvider(provider, target, signal),
          this.searchOnProvider(provider, target.searchKeywords[0], undefined, signal).catch(() => [] as DanmakuSearchAnime[]),
          hasStrongBindingHit ? [] : this.matchMgtvPage(provider, target, input.mgtvVideo, signal).catch(() => []),
        ]);
        signal?.throwIfAborted();
        addCandidates(pageCands);
        addCandidates(matchCands);

        let animes = primaryAnimes;
        // 主关键词无结果或没命中同季条目时，尝试次优关键词（如带季号 / 原名 / 副标题前缀）
        if (animes.length === 0 && target.searchKeywords.length > 1) {
          for (const kw of target.searchKeywords.slice(1, 3)) {
            const extra = await this.searchOnProvider(provider, kw, undefined, signal).catch(() => [] as DanmakuSearchAnime[]);
            if (extra.length > 0) {
              animes = extra;
              break;
            }
          }
        } else if (target.season && target.season > 1 && target.searchKeywords.length > 1) {
          const hasSeasonCandidate = animes.some(a => extractSeason(a.animeTitle, true) === target.season);
          if (!hasSeasonCandidate) {
            const seasonKw = target.searchKeywords.find(kw => kw.includes(`第${target.season}季`)) ?? target.searchKeywords[1];
            if (seasonKw && seasonKw !== target.searchKeywords[0]) {
              const extra = await this.searchOnProvider(provider, seasonKw, undefined, signal).catch(() => [] as DanmakuSearchAnime[]);
              if (extra.length > 0) {
                animes = [...animes, ...extra];
              }
            }
          }
        }

        addCandidates(this.collectBestCandidatesFromAnimes(animes, target, false));
      } catch {
        signal?.throwIfAborted();
        // 尝试下一个提供方
      }

      // auto 模式下若首个提供方已有高置信度候选，直接进入拉取阶段，提速
      const bestSoFar = [...candidateMap.values()].reduce(
        (max, c) => (c.rawScore > max ? c.rawScore : max),
        -Infinity,
      );
      if (effectiveSourceId === 'auto' && bestSoFar >= HIGH_CONFIDENCE_SCORE) {
        break;
      }
    }

    signal?.throwIfAborted();
    const ranked = [...candidateMap.values()]
      .sort((a, b) => b.rawScore - a.rawScore)
      .slice(0, MAX_RETURNED_CANDIDATES);

    if (ranked.length === 0) {
      return {
        items: [],
        sourceLabel: null,
        activeCandidateId: null,
        matchedProviderId: null,
        matchedAnimeId: null,
        matchedAnimeTitle: null,
        usedBinding: false,
        candidates: [],
        notice: '未在弹幕库中搜索到相关作品，可在弹幕弹窗中换关键词或切换弹幕库',
      };
    }

    // 3. 过滤出达到自动接受阈值的候选，依次尝试拉取弹幕（最多尝试前 3 个以防首个弹幕为空）
    const acceptable = ranked.filter(c => c.fromBinding || c.rawScore >= MIN_AUTO_ACCEPT_SCORE);
    if (acceptable.length === 0) {
      return {
        items: [],
        sourceLabel: null,
        activeCandidateId: null,
        matchedProviderId: null,
        matchedAnimeId: null,
        matchedAnimeTitle: null,
        usedBinding: false,
        candidates: ranked,
        notice: '未找到高置信度匹配，已列出备选弹幕供手动点选',
      };
    }

    for (const cand of acceptable.slice(0, 3)) {
      const provider = this.getProviderById(cand.providerId);
      if (!provider) continue;
      try {
        const items = await this.fetchCommentOnProvider(provider, cand.episodeId, signal);
        if (items.length > 0) {
          return {
            items,
            sourceLabel: `${cand.animeTitle} · ${cand.episodeTitle}（${cand.providerLabel}）`,
            activeCandidateId: cand.id,
            matchedProviderId: cand.providerId,
            matchedAnimeId: cand.animeId,
            matchedAnimeTitle: cand.animeTitle,
            usedBinding: Boolean(cand.fromBinding),
            candidates: ranked,
            notice: null,
          };
        }
      } catch {
        signal?.throwIfAborted();
        // 尝试下一个高分候选
      }
    }

    return {
      items: [],
      sourceLabel: null,
      activeCandidateId: null,
      matchedProviderId: null,
      matchedAnimeId: null,
      matchedAnimeTitle: null,
      usedBinding: false,
      candidates: ranked,
      notice: '已匹配到作品但该集暂无弹幕，可在下方备选列表中切换其他平台/版本',
    };
  }
}

export const danmakuService = new DanmakuService();
